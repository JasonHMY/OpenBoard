import { accessOf, effectivePermissions } from './access.js';
import { audit, isSqlite, tx } from './db.js';
import { AGENT_TOKEN, containsBoardSecret, newAgentToken, sha256 } from './secrets.js';

// Agent identity and lifecycle on the server. The CLI drives the machine-side half (src/install.js).
export const AGENT_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
export const KIND = /^[a-z][a-z0-9-]{0,39}$/;
export const CHANNEL = /^(pull|push-[a-z][a-z0-9-]{0,30})$/;
export const FULL_PERMISSIONS = Object.freeze({ v: 1, projects: '*', actions: '*' });
const RESERVED = new Set(['owner', 'admin', 'system', 'agents', 'board']);

export class AgentError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function checkRouteFields(channel, route = null, adminKey = null) {
  const normRoute = route === undefined ? null : route;
  const routeJson = normRoute === null ? null : JSON.stringify(normRoute);
  if (typeof routeJson === 'string' && containsBoardSecret(routeJson, adminKey)) {
    throw new AgentError(400, 'credential_blocked', 'labels, routes and permissions must not hold board secrets');
  }
  if (typeof channel !== 'string' || !CHANNEL.test(channel)) {
    throw new AgentError(400, 'invalid_channel', 'channel must be pull or push-<name>');
  }
  if (channel === 'pull' ? normRoute !== null : (normRoute === null || typeof normRoute !== 'object' || Array.isArray(normRoute))) {
    throw new AgentError(400, 'invalid_route', 'pull takes no route; a push-* channel needs a route object for its plugin');
  }
  if (typeof routeJson === 'string' && (routeJson.length > 4096 || routeJson.includes('\u0000'))) {
    throw new AgentError(400, 'invalid_route', 'route is too large or contains invalid bytes');
  }
  return { channel, route: normRoute };
}

export function checkAgentFields({ id, kind, channel, route = null, label, permissions }, adminKey = null) {
  const name = label ?? id;
  if ((typeof name === 'string' && containsBoardSecret(name, adminKey)) ||
      containsBoardSecret(JSON.stringify(route ?? null), adminKey) ||
      containsBoardSecret(JSON.stringify(permissions ?? null), adminKey)) {
    throw new AgentError(400, 'credential_blocked', 'labels, routes and permissions must not hold board secrets');
  }
  if (typeof id !== 'string' || !AGENT_ID.test(id) || id.length < 2 || id.length > 48) {
    throw new AgentError(400, 'invalid_id', 'id must be 2-48 characters: lowercase letters and digits, single dashes between them');
  }
  if (RESERVED.has(id)) throw new AgentError(400, 'invalid_id', `${id} is reserved`);
  if (typeof kind !== 'string' || !KIND.test(kind)) throw new AgentError(400, 'invalid_kind', 'kind must be a short lowercase word such as claude-code, codex, cloud or other');
  const checkedRoute = checkRouteFields(channel, route, adminKey);
  if (typeof name !== 'string' || !name.trim() || name.length > 40 || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new AgentError(400, 'invalid_label', 'label must be one line of up to 40 characters');
  }
  return {
    id,
    kind,
    channel: checkedRoute.channel,
    route: checkedRoute.route,
    label: name.trim(),
    permissions: checkPermissions(permissions ?? FULL_PERMISSIONS),
  };
}

export function checkPermissions(p) {
  const list = (v) => v === '*' || (Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length <= 80));
  if (!p || typeof p !== 'object' || p.v !== 1 || !list(p.projects) || !list(p.actions)) {
    throw new AgentError(400, 'invalid_permissions', 'permissions must be {"v":1,"projects":"*"|[...],"actions":"*"|[...]}');
  }
  return { v: 1, projects: p.projects, actions: p.actions };
}

// Inserts the row and returns the token once. The token is never stored or logged.
export async function createAgent(c, fields, { actor, createdBy, adminKey = null }) {
  const a = checkAgentFields(fields, adminKey);
  const used = await c.query('select 1 from agents where id = $1', [a.id]);
  if (used.rows.length) throw new AgentError(409, 'id_used', `Agent id ${a.id} was used before; ids are never reused, pick a new one`);
  const token = newAgentToken();
  const routeBoundBy = createdBy === 'admin' ? 'admin' : 'legacy';
  await c.query(
    `insert into agents (id, label, kind, channel, route, route_version, route_bound_by, permissions, token_sha256, created_by)
     values ($1, $2, $3, $4, $5, 1, $6, $7, $8, $9)`,
    [a.id, a.label, a.kind, a.channel, a.route, routeBoundBy, a.permissions, sha256(token), createdBy],
  );
  await audit(c, { actor, action: 'agent.add', target: a.id, detail: { kind: a.kind, channel: a.channel, label: a.label, via: createdBy } });
  return { agent: { ...a, route_version: 1, route_bound_by: routeBoundBy }, token };
}

export async function updateAgentRoute(pool, id, body, actor, { adminKey = null } = {}) {
  if (typeof id !== 'string' || !id || id.includes('\u0000')) {
    throw new AgentError(400, 'invalid_id', 'invalid agent id');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw new AgentError(400, 'invalid_input', 'request body must be a JSON object');
  }
  for (const k of Object.keys(body)) {
    if (k !== 'channel' && k !== 'route') {
      throw new AgentError(400, 'invalid_input', `unknown field: ${k}`);
    }
  }
  const { channel, route } = checkRouteFields(body.channel, body.route, adminKey);
  return tx(pool, async (c) => {
    const cur = await c.query('select id, revoked_at from agents where id = $1 for update', [id]);
    if (!cur.rows.length) throw new AgentError(404, 'no_agent', `No agent ${id}`);
    if (cur.rows[0].revoked_at) throw new AgentError(409, 'agent_revoked', `Agent ${id} is revoked`);
    const upd = await c.query(
      `update agents
       set channel = $2, route = $3, route_version = route_version + 1, route_bound_by = 'admin'
       where id = $1
       returning id, label, kind, channel, route, route_version, route_bound_by, permissions`,
      [id, channel, route],
    );
    await audit(c, {
      actor,
      action: 'agent.route.update',
      target: id,
      detail: { channel, route_version: upd.rows[0].route_version },
    });
    return { ok: true, agent: withAccess(upd.rows[0]) };
  });
}

// A stored row as the rest of the board sees it: what the agent may do now, and how its two switches stand.
function withAccess(row) {
  return row && { ...row, permissions: effectivePermissions(row.permissions), access: accessOf(row.permissions) };
}

// The token check of contract section 3. Every failure is the same null.
export async function agentForToken(pool, token) {
  if (typeof token !== 'string' || !AGENT_TOKEN.test(token)) return null;
  const { rows } = await pool.query(
    'select id, label, kind, channel, permissions from agents where token_sha256 = $1 and revoked_at is null',
    [sha256(token)],
  );
  return withAccess(rows[0]) ?? null;
}

// greatest() skips null, so the first call sets it and later calls only move it forward.
export async function touchAgent(pool, id) {
  await pool.query('update agents set last_seen_at = greatest(last_seen_at, now()) where id = $1', [id]).catch(() => {});
}

export async function
listAgents(pool, { computers = false } = {}) {
  const { rows } = await pool.query(
    `select id, label, kind, channel, route_version, route_bound_by, permissions, revoked_at, last_seen_at, created_at
      ${computers ? ', computer' : ''} from agents order by created_at, id`,
  );
  return rows.map(({ computer, ...row }) => {
    if (computer && !row.revoked_at) {
      const { received, ...summary } = computer;
      row.computer = summary;
    }
    return withAccess(row);
  });
}

export async function getAgent(pool, id) {
  const { rows } = await pool.query(
    `select a.id, a.label, a.kind, a.channel, a.route, a.route_version, a.route_bound_by, a.permissions, a.manifest, a.created_by, a.created_at,
            a.revoked_at, a.revoked_by, a.last_seen_at, a.token_sha256,
            (select cast(count(*) as integer) from messages m where m.agent_id = a.id and m.kind = 'question'
               and m.answered_at is null and m.withdrawn_at is null) as open_questions,
            (select cast(count(*) as integer) from messages m where m.agent_id = a.id and m.kind = 'reply'
               and m.acked_at is null and m.withdrawn_at is null) as undelivered_replies,
            (select cast(count(*) as integer) from messages m where m.agent_id = a.id and m.kind = 'task'
               and m.acked_at is null and m.withdrawn_at is null and m.cancelled_at is null and m.superseded_by is null) as undelivered_tasks,
            (select cast(count(*) as integer) from cards c where c.holder = a.id and c.state <> 'done') as unfinished_cards
     from agents a where a.id = $1`,
    [id],
  );
  return withAccess(rows[0]) ?? null;
}

const ENTRY_TYPES = new Set(['site_agent_row', 'file_created', 'marker_block', 'secret_ref', 'relay_binding', 'hook_file', 'hook_config_entry']);

// The board keeps a copy for the record. The CLI never undoes anything from this copy.
export async function setManifest(pool, id, manifest, actor, { adminKey = null } = {}) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || manifest.agent_id !== id ||
      !Array.isArray(manifest.entries) || manifest.entries.length > 50 ||
      !manifest.entries.every((e) => e && ENTRY_TYPES.has(e.type) && (e.path === undefined || (typeof e.path === 'string' && e.path.length <= 1024)))) {
    throw new AgentError(400, 'invalid_manifest', 'manifest must be {agent_id: this agent, entries: [up to 50 known entries]}');
  }
  if (JSON.stringify(manifest).length > 64 * 1024) throw new AgentError(400, 'invalid_manifest', 'manifest is too large');
  if (containsBoardSecret(JSON.stringify(manifest), adminKey)) {
    throw new AgentError(400, 'invalid_manifest', 'a manifest must not hold secrets');
  }
  return tx(pool, async (c) => {
    const { rowCount } = await c.query('update agents set manifest = $2 where id = $1', [id, manifest]);
    if (!rowCount) throw new AgentError(404, 'no_agent', `No agent ${id}`);
    await audit(c, { actor, action: 'agent.manifest', target: id, detail: { entries: manifest.entries?.length ?? 0 } });
  });
}

// Remove step 1: the token stops working on the next request. The row lock makes in-flight writes finish first.
async function revokeIn(c, id, actor) {
  const { rows } = await c.query('select revoked_at from agents where id = $1 for update', [id]);
  if (!rows.length) throw new AgentError(404, 'no_agent', `No agent ${id}`);
  if (rows[0].revoked_at) return { revoked_at: rows[0].revoked_at, already: true };
  const done = await c.query('update agents set revoked_at = now(), revoked_by = $2, computer = null, computer_history = null where id = $1 returning revoked_at', [id, actor]);
  await audit(c, { actor, action: 'token.revoke', target: id });
  return { revoked_at: done.rows[0].revoked_at, already: false };
}

// Remove steps 2-4 in global lock order (agents -> cards -> messages):
// hand unfinished cards back to the project owner (moving 'you' -> 'waiting'),
// withdraw open questions (ask_owner and card_you), and return unacked replies & tasks for owner review.
async function releaseIn(c, id, actor) {
  const agent = await c.query('select revoked_at from agents where id = $1 for update', [id]);
  if (!agent.rows.length) throw new AgentError(404, 'no_agent', `No agent ${id}`);
  if (!agent.rows[0].revoked_at) throw new AgentError(409, 'not_revoked', 'Revoke the token first');
  // A fallback recipient may be locking the same cards for a notice under a different agent.
  // The revoked holder cannot acquire new cards. Lock its unfinished rows in notice order.
  if (!isSqlite(c)) {
    await c.query("select id from cards where holder = $1 and state <> 'done' order by id for update", [id]);
  }
  const cards = await c.query(
    `update cards
     set holder = null,
         state = case when state = 'you' then 'waiting' else state end,
         version = version + 1,
         updated_at = now(),
         updated_by = 'system'
     where holder = $1 and state <> 'done'
     returning project_id, key, version, state, title`,
    [id],
  );
  const projectNames = new Map();
  if (cards.rows.length) {
    const pids = [...new Set(cards.rows.map((r) => r.project_id))];
    const placeholders = pids.map((_, i) => `cast($${i + 1} as bigint)`).join(', ');
    const projRes = await c.query(`select id, name from projects where id in (${placeholders})`, pids);
    for (const p of projRes.rows) projectNames.set(String(p.id), p.name);
  }
  const questions = await c.query(
    `update messages set withdrawn_at = now() where agent_id = $1 and kind = 'question'
       and answered_at is null and withdrawn_at is null returning id`,
    [id],
  );
  const replies = await c.query(
    `update messages set withdrawn_at = now(), receipt = 'checking', refusal = 'agent removed before handling it'
     where agent_id = $1 and kind = 'reply' and acked_at is null and withdrawn_at is null returning id`,
    [id],
  );
  // Keep cancelled_at NULL on agent-revoked tasks so they stay in open_tasks and remain retryable by the owner.
  const tasks = await c.query(
    `update messages set withdrawn_at = now(), receipt = 'checking', refusal = 'agent removed before handling it'
     where agent_id = $1 and kind = 'task' and acked_at is null and withdrawn_at is null
       and cancelled_at is null and superseded_by is null returning id`,
    [id],
  );
  for (const card of cards.rows) {
    await audit(c, {
      actor: 'system',
      action: 'card.handback',
      project: projectNames.get(String(card.project_id)) ?? null,
      target: card.key,
      detail: { version: card.version, state: card.state, note: `agent ${id} was removed; card returned to the project owner` },
    });
  }
  const counts = {
    withdrawn_questions: questions.rowCount,
    replies_returned: replies.rowCount,
    tasks_returned: tasks.rowCount,
    cards_handed_back: cards.rowCount,
  };
  await audit(c, { actor, action: 'agent.remove', target: id, detail: counts });
  return counts;
}

export const revokeAgent = (pool, id, actor) => tx(pool, (c) => revokeIn(c, id, actor));
export const releaseAgent = (pool, id, actor) => tx(pool, (c) => releaseIn(c, id, actor));

// Self-service leave: revoke and release in one transaction, so a failure cannot leave half of it done.
export const leaveAgent = (pool, id) => tx(pool, async (c) => {
  const actor = `agent:${id}`;
  const revoked = await revokeIn(c, id, actor);
  return { revoked_at: revoked.revoked_at, ...(await releaseIn(c, id, actor)) };
});

// Owner-initiated revoke + release in one transaction; idempotent if already revoked and released.
export const revokeAndReleaseAgent = (pool, id, actor = 'owner') => tx(pool, async (c) => {
  let revoked;
  try {
    revoked = await revokeIn(c, id, actor);
  } catch (err) {
    if (err instanceof AgentError && err.code === 'no_agent') {
      throw new AgentError(404, 'not_found', err.message);
    }
    throw err;
  }
  const counts = await releaseIn(c, id, actor);
  const { rows } = await c.query(
    'select id, label, kind, channel, route_version, route_bound_by, permissions, revoked_at, last_seen_at, created_at from agents where id = $1',
    [id],
  );
  const already = revoked.already &&
    counts.cards_handed_back === 0 &&
    counts.withdrawn_questions === 0 &&
    counts.replies_returned === 0 &&
    counts.tasks_returned === 0;
  return {
    agent: withAccess(rows[0]),
    revoked_at: revoked.revoked_at,
    already,
    ...counts,
  };
});
