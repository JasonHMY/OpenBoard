import crypto from 'node:crypto';
import { accessOf, allows, effectivePermissions, switchOf } from './access.js';
import { audit, isSqlite, tx } from './db.js';
import { formatWireId, formatWireIdStr, parsePgBigInt } from './ids.js';
import { containsBoardSecret } from './secrets.js';
import {
  TODO_LIMITS, TODO_STATES, TodoRefused, addTodo, completeTodo, editTodo, listTodos, sendTodoNotices,
} from './todos.js';

// The agent actions. HTTP (src/server.js) and MCP (src/mcp.js) both go through runAction().

// A refused action. The body has the same shape on HTTP and in an MCP tool result.
export class Rejection extends Error {
  constructor(why, reason, extra = {}) {
    super(reason);
    this.why = why;
    this.extra = extra;
  }
  get status() {
    return HTTP_STATUS[this.why] ?? 400;
  }
  toJSON() {
    return { ok: false, status: 'rejected', why: this.why, reason: this.message, ...this.extra };
  }
}

// Thrown when the agent was revoked while its request was in flight. Answered exactly like any bad token.
export class Revoked extends Error {}

// Every write first takes a shared lock on the agent's row. Revocation and switch changes take an exclusive lock on the
// same row, so a write either finishes before them (and a release then sees it) or fails here.
async function lockLiveAgent(c, id, action) {
  const { rows } = await c.query('select permissions from agents where id = $1 and revoked_at is null for share', [id]);
  if (!rows.length) throw new Revoked('agent revoked');
  return stillAllowed(rows[0].permissions, action);
}

// The agent's permissions as they are now, or a refusal when the action is no longer among them.
function stillAllowed(stored, action) {
  const permissions = effectivePermissions(stored);
  if (!allows(permissions?.actions, action)) throw denied(action, accessOf(stored));
  return permissions;
}

// Says which switch is missing, and when it ended if it had an end time.
function denied(action, access) {
  const permission = switchOf(action);
  const expiredAt = access?.[permission]?.expired_at;
  const why = expiredAt ? `its ${permission} access expired at ${expiredAt}`
    : access?.[permission]?.partial ? 'it is not in its action list'
      : `its ${permission} access is off`;
  return new Rejection('permission_denied', `This agent may not use ${action}: ${why}. The board owner can change this on the Agents page.`,
    { permission, ...(expiredAt ? { expired_at: expiredAt } : {}) });
}

const HTTP_STATUS = Object.freeze({
  'invalid-input': 400,
  permission_denied: 403,
  'not-found': 404,
  'stale-base': 409,
  conflict: 409,
  credential_blocked: 422,
  owner_decided: 409,
  not_open: 409,
});

export const CARD_STATES = Object.freeze(['todo', 'doing', 'queued', 'waiting', 'you', 'stopped', 'done']);
export const READ_CARD_STATES = CARD_STATES;
export const RECEIPTS = Object.freeze(['delivered', 'checking', 'failed']);
export const STEP_STATUSES = Object.freeze(['todo', 'doing', 'done', 'stop']);
const PROJECT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
const LIMITS = Object.freeze({
  title: 200,
  body: 20000,
  question: 4000,
  suggest: 2000,
  option: 200,
  options: 3,
  cardYouOptions: 4,
  steps: 20,
  stepName: 120,
  stepWhy: 240,
  previewUrl: 1024,
  refusal: 500,
  query: 200,
});

const projectArg = { type: 'string', description: 'Project name.' };
const keyArg = { type: 'string', description: 'Card key, unique within the project (letters, digits, . _ -; up to 80).' };
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const todoId = { type: ['string', 'integer'], description: 'To-do id.' };
const todoText = (name, description) => ({ type: ['string', 'null'], maxLength: TODO_LIMITS[name], description });
const todoFields = {
  title: { type: 'string', maxLength: TODO_LIMITS.title, description: 'One line saying what the owner has to do.' },
  note: todoText('note', 'What the owner needs to know to do it.'),
  copy: todoText('copy', 'Text the owner can copy with one press. Not together with link.'),
  link: todoText('link', 'https:// page the owner can open. Not together with copy.'),
  date: { type: ['string', 'null'], description: 'The day it is for, YYYY-MM-DD. Without one it is not urgent.' },
  word: todoText('word', 'A short word beside the date, such as "at the office".'),
};

export const ACTIONS = Object.freeze([
  {
    name: 'list_projects',
    title: 'List projects',
    description: 'List the projects this agent may use.',
    inputSchema: object({}),
    run: listProjects,
  },
  {
    name: 'list_cards',
    title: 'List cards',
    description: 'List cards, newest change first, without bodies. Each card carries write_base for write_card.',
    inputSchema: object({ project: projectArg, state: { type: 'string', enum: READ_CARD_STATES } }),
    run: listCards,
  },
  {
    name: 'search_cards',
    title: 'Search cards',
    description: 'Search cards by words, finished ones included, newest card first. Every word must appear in the title, key, body, question or suggestion (title and key only without read_card). Pass next_cursor back as cursor for more.',
    inputSchema: object({
      query: { type: 'string', maxLength: LIMITS.query, description: 'Words to find, separated by spaces.' },
      project: projectArg,
      limit: { type: 'integer', minimum: 1, maximum: 50 },
      cursor: { type: 'string', description: 'next_cursor of the previous page.' },
    }, ['query']),
    run: searchCards,
  },
  {
    name: 'read_card',
    title: 'Read card',
    description: 'Read one card. card is null when it does not exist. card.write_base is what write_card needs next.',
    inputSchema: object({ project: projectArg, key: keyArg }, ['project', 'key']),
    run: readCard,
  },
  {
    name: 'write_card',
    title: 'Write card',
    description: 'Create or change a card. base is the write_base you read, or null to create a card you believe does not exist. A stale base is refused with why "stale-base" and the current card: read again, merge, retry.',
    inputSchema: object({
      project: projectArg,
      key: keyArg,
      base: { type: ['string', 'null'], description: 'write_base from read_card or list_cards; null creates.' },
      title: { type: 'string', maxLength: LIMITS.title },
      state: { type: 'string', enum: CARD_STATES },
      body: { type: 'string', maxLength: LIMITS.body },
      ask: { type: ['string', 'null'], maxLength: LIMITS.question },
      suggest: { type: ['string', 'null'], maxLength: LIMITS.suggest },
      options: { type: ['array', 'null'], items: { type: 'string', maxLength: LIMITS.option }, maxItems: LIMITS.cardYouOptions },
      steps: {
        type: ['array', 'null'],
        maxItems: LIMITS.steps,
        items: object({
          name: { type: 'string', maxLength: LIMITS.stepName },
          status: { type: 'string', enum: STEP_STATUSES },
          done: { type: 'integer', minimum: 0 },
          total: { type: 'integer', minimum: 1 },
          why: { type: 'string', maxLength: LIMITS.stepWhy },
        }, ['name', 'status']),
      },
      due_at: { type: ['string', 'null'], maxLength: 64 },
      look: { type: 'boolean' },
      preview_url: { type: ['string', 'null'], maxLength: LIMITS.previewUrl },
    }, ['project', 'key', 'base']),
    run: writeCard,
  },
  {
    name: 'ask_owner',
    title: 'Ask the owner',
    description: 'Ask the board owner a question, optionally about one card. The answer arrives through fetch_replies.',
    inputSchema: object({
      project: projectArg,
      key: keyArg,
      question: { type: 'string', maxLength: LIMITS.question },
      options: { type: 'array', items: { type: 'string', maxLength: LIMITS.option }, maxItems: LIMITS.options },
    }, ['project', 'question']),
    run: askOwner,
  },
  {
    name: 'fetch_replies',
    title: 'Fetch replies',
    description: 'Fetch owner replies and tasks you have not acknowledged, oldest first. Fetching records claimed_at only; an item comes back until ack_replies.',
    inputSchema: object({
      after: { type: ['integer', 'string'], description: 'Only replies/tasks with reply_id above this (0 or positive bigint).' },
      limit: { type: 'integer', minimum: 1, maximum: 20 },
    }),
    run: fetchReplies,
  },
  {
    name: 'ack_replies',
    title: 'Acknowledge replies',
    description: 'Report what happened to fetched replies or tasks: delivered (handled), checking (a person must look) or failed (with refusal).',
    inputSchema: object({
      receipts: {
        type: 'array',
        minItems: 1,
        maxItems: 50,
        items: object({
          reply_id: { type: ['integer', 'string'] },
          status: { type: 'string', enum: RECEIPTS },
          refusal: { type: 'string', maxLength: LIMITS.refusal },
        }, ['reply_id', 'status']),
      },
    }, ['receipts']),
    run: ackReplies,
  },
  {
    name: 'list_todos',
    title: 'List to-dos',
    description: 'List one project\'s to-dos in one state (open unless said), last changed first. Pass next_cursor back as cursor for more.',
    inputSchema: object({
      project: projectArg,
      state: { type: 'string', enum: TODO_STATES },
      cursor: { type: 'string', description: 'next_cursor of the previous page.' },
    }, ['project']),
    run: listTodoItems,
  },
  {
    name: 'add_todo',
    title: 'Add a to-do',
    description: 'Put something the owner has to do in person, and that no agent is waiting for, on the project\'s to-do list. A decision, or anything that blocks you, belongs on a you card or ask_owner; what you can do yourself does not belong here. The same title from the same card returns the one already there.',
    inputSchema: object({ project: projectArg, ...todoFields, card: { type: 'string', description: 'Key of the card it came from.' } }, ['project', 'title']),
    run: addTodoItem,
  },
  {
    name: 'edit_todo',
    title: 'Edit a to-do',
    description: 'Change the text or date of an open or set-aside to-do. rev is the one you read; null clears a field. The title of a to-do the owner wrote cannot be changed.',
    inputSchema: object({ project: projectArg, id: todoId, rev: { type: 'integer', minimum: 1 }, ...todoFields }, ['project', 'id', 'rev']),
    run: editTodoItem,
  },
  {
    name: 'complete_todo',
    title: 'Mark a to-do done',
    description: 'Mark an open to-do done when you can show it is, giving that proof. Once the owner has pressed it, only the owner changes it.',
    inputSchema: object({ project: projectArg, id: todoId, proof: { type: 'string', maxLength: TODO_LIMITS.proof } }, ['project', 'id', 'proof']),
    run: completeTodoItem,
  },
]);

const BY_NAME = new Map(ACTIONS.map((a) => [a.name, a]));
export const hasAction = (name) => BY_NAME.has(name);

// The one entry point. Checks run in the contract order: action, then project, then input.
export async function runAction(ctx, name, input) {
  const action = BY_NAME.get(name);
  if (!action) throw new Rejection('not-found', `Unknown action: ${name}`);
  if (!allows(ctx.agent.permissions?.actions, name)) throw denied(name, ctx.agent.access);
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new Rejection('invalid-input', 'Input must be a JSON object');
  }
  if (typeof input.project === 'string' && !allows(ctx.agent.permissions?.projects, input.project)) {
    throw new Rejection('permission_denied', `This agent may not use project ${input.project}`);
  }
  const allowed = new Set(Object.keys(action.inputSchema.properties));
  for (const k of Object.keys(input)) {
    if (!allowed.has(k)) throw new Rejection('invalid-input', `Unknown field: ${k}`);
  }
  try {
    return await action.run(ctx, input);
  } catch (e) {
    if (!(e instanceof TodoRefused)) throw e;
    const { actions } = ctx.agent.permissions ?? {};
    const shown = e.row && allows(actions, 'list_todos') ? { todo: seenBy(actions, e.row) } : {};
    throw new Rejection(e.why, e.message, shown);
  }
}

export { allows };

// write_base is "<version>.<mac>": opaque to agents, so a write must start from a read.
export function writeBase(baseKey, project, key, version) {
  const mac = crypto.createHmac('sha256', baseKey).update(`${project}\n${key}\n${version}`).digest('base64url');
  return `${version}.${mac.slice(0, 22)}`;
}

function baseVersion(baseKey, project, key, base) {
  const m = typeof base === 'string' ? /^(\d{1,9})\.[A-Za-z0-9_-]{22}$/.exec(base) : null;
  if (!m) return null;
  const version = Number(m[1]);
  const expected = Buffer.from(writeBase(baseKey, project, key, version));
  const given = Buffer.from(base);
  return expected.length === given.length && crypto.timingSafeEqual(expected, given) ? version : null;
}

function cardOut(baseKey, project, row, { body = true } = {}) {
  const card = {
    project,
    key: row.key,
    title: row.title,
    state: row.state,
    holder: row.holder,
    version: row.version,
    write_base: writeBase(baseKey, project, row.key, row.version),
    created_at: row.created_at,
    updated_at: row.updated_at,
    updated_by: row.updated_by,
  };
  if (row.due_at !== undefined) card.due_at = row.due_at;
  if (row.look !== undefined) card.look = row.look;
  if (row.seen_at !== undefined) card.seen_at = row.seen_at;
  if (row.answered_at !== undefined) card.answered_at = row.answered_at;
  if (body) {
    if (row.body !== undefined) card.body = row.body;
    if (row.ask !== undefined) card.ask = row.ask;
    if (row.suggest !== undefined) card.suggest = row.suggest;
    if (row.options !== undefined) card.options = row.options;
    if (row.steps !== undefined) card.steps = row.steps;
    if (row.last_answer !== undefined) card.last_answer = row.last_answer;
    if (row.preview_url !== undefined) card.preview_url = row.preview_url;
  }
  return card;
}

async function listProjects({ pool, agent }) {
  const { rows } = await pool.query('select name, created_at, now() as snapshot_at from projects order by name');
  return {
    projects: rows.filter((p) => allows(agent.permissions?.projects, p.name)).map(({ name, created_at }) => ({ name, created_at })),
    snapshot_at: rows[0]?.snapshot_at ?? new Date(),
  };
}

function tsParam(db, index) {
  return isSqlite(db) ? `$${index}` : `cast($${index} as timestamptz)`;
}

async function getHeldCardIds(db, cardIds, nowIso) {
  if (!cardIds.length) return new Set();
  const ph = cardIds.map((_, i) => `cast($${i + 1} as bigint)`).join(', ');
  const nowIdx = cardIds.length + 1;
  const { rows } = await db.query(
    `select distinct q.card_id
     from messages r
     join messages q on q.id = r.question_id
     where r.kind = 'reply'
       and r.cancelled_at is null and r.withdrawn_at is null and r.superseded_by is null
       and r.hold_until is not null and r.hold_until > ${tsParam(db, nowIdx)}
       and q.kind = 'question' and q.source = 'card_you'
       and q.card_id in (${ph})`,
    [...cardIds, nowIso],
  );
  return new Set(rows.map((r) => String(r.card_id)));
}

function maskHeldCardRow(row, heldCardIds) {
  if (!row || !heldCardIds.has(String(row.id))) return row;
  const masked = { ...row, state: 'you' };
  if (row.answered_at !== undefined) masked.answered_at = null;
  if (row.last_answer !== undefined) masked.last_answer = null;
  return masked;
}

async function listCards({ pool, agent, baseKey }, input) {
  const state = optionalEnum(input, 'state', READ_CARD_STATES);
  let projects;
  if (input.project !== undefined) {
    projects = [await existingProject(pool, input.project)];
  } else {
    const { rows } = await pool.query('select id, name from projects order by name');
    projects = rows.filter((p) => allows(agent.permissions?.projects, p.name));
  }
  if (!projects.length) return { cards: [] };
  const names = new Map(projects.map((p) => [String(p.id), p.name]));
  const ids = projects.map((p) => p.id);
  const inPlaceholders = ids.map((_, i) => `cast($${i + 1} as bigint)`).join(', ');
  const stateParam = ids.length + 1;
  const sqlStateFilter = state === 'you'
    ? `state in ('you', 'waiting')`
    : `(cast($${stateParam} as text) is null or state = $${stateParam})`;
  const sqlParams = state === 'you' ? [...ids] : [...ids, state ?? null];
  const { rows } = await pool.query(
    `select id, project_id, key, title, state, holder, version, created_at, updated_at, updated_by from cards
     where project_id in (${inPlaceholders}) and ${sqlStateFilter}
     order by updated_at desc, id desc limit 1000`,
    sqlParams,
  );
  const nowIso = new Date().toISOString();
  const waitingIds = rows.filter((r) => r.state === 'waiting').map((r) => r.id);
  const heldCardIds = await getHeldCardIds(pool, waitingIds, nowIso);
  const masked = rows.map((r) => maskHeldCardRow(r, heldCardIds));
  const filtered = state ? masked.filter((r) => r.state === state) : masked;
  return { cards: filtered.slice(0, 500).map((r) => cardOut(baseKey, names.get(String(r.project_id)), r)) };
}

const SEARCH_BATCH = 500;

// Matching happens here rather than in SQL, so both databases fold case the same way (also beyond ASCII) and %, _ and
// other pattern characters stay ordinary text.
async function searchCards({ pool, agent }, input) {
  const words = requireString(input, 'query', { max: LIMITS.query }).toLowerCase().split(/\s+/).filter(Boolean);
  const limit = optionalInt(input, 'limit', 1, 50) ?? 20;
  let before = null;
  if (input.cursor !== undefined) {
    before = typeof input.cursor === 'string' ? parsePgBigInt(input.cursor) : null;
    if (!before) throw new Rejection('invalid-input', 'cursor must be the next_cursor of an earlier page');
  }
  let projects;
  if (input.project !== undefined) {
    projects = [await existingProject(pool, input.project)];
  } else {
    const { rows } = await pool.query('select id, name from projects');
    projects = rows.filter((p) => allows(agent.permissions?.projects, p.name));
  }
  if (!projects.length) return { cards: [], next_cursor: null };
  const names = new Map(projects.map((p) => [String(p.id), p.name]));
  const ids = projects.map((p) => p.id);
  const inPlaceholders = ids.map((_, i) => `cast($${i + 1} as bigint)`).join(', ');
  const beforeParam = `cast($${ids.length + 1} as bigint)`;
  // Without read_card only what list_cards shows may match, or a search could probe the text of a card.
  const readable = allows(agent.permissions?.actions, 'read_card');

  const found = [];
  while (found.length <= limit) {
    const { rows } = await pool.query(
      `select id, project_id, key, title, state, body, ask, suggest, updated_at from cards
       where project_id in (${inPlaceholders}) and (${beforeParam} is null or id < ${beforeParam})
       order by id desc limit ${SEARCH_BATCH}`,
      [...ids, before],
    );
    for (const row of rows) {
      const texts = readable ? [row.body, row.ask, row.suggest].filter(Boolean) : [];
      const all = [row.key, row.title, ...texts].join('\n').toLowerCase();
      if (!words.every((w) => all.includes(w))) continue;
      found.push({ row, snippet: snippetOf(texts, words) });
      if (found.length > limit) break;
    }
    if (rows.length < SEARCH_BATCH) break;
    before = String(rows[rows.length - 1].id);
  }

  const page = found.slice(0, limit);
  const waiting = page.filter((f) => f.row.state === 'waiting').map((f) => f.row.id);
  const held = await getHeldCardIds(pool, waiting, new Date().toISOString());
  return {
    cards: page.map(({ row, snippet }) => ({
      project: names.get(String(row.project_id)),
      key: row.key,
      title: row.title,
      state: maskHeldCardRow(row, held).state,
      updated_at: row.updated_at,
      ...(snippet ? { snippet } : {}),
    })),
    next_cursor: found.length > limit ? String(page[page.length - 1].row.id) : null,
  };
}

// About 120 characters around the first word found in the text of a card.
function snippetOf(texts, words) {
  for (const text of texts) {
    const lower = text.toLowerCase();
    const hits = words.map((w) => lower.indexOf(w)).filter((i) => i >= 0);
    if (!hits.length) continue;
    const start = Math.max(0, Math.min(...hits) - 40);
    const piece = text.slice(start, start + 120).replace(/\s+/g, ' ').trim();
    return `${start > 0 ? '...' : ''}${piece}${start + 120 < text.length ? '...' : ''}`;
  }
  return null;
}

const CARD_COLS = `id, key, title, state, body, holder, version,
  ask, suggest, options, steps, due_at, look, seen_at, answered_at, last_answer, preview_url,
  created_at, updated_at, updated_by`;

async function readCard({ pool, baseKey }, input) {
  const project = await existingProject(pool, input.project);
  const key = requireString(input, 'key', { pattern: KEY, max: 80 });
  const { rows } = await pool.query(
    `select ${CARD_COLS} from cards where project_id = $1 and key = $2`,
    [project.id, key],
  );
  if (!rows.length) return { card: null };
  const row = rows[0];
  const heldCardIds = row.state === 'waiting'
    ? await getHeldCardIds(pool, [row.id], new Date().toISOString())
    : new Set();
  return { card: cardOut(baseKey, project.name, maskHeldCardRow(row, heldCardIds)) };
}

function parseNullableText(input, field, max) {
  if (!Object.hasOwn(input, field)) return { present: false, value: undefined };
  if (input[field] === null) return { present: true, value: null };
  if (typeof input[field] !== 'string') throw new Rejection('invalid-input', `${field} must be a string or null`);
  const v = input[field].trim();
  if (!v) return { present: true, value: null };
  if (v.length > max) throw new Rejection('invalid-input', `${field} is at most ${max} characters`);
  return { present: true, value: v };
}

function parseCardOptions(input) {
  if (!Object.hasOwn(input, 'options')) return { present: false, value: undefined };
  if (input.options === null) return { present: true, value: null };
  if (!Array.isArray(input.options) || input.options.length > LIMITS.cardYouOptions ||
      !input.options.every((o) => typeof o === 'string' && o.trim() && o.length <= LIMITS.option)) {
    throw new Rejection('invalid-input', `options must be null or up to ${LIMITS.cardYouOptions} short strings`);
  }
  const clean = input.options.map((o) => o.trim());
  return { present: true, value: clean.length ? clean : null };
}

function parseSteps(input) {
  if (!Object.hasOwn(input, 'steps')) return { present: false, value: undefined };
  if (input.steps === null) return { present: true, value: null };
  if (!Array.isArray(input.steps) || input.steps.length > LIMITS.steps) {
    throw new Rejection('invalid-input', `steps must be null or an array of up to ${LIMITS.steps} items`);
  }
  const clean = [];
  for (const s of input.steps) {
    if (!s || typeof s !== 'object' || Array.isArray(s)) throw new Rejection('invalid-input', 'Each step must be an object');
    for (const k of Object.keys(s)) {
      if (!['name', 'status', 'done', 'total', 'why'].includes(k)) throw new Rejection('invalid-input', `Unknown step field: ${k}`);
    }
    if (typeof s.name !== 'string' || !s.name.trim() || s.name.length > LIMITS.stepName) {
      throw new Rejection('invalid-input', `step.name must be 1..${LIMITS.stepName} characters`);
    }
    if (!STEP_STATUSES.includes(s.status)) {
      throw new Rejection('invalid-input', `step.status must be one of: ${STEP_STATUSES.join(', ')}`);
    }
    const item = { name: s.name.trim(), status: s.status };
    if (s.done !== undefined || s.total !== undefined) {
      if (!Number.isInteger(s.done) || !Number.isInteger(s.total) || s.total < 1 || s.done < 0 || s.done > s.total) {
        throw new Rejection('invalid-input', 'step done/total must be integers with 0 <= done <= total and total >= 1');
      }
      item.done = s.done;
      item.total = s.total;
    }
    if (s.why !== undefined && s.why !== null) {
      if (typeof s.why !== 'string' || s.why.length > LIMITS.stepWhy) {
        throw new Rejection('invalid-input', `step.why must be up to ${LIMITS.stepWhy} characters`);
      }
      if (s.why.trim()) item.why = s.why.trim();
    }
    clean.push(item);
  }
  return { present: true, value: clean.length ? clean : null };
}

function parseDueAt(input) {
  if (!Object.hasOwn(input, 'due_at')) return { present: false, value: undefined };
  if (input.due_at === null) return { present: true, value: null };
  if (typeof input.due_at !== 'string' || input.due_at.length > 64) {
    throw new Rejection('invalid-input', 'due_at must be an ISO-8601 timestamp string or null');
  }
  const ms = Date.parse(input.due_at);
  if (!Number.isFinite(ms)) throw new Rejection('invalid-input', 'due_at must be a valid timestamp');
  return { present: true, value: new Date(ms).toISOString() };
}

function parsePreviewUrl(input) {
  if (!Object.hasOwn(input, 'preview_url')) return { present: false, value: undefined };
  if (input.preview_url === null) return { present: true, value: null };
  if (typeof input.preview_url !== 'string' || input.preview_url.length > LIMITS.previewUrl || /[\u0000-\u001f\u007f]/.test(input.preview_url)) {
    throw new Rejection('invalid-input', `preview_url must be a clean https URL up to ${LIMITS.previewUrl} characters`);
  }
  let parsed;
  try {
    parsed = new URL(input.preview_url.trim());
  } catch {
    throw new Rejection('invalid-input', 'preview_url must be a valid https URL');
  }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw new Rejection('invalid-input', 'preview_url must use https without embedded credentials');
  }
  return { present: true, value: parsed.toString() };
}

function parseLook(input) {
  if (!Object.hasOwn(input, 'look')) return { present: false, value: undefined };
  if (typeof input.look !== 'boolean') throw new Rejection('invalid-input', 'look must be a boolean');
  return { present: true, value: input.look };
}

function sameJson(a, b) {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

async function writeCard({ pool, agent, baseKey, adminKey }, input) {
  const project = await existingProject(pool, input.project);
  if (typeof input.key === 'string') blockCredentials(adminKey, input.key);
  const key = requireString(input, 'key', { pattern: KEY, max: 80 });
  if (!Object.hasOwn(input, 'base')) {
    throw new Rejection('invalid-input', 'base is required: the write_base you read, or null to create');
  }
  if (input.base !== null && typeof input.base !== 'string') throw new Rejection('invalid-input', 'base must be a string or null');
  const title = optionalString(input, 'title', LIMITS.title);
  const state = optionalEnum(input, 'state', CARD_STATES);
  const body = optionalString(input, 'body', LIMITS.body, true);
  const askField = parseNullableText(input, 'ask', LIMITS.question);
  const suggestField = parseNullableText(input, 'suggest', LIMITS.suggest);
  const optionsField = parseCardOptions(input);
  const stepsField = parseSteps(input);
  const dueAtField = parseDueAt(input);
  const lookField = parseLook(input);
  const previewUrlField = parsePreviewUrl(input);

  blockCredentials(
    adminKey,
    key,
    title,
    body,
    askField.value,
    suggestField.value,
    previewUrlField.value,
    ...(optionsField.value ?? []),
    ...(stepsField.value ? stepsField.value.flatMap((s) => [s.name, s.why]) : []),
  );

  const actor = `agent:${agent.id}`;

  return tx(pool, async (c) => {
    const permissions = await lockLiveAgent(c, agent.id, 'write_card');
    // An agent allowed to write but not to read gets cards back without readable bodies/v2 text fields.
    const shown = { body: allows(permissions.actions, 'read_card') };
    const canHoldYou = allows(permissions.projects, project.name) &&
      allows(permissions.actions, 'ask_owner') &&
      allows(permissions.actions, 'fetch_replies') &&
      allows(permissions.actions, 'ack_replies');
    const current = await c.query(`select ${CARD_COLS} from cards where project_id = $1 and key = $2 for update`, [project.id, key]);
    const now = current.rows[0];
    const nowIso = new Date().toISOString();
    const maskForStale = async (row) => {
      if (!row || row.state !== 'waiting') return row;
      const held = await getHeldCardIds(c, [row.id], nowIso);
      return maskHeldCardRow(row, held);
    };
    if (input.base === null) {
      if (now) throw stale(baseKey, project.name, await maskForStale(now), 'The card already exists', shown);
      if (!title) throw new Rejection('invalid-input', 'A new card needs a title');
    } else {
      const version = baseVersion(baseKey, project.name, key, input.base);
      if (version === null) throw new Rejection('invalid-input', 'base is not a write_base from this board; read the card again');
      if (!now) throw new Rejection('not-found', `No card ${key} in ${project.name}; write with base null to create it`);
      if (now.version !== version) throw stale(baseKey, project.name, await maskForStale(now), `The card is at version ${now.version}, not ${version}`, shown);
    }

    if (now && now.state === 'waiting') {
      const held = await getHeldCardIds(c, [now.id], nowIso);
      if (held.size > 0) {
        throw new Rejection('conflict', 'Card has a pending owner decision in its undo window; retry shortly', { retryable: true });
      }
    }

    const nextState = state ?? now?.state ?? 'todo';
    const nextLook = lookField.present ? lookField.value : (now?.look ?? false);
    // An agent without read_card must NEVER inherit prior ask/suggest/options into a card_you question (anti-leak).
    const blindExistingYou = !shown.body && Boolean(now) && nextState === 'you';
    const nextAsk = blindExistingYou
      ? (askField.present ? askField.value : null)
      : (askField.present ? askField.value : (now?.ask ?? null));
    const nextSuggest = blindExistingYou
      ? (suggestField.present ? suggestField.value : null)
      : (suggestField.present ? suggestField.value : (now?.suggest ?? null));
    const nextOptions = blindExistingYou
      ? (optionsField.present ? optionsField.value : null)
      : (optionsField.present ? optionsField.value : (now?.options ?? null));
    const nextSteps = stepsField.present ? stepsField.value : (now?.steps ?? null);
    const clearDueOnStateChange = Boolean(now) && now.state !== nextState && (nextState === 'you' || nextState === 'todo' || nextState === 'done');
    const nextDueAt = dueAtField.present ? dueAtField.value : (clearDueOnStateChange ? null : (now?.due_at ?? null));
    const nextPreviewUrl = previewUrlField.present ? previewUrlField.value : (now?.preview_url ?? null);

    if (nextState === 'you') {
      if (!canHoldYou) {
        throw new Rejection('permission_denied', 'Writing a you card requires ask_owner, fetch_replies and ack_replies permissions');
      }
      if (!nextAsk) {
        throw new Rejection('invalid-input', 'A you card requires a non-empty ask question');
      }
    }

    const resetSeen = nextState === 'done' && nextLook && (!now || now.state !== 'done' || !now.look || lookField.present);
    const nextSeenAt = resetSeen ? null : (now?.seen_at ?? null);

    let rows;
    if (input.base === null) {
      ({ rows } = await c.query(
        `insert into cards (
           project_id, key, title, state, body, holder, version,
           ask, suggest, options, steps, due_at, look, seen_at, preview_url, updated_by
         )
         values ($1, $2, $3, $4, $5, $6, 1, $7, $8, $9, $10, $11, $12, $13, $14, $15)
         on conflict (project_id, key) do nothing
         returning ${CARD_COLS}`,
        [
          project.id, key, title, nextState, body ?? '', agent.id,
          nextAsk, nextSuggest,
          nextOptions === null ? null : JSON.stringify(nextOptions),
          nextSteps === null ? null : JSON.stringify(nextSteps),
          nextDueAt, nextLook, nextSeenAt, nextPreviewUrl, actor,
        ],
      ));
      if (!rows.length) {
        const raced = await c.query(`select ${CARD_COLS} from cards where project_id = $1 and key = $2`, [project.id, key]);
        throw stale(baseKey, project.name, await maskForStale(raced.rows[0]), 'The card already exists', shown);
      }
    } else {
      ({ rows } = await c.query(
        `update cards
         set title = coalesce($3, title),
             state = $4,
             body = coalesce($5, body),
             holder = $6,
             ask = $7,
             suggest = $8,
             options = $9,
             steps = $10,
             due_at = $11,
             look = $12,
             seen_at = $13,
             preview_url = $14,
             version = version + 1,
             updated_at = now(),
             updated_by = $15
         where project_id = $1 and key = $2
         returning ${CARD_COLS}`,
        [
          project.id, key, title ?? null, nextState, body ?? null, agent.id,
          nextAsk, nextSuggest,
          nextOptions === null ? null : JSON.stringify(nextOptions),
          nextSteps === null ? null : JSON.stringify(nextSteps),
          nextDueAt, nextLook, nextSeenAt, nextPreviewUrl, actor,
        ],
      ));
    }

    const saved = rows[0];
    // Maintain the open card_you question inside the same agents -> cards -> messages lock order.
    const openQ = await c.query(
      `select id, agent_id, body, suggest, options from messages
       where card_id = $1 and source = 'card_you' and kind = 'question'
         and answered_at is null and withdrawn_at is null
       for update`,
      [saved.id],
    );
    const existingQ = openQ.rows[0] ?? null;
    if (nextState === 'you') {
      const unchanged = existingQ &&
        existingQ.agent_id === agent.id &&
        existingQ.body === nextAsk &&
        (existingQ.suggest ?? null) === (nextSuggest ?? null) &&
        sameJson(existingQ.options, nextOptions);
      if (!unchanged) {
        if (existingQ) {
          // 3-step update: withdraw first to release unique partial index messages_open_card_you, insert newQ, then link superseded_by.
          await c.query('update messages set withdrawn_at = now() where id = $1', [existingQ.id]);
        }
        const insertedQ = await c.query(
          `insert into messages (kind, source, card_id, agent_id, project_id, card_key, body, suggest, options)
           values ('question', 'card_you', $1, $2, $3, $4, $5, $6, $7)
           returning id`,
          [
            saved.id, agent.id, project.id, key, nextAsk, nextSuggest,
            nextOptions === null ? null : JSON.stringify(nextOptions),
          ],
        );
        if (existingQ && insertedQ.rows[0]?.id !== undefined) {
          await c.query('update messages set superseded_by = cast($2 as bigint) where id = cast($1 as bigint)', [
            existingQ.id,
            insertedQ.rows[0].id,
          ]);
        }
      }
    } else if (existingQ) {
      await c.query('update messages set withdrawn_at = now() where id = $1', [existingQ.id]);
    }

    const card = cardOut(baseKey, project.name, saved);
    await audit(c, {
      actor,
      action: 'card.write',
      project: project.name,
      target: key,
      detail: { version: card.version, state: card.state, title: card.title, body: card.body },
    });
    return { ok: true, status: 'adopted', card: cardOut(baseKey, project.name, saved, shown) };
  });
}

function stale(baseKey, project, row, reason, shown) {
  return new Rejection('stale-base', `${reason}; read it again, merge and retry`, { retryable: true, card: cardOut(baseKey, project, row, shown) });
}

async function askOwner({ pool, agent, adminKey }, input) {
  const project = await existingProject(pool, input.project);
  const question = requireString(input, 'question', { max: LIMITS.question });
  const key = input.key === undefined ? null : requireString(input, 'key', { pattern: KEY, max: 80 });
  let options = null;
  if (input.options !== undefined) {
    if (!Array.isArray(input.options) || input.options.length > LIMITS.options ||
        !input.options.every((o) => typeof o === 'string' && o.trim() && o.length <= LIMITS.option)) {
      throw new Rejection('invalid-input', `options must be up to ${LIMITS.options} short strings`);
    }
    options = input.options.map((o) => o.trim());
  }
  blockCredentials(adminKey, question, ...(options ?? []));
  return tx(pool, async (c) => {
    await lockLiveAgent(c, agent.id, 'ask_owner');
    if (key) {
      const found = await c.query('select 1 from cards where project_id = $1 and key = $2', [project.id, key]);
      if (!found.rows.length) throw new Rejection('not-found', `No card ${key} in ${project.name}`);
    }
    const { rows } = await c.query(
      `insert into messages (kind, agent_id, project_id, card_key, body, options)
       values ('question', $1, $2, $3, $4, $5) returning id, created_at`,
      [agent.id, project.id, key, question, options === null ? null : JSON.stringify(options)],
    );
    const idStr = formatWireIdStr(rows[0].id);
    const id = formatWireId(rows[0].id);
    await audit(c, {
      actor: `agent:${agent.id}`,
      action: 'question.ask',
      project: project.name,
      target: key ? `${key} question:${idStr}` : `question:${idStr}`,
      detail: { question, options },
    });
    return { ok: true, status: 'adopted', question: { id, id_str: idStr, project: project.name, key, created_at: rows[0].created_at } };
  });
}

async function fetchReplies({ pool, agent }, input) {
  // What the owner changed on the to-do list goes out now. A notice that fails waits for the next fetch: replies do not.
  await sendTodoNotices(pool, agent.id).catch((e) => process.emitWarning(`to-do notice not queued: ${e.message}`));
  const after = input.after === undefined ? '0' : parsePgBigInt(input.after, { allowZero: true });
  if (after === null) throw new Rejection('invalid-input', 'after must be 0 or a positive integer id');
  const limit = optionalInt(input, 'limit', 1, 20) ?? 20;
  const nowIso = new Date().toISOString();
  const { rows, hasMore, instanceId, routeVersion, routeBoundBy } = await tx(pool, async (c) => {
    const agRes = await c.query(
      'select route_version, route_bound_by, permissions from agents where id = $1 and revoked_at is null for share',
      [agent.id],
    );
    if (!agRes.rows.length) throw new Revoked('agent revoked');
    stillAllowed(agRes.rows[0].permissions, 'fetch_replies');
    const meta = await c.query('select instance_id from board_meta where id = 1');
    // Monotonic visibility barrier: do not return messages with id > earliest active hold_until reply
    // for this agent so persistent next_after cursors never skip a reply once its 5s undo window closes.
    const heldRes = await c.query(
      `select min(id) as min_held_id from messages
       where agent_id = $1 and kind in ('reply', 'task')
         and acked_at is null and withdrawn_at is null and cancelled_at is null and superseded_by is null
         and hold_until is not null and hold_until > ${tsParam(c, 2)}`,
      [agent.id, nowIso],
    );
    const minHeldId = heldRes.rows[0]?.min_held_id ?? null;

    let res;
    let more = false;
    if (isSqlite(c)) {
      const picked = await c.query(
        `select id from messages
         where agent_id = $1 and kind in ('reply', 'task')
           and acked_at is null and withdrawn_at is null and cancelled_at is null and superseded_by is null
           and (hold_until is null or hold_until <= ${tsParam(c, 5)})
           and id > cast($2 as bigint)
           and (cast($4 as bigint) is null or id < cast($4 as bigint))
         order by id limit $3`,
        [agent.id, after, limit + 1, minHeldId, nowIso],
      );
      more = picked.rows.length > limit;
      const pageRows = more ? picked.rows.slice(0, limit) : picked.rows;
      if (!pageRows.length) {
        res = { rows: [] };
      } else {
        const pickedIds = pageRows.map((r) => r.id);
        const ph = pickedIds.map((_, i) => `cast($${i + 1} as bigint)`).join(', ');
        await c.query(
          `update messages set fetched_at = coalesce(fetched_at, now())
           where id in (${ph})
             and acked_at is null and withdrawn_at is null and cancelled_at is null and superseded_by is null`,
          pickedIds,
        );
        res = await c.query(
          `select r.id, r.kind, r.question_id, q.body as question, p.name as project, r.card_key, r.reply_kind, r.body,
                  r.created_at, r.fetched_at
           from messages r left join messages q on q.id = r.question_id join projects p on p.id = r.project_id
           where r.id in (${ph})
           order by r.id`,
          pickedIds,
        );
      }
    } else {
      const picked = await c.query(
        `select id from messages
         where agent_id = $1 and kind in ('reply', 'task')
           and acked_at is null and withdrawn_at is null and cancelled_at is null and superseded_by is null
           and (hold_until is null or hold_until <= ${tsParam(c, 5)})
           and id > cast($2 as bigint)
           and (cast($4 as bigint) is null or id < cast($4 as bigint))
         order by id limit $3
         for update`,
        [agent.id, after, limit + 1, minHeldId, nowIso],
      );
      more = picked.rows.length > limit;
      const pageRows = more ? picked.rows.slice(0, limit) : picked.rows;
      if (!pageRows.length) {
        res = { rows: [] };
      } else {
        const pickedIds = pageRows.map((r) => r.id);
        const ph = pickedIds.map((_, i) => `cast($${i + 1} as bigint)`).join(', ');
        res = await c.query(
          `with marked as (
             update messages m set fetched_at = coalesce(m.fetched_at, now())
             where m.id in (${ph})
               and m.acked_at is null and m.withdrawn_at is null and m.cancelled_at is null and m.superseded_by is null
             returning m.*
           )
           select r.id, r.kind, r.question_id, q.body as question, p.name as project, r.card_key, r.reply_kind, r.body,
                  r.created_at, r.fetched_at
           from marked r left join messages q on q.id = r.question_id join projects p on p.id = r.project_id
           order by r.id`,
          pickedIds,
        );
      }
    }
    return {
      rows: res.rows,
      hasMore: more,
      instanceId: meta.rows[0]?.instance_id ?? null,
      routeVersion: agRes.rows[0].route_version,
      routeBoundBy: agRes.rows[0].route_bound_by,
    };
  });
  const replies = rows
    .filter((r) => allows(agent.permissions?.projects, r.project))
    .map((r) => ({
      reply_id: formatWireId(r.id),
      reply_id_str: formatWireIdStr(r.id),
      message_type: r.kind,
      question_id: r.question_id === null ? null : formatWireId(r.question_id),
      question_id_str: formatWireIdStr(r.question_id),
      project: r.project,
      key: r.card_key,
      kind: r.kind === 'task' ? 'task' : r.reply_kind,
      text: r.body,
      question: r.question ?? null,
      created_at: r.created_at,
      claimed_at: r.fetched_at,
    }));
  // Advance cursor using the unfiltered page tail so permission-filtered messages never stall pagination.
  const nextAfterStr = rows.length ? formatWireIdStr(rows[rows.length - 1].id) : after;
  return {
    board_instance_id: instanceId,
    route_version: routeVersion,
    route_bound_by: routeBoundBy,
    replies,
    has_more: hasMore,
    next_after: formatWireId(nextAfterStr),
    next_after_str: nextAfterStr,
  };
}

async function ackReplies({ pool, agent, adminKey }, input) {
  const receipts = input.receipts;
  if (!Array.isArray(receipts) || !receipts.length || receipts.length > 50) {
    throw new Rejection('invalid-input', 'receipts must hold 1 to 50 entries');
  }
  const normalized = [];
  for (let i = 0; i < receipts.length; i++) {
    const r = receipts[i];
    const idStr = r && typeof r === 'object' ? parsePgBigInt(r.reply_id) : null;
    if (!idStr || !RECEIPTS.includes(r.status)) {
      throw new Rejection('invalid-input', 'Each receipt needs reply_id and status (delivered, checking or failed)');
    }
    for (const k of Object.keys(r)) {
      if (!['reply_id', 'status', 'refusal'].includes(k)) throw new Rejection('invalid-input', `Unknown receipt field: ${k}`);
    }
    if (r.status === 'failed' && (typeof r.refusal !== 'string' || !r.refusal.trim())) {
      throw new Rejection('invalid-input', 'A failed receipt needs a refusal');
    }
    if (r.refusal !== undefined && (typeof r.refusal !== 'string' || r.refusal.length > LIMITS.refusal)) {
      throw new Rejection('invalid-input', `refusal must be a string up to ${LIMITS.refusal} characters`);
    }
    blockCredentials(adminKey, r.refusal);
    const trimmedRefusal = (r.status === 'failed' || r.status === 'checking') && typeof r.refusal === 'string' && r.refusal.trim()
      ? r.refusal.trim()
      : null;
    normalized.push({ idx: i, idStr, wireId: formatWireId(idStr), status: r.status, refusal: trimmedRefusal });
  }
  // Lock message rows in ascending ID order to prevent lock-inversion deadlocks across concurrent batches.
  const ordered = [...normalized].sort((a, b) => (BigInt(a.idStr) < BigInt(b.idStr) ? -1 : BigInt(a.idStr) > BigInt(b.idStr) ? 1 : a.idx - b.idx));
  return tx(pool, async (c) => {
    await lockLiveAgent(c, agent.id, 'ack_replies');
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const out = new Array(normalized.length);
    for (const r of ordered) {
      const updated = await c.query(
        `update messages set acked_at = now(), fetched_at = coalesce(fetched_at, now()), receipt = $3, refusal = $4
         where id = cast($1 as bigint) and agent_id = $2 and kind in ('reply', 'task')
           and acked_at is null and withdrawn_at is null and cancelled_at is null and superseded_by is null
           and (hold_until is null or hold_until <= ${tsParam(c, 5)})
         returning id, receipt`,
        [r.idStr, agent.id, r.status, r.refusal, nowIso],
      );
      if (updated.rows.length) {
        out[r.idx] = { reply_id: r.wireId, status: r.status };
        await audit(c, {
          actor: `agent:${agent.id}`,
          action: 'reply.ack',
          target: `reply:${r.idStr}`,
          detail: { status: r.status, refusal: r.refusal ?? undefined },
        });
        continue;
      }
      const known = await c.query(
        `select receipt, withdrawn_at, cancelled_at, superseded_by, hold_until, acked_at from messages
         where id = cast($1 as bigint) and agent_id = $2 and kind in ('reply', 'task')`,
        [r.idStr, agent.id],
      );
      const row = known.rows[0];
      const isHeld = Boolean(
        row && !row.acked_at && !row.withdrawn_at && !row.cancelled_at && !row.superseded_by &&
        row.hold_until && new Date(row.hold_until).getTime() > nowMs,
      );
      const finalStatus = !row
        ? 'not-found'
        : isHeld
          ? 'held'
          : (row.receipt ?? (row.cancelled_at || row.superseded_by || row.withdrawn_at ? 'withdrawn' : 'not-found'));
      out[r.idx] = { reply_id: r.wireId, status: finalStatus };
    }
    return { receipts: out };
  });
}

// ---- to-dos (the rules are in src/todos.js)

const todoWriter = ({ agent, adminKey }, action) => ({
  agentId: agent.id, adminKey, authorize: (c) => lockLiveAgent(c, agent.id, action),
});

// The source card's title is card content: only an agent that may read cards sees it.
const seenBy = (actions, todo) => (allows(actions, 'read_card') ? todo : { ...todo, card_title: null });

// An agent allowed to write but not to read gets no text back.
function todoResult({ permissions, todo, ...rest }) {
  const { id, project, state, rev } = todo;
  const shown = allows(permissions.actions, 'list_todos') ? seenBy(permissions.actions, todo) : { id, project, state, rev };
  return { ok: true, status: 'adopted', ...rest, todo: shown };
}

async function listTodoItems({ pool, agent }, input) {
  const project = await existingProject(pool, input.project);
  const state = optionalEnum(input, 'state', TODO_STATES) ?? 'open';
  const { todos, next } = await listTodos(pool, project.name, state, input.cursor);
  return { todos: todos.map((todo) => seenBy(agent.permissions?.actions, todo)), next_cursor: next };
}

async function addTodoItem(ctx, input) {
  await existingProject(ctx.pool, input.project);
  return todoResult(await addTodo(ctx.pool, todoWriter(ctx, 'add_todo'), input));
}

async function editTodoItem(ctx, input) {
  await existingProject(ctx.pool, input.project);
  return todoResult(await editTodo(ctx.pool, todoWriter(ctx, 'edit_todo'), input));
}

async function completeTodoItem(ctx, input) {
  await existingProject(ctx.pool, input.project);
  return todoResult(await completeTodo(ctx.pool, todoWriter(ctx, 'complete_todo'), input));
}

async function existingProject(pool, name) {
  if (typeof name !== 'string' || !PROJECT.test(name)) throw new Rejection('invalid-input', 'project must be a project name');
  const { rows } = await pool.query('select id, name from projects where name = $1', [name]);
  if (!rows.length) throw new Rejection('not-found', `No project ${name}`);
  return rows[0];
}

function blockCredentials(adminKey, ...texts) {
  if (texts.some((t) => containsBoardSecret(t, adminKey))) {
    throw new Rejection('credential_blocked', 'The text contains a board token or secret; remove it and retry');
  }
}

function requireString(input, field, { max = 200, pattern } = {}) {
  const v = input[field];
  if (typeof v !== 'string' || !v.trim()) throw new Rejection('invalid-input', `${field} is required`);
  if (v.length > max) throw new Rejection('invalid-input', `${field} is longer than ${max} characters`);
  if (pattern && !pattern.test(v)) throw new Rejection('invalid-input', `${field} has characters that are not allowed`);
  return v;
}

function optionalString(input, field, max, allowEmpty = false) {
  const v = input[field];
  if (v === undefined) return undefined;
  if (typeof v !== 'string' || (!allowEmpty && !v.trim())) throw new Rejection('invalid-input', `${field} must be a non-empty string`);
  if (v.length > max) throw new Rejection('invalid-input', `${field} is longer than ${max} characters`);
  return v;
}

function optionalEnum(input, field, values) {
  const v = input[field];
  if (v === undefined) return undefined;
  if (!values.includes(v)) throw new Rejection('invalid-input', `${field} must be one of ${values.join(', ')}`);
  return v;
}

function optionalInt(input, field, min, max) {
  const v = input[field];
  if (v === undefined) return undefined;
  if (!Number.isInteger(v) || v < min || v > max) throw new Rejection('invalid-input', `${field} must be an integer from ${min} to ${max}`);
  return v;
}
