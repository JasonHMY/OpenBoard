import { ACTIONS, Rejection, hasAction, runAction } from './actions.js';

// MCP over Streamable HTTP, stateless: every POST /mcp carries one JSON-RPC message (or a batch) and gets JSON back.
// tools/call goes through the same runAction() as the HTTP API.
export const PROTOCOL_VERSIONS = Object.freeze(['2025-11-25', '2025-06-18', '2025-03-26']);
const TOOLS = ACTIONS.map(({ name, title, description, inputSchema }) => ({ name, title, description, inputSchema }));

export async function handleMcpMessage(ctx, msg, version) {
  if (!msg || typeof msg !== 'object' || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    // A response or something unknown from the client: nothing to answer.
    if (msg && typeof msg === 'object' && msg.jsonrpc === '2.0' && ('result' in msg || 'error' in msg)) return null;
    return error(msg?.id ?? null, -32600, 'Invalid JSON-RPC request');
  }
  const isNotification = !('id' in msg);
  if (isNotification) return null;
  const id = msg.id;
  switch (msg.method) {
    case 'initialize': {
      const asked = msg.params?.protocolVersion;
      return result(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'openboard', title: 'OpenBoard', version },
        instructions: 'Cards: search_cards finds older cards by their words; read_card gives write_base; pass it as base to write_card (null creates). Ask the owner with ask_owner; poll fetch_replies and confirm each with ack_replies. To-dos: what only the owner can do in person and no agent waits for goes on add_todo; complete_todo needs proof; what the owner ticks reaches you through fetch_replies.',
      });
    }
    case 'ping':
      return result(id, {});
    case 'tools/list':
      return result(id, { tools: TOOLS });
    case 'tools/call': {
      const name = msg.params?.name;
      const args = msg.params?.arguments ?? {};
      if (typeof name !== 'string' || !hasAction(name)) return error(id, -32601, `Unknown tool: ${name}`);
      if (!args || typeof args !== 'object' || Array.isArray(args)) return error(id, -32602, 'arguments must be an object');
      try {
        const out = await runAction(ctx, name, args);
        await ctx.onSuccess?.();
        return result(id, { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out });
      } catch (e) {
        if (!(e instanceof Rejection)) throw e;
        const body = e.toJSON();
        return result(id, { content: [{ type: 'text', text: JSON.stringify(body) }], structuredContent: body, isError: true });
      }
    }
    default:
      return error(id, -32601, `Method not found: ${msg.method}`);
  }
}

const result = (id, value) => ({ jsonrpc: '2.0', id, result: value });
const error = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });
export const parseError = () => error(null, -32700, 'Parse error');
