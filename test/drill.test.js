import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import { REPO, freePort, run, startBoard, tempDir } from './helpers.js';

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
  const board_ = (args, extra = {}) => run(path.join(checkout, 'bin', 'board'), args, { cwd: proj, env: { ...env, ...extra } });
  const json = (r) => JSON.parse(r.out);
  const boardHome = () => path.join(home, '.config', 'openboard');

  let setup;
  before(async () => {
    checkout = tempDir('checkout');
    for (const item of ['bin', 'src', 'public', 'schema.sql', 'package.json', 'docker-compose.yml', 'Dockerfile']) {
      fs.cpSync(path.join(REPO, item), path.join(checkout, item), { recursive: true });
    }
    fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(checkout, 'node_modules'));
    home = tempDir('home');
    proj = path.join(home, 'sample-project');
    fs.mkdirSync(proj);
    fs.writeFileSync(path.join(proj, 'AGENTS.md'), ORIGINAL_AGENTS_MD);
    dockerLog = path.join(home, '..', `${path.basename(home)}-docker.log`);
    const port = await freePort();
    env = {
      PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
      HOME: home,
      BOARD_DOCKER: path.join(REPO, 'test', 'fake-docker.js'),
      FAKE_DOCKER_LOG: dockerLog,
      FAKE_DOCKER_APP_URL: `http://127.0.0.1:${port}`,
      BOARD_SCAN_DIRS: home,
    };
    // `board setup` writes .env; the board under test then runs with the admin key it chose.
    setup = await board_(['setup', '--port', String(port)]);
    const dotenv = Object.fromEntries(fs.readFileSync(path.join(checkout, '.env'), 'utf8').split('\n')
      .filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
    board = await startBoard({ BOARD_ADMIN_KEY: dotenv.BOARD_ADMIN_KEY, BOARD_PORT: String(port), BOARD_PUBLIC_URL: dotenv.BOARD_PUBLIC_URL });
  });
  after(() => board.close());

  let tokenA;

  test('1. install from zero to the first card', async () => {
    assert.equal(setup.code, 0, setup.all);
    assert.match(setup.out, /Wrote .*\.env \(mode 600\)/);
    assert.equal(fs.statSync(path.join(checkout, '.env')).mode & 0o777, 0o600);
    assert.match(fs.readFileSync(path.join(boardHome(), 'install.env'), 'utf8'), /ENV_CREATED=yes/);
    const again = await board_(['setup']);
    assert.equal(again.code, 0, again.all);
    assert.match(again.out, /Kept the existing/);

    const doctor = await board_(['doctor']);
    assert.equal(doctor.code, 0, doctor.all);
    assert.match(doctor.out, /ok {4}the board is running and healthy/);

    const init = await board_(['init']);
    assert.equal(init.code, 0, init.all);
    const link = init.out.split('\n').find((l) => l.includes('/login#t='));
    assert.ok(link, init.out);
    const login = await fetch(`${board.base}/owner/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: new URL(link).hash.slice(3) }),
    });
    assert.equal(login.status, 200);
    assert.match((await login.json()).session, /^wbs_/);

    const add = await board_(['agent', 'add', 'agent-a', '--kind', 'claude-code', '--entry', 'AGENTS.md']);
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
    assert.match(agentsMd, /a new line that starts with the time, `HH:MM` or `MM-DD HH:MM`/);
    assert.equal(agentsMd.includes(tokenA), false);

    const write = await board_(['--as', 'agent-a', 'card', 'write', 'general', 'first-card', '--base', 'new', '--title', 'First card', '--state', 'doing']);
    assert.equal(write.code, 0, write.all);
    assert.equal(json(write).status, 'adopted');
    const read = await board_(['--as', 'agent-a', 'card', 'read', 'general', 'first-card']);
    assert.equal(read.code, 0, read.all);
    assert.equal(json(read).card.title, 'First card');
    assert.equal(json(read).card.version, 1);

    const stale = await board_(['--as', 'agent-a', 'card', 'write', 'general', 'first-card', '--base', 'new', '--title', 'dup']);
    assert.equal(stale.code, 1);
    assert.equal(json(stale).why, 'stale-base');
  });

  test('2. add a second agent, then remove the first', async () => {
    const addB = await board_(['agent', 'add', 'agent-b', '--kind', 'codex']);
    assert.equal(addB.code, 0, addB.all);
    assert.ok(fs.existsSync(path.join(boardHome(), 'agents', 'wb-agent.agent-b.md')));

    const ask = await board_(['--as', 'agent-a', 'ask', 'general', 'Should I continue?', '--card', 'first-card']);
    assert.equal(ask.code, 0, ask.all);
    const owner = await board.owner();
    const { id } = json(ask).question;
    const { question_version } = (await owner('GET', '/owner/state')).data.questions.find((q) => String(q.id) === String(id));
    const asked = await owner('POST', '/owner/reply', { question_id: id, question_version, text: 'Yes, go on.' });
    assert.equal(asked.status, 200);

    const list = await board_(['agent', 'list', '--json']);
    assert.deepEqual(Object.keys(json(list)[0]).sort(), ['channel', 'id', 'kind', 'label', 'last_seen_at', 'revoked_at']);

    const remove = await board_(['agent', 'remove', 'agent-a']);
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
    const reply = await board.pool.query("select receipt, withdrawn_at from messages where kind = 'reply'");
    assert.equal(reply.rows[0].receipt, 'checking');
    assert.ok(reply.rows[0].withdrawn_at);
    const history = await board.pool.query("select actor from audit where action = 'card.write' and target = 'first-card'");
    assert.equal(history.rows[0].actor, 'agent:agent-a', 'its history stays attributed');
    const agent = await board.admin('GET', '/admin/agents/agent-a');
    assert.ok(agent.data.agent.revoked_at);
  });

  test('3. the remaining agent still writes cards and receives owner replies', async () => {
    const write = await board_(['--as', 'agent-b', 'card', 'write', 'general', 'second-card', '--base', 'new', '--title', 'Second card']);
    assert.equal(write.code, 0, write.all);
    const read = json(await board_(['--as', 'agent-b', 'card', 'read', 'general', 'first-card']));
    const takeOver = await board_(['--as', 'agent-b', 'card', 'write', 'general', 'first-card', '--base', read.card.write_base, '--state', 'done']);
    assert.equal(takeOver.code, 0, takeOver.all);

    const ask = await board_(['--as', 'agent-b', 'ask', 'general', 'Merge now?', '--option', 'yes', '--option', 'later']);
    assert.equal(ask.code, 0, ask.all);
    const open = await board_(['questions']);
    assert.equal(open.code, 0, open.all);
    assert.match(open.out, new RegExp(`#${json(ask).question.id} from agent-b`));
    const answer = await board_(['reply', String(json(ask).question.id), '--option', 'later']);
    assert.equal(answer.code, 0, answer.all);
    const replies = await board_(['--as', 'agent-b', 'replies']);
    assert.equal(replies.code, 0, replies.all);
    const got = json(replies).replies;
    assert.equal(got.length, 1);
    assert.equal(got[0].text, 'later');
    const ack = await board_(['--as', 'agent-b', 'ack', String(got[0].reply_id)]);
    assert.equal(ack.code, 0, ack.all);
    assert.equal(json(ack).receipts[0].status, 'delivered');
    assert.equal(json(await board_(['--as', 'agent-b', 'replies'])).replies.length, 0);

    const viaDocker = await board_(['--as', 'agent-b', 'projects'], { BOARD_USE_DOCKER: '1' });
    assert.equal(viaDocker.code, 0, viaDocker.all);
    assert.deepEqual(json(viaDocker).projects.map((p) => p.name), ['general']);
  });

  test('3b. another agent joins by invitation through the container CLI, then leaves', async () => {
    const docker = { BOARD_USE_DOCKER: '1' };
    const inv = await board_(['invite'], docker);
    assert.equal(inv.code, 0, inv.all);
    const joinLine = inv.out.split('\n').find((l) => l.includes('board join'));
    const code = /--code (wbi_[A-Za-z0-9_-]{43})/.exec(joinLine)[1];
    const url = /--url (\S+)/.exec(joinLine)[1];
    assert.equal(url, board.base, 'the printed address is the one the owner uses');
    const joined = await board_(['join', '--url', url, '--code', code, '--id', 'agent-c', '--kind', 'other'], docker);
    assert.equal(joined.code, 0, joined.all);
    const projects = await board_(['--as', 'agent-c', 'projects'], docker);
    assert.equal(projects.code, 0, projects.all);
    const left = await board_(['leave', '--as', 'agent-c'], docker);
    assert.equal(left.code, 0, left.all);
    assert.deepEqual(grepTree(home, 'agent-c'), []);
  });

  test('4a. doctor --deep finds a token pasted into a client config', async () => {
    const config = path.join(home, '.claude.json');
    const token = fs.readFileSync(path.join(boardHome(), 'agents', 'wb-agent.agent-b.token'), 'utf8').trim();
    fs.writeFileSync(config, JSON.stringify({ mcpServers: { board: { headers: { Authorization: `Bearer ${token}` } } } }));
    try {
      const deep = await board_(['doctor', 'agent-b', '--deep']);
      assert.equal(deep.code, 1, deep.all);
      assert.match(deep.out, /\.claude\.json \(holds this agent's token\)/);
      assert.equal(deep.all.includes(token), false, 'doctor never prints the token');
    } finally {
      fs.unlinkSync(config);
    }
  });

  test('4. doctor <removed> gives zero hits; nothing on the machine names it', async () => {
    const doctor = await board_(['doctor', 'agent-a']);
    assert.equal(doctor.code, 0, doctor.all);
    assert.deepEqual(grepTree(home, 'agent-a'), []);
    assert.equal(fs.readFileSync(path.join(proj, 'AGENTS.md'), 'utf8'), ORIGINAL_AGENTS_MD, 'the entry file is back to the byte');
    const live = await board_(['doctor', 'agent-b']);
    assert.equal(live.code, 1, 'an installed agent is a hit');
  });

  test('5. uninstall leaves zero residue', async () => {
    const un = await board_(['uninstall']);
    assert.equal(un.code, 0, un.all);
    assert.match(un.out, /Residue: 0/);
    assert.equal(fs.existsSync(boardHome()), false);
    assert.equal(fs.existsSync(path.join(checkout, '.env')), false);
    assert.deepEqual(grepTree(home, 'agent-b'), []);
    assert.deepEqual(grepTree(home, 'wb-agent'), []);
    const calls = fs.readFileSync(dockerLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.ok(calls.some((c) => c.includes('down') && c.includes('--volumes')), 'compose down --volumes ran');
    assert.ok(calls.some((c) => c[0] === 'image' && c[1] === 'rm' && c[2] === 'openboard-app:local'));
    assert.ok(calls.some((c) => c[0] === 'image' && c[1] === 'rm' && c[2] === 'postgres:17-alpine'));
    const check = await board_(['uninstall', '--check']);
    assert.equal(check.code, 0, check.all);
  });
});

describe('uninstall keeps what was there before setup', () => {
  test('a .env written by hand survives uninstall and is not counted as residue', () => {
    const checkout = tempDir('checkout-own-env');
    for (const item of ['bin', 'src', 'public', 'docker-compose.yml', 'Dockerfile', 'package.json']) {
      fs.cpSync(path.join(REPO, item), path.join(checkout, item), { recursive: true });
    }
    const home = tempDir('home-own-env');
    const handEnv = 'POSTGRES_PASSWORD=handpw\nBOARD_ADMIN_KEY=wbm_handkey\nBOARD_PORT=18123\nBOARD_PUBLIC_URL=http://127.0.0.1:18123\nBOARD_TZ=UTC\nBOARD_DB_VOLUME=openboard_db-data\n';
    fs.writeFileSync(path.join(checkout, '.env'), handEnv, { mode: 0o600 });
    const env = {
      PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
      HOME: home,
      BOARD_DOCKER: path.join(REPO, 'test', 'fake-docker.js'),
      FAKE_DOCKER_IMAGES: 'postgres:17-alpine',
      BOARD_SCAN_DIRS: home,
    };
    const run = (args) => spawnSync(path.join(checkout, 'bin', 'board'), args, { cwd: checkout, env, encoding: 'utf8' });
    const setup = run(['setup']);
    assert.equal(setup.status, 0, setup.stderr);
    assert.match(fs.readFileSync(path.join(home, '.config', 'openboard', 'install.env'), 'utf8'), /PREEXISTING_IMAGES=postgres:17-alpine\nENV_CREATED=no/);
    const un = run(['uninstall']);
    assert.equal(un.status, 0, un.stdout + un.stderr);
    assert.match(un.stdout, /keeping .*\.env: it was there before setup/);
    assert.match(un.stdout, /keeping postgres:17-alpine: it was here before the install/);
    assert.match(un.stdout, /Residue: 0/);
    assert.equal(fs.readFileSync(path.join(checkout, '.env'), 'utf8'), handEnv);
  });

  test('P1-1 & P1-2: missing install.env keeps .env intact, and legacy workboard-core artifacts block setup, doctor, and uninstall --force', () => {
    const mkEnv = (extra = {}) => {
      const checkout = tempDir('checkout-legacy');
      for (const item of ['bin', 'src', 'public', 'docker-compose.yml', 'Dockerfile', 'package.json']) {
        fs.cpSync(path.join(REPO, item), path.join(checkout, item), { recursive: true });
      }
      const home = tempDir('home-legacy');
      const env = {
        PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
        HOME: home,
        BOARD_DOCKER: path.join(REPO, 'test', 'fake-docker.js'),
        BOARD_SCAN_DIRS: home,
        ...extra,
      };
      const run = (args, over = {}) => spawnSync(path.join(checkout, 'bin', 'board'), args, { cwd: checkout, env: { ...env, ...over }, encoding: 'utf8' });
      return { checkout, home, run };
    };

    // 1. Missing install.env (env_created=unknown) must NEVER delete an existing .env even with --force
    const noRecord = mkEnv();
    const unknownEnv = 'POSTGRES_PASSWORD=keepme\nBOARD_ADMIN_KEY=wbm_keepme\nBOARD_PORT=18124\nBOARD_PUBLIC_URL=http://127.0.0.1:18124\nBOARD_TZ=UTC\nBOARD_DB_VOLUME=openboard_db-data\n';
    fs.writeFileSync(path.join(noRecord.checkout, '.env'), unknownEnv, { mode: 0o600 });
    const unUnknown = noRecord.run(['uninstall', '--force']);
    assert.equal(fs.readFileSync(path.join(noRecord.checkout, '.env'), 'utf8'), unknownEnv);
    assert.match(unUnknown.stdout, /no matching install record showing setup created it/);

    // 1b. Docker query failure OR missing Docker CLI must fail closed on setup, doctor, and uninstall --force
    for (const badDockerEnv of [{ FAKE_DOCKER_FAIL_QUERIES: '1' }, { BOARD_DOCKER: 'nonexistent-docker-bin-for-test' }]) {
      const dockerDown = mkEnv(badDockerEnv);
      assert.equal(dockerDown.run(['setup']).status, 2);
      assert.equal(fs.existsSync(path.join(dockerDown.checkout, '.env')), false, 'setup must not write .env when Docker cannot be verified');
      assert.equal(dockerDown.run(['doctor']).status, 1);
      fs.writeFileSync(path.join(dockerDown.checkout, '.env'), 'BOARD_PORT=18129\n', { mode: 0o600 });
      assert.equal(dockerDown.run(['uninstall', '--force']).status, 2);
      assert.equal(fs.readFileSync(path.join(dockerDown.checkout, '.env'), 'utf8'), 'BOARD_PORT=18129\n');
    }

    // 1c. Shared BOARD_HOME between checkout A and checkout B: B must never use A's install.env to delete B's .env
    const checkoutA = mkEnv();
    assert.equal(checkoutA.run(['setup']).status, 0);
    const checkoutB = tempDir('checkout-b');
    for (const item of ['bin', 'src', 'public', 'docker-compose.yml', 'Dockerfile', 'package.json']) {
      fs.cpSync(path.join(REPO, item), path.join(checkoutB, item), { recursive: true });
    }
    fs.writeFileSync(path.join(checkoutB, '.env'), 'BOARD_PORT=18130\nHAND_WRITTEN=1\n', { mode: 0o600 });
    const runB = (args) => spawnSync(path.join(checkoutB, 'bin', 'board'), args, {
      cwd: checkoutB,
      env: {
        PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
        HOME: checkoutA.home,
        BOARD_DOCKER: path.join(REPO, 'test', 'fake-docker.js'),
        BOARD_SCAN_DIRS: checkoutA.home,
      },
      encoding: 'utf8',
    });
    assert.equal(runB(['setup']).status, 2);
    assert.equal(runB(['uninstall', '--force']).status, 2);
    assert.equal(fs.readFileSync(path.join(checkoutB, '.env'), 'utf8'), 'BOARD_PORT=18130\nHAND_WRITTEN=1\n');
    assert.equal(fs.existsSync(path.join(checkoutA.home, '.config', 'openboard', 'install.env')), true);

    // 1d. Legacy install.env without ENV_ROOT (even if ENV_CREATED=yes) must NOT delete .env
    const noRootRec = mkEnv();
    const recDir = path.join(noRootRec.home, '.config', 'openboard');
    fs.mkdirSync(recDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(recDir, 'install.env'), 'PREEXISTING_IMAGES=\nENV_CREATED=yes\n', { mode: 0o600 });
    const legacyNoRootEnv = 'POSTGRES_PASSWORD=keepme\nBOARD_ADMIN_KEY=wbm_keepme\nBOARD_PORT=18131\nBOARD_PUBLIC_URL=http://127.0.0.1:18131\nBOARD_TZ=UTC\nBOARD_DB_VOLUME=openboard_db-data\n';
    fs.writeFileSync(path.join(noRootRec.checkout, '.env'), legacyNoRootEnv, { mode: 0o600 });
    noRootRec.run(['uninstall', '--force']);
    assert.equal(fs.readFileSync(path.join(noRootRec.checkout, '.env'), 'utf8'), legacyNoRootEnv);

    // 2. Pre-rename ~/.config/workboard-core config dir blocks setup, doctor, and uninstall --force without touching .env or legacy files
    const legacyDir = mkEnv();
    const oldHome = path.join(legacyDir.home, '.config', 'workboard-core');
    fs.mkdirSync(path.join(oldHome, 'agents'), { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(oldHome, 'install.env'), 'ENV_CREATED=no\n', { mode: 0o600 });
    fs.writeFileSync(path.join(legacyDir.checkout, '.env'), 'BOARD_PORT=18125\n', { mode: 0o600 });
    const blockedSetup = legacyDir.run(['setup']);
    assert.equal(blockedSetup.status, 2);
    const detection = JSON.parse(legacyDir.run(['detect', '--json']).stdout);
    assert.deepEqual([detection.legacy_install, detection.recommended_mode, /do not uninstall.*README/i.test(blockedSetup.stderr)],
      [true, 'none', true]);
    assert.equal(legacyDir.run(['doctor']).status, 1);
    const blockedUn = legacyDir.run(['uninstall', '--force']);
    assert.equal(blockedUn.status, 2, blockedUn.stdout + blockedUn.stderr);
    assert.equal(fs.readFileSync(path.join(legacyDir.checkout, '.env'), 'utf8'), 'BOARD_PORT=18125\n');
    assert.equal(fs.existsSync(path.join(oldHome, 'install.env')), true);

    // 3. Pre-rename Docker volume workboard-core_db-data and legacy relay plist block setup, doctor, and uninstall --force
    const legacyVol = mkEnv({ FAKE_DOCKER_LEGACY_VOLUMES: 'workboard-core_db-data' });
    fs.writeFileSync(path.join(legacyVol.checkout, '.env'), 'BOARD_PORT=18126\n', { mode: 0o600 });
    assert.equal(legacyVol.run(['setup']).status, 2);
    assert.equal(legacyVol.run(['doctor']).status, 1);
    assert.equal(legacyVol.run(['uninstall', '--force']).status, 2);
    assert.equal(fs.readFileSync(path.join(legacyVol.checkout, '.env'), 'utf8'), 'BOARD_PORT=18126\n');

    const svcDir = tempDir('legacy-svc');
    fs.writeFileSync(path.join(svcDir, 'io.workboard-core.relay.plist'), '<plist/>\n', { mode: 0o600 });
    const legacySvc = mkEnv({ BOARD_SERVICE_DIR: svcDir });
    fs.writeFileSync(path.join(legacySvc.checkout, '.env'), 'BOARD_PORT=18128\n', { mode: 0o600 });
    assert.equal(legacySvc.run(['setup']).status, 2);
    assert.equal(legacySvc.run(['doctor']).status, 1);
    assert.equal(legacySvc.run(['uninstall', '--force']).status, 2);
    assert.equal(fs.readFileSync(path.join(legacySvc.checkout, '.env'), 'utf8'), 'BOARD_PORT=18128\n');

    // 4. Fresh setup writes BOARD_DB_VOLUME=openboard_db-data into .env, and hand-written .env missing BOARD_DB_VOLUME fails doctor
    const fresh = mkEnv();
    assert.equal(fresh.run(['setup']).status, 0);
    assert.match(fs.readFileSync(path.join(fresh.checkout, '.env'), 'utf8'), /^BOARD_DB_VOLUME=openboard_db-data$/m);
    assert.equal(fresh.run(['doctor']).status, 0);
    fs.writeFileSync(path.join(fresh.checkout, '.env'), 'BOARD_PORT=18127\n', { mode: 0o600 });
    const badDoc = fresh.run(['doctor']);
    assert.equal(badDoc.status, 1);
    assert.match(badDoc.stdout, /missing BOARD_DB_VOLUME/);
  });
});
