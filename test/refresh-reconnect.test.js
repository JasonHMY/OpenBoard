import assert from 'node:assert/strict';
import http from 'node:http';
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

// The stubbed read above never leaves the page. This one does, and the server keeps silent: the browser lets a second
// request for the same address wait behind the first unless the page asks it not to.
test('a read the server never answers does not hold back the one that replaces it', { skip }, async (t) => {
  let board;
  let silent = 0;
  const proxy = http.createServer((req, res) => {
    if (silent > 0 && req.url.startsWith('/owner/state')) { silent -= 1; return; }
    const up = http.request(new URL(req.url, board.base), { method: req.method, headers: req.headers }, (answer) => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    });
    req.pipe(up);
  });
  const held = await reservePort();
  const { port } = held.address();
  await new Promise((resolve) => proxy.listen(held, resolve));
  t.after(() => { proxy.closeAllConnections(); proxy.close(); });
  board = await startBoard({ BOARD_TZ: 'UTC', BOARD_PUBLIC_URL: `http://127.0.0.1:${port}` });
  t.after(() => board.close());
  await board.project('app');
  const token = await board.addAgent('bot', { label: 'Build Bot' });
  const write = (key) => board.act(token, 'write_card', { project: 'app', key, base: null, title: key, state: 'you', ask: `${key}?`, options: ['Yes', 'No'] });
  await write('one');
  const { evalJs, until, clean } = await openBoardPage(t, board);
  silent = 1;
  await evalJs('poll(); true');
  await write('newer');
  const from = Date.now();
  await evalJs(`window.dispatchEvent(new Event('online'))`);
  await until(card('newer'));
  assert.ok(Date.now() - from < 3000, `at once: ${Date.now() - from} ms`);
  await clean();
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
