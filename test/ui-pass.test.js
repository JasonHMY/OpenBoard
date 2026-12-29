// Headings move with their cards, what is picked pushes nothing, and small things line up.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { findChrome, openBoardPage } from './chrome.js';
import { startBoard } from './helpers.js';

const skip = findChrome() ? false : 'Chrome not found';
const BODY = ['Progress: 4/5 gates complete', '```', 'one two three four five six seven eight nine ten '.repeat(12).trim(), '```', 'Details: What was checked', '  Sign in'].join('\n');

async function board(t) {
  const b = await startBoard({ BOARD_TZ: 'UTC' });
  t.after(() => b.close());
  await b.project('web');
  await b.project('api');
  const token = await b.addAgent('bot', { label: 'Build Bot' });
  const card = async (key, state, fields = {}) => {
    const { status, data } = await b.act(token, 'write_card', { project: 'web', key, base: null, title: `Card ${key}`, state, ...fields });
    assert.equal(status, 200, JSON.stringify(data));
  };
  await card('read', 'done', { look: true });
  await card('look', 'done', { look: true });
  await card('stop', 'stopped');
  await card('work', 'doing', { body: BODY });
  await b.act(token, 'add_todo', { project: 'web', title: 'Sign the form', date: new Date().toISOString().slice(0, 10), note: 'Both pages.' });
  return { b, card };
}

const media = (page, features) => page.send('Emulation.setEmulatedMedia', { features: Object.entries(features).map(([name, value]) => ({ name, value })) });
const REST = `Promise.allSettled(document.getAnimations().filter((a) => a.effect.getComputedTiming().iterations !== Infinity).map((a) => a.finished))`;
// Where things stand before the change, on its first frame, half way and at the end.
const MOVES = `
  window.parts = ['stopped .sec-head', 'stopped .card', 'todos .sec-head', 'todos .todo-card', 'doing .sec-head', 'doing .calm-list', 'doing .card'];
  window.tops = () => parts.map((p) => { const [sec, what] = p.split(' '); return el('[data-section="' + sec + '"] ' + what).getBoundingClientRect().top; });
  window.slides = () => document.getAnimations().filter((a) => a.effect.target.closest('.focus-col') && a.effect.getKeyframes().some((k) => /translate/.test(k.transform ?? '')));
  window.moved = async (change, changed) => {
    const before = tops();
    change();
    while (!changed()) await new Promise(requestAnimationFrame);
    await Promise.resolve();
    const runs = slides();
    const at = (part) => { for (const a of runs) { a.pause(); a.currentTime = a.effect.getComputedTiming().endTime * part; } return tops(); };
    const fresh = document.getAnimations().filter((a) => a.effect.target.matches('.sec-head, .card') && a.effect.getKeyframes()[0].opacity === '0').map((a) => a.effect.target.closest('.sec').dataset.section);
    const out = { before, runs: runs.length, fresh, first: at(0), half: at(0.5) };
    for (const a of runs) a.finish();
    return { ...out, after: tops() };
  };`;

describe('A pass over the page', { skip }, () => {
  for (const [width, mobile] of [[1280, false], [390, true]]) {
    test(`${width}px: a heading and its ground move together with the cards`, async (t) => {
      const { b, card } = await board(t);
      const page = await openBoardPage(t, b, { width, mobile, before: MOVES });
      const { evalJs, until, clean } = page;
      await until(`el('[data-section="todos"] .todo-it')`);
      const read = `moved(() => el('[data-card="web/read"] .seen-btn').click(), () => !el('[data-section="look"] [data-card="web/read"]'))`;
      const news = `moved(() => poll(), () => el('[data-card="web/ask"]'))`;
      const together = (seen, way) => {
        const total = seen.after[0] - seen.before[0];
        assert.ok(Math.sign(total) === way && Math.abs(total) > 40, `there is somewhere to go: ${JSON.stringify(seen)}`);
        seen.before.forEach((top, i) => {
          assert.ok(Math.abs(seen.first[i] - top) <= 1, `part ${i} starts where it was: ${seen.first[i]} against ${top}`);
          const gone = (seen.half[i] - seen.half[0]) - (seen.after[i] - seen.after[0]);
          assert.ok(Math.abs(gone) <= 1, `part ${i} keeps its distance on the way: ${gone}`);
        });
      };
      await evalJs(REST);
      together(await evalJs(read), -1);
      await card('ask', 'you', { ask: 'Go on?' });
      await evalJs(REST);
      const arrival = await evalJs(news);
      together(arrival, 1);
      assert.deepEqual(arrival.fresh, ['you', 'you'], 'the new heading and its card fade in, and nothing else does');

      // News that comes half way goes on from where things are just then.
      await card('ask2', 'you', { ask: 'And this?' });
      await evalJs(REST);
      await evalJs(`(async () => {
        poll();
        while (!el('[data-card="web/ask2"]')) await new Promise(requestAnimationFrame);
        await Promise.resolve();
        for (const a of slides()) { a.pause(); a.currentTime = a.effect.getComputedTiming().endTime * 0.3; }
      })()`);
      await card('ask3', 'you', { ask: 'And that?' });
      together(await evalJs(news.replace('web/ask', 'web/ask3')), 1);

      await media(page, { 'prefers-reduced-motion': 'reduce' });
      await evalJs(REST);
      const still = await evalJs(read.replaceAll('web/read', 'web/look'));
      assert.deepEqual([still.runs, still.fresh], [0, []], 'nothing slides or fades under reduced motion');
      assert.deepEqual(still.first, still.after);
      await clean();
    });
  }

  test('picking a project or a page leaves the tabs beside it where they were', async (t) => {
    const { b } = await board(t);
    const { evalJs, until, clean } = await openBoardPage(t, b, { width: 390, height: 844, mobile: true });
    const widths = () => evalJs(`all('.mtab, .mview').map((x) => [x.dataset.mobileKey, x.getBoundingClientRect().width])`);
    const before = await widths();
    for (const key of ['project:web', 'view:agents', 'view:activity']) {
      await evalJs(`el('[data-mobile-key="${key}"]').click()`);
      await until(`el('[data-mobile-key="${key}"]').ariaSelected === 'true'`);
      assert.deepEqual(await widths(), before, key);
    }
    await clean();
  });

  test('the arrow of a to-do turns no longer than what it folds', async (t) => {
    const { b } = await board(t);
    const { evalJs, until, clean } = await openBoardPage(t, b);
    await until(`el('.todo-it')`);
    for (const way of ['unfolds', 'folds']) {
      const [arrow, words] = await evalJs(`(async () => {
        const row = el('.todo-it');
        row.querySelector('.todo-tx').click();
        const ends = ['.chev', '.todo-detail'].map((s) => Math.max(...row.querySelector(s).getAnimations().map((a) => a.effect.getComputedTiming().endTime)));
        for (const a of row.getAnimations({ subtree: true })) a.finish();
        return ends;
      })()`);
      assert.ok(words > 0 && arrow <= words, `${way}: ${arrow} against ${words}`);
    }
    await clean();
  });

  test('every dialog dims the page alike, and the line for a new to-do shows its ring in the dark', async (t) => {
    const { b } = await board(t);
    const page = await openBoardPage(t, b);
    const { evalJs, until, clean } = page;
    for (const scheme of ['light', 'dark']) {
      await media(page, { 'prefers-color-scheme': scheme });
      const dims = await evalJs(`all('dialog').map((d) => getComputedStyle(d, '::backdrop').backgroundColor)`);
      assert.ok(dims.length > 5);
      assert.equal(new Set(dims).size, 1, `${scheme}: ${dims}`);
    }
    await evalJs(`el('[data-nav-key="proj:web"]').click()`);
    await until(`el('.todo-add input')`);
    const contrast = await evalJs(`(() => {
      el('.todo-add input').focus();
      const light = (css) => { const [r, g, b] = css.match(/[\\d.]+/g).map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
      const [a, z] = [light(getComputedStyle(el('.todo-add')).boxShadow.match(/rgb[^)]*/)[0]), light(getComputedStyle(el('.todo-card')).backgroundColor)].sort((x, y) => y - x);
      return (a + 0.05) / (z + 0.05);
    })()`);
    assert.ok(contrast >= 3, `ring against its ground: ${contrast}`);
    await clean();
  });

  for (const [width, mobile] of [[1280, false], [390, true]]) {
    test(`${width}px: a draft has its whole width beside Copy, and a fold the board's own arrow`, async (t) => {
      const { b } = await board(t);
      const { evalJs, until, clean } = await openBoardPage(t, b, { width, mobile });
      await evalJs(`el('[data-card="web/work"] .card-top').click()`);
      await until(`el('.code')`);
      await evalJs(REST);
      for (const lang of ['en', 'zh']) {
        const seen = await evalJs(`(() => {
          const code = el('.code'), text = code.querySelector('code').getClientRects(), box = code.getBoundingClientRect();
          const copy = code.querySelector('.copy'), words = copy.querySelector('span');
          const range = document.createRange(); range.selectNodeContents(code.querySelector('code'));
          const over = () => { const c = copy.getBoundingClientRect(); return [...range.getClientRects()].some((r) => r.right > c.left && r.top < c.bottom && r.bottom > c.top); };
          const out = { right: Math.max(...[...range.getClientRects()].map((r) => r.right)) - box.left, width: box.width, over: over(), inside: copy.getBoundingClientRect().bottom <= box.bottom };
          words.textContent = '${lang === 'en' ? 'Copied' : '\\u5df2\\u590d\\u5236'}';
          out.overDone = over();
          return out;
        })()`);
        assert.deepEqual([seen.over, seen.overDone, seen.inside], [false, false, true], JSON.stringify(seen));
        assert.ok(seen.width - seen.right < 60, `lines below Copy reach the edge: ${JSON.stringify(seen)}`);
      }
      assert.deepEqual(await evalJs(`(() => { const s = el('.card-more > summary'); return [getComputedStyle(s).display, getComputedStyle(s).listStyleType, getComputedStyle(s, '::before').width]; })()`), ['flex', 'none', '6px']);
      await evalJs(`el('.card-more > summary').click()`);
      assert.match(await evalJs(`el('.card-more').innerText`), /What was checked\s*Sign in/);
      assert.ok(await evalJs('document.documentElement.scrollWidth <= innerWidth'));
      await clean();
    });
  }

  test('a first read that fails keeps the name and the settings, and what needs a board waits for it', async (t) => {
    const { b } = await board(t);
    const { evalJs, until, resize, clean } = await openBoardPage(t, b, { before: `
      window.down = true;
      const real = window.fetch;
      window.fetch = (url, init) => (down && String(url).startsWith('/owner/state') ? Promise.reject(new TypeError('offline')) : real(url, init));` });
    await until(`!el('#load-error').hidden`);
    const shown = (s) => evalJs(`all('${s}').filter((x) => x.checkVisibility()).map((x) => x.id || x.textContent)`);
    assert.deepEqual(await shown('#side .brand-name, #side .brand-icon, #side button, #side .side-sec'), ['', 'brand-name', 'side-fold', 'side-settings']);
    await evalJs(`el('#side-settings').click()`);
    await until(`el('#side-menu').matches(':popover-open')`);
    assert.deepEqual(await shown('#side-menu > *'), ['theme-side', 'lang-side', 'shortcuts-side', 'logout-side']);
    await evalJs('poll()');
    assert.ok(await evalJs(`el('#side-menu').matches(':popover-open')`), 'another failed read leaves the menu open');
    await evalJs(`el('#side-menu').hidePopover(); down = false; el('#load-again').click()`);
    await until(`el('.card') && el('#plist .nav-row')`);
    await evalJs(`el('#side-settings').click()`);
    assert.deepEqual(await shown('#side-menu > :not([id^="notify"])'), ['find-side', 'agents-side', 'activity-side', 'speed-side', '', 'theme-side', 'lang-side', 'shortcuts-side', 'logout-side']);
    assert.deepEqual(await shown('#side #manage-projects'), ['manage-projects']);
    // Signed out, there is no sidebar.
    await evalJs(`el('#logout-side').click()`);
    await until(`el('.sign-in-box')`);
    assert.deepEqual(await shown('#side'), []);
    await resize(390, 844);
    await clean();
  });
});
