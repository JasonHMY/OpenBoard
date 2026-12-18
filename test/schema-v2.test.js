import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { describe, test } from 'node:test';
import { createPool, getBoardInstanceId, migrate } from '../src/db.js';
import { REPO, requireCluster } from './helpers.js';

const CLUSTER = process.env.WBCORE_TEST_PG;
const V1_COMMIT = 'cb999ac';

async function freshDatabase(t, { icuLocale = null } = {}) {
  requireCluster();
  const { default: pg } = await import('pg');
  const dbName = `s2_${crypto.randomBytes(6).toString('hex')}`;
  const root = new pg.Client({ connectionString: CLUSTER });
  await root.connect();
  if (icuLocale) {
    await root.query(
      `create database ${dbName} template template0 encoding 'UTF8' locale_provider icu icu_locale '${icuLocale}'`,
    );
  } else {
    await root.query(`create database ${dbName}`);
  }
  await root.end();
  const url = new URL(CLUSTER);
  url.pathname = `/${dbName}`;
  const pool = createPool(url.toString());
  t.after(async () => { await pool.end(); });
  return pool;
}

describe('schema v2 idempotent migration', { skip: !CLUSTER ? 'PostgreSQL-only migration test' : false }, () => {
  test('fresh database initializes board_meta UUID, v2 columns, named validated constraints and partial unique index', async (t) => {
    const pool = await freshDatabase(t);
    await migrate(pool);

    const id1 = await getBoardInstanceId(pool);
    assert.match(id1, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);

    // Repeated and concurrent migrate() calls stay idempotent and preserve instance_id.
    await Promise.all([migrate(pool), migrate(pool), migrate(pool)]);
    const id2 = await getBoardInstanceId(pool);
    assert.equal(id2, id1);

    // Verify all 4 named v2 constraints exist and are validated.
    const { rows: cons } = await pool.query(
      `select conname, convalidated from pg_constraint
       where conname in ('cards_state_v2_check', 'messages_kind_v2_check', 'messages_question_link_v2_check', 'messages_card_you_link_check')
       order by conname`,
    );
    assert.deepEqual(cons, [
      { conname: 'cards_state_v2_check', convalidated: true },
      { conname: 'messages_card_you_link_check', convalidated: true },
      { conname: 'messages_kind_v2_check', convalidated: true },
      { conname: 'messages_question_link_v2_check', convalidated: true },
    ]);

    // Verify partial unique index messages_open_card_you enforces at most one open card_you question per card.
    const { rows: [proj] } = await pool.query("insert into projects (name) values ('alpha') returning id");
    await pool.query(
      `insert into agents (id, label, kind, channel, route, token_sha256, created_by)
       values ('agent-a', 'Agent A', 'claude-code', 'pull', null, $1, 'admin')`,
      ['a'.repeat(64)],
    );
    const { rows: [card] } = await pool.query(
      `insert into cards (project_id, key, title, state, holder, version, updated_by, ask)
       values ($1, 'c1', 'Card 1', 'you', 'agent-a', 1, 'agent:agent-a', 'Ship now?') returning id`,
      [proj.id],
    );
    const { rows: [q1] } = await pool.query(
      `insert into messages (kind, source, card_id, agent_id, project_id, card_key, body)
       values ('question', 'card_you', $1, 'agent-a', $2, 'c1', 'Ship now?') returning id`,
      [card.id, proj.id],
    );
    await assert.rejects(
      pool.query(
        `insert into messages (kind, source, card_id, agent_id, project_id, card_key, body)
         values ('question', 'card_you', $1, 'agent-a', $2, 'c1', 'Duplicate?')`,
        [card.id, proj.id],
      ),
      /messages_open_card_you/,
    );
    // Regular ask_owner questions on the same card remain unaffected.
    await pool.query(
      `insert into messages (kind, source, card_id, agent_id, project_id, card_key, body)
       values ('question', 'ask_owner', $1, 'agent-a', $2, 'c1', 'Separate question')`,
      [card.id, proj.id],
    );
    // Withdrawing q1 allows inserting a fresh card_you question.
    await pool.query('update messages set withdrawn_at = now() where id = $1', [q1.id]);
    await pool.query(
      `insert into messages (kind, source, card_id, agent_id, project_id, card_key, body)
       values ('question', 'card_you', $1, 'agent-a', $2, 'c1', 'Reissued question?')`,
      [card.id, proj.id],
    );

    // Verify task messages with null question_id and cancelled_at / superseded_by columns work.
    const { rows: [t1] } = await pool.query(
      `insert into messages (kind, agent_id, project_id, body)
       values ('task', 'agent-a', $1, 'Do task 1') returning id`,
      [proj.id],
    );
    assert.ok(t1.id);
    // card_you requires kind='question' and non-null card_id.
    await assert.rejects(
      pool.query(
        `insert into messages (kind, source, card_id, agent_id, project_id, body)
         values ('question', 'card_you', null, 'agent-a', $1, 'Missing card id')`,
        [proj.id],
      ),
      /messages_card_you_link_check/,
    );
  });

  test('upgrades real v1 schema with existing rows cleanly without losing data', async (t) => {
    const pool = await freshDatabase(t);
    const v1Sql = execFileSync('git', ['show', `${V1_COMMIT}:schema.sql`], { cwd: REPO, encoding: 'utf8' });
    await pool.query(v1Sql);

    // Populate real v1 rows before upgrading.
    const { rows: [proj] } = await pool.query("insert into projects (name) values ('legacy') returning id");
    await pool.query(
      `insert into agents (id, label, kind, channel, route, token_sha256, created_by)
       values ('bot-v1', 'Bot V1', 'codex', 'pull', null, $1, 'admin')`,
      ['b'.repeat(64)],
    );
    await pool.query(
      `insert into cards (project_id, key, title, state, body, holder, version, updated_by)
       values ($1, 'old-card', 'Old Card', 'doing', 'old body', 'bot-v1', 2, 'agent:bot-v1')`,
      [proj.id],
    );
    const { rows: [q] } = await pool.query(
      `insert into messages (kind, agent_id, project_id, card_key, body)
       values ('question', 'bot-v1', $1, 'old-card', 'Old Q?') returning id`,
      [proj.id],
    );
    await pool.query(
      `insert into messages (kind, agent_id, project_id, card_key, question_id, body, reply_kind)
       values ('reply', 'bot-v1', $1, 'old-card', $2, 'Old A', 'reply')`,
      [proj.id, q.id],
    );

    // Run v2 migration twice on the populated v1 DB.
    await migrate(pool);
    const idAfterFirst = await getBoardInstanceId(pool);
    await migrate(pool);
    assert.equal(await getBoardInstanceId(pool), idAfterFirst);

    const { rows: [card] } = await pool.query(
      "select key, title, state, body, look, ask from cards where key = 'old-card'",
    );
    assert.deepEqual(card, { key: 'old-card', title: 'Old Card', state: 'doing', body: 'old body', look: false, ask: null });

    // Confirm v2 states & task kind are now accepted on the upgraded DB.
    await pool.query(
      `insert into cards (project_id, key, title, state, holder, version, updated_by)
       values ($1, 'new-v2', 'New V2', 'queued', 'bot-v1', 1, 'agent:bot-v1')`,
      [proj.id],
    );
    await pool.query(
      `insert into messages (kind, agent_id, project_id, body)
       values ('task', 'bot-v1', $1, 'Task after upgrade')`,
      [proj.id],
    );
  });

  test('fails closed on tampered named constraint, NOT VALID constraint, or unknown pre-existing constraint', async (t) => {
    // 1. Tampered definition under expected v2 constraint name
    const p1 = await freshDatabase(t);
    await migrate(p1);
    await p1.query('alter table cards drop constraint cards_state_v2_check');
    await p1.query("alter table cards add constraint cards_state_v2_check check (state in ('todo', 'done'))");
    await assert.rejects(migrate(p1), /cards_state_v2_check/);

    // 2. NOT VALID named constraint
    const p2 = await freshDatabase(t);
    await migrate(p2);
    await p2.query('alter table messages drop constraint messages_card_you_link_check');
    await p2.query(
      "alter table messages add constraint messages_card_you_link_check check ((source <> 'card_you') or (kind = 'question' and card_id is not null)) not valid",
    );
    await assert.rejects(migrate(p2), /messages_card_you_link_check/);

    // 3. Unknown pre-existing constraint shape on cards.state
    const p3 = await freshDatabase(t);
    const v1Sql = execFileSync('git', ['show', `${V1_COMMIT}:schema.sql`], { cwd: REPO, encoding: 'utf8' });
    await p3.query(v1Sql);
    await p3.query('alter table cards drop constraint cards_state_check');
    await p3.query("alter table cards add constraint cards_custom_weird_check check (state in ('todo', 'custom'))");
    await assert.rejects(migrate(p3), /cards_state_v2_check/);

    // 4. Tampered literal casing in named constraint is rejected (case-preserving comparison)
    const p4 = await freshDatabase(t);
    await migrate(p4);
    await p4.query('alter table cards drop constraint cards_state_v2_check');
    await p4.query(
      "alter table cards add constraint cards_state_v2_check check (state in ('TODO', 'doing', 'queued', 'waiting', 'you', 'stopped', 'done'))",
    );
    await assert.rejects(migrate(p4), /cards_state_v2_check/);
  });

  test('works under Turkish ICU locale (tr-TR) for fresh init, v1 upgrade, and repeated starts', async (t) => {
    // 1. Fresh Turkish-locale database + repeated start
    const freshTr = await freshDatabase(t, { icuLocale: 'tr-TR' });
    // Confirm Turkish lower('I') produces dotless i in this database!
    const { rows: [probe] } = await freshTr.query("select lower('IS NOT NULL') as v");
    assert.notEqual(probe.v, 'is not null');
    await migrate(freshTr);
    const id1 = await getBoardInstanceId(freshTr);
    await migrate(freshTr);
    assert.equal(await getBoardInstanceId(freshTr), id1);

    // 2. Real v1 upgrade under Turkish locale + repeated start
    const upgTr = await freshDatabase(t, { icuLocale: 'tr-TR' });
    const v1Sql = execFileSync('git', ['show', `${V1_COMMIT}:schema.sql`], { cwd: REPO, encoding: 'utf8' });
    await upgTr.query(v1Sql);
    await migrate(upgTr);
    await migrate(upgTr);
    assert.match(await getBoardInstanceId(upgTr), /^[0-9a-f-]{36}$/);
  });
});
