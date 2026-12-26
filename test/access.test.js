import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { runAction } from '../src/actions.js';
import { writeToken } from '../src/install.js';
import { REPO, setNextSeq, startBoard, tempDir } from './helpers.js';

const execFileP = promisify(execFile);
const READ = ['list_projects', 'list_cards', 'search_cards', 'read_card', 'list_todos'];
const WRITE = ['write_card', 'ask_owner', 'fetch_replies', 'ack_replies', 'add_todo', 'edit_todo', 'complete_todo'];
const soon = (ms) => new Date(Date.now() + ms).toISOString();

describe('owner-managed read and write switches', () => {
  let board;
  let owner;
  let n = 0;
  before(async () => {
    board = await startBoard();
    await board.project('alpha');
    await board.project('beta');
    owner = await board.owner();
  });
  after(() => board.close());

  // Every test gets its own agent, so switches never leak between tests.
  async function agent(extra = {}) {
    n += 1;
    const id = `bot-${String.fromCharCode(96 + n)}`;
    const token = await board.addAgent(id, extra);
    return { id, token };
  }
  const set = (body) => owner('POST', '/owner/agents/access', body);
  const state = async () => (await owner('GET', '/owner/state')).data;
  const row = async (id) => (await state()).agents.find((a) => a.id === id);
  const changes = async (id) => (await state()).access_changes.filter((c) => c.agent === id);
  const stored = async (id) => (await board.pool.query('select permissions from agents where id = $1', [id])).rows[0].permissions;
  const card = (token, key) => board.act(token, 'write_card', { project: 'alpha', key, base: null, title: `card ${key}` });

  test('a new agent has both switches on, forever', async () => {
    const { id } = await agent();
    const { access, permissions } = await row(id);
    assert.deepEqual(access.read, { on: true, partial: false, until: null, expired_at: null });
    assert.deepEqual(access.write, { on: true, partial: false, until: null, expired_at: null });
    assert.deepEqual(permissions, { v: 1, projects: '*', actions: '*' });
    assert.deepEqual(await changes(id), []);
  });

  test('switching write off refuses every write on the next request and keeps reads', async () => {
    const { id, token } = await agent();
    assert.equal((await card(token, 'before-off')).status, 200);
    const off = await set({ id, switch: 'write', on: false });
    assert.equal(off.status, 200, JSON.stringify(off.data));
    assert.equal(off.data.changed, true);
    for (const [name, input] of [
      ['write_card', { project: 'alpha', key: 'no', base: null, title: 'no' }],
      ['ask_owner', { project: 'alpha', question: 'may I?' }],
      ['fetch_replies', {}],
      ['ack_replies', { receipts: [{ reply_id: 1, status: 'delivered' }] }],
    ]) {
      const r = await board.act(token, name, input);
      assert.equal(r.status, 403, `${name} ${JSON.stringify(r.data)}`);
      assert.equal(r.data.why, 'permission_denied');
      assert.equal(r.data.permission, 'write');
    }
    assert.equal((await board.act(token, 'read_card', { project: 'alpha', key: 'before-off' })).status, 200);
    assert.equal((await board.act(token, 'list_projects')).status, 200);
    const a = await row(id);
    assert.deepEqual(a.permissions.actions, READ);
    assert.equal(a.access.write.on, false);
    assert.equal(a.access.read.on, true);
  });

  test('switching read off refuses list, search and read; switching back restores full access', async () => {
    const { id, token } = await agent();
    assert.equal((await set({ id, switch: 'read', on: false })).status, 200);
    for (const [name, input] of [
      ['list_projects', {}],
      ['list_cards', {}],
      ['search_cards', { query: 'card' }],
      ['read_card', { project: 'alpha', key: 'before-off' }],
    ]) {
      const r = await board.act(token, name, input);
      assert.equal(r.status, 403, name);
      assert.equal(r.data.permission, 'read', name);
    }
    assert.equal((await card(token, 'write-only')).status, 200, 'write keeps working without read');
    assert.equal((await set({ id, switch: 'read', on: true })).status, 200);
    assert.equal((await board.act(token, 'search_cards', { query: 'card' })).status, 200);
    assert.deepEqual((await stored(id)).actions, '*', 'both switches on again collapses back to all actions');
  });

  test('a switch with an end time works until then, then refuses and reads as off', async () => {
    const { id, token } = await agent();
    await set({ id, switch: 'write', on: false });
    const until = soon(1500);
    const on = await set({ id, switch: 'write', on: true, until });
    assert.equal(on.status, 200, JSON.stringify(on.data));
    assert.equal(on.data.agent.access.write.until, until);
    assert.equal((await card(token, 'in-time')).status, 200);
    // A server that predates switches sees only the permanent actions, so a rollback fails closed.
    assert.deepEqual((await stored(id)).actions, READ);
    const me = await fetch(`${board.base}/api/v1/me`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json());
    assert.equal(me.agent.access.write.until, until);
    assert.ok(WRITE.every((name) => me.agent.permissions.actions.includes(name)));

    await sleep(1700);
    const late = await card(token, 'too-late');
    assert.equal(late.status, 403);
    assert.equal(late.data.permission, 'write');
    assert.equal(late.data.expired_at, until);
    assert.match(late.data.reason, /expired/);
    const after = await row(id);
    assert.deepEqual(after.access.write, { on: false, partial: false, until: null, expired_at: until });
    assert.deepEqual(after.permissions.actions, READ);
    assert.equal((await board.act(token, 'fetch_replies')).data.permission, 'write');
  });

  test('changing the end time is one more recorded change, and hours are counted by the server', async () => {
    const { id } = await agent();
    const before1 = Date.now();
    const one = await set({ id, switch: 'read', on: true, hours: 1 });
    assert.equal(one.status, 200, JSON.stringify(one.data));
    const first = Date.parse(one.data.agent.access.read.until);
    assert.ok(first >= before1 + 3_600_000 - 1000 && first <= Date.now() + 3_600_000 + 1000);
    const two = await set({ id, switch: 'read', on: true, hours: 24 });
    assert.ok(Date.parse(two.data.agent.access.read.until) > first + 22 * 3_600_000);
    const forever = await set({ id, switch: 'read', on: true });
    assert.equal(forever.data.agent.access.read.until, null);
    assert.equal(forever.data.changed, true);
    const again = await set({ id, switch: 'read', on: true });
    assert.equal(again.data.changed, false, 'nothing changes, nothing is recorded');
    const log = await changes(id);
    assert.equal(log.length, 3);
    assert.ok(log.every((c) => c.switch === 'read' && c.actor === 'owner'));
    assert.equal(log[0].after.until, null);
    assert.equal(log[1].before.until, one.data.agent.access.read.until);
    const audit = (await board.admin('GET', '/admin/audit')).data.entries.filter((e) => e.target === id);
    assert.equal(audit.filter((e) => e.action === 'agent.access.read').length, 3);
  });

  test('undo puts one change back and refuses once that switch has moved again', async () => {
    const { id, token } = await agent();
    await set({ id, switch: 'write', on: false });
    const [off] = await changes(id);
    assert.deepEqual(off.undo, { on: true, until: null });
    const undone = await owner('POST', '/owner/agents/access/undo', { change_id: off.id });
    assert.equal(undone.status, 200, JSON.stringify(undone.data));
    assert.equal((await card(token, 'after-undo')).status, 200);
    const twice = await owner('POST', '/owner/agents/access/undo', { change_id: off.id });
    assert.equal(twice.status, 409);
    assert.equal(twice.data.error, 'access_changed');
    const [redo] = await changes(id);
    assert.equal(redo.switch, 'write');
    assert.equal((await changes(id))[1].undo, null, 'an older change offers no undo');
    assert.equal((await owner('POST', '/owner/agents/access/undo', { change_id: redo.id })).status, 200);
    assert.equal((await card(token, 'off-again')).status, 403);
    assert.equal((await owner('POST', '/owner/agents/access/undo', { change_id: '999999' })).status, 404);
  });

  test('undo works on change ids past the safe integer range', async () => {
    const { id, token } = await agent();
    // Odd ids above 2^53: a number would round them to a neighbour.
    await setNextSeq(board.pool, 'audit', '9007199254740993');
    assert.equal((await set({ id, switch: 'write', on: false })).status, 200);
    const [off] = await changes(id);
    assert.equal(off.id, '9007199254740993');
    const undone = await owner('POST', '/owner/agents/access/undo', { change_id: off.id });
    assert.equal(undone.status, 200, JSON.stringify(undone.data));
    assert.equal((await card(token, 'big-undo')).status, 200);
    const stale = await owner('POST', '/owner/agents/access/undo', { change_id: off.id });
    assert.equal(stale.status, 409, JSON.stringify(stale.data));
    assert.equal(stale.data.error, 'access_changed');
  });

  test('undo never reopens access whose time has passed', async () => {
    const { id, token } = await agent();
    await set({ id, switch: 'write', on: false });
    await set({ id, switch: 'write', on: true, until: soon(1200) });
    await set({ id, switch: 'write', on: false });
    await sleep(1400);
    const [last] = await changes(id);
    assert.equal(last.undo, null);
    const r = await owner('POST', '/owner/agents/access/undo', { change_id: last.id });
    assert.equal(r.status, 409);
    assert.equal(r.data.error, 'nothing_to_undo');
    assert.equal((await card(token, 'still-shut')).status, 403);
  });

  test('undo of "one hour" after it lapsed restores the permanent access it replaced', async () => {
    const { id, token } = await agent();
    await set({ id, switch: 'write', on: true, until: soon(1200) });
    await sleep(1400);
    assert.equal((await card(token, 'lapsed')).status, 403);
    const [hour] = await changes(id);
    assert.deepEqual(hour.undo, { on: true, until: null });
    assert.equal((await owner('POST', '/owner/agents/access/undo', { change_id: hour.id })).status, 200);
    assert.equal((await card(token, 'restored')).status, 200);
  });

  test('turning everything off closes both switches and keeps the token', async () => {
    const { id, token } = await agent();
    const off = await owner('POST', '/owner/agents/access/off', { id });
    assert.equal(off.status, 200, JSON.stringify(off.data));
    assert.equal(off.data.changed, true);
    assert.equal(off.data.change_ids.length, 2);
    const r = await board.act(token, 'list_projects');
    assert.equal(r.status, 403, 'still a known agent, not an unknown token');
    assert.deepEqual((await row(id)).permissions.actions, []);
    assert.equal((await changes(id)).length, 2);
    const again = await owner('POST', '/owner/agents/access/off', { id });
    assert.equal(again.data.changed, false);
    assert.deepEqual(again.data.change_ids, []);
    assert.equal((await changes(id)).length, 2);
  });

  test('a hand-picked action list shows as partial and undo restores it exactly', async () => {
    const { id, token } = await agent({ permissions: { v: 1, projects: ['alpha'], actions: ['write_card'] } });
    const a = await row(id);
    assert.deepEqual(a.access.write, { on: false, partial: true, until: null, expired_at: null });
    assert.equal(a.access.read.partial, false);
    await set({ id, switch: 'write', on: true });
    assert.equal((await board.act(token, 'ask_owner', { project: 'alpha', question: 'ok?' })).status, 200);
    const [on] = await changes(id);
    assert.equal((await owner('POST', '/owner/agents/access/undo', { change_id: on.id })).status, 200);
    // What was in effect comes back: write_card carries the to-do writes with it.
    assert.deepEqual((await stored(id)).actions, ['write_card', 'add_todo', 'edit_todo', 'complete_todo']);
    assert.deepEqual((await row(id)).permissions.projects, ['alpha'], 'switches never widen the project list');
  });

  test('an action list made before search existed counts as full read', async () => {
    const old = ['list_projects', 'list_cards', 'read_card'];
    const { id, token } = await agent({ permissions: { v: 1, projects: '*', actions: old } });
    assert.equal((await row(id)).access.read.on, true);
    assert.equal((await board.act(token, 'search_cards', { query: 'card' })).status, 200);
  });

  test('switches gate task delivery, the owner task list and push delivery permits', async () => {
    const push = await agent({ channel: 'push-hook', route: { target: 'local' } });
    const pull = await agent();
    await owner('POST', '/owner/agents/access/off', { id: pull.id });
    const task = await owner('POST', '/owner/task', { project: 'alpha', agent_id: pull.id, text: 'do it' });
    assert.equal(task.status, 403, JSON.stringify(task.data));
    await set({ id: push.id, switch: 'write', on: false });
    const permit = await board.act(push.token, 'delivery_permit', { reply_id: 1, expected_route_version: 1 });
    assert.equal(permit.status, 403, JSON.stringify(permit.data));
    assert.equal(permit.data.error, 'permission_denied');
  });

  test('a write that was already authenticated re-checks the switch before it commits', async () => {
    const { id } = await agent();
    const authenticated = { id, permissions: { v: 1, projects: '*', actions: '*' } };
    await set({ id, switch: 'write', on: false });
    const ctx = { pool: board.pool, agent: authenticated, baseKey: Buffer.alloc(32), adminKey: board.adminKey };
    for (const [name, input] of [
      ['write_card', { project: 'alpha', key: 'raced', base: null, title: 'raced' }],
      ['ask_owner', { project: 'alpha', question: 'raced?' }],
      ['fetch_replies', {}],
      ['ack_replies', { receipts: [{ reply_id: 1, status: 'delivered' }] }],
    ]) {
      await assert.rejects(runAction(ctx, name, input), (e) => e.why === 'permission_denied', name);
    }
    assert.equal((await board.pool.query('select 1 from cards where key = $1', ['raced'])).rows.length, 0);
  });

  test('the admin routes mirror the owner routes; agent tokens reach neither', async () => {
    const { id, token } = await agent();
    const r = await board.admin('POST', '/admin/agents/access', { id, switch: 'write', on: false });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    const [c] = await changes(id);
    assert.equal(c.actor, 'admin');
    assert.equal((await board.admin('POST', '/admin/agents/access/undo', { change_id: c.id })).status, 200);
    assert.equal((await board.admin('POST', '/admin/agents/access/off', { id })).status, 200);
    const got = await board.admin('GET', `/admin/agents/${id}`);
    assert.equal(got.data.agent.access.read.on, false);
    assert.equal(got.data.agent.access_changes.length, 4);
    for (const p of ['/owner/agents/access', '/admin/agents/access']) {
      const res = await fetch(`${board.base}${p}`, {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ id, switch: 'write', on: true }),
      });
      assert.equal(res.status, 401, p);
    }
  });

  test('bad input, unknown and removed agents are refused without a record', async () => {
    const { id } = await agent();
    for (const body of [
      { id, switch: 'admin', on: true },
      { id, switch: 'read', on: 'yes' },
      { id, switch: 'read' },
      { id, switch: 'read', on: true, hours: 1, until: soon(60_000) },
      { id, switch: 'read', on: true, until: soon(-60_000) },
      { id, switch: 'read', on: true, until: '2999-01-01T00:00' },
      { id, switch: 'read', on: true, until: 'tomorrow' },
      { id, switch: 'read', on: true, hours: 0 },
      { id, switch: 'read', on: true, hours: 1.5 },
      { id, switch: 'read', on: true, hours: 100_000 },
      { id, switch: 'read', on: false, hours: 1 },
      { id, switch: 'read', on: true, extra: 1 },
      { switch: 'read', on: true },
    ]) {
      const r = await set(body);
      assert.equal(r.status, 400, JSON.stringify(body));
      assert.equal(r.data.error, 'invalid_input', JSON.stringify(body));
    }
    assert.equal((await set({ id: 'nobody', switch: 'read', on: false })).status, 404);
    assert.deepEqual(await changes(id), []);
    assert.equal((await board.admin('POST', `/admin/agents/${id}/revoke`, {})).status, 200);
    const gone = await set({ id, switch: 'read', on: false });
    assert.equal(gone.status, 409);
    assert.equal(gone.data.error, 'agent_revoked');
  });

  test('the CLI shows switches, changes them and undoes a change', async () => {
    const { id } = await agent();
    const home = tempDir('access-cli');
    const env = { ...process.env, BOARD_HOME: home, HOME: home, BOARD_URL: board.base, BOARD_ADMIN_KEY: board.adminKey };
    const cli = (...args) => execFileP(process.execPath, [path.join(REPO, 'src/cli.js'), ...args], { env });
    await cli('agent', 'access', id, 'write', 'on', '--hours', '2');
    const shown = JSON.parse((await cli('agent', 'access', id, '--json')).stdout);
    assert.ok(shown.access.write.until);
    assert.equal(shown.access_changes.length, 1);
    await cli('agent', 'access', 'undo', shown.access_changes[0].id);
    assert.equal(JSON.parse((await cli('agent', 'access', id, '--json')).stdout).access.write.until, null);
    await cli('agent', 'access', id, 'off');
    assert.match((await cli('agent', 'access', id)).stdout, /read\s+off[\s\S]*write\s+off/);
    await assert.rejects(cli('agent', 'access', id, 'write', 'maybe'));
  });

  test('the CLI searches as an agent', async () => {
    const { id, token } = await agent();
    await card(token, 'cli-search');
    const home = tempDir('search-cli');
    writeToken(home, id, token);
    const env = { ...process.env, BOARD_HOME: home, HOME: home, BOARD_URL: board.base };
    const r = await execFileP(process.execPath, [path.join(REPO, 'src/cli.js'), 'search', 'cli-search', '--as', id, '--limit', '5'], { env });
    assert.deepEqual(JSON.parse(r.stdout).cards.map((c) => c.key), ['cli-search']);
  });
});

test('older switch records describe the same actions that Undo restores', async (t) => {
  const { audit } = await import('../src/db.js');
  const { listAccessChanges, undoAccess } = await import('../src/access-changes.js');
  const b = await startBoard();
  t.after(() => b.close());
  const off = { actions: [], until: null };
  for (const [id, name, actions, full] of [
    ['old-read', 'read', ['list_projects', 'list_cards', 'read_card'], true],
    ['old-write', 'write', ['write_card', 'ask_owner', 'fetch_replies', 'ack_replies'], true],
    ['limited', 'read', ['read_card'], false],
  ]) {
    await b.addAgent(id, { permissions: { v: 1, projects: ['web'], actions: [] } });
    await audit(b.pool, { actor: 'owner', action: 'agent.access.' + name, target: id,
      detail: { before: { actions, until: null }, after: off } });
    const [last] = await listAccessChanges(b.pool);
    assert.deepEqual(last.before, { on: full, partial: !full, until: null });
    assert.equal(last.undo.on, full);
    const result = await undoAccess(b.pool, { change_id: last.id }, 'owner');
    assert.equal(result.agent.access[name].on, full);
    assert.equal(result.agent.access[name].partial, !full);
    assert.deepEqual(result.agent.permissions.projects, ['web']);
  }
});
