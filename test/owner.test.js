import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, test } from 'node:test';
import { startBoard } from './helpers.js';

function raw(base, { method = 'GET', path, headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request(`${base}${path}`, { method, headers }, (res) => {
      let text = '';
      res.on('data', (c) => { text += c; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

describe('owner login link and page API', () => {
  let board;
  before(async () => {
    board = await startBoard();
  });
  after(() => board.close());

  const login = (token, headers = {}) => fetch(`${board.base}/owner/login`, {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ token }),
  });
  const mint = async () => {
    const r = await board.admin('POST', '/admin/login-links', {});
    assert.equal(r.status, 201);
    const url = new URL(r.data.url);
    assert.equal(url.pathname, '/login');
    assert.equal(url.search, '', 'the secret travels in the fragment, never in the query');
    return url.hash.slice('#t='.length);
  };

  test('a link works once, then reports used', async () => {
    const token = await mint();
    const first = await login(token);
    assert.equal(first.status, 200);
    assert.equal(first.headers.get('set-cookie'), null, 'no cookie: a cookie would reach every port on this host');
    const body = await first.json();
    assert.match(body.session, /^wbs_[A-Za-z0-9_-]{43}$/);
    assert.ok(body.expires_in > 0);
    const second = await login(token);
    assert.equal(second.status, 403);
    assert.deepEqual(await second.json(), { error: 'link_used' });
  });

  test('expired and invalid links are refused', async () => {
    const token = await mint();
    await board.pool.query("update owner_tokens set expires_at = now() - interval '1 second' where kind = 'login' and used_at is null");
    const expired = await login(token);
    assert.deepEqual(await expired.json(), { error: 'link_expired' });
    const invalid = await login(`wbl_${'k'.repeat(43)}`);
    assert.deepEqual(await invalid.json(), { error: 'link_invalid' });
    const junk = await login('hello');
    assert.deepEqual(await junk.json(), { error: 'link_invalid' });
  });

  test('the page API needs the session, the right host and a same-origin JSON POST', async () => {
    assert.equal((await fetch(`${board.base}/owner/state`)).status, 401);
    const owner = await board.owner();
    assert.equal((await owner('GET', '/owner/state')).status, 200);
    const token = await mint();
    const { session } = await (await login(token)).json();
    const authorization = `Bearer ${session}`;

    const wrongHost = await raw(board.base, { path: '/owner/state', headers: { authorization, host: 'attacker.example:80' } });
    assert.equal(wrongHost.status, 403, 'DNS rebinding: an unknown Host is refused');
    const wrongOrigin = await fetch(`${board.base}/owner/reply`, {
      method: 'POST', headers: { authorization, origin: 'https://attacker.example', 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(wrongOrigin.status, 403);
    const form = await fetch(`${board.base}/owner/reply`, {
      method: 'POST', headers: { authorization, 'content-type': 'application/x-www-form-urlencoded' }, body: 'question_id=1&text=x',
    });
    assert.equal(form.status, 415, 'a plain form post cannot act for the owner');
    const agentToken = await board.addAgent('agent-not-owner');
    const asAgent = await fetch(`${board.base}/owner/state`, { headers: { authorization: `Bearer ${agentToken}` } });
    assert.equal(asAgent.status, 401, 'an agent token is not an owner session');
  });

  test('logout ends the session and sessions revoke ends all of them', async () => {
    const token = await mint();
    const { session } = await (await login(token)).json();
    const authorization = `Bearer ${session}`;
    const out = await fetch(`${board.base}/owner/logout`, { method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(out.status, 200);
    assert.equal((await fetch(`${board.base}/owner/state`, { headers: { authorization } })).status, 401);

    const owner = await board.owner();
    assert.equal((await owner('GET', '/owner/state')).status, 200);
    const revoked = await board.admin('POST', '/admin/sessions/revoke', {});
    assert.ok(revoked.data.revoked >= 1);
    assert.equal((await owner('GET', '/owner/state')).status, 401);
  });

  test('the page is served with a strict content security policy', async () => {
    const page = await fetch(`${board.base}/`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-security-policy'), /default-src 'self'/);
    assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
    assert.equal((await fetch(`${board.base}/login`)).status, 200);
    assert.equal((await fetch(`${board.base}/i18n.js`)).status, 200);
  });

  test('admin endpoints need the admin key', async () => {
    const r = await fetch(`${board.base}/admin/agents`, { headers: { authorization: 'Bearer wrong' } });
    assert.equal(r.status, 401);
  });
});

describe('owner login rate limit', () => {
  let board;
  before(async () => {
    board = await startBoard();
  });
  after(() => board.close());

  test('login attempts are rate limited per address', async () => {
    let last;
    for (let i = 0; i < 12; i += 1) {
      last = await fetch(`${board.base}/owner/login`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: 'nope' }),
      });
    }
    assert.equal(last.status, 429);
    assert.ok(Number(last.headers.get('retry-after')) >= 1);
  });
});
