import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { findChrome, openBoardPage } from './chrome.js';
import { startBoard } from './helpers.js';

const skip = findChrome() ? false : 'Chrome not found';
const HOUR = 3600_000;
const soon = (hours) => new Date(Date.now() + hours * HOUR).toISOString();
const PHONE = { width: 390, height: 844, mobile: true };

async function board(t, names = ['web']) {
  const b = await startBoard({ BOARD_TZ: 'UTC' });
  t.after(() => b.close());
  for (const name of names) await b.project(name);
  const token = await b.addAgent('bot', { label: 'Build Bot' });
  const write = async (project, key, state, fields = {}) => {
    const { status, data } = await b.act(token, 'write_card', { project, key, base: null, title: `Card ${key}`, state, ...fields });
    assert.equal(status, 200, JSON.stringify(data));
  };
  return { b, write };
}

describe('Finding the way on a phone', () => {
  for (const touch of [true, false]) {
    test(touch ? 'a tap leaves no hover colours behind' : 'a mouse still gives the menu button its hover colours', { skip }, async (t) => {
      const { b, write } = await board(t);
      await write('web', 'busy', 'doing');
      const { evalJs, send, until, clean } = await openBoardPage(t, b, { ...PHONE, mobile: touch });
      const colours = `(({ backgroundColor, color }) => [backgroundColor, color])(getComputedStyle(el('#top-more')))`;
      const before = await evalJs(colours);
      const at = await evalJs(`(() => { const r = el('#top-more').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
      if (touch) {
        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await until(`el('#top-more').getAttribute('aria-expanded') === 'true' && !el('#top-more').getAnimations().length`);
        assert.deepEqual(await evalJs(colours), before);
      } else {
        await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...at });
        await until(`el('#top-more').matches(':hover') && !el('#top-more').getAnimations().length`);
        const after = await evalJs(colours);
        assert.notEqual(after[0], before[0]);
        assert.notEqual(after[1], before[1]);
      }
      await clean();
    });
  }

  test('keyboard focus highlights the preview resize handle even on a touch screen', { skip }, async (t) => {
    const { b, write } = await board(t);
    await write('web', 'busy', 'doing');
    const { evalJs, press, clean } = await openBoardPage(t, b, { ...PHONE, width: 1024 });
    await press('Tab', 'Tab', 9);
    await evalJs(`el('#pv-drawer').showModal()`);
    assert.deepEqual(await evalJs(`[el('#pv-resize').matches(':focus-visible'), getComputedStyle(el('#pv-resize'), '::before').opacity]`), [true, '1']);
    await clean();
  });

  test('a tab has one number, as in the sidebar, and a sheet lists every project', { skip }, async (t) => {
    const names = Array.from({ length: 14 }, (_, i) => `project-${String(i + 1).padStart(2, '0')}`);
    const { b, write } = await board(t, names);
    await write('project-01', 'ask', 'you', { ask: 'Ship it?' });
    await write('project-01', 'look', 'done', { look: true });
    await write('project-01', 'halt', 'stopped');
    await write('project-02', 'busy', 'doing');
    const { evalJs, send, until, press, clean } = await openBoardPage(t, b, PHONE);
    const pills = `(root) => [...root.querySelectorAll('.pill')].map((x) => [x.className, x.textContent])`;
    assert.deepEqual(await evalJs(`all('.mtab').slice(0, 3).map(${pills})`), [[['pill pill-you', '3']], [['pill pill-you', '3']], []]);

    const sheet = `el('#projects-sheet')`;
    const open = async () => {
      await evalJs(`el('#all-projects').click()`);
      await until(`${sheet}.open && ${sheet}.getAnimations().length === 0`);
    };
    const closed = async (how) => {
      await until(`!${sheet}.open`);
      assert.equal(await evalJs(`document.activeElement.id`), 'all-projects', `${how}: the focus is back on the button`);
    };
    await open();
    assert.deepEqual(await evalJs(`(() => {
      const box = ${sheet}.getBoundingClientRect(), rows = all('#projects-sheet .nav-row');
      return [rows.length, rows.every((r) => r.querySelector('.nav-i') && r.offsetHeight >= 44), rows.map((r) => r.querySelector('.nav-l').textContent)[1],
        (${pills})(rows[1]), rows[0].getAttribute('aria-current'), Math.round(box.bottom), box.right <= innerWidth, el('#projects-sheet-close').offsetHeight >= 44];
    })()`), [15, true, 'project-01', [['pill pill-you', '3']], 'page', 844, true, true]);

    await evalJs(`el('#projects-sheet-close').click()`);
    await closed('the close button');
    await open();
    await press('Escape', 'Escape', 27);
    await closed('Escape');
    await open();
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 195, y: 20 }] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await closed('the page behind');
    await open();
    const y = await evalJs(`el('#projects-sheet .ds-sheet__bar').getBoundingClientRect().top + 10`);
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 195, y }] });
    for (let i = 1; i <= 8; i += 1) await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 195, y: y + i * 25 }] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await closed('a drag down');

    // Picking the last one goes there and brings its tab into view. A finger opens it: right after a drag the page
    // takes a click without a press before it for the end of that drag.
    await until(`${sheet}.getAnimations().length === 0`);
    const at = await evalJs(`(() => { const r = el('#all-projects').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await until(`${sheet}.open && ${sheet}.getAnimations().length === 0`);
    await evalJs(`all('#projects-sheet .nav-row').at(-1).click()`);
    await closed('a pick');
    await until(`localStorage.getItem('wb-project') === 'project-14'`);
    await until(`(() => { const r = el('.mtab[aria-selected="true"]').getBoundingClientRect(), box = el('#mobile-projects').getBoundingClientRect();
      return r.left >= box.left && r.right <= box.right; })()`);
    assert.equal(await evalJs(`document.documentElement.scrollWidth`), 390);
    await clean();
  });

  test('the magnifier and the first row of Settings open the search', { skip }, async (t) => {
    const { b, write } = await board(t);
    await write('web', 'busy', 'doing');
    const { evalJs, until, press, resize, clean } = await openBoardPage(t, b, PHONE);
    const [size, label, icon] = await evalJs(`(() => { const x = el('#cmdk-top'), r = x.getBoundingClientRect();
      return [Math.min(r.width, r.height), x.getAttribute('aria-label'), x.querySelector('use').getAttribute('href')]; })()`);
    assert.ok(size >= 44, `large enough to press (${size})`);
    assert.deepEqual([label, icon], ['Find a card', '#i-search']);
    await evalJs(`el('#cmdk-top').click()`);
    await until(`el('#cmdk-dialog').open && document.activeElement === el('#cmdk-input')`);
    await press('Escape', 'Escape', 27);
    await until(`!el('#cmdk-dialog').open && document.activeElement === el('#cmdk-top')`);

    await resize(1280, 900);
    await until(`el('#side').offsetWidth`);
    await evalJs(`el('#side-settings').click()`);
    const row = await evalJs(`(() => { const x = el('#side-menu > button'); return [x.id, x.children[0].textContent, x.children[1].textContent]; })()`);
    assert.deepEqual([row[0], row[1], /^(\u2318|Ctrl )K$/.test(row[2])], ['find-side', 'Find a card', true]);
    await evalJs(`el('#find-side').click()`);
    await until(`el('#cmdk-dialog').open && !el('#side-menu').matches(':popover-open')`);
    await press('Escape', 'Escape', 27);
    await until(`!el('#cmdk-dialog').open && document.activeElement === el('#side-settings')`);
    await clean();
  });

  test('a card takes no gray flash, still shows a press and a keyboard focus, and its details fit two lines', { skip }, async (t) => {
    const { b, write } = await board(t);
    const steps = [{ name: 'Draft', status: 'done' }, { name: 'Check', status: 'doing' }];
    await write('web', 'late', 'doing', { due_at: soon(-24 * 9), steps });
    await write('web', 'next', 'waiting', { due_at: soon(24 * 9) });
    await write('web', 'plain', 'doing');
    const { evalJs, send, until, press, clean } = await openBoardPage(t, b, PHONE);
    assert.equal(await evalJs(`getComputedStyle(el('.card-top')).webkitTapHighlightColor`), 'rgba(0, 0, 0, 0)');
    const at = await evalJs(`(() => { const r = el('[data-card="web/plain"] .card-top').getBoundingClientRect(); return [r.left + 40, r.top + 20]; })()`);
    const opacity = `Number(getComputedStyle(el('[data-card="web/plain"] .card-title')).opacity)`;
    assert.equal(await evalJs(opacity), 1);
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: at[0], y: at[1], button: 'left', clickCount: 1 });
    await until(`${opacity} < 1`);
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: at[0], y: at[1], button: 'left', clickCount: 1 });
    await press('Tab', 'Tab', 9);
    await evalJs(`el('[data-card="web/plain"] .card-top').focus()`);
    // The card cuts off what stands outside it, so the ring is drawn inside.
    const ring = await evalJs(`(({ outlineStyle, outlineOffset }) => [outlineStyle, parseFloat(outlineOffset)])(getComputedStyle(el('[data-card="web/plain"] .card-top')))`);
    assert.ok(ring[0] !== 'none' && ring[1] < 0, String(ring));

    for (const lang of ['en', 'zh']) {
      if (lang === 'zh') await evalJs(`el('#lang-top').click()`);
      const tall = await evalJs(`all('.card-sub-row').map((x) => new Set([...x.children].filter((c) => c.offsetHeight).map((c) => c.offsetTop + Math.round(c.offsetHeight / 2)).map((y) => Math.round(y / 12))).size)`);
      assert.ok(tall.length === 3 && Math.max(...tall) <= 2, `${lang}: ${tall}`);
      assert.ok(await evalJs(`all('.card-sub-row').every((x) => x.offsetHeight <= 48)`), lang);
    }
    await clean();
  });

  test('switching project sets the section numbers at once; only a number that changes rolls', { skip }, async (t) => {
    const { b, write } = await board(t, ['one', 'two']);
    await write('one', 'a', 'doing');
    await write('two', 'b', 'doing');
    await write('two', 'c', 'doing');
    const { evalJs, until, clean } = await openBoardPage(t, b, PHONE);
    const count = `el('[data-section="doing"] .sec-count')`;
    await evalJs(`all('.mtab')[1].click()`);
    assert.deepEqual(await evalJs(`[${count}.textContent, ${count}.childElementCount]`), ['1', 0]);
    await evalJs(`all('.mtab')[2].click()`);
    assert.deepEqual(await evalJs(`[${count}.textContent, ${count}.childElementCount]`), ['2', 0]);
    await write('two', 'd', 'doing');
    await evalJs(`poll()`);
    await until(`${count}.querySelector('number-flow')`);
    await clean();
  });
});

for (const button of ["all('.mtab')[1]", "el('.mview')"]) {
  test(`phone navigation keeps focus across refreshes on ${button}`, { skip }, async t => {
    const { b, write } = await board(t);
    await write('web', 'work', 'doing');
    const { evalJs, clean } = await openBoardPage(t, b, PHONE);
    await evalJs(`${button}.focus()`);
    for (const changed of [false, true]) {
      if (changed) await write('web', 'ask', 'you', { ask: 'Ready?' });
      await evalJs('poll()');
      assert.equal(await evalJs(`document.activeElement === ${button}`), true);
    }
    await clean();
  });
}

test('a row of tabs fades on the left only while something is hidden there', { skip }, async (t) => {
  const { b, write } = await board(t, ['project-one', 'project-two', 'project-three', 'project-four']);
  await write('project-one', 'work', 'doing');
  const { evalJs, send, until, press, clean } = await openBoardPage(t, b, PHONE);
  // How wide the fade on the left is: the second stop of the mask, after a transparent first one.
  const fade = (id) => `(() => { const mask = getComputedStyle(el('${id}')).maskImage;
    const [, clear, solid] = mask.match(/^linear-gradient\\(to right, (rgba\\(0, 0, 0, 0\\))(?: 0px)?, rgb\\([^)]*\\) ([\\d.]+)px/) ?? [];
    return clear ? Number(solid) : 0; })()`;
  for (const id of ['#mobile-projects', '#mobile-views']) {
    assert.equal(await evalJs(fade(id)), 0, `${id} at the start`);
    await evalJs(`el('${id}').scrollLeft = 60`);
    await until(`${fade(id)} === 22`);
    await evalJs(`poll()`);
    assert.equal(await evalJs(fade(id)), 22, `${id} after a refresh`);
    await evalJs(`el('${id}').scrollLeft = 0`);
    await until(`${fade(id)} === 0`);
  }
  // A finger does the same. Its swipe leaves the row coasting, still so after it has reached the end and stands
  // there, and the browser says when it has come to rest.
  await evalJs(`el('#mobile-projects').addEventListener('scrollend', () => { window.rested = true; }, { once: true })`);
  const y = await evalJs(`(() => { const r = el('#mobile-projects').getBoundingClientRect(); return r.y + r.height / 2; })()`);
  // Its events carry their own times, 8 ms apart: on a busy machine the swipe is as quick, and the row coasts to
  // its end.
  let time = Date.now() / 1000;
  const finger = (type, ...touchPoints) => send('Input.dispatchTouchEvent', { type, touchPoints, timestamp: (time += 0.008) });
  await finger('touchStart', { x: 250, y });
  for (let x = 230; x >= 90; x -= 20) await finger('touchMove', { x, y });
  await finger('touchEnd');
  await until(`${fade('#mobile-projects')} === 22`);
  // Once the fling is over, going back by keyboard leaves the tab clear of the fade.
  await until('window.rested');
  await press('Tab', 'Tab', 9);
  await evalJs(`all('.mtab').at(-1).focus(); all('.mtab')[1].focus()`);
  await until(`all('.mtab')[1].getBoundingClientRect().left >= el('#mobile-projects').getBoundingClientRect().left + ${fade('#mobile-projects')}`);
  await clean();
});

// Both rows of tabs, with a way to send a real Tab key (8 is Shift) and to ask whether the focused tab is clear.
async function tabRows(t) {
  const { b, write } = await board(t, ['project-one', 'project-two', 'project-three', 'project-four']);
  await write('project-one', 'work', 'doing');
  const page = await openBoardPage(t, b, PHONE);
  const tabKey = async (modifiers = 0) => {
    for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers });
  };
  // The fade is up to 22px on the left, by what has scrolled off, and always 22px on the right.
  const clear = (id, i) => `(() => { const row = el('${id}'), box = row.getBoundingClientRect(), r = row.children[${i}].getBoundingClientRect();
    return document.activeElement === row.children[${i}] && r.left >= box.left + Math.min(22, row.scrollLeft) - 1 && r.right <= box.right - 21; })()`;
  return { ...page, tabKey, clear };
}

test('the Tab key brings a tab that shows only in part clear of the fades, in both rows', { skip }, async (t) => {
  const { evalJs, tabKey, clear, clean } = await tabRows(t);
  // Only 40px of the next tab shows, at either end of either row: enough for the browser to leave it where it is.
  for (const [id, from, to] of [['#mobile-projects', 2, 1], ['#mobile-projects', 2, 3], ['#mobile-views', 1, 0], ['#mobile-views', 3, 4]]) {
    const back = to < from;
    await evalJs(`(() => { const row = el('${id}'), box = row.getBoundingClientRect(), r = row.children[${to}].getBoundingClientRect();
      const start = r.left - box.left + row.scrollLeft;
      row.children[${from}].focus({ preventScroll: true });
      row.scrollLeft = ${back} ? start + r.width - 40 : start - box.width + 40; })()`);
    const shown = await evalJs(`(() => { const box = el('${id}').getBoundingClientRect(), r = el('${id}').children[${to}].getBoundingClientRect();
      return Math.round(${back} ? r.right - box.left : box.right - r.left); })()`);
    assert.equal(shown, 40, `${id}: tab ${to} set up`);
    await tabKey(back ? 8 : 0);
    assert.equal(await evalJs(clear(id, to)), true, `${id}: tab ${to} after the key`);
  }
  await clean();
});

test('a tab reached by key while a swipe coasts ends up clear, and a finger still has the row', { skip }, async (t) => {
  const { evalJs, send, until, tabKey, clear, clean } = await tabRows(t);
  const row = `el('#mobile-projects')`;
  const atEnd = `${row}.scrollLeft >= ${row}.scrollWidth - ${row}.clientWidth - 1`;
  await evalJs(`document.addEventListener('touchend', () => { window.lifted = performance.now(); });
    all('.mtab')[2].focus({ preventScroll: true })`);
  const y = await evalJs(`(() => { const r = ${row}.getBoundingClientRect(); return r.y + r.height / 2; })()`);
  // A quick swipe to the end of the row, which it reaches while still coasting.
  const swipe = async () => {
    let time = Date.now() / 1000;
    const finger = (type, ...touchPoints) => send('Input.dispatchTouchEvent', { type, touchPoints, timestamp: (time += 0.008) });
    await finger('touchStart', { x: 250, y });
    for (let x = 230; x >= 90; x -= 20) await finger('touchMove', { x, y });
    await finger('touchEnd');
    await until(atEnd);
  };
  // The swipe is over well before this: what is asked for then is where the row stays.
  const over = 'performance.now() > window.lifted + 1500';
  await swipe();
  await tabKey(8);
  await until(`${over} && ${clear('#mobile-projects', 1)}`);

  // A finger takes the row over: the focused tab goes out of sight and the row stays there.
  await swipe();
  await until(over);
  assert.deepEqual(await evalJs(`[document.activeElement === all('.mtab')[1], ${atEnd}]`), [true, true]);
  await clean();
});

test('the example preview shows, scrolls and closes on a phone', { skip }, async (t) => {
  const { b } = await board(t);
  const { evalJs, send, on, until, clean } = await openBoardPage(t, b, { ...PHONE, demo: true });
  // One pixel per point: at two, the frame of another process is laid out at half its size, which no phone does.
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 560, deviceScaleFactor: 1, mobile: true });
  // The frame is a page of its own, so it is asked itself.
  let session;
  const answers = new Map();
  on('Target.attachedToTarget', (p) => { if (p.targetInfo.type === 'iframe') session = p.sessionId; });
  on('Target.receivedMessageFromTarget', (p) => { const m = JSON.parse(p.message); answers.get(m.id)?.(m.result?.result?.value); });
  await send('Target.setAutoAttach', { autoAttach: true, waitForDebuggerOnStart: false, flatten: false });
  const inFrame = (expression) => new Promise((resolve) => {
    const id = answers.size + 1;
    answers.set(id, resolve);
    send('Target.sendMessageToTarget', { sessionId: session, message: JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression, returnByValue: true } }) });
  });
  const settle = async (check, what) => {
    for (let i = 0; i < 100; i += 1) {
      if (await check()) return;
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.fail(what);
  };
  const tap = async (x, y) => {
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await evalJs(`el('[data-preview-open]').click()`);
  await until(`el('#pv-drawer').open && el('#pv-drawer').getAnimations().length === 0`);
  await settle(() => session, 'the frame loads');
  await settle(() => inFrame(`document.readyState === 'complete' && Boolean(document.querySelector('h1'))`), 'the example is in the frame');
  const [wide, high, title] = await inFrame(`(() => { const r = document.querySelector('h1').getBoundingClientRect();
    return [innerWidth, innerHeight, r.width > 0 && r.top >= 0 && r.bottom <= innerHeight]; })()`);
  assert.deepEqual([wide, title], [390, true]);
  assert.ok(high > 400, `the frame fills the screen below its bar (${high})`);
  // A loaded out-of-process frame can still be waiting for its first painted surface.
  // Until then the parent can receive the whole swipe instead of the preview.
  await settle(() => inFrame("performance.getEntriesByName('first-contentful-paint', 'paint').length > 0"), 'the example is painted');
  await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 195, y: 450 }] });
  for (let y = 430; y >= 150; y -= 20) await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 195, y }] });
  await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await settle(() => inFrame('scrollY > 50'), 'the example scrolls');
  const [x, y] = await evalJs(`(() => { const r = el('#pv-close').getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; })()`);
  await tap(x, y);
  await until(`!el('#pv-drawer').open`);
  await clean();
});
