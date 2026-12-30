import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import { createPool, migrate } from '../src/db.js';
import { clientIp } from '../src/http.js';
import { runStdioMcpBridge } from '../src/mcp-stdio.js';
import {
  loadRelayState,
  relayTargetsPath,
  runRelayOnce,
  saveRelayState,
} from '../src/relay.js';
import { createRedactor, newAdminKey } from '../src/secrets.js';
import { REPO, startBoard, tempDir } from './helpers.js';

function writeTargets(home, obj) {
  const file = relayTargetsPath(home);
  fs.writeFileSync(file, `${JSON.stringify(obj, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

// Exercise both sides of the deadline without racing a short timer on a busy host.
async function expireHold(board, replyId) {
  const { rowCount } = await board.pool.query(
    'update messages set hold_until = $1 where id = cast($2 as bigint) and hold_until is not null',
    [new Date(Date.now() - 1000).toISOString(), replyId],
  );
  assert.equal(rowCount, 1);
}

async function startWebhookServer(t, handler) {
  const hits = [];
  const srv = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const raw = Buffer.concat(chunks);
    const entry = {
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: raw.length ? JSON.parse(raw.toString('utf8')) : null,
    };
    hits.push(entry);
    await handler(req, res, entry);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  t.after(() => new Promise((r) => srv.close(r)));
  return { url: `http://127.0.0.1:${port}/hook`, hits };
}

describe('Wave 1 Batch 1D-1: server-side 5s Undo, reply retry/reopen, relay pagination & state guards', () => {
  test('SQLite migrate() adds hold_until idempotently from v1 to v2 and never downgrades higher user_version', async (t) => {
    const dir = tempDir('wave1-1d1-mig');
    const dbPath = path.join(dir, 'board.db');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

    // Seed a legacy v1 SQLite database without messages.hold_until.
    const schemaV1 = fs.readFileSync(path.join(REPO, 'schema-sqlite.sql'), 'utf8')
      .replace(/^\s*hold_until\s+timestamptz,\s*$/m, '');
    assert.ok(!schemaV1.includes('hold_until'), 'test fixture must omit hold_until');
    const raw = new DatabaseSync(dbPath);
    raw.function('regexp', { deterministic: true }, (p, v) => (v == null ? 0 : new RegExp(p).test(String(v)) ? 1 : 0));
    raw.function('now', () => new Date().toISOString());
    raw.exec(schemaV1);
    raw.exec('pragma user_version = 1;');
    raw.close();
    fs.chmodSync(dbPath, 0o600);

    const pool = createPool(`sqlite:${dbPath}`);
    t.after(() => pool.end());
    await migrate(pool);

    const cols = (await pool.query("pragma table_info('messages')")).rows.map((r) => r.name);
    assert.ok(cols.includes('hold_until'), 'migrate() should add messages.hold_until');
    const vAfter = (await pool.query('pragma user_version')).rows[0].user_version;
    assert.equal(Number(vAfter), 2);

    // Higher schema versions must never be downgraded by repeated migrate().
    await pool.query('pragma user_version = 9');
    await migrate(pool);
    const vHigh = (await pool.query('pragma user_version')).rows[0].user_version;
    assert.equal(Number(vHigh), 9);
  });

  test('server-side Undo masks agent views, enforces the fetch barrier, and allows explicit ack by ID after release', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('Alpha');
    const tok = await board.addAgent('agent-a', {
      projects: ['Alpha'],
      channel: 'push-webhook',
      route: { target: 'local-hook' },
    });
    const owner = await board.owner();

    // Create a card in 'you' state.
    const created = await board.act(tok, 'write_card', {
      project: 'Alpha',
      key: 'ship-check',
      base: null,
      title: 'Ready to ship?',
      state: 'you',
      ask: 'Approve deploy?',
      options: ['Ship', 'Wait'],
    });
    assert.equal(created.status, 200);
    const baseV1 = created.data.card.write_base;

    const st1 = await owner('GET', '/owner/state');
    assert.equal(st1.status, 200);
    assert.equal(st1.data.questions.length, 1);
    const q1 = st1.data.questions[0];

    // Owner replies with a 5-second server-side undo hold window.
    const rep1 = await owner('POST', '/owner/reply', {
      question_id: q1.id_str,
      option: 'Ship',
      undo_window_ms: 5000,
    });
    assert.equal(rep1.status, 200);
    assert.ok(rep1.data.hold_until, 'hold_until should be returned');
    const reply1Id = rep1.data.reply_id_str;

    // Owner state sees waiting card + pending_undo metadata.
    const stHeld = await owner('GET', '/owner/state');
    const cardHeldOwner = stHeld.data.cards.find((c) => c.key === 'ship-check');
    assert.equal(cardHeldOwner.state, 'waiting');
    assert.equal(cardHeldOwner.pending_undo?.reply_id_str, reply1Id);
    assert.equal(cardHeldOwner.pending_undo?.question_id_str, q1.id_str);

    // Agent-side views mask the held card back to 'you' with no leaked answer.
    const readHeld = await board.act(tok, 'read_card', { project: 'Alpha', key: 'ship-check' });
    assert.equal(readHeld.status, 200);
    assert.equal(readHeld.data.card.state, 'you');
    assert.equal(readHeld.data.card.last_answer, null);
    assert.equal(readHeld.data.card.answered_at, null);

    const listYou = await board.act(tok, 'list_cards', { project: 'Alpha', state: 'you' });
    assert.equal(listYou.status, 200);
    assert.equal(listYou.data.cards.length, 1);
    assert.equal(listYou.data.cards[0].key, 'ship-check');
    assert.equal(listYou.data.cards[0].state, 'you');
    assert.equal('answered_at' in listYou.data.cards[0], false, 'list_cards must not add answered_at on held card');
    assert.equal('last_answer' in listYou.data.cards[0], false, 'list_cards must not add last_answer on held card');

    const listWaiting = await board.act(tok, 'list_cards', { project: 'Alpha', state: 'waiting' });
    assert.equal(listWaiting.status, 200);
    assert.equal(listWaiting.data.cards.length, 0);

    // Stale write_card 409 also masks current back to 'you' with no leaked answer.
    const staleWrite = await board.act(tok, 'write_card', {
      project: 'Alpha',
      key: 'ship-check',
      title: 'Stale overwrite attempt',
      state: 'doing',
      base: baseV1,
    });
    assert.equal(staleWrite.status, 409);
    assert.equal(staleWrite.data.why, 'stale-base');
    assert.equal(staleWrite.data.card.state, 'you');
    assert.equal(staleWrite.data.card.last_answer, null);

    // P1-1 regression: write_card with current write_base (v2) during hold window MUST reject 409 conflict
    // without leaking last_answer or mutating state (omit state, state='doing', state='you').
    const baseV2 = readHeld.data.card.write_base;
    for (const patch of [
      { body: 'Minor body tweak during hold' },
      { state: 'doing', title: 'Hijack to doing during hold' },
      { state: 'you', title: 'Re-ask during hold', ask: 'New ask?' },
    ]) {
      const heldWrite = await board.act(tok, 'write_card', {
        project: 'Alpha',
        key: 'ship-check',
        base: baseV2,
        ...patch,
      });
      assert.equal(heldWrite.status, 409);
      assert.equal(heldWrite.data.why, 'conflict');
      assert.equal(heldWrite.data.retryable, true);
      assert.equal(heldWrite.data.card, undefined);
      assert.equal(JSON.stringify(heldWrite.data).includes('Ship'), false);
    }

    // Queue a newer task (#N+1) right after held reply (#N).
    const taskRes = await owner('POST', '/owner/task', {
      agent_id: 'agent-a',
      project: 'Alpha',
      text: 'Follow up after decision',
    });
    assert.equal(taskRes.status, 200);
    const taskIdStr = taskRes.data.task_id_str;

    // Monotonic barrier: fetch_replies hides #N AND must not advance past #N to return #N+1.
    const fHeld = await board.act(tok, 'fetch_replies', { after: '0', limit: 20 });
    assert.equal(fHeld.status, 200);
    assert.equal(fHeld.data.replies.length, 0);
    assert.equal(fHeld.data.next_after_str, '0');

    // delivery_permit and ack_replies both refuse the held reply cleanly.
    const permHeld = await board.act(tok, 'delivery_permit', {
      reply_id: reply1Id,
      expected_route_version: fHeld.data.route_version,
    });
    assert.equal(permHeld.status, 409);
    assert.equal(permHeld.data.error, 'reply_held');

    const ackHeld = await board.act(tok, 'ack_replies', {
      receipts: [{ reply_id: reply1Id, status: 'delivered' }],
    });
    assert.equal(ackHeld.status, 200);
    assert.equal(ackHeld.data.receipts[0].status, 'held');

    // Owner clicks Undo within the 5-second window -> restores card to 'you' and reopens question.
    const undoRes = await owner('POST', '/owner/reply/undo', { reply_id: reply1Id });
    assert.equal(undoRes.status, 200);
    assert.equal(undoRes.data.undone, true);

    const stUndone = await owner('GET', '/owner/state');
    const cardUndone = stUndone.data.cards.find((c) => c.key === 'ship-check');
    assert.equal(cardUndone.state, 'you');
    assert.equal(cardUndone.last_answer, null);
    assert.equal(cardUndone.pending_undo, null);
    assert.equal(stUndone.data.questions.length, 1);
    assert.equal(stUndone.data.questions[0].id_str, q1.id_str);

    // Second undo on already-undone reply returns 409 undo_expired.
    const undoAgain = await owner('POST', '/owner/reply/undo', { reply_id: reply1Id });
    assert.equal(undoAgain.status, 409);
    assert.equal(undoAgain.data.error, 'undo_expired');

    // Now that #N is cancelled, monotonic barrier lifts and task #N+1 delivers immediately.
    const fAfterUndo = await board.act(tok, 'fetch_replies', { after: '0', limit: 20 });
    assert.equal(fAfterUndo.status, 200);
    assert.equal(fAfterUndo.data.replies.length, 1);
    assert.equal(fAfterUndo.data.replies[0].reply_id_str, taskIdStr);
    await board.act(tok, 'ack_replies', {
      receipts: [{ reply_id: taskIdStr, status: 'delivered' }],
    });

    // The second answer also stays out of the queue until its hold expires.
    const rep2 = await owner('POST', '/owner/reply', {
      question_id: q1.id_str,
      option: 'Wait',
      undo_window_ms: 15000,
    });
    assert.equal(rep2.status, 200);
    const reply2Id = rep2.data.reply_id_str;

    const beforeRelease = await board.act(tok, 'fetch_replies', {});
    assert.equal(beforeRelease.status, 200);
    assert.deepEqual(beforeRelease.data.replies, []);
    await expireHold(board, reply2Id);

    // After hold_until expires, undo is rejected and agent sees the answer.
    const undoExpired = await owner('POST', '/owner/reply/undo', { reply_id: reply2Id });
    assert.equal(undoExpired.status, 409);
    assert.equal(undoExpired.data.error, 'undo_expired');

    const readReleased = await board.act(tok, 'read_card', { project: 'Alpha', key: 'ship-check' });
    assert.equal(readReleased.data.card.state, 'waiting');
    assert.equal(readReleased.data.card.last_answer, 'Wait');

    // Moving the card after reading the answer does not claim or acknowledge it.
    const moved = await board.act(tok, 'write_card', {
      project: 'Alpha',
      key: 'ship-check',
      title: 'Holding per owner',
      state: 'doing',
      base: readReleased.data.card.write_base,
    });
    assert.equal(moved.status, 200);

    const { rows: pending } = await board.pool.query(
      'select receipt, acked_at, fetched_at from messages where id = cast($1 as bigint)',
      [reply2Id],
    );
    assert.equal(pending[0].receipt, null);
    assert.equal(pending[0].acked_at, null);
    assert.equal(pending[0].fetched_at, null);

    const direct = await board.act(tok, 'ack_replies', {
      receipts: [{ reply_id: reply2Id, status: 'delivered' }],
    });
    assert.equal(direct.status, 200);
    assert.equal(direct.data.receipts[0].status, 'delivered');
    assert.deepEqual((await board.act(tok, 'fetch_replies', {})).data.replies, []);
  });

  for (const [change, patch] of [
    ['renaming the card', { title: 'Updated title' }],
    ['asking another question', { state: 'you', ask: 'Which date?' }],
  ]) {
    test(`without read_card, ${change} preserves the original reply until explicit ack`, async (t) => {
      const board = await startBoard();
      t.after(() => board.close());
      await board.project('Alpha');
      const tok = await board.addAgent('writer', {
        permissions: { v: 1, projects: ['Alpha'], actions: ['write_card', 'ask_owner', 'fetch_replies', 'ack_replies'] },
      });
      const owner = await board.owner();
      const card = { project: 'Alpha', key: 'release' };
      const created = await board.act(tok, 'write_card', {
        ...card, base: null, title: 'Release', state: 'you', ask: 'Ship now?',
      });
      assert.equal(created.status, 200);
      const [question] = (await owner('GET', '/owner/state')).data.questions;
      const answer = await owner('POST', '/owner/reply', { question_id: question.id_str, text: 'Wait' });
      assert.equal(answer.status, 200);
      const replyId = answer.data.reply_id_str;

      // A writer without read_card gets the current base from a stale write.
      const stale = await board.act(tok, 'write_card', { ...card, base: created.data.card.write_base, ...patch });
      assert.equal(stale.status, 409);
      assert.equal(stale.data.card.last_answer, undefined);
      const saved = await board.act(tok, 'write_card', { ...card, base: stale.data.card.write_base, ...patch });
      assert.equal(saved.status, 200);
      assert.equal(saved.data.card.last_answer, undefined);

      const first = await board.act(tok, 'fetch_replies', {});
      assert.equal(first.data.replies.length, 1);
      const [reply] = first.data.replies;
      assert.equal(reply.reply_id_str, replyId);
      assert.equal(reply.question_id_str, question.id_str);
      assert.equal(reply.question, 'Ship now?');
      assert.equal(reply.text, 'Wait');
      assert.ok(reply.claimed_at);

      const moved = await board.act(tok, 'write_card', {
        ...card, base: saved.data.card.write_base, state: 'doing',
      });
      assert.equal(moved.status, 200);
      const again = await board.act(tok, 'fetch_replies', {});
      assert.deepEqual(again.data.replies, [reply], 'a write must preserve the reply and its first claim time');
      const ack = await board.act(tok, 'ack_replies', {
        receipts: [{ reply_id: replyId, status: 'delivered' }],
      });
      assert.equal(ack.data.receipts[0].status, 'delivered');
      assert.deepEqual((await board.act(tok, 'fetch_replies', {})).data.replies, []);
    });
  }

  test('POST /owner/reply/retry supports retry & reopen with full guards, superseded_by, reply_issue, agent_stale, due_at reset, and key secret block', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('Beta');
    const tok = await board.addAgent('agent-b', { projects: ['Beta'] });
    const owner = await board.owner();

    // Secret in card key is rejected with credential_blocked (both mixed-case and lowercase wbm_).
    for (const secretKey of [newAdminKey(), `wbm_${'a'.repeat(43)}`]) {
      const badKey = await board.act(tok, 'write_card', {
        project: 'Beta',
        key: secretKey,
        base: null,
        title: 'Secret key',
        state: 'doing',
      });
      assert.equal(badKey.status, 422);
      assert.equal(badKey.data.why, 'credential_blocked');
    }

    // Create doing card with due_at, then move to you -> stale due_at must be cleared.
    const dueIso = new Date(Date.now() + 3600_000).toISOString();
    const c1 = await board.act(tok, 'write_card', {
      project: 'Beta',
      key: 'retry-card',
      base: null,
      title: 'Choose option',
      state: 'doing',
      due_at: dueIso,
    });
    assert.equal(c1.status, 200);
    assert.ok(c1.data.card.due_at);

    const c2 = await board.act(tok, 'write_card', {
      project: 'Beta',
      key: 'retry-card',
      title: 'Choose option',
      state: 'you',
      ask: 'First question?',
      options: ['A', 'B'],
      base: c1.data.card.write_base,
    });
    assert.equal(c2.status, 200);
    assert.equal(c2.data.card.due_at, null, 'transition into you should clear stale due_at');

    const stQ1 = await owner('GET', '/owner/state');
    const qOld = stQ1.data.questions[0];

    // Agent updates the you card -> supersedes qOld with qNew via 3-step superseded_by link.
    const c3 = await board.act(tok, 'write_card', {
      project: 'Beta',
      key: 'retry-card',
      title: 'Choose option v2',
      state: 'you',
      ask: 'Updated question?',
      options: ['A', 'B', 'C'],
      base: c2.data.card.write_base,
    });
    assert.equal(c3.status, 200);

    // Replying to superseded qOld returns 409 question_superseded (distinct from agent_revoked).
    const staleAns = await owner('POST', '/owner/reply', { question_id: qOld.id_str, option: 'A' });
    assert.equal(staleAns.status, 409);
    assert.equal(staleAns.data.error, 'question_superseded');

    const stQ2 = await owner('GET', '/owner/state');
    const qNew = stQ2.data.questions.find((q) => q.key === 'retry-card');
    assert.ok(qNew && qNew.id_str !== qOld.id_str);
    const oldInAnswered = stQ2.data.answered.find((q) => q.id_str === qOld.id_str);
    assert.equal(oldInAnswered.superseded_by_str, qNew.id_str);

    // Owner answers qNew; relay fetches and reports receipt = 'failed'.
    const ans1 = await owner('POST', '/owner/reply', { question_id: qNew.id_str, option: 'B' });
    assert.equal(ans1.status, 200);
    const r1Id = ans1.data.reply_id_str;

    const fetched1 = await board.act(tok, 'fetch_replies', { after: '0', limit: 20 });
    assert.equal(fetched1.data.replies.length, 1);
    assert.equal(fetched1.data.replies[0].reply_id_str, r1Id);

    const ackFail = await board.act(tok, 'ack_replies', {
      receipts: [{ reply_id: r1Id, status: 'failed', refusal: 'target offline' }],
    });
    assert.equal(ackFail.status, 200);

    // ownerState surfaces reply_issue on waiting card and 1 row in answered.
    const stFailed = await owner('GET', '/owner/state');
    const cardFailed = stFailed.data.cards.find((c) => c.key === 'retry-card');
    assert.equal(cardFailed.reply_issue?.reply_id_str, r1Id);
    assert.equal(cardFailed.reply_issue?.status, 'failed');
    assert.equal(cardFailed.reply_issue?.refusal, 'target offline');
    assert.equal(cardFailed.reply_issue?.agent_revoked, false);

    // Owner retries the failed reply -> creates r2, supersedes r1, zero duplicates in answered.
    const retried = await owner('POST', '/owner/reply/retry', { reply_id: r1Id, action: 'retry' });
    assert.equal(retried.status, 200);
    assert.equal(retried.data.action, 'retry');
    assert.equal(retried.data.superseded_reply_id_str, r1Id);
    const r2Id = retried.data.reply_id_str;
    assert.notEqual(r2Id, r1Id);

    // Retrying already-superseded r1 returns 409 already_handled; non-string action returns 400 invalid_input.
    const badAction = await owner('POST', '/owner/reply/retry', { reply_id: r1Id, action: ['retry'] });
    assert.equal(badAction.status, 400);
    assert.equal(badAction.data.error, 'invalid_input');

    const dupRetry = await owner('POST', '/owner/reply/retry', { reply_id: r1Id, action: 'retry' });
    assert.equal(dupRetry.status, 409);
    assert.equal(dupRetry.data.error, 'already_handled');

    const stRetried = await owner('GET', '/owner/state');
    const answeredForQNew = stRetried.data.answered.filter((q) => q.id_str === qNew.id_str);
    assert.equal(answeredForQNew.length, 1, 'answered must never duplicate rows after retry');
    assert.equal(answeredForQNew[0].reply_id_str, r2Id);

    // Agent fetches r2 and acks 'checking', then owner chooses 'reopen' -> restores card to 'you'.
    const fetched2 = await board.act(tok, 'fetch_replies', { after: r1Id, limit: 20 });
    assert.equal(fetched2.data.replies.length, 1);
    assert.equal(fetched2.data.replies[0].reply_id_str, r2Id);
    await board.act(tok, 'ack_replies', {
      receipts: [{ reply_id: r2Id, status: 'checking', refusal: 'delivery uncertain' }],
    });

    const reopened = await owner('POST', '/owner/reply/retry', { reply_id: r2Id, action: 'reopen' });
    assert.equal(reopened.status, 200);
    assert.equal(reopened.data.action, 'reopen');

    const stReopened = await owner('GET', '/owner/state');
    const cardReopened = stReopened.data.cards.find((c) => c.key === 'retry-card');
    assert.equal(cardReopened.state, 'you');
    assert.equal(cardReopened.last_answer, null);
    assert.equal(cardReopened.reply_issue, null);
    assert.ok(stReopened.data.questions.some((q) => q.id_str === qNew.id_str));

    // Re-answer, fail, then agent moves card to doing -> retry & reopen both reject 409 card_state_changed.
    const ans3 = await owner('POST', '/owner/reply', { question_id: qNew.id_str, option: 'C' });
    const r3Id = ans3.data.reply_id_str;
    await board.act(tok, 'ack_replies', {
      receipts: [{ reply_id: r3Id, status: 'failed', refusal: 'timeout' }],
    });
    const curCard = await board.act(tok, 'read_card', { project: 'Beta', key: 'retry-card' });
    const movedDoing = await board.act(tok, 'write_card', {
      project: 'Beta',
      key: 'retry-card',
      title: 'Agent moved on',
      state: 'doing',
      base: curCard.data.card.write_base,
    });
    assert.equal(movedDoing.status, 200);

    const retryMoved = await owner('POST', '/owner/reply/retry', { reply_id: r3Id, action: 'retry' });
    assert.equal(retryMoved.status, 409);
    assert.equal(retryMoved.data.error, 'card_state_changed');
    const reopenMoved = await owner('POST', '/owner/reply/retry', { reply_id: r3Id, action: 'reopen' });
    assert.equal(reopenMoved.status, 409);
    assert.equal(reopenMoved.data.error, 'card_state_changed');

    // agent_stale reflects >2h silence on a doing card, and revoked agent returns 409 agent_revoked.
    const stFresh = await owner('GET', '/owner/state');
    assert.equal(stFresh.data.cards.find((c) => c.key === 'retry-card').agent_stale, false);

    const threeHoursAgo = new Date(Date.now() - 3 * 3600_000).toISOString();
    await board.pool.query('update agents set last_seen_at = $2 where id = $1', ['agent-b', threeHoursAgo]);
    const stStale = await owner('GET', '/owner/state');
    assert.equal(stStale.data.cards.find((c) => c.key === 'retry-card').agent_stale, true);

    // Open a fresh question and a historical done card, then revoke agent ->
    // ownerReply returns 409 agent_revoked and historical done card stays agent_stale=false.
    const cDone = await board.act(tok, 'write_card', {
      project: 'Beta',
      key: 'done-card',
      base: null,
      title: 'Finished earlier',
      state: 'done',
    });
    assert.equal(cDone.status, 200);
    const cYou = await board.act(tok, 'write_card', {
      project: 'Beta',
      key: 'revoke-card',
      base: null,
      title: 'About to revoke',
      state: 'you',
      ask: 'Still there?',
    });
    assert.equal(cYou.status, 200);
    const qRev = (await owner('GET', '/owner/state')).data.questions.find((q) => q.key === 'revoke-card');
    const revRes = await board.admin('POST', '/admin/agents/agent-b/revoke', {});
    assert.equal(revRes.status, 200);

    const stAfterRev = await owner('GET', '/owner/state');
    assert.equal(stAfterRev.data.cards.find((c) => c.key === 'done-card').agent_stale, false);
    assert.equal(stAfterRev.data.cards.find((c) => c.key === 'revoke-card').agent_stale, true);

    const ansRevoked = await owner('POST', '/owner/reply', { question_id: qRev.id_str, text: 'Yes' });
    assert.equal(ansRevoked.status, 409);
    assert.equal(ansRevoked.data.error, 'agent_revoked');

    // Also test standalone ask_owner delivered reply -> retry rejected with 409 already_delivered.
    const tok2 = await board.addAgent('agent-b2', { projects: ['Beta'] });
    const askStandalone = await board.act(tok2, 'ask_owner', { project: 'Beta', question: 'Deploy docs?' });
    assert.equal(askStandalone.status, 200);
    const qStandalone = (await owner('GET', '/owner/state')).data.questions.find((q) => q.agent_id === 'agent-b2');
    const repS = await owner('POST', '/owner/reply', { question_id: qStandalone.id_str, text: 'Yes' });
    assert.equal(repS.status, 200);
    await board.act(tok2, 'ack_replies', {
      receipts: [{ reply_id: repS.data.reply_id_str, status: 'delivered' }],
    });
    const retryDelivered = await owner('POST', '/owner/reply/retry', {
      reply_id: repS.data.reply_id_str,
      action: 'retry',
    });
    assert.equal(retryDelivered.status, 409);
    assert.equal(retryDelivered.data.error, 'already_delivered');
  });

  test('relay.js paginates past >20 skipped items in a single poll tick and leaves 409 reply_held untouched for later delivery', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('Gamma');
    const tok = await board.addAgent('agent-r', {
      projects: ['Gamma'],
      channel: 'push-webhook',
      route: { target: 'local-hook' },
    });
    const owner = await board.owner();

    const home = tempDir('wave1-1d1-relay');
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const hook = await startWebhookServer(t, async (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });

    writeTargets(home, {
      version: 1,
      targets: {
        'local-hook': {
          type: 'webhook',
          url: hook.url,
          allow_local_http: true,
          allowed_agent_ids: ['agent-r'],
        },
      },
    });

    // Seed 24 tasks; mark the first 21 as skipped_terminal in local relay-state.json so page 1 (20 items)
    // is completely filled with unacked local-terminal items and items #22..#24 sit on page 2.
    const taskIds = [];
    for (let i = 1; i <= 24; i += 1) {
      const r = await owner('POST', '/owner/task', {
        agent_id: 'agent-r',
        project: 'Gamma',
        text: `Batch task #${i}`,
      });
      assert.equal(r.status, 200);
      taskIds.push(r.data.task_id_str);
    }

    const { rows: metaRows } = await board.pool.query('select instance_id from board_meta where id = 1');
    const instanceId = metaRows[0].instance_id;
    const preState = loadRelayState(home);
    for (let i = 0; i < 21; i += 1) {
      const idStr = taskIds[i];
      preState.items[`${instanceId}:agent-r:${idStr}`] = {
        board_instance_id: instanceId,
        agent_id: 'agent-r',
        reply_id_str: idStr,
        route_version: 1,
        status: 'skipped_terminal',
        reason: 'prefilled',
        updated_at: new Date().toISOString(),
      };
    }
    saveRelayState(home, preState);

    const agentsList = [{ id: 'agent-r', token: tok }];

    // Single poll tick must paginate past page 1 and deliver tasks #22..#24 without head-of-line starvation.
    const sum1 = await runRelayOnce({ home, baseUrl: board.base, agents: agentsList });
    assert.equal(sum1.delivered, 3);
    assert.equal(sum1.skipped, 21);
    assert.deepEqual(
      hook.hits.map((h) => h.body.reply_id_str),
      taskIds.slice(21),
    );

    // Verify hold_until reply is skipped non-destructively during window and delivers cleanly after release.
    const youCard = await board.act(tok, 'write_card', {
      project: 'Gamma',
      key: 'held-relay',
      base: null,
      title: 'Relay hold check',
      state: 'you',
      ask: 'Confirm?',
      options: ['Go'],
    });
    assert.equal(youCard.status, 200);
    const qHeld = (await owner('GET', '/owner/state')).data.questions.find((q) => q.key === 'held-relay');
    const repHeld = await owner('POST', '/owner/reply', {
      question_id: qHeld.id_str,
      option: 'Go',
      undo_window_ms: 15000,
    });
    assert.equal(repHeld.status, 200);
    const heldId = repHeld.data.reply_id_str;

    const sumDuring = await runRelayOnce({ home, baseUrl: board.base, agents: agentsList });
    assert.equal(sumDuring.delivered, 0);

    await expireHold(board, heldId);
    const sumAfter = await runRelayOnce({ home, baseUrl: board.base, agents: agentsList });
    assert.equal(sumAfter.delivered, 1);
    assert.equal(hook.hits[hook.hits.length - 1].body.reply_id_str, heldId);
  });

  test('1B/1C P2/P3 polish: hex IPv4-mapped IPv6 clientIp, wbm_ redactor, and mcp-stdio oversized-line recovery', async (t) => {
    const fakeReq = (remoteAddress, xff) => ({
      socket: { remoteAddress },
      headers: xff === undefined ? {} : { 'x-forwarded-for': xff },
    });
    assert.equal(clientIp(fakeReq('::ffff:7f00:1', '203.0.113.5'), { trustProxy: false }), '127.0.0.1');
    assert.equal(clientIp(fakeReq('::ffff:7f00:1', '::ffff:cb00:7105, 10.0.0.2'), { trustProxy: true }), '203.0.113.5');

    const wbm = newAdminKey();
    const r = createRedactor(wbm);
    assert.equal(r(`token=${wbm}`), 'token=wbm_****');

    // Oversized line (>256KB) in runStdioMcpBridge emits -32600 once, discards remainder, and processes next valid line.
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('McpProj');
    const tok = await board.addAgent('agent-mcp', { projects: ['McpProj'] });

    const stdin = new PassThrough();
    const stdout = new PassThrough();
    const stderr = new PassThrough();
    const outChunks = [];
    stdout.on('data', (c) => outChunks.push(c.toString('utf8')));

    const bridgePromise = runStdioMcpBridge({ url: board.base, token: tok, stdin, stdout, stderr });

    // Send an oversized line split across multiple chunks (without newline first) to exercise discarding mode.
    stdin.write('{"jsonrpc":"2.0","id":1,"method":"ping","params":{"pad":"');
    stdin.write('x'.repeat(270 * 1024));
    stdin.write('y'.repeat(10 * 1024));
    stdin.write('"}}\n');
    stdin.write('{"jsonrpc":"2.0","id":2,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}\n');
    stdin.end();

    const code = await bridgePromise;
    assert.equal(code, 0);
    const lines = outChunks.join('').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines.length, 2);
    assert.equal(lines[0].error.code, -32600);
    assert.equal(lines[1].id, 2);
    assert.ok(lines[1].result?.serverInfo?.name, 'next valid line after oversized line should succeed');
  });
});
