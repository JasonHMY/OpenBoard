import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { migrate } from '../src/db.js';
import { findChrome, openBoardPage } from './chrome.js';
import { REPO, run, startBoard, tempDir } from './helpers.js';

const now = () => Math.floor(Date.now() / 1000);
const sample = (name) => ({ name, at: now(), cpu: 0, memory: 100, disk: 90 });
const put = '/api/v1/me/computer';
const history = '/owner/computers?id=alpha';
const change = '/owner/computers';
async function boardFor(t) {
  const b = await startBoard();
  t.after(() => b.close());
  b.ownerCall = await b.owner();
  b.state = async () => (await b.ownerCall('GET', '/owner/state')).data.agents;
  b.request = async (token, url = put, body = sample(), method = 'PUT') => {
    const r = await fetch(b.base + url, {
      method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body),
    });
    return { status: r.status, data: await r.json() };
  };
  return b;
}

test('only an owner can see, remove and allow reports again, even while the schedule runs', async (t) => {
  const b = await boardFor(t);
  const a = await b.addAgent('alpha');
  const other = await b.addAgent('beta');
  assert.ok((await b.state()).every(x => !('computer' in x)));
  assert.deepEqual(await b.request(a), { status: 200, data: { ok: true } });
  assert.equal((await b.request(other, put, sample('Studio'))).status, 200);
  const [first, second] = await b.state();
  assert.equal(first.computer.name, 'Computer 1');
  assert.equal(first.last_seen_at, null);
  assert.equal(second.computer.name, 'Studio');
  assert.equal(first.computer.history, undefined);
  assert.equal((await b.ownerCall('GET', history)).data.points.length, 1);
  for (const token of [a, other, 'invalid']) {
    for (const url of [history, '/owner/state']) assert.equal((await b.request(token, url, null, 'GET')).status, 401);
    assert.equal((await b.request(token, change, { id: 'alpha', removed: true }, 'POST')).status, 401);
  }
  assert.equal((await b.request('invalid')).status, 401);
  assert.equal((await b.request(a)).status, 429);
  assert.equal((await b.request(other, put, { ...sample(), id: 'alpha' })).status, 400);
  assert.ok(!JSON.stringify((await b.request(other, '/api/v1/me', null, 'GET')).data).includes('Studio'));
  assert.ok(!JSON.stringify((await b.admin('GET', '/admin/agents')).data).includes('Studio'));
  const set = (removed) => b.ownerCall('POST', change, { id: 'alpha', removed });
  assert.equal((await set('true')).status, 400);
  assert.equal((await set(true)).status, 200);
  assert.equal((await b.request(a)).status, 403);
  assert.equal((await b.ownerCall('GET', history)).status, 404);
  assert.deepEqual((await b.state())[0].computer, { removed: true });
  assert.equal((await set(false)).status, 200);
  assert.equal((await b.state())[0].computer, undefined);
  assert.equal((await b.request(a)).status, 200);
  await b.ownerCall('POST', '/owner/agents/access/off', { id: 'beta' });
  assert.equal((await b.request(other)).status, 403);
  await b.ownerCall('POST', '/owner/agents/revoke', { id: 'alpha' });
  assert.equal((await b.request(a)).status, 401);
  assert.equal((await b.ownerCall('GET', history)).status, 404);
  assert.equal((await b.state())[0].computer, undefined);
});

test('rejects extra data, bad names, values and timestamps, and limits request bytes', async (t) => {
  const b = await boardFor(t);
  const token = await b.addAgent('alpha');
  for (const patch of [
    { path: '/' }, { history: [] }, { at: now() - 301 }, { at: now() + 61 }, { at: 1.5 },
    { name: null }, { name: ' ' }, { name: 'a'.repeat(49) }, { name: 'a\nb' }, { name: '\ud800' },
    { cpu: -1 }, { cpu: 12.345 }, { memory: '50' }, { disk: 101 }, { disk: null }, { cpu: undefined },
  ]) assert.equal((await b.request(token, put, { ...sample(), ...patch })).status, 400, JSON.stringify(patch));
  for (const name of [token, b.adminKey]) {
    assert.equal((await b.request(token, put, sample(name))).status, 400);
  }
  assert.equal((await b.request(token, put, sample('x'.repeat(1024)))).status, 413);
  assert.equal((await b.state())[0].computer, undefined);
});

test('upgrade adds optional columns, repeat migration and old writes keep the same data', async (t) => {
  const b = await boardFor(t);
  const token = await b.addAgent('alpha');
  for (const name of ['computer', 'computer_history']) await b.pool.query('alter table agents drop column ' + name);
  await migrate(b.pool);
  assert.equal((await b.request(token)).status, 200);
  await b.pool.query("update agents set label = 'Kept' where id = 'alpha'");
  await migrate(b.pool);
  const [a] = await b.state();
  assert.equal(a.label, 'Kept');
  assert.equal(a.computer.disk, 90);
});

test('first reports race for 16 stable slots and removal frees one', async (t) => {
  const b = await boardFor(t);
  const tokens = [];
  for (let n = 0; n < 17; n++) tokens.push(await b.addAgent('worker-' + n));
  const results = await Promise.all(tokens.map(token => b.request(token)));
  assert.equal(results.filter(r => r.status === 200).length, 16);
  const refused = results.findIndex(r => r.status === 409);
  assert.ok(refused >= 0);
  const agents = (await b.state()).filter(a => a.computer);
  assert.equal(new Set(agents.map(a => a.computer.name)).size, 16);
  await b.ownerCall('POST', change, { id: agents[0].id, removed: true });
  assert.equal((await b.request(tokens[refused])).status, 200);
});

test('five-minute points expire after a day even for a silent computer, latest reading is separate', async (t) => {
  const { saveComputer, computerHistory, pruneComputers } = await import('../src/computers.js');
  const b = await boardFor(t);
  await b.addAgent('alpha');
  const start = now() - 86400;
  const save = (delta, at = start + delta) => saveComputer(b.pool, 'alpha', { ...sample('Studio'), at }, null, start + delta);
  await save(0);
  await save(60);
  await assert.rejects(save(120, start), { status: 400 });
  await save(300);
  const read = async delta => (await computerHistory(b.pool, 'alpha', start + delta)).points;
  assert.deepEqual((await read(300)).map(p => p.at), [start, start + 300]);
  assert.equal((await read(86400)).length, 1);
  const points = Array.from({ length: 288 }, (_, i) => ({ ...sample(), at: start + i * 300 + 1 }));
  await b.pool.query("update agents set computer_history = $1 where id = 'alpha'", [{ points }]);
  await save(86400, start + 86401);
  assert.equal((await read(86400)).length, 288);
  await pruneComputers(b.pool, start + 2 * 86400 + 1);
  const { rows: [row] } = await b.pool.query('select computer, computer_history from agents');
  assert.equal(row.computer_history, null);
  assert.equal(row.computer.name, 'Studio');
});

test('board computer uses the agent token and sends only the requested fields', async (t) => {
  const { linuxMemory } = await import('../src/computer-collect.js');
  assert.equal(linuxMemory('MemTotal: 2000 kB\nMemFree: 50 kB\nMemAvailable: 500 kB'), 75);
  assert.throws(() => linuxMemory('MemTotal: 0 kB'));
  const b = await boardFor(t);
  const home = tempDir('computer');
  const env = { PATH: process.env.PATH, HOME: home, BOARD_ROOT: home, BOARD_HOME: home, BOARD_URL: b.base };
  const cli = (...args) => run(process.execPath, [path.join(REPO, 'src/cli.js'), 'computer', ...args], { env });
  const dir = path.join(home, 'agents');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'wb-agent.alpha.token'), await b.addAgent('alpha'), { mode: 0o600 });
  const preview = await cli('--dry-run');
  assert.equal(preview.code, 0, preview.err);
  const data = JSON.parse(preview.out);
  assert.deepEqual(Object.keys(data).sort(), ['at', 'cpu', 'disk', 'memory']);
  assert.ok(Math.abs(data.at - now()) < 30);
  for (const val of [data.cpu, data.memory, data.disk]) assert.ok(val >= 0 && val <= 100);
  assert.equal((await b.state())[0].computer, undefined);
  const sent = await cli('--as', 'alpha', '--name', 'Build server');
  assert.equal(sent.code, 0, sent.err);
  assert.deepEqual(JSON.parse(sent.out), { ok: true });
  assert.equal((await b.state())[0].computer.name, 'Build server');
});

test('readings follow the board, show warnings without extra copy, and fetch trends on keyboard expansion', {
  skip: !findChrome() && 'Chrome not installed',
}, async t => {
  const b = await boardFor(t);
  await b.project('app');
  const a = await b.addAgent('alpha');
  await b.act(a, 'write_card', { project: 'app', key: 'one', base: null, title: 'Build the app', state: 'doing' });
  const page = await openBoardPage(t, b, { before: `
    window.reads = 0;
    const request = window.fetch;
    window.fetch = (url, opts) => {
      if (String(url).startsWith('/owner/computers?')) reads++;
      return request(url, opts);
    };` });
  const js = page.evalJs;
  assert.equal(await js("!!el('.computers')"), false);
  await b.request(a, put, sample('Studio'));
  await b.request(await b.addAgent('beta'), put, { ...sample('B'.repeat(48)), disk: 89.9, cpu: 99.9, memory: 99.9 });
  await js('poll()');
  await page.until("all('#side-scroll .computers summary').length === 2");
  assert.equal(await js('reads'), 0);
  assert.equal(await js("el('.computers summary').innerText.includes('null')"), false);
  assert.equal(await js("el('.computers bdi').getBoundingClientRect().left === el('.computer-values').getBoundingClientRect().left"), true);
  assert.equal(await js("el('.computers summary').querySelectorAll('svg').length"), 0);
  assert.equal(await js("all('.computer-full').length"), 1);
  assert.equal(await js("el('.computer-full .sr-only').textContent"), 'Disk almost full');
  assert.equal(await js("all('.computer-values').every(e => e.scrollWidth <= e.clientWidth)"), true);
  await js("el('.computers summary').focus()");
  await page.press('Enter', 'Enter', 13, '\r');
  await page.until("all('.computer-plot svg[role=img]').length === 3");
  assert.equal(await js('reads'), 1);
  assert.equal(await js("all('.computer-plot .computer-area').length"), 2);
  assert.equal(await js("all('.computer-plot svg').every(s => s.getAttribute('viewBox') === '0 0 288 100')"), true);
  assert.equal(await js("el('.computer-meter rect').getAttribute('width')"), '90%');
  assert.equal(await js("el('.computer-area').closest('svg').getBoundingClientRect().height"), 28);
  assert.equal(await js("el('.computer-values').offsetWidth"), 0);
  assert.equal(await js("getComputedStyle(el('.computer-plot svg')).backgroundImage.includes('radial-gradient')"), true);
  assert.equal(await js("all('.computer-plot b').map(e=>e.textContent).join()"), '0%,100%,90%');
  assert.ok(await js("el('.computer-hint').offsetHeight <= 52"), 'removal hint fits in three lines');
  assert.equal(await js("el('.computer-control').getAttribute('aria-describedby') === el('.computer-hint').id"), true);
  const tree = await page.send('Accessibility.getFullAXTree');
  assert.ok(tree.nodes.some(n => n.name?.value?.includes('Disk almost full')));
  assert.ok(tree.nodes.some(n => n.role?.value === 'image' && n.name?.value?.includes('CPU')));
  await js('poll()');
  assert.equal(await js("document.activeElement === el('.computers summary')"), true);
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
  await page.resize(768, 1024);
  await page.until("el('.col > .computers details[open]')");
  assert.ok(await js("el('.computers details:not([open]) .computer-values').offsetWidth <= 360"));
  await page.resize(320, 720);
  await page.until("el('.col > .computers details[open]')");
  assert.equal(await js('document.documentElement.scrollWidth <= innerWidth'), true);
  assert.equal(await js("getComputedStyle(el('.computers summary'), '::before').transitionDuration"), '0s');
  await js("el('#lang-top').click()");
  await page.until("el('.computers').getAttribute('aria-label') !== 'Computers'");
  await js('window.later = Date.now() + 181000; Date.now = () => later; poll()');
  await page.until("el('.computer-old') && !el('.computer-full')");
  assert.equal(await js("getComputedStyle(el('.computer-old')).color === getComputedStyle(el('.computer-values b')).color"), true);
  assert.equal(await js("getComputedStyle(el('.computer-meter rect')).fill === getComputedStyle(el('.computer-old')).color"), true);
  const at = (await b.state())[0].computer.at;
  await js(`window.later = ${at * 1000 + 86400000}; poll()`);
  await page.until("el('.computer-old').textContent.includes('\\u6628\\u5929')");
  await js("el('.computer-control').click()");
  await page.until("all('.computers details').length === 1 && el('.ds-toast-stack__action')");
  await js("poll()");
  assert.equal(await js("all('.computers details').length"), 1);
  assert.equal((await b.state())[0].computer.disk, 90);
  await js("el('.ds-toast-stack__action').click()");
  await page.until("all('.computers details').length === 2");
  assert.equal((await b.ownerCall('GET', history)).data.points.length, 1);
  await js("el('.computers summary').click()");
  await page.until("el('.computers details[open] .computer-control')");
  await js("el('.computer-control').click()");
  await page.until("!el('.ds-toast-stack__item:not([data-leaving])') && all('.computers details').length === 1");
  await js("el('#lang-top').click(); el('#agents-side').click()");
  await page.until("el('.agents-table .computer-control')");
  assert.equal((await b.state())[0].computer.removed, true);
  assert.equal(await js("el('.table-wrap').scrollWidth <= el('.table-wrap').clientWidth"), true);
  await js("el('.agents-table .computer-control').click()");
  await page.until("!el('.agents-table .computer-control')");
  assert.equal((await b.state())[0].computer, undefined);
  assert.equal((await b.request(a)).status, 200);
  await js('poll()');
  await page.until("all('.computers summary').length === 2");
  await page.clean();
});

test('the command measures the host even when other commands use Docker', async () => {
  const home = tempDir('host-computer');
  const result = await run(path.join(REPO, 'bin/board'), ['--as', 'alpha', 'computer', '--dry-run'], {
    env: { PATH: process.env.PATH, HOME: home, BOARD_USE_DOCKER: '1', BOARD_DOCKER: 'no-docker-here' },
  });
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(Object.keys(JSON.parse(result.out)).sort(), ['at', 'cpu', 'disk', 'memory']);
});

test('upgrade rehearsal leaves expired readings byte-for-byte intact until listening', async t => {
  const { createApp } = await import('../src/server.js');
  const b = await boardFor(t);
  await b.addAgent('alpha');
  const history = { points: [{ at: now() - 86401, cpu: 20, memory: 50, disk: 30 }] };
  await b.pool.query('update agents set computer_history = $1', [history]);
  const read = async () => (await b.pool.query('select cast(computer_history as text) as raw from agents')).rows[0].raw;
  const original = await read();
  const app = await createApp(b.config, { log: () => {} });
  t.after(() => app.close());
  assert.equal(await read(), original);
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  for (let i = 0; i < 100 && await read(); i++) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(await read(), null);
});

test('pruning also clears an empty history', async t => {
  const { pruneComputers } = await import('../src/computers.js');
  const b = await boardFor(t);
  await b.addAgent('alpha');
  await b.pool.query('update agents set computer_history = $1', [{ points: [] }]);
  await pruneComputers(b.pool);
  assert.equal((await b.pool.query('select computer_history from agents')).rows[0].computer_history, null);
});

test('Mac memory excludes reclaimable pages and fails closed on incomplete vm_stat', async () => {
  const { macosMemory } = await import('../src/computer-collect.js');
  const info = [
    'Mach Virtual Memory Statistics: (page size of 16384 bytes)',
    'Anonymous pages: 500.', 'Pages purgeable: 100.', 'Pages wired down: 80.',
    'Pages occupied by compressor: 46.', 'File-backed pages: 300.',
  ].join('\n');
  assert.equal(macosMemory(info, 16384000), 52.6);
  assert.equal(macosMemory(info.replace('16384', '4096'), 4096000), 52.6);
  for (const bad of ['', info.replace('46.', ''), info.replace('500.', 'oops'), info.replace('100.', '900.')]) {
    assert.throws(() => macosMemory(bad, 16384000));
  }
  assert.throws(() => macosMemory(info, 2000));
});

test('disk use excludes reserved blocks as df does', async () => {
  const { diskUse } = await import('../src/computer-collect.js');
  assert.equal(diskUse({ blocks: 1000, bfree: 107, bavail: 57 }), 94);
  assert.equal(diskUse({ blocks: 1000, bfree: 50, bavail: 0 }), 100);
  assert.equal(diskUse({ blocks: 1000, bfree: 200, bavail: 200 }), 80);
  assert.throws(() => diskUse({ blocks: 1000, bfree: 50, bavail: -1 }));
});

test('computer uploads carry a 15 second deadline', async t => {
  const { main } = await import('../src/cli.js');
  const { writeToken } = await import('../src/install.js');
  const home = tempDir('report-timeout');
  writeToken(home, 'alpha', 'wba_' + 'a'.repeat(43));
  const timeout = t.mock.method(AbortSignal, 'timeout');
  let received;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    received = init.signal;
    throw new Error('offline');
  });
  await assert.rejects(main(['computer', '--as', 'alpha'], { HOME: home, BOARD_HOME: home, BOARD_ROOT: home }), /Cannot reach/);
  assert.ok(received instanceof AbortSignal);
  assert.ok(timeout.mock.calls.some(c => c.arguments[0] === 15000 && c.result === received));
});

test('offline refresh keeps the charts, dims them and waits for reconnection', { skip: !findChrome() }, async t => {
  const b = await boardFor(t);
  const a = await b.addAgent('alpha');
  await b.project('app');
  await b.act(a, 'write_card', { project: 'app', key: 'one', base: null, title: 'First task', state: 'doing' });
  const page = await openBoardPage(t, b, { before: `
    window.chartReads = 0;
    const realFetch = window.fetch;
    window.fetch = (url, options) => {
      if (url.startsWith('/owner/computers?')) chartReads++;
      if (window.offline && url.startsWith('/owner/')) return Promise.reject(new Error('offline'));
      return realFetch(url, options);
    };` });
  await b.request(a, put, sample('Studio'));
  const js = page.evalJs;
  await js('poll()');
  await js("el('.computers summary').click()");
  await page.until("all('.computer-plot').length === 3");
  await js("window.offline = true; window.later = Date.now() + 65000; Date.now = () => later; poll()");
  await js('poll()');
  await js('poll()');
  assert.equal(await js("all('.computer-plot').length"), 3);
  assert.equal(await js('chartReads'), 1);
  assert.ok(await js("Number(getComputedStyle(el('.computer-plots')).opacity) < 1"));
  await js('window.offline = false; poll()');
  await page.until("chartReads === 2 && getComputedStyle(el('.computer-plots')).opacity === '1'");
  await page.clean();
});

test('a phone folds four or more computers and surfaces only fresh alerts', { skip: !findChrome() }, async t => {
  const b = await boardFor(t);
  const a = await b.addAgent('alpha');
  await b.project('app');
  await b.act(a, 'write_card', { project: 'app', key: 'one', base: null, title: 'First task', state: 'doing' });
  const page = await openBoardPage(t, b, { width: 390, height: 844, mobile: true });
  const js = page.evalJs;
  for (let i = 1; i <= 3; i++) await b.request(await b.addAgent('worker-' + i), put, { ...sample(), disk: 32 });
  await js('poll()');
  assert.equal(await js("all('.computers summary').filter(e => e.checkVisibility()).length"), 3);
  await b.request(a, put, sample('Studio'));
  await js('poll()');
  assert.equal(await js("el('.computers').offsetHeight <= 52"), true);
  assert.match(await js("el('.computer-group summary').innerText"), /4 computers.*90%/s);
  await js("el('.computer-group summary').click(); poll()");
  assert.equal(await js("all('[data-computer] summary').filter(e => e.checkVisibility()).length"), 4);
  await js("el('.computer-group summary').click(); window.later = Date.now() + 181000; Date.now = () => later; poll()");
  assert.equal(await js("!!el('.computer-group > summary .computer-full')"), false);
  await page.resize(1280, 820);
  await page.until("all('#side-scroll [data-computer] summary').filter(e=>e.checkVisibility()).length === 4");
  await page.clean();
});

test('phone undo reopens the group and focuses the restored fourth computer', { skip: !findChrome() }, async t => {
  const b = await boardFor(t);
  await b.project('app');
  for (let i = 1; i <= 4; i++) {
    const agent = await b.addAgent('worker-' + i);
    if (i === 1) await b.act(agent, 'write_card', { project: 'app', key: 'one', base: null, title: 'Task', state: 'doing' });
    await b.request(agent);
  }
  const page = await openBoardPage(t, b, { width: 390, height: 844, mobile: true });
  const js = page.evalJs;
  await js("el('.computer-group > summary').click(); el('[data-computer=worker-4] summary').click()");
  await page.until("el('[data-computer=worker-4] .computer-plot')");
  await js("el('[data-computer=worker-4] .computer-control').click()");
  assert.equal(await js("!el('.computer-group') && all('[data-computer]').length === 3"), true);
  await js("el('.ds-toast-stack__action').click(); poll()");
  assert.equal(await js("el('.computer-group').open"), true);
  assert.equal(await js("document.activeElement === el('[data-computer=worker-4] summary')"), true);
  assert.equal(await js("document.activeElement.checkVisibility()"), true);
  await page.clean();
});

test('single samples and lines at zero and full usage fit inside the rounded chart', { skip: !findChrome() }, async t => {
  const b = await boardFor(t);
  const agent = await b.addAgent('alpha');
  await b.project('app');
  await b.act(agent, 'write_card', { project: 'app', key: 'one', base: null, title: 'Task', state: 'doing' });
  const { saveComputer } = await import('../src/computers.js');
  const at = now();
  await saveComputer(b.pool, 'alpha', { ...sample(), at }, null, at);
  const page = await openBoardPage(t, b, { before: `Date.now = () => ${at * 1000}` });
  const js = page.evalJs;
  await js("el('.computers summary').click()");
  await page.until("all('.computer-line').length === 2");
  // Measure in screen pixels: the stroke is non-scaling, and the plot clips its rounded corners.
  const fits = `all('.computer-line').every(line => {
    const box = line.ownerSVGElement.getBoundingClientRect();
    const radius = parseFloat(getComputedStyle(line.ownerSVGElement).borderRadius);
    const half = parseFloat(getComputedStyle(line).strokeWidth) / 2;
    return [0, line.getTotalLength()].every(distance => {
      const p = line.getPointAtLength(distance).matrixTransform(line.getScreenCTM());
      const dx = Math.max(0, radius - Math.min(p.x - box.left, box.right - p.x));
      const dy = Math.max(0, radius - Math.min(p.y - box.top, box.bottom - p.y));
      return Math.hypot(dx, dy) + half <= radius;
    });
  })`;
  const single = await js(fits);
  await saveComputer(b.pool, 'alpha', { ...sample(), at: at + 600 }, null, at + 600);
  await js(`Date.now = () => ${(at + 600) * 1000}; poll()`);
  await page.until("el('.computer-line').getTotalLength() > 0");
  assert.deepEqual([single, await js(fits)], [true, true]);
  await page.clean();
});
