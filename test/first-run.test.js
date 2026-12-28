import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { manifestPath, readManifest, readToken, tokenPath } from '../src/install.js';
import { readLocalEnv } from '../src/local-server.js';
import { REPO, freePort, reservePort, run, tempDir } from './helpers.js';

function fixture(t) {
  const cwd = tempDir('private board');
  const home = path.join(cwd, 'data');
  const outside = tempDir('outside');
  const bin = path.join(REPO, 'bin', 'board');
  const env = {
    PATH: [cwd, path.dirname(process.execPath), '/usr/bin', '/bin'].join(':'),
    HOME: outside, BOARD_HOME: path.join(outside, 'config'), BOARD_SERVICE_DIR: path.join(outside, 'services'),
    BOARD_DOCKER: 'no-docker', BOARD_DETECT_APPS_DIR: outside,
  };
  // The desktop launcher checks the handoff without visiting or recording the URL.
  const launcher = path.join(cwd, process.platform === 'darwin' ? 'open' : 'xdg-open');
  fs.writeFileSync(launcher, `#!/bin/sh
case "$1" in
  http://127.0.0.1:*/login#t=wbl_*) echo opened >> browser ;;
  *) exit 1 ;;
esac
echo "$1" >&2
test ! -e headless
`, { mode: 0o700 });
  const cli = async (...args) => {
    const r = await run(bin, ['--workspace', '.', ...args], { cwd, env });
    assert.ok(!/wb[alsim]_|login#|Bearer /.test(r.all), 'credentials must not reach CLI output');
    return r;
  };
  const ok = async (...args) => {
    const r = await cli(...args);
    assert.equal(r.code, 0, r.err);
    return r.out;
  };
  const json = async (...args) => JSON.parse(await ok(...args));
  t.after(async () => {
    if (fs.existsSync(path.join(home, 'server.pid'))) await ok('down');
    assert.deepEqual(fs.readdirSync(outside), []);
  });
  return { cwd, home, env, cli, ok, json };
}

test('first run opens only the owner browser, resumes after restart and acknowledges only its question', async (t) => {
  const { cwd, home, env, cli, ok, json } = fixture(t);
  env.BOARD_URL = 'http://127.0.0.1:1';
  env.BOARD_AGENT = 'other';
  const port = await freePort();
  const first = await json('first-run', '--preset', 'codex', '--port', String(port), '--open');
  assert.equal(first.status, 'waiting');
  assert.equal(first.url, 'http://127.0.0.1:' + port);
  assert.equal(fs.readFileSync(path.join(cwd, 'browser'), 'utf8'), 'opened\n');
  assert.match(await ok('doctor'), /healthy/);
  assert.equal((await json('service', 'status', '--json')).loaded, false);
  assert.equal(fs.existsSync(path.join(cwd, 'services')), false);
  const entry = fs.readFileSync(path.join(cwd, 'project', 'AGENTS.md'), 'utf8');
  assert.match(entry, /--workspace .* --as codex projects/);
  const command = entry.match(/- `([^`]+ projects)`/)[1];
  const fromElsewhere = await run('/bin/sh', ['-c', command], { cwd: env.HOME, env });
  assert.equal(fromElsewhere.code, 0);
  assert.deepEqual(JSON.parse(fromElsewhere.out).projects.map((p) => p.name), ['general']);
  assert.equal(fs.statSync(tokenPath(home, 'codex')).mode & 0o777, 0o600);
  const me = (await json('--as', 'codex', 'whoami')).agent;
  assert.deepEqual(me.permissions.projects, ['general']);
  assert.ok(Array.isArray(me.permissions.actions));
  assert.equal(me.channel, 'pull');
  const [q] = await json('questions', '--json');
  assert.equal(q.source, 'card_you');
  assert.equal(q.key, 'welcome-codex');
  assert.equal(q.agent_id, 'codex');
  await ok('down');
  assert.equal((await json('first-run')).status, 'waiting');
  assert.deepEqual(await json('questions', '--json'), [q]);
  assert.equal((await cli('first-run', '--preset', 'gemini-cli')).code, 2);
  // Even the same text, key, sender and answer are insufficient without the original question id.
  const other = (await json('--as', 'codex', 'ask', 'general', q.body, '--card', q.key)).question;
  await ok('reply', other.id_str, 'My first task');
  assert.equal((await json('first-run')).status, 'waiting');
  await ok('reply', q.id_str, 'My first task');
  const result = await json('first-run');
  assert.equal(result.status, 'delivered');
  assert.equal(result.answer, 'My first task');
  assert.equal((await json('first-run')).status, 'delivered');
  assert.equal(fs.readFileSync(path.join(cwd, 'browser'), 'utf8'), 'opened\n');
  const { replies } = await json('--as', 'codex', 'replies');
  assert.deepEqual(replies.map((r) => r.question_id_str), [other.id_str]);
  const { card } = await json('--as', 'codex', 'card', 'read', 'general', q.key);
  assert.equal(card.version, 2);
  assert.equal(card.last_answer, 'My first task');
  assert.deepEqual(await json('questions', '--json'), []);
});

test('a failed browser handoff, changed identity or reduced access never replaces the installation', async (t) => {
  const { cwd, home, cli, ok, json } = fixture(t);
  fs.writeFileSync(path.join(cwd, 'headless'), '');
  const r = await cli('first-run', '--preset', 'claude-code', '--open');
  assert.notEqual(r.code, 0);
  assert.match(r.err, /browser.*--open/i);
  fs.unlinkSync(path.join(cwd, 'headless'));
  const before = await json('questions', '--json');
  assert.equal((await json('first-run', '--open')).status, 'waiting');
  const id = 'claude-code';
  const m = readManifest(home, id);
  fs.writeFileSync(manifestPath(home, id), JSON.stringify({ ...m, board_instance_id: 'different' }));
  assert.match((await cli('first-run')).err, /instance/i);
  fs.writeFileSync(manifestPath(home, id), JSON.stringify(m));
  await ok('agent', 'access', id, 'write', 'off');
  assert.match((await cli('first-run')).err, /permissions/i);
  assert.equal((await json('open')).status, 'opened');
  assert.equal((await json('--as', id, 'whoami')).agent.access.write.on, false);
  assert.deepEqual(await json('questions', '--json'), before);
  assert.equal(fs.existsSync(path.join(cwd, 'project', 'CLAUDE.md')), true);
});

test('busy port, legacy or mixed installations and unrelated files are left alone', async (t) => {
  const { cwd, home, cli } = fixture(t);
  const held = await reservePort();
  t.after(() => held.close());
  const args = ['first-run', '--preset', 'gemini-cli'];
  const busy = await cli(...args, '--port', String(held.address().port));
  assert.match(busy.err, /port .*in use.*--port/i);
  assert.equal(fs.existsSync(path.join(home, 'local.env')), false);
  fs.mkdirSync(path.join(cwd, 'home', '.config', 'workboard-core'), { recursive: true });
  assert.match((await cli(...args)).err, /pre-rename/i);
  fs.renameSync(path.join(cwd, 'home'), path.join(cwd, 'previous'));
  fs.mkdirSync(home, { recursive: true });
  fs.writeFileSync(path.join(home, 'local.env'), 'preserve');
  assert.match((await cli(...args)).err, /existing/i);
  fs.writeFileSync(path.join(home, 'install.env'), 'preserve');
  assert.match((await cli(...args)).err, /conflict|Docker/i);
  assert.equal(fs.readFileSync(path.join(home, 'local.env'), 'utf8'), 'preserve');
  assert.equal(fs.readFileSync(path.join(home, 'install.env'), 'utf8'), 'preserve');
});

test('no usable Node or Docker gives a local next step without creating a profile', async (t) => {
  const { cwd, env, cli, json } = fixture(t);
  fs.writeFileSync(path.join(cwd, 'node'), '#!/bin/sh\nexit 1\n', { mode: 0o700 });
  env.PATH = cwd + ':/usr/bin:/bin';
  const before = fs.readdirSync(cwd);
  assert.equal((await json('detect', '--json')).local_sqlite_supported, false);
  assert.match((await cli('first-run', '--preset', 'codex')).err, /install Node 24.*Docker is not required/);
  assert.deepEqual(fs.readdirSync(cwd), before);
});

test('concurrent setup creates one Gemini card, preserves edits and never replaces another login service', async (t) => {
  const { cwd, env, cli, json } = fixture(t);
  const start = () => cli('first-run', '--preset', 'gemini-cli');
  const runs = await Promise.all([start(), start()]);
  assert.ok(runs.some((r) => r.code === 0));
  assert.ok(runs.every((r) => r.code === 0 || /already held/.test(r.err)));
  assert.equal(fs.existsSync(path.join(cwd, 'project', 'GEMINI.md')), true);
  const { cards } = await json('--as', 'gemini-cli', 'cards', 'general');
  assert.equal(cards.length, 1);
  assert.equal(cards[0].version, 1);
  await json('--as', 'gemini-cli', 'card', 'write', 'general', cards[0].key, '--base', cards[0].write_base, '--title', 'Keep this change');
  assert.match((await cli('first-run')).err, /card is missing or changed/);
  assert.equal((await json('--as', 'gemini-cli', 'cards', 'general')).cards[0].title, 'Keep this change');

  const dir = env.BOARD_SERVICE_DIR = tempDir('private-services');
  const target = path.join(dir, 'io.openboard.server.plist');
  fs.writeFileSync(target, 'another installation');
  const service = await cli('service', 'install', '--type', 'launchd', '--no-load');
  assert.notEqual(service.code, 0);
  assert.equal(fs.readFileSync(target, 'utf8'), 'another installation');
  const explicit = await json('service', 'install', '--type', 'systemd', '--no-load', '--json');
  assert.equal(explicit.loaded, false);
  assert.equal(explicit.service_path, path.join(dir, 'openboard-server.service'));
  assert.ok(fs.readFileSync(explicit.service_path, 'utf8').includes(path.join(cwd, 'data', 'local.env')));
});

test('a real option answered before the question checkpoint survives interruption and a lost receipt', async (t) => {
  const { cwd, home, json, ok } = fixture(t);
  const { url } = await json('first-run', '--preset', 'codex');
  const [q] = await json('questions', '--json');
  assert.deepEqual(q.options, ['Show me around', 'Explain customization']);
  // Put the answer beyond the first page. Only this fixture simulates the owner.
  const post = async (route, token, body) => {
    const res = await fetch(url + route, {
      method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(body),
    });
    assert.equal(res.status, 200);
    return res.json();
  };
  const agent = readToken(home, 'codex');
  const admin = readLocalEnv(home).BOARD_ADMIN_KEY;
  for (let i = 0; i < 20; i++) {
    const { question } = await post('/api/v1/ask_owner', agent, { project: 'general', key: q.key, question: 'Other question ' + i });
    await post('/admin/reply', admin, { question_id: question.id_str, text: 'Not the welcome answer' });
  }
  const record = path.join(cwd, 'first-run.json');
  const saved = JSON.parse(fs.readFileSync(record, 'utf8'));
  delete saved.question;
  fs.writeFileSync(record, JSON.stringify(saved));
  await ok('reply', q.id_str, '--option', q.options[1]);
  const response = await json('first-run');
  assert.equal(response.status, 'delivered');
  assert.equal(response.answer, q.options[1]);
  const remaining = await json('--as', 'codex', 'replies');
  assert.equal(remaining.replies.length, 20);
  assert.equal(remaining.has_more, false);
  assert.ok(remaining.replies.every((r) => r.question_id_str !== q.id_str));
  const checkpoint = JSON.parse(fs.readFileSync(record, 'utf8'));
  assert.equal(checkpoint.question, q.id_str);
  delete checkpoint.delivered;
  fs.writeFileSync(record, JSON.stringify(checkpoint));
  assert.equal((await json('first-run')).status, 'delivered');
  const audit = await json('audit', '--limit', '100', '--json');
  assert.equal(audit.filter((e) => e.action === 'reply.ack').length, 1);
  assert.equal(audit.filter((e) => e.action === 'card.write').length, 1);
});
