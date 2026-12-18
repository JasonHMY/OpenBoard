// Server settings come from the environment only. Defaults are safe for a single machine.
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
  if (adminKey.length < 32) throw new Error('BOARD_ADMIN_KEY is missing or shorter than 32 characters: run ./bin/board setup');
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL is missing');
  const tz = env.BOARD_TZ || 'UTC';
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
  } catch {
    throw new Error(`BOARD_TZ is not a valid IANA time zone: ${tz}`);
  }
  const previewOrigins = parsePreviewOrigins(env.BOARD_PREVIEW_ORIGINS ?? '', parsed.origin);
  return Object.freeze({
    port,
    host,
    publicUrl,
    publicOrigin: parsed.origin,
    https: parsed.protocol === 'https:',
    adminKey,
    databaseUrl: env.DATABASE_URL,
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
  const out = new Set();
  for (const item of items) {
    if (/[\s;*'"]/.test(item)) {
      throw new Error(`BOARD_PREVIEW_ORIGINS contains invalid or wildcard origin: ${item}`);
    }
    let u;
    try {
      u = new URL(item);
    } catch {
      throw new Error(`BOARD_PREVIEW_ORIGINS contains an invalid URL origin: ${item}`);
    }
    if (u.protocol !== 'https:') {
      throw new Error(`BOARD_PREVIEW_ORIGINS entries must use https: ${item}`);
    }
    if (u.username || u.password) {
      throw new Error(`BOARD_PREVIEW_ORIGINS entries must not include credentials: ${item}`);
    }
    if ((u.pathname && u.pathname !== '/') || u.search || u.hash) {
      throw new Error(`BOARD_PREVIEW_ORIGINS entries must be bare origins without path, query, or hash: ${item}`);
    }
    if (u.origin === publicOrigin) {
      throw new Error('BOARD_PREVIEW_ORIGINS must not include the board own origin');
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
