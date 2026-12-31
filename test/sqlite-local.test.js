import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import { createPool, migrate, tx } from '../src/db.js';
import { openSqliteDbForHealthCheck, parseSqliteUrl, pgToSqliteSql, registerSqliteFunctions } from '../src/db-sqlite.js';
import { acquireLocalServerLock, probeLocalServerLock } from '../src/local-lock.js';
import { cleanupLocalFiles } from '../src/local-server.js';
import { isPidAlive, manifestPath, newManifest, saveManifest } from '../src/install.js';
import { REPO, freePort, run, setNextSeq, startBoard, tempDir } from './helpers.js';

function cleanEnv(extra = {}) {
  return {
    PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
    ...extra,
  };
}

describe('SQLite engine: parity, security, concurrency, and CHECK constraints', () => {
  test('parseSqliteUrl preserves spaces, #, ?, and % while rejecting relative paths, .., and NUL', () => {
    assert.equal(parseSqliteUrl('sqlite::memory:'), ':memory:');
    assert.equal(parseSqliteUrl('sqlite:/tmp/my dir/a#b?c%20d.db'), '/tmp/my dir/a#b?c%20d.db');
    assert.equal(parseSqliteUrl('sqlite:///tmp/my dir/a#b?c%20d.db'), '/tmp/my dir/a#b?c%20d.db');
    assert.throws(() => parseSqliteUrl('sqlite:relative.db'), /absolute/);
    assert.throws(() => parseSqliteUrl('sqlite:/tmp/../etc/passwd'), /\.\./);
    assert.throws(() => parseSqliteUrl('sqlite:/tmp/a\u0000b.db'), /NUL/);
  });

  test('pgToSqliteSql rejects multi-statement SQL and unsupported PostgreSQL syntax, preserves literals', () => {
    assert.equal(pgToSqliteSql('select $1, $2 from cards for update'), 'select ?1, ?2 from cards');
    assert.equal(pgToSqliteSql("select '$1::jsonb; drop table cards' as lit;"), "select '$1::jsonb; drop table cards' as lit");
    assert.throws(() => pgToSqliteSql('select 1; select 2'), /multi-statement/);
    assert.throws(() => pgToSqliteSql('select $1::jsonb'), /Unsupported PostgreSQL/);
    assert.throws(() => pgToSqliteSql('select * from cards where state = any($1)'), /Unsupported PostgreSQL/);
    assert.throws(() => pgToSqliteSql("select now() + make_interval(mins => $1)"), /Unsupported PostgreSQL/);
    assert.throws(() => pgToSqliteSql('select pg_advisory_xact_lock(1)'), /Unsupported PostgreSQL/);
  });

  test('file permissions (0600 DB/WAL/SHM), special-char paths, symlink refusal, and open-dir chmod 700 hint', async (t) => {
    const base = tempDir('sqlite-sec');
    const weirdDir = path.join(base, 'dir with space #1 ? %20');
    fs.mkdirSync(weirdDir, { mode: 0o700 });
    fs.chmodSync(weirdDir, 0o700);
    const dbPath = path.join(weirdDir, 'board #1?%20.db');

    const pool = createPool(`sqlite:${dbPath}`);
    t.after(() => pool.end());
    await migrate(pool);
    await pool.query("insert into projects (name) values ('alpha')");

    // Verify 0600 permissions on db and -wal sidecar
    assert.equal(fs.statSync(dbPath).mode & 0o777, 0o600);
    if (fs.existsSync(`${dbPath}-wal`)) {
      assert.equal(fs.statSync(`${dbPath}-wal`).mode & 0o777, 0o600);
    }

    // Health check through same opener (with regexp UDF registered) succeeds with userVersion = 2
    const health = openSqliteDbForHealthCheck(dbPath);
    assert.equal(health.ok, true);
    assert.equal(health.userVersion, 2);
    assert.match(health.instanceId, /^[0-9a-f-]{36}$/);

    // Plain object prototypes and null-safe LEFT JOIN bigint normalization
    const { rows } = await pool.query(
      `select p.id as proj_id, c.id as card_id
       from projects p left join cards c on c.project_id = p.id where p.name = 'alpha'`,
    );
    assert.equal(rows.length, 1);
    assert.equal(Object.getPrototypeOf(rows[0]), Object.prototype);
    assert.equal(typeof rows[0].proj_id, 'string');
    assert.equal(rows[0].card_id, null);

    // Reject open-mode directory (0755) with chmod 700 hint
    const openDir = path.join(base, 'open-755');
    fs.mkdirSync(openDir, { mode: 0o755 });
    fs.chmodSync(openDir, 0o755);
    assert.throws(() => createPool(`sqlite:${path.join(openDir, 'board.db')}`), /chmod 700/);

    // Reject symlink DB file
    const realFile = path.join(weirdDir, 'real.db');
    fs.writeFileSync(realFile, '', { mode: 0o600 });
    const symDb = path.join(weirdDir, 'sym.db');
    fs.symlinkSync(realFile, symDb);
    assert.throws(() => createPool(`sqlite:${symDb}`), /regular file \(not a symlink\)/);

    // Reject symlink parent directory
    const symDir = path.join(base, 'sym-dir');
    fs.symlinkSync(weirdDir, symDir);
    assert.throws(() => createPool(`sqlite:${path.join(symDir, 'x.db')}`), /real directory \(not a symlink\)/);
  });

  test('data-driven CHECK & regexp UDF constraints reject invalid schema inputs', async (t) => {
    const dir = tempDir('sqlite-checks');
    const pool = createPool(`sqlite:${path.join(dir, 'board.db')}`);
    t.after(() => pool.end());
    await migrate(pool);

    const { rows: [proj] } = await pool.query("insert into projects (name) values ('demo') returning id");

    const validHash = '0'.repeat(64);
    await pool.query(
      "insert into agents (id, label, kind, channel, token_sha256, created_by) values ('valid-bot', 'Valid', 'codex', 'pull', $1, 'admin')",
      ['a'.repeat(64)],
    );
    const invalidCases = [
      ['bad project slug (leading dash)', "insert into projects (name) values ('-bad')", []],
      ['bad project slug (space)', "insert into projects (name) values ('bad slug')", []],
      ['bad project slug (slash)', "insert into projects (name) values ('a/b')", []],
      ['bad card key (leading dash)', "insert into cards (project_id, key, title, state, version, updated_by) values ($1, '-bad', 't', 'todo', 1, 'owner')", [proj.id]],
      ['bad card state', "insert into cards (project_id, key, title, state, version, updated_by) values ($1, 'k1', 't', 'bogus', 1, 'owner')", [proj.id]],
      ['bad agent id (uppercase)', "insert into agents (id, label, kind, channel, token_sha256, created_by) values ('Bad_Agent', 'x', 'codex', 'pull', $1, 'admin')", [validHash]],
      ['bad agent kind', "insert into agents (id, label, kind, channel, token_sha256, created_by) values ('ok-bot0', 'x', 'BAD_KIND', 'pull', $1, 'admin')", [validHash]],
      ['bad agent channel', "insert into agents (id, label, kind, channel, token_sha256, created_by) values ('ok-bot1', 'x', 'codex', 'webhook', $1, 'admin')", [validHash]],
      ['bad route_bound_by', "insert into agents (id, label, kind, channel, route_bound_by, token_sha256, created_by) values ('ok-bot2', 'x', 'codex', 'pull', 'untrusted', $1, 'admin')", [validHash]],
      ['bad route_version 0', "insert into agents (id, label, kind, channel, route_version, token_sha256, created_by) values ('ok-bot3', 'x', 'codex', 'pull', 0, $1, 'admin')", [validHash]],
      ['bad token_sha256', "insert into agents (id, label, kind, channel, token_sha256, created_by) values ('ok-bot4', 'x', 'codex', 'pull', 'not-hex', 'admin')", []],
      ['bad message kind', "insert into messages (kind, agent_id, project_id, body) values ('invalid', 'valid-bot', $1, 'b')", [proj.id]],
      ['bad message receipt', "insert into messages (kind, agent_id, project_id, body, receipt) values ('task', 'valid-bot', $1, 'b', 'bogus')", [proj.id]],
      ['bad owner_tokens kind', "insert into owner_tokens (sha256, kind, expires_at) values ($1, 'bad', now())", [validHash]],
      ['bad owner_tokens sha256', "insert into owner_tokens (sha256, kind, expires_at) values ('not-hex', 'login', now())", []],
      ['bad board_meta uuid', "update board_meta set instance_id = 'not-a-uuid' where id = 1", []],
    ];

    for (const [label, sql, params] of invalidCases) {
      await assert.rejects(() => pool.query(sql, params), /CHECK constraint failed/, label);
    }

    // Verify 64-bit signed max (9223372036854775807) round-trips without precision loss
    const MAX_I64 = '9223372036854775807';
    await setNextSeq(pool, 'audit', MAX_I64);
    const { rows: [a] } = await pool.query("insert into audit (actor, action) values ('owner', 'max.test') returning id");
    assert.equal(a.id, MAX_I64);
  });

  test('concurrency races: non-tx reader isolation during tx(), parallel writes, parallel login, and busy -> 503', async (t) => {
    const dir = tempDir('sqlite-race');
    const dbPath = path.join(dir, 'board.db');
    const board = await startBoard({ DATABASE_URL: `sqlite:${dbPath}`, BOARD_SQLITE_SYNC: 'normal' });
    t.after(() => board.close());

    await board.project('app');
    const tokA = await board.addAgent('race-a');
    const tokB = await board.addAgent('race-b');

    // 1. Reader isolation: non-tx SELECT must not observe uncommitted row inside an async tx().
    let sawDirty = null;
    let releaseTx;
    const txEntered = new Promise((r) => { releaseTx = r; });
    let allowCommit;
    const holdCommit = new Promise((r) => { allowCommit = r; });

    const writerPromise = tx(board.pool, async (client) => {
      await client.query("insert into projects (name) values ('uncommitted-proj')");
      releaseTx();
      await holdCommit;
    });
    await txEntered;
    const readDuring = await board.pool.query("select name from projects where name = 'uncommitted-proj'");
    sawDirty = readDuring.rows.length > 0;
    allowCommit();
    await writerPromise;
    assert.equal(sawDirty, false, 'non-tx readerDb must never see uncommitted writes from in-flight tx');
    const readAfter = await board.pool.query("select name from projects where name = 'uncommitted-proj'");
    assert.equal(readAfter.rows.length, 1);

    // 2. Parallel write_card creation race: exactly 1 adopted, 1 stale-base.
    const [w1, w2] = await Promise.all([
      board.act(tokA, 'write_card', { project: 'app', key: 'race-card', base: null, title: 'From A', state: 'doing' }),
      board.act(tokB, 'write_card', { project: 'app', key: 'race-card', base: null, title: 'From B', state: 'doing' }),
    ]);
    assert.deepEqual([w1.status, w2.status].sort(), [200, 409]);

    // 3. Parallel consumeLoginLink race: exactly 1 succeeds (200), 1 fails (403).
    const link = await board.admin('POST', '/admin/login-links', {});
    const loginTok = new URL(link.data.url).hash.slice('#t='.length);
    const loginCall = () => fetch(`${board.base}/owner/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: loginTok }),
    }).then((r) => r.status);
    const loginStatuses = (await Promise.all([loginCall(), loginCall()])).sort();
    assert.deepEqual(loginStatuses, [200, 403]);

    // 4. SQLite BUSY on external EXCLUSIVE lock -> HTTP 503 (isDbDown)
    const busyDir = tempDir('sqlite-busy');
    const busyDbPath = path.join(busyDir, 'busy.db');
    const busyBoard = await startBoard({ DATABASE_URL: `sqlite:${busyDbPath}`, BOARD_SQLITE_SYNC: 'normal' });
    t.after(() => busyBoard.close());
    // Set short busy_timeout on the test pool via a fresh external EXCLUSIVE blocker, then attempt a write
    const blocker = new DatabaseSync(busyDbPath);
    t.after(() => { try { blocker.exec('rollback'); } catch {} try { blocker.close(); } catch {} });
    // Keep blocker holding EXCLUSIVE for slightly longer than busy_timeout would allow if busy_timeout were 0;
    // directly test isDbDown via a second pool with busy_timeout=10ms? Instead hold EXCLUSIVE while hitting /admin/projects with a short busy_timeout!
    await busyBoard.pool.exec('pragma busy_timeout = 50;');
    blocker.exec('begin exclusive');
    const res503 = await busyBoard.admin('POST', '/admin/projects', { name: 'blocked' });
    blocker.exec('rollback');
    assert.equal(res503.status, 503);
    assert.equal(res503.data.error, 'unavailable');
  });

  test('local-lock kernel exclusivity prevents double-acquire and releases immediately on release()', () => {
    const dir = tempDir('local-lock');
    const lockPath = path.join(dir, 'server.lock.db');
    assert.equal(probeLocalServerLock(lockPath).held, false);
    const lock = acquireLocalServerLock(lockPath);
    assert.equal(probeLocalServerLock(lockPath).held, true);
    assert.throws(() => acquireLocalServerLock(lockPath), /already held/);
    lock.release();
    assert.equal(probeLocalServerLock(lockPath).held, false);
  });
});

describe('Local zero-server mode: full zero-Docker CLI lifecycle and edge guards', () => {
  test('up with the public address written another way changes nothing', async (t) => {
    const home = tempDir('local-same-url');
    const boardHome = path.join(home, '.config', 'openboard');
    const env = cleanEnv({ HOME: home, BOARD_HOME: boardHome, BOARD_SERVICE_DIR: path.join(home, 'LaunchAgents'), BOARD_DOCKER: 'nonexistent-docker-binary' });
    const boardCmd = (args) => run(path.join(REPO, 'bin', 'board'), args, { cwd: home, env });
    t.after(() => boardCmd(['down', '--force']).catch(() => {}));

    const port = await freePort();
    const first = await boardCmd(['up', '--port', String(port), '--public-url', 'https://board.example.com']);
    assert.equal(first.code, 0, first.all);
    const saved = fs.readFileSync(path.join(boardHome, 'local.env'), 'utf8');
    const again = await boardCmd(['up', '--public-url', 'https://Board.Example.com:443/']);
    assert.equal(again.code, 0, again.all);
    assert.match(again.out, /already running/);
    assert.equal(fs.readFileSync(path.join(boardHome, 'local.env'), 'utf8'), saved);
    // Another path is another address, and a running board still has to be stopped for it.
    const other = await boardCmd(['up', '--public-url', 'https://board.example.com/team']);
    assert.equal(other.code, 2, other.all);
    assert.match(other.err, /Stop it with/);
  });
  test('down stops a board holding a connection that never sent a request, and frees its lock', { timeout: 30000 }, async (t) => {
    const home = tempDir('local-spare');
    const boardHome = path.join(home, '.config', 'openboard');
    const env = cleanEnv({ HOME: home, BOARD_HOME: boardHome, BOARD_SERVICE_DIR: path.join(home, 'LaunchAgents'), BOARD_DOCKER: 'nonexistent-docker-binary' });
    const boardCmd = (args) => run(path.join(REPO, 'bin', 'board'), args, { cwd: home, env });
    t.after(() => boardCmd(['down', '--force']).catch(() => {}));
    const port = await freePort();
    const up = await boardCmd(['up', '--port', String(port)]);
    assert.equal(up.code, 0, up.all);

    // A browser connects ahead of need and may never send anything.
    const spare = net.connect(port, '127.0.0.1');
    spare.on('error', () => {});
    t.after(() => spare.destroy());
    await once(spare, 'connect');
    // Once a later connection is answered, the server holds the spare one.
    await (await fetch(`http://127.0.0.1:${port}/healthz`)).text();

    const down = await boardCmd(['down']);
    assert.equal(down.code, 0, down.all);
    assert.equal(probeLocalServerLock(path.join(boardHome, 'server.lock.db')).held, false);
  });
  test('full zero-Docker lifecycle: detect -> up -> idempotent -> port update -> status -> doctor -> agent/cards -> service -> down -> uninstall (Residue: 0)', async (t) => {
    const home = tempDir('local-home');
    fs.mkdirSync(path.join(home, '.Trash'), { mode: 0o700 });
    const boardHome = path.join(home, '.config', 'openboard');
    const svcDir = path.join(home, 'LaunchAgents');
    const projDir = path.join(home, 'workspace');
    fs.mkdirSync(projDir, { recursive: true });
    fs.writeFileSync(path.join(projDir, 'AGENTS.md'), '# Project\n');

    const env = cleanEnv({
      HOME: home,
      BOARD_HOME: boardHome,
      BOARD_SERVICE_DIR: svcDir,
      BOARD_DOCKER: 'nonexistent-docker-binary',
      BOARD_SCAN_DIRS: home,
      BOARD_DETECT_APPS_DIR: path.join(home, 'no-apps'),
    });
    const boardCmd = (args, extra = {}) => run(path.join(REPO, 'bin', 'board'), args, { cwd: projDir, env: { ...env, ...extra } });

    t.after(async () => {
      if (fs.existsSync(path.join(boardHome, 'local.env'))) {
        await boardCmd(['down', '--force']).catch(() => {});
      }
    });

    // 1. Zero-write detect --json recommends local SQLite with no Docker installed
    const det = await boardCmd(['detect', '--json']);
    assert.equal(det.code, 0, det.all);
    const detJson = JSON.parse(det.out);
    assert.equal(detJson.docker, false);
    assert.equal(detJson.node24, true);
    assert.equal(detJson.local_sqlite_supported, true);
    assert.equal(detJson.detected_mode, 'none');
    assert.equal(detJson.recommended_mode, 'local');
    assert.equal(fs.existsSync(boardHome), false, 'detect must create zero files');

    // 2. First up on free port
    const port1 = await freePort();
    const up1 = await boardCmd(['up', '--port', String(port1)]);
    assert.equal(up1.code, 0, up1.all);
    assert.match(up1.out, /OpenBoard local server started/);
    assert.match(up1.out, /\/login#t=wbl_/);
    assert.equal(fs.statSync(path.join(boardHome, 'local.env')).mode & 0o777, 0o600);
    assert.equal(fs.statSync(path.join(boardHome, 'board.db')).mode & 0o777, 0o600);
    const keyBefore = fs.readFileSync(path.join(boardHome, 'local.env'), 'utf8');

    // 3. Idempotent rerun prints fresh link without overwriting local.env
    const up2 = await boardCmd(['up']);
    assert.equal(up2.code, 0, up2.all);
    assert.match(up2.out, /already running/);
    assert.match(up2.out, /\/login#t=wbl_/);
    assert.equal(fs.readFileSync(path.join(boardHome, 'local.env'), 'utf8'), keyBefore);

    // 4. Changing port while running is refused (exit 2)
    const port2 = await freePort();
    const upDiffRunning = await boardCmd(['up', '--port', String(port2)]);
    assert.equal(upDiffRunning.code, 2, upDiffRunning.all);
    assert.match(upDiffRunning.err, /Stop it with/);

    // 5. P2-B: when stopped AND zero agent manifests exist, changing port succeeds and preserves admin key
    const down1 = await boardCmd(['down']);
    assert.equal(down1.code, 0, down1.all);
    const upPort2 = await boardCmd(['up', '--port', String(port2)]);
    assert.equal(upPort2.code, 0, upPort2.all);
    assert.match(upPort2.out, new RegExp(`127\\.0\\.0\\.1:${port2}`));
    const envAfterPortChange = fs.readFileSync(path.join(boardHome, 'local.env'), 'utf8');
    const extractKey = (s) => /^BOARD_ADMIN_KEY=(.+)$/m.exec(s)?.[1];
    assert.equal(extractKey(envAfterPortChange), extractKey(keyBefore));

    // 6. status --json reports local-sqlite running & healthy, zero secrets
    const st = await boardCmd(['status', '--json']);
    assert.equal(st.code, 0, st.all);
    const stJson = JSON.parse(st.out);
    assert.equal(stJson.mode, 'local-sqlite');
    assert.equal(stJson.running, true);
    assert.equal(stJson.healthy, true);
    assert.equal(stJson.port, port2);
    assert.ok(stJson.pid > 1);
    assert.equal(st.out.includes(extractKey(keyBefore)), false, 'status must never leak admin key');

    // 7. doctor succeeds with zero Docker
    const doc = await boardCmd(['doctor']);
    assert.equal(doc.code, 0, doc.all);
    assert.match(doc.out, /ok\s+Node v/);
    assert.match(doc.out, /ok\s+SQLite database healthy/);
    assert.match(doc.out, /ok\s+local server is running and healthy/);

    // 8. End-to-end agent add -> card write/read -> ask -> reply -> replies -> ack
    const add = await boardCmd(['agent', 'add', 'local-bot', '--preset', 'codex']);
    assert.equal(add.code, 0, add.all);
    const write = await boardCmd(['--as', 'local-bot', 'card', 'write', 'general', 'c1', '--base', 'new', '--title', 'Zero server card', '--state', 'doing']);
    assert.equal(write.code, 0, write.all);
    assert.equal(JSON.parse(write.out).status, 'adopted');
    const read = await boardCmd(['--as', 'local-bot', 'card', 'read', 'general', 'c1']);
    assert.equal(read.code, 0, read.all);
    assert.equal(JSON.parse(read.out).card.title, 'Zero server card');

    const ask = await boardCmd(['--as', 'local-bot', 'ask', 'general', 'Ship local mode?', '--option', 'Yes', '--option', 'Wait']);
    assert.equal(ask.code, 0, ask.all);
    const qId = JSON.parse(ask.out).question.id_str;
    const rep = await boardCmd(['reply', qId, '--option', 'Yes']);
    assert.equal(rep.code, 0, rep.all);
    const replies = await boardCmd(['--as', 'local-bot', 'replies']);
    assert.equal(replies.code, 0, replies.all);
    const repId = JSON.parse(replies.out).replies[0].reply_id_str;
    const ack = await boardCmd(['--as', 'local-bot', 'ack', repId]);
    assert.equal(ack.code, 0, ack.all);

    // 9. P2-B: changing port when agent manifests exist is refused even when stopped
    assert.equal((await boardCmd(['down'])).code, 0);
    const port3 = await freePort();
    const upBlockedByAgent = await boardCmd(['up', '--port', String(port3)]);
    assert.equal(upBlockedByAgent.code, 2, upBlockedByAgent.all);
    assert.match(upBlockedByAgent.err, /while agents are installed/);
    assert.equal((await boardCmd(['up'])).code, 0);

    // 10. service install (--no-load), verify no secret in plist, status, uninstall
    const svcInst = await boardCmd(['service', 'install', '--type', 'launchd', '--no-load']);
    assert.equal(svcInst.code, 0, svcInst.all);
    const plistPath = path.join(svcDir, 'io.openboard.server.plist');
    assert.equal(fs.existsSync(plistPath), true);
    const plistText = fs.readFileSync(plistPath, 'utf8');
    assert.match(plistText, /BOARD_LOCAL_ENV/);
    assert.equal(plistText.includes(extractKey(keyBefore)), false, 'plist must never embed admin key');

    const svcStat = await boardCmd(['service', 'status', '--json']);
    assert.equal(svcStat.code, 0, svcStat.all);
    assert.equal(JSON.parse(svcStat.out).service_type, 'launchd');

    // 11. Full local uninstall stops server, removes service plist, undoes agent, proves Residue: 0
    const uninst = await boardCmd(['uninstall']);
    assert.equal(uninst.code, 0, uninst.all);
    assert.match(uninst.out, /Residue: 0/);
    assert.equal(fs.existsSync(boardHome), false);
    assert.equal(fs.existsSync(plistPath), false);
    assert.equal(fs.readFileSync(path.join(projDir, 'AGENTS.md'), 'utf8'), '# Project\n');
  });

  test('P2-A, P2-B, P2-C, P2-E, P3-14: local mode skips Docker, busy first port leaves no local.env, bare clone without node_modules works, conflict recovery & _npx refusal', async (t) => {
    // 1. P2-B: busy port on first `up` fails closed BEFORE creating local.env
    const busyHome = tempDir('busy-first');
    const busyBoardHome = path.join(busyHome, '.config', 'openboard');
    const blocker = net.createServer();
    await new Promise((r) => blocker.listen(0, '127.0.0.1', r));
    t.after(() => new Promise((r) => blocker.close(r)));
    const takenPort = blocker.address().port;
    const busyUp = await run(path.join(REPO, 'bin', 'board'), ['up', '--port', String(takenPort)], {
      cwd: busyHome,
      env: cleanEnv({ HOME: busyHome, BOARD_HOME: busyBoardHome, BOARD_DOCKER: 'nonexistent-docker-binary' }),
    });
    assert.equal(busyUp.code, 2, busyUp.all);
    assert.equal(fs.existsSync(path.join(busyBoardHome, 'local.env')), false, 'must not write local.env when port is busy');

    // 2. P2-A: Docker CLI installed, daemon unreachable (FAKE_DOCKER_FAIL_QUERIES=1) -> succeeds silently
    const p2aHome = tempDir('p2a-home');
    fs.mkdirSync(path.join(p2aHome, '.Trash'), { mode: 0o700 });
    const p2aBoardHome = path.join(p2aHome, '.config', 'openboard');
    const p2aPort = await freePort();
    const p2aEnv = cleanEnv({
      HOME: p2aHome,
      BOARD_HOME: p2aBoardHome,
      BOARD_DOCKER: path.join(REPO, 'test', 'fake-docker.js'),
      FAKE_DOCKER_FAIL_QUERIES: '1',
      FAKE_DOCKER_LOG: path.join(p2aHome, 'docker.log'),
      BOARD_SCAN_DIRS: p2aHome,
    });
    t.after(async () => {
      if (fs.existsSync(path.join(p2aBoardHome, 'local.env'))) {
        await run(path.join(REPO, 'bin', 'board'), ['down', '--force'], { cwd: p2aHome, env: p2aEnv }).catch(() => {});
      }
    });
    const p2aUp = await run(path.join(REPO, 'bin', 'board'), ['up', '--port', String(p2aPort)], { cwd: p2aHome, env: p2aEnv });
    assert.equal(p2aUp.code, 0, p2aUp.all);
    assert.doesNotMatch(p2aUp.err, /warning: Docker/i);
    assert.equal(fs.existsSync(p2aEnv.FAKE_DOCKER_LOG), false);
    const p2aUninst = await run(path.join(REPO, 'bin', 'board'), ['uninstall'], { cwd: p2aHome, env: p2aEnv });
    assert.equal(p2aUninst.code, 0, p2aUninst.all);
    assert.match(p2aUninst.out, /Residue: 0/);

    // 3. P2-C: bare git clone with ZERO node_modules boots local SQLite mode cleanly!
    const bareCheckout = tempDir('bare-clone');
    for (const item of ['bin', 'src', 'public', 'schema-sqlite.sql', 'package.json']) {
      fs.cpSync(path.join(REPO, item), path.join(bareCheckout, item), { recursive: true });
    }
    assert.equal(fs.existsSync(path.join(bareCheckout, 'node_modules')), false);
    const bareHome = tempDir('bare-home');
    fs.mkdirSync(path.join(bareHome, '.Trash'), { mode: 0o700 });
    const bareBoardHome = path.join(bareHome, '.config', 'openboard');
    const barePort = await freePort();
    const bareEnv = cleanEnv({
      HOME: bareHome,
      BOARD_HOME: bareBoardHome,
      BOARD_DOCKER: 'nonexistent-docker-binary',
      BOARD_SCAN_DIRS: bareHome,
    });
    t.after(async () => {
      if (fs.existsSync(path.join(bareBoardHome, 'local.env'))) {
        await run(path.join(bareCheckout, 'bin', 'board'), ['down', '--force'], { cwd: bareCheckout, env: bareEnv }).catch(() => {});
      }
    });
    const bareUp = await run(path.join(bareCheckout, 'bin', 'board'), ['up', '--port', String(barePort)], { cwd: bareCheckout, env: bareEnv });
    assert.equal(bareUp.code, 0, bareUp.all);
    const bareDoc = await run(path.join(bareCheckout, 'bin', 'board'), ['doctor'], { cwd: bareCheckout, env: bareEnv });
    assert.equal(bareDoc.code, 0, bareDoc.all);
    const bareUninst = await run(path.join(bareCheckout, 'bin', 'board'), ['uninstall'], { cwd: bareCheckout, env: bareEnv });
    assert.equal(bareUninst.code, 0, bareUninst.all);
    assert.match(bareUninst.out, /Residue: 0/);

    // 4. P2-E: mode conflict guards & recovery by moving unused settings aside
    const confCheckout = tempDir('conf-checkout');
    for (const item of ['bin', 'src', 'public', 'schema-sqlite.sql', 'package.json', 'docker-compose.yml', 'Dockerfile']) {
      fs.cpSync(path.join(REPO, item), path.join(confCheckout, item), { recursive: true });
    }
    const confHome = tempDir('conf-home');
    fs.mkdirSync(path.join(confHome, '.Trash'), { mode: 0o700 });
    const confBoardHome = path.join(confHome, '.config', 'openboard');
    const confPort = await freePort();
    const confEnv = cleanEnv({
      HOME: confHome,
      BOARD_HOME: confBoardHome,
      BOARD_DOCKER: path.join(REPO, 'test', 'fake-docker.js'),
      BOARD_SCAN_DIRS: confHome,
    });
    t.after(async () => {
      if (fs.existsSync(path.join(confBoardHome, 'local.env'))) {
        await run(path.join(confCheckout, 'bin', 'board'), ['down', '--force'], { cwd: confCheckout, env: confEnv }).catch(() => {});
      }
    });
    assert.equal((await run(path.join(confCheckout, 'bin', 'board'), ['up', '--port', String(confPort)], { cwd: confCheckout, env: confEnv })).code, 0);
    // setup refuses when local.env exists
    const blockedSetup = await run(path.join(confCheckout, 'bin', 'board'), ['setup'], { cwd: confCheckout, env: confEnv });
    assert.equal(blockedSetup.code, 2, blockedSetup.all);
    assert.match(blockedSetup.err, /local SQLite mode is already configured/);

    // Simulate conflict by writing checkout .env while local.env exists
    const confDotenv = path.join(confCheckout, '.env');
    fs.writeFileSync(confDotenv, 'BOARD_PORT=8080\n', { mode: 0o600 });
    const confStatus = await run(path.join(confCheckout, 'bin', 'board'), ['status', '--json'], { cwd: confCheckout, env: confEnv });
    assert.equal(confStatus.code, 2, confStatus.all);
    assert.equal(JSON.parse(confStatus.out).mode, 'conflict');
    for (const args of [['uninstall'], ['uninstall', '--local'], ['uninstall', '--docker']]) {
      const r = await run(path.join(confCheckout, 'bin', 'board'), args, { cwd: confCheckout, env: confEnv });
      assert.equal(r.code, 2, r.all);
      assert.match(r.err, /mode conflict/);
      assert.equal(fs.existsSync(path.join(confBoardHome, 'local.env')), true);
      assert.equal(fs.existsSync(confDotenv), true);
    }
    // Moving the unused Docker .env aside resolves the conflict; single-mode uninstall then works
    const movedDotenv = path.join(confHome, 'saved.env');
    fs.renameSync(confDotenv, movedDotenv);
    const confLocalUninst = await run(path.join(confCheckout, 'bin', 'board'), ['uninstall', '--local'], { cwd: confCheckout, env: confEnv });
    assert.equal(confLocalUninst.code, 0, confLocalUninst.all);
    assert.equal(fs.existsSync(path.join(confBoardHome, 'local.env')), false);
    assert.equal(fs.existsSync(movedDotenv), true);

    // 5. Legacy pre-rename workboard-core dir blocks local `up`
    const legHome = tempDir('leg-home');
    fs.mkdirSync(path.join(legHome, '.config', 'workboard-core'), { recursive: true });
    const legUp = await run(path.join(REPO, 'bin', 'board'), ['up', '--port', String(await freePort())], {
      cwd: legHome,
      env: cleanEnv({ HOME: legHome, BOARD_DOCKER: 'nonexistent-docker-binary' }),
    });
    assert.equal(legUp.code, 2, legUp.all);
    assert.match(legUp.err, /pre-rename workboard-core install/);

    // 6. P3-14: _npx root refuses detached `up`, `service install`, and `agent add`
    const npxHome = tempDir('npx-home');
    const npxEnv = cleanEnv({
      HOME: npxHome,
      BOARD_HOME: path.join(npxHome, '.config', 'openboard'),
      BOARD_ROOT: '/tmp/npm-cache/_npx/12345/node_modules/openboard-ai',
      BOARD_DOCKER: 'nonexistent-docker-binary',
    });
    const npxUp = await run(process.execPath, [path.join(REPO, 'src', 'cli.js'), 'up'], { cwd: npxHome, env: npxEnv });
    assert.equal(npxUp.code, 2, npxUp.all);
    assert.match(npxUp.err, /npm install -g openboard-ai/);
    const npxAgent = await run(process.execPath, [path.join(REPO, 'src', 'cli.js'), 'agent', 'add', 'bot', '--preset', 'codex'], { cwd: npxHome, env: npxEnv });
    assert.equal(npxAgent.code, 2, npxAgent.all);
    assert.match(npxAgent.err, /npm install -g openboard-ai/);
  });

  test('concurrent `board up` race converges on a single local.env, single key, and single server', async (t) => {
    const home = tempDir('race-up');
    fs.mkdirSync(path.join(home, '.Trash'), { mode: 0o700 });
    const boardHome = path.join(home, '.config', 'openboard');
    const port = await freePort();
    const env = cleanEnv({
      HOME: home,
      BOARD_HOME: boardHome,
      BOARD_DOCKER: 'nonexistent-docker-binary',
      BOARD_SCAN_DIRS: home,
    });
    t.after(async () => {
      if (fs.existsSync(path.join(boardHome, 'local.env'))) {
        await run(path.join(REPO, 'bin', 'board'), ['down', '--force'], { cwd: home, env }).catch(() => {});
      }
    });

    const [r1, r2] = await Promise.all([
      run(path.join(REPO, 'bin', 'board'), ['up', '--port', String(port)], { cwd: home, env }),
      run(path.join(REPO, 'bin', 'board'), ['up', '--port', String(port)], { cwd: home, env }),
    ]);
    const readLog = () => {
      try { return fs.readFileSync(path.join(boardHome, 'server.log'), 'utf8'); } catch { return '(no log)'; }
    };
    assert.equal(r1.code, 0, `r1 failed: ${r1.all}\nLOG:\n${readLog()}`);
    assert.equal(r2.code, 0, `r2 failed: ${r2.all}\nLOG:\n${readLog()}`);

    const st = await run(path.join(REPO, 'bin', 'board'), ['status', '--json'], { cwd: home, env });
    assert.equal(st.code, 0, st.all);
    assert.equal(JSON.parse(st.out).healthy, true);

    const uninst = await run(path.join(REPO, 'bin', 'board'), ['uninstall'], { cwd: home, env });
    assert.equal(uninst.code, 0, uninst.all);
    assert.match(uninst.out, /Residue: 0/);
  });

  for (const fault of ['missing', 'move', 'copy', 'sidecar']) {
    test(`archive stops without deleting the database on ${fault}`, (t) => {
      const home = tempDir('archive');
      if (fault !== 'missing') fs.mkdirSync(path.join(home, '.Trash'));
      const db = path.join(home, 'board.db');
      const writer = new DatabaseSync(db);
      writer.exec('create table sample(n integer); insert into sample values (1),(2)');
      writer.close();
      const rename = fs.renameSync;
      if (fault === 'sidecar') {
        const unlink = fs.unlinkSync;
        t.mock.method(fs, 'unlinkSync', (file) => {
          if (file === db + '-wal') throw Object.assign(new Error('locked'), { code: 'EBUSY' });
          return unlink(file);
        });
      } else if (fault !== 'missing') {
        t.mock.method(fs, 'renameSync', (src, dest) => {
          if (src === db) throw Object.assign(new Error('move failed'), { code: fault === 'copy' ? 'EXDEV' : 'ENOSPC' });
          return rename(src, dest);
        });
        if (fault === 'copy') {
          const read = fs.readFileSync;
          t.mock.method(fs, 'readFileSync', (file, ...args) => {
            if (file === db) throw new Error('copy failed');
            return read(file, ...args);
          });
        }
      }
      const result = cleanupLocalFiles({ home, env: { HOME: home }, platform: fault === 'copy' ? 'linux' : 'darwin' });
      assert.equal(result.ok, false);
      assert.equal(result.deletedDbPath, null);
      if (fault === 'sidecar') {
        assert.equal(fs.existsSync(db), false);
        assert.ok(fs.existsSync(result.trashedTo));
        assert.match(result.note, /-wal.*locked/);
      } else {
        assert.equal(fs.existsSync(db), true);
        assert.equal(result.trashedTo, null);
        assert.ok(result.note.includes(db), result.note);
        assert.doesNotMatch(result.note, /permanently deleted/i);
      }
    });
  }

  test('a failed move to Trash is reported by error code only and leaves the database intact', (t) => {
    const rename = fs.renameSync;
    for (const [code, shown] of [['EACCES', 'EACCES'], [undefined, 'unknown error'], ['do not show', 'unknown error']]) {
      const home = tempDir('trash-reason');
      fs.mkdirSync(path.join(home, '.Trash'));
      const db = path.join(home, 'board.db');
      new DatabaseSync(db).close();
      const mocked = t.mock.method(fs, 'renameSync', (src, dest) => {
        if (src === db) throw Object.assign(new Error('private detail'), { code });
        return rename(src, dest);
      });
      const result = cleanupLocalFiles({ home, env: { HOME: home }, platform: 'darwin' });
      mocked.mock.restore();
      assert.equal(result.ok, false, result.note);
      assert.equal(result.deletedDbPath, null);
      assert.equal(result.trashedTo, null);
      assert.equal(fs.existsSync(db), true);
      assert.match(result.note, new RegExp(`Could not move database to Trash \\(${shown}\\)`));
      assert.ok(result.note.includes(db), result.note);
      assert.doesNotMatch(result.note, /private detail|do not show|permanently deleted/i);
    }
  });

  test('archive stops before removing agents when WAL is busy and retry preserves all records', async () => {
    const home = tempDir('busy-archive');
    const root = path.join(home, 'data');
    fs.mkdirSync(path.join(home, '.Trash'));
    fs.mkdirSync(path.join(root, 'agents'), { recursive: true });
    const db = path.join(root, 'board.db');
    const settings = path.join(root, 'local.env');
    fs.writeFileSync(settings, `MODE=local-sqlite\nDATABASE_URL=sqlite:${db}\n`, { mode: 0o600 });
    const env = cleanEnv({ HOME: home, BOARD_HOME: root, BOARD_SCAN_DIRS: home });
    const uninstall = (...args) => run(path.join(REPO, 'bin', 'board'), ['uninstall', '--local', ...args], { cwd: home, env });
    saveManifest(root, newManifest('sample-agent', env));
    const writer = new DatabaseSync(db);
    writer.exec('pragma journal_mode=wal; create table sample(n integer); insert into sample values (1),(2)');
    const reader = new DatabaseSync(db);
    reader.exec('begin; select * from sample');
    writer.exec('insert into sample values (3),(4),(5)');
    writer.close();
    const stopped = await uninstall();
    const kept = [db, db + '-wal', settings, manifestPath(root, 'sample-agent')].every((file) => fs.existsSync(file));
    reader.close();
    assert.ok(kept);
    assert.notEqual(stopped.code, 0);
    assert.match(stopped.all, /close.*retry/i);
    const again = await uninstall('--json');
    assert.equal(again.code, 0, again.all);
    const result = JSON.parse(again.out);
    assert.equal(result.deletedDbPath, null);
    const recovered = new DatabaseSync(result.trashedTo, { readOnly: true });
    try {
      assert.deepEqual(recovered.prepare('select n from sample order by n').all().map((r) => r.n), [1, 2, 3, 4, 5]);
    } finally { recovered.close(); }
  });

  test('archive stops without deleting the database in text and JSON when Trash is unavailable', async () => {
    for (const args of [[], ['--json']]) {
      const home = tempDir('missing-trash');
      const root = path.join(home, 'data');
      fs.mkdirSync(root);
      const db = path.join(root, 'board.db');
      new DatabaseSync(db).close();
      const settings = path.join(root, 'local.env');
      fs.writeFileSync(settings, `MODE=local-sqlite\nDATABASE_URL=sqlite:${db}\n`, { mode: 0o600 });
      const env = cleanEnv({ HOME: home, BOARD_HOME: root, BOARD_SCAN_DIRS: home, XDG_DATA_HOME: path.join(home, 'blocked') });
      fs.writeFileSync(env.XDG_DATA_HOME, 'unavailable');
      const result = await run(path.join(REPO, 'bin', 'board'), ['uninstall', '--local', ...args], { cwd: home, env });
      assert.notEqual(result.code, 0, result.all);
      assert.doesNotMatch(result.all, /permanently deleted/i);
      assert.equal(fs.existsSync(db), true);
      assert.equal(fs.existsSync(settings), true);
      if (args.length) {
        const report = JSON.parse(result.out);
        assert.equal(report.ok, false);
        assert.equal(report.deletedDbPath, null);
        assert.equal(report.trashedTo, null);
        assert.ok(report.note.includes(db), report.note);
      } else {
        assert.ok(result.out.includes(db), result.all);
      }
    }
  });

  test('R1 regressions: shell DATABASE_URL cannot hijack local up, SIGKILL + uninstall checkpoints WAL into recoverable Trash DB, BOARD_SQLITE_SYNC propagates, stale PID refused, systemd quoted', async (t) => {
    // 1. BOARD_SQLITE_SYNC propagation (default FULL=2 vs normal=1)
    const syncDir = tempDir('sync-mode');
    const fullPool = createPool(`sqlite:${path.join(syncDir, 'full.db')}`);
    t.after(() => fullPool.end());
    assert.equal((await fullPool.query('pragma synchronous')).rows[0].synchronous, 2);
    const normBoard = await startBoard({ DATABASE_URL: `sqlite:${path.join(syncDir, 'norm.db')}`, BOARD_SQLITE_SYNC: 'normal' });
    t.after(() => normBoard.close());
    assert.equal((await normBoard.pool.query('pragma synchronous')).rows[0].synchronous, 1);

    // 2. Ambient shell DATABASE_URL must NOT redirect `board up`, and SIGKILL + uninstall must leave a recoverable DB in the platform Trash
    const home = tempDir('r1-reg-home');
    // cleanEnv omits XDG_DATA_HOME, so Linux uses the default under the fixture HOME.
    const trashDir = process.platform === 'darwin'
      ? path.join(home, '.Trash')
      : path.join(home, '.local', 'share', 'Trash', 'files');
    if (process.platform === 'darwin') fs.mkdirSync(trashDir, { mode: 0o700 });
    const boardHome = path.join(home, '.config', 'openboard');
    const wrongDb = path.join(home, 'wrong-shell.db');
    const svcDir = path.join(home, 'systemd dir with space');
    const port = await freePort();
    const env = cleanEnv({
      HOME: home,
      BOARD_HOME: boardHome,
      BOARD_SERVICE_DIR: svcDir,
      BOARD_DOCKER: 'nonexistent-docker-binary',
      BOARD_SCAN_DIRS: home,
      DATABASE_URL: `sqlite:${wrongDb}`,
      BOARD_PORT: '19999',
    });
    const boardCmd = (args, extra = {}) => run(path.join(REPO, 'bin', 'board'), args, { cwd: home, env: { ...env, ...extra } });

    t.after(async () => {
      if (fs.existsSync(path.join(boardHome, 'local.env'))) {
        await boardCmd(['down', '--force']).catch(() => {});
      }
    });

    const up = await boardCmd(['up', '--port', String(port)]);
    assert.equal(up.code, 0, up.all);
    assert.equal(fs.existsSync(wrongDb), false, 'ambient shell DATABASE_URL must never be touched by board up');
    assert.equal(fs.existsSync(path.join(boardHome, 'board.db')), true);

    // Verify systemd unit quoting with space in path
    const svcRes = await boardCmd(['service', 'install', '--type', 'systemd', '--no-load']);
    assert.equal(svcRes.code, 0, svcRes.all);
    const unitText = fs.readFileSync(path.join(svcDir, 'openboard-server.service'), 'utf8');
    assert.match(unitText, /Environment="BOARD_HOME=.*"/);
    assert.match(unitText, /ExecStart=".*" ".*src\/server\.js"/);

    // Write real project + card data through the live local server
    const add = await boardCmd(['agent', 'add', 'crash-bot', '--preset', 'generic']);
    assert.equal(add.code, 0, add.all);
    const wr = await boardCmd(['--as', 'crash-bot', 'card', 'write', 'general', 'wal-card', '--base', 'new', '--title', 'Survives SIGKILL', '--state', 'doing']);
    assert.equal(wr.code, 0, wr.all);

    // Verify `down` refuses to signal a non-OpenBoard PID overwritten into server.pid
    const realPid = Number(fs.readFileSync(path.join(boardHome, 'server.pid'), 'utf8').trim());
    const sleeper = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    t.after(() => { try { sleeper.kill('SIGKILL'); } catch {} });
    fs.writeFileSync(path.join(boardHome, 'server.pid'), `${sleeper.pid}\n`, { mode: 0o600 });
    const badDown = await boardCmd(['down']);
    assert.equal(badDown.code, 1, badDown.all);
    assert.match(badDown.err, /does not appear to be an OpenBoard server/);
    assert.equal(isPidAlive(sleeper.pid), true, 'down must NEVER kill an unrelated process');
    sleeper.kill('SIGKILL');
    fs.writeFileSync(path.join(boardHome, 'server.pid'), `${realPid}\n`, { mode: 0o600 });

    // Crash the local server with SIGKILL so recent writes remain uncheckpointed in WAL, then uninstall
    process.kill(realPid, 'SIGKILL');
    await new Promise((r) => setTimeout(r, 150));
    const uninst = await boardCmd(['uninstall']);
    assert.equal(uninst.code, 0, uninst.all);
    assert.match(uninst.out, /moved database to Trash:/);
    assert.match(uninst.out, /Residue: 0/);

    const trashedFiles = fs.readdirSync(trashDir).filter((f) => f.endsWith('.db'));
    assert.equal(trashedFiles.length, 1, 'expected one trashed .db file');
    const recoveredDb = new DatabaseSync(path.join(trashDir, trashedFiles[0]), { readOnly: true });
    t.after(() => recoveredDb.close());
    registerSqliteFunctions(recoveredDb, () => new Date().toISOString());
    const cardRow = recoveredDb.prepare("select title, state from cards where key = 'wal-card'").get();
    assert.equal(cardRow?.title, 'Survives SIGKILL');
    assert.equal(cardRow?.state, 'doing');
  });

  test('PG-only regression: lazy PG pool handles idle backend termination without crashing and reconnects', { skip: !process.env.WBCORE_TEST_PG ? 'PostgreSQL-only pool error test' : false }, async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    const { rows: [pidRow] } = await board.pool.query('select pg_backend_pid() as pid');
    assert.ok(pidRow?.pid);
    // Terminate the idle pool client from a separate pg client; process must NOT crash with Unhandled 'error' event.
    const { default: pg } = await import('pg');
    const killer = new pg.Client({ connectionString: board.config.databaseUrl });
    await killer.connect();
    try {
      await killer.query('select pg_terminate_backend($1)', [pidRow.pid]);
    } finally {
      await killer.end();
    }
    await new Promise((r) => setTimeout(r, 100));
    // Next query auto-reconnects cleanly.
    const after = await board.pool.query('select 1 as ok');
    assert.equal(after.rows[0].ok, 1);
  });
});

test('local uninstall retries residual cleanup without archiving twice', async () => {
  const home = tempDir('resume-cleanup'), root = path.join(home, 'data');
  fs.mkdirSync(path.join(home, '.Trash'));
  fs.mkdirSync(root);
  const db = path.join(root, 'board.db'), settings = path.join(root, 'local.env');
  new DatabaseSync(db).close();
  fs.writeFileSync(settings, `MODE=local-sqlite\nDATABASE_URL=sqlite:${db}\n`, { mode: 0o600 });
  const env = cleanEnv({ HOME: home, BOARD_HOME: root, BOARD_SCAN_DIRS: home });
  const runCleanup = () => run(path.join(REPO, 'bin', 'board'), ['uninstall', '--local', '--json'], { cwd: home, env });
  const blocker = path.join(root, 'server.log');
  fs.mkdirSync(blocker);
  const first = await runCleanup();
  assert.notEqual(first.code, 0);
  const archive = JSON.parse(first.out).trashedTo;
  assert.ok(archive && fs.existsSync(archive));
  assert.equal(fs.existsSync(settings), true);
  fs.rmdirSync(blocker);
  const retry = await runCleanup();
  assert.equal(retry.code, 0, retry.all);
  assert.equal(JSON.parse(retry.out).trashedTo, null);
  assert.equal(fs.existsSync(archive), true);
  assert.equal(fs.existsSync(settings), false);
});
