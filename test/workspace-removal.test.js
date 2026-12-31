// A private `--workspace` installation must survive every removal mistake. All paths a command can reach are
// temporary directories here; docker, launchctl and systemctl are stand-ins that only record their calls.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { REPO, freePort, run, tempDir } from './helpers.js';

const BOARD = path.join(REPO, 'bin', 'board');

function fixture(t, workspaceName = 'workspace') {
  const dir = fs.realpathSync(tempDir('removal'));
  const at = (...parts) => path.join(dir, ...parts);
  const ws = at(workspaceName);
  for (const d of [workspaceName, 'stubs', 'user/.Trash', 'xdg', 'services']) fs.mkdirSync(at(d), { recursive: true, mode: 0o700 });
  const log = at('host-calls');
  for (const name of ['launchctl', 'systemctl']) {
    fs.writeFileSync(at('stubs', name), `#!/bin/sh\necho "${name} $*" >> "$FAKE_DOCKER_LOG"\n`, { mode: 0o700 });
  }
  const env = {
    PATH: [at('stubs'), path.dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
    HOME: at('user'),
    BOARD_HOME: at('user', '.config', 'openboard'),
    BOARD_SERVICE_DIR: at('services'),
    XDG_DATA_HOME: at('xdg'),
    BOARD_DOCKER: path.join(REPO, 'test', 'fake-docker.js'),
    FAKE_DOCKER_LOG: log,
    BOARD_DETECT_APPS_DIR: at('no-apps'),
  };
  const cli = (...args) => run(BOARD, args, { cwd: dir, env });
  const inWs = (...args) => cli('--workspace', ws, ...args);
  const ok = async (result) => {
    const r = await result;
    assert.equal(r.code, 0, r.all);
    return r;
  };
  const install = async () => ok(inWs('first-run', '--preset', 'codex', '--port', String(await freePort())));
  const read = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
  // The files a removal would take with it.
  const kept = () => ({
    database: fs.existsSync(path.join(ws, 'data', 'board.db')),
    settings: read(path.join(ws, 'data', 'local.env')),
    token: read(path.join(ws, 'data', 'agents', 'wb-agent.codex.token')),
    manifest: read(path.join(ws, 'data', 'agents', 'wb-agent.codex.manifest.json')),
    entry: read(path.join(ws, 'project', 'AGENTS.md')),
    record: read(path.join(ws, 'first-run.json')),
  });
  const untouchedOutside = () => {
    assert.deepEqual(fs.readdirSync(at('user', '.Trash')), []);
    assert.deepEqual(fs.readdirSync(at('xdg')), []);
    assert.equal(read(log), null, 'no docker, launchctl or systemctl call');
  };
  const healthy = async (result) => JSON.parse((await ok(result)).out).healthy;
  t.after(async () => {
    if (fs.existsSync(path.join(ws, 'data', 'server.pid'))) await inWs('down', '--force');
    if (fs.existsSync(path.join(env.BOARD_HOME, 'server.pid'))) await cli('down', '--force');
  });
  return { dir, at, ws, env, cli, inWs, ok, install, kept, untouchedOutside, healthy };
}

for (const args of [[], ['--local'], ['--force'], ['--docker'], ['--local', '--json', '--force', '--deep']]) {
  test(`uninstall ${args.join(' ') || '(no flags)'} is refused in a private installation before any change`, async (t) => {
    const f = fixture(t);
    await f.install();
    const before = f.kept();
    assert.ok(Object.values(before).every(Boolean), JSON.stringify(before));

    const r = await f.inWs('uninstall', ...args);
    assert.deepEqual(f.kept(), before, r.all);
    f.untouchedOutside();
    assert.equal(r.code, 2, r.all);
    assert.equal(r.out, '');
    assert.match(r.err, /nothing was changed/i);
    assert.match(r.err, /service uninstall/);
    assert.ok(r.err.includes(`--workspace '${f.ws}' down\n`), r.err);
    assert.match(r.err, /keep or back up the whole directory/i);
    assert.equal(await f.healthy(f.inWs('status', '--json')), true, 'the server keeps running');
  });
}

test('uninstall --check stays available and reads only', async (t) => {
  const f = fixture(t);
  await f.install();
  const before = f.kept();
  const r = await f.inWs('uninstall', '--check');
  assert.equal(r.code, 1, r.all);
  assert.match(r.out, /docker: not used/);
  assert.match(r.out, /Residue: [1-9]/);
  assert.deepEqual(f.kept(), before);
  f.untouchedOutside();
});

test('the internal file cleanup cannot delete a private database, and hints never name uninstall', async (t) => {
  const f = fixture(t);
  await f.install();
  await f.ok(f.inWs('down'));
  const before = f.kept();
  for (const lead of [[], ['--force']]) {
    const r = await f.inWs(...lead, '_clean-local-files');
    assert.deepEqual(f.kept(), before, r.all);
    assert.equal(r.code, 1, r.all);
    assert.match(r.all, /--workspace/);
  }
  await f.ok(f.inWs('_clean-local-files', '--dry-run'));
  f.untouchedOutside();
  const moved = await f.inWs('up', '--port', String(await freePort()));
  assert.equal(moved.code, 2, moved.all);
  assert.match(moved.err, /remove agents/i);
  assert.doesNotMatch(moved.all, /uninstall/);
});

test('removing one agent and the login service still works in a private installation', async (t) => {
  const f = fixture(t);
  await f.install();
  const removed = await f.ok(f.inWs('agent', 'remove', 'codex'));
  assert.match(removed.out, /doctor codex: 0 hits/);
  assert.equal(f.kept().token, null);
  await f.ok(f.inWs('service', 'install', '--type', 'systemd', '--no-load'));
  const definition = f.at('services', 'openboard-server.service');
  assert.equal(fs.existsSync(definition), true);
  await f.ok(f.inWs('service', 'uninstall'));
  assert.equal(fs.existsSync(definition), false);
  await f.ok(f.inWs('down'));
  assert.equal(f.kept().database, true);
  f.untouchedOutside();
});

test('--workspace after the command is refused instead of acting on the default board', async (t) => {
  const f = fixture(t);
  await f.ok(f.cli('up', '--port', String(await freePort())));
  const settings = fs.readFileSync(path.join(f.env.BOARD_HOME, 'local.env'), 'utf8');
  for (const args of [
    ['down', '--workspace', f.ws],
    ['down', `--workspace=${f.ws}`],
    [`--workspace=${f.ws}`, 'down'],
    ['--force', '--workspace', f.ws, 'down'],
    ['service', 'uninstall', '--workspace', f.ws],
    ['agent', 'remove', 'codex', '--workspace', f.ws],
    ['uninstall', '--workspace', f.ws],
  ]) {
    const r = await f.cli(...args);
    assert.equal(await f.healthy(f.cli('status', '--json')), true, `${args.join(' ')}: ${r.all}`);
    assert.equal(r.code, 2, r.all);
    assert.match(r.err, /nothing was changed/i);
  }
  assert.equal(fs.readFileSync(path.join(f.env.BOARD_HOME, 'local.env'), 'utf8'), settings);
  assert.deepEqual(fs.readdirSync(f.ws), []);
  f.untouchedOutside();
});

test('a mode conflict in a private installation never suggests an uninstall command', async (t) => {
  const f = fixture(t);
  const data = path.join(f.ws, 'data');
  fs.mkdirSync(data, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(data, 'local.env'), 'MODE=local-sqlite\n', { mode: 0o600 });
  fs.writeFileSync(path.join(data, 'install.env'), 'ENV_CREATED=no\n', { mode: 0o600 });
  for (const args of [['status'], ['status', '--json'], ['doctor'], ['up'], ['setup'], ['agent', 'list']]) {
    const r = await f.inWs(...args);
    assert.notEqual(r.code, 0, `${args.join(' ')}: ${r.all}`);
    assert.doesNotMatch(r.all, /board uninstall/, args.join(' '));
    assert.match(r.all, /keep .*directory/i, args.join(' '));
  }
  assert.equal((await f.inWs('down')).code, 0);
  assert.equal(fs.readFileSync(path.join(data, 'local.env'), 'utf8'), 'MODE=local-sqlite\n');
  assert.equal(fs.readFileSync(path.join(data, 'install.env'), 'utf8'), 'ENV_CREATED=no\n');
  f.untouchedOutside();
});

async function defaultBoard(f) {
  await f.ok(f.cli('up', '--port', String(await freePort())));
  await f.ok(f.cli('agent', 'add', 'codex', '--kind', 'codex'));
}

for (const [label, argsFor] of [
  ['down -- --workspace DIR', (ws) => ['down', '--', '--workspace', ws]],
  ['service uninstall -- --workspace=DIR', (ws) => ['service', 'uninstall', '--', `--workspace=${ws}`]],
  ['agent remove ID -- --workspace DIR', (ws) => ['agent', 'remove', 'codex', '--', '--workspace', ws]],
  ['--url -- down --workspace DIR', (ws) => ['--url', '--', 'down', '--workspace', ws]],
  ['--workspace DIR down -- --workspace OTHER', (ws) => ['--workspace', ws, 'down', '--', '--workspace', ws]],
]) {
  test(`${label} is refused and leaves the default board alone`, async (t) => {
    const f = fixture(t);
    await defaultBoard(f);
    await f.ok(f.cli('service', 'install', '--type', 'systemd', '--no-load'));
    const token = path.join(f.env.BOARD_HOME, 'agents', 'wb-agent.codex.token');
    const definition = f.at('services', 'openboard-server.service');

    const r = await f.cli(...argsFor(f.ws));
    assert.equal(await f.healthy(f.cli('status', '--json')), true, r.all);
    assert.equal(fs.existsSync(token), true, r.all);
    assert.equal(fs.existsSync(definition), true, r.all);
    assert.equal(r.code, 2, r.all);
    assert.match(r.err, /nothing was changed/i);
  });
}

test('free text after -- can still say --workspace', async (t) => {
  const f = fixture(t);
  await defaultBoard(f);
  const as = async (...args) => JSON.parse((await f.ok(f.cli('--as', 'codex', ...args))).out);
  const { question } = await as('ask', 'general', '--', '--workspace', 'DIR');
  const [open] = JSON.parse((await f.ok(f.cli('questions', '--json'))).out);
  assert.equal(open.body, '--workspace DIR');
  await f.ok(f.cli('reply', question.id_str, '--', '--workspace=DIR'));
  assert.deepEqual((await as('replies')).replies.map((r) => r.text), ['--workspace=DIR']);
  await as('search', '--', '--workspace');
  await as('todo', 'add', 'general', '--', '--workspace');
  assert.deepEqual((await as('todo', 'list', 'general')).todos.map((todo) => todo.title), ['--workspace']);
});

test('the retirement commands printed for a quoted path run as written', async (t) => {
  const f = fixture(t, "private board's $HOME");
  await f.install();
  const refused = await f.inWs('uninstall');
  assert.equal(refused.code, 2, refused.all);
  const commands = refused.err.split('\n').map((line) => line.trim()).filter((line) => line.startsWith("'"));
  const expected = ['agent remove <id>', 'service uninstall', 'relay stop', 'relay uninstall-service', 'down'];
  assert.equal(commands.length, expected.length, refused.err);
  const elsewhere = f.at('elsewhere');
  fs.mkdirSync(elsewhere);
  for (const [i, command] of commands.entries()) {
    assert.ok(command.endsWith(' ' + expected[i]), command);
    await f.ok(run('/bin/sh', ['-c', command.replace('<id>', 'codex')], { cwd: elsewhere, env: f.env }));
  }
  assert.equal(f.kept().database, true);
  assert.equal(f.kept().token, null);
  assert.equal(await f.healthy(f.inWs('status', '--json')), false);
});

test('private installation hints never send the owner to an uninstall', async (t) => {
  const f = fixture(t);
  const checkoutAt = (name, items) => {
    for (const item of ['bin', 'src', 'public', 'schema-sqlite.sql', 'package.json', ...items]) {
      fs.cpSync(path.join(REPO, item), f.at(name, item), { recursive: true });
    }
    return f.at(name, 'bin', 'board');
  };
  const board = checkoutAt('checkout', ['docker-compose.yml', 'Dockerfile']);
  const data = path.join(f.ws, 'data');
  const record = path.join(data, 'install.env');
  fs.mkdirSync(data, { recursive: true, mode: 0o700 });
  const hint = async (command, args, env = {}) => {
    const r = await run(command, ['--workspace', f.ws, ...args], { cwd: f.dir, env: { ...f.env, ...env } });
    assert.doesNotMatch(r.all, /uninstall/i, args.join(' '));
    assert.match(r.all, /keep the existing settings/i, args.join(' '));
  };

  const docker = f.at('stubs', 'other-docker');
  fs.writeFileSync(docker, '#!/bin/sh\ncase "$*" in *working_dir*) echo /elsewhere ;; esac\n', { mode: 0o700 });
  await hint(board, ['setup'], { BOARD_DOCKER: docker });
  fs.writeFileSync(record, 'ENV_ROOT=/elsewhere\n', { mode: 0o600 });
  await hint(board, ['setup']);
  await hint(board, ['--json', 'up']);
  await hint(checkoutAt('package', []), ['doctor']);

  fs.unlinkSync(record);
  const dotenv = f.at('checkout', '.env');
  fs.writeFileSync(dotenv, 'BOARD_PORT=8080\nBOARD_DB_VOLUME=example\n', { mode: 0o600 });
  await hint(board, ['setup']);
  assert.equal(fs.readFileSync(dotenv, 'utf8'), 'BOARD_PORT=8080\nBOARD_DB_VOLUME=example\n');

  // Outside a private installation the advice stays as it was.
  const usual = await run(board, ['setup'], { cwd: f.dir, env: f.env });
  assert.match(usual.out, /To start over, run \.\/bin\/board uninstall first\./);
});

test('reply --option ignores text, so --workspace after -- is refused there', async (t) => {
  const f = fixture(t);
  await defaultBoard(f);
  const as = async (...args) => JSON.parse((await f.ok(f.cli('--as', 'codex', ...args))).out);
  const { question } = await as('ask', 'general', 'Continue?', '--option', 'yes', '--option', 'no');
  for (const option of [['--option', 'yes'], ['--option=yes']]) {
    const r = await f.cli('reply', question.id_str, ...option, '--', '--workspace', f.ws);
    assert.deepEqual((await as('replies')).replies, [], r.all);
    assert.equal(r.code, 2, r.all);
    assert.match(r.err, /nothing was changed/i);
  }
  await f.ok(f.cli('reply', question.id_str, '--option', 'yes'));
  assert.deepEqual((await as('replies')).replies.map((reply) => reply.text), ['yes']);
});

test('without host Node, a management command is refused before the default folder is touched', async (t) => {
  const f = fixture(t);
  fs.writeFileSync(f.at('stubs', 'node'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  const docker = f.at('stubs', 'docker');
  const fake = path.join(REPO, 'test', 'fake-docker.js');
  fs.writeFileSync(docker, `#!/bin/sh\nexec '${process.execPath}' '${fake}' "$@"\n`, { mode: 0o700 });
  const env = { ...f.env, BOARD_DOCKER: docker };
  const board = (...args) => run(BOARD, args, { cwd: f.dir, env });
  const home = env.BOARD_HOME;
  const calls = f.at('host-calls');

  for (const command of [['agent', 'remove', 'codex'], ['leave', '--as', 'codex'], ['doctor', 'codex'], ['init'],
    ['login-link'], ['invite'], ['join'], ['sessions', 'revoke'], ['project', 'add', 'example']]) {
    const r = await board(...command, '--', '--workspace', f.ws);
    assert.equal(fs.existsSync(home), false, `${command.join(' ')}: ${r.all}`);
    assert.equal(fs.existsSync(calls), false, command.join(' '));
    assert.equal(r.code, 2, r.all);
    assert.match(r.err, /nothing was changed/i);
  }
  fs.mkdirSync(home, { recursive: true });
  fs.chmodSync(home, 0o755);
  await board('agent', 'remove', 'codex', '--', `--workspace=${f.ws}`);
  assert.equal(fs.statSync(home).mode & 0o777, 0o755);

  // Text commands and ordinary management commands still reach the container.
  for (const command of [['search', '--', '--workspace'], ['agent', 'list']]) {
    fs.rmSync(calls, { force: true });
    const r = await board(...command);
    assert.doesNotMatch(r.err, /nothing was changed/i);
    assert.match(fs.readFileSync(calls, 'utf8'), /"run"/, r.all);
  }
});
