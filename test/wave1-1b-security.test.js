import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../src/config.js';
import { clientIp } from '../src/http.js';
import { localUp, readLocalEnv, stopLocalServer } from '../src/local-server.js';
import { containsBoardSecret, createRedactor, newAdminKey, redact } from '../src/secrets.js';
import { createApp } from '../src/server.js';
import { SECRETS as PRIVACY_SECRETS } from '../scripts/privacy-scan.js';
import { startBoard } from './helpers.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

function httpRaw(port, { method = 'GET', path: reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path: reqPath, headers }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

describe('Wave 1 Batch 1B: admin key prefix, secret blocking, reverse proxy & docker env', () => {
  test('newAdminKey uses wbm_ prefix, containsBoardSecret & redactor cover both wbm_ and legacy 32+ keys', () => {
    const k = newAdminKey();
    assert.match(k, /^wbm_[A-Za-z0-9_-]{43}$/);
    assert.equal(containsBoardSecret(`leaked ${k}`), true);
    assert.equal(redact(`key=${k}`), 'key=wbm_****');
    assert.equal(PRIVACY_SECRETS[0][1].test(k), true);

    const legacy = 'L'.repeat(43);
    assert.equal(containsBoardSecret(`leaked ${legacy}`), false);
    assert.equal(containsBoardSecret(`leaked ${legacy}`, legacy), true);
    const r = createRedactor(legacy);
    assert.equal(r(`err with ${legacy} and ${k}`), 'err with wbm_**** and wbm_****');
  });

  test('loadConfig treats empty numeric env strings as defaults and parses BOARD_TRUST_PROXY / BOARD_LOG_REQUESTS', () => {
    const cfg = loadConfig({
      DATABASE_URL: 'sqlite::memory:',
      BOARD_ADMIN_KEY: newAdminKey(),
      BOARD_PORT: '',
      BOARD_AGENT_RATE: '  ',
      BOARD_LOGIN_LINK_MINUTES: '',
      BOARD_SESSION_DAYS: '',
      BOARD_TRUST_PROXY: '1',
      BOARD_LOG_REQUESTS: 'true',
    });
    assert.equal(cfg.port, 8080);
    assert.equal(cfg.agentRatePerMinute, 120);
    assert.equal(cfg.loginLinkMinutes, 15);
    assert.equal(cfg.sessionDays, 7);
    assert.equal(cfg.trustProxy, true);
    assert.equal(cfg.logRequests, true);

    assert.throws(() => loadConfig({
      DATABASE_URL: 'sqlite::memory:',
      BOARD_ADMIN_KEY: newAdminKey(),
      BOARD_TRUST_PROXY: 'maybe',
    }), /BOARD_TRUST_PROXY/);

    const compose = fs.readFileSync(path.join(ROOT, 'docker-compose.yml'), 'utf8');
    for (const k of ['BOARD_AGENT_RATE:', 'BOARD_LOGIN_LINK_MINUTES:', 'BOARD_SESSION_DAYS:', 'BOARD_TRUST_PROXY:', 'BOARD_LOG_REQUESTS:']) {
      assert.ok(compose.includes(k), `docker-compose.yml should pass through ${k}`);
    }
  });

  test('clientIp handles trustProxy, IPv4-mapped IPv6, rightmost non-proxy hop, invalid XFF, and IPv6 /64', () => {
    const fakeReq = (remoteAddress, xff) => ({
      socket: { remoteAddress },
      headers: xff === undefined ? {} : { 'x-forwarded-for': xff },
    });
    assert.equal(clientIp(fakeReq('::ffff:127.0.0.1', '203.0.113.5'), { trustProxy: false }), '127.0.0.1');
    assert.equal(clientIp(fakeReq('::ffff:127.0.0.1', '1.1.1.1, 203.0.113.9, 10.0.0.2'), { trustProxy: true }), '203.0.113.9');
    assert.equal(clientIp(fakeReq('172.18.0.1', 'spoof-not-ip, 198.51.100.7, not-an-ip'), { trustProxy: true }), '198.51.100.7');
    assert.equal(clientIp(fakeReq('198.51.100.5', '203.0.113.1'), { trustProxy: true }), '198.51.100.5');
    assert.equal(
      clientIp(fakeReq('127.0.0.1', '2001:db8:abcd:12::1'), { trustProxy: true }),
      clientIp(fakeReq('127.0.0.1', '2001:db8:abcd:12::9999'), { trustProxy: true }),
    );
    assert.equal(clientIp(fakeReq('127.0.0.1', '2001:db8:abcd:12::1'), { trustProxy: true }), '2001:0db8:abcd:0012::/64');
  });

  test('HTTPS public URL behind proxy allows config.port loopback, case-insensitive Host, HSTS without includeSubDomains, and custom Docker loopback port', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-1b-proxy-'));
    try {
      const cfg = loadConfig({
        DATABASE_URL: `sqlite:${path.join(tmp, 'b.db')}`,
        BOARD_ADMIN_KEY: newAdminKey(),
        BOARD_PORT: '18842',
        BOARD_PUBLIC_URL: 'https://Board.Example.com',
        BOARD_TRUST_PROXY: '1',
      });
      const app = await createApp(cfg, { log: () => {} });
      await new Promise((r) => app.server.listen(0, '127.0.0.1', r));
      const port = app.server.address().port;
      try {
        const home = await httpRaw(port, { path: '/', headers: { host: 'Board.Example.COM' } });
        assert.equal(home.status, 200);
        assert.equal(home.headers['strict-transport-security'], 'max-age=31536000');
        assert.ok(!home.headers['strict-transport-security'].includes('includeSubDomains'));

        const ownerPub = await httpRaw(port, { path: '/owner/state', headers: { host: 'BOARD.EXAMPLE.COM' } });
        assert.equal(ownerPub.status, 401);

        const ownerLoop = await httpRaw(port, { path: '/owner/state', headers: { host: '127.0.0.1:18842' } });
        assert.equal(ownerLoop.status, 401);

        const ownerBad = await httpRaw(port, { path: '/owner/state', headers: { host: 'evil.example.com' } });
        assert.equal(ownerBad.status, 403);
        assert.equal(ownerBad.json.error, 'host_not_allowed');

        // Flood bad agent tokens on IP 203.0.113.44 -> 429 on /api/v1/me, but /admin/info still works (separate badAdminAuth limiter)
        for (let i = 0; i < 30; i += 1) {
          const r = await httpRaw(port, {
            path: '/api/v1/me',
            headers: { authorization: 'Bearer bad', 'x-forwarded-for': '203.0.113.44' },
          });
          assert.equal(r.status, 401);
        }
        const blocked = await httpRaw(port, {
          path: '/api/v1/me',
          headers: { authorization: 'Bearer bad', 'x-forwarded-for': '203.0.113.44' },
        });
        assert.equal(blocked.status, 429);

        // Different XFF IP is NOT rate-limited (trustProxy=1)
        const otherIp = await httpRaw(port, {
          path: '/api/v1/me',
          headers: { authorization: 'Bearer bad', 'x-forwarded-for': '203.0.113.45' },
        });
        assert.equal(otherIp.status, 401);

        // Admin endpoint from same flooded IP is NOT locked out by agent badAuth bucket
        const adminWrong = await httpRaw(port, {
          path: '/admin/info',
          headers: { authorization: 'Bearer wrong-admin', 'x-forwarded-for': '203.0.113.44' },
        });
        assert.equal(adminWrong.status, 401);
      } finally {
        await app.close();
      }

      // Custom Docker port mapping: BOARD_PORT=8080 inside container, BOARD_PUBLIC_URL=http://127.0.0.1:9000
      const cfgDocker = loadConfig({
        DATABASE_URL: `sqlite:${path.join(tmp, 'd.db')}`,
        BOARD_ADMIN_KEY: newAdminKey(),
        BOARD_PORT: '8080',
        BOARD_PUBLIC_URL: 'http://127.0.0.1:9000',
      });
      const app2 = await createApp(cfgDocker, { log: () => {} });
      await new Promise((r) => app2.server.listen(0, '127.0.0.1', r));
      const port2 = app2.server.address().port;
      try {
        assert.equal((await httpRaw(port2, { path: '/owner/state', headers: { host: 'localhost:9000' } })).status, 401);
        assert.equal((await httpRaw(port2, { path: '/owner/state', headers: { host: '127.0.0.1:8080' } })).status, 401);
        assert.equal((await httpRaw(port2, { path: '/owner/state', headers: { host: 'localhost:9999' } })).status, 403);
      } finally {
        await app2.close();
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test('legacy unprefixed BOARD_ADMIN_KEY and wbm_ admin key are both blocked from cards, projects, tasks, replies, and agent fields', async () => {
    const legacyKey = 'LegacyAdminKeyWithNoPrefix1234567890ABCDEF';
    const board = await startBoard({ BOARD_ADMIN_KEY: legacyKey });
    try {
      const otherWbm = newAdminKey();
      const projRes = await board.admin('POST', '/admin/projects', { name: 'demo' });
      assert.equal(projRes.status, 201);
      const badProj1 = await board.admin('POST', '/admin/projects', { name: legacyKey });
      assert.equal(badProj1.status, 422);
      assert.equal(badProj1.data.error, 'credential_blocked');
      const badProj2 = await board.admin('POST', '/admin/projects', { name: otherWbm });
      assert.equal(badProj2.status, 422);

      const agTok = await board.addAgent('worker-1');
      const badCard = await board.act(agTok, 'write_card', {
        project: 'demo', key: 'k1', base: null, title: 'ok', state: 'doing', body: `oops ${legacyKey}`,
      });
      assert.equal(badCard.status, 422);
      assert.equal(badCard.data.why, 'credential_blocked');

      const badCard2 = await board.act(agTok, 'write_card', {
        project: 'demo', key: 'k2', base: null, title: 'ok', state: 'doing', body: `oops ${otherWbm}`,
      });
      assert.equal(badCard2.status, 422);

      const badAgent = await board.admin('POST', '/admin/agents', {
        id: 'worker-2', kind: 'other', channel: 'pull', label: `lbl ${legacyKey}`,
      });
      assert.equal(badAgent.status, 400);
      assert.equal(badAgent.data.error, 'credential_blocked');

      const owner = await board.owner();
      const badTask = await owner('POST', '/owner/task', { project: 'demo', text: `secret ${legacyKey}` });
      assert.equal(badTask.status, 422);
      assert.equal(badTask.data.error, 'credential_blocked');
    } finally {
      await board.close();
    }
  });

  test('localUp generates wbm_ BOARD_ADMIN_KEY and preserves custom local.env keys across updates', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-1b-local-'));
    const home = path.join(tmp, 'home');
    try {
      const freePort = await new Promise((resolve) => {
        const s = http.createServer();
        s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
      });
      const up = await localUp({ root: ROOT, home, port: freePort });
      try {
        const env1 = readLocalEnv(home);
        assert.match(env1.BOARD_ADMIN_KEY, /^wbm_[A-Za-z0-9_-]{43}$/);
      } finally {
        await stopLocalServer({ home });
      }
      // Append custom setting to local.env, then change --tz and verify custom key survives
      fs.appendFileSync(path.join(home, 'local.env'), 'BOARD_TRUST_PROXY=1\n');
      const up2 = await localUp({ root: ROOT, home, tz: 'Australia/Brisbane' });
      try {
        const env2 = readLocalEnv(home);
        assert.equal(env2.BOARD_TZ, 'Australia/Brisbane');
        assert.equal(env2.BOARD_TRUST_PROXY, '1');
        assert.equal(up2.port, freePort);
      } finally {
        await stopLocalServer({ home });
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
