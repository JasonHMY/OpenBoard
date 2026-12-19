#!/usr/bin/env node
// Universal fail-open OpenBoard reminder hook (zero dependencies, Node 24+).
// Supports Claude Code, Codex (stdin or argv JSON), T3 Code, and OpenBot hook payloads.
// Always exits 0 silently on short acknowledgments, invalid/oversized input, or stdin timeout.

const MAX_STDIN_BYTES = 64 * 1024;
const AGENT_ID_RE = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const CLI_CMD_RE = /^[A-Za-z0-9_./@-]{1,256}$/;
const SHORT_ACK_RE = /^(?:ok(?:ay)?|k|done|yes|no|yep|nope|sure|thanks?|thank you|thx|ty|got it|ack|lgtm|roger|copy|noted|\+1|\u6536\u5230|\u597d\u7684|\u597d|\u884c|\u55ef|\u8c22\u8c22|\u660e\u767d|\u4e86\u89e3)$/i;

function failOpen() {
  process.exit(0);
}

process.on('uncaughtException', failOpen);
process.on('unhandledRejection', failOpen);
process.stdout.on('error', failOpen);

function parseCli(argv) {
  let agentId = null;
  let cliCmd = null;
  let inlineJson = null;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--agent' && i + 1 < argv.length) {
      const candidate = argv[++i];
      if (AGENT_ID_RE.test(candidate)) agentId = candidate;
      continue;
    }
    if (a.startsWith('--agent=')) {
      const candidate = a.slice('--agent='.length);
      if (AGENT_ID_RE.test(candidate)) agentId = candidate;
      continue;
    }
    if (a === '--cli' && i + 1 < argv.length) {
      const candidate = argv[++i];
      if (CLI_CMD_RE.test(candidate) && !candidate.includes('..')) cliCmd = candidate;
      continue;
    }
    if (a.startsWith('--cli=')) {
      const candidate = a.slice('--cli='.length);
      if (CLI_CMD_RE.test(candidate) && !candidate.includes('..')) cliCmd = candidate;
      continue;
    }
    if (!a.startsWith('-') && a.trim().startsWith('{')) {
      inlineJson = a;
    }
  }
  return { agentId, cliCmd, inlineJson };
}

function readBoundedStdin(timeoutMs) {
  return new Promise((resolve) => {
    if (process.stdin.isTTY) return resolve('');
    let settled = false;
    let total = 0;
    const chunks = [];
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { process.stdin.destroy(); } catch {}
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    process.stdin.on('data', (chunk) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > MAX_STDIN_BYTES) {
        finish(null);
        return;
      }
      chunks.push(buf);
    });
    process.stdin.on('end', () => finish(Buffer.concat(chunks).toString('utf8')));
    process.stdin.on('error', () => finish(null));
    process.stdin.resume();
  });
}

const ALLOWED_CLAUDE_EVENTS = new Set(['Stop', 'UserPromptSubmit']);
const ALLOWED_CODEX_TYPES = new Set(['agent-turn-complete']);
const ALLOWED_CODEX_TURN_TYPES = new Set(['user', 'main', 'assistant']);
const ALLOWED_GENERIC_EVENTS = new Set(['turn_end', 'reply', 'stop', 'assistant_done', 'response_complete']);

function extractMessageText(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  // Claude Code anti-loop guard: never re-trigger when a Stop hook is already active.
  if (payload.stop_hook_active === true) return null;

  // Enforce explicit event/turn-type gates so unrelated tool/heartbeat/subagent events stay silent.
  if (payload.hook_event_name !== undefined && !ALLOWED_CLAUDE_EVENTS.has(payload.hook_event_name)) return null;
  if (payload.type !== undefined && !ALLOWED_CODEX_TYPES.has(payload.type)) return null;
  if (payload['turn-type'] !== undefined && !ALLOWED_CODEX_TURN_TYPES.has(payload['turn-type'])) return null;
  if (payload.event !== undefined && !ALLOWED_GENERIC_EVENTS.has(payload.event)) return null;

  const candidates = [
    payload.last_assistant_message,
    payload['last-assistant-message'],
    payload.text,
    payload.body,
    payload.message,
    payload.prompt,
  ];
  for (const c of candidates) {
    if (typeof c === 'string') return c;
  }
  if (Array.isArray(payload['input-messages'])) {
    const last = payload['input-messages'][payload['input-messages'].length - 1];
    if (typeof last === 'string') return last;
  }
  return null;
}

function isShortAck(text) {
  const trimmed = String(text ?? '').trim();
  if (!trimmed) return true;
  const stripped = trimmed.replace(/^[\s.,!?~:;'"`()[\]{}\u3002\uff01\uff1f\uff0c\u3001]+|[\s.,!?~:;'"`()[\]{}\u3002\uff01\uff1f\uff0c\u3001]+$/g, '');
  if (!stripped) return true;
  if (SHORT_ACK_RE.test(stripped)) return true;
  return false;
}

async function main() {
  const rawTimeout = Number(process.env.WB_HOOK_TIMEOUT_MS);
  const timeoutMs = Number.isInteger(rawTimeout) && rawTimeout >= 50 && rawTimeout <= 1000 ? rawTimeout : 300;
  const { agentId, cliCmd, inlineJson } = parseCli(process.argv.slice(2));

  let raw = inlineJson;
  if (raw === null) {
    raw = await readBoundedStdin(timeoutMs);
  }
  if (typeof raw !== 'string' || !raw.trim() || Buffer.byteLength(raw, 'utf8') > MAX_STDIN_BYTES) {
    return failOpen();
  }

  let payload;
  try {
    payload = JSON.parse(raw);
  } catch {
    return failOpen();
  }

  const text = extractMessageText(payload);
  if (text === null || isShortAck(text)) {
    return failOpen();
  }

  const cli = cliCmd || 'openboard';
  const asFlag = agentId ? ` --as ${agentId}` : '';
  process.stdout.write(
    `[openboard] Update your card (${cli}${asFlag} card write) if this task changed state, and check ${cli}${asFlag} replies when awaiting owner input.\n`,
  );
  process.exit(0);
}

main().catch(failOpen);
