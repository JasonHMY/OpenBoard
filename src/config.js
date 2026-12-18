import { parseSqliteUrl } from './db-sqlite.js';

// Server settings come from the environment only (pure: zero filesystem side effects).
// Defaults are safe for a single machine.
export function loadConfig(env = process.env) {
  const port = intIn(env.BOARD_PORT ?? '8080', 1, 65535, 'BOARD_PORT');
  const host = env.BOARD_HOST || '127.0.0.1';
  const publicUrl = trimSlash(env.BOARD_PUBLIC_URL || `http://127.0.0.1:${port}`);
  let parsed;
  try {
    parsed = new URL(publicUrl);
  } catch {
    throw new Error('BOARD_PUBLIC_URL must be an absolute http(s) URL');
  }
  if (!/^https?:$/.test(parsed.protocol)) throw new Error('BOARD_PUBLIC_URL must be http or https');
  const adminKey = env.BOARD_ADMIN_KEY || '';
  if (adminKey.length < 32) throw new Error('BOARD_ADMIN_KEY is missing or shorter than 32 characters: run ./bin/board up or ./bin/board setup');
  const databaseUrl = env.DATABASE_URL || '';
  if (!databaseUrl) throw new Error('DATABASE_URL is missing');
  if (databaseUrl.startsWith('sqlite:')) {
    parseSqliteUrl(databaseUrl);
  } else if (!/^postgres(?:ql)?:\/\//i.test(databaseUrl)) {
    throw new Error('DATABASE_URL must start with postgres://, postgresql://, or sqlite:');
  }
  const tz = env.BOARD_TZ || 'UTC';
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
  } catch {
    throw new Error(`BOARD_TZ is not a valid IANA time zone: ${tz}`);
  }
  const previewOrigins = parsePreviewOrigins(env.BOARD_PREVIEW_ORIGINS ?? '', parsed.origin);
  const localLockPath = env.BOARD_LOCAL_LOCK ? String(env.BOARD_LOCAL_LOCK).trim() : null;
  const sqliteSyncRaw = env.BOARD_SQLITE_SYNC ? String(env.BOARD_SQLITE_SYNC).trim().toLowerCase() : null;
  if (sqliteSyncRaw && !['full', 'normal'].includes(sqliteSyncRaw)) {
    throw new Error('BOARD_SQLITE_SYNC must be full or normal');
  }
  return Object.freeze({
    port,
    host,
    publicUrl,
    publicOrigin: parsed.origin,
    https: parsed.protocol === 'https:',
    adminKey,
    databaseUrl,
    storage: databaseUrl.startsWith('sqlite:') ? 'sqlite' : 'postgres',
    sqliteSync: sqliteSyncRaw,
    localLockPath,
    tz,
    previewOrigins,
    agentRatePerMinute: intIn(env.BOARD_AGENT_RATE ?? '120', 1, 100000, 'BOARD_AGENT_RATE'),
    loginLinkMinutes: intIn(env.BOARD_LOGIN_LINK_MINUTES ?? '15', 1, 1440, 'BOARD_LOGIN_LINK_MINUTES'),
    sessionDays: intIn(env.BOARD_SESSION_DAYS ?? '7', 1, 365, 'BOARD_SESSION_DAYS'),
  });
}

function parsePreviewOrigins(raw, publicOrigin) {
  if (typeof raw !== 'string' || !raw.trim()) return Object.freeze([]);
  const items = raw.split(',').map((s) => s.trim()).filter(Boolean);
  if (items.length > 20) throw new Error('BOARD_PREVIEW_ORIGINS allows at most 20 origins');
  const SAFE_HOST = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*|\[[0-9a-f:]+\])$/i;
  const out = new Set();
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    const tag = `BOARD_PREVIEW_ORIGINS entry #${i + 1}`;
    // Never echo raw values in error messages: they may contain pasted credentials or tokens.
    if (/[\u0000-\u0020\u007f;%*'"]/.test(item)) {
      throw new Error(`${tag} contains invalid, encoded, or wildcard characters`);
    }
    if (item.includes('?') || item.includes('#')) {
      throw new Error(`${tag} must be a bare origin without query or fragment`);
    }
    let u;
    try {
      u = new URL(item);
    } catch {
      throw new Error(`${tag} is not a valid URL origin`);
    }
    if (u.protocol !== 'https:') {
      throw new Error(`${tag} must use https`);
    }
    if (u.username || u.password) {
      throw new Error(`${tag} must not include credentials`);
    }
    if ((u.pathname && u.pathname !== '/') || u.search || u.hash) {
      throw new Error(`${tag} must be a bare origin without path, query, or fragment`);
    }
    if (!SAFE_HOST.test(u.hostname) || /[\u0000-\u0020\u007f;%*'"]/.test(u.origin)) {
      throw new Error(`${tag} has an invalid hostname`);
    }
    if (u.origin === publicOrigin) {
      throw new Error(`${tag} must not match the board own origin`);
    }
    out.add(u.origin);
  }
  return Object.freeze([...out]);
}

function intIn(raw, min, max, name) {
  const n = Number(raw);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} must be an integer from ${min} to ${max}`);
  return n;
}

function trimSlash(url) {
  return url.replace(/\/+$/, '');
}
