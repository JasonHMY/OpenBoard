import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const CHROME_PATHS = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
];

// Playwright's headless shell, the newest build first. It is much lighter than the desktop browser.
function findShell() {
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH
    || path.join(os.homedir(), process.platform === 'darwin' ? 'Library/Caches' : '.cache', 'ms-playwright');
  let found = [];
  try { found = fs.globSync('chromium_headless_shell-*/chrome-headless-shell-*/chrome-headless-shell', { cwd: root }); } catch { /* none */ }
  return found.sort((a, b) => b.localeCompare(a, 'en', { numeric: true })).map((file) => path.join(root, file))[0];
}

export function findChrome() {
  const chosen = process.env.CHROME_BIN;
  if (chosen && fs.existsSync(chosen)) return chosen;
  // GitHub's checks keep the browser they always had.
  return (!process.env.GITHUB_ACTIONS && findShell()) || (CHROME_PATHS.find((p) => fs.existsSync(p)) ?? null);
}

// Keep a test browser off the system keychain and background network services, and turn off Chrome's own crash
// reporter. The operating system can still write a report if the browser crashes.
const ISOLATION = ['--use-mock-keychain', '--password-store=basic', '--disable-breakpad', '--disable-background-networking'];

// How long a browser has to start, and to open a page.
const START_MS = 20000;

// How long a browser asked to quit has before it is killed.
const QUIT_MS = 3000;

// How many browsers one run may lose in use before it stops launching them: one fault must not become a pile of crashes.
const SHARED_LAUNCHES = 3;

// The system clipboard is one for the whole machine, whatever context a page is in. Each test page gets its own.
const CLIPBOARD = `{ let text = '';
  const own = { writeText: async (value) => { text = String(value); }, readText: async () => text };
  Object.defineProperty(Navigator.prototype, 'clipboard', { configurable: true, get() { return window.isSecureContext ? own : undefined; } }); }`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};
const read = (file) => {
  try { return fs.readFileSync(file, 'utf8'); } catch { return null; }
};

// What went wrong with one browser, and the calls waiting on it. The first fault fails every waiting and later call.
// The message says what happened and where; the browser's own output can carry secrets and is never read.
function tracker(chromeBin, profile, onFail = () => {}) {
  let failure = null;
  const pending = new Map();
  const track = {
    pending,
    closing: false,
    get failure() { return failure; },
    fail(what) {
      if (failure) return;
      failure = new Error(`Chrome ${what} (binary: ${chromeBin}, profile: ${profile})`);
      onFail(what, failure.message);
      for (const p of pending.values()) p.reject(failure);
      pending.clear();
    },
    refused: () => failure ?? new Error('Chrome was closed before it answered'),
  };
  return track;
}

// Starts a browser process. Only quit() speaks over the pipe. Chrome also quits when the pipe closes, so a process
// that is killed leaves no browser behind.
function spawnChrome(chromeBin, profile, extra, track) {
  // Chrome picks the debugging port itself and writes it here, so nothing else can take it first.
  const portFile = path.join(profile, 'DevToolsActivePort');
  fs.rmSync(portFile, { force: true });
  const proc = spawn(chromeBin, [
    '--headless=new',
    // Desktop Chrome gives a sandboxed frame a process, and a debugging target, of its own. The shell needs telling.
    ...(path.basename(chromeBin) === 'chrome-headless-shell' ? ['--site-per-process'] : []),
    // The Linux CI runner cannot use the sandbox. CI is also set by task runners elsewhere, where it stays on.
    ...(process.env.CI && process.platform === 'linux' ? ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'] : []),
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    // A runner without a mouse reports no hover and no fine pointer. Desktop pages here are used with one; a page
    // that emulates touch still reports a coarse pointer.
    '--blink-settings=primaryHoverType=2,availableHoverTypes=2,primaryPointerType=4,availablePointerTypes=4',
    ...extra,
    ...ISOLATION,
    '--remote-debugging-port=0',
    '--remote-debugging-pipe',
    `--user-data-dir=${profile}`,
    'about:blank',
  ], { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] });
  for (const pipe of proc.stdio.slice(3)) {
    pipe.on('error', () => {});
    pipe.unref();
  }

  let forced = false;
  const gone = new Promise((resolve) => {
    proc.once('error', (error) => {
      track.fail(`could not start: ${error.code}`);
      resolve();
    });
    proc.once('exit', (code, signal) => {
      // quit() expects a clean exit, or its own kill; any other end is a failure.
      if (!(track.closing && (code === 0 || (forced && signal === 'SIGKILL')))) track.fail(`exited unexpectedly with ${signal ?? `code ${code}`}`);
      resolve();
    });
  });
  // Asked to quit, it can take its child processes down itself. Killing it outright can orphan them.
  const quit = async () => {
    track.closing = true;
    proc.stdio[3].end(`${JSON.stringify({ id: 1, method: 'Browser.close' })}\0`);
    const force = setTimeout(() => {
      forced = true;
      proc.kill('SIGKILL');
    }, QUIT_MS);
    await gone;
    clearTimeout(force);
  };
  // Asks `find` for an address, with the port and browser path Chrome wrote, until it has one or the start fails.
  const listening = async (find) => {
    let url = null;
    while (!track.failure && !url) {
      try {
        url = await find(...fs.readFileSync(portFile, 'utf8').split('\n'));
      } catch { /* wait */ }
      if (!url) await Promise.race([gone, sleep(100)]);
    }
    return url;
  };
  return { proc, gone, quit, listening };
}

let nextId = 1;

// One debugging connection. `dropped` says why the other end let go, when that was not our doing.
function connect(url, track, dropped) {
  const ws = new WebSocket(url);
  // Whether a lost connection was our doing is settled as it happens: close() may begin before it is reported.
  let ended = false;
  let lost = null;
  ws.addEventListener('close', () => {
    if (!ended && !track.closing) lost = dropped();
  });

  const listeners = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(String(ev.data));
    if (msg.id) {
      const p = track.pending.get(msg.id);
      if (p) {
        track.pending.delete(msg.id);
        if (msg.error) p.reject(new Error(msg.error.message));
        else p.resolve(msg.result);
      }
    } else if (msg.method) {
      for (const fn of listeners.get(msg.method) ?? []) fn(msg.params);
    }
  });

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    if (track.failure || track.closing || ended) return reject(track.refused());
    const id = nextId++;
    track.pending.set(id, { resolve, reject });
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
  const opened = () => new Promise((resolve, reject) => {
    const key = Symbol('open');
    if (track.failure) return reject(track.failure);
    track.pending.set(key, { reject });
    ws.addEventListener('open', () => {
      track.pending.delete(key);
      resolve();
    }, { once: true });
  });
  const end = () => {
    ended = true;
    try { ws.close(); } catch { /* ignore */ }
  };
  return { send, on, evalJs, opened, end, lost: () => lost };
}

// --- A browser of one's own ---

// A browser that failed once is not launched again by this process.
const broken = new Map();

async function openOwn(chromeBin, userDataDir, extra, startMs) {
  if (broken.has(chromeBin)) throw new Error(`Not launching Chrome again after: ${broken.get(chromeBin)}`);
  const track = tracker(chromeBin, userDataDir, (what, message) => broken.set(chromeBin, message));
  const chrome = spawnChrome(chromeBin, userDataDir, extra, track);

  // One deadline covers the whole start, so a browser that stops answering part way does not hold the run.
  const late = setTimeout(() => track.fail(`did not become ready within ${startMs / 1000} seconds`), startMs);
  const wsUrl = await chrome.listening(async (port) => {
    const list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(1000) })).json();
    return (list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl)?.webSocketDebuggerUrl) ?? null;
  });
  if (track.failure) {
    clearTimeout(late);
    chrome.proc.kill('SIGKILL');
    throw track.failure;
  }

  // A dying browser drops the connection first; give its exit a moment, as that says more.
  const page = connect(wsUrl, track, () => Promise.race([chrome.gone, sleep(500)]).then(() => track.fail('closed its debugging connection')));
  // Throws what went wrong, so a browser lost after the last call still fails the test.
  const close = async () => {
    // Let a loss that has already happened show itself before our own closing begins.
    await sleep(50);
    track.closing = true;
    page.end();
    await chrome.quit();
    await page.lost();
    for (const p of track.pending.values()) p.reject(track.refused());
    track.pending.clear();
    if (track.failure) throw track.failure;
  };
  // A crashed tab leaves the browser running and its calls unanswered.
  page.on('Inspector.targetCrashed', () => track.fail('tab crashed'));
  try {
    await page.opened();
    await page.send('Inspector.enable');
  } catch (error) {
    chrome.proc.kill('SIGKILL');
    throw error;
  } finally {
    clearTimeout(late);
  }
  return { send: page.send, on: page.on, evalJs: page.evalJs, close, pid: chrome.proc.pid };
}

// --- The browser a run shares ---
//
// `node --test` runs each file in a process of its own, so the shared browser is held by a small keeper process that
// outlives them. It quits the browser when the run's process is gone, however that happened. Every page still gets a
// browser context of its own: no sign-in, storage, cache, window size or touch setting passes from one to the next.

// A file run by `node --test` shares with its siblings; a script run by hand shares only with itself.
const runOwner = () => (process.env.NODE_TEST_CONTEXT ? process.ppid : process.pid);

export const sharedHome = (chromeBin, owner = runOwner()) => path.join(os.tmpdir(),
  `openboard-browser-${owner}-${crypto.createHash('sha256').update(chromeBin).digest('hex').slice(0, 8)}`);

// The name can be guessed, so the directory must be this user's own and closed to everyone else.
export function ownHome(home) {
  try { fs.mkdirSync(home, { mode: 0o700 }); } catch { /* there already, or cannot be */ }
  const at = fs.lstatSync(home, { throwIfNoEntry: false });
  return Boolean(at?.isDirectory() && at.uid === process.getuid?.() && !(at.mode & 0o077));
}

// Holds one browser for `owner`. Each launch has a numbered directory under `home`; making it claims the launch.
async function keep(chromeBin, home, number, owner) {
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const dir = path.join(home, number);
  try {
    fs.mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if (error.code === 'EEXIST') return; // another keeper has it
    throw error;
  }
  fs.writeFileSync(path.join(dir, 'keeper'), String(process.pid));
  const say = (state) => {
    fs.writeFileSync(path.join(dir, 'state.tmp'), JSON.stringify(state));
    fs.renameSync(path.join(dir, 'state.tmp'), path.join(dir, 'state.json'));
  };
  const profile = path.join(dir, 'profile');
  fs.mkdirSync(profile);

  let ready = false;
  // A browser that never started will not start next time either.
  const track = tracker(chromeBin, profile, (what) => say({ failed: what, final: !ready }));
  const chrome = spawnChrome(chromeBin, profile, [], track);
  const over = new Promise((resolve) => {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, resolve);
    const watch = setInterval(() => {
      if (alive(owner)) return;
      clearInterval(watch);
      resolve();
    }, 200);
  });
  const late = setTimeout(() => track.fail(`did not become ready within ${START_MS / 1000} seconds`), START_MS);
  const url = await chrome.listening((port, browser) => browser && `ws://127.0.0.1:${port}${browser}`);
  clearTimeout(late);
  if (track.failure) chrome.proc.kill('SIGKILL');
  else {
    ready = true;
    say({ url, pid: chrome.proc.pid });
  }
  // The record of a lost browser stays until the run is over: later files read it.
  await over;
  if (!track.failure) await chrome.quit();
  const drop = (what) => fs.rmSync(what, { recursive: true, force: true, maxRetries: 5 });
  drop(dir);
  // Launches whose keeper was killed could not tidy up after themselves.
  try {
    for (const other of fs.readdirSync(home)) {
      const pid = Number(read(path.join(home, other, 'keeper')));
      if (pid && !alive(pid)) drop(path.join(home, other));
    }
    fs.rmdirSync(home);
  } catch { /* another keeper is still tidying, or has finished */ }
}

// The address of the run's browser, starting one if there is none or the last one was lost.
async function sharedBrowser(chromeBin, startMs, owner) {
  const home = sharedHome(chromeBin, owner);
  const deadline = Date.now() + startMs;
  let asked = 0;
  while (Date.now() < deadline) {
    let number = 0;
    try { number = Math.max(0, ...fs.readdirSync(home).map(Number)); } catch { /* none yet */ }
    const dir = path.join(home, String(number));
    const keeper = Number(read(path.join(dir, 'keeper')));
    const state = JSON.parse(read(path.join(dir, 'state.json')) ?? 'null');
    const lost = state?.failed ?? (keeper && !alive(keeper) ? 'lost its keeper' : null);
    if (lost && (state?.final || number >= SHARED_LAUNCHES)) {
      const what = `Chrome ${lost} (binary: ${chromeBin}, profile: ${path.join(dir, 'profile')})`;
      throw new Error(number === asked ? what : `Not launching Chrome again after: ${what}`);
    }
    if (state?.url && !lost) {
      return { url: state.url, pid: state.pid, state: path.join(dir, 'state.json'), profile: path.join(dir, 'profile') };
    }
    const wanted = !number || lost ? number + 1 : 0;
    if (wanted > asked) {
      asked = wanted;
      spawn(process.execPath, [fileURLToPath(import.meta.url), KEEP, chromeBin, home, String(wanted), String(owner)],
        { detached: true, stdio: 'ignore' }).unref();
    }
    await sleep(20);
  }
  throw new Error(`Chrome did not become ready within ${startMs / 1000} seconds (binary: ${chromeBin}, shared by this run)`);
}

async function openShared(chromeBin, startMs, owner) {
  const found = await sharedBrowser(chromeBin, startMs, owner);
  const track = tracker(chromeBin, found.profile);
  // What became of the browser is what its keeper saw; give it a moment to write that down.
  const dropped = async () => {
    let failed = null;
    for (let i = 0; i < 50 && !failed; i += 1) {
      failed = JSON.parse(read(found.state) ?? 'null')?.failed;
      if (!failed) await sleep(20);
    }
    track.fail(failed ? `${failed}, taking the browser this run shares` : 'closed its debugging connection');
  };
  const browser = connect(found.url, track, dropped);
  let page = null;
  let context = null;
  let closed = false;
  // Dropping the context closes every tab the test opened and forgets what they stored.
  const close = async () => {
    if (closed) return;
    closed = true;
    await sleep(50);
    await Promise.all([browser.lost(), page?.lost()]);
    page?.end();
    // A browser that stops answering must not hold the test for ever.
    const stuck = setTimeout(() => track.fail(`did not close a page within ${START_MS / 1000} seconds`), START_MS);
    try {
      if (context && !track.failure) await browser.send('Target.disposeBrowserContext', { browserContextId: context });
    } finally {
      clearTimeout(stuck);
      // A context not disposed above goes with this connection.
      browser.end();
      for (const p of track.pending.values()) p.reject(track.refused());
      track.pending.clear();
      track.closing = true;
    }
    if (track.failure) throw track.failure;
  };
  const late = setTimeout(() => track.fail(`did not open a page within ${startMs / 1000} seconds`), startMs);
  try {
    await browser.opened();
    ({ browserContextId: context } = await browser.send('Target.createBrowserContext', { disposeOnDetach: true }));
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank', browserContextId: context });
    page = connect(new URL(`/devtools/page/${targetId}`, found.url).href, track, dropped);
    page.on('Inspector.targetCrashed', () => track.fail('tab crashed'));
    await page.opened();
    await page.send('Inspector.enable');
  } catch (error) {
    await close().catch(() => {});
    throw error;
  } finally {
    clearTimeout(late);
  }
  return { send: page.send, on: page.on, evalJs: page.evalJs, close, pid: found.pid };
}

// A page in a browser. Pages of the machine's test browser share one process for the whole run, each in a context of
// its own, and `userDataDir` is then unused. Special flags, a start limit, another binary or `shared: false` get a
// browser of their own. GitHub's checks give every page its own browser, as before.
// `owner` is the process a shared browser lives as long as.
export async function openCdp(chromeBin, userDataDir, extra = [], { startMs, shared, owner = runOwner() } = {}) {
  const real = chromeBin === findChrome();
  shared ??= real && !extra.length && startMs === undefined && !process.env.GITHUB_ACTIONS;
  shared &&= ownHome(sharedHome(chromeBin, owner));
  const page = shared ? await openShared(chromeBin, startMs ?? START_MS, owner) : await openOwn(chromeBin, userDataDir, extra, startMs ?? START_MS);
  if (real) {
    try {
      await page.send('Page.enable');
      await page.send('Page.addScriptToEvaluateOnNewDocument', { source: CLIPBOARD });
    } catch (error) {
      await page.close().catch(() => {});
      throw error;
    }
  }
  return page;
}

// Tab resets the height observer. Even when the last transition has finished, the new observer
// can still be waiting for its first measurement. Let it see the current height before toggling.
export async function waitForCardHeights({ evalJs, until }, ...keys) {
  await evalJs(`window.heightsMeasured = false;
    requestAnimationFrame(() => {
      const pending = new Set(${JSON.stringify(keys)}.map((key) => card(key).querySelector('.card-body-sizer')));
      const observer = new ResizeObserver((entries) => {
        for (const { target, contentRect } of entries) {
          if ((contentRect.height === 0) === (target.dataset.collapsed === 'true')) pending.delete(target);
        }
        if (!pending.size) {
          observer.disconnect();
          window.heightsMeasured = true;
        }
      });
      for (const sizer of pending) observer.observe(sizer);
    })`);
  await until('window.heightsMeasured');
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
  // The owner looks elsewhere, and returns when the returned function is called. The window is minimised: another tab
  // in front hides this one in desktop Chrome, but not in the headless shell, where each tab has a window of its own.
  // Back in front, it also has the focus again, which desktop Chrome does not give a window for being restored.
  const away = async () => {
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    const window = (windowState) => cdp.send('Browser.setWindowBounds', { windowId, bounds: { windowState } });
    await window('minimized');
    await until(`document.visibilityState === 'hidden'`);
    return async () => {
      await window('normal');
      await cdp.send('Page.bringToFront');
      await until(`document.visibilityState === 'visible'`);
    };
  };
  return { ...cdp, until, press, resize, clean, errors, away };
}

const KEEP = '--keep-shared-browser';
if (process.argv[2] === KEEP && process.argv[1] === fileURLToPath(import.meta.url)) {
  const [chromeBin, home, number, owner] = process.argv.slice(3);
  await keep(chromeBin, home, number, Number(owner));
  process.exit(0);
}
