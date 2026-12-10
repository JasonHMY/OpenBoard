import crypto from 'node:crypto';
import { audit, tx } from './db.js';

// The seven agent actions. HTTP (src/agent-http.js) and MCP (src/mcp.js) both go through runAction().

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

// Every write first takes a shared lock on the agent's row. Revocation takes an exclusive lock on the same row,
// so a write either finishes before the revocation (and the release step then sees it) or fails here.
async function lockLiveAgent(c, id) {
  const { rows } = await c.query('select 1 from agents where id = $1 and revoked_at is null for share', [id]);
  if (!rows.length) throw new Revoked('agent revoked');
}

const HTTP_STATUS = Object.freeze({
  'invalid-input': 400,
  permission_denied: 403,
  'not-found': 404,
  'stale-base': 409,
  credential_blocked: 422,
});

export const CARD_STATES = Object.freeze(['todo', 'doing', 'waiting', 'done']);
export const RECEIPTS = Object.freeze(['delivered', 'checking', 'failed']);
const PROJECT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
const KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;
// Board secrets must never be stored in cards or messages.
const CREDENTIAL = /wb[alsi]_[A-Za-z0-9_-]{43}/;
const LIMITS = Object.freeze({ title: 200, body: 20000, question: 4000, option: 200, options: 3, refusal: 500 });

const projectArg = { type: 'string', description: 'Project name.' };
const keyArg = { type: 'string', description: 'Card key, unique within the project (letters, digits, . _ -; up to 80).' };
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });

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
    inputSchema: object({ project: projectArg, state: { type: 'string', enum: CARD_STATES } }),
    run: listCards,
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
    description: 'Fetch owner replies you have not acknowledged, oldest first. Fetching records claimed_at only; a reply comes back until ack_replies.',
    inputSchema: object({
      after: { type: 'integer', minimum: 0, description: 'Only replies with reply_id above this.' },
      limit: { type: 'integer', minimum: 1, maximum: 20 },
    }),
    run: fetchReplies,
  },
  {
    name: 'ack_replies',
    title: 'Acknowledge replies',
    description: 'Report what happened to fetched replies: delivered (handled), checking (a person must look) or failed (with refusal).',
    inputSchema: object({
      receipts: {
        type: 'array',
        minItems: 1,
        maxItems: 50,
        items: object({
          reply_id: { type: 'integer', minimum: 1 },
          status: { type: 'string', enum: RECEIPTS },
          refusal: { type: 'string', maxLength: LIMITS.refusal },
        }, ['reply_id', 'status']),
      },
    }, ['receipts']),
    run: ackReplies,
  },
]);

const BY_NAME = new Map(ACTIONS.map((a) => [a.name, a]));
export const hasAction = (name) => BY_NAME.has(name);

// The one entry point. Checks run in the contract order: action, then project, then input.
export async function runAction(ctx, name, input) {
  const action = BY_NAME.get(name);
  if (!action) throw new Rejection('not-found', `Unknown action: ${name}`);
  if (!allows(ctx.agent.permissions?.actions, name)) {
    throw new Rejection('permission_denied', `This agent may not use ${name}`);
  }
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
  return action.run(ctx, input);
}

export function allows(rule, value) {
  if (rule === '*') return true;
  return Array.isArray(rule) && rule.includes(value);
}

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
  if (body && row.body !== undefined) card.body = row.body;
  return card;
}

async function listProjects({ pool, agent }) {
  const { rows } = await pool.query('select name, created_at, now() as snapshot_at from projects order by name');
  return {
    projects: rows.filter((p) => allows(agent.permissions?.projects, p.name)).map(({ name, created_at }) => ({ name, created_at })),
    snapshot_at: rows[0]?.snapshot_at ?? new Date(),
  };
}

async function listCards({ pool, agent, baseKey }, input) {
  const state = optionalEnum(input, 'state', CARD_STATES);
  let projects;
  if (input.project !== undefined) {
    projects = [await existingProject(pool, input.project)];
  } else {
    const { rows } = await pool.query('select id, name from projects order by name');
    projects = rows.filter((p) => allows(agent.permissions?.projects, p.name));
  }
  if (!projects.length) return { cards: [] };
  const names = new Map(projects.map((p) => [String(p.id), p.name]));
  const { rows } = await pool.query(
    `select project_id, key, title, state, holder, version, created_at, updated_at, updated_by from cards
     where project_id = any($1::bigint[]) and ($2::text is null or state = $2)
     order by updated_at desc, id desc limit 500`,
    [projects.map((p) => p.id), state ?? null],
  );
  return { cards: rows.map((r) => cardOut(baseKey, names.get(String(r.project_id)), r)) };
}

async function readCard({ pool, baseKey }, input) {
  const project = await existingProject(pool, input.project);
  const key = requireString(input, 'key', { pattern: KEY, max: 80 });
  const { rows } = await pool.query(
    `select key, title, state, body, holder, version, created_at, updated_at, updated_by
     from cards where project_id = $1 and key = $2`,
    [project.id, key],
  );
  return { card: rows.length ? cardOut(baseKey, project.name, rows[0]) : null };
}

async function writeCard({ pool, agent, baseKey }, input) {
  const project = await existingProject(pool, input.project);
  const key = requireString(input, 'key', { pattern: KEY, max: 80 });
  if (!Object.hasOwn(input, 'base')) {
    throw new Rejection('invalid-input', 'base is required: the write_base you read, or null to create');
  }
  if (input.base !== null && typeof input.base !== 'string') throw new Rejection('invalid-input', 'base must be a string or null');
  const title = optionalString(input, 'title', LIMITS.title);
  const state = optionalEnum(input, 'state', CARD_STATES);
  const body = optionalString(input, 'body', LIMITS.body, true);
  blockCredentials(title, body);
  const actor = `agent:${agent.id}`;
  // An agent allowed to write but not to read gets cards back without their bodies.
  const shown = { body: allows(agent.permissions?.actions, 'read_card') };
  const COLS = 'key, title, state, body, holder, version, created_at, updated_at, updated_by';
  return tx(pool, async (c) => {
    await lockLiveAgent(c, agent.id);
    const current = await c.query(`select ${COLS} from cards where project_id = $1 and key = $2 for update`, [project.id, key]);
    const now = current.rows[0];
    let rows;
    if (input.base === null) {
      if (now) throw stale(baseKey, project.name, now, 'The card already exists', shown);
      if (!title) throw new Rejection('invalid-input', 'A new card needs a title');
      ({ rows } = await c.query(
        `insert into cards (project_id, key, title, state, body, holder, version, updated_by)
         values ($1, $2, $3, $4, $5, $6, 1, $7)
         on conflict (project_id, key) do nothing
         returning ${COLS}`,
        [project.id, key, title, state ?? 'todo', body ?? '', agent.id, actor],
      ));
      if (!rows.length) {
        // Another writer created it between our read and our insert.
        const raced = await c.query(`select ${COLS} from cards where project_id = $1 and key = $2`, [project.id, key]);
        throw stale(baseKey, project.name, raced.rows[0], 'The card already exists', shown);
      }
    } else {
      const version = baseVersion(baseKey, project.name, key, input.base);
      if (version === null) throw new Rejection('invalid-input', 'base is not a write_base from this board; read the card again');
      if (!now) throw new Rejection('not-found', `No card ${key} in ${project.name}; write with base null to create it`);
      if (now.version !== version) throw stale(baseKey, project.name, now, `The card is at version ${now.version}, not ${version}`, shown);
      ({ rows } = await c.query(
        `update cards set title = coalesce($3, title), state = coalesce($4, state), body = coalesce($5, body),
           holder = $6, version = version + 1, updated_at = now(), updated_by = $7
         where project_id = $1 and key = $2
         returning key, title, state, body, holder, version, created_at, updated_at, updated_by`,
        [project.id, key, title ?? null, state ?? null, body ?? null, agent.id, actor],
      ));
    }
    const card = cardOut(baseKey, project.name, rows[0]);
    await audit(c, {
      actor,
      action: 'card.write',
      project: project.name,
      target: key,
      detail: { version: card.version, state: card.state, title: card.title, body: card.body },
    });
    return { ok: true, status: 'adopted', card: cardOut(baseKey, project.name, rows[0], shown) };
  });
}

function stale(baseKey, project, row, reason, shown) {
  return new Rejection('stale-base', `${reason}; read it again, merge and retry`, { retryable: true, card: cardOut(baseKey, project, row, shown) });
}

async function askOwner({ pool, agent }, input) {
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
  blockCredentials(question, ...(options ?? []));
  return tx(pool, async (c) => {
    await lockLiveAgent(c, agent.id);
    if (key) {
      const found = await c.query('select 1 from cards where project_id = $1 and key = $2', [project.id, key]);
      if (!found.rows.length) throw new Rejection('not-found', `No card ${key} in ${project.name}`);
    }
    const { rows } = await c.query(
      `insert into messages (kind, agent_id, project_id, card_key, body, options)
       values ('question', $1, $2, $3, $4, $5) returning id, created_at`,
      [agent.id, project.id, key, question, options === null ? null : JSON.stringify(options)],
    );
    const id = Number(rows[0].id);
    await audit(c, {
      actor: `agent:${agent.id}`,
      action: 'question.ask',
      project: project.name,
      target: key ? `${key} question:${id}` : `question:${id}`,
      detail: { question, options },
    });
    return { ok: true, status: 'adopted', question: { id, project: project.name, key, created_at: rows[0].created_at } };
  });
}

async function fetchReplies({ pool, agent }, input) {
  const after = optionalInt(input, 'after', 0, Number.MAX_SAFE_INTEGER) ?? 0;
  const limit = optionalInt(input, 'limit', 1, 20) ?? 20;
  const { rows } = await tx(pool, async (c) => {
    await lockLiveAgent(c, agent.id);
    return c.query(
      `with picked as (
         select id from messages
         where agent_id = $1 and kind = 'reply' and acked_at is null and withdrawn_at is null and id > $2
         order by id limit $3
       ), marked as (
         update messages m set fetched_at = coalesce(m.fetched_at, now())
         from picked where m.id = picked.id
         returning m.*
       )
       select r.id, r.question_id, q.body as question, p.name as project, r.card_key, r.reply_kind, r.body,
              r.created_at, r.fetched_at
       from marked r join messages q on q.id = r.question_id join projects p on p.id = r.project_id
       order by r.id`,
      [agent.id, after, limit],
    );
  });
  const replies = rows
    .filter((r) => allows(agent.permissions?.projects, r.project))
    .map((r) => ({
      reply_id: Number(r.id),
      question_id: Number(r.question_id),
      project: r.project,
      key: r.card_key,
      kind: r.reply_kind,
      text: r.body,
      question: r.question,
      created_at: r.created_at,
      claimed_at: r.fetched_at,
    }));
  return { replies, next_after: replies.length ? replies[replies.length - 1].reply_id : after };
}

async function ackReplies({ pool, agent }, input) {
  const receipts = input.receipts;
  if (!Array.isArray(receipts) || !receipts.length || receipts.length > 50) {
    throw new Rejection('invalid-input', 'receipts must hold 1 to 50 entries');
  }
  for (const r of receipts) {
    if (!r || typeof r !== 'object' || !Number.isInteger(r.reply_id) || r.reply_id < 1 || !RECEIPTS.includes(r.status)) {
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
    blockCredentials(r.refusal);
  }
  return tx(pool, async (c) => {
    await lockLiveAgent(c, agent.id);
    const out = [];
    for (const r of receipts) {
      const updated = await c.query(
        `update messages set acked_at = now(), fetched_at = coalesce(fetched_at, now()), receipt = $3, refusal = $4
         where id = $1 and agent_id = $2 and kind = 'reply' and acked_at is null and withdrawn_at is null
         returning id, receipt`,
        [r.reply_id, agent.id, r.status, r.status === 'failed' ? r.refusal.trim() : null],
      );
      if (updated.rows.length) {
        out.push({ reply_id: r.reply_id, status: r.status });
        await audit(c, {
          actor: `agent:${agent.id}`,
          action: 'reply.ack',
          target: `reply:${r.reply_id}`,
          detail: { status: r.status, refusal: r.status === 'failed' ? r.refusal.trim() : undefined },
        });
        continue;
      }
      const known = await c.query(
        "select receipt from messages where id = $1 and agent_id = $2 and kind = 'reply'",
        [r.reply_id, agent.id],
      );
      out.push({ reply_id: r.reply_id, status: known.rows[0]?.receipt ?? 'not-found' });
    }
    return { receipts: out };
  });
}

async function existingProject(pool, name) {
  if (typeof name !== 'string' || !PROJECT.test(name)) throw new Rejection('invalid-input', 'project must be a project name');
  const { rows } = await pool.query('select id, name from projects where name = $1', [name]);
  if (!rows.length) throw new Rejection('not-found', `No project ${name}`);
  return rows[0];
}

function blockCredentials(...texts) {
  if (texts.some((t) => typeof t === 'string' && CREDENTIAL.test(t))) {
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
