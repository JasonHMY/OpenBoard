import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { startBoard } from './helpers.js';

const fakeToken = (ch) => `wba_${ch.repeat(43)}`;

describe('Batch 4A-1: pull-only join, admin route binding & snapshot-bound delivery_permit', () => {
  test('POST /api/v1/join enforces pull-only without consuming invite and preserves credential_blocked priority', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    const inv = await board.admin('POST', '/admin/invites', { minutes: 10 });
    const code = inv.data.code;
    const joinReq = (body) => fetch(`${board.base}/api/v1/join`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, data: await r.json() }));

    // Secret in route must fail with credential_blocked BEFORE push_requires_admin and NOT consume invite.
    const credAttempt = await joinReq({ code, id: 'inv-bot', kind: 'codex', channel: 'push-webhook', route: { secret: fakeToken('S') } });
    assert.equal(credAttempt.status, 400);
    assert.equal(credAttempt.data.error, 'credential_blocked');

    // push-* channel on join is refused 403 push_requires_admin and does NOT consume invite.
    const pushAttempt = await joinReq({ code, id: 'inv-bot', kind: 'codex', channel: 'push-webhook', route: { target: 'demo' } });
    assert.equal(pushAttempt.status, 403);
    assert.equal(pushAttempt.data.error, 'push_requires_admin');

    // Non-null route with pull is refused 400 and does NOT consume invite.
    const badRoute = await joinReq({ code, id: 'inv-bot', kind: 'codex', channel: 'pull', route: { x: 1 } });
    assert.equal(badRoute.status, 400);

    // Same invite still succeeds cleanly for pull with omitted route (normalized to null) and route_bound_by = 'legacy'.
    const ok = await joinReq({ code, id: 'inv-bot', kind: 'codex', channel: 'pull' });
    assert.equal(ok.status, 201);
    const stored = await board.admin('GET', '/admin/agents/inv-bot');
    assert.equal(stored.data.agent.channel, 'pull');
    assert.equal(stored.data.agent.route, null);
    assert.equal(stored.data.agent.route_version, 1);
    assert.equal(stored.data.agent.route_bound_by, 'legacy');
  });

  test('PUT /admin/agents/:id/route increments route_version, sets admin trust, and blocks revoked/secret inputs', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    const tok = await board.addAgent('worker-a', { channel: 'pull' });
    assert.ok(tok);

    // Initial admin-created agent starts at route_version=1, route_bound_by='admin'.
    const init = await board.admin('GET', '/admin/agents/worker-a');
    assert.equal(init.data.agent.route_version, 1);
    assert.equal(init.data.agent.route_bound_by, 'admin');

    // Reject board secret in route.
    const sec = await board.admin('PUT', '/admin/agents/worker-a/route', {
      channel: 'push-webhook',
      route: { target: 'hook1', secret: fakeToken('K') },
    });
    assert.equal(sec.status, 400);
    assert.equal(sec.data.error, 'credential_blocked');

    // Bind push-webhook -> bumps route_version to 2.
    const bound = await board.admin('PUT', '/admin/agents/worker-a/route', {
      channel: 'push-webhook',
      route: { target: 'hook1' },
    });
    assert.equal(bound.status, 200);
    assert.equal(bound.data.agent.channel, 'push-webhook');
    assert.equal(bound.data.agent.route_version, 2);
    assert.equal(bound.data.agent.route_bound_by, 'admin');

    // Missing agent -> 404; revoked agent -> 409.
    assert.equal((await board.admin('PUT', '/admin/agents/no-such/route', { channel: 'pull', route: null })).status, 404);
    await board.admin('POST', '/admin/agents/worker-a/revoke', {});
    const rev = await board.admin('PUT', '/admin/agents/worker-a/route', { channel: 'pull', route: null });
    assert.equal(rev.status, 409);
    assert.equal(rev.data.error, 'agent_revoked');
  });

  test('fetch_replies returns snapshot route_version and delivery_permit enforces version, admin trust, permissions, and withdrawal', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    const owner = await board.owner();
    const permitReq = (token, body) => fetch(`${board.base}/api/v1/delivery_permit`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }).then(async (r) => ({ status: r.status, data: await r.json() }));

    // 1. Admin-created push-webhook agent.
    const tokPush = await board.addAgent('push-bot', {
      channel: 'push-webhook',
      route: { target: 't1' },
      permissions: { v: 1, projects: ['app'], actions: '*' },
    });
    // 2. Pull agent, another push agent (for cross-agent 404), and read-only agent.
    const tokPull = await board.addAgent('pull-bot', { channel: 'pull' });
    const tokOtherPush = await board.addAgent('other-push', {
      channel: 'push-webhook',
      route: { target: 't1' },
      permissions: { v: 1, projects: ['app'], actions: '*' },
    });
    const tokRo = await board.addAgent('ro-push', {
      channel: 'push-webhook',
      route: { target: 't1' },
      permissions: { v: 1, projects: ['app'], actions: ['read_card'] },
    });

    // Advance messages sequence above MAX_SAFE_INTEGER to verify exact bigint string passthrough!
    const BIG_ID = '9007199254740993';
    await board.pool.query("select setval('messages_id_seq', $1::bigint, false)", [BIG_ID]);
    const t1 = await owner('POST', '/owner/task', { project: 'app', agent_id: 'push-bot', text: 'Wake up' });
    assert.equal(t1.data.task_id_str, BIG_ID);

    // Fetch returns snapshot route_version = 1 + board_instance_id + exact reply_id_str.
    const fetched = await board.act(tokPush, 'fetch_replies', {});
    assert.equal(fetched.status, 200);
    assert.equal(fetched.data.route_version, 1);
    assert.equal(fetched.data.route_bound_by, 'admin');
    assert.ok(fetched.data.board_instance_id);
    assert.equal(fetched.data.replies[0].reply_id_str, BIG_ID);

    // Simulate a legacy (pre-upgrade untrusted) push-* row -> delivery_permit MUST refuse 403 route_not_admin_bound!
    await board.pool.query("update agents set route_bound_by = 'legacy' where id = 'push-bot'");
    const legDenied = await permitReq(tokPush, { reply_id: BIG_ID, expected_route_version: 1 });
    assert.equal(legDenied.status, 403);
    assert.equal(legDenied.data.error, 'route_not_admin_bound');

    // Admin rebinds route -> bumps route_version to 2 and sets route_bound_by = 'admin'.
    const rebound = await board.admin('PUT', '/admin/agents/push-bot/route', {
      channel: 'push-webhook',
      route: { target: 't2' },
    });
    assert.equal(rebound.data.agent.route_version, 2);

    // Presenting the OLD fetched snapshot route_version=1 MUST fail 409 route_changed (never silently redirect!).
    const staleVer = await permitReq(tokPush, { reply_id: BIG_ID, expected_route_version: 1 });
    assert.equal(staleVer.status, 409);
    assert.equal(staleVer.data.error, 'route_changed');
    assert.equal(staleVer.data.current_route_version, 2);

    // Presenting matching snapshot route_version=2 succeeds 200!
    const okPermit = await permitReq(tokPush, { reply_id: BIG_ID, expected_route_version: 2 });
    assert.equal(okPermit.status, 200);
    assert.equal(okPermit.data.permitted, true);
    assert.equal(okPermit.data.reply_id_str, BIG_ID);
    assert.equal(okPermit.data.route_version, 2);
    assert.deepEqual(okPermit.data.route, { target: 't2' });

    // Other push agent's token -> 404 (not_found), pull agent -> 409 (not_push_channel), read-only -> 403 (permission_denied), unknown field -> 400.
    assert.equal((await permitReq(tokOtherPush, { reply_id: BIG_ID, expected_route_version: 1 })).status, 404);
    assert.equal((await permitReq(tokPull, { reply_id: BIG_ID, expected_route_version: 1 })).status, 409);
    assert.equal((await permitReq(tokRo, { reply_id: BIG_ID, expected_route_version: 1 })).status, 403);
    assert.equal((await permitReq(tokPush, { reply_id: BIG_ID, expected_route_version: 2, extra: 1 })).status, 400);
    assert.equal((await board.admin('PUT', '/admin/agents/push-bot/route', { channel: 'pull', extra: 1 })).status, 400);

    // Owner cancels task -> delivery_permit refuses 409 message_withdrawn!
    await owner('POST', '/owner/task/withdraw', { task_id: BIG_ID });
    const cancelledPermit = await permitReq(tokPush, { reply_id: BIG_ID, expected_route_version: 2 });
    assert.equal(cancelledPermit.status, 409);
    assert.equal(cancelledPermit.data.error, 'message_withdrawn');

    // Create a second task, ack it -> delivery_permit refuses 409 already_acked!
    const t2 = await owner('POST', '/owner/task', { project: 'app', agent_id: 'push-bot', text: 'Second' });
    await board.act(tokPush, 'fetch_replies', {});
    await board.act(tokPush, 'ack_replies', { receipts: [{ reply_id: t2.data.task_id_str, status: 'delivered' }] });
    const ackedPermit = await permitReq(tokPush, { reply_id: t2.data.task_id_str, expected_route_version: 2 });
    assert.equal(ackedPermit.status, 409);
    assert.equal(ackedPermit.data.error, 'already_acked');

    // Revoke push-bot -> delivery_permit returns identical 401 bad_token!
    await board.admin('POST', '/admin/agents/push-bot/revoke', {});
    const revPermit = await permitReq(tokPush, { reply_id: t2.data.task_id_str, expected_route_version: 2 });
    assert.equal(revPermit.status, 401);
    assert.equal(revPermit.data.error, 'bad_token');
  });
});
