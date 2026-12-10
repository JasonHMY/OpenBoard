import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ACTIONS, Rejection, Revoked, hasAction, runAction } from './actions.js';
import {
  AgentError, agentForToken, checkPermissions, createAgent, getAgent, leaveAgent, listAgents, releaseAgent, revokeAgent,
  setManifest, touchAgent,
} from './agents.js';
import { loadConfig } from './config.js';
import { audit, createPool, migrate, tx } from './db.js';
import { HttpError, SECURITY_HEADERS, bearer, clientIp, readJson, send } from './http.js';
import { handleMcpMessage, parseError } from './mcp.js';
import {
  consumeInvite, consumeLoginLink, createInvite, endAllSessions, endSession, mintLoginLink, sessionValid,
} from './owner-tokens.js';
import { RateLimiter } from './ratelimit.js';
import { redact, sameSecret } from './secrets.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
export const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const CREDENTIAL = /wb[alsi]_[A-Za-z0-9_-]{43}/;
const BAD_TOKEN = { error: 'bad_token' };
const BAD_TOKEN_HEADERS = { 'www-authenticate': 'Bearer error="invalid_token"' };
const PAGE_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
  "frame-ancestors 'none'; base-uri 'none'; form-action 'self'";

const STATIC = {
  '/': ['index.html', 'text/html; charset=utf-8'],
  '/login': ['index.html', 'text/html; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/i18n.js': ['i18n.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
};

export async function createApp(config, { pool, log = (line) => process.stderr.write(`${line}\n`) } = {}) {
  pool ??= createPool(config.databaseUrl);
  await migrate(pool);
  const baseKey = crypto.createHmac('sha256', config.adminKey).update('workboard-core write_base v1').digest();
  const files = Object.fromEntries(Object.entries(STATIC).map(([route, [file, type]]) => [
    route, { body: fs.readFileSync(path.join(ROOT, 'public', file)), type },
  ]));
  const limits = {
    agent: new RateLimiter({ limit: config.agentRatePerMinute }),
    badAuth: new RateLimiter({ limit: 30 }),
    login: new RateLimiter({ limit: 10 }),
    owner: new RateLimiter({ limit: 600 }),
  };
  const pagePort = new URL(config.publicUrl).port || (config.https ? '443' : '80');
  const pageHosts = new Set([new URL(config.publicUrl).host, `127.0.0.1:${pagePort}`, `localhost:${pagePort}`, `[::1]:${pagePort}`]);
  const pageOrigins = new Set([...pageHosts].map((h) => `${config.https ? 'https' : 'http'}://${h}`).concat(config.publicOrigin));

  async function route(req, res) {
    const url = new URL(req.url, 'http://board.invalid');
    const p = url.pathname;
    if (req.method === 'GET' && p === '/healthz') {
      await pool.query('select 1');
      return send(res, 200, { ok: true, version: VERSION });
    }
    if (req.method === 'GET' && files[p]) {
      const f = files[p];
      res.writeHead(200, { ...SECURITY_HEADERS, 'content-type': f.type, 'content-security-policy': PAGE_CSP });
      return res.end(f.body);
    }
    if (p === '/mcp') return mcp(req, res);
    if (p.startsWith('/api/v1/')) return agentApi(req, res, p.slice('/api/v1/'.length));
    if (p.startsWith('/owner/')) return ownerApi(req, res, p.slice('/owner/'.length), url);
    if (p.startsWith('/admin/')) return adminApi(req, res, p.slice('/admin/'.length), url);
    return send(res, 404, { error: 'not_found' });
  }

  // Contract section 3: unknown, malformed and revoked tokens all get the same 401. A malformed token never reaches
  // the database; a well-formed one costs one indexed lookup. Only failures count against the address, so behind
  // Docker (where every client shares one address) a flood of bad tokens cannot lock out agents with good ones.
  async function authAgent(req) {
    const ip = clientIp(req);
    const agent = await agentForToken(pool, bearer(req));
    if (!agent) {
      const wait = limits.badAuth.take(ip);
      if (wait) throw new HttpError(429, { error: 'rate_limited' }, { 'retry-after': String(wait) });
      throw new HttpError(401, BAD_TOKEN, BAD_TOKEN_HEADERS);
    }
    const wait = limits.agent.take(`agent:${agent.id}`);
    if (wait) throw new HttpError(429, { error: 'rate_limited' }, { 'retry-after': String(wait) });
    return agent;
  }

  async function mcp(req, res) {
    if (req.method !== 'POST') return send(res, 405, { error: 'method_not_allowed' }, { allow: 'POST' });
    const origin = req.headers.origin;
    if (origin && !pageOrigins.has(origin)) return send(res, 403, { error: 'origin_not_allowed' });
    const agent = await authAgent(req);
    let body;
    try {
      body = await readJson(req);
    } catch (e) {
      if (e instanceof HttpError && e.body?.error === 'bad_json') return send(res, 400, parseError());
      throw e;
    }
    const ctx = { pool, agent, baseKey, onSuccess: () => touchAgent(pool, agent.id) };
    const one = (m) => handleMcpMessage(ctx, m, VERSION);
    if (Array.isArray(body)) {
      // A batch costs one rate-limit slot per message and runs one message at a time.
      if (!body.length || body.length > 20) return send(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'A batch holds 1 to 20 messages' } });
      for (let i = 1; i < body.length; i += 1) {
        const wait = limits.agent.take(`agent:${agent.id}`);
        if (wait) return send(res, 429, { error: 'rate_limited' }, { 'retry-after': String(wait) });
      }
      const out = [];
      for (const m of body) {
        const answer = await one(m);
        if (answer) out.push(answer);
      }
      return out.length ? send(res, 200, out) : send(res, 202);
    }
    const out = await one(body);
    return out ? send(res, 200, out) : send(res, 202);
  }

  async function agentApi(req, res, rest) {
    if (rest === 'join' && req.method === 'POST') return join(req, res);
    if (rest === 'me' && req.method === 'GET') {
      const agent = await authAgent(req);
      const row = await getAgent(pool, agent.id);
      return send(res, 200, {
        agent: { id: row.id, label: row.label, kind: row.kind, channel: row.channel, permissions: row.permissions },
        manifest: row.manifest,
      });
    }
    if (rest === 'me/manifest' && req.method === 'PUT') {
      const agent = await authAgent(req);
      const body = await readJson(req);
      await setManifest(pool, agent.id, body.manifest, `agent:${agent.id}`);
      return send(res, 200, { ok: true });
    }
    if (rest === 'me/leave' && req.method === 'POST') {
      const agent = await authAgent(req);
      return send(res, 200, { ok: true, ...(await leaveAgent(pool, agent.id)) });
    }
    if (!hasAction(rest)) return send(res, 404, { error: 'not_found' });
    if (req.method !== 'POST') return send(res, 405, { error: 'method_not_allowed' }, { allow: 'POST' });
    const agent = await authAgent(req);
    const input = await readJson(req);
    try {
      const out = await runAction({ pool, agent, baseKey }, rest, input);
      await touchAgent(pool, agent.id);
      return send(res, 200, out);
    } catch (e) {
      if (e instanceof Rejection) return send(res, e.status, e.toJSON());
      throw e;
    }
  }

  async function join(req, res) {
    const wait = limits.login.take(`join:${clientIp(req)}`);
    if (wait) return send(res, 429, { error: 'rate_limited' }, { 'retry-after': String(wait) });
    const body = await readJson(req);
    const result = await tx(pool, async (c) => {
      const invite = await consumeInvite(c, body.code);
      if (!invite) return null;
      return createAgent(c, {
        id: body.id, kind: body.kind, channel: body.channel, route: body.route ?? null, label: body.label,
        permissions: invite.permissions,
      }, { actor: `agent:${body.id}`, createdBy: 'invite' });
    });
    if (!result) return send(res, 403, { error: 'invite_invalid', message: 'The invitation is unknown, used or expired' });
    return send(res, 201, { agent: publicAgent(result.agent), token: result.token });
  }

  async function ownerApi(req, res, rest, url) {
    if (!pageHosts.has(String(req.headers.host || ''))) return send(res, 403, { error: 'host_not_allowed' });
    if (req.method !== 'GET' && req.headers.origin && !pageOrigins.has(req.headers.origin)) {
      return send(res, 403, { error: 'origin_not_allowed' });
    }
    if (rest === 'login' && req.method === 'POST') {
      const wait = limits.login.take(`login:${clientIp(req)}`);
      if (wait) return send(res, 429, { error: 'rate_limited' }, { 'retry-after': String(wait) });
      const body = await readJson(req);
      const out = await consumeLoginLink(pool, config, body.token);
      if (out.error) return send(res, 403, { error: out.error });
      // The page keeps the session in its own origin's storage and sends it as a header. A cookie would be sent to
      // every port on this host name; origin storage is not.
      return send(res, 200, { ok: true, session: out.session, expires_in: out.maxAge });
    }
    const wait = limits.owner.take(`owner:${clientIp(req)}`);
    if (wait) return send(res, 429, { error: 'rate_limited' }, { 'retry-after': String(wait) });
    const session = bearer(req);
    if (rest === 'logout' && req.method === 'POST') {
      await readJson(req);
      await endSession(pool, session);
      return send(res, 200, { ok: true });
    }
    if (!(await sessionValid(pool, session))) return send(res, 401, { error: 'login_required' });
    if (rest === 'state' && req.method === 'GET') return send(res, 200, await ownerState());
    if (rest === 'audit' && req.method === 'GET') return send(res, 200, await auditPage(url));
    if (rest === 'reply' && req.method === 'POST') return send(res, 200, await ownerReply(await readJson(req)));
    return send(res, 404, { error: 'not_found' });
  }

  async function ownerState() {
    const [projects, cards, questions, answered, agents] = await Promise.all([
      pool.query('select name, created_at from projects order by name'),
      pool.query(`select p.name as project, c.key, c.title, c.state, c.body, c.holder, c.version, c.updated_at, c.updated_by
                  from cards c join projects p on p.id = c.project_id order by c.updated_at desc limit 1000`),
      pool.query(`select q.id, q.agent_id, a.label as agent_label, p.name as project, q.card_key as key, q.body, q.options, q.created_at
                  from messages q join agents a on a.id = q.agent_id join projects p on p.id = q.project_id
                  where q.kind = 'question' and q.answered_at is null and q.withdrawn_at is null order by q.id`),
      pool.query(`select q.id, q.agent_id, a.label as agent_label, a.revoked_at as agent_revoked_at, p.name as project,
                         q.card_key as key, q.body, q.created_at, q.answered_at, q.withdrawn_at,
                         r.id as reply_id, r.body as reply, r.reply_kind, r.fetched_at, r.acked_at, r.receipt, r.refusal,
                         r.withdrawn_at as reply_withdrawn_at
                  from messages q join agents a on a.id = q.agent_id join projects p on p.id = q.project_id
                  left join messages r on r.question_id = q.id
                  where q.kind = 'question' and (q.answered_at is not null or q.withdrawn_at is not null)
                  order by coalesce(q.answered_at, q.withdrawn_at) desc limit 50`),
      listAgents(pool),
    ]);
    return {
      version: VERSION,
      tz: config.tz,
      projects: projects.rows,
      cards: cards.rows,
      questions: questions.rows.map((q) => ({ ...q, id: Number(q.id) })),
      answered: answered.rows.map((q) => ({ ...q, id: Number(q.id), reply_id: q.reply_id === null ? null : Number(q.reply_id) })),
      agents,
    };
  }

  async function ownerReply(body) {
    const questionId = Number(body.question_id);
    if (!Number.isInteger(questionId) || questionId < 1) throw new HttpError(400, { error: 'invalid_input', message: 'question_id is required' });
    return tx(pool, async (c) => {
      const { rows } = await c.query(
        `select q.*, a.revoked_at from messages q join agents a on a.id = q.agent_id
         where q.id = $1 and q.kind = 'question' for update of q`,
        [questionId],
      );
      const q = rows[0];
      if (!q) throw new HttpError(404, { error: 'not_found' });
      if (q.answered_at) throw new HttpError(409, { error: 'already_answered' });
      if (q.withdrawn_at || q.revoked_at) throw new HttpError(409, { error: 'withdrawn', message: 'The agent was removed; nobody would read this reply' });
      let text;
      let kind;
      if (body.option !== undefined) {
        if (!Array.isArray(q.options) || !q.options.includes(body.option)) throw new HttpError(400, { error: 'invalid_input', message: 'Not one of the offered options' });
        text = body.option;
        kind = 'option';
      } else {
        text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text || text.length > 4000) throw new HttpError(400, { error: 'invalid_input', message: 'Write a reply of up to 4000 characters' });
        if (CREDENTIAL.test(text)) throw new HttpError(422, { error: 'credential_blocked', message: 'The reply contains a board secret' });
        kind = 'reply';
      }
      const inserted = await c.query(
        `insert into messages (kind, agent_id, project_id, card_key, question_id, body, reply_kind)
         values ('reply', $1, $2, $3, $4, $5, $6) returning id`,
        [q.agent_id, q.project_id, q.card_key, q.id, text, kind],
      );
      await c.query('update messages set answered_at = now() where id = $1', [q.id]);
      const project = await c.query('select name from projects where id = $1', [q.project_id]);
      const replyId = Number(inserted.rows[0].id);
      await audit(c, {
        actor: 'owner',
        action: 'reply.send',
        project: project.rows[0].name,
        target: `reply:${replyId}`,
        detail: { question_id: Number(q.id), agent: q.agent_id, kind, text },
      });
      return { ok: true, reply_id: replyId };
    });
  }

  async function auditPage(url) {
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 100, 1), 500);
    const before = Number(url.searchParams.get('before')) || null;
    const { rows } = await pool.query(
      'select id, at, actor, action, project, target, detail from audit where ($1::bigint is null or id < $1) order by id desc limit $2',
      [before, limit],
    );
    return { entries: rows.map((r) => ({ ...r, id: Number(r.id) })) };
  }

  async function adminApi(req, res, rest, url) {
    if (!sameSecret(bearer(req) ?? '', config.adminKey)) {
      const wait = limits.badAuth.take(clientIp(req));
      if (wait) return send(res, 429, { error: 'rate_limited' }, { 'retry-after': String(wait) });
      return send(res, 401, { error: 'bad_admin_key' }, { 'www-authenticate': 'Bearer' });
    }
    const m = /^agents\/([^/]+)(?:\/(manifest|revoke|release))?$/.exec(rest);
    const key = `${req.method} ${m ? `agents/:id${m[2] ? `/${m[2]}` : ''}` : rest}`;
    switch (key) {
      case 'GET info':
        return send(res, 200, { version: VERSION, public_url: config.publicUrl, tz: config.tz, actions: ACTIONS.map((a) => a.name) });
      case 'GET projects':
        return send(res, 200, { projects: (await pool.query('select name, created_at from projects order by name')).rows });
      case 'POST projects': {
        const { name } = await readJson(req);
        if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(name)) {
          return send(res, 400, { error: 'invalid_name', message: 'Project names use letters, digits, . _ - (up to 63)' });
        }
        const created = await tx(pool, async (c) => {
          const r = await c.query('insert into projects (name) values ($1) on conflict (name) do nothing returning name', [name]);
          if (r.rows.length) await audit(c, { actor: 'admin', action: 'project.add', project: name });
          return r.rows.length > 0;
        });
        return send(res, created ? 201 : 200, { name, created });
      }
      case 'POST login-links':
        await readJson(req);
        return send(res, 201, await mintLoginLink(pool, config));
      case 'POST sessions/revoke':
        await readJson(req);
        return send(res, 200, { revoked: await endAllSessions(pool) });
      case 'GET agents':
        return send(res, 200, { agents: await listAgents(pool) });
      case 'POST agents': {
        const body = await readJson(req);
        const out = await tx(pool, (c) => createAgent(c, body, { actor: 'admin', createdBy: 'admin' }));
        return send(res, 201, { agent: publicAgent(out.agent), token: out.token });
      }
      case 'GET agents/:id': {
        const row = await getAgent(pool, decodeURIComponent(m[1]));
        return row ? send(res, 200, { agent: row }) : send(res, 404, { error: 'no_agent' });
      }
      case 'PUT agents/:id/manifest': {
        const body = await readJson(req);
        await setManifest(pool, decodeURIComponent(m[1]), body.manifest, 'admin');
        return send(res, 200, { ok: true });
      }
      case 'POST agents/:id/revoke':
        await readJson(req);
        return send(res, 200, await revokeAgent(pool, decodeURIComponent(m[1]), 'admin'));
      case 'POST agents/:id/release':
        await readJson(req);
        return send(res, 200, await releaseAgent(pool, decodeURIComponent(m[1]), 'admin'));
      case 'POST invites': {
        const body = await readJson(req);
        const minutes = body.minutes ?? 60;
        if (!Number.isInteger(minutes) || minutes < 1 || minutes > 7 * 24 * 60) {
          return send(res, 400, { error: 'invalid_minutes', message: 'minutes must be 1 to 10080' });
        }
        const permissions = checkPermissions(body.permissions ?? { v: 1, projects: '*', actions: '*' });
        return send(res, 201, { code: await createInvite(pool, { permissions, minutes }), minutes });
      }
      case 'GET audit':
        return send(res, 200, await auditPage(url));
      case 'GET questions': {
        const state = await ownerState();
        return send(res, 200, { questions: state.questions });
      }
      case 'POST reply':
        return send(res, 200, await ownerReply(await readJson(req)));
      default:
        return send(res, 404, { error: 'not_found' });
    }
  }

  const server = http.createServer((req, res) => {
    const started = Date.now();
    route(req, res).catch((err) => {
      if (res.headersSent) return res.destroy();
      if (err instanceof HttpError) return send(res, err.status, err.body, err.headers);
      if (err instanceof Revoked) return send(res, 401, BAD_TOKEN, BAD_TOKEN_HEADERS);
      if (err instanceof AgentError) return send(res, err.status, { error: err.code, message: err.message });
      if (isDbDown(err)) return send(res, 503, { error: 'unavailable', message: 'The database is not reachable' }, { 'retry-after': '5' });
      log(redact(`error ${req.method} ${new URL(req.url, 'http://x').pathname}: ${err.code ?? ''} ${err.message}`));
      return send(res, 500, { error: 'internal' });
    }).finally(() => {
      if (process.env.BOARD_LOG_REQUESTS === '1') log(redact(`${req.method} ${new URL(req.url, 'http://x').pathname} ${res.statusCode} ${Date.now() - started}ms`));
    });
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;

  return {
    server,
    pool,
    async close() {
      await new Promise((resolve) => server.close(resolve));
      server.closeAllConnections?.();
      await pool.end();
    },
  };
}

function publicAgent(a) {
  return { id: a.id, label: a.label, kind: a.kind, channel: a.channel, permissions: a.permissions };
}

function isDbDown(err) {
  return ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', '57P01', '57P03', '08006', '08001'].includes(err?.code) ||
    /Connection terminated|timeout exceeded when trying to connect/i.test(err?.message ?? '');
}

async function main() {
  const config = loadConfig();
  const app = await createApp(config);
  app.server.listen(config.port, config.host, () => {
    process.stderr.write(`workboard-core ${VERSION} listening on ${config.host}:${config.port}; page ${config.publicUrl}\n`);
  });
  const stop = () => app.close().finally(() => process.exit(0));
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((err) => {
    process.stderr.write(`workboard-core failed to start: ${err.message}\n`);
    process.exit(1);
  });
}
