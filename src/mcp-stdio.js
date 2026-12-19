// Local stdio-to-HTTP MCP bridge (strict NDJSON per MCP 2025-11-25 stdio transport).
// Reads the agent's local 0600 token file via CLI; stdout carries ONLY JSON-RPC lines.
import { redact } from './secrets.js';

const MAX_LINE_BYTES = 256 * 1024;

function writeLine(stream, obj) {
  stream.write(`${JSON.stringify(obj)}\n`);
}

function rpcError(id, code, message) {
  return { jsonrpc: '2.0', id: id ?? null, error: { code, message: redact(message) } };
}

export async function forwardMcpLine(line, { url, token, fetchImpl = fetch, stdout = process.stdout, stderr = process.stderr }) {
  const trimmed = line.trim();
  if (!trimmed) return;
  if (Buffer.byteLength(trimmed, 'utf8') > MAX_LINE_BYTES) {
    writeLine(stdout, rpcError(null, -32600, 'JSON-RPC message exceeds 256 KB limit'));
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    writeLine(stdout, rpcError(null, -32700, 'Parse error'));
    return;
  }

  const isBatch = Array.isArray(parsed);
  const requestId = !isBatch && parsed && typeof parsed === 'object' && Object.hasOwn(parsed, 'id')
    ? parsed.id
    : null;
  const isNotification = !isBatch && parsed && typeof parsed === 'object' && !Object.hasOwn(parsed, 'id');

  let res;
  let text = '';
  try {
    res = await fetchImpl(`${url.replace(/\/+$/, '')}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: trimmed,
    });
    if (res.status === 202 || res.status === 204) return;
    text = await res.text();
  } catch (err) {
    const msg = `Cannot reach OpenBoard MCP endpoint: ${err?.cause?.code ?? err?.message ?? 'network error'}`;
    if (isNotification) {
      stderr.write(`openboard mcp: ${redact(msg)}\n`);
    } else {
      writeLine(stdout, rpcError(requestId, -32000, msg));
    }
    return;
  }

  if (!text.trim()) {
    if (!res.ok && !isNotification) {
      writeLine(stdout, rpcError(requestId, -32000, `OpenBoard MCP returned HTTP ${res.status}`));
    }
    return;
  }
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    const msg = `OpenBoard MCP returned non-JSON HTTP ${res.status}`;
    if (isNotification) stderr.write(`openboard mcp: ${redact(msg)}\n`);
    else writeLine(stdout, rpcError(requestId, -32000, msg));
    return;
  }
  if (!res.ok && !(body && typeof body === 'object' && !Array.isArray(body) && body.jsonrpc === '2.0')) {
    const detail = body?.message || body?.error || `HTTP ${res.status}`;
    if (isNotification) {
      stderr.write(`openboard mcp: ${redact(String(detail))}\n`);
    } else {
      writeLine(stdout, rpcError(requestId, -32000, `OpenBoard MCP error (${res.status}): ${detail}`));
    }
    return;
  }
  writeLine(stdout, body);
}

export async function runStdioMcpBridge({ url, token, stdin = process.stdin, stdout = process.stdout, stderr = process.stderr, fetchImpl = fetch }) {
  let buf = '';
  let discarding = false;
  let chain = Promise.resolve();
  const enqueue = (line) => {
    chain = chain.then(() => forwardMcpLine(line, { url, token, fetchImpl, stdout, stderr })).catch((err) => {
      stderr.write(`openboard mcp: ${redact(err?.message ?? String(err))}\n`);
    });
  };
  const enqueueError = (code, message) => {
    chain = chain.then(() => { writeLine(stdout, rpcError(null, code, message)); }).catch(() => {});
  };

  await new Promise((resolve, reject) => {
    stdin.setEncoding('utf8');
    stdin.on('data', (chunk) => {
      buf += chunk;
      let nl = buf.indexOf('\n');
      while (nl !== -1) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        if (discarding) {
          discarding = false;
        } else {
          enqueue(line);
        }
        nl = buf.indexOf('\n');
      }
      if (!discarding && Buffer.byteLength(buf, 'utf8') > MAX_LINE_BYTES) {
        discarding = true;
        buf = '';
        enqueueError(-32600, 'JSON-RPC message exceeds 256 KB limit');
      } else if (discarding) {
        buf = '';
      }
    });
    stdin.on('end', () => {
      if (!discarding && buf.trim()) enqueue(buf);
      buf = '';
      discarding = false;
      resolve();
    });
    stdin.on('error', reject);
    stdin.resume();
  });

  await chain;
  return 0;
}
