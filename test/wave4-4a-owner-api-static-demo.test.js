import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { createDemoStore } from '../public/demo-data.js';
import { createRichBodyRenderer } from '../public/wb-body.js';
import { REPO, startBoard, tempDir } from './helpers.js';

describe('Wave 4 Batch 4A: owner management APIs, redirects, demo parity & static demo bundle', () => {
  test('POST /owner/card/close closes cards with look=false, withdraws card_you, enforces version & pending_undo, and stays idempotent', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('alpha');
    const tok = await board.addAgent('agent-a');
    const owner = await board.owner();

    // Create a you card with ask/suggest/options/due_at.
    const futureIso = new Date(Date.now() + 3600_000).toISOString();
    const created = await board.act(tok, 'write_card', {
      project: 'alpha',
      key: 'c1',
      base: null,
      title: 'Need decision',
      state: 'you',
      ask: 'Ship today?',
      suggest: 'Yes',
      options: ['Yes', 'No'],
      due_at: futureIso,
    });
    assert.equal(created.status, 200);
    const v1 = created.data.card.version;

    // Validation errors and 404.
    assert.equal((await owner('POST', '/owner/card/close', { project: '', key: 'c1' })).status, 400);
    assert.equal((await owner('POST', '/owner/card/close', { project: 'alpha', key: 'c1\u0000' })).status, 400);
    assert.equal((await owner('POST', '/owner/card/close', { project: 'alpha', key: 'c1', version: 0 })).status, 400);
    assert.equal((await owner('POST', '/owner/card/close', { project: 'alpha', key: 'missing' })).status, 404);

    // Stale version rejected.
    const stale = await owner('POST', '/owner/card/close', { project: 'alpha', key: 'c1', version: v1 + 1 });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.error, 'stale_version');

    // Close succeeds: state='done', look=false (never null), clears you fields + due_at, withdraws card_you.
    const closed = await owner('POST', '/owner/card/close', { project: 'alpha', key: 'c1', version: v1 });
    assert.equal(closed.status, 200);
    assert.equal(closed.data.ok, true);
    assert.equal(closed.data.card.state, 'done');
    assert.equal(closed.data.card.look, false);
    assert.equal(closed.data.card.ask, null);
    assert.equal(closed.data.card.suggest, null);
    assert.equal(closed.data.card.options, null);
    assert.equal(closed.data.card.due_at, null);
    assert.equal(closed.data.card.version, v1 + 1);
    assert.equal(closed.data.card.updated_by, 'owner');

    const stAfterClose = await owner('GET', '/owner/state');
    assert.equal(stAfterClose.data.questions.length, 0);

    // Idempotent repeat does not bump version.
    const closedAgain = await owner('POST', '/owner/card/close', { project: 'alpha', key: 'c1', version: v1 + 1 });
    assert.equal(closedAgain.status, 200);
    assert.equal(closedAgain.data.ok, true);
    assert.equal(closedAgain.data.unchanged, true);
    assert.equal(closedAgain.data.card.version, v1 + 1);
    assert.equal(closedAgain.data.card.look, false);

    // Audit recorded card.close.
    const auditRes = await owner('GET', '/owner/audit?limit=10');
    const closeAudit = auditRes.data.entries.find((e) => e.action === 'card.close' && e.target === 'c1');
    assert.ok(closeAudit);
    assert.equal(closeAudit.actor, 'owner');
    assert.equal(closeAudit.detail.prev_state, 'you');
    assert.equal(closeAudit.detail.version, v1 + 1);

    // Closing a done card with look=true clears look to false and bumps version.
    const lookCard = await board.act(tok, 'write_card', {
      project: 'alpha',
      key: 'c-look',
      base: null,
      title: 'Review me',
      state: 'done',
      look: true,
    });
    assert.equal(lookCard.status, 200);
    const closeLook = await owner('POST', '/owner/card/close', { project: 'alpha', key: 'c-look' });
    assert.equal(closeLook.status, 200);
    assert.equal(closeLook.data.card.look, false);
    assert.equal(closeLook.data.card.version, lookCard.data.card.version + 1);

    // Active 5s Undo hold blocks close fail-closed with 409 pending_undo.
    const cUndo = await board.act(tok, 'write_card', {
      project: 'alpha',
      key: 'c-undo',
      base: null,
      title: 'Pending undo card',
      state: 'you',
      ask: 'Proceed?',
      options: ['Go', 'Wait'],
    });
    assert.equal(cUndo.status, 200);
    const stQ = await owner('GET', '/owner/state');
    const q = stQ.data.questions.find((x) => x.key === 'c-undo');
    assert.ok(q);
    const rep = await owner('POST', '/owner/reply', { question_id: q.id_str, option: 'Go', undo_window_ms: 5000 });
    assert.equal(rep.status, 200);
    const blocked = await owner('POST', '/owner/card/close', { project: 'alpha', key: 'c-undo' });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.data.error, 'pending_undo');
  });

  test('POST /owner/card/snooze sets/clears due_at, parks you cards, blocks done cards & pending_undo', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('beta');
    const tok = await board.addAgent('agent-b');
    const owner = await board.owner();

    const created = await board.act(tok, 'write_card', {
      project: 'beta',
      key: 's1',
      base: null,
      title: 'Snoozable card',
      state: 'you',
      ask: 'Approve deploy?',
      suggest: 'Later',
      options: ['Now', 'Later'],
    });
    assert.equal(created.status, 200);

    // Invalid due_at values rejected with 400 invalid_input.
    const pastIso = new Date(Date.now() - 60_000).toISOString();
    assert.equal((await owner('POST', '/owner/card/snooze', { project: 'beta', key: 's1' })).status, 400);
    assert.equal((await owner('POST', '/owner/card/snooze', { project: 'beta', key: 's1', due_at: pastIso })).status, 400);
    assert.equal((await owner('POST', '/owner/card/snooze', { project: 'beta', key: 's1', due_at: 'tomorrow' })).status, 400);
    assert.equal((await owner('POST', '/owner/card/snooze', { project: 'beta', key: 's1', due_at: '2099-02-30T10:00:00Z' })).status, 400);
    assert.equal((await owner('POST', '/owner/card/snooze', { project: 'beta', key: 's1', due_at: null, park: 'yes' })).status, 400);

    // Set future due_at without park keeps state='you'.
    const future1 = new Date(Date.now() + 7200_000).toISOString();
    const sn1 = await owner('POST', '/owner/card/snooze', {
      project: 'beta',
      key: 's1',
      due_at: future1,
      version: created.data.card.version,
    });
    assert.equal(sn1.status, 200);
    assert.equal(sn1.data.card.state, 'you');
    assert.equal(new Date(sn1.data.card.due_at).toISOString(), future1);
    assert.equal(sn1.data.card.version, created.data.card.version + 1);

    // Stale version returns 409 stale_version.
    const stale = await owner('POST', '/owner/card/snooze', {
      project: 'beta',
      key: 's1',
      due_at: null,
      version: created.data.card.version,
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.error, 'stale_version');

    // Clear due_at with null.
    const clr = await owner('POST', '/owner/card/snooze', {
      project: 'beta',
      key: 's1',
      due_at: null,
      version: sn1.data.card.version,
    });
    assert.equal(clr.status, 200);
    assert.equal(clr.data.card.due_at, null);
    assert.equal(clr.data.card.state, 'you');

    // park: true moves state -> waiting, clears ask/suggest/options, and withdraws card_you question.
    const future2 = new Date(Date.now() + 14400_000).toISOString();
    const parked = await owner('POST', '/owner/card/snooze', {
      project: 'beta',
      key: 's1',
      due_at: future2,
      park: true,
    });
    assert.equal(parked.status, 200);
    assert.equal(parked.data.card.state, 'waiting');
    assert.equal(parked.data.card.ask, null);
    assert.equal(parked.data.card.suggest, null);
    assert.equal(parked.data.card.options, null);
    assert.equal(new Date(parked.data.card.due_at).toISOString(), future2);
    const stParked = await owner('GET', '/owner/state');
    assert.equal(stParked.data.questions.filter((q) => q.key === 's1').length, 0);

    // Done card rejects non-null due_at with 409 card_done, allows clearing due_at: null.
    const doneCard = await board.act(tok, 'write_card', {
      project: 'beta',
      key: 's-done',
      base: null,
      title: 'Already done',
      state: 'done',
    });
    assert.equal(doneCard.status, 200);
    const snoozeDone = await owner('POST', '/owner/card/snooze', {
      project: 'beta',
      key: 's-done',
      due_at: future2,
    });
    assert.equal(snoozeDone.status, 409);
    assert.equal(snoozeDone.data.error, 'card_done');
    const clearDone = await owner('POST', '/owner/card/snooze', {
      project: 'beta',
      key: 's-done',
      due_at: null,
    });
    assert.equal(clearDone.status, 200);
    assert.equal(clearDone.data.card.state, 'done');

    // 5s Undo window blocks snooze with 409 pending_undo.
    await board.act(tok, 'write_card', {
      project: 'beta',
      key: 's-undo',
      base: null,
      title: 'Undo snooze',
      state: 'you',
      ask: 'Confirm?',
      options: ['Ok'],
    });
    const stQ = await owner('GET', '/owner/state');
    const q = stQ.data.questions.find((x) => x.key === 's-undo');
    assert.ok(q);
    await owner('POST', '/owner/reply', { question_id: q.id_str, option: 'Ok', undo_window_ms: 5000 });
    const blocked = await owner('POST', '/owner/card/snooze', {
      project: 'beta',
      key: 's-undo',
      due_at: future2,
    });
    assert.equal(blocked.status, 409);
    assert.equal(blocked.data.error, 'pending_undo');
  });

  test('POST /owner/agents/revoke atomically revokes and releases cards/questions, is idempotent, and validates input', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('gamma');
    const tok = await board.addAgent('agent-r');
    const owner = await board.owner();

    // Validation & 404.
    assert.equal((await owner('POST', '/owner/agents/revoke', { id: '' })).status, 400);
    assert.equal((await owner('POST', '/owner/agents/revoke', { id: '   ' })).status, 400);
    assert.equal((await owner('POST', '/owner/agents/revoke', { id: 'bad\u0000id' })).status, 400);
    const missing = await owner('POST', '/owner/agents/revoke', { id: 'nonexistent-agent' });
    assert.equal(missing.status, 404);
    assert.equal(missing.data.error, 'not_found');

    // Seed a you card, an ask_owner question, and a queued task for agent-r.
    await board.act(tok, 'write_card', {
      project: 'gamma',
      key: 'g1',
      base: null,
      title: 'Held card',
      state: 'you',
      ask: 'Approve?',
    });
    await board.act(tok, 'ask_owner', { project: 'gamma', question: 'Open standalone question?' });
    await owner('POST', '/owner/task', { project: 'gamma', agent_id: 'agent-r', text: 'Queued task' });

    const rev1 = await owner('POST', '/owner/agents/revoke', { id: 'agent-r' });
    assert.equal(rev1.status, 200);
    assert.equal(rev1.data.ok, true);
    assert.equal(rev1.data.agent.id, 'agent-r');
    assert.ok(rev1.data.agent.revoked_at);
    assert.equal(rev1.data.already, false);
    assert.equal(rev1.data.cards_handed_back, 1);
    assert.equal(rev1.data.withdrawn_questions, 2);
    assert.equal(rev1.data.tasks_returned, 1);

    // Agent token is immediately rejected with 401.
    const postRevoke = await board.act(tok, 'list_projects', {});
    assert.equal(postRevoke.status, 401);

    // Card was handed back to owner in waiting state; open questions cleared.
    const st = await owner('GET', '/owner/state');
    const card = st.data.cards.find((c) => c.project === 'gamma' && c.key === 'g1');
    assert.equal(card.holder, null);
    assert.equal(card.state, 'waiting');
    assert.equal(st.data.questions.length, 0);

    // Idempotent second call.
    const rev2 = await owner('POST', '/owner/agents/revoke', { id: 'agent-r' });
    assert.equal(rev2.status, 200);
    assert.equal(rev2.data.ok, true);
    assert.equal(rev2.data.already, true);
    assert.equal(rev2.data.cards_handed_back, 0);
    assert.equal(rev2.data.withdrawn_questions, 0);
  });

  test('POST /owner/invites creates usable invites, blocks secrets, audits safely, and preserves POST /admin/invites', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('delta');
    await board.project('other');
    const owner = await board.owner();

    // Invalid minutes & permissions.
    assert.equal((await owner('POST', '/owner/invites', { minutes: 0 })).status, 400);
    assert.equal((await owner('POST', '/owner/invites', { minutes: 10081 })).status, 400);
    assert.equal((await owner('POST', '/owner/invites', { minutes: 1.5 })).status, 400);
    assert.equal((await owner('POST', '/owner/invites', { permissions: { v: 2, projects: '*', actions: '*' } })).status, 400);

    // Secret blocking in permissions (both token shape and adminKey).
    const fakeTok = `wba_${'A'.repeat(43)}`;
    const sec1 = await owner('POST', '/owner/invites', {
      permissions: { v: 1, projects: [fakeTok], actions: '*' },
    });
    assert.equal(sec1.status, 422);
    assert.equal(sec1.data.error, 'credential_blocked');

    const sec2 = await owner('POST', '/owner/invites', {
      permissions: { v: 1, projects: [board.adminKey], actions: '*' },
    });
    assert.equal(sec2.status, 422);
    assert.equal(sec2.data.error, 'credential_blocked');

    // Create scoped owner invite and join with it via POST /api/v1/join.
    const inv = await owner('POST', '/owner/invites', {
      minutes: 30,
      permissions: { v: 1, projects: ['delta'], actions: ['list_projects', 'read_card'] },
    });
    assert.equal(inv.status, 201);
    assert.equal(inv.data.ok, true);
    assert.match(inv.data.code, /^wbi_[A-Za-z0-9_-]{43}$/);
    assert.equal(inv.data.minutes, 30);
    assert.ok(Date.parse(inv.data.expires_at) > Date.now());
    assert.deepEqual(inv.data.permissions, { v: 1, projects: ['delta'], actions: ['list_projects', 'read_card'] });

    // Audit recorded invite.create by owner and NEVER contains plaintext code.
    const auditRes = await owner('GET', '/owner/audit?limit=20');
    const invAudit = auditRes.data.entries.find((e) => e.action === 'invite.create' && e.actor === 'owner');
    assert.ok(invAudit);
    assert.equal(JSON.stringify(auditRes.data.entries).includes(inv.data.code), false);

    // Invite code actually works for POST /api/v1/join and enforces scoped permissions.
    const joinRes = await fetch(`${board.base}/api/v1/join`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: inv.data.code, id: 'joined-cursor', kind: 'cursor', label: 'Joined Cursor' }),
    });
    assert.equal(joinRes.status, 201);
    const joined = await joinRes.json();
    assert.equal(joined.agent.id, 'joined-cursor');
    assert.ok(joined.token);

    const allowedList = await board.act(joined.token, 'list_projects', {});
    assert.equal(allowedList.status, 200);
    assert.deepEqual(allowedList.data.projects.map((p) => p.name), ['delta']);
    const deniedWrite = await board.act(joined.token, 'write_card', { project: 'delta', key: 'x', base: null, title: 'x' });
    assert.equal(deniedWrite.status, 403);

    // Regression check: POST /admin/invites still returns { code, minutes } with status 201.
    const adminInv = await board.admin('POST', '/admin/invites', { minutes: 15 });
    assert.equal(adminInv.status, 201);
    assert.deepEqual(Object.keys(adminInv.data).sort(), ['code', 'minutes']);
    assert.equal(adminInv.data.minutes, 15);
    assert.match(adminInv.data.code, /^wbi_[A-Za-z0-9_-]{43}$/);

    // All 4 new owner endpoints require an authenticated owner session (401 without bearer token).
    for (const [ep, payload] of [
      ['/owner/card/close', { project: 'delta', key: 'x' }],
      ['/owner/card/snooze', { project: 'delta', key: 'x', due_at: null }],
      ['/owner/agents/revoke', { id: 'joined-cursor' }],
      ['/owner/invites', {}],
    ]) {
      const unauth = await fetch(`${board.base}${ep}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      assert.equal(unauth.status, 401, `${ep} must reject unauthenticated requests`);
    }
  });

  test('GET /demo/ and GET /login/ return 302 redirects preserving query string and security headers', async (t) => {
    const board = await startBoard({ BOARD_PUBLIC_URL: 'https://board.example.com' });
    t.after(() => board.close());

    for (const [fromPath, expectedLoc] of [
      ['/demo/', '/demo'],
      ['/demo/?view=activity&lang=en', '/demo?view=activity&lang=en'],
      ['/login/', '/login'],
      ['/login/?next=board', '/login?next=board'],
    ]) {
      const res = await fetch(`${board.base}${fromPath}`, { redirect: 'manual' });
      assert.equal(res.status, 302, `${fromPath} must return 302`);
      assert.equal(res.headers.get('location'), expectedLoc);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(res.headers.get('x-frame-options'), 'DENY');
      assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
      assert.equal(res.headers.get('strict-transport-security'), 'max-age=31536000');
    }
  });

  test('scripts/build-static-demo.mjs builds clean relative bundle with strict static CSP and zero legacy/nonce residue', () => {
    const outDir = tempDir('static-demo-out');
    const stdout = execFileSync(
      process.execPath,
      [path.join(REPO, 'scripts/build-static-demo.mjs'), '--out', outDir],
      { encoding: 'utf8' },
    );
    assert.match(stdout, /^static-demo: built \d+ files/);

    for (const rel of [
      'index.html',
      'app.js',
      'demo-data.js',
      'i18n.js',
      'wb-body.js',
      'style.css',
      'wb-tokens.css',
      'demo-preview.html',
      'demo-preview.css',
      'icon.svg',
      'icon-180.png',
      'icon-192.png',
      'icon-512.png',
      'manifest.webmanifest',
      'design-system/tokens.css',
      'design-system/components.css',
      'design-system/ds.js',
    ]) {
      assert.equal(fs.existsSync(path.join(outDir, rel)), true, `missing ${rel}`);
    }

    const indexHtml = fs.readFileSync(path.join(outDir, 'index.html'), 'utf8');
    assert.equal(indexHtml.includes('__CSP_NONCE__'), false, 'must strip __CSP_NONCE__');
    assert.equal(/\b(?:href|src)="\/(?!\/)/.test(indexHtml), false, 'index.html must have zero root-relative paths');
    assert.equal(/frame-ancestors/i.test(indexHtml), false, 'meta CSP must not include frame-ancestors');
    assert.equal(/unsafe-inline/i.test(indexHtml), false, 'meta CSP must not include unsafe-inline');
    assert.equal(indexHtml.includes('<meta name="openboard-static-demo" content="1">'), true);
    assert.match(indexHtml, /<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'self'; frame-src 'self'">/);
    assert.equal(indexHtml.includes('src="./icon.svg"'), true);
    assert.equal(indexHtml.includes('src="./app.js"'), true);

    const previewHtml = fs.readFileSync(path.join(outDir, 'demo-preview.html'), 'utf8');
    assert.equal(/\b(?:href|src)="\/(?!\/)/.test(previewHtml), false, 'demo-preview.html must have zero root-relative paths');
    assert.equal(previewHtml.includes('href="./design-system/tokens.css"'), true);
    assert.equal(previewHtml.includes('href="./demo-preview.css"'), true);

    const manifest = JSON.parse(fs.readFileSync(path.join(outDir, 'manifest.webmanifest'), 'utf8'));
    assert.equal(manifest.start_url, './');
    assert.equal(manifest.scope, './');
    assert.ok(manifest.icons.length > 0);
    for (const icon of manifest.icons) {
      assert.equal(icon.src.startsWith('./'), true, `icon src must be relative: ${icon.src}`);
    }
  });

  test('demo-data.js supports 4 new owner APIs, neutral agents, 4 native UI blocks, pure ASCII, and zero legacy naming', async () => {
    const demoSrc = fs.readFileSync(path.join(REPO, 'public/demo-data.js'), 'utf8');
    assert.equal(/[^\x09\x0a\x0d\x20-\x7e]/.test(demoSrc), false, 'demo-data.js must be pure ASCII');
    assert.equal(/workboard/i.test(demoSrc), false, 'demo-data.js must not mention legacy name');

    const pagesWf = fs.readFileSync(path.join(REPO, '.github/workflows/pages-demo.yml'), 'utf8');
    assert.equal(/[^\x09\x0a\x0d\x20-\x7e]/.test(pagesWf), false, 'pages-demo.yml must be pure ASCII');
    assert.equal(/workboard/i.test(pagesWf), false, 'pages-demo.yml must not mention legacy name');
    assert.match(pagesWf, /^\s+workflow_dispatch:/m);
    assert.doesNotMatch(pagesWf, /^\s+push:/m);

    const store = createDemoStore({ latencyMs: 0 });
    const st0 = await store.handle('/owner/state');
    const agentIds = st0.data.agents.map((a) => a.id);
    assert.ok(agentIds.includes('cursor-ops'));
    assert.ok(agentIds.includes('gemini-cli'));
    assert.ok(agentIds.includes('legacy-bot'));
    assert.equal(agentIds.includes('openbot-ops'), false);

    // Render demo card bodies with wb-body.js and assert all 4 Wave 3 native safe blocks render!
    const renderer = createRichBodyRenderer();
    const combinedHtml = st0.data.cards.map((c) => renderer.rich(c.body)).join('\n');
    assert.match(combinedHtml, /class="v-metrics"/, 'demo cards must render native Metrics block');
    assert.match(combinedHtml, /class="v-diff ds-iui-diff"/, 'demo cards must render native Diff block');
    assert.match(combinedHtml, /class="v-opts"/, 'demo cards must render native Options block');
    assert.match(combinedHtml, /class="v-disc"/, 'demo cards must render native Details block');

    // Demo POST /owner/card/snooze (future, park, clear, card_done).
    const futureIso = new Date(Date.now() + 3600_000).toISOString();
    const dSnooze = await store.handle('/owner/card/snooze', {
      project: 'web-app',
      key: 'release-window',
      due_at: futureIso,
      park: true,
    });
    assert.equal(dSnooze.status, 200);
    assert.equal(dSnooze.data.card.state, 'waiting');
    assert.equal(dSnooze.data.card.ask, null);

    // Demo POST /owner/card/close (close + idempotent + pending_undo).
    const repHold = await store.handle('/owner/reply', {
      question_id: '501',
      option: 'Approve 14:00 window',
      undo_window_ms: 5000,
    });
    assert.equal(repHold.status, 200);
    const closeHeld = await store.handle('/owner/card/close', { project: 'api-server', key: 'oauth-rollout' });
    assert.equal(closeHeld.status, 409);
    assert.equal(closeHeld.data.error, 'pending_undo');

    const closeOk = await store.handle('/owner/card/close', { project: 'web-app', key: 'release-window' });
    assert.equal(closeOk.status, 200);
    assert.equal(closeOk.data.card.state, 'done');
    assert.equal(closeOk.data.card.look, false);
    const closeIdem = await store.handle('/owner/card/close', { project: 'web-app', key: 'release-window' });
    assert.equal(closeIdem.status, 200);
    assert.equal(closeIdem.data.unchanged, true);

    // Demo POST /owner/agents/revoke (releases held cards & tasks + idempotent).
    const revDemo = await store.handle('/owner/agents/revoke', { id: 'cursor-ops' });
    assert.equal(revDemo.status, 200);
    assert.equal(revDemo.data.ok, true);
    assert.ok(revDemo.data.agent.revoked_at);
    assert.equal(revDemo.data.cards_handed_back, 1);
    const revDemo2 = await store.handle('/owner/agents/revoke', { id: 'cursor-ops' });
    assert.equal(revDemo2.status, 200);
    assert.equal(revDemo2.data.already, true);

    // Demo POST /owner/invites returns synthetic demo_invite_ code that never matches wb[alsim]_ secret regex.
    const invDemo = await store.handle('/owner/invites', { minutes: 45 });
    assert.equal(invDemo.status, 201);
    assert.equal(invDemo.data.ok, true);
    assert.match(invDemo.data.code, /^demo_invite_[A-Za-z0-9]{8}$/);
    assert.doesNotMatch(invDemo.data.code, /wb[alsim]_/);
  });
});
