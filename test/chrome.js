import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const CHROME_PATHS = [
  process.env.CHROME_BIN,
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
].filter(Boolean);

export function findChrome() {
  return CHROME_PATHS.find((p) => fs.existsSync(p)) ?? null;
}

export async function openCdp(chromeBin, userDataDir, extra = []) {
  // Chrome picks the debugging port itself and writes it here, so nothing else can take it first.
  const portFile = path.join(userDataDir, 'DevToolsActivePort');
  fs.rmSync(portFile, { force: true });
  const proc = spawn(chromeBin, [
    '--headless=new',
    ...(process.env.CI ? ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'] : []),
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    ...extra,
    '--remote-debugging-port=0',
    '--remote-debugging-pipe',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  // Nothing is said over the pipe. Chrome quits when it closes, so a test run killed halfway leaves no browser behind.
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  for (const pipe of proc.stdio.slice(3)) {
    pipe.on('error', () => {});
    pipe.unref();
  }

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
  return { send, on, evalJs, close, pid: proc.pid };
}

// The owner's page of a test board, signed in, or its demo. Waits for the first section.
// The page skips a ten-second refresh while a board read is under way, such as the one a field starts on blur.
// Wrap that refresh for a test that needs its own read: wait for the other one, then run it.
export const ownPoll = `((refresh) => async () => {
  for (let i = 0; i < 100; i += 1) {
    const run = refresh();
    if (run) return run;
    await new Promise((r) => setTimeout(r, 10));
  }
})`;

export async function openBoardPage(t, b, { width = 1280, height = 900, mobile = false, demo = false, before = '' } = {}) {
  const { tempDir } = await import('./helpers.js');
  const cdp = await openCdp(findChrome(), tempDir('page-chrome'));
  t.after(() => cdp.close());
  const errors = [];
  await cdp.send('Runtime.enable');
  cdp.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text));
  await cdp.send('Page.enable');
  const resize = (w, h, phone = w < 960) => cdp.send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: phone ? 2 : 1, mobile: phone });
  await resize(width, height, mobile);
  if (mobile) await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  // The ten-second refresh only runs when a test calls poll().
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective));
    window.setInterval = (run) => { window.poll = run; return 1; };
    window.el = (s) => document.querySelector(s);
    window.all = (s) => [...document.querySelectorAll(s)];
    // One decision stands open at a time: a test opens the one it is about.
    window.unfold = (s) => { const card = el(s); if (!card.classList.contains('open')) card.querySelector('.card-top').click(); return card; };
    ${before}` });
  const url = demo ? `${b.base}/demo` : (await b.admin('POST', '/admin/login-links', {})).data.url;
  await cdp.send('Page.navigate', { url });
  const until = async (expr) => {
    for (let i = 0; i < 200; i += 1) {
      if (await cdp.evalJs(`Boolean(${expr})`)) return;
      await new Promise((r) => setTimeout(r, 40));
    }
    throw new Error(`Timed out: ${expr}\n${errors.join('\n')}`);
  };
  const press = async (key, code = key, windowsVirtualKeyCode = 0) => {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
  };
  const clean = async () => {
    const csp = await cdp.evalJs('window.__csp');
    if (errors.length || csp.length) throw new Error([...errors, ...csp].join('\n'));
  };
  // A test that breaks the first read has no section to wait for, only the page itself.
  await until(before.includes('/owner/state') ? `document.readyState === 'complete' && el('#main')` : `el('.focus-col .sec')`);
  return { ...cdp, until, press, resize, clean, errors };
}
