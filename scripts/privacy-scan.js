#!/usr/bin/env node
// Scan the working tree, reachable git blobs, commit patches, and commit identities for private terms,
// secrets, unexpected binary/NUL bytes, and metadata-bearing PNGs before a push.
//   node scripts/privacy-scan.js --deny-list /path/outside/the/repo.txt
// The deny-list is private: keep it outside the repository. Hits are reported by location and term number,
// never by the term itself. Exit 0 only when nothing is found.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const SECRETS = [
  ['board secret', /wb[alsim]_[A-Za-z0-9_-]{43,}/],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['AWS key id', /(?<![A-Za-z0-9_])AKIA[0-9A-Z]{16}(?![A-Za-z0-9_])/],
  ['GitHub token', /(?<![A-Za-z0-9_])(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})(?![A-Za-z0-9_])/],
  ['OpenAI-style key', /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/],
  ['Slack token', /(?<![A-Za-z0-9_-])xox[abprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9_-])/],
  ['Google API key', /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])/],
  ['JWT', /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['password in URL', /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:(?!\$\{)[^\s@/]{3,}@/i],
  ['assigned secret', /\b(password|passwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*["'][^"'\s]{12,}["']/i],
];

export const ALLOW_PNG = new Map([
  ['public/icon-180.png', { width: 180, height: 180 }],
  ['public/icon-192.png', { width: 192, height: 192 }],
  ['public/icon-512.png', { width: 512, height: 512 }],
  ['docs/assets/hero-dark.png', { width: 1600, height: 900 }],
  ['docs/assets/hero-light.png', { width: 1600, height: 900 }],
  ['docs/assets/features-dark.png', { width: 1600, height: 680 }],
  ['docs/assets/features-light.png', { width: 1600, height: 680 }],
  ['docs/assets/hero-dark.zh-CN.png', { width: 1600, height: 900 }],
  ['docs/assets/hero-light.zh-CN.png', { width: 1600, height: 900 }],
  ['docs/assets/features-dark.zh-CN.png', { width: 1600, height: 680 }],
  ['docs/assets/features-light.zh-CN.png', { width: 1600, height: 680 }],
]);

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SAFE_PNG_CHUNKS = new Set([
  'IHDR', 'PLTE', 'IDAT', 'IEND', 'tRNS', 'gAMA', 'cHRM', 'sRGB', 'pHYs', 'bKGD', 'sBIT',
]);

const CRC_TABLE = (() => {
  const tbl = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    tbl[i] = c >>> 0;
  }
  return tbl;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export function verifyCleanPng(buf, expected = null) {
  if (!Buffer.isBuffer(buf) || buf.length < 33 || !buf.subarray(0, 8).equals(PNG_SIG)) {
    return 'invalid PNG signature';
  }
  let off = 8;
  let sawIhdr = false;
  let sawIdat = false;
  let sawIend = false;
  while (off < buf.length) {
    if (sawIend) return 'trailing bytes after IEND';
    if (off + 12 > buf.length) return 'truncated PNG chunk header';
    const len = buf.readUInt32BE(off);
    if (len > 0x7fffffff || off + 12 + len > buf.length) return 'truncated PNG chunk body';
    const typeBuf = buf.subarray(off + 4, off + 8);
    for (let i = 0; i < 4; i += 1) {
      const b = typeBuf[i];
      if (!((b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a))) {
        return 'non-ASCII PNG chunk type';
      }
    }
    const type = typeBuf.toString('ascii');
    const dataStart = off + 8;
    const dataEnd = dataStart + len;
    const expectedCrc = buf.readUInt32BE(dataEnd);
    if (crc32(buf.subarray(off + 4, dataEnd)) !== expectedCrc) {
      return `CRC mismatch in chunk ${type}`;
    }
    if (!SAFE_PNG_CHUNKS.has(type)) {
      return `disallowed ancillary/metadata PNG chunk ${type}`;
    }
    if (type === 'IHDR') {
      if (sawIhdr || off !== 8 || len !== 13) return 'invalid IHDR placement or length';
      const w = buf.readUInt32BE(dataStart);
      const h = buf.readUInt32BE(dataStart + 4);
      if (expected && (w !== expected.width || h !== expected.height)) {
        return `PNG dimensions ${w}x${h} do not match expected ${expected.width}x${expected.height}`;
      }
      sawIhdr = true;
    } else {
      if (!sawIhdr) return 'chunk before IHDR';
      if (type === 'IDAT') sawIdat = true;
      if (type === 'IEND') {
        if (len !== 0) return 'non-empty IEND chunk';
        sawIend = true;
      }
    }
    off = dataEnd + 4;
  }
  if (!sawIhdr || !sawIdat || !sawIend) return 'incomplete PNG (missing IHDR/IDAT/IEND)';
  return null;
}

const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true });

function args() {
  const i = process.argv.indexOf('--deny-list');
  const file = i > 0 ? process.argv[i + 1] : null;
  if (!file) {
    process.stderr.write('usage: node scripts/privacy-scan.js --deny-list FILE\n');
    process.exit(2);
  }
  return path.resolve(file);
}

function loadTerms(file, repo) {
  if (file.startsWith(`${repo}${path.sep}`)) {
    process.stderr.write('privacy-scan: the deny-list must live outside the repository\n');
    process.exit(2);
  }
  return fs.readFileSync(file, 'utf8').split('\n').map((line, i) => ({ n: i + 1, term: line.trim() }))
    .filter((t) => t.term && !t.term.startsWith('#'))
    .map((t) => {
      const esc = t.term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // eslint-disable-next-line no-control-regex
      const ascii = /^[\x00-\x7f]+$/.test(t.term);
      return { n: t.n, re: new RegExp(ascii ? `(?<![A-Za-z0-9])${esc}(?![A-Za-z0-9])` : esc, 'i') };
    });
}

function git(argv, opts = {}) {
  return execFileSync('git', argv, { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024, ...opts });
}

function scanText(label, text, terms, out) {
  text.split('\n').forEach((line, i) => {
    for (const t of terms) if (t.re.test(line)) out.deny.push(`${label}:${i + 1} term #${t.n}`);
    for (const [name, re] of SECRETS) if (re.test(line)) out.secret.push(`${label}:${i + 1} ${name}`);
  });
}

function scanBuffer(label, filePath, buf, terms, out) {
  const expectedPng = ALLOW_PNG.get(filePath);
  if (expectedPng) {
    const pngErr = verifyCleanPng(buf, expectedPng);
    if (pngErr) out.binary.push(`${label} (${pngErr})`);
    return;
  }
  if (buf.includes(0)) {
    out.binary.push(`${label} (unexpected NUL/binary bytes)`);
    return;
  }
  let text;
  try {
    text = UTF8_FATAL.decode(buf);
  } catch {
    out.binary.push(`${label} (invalid UTF-8)`);
    return;
  }
  scanText(label, text, terms, out);
}

function main() {
  const repo = git(['rev-parse', '--show-toplevel']).trim();
  const terms = loadTerms(args(), repo);
  const out = { deny: [], secret: [], binary: [] };

  const files = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: repo }).split('\0').filter(Boolean);
  let scannedFiles = 0;
  for (const f of files) {
    const full = path.join(repo, f);
    if (!fs.existsSync(full) || !fs.lstatSync(full).isFile()) continue;
    const buf = fs.readFileSync(full);
    for (const t of terms) if (t.re.test(f)) out.deny.push(`tree name ${f} term #${t.n}`);
    scanBuffer(`tree ${f}`, f, buf, terms, out);
    scannedFiles += 1;
  }

  const commits = git(['rev-list', '--all'], { cwd: repo }).split('\n').filter(Boolean);
  for (const c of commits) {
    const short = c.slice(0, 9);
    scanText(`commit ${short} message`, git(['log', '-1', '--format=%B', c], { cwd: repo }), terms, out);
    const patch = git(['show', '--no-color', '--format=', '--patch', '--no-ext-diff', c], { cwd: repo });
    scanText(`commit ${short} patch`, patch, terms, out);
    for (const name of git(['show', '--format=', '--name-only', c], { cwd: repo }).split('\n').filter(Boolean)) {
      for (const t of terms) if (t.re.test(name)) out.deny.push(`commit ${short} name ${name} term #${t.n}`);
    }
  }

  // Scan all reachable git blob objects (including deleted files or binary history).
  const objLines = git(['rev-list', '--objects', '--all'], { cwd: repo }).split('\n').filter(Boolean);
  let scannedBlobs = 0;
  for (const line of objLines) {
    const sp = line.indexOf(' ');
    if (sp < 0) continue;
    const oid = line.slice(0, sp);
    const objPath = line.slice(sp + 1);
    const type = git(['cat-file', '-t', oid], { cwd: repo }).trim();
    if (type !== 'blob') continue;
    const buf = execFileSync('git', ['cat-file', 'blob', oid], { cwd: repo, maxBuffer: 64 * 1024 * 1024 });
    scanBuffer(`blob ${oid.slice(0, 9)} ${objPath}`, objPath, buf, terms, out);
    scannedBlobs += 1;
  }

  const strictIdentities = process.argv.includes('--strict-identities');
  const identities = [...new Set(git(['log', '--all', '--format=%an <%ae>%n%cn <%ce>'], { cwd: repo }).split('\n').filter(Boolean))];
  for (const ident of identities) {
    for (const [name, re] of SECRETS) if (re.test(ident)) out.secret.push(`commit identity ${name}`);
    const m = /<([^>]+)>\s*$/.exec(ident);
    const email = m ? m[1] : '';
    const isGhNoreply = /@users\.noreply\.github\.com$/i.test(email);
    if (strictIdentities || !isGhNoreply) {
      for (const t of terms) if (t.re.test(ident)) out.deny.push(`commit identity term #${t.n}`);
    }
  }

  for (const h of out.deny) process.stdout.write(`DENY   ${h}\n`);
  for (const h of out.secret) process.stdout.write(`SECRET ${h}\n`);
  for (const h of out.binary) process.stdout.write(`BINARY ${h}\n`);
  process.stdout.write(`privacy-scan: ${terms.length} terms, ${scannedFiles} files, ${scannedBlobs} blobs, ${commits.length} commits, ${identities.length} identities; ` +
    `deny-list hits ${out.deny.length}, secret hits ${out.secret.length}, binary hits ${out.binary.length}\n`);
  process.exit(out.deny.length || out.secret.length || out.binary.length ? 1 : 0);
}

if (process.argv[1] && fs.existsSync(process.argv[1])
    && fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1])) {
  main();
}
