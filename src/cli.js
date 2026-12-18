#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePgBigInt } from './ids.js';
import {
  agentsDir, beginEntry, boardHome, defaultEntryPath, entryBlock, finishEntry, insertBlock, machineName, manifestPath,
  mask, newManifest, readManifest, readToken, scanForId, scanForToken, step, tokenPath, undoManifest, writeStandalone,
  writeToken,
} from './install.js';

// The Node half of `board`. bin/board handles setup, uninstall and the environment check, then hands
// everything else to this file (on the host, or inside the app image).
const AGENT_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const DEEP_FILES = ['.claude.json', '.claude/settings.json', '.claude/settings.local.json', '.claude/CLAUDE.md',
  '.codex/config.toml', '.codex/AGENTS.md', '.gemini/settings.json', '.cursor/mcp.json'];

class CliError extends Error {
  constructor(code, message) {
    super(message);
    this.exitCode = code;
  }
}

const out = (text = '') => process.stdout.write(`${text}\n`);
const err = (text) => process.stderr.write(`${text}\n`);
const json = (value) => out(JSON.stringify(value, null, 2));

export function parseArgs(argv) {
  const pos = [];
  const flags = {};
  const multi = new Set(['option', 'step']);
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--') {
      pos.push(...argv.slice(i + 1));
      break;
    }
    if (!a.startsWith('--')) {
      pos.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    const name = a.slice(2, eq > 0 ? eq : undefined);
    let value = true;
    if (eq > 0) value = a.slice(eq + 1);
    else if (!['json', 'force', 'local', 'deep', 'help', 'look', 'clear-options', 'clear-steps'].includes(name)) {
      if (i + 1 >= argv.length) throw new CliError(2, `--${name} needs a value`);
      value = argv[++i];
    }
    if (multi.has(name)) (flags[name] ??= []).push(value);
    else flags[name] = value;
  }
  return { pos, flags };
}

function parseDotenv(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return {};
  }
  const env = {};
  for (const line of text.split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return env;
}

export function settings(env = process.env) {
  const root = env.BOARD_ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const dotenv = parseDotenv(path.join(root, '.env'));
  const publicUrl = (env.BOARD_PUBLIC_URL || dotenv.BOARD_PUBLIC_URL || `http://127.0.0.1:${dotenv.BOARD_PORT || 8080}`).replace(/\/+$/, '');
  // BOARD_LOCAL_URL is set by bin/board when the CLI runs inside the app image: there, 127.0.0.1 is the container.
  const localUrl = env.BOARD_LOCAL_URL ? env.BOARD_LOCAL_URL.replace(/\/+$/, '') : null;
  return {
    root,
    publicUrl,
    localUrl,
    url: (env.BOARD_URL || localUrl || publicUrl).replace(/\/+$/, ''),
    adminKey: env.BOARD_ADMIN_KEY || dotenv.BOARD_ADMIN_KEY || null,
    home: boardHome(env),
    env,
  };
}

// A board address meant for this machine, made reachable from where the CLI runs.
function reach(s, url) {
  const clean = String(url).replace(/\/+$/, '');
  if (!s.localUrl) return clean;
  try {
    if (['127.0.0.1', 'localhost', '[::1]'].includes(new URL(clean).hostname)) return s.localUrl;
  } catch { /* not a URL; leave it to fetch to complain */ }
  return clean;
}

// An agent that joined from elsewhere keeps its board's address in its manifest.
function forAgent(s, id) {
  if (!id || s.env.BOARD_URL) return s;
  const m = readManifest(s.home, id);
  return m?.board_url ? { ...s, url: reach(s, m.board_url) } : s;
}

async function call(s, method, pathname, { token, admin = false, body } = {}) {
  const headers = {};
  if (admin) {
    if (!s.adminKey) throw new CliError(2, `No admin key. Run this from the board checkout after "./bin/board setup" (it reads ${path.join(s.root, '.env')}), or set BOARD_ADMIN_KEY.`);
    headers.authorization = `Bearer ${s.adminKey}`;
  } else if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res;
  try {
    res = await fetch(s.url + pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (e) {
    throw new CliError(2, `Cannot reach the board at ${s.url} (${e.cause?.code ?? e.message}). Is it running? Check with: docker compose ps`);
  }
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function admin(s, method, pathname, body) {
  const r = await call(s, method, pathname, { admin: true, body });
  if (r.status === 401) throw new CliError(2, 'The board refused the admin key in .env. Is this the right checkout?');
  return r;
}

function must(r, what) {
  if (r.status >= 200 && r.status < 300) return r.data;
  throw new CliError(1, `${what} failed (${r.status}): ${r.data.message ?? r.data.error ?? 'no detail'}`);
}

function agentToken(s, id) {
  if (!id) throw new CliError(2, 'Say which agent you are: --as <id> (or set BOARD_AGENT)');
  try {
    return readToken(s.home, id);
  } catch {
    throw new CliError(2, `No token file for ${id} at ${tokenPath(s.home, id)}`);
  }
}

// Agent actions print the board's JSON answer. Exit 0 when adopted or read, 1 when refused.
async function action(s, id, name, input) {
  const r = await call(forAgent(s, id), 'POST', `/api/v1/${name}`, { token: agentToken(s, id), body: input });
  json(r.data);
  if (r.status === 200) return 0;
  return r.status === 429 || r.status >= 500 ? 2 : 1;
}

function fingerprint(token) {
  return `${token.slice(0, 8)}…`;
}

function entryLines(s, id, publicUrl) {
  const cli = `${path.join(s.root, 'bin', 'board')} --as ${id}`;
  return [
    '## Workboard',
    '',
    `You are agent \`${id}\` on the Workboard at ${publicUrl}.`,
    `Your token is in ${tokenPath(s.home, id)} (mode 0600). Never print, paste or commit it.`,
    '',
    'Use the CLI; it reads the token for you and prints JSON:',
    `- \`${cli} projects\` lists your projects.`,
    `- \`${cli} cards [<project>]\` lists cards with their write_base.`,
    `- \`${cli} card read <project> <key>\` reads one card.`,
    `- \`${cli} card write <project> <key> --base <write_base|new> [--title ..] [--state todo|doing|queued|waiting|you|stopped|done] [--body ..] [--ask ..] [--suggest ..] [--option ..] [--step ..] [--due ..] [--look] [--preview-url ..]\` writes it. Pass the write_base you read; \`new\` creates. A "stale-base" refusal means: read again, merge, retry.`,
    `- \`${cli} ask <project> "<question>" [--card <key>] [--option <answer>]\` asks the owner.`,
    `- \`${cli} replies\` fetches owner replies; after handling one, \`${cli} ack <reply_id>\`.`,
    '',
    'Your channel is pull: nobody wakes you. Run `replies` when you start work and while you wait for an answer.',
    `The same seven actions are at POST ${publicUrl}/api/v1/<action> and over MCP at ${publicUrl}/mcp (header Authorization: Bearer <token>).`,
  ];
}

// contract 5.1: each step is written to the manifest before it happens.
async function installAgent(s, id, opts, register) {
  if (!AGENT_ID.test(id) || id.length < 2 || id.length > 48) {
    throw new CliError(2, 'id must be 2-48 characters: lowercase letters and digits, single dashes between them');
  }
  if (readManifest(s.home, id)) throw new CliError(1, `${id} is already installed on this machine (${manifestPath(s.home, id)}). Remove it first.`);
  if (opts.entry === true) throw new CliError(2, '--entry needs a file path');
  const manifest = newManifest(id, s.env);
  if (opts.boardUrl) manifest.board_url = opts.boardUrl;
  const site = beginEntry(s.home, manifest, { type: 'site_agent_row', target: `agents/${id}` });
  let registered;
  try {
    registered = await register();
  } catch (e) {
    fs.unlinkSync(manifestPath(s.home, id));
    throw e;
  }
  finishEntry(s.home, manifest, site);
  const { token, publicUrl, saveManifest: saveRemote } = registered;
  try {
    const block = entryBlock(id, entryLines(s, id, publicUrl));
    if (opts.entry) {
      const file = path.resolve(opts.entry);
      step(s.home, manifest, { type: 'marker_block', path: file, marker: `wb-agent:${id}` }, () => insertBlock(file, id, block));
    } else {
      const file = defaultEntryPath(s.home, id);
      step(s.home, manifest, { type: 'file_created', path: file }, () => writeStandalone(file, block));
    }
    step(s.home, manifest, { type: 'secret_ref', path: tokenPath(s.home, id), key: null }, () => {
      writeToken(s.home, id, token);
    });
    const projects = await call(s, 'POST', '/api/v1/list_projects', { token, body: {} });
    if (projects.status !== 200) throw new Error(`smoke test list_projects answered ${projects.status}`);
    const first = projects.data.projects[0]?.name;
    if (first) {
      const read = await call(s, 'POST', '/api/v1/read_card', { token, body: { project: first, key: 'wb-smoke-check' } });
      if (read.status !== 200) throw new Error(`smoke test read_card answered ${read.status}`);
    }
    await saveRemote(manifest);
  } catch (e) {
    throw new CliError(1, `Adding ${id} stopped: ${e.message}. Undo what was done with: ${path.join(s.root, 'bin', 'board')} agent remove ${id}`);
  }
  const entry = manifest.entries.find((e) => e.type === 'marker_block' || e.type === 'file_created');
  out(`Agent ${id} added.`);
  out(`Token ${fingerprint(token)} saved to ${tokenPath(s.home, id)} (0600); it is not shown anywhere else.`);
  out(`Instructions written to ${entry.path}${entry.type === 'file_created' ? ' (point your agent at this file)' : ''}.`);
  out(`Manifest: ${manifestPath(s.home, id)}`);
  out(`Uninstall: ${path.join(s.root, 'bin', 'board')} agent remove ${id}`);
  return 0;
}

function permissionsFrom(flags) {
  const list = (v) => (v === undefined ? '*' : String(v).split(',').map((x) => x.trim()).filter(Boolean));
  return { v: 1, projects: list(flags.projects), actions: list(flags.actions) };
}

function routeFrom(flags) {
  if (flags.route === undefined) return null;
  try {
    return JSON.parse(flags.route);
  } catch {
    throw new CliError(2, '--route must be JSON');
  }
}

async function agentAdd(s, id, flags) {
  if (!flags.kind || flags.kind === true) throw new CliError(2, 'usage: board agent add <id> --kind <kind> [--channel pull] [--entry <file>]');
  const info = must(await admin(s, 'GET', '/admin/info'), 'Reading the board settings');
  return installAgent(s, id, flags, async () => {
    const r = await admin(s, 'POST', '/admin/agents', {
      id, kind: flags.kind, channel: flags.channel ?? 'pull', route: routeFrom(flags), label: flags.label,
      permissions: permissionsFrom(flags),
    });
    const data = must(r, 'Registering the agent');
    return {
      token: data.token,
      publicUrl: info.public_url,
      saveManifest: async (m) => must(await admin(s, 'PUT', `/admin/agents/${id}/manifest`, { manifest: m }), 'Saving the manifest'),
    };
  });
}

async function join(s, flags) {
  for (const f of ['code', 'id', 'kind']) {
    if (!flags[f] || flags[f] === true) throw new CliError(2, 'usage: board join --code <invite> --id <id> --kind <kind> [--channel pull] [--url <board url>] [--entry <file>]');
  }
  let boardUrl;
  if (flags.url) {
    boardUrl = String(flags.url).replace(/\/+$/, '');
    s = { ...s, url: reach(s, boardUrl), publicUrl: boardUrl };
  }
  return installAgent(s, flags.id, { ...flags, boardUrl }, async () => {
    const r = await call(s, 'POST', '/api/v1/join', {
      body: { code: flags.code, id: flags.id, kind: flags.kind, channel: flags.channel ?? 'pull', route: routeFrom(flags), label: flags.label },
    });
    const data = must(r, 'Joining with the invitation');
    return {
      token: data.token,
      publicUrl: s.publicUrl,
      saveManifest: async (m) => must(await call(s, 'PUT', '/api/v1/me/manifest', { token: data.token, body: { manifest: m } }), 'Saving the manifest'),
    };
  });
}

// contract 5.2, in order. Every step can run again after an interruption.
function checkId(id, usage) {
  if (typeof id !== 'string' || !AGENT_ID.test(id) || id.length < 2 || id.length > 48) throw new CliError(2, usage);
  return id;
}

async function agentRemove(s, id, flags) {
  checkId(id, 'usage: board agent remove <id> [--force] [--local]');
  let serverManifest = null;
  let tokenState;
  if (flags.local && fs.existsSync(tokenPath(s.home, id))) {
    const probe = await call(forAgent(s, id), 'POST', '/api/v1/list_projects', { token: agentToken(s, id), body: {} });
    tokenState = probe.status === 401 ? 'revoked' : 'live';
    out(tokenState === 'revoked'
      ? '1. The board already refuses this token (401).'
      : `1. WARNING: the board still accepts this token. The board's owner must run: board agent remove ${id}`);
  }
  if (!flags.local) {
    const revoked = await admin(s, 'POST', `/admin/agents/${id}/revoke`, {});
    if (revoked.status === 404) {
      out(`1. ${id} is not on the board; nothing to revoke.`);
    } else {
      must(revoked, 'Revoking the token');
      out(`1. Token revoked at ${revoked.data.revoked_at}.`);
      if (fs.existsSync(tokenPath(s.home, id))) {
        const probe = await call(s, 'POST', '/api/v1/list_projects', { token: agentToken(s, id), body: {} });
        if (probe.status !== 401) throw new CliError(1, `The revoked token still answered ${probe.status}; stopping before anything else.`);
        out('   Checked: the token now gets 401.');
      }
      const released = must(await admin(s, 'POST', `/admin/agents/${id}/release`, {}), 'Releasing its messages and cards');
      out(`2. Open questions withdrawn: ${released.withdrawn_questions}.`);
      out(`3. Unread owner replies kept for the owner to check: ${released.replies_returned}.`);
      out(`4. Unfinished cards handed back to the project owner: ${released.cards_handed_back}.`);
      serverManifest = must(await admin(s, 'GET', `/admin/agents/${id}`), 'Reading the agent').agent.manifest;
    }
  }
  // Only the manifest this machine wrote is ever undone. The board's copy is for reading: an agent can write it.
  const manifest = readManifest(s.home, id);
  const touched = [];
  if (manifest) {
    const undone = undoManifest(s.home, manifest, { force: Boolean(flags.force) });
    for (const step of undone.steps) {
      if (step.path) touched.push(step.path);
      out(`5. Undo #${step.seq} ${step.type}${step.path ? ` ${step.path}` : ''}: ${step.note}`);
    }
    if (!undone.ok) throw new CliError(1, 'Stopped: fix the entry above by hand or rerun with --force, then run this command again.');
    out('6. Local manifest removed.');
  } else if (serverManifest?.entries?.length && serverManifest.machine !== machineName(s.env)) {
    out(`5. ${id} was installed on ${serverManifest.machine}, not here. Run there: ./bin/board agent remove ${id} --local`);
  } else {
    out('5. No install record on this machine.');
  }
  out('7. Residue check:');
  return doctor(s, id, { ...flags, tokenState, extraPaths: touched });
}

async function leave(s, id, flags) {
  checkId(id, 'usage: board leave --as <id>');
  const token = agentToken(s, id);
  const r = await call(forAgent(s, id), 'POST', '/api/v1/me/leave', { token, body: {} });
  if (r.status === 200) out(`Left the board: token revoked, ${r.data.cards_handed_back} unfinished cards handed back.`);
  else if (r.status === 401) out('The token was already revoked.');
  else must(r, 'Leaving the board');
  return agentRemove(s, id, { ...flags, local: true });
}

// contract 5.4: exit 0 only on zero hits; 2 when a required source cannot be read.
async function doctor(s, id, flags = {}) {
  checkId(id, 'usage: board doctor <agent_id> [--deep]   (environment check: bin/board doctor)');
  const hits = [];
  const unreadable = [];
  let serverManifest = null;
  let tokenSha256 = null;
  if (!s.adminKey) {
    if (flags.tokenState === 'live') hits.push(`board: the token of ${id} still works`);
    else if (flags.tokenState !== 'revoked') unreadable.push('the board (no admin key on this machine)');
  } else {
    try {
      const r = await admin(s, 'GET', `/admin/agents/${id}`);
      if (r.status === 200) {
        const a = r.data.agent;
        serverManifest = a.manifest;
        tokenSha256 = a.token_sha256;
        if (!a.revoked_at) hits.push(`board: ${id} is registered and its token works`);
        if (a.unfinished_cards) hits.push(`board: ${a.unfinished_cards} unfinished cards still held by ${id}`);
        if (a.undelivered_replies) hits.push(`board: ${a.undelivered_replies} owner replies still queued for ${id}`);
        if (a.open_questions) hits.push(`board: ${a.open_questions} open questions from ${id}`);
      } else if (r.status !== 404) {
        unreadable.push(`the board (answered ${r.status})`);
      }
    } catch (e) {
      unreadable.push(`the board (${e.message})`);
    }
  }
  // Directories are walked only for the board home; every other path is read as a single file.
  const local = readManifest(s.home, id);
  const files = new Set(flags.extraPaths ?? []);
  for (const m of [local, serverManifest]) {
    if (m && m.machine && m.machine !== machineName(s.env)) continue;
    for (const e of m?.entries ?? []) if (typeof e.path === 'string' && path.isAbsolute(e.path)) files.add(e.path);
  }
  if (flags.deep) for (const f of DEEP_FILES) files.add(path.join(s.env.HOME || '', f));
  const paths = new Set([s.home, ...files]);
  for (const h of [...scanForId([s.home], id), ...scanForId([...files], id, { filesOnly: true })]) {
    hits.push(`file: ${h.path}${h.line ? `:${h.line}` : ''} (${h.why ?? 'mentions the id'})${h.excerpt ? `  ${h.excerpt}` : ''}`);
  }
  // A copy of the token in a file that does not name the agent (for example an MCP client config).
  if (tokenSha256) {
    for (const file of scanForToken([s.home, ...[...files].filter((f) => !fs.existsSync(f) || fs.lstatSync(f).isFile())], tokenSha256)) {
      hits.push(`file: ${file} (holds this agent's token)`);
    }
  }
  for (const h of hits) out(`   HIT ${h}`);
  for (const u of unreadable) out(`   CANNOT CHECK ${u}`);
  const code = hits.length ? 1 : unreadable.length ? 2 : 0;
  out(`   doctor ${id}: ${hits.length} hits, checked ${paths.size} paths${unreadable.length ? `, ${unreadable.length} sources unreadable` : ''} -> exit ${code}`);
  return code;
}

// Used by `board uninstall`: undo every agent installed on this machine, then look for leftover markers.
function uninstallAgents(s, flags) {
  let ok = true;
  const entryPaths = new Set();
  let names = [];
  try {
    names = fs.readdirSync(agentsDir(s.home)).filter((n) => /^wb-agent\..+\.manifest\.json$/.test(n));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  for (const name of names) {
    const id = name.slice('wb-agent.'.length, -'.manifest.json'.length);
    const manifest = readManifest(s.home, id);
    for (const e of manifest.entries) if (e.path) entryPaths.add(e.path);
    const undone = undoManifest(s.home, manifest, { force: Boolean(flags.force) });
    out(`agent ${id}: ${undone.ok ? 'undone' : 'NOT fully undone'}`);
    for (const step of undone.steps) if (!step.ok) out(`   ${step.path ?? step.type}: ${step.note}`);
    ok &&= undone.ok;
  }
  let leftovers = 0;
  for (const file of entryPaths) {
    let text = '';
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') continue;
      throw e;
    }
    if (text.includes('<!-- wb-agent:')) {
      leftovers += 1;
      out(`   marker block left in ${file}`);
    }
  }
  out(`agents undone: ${names.length}; entry files checked: ${entryPaths.size}; leftover markers: ${leftovers}`);
  return ok && !leftovers ? 0 : 1;
}

const HELP = `board: the workboard-core command line

Owner and setup (run in the board checkout):
  board setup [--port 8080] [--public-url URL] [--tz UTC]   write .env for docker compose
  board doctor                          check Docker, Compose, the port and the running board
  board init [--project NAME]           create the first project and print the owner login link
  board login-link                      print a fresh one-time owner login link
  board project add <name> | list
  board agent add <id> --kind <kind> [--channel pull|push-<name> --route JSON] [--label L]
                  [--entry FILE] [--projects a,b] [--actions x,y]
  board agent remove <id> [--force] [--local]
  board agent list [--json]
  board invite [--projects a,b] [--actions x,y] [--minutes 60]
  board questions [--json]              open questions from agents
  board reply QUESTION_ID "ANSWER" | --option CHOICE   answer as the owner (same as the page)
  board audit [--limit 50] [--before ID] [--json]
  board sessions revoke                 sign the owner out everywhere
  board doctor <agent_id> [--deep]      zero-residue check for one agent (exit 0 only on zero hits)
  board uninstall [--check]             remove agents, containers, volumes, images and files

Agents (--as <id>, or BOARD_AGENT):
  board join --code <invite> --id <id> --kind <kind> [--url URL] [--entry FILE]
  board whoami | projects | cards [PROJECT] [--state S]
  board card read PROJECT KEY
  board card write PROJECT KEY --base <write_base|new> [--title T] [--state S] [--body B | --body-file F]
                   [--ask Q] [--suggest S] [--option CHOICE]... [--clear-options]
                   [--step NAME[:todo|doing|done|stop]]... [--steps-json JSON] [--clear-steps]
                   [--due ISO8601] [--look | --look=false] [--preview-url HTTPS_URL]
  board ask PROJECT "QUESTION" [--card KEY] [--option ANSWER]...
  board replies [--after N] [--limit N]
  board ack REPLY_ID... [--status delivered|checking|failed] [--refusal TEXT]
  board leave --as <id>                 revoke your own token and undo your install

Exit codes: 0 done; 1 refused, failed or residue found; 2 usage error or the board cannot be reached.`;

export async function main(argv, env = process.env) {
  const { pos, flags } = parseArgs(argv);
  const s = settings(env);
  const as = flags.as ?? env.BOARD_AGENT ?? null;
  const [cmd, sub, ...rest] = pos;
  if (!cmd || flags.help || cmd === 'help') {
    out(HELP);
    return 0;
  }
  switch (cmd) {
    case 'init': {
      const projects = must(await admin(s, 'GET', '/admin/projects'), 'Listing projects').projects;
      const name = flags.project ?? (projects.length ? null : 'general');
      if (name) {
        const r = must(await admin(s, 'POST', '/admin/projects', { name }), 'Creating the project');
        out(r.created ? `Project ${name} created.` : `Project ${name} exists.`);
      }
      const link = must(await admin(s, 'POST', '/admin/login-links', {}), 'Making a login link');
      out(`Owner login link (works once, expires in ${link.minutes} minutes):`);
      out(link.url);
      return 0;
    }
    case 'login-link': {
      const link = must(await admin(s, 'POST', '/admin/login-links', {}), 'Making a login link');
      out(`Owner login link (works once, expires in ${link.minutes} minutes):`);
      out(link.url);
      return 0;
    }
    case 'project': {
      if (sub === 'add' && rest[0]) {
        const r = must(await admin(s, 'POST', '/admin/projects', { name: rest[0] }), 'Creating the project');
        out(r.created ? `Project ${rest[0]} created.` : `Project ${rest[0]} exists.`);
        return 0;
      }
      if (sub === 'list') {
        const r = must(await admin(s, 'GET', '/admin/projects'), 'Listing projects');
        if (flags.json) json(r.projects);
        else for (const p of r.projects) out(p.name);
        return 0;
      }
      throw new CliError(2, 'usage: board project add <name> | board project list');
    }
    case 'agent': {
      if (sub === 'add') return agentAdd(s, rest[0], flags);
      if (sub === 'remove') return agentRemove(s, rest[0], flags);
      if (sub === 'list') {
        const r = must(await admin(s, 'GET', '/admin/agents'), 'Listing agents');
        const rows = r.agents.map(({ id, label, kind, channel, revoked_at, last_seen_at }) => ({ id, label, kind, channel, revoked_at, last_seen_at }));
        if (flags.json) json(rows);
        else for (const a of rows) out(`${a.id}\t${a.kind}\t${a.channel}\t${a.revoked_at ? `revoked ${a.revoked_at}` : 'active'}\tlast seen ${a.last_seen_at ?? 'never'}`);
        return 0;
      }
      throw new CliError(2, 'usage: board agent add|remove|list');
    }
    case 'invite': {
      const minutes = flags.minutes === undefined ? 60 : Number(flags.minutes);
      const r = must(await admin(s, 'POST', '/admin/invites', { permissions: permissionsFrom(flags), minutes }), 'Creating the invitation');
      const info = must(await admin(s, 'GET', '/admin/info'), 'Reading the board settings');
      out(`Invitation (works once, expires in ${r.minutes} minutes). The joining agent runs, from its own copy of this repository:`);
      out(`./bin/board join --url ${info.public_url} --code ${r.code} --id <its-id> --kind <its-kind> [--entry <its instruction file>]`);
      return 0;
    }
    case 'join':
      return join(s, flags);
    case 'leave':
      return leave(s, as, flags);
    case 'doctor':
      return doctor(s, sub, flags);
    case 'audit': {
      const limit = flags.limit === undefined ? 50 : Number(flags.limit);
      if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
        throw new CliError(2, '--limit must be an integer from 1 to 500');
      }
      let qs = `limit=${limit}`;
      if (flags.before !== undefined) {
        const before = parsePgBigInt(String(flags.before));
        if (!before) throw new CliError(2, '--before must be a positive integer id');
        qs += `&before=${before}`;
      }
      const r = must(await admin(s, 'GET', `/admin/audit?${qs}`), 'Reading the audit log');
      if (flags.json) json(r.entries);
      else for (const e of r.entries) out(`${e.at}\t${e.actor}\t${e.action}\t${[e.project, e.target].filter(Boolean).join(' ')}`);
      return 0;
    }
    case 'sessions': {
      if (sub !== 'revoke') throw new CliError(2, 'usage: board sessions revoke');
      const r = must(await admin(s, 'POST', '/admin/sessions/revoke', {}), 'Revoking sessions');
      out(`Signed out ${r.revoked} owner sessions.`);
      return 0;
    }
    case 'questions': {
      const r = must(await admin(s, 'GET', '/admin/questions'), 'Listing questions');
      if (flags.json) json(r.questions);
      else if (!r.questions.length) out('No open questions.');
      else {
        for (const q of r.questions) {
          out(`#${q.id_str ?? q.id} from ${q.agent_id} in ${q.project}${q.key ? ` about ${q.key}` : ''}: ${q.body}${q.options?.length ? `  [options: ${q.options.join(' | ')}]` : ''}`);
        }
      }
      return 0;
    }
    case 'reply': {
      const id = parsePgBigInt(sub);
      const text = rest.join(' ').trim();
      if (!id || (!text && !flags.option)) throw new CliError(2, 'usage: board reply QUESTION_ID "ANSWER" | board reply QUESTION_ID --option CHOICE');
      const body = flags.option ? { question_id: id, option: String(flags.option[0]) } : { question_id: id, text };
      const r = must(await admin(s, 'POST', '/admin/reply', body), 'Replying');
      out(`Reply ${r.reply_id_str ?? r.reply_id} queued for the agent.`);
      return 0;
    }
    case '_uninstall-agents':
      return uninstallAgents(s, flags);
    case 'whoami': {
      const r = await call(forAgent(s, as), 'GET', '/api/v1/me', { token: agentToken(s, as) });
      json(r.data);
      return r.status === 200 ? 0 : 1;
    }
    case 'projects':
      return action(s, as, 'list_projects', {});
    case 'cards':
      return action(s, as, 'list_cards', { ...(sub ? { project: sub } : {}), ...(flags.state ? { state: flags.state } : {}) });
    case 'card': {
      const [project, key] = rest;
      if (sub === 'read' && project && key) return action(s, as, 'read_card', { project, key });
      if (sub === 'write' && project && key) {
        if (flags.base === undefined || flags.base === true) {
          throw new CliError(2, '--base is required: the write_base from "card read", or new to create the card');
        }
        const input = { project, key, base: flags.base === 'new' ? null : flags.base };
        if (flags.title !== undefined) input.title = String(flags.title);
        if (flags.state !== undefined) input.state = String(flags.state);
        if (flags.body !== undefined) input.body = String(flags.body);
        if (flags['body-file'] !== undefined) input.body = fs.readFileSync(String(flags['body-file']), 'utf8');
        if (flags.ask !== undefined) input.ask = flags.ask === '' ? null : String(flags.ask);
        if (flags.suggest !== undefined) input.suggest = flags.suggest === '' ? null : String(flags.suggest);
        const parseBoolFlag = (flagName) => {
          const v = flags[flagName];
          if (v === undefined) return undefined;
          if (v === true || v === 'true') return true;
          if (v === false || v === 'false') return false;
          throw new CliError(2, `--${flagName} must be true or false`);
        };
        const clearOptions = parseBoolFlag('clear-options') === true;
        const clearSteps = parseBoolFlag('clear-steps') === true;
        const lookVal = parseBoolFlag('look');
        if (flags.option && clearOptions) {
          throw new CliError(2, 'Cannot combine --option and --clear-options');
        }
        if (clearOptions) input.options = [];
        else if (flags.option) input.options = flags.option.map(String);
        const stepModes = [Boolean(flags.step), flags['steps-json'] !== undefined, clearSteps].filter(Boolean).length;
        if (stepModes > 1) {
          throw new CliError(2, 'Use only one of --step, --steps-json, or --clear-steps');
        }
        if (clearSteps) {
          input.steps = [];
        } else if (flags['steps-json'] !== undefined) {
          try {
            input.steps = JSON.parse(String(flags['steps-json']));
          } catch {
            throw new CliError(2, '--steps-json must be valid JSON');
          }
        } else if (flags.step) {
          input.steps = flags.step.map((raw) => {
            const s = String(raw);
            const m = /^([\s\S]+):(todo|doing|done|stop)$/.exec(s);
            const name = (m ? m[1] : s).trim();
            if (!name) throw new CliError(2, '--step requires a non-empty step name');
            return { name, status: m ? m[2] : 'todo' };
          });
        }
        if (flags.due !== undefined) input.due_at = flags.due === '' ? null : String(flags.due);
        if (flags['preview-url'] !== undefined) input.preview_url = flags['preview-url'] === '' ? null : String(flags['preview-url']);
        if (lookVal !== undefined) input.look = lookVal;
        return action(s, as, 'write_card', input);
      }
      throw new CliError(2, 'usage: board card read PROJECT KEY | board card write PROJECT KEY --base <write_base|new> [...]');
    }
    case 'ask': {
      const question = rest.join(' ').trim();
      if (!sub || !question) throw new CliError(2, 'usage: board ask PROJECT "QUESTION" [--card KEY] [--option ANSWER]...');
      const input = { project: sub, question };
      if (flags.card) input.key = String(flags.card);
      if (flags.option) input.options = flags.option.map(String);
      return action(s, as, 'ask_owner', input);
    }
    case 'replies': {
      const input = {};
      if (flags.after !== undefined) {
        const after = parsePgBigInt(String(flags.after), { allowZero: true });
        if (after === null) throw new CliError(2, '--after must be 0 or a positive integer id');
        input.after = after;
      }
      if (flags.limit !== undefined) {
        const limit = Number(flags.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 20) throw new CliError(2, '--limit must be an integer from 1 to 20');
        input.limit = limit;
      }
      return action(s, as, 'fetch_replies', input);
    }
    case 'ack': {
      const rawIds = [sub, ...rest].filter((x) => x !== undefined);
      const ids = rawIds.map((x) => parsePgBigInt(String(x)));
      if (!ids.length || ids.some((n) => !n)) throw new CliError(2, 'usage: board ack REPLY_ID... [--status delivered|checking|failed] [--refusal TEXT]');
      const status = flags.status ?? 'delivered';
      return action(s, as, 'ack_replies', {
        receipts: ids.map((reply_id) => ({ reply_id, status, ...(flags.refusal ? { refusal: String(flags.refusal) } : {}) })),
      });
    }
    default:
      throw new CliError(2, `Unknown command: ${cmd}. Run: board help`);
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      err(`board: ${mask(e.message)}`);
      process.exit(e instanceof CliError ? e.exitCode : 2);
    },
  );
}
