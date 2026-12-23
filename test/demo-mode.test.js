import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { createDemoStore } from '../public/demo-data.js';
import { startBoard, tempDir } from './helpers.js';

const CHROME_PATHS = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

function findChrome() {
  return CHROME_PATHS.find((p) => fs.existsSync(p)) ?? null;
}

async function openCdp(chromeBin, userDataDir) {
  // Chrome picks the debugging port itself and writes it here, so nothing else can take it first.
  const portFile = path.join(userDataDir, 'DevToolsActivePort');
  fs.rmSync(portFile, { force: true });
  const proc = spawn(chromeBin, [
    '--headless=new',
    ...(process.env.CI ? ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'] : []),
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--remote-debugging-port=0',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: 'ignore' });

  let wsUrl = null;
  for (let i = 0; i < 200; i += 1) {
    try {
      const [port] = fs.readFileSync(portFile, 'utf8').split('\n');
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
      const page = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
      if (page) {
        wsUrl = page.webSocketDebuggerUrl;
        break;
      }
    } catch { /* wait */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  if (!wsUrl) {
    proc.kill('SIGKILL');
    throw new Error('Chrome CDP did not start');
  }

  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.addEventListener('open', resolve, { once: true });
    ws.addEventListener('error', reject, { once: true });
  });

  let nextId = 1;
  const pending = new Map();
  const listeners = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id) {
      const p = pending.get(msg.id);
      if (p) {
        pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result);
      }
    } else if (msg.method) {
      for (const fn of listeners.get(msg.method) ?? []) fn(msg.params);
    }
  });

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
  const on = (method, fn) => {
    if (!listeners.has(method)) listeners.set(method, []);
    listeners.get(method).push(fn);
  };
  const evalJs = async (expression) => {
    const res = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error(res.exceptionDetails.exception?.description || res.exceptionDetails.text || 'JS error');
    }
    return res.result?.value;
  };
  const close = async () => {
    try { ws.close(); } catch { /* ignore */ }
    proc.kill('SIGKILL');
    await new Promise((r) => proc.once('exit', r));
  };
  return { send, on, evalJs, close };
}

describe('Login-free interactive Demo mode (/demo)', () => {
  test('enforces strict CSP, unique per-request nonces, and framing isolation across /, /login, /demo, and /demo-preview.html', async (t) => {
    const bDefault = await startBoard();
    t.after(() => bDefault.close());

    for (const rPath of ['/', '/login']) {
      const res = await fetch(`${bDefault.base}${rPath}`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('x-frame-options'), 'DENY');
      const csp = res.headers.get('content-security-policy') || '';
      assert.match(csp, /frame-src 'none'/);
      assert.match(csp, /frame-ancestors 'none'/);
      assert.doesNotMatch(csp, /unsafe-inline/);
    }

    const demoRes1 = await fetch(`${bDefault.base}/demo`);
    const demoRes2 = await fetch(`${bDefault.base}/demo`);
    assert.equal(demoRes1.status, 200);
    assert.equal(demoRes1.headers.get('cache-control'), 'no-store');
    assert.equal(demoRes1.headers.get('x-frame-options'), 'DENY');
    const demoCsp1 = demoRes1.headers.get('content-security-policy') || '';
    const demoCsp2 = demoRes2.headers.get('content-security-policy') || '';
    const nonce1 = demoCsp1.match(/style-src 'self' 'nonce-([A-Za-z0-9_-]{22,})'/)?.[1];
    const nonce2 = demoCsp2.match(/style-src 'self' 'nonce-([A-Za-z0-9_-]{22,})'/)?.[1];
    assert.ok(nonce1 && nonce2, 'both /demo responses must include a 128-bit style nonce');
    assert.notEqual(nonce1, nonce2, 'consecutive /demo responses must rotate style nonces');
    assert.match(demoCsp1, /script-src 'self';/);
    assert.match(demoCsp1, /frame-src 'self'/);
    assert.match(demoCsp1, /frame-ancestors 'none'/);
    assert.doesNotMatch(demoCsp1, /unsafe-inline/);

    const pvRes = await fetch(`${bDefault.base}/demo-preview.html`);
    assert.equal(pvRes.status, 200);
    assert.equal(pvRes.headers.get('x-frame-options'), 'SAMEORIGIN');
    const pvCsp = pvRes.headers.get('content-security-policy') || '';
    assert.match(pvCsp, /frame-ancestors 'self'/);
    assert.match(pvCsp, /style-src 'self'/);
    assert.match(pvCsp, /script-src 'self'/);
    assert.match(pvCsp, /connect-src 'none'/);
    assert.doesNotMatch(pvCsp, /unsafe-inline/);

    // Configured BOARD_PREVIEW_ORIGINS: both / and /login keep configured origin, /demo stays strictly 'self'.
    const bAllow = await startBoard({ BOARD_PREVIEW_ORIGINS: 'https://preview.example.com' });
    t.after(() => bAllow.close());
    for (const rPath of ['/', '/login']) {
      const csp = (await fetch(`${bAllow.base}${rPath}`)).headers.get('content-security-policy') || '';
      assert.match(csp, /frame-src https:\/\/preview\.example\.com(?:;|$)/);
    }
    const demoAllowCsp = (await fetch(`${bAllow.base}/demo`)).headers.get('content-security-policy') || '';
    assert.match(demoAllowCsp, /frame-src 'self'(?:;|$)/);
  });

  test('in-memory demo store matches real owner API validation, pagination, and atomic mutation contracts', async () => {
    const store = createDemoStore({ latencyMs: 0 });

    // 1. Reply validation: rejects non-offered option without consuming question, then accepts offered option.
    const badOpt = await store.handle('/owner/reply', { question_id: '501', option: 'Invented option' });
    assert.equal(badOpt.status, 400);
    const afterBadOpt = await store.handle('/owner/state');
    assert.ok(afterBadOpt.data.questions.some((q) => q.id_str === '501'));

    const goodReply = await store.handle('/owner/reply', { question_id: '501', option: 'Approve 14:00 window', undo_window_ms: 5000 });
    assert.equal(goodReply.status, 200);
    assert.equal(goodReply.data.ok, true);
    assert.equal(typeof goodReply.data.reply_id, 'number');
    assert.equal(goodReply.data.reply_id_str, String(goodReply.data.reply_id));
    assert.ok(goodReply.data.hold_until);

    const undone = await store.handle('/owner/reply/undo', { reply_id: goodReply.data.reply_id_str });
    assert.equal(undone.status, 200);
    assert.equal(undone.data.undone, true);
    const stAfterUndo = await store.handle('/owner/state');
    assert.ok(stAfterUndo.data.questions.some((q) => q.id_str === '501'));

    const goodReply2 = await store.handle('/owner/reply', { question_id: '501', option: 'Approve 14:00 window' });
    assert.equal(goodReply2.status, 200);
    const undoNoWindow = await store.handle('/owner/reply/undo', { reply_id: goodReply2.data.reply_id_str });
    assert.equal(undoNoWindow.status, 409);
    assert.equal(undoNoWindow.data.error, 'undo_expired');

    const dupReply = await store.handle('/owner/reply', { question_id: '501', text: 'duplicate' });
    assert.equal(dupReply.status, 409);
    assert.equal(dupReply.data.error, 'already_answered');

    // 2. Seen validation: rejects non-done or look=false cards, and stays idempotent on look=true done card.
    const seenDoing = await store.handle('/owner/seen', { project: 'api-server', key: 'queue-retries' });
    assert.equal(seenDoing.status, 409);
    assert.equal(seenDoing.data.error, 'not_waiting_to_look');
    const seenNoLook = await store.handle('/owner/seen', { project: 'api-server', key: 'rate-limit-buckets' });
    assert.equal(seenNoLook.status, 409);
    const seen1 = await store.handle('/owner/seen', { project: 'web-app', key: 'release-report' });
    assert.equal(seen1.status, 200);
    assert.ok(seen1.data.seen_at);
    const seen2 = await store.handle('/owner/seen', { project: 'web-app', key: 'release-report' });
    assert.equal(seen2.status, 200);
    assert.equal(seen2.data.seen_at, seen1.data.seen_at);

    // 3. Task creation, recipient validation, ascending tasks_after pagination, retry & withdraw.
    assert.equal((await store.handle('/owner/task', { project: 'api-server', agent_id: 'missing', text: 'x' })).status, 404);
    assert.equal((await store.handle('/owner/task', { project: 'cli-tools', agent_id: 'legacy-bot', text: 'x' })).status, 409);
    assert.equal((await store.handle('/owner/task', { project: 'web-app', agent_id: 'cursor-ops', text: 'x' })).status, 403);
    assert.equal((await store.handle('/owner/task', { project: 'api-server', text: 'ambiguous' })).status, 409);

    const t1 = await store.handle('/owner/task', { project: 'web-app', agent_id: 'codex-worker', text: 'Task A' });
    const t2 = await store.handle('/owner/task', { project: 'web-app', agent_id: 'claude-code', text: 'Task B' });
    assert.equal(t1.status, 200);
    assert.equal(t2.status, 200);
    assert.equal(t1.data.agent_id, 'codex-worker');
    assert.ok(t1.data.task_id && t1.data.task_id_str && t1.data.created_at);

    assert.equal((await store.handle('/owner/state?tasks_after=notanumber')).status, 400);
    const page1 = await store.handle('/owner/state?tasks_after=0&tasks_limit=2');
    assert.equal(page1.status, 200);
    assert.equal(page1.data.open_tasks.length, 2);
    assert.equal(page1.data.open_tasks_total, 3);
    assert.equal(page1.data.has_more_open_tasks, true);
    assert.ok(page1.data.open_tasks[0].id < page1.data.open_tasks[1].id);
    const page2 = await store.handle(`/owner/state?tasks_after=${page1.data.open_tasks_next_after}&tasks_limit=2`);
    assert.equal(page2.status, 200);
    assert.equal(page2.data.open_tasks.length, 1);
    assert.equal(page2.data.has_more_open_tasks, false);
    assert.equal(page2.data.open_tasks[0].id_str, t2.data.task_id_str);

    // Retry rejects revoked/unauthorized/unknown recipients without mutating original task.
    assert.equal((await store.handle('/owner/task/retry', { task_id: t1.data.task_id_str, agent_id: 'legacy-bot' })).status, 409);
    assert.equal((await store.handle('/owner/task/retry', { task_id: t1.data.task_id_str, agent_id: 'cursor-ops' })).status, 403);
    assert.equal((await store.handle('/owner/task/retry', { task_id: t1.data.task_id_str, agent_id: 'ghost' })).status, 404);
    const retryOk = await store.handle('/owner/task/retry', { task_id: t1.data.task_id_str, agent_id: 'claude-code' });
    assert.equal(retryOk.status, 200);
    assert.notEqual(retryOk.data.task_id_str, t1.data.task_id_str);
    assert.equal((await store.handle('/owner/task/withdraw', { task_id: t1.data.task_id_str })).status, 409);
    const withdrawOk = await store.handle('/owner/task/withdraw', { task_id: retryOk.data.task_id_str });
    assert.equal(withdrawOk.status, 200);
    assert.equal(withdrawOk.data.task_id_str, retryOk.data.task_id_str);

    // 4. Projects: uppercase slug allowed, idempotent add, atomic reorder rejects duplicates/unknown with 0 partial edits.
    const addedUpper = await store.handle('/owner/projects', { action: 'add', name: 'Alpha-1', display_name: 'Alpha One' });
    assert.equal(addedUpper.status, 201);
    assert.equal(addedUpper.data.created, true);
    const addedDup = await store.handle('/owner/projects', { action: 'add', name: 'Alpha-1' });
    assert.equal(addedDup.status, 200);
    assert.equal(addedDup.data.created, false);

    const beforeOrder = (await store.handle('/owner/state')).data.projects.map((p) => `${p.name}:${p.sort_order}`);
    assert.equal((await store.handle('/owner/projects', { action: 'reorder', order: ['api-server', 'api-server'] })).status, 400);
    assert.equal((await store.handle('/owner/projects', { action: 'reorder', order: ['web-app', 'nonexistent'] })).status, 404);
    const afterBadOrder = (await store.handle('/owner/state')).data.projects.map((p) => `${p.name}:${p.sort_order}`);
    assert.deepEqual(afterBadOrder, beforeOrder, 'failed reorder must not partially mutate sort_order');

    // 5. Audit pagination: invalid cursor -> 400; fresh 105 entries paginate cleanly with 0 duplicates and 0 gaps.
    const freshStore = createDemoStore({ latencyMs: 0 });
    assert.equal((await freshStore.handle('/owner/audit?before=invalid')).status, 400);
    const a1 = await freshStore.handle('/owner/audit?limit=100');
    assert.equal(a1.status, 200);
    assert.equal(a1.data.entries.length, 100);
    const lastId = a1.data.entries[a1.data.entries.length - 1].id_str;
    const a2 = await freshStore.handle(`/owner/audit?limit=100&before=${lastId}`);
    assert.equal(a2.status, 200);
    assert.equal(a2.data.entries.length, 5);
    const allIds = [...a1.data.entries, ...a2.data.entries].map((e) => e.id);
    assert.equal(new Set(allIds).size, 105);
    for (let i = 1; i < allIds.length; i += 1) {
      assert.ok(allIds[i - 1] > allIds[i], 'audit entries must stay strictly descending across pages');
    }
  });

  test('headless Chrome: full /demo workflow with strict storage allowlist, zero /owner fetches, real assertions, and clean Reset', async (t) => {
    const chromeBin = findChrome();
    if (!chromeBin) {
      t.skip('Chrome binary not available');
      return;
    }

    const board = await startBoard();
    t.after(() => board.close());
    const cdp = await openCdp(chromeBin, tempDir('demo-chrome'));
    t.after(() => cdp.close());

    const consoleErrors = [];
    const pageErrors = [];
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    cdp.on('Runtime.exceptionThrown', (p) => pageErrors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'exception'));
    cdp.on('Log.entryAdded', (p) => {
      if (p.entry?.level === 'error' || /content security policy/i.test(p.entry?.text || '')) {
        consoleErrors.push(p.entry.text);
      }
    });
    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') consoleErrors.push(p.args?.map((a) => a.value || a.description).join(' '));
    });

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 860,
      deviceScaleFactor: 2,
      mobile: false,
    });

    // 1. Navigate to unauthenticated / first: verify sign-in box shows Demo entry link and seed REAL owner storage.
    await cdp.send('Page.navigate', { url: `${board.base}/` });
    for (let i = 0; i < 40; i += 1) {
      if (await cdp.evalJs(`Boolean(document.querySelector('a.demo-entry-btn[href="/demo"]'))`)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(await cdp.evalJs(`Boolean(document.querySelector('a.demo-entry-btn[href="/demo"]'))`), true);
    await cdp.evalJs(`(() => {
      localStorage.setItem('wb-session', 'wbs_REAL_SECRET_SENTINEL_DO_NOT_READ');
      localStorage.setItem('wb-project', 'real-prod-proj');
      localStorage.setItem('wb-tab', 'agents');
      localStorage.setItem('wb-theme', 'dark');
      localStorage.setItem('wb-lang', 'zh');
      localStorage.setItem('wb-side-folded', '1');
      sessionStorage.setItem('wb-reply-drafts', JSON.stringify({ realQ: 'real draft' }));
    })()`);

    // Inject strict preload spy BEFORE navigating to /demo: exact 2-key allowlist on localStorage, 0 on sessionStorage, clear() blocked, Request-aware fetch spy.
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        const ALLOWED_LOCAL = new Set(['wb-demo-theme', 'wb-demo-lang']);
        window.__disallowedStorageReads = [];
        window.__disallowedStorageWrites = [];
        window.__apiFetches = [];
        window.notificationReads = 0;
        Object.defineProperty(window, 'Notification', { get() { window.notificationReads++; } });
        const origGet = Storage.prototype.getItem;
        const origSet = Storage.prototype.setItem;
        const origRem = Storage.prototype.removeItem;
        const origClr = Storage.prototype.clear;
        window.__origGetItem = origGet;
        Storage.prototype.getItem = function(k) {
          const isLocal = this === window.localStorage;
          if (!isLocal || !ALLOWED_LOCAL.has(String(k))) {
            window.__disallowedStorageReads.push((isLocal ? 'local:' : 'session:') + String(k));
          }
          return origGet.call(this, k);
        };
        Storage.prototype.setItem = function(k, v) {
          const isLocal = this === window.localStorage;
          if (!isLocal || !ALLOWED_LOCAL.has(String(k))) {
            window.__disallowedStorageWrites.push('set:' + (isLocal ? 'local:' : 'session:') + String(k));
          }
          return origSet.call(this, k, v);
        };
        Storage.prototype.removeItem = function(k) {
          const isLocal = this === window.localStorage;
          if (!isLocal || !ALLOWED_LOCAL.has(String(k))) {
            window.__disallowedStorageWrites.push('rem:' + (isLocal ? 'local:' : 'session:') + String(k));
          }
          return origRem.call(this, k);
        };
        Storage.prototype.clear = function() {
          window.__disallowedStorageWrites.push('clear:' + (this === window.localStorage ? 'local' : 'session'));
          return origClr.call(this);
        };
        const origFetch = window.fetch.bind(window);
        window.fetch = function(input, init) {
          const s = input instanceof Request ? input.url : String(input);
          if (s.includes('/owner/') || s.includes('/admin/') || s.includes('/api/')) {
            window.__apiFetches.push(s);
          }
          return origFetch(input, init);
        };
      })()`,
    });

    await cdp.send('Page.navigate', { url: `${board.base}/demo` });
    for (let i = 0; i < 40; i += 1) {
      if (await cdp.evalJs(`Boolean(document.querySelector('[data-card="api-server/oauth-rollout"]'))`)) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    const bootState = await cdp.evalJs(`({
      demoBadgeVisible: !document.getElementById('demo-badge-side').hidden,
      hasNeedsYou: Boolean(document.querySelector('[data-section="you"] [data-card="api-server/oauth-rollout"]')),
      hasPreviewBtn: Boolean(document.querySelector('[data-card="web-app/release-report"] [data-preview-open]')),
      overflowX: document.documentElement.scrollWidth > window.innerWidth,
      disallowedReads: window.__disallowedStorageReads,
      disallowedWrites: window.__disallowedStorageWrites,
      apiFetches: window.__apiFetches,
    })`);
    assert.equal(bootState.demoBadgeVisible, true);
    assert.equal(bootState.hasNeedsYou, true);
    assert.equal(bootState.hasPreviewBtn, true);
    assert.equal(bootState.overflowX, false);
    assert.deepEqual(bootState.disallowedReads, []);
    assert.deepEqual(bootState.disallowedWrites, []);
    assert.deepEqual(bootState.apiFetches, []);

    // 2. Activity pagination on exact initial 105 entries: 100 -> Load more -> 105 unique rows, 0 duplicates!
    await cdp.evalJs(`document.getElementById('activity-side').click()`);
    for (let i = 0; i < 30; i += 1) {
      if (await cdp.evalJs(`document.querySelectorAll('table.data-tbl tbody tr').length === 100`)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(await cdp.evalJs(`document.querySelectorAll('table.data-tbl tbody tr').length`), 100);
    await cdp.evalJs(`document.querySelector('#main .ghost-btn').click()`);
    for (let i = 0; i < 30; i += 1) {
      if (await cdp.evalJs(`document.querySelectorAll('table.data-tbl tbody tr').length === 105`)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const auditInitial = await cdp.evalJs(`(() => {
      const rows = [...document.querySelectorAll('table.data-tbl tbody tr')];
      const targets = rows.map((tr) => tr.children[3]?.textContent?.trim() || '');
      const rowKeys = rows.map((tr) => [...tr.children].map((td) => td.textContent.trim()).join('|'));
      return {
        total: rows.length,
        uniqueRows: new Set(rowKeys).size,
        lastTarget: targets[targets.length - 1],
        hasLoadMore: Boolean(document.querySelector('#main .ghost-btn')),
      };
    })()`);
    assert.equal(auditInitial.total, 105);
    assert.equal(auditInitial.uniqueRows, 105, 'all 105 paginated audit rows must be distinct');
    assert.equal(auditInitial.lastTarget, 'Infra Ops · canary-check-r1');
    assert.equal(auditInitial.hasLoadMore, false);
    await cdp.evalJs(`document.querySelector('[data-nav-key="proj:__all__"]').click()`);
    for (let i = 0; i < 30; i += 1) {
      if (await cdp.evalJs(`Boolean(document.querySelector('[data-card="web-app/release-report"] [data-preview-open]'))`)) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    // 3. Preview drawer opens /demo-preview.html inside sandboxed Top Layer <dialog class="ds-drawer">.
    await cdp.evalJs(`document.querySelector('[data-card="web-app/release-report"] [data-preview-open]').click()`);
    for (let i = 0; i < 40; i += 1) {
      const loaded = await cdp.evalJs(`(() => {
        const f = document.getElementById('pv-frame');
        return document.getElementById('pv-drawer').open && f.getAttribute('src') === '/demo-preview.html';
      })()`);
      if (loaded) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    await new Promise((r) => setTimeout(r, 200));
    const drawerState = await cdp.evalJs(`(() => {
      const drw = document.getElementById('pv-drawer');
      const frame = document.getElementById('pv-frame');
      let sameOriginBlocked = false;
      try { void frame.contentDocument?.title; } catch { sameOriginBlocked = true; }
      if (!sameOriginBlocked && frame.contentDocument === null) sameOriginBlocked = true;
      return { open: drw.open, src: frame.getAttribute('src'), sandbox: frame.getAttribute('sandbox'), sameOriginBlocked };
    })()`);
    assert.equal(drawerState.open, true);
    assert.equal(drawerState.src, '/demo-preview.html');
    assert.equal(drawerState.sandbox, 'allow-scripts');
    assert.equal(drawerState.sameOriginBlocked, true);
    await cdp.evalJs(`document.getElementById('pv-close').click()`);

    // 4. Decision confirm -> Undo -> Seen.
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await cdp.evalJs(`document.querySelector('[data-card="api-server/oauth-rollout"] .opt-first').click()`);
    for (let i = 0; i < 20; i += 1) {
      if (await cdp.evalJs(`Boolean(document.querySelector('[data-section="waiting"] [data-card="api-server/oauth-rollout"]'))`)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(await cdp.evalJs(`Boolean(document.querySelector('[data-section="waiting"] [data-card="api-server/oauth-rollout"]'))`), true);
    await cdp.evalJs(`document.querySelector('.ds-toast-stack__action').click()`);
    assert.equal(await cdp.evalJs(`Boolean(document.querySelector('[data-section="you"] [data-card="api-server/oauth-rollout"]'))`), true);

    await cdp.evalJs(`document.querySelector('[data-card="web-app/release-report"] .seen-btn').click()`);
    for (let i = 0; i < 30; i += 1) {
      if (await cdp.evalJs(`!document.querySelector('[data-section="look"] [data-card="web-app/release-report"]')`)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(await cdp.evalJs(`!document.querySelector('[data-section="look"] [data-card="web-app/release-report"]')`), true);

    // 5. Task Composer dispatch -> Retry (verify status pill + new task timestamp/replacement) -> Cancel.
    await cdp.evalJs(`(() => {
      document.getElementById('compose-toggle').click();
      const proj = document.getElementById('compose-project');
      proj.value = 'web-app';
      proj.dispatchEvent(new Event('change'));
      const ag = document.getElementById('compose-agent');
      ag.value = 'codex-worker';
      ag.dispatchEvent(new Event('change'));
      document.getElementById('compose-text').value = 'Demo dispatched task item';
      document.getElementById('compose-form').requestSubmit();
    })()`);
    for (let i = 0; i < 30; i += 1) {
      if (await cdp.evalJs(`document.body.textContent.includes('Demo dispatched task item')`)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(await cdp.evalJs(`document.body.textContent.includes('Demo dispatched task item')`), true);
    const metaBeforeRetry = await cdp.evalJs(`(() => {
      const row = [...document.querySelectorAll('.q-item')].find((el) => el.textContent.includes('Demo dispatched task item'));
      return row?.querySelector('.q-meta')?.textContent || '';
    })()`);
    assert.match(metaBeforeRetry, /^Codex · Web App/);
    // Reassign to claude-code via Retry and verify both the async pill and updated task row recipient!
    await cdp.evalJs(`(() => {
      const row = [...document.querySelectorAll('.q-item')].find((el) => el.textContent.includes('Demo dispatched task item'));
      const sel = row.querySelector('select.task-select');
      sel.value = 'claude-code';
      sel.dispatchEvent(new Event('change'));
      row.querySelector('.ghost-btn').click();
    })()`);
    for (let i = 0; i < 30; i += 1) {
      const reassigned = await cdp.evalJs(`(() => {
        const row = [...document.querySelectorAll('.q-item')].find((el) => el.textContent.includes('Demo dispatched task item'));
        return Boolean(row?.querySelector('.q-meta')?.textContent?.startsWith('Claude Code · Web App'));
      })()`);
      if (reassigned) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const retryState = await cdp.evalJs(`(() => {
      const row = [...document.querySelectorAll('.q-item')].find((el) => el.textContent.includes('Demo dispatched task item'));
      return {
        pillText: document.querySelector('#async-pill .ds-async-pill__text')?.textContent || '',
        metaAfter: row?.querySelector('.q-meta')?.textContent || '',
        errText: row?.querySelector('.reply-status')?.textContent || '',
      };
    })()`);
    assert.match(retryState.metaAfter, /^Claude Code · Web App/, `expected Retry to reassign task, got: ${retryState.metaAfter}`);
    assert.match(retryState.pillText, /retried/i, `expected Retry success pill, got: ${retryState.pillText}`);
    assert.equal(retryState.errText, '');

    // Cancel the retried task and verify removal.
    await cdp.evalJs(`(() => {
      const row = [...document.querySelectorAll('.q-item')].find((el) => el.textContent.includes('Demo dispatched task item'));
      row.querySelector('.danger-btn').click();
    })()`);
    for (let i = 0; i < 30; i += 1) {
      if (await cdp.evalJs(`!document.body.textContent.includes('Demo dispatched task item')`)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(await cdp.evalJs(`!document.body.textContent.includes('Demo dispatched task item')`), true);

    // 6. Manage projects: add uppercase slug, reorder (verify actual sidebar swap), rename (verify actual sidebar text), leave uncommitted draft.
    await cdp.evalJs(`(() => {
      document.getElementById('manage-projects').click();
      document.getElementById('proj-new-slug').value = 'Demo-Added';
      document.getElementById('proj-new-display').value = 'Demo Added';
      document.getElementById('projects-add-form').requestSubmit();
    })()`);
    for (let i = 0; i < 30; i += 1) {
      if (await cdp.evalJs(`document.querySelector('#plist')?.textContent?.includes('Demo Added')`)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(await cdp.evalJs(`Boolean(document.querySelector('#plist [data-nav-key="proj:Demo-Added"]'))`), true);

    const beforeFirstSlug = await cdp.evalJs(`document.querySelector('#projects-list .proj-edit-row')?.textContent || ''`);
    await cdp.evalJs(`(() => {
      const firstRow = document.querySelector('#projects-list .proj-edit-row');
      firstRow.querySelectorAll('button').forEach((b) => { if (b.textContent === 'Down') b.click(); });
    })()`);
    for (let i = 0; i < 30; i += 1) {
      const nowFirst = await cdp.evalJs(`document.querySelector('#projects-list .proj-edit-row')?.textContent || ''`);
      if (nowFirst !== beforeFirstSlug) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const afterFirstSlug = await cdp.evalJs(`document.querySelector('#projects-list .proj-edit-row')?.textContent || ''`);
    assert.notEqual(afterFirstSlug, beforeFirstSlug, 'Down button must actually reorder projects');

    await cdp.evalJs(`(() => {
      const firstRow = document.querySelector('#projects-list .proj-edit-row');
      const inp = firstRow.querySelector('input[type="text"]');
      inp.value = 'Renamed Demo Proj';
      firstRow.querySelector('.pri-btn').click();
    })()`);
    for (let i = 0; i < 30; i += 1) {
      if (await cdp.evalJs(`document.querySelector('#plist')?.textContent?.includes('Renamed Demo Proj')`)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(await cdp.evalJs(`Boolean(document.querySelector('#plist')?.textContent?.includes('Renamed Demo Proj'))`), true);

    await cdp.evalJs(`(() => {
      document.getElementById('proj-new-slug').value = 'uncommitted-draft';
      document.getElementById('proj-new-display').value = 'Uncommitted Display';
      document.getElementById('projects-close').click();
    })()`);

    // 7. Actually trigger Cmd+K palette and jump to cli-tools/sqlite-vacuum!
    await cdp.evalJs(`(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true }));
      const inp = document.getElementById('cmdk-input');
      inp.value = 'sqlite-vacuum';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    })()`);
    for (let i = 0; i < 20; i += 1) {
      const jumped = await cdp.evalJs(`!document.getElementById('cmdk-dialog').open && Boolean(document.querySelector('[data-card="cli-tools/sqlite-vacuum"].open'))`);
      if (jumped) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(await cdp.evalJs(`Boolean(document.querySelector('[data-card="cli-tools/sqlite-vacuum"].open'))`), true);

    // 8. Theme + Language toggle + synthetic pagehide/pageshow(persisted) + Composer non-default project + mid-in-flight commit Reset!
    await cdp.evalJs(`document.querySelector('[data-nav-key="proj:__all__"]').click()`);
    await cdp.evalJs(`document.getElementById('theme-side').click()`);
    await cdp.evalJs(`document.getElementById('lang-side').click()`);
    await cdp.evalJs(`document.getElementById('lang-side').click()`);
    // Select non-default composer project ('cli-tools'), submit an in-flight demo task (60ms latency), and IMMEDIATELY click Reset!
    await cdp.evalJs(`(() => {
      window.dispatchEvent(new Event('pagehide'));
      const ps = new Event('pageshow');
      Object.defineProperty(ps, 'persisted', { value: true });
      window.dispatchEvent(ps);

      document.getElementById('compose-toggle').click();
      const proj = document.getElementById('compose-project');
      proj.value = 'cli-tools';
      proj.dispatchEvent(new Event('change'));
      const ag = document.getElementById('compose-agent');
      ag.value = 'codex-worker';
      ag.dispatchEvent(new Event('change'));
      document.getElementById('compose-text').value = 'IN_FLIGHT_SHOULD_NOT_SURVIVE_RESET';
      document.getElementById('compose-form').requestSubmit();
      document.getElementById('logout-side').click();
    })()`);
    // Wait long enough (>180ms) for the stale 60ms in-flight /owner/task promise to settle so any race would surface.
    await new Promise((r) => setTimeout(r, 240));
    const afterReset = await cdp.evalJs(`(() => {
      document.getElementById('manage-projects').click();
      const slugDraft = document.getElementById('proj-new-slug').value;
      const dispDraft = document.getElementById('proj-new-display').value;
      document.getElementById('projects-close').click();

      document.getElementById('compose-toggle').click();
      const composerDefaultProj = document.getElementById('compose-project').value;
      const composerText = document.getElementById('compose-text').value;
      document.getElementById('compose-cancel').click();

      return {
        hasNeedsYou: Boolean(document.querySelector('[data-section="you"] [data-card="api-server/oauth-rollout"]')),
        hasLook: Boolean(document.querySelector('[data-section="look"] [data-card="web-app/release-report"]')),
        addedGone: !document.body.textContent.includes('Demo Added'),
        renamedGone: !document.body.textContent.includes('Renamed Demo Proj'),
        inFlightGone: !document.body.textContent.includes('IN_FLIGHT_SHOULD_NOT_SURVIVE_RESET'),
        undoToasts: document.querySelectorAll('.ds-toast-stack__action').length,
        slugDraft,
        dispDraft,
        composerDefaultProj,
        composerText,
        disallowedReads: window.__disallowedStorageReads,
        disallowedWrites: window.__disallowedStorageWrites,
        apiFetches: window.__apiFetches,
      };
    })()`);
    assert.equal(afterReset.hasNeedsYou, true);
    assert.equal(afterReset.hasLook, true);
    assert.equal(afterReset.addedGone, true);
    assert.equal(afterReset.renamedGone, true);
    assert.equal(afterReset.inFlightGone, true, 'in-flight submission started before Reset must not leak onto reset board');
    assert.equal(afterReset.undoToasts, 0);
    assert.equal(afterReset.slugDraft, '');
    assert.equal(afterReset.dispDraft, '');
    assert.equal(afterReset.composerDefaultProj, 'api-server', 'Reset must clear stale composer project select value');
    assert.equal(afterReset.composerText, '');
    assert.deepEqual(afterReset.disallowedReads, []);
    assert.deepEqual(afterReset.disallowedWrites, []);
    assert.deepEqual(afterReset.apiFetches, []);

    await cdp.evalJs(`
      document.getElementById('agents-side').click();
      document.querySelector('#create-invite').click();
      document.querySelector('#invite-submit').click();
    `);
    for (let i = 0; i < 80 && !await cdp.evalJs('!!document.querySelector("#invite-code").value'); i++) {
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    assert.equal(await cdp.evalJs('document.querySelector("#invite-code").value.startsWith("demo_invite_")'), true);
    await cdp.evalJs('document.querySelector("#logout-side").click()');
    assert.deepEqual(await cdp.evalJs(`[
      document.querySelector('#invite-code').value, document.querySelector('#invite-dialog').open,
      document.querySelector('#notify-side').hidden, document.querySelector('#notify-top').hidden,
      notificationReads, __disallowedStorageReads, __disallowedStorageWrites, __apiFetches
    ]`), ['', false, true, true, 0, [], [], []]);

    // Verify pre-seeded real localStorage / sessionStorage keys are 100% untouched (using stashed original getItem).
    const realStorageIntact = await cdp.evalJs(`({
      session: window.__origGetItem.call(localStorage, 'wb-session'),
      proj: window.__origGetItem.call(localStorage, 'wb-project'),
      tab: window.__origGetItem.call(localStorage, 'wb-tab'),
      theme: window.__origGetItem.call(localStorage, 'wb-theme'),
      lang: window.__origGetItem.call(localStorage, 'wb-lang'),
      folded: window.__origGetItem.call(localStorage, 'wb-side-folded'),
      drafts: window.__origGetItem.call(sessionStorage, 'wb-reply-drafts'),
    })`);
    assert.equal(realStorageIntact.session, 'wbs_REAL_SECRET_SENTINEL_DO_NOT_READ');
    assert.equal(realStorageIntact.proj, 'real-prod-proj');
    assert.equal(realStorageIntact.tab, 'agents');
    assert.equal(realStorageIntact.theme, 'dark');
    assert.equal(realStorageIntact.lang, 'zh');
    assert.equal(realStorageIntact.folded, '1');
    assert.equal(realStorageIntact.drafts, JSON.stringify({ realQ: 'real draft' }));

    // 9. Verify 390px mobile viewport on /demo has zero horizontal overflow!
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(await cdp.evalJs(`document.documentElement.scrollWidth > window.innerWidth`), false);

    // The table can overflow inside its own panel even if the page fits.
    const mobileAgents = await cdp.evalJs(`(() => {
      if (document.documentElement.lang === 'en') document.querySelector('#lang-top').click();
      document.getElementById('agents-side').click();
      const panel = document.querySelector('.agents-table').parentElement;
      const actions = [...panel.querySelectorAll('[data-revoke]')];
      return { fits: panel.scrollWidth <= panel.clientWidth, readable: actions.length > 0 &&
        actions.every(button => button.offsetHeight >= 44 && button.offsetHeight < 60 && button.offsetWidth >= 44) };
    })()`);
    assert.deepEqual(mobileAgents, { fits: true, readable: true });
    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
  });
});
