import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { beginEntry, manifestPath, newManifest, readManifest, readToken, tokenPath, writeToken } from '../src/install.js';
import { localUp, readLocalEnv } from '../src/local-server.js';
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
  const untouched = () => {
    const db = new DatabaseSync(path.join(home, 'board.db'), { readOnly: true });
    try {
      return db.prepare("select count(*) as n from messages where kind in ('reply','task') and fetched_at is null and acked_at is null").get().n;
    } finally { db.close(); }
  };
  t.after(async () => {
    if (fs.existsSync(path.join(home, 'server.pid'))) await ok('down');
    assert.deepEqual(fs.readdirSync(outside), []);
  });
  return { cwd, home, env, cli, ok, json, untouched };
}

async function waitingProcess(t, { cwd, env }) {
  const child = spawn(path.join(REPO, 'bin/board'),
    ['--workspace', '.', 'first-run', '--preset', 'gemini-cli', '--open', '--wait'], { cwd, env });
  const closed = once(child, 'close');
  t.after(async () => {
    if (child.exitCode == null && child.signalCode == null) child.kill();
    await closed;
  });
  let out = '';
  let err = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  await new Promise((resolve, reject) => {
    child.stderr.on('data', (chunk) => {
      err += chunk;
      if (/waiting for/i.test(err)) resolve();
    });
    child.once('close', () => reject(new Error('Installer exited before waiting for the owner')));
  });
  return {
    child, closed,
    async result() {
      const [code] = await closed;
      assert.ok(!/wb[alsim]_|login#|Bearer /.test(out + err));
      assert.equal(code, 0, err);
      return JSON.parse(out);
    },
  };
}

test('first-run takes the local time zone once and keeps a saved UTC choice', async (t) => {
  const f = fixture(t);
  f.env.TZ = 'Asia/Tokyo';
  await f.ok('first-run', '--preset', 'codex');
  assert.equal(readLocalEnv(f.home).BOARD_TZ, 'Asia/Tokyo');
  await f.ok('down');
  const file = path.join(f.home, 'local.env');
  const saved = fs.readFileSync(file, 'utf8').replace('BOARD_TZ=Asia/Tokyo', 'BOARD_TZ=UTC');
  fs.writeFileSync(file, saved);
  f.env.BOARD_TZ = 'Europe/Berlin';
  await f.ok('first-run');
  assert.ok(fs.readFileSync(file, 'utf8') === saved);
});

test('a new local board honors BOARD_TZ ahead of the host zone and --tz ahead of both', async (t) => {
  const f = fixture(t);
  f.env.BOARD_TZ = 'Europe/Berlin';
  const options = { root: REPO, home: f.home, env: f.env, port: await freePort(), bootstrap: false };
  await localUp(options);
  assert.equal(readLocalEnv(f.home).BOARD_TZ, 'Europe/Berlin');
  await f.ok('down');
  await localUp({ ...options, tz: 'UTC' });
  assert.equal(readLocalEnv(f.home).BOARD_TZ, 'UTC');
});

test('an unusable time zone writes nothing, and a port change does not invent a missing one', async (t) => {
  const f = fixture(t);
  const options = { root: REPO, home: f.home, env: f.env, port: await freePort(), bootstrap: false };
  for (const bad of ['Mars/Base', 'UTC\nBOARD_HOST=0.0.0.0']) {
    await assert.rejects(localUp({ ...options, env: { ...f.env, BOARD_TZ: bad } }), /^Error: BOARD_TZ must be/);
  }
  await assert.rejects(localUp({ ...options, tz: 'Mars/Base' }), /--tz must be/);
  const file = path.join(f.home, 'local.env');
  assert.equal(fs.existsSync(file), false);
  await localUp(options);
  await f.ok('down');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/^BOARD_TZ=.*\n/m, ''));
  const port = await freePort();
  await localUp({ ...options, port, env: { ...f.env, BOARD_TZ: 'Mars/Base' } });
  assert.equal(readLocalEnv(f.home).BOARD_PORT, String(port));
  assert.equal(readLocalEnv(f.home).BOARD_TZ, '');
});

test('a single foreground install stays available for a late choice while quick checks still work', { timeout: 20000 }, async (t) => {
  const f = fixture(t);
  const pending = await waitingProcess(t, f);
  assert.equal((await f.json('first-run')).status, 'waiting');
  assert.equal((await f.json('status', '--json')).healthy, true);
  const [q] = await f.json('questions', '--json');
  const other = (await f.json('--as', 'gemini-cli', 'ask', 'general', q.body, '--card', q.key)).question;
  await f.ok('reply', other.id_str, q.options[0]);
  assert.equal(pending.child.exitCode, null);
  await f.ok('reply', q.id_str, '--option', q.options[0]);
  const result = await pending.result();
  assert.equal(result.status, 'delivered');
  assert.equal(result.answer, q.options[0]);
  assert.equal(f.untouched(), 1);
  assert.equal(fs.readFileSync(path.join(f.cwd, 'browser'), 'utf8'), 'opened\n');
});

test('wait times out without consuming anything and an interrupted wait can be resumed after shutdown', { timeout: 20000 }, async (t) => {
  const f = fixture(t);
  const start = performance.now();
  assert.equal((await f.json('first-run', '--preset', 'gemini-cli', '--wait=1')).status, 'waiting');
  assert.ok(performance.now() - start >= 950);
  const [q] = await f.json('questions', '--json');
  const pending = await waitingProcess(t, f);
  pending.child.kill('SIGTERM');
  assert.equal((await pending.closed)[1], 'SIGTERM');
  await f.ok('down');
  assert.equal((await f.json('open')).status, 'opened');
  assert.deepEqual(await f.json('questions', '--json'), [q]);
  await f.ok('reply', q.id_str, 'Review my notes');
  assert.equal((await f.json('first-run', '--wait')).answer, 'Review my notes');
  for (const value of ['0', '121', 'forever']) assert.equal((await f.cli('first-run', '--wait=' + value)).code, 2);
});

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

test('a headless --open says what is already saved and how the owner finishes', async (t) => {
  const f = fixture(t);
  fs.writeFileSync(path.join(f.cwd, 'headless'), '');
  const r = await f.cli('first-run', '--preset', 'gemini-cli', '--open', '--wait');
  assert.equal(r.code, 2);
  assert.equal(r.out, '');
  assert.match(r.err, /browser.*--open/i);
  assert.match(r.err, /board is running at http:\/\/127\.0\.0\.1:\d+/);
  assert.match(r.err, /agent gemini-cli.*"Your first task".*saved/);
  assert.match(r.err, /waiting for the owner.*nothing is delivered/i);
  assert.match(r.err, /do not reinstall/i);
  assert.match(r.err, /agents must not run/i);
  const command = (name) => r.err.match(new RegExp('^ +(.+ --workspace .+ ' + name + ')$', 'm'))?.[1];
  for (const name of ['open', 'login-link', 'first-run --wait']) assert.ok(command(name), 'missing command: ' + name);
  // The printed commands work from another directory. The sign-in link is checked without showing it.
  const shell = (line) => run('/bin/sh', ['-c', line], { cwd: f.env.HOME, env: f.env });
  const link = await shell(command('login-link'));
  assert.equal(link.code, 0);
  assert.ok(/\/login#t=wbl_/.test(link.out), 'the owner command must print a sign-in link');
  const [q] = await f.json('questions', '--json');
  const reopened = await f.cli('open');
  assert.equal(reopened.code, 2);
  assert.match(reopened.err, /browser.*board is running/is);
  assert.match(reopened.err, /login-link$/m);
  assert.doesNotMatch(reopened.err, /is saved|nothing is delivered/);
  await f.ok('reply', q.id_str, 'Example answer');
  const received = await shell(command('first-run --wait'));
  assert.equal(received.code, 0, received.err);
  assert.equal(JSON.parse(received.out).status, 'delivered');
  // Once received, a failed reopen must not claim the card is still waiting.
  const again = await f.cli('first-run', '--open');
  assert.equal(again.code, 2);
  assert.match(again.err, /already received/i);
  assert.doesNotMatch(again.err, /waiting for the owner|nothing is delivered|first-run --wait/i);
  assert.equal((await f.json('audit', '--json')).filter((e) => e.action === 'card.write').length, 1);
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
  assert.match(service.err, /service status.*open/i);
  assert.equal(fs.readFileSync(target, 'utf8'), 'another installation');
  const explicit = await json('service', 'install', '--type', 'systemd', '--no-load', '--json');
  assert.equal(explicit.loaded, false);
  assert.equal(explicit.service_path, path.join(dir, 'openboard-server.service'));
  assert.ok(fs.readFileSync(explicit.service_path, 'utf8').includes(path.join(cwd, 'data', 'local.env')));
});

test('a real option answered before the question checkpoint survives interruption and a lost receipt', async (t) => {
  const { cwd, home, json, ok, untouched } = fixture(t);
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
  assert.equal(untouched(), 20, 'first-run must leave other replies unclaimed');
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

test('another session can acknowledge the exact welcome answer, even if the browser cannot reopen', async (t) => {
  const f = fixture(t);
  await f.ok('first-run', '--preset', 'codex');
  const [q] = await f.json('questions', '--json');
  await f.ok('reply', q.id_str, '--option', q.options[0]);
  const [r] = (await f.json('--as', 'codex', 'replies')).replies;
  await f.ok('--as', 'codex', 'ack', r.reply_id_str);
  fs.writeFileSync(path.join(f.cwd, 'headless'), '');
  const result = await f.json('first-run', '--open', '--wait=1');
  assert.equal(result.status, 'delivered');
  assert.equal(result.answer, q.options[0]);
  assert.equal(result.browser, 'failed');
  assert.equal((await f.json('audit', '--json')).filter((e) => e.action === 'reply.ack').length, 1);
});

test('a prior failed receipt is not reported as delivered', async (t) => {
  const f = fixture(t);
  await f.ok('first-run', '--preset', 'codex');
  const [q] = await f.json('questions', '--json');
  await f.ok('reply', q.id_str, 'Example answer');
  const [r] = (await f.json('--as', 'codex', 'replies')).replies;
  await f.ok('--as', 'codex', 'ack', r.reply_id_str, '--status', 'failed', '--refusal', 'Not received');
  const checked = await f.cli('first-run');
  assert.notEqual(checked.code, 0);
  assert.match(checked.err, /open.*owner/i);
  assert.doesNotMatch(checked.all, /Example answer/);
});

test('a new private workspace explicitly identifies its scope and leaves the default installation alone', async (t) => {
  const f = fixture(t);
  const other = tempDir('existing-config');
  const old = path.join(other, '.config', 'workboard-core');
  const existing = path.join(other, '.config', 'openboard');
  fs.mkdirSync(old, { recursive: true });
  fs.mkdirSync(existing, { recursive: true });
  fs.writeFileSync(path.join(existing, 'local.env'), 'preserve');
  f.env.HOME = other;
  f.env.BOARD_HOME = existing;
  const result = await f.cli('first-run', '--preset', 'codex');
  assert.equal(result.code, 0, result.err);
  assert.match(result.err, /new private board.*original/i);
  assert.equal(fs.readFileSync(path.join(existing, 'local.env'), 'utf8'), 'preserve');
  assert.deepEqual(fs.readdirSync(old), []);
  assert.doesNotMatch((await f.cli('first-run')).err, /new private board/i);
});

for (const stage of ['before creation', 'after token write']) {
  test('interrupted registration safely resumes ' + stage + ' but not with a lost token', async (t) => {
    const f = fixture(t);
    const dir = fs.realpathSync(f.cwd);
    const home = path.join(dir, 'data');
    const root = fs.realpathSync(REPO);
    const port = await freePort();
    const env = { ...f.env, BOARD_HOME: home };
    await localUp({ home, root, env, port, bootstrap: false });
    const url = 'http://127.0.0.1:' + port;
    const info = await fetch(url + '/admin/info', { headers: { authorization: 'Bearer ' + readLocalEnv(home).BOARD_ADMIN_KEY } });
    const instance = (await info.json()).board_instance_id;
    const id = 'gemini-cli';
    const record = path.join(dir, 'first-run.json');
    const original = JSON.stringify({ preset: id, root, port, instance });
    fs.writeFileSync(record, original, { mode: 0o600 });
    const pending = { ...newManifest(id, env), board_url: url, board_instance_id: instance };
    beginEntry(home, pending, { type: 'site_agent_row', target: 'agents/' + id });
    if (stage === 'after token write') {
      beginEntry(home, pending, { type: 'secret_ref', path: tokenPath(home, id), key: null });
      const created = await fetch(url + '/admin/agents', {
        method: 'POST',
        headers: { authorization: 'Bearer ' + readLocalEnv(home).BOARD_ADMIN_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ id, kind: id, channel: 'pull', permissions: { v: 1, projects: ['general'],
          actions: ['list_projects', 'list_cards', 'read_card', 'write_card', 'ask_owner', 'fetch_replies', 'ack_replies'] } }),
      });
      assert.equal(created.status, 201);
      writeToken(home, id, (await created.json()).token);
    }
    assert.equal((await f.json('first-run')).status, 'waiting');
    const entry = path.join(dir, 'project', 'GEMINI.md');
    const contents = fs.readFileSync(entry, 'utf8');
    assert.match(contents, /first-run --wait/);
    const manifest = readManifest(home, id);
    const marker = manifest.entries.find((e) => e.type === 'marker_block');
    marker.status = 'pending';
    const checkpoint = JSON.parse(fs.readFileSync(record, 'utf8'));
    delete checkpoint.registered;
    fs.writeFileSync(record, JSON.stringify(checkpoint));
    fs.writeFileSync(manifestPath(home, id), JSON.stringify(manifest));
    assert.equal((await f.json('first-run')).status, 'waiting');
    assert.equal(fs.readFileSync(entry, 'utf8'), contents);
    assert.ok(readManifest(home, id).entries.every((e) => e.status === 'done'));
    assert.equal((await f.json('audit', '--json')).filter((e) => e.action === 'agent.add').length, 1);

    fs.writeFileSync(record, original);
    fs.renameSync(tokenPath(home, id), tokenPath(home, id) + '.before');
    const snapshot = fs.readFileSync(manifestPath(home, id), 'utf8');
    const stopped = await f.cli('first-run');
    assert.notEqual(stopped.code, 0);
    assert.match(stopped.err, /do not remove.*open.*owner/i);
    assert.equal(fs.readFileSync(manifestPath(home, id), 'utf8'), snapshot);
    assert.equal(fs.readFileSync(entry, 'utf8'), contents);
  });
}
