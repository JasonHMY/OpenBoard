import crypto from 'node:crypto';

// Agent tokens: "wba_" + 43 base64url characters (32 random bytes). Only sha256 hex is stored.
export const AGENT_TOKEN = /^wba_[A-Za-z0-9_-]{43}$/;
// Board secrets share the 43-char base64url suffix with role prefixes:
// wba_ (agent), wbl_ (login link), wbs_ (session), wbi_ (invite), wbm_ (admin key).
export const BOARD_SECRET_PATTERN = /wb[alsim]_[A-Za-z0-9_-]{43}/;
const BOARD_SECRET_GLOBAL = /wb[alsim]_[A-Za-z0-9_-]{43}/g;
// Owner login links, sessions and invitations use the same shape with their own prefix.
const SECRET = /^(wbl|wbs|wbi)_[A-Za-z0-9_-]{43}$/;

export function newSecret(prefix) {
  return `${prefix}_${crypto.randomBytes(32).toString('base64url')}`;
}

export const newAgentToken = () => newSecret('wba');
export const newAdminKey = () => newSecret('wbm');

export function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

export function isSecretShape(text, prefix) {
  return typeof text === 'string' && SECRET.test(text) && text.startsWith(`${prefix}_`);
}

export function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const x = crypto.createHash('sha256').update(a).digest();
  const y = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(x, y);
}

export function containsBoardSecret(text, adminKey = null) {
  if (typeof text !== 'string' || !text) return false;
  if (BOARD_SECRET_PATTERN.test(text)) return true;
  if (typeof adminKey === 'string' && adminKey.length >= 32 && text.includes(adminKey)) return true;
  return false;
}

export function createRedactor(adminKey = null) {
  const rawAdmin = typeof adminKey === 'string' && adminKey.length >= 32 ? adminKey : null;
  return (text) => {
    let out = String(text);
    if (rawAdmin && out.includes(rawAdmin)) out = out.split(rawAdmin).join('wbm_****');
    out = out
      .replace(BOARD_SECRET_GLOBAL, (m) => `${m.slice(0, 4)}****`)
      .replace(/Bearer\s+\S+/gi, 'Bearer ****');
    return out;
  };
}

// For anything that leaves the process as text (logs, CLI messages): hide board secrets and bearer values.
export function redact(text, adminKey = null) {
  return createRedactor(adminKey)(text);
}
