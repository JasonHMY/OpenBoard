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

// Keep a test browser off the system keychain and background network services, and turn off Chrome's own crash
// reporter. The operating system can still write a report if the browser crashes.
const ISOLATION = ['--use-mock-keychain', '--password-store=basic', '--disable-breakpad', '--disable-background-networking'];

// A browser that failed once is not launched again by this process: one fault must not become a pile of crashes.
const broken = new Map();

// How long a browser asked to quit has before it is killed.
const QUIT_MS = 3000;

export async function openCdp(chromeBin, userDataDir, extra = [], { startMs = 20000 } = {}) {
  if (broken.has(chromeBin)) throw new Error(`Not launching Chrome again after: ${broken.get(chromeBin)}`);
  // Chrome picks the debugging port itself and writes it here, so nothing else can take it first.
  const portFile = path.join(userDataDir, 'DevToolsActivePort');
  fs.rmSync(portFile, { force: true });
  const proc = spawn(chromeBin, [
    '--headless=new',
    // The Linux CI runner cannot use the sandbox. CI is also set by task runners elsewhere, where it stays on.
    ...(process.env.CI && process.platform === 'linux' ? ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'] : []),
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    ...extra,
    ...ISOLATION,
    '--remote-debugging-port=0',
    '--remote-debugging-pipe',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  // Only close() speaks over the pipe. Chrome quits when it closes, so a test run killed halfway leaves no browser behind.
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  for (const pipe of proc.stdio.slice(3)) {
    pipe.on('error', () => {});
    pipe.unref();
  }

  // The first thing that goes wrong fails every waiting and later call. The message says what happened and where;
  // the browser's own output can carry secrets and is never read.
  let failure = null;
  let closing = false;
  let forced = false;
  const pending = new Map();
  const fail = (what) => {
    if (failure) return;
    failure = new Error(`Chrome ${what} (binary: ${chromeBin}, profile: ${userDataDir})`);
    broken.set(chromeBin, failure.message);
    for (const p of pending.values()) p.reject(failure);
    pending.clear();
  };
  const gone = new Promise((resolve) => {
    proc.once('error', (error) => {
      fail(`could not start: ${error.code}`);
      resolve();
    });
    proc.once('exit', (code, signal) => {
      // close() expects a clean exit, or its own kill; any other end is a failure.
      if (!(closing && (code === 0 || (forced && signal === 'SIGKILL')))) fail(`exited unexpectedly with ${signal ?? `code ${code}`}`);
      resolve();
    });
  });

  // One deadline covers the whole start, so a browser that stops answering part way does not hold the run.
  const late = setTimeout(() => fail(`did not become ready within ${startMs / 1000} seconds`), startMs);
  let wsUrl = null;
  while (!failure && !wsUrl) {
    try {
      const [port] = fs.readFileSync(portFile, 'utf8').split('\n');
      const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) })).json();
      wsUrl = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)?.webSocketDebuggerUrl ?? null;
    } catch { /* wait */ }
    await Promise.race([gone, new Promise((r) => setTimeout(r, 100))]);
  }
  if (failure) {
    clearTimeout(late);
    proc.kill('SIGKILL');
    throw failure;
  }

  const ws = new WebSocket(wsUrl);
  // Whether a lost connection was our doing is settled as it happens: close() may begin before it is reported.
  // A dying browser drops the connection first; give its exit a moment, as that says more.
  let lost = null;
  ws.addEventListener('close', () => {
    if (closing) return;
    lost = Promise.race([gone, new Promise((r) => setTimeout(r, 500))]).then(() => fail('closed its debugging connection'));
  });

  let nextId = 1;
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

  const refused = () => failure ?? new Error('Chrome was closed before it answered');
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    if (failure || closing) return reject(refused());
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
  // Throws what went wrong, so a browser lost after the last call still fails the test.
  const close = async () => {
    // Let a loss that has already happened show itself before our own closing begins.
    await new Promise((r) => setTimeout(r, 50));
    closing = true;
    try { ws.close(); } catch { /* ignore */ }
    // Ask it to quit, so that it can take its child processes down itself. Killing it outright can orphan them.
    proc.stdio[3].end(`${JSON.stringify({ id: 1, method: 'Browser.close' })}\0`);
    const force = setTimeout(() => {
      forced = true;
      proc.kill('SIGKILL');
    }, QUIT_MS);
    await gone;
    clearTimeout(force);
    await lost;
    for (const p of pending.values()) p.reject(refused());
    pending.clear();
    if (failure) throw failure;
  };
  // A crashed tab leaves the browser running and its calls unanswered.
  on('Inspector.targetCrashed', () => fail('tab crashed'));
  try {
    await new Promise((resolve, reject) => {
      pending.set(0, { reject });
      if (failure) reject(failure);
      ws.addEventListener('open', () => {
        pending.delete(0);
        resolve();
      }, { once: true });
    });
    await send('Inspector.enable');
  } catch (error) {
    proc.kill('SIGKILL');
    throw error;
  } finally {
    clearTimeout(late);
  }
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
  // text: what the key types. Without it Enter ('\r') is only told to the page and presses no button.
  const press = async (key, code = key, windowsVirtualKeyCode = 0, text = undefined) => {
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, text });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode });
  };
  const clean = async () => {
    const csp = await cdp.evalJs('window.__csp');
    if (errors.length || csp.length) throw new Error([...errors, ...csp].join('\n'));
  };
  // A test that breaks signing in or the first read may get no section. It waits for what became of them: the board, the
  // word that it could not be read, or why signing in failed.
  await until(before.includes('/owner/state') ? `el('.focus-col') || el('#load-error:not([hidden])') || el('.sign-in-box .error-text')` : `el('.focus-col .sec')`);
  return { ...cdp, until, press, resize, clean, errors };
}
