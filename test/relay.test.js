import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { describe, test } from 'node:test';
import { startBoard } from './helpers.js';
import {
  acquireRelayLock,
  isAllowedUrlIp,
  loadRelayTargets,
  relayLockPath,
  relayStatePath,
  relayTargetsPath,
  runRelayOnce,
} from '../src/relay.js';

function mkHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-relay-test-'));
  fs.chmodSync(dir, 0o700);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeTargets(home, obj, mode = 0o600) {
  const file = relayTargetsPath(home);
  fs.writeFileSync(file, `${JSON.stringify(obj, null, 2)}\n`, { mode });
  fs.chmodSync(file, mode);
  return file;
}

async function startWebhookServer(t, handler) {
  const hits = [];
  const srv = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    const raw = Buffer.concat(chunks);
    const entry = {
      method: req.method,
      url: req.url,
      headers: req.headers,
      raw,
      body: raw.length ? JSON.parse(raw.toString('utf8')) : null,
    };
    hits.push(entry);
    await handler(req, res, entry);
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  t.after(() => new Promise((r) => srv.close(r)));
  return { url: `http://127.0.0.1:${port}/hook`, port, hits };
}

describe('Batch 4A-2: Host relay engine (SSRF dual-layer, allowlists, snapshot-bound permit, crash recovery & flock)', () => {
  test('isAllowedUrlIp blocks private/link-local/mapped-IPv6/NAT64/6to4 and enforces local-http boundary', () => {
    // Public IPv4/IPv6 on https: allowed (including IPv6 dotted-quad tail form)
    assert.equal(isAllowedUrlIp('93.184.216.34', 'https:', false), true);
    assert.equal(isAllowedUrlIp('2606:2800:220:1:248:1893:25c8:1946', 'https:', false), true);
    assert.equal(isAllowedUrlIp('2606:2800::93.184.216.34', 'https:', false), true);

    // Public IP on http: ALWAYS blocked, even with allowLocalHttp = true
    assert.equal(isAllowedUrlIp('93.184.216.34', 'http:', false), false);
    assert.equal(isAllowedUrlIp('93.184.216.34', 'http:', true), false);

    // Loopback: allowed ONLY when allowLocalHttp = true
    assert.equal(isAllowedUrlIp('127.0.0.1', 'http:', false), false);
    assert.equal(isAllowedUrlIp('127.0.0.1', 'http:', true), true);
    assert.equal(isAllowedUrlIp('127.0.0.42', 'https:', false), false);
    assert.equal(isAllowedUrlIp('127.0.0.42', 'https:', true), true);
    assert.equal(isAllowedUrlIp('::1', 'http:', false), false);
    assert.equal(isAllowedUrlIp('::1', 'http:', true), true);
    assert.equal(isAllowedUrlIp('::ffff:127.0.0.1', 'http:', false), false);
    assert.equal(isAllowedUrlIp('::ffff:127.0.0.1', 'http:', true), true);
    assert.equal(isAllowedUrlIp('::ffff:7f00:1', 'http:', false), false);
    assert.equal(isAllowedUrlIp('::ffff:7f00:1', 'http:', true), true);

    // Blocked metadata, private, CGNAT, link-local, unspecified, multicast, NAT64, 6to4, zone IDs
    const blocked = [
      '169.254.169.254',
      '10.0.0.1',
      '100.64.0.1',
      '172.16.0.1',
      '192.168.1.1',
      '0.0.0.0',
      '0.1.2.3',
      '224.0.0.1',
      '255.255.255.255',
      '::',
      'fe80::1',
      'fe80::1%lo0',
      'fc00::1',
      'fd12:3456::1',
      'ff02::1',
      '::ffff:169.254.169.254',
      '::ffff:a9fe:a9fe',
      '::ffff:10.0.0.1',
      '64:ff9b::169.254.169.254',
      '2002:a9fe:a9fe::1',
      '2001:db8::1',
      'not-an-ip',
    ];
    for (const ip of blocked) {
      assert.equal(isAllowedUrlIp(ip, 'https:', true), false, `https should block ${ip}`);
      assert.equal(isAllowedUrlIp(ip, 'http:', true), false, `http should block ${ip}`);
    }
  });

  test('relay-targets.json rejects world/group-readable files, symlinks, missing allowed_destinations, and unauthorized agents', async (t) => {
    const home = mkHome(t);
    const badFile = writeTargets(home, { version: 1, targets: {} }, 0o644);
    assert.throws(() => loadRelayTargets(home), /permissions|mode/i);
    fs.unlinkSync(badFile);

    // Symlink must be refused via O_NOFOLLOW
    const real = path.join(home, 'real-targets.json');
    fs.writeFileSync(real, '{"version":1,"targets":{}}\n', { mode: 0o600 });
    fs.symlinkSync(real, relayTargetsPath(home));
    assert.throws(() => loadRelayTargets(home));
    fs.unlinkSync(relayTargetsPath(home));
    fs.unlinkSync(real);

    // Test missing allowed_destinations and unauthorized destination/agent against real board
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    const owner = await board.owner();
    const helperScript = path.join(home, 't3-helper.mjs');
    const logFile = path.join(home, 't3-calls.jsonl');
    fs.writeFileSync(
      helperScript,
      `#!/usr/bin/env node
import fs from 'node:fs';
let buf = '';
for await (const ch of process.stdin) buf += ch;
fs.appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ payload: JSON.parse(buf), hasAdmin: Boolean(process.env.BOARD_ADMIN_KEY) }) + '\\n');
`,
      { mode: 0o700 },
    );

    const tokA = await board.addAgent('t3-missing-allow', { channel: 'push-t3', route: { target: 't3-no-dest', thread_id: 'th-1' } });
    const tokB = await board.addAgent('t3-wrong-dest', { channel: 'push-t3', route: { target: 't3-strict', thread_id: 'th-evil' } });
    const tokC = await board.addAgent('t3-ok', { channel: 'push-t3', route: { target: 't3-strict', thread_id: 'th-good' } });
    const tokD = await board.addAgent('t3-unlisted', { channel: 'push-t3', route: { target: 't3-strict', thread_id: 'th-good' } });

    writeTargets(home, {
      version: 1,
      targets: {
        't3-no-dest': {
          type: 't3',
          command: helperScript,
          allowed_agent_ids: ['t3-missing-allow'],
          allowed_destinations: [],
        },
        't3-strict': {
          type: 't3',
          command: helperScript,
          allowed_agent_ids: ['t3-wrong-dest', 't3-ok'],
          allowed_destinations: ['th-good'],
        },
      },
    });

    await owner('POST', '/owner/task', { project: 'app', agent_id: 't3-missing-allow', text: 'A' });
    await owner('POST', '/owner/task', { project: 'app', agent_id: 't3-wrong-dest', text: 'B' });
    await owner('POST', '/owner/task', { project: 'app', agent_id: 't3-ok', text: 'C' });
    await owner('POST', '/owner/task', { project: 'app', agent_id: 't3-unlisted', text: 'D' });

    const res = await runRelayOnce({
      home,
      baseUrl: board.base,
      agents: [
        { id: 't3-missing-allow', token: tokA },
        { id: 't3-wrong-dest', token: tokB },
        { id: 't3-ok', token: tokC },
        { id: 't3-unlisted', token: tokD },
      ],
    });
    assert.equal(res.delivered, 1);
    assert.equal(res.failed, 3);

    const calls = fs.readFileSync(logFile, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(calls.length, 1);
    assert.equal(calls[0].payload.agent_id, 't3-ok');
    assert.equal(calls[0].payload.destination, 'th-good');
    assert.equal(calls[0].hasAdmin, false);

    // Verify failure refusal codes stored on board messages
    const msgs = await board.pool.query('select agent_id, receipt, refusal from messages where kind = $1 order by agent_id', ['task']);
    const byAgent = Object.fromEntries(msgs.rows.map((r) => [r.agent_id, r]));
    assert.equal(byAgent['t3-missing-allow'].receipt, 'failed');
    assert.match(byAgent['t3-missing-allow'].refusal, /missing_destination_allowlist/);
    assert.equal(byAgent['t3-wrong-dest'].receipt, 'failed');
    assert.match(byAgent['t3-wrong-dest'].refusal, /destination_not_allowed/);
    assert.equal(byAgent['t3-unlisted'].receipt, 'failed');
    assert.match(byAgent['t3-unlisted'].refusal, /target_not_allowed/);
    assert.equal(byAgent['t3-ok'].receipt, 'delivered');
  });

  test('webhook signs HMAC-SHA256 + idempotency key and blocks literal IP, multi-IP DNS, DNS rebind, and 302 redirects', async (t) => {
    const home = mkHome(t);
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    const owner = await board.owner();
    const hmacKey = ['demo', 'hmac', 'key'].join('-');

    const okHook = await startWebhookServer(t, (_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"ok":true}');
    });
    const redirHook = await startWebhookServer(t, (_req, res) => {
      res.writeHead(302, { location: okHook.url });
      res.end();
    });

    const tokOk = await board.addAgent('wh-ok', { channel: 'push-webhook', route: { target: 'local-ok' } });
    const tokLit = await board.addAgent('wh-lit', { channel: 'push-webhook', route: { target: 'lit-imds' } });
    const tokMulti = await board.addAgent('wh-multi', { channel: 'push-webhook', route: { target: 'dns-multi' } });
    const tokRedir = await board.addAgent('wh-redir', { channel: 'push-webhook', route: { target: 'local-redir' } });
    const tokRebind = await board.addAgent('wh-rebind', { channel: 'push-webhook', route: { target: 'dns-rebind' } });

    writeTargets(home, {
      version: 1,
      targets: {
        'local-ok': {
          type: 'webhook',
          url: okHook.url,
          allow_local_http: true,
          secret: hmacKey,
          allowed_agent_ids: ['wh-ok'],
        },
        'lit-imds': {
          type: 'webhook',
          url: 'https://[::ffff:169.254.169.254]/latest/meta-data',
          allow_local_http: true,
          allowed_agent_ids: ['wh-lit'],
        },
        'dns-multi': {
          type: 'webhook',
          url: 'https://dual.example.test/hook',
          allow_local_http: false,
          allowed_agent_ids: ['wh-multi'],
        },
        'local-redir': {
          type: 'webhook',
          url: redirHook.url,
          allow_local_http: true,
          allowed_agent_ids: ['wh-redir'],
        },
        'dns-rebind': {
          type: 'webhook',
          url: `http://rebind.example.test:${okHook.port}/hook`,
          allow_local_http: true,
          allowed_agent_ids: ['wh-rebind'],
        },
      },
    });

    await owner('POST', '/owner/task', { project: 'app', agent_id: 'wh-ok', text: 'Hello webhook' });
    await owner('POST', '/owner/task', { project: 'app', agent_id: 'wh-lit', text: 'Should block literal' });
    await owner('POST', '/owner/task', { project: 'app', agent_id: 'wh-multi', text: 'Should block multi-IP' });
    await owner('POST', '/owner/task', { project: 'app', agent_id: 'wh-redir', text: 'Should block redirect' });
    await owner('POST', '/owner/task', { project: 'app', agent_id: 'wh-rebind', text: 'First lookup ok' });

    let rebindCalls = 0;
    const dnsLookup = async (hostname) => {
      if (hostname === 'dual.example.test') {
        return [
          { address: '93.184.216.34', family: 4 },
          { address: '169.254.169.254', family: 4 },
        ];
      }
      if (hostname === 'rebind.example.test') {
        rebindCalls += 1;
        return rebindCalls === 1
          ? [{ address: '127.0.0.1', family: 4 }]
          : [{ address: '169.254.169.254', family: 4 }];
      }
      throw new Error(`unexpected dns lookup: ${hostname}`);
    };

    const res = await runRelayOnce({
      home,
      baseUrl: board.base,
      dnsLookup,
      agents: [
        { id: 'wh-ok', token: tokOk },
        { id: 'wh-lit', token: tokLit },
        { id: 'wh-multi', token: tokMulti },
        { id: 'wh-redir', token: tokRedir },
        { id: 'wh-rebind', token: tokRebind },
      ],
    });
    assert.equal(res.delivered, 2);
    assert.equal(res.failed, 3);
    assert.equal(okHook.hits.length, 2);

    // Second message to rebind.example.test resolves to 169.254.169.254 -> blocked with 0 outbound hits!
    const mRebind2 = await owner('POST', '/owner/task', { project: 'app', agent_id: 'wh-rebind', text: 'Rebound to IMDS' });
    const res2 = await runRelayOnce({
      home,
      baseUrl: board.base,
      dnsLookup,
      agents: [{ id: 'wh-rebind', token: tokRebind }],
    });
    assert.equal(res2.failed, 1);
    assert.equal(okHook.hits.length, 2);
    const rebRow = (await board.pool.query('select receipt, refusal from messages where id = $1::bigint', [mRebind2.data.task_id_str])).rows[0];
    assert.equal(rebRow.receipt, 'failed');
    assert.equal(rebRow.refusal, 'webhook_ip_blocked');

    // Verify HMAC-SHA256 & X-Board-Idempotency-Key on the first hit
    const hit = okHook.hits[0];
    const expectedSig = `sha256=${crypto.createHmac('sha256', hmacKey).update(hit.raw).digest('hex')}`;
    assert.equal(hit.headers['x-board-signature-256'], expectedSig);
    assert.equal(hit.headers['x-board-idempotency-key'], `${hit.body.board_instance_id}:wh-ok:${hit.body.reply_id_str}`);
    assert.equal(hit.body.text, 'Hello webhook');

    // Verify redirect was never followed to okHook
    assert.equal(redirHook.hits.length, 1);
    assert.equal(okHook.hits.length, 2);
  });

  test('P1-1: route change after fetch (both in-process and across crash/restart/re-fetch) refuses silent redirect and acks checking', async (t) => {
    const home = mkHome(t);
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    const owner = await board.owner();

    const hookA = await startWebhookServer(t, (_req, res) => { res.writeHead(200); res.end('ok'); });
    const hookB = await startWebhookServer(t, (_req, res) => { res.writeHead(200); res.end('ok'); });
    const hookC = await startWebhookServer(t, (_req, res) => { res.writeHead(200); res.end('ok'); });

    const tok = await board.addAgent('rebind-bot', { channel: 'push-webhook', route: { target: 'hook-a' } });
    writeTargets(home, {
      version: 1,
      targets: {
        'hook-a': { type: 'webhook', url: hookA.url, allow_local_http: true, allowed_agent_ids: ['rebind-bot'] },
        'hook-b': { type: 'webhook', url: hookB.url, allow_local_http: true, allowed_agent_ids: ['rebind-bot'] },
        'hook-c': { type: 'webhook', url: hookC.url, allow_local_http: true, allowed_agent_ids: ['rebind-bot'] },
      },
    });

    // Part A: in-process rebind right after fetch_replies -> 409 route_changed -> 0 hits on A & B -> acked checking
    const m1 = await owner('POST', '/owner/task', { project: 'app', agent_id: 'rebind-bot', text: 'Task before rebind A->B' });
    let rebindDone = false;
    const r1 = await runRelayOnce({
      home,
      baseUrl: board.base,
      agents: [{ id: 'rebind-bot', token: tok }],
      hooks: {
        afterFetch: async () => {
          if (rebindDone) return;
          rebindDone = true;
          await board.admin('PUT', '/admin/agents/rebind-bot/route', { channel: 'push-webhook', route: { target: 'hook-b' } });
        },
      },
    });
    assert.equal(r1.checking, 1);
    assert.equal(hookA.hits.length, 0);
    assert.equal(hookB.hits.length, 0);
    const row1 = (await board.pool.query('select receipt, refusal from messages where id = $1::bigint', [m1.data.task_id_str])).rows[0];
    assert.equal(row1.receipt, 'checking');
    assert.equal(row1.refusal, 'route_changed_before_send');

    // Part B: crash right after fetch_replies persists route_version=2 -> admin rebinds B->C (route_version=3) -> restart & re-fetch
    // Must STILL refuse silent redirect to C and ack checking!
    const m2 = await owner('POST', '/owner/task', { project: 'app', agent_id: 'rebind-bot', text: 'Task before crash+rebind B->C' });
    await assert.rejects(
      () => runRelayOnce({
        home,
        baseUrl: board.base,
        agents: [{ id: 'rebind-bot', token: tok }],
        hooks: {
          afterFetch: async () => { throw new Error('simulated_crash_after_fetch'); },
        },
      }),
      /simulated_crash_after_fetch/,
    );
    await board.admin('PUT', '/admin/agents/rebind-bot/route', { channel: 'push-webhook', route: { target: 'hook-c' } });
    const r2 = await runRelayOnce({
      home,
      baseUrl: board.base,
      agents: [{ id: 'rebind-bot', token: tok }],
    });
    assert.equal(r2.checking, 1);
    assert.equal(hookB.hits.length, 0);
    assert.equal(hookC.hits.length, 0);
    const row2 = (await board.pool.query('select receipt, refusal from messages where id = $1::bigint', [m2.data.task_id_str])).rows[0];
    assert.equal(row2.receipt, 'checking');
    assert.equal(row2.refusal, 'route_changed_before_send');

    // Part C: brand-new message after rebind delivers cleanly to hook-c under route_version=3
    const m3 = await owner('POST', '/owner/task', { project: 'app', agent_id: 'rebind-bot', text: 'Fresh task for C' });
    const r3 = await runRelayOnce({
      home,
      baseUrl: board.base,
      agents: [{ id: 'rebind-bot', token: tok }],
    });
    assert.equal(r3.delivered, 1);
    assert.equal(hookC.hits.length, 1);
    assert.equal(hookC.hits[0].body.reply_id_str, m3.data.task_id_str);
  });

  test('crash recovery (delivered_pending_ack & mid-flight sending) and 5xx/timeout/disconnect ack checking with 0 duplicate sends', async (t) => {
    const home = mkHome(t);
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    const owner = await board.owner();

    let mode = 'ok';
    const hook = await startWebhookServer(t, (req, res) => {
      if (mode === 'ok') { res.writeHead(200); res.end('ok'); return; }
      if (mode === '503') { res.writeHead(503); res.end('busy'); return; }
      if (mode === 'disconnect') { req.socket.destroy(); return; }
      if (mode === 'timeout') { /* intentionally never respond */ }
    });

    const tok = await board.addAgent('crash-bot', { channel: 'push-webhook', route: { target: 'local' } });
    writeTargets(home, {
      version: 1,
      targets: {
        local: { type: 'webhook', url: hook.url, allow_local_http: true, timeout_ms: 200, allowed_agent_ids: ['crash-bot'] },
      },
    });

    // 1. Crash after webhook 200 BEFORE ack_replies -> restart re-acks delivered with ZERO duplicate sends!
    const m1 = await owner('POST', '/owner/task', { project: 'app', agent_id: 'crash-bot', text: 'Crash before ack' });
    await assert.rejects(
      () => runRelayOnce({
        home,
        baseUrl: board.base,
        agents: [{ id: 'crash-bot', token: tok }],
        hooks: { beforeAck: async () => { throw new Error('crash_before_ack'); } },
      }),
      /crash_before_ack/,
    );
    assert.equal(hook.hits.length, 1);
    const stAfterCrash = JSON.parse(fs.readFileSync(relayStatePath(home), 'utf8'));
    const entry1 = Object.values(stAfterCrash.items).find((x) => x.reply_id_str === m1.data.task_id_str);
    assert.equal(entry1.status, 'delivered_pending_ack');

    // Restart -> MUST NOT hit webhook again, just complete ack_replies('delivered')!
    const r1 = await runRelayOnce({ home, baseUrl: board.base, agents: [{ id: 'crash-bot', token: tok }] });
    assert.equal(r1.delivered, 1);
    assert.equal(hook.hits.length, 1);
    assert.equal((await board.pool.query('select receipt from messages where id = $1::bigint', [m1.data.task_id_str])).rows[0].receipt, 'delivered');

    // 2. HTTP 503 -> checking
    mode = '503';
    const m2 = await owner('POST', '/owner/task', { project: 'app', agent_id: 'crash-bot', text: 'Gets 503' });
    const r2 = await runRelayOnce({ home, baseUrl: board.base, agents: [{ id: 'crash-bot', token: tok }] });
    assert.equal(r2.checking, 1);
    const row2 = (await board.pool.query('select receipt, refusal from messages where id = $1::bigint', [m2.data.task_id_str])).rows[0];
    assert.equal(row2.receipt, 'checking');
    assert.match(row2.refusal, /webhook_http_5xx/);

    // 3. Disconnect -> checking
    mode = 'disconnect';
    const m3 = await owner('POST', '/owner/task', { project: 'app', agent_id: 'crash-bot', text: 'Gets disconnect' });
    const r3 = await runRelayOnce({ home, baseUrl: board.base, agents: [{ id: 'crash-bot', token: tok }] });
    assert.equal(r3.checking, 1);
    const row3 = (await board.pool.query('select receipt, refusal from messages where id = $1::bigint', [m3.data.task_id_str])).rows[0];
    assert.equal(row3.receipt, 'checking');
    assert.match(row3.refusal, /delivery_disconnect/);

    // 4. Timeout -> checking
    mode = 'timeout';
    const m4 = await owner('POST', '/owner/task', { project: 'app', agent_id: 'crash-bot', text: 'Gets timeout' });
    const r4 = await runRelayOnce({ home, baseUrl: board.base, agents: [{ id: 'crash-bot', token: tok }] });
    assert.equal(r4.checking, 1);
    const row4 = (await board.pool.query('select receipt, refusal from messages where id = $1::bigint', [m4.data.task_id_str])).rows[0];
    assert.equal(row4.receipt, 'checking');
    assert.match(row4.refusal, /delivery_timeout/);

    // 5. Crash mid-flight (stuck in 'sending') -> restart acks checking with ZERO resend!
    mode = 'ok';
    const hitsBefore = hook.hits.length;
    const m5 = await owner('POST', '/owner/task', { project: 'app', agent_id: 'crash-bot', text: 'Mid-flight crash' });
    await assert.rejects(
      () => runRelayOnce({
        home,
        baseUrl: board.base,
        agents: [{ id: 'crash-bot', token: tok }],
        hooks: { beforeTransport: async () => { throw new Error('killed_mid_flight'); } },
      }),
      /killed_mid_flight/,
    );
    const r5 = await runRelayOnce({ home, baseUrl: board.base, agents: [{ id: 'crash-bot', token: tok }] });
    assert.equal(r5.checking, 1);
    assert.equal(hook.hits.length, hitsBefore);
    const row5 = (await board.pool.query('select receipt, refusal from messages where id = $1::bigint', [m5.data.task_id_str])).rows[0];
    assert.equal(row5.receipt, 'checking');
    assert.equal(row5.refusal, 'interrupted_during_delivery');
  });

  test('OS kernel flock excludes concurrent relay processes and auto-releases on SIGKILL', async (t) => {
    const home = mkHome(t);
    const relayModuleUrl = new URL('../src/relay.js', import.meta.url).href;
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { acquireRelayLock } from ${JSON.stringify(relayModuleUrl)};
const lock = acquireRelayLock(${JSON.stringify(home)});
process.stdout.write('LOCKED\\n');
setInterval(() => {}, 60000);`,
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    t.after(() => { try { child.kill('SIGKILL'); } catch {} });

    await new Promise((resolve, reject) => {
      let out = '';
      child.stdout.on('data', (d) => {
        out += d.toString('utf8');
        if (out.includes('LOCKED')) resolve();
      });
      child.on('exit', (code) => reject(new Error(`lock holder exited early: ${code}`)));
    });

    // While child holds OS flock, second acquire MUST fail immediately
    assert.throws(() => acquireRelayLock(home), (err) => err && err.code === 'relay_locked');
    assert.ok(fs.existsSync(relayLockPath(home)));

    // SIGKILL child -> OS kernel auto-releases flock immediately
    const exited = new Promise((r) => child.once('exit', r));
    child.kill('SIGKILL');
    await exited;

    const lock2 = acquireRelayLock(home);
    assert.equal(typeof lock2.release, 'function');
    lock2.release();
  });
});
