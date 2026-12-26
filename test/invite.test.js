import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { REPO, expireTokens, run, startBoard, tempDir } from './helpers.js';

describe('invitations', () => {
  let board;
  before(async () => {
    board = await startBoard();
    await board.project('general');
    await board.project('other');
  });
  after(() => board.close());

  const invite = async (body = {}) => {
    const r = await board.admin('POST', '/admin/invites', { minutes: 5, ...body });
    assert.equal(r.status, 201);
    assert.match(r.data.code, /^wbi_[A-Za-z0-9_-]{43}$/);
    return r.data.code;
  };
  const join = (body) => fetch(`${board.base}/api/v1/join`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, data: await r.json() }));

  test('an invitation registers exactly one agent with its permissions', async () => {
    const code = await invite({ permissions: { v: 1, projects: ['general'], actions: '*' } });
    const bad = await join({ code, id: 'Bad Id', kind: 'codex', channel: 'pull' });
    assert.equal(bad.status, 400);
    const ok = await join({ code, id: 'joiner-one', kind: 'codex', channel: 'pull' });
    assert.equal(ok.status, 201, 'a refused join does not spend the invitation');
    assert.match(ok.data.token, /^wba_[A-Za-z0-9_-]{43}$/);
    const again = await join({ code, id: 'joiner-two', kind: 'codex', channel: 'pull' });
    assert.equal(again.status, 403);
    assert.equal(again.data.error, 'invite_invalid');
    const projects = await board.act(ok.data.token, 'list_projects');
    assert.deepEqual(projects.data.projects.map((p) => p.name), ['general']);
    const audit = await board.admin('GET', '/admin/audit');
    const add = audit.data.entries.find((e) => e.action === 'agent.add' && e.target === 'joiner-one');
    assert.equal(add.detail.via, 'invite');
    assert.ok(audit.data.entries.some((e) => e.action === 'invite.create'));
  });

  test('an expired invitation is refused', async () => {
    const code = await invite();
    await expireTokens(board.pool, 'invite');
    const r = await join({ code, id: 'joiner-late', kind: 'codex', channel: 'pull' });
    assert.equal(r.status, 403);
  });

  test('a joined agent cannot store a manifest for someone else', async () => {
    const code = await invite();
    const { data } = await join({ code, id: 'joiner-three', kind: 'codex', channel: 'pull' });
    const res = await fetch(`${board.base}/api/v1/me/manifest`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${data.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ manifest: { agent_id: 'someone-else', entries: [] } }),
    });
    assert.equal(res.status, 400);
  });

  test('restricted installs verify their own identity without requiring extra actions', async () => {
    const home = tempDir('limited-install');
    const env = { HOME: home, PATH: process.env.PATH, BOARD_URL: board.base, BOARD_ADMIN_KEY: board.adminKey };
    const cli = (...args) => run(process.execPath, [path.join(REPO, 'src/cli.js'), ...args], { cwd: home, env });
    for (const [id, actions] of [['writer', 'write_card'], ['lister', 'list_projects,list_cards'], ['reader', 'list_projects,read_card']]) {
      const added = await cli('agent', 'add', id, '--preset', 'generic', '--actions', actions);
      assert.equal(added.code, 0, added.all);
      const stored = (await board.admin('GET', '/admin/agents/' + id)).data.agent;
      assert.equal(stored.manifest.agent_id, id);
      assert.equal(stored.permissions.actions.includes('read_card'), actions.includes('read_card'));
      assert.equal(stored.permissions.actions.includes('list_projects'), actions.includes('list_projects'));
    }
    const code = await invite({ permissions: { v: 1, projects: [], actions: ['write_card'] } });
    const joined = await cli('join', '--url', board.base, '--code', code, '--id', 'limited', '--preset', 'generic');
    assert.equal(joined.code, 0, joined.all);
    assert.equal((await board.admin('GET', '/admin/agents/limited')).data.agent.manifest.agent_id, 'limited');
  });

  test('board join and board leave on a machine without the admin key', async () => {
    const code = await invite();
    const home = tempDir('joiner-home');
    const env = { PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`, HOME: home };
    const cli = (args, extra = {}) => run(path.join(REPO, 'bin', 'board'), args, { cwd: home, env: { ...env, ...extra } });
    const joined = await cli(['join', '--url', board.base, '--code', code, '--id', 'joiner-cli', '--kind', 'other', '--entry', 'AGENTS.md']);
    assert.equal(joined.code, 0, joined.all);
    const token = fs.readFileSync(path.join(home, '.config', 'openboard', 'agents', 'wb-agent.joiner-cli.token'), 'utf8').trim();
    assert.equal(joined.all.includes(token), false);
    const stored = await board.admin('GET', '/admin/agents/joiner-cli');
    assert.equal(stored.data.agent.manifest.agent_id, 'joiner-cli');
    assert.equal(JSON.stringify(stored.data.agent.manifest).includes(token), false);

    const projects = await cli(['--as', 'joiner-cli', 'projects']);
    assert.equal(projects.code, 0, projects.all);

    const left = await cli(['leave', '--as', 'joiner-cli']);
    assert.equal(left.code, 0, left.all);
    assert.match(left.out, /already refuses this token/);
    assert.equal((await board.act(token, 'list_projects')).status, 401);
    assert.equal(fs.existsSync(path.join(home, 'AGENTS.md')), false, 'the entry file it created is gone');
    assert.deepEqual(fs.readdirSync(path.join(home, '.config', 'openboard', 'agents')), []);
  });
});

test('long ids need a separate short display name', async () => {
  const { checkAgentFields } = await import('../src/agents.js');
  const fields = { kind: 'other', channel: 'pull' };
  for (const size of [40, 41, 48]) {
    const id = 'a'.repeat(size);
    if (size > 40) assert.throws(() => checkAgentFields({ ...fields, id }), { code: 'invalid_label' });
    else assert.equal(checkAgentFields({ ...fields, id }).label, id);
    assert.equal(checkAgentFields({ ...fields, id, label: 'Short' }).id, id);
  }
  for (const id of ['b'.repeat(49), 'owner', 'admin', 'system', 'agents', 'board', 'end-']) {
    assert.throws(() => checkAgentFields({ ...fields, id, label: 'Short' }), { code: 'invalid_id' });
  }
});
