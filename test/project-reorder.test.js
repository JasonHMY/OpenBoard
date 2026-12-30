import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createDemoStore } from '../public/demo-data.js';
import { findChrome, openBoardPage } from './chrome.js';
import { startBoard } from './helpers.js';

const skip = findChrome() ? false : 'Chrome not found';
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const NAMES = ['alpha', 'beta', 'secret', 'gamma', 'delta', 'attic', 'cellar'];
const SHOWN = ['alpha', 'beta', 'gamma', 'delta'];

// Four projects on the sidebar, a hidden one between them and two under Others. Requests to reorder are kept in `sent`,
// and `answer` may stand in for the board's answer to the next one.
async function setup(t, { names = NAMES, motion = 'no-preference', ...view } = {}) {
  const board = await startBoard();
  t.after(() => board.close());
  const owner = await board.owner();
  for (const [i, name] of names.entries()) {
    await owner('POST', '/owner/projects', { action: 'add', name, sort_order: i * 10, hidden: name === 'secret', in_others: ['attic', 'cellar'].includes(name) });
  }
  const token = await board.addAgent('bot');
  await board.act(token, 'write_card', { project: names[0], key: 'work', base: null, title: 'Work', state: 'doing' });
  const page = await openBoardPage(t, board, { ...view, before: `
    window.sent = []; window.answer = null;
    const ask = window.fetch;
    window.fetch = async (url, init) => {
      const body = init?.body && JSON.parse(init.body);
      if (body?.action !== 'reorder') return ask(url, init);
      sent.push(body);
      const stand = window.answer; window.answer = null;
      return stand ? stand(() => ask(url, init)) : ask(url, init);
    };
    window.side = () => all('#plist .nav-row').map((r) => r.dataset.navKey.slice(5));
    window.dialogRows = () => all('.proj-edit-row').map((r) => r.querySelector('.proj-slug').textContent);
    window.sideRow = (name) => el('[data-nav-key="proj:' + name + '"]');
    window.editRow = (name) => all('.proj-edit-row').find((r) => r.querySelector('.proj-slug').textContent === name);
    window.mid = (row) => { const r = row.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; };
    window.toast = () => el('.ds-toast-stack__item:not([data-leaving])')?.textContent ?? '';
    window.still = () => !document.getAnimations().some((a) => a.effect?.target?.matches?.('.nav-row, .proj-edit-row')) && !el('.sorting-row');` });
  await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: motion }] });
  const { send, evalJs } = page;
  const mouse = (type, [x, y]) => send('Input.dispatchMouseEvent', { type, x, y, button: 'left', buttons: type === 'mouseReleased' ? 0 : 1, clickCount: 1 });
  const finger = (type, at, timestamp) => send('Input.dispatchTouchEvent', { type, touchPoints: at ? [{ x: at[0], y: at[1] }] : [], timestamp });
  // From one row to another row's place and a little past its middle. The button stays down.
  const carry = async (from, to, { press = (at) => mouse('mousePressed', at), move = (at) => mouse('mouseMoved', at), grab = `mid(${from})` } = {}) => {
    const a = await evalJs(grab), b = await evalJs(`mid(${to})`);
    const y = b[1] + Math.sign(b[1] - a[1]) * 4;
    await press(a);
    for (let i = 1; i <= 12; i += 1) { await move([a[0], a[1] + (y - a[1]) * i / 12]); await pause(8); }
    return [a[0], y];
  };
  const drag = async (from, to) => mouse('mouseReleased', await carry(from, to));
  const stored = async () => (await owner('GET', '/owner/state')).data.projects.map((p) => p.name);
  const savedAs = async (want) => {
    for (let i = 0; i < 100 && (await stored()).join() !== want.join(); i += 1) await pause(30);
    assert.deepEqual(await stored(), want);
  };
  const undo = () => evalJs(`el('.ds-toast-stack__item:not([data-leaving]) button').click()`);
  return { ...page, board, owner, mouse, finger, carry, drag, stored, savedAs, undo };
}

describe('projects are put in order by hand', () => {
  test('a sidebar row drags whole, the others make room, letting go saves it and Undo brings it back', { skip }, async (t) => {
    const p = await setup(t);
    assert.deepEqual(await p.evalJs('side()'), SHOWN);
    const slots = await p.evalJs(`all('#plist .nav-row').map((r) => mid(r)[1])`);
    const end = await p.carry(`sideRow('alpha')`, `sideRow('gamma')`);
    await pause(400);
    const held = await p.evalJs(`({ y: mid(sideRow('alpha'))[1], beta: mid(sideRow('beta'))[1], gamma: mid(sideRow('gamma'))[1],
      top: document.elementFromPoint(...mid(sideRow('alpha'))).closest('.nav-row').dataset.navKey, sent: sent.length })`);
    assert.ok(Math.abs(held.y - end[1]) < 8, `it stays under the pointer: ${held.y} for ${end[1]}`);
    assert.ok(Math.abs(held.beta - slots[0]) < 1 && Math.abs(held.gamma - slots[1]) < 1, 'the others have made room');
    assert.deepEqual([held.top, held.sent], ['proj:alpha', 0], 'nothing is sent before it is let go');

    await p.mouse('mouseReleased', end);
    await p.until(`still() && sent.length === 1`);
    assert.deepEqual(await p.evalJs('side()'), ['beta', 'gamma', 'alpha', 'delta']);
    const moved = ['beta', 'secret', 'gamma', 'alpha', 'delta', 'attic', 'cellar'];
    assert.deepEqual(await p.evalJs('sent[0]'), { action: 'reorder', order: moved, base_order: NAMES }, 'hidden projects and Others are part of it');
    await p.savedAs(moved);
    assert.equal(await p.evalJs(`el('[data-nav-key="proj:__all__"]').getAttribute('aria-current')`), 'page', 'letting go opens nothing');

    await p.until(`toast().includes('alpha')`);
    await p.undo();
    await p.savedAs(NAMES);
    assert.deepEqual(await p.evalJs('sent[1]'), { action: 'reorder', order: NAMES, base_order: moved });
    await p.until(`still() && toast() === 'Undone'`);
    assert.deepEqual(await p.evalJs('side()'), SHOWN);
    // A press without a drag still opens the project.
    const at = await p.evalJs(`mid(sideRow('beta'))`);
    await p.mouse('mousePressed', at);
    await p.mouse('mouseReleased', at);
    await p.until(`sideRow('beta').getAttribute('aria-current') === 'page'`);
    await p.clean();
  });

  test('Escape, letting go outside and losing the window put the row back', { skip }, async (t) => {
    const p = await setup(t);
    let end = await p.carry(`sideRow('alpha')`, `sideRow('delta')`);
    await p.press('Escape', 'Escape', 27);
    await p.mouse('mouseReleased', end);
    await p.until('still()');
    assert.deepEqual(await p.evalJs('[side(), sent.length]'), [SHOWN, 0]);

    end = await p.carry(`sideRow('delta')`, `sideRow('alpha')`);
    await p.mouse('mouseMoved', [800, end[1]]);
    await p.mouse('mouseReleased', [800, end[1]]);
    await p.until('still()');
    assert.deepEqual(await p.evalJs('[side(), sent.length]'), [SHOWN, 0]);

    end = await p.carry(`sideRow('alpha')`, `sideRow('delta')`);
    await p.evalJs(`window.dispatchEvent(new Event('blur'))`);
    await p.mouse('mouseReleased', end);
    await p.until('still()');
    assert.deepEqual(await p.evalJs('[side(), sent.length, toast()]'), [SHOWN, 0, '']);
    assert.equal(await p.evalJs(`el('[data-nav-key="proj:__all__"]').getAttribute('aria-current')`), 'page');

    // In the dialog Escape puts the row back and leaves the dialog open.
    await p.evalJs(`el('#manage-projects').click()`);
    end = await p.carry('x', `editRow('beta')`, { grab: `mid(editRow('alpha').querySelector('.proj-slug'))` });
    assert.equal(await p.evalJs(`Boolean(el('.sorting-row'))`), true);
    await p.press('Escape', 'Escape', 27);
    await p.mouse('mouseReleased', end);
    await p.until('still()');
    assert.deepEqual(await p.evalJs(`[dialogRows(), sent.length, el('#projects-dialog').open]`), [NAMES, 0, true]);
    await p.clean();
  });

  test('Others keep their own order, and with reduced motion the rows are just there', { skip }, async (t) => {
    const p = await setup(t, { motion: 'reduce' });
    await p.evalJs(`el('.pothers-btn').click()`);
    const end = await p.carry(`sideRow('cellar')`, `sideRow('attic')`);
    await p.mouse('mouseReleased', end);
    assert.equal(await p.evalJs(`document.getAnimations().filter((a) => a.effect?.target?.matches?.('.nav-row') && a.effect.getKeyframes().some((k) => k.transform)).length`), 0);
    await p.savedAs(['alpha', 'beta', 'secret', 'gamma', 'delta', 'cellar', 'attic']);
    await p.until('still()');
    await p.clean();
  });

  test('a refresh during a drag leaves the row in hand, unless the list itself has changed', { skip }, async (t) => {
    const p = await setup(t);
    let end = await p.carry(`sideRow('alpha')`, `sideRow('gamma')`);
    await p.evalJs('poll()');
    assert.equal(await p.evalJs(`Boolean(el('.sorting-row'))`), true);
    await p.mouse('mouseReleased', end);
    await p.savedAs(['beta', 'secret', 'gamma', 'alpha', 'delta', 'attic', 'cellar']);
    await p.until('still()');

    end = await p.carry(`sideRow('beta')`, `sideRow('alpha')`);
    await p.owner('POST', '/owner/projects', { action: 'update', name: 'delta', hidden: true });
    await p.evalJs('poll()');
    await p.until('still()');
    await p.mouse('mouseReleased', end);
    assert.deepEqual(await p.evalJs('[side(), sent.length]'), [['beta', 'gamma', 'alpha'], 1]);
    await p.clean();
  });

  test('Up and Down keep the focus and what is typed in other rows; their Undo works inside the dialog', { skip }, async (t) => {
    const p = await setup(t);
    await p.evalJs(`el('#manage-projects').click(); editRow('beta').querySelector('input[type="text"]').value = 'Not saved';
      editRow('gamma').querySelectorAll('input[type="checkbox"]')[0].checked = true;
      window.up = (name) => editRow(name).querySelectorAll('.ghost-btn')[0]; window.down = (name) => editRow(name).querySelectorAll('.ghost-btn')[1];
      up('beta').focus()`);
    await p.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' });
    await p.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 });
    await p.until(`dialogRows()[0] === 'beta' && still()`);
    // Up is off at the top, so the focus goes to Down.
    assert.deepEqual(await p.evalJs(`[up('beta').disabled, document.activeElement === down('beta'), up('alpha').disabled]`), [true, true, false]);
    await p.savedAs(['beta', 'alpha', 'secret', 'gamma', 'delta', 'attic', 'cellar']);
    // The message is announced, and its button can be pressed over the dialog.
    assert.deepEqual(await p.evalJs(`(() => { const item = el('.ds-toast-stack__item:not([data-leaving])'); return [item.getAttribute('role'), Boolean(item.closest('#projects-dialog'))]; })()`), ['status', true]);
    const at = await p.evalJs(`mid(el('.ds-toast-stack__item:not([data-leaving]) button'))`);
    await p.mouse('mousePressed', at);
    await p.mouse('mouseReleased', at);
    await p.savedAs(NAMES);
    await p.until('still()');
    await p.evalJs(`editRow('beta').querySelector('input[type="text"]').dataset.same = '1'`);
    await p.drag(`editRow('beta').querySelector('.proj-slug')`, `editRow('alpha')`);
    await p.savedAs(['beta', 'alpha', 'secret', 'gamma', 'delta', 'attic', 'cellar']);
    await p.until('still()');
    assert.deepEqual(await p.evalJs(`[editRow('beta').querySelector('input[type="text"]').value, editRow('gamma').querySelectorAll('input[type="checkbox"]')[0].checked,
      dialogRows()[0], el('#projects-dialog').open, side()[0]]`), ['Not saved', true, 'beta', true, 'beta']);
    // The offer to undo stays when the dialog is closed.
    await p.evalJs(`el('#projects-close').click()`);
    await p.until(`el('.ds-toast-stack').matches(':popover-open') && el('.ds-toast-stack').checkVisibility()`);
    await p.undo();
    await p.savedAs(NAMES);
    await p.clean();
  });

  test('two quick moves are both kept, the second saved after the first', { skip }, async (t) => {
    const p = await setup(t);
    await p.evalJs(`window.answer = (go) => new Promise((r) => { window.release = r; }).then(go); el('#manage-projects').click();
      window.downAlpha = () => editRow('alpha').querySelectorAll('.ghost-btn')[1].click(); downAlpha(); downAlpha()`);
    await p.evalJs('poll()');
    assert.deepEqual(await p.evalJs('[sent.length, dialogRows().slice(0, 3)]'), [1, ['beta', 'secret', 'alpha']], 'a refresh does not bring the old order back');
    await p.evalJs('release()');
    await p.savedAs(['beta', 'secret', 'alpha', 'gamma', 'delta', 'attic', 'cellar']);
    assert.deepEqual(await p.evalJs('[sent.length, sent[1].base_order.join() === sent[0].order.join()]'), [2, true]);
    await p.clean();
  });

  test('an order changed elsewhere is never overwritten, by a move or by its Undo', { skip }, async (t) => {
    const p = await setup(t);
    const other = ['delta', 'alpha', 'beta', 'secret', 'gamma', 'attic', 'cellar'];
    await p.evalJs(`el('#manage-projects').click(); editRow('beta').querySelector('input[type="text"]').value = 'Not saved'`);
    assert.equal((await p.owner('POST', '/owner/projects', { action: 'reorder', order: other })).status, 200);
    await p.evalJs(`editRow('alpha').querySelectorAll('.ghost-btn')[1].click()`);
    await p.until(`dialogRows()[0] === 'delta' && toast().includes('somewhere else')`);
    assert.deepEqual([await p.stored(), await p.evalJs('dialogRows()'), await p.evalJs(`editRow('beta').querySelector('input[type="text"]').value`)], [other, other, 'Not saved']);

    await p.evalJs(`editRow('alpha').querySelectorAll('.ghost-btn')[1].click()`);
    await p.savedAs(['delta', 'beta', 'alpha', 'secret', 'gamma', 'attic', 'cellar']);
    await p.owner('POST', '/owner/projects', { action: 'reorder', order: NAMES });
    await p.until(`toast().includes('alpha')`);
    await p.undo();
    await p.until(`toast().includes('somewhere else') && dialogRows().join() === '${NAMES}'`);
    assert.deepEqual(await p.stored(), NAMES);
    await p.clean();
  });

  test('a move or an Undo that could not be saved goes back and can be tried again', { skip }, async (t) => {
    const p = await setup(t);
    const moved = ['beta', 'secret', 'gamma', 'alpha', 'delta', 'attic', 'cellar'];
    const refuse = `window.answer = async () => { throw new TypeError('offline'); }`;
    await p.evalJs(refuse);
    await p.drag(`sideRow('alpha')`, `sideRow('gamma')`);
    await p.until(`toast().includes('not saved') && still()`);
    assert.deepEqual([await p.evalJs('side()'), await p.stored()], [SHOWN, NAMES]);
    await p.undo(); // the button says Try again
    await p.savedAs(moved);
    await p.until(`toast().includes('alpha')`);
    await p.evalJs(refuse);
    await p.undo();
    await p.until(`toast().includes('not saved') && still()`);
    assert.deepEqual([await p.evalJs('side()'), await p.stored()], [['beta', 'gamma', 'alpha', 'delta'], moved]);
    await p.undo();
    await p.savedAs(NAMES);

    // The board saved it and only the answer was lost: that is no failure.
    await p.until(`toast() === 'Undone' && still()`);
    await p.evalJs(`window.answer = async (go) => { await go(); throw new TypeError('lost'); }`);
    await p.drag(`sideRow('alpha')`, `sideRow('gamma')`);
    await p.savedAs(moved);
    await p.until(`side().join() === 'beta,gamma,alpha,delta' && still()`);
    await pause(200);
    assert.equal(await p.evalJs(`toast().includes('not saved')`), false);
    await p.clean();
  });

  test('a move or an Undo that failed offers no retry over an order changed elsewhere meanwhile', { skip }, async (t) => {
    const p = await setup(t, { names: ['alpha', 'beta', 'gamma'] });
    const other = ['gamma', 'alpha', 'beta'];
    const settled = async () => {
      await p.until(`/not saved|somewhere else/.test(toast()) && still()`);
      // Whatever the message offers is pressed: it must not write over the other order.
      await p.evalJs(`el('.ds-toast-stack__item:not([data-leaving]) button')?.click()`);
      await pause(400);
      assert.deepEqual([await p.stored(), await p.evalJs('side()')], [other, other]);
      assert.equal(await p.evalJs(`toast().includes('somewhere else') && !el('.ds-toast-stack__item:not([data-leaving]) button')`), true);
    };
    const failing = `window.answer = async () => { throw new TypeError('offline'); }`;
    await p.owner('POST', '/owner/projects', { action: 'reorder', order: other });
    await p.evalJs(failing);
    await p.drag(`sideRow('alpha')`, `sideRow('beta')`);
    await settled();

    await p.drag(`sideRow('gamma')`, `sideRow('alpha')`);
    await p.savedAs(['alpha', 'gamma', 'beta']);
    await p.until(`toast().includes('gamma') && still()`);
    other.reverse();
    await p.owner('POST', '/owner/projects', { action: 'reorder', order: other });
    await p.evalJs(failing);
    await p.undo();
    await settled();
    assert.equal(await p.evalJs('sent.length'), 3, 'nothing was sent again');
    await p.clean();
  });

  test('a queued move can still be tried again when the board took the one before it and only the answer was lost', { skip }, async (t) => {
    const p = await setup(t, { names: ['alpha', 'beta', 'gamma'] });
    await p.evalJs(`window.answer = async (go) => { await go(); await new Promise((r) => { window.release = r; }); throw new TypeError('lost'); };
      el('#manage-projects').click(); window.downAlpha = () => editRow('alpha').querySelectorAll('.ghost-btn')[1].click(); downAlpha(); downAlpha()`);
    await p.until('window.release');
    await p.evalJs('release()');
    await p.until(`toast().includes('not saved') && still()`);
    assert.deepEqual([await p.stored(), await p.evalJs('dialogRows()')], [['beta', 'alpha', 'gamma'], ['beta', 'alpha', 'gamma']]);
    await p.undo(); // the button says Try again
    await p.savedAs(['beta', 'gamma', 'alpha']);
    await p.clean();
  });

  test('a finger scrolls a long list; held still first it picks the row up, and the list follows to its end', { skip }, async (t) => {
    const names = Array.from({ length: 24 }, (_, i) => `project-${String(i + 1).padStart(2, '0')}`);
    const p = await setup(t, { names, width: 390, height: 844, mobile: true });
    await p.evalJs(`openIt = () => all('.mview').at(-1).click(); openIt()`);
    const top = () => p.evalJs(`el('#projects-dialog').scrollTop`);
    const grab = `mid(editRow('project-03').querySelector('.proj-slug'))`;
    const move = (at) => p.finger('touchMove', at);
    // The swipe leaves the list coasting, and the browser says when it has come to rest. For the finger put down
    // before that, gaps and controls are taken out of its way, so that wherever it lands it is on a row.
    const bare = (on) => p.evalJs(`el('#projects-list').style.gap = '${on ? '0' : ''}';
      all('#projects-list :is(button, input, label)').forEach((e) => { e.style.pointerEvents = '${on ? 'none' : ''}'; })`);
    await p.evalJs(`el('#projects-dialog').addEventListener('scrollend', () => { window.rested = true; });
      document.addEventListener('touchstart', (e) => {
        window.landed = [e.cancelable, Boolean(e.target.closest('.proj-edit-row'))];
        window.late = window.rested;
        window.touches += 1;
      })`);
    await bare(true);
    // Its events carry their own times, 8 ms apart: on a busy machine the swipe is as quick, and the list coasts.
    const [column] = await p.evalJs(grab);
    let time;
    const flick = (type) => (at) => p.finger(type, at, (time += 0.008));
    // A stalled machine can let the list come to rest before the finger is back. That shows nothing about a
    // coasting list, so the swipe is made again, a few times at most.
    for (let tries = 1; ; tries += 1) {
      await p.evalJs('window.rested = false; window.touches = 0');
      time = Date.now() / 1000;
      await p.carry('x', `editRow('project-01')`, { grab, press: flick('touchStart'), move: flick('touchMove') });
      await flick('touchEnd')();
      await p.finger('touchStart', [column, 500]);
      await p.until('window.touches === 2');
      if (tries === 5 || !await p.evalJs('window.late')) break;
      await p.finger('touchCancel');
      await p.evalJs(`window.rested = false; el('#projects-dialog').scrollTop = 0`);
      await p.until('window.rested');
    }
    await pause(450);
    assert.deepEqual(await p.evalJs('landed'), [false, true], 'the finger came down on a row of a coasting list');
    assert.equal(await p.evalJs(`Boolean(el('.sorting-row'))`), false, 'a coasting list gives up no row');
    await p.finger('touchEnd');
    await p.until('window.rested');
    await bare(false);
    assert.ok(await top() > 40, 'the swipe scrolled');
    assert.deepEqual(await p.evalJs('[sent.length, dialogRows()]'), [0, names]);

    // Part way down, where the list could follow a finger either way.
    await p.evalJs(`el('#projects-dialog').scrollTop = 400`);
    await pause(100);
    const at = await p.evalJs(`mid(editRow('project-05').querySelector('.proj-slug'))`);
    await p.finger('touchStart', at);
    await pause(450);
    assert.equal(await p.evalJs(`Boolean(el('.sorting-row'))`), true);
    await move([at[0], at[1] + 20]);
    await pause(60);
    assert.equal(await top(), 400, 'nothing scrolls under the row in hand');
    for (let y = at[1] + 20; y < 815; y += 30) { await move([at[0], y]); await pause(8); }
    await p.until(`el('#projects-dialog').scrollTop > 1500`);
    await p.finger('touchCancel');
    await p.until('still()');
    assert.deepEqual(await p.evalJs('[sent.length, dialogRows()]'), [0, names], 'a touch the system takes away moves nothing');

    await p.evalJs(`el('#projects-dialog').scrollTop = 0`);
    await pause(100);
    const third = await p.evalJs(grab);
    await p.finger('touchStart', third);
    await pause(450);
    const end = await p.evalJs(`mid(editRow('project-01'))`);
    for (let i = 1; i <= 10; i += 1) { await move([third[0], third[1] + (end[1] - 6 - third[1]) * i / 10]); await pause(8); }
    await p.finger('touchEnd');
    await p.until(`sent.length === 1 && still()`);
    assert.deepEqual(await p.evalJs('dialogRows().slice(0, 3)'), ['project-03', 'project-01', 'project-02']);
    assert.equal(await p.evalJs('document.documentElement.scrollWidth'), 390);
    await p.clean();
  });

  test('the demo keeps the same rule for an order that has changed', async () => {
    const store = createDemoStore({ latencyMs: 0 });
    const names = async () => (await store.handle('/owner/state')).data.projects.map((p) => p.name);
    const base = await names();
    const order = [...base.slice(1), base[0]];
    assert.equal((await store.handle('/owner/projects', { action: 'reorder', order, base_order: base })).status, 200);
    const stale = await store.handle('/owner/projects', { action: 'reorder', order: base, base_order: base });
    assert.deepEqual([stale.status, stale.data.error], [409, 'stale_order']);
    assert.deepEqual(await names(), order);
    for (const [next, from] of [[order, null], [order, []], [order.slice(1), order]]) {
      assert.equal((await store.handle('/owner/projects', { action: 'reorder', order: next, base_order: from })).status, 400);
    }
    assert.equal((await store.handle('/owner/projects', { action: 'reorder', order: base.slice(0, 2) })).status, 200, 'without a base any part may be sent');
  });
});
