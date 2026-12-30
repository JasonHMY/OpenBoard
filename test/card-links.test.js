import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { tx } from '../src/db.js';
import { findChrome, openBoardPage, waitForCardHeights } from './chrome.js';
import { startBoard } from './helpers.js';

const skip = findChrome() ? false : 'Chrome not found';
const PHONE = { width: 390, height: 844, mobile: true };
// Records what the page copies. A test may switch the clipboard off.
const CLIPBOARD = `
  window.card = (id) => el('[data-card="' + id + '"]');
  window.copied = [];
  Object.defineProperty(navigator, 'clipboard', { configurable: true, get: () => window.noClipboard ? undefined
    : { writeText: async (text) => { window.copied.push(text); } } });`;

async function board(t, names = ['web']) {
  const b = await startBoard({ BOARD_TZ: 'UTC' });
  t.after(() => b.close());
  for (const name of names) await b.project(name);
  const token = await b.addAgent('bot', { label: 'Build Bot' });
  const write = async (project, key, state, fields = {}) => {
    const { status, data } = await b.act(token, 'write_card', { project, key, base: null, title: `Card ${key}`, state, ...fields });
    assert.equal(status, 200, JSON.stringify(data));
  };
  const loginLink = async () => (await b.admin('POST', '/admin/login-links', {})).data.url;
  return { b, write, loginLink };
}

async function open(t, b, options = {}) {
  const page = await openBoardPage(t, b, { ...options, before: CLIPBOARD + (options.before ?? '') });
  return {
    ...page,
    // A page of its own, as from a link in another program.
    visit: async (url) => {
      await page.send('Page.navigate', { url: 'about:blank' });
      await page.until(`location.href === 'about:blank'`);
      await page.send('Page.navigate', { url });
      await page.until(`location.origin !== 'null' && document.readyState === 'complete' && window.el?.('#main')`);
    },
    // The card stands open, in sight below the bar at the top, and has the focus.
    shown: async (id) => {
      const card = `el('[data-card="${id}"]')`;
      await page.until(`${card}?.classList.contains('open') && document.activeElement === ${card}.querySelector('.card-top')`);
      await page.until(`!document.getAnimations().some((a) => a.playState === 'running' && a.id !== 'card-asked' && ${card}.contains(a.effect.target))`);
      const [top, bottom, bar, height] = await page.evalJs(`(() => { const r = ${card}.querySelector('.card-top').getBoundingClientRect();
        const bar = el('#top'); return [r.top, r.bottom, getComputedStyle(bar).position === 'sticky' ? bar.getBoundingClientRect().bottom : 0, innerHeight]; })()`);
      assert.ok(top >= bar && bottom <= height, `${id} is in sight: ${[top, bottom, bar, height]}`);
    },
  };
}
const copyButton = (id) => `el('[data-card="${id}"] [data-action="link"]')`;
const menuButton = (id) => `el('[data-card="${id}"] .card-menu > summary')`;
// The menu stands open and still, or is gone.
const menuIs = (id, open) => `(() => { const m = ${menuButton(id)}.parentElement; return m.open === ${open} && !m.hasAttribute('data-closing')
  && !m.getAnimations({ subtree: true }).some((a) => a.playState === 'running'); })()`;

// A card just pressed has stopped growing: only then does what is in it stay where it is.
const opened = (card) => `el('${card}').classList.contains('open') && !el('${card}').getAnimations({ subtree: true }).length`;

describe('A card has its own address', () => {
  test('every open card copies an address that holds the board and the card, and nothing else', { skip }, async (t) => {
    const { b, write } = await board(t);
    await write('web', 'busy', 'doing');
    await write('web', 'ship.v2_final', 'done');
    const { evalJs, until, press, clean } = await open(t, b);
    await evalJs(`history.replaceState(null, '', '/?from=mail#t=not-a-real-token')`);
    await evalJs(`unfold('[data-card="web/busy"]')`);
    await until(opened('[data-card="web/busy"]'));
    // With the keyboard alone: the menu's button, down to Copy link, and Enter.
    const focused = (id) => evalJs(`document.activeElement === ${id}`);
    const enter = () => press('Enter', 'Enter', 13, '\r');
    const copyByKeys = async (id, tabs) => {
      const before = await evalJs('copied.length');
      await evalJs(`${menuButton(id)}.focus()`);
      await enter();
      await until(menuIs(id, true));
      for (let i = 0; i < tabs; i += 1) await press('Tab', 'Tab', 9);
      assert.equal(await focused(copyButton(id)), true, `${id}: Copy link has the keyboard`);
      await enter();
      await until(`copied.length > ${before}`);
      // Pressed, the menu folds away and the keyboard is back on its button.
      await until(menuIs(id, false));
      assert.equal(await focused(menuButton(id)), true);
      assert.deepEqual(await evalJs(`copied.slice(${before})`), [`${b.base}/#card=${id}`], 'copied once');
    };
    await copyByKeys('web/busy', 2);
    await until(`el('#async-pill').textContent.includes('Link copied')`);

    // A finished card can only be copied from.
    await evalJs(`unfold('[data-card="web/ship.v2_final"]')`);
    await until(opened('[data-card="web/ship.v2_final"]'));
    assert.deepEqual(await evalJs(`all('[data-card="web/ship.v2_final"] .card-actions button').map((x) => x.textContent)`), ['Copy link']);
    await copyByKeys('web/ship.v2_final', 1);
    // A refresh keeps the menu open and the keyboard on the button.
    await evalJs(`${menuButton('web/busy')}.click()`);
    await until(menuIs('web/busy', true));
    await evalJs(`${copyButton('web/busy')}.focus()`);
    await evalJs(`poll()`);
    await evalJs(`new Promise((r) => setTimeout(r, 100))`);
    assert.equal(await evalJs(`document.activeElement === ${copyButton('web/busy')} && document.activeElement.checkVisibility()`), true);
    await clean();
  });

  test('without a clipboard the address stands selected, ready to copy, and a refresh leaves it', { skip }, async (t) => {
    const { b, write } = await board(t);
    for (let i = 0; i < 12; i += 1) await write('web', `later-${i}`, 'doing');
    await write('web', 'busy', 'todo');
    const { evalJs, send, until, clean } = await open(t, b, PHONE);
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await evalJs(`scrollTo(0, 1e6), noClipboard = true, unfold('[data-card="web/busy"]')`);
    await until(opened('[data-card="web/busy"]'));
    await evalJs(`${copyButton('web/busy')}.click()`);
    await until(`document.activeElement.matches('.card-link')`);
    const field = `(() => { const x = document.activeElement; return [x.value, x.readOnly, x.selectionEnd - x.selectionStart, x.getAttribute('aria-label')]; })()`;
    const address = `${b.base}/#card=web/busy`;
    assert.deepEqual(await evalJs(field), [address, true, address.length, 'Link to this card']);
    // Nothing lies over it, and the card does not cut off its focus ring.
    await until(`(() => { const x = document.activeElement, r = x.getBoundingClientRect();
      return [r.left + 4, r.right - 4].every((at) => document.elementFromPoint(at, r.bottom - 4) === x) && parseFloat(getComputedStyle(x).outlineOffset) < 0; })()`);
    await write('web', 'news', 'doing');
    await evalJs(`poll()`);
    assert.deepEqual(await evalJs(field), [address, true, address.length, 'Link to this card']);
    assert.equal(await evalJs(`document.documentElement.scrollWidth`), 390);
    await clean();
  });

  test('a link copied by hand on an open card with Details stays clear of New task', { skip }, async (t) => {
    const { b, write } = await board(t);
    for (let i = 0; i < 13; i += 1) await write('web', `later-${i}`, 'doing');
    await write('web', 'busy', 'todo', {
      body: 'Summary line.\n\nMore details line 1.\nMore details line 2.\nMore details line 3.\nMore details line 4.',
      due_at: '2030-01-05T09:00:00Z',
    });
    const { evalJs, send, until, clean } = await open(t, b, PHONE);
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await evalJs(`noClipboard = true; unfold('[data-card="web/busy"]')`);
    await until(opened('[data-card="web/busy"]'));
    await waitForCardHeights({ evalJs, until }, 'web/busy');
    await evalJs('scrollTo(0, 1e6)');
    assert.ok(await evalJs(`el('[data-card="web/busy"] .card-more') !== null`));
    // A height animation can shrink the page again after the field first comes into view.
    await evalJs(`const duration = getComputedStyle(document.documentElement).getPropertyValue('--motion-spring-standard-ms');
      window.end = document.timeline.currentTime + parseFloat(duration);
      ${menuButton('web/busy')}.click(); ${copyButton('web/busy')}.click()`);
    await until(`document.timeline.currentTime >= end && ${opened('[data-card="web/busy"]')}`);
    const [top, bottom, button, visible] = await evalJs(`(() => {
      const x = el('.card-link'), r = x.getBoundingClientRect();
      return [r.top, r.bottom, el('#compose-toggle').getBoundingClientRect().top,
        [r.left + 4, r.right - 4].every((at) => [r.top + 4, r.bottom - 4].every((y) => document.elementFromPoint(at, y) === x))];
    })()`);
    assert.ok(top >= 0 && bottom <= button && visible, `field ${top}..${bottom}, New task starts at ${button}`);
    await clean();
  });

  async function copyWhileOpening(t, clipboard = false) {
    const { b, write } = await board(t);
    for (let i = 0; i < 12; i += 1) await write('web', `later-${i}`, 'doing');
    await write('web', 'busy', 'todo');
    const page = await open(t, b, PHONE);
    const { evalJs, send, until } = page;
    await send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await send('Animation.enable');
    // Opening before the first height measurement leaves no animation to press during.
    await waitForCardHeights(page, 'web/busy');
    await send('Animation.setPlaybackRate', { playbackRate: 0.01 });
    await evalJs(`scrollTo(0, 1e6); noClipboard = ${!clipboard};
      window.outer = unfold('[data-card="web/busy"]').querySelector('.card-body-outer')`);
    await until('outer.getAnimations().length');
    await evalJs(`window.fieldState = () => {
      const x = document.activeElement, r = x.getBoundingClientRect();
      // Stay inside the rounded corners and clear of New task.
      return [x.value, x.selectionEnd - x.selectionStart, r.bottom <= el('#compose-toggle').getBoundingClientRect().top,
        ...[r.left + 4, r.right - 4].flatMap((at) => [r.top + 4, r.bottom - 4].map((y) => document.elementFromPoint(at, y) === x))];
    }`);
    const state = await evalJs(`(() => {
      const [grow] = outer.getAnimations();
      window.duration = grow.effect.getComputedTiming().endTime;
      ${menuButton('web/busy')}.click();
      ${copyButton('web/busy')}.click();
      return noClipboard ? fieldState() : grow.playState;
    })()`);
    return { ...page, state, address: `${b.base}/#card=web/busy` };
  }

  test('copying without a clipboard while the card opens leaves the whole address field in sight', { skip }, async (t) => {
    const { evalJs, state, address, send, until, clean } = await copyWhileOpening(t);
    const visible = [address, address.length, true, true, true, true, true];
    assert.deepEqual(state, visible);
    await send('Animation.setPlaybackRate', { playbackRate: 1 });
    await until(opened('[data-card="web/busy"]'));
    assert.deepEqual(await evalJs('fieldState()'), visible);
    await clean();
  });

  test('copying to the clipboard lets the card keep opening', { skip }, async (t) => {
    const { evalJs, state, address, send, until, clean } = await copyWhileOpening(t, true);
    await until('copied.length');
    assert.equal(state, 'running');
    assert.deepEqual(await evalJs('[copied, !!outer.getAnimations().length, !!el(".card-link")]'), [[address], true, false]);
    await send('Animation.setPlaybackRate', { playbackRate: 1 });
    await clean();
  });

  for (const input of ['touch', 'wheel']) {
    test(`scrolling away by ${input} after copying by hand never pulls the page back`, { skip }, async (t) => {
      const { evalJs, send, until, clean } = await copyWhileOpening(t);
      assert.ok(await evalJs('scrollY > 300 && document.activeElement.matches(".card-link")'));
      if (input === 'touch') {
        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 120, y: 200 }] });
        for (let y = 250; y <= 800; y += 50) {
          await send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 120, y }] });
        }
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        await send('Input.dispatchMouseEvent', { type: 'mouseWheel', x: 120, y: 300, deltaX: 0, deltaY: -800 });
      }
      await until('scrollY === 0');
      await send('Animation.setPlaybackRate', { playbackRate: 1 });
      // Cross the original end of the opening motion even when copying ended it early.
      await evalJs('window.end = document.timeline.currentTime + duration');
      await until(`document.timeline.currentTime >= end && ${opened('[data-card="web/busy"]')}`);
      assert.equal(await evalJs('scrollY'), 0);
      await clean();
    });
  }

  test('opening an address shows that card, wherever it is, and moving on clears it', { skip }, async (t) => {
    const { b, write } = await board(t, ['web', 'attic', 'busy']);
    for (let i = 0; i < 14; i += 1) await write('web', `filler-${i}`, 'doing');
    await write('web', 'ask-1', 'you', { ask: 'Ship it?' });
    await write('web', 'ask-2', 'you', { ask: 'Or this?' });
    await write('attic', 'old', 'done');
    await write('web', 'fresh', 'done');
    await b.pool.query(`update cards set updated_at = $1 where key = 'old'`, [new Date(Date.now() - 9 * 86_400_000).toISOString()]);
    await b.pool.query(`update projects set in_others = true where name = 'attic'`);
    for (const size of [{}, PHONE]) {
      const { evalJs, send, until, visit, shown, clean } = await open(t, b, size);
      await evalJs(`el('#side-settings') && all('#activity-side')[0].click()`);
      await visit(`${b.base}/#card=attic/old`);
      await shown('attic/old');
      assert.deepEqual(await evalJs(`[location.href, localStorage.getItem('wb-project'), el('#view-title').textContent]`),
        [`${b.base}/#card=attic/old`, 'attic', 'attic']);
      // In a page that is already open the address alone is enough.
      for (const id of ['web/ask-2', 'web/filler-0', 'web/fresh']) {
        await send('Page.navigate', { url: `${b.base}/#card=${id}` });
        await shown(id);
      }
      await evalJs(`history.back()`);
      await shown('web/filler-0');
      // A reload shows it again. Another page of the board has no card in its address.
      await send('Page.reload');
      await until(`el('.focus-col .sec')`);
      await shown('web/filler-0');
      await evalJs(`el('#activity-side').click()`);
      assert.equal(await evalJs(`location.href`), `${b.base}/`);
      await clean();
    }
  });

  test('a card older than the ones the page loads is asked for by name and stays', { skip }, async (t) => {
    const { b, write } = await board(t);
    await write('web', 'archived', 'done');
    await tx(b.pool, async (c) => {
      const { rows } = await c.query(`select id from projects where name = 'web'`);
      await c.query(`update cards set updated_at = $1`, [new Date(Date.now() - 400 * 86_400_000).toISOString()]);
      for (let i = 0; i < 1000; i += 1) {
        await c.query(`insert into cards (project_id, key, title, state, version, updated_by, updated_at) values ($1, $2, $3, 'done', 1, 'owner', $4)`,
          [rows[0].id, `filler-${i}`, `Filler ${i}`, new Date(Date.now() - 3 * 86_400_000 - i * 1000).toISOString()]);
      }
    });
    const { evalJs, send, visit, shown, clean } = await open(t, b);
    await send('Page.navigate', { url: `${b.base}/#card=web/archived` });
    await shown('web/archived');
    await visit(`${b.base}/#card=web/archived`);
    await shown('web/archived');
    await evalJs(`poll()`);
    assert.equal(await evalJs(`Boolean(el('[data-card="web/archived"]'))`), true);
    await clean();
  });

  test('before sign-in an address shows nothing of the card; a used link changes nothing; signing in opens it', { skip }, async (t) => {
    const { b, write, loginLink } = await board(t);
    await write('web', 'secret-plan', 'done');
    const { evalJs, send, until, visit, shown, clean } = await open(t, b);
    const used = await loginLink();
    await visit(used);
    await until(`el('.focus-col .sec')`);
    await evalJs(`localStorage.clear(), sessionStorage.clear()`);

    await visit(`${b.base}/#card=web/secret-plan`);
    await until(`el('.sign-in-box')`);
    assert.equal(await evalJs(`document.body.innerText.includes('secret-plan') || document.title.includes('secret-plan')`), false);
    await visit(used);
    await until(`el('.sign-in-box .error-text')`);
    assert.equal(await evalJs(`location.href`), `${b.base}/`);
    await visit(await loginLink());
    await shown('web/secret-plan');
    assert.equal(await evalJs(`location.href`), `${b.base}/#card=web/secret-plan`);
    // Shown once: a later sign-in in this tab starts on the board.
    assert.equal(await evalJs(`sessionStorage.getItem('wb-card-wanted')`), null);

    // A session ended elsewhere brings the owner back to the card.
    await b.admin('POST', '/admin/sessions/revoke', {});
    await evalJs(`poll()`);
    await until(`el('.sign-in-box')`);
    await visit(await loginLink());
    await shown('web/secret-plan');

    // Signing out leaves no trace of it.
    await evalJs(`el('#logout-side').click()`);
    await until(`el('.sign-in-box')`);
    assert.deepEqual(await evalJs(`[location.href, sessionStorage.getItem('wb-card-wanted')]`), [`${b.base}/`, null]);
    await send('Page.navigate', { url: `${b.base}/#card=web/secret-plan` });
    await until(`sessionStorage.getItem('wb-card-wanted') === 'web/secret-plan'`);
    assert.equal(await evalJs(`Boolean(el('.sign-in-box'))`), true);
    await clean();
  });

  test('an address that leads nowhere says so, also on an empty board', { skip }, async (t) => {
    const { b, write } = await board(t, ['web', 'vault']);
    const { evalJs, send, until, visit, shown, clean } = await open(t, b, { ...PHONE, before: '/* the board starts empty: do not wait for a section of /owner/state */' });
    const note = `el('#card-note')`;
    const says = async (words) => {
      await until(`!${note}?.hidden && ${note}.firstChild.textContent === ${JSON.stringify(words)}`);
      assert.equal(await evalJs(`document.documentElement.scrollWidth`), 390);
    };
    const missing = 'This card was not found. Check that the whole link was copied.';
    await visit(`${b.base}/#card=web/gone`);
    await says(missing);
    assert.equal(await evalJs(`Boolean(el('#first-steps'))`), true);
    await evalJs(`${note}.querySelector('button').click()`);
    assert.deepEqual(await evalJs(`[${note}.hidden, location.href]`), [true, `${b.base}/`]);
    for (const broken of ['', 'web', 'web/', '/x', 'web/%00', '%E0%A4%A', 'web/a/b', `web/${'x'.repeat(5000)}`, '<img src=x onerror=alert(1)>']) {
      await send('Page.navigate', { url: `${b.base}/#card=${broken}` });
      await says(missing);
      await evalJs(`${note}.querySelector('button').click()`);
    }

    // A card written since the last refresh is there. One in a hidden project appears once the project is back.
    await write('web', 'just-now', 'doing');
    await send('Page.navigate', { url: `${b.base}/#card=web/just-now` });
    await shown('web/just-now');
    await write('vault', 'kept', 'doing');
    await b.pool.query(`update projects set hidden = true where name = 'vault'`);
    await visit(`${b.base}/#card=vault/kept`);
    await says('This card is in vault, a hidden project.');
    assert.equal(await evalJs(`Boolean(el('[data-card="vault/kept"]'))`), false);
    await evalJs(`${note}.querySelector('button').click()`);
    await until(`el('#projects-dialog').open`);
    await evalJs(`el('#projects-dialog').close()`);
    await b.pool.query(`update projects set hidden = false where name = 'vault'`);
    await evalJs(`poll()`);
    await shown('vault/kept');
    assert.equal(await evalJs(`${note}.hidden`), true);
    await clean();
  });

  test('the word that a card was not found is in sight on a page scrolled down', { skip }, async (t) => {
    const { b, write } = await board(t);
    for (let i = 0; i < 20; i += 1) await write('web', `filler-${i}`, 'doing');
    const { evalJs, send, until, clean } = await open(t, b);
    await evalJs(`scrollTo(0, 1e6)`);
    assert.ok(await evalJs(`scrollY > 200`));
    await send('Page.navigate', { url: `${b.base}/#card=web/gone` });
    await until(`(() => { const r = el('#card-note').getBoundingClientRect(); return r.height && r.top >= 0 && r.bottom <= innerHeight; })()`);
    await clean();
  });

  test('a board that cannot be read keeps the card for the read that works', { skip }, async (t) => {
    const { b, write } = await board(t);
    await write('web', 'later', 'done');
    const { evalJs, until, visit, shown, clean } = await open(t, b, { before: `
      const real = window.fetch;
      window.fetch = (url, init) => sessionStorage.getItem('broken') && String(url).startsWith('/owner/state')
        ? Promise.reject(new TypeError('offline')) : real(url, init);` });
    await evalJs(`sessionStorage.setItem('broken', '1')`);
    await visit(`${b.base}/#card=web/later`);
    await until(`!el('#load-error').hidden`);
    await evalJs(`sessionStorage.removeItem('broken')`);
    await evalJs(`el('#load-again').click()`);
    await shown('web/later');
    await clean();
  });

  test('the demo and the real board keep their addresses apart', { skip }, async (t) => {
    const { b, write } = await board(t, ['api-server']);
    await write('api-server', 'oauth-rollout', 'doing', { title: 'The real one' });
    const { evalJs, send, until, visit, shown, clean } = await open(t, b);
    await visit(`${b.base}/demo`);
    await until(`el('.focus-col .sec')`);
    const id = await evalJs(`(() => { const card = el('[data-section="doing"] [data-card]'); unfold('[data-card="' + card.dataset.card + '"]'); return card.dataset.card; })()`);
    await evalJs(`${copyButton(id)}.click()`);
    await until(`copied.length`);
    assert.equal(await evalJs(`copied[0]`), `${b.base}/demo#card=${id}`);
    const before = await evalJs(`JSON.stringify([localStorage, sessionStorage])`);
    await visit(`${b.base}/demo#card=${id}`);
    await shown(id);
    assert.equal(await evalJs(`JSON.stringify([localStorage, sessionStorage])`), before, 'the demo leaves nothing behind');
    assert.equal(await evalJs(`document.body.innerText.includes('The real one')`), false);
    await evalJs(`el('#logout-side').click()`);
    await until(`location.hash === ''`);
    await send('Page.navigate', { url: `${b.base}/demo#card=api-server/nothing` });
    await until(`!el('#card-note').hidden`);
    await clean();
  });

  test('on a phone the button is large enough and works by touch, in both languages and with less motion', { skip }, async (t) => {
    const { b, write } = await board(t);
    await write('web', 'busy', 'doing');
    const { evalJs, send, until, visit, shown, clean } = await open(t, b, PHONE);
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    await visit(`${b.base}/#card=web/busy`);
    // Several cards may stand open: a tint that fades marks the one asked for, without anything moving.
    await until(`el('[data-card="web/busy"]')?.getAnimations().some((a) => a.id === 'card-asked' && a.effect.getKeyframes().every((k) => !k.transform))`);
    await shown('web/busy');
    for (const [label, said] of [['Copy link', 'Link copied'], ['\u590d\u5236\u7f51\u5740', '\u7f51\u5740\u5df2\u590d\u5236']]) {
      if (said !== 'Link copied') await evalJs(`el('#lang-top').click()`);
      // Touched where it stands, with nothing over it.
      const touch = async (button) => {
        const [x, y, width, height, text, clear] = await evalJs(`(() => { const x = ${button}; x.scrollIntoView({ block: 'center' });
          const r = x.getBoundingClientRect(), at = [r.x + r.width / 2, r.y + r.height / 2];
          return [...at, r.width, r.height, x.textContent, x.contains(document.elementFromPoint(...at))]; })()`);
        assert.ok(width >= 44 && height >= 44 && clear, `${button}: ${[width, height, clear]}`);
        await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
        await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        return text;
      };
      await until(menuIs('web/busy', false));
      await touch(menuButton('web/busy'));
      await until(menuIs('web/busy', true));
      assert.equal(await touch(copyButton('web/busy')), label);
      await until(`el('#async-pill').textContent.includes(${JSON.stringify(said)})`);
      assert.equal(await evalJs(`document.documentElement.scrollWidth`), 390);
    }
    await clean();
  });
});
