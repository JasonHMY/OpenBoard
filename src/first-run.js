import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { allows } from './access.js';
import { parsePgBigInt } from './ids.js';
import {
  agentsDir, beginEntry, finishEntry, insertBlock, manifestPath, markerBegin, newManifest, readManifest, readToken,
  tokenPath, writeToken,
} from './install.js';
import { acquireLocalServerLock, probeLocalServerLock } from './local-lock.js';
import { isPortBusy, localDbPath, localDoctorCheck, localLockPath, localUp, readLocalEnv } from './local-server.js';
import { AGENT_TOKEN, isSecretShape, sha256 } from './secrets.js';

const project = 'general';
const actions = ['list_projects', 'list_cards', 'read_card', 'write_card', 'ask_owner', 'fetch_replies', 'ack_replies'];
const ask = 'What would you like me to work on first?';
const title = 'Your first task';
const options = ['Show me around', 'Explain customization'];
const stat = (file) => fs.lstatSync(file, { throwIfNoEntry: false });

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

// A failed launch leaves the board as it is. Say what exists and how the owner gets in, never the link itself.
function openFailed(url, command, agent, status) {
  return [
    'Could not open the browser for --open. This is not a failed install. The private board is running at ' + url + '.',
    ...(status === 'waiting' ? ['The agent ' + agent + ' and the card "Your first task" are saved. It is waiting for the owner\'s answer and nothing is delivered yet.'] : []),
    ...(status === 'delivered' ? ['The welcome answer was already received.'] : []),
    'Do not reinstall or remove anything.',
    'With a desktop, the owner can run:',
    '  ' + command + ' open',
    'Without a desktop, only the owner runs this, in a private terminal on this computer. It prints a sign-in secret, so agents must not run it or read its output:',
    '  ' + command + ' login-link',
    ...(status === 'waiting' ? ['Then receive the answer with:', '  ' + command + ' first-run --wait'] : []),
  ].join('\n');
}

async function openBrowser(api, url, env, command, agent, status) {
  const link = await api.admin('POST', '/admin/login-links', {});
  const prefix = url + '/login#t=';
  if (!link.url?.startsWith(prefix) || !isSecretShape(link.url.slice(prefix.length), 'wbl')) {
    throw new Error('The login address does not match this local board. Check the installation.');
  }
  // The owner signs in on their desktop. Never echo launcher diagnostics or fetch the link here.
  const desktop = { ...env, HOME: env.BOARD_DESKTOP_HOME || env.HOME };
  delete desktop.XDG_CONFIG_HOME;
  const launcher = process.platform === 'darwin' ? 'open' : 'xdg-open';
  const result = spawnSync(launcher, [link.url], { env: desktop, stdio: 'ignore', timeout: 15000 });
  if (result.status !== 0) throw new Error(openFailed(url, command, agent, status));
}

// fetch_replies claims every returned item, even unrelated tasks. The answer comes from
// read_card. Use the local installer's audit trail only to identify the exact receipt.
async function findReply(api, saved, card) {
  let before = '';
  let match;
  for (;;) {
    const { entries } = await api.admin('GET', '/admin/audit?limit=20' + before);
    for (const event of entries) {
      // The card update and reply.send share a transaction timestamp, including when the
      // owner answered before the installer could checkpoint the open question id.
      if (event.at < card.answered_at) return match;
      if (event.at !== card.answered_at || event.actor !== 'owner' || event.action !== 'reply.send' ||
          event.project !== project || event.detail?.agent !== saved.preset || event.detail.text !== card.last_answer) continue;
      const question = parsePgBigInt(event.detail.question_id_str);
      const reply = parsePgBigInt(/^reply:([0-9]+)$/.exec(event.target)?.[1]);
      if (!question || !reply || (saved.question && question !== saved.question)) continue;
      if (match) throw new Error('Ambiguous welcome replies. Check the original answer with the owner.');
      match = { question, reply };
    }
    if (entries.length < 20) return match;
    const next = parsePgBigInt(entries.at(-1).id_str);
    if (!next || before === '&before=' + next) throw new Error('Cannot identify the welcome reply. Check the board.');
    before = '&before=' + next;
  }
}

async function welcome(api, act, saved, save) {
  const id = saved.preset;
  const key = 'welcome-' + id;
  const read = async () => (await act('read_card', { project, key })).card;
  let card = await read();
  if (card === null && !saved.question) {
    // --base new. The you card itself creates the question in the same transaction.
    save({ creating: true });
    const created = await act('write_card', { project, key, base: null, title, state: 'you', ask, options });
    if (!created.ok || created.status !== 'adopted') throw new Error('Card write was not confirmed. Check the board.');
    card = await read();
  }
  if ((!saved.question && !saved.creating) || card?.holder !== id || card.key !== key || card.project !== project ||
      card.title !== title || card.ask !== ask || JSON.stringify(card.options) !== JSON.stringify(options)) {
    throw new Error('The welcome card is missing or changed. Check it with the owner. Nothing was overwritten.');
  }
  if (!saved.question && card.state === 'you') {
    const { questions } = await api.admin('GET', '/admin/questions');
    const q = questions.find((q) => q.source === 'card_you' && q.agent_id === id && q.project === project &&
      q.key === key && q.body === ask);
    if (q && parsePgBigInt(q.id_str)) save({ question: q.id_str });
    else if (card.version === 1) throw new Error('Could not identify the original welcome question. Check the card.');
  }
  // read_card masks the answer during the owner's undo window. Avoid claiming any inbox items until it closes.
  if (card.state === 'you') return { status: 'waiting' };
  if (card.state !== 'waiting' || !card.answered_at || !card.last_answer) throw new Error('Check the changed welcome card with the owner.');
  const match = await findReply(api, saved, card);
  if (!match || (saved.reply && (saved.reply !== match.reply || saved.answerBase !== card.write_base))) {
    throw new Error('Cannot verify the welcome answer. Use open and check the original reply with the owner before resuming.');
  }
  // Check the match again even after a lost response. ack_replies is idempotent for that exact id.
  if (!saved.reply) save({ ...match, answerBase: card.write_base });
  const { receipts } = await act('ack_replies', { receipts: [{ reply_id: saved.reply, status: 'delivered' }] });
  if (receipts?.length !== 1 || String(receipts[0].reply_id) !== saved.reply || receipts[0].status !== 'delivered') {
    throw new Error('Delivery was not confirmed. Use open and check the original answer with the owner before resuming.');
  }
  save({ delivered: true });
  return { status: 'delivered', answer: card.last_answer };
}

const incomplete = 'Registration is incomplete. Keep the files and do not remove the agent. Use open to check agents and cards with the owner. Only consider a new empty workspace if this board has no work.';

async function identify(api, home, saved, entry, kind, url) {
  const id = saved.preset;
  const file = tokenPath(home, id);
  if (stat(agentsDir(home))?.isSymbolicLink() || stat(manifestPath(home, id))?.isSymbolicLink()) throw new Error(incomplete);
  let manifest = readManifest(home, id);
  if (!manifest) {
    if (saved.registered || stat(entry) || stat(file)) throw new Error(incomplete);
    manifest = { ...newManifest(id), board_url: url, board_instance_id: saved.instance };
    beginEntry(home, manifest, { type: 'site_agent_row', target: 'agents/' + id });
  }
  if (manifest.agent_id !== id || manifest.board_instance_id !== saved.instance || manifest.board_url !== url) {
    throw new Error('The saved agent or board instance does not match. Check the original installation.');
  }
  const site = manifest.entries.find((e) => e.type === 'site_agent_row');
  let secret = manifest.entries.find((e) => e.type === 'secret_ref');
  let marker = manifest.entries.find((e) => e.type === 'marker_block');
  if (site?.target !== 'agents/' + id || (secret && secret.path !== file) || (marker && marker.path !== entry)) {
    throw new Error(incomplete);
  }
  if (!stat(file)) {
    // A killed registration may have reached the server. Only retry a provably unused id.
    if (saved.registered || site.status !== 'pending' || marker || stat(entry) || (secret && secret.status !== 'pending') ||
        (await api.admin('GET', '/admin/agents')).agents.some((agent) => agent.id === id)) throw new Error(incomplete);
    secret ??= beginEntry(home, manifest, { type: 'secret_ref', path: file, key: null });
    const { token } = await api.admin('POST', '/admin/agents', {
      id, kind, channel: 'pull', permissions: { v: 1, projects: [project], actions },
    });
    if (!AGENT_TOKEN.test(token)) throw new Error(incomplete);
    // Store the one-time registration result before doing any other work.
    writeToken(home, id, token);
  }
  const st = stat(file);
  if (!secret || !st?.isFile() || st.mode & 0o077) throw new Error(incomplete);
  const token = readToken(home, id);
  if (!AGENT_TOKEN.test(token)) throw new Error(incomplete);
  const act = (name, body) => api.agent(token, name, body);
  const { agent, manifest: remote } = await act('me');
  if (agent?.id !== id || agent.kind !== kind || agent.channel !== 'pull') throw new Error('Agent identity or channel changed. Check whoami.');
  const p = agent.permissions;
  if (!Array.isArray(p.projects) || p.projects.length !== 1 || p.projects[0] !== project ||
      !Array.isArray(p.actions) || !actions.every((a) => allows(p.actions, a))) {
    throw new Error('Agent permissions changed. Use open to check the board with the owner. No access was added.');
  }
  if (!saved.registered) {
    // Only a verified token for this instance can complete pending local steps.
    for (const e of [site, secret]) {
      if (e.status === 'pending') finishEntry(home, manifest, e);
    }
    if (!marker && stat(entry)) throw new Error(incomplete);
    marker ??= beginEntry(home, manifest, { type: 'marker_block', path: entry, marker: 'wb-agent:' + id });
    if (marker.status === 'pending') {
      const block = api.instructions(id);
      if (!stat(entry)) finishEntry(home, manifest, marker, insertBlock(entry, id, block));
      else if (stat(entry).isFile() && fs.readFileSync(entry, 'utf8') === block + '\n') {
        finishEntry(home, manifest, marker, { created_file: true, created_dirs: 0, sep: '', sha256: sha256(block) });
      } else throw new Error(incomplete);
    }
  }
  if (![site, secret, marker].every((e) => e?.status === 'done') ||
      !stat(entry)?.isFile() || !fs.readFileSync(entry, 'utf8').includes(markerBegin(id))) throw new Error(incomplete);
  if (!saved.registered && !remote) await api.admin('PUT', '/admin/agents/' + id + '/manifest', { manifest });
  return act;
}

export async function firstRun(s, flags, options) {
  const seconds = flags.wait === true ? 120 : Number(flags.wait ?? 0);
  if (flags.wait !== undefined && (!Number.isInteger(seconds) || seconds < 1 || seconds > 120)) {
    throw new Error('Use --wait for two minutes or --wait=SECONDS from 1 to 120.');
  }
  const session = {};
  const result = await runOnce(s, flags, options, session);
  if (!seconds || result.status !== 'waiting') return result;

  options.waiting(seconds);
  const signal = AbortSignal.timeout(seconds * 1000);
  session.signal = signal;
  try {
    for (;;) {
      // Sleep outside the workspace lock. Only the initial pass may start a server or open a browser.
      await delay(Math.min(1500, seconds * 500), undefined, { signal });
      const next = await runOnce(s, { preset: result.agent }, options, session);
      if (next.status !== 'waiting') return next;
    }
  } catch (error) {
    if (signal.aborted) return result;
    throw error;
  }
}

async function runOnce(s, flags, { openOnly, applyPreset, command, connect, notice }, session) {
  const { signal } = session;
  const { root, home, env } = s;
  const dir = env.BOARD_WORKSPACE;
  const folder = stat(dir);
  if (!folder?.isDirectory() || folder.uid !== process.getuid() || (folder.mode & 0o077) ||
      dir === root || dir.startsWith(root + path.sep) || home !== path.join(dir, 'data') || /[\r\n]/.test(dir)) {
    throw new Error('Use a private directory (mode 700) outside the OpenBoard checkout for --workspace.');
  }
  if (Object.keys(flags).some((f) => !['preset', 'port', 'open', 'wait'].includes(f)) || (flags.open !== undefined && flags.open !== true)) {
    throw new Error('first-run accepts only --preset NAME, --port N, --open and --wait[=SECONDS].');
  }
  const file = path.join(dir, 'first-run.json');
  if (openOnly && (Object.keys(flags).length || !stat(file))) throw new Error('Use open without options in an existing first-run workspace.');
  const projectDir = path.join(dir, 'project');
  const lock = acquireLocalServerLock(path.join(dir, '.first-run.lock'));
  try {
    const existing = stat(file);
    if (existing && !existing.isFile()) throw new Error('Check the first-run record before resuming.');
    const saved = existing ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
    if (signal && (saved.instance !== session.instance || (session.question && saved.question !== session.question))) {
      throw new Error('The original board instance or welcome question changed during the wait.');
    }
    if (signal && (!saved.registered || !probeLocalServerLock(localLockPath(home)).held)) {
      throw new Error('The local board stopped. Resume from the original checkout with open, then first-run --wait.');
    }
    if (openOnly && !saved.instance) throw new Error('Finish starting the board with first-run before opening it.');
    const save = (fields) => {
      const tmp = file + '.' + process.pid;
      fs.writeFileSync(tmp, JSON.stringify(Object.assign(saved, fields)) + '\n', { flag: 'wx', mode: 0o600 });
      fs.renameSync(tmp, file);
    };
    if (!existing && (s.mode !== 'none' || stat(home) || stat(projectDir))) {
      throw new Error('Existing installation or project found. Keep it intact and check status in the original directory.');
    }
    if (existing && (saved.root !== root || !saved.preset || (flags.preset && saved.preset !== flags.preset))) {
      throw new Error('Use the original checkout and agent preset for this installation.');
    }
    const preset = saved.preset ?? flags.preset;
    const spec = applyPreset({ preset });
    if (!spec.entry) throw new Error('Choose a project preset with --preset, for example codex, claude-code or gemini-cli.');
    const entry = path.join(projectDir, spec.entry);
    if ([home, env.HOME, projectDir, path.dirname(entry)].some((p) => stat(p)?.isSymbolicLink())) {
      throw new Error('Use real directories inside the workspace. Symlinks are not supported.');
    }
    const cfg = readLocalEnv(home);
    const port = Number(flags.port ?? saved.port ?? await freePort());
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('--port must be from 1024 to 65535');
    const url = 'http://127.0.0.1:' + port;
    if ((saved.instance && (!cfg || !stat(localDbPath(home))?.isFile())) ||
        (cfg && (port !== saved.port || cfg.MODE !== 'local-sqlite' || cfg.BOARD_PUBLIC_URL !== url ||
          cfg.BOARD_PORT !== String(port) || cfg.DATABASE_URL !== 'sqlite:' + localDbPath(home) || !cfg.BOARD_ADMIN_KEY))) {
      throw new Error('Local settings or database changed. Check the original directory and saved port. Do not reinstall.');
    }
    if (!cfg && await isPortBusy(port)) throw new Error('port ' + port + ' is in use. Omit --port or select a free port.');
    if (!existing) notice('Creating a new private board in this workspace only. Default and older boards are not checked or imported. For existing cards, use the original directory.');
    if (!cfg) save({ root, preset, port });
    if (!signal && !probeLocalServerLock(localLockPath(home)).held) {
      if (cfg && await isPortBusy(port)) throw new Error('Saved port ' + port + ' is in use. Free it before resuming this board.');
      await localUp({ root, home, env, port, bootstrap: false });
    }
    if (!signal && (!(await localDoctorCheck({ home })).ok || !probeLocalServerLock(localLockPath(home)).held)) {
      throw new Error('Local board check failed. Run doctor in the same workspace.');
    }
    const api = connect(signal);
    const info = await api.admin('GET', '/admin/info');
    if (!info.board_instance_id || info.public_url !== url || (saved.instance && saved.instance !== info.board_instance_id)) {
      throw new Error('Unexpected board instance or address. Check the original workspace.');
    }
    if (!saved.instance) save({ instance: info.board_instance_id });
    if (openOnly) {
      await openBrowser(api, url, env, command);
      return { status: 'opened', url };
    }
    if (!saved.registered) await api.admin('POST', '/admin/projects', { name: project });
    const act = await identify(api, home, saved, entry, spec.kind, url);
    if (!saved.registered) save({ registered: true });
    const result = saved.delivered ? { status: 'delivered' } : await welcome(api, act, saved, save);
    session.instance = saved.instance;
    session.question = saved.question;
    if (flags.open) {
      try { await openBrowser(api, url, env, command, preset, result.status); }
      catch (error) {
        if (!result.answer) throw error;
        result.browser = 'failed';
        notice('Answer delivered. Use open on the local desktop to retry the browser handoff.');
      }
    }
    return { ...result, url, agent: preset, entry };
  } finally {
    lock.release();
  }
}
