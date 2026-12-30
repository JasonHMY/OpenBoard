// The page says a thing once and frames it at most twice; one decision stands open at a time, and a screen has one solid button.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { findChrome, openBoardPage, waitForCardHeights } from './chrome.js';
import { startBoard } from './helpers.js';
import { createRichBodyRenderer } from '../public/wb-body.js';

const skip = findChrome() ? false : 'Chrome not found';

const BLOCKS = [
  'Metrics: Pass rate = 99.98% (+0.12% positive) | Errors = 0',
  'Diff: Signing key',
  '| Field | Before | After |',
  '| --- | --- | --- |',
  '| Algorithm | RSA-256 | Ed25519 |',
  '| Session length | 7d | 7d |',
  'Progress: 4/5 gates complete',
  'Tabs: Breakdown', 'Tab: First | One', 'Tab: Second | Two',
  'Details: Checklist', '  Checked twice',
].join('\n');
const COMPARED = 'Options: Rollout\n- Release candidate [Recommended] | Watch it for a day\n- Publish now | Live at once for everybody\n- Wait | Nothing ships';
// Told of that choice word for word; only part of what is told; told of another choice.
const SHIP = ['Release candidate: Watch it for a day', 'Publish now: Live at once', 'Wait, Watch it for a day'];

// Four decisions: a card with every block, one that compares its choices, one whose suggestion is in words of its own, a question.
async function decisions(t, { size, look = false } = {}) {
  const b = await startBoard({ BOARD_TZ: 'UTC' });
  t.after(() => b.close());
  await b.project('web');
  await b.project('api');
  const token = await b.addAgent('bot', { label: 'Build Bot' });
  const act = async (action, input) => {
    const { status, data } = await b.act(token, action, input);
    assert.equal(status, 200, JSON.stringify(data));
    return data;
  };
  const card = (key, fields) => act('write_card', { project: 'web', key, base: null, title: `Card ${key}`, state: 'you', ...fields });
  await act('ask_owner', { project: 'api', question: 'Keep the old logs?', options: ['Keep them', 'Delete them'] });
  await card('reason', { ask: 'Which day?', suggest: 'Monday, when somebody is on call', options: ['Friday', 'Monday'] });
  await card('compare', { ask: 'How to ship?', body: COMPARED, suggest: SHIP[0], options: SHIP });
  await card('blocks', { ask: 'Switch today?', body: BLOCKS, suggest: 'Hold', options: ['Switch', 'Hold'], due_at: '2026-01-05T09:00:00Z' });
  if (look) await card('look', { state: 'done', look: true });
  const page = await openBoardPage(t, b, { ...size, before: `
    window.card = (key) => el(key === 'question' ? '[data-section="you"] [data-question]' : '[data-card="web/' + key + '"]');
    window.head = (key) => card(key).querySelector('.card-top');
    window.buttons = (key) => [...card(key).querySelectorAll('.opt-btn')];
    window.opened = () => ['blocks', 'compare', 'reason', 'question'].filter((key) => card(key)?.classList.contains('open'));
    window.still = () => !document.getAnimations().some((a) => a.playState === 'running' && a.effect.getComputedTiming().iterations !== Infinity);
    window.solid = () => {
      const probe = Object.assign(document.createElement('i'), { className: 'pri-btn' });
      document.body.append(probe);
      const accent = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return all('button, a').filter((x) => x.checkVisibility({ visibilityProperty: true, opacityProperty: true })
        && getComputedStyle(x).backgroundColor === accent).map((x) => x.textContent);
    };
    window.posted = [];
    const send = window.fetch;
    window.fetch = async (url, init) => {
      if (String(url).endsWith('/owner/reply')) {
        window.posted.push(JSON.parse(init.body));
        if (window.fail) return new Response('{}', { status: 500 });
      }
      return send(url, init);
    };` });
  const { evalJs, until } = page;
  const open = async (key) => {
    if (!(await evalJs(`card('${key}').classList.contains('open')`))) await evalJs(`head('${key}').click()`);
    await until(`card('${key}').classList.contains('open') && still()`);
  };
  await until(`still()`);
  return { b, act, card, open, ...page };
}

test('a link written with words shows the words; one that may not be shown is no more shown for having them', () => {
  const { rich } = createRichBodyRenderer({ inlineStyles: false });
  const urls = new Set();
  const link = (href, words) => `<a href="${href}" target="_blank" rel="noopener" title="${href}">${words}</a>`;
  const line = (text, opts) => rich(text, urls, opts).replace(/^<div class="rich"><div>|<\/div><\/div>$/g, '');
  assert.equal(line('See (#13, [the list](https://example.com/a_(1).md)). Done'), `See (#13, ${link('https://example.com/a_(1).md', 'the list')}). Done`);
  assert.equal(line('**[A <b>](https://example.com/a)** and [two](https://example.com/b)'),
    `${link('https://example.com/a', 'A &lt;b&gt;')} and ${link('https://example.com/b', 'two')}`);
  assert.deepEqual([...urls], ['https://example.com/a_(1).md', 'https://example.com/a', 'https://example.com/b']);
  // Not one of these is a link with words.
  for (const text of ['[x](javascript:alert(1))', '[x] (https://example.com/a)', '[x](https://example.com/a "t")', '[](https://example.com/a)', '`[x](https://example.com/a)`']) {
    assert.doesNotMatch(line(text), /title=|>x<\/a>/, text);
  }
  const owner = createRichBodyRenderer({ inlineStyles: false, isOwnerPageUrl: (url) => url.includes('own'), isHiddenLink: (url) => url.includes('hid') });
  const shown = owner.rich('[mine](https://example.com/own) [other](https://example.com/hid)', urls, { ownerBody: true });
  assert.match(shown, /href="https:\/\/example\.com\/own"[^>]*>mine<\/a>/);
  assert.doesNotMatch(shown, /example\.com\/hid|\]\(/);
});

test('the search draws no square frame round its rounded top, and forced colors still mark the field', { skip }, async (t) => {
  const b = await startBoard();
  t.after(() => b.close());
  const { evalJs, until, send, press, clean } = await openBoardPage(t, b, { demo: true });
  await press('Escape', 'Escape', 27);
  await evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true }))`);
  await until(`el('#cmdk-dialog').open && document.activeElement === el('#cmdk-input')`);
  const head = `(() => { const s = getComputedStyle(el('.cmdk-head')); return [s.boxShadow, s.outlineStyle, s.outlineWidth, s.outlineColor]; })()`;
  assert.deepEqual(await evalJs(head), ['none', 'solid', '2px', 'rgba(0, 0, 0, 0)']);
  await send('Emulation.setEmulatedMedia', { features: [{ name: 'forced-colors', value: 'active' }] });
  const [, style, width, color] = await evalJs(head);
  assert.deepEqual([style, width], ['solid', '2px']);
  assert.notEqual(color, 'rgba(0, 0, 0, 0)');
  await clean();
});

test('a comparison lists only the rows that changed, and says so when none did', () => {
  const { rich } = createRichBodyRenderer({ labels: { emptyChangesLabel: 'No differences' } });
  const some = rich('Diff: Keys\n| Field | Before | After |\n| --- | --- | --- |\n| Algorithm | RSA | Ed25519 |\n| Length | 7d | 7d |', []);
  assert.match(some, /Algorithm/);
  assert.doesNotMatch(some, /Length|<button|No differences/);
  const none = rich('Diff: Keys\n| Field | Before | After |\n| --- | --- | --- |\n| Length | 7d | 7d |', []);
  assert.match(none, /No differences/);
  assert.doesNotMatch(none, /Length|hidden/);
});

describe('Less on the page', () => {
  test('blocks in a card have no ground of their own, and a before and an after tell apart without one', { skip }, async (t) => {
    const { evalJs, until, open, clean } = await decisions(t);
    await open('blocks');
    await evalJs(`card('blocks').querySelector('.card-more > summary').click()`);
    await until('still()');
    const framed = `['.v-metric', '.v-prog', '.v-tabs', '.card-more', '.dt-sub', '.v-diff', '.ds-iui-diff__row'].filter((sel) => {
      const s = getComputedStyle(card('blocks').querySelector(sel));
      return s.backgroundColor !== 'rgba(0, 0, 0, 0)' || s.paddingLeft !== '0px';
    })`;
    assert.deepEqual(await evalJs(framed), []);
    // Neither side of the comparison, nor anything it stands in, nor the text in Details.
    const grounds = await evalJs(`(() => {
      const out = [], see = (node) => { const s = getComputedStyle(node); out.push([node.className || node.tagName, s.backgroundColor, s.backgroundImage]); };
      for (const cell of card('blocks').querySelectorAll('.ds-iui-diff__cell')) for (let n = cell; !n.matches('.rich'); n = n.parentElement) see(n);
      card('blocks').querySelectorAll('.card-more .dt, .card-more .rich, .card-more .rich > :is(div, p, ul, h5), .card-more .rich li').forEach(see);
      return { sides: card('blocks').querySelectorAll('.ds-iui-diff__cell--before, .ds-iui-diff__cell--after').length, inDetails: Boolean(card('blocks').querySelector('.card-more .rich')),
        filled: out.filter(([, colour, image]) => colour !== 'rgba(0, 0, 0, 0)' || image !== 'none') };
    })()`);
    assert.deepEqual(grounds, { sides: 2, inDetails: true, filled: [] });
    // Each side has its name in sight over it, and the new value stands out by its colour and weight.
    const sides = await evalJs(`['before', 'after'].map((side) => {
      const cell = card('blocks').querySelector('.ds-iui-diff__cell--' + side), name = cell.querySelector('.ds-iui-diff__cell-tag');
      const at = name.getBoundingClientRect(), s = getComputedStyle(cell);
      return { says: cell.innerText, named: at.width > 20 && at.height > 10 && document.elementFromPoint(at.x + 4, at.y + at.height / 2) === name, color: s.color, weight: Number(s.fontWeight) };
    })`);
    assert.deepEqual(sides.map((x) => x.named), [true, true]);
    assert.match(sides[0].says, /Before\s*RSA-256/);
    assert.match(sides[1].says, /After\s*Ed25519/);
    assert.notEqual(sides[0].color, sides[1].color);
    assert.ok(sides[1].weight > sides[0].weight);
    assert.match(await evalJs(`card('blocks').querySelector('.card-more').innerText`), /Checklist\s*Checked twice/);
    await clean();
  });

  test('an option is written once: the suggested one is solid, says so to a screen reader and sends its own words', { skip }, async (t) => {
    const { evalJs, until, open, clean } = await decisions(t);
    await open('blocks');
    assert.equal(await evalJs(`card('blocks').querySelectorAll('.suggest-line').length`), 0);
    assert.deepEqual(await evalJs(`buttons('blocks').map((x) => [x.textContent, x.classList.contains('opt-suggested')])`), [['Hold (suggested)', true], ['Switch', false]]);
    assert.ok(await evalJs(`buttons('blocks')[0].querySelector('.sr-only').offsetWidth`) <= 1);
    await evalJs(`buttons('blocks')[0].click()`);
    await until(`!card('blocks')?.classList.contains('is-you')`);
    assert.deepEqual(await evalJs(`posted.map((x) => x.option)`), ['Hold']);
    await clean();
  });

  test('a suggestion in words of its own keeps its line whole, and then no option is marked or moved', { skip }, async (t) => {
    const { card, evalJs, until, open, clean } = await decisions(t);
    const told = {
      reason: ['Monday, when somebody is on call', ['Friday', 'Monday']],
      either: ['Either, as long as somebody is on call', ['Friday', 'Monday']],
      negated: ['Not Monday, nobody is on call', ['Friday', 'Monday']],
      asked: ['Monday? No, Friday', ['Friday', 'Monday']],
      turned: ['Monday, no. Friday is better.', ['Friday', 'Monday']],
      target: ['Ship: staging', ['Wait', 'Ship: production']],
      sort: ['Ship (staging)', ['Wait', 'Ship (production)']],
      part: ['Ship', ['Wait', 'Ship: production']],
      signed: ['-5', ['10', '5']],
      labelled: ['Ship: staging', ['Wait', 'Ship: production (recommended)']],
      opposite: ['Yes, wait until Monday', ['No, hold', 'Yes, ship']],
      undone: ['Ship: do not ship yet', ['Hold', 'Ship: staging']],
      paused: ['Ship: wait', ['Hold', 'Ship: staging']],
      limited: ['Deploy only after review', ['Hold', 'Deploy']],
      half: ['Enable', ['Disable cache', 'Enable cache']],
      // These two do name an option. What follows it could as well take it back, so they are not marked either.
      because: ['Ship: staging, because it is safer', ['Ship: production', 'Ship: staging']],
      wide: ['Ship: staging\uff0c\u56e0\u4e3a\u5b89\u5168', ['Ship: production', 'Ship: staging']],
    };
    for (const [key, [suggest, options]] of Object.entries(told)) if (key !== 'reason') await card(key, { ask: 'Which one?', suggest, options });
    await evalJs('poll()');
    for (const [key, [suggest, options]] of Object.entries(told)) {
      await until(`card('${key}')`);
      await open(key);
      const [line, names, marked] = await evalJs(`[card('${key}').querySelector('.suggest-line').innerText, buttons('${key}').map((x) => x.textContent),
        card('${key}').querySelectorAll('.opt-suggested').length]`);
      assert.ok(line.endsWith(suggest), `${key}: ${line}`);
      assert.deepEqual([names, marked], [options, 0], key);
    }
    // The option itself is marked, whatever space, quotes or full stop stand round it.
    const same = { plain: 'Ship: staging', spaced: '  Ship: staging ', stopped: 'Ship: staging.', closed: 'Ship: staging\u3002', quoted: '"Ship: staging"' };
    for (const [key, suggest] of Object.entries(same)) await card(key, { ask: 'Which one?', suggest, options: ['Ship: production', 'Ship: staging'] });
    await evalJs('poll()');
    for (const key of Object.keys(same)) {
      await until(`card('${key}')`);
      await open(key);
      assert.deepEqual(await evalJs(`[buttons('${key}').map((x) => x.textContent), Boolean(card('${key}').querySelector('.suggest-line'))]`),
        [['Ship: staging (suggested)', 'Ship: production'], false], key);
    }
    await open('reason');
    await evalJs(`buttons('reason')[1].click()`);
    await until('posted.length');
    assert.deepEqual(await evalJs(`posted.map((x) => x.option)`), ['Monday']);
    await clean();
  });

  test('choices compared in the text have one button each, which leaves out only what is said there in the same words', { skip }, async (t) => {
    const { evalJs, until, open, clean } = await decisions(t);
    await open('compare');
    assert.equal(await evalJs(`card('compare').querySelectorAll('.v-opt-pick').length`), 0);
    assert.deepEqual(await evalJs(`buttons('compare').map((x) => [x.textContent, x.title])`),
      [['Release candidate (suggested)', SHIP[0]], [SHIP[1], ''], [SHIP[2], '']]);
    await evalJs(`buttons('compare')[0].click()`);
    await until(`!card('compare')?.classList.contains('is-you')`);
    assert.deepEqual(await evalJs(`posted.map((x) => x.option)`), [SHIP[0]]);
    await clean();
  });

  test('a question whose answer did not go through gets its button back as it was', { skip }, async (t) => {
    const { evalJs, until, open } = await decisions(t);
    await open('question');
    await evalJs(`window.fail = true; buttons('question')[1].click()`);
    await until(`posted.length === 1 && buttons('question').every((x) => !x.disabled)`);
    assert.deepEqual(await evalJs(`buttons('question').map((x) => x.textContent)`), ['Keep them', 'Delete them']);
    assert.deepEqual(await evalJs('opened()'), ['question']);
    await evalJs(`window.fail = false; buttons('question')[1].click()`);
    await until(`!card('question')`);
    assert.deepEqual(await evalJs(`posted.map((x) => x.option)`), ['Delete them', 'Delete them']);
  });

  test('one decision is open at a time; what was typed stays and is said on the folded card', { skip }, async (t) => {
    const { evalJs, until, clean } = await decisions(t);
    const order = await evalJs(`all('[data-section="you"] :is([data-card], [data-question])').map((x) => x.dataset.card?.slice(4) ?? 'question')`);
    assert.equal(order.length, 4);
    const [first, second, third, last] = order;
    assert.deepEqual(await evalJs('opened()'), [first]);
    await evalJs(`(() => { const box = card('${first}').querySelector('textarea'); box.value = 'Ask Build Bot first'; box.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    for (const next of [last, second, third]) {
      await evalJs(`head('${next}').scrollIntoView({ block: 'center' })`);
      const top = await evalJs(`head('${next}').getBoundingClientRect().top`);
      await evalJs(`head('${next}').click()`);
      await until('still()');
      assert.deepEqual(await evalJs('opened()'), [next]);
      const [now, scrolled] = await evalJs(`[head('${next}').getBoundingClientRect().top, scrollY]`);
      assert.ok(Math.abs(now - top) < 2 || scrolled === 0, `${next} moved from ${top} to ${now}`);
      assert.equal(await evalJs(`card('${first}').querySelector('.card-unsent').checkVisibility() && card('${first}').querySelector('.card-unsent').textContent`), 'Not sent yet');
      assert.equal(await evalJs(`card('${next}').querySelector('.card-unsent')?.checkVisibility() ?? false`), false);
      assert.equal(await evalJs(`card('${first}').querySelector('.card-body-outer').inert`), true);
    }
    await evalJs('poll()');
    assert.deepEqual(await evalJs('opened()'), [third], 'a refresh leaves it open');
    await evalJs(`head('${first}').click()`);
    await until('still()');
    assert.deepEqual(await evalJs('opened()'), [first]);
    assert.equal(await evalJs(`card('${first}').querySelector('textarea').value`), 'Ask Build Bot first');
    await evalJs(`head('${first}').click()`);
    await until('still()');
    await evalJs('poll()');
    assert.deepEqual(await evalJs('opened()'), [], 'folded by hand, none is open');
    await clean();
  });

  test('after an answer the next one opens, and Undo brings the answered one back open', { skip }, async (t) => {
    const { evalJs, until, clean } = await decisions(t);
    const [first] = await evalJs('opened()');
    const second = await evalJs(`(() => { const x = all('[data-section="you"] :is([data-card], [data-question])')[1]; return x.dataset.card?.slice(4) ?? 'question'; })()`);
    await evalJs(`buttons('${first}')[0].click()`);
    await until(`opened().join() === '${second}'`);
    await until(`el('.ds-toast-stack__action')`);
    assert.equal(await evalJs('posted.length'), 1);
    await evalJs(`el('.ds-toast-stack__action').click()`);
    await until(`opened().join() === '${first}'`);
    await until('still()');
    await evalJs('poll()');
    assert.deepEqual(await evalJs('opened()'), [first]);
    await clean();
  });

  test('the decision that opens after an answer has its full height from the first frame, and one opened above snaps shut', { skip }, async (t) => {
    const { evalJs, until, clean } = await decisions(t);
    // How far the frame of a card's body is from what it holds, on every frame painted.
    const watch = (sel, ends) => evalJs(`(() => { window.off = []; const f = () => { const x = el('${sel}'); if (x && (${ends})(x)) {
      const o = x.querySelector('.card-body-outer'); off.push(Math.abs(o.offsetHeight - o.firstElementChild.offsetHeight)); } window.frame = requestAnimationFrame(f); }; f(); })()`);
    const seen = async () => {
      await until('off.length > 30 && still()');
      await evalJs('cancelAnimationFrame(frame)');
      return evalJs('Math.max(...off)');
    };
    const [first, second] = await evalJs(`all('[data-section="you"] :is([data-card], [data-question])').map((x) => x.dataset.card?.slice(4) ?? 'question')`);
    const sel = (key) => key === 'question' ? '[data-section="you"] [data-question]' : `[data-card="web/${key}"]`;
    await watch(sel(first), `(x) => !x.classList.contains('open')`);
    await evalJs(`head('${second}').click()`);
    assert.ok(await seen() <= 1, `${first} folds at once`);
    await evalJs(`head('${first}').click()`);
    await until('still()');
    await watch(sel(second), `(x) => x.classList.contains('open')`);
    await evalJs(`buttons('${first}')[0].click()`);
    assert.ok(await seen() <= 1, `${second} opens at once`);
    // Its height is known again: folding by hand takes it in from there.
    await waitForCardHeights({ evalJs, until }, second);
    const height = await evalJs(`card('${second}').querySelector('.card-body-outer').offsetHeight`);
    await evalJs(`head('${second}').click()`);
    await until(`card('${second}').querySelector('.card-body-outer').getAnimations().length`);
    const from = await evalJs(`parseFloat(card('${second}').querySelector('.card-body-outer').getAnimations()[0].effect.getKeyframes()[0].height)`);
    assert.ok(Math.abs(from - height) <= 1, `folds from ${from}, stood at ${height}`);
    await clean();
  });

  test('a card opened from the search stands open alone, and each page keeps its own', { skip }, async (t) => {
    const { evalJs, until, clean } = await decisions(t);
    const [first] = await evalJs('opened()');
    await evalJs(`(() => { el('#cmdk-top').click(); const x = el('#cmdk-input'); x.value = 'Card reason'; x.dispatchEvent(new Event('input')); })()`);
    await until(`el('.ds-cmd__item')`);
    await evalJs(`all('.ds-cmd__item').find((x) => x.textContent.includes('Card reason')).click()`);
    await until(`opened().join() === 'reason'`);
    await evalJs(`all('#vlist .nav-row')[0].click()`);
    await until(`el('[data-section="you"] [data-question]')`);
    assert.deepEqual(await evalJs('opened()'), [first]);
    await clean();
  });

  test('a folded question still says what it asks', { skip }, async (t) => {
    const { evalJs, open, until } = await decisions(t);
    await open('blocks');
    assert.match(await evalJs(`head('question').innerText`), /Keep the old logs\?/);
    assert.equal(await evalJs(`head('question').getAttribute('aria-expanded')`), 'false');
    await evalJs(`head('question').focus()`);
    await evalJs('poll()');
    assert.equal(await evalJs(`document.activeElement === head('question')`), true, 'a refresh keeps the focus');
    await evalJs(`head('question').dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))`);
    await until(`opened().join() === 'question'`);
    assert.equal(await evalJs(`card('question').innerText.split('Keep the old logs?').length`), 2, 'and once only when open');
  });

  for (const [width, height, mobile] of [[390, 844, true], [1280, 900, false]]) {
    test(`a page has one solid button, and nothing runs over at ${width}`, { skip }, async (t) => {
      const { evalJs, until, open, clean } = await decisions(t, { size: { width, height, mobile }, look: true });
      for (const [key, name] of [['blocks', 'Hold (suggested)'], ['compare', 'Release candidate (suggested)']]) {
        await open(key);
        assert.deepEqual(await evalJs('solid()'), [name]);
      }
      // Not innerWidth: it counts the page's own scrollbar, which takes 15px on Linux.
      assert.equal(await evalJs('document.documentElement.scrollWidth - document.documentElement.clientWidth'), 0);
      await evalJs(`all('#vlist .nav-row, #mobile-views .mview').filter((x) => x.checkVisibility()).find((x) => x.textContent.startsWith('Inbox')).click()`);
      await until(`el('.panel [data-question]')`);
      const [suggested, now] = await evalJs(`[all('.panel .opt-suggested').map((x) => x.textContent).sort(), solid()]`);
      assert.deepEqual(suggested, ['Hold (suggested)', 'Release candidate: Watch it for a day (suggested)']);
      assert.ok(now.length <= 1, `the Questions page has ${now}`);
      await clean();
    });
  }

  test('the project and the day are plain words under the title, and a day gone by is in the reminder colour', { skip }, async (t) => {
    const { evalJs } = await decisions(t);
    const at = await evalJs(`(() => {
      const box = (sel) => head('blocks').querySelector(sel).getBoundingClientRect(), look = (sel) => getComputedStyle(head('blocks').querySelector(sel));
      const probe = Object.assign(document.createElement('i'), { id: 'probe' });
      document.body.append(probe);
      probe.style.color = 'var(--late)';
      return { under: box('.card-proj').top >= box('.card-title').bottom - 1, plain: ['.card-proj', '.due-chip'].map((sel) => look(sel).backgroundColor),
        late: look('.due-chip').color === getComputedStyle(probe).color, words: head('blocks').querySelector('.card-where').textContent };
    })()`);
    assert.equal(at.under, true);
    assert.deepEqual(at.plain, ['rgba(0, 0, 0, 0)', 'rgba(0, 0, 0, 0)']);
    assert.equal(at.late, true);
    assert.match(at.words, /^web, overdue \S/);
  });
});

async function tidy(t, size) {
  const b = await startBoard({ BOARD_TZ: 'UTC' });
  t.after(() => b.close());
  await b.project('web');
  const token = await b.addAgent('bot', { label: 'Build Bot' });
  const act = async (action, input) => {
    const { status, data } = await b.act(token, action, input);
    assert.equal(status, 200, JSON.stringify(data));
    return data;
  };
  const card = (key, fields) => act('write_card', { project: 'web', key, base: null, title: `Card ${key}`, ...fields });
  await card('steps', { state: 'doing', steps: [{ name: 'Read the logs', status: 'done' }, { name: 'Fix the parser', status: 'doing' }] });
  await card('pair', { state: 'you', ask: 'How to ship?', options: ['Now', 'Later'],
    body: 'Options: Rollout\n- Now | Live at once\n- Later | Watch it for a day' });
  await card('answered', { state: 'you', ask: 'Which day?', options: ['Friday', 'Monday'] });
  const owner = await b.owner();
  const q = (await owner('GET', '/owner/state')).data.questions.find((x) => x.key === 'answered');
  assert.equal((await owner('POST', '/owner/reply', { question_id: q.id_str, option: 'Monday' })).status, 200);
  const page = await openBoardPage(t, b, size);
  await page.evalJs(`for (const key of ['steps', 'pair', 'answered']) unfold('[data-card="web/' + key + '"]')`);
  await page.until(`el('[data-card="web/steps"] .steps-box') && el('[data-card="web/pair"] .v-opts') && el('[data-card="web/answered"] .last-ans')`);
  return page;
}

for (const [width, height] of [[1280, 900], [390, 844]]) {
  test(`at ${width}px the current step is named once, the last answer is plain text and two choices fill the row`, { skip }, async (t) => {
    const { evalJs, until, clean } = await tidy(t, { width, height, mobile: width < 960 });
    await until(`!document.getAnimations().some((a) => a.playState === 'running' && a.effect.getComputedTiming().iterations !== Infinity)`);
    // In sight once, on the line of progress and in the list of steps it opens.
    const named = () => evalJs(`el('[data-card="web/steps"] .card-body-wrap').innerText.split('Fix the parser').length - 1`);
    assert.equal(await named(), 1);
    await evalJs(`el('[data-card="web/steps"] .steps-box > summary').click()`);
    await until(`el('[data-card="web/steps"] .steps-list').checkVisibility()`);
    assert.equal(await named(), 1);
    assert.match(await evalJs(`el('[data-card="web/steps"] .steps-list').innerText`), /Read the logs/);
    assert.deepEqual(await evalJs(`(() => { const s = getComputedStyle(el('[data-card="web/answered"] .last-ans')); return [s.borderLeftWidth, s.paddingLeft]; })()`), ['0px', '0px']);
    const { row, options } = await evalJs(`(() => { const box = (x) => x.getBoundingClientRect().toJSON(); const v = el('[data-card="web/pair"] .v-opts');
      return { row: box(v), options: [...v.querySelectorAll('.v-opt')].map(box) }; })()`);
    assert.equal(options.length, 2);
    const near = (a, b) => Math.abs(a - b) < 1;
    assert.ok(near(options[0].left, row.left) && near(options[1].right, row.right), JSON.stringify({ row, options }));
    assert.equal(options[0].top === options[1].top, width >= 960, 'side by side on a computer, one under the other on a phone');
    assert.equal(await evalJs('document.documentElement.scrollWidth - document.documentElement.clientWidth'), 0);
    await clean();
  });
}
