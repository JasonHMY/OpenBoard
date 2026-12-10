#!/usr/bin/env node
// Scan the working tree and every commit for private terms and secrets before a push.
//   node scripts/privacy-scan.js --deny-list /path/outside/the/repo.txt
// The deny-list is private: keep it outside the repository. Hits are reported by location and term number,
// never by the term itself. Exit 0 only when nothing is found.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const SECRETS = [
  ['board secret', /\bwb[alsi]_[A-Za-z0-9_-]{43}\b/],
  ['private key', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ['AWS key id', /\bAKIA[0-9A-Z]{16}\b/],
  ['GitHub token', /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/],
  ['OpenAI-style key', /\bsk-[A-Za-z0-9_-]{20,}\b/],
  ['Slack token', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ['Google API key', /\bAIza[0-9A-Za-z_-]{35}\b/],
  ['JWT', /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/],
  ['password in URL', /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:(?!\$\{)[^\s@/]{3,}@/i],
  ['assigned secret', /\b(password|passwd|secret|api[_-]?key|access[_-]?token)\s*[:=]\s*["'][^"'\s]{12,}["']/i],
];

function args() {
  const i = process.argv.indexOf('--deny-list');
  const file = i > 0 ? process.argv[i + 1] : null;
  if (!file) {
    process.stderr.write('usage: node scripts/privacy-scan.js --deny-list FILE\n');
    process.exit(2);
  }
  return path.resolve(file);
}

function loadTerms(file) {
  const repo = git(['rev-parse', '--show-toplevel']).trim();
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

function git(argv) {
  return execFileSync('git', argv, { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
}

function scanText(label, text, terms, out) {
  text.split('\n').forEach((line, i) => {
    for (const t of terms) if (t.re.test(line)) out.deny.push(`${label}:${i + 1} term #${t.n}`);
    for (const [name, re] of SECRETS) if (re.test(line)) out.secret.push(`${label}:${i + 1} ${name}`);
  });
}

const terms = loadTerms(args());
const out = { deny: [], secret: [] };

const files = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard']).split('\0').filter(Boolean);
let scannedFiles = 0;
for (const f of files) {
  if (!fs.existsSync(f) || !fs.statSync(f).isFile()) continue;
  const buf = fs.readFileSync(f);
  for (const t of terms) if (t.re.test(f)) out.deny.push(`tree name ${f} term #${t.n}`);
  if (buf.includes(0)) continue;
  scanText(`tree ${f}`, buf.toString('utf8'), terms, out);
  scannedFiles += 1;
}

const commits = git(['rev-list', '--all']).split('\n').filter(Boolean);
for (const c of commits) {
  const short = c.slice(0, 9);
  scanText(`commit ${short} message`, git(['log', '-1', '--format=%B', c]), terms, out);
  const patch = git(['show', '--no-color', '--format=', '--patch', '--no-ext-diff', c]);
  scanText(`commit ${short} patch`, patch, terms, out);
  for (const name of git(['show', '--format=', '--name-only', c]).split('\n').filter(Boolean)) {
    for (const t of terms) if (t.re.test(name)) out.deny.push(`commit ${short} name ${name} term #${t.n}`);
  }
}
const identities = new Set(git(['log', '--all', '--format=%an <%ae>%n%cn <%ce>']).split('\n').filter(Boolean));

for (const h of out.deny) process.stdout.write(`DENY   ${h}\n`);
for (const h of out.secret) process.stdout.write(`SECRET ${h}\n`);
process.stdout.write(`privacy-scan: ${terms.length} terms, ${scannedFiles} files, ${commits.length} commits; ` +
  `deny-list hits ${out.deny.length}, secret hits ${out.secret.length}; commit identities ${identities.size} (not scanned)\n`);
process.exit(out.deny.length || out.secret.length ? 1 : 0);
