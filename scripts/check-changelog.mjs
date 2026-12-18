#!/usr/bin/env node
// Validate changelog.d/*.md fragments and optionally assemble them into a release section.
// Usage:
//   node scripts/check-changelog.mjs [--dir changelog.d] [--assemble 0.2.0]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SECRETS } from './privacy-scan.js';

const CATEGORIES = ['Added', 'Changed', 'Deprecated', 'Removed', 'Fixed', 'Security'];
const LINE_RE = /^- (Added|Changed|Deprecated|Removed|Fixed|Security): (\S.*)$/;
const NON_ASCII_RE = /[^\x09\x0a\x0d\x20-\x7e]/;
// Official SemVer 2.0.0 grammar (semver.org).
const SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const MAX_LINES = 20;
const MAX_LINE_LEN = 300;
const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true });

export function validateChangelogDir(dir, { requireExists = false } = {}) {
  let st;
  try {
    st = fs.lstatSync(dir);
  } catch (e) {
    if (e.code === 'ENOENT') {
      if (requireExists) {
        return { ok: false, files: [], entries: [], errors: [`${JSON.stringify(dir)}: directory does not exist`] };
      }
      return { ok: true, files: [], entries: [], errors: [] };
    }
    throw e;
  }
  if (st.isSymbolicLink() || !st.isDirectory()) {
    return { ok: false, files: [], entries: [], errors: [`${JSON.stringify(dir)}: must be a regular directory`] };
  }
  const names = fs.readdirSync(dir).sort();
  const files = [];
  const entries = [];
  const errors = [];

  for (const name of names) {
    if (name === 'README.md' || name === '.gitkeep') continue;
    const safeName = JSON.stringify(name);
    const full = path.join(dir, name);
    const fst = fs.lstatSync(full);
    if (fst.isSymbolicLink() || !fst.isFile()) {
      errors.push(`${safeName}: must be a regular file`);
      continue;
    }
    if (!/^[a-z0-9][a-z0-9._-]{0,79}\.md$/.test(name)) {
      errors.push(`${safeName}: filename must be lowercase ASCII ending in .md`);
      continue;
    }
    files.push(name);
    const buf = fs.readFileSync(full);
    if (buf.includes(0)) {
      errors.push(`${safeName}: contains NUL/binary bytes`);
      continue;
    }
    let text;
    try {
      text = UTF8_FATAL.decode(buf);
    } catch {
      errors.push(`${safeName}: invalid UTF-8`);
      continue;
    }
    const rawLines = text.replace(/\r\n/g, '\n').split('\n');
    const nonEmpty = [];
    for (let i = 0; i < rawLines.length; i += 1) {
      const line = rawLines[i];
      if (!line.trim()) continue;
      nonEmpty.push({ num: i + 1, line });
    }
    if (!nonEmpty.length) {
      errors.push(`${safeName}: fragment is empty`);
      continue;
    }
    if (nonEmpty.length > MAX_LINES) {
      errors.push(`${safeName}: too many entries (${nonEmpty.length} > ${MAX_LINES})`);
      continue;
    }
    for (const { num, line } of nonEmpty) {
      if (NON_ASCII_RE.test(line)) {
        errors.push(`${safeName}:${num}: contains non-ASCII character`);
        continue;
      }
      if (line.length > MAX_LINE_LEN) {
        errors.push(`${safeName}:${num}: line exceeds ${MAX_LINE_LEN} characters`);
        continue;
      }
      let hitSecret = false;
      for (const [label, re] of SECRETS) {
        if (re.test(line)) {
          errors.push(`${safeName}:${num}: contains disallowed secret pattern (${label})`);
          hitSecret = true;
          break;
        }
      }
      if (hitSecret) continue;
      const m = LINE_RE.exec(line);
      if (!m) {
        errors.push(`${safeName}:${num}: must start with "- (${CATEGORIES.join('|')}): <summary>"`);
        continue;
      }
      entries.push({ file: name, category: m[1], summary: m[2].trim() });
    }
  }

  return { ok: errors.length === 0, files, entries, errors };
}

export function assembleReleaseNotes(version, entries, date = new Date().toISOString().slice(0, 10)) {
  if (!SEMVER_RE.test(version)) {
    throw new Error(`Invalid SemVer version: ${JSON.stringify(version)}`);
  }
  const byCat = new Map(CATEGORIES.map((c) => [c, []]));
  for (const e of entries) {
    byCat.get(e.category)?.push(e.summary);
  }
  const lines = [`## [${version}] - ${date}`];
  let total = 0;
  for (const cat of CATEGORIES) {
    const items = byCat.get(cat);
    if (!items.length) continue;
    lines.push('', `### ${cat}`, '');
    for (const s of items) {
      lines.push(`- ${s}`);
      total += 1;
    }
  }
  if (total === 0) {
    lines.push('', '### Changed', '', '- Maintenance release.');
  }
  return `${lines.join('\n')}\n`;
}

function parseCli(argv) {
  let dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'changelog.d');
  let explicitDir = false;
  let assemble = null;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--dir') {
      const val = argv[++i];
      if (!val || val.startsWith('--')) throw new Error('--dir requires a non-empty directory path');
      dir = path.resolve(val);
      explicitDir = true;
    } else if (argv[i] === '--assemble') {
      const val = argv[++i];
      if (!val || val.startsWith('--')) throw new Error('--assemble requires a SemVer version');
      assemble = val;
    } else {
      throw new Error(`Unknown argument: ${JSON.stringify(argv[i])}`);
    }
  }
  return { dir, explicitDir, assemble };
}

if (process.argv[1]) {
  let same = false;
  try {
    same = fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1]));
  } catch {
    same = false;
  }
  if (same) {
    try {
      const { dir, explicitDir, assemble } = parseCli(process.argv.slice(2));
      const res = validateChangelogDir(dir, { requireExists: explicitDir });
      if (!res.ok) {
        for (const e of res.errors) process.stderr.write(`changelog: ${e}\n`);
        process.exit(explicitDir && res.errors.some((e) => e.includes('directory does not exist')) ? 2 : 1);
      }
      if (assemble !== null) {
        process.stdout.write(assembleReleaseNotes(assemble, res.entries));
      } else {
        process.stdout.write(`changelog: ok (${res.files.length} fragment(s), ${res.entries.length} entry/entries)\n`);
      }
    } catch (err) {
      process.stderr.write(`changelog: ${err.message}\n`);
      process.exit(2);
    }
  }
}
