import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSqlitePool } from './db-sqlite.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PG_SCHEMA_PATH = path.join(ROOT, 'schema.sql');
const SQLITE_SCHEMA_PATH = path.join(ROOT, 'schema-sqlite.sql');

// Lazy PostgreSQL pool wrapper: avoids a top-level `import pg from 'pg'` so
// local SQLite mode runs from a bare git clone with zero `node_modules`.
function createLazyPgPool(databaseUrl) {
  let innerPromise = null;
  const getInner = () => {
    if (!innerPromise) {
      innerPromise = import('pg').then(({ default: pg }) => {
        const pool = new pg.Pool({ connectionString: databaseUrl, max: 10 });
        // Idle clients can be closed by the server (restart, sleep); ignore so the next query reconnects.
        pool.on('error', () => {});
        return pool;
      });
    }
    return innerPromise;
  };
  return {
    dialect: 'pg',
    async query(sql, params) {
      return (await getInner()).query(sql, params);
    },
    async connect() {
      const client = await (await getInner()).connect();
      client.dialect = 'pg';
      return client;
    },
    async end() {
      if (innerPromise) return (await innerPromise).end();
    },
  };
}

export function createPool(databaseUrl, opts = {}) {
  if (typeof databaseUrl === 'string' && databaseUrl.startsWith('sqlite:')) {
    return createSqlitePool(databaseUrl, opts);
  }
  if (typeof databaseUrl === 'string' && /^postgres(?:ql)?:\/\//i.test(databaseUrl)) {
    return createLazyPgPool(databaseUrl);
  }
  throw new Error('DATABASE_URL must start with postgres://, postgresql://, or sqlite:');
}

export function isSqlite(poolOrClient) {
  return poolOrClient?.dialect === 'sqlite';
}

export async function migrate(pool) {
  if (isSqlite(pool)) {
    const sql = fs.readFileSync(SQLITE_SCHEMA_PATH, 'utf8');
    await tx(pool, async (c) => {
      await c.exec(sql);
      const cols = await c.query("pragma table_info('messages')");
      if (!cols.rows.some((r) => r.name === 'hold_until')) {
        await c.exec('alter table messages add column hold_until timestamptz');
      }
      const projectCols = await c.query("pragma table_info('projects')");
      if (!projectCols.rows.some((r) => r.name === 'icon')) {
        await c.exec('alter table projects add column icon text');
      }
      const agentCols = await c.query("pragma table_info('agents')");
      for (const name of ['model_speed', 'computer', 'computer_history']) {
        if (!agentCols.rows.some((r) => r.name === name)) await c.exec('alter table agents add column ' + name + ' json');
      }
      const ver = await c.query('pragma user_version');
      const curVer = Number(ver.rows[0]?.user_version ?? 0);
      if (curVer < 2) {
        await c.exec('pragma user_version = 2');
      }
      await c.query(
        'insert into board_meta (id, instance_id) values (1, $1) on conflict (id) do nothing',
        [crypto.randomUUID()],
      );
    });
    return;
  }
  const sql = fs.readFileSync(PG_SCHEMA_PATH, 'utf8');
  await tx(pool, async (c) => {
    // Keep the advisory lock key stable across upgrades/rollbacks with pre-rename servers.
    await c.query("select pg_advisory_xact_lock(hashtext('workboard-core:schema'))");
    await c.query(sql);
    await c.query(
      'insert into board_meta (id, instance_id) values (1, $1) on conflict (id) do nothing',
      [crypto.randomUUID()],
    );
  });
}

// A bound timestamp: SQLite takes the ISO string as it is, PostgreSQL needs the cast.
export function tsParam(db, index) {
  return isSqlite(db) ? `$${index}` : `cast($${index} as timestamptz)`;
}

export async function getBoardInstanceId(pool) {
  const { rows } = await pool.query('select instance_id from board_meta where id = 1');
  return rows[0]?.instance_id ?? null;
}

export async function tx(pool, fn) {
  if (isSqlite(pool)) {
    return pool._runTx(fn);
  }
  const c = await pool.connect();
  c.dialect = 'pg';
  try {
    await c.query('begin');
    const result = await fn(c);
    await c.query('commit');
    return result;
  } catch (error) {
    await c.query('rollback').catch(() => {});
    throw error;
  } finally {
    c.release();
  }
}

// One audit row per recorded action. Call inside the same transaction as the change. Returns the row's id.
export async function audit(c, { actor, action, project = null, target = null, detail = {} }) {
  const { rows } = await c.query(
    'insert into audit (actor, action, project, target, detail) values ($1, $2, $3, $4, $5) returning id',
    [actor, action, project, target, detail],
  );
  return String(rows[0].id);
}
