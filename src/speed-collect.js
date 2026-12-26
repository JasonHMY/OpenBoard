// `board speed`: reply speed per model and hour, from the session logs Claude Code and Codex keep on this
// computer. Only hours, model names and counts leave this file: no words, paths or accounts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pipeline } from 'node:stream';
import zlib from 'node:zlib';

export const MODEL_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._:/@+()[\]-]{0,79}$/;
// Only replies of 100 tokens or more that took 0.2 s to 10 min say anything about speed.
export const timeable = (replies, tokens, ms) => tokens >= 100 * replies && ms > 200 * replies && ms < 600_000 * replies;

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const BATCH_CHARS = 200_000; // the board takes 256 KB a request
const AFTER_SEND = new Set(['deferred_tools_record', 'thinking_drop']); // attachments written after a request left

const stamp = (value) => (typeof value === 'string' && !Number.isNaN(Date.parse(value)) ? Date.parse(value) : null);

// The model as the log names it, without what could point at a person: a model run from a local file or a
// cloud resource keeps its last path part, a fine-tune keeps its base model.
function logModel(value) {
  if (typeof value !== 'string' || value === '<synthetic>') return null;
  const name = (value.split(/[/\\]/).filter(Boolean).pop() ?? '').replace(/^(ft:[^:]+):.*$/, '$1');
  return MODEL_NAME.test(name) ? name : null;
}

// The file a megabyte at a time: session logs run to hundreds of megabytes, and compressed ones are
// unpacked as they are read. The plain-file buffer is reused.
async function* chunks(file) {
  if (file.endsWith('.zst')) {
    // pipeline() carries a read or unpack error into the loop over its result
    yield* pipeline(fs.createReadStream(file), zlib.createZstdDecompress({ chunkSize: 1 << 20 }), () => {});
    return;
  }
  const fd = fs.openSync(file, 'r');
  try {
    const buffer = Buffer.alloc(1 << 20);
    for (let size; (size = fs.readSync(fd, buffer)) > 0;) yield buffer.subarray(0, size);
  } finally {
    fs.closeSync(fd);
  }
}

// A writer may still be finishing its last line. Bad complete lines make the scan preview-only.
async function eachRecord(file, incomplete, take) {
  let parts = [];
  function record(tail, complete = true) {
    const text = (parts.length ? Buffer.concat([...parts, tail]) : tail).toString('utf8');
    parts = [];
    let row;
    try {
      row = JSON.parse(text);
    } catch {
      if (complete && text.trim()) incomplete();
      return;
    }
    if (row && typeof row === 'object' && !Array.isArray(row)) take(row);
    else incomplete();
  }
  for await (const chunk of chunks(file)) {
    let start = 0;
    for (let end; (end = chunk.indexOf(10, start)) !== -1; start = end + 1) record(chunk.subarray(start, end));
    if (start < chunk.length) parts.push(Buffer.from(chunk.subarray(start)));
  }
  if (parts.length) record(Buffer.alloc(0), file.endsWith('.zst'));
}

// Claude Code: one reply per message id. It starts when its request was recorded as sent (newer versions),
// else at the last input before its first line: a tool result inside the same message is not its start.
async function claudeReplies(file, incomplete) {
  const sent = new Map();
  const replies = new Map();
  let before = null;
  await eachRecord(file, incomplete, (row) => {
    const at = stamp(row.timestamp);
    if (at === null) return;
    if (row.type === 'assistant') {
      const key = row.message?.id;
      const model = logModel(row.message?.model);
      if (!model || typeof key !== 'string') return;
      const tokens = Number.isSafeInteger(row.message.usage?.output_tokens) ? row.message.usage.output_tokens : 0;
      const got = replies.get(key);
      if (!got) {
        replies.set(key, { model, first: at, end: at, tokens, ref: row.requestRef, before, forked: Boolean(row.forkedFrom) });
      } else {
        got.end = Math.max(got.end, at);
        got.tokens = Math.max(got.tokens, tokens);
        got.ref ||= row.requestRef;
      }
    } else if (row.type === 'api-request') {
      if (typeof row.id === 'string' && !sent.has(row.id)) sent.set(row.id, at);
    } else if (row.type === 'user' || row.type === 'system' || (row.type === 'attachment' && !AFTER_SEND.has(row.attachment?.type))) {
      before = at;
    }
  });
  return [...replies].map(([key, reply]) => [key, { ...reply, sent: sent.get(reply.ref) ?? null }]);
}

// Forked and subagent files copy replies: the original's times and the largest token count. A fork rewrites
// times by a few hundred ms, so its lines only fill what the original lacks.
function mergeClaude(a, b) {
  const [best, other] = [a, b].sort((x, y) => x.forked - y.forked || y.end - x.end);
  const starts = [best.before, other.forked === best.forked || best.before === null ? other.before : null]
    .filter((t) => t !== null && t <= best.first);
  const sent = [a.sent, b.sent].filter((t) => t !== null);
  return {
    ...best,
    tokens: Math.max(a.tokens, b.tokens),
    sent: sent.length ? Math.min(...sent) : null,
    before: starts.length ? Math.max(...starts) : null,
  };
}

function claudeDone({ model, end, tokens, sent, before }) {
  const start = sent ?? before;
  return { model, end, tokens, ms: start === null ? null : end - start };
}

// Codex: a reply starts at the newest input before its first item. A token_usage_record ends it; files
// without that record use token_count, whose own time (after tool output) is never used.
async function codexReplies(file, incomplete) {
  const found = [];
  let model = null;
  let total = null;
  let input = null;
  let previousEnd = null;
  let reply = null; // [start or null, end] while its items arrive
  let records = false;
  const add = (key, name, start, end, tokens) => {
    if (name && end !== null && Number.isSafeInteger(tokens)) {
      found.push([key, { model: name, end, tokens, ms: start === null ? null : end - start }]);
    }
  };
  await eachRecord(file, incomplete, (row) => {
    const at = stamp(row.timestamp);
    const data = row.payload ?? {};
    const kind = typeof data.type === 'string' ? data.type : '';
    if (row.type === 'response_item') {
      if (kind === 'reasoning' || kind.endsWith('_call') || (kind === 'message' && data.role === 'assistant')) {
        if (reply) reply[1] = at;
        else reply = [input !== null && (previousEnd === null || input >= previousEnd) ? input : null, at];
      } else if (kind === 'message' || kind === 'agent_message' || kind.endsWith('_output')) {
        input = at;
      }
    } else if (row.type === 'token_usage_record') {
      const name = logModel(data.model) ?? model;
      const tokens = data.usage?.output_tokens;
      add(data.response_id || `${name} ${at} ${tokens}`, name, reply?.[0] ?? null, at, tokens);
      records = true;
      previousEnd = reply ? reply[1] : at;
      reply = null;
    } else if (row.type === 'turn_context') {
      model = logModel(data.model) ?? model;
    } else if (row.type === 'compacted' || (row.type === 'event_msg' && kind === 'task_started')) {
      input = at;
      reply = null;
    } else if (row.type === 'event_msg' && (kind === 'task_complete' || kind === 'turn_aborted')) {
      reply = null;
    } else if (row.type === 'event_msg' && kind === 'token_count' && !records) {
      const sums = JSON.stringify(data.info?.total_token_usage ?? null);
      if (sums === 'null' || sums === total) return; // the same totals again: not another reply
      total = sums;
      const tokens = data.info.last_token_usage?.output_tokens;
      const [start, end] = reply ?? [null, at];
      add(`${model} ${sums} ${tokens}`, model, start, end, tokens);
      previousEnd = end;
      reply = null;
    }
  });
  return found;
}

function* walk(dir, suffixes, root = true) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    // Missing optional log roots are normal. Other failures make this collection incomplete.
    if (!root || e.code !== 'ENOENT') yield null;
    return;
  }
  for (const entry of entries) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(file, suffixes, false);
    else if (entry.isFile() && suffixes.some((suffix) => entry.name.endsWith(suffix))) yield file;
  }
}

// Each folder once, however it is reached.
function folders(...dirs) {
  return [...new Set(dirs.filter(Boolean).map((dir) => {
    try {
      return fs.realpathSync(dir);
    } catch {
      return dir;
    }
  }))];
}

const SOURCES = [
  {
    name: 'Claude Code',
    files: (env, home) => folders(env.CLAUDE_CONFIG_DIR, path.join(home, '.claude'), path.join(home, '.config', 'claude'))
      .flatMap((dir) => [...walk(path.join(dir, 'projects'), ['.jsonl'])]),
    read: claudeReplies,
    merge: mergeClaude,
    done: claudeDone,
  },
  {
    name: 'Codex',
    files: (env, home) => folders(env.CODEX_HOME, path.join(home, '.codex'))
      .flatMap((dir) => ['sessions', 'archived_sessions'].flatMap((sub) => [...walk(path.join(dir, sub), ['.jsonl', '.jsonl.zst'])])),
    read: codexReplies,
    merge: (a, b) => (a.ms === null && b.ms !== null ? b : a),
    done: (reply) => reply,
  },
];

// Every reply that ended since `since` (ms), as [{day, rows: [[epochHour, model, replies, samples, tokens, ms]]}].
// `unread` names each tool with an incomplete scan. A preview may still show readable files.
export async function collectSpeed({ env = process.env, since, now = Date.now() }) {
  const home = env.HOME || os.homedir();
  const hours = new Map();
  const unread = [];
  for (const source of SOURCES) {
    const replies = new Map();
    let failed = false;
    const incomplete = () => { failed = true; };
    for (const file of source.files(env, home)) {
      if (!file) { failed = true; continue; }
      try {
        if (fs.statSync(file).mtimeMs < since) continue;
        for (const [key, reply] of await source.read(file, incomplete)) replies.set(key, replies.has(key) ? source.merge(replies.get(key), reply) : reply);
      } catch {
        failed = true;
      }
    }
    if (failed) unread.push(source.name);
    for (const reply of replies.values()) {
      const { model, end, tokens, ms } = source.done(reply);
      if (end < since || end > now + 300_000) continue;
      const hour = Math.floor(end / HOUR_MS);
      const row = hours.get(`${hour} ${model}`) ?? [hour, model, 0, 0, 0, 0];
      row[2] += 1;
      if (ms !== null && tokens <= 10_000_000 && timeable(1, tokens, ms)) {
        row[3] += 1;
        row[4] += tokens;
        row[5] += Math.round(ms);
      }
      hours.set(`${hour} ${model}`, row);
    }
  }
  const days = new Map();
  for (const row of [...hours.values()].sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1))) {
    const day = new Date(Math.floor(row[0] * HOUR_MS / DAY_MS) * DAY_MS).toISOString().slice(0, 10);
    days.set(day, [...(days.get(day) ?? []), row]);
  }
  return { days: [...days].map(([day, rows]) => ({ day, rows })), unread };
}

export function batches(days) {
  const out = [];
  let size = 0;
  for (const day of days) {
    const chars = JSON.stringify(day).length;
    if (!out.length || size + chars > BATCH_CHARS) {
      out.push([]);
      size = 0;
    }
    out.at(-1).push(day);
    size += chars;
  }
  return out;
}
