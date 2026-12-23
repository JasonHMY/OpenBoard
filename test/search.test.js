import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { startBoard } from './helpers.js';

describe('search_cards', () => {
  let board;
  let full;
  let alphaOnly;
  let listOnly;
  let noList;
  const search = async (token, input) => board.act(token, 'search_cards', input);
  const keys = async (input, token = full) => {
    const r = await search(token, input);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data.cards.map((c) => c.key);
  };

  before(async () => {
    board = await startBoard();
    await board.project('alpha');
    await board.project('beta');
    full = await board.addAgent('agent-full');
    alphaOnly = await board.addAgent('agent-alpha', { permissions: { v: 1, projects: ['alpha'], actions: '*' } });
    listOnly = await board.addAgent('agent-list', { permissions: { v: 1, projects: '*', actions: ['list_projects', 'list_cards'] } });
    noList = await board.addAgent('agent-writer', { permissions: { v: 1, projects: '*', actions: ['write_card'] } });
    const write = async (project, key, extra) => {
      const r = await board.act(full, 'write_card', { project, key, base: null, ...extra });
      assert.equal(r.status, 200, JSON.stringify(r.data));
    };
    await write('alpha', 'login-flow', { title: 'Login flow rework', body: 'Rotate the session cookie and keep 100% coverage.', state: 'done' });
    await write('alpha', 'pay', { title: 'Payment retries', body: 'exponential backoff_v2', ask: 'Raise the retry cap?', suggest: 'Cap at five', state: 'you' });
    await write('beta', 'umlaut', { title: '\u00c4rger mit Exporten', body: 'plain' });
    await write('beta', 'long', { title: 'Long note', body: `${'filler '.repeat(80)}needle ${'tail '.repeat(80)}` });
  });
  after(() => board.close());

  test('every word must appear somewhere in title, key, body, ask or suggestion, in any case', async () => {
    assert.deepEqual(await keys({ query: 'LOGIN cookie' }), ['login-flow']);
    assert.deepEqual(await keys({ query: 'login nomatch' }), []);
    assert.deepEqual(await keys({ query: 'retry cap' }), ['pay'], 'from the question');
    assert.deepEqual(await keys({ query: 'five' }), ['pay'], 'from the suggestion');
    assert.deepEqual(await keys({ query: 'login-flow' }), ['login-flow'], 'from the key');
    assert.deepEqual(await keys({ query: '\u00e4rger' }), ['umlaut'], 'case folding beyond ASCII');
    assert.deepEqual(await keys({ query: '  Login   flow ' }), ['login-flow']);
  });

  test('characters that mean something to SQL are plain text', async () => {
    assert.deepEqual(await keys({ query: '100%' }), ['login-flow']);
    assert.deepEqual(await keys({ query: '%' }), ['login-flow']);
    assert.deepEqual(await keys({ query: 'backoff_v2' }), ['pay']);
    assert.deepEqual(await keys({ query: '_' }), ['pay']);
  });

  test('results are newest first, include finished cards and never carry bodies', async () => {
    const r = await search(full, { query: 'a' });
    assert.deepEqual(r.data.cards.map((c) => c.key), ['long', 'umlaut', 'pay', 'login-flow']);
    assert.equal(r.data.next_cursor, null);
    for (const c of r.data.cards) {
      assert.deepEqual(Object.keys(c).filter((k) => !['project', 'key', 'title', 'state', 'updated_at', 'snippet'].includes(k)), []);
    }
    assert.equal(r.data.cards.at(-1).state, 'done');
    const long = (await search(full, { query: 'needle' })).data.cards[0];
    assert.match(long.snippet, /needle/);
    assert.ok(long.snippet.length <= 140, `snippet is short, got ${long.snippet.length}`);
    assert.equal((await search(full, { query: 'rework' })).data.cards[0].snippet, undefined, 'a title match needs no snippet');
  });

  test('limit and cursor page through without gaps or repeats', async () => {
    const first = (await search(full, { query: 'a', limit: 3 })).data;
    assert.equal(first.cards.length, 3);
    assert.equal(typeof first.next_cursor, 'string');
    const second = (await search(full, { query: 'a', limit: 3, cursor: first.next_cursor })).data;
    assert.deepEqual(second.cards.map((c) => c.key), ['login-flow']);
    assert.equal(second.next_cursor, null);
  });

  test('project filter and project permission', async () => {
    assert.deepEqual(await keys({ query: 'a', project: 'beta' }), ['long', 'umlaut']);
    assert.deepEqual(await keys({ query: 'a' }, alphaOnly), ['pay', 'login-flow']);
    assert.equal((await search(alphaOnly, { query: 'a', project: 'beta' })).status, 403);
    assert.equal((await search(full, { query: 'a', project: 'gamma' })).status, 404);
  });

  test('an agent that may list but not read searches titles and keys only', async () => {
    assert.deepEqual(await keys({ query: 'login' }, listOnly), ['login-flow']);
    assert.deepEqual(await keys({ query: 'cookie' }, listOnly), [], 'body text stays unsearchable');
    assert.deepEqual(await keys({ query: 'retry cap' }, listOnly), [], 'questions stay unsearchable');
    assert.equal((await search(listOnly, { query: 'needle' })).data.cards.length, 0);
    assert.equal((await search(listOnly, { query: 'long' })).data.cards[0].snippet, undefined);
    const denied = await search(noList, { query: 'login' });
    assert.equal(denied.status, 403);
    assert.equal(denied.data.why, 'permission_denied');
  });

  test('bad input is refused', async () => {
    for (const input of [
      {}, { query: '' }, { query: '   ' }, { query: 'x'.repeat(201) }, { query: 5 },
      { query: 'a', limit: 0 }, { query: 'a', limit: 51 }, { query: 'a', limit: '5' },
      { query: 'a', cursor: 'abc' }, { query: 'a', cursor: 3 }, { query: 'a', sort: 'x' },
    ]) {
      const r = await search(full, input);
      assert.equal(r.status, 400, JSON.stringify(input));
      assert.equal(r.data.why, 'invalid-input', JSON.stringify(input));
    }
  });

  test('a card whose owner reply can still be undone shows as waiting on the owner', async () => {
    const owner = await board.owner();
    const state = (await owner('GET', '/owner/state')).data;
    const q = state.questions.find((x) => x.key === 'pay');
    const reply = await owner('POST', '/owner/reply', { question_id: q.id_str, text: 'five is fine', undo_window_ms: 5000 });
    assert.equal(reply.status, 200, JSON.stringify(reply.data));
    assert.equal((await search(full, { query: 'payment' })).data.cards[0].state, 'you');
    assert.equal((await owner('POST', '/owner/reply/undo', { reply_id: reply.data.reply_id_str })).status, 200);
  });

  test('the same search over MCP', async () => {
    const r = await board.mcp(full, {
      jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search_cards', arguments: { query: 'login' } },
    });
    assert.equal(r.status, 200);
    assert.deepEqual(r.data.result.structuredContent.cards.map((c) => c.key), ['login-flow']);
  });
});
