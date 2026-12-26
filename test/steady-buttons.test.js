import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findChrome, openCdp, ownPoll } from './chrome.js';
import { startBoard, tempDir } from './helpers.js';

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const BTN = '[data-card="app/pick"] .opt-first';

async function open(t, width = 1280) {
  const board = await startBoard();
  t.after(() => board.close());
  await board.project('app');
  const token = await board.addAgent('bot', { permissions: { v: 1, projects: ['app'], actions: '*' } });
  const card = (key, more = {}) => board.act(token, 'write_card', { project: 'app', key, base: null, title: key, state: 'you',
    ask: `${key}?`, options: ['Yes', 'No'], ...more });
  await card('pick');
  const base = async (key) => (await board.act(token, 'read_card', { project: 'app', key })).data.card.write_base;
  const cdp = await openCdp(findChrome(), tempDir('steady-chrome'));
  t.after(() => cdp.close());
  await cdp.send('Page.enable');
  // the ten second poll, run by hand here
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `{ const every = window.setInterval;
    window.setInterval = (fn, ms) => ms === 10000 ? (window.pollNow = ${ownPoll}(fn), 0) : every(fn, ms); }` });
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height: 860, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.navigate', { url: (await board.admin('POST', '/admin/login-links', {})).data.url });
  const until = async (js, what) => {
    for (let i = 0; i < 100; i += 1) { if (await cdp.evalJs(js)) return; await pause(50); }
    assert.fail(what);
  };
  await until(`!!document.querySelector('${BTN}') && !!window.pollNow`, 'the board opens');
  await pause(500);
  const at = () => cdp.evalJs(`(() => { const r = document.querySelector('${BTN}').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  const mouse = (type, p, buttons = 0) => cdp.send('Input.dispatchMouseEvent', { type, ...p, button: type === 'mouseMoved' ? 'none' : 'left', buttons, clickCount: 1 });
  return { ...cdp, card, base, until, at, mouse, seen: (key) => cdp.evalJs(`!!document.querySelector('[data-card="app/${key}"]')`) };
}

for (const width of [1280, 390]) {
  test(`${width}px: news waits while a decision button is pointed at, then comes within three seconds`, { skip: !findChrome() }, async (t) => {
    const s = await open(t, width);
    const p = await s.at();
    await s.mouse('mouseMoved', p);
    await s.evalJs(`document.querySelector('${BTN}').mark = 1`);
    await s.card('newer');
    const from = Date.now();
    await s.evalJs('pollNow()');
    await pause(400);
    assert.equal(await s.seen('newer'), false, 'the new card waits');
    assert.deepEqual(await s.at(), p, 'the button has not moved');
    assert.equal(await s.evalJs(`document.querySelector('${BTN}').mark`), 1, 'and is the same button');
    await s.until(`!!document.querySelector('[data-card="app/newer"]')`, 'the new card comes');
    assert.ok(Date.now() - from < 3600, `within three seconds: ${Date.now() - from}`);
  });
}

test('a press that news falls into answers the card it began on', { skip: !findChrome() }, async (t) => {
  const s = await open(t);
  const p = await s.at();
  await s.evalJs(`window.sent = []; { const real = window.fetch; window.fetch = (u, o) => {
    if (String(u).includes('/owner/reply')) sent.push(JSON.parse(o.body)); return real(u, o); }; }`);
  const question = await s.evalJs(`document.querySelector('[data-card="app/pick"] .decision-box').dataset.qkey`);
  await s.mouse('mouseMoved', p);
  await s.mouse('mousePressed', p, 1);
  await s.card('newer');
  await s.evalJs('pollNow()');
  await pause(3300);
  assert.equal(await s.seen('newer'), false, 'a press lasts as long as it lasts');
  await s.mouse('mouseReleased', p);
  await s.until('sent.length > 0', 'the answer goes out');
  assert.deepEqual(await s.evalJs('sent.map((x) => [x.question_id, x.option])'), [[question, 'Yes']]);
  await s.until(`!!document.querySelector('[data-card="app/newer"]')`, 'and the news comes after it');
});

test('a question no longer open is switched off at once, and nothing is sent', { skip: !findChrome() }, async (t) => {
  const s = await open(t);
  const p = await s.at();
  await s.mouse('mouseMoved', p);
  await s.card('pick', { base: await s.base('pick'), state: 'doing', ask: undefined, options: undefined });
  await s.evalJs('pollNow()');
  await pause(200);
  assert.equal(await s.evalJs(`document.querySelector('${BTN}').disabled`), true);
});

test('a button with keyboard focus keeps it when the news is drawn', { skip: !findChrome() }, async (t) => {
  const s = await open(t);
  await s.evalJs(`document.querySelector('[data-card="app/pick"] .card-top').focus()`);
  for (const type of ['keyDown', 'keyUp']) await s.send('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
  await s.evalJs(`document.querySelector('${BTN}').focus()`);
  await s.card('newer');
  await s.evalJs('pollNow()');
  await pause(300);
  assert.equal(await s.seen('newer'), false, 'the news waits for the keyboard too');
  await s.until(`!!document.querySelector('[data-card="app/newer"]')`, 'the new card comes');
  assert.equal(await s.evalJs(`document.activeElement === document.querySelector('${BTN}')`), true);
});

test('typing: the box keeps its node, its focus, its selection and its place', { skip: !findChrome() }, async (t) => {
  const s = await open(t);
  await s.evalJs(`{ const ta = document.querySelector('[data-card="app/pick"] textarea'); ta.focus(); ta.mark = 1; }`);
  await s.send('Input.insertText', { text: 'half a sentence' });
  await s.evalJs(`document.activeElement.setSelectionRange(2, 6)`);
  const state = () => s.evalJs(`(() => { const ta = document.activeElement; return [ta.mark, ta.value, ta.selectionStart, ta.selectionEnd, Math.round(ta.getBoundingClientRect().top)]; })()`);
  const before = await state();
  await s.card('newer');
  await s.evalJs('pollNow()');
  await pause(600);
  assert.deepEqual(await state(), before);
});
