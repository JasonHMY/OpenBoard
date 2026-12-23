import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import https from 'node:https';
import path from 'node:path';
import { describe, test } from 'node:test';
import { loadConfig } from '../src/config.js';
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

function makeSelfSignedCert(dir) {
  const keyPath = path.join(dir, 'key.pem');
  const certPath = path.join(dir, 'cert.pem');
  execFileSync('openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes',
    '-keyout', keyPath, '-out', certPath,
    '-days', '1', '-subj', '/CN=127.0.0.1',
    '-addext', 'subjectAltName=IP:127.0.0.1',
  ], { stdio: 'ignore' });
  return { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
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
    '--ignore-certificate-errors',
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
    if (res.exceptionDetails) throw new Error(res.exceptionDetails.text || 'JS error');
    return res.result?.value;
  };
  const close = async () => {
    try { ws.close(); } catch { /* ignore */ }
    proc.kill('SIGKILL');
    await new Promise((r) => proc.once('exit', r));
  };
  return { send, on, evalJs, close };
}

describe('Batch 3C-1: Preview Drawer allowlist, dynamic frame-src CSP & sandbox isolation', () => {
  test('loadConfig strictly validates BOARD_PREVIEW_ORIGINS', () => {
    const base = {
      DATABASE_URL: 'postgres://board:pw@127.0.0.1:5432/board',
      BOARD_ADMIN_KEY: 'a'.repeat(32),
      BOARD_PUBLIC_URL: 'https://board.example.com',
    };
    assert.deepEqual(loadConfig(base).previewOrigins, []);
    assert.deepEqual(
      loadConfig({ ...base, BOARD_PREVIEW_ORIGINS: ' https://preview.example.com:8443 , https://docs.example.com ' }).previewOrigins,
      ['https://preview.example.com:8443', 'https://docs.example.com'],
    );
    // Reject http, wildcards, percent-encoded wildcards/semicolons, paths, query, fragments, credentials, and board's own origin.
    assert.throws(() => loadConfig({ ...base, BOARD_PREVIEW_ORIGINS: 'http://preview.example.com' }), /https/i);
    assert.throws(() => loadConfig({ ...base, BOARD_PREVIEW_ORIGINS: 'https://*.example.com' }), /invalid|wildcard/i);
    assert.throws(() => loadConfig({ ...base, BOARD_PREVIEW_ORIGINS: 'https://%2a.example.com' }), /invalid|encoded|wildcard/i);
    assert.throws(() => loadConfig({ ...base, BOARD_PREVIEW_ORIGINS: 'https://preview.example.com%3bscript-src' }), /invalid|encoded|wildcard/i);
    assert.throws(() => loadConfig({ ...base, BOARD_PREVIEW_ORIGINS: 'https://preview.example.com/sub' }), /path|origin/i);
    assert.throws(() => loadConfig({ ...base, BOARD_PREVIEW_ORIGINS: 'https://preview.example.com?' }), /query|origin/i);
    assert.throws(() => loadConfig({ ...base, BOARD_PREVIEW_ORIGINS: 'https://preview.example.com#' }), /fragment|origin/i);
    assert.throws(() => loadConfig({ ...base, BOARD_PREVIEW_ORIGINS: 'https://board.example.com' }), /own origin/i);

    // Secrets/tokens pasted into BOARD_PREVIEW_ORIGINS MUST NEVER be echoed in thrown errors!
    const passCanary = `canary_pass_${'9'.repeat(6)}`;
    const tokCanary = `canary_tok_${'8'.repeat(6)}`;
    const injCanary = `canary_inj_${'7'.repeat(6)}`;
    const secretCases = [
      [['https://admin', ':', passCanary, '@preview.example.com'].join(''), passCanary],
      [`https://preview.example.com?t=${tokCanary}`, tokCanary],
      [`https://preview.example.com;${injCanary}`, injCanary],
    ];
    for (const [badVal, canary] of secretCases) {
      let errMsg = '';
      try {
        loadConfig({ ...base, BOARD_PREVIEW_ORIGINS: badVal });
      } catch (e) {
        errMsg = e.message;
      }
      assert.ok(errMsg.length > 0, `expected loadConfig to reject ${badVal}`);
      assert.equal(errMsg.includes(canary), false, `error echoed secret canary: ${errMsg}`);
    }
  });

  test('server defaults to frame-src none and emits exact allowlisted frame-src + preview_origins when configured', async (t) => {
    const bDefault = await startBoard();
    t.after(() => bDefault.close());
    const r0 = await fetch(`${bDefault.base}/`);
    const csp0 = r0.headers.get('content-security-policy') || '';
    assert.match(csp0, /frame-src 'none'/);
    assert.doesNotMatch(csp0, /unsafe-inline/);

    const bAllow = await startBoard({ BOARD_PREVIEW_ORIGINS: 'https://preview.example.com:8443' });
    t.after(() => bAllow.close());
    const r1 = await fetch(`${bAllow.base}/`);
    const csp1 = r1.headers.get('content-security-policy') || '';
    assert.match(csp1, /frame-src https:\/\/preview\.example\.com:8443(?:;|$)/);
    assert.doesNotMatch(csp1, /unsafe-inline/);
    const owner = await bAllow.owner();
    const st = await owner('GET', '/owner/state');
    assert.deepEqual(st.data.preview_origins, ['https://preview.example.com:8443']);
  });

  test('headless Chrome: preview drawer opens allowlisted HTTPS page with sandbox="allow-scripts", isolates localStorage, and has 0 CSP errors', async (t) => {
    const chromeBin = findChrome();
    if (!chromeBin) {
      t.skip('Chrome binary not available');
      return;
    }

    const certDir = tempDir('pv-cert');
    const creds = makeSelfSignedCert(certDir);
    let pvRequests = 0;
    const pvServer = https.createServer(creds, (req, res) => {
      pvRequests += 1;
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      res.end(`<!doctype html><html><body><h1 id="pv-ok">Preview Ready</h1><script>
        let storageBlocked = false;
        let parentBlocked = false;
        try { window.localStorage.getItem('wb-session'); } catch (e) { storageBlocked = true; }
        try { void window.parent.document.title; } catch (e) { parentBlocked = true; }
        window.parent.postMessage({ type: 'pv-probe', origin: String(window.origin), storageBlocked, parentBlocked }, '*');
      </script></body></html>`);
    });
    await new Promise((r) => pvServer.listen(0, '127.0.0.1', r));
    const pvPort = pvServer.address().port;
    t.after(() => new Promise((r) => pvServer.close(r)));

    const pvOrigin = `https://127.0.0.1:${pvPort}`;
    const pvUrl = `${pvOrigin}/demo/index.html`;
    const board = await startBoard({ BOARD_PREVIEW_ORIGINS: pvOrigin });
    t.after(() => board.close());
    await board.project('app');
    const tok = await board.addAgent('bot-pv');
    await board.act(tok, 'write_card', {
      project: 'app',
      key: 'c-pv',
      base: null,
      title: 'Card with preview',
      state: 'done',
      look: true,
      body: 'Progress: 2/2 ready',
      preview_url: pvUrl,
    });
    await board.act(tok, 'write_card', {
      project: 'app',
      key: 'c-ext',
      base: null,
      title: 'Card with non-allowlisted link',
      state: 'doing',
      preview_url: 'https://other.example.com/report',
    });

    const link = (await board.admin('POST', '/admin/login-links', {})).data.url;
    const cdp = await openCdp(chromeBin, tempDir('pv-chrome'));
    t.after(() => cdp.close());

    const consoleErrors = [];
    const pageErrors = [];
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    cdp.on('Runtime.exceptionThrown', (p) => pageErrors.push(p.exceptionDetails?.text || 'exception'));
    cdp.on('Log.entryAdded', (p) => {
      if (p.entry?.level === 'error' || /content security policy/i.test(p.entry?.text || '')) {
        consoleErrors.push(p.entry.text);
      }
    });
    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') consoleErrors.push(p.args?.map((a) => a.value || a.description).join(' '));
    });

    await cdp.send('Page.navigate', { url: link });
    for (let i = 0; i < 40; i += 1) {
      const ready = await cdp.evalJs(`Boolean(document.querySelector('[data-card="app/c-pv"]'))`);
      if (ready) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    // Install probe listener for sandboxed iframe message.
    await cdp.evalJs(`
      window.__pvProbe = null;
      window.addEventListener('message', (ev) => {
        if (ev.data && ev.data.type === 'pv-probe') window.__pvProbe = ev.data;
      });
    `);

    // Allowlisted card has in-app preview button; non-allowlisted card only renders external link.
    const checkButtons = await cdp.evalJs(`({
      pvBtn: Boolean(document.querySelector('[data-card="app/c-pv"] [data-preview-open]')),
      extBtn: Boolean(document.querySelector('[data-card="app/c-ext"] [data-preview-open]')),
      extLink: document.querySelector('[data-card="app/c-ext"] a[data-preview-ext]')?.getAttribute('href') || null,
    })`);
    assert.equal(checkButtons.pvBtn, true);
    assert.equal(checkButtons.extBtn, false);
    assert.equal(checkButtons.extLink, 'https://other.example.com/report');

    // Open preview drawer and wait for sandboxed iframe probe.
    await cdp.evalJs(`document.querySelector('[data-card="app/c-pv"] [data-preview-open]').click()`);
    let probe = null;
    for (let i = 0; i < 40; i += 1) {
      probe = await cdp.evalJs('window.__pvProbe');
      if (probe) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.ok(probe, 'preview iframe script did not execute');
    assert.equal(probe.origin, 'null');
    assert.equal(probe.storageBlocked, true);
    assert.equal(probe.parentBlocked, true);

    const frameMeta = await cdp.evalJs(`(() => {
      const drw = document.getElementById('pv-drawer');
      const stage = document.querySelector('[data-ds-drawer-stage]');
      const fixedInsideStage = stage
        ? [...stage.querySelectorAll('*')].filter((el) => getComputedStyle(el).position === 'fixed').length
        : -1;
      return {
        tagName: drw.tagName,
        isDsDrawer: drw.classList.contains('ds-drawer'),
        drawerOpen: drw.open,
        sandbox: document.getElementById('pv-frame').getAttribute('sandbox'),
        referrerPolicy: document.getElementById('pv-frame').getAttribute('referrerpolicy'),
        outsideMain: !document.getElementById('main').contains(drw),
        stageExists: Boolean(stage),
        stageNotBody: Boolean(stage && stage !== document.body && !stage.classList.contains('ds-page')),
        fixedInsideStage,
      };
    })()`);
    assert.equal(frameMeta.tagName, 'DIALOG');
    assert.equal(frameMeta.isDsDrawer, true);
    assert.equal(frameMeta.drawerOpen, true);
    assert.equal(frameMeta.sandbox, 'allow-scripts');
    assert.equal(frameMeta.referrerPolicy, 'no-referrer');
    assert.equal(frameMeta.outsideMain, true);
    assert.equal(frameMeta.stageExists, true);
    assert.equal(frameMeta.stageNotBody, true);
    assert.equal(frameMeta.fixedInsideStage, 0);
    assert.equal(pvRequests, 1);

    // Handle pointerdown shields iframe pointer-events so fast drags across the iframe boundary stay captured.
    const handleDragCheck = await cdp.evalJs(`(() => {
      const handle = document.querySelector('#pv-drawer [data-ds-drawer-handle]');
      const frame = document.getElementById('pv-frame');
      handle.dispatchEvent(new PointerEvent('pointerdown', { button: 0, pointerId: 1, clientX: 500, clientY: 200, bubbles: true }));
      const during = getComputedStyle(frame).pointerEvents;
      window.dispatchEvent(new PointerEvent('pointerup', { button: 0, pointerId: 1, bubbles: true }));
      const after = getComputedStyle(frame).pointerEvents;
      return { during, after };
    })()`);
    assert.equal(handleDragCheck.during, 'none');
    assert.notEqual(handleDragCheck.after, 'none');

    // Triggering a board re-render (e.g. toggling theme) must NOT reload the preview iframe!
    await cdp.evalJs(`document.getElementById('theme-side').click()`);
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(pvRequests, 1);

    // Closing drawer resets iframe to about:blank, releases stage transform, and restores focus to trigger button.
    await cdp.evalJs(`document.getElementById('pv-close').click()`);
    let stageTransform = '';
    for (let i = 0; i < 25; i += 1) {
      stageTransform = await cdp.evalJs(`getComputedStyle(document.querySelector('[data-ds-drawer-stage]')).transform`);
      if (stageTransform === 'none') break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const closedMeta = await cdp.evalJs(`(() => {
      const drw = document.getElementById('pv-drawer');
      const stage = document.querySelector('[data-ds-drawer-stage]');
      return {
        open: drw.open,
        src: document.getElementById('pv-frame').getAttribute('src'),
        stageTransform: getComputedStyle(stage).transform,
        focusOnTrigger: Boolean(document.activeElement?.matches?.('[data-preview-open]')),
      };
    })()`);
    assert.equal(closedMeta.open, false);
    assert.equal(closedMeta.src, 'about:blank');
    assert.equal(closedMeta.stageTransform, 'none');
    assert.equal(closedMeta.focusOnTrigger, true);

    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
  });
});
