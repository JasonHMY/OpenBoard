import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { isSqlite } from '../src/db.js';
import { startBoard } from './helpers.js';

const BASE = ['alpha', 'beta', 'gamma'];

// Three projects in a known order; beta is hidden and gamma sits under "Other", and both still take part.
async function setup(t) {
  const board = await startBoard();
  t.after(() => board.close());
  const owner = await board.owner();
  const extra = { alpha: {}, beta: { hidden: true }, gamma: { in_others: true } };
  for (const [i, name] of BASE.entries()) {
    const r = await owner('POST', '/owner/projects', { action: 'add', name, sort_order: i * 10, ...extra[name] });
    assert.equal(r.status, 201);
  }
  return {
    board,
    owner,
    reorder: (order, base) => owner('POST', '/owner/projects', {
      action: 'reorder', order, ...(base === undefined ? {} : { base_order: base }),
    }),
    names: async () => (await owner('GET', '/owner/state')).data.projects.map((p) => p.name),
    reorderAudits: async () => Number(
      (await board.pool.query("select count(*) as n from audit where action = 'project.reorder'")).rows[0].n,
    ),
  };
}

function assertStale(r) {
  assert.equal(r.status, 409);
  assert.equal(r.data.error, 'stale_order');
}

// Runs `send` while another transaction holds `block` open, then commits it. On PostgreSQL this waits until the
// requests are queued on a lock; SQLite has no lock view, so a short pause lets them reach the write queue.
async function whileBlocked(board, block, send, waiters) {
  const c = await board.pool.connect();
  let pending;
  try {
    await c.query('begin');
    await block(c);
    let settled = false;
    pending = send().finally(() => { settled = true; });
    if (isSqlite(board.pool)) {
      await new Promise((resolve) => setTimeout(resolve, 250));
    } else {
      for (let i = 0; i < 200 && !settled; i += 1) {
        const { rows } = await board.pool.query(
          "select count(*) as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'",
        );
        if (Number(rows[0].n) >= waiters) break;
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }
    await c.query('commit');
  } catch (error) {
    await c.query('rollback').catch(() => {});
    throw error;
  } finally {
    c.release();
  }
  return pending;
}

describe('POST /owner/projects reorder with base_order', () => {
  test('a current base_order reorders every project and can be undone', async (t) => {
    const s = await setup(t);
    const next = ['gamma', 'alpha', 'beta'];

    const moved = await s.reorder(next, BASE);
    assert.equal(moved.status, 200);
    assert.deepEqual(moved.data.projects.map((p) => p.name), next);
    assert.deepEqual(await s.names(), next);

    const undone = await s.reorder(BASE, next);
    assert.equal(undone.status, 200);
    assert.deepEqual(await s.names(), BASE);
    assert.equal(await s.reorderAudits(), 2);
  });

  test('a stale undo does not overwrite a later order', async (t) => {
    const s = await setup(t);
    const first = ['beta', 'alpha', 'gamma'];
    const later = ['beta', 'gamma', 'alpha'];
    assert.equal((await s.reorder(first, BASE)).status, 200);
    assert.equal((await s.reorder(later, first)).status, 200);

    assertStale(await s.reorder(BASE, first));
    assert.deepEqual(await s.names(), later);
    assert.equal(await s.reorderAudits(), 2);
  });

  test('changed membership or a partial list is stale', async (t) => {
    const s = await setup(t);
    assertStale(await s.reorder(['gamma', 'alpha'], ['alpha', 'gamma']));
    assertStale(await s.reorder(['gamma', 'beta', 'alpha', 'gone'], [...BASE, 'gone']));

    assert.equal((await s.owner('POST', '/owner/projects', { action: 'add', name: 'delta', sort_order: 30 })).status, 201);
    assertStale(await s.reorder(['gamma', 'beta', 'alpha'], BASE));
    assert.deepEqual(await s.names(), [...BASE, 'delta']);
    assert.equal(await s.reorderAudits(), 0);
  });

  test('base_order must be a name list and order a permutation of it', async (t) => {
    const s = await setup(t);
    const bad = [
      [BASE, null],
      [BASE, 'alpha,beta,gamma'],
      [BASE, []],
      [BASE, ['alpha', 'alpha', 'gamma']],
      [BASE, ['alpha', 'beta', 'bad name!']],
      [['beta', 'alpha'], BASE],
      [['beta', 'alpha', 'missing'], BASE],
    ];
    for (const [order, base] of bad) {
      const r = await s.reorder(order, base);
      assert.equal(r.status, 400, JSON.stringify({ order, base }));
      assert.equal(r.data.error, 'invalid_input');
    }
    assert.deepEqual(await s.names(), BASE);
    assert.equal(await s.reorderAudits(), 0);
  });

  test('omitting base_order keeps the previous partial reorder behaviour', async (t) => {
    const s = await setup(t);
    assert.equal((await s.reorder(['gamma', 'alpha'])).status, 200);
    assert.deepEqual(await s.names(), ['gamma', 'alpha', 'beta']);
    assert.equal((await s.reorder(['alpha', 'missing'])).status, 404);
  });

  test('of two concurrent reorders from the same base only one applies', async (t) => {
    const s = await setup(t);
    const orders = [['beta', 'alpha', 'gamma'], ['gamma', 'beta', 'alpha']];
    // Row locks held elsewhere make both requests arrive before either can write.
    const results = await whileBlocked(
      s.board,
      (c) => c.query('select name from projects order by name for update'),
      () => Promise.all(orders.map((order) => s.reorder(order, BASE))),
      2,
    );
    assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);
    assertStale(results.find((r) => r.status === 409));
    assert.deepEqual(await s.names(), orders[results.findIndex((r) => r.status === 200)]);
    assert.equal(await s.reorderAudits(), 1);
  });

  test('a project added by a transaction in flight makes the reorder stale', async (t) => {
    const s = await setup(t);
    const result = await whileBlocked(
      s.board,
      (c) => c.query("insert into projects (name, sort_order) values ('delta', 30)"),
      () => s.reorder(['gamma', 'beta', 'alpha'], BASE),
      1,
    );
    assertStale(result);
    assert.deepEqual(await s.names(), [...BASE, 'delta']);
    assert.equal(await s.reorderAudits(), 0);
  });

  test('a position changed by a transaction in flight makes the reorder stale', async (t) => {
    const s = await setup(t);
    const result = await whileBlocked(
      s.board,
      (c) => c.query("update projects set sort_order = 100 where name = 'alpha'"),
      () => s.reorder(['gamma', 'beta', 'alpha'], BASE),
      1,
    );
    assertStale(result);
    assert.deepEqual(await s.names(), ['beta', 'gamma', 'alpha']);
    assert.equal(await s.reorderAudits(), 0);
  });
});
