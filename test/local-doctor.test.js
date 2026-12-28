import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { scanForId, tokenPath } from '../src/install.js';
import { localHistoryMatcher } from '../src/local-server.js';
import { REPO, freePort, run, startBoard, tempDir } from './helpers.js';

function fixture() {
  const cwd = tempDir('doctor-project');
  const home = tempDir('doctor-home');
  const env = { HOME: cwd, BOARD_HOME: home, PATH: [path.dirname(process.execPath), '/usr/bin', '/bin'].join(':') };
  const cli = (...args) => run(path.join(REPO, 'bin/board'), args, { cwd, env });
  return { cwd, home, env, cli };
}

test('local removal keeps card history, catches real files and credentials, and allows a clean recheck', async (t) => {
  const { cwd, home, env, cli } = fixture();
  const id = 'editor-example';
  const port = await freePort();
  t.after(() => cli('down', '--force'));
  assert.equal((await cli('up', '--port', String(port))).code, 0);
  assert.equal((await cli('agent', 'add', id, '--preset', 'cursor')).code, 0);
  const token = fs.readFileSync(tokenPath(home, id), 'utf8').trim();
  const write = await cli('--as', id, 'card', 'write', 'general', 'check', '--base', 'new',
    '--title', 'Setup verified', '--state', 'done', '--look', '--body', 'private-history ' + id);
  assert.equal(write.code, 0);
  const removed = await cli('agent', 'remove', id);
  assert.match(removed.out, /now gets 401/);
  assert.equal(fs.existsSync(path.join(cwd, '.cursor/rules/openboard.mdc')), false);
  assert.equal(removed.code, 0);
  const doctor = (...args) => cli('doctor', id, ...args);
  assert.equal((await doctor()).code, 0);
  const db = new DatabaseSync(path.join(home, 'board.db'), { readOnly: true });
  try {
    assert.equal(db.prepare('select body from cards where key = ?').get('check').body, 'private-history ' + id);
  } finally { db.close(); }
  const other = path.join(home, 'nested');
  fs.mkdirSync(other);
  for (const file of ['board.db', 'board.db-wal', 'board.db-shm', 'board.db-journal', 'config.json']) {
    const fake = path.join(other, file);
    fs.writeFileSync(fake, id);
    assert.equal((await doctor()).code, 1);
    fs.unlinkSync(fake);
  }
  const leaked = path.join(home, 'copy.txt');
  fs.writeFileSync(leaked, token);
  const copy = await doctor();
  assert.equal(copy.code, 1);
  assert.match(copy.out, /holds this agent's token/);
  assert.ok(!copy.all.includes(token));
  fs.unlinkSync(leaked);
  fs.writeFileSync(path.join(cwd, '.claude.json'), id);
  assert.equal((await doctor('--deep')).code, 1);
  assert.equal((await doctor()).code, 0);
  env.BOARD_URL = 'http://127.0.0.1:' + port + '/other-board';
  const different = await doctor();
  assert.equal(different.code, 1);
  assert.doesNotMatch(different.all, /private-history/);
});

test('explicit and untrusted database matches do not expose content', () => {
  const dir = tempDir('doctor-files');
  for (const [name, prefix] of [['board.db', ''], ['snap', 'SQLite format 3\0'], ['other', '\0']]) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, prefix + ' do-not-show agent-q');
    const hits = scanForId([file], 'agent-q', { filesOnly: true });
    assert.equal(hits.length, 1);
    assert.ok(!JSON.stringify(hits).includes('do-not-show'));
  }
});

test('only the private configured database qualifies, without hiding names, attachments or other files', () => {
  const { home } = fixture();
  const id = 'editor-example';
  const db = path.join(home, 'custom #1.sqlite');
  const file = path.join(home, 'local.env');
  const options = { mode: 'local-sqlite', home, url: 'http://127.0.0.1:18080', adminKey: 'test-only' };
  function configure(url) {
    fs.writeFileSync(file, [
      'MODE=local-sqlite', 'BOARD_PORT=18080', 'BOARD_ADMIN_KEY=test-only',
      'BOARD_PUBLIC_URL=' + options.url, 'DATABASE_URL=' + url,
    ].join('\n'), { mode: 0o600 });
  }
  const url = 'sqlite:' + db;
  for (const value of ['sqlite::memory:', 'sqlite:relative', 'bogus', url]) {
    configure(value);
    assert.equal(localHistoryMatcher(options), undefined);
  }
  fs.writeFileSync(db, 'private ' + id, { mode: 0o600 });
  assert.equal(localHistoryMatcher(options), undefined);
  fs.truncateSync(db);
  const conn = new DatabaseSync(db);
  try {
    conn.exec('create table records (body text)');
    conn.prepare('insert into records values (?)').run(' private ' + id + ' ');
  } finally { conn.close(); }
  for (const override of [{ mode: 'docker-postgres' }, { adminKey: 'other' }, { url: 'https://example.org' }]) {
    assert.equal(localHistoryMatcher({ ...options, ...override }), undefined);
  }
  const isHistory = localHistoryMatcher(options);
  assert.equal(typeof isHistory, 'function');
  // Letter case, a default port or a trailing slash does not make it another board.
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(options.url, 'HTTP://Board.Example.com:80/'));
  assert.equal(typeof localHistoryMatcher({ ...options, url: 'http://board.example.com' }), 'function');
  assert.equal(localHistoryMatcher({ ...options, url: 'http://board.example.com:81' }), undefined);
  configure(url);
  assert.deepEqual(scanForId([home], id, { isHistory }), []);
  const direct = scanForId([db], id, { isHistory, filesOnly: true });
  assert.ok(direct.length > 0);
  assert.ok(direct.every(h => !h.excerpt));
  const fake = ['-wal', '-shm', '-journal'].map(ext => db + ext);
  for (const f of fake) fs.writeFileSync(f, ' private ' + id, { mode: 0o600 });
  fs.mkdirSync(path.join(home, id));
  const hits = scanForId([home], id, { isHistory });
  assert.deepEqual(hits.map(h => h.path).sort(), [...fake, path.join(home, id)].sort());
  assert.ok(hits.every(h => !h.excerpt));
  fs.chmodSync(db, 0o644);
  assert.equal(localHistoryMatcher(options), undefined);
  fs.chmodSync(db, 0o600);
  fs.chmodSync(file, 0o644);
  assert.equal(localHistoryMatcher(options), undefined);
});

test('revocation before release is not a clean removal while tasks still need handback', async (t) => {
  const board = await startBoard();
  t.after(() => board.close());
  const { env, cli } = fixture();
  await board.project('app');
  await board.addAgent('agent-old');
  await board.addAgent('agent-next');
  const owner = await board.owner();
  const task = await owner('POST', '/owner/task', { project: 'app', agent_id: 'agent-old', text: 'Run checks' });
  assert.equal(task.status, 200);
  assert.equal((await board.admin('POST', '/admin/agents/agent-old/revoke', {})).status, 200);
  const check = () => cli('doctor', 'agent-old');
  env.BOARD_URL = board.base;
  assert.equal((await check()).code, 2);
  env.BOARD_ADMIN_KEY = board.adminKey;
  assert.equal((await check()).code, 1);
  assert.equal((await cli('agent', 'remove', 'agent-old')).code, 0);
  assert.equal((await check()).code, 0);
  assert.equal((await owner('POST', '/owner/task/retry', {
    task_id: task.data.task_id_str, agent_id: 'agent-next',
  })).status, 200);
});

// Run src/cli.js directly: these cases are about the HOME the CLI itself sees. The account lookup is
// always replaced, so no case can read a real home directory.
function deepFixture() {
  const { cwd, home, env } = fixture();
  // Both places a missing or relative HOME could wrongly resolve to.
  for (const dir of [cwd, path.join(cwd, 'relative')]) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, '.claude.json'), 'agent-q');
  }
  const doctor = (override, lookup) => {
    const preload = `import os from 'node:os'; os.homedir = () => { ${lookup} };`;
    return run(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload),
      path.join(REPO, 'src', 'cli.js'), 'doctor', 'agent-q', '--deep'],
    { cwd, env: { PATH: env.PATH, BOARD_HOME: home, ...override } });
  };
  return { doctor };
}

const account = () => {
  const dir = tempDir('doctor-account');
  fs.writeFileSync(path.join(dir, '.claude.json'), 'agent-q');
  return dir;
};

for (const [name, env, lookup] of [
  ['HOME is empty', { HOME: '' }, "return ''"],
  ['HOME is empty even when the account lookup would answer', { HOME: '' }, `return ${JSON.stringify(account())}`],
  ['HOME is relative', { HOME: 'relative' }, "return 'relative'"],
  ['HOME is unset and the lookup is empty', {}, "return ''"],
  ['HOME is unset and the lookup is relative', {}, "return 'relative'"],
  ['HOME is unset and the lookup fails', {}, "throw new Error('no account')"],
]) {
  test(`deep check says it is incomplete when ${name}`, async () => {
    const r = await deepFixture().doctor(env, lookup);
    assert.doesNotMatch(r.all, /[.]claude[.]json/);
    assert.match(r.out, /CANNOT CHECK the home directory.*deep check is not complete/);
    assert.equal(r.code, 2, r.all);
  });
}

test('deep check without HOME reads the account home directory, not the current one', async () => {
  const dir = account();
  const r = await deepFixture().doctor({}, `return ${JSON.stringify(dir)}`);
  const hits = r.out.split('\n').filter((line) => line.includes('HIT'));
  assert.equal(hits.length, 1, r.all);
  assert.ok(hits[0].includes(path.join(dir, '.claude.json')), r.all);
});
