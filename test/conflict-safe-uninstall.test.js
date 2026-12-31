// Mode conflict protection, Docker .env verification, and local uninstall safety on ordinary installations.
// All paths, HOME, Trash, service directories and Docker calls use isolated temp fixtures.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { cleanupLocalFiles, localUp } from '../src/local-server.js';
import { REPO, freePort, run, tempDir } from './helpers.js';

const BOARD = path.join(REPO, 'bin', 'board');
const FAKE_DOCKER = path.join(REPO, 'test', 'fake-docker.js');

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of [
    'BOARD_HOME', 'BOARD_ROOT', 'BOARD_URL', 'BOARD_LOCAL_URL', 'BOARD_PUBLIC_URL',
    'BOARD_ADMIN_KEY', 'BOARD_AGENT', 'BOARD_PORT', 'BOARD_TZ', 'BOARD_DB_VOLUME',
    'BOARD_DOCKER', 'BOARD_USE_DOCKER', 'BOARD_SERVICE_DIR', 'BOARD_SCAN_DIRS',
    'BOARD_WORKSPACE', 'BOARD_DESKTOP_HOME', 'BOARD_CUSTOM_DIR', 'DATABASE_URL',
    'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'COMPOSE_PROJECT_NAME',
  ]) delete env[k];
  return { ...env, ...extra };
}

function copyCheckout(dest) {
  for (const item of ['bin', 'src', 'public', 'schema-sqlite.sql', 'package.json', 'docker-compose.yml', 'Dockerfile']) {
    fs.cpSync(path.join(REPO, item), path.join(dest, item), { recursive: true });
  }
  return path.join(dest, 'bin', 'board');
}

function createFakeTrash(home, dataDir) {
  const target = process.platform === 'darwin'
    ? path.join(home, '.Trash')
    : path.join(dataDir, 'Trash', 'files');
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  if (process.platform !== 'darwin') {
    fs.mkdirSync(path.join(dataDir, 'Trash', 'info'), { recursive: true, mode: 0o700 });
  }
  return target;
}

function archivedDbFiles(trashDir) {
  if (!fs.existsSync(trashDir)) return [];
  return fs.readdirSync(trashDir).filter((f) => f.endsWith('.db'));
}

test('mode conflict refuses uninstall, tells user to stop first and rename unused settings in place, with no backup commands', async () => {
  const dir = fs.realpathSync(tempDir('conflict-refuse'));
  const checkout = path.join(dir, 'checkout');
  const otherDockerCheckout = path.join(dir, 'other-docker');
  const otherDisk = path.join(dir, 'other-disk');
  const boardBin = copyCheckout(checkout);
  fs.mkdirSync(otherDockerCheckout, { recursive: true, mode: 0o700 });
  fs.mkdirSync(otherDisk, { recursive: true, mode: 0o700 });

  const home = path.join(dir, 'home');
  const boardHome = path.join(home, '.config', 'openboard');
  const xdgData = path.join(dir, 'xdg-data');
  const dockerLog = path.join(dir, 'docker.log');
  fs.mkdirSync(boardHome, { recursive: true, mode: 0o700 });
  const trashDir = createFakeTrash(home, xdgData);

  const extDb = path.join(otherDisk, 'external-board.db');
  new DatabaseSync(extDb).close();
  const localEnv = path.join(boardHome, 'local.env');
  const installEnv = path.join(boardHome, 'install.env');
  const otherDotenv = path.join(otherDockerCheckout, '.env');
  fs.writeFileSync(localEnv, [
    'MODE=local-sqlite',
    `DATABASE_URL=sqlite:${extDb}`,
    'BOARD_ADMIN_KEY=wbm_testkey',
    'BOARD_PORT=18080',
    'BOARD_PUBLIC_URL=http://127.0.0.1:18080',
    '',
  ].join('\n'), { mode: 0o600 });
  fs.writeFileSync(otherDotenv, 'BOARD_PORT=8080\nBOARD_DB_VOLUME=custom_secret_vol\n', { mode: 0o600 });
  fs.writeFileSync(installEnv, `ENV_CREATED=yes\nENV_ROOT=${otherDockerCheckout}\n`, { mode: 0o600 });

  const env = cleanEnv({
    HOME: home,
    BOARD_HOME: boardHome,
    XDG_DATA_HOME: xdgData,
    BOARD_DOCKER: FAKE_DOCKER,
    FAKE_DOCKER_LOG: dockerLog,
    BOARD_SCAN_DIRS: home,
  });

  // 1. status, doctor, project list, up, setup, agent list: no backup commands, no copy DB, no volume guesses, stop before rename
  for (const [args, expectedCode] of [
    [['status'], 2],
    [['status', '--json'], 2],
    [['doctor'], 1],
    [['project', 'list'], 2],
    [['up'], 2],
    [['setup'], 2],
    [['agent', 'list'], 2],
  ]) {
    const r = await run(boardBin, args, { cwd: checkout, env });
    assert.equal(r.code, expectedCode, `${args.join(' ')}: ${r.all}`);
    assert.doesNotMatch(r.all, /board uninstall/i, `${args.join(' ')} must never suggest uninstall:\n${r.all}`);
    assert.doesNotMatch(r.all, /pg_dump|backup\.sql|back up|copy |docker compose stop/i, `${args.join(' ')} must not give backup/copy/docker-stop commands:\n${r.all}`);
    assert.doesNotMatch(r.all, /openboard_db-data|custom_secret_vol/, `${args.join(' ')} must not guess volume names:\n${r.all}`);
    assert.match(r.all, /do not uninstall/i, `${args.join(' ')} should warn not to uninstall:\n${r.all}`);
    assert.match(r.all, /same method and settings you normally use to start it/i, `${args.join(' ')} missing generic Docker stop wording:\n${r.all}`);
    assert.ok(r.all.includes(localEnv), `${args.join(' ')} missing local.env:\n${r.all}`);
    assert.ok(r.all.includes(extDb), `${args.join(' ')} missing external DB:\n${r.all}`);
    assert.ok(r.all.includes(otherDotenv), `${args.join(' ')} missing other checkout .env:\n${r.all}`);
    assert.ok(r.all.includes(installEnv), `${args.join(' ')} missing install.env:\n${r.all}`);
    assert.ok(r.all.includes(`${localEnv}.unused`), `${args.join(' ')} missing in-place rename hint:\n${r.all}`);
    assert.ok(r.all.includes(`${otherDotenv}.unused`), `${args.join(' ')} missing Docker .env rename hint:\n${r.all}`);
    const stopIdx = r.all.toLowerCase().indexOf('stop');
    const renameIdx = r.all.toLowerCase().indexOf('rename');
    assert.ok(stopIdx >= 0 && renameIdx > stopIdx, `${args.join(' ')} must instruct stopping before renaming:\n${r.all}`);
  }

  // 2. status without host Node 24 prints the same stop + rename guidance without backup advice, docker compose stop, or hardcoded .unused
  const noNode = await run(boardBin, ['status'], { cwd: checkout, env: { ...env, PATH: '/usr/bin:/bin' } });
  assert.equal(noNode.code, 2, noNode.all);
  assert.doesNotMatch(noNode.all, /board uninstall|pg_dump|back up|docker compose stop|\.unused/i, noNode.all);
  assert.match(noNode.all, /mode: conflict/i);
  assert.match(noNode.all, /do not uninstall/i);
  assert.match(noNode.all, /same method and settings you normally use to start it/i);
  assert.match(noNode.all, /name that does not already exist/i);

  // 3. Direct localUp() call refuses cleanly without backup commands
  await assert.rejects(() => localUp({ root: checkout, home: boardHome, env }), (err) => {
    assert.doesNotMatch(err.message, /board uninstall|pg_dump|back up/i);
    assert.ok(err.message.includes(extDb));
    assert.ok(err.message.includes(`${localEnv}.unused`));
    return true;
  });

  // 4. uninstall during mode conflict is ALWAYS refused regardless of flags
  for (const args of [
    ['uninstall'],
    ['uninstall', '--local'],
    ['uninstall', '--docker'],
    ['uninstall', '--local', '--force'],
    ['uninstall', '--docker', '--force'],
    ['uninstall', '--local', '--json'],
  ]) {
    const r = await run(boardBin, args, { cwd: checkout, env });
    assert.equal(r.code, 2, `${args.join(' ')}: ${r.all}`);
    assert.equal(r.out, '', `${args.join(' ')} stdout must stay empty`);
    assert.match(r.err, /nothing was changed/i);
    assert.doesNotMatch(r.err, /pg_dump|back up/i);
    assert.ok(r.err.includes(`${localEnv}.unused`), r.err);
    assert.ok(r.err.includes(`${otherDotenv}.unused`), r.err);
  }

  assert.equal(fs.existsSync(localEnv), true);
  assert.equal(fs.existsSync(extDb), true);
  assert.equal(fs.existsSync(otherDotenv), true);
  assert.equal(fs.existsSync(installEnv), true);
  assert.deepEqual(archivedDbFiles(trashDir), []);
  assert.equal(fs.existsSync(dockerLog), false);

  // 5. Existing .unused files must NOT be suggested as rename targets (pick .unused-2 / .unused-3 instead)
  fs.writeFileSync(`${otherDotenv}.unused`, 'OLD_DOCKER_ENV_KEEP=1\n', { mode: 0o600 });
  fs.writeFileSync(`${installEnv}.unused`, 'OLD_INSTALL_1=1\n', { mode: 0o600 });
  fs.writeFileSync(`${installEnv}.unused-2`, 'OLD_INSTALL_2=1\n', { mode: 0o600 });
  fs.writeFileSync(`${localEnv}.unused`, 'OLD_LOCAL_KEEP=1\n', { mode: 0o600 });
  const existingUnused = await run(boardBin, ['status'], { cwd: checkout, env });
  assert.equal(existingUnused.code, 2, existingUnused.all);
  assert.ok(existingUnused.all.includes(`${otherDotenv} -> ${otherDotenv}.unused-2`), existingUnused.all);
  assert.ok(existingUnused.all.includes(`${installEnv} -> ${installEnv}.unused-3`), existingUnused.all);
  assert.ok(existingUnused.all.includes(`${localEnv} -> ${localEnv}.unused-2`), existingUnused.all);
  fs.unlinkSync(`${otherDotenv}.unused`);
  fs.unlinkSync(`${installEnv}.unused`);
  fs.unlinkSync(`${installEnv}.unused-2`);
  fs.unlinkSync(`${localEnv}.unused`);

  // 6. Conflict with ONLY install.env (Docker .env missing) must NOT offer "Keep Docker PostgreSQL"; must explain restoring original .env
  fs.unlinkSync(otherDotenv);
  for (const args of [['status'], ['doctor'], ['up'], ['setup'], ['uninstall']]) {
    const r = await run(boardBin, args, { cwd: checkout, env });
    assert.notEqual(r.code, 0, `missing .env ${args.join(' ')}: ${r.all}`);
    assert.doesNotMatch(r.all, /Keep Docker PostgreSQL/i, `missing .env ${args.join(' ')} must not offer Keep Docker:\n${r.all}`);
    assert.ok(!r.all.includes(`${localEnv} ->`), `missing .env ${args.join(' ')} must not suggest renaming local.env:\n${r.all}`);
    assert.ok(r.all.includes(otherDotenv) && r.all.includes(otherDockerCheckout), `missing .env ${args.join(' ')} missing real dir/.env:\n${r.all}`);
    assert.match(r.all, /restore your original \.env/i, `missing .env ${args.join(' ')}:\n${r.all}`);
    assert.match(r.all, /do not create a new one/i, `missing .env ${args.join(' ')}:\n${r.all}`);
    assert.ok(r.all.includes(`${installEnv} -> ${installEnv}.unused`), `missing .env ${args.join(' ')} must still allow keeping SQLite:\n${r.all}`);
  }

  // 7. Renaming unused Docker install.env in place resolves the conflict; single local mode now works
  fs.renameSync(installEnv, `${installEnv}.unused`);
  const resolved = await run(boardBin, ['status', '--json'], { cwd: checkout, env });
  assert.equal(resolved.code, 0, resolved.all);
  assert.equal(JSON.parse(resolved.out).mode, 'local-sqlite');
});

test('same-port mode conflict: stopping first with down prevents stale SQLite from fooling Docker status', async (t) => {
  const dir = fs.realpathSync(tempDir('same-port-conflict'));
  const checkout = path.join(dir, 'checkout');
  const boardBin = copyCheckout(checkout);
  const home = path.join(dir, 'home');
  const boardHome = path.join(home, '.config', 'openboard');
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const env = cleanEnv({ HOME: home, BOARD_HOME: boardHome, BOARD_DOCKER: FAKE_DOCKER });
  t.after(async () => {
    if (fs.existsSync(path.join(boardHome, 'local.env'))) {
      await run(boardBin, ['down', '--force'], { cwd: checkout, env }).catch(() => {});
    }
  });

  const port = await freePort();
  assert.equal((await run(boardBin, ['up', '--port', String(port)], { cwd: checkout, env })).code, 0);
  // Add Docker .env on the exact same port; verify status instructs stopping BEFORE renaming
  const dotenv = path.join(checkout, '.env');
  fs.writeFileSync(dotenv, `BOARD_PORT=${port}\nBOARD_PUBLIC_URL=http://127.0.0.1:${port}\n`, { mode: 0o600 });
  const conflictSt = await run(boardBin, ['status'], { cwd: checkout, env });
  assert.equal(conflictSt.code, 2, conflictSt.all);
  const stopPos = conflictSt.all.toLowerCase().indexOf('stop');
  const renamePos = conflictSt.all.toLowerCase().indexOf('rename');
  assert.ok(stopPos >= 0 && renamePos > stopPos, conflictSt.all);

  // Follow the conflict prompt in order: 1. stop local server (`down`), 2. rename local.env -> local.env.unused
  const down = await run(boardBin, ['down'], { cwd: checkout, env });
  assert.equal(down.code, 0, down.all);
  const localEnv = path.join(boardHome, 'local.env');
  fs.renameSync(localEnv, `${localEnv}.unused`);

  // Now Docker status must NOT falsely report healthy
  const st = await run(boardBin, ['status', '--json'], { cwd: checkout, env });
  assert.equal(st.code, 0, st.all);
  const parsed = JSON.parse(st.out);
  assert.equal(parsed.mode, 'docker-postgres');
  assert.equal(parsed.running, false);
  assert.equal(parsed.healthy, false);
});

test('another checkout, single cross-mode refusal, and existing .env setup warning never suggest backup commands or accidental deletion', async () => {
  const dir = fs.realpathSync(tempDir('setup-guards'));
  const checkout = path.join(dir, 'checkout');
  const boardBin = copyCheckout(checkout);
  const home = path.join(dir, 'home');
  const boardHome = path.join(home, '.config', 'openboard');
  fs.mkdirSync(boardHome, { recursive: true, mode: 0o700 });
  const env = cleanEnv({ HOME: home, BOARD_HOME: boardHome, BOARD_DOCKER: FAKE_DOCKER });

  // 1. Another checkout owns BOARD_HOME
  const otherDir = '/opt/existing-openboard';
  fs.writeFileSync(path.join(boardHome, 'install.env'), `ENV_ROOT=${otherDir}\n`, { mode: 0o600 });
  const owned = await run(boardBin, ['setup'], { cwd: checkout, env });
  assert.equal(owned.code, 2, owned.all);
  assert.doesNotMatch(owned.all, /uninstall|pg_dump|back up/i, owned.all);
  assert.match(owned.all, /nothing was changed/i, owned.all);
  assert.ok(owned.all.includes(otherDir), owned.all);

  // 2. Another checkout is running Docker containers
  fs.unlinkSync(path.join(boardHome, 'install.env'));
  const otherDocker = path.join(dir, 'other-docker');
  fs.writeFileSync(otherDocker, `#!/bin/sh\ncase "$*" in *working_dir*) echo "${otherDir}" ;; esac\n`, { mode: 0o700 });
  const running = await run(boardBin, ['setup'], { cwd: checkout, env: { ...env, BOARD_DOCKER: otherDocker } });
  assert.equal(running.code, 2, running.all);
  assert.doesNotMatch(running.all, /uninstall|pg_dump|back up/i, running.all);
  assert.match(running.all, /nothing was changed/i, running.all);
  assert.ok(running.all.includes(otherDir), running.all);

  // 3. Single Docker .env exists -> setup keeps sentence and adds permanent volume deletion + backup warning
  const dotenv = path.join(checkout, '.env');
  fs.writeFileSync(dotenv, 'BOARD_PORT=8080\nBOARD_DB_VOLUME=custom_vol\n', { mode: 0o600 });
  const kept = await run(boardBin, ['setup'], { cwd: checkout, env });
  assert.equal(kept.code, 0, kept.all);
  assert.match(kept.out, /To start over, run \.\/bin\/board uninstall first\./);
  assert.match(kept.out, /permanently deletes.*volume/i);
  assert.match(kept.out, /back up/i);

  // 4. Single Docker .env exists -> up refuses without suggesting uninstall or backup commands
  const upRefused = await run(boardBin, ['up'], { cwd: checkout, env });
  assert.equal(upRefused.code, 2, upRefused.all);
  assert.doesNotMatch(upRefused.all, /uninstall|pg_dump|back up/i, upRefused.all);
  assert.ok(upRefused.all.includes(dotenv), upRefused.all);

  // 5. Single local.env exists -> setup refuses without suggesting uninstall or backup commands; port change with agents does not suggest uninstall
  fs.unlinkSync(dotenv);
  if (fs.existsSync(path.join(boardHome, 'install.env'))) fs.unlinkSync(path.join(boardHome, 'install.env'));
  const dbPath = path.join(boardHome, 'board.db');
  fs.writeFileSync(path.join(boardHome, 'local.env'), [
    'MODE=local-sqlite',
    `DATABASE_URL=sqlite:${dbPath}`,
    'BOARD_ADMIN_KEY=wbm_test',
    'BOARD_PORT=18080',
    'BOARD_PUBLIC_URL=http://127.0.0.1:18080',
    '',
  ].join('\n'), { mode: 0o600 });
  const setupRefused = await run(boardBin, ['setup'], { cwd: checkout, env });
  assert.equal(setupRefused.code, 2, setupRefused.all);
  assert.doesNotMatch(setupRefused.all, /uninstall|pg_dump|back up/i, setupRefused.all);
  assert.ok(setupRefused.all.includes(dbPath), setupRefused.all);

  fs.mkdirSync(path.join(boardHome, 'agents'), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(boardHome, 'agents', 'wb-agent.bot.manifest.json'), '{}', { mode: 0o600 });
  const portRefused = await run(boardBin, ['up', '--port', String(await freePort())], { cwd: checkout, env });
  assert.equal(portRefused.code, 2, portRefused.all);
  assert.match(portRefused.err, /while agents are installed/i);
  assert.doesNotMatch(portRefused.all, /uninstall/i);
});

test('Docker uninstall refuses empty, missing, or secret-missing .env without calling Docker, while legacy secret-only and every released tag setup .env uninstall normally', async () => {
  const dir = fs.realpathSync(tempDir('docker-env-guard'));
  const checkout = path.join(dir, 'checkout');
  const boardBin = copyCheckout(checkout);
  const home = path.join(dir, 'home');
  const boardHome = path.join(home, '.config', 'openboard');
  const dockerLog = path.join(dir, 'docker.log');
  fs.mkdirSync(boardHome, { recursive: true, mode: 0o700 });
  const env = cleanEnv({ HOME: home, BOARD_HOME: boardHome, BOARD_DOCKER: FAKE_DOCKER, FAKE_DOCKER_LOG: dockerLog, BOARD_SCAN_DIRS: home });

  const assertRefusedWithInspect = (r, label) => {
    assert.equal(r.code, 2, `${label}: ${r.all}`);
    assert.match(r.err, /cannot identify.*docker project/i, `${label}: ${r.err}`);
    assert.match(r.err, /nothing was changed/i, `${label}: ${r.err}`);
    assert.match(r.err, /inspect/i, `${label}: ${r.err}`);
    assert.ok(r.err.includes(checkout) && r.err.includes(path.join(checkout, '.env')), `${label}: ${r.err}`);
    assert.doesNotMatch(r.err, /\brm\b|docker compose down|--volumes|delete|remove/i, `${label}: must not teach delete commands:\n${r.err}`);
    assert.equal(fs.existsSync(dockerLog), false, `${label}: must never call Docker`);
  };

  // 1. No installation records at all -> never calls Docker
  for (const args of [['uninstall'], ['uninstall', '--docker'], ['uninstall', '--force']]) {
    const r = await run(boardBin, args, { cwd: checkout, env });
    assert.equal(r.code, 2, `${args.join(' ')}: ${r.all}`);
    assert.match(r.err, /nothing was changed/i);
    assert.equal(fs.existsSync(dockerLog), false, `${args.join(' ')} must never call Docker`);
  }

  // 2. Empty .env -> refuses without touching Docker or .env
  const dotenv = path.join(checkout, '.env');
  fs.writeFileSync(dotenv, '', { mode: 0o600 });
  for (const args of [['uninstall'], ['uninstall', '--docker'], ['uninstall', '--force']]) {
    assertRefusedWithInspect(await run(boardBin, args, { cwd: checkout, env }), `empty .env ${args.join(' ')}`);
    assert.equal(fs.existsSync(dotenv), true);
  }
  fs.unlinkSync(dotenv);

  // 3. Only install.env (missing .env) -> refuses without touching Docker or install.env
  const installEnv = path.join(boardHome, 'install.env');
  fs.writeFileSync(installEnv, `PREEXISTING_IMAGES=\nENV_CREATED=yes\nENV_ROOT=${checkout}\n`, { mode: 0o600 });
  for (const args of [['uninstall'], ['uninstall', '--docker'], ['uninstall', '--force']]) {
    assertRefusedWithInspect(await run(boardBin, args, { cwd: checkout, env }), `install.env only ${args.join(' ')}`);
    assert.equal(fs.existsSync(installEnv), true);
  }

  // 4. Empty, commented-empty, or unparseable secrets -> refuses without calling Docker
  for (const [label, body] of [
    ['port only', 'BOARD_PORT=8080\n'],
    ['missing admin key', 'POSTGRES_PASSWORD=secretpw\nBOARD_PORT=8080\n'],
    ['missing postgres password', 'BOARD_ADMIN_KEY=wbm_secret\nBOARD_PORT=8080\n'],
    ['empty bare', 'POSTGRES_PASSWORD=\nBOARD_ADMIN_KEY=\n'],
    ['spaces only', 'POSTGRES_PASSWORD=   \nBOARD_ADMIN_KEY=   \n'],
    ['empty double-quoted', 'POSTGRES_PASSWORD=""\nBOARD_ADMIN_KEY=""\n'],
    ['empty single-quoted', "POSTGRES_PASSWORD=''\nBOARD_ADMIN_KEY=''\n"],
    ['empty bare + inline comment', 'POSTGRES_PASSWORD= # empty\nBOARD_ADMIN_KEY=# empty\n'],
    ['spaces only + inline comment', 'POSTGRES_PASSWORD=   # empty\nBOARD_ADMIN_KEY=   # empty\n'],
    ['empty double-quoted + inline comment', 'POSTGRES_PASSWORD="" # empty\nBOARD_ADMIN_KEY="   " # empty\n'],
    ['empty single-quoted + inline comment', "POSTGRES_PASSWORD='' # empty\nBOARD_ADMIN_KEY='   ' # empty\n"],
    ['whitespace inside quoted secrets', 'POSTGRES_PASSWORD="   "\nBOARD_ADMIN_KEY=\'  \'\n'],
    ['padded empty quoted secrets', 'POSTGRES_PASSWORD=  ""  \nBOARD_ADMIN_KEY=  \'\'  \n'],
    ['quote followed immediately by #', 'POSTGRES_PASSWORD=""#empty\nBOARD_ADMIN_KEY=\'\'#empty\n'],
  ]) {
    fs.writeFileSync(dotenv, body, { mode: 0o600 });
    assertRefusedWithInspect(await run(boardBin, ['uninstall', '--force'], { cwd: checkout, env }), label);
  }

  // 5. Valid secret syntaxes (bare, single/double quoted, #, =, spaces, inline comments, legacy 2-key .env) -> uninstalls like 0.5.0
  for (const [label, body] of [
    ['bare legacy 2-key', 'POSTGRES_PASSWORD=legacypw\nBOARD_ADMIN_KEY=wbm_legacykey\n'],
    ['double-quoted', 'POSTGRES_PASSWORD="quotedpw"\nBOARD_ADMIN_KEY="wbm_quotedkey"\n'],
    ['single-quoted', "POSTGRES_PASSWORD='singlepw'\nBOARD_ADMIN_KEY='wbm_singlekey'\n"],
    ['hash in value', 'POSTGRES_PASSWORD=abc#123\nBOARD_ADMIN_KEY="wbm_#key"\n'],
    ['hash & glob in single quotes', "POSTGRES_PASSWORD='a # b'\nBOARD_ADMIN_KEY='c*d#e'\n"],
    ['equals in value', 'POSTGRES_PASSWORD=a=b==\nBOARD_ADMIN_KEY="wbm_x=y=="\n'],
    ['spaces in quoted value', 'POSTGRES_PASSWORD="my secret pw"\nBOARD_ADMIN_KEY=\'my admin key\'\n'],
    ['bare with inline comment', 'POSTGRES_PASSWORD=barepw # prod\nBOARD_ADMIN_KEY=wbm_bare # prod\n'],
    ['quoted with # and inline comment', 'POSTGRES_PASSWORD="my # pw" # prod\nBOARD_ADMIN_KEY=\'my # key\' # prod\n'],
  ]) {
    fs.mkdirSync(boardHome, { recursive: true, mode: 0o700 });
    fs.writeFileSync(installEnv, `PREEXISTING_IMAGES=\nENV_CREATED=yes\nENV_ROOT=${checkout}\n`, { mode: 0o600 });
    fs.writeFileSync(dotenv, body, { mode: 0o600 });
    const un = await run(boardBin, ['uninstall'], { cwd: checkout, env });
    assert.equal(un.code, 0, `${label}: ${un.all}`);
    assert.match(un.out, /Residue: 0/, `${label}: ${un.out}`);
    assert.equal(fs.existsSync(dotenv), false, `${label}: .env should be removed`);
    assert.equal(fs.existsSync(installEnv), false, `${label}: install.env should be removed`);
    assert.match(fs.readFileSync(dockerLog, 'utf8'), /"down","--volumes"/, `${label}: docker log`);
    fs.unlinkSync(dockerLog);
  }

  // 6. Real setup from EVERY released git tag (or current checkout in a shallow clone) -> uninstalls cleanly with Residue: 0
  const tags = execFileSync('git', ['-C', REPO, 'tag', '--sort=v:refname'], { encoding: 'utf8' })
    .split('\n').map((s) => s.trim()).filter((s) => /^v\d+\.\d+\.\d+$/.test(s));
  for (const tag of tags.length ? tags : ['HEAD']) {
    const setupBin = tag === 'HEAD' ? boardBin : path.join(checkout, 'bin', `board-${tag}`);
    if (tag !== 'HEAD') fs.writeFileSync(setupBin, execFileSync('git', ['-C', REPO, 'show', `${tag}:bin/board`]), { mode: 0o755 });
    const setupPort = await freePort();
    const setupRes = await run(setupBin, ['setup', '--port', String(setupPort)], { cwd: checkout, env });
    if (tag !== 'HEAD') fs.unlinkSync(setupBin);
    assert.equal(setupRes.code, 0, `${tag} setup: ${setupRes.all}`);
    const uninst = await run(boardBin, ['uninstall'], { cwd: checkout, env });
    assert.equal(uninst.code, 0, `${tag} uninstall: ${uninst.all}`);
    assert.match(uninst.out, /Residue: 0/, `${tag}: ${uninst.out}`);
    assert.equal(fs.existsSync(dotenv), false, `${tag}: .env should be removed`);
    assert.equal(fs.existsSync(boardHome), false, `${tag}: boardHome should be removed`);
    assert.match(fs.readFileSync(dockerLog, 'utf8'), /"down","--volumes"/, `${tag}: docker log`);
    fs.unlinkSync(dockerLog);
  }
});

test('trash unavailable stops before changing anything, lists 3 paths for a new empty folder without mv/for or hardcoded ./bin/board, and finishes after move', async (t) => {
  const dir = fs.realpathSync(tempDir('no-trash-e2e'));
  const checkout = path.join(dir, 'checkout');
  const boardBin = copyCheckout(checkout);
  const binDir = path.join(dir, 'bin');
  fs.mkdirSync(binDir, { mode: 0o700 });
  const npmAlias = path.join(binDir, 'openboard-ai');
  fs.symlinkSync(boardBin, npmAlias);

  const home = path.join(dir, 'home');
  const boardHome = path.join(home, '.config', 'openboard');
  const svcDir = path.join(dir, 'services');
  const projDir = path.join(dir, 'project');
  const blockedXdg = path.join(dir, 'blocked-xdg');
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.mkdirSync(projDir, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(projDir, 'AGENTS.md'), '# Project\n');
  fs.writeFileSync(blockedXdg, 'no trash\n');

  const env = cleanEnv({
    HOME: home,
    BOARD_HOME: boardHome,
    XDG_DATA_HOME: blockedXdg,
    BOARD_SERVICE_DIR: svcDir,
    BOARD_DOCKER: FAKE_DOCKER,
    BOARD_SCAN_DIRS: home,
  });
  t.after(async () => {
    if (fs.existsSync(path.join(boardHome, 'local.env'))) {
      await run(npmAlias, ['down', '--force'], { cwd: projDir, env }).catch(() => {});
    }
  });

  const port = await freePort();
  assert.equal((await run(npmAlias, ['up', '--port', String(port)], { cwd: projDir, env })).code, 0);
  assert.equal((await run(npmAlias, ['agent', 'add', 'srv-bot', '--preset', 'codex'], { cwd: projDir, env })).code, 0);
  assert.equal((await run(npmAlias, ['--as', 'srv-bot', 'card', 'write', 'general', 'keep-me', '--base', 'new', '--title', 'Keep on server', '--state', 'doing'], { cwd: projDir, env })).code, 0);
  assert.equal((await run(npmAlias, ['service', 'install', '--type', 'systemd', '--no-load'], { cwd: projDir, env })).code, 0);

  const dbPath = path.join(boardHome, 'board.db');
  const tokenPath = path.join(boardHome, 'agents', 'wb-agent.srv-bot.token');
  const svcUnit = path.join(svcDir, 'openboard-server.service');

  // 1. Uninstall with unavailable Trash via npm-style alias: stops unchanged, lists all 3 paths, says new empty folder, no mv/for/./bin/board
  const blocked = await run(npmAlias, ['uninstall'], { cwd: projDir, env });
  assert.notEqual(blocked.code, 0, blocked.all);
  assert.doesNotMatch(blocked.all, /permanently deleted|\bmv\b|\bfor f in\b|\/path\/to\/backup|\.\/bin\/board/i, blocked.all);
  assert.match(blocked.all, /new empty folder/i, blocked.all);
  assert.ok(blocked.all.includes(dbPath), blocked.all);
  assert.ok(blocked.all.includes(`${dbPath}-wal`), blocked.all);
  assert.ok(blocked.all.includes(`${dbPath}-shm`), blocked.all);
  assert.equal(fs.existsSync(dbPath), true);
  assert.equal(fs.existsSync(tokenPath), true);
  assert.equal(fs.existsSync(svcUnit), true);
  assert.equal(JSON.parse((await run(npmAlias, ['status', '--json'], { cwd: projDir, env })).out).healthy, true);

  // 2. JSON uninstall also reports ok: false, deletedDbPath: null
  const blockedJson = await run(npmAlias, ['uninstall', '--local', '--json'], { cwd: projDir, env });
  assert.notEqual(blockedJson.code, 0, blockedJson.all);
  const report = JSON.parse(blockedJson.out);
  assert.equal(report.ok, false);
  assert.equal(report.deletedDbPath, null);
  assert.equal(report.trashedTo, null);

  // 3. Stop server, move all 3 SQLite files into a new empty folder, rerun uninstall -> Residue: 0 and DB intact
  assert.equal((await run(npmAlias, ['down'], { cwd: projDir, env })).code, 0);
  const newEmpty = path.join(dir, 'saved-board-db');
  fs.mkdirSync(newEmpty, { mode: 0o700 });
  for (const suffix of ['', '-wal', '-shm']) {
    const src = `${dbPath}${suffix}`;
    if (fs.existsSync(src)) fs.renameSync(src, path.join(newEmpty, `board.db${suffix}`));
  }
  const done = await run(npmAlias, ['uninstall'], { cwd: projDir, env });
  assert.equal(done.code, 0, done.all);
  assert.match(done.out, /Residue: 0/);
  assert.equal(fs.existsSync(boardHome), false);
  assert.equal(fs.existsSync(svcUnit), false);
  assert.equal(fs.readFileSync(path.join(projDir, 'AGENTS.md'), 'utf8'), '# Project\n');

  const checkDb = new DatabaseSync(path.join(newEmpty, 'board.db'), { readOnly: true });
  t.after(() => checkDb.close());
  assert.equal(checkDb.prepare("select title from cards where key = 'keep-me'").get()?.title, 'Keep on server');
});

test('unwritable Trash stops before touching anything; mid-flight failure is honest; orphan WAL is preserved without mv/for or ./bin/board', async (t) => {
  const dir = fs.realpathSync(tempDir('ro-and-wal'));
  const home = path.join(dir, 'home');
  const boardHome = path.join(home, '.config', 'openboard');
  const xdgData = path.join(dir, 'xdg-data');
  fs.mkdirSync(boardHome, { recursive: true, mode: 0o700 });
  const trashDir = createFakeTrash(home, xdgData);
  const roDir = process.platform === 'darwin' ? path.join(home, '.Trash') : path.join(xdgData, 'Trash', 'files');
  const env = cleanEnv({ HOME: home, BOARD_HOME: boardHome, XDG_DATA_HOME: xdgData, BOARD_DOCKER: 'nonexistent', BOARD_SCAN_DIRS: home });
  t.after(async () => {
    try { fs.chmodSync(roDir, 0o700); } catch {}
    if (fs.existsSync(path.join(boardHome, 'local.env'))) {
      await run(BOARD, ['down', '--force'], { cwd: dir, env }).catch(() => {});
    }
  });

  const port = await freePort();
  assert.equal((await run(BOARD, ['up', '--port', String(port)], { cwd: dir, env })).code, 0);
  fs.chmodSync(roDir, 0o500);
  const roFail = await run(BOARD, ['uninstall'], { cwd: dir, env });
  assert.notEqual(roFail.code, 0, roFail.all);
  assert.doesNotMatch(roFail.all, /\bmv\b|\bfor f in\b|\.\/bin\/board/i, roFail.all);
  assert.match(roFail.all, /new empty folder/i, roFail.all);
  assert.equal(JSON.parse((await run(BOARD, ['status', '--json'], { cwd: dir, env })).out).healthy, true);
  fs.chmodSync(roDir, 0o700);
  assert.equal((await run(BOARD, ['down'], { cwd: dir, env })).code, 0);

  // 2. Mid-flight move failure (ENOSPC) with afterSteps: true reports partial state honestly and keeps DB/local.env
  const dbPath = path.join(boardHome, 'board.db');
  const realRename = fs.renameSync;
  const mock = t.mock.method(fs, 'renameSync', (src, dest) => {
    if (src === dbPath) throw Object.assign(new Error('secret detail'), { code: 'ENOSPC' });
    return realRename(src, dest);
  });
  const mid = cleanupLocalFiles({ home: boardHome, env, platform: process.platform, afterSteps: true });
  mock.mock.restore();
  assert.equal(mid.ok, false);
  assert.equal(mid.deletedDbPath, null);
  assert.equal(fs.existsSync(dbPath), true);
  assert.equal(fs.existsSync(path.join(boardHome, 'local.env')), true);
  assert.doesNotMatch(mid.note, /nothing was changed|secret detail|permanently deleted|\bmv\b|\bfor f in\b|\.\/bin\/board/i, mid.note);
  assert.match(mid.note, /ENOSPC/);
  assert.match(mid.note, /stopped|agent/i);
  assert.match(mid.note, /new empty folder/i);

  // 3. Orphan non-empty board.db-wal stops uninstall until moved beside board.db
  const walWriter = await run(process.execPath, ['--input-type=module', '-e', `
    import { DatabaseSync } from 'node:sqlite';
    const db = new DatabaseSync(process.argv[1]);
    db.exec("pragma journal_mode=wal; pragma wal_autocheckpoint=0; create table items(v text); insert into items values ('wal-only');");
    process.exit(0);
  `, dbPath], { cwd: dir, env });
  assert.equal(walWriter.code, 0, walWriter.all);
  const walPath = `${dbPath}-wal`;
  assert.ok(fs.statSync(walPath).size > 0);
  const backup = path.join(dir, 'wal-backup');
  fs.mkdirSync(backup, { mode: 0o700 });
  fs.renameSync(dbPath, path.join(backup, 'board.db'));

  const blockedWal = await run(BOARD, ['uninstall'], { cwd: dir, env });
  assert.notEqual(blockedWal.code, 0, blockedWal.all);
  assert.doesNotMatch(blockedWal.all, /\bmv\b|\bfor f in\b|\.\/bin\/board/i, blockedWal.all);
  assert.equal(fs.existsSync(walPath), true, 'non-empty board.db-wal must not be deleted');
  assert.equal(fs.existsSync(path.join(boardHome, 'local.env')), true);

  fs.renameSync(walPath, path.join(backup, 'board.db-wal'));
  if (fs.existsSync(`${dbPath}-shm`)) fs.renameSync(`${dbPath}-shm`, path.join(backup, 'board.db-shm'));
  const finished = await run(BOARD, ['uninstall'], { cwd: dir, env });
  assert.equal(finished.code, 0, finished.all);
  assert.match(finished.out, /Residue: 0/);
  const check = new DatabaseSync(path.join(backup, 'board.db'));
  t.after(() => check.close());
  assert.equal(check.prepare('select v from items').get()?.v, 'wal-only');
});
