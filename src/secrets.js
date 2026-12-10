import crypto from 'node:crypto';

// Agent tokens: "wba_" + 43 base64url characters (32 random bytes). Only sha256 hex is stored.
export const AGENT_TOKEN = /^wba_[A-Za-z0-9_-]{43}$/;
// Owner login links, sessions and invitations use the same shape with their own prefix.
const SECRET = /^(wbl|wbs|wbi)_[A-Za-z0-9_-]{43}$/;

export function newSecret(prefix) {
  return `${prefix}_${crypto.randomBytes(32).toString('base64url')}`;
}

export const newAgentToken = () => newSecret('wba');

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

// For anything that leaves the process as text (logs, CLI messages): hide board secrets and bearer values.
export function redact(text) {
  return String(text)
    .replace(/wb[alsi]_[A-Za-z0-9_-]{43}/g, (m) => `${m.slice(0, 4)}****`)
    .replace(/Bearer\s+\S+/gi, 'Bearer ****');
}
