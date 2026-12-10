import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import pg from 'pg';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/server.js';

// Each call gets its own database in the throwaway cluster started by scripts/test-local.
const CLUSTER = process.env.WBCORE_TEST_PG;
export const TMP = process.env.WBCORE_TEST_TMP;
export const REPO = path.join(path.dirname(new URL(import.meta.url).pathname), '..');

export function requireCluster() {
  if (!CLUSTER || !TMP) throw new Error('Run the tests with scripts/test-local');
}

export function freePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}

export function tempDir(name) {
  requireCluster();
  return fs.mkdtempSync(path.join(TMP, `${name}-`));
}

export async function startBoard(env = {}) {
  requireCluster();
  const dbName = `t_${crypto.randomBytes(6).toString('hex')}`;
  const root = new pg.Client({ connectionString: CLUSTER });
  await root.connect();
  await root.query(`create database ${dbName}`);
  await root.end();
  const url = new URL(CLUSTER);
  url.pathname = `/${dbName}`;
  const port = Number(env.BOARD_PORT ?? await freePort());
  const adminKey = env.BOARD_ADMIN_KEY ?? crypto.randomBytes(32).toString('base64url');
  const config = loadConfig({
    DATABASE_URL: url.toString(),
    ...env,
    BOARD_ADMIN_KEY: adminKey,
    BOARD_PORT: String(port),
  });
  const app = await createApp(config, { log: () => {} });
  await new Promise((resolve) => app.server.listen(port, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${port}`;
  const board = {
    base,
    config,
    adminKey,
    pool: app.pool,
    async close() {
      await app.close();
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
    async owner() {
      const link = await board.admin('POST', '/admin/login-links', {});
      const token = new URL(link.data.url).hash.slice('#t='.length);
      const res = await fetch(`${base}/owner/login`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token }),
      });
      if (res.status !== 200) throw new Error(`owner login ${res.status}`);
      const { session } = await res.json();
      return async (method, p, body) => {
        const r = await fetch(base + p, {
          method,
          headers: { authorization: `Bearer ${session}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        return { status: r.status, data: await r.json().catch(() => ({})) };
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
