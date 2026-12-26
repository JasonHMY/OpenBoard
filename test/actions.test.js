import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startBoard } from './helpers.js';

const fakeToken = (ch) => `wba_${ch.repeat(43)}`;

describe('agent HTTP API', () => {
  let board;
  let full;
  let reader;
  before(async () => {
    board = await startBoard();
    await board.project('alpha');
    await board.project('beta');
    full = await board.addAgent('agent-full');
    reader = await board.addAgent('agent-reader', {
      permissions: { v: 1, projects: ['alpha'], actions: ['list_projects', 'list_cards', 'read_card', 'fetch_replies', 'ack_replies'] },
    });
  });
  after(() => board.close());

  test('list_projects follows the project permission', async () => {
    const a = await board.act(full, 'list_projects');
    assert.equal(a.status, 200);
    assert.deepEqual(a.data.projects.map((p) => p.name), ['alpha', 'beta']);
    const r = await board.act(reader, 'list_projects');
    assert.deepEqual(r.data.projects.map((p) => p.name), ['alpha']);
  });

  test('write needs the base it read and refuses a stale one', async () => {
    const created = await board.act(full, 'write_card', { project: 'alpha', key: 'task-1', base: null, title: 'First', state: 'doing' });
    assert.equal(created.status, 200);
    assert.equal(created.data.status, 'adopted');
    assert.equal(created.data.card.version, 1);
    assert.equal(created.data.card.holder, 'agent-full');

    const again = await board.act(full, 'write_card', { project: 'alpha', key: 'task-1', base: null, title: 'Dup' });
    assert.equal(again.status, 409);
    assert.equal(again.data.why, 'stale-base');
    assert.equal(again.data.card.version, 1);

    const read = await board.act(full, 'read_card', { project: 'alpha', key: 'task-1' });
    assert.equal(read.status, 200);
    const base1 = read.data.card.write_base;
    const v2 = await board.act(full, 'write_card', { project: 'alpha', key: 'task-1', base: base1, body: 'progress' });
    assert.equal(v2.status, 200);
    assert.equal(v2.data.card.version, 2);
    assert.equal(v2.data.card.title, 'First');

    const stale = await board.act(full, 'write_card', { project: 'alpha', key: 'task-1', base: base1, state: 'done' });
    assert.equal(stale.status, 409);
    assert.deepEqual([stale.data.ok, stale.data.status, stale.data.why, stale.data.retryable], [false, 'rejected', 'stale-base', true]);
    assert.equal(stale.data.card.version, 2);
    assert.equal(stale.data.card.write_base, v2.data.card.write_base);

    const missing = await board.act(full, 'write_card', { project: 'alpha', key: 'task-1', state: 'done' });
    assert.equal(missing.status, 400);
    assert.equal(missing.data.why, 'invalid-input');

    const forged = await board.act(full, 'write_card', { project: 'alpha', key: 'task-1', base: `2.${'A'.repeat(22)}`, state: 'done' });
    assert.equal(forged.status, 400);
    assert.equal(forged.data.why, 'invalid-input');

    const nothing = await board.act(full, 'read_card', { project: 'alpha', key: 'no-such-card' });
    assert.equal(nothing.status, 200);
    assert.equal(nothing.data.card, null);
  });

  test('list_cards applies the final state before the limit across tied timestamps', async (t) => {
    const b = await startBoard();
    t.after(() => b.close());
    await b.project('web');
    const token = await b.addAgent('builder');
    const owner = await b.owner();
    const list = async (state, project) => {
      const result = await b.act(token, 'list_cards', { state, project });
      assert.equal(result.status, 200);
      return result.data.cards.map((c) => c.key);
    };
    const write = await b.act(token, 'write_card', { project: 'web', key: 'first', title: 'First', state: 'you', ask: 'Ready?', base: null });
    assert.equal(write.status, 200);
    const q = (await owner('GET', '/owner/state')).data.questions[0];
    assert.equal((await owner('POST', '/owner/reply', { question_id: q.id_str, text: 'Yes', undo_window_ms: 15000 })).status, 200);
    await b.pool.query(`with recursive seq(n) as (select 1 union all select n + 1 from seq where n < 1000)
      insert into cards (project_id, key, title, state, version, updated_by, updated_at)
      select c.project_id, 'other-' || n, 'Other', 'waiting', 1, 'owner', c.updated_at from cards c cross join seq where c.key = 'first'`);
    for (const project of [undefined, 'web']) {
      assert.deepEqual(await list('you', project), ['first']);
      assert.equal((await list('waiting', project)).length, 500);
    }
    await b.pool.query("update cards set state = 'done' where key = 'other-1'");
    assert.deepEqual(await list('you'), ['first']);
    await b.pool.query("update cards set state = 'done' where key <> 'first'");
    assert.deepEqual(await list('waiting'), []);
    await b.pool.query('update messages set hold_until = $1 where hold_until is not null', [new Date(Date.now() - 1000).toISOString()]);
    assert.deepEqual(await list('waiting'), ['first']);
    assert.deepEqual(await list('you'), []);
  });

  test('list_cards carries write_base and filters by state', async () => {
    const all = await board.act(full, 'list_cards', { project: 'alpha' });
    assert.equal(all.status, 200);
    const card = all.data.cards.find((c) => c.key === 'task-1');
    assert.ok(card.write_base);
    assert.equal(card.body, undefined);
    const done = await board.act(full, 'list_cards', { project: 'alpha', state: 'done' });
    assert.equal(done.data.cards.length, 0);
    const everywhere = await board.act(reader, 'list_cards', {});
    assert.ok(everywhere.data.cards.every((c) => c.project === 'alpha'));
  });

  test('permissions refuse a wrong project and a forbidden action', async () => {
    const wrongProject = await board.act(reader, 'read_card', { project: 'beta', key: 'x' });
    assert.equal(wrongProject.status, 403);
    assert.equal(wrongProject.data.why, 'permission_denied');
    const wrongAction = await board.act(reader, 'write_card', { project: 'alpha', key: 'x', base: null, title: 'no' });
    assert.equal(wrongAction.status, 403);
    assert.equal(wrongAction.data.why, 'permission_denied');
    const ask = await board.act(reader, 'ask_owner', { project: 'alpha', question: 'may I?' });
    assert.equal(ask.data.why, 'permission_denied');
    const unknown = await board.act(full, 'read_card', { project: 'gamma', key: 'x' });
    assert.equal(unknown.status, 404);
    assert.equal(unknown.data.why, 'not-found');
  });

  test('secrets are refused in card text, receipts, routes and labels', async () => {
    const r = await board.act(full, 'write_card', { project: 'alpha', key: 'leak', base: null, title: 'Leak', body: `token ${fakeToken('Q')}` });
    assert.equal(r.status, 422);
    assert.equal(r.data.why, 'credential_blocked');
    const ack = await board.act(full, 'ack_replies', { receipts: [{ reply_id: 1, status: 'failed', refusal: `see ${fakeToken('R')}` }] });
    assert.equal(ack.data.why, 'credential_blocked');
    const route = await board.admin('POST', '/admin/agents', { id: 'pushy', kind: 'other', channel: 'push-hook', route: { secret: fakeToken('S') } });
    assert.equal(route.status, 400);
    assert.equal(route.data.error, 'credential_blocked');
    const label = await board.admin('POST', '/admin/agents', { id: 'labelled', kind: 'other', channel: 'pull', label: fakeToken('L').slice(0, 40) });
    assert.equal(label.status, 201, 'a 40-character label cannot hold a whole token');
  });

  test('an agent that may write but not read gets no card bodies back', async () => {
    const writer = await board.addAgent('agent-writer', { permissions: { v: 1, projects: '*', actions: ['write_card'] } });
    const created = await board.act(writer, 'write_card', { project: 'alpha', key: 'w-1', base: null, title: 'W', body: 'mine' });
    assert.equal(created.status, 200);
    assert.equal('body' in created.data.card, false);
    const peek = await board.act(writer, 'write_card', { project: 'alpha', key: 'task-1', base: null, title: 'peek' });
    assert.equal(peek.data.why, 'stale-base');
    assert.equal('body' in peek.data.card, false, 'a refused create does not reveal the body');
    const read = await board.act(writer, 'read_card', { project: 'alpha', key: 'task-1' });
    assert.equal(read.data.why, 'permission_denied');
  });

  test('two creates of the same card: one is adopted, the other is told stale-base', async () => {
    const both = await Promise.all([1, 2].map((n) => board.act(full, 'write_card', { project: 'beta', key: 'race', base: null, title: `racer ${n}` })));
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409]);
    assert.equal(both.find((r) => r.status === 409).data.why, 'stale-base');
  });

  test('unknown, malformed, missing and revoked tokens get the same 401', async () => {
    const doomed = await board.addAgent('agent-doomed');
    assert.equal((await board.act(doomed, 'list_projects')).status, 200);
    assert.equal((await board.admin('POST', '/admin/agents/agent-doomed/revoke', {})).status, 200);
    const answers = await Promise.all([
      board.act(doomed, 'list_projects'),
      board.act(fakeToken('Z'), 'list_projects'),
      board.act('not-a-token', 'list_projects'),
      board.act(null, 'list_projects'),
    ]);
    for (const a of answers) {
      assert.equal(a.status, 401);
      assert.deepEqual(a.data, { error: 'bad_token' });
      assert.equal(a.headers.get('www-authenticate'), 'Bearer error="invalid_token"');
    }
  });

  test('question, owner reply, fetch until ack', async () => {
    const asked = await board.act(full, 'ask_owner', { project: 'alpha', key: 'task-1', question: 'Ship it?', options: ['yes', 'no'] });
    assert.equal(asked.status, 200);
    const owner = await board.owner();
    const state = await owner('GET', '/owner/state');
    assert.equal(state.data.questions.length, 1);
    const replied = await owner('POST', '/owner/reply', {
      question_id: asked.data.question.id, question_version: state.data.questions[0].question_version, option: 'yes',
    });
    assert.equal(replied.status, 200);
    const twice = await owner('POST', '/owner/reply', { question_id: asked.data.question.id, text: 'again' });
    assert.equal(twice.status, 409);

    const first = await board.act(full, 'fetch_replies');
    assert.equal(first.data.replies.length, 1);
    const reply = first.data.replies[0];
    assert.equal(reply.text, 'yes');
    assert.equal(reply.kind, 'option');
    assert.equal(reply.key, 'task-1');
    assert.ok(reply.claimed_at);
    const second = await board.act(full, 'fetch_replies');
    assert.equal(second.data.replies[0].reply_id, reply.reply_id, 'an unacknowledged reply comes back');
    assert.equal(second.data.replies[0].claimed_at, reply.claimed_at);

    const notMine = await board.act(reader, 'ack_replies', { receipts: [{ reply_id: reply.reply_id, status: 'delivered' }] });
    assert.deepEqual(notMine.data.receipts, [{ reply_id: reply.reply_id, status: 'not-found' }]);
    const badFail = await board.act(full, 'ack_replies', { receipts: [{ reply_id: reply.reply_id, status: 'failed' }] });
    assert.equal(badFail.data.why, 'invalid-input');
    const acked = await board.act(full, 'ack_replies', { receipts: [{ reply_id: reply.reply_id, status: 'delivered' }] });
    assert.deepEqual(acked.data.receipts, [{ reply_id: reply.reply_id, status: 'delivered' }]);
    assert.equal((await board.act(full, 'fetch_replies')).data.replies.length, 0);
    const repeat = await board.act(full, 'ack_replies', { receipts: [{ reply_id: reply.reply_id, status: 'checking' }] });
    assert.deepEqual(repeat.data.receipts, [{ reply_id: reply.reply_id, status: 'delivered' }]);

    const after = await owner('GET', '/owner/state');
    assert.equal(after.data.answered[0].receipt, 'delivered');
  });

  test('every write, ask, reply, ack, add and revoke is audited', async () => {
    const r = await board.admin('GET', '/admin/audit?limit=500');
    const actions = new Set(r.data.entries.map((e) => e.action));
    for (const a of ['agent.add', 'card.write', 'question.ask', 'reply.send', 'reply.ack', 'token.revoke', 'owner.login']) {
      assert.ok(actions.has(a), `audit has ${a}`);
    }
    const write = r.data.entries.find((e) => e.action === 'card.write');
    assert.equal(write.actor, 'agent:agent-full');
    assert.ok(write.at);
  });

  test('large bodies get 413 and unknown fields are refused', async () => {
    const big = await board.act(full, 'write_card', { project: 'alpha', key: 'big', base: null, title: 'x', body: 'y'.repeat(300 * 1024) });
    assert.equal(big.status, 413);
    const extra = await board.act(full, 'list_projects', { surprise: 1 });
    assert.equal(extra.data.why, 'invalid-input');
  });

  test('last_seen_at moves on success and agent list has the contract fields', async () => {
    const r = await board.admin('GET', '/admin/agents');
    const row = r.data.agents.find((a) => a.id === 'agent-full');
    assert.ok(row.last_seen_at);
    for (const field of ['id', 'label', 'kind', 'channel', 'revoked_at', 'last_seen_at']) assert.ok(field in row, field);
    assert.equal('token_sha256' in row, false);
  });

  test('ids are never reused', async () => {
    const r = await board.admin('POST', '/admin/agents', { id: 'agent-doomed', kind: 'codex', channel: 'pull' });
    assert.equal(r.status, 409);
    const bad = await board.admin('POST', '/admin/agents', { id: 'Bad_Id', kind: 'codex', channel: 'pull' });
    assert.equal(bad.status, 400);
    const push = await board.admin('POST', '/admin/agents', { id: 'pusher', kind: 'codex', channel: 'push-webhook' });
    assert.equal(push.status, 400, 'a push channel needs a route');
  });
});

describe('rate limit', () => {
  let board;
  before(async () => {
    board = await startBoard({ BOARD_AGENT_RATE: '5' });
  });
  after(() => board.close());

  test('the sixth call in a minute gets 429 with Retry-After', async () => {
    const token = await board.addAgent('agent-busy');
    for (let i = 0; i < 5; i += 1) assert.equal((await board.act(token, 'list_projects')).status, 200);
    const limited = await board.act(token, 'list_projects');
    assert.equal(limited.status, 429);
    assert.deepEqual(limited.data, { error: 'rate_limited' });
    assert.ok(Number(limited.headers.get('retry-after')) >= 1);
  });

  test('repeated bad tokens from one address are slowed down', async () => {
    let last;
    for (let i = 0; i < 31; i += 1) last = await board.act(fakeToken('B'), 'list_projects');
    assert.equal(last.status, 429);
  });
});
