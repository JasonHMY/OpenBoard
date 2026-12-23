import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../src/config.js';
import { REPO, reservePort, startBoard, tempDir } from './helpers.js';

describe('Batch 2C: POST /owner/task dispatch, recipient checks & rollback drill', () => {
  test('validates permissions, unique recipient selection, credentials, card reference, and agent revocation', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    await board.project('other');
    const owner = await board.owner();

    // 0 eligible agents -> 400 no_eligible_agent
    const zero = await owner('POST', '/owner/task', { project: 'app', text: 'Nobody here' });
    assert.equal(zero.status, 400);
    assert.equal(zero.data.error, 'no_eligible_agent');

    // Add a read-only agent (lacks fetch_replies/ack_replies) -> still 0 eligible; explicit dispatch -> 403
    await board.addAgent('ro-bot', { permissions: { v: 1, projects: ['app'], actions: ['read_card'] } });
    assert.equal((await owner('POST', '/owner/task', { project: 'app', text: 'Check' })).status, 400);
    assert.equal((await owner('POST', '/owner/task', { project: 'app', text: 'Check', agent_id: 'ro-bot' })).status, 403);

    // Add a single eligible agent -> implicit dispatch picks it automatically!
    const tokA = await board.addAgent('bot-a', { permissions: { v: 1, projects: ['app'], actions: '*' } });
    const auto1 = await owner('POST', '/owner/task', { project: 'app', text: 'Auto assigned task' });
    assert.equal(auto1.status, 200);
    assert.equal(auto1.data.agent_id, 'bot-a');
    assert.ok(auto1.data.task_id_str);

    // Add a second eligible agent -> implicit dispatch returns 409 ambiguous_agent; explicit succeeds!
    const tokB = await board.addAgent('bot-b', { permissions: { v: 1, projects: ['app'], actions: '*' } });
    const ambig = await owner('POST', '/owner/task', { project: 'app', text: 'Who gets this?' });
    assert.equal(ambig.status, 409);
    assert.equal(ambig.data.error, 'ambiguous_agent');
    assert.deepEqual(ambig.data.eligible_agents, ['bot-a', 'bot-b']);

    // Credential blocked -> 422; NUL byte / bad agent_id / bad card key -> 400; unknown card key -> 404
    const cred = await owner('POST', '/owner/task', { project: 'app', agent_id: 'bot-b', text: `key wba_${'z'.repeat(43)}` });
    assert.equal(cred.status, 422);
    assert.equal((await owner('POST', '/owner/task', { project: 'app', agent_id: 'bot-b', text: 'bad\u0000byte' })).status, 400);
    assert.equal((await owner('POST', '/owner/task', { project: 'app', agent_id: 123, text: 'bad agent' })).status, 400);
    assert.equal((await owner('POST', '/owner/task', { project: 'app', agent_id: '   ', text: 'blank agent' })).status, 400);
    assert.equal((await owner('POST', '/owner/task', { project: 'app', agent_id: 'bot-b', key: '../bad', text: 'bad key' })).status, 400);
    const badCard = await owner('POST', '/owner/task', { project: 'app', agent_id: 'bot-b', key: 'missing-card', text: 'Do it' });
    assert.equal(badCard.status, 404);

    // Create a card and dispatch a task tied to that card to bot-b
    await board.act(tokB, 'write_card', { project: 'app', key: 'c1', base: null, title: 'C1' });
    const tied = await owner('POST', '/owner/task', { project: 'app', agent_id: 'bot-b', key: 'c1', text: 'Follow up on C1' });
    assert.equal(tied.status, 200);
    const fetchedB = await board.act(tokB, 'fetch_replies', {});
    assert.equal(fetchedB.data.replies.length, 1);
    assert.equal(fetchedB.data.replies[0].message_type, 'task');
    assert.equal(fetchedB.data.replies[0].key, 'c1');
    assert.equal(fetchedB.data.replies[0].question_id, null);

    // Revoking bot-a rejects explicit dispatch to bot-a AND leaves bot-b as the unique implicit target.
    await board.admin('POST', '/admin/agents/bot-a/revoke', {});
    const toRevoked = await owner('POST', '/owner/task', { project: 'app', agent_id: 'bot-a', text: 'Late' });
    assert.equal(toRevoked.status, 409);
    const autoAfterRevoke = await owner('POST', '/owner/task', { project: 'app', agent_id: '', key: '', text: 'Now unique B' });
    assert.equal(autoAfterRevoke.status, 200);
    assert.equal(autoAfterRevoke.data.agent_id, 'bot-b');
    assert.ok(tokA);
  });

  test('rollback drill: 205 open tasks dispatched by 2C stay paginated, cancellable, retryable on v2-read-baseline, and survive re-upgrade', { skip: !process.env.WBCORE_TEST_PG ? 'PostgreSQL-only historical rollback drill' : false }, async (t) => {
    const board2c = await startBoard();
    let board2cClosed = false;
    t.after(async () => { if (!board2cClosed) await board2c.close(); });
    await board2c.project('app');
    const tokA = await board2c.addAgent('bot-a');
    await board2c.addAgent('bot-b');
    const owner = await board2c.owner();

    const dispatched = [];
    for (let i = 1; i <= 205; i++) {
      const r = await owner('POST', '/owner/task', { project: 'app', agent_id: 'bot-a', text: `Task ${i}` });
      assert.equal(r.status, 200);
      dispatched.push(r.data.task_id_str);
    }
    // Claim first task and leave it unacked before rollback.
    const f = await board2c.act(tokA, 'fetch_replies', { limit: 1 });
    assert.equal(f.data.replies[0].reply_id_str, dispatched[0]);

    const dbUrl = board2c.config.databaseUrl;
    const adminKey = board2c.adminKey;
    board2cClosed = true;
    await board2c.close();

    const rbDir = tempDir('rollback-2c-2a2');
    const tar = execFileSync('git', ['archive', 'f015c0a5725322e2c5bd05fc85d3a6c7b27ed27c'], { cwd: REPO, maxBuffer: 50 * 1024 * 1024 });
    execFileSync('tar', ['-xf', '-', '-C', rbDir], { input: tar });
    fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(rbDir, 'node_modules'));

    const { createApp: createBaselineApp } = await import(pathToFileURL(path.join(rbDir, 'src/server.js')).href);
    const holder = await reservePort();
    const { port } = holder.address();
    const rbApp = await createBaselineApp(loadConfig({ DATABASE_URL: dbUrl, BOARD_ADMIN_KEY: adminKey, BOARD_PORT: String(port) }), { log: () => {} });
    await new Promise((r) => rbApp.server.listen(holder, r));
    let rbClosed = false;
    t.after(async () => { if (!rbClosed) await rbApp.close(); });
    const rbBase = `http://127.0.0.1:${port}`;
    const linkRes = await fetch(`${rbBase}/admin/login-links`, {
      method: 'POST', headers: { authorization: `Bearer ${adminKey}`, 'content-type': 'application/json' }, body: '{}',
    });
    const loginTok = new URL((await linkRes.json()).url).hash.slice('#t='.length);
    const { session } = await (await fetch(`${rbBase}/owner/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token: loginTok }),
    })).json();
    const rbOwner = async (method, p, body) => {
      const r = await fetch(`${rbBase}${p}`, {
        method,
        headers: { authorization: `Bearer ${session}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: r.status, data: await r.json() };
    };

    // v2-read-baseline exposes ALL 205 open tasks across pagination (200 + 5), refuses new POST /owner/task (404),
    // and allows owner cancel and force_claimed retry cleanly!
    const p1 = await rbOwner('GET', '/owner/state?tasks_limit=200');
    assert.equal(p1.data.open_tasks.length, 200);
    assert.equal(p1.data.open_tasks_total, 205);
    assert.equal(p1.data.has_more_open_tasks, true);
    assert.ok(p1.data.open_tasks_next_after);
    const p2 = await rbOwner('GET', `/owner/state?tasks_limit=200&tasks_after=${encodeURIComponent(p1.data.open_tasks_next_after)}`);
    assert.equal(p2.data.open_tasks.length, 5);
    assert.equal(p2.data.has_more_open_tasks, false);
    assert.equal(p2.data.open_tasks[4].id_str, dispatched[204]);

    assert.equal((await rbOwner('POST', '/owner/task', { project: 'app', agent_id: 'bot-a', text: 'Disabled' })).status, 404);
    const retry = await rbOwner('POST', '/owner/task/retry', { task_id: dispatched[0], agent_id: 'bot-b', force_claimed: true });
    assert.equal(retry.status, 200);
    assert.equal(retry.data.warning, 'prior_recipient_may_have_executed');
    const cancel = await rbOwner('POST', '/owner/task/withdraw', { task_id: dispatched[204] });
    assert.equal(cancel.status, 200);

    // Re-upgrade back to Batch 2C against the same DB -> zero data loss, 204 open tasks remain, new dispatch works.
    rbClosed = true;
    await rbApp.close();
    const { createApp: create2cApp } = await import('../src/server.js');
    const holder2 = await reservePort();
    const { port: port2 } = holder2.address();
    const upApp = await create2cApp(loadConfig({ DATABASE_URL: dbUrl, BOARD_ADMIN_KEY: adminKey, BOARD_PORT: String(port2) }), { log: () => {} });
    await new Promise((r) => upApp.server.listen(holder2, r));
    t.after(async () => { await upApp.close(); });
    const upBase = `http://127.0.0.1:${port2}`;
    const upOwner = async (method, p, body) => {
      const r = await fetch(`${upBase}${p}`, {
        method,
        headers: { authorization: `Bearer ${session}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: r.status, data: await r.json() };
    };
    const stUp1 = await upOwner('GET', '/owner/state?tasks_limit=200');
    assert.equal(stUp1.data.open_tasks_total, 204);
    const stUp2 = await upOwner('GET', `/owner/state?tasks_limit=200&tasks_after=${encodeURIComponent(stUp1.data.open_tasks_next_after)}`);
    assert.equal(stUp2.data.open_tasks.length, 4);
    assert.ok(stUp2.data.open_tasks.some((x) => x.id_str === retry.data.task_id_str && x.agent_id === 'bot-b'));
    const postUp = await upOwner('POST', '/owner/task', { project: 'app', agent_id: 'bot-b', text: 'After re-upgrade' });
    assert.equal(postUp.status, 200);
  });
});
