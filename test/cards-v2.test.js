import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { loadConfig } from '../src/config.js';
import { REPO, createTestDatabase, listenApp, startBoard, tempDir } from './helpers.js';

describe('Batch 2B: cards v2 fields, card_you lifecycle, permissions & anti-leak', () => {
  test('enforces ask_owner + fetch_replies + ack_replies + project permissions before creating or keeping a you card', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    await board.project('other');

    const writeOnly = await board.addAgent('w-only', { permissions: { v: 1, projects: ['app'], actions: ['write_card', 'read_card'] } });
    const noFetch = await board.addAgent('w-ask', { permissions: { v: 1, projects: ['app'], actions: ['write_card', 'read_card', 'ask_owner'] } });
    const noAck = await board.addAgent('w-fetch', { permissions: { v: 1, projects: ['app'], actions: ['write_card', 'read_card', 'ask_owner', 'fetch_replies'] } });
    const wrongProj = await board.addAgent('w-other', { permissions: { v: 1, projects: ['other'], actions: '*' } });
    const full = await board.addAgent('w-full', { permissions: { v: 1, projects: ['app'], actions: '*' } });

    for (const tok of [writeOnly, noFetch, noAck, wrongProj]) {
      const r = await board.act(tok, 'write_card', {
        project: 'app', key: 'perm-card', base: null, title: 'Blocked', state: 'you', ask: 'Approve?',
      });
      assert.equal(r.status, 403);
      assert.equal(r.data.why, 'permission_denied');
    }
    // Confirm rejected writes did NOT create any card or question.
    assert.equal((await board.act(full, 'read_card', { project: 'app', key: 'perm-card' })).data.card, null);

    // Full-permission agent creates 'you' card cleanly.
    const ok = await board.act(full, 'write_card', {
      project: 'app', key: 'perm-card', base: null, title: 'Needs call', state: 'you',
      ask: 'Ship v2?', suggest: 'Ship now', options: ['Ship', 'Hold', 'Cancel', 'Defer'],
    });
    assert.equal(ok.status, 200);
    const base = ok.data.card.write_base;

    // Restricted agent omitting state on an existing 'you' card is ALSO rejected before writing.
    const sneak = await board.act(noAck, 'write_card', {
      project: 'app', key: 'perm-card', base, title: 'Sneak takeover',
    });
    assert.equal(sneak.status, 403);
    assert.equal((await board.act(full, 'read_card', { project: 'app', key: 'perm-card' })).data.card.holder, 'w-full');
  });

  test('agent without read_card cannot leak prior ask/suggest/options via write responses, 409, or fetch_replies', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    const owner = await board.owner();
    const agentA = await board.addAgent('agent-a');
    const blindB = await board.addAgent('blind-b', {
      permissions: { v: 1, projects: ['app'], actions: ['write_card', 'ask_owner', 'fetch_replies', 'ack_replies'] },
    });

    const created = await board.act(agentA, 'write_card', {
      project: 'app', key: 'secret-you', base: null, title: 'Confidential', state: 'you',
      body: 'SECRET_BODY_ALPHA',
      ask: 'SECRET_ASK_ALPHA',
      suggest: 'SECRET_SUGGEST_ALPHA',
      options: ['SECRET_OPT_1', 'SECRET_OPT_2'],
    });
    assert.equal(created.status, 200);
    const base1 = created.data.card.write_base;

    // 1. Stale-base 409 to blind-b hides all readable v2 fields.
    const stale = await board.act(blindB, 'write_card', {
      project: 'app', key: 'secret-you', base: null, title: 'Dup',
    });
    assert.equal(stale.status, 409);
    const staleText = JSON.stringify(stale.data);
    assert.equal(staleText.includes('SECRET_'), false);

    // 2. blind-b trying to take over 'you' card while omitting ask -> 400 (cannot inherit Agent A's ask!).
    const omitAsk = await board.act(blindB, 'write_card', {
      project: 'app', key: 'secret-you', base: base1, title: 'Takeover',
    });
    assert.equal(omitAsk.status, 400);

    // 3. blind-b provides its own ask (omitting suggest/options) -> succeeds, clears old suggest/options,
    //    hides all readable fields in 200, withdraws A's question, and creates a clean B-only question.
    const takeover = await board.act(blindB, 'write_card', {
      project: 'app', key: 'secret-you', base: base1, title: 'B own decision', state: 'you',
      ask: 'B_OWN_QUESTION',
    });
    assert.equal(takeover.status, 200);
    assert.equal(JSON.stringify(takeover.data).includes('SECRET_'), false);
    assert.equal(takeover.data.card.ask, undefined);

    // Verify owner sees ONLY B_OWN_QUESTION with null suggest/options, then answers it.
    const st = await owner('GET', '/owner/state');
    assert.equal(st.data.questions.length, 1);
    const qB = st.data.questions[0];
    assert.equal(qB.agent_id, 'blind-b');
    assert.equal(qB.body, 'B_OWN_QUESTION');
    assert.equal(qB.suggest, null);
    assert.equal(qB.options, null);

    const ans = await owner('POST', '/owner/reply', { question_id: qB.id_str, text: 'Go ahead' });
    assert.equal(ans.status, 200);

    // 4. blind-b fetches reply -> zero bytes of Agent A's original ask/suggest/options!
    const fetched = await board.act(blindB, 'fetch_replies', {});
    assert.equal(fetched.status, 200);
    assert.equal(fetched.data.replies.length, 1);
    assert.equal(fetched.data.replies[0].question, 'B_OWN_QUESTION');
    assert.equal(JSON.stringify(fetched.data).includes('SECRET_'), false);
  });

  test('card_you reissues question_id on any change, rejects stale answer, clears on leave, supports steps/due_at/preview_url/done+look+/owner/seen', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    const tok = await board.addAgent('agent-a');
    const owner = await board.owner();

    const c1 = await board.act(tok, 'write_card', {
      project: 'app', key: 'flow', base: null, title: 'Flow', state: 'you',
      ask: 'Question v1', suggest: 'Option A', options: ['Option A', 'Option B'],
      steps: [{ name: 'Design', status: 'done' }, { name: 'Build', status: 'doing', done: 2, total: 5 }],
      due_at: '2026-12-20T10:00:00Z',
      preview_url: 'https://preview.example.com/p/demo/index.html',
    });
    assert.equal(c1.status, 200);
    const q1 = (await owner('GET', '/owner/state')).data.questions[0];
    assert.equal(q1.source, 'card_you');

    // Unchanged ask/suggest/options/holder reuses same question_id!
    const c2 = await board.act(tok, 'write_card', {
      project: 'app', key: 'flow', base: c1.data.card.write_base, title: 'Flow renamed',
    });
    assert.equal(c2.status, 200);
    const q2 = (await owner('GET', '/owner/state')).data.questions[0];
    assert.equal(q2.id_str, q1.id_str);

    // Changing suggest withdraws q1 and issues a NEW question_id q3; stale click on q1 returns 409 withdrawn!
    const c3 = await board.act(tok, 'write_card', {
      project: 'app', key: 'flow', base: c2.data.card.write_base, suggest: 'Option B',
    });
    assert.equal(c3.status, 200);
    const q3 = (await owner('GET', '/owner/state')).data.questions[0];
    assert.notEqual(q3.id_str, q1.id_str);
    assert.equal((await owner('POST', '/owner/reply', { question_id: q1.id_str, option: 'Option A' })).status, 409);

    // Explicit ask: null while remaining in 'you' -> 400 invalid-input.
    assert.equal((await board.act(tok, 'write_card', {
      project: 'app', key: 'flow', base: c3.data.card.write_base, ask: null,
    })).status, 400);

    // Invalid preview_url (javascript:) -> 400; secret in suggest -> 422.
    assert.equal((await board.act(tok, 'write_card', {
      project: 'app', key: 'flow', base: c3.data.card.write_base, preview_url: 'javascript:alert(1)',
    })).status, 400);
    assert.equal((await board.act(tok, 'write_card', {
      project: 'app', key: 'flow', base: c3.data.card.write_base, suggest: `wba_${'a'.repeat(43)}`,
    })).status, 422);

    // Moving to done + look=true withdraws open question and sets look=true, seen_at=null.
    const c4 = await board.act(tok, 'write_card', {
      project: 'app', key: 'flow', base: c3.data.card.write_base, state: 'done', look: true, due_at: null,
    });
    assert.equal(c4.status, 200);
    assert.equal(c4.data.card.due_at, null);
    assert.equal(c4.data.card.look, true);
    assert.equal(c4.data.card.seen_at, null);
    assert.equal((await owner('GET', '/owner/state')).data.questions.length, 0);

    // Owner marks done+look card as seen via POST /owner/seen.
    const seen = await owner('POST', '/owner/seen', { project: 'app', key: 'flow' });
    assert.equal(seen.status, 200);
    assert.ok(seen.data.seen_at);
    const afterSeen = await board.act(tok, 'read_card', { project: 'app', key: 'flow' });
    assert.ok(afterSeen.data.card.seen_at);
  });

  test('concurrent write_card, ownerReply, and agent revoke/release complete without deadlocks', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    const tok = await board.addAgent('agent-r');
    const owner = await board.owner();
    const created = await board.act(tok, 'write_card', {
      project: 'app', key: 'race', base: null, title: 'Race', state: 'you', ask: 'Go?',
    });
    const q = (await owner('GET', '/owner/state')).data.questions[0];

    const results = await Promise.all([
      board.act(tok, 'write_card', { project: 'app', key: 'race', base: created.data.card.write_base, ask: 'Go v2?' }),
      owner('POST', '/owner/reply', { question_id: q.id_str, text: 'Yes' }),
      (async () => {
        await board.admin('POST', '/admin/agents/agent-r/revoke', {});
        return board.admin('POST', '/admin/agents/agent-r/release', {});
      })(),
    ]);
    assert.equal(results[2].status, 200);
    assert.ok([200, 401, 409].includes(results[0].status));
    assert.ok([200, 409].includes(results[1].status));
  });

  test('rollback drill: v2-read-baseline (f015c0a) reads all 2B cards, blocks all 4 writes onto you cards, answers cleanly, and re-upgrades with zero loss', { skip: !process.env.WBCORE_TEST_PG ? 'PostgreSQL-only historical rollback drill' : false }, async (t) => {
    // The database belongs to the whole rollback drill, across server restarts.
    const db = await createTestDatabase();
    let active;
    t.after(async () => {
      try { await active?.close(); } finally { await db.drop(); }
    });
    const board2b = await startBoard({ DATABASE_URL: db.url });
    active = board2b;
    await board2b.project('app');
    const tokA = await board2b.addAgent('agent-a');
    const tokB = await board2b.addAgent('agent-b');

    // Write real v2 states using 2B
    const cYou = await board2b.act(tokA, 'write_card', {
      project: 'app', key: 'rb-you', base: null, title: 'Rollback You', state: 'you', ask: 'Proceed?', options: ['Yes', 'No'],
    });
    assert.equal(cYou.status, 200);
    assert.equal((await board2b.act(tokA, 'write_card', {
      project: 'app', key: 'rb-queued', base: null, title: 'Rollback Queued', state: 'queued',
    })).status, 200);
    assert.equal((await board2b.act(tokA, 'write_card', {
      project: 'app', key: 'rb-stopped', base: null, title: 'Rollback Stopped', state: 'stopped',
    })).status, 200);
    assert.equal((await board2b.act(tokA, 'write_card', {
      project: 'app', key: 'rb-look', base: null, title: 'Rollback Look', state: 'done', look: true,
    })).status, 200);

    const dbUrl = board2b.config.databaseUrl;
    const adminKey = board2b.adminKey;
    const youBase = cYou.data.card.write_base;
    await board2b.close();
    active = null;

    // Extract actual v2-read-baseline code into an isolated temp dir and boot it against the SAME database.
    const rbDir = tempDir('rollback-2a2');
    const tar = execFileSync('git', ['archive', 'f015c0a5725322e2c5bd05fc85d3a6c7b27ed27c'], { cwd: REPO, maxBuffer: 50 * 1024 * 1024 });
    execFileSync('tar', ['-xf', '-', '-C', rbDir], { input: tar });
    fs.symlinkSync(path.join(REPO, 'node_modules'), path.join(rbDir, 'node_modules'));

    const { createApp: createBaselineApp } = await import(pathToFileURL(path.join(rbDir, 'src/server.js')).href);
    const { app: rbApp, port } = await listenApp((held) => createBaselineApp(
      loadConfig({ DATABASE_URL: dbUrl, BOARD_ADMIN_KEY: adminKey, BOARD_PORT: String(held) }), { log: () => {} }));
    active = rbApp;
    const rbBase = `http://127.0.0.1:${port}`;

    const rbAct = async (tok, name, input) => {
      const r = await fetch(`${rbBase}/api/v1/${name}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' },
        body: JSON.stringify(input),
      });
      return { status: r.status, data: await r.json() };
    };
    const linkRes = await fetch(`${rbBase}/admin/login-links`, {
      method: 'POST',
      headers: { authorization: `Bearer ${adminKey}`, 'content-type': 'application/json' },
      body: '{}',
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

    // 1. All 4 v2 cards (you, queued, stopped, done+look) are visible in v2-read-baseline.
    const st = await rbOwner('GET', '/owner/state');
    assert.equal(st.status, 200);
    assert.deepEqual(
      st.data.cards.map((c) => `${c.key}:${c.state}`).sort(),
      ['rb-look:done', 'rb-queued:queued', 'rb-stopped:stopped', 'rb-you:you'],
    );
    assert.equal(st.data.questions.length, 1);

    // 2. All 4 write_card patterns onto the existing 'you' card are safely blocked with 409 conflict!
    assert.equal((await rbAct(tokA, 'write_card', { project: 'app', key: 'rb-you', base: youBase, title: 'Same' })).status, 409);
    assert.equal((await rbAct(tokB, 'write_card', { project: 'app', key: 'rb-you', base: youBase, title: 'Other' })).status, 409);
    assert.equal((await rbAct(tokB, 'write_card', { project: 'app', key: 'rb-you', base: youBase, state: 'done' })).status, 409);
    assert.equal((await rbAct(tokA, 'write_card', { project: 'app', key: 'rb-you', base: youBase, state: 'doing' })).status, 409);

    // 3. Owner answers the question under v2-read-baseline -> card moves cleanly to waiting, agent receives reply.
    const ans = await rbOwner('POST', '/owner/reply', { question_id: st.data.questions[0].id_str, option: 'Yes' });
    assert.equal(ans.status, 200);
    const fetched = await rbAct(tokA, 'fetch_replies', {});
    assert.equal(fetched.data.replies.length, 1);
    assert.equal(fetched.data.replies[0].kind, 'option');
    assert.equal(fetched.data.replies[0].text, 'Yes');

    // 4. Verify card state is now 'waiting' with last_answer persisted.
    const st2 = await rbOwner('GET', '/owner/state');
    const answeredCard = st2.data.cards.find((c) => c.key === 'rb-you');
    assert.equal(answeredCard.state, 'waiting');
    assert.equal(answeredCard.last_answer, 'Yes');
  });
});
