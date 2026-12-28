#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';

const target = path.resolve(import.meta.dirname, '..');
const exists = (p) => Boolean(fs.lstatSync(p, { throwIfNoEntry: false }));
const read = (p) => fs.readFileSync(p, 'utf8');
const write = (p, data) => fs.writeFileSync(p, data, { mode: 0o600, flag: 'wx', flush: true });
let step = 'Usage: BOARD_HOME=/absolute/path node scripts/upgrade.mjs --from OLD_CHECKOUT --to FULL_TARGET_COMMIT';

function checkout(dir) {
  const git = (...args) => execFileSync('git', args, {
    cwd: dir, env: { PATH: process.env.PATH, HOME: process.env.HOME, GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' },
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  if (fs.realpathSync(git('rev-parse', '--show-toplevel')) !== dir ||
      git('status', '--porcelain', '--untracked-files=all') ||
      JSON.parse(read(path.join(dir, 'package.json'))).name !== 'openboard-ai' ||
      !exists(path.join(dir, 'src/server.js'))) throw new Error('Unexpected checkout');
  return git('rev-parse', 'HEAD');
}

async function checkStopped(home, old) {
  const { LAUNCHD_PLIST_NAME, SYSTEMD_UNIT_NAME } = await import('../src/install.js');
  const { SERVER_LAUNCHD_PLIST_NAME, SERVER_SYSTEMD_UNIT_NAME } = await import('../src/local-server.js');
  const services = process.env.BOARD_SERVICE_DIR;
  const mac = services || path.join(process.env.HOME, 'Library/LaunchAgents');
  const linux = services || path.join(process.env.HOME, '.config/systemd/user');
  const dirs = [mac, linux];
  if (path.basename(home) === 'data') dirs.push(path.join(path.dirname(home), 'services'));
  if (process.env.BOARD_LOCAL_LOCK || process.env.BOARD_LOCAL_PID || process.env.BOARD_LOCAL_ENV ||
      dirs.some((dir) => !path.isAbsolute(dir) || (exists(dir) && !fs.lstatSync(dir).isDirectory()) ||
        [SERVER_LAUNCHD_PLIST_NAME, SERVER_SYSTEMD_UNIT_NAME, LAUNCHD_PLIST_NAME, SYSTEMD_UNIT_NAME]
          .some((name) => exists(path.join(dir, name)))) ||
      [path.join(old, '.env'), path.join(target, '.env'),
        ...['install.env', 'server.pid', 'server-service.json', 'relay.pid', 'relay.lock', 'relay-service.json']
          .map((name) => path.join(home, name))].some(exists)) throw new Error('Managed installation');
}

async function status(home) {
  step = 'Cannot confirm the upgrade state. Keep writers stopped and verify the original home and backup.';
  const { checkPrivate, fingerprint, sqliteState } = await import('./upgrade-database.mjs');
  const { localEnvPath, readLocalEnv } = await import('../src/local-server.js');
  const { localServerLockPath, probeLocalServerLock } = await import('../src/local-lock.js');
  const dir = path.join(home, 'upgrade');
  checkPrivate(home, true);
  checkPrivate(dir, true);
  checkPrivate(localEnvPath(home));
  if (probeLocalServerLock(localServerLockPath(home)).held) throw new Error('Board busy');
  const source = path.join(dir, 'source.env');
  const commits = path.join(dir, 'commits.json');
  checkPrivate(source);
  checkPrivate(commits);
  const { to } = JSON.parse(read(commits));
  if (to !== checkout(target) || exists(localEnvPath(dir))) throw new Error('Unknown run');
  const unchanged = read(localEnvPath(home)) === read(source);
  const receipt = path.join(dir, 'prepared.json');
  if (!exists(receipt)) {
    if (!unchanged) throw new Error('Settings changed');
    process.stdout.write('No switch prepared. Verify the original installation before resuming.\n');
    return;
  }
  checkPrivate(receipt);
  const { before, after, storage } = JSON.parse(read(receipt));
  if (!['sqlite', 'postgres'].includes(storage) || (storage === 'sqlite' && !unchanged)) throw new Error('Settings changed');
  const current = storage === 'sqlite' ? sqliteState(readLocalEnv(home).DATABASE_URL) : fingerprint(read(localEnvPath(home)));
  if (current === after) process.stdout.write('Target matches the original server home. Use the target checkout.\n');
  else if (current === before) process.stdout.write('Original still selected. No target change committed.\n');
  else throw new Error('Unrecognized state');
}

async function main() {
  const [from, dir, to, sha] = process.argv.slice(2);
  const home = process.env.BOARD_HOME;
  if (!path.isAbsolute(home || '') || /[\r\n]/.test(home)) throw new Error('Invalid home');
  if (process.argv.length === 3 && from === '--status') return status(home);
  if (process.argv.length !== 6 || from !== '--from' || to !== '--to' || !/^[0-9a-f]{40}$/.test(sha)) throw new Error('Invalid arguments');
  process.umask(0o077);
  for (const key of Object.keys(process.env)) {
    if (key === 'DATABASE_URL' || (key.startsWith('PG') && key !== 'PG_BIN')) delete process.env[key];
  }
  step = 'Use two clean OpenBoard checkouts. Commit local changes on a private branch and verify the full target commit.';
  const old = fs.realpathSync(dir);
  const original = checkout(old);
  if (old === target || original === sha || checkout(target) !== sha) throw new Error('Wrong target');
  const { loadConfig } = await import('../src/config.js');
  const { acquireLocalServerLock, localServerLockPath } = await import('../src/local-lock.js');
  const { localEnvPath, parseEnvFile } = await import('../src/local-server.js');
  const { checkPrivate, checkSqliteFiles, fingerprint, restoreCopy, syncPath } = await import('./upgrade-database.mjs');
  const { createApp } = await import('../src/server.js');
  step = 'Stop the board and relay. Check service records and Docker settings. Use only a manual host install.';
  await checkStopped(home, old);
  step = 'Check the private BOARD_HOME, local.env and loopback settings. See docs/upgrading.md.';
  checkPrivate(home, true);
  if ([old, target].some((root) => (fs.realpathSync(home) + '/').startsWith(root + '/'))) throw new Error('In-tree data');
  const envFile = localEnvPath(home);
  checkPrivate(envFile);
  const originalFile = fs.lstatSync(envFile, { bigint: true });
  const raw = read(envFile);
  if (!fs.readFileSync(envFile).equals(Buffer.from(raw))) throw new Error('Invalid settings encoding');
  const settings = parseEnvFile(envFile);
  const serverConfig = (file) => loadConfig({ BOARD_HOME: home, BOARD_CUSTOM_DIR: process.env.BOARD_CUSTOM_DIR, ...file });
  const config = serverConfig(settings);
  const dbLine = /^[ \t]*DATABASE_URL[ \t]*=.*$/gm;
  if (config.host !== '127.0.0.1' || !settings.BOARD_PORT || !settings.BOARD_PUBLIC_URL ||
      (config.storage === 'postgres' && (originalFile.mode & 0o777n) !== 0o600n) ||
      settings.BOARD_LOCAL_LOCK || settings.BOARD_LOCAL_PID || raw.match(dbLine)?.length !== 1 ||
      settings.MODE !== (config.storage === 'sqlite' ? 'local-sqlite' : 'postgres')) throw new Error('Unexpected host configuration');
  const next = path.join(home, 'upgrade');
  step = 'An upgrade directory already exists. Run this script with --status before recovery. Never replace a live copy.';
  if (exists(next)) throw new Error('Prior run');
  step = 'Cannot reserve the server lock or port. Stop all writers and check for another server.';
  const lockPath = localServerLockPath(home);
  checkSqliteFiles(lockPath);
  const lock = acquireLocalServerLock(lockPath);
  const gate = net.createServer((socket) => socket.destroy());
  let workspaceLock;
  let instance;
  try {
    const parent = path.dirname(home);
    const record = path.join(parent, 'first-run.json');
    const firstLock = path.join(parent, '.first-run.lock');
    if (path.basename(home) === 'data' && (exists(record) || exists(firstLock))) {
      step = 'Check first-run in its original checkout and workspace. Stop any service before upgrading.';
      checkPrivate(parent, true);
      checkPrivate(record);
      checkPrivate(firstLock);
      checkSqliteFiles(firstLock);
      workspaceLock = acquireLocalServerLock(firstLock);
      const saved = JSON.parse(read(record));
      if (!saved.registered || !saved.instance || fs.realpathSync(saved.root) !== old || saved.port !== config.port ||
          config.databaseUrl !== 'sqlite:' + path.join(home, 'board.db') || config.publicUrl !== 'http://127.0.0.1:' + saved.port) {
        throw new Error('Installation mismatch');
      }
      instance = saved.instance;
    }
    step = 'Cannot reserve the server lock or port. Stop all writers and check for another server.';
    gate.listen(config.port, config.host);
    await once(gate, 'listening');
    fs.mkdirSync(next, { mode: 0o700 });
    syncPath(home);
    write(path.join(next, 'source.env'), raw);
    write(path.join(next, 'commits.json'), JSON.stringify({ from: original, to: sha }) + '\n');
    syncPath(next);
    step = 'Cannot obtain exclusive access or restore the backup. Check private files, database clients and PG_BIN.';
    await restoreCopy(config.databaseUrl, next, async (url, check, sourceId) => {
      if (instance && instance !== sourceId) throw new Error('Installation mismatch');
      step = 'Target migration or verification failed. Keep writers stopped and use the original checkout and home.';
      // Exercise real startup only on the restored copy, without serving traffic.
      const app = await createApp({ ...config, databaseUrl: url }, { log: () => {} });
      await app.close();
      const sqlite = config.storage === 'sqlite';
      const pending = path.join(next, 'pending.env');
      const updated = raw.replace(dbLine, () => `DATABASE_URL=${url}`);
      if (!sqlite) {
        write(pending, updated);
        if (!isDeepStrictEqual(serverConfig(parseEnvFile(pending)), { ...config, databaseUrl: url })) throw new Error('Unexpected destination');
      }
      await checkStopped(home, old);
      if (checkout(old) !== original || checkout(target) !== sha) throw new Error('Checkout changed');
      const verified = await check();
      const state = sqlite ? verified : { before: fingerprint(raw), after: fingerprint(updated) };
      step = 'Switch interrupted. Keep writers stopped and run this script with --status in the same home.';
      write(path.join(next, 'prepared.json'), JSON.stringify({ ...state, storage: config.storage }) + '\n');
      syncPath(next);
      checkPrivate(envFile);
      const currentFile = fs.lstatSync(envFile, { bigint: true });
      if (currentFile.ino !== originalFile.ino || currentFile.ctimeNs !== originalFile.ctimeNs || read(envFile) !== raw) {
        throw new Error('Source changed');
      }
      if (sqlite) return state;
      checkPrivate(pending);
      if (read(pending) !== updated) throw new Error('Destination changed');
      fs.renameSync(pending, envFile);
      syncPath(home);
      syncPath(next);
    });
    process.stdout.write(`Upgrade complete at ${sha}. Start the target with the original server home.\n`);
  } finally {
    workspaceLock?.release();
    gate.close();
    lock.release();
  }
}

main().catch(() => {
  // Native database and Git errors may contain credentials, content or private paths.
  process.stderr.write(`OpenBoard upgrade stopped. ${step}\n`);
  process.exitCode = 1;
});
