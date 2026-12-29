import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { findChrome, openBoardPage, openCdp, ownHome, sharedHome } from './chrome.js';
import { startBoard, TMP, tempDir } from './helpers.js';

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

test('the headless shell is preferred when installed, except on GitHub and over an explicit browser', (t) => {
  const cache = tempDir('shell-cache');
  const kept = ['GITHUB_ACTIONS', 'CHROME_BIN', 'PLAYWRIGHT_BROWSERS_PATH'].map((name) => [name, process.env[name]]);
  t.after(() => {
    for (const [name, value] of kept) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  delete process.env.CHROME_BIN;
  process.env.PLAYWRIGHT_BROWSERS_PATH = cache;
  const install = (revision) => {
    const dir = path.join(cache, `chromium_headless_shell-${revision}`, 'chrome-headless-shell-test');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'chrome-headless-shell'), '', { mode: 0o700 });
    return path.join(dir, 'chrome-headless-shell');
  };
  process.env.GITHUB_ACTIONS = 'true';
  const desktop = findChrome();
  const older = install(99);
  const newest = install(100);
  assert.equal(findChrome(), desktop);
  delete process.env.GITHUB_ACTIONS;
  assert.equal(findChrome(), newest);
  process.env.CHROME_BIN = older;
  assert.equal(findChrome(), older);
});

// What a page can leave behind for the next one in the same browser.
const LEFT = `(async () => ({
  local: { ...localStorage }, session: { ...sessionStorage }, cookie: document.cookie, caches: await caches.keys(),
  clipboard: await navigator.clipboard.readText(), width: innerWidth === 390,
  touch: [navigator.maxTouchPoints > 0, matchMedia('(pointer: coarse)').matches],
}))()`;
const NOTHING = { local: {}, session: {}, cookie: '', caches: [], clipboard: '', width: false, touch: [false, false] };

test('a page sees nothing another page left: sign-in, storage, cache, clipboard, window size or touch', { skip: !findChrome() && 'Chrome not installed' }, async (t) => {
  const board = await startBoard();
  t.after(() => board.close());
  await board.project('app');
  const token = await board.addAgent('bot');
  await board.act(token, 'write_card', { project: 'app', key: 'one', base: null, title: 'one', state: 'doing' });
  let served = 0;
  const assets = http.createServer((req, res) => {
    served += 1;
    res.writeHead(200, { 'content-type': 'text/html', 'cache-control': 'max-age=3600' }).end('cached');
  });
  assets.listen(0, '127.0.0.1');
  await once(assets, 'listening');
  t.after(() => { assets.closeAllConnections(); assets.close(); });
  const asset = `http://127.0.0.1:${assets.address().port}/asset`;

  const first = await openBoardPage(t, board, { width: 390, height: 700, mobile: true });
  await first.evalJs(`(async () => {
    localStorage.setItem('left', 'local'); sessionStorage.setItem('left', 'session'); document.cookie = 'left=cookie; max-age=60';
    await (await caches.open('left')).put('/left', new Response('cache'));
    await navigator.clipboard.writeText('copied');
  })()`);
  const held = await first.evalJs(LEFT);
  assert.ok(held.local['wb-session'], 'the first page is signed in');
  assert.deepEqual([held.local.left, held.session.left, held.cookie, held.clipboard, held.width, held.touch],
    ['local', 'session', 'left=cookie', 'copied', true, [true, true]]);
  assert.ok(held.caches.includes('left'));

  // The HTTP cache: the second reading of the asset in one page is not asked for again.
  const load = async (page) => {
    await page.send('Page.enable');
    await page.send('Page.navigate', { url: asset });
    for (let i = 0; i < 200 && !(await page.evalJs(`location.href === '${asset}' && document.body?.textContent === 'cached'`)); i += 1) {
      await new Promise((r) => setTimeout(r, 40));
    }
    await page.evalJs(`fetch('/asset').then((r) => r.text())`);
  };
  const next = async () => {
    const page = await openCdp(findChrome(), tempDir('next-page'));
    t.after(() => page.close());
    // GitHub's checks give each page a browser of its own.
    assert.equal(page.pid === first.pid, !process.env.GITHUB_ACTIONS);
    await page.send('Page.enable');
    await page.send('Page.navigate', { url: `${board.base}/` });
    for (let i = 0; i < 200 && !(await page.evalJs(`Boolean(document.querySelector('.sign-in-box'))`)); i += 1) {
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.equal(await page.evalJs(`Boolean(document.querySelector('.sign-in-box'))`), true, 'not signed in');
    const seen = await page.evalJs(LEFT);
    // The page's own service worker may have made its own cache.
    seen.caches = seen.caches.filter((name) => name === 'left');
    delete seen.local['wb-lang'];
    assert.deepEqual(seen, NOTHING);
    return page;
  };

  await load(first);
  const before = served;
  await first.evalJs(`fetch('/asset').then((r) => r.text())`);
  assert.equal(served, before, 'cached for the page that read it');
  await first.send('Page.navigate', { url: `${board.base}/` });
  // Beside the first page while it is open, and after it has gone.
  await load(await next());
  assert.ok(served > before, 'the asset was asked for again by another page');
  await first.close();
  await next();
});

test('a browser quits when the test that opened it is killed', { skip: !findChrome() && 'Chrome not installed' }, async () => {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { findChrome, openCdp } from ${JSON.stringify(new URL('./chrome.js', import.meta.url).href)};
    const page = await openCdp(findChrome(), ${JSON.stringify(path.join(TMP, 'killed-chrome'))}, [], { shared: false });
    console.log(await page.evalJs('1 + 1'), page.pid);
    setInterval(() => {}, 1000);
  `], { stdio: ['ignore', 'pipe', 'inherit'] });
  const [said] = await once(child.stdout, 'data');
  const [sum, pid] = String(said).trim().split(' ').map(Number);
  try {
    assert.equal(sum, 2);
    assert.ok(alive(pid));
    child.kill('SIGKILL');
    await once(child, 'exit');
    for (let i = 0; i < 100 && alive(pid); i += 1) await new Promise((r) => setTimeout(r, 100));
    assert.equal(alive(pid), false, 'the browser is still running');
  } finally {
    child.kill('SIGKILL');
    if (alive(pid)) process.kill(pid, 'SIGKILL');
  }
});

// A stand-in browser: it speaks just enough of the debugging protocol, and fails on request without ever crashing
// for real, so no system crash report is written.
const ISOLATION = ['--use-mock-keychain', '--password-store=basic', '--disable-breakpad', '--disable-background-networking'];
const BROWSER_OUTPUT = 'sample browser diagnostic that must stay private';

function standIn(body) {
  const http = require('node:http');
  const fs = require('node:fs');
  const argv = process.argv.slice(2);
  fs.appendFileSync(`${__filename}.launches`, `${JSON.stringify(argv)}\n`);
  if (MODE === 'die' || !ISOLATION.every((flag) => argv.includes(flag))) {
    process.stdout.write(BROWSER_OUTPUT);
    process.stderr.write(BROWSER_OUTPUT);
    process.exit(7);
  }
  setTimeout(() => process.exit(0), 30000);
  fs.writeFileSync(`${__filename}.pid`, String(process.pid));
  // It is asked to quit over the debugging pipe, and takes a moment to tidy up.
  const pipe = new (require('node:net').Socket)({ fd: 3 });
  let asked = '';
  pipe.on('error', () => {});
  pipe.on('data', (data) => {
    asked += data;
    if (!asked.endsWith('\0')) return;
    fs.writeFileSync(`${__filename}.asked`, asked);
    if (MODE === 'stuck') return;
    if (MODE === 'bad-exit') process.exit(11);
    // A signal that writes no system report.
    if (MODE === 'bad-signal') process.kill(process.pid, 'SIGTERM');
    else setTimeout(() => {
      fs.writeFileSync(`${__filename}.tidied`, '');
      process.exit(0);
    }, 200);
  });
  const server = http.createServer((req, res) => {
    if (MODE === 'deaf') return;
    res.end(JSON.stringify([{ type: 'page', webSocketDebuggerUrl: `ws://127.0.0.1:${server.address().port}/page` }]));
  });
  const reply = (socket, message) => {
    const data = Buffer.from(JSON.stringify(message));
    socket.write(Buffer.concat([Buffer.from([0x81, data.length]), data]));
  };
  server.on('upgrade', (req, socket) => {
    if (MODE === 'mute') socket.on('data', () => {});
    const accept = require('node:crypto').createHash('sha1')
      .update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.on('error', () => {});
    // Short masked text frames, one per chunk: all the tests send.
    socket.on('data', (frame) => {
      if (MODE === 'mute' || (frame[0] & 0x0f) !== 1) return;
      const mask = frame.subarray(2, 6);
      const message = JSON.parse(String(Buffer.from(frame.subarray(6).map((byte, i) => byte ^ mask[i % 4]))));
      if (message.method === 'Runtime.evaluate' && MODE === 'unanswered') return;
      if (message.method === 'Runtime.evaluate' && MODE === 'drop') {
        fs.writeFileSync(`${__filename}.received`, '');
        // Drops the connection and stays running.
        setTimeout(() => {
          socket.destroy();
          fs.writeFileSync(`${__filename}.dropped`, '');
        }, 100);
        return;
      }
      if (message.method === 'Runtime.evaluate' && MODE === 'quit') process.exit(9);
      if (MODE === 'shared' && message.params?.expression === 'die') process.exit(9);
      if (message.method === 'Runtime.evaluate' && MODE === 'tab-crash') reply(socket, { method: 'Inspector.targetCrashed', params: {} });
      else reply(socket, { id: message.id, result: {} });
    });
  });
  server.listen(0, '127.0.0.1', () => {
    const dir = argv.find((a) => a.startsWith('--user-data-dir=')).slice('--user-data-dir='.length);
    fs.writeFileSync(`${dir}/DevToolsActivePort`, `${server.address().port}\n/devtools/browser/stand-in\n`);
  });
}

function fakeChrome(mode) {
  const bin = path.join(tempDir('fake-chrome'), 'chrome.cjs');
  fs.writeFileSync(bin, `#!${process.execPath}
const MODE = ${JSON.stringify(mode)}, ISOLATION = ${JSON.stringify(ISOLATION)}, BROWSER_OUTPUT = ${JSON.stringify(BROWSER_OUTPUT)};
(${standIn})();
`, { mode: 0o700 });
  const launches = () => fs.readFileSync(`${bin}.launches`, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const said = (name) => (fs.existsSync(`${bin}.${name}`) ? fs.readFileSync(`${bin}.${name}`, 'utf8') : null);
  return { bin, launches, said };
}

const fake = { skip: process.platform === 'win32' && 'the stand-in needs a shebang', timeout: 15000 };

// A process that stands for a test run: the shared browser lives as long as it does.
function runStandIn(t) {
  const run = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  t.after(() => run.kill('SIGKILL'));
  return run;
}

async function gone(check, what) {
  for (let i = 0; i < 500 && check(); i += 1) await new Promise((r) => setTimeout(r, 20));
  assert.equal(check(), false, what);
}

test('a shared browser lost in use fails only the pages that had it, says why and leaves nothing behind', fake, async (t) => {
  const { bin, launches } = fakeChrome('shared');
  const run = runStandIn(t);
  const home = sharedHome(bin, run.pid);
  const open = async () => {
    const page = await openCdp(bin, tempDir('unused'), [], { shared: true, owner: run.pid });
    t.after(() => page.close().catch(() => {}));
    return page;
  };
  const lost = /exited unexpectedly with code 9, taking the browser this run shares/;
  const browsers = [];
  for (let launch = 1; launch <= 3; launch += 1) {
    const [a, b] = [await open(), await open()];
    browsers.push(a.pid);
    assert.equal(a.pid, b.pid);
    assert.equal(launches().length, launch, 'the lost browser was replaced, once for both pages');
    assert.deepEqual(await b.evalJs('1'), undefined);
    await assert.rejects(a.evalJs('die'), lost);
    await assert.rejects(b.evalJs('1'), lost);
    await assert.rejects(a.close(), lost);
    await assert.rejects(b.close(), lost);
  }
  await assert.rejects(open(), /Not launching Chrome again after: Chrome exited unexpectedly with code 9/);
  assert.equal(launches().length, 3);
  assert.equal(new Set(browsers).size, 3);
  run.kill('SIGKILL');
  await gone(() => fs.existsSync(home), 'the run left its browser directory');
  for (const pid of browsers) assert.equal(alive(pid), false);
});

test('a shared browser that cannot start is not launched again', fake, async (t) => {
  const { bin, launches } = fakeChrome('die');
  const run = runStandIn(t);
  const open = () => openCdp(bin, tempDir('unused'), [], { shared: true, owner: run.pid });
  await assert.rejects(open(), /exited unexpectedly with code 7/);
  await assert.rejects(open(), /Not launching Chrome again after.*code 7/);
  assert.equal(launches().length, 1);
  run.kill('SIGKILL');
  await gone(() => fs.existsSync(sharedHome(bin, run.pid)), 'the run left its browser directory');
});

for (const [how, make] of [
  ['open to others', (home) => { fs.mkdirSync(home); fs.chmodSync(home, 0o755); }],
  ['a link', (home) => fs.symlinkSync(tempDir('elsewhere'), home)],
]) {
  test(`a shared directory that is ${how} is left alone, and the page gets a browser of its own`, fake, async (t) => {
    const { bin, launches } = fakeChrome('ok');
    const run = runStandIn(t);
    const home = sharedHome(bin, run.pid);
    make(home);
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const profile = tempDir('own-profile');
    const page = await openCdp(bin, profile, [], { shared: true, owner: run.pid });
    t.after(() => page.close());
    assert.ok(launches()[0].includes(`--user-data-dir=${profile}`));
    assert.deepEqual(fs.readdirSync(home), []);
  });
}

test('a shared directory of another user is not used', fake, (t) => {
  const home = path.join(tempDir('homes'), 'shared');
  assert.equal(ownHome(home), true, 'made here, it is one\'s own');
  assert.equal(ownHome(home), true);
  t.mock.method(process, 'getuid', () => fs.statSync(home).uid + 1);
  assert.equal(ownHome(home), false);
});

for (const how of ['the run is killed', 'its keeper is interrupted']) {
  test(`a shared browser quits and tidies up when ${how}`, fake, async (t) => {
    const { bin, said } = fakeChrome('shared');
    const run = runStandIn(t);
    const home = sharedHome(bin, run.pid);
    const page = await openCdp(bin, tempDir('unused'), [], { shared: true, owner: run.pid });
    t.after(() => page.close().catch(() => {}));
    const keeper = Number(fs.readFileSync(path.join(home, '1', 'keeper'), 'utf8'));
    if (how === 'the run is killed') run.kill('SIGKILL');
    else process.kill(keeper, 'SIGINT');
    await gone(() => alive(page.pid) || alive(keeper), 'still running');
    await gone(() => fs.existsSync(home), 'left its directory');
    assert.equal(said('tidied'), '', 'asked to quit and let finish');
    await assert.rejects(page.evalJs('1'), /closed its debugging connection/);
  });
}

test('the browser starts with the isolation flags and keeps its profile and sandbox', fake, async (t) => {
  const { bin, launches } = fakeChrome('ok');
  const profile = tempDir('fake-profile');
  // Task runners set CI on a developer's machine too. Only the Linux CI runner needs the sandbox off.
  const ci = process.env.CI;
  t.after(() => {
    if (ci === undefined) delete process.env.CI;
    else process.env.CI = ci;
  });
  process.env.CI = '1';
  const page = await openCdp(bin, profile, ['--password-store=gnome-libsecret']);
  t.after(() => page.close());
  const [argv] = launches();
  for (const flag of ISOLATION) assert.ok(argv.includes(flag), flag);
  // Chrome takes the last of a repeated switch, so a caller cannot put the system password store back.
  assert.equal(argv.findLast((a) => a.startsWith('--password-store=')), '--password-store=basic');
  assert.ok(argv.includes(`--user-data-dir=${profile}`));
  assert.equal(argv.includes('--no-sandbox'), process.platform === 'linux');
  await page.close();
  await page.close();
});

test('a browser that exits at startup fails at once, keeps its output to itself and is not launched again', fake, async () => {
  const { bin, launches } = fakeChrome('die');
  const profile = tempDir('fake-profile');
  const started = Date.now();
  await assert.rejects(openCdp(bin, profile), (error) => {
    assert.match(error.message, /exited unexpectedly with code 7/);
    assert.ok(error.message.includes(bin) && error.message.includes(profile));
    assert.ok(!`${error.message}${error.stack}`.includes(BROWSER_OUTPUT));
    return true;
  });
  assert.ok(Date.now() - started < 10000, 'waited for the debugging port of a dead browser');
  await assert.rejects(openCdp(bin, tempDir('fake-profile')), /Not launching Chrome again.*code 7/);
  assert.equal(launches().length, 1);
});

test('a browser that cannot be run says why', fake, async () => {
  await assert.rejects(openCdp(path.join(TMP, 'no-such-chrome'), tempDir('fake-profile')), /could not start: ENOENT/);
});

for (const [mode, what] of [['quit', /exited unexpectedly with code 9/], ['tab-crash', /tab crashed/]]) {
  test(`${mode}: a browser lost in use fails the waiting call, close and later launches`, fake, async (t) => {
    const { bin, launches } = fakeChrome(mode);
    const page = await openCdp(bin, tempDir('fake-profile'));
    t.after(() => page.close().catch(() => {}));
    await assert.rejects(page.evalJs('1'), what);
    await assert.rejects(page.send('Page.enable'), what);
    await assert.rejects(page.close(), what);
    await assert.rejects(openCdp(bin, tempDir('fake-profile')), /Not launching Chrome again/);
    assert.equal(launches().length, 1);
  });
}

// Node 26 closes unused connections as soon as server.close() starts. Probe the
// runtime so we still exercise the full preconnect grace period where it exists.
async function closesUnusedImmediately() {
  const server = http.createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const client = net.connect(server.address().port, '127.0.0.1');
  const [socket] = await once(server, 'connection');
  server.close();
  const closed = socket.destroyed;
  client.destroy();
  socket.destroy();
  return closed;
}

test('a board closes past a spare browser connection and still answers requests under way', { timeout: 10000 }, async (t) => {
  const immediate = await closesUnusedImmediately();
  const board = await startBoard();
  const { host, port } = new URL(board.base);
  const open = () => {
    const socket = net.connect(Number(port), '127.0.0.1');
    socket.on('error', () => {});
    t.after(() => socket.destroy());
    return socket;
  };
  // A browser connects ahead of need and may never send anything.
  const spare = open();
  const spareClosed = once(spare, 'close');
  const writing = open();
  writing.write(`POST /owner/login HTTP/1.1\r\nHost: ${host}\r\nContent-Type: application/json\r\n`
    + 'Content-Length: 13\r\nConnection: close\r\n\r\n{"token"');
  const late = open();
  if (immediate) late.write('GET ');
  // Once a later connection is answered, the server holds the earlier ones.
  await (await fetch(`${board.base}/demo`)).text();
  const closed = board.close();
  // Finish the request line after shutdown starts. Where Node keeps idle
  // connections open, even the first byte arrives during the grace period.
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(late.destroyed, false);
  const response = once(late, 'data');
  late.write(`${immediate ? '' : 'GET '}/healthz HTTP/1.1\r\nHost: ${host}\r\nConnection: close\r\n\r\n`);
  const [answer] = await response;
  assert.match(String(answer), /^HTTP\/1\.1 200 /);
  // This one takes longer than silent connections are waited for.
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(writing.destroyed, false);
  const login = once(writing, 'data');
  writing.write(':"x"}');
  const [reply] = await login;
  assert.match(String(reply), /^HTTP\/1\.1 403 /);
  await Promise.all([spareClosed, closed]);
});

test('close asks the browser to quit and lets it finish', fake, async () => {
  const { bin, said } = fakeChrome('ok');
  const page = await openCdp(bin, tempDir('fake-profile'));
  await page.close();
  assert.equal(said('asked'), `${JSON.stringify({ id: 1, method: 'Browser.close' })}\0`);
  assert.equal(said('tidied'), '', 'killed before it had finished');
  assert.equal(alive(page.pid), false);
});

test('a browser that will not quit is killed after a short wait', fake, async () => {
  const { bin, said } = fakeChrome('stuck');
  const page = await openCdp(bin, tempDir('fake-profile'));
  const started = Date.now();
  await page.close();
  const took = Date.now() - started;
  assert.ok(said('asked'), 'was not asked first');
  assert.ok(took >= 2500 && took < 8000, `took ${took}ms`);
  assert.equal(alive(page.pid), false);
});

for (const [mode, what] of [['bad-exit', /exited unexpectedly with code 11/], ['bad-signal', /exited unexpectedly with SIGTERM/]]) {
  test(`${mode}: a browser that fails while quitting is still reported`, fake, async () => {
    const { bin, launches } = fakeChrome(mode);
    const page = await openCdp(bin, tempDir('fake-profile'));
    await assert.rejects(page.close(), what);
    await assert.rejects(openCdp(bin, tempDir('fake-profile')), /Not launching Chrome again/);
    assert.equal(launches().length, 1);
  });
}

for (const mode of ['deaf', 'mute']) {
  test(`${mode}: a browser that stops answering while it starts is given up on`, fake, async (t) => {
    const { bin, said } = fakeChrome(mode);
    t.after(() => {
      const pid = Number(said('pid'));
      if (pid && alive(pid)) process.kill(pid, 'SIGKILL');
    });
    await assert.rejects(openCdp(bin, tempDir('fake-profile'), [], { startMs: 1500 }), /did not become ready within 1.5 seconds/);
    for (let i = 0; i < 50 && alive(Number(said('pid'))); i += 1) await new Promise((r) => setTimeout(r, 20));
    assert.equal(alive(Number(said('pid'))), false, 'left running');
  });
}

// close() may come just as the connection drops: after this process has noticed, or before it has had the chance.
for (const noticed of [true, false]) {
  test(`a connection lost before close is reported${noticed ? '' : ', even if not yet noticed'}`, fake, async (t) => {
    const { bin, said } = fakeChrome('drop');
    const page = await openCdp(bin, tempDir('fake-profile'));
    t.after(() => page.close().catch(() => {}));
    const lost = /closed its debugging connection/;
    const reply = assert.rejects(page.evalJs('1'), lost);
    while (said('received') === null) await new Promise((r) => setTimeout(r, 5));
    if (noticed) {
      while (said('dropped') === null) await new Promise((r) => setTimeout(r, 5));
      await new Promise((r) => setTimeout(r, 50));
    } else {
      // Holds the event loop until the other end has gone, from an I/O callback: nothing then reads the connection
      // before close() unless close() waits.
      await fs.promises.stat(bin);
      const until = Date.now() + 5000;
      while (said('dropped') === null) assert.ok(Date.now() < until, 'never dropped');
    }
    await assert.rejects(page.close(), lost);
    await reply;
    await assert.rejects(openCdp(bin, tempDir('fake-profile')), /Not launching Chrome again/);
  });
}

test('a call still unanswered at close is refused, and so is a later one', fake, async () => {
  const { bin } = fakeChrome('unanswered');
  const page = await openCdp(bin, tempDir('fake-profile'));
  const unanswered = /closed before it answered/;
  const reply = assert.rejects(page.evalJs('1'), unanswered);
  await page.close();
  await reply;
  await assert.rejects(page.send('Page.enable'), unanswered);
});
