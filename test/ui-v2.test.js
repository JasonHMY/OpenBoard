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

describe('Batch 3C-2: Task Composer, Cmd+K palette, shortcuts sheet & responsive OpenBoard E2E', () => {
  test('headless Chrome: full OpenBoard E2E across 1280px dark/light and 390px mobile with 0 CSP errors', async (t) => {
    const chromeBin = findChrome();
    if (!chromeBin) {
      t.skip('Chrome binary not available');
      return;
    }

    const board = await startBoard();
    t.after(() => board.close());
    await board.project('backend');
    await board.project('web');
    await board.project('empty-proj');
    await board.project('hidden-proj');
    const owner = await board.owner();
    await owner('POST', '/owner/projects', { action: 'update', name: 'hidden-proj', hidden: true });
    const tokA = await board.addAgent('bot-alpha', { label: 'Alpha Coder', permissions: { v: 1, projects: ['backend', 'web', 'hidden-proj'], actions: '*' } });
    await board.addAgent('bot-beta', { label: 'Beta Reviewer', permissions: { v: 1, projects: ['backend'], actions: '*' } });
    await board.act(tokA, 'write_card', { project: 'hidden-proj', key: 'secret-card', base: null, title: 'Hidden Secret Card', state: 'doing' });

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
      due_at: '2026-01-01T00:00:00Z',
    });
    await board.act(tokA, 'write_card', {
      project: 'backend',
      key: 'blocked-deploy',
      base: null,
      title: 'Blocked canary rollback',
      state: 'stopped',
      due_at: '2026-01-01T00:00:00Z',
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
        title: document.title,
        brandName: document.getElementById('brand-name')?.textContent,
        overflowX: document.documentElement.scrollWidth > window.innerWidth,
        meterWidth: meter ? meter.style.width : null,
        hasTable: Boolean(document.querySelector('[data-card="backend/ship-v2"] table.v-tbl')),
        hasCode: Boolean(document.querySelector('[data-card="backend/ship-v2"] .code pre code')),
        hasComposerBtn: Boolean(document.getElementById('compose-toggle')),
      };
    })()`);
    assert.equal(desktopState.title, 'OpenBoard');
    assert.equal(desktopState.brandName, 'OpenBoard');
    assert.equal(desktopState.overflowX, false);
    assert.equal(desktopState.meterWidth, '60%');
    assert.equal(desktopState.hasTable, true);
    assert.equal(desktopState.hasCode, true);
    assert.equal(desktopState.hasComposerBtn, true);

    // 1b. Verify offline ds.js motion kernel, NumberFlow Shadow DOM CSP nonce stylesheet, and auto/manual theme contrast.
    const dsAndThemeCheck = await cdp.evalJs(`(() => {
      const parseColor = (str) => {
        const s = String(str || '').trim();
        const srgb = /^color\\(srgb\\s+([\\d.]+)\\s+([\\d.]+)\\s+([\\d.]+)(?:\\s*\\/\\s*([\\d.]+))?\\)$/.exec(s);
        if (srgb) {
          return {
            r: Number(srgb[1]) * 255,
            g: Number(srgb[2]) * 255,
            b: Number(srgb[3]) * 255,
            a: srgb[4] !== undefined ? Number(srgb[4]) : 1,
          };
        }
        const m = /^rgba?\\(([^)]+)\\)$/.exec(s);
        if (!m) throw new Error('Unsupported computed color: ' + s);
        const p = m[1].split(/[,/\\s]+/).filter(Boolean).map(Number);
        return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
      };
      const blend = (fg, bg) => ({
        r: fg.r * fg.a + bg.r * (1 - fg.a),
        g: fg.g * fg.a + bg.g * (1 - fg.a),
        b: fg.b * fg.a + bg.b * (1 - fg.a),
      });
      const lum = ({ r, g, b }) => {
        const c = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
        return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
      };
      const contrast = (a, b) => {
        const la = lum(a);
        const lb = lum(b);
        return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
      };

      const nonce = document.querySelector('meta[name="csp-nonce"]')?.getAttribute('content') || '';
      const host = document.createElement('span');
      document.body.append(host);
      const flow = window.ds.numberFlow(host, 42, { nonce });
      const nf = flow?.el;
      const sr = nf?.shadowRoot;
      const styleEl = sr?.querySelector('style');
      const initSheetCount = sr?.styleSheets?.length ?? 0;
      const initRulesCount = initSheetCount ? sr.styleSheets[0].cssRules.length : 0;
      const styleNonceMatch = Boolean(nonce && styleEl && styleEl.nonce === nonce);
      flow.update(43);
      const updatedVal = nf?.value;
      const afterSheetCount = sr?.styleSheets?.length ?? 0;
      const afterRulesCount = afterSheetCount ? sr.styleSheets[0].cssRules.length : 0;
      flow.destroy();
      host.remove();

      // Measure computed contrast on .pri-btn and .badge.ok over --card in current light mode.
      const cardProbe = document.createElement('div');
      cardProbe.className = 'panel';
      const badgeOk = document.createElement('span');
      badgeOk.className = 'badge ok';
      badgeOk.textContent = 'active';
      cardProbe.append(badgeOk);
      document.body.append(cardProbe);
      const cardBg = parseColor(getComputedStyle(cardProbe).backgroundColor);
      const badgeBg = blend(parseColor(getComputedStyle(badgeOk).backgroundColor), cardBg);
      const badgeFg = parseColor(getComputedStyle(badgeOk).color);
      const badgeOkContrast = contrast(badgeFg, badgeBg);
      const priBtn = document.querySelector('.pri-btn');
      const priContrast = contrast(
        parseColor(getComputedStyle(priBtn).color),
        parseColor(getComputedStyle(priBtn).backgroundColor),
      );
      cardProbe.remove();

      return {
        hasDs: Boolean(window.ds && typeof window.ds.flip === 'function' && typeof window.ds.numberFlow === 'function'),
        hasKernel: Boolean(window.ds?.motionKernel?.()),
        styleNonceMatch,
        initSheetCount,
        initRulesCount,
        updatedVal,
        afterSheetCount,
        afterRulesCount,
        badgeOkContrast,
        priContrast,
      };
    })()`);
    assert.equal(dsAndThemeCheck.hasDs, true);
    assert.equal(dsAndThemeCheck.hasKernel, true);
    assert.equal(dsAndThemeCheck.styleNonceMatch, true);
    assert.ok(dsAndThemeCheck.initSheetCount >= 1);
    assert.ok(dsAndThemeCheck.initRulesCount > 0);
    assert.equal(dsAndThemeCheck.updatedVal, 43);
    assert.ok(dsAndThemeCheck.afterSheetCount >= 1);
    assert.ok(dsAndThemeCheck.afterRulesCount > 0);
    assert.ok(dsAndThemeCheck.badgeOkContrast >= 4.5, `expected .badge.ok contrast >= 4.5, got ${dsAndThemeCheck.badgeOkContrast}`);
    assert.ok(dsAndThemeCheck.priContrast >= 4.5, `expected .pri-btn contrast >= 4.5, got ${dsAndThemeCheck.priContrast}`);

    // Verify auto light, auto dark, OS-dark + manual light, and OS-light + manual dark
    // including real rendered overdue chips on tinted you/stopped cards and .pri-btn / .badge.ok contrast >= 4.5.
    const measureThemeContrast = async () => cdp.evalJs(`(() => {
      const parseColor = (str) => {
        const s = String(str || '').trim();
        const srgb = /^color\\(srgb\\s+([\\d.]+)\\s+([\\d.]+)\\s+([\\d.]+)(?:\\s*\\/\\s*([\\d.]+))?\\)$/.exec(s);
        if (srgb) {
          return {
            r: Number(srgb[1]) * 255,
            g: Number(srgb[2]) * 255,
            b: Number(srgb[3]) * 255,
            a: srgb[4] !== undefined ? Number(srgb[4]) : 1,
          };
        }
        const m = /^rgba?\\(([^)]+)\\)$/.exec(s);
        if (!m) throw new Error('Unsupported computed color: ' + s);
        const p = m[1].split(/[,/\\s]+/).filter(Boolean).map(Number);
        return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
      };
      const blend = (fg, bg) => ({
        r: fg.r * fg.a + bg.r * (1 - fg.a),
        g: fg.g * fg.a + bg.g * (1 - fg.a),
        b: fg.b * fg.a + bg.b * (1 - fg.a),
        a: 1,
      });
      const effectiveBg = (el) => {
        const layers = [];
        for (let cur = el; cur && cur.nodeType === 1; cur = cur.parentElement) {
          const c = parseColor(getComputedStyle(cur).backgroundColor);
          if (c.a > 0) layers.push(c);
          if (c.a >= 1) break;
        }
        let acc = { r: 255, g: 255, b: 255, a: 1 };
        for (let i = layers.length - 1; i >= 0; i -= 1) acc = blend(layers[i], acc);
        return acc;
      };
      const lum = ({ r, g, b }) => {
        const c = (v) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
        return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
      };
      const contrast = (el) => {
        const bg = effectiveBg(el);
        const fg = blend(parseColor(getComputedStyle(el).color), bg);
        const la = lum(fg);
        const lb = lum(bg);
        return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
      };
      const youChip = document.querySelector('[data-card="backend/ship-v2"] .due-chip.overdue');
      const stopChip = document.querySelector('[data-card="backend/blocked-deploy"] .due-chip.overdue');
      const priBtn = document.querySelector('.pri-btn');
      return {
        bg: getComputedStyle(document.body).backgroundColor,
        color: getComputedStyle(document.body).color,
        card: getComputedStyle(document.querySelector('.calm-list')).backgroundColor,
        youOverdueContrast: youChip ? contrast(youChip) : 0,
        stopOverdueContrast: stopChip ? contrast(stopChip) : 0,
        priContrast: priBtn ? contrast(priBtn) : 0,
      };
    })()`);

    await cdp.evalJs(`document.documentElement.removeAttribute('data-theme')`);
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    const autoLight = await measureThemeContrast();
    assert.equal(autoLight.bg, 'rgb(242, 242, 247)');
    assert.equal(autoLight.color, 'rgb(0, 0, 0)');
    assert.ok(autoLight.youOverdueContrast >= 4.5, `autoLight you overdue ${autoLight.youOverdueContrast}`);
    assert.ok(autoLight.stopOverdueContrast >= 4.5, `autoLight stop overdue ${autoLight.stopOverdueContrast}`);
    assert.ok(autoLight.priContrast >= 4.5, `autoLight pri ${autoLight.priContrast}`);

    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'dark' }] });
    const autoDark = await measureThemeContrast();
    assert.equal(autoDark.bg, 'rgb(0, 0, 0)');
    assert.equal(autoDark.color, 'rgb(255, 255, 255)');
    assert.ok(autoDark.youOverdueContrast >= 4.5, `autoDark you overdue ${autoDark.youOverdueContrast}`);
    assert.ok(autoDark.stopOverdueContrast >= 4.5, `autoDark stop overdue ${autoDark.stopOverdueContrast}`);
    assert.ok(autoDark.priContrast >= 4.5, `autoDark pri ${autoDark.priContrast}`);

    await cdp.evalJs(`document.documentElement.setAttribute('data-theme', 'light')`);
    const osDarkManualLight = await measureThemeContrast();
    assert.equal(osDarkManualLight.bg, 'rgb(242, 242, 247)');
    assert.equal(osDarkManualLight.color, 'rgb(0, 0, 0)');
    assert.equal(osDarkManualLight.card, 'rgb(255, 255, 255)');
    assert.ok(osDarkManualLight.youOverdueContrast >= 4.5, `osDarkManualLight you overdue ${osDarkManualLight.youOverdueContrast}`);
    assert.ok(osDarkManualLight.stopOverdueContrast >= 4.5, `osDarkManualLight stop overdue ${osDarkManualLight.stopOverdueContrast}`);

    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });
    await cdp.evalJs(`document.documentElement.setAttribute('data-theme', 'dark')`);
    const osLightManualDark = await measureThemeContrast();
    assert.equal(osLightManualDark.bg, 'rgb(0, 0, 0)');
    assert.equal(osLightManualDark.color, 'rgb(255, 255, 255)');
    assert.ok(osLightManualDark.youOverdueContrast >= 4.5, `osLightManualDark you overdue ${osLightManualDark.youOverdueContrast}`);
    assert.ok(osLightManualDark.stopOverdueContrast >= 4.5, `osLightManualDark stop overdue ${osLightManualDark.stopOverdueContrast}`);

    await cdp.evalJs(`document.documentElement.removeAttribute('data-theme')`);
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: 'light' }] });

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

    // 2. Test Task Composer regressions:
    // (a) Switching from single-agent 'web' (auto-selected bot-alpha) to 2-agent 'backend' MUST clear recipient to ''!
    // (b) Submitting on 0-agent 'empty-proj' via Cmd+Enter MUST be refused with 0 tasks dispatched!
    // (c) Double Cmd+Enter during slow in-flight POST /owner/task MUST send ONLY 1 request!
    await cdp.evalJs(`document.getElementById('compose-toggle').click()`);
    const switchCheck = await cdp.evalJs(`(() => {
      const proj = document.getElementById('compose-project');
      const ag = document.getElementById('compose-agent');
      proj.value = 'web';
      proj.dispatchEvent(new Event('change'));
      const webAuto = ag.value;
      proj.value = 'backend';
      proj.dispatchEvent(new Event('change'));
      const backendAfterSwitch = ag.value;
      const optVals = [...ag.options].map((o) => o.value);
      // Try submitting without picking a recipient -> must stay open and show error.
      const txt = document.getElementById('compose-text');
      txt.value = 'Must not auto-send to alpha';
      document.getElementById('compose-form').requestSubmit();
      const errMulti = document.getElementById('compose-err').textContent;
      // Switch to 0-agent 'empty-proj' and hit Cmd+Enter -> must stay open and show error.
      proj.value = 'empty-proj';
      proj.dispatchEvent(new Event('change'));
      txt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
      const errZero = document.getElementById('compose-err').textContent;
      // Switch back to 'backend' for real dispatch test.
      proj.value = 'backend';
      proj.dispatchEvent(new Event('change'));
      return { webAuto, backendAfterSwitch, optVals, errMulti, errZero };
    })()`);
    assert.equal(switchCheck.webAuto, 'bot-alpha');
    assert.equal(switchCheck.backendAfterSwitch, '');
    assert.deepEqual(switchCheck.optVals, ['', 'bot-alpha', 'bot-beta']);
    assert.ok(switchCheck.errMulti.length > 0);
    assert.ok(switchCheck.errZero.length > 0);

      // Slow down POST /owner/task and verify:
    // (1) Two rapid Cmd+Enter submissions send ONLY 1 request.
    // (2) Pressing Esc or clicking the morph-tray scrim during in-flight submit is blocked by capture lock!
    // (3) IME composing Cmd+Enter does NOT submit.
    await cdp.evalJs(`(() => {
      window.__taskPostCount = 0;
      const origFetch = window.fetch.bind(window);
      window.fetch = async (url, init) => {
        if (String(url) === '/owner/task') {
          window.__taskPostCount += 1;
          await new Promise((r) => setTimeout(r, 220));
        }
        return origFetch(url, init);
      };
      const ag = document.getElementById('compose-agent');
      ag.value = 'bot-beta';
      ag.dispatchEvent(new Event('change'));
      const txt = document.getElementById('compose-text');
      txt.value = 'Please double check migration timings';
      txt.dispatchEvent(new Event('input'));
      // Verify compose tray surface does not clip Send button or error line.
      const surfRect = document.querySelector('#compose-dock .ds-morph-tray__surface').getBoundingClientRect();
      const sendRect = document.getElementById('compose-send').getBoundingClientRect();
      window.__composeSendVisible = sendRect.bottom <= surfRect.bottom + 1 && sendRect.right <= surfRect.right + 1;
      // IME composition must block Cmd+Enter!
      txt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, isComposing: true, bubbles: true }));
      window.__postsAfterImeEnter = window.__taskPostCount;
      // Fire two rapid Cmd+Enter submissions -> only 1 fetch!
      txt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
      txt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
      // Attempt Escape and scrim click while submitting -> MUST stay in tray mode!
      txt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      document.querySelector('#compose-dock .ds-morph-tray__scrim').click();
      window.__modeDuringSubmit = document.getElementById('compose-dock').dataset.mode;
    })()`);

    for (let i = 0; i < 40; i += 1) {
      const done = await cdp.evalJs(`document.getElementById('compose-panel').hidden && document.body.textContent.includes('Please double check migration timings')`);
      if (done) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(await cdp.evalJs(`window.__composeSendVisible`), true);
    assert.equal(await cdp.evalJs(`window.__postsAfterImeEnter`), 0);
    assert.equal(await cdp.evalJs(`window.__modeDuringSubmit`), 'tray');
    assert.equal(await cdp.evalJs(`window.__taskPostCount`), 1);
    assert.equal(await cdp.evalJs(`document.getElementById('compose-dock').dataset.mode`), 'fab');
    assert.equal(await cdp.evalJs(`document.body.textContent.includes('Please double check migration timings')`), true);
    const stAfterTask = await owner('GET', '/owner/state');
    assert.equal(stAfterTask.data.open_tasks.length, 1);
    assert.equal(stAfterTask.data.open_tasks[0].agent_id, 'bot-beta');

    // (d) Recipient disappearance across TWO consecutive refreshes AND intermediate 0-agent state MUST NEVER auto-reassign!
    await board.project('reconfirm-proj');
    await board.addAgent('rc-a', { label: 'RC A', permissions: { v: 1, projects: ['reconfirm-proj'], actions: '*' } });
    await board.addAgent('rc-b', { label: 'RC B', permissions: { v: 1, projects: ['reconfirm-proj'], actions: '*' } });
    // Refresh board once so reconfirm-proj appears in the UI, then open composer and pick rc-a.
    await cdp.evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))`);
    for (let i = 0; i < 40; i += 1) {
      if (await cdp.evalJs(`document.body.textContent.includes('reconfirm-proj')`)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await cdp.evalJs(`(() => {
      document.getElementById('compose-toggle').click();
      const proj = document.getElementById('compose-project');
      proj.value = 'reconfirm-proj';
      proj.dispatchEvent(new Event('change'));
      const ag = document.getElementById('compose-agent');
      ag.value = 'rc-a';
      ag.dispatchEvent(new Event('change'));
      document.getElementById('compose-text').value = 'Wait for explicit reconfirm';
      document.getElementById('compose-text').blur();
    })()`);
    // Revoke rc-a leaving only rc-b -> trigger Refresh #1 and Refresh #2 -> ag.value MUST STAY '' across both!
    await board.admin('POST', '/admin/agents/rc-a/revoke', {});
    const triggerRefresh = async (waitCheck) => {
      await cdp.evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))`);
      for (let i = 0; i < 40; i += 1) {
        if (await cdp.evalJs(waitCheck)) break;
        await new Promise((r) => setTimeout(r, 100));
      }
    };
    await triggerRefresh(`![...document.getElementById('compose-agent').options].some((o) => o.value === 'rc-a')`);
    const afterR1 = await cdp.evalJs(`({ val: document.getElementById('compose-agent').value, err: document.getElementById('compose-err').textContent })`);
    assert.equal(afterR1.val, '');
    assert.ok(afterR1.err.length > 0);

    // Refresh #2 (simulating 10s poll): MUST STILL keep '' and NOT auto-select rc-b!
    await cdp.evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))`);
    await new Promise((r) => setTimeout(r, 250));
    const afterR2 = await cdp.evalJs(`(() => {
      const txt = document.getElementById('compose-text');
      txt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
      return { val: document.getElementById('compose-agent').value, open: !document.getElementById('compose-panel').hidden, posts: window.__taskPostCount };
    })()`);
    assert.equal(afterR2.val, '');
    assert.equal(afterR2.open, true);
    assert.equal(afterR2.posts, 1);

    // Intermediate 0-agent state (revoke rc-b) -> then add rc-c -> MUST STILL keep '' until user explicitly picks rc-c!
    await board.admin('POST', '/admin/agents/rc-b/revoke', {});
    await cdp.evalJs(`document.getElementById('compose-text').blur()`);
    await triggerRefresh(`document.getElementById('compose-agent').disabled === true`);
    await board.addAgent('rc-c', { label: 'RC C', permissions: { v: 1, projects: ['reconfirm-proj'], actions: '*' } });
    await triggerRefresh(`[...document.getElementById('compose-agent').options].some((o) => o.value === 'rc-c')`);
    const afterZeroThenC = await cdp.evalJs(`({ val: document.getElementById('compose-agent').value, err: document.getElementById('compose-err').textContent })`);
    assert.equal(afterZeroThenC.val, '');
    assert.ok(afterZeroThenC.err.length > 0);

    // (e) Hiding the currently selected project during background refresh falls back to single-agent 'web'
    //     and MUST STILL force reconfirm and refuse Cmd+Enter without silent cross-project dispatch!
    await owner('POST', '/owner/projects', { action: 'update', name: 'web', sort_order: -10 });
    await owner('POST', '/owner/projects', { action: 'update', name: 'reconfirm-proj', hidden: true });
    await cdp.evalJs(`document.getElementById('compose-text').blur()`);
    await triggerRefresh(`document.getElementById('compose-project').value === 'web'`);
    const afterProjHidden = await cdp.evalJs(`(() => {
      const txt = document.getElementById('compose-text');
      txt.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', metaKey: true, bubbles: true }));
      return {
        proj: document.getElementById('compose-project').value,
        val: document.getElementById('compose-agent').value,
        err: document.getElementById('compose-err').textContent,
        posts: window.__taskPostCount,
      };
    })()`);
    assert.equal(afterProjHidden.proj, 'web');
    assert.equal(afterProjHidden.val, '');
    assert.ok(afterProjHidden.err.length > 0);
    assert.equal(afterProjHidden.posts, 1);
    await cdp.evalJs(`document.getElementById('compose-cancel').click()`);

    // 3. Test .ds-cmd Cmd+K palette (0ms [data-ds-instant] items, IME cancel guard, excludes hidden project cards!) & ? shortcuts sheet.
    await cdp.evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }))`);
    assert.equal(await cdp.evalJs(`document.getElementById('cmdk-dialog').open && document.getElementById('cmdk-dialog').classList.contains('ds-cmd')`), true);
    const cmdkInstantCheck = await cdp.evalJs(`(() => {
      const item = document.querySelector('#cmdk-list .ds-cmd__item');
      // IME compositionstart blocks native dialog cancel event
      document.dispatchEvent(new Event('compositionstart', { bubbles: true }));
      const cancelEv = new Event('cancel', { cancelable: true });
      document.getElementById('cmdk-dialog').dispatchEvent(cancelEv);
      const cancelBlockedDuringIme = cancelEv.defaultPrevented;
      document.dispatchEvent(new Event('compositionend', { bubbles: true }));
      return {
        hasInstant: Boolean(item?.hasAttribute('data-ds-instant')),
        transDur: item ? getComputedStyle(item).transitionDuration : null,
        cancelBlockedDuringIme,
      };
    })()`);
    assert.equal(cmdkInstantCheck.hasInstant, true);
    assert.equal(cmdkInstantCheck.transDur, '0s');
    assert.equal(cmdkInstantCheck.cancelBlockedDuringIme, true);

    await cdp.evalJs(`(() => {
      const inp = document.getElementById('cmdk-input');
      inp.value = 'Hidden Secret';
      inp.dispatchEvent(new Event('input'));
    })()`);
    assert.equal(await cdp.evalJs(`document.querySelectorAll('#cmdk-list button').length`), 0);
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

    // 4. Test keyed card DOM reuse, 2-layer ds.autoHeight expand/collapse, ds.glide, and live ds.numberFlow counters!
    await cdp.evalJs(`document.querySelector('#plist .pj').click()`);
    const motionPrimitivesCheck = await cdp.evalJs(`(async () => {
      const card = document.querySelector('[data-card="backend/queue-worker"]');
      window.__keptCardNode = card;
      const outer = card.querySelector('.card-body-outer');
      const sizer = card.querySelector('[data-ds-auto-height-content]');
      const initialInert = outer.inert;
      card.querySelector('.card-top').click();
      await new Promise((r) => setTimeout(r, 600));
      const openState = {
        isOpen: card.classList.contains('open'),
        inertAfterOpen: outer.inert,
        settledHeight: outer.style.height,
        hasSizer: Boolean(sizer),
      };
      card.querySelector('.card-top').click();
      await new Promise((r) => setTimeout(r, 600));
      const closedState = {
        isOpen: card.classList.contains('open'),
        inertAfterClose: outer.inert,
        settledHeight: outer.style.height,
      };
      const secFlow = document.querySelector('.sec-count number-flow');
      const glideEl = document.getElementById('side-glide');
      return {
        initialInert,
        openState,
        closedState,
        secFlowHasRules: Boolean(secFlow?.shadowRoot?.styleSheets?.[0]?.cssRules?.length > 0),
        glideVisible: glideEl?.dataset.visible === 'true',
      };
    })()`);
    assert.equal(motionPrimitivesCheck.initialInert, true);
    assert.equal(motionPrimitivesCheck.openState.isOpen, true);
    assert.equal(motionPrimitivesCheck.openState.inertAfterOpen, false);
    assert.equal(motionPrimitivesCheck.openState.settledHeight, '');
    assert.equal(motionPrimitivesCheck.openState.hasSizer, true);
    assert.equal(motionPrimitivesCheck.closedState.isOpen, false);
    assert.equal(motionPrimitivesCheck.closedState.inertAfterClose, true);
    assert.equal(motionPrimitivesCheck.closedState.settledHeight, '');
    assert.equal(motionPrimitivesCheck.secFlowHasRules, true);
    assert.equal(motionPrimitivesCheck.glideVisible, true);

    // Trigger manual R refresh -> verify exact keyed <article> DOM node was reused & asyncPill settled cleanly!
    await cdp.evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))`);
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(
      await cdp.evalJs(`window.__keptCardNode === document.querySelector('[data-card="backend/queue-worker"]')`),
      true,
      'keyed card DOM element must be reused across refreshes',
    );

    // 5. Test inline Seen action (immediate commit) on 'web/dark-mode'.
    await cdp.evalJs(`document.querySelector('[data-card="web/dark-mode"] .seen-btn').click()`);
    for (let i = 0; i < 40; i += 1) {
      const gone = await cdp.evalJs(`!document.querySelector('[data-section="look"] [data-card="web/dark-mode"]')`);
      if (gone) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(await cdp.evalJs(`!document.querySelector('[data-section="look"] [data-card="web/dark-mode"]')`), true);

    // 6. Test Decision Confirm -> immediate server POST with undo_window_ms: 5000 -> Poll isolation -> POST /owner/reply/undo -> Re-confirm!
    await cdp.evalJs(`(() => {
      window.__replyPostCount = 0;
      window.__replyUndoCount = 0;
      window.__lastReplyPayload = null;
      const prevFetch = window.fetch.bind(window);
      window.fetch = async (url, init) => {
        if (String(url) === '/owner/reply') {
          window.__replyPostCount += 1;
          try { window.__lastReplyPayload = JSON.parse(init?.body || '{}'); } catch {}
        }
        if (String(url) === '/owner/reply/undo') window.__replyUndoCount += 1;
        return prevFetch(url, init);
      };
    })()`);
    await cdp.evalJs(`document.querySelector('[data-card="backend/ship-v2"] .opt-first').click()`);
    for (let i = 0; i < 40; i += 1) {
      const moved = await cdp.evalJs(`Boolean(document.querySelector('[data-section="waiting"] [data-card="backend/ship-v2"]')) && Boolean(document.querySelector('.ds-toast-stack__action'))`);
      if (moved) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(await cdp.evalJs(`Boolean(document.querySelector('[data-section="waiting"] [data-card="backend/ship-v2"]'))`), true);
    assert.equal(await cdp.evalJs(`window.__replyPostCount`), 1, 'reply must POST immediately with server-side undo_window_ms');
    assert.equal(await cdp.evalJs(`window.__lastReplyPayload?.undo_window_ms`), 5000);

    // Background refresh during 5s Undo window keeps card in waiting (server holds it durably!).
    await cdp.evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))`);
    await new Promise((r) => setTimeout(r, 250));
    assert.equal(await cdp.evalJs(`Boolean(document.querySelector('[data-section="waiting"] [data-card="backend/ship-v2"]'))`), true);

    // Click Undo -> calls POST /owner/reply/undo and restores card to Needs you!
    await cdp.evalJs(`document.querySelector('.ds-toast-stack__action').click()`);
    for (let i = 0; i < 30; i += 1) {
      const back = await cdp.evalJs(`window.__replyUndoCount >= 1 && Boolean(document.querySelector('[data-section="you"] [data-card="backend/ship-v2"]'))`);
      if (back) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(await cdp.evalJs(`Boolean(document.querySelector('[data-section="you"] [data-card="backend/ship-v2"]'))`), true);
    assert.equal(await cdp.evalJs(`window.__replyUndoCount`), 1);

    // Re-confirm option -> durably persisted on server immediately!
    await cdp.evalJs(`document.querySelector('[data-card="backend/ship-v2"] .opt-first').click()`);
    for (let i = 0; i < 40; i += 1) {
      const committed = await cdp.evalJs(`window.__replyPostCount >= 2 && Boolean(document.querySelector('[data-section="waiting"] [data-card="backend/ship-v2"]'))`);
      if (committed) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(await cdp.evalJs(`window.__replyPostCount`), 2);
    const stAfterReply = await owner('GET', '/owner/state');
    const shipCard = stAfterReply.data.cards.find((c) => c.project === 'backend' && c.key === 'ship-v2');
    assert.equal(shipCard.state, 'waiting');
    assert.equal(shipCard.last_answer, 'Approve Friday');

    // Language toggle updates ds.numberFlow & notifications aria-label cleanly with 0 CSP errors, then toggle back.
    await cdp.evalJs(`document.getElementById('lang-side').click()`);
    const zhLabel = await cdp.evalJs(`document.querySelector('.ds-toast-stack')?.getAttribute('aria-label')`);
    assert.ok(zhLabel && zhLabel !== 'Notifications');
    await cdp.evalJs(`document.getElementById('lang-side').click()`);
    assert.equal(await cdp.evalJs(`document.querySelector('.ds-toast-stack')?.getAttribute('aria-label')`), 'Notifications');

    // Network/server failure on submit MUST keep the card in Needs you AND preserve user draft (never deleted before 200)!
    await board.act(tokA, 'write_card', {
      project: 'backend',
      key: 'err-restore',
      base: null,
      title: 'Server error restore check',
      state: 'you',
      ask: 'Confirm rollback check?',
    });
    await cdp.evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))`);
    for (let i = 0; i < 30; i += 1) {
      if (await cdp.evalJs(`Boolean(document.querySelector('[data-card="backend/err-restore"] textarea'))`)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await cdp.evalJs(`(() => {
      const prevFetch = window.fetch.bind(window);
      window.__failNextReply = true;
      window.fetch = async (url, init) => {
        if (String(url) === '/owner/reply' && window.__failNextReply) {
          window.__failNextReply = false;
          return new Response(JSON.stringify({ error: 'simulated_error' }), { status: 500, headers: { 'content-type': 'application/json' } });
        }
        return prevFetch(url, init);
      };
      const ta = document.querySelector('[data-card="backend/err-restore"] textarea');
      ta.value = 'Keep this draft on 500';
      ta.dispatchEvent(new Event('input'));
      document.querySelector('[data-card="backend/err-restore"] .reply-form').requestSubmit();
    })()`);
    for (let i = 0; i < 30; i += 1) {
      const restored = await cdp.evalJs(`
        document.querySelector('[data-section="you"] [data-card="backend/err-restore"] textarea')?.value === 'Keep this draft on 500'
        && !document.querySelector('[data-section="you"] [data-card="backend/err-restore"] textarea')?.disabled
      `);
      if (restored) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(
      await cdp.evalJs(`document.querySelector('[data-section="you"] [data-card="backend/err-restore"] textarea')?.value`),
      'Keep this draft on 500',
      'failed reply submit must keep card and user draft intact',
    );
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });

    // 7b. R1 P2/P3 regressions:
    // (a) Pressing Enter on a child button inside .card-top must NOT toggle card expand/collapse.
    // (b) Opening Cmd+K over open composer + pressing Escape must NOT close the underlying composer!
    // (c) Replying to a card_you question from Questions view keeps Board state consistent during 5s Undo!
    // (d) Logout while an in-flight /owner/reply returns 503 MUST abort logout, keep user signed in, and preserve draft!
    await cdp.evalJs(`(() => {
      const card = document.querySelector('[data-card="backend/queue-worker"]');
      const wasOpen = card.classList.contains('open');
      const top = card.querySelector('.card-top');
      const probeBtn = document.createElement('button');
      probeBtn.type = 'button';
      top.append(probeBtn);
      probeBtn.focus();
      probeBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      window.__childBtnKeptCardState = card.classList.contains('open') === wasOpen;
      probeBtn.remove();

      document.getElementById('compose-toggle').click();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }));
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      window.__composerSurvivedCmdkEsc = document.getElementById('compose-dock').dataset.mode === 'tray';
      document.getElementById('cmdk-close').click();
      document.getElementById('compose-cancel').click();
    })()`);
    assert.equal(await cdp.evalJs(`window.__childBtnKeptCardState`), true);
    assert.equal(await cdp.evalJs(`window.__composerSurvivedCmdkEsc`), true);

    // Questions-view reply on a card_you item -> switching back to Board shows card in waiting (consistent!).
    await board.act(tokA, 'write_card', {
      project: 'backend',
      key: 'qview-sync',
      base: null,
      title: 'Questions view sync card',
      state: 'you',
      ask: 'Approve from Inbox view?',
      options: ['Approve Inbox'],
    });
    await cdp.evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))`);
    for (let i = 0; i < 30; i += 1) {
      if (await cdp.evalJs(`Boolean(document.querySelector('[data-card="backend/qview-sync"]'))`)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await cdp.evalJs(`(() => {
      document.querySelector('#vlist [data-nav-key="view:questions"]').click();
      const qCard = [...document.querySelectorAll('.card[data-question]')].find((el) => el.textContent.includes('Approve from Inbox view?'));
      qCard?.querySelector('.opt-first')?.click();
    })()`);
    for (let i = 0; i < 30; i += 1) {
      if (await cdp.evalJs(`document.querySelectorAll('.ds-toast-stack__action').length >= 1`)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    await cdp.evalJs(`document.querySelector('#plist [data-nav-key="proj:__all__"]').click()`);
    for (let i = 0; i < 20; i += 1) {
      if (await cdp.evalJs(`Boolean(document.querySelector('[data-section="waiting"] [data-card="backend/qview-sync"]'))`)) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.equal(
      await cdp.evalJs(`Boolean(document.querySelector('[data-section="waiting"] [data-card="backend/qview-sync"]'))`),
      true,
      'replying to card_you from Questions view must move card to waiting on Board during Undo window',
    );
    // Undo qview-sync cleanly so it is available for the next tests.
    await cdp.evalJs(`(() => {
      const btns = document.querySelectorAll('.ds-toast-stack__action');
      btns[btns.length - 1]?.click();
    })()`);
    for (let i = 0; i < 30; i += 1) {
      if (await cdp.evalJs(`Boolean(document.querySelector('[data-section="you"] [data-card="backend/qview-sync"] textarea'))`)) break;
      await new Promise((r) => setTimeout(r, 50));
    }

    // 7c. Wave 1D-2: 409 question_superseded migrates user draft into the new question's textarea (P1-1),
    // failed reply shows Retry/Reopen on Board card AND Questions->Answered, neutral Updated badge, agent_stale hint, and 503-logout abort!
    await cdp.evalJs(`(() => {
      const ta = document.querySelector('[data-card="backend/qview-sync"] textarea');
      ta.value = 'My draft survives question update';
      ta.dispatchEvent(new Event('input'));
    })()`);
    const qviewRead = await board.act(tokA, 'read_card', { project: 'backend', key: 'qview-sync' });
    await board.act(tokA, 'write_card', {
      project: 'backend',
      key: 'qview-sync',
      title: 'Questions view sync card v2',
      state: 'you',
      ask: 'Approve updated Inbox question?',
      options: ['Approve v2'],
      base: qviewRead.data.card.write_base,
    });
    // Submit stale question -> 409 question_superseded -> board refreshes AND draft is migrated into new qvNew textarea!
    await cdp.evalJs(`document.querySelector('[data-card="backend/qview-sync"] .reply-form').requestSubmit()`);
    for (let i = 0; i < 40; i += 1) {
      const migrated = await cdp.evalJs(`
        document.querySelector('[data-card="backend/qview-sync"] .ask-text')?.textContent === 'Approve updated Inbox question?'
        && document.querySelector('[data-card="backend/qview-sync"] textarea')?.value === 'My draft survives question update'
      `);
      if (migrated) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(
      await cdp.evalJs(`document.querySelector('[data-card="backend/qview-sync"] textarea')?.value`),
      'My draft survives question update',
      '409 question_superseded must migrate user draft into the newly refreshed question textarea',
    );
    // Clear migrated draft before testing failed reply Retry/Reopen.
    await cdp.evalJs(`(() => {
      const ta = document.querySelector('[data-card="backend/qview-sync"] textarea');
      ta.value = '';
      ta.dispatchEvent(new Event('input'));
    })()`);

    // Verify agent_stale badge renders when a doing card's holder has been inactive >2h.
    const threeHoursAgo = new Date(Date.now() - 3 * 3600_000).toISOString();

    const stForIssue = await owner('GET', '/owner/state');
    const qvNew = stForIssue.data.questions.find((q) => q.key === 'qview-sync');
    const repFail = await owner('POST', '/owner/reply', { question_id: qvNew.id_str, option: 'Approve v2' });
    await board.act(tokA, 'ack_replies', {
      receipts: [{ reply_id: repFail.data.reply_id_str, status: 'failed', refusal: 'hook offline' }],
    });
    await board.pool.query('update agents set last_seen_at = $2 where id = $1', ['bot-alpha', threeHoursAgo]);
    await cdp.evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))`);
    for (let i = 0; i < 30; i += 1) {
      if (await cdp.evalJs(`Boolean(document.querySelector('[data-card="backend/qview-sync"] [data-reply-reopen]'))`)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const issueUi = await cdp.evalJs(`({
      hasRetry: Boolean(document.querySelector('[data-card="backend/qview-sync"] [data-reply-retry]')),
      hasReopen: Boolean(document.querySelector('[data-card="backend/qview-sync"] [data-reply-reopen]')),
      barText: document.querySelector('[data-card="backend/qview-sync"] .reply-issue-msg')?.textContent || '',
      hasStaleBadge: Boolean(document.querySelector('[data-card="backend/queue-worker"] [data-agent-stale]')),
    })`);
    assert.equal(issueUi.hasRetry, true);
    assert.equal(issueUi.hasReopen, true);
    assert.match(issueUi.barText, /hook offline/);
    assert.equal(issueUi.hasStaleBadge, true, 'stale doing card should display agent_stale badge');

    // Check Questions -> Answered renders neutral Updated badge for superseded v1 AND Retry/Reopen on failed reply row!
    await cdp.evalJs(`document.querySelector('#vlist [data-nav-key="view:questions"]').click()`);
    const qViewCheck = await cdp.evalJs(`(() => {
      const supRow = [...document.querySelectorAll('.q-item')].find((el) => el.textContent.includes('Approve from Inbox view?'));
      const b = supRow?.querySelector('.badge');
      const failRow = [...document.querySelectorAll('.q-item')].find((el) => el.textContent.includes('Approve updated Inbox question?'));
      return {
        supText: b?.textContent || '',
        supIsWarn: Boolean(b?.classList.contains('warn')),
        failHasRetry: Boolean(failRow?.querySelector('[data-reply-retry]')),
        failHasReopen: Boolean(failRow?.querySelector('[data-reply-reopen]')),
      };
    })()`);
    assert.equal(qViewCheck.supText, 'Updated');
    assert.equal(qViewCheck.supIsWarn, false);
    assert.equal(qViewCheck.failHasRetry, true);
    assert.equal(qViewCheck.failHasReopen, true);

    // Click Reopen on the failed reply -> restores qview-sync to Needs you!
    await cdp.evalJs(`document.querySelector('#plist [data-nav-key="proj:__all__"]').click()`);
    await cdp.evalJs(`document.querySelector('[data-card="backend/qview-sync"] [data-reply-reopen]')?.click()`);
    for (let i = 0; i < 30; i += 1) {
      if (await cdp.evalJs(`Boolean(document.querySelector('[data-section="you"] [data-card="backend/qview-sync"] textarea'))`)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(await cdp.evalJs(`Boolean(document.querySelector('[data-section="you"] [data-card="backend/qview-sync"] textarea'))`), true);

    // In-flight 503 during logout MUST abort logout, keep user signed in, and preserve draft!
    await cdp.evalJs(`(() => {
      const prevFetch = window.fetch.bind(window);
      window.__delayFailOnce = true;
      window.fetch = async (url, init) => {
        if (String(url) === '/owner/reply' && window.__delayFailOnce) {
          window.__delayFailOnce = false;
          await new Promise((r) => setTimeout(r, 150));
          return new Response(JSON.stringify({ error: 'service_unavailable', message: 'Temporary 503' }), {
            status: 503,
            headers: { 'content-type': 'application/json' },
          });
        }
        return prevFetch(url, init);
      };
      const ta = document.querySelector('[data-card="backend/qview-sync"] textarea');
      ta.value = 'Must survive 503 logout';
      ta.dispatchEvent(new Event('input'));
      document.querySelector('[data-card="backend/qview-sync"] .reply-form').requestSubmit();
      document.getElementById('logout-side').click();
    })()`);
    for (let i = 0; i < 30; i += 1) {
      const done503 = await cdp.evalJs(`
        !document.querySelector('.sign-in-box')
        && !document.querySelector('[data-card="backend/qview-sync"] textarea')?.disabled
        && document.querySelector('[data-section="you"] [data-card="backend/qview-sync"] textarea')?.value === 'Must survive 503 logout'
      `);
      if (done503) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(
      await cdp.evalJs(`!document.querySelector('.sign-in-box') && document.querySelector('[data-section="you"] [data-card="backend/qview-sync"] textarea')?.value === 'Must survive 503 logout'`),
      true,
      'in-flight 503 during logout must abort logout and keep card + draft intact',
    );

    // 7. Test 4-card Undo stack cap (max 3 visible undoable toasts; all 4 durably posted immediately!)
    //    AND P2-1 regression: inline [data-card-undo] on trimmed card 1 cleanly restores it to Needs you without getting stuck!
    for (const n of [1, 2, 3, 4]) {
      await board.act(tokA, 'write_card', {
        project: 'backend',
        key: `undo-cap-${n}`,
        base: null,
        title: `Undo cap card ${n}`,
        state: 'you',
        ask: `Approve item ${n}?`,
        options: [`Yes ${n}`],
      });
    }
    await cdp.evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))`);
    for (let i = 0; i < 30; i += 1) {
      if (await cdp.evalJs(`Boolean(document.querySelector('[data-card="backend/undo-cap-4"]'))`)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const postsBeforeCap = await cdp.evalJs(`window.__replyPostCount`);
    await cdp.evalJs(`(() => {
      for (const n of [1, 2, 3, 4]) {
        document.querySelector('[data-card="backend/undo-cap-' + n + '"] .opt-first')?.click();
      }
    })()`);
    for (let i = 0; i < 40; i += 1) {
      if (await cdp.evalJs(`window.__replyPostCount >= ${postsBeforeCap + 4}`)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await new Promise((r) => setTimeout(r, 200));
    const capCheck = await cdp.evalJs(`({
      undoButtons: document.querySelectorAll('.ds-toast-stack__action').length,
      replyPosts: window.__replyPostCount - ${postsBeforeCap},
    })`);
    assert.equal(capCheck.undoButtons, 3, '4th confirmation must trim oldest toast so max 3 undoable toasts remain');
    assert.equal(capCheck.replyPosts, 4, 'all 4 confirmations must be durably persisted immediately');

    // Verify inline [data-card-undo] on the trimmed card (whose toast was dismissed) cleanly undoes back to Needs you, then re-confirm!
    await cdp.evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))`);
    for (let i = 0; i < 30; i += 1) {
      if (await cdp.evalJs(`Boolean(document.querySelector('[data-card="backend/undo-cap-1"] [data-card-undo]'))`)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(await cdp.evalJs(`Boolean(document.querySelector('[data-card="backend/undo-cap-1"] [data-card-undo]'))`), true);
    await cdp.evalJs(`document.querySelector('[data-card="backend/undo-cap-1"] [data-card-undo]').click()`);
    for (let i = 0; i < 30; i += 1) {
      if (await cdp.evalJs(`Boolean(document.querySelector('[data-section="you"] [data-card="backend/undo-cap-1"]'))`)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(await cdp.evalJs(`Boolean(document.querySelector('[data-section="you"] [data-card="backend/undo-cap-1"]'))`), true);
    // Re-confirm undo-cap-1 so all 4 are waiting for logout check below.
    await cdp.evalJs(`document.querySelector('[data-card="backend/undo-cap-1"] .opt-first')?.click()`);
    for (let i = 0; i < 30; i += 1) {
      if (await cdp.evalJs(`Boolean(document.querySelector('[data-section="waiting"] [data-card="backend/undo-cap-1"]'))`)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'no-preference' }] });

    // 8. Verify mobile 390px dark viewport has zero horizontal overflow!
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

    // 9. Logout succeeds cleanly and all 4 server-held replies remain durably saved in waiting state!
    await cdp.evalJs(`document.getElementById('logout-top').click()`);
    for (let i = 0; i < 40; i += 1) {
      if (await cdp.evalJs(`Boolean(document.querySelector('.sign-in-box'))`)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const stAfterLogout = await owner('GET', '/owner/state');
    for (const n of [1, 2, 3, 4]) {
      const uc = stAfterLogout.data.cards.find((c) => c.project === 'backend' && c.key === `undo-cap-${n}`);
      assert.equal(uc.state, 'waiting', `undo-cap-${n} must remain durably saved across logout`);
    }

    // 10. R2 P1 regression: 401 during reply submit MUST preserve uncommitted drafts across re-login in the same tab!
    const link2 = (await board.admin('POST', '/admin/login-links', {})).data.url;
    await cdp.send('Page.navigate', { url: link2 });
    for (let i = 0; i < 40; i += 1) {
      if (await cdp.evalJs(`Boolean(document.querySelector('[data-card="backend/qview-sync"] textarea'))`)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    await cdp.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await cdp.evalJs(`(() => {
      const prevFetch = window.fetch.bind(window);
      window.fetch = async (url, init) => {
        if (String(url) === '/owner/reply') {
          return new Response(JSON.stringify({ error: 'login_required' }), { status: 401, headers: { 'content-type': 'application/json' } });
        }
        return prevFetch(url, init);
      };
      const ta2 = document.querySelector('[data-card="backend/err-restore"] textarea');
      ta2.value = 'Draft two survives 401';
      ta2.dispatchEvent(new Event('input'));
      const ta1 = document.querySelector('[data-card="backend/qview-sync"] textarea');
      ta1.value = 'Draft one survives 401';
      ta1.dispatchEvent(new Event('input'));
      document.querySelector('[data-card="backend/qview-sync"] .reply-form').requestSubmit();
    })()`);
    // Immediate 401 on reply submit drops cleanly to sign-in box while preserving both drafts.
    for (let i = 0; i < 40; i += 1) {
      if (await cdp.evalJs(`Boolean(document.querySelector('.sign-in-box'))`)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    assert.equal(await cdp.evalJs(`Boolean(document.querySelector('.sign-in-box'))`), true);
    // Re-login with a fresh link in the same tab -> BOTH uncommitted drafts MUST be restored!
    const link3 = (await board.admin('POST', '/admin/login-links', {})).data.url;
    await cdp.send('Page.navigate', { url: link3 });
    for (let i = 0; i < 40; i += 1) {
      if (await cdp.evalJs(`Boolean(document.querySelector('[data-card="backend/qview-sync"] textarea'))`)) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    const restoredAfter401 = await cdp.evalJs(`({
      d1: document.querySelector('[data-card="backend/qview-sync"] textarea')?.value || '',
      d2: document.querySelector('[data-card="backend/err-restore"] textarea')?.value || '',
    })`);
    assert.equal(restoredAfter401.d1, 'Draft one survives 401');
    assert.equal(restoredAfter401.d2, 'Draft two survives 401');

    assert.deepEqual(pageErrors, []);
    // The intentional 409 question_superseded test logs one Chrome resource-status entry; zero other console errors allowed.
    const unexpectedConsoleErrors = consoleErrors.filter((m) => !/409 \(Conflict\)/.test(m));
    assert.deepEqual(unexpectedConsoleErrors, []);
  });
});
