import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { closeAccess, listAccessChanges, setAccess, undoAccess } from './access-changes.js';
import { effectivePermissions } from './access.js';
import { ACTIONS, Rejection, Revoked, allows, hasAction, runAction } from './actions.js';
import {
  AgentError, agentForToken, checkPermissions, createAgent, getAgent, leaveAgent, listAgents, releaseAgent, revokeAgent,
  revokeAndReleaseAgent, setManifest, touchAgent, updateAgentRoute,
} from './agents.js';
import { loadConfig, parseEnvText } from './config.js';
import { audit, createPool, getBoardInstanceId, isSqlite, migrate, tsParam, tx } from './db.js';
import { HttpError, SECURITY_HEADERS, bearer, clientIp, readJson, send as sendHttp } from './http.js';
import { formatWireId, formatWireIdStr, parsePgBigInt } from './ids.js';
import { acquireLocalServerLock } from './local-lock.js';
import { handleMcpMessage, parseError } from './mcp.js';
import {
  consumeInvite, consumeLoginLink, createInvite, endAllSessions, endSession, mintLoginLink, sessionValid,
} from './owner-tokens.js';
import { iconFile, validProjectIcon } from './project-icons.js';
import { computerHistory, pruneComputers, saveComputer, setComputerRemoved } from './computers.js';
import { readModelSpeed, saveModelSpeed } from './model-speed.js';
import { RateLimiter } from './ratelimit.js';
import { containsBoardSecret, createRedactor, sameSecret } from './secrets.js';
import { ownerSettings, watchSettings } from './settings.js';
import { TodoRefused, listTodos, ownerAddTodo, ownerSetTodo, todoSnapshot } from './todos.js';

// The icons an owner can pick on the page: the "p-*" symbols in public/index.html.
const PROJECT_ICONS = new Set([
  'server', 'globe', 'terminal', 'file-text', 'smartphone', 'cloud',
  'database', 'palette', 'layers', 'package', 'book-open', 'chart-line',
  'shopping-cart', 'camera', 'music', 'heart', 'rocket', 'flask-conical',
  'wrench', 'lightbulb', 'message-circle', 'map', 'graduation-cap', 'pencil',
]);

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

// The page's snapshot carries the newest cards; GET /owner/search looks through the older ones, and the page
// names the ones it has opened (?keep=project/key) so each snapshot carries their current version too.
const STATE_CARDS = 1000;
const KEEP_CARDS = 50;
const STATE_CARD_COLS = `p.name as project, c.key, c.title, c.state, c.body, c.holder, c.version,
  c.ask, c.suggest, c.options, c.steps, c.due_at, c.look, c.seen_at, c.answered_at, c.last_answer, c.preview_url,
  c.updated_at, c.updated_by`;
const STALE_AGENT_MS = 2 * 60 * 60 * 1000;
// Unless settings.json says otherwise (replyReminderSeconds). The host relay asks every 5 seconds: 24 chances.
const REPLY_REMINDER_SECONDS = 120;
// What holding a card with an owner decision takes: move the card on, ask again, fetch and acknowledge.
const HOLDER_ACTIONS = ['write_card', 'ask_owner', 'fetch_replies', 'ack_replies'];
function canHoldCard(permissions, project) {
  const live = effectivePermissions(permissions);
  return allows(live?.projects, project) && HOLDER_ACTIONS.every((action) => allows(live.actions, action));
}
// An unfetched reply has waited since the agent could first fetch it: the end of its undo window, if it had one.
const waitingSince = (reply, createdAt) => reply.hold_until ?? createdAt;
const overdue = (since, seconds, nowMs) => nowMs - new Date(since).getTime() >= seconds * 1000;
// The owner's replies to waiting cards, newest first; `only` narrows the cards.
const cardReplySql = (only = '') => `select q.card_id, q.id as question_id, q.agent_id, a.revoked_at as agent_revoked_at,
  r.id as reply_id, r.receipt, r.refusal, r.withdrawn_at, r.hold_until, r.fetched_at, r.acked_at,
  r.created_at as reply_created_at, q.body as question, r.body as text
  from messages q
  join cards c on c.id = q.card_id
  join messages r on r.question_id = q.id and r.cancelled_at is null and r.superseded_by is null
  join agents a on a.id = q.agent_id
  where c.state = 'waiting'
    and q.kind = 'question' and q.source = 'card_you' and q.card_id is not null
    and q.withdrawn_at is null ${only}
  order by r.id desc`;

// What became of the last answer of the cards `shown` picks, however far it has left the answered list. A reply writes its
// time and words to the question and to the card in one transaction, so both name the question it was given to.
const lastReplySql = (shown) => `select q.card_id, q.answered_at, r.id as reply_id, r.receipt, r.refusal, r.fetched_at,
  r.withdrawn_at as reply_withdrawn_at, q.body as question
  from cards c
  join messages q on q.card_id = c.id and q.answered_at = c.answered_at
  join messages r on r.question_id = q.id and r.body = c.last_answer and r.cancelled_at is null and r.superseded_by is null
  where q.kind = 'question' and q.source = 'card_you' and ${shown}`;

// A first card keeps only the words of its last answer, and closing it clears its question. Its own questions still tell
// both, however far they have left the answered list. One read covers every first card; `only` narrows the cards.
const firstCardSql = (only = '') => `select q.card_id, q.source, q.agent_id, p.name as project, q.card_key as key,
  q.body, q.options, q.answered_at, r.body as reply, r.reply_kind
  from messages q
  join cards c on c.id = q.card_id
  join projects p on p.id = c.project_id
  left join messages r on r.question_id = q.id and r.cancelled_at is null and r.superseded_by is null
  where p.name = 'general' and c.key like 'welcome-%'
    and q.kind = 'question' and q.source = 'card_you' ${only}
  order by q.id`;

const OPEN_QUESTIONS_SQL = `select q.id, q.source, q.card_id, q.agent_id, a.label as agent_label, p.name as project,
  q.card_key as key, q.body, q.suggest, q.options, q.created_at, c.id as linked_id, c.version as card_version,
  cast(last_reply.id as text) as last_undo
  from messages q join agents a on a.id = q.agent_id join projects p on p.id = q.project_id
  left join cards c on c.project_id = q.project_id and c.key = q.card_key
  left join (select question_id, max(id) as id from messages
             where kind = 'reply' and cancelled_at is not null group by question_id) last_reply
    on last_reply.question_id = q.id
  where q.kind = 'question' and q.answered_at is null and q.withdrawn_at is null order by q.id`;

// Adds what a card shows beyond its own row: a holder gone quiet, what became of the owner's reply, a reply nobody
// fetched in time, the delivery of the last answer, and on a first card the question it was made with and the one answered last.
// Each row is STATE_CARD_COLS plus _card_id.
function withCardStatus(rows, agents, replies, lastReplies, firstCards, reminderSeconds) {
  const questions = new Map();
  for (const { card_id: cardId, answered_at: at, ...q } of firstCards) {
    const seen = questions.get(String(cardId)) ?? { first_asked: q };
    if (q.reply !== null && !(new Date(at) < seen.at)) Object.assign(seen, { last_answered: q, at: new Date(at) });
    questions.set(String(cardId), seen);
  }
  const nowMs = Date.now();
  const agentById = new Map(agents.map((a) => [a.id, a]));
  const latestCardReply = new Map();
  for (const r of replies) {
    const cid = String(r.card_id);
    if (!latestCardReply.has(cid)) latestCardReply.set(cid, r);
  }
  const lastReplyOf = new Map();
  // Two that fit alike do not tell which it was.
  for (const r of lastReplies) lastReplyOf.set(String(r.card_id), lastReplyOf.has(String(r.card_id)) ? null : r);
  return rows.map(({ _card_id: cardId, ...c }) => {
    const ag = c.holder ? agentById.get(c.holder) : null;
    const lastSeenMs = ag?.last_seen_at ? new Date(ag.last_seen_at).getTime() : NaN;
    const latestR = latestCardReply.get(String(cardId));
    // Silence matters while the agent is working, or while the owner's reply to it still waits.
    const replyUnread = c.state === 'waiting' && latestR && latestR.agent_id === c.holder
      && !latestR.fetched_at && !latestR.acked_at && !latestR.withdrawn_at;
    const agentStale = Boolean(
      c.state !== 'done' && ag && (
        ag.revoked_at ||
        ((c.state === 'doing' || replyUnread) && (!Number.isFinite(lastSeenMs) || (nowMs - lastSeenMs) > STALE_AGENT_MS))
      ),
    );
    let replyIssue = null;
    let pendingUndo = null;
    if (c.state === 'waiting' && latestR) {
      const holdMs = latestR.hold_until ? new Date(latestR.hold_until).getTime() : NaN;
      if (!latestR.acked_at && !latestR.withdrawn_at && Number.isFinite(holdMs) && holdMs > nowMs) {
        pendingUndo = {
          reply_id: formatWireId(latestR.reply_id),
          reply_id_str: formatWireIdStr(latestR.reply_id),
          question_id: formatWireId(latestR.question_id),
          question_id_str: formatWireIdStr(latestR.question_id),
          hold_until: latestR.hold_until,
        };
      } else if (latestR.receipt === 'failed' || latestR.receipt === 'checking' || latestR.withdrawn_at) {
        replyIssue = {
          reply_id: formatWireId(latestR.reply_id),
          reply_id_str: formatWireIdStr(latestR.reply_id),
          question_id: formatWireId(latestR.question_id),
          question_id_str: formatWireIdStr(latestR.question_id),
          status: latestR.receipt || 'returned',
          refusal: latestR.refusal ?? null,
          agent_revoked: Boolean(latestR.agent_revoked_at),
        };
      }
    }
    // Nobody fetched the reply in time. Showing this changes nothing; only the owner moves it (ownerReplyReassign).
    let unclaimedReply = null;
    if (c.state === 'waiting' && latestR && latestR.agent_id === c.holder
        && !latestR.fetched_at && !latestR.acked_at && !latestR.receipt && !latestR.withdrawn_at) {
      const since = waitingSince(latestR, latestR.reply_created_at);
      if (overdue(since, reminderSeconds, nowMs)) {
        unclaimedReply = {
          reply_id: formatWireId(latestR.reply_id),
          reply_id_str: formatWireIdStr(latestR.reply_id),
          question_id: formatWireId(latestR.question_id),
          question_id_str: formatWireIdStr(latestR.question_id),
          agent_id: latestR.agent_id,
          waiting_since: since,
          // What the next agent will fetch. The card's own question may have changed since the owner answered.
          question: latestR.question,
          text: latestR.text,
          eligible_agents: agents
            .filter((a) => !a.revoked_at && a.id !== latestR.agent_id && canHoldCard(a.permissions, c.project))
            .map((a) => a.id),
        };
      }
    }
    // Bound to the answer actually shown, even if the parallel reads straddled another one.
    const { card_id: _card, answered_at: at, ...sent } = lastReplyOf.get(String(cardId)) ?? {};
    const lastReply = at && c.answered_at && new Date(at).getTime() === new Date(c.answered_at).getTime()
      ? { ...sent, reply_id: formatWireId(sent.reply_id), reply_id_str: formatWireIdStr(sent.reply_id) } : null;
    const { at: _at, ...first } = questions.get(String(cardId)) ?? {};
    return { ...c, ...first, agent_stale: agentStale, reply_issue: replyIssue, pending_undo: pendingUndo, unclaimed_reply: unclaimedReply, last_reply: lastReply };
  });
}

export const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const BAD_TOKEN = { error: 'bad_token' };
const BAD_TOKEN_HEADERS = { 'www-authenticate': 'Bearer error="invalid_token"' };
const HTML_ROUTES = new Set(['/', '/login', '/demo']);
const CSP_NONCE_PLACEHOLDER = '__CSP_NONCE__';
const CSP_NONCE_META = `<meta name="csp-nonce" content="${CSP_NONCE_PLACEHOLDER}">`;
const DEMO_PREVIEW_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; " +
  "connect-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'; frame-src 'none'";

function buildPageCsp(frameSrc, styleNonce = null) {
  const styleSrc = styleNonce ? `style-src 'self' 'nonce-${styleNonce}'` : "style-src 'self'";
  return `default-src 'self'; script-src 'self'; ${styleSrc}; img-src 'self' data:; connect-src 'self'; ` +
    `frame-ancestors 'none'; base-uri 'none'; form-action 'self'; frame-src ${frameSrc}`;
}

const STATIC = {
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'],
  '/app.js': ['app.js', 'text/javascript; charset=utf-8'],
  '/demo-data.js': ['demo-data.js', 'text/javascript; charset=utf-8'],
  '/demo-preview.html': ['demo-preview.html', 'text/html; charset=utf-8'],
  '/demo-preview.css': ['demo-preview.css', 'text/css; charset=utf-8'],
  '/i18n.js': ['i18n.js', 'text/javascript; charset=utf-8'],
  '/wb-body.js': ['wb-body.js', 'text/javascript; charset=utf-8'],
  '/style.css': ['style.css', 'text/css; charset=utf-8'],
  '/wb-tokens.css': ['wb-tokens.css', 'text/css; charset=utf-8'],
  '/design-system/tokens.css': ['design-system/tokens.css', 'text/css; charset=utf-8'],
  '/design-system/components.css': ['design-system/components.css', 'text/css; charset=utf-8'],
  '/design-system/ds.js': ['design-system/ds.js', 'text/javascript; charset=utf-8'],
  '/icon.svg': ['icon.svg', 'image/svg+xml; charset=utf-8'],
  '/icon-180.png': ['icon-180.png', 'image/png'],
  '/icon-192.png': ['icon-192.png', 'image/png'],
  '/icon-512.png': ['icon-512.png', 'image/png'],
  '/manifest.webmanifest': ['manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
};

const escAttr = (text) => text.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
const MANIFEST_ROUTE = '/manifest.webmanifest';

// The page and its manifest under the owner's own name, icon, colour and language (src/settings.js). Everything here can
// be read before sign-in.
function brandAssets({ look, icon }, { indexHtmlTemplate, files }) {
  if (!look) return { html: indexHtmlTemplate, manifest: files[MANIFEST_ROUTE] };
  const name = look.words?.en.title;
  const doc = JSON.parse(files[MANIFEST_ROUTE].body.toString());
  if (name) doc.name = doc.short_name = name;
  if (icon) {
    const png = icon.type === 'image/png' && icon.body.length > 24;
    const sizes = png ? `${icon.body.readUInt32BE(16)}x${icon.body.readUInt32BE(20)}` : 'any';
    doc.icons = [{ src: look.icon, sizes, type: icon.type, purpose: 'any' }];
  }
  const body = JSON.stringify(doc, null, 2);
  const hash = crypto.createHash('sha256').update(body).digest('hex').slice(0, 12);
  // Each value goes in through a function: a "$" in a name is only a "$".
  const put = (html, from, to) => {
    if (!html.includes(from)) throw new Error(`public/index.html is missing ${from}`);
    return html.replaceAll(from, () => to);
  };
  let html = put(indexHtmlTemplate, '</head>', `  <meta name="ob-look" content="${escAttr(JSON.stringify(look))}">\n</head>`);
  html = put(html, `${MANIFEST_ROUTE}?v=${files[MANIFEST_ROUTE].hash}`, `${MANIFEST_ROUTE}?v=${hash}`);
  if (look.language) html = put(html, '<html lang="en">', `<html lang="${look.language}">`);
  if (name) {
    html = put(html, '<title>OpenBoard</title>', `<title>${escAttr(name)}</title>`);
    html = put(html, 'name="apple-mobile-web-app-title" content="OpenBoard"', `name="apple-mobile-web-app-title" content="${escAttr(name)}"`);
  }
  if (icon) {
    html = put(html, `href="/icon.svg?v=${files['/icon.svg'].hash}" type="image/svg+xml"`, `href="${look.icon}" type="${icon.type}"`);
    html = put(html, 'src="/icon.svg"', `src="${look.icon}"`);
    // A phone's home screen takes no svg.
    if (/png|jpeg/.test(icon.type)) html = put(html, `/icon-180.png?v=${files['/icon-180.png'].hash}`, look.icon);
  }
  return { html, manifest: { type: files[MANIFEST_ROUTE].type, body, hash, etag: `W/"${hash}"` } };
}

function prepareAssets() {
  const read = name => fs.readFileSync(path.join(ROOT, 'public', name));
  const digest = body => crypto.createHash('sha256').update(body).digest('hex').slice(0, 12);
  const files = Object.create(null);
  function add(route, body) {
    const hash = digest(body);
    files[route] = { type: STATIC[route][1], body, hash, etag: `W/"${hash}"` };
  }

  // Hash each parent only after inserting the final URLs of its dependencies.
  for (const [route, [name]] of Object.entries(STATIC)) {
    if (route !== '/app.js') add(route, read(name));
  }
  const versioned = route => files[route] ? `${route}?v=${files[route].hash}` : route;
  const app = read('app.js').toString().replace(/^(import \{[^}]*\} from ')\.(\/[^'\n]+\.js)';$/gm,
    (_, prefix, route) => `${prefix}.${versioned(route)}';`);
  add('/app.js', app);
  const assetVersion = digest(Object.keys(files).sort()
    .filter(route => !files[route].type.startsWith('text/html'))
    .map(route => versioned(route)).join('\n'));
  const indexHtmlTemplate = read('index.html').toString()
    .replace(/(<(?:link|script)\b[^>]*?\b(?:href|src)=")(\/[^"]+)"/g,
      (_, prefix, route) => `${prefix}${versioned(route)}"`)
    .replace('</head>', `  <meta name="ob-app-version" content="${assetVersion}">\n</head>`);
  if (!indexHtmlTemplate.includes(CSP_NONCE_META)) {
    throw new Error('public/index.html is missing required CSP nonce meta placeholder');
  }
  return { files, assetVersion, indexHtmlTemplate };
}

export async function createApp(config, { pool, log = (line) => process.stderr.write(`${line}\n`) } = {}) {
  const localLock = config.localLockPath ? acquireLocalServerLock(config.localLockPath) : null;
  let createdPool = false;
  try {
    if (!pool) {
      pool = createPool(config.databaseUrl, { syncMode: config.sqliteSync });
      createdPool = true;
    }
    await migrate(pool);
  } catch (err) {
    if (createdPool && pool) await pool.end().catch(() => {});
    if (localLock) localLock.release();
    throw err;
  }
  // Keep this HMAC domain salt stable across renames so in-flight write_base tokens stay rollback-compatible.
  const baseKey = crypto.createHmac('sha256', config.adminKey).update('workboard-core write_base v1').digest();
  const { files, assetVersion, indexHtmlTemplate } = prepareAssets();
  const redactLog = createRedactor(config.adminKey);
  const ownSettings = watchSettings(config.customDir, { adminKey: config.adminKey, log: (line) => log(redactLog(line)) });
  let branded = null;
  const brand = () => {
    const own = ownSettings();
    if (branded?.own !== own) branded = { own, ...brandAssets(own, { indexHtmlTemplate, files }) };
    return branded;
  };
  brand(); // say what is wrong with the file at the start, not at the first visit
  const boardTz = () => ownSettings().settings.timezone ?? config.tz;
  const reminderSeconds = () => ownSettings().settings.replyReminderSeconds ?? REPLY_REMINDER_SECONDS;
  const reqIp = (req) => clientIp(req, { trustProxy: config.trustProxy });
  const hstsHeaders = config.https ? Object.freeze({ 'strict-transport-security': 'max-age=31536000' }) : Object.freeze({});
  const send = (res, status, body, headers = {}) => sendHttp(res, status, body, { ...hstsHeaders, ...headers });
  const limits = {
    agent: new RateLimiter({ limit: config.agentRatePerMinute }),
    badAuth: new RateLimiter({ limit: 30 }),
    badAdminAuth: new RateLimiter({ limit: 30 }),
    login: new RateLimiter({ limit: 10 }),
    owner: new RateLimiter({ limit: 600 }),
  };
  const frameSrc = config.previewOrigins?.length ? config.previewOrigins.join(' ') : "'none'";
  const pageCsp = buildPageCsp(frameSrc);
  const parsedPublic = new URL(config.publicUrl);
  const publicHost = parsedPublic.host.toLowerCase();
  const loopbackHosts = ['127.0.0.1', 'localhost', '[::1]'];
  const loopbackPorts = new Set([String(config.port)]);
  const pubHostname = parsedPublic.hostname.toLowerCase();
  if (pubHostname === '127.0.0.1' || pubHostname === 'localhost' || pubHostname === '::1' || pubHostname === '[::1]') {
    loopbackPorts.add(parsedPublic.port || (config.https ? '443' : '80'));
  }
  const pageHosts = new Set([publicHost]);
  const pageOrigins = new Set([parsedPublic.origin.toLowerCase()]);
  for (const p of loopbackPorts) {
    for (const h of loopbackHosts) {
      const hp = `${h}:${p}`;
      pageHosts.add(hp);
      pageOrigins.add(`http://${hp}`);
      if (config.https) pageOrigins.add(`https://${hp}`);
      if (p === '80') {
        pageHosts.add(h);
        pageOrigins.add(`http://${h}`);
      }
      if (p === '443' && config.https) {
        pageHosts.add(h);
        pageOrigins.add(`https://${h}`);
      }
    }
  }

  async function route(req, res) {
    const url = new URL(req.url, 'http://board.invalid');
    const p = url.pathname;
    if (req.method === 'GET' && p === '/healthz') {
      await pool.query('select 1');
      return send(res, 200, { ok: true, version: VERSION });
    }
    if (req.method === 'GET' && (p === '/demo/' || p === '/login/')) {
      res.writeHead(302, {
        ...SECURITY_HEADERS,
        ...hstsHeaders,
        location: `${p.slice(0, -1)}${url.search}`,
        'cache-control': 'no-store',
      });
      return res.end();
    }
    if (req.method === 'GET' && HTML_ROUTES.has(p)) {
      const nonce = crypto.randomBytes(16).toString('base64url');
      const body = (p === '/demo' ? indexHtmlTemplate : brand().html).replace(CSP_NONCE_PLACEHOLDER, nonce);
      const htmlFrameSrc = p === '/demo' ? "'self'" : frameSrc;
      res.writeHead(200, {
        ...SECURITY_HEADERS,
        ...hstsHeaders,
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': buildPageCsp(htmlFrameSrc, nonce),
        'cache-control': 'no-store',
      });
      return res.end(body);
    }
    if (req.method === 'GET' && files[p]) {
      // The demo always links to the original manifest by its content hash.
      const f = p === MANIFEST_ROUTE && url.searchParams.get('v') !== files[p].hash ? brand().manifest : files[p];
      if (p === '/demo-preview.html') {
        res.writeHead(200, {
          ...SECURITY_HEADERS,
          ...hstsHeaders,
          'x-frame-options': 'SAMEORIGIN',
          'content-type': f.type,
          'content-security-policy': DEMO_PREVIEW_CSP,
        });
        return res.end(f.body);
      }
      const immutable = p !== '/sw.js' && url.searchParams.get('v') === f.hash;
      const matches = req.headers['if-none-match']?.split(',').some(value => {
        const tag = value.trim();
        return tag === '*' || tag.replace(/^W\//, '') === `"${f.hash}"`;
      });
      res.writeHead(matches ? 304 : 200, {
        ...SECURITY_HEADERS, ...hstsHeaders,
        'content-type': f.type,
        'content-security-policy': pageCsp,
        'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
        etag: f.etag,
      });
      if (matches) return res.end();
      return res.end(f.body);
    }
    if (req.method === 'GET' && p === '/board-icon') {
      const { icon } = ownSettings();
      if (!icon) return send(res, 404, { error: 'not_found' });
      res.writeHead(200, {
        ...SECURITY_HEADERS, ...hstsHeaders,
        'content-type': icon.type,
        // The owner's picture is only ever drawn. Opened on its own, an svg may run and load nothing.
        'content-security-policy': "default-src 'none'; sandbox",
        'cache-control': url.searchParams.get('v') === icon.hash ? 'public, max-age=31536000, immutable' : 'no-cache',
      });
      return res.end(icon.body);
    }
    if (req.method === 'GET' && p.startsWith('/project-icons/') && p.endsWith('.svg')) {
      const body = iconFile(p.slice('/project-icons/'.length, -'.svg'.length));
      if (!body) return send(res, 404, { error: 'not_found' });
      res.writeHead(200, {
        ...SECURITY_HEADERS, ...hstsHeaders,
        'content-type': 'image/svg+xml; charset=utf-8',
        'content-security-policy': pageCsp,
        'cache-control': 'public, max-age=86400',
      });
      return res.end(body);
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
    const ip = reqIp(req);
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
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin.trim().toLowerCase() : '';
    if (origin && !pageOrigins.has(origin)) return send(res, 403, { error: 'origin_not_allowed' });
    const agent = await authAgent(req);
    let body;
    try {
      body = await readJson(req);
    } catch (e) {
      if (e instanceof HttpError && e.body?.error === 'bad_json') return send(res, 400, parseError());
      throw e;
    }
    const ctx = { pool, agent, baseKey, adminKey: config.adminKey, onSuccess: () => touchAgent(pool, agent.id) };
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
        agent: {
          id: row.id,
          label: row.label,
          kind: row.kind,
          channel: row.channel,
          route_version: row.route_version,
          route_bound_by: row.route_bound_by,
          permissions: row.permissions,
          access: row.access,
        },
        manifest: row.manifest,
      });
    }
    if (rest === 'me/manifest' && req.method === 'PUT') {
      const agent = await authAgent(req);
      const body = await readJson(req);
      await setManifest(pool, agent.id, body.manifest, `agent:${agent.id}`, { adminKey: config.adminKey });
      return send(res, 200, { ok: true });
    }
    // Scheduled reports do not count as agent activity.
    if (rest === 'me/computer' && req.method === 'PUT') {
      const agent = await authAgent(req);
      return send(res, 200, await saveComputer(pool, agent.id, await readJson(req, 1024), config.adminKey));
    }
    if (rest === 'me/model_speed' && req.method === 'PUT') {
      const agent = await authAgent(req);
      return send(res, 200, await saveModelSpeed(pool, agent.id, await readJson(req)));
    }
    if (rest === 'me/leave' && req.method === 'POST') {
      const agent = await authAgent(req);
      return send(res, 200, { ok: true, ...(await leaveAgent(pool, agent.id)) });
    }
    if (rest === 'delivery_permit') {
      if (req.method !== 'POST') return send(res, 405, { error: 'method_not_allowed' }, { allow: 'POST' });
      const agent = await authAgent(req);
      const body = await readJson(req);
      const out = await deliveryPermit(agent, body);
      await touchAgent(pool, agent.id);
      return send(res, 200, out);
    }
    if (!hasAction(rest)) return send(res, 404, { error: 'not_found' });
    if (req.method !== 'POST') return send(res, 405, { error: 'method_not_allowed' }, { allow: 'POST' });
    const agent = await authAgent(req);
    const input = await readJson(req);
    try {
      const out = await runAction({ pool, agent, baseKey, adminKey: config.adminKey }, rest, input);
      await touchAgent(pool, agent.id);
      return send(res, 200, out);
    } catch (e) {
      if (e instanceof Rejection) return send(res, e.status, e.toJSON());
      throw e;
    }
  }

  async function deliveryPermit(agent, body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HttpError(400, { error: 'invalid_input', message: 'request body must be a JSON object' });
    }
    for (const k of Object.keys(body)) {
      if (k !== 'reply_id' && k !== 'expected_route_version') {
        throw new HttpError(400, { error: 'invalid_input', message: `unknown field: ${k}` });
      }
    }
    const replyId = parsePgBigInt(body.reply_id);
    if (!replyId) throw new HttpError(400, { error: 'invalid_input', message: 'reply_id must be a positive integer id' });
    const expectedVersion = body.expected_route_version;
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1) {
      throw new HttpError(400, { error: 'invalid_input', message: 'expected_route_version must be a positive integer' });
    }
    return tx(pool, async (c) => {
      // Lock agent first, then message (global lock order: agents -> cards -> messages).
      const agRes = await c.query(
        'select id, channel, route, route_version, route_bound_by, permissions, revoked_at from agents where id = $1 for share',
        [agent.id],
      );
      const ag = agRes.rows[0];
      if (!ag || ag.revoked_at) throw new Revoked('agent revoked');
      const actions = effectivePermissions(ag.permissions)?.actions;
      if (!allows(actions, 'fetch_replies') || !allows(actions, 'ack_replies')) {
        throw new HttpError(403, { error: 'permission_denied', message: 'Agent lacks fetch_replies/ack_replies permission' });
      }
      if (!ag.channel.startsWith('push-') || ag.route === null) {
        throw new HttpError(409, { error: 'not_push_channel', message: 'Agent channel is not configured for push delivery' });
      }
      if (ag.route_bound_by !== 'admin') {
        throw new HttpError(403, { error: 'route_not_admin_bound', message: 'Push route must be bound by an administrator before delivery' });
      }
      if (ag.route_version !== expectedVersion) {
        throw new HttpError(409, {
          error: 'route_changed',
          message: 'Agent route changed since this message was fetched',
          expected_route_version: expectedVersion,
          current_route_version: ag.route_version,
        });
      }
      const msgRes = await c.query(
        `select m.id, m.agent_id, m.kind, m.acked_at, m.withdrawn_at, m.cancelled_at, m.superseded_by, m.hold_until, p.name as project
         from messages m join projects p on p.id = m.project_id
         where m.id = cast($1 as bigint) for share of m`,
        [replyId],
      );
      const msg = msgRes.rows[0];
      if (!msg || msg.agent_id !== agent.id || (msg.kind !== 'reply' && msg.kind !== 'task')) {
        throw new HttpError(404, { error: 'not_found', message: 'Message not found' });
      }
      if (!allows(ag.permissions?.projects, msg.project)) {
        throw new HttpError(403, { error: 'permission_denied', message: `Agent cannot access project ${msg.project}` });
      }
      if (msg.acked_at) throw new HttpError(409, { error: 'already_acked', message: 'Message was already acknowledged' });
      if (msg.withdrawn_at || msg.cancelled_at || msg.superseded_by) {
        throw new HttpError(409, { error: 'message_withdrawn', message: 'Message was withdrawn, cancelled, or superseded' });
      }
      if (msg.hold_until && new Date(msg.hold_until).getTime() > Date.now()) {
        throw new HttpError(409, {
          error: 'reply_held',
          message: 'Reply is still inside its undo window',
          hold_until: msg.hold_until,
        });
      }
      const meta = await c.query('select instance_id from board_meta where id = 1');
      return {
        ok: true,
        permitted: true,
        board_instance_id: meta.rows[0]?.instance_id ?? null,
        agent_id: ag.id,
        reply_id_str: replyId,
        channel: ag.channel,
        route: ag.route,
        route_version: ag.route_version,
      };
    });
  }

  async function join(req, res) {
    const wait = limits.login.take(`join:${reqIp(req)}`);
    if (wait) return send(res, 429, { error: 'rate_limited' }, { 'retry-after': String(wait) });
    const body = await readJson(req);
    const result = await tx(pool, async (c) => {
      const invite = await consumeInvite(c, body.code);
      if (!invite) return null;
      const name = body?.label ?? body?.id;
      if ((typeof name === 'string' && containsBoardSecret(name, config.adminKey)) ||
          containsBoardSecret(String(JSON.stringify(body?.route ?? null)), config.adminKey)) {
        throw new AgentError(400, 'credential_blocked', 'labels, routes and permissions must not hold board secrets');
      }
      const channel = body?.channel ?? 'pull';
      if (channel !== 'pull') {
        throw new AgentError(403, 'push_requires_admin', 'Joined agents must use pull; an admin binds push channels via PUT /admin/agents/:id/route');
      }
      const route = body?.route === undefined ? null : body.route;
      if (route !== null) {
        throw new AgentError(400, 'invalid_route', 'pull takes no route');
      }
      return createAgent(c, {
        id: body.id, kind: body.kind, channel: 'pull', route: null, label: body.label,
        permissions: invite.permissions,
      }, { actor: `agent:${body.id}`, createdBy: 'invite', adminKey: config.adminKey });
    });
    if (!result) return send(res, 403, { error: 'invite_invalid', message: 'The invitation is unknown, used or expired' });
    return send(res, 201, { agent: publicAgent(result.agent), token: result.token });
  }

  async function ownerApi(req, res, rest, url) {
    const reqHost = String(req.headers.host || '').trim().toLowerCase();
    if (!pageHosts.has(reqHost)) return send(res, 403, { error: 'host_not_allowed' });
    const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim().toLowerCase() : '';
    if (req.method !== 'GET' && reqOrigin && !pageOrigins.has(reqOrigin)) {
      return send(res, 403, { error: 'origin_not_allowed' });
    }
    if (rest === 'login' && req.method === 'POST') {
      const wait = limits.login.take(`login:${reqIp(req)}`);
      if (wait) return send(res, 429, { error: 'rate_limited' }, { 'retry-after': String(wait) });
      const body = await readJson(req);
      const out = await consumeLoginLink(pool, config, body.token);
      if (out.error) return send(res, 403, { error: out.error });
      // The page keeps the session in its own origin's storage and sends it as a header. A cookie would be sent to
      // every port on this host name; origin storage is not.
      return send(res, 200, { ok: true, session: out.session, expires_in: out.maxAge });
    }
    const wait = limits.owner.take(`owner:${reqIp(req)}`);
    if (wait) return send(res, 429, { error: 'rate_limited' }, { 'retry-after': String(wait) });
    const session = bearer(req);
    if (rest === 'logout' && req.method === 'POST') {
      await readJson(req);
      await endSession(pool, session);
      return send(res, 200, { ok: true });
    }
    if (!(await sessionValid(pool, session))) return send(res, 401, { error: 'login_required' });
    if (rest === 'state' && req.method === 'GET') return send(res, 200, await ownerState(url));
    if (rest === 'search' && req.method === 'GET') return send(res, 200, await ownerSearch(url));
    if (rest === 'audit' && req.method === 'GET') return send(res, 200, await auditPage(url));
    if (rest === 'computers' && req.method === 'GET') return send(res, 200, await computerHistory(pool, url.searchParams.get('id')));
    if (rest === 'computers' && req.method === 'POST') return send(res, 200, await setComputerRemoved(pool, await readJson(req, 1024)));
    if (rest === 'speed' && req.method === 'GET') return send(res, 200, await readModelSpeed(pool));
    if (rest === 'reply' && req.method === 'POST') return send(res, 200, await ownerReply(await readJson(req)));
    if (rest === 'reply/undo' && req.method === 'POST') return send(res, 200, await ownerReplyUndo(await readJson(req)));
    if (rest === 'reply/retry' && req.method === 'POST') return send(res, 200, await ownerReplyRetry(await readJson(req)));
    if (rest === 'todos' && req.method === 'GET') return send(res, 200, await todoAnswer(() => ownerTodoList(url)));
    if (rest === 'todo/add' && req.method === 'POST') {
      const body = await readJson(req);
      return send(res, 200, await todoAnswer(async () => ({ ok: true, todo: await ownerAddTodo(pool, config, body) })));
    }
    if (rest === 'todo/state' && req.method === 'POST') {
      const body = await readJson(req);
      return send(res, 200, await todoAnswer(async () => ({ ok: true, todo: await ownerSetTodo(pool, body) })));
    }
    if (rest === 'seen' && req.method === 'POST') return send(res, 200, await ownerSeen(await readJson(req)));
    if (rest === 'card/close' && req.method === 'POST') return send(res, 200, await ownerCardClose(await readJson(req)));
    if (rest === 'card/snooze' && req.method === 'POST') return send(res, 200, await ownerCardSnooze(await readJson(req)));
    if (rest === 'agents/revoke' && req.method === 'POST') return send(res, 200, await ownerAgentRevoke(await readJson(req)));
    if (rest === 'agents/access' && req.method === 'POST') return send(res, 200, await setAccess(pool, await readJson(req), 'owner'));
    if (rest === 'agents/access/off' && req.method === 'POST') return send(res, 200, await closeAccess(pool, await readJson(req), 'owner'));
    if (rest === 'agents/access/undo' && req.method === 'POST') return send(res, 200, await undoAccess(pool, await readJson(req), 'owner'));
    if (rest === 'invites' && req.method === 'POST') return send(res, 201, await ownerCreateInvite(await readJson(req)));
    if (rest === 'task' && req.method === 'POST') return send(res, 200, await ownerTask(await readJson(req)));
    if (rest === 'task/withdraw' && req.method === 'POST') return send(res, 200, await ownerTaskWithdraw(await readJson(req)));
    if (rest === 'task/retry' && req.method === 'POST') return send(res, 200, await ownerTaskRetry(await readJson(req)));
    if (rest === 'projects' && req.method === 'POST') {
      const out = await ownerProjects(await readJson(req));
      return send(res, out.status, out.data);
    }
    return send(res, 404, { error: 'not_found' });
  }

  // A refused to-do press answers like the other owner writes: a code the page has words for.
  async function todoAnswer(run) {
    try {
      return await run();
    } catch (e) {
      if (!(e instanceof TodoRefused)) throw e;
      const status = { 'not-found': 404, todo_changed: 409, credential_blocked: 422 }[e.why] ?? 400;
      const error = { 'not-found': 'not_found', 'invalid-input': 'invalid_input' }[e.why] ?? e.why;
      throw new HttpError(status, { error, message: e.message, ...(e.row ? { todo: e.row } : {}) });
    }
  }

  async function ownerTodoList(url) {
    const state = url.searchParams.get('state');
    if (state === 'open') throw new TodoRefused('invalid-input', 'Open to-dos are in the snapshot');
    const { todos, next } = await listTodos(pool, url.searchParams.get('project'), state, url.searchParams.get('cursor'));
    return { items: todos, next };
  }

  // Rows of OPEN_QUESTIONS_SQL. `shown` holds the card versions a caller displays beside them, by card id.
  function openQuestions(rows, shown = new Map()) {
    return rows.map(({ linked_id, card_version, last_undo, ...q }) => ({
      ...q,
      id: formatWireId(q.id),
      id_str: formatWireIdStr(q.id),
      question_version: questionVersion(q.source, shown.get(String(linked_id)) ?? card_version, last_undo),
      card_id: q.card_id === null ? null : formatWireId(q.card_id),
      card_id_str: formatWireIdStr(q.card_id),
    }));
  }

  async function ownerState(url) {
    const rawAfter = url?.searchParams?.get('tasks_after');
    const tasksAfter = rawAfter === null || rawAfter === undefined || rawAfter === ''
      ? '0'
      : parsePgBigInt(rawAfter, { allowZero: true });
    if (tasksAfter === null) throw new HttpError(400, { error: 'invalid_input', message: 'tasks_after must be 0 or a positive integer id' });
    const rawLimit = url?.searchParams?.get('tasks_limit');
    const tasksLimit = rawLimit ? Math.min(Math.max(Number(rawLimit) || 200, 1), 200) : 200;
    const keep = (url?.searchParams?.getAll('keep') ?? []).slice(0, KEEP_CARDS)
      .filter((name) => /^[\w.-]{1,63}\/[\w.-]{1,80}$/.test(name))
      .map((name) => name.split('/'));
    const keptCards = keep.map((_, i) => `(p.name = $${2 * i + 1} and c.key = $${2 * i + 2})`).join(' or ');

    const [projects, cards, questions, answered, cardYouReplies, openTasksRes, openTasksCount, recentTasksRes, agents, boardInstanceId, accessChanges, kept, todos, firstCards, lastReplies] = await Promise.all([
      pool.query('select name, display_name, sort_order, in_others, hidden, icon, created_at from projects order by sort_order, name'),
      pool.query(`select c.id as _card_id, ${STATE_CARD_COLS}
                  from cards c join projects p on p.id = c.project_id
                  order by c.updated_at desc, c.id desc limit ${STATE_CARDS}`),
      pool.query(OPEN_QUESTIONS_SQL),
      // The newest 50, and older ones: never fetched by an agent that is still there, or refused or in doubt. Those can be
      // sent again: one of a card once the card is waiting for that agent, so not when it is done or in other hands, and
      // not yet while it asks something new or is at work (ownerReplyRetry). The last answer of a card that asks nothing
      // new is told by its last_reply.
      pool.query(`select q.id, q.source, q.card_id, q.agent_id, a.label as agent_label, a.revoked_at as agent_revoked_at, p.name as project,
                         q.card_key as key, q.body, q.options, q.created_at, q.answered_at, q.withdrawn_at, q.superseded_by,
                         r.id as reply_id, r.body as reply, r.reply_kind, r.fetched_at, r.acked_at, r.receipt, r.refusal,
                         r.withdrawn_at as reply_withdrawn_at, r.hold_until as reply_hold_until
                  from messages q join agents a on a.id = q.agent_id join projects p on p.id = q.project_id
                  left join cards c on c.id = q.card_id
                  left join messages r on r.question_id = q.id and r.cancelled_at is null and r.superseded_by is null
                  where q.id in (select id from messages where kind = 'question' and (answered_at is not null or withdrawn_at is not null)
                                 order by coalesce(answered_at, withdrawn_at) desc limit 50)
                    or (r.id is not null and a.revoked_at is null
                        and (r.fetched_at is null or (r.receipt in ('failed', 'checking')
                          and (c.id is null or (c.holder = q.agent_id and c.state <> 'done'))))
                        and (c.id is null or c.state = 'you' or c.answered_at is null or c.answered_at <> q.answered_at))
                  order by coalesce(q.answered_at, q.withdrawn_at) desc`),
      pool.query(cardReplySql()),
      pool.query(`select t.id, t.agent_id, a.label as agent_label, a.revoked_at as agent_revoked_at, p.name as project,
                         t.card_key as key, t.body, t.created_at, t.fetched_at, t.acked_at, t.receipt, t.refusal, t.withdrawn_at
                  from messages t join agents a on a.id = t.agent_id join projects p on p.id = t.project_id
                  where t.kind = 'task' and t.cancelled_at is null and t.superseded_by is null
                    and (t.acked_at is null or t.receipt in ('checking', 'failed'))
                    and t.id > cast($1 as bigint)
                  order by t.id asc limit $2`, [tasksAfter, tasksLimit + 1]),
      pool.query(`select cast(count(*) as integer) as total from messages
                  where kind = 'task' and cancelled_at is null and superseded_by is null
                    and (acked_at is null or receipt in ('checking', 'failed'))`),
      pool.query(`select t.id, t.agent_id, a.label as agent_label, a.revoked_at as agent_revoked_at, p.name as project,
                         t.card_key as key, t.body, t.created_at, t.fetched_at, t.acked_at, t.receipt, t.refusal,
                         t.withdrawn_at, t.cancelled_at, t.superseded_by
                  from messages t join agents a on a.id = t.agent_id join projects p on p.id = t.project_id
                  where t.kind = 'task'
                    and (t.cancelled_at is not null or t.superseded_by is not null or (t.acked_at is not null and t.receipt = 'delivered'))
                  order by coalesce(t.cancelled_at, t.acked_at, t.withdrawn_at, t.created_at) desc limit 50`),
      listAgents(pool, { computers: true }),
      getBoardInstanceId(pool),
      listAccessChanges(pool),
      keep.length
        ? pool.query(`select c.id as _card_id, ${STATE_CARD_COLS}
                      from cards c join projects p on p.id = c.project_id
                      where ${keptCards}`, keep.flat())
        : { rows: [] },
      todoSnapshot(pool),
      pool.query(firstCardSql()),
      pool.query(lastReplySql(`(c.id in (select id from cards order by updated_at desc, id desc limit ${STATE_CARDS})
        ${keep.length ? `or c.id in (select c.id from cards c join projects p on p.id = c.project_id where ${keptCards})` : ''})`), keep.flat()),
    ]);
    const newest = new Set(cards.rows.map((c) => String(c._card_id)));
    const older = kept.rows.filter((c) => !newest.has(String(c._card_id)));
    // Bind answers to the title actually shown, even if the parallel reads straddled an edit.
    const versions = new Map([...cards.rows, ...older].map(c => [String(c._card_id), c.version]));
    const mappedCards = withCardStatus([...cards.rows, ...older], agents, cardYouReplies.rows, lastReplies.rows, firstCards.rows, reminderSeconds());
    const hasMoreOpenTasks = openTasksRes.rows.length > tasksLimit;
    const openTaskRows = hasMoreOpenTasks ? openTasksRes.rows.slice(0, tasksLimit) : openTasksRes.rows;
    const mapTask = (t) => ({
      ...t,
      id: formatWireId(t.id),
      id_str: formatWireIdStr(t.id),
      superseded_by: t.superseded_by === undefined || t.superseded_by === null ? null : formatWireId(t.superseded_by),
      superseded_by_str: t.superseded_by === undefined || t.superseded_by === null ? null : formatWireIdStr(t.superseded_by),
      status: t.cancelled_at ? 'cancelled'
        : t.superseded_by ? 'superseded'
          : t.receipt === 'delivered' ? 'delivered'
            : t.receipt === 'failed' ? 'failed'
              : t.withdrawn_at ? 'returned'
                : t.receipt === 'checking' ? 'checking'
                  : t.fetched_at ? 'claimed'
                    : 'queued',
    });
    const openTasks = openTaskRows.map(mapTask);
    return {
      version: VERSION,
      asset_version: assetVersion,
      board_instance_id: boardInstanceId,
      tz: boardTz(),
      settings: ownerSettings(ownSettings()),
      preview_origins: config.previewOrigins ?? [],
      projects: projects.rows,
      cards: mappedCards,
      has_older_cards: cards.rows.length === STATE_CARDS,
      questions: openQuestions(questions.rows, versions),
      answered: answered.rows.map((q) => ({
        ...q,
        id: formatWireId(q.id),
        id_str: formatWireIdStr(q.id),
        superseded_by: q.superseded_by === undefined || q.superseded_by === null ? null : formatWireId(q.superseded_by),
        superseded_by_str: q.superseded_by === undefined || q.superseded_by === null ? null : formatWireIdStr(q.superseded_by),
        reply_id: formatWireId(q.reply_id),
        reply_id_str: formatWireIdStr(q.reply_id),
        hold_until: q.reply_hold_until ?? null,
      })),
      open_tasks: openTasks,
      open_tasks_total: openTasksCount.rows[0]?.total ?? 0,
      has_more_open_tasks: hasMoreOpenTasks,
      open_tasks_next_after: openTasks.length ? openTasks[openTasks.length - 1].id_str : tasksAfter,
      recent_tasks: recentTasksRes.rows.map(mapTask),
      agents,
      access_changes: accessChanges,
      todos,
    };
  }

  // Matches what the page's quick jump matches (title, key, project and state), on cards the snapshot left out.
  async function ownerSearch(url) {
    const query = (url.searchParams.get('query') ?? '').trim().toLowerCase();
    if (!query || query.length > 200) {
      throw new HttpError(400, { error: 'invalid_input', message: 'query must be 1 to 200 characters' });
    }
    const older = await pool.query(`select c.id, p.name as project, p.display_name, c.key, c.title, c.state
      from cards c join projects p on p.id = c.project_id
      where not p.hidden and c.id not in (select id from cards order by updated_at desc, id desc limit ${STATE_CARDS})
      order by c.updated_at desc, c.id desc`);
    const ids = older.rows
      .filter((r) => [r.title, r.key, r.project, r.display_name, r.state].some((v) => String(v ?? '').toLowerCase().includes(query)))
      .slice(0, 20)
      .map((r) => String(r.id));
    if (!ids.length) return { cards: [] };
    const picked = `c.id in (${ids.map((_, i) => `cast($${i + 1} as bigint)`).join(', ')})`;
    const [cards, replies, agents, firstCards, lastReplies] = await Promise.all([
      pool.query(`select c.id as _card_id, ${STATE_CARD_COLS}
        from cards c join projects p on p.id = c.project_id
        where ${picked} order by c.updated_at desc, c.id desc`, ids),
      pool.query(cardReplySql(`and ${picked}`), ids),
      listAgents(pool),
      pool.query(firstCardSql(`and ${picked}`), ids),
      pool.query(lastReplySql(picked), ids),
    ]);
    return { cards: withCardStatus(cards.rows, agents, replies.rows, lastReplies.rows, firstCards.rows, reminderSeconds()) };
  }

  async function lockMessagesAsc(c, ids) {
    const unique = [...new Set(ids.map((v) => String(v)))].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : BigInt(a) > BigInt(b) ? 1 : 0));
    const map = new Map();
    for (const id of unique) {
      const { rows } = await c.query('select * from messages where id = cast($1 as bigint) for update', [id]);
      if (rows[0]) map.set(id, rows[0]);
    }
    return map;
  }

  function questionVersion(source, cardVersion, lastUndo) {
    if (source === 'card_you') return String(cardVersion);
    // Undo reopens an independent question without changing its linked card.
    return cardVersion == null ? String(lastUndo ?? 0) : `${cardVersion}:${lastUndo ?? 0}`;
  }

  async function ownerReply(body, { admin = false } = {}) {
    const questionId = parsePgBigInt(body?.question_id);
    if (!questionId) throw new HttpError(400, { error: 'invalid_input', message: 'question_id is required' });
    if (!admin && !body.question_version) {
      throw new HttpError(409, { error: 'question_version_required', message: 'Refresh the page and review the question before answering.' });
    }
    let undoWindowMs = 0;
    if (body?.undo_window_ms !== undefined && body?.undo_window_ms !== null) {
      if (!Number.isInteger(body.undo_window_ms) || body.undo_window_ms < 0 || body.undo_window_ms > 15000) {
        throw new HttpError(400, { error: 'invalid_input', message: 'undo_window_ms must be an integer from 0 to 15000' });
      }
      undoWindowMs = body.undo_window_ms;
    }
    // Read routing keys unlocked first so the transaction locks strictly in global order: agents -> cards -> messages.
    const pre = await pool.query(
      `select q.agent_id, q.card_id, c.id as linked_id from messages q
       left join cards c on c.project_id = q.project_id and c.key = q.card_key
       where q.id = cast($1 as bigint) and q.kind = 'question'`,
      [questionId],
    );
    if (!pre.rows.length) throw new HttpError(404, { error: 'not_found' });
    const hint = pre.rows[0];

    return tx(pool, async (c) => {
      const agRes = await c.query('select id, revoked_at from agents where id = $1 for share', [hint.agent_id]);
      const ag = agRes.rows[0];
      let card = null;
      const cardId = hint.card_id ?? hint.linked_id;
      if (cardId != null) {
        const cardRes = await c.query('select id, state, holder, version from cards where id = cast($1 as bigint) for update', [cardId]);
        card = cardRes.rows[0] ?? null;
      }
      const { rows } = await c.query(
        "select * from messages where id = cast($1 as bigint) and kind = 'question' for update",
        [questionId],
      );
      const q = rows[0];
      if (!q) throw new HttpError(404, { error: 'not_found' });
      if (q.answered_at) throw new HttpError(409, { error: 'already_answered' });
      if (!ag || ag.revoked_at) {
        throw new HttpError(409, { error: 'agent_revoked', message: 'The agent was removed; nobody would read this reply' });
      }
      if (q.withdrawn_at || q.agent_id !== hint.agent_id || String(q.card_id ?? '') !== String(hint.card_id ?? '')) {
        throw new HttpError(409, { error: 'question_superseded', message: 'This question was updated; refreshed to the latest version' });
      }
      if (q.source === 'card_you') {
        if (!card || card.state !== 'you' || card.holder !== q.agent_id) {
          throw new HttpError(409, { error: 'question_superseded', message: 'This card is no longer waiting on this decision' });
        }
      }
      if (body.question_version !== undefined) {
        const lastUndo = q.source === 'card_you' ? null : (await c.query(
          "select cast(max(id) as text) as id from messages where question_id = cast($1 as bigint) and cancelled_at is not null", [q.id],
        )).rows[0].id;
        if (body.question_version !== questionVersion(q.source, card?.version, lastUndo)) {
          throw new HttpError(409, { error: 'question_superseded', message: 'This decision changed. Refresh and review it before answering again.' });
        }
      }
      let text;
      let kind;
      if (body.option !== undefined) {
        if (!Array.isArray(q.options) || !q.options.includes(body.option)) throw new HttpError(400, { error: 'invalid_input', message: 'Not one of the offered options' });
        text = body.option;
        kind = 'option';
      } else {
        text = typeof body.text === 'string' ? body.text.trim() : '';
        if (!text || text.length > 4000) throw new HttpError(400, { error: 'invalid_input', message: 'Write a reply of up to 4000 characters' });
        if (containsBoardSecret(text, config.adminKey)) throw new HttpError(422, { error: 'credential_blocked', message: 'The reply contains a board secret' });
        kind = 'reply';
      }
      const holdUntil = undoWindowMs > 0 ? new Date(Date.now() + undoWindowMs).toISOString() : null;
      const inserted = await c.query(
        `insert into messages (kind, agent_id, project_id, card_key, question_id, body, reply_kind, hold_until)
         values ('reply', $1, $2, $3, cast($4 as bigint), $5, $6, ${tsParam(c, 7)}) returning id`,
        [q.agent_id, q.project_id, q.card_key, q.id, text, kind, holdUntil],
      );
      await c.query('update messages set answered_at = now() where id = cast($1 as bigint)', [q.id]);
      if (q.source === 'card_you' && card) {
        await c.query(
          `update cards set state = 'waiting', answered_at = now(), last_answer = $2,
             version = version + 1, updated_at = now(), updated_by = 'owner'
           where id = cast($1 as bigint)`,
          [card.id, text],
        );
      }
      const project = await c.query('select name from projects where id = $1', [q.project_id]);
      const replyIdStr = formatWireIdStr(inserted.rows[0].id);
      const replyId = formatWireId(inserted.rows[0].id);
      await audit(c, {
        actor: 'owner',
        action: 'reply.send',
        project: project.rows[0].name,
        target: `reply:${replyIdStr}`,
        detail: {
          question_id: formatWireId(q.id),
          question_id_str: formatWireIdStr(q.id),
          agent: q.agent_id,
          kind,
          text,
          ...(typeof body.batch_id_str === 'string' && /^\d{1,10}(-\d{1,10}){3}$/.test(body.batch_id_str)
            && body.batch_id_str.split('-').every(part => Number(part) <= 0xffffffff)
            ? { batch_id_str: body.batch_id_str } : {}),
          ...(holdUntil ? { hold_until: holdUntil } : {}),
        },
      });
      return { ok: true, reply_id: replyId, reply_id_str: replyIdStr, hold_until: holdUntil };
    });
  }

  async function ownerReplyUndo(body) {
    const replyId = parsePgBigInt(body?.reply_id);
    if (!replyId) throw new HttpError(400, { error: 'invalid_input', message: 'reply_id is required' });
    const pre = await pool.query(
      `select r.id as reply_id, r.question_id, r.agent_id, q.card_id, q.source
       from messages r
       left join messages q on q.id = r.question_id
       where r.id = cast($1 as bigint) and r.kind = 'reply'`,
      [replyId],
    );
    if (!pre.rows.length) throw new HttpError(404, { error: 'not_found' });
    const hint = pre.rows[0];

    return tx(pool, async (c) => {
      // Strict global lock order: agents -> cards -> messages (PK ascending: q.id then r.id).
      await c.query('select id from agents where id = $1 for share', [hint.agent_id]);
      let card = null;
      if (hint.card_id !== null && hint.card_id !== undefined) {
        const cardRes = await c.query('select id, state, holder, version from cards where id = cast($1 as bigint) for update', [hint.card_id]);
        card = cardRes.rows[0] ?? null;
      }
      const locked = await lockMessagesAsc(c, [hint.question_id, replyId]);
      const q = locked.get(String(hint.question_id));
      const r = locked.get(String(replyId));
      if (!r || r.kind !== 'reply' || !q || q.kind !== 'question') throw new HttpError(404, { error: 'not_found' });
      if (r.cancelled_at || r.withdrawn_at || r.superseded_by) {
        throw new HttpError(409, { error: 'undo_expired', message: 'This reply was already undone or superseded' });
      }
      const holdMs = r.hold_until ? new Date(r.hold_until).getTime() : NaN;
      if (r.acked_at || r.fetched_at || !Number.isFinite(holdMs) || holdMs <= Date.now()) {
        throw new HttpError(409, { error: 'undo_expired', message: 'The undo window has expired or the reply was already delivered' });
      }

      await c.query(
        'update messages set cancelled_at = now(), withdrawn_at = coalesce(withdrawn_at, now()) where id = cast($1 as bigint)',
        [replyId],
      );
      if (q.source === 'card_you' && card) {
        if (card.state === 'waiting' && card.holder === q.agent_id && !q.withdrawn_at) {
          const openOther = await c.query(
            `select 1 from messages
             where card_id = cast($1 as bigint) and source = 'card_you' and kind = 'question'
               and answered_at is null and withdrawn_at is null`,
            [card.id],
          );
          if (!openOther.rows.length) {
            await c.query('update messages set answered_at = null where id = cast($1 as bigint)', [q.id]);
            await c.query(
              `update cards set state = 'you', answered_at = null, last_answer = null,
                 version = version + 1, updated_at = now(), updated_by = 'owner'
               where id = cast($1 as bigint)`,
              [card.id],
            );
          }
        }
      } else if (!q.withdrawn_at) {
        await c.query('update messages set answered_at = null where id = cast($1 as bigint)', [q.id]);
      }

      const project = await c.query('select name from projects where id = $1', [q.project_id]);
      await audit(c, {
        actor: 'owner',
        action: 'reply.undo',
        project: project.rows[0]?.name ?? null,
        target: `reply:${replyId}`,
        detail: { question_id: formatWireId(q.id), question_id_str: formatWireIdStr(q.id), agent: q.agent_id },
      });
      return {
        ok: true,
        undone: true,
        reply_id: formatWireId(replyId),
        reply_id_str: formatWireIdStr(replyId),
        question_id: formatWireId(q.id),
        question_id_str: formatWireIdStr(q.id),
      };
    });
  }

  async function ownerReplyRetry(body) {
    const replyId = parsePgBigInt(body?.reply_id);
    if (!replyId) throw new HttpError(400, { error: 'invalid_input', message: 'reply_id is required' });
    const action = body?.action === undefined ? 'retry' : body.action;
    if (typeof action !== 'string' || !['retry', 'reopen', 'reassign'].includes(action)) {
      throw new HttpError(400, { error: 'invalid_input', message: 'action must be retry, reopen or reassign' });
    }
    const target = body?.agent_id;
    if (action === 'reassign' && (typeof target !== 'string' || !target.trim() || target.includes('\u0000'))) {
      throw new HttpError(400, { error: 'invalid_input', message: 'agent_id is required' });
    }
    const pre = await pool.query(
      `select r.id as reply_id, r.question_id, r.agent_id, q.card_id, q.source
       from messages r
       left join messages q on q.id = r.question_id
       where r.id = cast($1 as bigint) and r.kind = 'reply'`,
      [replyId],
    );
    if (!pre.rows.length) throw new HttpError(404, { error: 'not_found' });
    const hint = pre.rows[0];
    if (action === 'reassign') return ownerReplyReassign(replyId, hint, target);

    return tx(pool, async (c) => {
      // Strict global lock order: agents -> cards -> messages (PK ascending: q.id then r.id).
      const agRes = await c.query('select id, revoked_at from agents where id = $1 for share', [hint.agent_id]);
      const ag = agRes.rows[0];
      let card = null;
      if (hint.card_id !== null && hint.card_id !== undefined) {
        const cardRes = await c.query('select id, state, holder, version from cards where id = cast($1 as bigint) for update', [hint.card_id]);
        card = cardRes.rows[0] ?? null;
      }
      const locked = await lockMessagesAsc(c, [hint.question_id, replyId]);
      const q = locked.get(String(hint.question_id));
      const r = locked.get(String(replyId));
      if (!r || r.kind !== 'reply' || !q || q.kind !== 'question') throw new HttpError(404, { error: 'not_found' });
      if (r.cancelled_at || r.superseded_by) {
        throw new HttpError(409, { error: 'already_handled', message: 'This reply was already retried or cancelled' });
      }
      if (r.receipt === 'delivered') {
        throw new HttpError(409, { error: 'already_delivered', message: 'This reply was already delivered' });
      }
      if (r.receipt !== 'failed' && r.receipt !== 'checking' && !r.withdrawn_at) {
        throw new HttpError(409, { error: 'not_retryable', message: 'Only failed, checking, or returned replies can be retried or reopened' });
      }
      if (!ag || ag.revoked_at) {
        throw new HttpError(409, { error: 'agent_revoked', message: 'The agent was removed; nobody would receive this reply' });
      }
      if (q.withdrawn_at) {
        throw new HttpError(409, { error: 'question_superseded', message: 'This question was replaced or closed' });
      }
      if (q.source === 'card_you') {
        const openYou = card
          ? await c.query(
            `select 1 from messages
             where card_id = cast($1 as bigint) and source = 'card_you' and kind = 'question'
               and answered_at is null and withdrawn_at is null`,
            [card.id],
          )
          : { rows: [] };
        if (!card || card.state !== 'waiting' || card.holder !== q.agent_id || openYou.rows.length > 0) {
          throw new HttpError(409, { error: 'card_state_changed', message: 'The card has already moved on and cannot be retried or reopened' });
        }
      }

      const project = await c.query('select name from projects where id = $1', [q.project_id]);
      const projectName = project.rows[0]?.name ?? null;

      if (action === 'retry') {
        const inserted = await c.query(
          `insert into messages (kind, agent_id, project_id, card_key, question_id, body, reply_kind)
           values ('reply', $1, $2, $3, cast($4 as bigint), $5, $6) returning id`,
          [q.agent_id, q.project_id, q.card_key, q.id, r.body, r.reply_kind],
        );
        const newId = inserted.rows[0].id;
        await c.query('update messages set superseded_by = cast($2 as bigint) where id = cast($1 as bigint)', [replyId, newId]);
        const newIdStr = formatWireIdStr(newId);
        await audit(c, {
          actor: 'owner',
          action: 'reply.retry',
          project: projectName,
          target: `reply:${newIdStr}`,
          detail: {
            superseded_reply_id: formatWireId(replyId),
            superseded_reply_id_str: formatWireIdStr(replyId),
            question_id: formatWireId(q.id),
            question_id_str: formatWireIdStr(q.id),
            agent: q.agent_id,
          },
        });
        return {
          ok: true,
          action: 'retry',
          reply_id: formatWireId(newId),
          reply_id_str: newIdStr,
          superseded_reply_id: formatWireId(replyId),
          superseded_reply_id_str: formatWireIdStr(replyId),
        };
      }

      // action === 'reopen'
      await c.query(
        'update messages set cancelled_at = now(), withdrawn_at = coalesce(withdrawn_at, now()) where id = cast($1 as bigint)',
        [replyId],
      );
      await c.query('update messages set answered_at = null where id = cast($1 as bigint)', [q.id]);
      if (q.source === 'card_you' && card) {
        await c.query(
          `update cards set state = 'you', answered_at = null, last_answer = null,
             version = version + 1, updated_at = now(), updated_by = 'owner'
           where id = cast($1 as bigint)`,
          [card.id],
        );
      }
      await audit(c, {
        actor: 'owner',
        action: 'reply.reopen',
        project: projectName,
        target: `question:${formatWireIdStr(q.id)}`,
        detail: {
          cancelled_reply_id: formatWireId(replyId),
          cancelled_reply_id_str: formatWireIdStr(replyId),
          agent: q.agent_id,
        },
      });
      return {
        ok: true,
        action: 'reopen',
        question_id: formatWireId(q.id),
        question_id_str: formatWireIdStr(q.id),
      };
    });
  }

  // Hands a reply nobody fetched to another agent, with the question and the card. Every condition is read under the
  // locks a fetch, an acknowledgement, a revocation and an access change take, so whichever comes first decides.
  async function ownerReplyReassign(replyId, hint, targetId) {
    return tx(pool, async (c) => {
      // Strict global lock order: agents (by id) -> cards -> messages.
      const agents = new Map();
      for (const id of [...new Set([hint.agent_id, targetId])].sort()) {
        const { rows } = await c.query('select id, revoked_at, permissions from agents where id = $1 for share', [id]);
        agents.set(id, rows[0]);
      }
      let card = null;
      if (hint.card_id !== null && hint.card_id !== undefined) {
        const cardRes = await c.query('select id, state, holder from cards where id = cast($1 as bigint) for update', [hint.card_id]);
        card = cardRes.rows[0] ?? null;
      }
      const locked = await lockMessagesAsc(c, [hint.question_id, replyId]);
      const q = locked.get(String(hint.question_id));
      const r = locked.get(String(replyId));
      if (!r || r.kind !== 'reply' || !q || q.kind !== 'question') throw new HttpError(404, { error: 'not_found' });

      const refuse = (error, message) => { throw new HttpError(409, { error, message }); };
      const nowMs = Date.now();
      if (r.cancelled_at || r.superseded_by) refuse('already_handled', 'This reply was already handed over, retried or cancelled');
      if (r.receipt === 'delivered') refuse('already_delivered', 'This reply was already delivered');
      if (r.withdrawn_at || r.receipt) refuse('reply_returned', 'This reply came back to you; retry or reopen it instead');
      if (r.fetched_at || r.acked_at) refuse('already_claimed', 'The agent has fetched this reply and may be acting on it');
      if (r.hold_until && new Date(r.hold_until).getTime() > nowMs) refuse('reply_held', 'The reply is still inside its undo window');
      if (q.source !== 'card_you') refuse('not_reassignable', 'Only the decision of a card can be handed over');
      if (q.withdrawn_at) refuse('question_superseded', 'This question was replaced or closed');
      const current = card ? await c.query(
        `select cast(max(r.id) as text) as id from messages r join messages q on q.id = r.question_id
         where q.card_id = cast($1 as bigint) and q.source = 'card_you' and q.withdrawn_at is null
           and r.cancelled_at is null and r.superseded_by is null`,
        [card.id],
      ) : { rows: [] };
      const asking = card ? await c.query(
        `select 1 from messages where card_id = cast($1 as bigint) and source = 'card_you' and kind = 'question'
           and answered_at is null and withdrawn_at is null`,
        [card.id],
      ) : { rows: [] };
      if (!card || card.state !== 'waiting' || card.holder !== r.agent_id || asking.rows.length
          || current.rows[0].id !== replyId) {
        refuse('card_state_changed', 'The card has already moved on from this reply');
      }
      if (!overdue(waitingSince(r, r.created_at), reminderSeconds(), nowMs)) {
        refuse('not_overdue', 'The agent still has time to fetch this reply');
      }

      if (targetId === r.agent_id) refuse('same_agent', 'The reply already waits for this agent');
      const target = agents.get(targetId);
      if (!target) throw new HttpError(404, { error: 'no_agent', message: `No agent ${targetId}` });
      if (target.revoked_at) refuse('agent_revoked', `Agent ${targetId} is revoked; pick an active agent`);
      const project = await c.query('select name from projects where id = $1', [q.project_id]);
      const projectName = project.rows[0].name;
      if (!canHoldCard(target.permissions, projectName)) {
        throw new HttpError(403, { error: 'permission_denied', message: `Agent ${targetId} cannot take over cards of ${projectName}` });
      }

      const inserted = await c.query(
        `insert into messages (kind, agent_id, project_id, card_key, question_id, body, reply_kind)
         values ('reply', $1, $2, $3, cast($4 as bigint), $5, $6) returning id`,
        [targetId, q.project_id, q.card_key, q.id, r.body, r.reply_kind],
      );
      const newId = inserted.rows[0].id;
      // The old row is withdrawn as well as superseded, so removing its agent later does not count or return it.
      await c.query(
        'update messages set withdrawn_at = now(), superseded_by = cast($2 as bigint) where id = cast($1 as bigint)',
        [replyId, newId],
      );
      // The question and the card go along: retry, reopen and undo all expect the three to name one agent.
      await c.query('update messages set agent_id = $2 where id = cast($1 as bigint)', [q.id, targetId]);
      await c.query(
        `update cards set holder = $2, version = version + 1, updated_at = now(), updated_by = 'owner'
         where id = cast($1 as bigint)`,
        [card.id, targetId],
      );
      const ids = {
        superseded_reply_id: formatWireId(replyId),
        superseded_reply_id_str: formatWireIdStr(replyId),
      };
      await audit(c, {
        actor: 'owner',
        action: 'reply.reassign',
        project: projectName,
        target: `reply:${formatWireIdStr(newId)}`,
        detail: {
          ...ids,
          question_id: formatWireId(q.id),
          question_id_str: formatWireIdStr(q.id),
          from_agent: r.agent_id,
          agent: targetId,
        },
      });
      return {
        ok: true,
        action: 'reassign',
        reply_id: formatWireId(newId),
        reply_id_str: formatWireIdStr(newId),
        ...ids,
        agent_id: targetId,
        previous_agent_id: r.agent_id,
      };
    });
  }

  async function ownerSeen(body) {
    const project = typeof body?.project === 'string' ? body.project : '';
    const key = typeof body?.key === 'string' ? body.key : '';
    if (!project || !key) throw new HttpError(400, { error: 'invalid_input', message: 'project and key are required' });
    return tx(pool, async (c) => {
      const { rows } = await c.query(
        `select c.id, c.state, c.look, c.seen_at from cards c join projects p on p.id = c.project_id
         where p.name = $1 and c.key = $2 for update of c`,
        [project, key],
      );
      const card = rows[0];
      if (!card) throw new HttpError(404, { error: 'not_found' });
      if (card.state !== 'done' || !card.look) {
        throw new HttpError(409, { error: 'not_waiting_to_look', message: 'Only completed cards marked look=true can be marked seen' });
      }
      const updated = await c.query(
        'update cards set seen_at = coalesce(seen_at, now()) where id = $1 returning seen_at',
        [card.id],
      );
      await audit(c, { actor: 'owner', action: 'card.seen', project, target: key });
      return { ok: true, seen_at: updated.rows[0].seen_at };
    });
  }

  function parseOwnerCardTarget(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HttpError(400, { error: 'invalid_input', message: 'request body must be a JSON object' });
    }
    const project = typeof body.project === 'string' ? body.project.trim() : '';
    const key = typeof body.key === 'string' ? body.key.trim() : '';
    if (!project || project.includes('\u0000') || !key || key.includes('\u0000')) {
      throw new HttpError(400, { error: 'invalid_input', message: 'project and key are required' });
    }
    let version = null;
    if (body.version !== undefined && body.version !== null) {
      if (!Number.isInteger(body.version) || body.version < 1) {
        throw new HttpError(400, { error: 'invalid_input', message: 'version must be a positive integer' });
      }
      version = body.version;
    }
    return { project, key, version };
  }

  function parseFutureIsoOrNull(raw) {
    if (raw === null) return null;
    if (typeof raw !== 'string' || raw.length > 64 || raw.includes('\u0000')) {
      throw new HttpError(400, { error: 'invalid_input', message: 'due_at must be null or a future ISO-8601 timestamp' });
    }
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})$/i.exec(raw);
    if (!m) {
      throw new HttpError(400, { error: 'invalid_input', message: 'due_at must be null or a future ISO-8601 timestamp' });
    }
    const y = Number(m[1]);
    const mo = Number(m[2]);
    const d = Number(m[3]);
    const hh = Number(m[4]);
    const mm = Number(m[5]);
    const ss = m[6] === undefined ? 0 : Number(m[6]);
    const cal = new Date(Date.UTC(y, mo - 1, d));
    if (cal.getUTCFullYear() !== y || cal.getUTCMonth() !== mo - 1 || cal.getUTCDate() !== d ||
        hh > 23 || mm > 59 || ss > 59) {
      throw new HttpError(400, { error: 'invalid_input', message: 'due_at must be a valid calendar timestamp' });
    }
    const ms = Date.parse(raw);
    if (!Number.isFinite(ms) || ms <= Date.now()) {
      throw new HttpError(400, { error: 'invalid_input', message: 'due_at must be in the future' });
    }
    return new Date(ms).toISOString();
  }

  async function hasPendingCardUndo(c, cardId, nowIso) {
    const { rows } = await c.query(
      `select 1
       from messages r
       join messages q on q.id = r.question_id
       where r.kind = 'reply'
         and r.acked_at is null
         and r.cancelled_at is null
         and r.withdrawn_at is null
         and r.superseded_by is null
         and r.hold_until is not null
         and r.hold_until > ${tsParam(c, 2)}
         and q.kind = 'question'
         and q.source = 'card_you'
         and q.card_id = cast($1 as bigint)
       limit 1`,
      [cardId, nowIso],
    );
    return rows.length > 0;
  }

  async function ownerCardClose(body) {
    const { project, key, version: expectedVersion } = parseOwnerCardTarget(body);
    return tx(pool, async (c) => {
      // Strict global lock order: cards -> messages.
      const { rows } = await c.query(
        `select c.id, p.name as project, c.key, c.title, c.state, c.body, c.holder, c.version,
                c.ask, c.suggest, c.options, c.steps, c.due_at, c.look, c.seen_at, c.answered_at, c.last_answer, c.preview_url,
                c.created_at, c.updated_at, c.updated_by
         from cards c join projects p on p.id = c.project_id
         where p.name = $1 and c.key = $2
         for update of c`,
        [project, key],
      );
      const card = rows[0];
      if (!card) throw new HttpError(404, { error: 'not_found' });
      const nowIso = new Date().toISOString();
      if (await hasPendingCardUndo(c, card.id, nowIso)) {
        throw new HttpError(409, { error: 'pending_undo', message: 'Card has a pending owner decision in its undo window' });
      }
      if (expectedVersion !== null && Number(card.version) !== expectedVersion) {
        throw new HttpError(409, { error: 'stale_version', message: 'Card was updated since you last loaded it', current_version: card.version });
      }
      if (card.state === 'done' && !card.look) {
        const { id: _id, ...publicCard } = card;
        return { ok: true, card: publicCard, unchanged: true };
      }
      const updatedRes = await c.query(
        `update cards
         set state = 'done',
             look = $2,
             ask = null,
             suggest = null,
             options = null,
             due_at = null,
             version = version + 1,
             updated_at = now(),
             updated_by = 'owner'
         where id = cast($1 as bigint)
         returning key, title, state, body, holder, version,
                   ask, suggest, options, steps, due_at, look, seen_at, answered_at, last_answer, preview_url,
                   created_at, updated_at, updated_by`,
        [card.id, false],
      );
      await c.query(
        `update messages
         set withdrawn_at = now()
         where card_id = cast($1 as bigint)
           and source = 'card_you'
           and kind = 'question'
           and answered_at is null
           and withdrawn_at is null`,
        [card.id],
      );
      const updated = updatedRes.rows[0];
      await audit(c, {
        actor: 'owner',
        action: 'card.close',
        project,
        target: key,
        detail: { prev_state: card.state, version: updated.version },
      });
      return { ok: true, card: { project, ...updated } };
    });
  }

  async function ownerCardSnooze(body) {
    const { project, key, version: expectedVersion } = parseOwnerCardTarget(body);
    if (!Object.hasOwn(body, 'due_at')) {
      throw new HttpError(400, { error: 'invalid_input', message: 'due_at is required (null or future ISO-8601 timestamp)' });
    }
    const dueAt = parseFutureIsoOrNull(body.due_at);
    const park = body.park === undefined ? false : body.park;
    if (typeof park !== 'boolean') {
      throw new HttpError(400, { error: 'invalid_input', message: 'park must be a boolean' });
    }
    return tx(pool, async (c) => {
      // Strict global lock order: cards -> messages.
      const { rows } = await c.query(
        `select c.id, p.name as project, c.key, c.title, c.state, c.body, c.holder, c.version,
                c.ask, c.suggest, c.options, c.steps, c.due_at, c.look, c.seen_at, c.answered_at, c.last_answer, c.preview_url,
                c.created_at, c.updated_at, c.updated_by
         from cards c join projects p on p.id = c.project_id
         where p.name = $1 and c.key = $2
         for update of c`,
        [project, key],
      );
      const card = rows[0];
      if (!card) throw new HttpError(404, { error: 'not_found' });
      const nowIso = new Date().toISOString();
      if (await hasPendingCardUndo(c, card.id, nowIso)) {
        throw new HttpError(409, { error: 'pending_undo', message: 'Card has a pending owner decision in its undo window' });
      }
      if (expectedVersion !== null && Number(card.version) !== expectedVersion) {
        throw new HttpError(409, { error: 'stale_version', message: 'Card was updated since you last loaded it', current_version: card.version });
      }
      if (card.state === 'done' && dueAt !== null) {
        throw new HttpError(409, { error: 'card_done', message: 'Cannot snooze a completed card' });
      }
      let updatedRes;
      if (park && card.state !== 'done') {
        updatedRes = await c.query(
          `update cards
           set state = 'waiting',
               ask = null,
               suggest = null,
               options = null,
               due_at = ${tsParam(c, 2)},
               version = version + 1,
               updated_at = now(),
               updated_by = 'owner'
           where id = cast($1 as bigint)
           returning key, title, state, body, holder, version,
                     ask, suggest, options, steps, due_at, look, seen_at, answered_at, last_answer, preview_url,
                     created_at, updated_at, updated_by`,
          [card.id, dueAt],
        );
        await c.query(
          `update messages
           set withdrawn_at = now()
           where card_id = cast($1 as bigint)
             and source = 'card_you'
             and kind = 'question'
             and answered_at is null
             and withdrawn_at is null`,
          [card.id],
        );
      } else {
        updatedRes = await c.query(
          `update cards
           set due_at = ${tsParam(c, 2)},
               version = version + 1,
               updated_at = now(),
               updated_by = 'owner'
           where id = cast($1 as bigint)
           returning key, title, state, body, holder, version,
                     ask, suggest, options, steps, due_at, look, seen_at, answered_at, last_answer, preview_url,
                     created_at, updated_at, updated_by`,
          [card.id, dueAt],
        );
      }
      const updated = updatedRes.rows[0];
      await audit(c, {
        actor: 'owner',
        action: 'card.snooze',
        project,
        target: key,
        detail: { due_at: dueAt, park, version: updated.version },
      });
      return { ok: true, card: { project, ...updated } };
    });
  }

  async function ownerAgentRevoke(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HttpError(400, { error: 'invalid_input', message: 'request body must be a JSON object' });
    }
    if (typeof body.id !== 'string' || !body.id.trim() || body.id.includes('\u0000')) {
      throw new HttpError(400, { error: 'invalid_input', message: 'id is required' });
    }
    const out = await revokeAndReleaseAgent(pool, body.id.trim(), 'owner');
    return { ok: true, ...out };
  }

  async function ownerCreateInvite(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new HttpError(400, { error: 'invalid_input', message: 'request body must be a JSON object' });
    }
    const minutes = body.minutes === undefined ? 60 : body.minutes;
    if (!Number.isInteger(minutes) || minutes < 1 || minutes > 7 * 24 * 60) {
      throw new HttpError(400, { error: 'invalid_input', message: 'minutes must be an integer from 1 to 10080' });
    }
    const rawPerms = body.permissions ?? { v: 1, projects: '*', actions: '*' };
    if (containsBoardSecret(JSON.stringify(rawPerms ?? null), config.adminKey)) {
      throw new HttpError(422, { error: 'credential_blocked', message: 'permissions must not hold board secrets' });
    }
    const perms = checkPermissions(rawPerms);
    if (containsBoardSecret(JSON.stringify(perms), config.adminKey)) {
      throw new HttpError(422, { error: 'credential_blocked', message: 'permissions must not hold board secrets' });
    }
    const code = await createInvite(pool, { permissions: perms, minutes }, 'owner');
    const expires_at = new Date(Date.now() + minutes * 60_000).toISOString();
    return { ok: true, code, expires_at, minutes, permissions: perms };
  }

  async function ownerTask(body) {
    const projectName = typeof body?.project === 'string' ? body.project.trim() : '';
    if (!projectName || projectName.includes('\u0000')) {
      throw new HttpError(400, { error: 'invalid_input', message: 'project is required' });
    }
    const text = typeof body?.text === 'string' ? body.text.trim() : '';
    if (!text || text.length > 4000 || text.includes('\u0000')) {
      throw new HttpError(400, { error: 'invalid_input', message: 'Write a task of up to 4000 characters' });
    }
    if (containsBoardSecret(text, config.adminKey)) throw new HttpError(422, { error: 'credential_blocked', message: 'The task contains a board secret' });
    let cardKey = null;
    if (body?.key !== undefined && body.key !== null && body.key !== '') {
      if (typeof body.key !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(body.key)) {
        throw new HttpError(400, { error: 'invalid_input', message: 'key must be a valid card key' });
      }
      cardKey = body.key;
    }
    let explicitAgent = null;
    if (body?.agent_id !== undefined && body.agent_id !== null && body.agent_id !== '') {
      if (typeof body.agent_id !== 'string' || !body.agent_id.trim() || body.agent_id.includes('\u0000')) {
        throw new HttpError(400, { error: 'invalid_input', message: 'agent_id must be a non-empty string' });
      }
      explicitAgent = body.agent_id.trim();
    }

    return tx(pool, async (c) => {
      const projRes = await c.query('select id, name from projects where name = $1', [projectName]);
      const proj = projRes.rows[0];
      if (!proj) throw new HttpError(404, { error: 'not_found', message: `No project ${projectName}` });

      let chosenAgentId;
      if (explicitAgent !== null) {
        const agRes = await c.query('select id, revoked_at, permissions from agents where id = $1 for share', [explicitAgent]);
        const ag = agRes.rows[0];
        if (!ag) throw new HttpError(404, { error: 'no_agent', message: `No agent ${explicitAgent}` });
        if (ag.revoked_at) throw new HttpError(409, { error: 'agent_revoked', message: `Agent ${explicitAgent} is revoked` });
        const actions = effectivePermissions(ag.permissions)?.actions;
        if (!allows(ag.permissions?.projects, proj.name) ||
            !allows(actions, 'fetch_replies') ||
            !allows(actions, 'ack_replies')) {
          throw new HttpError(403, { error: 'permission_denied', message: `Agent ${explicitAgent} cannot receive tasks for ${proj.name}` });
        }
        chosenAgentId = ag.id;
      } else {
        const agRes = await c.query('select id, permissions from agents where revoked_at is null order by id for share');
        const eligible = agRes.rows.filter((ag) => {
          const actions = effectivePermissions(ag.permissions)?.actions;
          return allows(ag.permissions?.projects, proj.name) &&
            allows(actions, 'fetch_replies') &&
            allows(actions, 'ack_replies');
        });
        if (eligible.length === 0) {
          throw new HttpError(400, { error: 'no_eligible_agent', message: `No active agent can receive tasks for ${proj.name}` });
        }
        if (eligible.length > 1) {
          throw new HttpError(409, {
            error: 'ambiguous_agent',
            message: `Multiple active agents can receive tasks for ${proj.name}; specify agent_id`,
            eligible_agents: eligible.map((a) => a.id),
          });
        }
        chosenAgentId = eligible[0].id;
      }

      if (cardKey !== null) {
        const found = await c.query('select 1 from cards where project_id = $1 and key = $2', [proj.id, cardKey]);
        if (!found.rows.length) throw new HttpError(404, { error: 'not_found', message: `No card ${cardKey} in ${proj.name}` });
      }

      const inserted = await c.query(
        `insert into messages (kind, agent_id, project_id, card_key, body)
         values ('task', $1, $2, $3, $4) returning id, created_at`,
        [chosenAgentId, proj.id, cardKey, text],
      );
      const taskIdStr = formatWireIdStr(inserted.rows[0].id);
      const taskId = formatWireId(inserted.rows[0].id);
      await audit(c, {
        actor: 'owner',
        action: 'task.send',
        project: proj.name,
        target: `task:${taskIdStr}`,
        detail: { agent: chosenAgentId, key: cardKey, text },
      });
      return {
        ok: true,
        task_id: taskId,
        task_id_str: taskIdStr,
        agent_id: chosenAgentId,
        created_at: inserted.rows[0].created_at,
      };
    });
  }

  async function ownerTaskWithdraw(body) {
    const taskId = parsePgBigInt(body?.task_id);
    if (!taskId) throw new HttpError(400, { error: 'invalid_input', message: 'task_id is required' });
    return tx(pool, async (c) => {
      const { rows } = await c.query(
        "select m.*, p.name as project from messages m join projects p on p.id = m.project_id where m.id = cast($1 as bigint) and m.kind = 'task' for update of m",
        [taskId],
      );
      const t = rows[0];
      if (!t) throw new HttpError(404, { error: 'not_found' });
      if (t.receipt === 'delivered') throw new HttpError(409, { error: 'already_delivered', message: 'This task was already delivered' });
      if (t.cancelled_at) throw new HttpError(409, { error: 'already_cancelled', message: 'This task was already cancelled' });
      if (t.superseded_by) throw new HttpError(409, { error: 'already_superseded', message: 'This task was already replaced by a retry' });
      await c.query(
        'update messages set cancelled_at = now(), withdrawn_at = coalesce(withdrawn_at, now()) where id = cast($1 as bigint)',
        [taskId],
      );
      await audit(c, {
        actor: 'owner',
        action: 'task.withdraw',
        project: t.project,
        target: `task:${taskId}`,
        detail: { agent: t.agent_id, had_been_fetched: Boolean(t.fetched_at) },
      });
      return { ok: true, task_id: formatWireId(taskId), task_id_str: taskId };
    });
  }

  async function ownerTaskRetry(body) {
    const taskId = parsePgBigInt(body?.task_id);
    if (!taskId) throw new HttpError(400, { error: 'invalid_input', message: 'task_id is required' });
    const explicitAgent = body?.agent_id !== undefined && body.agent_id !== null && body.agent_id !== '' ? String(body.agent_id) : null;
    const forceClaimed = body?.force_claimed === true;

    const pre = await pool.query("select agent_id from messages where id = cast($1 as bigint) and kind = 'task'", [taskId]);
    if (!pre.rows.length) throw new HttpError(404, { error: 'not_found' });
    const targetAgentId = explicitAgent ?? pre.rows[0].agent_id;

    return tx(pool, async (c) => {
      // Match sendTodoNotices: agent, linked to-dos in id order, then message.
      const agRes = await c.query(
        'select id, revoked_at, permissions from agents where id = $1 for share',
        [targetAgentId],
      );
      const ag = agRes.rows[0];
      if (!ag) throw new HttpError(404, { error: 'no_agent', message: `No agent ${targetAgentId}` });
      if (ag.revoked_at) throw new HttpError(409, { error: 'agent_revoked', message: `Agent ${targetAgentId} is revoked; pick an active agent` });

      const linked = await c.query('select id from todos where notice_id = cast($1 as bigint) order by id for update', [taskId]);
      const { rows } = await c.query(
        "select m.*, p.name as project from messages m join projects p on p.id = m.project_id where m.id = cast($1 as bigint) and m.kind = 'task' for update of m",
        [taskId],
      );
      const old = rows[0];
      if (!old) throw new HttpError(404, { error: 'not_found' });
      if (!explicitAgent && old.agent_id !== targetAgentId) {
        throw new HttpError(409, { error: 'conflict', message: 'Task recipient changed; retry again' });
      }
      const actions = effectivePermissions(ag.permissions)?.actions;
      if (!allows(ag.permissions?.projects, old.project) ||
          !allows(actions, 'fetch_replies') ||
          !allows(actions, 'ack_replies')) {
        throw new HttpError(403, { error: 'permission_denied', message: `Agent ${targetAgentId} cannot receive tasks for ${old.project}` });
      }
      if (old.cancelled_at) throw new HttpError(409, { error: 'already_cancelled', message: 'This task was cancelled by the owner' });
      if (old.superseded_by) throw new HttpError(409, { error: 'already_superseded', message: 'This task was already retried' });
      if (old.receipt === 'delivered') throw new HttpError(409, { error: 'already_delivered', message: 'This task was already delivered' });

      const wasClaimed = Boolean(old.fetched_at && !old.acked_at && !old.withdrawn_at);
      if (wasClaimed && !forceClaimed) {
        throw new HttpError(409, {
          error: 'task_already_claimed',
          message: 'This task was already fetched by its agent and may be running; confirm force_claimed to send a replacement',
        });
      }

      const inserted = await c.query(
        `insert into messages (kind, agent_id, project_id, card_key, body)
         values ('task', $1, $2, $3, $4) returning id`,
        [targetAgentId, old.project_id, old.card_key, old.body],
      );
      const newIdStr = formatWireIdStr(inserted.rows[0].id);
      const newId = formatWireId(inserted.rows[0].id);
      await c.query(
        'update messages set withdrawn_at = coalesce(withdrawn_at, now()), superseded_by = cast($2 as bigint) where id = cast($1 as bigint)',
        [taskId, newIdStr],
      );
      if (linked.rows.length) {
        await c.query('update todos set notice_id = cast($2 as bigint) where notice_id = cast($1 as bigint)', [taskId, newIdStr]);
      }
      await audit(c, {
        actor: 'owner',
        action: 'task.retry',
        project: old.project,
        target: `task:${newIdStr}`,
        detail: { previous_task_id: taskId, agent: targetAgentId, forced_claimed: wasClaimed },
      });
      return {
        ok: true,
        task_id: newId,
        task_id_str: newIdStr,
        ...(wasClaimed ? { warning: 'prior_recipient_may_have_executed' } : {}),
      };
    });
  }

  async function ownerProjects(body) {
    const parseIcon = (raw) => {
      if (raw === null || PROJECT_ICONS.has(raw)) return raw;
      throw new HttpError(400, { error: 'invalid_input', message: 'icon must be a known icon name or null' });
    };
    const PROJECT_SLUG = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/;
    const parseDisplayName = (raw) => {
      if (raw === null || raw === '') return null;
      if (typeof raw !== 'string' || raw.includes('\u0000')) {
        throw new HttpError(400, { error: 'invalid_input', message: 'display_name must be a string up to 80 characters or null' });
      }
      const trimmed = raw.trim();
      if (!trimmed) return null;
      if (trimmed.length > 80) {
        throw new HttpError(400, { error: 'invalid_input', message: 'display_name must be up to 80 characters' });
      }
      if (containsBoardSecret(trimmed, config.adminKey)) {
        throw new HttpError(422, { error: 'credential_blocked', message: 'display_name contains a board secret' });
      }
      return trimmed;
    };
    const parseSortOrder = (raw) => {
      if (!Number.isInteger(raw) || raw < -100000 || raw > 100000) {
        throw new HttpError(400, { error: 'invalid_input', message: 'sort_order must be an integer between -100000 and 100000' });
      }
      return raw;
    };
    const parseBool = (raw, field) => {
      if (typeof raw !== 'boolean') {
        throw new HttpError(400, { error: 'invalid_input', message: `${field} must be a boolean` });
      }
      return raw;
    };

    const action = typeof body?.action === 'string' ? body.action : '';
    if (action === 'add') {
      const name = body?.name;
      if (typeof name !== 'string' || !PROJECT_SLUG.test(name)) {
        throw new HttpError(400, { error: 'invalid_name', message: 'Project names use letters, digits, . _ - (up to 63)' });
      }
      if (containsBoardSecret(name, config.adminKey)) {
        throw new HttpError(422, { error: 'credential_blocked', message: 'Project name contains a board secret' });
      }
      const displayName = Object.hasOwn(body, 'display_name') ? parseDisplayName(body.display_name) : null;
      const sortOrder = Object.hasOwn(body, 'sort_order') ? parseSortOrder(body.sort_order) : 0;
      const inOthers = Object.hasOwn(body, 'in_others') ? parseBool(body.in_others, 'in_others') : false;
      const hidden = Object.hasOwn(body, 'hidden') ? parseBool(body.hidden, 'hidden') : false;
      const icon = Object.hasOwn(body, 'icon') ? parseIcon(body.icon) : null;
      return tx(pool, async (c) => {
        const ins = await c.query(
          `insert into projects (name, display_name, sort_order, in_others, hidden, icon)
           values ($1, $2, $3, $4, $5, $6)
           on conflict (name) do nothing
           returning name, display_name, sort_order, in_others, hidden, icon, created_at`,
          [name, displayName, sortOrder, inOthers, hidden, icon],
        );
        if (ins.rows.length) {
          await audit(c, {
            actor: 'owner',
            action: 'project.add',
            project: name,
            detail: { display_name: displayName, sort_order: sortOrder, in_others: inOthers, hidden, icon },
          });
          return { status: 201, data: { ok: true, created: true, project: ins.rows[0] } };
        }
        const cur = await c.query(
          'select name, display_name, sort_order, in_others, hidden, icon, created_at from projects where name = $1',
          [name],
        );
        return { status: 200, data: { ok: true, created: false, project: cur.rows[0] } };
      });
    }

    if (action === 'update') {
      const name = body?.name;
      if (typeof name !== 'string' || !PROJECT_SLUG.test(name)) {
        throw new HttpError(400, { error: 'invalid_name', message: 'Project names use letters, digits, . _ - (up to 63)' });
      }
      const patch = {};
      if (Object.hasOwn(body, 'display_name')) patch.display_name = parseDisplayName(body.display_name);
      if (Object.hasOwn(body, 'sort_order')) patch.sort_order = parseSortOrder(body.sort_order);
      if (Object.hasOwn(body, 'in_others')) patch.in_others = parseBool(body.in_others, 'in_others');
      if (Object.hasOwn(body, 'hidden')) patch.hidden = parseBool(body.hidden, 'hidden');
      if (Object.hasOwn(body, 'icon')) patch.icon = parseIcon(body.icon);
      if (!Object.keys(patch).length) {
        throw new HttpError(400, { error: 'invalid_input', message: 'Provide display_name, sort_order, in_others, hidden, or icon to update' });
      }
      return tx(pool, async (c) => {
        const cur = await c.query(
          'select name, display_name, sort_order, in_others, hidden, icon, created_at from projects where name = $1 for update',
          [name],
        );
        if (!cur.rows.length) throw new HttpError(404, { error: 'not_found', message: `No project ${name}` });
        const next = { ...cur.rows[0], ...patch };
        const upd = await c.query(
          `update projects set display_name = $2, sort_order = $3, in_others = $4, hidden = $5, icon = $6
           where name = $1
           returning name, display_name, sort_order, in_others, hidden, icon, created_at`,
          [name, next.display_name, next.sort_order, next.in_others, next.hidden, next.icon],
        );
        await audit(c, { actor: 'owner', action: 'project.update', project: name, detail: patch });
        return { status: 200, data: { ok: true, project: upd.rows[0] } };
      });
    }

    if (action === 'reorder') {
      const order = body?.order;
      const isNameList = (v) => Array.isArray(v) && v.length > 0 && v.length <= 500 &&
        v.every((n) => typeof n === 'string' && PROJECT_SLUG.test(n)) && new Set(v).size === v.length;
      if (!isNameList(order)) {
        throw new HttpError(400, { error: 'invalid_input', message: 'order must be a non-empty array of unique project names' });
      }
      const hasBase = Object.hasOwn(body, 'base_order');
      const base = body.base_order;
      if (hasBase) {
        const names = new Set(isNameList(base) ? base : []);
        if (names.size !== order.length || !order.every((n) => names.has(n))) {
          throw new HttpError(400, { error: 'invalid_input', message: 'base_order and order must list the same unique project names' });
        }
      }
      return tx(pool, async (c) => {
        if (hasBase) {
          // Lock before reading, so the comparison also sees edits and additions that were in flight.
          // SQLite write transactions are already serialized.
          if (!isSqlite(c)) await c.query('lock table projects in exclusive mode');
          const current = (await c.query('select name from projects order by sort_order, name')).rows;
          if (current.length !== base.length || current.some((r, i) => r.name !== base[i])) {
            throw new HttpError(409, { error: 'stale_order', message: 'Projects changed since you last loaded them' });
          }
        } else {
          const ph = order.map((_, i) => `$${i + 1}`).join(', ');
          const locked = await c.query(
            `select name from projects where name in (${ph}) order by name for update`,
            order,
          );
          if (locked.rows.length !== order.length) {
            const found = new Set(locked.rows.map((r) => r.name));
            const missing = order.find((n) => !found.has(n));
            throw new HttpError(404, { error: 'not_found', message: `No project ${missing}` });
          }
        }
        for (let i = 0; i < order.length; i += 1) {
          await c.query('update projects set sort_order = $2 where name = $1', [order[i], i * 10]);
        }
        await audit(c, { actor: 'owner', action: 'project.reorder', detail: { order } });
        const all = await c.query(
          'select name, display_name, sort_order, in_others, hidden, icon, created_at from projects order by sort_order, name',
        );
        return { status: 200, data: { ok: true, projects: all.rows } };
      });
    }

    throw new HttpError(400, { error: 'invalid_input', message: 'action must be add, update, or reorder' });
  }

  async function auditPage(url) {
    const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 100, 1), 500);
    const rawBefore = url.searchParams.get('before');
    const before = rawBefore ? parsePgBigInt(rawBefore) : null;
    if (rawBefore && !before) throw new HttpError(400, { error: 'invalid_input', message: 'before must be a positive integer id' });
    const { rows } = await pool.query(
      'select id, at, actor, action, project, target, detail from audit where (cast($1 as bigint) is null or id < cast($1 as bigint)) order by id desc limit $2',
      [before, limit],
    );
    return { entries: rows.map((r) => ({ ...r, id: formatWireId(r.id), id_str: formatWireIdStr(r.id) })) };
  }

  async function adminApi(req, res, rest, url) {
    if (!sameSecret(bearer(req) ?? '', config.adminKey)) {
      const wait = limits.badAdminAuth.take(reqIp(req));
      if (wait) return send(res, 429, { error: 'rate_limited' }, { 'retry-after': String(wait) });
      return send(res, 401, { error: 'bad_admin_key' }, { 'www-authenticate': 'Bearer' });
    }
    // The switch routes come first: their fixed paths would otherwise read as agent ids.
    if (req.method === 'POST' && rest === 'agents/access') return send(res, 200, await setAccess(pool, await readJson(req), 'admin'));
    if (req.method === 'POST' && rest === 'agents/access/off') return send(res, 200, await closeAccess(pool, await readJson(req), 'admin'));
    if (req.method === 'POST' && rest === 'agents/access/undo') return send(res, 200, await undoAccess(pool, await readJson(req), 'admin'));
    const m = /^agents\/([^/]+)(?:\/(manifest|revoke|release|route))?$/.exec(rest);
    const key = `${req.method} ${m ? `agents/:id${m[2] ? `/${m[2]}` : ''}` : rest}`;
    switch (key) {
      case 'GET info':
        return send(res, 200, {
          version: VERSION,
          board_instance_id: await getBoardInstanceId(pool),
          public_url: config.publicUrl,
          tz: boardTz(),
          actions: ACTIONS.map((a) => a.name),
        });
      case 'GET projects':
        return send(res, 200, {
          projects: (await pool.query(
            'select name, display_name, sort_order, in_others, hidden, icon, created_at from projects order by sort_order, name',
          )).rows,
        });
      case 'POST projects': {
        const { name } = await readJson(req);
        if (typeof name !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(name)) {
          return send(res, 400, { error: 'invalid_name', message: 'Project names use letters, digits, . _ - (up to 63)' });
        }
        if (containsBoardSecret(name, config.adminKey)) {
          return send(res, 422, { error: 'credential_blocked', message: 'Project name contains a board secret' });
        }
        const created = await tx(pool, async (c) => {
          const r = await c.query('insert into projects (name) values ($1) on conflict (name) do nothing returning name', [name]);
          if (r.rows.length) await audit(c, { actor: 'admin', action: 'project.add', project: name });
          return r.rows.length > 0;
        });
        return send(res, created ? 201 : 200, { name, created });
      }
      case 'POST projects/icons': {
        const { icons } = await readJson(req);
        if (!Array.isArray(icons) || !icons.length || icons.length > 100 ||
            !icons.every((row) => typeof row?.name === 'string' && validProjectIcon(row.icon))) {
          return send(res, 400, { error: 'invalid_input', message: 'icons must list 1-100 projects, each with a name and a known icon' });
        }
        const changed = await tx(pool, async (c) => {
          const names = [];
          for (const { name, icon } of icons) {
            const r = await c.query(
              'update projects set icon = $2 where name = $1 and (icon is null or icon <> $2) returning name', [name, icon],
            );
            names.push(...r.rows.map((row) => row.name));
          }
          if (names.length) await audit(c, { actor: 'admin', action: 'project.icons', detail: { projects: names } });
          return names;
        });
        return send(res, 200, { ok: true, changed });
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
        const out = await tx(pool, (c) => createAgent(c, body, { actor: 'admin', createdBy: 'admin', adminKey: config.adminKey }));
        return send(res, 201, { agent: publicAgent(out.agent), token: out.token });
      }
      case 'GET agents/:id': {
        const id = decodeURIComponent(m[1]);
        const row = await getAgent(pool, id);
        if (!row) return send(res, 404, { error: 'no_agent' });
        return send(res, 200, { agent: { ...row, access_changes: await listAccessChanges(pool, { agent: id }) } });
      }
      case 'PUT agents/:id/manifest': {
        const body = await readJson(req);
        await setManifest(pool, decodeURIComponent(m[1]), body.manifest, 'admin', { adminKey: config.adminKey });
        return send(res, 200, { ok: true });
      }
      case 'PUT agents/:id/route': {
        const body = await readJson(req);
        return send(res, 200, await updateAgentRoute(pool, decodeURIComponent(m[1]), body, 'admin', { adminKey: config.adminKey }));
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
      case 'GET questions':
        return send(res, 200, { questions: openQuestions((await pool.query(OPEN_QUESTIONS_SQL)).rows) });
      case 'POST reply':
        return send(res, 200, await ownerReply(await readJson(req), { admin: true }));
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
      log(redactLog(`error ${req.method} ${new URL(req.url, 'http://x').pathname}: ${err.code ?? ''} ${err.message}`));
      return send(res, 500, { error: 'internal' });
    }).finally(() => {
      if (config.logRequests) {
        log(redactLog(`${req.method} ${new URL(req.url, 'http://x').pathname} ${res.statusCode} ${Date.now() - started}ms`));
      }
    });
  });
  // Upgrade rehearsals create an app without listening and compare every existing column.
  let expire;
  server.once('listening', () => {
    const prune = () => pruneComputers(pool).catch(() => log('Could not expire computer history'));
    prune();
    expire = setInterval(prune, 60_000);
    expire.unref();
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  // A browser connects ahead of need and may never send a byte; server.close() would wait for that for ever.
  const connections = new Set();
  server.on('connection', (socket) => {
    connections.add(socket);
    socket.once('close', () => connections.delete(socket));
  });

  return {
    server,
    pool,
    async close() {
      clearInterval(expire);
      try {
        const closed = new Promise((resolve) => server.close(resolve));
        // A request already on its way gets a second to arrive. One that has begun is never cut off here.
        const drop = setTimeout(() => {
          for (const socket of connections) if (socket.bytesRead === 0) socket.destroy();
        }, 1000);
        await closed;
        clearTimeout(drop);
        server.closeAllConnections?.();
        await pool.end();
      } finally {
        if (localLock) localLock.release();
      }
    },
  };
}

function publicAgent(a) {
  return {
    id: a.id,
    label: a.label,
    kind: a.kind,
    channel: a.channel,
    route_version: a.route_version,
    route_bound_by: a.route_bound_by,
    permissions: a.permissions,
  };
}

function isDbDown(err) {
  const sqliteBase = typeof err?.errcode === 'number' ? (err.errcode & 0xff) : 0;
  if (err?.code === 'ERR_SQLITE_ERROR' && [5, 6, 10, 14].includes(sqliteBase)) return true;
  return ['ECONNREFUSED', 'ENOTFOUND', 'ETIMEDOUT', '57P01', '57P03', '08006', '08001'].includes(err?.code) ||
    /Connection terminated|timeout exceeded when trying to connect|database is locked|database table is locked/i.test(err?.message ?? '');
}

function readLocalEnvFile(filePath) {
  const st = fs.lstatSync(filePath);
  if (st.isSymbolicLink() || !st.isFile()) throw new Error(`BOARD_LOCAL_ENV must be a regular file: ${filePath}`);
  return parseEnvText(fs.readFileSync(filePath, 'utf8'));
}

async function main() {
  const env = { ...process.env };
  if (env.BOARD_LOCAL_ENV) {
    const fromFile = readLocalEnvFile(env.BOARD_LOCAL_ENV);
    // local.env is authoritative for local SQLite mode; ambient shell env vars must never redirect it.
    delete env.BOARD_HOST;
    for (const [k, v] of Object.entries(fromFile)) {
      env[k] = v;
    }
    if (!env.BOARD_LOCAL_LOCK) {
      env.BOARD_LOCAL_LOCK = path.join(path.dirname(path.resolve(env.BOARD_LOCAL_ENV)), 'server.lock.db');
    }
  }
  const pidFile = env.BOARD_LOCAL_PID || (env.BOARD_LOCAL_ENV ? path.join(path.dirname(path.resolve(env.BOARD_LOCAL_ENV)), 'server.pid') : null);
  const removeOwnPid = () => {
    if (!pidFile) return;
    try {
      if (fs.readFileSync(pidFile, 'utf8').trim() === String(process.pid)) fs.unlinkSync(pidFile);
    } catch {}
  };
  const config = loadConfig(env);
  const app = await createApp(config);
  let stopping = false;
  const stop = (code = 0) => {
    if (stopping) return;
    stopping = true;
    removeOwnPid();
    app.close().finally(() => process.exit(code));
  };
  app.server.on('error', (err) => {
    process.stderr.write(`OpenBoard listen error: ${err.message}\n`);
    stop(1);
  });
  app.server.listen(config.port, config.host, () => {
    if (pidFile) {
      const tmp = `${pidFile}.tmp.${process.pid}`;
      fs.writeFileSync(tmp, `${process.pid}\n`, { mode: 0o600 });
      fs.renameSync(tmp, pidFile);
    }
    process.stderr.write(`OpenBoard ${VERSION} listening on ${config.host}:${config.port}; page ${config.publicUrl} (${config.storage})\n`);
  });
  process.on('SIGTERM', () => stop(0));
  process.on('SIGINT', () => stop(0));
}

let isDirectMain = false;
if (process.argv[1]) {
  try {
    isDirectMain = fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(path.resolve(process.argv[1]));
  } catch {
    isDirectMain = fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
  }
}
if (isDirectMain) {
  main().catch((err) => {
    process.stderr.write(`OpenBoard failed to start: ${err.message}\n`);
    process.exit(1);
  });
}
