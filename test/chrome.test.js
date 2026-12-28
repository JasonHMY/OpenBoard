import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import { test } from 'node:test';
import { findChrome, openCdp } from './chrome.js';
import { startBoard, TMP, tempDir } from './helpers.js';

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

test('a browser quits when the test that opened it is killed', { skip: !findChrome() && 'Chrome not installed' }, async () => {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { findChrome, openCdp } from ${JSON.stringify(new URL('./chrome.js', import.meta.url).href)};
    const page = await openCdp(findChrome(), ${JSON.stringify(path.join(TMP, 'killed-chrome'))});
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
      if (message.method === 'Runtime.evaluate' && MODE === 'tab-crash') reply(socket, { method: 'Inspector.targetCrashed', params: {} });
      else reply(socket, { id: message.id, result: {} });
    });
  });
  server.listen(0, '127.0.0.1', () => {
    const dir = argv.find((a) => a.startsWith('--user-data-dir=')).slice('--user-data-dir='.length);
    fs.writeFileSync(`${dir}/DevToolsActivePort`, `${server.address().port}\n`);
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
