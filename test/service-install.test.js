import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { localServiceInstall, readServerService, saveServerService } from '../src/local-server.js';
import { REPO, tempDir } from './helpers.js';

function fixture(type, fail) {
  const home = tempDir('service-board');
  const dir = tempDir('private-service-dir');
  const bin = tempDir('service-commands');
  const env = { HOME: tempDir('service-user'), BOARD_HOME: home, BOARD_SERVICE_DIR: dir, PATH: bin, FAIL: fail };
  for (const name of ['launchctl', 'systemctl']) {
    fs.writeFileSync(path.join(bin, name), `#!/bin/sh
echo "$*" >> "$BOARD_HOME/calls"
case " $* " in *" $FAIL "*) exit 42 ;; esac
exit 0
`, { mode: 0o700 });
  }
  fs.writeFileSync(path.join(home, 'local.env'), 'MODE=local-sqlite\n', { mode: 0o600 });
  const file = path.join(dir, type === 'launchd' ? 'io.openboard.server.plist' : 'openboard-server.service');
  const install = () => localServiceInstall({ root: REPO, home, env, type });
  const calls = () => fs.readFileSync(path.join(home, 'calls'), 'utf8').trim().split('\n');
  const previous = (loaded) => {
    fs.writeFileSync(file, 'previous working definition', { mode: 0o600 });
    saveServerService(home, { service_type: type, service_path: file, loaded });
  };
  return { home, file, install, calls, previous };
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
