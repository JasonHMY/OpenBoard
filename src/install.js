import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { redact } from './secrets.js';
import { acquireRelayLock, loadRelayState, loadRelayTargets, normalizeBoardUrl, relayLockPath, relayServes, relayStatePath, relayTargetsPath, saveRelayState } from './relay.js';

// The machine-side half of adding and removing an agent: the local manifest, the entry marker block,
// the token file, undo in reverse, and the residue scan used by `board doctor <id>`.
export const MANIFEST_VERSION = 1;

export function boardHome(env = process.env) {
  if (env.BOARD_HOME) return path.resolve(env.BOARD_HOME);
  const base = env.XDG_CONFIG_HOME || path.join(env.HOME || os.homedir(), '.config');
  return path.join(base, 'openboard');
}

export const agentsDir = (home) => path.join(home, 'agents');
export const hooksDir = (home) => path.join(home, 'hooks');
export const tokenPath = (home, id) => path.join(agentsDir(home), `wb-agent.${id}.token`);
export const manifestPath = (home, id) => path.join(agentsDir(home), `wb-agent.${id}.manifest.json`);
export const defaultEntryPath = (home, id) => path.join(agentsDir(home), `wb-agent.${id}.md`);
export const hookScriptPath = (home, id) => path.join(hooksDir(home), `wb-hook.${id}.mjs`);
export const hookMarkerBegin = (id) => `# wb-hook:${id} begin`;
export const hookMarkerEnd = (id) => `# wb-hook:${id} end`;
export const hookEntryId = (id) => `wb-hook:${id}`;
export const relayServicePath = (home) => path.join(home, 'relay-service.json');
export const relayPidPath = (home) => path.join(home, 'relay.pid');
export const relayLogPath = (home) => path.join(home, 'relay.log');
export const LAUNCHD_PLIST_NAME = 'io.openboard.relay.plist';
export const SYSTEMD_UNIT_NAME = 'openboard-relay.service';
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
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error(`${file} must be a regular file, not a symlink`);
    }
    existing = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  if (existing !== null && existing.includes(markerBegin(id))) throw new Error(`${file} already has a block for ${id}`);
  let sep = '';
  if (existing) sep = existing.endsWith('\n\n') ? '' : existing.endsWith('\n') ? '\n' : '\n\n';
  let createdDirs = 0;
  if (existing === null) {
    const first = fs.mkdirSync(path.dirname(file), { recursive: true });
    if (first) createdDirs = Math.min(2, path.relative(first, file).split(path.sep).length);
    fs.writeFileSync(file, `${block}\n`, { flag: 'wx' });
  } else {
    fs.appendFileSync(file, `${sep}${block}\n`);
  }
  return { created_file: existing === null, created_dirs: createdDirs, sep, sha256: sha(block) };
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
      return removeBlock(home, entry, id, force);
    case 'relay_binding':
      return { ok: true, note: 'relay membership handled with the registration' };
    case 'hook_file':
      return undoHookFile(home, entry, id, force);
    case 'hook_config_entry':
      return undoHookConfigEntry(entry, id, force);
    default:
      return { ok: false, note: `unknown entry type ${entry.type}` };
  }
}

const isRawJson = (v) => Boolean(v && typeof v === 'object' && typeof JSON.isRawJSON === 'function' && JSON.isRawJSON(v));
const isPlainJsonObject = (v) => Boolean(v && typeof v === 'object' && !Array.isArray(v) && !isRawJson(v));

function canonicalJson(val) {
  if (isRawJson(val)) return val.rawJSON;
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(val).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(val[k])}`).join(',')}}`;
}

// Fail closed if any JSON object in `src` contains duplicate keys (which JSON.parse would silently drop).
function assertNoDuplicateJsonKeys(src) {
  const stack = []; // entries: { kind: 'obj'|'arr', keys?: Set<string>, expectKey?: boolean }
  let i = 0;
  const n = src.length;
  const skipWs = () => {
    while (i < n && (src[i] === ' ' || src[i] === '\t' || src[i] === '\n' || src[i] === '\r')) i += 1;
  };
  const readJsonString = () => {
    const start = i;
    i += 1; // skip opening "
    while (i < n) {
      const ch = src[i];
      if (ch === '\\') { i += 2; continue; }
      if (ch === '"') {
        i += 1;
        return JSON.parse(src.slice(start, i));
      }
      i += 1;
    }
    throw new Error('unterminated JSON string');
  };
  while (i < n) {
    skipWs();
    if (i >= n) break;
    const ch = src[i];
    const top = stack[stack.length - 1];
    if (ch === '{') {
      stack.push({ kind: 'obj', keys: new Set(), expectKey: true });
      i += 1;
      continue;
    }
    if (ch === '[') {
      stack.push({ kind: 'arr' });
      i += 1;
      continue;
    }
    if (ch === '}' || ch === ']') {
      stack.pop();
      i += 1;
      continue;
    }
    if (ch === ',') {
      if (top && top.kind === 'obj') top.expectKey = true;
      i += 1;
      continue;
    }
    if (ch === ':') {
      if (top && top.kind === 'obj') top.expectKey = false;
      i += 1;
      continue;
    }
    if (ch === '"') {
      const str = readJsonString();
      if (top && top.kind === 'obj' && top.expectKey) {
        if (top.keys.has(str)) {
          throw new Error(`JSON object has duplicate key "${str}"; refusing lossless-unsafe rewrite`);
        }
        top.keys.add(str);
        top.expectKey = false;
      }
      continue;
    }
    i += 1;
  }
}

function parseLosslessJson(src, fileLabel) {
  let doc;
  try {
    assertNoDuplicateJsonKeys(src);
    doc = JSON.parse(src, (_k, value, ctx) => {
      if (typeof value === 'number' && ctx && typeof ctx.source === 'string' && String(value) !== ctx.source) {
        if (typeof JSON.rawJSON !== 'function') {
          throw new Error(`number ${ctx.source} cannot be preserved losslessly`);
        }
        return JSON.rawJSON(ctx.source);
      }
      return value;
    });
  } catch (e) {
    throw new Error(`${fileLabel} cannot be parsed losslessly: ${e.message}`);
  }
  if (!isPlainJsonObject(doc)) {
    throw new Error(`${fileLabel} must hold a JSON object`);
  }
  return doc;
}

// Fail-closed TOML lexical scanner across the ENTIRE document:
// - Records firstTableOffset (where top-level ends)
// - Checks ALL top-level keys before firstTableOffset AND ALL [table]/[[array-of-tables]] headers across
//   the entire file for any top-level "notify" namespace conflict (bare, quoted, dotted, or unicode-escaped).
function scanTomlDocument(src, fileLabel) {
  let i = 0;
  const n = src.length;
  let lineStart = true;
  let lineStartOffset = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let afterEquals = false;
  let firstTableOffset = -1;

  const consumeMultilineBasic = () => {
    i += 3;
    while (i < n) {
      if (src[i] === '\\') { i += 2; continue; }
      if (src.startsWith('"""', i)) {
        i += 3;
        let extra = 0;
        while (i < n && src[i] === '"' && extra < 2) { i += 1; extra += 1; }
        return;
      }
      i += 1;
    }
    throw new Error(`${fileLabel} has an unterminated multiline basic string`);
  };

  const consumeMultilineLiteral = () => {
    i += 3;
    while (i < n) {
      if (src.startsWith("'''", i)) {
        i += 3;
        let extra = 0;
        while (i < n && src[i] === "'" && extra < 2) { i += 1; extra += 1; }
        return;
      }
      i += 1;
    }
    throw new Error(`${fileLabel} has an unterminated multiline literal string`);
  };

  const decodeTomlBasicString = (raw) => {
    let out = '';
    for (let k = 1; k < raw.length - 1; k += 1) {
      const ch = raw[k];
      if (ch.charCodeAt(0) < 0x20 && ch !== '\t') {
        throw new Error(`${fileLabel} has an unescaped control character in a TOML basic string`);
      }
      if (ch !== '\\') {
        out += ch;
        continue;
      }
      k += 1;
      if (k >= raw.length - 1) throw new Error(`${fileLabel} has an incomplete TOML string escape`);
      const esc = raw[k];
      if (esc === 'b') out += '\b';
      else if (esc === 't') out += '\t';
      else if (esc === 'n') out += '\n';
      else if (esc === 'f') out += '\f';
      else if (esc === 'r') out += '\r';
      else if (esc === '"') out += '"';
      else if (esc === '\\') out += '\\';
      else if (esc === 'u' || esc === 'U') {
        const len = esc === 'u' ? 4 : 8;
        const hex = raw.slice(k + 1, k + 1 + len);
        if (hex.length !== len || !/^[0-9A-Fa-f]+$/.test(hex)) {
          throw new Error(`${fileLabel} has an invalid TOML \\${esc} escape`);
        }
        const cp = Number.parseInt(hex, 16);
        if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
          throw new Error(`${fileLabel} has an invalid TOML Unicode scalar value`);
        }
        out += String.fromCodePoint(cp);
        k += len;
      } else {
        throw new Error(`${fileLabel} has an unsupported TOML string escape`);
      }
    }
    return out;
  };

  const readSingleBasic = () => {
    const start = i;
    i += 1;
    while (i < n) {
      const ch = src[i];
      if (ch === '\n' || ch === '\r') throw new Error(`${fileLabel} has an unterminated basic string`);
      if (ch === '\\') { i += 2; continue; }
      if (ch === '"') {
        i += 1;
        return decodeTomlBasicString(src.slice(start, i));
      }
      i += 1;
    }
    throw new Error(`${fileLabel} has an unterminated basic string`);
  };

  const readSingleLiteral = () => {
    const start = i + 1;
    i += 1;
    while (i < n) {
      const ch = src[i];
      if (ch === '\n' || ch === '\r') throw new Error(`${fileLabel} has an unterminated literal string`);
      if (ch === "'") {
        const val = src.slice(start, i);
        i += 1;
        return val;
      }
      i += 1;
    }
    throw new Error(`${fileLabel} has an unterminated literal string`);
  };

  const readKeySegment = () => {
    const ch = src[i];
    if (ch === '"') {
      if (src.startsWith('"""', i)) throw new Error(`${fileLabel} uses ambiguous multiline key syntax`);
      return readSingleBasic();
    }
    if (ch === "'") {
      if (src.startsWith("'''", i)) throw new Error(`${fileLabel} uses ambiguous multiline key syntax`);
      return readSingleLiteral();
    }
    if (/[A-Za-z0-9_-]/.test(ch)) {
      const start = i;
      while (i < n && /[A-Za-z0-9_-]/.test(src[i])) i += 1;
      return src.slice(start, i);
    }
    throw new Error(`${fileLabel} has unrecognized TOML key syntax near offset ${i}`);
  };

  while (i < n) {
    const ch = src[i];
    if (ch === ' ' || ch === '\t') {
      i += 1;
      continue;
    }
    if (ch === '#') {
      while (i < n && src[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && src[i + 1] === '\n') i += 2;
      else i += 1;
      lineStart = true;
      lineStartOffset = i;
      if (bracketDepth === 0 && braceDepth === 0) afterEquals = false;
      continue;
    }
    if (lineStart && bracketDepth === 0 && braceDepth === 0 && !afterEquals) {
      if (ch === '[') {
        if (firstTableOffset < 0) firstTableOffset = lineStartOffset;
        const isArrayTable = src[i + 1] === '[';
        i += isArrayTable ? 2 : 1;
        while (i < n && (src[i] === ' ' || src[i] === '\t')) i += 1;
        const firstSeg = readKeySegment();
        if (firstSeg === 'notify') {
          throw new Error(`${fileLabel} already defines a [notify] table; refusing to overwrite`);
        }
        // Scan remainder of table header until closing ] or ]]
        let headerClosed = false;
        while (i < n) {
          const c = src[i];
          if (c === ' ' || c === '\t' || c === '.') { i += 1; continue; }
          if (c === '"') { readSingleBasic(); continue; }
          if (c === "'") { readSingleLiteral(); continue; }
          if (c === ']') {
            if (isArrayTable) {
              if (src[i + 1] !== ']') throw new Error(`${fileLabel} has malformed [[table]] header`);
              i += 2;
            } else {
              i += 1;
            }
            headerClosed = true;
            break;
          }
          if (c === '\n' || c === '\r') throw new Error(`${fileLabel} has unclosed [table] header`);
          if (/[A-Za-z0-9_-]/.test(c)) {
            while (i < n && /[A-Za-z0-9_-]/.test(src[i])) i += 1;
            continue;
          }
          throw new Error(`${fileLabel} has unrecognized [table] header syntax near offset ${i}`);
        }
        if (!headerClosed) throw new Error(`${fileLabel} has unclosed [table] header`);
        lineStart = false;
        continue;
      }
      const firstKey = readKeySegment();
      if (firstTableOffset < 0 && firstKey === 'notify') {
        throw new Error(`${fileLabel} already defines a top-level notify hook; refusing to overwrite`);
      }
      lineStart = false;
      continue;
    }
    lineStart = false;
    if (ch === '"') {
      if (src.startsWith('"""', i)) consumeMultilineBasic();
      else readSingleBasic();
      continue;
    }
    if (ch === "'") {
      if (src.startsWith("'''", i)) consumeMultilineLiteral();
      else readSingleLiteral();
      continue;
    }
    if (ch === '=' && bracketDepth === 0 && braceDepth === 0) {
      afterEquals = true;
      i += 1;
      continue;
    }
    if (ch === '[') {
      bracketDepth += 1;
      i += 1;
      continue;
    }
    if (ch === ']') {
      bracketDepth -= 1;
      if (bracketDepth < 0) throw new Error(`${fileLabel} has unbalanced "]" in TOML`);
      i += 1;
      continue;
    }
    if (ch === '{') {
      braceDepth += 1;
      i += 1;
      continue;
    }
    if (ch === '}') {
      braceDepth -= 1;
      if (braceDepth < 0) throw new Error(`${fileLabel} has unbalanced "}" in TOML`);
      i += 1;
      continue;
    }
    i += 1;
  }

  if (bracketDepth !== 0 || braceDepth !== 0) {
    throw new Error(`${fileLabel} has unclosed array or inline table in TOML`);
  }
  return { firstTableOffset };
}

export function shellQuote(arg) {
  return /^[A-Za-z0-9_./:@%+=,-]+$/.test(arg) ? arg : `'${arg.replace(/'/g, "'\\''")}'`;
}

function writePreservingModeAtomic(abs, text, fallbackMode = 0o600) {
  let mode = fallbackMode;
  try {
    const st = fs.lstatSync(abs);
    if (st.isSymbolicLink() || !st.isFile()) throw new Error(`${abs} must be a regular file, not a symlink`);
    mode = st.mode & 0o777;
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const tmp = `${abs}.wb-tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), mode);
  try {
    fs.writeFileSync(fd, Buffer.from(text, 'utf8'));
    fs.fchmodSync(fd, mode);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, abs);
}

export function planHookFile(home, id, sourcePath) {
  const dest = hookScriptPath(home, id);
  const content = fs.readFileSync(sourcePath, 'utf8');
  return { path: dest, content, sha256: sha(content) };
}

export function installHookFile(home, id, sourceOrPlan) {
  const dir = hooksDir(home);
  try {
    const dst = fs.lstatSync(dir);
    if (dst.isSymbolicLink() || !dst.isDirectory()) throw new Error(`${dir} must be a directory, not a symlink`);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
  const plan = typeof sourceOrPlan === 'string' ? planHookFile(home, id, sourceOrPlan) : sourceOrPlan;
  const dest = hookScriptPath(home, id);
  fs.writeFileSync(dest, plan.content, { flag: 'wx', mode: 0o700 });
  fs.chmodSync(dest, 0o700);
  return { path: dest, sha256: plan.sha256 };
}

function undoHookFile(home, entry, id, force) {
  const target = hookScriptPath(home, id);
  if (typeof entry.path !== 'string' || entry.path !== target) {
    return { ok: false, note: 'unexpected hook_file path; not touched' };
  }
  const dir = hooksDir(home);
  try {
    const dst = fs.lstatSync(dir);
    if (dst.isSymbolicLink() || !dst.isDirectory()) return { ok: false, note: `${dir} is not a real directory; not touched` };
  } catch (e) {
    if (e.code === 'ENOENT') return { ok: true, note: 'already gone' };
    throw e;
  }
  let text;
  try {
    const st = fs.lstatSync(target);
    if (st.isSymbolicLink() || !st.isFile()) return { ok: false, note: `${target} is not a regular file; not touched` };
    text = fs.readFileSync(target, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { ok: true, note: 'already gone' };
    throw e;
  }
  if (!entry.sha256 && !force) {
    return { ok: false, note: `${target} lacks expected install digest; not removed (use --force)` };
  }
  if (entry.sha256 && sha(text) !== entry.sha256 && !force) {
    return { ok: false, note: `${target} changed since install; not removed (use --force)` };
  }
  fs.unlinkSync(target);
  try { fs.rmdirSync(dir); } catch {}
  return { ok: true, note: 'removed' };
}

// Compute all write-ahead recovery/digest fields BEFORE touching disk, so even a crash between
// writing the config file and finishEntry() leaves complete undo metadata in the manifest.
export function planHookConfigEntry({ configPath, format, id, nodePath = process.execPath, scriptPath, cliCommand = null }) {
  const abs = path.resolve(String(configPath));
  const fmt = format || (abs.toLowerCase().endsWith('.toml') ? 'toml' : 'json');
  if (fmt !== 'json' && fmt !== 'toml') {
    throw new Error(`Unsupported hook config format: ${fmt} (use json or toml)`);
  }
  let existing = null;
  try {
    const st = fs.lstatSync(abs);
    if (st.isSymbolicLink() || !st.isFile()) throw new Error(`${abs} must be a regular file, not a symlink`);
    existing = fs.readFileSync(abs, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }

  const wbHookId = hookEntryId(id);

  if (fmt === 'json') {
    let doc = {};
    if (existing !== null && existing.trim() !== '') {
      doc = parseLosslessJson(existing, abs);
    }
    if (doc.hooks !== undefined && !isPlainJsonObject(doc.hooks)) {
      throw new Error(`${abs} has a non-object "hooks" field`);
    }
    const hooksObj = doc.hooks ? { ...doc.hooks } : {};
    if (hooksObj.Stop !== undefined && !Array.isArray(hooksObj.Stop)) {
      throw new Error(`${abs} has a non-array "hooks.Stop" field`);
    }
    const stopList = hooksObj.Stop ? [...hooksObj.Stop] : [];
    if (stopList.some((x) => isPlainJsonObject(x) && x.wb_hook_id === wbHookId)) {
      throw new Error(`${abs} already has a hook entry for ${wbHookId}`);
    }
    const cliArg = cliCommand ? ` --cli ${shellQuote(cliCommand)}` : '';
    const cmd = `${shellQuote(nodePath)} ${shellQuote(scriptPath)} --agent ${id}${cliArg}`;
    const item = {
      wb_hook_id: wbHookId,
      hooks: [{ type: 'command', command: cmd }],
    };
    stopList.push(item);
    hooksObj.Stop = stopList;
    const nextDoc = { ...doc, hooks: hooksObj };
    const nextText = `${JSON.stringify(nextDoc, null, 2)}\n`;
    return {
      path: abs,
      nextText,
      meta: {
        format: 'json',
        wb_hook_id: wbHookId,
        created_file: existing === null,
        sha256: sha(canonicalJson(item)),
      },
    };
  }

  // TOML format (e.g. Codex config.toml): top-level `notify = [...]` placed before the first real `[table]` header.
  const begin = hookMarkerBegin(id);
  const end = hookMarkerEnd(id);
  if (existing !== null && existing.includes(begin)) {
    throw new Error(`${abs} already has a hook block for ${wbHookId}`);
  }
  const src = existing ?? '';
  const { firstTableOffset } = scanTomlDocument(src, abs);
  const notifyArgs = [nodePath, scriptPath, '--agent', id, ...(cliCommand ? ['--cli', cliCommand] : [])];
  const block = [
    begin,
    `# wb_hook_id = ${JSON.stringify(wbHookId)}`,
    `notify = [${notifyArgs.map((x) => JSON.stringify(x)).join(', ')}]`,
    end,
  ].join('\n');

  let nextText;
  let sep = '';
  let afterSep = '\n';
  if (existing === null) {
    nextText = `${block}\n`;
  } else if (firstTableOffset >= 0) {
    const head = src.slice(0, firstTableOffset);
    const tail = src.slice(firstTableOffset);
    afterSep = '\n\n';
    nextText = `${head}${block}${afterSep}${tail}`;
  } else {
    if (src) sep = src.endsWith('\n\n') ? '' : src.endsWith('\n') ? '\n' : '\n\n';
    nextText = `${src}${sep}${block}\n`;
  }
  return {
    path: abs,
    nextText,
    meta: {
      format: 'toml',
      wb_hook_id: wbHookId,
      created_file: existing === null,
      sep,
      after_sep: afterSep,
      sha256: sha(block),
    },
  };
}

export function applyHookConfigPlan(plan) {
  writePreservingModeAtomic(plan.path, plan.nextText, 0o600);
  return plan.meta;
}

export function insertHookConfigEntry(opts) {
  const plan = planHookConfigEntry(opts);
  return applyHookConfigPlan(plan);
}

function undoHookConfigEntry(entry, id, force) {
  if (typeof entry.path !== 'string' || !path.isAbsolute(entry.path)) {
    return { ok: false, note: 'hook config path is not absolute; not touched' };
  }
  const wbHookId = entry.wb_hook_id || hookEntryId(id);
  if (wbHookId !== hookEntryId(id)) {
    return { ok: false, note: 'hook config id does not match this agent; not touched' };
  }
  if (entry.format !== 'json' && entry.format !== 'toml') {
    return { ok: false, note: `hook config entry for ${entry.path} is missing a valid format; fix by hand` };
  }
  if (!entry.sha256 && !force) {
    return { ok: false, note: `hook config entry in ${entry.path} lacks expected install digest; not removed (use --force)` };
  }
  let text;
  try {
    const st = fs.lstatSync(entry.path);
    if (st.isSymbolicLink() || !st.isFile()) return { ok: false, note: `${entry.path} is not a regular file; not touched` };
    text = fs.readFileSync(entry.path, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return { ok: true, note: 'file already gone' };
    throw e;
  }

  if (entry.format === 'json') {
    let doc;
    try {
      doc = parseLosslessJson(text, entry.path);
    } catch (e) {
      return { ok: false, note: `${e.message}; fix by hand` };
    }
    if (doc.hooks !== undefined && !isPlainJsonObject(doc.hooks)) {
      return { ok: false, note: `${entry.path} has a non-object "hooks" field; fix by hand` };
    }
    const stopList = doc?.hooks?.Stop;
    if (!Array.isArray(stopList)) return { ok: true, note: 'hook entry already gone' };
    const matches = stopList.filter((x) => isPlainJsonObject(x) && x.wb_hook_id === wbHookId);
    if (!matches.length) return { ok: true, note: 'hook entry already gone' };
    if (entry.sha256 && !force) {
      const anyModified = matches.some((m) => sha(canonicalJson(m)) !== entry.sha256);
      if (anyModified) {
        return { ok: false, note: `hook entry ${wbHookId} in ${entry.path} changed since install; not removed (use --force)` };
      }
    }
    const remaining = stopList.filter((x) => !(isPlainJsonObject(x) && x.wb_hook_id === wbHookId));
    if (remaining.length > 0) doc.hooks.Stop = remaining;
    else delete doc.hooks.Stop;
    if (Object.keys(doc.hooks).length === 0) delete doc.hooks;
    if (entry.created_file && Object.keys(doc).length === 0) {
      fs.unlinkSync(entry.path);
      return { ok: true, note: 'removed the hook entry and the config file it created' };
    }
    writePreservingModeAtomic(entry.path, `${JSON.stringify(doc, null, 2)}\n`);
    return { ok: true, note: 'removed the hook entry' };
  }

  // TOML marker-bounded block removal with sha256 tamper protection.
  const beginMarker = hookMarkerBegin(id);
  const endMarker = hookMarkerEnd(id);
  const begin = text.indexOf(beginMarker);
  if (begin < 0) return { ok: true, note: 'hook block already gone' };
  const endAt = text.indexOf(endMarker, begin);
  if (endAt < 0) return { ok: false, note: `${entry.path} has a hook begin marker without end marker; fix by hand` };
  let end = endAt + endMarker.length;
  const block = text.slice(begin, end);
  if (entry.sha256 && sha(block) !== entry.sha256 && !force) {
    return { ok: false, note: `hook block ${wbHookId} in ${entry.path} changed since install; not removed (use --force)` };
  }
  let start = begin;
  const afterSep = typeof entry.after_sep === 'string' ? entry.after_sep : '\n';
  if (afterSep && text.slice(end, end + afterSep.length) === afterSep) end += afterSep.length;
  else if (text[end] === '\n') end += 1;
  if (entry.sep && text.slice(start - entry.sep.length, start) === entry.sep) start -= entry.sep.length;
  const rest = text.slice(0, start) + text.slice(end);
  if (entry.created_file && !rest.trim()) {
    fs.unlinkSync(entry.path);
    return { ok: true, note: 'removed the hook block and the config file it created' };
  }
  writePreservingModeAtomic(entry.path, rest);
  return { ok: true, note: 'removed the hook block' };
}

function writePrivateAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  try {
    const st = fs.lstatSync(file);
    if (st.isSymbolicLink() || !st.isFile()) throw new Error(`${file} must be a regular file`);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const tmp = `${file}.tmp.${process.pid}.${crypto.randomBytes(6).toString('hex')}`;
  const fd = fs.openSync(tmp, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL | (fs.constants.O_NOFOLLOW || 0), 0o600);
  try {
    fs.writeFileSync(fd, Buffer.from(text, 'utf8'));
    fs.fchmodSync(fd, 0o600);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, file);
}

export function readRelayService(home) {
  const file = relayServicePath(home);
  let fd;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Error(`${file} must be a regular file`);
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) {
      throw new Error(`${file} must be owned by the current user`);
    }
    if ((st.mode & 0o777) !== 0o600) {
      throw new Error(`${file} must have exact mode 0600`);
    }
    return JSON.parse(fs.readFileSync(fd, 'utf8'));
  } finally {
    fs.closeSync(fd);
  }
}

export function saveRelayService(home, meta) {
  const normalized = {
    version: 1,
    board_url: normalizeBoardUrl(meta.board_url) ?? undefined,
    service_type: meta.service_type || 'none',
    service_path: meta.service_path ?? null,
    loaded: Boolean(meta.loaded),
    bound_agents: [...new Set((meta.bound_agents || []).filter((x) => typeof x === 'string' && x))].sort(),
  };
  writePrivateAtomic(relayServicePath(home), `${JSON.stringify(normalized, null, 2)}\n`);
  return normalized;
}

export function saveRelayTargets(home, doc) {
  writePrivateAtomic(relayTargetsPath(home), `${JSON.stringify({ version: 1, targets: doc.targets || {} }, null, 2)}\n`);
}

export function readRelayPid(home) {
  const file = relayPidPath(home);
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8').trim();
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
  if (!raw) return null;
  if (/^[0-9]+$/.test(raw)) {
    const pid = Number(raw);
    return Number.isInteger(pid) && pid > 1 ? pid : null;
  }
  try {
    const parsed = JSON.parse(raw);
    const pid = Number(parsed?.pid);
    return Number.isInteger(pid) && pid > 1 ? pid : null;
  } catch {
    return null;
  }
}

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

// Probe whether another process holds relay.lock WITHOUT creating a stray relay.lock file.
export function probeRelayLock(home) {
  try {
    acquireRelayLock(home, { create: false })?.release();
    return { held: false };
  } catch (e) {
    if (e && e.code === 'relay_locked') return { held: true };
    throw e;
  }
}

const sleepAsync = (ms) => new Promise((r) => setTimeout(r, ms));

// Stop the shared relay service/process and verify it exited and released relay.lock.
// Fail-closed: NEVER returns ok: true while the process is still alive or relay.lock is still held.
export async function stopSharedRelay(home, { env = process.env, stopTimeoutMs } = {}) {
  const timeoutMs = Number.isInteger(stopTimeoutMs) && stopTimeoutMs >= 50
    ? stopTimeoutMs
    : (Number(env.BOARD_RELAY_STOP_TIMEOUT_MS) >= 50 ? Number(env.BOARD_RELAY_STOP_TIMEOUT_MS) : 5000);
  const svc = readRelayService(home);

  if (svc?.service_type === 'launchd' && svc.service_path && svc.loaded) {
    const uid = typeof process.getuid === 'function' ? process.getuid() : '';
    const r = spawnSync('launchctl', ['bootout', `gui/${uid}`, svc.service_path], { encoding: 'utf8', env });
    if (r.error) {
      return { ok: false, note: `launchctl bootout failed: ${r.error.message}` };
    }
    // Exit 3 / 113 means the service was already unloaded; any other non-zero exit fails closed.
    if (typeof r.status === 'number' && r.status !== 0 && r.status !== 3 && r.status !== 113) {
      return { ok: false, note: `launchctl bootout failed (exit ${r.status}): ${(r.stderr || r.stdout || '').trim()}` };
    }
  } else if (svc?.service_type === 'systemd' && svc.service_path && svc.loaded) {
    const unit = path.basename(svc.service_path);
    const r = spawnSync('systemctl', ['--user', 'disable', '--now', unit], { encoding: 'utf8', env });
    if (r.error) {
      return { ok: false, note: `systemctl stop failed: ${r.error.message}` };
    }
    if (typeof r.status === 'number' && r.status !== 0 && r.status !== 5) {
      return { ok: false, note: `systemctl disable --now failed (exit ${r.status}): ${(r.stderr || r.stdout || '').trim()}` };
    }
  }

  const pid = readRelayPid(home);
  const lockInitiallyHeld = probeRelayLock(home).held;
  if (pid && lockInitiallyHeld && isPidAlive(pid)) {
    try {
      process.kill(pid, 'SIGTERM');
    } catch (e) {
      if (e.code !== 'ESRCH') {
        return { ok: false, note: `failed to signal relay pid ${pid}: ${e.message}` };
      }
    }
  }

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const pidRunning = Boolean(pid && lockInitiallyHeld && isPidAlive(pid));
    const lockHeld = probeRelayLock(home).held;
    if (!pidRunning && !lockHeld) {
      return { ok: true, note: 'shared relay stopped' };
    }
    await sleepAsync(50);
  }

  const stillPid = Boolean(pid && lockInitiallyHeld && isPidAlive(pid));
  const stillLocked = probeRelayLock(home).held;
  if (stillPid || stillLocked) {
    return {
      ok: false,
      note: stillPid
        ? `shared relay process (pid ${pid}) did not stop within ${timeoutMs}ms`
        : `shared relay lock (${relayLockPath(home)}) is still held after ${timeoutMs}ms`,
    };
  }
  return { ok: true, note: 'shared relay stopped' };
}

// Each agent name has one local manifest. The service may have been installed
// before the push route, and older manifests have no relay_binding entry.
export const registrationConfirmed = (manifest) => manifest?.entries.some((e) => e.type === 'site_agent_row' && e.status === 'done');

// A target configured before this installation, or on a different board, is not ours to undo.
export function relayInstallRef(manifest) {
  if (!manifest?.board_url || !manifest.created_at || !registrationConfirmed(manifest)) return null;
  return sha(JSON.stringify([manifest.board_url, manifest.agent_id, manifest.created_at]));
}

export function removeAgentFromRelayTargets(home, id, ref) {
  if (!fs.existsSync(relayTargetsPath(home))) return false;
  const doc = loadRelayTargets(home);
  let changed = false, kept = false;
  for (const [name, cfg] of Object.entries(doc.targets)) {
    if (Array.isArray(cfg?.allowed_agent_ids) && cfg.allowed_agent_ids.includes(id)) {
      if (!ref || cfg.installs?.[id] !== ref) { kept = true; continue; }
      delete cfg.installs[id];
      cfg.allowed_agent_ids = cfg.allowed_agent_ids.filter((x) => x !== id);
      changed = true;
      if (cfg.allowed_agent_ids.length === 0) delete doc.targets[name];
    }
  }
  if (!changed) return kept;
  if (Object.keys(doc.targets).length === 0) {
    try { fs.unlinkSync(relayTargetsPath(home)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  } else {
    saveRelayTargets(home, doc);
  }
  return kept;
}

function purgeAgentFromRelayStateIfUnlocked(home, id, instanceId) {
  if (!instanceId || !fs.existsSync(relayStatePath(home))) return;
  if (probeRelayLock(home).held) return;
  const lock = acquireRelayLock(home);
  try {
    const state = loadRelayState(home);
    let changed = false;
    for (const [k, item] of Object.entries(state.items || {})) {
      if (item?.agent_id === id && item.board_instance_id === instanceId) {
        delete state.items[k];
        changed = true;
      }
    }
    if (changed) saveRelayState(home, state);
  } finally {
    lock.release();
  }
}

export function isKnownRelayServicePath(servicePath) {
  if (typeof servicePath !== 'string' || !path.isAbsolute(servicePath)) return false;
  const base = path.basename(servicePath);
  return base === LAUNCHD_PLIST_NAME || base === SYSTEMD_UNIT_NAME;
}

// Removes shared relay service unit and all relay files under BOARD_HOME.
// Refuses to remove anything if relay.lock is still held!
export function cleanupSharedRelayFiles(home, { removeTargets = false } = {}) {
  if (probeRelayLock(home).held) {
    return { ok: false, note: 'shared relay lock is still held; refusing to delete relay files' };
  }
  const svc = readRelayService(home);
  if (svc?.service_path && isKnownRelayServicePath(svc.service_path)) {
    try { fs.unlinkSync(svc.service_path); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  const files = [relayServicePath(home), relayPidPath(home), relayLogPath(home), relayLockPath(home)];
  if (removeTargets || !Object.keys(loadRelayState(home).items).length) files.push(relayStatePath(home));
  if (removeTargets) files.push(relayTargetsPath(home));
  for (const f of files) {
    try { fs.unlinkSync(f); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  }
  return { ok: true, note: 'shared relay files removed' };
}

function undoRelayBinding(home, manifest) {
  const svc = readRelayService(home);
  if (!relayServes(svc, manifest)) return { ok: true };
  const id = manifest.agent_id;
  // Purge before the last unbind so the lock is not recreated after cleanup.
  purgeAgentFromRelayStateIfUnlocked(home, id, manifest.board_instance_id);
  if (svc && Array.isArray(svc.bound_agents) && svc.bound_agents.includes(id)) {
    const remaining = svc.bound_agents.filter((x) => x !== id);
    if (remaining.length === 0) {
      if (probeRelayLock(home).held) {
        return { ok: false, note: 'shared relay is still running for this last bound agent; stop it first' };
      }
      const clean = cleanupSharedRelayFiles(home, { removeTargets: false });
      if (!clean.ok) return clean;
    } else {
      saveRelayService(home, { ...svc, bound_agents: remaining });
    }
  }
  return { ok: true, note: 'unbound from shared relay' };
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

function transferCreatedFileOwnership(home, entry, excludingId, remainingText) {
  const filePath = entry.path;
  let names;
  try {
    names = fs.readdirSync(agentsDir(home));
  } catch (e) {
    if (e.code === 'ENOENT') return;
    throw e;
  }
  for (const name of names.sort()) {
    const m = /^wb-agent\.(.+)\.manifest\.json$/.exec(name);
    if (!m || m[1] === excludingId) continue;
    const other = readManifest(home, m[1]);
    if (!other || !Array.isArray(other.entries)) continue;
    const match = other.entries.find((e) => (
      e.type === 'marker_block' &&
      e.status === 'done' &&
      !e.undone_at &&
      e.path === filePath
    ));
    if (match && remainingText.includes(markerBegin(other.agent_id))) {
      match.created_file = true;
      match.created_dirs = entry.created_dirs;
      saveManifest(home, other);
      return;
    }
  }
}

function removeBlock(home, entry, id, force) {
  if (typeof entry.path !== 'string' || !path.isAbsolute(entry.path)) return { ok: false, note: 'marker block path is not absolute; not touched' };
  let text;
  try {
    const st = fs.lstatSync(entry.path);
    if (st.isSymbolicLink() || !st.isFile()) return { ok: false, note: `${entry.path} is not a regular file; not touched` };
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
    // Only prune the two Cursor rule directories, never an arbitrary project root.
    if (entry.path.endsWith('/.cursor/rules/openboard.mdc')) {
      let dir = path.dirname(entry.path);
      for (let i = 0; i < Math.min(2, entry.created_dirs); i += 1) {
        try { fs.rmdirSync(dir); } catch { break; }
        dir = path.dirname(dir);
      }
    }
    return { ok: true, note: 'removed the block and the file it created' };
  }
  fs.writeFileSync(entry.path, rest);
  if (entry.created_file && home) {
    transferCreatedFileOwnership(home, entry, id, rest);
  }
  return { ok: true, note: 'removed the block' };
}

// Undo every entry in reverse order, then delete the local manifest. Stops at the first entry it must not undo.
export function undoManifest(home, manifest, { force = false } = {}) {
  const id = manifest.agent_id;
  const steps = [];
  if (registrationConfirmed(manifest)) {
    const relay = undoRelayBinding(home, manifest);
    if (!relay.ok) return { ok: false, steps: [{ type: 'relay_binding', ...relay }] };
  }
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

// Report locations, never the contents of the files being checked.
export function scanForId(paths, id, { maxBytes = 5 * 1024 * 1024, filesOnly = false, isHistory } = {}) {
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
    const bytes = fs.readFileSync(p);
    if (!filesOnly && isHistory?.(p, st, bytes)) return;
    bytes.toString('utf8').split('\n').forEach((line, i) => {
      if (!re.test(line)) return;
      const marker = line.includes(markerBegin(id)) || line.includes(markerEnd(id))
        || line.includes(hookMarkerBegin(id)) || line.includes(hookMarkerEnd(id))
        || (line.includes('"wb_hook_id"') && line.includes(JSON.stringify(hookEntryId(id))));
      hits.push({ path: p, line: i + 1, why: marker ? 'installation marker' : 'name match only' });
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
