import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const SCHEMA = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'schema.sql');

export function createPool(databaseUrl) {
  const pool = new pg.Pool({ connectionString: databaseUrl, max: 10 });
  pool.on('error', () => {}); // an idle client dropped by the server; the next query reconnects
  return pool;
}

export async function migrate(pool) {
  const sql = fs.readFileSync(SCHEMA, 'utf8');
  await tx(pool, async (c) => {
    // Keep this advisory lock key stable across upgrades/rollbacks with pre-rename servers.
    await c.query("select pg_advisory_xact_lock(hashtext('workboard-core:schema'))");
    await c.query(sql);
    await c.query(
      'insert into board_meta (id, instance_id) values (1, $1) on conflict (id) do nothing',
      [crypto.randomUUID()],
    );
  });
}

export async function getBoardInstanceId(pool) {
  const { rows } = await pool.query('select instance_id from board_meta where id = 1');
  return rows[0]?.instance_id ?? null;
}

export async function tx(pool, fn) {
  const c = await pool.connect();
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

// One audit row per recorded action. Call inside the same transaction as the change.
export async function audit(c, { actor, action, project = null, target = null, detail = {} }) {
  await c.query(
    'insert into audit (actor, action, project, target, detail) values ($1, $2, $3, $4, $5)',
    [actor, action, project, target, detail],
  );
}
