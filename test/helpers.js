import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { createPool, isSqlite } from '../src/db.js';
import { createApp } from '../src/server.js';

// PostgreSQL cluster URL provided by scripts/test-local; when unset, tests run against built-in SQLite.
const CLUSTER = process.env.WBCORE_TEST_PG;
let autoTmpDir = null;
function resolveTmpRoot() {
  if (process.env.WBCORE_TEST_TMP) return process.env.WBCORE_TEST_TMP;
  if (!autoTmpDir) {
    autoTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openboard-test-'));
    fs.chmodSync(autoTmpDir, 0o700);
    process.once('exit', () => {
      try { fs.rmSync(autoTmpDir, { recursive: true, force: true }); } catch {}
    });
  }
  return autoTmpDir;
}
export const TMP = resolveTmpRoot();
export const REPO = path.join(path.dirname(new URL(import.meta.url).pathname), '..');

// Only a successful CREATE hands out a drop function. Never derive a drop target from a board URL.
export async function createTestDatabase(icuLocale = null) {
  if (!CLUSTER) throw new Error('Run PostgreSQL-only tests with scripts/test-local');
  const { default: pg } = await import('pg');
  const name = `t_${crypto.randomBytes(6).toString('hex')}`;
  const url = new URL(CLUSTER);
  url.pathname = `/${name}`;
  async function query(sql) {
    const root = new pg.Client({ connectionString: CLUSTER, connectionTimeoutMillis: 5000, query_timeout: 15000 });
    try {
      await root.connect();
      await root.query(sql);
    } finally {
      await root.end();
    }
  }
  const options = icuLocale
    ? ` template template0 encoding 'UTF8' locale_provider icu icu_locale ${pg.escapeLiteral(icuLocale)}` : '';
  await query(`create database ${name}${options}`);
  // Only the local runner needs to reclaim space early. CI discards its whole cluster.
  let dropPromise = process.env.WBCORE_TEST_DROP === '1' ? undefined : Promise.resolve();
  return {
    url: url.toString(),
    drop() {
      return dropPromise ??= query(`drop database ${name} with (force)`).catch((error) => {
        // Fail the test process without replacing an assertion or startup error in flight.
        console.error(`Could not drop test database ${name}:`, error);
        process.exitCode ||= 1;
      });
    },
  };
}

export async function freshDatabase(t, { icuLocale } = {}) {
  const db = await createTestDatabase(icuLocale);
  const pool = createPool(db.url);
  t.after(() => pool.end().finally(db.drop));
  return pool;
}

// Binds a port and keeps it: hand the returned server to listen(). Looking up a free port and binding it later
// leaves time for another test to take it.
export function reservePort(port = 0) {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(port, '127.0.0.1', () => resolve(s));
  });
}

// Reserves a port, builds an app for it and hands the held listener over. A start that throws gives the port back,
// so a failed test never leaves a listener holding its process open.
export async function listenApp(build, port = 0) {
  const holder = await reservePort(port);
  try {
    const held = holder.address().port;
    const app = await build(held);
    await new Promise((resolve) => app.server.listen(holder, resolve));
    return { app, port: held };
  } catch (error) {
    holder.close();
    throw error;
  }
}

// A port number for a child process (`board up --port`), which cannot take a held one. It comes from below the ranges
// the system hands out for port 0 and for outgoing connections, so neither can take it before the child binds it.
export async function freePort() {
  for (let i = 0; i < 100; i += 1) {
    const s = await reservePort(20000 + crypto.randomInt(10000)).catch(() => null);
    if (!s) continue;
    const { port } = s.address();
    await new Promise((resolve) => s.close(resolve));
    return port;
  }
  throw new Error('No free port from 20000 to 29999');
}

export function tempDir(name) {
  const dir = fs.mkdtempSync(path.join(resolveTmpRoot(), `${name}-`));
  fs.chmodSync(dir, 0o700);
  return dir;
}

export async function expireTokens(pool, kind) {
  if (isSqlite(pool)) {
    await pool.query(
      "update owner_tokens set expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', now(), '-1 second') where kind = $1 and used_at is null",
      [kind],
    );
  } else {
    await pool.query(
      "update owner_tokens set expires_at = now() - interval '1 second' where kind = $1 and used_at is null",
      [kind],
    );
  }
}

export async function setNextSeq(pool, table, nextId) {
  const idStr = String(nextId);
  if (isSqlite(pool)) {
    const prev = BigInt(idStr) - 1n;
    const upd = await pool.query('update sqlite_sequence set seq = $2 where name = $1', [table, prev]);
    if (upd.rowCount === 0) {
      await pool.query('insert into sqlite_sequence (name, seq) values ($1, $2)', [table, prev]);
    }
  } else {
    await pool.query(`select setval('${table}_id_seq', cast($1 as bigint), false)`, [idStr]);
  }
}

export async function startBoard(env = {}) {
  let databaseUrl = env.DATABASE_URL;
  let sqliteDir = null;
  let database;
  if (!databaseUrl) {
    if (CLUSTER) {
      database = await createTestDatabase();
      databaseUrl = database.url;
    } else {
      sqliteDir = tempDir('sqlite-db');
      databaseUrl = `sqlite:${path.join(sqliteDir, 'board.db')}`;
    }
  }
  const adminKey = env.BOARD_ADMIN_KEY ?? crypto.randomBytes(32).toString('base64url');
  let config;
  const { app, port } = await listenApp((held) => {
    config = loadConfig({
      DATABASE_URL: databaseUrl,
      ...(databaseUrl.startsWith('sqlite:') ? { BOARD_SQLITE_SYNC: 'normal' } : {}),
      ...env,
      BOARD_ADMIN_KEY: adminKey,
      BOARD_PORT: String(held),
    });
    return createApp(config, { log: () => {} });
  }, Number(env.BOARD_PORT ?? 0)).catch(async (error) => {
    await database?.drop();
    throw error;
  });
  const base = `http://127.0.0.1:${port}`;
  const board = {
    base,
    config,
    adminKey,
    pool: app.pool,
    async close() {
      await app.close().finally(database?.drop);
      if (sqliteDir) {
        try { fs.rmSync(sqliteDir, { recursive: true, force: true }); } catch {}
      }
    },
    async admin(method, p, body) {
      const res = await fetch(base + p, {
        method,
        headers: { authorization: `Bearer ${adminKey}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, data: await res.json().catch(() => ({})) };
    },
    async act(token, name, input = {}) {
      const res = await fetch(`${base}/api/v1/${name}`, {
        method: 'POST',
        headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' },
        body: JSON.stringify(input),
      });
      return { status: res.status, data: await res.json().catch(() => ({})), headers: res.headers };
    },
    async mcp(token, message, headers = {}) {
      const res = await fetch(`${base}/mcp`, {
        method: 'POST',
        headers: {
          ...(token ? { authorization: `Bearer ${token}` } : {}),
          'content-type': 'application/json',
          accept: 'application/json, text/event-stream',
          ...headers,
        },
        body: typeof message === 'string' ? message : JSON.stringify(message),
      });
      const text = await res.text();
      return { status: res.status, data: text ? JSON.parse(text) : null, headers: res.headers };
    },
    async addAgent(id, extra = {}) {
      const r = await board.admin('POST', '/admin/agents', { id, kind: 'claude-code', channel: 'pull', ...extra });
      if (r.status !== 201) throw new Error(`add ${id}: ${r.status} ${JSON.stringify(r.data)}`);
      return r.data.token;
    },
    async project(name) {
      const r = await board.admin('POST', '/admin/projects', { name });
      if (r.status >= 300) throw new Error(`project ${name}: ${r.status}`);
    },
    // Signs in through a fresh one-time link and returns a fetch that carries the owner session.
    async owner({ raw = false } = {}) {
      const link = await board.admin('POST', '/admin/login-links', {});
      const token = new URL(link.data.url).hash.slice('#t='.length);
      const res = await fetch(`${base}/owner/login`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
      });
      if (res.status !== 200) throw new Error(`owner login ${res.status}`);
      const { session } = await res.json();
      const versions = new Map();
      return async function request(method, p, body) {
        if (!raw && method === 'POST' && p === '/owner/reply' && body?.question_version === undefined) {
          await request('GET', '/owner/state');
          body = { ...body, question_version: versions.get(String(body.question_id)) };
        }
        const r = await fetch(base + p, {
          method,
          headers: { authorization: `Bearer ${session}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const data = await r.json().catch(() => ({}));
        // Closed questions retain the last version seen by this test owner.
        for (const q of data?.questions ?? []) versions.set(q.id_str, q.question_version);
        return { status: r.status, data };
      };
    },
  };
  return board;
}

// Runs a command without blocking this process, so a board served from this process can answer it.
export function run(cmd, args, { cwd, env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, out, err, all: out + err }));
  });
}
