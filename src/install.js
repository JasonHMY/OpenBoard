import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { redact } from './secrets.js';

// The machine-side half of adding and removing an agent: the local manifest, the entry marker block,
// the token file, undo in reverse, and the residue scan used by `board doctor <id>`.
export const MANIFEST_VERSION = 1;

export function boardHome(env = process.env) {
  if (env.BOARD_HOME) return path.resolve(env.BOARD_HOME);
  const base = env.XDG_CONFIG_HOME || path.join(env.HOME || os.homedir(), '.config');
  return path.join(base, 'workboard-core');
}

export const agentsDir = (home) => path.join(home, 'agents');
export const tokenPath = (home, id) => path.join(agentsDir(home), `wb-agent.${id}.token`);
export const manifestPath = (home, id) => path.join(agentsDir(home), `wb-agent.${id}.manifest.json`);
export const defaultEntryPath = (home, id) => path.join(agentsDir(home), `wb-agent.${id}.md`);
export const markerBegin = (id) => `<!-- wb-agent:${id} begin -->`;
export const markerEnd = (id) => `<!-- wb-agent:${id} end -->`;
export const machineName = (env = process.env) => env.BOARD_MACHINE || os.hostname();

const sha = (text) => crypto.createHash('sha256').update(text, 'utf8').digest('hex');

export function ensureAgentsDir(home) {
  fs.mkdirSync(agentsDir(home), { recursive: true, mode: 0o700 });
  fs.chmodSync(home, 0o700);
  fs.chmodSync(agentsDir(home), 0o700);
}

export function newManifest(id, env = process.env) {
  return { manifest_version: MANIFEST_VERSION, agent_id: id, machine: machineName(env), created_at: new Date().toISOString(), entries: [] };
}

export function readManifest(home, id) {
  try {
    return JSON.parse(fs.readFileSync(manifestPath(home, id), 'utf8'));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
}

export function saveManifest(home, manifest) {
  ensureAgentsDir(home);
  const file = manifestPath(home, manifest.agent_id);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, file);
}

// Write-ahead: the entry is saved as pending before the change, then marked done with its hash.
export function beginEntry(home, manifest, entry) {
  const full = { seq: manifest.entries.length + 1, ...entry, status: 'pending' };
  manifest.entries.push(full);
  saveManifest(home, manifest);
  return full;
}

export function finishEntry(home, manifest, entry, extra = {}) {
  Object.assign(entry, extra, { status: 'done' });
  saveManifest(home, manifest);
}

// Runs one install step. A step that throws is marked failed: it wrote nothing, so undo skips it.
export function step(home, manifest, entry, action) {
  const e = beginEntry(home, manifest, entry);
  let extra;
  try {
    extra = action();
  } catch (err) {
    e.status = 'failed';
    saveManifest(home, manifest);
    throw err;
  }
  finishEntry(home, manifest, e, extra ?? {});
  return e;
}

export function entryBlock(id, lines) {
  return [markerBegin(id), ...lines, markerEnd(id)].join('\n');
}

// Inserts the block into a file (created when missing). Returns what undo needs.
export function insertBlock(file, id, block) {
  let existing = null;
  try {
    existing = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  if (existing !== null && existing.includes(markerBegin(id))) throw new Error(`${file} already has a block for ${id}`);
  let sep = '';
  if (existing) sep = existing.endsWith('\n\n') ? '' : existing.endsWith('\n') ? '\n' : '\n\n';
  if (existing === null) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `${block}\n`, { flag: 'wx' });
  } else {
    fs.appendFileSync(file, `${sep}${block}\n`);
  }
  return { created_file: existing === null, sep, sha256: sha(block) };
}

export function writeStandalone(file, block) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, `${block}\n`, { flag: 'wx', mode: 0o600 });
  return { sha256: sha(`${block}\n`) };
}

export function writeToken(home, id, token) {
  ensureAgentsDir(home);
  const file = tokenPath(home, id);
  fs.writeFileSync(file, `${token}\n`, { flag: 'wx', mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return file;
}

export function readToken(home, id) {
  return fs.readFileSync(tokenPath(home, id), 'utf8').trim();
}

// Undo one entry. Returns { ok, note }. A file changed since install is left alone unless force is set.
// Files are only ever deleted at the exact paths an install of this id creates, whatever the manifest says.
export function undoEntry(home, entry, id, { force = false } = {}) {
  switch (entry.type) {
    case 'site_agent_row':
      return { ok: true, note: 'site row is revoked, never deleted' };
    case 'secret_ref':
      if (path.resolve(String(entry.path)) !== tokenPath(home, id)) return { ok: false, note: 'unexpected token path; not touched' };
      return removeFile(entry.path, null, force);
    case 'file_created':
      if (path.resolve(String(entry.path)) !== defaultEntryPath(home, id)) return { ok: false, note: 'unexpected file path; not touched' };
      return removeFile(entry.path, entry.sha256, force);
    case 'marker_block':
      return removeBlock(entry, id, force);
    default:
      return { ok: false, note: `unknown entry type ${entry.type}` };
  }
}

function removeFile(file, expected, force) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { ok: true, note: 'already gone' };
    throw e;
  }
  if (expected && sha(text) !== expected && !force) return { ok: false, note: `${file} changed since install; not removed (use --force)` };
  fs.unlinkSync(file);
  return { ok: true, note: 'removed' };
}

function removeBlock(entry, id, force) {
  if (typeof entry.path !== 'string' || !path.isAbsolute(entry.path)) return { ok: false, note: 'marker block path is not absolute; not touched' };
  let text;
  try {
    text = fs.readFileSync(entry.path, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { ok: true, note: 'file already gone' };
    throw e;
  }
  const begin = text.indexOf(markerBegin(id));
  if (begin < 0) return { ok: true, note: 'block already gone' };
  const endAt = text.indexOf(markerEnd(id), begin);
  if (endAt < 0) return { ok: false, note: `${entry.path} has a begin marker without an end marker; fix it by hand` };
  let end = endAt + markerEnd(id).length;
  const block = text.slice(begin, end);
  if (entry.sha256 && sha(block) !== entry.sha256 && !force) {
    return { ok: false, note: `the block in ${entry.path} changed since install; not removed (use --force)` };
  }
  let start = begin;
  if (text[end] === '\n') end += 1;
  if (entry.sep && text.slice(start - entry.sep.length, start) === entry.sep) start -= entry.sep.length;
  const rest = text.slice(0, start) + text.slice(end);
  if (entry.created_file && !rest.trim()) {
    fs.unlinkSync(entry.path);
    return { ok: true, note: 'removed the block and the file it created' };
  }
  fs.writeFileSync(entry.path, rest);
  return { ok: true, note: 'removed the block' };
}

// Undo every entry in reverse order, then delete the local manifest. Stops at the first entry it must not undo.
export function undoManifest(home, manifest, { force = false } = {}) {
  const id = manifest.agent_id;
  const steps = [];
  for (const entry of [...manifest.entries].sort((a, b) => b.seq - a.seq)) {
    if (entry.status === 'failed' || entry.undone_at) {
      steps.push({ seq: entry.seq, type: entry.type, path: entry.path, ok: true, note: entry.undone_at ? 'already undone' : 'never written' });
      continue;
    }
    const result = undoEntry(home, entry, id, { force });
    steps.push({ seq: entry.seq, type: entry.type, path: entry.path, ...result });
    if (!result.ok) return { ok: false, steps };
    entry.undone_at = new Date().toISOString();
    if (fs.existsSync(manifestPath(home, id))) saveManifest(home, manifest);
  }
  try {
    fs.unlinkSync(manifestPath(home, id));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  return { ok: true, steps };
}

// Whole-word match: the characters around the id may not be letters, digits or "-".
export function idPattern(id) {
  const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(^|[^A-Za-z0-9-])${escaped}(?=$|[^A-Za-z0-9-])`);
}

const SECRETISH = /(\.token$|\.env$|secret|credential|token)/i;

// Find every mention of the id under the given paths. Excerpts never show secrets.
export function scanForId(paths, id, { maxBytes = 5 * 1024 * 1024, filesOnly = false } = {}) {
  const re = idPattern(id);
  const hits = [];
  const seen = new Set();
  const visit = (p) => {
    let st;
    try {
      st = fs.lstatSync(p);
    } catch (e) {
      if (e.code === 'ENOENT') return;
      throw e;
    }
    if (seen.has(p)) return;
    seen.add(p);
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      if (filesOnly) return;
      if (re.test(path.basename(p))) hits.push({ path: p, why: 'directory name' });
      for (const name of fs.readdirSync(p)) visit(path.join(p, name));
      return;
    }
    if (!st.isFile()) return;
    if (re.test(path.basename(p))) hits.push({ path: p, why: 'file name' });
    if (st.size > maxBytes) return;
    const text = fs.readFileSync(p, 'utf8');
    text.split('\n').forEach((line, i) => {
      if (!re.test(line)) return;
      hits.push({ path: p, line: i + 1, excerpt: SECRETISH.test(path.basename(p)) ? undefined : mask(line).slice(0, 160) });
    });
  };
  for (const p of paths) visit(path.resolve(p));
  return hits;
}

export const mask = redact;

// Files under the given paths that hold the token whose sha256 is given. Directories are walked; nothing is printed.
export function scanForToken(paths, tokenSha256, { maxBytes = 5 * 1024 * 1024 } = {}) {
  const hits = [];
  const walk = (p) => {
    let st;
    try {
      st = fs.lstatSync(p);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) return;
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(p)) walk(path.join(p, name));
      return;
    }
    if (!st.isFile() || st.size > maxBytes) return;
    const text = fs.readFileSync(p, 'utf8');
    for (const m of text.matchAll(/wba_[A-Za-z0-9_-]{43}/g)) {
      if (sha(m[0]) === tokenSha256) {
        hits.push(p);
        return;
      }
    }
  };
  for (const p of paths) walk(path.resolve(p));
  return hits;
}
