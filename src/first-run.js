import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { allows } from './access.js';
import { parsePgBigInt } from './ids.js';
import { markerBegin, readManifest, readToken, registrationConfirmed, tokenPath } from './install.js';
import { acquireLocalServerLock, probeLocalServerLock } from './local-lock.js';
import { isPortBusy, localDbPath, localDoctorCheck, localLockPath, localUp, readLocalEnv } from './local-server.js';
import { isSecretShape } from './secrets.js';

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

async function openBrowser(api, url, env) {
  const link = await api.admin('POST', '/admin/login-links', {});
  const prefix = url + '/login#t=';
  if (!link.url?.startsWith(prefix) || !isSecretShape(link.url.slice(prefix.length), 'wbl')) {
    throw new Error('The login address does not match this local board. Check the installation.');
  }
  // The owner signs in on their desktop. Never echo launcher diagnostics or fetch the link here.
  const desktop = { ...env, HOME: env.BOARD_DESKTOP_HOME || env.HOME };
  delete desktop.XDG_CONFIG_HOME;
  const command = process.platform === 'darwin' ? 'open' : 'xdg-open';
  const result = spawnSync(command, [link.url], { env: desktop, stdio: 'ignore', timeout: 15000 });
  if (result.status !== 0) throw new Error('Could not open the browser. Retry first-run --open on the local desktop.');
}

async function findReply(act, saved, card) {
  let after = '0';
  let match;
  for (;;) {
    const page = await act('fetch_replies', { after });
    if (page.board_instance_id !== saved.instance) throw new Error('Reply came from a different board instance.');
    for (const r of page.replies) {
      if (r.message_type !== 'reply' || r.project !== project || r.key !== card.key || r.question !== ask) continue;
      if (saved.question) {
        if (r.question_id_str === saved.question) return r;
        continue;
      }
      // A crash can precede the question checkpoint. The reply and card answer share a transaction timestamp.
      if (r.created_at !== card.answered_at || r.text !== card.last_answer || !parsePgBigInt(r.question_id_str)) continue;
      if (match) throw new Error('Ambiguous welcome replies. Check the original answer with the owner.');
      match = r;
    }
    if (!page.has_more) return match;
    const next = parsePgBigInt(page.next_after_str);
    if (!next || BigInt(next) <= BigInt(after)) throw new Error('Cannot continue reading replies. Check the board.');
    after = next;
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
  if (!saved.reply) {
    const reply = await findReply(act, saved, card);
    if (!reply) return { status: 'waiting' };
    if (reply.text !== card.last_answer || !parsePgBigInt(reply.reply_id_str)) throw new Error('The welcome answer changed. Check the card.');
    // Save before sending. If the response is lost, ack_replies is idempotent for this exact id.
    save({ question: reply.question_id_str, reply: reply.reply_id_str, answerBase: card.write_base });
  }
  if (saved.answerBase !== card.write_base) throw new Error('The card changed before delivery was confirmed. Check the original answer.');
  const { receipts } = await act('ack_replies', { receipts: [{ reply_id: saved.reply, status: 'delivered' }] });
  if (receipts?.length !== 1 || String(receipts[0].reply_id) !== saved.reply || receipts[0].status !== 'delivered') {
    throw new Error('Delivery was not confirmed. Check the original answer before resuming.');
  }
  save({ delivered: true });
  return { status: 'delivered', answer: card.last_answer };
}

async function identify(api, home, saved, entry, kind, url) {
  const id = saved.preset;
  let manifest = readManifest(home, id);
  if (!manifest) {
    if (saved.registered || stat(entry) || stat(tokenPath(home, id))) {
      throw new Error('Incomplete registration or existing project instructions. Check the original installation with the owner.');
    }
    await api.register(id, { kind, entry, projects: project, actions: actions.join(',') });
    manifest = readManifest(home, id);
  }
  if (manifest?.agent_id !== id || manifest.board_instance_id !== saved.instance || manifest.board_url !== url) {
    throw new Error('The saved agent or board instance does not match. Check the original installation.');
  }
  if (!registrationConfirmed(manifest) || !manifest.entries.some((e) => e.type === 'marker_block' && e.path === entry && e.status === 'done') ||
      !stat(entry)?.isFile() || !fs.readFileSync(entry, 'utf8').includes(markerBegin(id)) || !stat(tokenPath(home, id))?.isFile()) {
    throw new Error('Registration is incomplete. Check the original files with the owner before retrying.');
  }
  const token = readToken(home, id);
  const act = (name, body) => api.agent(token, name, body);
  const { agent } = await act('me');
  if (agent?.id !== id || agent.kind !== kind || agent.channel !== 'pull') throw new Error('Agent identity or channel changed. Check whoami.');
  const p = agent.permissions;
  if (!Array.isArray(p.projects) || p.projects.length !== 1 || p.projects[0] !== project ||
      !Array.isArray(p.actions) || !actions.every((a) => allows(p.actions, a))) {
    throw new Error('Agent permissions changed. Check whoami with the owner. No access was added.');
  }
  return act;
}

export async function firstRun(s, flags, { openOnly, applyPreset, connect }) {
  const { root, home, env } = s;
  const dir = env.BOARD_WORKSPACE;
  const folder = stat(dir);
  if (!folder?.isDirectory() || folder.uid !== process.getuid() || (folder.mode & 0o077) ||
      dir === root || dir.startsWith(root + path.sep) || home !== path.join(dir, 'data') || /[\r\n]/.test(dir)) {
    throw new Error('Use a private directory (mode 700) outside the OpenBoard checkout for --workspace.');
  }
  if (Object.keys(flags).some((f) => !['preset', 'port', 'open'].includes(f)) || (flags.open !== undefined && flags.open !== true)) {
    throw new Error('first-run accepts only --preset NAME, --port N and --open.');
  }
  const file = path.join(dir, 'first-run.json');
  if (openOnly && (Object.keys(flags).length || !stat(file))) throw new Error('Use open without options in an existing first-run workspace.');
  const projectDir = path.join(dir, 'project');
  const lock = acquireLocalServerLock(path.join(dir, '.first-run.lock'));
  try {
    const existing = stat(file);
    if (existing && !existing.isFile()) throw new Error('Check the first-run record before resuming.');
    const saved = existing ? JSON.parse(fs.readFileSync(file, 'utf8')) : {};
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
    if (!cfg) save({ root, preset, port });
    if (!probeLocalServerLock(localLockPath(home)).held) {
      if (cfg && await isPortBusy(port)) throw new Error('Saved port ' + port + ' is in use. Free it before resuming this board.');
      await localUp({ root, home, env, port, bootstrap: false });
    }
    if (!(await localDoctorCheck({ home })).ok || !probeLocalServerLock(localLockPath(home)).held) {
      throw new Error('Local board check failed. Run doctor in the same workspace.');
    }
    const api = connect();
    const info = await api.admin('GET', '/admin/info');
    if (!info.board_instance_id || info.public_url !== url || (saved.instance && saved.instance !== info.board_instance_id)) {
      throw new Error('Unexpected board instance or address. Check the original workspace.');
    }
    if (!saved.instance) save({ instance: info.board_instance_id });
    if (openOnly) {
      await openBrowser(api, url, env);
      return { status: 'opened', url };
    }
    if (!saved.registered) await api.admin('POST', '/admin/projects', { name: project });
    const act = await identify(api, home, saved, entry, spec.kind, url);
    if (!saved.registered) save({ registered: true });
    const result = saved.delivered ? { status: 'delivered' } : await welcome(api, act, saved, save);
    if (flags.open) await openBrowser(api, url, env);
    return { ...result, url, agent: preset, entry };
  } finally {
    lock.release();
  }
}
