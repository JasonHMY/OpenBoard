import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { createDemoStore } from '../public/demo-data.js';
import { isSqlite, tsParam } from '../src/db.js';
import { parseSettings } from '../src/settings.js';
import { startBoard, tempDir } from './helpers.js';

// An owner reply nobody fetched: the card says so, and the owner may hand it to another agent. Never automatic.

async function setup(t, env = {}, agents = ['agent-a', 'agent-b']) {
  const board = await startBoard({ BOARD_AGENT_RATE: '100000', ...env });
  // A failed assertion must not leave a paused transaction behind: closing the board would wait for it for ever.
  const pauses = [];
  t.after(() => {
    pauses.forEach((p) => p.release());
    return board.close();
  });
  const pause = (sql, times) => {
    pauses.push(pauseAfter(board.pool, sql, times));
    return pauses.at(-1);
  };
  await board.project('Beta');
  const tokens = {};
  for (const id of agents) tokens[id] = await board.addAgent(id);
  const owner = await board.owner();
  const state = async () => (await owner('GET', '/owner/state')).data;
  const card = async (key) => (await state()).cards.find((c) => c.key === key);
  const ago = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();

  // The agent asks on a card and the owner answers. Returns the reply id.
  async function answer(key, { agent = 'agent-a', undo } = {}) {
    const wrote = await board.act(tokens[agent], 'write_card', {
      project: 'Beta', key, base: null, title: key, state: 'you', ask: `Question of ${key}?`, options: ['Yes', 'No'],
    });
    assert.equal(wrote.status, 200, JSON.stringify(wrote.data));
    const q = (await state()).questions.find((x) => x.key === key);
    const out = await owner('POST', '/owner/reply', { question_id: q.id_str, option: 'Yes', ...(undo ? { undo_window_ms: undo } : {}) });
    assert.equal(out.status, 200, JSON.stringify(out.data));
    return out.data.reply_id_str;
  }
  async function age(replyId, seconds, column = 'created_at') {
    await board.pool.query(
      `update messages set ${column} = ${tsParam(board.pool, 2)} where id = cast($1 as bigint)`, [replyId, ago(seconds)],
    );
  }
  async function overdue(key, options) {
    const id = await answer(key, options);
    await age(id, 600);
    return id;
  }
  const fetchAs = async (agent) => (await board.act(tokens[agent], 'fetch_replies')).data.replies;
  const reassign = (replyId, to = 'agent-b') => owner('POST', '/owner/reply/retry', { action: 'reassign', reply_id: replyId, agent_id: to });
  // Everything a refused handover must leave alone.
  const rows = async () => ({
    messages: (await board.pool.query('select id, kind, agent_id, superseded_by, withdrawn_at, receipt from messages order by id')).rows,
    cards: (await board.pool.query('select key, holder, version, state from cards order by id')).rows,
    audit: (await board.pool.query("select id from audit where action = 'reply.reassign'")).rows,
  });
  async function refused(replyId, status, error, to = 'agent-b') {
    const before = await rows();
    const out = await reassign(replyId, to);
    assert.deepEqual([out.status, out.data.error], [status, error], JSON.stringify(out.data));
    assert.deepEqual(await rows(), before);
  }
  return { board, tokens, owner, state, card, answer, age, overdue, fetchAs, reassign, refused, rows, pause };
}

// Holds the first `times` statements matching `sql` right after they ran, until release(): the request stays where it
// is, inside its transaction when the statement was part of one.
function pauseAfter(pool, sql, times = 1) {
  let hits = 0;
  let open;
  let arrived;
  const gate = new Promise((resolve) => { open = resolve; });
  const here = new Promise((resolve) => { arrived = resolve; });
  const hook = (target, query) => async (text, params) => {
    const out = await query.call(target, text, params);
    if (hits < times && sql.test(text)) {
      hits += 1;
      if (hits === times) arrived();
      await gate;
    }
    return out;
  };
  const { query, connect, _runTx: runTx } = pool;
  pool.query = hook(pool, query);
  if (isSqlite(pool)) {
    pool._runTx = (fn) => runTx.call(pool, (c) => fn({ ...c, query: hook(c, c.query) }));
  } else {
    pool.connect = async () => {
      const c = await connect.call(pool);
      return { query: hook(c, c.query), release: () => c.release() };
    };
  }
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    Object.assign(pool, { query, connect }, runTx ? { _runTx: runTx } : {});
    open();
  };
  // A request that never gets here fails the test instead of hanging it.
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => { release(); reject(new Error(`no statement matched ${sql}`)); }, 5000);
  });
  return { reached: Promise.race([here, late]).finally(() => clearTimeout(timer)), release };
}

const PRE_READ = /select r\.id as reply_id, r\.question_id, r\.agent_id/;
const stillWaiting = async (promise) => {
  const waiting = Symbol('waiting');
  const first = await Promise.race([promise, new Promise((resolve) => setTimeout(resolve, 200, waiting))]);
  assert.equal(first, waiting, 'the second request must wait for the first transaction');
};

describe('unclaimed owner replies', { timeout: 120000 }, () => {
  test('a card says so only after the reminder time, counted from the end of the undo window', async (t) => {
    const s = await setup(t);
    await s.board.addAgent('agent-other', { permissions: { v: 1, projects: [], actions: '*' } });
    await s.board.addAgent('agent-deaf', { permissions: { v: 1, projects: '*', actions: ['fetch_replies', 'ack_replies'] } });
    const id = await s.answer('late');
    assert.equal((await s.card('late')).unclaimed_reply ?? null, null);
    await s.age(id, 90);
    assert.equal((await s.card('late')).unclaimed_reply ?? null, null, '90 seconds is within the default of 120');
    await s.age(id, 130);
    const shown = (await s.card('late')).unclaimed_reply;
    assert.equal(shown.reply_id_str, id);
    assert.equal(shown.reply_id, Number(id));
    assert.equal(shown.agent_id, 'agent-a');
    assert.match(shown.question_id_str, /^\d+$/);
    assert.equal(shown.question_id, Number(shown.question_id_str));
    assert.ok(Date.now() - Date.parse(shown.waiting_since) >= 130_000);
    assert.deepEqual(shown.eligible_agents, ['agent-b'], 'only agents that may hold a card of this project');

    // The undo window does not count: the agent could not fetch during it.
    await s.age(id, 10, 'hold_until');
    assert.equal((await s.card('late')).unclaimed_reply ?? null, null);
    await s.age(id, -10, 'hold_until');
    assert.equal((await s.card('late')).unclaimed_reply ?? null, null);
    await s.age(id, 121, 'hold_until');
    assert.equal((await s.card('late')).unclaimed_reply.reply_id_str, id);
  });

  test('reading the board never moves a reply by itself', async (t) => {
    const s = await setup(t);
    await s.overdue('idle');
    const before = await s.rows();
    await s.state();
    await s.state();
    assert.deepEqual(await s.rows(), before);
  });

  test('cards older than the snapshot carry it too', async (t) => {
    const s = await setup(t);
    const id = await s.overdue('ancient');
    await s.board.pool.query(`update cards set updated_at = ${tsParam(s.board.pool, 1)} where key = 'ancient'`, ['2020-01-01T00:00:00.000Z']);
    await s.board.pool.query(`insert into cards (project_id, key, title, state, version, updated_by)
      with recursive n(i) as (select 1 union all select i + 1 from n where i < 1000)
      select (select id from projects where name = 'Beta'), 'filler-' || i, 'filler', 'done', 1, 'owner' from n`);
    assert.equal(await s.card('ancient'), undefined);
    const kept = (await s.owner('GET', '/owner/state?keep=Beta/ancient')).data.cards.find((c) => c.key === 'ancient');
    assert.equal(kept.unclaimed_reply.reply_id_str, id);
    const found = (await s.owner('GET', '/owner/search?query=ancient')).data.cards[0];
    assert.equal(found.unclaimed_reply.reply_id_str, id);
  });

  test('the owner is shown the question and reply the next agent gets, not what the card asks now', async (t) => {
    const s = await setup(t);
    // May take a card over, but may not read it: the confirmation is all the owner can judge this handover by.
    const blind = await s.board.addAgent('agent-blind', {
      permissions: { v: 1, projects: ['Beta'], actions: ['write_card', 'ask_owner', 'fetch_replies', 'ack_replies'] },
    });
    const made = await s.board.act(s.tokens['agent-a'], 'write_card', {
      project: 'Beta', key: 'colour', base: null, title: 'colour', state: 'you', ask: 'Blue?\n  Sky  blue?', options: ['Yes', 'No'],
    });
    assert.equal(made.status, 200, JSON.stringify(made.data));
    const q = (await s.state()).questions.find((x) => x.key === 'colour');
    const out = await s.owner('POST', '/owner/reply', { question_id: q.id_str, text: 'Yes,\n  but  later' });
    assert.equal(out.status, 200, JSON.stringify(out.data));
    const id = out.data.reply_id_str;
    await s.age(id, 600);
    const read = await s.board.act(s.tokens['agent-a'], 'read_card', { project: 'Beta', key: 'colour' });
    const changed = await s.board.act(s.tokens['agent-a'], 'write_card', {
      project: 'Beta', key: 'colour', base: read.data.card.write_base, ask: 'Green?',
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.data));
    const asked = { question: 'Blue?\n  Sky  blue?', text: 'Yes,\n  but  later' };
    const carried = ({ unclaimed_reply: u }) => ({ question: u.question, text: u.text });
    const card = await s.card('colour');
    assert.equal(card.ask, 'Green?');
    assert.deepEqual(carried(card), asked);

    // Older than both the card snapshot and the 50 answered questions the page lists.
    await s.board.pool.query(`update cards set updated_at = ${tsParam(s.board.pool, 1)} where key = 'colour'`, ['2020-01-01T00:00:00.000Z']);
    await s.board.pool.query(`insert into cards (project_id, key, title, state, version, updated_by)
      with recursive n(i) as (select 1 union all select i + 1 from n where i < 1000)
      select (select id from projects where name = 'Beta'), 'filler-' || i, 'filler', 'done', 1, 'owner' from n`);
    await s.board.pool.query(`insert into messages (kind, agent_id, project_id, body, answered_at)
      with recursive n(i) as (select 1 union all select i + 1 from n where i < 50)
      select 'question', 'agent-a', (select id from projects where name = 'Beta'), 'newer ' || i, ${tsParam(s.board.pool, 1)} from n`,
    [new Date(Date.now() + 60_000).toISOString()]);
    const state = await s.state();
    assert.equal(state.answered.some((x) => x.key === 'colour'), false);
    assert.equal(state.cards.some((c) => c.key === 'colour'), false);
    const [found] = (await s.owner('GET', '/owner/search?query=colour')).data.cards;
    assert.deepEqual(carried(found), asked);
    const kept = (await s.owner('GET', '/owner/state?keep=Beta/colour')).data.cards.find((c) => c.key === 'colour');
    assert.deepEqual(carried(kept), asked);

    assert.equal((await s.reassign(id, 'agent-blind')).status, 200);
    const got = (await s.board.act(blind, 'fetch_replies')).data.replies;
    assert.deepEqual(got.map(({ question, text }) => ({ question, text })), [asked]);
    await s.board.act(blind, 'ack_replies', { receipts: [{ reply_id: got[0].reply_id_str, status: 'delivered' }] });
    assert.deepEqual((await s.board.act(blind, 'fetch_replies')).data.replies, []);
    assert.deepEqual(await s.fetchAs('agent-a'), []);
  });

  test('settings.json sets the reminder time within bounds', async (t) => {
    for (const bad of [29, 86401, 120.5, '600', null, true]) {
      const parsed = parseSettings({ replyReminderSeconds: bad });
      assert.equal(parsed.settings.replyReminderSeconds, undefined, String(bad));
      assert.deepEqual(parsed.problems.map((p) => p.path), ['replyReminderSeconds'], String(bad));
    }
    for (const good of [30, 600, 86400]) assert.equal(parseSettings({ replyReminderSeconds: good }).settings.replyReminderSeconds, good);

    const dir = tempDir('custom');
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ replyReminderSeconds: 600 }));
    const s = await setup(t, { BOARD_CUSTOM_DIR: dir });
    const id = await s.answer('slow');
    await s.age(id, 500);
    assert.equal((await s.card('slow')).unclaimed_reply ?? null, null);
    await s.refused(id, 409, 'not_overdue');
    await s.age(id, 601);
    assert.equal((await s.card('slow')).unclaimed_reply.reply_id_str, id);
    // Saving the file is enough: no restart. A value out of range falls back to the default.
    fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ replyReminderSeconds: 5 }));
    await s.age(id, 130);
    assert.equal((await s.card('slow')).unclaimed_reply.reply_id_str, id);
    assert.deepEqual((await s.state()).settings.problems, ['replyReminderSeconds']);
  });

  test('handing over moves the reply, the question and the card to the other agent', async (t) => {
    const s = await setup(t);
    const id = await s.overdue('move');
    const before = await s.card('move');
    const old = await s.board.act(s.tokens['agent-a'], 'read_card', { project: 'Beta', key: 'move' });

    const out = await s.reassign(id);
    assert.equal(out.status, 200, JSON.stringify(out.data));
    const next = out.data.reply_id_str;
    assert.notEqual(next, id);
    assert.deepEqual(out.data, {
      ok: true, action: 'reassign', reply_id: Number(next), reply_id_str: next, superseded_reply_id: Number(id),
      superseded_reply_id_str: id, agent_id: 'agent-b', previous_agent_id: 'agent-a',
    });

    const card = await s.card('move');
    assert.deepEqual([card.holder, card.state, card.version, card.updated_by, card.last_answer], ['agent-b', 'waiting', before.version + 1, 'owner', 'Yes']);
    assert.equal(card.unclaimed_reply ?? null, null, 'the new agent gets its own reminder time');
    assert.equal(card.reply_issue, null);
    const answered = (await s.state()).answered.filter((q) => q.key === 'move');
    assert.deepEqual(answered.map((q) => [q.agent_id, q.reply_id_str]), [['agent-b', next]]);

    assert.deepEqual(await s.fetchAs('agent-a'), []);
    const ack = await s.board.act(s.tokens['agent-a'], 'ack_replies', { receipts: [{ reply_id: id, status: 'delivered' }] });
    assert.equal(ack.data.receipts[0].status, 'withdrawn');
    const foreign = await s.board.act(s.tokens['agent-a'], 'ack_replies', { receipts: [{ reply_id: next, status: 'delivered' }] });
    assert.equal(foreign.data.receipts[0].status, 'not-found');
    const stale = await s.board.act(s.tokens['agent-a'], 'write_card', { project: 'Beta', key: 'move', base: old.data.card.write_base, state: 'done' });
    assert.equal(stale.data.why, 'stale-base');

    const got = await s.fetchAs('agent-b');
    assert.deepEqual(got.map((r) => [r.reply_id_str, r.key, r.text, r.question, r.kind]), [[next, 'move', 'Yes', 'Question of move?', 'option']]);

    const audit = (await s.board.pool.query("select actor, project, target, detail from audit where action = 'reply.reassign'")).rows;
    assert.equal(audit.length, 1);
    assert.deepEqual([audit[0].actor, audit[0].project, audit[0].target], ['owner', 'Beta', `reply:${next}`]);
    assert.deepEqual([audit[0].detail.from_agent, audit[0].detail.agent, audit[0].detail.superseded_reply_id_str], ['agent-a', 'agent-b', id]);

    // The old reply cannot be moved, retried or undone again.
    await s.refused(id, 409, 'already_handled');
    for (const action of ['retry', 'reopen']) {
      const again = await s.owner('POST', '/owner/reply/retry', { reply_id: id, action });
      assert.deepEqual([again.status, again.data.error], [409, 'already_handled']);
    }
    for (const reply of [id, next]) {
      const undo = await s.owner('POST', '/owner/reply/undo', { reply_id: reply });
      assert.deepEqual([undo.status, undo.data.error], [409, 'undo_expired']);
    }
  });

  test('after a handover a failed receipt, retry and reopen all concern the new agent', async (t) => {
    const s = await setup(t);
    const id = await s.overdue('fail');
    const moved = (await s.reassign(id)).data.reply_id_str;
    await s.board.act(s.tokens['agent-b'], 'ack_replies', { receipts: [{ reply_id: moved, status: 'failed', refusal: 'offline' }] });
    let card = await s.card('fail');
    assert.deepEqual([card.reply_issue.reply_id_str, card.reply_issue.status, card.reply_issue.agent_revoked], [moved, 'failed', false]);

    const retried = await s.owner('POST', '/owner/reply/retry', { reply_id: moved, action: 'retry' });
    assert.equal(retried.status, 200, JSON.stringify(retried.data));
    assert.deepEqual(await s.fetchAs('agent-a'), []);
    assert.deepEqual((await s.fetchAs('agent-b')).map((r) => r.reply_id_str), [retried.data.reply_id_str]);

    await s.board.act(s.tokens['agent-b'], 'ack_replies', { receipts: [{ reply_id: retried.data.reply_id_str, status: 'checking' }] });
    const reopened = await s.owner('POST', '/owner/reply/retry', { reply_id: retried.data.reply_id_str, action: 'reopen' });
    assert.equal(reopened.status, 200, JSON.stringify(reopened.data));
    card = await s.card('fail');
    assert.deepEqual([card.state, card.holder], ['you', 'agent-b']);
    const q = (await s.state()).questions.find((x) => x.key === 'fail');
    assert.equal(q.agent_id, 'agent-b');
    const again = await s.owner('POST', '/owner/reply', { question_id: q.id_str, option: 'No', undo_window_ms: 15000 });
    assert.equal(again.status, 200, JSON.stringify(again.data));
    const undone = await s.owner('POST', '/owner/reply/undo', { reply_id: again.data.reply_id_str });
    assert.equal(undone.status, 200, JSON.stringify(undone.data));
    assert.deepEqual([(await s.card('fail')).state, (await s.card('fail')).holder], ['you', 'agent-b']);
  });

  test('a reply can move on again, also back to the first agent', async (t) => {
    const s = await setup(t);
    const first = await s.overdue('back');
    const second = (await s.reassign(first)).data.reply_id_str;
    await s.refused(second, 409, 'not_overdue', 'agent-a');
    await s.age(second, 600);
    const third = await s.reassign(second, 'agent-a');
    assert.equal(third.status, 200, JSON.stringify(third.data));
    assert.deepEqual((await s.fetchAs('agent-a')).map((r) => [r.reply_id_str, r.question]), [[third.data.reply_id_str, 'Question of back?']]);
    assert.deepEqual(await s.fetchAs('agent-b'), []);
  });

  test('the target must be another live agent that may hold a card of this project', async (t) => {
    const s = await setup(t);
    const id = await s.overdue('target');
    const lacking = ['write_card', 'ask_owner', 'fetch_replies', 'ack_replies'];
    for (const missing of lacking) {
      const to = `no-${missing.replace('_', '-')}`;
      await s.board.addAgent(to, { permissions: { v: 1, projects: '*', actions: lacking.filter((a) => a !== missing) } });
      // write_card also brings the to-do actions with it; none of them matters here.
      await s.refused(id, 403, 'permission_denied', to);
    }
    await s.board.addAgent('elsewhere', { permissions: { v: 1, projects: ['Gamma'], actions: '*' } });
    await s.refused(id, 403, 'permission_denied', 'elsewhere');
    await s.refused(id, 409, 'same_agent', 'agent-a');
    await s.refused(id, 404, 'no_agent', 'nobody');

    await s.board.pool.query('update agents set permissions = $1 where id = $2', [
      { v: 1, projects: '*', actions: [], until: { write: '2020-01-01T00:00:00.000Z' } }, 'agent-b',
    ]);
    await s.refused(id, 403, 'permission_denied');
    assert.deepEqual((await s.card('target')).unclaimed_reply.eligible_agents, []);
    await s.owner('POST', '/owner/agents/access', { id: 'agent-b', switch: 'write', on: true, hours: 1 });
    assert.deepEqual((await s.card('target')).unclaimed_reply.eligible_agents, ['agent-b']);
    await s.owner('POST', '/owner/agents/revoke', { id: 'agent-b' });
    await s.refused(id, 409, 'agent_revoked');

    for (const bad of [undefined, '', 7, 'a\u0000b']) {
      const out = await s.owner('POST', '/owner/reply/retry', { action: 'reassign', reply_id: id, agent_id: bad });
      assert.deepEqual([out.status, out.data.error], [400, 'invalid_input'], String(bad));
    }
    assert.equal((await s.reassign('999999')).status, 404);
  });

  test('the first agent losing its access or its token does not strand the reply', async (t) => {
    const s = await setup(t);
    const off = await s.overdue('switched-off');
    await s.owner('POST', '/owner/agents/access', { id: 'agent-a', switch: 'write', on: false });
    assert.equal((await s.reassign(off)).status, 200);

    await s.owner('POST', '/owner/agents/access', { id: 'agent-a', switch: 'write', on: true });
    const revoked = await s.overdue('revoked');
    await s.board.admin('POST', '/admin/agents/agent-a/revoke', {});
    assert.equal((await s.card('revoked')).unclaimed_reply.reply_id_str, revoked);
    assert.equal((await s.reassign(revoked)).status, 200);
    // Releasing the removed agent afterwards takes nothing back from the new one.
    const released = await s.board.admin('POST', '/admin/agents/agent-a/release', {});
    assert.deepEqual([released.data.replies_returned, released.data.cards_handed_back], [0, 0]);
    assert.equal((await s.fetchAs('agent-b')).length, 2);
  });

  test('only an unclaimed, released reply of a card that still waits for it can move', async (t) => {
    const s = await setup(t);
    const gone = async (key, id, error) => {
      assert.equal((await s.card(key)).unclaimed_reply ?? null, null, key);
      await s.refused(id, 409, error);
    };
    const held = await s.answer('held', { undo: 15000 });
    await s.age(held, 600);
    await gone('held', held, 'reply_held');
    // A held reply also keeps later ones from being fetched; end its window before the next steps.
    await s.age(held, 1, 'hold_until');

    const claimed = await s.overdue('claimed');
    await s.fetchAs('agent-a');
    await gone('claimed', claimed, 'already_claimed');
    await s.board.act(s.tokens['agent-a'], 'ack_replies', { receipts: [{ reply_id: claimed, status: 'delivered' }] });
    await gone('claimed', claimed, 'already_delivered');

    for (const status of ['failed', 'checking']) {
      const id = await s.overdue(status);
      await s.board.act(s.tokens['agent-a'], 'ack_replies', { receipts: [{ reply_id: id, status, ...(status === 'failed' ? { refusal: 'no' } : {}) }] });
      await gone(status, id, 'reply_returned');
    }

    const moved = await s.overdue('moved-on');
    const read = await s.board.act(s.tokens['agent-a'], 'read_card', { project: 'Beta', key: 'moved-on' });
    await s.board.act(s.tokens['agent-a'], 'write_card', { project: 'Beta', key: 'moved-on', base: read.data.card.write_base, state: 'doing' });
    await gone('moved-on', moved, 'card_state_changed');

    const taken = await s.overdue('taken');
    const seen = await s.board.act(s.tokens['agent-b'], 'read_card', { project: 'Beta', key: 'taken' });
    await s.board.act(s.tokens['agent-b'], 'write_card', { project: 'Beta', key: 'taken', base: seen.data.card.write_base, body: 'mine now' });
    await gone('taken', taken, 'card_state_changed');

    const earlier = await s.overdue('twice');
    const waiting = await s.board.act(s.tokens['agent-a'], 'read_card', { project: 'Beta', key: 'twice' });
    await s.board.act(s.tokens['agent-a'], 'write_card', {
      project: 'Beta', key: 'twice', base: waiting.data.card.write_base, state: 'you', ask: 'And now?',
    });
    const q = (await s.state()).questions.find((x) => x.key === 'twice');
    const later = (await s.owner('POST', '/owner/reply', { question_id: q.id_str, text: 'again' })).data.reply_id_str;
    await s.refused(earlier, 409, 'card_state_changed');
    await s.age(later, 600);
    assert.equal((await s.card('twice')).unclaimed_reply.reply_id_str, later);

    // A question of its own, even one that names a card, is not this card's decision.
    await s.board.act(s.tokens['agent-a'], 'write_card', { project: 'Beta', key: 'asked', base: null, title: 'asked', state: 'waiting' });
    await s.board.act(s.tokens['agent-a'], 'ask_owner', { project: 'Beta', key: 'asked', question: 'Which?' });
    const own = (await s.state()).questions.find((x) => x.key === 'asked');
    const independent = (await s.owner('POST', '/owner/reply', { question_id: own.id_str, text: 'this' })).data.reply_id_str;
    await s.age(independent, 600);
    await gone('asked', independent, 'not_reassignable');

    const removed = await s.overdue('removed');
    await s.owner('POST', '/owner/agents/revoke', { id: 'agent-a' });
    assert.equal((await s.card('removed')).unclaimed_reply ?? null, null);
    await s.refused(removed, 409, 'reply_returned');
  });

  test('the old agent fetching just before the handover makes it fail', async (t) => {
    const s = await setup(t);
    const id = await s.overdue('grab');
    const pause = s.pause(PRE_READ);
    const handover = s.reassign(id);
    await pause.reached;
    assert.deepEqual((await s.fetchAs('agent-a')).map((r) => r.reply_id_str), [id]);
    pause.release();
    const out = await handover;
    assert.deepEqual([out.status, out.data.error], [409, 'already_claimed']);
    assert.equal((await s.card('grab')).holder, 'agent-a');
    assert.deepEqual(await s.fetchAs('agent-b'), []);
  });

  test('a fetch still open when the handover starts wins', async (t) => {
    const s = await setup(t);
    const id = await s.overdue('open-fetch');
    const pause = s.pause(/set fetched_at = coalesce\(/);
    const fetching = s.fetchAs('agent-a');
    await pause.reached;
    const handover = s.reassign(id);
    await stillWaiting(handover);
    pause.release();
    assert.deepEqual((await fetching).map((r) => r.reply_id_str), [id]);
    const out = await handover;
    assert.deepEqual([out.status, out.data.error], [409, 'already_claimed']);
  });

  test('a fetch that starts while the handover is open gets nothing', async (t) => {
    const s = await setup(t);
    const id = await s.overdue('open-handover');
    const pause = s.pause(/insert into audit/);
    const handover = s.reassign(id);
    await pause.reached;
    const fetching = s.fetchAs('agent-a');
    await stillWaiting(fetching);
    pause.release();
    assert.equal((await handover).status, 200);
    assert.deepEqual(await fetching, []);
    assert.equal((await s.fetchAs('agent-b')).length, 1);
  });

  test('two handovers of one reply: exactly one happens', async (t) => {
    const s = await setup(t, {}, ['agent-a', 'agent-b', 'agent-c']);
    const id = await s.overdue('two');
    const pause = s.pause(PRE_READ, 2);
    const both = [s.reassign(id, 'agent-b'), s.reassign(id, 'agent-c')];
    await pause.reached;
    pause.release();
    const out = await Promise.all(both);
    assert.deepEqual(out.map((r) => r.status).sort(), [200, 409]);
    assert.equal(out.find((r) => r.status === 409).data.error, 'already_handled');
    const winner = out.find((r) => r.status === 200).data.agent_id;
    assert.equal((await s.card('two')).holder, winner);
    for (const agent of ['agent-a', 'agent-b', 'agent-c']) {
      assert.equal((await s.fetchAs(agent)).length, agent === winner ? 1 : 0, agent);
    }
  });

  test('permissions are those in force when the handover runs', async (t) => {
    const s = await setup(t);
    const id = await s.overdue('switch');
    let pause = s.pause(PRE_READ);
    let handover = s.reassign(id);
    await pause.reached;
    await s.owner('POST', '/owner/agents/access', { id: 'agent-b', switch: 'write', on: false });
    pause.release();
    let out = await handover;
    assert.deepEqual([out.status, out.data.error], [403, 'permission_denied']);

    // A change that arrives while the handover is open waits for it.
    await s.owner('POST', '/owner/agents/access', { id: 'agent-b', switch: 'write', on: true });
    pause = s.pause(/insert into audit/);
    handover = s.reassign(id);
    await pause.reached;
    const removal = s.owner('POST', '/owner/agents/revoke', { id: 'agent-b' });
    await stillWaiting(removal);
    pause.release();
    out = await handover;
    assert.equal(out.status, 200, JSON.stringify(out.data));
    assert.equal((await removal).data.replies_returned, 1);
    const card = await s.card('switch');
    assert.deepEqual([card.holder, card.reply_issue.reply_id_str, card.reply_issue.agent_revoked], [null, out.data.reply_id_str, true]);
  });

  test('unforced races keep exactly one agent in charge', async (t) => {
    const s = await setup(t, {}, ['agent-a', 'agent-b', 'agent-c']);
    const lap = () => new Promise((resolve) => setTimeout(resolve, Math.random() * 8));
    const won = { fetch: 0, handover: 0 };
    for (let i = 0; i < 24; i += 1) {
      const key = `race-${i}`;
      const id = await s.overdue(key);
      const kind = i % 3;
      if (kind === 0) {
        const [out, got] = await Promise.all([lap().then(() => s.reassign(id)), lap().then(() => s.fetchAs('agent-a'))]);
        const old = got.some((r) => r.key === key);
        assert.equal(old, out.status !== 200, `${key}: ${out.status} ${out.data.error}`);
        if (old) assert.equal(out.data.error, 'already_claimed');
        won[old ? 'fetch' : 'handover'] += 1;
        assert.equal((await s.card(key)).holder, old ? 'agent-a' : 'agent-b');
        assert.equal((await s.fetchAs('agent-b')).some((r) => r.key === key), !old);
      } else if (kind === 1) {
        const out = await Promise.all([s.reassign(id, 'agent-b'), s.reassign(id, 'agent-c')]);
        assert.deepEqual(out.map((r) => r.status).sort(), [200, 409], key);
        assert.equal((await s.card(key)).holder, out.find((r) => r.status === 200).data.agent_id);
      } else {
        const [out] = await Promise.all([
          lap().then(() => s.reassign(id)),
          lap().then(() => s.owner('POST', '/owner/agents/access', { id: 'agent-b', switch: 'write', on: false })),
        ]);
        assert.ok(out.status === 200 || out.data.error === 'permission_denied', `${key}: ${out.status} ${out.data.error}`);
        assert.equal((await s.card(key)).holder, out.status === 200 ? 'agent-b' : 'agent-a');
        await s.owner('POST', '/owner/agents/access', { id: 'agent-b', switch: 'write', on: true });
      }
    }
    t.diagnostic(`fetch against handover: ${JSON.stringify(won)}`);
  });

  test('the demo shows one unclaimed reply and hands it over like the server', async () => {
    const store = createDemoStore({ latencyMs: 0 });
    const read = async () => (await store.handle('/owner/state')).data;
    const shown = (await read()).cards.filter((c) => c.unclaimed_reply);
    assert.equal(shown.length, 1);
    const [card] = shown;
    const info = card.unclaimed_reply;
    assert.deepEqual([card.state, card.holder, info.agent_id], ['waiting', 'codex-worker', 'codex-worker']);
    assert.deepEqual([info.question, info.text], ['How long should request logs be kept?', 'Keep 30 days']);
    assert.ok(info.eligible_agents.includes('claude-code'));
    assert.ok(!info.eligible_agents.includes('codex-worker') && !info.eligible_agents.includes('legacy-bot'));
    const hand = (agent_id, reply_id = info.reply_id_str) => store.handle('/owner/reply/retry', { action: 'reassign', reply_id, agent_id });
    assert.equal((await hand('codex-worker')).data.error, 'same_agent');
    assert.equal((await hand('legacy-bot')).data.error, 'agent_revoked');
    assert.equal((await hand('nobody')).data.error, 'no_agent');
    assert.equal((await hand(undefined)).data.error, 'invalid_input');
    const out = await hand('claude-code');
    assert.equal(out.status, 200);
    assert.deepEqual([out.data.action, out.data.agent_id, out.data.previous_agent_id, out.data.superseded_reply_id_str], ['reassign', 'claude-code', 'codex-worker', info.reply_id_str]);
    const after = (await read()).cards.find((c) => c.key === card.key);
    assert.deepEqual([after.holder, after.unclaimed_reply, after.reply_issue], ['claude-code', null, null]);
    assert.equal((await hand('claude-code')).data.error, 'already_handled');
    assert.equal((await hand('cursor-ops', out.data.reply_id_str)).data.error, 'not_overdue');
  });
});
