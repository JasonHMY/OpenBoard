import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { hostTimeZone, isTimeZone, parseEnvText } from './config.js';
import { audit, migrate, tx } from './db.js';
import { checkpointSqliteDbForArchive, createSqlitePool, openSqliteDbForHealthCheck, parseSqliteUrl } from './db-sqlite.js';
import { agentsDir, isPidAlive } from './install.js';
import { probeLocalServerLock } from './local-lock.js';
import { sameBoard } from './relay.js';
import { newAdminKey } from './secrets.js';
import { serviceDefinition, startService, stopService } from './service-units.js';

export const SERVER_LAUNCHD_PLIST_NAME = 'io.openboard.server.plist';
export const SERVER_SYSTEMD_UNIT_NAME = 'openboard-server.service';
export const MAX_LOG_BYTES = 5 * 1024 * 1024;

export const localEnvPath = (home) => path.join(home, 'local.env');
export const localDbPath = (home) => path.join(home, 'board.db');
export const localLockPath = (home) => path.join(home, 'server.lock.db');
export const serverPidPath = (home) => path.join(home, 'server.pid');
export const serverLogPath = (home) => path.join(home, 'server.log');
export const serverServicePath = (home) => path.join(home, 'server-service.json');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// The character check keeps a value from adding lines to local.env.
const isSavableTimeZone = (tz) => /^[A-Za-z0-9_+/-]+$/.test(tz) && isTimeZone(tz);

const LOCAL_OVERRIDE_ENV_KEYS = [
  'DATABASE_URL',
  'BOARD_ADMIN_KEY',
  'BOARD_PORT',
  'BOARD_PUBLIC_URL',
  'BOARD_TZ',
  'BOARD_HOST',
  'BOARD_PREVIEW_ORIGINS',
  'BOARD_AGENT_RATE',
  'BOARD_LOGIN_LINK_MINUTES',
  'BOARD_SESSION_DAYS',
  'BOARD_TRUST_PROXY',
  'BOARD_LOG_REQUESTS',
  'BOARD_SQLITE_SYNC',
];

export function isNpxRoot(root) {
  const s = String(root || '');
  return s.includes('/_npx/') || s.includes('\\_npx\\');
}

export function assertNotNpxRoot(root, commandLabel) {
  if (isNpxRoot(root)) {
    throw new Error(
      `Refusing "${commandLabel}" from a temporary npx cache (${root}). Install permanently first: npm install -g openboard-ai`,
    );
  }
}

export function parseEnvFile(filePath) {
  let text;
  try {
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error(`${filePath} must be a regular file (not a symlink)`);
    }
    text = fs.readFileSync(filePath, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  return parseEnvText(text);
}

export function readLocalEnv(home) {
  return parseEnvFile(localEnvPath(home));
}

// Agent ids in the local board's SQLite history are expected after removal.
// Match only its private files, never a same-named project file or a token.
export function localHistoryMatcher({ mode, home, url, adminKey }) {
  if (mode !== 'local-sqlite') return;
  const owned = (st) => st.uid === process.getuid() && !(st.mode & 0o077);
  try {
    const cfg = readLocalEnv(home);
    if (cfg?.MODE !== 'local-sqlite' || !adminKey || cfg.BOARD_ADMIN_KEY !== adminKey ||
        !cfg.BOARD_PORT || !cfg.BOARD_PUBLIC_URL || !sameBoard(cfg.BOARD_PUBLIC_URL, url) ||
        !owned(fs.lstatSync(localEnvPath(home)))) return;
    const file = parseSqliteUrl(cfg.DATABASE_URL);
    if (file === ':memory:') return;
    const db = path.resolve(file);
    const dir = fs.lstatSync(path.dirname(db));
    const st = fs.lstatSync(db);
    if (!dir.isDirectory() || !owned(dir) || !st.isFile() || !owned(st)) return;
    const header = Buffer.alloc(100);
    const fd = fs.openSync(db, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      if (fs.readSync(fd, header) !== header.length || header.toString('latin1', 0, 16) !== 'SQLite format 3\0') return;
    } finally { fs.closeSync(fd); }
    const pageSize = header.readUInt16BE(16) === 1 ? 65536 : header.readUInt16BE(16);
    if (pageSize < 512 || pageSize > 65536 || (pageSize & (pageSize - 1)) || st.size % pageSize) return;

    // SQLite fileformat2 and walformat: the sidecar name alone is not proof.
    return (p, stat, bytes) => {
      if (!owned(stat)) return false;
      if (p === db) return stat.ino === st.ino && stat.dev === st.dev && bytes.subarray(0, 18).equals(header.subarray(0, 18));
      if (p === db + '-wal') return bytes.length >= 32 && [0x377f0682, 0x377f0683].includes(bytes.readUInt32BE()) &&
        bytes.readUInt32BE(4) === 3007000 && bytes.readUInt32BE(8) === pageSize;
      if (p === db + '-shm') return bytes.length >= 32768 && bytes[12] === 1 &&
        (bytes.readUInt32LE() === 3007000 || bytes.readUInt32BE() === 3007000);
      if (p === db + '-journal') return bytes.length >= 28 && bytes.toString('hex', 0, 8) === 'd9d505f920a163d7' &&
        bytes.readUInt32BE(24) === pageSize;
      return false;
    };
  } catch {
    // If the configuration or database cannot be verified, keep scanning.
    return;
  }
}

export function readServerPid(home) {
  try {
    const raw = fs.readFileSync(serverPidPath(home), 'utf8').trim();
    const pid = Number(raw);
    return Number.isInteger(pid) && pid > 1 ? pid : null;
  } catch {
    return null;
  }
}

export function readServerService(home) {
  try {
    const raw = fs.readFileSync(serverServicePath(home), 'utf8');
    const doc = JSON.parse(raw);
    return doc && typeof doc === 'object' ? doc : null;
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

export function saveServerService(home, doc) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  fs.chmodSync(home, 0o700);
  const file = serverServicePath(home);
  const tmp = `${file}.tmp.${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

export function isKnownServerServicePath(servicePath) {
  if (typeof servicePath !== 'string' || !path.isAbsolute(servicePath)) return false;
  const base = path.basename(servicePath);
  return base === SERVER_LAUNCHD_PLIST_NAME || base === SERVER_SYSTEMD_UNIT_NAME;
}

export function hasAgentManifests(home) {
  try {
    const names = fs.readdirSync(agentsDir(home));
    return names.some((n) => /^wb-agent\..+\.manifest\.json$/.test(n));
  } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw e;
  }
}

export function isPortBusy(port) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host: '127.0.0.1', port: Number(port) });
    const done = (busy) => {
      socket.destroy();
      resolve(busy);
    };
    socket.setTimeout(500);
    socket.once('connect', () => done(true));
    socket.once('timeout', () => done(false));
    socket.once('error', () => done(false));
  });
}

export async function probeHealth(port, timeoutMs = 1500) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return { ok: false, status: res.status };
    const data = await res.json().catch(() => ({}));
    return { ok: data?.ok === true, status: res.status, version: data?.version ?? null };
  } catch {
    return { ok: false, status: 0 };
  }
}

async function waitForHealth(port, timeoutMs = 10000, isDead = () => false) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (isDead()) return { ok: false, dead: true };
    const h = await probeHealth(port, 800);
    if (h.ok) return h;
    await sleep(100);
  }
  return { ok: false, dead: isDead() };
}

function formatLocalEnv(cfg) {
  const known = new Set(['MODE', 'DATABASE_URL', 'BOARD_ADMIN_KEY', 'BOARD_PORT', 'BOARD_PUBLIC_URL', 'BOARD_TZ']);
  const lines = [
    '# OpenBoard local SQLite settings. Private: keep mode 600, never share.',
    'MODE=local-sqlite',
    `DATABASE_URL=${cfg.DATABASE_URL}`,
    `BOARD_ADMIN_KEY=${cfg.BOARD_ADMIN_KEY}`,
    `BOARD_PORT=${cfg.BOARD_PORT}`,
    `BOARD_PUBLIC_URL=${cfg.BOARD_PUBLIC_URL}`,
    `BOARD_TZ=${cfg.BOARD_TZ || ''}`,
  ];
  for (const [k, v] of Object.entries(cfg)) {
    if (known.has(k) || v === undefined || v === null) continue;
    if (!/^[A-Z0-9_]+$/.test(k)) continue;
    lines.push(`${k}=${String(v).replace(/[\r\n]/g, '')}`);
  }
  lines.push('');
  return lines.join('\n');
}

function ensurePrivateHome(home) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(home);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error(`BOARD_HOME must be a real directory (not a symlink): ${home}`);
  }
  fs.chmodSync(home, 0o700);
}

function createLocalEnvAtomic(home, cfg) {
  ensurePrivateHome(home);
  const file = localEnvPath(home);
  const tmp = `${file}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  const nofollow = fs.constants.O_NOFOLLOW || 0;
  const fd = fs.openSync(tmp, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | nofollow, 0o600);
  try {
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, formatLocalEnv(cfg), 'utf8');
  } finally {
    fs.closeSync(fd);
  }
  try {
    // Hard-link atomically publishes the fully-written file or fails with EEXIST (zero partial-read race).
    fs.linkSync(tmp, file);
    return { created: true, env: cfg };
  } catch (e) {
    if (e.code !== 'EEXIST') throw e;
    const existing = readLocalEnv(home);
    if (!existing || !existing.BOARD_ADMIN_KEY) {
      throw new Error(`${file} exists but is incomplete or unreadable`);
    }
    return { created: false, env: existing };
  } finally {
    try { fs.unlinkSync(tmp); } catch {}
  }
}

function overwriteLocalEnvAtomic(home, cfg) {
  ensurePrivateHome(home);
  const file = localEnvPath(home);
  const tmp = `${file}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
  const nofollow = fs.constants.O_NOFOLLOW || 0;
  const fd = fs.openSync(tmp, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | nofollow, 0o600);
  try {
    fs.fchmodSync(fd, 0o600);
    fs.writeFileSync(fd, formatLocalEnv(cfg), 'utf8');
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

function rotateLogIfNeeded(logPath) {
  try {
    const st = fs.lstatSync(logPath);
    if (st.isSymbolicLink()) throw new Error(`Refusing to write log to symlink: ${logPath}`);
    if (st.isFile() && st.size > MAX_LOG_BYTES) {
      fs.renameSync(logPath, `${logPath}.1`);
    }
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
}

async function ensureGeneralAndLoginLink(localBaseUrl, adminKey) {
  const headers = {
    authorization: `Bearer ${adminKey}`,
    'content-type': 'application/json',
  };
  await fetch(`${localBaseUrl}/admin/projects`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'general' }),
    signal: AbortSignal.timeout(3000),
  }).catch(() => {});

  const res = await fetch(`${localBaseUrl}/admin/login-links`, {
    method: 'POST',
    headers,
    body: '{}',
    signal: AbortSignal.timeout(3000),
  });
  if (!res.ok) {
    throw new Error(`OpenBoard started, but minting a login link failed (HTTP ${res.status}). Run "./bin/board login-link" to retry.`);
  }
  const data = await res.json().catch(() => null);
  if (!data?.url) {
    throw new Error('OpenBoard started, but /admin/login-links returned no url. Run "./bin/board login-link" to retry.');
  }
  return data.url;
}

const sanitizeErrorCode = (e) => (/^[A-Z][A-Z0-9_]*$/.test(e?.code) ? e.code : 'unknown error');
const readEnvSafe = (file) => { try { return parseEnvFile(file) || {}; } catch { return {}; } };

export function detectModeConflict(root, home) {
  const hasLocal = fs.existsSync(localEnvPath(home));
  const hasInstallEnv = fs.existsSync(path.join(home, 'install.env'));
  const hasDotenv = fs.existsSync(path.join(root, '.env'));
  const hasDocker = hasInstallEnv || hasDotenv;
  return {
    hasLocal,
    hasDocker,
    hasInstallEnv,
    hasDotenv,
    conflict: hasLocal && hasDocker,
  };
}

function conflictPaths({ root, home, env = process.env } = {}) {
  const modes = detectModeConflict(root, home), localEnv = localEnvPath(home);
  let localDb = localDbPath(home);
  try { const u = readEnvSafe(localEnv).DATABASE_URL; if (u) localDb = parseSqliteUrl(u); } catch {}
  const dotenv = path.join(root, '.env'), installEnv = path.join(home, 'install.env');
  const dockerRoot = (modes.hasInstallEnv && readEnvSafe(installEnv).ENV_ROOT) || root;
  const dockerRootEnv = path.join(dockerRoot, '.env');
  const dockerEnvFiles = [];
  const real = (p) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  for (const p of [modes.hasDotenv && dotenv, fs.existsSync(dockerRootEnv) && dockerRootEnv, modes.hasInstallEnv && installEnv]) {
    if (p && !dockerEnvFiles.some((x) => real(x) === real(p))) dockerEnvFiles.push(p);
  }
  if (!dockerEnvFiles.length) dockerEnvFiles.push(dotenv);
  return {
    localEnv, localDb, boardHome: home, dockerRoot, dockerRootEnv, dockerEnvFiles,
    hasDockerDotenv: modes.hasDotenv || fs.existsSync(dockerRootEnv),
    dockerEnv: dockerEnvFiles.join(' and '),
    workspaceNote: env.BOARD_WORKSPACE ? ` in this directory (${env.BOARD_WORKSPACE})` : '',
  };
}

function unusedRenameTarget(file) {
  const exists = (p) => { try { fs.lstatSync(p); return true; } catch { return false; } };
  if (!exists(`${file}.unused`)) return `${file}.unused`;
  let n = 2;
  while (exists(`${file}.unused-${n}`)) n += 1;
  return `${file}.unused-${n}`;
}

export function formatModeConflictGuidance(opts) {
  const p = conflictPaths(opts);
  const renameDocker = p.dockerEnvFiles.map((f) => `${f} -> ${unusedRenameTarget(f)}`).join(' and ');
  const dockerStep = p.hasDockerDotenv
    ? `   - Keep Docker PostgreSQL: rename ${p.localEnv} -> ${unusedRenameTarget(p.localEnv)}`
    : `   - Docker PostgreSQL: ${p.dockerRootEnv} is missing in ${p.dockerRoot}, so only Local SQLite can be used now; to use Docker instead, first restore your original .env to ${p.dockerRootEnv} (do not create a new one).`;
  return [
    `Keep both settings files and all data intact${p.workspaceNote}; nothing was changed. Do not uninstall.`,
    `- Local SQLite: ${p.localEnv} (database: ${p.localDb})`,
    `- Docker PostgreSQL: ${p.dockerEnv} (checkout: ${p.dockerRoot})`,
    '1. Stop any running board first (run the down command for local mode, or stop the Docker board using the same method and settings you normally use to start it).',
    '2. Rename only the unused settings file(s) in place so no database is touched:',
    `   - Keep Local SQLite: rename ${renameDocker}`,
    dockerStep,
    '3. Start the remaining mode as usual.',
  ].join('\n');
}

export function formatConflictAdvice({ root, home, env = process.env, kind = 'conflict', other = '' } = {}) {
  const p = conflictPaths({ root, home, env });
  const keep = `Keep the existing settings and data intact${p.workspaceNote}; nothing was changed.`;
  if (kind === 'docker-exists') return `Docker mode is already configured at ${p.dockerEnv} (checkout: ${p.dockerRoot}). ${keep} Continue using Docker mode in ${p.dockerRoot}.`;
  if (kind === 'local-exists') return `local SQLite mode is already configured at ${p.localEnv} (database: ${p.localDb}). ${keep} Continue using local SQLite mode.`;
  if (kind === 'other-checkout') return `another checkout (${other || p.dockerRoot}) already owns ${p.boardHome}. ${keep} Continue using it in ${other || p.dockerRoot}.`;
  if (kind === 'running-checkout') return `another checkout (${other || p.dockerRoot}) already runs OpenBoard on this machine. ${keep} Continue using it in ${other || p.dockerRoot}.`;
  if (kind === 'npm-docker') return `Docker mode is already configured in ${p.boardHome}${other ? ` (checkout: ${other})` : ''}. ${keep} Continue using it from ${other || 'that checkout'}.`;
  const guidance = formatModeConflictGuidance({ root, home, env });
  if (kind === 'uninstall-conflict') {
    return `board: mode conflict: uninstall is refused while both local SQLite (${p.localEnv}) and Docker settings (${p.dockerEnv}) exist.\n${guidance}`;
  }
  return `Mode conflict: both local SQLite settings (${p.localEnv}) and Docker settings (${p.dockerEnv}) exist.\n${guidance}`;
}

function isLikelyOpenBoardServerPid(pid) {
  if (!pid || !isPidAlive(pid)) return false;
  const r = spawnSync('ps', ['-p', String(pid), '-o', 'command='], { encoding: 'utf8' });
  if (r.status !== 0) return false;
  const cmd = (r.stdout || '').trim();
  return cmd.includes('src/server.js') || cmd.includes('src\\server.js');
}

async function seedSampleCardsIfEmpty(pool) {
  // BEGIN IMMEDIATE keeps a concurrent up or card write out of the check/insert gap.
  await tx(pool, async (c) => {
    const count = await c.query('select count(*) as n from cards');
    if (Number(count.rows[0].n) !== 0) return;
    await c.query("insert into projects (name) values ('general') on conflict (name) do nothing");
    const samples = [
      {
        key: 'welcome-overview', title: 'Explore your first board', state: 'doing',
        body: 'Follow the steps above, then open the review checklist.\nMetrics: Sample cards=3 | Steps=3',
        steps: [
          { name: 'Start the board', status: 'done' },
          { name: 'Explore the cards', status: 'doing' },
          { name: 'Connect an agent', status: 'todo' },
        ],
      },
      {
        key: 'review-checklist', title: 'Review the release checklist', state: 'stopped',
        body: 'Release paused pending review. Compare the plans and expand the review notes.\n\n' +
          'Diff: Release plan | Tests: Manual -> Automated | Reviewers: 1 -> 2\n\n' +
          'Details: Review notes\n  Check the test report and confirm both reviewers have signed off.',
      },
      {
        key: 'sample-deliverable', title: 'Read the release summary', state: 'done', look: true,
        body: 'All sample checks passed. Select Got it to clear this item from your review queue.',
      },
    ];
    for (const { key, title, state, body, steps = null, look = false } of samples) {
      await c.query(
        `insert into cards (project_id, key, title, state, body, steps, look, holder, version, updated_by)
         values ((select id from projects where name = 'general'), $1, $2, $3, $4, $5, $6, null, 1, 'owner')`,
        [key, title, state, body, steps, look],
      );
      await audit(c, { actor: 'owner', action: 'card.write', project: 'general', target: key,
        detail: { version: 1, state, title, body } });
    }
  });
}

export async function localUp({ root, home, env = process.env, port, publicUrl, tz, foreground = false, seed = false, bootstrap = true } = {}) {
  const conflict = detectModeConflict(root, home);
  if (conflict.hasDocker) {
    throw new Error(formatConflictAdvice({ root, home, env, kind: conflict.conflict ? 'conflict' : 'docker-exists' }));
  }
  if (!foreground) {
    assertNotNpxRoot(root, 'board up');
  }

  const portProvided = port !== undefined;
  const urlProvided = publicUrl !== undefined;
  const tzProvided = tz !== undefined;

  const effPort = portProvided ? Number(port) : 8080;
  if (!Number.isInteger(effPort) || effPort < 1024 || effPort > 65535) {
    throw new Error('--port must be a number from 1024 to 65535');
  }
  const effTz = tzProvided ? String(tz) : null;
  if (tzProvided && !isSavableTimeZone(effTz)) {
    throw new Error('--tz must be an IANA time zone such as UTC or Europe/Berlin');
  }
  const effUrl = (urlProvided ? String(publicUrl) : `http://127.0.0.1:${effPort}`).replace(/\/+$/, '');
  if (!/^https?:\/\/\S+$/.test(effUrl)) {
    throw new Error('--public-url must start with http:// or https://');
  }

  let cfg = readLocalEnv(home);
  if (cfg) {
    const existingPort = Number(cfg.BOARD_PORT || 8080);
    const existingUrl = String(cfg.BOARD_PUBLIC_URL || `http://127.0.0.1:${existingPort}`).replace(/\/+$/, '');
    // A missing value stays missing: the server then follows this computer.
    const existingTz = String(cfg.BOARD_TZ || '');
    const desiredPort = portProvided ? effPort : existingPort;
    const desiredUrl = urlProvided
      ? effUrl
      : (portProvided && sameBoard(existingUrl, `http://127.0.0.1:${existingPort}`) ? `http://127.0.0.1:${desiredPort}` : existingUrl);
    const desiredTz = tzProvided ? effTz : existingTz;

    if (desiredPort !== existingPort || !sameBoard(desiredUrl, existingUrl) || desiredTz !== existingTz) {
      const lockState = probeLocalServerLock(localLockPath(home));
      if (lockState.held) {
        throw new Error(
          `OpenBoard local server is running on port ${existingPort}. Stop it with "./bin/board down" before changing --port, --public-url, or --tz.`,
        );
      }
      if (hasAgentManifests(home)) {
        throw new Error(
          `Refusing to change local port/URL (${existingUrl} -> ${desiredUrl}) while agents are installed in ${agentsDir(home)}. Remove agents first so existing manifests do not break.`,
        );
      }
      if (desiredPort !== existingPort && await isPortBusy(desiredPort)) {
        throw new Error(`port ${desiredPort} on 127.0.0.1 is in use. Pick a free one: ./bin/board up --port 18080`);
      }
      cfg = {
        ...cfg,
        DATABASE_URL: cfg.DATABASE_URL || `sqlite:${localDbPath(home)}`,
        BOARD_PORT: String(desiredPort),
        BOARD_PUBLIC_URL: desiredUrl,
        BOARD_TZ: desiredTz,
      };
      overwriteLocalEnvAtomic(home, cfg);
    }
  } else {
    const freshTz = effTz ?? (env.BOARD_TZ?.trim() || hostTimeZone());
    if (!isSavableTimeZone(freshTz)) {
      throw new Error('BOARD_TZ must be an IANA time zone such as UTC or Europe/Berlin');
    }
    if (await isPortBusy(effPort)) {
      throw new Error(`port ${effPort} on 127.0.0.1 is in use. Pick a free one: ./bin/board up --port 18080`);
    }
    const freshCfg = {
      DATABASE_URL: `sqlite:${localDbPath(home)}`,
      BOARD_ADMIN_KEY: newAdminKey(),
      BOARD_PORT: String(effPort),
      BOARD_PUBLIC_URL: effUrl,
      BOARD_TZ: freshTz,
    };
    const res = createLocalEnvAtomic(home, freshCfg);
    cfg = res.env;
  }

  const cfgPort = Number(cfg.BOARD_PORT || 8080);
  const cfgUrl = String(cfg.BOARD_PUBLIC_URL || `http://127.0.0.1:${cfgPort}`).replace(/\/+$/, '');
  const dbPath = parseSqliteUrl(cfg.DATABASE_URL);
  const lockPath = localLockPath(home);

  async function seedBoard() {
    const pool = createSqlitePool(cfg.DATABASE_URL);
    try {
      if (foreground) await migrate(pool);
      await seedSampleCardsIfEmpty(pool);
    } finally {
      await pool.end();
    }
  }

  async function finishStartup() {
    // first-run verifies the instance before creating a project or requesting a link.
    if (!bootstrap) return null;
    const url = await ensureGeneralAndLoginLink(`http://127.0.0.1:${cfgPort}`, cfg.BOARD_ADMIN_KEY);
    if (seed) await seedBoard();
    return url;
  }

  // Check whether an instance already holds the kernel lock (or is mid-startup from a concurrent `up`).
  if (probeLocalServerLock(lockPath).held) {
    if (foreground) {
      throw new Error(`OpenBoard local server is already running (lock held at ${lockPath}).`);
    }
    const healthy = await waitForHealth(cfgPort, 5000);
    if (!healthy.ok) {
      throw new Error(`OpenBoard local lock is held, but http://127.0.0.1:${cfgPort}/healthz did not respond. Check ${serverLogPath(home)}.`);
    }
    const loginUrl = await finishStartup();
    return {
      alreadyRunning: true,
      url: cfgUrl,
      port: cfgPort,
      pid: readServerPid(home),
      loginUrl,
      dbPath,
    };
  }

  if (await isPortBusy(cfgPort)) {
    if (probeLocalServerLock(lockPath).held && !foreground) {
      const healthy = await waitForHealth(cfgPort, 5000);
      if (healthy.ok) {
        const loginUrl = await finishStartup();
        return {
          alreadyRunning: true,
          url: cfgUrl,
          port: cfgPort,
          pid: readServerPid(home),
          loginUrl,
          dbPath,
        };
      }
    }
    throw new Error(`port ${cfgPort} on 127.0.0.1 is in use by another program. Pick a free one: ./bin/board up --port 18080`);
  }

  const cleanServerEnv = { ...env };
  for (const k of LOCAL_OVERRIDE_ENV_KEYS) delete cleanServerEnv[k];
  const serverEnv = {
    ...cleanServerEnv,
    BOARD_ROOT: root,
    BOARD_HOME: home,
    BOARD_LOCAL_ENV: localEnvPath(home),
    BOARD_LOCAL_LOCK: lockPath,
    BOARD_LOCAL_PID: serverPidPath(home),
  };

  if (foreground) {
    if (seed) await seedBoard();
    const code = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [path.join(root, 'src', 'server.js')], {
        stdio: 'inherit',
        env: serverEnv,
      });
      const forward = (sig) => {
        try { child.kill(sig); } catch {}
      };
      process.on('SIGINT', forward);
      process.on('SIGTERM', forward);
      child.on('error', reject);
      child.on('exit', (c, sig) => {
        process.off('SIGINT', forward);
        process.off('SIGTERM', forward);
        resolve(c ?? (sig ? 1 : 0));
      });
    });
    return { foreground: true, exitCode: code, url: cfgUrl, port: cfgPort, dbPath };
  }

  ensurePrivateHome(home);
  const logFile = serverLogPath(home);
  rotateLogIfNeeded(logFile);
  const logFd = fs.openSync(logFile, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW || 0), 0o600);
  fs.fchmodSync(logFd, 0o600);
  const child = spawn(process.execPath, [path.join(root, 'src', 'server.js')], {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    env: serverEnv,
  });
  let childExited = false;
  child.once('exit', () => { childExited = true; });
  child.unref();
  fs.closeSync(logFd);

  const health = await waitForHealth(cfgPort, 10000, () => childExited && !probeLocalServerLock(lockPath).held);
  if (!health.ok) {
    throw new Error(`OpenBoard local server failed to become healthy on 127.0.0.1:${cfgPort}; check ${logFile}.`);
  }
  const loginUrl = await finishStartup();
  return {
    alreadyRunning: false,
    url: cfgUrl,
    port: cfgPort,
    pid: readServerPid(home) ?? child.pid,
    loginUrl,
    dbPath,
  };
}

export async function stopLocalServer({ home, env = process.env, force = false, timeoutMs = 5000 } = {}) {
  const svc = readServerService(home);
  if ((svc?.service_type === 'launchd' || svc?.service_type === 'systemd') && svc.service_path && svc.loaded) {
    const failed = stopService(svc.service_type, svc.service_path, env);
    if (failed) return { ok: false, note: failed };
    saveServerService(home, { ...svc, loaded: false });
  }

  const lockPath = localLockPath(home);
  const lockInitiallyHeld = probeLocalServerLock(lockPath).held;
  const pid = readServerPid(home);
  if (!lockInitiallyHeld) {
    try { fs.unlinkSync(serverPidPath(home)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    return { ok: true, wasRunning: false, note: 'local server is not running' };
  }

  const pidOwnedByServer = Boolean(pid && isLikelyOpenBoardServerPid(pid));
  if (pid && isPidAlive(pid) && !pidOwnedByServer) {
    return {
      ok: false,
      wasRunning: true,
      note: `refusing to signal pid ${pid} from ${serverPidPath(home)} because it does not appear to be an OpenBoard server process`,
    };
  }
  if (pidOwnedByServer) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch (e) {
      if (e.code !== 'ESRCH') return { ok: false, note: `failed to signal local server pid ${pid}: ${e.message}` };
    }
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pidRunning = Boolean(pid && isPidAlive(pid));
    const lockHeld = probeLocalServerLock(lockPath).held;
    if (!pidRunning && !lockHeld) {
      try { fs.unlinkSync(serverPidPath(home)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      return { ok: true, wasRunning: true, note: 'local server stopped' };
    }
    await sleep(50);
  }

  if (force && pid && isLikelyOpenBoardServerPid(pid)) {
    try { process.kill(pid, 'SIGKILL'); } catch {}
    const killDeadline = Date.now() + 2000;
    while (Date.now() < killDeadline) {
      if (!isPidAlive(pid) && !probeLocalServerLock(lockPath).held) {
        try { fs.unlinkSync(serverPidPath(home)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
        return { ok: true, wasRunning: true, note: 'local server stopped with SIGKILL' };
      }
      await sleep(50);
    }
  }

  return {
    ok: false,
    wasRunning: true,
    note: pid
      ? `local server (pid ${pid}) did not stop within ${timeoutMs}ms (retry with --force to send SIGKILL)`
      : `local server lock (${lockPath}) is still held after ${timeoutMs}ms`,
  };
}

export async function localServiceInstall({ root, home, env = process.env, type = 'auto', noLoad = false } = {}) {
  assertNotNpxRoot(root, 'board service install');
  const cfg = readLocalEnv(home);
  if (!cfg) {
    throw new Error(`No local mode settings at ${localEnvPath(home)}. Run "./bin/board up" first.`);
  }
  let svcType = String(type || 'auto');
  if (svcType === 'auto') {
    svcType = process.platform === 'darwin' ? 'launchd' : process.platform === 'linux' ? 'systemd' : 'unsupported';
  }
  if (!['launchd', 'systemd'].includes(svcType)) {
    throw new Error('--type must be auto, launchd, or systemd');
  }
  const homeDir = env.HOME || os.homedir();
  const serverScript = path.join(root, 'src', 'server.js');
  const logFile = serverLogPath(home);
  const launchd = svcType === 'launchd';
  const dir = env.BOARD_SERVICE_DIR || (launchd
    ? path.join(homeDir, 'Library', 'LaunchAgents')
    : path.join(homeDir, '.config', 'systemd', 'user'));
  const servicePath = path.join(dir, launchd ? SERVER_LAUNCHD_PLIST_NAME : SERVER_SYSTEMD_UNIT_NAME);
  const previous = readServerService(home);
  const existing = fs.lstatSync(servicePath, { throwIfNoEntry: false });
  if ((previous && (previous.service_path !== servicePath || previous.service_type !== svcType)) ||
      (existing && (!previous || !existing.isFile()))) {
    throw new Error('Another service definition exists. Check the original installation before continuing.');
  }
  if (noLoad && previous?.loaded) throw new Error('Cannot replace a loaded service with --no-load.');

  const definition = serviceDefinition(svcType, {
    label: 'io.openboard.server',
    description: 'OpenBoard local server',
    program: [process.execPath, serverScript],
    env: [
      ['BOARD_ROOT', root],
      ['BOARD_HOME', home],
      ['BOARD_LOCAL_ENV', localEnvPath(home)],
      ['BOARD_LOCAL_LOCK', localLockPath(home)],
      ['BOARD_LOCAL_PID', serverPidPath(home)],
    ],
    logFile,
  });

  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!noLoad) {
    const stopped = await stopLocalServer({ home, env });
    if (!stopped.ok) throw new Error(`Cannot install the service until the current server stops: ${stopped.note}`);
  }

  // Keep the last definition until the service manager accepts its replacement.
  const backup = servicePath + '.previous.' + crypto.randomUUID();
  if (existing) fs.renameSync(servicePath, backup);
  let written = false;
  try {
    fs.writeFileSync(servicePath, definition, { mode: 0o600, flag: 'wx' });
    written = true;
    if (!noLoad) startService(svcType, servicePath, env);
  } catch (error) {
    if (existing) fs.renameSync(backup, servicePath);
    else if (written) fs.unlinkSync(servicePath);
    throw error;
  }
  if (existing) fs.unlinkSync(backup);
  const service = { service_type: svcType, service_path: servicePath, loaded: !noLoad };
  saveServerService(home, service);
  return service;
}

export async function localServiceUninstall({ home, env = process.env } = {}) {
  const stopped = await stopLocalServer({ home, env });
  if (!stopped.ok) {
    throw new Error(`Cannot uninstall local server service while still running: ${stopped.note}`);
  }
  const svc = readServerService(home);
  if (svc?.service_path && isKnownServerServicePath(svc.service_path)) {
    try { fs.unlinkSync(svc.service_path); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  try { fs.unlinkSync(serverServicePath(home)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  return { removed: true, service_path: svc?.service_path ?? null };
}

export async function getBoardStatus({ root, home, env = process.env } = {}) {
  const modes = detectModeConflict(root, home);
  if (modes.conflict) {
    const p = conflictPaths({ root, home, env });
    return {
      mode: 'conflict',
      conflict: true,
      running: false,
      healthy: false,
      local_env: p.localEnv,
      local_db: p.localDb,
      docker_env: p.dockerEnv,
      recovery: formatModeConflictGuidance({ root, home, env }),
    };
  }
  if (modes.hasLocal) {
    const cfg = readLocalEnv(home) || {};
    const port = Number(cfg.BOARD_PORT || 8080);
    const url = String(cfg.BOARD_PUBLIC_URL || `http://127.0.0.1:${port}`).replace(/\/+$/, '');
    const lockHeld = probeLocalServerLock(localLockPath(home)).held;
    const pid = readServerPid(home);
    const health = await probeHealth(port, 1200);
    const svc = readServerService(home);
    return {
      mode: 'local-sqlite',
      running: lockHeld,
      healthy: health.ok,
      url,
      port,
      db_path: cfg.DATABASE_URL ? parseSqliteUrl(cfg.DATABASE_URL) : localDbPath(home),
      pid: lockHeld ? pid : null,
      service_type: svc?.service_type || 'none',
      service_path: svc?.service_path ?? null,
      service_loaded: Boolean(svc?.loaded),
    };
  }
  if (modes.hasDocker) {
    const dotenv = parseEnvFile(path.join(root, '.env')) || {};
    const port = Number(dotenv.BOARD_PORT || 8080);
    const url = String(dotenv.BOARD_PUBLIC_URL || `http://127.0.0.1:${port}`).replace(/\/+$/, '');
    const health = await probeHealth(port, 1200);
    return {
      mode: 'docker-postgres',
      running: health.ok,
      healthy: health.ok,
      url,
      port,
    };
  }
  return {
    mode: 'none',
    running: false,
    healthy: false,
    url: null,
    port: null,
  };
}

export async function localDoctorCheck({ home } = {}) {
  const lines = [];
  let bad = 0;
  const envFile = localEnvPath(home);
  if (!fs.existsSync(envFile)) {
    lines.push({ level: 'FAIL', text: `${envFile} does not exist` });
    return { ok: false, lines };
  }
  const st = fs.lstatSync(envFile);
  if (st.isSymbolicLink() || !st.isFile()) {
    lines.push({ level: 'FAIL', text: `${envFile} must be a regular file` });
    bad += 1;
  } else if ((st.mode & 0o077) !== 0) {
    lines.push({ level: 'FAIL', text: `${envFile} permissions are too open (run: chmod 600 ${envFile})` });
    bad += 1;
  } else {
    lines.push({ level: 'ok', text: `${envFile} exists (mode 0600)` });
  }

  const cfg = readLocalEnv(home) || {};
  const required = ['DATABASE_URL', 'BOARD_ADMIN_KEY', 'BOARD_PORT', 'BOARD_PUBLIC_URL'];
  const missing = required.filter((k) => !cfg[k]);
  if (missing.length) {
    lines.push({ level: 'FAIL', text: `local.env missing required keys: ${missing.join(', ')}` });
    bad += 1;
  }

  const dbPath = cfg.DATABASE_URL ? parseSqliteUrl(cfg.DATABASE_URL) : localDbPath(home);
  if (fs.existsSync(dbPath)) {
    try {
      const check = openSqliteDbForHealthCheck(dbPath);
      if (check.ok) {
        lines.push({ level: 'ok', text: `SQLite database healthy (${dbPath}, schema v${check.userVersion})` });
      } else {
        lines.push({ level: 'FAIL', text: `SQLite quick_check failed for ${dbPath}` });
        bad += 1;
      }
    } catch (e) {
      lines.push({ level: 'FAIL', text: `SQLite health check failed: ${e.message}` });
      bad += 1;
    }
  } else {
    lines.push({ level: 'info', text: `SQLite database not created yet (${dbPath}): ./bin/board up` });
  }

  const port = Number(cfg.BOARD_PORT || 8080);
  const lockHeld = probeLocalServerLock(localLockPath(home)).held;
  const health = await probeHealth(port, 1200);
  if (health.ok) {
    lines.push({ level: 'ok', text: `local server is running and healthy on 127.0.0.1:${port}` });
  } else if (lockHeld) {
    lines.push({ level: 'FAIL', text: `local server lock is held but 127.0.0.1:${port}/healthz is not healthy` });
    bad += 1;
  } else if (await isPortBusy(port)) {
    lines.push({ level: 'FAIL', text: `port ${port} on 127.0.0.1 is taken by another program` });
    bad += 1;
  } else {
    lines.push({ level: 'info', text: `local server is stopped (port ${port} is free; start with ./bin/board up)` });
  }

  return { ok: bad === 0, lines };
}

function moveFileWithExdevFallback(src, dest) {
  try {
    fs.renameSync(src, dest);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    const tmp = `${dest}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    const nofollow = fs.constants.O_NOFOLLOW || 0;
    const data = fs.readFileSync(src);
    const fd = fs.openSync(tmp, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | nofollow, 0o600);
    try {
      try {
        fs.writeFileSync(fd, data);
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(tmp, dest);
    } catch (err) {
      try { fs.unlinkSync(tmp); } catch {}
      throw err;
    }
    fs.unlinkSync(src);
  }
}

function encodeTrashPath(absPath) {
  return absPath
    .split('/')
    .map((seg) => encodeURIComponent(seg).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`))
    .join('/');
}

function formatXdgDeletionDate(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

export function moveDbToTrash(dbPath, { env = process.env, platform = process.platform } = {}) {
  const homeDir = env.HOME || os.homedir();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const baseName = `openboard-board-${stamp}-${crypto.randomBytes(3).toString('hex')}.db`;
  const macTrash = path.join(homeDir, '.Trash');

  if (platform === 'darwin') {
    if (!fs.existsSync(macTrash) || !fs.lstatSync(macTrash).isDirectory()) return null;
    const dest = path.join(macTrash, baseName);
    moveFileWithExdevFallback(dbPath, dest);
    return dest;
  }

  // Linux / Freedesktop XDG Trash specification: $XDG_DATA_HOME/Trash/{files,info}.
  const dataHome = env.XDG_DATA_HOME ? path.resolve(env.XDG_DATA_HOME) : path.join(homeDir, '.local', 'share');
  const trashRoot = path.join(dataHome, 'Trash');
  const filesDir = path.join(trashRoot, 'files');
  const infoDir = path.join(trashRoot, 'info');
  for (const d of [dataHome, trashRoot, filesDir, infoDir]) {
    try {
      const st = fs.lstatSync(d);
      if (st.isSymbolicLink() || !st.isDirectory()) return null;
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
  fs.mkdirSync(filesDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(infoDir, { recursive: true, mode: 0o700 });
  for (const d of [trashRoot, filesDir, infoDir]) {
    const st = fs.lstatSync(d);
    if (st.isSymbolicLink() || !st.isDirectory()) return null;
  }
  const infoPath = path.join(infoDir, `${baseName}.trashinfo`);
  const dest = path.join(filesDir, baseName);
  const absSrc = path.resolve(dbPath);
  const trashInfo = `[Trash Info]\nPath=${encodeTrashPath(absSrc)}\nDeletionDate=${formatXdgDeletionDate()}\n`;
  const nofollow = fs.constants.O_NOFOLLOW || 0;
  const fd = fs.openSync(infoPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_WRONLY | nofollow, 0o600);
  try {
    fs.writeFileSync(fd, trashInfo, 'utf8');
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    moveFileWithExdevFallback(dbPath, dest);
  } catch (err) {
    try { fs.unlinkSync(infoPath); } catch {}
    throw err;
  }
  return dest;
}

function formatTrashStopMessage(dbPath, failureCode = null, { afterSteps = false, serverStopped = false } = {}) {
  const reason = failureCode ? `Could not move database to Trash (${failureCode}).` : 'Trash is not available on this machine.';
  const state = afterSteps
    ? 'The database and local.env were left untouched, while the local server has already been stopped and agent registrations or instructions may have already been removed.'
    : serverStopped
      ? 'The database and agents were left untouched (the local server has been stopped).'
      : 'Nothing was changed and the database was left untouched.';
  const next = (afterSteps || serverStopped)
    ? 'Move those files together into a new empty folder, then rerun the same uninstall command to remove the remaining files.'
    : 'Stop the local server first (using the down command), move those files together into a new empty folder, then rerun the same uninstall command to remove the remaining files.';
  return `${reason} ${state}\nDatabase files (move all that exist):\n- ${dbPath}\n- ${dbPath}-wal\n- ${dbPath}-shm\n${next}`;
}

function checkOrphanWal(dbPath, { afterSteps = false } = {}) {
  const wal = `${dbPath}-wal`, state = afterSteps ? 'The WAL file and local.env were left untouched (the local server has already been stopped and agents may have already been removed).' : 'Nothing was changed.';
  let st;
  try { st = fs.lstatSync(wal); }
  catch (e) { return e.code === 'ENOENT' ? { ok: true, note: '' } : { ok: false, note: `Cannot inspect SQLite WAL file ${wal} (${sanitizeErrorCode(e)}). ${state} Move ${wal} into the same folder as your moved ${path.basename(dbPath)} before rerunning the same uninstall command.` }; }
  if (st.isFile() && st.size === 0) return { ok: true, note: '' };
  const detail = st.isFile() ? `${st.size} bytes of unmerged SQLite WAL data` : 'a non-regular WAL entry';
  return { ok: false, note: `Refusing to delete ${wal}: ${dbPath} is missing, but ${wal} still contains ${detail}. ${state}\nMove ${wal} (and ${dbPath}-shm if present) into the same folder as your moved ${path.basename(dbPath)}, then rerun the same uninstall command to remove the remaining files.` };
}

export function checkTrashAvailable(dbPath, { env = process.env, platform = process.platform } = {}) {
  const homeDir = env.HOME || os.homedir(), rw = fs.constants.W_OK | fs.constants.X_OK;
  const fail = (e) => ({ ok: false, code: (e.code === 'ENOENT' || e.code === 'ENOTDIR') ? null : sanitizeErrorCode(e) });
  if (dbPath) {
    try { fs.accessSync(path.dirname(dbPath), rw); fs.accessSync(dbPath, fs.constants.R_OK); }
    catch (e) { return { ok: false, code: sanitizeErrorCode(e) }; }
  }
  if (platform === 'darwin') {
    try {
      const d = path.join(homeDir, '.Trash'), st = fs.lstatSync(d);
      if (st.isSymbolicLink() || !st.isDirectory()) return { ok: false, code: null };
      fs.accessSync(d, rw);
      return { ok: true, code: null };
    } catch (e) { return fail(e); }
  }
  const dataHome = env.XDG_DATA_HOME ? path.resolve(env.XDG_DATA_HOME) : path.join(homeDir, '.local', 'share');
  const dirs = [dataHome, path.join(dataHome, 'Trash'), path.join(dataHome, 'Trash', 'files'), path.join(dataHome, 'Trash', 'info')];
  let missing = null;
  for (const d of dirs) {
    try {
      const st = fs.lstatSync(d);
      if (st.isSymbolicLink() || !st.isDirectory()) return { ok: false, code: null };
      if (d === dirs[2] || d === dirs[3]) fs.accessSync(d, rw);
    } catch (e) { if (e.code === 'ENOENT') { missing ??= d; continue; } return fail(e); }
  }
  for (let cur = missing && path.dirname(missing); cur; cur = path.dirname(cur)) {
    try { if (!fs.statSync(cur).isDirectory()) return { ok: false, code: null }; fs.accessSync(cur, rw); break; }
    catch (e) { if (e.code === 'ENOENT' && path.dirname(cur) !== cur) continue; return fail(e); }
  }
  return { ok: true, code: null };
}

export function cleanupLocalFiles({ home, env = process.env, platform = process.platform, checkOnly = false, checkTrashOnly = false, afterSteps = false } = {}) {
  const fail = (note) => ({ ok: false, trashedTo: null, deletedDbPath: null, note });
  // A private home has no Trash, so this cleanup would lose the database for good.
  if (env.BOARD_WORKSPACE && !checkOnly && !checkTrashOnly) return fail('Local files are always kept with --workspace.');
  const cfg = readLocalEnv(home);
  const dbPath = cfg?.DATABASE_URL ? parseSqliteUrl(cfg.DATABASE_URL) : localDbPath(home);
  const exists = fs.existsSync(dbPath);
  const preflight = (opts) => {
    if (!exists) return checkOrphanWal(dbPath, opts);
    if (!env.BOARD_WORKSPACE || checkTrashOnly) {
      const t = checkTrashAvailable(dbPath, { env, platform });
      if (!t.ok) return { ok: false, note: formatTrashStopMessage(dbPath, t.code, opts) };
    }
    return { ok: true, note: '' };
  };
  if (checkTrashOnly) {
    const pre = preflight({});
    return pre.ok ? { ok: true, trashedTo: null, deletedDbPath: null, note: '' } : fail(pre.note);
  }
  const lockPath = localLockPath(home);
  if (probeLocalServerLock(lockPath).held) return fail(`local server lock (${lockPath}) is still held; refusing to delete local files`);
  const pre = preflight({ afterSteps, serverStopped: checkOnly });
  if (!pre.ok) return fail(pre.note);
  if (exists) {
    try {
      if (!checkpointSqliteDbForArchive(dbPath).ok) return fail('Database busy. Close other programs using the database and retry.');
    } catch (e) {
      return fail(`Cannot finish the database checkpoint: ${e.message}. Close other programs and retry.`);
    }
  }
  if (checkOnly) return { ok: true };

  // Move the database to Trash BEFORE removing any service, sidecar, or config files. Never permanently delete it.
  let trashedTo = null;
  if (exists) {
    let trashFailure = null;
    try {
      trashedTo = moveDbToTrash(dbPath, { env, platform });
    } catch (e) {
      trashFailure = sanitizeErrorCode(e);
    }
    if (!trashedTo) return fail(formatTrashStopMessage(dbPath, trashFailure, { afterSteps }));
  }

  const svc = readServerService(home);
  if (svc?.service_path && isKnownServerServicePath(svc.service_path)) {
    try { fs.unlinkSync(svc.service_path); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }

  const files = [
    `${dbPath}-wal`,
    `${dbPath}-shm`,
    lockPath,
    `${lockPath}-wal`,
    `${lockPath}-shm`,
    serverPidPath(home),
    serverLogPath(home),
    `${serverLogPath(home)}.1`,
    serverServicePath(home),
    localEnvPath(home),
  ];
  const notes = [];
  if (trashedTo) notes.push(`moved database to Trash: ${trashedTo}`);
  let ok = true;
  for (const f of files) {
    // Keep the installation marker (last) so uninstall --local can resume after a partial cleanup.
    if (!ok && f === localEnvPath(home)) break;
    try { fs.unlinkSync(f); } catch (e) {
      if (e.code === 'ENOENT') continue;
      ok = false;
      notes.push(`Could not remove ${f}: ${e.message}`);
    }
  }
  return { ok, trashedTo, deletedDbPath: null, note: notes.join('\n') };
}
