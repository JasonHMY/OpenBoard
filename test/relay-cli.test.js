import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { describe, test } from 'node:test';
import { run as runProcess, startBoard } from './helpers.js';
import { main as cli } from '../src/cli.js';
import { defaultEntryPath, manifestPath, relayLogPath, relayPidPath, relayServicePath, saveRelayService, tokenPath } from '../src/install.js';
import { relayLockPath, relayServes, relayStatePath, relayTargetsPath } from '../src/relay.js';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);

// Also bound open handles left behind after a failed assertion.
setTimeout(() => {
  fs.writeSync(2, 'relay-cli.test.js timed out after 120 seconds\n');
  process.exit(1);
}, 120_000).unref();

function mkEnv(t, board, extra = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-relay-cli-home-'));
  const serviceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-relay-cli-svc-'));
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-relay-cli-work-'));
  fs.chmodSync(home, 0o700);
  t.after(() => {
    fs.rmSync(home, { recursive: true, force: true });
    fs.rmSync(serviceDir, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  });
  return {
    home,
    serviceDir,
    work,
    env: {
      ...process.env,
      HOME: work,
      BOARD_ROOT: ROOT,
      BOARD_HOME: home,
      BOARD_URL: board.base,
      BOARD_ADMIN_KEY: board.adminKey,
      BOARD_SERVICE_DIR: serviceDir,
      BOARD_RELAY_STOP_TIMEOUT_MS: '400',
      ...extra,
    },
  };
}

async function runCliCapture(argv, env) {
  let stdout = '';
  let stderr = '';
  const origOut = process.stdout.write.bind(process.stdout);
  const origErr = process.stderr.write.bind(process.stderr);
  process.stdout.write = (chunk) => { stdout += String(chunk); return true; };
  process.stderr.write = (chunk) => { stderr += String(chunk); return true; };
  let code;
  let error = null;
  try {
    code = await cli(argv, env);
  } catch (e) {
    error = e;
    code = e.exitCode ?? 2;
  } finally {
    process.stdout.write = origOut;
    process.stderr.write = origErr;
  }
  return { code, stdout, stderr, error };
}

async function spawnStubbornLockHolder(t, home) {
  const relayMod = new URL('../src/relay.js', import.meta.url).href;
  const child = spawn(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `import fs from 'node:fs';
import { acquireRelayLock } from ${JSON.stringify(relayMod)};
process.on('SIGTERM', () => {});
process.on('SIGINT', () => {});
process.stdin.resume().on('end', () => process.exit(1));
const lock = acquireRelayLock(${JSON.stringify(home)});
fs.writeFileSync(${JSON.stringify(relayPidPath(home))}, String(process.pid) + '\\n', { mode: 0o600 });
process.stdout.write('STUBBORN_READY\\n');
setInterval(() => lock.path, 60000);`,
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  );
  t.after(() => { try { child.kill('SIGKILL'); } catch {} });
  await new Promise((resolve, reject) => {
    let buf = '';
    child.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      if (buf.includes('STUBBORN_READY')) resolve();
    });
    child.on('exit', (c) => reject(new Error(`stubborn holder exited early: ${c}`)));
  });
  return child;
}

async function startWebhook(t) {
  const hits = [];
  const srv = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const ch of req) chunks.push(ch);
    hits.push({ headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => srv.close(r)));
  return { url: `http://127.0.0.1:${srv.address().port}/hook`, hits };
}

describe('Batch 4B: Host relay CLI, shared service lifecycle & P1-3 fail-closed uninstall', () => {
  test('relay target add/list/remove, agent route, relay once, and start/status/stop lifecycle', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    const owner = await board.owner();
    const hook = await startWebhook(t);
    const ctx = mkEnv(t, board, { TEST_HOOK_HMAC: ['my', 'demo', 'hmac'].join('-') });

    // Add pull agent first, then bind route via `board agent route`.
    let r = await runCliCapture(['agent', 'add', 'bot-one', '--kind', 'codex'], ctx.env);
    assert.equal(r.code, 0, r.error?.message || r.stdout);

    // Reject t3 target without --destinations
    r = await runCliCapture([
      'relay', 'target', 'add', 'bad-t3', '--type', 't3', '--command', '/bin/true', '--agents', 'bot-one',
    ], ctx.env);
    assert.notEqual(r.code, 0);

    // Add valid webhook target reading HMAC from env var (never argv)
    r = await runCliCapture([
      'relay', 'target', 'add', 'local-hook',
      '--type', 'webhook',
      '--url', hook.url,
      '--allow-local-http',
      '--secret-env', 'TEST_HOOK_HMAC',
      '--agents', 'bot-one',
    ], ctx.env);
    assert.equal(r.code, 0, r.error?.message || r.stdout);
    assert.equal(fs.statSync(relayTargetsPath(ctx.home)).mode & 0o777, 0o600);

    // `relay target list --json` MUST redact secret
    r = await runCliCapture(['relay', 'target', 'list', '--json'], ctx.env);
    assert.equal(r.code, 0);
    const listed = JSON.parse(r.stdout);
    assert.equal(listed['local-hook'].type, 'webhook');
    assert.equal(listed['local-hook'].has_secret, true);
    assert.equal(listed['local-hook'].secret, undefined);
    assert.equal(r.stdout.includes('my-demo-hmac'), false);

    // Bind push route via `board agent route`
    r = await runCliCapture([
      'agent', 'route', 'bot-one', '--channel', 'push-webhook', '--route', '{"target":"local-hook"}',
    ], ctx.env);
    assert.equal(r.code, 0, r.error?.message || r.stdout);

    // Dispatch task & deliver via `board relay once`
    await owner('POST', '/owner/task', { project: 'app', agent_id: 'bot-one', text: 'Deliver via CLI' });
    r = await runCliCapture(['relay', 'once', '--json'], ctx.env);
    assert.equal(r.code, 0, r.error?.message || r.stdout);
    assert.equal(JSON.parse(r.stdout).delivered, 1);
    assert.equal(hook.hits.length, 1);
    assert.equal(hook.hits[0].body.text, 'Deliver via CLI');

    // Start background daemon, verify status, then stop cleanly
    r = await runCliCapture(['relay', 'start', '--interval-ms', '200'], ctx.env);
    assert.equal(r.code, 0, r.error?.message || r.stdout);
    t.after(() => {
      try {
        const pid = Number(fs.readFileSync(relayPidPath(ctx.home), 'utf8').trim());
        if (pid > 1) process.kill(pid, 'SIGKILL');
      } catch {}
    });
    r = await runCliCapture(['relay', 'status', '--json'], ctx.env);
    assert.equal(r.code, 0);
    const stUp = JSON.parse(r.stdout);
    assert.equal(JSON.parse(fs.readFileSync(relayServicePath(ctx.home))).board_url, board.base);
    assert.equal(stUp.running, true);
    assert.equal(stUp.lock_held, true);

    r = await runCliCapture(['relay', 'stop'], ctx.env);
    assert.equal(r.code, 0, r.error?.message || r.stdout);
    r = await runCliCapture(['relay', 'status', '--json'], ctx.env);
    assert.equal(JSON.parse(r.stdout).running, false);
    assert.equal(JSON.parse(r.stdout).lock_held, false);

    // Remove target
    r = await runCliCapture(['relay', 'target', 'remove', 'local-hook'], ctx.env);
    assert.equal(r.code, 0);
  });

  test('P1-3: single agent remove keeps shared relay for other bound agents, and aborts on stop failure for last agent even with --force', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    const hook = await startWebhook(t);
    const ctx = mkEnv(t, board);

    assert.equal((await runCliCapture(['agent', 'add', 'share-a', '--kind', 'codex'], ctx.env)).code, 0);
    assert.equal((await runCliCapture(['agent', 'add', 'share-b', '--kind', 'codex'], ctx.env)).code, 0);
    assert.equal((await runCliCapture([
      'relay', 'target', 'add', 'h1', '--type', 'webhook', '--url', hook.url, '--allow-local-http', '--agents', 'share-a,share-b',
    ], ctx.env)).code, 0);
    assert.equal((await runCliCapture(['agent', 'route', 'share-a', '--channel', 'push-webhook', '--route', '{"target":"h1"}'], ctx.env)).code, 0);
    assert.equal((await runCliCapture(['agent', 'route', 'share-b', '--channel', 'push-webhook', '--route', '{"target":"h1"}'], ctx.env)).code, 0);
    assert.equal((await runCliCapture(['relay', 'install-service', '--type', 'pid', '--no-load'], ctx.env)).code, 0);

    // Write a relay-state.json entry so we verify preservation on stop failure
    fs.writeFileSync(relayStatePath(ctx.home), '{"version":1,"snapshots":{},"items":{}}\n', { mode: 0o600 });

    // Start real stubborn lock holder simulating a relay process that refuses to stop
    const stubborn = await spawnStubbornLockHolder(t, ctx.home);

    // Removing share-a (NOT the last user) MUST succeed without stopping shared relay!
    const remA = await runCliCapture(['agent', 'remove', 'share-a'], ctx.env);
    assert.equal(remA.code, 0, remA.error?.message || remA.stdout);
    const svcAfterA = JSON.parse(fs.readFileSync(relayServicePath(ctx.home), 'utf8'));
    assert.deepEqual(svcAfterA.bound_agents, ['share-b']);
    assert.equal(svcAfterA.board_url, board.base);
    assert.equal(fs.existsSync(tokenPath(ctx.home, 'share-a')), false);

    // Now share-b IS the last user! Even with --force, stop failure MUST abort and preserve ALL of share-b's files + relay files!
    const remBFail = await runCliCapture(['agent', 'remove', 'share-b', '--force'], ctx.env);
    assert.notEqual(remBFail.code, 0);
    assert.equal(fs.existsSync(manifestPath(ctx.home, 'share-b')), true);
    assert.equal(fs.existsSync(tokenPath(ctx.home, 'share-b')), true);
    assert.equal(fs.existsSync(defaultEntryPath(ctx.home, 'share-b')), true);
    assert.equal(fs.existsSync(relayServicePath(ctx.home)), true);
    assert.equal(fs.existsSync(relayStatePath(ctx.home)), true);

    // Kill stubborn holder, then retry `agent remove share-b` -> succeeds cleanly with 0 residue!
    const exited = new Promise((r) => stubborn.once('exit', r));
    stubborn.kill('SIGKILL');
    await exited;

    const remBOk = await runCliCapture(['agent', 'remove', 'share-b'], ctx.env);
    assert.equal(remBOk.code, 0, remBOk.error?.message || remBOk.stdout);
    assert.equal(fs.existsSync(relayServicePath(ctx.home)), false);
    assert.equal(fs.existsSync(relayStatePath(ctx.home)), false);
    assert.equal(fs.existsSync(relayLockPath(ctx.home)), false);
    assert.equal(fs.existsSync(tokenPath(ctx.home, 'share-b')), false);
  });

  test('P1-3: whole-site board uninstall --force stops shared relay FIRST, preserves both shared agents on stop failure, and reaches Residue: 0 on retry', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    const hook = await startWebhook(t);
    const ctx = mkEnv(t, board);
    const checkout = path.join(ctx.work, 'checkout');
    for (const item of ['bin', 'src', 'public', 'docker-compose.yml', 'Dockerfile', 'package.json']) {
      fs.cpSync(path.join(ROOT, item), path.join(checkout, item), { recursive: true });
    }
    fs.writeFileSync(path.join(checkout, '.env'), 'POSTGRES_PASSWORD=testpw\nBOARD_ADMIN_KEY=wbm_test\nBOARD_PORT=8080\nBOARD_PUBLIC_URL=http://127.0.0.1:8080\nBOARD_TZ=UTC\nBOARD_DB_VOLUME=openboard_db-data\n', { mode: 0o600 });
    fs.writeFileSync(path.join(ctx.home, 'install.env'), `PREEXISTING_IMAGES=\nENV_CREATED=yes\nENV_ROOT=${checkout}\n`, { mode: 0o600 });

    assert.equal((await runCliCapture(['agent', 'add', 'uni-a', '--kind', 'codex'], ctx.env)).code, 0);
    assert.equal((await runCliCapture(['agent', 'add', 'uni-b', '--kind', 'codex'], ctx.env)).code, 0);
    assert.equal((await runCliCapture([
      'relay', 'target', 'add', 'h1', '--type', 'webhook', '--url', hook.url, '--allow-local-http', '--agents', 'uni-a,uni-b',
    ], ctx.env)).code, 0);
    assert.equal((await runCliCapture(['agent', 'route', 'uni-a', '--channel', 'push-webhook', '--route', '{"target":"h1"}'], ctx.env)).code, 0);
    assert.equal((await runCliCapture(['agent', 'route', 'uni-b', '--channel', 'push-webhook', '--route', '{"target":"h1"}'], ctx.env)).code, 0);
    assert.equal((await runCliCapture(['relay', 'install-service', '--type', 'launchd', '--no-load'], ctx.env)).code, 0);
    fs.writeFileSync(relayStatePath(ctx.home), '{"version":1,"snapshots":{},"items":{}}\n', { mode: 0o600 });

    const svcMeta = JSON.parse(fs.readFileSync(relayServicePath(ctx.home), 'utf8'));
    assert.ok(svcMeta.service_path && fs.existsSync(svcMeta.service_path));

    // Inject stop failure via real stubborn lock holder
    const stubborn = await spawnStubbornLockHolder(t, ctx.home);

    // Run `bin/board uninstall --force` with fake-docker so it tests host uninstall path cleanly
    const runUninstall = (extraArgs = []) => runProcess(
      path.join(checkout, 'bin', 'board'),
      ['uninstall', ...extraArgs],
      {
        env: {
          ...ctx.env,
          BOARD_DOCKER: path.join(ROOT, 'test', 'fake-docker.js'),
          BOARD_SCAN_DIRS: ctx.work,
        },
      },
    );

    const failOut = await runUninstall(['--force']);
    assert.ok(failOut.code > 0, `expected uninstall --force to abort on stop failure:\n${failOut.all}`);

    // BOTH agents' manifests, tokens, entry files, service file, relay-service.json, relay-targets.json, relay-state.json MUST remain untouched!
    for (const id of ['uni-a', 'uni-b']) {
      assert.equal(fs.existsSync(manifestPath(ctx.home, id)), true, `manifest for ${id} must survive`);
      assert.equal(fs.existsSync(tokenPath(ctx.home, id)), true, `token for ${id} must survive`);
      assert.equal(fs.existsSync(defaultEntryPath(ctx.home, id)), true, `entry for ${id} must survive`);
    }
    assert.equal(fs.existsSync(svcMeta.service_path), true, 'service plist must survive');
    assert.equal(fs.existsSync(relayServicePath(ctx.home)), true, 'relay-service.json must survive');
    assert.equal(fs.existsSync(relayTargetsPath(ctx.home)), true, 'relay-targets.json must survive');
    assert.equal(fs.existsSync(relayStatePath(ctx.home)), true, 'relay-state.json must survive');

    // Kill stubborn holder and retry uninstall -> MUST complete with Residue: 0!
    const exited = new Promise((r) => stubborn.once('exit', r));
    stubborn.kill('SIGKILL');
    await exited;

    const okOut = await runUninstall([]);
    assert.equal(okOut.code, 0, `expected retry uninstall to succeed:\n${okOut.all}`);
    assert.match(okOut.out, /Residue: 0/);
    assert.equal(fs.existsSync(svcMeta.service_path), false);
    assert.equal(fs.existsSync(ctx.home), false);
  });

  test('P1-1: relay once and relay start NEVER send an agent token to a different board URL', async (t) => {
    const boardA = await startBoard();
    t.after(() => boardA.close());
    await boardA.project('app');
    const hook = await startWebhook(t);
    const ctx = mkEnv(t, boardA);

    // Spy Board B server: records every Authorization header it ever receives.
    const spyAuthHeaders = [];
    const boardBSrv = http.createServer((req, res) => {
      spyAuthHeaders.push(req.headers.authorization || '');
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url === '/api/v1/me') {
        res.end(JSON.stringify({ agent: { id: 'bot-b' } }));
        return;
      }
      if (req.url === '/api/v1/fetch_replies') {
        res.end(JSON.stringify({ board_instance_id: 'inst-b', route_version: 1, route_bound_by: 'admin', replies: [] }));
        return;
      }
      res.end(JSON.stringify({ ok: true }));
    });
    await new Promise((r) => boardBSrv.listen(0, '127.0.0.1', r));
    t.after(() => new Promise((r) => boardBSrv.close(r)));
    const boardBUrl = `http://127.0.0.1:${boardBSrv.address().port}`;

    // Install bot-a on Board A via CLI; join join-a onto Board A WITHOUT --url while BOARD_PUBLIC_URL points at Board B!
    // Also test join-docker with BOARD_LOCAL_URL set (Docker CLI container env) + BOARD_URL=boardA + BOARD_PUBLIC_URL=boardB!
    assert.equal((await runCliCapture(['agent', 'add', 'bot-a', '--kind', 'codex'], ctx.env)).code, 0);
    const inv = await boardA.admin('POST', '/admin/invites', { minutes: 10 });
    const joinRes = await runCliCapture(
      ['join', '--code', inv.data.code, '--id', 'join-a', '--kind', 'codex'],
      { ...ctx.env, BOARD_URL: boardA.base, BOARD_PUBLIC_URL: boardBUrl },
    );
    assert.equal(joinRes.code, 0, joinRes.error?.message || joinRes.stdout);
    const joinManifest = JSON.parse(fs.readFileSync(manifestPath(ctx.home, 'join-a'), 'utf8'));
    assert.equal(joinManifest.board_url, boardA.base);
    assert.equal(joinManifest.local_url, undefined);

    const invDocker = await boardA.admin('POST', '/admin/invites', { minutes: 10 });
    const joinDockerRes = await runCliCapture(
      ['join', '--code', invDocker.data.code, '--id', 'join-docker', '--kind', 'codex'],
      { ...ctx.env, BOARD_LOCAL_URL: 'http://app:8080', BOARD_URL: boardA.base, BOARD_PUBLIC_URL: boardBUrl },
    );
    assert.equal(joinDockerRes.code, 0, joinDockerRes.error?.message || joinDockerRes.stdout);
    const joinDockerManifest = JSON.parse(fs.readFileSync(manifestPath(ctx.home, 'join-docker'), 'utf8'));
    assert.equal(joinDockerManifest.board_url, boardA.base);

    const tokenA = fs.readFileSync(tokenPath(ctx.home, 'bot-a'), 'utf8').trim();
    const tokenJoinA = fs.readFileSync(tokenPath(ctx.home, 'join-a'), 'utf8').trim();
    const tokenJoinDocker = fs.readFileSync(tokenPath(ctx.home, 'join-docker'), 'utf8').trim();
    const tokenB = `wba_${'B'.repeat(43)}`;
    fs.writeFileSync(tokenPath(ctx.home, 'bot-b'), `${tokenB}\n`, { mode: 0o600 });
    fs.writeFileSync(
      manifestPath(ctx.home, 'bot-b'),
      `${JSON.stringify({ manifest_version: 1, agent_id: 'bot-b', board_url: boardBUrl, entries: [] }, null, 2)}\n`,
      { mode: 0o600 },
    );

    // Put bot-a, join-a, join-docker, AND bot-b in relay-targets.json!
    assert.equal((await runCliCapture([
      'relay', 'target', 'add', 'shared-hook', '--type', 'webhook', '--url', hook.url, '--allow-local-http', '--agents', 'bot-a,join-a,join-docker,bot-b',
    ], ctx.env)).code, 0);

    // 1. `relay once --url boardBUrl` MUST ONLY send tokenB to Board B, NEVER any Board A token!
    const rOnce = await runCliCapture(['relay', 'once', '--url', boardBUrl, '--json'], ctx.env);
    assert.equal(rOnce.code, 0, rOnce.error?.message || rOnce.stdout);
    assert.ok(spyAuthHeaders.length >= 1);
    assert.equal(spyAuthHeaders.some((h) => h.includes(tokenA) || h.includes(tokenJoinA) || h.includes(tokenJoinDocker)), false, 'Board B must NEVER receive Board A tokens');
    assert.equal(spyAuthHeaders.every((h) => h === `Bearer ${tokenB}`), true);

    // 2. `relay start --url boardBUrl` daemon MUST ALSO never send any Board A token to Board B!
    const beforeDaemon = spyAuthHeaders.length;
    const rStart = await runCliCapture(['relay', 'start', '--url', boardBUrl, '--interval-ms', '150'], ctx.env);
    assert.equal(rStart.code, 0, rStart.error?.message || rStart.stdout);
    t.after(() => {
      try {
        const pid = Number(fs.readFileSync(relayPidPath(ctx.home), 'utf8').trim());
        if (pid > 1) process.kill(pid, 'SIGKILL');
      } catch {}
    });
    assert.equal(JSON.parse(fs.readFileSync(relayServicePath(ctx.home))).board_url, boardBUrl);
    await new Promise((r) => setTimeout(r, 300));
    const rStop = await runCliCapture(['relay', 'stop'], ctx.env);
    assert.equal(rStop.code, 0, rStop.error?.message || rStop.stdout);
    assert.ok(spyAuthHeaders.length > beforeDaemon);
    assert.equal(spyAuthHeaders.some((h) => h.includes(tokenA) || h.includes(tokenJoinA) || h.includes(tokenJoinDocker)), false, 'Daemon must NEVER send Board A tokens to Board B');
  });

  test('P1-2 & P2-1 & P2-2 & P2-3: doctor redacts relay-targets.json, leave/ENOENT/host-remove all fail closed', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    const hook = await startWebhook(t);
    const fakeHmac = ['hook', 'hmac', 'plaintext', '999'].join('-');
    const ctx = mkEnv(t, board, { TEST_REDACT_HMAC: fakeHmac });

    assert.equal((await runCliCapture(['agent', 'add', 'sec-bot', '--kind', 'codex'], ctx.env)).code, 0);
    assert.equal((await runCliCapture([
      'relay', 'target', 'add', 'h1', '--type', 'webhook', '--url', hook.url, '--allow-local-http',
      '--secret-env', 'TEST_REDACT_HMAC', '--agents', 'sec-bot',
    ], ctx.env)).code, 0);
    assert.equal((await runCliCapture([
      'agent', 'route', 'sec-bot', '--channel', 'push-webhook', '--route', '{"target":"h1"}',
    ], ctx.env)).code, 0);

    // P1-2: `doctor secret` and `doctor secret --deep` MUST NEVER print the webhook HMAC plaintext!
    const docNormal = await runCliCapture(['doctor', 'secret'], ctx.env);
    assert.equal(docNormal.stdout.includes('relay-targets.json'), true);
    assert.equal(docNormal.stdout.includes(fakeHmac), false, 'doctor must never print relay-targets.json secret');

    const docDeep = await runCliCapture(['doctor', 'secret', '--deep'], ctx.env);
    assert.equal(docDeep.stdout.includes('relay-targets.json'), true);
    assert.equal(docDeep.stdout.includes(fakeHmac), false, 'doctor --deep must never print relay-targets.json secret');

    // P2-1: `board leave` as last bound agent MUST fail BEFORE revoking token on server when relay refuses to stop!
    const stubborn = await spawnStubbornLockHolder(t, ctx.home);
    const leaveFail = await runCliCapture(['leave', '--as', 'sec-bot'], ctx.env);
    assert.notEqual(leaveFail.code, 0);
    const agAfterLeaveFail = await board.admin('GET', '/admin/agents/sec-bot');
    assert.equal(agAfterLeaveFail.data.agent.revoked_at, null, 'leave must not revoke server token when relay stop fails');
    assert.equal(fs.existsSync(tokenPath(ctx.home, 'sec-bot')), true);

    // P2-3: `bin/board agent remove` with BOARD_USE_DOCKER=1 still runs on host when relay artifacts exist and fails closed!
    const hostRemoveFail = await runProcess(
      path.join(ROOT, 'bin', 'board'),
      ['agent', 'remove', 'sec-bot', '--force'],
      {
        env: { ...ctx.env, BOARD_USE_DOCKER: '1', BOARD_DOCKER: 'nonexistent-docker-bin' },
      },
    );
    assert.ok(hostRemoveFail.code > 0, hostRemoveFail.all);
    assert.match(hostRemoveFail.all, /Cannot stop shared relay/);
    assert.equal(fs.existsSync(tokenPath(ctx.home, 'sec-bot')), true);

    // Kill stubborn process so lock is free, then test P2-2: missing launchctl (ENOENT) on a loaded service MUST fail closed!
    const exited = new Promise((r) => stubborn.once('exit', r));
    stubborn.kill('SIGKILL');
    await exited;

    const fakePlist = path.join(ctx.serviceDir, 'io.openboard.relay.plist');
    fs.writeFileSync(fakePlist, '<plist/>\n', { mode: 0o600 });
    saveRelayService(ctx.home, {
      service_type: 'launchd',
      service_path: fakePlist,
      loaded: true,
      bound_agents: ['sec-bot'],
    });
    const enoentFail = await runCliCapture(
      ['agent', 'remove', 'sec-bot', '--force'],
      { ...ctx.env, PATH: '/nonexistent-bin-dir' },
    );
    assert.notEqual(enoentFail.code, 0);
    assert.equal(fs.existsSync(manifestPath(ctx.home, 'sec-bot')), true);
    assert.equal(fs.existsSync(fakePlist), true);

    // Mark unloaded and remove cleanly -> automatic post-remove doctor runs and MUST NOT leak secret!
    saveRelayService(ctx.home, {
      service_type: 'launchd',
      service_path: fakePlist,
      loaded: false,
      bound_agents: ['sec-bot'],
    });
    const remOk = await runCliCapture(['agent', 'remove', 'sec-bot'], ctx.env);
    assert.equal(remOk.code, 0, remOk.error?.message || remOk.stdout);
    assert.equal(remOk.stdout.includes(fakeHmac), false);
  });
});

test('relay systemd unit quotes paths containing spaces', async (t) => {
  const ctx = mkEnv(t, { base: 'http://127.0.0.1:8080' });
  const root = path.join(ctx.work, 'board root');
  const home = path.join(ctx.home, 'board home');
  const r = await runCliCapture(['relay', 'install-service', '--type', 'systemd', '--no-load'],
    { ...ctx.env, BOARD_ROOT: root, BOARD_HOME: home });
  assert.equal(r.code, 0, r.error?.message);
  const unit = fs.readFileSync(path.join(ctx.serviceDir, 'openboard-relay.service'), 'utf8');
  assert.ok(unit.includes(`Environment="BOARD_ROOT=${root}"`));
  assert.ok(unit.includes(`Environment="BOARD_HOME=${home}"`));
  assert.ok(unit.includes(`ExecStart="${process.execPath}" "${root}/src/cli.js" _relay-daemon --url "${ctx.env.BOARD_URL}"`));
});

for (const method of ['remove', 'leave']) {
  for (const legacy of [false, true]) {
    test(`preinstalled service: ${method} waits for stop before revoking and can retry${legacy ? ' (legacy manifest)' : ''}`, async (t) => {
      const board = await startBoard();
      t.after(() => board.close());
      const { env, home } = mkEnv(t, board);
      const id = 'worker';
      const run = (...args) => runProcess(process.execPath, [path.join(ROOT, 'src/cli.js'), ...args], { env });
      const push = ['--channel', 'push-webhook', '--route', '{"target":"notify"}'];
      assert.equal((await run('relay', 'install-service', '--type', 'pid', '--no-load', '--agents', id)).code, 0);
      assert.equal((await run('agent', 'add', id, '--kind', 'other', ...(method === 'remove' ? push : []))).code, 0);
      assert.equal((await run('relay', 'target', 'add', 'notify', '--type', 'webhook', '--url', 'https://hook.example', '--agents', id)).code, 0);
      if (method === 'leave') assert.equal((await run('agent', 'route', id, ...push)).code, 0);
      const file = manifestPath(home, id);
      const manifest = JSON.parse(fs.readFileSync(file));
      const service = JSON.parse(fs.readFileSync(relayServicePath(home)));
      assert.equal(service.board_url, board.base);
      if (legacy) {
        delete service.board_url;
        fs.writeFileSync(relayServicePath(home), JSON.stringify(service));
        manifest.entries = manifest.entries.filter((entry) => entry.type !== 'relay_binding');
        fs.writeFileSync(file, JSON.stringify(manifest));
      }
      const items = { one: { agent_id: id, board_instance_id: manifest.board_instance_id, status: 'delivered_pending_ack' } };
      fs.writeFileSync(relayStatePath(home), JSON.stringify({ version: 1, items }), { mode: 0o600 });
      const stop = await spawnStubbornLockHolder(t, home);
      const files = [file, tokenPath(home, id), defaultEntryPath(home, id), relayTargetsPath(home),
        relayServicePath(home), relayStatePath(home), relayLockPath(home), relayPidPath(home)];
      const original = files.map((f) => fs.readFileSync(f));
      const remove = () => method === 'leave' ? run('leave', '--as', id) : run('agent', 'remove', id, '--force');
      const refused = await remove();
      assert.notEqual(refused.code, 0);
      assert.match(refused.err, /Cannot stop shared relay/);
      assert.equal((await board.admin('GET', '/admin/agents/' + id)).data.agent.revoked_at, null);
      for (const [i, f] of files.entries()) assert.ok(fs.readFileSync(f).equals(original[i]), path.basename(f));
      if (!legacy) assert.ok(manifest.entries.some((e) => e.type === 'relay_binding' && e.status === 'done'));
      const exit = new Promise((resolve) => stop.once('exit', resolve));
      stop.kill('SIGKILL');
      await exit;
      const retry = await remove();
      assert.equal(retry.code, 0, retry.all);
      assert.ok((await board.admin('GET', '/admin/agents/' + id)).data.agent.revoked_at);
      for (const f of files) assert.equal(fs.existsSync(f), false, path.basename(f));
    });
  }
}

test('last confirmed binding leaves no empty relay state or recreated lock', async (t) => {
  const board = await startBoard();
  t.after(() => board.close());
  const { home, env } = mkEnv(t, board);
  const id = 'last-worker';
  const run = (...args) => runProcess(process.execPath, [path.join(ROOT, 'src/cli.js'), ...args], { env });
  assert.equal((await run('agent', 'add', id, '--kind', 'other', '--channel', 'push-webhook', '--route', '{"target":"notify"}')).code, 0);
  const { board_instance_id } = JSON.parse(fs.readFileSync(manifestPath(home, id)));
  fs.writeFileSync(relayStatePath(home), JSON.stringify({ version: 1, items: { one: { agent_id: id, board_instance_id } } }), { mode: 0o600 });
  assert.equal((await run('agent', 'remove', id)).code, 0);
  assert.deepEqual([relayStatePath(home), relayLockPath(home)].map((f) => fs.existsSync(f)), [false, false]);
});

for (const type of ['launchd', 'systemd']) {
  for (const method of ['leave', 'remove']) {
    for (const agents of ['worker', 'worker,helper']) {
      test(`foreign relay survives ${method} on another board: ${type}, ${agents}`, async (t) => {
        const board = await startBoard();
        t.after(() => board.close());
        const { home, env } = mkEnv(t, board);
        const run = (...args) => runProcess(process.execPath, [path.join(ROOT, 'src/cli.js'), ...args], { env });
        const first = 'https://first.example/site';
        const install = await run('relay', 'install-service', '--type', type, '--no-load',
          '--agents', agents, '--url', 'https://FIRST.example:443/site///');
        assert.equal(install.code, 0, install.all);
        const service = JSON.parse(fs.readFileSync(relayServicePath(home)));
        fs.writeFileSync(relayLogPath(home), 'worker on the first board\n', { mode: 0o600 });
        const files = [service.service_path, relayServicePath(home), relayLogPath(home)];
        const before = files.map((file) => fs.readFileSync(file));
        // The foreign service refuses to stop. A stray stop attempt must fail this test.
        if (agents === 'worker') await spawnStubbornLockHolder(t, home);
        if (method === 'leave') {
          delete env.BOARD_URL;
          delete env.BOARD_ADMIN_KEY;
          env.BOARD_PUBLIC_URL = first;
        }
        const invite = await board.admin('POST', '/admin/invites', { minutes: 5 });
        const joined = await run('join', '--url', board.base, '--id', 'worker', '--code', invite.data.code, '--kind', 'other');
        assert.equal(joined.code, 0);
        const result = method === 'leave' ? await run('leave', '--as', 'worker') : await run('agent', 'remove', 'worker');
        for (const [i, file] of files.entries()) assert.ok(fs.readFileSync(file).equals(before[i]), path.basename(file));
        assert.equal(service.board_url, first);
        assert.equal(result.code, 0, result.all);
        assert.equal(result.all.match(/relay belongs to another board/gi)?.length, 1);
        assert.match(result.out, /doctor worker: 0 hits/);
        assert.ok((await board.admin('GET', '/admin/agents/worker')).data.agent.revoked_at);
      });
    }
  }
}

test('foreign relay membership is unchanged by push setup, routing to push or returning to pull', async (t) => {
  const board = await startBoard();
  t.after(() => board.close());
  const { home, env } = mkEnv(t, board);
  const run = (...args) => runProcess(process.execPath, [path.join(ROOT, 'src/cli.js'), ...args], { env });
  await run('relay', 'install-service', '--type', 'pid', '--no-load', '--agents', 'worker', '--url', board.base + '/other');
  const service = () => fs.readFileSync(relayServicePath(home), 'utf8');
  const first = service();
  const push = ['--channel', 'push-webhook', '--route', '{"target":"notify"}'];
  assert.equal((await run('agent', 'add', 'worker', '--kind', 'other')).code, 0);
  for (const args of [
    ['agent', 'add', 'new-worker', '--kind', 'other', ...push],
    ['agent', 'route', 'worker', '--channel', 'pull'],
    ['agent', 'route', 'worker', ...push, '--json'],
  ]) {
    const result = await run(...args);
    assert.equal(result.code, 0, result.all);
    assert.equal(service(), first);
    assert.match(result.all, /relay belongs to another board/i);
    if (args.includes('--json')) assert.equal(JSON.parse(result.out).channel, 'push-webhook');
  }
  for (const id of ['worker', 'new-worker']) {
    assert.equal(JSON.parse(fs.readFileSync(manifestPath(home, id))).entries.some(e => e.type === 'relay_binding'), false);
  }
  // A real leftover outside the foreign service must still be reported.
  fs.writeFileSync(path.join(home, 'notes.txt'), 'worker');
  const removed = await run('agent', 'remove', 'worker');
  assert.equal(removed.code, 1);
  assert.match(removed.out, /notes[.]txt/);
  assert.doesNotMatch(removed.out, /HIT .*relay-service[.]json/);
  assert.equal(service(), first);
});

test('service ownership uses normalized board addresses and keeps the legacy fallback', () => {
  const board = { board_url: 'https://board.example/site' };
  assert.equal(relayServes(board, { board_url: 'https://BOARD.example:443/site///' }), true);
  assert.equal(relayServes(board, { board_url: 'https://board.example/other' }), false);
  assert.equal(relayServes(board, {}), true);
  assert.equal(relayServes({}, board), true);
});

test('uninstalling a service retains its board address with its configured names', async (t) => {
  const { home, env } = mkEnv(t, { base: 'https://first.example' });
  const run = (...args) => runProcess(process.execPath, [path.join(ROOT, 'src/cli.js'), ...args], { env });
  assert.equal((await run('relay', 'install-service', '--type', 'pid', '--no-load', '--agents', 'worker')).code, 0);
  assert.equal((await run('relay', 'uninstall-service')).code, 0);
  const service = JSON.parse(fs.readFileSync(relayServicePath(home)));
  assert.equal(service.board_url, env.BOARD_URL);
  assert.deepEqual(service.bound_agents, ['worker']);
});

for (const method of ['remove', 'leave']) {
  test(`one board under two spellings of its address is still one board: ${method}`, async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    const { home, env } = mkEnv(t, board);
    const run = (...args) => runProcess(process.execPath, [path.join(ROOT, 'src/cli.js'), ...args], { env });
    const invite = await board.admin('POST', '/admin/invites', { minutes: 5 });
    const joined = await run('join', '--url', board.base.replace('http:', 'HTTP:'), '--id', 'worker', '--code', invite.data.code, '--kind', 'other');
    assert.equal(joined.code, 0, joined.all);
    env.BOARD_URL = board.base;
    const target = await run('relay', 'target', 'add', 'notify', '--type', 'webhook', '--url', 'https://hooks.example/one', '--agents', 'worker');
    assert.equal(target.code, 0, target.all);
    const routed = await run('agent', 'route', 'worker', '--channel', 'push-webhook', '--route', '{"target":"notify"}');
    assert.equal(routed.code, 0, routed.all);
    const gone = method === 'leave' ? await run('leave', '--as', 'worker') : await run('agent', 'remove', 'worker');
    assert.equal(gone.code, 0, gone.all);
    assert.doesNotMatch(gone.all, /another board|Kept unverified/i);
    for (const file of [relayTargetsPath, relayServicePath]) assert.equal(fs.existsSync(file(home)), false, file(home));
  });
}
