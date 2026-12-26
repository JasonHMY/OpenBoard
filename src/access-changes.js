// The owner and the administrator turn an agent's switches on and off after it joined. Every change is one row in the
// append-only audit table, which is also what undo reads. A switch that reaches its end time changes nothing here: it
// simply stops allowing (src/access.js).
import { AgentError } from './agents.js';
import { SWITCHES, accessOf, describeSwitch, effectivePermissions, switchState, withSwitch } from './access.js';
import { audit, tx } from './db.js';
import { parsePgBigInt } from './ids.js';

const LOG_ACTIONS = Object.keys(SWITCHES).map((name) => `agent.access.${name}`);
const RECENT = 30;
const MAX_HOURS = 24 * 366;
const INSTANT = /^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/;

const invalid = (message) => new AgentError(400, 'invalid_input', message);

function checkBody(body, allowed) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('request body must be a JSON object');
  for (const k of Object.keys(body)) if (!allowed.includes(k)) throw invalid(`unknown field: ${k}`);
}

function checkId(id) {
  if (typeof id !== 'string' || !id || id.includes('\u0000')) throw invalid('id is required');
  return id;
}

const sameState = (a, b) => a.until === b.until && a.actions.length === b.actions.length && a.actions.every((x) => b.actions.includes(x));

// The exclusive lock makes a write in flight finish first; the next one sees the new switches.
async function lockAgent(c, id) {
  const { rows } = await c.query('select id, permissions, revoked_at from agents where id = $1 for update', [id]);
  if (!rows.length) throw new AgentError(404, 'no_agent', `No agent ${id}`);
  if (rows[0].revoked_at) throw new AgentError(409, 'agent_revoked', `Agent ${id} is revoked`);
  return rows[0];
}

// Puts one switch into `next` and records it. Returns the permissions now stored and the record's id, or null when
// nothing had to change.
async function apply(c, agent, name, next, { actor, undoOf }) {
  const before = switchState(agent.permissions, name);
  if (sameState(before, next)) return { permissions: agent.permissions, id: null };
  const permissions = withSwitch(agent.permissions, name, next);
  await c.query('update agents set permissions = $2 where id = $1', [agent.id, permissions]);
  const id = await audit(c, {
    actor, action: `agent.access.${name}`, target: agent.id,
    detail: { before, after: next, ...(undoOf ? { undo_of: undoOf } : {}) },
  });
  return { permissions, id };
}

const result = (id, permissions, changed) => ({
  ok: true, changed, agent: { id, permissions: effectivePermissions(permissions), access: accessOf(permissions) },
});

// {id, switch: 'read'|'write', on: boolean, hours?: integer, until?: ISO-8601 with a time zone}
export async function setAccess(pool, body, actor) {
  checkBody(body, ['id', 'switch', 'on', 'hours', 'until']);
  const id = checkId(body.id);
  const name = body.switch;
  if (!Object.hasOwn(SWITCHES, name)) throw invalid(`switch must be ${Object.keys(SWITCHES).join(' or ')}`);
  if (typeof body.on !== 'boolean') throw invalid('on must be true or false');
  const timed = body.hours !== undefined || body.until !== undefined;
  if (timed && !body.on) throw invalid('an end time only applies when switching on');
  if (body.hours !== undefined && body.until !== undefined) throw invalid('give hours or until, not both');
  let until = null;
  if (body.hours !== undefined) {
    if (!Number.isInteger(body.hours) || body.hours < 1 || body.hours > MAX_HOURS) {
      throw invalid(`hours must be an integer from 1 to ${MAX_HOURS}`);
    }
    until = new Date(Date.now() + body.hours * 3_600_000).toISOString();
  } else if (body.until !== undefined && body.until !== null) {
    const ms = typeof body.until === 'string' && INSTANT.test(body.until) ? Date.parse(body.until) : NaN;
    if (!(ms > Date.now())) throw invalid('until must be a future ISO-8601 time with a time zone');
    until = new Date(ms).toISOString();
  }
  // Switched on for a limited time, nothing of it stays permanent: at the end the switch is off.
  const next = { actions: body.on && !until ? [...SWITCHES[name]] : [], until };
  return tx(pool, async (c) => {
    const agent = await lockAgent(c, id);
    const done = await apply(c, agent, name, next, { actor });
    return result(id, done.permissions, done.id !== null);
  });
}

// Every switch of one agent off at once. Its token stays: this is not a revocation.
export async function closeAccess(pool, body, actor) {
  checkBody(body, ['id']);
  const id = checkId(body.id);
  return tx(pool, async (c) => {
    const agent = await lockAgent(c, id);
    const changed = [];
    for (const name of Object.keys(SWITCHES)) {
      const done = await apply(c, agent, name, { actions: [], until: null }, { actor });
      agent.permissions = done.permissions;
      if (done.id) changed.push(done.id);
    }
    return { ...result(id, agent.permissions, changed.length > 0), change_ids: changed };
  });
}

// Expand older action lists exactly as live permissions do. History retains the original end time.
function recorded(name, state, now = -Infinity) {
  return switchState({ actions: state.actions, until: { [name]: state.until } }, name, now);
}

// {change_id}: puts one recorded change back, unless that switch has changed since.
export async function undoAccess(pool, body, actor) {
  checkBody(body, ['change_id']);
  const changeId = parsePgBigInt(body.change_id);
  if (!changeId) throw invalid('change_id is required');
  return tx(pool, async (c) => {
    const found = await c.query('select action, target, detail from audit where id = cast($1 as bigint)', [changeId]);
    const row = found.rows[0];
    if (!row || !LOG_ACTIONS.includes(row.action)) throw new AgentError(404, 'change_not_found', 'No such access change');
    const name = row.action.slice('agent.access.'.length);
    const agent = await lockAgent(c, row.target);
    // Cast in the query: SQLite only returns ids past 2^53 whole for a plain id column or text, not for max().
    const latest = await c.query('select cast(max(id) as text) as id from audit where action = $1 and target = $2', [row.action, row.target]);
    if (latest.rows[0].id !== changeId) {
      const { on } = describeSwitch(name, switchState(agent.permissions, name));
      throw new AgentError(409, 'access_changed', `This switch changed again since; it is ${on ? 'on' : 'off'} now`);
    }
    const done = await apply(c, agent, name, recorded(name, row.detail.before, Date.now()), { actor, undoOf: changeId });
    if (!done.id) throw new AgentError(409, 'nothing_to_undo', 'The access this change replaced has ended');
    return result(agent.id, done.permissions, true);
  });
}

// The newest changes first, each with what undoing it would do now (null when it would do nothing).
export async function listAccessChanges(pool, { agent = null } = {}) {
  const { rows } = await pool.query(
    `select id, at, actor, action, target, detail from audit
     where action in ($1, $2) and (cast($3 as text) is null or target = $3)
     order by id desc limit ${RECENT}`,
    [...LOG_ACTIONS, agent],
  );
  if (!rows.length) return [];
  const agents = await pool.query('select id, permissions, revoked_at from agents');
  const byId = new Map(agents.rows.map((a) => [a.id, a]));
  const seen = new Set();
  return rows.map((row) => {
    const name = row.action.slice('agent.access.'.length);
    const key = `${row.target} ${name}`;
    const latest = !seen.has(key);
    seen.add(key);
    const holder = byId.get(row.target);
    let undo = null;
    if (latest && holder && !holder.revoked_at) {
      const restored = recorded(name, row.detail.before, Date.now());
      if (!sameState(switchState(holder.permissions, name), restored)) {
        const { on, until } = describeSwitch(name, restored);
        undo = { on, until };
      }
    }
    return {
      id: String(row.id),
      at: row.at,
      actor: row.actor,
      agent: row.target,
      switch: name,
      before: describeSwitch(name, recorded(name, row.detail.before)),
      after: describeSwitch(name, recorded(name, row.detail.after)),
      undo,
    };
  });
}
