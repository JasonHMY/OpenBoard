import net from 'node:net';

// Small HTTP helpers shared by every route.
export const BODY_LIMIT = 256 * 1024;

export class HttpError extends Error {
  constructor(status, body, headers = {}) {
    super(typeof body?.error === 'string' ? body.error : `HTTP ${status}`);
    this.status = status;
    this.body = body;
    this.headers = headers;
  }
}

export const SECURITY_HEADERS = Object.freeze({
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'cache-control': 'no-store',
});

export function send(res, status, body, headers = {}) {
  const text = body === undefined ? '' : JSON.stringify(body);
  res.writeHead(status, {
    ...SECURITY_HEADERS,
    ...(body === undefined ? {} : { 'content-type': 'application/json; charset=utf-8' }),
    ...headers,
  });
  res.end(text);
}

export async function readJson(req) {
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') throw new HttpError(415, { error: 'json_required', message: 'Send Content-Type: application/json' });
  const length = Number(req.headers['content-length'] || 0);
  if (length > BODY_LIMIT) throw new HttpError(413, { error: 'too_large', message: 'Request body is over 256 KB' });
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > BODY_LIMIT) throw new HttpError(413, { error: 'too_large', message: 'Request body is over 256 KB' });
    chunks.push(chunk);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (!text.trim()) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw new HttpError(400, { error: 'bad_json', message: 'The body is not valid JSON' });
  }
}

export function bearer(req) {
  const header = req.headers.authorization;
  if (typeof header !== 'string') return null;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return m ? m[1] : null;
}

function normalizeIp(raw) {
  if (typeof raw !== 'string') return null;
  let s = raw.trim();
  if (!s) return null;
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  const zone = s.indexOf('%');
  if (zone !== -1) s = s.slice(0, zone);
  if (/^::ffff:/i.test(s)) {
    const v4 = s.slice(7);
    if (net.isIP(v4) === 4) return v4;
  }
  const kind = net.isIP(s);
  if (!kind) return null;
  if (kind === 6) {
    const groups = expandIpv6(s.toLowerCase());
    if (groups && groups.slice(0, 5).every((g) => g === '0000') && groups[5] === 'ffff') {
      const hi = parseInt(groups[6], 16);
      const lo = parseInt(groups[7], 16);
      return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    }
  }
  return s.toLowerCase();
}

function expandIpv6(ip) {
  let s = ip;
  if (s.includes('.')) {
    const lastColon = s.lastIndexOf(':');
    const v4 = s.slice(lastColon + 1).split('.').map(Number);
    if (v4.length === 4 && v4.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)) {
      const hi = ((v4[0] << 8) | v4[1]).toString(16);
      const lo = ((v4[2] << 8) | v4[3]).toString(16);
      s = `${s.slice(0, lastColon)}:${hi}:${lo}`;
    }
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (fill < 0 || left.length + right.length + fill !== 8) return null;
  const groups = [...left, ...Array(fill).fill('0'), ...right];
  return groups.map((g) => g.padStart(4, '0'));
}

function isPrivateOrLoopback(ip) {
  if (net.isIP(ip) === 4) {
    const [a, b] = ip.split('.').map(Number);
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }
  const groups = expandIpv6(ip);
  if (!groups) return false;
  const first = parseInt(groups[0], 16);
  const allZeroPrefix = groups.slice(0, 7).every((g) => g === '0000');
  if (allZeroPrefix && (groups[7] === '0001' || groups[7] === '0000')) return true;
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  return false;
}

function bucketIp(ip) {
  if (net.isIP(ip) === 6) {
    const groups = expandIpv6(ip);
    if (groups) return `${groups.slice(0, 4).join(':')}::/64`;
  }
  return ip;
}

export function clientIp(req, { trustProxy = false } = {}) {
  const peer = normalizeIp(req?.socket?.remoteAddress || '');
  if (!peer) return 'unknown';
  if (!trustProxy || !isPrivateOrLoopback(peer)) return bucketIp(peer);
  const xffRaw = req?.headers?.['x-forwarded-for'];
  const xffText = Array.isArray(xffRaw) ? xffRaw.join(',') : (typeof xffRaw === 'string' ? xffRaw : '');
  if (!xffText) return bucketIp(peer);
  const hops = [];
  for (const part of xffText.split(',')) {
    const ip = normalizeIp(part);
    if (ip) hops.push(ip);
  }
  if (!hops.length) return bucketIp(peer);
  for (let i = hops.length - 1; i >= 0; i -= 1) {
    if (!isPrivateOrLoopback(hops[i])) return bucketIp(hops[i]);
  }
  return bucketIp(hops[hops.length - 1]);
}
