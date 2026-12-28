import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import zlib from 'node:zlib';
import { createPool, migrate } from '../src/db.js';
import { findChrome, openCdp } from './chrome.js';
import { REPO, run, startBoard, tempDir } from './helpers.js';

const HOUR_MS = 3_600_000;
const nowHour = () => Math.floor(Date.now() / HOUR_MS);
const dayOf = (hour) => new Date(hour * HOUR_MS).toISOString().slice(0, 10);
// The first hour of the UTC day `ago` days before today.
const dayHour = (ago) => (Math.floor(Date.now() / 86_400_000) - ago) * 24;

// Rows are [epochHour, model, replies, samples, tokens, ms], grouped the way an agent sends them.
const byDay = (rows) => {
  const days = new Map();
  for (const row of rows) days.set(dayOf(row[0]), [...(days.get(dayOf(row[0])) ?? []), row]);
  return { days: [...days].map(([day, list]) => ({ day, rows: list })) };
};

async function upload(board, token, body) {
  const res = await fetch(`${board.base}/api/v1/me/model_speed`, {
    method: 'PUT',
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, data: await res.json().catch(() => ({})) };
}

const table = (list) => list.map((m) => [m.name, m.speed]);

describe('Model speed: upload and read', () => {
  test('hourly rows of every agent add up by tokens and time, over a day, a week and a month', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    const owner = await board.owner();
    const a = await board.addAgent('mac-a');
    const b = await board.addAgent('mac-b', { kind: 'codex' });
    const empty = await owner('GET', '/owner/speed');
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.data, { at: null, periods: { day: [], week: [], month: [] } });

    const h = nowHour();
    const first = await upload(board, a, byDay([
      [h - 1, 'claude-opus-4-5-20251001', 3, 2, 1000, 10_000],
      [h - 48, 'claude-opus-4-5[1m]', 1, 1, 500, 50_000],
      [h - 240, 'gpt-5.1-codex-max', 1, 1, 300, 3000],
      [h - 31 * 24, 'forgotten-model', 1, 1, 200, 2000],
      [h - 1, 'qwen-max', 4, 0, 0, 0],
    ]));
    assert.equal(first.status, 200);
    assert.deepEqual({ ...first.data, accepted_days: 0 }, { ok: true, accepted_days: 0, rejected_rows: 0, last_day: null });
    assert.equal(first.data.accepted_days, byDay([[h - 1], [h - 48], [h - 240], [h - 31 * 24]]).days.length);
    // the same model under another spelling, from another computer
    assert.equal((await upload(board, b, byDay([
      [h - 1, 'anthropic/claude-opus-4.5', 1, 1, 1000, 100_000],
      [h - 2, 'gpt-5-high', 1, 1, 400, 4000],
    ]))).status, 200);

    const { data } = await owner('GET', '/owner/speed');
    assert.ok(Math.abs(Date.parse(data.at) - Date.now()) < 60_000);
    // 2000 tokens in 110 s is 18.2, not the mean of 100 and 10
    assert.deepEqual(table(data.periods.day), [
      ['GPT-5', 100], ['Claude Opus 4.5', 18.2], ['GPT-5.1 Codex Max', null], ['Qwen Max', null]]);
    assert.deepEqual(table(data.periods.week), [
      ['GPT-5', 100], ['Claude Opus 4.5', 15.6], ['GPT-5.1 Codex Max', null], ['Qwen Max', null]]);
    assert.deepEqual(table(data.periods.month), [
      ['GPT-5', 100], ['GPT-5.1 Codex Max', 100], ['Claude Opus 4.5', 15.6], ['Qwen Max', null]]);
  });

  test('a day sent again replaces that day, a bad row only drops itself, old days go', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    const owner = await board.owner();
    const a = await board.addAgent('mac-a');
    const h = dayHour(3);
    const day = dayOf(h);
    const names = async () => (await owner('GET', '/owner/speed')).data.periods.month.map((m) => m.name);

    await upload(board, a, byDay([[h + 5, 'model-one', 1, 1, 1000, 1000]]));
    const second = await upload(board, a, byDay([[h + 6, 'model-two', 1, 1, 500, 1000]]));
    assert.deepEqual(second.data, { ok: true, accepted_days: 1, rejected_rows: 0, last_day: day });
    assert.deepEqual(await names(), ['Model Two']);

    const bad = [
      [h + 7, 'more-samples-than-replies', 1, 2, 1000, 1000],
      [h + 30, 'hour-of-another-day', 1, 1, 1000, 1000],
      ['not a row'],
      [h + 8, '<script>', 1, 1, 1000, 1000],
      [h + 9, 'under-a-hundred-tokens', 1, 1, 50, 1000],
      [h + 9, 'over-ten-minutes', 1, 1, 1000, 600_000],
      [h + 9, 'negative', -1, 0, 0, 0],
      [h + 9, 'tokens-without-sample', 1, 0, 10, 0],
    ];
    const mixed = await upload(board, a, { days: [{ day, rows: [[h + 6, 'model-two', 1, 1, 500, 1000], ...bad] }] });
    assert.deepEqual([mixed.data.accepted_days, mixed.data.rejected_rows], [1, bad.length]);
    assert.deepEqual(await names(), ['Model Two']);
    // a day with nothing usable keeps what is there
    const onlyBad = await upload(board, a, { days: [{ day, rows: [bad[0]] }] });
    assert.deepEqual([onlyBad.data.accepted_days, onlyBad.data.rejected_rows], [0, 1]);
    assert.deepEqual(await names(), ['Model Two']);
    // days outside the last 32 are not taken
    const outside = await upload(board, a, byDay([[dayHour(34), 'too-old', 1, 1, 1000, 1000], [dayHour(-3), 'tomorrow', 1, 1, 1000, 1000]]));
    assert.deepEqual([outside.data.accepted_days, outside.data.rejected_rows], [0, 2]);
    assert.deepEqual((await upload(board, a, { days: [] })).data, { ok: true, accepted_days: 0, rejected_rows: 0, last_day: day });

    // what has aged out is dropped when new numbers come
    const old = dayOf(dayHour(40));
    await board.pool.query('update agents set model_speed = $2 where id = $1',
      ['mac-a', { at: 0, days: { [old]: [[dayHour(40), 'aged', 1, 1, 1000, 1000]] } }]);
    await upload(board, a, byDay([[h + 6, 'model-two', 1, 1, 500, 1000]]));
    const { rows } = await board.pool.query('select model_speed from agents where id = $1', ['mac-a']);
    assert.deepEqual(Object.keys(rows[0].model_speed.days), [day]);
    // an empty day clears it
    await upload(board, a, { days: [{ day, rows: [] }] });
    assert.deepEqual(await names(), []);
  });

  test('only a registered agent uploads, a removed one leaves the page, and an upload is no sign of life', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    const owner = await board.owner();
    const a = await board.addAgent('mac-a');
    const h = nowHour();
    const body = byDay([[h - 1, 'model-one', 1, 1, 1000, 1000]]);

    assert.equal((await upload(board, null, body)).status, 401);
    assert.equal((await upload(board, 'wba_' + 'x'.repeat(43), body)).status, 401);
    for (const bad of [[], { days: 1 }, { days: [], extra: 1 }, { days: [{ day: dayOf(h) }] }, { days: [{ day: 'today', rows: [] }] },
      { days: [{ day: dayOf(h), rows: [], more: 1 }] }, { days: Array.from({ length: 41 }, () => body.days[0]) }]) {
      assert.equal((await upload(board, a, bad)).status, 400, JSON.stringify(bad).slice(0, 60));
    }
    const agentRead = await fetch(`${board.base}/owner/speed`, { headers: { authorization: `Bearer ${a}` } });
    assert.equal(agentRead.status, 401);

    assert.equal((await upload(board, a, body)).status, 200);
    const seen = async () => (await board.pool.query('select last_seen_at from agents where id = $1', ['mac-a'])).rows[0].last_seen_at;
    assert.equal(await seen(), null);
    assert.equal((await owner('GET', '/owner/speed')).data.periods.day.length, 1);
    assert.equal((await owner('POST', '/owner/agents/revoke', { id: 'mac-a' })).status, 200);
    assert.deepEqual((await owner('GET', '/owner/speed')).data.periods.month, []);
    assert.equal((await upload(board, a, body)).status, 401);
  });

  test('SQLite migrate() adds agents.model_speed to an existing board and keeps its agents', async (t) => {
    const dbPath = path.join(tempDir('speed-mig'), 'board.db');
    const old = fs.readFileSync(path.join(REPO, 'schema-sqlite.sql'), 'utf8').replace(/,\s*\n\s*model_speed\s+json/, '');
    assert.ok(!old.includes('model_speed'), 'the old schema must not have the column');
    const raw = new DatabaseSync(dbPath);
    raw.function('regexp', { deterministic: true }, (p, v) => (v != null && new RegExp(p).test(String(v)) ? 1 : 0));
    raw.function('now', () => new Date().toISOString());
    raw.exec(old);
    raw.exec(`insert into agents (id, label, kind, channel, token_sha256, created_by) values ('kept', 'Kept', 'codex', 'pull', '${'a'.repeat(64)}', 'admin')`);
    raw.close();
    fs.chmodSync(dbPath, 0o600);

    const pool = createPool(`sqlite:${dbPath}`);
    t.after(() => pool.end());
    await migrate(pool);
    await migrate(pool);
    const { rows } = await pool.query('select id, model_speed from agents');
    assert.deepEqual(rows.map((r) => ({ ...r })), [{ id: 'kept', model_speed: null }]);
  });
});

// Session logs as the two tools write them, with words and paths that must never leave the computer.
const PROMPT = 'words-typed-into-a-prompt';
const WORKDIR = '/work/somebody/secret-project';

function writeLog(file, lines, mtime) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n';
  fs.writeFileSync(file, file.endsWith('.zst') ? zlib.zstdCompressSync(Buffer.from(text)) : text);
  if (mtime) fs.utimesSync(file, mtime, mtime);
}

const iso = (ms) => new Date(ms).toISOString();
const user = (at, extra = {}) => ({ type: 'user', timestamp: iso(at), cwd: WORKDIR, message: { role: 'user', content: PROMPT }, ...extra });
const assistant = (at, id, tokens, extra = {}) => ({
  type: 'assistant', timestamp: iso(at), cwd: WORKDIR, ...extra,
  message: { id, model: extra.model ?? 'claude-test-4', content: [{ type: 'text', text: PROMPT }], usage: { output_tokens: tokens } },
});
const codex = (at, type, payload) => ({ timestamp: iso(at), type, payload });
const item = (at, payload) => codex(at, 'response_item', payload);
const event = (at, payload) => codex(at, 'event_msg', payload);

function fakeHome() {
  const home = tempDir('speed-home');
  const T = (nowHour() - 2) * HOUR_MS + 600_000; // ten minutes into an hour two hours ago
  const s = 1000;
  const claude = path.join(home, '.claude', 'projects', '-work-somebody-secret-project');
  writeLog(path.join(claude, 'a.jsonl'), [
    user(T),
    assistant(T + 2 * s, 'msg_1', 100),
    assistant(T + 10 * s, 'msg_1', 1000), // the same reply, later in the stream
    user(T + 20 * s),
    { type: 'api-request', timestamp: iso(T + 21 * s), id: 'req_2' },
    assistant(T + 25 * s, 'msg_2', 400, { requestRef: 'req_2' }), // sent time recorded: 4 s, not 5
    user(T + 30 * s),
    assistant(T + 31 * s, 'msg_3', 50), // too few tokens to time
    user(T + 40 * s),
    { type: 'attachment', timestamp: iso(T + 700 * s), attachment: { type: 'thinking_drop' } },
    assistant(T + 741 * s, 'msg_4', 1000), // took 701 s: not timed
    assistant(T + 742 * s, 'msg_5', 1000, { model: '<synthetic>' }),
  ]);
  fs.appendFileSync(path.join(claude, 'a.jsonl'), '{"type":"assistant"'); // still being written
  // a fork copies msg_1 with slightly other times: still one reply
  writeLog(path.join(claude, 'agent', 'fork.jsonl'), [
    user(T + 500, { forkedFrom: { sessionId: 'a' } }),
    assistant(T + 10 * s + 300, 'msg_1', 1000, { forkedFrom: { sessionId: 'a' } }),
  ]);
  // too old: by the file's age, and by the reply's own time
  const month = 40 * 24 * HOUR_MS;
  writeLog(path.join(claude, 'old.jsonl'), [user(T - month), assistant(T - month + s, 'old_1', 1000, { model: 'stale-file' })],
    new Date(Date.now() - month));
  writeLog(path.join(claude, 'touched.jsonl'), [user(T - month), assistant(T - month + s, 'old_2', 1000, { model: 'stale-reply' })]);

  writeLog(path.join(home, '.codex', 'sessions', '2026', 'rollout-a.jsonl'), [
    codex(T, 'session_meta', { id: 'x', cwd: WORKDIR }),
    codex(T, 'turn_context', { model: 'gpt-5-codex', cwd: WORKDIR }),
    event(T, { type: 'task_started' }),
    item(T, { type: 'message', role: 'user', content: [{ type: 'input_text', text: PROMPT }] }),
    item(T + 3 * s, { type: 'reasoning', summary: [] }),
    item(T + 5 * s, { type: 'message', role: 'assistant', content: [] }),
    event(T + 6 * s, { type: 'token_count', info: { total_token_usage: { output_tokens: 600 }, last_token_usage: { output_tokens: 600 } } }),
    event(T + 7 * s, { type: 'token_count', info: { total_token_usage: { output_tokens: 600 }, last_token_usage: { output_tokens: 600 } } }),
  ]);
  writeLog(path.join(home, '.codex', 'archived_sessions', 'rollout-b.jsonl.zst'), [
    codex(T + 100 * s, 'turn_context', { model: 'gpt-5-mini' }),
    item(T + 100 * s, { type: 'message', role: 'user', content: [] }),
    item(T + 102 * s, { type: 'function_call', name: 'shell', arguments: PROMPT }),
    codex(T + 104 * s, 'token_usage_record', { response_id: 'r1', usage: { output_tokens: 300 } }),
    event(T + 104 * s, { type: 'token_count', info: { total_token_usage: { output_tokens: 300 }, last_token_usage: { output_tokens: 300 } } }),
  ]);
  return { home, hour: Math.floor(T / HOUR_MS), T };
}

const cli = (home, args, env = {}) => {
  const base = { ...process.env, HOME: home, BOARD_ROOT: home, BOARD_HOME: path.join(home, '.config', 'openboard') };
  for (const name of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'BOARD_URL', 'BOARD_AGENT', 'BOARD_ADMIN_KEY', 'XDG_CONFIG_HOME']) delete base[name];
  return run(process.execPath, [path.join(REPO, 'src/cli.js'), 'speed', ...args], { env: { ...base, ...env } });
};

const joinAs = (home, id, token) => {
  const dir = path.join(home, '.config', 'openboard', 'agents');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `wb-agent.${id}.token`), `${token}\n`, { mode: 0o600 });
};

describe('board speed: the collector', () => {
  test('reads a compressed log in pieces, and a broken one does not stop the rest', async () => {
    const home = tempDir('speed-zst');
    const T = (nowHour() - 2) * HOUR_MS + 600_000;
    const sessions = path.join(home, '.codex', 'sessions');
    const long = 'x'.repeat(3_000_000); // one line several pieces long
    const turn = (at, id) => [
      item(at, { type: 'message', role: 'user', content: long }),
      item(at + 2000, { type: 'reasoning', summary: [] }),
      codex(at + 4000, 'token_usage_record', { response_id: id, model: 'gpt-5-codex', usage: { output_tokens: 400 } }),
    ];
    writeLog(path.join(sessions, 'good.jsonl.zst'), [...turn(T, 'r1'), ...turn(T + 10_000, 'r2')]);
    fs.writeFileSync(path.join(sessions, 'broken.jsonl.zst'), 'not zstd at all');
    const dry = await cli(home, ['--dry-run']);
    assert.equal(dry.code, 0, dry.all);
    assert.deepEqual(JSON.parse(dry.out).days.flatMap((d) => d.rows), [[Math.floor(T / HOUR_MS), 'gpt-5-codex', 2, 2, 800, 8000]]);
  });

  test('partial speed reads never replace a complete day and recovery uploads again', async (t) => {
    const { home } = fakeHome();
    const board = await startBoard();
    t.after(() => board.close());
    const owner = await board.owner();
    joinAs(home, 'laptop', await board.addAgent('laptop'));
    const send = () => cli(home, ['--as', 'laptop'], { BOARD_URL: board.base });
    const page = async () => table((await owner('GET', '/owner/speed')).data.periods.month);
    assert.equal((await send()).code, 0);
    const original = await page();
    assert.equal(original.length, 3);
    const dir = path.join(home, '.codex', 'archived_sessions');
    const file = path.join(dir, 'rollout-b.jsonl.zst');
    const saved = fs.readFileSync(file);
    fs.writeFileSync(file, 'damaged');
    const partial = await send();
    assert.deepEqual(await page(), original);
    assert.equal(partial.code, 1);
    assert.match(partial.err, /Codex/);
    const plain = path.join(home, '.codex', 'sessions');
    fs.renameSync(plain, plain + '-saved');
    assert.equal((await send()).code, 1);
    assert.deepEqual(await page(), original);
    fs.renameSync(plain + '-saved', plain);
    fs.writeFileSync(file, saved);
    fs.renameSync(dir, dir + '-saved');
    fs.writeFileSync(dir, 'not a directory');
    assert.equal((await send()).code, 1);
    assert.deepEqual(await page(), original);
    fs.unlinkSync(dir);
    fs.renameSync(dir + '-saved', dir);
    assert.equal((await send()).code, 0);
    assert.deepEqual(await page(), original);
  });

  test('reads Claude Code and Codex logs and sends only numbers and model names', async (t) => {
    const { home, hour, T } = fakeHome();
    const dry = await cli(home, ['--dry-run']);
    assert.equal(dry.code, 0, dry.all);
    assert.deepEqual(JSON.parse(dry.out), {
      days: [{ day: dayOf(hour), rows: [
        [hour, 'claude-test-4', 4, 2, 1400, 14_000],
        [hour, 'gpt-5-codex', 1, 1, 600, 5000],
        [hour, 'gpt-5-mini', 1, 1, 300, 4000],
      ] }],
    });
    for (const word of [PROMPT, 'secret-project', home, 'somebody']) assert.ok(!dry.all.includes(word), word);

    const board = await startBoard();
    t.after(() => board.close());
    const owner = await board.owner();
    joinAs(home, 'laptop', await board.addAgent('laptop'));
    const first = await cli(home, ['--as', 'laptop'], { BOARD_URL: board.base });
    assert.equal(first.code, 0, first.all);
    assert.deepEqual(JSON.parse(first.out), { ok: true, days: 1, rows: 3, rejected_rows: 0 });
    const page = async () => table((await owner('GET', '/owner/speed')).data.periods.month);
    assert.deepEqual(await page(), [['GPT-5 Codex', 120], ['Claude Test 4', 100], ['GPT-5 Mini', 75]]);

    // the next run reads from yesterday on: an older reply that turns up later is left alone
    const late = T - 5 * 24 * HOUR_MS;
    writeLog(path.join(home, '.claude', 'projects', 'p', 'late.jsonl'), [user(late), assistant(late + 2000, 'late_1', 800, { model: 'late-model' })]);
    assert.equal((await cli(home, ['--as', 'laptop'], { BOARD_URL: board.base })).code, 0);
    assert.equal((await page()).length, 3);
    assert.equal((await cli(home, ['--as', 'laptop', '--days', '7'], { BOARD_URL: board.base })).code, 0);
    assert.deepEqual((await page()).map(([name]) => name), ['Late Model', 'GPT-5 Codex', 'Claude Test 4', 'GPT-5 Mini']);
    assert.equal((await cli(home, ['--as', 'laptop', '--days', '99'], { BOARD_URL: board.base })).code, 2);
  });

  test('CLAUDE_CONFIG_DIR and CODEX_HOME move where the logs are read from', async () => {
    const home = tempDir('speed-moved');
    const at = (nowHour() - 1) * HOUR_MS;
    writeLog(path.join(home, 'cc', 'projects', 'p', 's.jsonl'), [user(at), assistant(at + 5000, 'm', 500, { model: 'moved-claude' })]);
    writeLog(path.join(home, 'cx', 'sessions', 's.jsonl'), [
      codex(at, 'turn_context', { model: 'moved-codex' }),
      item(at, { type: 'message', role: 'user' }),
      item(at + 2000, { type: 'reasoning' }),
      codex(at + 3000, 'token_usage_record', { response_id: 'r', usage: { output_tokens: 300 } }),
    ]);
    const out = await cli(home, ['--dry-run'], { CLAUDE_CONFIG_DIR: path.join(home, 'cc'), CODEX_HOME: path.join(home, 'cx') });
    assert.equal(out.code, 0, out.all);
    assert.deepEqual(JSON.parse(out.out).days.flatMap((d) => d.rows.map((r) => r[1])), ['moved-claude', 'moved-codex']);
  });

  test('a board that cannot take model speed yet is named as such, and an unreachable one exits 2', async (t) => {
    const { home } = fakeHome();
    joinAs(home, 'laptop', `wba_${'a'.repeat(43)}`);
    const old = http.createServer((req, res) => {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end('{"error":"not_found"}');
    });
    await new Promise((resolve) => old.listen(0, '127.0.0.1', resolve));
    const url = `http://127.0.0.1:${old.address().port}`;
    const refused = await cli(home, ['--as', 'laptop'], { BOARD_URL: url });
    await new Promise((resolve) => old.close(resolve));
    assert.equal(refused.code, 1);
    assert.match(refused.err, /update the board/i);
    const down = await cli(home, ['--as', 'laptop'], { BOARD_URL: url });
    assert.equal(down.code, 2, down.all);
  });
});

async function until(cdp, expr) {
  for (let i = 0; i < 100; i += 1) {
    // a page that is reloading has no context to ask yet
    if (await cdp.evalJs(`Boolean(${expr})`).catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`Timed out: ${expr}`);
}

async function openPage(t, url, { width, height, mobile = false }) {
  const cdp = await openCdp(findChrome(), tempDir('speed-chrome'));
  t.after(() => cdp.close());
  const errors = [];
  const requests = [];
  await cdp.send('Runtime.enable');
  cdp.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text));
  await cdp.send('Network.enable');
  cdp.on('Network.requestWillBeSent', (p) => requests.push(p.request.url));
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
  await cdp.send('Page.navigate', { url });
  return { ...cdp, errors, requests };
}

const listed = `[...document.querySelectorAll('.speed-list li')].map((li) => [li.querySelector('.speed-name').textContent,
  li.querySelector('.speed-value')?.textContent ?? null])`;
const LONG = ['A Model With A Rather Long Name For A Phone', '1 token/s'];
const pick = (period) => `document.querySelector('.speed-period input[value="${period}"]').click()`;

describe('Model speed page', () => {
  const skip = findChrome() ? false : 'Chrome not found';

  test('desktop and phone: fastest first, only models with a number, periods switch without asking again', { skip }, async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    const a = await board.addAgent('mac-a');
    const h = nowHour();
    await upload(board, a, byDay([
      [h - 1, 'gpt-test', 1, 1, 500, 2000],
      [h - 1, 'claude-test-4', 1, 1, 1000, 10_000],
      [h - 100, 'claude-test-4', 1, 1, 1000, 100_000],
      [h - 300, 'month-only', 1, 1, 200, 2000],
      [h - 1, 'name-only-model', 2, 0, 0, 0],
      [h - 1, 'a-model-with-a-rather-long-name-for-a-phone', 1, 1, 200, 200_000],
    ]));
    const link = async () => (await board.admin('POST', '/admin/login-links', {})).data.url;

    const desk = await openPage(t, await link(), { width: 1440, height: 900 });
    await until(desk, `document.querySelector('#mobile-views .mview')`); // the board has loaded
    await desk.evalJs(`(() => { document.getElementById('side-settings').click(); document.getElementById('speed-side').click(); })()`);
    await until(desk, `document.querySelector('.speed-list li')`);
    assert.equal(await desk.evalJs(`document.getElementById('view-title').textContent`), 'Model speed');
    assert.equal(await desk.evalJs(`document.getElementById('side-settings').getAttribute('aria-current')`), 'page');
    // a week at first
    assert.deepEqual(await desk.evalJs(listed), [
      ['GPT Test', '250 token/s'], ['Claude Test 4', '18.2 token/s'], LONG]);
    const reads = () => desk.requests.filter((u) => u.endsWith('/owner/speed')).length;
    const before = reads();
    assert.equal(before, 1);
    await desk.evalJs(pick('day'));
    await until(desk, `document.querySelector('.speed-list li:nth-child(2) .speed-value').textContent === '100 token/s'`);
    const widths = await desk.evalJs(`[...document.querySelectorAll('.speed-bar > i')].map((i) => Math.round(parseFloat(i.style.width)))`);
    assert.deepEqual(widths, [100, 40, 2]);
    await desk.evalJs(pick('month'));
    await until(desk, `document.querySelector('.speed-list li:nth-child(2) .speed-name').textContent === 'Month Only'`);
    assert.deepEqual(await desk.evalJs(listed), [
      ['GPT Test', '250 token/s'], ['Month Only', '100 token/s'], ['Claude Test 4', '18.2 token/s'], LONG]);
    assert.equal(reads(), before, 'switching the period asks nothing');
    // the view is remembered through a reload; the mark tells the new page from the old one
    await desk.evalJs(`window.before = true`);
    await desk.send('Page.reload');
    await until(desk, `!window.before && document.querySelector('.speed-list li')`);
    assert.equal(await desk.evalJs(`document.getElementById('view-title').textContent`), 'Model speed');
    assert.deepEqual(desk.errors, []);

    const phone = await openPage(t, await link(), { width: 390, height: 844, mobile: true });
    await until(phone, `document.querySelector('#mobile-views .mview')`);
    await phone.evalJs(`[...document.querySelectorAll('#mobile-views .mview')].find((b) => b.textContent === 'Model speed').click()`);
    await until(phone, `document.querySelector('.speed-list li')`);
    assert.equal(await phone.evalJs(`document.documentElement.scrollWidth <= 390`), true);
    assert.equal(await phone.evalJs(`[...document.querySelectorAll('.speed-list li')].every((li) => li.scrollWidth <= li.clientWidth)`), true);
    assert.deepEqual(phone.errors, []);
  });

  test('a period without a number says so and leaves the way to one that has some', { skip }, async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    const a = await board.addAgent('mac-a');
    const h = nowHour();
    await upload(board, a, byDay([[h - 1, 'name-only-model', 2, 0, 0, 0]]));
    const open = async () => {
      const cdp = await openPage(t, (await board.admin('POST', '/admin/login-links', {})).data.url, { width: 390, height: 844, mobile: true });
      await until(cdp, `document.querySelector('#mobile-views .mview')`);
      await cdp.evalJs(`[...document.querySelectorAll('#mobile-views .mview')].find((x) => x.textContent === 'Model speed').click()`);
      await until(cdp, `document.querySelector('.speed-list')`);
      return cdp;
    };
    const shown = `(() => { const seen = (s) => Boolean(document.querySelector(s)?.offsetHeight);
      return { periods: seen('.speed-period'), rows: document.querySelectorAll('.speed-list li').length, list: seen('.speed-list'),
        empty: seen('.speed .empty-box') && document.querySelector('.speed .empty-box').textContent }; })()`;
    // Only names anywhere: nothing to switch between.
    const none = await open();
    await until(none, `document.querySelector('.speed .empty-box').textContent`);
    assert.deepEqual(await none.evalJs(shown), { periods: false, rows: 0, list: false, empty: 'No data yet' });
    assert.deepEqual(none.errors, []);

    // The week it opens on has only a name, the month has a number.
    await upload(board, a, byDay([[h - 300, 'month-only', 1, 1, 200, 2000]]));
    const some = await open();
    await until(some, `document.querySelector('.speed .empty-box').textContent`);
    assert.deepEqual(await some.evalJs(shown), { periods: true, rows: 0, list: false, empty: 'No data yet' });
    await some.evalJs(pick('month'));
    assert.deepEqual(await some.evalJs(shown), { periods: true, rows: 1, list: true, empty: false });
    assert.deepEqual(await some.evalJs(listed), [['Month Only', '100 token/s']]);
    await some.evalJs(pick('day'));
    assert.deepEqual(await some.evalJs(shown), { periods: true, rows: 0, list: false, empty: 'No data yet' });
    assert.deepEqual(some.errors, []);
    // The board still sends the names.
    const owner = await board.owner();
    assert.deepEqual((await owner('GET', '/owner/speed')).data.periods.week, [
      { name: 'Month Only', speed: null }, { name: 'Name Only Model', speed: null }]);
  });

  test('a board with no uploads shows the empty box, and the demo shows made-up models', { skip }, async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    const link = (await board.admin('POST', '/admin/login-links', {})).data.url;
    const fresh = await openPage(t, link, { width: 1440, height: 900 });
    await until(fresh, `document.querySelector('#mobile-views .mview')`);
    await fresh.evalJs(`(() => { document.getElementById('side-settings').click(); document.getElementById('speed-side').click(); })()`);
    await until(fresh, `document.querySelector('.empty-box')?.textContent === 'No data yet'`);
    assert.equal(await fresh.evalJs(`document.querySelectorAll('.speed-list li').length`), 0);
    assert.deepEqual(fresh.errors, []);

    const demo = await openPage(t, `${board.base}/demo`, { width: 1440, height: 900 });
    await until(demo, `document.querySelector('#plist .nav-row')`);
    await demo.evalJs(`(() => { document.getElementById('side-settings').click(); document.getElementById('speed-side').click(); })()`);
    await until(demo, `document.querySelector('.speed-list li')`);
    assert.ok(await demo.evalJs(`document.querySelectorAll('.speed-list li .speed-value').length`) >= 3);
    assert.deepEqual(demo.errors, []);
  });
});

test('an enumerated directory missing from a scan is not an optional log root', async (t) => {
  const { collectSpeed } = await import('../src/speed-collect.js');
  const home = fs.realpathSync(tempDir('missing-logs'));
  const parent = path.join(home, '.claude', 'projects');
  const dir = path.join(parent, 'moving');
  const scan = () => collectSpeed({ env: { HOME: home }, since: 0 });
  assert.deepEqual((await scan()).unread, []);
  writeLog(path.join(dir, 'part.jsonl'), [user(Date.now())]);
  const read = fs.readdirSync;
  t.mock.method(fs, 'readdirSync', (folder, options) => {
    const result = read(folder, options);
    if (folder === parent) fs.renameSync(dir, path.join(home, 'moved'));
    return result;
  });
  assert.deepEqual((await scan()).unread, ['Claude Code']);
});

test('a malformed complete line blocks upload but an unfinished tail does not', async (t) => {
  const home = tempDir('split-record');
  const file = path.join(home, '.claude', 'projects', 'sample.jsonl');
  const now = Date.now() - 5000;
  const rows = [user(now), assistant(now + 1000, 'one', 200), assistant(now + 2000, 'two', 400)];
  writeLog(file, rows);
  fs.appendFileSync(file, '{"type":');
  const board = await startBoard();
  t.after(() => board.close());
  joinAs(home, 'sample', await board.addAgent('sample'));
  const send = () => cli(home, ['--as', 'sample'], { BOARD_URL: board.base });
  const read = async () => (await board.pool.query("select model_speed from agents where id='sample'")).rows[0].model_speed;
  assert.equal((await send()).code, 0);
  const before = await read();
  writeLog(file, [rows[0], '{"type":', rows[2]]);
  assert.equal((await send()).code, 1);
  assert.deepEqual(await read(), before);
  assert.equal(JSON.parse((await cli(home, ['--dry-run'])).out).days[0].rows[0][2], 1);
  writeLog(file, [rows[0], ' ', rows[1], rows[2]]);
  assert.equal((await send()).code, 0);
});
