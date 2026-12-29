import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createDemoStore } from '../public/demo-data.js';
import { tsParam } from '../src/db.js';
import { findChrome, openBoardPage } from './chrome.js';
import { startBoard } from './helpers.js';

// A card keeps the words of the owner's last answer. last_reply says what became of it, from the board's own records: the
// page's list of answers holds the newest 50 of the whole board, and of the older ones only some.

const skip = findChrome() ? false : 'Chrome not found';

async function setup(t) {
  const board = await startBoard({ BOARD_AGENT_RATE: '100000', BOARD_TZ: 'UTC' });
  t.after(() => board.close());
  await board.project('web');
  const tokens = {};
  for (const id of ['bot', 'helper', 'leaver']) tokens[id] = await board.addAgent(id);
  const owner = await board.owner();
  const act = async (action, input, agent = 'bot') => {
    const { status, data } = await board.act(tokens[agent], action, input);
    assert.equal(status, 200, JSON.stringify(data));
    return data;
  };
  const state = async (query = '') => (await owner('GET', `/owner/state${query}`)).data;
  const last = async (key) => (await state()).cards.find((c) => c.key === key).last_reply;
  const write = async (key, fields, agent) => {
    const held = await board.act(tokens[agent ?? 'bot'], 'read_card', { project: 'web', key });
    return act('write_card', { project: 'web', key, base: held.data.card?.write_base ?? null, title: key, ...fields }, agent);
  };
  const reply = async (key, fields = {}, source = 'card_you') => {
    const q = (await state()).questions.find((x) => x.key === key && x.source === source);
    const { status, data } = await owner('POST', '/owner/reply', { question_id: q.id_str, text: 'Yes', ...fields });
    assert.equal(status, 200, JSON.stringify(data));
    return data.reply_id_str;
  };
  const decide = async (key, agent) => {
    await write(key, { state: 'you', ask: `Question of ${key}?` }, agent);
    return reply(key);
  };
  const receipt = (id, status) => act('ack_replies', { receipts: [{ reply_id: id, status, ...(status === 'failed' ? { refusal: 'hook offline' } : {}) }] });
  // Every answer so far leaves the list of the newest 50, but for the replies named in `late`.
  const bury = async (late = []) => {
    await board.pool.query(`insert into messages (kind, agent_id, project_id, body, answered_at)
      with recursive n(i) as (select 1 union all select i + 1 from n where i < 55)
      select 'question', 'bot', (select id from projects where name = 'web'), 'newer ' || i, ${tsParam(board.pool, 1)} from n`,
    [new Date(Date.now() + 60_000).toISOString()]);
    const { answered } = await state();
    const left = answered.filter((q) => q.key || q.reply_id).map((q) => q.reply_id_str);
    assert.deepEqual([answered.length, left.sort()], [50 + late.length, [...late].sort()]);
  };
  return { board, tokens, owner, act, state, last, write, reply, decide, receipt, bury };
}

const brief = (r) => r && [r.reply_id_str, r.receipt, r.refusal, Boolean(r.reply_withdrawn_at)];
// receipt, refusal, taken back
const FATES = {
  delivered: ['delivered', null, false], queued: [null, null, false], claimed: [null, null, false], failed: ['failed', 'hook offline', false],
  checking: ['checking', null, false], returned: ['checking', 'agent removed before handling it', true],
};

describe('What became of the last answer of a card', () => {
  test('it is told on every card shown, however many answers came after it', async (t) => {
    const s = await setup(t);
    const want = {};
    for (const to of ['doing', 'stopped', 'done']) {
      for (const [how, fate] of Object.entries(FATES)) {
        const key = `${to}-${how}`;
        const agent = how === 'returned' ? 'leaver' : 'bot';
        const id = await s.decide(key, agent);
        if (how === 'claimed') await s.board.pool.query('update messages set fetched_at = now() where id = cast($1 as bigint)', [id]);
        if (['delivered', 'failed', 'checking'].includes(how)) await s.receipt(id, how);
        await s.write(key, { state: to }, agent);
        want[key] = [id, ...fate];
      }
    }
    assert.equal((await s.owner('POST', '/owner/agents/revoke', { id: 'leaver' })).status, 200);
    await s.bury();
    const { cards } = await s.state();
    assert.deepEqual(Object.fromEntries(cards.map((c) => [c.key, brief(c.last_reply)])), want);
    const fetched = (key) => Boolean(cards.find((c) => c.key === key).last_reply.fetched_at);
    assert.deepEqual([fetched('done-claimed'), fetched('done-queued')], [true, false]);
    const { last_reply: sent } = cards.find((c) => c.key === 'done-delivered');
    assert.deepEqual(Object.keys(sent).sort(), ['fetched_at', 'question', 'receipt', 'refusal', 'reply_id', 'reply_id_str', 'reply_withdrawn_at']);
    assert.equal(sent.question, 'Question of done-delivered?');
    assert.equal(sent.reply_id, Number(sent.reply_id_str));
  });

  test('a card older than the snapshot has it too, kept open or found by the search', async (t) => {
    const s = await setup(t);
    const id = await s.decide('colour');
    await s.receipt(id, 'delivered');
    await s.write('colour', { state: 'done' });
    await s.bury();
    await s.board.pool.query(`update cards set updated_at = ${tsParam(s.board.pool, 1)} where key = 'colour'`, ['2020-01-01T00:00:00.000Z']);
    await s.board.pool.query(`insert into cards (project_id, key, title, state, version, updated_by)
      with recursive n(i) as (select 1 union all select i + 1 from n where i < 1000)
      select (select id from projects where name = 'web'), 'filler-' || i, 'filler', 'done', 1, 'owner' from n`);
    assert.equal((await s.state()).cards.some((c) => c.key === 'colour'), false);
    const kept = (await s.state('?keep=web/colour')).cards.find((c) => c.key === 'colour');
    const [found] = (await s.owner('GET', '/owner/search?query=colour')).data.cards;
    for (const c of [kept, found]) assert.deepEqual([c.last_reply.reply_id_str, c.last_reply.receipt], [id, 'delivered']);
  });

  test('the same words given to another question, or earlier to the same card, are never taken for it', async (t) => {
    const s = await setup(t);
    // An independent question about the card has the other fate each time.
    let refused;
    for (const [key, own, other] of [['first', null, 'delivered'], ['second', 'delivered', 'failed']]) {
      const id = await s.decide(key);
      if (own) await s.receipt(id, own);
      await s.act('ask_owner', { project: 'web', key, question: 'Another question?' });
      const id2 = await s.reply(key, {}, 'ask_owner');
      await s.receipt(id2, other);
      if (other === 'failed') refused = id2;
      await s.write(key, { state: 'done' });
      assert.deepEqual([(await s.last(key)).reply_id_str, (await s.last(key)).receipt], [id, own], key);
    }
    // The card asks twice.
    await s.receipt(await s.decide('twice'), 'delivered');
    const again = await s.decide('twice');
    await s.write('twice', { state: 'done' });
    await s.bury([refused]); // it answers an independent question, and can be sent again
    assert.deepEqual([(await s.last('twice')).reply_id_str, (await s.last('twice')).receipt], [again, null]);
  });

  test('sent again or handed over it is the new one, and taken back or never given it is none', async (t) => {
    const s = await setup(t);
    assert.equal((await s.write('fresh', { state: 'todo' })).ok, true);
    assert.equal(await s.last('fresh'), null);

    const failed = await s.decide('again');
    await s.receipt(failed, 'failed');
    const retry = await s.owner('POST', '/owner/reply/retry', { reply_id: failed, action: 'retry' });
    assert.equal((await s.last('again')).reply_id_str, retry.data.reply_id_str);

    const slow = await s.decide('moved');
    await s.board.pool.query(`update messages set created_at = ${tsParam(s.board.pool, 2)} where id = cast($1 as bigint)`, [slow, new Date(Date.now() - 600_000).toISOString()]);
    const moved = await s.owner('POST', '/owner/reply/retry', { reply_id: slow, action: 'reassign', agent_id: 'helper' });
    assert.equal((await s.last('moved')).reply_id_str, moved.data.reply_id_str, JSON.stringify(moved.data));

    // An earlier answer of the card does not come back when a later one is undone.
    await s.receipt(await s.decide('undone'), 'delivered');
    await s.write('undone', { state: 'you', ask: 'And now?' });
    const held = await s.reply('undone', { undo_window_ms: 15000 });
    assert.equal((await s.last('undone')).reply_id_str, held);
    assert.equal((await s.owner('POST', '/owner/reply/undo', { reply_id: held })).status, 200);
    assert.equal(await s.last('undone'), null);
  });

  test('it names the question the answer was given to, whatever the card asks by now', async (t) => {
    const s = await setup(t);
    for (const key of ['edited', 'asked', 'done']) await s.receipt(await s.decide(key), 'delivered');
    await s.write('edited', { state: 'waiting', ask: 'Another?' });
    await s.write('asked', { state: 'you', ask: 'Another?' });
    await s.write('done', { state: 'done' });
    assert.equal((await s.owner('POST', '/owner/agents/revoke', { id: 'bot' })).status, 200);
    const { cards } = await s.state();
    const seen = Object.fromEntries(cards.map((c) => [c.key, [c.state, c.ask, c.last_reply.question]]));
    assert.deepEqual(seen, {
      edited: ['waiting', 'Another?', 'Question of edited?'], asked: ['waiting', 'Another?', 'Question of asked?'], done: ['done', 'Question of done?', 'Question of done?'],
    });
  });

  test('two records that fit the answer alike are no record', async (t) => {
    const s = await setup(t);
    await s.receipt(await s.decide('twice'), 'delivered');
    await s.decide('twice');
    await s.write('twice', { state: 'done' });
    assert.equal((await s.last('twice')).receipt, null);
    await s.board.pool.query("update messages set answered_at = (select answered_at from cards where key = 'twice') where kind = 'question'");
    assert.equal(await s.last('twice'), null);
  });

  test('without a record that fits the answer shown it is none', async (t) => {
    const s = await setup(t);
    for (const key of ['words', 'time']) {
      await s.receipt(await s.decide(key), 'delivered');
      await s.write(key, { state: 'done' });
      assert.equal((await s.last(key)).receipt, 'delivered');
    }
    await s.board.pool.query("update cards set last_answer = 'No' where key = 'words'");
    await s.board.pool.query(`update cards set answered_at = ${tsParam(s.board.pool, 1)} where key = 'time'`, ['2026-01-05T09:00:00.000Z']);
    assert.deepEqual([await s.last('words'), await s.last('time')], [null, null]);
  });

  test('an answer given between the reads of one snapshot is not laid to the one shown', async (t) => {
    const s = await setup(t);
    await s.decide('race');
    await s.write('race', { state: 'you', ask: 'And now?' });
    const { pool } = s.board;
    const { query } = pool;
    let cards;
    pool.query = async (sql, params) => {
      if (/c\.id as _card_id/.test(sql)) return (cards = query.call(pool, sql, params));
      if (!/r\.body = c\.last_answer/.test(sql)) return query.call(pool, sql, params);
      pool.query = query;
      await cards;
      await s.receipt(await s.reply('race'), 'delivered');
      return query.call(pool, sql, params);
    };
    t.after(() => { pool.query = query; });
    const shown = (await s.state()).cards.find((c) => c.key === 'race');
    assert.deepEqual([shown.state, shown.last_answer, shown.last_reply], ['you', 'Yes', null]);
    assert.equal((await s.last('race')).receipt, 'delivered');
  });

  test('agents are not told of it, and the demo tells it as the server does', async (t) => {
    const s = await setup(t);
    await s.receipt(await s.decide('ship'), 'delivered');
    await s.write('ship', { state: 'done' });
    assert.equal((await s.last('ship')).receipt, 'delivered');
    for (const [action, input] of [['read_card', { project: 'web', key: 'ship' }], ['list_cards', { project: 'web' }]]) {
      const data = await s.act(action, input);
      assert.match(JSON.stringify(data), /ship/);
      assert.doesNotMatch(JSON.stringify(data), /last_reply/, action);
    }
    const mcp = await s.board.mcp(s.tokens.bot, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'read_card', arguments: { project: 'web', key: 'ship' } } });
    const said = JSON.stringify(mcp.data);
    assert.match(said, /ship/);
    assert.doesNotMatch(said, /last_reply/);

    const demo = (await createDemoStore({ latencyMs: 0 }).handle('/owner/state')).data.cards;
    const fields = Object.keys(await s.last('ship')).sort();
    for (const c of demo) {
      if (!c.last_answer) assert.equal(c.last_reply, null, c.key);
      else assert.deepEqual(Object.keys(c.last_reply).sort(), fields, c.key);
    }
    assert.deepEqual(demo.filter((c) => c.last_reply).map((c) => c.last_reply.receipt).sort(), ['delivered', null]);
  });
});

describe('Answers that have not arrived', () => {
  // The answer to a question that is no card's own is told nowhere but in the list of answers.
  const askAlone = async (s, name, agent) => {
    const { question } = await s.act('ask_owner', { project: 'web', question: `Question ${name}?` }, agent);
    const { status, data } = await s.owner('POST', '/owner/reply', { question_id: question.id_str, text: `Answer ${name}`, question_version: '0' });
    assert.equal(status, 200, JSON.stringify(data));
    return data.reply_id_str;
  };

  const set = (s, id, what) => s.board.pool.query(`update messages set ${what} where id = cast($1 as bigint)`, [id]);
  // The answers in the list that carry a reply, by the last word of it.
  const listed = async (s) => Object.fromEntries((await s.state()).answered.filter((q) => q.reply_id).map((q) => [q.reply.split(' ').at(-1), brief(q)]));

  test('one that was refused or needs checking stays in the list until it is sent again or opened again', async (t) => {
    const s = await setup(t);
    const id = {};
    for (const how of ['failed', 'checking']) await s.receipt(id[how] = await askAlone(s, how), how);
    // One about a card is no card's own either.
    await s.write('ship', { state: 'done' });
    await s.act('ask_owner', { project: 'web', key: 'ship', question: 'Question about?' });
    await s.receipt(id.about = await s.reply('ship', { text: 'Answer about' }, 'ask_owner'), 'failed');
    await s.receipt(await askAlone(s, 'fine'), 'delivered');
    await s.bury(Object.values(id));
    assert.deepEqual(await listed(s), { failed: [id.failed, ...FATES.failed], checking: [id.checking, ...FATES.checking], about: [id.about, ...FATES.failed] });
    const { answered } = await s.state();
    assert.equal(new Set(answered.map((q) => q.id_str)).size, answered.length, 'none twice');
    const times = answered.map((q) => Date.parse(q.answered_at));
    assert.deepEqual(times, [...times].sort((a, b) => b - a), 'the newest first');

    // The new one takes its place, the one opened again is a question, and neither old one is left.
    const retry = await s.owner('POST', '/owner/reply/retry', { reply_id: id.failed, action: 'retry' });
    assert.equal(retry.status, 200, JSON.stringify(retry.data));
    assert.equal((await s.owner('POST', '/owner/reply/retry', { reply_id: id.checking, action: 'reopen' })).status, 200);
    assert.deepEqual(await listed(s), { failed: [retry.data.reply_id_str, ...FATES.queued], about: [id.about, ...FATES.failed] });
    assert.deepEqual((await s.state()).questions.map((q) => q.body), ['Question checking?']);
    await s.receipt(retry.data.reply_id_str, 'delivered');
    assert.deepEqual(Object.keys(await listed(s)), ['about']);
  });

  test('one its agent has never fetched stays in the list until it is fetched', async (t) => {
    const s = await setup(t);
    const id = await askAlone(s, 'unread');
    await s.bury([id]);
    assert.deepEqual(await listed(s), { unread: [id, ...FATES.queued] });
    assert.equal((await s.act('fetch_replies', {})).replies.length, 1);
    assert.deepEqual(await listed(s), {});
  });

  test('one that was fetched and never confirmed, or whose agent was removed, leaves the list as before', async (t) => {
    const s = await setup(t);
    await set(s, await askAlone(s, 'claimed'), 'fetched_at = now()');
    await askAlone(s, 'returned', 'leaver');
    await set(s, await askAlone(s, 'returned-claimed', 'leaver'), 'fetched_at = now()');
    const refused = await askAlone(s, 'returned-failed', 'leaver');
    await s.act('ack_replies', { receipts: [{ reply_id: refused, status: 'failed', refusal: 'hook offline' }] }, 'leaver');
    assert.equal((await s.owner('POST', '/owner/agents/revoke', { id: 'leaver' })).status, 200);
    assert.deepEqual(Object.keys(await listed(s)).sort(), ['claimed', 'returned', 'returned-claimed', 'returned-failed'], 'among the newest 50 all are told');
    await s.bury();
  });

  test('an agent that never confirms anything does not make the snapshot grow, 5000 answers later', async (t) => {
    const s = await setup(t);
    const { pool } = s.board;
    // Fetched long ago and never confirmed. The first 50 are the newest; the rest go before them.
    const add = async (from, to) => {
      const { rows: [{ last }] } = await pool.query('select coalesce(max(id), 0) as last from messages');
      await pool.query(`insert into messages (kind, agent_id, project_id, body, created_at, answered_at)
        with recursive n(i) as (select cast(${from} as integer) union all select i + 1 from n where i < ${to})
        select 'question', 'bot', (select id from projects where name = 'web'), 'Question ' || i, ${tsParam(pool, 1)}, ${tsParam(pool, 1)} from n`,
      [new Date(Date.now() - from * 1000).toISOString()]);
      await pool.query(`insert into messages (kind, question_id, agent_id, project_id, body, reply_kind, created_at, fetched_at)
        select 'reply', id, agent_id, project_id, 'Yes', 'reply', answered_at, answered_at from messages
          where kind = 'question' and id > cast($1 as bigint)`, [String(last)]);
    };
    await add(1, 50);
    const before = await s.state();
    assert.equal(before.answered.length, 50);
    await add(51, 5000);
    const { rows: [{ n }] } = await pool.query("select cast(count(*) as integer) as n from messages where kind = 'reply' and fetched_at is not null and acked_at is null");
    assert.equal(n, 5000);
    const after = await s.state();
    assert.equal(after.answered.length, 50);
    const byId = ({ answered }) => answered.sort((a, b) => a.id - b.id);
    assert.deepEqual(byId(after), byId(before));
    assert.equal(JSON.stringify(after).length, JSON.stringify(before).length);
  });

  test('one a card got before its last question stays in the list while its agent has the card, and can be sent again', async (t) => {
    const s = await setup(t);
    const ask = (key, n, agent) => s.write(key, { state: 'you', ask: `${key} asks ${n}?` }, agent);
    const answer = async (key, n, fate) => {
      const id = await s.reply(key, { text: `${n} ${key}` });
      if (fate) await s.receipt(id, fate);
      return id;
    };
    const id = {};
    const first = async (key, fate = 'failed') => { await ask(key, 1); id[key] = await answer(key, 1, fate); };
    // It asks again.
    for (const [key, fate] of [['asks', 'failed'], ['unsure', 'checking'], ['unread', null], ['fine', 'delivered']]) { await first(key, fate); await ask(key, 2); }
    // It has the next answer as well.
    for (const state of ['waiting', 'doing', 'done']) {
      await first(state);
      await ask(state, 2);
      await answer(state, 2, 'delivered');
      if (state !== 'waiting') await s.write(state, { state });
    }
    // The next answer was taken back, or opened again.
    await first('undone');
    await ask('undone', 2);
    const held = await s.reply('undone', { undo_window_ms: 15000 });
    assert.equal((await s.owner('POST', '/owner/reply/undo', { reply_id: held })).status, 200);
    await first('reopened');
    await ask('reopened', 2);
    assert.equal((await s.owner('POST', '/owner/reply/retry', { reply_id: await answer('reopened', 2, 'failed'), action: 'reopen' })).status, 200);
    // Another agent took the card over, and this one asks nothing new.
    await first('taken');
    await ask('taken', 2, 'helper');
    await first('last');
    await s.write('last', { state: 'doing' });

    const kept = ['asks', 'doing', 'reopened', 'undone', 'unread', 'unsure', 'waiting'];
    await s.bury(kept.map((key) => id[key]));
    const list = await listed(s);
    assert.deepEqual(Object.fromEntries(Object.entries(list).map(([key, r]) => [key, r[0]])), Object.fromEntries(kept.map((key) => [key, id[key]])));
    assert.equal((await s.last('last')).receipt, 'failed', 'the card tells of its last answer itself');

    // What is left out could not have been sent again, and what stays not while the card asks something new or is at work.
    const retry = async (key) => (await s.owner('POST', '/owner/reply/retry', { reply_id: id[key], action: 'retry' }));
    for (const key of ['done', 'taken', 'asks', 'doing']) assert.equal((await retry(key)).data.error, 'card_state_changed', key);
    // It can be once the card waits for the agent.
    assert.equal((await retry('waiting')).status, 200);
    await answer('asks', 2, 'delivered');
    const again = await retry('asks');
    assert.equal(again.status, 200, JSON.stringify(again.data));
    assert.deepEqual((await listed(s)).asks, [again.data.reply_id_str, ...FATES.queued]);
  });

  test('the questions page shows it and sends it again', { skip }, async (t) => {
    const s = await setup(t);
    await s.write('busy', { state: 'doing' });
    const lost = await askAlone(s, 'lost');
    await s.receipt(lost, 'failed');
    await s.receipt(await askAlone(s, 'fine'), 'delivered');
    await s.bury([lost]);
    const page = await openBoardPage(t, s.board);
    await page.evalJs(`all('#vlist .nav-row').find((x) => x.textContent.startsWith('Inbox')).click()`);
    const row = `all('.q-item').find((x) => x.textContent.includes('Answer lost'))`;
    await page.until(row);
    assert.match(await page.evalJs(`${row}.innerText`), /refused: hook offline/);
    assert.equal(await page.evalJs(`all('.q-item').some((x) => x.textContent.includes('Answer fine'))`), false);
    await page.evalJs(`${row}.querySelector('[data-reply-retry]').click()`);
    await page.until(`${row}?.innerText.includes('waiting to be fetched')`);
    const { replies } = await s.act('fetch_replies', {});
    assert.deepEqual(replies.map((r) => r.text), ['Answer lost']);
    await page.clean();
  });
});
