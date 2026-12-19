import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { probeRelayLock } from '../src/install.js';
import { createRichBodyRenderer } from '../public/wb-body.js';
import { systemdQuote } from '../src/local-server.js';
import { acquireRelayLock, relayLockPath } from '../src/relay.js';
import { REPO, freePort, run, startBoard, tempDir } from './helpers.js';

const bin = path.join(REPO, 'bin', 'board');
const basePath = [path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter);

test('preset entries follow the selected executable and channel, and undo only created directories', async (t) => {
  const board = await startBoard();
  t.after(() => board.close());
  const cwd = tempDir('project');
  const home = tempDir('home');
  const command = path.join(home, 'openboard');
  const env = {
    PATH: home + path.delimiter + basePath, HOME: home, BOARD_HOME: path.join(home, 'config'),
    BOARD_URL: board.base, BOARD_ADMIN_KEY: board.adminKey, BOARD_SCAN_DIRS: cwd,
  };
  async function agent(...args) {
    const r = await run(bin, ['agent', ...args], { cwd, env });
    assert.equal(r.code, 0, r.all);
  }
  fs.symlinkSync(bin, command);
  await agent('add', 'editor', '--preset', 'cursor');
  const rules = path.join(cwd, '.cursor', 'rules');
  const entry = fs.readFileSync(path.join(rules, 'openboard.mdc'), 'utf8');
  assert.match(entry, /`openboard --as editor projects`/);
  assert.match(entry, /Your channel is pull/);
  await agent('remove', 'editor');
  assert.deepEqual(fs.readdirSync(cwd), []);

  const shadow = tempDir('shadow');
  fs.symlinkSync(process.execPath, path.join(shadow, 'openboard'));
  env.PATH = shadow + path.delimiter + env.PATH;
  await agent('add', 'assistant', '--preset', 'gemini-cli', '--channel', 'push-webhook', '--route', '{"target":"hook"}');
  const gemini = fs.readFileSync(path.join(cwd, 'GEMINI.md'), 'utf8');
  assert.ok(gemini.includes(bin + ' --as assistant projects'));
  assert.match(gemini, /push-webhook/);
  assert.doesNotMatch(gemini, /nobody wakes you/);
  await agent('remove', 'assistant');
  assert.deepEqual(fs.readdirSync(cwd), []);

  fs.mkdirSync(path.dirname(rules));
  await agent('add', 'second', '--preset', 'cursor');
  await agent('remove', 'second');
  assert.deepEqual(fs.readdirSync(path.dirname(rules)), []);
  await agent('add', 'third', '--preset', 'cursor');
  fs.writeFileSync(path.join(rules, 'keep'), 'keep');
  await agent('remove', 'third');
  assert.deepEqual(fs.readdirSync(rules), ['keep']);
});

test('own preset entries are refused through a symlink even with missing parent directories', async (t) => {
  const board = await startBoard();
  t.after(() => board.close());
  const cwd = tempDir('project');
  const root = tempDir('root');
  const link = path.join(cwd, 'source');
  fs.symlinkSync(root, link);
  const env = { HOME: cwd, BOARD_ROOT: root, BOARD_URL: board.base, BOARD_ADMIN_KEY: board.adminKey };
  for (const rel of ['GEMINI.md', '.cursor/rules/openboard.mdc', 'nested/AGENTS.md', 'nested/CLAUDE.md']) {
    const r = await run(process.execPath, [path.join(REPO, 'src/cli.js'), 'agent', 'add', 'guard',
      '--preset', 'generic', '--entry', path.join(link, rel)], { cwd, env });
    assert.equal(r.code, 2, r.all);
    assert.match(r.err, /OpenBoard's own/);
    assert.deepEqual(fs.readdirSync(root), []);
  }
});

test('relay probe is non-creating and rejects unsafe lock files', (t) => {
  const home = tempDir('unsafe');
  const file = relayLockPath(home);
  assert.equal(probeRelayLock(home).held, false);
  assert.deepEqual(fs.readdirSync(home), []);
  const reject = () => {
    for (const op of [acquireRelayLock, probeRelayLock]) assert.throws(() => op(home), { code: 'insecure_file' });
  };
  fs.symlinkSync(path.join(home, 'missing'), file);
  reject();
  fs.unlinkSync(file);
  fs.mkdirSync(file);
  reject();
  fs.rmdirSync(file);
  fs.writeFileSync(file, '');
  fs.chmodSync(file, 0o644);
  reject();
  fs.chmodSync(file, 0o600);
  if (process.getuid) {
    const uid = process.getuid();
    t.mock.method(process, 'getuid', () => uid + 1);
    reject();
  }
});

test('relay lock works without helper executables and leaves no sidecars after a crash', async (t) => {
  const home = tempDir('lock');
  const moduleUrl = new URL('../src/relay.js', import.meta.url);
  const code = `import { acquireRelayLock } from ${JSON.stringify(moduleUrl.href)};
    try {
      const lock = acquireRelayLock(process.cwd());
      console.log('ready');
      if (process.argv[1] === 'hold') setInterval(() => lock.path, 60000);
    } catch (e) { console.error(e.code); process.exit(1); }`;
  const args = ['--input-type=module', '-e', code];
  const opts = { cwd: home, env: { PATH: home } };
  const child = spawn(process.execPath, [...args, 'hold'], opts);
  t.after(() => { if (child.exitCode === null && !child.killed) child.kill('SIGKILL'); });
  const exit = once(child, 'exit');
  assert.match(String((await Promise.race([once(child.stdout, 'data'), exit]))[0]), /ready/);
  assert.equal(probeRelayLock(home).held, true);
  const contender = await run(process.execPath, args, opts);
  assert.equal(contender.code, 1);
  assert.match(contender.err, /relay_locked/);
  child.kill('SIGKILL');
  await exit;
  assert.equal(probeRelayLock(home).held, false);
  const lock = acquireRelayLock(home);
  assert.equal(probeRelayLock(home).held, true);
  assert.match((await run(process.execPath, args, opts)).err, /relay_locked/);
  lock.release();
  assert.deepEqual(fs.readdirSync(home), ['relay.lock']);
  for (const file of ['relay.js', 'install.js']) {
    assert.doesNotMatch(fs.readFileSync(path.join(REPO, 'src', file), 'utf8'), /['"](?:python3|flock)['"]/);
  }
});

test('up --seed adds only owner cards to an empty board and never restores or replaces cards', async (t) => {
  const cwd = tempDir('seed');
  const env = { PATH: basePath, HOME: cwd, BOARD_HOME: path.join(cwd, 'home') };
  const cmd = (...args) => run(bin, args, { cwd, env });
  t.after(() => cmd('down', '--force'));
  const up = await cmd('up', '--port', String(await freePort()), '--seed');
  assert.equal(up.code, 0, up.all);
  const db = new DatabaseSync(path.join(env.BOARD_HOME, 'board.db'));
  t.after(() => db.close());
  const cards = () => db.prepare('select c.*, p.name from cards c join projects p on c.project_id = p.id order by c.id').all();
  const rows = cards();
  assert.deepEqual(rows.map(r => [r.key, r.state, r.holder, r.name]), [
    ['welcome-overview', 'doing', null, 'general'],
    ['review-checklist', 'stopped', null, 'general'],
    ['sample-deliverable', 'done', null, 'general'],
  ]);
  assert.equal(JSON.parse(rows[0].steps).length, 3);
  const { rich } = createRichBodyRenderer();
  assert.match(rich(rows[0].body, []), /class="v-metrics"/);
  assert.match(rich(rows[1].body, []), /data-wb-diff-toggle/);
  assert.match(rich(rows[1].body, []), /<details class="v-disc"/);
  assert.equal(rows[2].look, 1);
  assert.equal((await cmd('up', '--seed')).code, 0);
  assert.deepEqual(cards(), rows);
  db.exec("delete from cards where key != 'welcome-overview'");
  assert.equal((await cmd('up', '--seed')).code, 0);
  assert.deepEqual(cards(), rows.slice(0, 1));
  assert.equal(db.prepare('select count(*) as n from agents').get().n, 0);
});

test('systemd arguments keep spaces and escape quotes', () => {
  assert.equal(systemdQuote('/a b/"c"'), '"/a b/\\"c\\""');
});
