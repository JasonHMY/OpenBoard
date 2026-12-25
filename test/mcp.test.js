import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { ACTIONS } from '../src/actions.js';
import { startBoard } from './helpers.js';

describe('MCP at /mcp', () => {
  let board;
  let token;
  let id = 0;
  const call = (method, params) => board.mcp(token, { jsonrpc: '2.0', id: ++id, method, params });
  const tool = async (name, args) => (await call('tools/call', { name, arguments: args })).data.result;

  before(async () => {
    board = await startBoard();
    await board.project('alpha');
    token = await board.addAgent('agent-mcp');
  });
  after(() => board.close());

  test('initialize, initialized notification and ping', async () => {
    const init = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
    assert.equal(init.status, 200);
    assert.equal(init.data.result.protocolVersion, '2025-06-18');
    assert.equal(init.data.result.serverInfo.name, 'openboard');
    assert.ok(init.data.result.capabilities.tools);
    const note = await board.mcp(token, { jsonrpc: '2.0', method: 'notifications/initialized' });
    assert.equal(note.status, 202);
    assert.deepEqual((await call('ping')).data.result, {});
    const odd = await call('initialize', { protocolVersion: '1999-01-01' });
    assert.equal(odd.data.result.protocolVersion, '2025-11-25');
  });

  test('tools/list is the same actions as the HTTP API', async () => {
    const r = await call('tools/list');
    assert.deepEqual(r.data.result.tools.map((t) => t.name), ACTIONS.map((a) => a.name));
    assert.deepEqual(r.data.result.tools.map((t) => t.name),
      ['list_projects', 'list_cards', 'search_cards', 'read_card', 'write_card', 'ask_owner', 'fetch_replies', 'ack_replies',
        'list_todos', 'add_todo', 'edit_todo', 'complete_todo']);
    for (const t of r.data.result.tools) assert.equal(t.inputSchema.type, 'object');
  });

  test('write and read through MCP match the HTTP API', async () => {
    const created = await tool('write_card', { project: 'alpha', key: 'm-1', base: null, title: 'Via MCP' });
    assert.equal(created.isError, undefined);
    assert.equal(created.structuredContent.status, 'adopted');
    assert.deepEqual(JSON.parse(created.content[0].text), created.structuredContent);
    const viaMcp = (await tool('read_card', { project: 'alpha', key: 'm-1' })).structuredContent;
    const viaHttp = (await board.act(token, 'read_card', { project: 'alpha', key: 'm-1' })).data;
    assert.deepEqual(viaMcp, viaHttp);

    const stale = await tool('write_card', { project: 'alpha', key: 'm-1', base: null, title: 'again' });
    assert.equal(stale.isError, true);
    assert.equal(stale.structuredContent.why, 'stale-base');
    const httpStale = await board.act(token, 'write_card', { project: 'alpha', key: 'm-1', base: null, title: 'again' });
    assert.deepEqual(stale.structuredContent, httpStale.data);
  });

  test('ask, fetch and ack over MCP', async () => {
    const asked = await tool('ask_owner', { project: 'alpha', question: 'Which colour?' });
    const owner = await board.owner();
    await owner('POST', '/owner/reply', { question_id: asked.structuredContent.question.id, text: 'Blue' });
    const replies = (await tool('fetch_replies', {})).structuredContent.replies;
    assert.equal(replies[0].text, 'Blue');
    const acked = (await tool('ack_replies', { receipts: [{ reply_id: replies[0].reply_id, status: 'delivered' }] })).structuredContent;
    assert.deepEqual(acked.receipts, [{ reply_id: replies[0].reply_id, status: 'delivered' }]);
  });

  test('protocol errors', async () => {
    const unknown = await call('tools/call', { name: 'drop_tables', arguments: {} });
    assert.equal(unknown.data.error.code, -32601);
    const badArgs = await call('tools/call', { name: 'read_card', arguments: 'nope' });
    assert.equal(badArgs.data.error.code, -32602);
    const method = await call('resources/list');
    assert.equal(method.data.error.code, -32601);
    const parse = await board.mcp(token, '{not json');
    assert.equal(parse.status, 400);
    assert.equal(parse.data.error.code, -32700);
    const invalid = await board.mcp(token, { id: 9, method: 'ping' });
    assert.equal(invalid.data.error.code, -32600);
  });

  test('auth is the same as HTTP: identical 401 for bad tokens', async () => {
    const r = await board.mcp(`wba_${'x'.repeat(43)}`, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.equal(r.status, 401);
    assert.deepEqual(r.data, { error: 'bad_token' });
    assert.equal(r.headers.get('www-authenticate'), 'Bearer error="invalid_token"');
    const none = await board.mcp(null, { jsonrpc: '2.0', id: 1, method: 'tools/list' });
    assert.equal(none.status, 401);
  });

  test('GET is not offered and foreign origins are refused', async () => {
    const get = await fetch(`${board.base}/mcp`, { headers: { authorization: `Bearer ${token}` } });
    assert.equal(get.status, 405);
    const foreign = await board.mcp(token, { jsonrpc: '2.0', id: 1, method: 'ping' }, { origin: 'https://evil.example' });
    assert.equal(foreign.status, 403);
  });

  test('a batch is capped and each message costs a rate-limit slot', async () => {
    const tooBig = await board.mcp(token, Array.from({ length: 21 }, (_, i) => ({ jsonrpc: '2.0', id: i, method: 'ping' })));
    assert.equal(tooBig.status, 400);
    assert.equal(tooBig.data.error.code, -32600);
  });

  test('batches answer each request', async () => {
    const r = await board.mcp(token, [
      { jsonrpc: '2.0', id: 'a', method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 'b', method: 'tools/list' },
    ]);
    assert.deepEqual(r.data.map((m) => m.id), ['a', 'b']);
  });
});

describe('MCP batch rate limit', () => {
  let board;
  before(async () => {
    board = await startBoard({ BOARD_AGENT_RATE: '5' });
  });
  after(() => board.close());

  test('a batch cannot carry more calls than the limit allows', async () => {
    const token = await board.addAgent('agent-batch');
    const batch = Array.from({ length: 6 }, (_, i) => ({ jsonrpc: '2.0', id: i, method: 'tools/call', params: { name: 'list_projects', arguments: {} } }));
    const r = await board.mcp(token, batch);
    assert.equal(r.status, 429);
  });
});
