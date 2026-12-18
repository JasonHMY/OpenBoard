import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { describe, test } from 'node:test';
import { freePort, startBoard, tempDir } from './helpers.js';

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
  const port = await freePort();
  const proc = spawn(chromeBin, [
    '--headless=new',
    ...(process.env.CI ? ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'] : []),
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: 'ignore' });

  let wsUrl = null;
  for (let i = 0; i < 200; i += 1) {
    try {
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
  test('enforces strict CSP and framing isolation across /, /login, /demo, and /demo-preview.html', async (t) => {
    const bDefault = await startBoard();
    t.after(() => bDefault.close());

    // Default config: / and /login stay frame-src 'none' & DENY; /demo has frame-src 'self' & DENY; /demo-preview.html has SAMEORIGIN & frame-ancestors 'self'.
    for (const rPath of ['/', '/login']) {
      const res = await fetch(`${bDefault.base}${rPath}`);
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('x-frame-options'), 'DENY');
      const csp = res.headers.get('content-security-policy') || '';
      assert.match(csp, /frame-src 'none'/);
      assert.match(csp, /frame-ancestors 'none'/);
      assert.doesNotMatch(csp, /unsafe-inline/);
    }

    const demoRes = await fetch(`${bDefault.base}/demo`);
    assert.equal(demoRes.status, 200);
    assert.equal(demoRes.headers.get('cache-control'), 'no-store');
    assert.equal(demoRes.headers.get('x-frame-options'), 'DENY');
    const demoCsp = demoRes.headers.get('content-security-policy') || '';
    assert.match(demoCsp, /style-src 'self' 'nonce-[A-Za-z0-9_-]{22,}'/);
    assert.match(demoCsp, /script-src 'self';/);
    assert.match(demoCsp, /frame-src 'self'/);
    assert.match(demoCsp, /frame-ancestors 'none'/);
    assert.doesNotMatch(demoCsp, /unsafe-inline/);

    const pvRes = await fetch(`${bDefault.base}/demo-preview.html`);
    assert.equal(pvRes.status, 200);
    assert.equal(pvRes.headers.get('x-frame-options'), 'SAMEORIGIN');
    const pvCsp = pvRes.headers.get('content-security-policy') || '';
    assert.match(pvCsp, /frame-ancestors 'self'/);
    assert.match(pvCsp, /style-src 'self'/);
    assert.match(pvCsp, /script-src 'self'/);
    assert.match(pvCsp, /connect-src 'none'/);
    assert.doesNotMatch(pvCsp, /unsafe-inline/);

    // Configured BOARD_PREVIEW_ORIGINS: / keeps configured origin, /demo stays strictly 'self'.
    const bAllow = await startBoard({ BOARD_PREVIEW_ORIGINS: 'https://preview.example.com' });
    t.after(() => bAllow.close());
    const rootAllowCsp = (await fetch(`${bAllow.base}/`)).headers.get('content-security-policy') || '';
    assert.match(rootAllowCsp, /frame-src https:\/\/preview\.example\.com(?:;|$)/);
    const demoAllowCsp = (await fetch(`${bAllow.base}/demo`)).headers.get('content-security-policy') || '';
    assert.match(demoAllowCsp, /frame-src 'self'(?:;|$)/);
  });

  test('headless Chrome: full /demo workflow with zero real-session reads, zero real-storage writes, zero /owner fetches, and clean Reset', async (t) => {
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

    // 1. Navigate to unauthenticated / first: verify sign-in box shows Demo entry link and seed REAL owner localStorage!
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

    // Inject preload script BEFORE navigating to /demo to spy on Storage & fetch!
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
      source: `(() => {
        window.__realSessionReads = 0;
        window.__realStorageWrites = [];
        window.__apiFetches = [];
        const origGet = Storage.prototype.getItem;
        const origSet = Storage.prototype.setItem;
        const origRem = Storage.prototype.removeItem;
        Storage.prototype.getItem = function(k) {
          if (k === 'wb-session' || k === 'wb-reply-drafts') window.__realSessionReads += 1;
          return origGet.call(this, k);
        };
        Storage.prototype.setItem = function(k, v) {
          if (!String(k).startsWith('wb-demo-')) window.__realStorageWrites.push('set:' + k);
          return origSet.call(this, k, v);
        };
        Storage.prototype.removeItem = function(k) {
          if (!String(k).startsWith('wb-demo-')) window.__realStorageWrites.push('rem:' + k);
          return origRem.call(this, k);
        };
        const origFetch = window.fetch.bind(window);
        window.fetch = function(url, init) {
          const s = String(url);
          if (s.includes('/owner/') || s.includes('/admin/') || s.includes('/api/')) {
            window.__apiFetches.push(s);
          }
          return origFetch(url, init);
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
      realSessionReads: window.__realSessionReads,
      realStorageWrites: window.__realStorageWrites,
      apiFetches: window.__apiFetches,
    })`);
    assert.equal(bootState.demoBadgeVisible, true);
    assert.equal(bootState.hasNeedsYou, true);
    assert.equal(bootState.hasPreviewBtn, true);
    assert.equal(bootState.overflowX, false);
    assert.equal(bootState.realSessionReads, 0);
    assert.deepEqual(bootState.realStorageWrites, []);
    assert.deepEqual(bootState.apiFetches, []);

    // 2. Preview drawer opens /demo-preview.html inside sandboxed Top Layer <dialog class="ds-drawer"> with 0 CSP errors!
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

    // 3. Decision confirm -> Undo -> re-confirm + Seen!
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

    // 4. Task Composer dispatch -> Retry -> Cancel in memory!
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
    await cdp.evalJs(`(() => {
      const row = [...document.querySelectorAll('.q-item')].find((el) => el.textContent.includes('Demo dispatched task item'));
      row?.querySelector('.ghost-btn')?.click();
    })()`);
    await new Promise((r) => setTimeout(r, 180));
    await cdp.evalJs(`(() => {
      const row = [...document.querySelectorAll('.q-item')].find((el) => el.textContent.includes('Demo dispatched task item'));
      row?.querySelector('.danger-btn')?.click();
    })()`);
    for (let i = 0; i < 30; i += 1) {
      if (await cdp.evalJs(`!document.body.textContent.includes('Demo dispatched task item')`)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(await cdp.evalJs(`!document.body.textContent.includes('Demo dispatched task item')`), true);

    // 5. Manage projects: add, update, reorder!
    await cdp.evalJs(`(() => {
      document.getElementById('manage-projects').click();
      document.getElementById('proj-new-slug').value = 'demo-added';
      document.getElementById('proj-new-display').value = 'Demo Added';
      document.getElementById('projects-add-form').requestSubmit();
    })()`);
    for (let i = 0; i < 30; i += 1) {
      if (await cdp.evalJs(`document.body.textContent.includes('Demo Added')`)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(await cdp.evalJs(`document.body.textContent.includes('Demo Added')`), true);
    // Reorder first project down and update display name, then leave uncommitted draft in add form to verify Reset clears it!
    await cdp.evalJs(`(() => {
      const firstRow = document.querySelector('#projects-list .proj-edit-row');
      firstRow.querySelectorAll('button').forEach((b) => { if (b.textContent === 'Down') b.click(); });
    })()`);
    await new Promise((r) => setTimeout(r, 150));
    await cdp.evalJs(`(() => {
      const firstRow = document.querySelector('#projects-list .proj-edit-row');
      const inp = firstRow.querySelector('input[type="text"]');
      inp.value = 'Renamed Demo Proj';
      firstRow.querySelector('.pri-btn').click();
    })()`);
    await new Promise((r) => setTimeout(r, 150));
    await cdp.evalJs(`(() => {
      document.getElementById('proj-new-slug').value = 'uncommitted-draft';
      document.getElementById('proj-new-display').value = 'Uncommitted Display';
      document.getElementById('projects-close').click();
    })()`);

    // 6. Activity pagination (>100 entries -> Load more -> zero duplicates, total >= 105)!
    await cdp.evalJs(`document.querySelector('#vlist [data-nav-key="view:activity"]').click()`);
    for (let i = 0; i < 30; i += 1) {
      if (await cdp.evalJs(`document.querySelectorAll('table.data-tbl tbody tr').length === 100`)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(await cdp.evalJs(`document.querySelectorAll('table.data-tbl tbody tr').length`), 100);
    await cdp.evalJs(`document.querySelector('#main .ghost-btn').click()`);
    for (let i = 0; i < 30; i += 1) {
      if (await cdp.evalJs(`document.querySelectorAll('table.data-tbl tbody tr').length > 100`)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const auditAfterMore = await cdp.evalJs(`(() => {
      const rows = [...document.querySelectorAll('table.data-tbl tbody tr')].map((tr) => tr.textContent);
      return { total: rows.length, hasLoadMore: Boolean(document.querySelector('#main .ghost-btn')) };
    })()`);
    assert.ok(auditAfterMore.total >= 105, `expected >= 105 audit rows, got ${auditAfterMore.total}`);
    assert.equal(auditAfterMore.hasLoadMore, false);

    // 7. Theme + Language toggle + Cmd+K + Reset mid-Undo-countdown (must clear pending undo, drafts, and uncommitted project form!)
    await cdp.evalJs(`document.querySelector('#plist [data-nav-key="proj:__all__"]').click()`);
    await cdp.evalJs(`document.getElementById('theme-side').click()`);
    await cdp.evalJs(`document.getElementById('lang-side').click()`);
    await cdp.evalJs(`document.getElementById('lang-side').click()`);
    await cdp.evalJs(`document.querySelector('[data-card="api-server/oauth-rollout"] .opt-first').click()`);
    await new Promise((r) => setTimeout(r, 50));
    // Trigger synthetic pagehide (must fire ZERO network requests) then click Reset while Undo toast is live!
    await cdp.evalJs(`window.dispatchEvent(new Event('pagehide'))`);
    await cdp.evalJs(`document.getElementById('logout-side').click()`);
    for (let i = 0; i < 30; i += 1) {
      const back = await cdp.evalJs(`Boolean(document.querySelector('[data-section="you"] [data-card="api-server/oauth-rollout"]')) && Boolean(document.querySelector('[data-section="look"] [data-card="web-app/release-report"]'))`);
      if (back) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const afterReset = await cdp.evalJs(`(() => {
      document.getElementById('manage-projects').click();
      const slugDraft = document.getElementById('proj-new-slug').value;
      const dispDraft = document.getElementById('proj-new-display').value;
      document.getElementById('projects-close').click();
      return {
        hasNeedsYou: Boolean(document.querySelector('[data-section="you"] [data-card="api-server/oauth-rollout"]')),
        hasLook: Boolean(document.querySelector('[data-section="look"] [data-card="web-app/release-report"]')),
        addedGone: !document.body.textContent.includes('Demo Added'),
        undoToasts: document.querySelectorAll('.ds-toast-stack__action').length,
        slugDraft,
        dispDraft,
        realSessionReads: window.__realSessionReads,
        realStorageWrites: window.__realStorageWrites,
        apiFetches: window.__apiFetches,
      };
    })()`);
    assert.equal(afterReset.hasNeedsYou, true);
    assert.equal(afterReset.hasLook, true);
    assert.equal(afterReset.addedGone, true);
    assert.equal(afterReset.undoToasts, 0);
    assert.equal(afterReset.slugDraft, '');
    assert.equal(afterReset.dispDraft, '');
    assert.equal(afterReset.realSessionReads, 0);
    assert.deepEqual(afterReset.realStorageWrites, []);
    assert.deepEqual(afterReset.apiFetches, []);

    // Verify pre-seeded real localStorage / sessionStorage keys are 100% untouched!
    const realStorageIntact = await cdp.evalJs(`({
      session: localStorage.getItem('wb-session'),
      proj: localStorage.getItem('wb-project'),
      tab: localStorage.getItem('wb-tab'),
      theme: localStorage.getItem('wb-theme'),
      lang: localStorage.getItem('wb-lang'),
      folded: localStorage.getItem('wb-side-folded'),
      drafts: sessionStorage.getItem('wb-reply-drafts'),
    })`);
    assert.equal(realStorageIntact.session, 'wbs_REAL_SECRET_SENTINEL_DO_NOT_READ');
    assert.equal(realStorageIntact.proj, 'real-prod-proj');
    assert.equal(realStorageIntact.tab, 'agents');
    assert.equal(realStorageIntact.theme, 'dark');
    assert.equal(realStorageIntact.lang, 'zh');
    assert.equal(realStorageIntact.folded, '1');
    assert.equal(realStorageIntact.drafts, JSON.stringify({ realQ: 'real draft' }));

    // 8. Verify 390px mobile viewport on /demo has zero horizontal overflow!
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(await cdp.evalJs(`document.documentElement.scrollWidth > window.innerWidth`), false);

    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
  });
});
