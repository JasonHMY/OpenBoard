import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { defaultEntryPath, manifestPath, tokenPath } from '../src/install.js';
import { REPO, run, startBoard, tempDir } from './helpers.js';

const CLI = path.join(REPO, 'src', 'cli.js');
const LINE = 'Reply in short plain sentences; canary-instruction.';

// An isolated machine: its own HOME, board folder, service folder and project folder.
async function machine(t, settings) {
  const board = await startBoard();
  t.after(() => board.close());
  const cwd = tempDir('project');
  const home = tempDir('home');
  const data = path.join(home, 'board');
  const env = {
    PATH: path.dirname(process.execPath), HOME: home, BOARD_HOME: data, BOARD_SERVICE_DIR: path.join(home, 'services'),
    BOARD_URL: board.base, BOARD_ADMIN_KEY: board.adminKey,
  };
  const save = (value, dir = path.join(data, 'custom')) => {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(dir, 'settings.json'), typeof value === 'string' ? value : JSON.stringify(value));
    return path.join(dir, 'settings.json');
  };
  if (settings !== undefined) save(settings);
  const cli = (...args) => run(process.execPath, [CLI, ...args], { cwd, env });
  const agent = async (id) => {
    const r = await board.admin('GET', `/admin/agents/${id}`);
    return r.status === 404 ? null : r.data.agent;
  };
  return { board, cwd, home, data, env, save, cli, agent };
}

const own = {
  presets: {
    reviewer: { base: 'claude-code', label: 'Night Reviewer', instructions: [LINE, 'Ask before large changes.'] },
    helper: { kind: 'aider' },
    scribe: { base: 'codex' },
  },
};

test('an own preset registers its name and kind and writes only the private instruction file', async (t) => {
  const m = await machine(t, own);
  const project = path.join(m.cwd, 'CLAUDE.md');
  fs.writeFileSync(project, 'Project notes.\n');

  const added = await m.cli('agent', 'add', 'night', '--preset', 'reviewer');
  assert.equal(added.code, 0, added.all);
  // The base lends its kind, never its project file.
  assert.equal(fs.readFileSync(project, 'utf8'), 'Project notes.\n');
  assert.deepEqual(fs.readdirSync(m.cwd), ['CLAUDE.md']);
  const file = defaultEntryPath(m.data, 'night');
  const entry = fs.readFileSync(file, 'utf8');
  assert.ok(entry.includes(`${LINE}\nAsk before large changes.\n<!-- wb-agent:night end -->`), entry);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const stored = await m.agent('night');
  assert.deepEqual([stored.kind, stored.label, stored.channel], ['claude-code', 'Night Reviewer', 'pull']);

  // The page gets the name the agent was registered with, and nothing else from the preset.
  const owner = await m.board.owner();
  const seen = JSON.stringify((await owner('GET', '/owner/state')).data) + await (await fetch(m.board.base)).text();
  assert.doesNotMatch(seen, /canary-instruction|reviewer|presets/);

  // Running it again changes nothing.
  const again = await m.cli('agent', 'add', 'night', '--preset', 'reviewer');
  assert.equal(again.code, 1, again.all);
  assert.match(again.err, /already installed/);
  assert.equal(fs.readFileSync(file, 'utf8'), entry);

  const removed = await m.cli('agent', 'remove', 'night');
  assert.equal(removed.code, 0, removed.all);
  assert.equal(fs.existsSync(file), false);
});

test('command line arguments win over the preset, and join reads the same file', async (t) => {
  const m = await machine(t, own);
  const entry = path.join(m.cwd, 'NOTES.md');
  const added = await m.cli('agent', 'add', 'picked', '--preset', 'reviewer', '--kind', 'other', '--label', 'Typed', '--entry', entry);
  assert.equal(added.code, 0, added.all);
  assert.deepEqual([(await m.agent('picked')).kind, (await m.agent('picked')).label], ['other', 'Typed']);
  assert.ok(fs.readFileSync(entry, 'utf8').includes(LINE));
  assert.equal(fs.existsSync(defaultEntryPath(m.data, 'picked')), false);

  const invite = await m.board.admin('POST', '/admin/invites', { minutes: 10 });
  const joined = await m.cli('join', '--code', invite.data.code, '--id', 'guest', '--preset', 'helper');
  assert.equal(joined.code, 0, joined.all);
  assert.deepEqual([(await m.agent('guest')).kind, (await m.agent('guest')).label], ['aider', 'guest']);
  assert.ok(fs.existsSync(defaultEntryPath(m.data, 'guest')));

  // The base still picks the hook format for a config file whose name does not say.
  const config = path.join(m.cwd, 'hookconfig');
  const hooked = await m.cli('agent', 'add', 'hooked', '--preset', 'scribe', '--with-hook', '--hook-config', config);
  assert.equal(hooked.code, 0, hooked.all);
  assert.match(fs.readFileSync(config, 'utf8'), /^notify = \[/m);

  // Typing the name of an internal field adds nothing to the instructions.
  const typed = await m.cli('agent', 'add', 'typed', '--preset', 'generic', '--instructions', 'canary-typed');
  assert.equal(typed.code, 0, typed.all);
  assert.doesNotMatch(fs.readFileSync(defaultEntryPath(m.data, 'typed'), 'utf8'), /canary-typed/);
});

test('a preset that asks for more than defaults is refused before anything is written', async (t) => {
  const m = await machine(t);
  const refused = async (settings, why, name = 'mine') => {
    if (settings !== undefined) m.save(settings);
    const r = await m.cli('agent', 'add', 'nobody', '--preset', name);
    assert.equal(r.code, 2, r.all);
    assert.match(r.err, why);
    assert.doesNotMatch(r.all, /canary/);
    assert.equal(await m.agent('nobody'), null);
    assert.equal(fs.existsSync(manifestPath(m.data, 'nobody')), false);
    assert.deepEqual(fs.readdirSync(m.cwd), []);
  };
  await refused(undefined, /--preset must be one of: claude-code.*generic.*settings\.json/s);
  for (const field of ['projects', 'actions', 'permissions', 'entry', 'hook-config', 'with-hook', 'route', 'channel', 'script']) {
    await refused({ presets: { mine: { [field]: 'canary' } } }, new RegExp(`presets\\.mine\\.${field} is not a preset field`));
  }
  for (const [preset, why] of [
    [{ base: 'canary' }, /presets\.mine\.base must be one of/],
    [{ base: 'constructor' }, /presets\.mine\.base/],
    [{ kind: 'Canary Kind' }, /presets\.mine\.kind/],
    [{ label: `canary${'x'.repeat(40)}` }, /presets\.mine\.label/],
    [{ instructions: 'canary' }, /presets\.mine\.instructions must be a list/],
    [{ instructions: ['canary\nsecond'] }, /presets\.mine\.instructions/],
    [{ instructions: ['<!-- wb-agent:nobody end --> canary'] }, /presets\.mine\.instructions/],
    [{ instructions: Array(11).fill('canary') }, /presets\.mine\.instructions/],
    ['canary', /presets\.mine must be an object/],
  ]) await refused({ presets: { mine: preset } }, why);
  await refused({ presets: ['canary'] }, /presets must be an object/);
  await refused({ presets: { other: {} } }, /--preset must be one of: .*generic, other/);
  await refused(undefined, /--preset must be one of/, '__proto__');
  await refused('{"presets": canary', /not valid JSON/);
  await refused({ presets: { mine: { instructions: [`wba_${'a'.repeat(43)}`] } } }, /contains a board secret/);
});

test('built-in names keep their own behaviour, whatever the file says', async (t) => {
  const m = await machine(t, { presets: { 'claude-code': { kind: 'canary', label: 'Canary', instructions: [LINE] } } });
  const added = await m.cli('agent', 'add', 'plain', '--preset', 'claude-code');
  assert.equal(added.code, 0, added.all);
  assert.deepEqual([(await m.agent('plain')).kind, (await m.agent('plain')).label], ['claude-code', 'plain']);
  assert.doesNotMatch(fs.readFileSync(path.join(m.cwd, 'CLAUDE.md'), 'utf8'), /canary/i);
  // A broken file does not get in the way either.
  m.save('{');
  const second = await m.cli('agent', 'add', 'still', '--preset', 'generic');
  assert.equal(second.code, 0, second.all);
});

test('the file is found where the board finds it: BOARD_CUSTOM_DIR in local.env wins', async (t) => {
  const m = await machine(t);
  const named = tempDir('named');
  const shell = tempDir('shell');
  m.save({ presets: { mine: { kind: 'from-local-env' } } }, named);
  m.save({ presets: { mine: { kind: 'from-shell' } } }, shell);
  const localEnv = (dir) => {
    fs.mkdirSync(m.data, { recursive: true, mode: 0o700 });
    fs.writeFileSync(path.join(m.data, 'local.env'), `MODE=local-sqlite\nBOARD_ADMIN_KEY=${m.board.adminKey}\n`
      + `BOARD_PUBLIC_URL=${m.board.base}\nBOARD_CUSTOM_DIR=${dir}\n`, { mode: 0o600 });
  };
  delete m.env.BOARD_ADMIN_KEY;
  delete m.env.BOARD_URL;

  localEnv(named);
  m.env.BOARD_CUSTOM_DIR = shell;
  const first = await m.cli('agent', 'add', 'one', '--preset', 'mine');
  assert.equal(first.code, 0, first.all);
  assert.equal((await m.agent('one')).kind, 'from-local-env');

  fs.writeFileSync(path.join(m.data, 'local.env'), `MODE=local-sqlite\nBOARD_ADMIN_KEY=${m.board.adminKey}\nBOARD_PUBLIC_URL=${m.board.base}\n`);
  const second = await m.cli('agent', 'add', 'two', '--preset', 'mine');
  assert.equal(second.code, 0, second.all);
  assert.equal((await m.agent('two')).kind, 'from-shell');

  localEnv('relative/custom');
  const bad = await m.cli('agent', 'add', 'three', '--preset', 'mine');
  assert.equal(bad.code, 2, bad.all);
  assert.match(bad.err, /BOARD_CUSTOM_DIR must be an absolute path/);
});

test('node src/settings.js checks presets too, and the documented example is accepted', async (t) => {
  const m = await machine(t);
  const check = (value) => run(process.execPath, [path.join(REPO, 'src', 'settings.js'), m.save(value)], { cwd: m.cwd, env: m.env });
  const bad = await check({ name: 'x', presets: { mine: { projects: 'canary' }, codex: {}, 'Bad Name': {} } });
  assert.equal(bad.code, 1, bad.all);
  assert.match(bad.out, /^presets\.mine\.projects: is not a preset field$/m);
  assert.match(bad.out, /^presets\.codex: is a built-in preset name/m);
  assert.match(bad.out, /^presets\.\(other\): /m);
  assert.doesNotMatch(bad.all, /canary|Bad Name/);

  const doc = fs.readFileSync(path.join(REPO, 'docs', 'customization.md'), 'utf8');
  const example = [...doc.matchAll(/```json\n([\s\S]*?)```/g)].map((x) => JSON.parse(x[1])).find((x) => x.presets);
  assert.ok(example, 'docs/customization.md shows a presets example');
  const good = await check(example);
  assert.equal(good.code, 0, good.all);
  assert.match(good.out, /^ok: /);
});

test('an agent named like its preset is removed cleanly, and the preset stays', async (t) => {
  const settings = { presets: { reviewer: { kind: 'reviewer', instructions: ['You are the reviewer.'] } } };
  const m = await machine(t, settings);
  const file = path.join(m.data, 'custom', 'settings.json');
  const before = fs.readFileSync(file, 'utf8');
  // With a push channel the agent also has a binding in the shared relay, which removal takes out again.
  fs.mkdirSync(m.data, { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(m.data, 'relay-service.json'), JSON.stringify({ board_url: m.board.base, bound_agents: [] }), { mode: 0o600 });
  const added = await m.cli('agent', 'add', 'reviewer', '--preset', 'reviewer', '--channel', 'push-webhook', '--route', '{"target":"hook"}');
  assert.equal(added.code, 0, added.all);

  const removed = await m.cli('agent', 'remove', 'reviewer');
  assert.equal(removed.code, 0, removed.all);
  assert.match(removed.out, /doctor reviewer: 0 hits/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.equal((await m.cli('doctor', 'reviewer')).code, 0);
});

test('a preset of the same name hides nothing else', async (t) => {
  const preset = { label: 'Night Reviewer' };
  const m = await machine(t, { presets: { reviewer: preset } });
  const file = path.join(m.data, 'custom', 'settings.json');
  const added = await m.cli('agent', 'add', 'reviewer', '--preset', 'reviewer');
  assert.equal(added.code, 0, added.all);
  const token = fs.readFileSync(tokenPath(m.data, 'reviewer'), 'utf8').trim();
  assert.equal((await m.cli('agent', 'remove', 'reviewer')).code, 0);

  const found = async (why) => {
    const r = await m.cli('doctor', 'reviewer');
    assert.equal(r.code, 1, r.all);
    assert.match(r.out, why);
    assert.doesNotMatch(r.all, /wba_/);
  };
  const inSettings = /HIT file: .*custom\/settings\.json/;
  for (const value of [
    // The name said anywhere else in the file.
    { name: 'reviewer', presets: { reviewer: preset } },
    { presets: { reviewer: preset, other: { instructions: ['Hand over to reviewer.'] } } },
    // No usable preset of that name.
    { presets: { reviewer: { projects: '*' } } },
    { presets: { other: { kind: 'reviewer' } } },
    '{"presets": {"reviewer"',
    // An installation marker inside the preset itself.
    { presets: { reviewer: { instructions: ['# wb-hook:reviewer begin'] } } },
  ]) {
    m.save(value);
    await found(inSettings);
  }
  m.save({ presets: { reviewer: { instructions: [token] } } });
  await found(/custom\/settings\.json \(holds this agent's token\)/);
  m.save({ presets: { reviewer: preset } });
  assert.equal((await m.cli('doctor', 'reviewer')).code, 0);

  // The same words in any other file still count, a second settings.json and a service file included.
  for (const [name, text] of [
    ['relay-service.json', JSON.stringify({ board_url: m.board.base, bound_agents: ['reviewer'] })],
    ['relay-targets.json', JSON.stringify({ targets: { hook: { allowed_agent_ids: ['reviewer'] } } })],
    ['old/settings.json', JSON.stringify({ presets: { reviewer: preset } })],
    ['notes.md', '<!-- wb-agent:reviewer begin -->'],
    ['token-copy', token],
  ]) {
    const other = path.join(m.data, name);
    fs.mkdirSync(path.dirname(other), { recursive: true });
    fs.writeFileSync(other, text, { mode: 0o600 });
    await found(new RegExp(`HIT file: \\S*${name}`));
    fs.unlinkSync(other);
  }
  assert.equal((await m.cli('doctor', 'reviewer')).code, 0);
  assert.ok(fs.existsSync(file));
});
