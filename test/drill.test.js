import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { REPO, startBoard, tempDir } from './helpers.js';

// The gate drill, through bin/board exactly as an agent runs it, in a fresh copy of the repository.
const ORIGINAL_AGENTS_MD = '# Sample project\n\nKeep tests green.\n';

function grepTree(dir, needle) {
  const hits = [];
  const walk = (p) => {
    const st = fs.lstatSync(p);
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      if (path.basename(p).includes(needle)) hits.push(p);
      for (const n of fs.readdirSync(p)) walk(path.join(p, n));
    } else if (st.isFile()) {
      if (path.basename(p).includes(needle) || fs.readFileSync(p, 'utf8').includes(needle)) hits.push(p);
    }
  };
  walk(dir);
  return hits;
}

describe('gate drill through bin/board', () => {
  let board;
  let checkout;
  let home;
  let proj;
  let dockerLog;
  let env;
  const board_ = (args, extra = {}) => {
    const r = spawnSync(path.join(checkout, 'bin', 'board'), args, { cwd: proj, env: { ...env, ...extra }, encoding: 'utf8' });
    return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
  };
  const json = (r) => JSON.parse(r.out);
  const boardHome = () => path.join(home, '.config', 'workboard-core');

  before(async () => {
    board = await startBoard();
    checkout = tempDir('checkout');
    for (const item of ['bin', 'src', 'public', 'schema.sql', 'package.json', 'docker-compose.yml', 'Dockerfile']) {
      fs.cpSync(path.join(REPO, item), path.join(checkout, item), { recursive: true });
    }
    fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(checkout, 'node_modules'));
    fs.writeFileSync(path.join(checkout, '.env'), [
      'POSTGRES_PASSWORD=unused-in-this-test',
      `BOARD_ADMIN_KEY=${board.adminKey}`,
      `BOARD_PORT=${new URL(board.base).port}`,
      `BOARD_PUBLIC_URL=${board.base}`,
      'BOARD_TZ=UTC',
      '',
    ].join('\n'), { mode: 0o600 });
    home = tempDir('home');
    proj = path.join(home, 'sample-project');
    fs.mkdirSync(proj);
    fs.writeFileSync(path.join(proj, 'AGENTS.md'), ORIGINAL_AGENTS_MD);
    dockerLog = path.join(home, '..', `${path.basename(home)}-docker.log`);
    env = {
      PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
      HOME: home,
      BOARD_DOCKER: path.join(REPO, 'test', 'fake-docker.js'),
      FAKE_DOCKER_LOG: dockerLog,
      FAKE_DOCKER_APP_URL: board.base,
      BOARD_SCAN_DIRS: home,
    };
  });
  after(() => board.close());

  let tokenA;

  test('1. install from zero to the first card', async () => {
    const setup = board_(['setup']);
    assert.equal(setup.code, 0, setup.all);
    assert.match(setup.out, /Kept the existing/);
    assert.ok(fs.existsSync(path.join(boardHome(), 'install.env')));

    const doctor = board_(['doctor']);
    assert.equal(doctor.code, 0, doctor.all);
    assert.match(doctor.out, /ok {4}the board is running and healthy/);

    const init = board_(['init']);
    assert.equal(init.code, 0, init.all);
    const link = init.out.split('\n').find((l) => l.includes('/login#t='));
    assert.ok(link, init.out);
    const login = await fetch(`${board.base}/owner/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: new URL(link).hash.slice(3) }),
    });
    assert.equal(login.status, 200);

    const add = board_(['agent', 'add', 'agent-a', '--kind', 'claude-code', '--entry', 'AGENTS.md']);
    assert.equal(add.code, 0, add.all);
    const tokenFile = path.join(boardHome(), 'agents', 'wb-agent.agent-a.token');
    assert.equal(fs.statSync(tokenFile).mode & 0o777, 0o600);
    tokenA = fs.readFileSync(tokenFile, 'utf8').trim();
    assert.match(tokenA, /^wba_[A-Za-z0-9_-]{43}$/);
    assert.equal(add.all.includes(tokenA), false, 'the token is never printed');
    assert.ok(add.out.includes(tokenA.slice(0, 8)), 'only a short fingerprint is printed');
    const agentsMd = fs.readFileSync(path.join(proj, 'AGENTS.md'), 'utf8');
    assert.ok(agentsMd.startsWith(ORIGINAL_AGENTS_MD));
    assert.match(agentsMd, /<!-- wb-agent:agent-a begin -->/);
    assert.equal(agentsMd.includes(tokenA), false);

    const write = board_(['--as', 'agent-a', 'card', 'write', 'general', 'first-card', '--base', 'new', '--title', 'First card', '--state', 'doing']);
    assert.equal(write.code, 0, write.all);
    assert.equal(json(write).status, 'adopted');
    const read = board_(['--as', 'agent-a', 'card', 'read', 'general', 'first-card']);
    assert.equal(read.code, 0, read.all);
    assert.equal(json(read).card.title, 'First card');
    assert.equal(json(read).card.version, 1);

    const stale = board_(['--as', 'agent-a', 'card', 'write', 'general', 'first-card', '--base', 'new', '--title', 'dup']);
    assert.equal(stale.code, 1);
    assert.equal(json(stale).why, 'stale-base');
  });

  test('2. add a second agent, then remove the first', async () => {
    const addB = board_(['agent', 'add', 'agent-b', '--kind', 'codex']);
    assert.equal(addB.code, 0, addB.all);
    assert.ok(fs.existsSync(path.join(boardHome(), 'agents', 'wb-agent.agent-b.md')));

    const ask = board_(['--as', 'agent-a', 'ask', 'general', 'Should I continue?', '--card', 'first-card']);
    assert.equal(ask.code, 0, ask.all);
    const owner = await board.owner();
    const asked = await owner('POST', '/owner/reply', { question_id: json(ask).question.id, text: 'Yes, go on.' });
    assert.equal(asked.status, 200);

    const list = board_(['agent', 'list', '--json']);
    assert.deepEqual(Object.keys(json(list)[0]).sort(), ['channel', 'id', 'kind', 'label', 'last_seen_at', 'revoked_at']);

    const remove = board_(['agent', 'remove', 'agent-a']);
    assert.equal(remove.code, 0, remove.all);
    assert.match(remove.out, /1\. Token revoked/);
    assert.match(remove.out, /Checked: the token now gets 401/);
    assert.match(remove.out, /3\. Unread owner replies kept for the owner to check: 1/);
    assert.match(remove.out, /4\. Unfinished cards handed back to the project owner: 1/);
    assert.match(remove.out, /doctor agent-a: 0 hits/);

    const dead = await board.act(tokenA, 'list_projects');
    assert.equal(dead.status, 401);
    assert.deepEqual(dead.data, { error: 'bad_token' });

    const card = await board.pool.query("select holder, version, state from cards where key = 'first-card'");
    assert.deepEqual(card.rows[0], { holder: null, version: 2, state: 'doing' });
    const reply = await board.pool.query("select receipt, withdrawn_at is not null as withdrawn from messages where kind = 'reply'");
    assert.deepEqual(reply.rows[0], { receipt: 'checking', withdrawn: true });
    const history = await board.pool.query("select actor from audit where action = 'card.write' and target = 'first-card'");
    assert.equal(history.rows[0].actor, 'agent:agent-a', 'its history stays attributed');
    const agent = await board.admin('GET', '/admin/agents/agent-a');
    assert.ok(agent.data.agent.revoked_at);
  });

  test('3. the remaining agent still writes cards and receives owner replies', async () => {
    const write = board_(['--as', 'agent-b', 'card', 'write', 'general', 'second-card', '--base', 'new', '--title', 'Second card']);
    assert.equal(write.code, 0, write.all);
    const read = json(board_(['--as', 'agent-b', 'card', 'read', 'general', 'first-card']));
    const takeOver = board_(['--as', 'agent-b', 'card', 'write', 'general', 'first-card', '--base', read.card.write_base, '--state', 'done']);
    assert.equal(takeOver.code, 0, takeOver.all);

    const ask = board_(['--as', 'agent-b', 'ask', 'general', 'Merge now?', '--option', 'yes', '--option', 'later']);
    assert.equal(ask.code, 0, ask.all);
    const open = board_(['questions']);
    assert.equal(open.code, 0, open.all);
    assert.match(open.out, new RegExp(`#${json(ask).question.id} from agent-b`));
    const answer = board_(['reply', String(json(ask).question.id), '--option', 'later']);
    assert.equal(answer.code, 0, answer.all);
    const replies = board_(['--as', 'agent-b', 'replies']);
    assert.equal(replies.code, 0, replies.all);
    const got = json(replies).replies;
    assert.equal(got.length, 1);
    assert.equal(got[0].text, 'later');
    const ack = board_(['--as', 'agent-b', 'ack', String(got[0].reply_id)]);
    assert.equal(ack.code, 0, ack.all);
    assert.equal(json(ack).receipts[0].status, 'delivered');
    assert.equal(json(board_(['--as', 'agent-b', 'replies'])).replies.length, 0);

    const viaDocker = board_(['--as', 'agent-b', 'projects'], { BOARD_USE_DOCKER: '1' });
    assert.equal(viaDocker.code, 0, viaDocker.all);
    assert.deepEqual(json(viaDocker).projects.map((p) => p.name), ['general']);
  });

  test('4. doctor <removed> gives zero hits; nothing on the machine names it', () => {
    const doctor = board_(['doctor', 'agent-a']);
    assert.equal(doctor.code, 0, doctor.all);
    assert.deepEqual(grepTree(home, 'agent-a'), []);
    assert.equal(fs.readFileSync(path.join(proj, 'AGENTS.md'), 'utf8'), ORIGINAL_AGENTS_MD, 'the entry file is back to the byte');
    const live = board_(['doctor', 'agent-b']);
    assert.equal(live.code, 1, 'an installed agent is a hit');
  });

  test('5. uninstall leaves zero residue', () => {
    const un = board_(['uninstall']);
    assert.equal(un.code, 0, un.all);
    assert.match(un.out, /Residue: 0/);
    assert.equal(fs.existsSync(boardHome()), false);
    assert.equal(fs.existsSync(path.join(checkout, '.env')), false);
    assert.deepEqual(grepTree(home, 'agent-b'), []);
    assert.deepEqual(grepTree(home, 'wb-agent'), []);
    const calls = fs.readFileSync(dockerLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(calls.some((c) => c.includes('down') && c.includes('--volumes')), 'compose down --volumes ran');
    assert.ok(calls.some((c) => c[0] === 'image' && c[1] === 'rm' && c[2] === 'workboard-core-app:local'));
    assert.ok(calls.some((c) => c[0] === 'image' && c[1] === 'rm' && c[2] === 'postgres:17-alpine'));
    const check = board_(['uninstall', '--check']);
    assert.equal(check.code, 0, check.all);
  });
});
