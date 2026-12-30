import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { REPO, createTestDatabase, startBoard } from './helpers.js';

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

// A real process stands in for the server, including when stop deliberately fails.
const fakeCtl = `#!/bin/bash
set -eu
case "\${!#}" in
  start)
    [[ $SCENARIO != start ]] || exit 23
    sleep 60 </dev/null >/dev/null 2>&1 &
    echo $! > "$2/postmaster.pid"
    ;;
  stop)
    if [[ $SCENARIO == data-link ]]; then touch "$HOME/stop-called"; exit 25; fi
    [[ $SCENARIO != *stop ]] || exit 24
    kill "$(cat "$2/postmaster.pid")"
    ;;
esac
`;

const fixture = `
const fs = require('node:fs');
const { HOME, WBCORE_TEST_TMP: dir, SCENARIO } = process.env;
if (process.env.WBCORE_TEST_DROP !== '1') throw Error('local cleanup not enabled');
fs.writeFileSync(HOME + '/dir', dir);
fs.writeFileSync(HOME + '/server', fs.readFileSync(dir + '/data/postmaster.pid', 'utf8').split('\\n')[0]);
if (SCENARIO === 'data-link') {
  fs.renameSync(dir + '/data', dir + '/original');
  fs.symlinkSync(HOME + '/target', dir + '/data');
}
if (SCENARIO === 'link' || SCENARIO === 'replace') {
  fs.renameSync(dir, dir + '.original');
  if (SCENARIO === 'link') fs.symlinkSync(HOME + '/target', dir);
  else fs.mkdirSync(dir);
}
if (SCENARIO === 'fail-stop') process.exit(37);
if (SCENARIO.startsWith('fail')) throw Error('fixture failed');
if (SCENARIO.startsWith('SIG')) {
  const child = require('node:child_process').spawn('sleep', ['30'], { stdio: 'ignore' });
  fs.writeFileSync(HOME + '/ready', [process.pid, child.pid].join(' '));
  setTimeout(() => { child.kill(); process.exit(42); }, 3000);
}
`;

for (const [scenario, expected] of Object.entries({
  paths: 0, 'data-link': 1,
  success: 0, fail: 1, SIGINT: 130, SIGTERM: 143, initdb: 22, start: 23, stop: 1, 'fail-stop': 37, link: 1, replace: 1,
})) {
  test(`test-local cleanup: ${scenario}`, async (t) => {
    const real = process.env.PG_BIN && ['success', 'fail', 'SIGINT', 'SIGTERM'].includes(scenario);
    // Keep the PostgreSQL socket path below the macOS Unix socket length limit.
    const home = fs.mkdtempSync('/tmp/runner-');
    const at = (name) => path.join(home, name);
    const read = (name) => fs.readFileSync(at(name), 'utf8').trim();
    const server = () => fs.existsSync(at('server')) && Number(read('server'));
    t.after(async () => {
      const pid = server();
      if (pid && alive(pid)) {
        if (real) execFileSync(path.join(process.env.PG_BIN, 'pg_ctl'), ['-D', path.join(read('dir'), 'data'), '-m', 'fast', '-w', 'stop']);
        else process.kill(pid, 'SIGTERM');
        for (let i = 0; i < 100 && alive(pid); i++) await sleep(10);
        assert.ok(!alive(pid), `Server still running in ${home}`);
      }
      fs.rmSync(home, { recursive: true, force: true });
    });
    fs.mkdirSync(at('.Trash'));
    fs.mkdirSync(at('target'));
    fs.writeFileSync(at('target/keep'), 'safe');
    const script = (name, contents) => fs.writeFileSync(at(name), contents, { mode: 0o700 });
    script('initdb', `#!/bin/bash
dirname "$2" > "$HOME/dir"
[[ $SCENARIO != initdb ]] || exit 22
mkdir "$2"
`);
    script('pg_ctl', fakeCtl);
    script('postgres', '#!/bin/sh\necho "postgres (PostgreSQL) 17"\n');
    script('tiny.cjs', fixture);
    const env = { ...process.env, HOME: home, TMPDIR: home, PG_BIN: real ? process.env.PG_BIN : home, SCENARIO: scenario };
    delete env.NODE_TEST_CONTEXT;
    const args = scenario === 'fail-stop' ? ['--test-isolation=none'] : [];
    let cwd = REPO;
    if (scenario === 'paths') {
      cwd = home;
      for (const dir of ['scripts', 'target/scripts', '-L']) fs.mkdirSync(at(dir));
      fs.copyFileSync(path.join(REPO, 'scripts/test-local'), at('scripts/test-local'));
      env.CDPATH = at('target');
      env.TMPDIR = '-L';
    }
    const child = spawn('scripts/test-local', [...args, at('tiny.cjs')], { cwd, env, timeout: 15000 });
    const done = once(child, 'close');
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => { output += data; });
    let workers = [];
    if (scenario.startsWith('SIG')) {
      for (let i = 0; i < 500 && !fs.existsSync(at('ready')) && child.exitCode === null; i++) await sleep(10);
      if (fs.existsSync(at('ready'))) workers = read('ready').split(' ').map(Number);
      child.kill(scenario);
    }
    const [code, signal] = await done;
    if (scenario.startsWith('SIG')) assert.equal(workers.length, 2, output);
    const dir = read('dir');
    if (scenario === 'paths') assert.equal(fs.realpathSync(path.dirname(dir)), fs.realpathSync(at('-L')));
    if (scenario === 'data-link') assert.ok(!fs.existsSync(at('stop-called')), output);
    const stoppingFailed = scenario.endsWith('stop') || scenario === 'data-link';
    const swapped = scenario === 'link' || scenario === 'replace';
    const running = () => [server(), ...workers].filter((pid) => pid && alive(pid));
    for (let i = 0; i < 50 && running().length > Number(stoppingFailed); i++) await sleep(10);
    assert.deepEqual({
      code, signal, kept: !!fs.lstatSync(dir, { throwIfNoEntry: false }),
      trash: fs.readdirSync(at('.Trash')), running: running(),
    }, {
      code: expected, signal: null, kept: swapped || stoppingFailed,
      trash: [], running: stoppingFailed ? [server()] : [],
    }, output);
    if (swapped || stoppingFailed) assert.ok(output.includes(dir), output);
    if (stoppingFailed) assert.match(output, /pg_ctl.*stop/);
    if (scenario === 'link') assert.equal(fs.readlinkSync(dir), at('target'));
    assert.equal(read('target/keep'), 'safe');
  });
}

test('startBoard drops only its own database on close and only when requested', { skip: !process.env.WBCORE_TEST_PG && 'PostgreSQL only' }, async () => {
  const { default: pg } = await import('pg');
  const root = new pg.Client({ connectionString: process.env.WBCORE_TEST_PG });
  await root.connect();
  try {
    const board = await startBoard();
    const name = new URL(board.config.databaseUrl).pathname.slice(1);
    const exists = async () => (await root.query('select 1 from pg_database where datname = $1', [name])).rowCount;
    try {
      const guest = await startBoard({ DATABASE_URL: board.config.databaseUrl });
      await guest.close();
      assert.equal(await exists(), 1);
    } finally {
      await board.close();
    }
    assert.equal(await exists(), process.env.WBCORE_TEST_DROP === '1' ? 0 : 1);
  } finally {
    await root.end();
  }
});

test('concurrent and repeated database drops share one result', { skip: !process.env.WBCORE_TEST_PG && 'PostgreSQL only' }, async () => {
  const db = await createTestDatabase();
  const first = db.drop();
  const second = db.drop();
  await Promise.all([first, second]);
  assert.equal(second, first);
  assert.equal(db.drop(), first);
});
