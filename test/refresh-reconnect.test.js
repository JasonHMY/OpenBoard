import assert from 'node:assert/strict';
import http from 'node:http';
import { buffer } from 'node:stream/consumers';
import { test } from 'node:test';
import { findChrome, openBoardPage } from './chrome.js';
import { reservePort, startBoard } from './helpers.js';
import { STRINGS } from '../public/i18n.js';

const skip = findChrome() ? false : 'Chrome not found';
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const card = (key) => `el('[data-card="app/${key}"]')`;
const answer = (key) => `unfold('[data-card="app/${key}"]').querySelector('.opt-btn').click()`;
const section = (key) => `${card(key)}?.closest('[data-section]')?.dataset.section`;
const pill = `el('#async-pill').textContent.trim()`;

// A real board in a real browser. The ten-second refresh runs only when a test calls poll().
// window.reads counts board reads, window.sent holds posted replies, window.stuck = n keeps the next n reads unanswered.
async function open(t, keys) {
  const b = await startBoard({ BOARD_TZ: 'UTC' });
  t.after(() => b.close());
  await b.project('app');
  const token = await b.addAgent('bot', { label: 'Build Bot' });
  const write = async (key) => {
    const res = await b.act(token, 'write_card', { project: 'app', key, base: null, title: key, state: 'you', ask: `${key}?`, options: ['Yes', 'No'] });
    assert.equal(res.status, 200, JSON.stringify(res.data));
  };
  for (const key of keys) await write(key);
  const page = await openBoardPage(t, b, { before: `
    window.reads = 0; window.sent = []; window.stuck = 0;
    const realFetch = window.fetch;
    window.fetch = (url, init) => {
      if (String(url).startsWith('/owner/reply')) window.sent.push(String(url));
      if (String(url).startsWith('/owner/state')) {
        window.reads += 1;
        if (window.stuck > 0) { window.stuck -= 1; return new Promise(() => {}); }
      }
      return realFetch(url, init);
    };` });
  // The fetch hook lets this helper return at the page shell. The first board read must finish before we interrupt it.
  await page.until(`typeof window.poll === 'function' && ${keys.map(card).join(' && ')}`);
  await page.send('Network.enable');
  const network = (offline) => page.send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  // Another tab in front, then this one again: what the browser does when the owner comes back.
  const own = (await page.send('Target.getTargets')).targetInfos.find((x) => x.type === 'page').targetId;
  const away = async () => {
    const { targetId } = await page.send('Target.createTarget', { url: 'about:blank' });
    await page.send('Target.activateTarget', { targetId });
    await page.until(`document.visibilityState === 'hidden'`);
    return async () => {
      await page.send('Target.activateTarget', { targetId: own });
      await page.until(`document.visibilityState === 'visible'`);
    };
  };
  return { ...page, b, write, network, away };
}

test('answers given one after another are checked against the board once, after the last', { skip }, async (t) => {
  const s = await open(t, ['one', 'two', 'three']);
  await s.evalJs('window.reads = 0');
  for (const key of ['one', 'two', 'three']) {
    await s.evalJs(answer(key));
    await pause(700);
  }
  await s.until(`window.sent.length === 3 && all('.ds-toast-stack__item:not([data-leaving])').length === 3`);
  assert.equal(await s.evalJs('window.reads'), 0, 'no read while an answer can still be taken back');
  await pause(5500);
  assert.equal(await s.evalJs('window.reads'), 1, 'one read for all three');
  assert.deepEqual(await s.evalJs(`['one', 'two', 'three'].map((key) => ({ one: ${section('one')}, two: ${section('two')}, three: ${section('three')} })[key])`), ['waiting', 'waiting', 'waiting']);
  await s.clean();
});

test('the ten-second refresh still brings a new card while answers can be taken back', { skip }, async (t) => {
  const s = await open(t, ['one']);
  await s.evalJs(answer('one'));
  await s.until(`all('.ds-toast-stack__item').length === 1`);
  await s.write('urgent');
  await s.evalJs('poll()');
  await s.until(card('urgent'));
  assert.equal(await s.evalJs(`all('.ds-toast-stack__item:not([data-leaving])').length`), 1);
  await s.clean();
});

test('a refused answer is checked at once', { skip }, async (t) => {
  const s = await open(t, ['one', 'taken']);
  await s.evalJs(answer('one'));
  await s.until(`all('.ds-toast-stack__item').length === 1`);
  // Another device answers first.
  const owner = await s.b.owner();
  const q = (await owner('GET', '/owner/state')).data.questions.find((x) => x.key === 'taken');
  assert.equal((await owner('POST', '/owner/reply', { question_id: q.id_str, option: 'No' })).status, 200);
  await s.evalJs(`window.reads = 0; ${answer('taken')}`);
  await s.until(`${section('taken')} === 'waiting'`);
  assert.equal(await s.evalJs(`all('.ds-toast-stack__item:not([data-leaving])').length`), 1,
    'before the other answer can no longer be taken back');
  assert.equal(await s.evalJs('window.reads'), 1);
  assert.notEqual(await s.evalJs(pill), '', 'and the refusal is said');
  assert.equal(await s.evalJs('window.sent.length'), 2, 'nothing is sent again');
  await s.clean();
});

test('coming back to the page reads at once, in place of a read that never answers', { skip }, async (t) => {
  const s = await open(t, ['one']);
  await s.evalJs('window.stuck = 1; poll(); true');
  const back = await s.away();
  await s.write('newer');
  await back();
  await s.until(card('newer'));
  assert.equal(await s.evalJs(`el('#load-error').hidden`), true);
  await s.clean();
});

// The stubbed read above never leaves the page. These go out for real, through a relay that can keep silent about a
// board read (net.silent = how many), answer it late (net.lag) or answer it its own way (net.reply). The page's 8 s and
// 10 s waits run ten times faster unless a test asks for the real ones. net.pageSize cuts the tasks into pages.
async function behindRelay(t, { real = false } = {}) {
  const net = { silent: 0, lag: 0, asked: 0, reply: null, pageSize: 0, posts: [] };
  let board;
  const relay = http.createServer((req, res) => {
    const read = req.url.startsWith('/owner/state');
    if (read) net.asked += 1;
    if (req.method === 'POST') net.posts.push(req.url);
    const target = new URL(req.url, board.base);
    if (read && net.pageSize) target.searchParams.set('tasks_limit', net.pageSize);
    if (read && net.silent > 0) { net.silent -= 1; return; }
    setTimeout(() => {
      const up = http.request(target, { method: req.method, headers: req.headers }, async (answer) => {
        if (read && net.reply) return net.reply(res, answer, await buffer(answer), req.url);
        res.writeHead(answer.statusCode, answer.headers);
        answer.pipe(res);
      });
      up.on('error', () => res.destroy()); // a late read can find the board already closed
      req.pipe(up);
    }, read ? net.lag : 0);
  });
  const held = await reservePort();
  const { port } = held.address();
  await new Promise((resolve) => relay.listen(held, resolve));
  t.after(() => { relay.closeAllConnections(); relay.close(); });
  board = await startBoard({ BOARD_TZ: 'UTC', BOARD_PUBLIC_URL: `http://127.0.0.1:${port}` });
  t.after(() => board.close());
  await board.project('app');
  const token = await board.addAgent('bot', { label: 'Build Bot' });
  const write = (key) => board.act(token, 'write_card', { project: 'app', key, base: null, title: key, state: 'you', ask: `${key}?`, options: ['Yes', 'No'] });
  await write('one');
  const page = await openBoardPage(t, board, { before: `
    const later = window.setTimeout.bind(window);
    if (${!real}) window.setTimeout = (run, ms, ...more) => later(run, ms === 8000 ? 800 : ms === 10000 ? 1000 : ms, ...more);
    window.said = false;
    new MutationObserver(() => { if (document.querySelector('#load-error')?.hidden === false) window.said = true; })
      .observe(document, { subtree: true, attributes: true, attributeFilter: ['hidden'] });` });
  net.asked = 0;
  return { ...page, net, write };
}
const noticed = `!el('#load-error').hidden`;

test('a read the server never answers does not hold back the one that replaces it', { skip }, async (t) => {
  const s = await behindRelay(t);
  s.net.silent = 1;
  await s.evalJs('poll(); true');
  await s.write('newer');
  const from = Date.now();
  await s.evalJs(`window.dispatchEvent(new Event('online'))`);
  await s.until(card('newer'));
  assert.ok(Date.now() - from < 700, `at once, not after the wait: ${Date.now() - from} ms`);
  await s.clean();
});

test('a read that hears nothing is said, and asked again beside it until one is answered', { skip }, async (t) => {
  const s = await behindRelay(t);
  await s.send('Emulation.setFocusEmulationEnabled', { enabled: true }); // so that leaving the field is heard
  await s.evalJs(`{ const box = unfold('[data-card="app/one"]').querySelector('textarea');
    box.focus(); box.value = 'half an answer'; box.dispatchEvent(new Event('input')); }`);
  s.net.silent = 3;
  await s.write('newer');
  // No event of any kind: the page is in front and believes it is online.
  await s.evalJs('poll(); true');
  await s.until(noticed);
  assert.equal(await s.evalJs(`el('#load-error span').textContent`), STRINGS.en.loadFailed);
  await s.until(`el('#load-error').hidden`);
  assert.equal(s.net.asked, 4, 'the first, and one more for each wait');
  assert.deepEqual(await s.evalJs('[document.activeElement.tagName, document.activeElement.value]'), ['TEXTAREA', 'half an answer']);
  await pause(1500);
  assert.equal(s.net.asked, 4, 'nothing more once answered');
  await s.evalJs('document.activeElement.blur()');
  await s.until(card('newer'));
  assert.equal(await s.evalJs(`${card('one')}.querySelector('textarea').value`), 'half an answer');
  await s.clean();
});

test('a read on coming back that hears nothing is said too, and the news still arrives', { skip }, async (t) => {
  const s = await behindRelay(t);
  const own = (await s.send('Target.getTargets')).targetInfos.find((x) => x.type === 'page').targetId;
  const { targetId } = await s.send('Target.createTarget', { url: 'about:blank' });
  await s.send('Target.activateTarget', { targetId });
  await s.until(`document.visibilityState === 'hidden'`);
  await s.write('newer');
  s.net.silent = 1;
  await s.send('Target.activateTarget', { targetId: own });
  // The second asking is answered at once, so the line shows only for a moment here.
  await s.until(`window.said && ${card('newer')} && el('#load-error').hidden`);
  await s.clean();
});

test('a slow answer is taken, not cut off by the asking again, and a short wait says nothing', { skip }, async (t) => {
  const s = await behindRelay(t);
  s.net.lag = 300;
  await s.write('soon');
  await s.evalJs('poll()');
  await s.until(card('soon'));
  assert.deepEqual([await s.evalJs('window.said'), s.net.asked], [false, 1]);
  s.net.lag = 2500;
  await s.write('newer');
  await s.evalJs('poll(); true');
  await s.until(noticed);
  await s.until(`${card('newer')} && el('#load-error').hidden`);
  await s.clean();
});

test('a read that stops half way is said, and asked again until a whole one arrives', { skip }, async (t) => {
  const s = await behindRelay(t);
  let half = 2;
  s.net.reply = (res, answer, body) => {
    res.writeHead(answer.statusCode, answer.headers);
    if (half-- > 0) res.write(body.subarray(0, body.length >> 1)); // and nothing more
    else res.end(body);
  };
  await s.write('newer');
  await s.evalJs('poll(); true');
  await s.until(noticed);
  await s.until(`${card('newer')} && el('#load-error').hidden`);
  assert.equal(s.net.asked, 3, 'the one under way, and one more for each wait');
  await pause(2500);
  assert.equal(s.net.asked, 3, 'nothing more once answered');
  await s.clean();
});

test('a download that is slow but still coming is neither said nor asked again', { skip }, async (t) => {
  const s = await behindRelay(t);
  s.net.reply = async (res, answer, body) => {
    res.writeHead(answer.statusCode, answer.headers);
    const size = Math.ceil(body.length / 10);
    for (let at = 0; at < body.length; at += size) {
      await pause(250);
      res.write(body.subarray(at, at + size));
    }
    res.end();
  };
  await s.write('newer');
  const from = Date.now();
  await s.evalJs('poll(); true');
  await s.until(card('newer'));
  assert.ok(Date.now() - from > 1600, 'it took twice the wait');
  assert.deepEqual([await s.evalJs('window.said'), s.net.asked], [false, 1]);
  await s.clean();
});

test('a refusal whose words are cut off keeps its status', { skip }, async (t) => {
  const s = await behindRelay(t);
  s.net.reply = (res) => {
    res.writeHead(401, { 'content-type': 'application/json', 'content-length': '100' });
    res.write('{"error":');
    setTimeout(() => res.destroy(), 100);
  };
  await s.evalJs('poll(); true');
  await s.until(`el('.sign-in-box')`);
  await s.clean();
});

test('coming back keeps the words being typed, and the news follows when the field is left', { skip }, async (t) => {
  const s = await open(t, ['one']);
  await s.evalJs(`{ const box = unfold('[data-card="app/one"]').querySelector('textarea');
    box.focus(); box.value = 'half an answer'; box.dispatchEvent(new Event('input')); }`);
  const back = await s.away();
  await s.write('newer');
  await s.evalJs('window.reads = 0');
  await back();
  await s.until('window.reads === 1');
  await pause(300);
  assert.deepEqual(await s.evalJs('[document.activeElement.tagName, document.activeElement.value]'), ['TEXTAREA', 'half an answer']);
  await s.evalJs('document.activeElement.blur()');
  await s.until(card('newer'));
  assert.equal(await s.evalJs(`${card('one')}.querySelector('textarea').value`), 'half an answer');
  assert.deepEqual(await s.evalJs('window.sent'), []);
  await s.clean();
});

test('a lost network is said at once, and its return reads at once', { skip }, async (t) => {
  const s = await open(t, ['one']);
  await s.network(true);
  await s.until(`!el('#load-error').hidden`);
  assert.equal(await s.evalJs(`el('#load-error span').textContent`), STRINGS.en.loadFailed);
  assert.equal(await s.evalJs(`all('.card').length`), 1, 'what was read stays');
  await s.write('newer');
  await s.network(false);
  await s.until(`${card('newer')} && el('#load-error').hidden`);
  await s.clean();
});

test('a manual refresh replaced on coming back does not leave the header syncing', { skip }, async (t) => {
  const s = await open(t, ['one']);
  await s.evalJs('window.stuck = 1');
  await s.press('r', 'KeyR', 82);
  await s.until(`${pill}.includes(${JSON.stringify(STRINGS.en.syncing)})`);
  const back = await s.away();
  await back();
  await s.until(`${pill}.includes(${JSON.stringify(STRINGS.en.synced)})`);
  await s.clean();
});

for (const kind of ['option', 'typed']) {
  test(`the ${kind} answer the network never carries is given up, said, and not sent again`, { skip }, async (t) => {
    const s = await open(t, ['one']);
    // The browser holds the request and never lets it go on. The 15 s limit is shortened so the test need not sit it out.
    await s.send('Fetch.enable', { patterns: [{ urlPattern: '*/owner/reply', requestStage: 'Request' }] });
    await s.evalJs(`window.limits = []; { const real = AbortSignal.timeout.bind(AbortSignal);
      AbortSignal.timeout = (ms) => { window.limits.push(ms); return real(ms === 15000 ? 1500 : ms); }; }`);
    await s.evalJs(kind === 'option' ? answer('one') : `{ const card = unfold('[data-card="app/one"]');
      const box = card.querySelector('textarea'); box.value = 'my words'; box.dispatchEvent(new Event('input'));
      card.querySelector('.reply-form').requestSubmit(); }`);
    await s.until(`${card('one')}.querySelector('.opt-btn').disabled`);
    await s.until(`${pill}.includes(${JSON.stringify(STRINGS.en.ownerWriteFailed)})`);
    await s.until(`!${card('one')}.querySelector('.opt-btn').disabled`);
    assert.ok((await s.evalJs('window.limits')).includes(15000));
    assert.equal(await s.evalJs(`${card('one')}.querySelector('textarea').value`), kind === 'typed' ? 'my words' : '');
    assert.equal(await s.evalJs(section('one')), 'you');
    assert.equal(await s.evalJs('window.sent.length'), 1);
    await s.clean();
  });
}

test('an Undo the network never carries is given up and said', { skip }, async (t) => {
  const s = await open(t, ['one']);
  await s.evalJs(answer('one'));
  await s.until(`all('.ds-toast-stack__action').length === 1`);
  await s.send('Fetch.enable', { patterns: [{ urlPattern: '*/owner/reply/undo', requestStage: 'Request' }] });
  await s.evalJs(`{ const real = AbortSignal.timeout.bind(AbortSignal);
    AbortSignal.timeout = (ms) => real(ms === 15000 ? 1500 : ms); }`);
  await s.evalJs(`el('.ds-toast-stack__action').click()`);
  await s.until(`${pill}.includes(${JSON.stringify(STRINGS.en.ownerWriteFailed)})`);
  await s.until(`${section('one')} === 'waiting'`);
  await s.clean();
});

test('an answer that arrives after its Undo time, the last of several, is checked at once', { skip }, async (t) => {
  const s = await open(t, ['one', 'late']);
  // The board saves it in time; the page hears of it after the five seconds are over.
  await s.evalJs(`window.lag = 0; { const real = window.fetch; window.fetch = async (url, init) => {
    const lag = window.lag;
    const res = await real(url, init);
    await new Promise((r) => setTimeout(r, url === '/owner/reply' ? lag : 0));
    return res; }; }`);
  await s.evalJs(answer('one'));
  await s.until(`all('.ds-toast-stack__item').length === 1`);
  await s.evalJs(`window.reads = 0; window.lag = 5800; ${answer('late')}`);
  await pause(5400);
  assert.equal(await s.evalJs('window.reads'), 0, 'the last one is still on its way');
  await s.until(`${pill}.includes(${JSON.stringify(STRINGS.en.undoExpired)})`);
  await s.until('window.reads === 1');
  await s.clean();
});

test('a Try again replaced while reading a later page does not leave the header syncing', { skip }, async (t) => {
  const s = await open(t, ['one']);
  const owner = await s.b.owner();
  for (const text of ['Pick up order', 'Water the plants']) {
    assert.equal((await owner('POST', '/owner/task', { project: 'app', text })).status, 200);
  }
  // One task to a page, as the server itself pages them. window.hold keeps the next later page unanswered.
  await s.evalJs(`window.hold = false; { const real = window.fetch; window.fetch = (url, init) => {
    if (!String(url).startsWith('/owner/state')) return real(url, init);
    if (window.hold && url.includes('tasks_after')) { window.hold = false; window.held = true; return new Promise(() => {}); }
    return real(url + (url.includes('?') ? '&' : '?') + 'tasks_limit=1', init); }; }`);
  await s.evalJs(`el('[data-nav-key="view:questions"]').click(); poll()`);
  const more = `all('#main button').find((x) => x.textContent === ${JSON.stringify(STRINGS.en.loadMore)})`;
  await s.until(more);
  await s.evalJs(`${more}.click()`);
  await s.until(`!(${more})`);
  await s.evalJs('window.hold = true');
  await s.press('r', 'KeyR', 82);
  await s.until(`window.held && ${pill}.includes(${JSON.stringify(STRINGS.en.syncing)})`);
  await s.evalJs(`window.dispatchEvent(new Event('online'))`);
  await s.until(`${pill}.includes(${JSON.stringify(STRINGS.en.synced)})`);
  await s.clean();
});


// Three open tasks, one to a page, on the page that lists them. stallNextPage() keeps the next later page unanswered,
// or hands the test its answer to deliver when it likes.
const TASKS = ['Pick up order', 'Water the plants', 'Sweep the yard'];
const more = `all('#main button').find((x) => x.textContent === ${JSON.stringify(STRINGS.en.loadMore)})`;
const listed = `((words) => ${JSON.stringify(TASKS)}.filter((x) => words.includes(x))
  .sort((a, b) => words.indexOf(a) - words.indexOf(b)))(el('#main').textContent)`;
const news = `el('#main').textContent.includes('newer?')`;
async function pagedTasks(t, options) {
  const s = await behindRelay(t, options);
  for (const text of TASKS) {
    assert.equal(await s.evalJs(`fetch('/owner/task', { method: 'POST', body: ${JSON.stringify(JSON.stringify({ project: 'app', text }))},
      headers: { authorization: 'Bearer ' + localStorage.getItem('wb-session'), 'content-type': 'application/json' } }).then((r) => r.status)`), 200);
  }
  s.net.pageSize = 1;
  await s.evalJs(`el('[data-nav-key="view:questions"]').click(); poll()`);
  await s.until(more);
  assert.deepEqual(await s.evalJs(listed), TASKS.slice(0, 1));
  const held = [];
  const stallNextPage = () => {
    let left = 1;
    s.net.reply = (res, answer, body, url) => {
      const send = () => { res.writeHead(answer.statusCode, answer.headers); res.end(body); };
      if (url.includes('tasks_after') && left-- > 0) held.push(send);
      else send();
    };
  };
  const press = async () => {
    await s.evalJs(`${more}.click()`);
    for (let i = 0; i < 100 && !held.length; i += 1) await pause(20);
    assert.equal(held.length, 1, 'the later page is on its way');
  };
  const away = async () => {
    const own = (await s.send('Target.getTargets')).targetInfos.find((x) => x.type === 'page').targetId;
    const { targetId } = await s.send('Target.createTarget', { url: 'about:blank' });
    await s.send('Target.activateTarget', { targetId });
    await s.until(`document.visibilityState === 'hidden'`);
    return () => s.send('Target.activateTarget', { targetId: own });
  };
  s.net.posts.length = 0;
  s.net.asked = 0;
  return { ...s, held, stallNextPage, pressMore: press, away };
}

test('coming back while a later page hangs shows the news and that page at once', { skip }, async (t) => {
  const s = await pagedTasks(t, { real: true });
  s.stallNextPage();
  await s.pressMore();
  const back = await s.away();
  await s.write('newer');
  await back();
  await s.until(`${news} && ${listed}.length === 2`);
  assert.deepEqual(await s.evalJs(listed), TASKS.slice(0, 2));
  assert.equal(await s.evalJs(`el('#load-error').hidden`), true);
  // The old page arrives after all: nothing changes, and the next page can still be asked for.
  s.held[0]();
  await pause(300);
  assert.deepEqual(await s.evalJs(listed), TASKS.slice(0, 2));
  await s.evalJs(`${more}.click()`);
  await s.until(`${listed}.length === 3`);
  assert.deepEqual(await s.evalJs(listed), TASKS);
  assert.deepEqual(s.net.posts, []);
  await s.clean();
});

test('the network coming back while a later page hangs shows the news, and the page can be asked for again', { skip }, async (t) => {
  const s = await pagedTasks(t, { real: true });
  await s.send('Network.enable');
  const network = (offline) => s.send('Network.emulateNetworkConditions', { offline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  s.stallNextPage();
  await s.pressMore();
  await network(true);
  await s.until(noticed);
  await s.write('newer');
  await network(false);
  await s.until(`${news} && el('#load-error').hidden`);
  if (await s.evalJs(`${listed}.length === 1`)) await s.evalJs(`${more}.click()`);
  await s.until(`${listed}.length === 2`);
  assert.deepEqual(await s.evalJs(listed), TASKS.slice(0, 2));
  assert.deepEqual(s.net.posts, []);
  await s.clean();
});

test('a later page that hears nothing is said and recovered without any event, and typing goes on', { skip }, async (t) => {
  const s = await pagedTasks(t);
  await s.send('Emulation.setFocusEmulationEnabled', { enabled: true });
  s.stallNextPage();
  await s.pressMore();
  await s.evalJs(`{ const box = el('#main textarea'); box.focus(); box.value = 'half an answer'; box.dispatchEvent(new Event('input')); }`);
  await s.write('newer');
  // The read that takes over is answered at once, so the line shows only for a moment here.
  await s.until(`window.said && el('#load-error').hidden`);
  await pause(200);
  assert.deepEqual(await s.evalJs('[document.activeElement.tagName, document.activeElement.value]'), ['TEXTAREA', 'half an answer']);
  const asked = s.net.asked;
  await pause(2500);
  assert.equal(s.net.asked, asked, 'nothing more once answered');
  await s.evalJs('document.activeElement.blur()');
  await s.until(`${news} && ${listed}.length === 2`);
  assert.deepEqual(await s.evalJs(listed), TASKS.slice(0, 2));
  assert.equal(await s.evalJs(`all('#main textarea').some((x) => x.value === 'half an answer')`), true);
  assert.deepEqual(s.net.posts, []);
  await s.clean();
});

test('a later page that is only slow is asked for once, with no read of the whole board', { skip }, async (t) => {
  const s = await pagedTasks(t);
  s.net.lag = 300;
  await s.evalJs(`${more}.click(); poll(); true`);
  await s.until(`${listed}.length === 2`);
  await pause(1200);
  assert.deepEqual([s.net.asked, await s.evalJs('window.said')], [1, false]);
  await s.clean();
});
