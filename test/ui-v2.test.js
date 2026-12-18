import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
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
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: 'ignore' });

  let wsUrl = null;
  for (let i = 0; i < 60; i += 1) {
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

describe('Batch 3C-2: Task Composer, Cmd+K palette, shortcuts sheet & responsive Board 2.0 E2E', () => {
  test('headless Chrome: full Board 2.0 E2E across 1280px dark/light and 390px mobile with 0 CSP errors', async (t) => {
    const chromeBin = findChrome();
    if (!chromeBin) {
      t.skip('Chrome binary not available');
      return;
    }

    const board = await startBoard();
    t.after(() => board.close());
    await board.project('backend');
    await board.project('web');
    const tokA = await board.addAgent('bot-alpha', { label: 'Alpha Coder', permissions: { v: 1, projects: ['backend', 'web'], actions: '*' } });
    await board.addAgent('bot-beta', { label: 'Beta Reviewer', permissions: { v: 1, projects: ['backend'], actions: '*' } });

    const richBody = [
      'API migration is ready for sign-off.',
      'Progress: 3/5 endpoints migrated',
      '| Endpoint | Status |',
      '| --- | --- |',
      '| /v2/cards | [done] verified |',
      '| /v2/tasks | [doing] soak test |',
      '```',
      'board cards backend',
      '```',
    ].join('\n');

    await board.act(tokA, 'write_card', {
      project: 'backend',
      key: 'ship-v2',
      base: null,
      title: 'Approve v2 rollout window',
      state: 'you',
      body: richBody,
      ask: 'Proceed with Friday release window?',
      suggest: 'Approve Friday 14:00 window',
      options: ['Approve Friday', 'Hold for Monday'],
    });
    await board.act(tokA, 'write_card', {
      project: 'web',
      key: 'dark-mode',
      base: null,
      title: 'Dark theme contrast pass',
      state: 'done',
      look: true,
      body: '[done] Verified WCAG contrast across all states.',
    });
    await board.act(tokA, 'write_card', {
      project: 'backend',
      key: 'queue-worker',
      base: null,
      title: 'Background worker retries',
      state: 'doing',
      steps: [
        { name: 'Schema migration', status: 'done' },
        { name: 'Retry loop', status: 'doing' },
        { name: 'Metrics', status: 'todo' },
      ],
      due_at: '2026-12-25T10:00:00Z',
    });

    const link = (await board.admin('POST', '/admin/login-links', {})).data.url;
    const cdp = await openCdp(chromeBin, tempDir('ui-v2-chrome'));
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

    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1280,
      height: 860,
      deviceScaleFactor: 2,
      mobile: false,
    });
    await cdp.send('Page.navigate', { url: link });

    for (let i = 0; i < 40; i += 1) {
      const ready = await cdp.evalJs(`Boolean(document.querySelector('[data-card="backend/ship-v2"]'))`);
      if (ready) break;
      await new Promise((r) => setTimeout(r, 100));
    }

    // 1. Verify rich structured body rendered and hydrateMeters set width="60%" under strict CSP!
    const desktopState = await cdp.evalJs(`(() => {
      const meter = document.querySelector('[data-card="backend/ship-v2"] [data-wb-pct="60"]');
      return {
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        meterWidth: meter ? meter.style.width : null,
        hasTable: Boolean(document.querySelector('[data-card="backend/ship-v2"] table.v-tbl')),
        hasCode: Boolean(document.querySelector('[data-card="backend/ship-v2"] .code pre code')),
        hasComposerBtn: Boolean(document.getElementById('compose-toggle')),
      };
    })()`);
    assert.equal(desktopState.overflowX, false);
    assert.equal(desktopState.meterWidth, '60%');
    assert.equal(desktopState.hasTable, true);
    assert.equal(desktopState.hasCode, true);
    assert.equal(desktopState.hasComposerBtn, true);

    // Optional screenshot capture in light & dark modes when BOARD_CAPTURE_DIR is set.
    const capDir = process.env.BOARD_CAPTURE_DIR;
    if (capDir) {
      fs.mkdirSync(capDir, { recursive: true });
      await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
      await cdp.evalJs(`document.documentElement.setAttribute('data-theme', 'light')`);
      await new Promise((r) => setTimeout(r, 350));
      const lightShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(capDir, 'board-desktop-light.png'), Buffer.from(lightShot.data, 'base64'));

      await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
      await cdp.evalJs(`document.documentElement.setAttribute('data-theme', 'dark')`);
      await new Promise((r) => setTimeout(r, 350));
      const darkShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(capDir, 'board-desktop-dark.png'), Buffer.from(darkShot.data, 'base64'));
    }

    // 2. Test Task Composer: open, pick 'backend' (2 eligible agents -> explicit select required!), dispatch task!
    await cdp.evalJs(`document.getElementById('compose-toggle').click()`);
    const composerCheck = await cdp.evalJs(`(() => {
      const panel = document.getElementById('compose-panel');
      const proj = document.getElementById('compose-project');
      proj.value = 'backend';
      proj.dispatchEvent(new Event('change'));
      const ag = document.getElementById('compose-agent');
      const optVals = [...ag.options].map((o) => o.value);
      return { open: !panel.hidden, optVals, initialAgent: ag.value };
    })()`);
    assert.equal(composerCheck.open, true);
    assert.equal(composerCheck.initialAgent, '');
    assert.deepEqual(composerCheck.optVals, ['', 'bot-alpha', 'bot-beta']);

    await cdp.evalJs(`(() => {
      const ag = document.getElementById('compose-agent');
      ag.value = 'bot-beta';
      ag.dispatchEvent(new Event('change'));
      const txt = document.getElementById('compose-text');
      txt.value = 'Please double check migration timings';
      txt.dispatchEvent(new Event('input'));
      document.getElementById('compose-form').requestSubmit();
    })()`);

    for (let i = 0; i < 40; i += 1) {
      const done = await cdp.evalJs(`document.getElementById('compose-panel').hidden && document.body.textContent.includes('Please double check migration timings')`);
      if (done) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(await cdp.evalJs(`document.body.textContent.includes('Please double check migration timings')`), true);

    // 3. Test Cmd+K palette & ? shortcuts sheet.
    await cdp.evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }))`);
    assert.equal(await cdp.evalJs(`document.getElementById('cmdk-dialog').open`), true);
    await cdp.evalJs(`(() => {
      const inp = document.getElementById('cmdk-input');
      inp.value = 'dark-mode';
      inp.dispatchEvent(new Event('input'));
    })()`);
    const cmdkCount = await cdp.evalJs(`document.querySelectorAll('#cmdk-list button').length`);
    assert.ok(cmdkCount >= 1);
    await cdp.evalJs(`document.querySelector('#cmdk-list button').click()`);
    assert.equal(await cdp.evalJs(`document.getElementById('cmdk-dialog').open`), false);
    assert.equal(await cdp.evalJs(`document.querySelector('[data-card="web/dark-mode"]').classList.contains('open')`), true);

    await cdp.evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: '?', shiftKey: true, bubbles: true }))`);
    assert.equal(await cdp.evalJs(`document.getElementById('shortcuts-dialog').open`), true);
    await cdp.evalJs(`document.getElementById('shortcuts-close').click()`);
    assert.equal(await cdp.evalJs(`document.getElementById('shortcuts-dialog').open`), false);

    // 4. Test inline Seen action on 'web/dark-mode' and inline option reply on 'backend/ship-v2'.
    await cdp.evalJs(`document.querySelector('[data-card="web/dark-mode"] .seen-btn').click()`);
    for (let i = 0; i < 40; i += 1) {
      const gone = await cdp.evalJs(`!document.querySelector('[data-section="look"] [data-card="web/dark-mode"]')`);
      if (gone) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(await cdp.evalJs(`!document.querySelector('[data-section="look"] [data-card="web/dark-mode"]')`), true);

    // Switch back to All Focus and reply to backend/ship-v2 via option pill.
    await cdp.evalJs(`document.querySelector('#plist .pj').click()`);
    await cdp.evalJs(`document.querySelector('[data-card="backend/ship-v2"] .opt-first').click()`);
    for (let i = 0; i < 40; i += 1) {
      const moved = await cdp.evalJs(`Boolean(document.querySelector('[data-section="waiting"] [data-card="backend/ship-v2"]'))`);
      if (moved) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(await cdp.evalJs(`Boolean(document.querySelector('[data-section="waiting"] [data-card="backend/ship-v2"]'))`), true);

    // 5. Verify mobile 390px dark viewport has zero horizontal overflow!
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 390,
      height: 844,
      deviceScaleFactor: 2,
      mobile: true,
    });
    await cdp.evalJs(`document.documentElement.setAttribute('data-theme', 'dark')`);
    await new Promise((r) => setTimeout(r, 120));
    const mobileOverflow = await cdp.evalJs(`document.documentElement.scrollWidth > window.innerWidth`);
    assert.equal(mobileOverflow, false);
    if (capDir) {
      const mobShot = await cdp.send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(capDir, 'board-mobile-dark.png'), Buffer.from(mobShot.data, 'base64'));
    }

    assert.deepEqual(pageErrors, []);
    assert.deepEqual(consoleErrors, []);
  });
});
