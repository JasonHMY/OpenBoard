#!/usr/bin/env node
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { allows } from './access.js';
import { PRESETS, ownPreset, presetOnlyFile } from './agent-presets.js';
import { parsePgBigInt } from './ids.js';
import { containsBoardSecret } from './secrets.js';
import {
  agentsDir, applyHookConfigPlan, beginEntry, boardHome, cleanupSharedRelayFiles, defaultEntryPath, entryBlock,
  finishEntry, hookEntryId, hookScriptPath, insertBlock, installHookFile, isKnownRelayServicePath, isPidAlive,
  LAUNCHD_PLIST_NAME, machineName, manifestPath, mask, newManifest, planHookConfigEntry, planHookFile,
  probeRelayLock, registrationConfirmed, readManifest, readRelayPid, readRelayService, readToken,
  relayInstallRef, removeAgentFromRelayTargets, relayLogPath, relayPidPath, relayServicePath, saveManifest, saveRelayService,
  saveRelayTargets, scanForId, scanForToken, shellQuote, step, stopSharedRelay, SYSTEMD_UNIT_NAME, tokenPath, undoManifest,
  writeStandalone, writeToken,
} from './install.js';
import { isAllowedUrlIp, loadRelayState, loadRelayTargets, relayLockPath, relayServes, relayStatePath, relayTargetsPath, runRelayOnce, sameBoard, startRelayLoop } from './relay.js';
import {
  assertNotNpxRoot, cleanupLocalFiles, detectModeConflict, getBoardStatus, localDoctorCheck, localHistoryMatcher,
  localEnvPath, localLockPath, localServiceInstall, localServiceUninstall, localUp,
  readLocalEnv, readServerService, stopLocalServer, systemdQuote,
} from './local-server.js';
import { probeLocalServerLock } from './local-lock.js';
import { firstRun } from './first-run.js';
import { validProjectIcon } from './project-icons.js';
import { matchT3Icons, readT3Icons, t3DatabasePath } from './t3-icons.js';
import { runStdioMcpBridge } from './mcp-stdio.js';
import { batches, collectSpeed } from './speed-collect.js';

// The Node half of `board`. bin/board handles setup, uninstall and the environment check, then hands
// everything else to this file (on the host, or inside the app image).
const AGENT_ID = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const TARGET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// The environment as the running board sees it: what local.env says wins over this shell.
const boardEnv = (s) => ({ ...s.env, BOARD_HOME: s.home, ...(s.mode === 'local-sqlite' ? readLocalEnv(s.home) : null) });

// What an own preset adds to the instruction file. A symbol, so no command line flag can set it.
const INSTRUCTIONS = Symbol('instructions');

// Built-in names need nothing else. With `s`, other names are looked up in the owner's custom/settings.json.
function applyPreset(flags, s = null) {
  if (flags.preset === undefined) return flags;
  const name = String(flags.preset);
  let p = Object.hasOwn(PRESETS, name) ? PRESETS[name] : null;
  if (!p && !s) throw new CliError(2, `--preset must be one of: ${Object.keys(PRESETS).join(', ')}`);
  if (!p) {
    try {
      p = ownPreset(boardEnv(s), name, s.adminKey);
    } catch (e) {
      throw new CliError(2, e.message);
    }
  }
  const merged = { ...flags, [INSTRUCTIONS]: p.instructions };
  if (merged.kind === undefined) merged.kind = p.kind;
  if (merged.label === undefined && p.label !== undefined) merged.label = p.label;
  if (merged.entry === undefined && p.entry !== null) merged.entry = p.entry;
  if (merged['hook-format'] === undefined && merged['with-hook'] && typeof merged['hook-config'] === 'string') {
    const ext = path.extname(merged['hook-config']).toLowerCase();
    if (ext !== '.json' && ext !== '.toml') {
      merged['hook-format'] = p.hookFormat;
    }
  }
  return merged;
}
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
    else if (!['json', 'force', 'local', 'deep', 'help', 'look', 'clear-options', 'clear-steps', 'allow-local-http', 'no-load', 'with-hook', 'foreground', 'seed', 'allow-repo-entry', 'dry-run', 'open', 'wait'].includes(name)) {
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

export function settings(env = process.env, { allowConflict = false } = {}) {
  const root = env.BOARD_ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
  const home = boardHome(env);
  const modes = detectModeConflict(root, home);
  if (modes.conflict && !allowConflict) {
    throw new CliError(
      2,
      `Mode conflict: both local SQLite settings (${localEnvPath(home)}) and Docker settings (${modes.hasDotenv ? path.join(root, '.env') : path.join(home, 'install.env')}) exist. ${env.BOARD_WORKSPACE
        ? 'Keep both settings files and this directory. See AGENT_INSTALL.md.'
        : 'Run "./bin/board uninstall --local" or "./bin/board uninstall --docker" to resolve.'}`,
    );
  }
  const useLocal = modes.hasLocal && !modes.hasDocker;
  const dotenv = useLocal ? (readLocalEnv(home) || {}) : parseDotenv(path.join(root, '.env'));
  const publicUrl = (env.BOARD_PUBLIC_URL || dotenv.BOARD_PUBLIC_URL || `http://127.0.0.1:${dotenv.BOARD_PORT || 8080}`).replace(/\/+$/, '');
  // BOARD_LOCAL_URL is set by bin/board when the CLI runs inside the app image: there, 127.0.0.1 is the container.
  const localUrl = env.BOARD_LOCAL_URL ? env.BOARD_LOCAL_URL.replace(/\/+$/, '') : null;
  return {
    root,
    mode: modes.conflict ? 'conflict' : useLocal ? 'local-sqlite' : modes.hasDocker ? 'docker-postgres' : 'none',
    publicUrl,
    localUrl,
    url: (env.BOARD_URL || localUrl || publicUrl).replace(/\/+$/, ''),
    adminKey: env.BOARD_ADMIN_KEY || dotenv.BOARD_ADMIN_KEY || null,
    home,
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
    if (!s.adminKey) throw new CliError(2, `No admin key. Start local mode ("./bin/board up") or Docker mode ("./bin/board setup"), or set BOARD_ADMIN_KEY.`);
    headers.authorization = `Bearer ${s.adminKey}`;
  } else if (token) {
    headers.authorization = `Bearer ${token}`;
  }
  if (body !== undefined) headers['content-type'] = 'application/json';
  let res;
  try {
    res = await fetch(s.url + pathname, { method, headers, signal: s.signal, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch (e) {
    throw new CliError(2, `Cannot reach the board at ${s.url} (${e.cause?.code ?? e.message}). Is it running? Check with: ./bin/board status`);
  }
  const data = await res.json().catch(() => null);
  if (res.ok && (!data || typeof data !== 'object' || Array.isArray(data) || !Object.keys(data).length)) {
    throw new CliError(2, 'Incomplete board response. Check the board before repeating a write.');
  }
  return { status: res.status, data: data ?? {} };
}

async function admin(s, method, pathname, body) {
  const r = await call(s, method, pathname, { admin: true, body });
  if (r.status === 401) throw Object.assign(new CliError(2, 'The board refused the admin key in .env. Is this the right checkout?'), { refused: true });
  return r;
}

function must(r, what) {
  if (r.status >= 200 && r.status < 300) return r.data;
  const error = new CliError(1, `${what} failed (${r.status}): ${r.data.message ?? r.data.error ?? 'no detail'}`);
  error.refused = r.status >= 400 && r.status < 500;
  throw error;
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
  if (r.status === 200) {
    const result = { write_card: 'card', ask_owner: 'question', add_todo: 'todo', edit_todo: 'todo', complete_todo: 'todo' }[name];
    if ((result && (r.data.ok !== true || !r.data[result]))
        || (result === 'todo' && (!r.data.todo.id || !Number.isInteger(r.data.todo.rev)))
        || (name === 'ack_replies' && !Array.isArray(r.data.receipts))) {
      throw new CliError(2, 'Write not confirmed. Check the board before retrying.');
    }
  }
  json(r.data);
  if (r.status === 200) return 0;
  return r.status === 429 || r.status >= 500 ? 2 : 1;
}

// `board speed`: hourly reply speed from this computer's Claude Code and Codex logs. It asks the board for
// the newest day it holds, then replaces from there (yesterday at the latest; 31 days the first time).
async function speed(s, id, flags) {
  const asked = flags.days === undefined ? null : Number(flags.days);
  if (asked !== null && !(Number.isInteger(asked) && asked >= 1 && asked <= 31)) throw new CliError(2, '--days must be 1 to 31');
  const now = Date.now();
  const today = Math.floor(now / 86_400_000);
  const collect = (from) => collectSpeed({ env: s.env, since: from * 86_400_000, now });
  if (flags['dry-run']) {
    json({ days: (await collect(today - (asked ?? 31) + 1)).days });
    return 0;
  }
  const target = forAgent(s, id);
  const token = agentToken(s, id);
  const send = async (days) => {
    const r = await call(target, 'PUT', '/api/v1/me/model_speed', { token, body: { days } });
    if (r.status === 404) throw new CliError(1, 'This board does not take model speed yet: update the board, then run this again');
    if (r.status !== 200) {
      throw new CliError(r.status === 429 || r.status >= 500 ? 2 : 1, `model speed upload failed (${r.status}): ${r.data.message ?? r.data.error ?? 'no detail'}`);
    }
    return r.data;
  };
  const { last_day: last } = await send([]);
  const since = asked !== null || !last ? today - (asked ?? 31) + 1
    : Math.max(today - 30, Math.min(today - 1, Date.parse(last) / 86_400_000));
  const { days, unread } = await collect(since);
  if (unread.length) throw new CliError(1, `Could not read all ${unread.join(' or ')} logs. No speed data uploaded.`);
  let rejected = 0;
  for (const batch of batches(days)) rejected += (await send(batch)).rejected_rows;
  json({ ok: true, days: days.length, rows: days.reduce((n, d) => n + d.rows.length, 0), rejected_rows: rejected });
  return 0;
}

async function syncIcons(s, flags) {
  const file = typeof flags['t3-db'] === 'string' ? flags['t3-db'] : t3DatabasePath();
  if (!fs.existsSync(file)) throw new CliError(1, `T3 Code keeps no project database at ${file}`);
  let found;
  try {
    found = readT3Icons(file);
  } catch (err) {
    throw new CliError(1, `Cannot read the project icons of this T3 Code version: ${err.message}`);
  }
  const { projects } = must(await admin(s, 'GET', '/admin/projects'), 'Listing projects');
  const rows = matchT3Icons(projects, found);
  for (const row of rows) {
    if (row.tooLarge) out(`${row.project.name}: skipped, its picture is ${Math.ceil(row.tooLarge / 1024)} KB (16 KB at most)`);
    else if (!validProjectIcon(row.icon)) out(`${row.project.name}: skipped, unknown icon ${row.icon.slice(0, 40)}`);
  }
  const icons = rows.filter((row) => validProjectIcon(row.icon)).map((row) => ({ name: row.project.name, icon: row.icon }));
  if (!icons.length) {
    out('No board project has the name of a T3 Code project with an icon.');
    return 0;
  }
  const changed = [];
  for (let i = 0; i < icons.length; i += 10) {
    const r = await admin(s, 'POST', '/admin/projects/icons', { icons: icons.slice(i, i + 10) });
    changed.push(...must(r, 'Saving the icons').changed);
  }
  out(changed.length ? `Icons updated: ${changed.join(', ')}` : 'Icons are up to date.');
  return 0;
}

function fingerprint(token) {
  return `${token.slice(0, 8)}…`;
}

function entryCommand(s) {
  const board = path.join(s.root, 'bin', 'board');
  if (!s.env.PATH) return board;
  for (const dir of s.env.PATH.split(path.delimiter)) {
    const candidate = path.join(dir, 'openboard');
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      if (!fs.statSync(candidate).isFile()) continue;
    } catch {
      continue;
    }
    // The first executable wins, even if a later one points to this checkout.
    try {
      if (fs.realpathSync(candidate) === fs.realpathSync(board)) return 'openboard';
    } catch {}
    break;
  }
  return board;
}

function boardCommand(s) {
  const dir = s.env.BOARD_WORKSPACE;
  return shellQuote(entryCommand(s)) + (dir ? ` --workspace ${shellQuote(dir)}` : '');
}

function entryLines(s, id, publicUrl, channel = 'pull') {
  const cli = `${boardCommand(s)} --as ${id}`;
  return [
    '## OpenBoard',
    '',
    `You are agent \`${id}\` on OpenBoard at ${publicUrl}.`,
    `Your token is in ${tokenPath(s.home, id)} (mode 0600). Never print, paste or commit it.`,
    '',
    'Use the CLI; it reads the token for you and prints JSON:',
    `- \`${cli} projects\` lists your projects.`,
    `- \`${cli} cards [<project>]\` lists cards with their write_base.`,
    `- \`${cli} card read <project> <key>\` reads one card.`,
    `- \`${cli} search "<words>" [--project <project>]\` finds older cards by their words, finished ones included.`,
    `- \`${cli} card write <project> <key> --base <write_base|new> [--title ..] [--state todo|doing|queued|waiting|you|stopped|done] [--body ..] [--ask ..] [--suggest ..] [--option ..] [--step ..] [--due ..] [--look] [--preview-url ..]\` writes it. Pass the write_base you read; \`new\` creates. A "stale-base" refusal means: read again, merge, retry.`,
    '- When a card body gains progress, add it at the end as a new line that starts with the time, `HH:MM` or `MM-DD HH:MM`. The page then opens on the latest entry and folds the earlier ones.',
    `- \`${cli} ask <project> "<question>" [--card <key>] [--option <answer>]\` asks the owner.`,
    `- \`${cli} todo add <project> "<title>" [--note ..] [--copy ..|--link ..] [--date YYYY-MM-DD] [--card <key>]\` lists something only the owner can do in person and no agent waits for (not a decision; not work you can do). \`todo list <project>\` reads them; \`todo done <project> <id> --proof ..\` ticks one you can show is done.`,
    `- \`${cli} replies\` fetches owner replies; after handling one, \`${cli} ack <reply_id>\`.`,
    '',
    channel.startsWith('push-')
      ? `Your channel is ${channel}. The host relay forwards owner replies and tasks to your configured target.`
      : 'Your channel is pull: nobody wakes you. Run `replies` when you start work and while you wait for an answer.',
    `Or connect via local stdio MCP (reads the token file automatically; never paste tokens): \`${cli} mcp\``,
    `The same actions are at POST ${publicUrl}/api/v1/<action> and over HTTP MCP at ${publicUrl}/mcp (header Authorization: Bearer <token>).`,
  ];
}

function authoritativeBoardUrl(s, explicitUrl, fallbackPublicUrl) {
  if (explicitUrl) return String(explicitUrl).replace(/\/+$/, '');
  if (s.env.BOARD_URL) return String(s.env.BOARD_URL).replace(/\/+$/, '');
  if (s.localUrl && s.url === s.localUrl) return String(fallbackPublicUrl).replace(/\/+$/, '');
  return String(s.url || fallbackPublicUrl).replace(/\/+$/, '');
}

function realpathOrResolve(target) {
  const abs = path.resolve(target);
  let ancestor = abs;
  for (;;) {
    try {
      return path.join(fs.realpathSync(ancestor), path.relative(ancestor, abs));
    } catch (e) {
      if (e.code !== 'ENOENT' || ancestor === path.dirname(ancestor)) throw e;
      ancestor = path.dirname(ancestor);
    }
  }
}

function assertNotOwnRepoEntry(root, entryPath) {
  const realRoot = realpathOrResolve(root);
  const realEntry = realpathOrResolve(entryPath);
  const base = path.basename(realEntry);
  const rel = path.relative(realRoot, realEntry);
  if (!rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel) &&
      Object.values(PRESETS).some(p => p.entry && path.basename(p.entry) === base)) {
    throw new CliError(
      2,
      `Refusing to write agent instructions into OpenBoard's own ${base} (${realEntry}). Pass --entry /path/to/your-project/${base} or run from your target project directory.`,
    );
  }
}

const FOREIGN_RELAY = 'The local relay belongs to another board and has been left unchanged.';

function bindRelay(home, service, id, manifest) {
  saveRelayService(home, {
    ...(service ?? { board_url: manifest?.board_url }),
    bound_agents: [...(service?.bound_agents ?? []), id],
  });
}

// contract 5.1: each step is written to the manifest before it happens.
async function installAgent(s, id, opts, register) {
  try {
    assertNotNpxRoot(s.root, 'board agent add');
  } catch (e) {
    throw new CliError(2, e.message);
  }
  if (!AGENT_ID.test(id) || id.length < 2 || id.length > 48) {
    throw new CliError(2, 'id must be 2-48 characters: lowercase letters and digits, single dashes between them');
  }
  if (readManifest(s.home, id)) throw new CliError(1, `${id} is already installed on this machine (${manifestPath(s.home, id)}). Remove it first.`);
  if (opts.entry === true) throw new CliError(2, '--entry needs a file path');
  if (opts.entry && !opts['allow-repo-entry']) {
    assertNotOwnRepoEntry(s.root, String(opts.entry));
  }
  if (opts['with-hook'] && (s.env.BOARD_HOST_NODE24 === '0' || Boolean(s.localUrl))) {
    throw new CliError(
      2,
      '--with-hook requires Node 24+ on the host machine because the reminder hook runs outside Docker. Install Node 24+ on the host, or add the agent without --with-hook.',
    );
  }
  const manifest = newManifest(id, s.env);
  manifest.board_url = authoritativeBoardUrl(s, opts.boardUrl, s.publicUrl);
  if (opts.instanceId) manifest.board_instance_id = opts.instanceId;
  const command = boardCommand(s);
  const undo = opts.boardUrl ? `${command} leave --as ${id}` : `${command} agent remove ${id}`;
  const site = beginEntry(s.home, manifest, { type: 'site_agent_row', target: `agents/${id}` });
  let registered;
  try {
    registered = await register();
    if (typeof registered.token !== 'string' || !registered.token) throw new CliError(2, 'Missing registration result');
  } catch (e) {
    if (e.refused) {
      fs.unlinkSync(manifestPath(s.home, id));
      throw e;
    }
    throw new CliError(2, `Registration of ${id} not confirmed. Check with the board owner before retrying. After checking, clear the local record with: ${command} agent remove ${id} --local`);
  }
  const { token, publicUrl, saveManifest: saveRemote } = registered;
  manifest.board_url = authoritativeBoardUrl(s, opts.boardUrl, publicUrl);
  finishEntry(s.home, manifest, site);
  try {
    const lines = entryLines(s, id, publicUrl, opts.channel);
    if (opts[INSTRUCTIONS]) lines.push('', ...opts[INSTRUCTIONS]);
    const block = entryBlock(id, lines);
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
    if (opts.channel && String(opts.channel).startsWith('push-')) {
      const service = readRelayService(s.home);
      if (!relayServes(service, manifest)) err(FOREIGN_RELAY);
      else step(s.home, manifest, { type: 'relay_binding', path: relayServicePath(s.home) },
        () => bindRelay(s.home, service, id, manifest));
    }
    if (opts['with-hook']) {
      const hookSource = path.join(s.root, 'hooks', 'board-reminder-hook.mjs');
      const filePlan = planHookFile(s.home, id, hookSource);
      step(s.home, manifest, { type: 'hook_file', path: filePlan.path, sha256: filePlan.sha256 }, () => installHookFile(s.home, id, filePlan));
      if (opts['hook-config']) {
        if (opts['hook-config'] === true) throw new CliError(2, '--hook-config needs a file path');
        const cfgPath = path.resolve(String(opts['hook-config']));
        const cfgPlan = planHookConfigEntry({
          configPath: cfgPath,
          format: opts['hook-format'] ? String(opts['hook-format']) : undefined,
          id,
          nodePath: process.execPath,
          scriptPath: filePlan.path,
          cliCommand: path.join(s.root, 'bin', 'board'),
        });
        step(
          s.home,
          manifest,
          { type: 'hook_config_entry', path: cfgPlan.path, ...cfgPlan.meta },
          () => applyHookConfigPlan(cfgPlan),
        );
      }
    }
    const me = must(await call(s, 'GET', '/api/v1/me', { token }), 'Checking the new agent').agent;
    if (me?.id !== id) throw new Error('The board returned a different agent');
    const actions = me.permissions.actions;
    if (allows(actions, 'list_projects')) {
      const projects = must(await call(s, 'POST', '/api/v1/list_projects', { token, body: {} }), 'Checking projects');
      const project = projects.projects[0]?.name;
      if (project && allows(actions, 'read_card')) {
        must(await call(s, 'POST', '/api/v1/read_card', { token, body: { project, key: 'wb-smoke-check' } }), 'Checking card access');
      }
    }
    await saveRemote(manifest);
  } catch (e) {
    const recovery = opts.boardUrl && !manifest.entries.some((e) => e.type === 'secret_ref' && e.status === 'done')
      ? `Ask the board owner to remove ${id}, then run: ${command} agent remove ${id} --local`
      : `Undo what was done with: ${undo}`;
    throw new CliError(1, `Adding ${id} stopped: ${e.message}. ${recovery}`);
  }
  const entry = manifest.entries.find((e) => e.type === 'marker_block' || e.type === 'file_created');
  out(`Agent ${id} added.`);
  out(`Token ${fingerprint(token)} saved to ${tokenPath(s.home, id)} (0600); it is not shown anywhere else.`);
  out(`Instructions written to ${entry.path}${entry.type === 'file_created' ? ' (point your agent at this file)' : ''}.`);
  out(`Manifest: ${manifestPath(s.home, id)}`);
  out(`Uninstall: ${undo}`);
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

async function agentAdd(s, id, rawFlags) {
  try {
    assertNotNpxRoot(s.root, 'board agent add');
  } catch (e) {
    throw new CliError(2, e.message);
  }
  const flags = applyPreset(rawFlags, s);
  if (!flags.kind || flags.kind === true) {
    throw new CliError(2, 'usage: board agent add <id> (--kind <kind> | --preset <claude-code|codex|cursor|gemini-cli|t3|openbot|generic>) [--channel pull] [--entry <file>]');
  }
  const route = routeFrom(flags);
  const info = must(await admin(s, 'GET', '/admin/info'), 'Reading the board settings');
  return installAgent(s, id, { ...flags, instanceId: info.board_instance_id }, async () => {
    const r = await admin(s, 'POST', '/admin/agents', {
      id, kind: flags.kind, channel: flags.channel ?? 'pull', route, label: flags.label,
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

async function join(s, rawFlags) {
  try {
    assertNotNpxRoot(s.root, 'board join');
  } catch (e) {
    throw new CliError(2, e.message);
  }
  const flags = applyPreset(rawFlags, s);
  for (const f of ['code', 'id', 'kind']) {
    if (!flags[f] || flags[f] === true) {
      throw new CliError(2, 'usage: board join --code <invite> --id <id> (--kind <kind> | --preset <name>) [--channel pull] [--url <board url>] [--entry <file>]');
    }
  }
  const route = routeFrom(flags);
  const boardUrl = authoritativeBoardUrl(s, flags.url, s.publicUrl);
  if (flags.url) {
    s = { ...s, url: reach(s, boardUrl), publicUrl: boardUrl };
  }
  return installAgent(s, flags.id, { ...flags, boardUrl }, async () => {
    const r = await call(s, 'POST', '/api/v1/join', {
      body: { code: flags.code, id: flags.id, kind: flags.kind, channel: flags.channel ?? 'pull', route, label: flags.label },
    });
    const data = must(r, 'Joining with the invitation');
    return {
      token: data.token,
      publicUrl: boardUrl,
      saveManifest: async (m) => must(await call(s, 'PUT', '/api/v1/me/manifest', { token: data.token, body: { manifest: m } }), 'Saving the manifest'),
    };
  });
}

// `board agent access`: the read and write switches an agent has once it has joined.
function switchText({ on, partial, until }) {
  return `${on ? 'on' : partial ? 'partial' : 'off'}${until ? ` until ${until}` : ''}`;
}

function printAccess(id, access) {
  out(`agent ${id}`);
  for (const [name, state] of Object.entries(access)) {
    out(`  ${name.padEnd(6)} ${switchText(state)}${state.expired_at ? ` (ended ${state.expired_at})` : ''}`);
  }
}

async function agentAccess(s, args, flags) {
  const usage = 'usage: board agent access <id> [--json] | <id> read|write on|off [--hours N] | <id> off | undo <change-id>';
  const [first, second, third] = args;
  if (args.length === 2 && first === 'undo' && /^\d+$/.test(second)) {
    const r = must(await admin(s, 'POST', '/admin/agents/access/undo', { change_id: second }), 'Undoing the change');
    printAccess(r.agent.id, r.agent.access);
    return 0;
  }
  const id = checkId(first, usage);
  if (args.length === 1) {
    const { agent } = must(await admin(s, 'GET', `/admin/agents/${id}`), 'Reading the agent');
    if (flags.json) {
      json({ access: agent.access, access_changes: agent.access_changes });
      return 0;
    }
    printAccess(id, agent.access);
    for (const c of agent.access_changes) {
      out(`#${c.id}  ${c.at}  ${c.actor}  ${c.switch}: ${switchText(c.before)} -> ${switchText(c.after)}${c.undo ? `  (undo: board agent access undo ${c.id})` : ''}`);
    }
    return 0;
  }
  let change = null;
  if (args.length === 2 && second === 'off') {
    change = ['/admin/agents/access/off', { id }];
  } else if (args.length === 3 && ['read', 'write'].includes(second) && ['on', 'off'].includes(third)) {
    const body = { id, switch: second, on: third === 'on' };
    if (flags.hours !== undefined) {
      const hours = Number(flags.hours);
      if (!Number.isInteger(hours) || hours < 1) throw new CliError(2, '--hours must be a whole number of hours, 1 or more');
      body.hours = hours;
    }
    change = ['/admin/agents/access', body];
  }
  if (!change) throw new CliError(2, usage);
  const r = must(await admin(s, 'POST', ...change), 'Changing access');
  printAccess(id, r.agent.access);
  return 0;
}

// contract 5.2, in order. Every step can run again after an interruption.
function checkId(id, usage) {
  if (typeof id !== 'string' || !AGENT_ID.test(id) || id.length < 2 || id.length > 48) throw new CliError(2, usage);
  return id;
}

async function ensureSharedRelayStoppedIfLast(s, id, manifest) {
  if (!registrationConfirmed(manifest)) return;
  const svcBefore = readRelayService(s.home);
  if (!relayServes(svcBefore, manifest)) return;
  const wasBound = Boolean(svcBefore && Array.isArray(svcBefore.bound_agents) && svcBefore.bound_agents.includes(id));
  const isLastRelayUser = wasBound && svcBefore.bound_agents.filter((x) => x !== id).length === 0;
  if (isLastRelayUser) {
    const stopped = await stopSharedRelay(s.home, { env: s.env });
    if (!stopped.ok) {
      throw new CliError(1, `Cannot stop shared relay for last bound agent ${id}: ${stopped.note}. Leaving all agent and relay files intact (--force cannot skip stopping a running relay).`);
    }
    out(`0. Shared relay stopped (last bound agent ${id}).`);
  }
}

async function agentRemove(s, id, flags) {
  checkId(id, 'usage: board agent remove <id> [--force] [--local]');
  const manifest = readManifest(s.home, id);
  // Registration may have stopped before creating any local files except its pending record.
  const first = manifest?.entries[0];
  if (flags.local && manifest?.agent_id === id && manifest.entries.length === 1
      && first.type === 'site_agent_row' && first.status === 'pending') {
    fs.unlinkSync(manifestPath(s.home, id));
    out('Cleared only the pending local registration. Check the board with its owner.');
    return 0;
  }
  const otherBoard = manifest?.board_url && !sameBoard(manifest.board_url, authoritativeBoardUrl(s, null, s.publicUrl));
  if (otherBoard && (!flags.local || (s.env.BOARD_URL && fs.existsSync(tokenPath(s.home, id))))) {
    throw new CliError(2, `This install of ${id} belongs to a different board. Check the board address before removing it.`);
  }
  // P1-3 Step 0: Check shared relay ownership BEFORE touching server row, manifest, token, or relay files.
  // If this agent is the last bound user of the shared relay, stopping it MUST succeed (even with --force).
  await ensureSharedRelayStoppedIfLast(s, id, manifest);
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
  // A relay target belongs to its local installation, not to every board using this name.
  if (removeAgentFromRelayTargets(s.home, id, relayInstallRef(manifest))) {
    out('Kept unverified relay targets. Review with board relay target list. Only for an unused target, run board relay target remove <name>.');
  }
  out('7. Residue check:');
  return doctor(otherBoard ? { ...s, adminKey: null } : s, id, { ...flags, tokenState, extraPaths: touched }, manifest);
}

async function leave(s, id, flags) {
  checkId(id, 'usage: board leave --as <id>');
  const manifest = readManifest(s.home, id);
  const recorded = manifest?.board_url;
  if (recorded && s.env.BOARD_URL && !sameBoard(recorded, s.url)) {
    throw new CliError(2, 'BOARD_URL differs from the joined board. Clear the override before leaving.');
  }
  // P1-3 / P2-1: Stop shared relay BEFORE revoking on server if this is the last bound agent.
  await ensureSharedRelayStoppedIfLast(s, id, manifest);
  const token = agentToken(s, id);
  const r = await call(forAgent(s, id), 'POST', '/api/v1/me/leave', { token, body: {} });
  if (r.status === 200) out(`Left the board: token revoked, ${r.data.cards_handed_back} unfinished cards handed back.`);
  else if (r.status === 401) out('The token was already revoked.');
  else must(r, 'Leaving the board');
  return agentRemove(s, id, { ...flags, local: true });
}

// contract 5.4: exit 0 only on zero hits; 2 when a required source cannot be read.
async function doctor(s, id, flags = {}, removedManifest = null) {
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
        if (a.undelivered_tasks > 0) hits.push(`board: ${a.undelivered_tasks} tasks still assigned to ${id}`);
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
  // A namesake in another board's relay is not this installation. Keep checking
  // actual markers and token copies, even in files owned by that service.
  const service = readRelayService(s.home);
  const foreign = new Set();
  if (!relayServes(service, removedManifest ?? local ?? { board_url: authoritativeBoardUrl(s, null, s.publicUrl) })) {
    err(FOREIGN_RELAY);
    for (const file of [relayServicePath, relayLogPath, relayStatePath, relayTargetsPath, relayPidPath, relayLockPath]) {
      foreign.add(file(s.home));
    }
    if (isKnownRelayServicePath(service.service_path)) foreign.add(service.service_path);
  }
  const homeHits = scanForId([s.home], id, { isHistory: localHistoryMatcher(s) });
  const ownSettings = presetOnlyFile(boardEnv(s), id, s.adminKey);
  for (const h of [...homeHits, ...scanForId([...files], id, { filesOnly: true })]) {
    if (foreign.has(h.path) && h.why !== 'installation marker') continue;
    if (h.path === ownSettings && h.why === 'name match only') continue;
    hits.push(`file: ${h.path}${h.line ? `:${h.line}` : ''} (${h.why})`);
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

function listManifestPaths(s) {
  const paths = new Set();
  let names = [];
  try {
    names = fs.readdirSync(agentsDir(s.home)).filter((n) => /^wb-agent\..+\.manifest\.json$/.test(n));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  for (const name of names) {
    const id = name.slice('wb-agent.'.length, -'.manifest.json'.length);
    const manifest = readManifest(s.home, id);
    if (!manifest || !Array.isArray(manifest.entries)) continue;
    for (const entry of manifest.entries) {
      if (typeof entry?.path === 'string' && entry.path && !entry.path.includes('\n')) {
        paths.add(entry.path);
      }
    }
  }
  for (const p of paths) out(p);
  return 0;
}

// Used by `board uninstall`: stop shared relay FIRST (never skipped by --force),
// then undo every agent installed on this machine, then look for leftover markers.
async function uninstallAgents(s, flags) {
  const hasRelayArtifacts = fs.existsSync(relayServicePath(s.home)) ||
    fs.existsSync(relayPidPath(s.home)) ||
    fs.existsSync(relayLockPath(s.home));
  if (hasRelayArtifacts) {
    const stopped = await stopSharedRelay(s.home, { env: s.env });
    if (!stopped.ok) {
      out(`shared relay stop failed: ${stopped.note}`);
      return 1;
    }
  }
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
    if (text.includes('<!-- wb-agent:') || text.includes('wb-hook:')) {
      leftovers += 1;
      out(`   marker block left in ${file}`);
    }
  }
  out(`agents undone: ${names.length}; entry files checked: ${entryPaths.size}; leftover markers: ${leftovers}`);
  return ok && !leftovers ? 0 : 1;
}

function xmlEsc(text) {
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function readSecretFromFile(file) {
  const abs = path.resolve(String(file));
  const fd = fs.openSync(abs, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new CliError(2, '--secret-file must be a regular file');
    if ((st.mode & 0o777) !== 0o600) throw new CliError(2, '--secret-file must have exact mode 0600');
    return fs.readFileSync(fd, 'utf8').trim();
  } finally {
    fs.closeSync(fd);
  }
}

async function agentRoute(s, id, flags) {
  checkId(id, 'usage: board agent route <id> --channel pull|push-<name> [--route JSON]');
  if (!flags.channel || flags.channel === true) {
    throw new CliError(2, 'usage: board agent route <id> --channel pull|push-<name> [--route JSON]');
  }
  const manifest = readManifest(s.home, id);
  if (manifest?.board_url && !sameBoard(manifest.board_url, authoritativeBoardUrl(s, null, s.publicUrl))) {
    throw new CliError(2, 'This installation belongs to a different board. Check the board address before changing the route.');
  }
  const channel = String(flags.channel);
  const route = routeFrom(flags);
  const res = must(await admin(s, 'PUT', `/admin/agents/${id}/route`, { channel, route }), 'Updating agent route');
  const ag = res.agent;
  const svc = readRelayService(s.home);
  const installation = manifest ?? { board_url: authoritativeBoardUrl(s, null, s.publicUrl) };
  if (!relayServes(svc, installation)) err(FOREIGN_RELAY);
  else if (channel.startsWith('push-')) {
    bindRelay(s.home, svc, id, installation);
    if (manifest && !manifest.entries.some((e) => e.type === 'relay_binding' && !e.undone_at && e.status === 'done')) {
      const entry = beginEntry(s.home, manifest, { type: 'relay_binding', path: relayServicePath(s.home) });
      finishEntry(s.home, manifest, entry);
      await admin(s, 'PUT', `/admin/agents/${id}/manifest`, { manifest });
    }
  } else if (svc && Array.isArray(svc.bound_agents) && svc.bound_agents.includes(id)) {
    saveRelayService(s.home, { ...svc, bound_agents: svc.bound_agents.filter((x) => x !== id) });
  }
  if (flags.json) json(ag);
  else out(`Agent ${id} route updated: channel=${ag.channel} route_version=${ag.route_version} bound_by=${ag.route_bound_by}`);
  return 0;
}

function relayTargetCmd(s, actionName, name, flags) {
  if (actionName === 'list') {
    const doc = loadRelayTargets(s.home);
    const redacted = {};
    for (const [k, v] of Object.entries(doc.targets)) {
      const { secret, installs, ...rest } = v || {};
      redacted[k] = { ...rest, has_secret: Boolean(secret) };
    }
    if (flags.json) json(redacted);
    else if (!Object.keys(redacted).length) out('No relay targets configured.');
    else {
      for (const [k, v] of Object.entries(redacted)) {
        out(`${k}\t${v.type}\tagents=${(v.allowed_agent_ids || []).join(',')}${v.url ? `\t${v.url}` : ''}${v.command ? `\t${v.command}` : ''}`);
      }
    }
    return 0;
  }
  if (actionName === 'remove') {
    if (!name || !TARGET_NAME.test(name)) throw new CliError(2, 'usage: board relay target remove <name>');
    const doc = loadRelayTargets(s.home);
    if (!Object.prototype.hasOwnProperty.call(doc.targets, name)) {
      throw new CliError(1, `No relay target named ${name}`);
    }
    delete doc.targets[name];
    if (Object.keys(doc.targets).length === 0) {
      try { fs.unlinkSync(relayTargetsPath(s.home)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    } else {
      saveRelayTargets(s.home, doc);
    }
    out(`Relay target ${name} removed.`);
    return 0;
  }
  if (actionName !== 'add') {
    throw new CliError(2, 'usage: board relay target add|list|remove ...');
  }
  if (!name || !TARGET_NAME.test(name)) throw new CliError(2, 'Target name must be 1-64 characters: letters, digits, . _ -');
  if (flags.secret !== undefined) {
    throw new CliError(2, 'Never pass webhook secrets on the command line; use --secret-env VAR or --secret-file PATH');
  }
  const type = String(flags.type || '');
  if (!['webhook', 't3', 'openbot'].includes(type)) {
    throw new CliError(2, '--type must be webhook, t3, or openbot');
  }
  const agents = String(flags.agents || '').split(',').map((x) => x.trim()).filter(Boolean);
  if (!agents.length || !agents.every((a) => AGENT_ID.test(a))) {
    throw new CliError(2, '--agents must be a non-empty comma-separated list of agent ids');
  }
  let timeoutMs;
  if (flags['timeout-ms'] !== undefined) {
    timeoutMs = Number(flags['timeout-ms']);
    if (!Number.isInteger(timeoutMs) || timeoutMs < 50 || timeoutMs > 60000) {
      throw new CliError(2, '--timeout-ms must be an integer from 50 to 60000');
    }
  }
  let entry;
  if (type === 'webhook') {
    if (!flags.url || flags.url === true) throw new CliError(2, 'webhook target requires --url');
    const urlStr = String(flags.url).trim();
    if (containsBoardSecret(urlStr, s.adminKey)) throw new CliError(2, 'webhook url must not contain board secrets');
    let u;
    try { u = new URL(urlStr); } catch { throw new CliError(2, '--url must be a valid http(s) URL'); }
    if (u.username || u.password) throw new CliError(2, '--url must not include credentials');
    const allowLocal = Boolean(flags['allow-local-http']);
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && allowLocal)) {
      throw new CliError(2, 'webhook target requires https:// (or http:// to loopback with --allow-local-http)');
    }
    const host = u.hostname.startsWith('[') && u.hostname.endsWith(']') ? u.hostname.slice(1, -1) : u.hostname;
    if (net.isIP(host) !== 0 && !isAllowedUrlIp(host, u.protocol, allowLocal)) {
      throw new CliError(2, `webhook host ${host} is blocked by SSRF policy`);
    }
    let hmacSecret;
    if (flags['secret-env'] && flags['secret-file']) {
      throw new CliError(2, 'Use only one of --secret-env or --secret-file');
    }
    if (flags['secret-env']) {
      const envName = String(flags['secret-env']);
      hmacSecret = s.env[envName];
      if (!hmacSecret) throw new CliError(2, `Environment variable ${envName} is empty or unset`);
    } else if (flags['secret-file']) {
      hmacSecret = readSecretFromFile(flags['secret-file']);
      if (!hmacSecret) throw new CliError(2, '--secret-file is empty');
    }
    if (hmacSecret && containsBoardSecret(hmacSecret, s.adminKey)) {
      throw new CliError(2, 'webhook secret must not hold a board credential');
    }
    entry = {
      type: 'webhook',
      url: urlStr,
      allow_local_http: allowLocal,
      allowed_agent_ids: [...new Set(agents)].sort(),
      ...(hmacSecret ? { secret: hmacSecret } : {}),
      ...(timeoutMs !== undefined ? { timeout_ms: timeoutMs } : {}),
    };
  } else {
    if (!flags.command || flags.command === true || !path.isAbsolute(String(flags.command))) {
      throw new CliError(2, `${type} target requires an absolute --command path`);
    }
    const destinations = String(flags.destinations || '').split(',').map((x) => x.trim()).filter(Boolean);
    if (!destinations.length) {
      throw new CliError(2, `${type} target requires non-empty --destinations allowlist`);
    }
    let args = [];
    if (flags.args !== undefined) {
      try { args = JSON.parse(String(flags.args)); } catch { throw new CliError(2, '--args must be a JSON string array'); }
      if (!Array.isArray(args) || !args.every((a) => typeof a === 'string')) {
        throw new CliError(2, '--args must be a JSON string array');
      }
    }
    if (containsBoardSecret(String(flags.command), s.adminKey)
      || containsBoardSecret(JSON.stringify(args), s.adminKey)
      || containsBoardSecret(JSON.stringify(destinations), s.adminKey)) {
      throw new CliError(2, 'target configuration must not hold board secrets');
    }
    entry = {
      type,
      command: String(flags.command),
      args,
      allowed_agent_ids: [...new Set(agents)].sort(),
      allowed_destinations: [...new Set(destinations)].sort(),
      ...(timeoutMs !== undefined ? { timeout_ms: timeoutMs } : {}),
    };
  }
  const doc = loadRelayTargets(s.home);
  const board = authoritativeBoardUrl(s, null, s.publicUrl);
  for (const id of entry.allowed_agent_ids) {
    const manifest = readManifest(s.home, id);
    const ref = relayInstallRef(manifest);
    if (ref && sameBoard(manifest.board_url, board)) (entry.installs ??= {})[id] = ref;
  }
  doc.targets[name] = entry;
  saveRelayTargets(s.home, doc);
  out(`Relay target ${name} (${type}) saved to ${relayTargetsPath(s.home)} (0600).`);
  return 0;
}

async function relayStartCmd(s, flags) {
  const intervalMs = flags['interval-ms'] === undefined ? 5000 : Number(flags['interval-ms']);
  if (!Number.isInteger(intervalMs) || intervalMs < 100 || intervalMs > 300000) {
    throw new CliError(2, '--interval-ms must be an integer from 100 to 300000');
  }
  if (probeRelayLock(s.home).held) {
    throw new CliError(1, 'Shared relay is already running (relay.lock is held).');
  }
  fs.mkdirSync(s.home, { recursive: true, mode: 0o700 });
  try { fs.unlinkSync(relayPidPath(s.home)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
  const logFd = fs.openSync(relayLogPath(s.home), fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND | (fs.constants.O_NOFOLLOW || 0), 0o600);
  fs.fchmodSync(logFd, 0o600);
  const baseUrl = flags.url ? String(flags.url).replace(/\/+$/, '') : s.url;
  const child = spawn(
    process.execPath,
    [path.join(s.root, 'src', 'cli.js'), '_relay-daemon', '--url', baseUrl, '--interval-ms', String(intervalMs)],
    {
      detached: true,
      stdio: ['ignore', logFd, logFd],
      env: { ...s.env, BOARD_ROOT: s.root, BOARD_HOME: s.home, BOARD_URL: baseUrl },
    },
  );
  let childExited = false;
  child.once('exit', () => { childExited = true; });
  child.unref();
  fs.closeSync(logFd);

  // Wait for the child to write relay.pid (which happens strictly AFTER it acquires relay.lock)
  // before probing relay.lock, so we never race with our own child for the lock.
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    if (childExited) break;
    const pid = readRelayPid(s.home);
    if (pid === child.pid && probeRelayLock(s.home).held) {
      const svc = readRelayService(s.home);
      saveRelayService(s.home, {
        board_url: baseUrl,
        service_type: svc?.service_type && svc.service_type !== 'none' ? svc.service_type : 'pid',
        service_path: svc?.service_path ?? null,
        loaded: Boolean(svc?.loaded),
        bound_agents: svc?.bound_agents || [],
      });
      out(`Shared relay started (pid ${pid}).`);
      return 0;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new CliError(1, `Shared relay failed to start; check ${relayLogPath(s.home)}.`);
}

async function relayInstallServiceCmd(s, flags) {
  try {
    assertNotNpxRoot(s.root, 'board relay install-service');
  } catch (e) {
    throw new CliError(2, e.message);
  }
  let svcType = String(flags.type || 'auto');
  if (svcType === 'auto') {
    svcType = process.platform === 'darwin' ? 'launchd' : process.platform === 'linux' ? 'systemd' : 'pid';
  }
  if (!['launchd', 'systemd', 'pid'].includes(svcType)) {
    throw new CliError(2, '--type must be auto, launchd, systemd, or pid');
  }
  const intervalMs = flags['interval-ms'] === undefined ? 5000 : Number(flags['interval-ms']);
  if (!Number.isInteger(intervalMs) || intervalMs < 100 || intervalMs > 300000) {
    throw new CliError(2, '--interval-ms must be an integer from 100 to 300000');
  }
  const baseUrl = flags.url ? String(flags.url).replace(/\/+$/, '') : s.url;
  const existing = readRelayService(s.home);
  const bound = new Set(existing?.bound_agents || []);
  if (flags.agents) {
    for (const a of String(flags.agents).split(',').map((x) => x.trim()).filter(Boolean)) {
      if (!AGENT_ID.test(a)) throw new CliError(2, `invalid agent id: ${a}`);
      bound.add(a);
    }
  }
  const noLoad = Boolean(flags['no-load']);
  const homeDir = s.env.HOME || os.homedir();
  let servicePath = null;
  let loaded = false;

  if (svcType === 'launchd') {
    const dir = s.env.BOARD_SERVICE_DIR || path.join(homeDir, 'Library', 'LaunchAgents');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    servicePath = path.join(dir, LAUNCHD_PLIST_NAME);
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>io.openboard.relay</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEsc(process.execPath)}</string>
    <string>${xmlEsc(path.join(s.root, 'src', 'cli.js'))}</string>
    <string>_relay-daemon</string>
    <string>--url</string><string>${xmlEsc(baseUrl)}</string>
    <string>--interval-ms</string><string>${intervalMs}</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>BOARD_ROOT</key><string>${xmlEsc(s.root)}</string>
    <key>BOARD_HOME</key><string>${xmlEsc(s.home)}</string>
    <key>BOARD_URL</key><string>${xmlEsc(baseUrl)}</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>${xmlEsc(relayLogPath(s.home))}</string>
  <key>StandardErrorPath</key><string>${xmlEsc(relayLogPath(s.home))}</string>
</dict>
</plist>
`;
    fs.writeFileSync(servicePath, plist, { mode: 0o600 });
    if (!noLoad) {
      const uid = typeof process.getuid === 'function' ? process.getuid() : '';
      const r = spawnSync('launchctl', ['bootstrap', `gui/${uid}`, servicePath], { encoding: 'utf8' });
      if (r.status !== 0) throw new CliError(1, `launchctl bootstrap failed: ${(r.stderr || r.stdout || '').trim()}`);
      loaded = true;
    }
  } else if (svcType === 'systemd') {
    const dir = s.env.BOARD_SERVICE_DIR || path.join(homeDir, '.config', 'systemd', 'user');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    servicePath = path.join(dir, SYSTEMD_UNIT_NAME);
    const unit = `[Unit]
Description=OpenBoard host push relay
After=network.target

[Service]
Type=simple
Environment=${systemdQuote(`BOARD_ROOT=${s.root}`)}
Environment=${systemdQuote(`BOARD_HOME=${s.home}`)}
Environment=${systemdQuote(`BOARD_URL=${baseUrl}`)}
ExecStart=${systemdQuote(process.execPath)} ${systemdQuote(path.join(s.root, 'src', 'cli.js'))} _relay-daemon --url ${systemdQuote(baseUrl)} --interval-ms ${intervalMs}
Restart=on-failure
RestartSec=3

[Install]
WantedBy=default.target
`;
    fs.writeFileSync(servicePath, unit, { mode: 0o600 });
    if (!noLoad) {
      spawnSync('systemctl', ['--user', 'daemon-reload'], { encoding: 'utf8' });
      const r = spawnSync('systemctl', ['--user', 'enable', '--now', SYSTEMD_UNIT_NAME], { encoding: 'utf8' });
      if (r.status !== 0) throw new CliError(1, `systemctl enable failed: ${(r.stderr || r.stdout || '').trim()}`);
      loaded = true;
    }
  }

  saveRelayService(s.home, {
    board_url: baseUrl,
    service_type: svcType,
    service_path: servicePath,
    loaded,
    bound_agents: [...bound],
  });
  if (svcType === 'pid' && !noLoad) {
    await relayStartCmd(s, flags);
  }
  out(`Shared relay service installed (${svcType}${servicePath ? `: ${servicePath}` : ''}).`);
  return 0;
}

async function relayCmd(s, sub, rest, flags) {
  if (sub === 'target') {
    return relayTargetCmd(s, rest[0], rest[1], flags);
  }
  if (sub === 'once') {
    const baseUrl = flags.url ? String(flags.url).replace(/\/+$/, '') : s.url;
    const res = await runRelayOnce({ home: s.home, baseUrl });
    if (flags.json) json(res);
    else out(`relay once: delivered=${res.delivered} checking=${res.checking} failed=${res.failed} skipped=${res.skipped} errors=${res.errors}`);
    return res.errors > 0 ? 1 : 0;
  }
  if (sub === 'start') {
    return relayStartCmd(s, flags);
  }
  if (sub === 'stop') {
    const stopped = await stopSharedRelay(s.home, { env: s.env });
    if (!stopped.ok) throw new CliError(1, stopped.note);
    try { fs.unlinkSync(relayPidPath(s.home)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    out('Shared relay stopped.');
    return 0;
  }
  if (sub === 'status') {
    const svc = readRelayService(s.home);
    const pid = readRelayPid(s.home);
    const lockHeld = probeRelayLock(s.home).held;
    const running = lockHeld || Boolean(pid && isPidAlive(pid) && lockHeld);
    const targetsDoc = fs.existsSync(relayTargetsPath(s.home)) ? loadRelayTargets(s.home) : { targets: {} };
    const stateDoc = fs.existsSync(relayStatePath(s.home)) ? loadRelayState(s.home) : { items: {} };
    const info = {
      running,
      pid: running ? pid : null,
      lock_held: lockHeld,
      service_type: svc?.service_type || 'none',
      service_path: svc?.service_path ?? null,
      bound_agents: svc?.bound_agents || [],
      targets_count: Object.keys(targetsDoc.targets).length,
      state_items: Object.keys(stateDoc.items).length,
    };
    if (flags.json) json(info);
    else out(`relay: ${info.running ? `running (pid ${info.pid ?? 'unknown'})` : 'stopped'}, service=${info.service_type}, bound_agents=${info.bound_agents.length}, targets=${info.targets_count}`);
    return 0;
  }
  if (sub === 'install-service') {
    return relayInstallServiceCmd(s, flags);
  }
  if (sub === 'uninstall-service') {
    const stopped = await stopSharedRelay(s.home, { env: s.env });
    if (!stopped.ok) throw new CliError(1, `Cannot uninstall relay service while still running: ${stopped.note}`);
    const svc = readRelayService(s.home);
    if (svc?.service_path && fs.existsSync(svc.service_path)) {
      const base = path.basename(svc.service_path);
      if (base === LAUNCHD_PLIST_NAME || base === SYSTEMD_UNIT_NAME) fs.unlinkSync(svc.service_path);
    }
    try { fs.unlinkSync(relayPidPath(s.home)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (svc && Array.isArray(svc.bound_agents) && svc.bound_agents.length > 0) {
      saveRelayService(s.home, { ...svc, service_type: 'none', service_path: null, loaded: false });
    } else {
      try { fs.unlinkSync(relayServicePath(s.home)); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
    out('Shared relay service uninstalled.');
    return 0;
  }
  throw new CliError(2, 'usage: board relay target|once|start|stop|status|install-service|uninstall-service');
}

async function relayDaemonCmd(s, flags) {
  const intervalMs = flags['interval-ms'] === undefined ? 5000 : Number(flags['interval-ms']);
  const baseUrl = flags.url ? String(flags.url).replace(/\/+$/, '') : s.url;
  const loop = startRelayLoop({
    home: s.home,
    baseUrl,
    intervalMs,
    onError: (e) => err(`relay: ${mask(e.message)}`),
  });
  fs.writeFileSync(relayPidPath(s.home), `${process.pid}\n`, { mode: 0o600 });
  fs.chmodSync(relayPidPath(s.home), 0o600);
  await new Promise((resolve) => {
    const shutdown = () => {
      loop.stop().finally(() => {
        try { fs.unlinkSync(relayPidPath(s.home)); } catch {}
        resolve();
      });
    };
    process.once('SIGTERM', shutdown);
    process.once('SIGINT', shutdown);
  });
  return 0;
}

const HELP = `board: the OpenBoard command line

Local mode (zero server, zero Docker — requires Node 24+):
  board --workspace DIR first-run [--preset NAME] [--port N] [--open] [--wait[=SECONDS]]
                                        install or resume, optionally open the owner's browser
                                        --wait waits up to 120 seconds for just the welcome reply
  board --workspace DIR open             open the owner's browser without touching agent replies
  board --workspace DIR <command>       use the same private local board for later commands
  board up [--port 8080] [--public-url URL] [--tz ZONE] [--foreground] [--seed]
                                        start local SQLite OpenBoard and print a one-time login link
                                        new local boards use --tz, BOARD_TZ or the computer time zone, in that order
                                        --seed adds three sample cards only to an empty board
  board down [--force]                  stop the local OpenBoard server (and unload its service)
  board status [--json]                 show current mode, health, URL, database path and PID
  board service install|uninstall|status [--type auto|launchd|systemd] [--no-load]
                                        manage auto-start background service for local mode

Owner and setup:
  board detect [--json]                 read-only check for Node 24, SQLite, Docker and local agent clients
  board setup [--port 8080] [--public-url URL] [--tz UTC]   write .env for Docker + PostgreSQL mode
  board doctor                          check local mode or Docker mode health and the running board
  board init [--project NAME]           create the first project and print the owner login link
  board login-link                      print a fresh one-time owner login link
  board project add <name> | list
  board project sync-icons [--t3-db FILE]
                                        copy the project icons T3 Code shows on this computer to the board
  board agent add <id> (--kind <kind> | --preset claude-code|codex|cursor|gemini-cli|t3|openbot|generic)
                  [--channel pull|push-<name> --route JSON] [--label L] [--entry FILE]
                  [--projects a,b] [--actions x,y]
                  [--with-hook [--hook-config FILE] [--hook-format json|toml]]
  board agent remove <id> [--force] [--local]
  board agent route <id> --channel pull|push-<name> [--route JSON]
  board agent list [--json]
  board agent access <id> [--json]      show an agent's read and write switches and the latest changes
  board agent access <id> read|write on|off [--hours N]
                                        turn a switch on or off (--hours: on only for that long)
  board agent access <id> off           turn both switches off at once (the token stays)
  board agent access undo <change-id>   put one change back
  board relay target add|list|remove ...
  board relay once|start|stop|status|install-service|uninstall-service
  board invite [--projects a,b] [--actions x,y] [--minutes 60]
  board questions [--json]              open questions from agents
  board reply QUESTION_ID "ANSWER" | --option CHOICE   answer as the owner (same as the page)
  board audit [--limit 50] [--before ID] [--json]
  board sessions revoke                 sign the owner out everywhere
  board doctor <agent_id> [--deep]      zero-residue check for one agent (exit 0 only on zero hits)
  board uninstall [--check] [--force] [--deep] [--local|--docker] [--json (local uninstall only)]
                                        remove agents, server/containers, volumes, images and files
                                        with --workspace only --check runs; AGENT_INSTALL.md covers retiring one

Agents (--as <id>, or BOARD_AGENT):
  board join --code <invite> --id <id> (--kind <kind> | --preset NAME) [--url URL] [--entry FILE]
             [--with-hook [--hook-config FILE] [--hook-format json|toml]]
  board mcp --as <id>                   run a local stdio MCP bridge (no plaintext token in MCP config)
  board whoami | projects | cards [PROJECT] [--state S]
  board search "WORDS" [--project P] [--limit N] [--cursor C]
  board card read PROJECT KEY
  board card write PROJECT KEY --base <write_base|new> [--title T] [--state S] [--body B | --body-file F]
                   [--ask Q] [--suggest S] [--option CHOICE]... [--clear-options]
                   [--step NAME[:todo|doing|done|stop]]... [--steps-json JSON] [--clear-steps]
                   [--due ISO8601] [--look | --look=false] [--preview-url HTTPS_URL]
  board ask PROJECT "QUESTION" [--card KEY] [--option ANSWER]...
  board todo list PROJECT [--state open|done|parked|dropped] [--cursor C]
  board todo add PROJECT "TITLE" [--note T] [--copy T | --link HTTPS_URL] [--date YYYY-MM-DD] [--word W] [--card KEY]
  board todo edit PROJECT ID --rev N [--title T] [--note T] [--copy T] [--link URL] [--date D] [--word W]
  board todo done PROJECT ID --proof TEXT
  board replies [--after N] [--limit N]
  board ack REPLY_ID... [--status delivered|checking|failed] [--refusal TEXT]
  board speed [--days 1-31] [--dry-run]
                                        send this computer's reply speed per model, read from its Claude Code
                                        and Codex logs (numbers and model names only; run it hourly with cron)
  board leave --as <id>                 revoke your own token and undo your install

Exit codes: 0 done; 1 refused, failed or residue found; 2 usage error or the board cannot be reached.`;

// The position where each text command's free text starts. Only that text may say "--workspace" after "--".
const TEXT_AT = new Map([['ask', 2], ['reply', 2], ['search', 1], ['todo add', 3]]);

export async function main(argv, env = process.env) {
  const { pos, flags } = parseArgs(argv);
  const [cmd, sub, ...rest] = pos;
  // bin/board takes a leading --workspace. One that arrives here would be ignored, and the command would act on the
  // default board.
  // `reply --option` sends the option and ignores any text, so nothing after it is free text.
  const ignoresText = cmd === 'reply' && flags.option !== undefined;
  const textAt = (!ignoresText && TEXT_AT.get(cmd === 'todo' ? `todo ${sub}` : cmd)) || Infinity;
  if (flags.workspace !== undefined || pos.slice(0, textAt).some((a) => /^--workspace(=|$)/.test(a))) {
    throw new CliError(2, 'Use --workspace DIR before the command: board --workspace DIR <command>. Nothing was changed.');
  }
  const allowConflict = !cmd || flags.help || ['help', 'status', '_stop-local', '_clean-local-files', '_uninstall-agents', '_list-manifest-paths', '_stop-relay', '_clean-relay-files'].includes(cmd);
  const s = settings(env, { allowConflict });
  const as = flags.as ?? env.BOARD_AGENT ?? null;
  if (!cmd || flags.help || cmd === 'help') {
    out(HELP);
    return 0;
  }
  switch (cmd) {
    case 'open':
    case 'first-run': {
      if (sub || !env.BOARD_WORKSPACE) throw new CliError(2, 'usage: board --workspace DIR first-run [--preset NAME] [--port N] [--open] [--wait[=SECONDS]]');
      const result = await firstRun(s, flags, {
        openOnly: cmd === 'open',
        applyPreset,
        notice: err,
        waiting: (seconds) => err(`Waiting for your answer to "Your first task" in the browser (up to ${seconds}s). Ctrl+C to pause.`),
        connect(signal) {
          const local = { ...settings(env), signal };
          return {
            admin: async (method, route, body) => must(await admin(local, method, route, body), 'Checking the local board'),
            instructions: (id) => entryBlock(id, [
              ...entryLines(local, id, local.publicUrl),
              `During setup use \`${boardCommand(local)} first-run --wait\` for the welcome card. Leave general replies and ack commands for later work.`,
            ]),
            agent: async (token, route, body) => must(await call(local, body ? 'POST' : 'GET', '/api/v1/' + route,
              { token, body }), route),
          };
        },
      });
      json(result);
      return 0;
    }
    case 'up': {
      let res;
      try {
        res = await localUp({
          root: s.root,
          home: s.home,
          env: s.env,
          port: flags.port,
          publicUrl: flags['public-url'],
          tz: flags.tz,
          foreground: Boolean(flags.foreground),
          seed: flags.seed === true,
        });
      } catch (e) {
        throw new CliError(2, e.message);
      }
      if (res.foreground) return res.exitCode;
      if (flags.json) {
        json(res);
        return 0;
      }
      out(`OpenBoard local server ${res.alreadyRunning ? 'already running' : 'started'} (pid ${res.pid ?? 'unknown'}) at ${res.url}`);
      out(`Database: ${res.dbPath}`);
      if (res.loginUrl) {
        out('Owner login link (works once):');
        out(res.loginUrl);
      }
      return 0;
    }
    case 'down': {
      const stopped = await stopLocalServer({ home: s.home, env: s.env, force: Boolean(flags.force) });
      if (!stopped.ok) throw new CliError(1, stopped.note);
      out(stopped.note);
      return 0;
    }
    case 'status': {
      const st = await getBoardStatus({ root: s.root, home: s.home, env: s.env });
      if (flags.json) {
        json(st);
        return st.mode === 'conflict' ? 2 : 0;
      }
      if (st.mode === 'conflict') {
        out('mode: conflict');
        out(`local: ${st.local_env}`);
        out(`docker: ${st.docker_env}`);
        out(`recovery: ${st.recovery}`);
        return 2;
      }
      out(`mode: ${st.mode}`);
      if (st.mode === 'none') {
        out('status: not configured (run "./bin/board up" for local mode or "./bin/board setup" for Docker mode)');
        return 0;
      }
      out(`running: ${st.running}`);
      out(`healthy: ${st.healthy}`);
      if (st.url) out(`url: ${st.url}`);
      if (st.db_path) out(`database: ${st.db_path}`);
      if (st.pid) out(`pid: ${st.pid}`);
      if (st.service_type && st.service_type !== 'none') {
        out(`service: ${st.service_type} (${st.service_loaded ? 'loaded' : 'installed, not loaded'})`);
      }
      return 0;
    }
    case 'service': {
      if (sub === 'install') {
        let info;
        try {
          info = await localServiceInstall({
            root: s.root,
            home: s.home,
            env: s.env,
            type: flags.type || 'auto',
            noLoad: Boolean(flags['no-load']),
          });
        } catch (e) {
          const recovery = env.BOARD_WORKSPACE ? ' Check service status and run open in the original workspace to restart manually.' : '';
          throw new CliError(2, e.message + recovery);
        }
        if (flags.json) json(info);
        else out(`Local server service installed (${info.service_type}: ${info.service_path}${info.loaded ? ', loaded' : ', not loaded'}).`);
        return 0;
      }
      if (sub === 'uninstall') {
        let info;
        try {
          info = await localServiceUninstall({ home: s.home, env: s.env });
        } catch (e) {
          throw new CliError(1, e.message);
        }
        if (flags.json) json(info);
        else out('Local server service uninstalled.');
        return 0;
      }
      if (sub === 'status') {
        const svc = readServerService(s.home);
        const lockHeld = probeLocalServerLock(localLockPath(s.home)).held;
        const info = {
          service_type: svc?.service_type || 'none',
          service_path: svc?.service_path ?? null,
          loaded: Boolean(svc?.loaded),
          running: lockHeld,
        };
        if (flags.json) json(info);
        else out(`service: ${info.service_type}${info.service_path ? ` (${info.service_path})` : ''}, loaded=${info.loaded}, running=${info.running}`);
        return 0;
      }
      throw new CliError(2, 'usage: board service install|uninstall|status [--type auto|launchd|systemd] [--no-load]');
    }
    case '_local-doctor': {
      const res = await localDoctorCheck({ home: s.home });
      for (const l of res.lines) {
        const tag = l.level === 'ok' ? 'ok   ' : l.level === 'FAIL' ? 'FAIL ' : 'info ';
        out(`${tag} ${l.text}`);
      }
      return res.ok ? 0 : 1;
    }
    case '_stop-local': {
      const stopped = await stopLocalServer({ home: s.home, env: s.env, force: Boolean(flags.force) });
      if (!stopped.ok) throw new CliError(1, stopped.note);
      out(stopped.note);
      return 0;
    }
    case '_clean-local-files': {
      const cleaned = cleanupLocalFiles({ home: s.home, env: s.env, checkOnly: flags['dry-run'] });
      if (flags.json) json(cleaned);
      else if (cleaned.note) out(cleaned.note);
      return cleaned.ok ? 0 : 1;
    }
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
      if (sub === 'sync-icons') return syncIcons(s, flags);
      throw new CliError(2, 'usage: board project add <name> | board project list | board project sync-icons [--t3-db FILE]');
    }
    case 'agent': {
      if (sub === 'add') return agentAdd(s, rest[0], flags);
      if (sub === 'remove') return agentRemove(s, rest[0], flags);
      if (sub === 'route') return agentRoute(s, rest[0], flags);
      if (sub === 'access') return agentAccess(s, rest, flags);
      if (sub === 'list') {
        const r = must(await admin(s, 'GET', '/admin/agents'), 'Listing agents');
        const rows = r.agents.map(({ id, label, kind, channel, revoked_at, last_seen_at }) => ({ id, label, kind, channel, revoked_at, last_seen_at }));
        if (flags.json) json(rows);
        else for (const a of rows) out(`${a.id}\t${a.kind}\t${a.channel}\t${a.revoked_at ? `revoked ${a.revoked_at}` : 'active'}\tlast seen ${a.last_seen_at ?? 'never'}`);
        return 0;
      }
      throw new CliError(2, 'usage: board agent add|remove|route|access|list');
    }
    case 'relay':
      return relayCmd(s, sub, rest, flags);
    case '_relay-daemon':
      return relayDaemonCmd(s, flags);
    case '_stop-relay': {
      const stopped = await stopSharedRelay(s.home, { env: s.env });
      if (!stopped.ok) throw new CliError(1, stopped.note);
      out(stopped.note);
      return 0;
    }
    case '_clean-relay-files': {
      const cleaned = cleanupSharedRelayFiles(s.home, { removeTargets: true });
      if (!cleaned.ok) throw new CliError(1, cleaned.note);
      out(cleaned.note);
      return 0;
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
    case '_list-manifest-paths':
      return listManifestPaths(s);
    case '_uninstall-agents':
      return uninstallAgents(s, flags);
    case 'mcp': {
      const target = forAgent(s, as);
      const token = agentToken(s, as);
      return runStdioMcpBridge({ url: target.url, token });
    }
    case 'whoami': {
      const r = await call(forAgent(s, as), 'GET', '/api/v1/me', { token: agentToken(s, as) });
      json(r.data);
      return r.status === 200 ? 0 : 1;
    }
    case 'projects':
      return action(s, as, 'list_projects', {});
    case 'cards':
      return action(s, as, 'list_cards', { ...(sub ? { project: sub } : {}), ...(flags.state ? { state: flags.state } : {}) });
    case 'search': {
      const query = [sub, ...rest].filter((x) => x !== undefined).join(' ').trim();
      if (!query) throw new CliError(2, 'usage: board search "WORDS" [--project P] [--limit N] [--cursor C]');
      const input = { query };
      if (flags.project !== undefined) input.project = String(flags.project);
      if (flags.limit !== undefined) {
        const limit = Number(flags.limit);
        if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new CliError(2, '--limit must be an integer from 1 to 50');
        input.limit = limit;
      }
      if (flags.cursor !== undefined) input.cursor = String(flags.cursor);
      return action(s, as, 'search_cards', input);
    }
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
    case 'todo': {
      const [project, second] = rest;
      const usage = 'usage: board todo list PROJECT [--state open|done|parked|dropped] [--cursor C] | add PROJECT "TITLE" [--card KEY] | edit PROJECT ID --rev N | done PROJECT ID --proof TEXT  (add and edit take --note --copy --link --date --word; edit also --title)';
      const fields = () => Object.fromEntries(['title', 'note', 'copy', 'link', 'date', 'word']
        .filter((name) => flags[name] !== undefined)
        .map((name) => [name, flags[name] === '' ? null : String(flags[name])]));
      if (sub === 'list' && project) {
        const input = { project };
        if (flags.state !== undefined) input.state = String(flags.state);
        if (flags.cursor !== undefined) input.cursor = String(flags.cursor);
        return action(s, as, 'list_todos', input);
      }
      if (sub === 'add' && project && second) {
        const input = { project, ...fields(), title: rest.slice(1).join(' ').trim() };
        if (flags.card !== undefined) input.card = String(flags.card);
        return action(s, as, 'add_todo', input);
      }
      if (sub === 'edit' && project && second) {
        const rev = Number(flags.rev);
        if (!Number.isInteger(rev) || rev < 1) throw new CliError(2, '--rev is required: the rev you read with "todo list"');
        return action(s, as, 'edit_todo', { project, id: second, rev, ...fields() });
      }
      if (sub === 'done' && project && second) {
        if (flags.proof === undefined || flags.proof === true) throw new CliError(2, '--proof is required: what shows it is done');
        return action(s, as, 'complete_todo', { project, id: second, proof: String(flags.proof) });
      }
      throw new CliError(2, usage);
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
    case 'speed':
      return speed(s, as, flags);
    default:
      throw new CliError(2, `Unknown command: ${cmd}. Run: board help`);
  }
}

let isDirectMain = false;
if (process.argv[1]) {
  try {
    isDirectMain = fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1]);
  } catch {
    isDirectMain = false;
  }
}
if (isDirectMain) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      err(`board: ${mask(e.message)}`);
      process.exit(e instanceof CliError ? e.exitCode : 2);
    },
  );
}
