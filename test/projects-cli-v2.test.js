import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { describe, test } from 'node:test';
import { promisify } from 'node:util';
import { REPO, startBoard, tempDir } from './helpers.js';

const execFileP = promisify(execFile);

function runCli(args, env) {
  return execFileP(process.execPath, [path.join(REPO, 'src/cli.js'), ...args], { env: { ...process.env, ...env } })
    .then((r) => ({ code: 0, stdout: r.stdout, stderr: r.stderr }))
    .catch((e) => ({ code: e.code ?? 1, stdout: e.stdout ?? '', stderr: e.stderr ?? '' }));
}

describe('Batch 2D: POST /owner/projects, CLI v2 flags & bigint-safe CLI IDs', () => {
  test('owner can add, update display metadata, and reorder projects while keeping permissions bound to slug', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    const owner = await board.owner();

    const add1 = await owner('POST', '/owner/projects', {
      action: 'add',
      name: 'alpha',
      display_name: 'Alpha App',
      sort_order: 20,
      in_others: false,
      hidden: false,
    });
    assert.equal(add1.status, 201);
    assert.equal(add1.data.created, true);
    assert.equal(add1.data.project.name, 'alpha');
    assert.equal(add1.data.project.display_name, 'Alpha App');

    // Duplicate add is idempotent and does not overwrite existing metadata.
    const dup = await owner('POST', '/owner/projects', { action: 'add', name: 'alpha', display_name: 'Changed' });
    assert.equal(dup.status, 200);
    assert.equal(dup.data.created, false);
    assert.equal(dup.data.project.display_name, 'Alpha App');

    const add2 = await owner('POST', '/owner/projects', { action: 'add', name: 'beta', display_name: 'Beta', sort_order: 10 });
    assert.equal(add2.status, 201);

    // Agent restricted to slug 'alpha' keeps access after display_name/in_others/hidden update.
    const tokAlpha = await board.addAgent('bot-alpha', { permissions: { v: 1, projects: ['alpha'], actions: '*' } });
    const upd = await owner('POST', '/owner/projects', {
      action: 'update',
      name: 'alpha',
      display_name: 'Renamed Label Only',
      in_others: true,
      hidden: true,
    });
    assert.equal(upd.status, 200);
    assert.equal(upd.data.project.name, 'alpha');
    assert.equal(upd.data.project.display_name, 'Renamed Label Only');
    assert.equal(upd.data.project.in_others, true);
    assert.equal(upd.data.project.hidden, true);

    const wOk = await board.act(tokAlpha, 'write_card', { project: 'alpha', key: 'k1', base: null, title: 'Works' });
    assert.equal(wOk.status, 200);
    const wNo = await board.act(tokAlpha, 'write_card', { project: 'beta', key: 'k1', base: null, title: 'Denied' });
    assert.equal(wNo.status, 403);

    // Reorder alpha before beta.
    const reord = await owner('POST', '/owner/projects', { action: 'reorder', order: ['alpha', 'beta'] });
    assert.equal(reord.status, 200);
    assert.deepEqual(reord.data.projects.map((p) => p.name), ['alpha', 'beta']);

    const st = await owner('GET', '/owner/state');
    assert.deepEqual(st.data.projects.map((p) => p.name), ['alpha', 'beta']);

    // Validation & credential rejection.
    assert.equal((await owner('POST', '/owner/projects', { action: 'add', name: 'bad name!' })).status, 400);
    assert.equal((await owner('POST', '/owner/projects', { action: 'update', name: 'alpha', display_name: `tok wba_${'z'.repeat(43)}` })).status, 422);
    assert.equal((await owner('POST', '/owner/projects', { action: 'update', name: 'missing', hidden: true })).status, 404);
    assert.equal((await owner('POST', '/owner/projects', { action: 'reorder', order: ['alpha', 'missing'] })).status, 404);
    assert.equal((await owner('POST', '/owner/projects', { action: 'reorder', order: ['alpha', 'alpha'] })).status, 400);
    assert.equal((await owner('POST', '/owner/projects', { action: 'unknown' })).status, 400);

    // Clear display_name back to null.
    const clr = await owner('POST', '/owner/projects', { action: 'update', name: 'alpha', display_name: '' });
    assert.equal(clr.status, 200);
    assert.equal(clr.data.project.display_name, null);
  });

  test('CLI supports card write v2 flags and preserves 64-bit bigint IDs above Number.MAX_SAFE_INTEGER', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    const home = tempDir('cli-2d-home');
    const env = {
      BOARD_URL: board.base,
      BOARD_ADMIN_KEY: board.adminKey,
      BOARD_HOME: home,
    };

    const added = await runCli(['agent', 'add', 'bot-cli', '--kind', 'codex', '--projects', 'app'], env);
    assert.equal(added.code, 0, added.stderr);

    // 1. Write a v2 card with ask, suggest, options, steps, due, preview-url.
    const w1 = await runCli([
      '--as', 'bot-cli', 'card', 'write', 'app', 'c-v2', '--base', 'new',
      '--title', 'Launch v2',
      '--state', 'you',
      '--body', 'Ready for launch',
      '--ask', 'Ship now?',
      '--suggest', 'Yes, ship now',
      '--option', 'Ship now',
      '--option', 'Hold',
      '--step', 'Build:done',
      '--step', 'Verify:doing',
      '--step', 'Announce',
      '--due', '2026-12-20T09:00:00Z',
      '--preview-url', 'https://preview.example.com/p/demo',
    ], env);
    assert.equal(w1.code, 0, w1.stderr + w1.stdout);
    const w1Data = JSON.parse(w1.stdout);
    assert.equal(w1Data.card.state, 'you');
    assert.equal(w1Data.card.ask, 'Ship now?');
    assert.equal(w1Data.card.suggest, 'Yes, ship now');
    assert.deepEqual(w1Data.card.options, ['Ship now', 'Hold']);
    assert.deepEqual(w1Data.card.steps, [
      { name: 'Build', status: 'done' },
      { name: 'Verify', status: 'doing' },
      { name: 'Announce', status: 'todo' },
    ]);
    assert.equal(w1Data.card.preview_url, 'https://preview.example.com/p/demo');

    // Update to done with --look and clear steps/options.
    const w2 = await runCli([
      '--as', 'bot-cli', 'card', 'write', 'app', 'c-v2', '--base', w1Data.card.write_base,
      '--state', 'done',
      '--look',
      '--clear-steps',
      '--clear-options',
      '--due', '',
      '--preview-url', '',
    ], env);
    assert.equal(w2.code, 0, w2.stderr + w2.stdout);
    const w2Data = JSON.parse(w2.stdout);
    assert.equal(w2Data.card.state, 'done');
    assert.equal(w2Data.card.look, true);
    assert.equal(w2Data.card.steps, null);
    assert.equal(w2Data.card.due_at, null);
    assert.equal(w2Data.card.preview_url, null);

    // 2. Advance messages & audit sequences past Number.MAX_SAFE_INTEGER (9007199254740991) to test exact bigint CLI passthrough!
    const BIG_Q = '9007199254740993';
    const BIG_R = '9007199254740995';
    const BIG_A = '9007199254740999';
    await board.pool.query("select setval('messages_id_seq', $1::bigint, false)", [BIG_Q]);
    await board.pool.query("select setval('audit_id_seq', $1::bigint, false)", [BIG_A]);

    const asked = await runCli(['--as', 'bot-cli', 'ask', 'app', 'Bigint question?'], env);
    assert.equal(asked.code, 0, asked.stderr + asked.stdout);
    const askedData = JSON.parse(asked.stdout);
    assert.equal(askedData.question.id_str, BIG_Q);

    await board.pool.query("select setval('messages_id_seq', $1::bigint, false)", [BIG_R]);
    const replied = await runCli(['reply', BIG_Q, 'Confirmed exact bigint'], env);
    assert.equal(replied.code, 0, replied.stderr + replied.stdout);
    assert.match(replied.stdout, new RegExp(BIG_R));

    // Fetch with --after just below BIG_R (9007199254740994 would lose precision if cast to Number!).
    const fetched = await runCli(['--as', 'bot-cli', 'replies', '--after', '9007199254740994'], env);
    assert.equal(fetched.code, 0, fetched.stderr + fetched.stdout);
    const fetchedData = JSON.parse(fetched.stdout);
    assert.equal(fetchedData.replies.length, 1);
    assert.equal(fetchedData.replies[0].reply_id_str, BIG_R);

    // Ack exact BIG_R without precision loss.
    const acked = await runCli(['--as', 'bot-cli', 'ack', BIG_R], env);
    assert.equal(acked.code, 0, acked.stderr + acked.stdout);
    const ackedData = JSON.parse(acked.stdout);
    assert.deepEqual(ackedData.receipts, [{ reply_id: BIG_R, status: 'delivered' }]);

    // Audit --before with exact bigint above MAX_SAFE_INTEGER.
    const audited = await runCli(['audit', '--before', '9007199254741005', '--limit', '10', '--json'], env);
    assert.equal(audited.code, 0, audited.stderr + audited.stdout);
    const auditEntries = JSON.parse(audited.stdout);
    assert.ok(auditEntries.length > 0);
    assert.ok(auditEntries.some((e) => e.id_str === BIG_A || BigInt(e.id_str ?? e.id) >= BigInt(BIG_A)));
  });
});
