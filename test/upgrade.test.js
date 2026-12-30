import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { createPool } from '../src/db.js';
import { readToken, tokenPath, writeToken } from '../src/install.js';
import { acquireLocalServerLock } from '../src/local-lock.js';
import { readLocalEnv } from '../src/local-server.js';
import { REPO, TMP, freePort, reservePort, run, tempDir } from './helpers.js';

// The historical helpers share this test process's private root and cleanup.
process.env.WBCORE_TEST_TMP ??= TMP;

const baseline = 'adad8cb214ac1c8e175c97fa4b1bd2ba2f40e268';
const firstRun = '9749c050f42a5a2dd3bd2ea5abb37837a83e578e';
const have = (sha) => spawnSync('git', ['cat-file', '-e', sha], { cwd: REPO, env: { ...process.env, GIT_NO_LAZY_FETCH: '1' } }).status === 0;
const hasBaseline = have(baseline);
const pgBin = process.env.PG_BIN;
const write = (file, text) => fs.writeFileSync(file, text, { mode: 0o600 });

function checkout(dir, pg, old = null) {
  const git = (...args) => execFileSync('git', args, { cwd: dir }).toString().trim();
  if (old) {
    git('clone', '--quiet', '--no-checkout', '--local', '--no-hardlinks', REPO, '.');
    git('checkout', '-q', '--detach', have(old) ? old : 'HEAD');
  } else {
    for (const name of ['bin', 'src', 'public', 'scripts', 'package.json', 'schema.sql', 'schema-sqlite.sql', '.gitignore']) {
      fs.cpSync(path.join(REPO, name), path.join(dir, name), { recursive: true });
    }
  }
  if (pg) {
    fs.mkdirSync(path.join(dir, 'node_modules'));
    fs.symlinkSync(path.join(REPO, 'node_modules/pg'), path.join(dir, 'node_modules/pg'));
  }
  if (old) return;
  git('init', '-q');
  return (sql = '') => {
    if (sql) fs.appendFileSync(path.join(dir, pg ? 'schema.sql' : 'schema-sqlite.sql'), '\n' + sql + '\n');
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=', '-c', 'commit.gpgsign=false', 'commit', '-qm', 'Test checkout');
    return git('rev-parse', 'HEAD');
  };
}

// Share only the private server, never a database or the caller's socket.
let pgCluster;
after(() => pgCluster?.stop());

async function cluster(env) {
  const root = tempDir('up-pg');
  const port = await freePort();
  const data = path.join(root, 'data');
  const pg = (bin, ...args) => execFileSync(path.join(pgBin, bin), args, { env, stdio: 'pipe' });
  pg('initdb', '-D', data, '-A', 'trust', '-U', 'postgres', '--no-locale', '-E', 'UTF8');
  pg('pg_ctl', '-D', data, '-l', path.join(root, 'log'), '-o', `-h '' -k '${root}' -p ${port}`, '-w', 'start');
  let sequence = 0;
  return {
    stop: () => pg('pg_ctl', '-D', data, '-m', 'fast', '-w', 'stop'),
    create() {
      const name = `sample_${++sequence}`;
      pg('createdb', '-h', root, '-p', String(port), '-U', 'postgres', name);
      return `postgres://postgres@localhost:${port}/${name}?host=${root}`;
    },
  };
}

async function fixture(t, pg, extra = '', from = baseline) {
  const home = tempDir('up-home');
  const next = path.join(home, 'upgrade');
  const old = tempDir('up-old');
  const target = tempDir('up-target');
  const env = { LC_ALL: 'C', HOME: tempDir('up-user'), PATH: process.env.PATH, BOARD_HOME: home, BOARD_SERVICE_DIR: tempDir('up-services') };
  if (pg) env.PG_BIN = pgBin;
  checkout(old, pg, from);
  const commit = checkout(target, pg);
  const sha = commit('create table if not exists upgraded (id integer);');
  const { startBoard } = await import(pathToFileURL(path.join(old, 'test/helpers.js')));
  if (pg) pgCluster ??= await cluster(env);
  const url = pg ? pgCluster.create() : `sqlite:${home}/board.db`;
  const board = await startBoard({ DATABASE_URL: url, BOARD_PORT: String(await freePort()) });
  const close = board.close;
  let closing;
  board.close = () => closing ??= close();
  t.after(board.close);
  const { port } = board.config;
  const settings = `MODE=${pg ? 'postgres' : 'local-sqlite'}\nDATABASE_URL=${url}\nBOARD_ADMIN_KEY=${board.adminKey}\nBOARD_PORT=${port}\nBOARD_PUBLIC_URL=${board.base}\n# keep this setting\nBOARD_TZ=UTC\n${extra}`;
  write(path.join(home, 'local.env'), settings);
  const args = [path.join(target, 'scripts/upgrade.mjs'), '--from', old, '--to', sha];
  const attempt = (argsOverride = args) => run(process.execPath, argsOverride, { cwd: old, env });
  const refused = async (why, argv) => {
    const r = await attempt(argv);
    assert.notEqual(r.code, 0);
    assert.ok(!r.all.includes(board.adminKey) && !r.all.includes(url));
    assert.match(r.all, why);
    assert.ok(!fs.existsSync(path.join(next, 'local.env')));
    assert.ok(fs.readFileSync(path.join(home, 'local.env'), 'utf8') === settings);
  };
  return { home, next, old, target, env, args, commit, sha, board, settings, url, port, startBoard, refused };
}

async function seed(board, home) {
  await board.project('demo');
  const bot = await board.addAgent('writer');
  const reader = await board.addAgent('reader', { permissions: { v: 1, projects: ['demo'], actions: ['read_card'] } });
  if (home) writeToken(home, 'reader', reader);
  const card = { project: 'demo', key: 'first' };
  const created = await board.act(bot, 'write_card', { ...card, base: null, title: 'Existing card', state: 'you', ask: 'Proceed?' });
  assert.equal(created.status, 200);
  const owner = await board.owner();
  const q = (await owner('GET', '/owner/state')).data.questions[0];
  assert.equal((await owner('POST', '/owner/reply', { question_id: q.id_str, text: 'Go ahead', undo_window_ms: 0 })).status, 200);
  const audit = (await board.admin('GET', '/admin/audit')).data.entries;
  assert.ok(audit.some((e) => e.action === 'reply.send'));
  const current = (await board.act(reader, 'read_card', card)).data.card;
  return async (live) => {
    assert.deepEqual((await live.admin('GET', '/admin/audit')).data.entries, audit);
    assert.deepEqual((await live.act(reader, 'read_card', card)).data.card, current);
    assert.equal((await live.act(reader, 'write_card', { ...card, base: current.write_base, title: 'Denied' })).status, 403);
    assert.equal((await live.act(bot, 'fetch_replies')).data.replies[0].text, 'Go ahead');
    return { card, bot, base: current.write_base };
  };
}

// A real dump, restore and both checkout checks can exceed 15s under contention.
const pgUpgradeTimeout = 30000;

function upgrade(f) {
  const timeout = f.env.PG_BIN ? pgUpgradeTimeout : 15000;
  const r = spawnSync(process.execPath, f.args, { cwd: f.old, env: f.env, encoding: 'utf8', timeout });
  assert.ok(!/wb[alsim]_|login#|Bearer |postgres:|sqlite:/.test(r.stdout + r.stderr));
  assert.ok(!f.board || !(r.stdout + r.stderr).includes(f.board.adminKey));
  assert.equal(r.status, 0, [r.error?.code, r.stderr].filter(Boolean).join(': '));
  assert.match(r.stdout, /Upgrade complete/);
  assert.ok(!fs.existsSync(path.join(f.home, 'upgrade/local.env')));
  const status = execFileSync(process.execPath, [f.args[0], '--status'], { cwd: f.old, env: f.env, encoding: 'utf8' });
  assert.match(status, /Target/);
}

async function launch(t, f, root) {
  const env = { ...f.env, BOARD_LOCAL_ENV: path.join(f.home, 'local.env') };
  const proc = spawn(process.execPath, [path.join(root, 'src/server.js')], { cwd: f.old, env, stdio: ['ignore', 'pipe', 'pipe'] });
  const exit = once(proc, 'close');
  t.after(async () => { if (proc.exitCode === null) proc.kill(); await exit; });
  let output = '';
  for await (const buf of proc.stderr) {
    output += buf;
    if (output.includes('listening on')) break;
  }
  assert.ok(!output.includes(f.board.adminKey) && !output.includes(f.url));
  assert.match(output, /listening on/);
  return async () => { proc.kill(); assert.equal((await exit)[0], 0); };
}

const boardName = async (f) => (await (await fetch(f.board.base + '/manifest.webmanifest')).json()).name;
async function readerGrants(f, root) {
  const me = await run(path.join(root, 'bin/board'), ['--as', 'reader', 'whoami'], { cwd: f.home, env: f.env });
  assert.equal(me.code, 0);
  return JSON.parse(me.out).agent.permissions;
}

for (const pg of [false, true]) {
  const label = `${pg ? 'PostgreSQL' : 'SQLite'} from ${hasBaseline ? '0.1.0 (adad8cb)' : 'shallow checkout smoke'}`;
  const opts = { skip: pg && !pgBin ? 'Set PG_BIN for an isolated initdb drill' : false, timeout: 30000 };
  // Allow for two upgrade attempts plus setup, status checks and server restarts.
  const cutover = pg ? { ...opts, timeout: 2 * pgUpgradeTimeout + opts.timeout } : opts;
  test(`${pg ? 'PostgreSQL' : 'SQLite'} upgrades a board with expired computer history`, opts, async t => {
    const f = await fixture(t, pg, '', 'HEAD');
    await f.board.addAgent('alpha');
    const points = [{ at: Math.floor(Date.now() / 1000) - 86401, cpu: 12, memory: 34, disk: 56 }];
    await f.board.pool.query('update agents set computer_history = $1', [{ points }]);
    await f.board.close();
    upgrade(f);
    const check = createPool(readLocalEnv(f.home).DATABASE_URL);
    try {
      await check.query('select * from upgraded');
      assert.deepEqual((await check.query('select computer_history from agents')).rows[0].computer_history, { points });
    } finally { await check.end(); }
  });
  test(`${label}: upgrade a restored backup, keep cards, permissions, audit and answers`, cutover, async (t) => {
    const f = await fixture(t, pg);
    const custom = pg ? tempDir('upgrade settings $& ') : path.join(f.home, 'custom');
    if (pg) f.env.BOARD_CUSTOM_DIR = custom;
    else fs.mkdirSync(custom);
    const file = path.join(custom, 'settings.json');
    write(file, '{"name":"Original settings"}');
    const verify = await seed(f.board, f.home);
    const reader = readToken(f.home, 'reader');
    const originalGrants = await readerGrants(f, f.old);
    await f.board.close();
    if (pg) {
      const other = createPool(f.url);
      try {
        await other.query('select 1');
        await f.refused(/exclusive/);
      } finally { await other.end(); }
      fs.renameSync(f.next, f.next + '-busy');
    } else {
      // Crash without closing the last connection. The latest transaction exists only in WAL.
      execFileSync(process.execPath, ['--input-type=module', '-e', `
        import { DatabaseSync } from 'node:sqlite';
        const db = new DatabaseSync(process.argv[1]);
        db.exec("pragma wal_autocheckpoint=0; update projects set display_name='WAL only'");
        process.exit(0);
      `, path.join(f.home, 'board.db')], { env: f.env });
      assert.ok(fs.statSync(path.join(f.home, 'board.db-wal')).size > 32);
    }
    upgrade(f);
    const dest = readLocalEnv(f.home).DATABASE_URL;
    assert.equal(dest !== f.url, pg);
    assert.ok(fs.readFileSync(path.join(f.next, 'source.env'), 'utf8') === f.settings);
    assert.ok(fs.readFileSync(path.join(f.home, 'local.env'), 'utf8') === f.settings.replace(f.url, dest));
    const check = createPool(dest);
    try {
      await check.query('select * from upgraded');
      if (!pg) assert.equal((await check.query('select display_name from projects')).rows[0].display_name, 'WAL only');
    } finally { await check.end(); }
    const stop = await launch(t, f, f.target);
    assert.equal(await boardName(f), 'Original settings');
    assert.equal(fs.readFileSync(file, 'utf8'), '{"name":"Original settings"}');
    write(file, '{"name":"Edited after cutover"}');
    assert.equal(await boardName(f), 'Edited after cutover');
    const commits = JSON.parse(fs.readFileSync(path.join(f.next, 'commits.json')));
    assert.equal(commits.to, f.sha);
    if (hasBaseline) assert.equal(commits.from, baseline);
    const { card, bot, base } = await verify(f.board);
    assert.equal(fs.statSync(f.next).mode & 0o077, 0);
    assert.equal(fs.statSync(path.join(f.next, pg ? 'backup.dump' : 'backup.db')).mode & 0o077, 0);
    const updated = await f.board.act(bot, 'write_card', { ...card, base, title: 'Written after cutover' });
    assert.equal(updated.status, 200);
    await stop();
    const rerun = await run(process.execPath, f.args, { cwd: f.old, env: f.env });
    assert.notEqual(rerun.code, 0);
    const stopAgain = await launch(t, f, f.target);
    assert.equal(await boardName(f), 'Edited after cutover');
    assert.ok(!fs.existsSync(path.join(f.next, 'custom')));
    for (const root of [f.old, f.target]) assert.deepEqual(await readerGrants(f, root), originalGrants);
    assert.ok(readToken(f.home, 'reader') === reader);
    assert.equal(fs.statSync(tokenPath(f.home, 'reader')).mode & 0o777, 0o600);
    assert.ok(!fs.existsSync(tokenPath(f.next, 'reader')));
    assert.equal((await f.board.act(bot, 'read_card', card)).data.card.title, 'Written after cutover');
    await stopAgain();
  });

  test(`${label}: failed migration leaves the old server usable and backup restorable`, opts, async (t) => {
    const f = await fixture(t, pg);
    const verify = await seed(f.board);
    await f.board.close();
    const broken = f.commit('delete from audit; insert into missing_table values (1);');
    await f.refused(/migration/i, [...f.args.slice(0, -1), broken]);
    const status = await run(process.execPath, [f.args[0], '--status'], { cwd: f.old, env: f.env });
    assert.equal(status.code, 0);
    assert.match(status.out, /No switch prepared/);
    const stopOld = await launch(t, f, f.old);
    await verify(f.board);
    await stopOld();
    const original = createPool(f.url);
    try {
      await assert.rejects(original.query('select * from upgraded'));
    } finally { await original.end(); }
    let restored = `sqlite:${f.next}/restored.db`;
    if (pg) {
      const uri = new URL(f.url);
      const common = ['-h', uri.searchParams.get('host'), '-p', uri.port, '-U', 'postgres'];
      execFileSync(path.join(pgBin, 'createdb'), [...common, 'restored'], { env: f.env });
      execFileSync(path.join(pgBin, 'pg_restore'), [...common, '-1', '-d', 'restored', path.join(f.next, 'backup.dump')], { env: f.env });
      uri.pathname = '/restored';
      restored = uri.toString();
    } else {
      fs.copyFileSync(path.join(f.next, 'backup.db'), path.join(f.next, 'restored.db'));
    }
    const backup = await f.startBoard({ DATABASE_URL: restored, BOARD_ADMIN_KEY: f.board.adminKey });
    try { await verify(backup); } finally { await backup.close(); }
  });

  test(`${label}: a crash on either side of the switch selects one recoverable database`, cutover, async (t) => {
    const f = await fixture(t, pg);
    const verify = await seed(f.board);
    await f.board.close();
    const file = path.join(f.target, 'scripts', pg ? 'upgrade.mjs' : 'upgrade-database.mjs');
    const code = fs.readFileSync(file, 'utf8');
    const step = pg ? 'fs.renameSync(pending, envFile);' : "db.exec('commit');";
    const crash = 'process.kill(process.pid, "SIGKILL");';
    for (const after of [false, true]) {
      write(file, code.replace(step, after ? step + crash : crash + step));
      const sha = f.commit();
      const opts = { cwd: f.old, env: f.env };
      const r = await run(process.execPath, [...f.args.slice(0, -1), sha], opts);
      assert.equal(r.code, null);
      assert.ok(!r.all.includes(f.board.adminKey) && !r.all.includes(f.url));
      const status = await run(process.execPath, [f.args[0], '--status'], opts);
      assert.equal(status.code, 0);
      assert.match(status.out, after ? /Target/ : /Original/);
      const url = readLocalEnv(f.home).DATABASE_URL;
      assert.equal(url !== f.url, pg && after);
      const live = createPool(url);
      try {
        if (after) await live.query('select * from upgraded');
        else await assert.rejects(live.query('select * from upgraded'));
      } finally { await live.end(); }
      const stop = await launch(t, f, after ? f.target : f.old);
      await verify(f.board);
      await stop();
      if (!after) fs.renameSync(f.next, f.next + '-interrupted');
    }
  });
}

test('the original local.env custom directory wins over the shell on upgrade and restart', async (t) => {
  const custom = tempDir('my settings');
  const f = await fixture(t, false, `BOARD_CUSTOM_DIR="${custom}"\n`);
  await f.board.close();
  f.env.BOARD_CUSTOM_DIR = tempDir('other');
  write(path.join(custom, 'settings.json'), '{"name":"Saved choice"}');
  upgrade(f);
  const stop = await launch(t, f, f.target);
  assert.equal(await boardName(f), 'Saved choice');
  await stop();
  assert.ok(fs.readFileSync(path.join(f.home, 'local.env'), 'utf8') === f.settings);
  delete f.env.BOARD_CUSTOM_DIR;
  const stopAgain = await launch(t, f, f.target);
  assert.equal(await boardName(f), 'Saved choice');
  await stopAgain();
});

for (const workspace of [false, true]) {
  const revision = workspace ? firstRun : baseline;
  const label = have(revision) ? revision.slice(0, 7) : 'shallow checkout smoke';
  test(`${label} ${workspace ? 'first-run' : 'manual'}: both CLIs keep one database, PID, settings and grants`, { timeout: 60000 }, async (t) => {
    const old = tempDir('up-source');
    const target = tempDir('up-release');
    checkout(old, false, revision);
    const sha = checkout(target, false)('create table if not exists upgraded (id integer);');
    // Match the launcher's physical workspace path even when TMPDIR is an alias, as on macOS.
    const dir = fs.realpathSync(tempDir('private board'));
    const home = path.join(dir, 'data');
    const env = { PATH: dir + ':' + process.env.PATH, HOME: tempDir('up-user'), BOARD_HOME: home, BOARD_SERVICE_DIR: tempDir('up-services') };
    const opener = path.join(dir, process.platform === 'darwin' ? 'open' : 'xdg-open');
    fs.writeFileSync(opener, '#!/bin/sh\necho opened >> browser\n', { mode: 0o700 });
    const runCli = (root, ...args) => run(path.join(root, 'bin/board'),
      [...(workspace ? ['--workspace', dir] : []), ...args], { cwd: dir, env });
    const cli = async (root, ...args) => {
      const r = await runCli(root, ...args);
      assert.equal(r.code, 0, args.join(' '));
      return r.out;
    };
    const as = async (root, ...args) => JSON.parse(await cli(root, '--as', 'codex', ...args));
    const status = async (root) => JSON.parse(await cli(root, 'status', '--json'));
    const add = (root, name) => as(root, 'card', 'write', 'general', name, '--base', 'new', '--title', name);
    const see = async (root, name) => assert.equal((await as(root, 'card', 'read', 'general', name)).card?.title, name);
    t.after(async () => { if (fs.existsSync(path.join(home, 'server.pid'))) await cli(old, 'down'); });
    const port = await freePort();
    if (workspace) await cli(old, 'first-run', '--preset', 'codex', '--port', String(port));
    else {
      await cli(old, 'up', '--port', String(port));
      await cli(old, 'agent', 'add', 'codex', '--kind', 'codex', '--projects', 'general', '--actions', 'read_card,write_card');
    }
    const permissions = (await as(old, 'whoami')).agent.permissions;
    const token = readToken(home, 'codex');
    await add(old, 'first');
    await cli(old, 'down');
    const settings = path.join(home, 'local.env');
    const custom = workspace ? tempDir('outside settings') : path.join(home, 'custom');
    if (workspace) fs.appendFileSync(settings, `BOARD_CUSTOM_DIR=${custom}\n`);
    else fs.mkdirSync(custom);
    const file = path.join(custom, 'settings.json');
    write(file, '{"name":"Personal board"}');
    const original = fs.readFileSync(settings);
    const record = path.join(dir, 'first-run.json');
    const saved = workspace && fs.readFileSync(record);
    const args = [path.join(target, 'scripts/upgrade.mjs'), '--from', old, '--to', sha];
    upgrade({ old, args, env, home });
    assert.ok(fs.readFileSync(settings).equals(original));
    assert.equal((await status(old)).running, false);
    if (workspace) {
      for (const command of ['first-run', 'open']) {
        const refused = await runCli(target, command);
        assert.notEqual(refused.code, 0);
        assert.match(refused.err, /original checkout/);
      }
      assert.equal((await status(target)).running, false);
    }
    await cli(target, 'up');
    const current = await status(target);
    assert.ok(current.running && current.healthy && current.pid > 1);
    assert.equal(current.db_path, path.join(home, 'board.db'));
    assert.equal((await status(old)).pid, current.pid);
    assert.equal((await (await fetch(current.url + '/manifest.webmanifest')).json()).name, 'Personal board');
    if (workspace) {
      await cli(old, 'first-run');
      await cli(old, 'open');
      assert.equal((await status(old)).pid, current.pid);
    }
    await see(target, 'first');
    await add(target, 'second');
    await cli(old, 'down');
    assert.equal((await status(target)).running, false);
    await cli(old, workspace ? 'first-run' : 'up');
    await see(old, 'second');
    await add(old, 'third');
    await cli(target, 'down');
    if (workspace) {
      await cli(old, 'open');
      await see(old, 'second');
      await cli(old, 'down');
      assert.ok(fs.readFileSync(record).equals(saved));
      assert.equal(fs.readFileSync(path.join(dir, 'browser'), 'utf8'), 'opened\nopened\n');
    }
    write(file, '{"name":"Edited board"}');
    await cli(target, 'up');
    for (const name of ['first', 'second', 'third']) await see(target, name);
    for (const root of [old, target]) assert.deepEqual((await as(root, 'whoami')).agent.permissions, permissions);
    assert.ok(readToken(home, 'codex') === token);
    assert.equal((await (await fetch(current.url + '/manifest.webmanifest')).json()).name, 'Edited board');
    await cli(target, 'down');
  });
}

test('refuses ambiguous runtime, unsafe inputs and interrupted runs without replacing files', { timeout: 30000 }, async (t) => {
  const f = await fixture(t, false);
  await f.board.close();
  const marker = (name) => path.join(f.home, name);
  await f.refused(/FULL_TARGET_COMMIT/, [...f.args.slice(0, -1), 'main']);
  await f.refused(/commit/i, [...f.args.slice(0, -1), '1'.repeat(40)]);
  for (const root of [f.old, f.target]) {
    const local = path.join(root, 'my-changes');
    write(local, 'uncommitted');
    await f.refused(/clean/i);
    assert.equal(fs.readFileSync(local, 'utf8'), 'uncommitted');
    fs.unlinkSync(local);
  }
  for (const file of [marker('server.pid'), marker('server-service.json'), marker('relay.lock'), marker('install.env'),
    path.join(f.env.BOARD_SERVICE_DIR, 'openboard-server.service'), path.join(f.old, '.env')]) {
    write(file, 'unknown');
    await f.refused(/service/i);
    assert.equal(fs.readFileSync(file, 'utf8'), 'unknown');
    fs.unlinkSync(file);
  }
  const server = await reservePort(f.port);
  try { await f.refused(/lock or port/); } finally { server.close(); }
  const lock = acquireLocalServerLock(marker('server.lock.db'));
  try { await f.refused(/lock or port/); } finally { lock.release(); }
  assert.ok(!fs.existsSync(f.next));
  fs.mkdirSync(f.next, { mode: 0o700 });
  write(path.join(f.next, 'backup.db'), 'previous backup');
  await f.refused(/already exists/);
  const unknown = await run(process.execPath, [f.args[0], '--status'], { cwd: f.old, env: f.env });
  assert.equal(unknown.code, 1);
  assert.match(unknown.err, /Cannot confirm/);
  assert.equal(fs.readFileSync(path.join(f.next, 'backup.db'), 'utf8'), 'previous backup');
});

test('refuses an untracked SQLite writer, unsafe WAL and a migration that silently loses history', async (t) => {
  const f = await fixture(t, false);
  const verify = await seed(f.board);
  await f.board.close();
  const file = path.join(f.home, 'board.db');
  const busy = new DatabaseSync(file);
  busy.exec('begin immediate');
  try { await f.refused(/exclusive/); } finally { busy.close(); }
  fs.renameSync(f.next, f.next + '-busy');
  fs.symlinkSync(path.join(f.home, 'local.env'), file + '-wal');
  await f.refused(/exclusive/);
  fs.unlinkSync(file + '-wal');
  fs.renameSync(f.next, f.next + '-unsafe');
  const lossy = f.commit('delete from audit;');
  await f.refused(/verification/, [...f.args.slice(0, -1), lossy]);
  const live = await f.startBoard({ DATABASE_URL: f.url, BOARD_ADMIN_KEY: f.board.adminKey });
  try { await verify(live); } finally { await live.close(); }
});

test('a change seen only during the live SQLite migration rolls back before commit', async (t) => {
  const f = await fixture(t, false);
  const verify = await seed(f.board);
  await f.board.close();
  const db = path.join(f.target, 'src/db.js');
  write(db, fs.readFileSync(db, 'utf8').replace('await c.exec(sql);',
    `await c.exec(sql); if (pool.filePath.endsWith('/board.db')) await c.exec('delete from audit');`));
  const sha = f.commit();
  await f.refused(/--status/, [...f.args.slice(0, -1), sha]);
  const status = await run(process.execPath, [f.args[0], '--status'], { cwd: f.old, env: f.env });
  assert.match(status.out, /Original/);
  const old = await f.startBoard({ DATABASE_URL: f.url, BOARD_ADMIN_KEY: f.board.adminKey });
  try {
    await verify(old);
    await assert.rejects(old.pool.query('select * from upgraded'));
  } finally { await old.close(); }
});

test('a killed migration cannot leave an active copy or replace writes made on the original', async (t) => {
  const f = await fixture(t, false);
  const verify = await seed(f.board);
  await f.board.close();
  const db = path.join(f.target, 'src/db.js');
  write(db, fs.readFileSync(db, 'utf8').replace('await c.exec(sql);', 'await c.exec(sql); process.kill(process.pid, "SIGKILL");'));
  const sha = f.commit();
  const r = await run(process.execPath, [...f.args.slice(0, -1), sha], { cwd: f.old, env: f.env });
  assert.equal(r.code, null);
  assert.ok(fs.statSync(path.join(f.next, 'backup.db')).size > 0);
  assert.equal(fs.existsSync(path.join(f.next, 'local.env')), false);
  const old = await f.startBoard({ DATABASE_URL: f.url, BOARD_ADMIN_KEY: f.board.adminKey });
  try {
    await verify(old);
    await old.pool.query("update cards set title = 'New work'");
    await f.refused(/already exists/, [...f.args.slice(0, -1), sha]);
    assert.equal((await old.pool.query('select title from cards')).rows[0].title, 'New work');
  } finally { await old.close(); }
});
