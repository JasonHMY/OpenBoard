import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { describe, test } from 'node:test';
import { createPool, migrate } from '../src/db.js';
import { REPO, requireCluster } from './helpers.js';

const CLUSTER = process.env.WBCORE_TEST_PG;

async function freshDb(locale = null) {
  requireCluster();
  const { default: pg } = await import('pg');
  const cluster = CLUSTER;
  const dbName = `t_r4_${crypto.randomBytes(6).toString('hex')}`;
  const root = new pg.Client({ connectionString: cluster });
  await root.connect();
  if (locale) {
    await root.query(`create database ${dbName} template template0 encoding 'UTF8' locale_provider icu icu_locale '${locale}'`);
  } else {
    await root.query(`create database ${dbName}`);
  }
  await root.end();
  const u = new URL(cluster);
  u.pathname = `/${dbName}`;
  return createPool(u.toString());
}

describe('Batch 4A-0: agents route_version & route_bound_by additive schema migration', { skip: !CLUSTER ? 'PostgreSQL-only migration test' : false }, () => {
  test('fresh init adds validated route_version & route_bound_by columns and rejects invalid values', async (t) => {
    const pool = await freshDb();
    t.after(() => pool.end());
    await migrate(pool);
    await migrate(pool); // idempotent repeat

    const cols = await pool.query(
      `select column_name, data_type, is_nullable, column_default
       from information_schema.columns
       where table_name = 'agents' and column_name in ('route_version', 'route_bound_by')
       order by column_name`,
    );
    assert.equal(cols.rows.length, 2);
    assert.equal(cols.rows[0].column_name, 'route_bound_by');
    assert.equal(cols.rows[0].is_nullable, 'NO');
    assert.equal(cols.rows[1].column_name, 'route_version');
    assert.equal(cols.rows[1].is_nullable, 'NO');

    const cons = await pool.query(
      `select conname, convalidated from pg_constraint
       where conrelid = 'agents'::regclass and conname in ('agents_route_version_check', 'agents_route_bound_by_check')
       order by conname`,
    );
    assert.deepEqual(cons.rows, [
      { conname: 'agents_route_bound_by_check', convalidated: true },
      { conname: 'agents_route_version_check', convalidated: true },
    ]);

    const sha = 'a'.repeat(64);
    await assert.rejects(
      () => pool.query(
        `insert into agents (id, label, kind, channel, route, token_sha256, created_by, route_version)
         values ('bad-ver', 'Bad', 'codex', 'pull', null, $1, 'admin', 0)`,
        [sha],
      ),
      /agents_route_version_check/,
    );
    await assert.rejects(
      () => pool.query(
        `insert into agents (id, label, kind, channel, route, token_sha256, created_by, route_bound_by)
         values ('bad-bound', 'Bad', 'codex', 'pull', null, $1, 'admin', 'invite')`,
        [sha],
      ),
      /agents_route_bound_by_check/,
    );
  });

  test('upgrades pre-4A-0 schema keeping all historical push-* rows untrusted (legacy) and works under tr-TR locale', async (t) => {
    const preSchema = execFileSync('git', ['show', 'e323fac:schema.sql'], { cwd: REPO, encoding: 'utf8' });
    for (const locale of [null, 'tr-TR']) {
      const pool = await freshDb(locale);
      t.after(() => pool.end());
      await pool.query(preSchema);
      await pool.query(
        `insert into agents (id, label, kind, channel, route, token_sha256, created_by)
         values
           ('inv-push', 'Inv Push', 'codex', 'push-webhook', '{"url":"https://hook.example.com"}'::jsonb, $1, 'invite'),
           ('adm-push', 'Adm Push', 'codex', 'push-webhook', '{"url":"https://hook.example.com"}'::jsonb, $2, 'admin'),
           ('adm-pull', 'Adm Pull', 'codex', 'pull', null, $3, 'admin')`,
        ['1'.repeat(64), '2'.repeat(64), '3'.repeat(64)],
      );

      await migrate(pool);
      await migrate(pool);

      const { rows } = await pool.query(
        'select id, route_version, route_bound_by from agents order by id',
      );
      assert.deepEqual(rows, [
        { id: 'adm-pull', route_version: 1, route_bound_by: 'legacy' },
        { id: 'adm-push', route_version: 1, route_bound_by: 'legacy' },
        { id: 'inv-push', route_version: 1, route_bound_by: 'legacy' },
      ]);
    }
  });

  test('fails closed on tampered or NOT VALID route constraints', async (t) => {
    const pool = await freshDb();
    t.after(() => pool.end());
    await migrate(pool);

    await pool.query('alter table agents drop constraint agents_route_version_check');
    await pool.query('alter table agents add constraint agents_route_version_check check (route_version >= 0)');
    await assert.rejects(() => migrate(pool), /agents_route_version_check/);

    await pool.query('alter table agents drop constraint agents_route_version_check');
    await pool.query('alter table agents add constraint agents_route_version_check check (route_version >= 1) not valid');
    await assert.rejects(() => migrate(pool), /agents_route_version_check/);

    await pool.query('alter table agents validate constraint agents_route_version_check');
    await pool.query('alter table agents drop constraint agents_route_bound_by_check');
    await pool.query("alter table agents add constraint agents_route_bound_by_check check (route_bound_by in ('admin', 'legacy', 'invite'))");
    await assert.rejects(() => migrate(pool), /agents_route_bound_by_check/);
  });
});
