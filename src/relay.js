import crypto from 'node:crypto';
import dns from 'node:dns';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { readManifest, readToken, tokenPath } from './install.js';

// Host-side push wakeup engine for OpenBoard.
// Talks only to the public agent HTTP API (fetch_replies, delivery_permit, ack_replies),
// enforces host-side target allowlists, dual-layer SSRF IP checks, snapshot-bound route_version
// permits, crash-safe 3-phase state persistence, and OS kernel flock exclusion.

export const RELAY_STATE_VERSION = 1;
export const RELAY_TARGETS_VERSION = 1;
const MAX_TARGETS_BYTES = 1024 * 1024;
const MAX_STATE_BYTES = 4 * 1024 * 1024;
const MAX_STATE_WRITE_BYTES = MAX_STATE_BYTES - 64 * 1024;
const MAX_STATE_ENTRIES = 5000;
const DEFAULT_TIMEOUT_MS = 8000;
const TERMINAL_STATUSES = new Set(['delivered_acked', 'checking_acked', 'failed_acked', 'skipped_terminal']);
const CHANNEL_TO_TARGET_TYPE = Object.freeze({
  'push-webhook': 'webhook',
  'push-t3': 't3',
  'push-openbot': 'openbot',
});

export class RelayError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export const relayTargetsPath = (home) => path.join(home, 'relay-targets.json');
export const relayStatePath = (home) => path.join(home, 'relay-state.json');
export const relayLockPath = (home) => path.join(home, 'relay.lock');

function stripBrackets(host) {
  if (typeof host !== 'string') return '';
  if (host.startsWith('[') && host.endsWith(']')) return host.slice(1, -1);
  return host;
}

function parseIpv4Octets(ip) {
  const parts = ip.split('.');
  if (parts.length !== 4) return null;
  const out = [];
  for (const p of parts) {
    if (!/^(0|[1-9][0-9]{0,2})$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    out.push(n);
  }
  return out;
}

function classifyIpv4Octets(a, b, c) {
  if (a === 127) return 'loopback';
  if (a === 0) return 'blocked';
  if (a === 10) return 'blocked';
  if (a === 100 && b >= 64 && b <= 127) return 'blocked';
  if (a === 169 && b === 254) return 'blocked';
  if (a === 172 && b >= 16 && b <= 31) return 'blocked';
  if (a === 192 && b === 0 && c === 0) return 'blocked';
  if (a === 192 && b === 0 && c === 2) return 'blocked';
  if (a === 192 && b === 168) return 'blocked';
  if (a === 198 && (b === 18 || b === 19)) return 'blocked';
  if (a === 198 && b === 51 && c === 100) return 'blocked';
  if (a === 203 && b === 0 && c === 113) return 'blocked';
  if (a >= 224) return 'blocked';
  return 'public';
}

function parseIpv6Hextets(addr) {
  if (typeof addr !== 'string' || !addr || addr.includes('%')) return null;
  let normalized = addr.toLowerCase();
  if (normalized.includes('.')) {
    const lastColon = normalized.lastIndexOf(':');
    if (lastColon < 0) return null;
    const octets = parseIpv4Octets(normalized.slice(lastColon + 1));
    if (!octets) return null;
    const hi = ((octets[0] << 8) | octets[1]).toString(16);
    const lo = ((octets[2] << 8) | octets[3]).toString(16);
    normalized = `${normalized.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = normalized.split('::');
  if (halves.length > 2) return null;
  const parsePart = (part) => {
    if (!part) return [];
    const tokens = part.split(':');
    const nums = [];
    for (const tok of tokens) {
      if (!/^[0-9a-f]{1,4}$/.test(tok)) return null;
      nums.push(parseInt(tok, 16));
    }
    return nums;
  };
  const left = parsePart(halves[0]);
  if (left === null) return null;
  const right = halves.length === 2 ? parsePart(halves[1]) : [];
  if (right === null) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return [...left, ...new Array(missing).fill(0), ...right];
}

export function classifyIp(rawIp) {
  const clean = stripBrackets(String(rawIp ?? '').trim());
  if (!clean || clean.includes('%') || /\s/.test(clean)) return 'blocked';
  const kind = net.isIP(clean);
  if (kind === 4) {
    const octets = parseIpv4Octets(clean);
    return octets ? classifyIpv4Octets(octets[0], octets[1], octets[2]) : 'blocked';
  }
  if (kind === 6) {
    const h = parseIpv6Hextets(clean);
    if (!h) return 'blocked';
    const zero0to4 = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0 && h[4] === 0;
    // ::1 loopback
    if (zero0to4 && h[5] === 0 && h[6] === 0 && h[7] === 1) return 'loopback';
    // IPv4-mapped ::ffff:0:0/96 -> delegate to exact IPv4 classification
    if (zero0to4 && h[5] === 0xffff) {
      return classifyIpv4Octets(h[6] >> 8, h[6] & 0xff, h[7] >> 8);
    }
    // Allowlist global unicast 2000::/3 excluding Teredo, Documentation, ORCHID, 6to4
    if ((h[0] & 0xe000) !== 0x2000) return 'blocked';
    if (h[0] === 0x2002) return 'blocked'; // 6to4
    if (h[0] === 0x2001) {
      if (h[1] === 0x0000) return 'blocked'; // Teredo
      if (h[1] === 0x0db8) return 'blocked'; // Documentation
      if ((h[1] & 0xfff0) === 0x0010 || (h[1] & 0xfff0) === 0x0020) return 'blocked'; // ORCHID
    }
    return 'public';
  }
  return 'blocked';
}

export function isAllowedUrlIp(rawIp, protocol, allowLocalHttp = false) {
  const cls = classifyIp(rawIp);
  if (protocol === 'http:') return Boolean(allowLocalHttp) && cls === 'loopback';
  if (protocol === 'https:') return cls === 'public' || (Boolean(allowLocalHttp) && cls === 'loopback');
  return false;
}

function readStrictPrivateJson(file, { maxBytes, allowMissing = false } = {}) {
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  let fd;
  try {
    fd = fs.openSync(file, flags);
  } catch (e) {
    if (allowMissing && e.code === 'ENOENT') return null;
    if (e.code === 'ELOOP') throw new RelayError('insecure_file', `${file} must not be a symlink`);
    throw e;
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new RelayError('insecure_file', `${file} must be a regular file`);
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) {
      throw new RelayError('insecure_file', `${file} must be owned by the current user`);
    }
    if ((st.mode & 0o777) !== 0o600) {
      throw new RelayError('insecure_file', `${file} must have exact mode 0600`);
    }
    if (st.size > maxBytes) {
      throw new RelayError('file_too_large', `${file} exceeds maximum size of ${maxBytes} bytes`);
    }
    const raw = fs.readFileSync(fd, 'utf8');
    return JSON.parse(raw);
  } finally {
    fs.closeSync(fd);
  }
}

function writeAtomicPrivateJson(file, data, { compact = false } = {}) {
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  try {
    const existing = fs.lstatSync(file);
    if (existing.isSymbolicLink() || !existing.isFile()) {
      throw new RelayError('insecure_file', `${file} must be a regular file, not a symlink`);
    }
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const tmp = `${file}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  const flags = fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0);
  const fd = fs.openSync(tmp, flags, 0o600);
  try {
    const text = compact ? `${JSON.stringify(data)}\n` : `${JSON.stringify(data, null, 2)}\n`;
    const buf = Buffer.from(text, 'utf8');
    fs.writeFileSync(fd, buf);
    fs.fchmodSync(fd, 0o600);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

export function loadRelayTargets(home) {
  const data = readStrictPrivateJson(relayTargetsPath(home), { maxBytes: MAX_TARGETS_BYTES, allowMissing: true });
  if (data === null) return { version: RELAY_TARGETS_VERSION, targets: {} };
  if (!data || typeof data !== 'object' || Array.isArray(data) || !data.targets || typeof data.targets !== 'object' || Array.isArray(data.targets)) {
    throw new RelayError('invalid_targets', 'relay-targets.json must be { version: 1, targets: { ... } }');
  }
  return { version: data.version ?? RELAY_TARGETS_VERSION, targets: data.targets };
}

export function loadRelayState(home) {
  const data = readStrictPrivateJson(relayStatePath(home), { maxBytes: MAX_STATE_BYTES, allowMissing: true });
  if (data === null) return { version: RELAY_STATE_VERSION, snapshots: {}, items: {} };
  if (!data || typeof data !== 'object' || Array.isArray(data) || !data.items || typeof data.items !== 'object' || Array.isArray(data.items)) {
    throw new RelayError('invalid_state', 'relay-state.json must be { version: 1, items: { ... } }');
  }
  const snapshots = data.snapshots && typeof data.snapshots === 'object' && !Array.isArray(data.snapshots)
    ? data.snapshots
    : {};
  return { version: RELAY_STATE_VERSION, snapshots, items: data.items };
}

export function saveRelayState(home, state, { maxBytes = MAX_STATE_WRITE_BYTES } = {}) {
  const items = state.items || {};
  const snapshots = state.snapshots && typeof state.snapshots === 'object' && !Array.isArray(state.snapshots)
    ? state.snapshots
    : {};

  // Strip fetch-time target snapshots from any item that has already moved past 'fetched',
  // and GC snapshots not referenced by any live 'fetched' item.
  const liveSnapIds = new Set();
  for (const item of Object.values(items)) {
    if (!item || typeof item !== 'object') continue;
    if (item.status === 'fetched') {
      if (typeof item.fetched_targets_snapshot_id === 'string' && item.fetched_targets_snapshot_id) {
        liveSnapIds.add(item.fetched_targets_snapshot_id);
      }
    } else {
      delete item.fetched_targets_snapshot_id;
      delete item.fetched_targets_fps;
    }
  }
  const prunedSnapshots = {};
  for (const id of liveSnapIds) {
    if (Object.prototype.hasOwnProperty.call(snapshots, id)) {
      prunedSnapshots[id] = snapshots[id];
    }
  }
  state.snapshots = prunedSnapshots;

  const terminalSorted = () => Object.entries(items)
    .filter(([, v]) => TERMINAL_STATUSES.has(v?.status))
    .sort((a, b) => String(a[1]?.updated_at || '').localeCompare(String(b[1]?.updated_at || '')));

  // 1. Cap total entries by evicting oldest terminal entries first.
  const entriesCount = Object.keys(items).length;
  if (entriesCount > MAX_STATE_ENTRIES) {
    const terminal = terminalSorted();
    const excess = entriesCount - MAX_STATE_ENTRIES;
    for (let i = 0; i < Math.min(excess, terminal.length); i += 1) {
      delete items[terminal[i][0]];
    }
  }

  // 2. Enforce strict serialized byte budget below MAX_STATE_BYTES by evicting oldest terminal items,
  //    always preserving non-terminal (fetched / sending / *_pending_ack) entries.
  const limitBytes = Math.min(maxBytes, MAX_STATE_BYTES);
  const payload = { version: RELAY_STATE_VERSION, snapshots: prunedSnapshots, items };
  let serializedBytes = Buffer.byteLength(`${JSON.stringify(payload)}\n`, 'utf8');
  if (serializedBytes > limitBytes) {
    const terminal = terminalSorted();
    let idx = 0;
    while (serializedBytes > limitBytes && idx < terminal.length) {
      const batchEnd = Math.min(terminal.length, idx + Math.max(1, Math.ceil((terminal.length - idx) / 4)));
      for (; idx < batchEnd; idx += 1) {
        delete items[terminal[idx][0]];
      }
      serializedBytes = Buffer.byteLength(`${JSON.stringify(payload)}\n`, 'utf8');
    }
  }
  if (serializedBytes > limitBytes) {
    throw new RelayError(
      'state_too_large',
      `relay-state.json exceeds maximum size (${serializedBytes} > ${limitBytes} bytes) even after evicting terminal items`,
    );
  }

  writeAtomicPrivateJson(relayStatePath(home), payload, { compact: true });
}

// Acquire an exclusive OS-level kernel flock owned directly by this Node process's file descriptor.
// The short-lived helper locks the inherited fd 3 and exits; the lock remains held by Node's open
// file description until release() closes fd or this process exits/is SIGKILLed.
export function acquireRelayLock(home) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const file = relayLockPath(home);
  const flags = fs.constants.O_CREAT | fs.constants.O_RDWR | (fs.constants.O_NOFOLLOW || 0);
  let fd;
  try {
    fd = fs.openSync(file, flags, 0o600);
  } catch (e) {
    if (e.code === 'ELOOP') throw new RelayError('insecure_file', `${file} must not be a symlink`);
    throw e;
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new RelayError('insecure_file', `${file} must be a regular file`);
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) {
      throw new RelayError('insecure_file', `${file} must be owned by the current user`);
    }
    fs.fchmodSync(fd, 0o600);

    const pyCode = 'import fcntl, sys\ntry:\n fcntl.flock(3, fcntl.LOCK_EX | fcntl.LOCK_NB)\nexcept BlockingIOError:\n sys.exit(11)\n';
    let r = spawnSync('python3', ['-c', pyCode], { stdio: ['ignore', 'ignore', 'pipe', fd] });
    if (r.error && r.error.code === 'ENOENT') {
      r = spawnSync('flock', ['-n', '3'], { stdio: ['ignore', 'ignore', 'pipe', fd] });
      if (r.status === 1) {
        throw new RelayError('relay_locked', 'Another relay instance is already running');
      }
    }
    if (r.error) throw new RelayError('lock_failed', `Failed to acquire relay flock: ${r.error.message}`);
    if (r.status === 11) throw new RelayError('relay_locked', 'Another relay instance is already running');
    if (r.status !== 0) {
      throw new RelayError('lock_failed', `Failed to acquire relay flock (exit ${r.status})`);
    }
  } catch (err) {
    try { fs.closeSync(fd); } catch {}
    throw err;
  }

  let released = false;
  return {
    fd,
    path: file,
    release() {
      if (released) return;
      released = true;
      try { fs.closeSync(fd); } catch {}
    },
  };
}

function sha256Hex(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

function canonicalJson(val) {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(val).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(val[k])}`).join(',')}}`;
}

function targetConfigFingerprint(target) {
  if (!target || typeof target !== 'object' || Array.isArray(target)) return null;
  return sha256Hex(canonicalJson({
    type: target.type ?? null,
    url: target.url ?? null,
    allow_local_http: target.allow_local_http === true,
    command: target.command ?? null,
    args: Array.isArray(target.args) ? target.args : [],
    allowed_destinations: Array.isArray(target.allowed_destinations) ? [...target.allowed_destinations].sort() : null,
  }));
}

function snapshotTargetsFingerprints(targetsMap) {
  const out = {};
  for (const [name, cfg] of Object.entries(targetsMap || {})) {
    const fp = targetConfigFingerprint(cfg);
    if (fp) out[name] = fp;
  }
  return out;
}

function validateWebhookUrlPreflight(target) {
  if (typeof target.url !== 'string' || !target.url.trim()) {
    return { ok: false, reason: 'invalid_webhook_url' };
  }
  let u;
  try {
    u = new URL(target.url);
  } catch {
    return { ok: false, reason: 'invalid_webhook_url' };
  }
  if (u.username || u.password) return { ok: false, reason: 'webhook_credentials_forbidden' };
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false, reason: 'invalid_webhook_scheme' };
  const allowLocal = target.allow_local_http === true;
  if (u.protocol === 'http:' && !allowLocal) return { ok: false, reason: 'webhook_http_forbidden' };
  const host = stripBrackets(u.hostname);
  if (!host) return { ok: false, reason: 'invalid_webhook_url' };
  // Layer 1: check IP literals BEFORE creating any socket/request (Node skips lookup for literals).
  if (net.isIP(host) !== 0) {
    if (!isAllowedUrlIp(host, u.protocol, allowLocal)) {
      return { ok: false, reason: 'webhook_ip_blocked' };
    }
  }
  return { ok: true, url: u, allowLocal };
}

function resolveAuthorizedTarget(targetsMap, { agentId, channel, route }) {
  const expectedType = CHANNEL_TO_TARGET_TYPE[channel];
  if (!expectedType) return { ok: false, reason: 'unsupported_channel' };
  if (!route || typeof route !== 'object' || Array.isArray(route)) return { ok: false, reason: 'invalid_route' };
  const targetName = route.target;
  if (typeof targetName !== 'string' || !targetName) return { ok: false, reason: 'unknown_target' };
  if (!Object.prototype.hasOwnProperty.call(targetsMap, targetName)) return { ok: false, reason: 'unknown_target' };
  const target = targetsMap[targetName];
  if (!target || typeof target !== 'object' || Array.isArray(target)) return { ok: false, reason: 'invalid_target' };
  if (target.type !== expectedType) return { ok: false, reason: 'target_type_mismatch' };
  if (!Array.isArray(target.allowed_agent_ids) || target.allowed_agent_ids.length === 0 ||
      !target.allowed_agent_ids.every((x) => typeof x === 'string' && x.length > 0)) {
    return { ok: false, reason: 'missing_agent_allowlist' };
  }
  if (!target.allowed_agent_ids.includes(agentId)) return { ok: false, reason: 'target_not_allowed' };

  if (expectedType === 'webhook') {
    const pre = validateWebhookUrlPreflight(target);
    if (!pre.ok) return pre;
    return {
      ok: true,
      targetName,
      target,
      destination: pre.url.href,
      urlInfo: pre,
      fingerprint: sha256Hex(canonicalJson({ channel, targetName, url: pre.url.href, allow_local_http: pre.allowLocal })),
    };
  }

  // push-t3 / push-openbot: mandatory non-empty allowed_destinations allowlist (fail closed).
  if (!Array.isArray(target.allowed_destinations) || target.allowed_destinations.length === 0 ||
      !target.allowed_destinations.every((x) => typeof x === 'string' && x.length > 0)) {
    return { ok: false, reason: 'missing_destination_allowlist' };
  }
  const destination = expectedType === 't3' ? route.thread_id : route.agent_id;
  if (typeof destination !== 'string' || !destination) return { ok: false, reason: 'missing_route_destination' };
  if (!target.allowed_destinations.includes(destination)) return { ok: false, reason: 'destination_not_allowed' };
  if (typeof target.command !== 'string' || !path.isAbsolute(target.command)) {
    return { ok: false, reason: 'invalid_target_command' };
  }
  const args = target.args === undefined ? [] : target.args;
  if (!Array.isArray(args) || !args.every((a) => typeof a === 'string')) {
    return { ok: false, reason: 'invalid_target_args' };
  }
  return {
    ok: true,
    targetName,
    target: { ...target, args },
    destination,
    fingerprint: sha256Hex(canonicalJson({ channel, targetName, command: target.command, args, destination })),
  };
}

async function deliverWebhook({ urlInfo, target, payload, idempotencyKey, dnsLookup }) {
  const { url: u, allowLocal } = urlInfo;
  const timeoutMs = Number.isInteger(target.timeout_ms) && target.timeout_ms >= 50 && target.timeout_ms <= 60000
    ? target.timeout_ms
    : DEFAULT_TIMEOUT_MS;
  const rawBody = Buffer.from(JSON.stringify(payload), 'utf8');
  const headers = {
    'content-type': 'application/json',
    'content-length': String(rawBody.length),
    'x-board-instance-id': String(payload.board_instance_id || ''),
    'x-board-agent-id': String(payload.agent_id || ''),
    'x-board-idempotency-key': idempotencyKey,
  };
  if (typeof target.secret === 'string' && target.secret.length > 0) {
    headers['x-board-signature-256'] = `sha256=${crypto.createHmac('sha256', target.secret).update(rawBody).digest('hex')}`;
  }

  const resolveDns = dnsLookup || ((hostname) => dns.promises.lookup(hostname, { all: true, verbatim: true }));
  // Layer 2: custom lookup validates EVERY resolved IP and passes verified IP(s) directly to connect.
  const lookup = (hostname, opts, cb) => {
    const clean = stripBrackets(hostname);
    if (net.isIP(clean) !== 0) {
      if (!isAllowedUrlIp(clean, u.protocol, allowLocal)) {
        const err = new Error('webhook_ip_blocked');
        err.code = 'WEBHOOK_IP_BLOCKED';
        return cb(err);
      }
      const family = net.isIP(clean);
      return opts && opts.all ? cb(null, [{ address: clean, family }]) : cb(null, clean, family);
    }
    Promise.resolve()
      .then(() => resolveDns(clean))
      .then((records) => {
        if (!Array.isArray(records) || records.length === 0) {
          const err = new Error('dns_empty');
          err.code = 'WEBHOOK_DNS_EMPTY';
          return cb(err);
        }
        const verified = [];
        for (const rec of records) {
          const addr = rec?.address;
          const family = rec?.family || net.isIP(stripBrackets(String(addr || '')));
          if (!addr || !isAllowedUrlIp(addr, u.protocol, allowLocal)) {
            const err = new Error('webhook_ip_blocked');
            err.code = 'WEBHOOK_IP_BLOCKED';
            return cb(err);
          }
          verified.push({ address: addr, family });
        }
        if (opts && opts.all) return cb(null, verified);
        return cb(null, verified[0].address, verified[0].family);
      })
      .catch((err) => cb(err));
  };

  const client = u.protocol === 'https:' ? https : http;
  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const req = client.request(
      {
        protocol: u.protocol,
        hostname: stripBrackets(u.hostname),
        port: u.port || undefined,
        path: `${u.pathname}${u.search}`,
        method: 'POST',
        headers,
        agent: false,
        lookup,
        timeout: timeoutMs,
      },
      (res) => {
        res.resume();
        res.on('end', () => {
          const code = res.statusCode || 0;
          if (code >= 200 && code <= 299) return done({ outcome: 'delivered', reason: '' });
          if (code >= 300 && code <= 399) return done({ outcome: 'failed', reason: 'webhook_redirect_blocked' });
          if (code >= 400 && code <= 499) return done({ outcome: 'failed', reason: `webhook_http_${code}` });
          return done({ outcome: 'checking', reason: `webhook_http_5xx_${code}` });
        });
        res.on('error', () => done({ outcome: 'checking', reason: 'delivery_disconnect' }));
      },
    );
    req.on('timeout', () => {
      const err = new Error('delivery_timeout');
      err.code = 'DELIVERY_TIMEOUT';
      req.destroy(err);
    });
    req.on('error', (err) => {
      if (err?.code === 'WEBHOOK_IP_BLOCKED') return done({ outcome: 'failed', reason: 'webhook_ip_blocked' });
      if (err?.code === 'DELIVERY_TIMEOUT') return done({ outcome: 'checking', reason: 'delivery_timeout' });
      return done({ outcome: 'checking', reason: 'delivery_disconnect' });
    });
    req.end(rawBody);
  });
}

function sanitizedChildEnv() {
  const out = {};
  for (const k of ['PATH', 'HOME', 'USER', 'LANG', 'LC_ALL', 'TMPDIR', 'TZ', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_STATE_HOME']) {
    if (process.env[k] !== undefined) out[k] = process.env[k];
  }
  return out;
}

async function deliverCommand({ target, payload }) {
  const timeoutMs = Number.isInteger(target.timeout_ms) && target.timeout_ms >= 50 && target.timeout_ms <= 60000
    ? target.timeout_ms
    : DEFAULT_TIMEOUT_MS;
  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    const child = spawn(target.command, target.args, {
      shell: false,
      env: sanitizedChildEnv(),
      stdio: ['pipe', 'ignore', 'ignore'],
    });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGKILL'); } catch {}
    }, timeoutMs);

    child.on('error', () => {
      clearTimeout(timer);
      done({ outcome: 'failed', reason: 'command_spawn_failed' });
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      if (timedOut || signal) return done({ outcome: 'checking', reason: 'delivery_timeout' });
      if (code === 0) return done({ outcome: 'delivered', reason: '' });
      return done({ outcome: 'failed', reason: `command_exit_${code}` });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(`${JSON.stringify(payload)}\n`);
  });
}

async function boardGet(baseUrl, apiPath, token) {
  const res = await fetch(`${baseUrl.replace(/\/$/, '')}${apiPath}`, {
    method: 'GET',
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(15000),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  return { status: res.status, data };
}

async function boardPost(baseUrl, apiPath, token, body) {
  const res = await fetch(`${baseUrl.replace(/\/$/, '')}${apiPath}`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  return { status: res.status, data };
}

function matchesWireReplyId(wireId, replyIdStr) {
  if (typeof wireId === 'string') return wireId === replyIdStr;
  if (typeof wireId === 'number') return Number.isSafeInteger(wireId) && String(wireId) === replyIdStr;
  return false;
}

async function completePendingAck({ home, state, item, baseUrl, token, hooks }) {
  const ackStatus = item.status === 'delivered_pending_ack'
    ? 'delivered'
    : item.status === 'failed_pending_ack'
      ? 'failed'
      : 'checking';
  const receipt = { reply_id: item.reply_id_str, status: ackStatus };
  if (ackStatus !== 'delivered' && item.reason) receipt.refusal = item.reason;
  if (hooks?.beforeAck) await hooks.beforeAck(item, receipt);
  const ackRes = await boardPost(baseUrl, '/api/v1/ack_replies', token, { receipts: [receipt] });
  if (ackRes.status === 401) return { outcome: 'revoked' };
  if (ackRes.status === 200 && Array.isArray(ackRes.data?.receipts) && ackRes.data.receipts.length === 1) {
    const rec = ackRes.data.receipts[0];
    if (!rec || !matchesWireReplyId(rec.reply_id, item.reply_id_str)) {
      return { outcome: 'ack_deferred' };
    }
    const recStatus = rec.status;
    if (recStatus === ackStatus) {
      item.status = `${ackStatus}_acked`;
      item.updated_at = new Date().toISOString();
      saveRelayState(home, state);
      return { outcome: ackStatus };
    }
    if (recStatus === 'withdrawn' || recStatus === 'not-found') {
      item.status = 'skipped_terminal';
      item.reason = recStatus;
      item.updated_at = new Date().toISOString();
      saveRelayState(home, state);
      return { outcome: 'skipped' };
    }
    if (recStatus === 'delivered' || recStatus === 'checking' || recStatus === 'failed') {
      item.status = 'skipped_terminal';
      item.reason = `server_receipt_${recStatus}`;
      item.updated_at = new Date().toISOString();
      saveRelayState(home, state);
      return { outcome: 'skipped' };
    }
  }
  return { outcome: 'ack_deferred' };
}

function normalizeBoardUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    const pathname = u.pathname.replace(/\/+$/, '');
    return `${u.protocol}//${u.host}${pathname}`;
  } catch {
    return raw.trim().replace(/\/+$/, '');
  }
}

export function discoverRelayAgents(home, targetsMap, { baseUrl = null } = {}) {
  const ids = new Set();
  for (const t of Object.values(targetsMap || {})) {
    if (Array.isArray(t?.allowed_agent_ids)) {
      for (const id of t.allowed_agent_ids) {
        if (typeof id === 'string' && id) ids.add(id);
      }
    }
  }
  const expectedUrl = baseUrl ? normalizeBoardUrl(baseUrl) : null;
  const agents = [];
  for (const id of [...ids].sort()) {
    const file = tokenPath(home, id);
    if (!fs.existsSync(file)) continue;
    if (expectedUrl) {
      let manifest = null;
      try {
        manifest = readManifest(home, id);
      } catch {
        continue;
      }
      const agentUrl = normalizeBoardUrl(manifest?.board_url);
      if (!manifest || agentUrl !== expectedUrl) {
        continue;
      }
    }
    try {
      const token = readToken(home, id);
      if (token) agents.push({ id, token });
    } catch {
      // Skip unreadable token file.
    }
  }
  return agents;
}

export async function runRelayOnce({
  home,
  baseUrl,
  agents = null,
  dnsLookup = null,
  hooks = null,
  lockHeld = false,
}) {
  const lock = lockHeld ? null : acquireRelayLock(home);
  const summary = { delivered: 0, checking: 0, failed: 0, skipped: 0, revoked: 0, errors: 0 };
  try {
    const targetsDoc = loadRelayTargets(home);
    const state = loadRelayState(home);
    const activeAgents = agents ?? discoverRelayAgents(home, targetsDoc.targets, { baseUrl });

    const recordCount = (outcome) => {
      if (outcome === 'delivered') summary.delivered += 1;
      else if (outcome === 'checking') summary.checking += 1;
      else if (outcome === 'failed') summary.failed += 1;
      else if (outcome === 'revoked') summary.revoked += 1;
      else if (outcome === 'skipped') summary.skipped += 1;
      else if (outcome === 'ack_deferred') summary.errors += 1;
    };

    const currentTargetsSnapshot = snapshotTargetsFingerprints(targetsDoc.targets);
    const currentTargetsSnapshotId = sha256Hex(canonicalJson(currentTargetsSnapshot));

    for (const ag of activeAgents) {
      // Verify token's server-authoritative agent identity BEFORE fetching, mutating state, or acking.
      const me = await boardGet(baseUrl, '/api/v1/me', ag.token);
      if (me.status === 401) {
        summary.revoked += 1;
        continue;
      }
      if (me.status !== 200 || typeof me.data?.agent?.id !== 'string' || me.data.agent.id !== ag.id) {
        summary.errors += 1;
        continue;
      }

      const MAX_PAGES = 20;
      let after = '0';
      let agentRevoked = false;
      for (let page = 0; page < MAX_PAGES && !agentRevoked; page += 1) {
        const fetchBody = page === 0 ? { limit: 20 } : { after, limit: 20 };
        const fetched = await boardPost(baseUrl, '/api/v1/fetch_replies', ag.token, fetchBody);
        if (fetched.status === 401) {
          summary.revoked += 1;
          break;
        }
        if (fetched.status !== 200) {
          summary.errors += 1;
          break;
        }
        const instanceId = fetched.data.board_instance_id;
        const snapshotVersion = fetched.data.route_version;
        if (typeof instanceId !== 'string' || !instanceId || !Number.isInteger(snapshotVersion) || snapshotVersion < 1) {
          summary.errors += 1;
          break;
        }
        const replies = Array.isArray(fetched.data.replies) ? fetched.data.replies : [];

        // Persist newly fetched snapshot bindings (route_version + deduplicated snapshot ID in state.snapshots)
        // BEFORE hooks/send so a crash + rebind OR crash + relay-targets.json edit + restart
        // NEVER forgets the original binding, NEVER silently redirects, and never bloats relay-state.json!
        let stateDirty = false;
        for (const r of replies) {
          const replyIdStr = String(r.reply_id_str ?? r.reply_id);
          const dedupKey = `${instanceId}:${ag.id}:${replyIdStr}`;
          if (!state.items[dedupKey]) {
            state.snapshots[currentTargetsSnapshotId] = currentTargetsSnapshot;
            state.items[dedupKey] = {
              board_instance_id: instanceId,
              agent_id: ag.id,
              reply_id_str: replyIdStr,
              route_version: snapshotVersion,
              fetched_targets_snapshot_id: currentTargetsSnapshotId,
              bound_target_fp: null,
              status: 'fetched',
              reason: '',
              updated_at: new Date().toISOString(),
            };
            stateDirty = true;
          }
        }
        if (stateDirty) saveRelayState(home, state);

        if (hooks?.afterFetch) await hooks.afterFetch({ agent: ag, fetched: fetched.data });

        for (const r of replies) {
          if (agentRevoked) break;
          const replyIdStr = String(r.reply_id_str ?? r.reply_id);
          const dedupKey = `${instanceId}:${ag.id}:${replyIdStr}`;
          const item = state.items[dedupKey];

          if (TERMINAL_STATUSES.has(item.status)) {
            summary.skipped += 1;
            continue;
          }

          // Crash recovery: already finished transport, only pending ack -> NEVER resend!
          if (item.status === 'delivered_pending_ack' || item.status === 'checking_pending_ack' || item.status === 'failed_pending_ack') {
            const ackOut = await completePendingAck({ home, state, item, baseUrl, token: ag.token, hooks });
            if (ackOut.outcome === 'revoked') { agentRevoked = true; summary.revoked += 1; break; }
            recordCount(ackOut.outcome);
            continue;
          }

          // Crash recovery: interrupted mid-flight while 'sending' -> outcome unknown, ack checking, NEVER resend!
          if (item.status === 'sending') {
            item.status = 'checking_pending_ack';
            item.reason = 'interrupted_during_delivery';
            item.updated_at = new Date().toISOString();
            saveRelayState(home, state);
            const ackOut = await completePendingAck({ home, state, item, baseUrl, token: ag.token, hooks });
            if (ackOut.outcome === 'revoked') { agentRevoked = true; summary.revoked += 1; break; }
            recordCount(ackOut.outcome);
            continue;
          }

          // Normal path ('fetched'): request snapshot-bound delivery_permit using the ORIGINAL item.route_version.
          const permit = await boardPost(baseUrl, '/api/v1/delivery_permit', ag.token, {
            reply_id: replyIdStr,
            expected_route_version: item.route_version,
          });
          if (permit.status === 401) {
            agentRevoked = true;
            summary.revoked += 1;
            break;
          }
          if (permit.status !== 200) {
            const errCode = permit.data?.error || '';
            if (errCode === 'reply_held') {
              summary.skipped += 1;
              continue;
            }
            if (errCode === 'route_changed') {
              item.status = 'checking_pending_ack';
              item.reason = 'route_changed_before_send';
              item.updated_at = new Date().toISOString();
              saveRelayState(home, state);
              const ackOut = await completePendingAck({ home, state, item, baseUrl, token: ag.token, hooks });
              if (ackOut.outcome === 'revoked') { agentRevoked = true; summary.revoked += 1; break; }
              recordCount(ackOut.outcome);
              continue;
            }
            if (errCode === 'route_not_admin_bound') {
              item.status = 'checking_pending_ack';
              item.reason = 'route_not_admin_bound';
              item.updated_at = new Date().toISOString();
              saveRelayState(home, state);
              const ackOut = await completePendingAck({ home, state, item, baseUrl, token: ag.token, hooks });
              if (ackOut.outcome === 'revoked') { agentRevoked = true; summary.revoked += 1; break; }
              recordCount(ackOut.outcome);
              continue;
            }
            if (errCode === 'already_acked' || errCode === 'message_withdrawn' || permit.status === 404) {
              item.status = 'skipped_terminal';
              item.reason = errCode || 'not_found';
              item.updated_at = new Date().toISOString();
              saveRelayState(home, state);
              summary.skipped += 1;
              continue;
            }
            // not_push_channel / permission_denied: leave unacked on board, never send.
            summary.skipped += 1;
            continue;
          }

          // Strictly verify ALL server-authoritative fields on the 200 permit response before acting.
          const permitValid = Boolean(
            permit.data &&
            permit.data.permitted === true &&
            typeof permit.data.agent_id === 'string' &&
            permit.data.agent_id === ag.id &&
            typeof permit.data.board_instance_id === 'string' &&
            permit.data.board_instance_id === instanceId &&
            typeof permit.data.reply_id_str === 'string' &&
            permit.data.reply_id_str === replyIdStr &&
            permit.data.route_version === item.route_version,
          );
          if (!permitValid) {
            summary.errors += 1;
            break;
          }

          // Local host allowlist & preflight validation using the server-verified agent_id.
          const authTarget = resolveAuthorizedTarget(targetsDoc.targets, {
            agentId: permit.data.agent_id,
            channel: permit.data.channel,
            route: permit.data.route,
          });
          if (!authTarget.ok) {
            item.status = 'failed_pending_ack';
            item.reason = authTarget.reason;
            item.updated_at = new Date().toISOString();
            saveRelayState(home, state);
            const ackOut = await completePendingAck({ home, state, item, baseUrl, token: ag.token, hooks });
            if (ackOut.outcome === 'revoked') { agentRevoked = true; summary.revoked += 1; break; }
            recordCount(ackOut.outcome);
            continue;
          }

          // Enforce immutable host target binding from initial fetch AND prior bound_target_fp:
          // if the host target's URL, command, args, type, or destination allowlist changed after fetch
          // (or if snapshot is missing/corrupted), fail closed to checking with ZERO sends!
          const currentTargetCfgFp = targetConfigFingerprint(authTarget.target);
          const snapMap = typeof item.fetched_targets_snapshot_id === 'string' &&
            Object.prototype.hasOwnProperty.call(state.snapshots, item.fetched_targets_snapshot_id)
            ? state.snapshots[item.fetched_targets_snapshot_id]
            : item.fetched_targets_fps;
          const fetchedTargetCfgFp = snapMap &&
            typeof snapMap === 'object' &&
            Object.prototype.hasOwnProperty.call(snapMap, authTarget.targetName)
            ? snapMap[authTarget.targetName]
            : null;
          if (!fetchedTargetCfgFp || fetchedTargetCfgFp !== currentTargetCfgFp ||
              (item.bound_target_fp && item.bound_target_fp !== authTarget.fingerprint)) {
            item.status = 'checking_pending_ack';
            item.reason = 'target_binding_changed';
            item.updated_at = new Date().toISOString();
            saveRelayState(home, state);
            const ackOut = await completePendingAck({ home, state, item, baseUrl, token: ag.token, hooks });
            if (ackOut.outcome === 'revoked') { agentRevoked = true; summary.revoked += 1; break; }
            recordCount(ackOut.outcome);
            continue;
          }

          // Phase 1: write 'sending' + bound_target_fp to disk BEFORE touching transport.
          item.bound_target_fp = authTarget.fingerprint;
          item.status = 'sending';
          item.updated_at = new Date().toISOString();
          saveRelayState(home, state);

          if (hooks?.beforeTransport) await hooks.beforeTransport(item, authTarget);

          const idempotencyKey = dedupKey;
          const payload = {
            board_instance_id: instanceId,
            agent_id: permit.data.agent_id,
            reply_id_str: replyIdStr,
            kind: r.kind || 'reply',
            project: r.project,
            card_key: r.key ?? r.card_key ?? null,
            question_id_str: r.question_id_str || null,
            text: r.text,
            destination: authTarget.destination,
            idempotency_key: idempotencyKey,
          };

          // Phase 2: transport execution.
          const delivery = authTarget.target.type === 'webhook'
            ? await deliverWebhook({
              urlInfo: authTarget.urlInfo,
              target: authTarget.target,
              payload,
              idempotencyKey,
              dnsLookup,
            })
            : await deliverCommand({
              target: authTarget.target,
              payload,
            });

          // Phase 3: persist transport result BEFORE ack_replies so a crash here never resends.
          item.status = `${delivery.outcome}_pending_ack`;
          item.reason = delivery.reason || '';
          item.updated_at = new Date().toISOString();
          saveRelayState(home, state);

          const ackOut = await completePendingAck({ home, state, item, baseUrl, token: ag.token, hooks });
          if (ackOut.outcome === 'revoked') { agentRevoked = true; summary.revoked += 1; break; }
          recordCount(ackOut.outcome);
        }

        if (agentRevoked) break;
        const nextAfterRaw = fetched.data.next_after_str ?? (fetched.data.next_after !== undefined ? String(fetched.data.next_after) : '');
        const hasMore = fetched.data.has_more === undefined ? replies.length >= 20 : Boolean(fetched.data.has_more);
        if (!hasMore || !nextAfterRaw || !/^\d+$/.test(nextAfterRaw)) break;
        if (BigInt(nextAfterRaw) <= BigInt(after)) break;
        after = nextAfterRaw;
      }
    }

    return summary;
  } finally {
    if (lock) lock.release();
  }
}

export function startRelayLoop({ home, baseUrl, intervalMs = 5000, onCycle = null, onError = null }) {
  const lock = acquireRelayLock(home);
  let stopped = false;
  let timer = null;
  let inFlight = null;

  const tick = () => {
    if (stopped || inFlight) return;
    inFlight = (async () => {
      try {
        const res = await runRelayOnce({ home, baseUrl, lockHeld: true });
        if (onCycle) onCycle(res);
      } catch (err) {
        if (onError) onError(err);
      } finally {
        inFlight = null;
        if (!stopped) timer = setTimeout(tick, intervalMs);
      }
    })();
  };
  timer = setTimeout(tick, 0);

  return {
    async stop() {
      if (stopped) {
        if (inFlight) await inFlight;
        return;
      }
      stopped = true;
      if (timer) clearTimeout(timer);
      if (inFlight) await inFlight;
      lock.release();
    },
  };
}
