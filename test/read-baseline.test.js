import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { startBoard } from './helpers.js';

describe('Batch 2A-2: v2-read-baseline compatible read & rollback safety', () => {
  test('write_card rejects all 4 edits onto an existing you card while ownerReply and releaseAgent work cleanly', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    const tokA = await board.addAgent('agent-a');
    const tokB = await board.addAgent('agent-b');
    const owner = await board.owner();

    // Seed a synthetic v2 'you' card + open card_you question directly (simulating rollback from 2B).
    const { rows: [proj] } = await board.pool.query("select id from projects where name = 'app'");
    const { rows: [card] } = await board.pool.query(
      `insert into cards (project_id, key, title, state, body, holder, version, ask, suggest, options, updated_by)
       values ($1, 'c-you', 'Need sign-off', 'you', 'Details', 'agent-a', 1, 'Deploy now?', 'Yes', '["Approve","Wait"]'::jsonb, 'agent:agent-a')
       returning id`,
      [proj.id],
    );
    const { rows: [q] } = await board.pool.query(
      `insert into messages (kind, source, card_id, agent_id, project_id, card_key, body, suggest, options)
       values ('question', 'card_you', $1, 'agent-a', $2, 'c-you', 'Deploy now?', 'Yes', '["Approve","Wait"]'::jsonb)
       returning id`,
      [card.id, proj.id],
    );

    const read1 = await board.act(tokA, 'read_card', { project: 'app', key: 'c-you' });
    assert.equal(read1.status, 200);
    assert.equal(read1.data.card.state, 'you');
    const base = read1.data.card.write_base;

    // 1. Same holder updating title (omitting state) -> 409 conflict
    const rSame = await board.act(tokA, 'write_card', { project: 'app', key: 'c-you', base, title: 'Renamed' });
    assert.equal(rSame.status, 409);
    assert.equal(rSame.data.why, 'conflict');

    // 2. Different holder omitting state -> 409 conflict
    const rOtherOmit = await board.act(tokB, 'write_card', { project: 'app', key: 'c-you', base, title: 'Hijack' });
    assert.equal(rOtherOmit.status, 409);
    assert.equal(rOtherOmit.data.why, 'conflict');

    // 3. Different holder explicit state change -> 409 conflict
    const rOtherLeave = await board.act(tokB, 'write_card', { project: 'app', key: 'c-you', base, state: 'done' });
    assert.equal(rOtherLeave.status, 409);

    // 4. Same holder explicit state change -> 409 conflict
    const rSameLeave = await board.act(tokA, 'write_card', { project: 'app', key: 'c-you', base, state: 'doing' });
    assert.equal(rSameLeave.status, 409);

    // Owner answers the card_you question -> atomically moves card to waiting and records last_answer.
    const rep = await owner('POST', '/owner/reply', { question_id: String(q.id), option: 'Approve' });
    assert.equal(rep.status, 200);
    const read2 = await board.act(tokA, 'read_card', { project: 'app', key: 'c-you' });
    assert.equal(read2.data.card.state, 'waiting');

    // Duplicate answer -> 409 already_answered.
    const dup = await owner('POST', '/owner/reply', { question_id: String(q.id), option: 'Wait' });
    assert.equal(dup.status, 409);
    assert.equal(dup.data.error, 'already_answered');

    // Agent fetches reply with option kind preserved.
    const fetched = await board.act(tokA, 'fetch_replies', {});
    assert.equal(fetched.status, 200);
    assert.equal(fetched.data.replies.length, 1);
    assert.equal(fetched.data.replies[0].kind, 'option');
    assert.equal(fetched.data.replies[0].message_type, 'reply');
    assert.match(fetched.data.board_instance_id, /^[0-9a-f-]{36}$/);

    // Release an agent holding a second synthetic 'you' card -> card returns to waiting, holder null, question withdrawn.
    const { rows: [card2] } = await board.pool.query(
      `insert into cards (project_id, key, title, state, holder, version, ask, updated_by)
       values ($1, 'c-you-2', 'Held by B', 'you', 'agent-b', 1, 'Continue?', 'agent:agent-b') returning id`,
      [proj.id],
    );
    const { rows: [q2] } = await board.pool.query(
      `insert into messages (kind, source, card_id, agent_id, project_id, card_key, body)
       values ('question', 'card_you', $1, 'agent-b', $2, 'c-you-2', 'Continue?') returning id`,
      [card2.id, proj.id],
    );
    assert.equal((await board.admin('POST', '/admin/agents/agent-b/revoke', {})).status, 200);
    assert.equal((await board.admin('POST', '/admin/agents/agent-b/release', {})).status, 200);
    const { rows: [afterCard2] } = await board.pool.query('select state, holder from cards where id = $1', [card2.id]);
    assert.deepEqual(afterCard2, { state: 'waiting', holder: null });
    assert.equal((await owner('POST', '/owner/reply', { question_id: String(q2.id), text: 'Too late' })).status, 409);
  });

  test('open_tasks paginates 205 unresolved tasks without truncation, distinguishes owner cancel vs agent revoke, and prevents double-retry', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    const tokA = await board.addAgent('agent-a');
    const tokB = await board.addAgent('agent-b');
    const owner = await board.owner();
    const { rows: [proj] } = await board.pool.query("select id from projects where name = 'app'");

    // Seed 205 open tasks for agent-a and 5 delivered tasks.
    const openIds = [];
    for (let i = 1; i <= 205; i++) {
      const { rows: [m] } = await board.pool.query(
        "insert into messages (kind, agent_id, project_id, body) values ('task', 'agent-a', $1, $2) returning id",
        [proj.id, `Open task ${i}`],
      );
      openIds.push(String(m.id));
    }
    for (let i = 1; i <= 5; i++) {
      await board.pool.query(
        "insert into messages (kind, agent_id, project_id, body, fetched_at, acked_at, receipt) values ('task', 'agent-a', $1, $2, now(), now(), 'delivered')",
        [proj.id, `Done task ${i}`],
      );
    }

    // Page 1 (200) + Page 2 (5) returns all 205 open tasks with zero truncation.
    const p1 = await owner('GET', '/owner/state');
    assert.equal(p1.status, 200);
    assert.equal(p1.data.open_tasks.length, 200);
    assert.equal(p1.data.open_tasks_total, 205);
    assert.equal(p1.data.has_more_open_tasks, true);
    assert.equal(p1.data.recent_tasks.length, 5);

    const p2 = await owner('GET', `/owner/state?tasks_after=${p1.data.open_tasks_next_after}`);
    assert.equal(p2.status, 200);
    assert.equal(p2.data.open_tasks.length, 5);
    assert.equal(p2.data.has_more_open_tasks, false);
    const seenIds = p1.data.open_tasks.concat(p2.data.open_tasks).map((x) => x.id_str);
    assert.deepEqual(seenIds, openIds);

    // Owner cancels task #1 -> leaves open_tasks permanently, enters recent_tasks, cannot be retried or double-cancelled.
    const cancel1 = await owner('POST', '/owner/task/withdraw', { task_id: openIds[0] });
    assert.equal(cancel1.status, 200);
    assert.equal((await owner('POST', '/owner/task/withdraw', { task_id: openIds[0] })).status, 409);
    const retryCancelled = await owner('POST', '/owner/task/retry', { task_id: openIds[0], agent_id: 'agent-b' });
    assert.equal(retryCancelled.status, 409);
    assert.equal(retryCancelled.data.error, 'already_cancelled');

    // Agent fetches task #2 and #3; task #2 gets checking receipt WITH persisted refusal reason.
    const f1 = await board.act(tokA, 'fetch_replies', { limit: 2 });
    assert.equal(f1.status, 200);
    assert.equal(f1.data.replies.length, 2);
    assert.equal(f1.data.replies[0].reply_id_str, openIds[1]);
    assert.equal(f1.data.replies[0].message_type, 'task');
    assert.equal(f1.data.replies[0].kind, 'task');
    assert.equal(f1.data.replies[0].question_id, null);
    assert.equal(f1.data.replies[0].question_id_str, null);

    // Out-of-order batch ack: task #3 delivered, task #2 checking with reason.
    const ack = await board.act(tokA, 'ack_replies', {
      receipts: [
        { reply_id: openIds[2], status: 'delivered' },
        { reply_id: openIds[1], status: 'checking', refusal: 'delivery_outcome_uncertain' },
      ],
    });
    assert.equal(ack.status, 200);
    const { rows: [t2Row] } = await board.pool.query('select receipt, refusal from messages where id = $1', [openIds[1]]);
    assert.deepEqual(t2Row, { receipt: 'checking', refusal: 'delivery_outcome_uncertain' });

    // Delivered task #3 cannot be cancelled or retried.
    assert.equal((await owner('POST', '/owner/task/withdraw', { task_id: openIds[2] })).status, 409);
    assert.equal((await owner('POST', '/owner/task/retry', { task_id: openIds[2], agent_id: 'agent-b' })).status, 409);

    // Claimed task #4 requires force_claimed=true and returns warning.
    const f2 = await board.act(tokA, 'fetch_replies', { limit: 1 });
    assert.equal(f2.data.replies[0].reply_id_str, openIds[3]);
    const noForce = await owner('POST', '/owner/task/retry', { task_id: openIds[3], agent_id: 'agent-b' });
    assert.equal(noForce.status, 409);
    assert.equal(noForce.data.error, 'task_already_claimed');

    // Concurrent double-retry on task #4 -> exactly ONE succeeds (with warning), the other gets 409 already_superseded!
    const [rt1, rt2] = await Promise.all([
      owner('POST', '/owner/task/retry', { task_id: openIds[3], agent_id: 'agent-b', force_claimed: true }),
      owner('POST', '/owner/task/retry', { task_id: openIds[3], agent_id: 'agent-b', force_claimed: true }),
    ]);
    const statuses = [rt1.status, rt2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409]);
    const okRetry = rt1.status === 200 ? rt1 : rt2;
    assert.equal(okRetry.data.warning, 'prior_recipient_may_have_executed');

    // Revoking & releasing agent-a returns its unacked tasks (with cancelled_at NULL) so they stay retryable!
    assert.equal((await board.admin('POST', '/admin/agents/agent-a/revoke', {})).status, 200);
    const rel = await board.admin('POST', '/admin/agents/agent-a/release', {});
    assert.equal(rel.status, 200);
    assert.ok(rel.data.tasks_returned >= 200);
    const retryReturned = await owner('POST', '/owner/task/retry', { task_id: openIds[4], agent_id: 'agent-b' });
    assert.equal(retryReturned.status, 200);
    assert.ok(retryReturned.data.task_id_str);
    // Agent B can now fetch the reassigned tasks.
    const fb = await board.act(tokB, 'fetch_replies', {});
    assert.equal(fb.status, 200);
    assert.equal(fb.data.replies.length, 2);
  });

  test('fetch_replies FOR UPDATE prevents stale task delivery when owner withdraws concurrently', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    const tokA = await board.addAgent('agent-a');
    const owner = await board.owner();
    const { rows: [proj] } = await board.pool.query("select id from projects where name = 'app'");
    const { rows: [m] } = await board.pool.query(
      "insert into messages (kind, agent_id, project_id, body) values ('task', 'agent-a', $1, 'Race task') returning id",
      [proj.id],
    );

    // Hold row lock in a manual transaction mimicking owner withdraw starting first, start fetch_replies, then commit cancel.
    const client = await board.pool.connect();
    try {
      await client.query('begin');
      await client.query('select id from messages where id = $1 for update', [m.id]);
      const fetchPromise = board.act(tokA, 'fetch_replies', {});
      await new Promise((r) => setTimeout(r, 80));
      await client.query('update messages set cancelled_at = now(), withdrawn_at = now() where id = $1', [m.id]);
      await client.query('commit');
      const fetched = await fetchPromise;
      assert.equal(fetched.status, 200);
      assert.equal(fetched.data.replies.length, 0, 'cancelled task must never leak to waiting fetch_replies');
    } finally {
      client.release();
    }

    // Also test bigint boundary (> 2^63 - 1 rejected; cursor '0' accepted).
    const badAfter = await board.act(tokA, 'fetch_replies', { after: '9223372036854775808' });
    assert.equal(badAfter.status, 400);
    const okZero = await board.act(tokA, 'fetch_replies', { after: '0' });
    assert.equal(okZero.status, 200);
    const badWithdraw = await owner('POST', '/owner/task/withdraw', { task_id: '9223372036854775808' });
    assert.equal(badWithdraw.status, 400);
  });
});
