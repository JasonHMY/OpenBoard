import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { readRelayService, saveRelayService, stopSharedRelay } from '../src/install.js';
import { localServiceInstall, readServerService, saveServerService, stopLocalServer } from '../src/local-server.js';
import { REPO, run, tempDir } from './helpers.js';

// Everything a service command can touch is temporary, and the only commands on PATH are stand-ins.
function sandbox(fail, kill = 'none') {
  const home = tempDir('service-board');
  const dir = tempDir('private-service-dir');
  const bin = tempDir('service-commands');
  const env = { HOME: tempDir('service-user'), BOARD_HOME: home, BOARD_SERVICE_DIR: dir, PATH: bin, FAIL: fail, KILL: kill };
  for (const name of ['launchctl', 'systemctl']) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh
echo "$*" >> "$BOARD_HOME/calls"
case " $* " in *" $KILL "*) kill -KILL $$ ;; esac
case " $* " in *" $FAIL "*) exit 42 ;; esac
exit 0
`, { mode: 0o700 });
  }
  const calls = () => fs.readFileSync(path.join(home, 'calls'), 'utf8').trim().split('\n');
  return { home, dir, env, calls };
}

function fixture(type, fail, kill) {
  const { home, dir, env, calls } = sandbox(fail, kill);
  fs.writeFileSync(path.join(home, 'local.env'), 'MODE=local-sqlite\n', { mode: 0o600 });
  const file = path.join(dir, type === 'launchd' ? 'io.openboard.server.plist' : 'openboard-server.service');
  const install = () => localServiceInstall({ root: REPO, home, env, type });
  const previous = (loaded) => {
    fs.writeFileSync(file, 'previous working definition', { mode: 0o600 });
    saveServerService(home, { service_type: type, service_path: file, loaded });
  };
  return { home, env, file, install, calls, previous };
}

const relayFile = { launchd: 'io.openboard.relay.plist', systemd: 'openboard-relay.service' };

// A child process, so a command that ignores the passed environment still finds only the stand-ins.
function relayFixture(type, fail, extra = {}) {
  const box = sandbox(fail);
  const env = { ...box.env, BOARD_ROOT: REPO, BOARD_URL: 'http://127.0.0.1:1', ...extra };
  const install = (...args) => run(process.execPath,
    [path.join(REPO, 'src', 'cli.js'), 'relay', 'install-service', '--type', type, ...args], { cwd: box.home, env });
  return { ...box, env, install, file: path.join(box.dir, relayFile[type]) };
}

for (const [type, stop, start] of [['launchd', 'bootout', 'bootstrap'], ['systemd', 'disable', 'enable']]) {
  test(type + ' refuses to replace a service when stopping fails', async () => {
    const { home, file, install, calls, previous } = fixture(type, stop);
    previous(true);
    const original = readServerService(home);
    await assert.rejects(install(), /stop|bootout|disable/i);
    assert.equal(fs.readFileSync(file, 'utf8'), 'previous working definition');
    assert.deepEqual(readServerService(home), original);
    assert.equal(calls().length, 1);
    assert.match(calls()[0], new RegExp(stop));
  });

  test(type + ' restores the previous definition when starting fails', async () => {
    const { home, file, install, previous } = fixture(type, start);
    previous(false);
    await assert.rejects(install(), new RegExp(start));
    assert.equal(fs.readFileSync(file, 'utf8'), 'previous working definition');
    assert.equal(readServerService(home).loaded, false);
  });

  test(type + ' records success only after the service manager succeeds', async () => {
    const { home, file, install, calls } = fixture(type, 'none');
    assert.equal((await install()).loaded, true);
    assert.equal(readServerService(home).service_path, file);
    assert.match(calls().at(-1), new RegExp(start));
  });
}

test('systemd reload failure does not enable the service or leave a new definition', async () => {
  const { home, file, install, calls } = fixture('systemd', 'daemon-reload');
  await assert.rejects(install(), /daemon-reload/);
  assert.deepEqual(calls(), ['--user daemon-reload']);
  assert.equal(readServerService(home), null);
  assert.equal(fs.existsSync(file), false);
});

test('relay systemd reload failure stops there and reports the failure', async () => {
  const { home, install, calls } = relayFixture('systemd', 'daemon-reload');
  const r = await install();
  assert.notEqual(r.code, 0, r.all);
  assert.match(r.all, /systemctl daemon-reload failed/);
  assert.doesNotMatch(r.all, /installed/);
  assert.deepEqual(calls(), ['--user daemon-reload']);
  assert.equal(readRelayService(home), null);
});

for (const [type, start] of [['launchd', 'bootstrap'], ['systemd', 'enable']]) {
  test(type + ' relay reports a failed start and records nothing', async () => {
    const { home, install } = relayFixture(type, start);
    const r = await install();
    assert.equal(r.code, 1, r.all);
    assert.match(r.all, new RegExp(start + ' failed'));
    assert.doesNotMatch(r.all, /installed/);
    assert.equal(readRelayService(home), null);
  });

  test(type + ' relay records a loaded service after every start command succeeds', async () => {
    const { home, file, install, calls } = relayFixture(type, 'none');
    const r = await install();
    assert.equal(r.code, 0, r.all);
    assert.equal(readRelayService(home).loaded, true);
    assert.equal(readRelayService(home).service_path, file);
    assert.deepEqual(calls(), type === 'launchd'
      ? [`bootstrap gui/${process.getuid()} ${file}`]
      : ['--user daemon-reload', '--user enable --now openboard-relay.service']);
  });
}

// A command ended by a signal has no exit status. That must not read as success.
for (const [type, stop] of [['launchd', 'bootout'], ['systemd', 'disable']]) {
  test(type + ' server stop fails when the service manager is killed', async () => {
    const { home, env, previous } = fixture(type, 'none', stop);
    previous(true);
    const r = await stopLocalServer({ home, env });
    assert.equal(r.ok, false, r.note);
    assert.match(r.note, /SIGKILL/);
    assert.equal(readServerService(home).loaded, true);
  });

  test(type + ' relay stop fails when the service manager is killed', async () => {
    const { home, dir, env } = sandbox('none', stop);
    saveRelayService(home, { service_type: type, service_path: path.join(dir, relayFile[type]), loaded: true });
    const r = await stopSharedRelay(home, { env });
    assert.equal(r.ok, false, r.note);
    assert.match(r.note, /SIGKILL/);
  });
}

// Both service kinds must escape the same hostile characters in paths.
for (const type of ['launchd', 'systemd']) {
  test(type + ' definitions escape paths for server and relay', async () => {
    const mark = ` & <a> "b" \\c`;
    const { dir, env } = sandbox('none');
    const home = path.join(tempDir('service-escape'), 'home' + mark);
    const root = path.join(tempDir('service-escape'), 'root' + mark);
    fs.mkdirSync(home, { mode: 0o700 });
    fs.writeFileSync(path.join(home, 'local.env'), 'MODE=local-sqlite\n', { mode: 0o600 });
    await localServiceInstall({ root, home, env: { ...env, BOARD_HOME: home }, type, noLoad: true });
    const relay = await run(process.execPath, [path.join(REPO, 'src', 'cli.js'), 'relay', 'install-service',
      '--type', type, '--no-load'], { cwd: home, env: { ...env, BOARD_HOME: home, BOARD_ROOT: root } });
    assert.equal(relay.code, 0, relay.all);
    const escape = type === 'launchd'
      ? (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
      : (s) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    for (const name of fs.readdirSync(dir)) {
      const text = fs.readFileSync(path.join(dir, name), 'utf8');
      assert.ok(text.includes(escape(home)), name);
      assert.ok(text.includes(escape(root)), name);
      assert.equal(text.includes(home), false, name);
    }
    assert.equal(fs.readdirSync(dir).length, 2);
  });
}
