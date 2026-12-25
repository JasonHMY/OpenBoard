import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { findChrome, openCdp } from './chrome.js';
import { startBoard, tempDir } from './helpers.js';
import { createDemoStore } from '../public/demo-data.js';

const HOUR = 3600_000;
// A time zone where it is about noon now, so "earlier today" and "yesterday" both exist whenever this runs.
const noon = 12 - new Date().getUTCHours();
const NOON_TZ = `Etc/GMT${noon > 0 ? '-' : '+'}${Math.abs(noon)}`;
const ago = (hours) => new Date(Date.now() - hours * HOUR).toISOString();

async function board(t) {
  const b = await startBoard({ BOARD_TZ: NOON_TZ, BOARD_PREVIEW_ORIGINS: 'https://preview.example.com' });
  t.after(() => b.close());
  await b.project('web');
  const token = await b.addAgent('bot', { label: 'Build Bot' });
  const write = async (key, state, fields = {}) => {
    const { status, data } = await b.act(token, 'write_card', { project: 'web', key, base: null, title: `Card ${key}`, state, ...fields });
    assert.equal(status, 200, JSON.stringify(data));
  };
  const at = (key, hours) => b.pool.query('update cards set updated_at = $2 where key = $1', [key, ago(hours)]);
  const seen = (hours) => b.pool.query('update agents set last_seen_at = $2 where id = $1', ['bot', hours === null ? null : ago(hours)]);
  return { b, token, write, at, seen, owner: await b.owner() };
}

async function page(t, b, { width = 1280, height = 860, mobile = false, fastPoll = false } = {}) {
  const cdp = await openCdp(findChrome(), tempDir('sections-chrome'));
  t.after(() => cdp.close());
  const errors = [];
  await cdp.send('Runtime.enable');
  cdp.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text));
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
  if (fastPoll) {
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: 'const every = window.setInterval; window.setInterval = (run) => every(run, 200);' });
  }
  const link = await b.admin('POST', '/admin/login-links', {});
  await cdp.send('Page.navigate', { url: link.data.url });
  const until = async (expr) => {
    for (let i = 0; i < 80; i += 1) {
      if (await cdp.evalJs(`Boolean(${expr})`)) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.fail(`Timed out: ${expr}`);
  };
  await until(`document.querySelector('.focus-col .sec')`);
  return { ...cdp, until, errors };
}

describe('Board sections, silent agents and phone cards', () => {
  test('a card says its agent went quiet while it works, or while a reply waits for it', async (t) => {
    const { b, token, write, seen, owner } = await board(t);
    await write('busy', 'doing');
    await write('ask', 'you', { ask: 'Ship it?', options: ['Yes', 'No'] });
    await write('idle', 'waiting');
    await write('later', 'todo');
    const stale = async () => Object.fromEntries((await owner('GET', '/owner/state')).data.cards.map((c) => [c.key, c.agent_stale]));
    const question = (await owner('GET', '/owner/state')).data.questions[0];
    assert.equal((await owner('POST', '/owner/reply', { question_id: question.id_str, option: 'Yes' })).status, 200);
    assert.deepEqual(await stale(), { busy: false, ask: false, idle: false, later: false });

    for (const hours of [3, null]) {
      await seen(hours);
      assert.deepEqual(await stale(), { busy: true, ask: true, idle: false, later: false }, 'only where the silence matters');
    }
    // once the agent has read the reply, the card waits for something else
    const { data } = await b.act(token, 'fetch_replies');
    assert.equal(data.replies.length, 1);
    await seen(3);
    assert.deepEqual(await stale(), { busy: true, ask: false, idle: false, later: false });
  });

  test('an unread reply counts only against the agent it was sent to', async (t) => {
    const { b, token, write, owner } = await board(t);
    const next = await b.addAgent('next', { label: 'Next Bot' });
    await write('ask', 'you', { ask: 'Ship it?' });
    const question = (await owner('GET', '/owner/state')).data.questions[0];
    await owner('POST', '/owner/reply', { question_id: question.id_str, text: 'Yes' });
    const base = (await b.act(token, 'read_card', { project: 'web', key: 'ask' })).data.card.write_base;
    const taken = await b.act(next, 'write_card', { project: 'web', key: 'ask', base, title: 'Card ask', state: 'waiting' });
    assert.equal(taken.status, 200, JSON.stringify(taken.data));
    await b.pool.query('update agents set last_seen_at = $1', [ago(3)]);
    const { holder, agent_stale: stale } = (await owner('GET', '/owner/state')).data.cards[0];
    assert.deepEqual({ holder, stale }, { holder: 'next', stale: false });
  });

  test('the demo delivers a reply for the list and for its card alike', async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
    const demo = createDemoStore({ latencyMs: 0 });
    const q = (await demo.handle('/owner/state')).data.questions.find((x) => x.source === 'card_you');
    await demo.handle('/owner/reply', { question_id: q.id_str, text: 'Yes', undo_window_ms: 5000 });
    t.mock.timers.tick(3 * HOUR);
    const { cards, answered } = (await demo.handle('/owner/state')).data;
    const card = cards.find((c) => c.project === q.project && c.key === q.key);
    assert.deepEqual([answered[0].receipt, card.state, card.agent_stale], ['delivered', 'waiting', false]);
  });

  const chrome = findChrome();
  const skip = !chrome ? 'Chrome not found' : false;

  test('sections fold, finished cards are split by when, and the browser remembers', { skip }, async (t) => {
    const { b, write, at } = await board(t);
    for (const [key, state] of [['a', 'doing'], ['b', 'doing'], ['c', 'queued'], ['d', 'waiting'], ['e', 'todo'], ['f', 'done'], ['g', 'done'], ['h', 'done']]) {
      await write(key, state);
    }
    await write('ask', 'you', { ask: 'Ship it?' });
    await write('look', 'done', { look: true });
    await at('look', 40);
    await at('g', 3);
    await at('h', 30);
    const { evalJs, send, until, errors } = await page(t, b);

    const sections = () => evalJs(`[...document.querySelectorAll('.focus-col .sec')].map((s) => [s.dataset.section,
      s.querySelector('h2').textContent.trim(), s.querySelector('h2 [aria-expanded]')?.getAttribute('aria-expanded') ?? null,
      [...s.querySelectorAll('.card')].map((c) => c.dataset.card.split('/')[1]).sort().join('')])`);
    const start = [
      ['you', 'Needs you', null, 'ask'],
      ['look', 'Done \u00b7 review', null, 'look'],
      ['doing', 'Doing', 'true', 'ab'],
      ['queued', 'Queued', 'true', 'c'],
      ['waiting', 'Waiting', 'true', 'd'],
      ['todo', 'Not started', 'true', 'e'],
      ['done-hour', 'Done in the last hour', 'true', 'f'],
      ['done-today', 'Done earlier today', 'false', ''],
      ['done-before', 'Done before today', 'false', ''],
    ];
    assert.deepEqual(await sections(), start);

    // Folding slides what is below from where it was, and nothing slides under reduced motion.
    const press = (key) => evalJs(`(async () => {
      const next = document.querySelector('[data-section="${key}"]').nextElementSibling;
      const before = next.getBoundingClientRect().top;
      document.querySelector('[data-section="${key}"] h2 button').click();
      await new Promise((r) => requestAnimationFrame(r));
      const moves = document.getAnimations().filter((a) => a.effect.target.matches('.sec'));
      for (const a of moves) { a.pause(); a.currentTime = 0; }
      const first = next.getBoundingClientRect().top;
      for (const a of moves) a.finish();
      return { moves: moves.length, jump: Math.abs(first - before), moved: Math.abs(next.getBoundingClientRect().top - before) };
    })()`);
    const slid = await press('doing');
    assert.ok(slid.moves > 0 && slid.jump < 2 && slid.moved > 40, JSON.stringify(slid));
    await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
    assert.equal((await press('done-today')).moves, 0);
    const after = start.map(([key, title, open, cards]) => (key === 'doing' ? [key, title, 'false', '']
      : key === 'done-today' ? [key, title, 'true', ''] : [key, title, open, cards]));
    assert.deepEqual(await sections(), after);
    await send('Page.reload');
    await until(`document.querySelector('[data-section="done-today"] .done-row')`); // its cards are behind their project's row
    assert.deepEqual(await sections(), after, 'kept after a reload');

    // Opening a card from search opens the section it is in.
    for (const [key, section] of [['b', 'doing'], ['h', 'done-before']]) {
      await evalJs(`(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, ctrlKey: true, bubbles: true }));
        const box = document.querySelector('#cmdk-dialog input');
        box.value = 'Card ${key}';
        box.dispatchEvent(new Event('input', { bubbles: true }));
        document.querySelector('#cmdk-dialog .ds-cmd__item').click();
      })()`);
      await until(`document.querySelector('[data-section="${section}"] .card.open[data-card="web/${key}"]')`);
    }
    // A stored value that makes no sense is ignored.
    await evalJs(`localStorage.setItem('wb-folds', '{"doing":"no","you":false,"x":1}')`);
    await send('Page.reload');
    await until(`document.querySelector('[data-section="doing"] .card')`);
    // Search left the page on the card's project, which has the line to add a to-do.
    assert.deepEqual(await sections(), [...start.slice(0, 2), ['todos', 'To-do', null, ''], ...start.slice(2)]);
    await evalJs(`localStorage.setItem('wb-folds', 'not json')`);
    await send('Page.reload');
    await until(`document.querySelector('[data-section="doing"] .card')`);
    assert.deepEqual(errors, []);
  });

  test('a card that moved while the search was open is still shown, with the focus on it', { skip }, async (t) => {
    const { b, token, write } = await board(t);
    await write('a', 'doing');
    await write('b', 'doing');
    await write('c', 'queued');
    const { evalJs, until, errors } = await page(t, b, { fastPoll: true });
    await evalJs(`(() => {
      document.querySelector('[data-section="queued"] h2 button').click();
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, ctrlKey: true, bubbles: true }));
      const box = document.querySelector('#cmdk-dialog input');
      box.value = 'Card b';
      box.dispatchEvent(new Event('input', { bubbles: true }));
    })()`);
    const base = (await b.act(token, 'read_card', { project: 'web', key: 'b' })).data.card.write_base;
    await write('b', 'queued', { base });
    await until(`!document.querySelector('[data-card="web/b"]')`);
    await evalJs(`document.querySelector('#cmdk-dialog .ds-cmd__item').click()`);
    await until(`document.activeElement === document.querySelector('[data-section="queued"] .card.open[data-card="web/b"] .card-top')`);
    assert.deepEqual(errors, []);
  });

  test('an answer on its way keeps its form locked when a section folds', { skip }, async (t) => {
    const { b, write } = await board(t);
    await write('ask', 'you', { ask: 'Ship it?', options: ['Yes', 'No'] });
    await write('busy', 'doing');
    const { evalJs, until, errors } = await page(t, b);
    await evalJs(`(() => {
      const send = window.fetch;
      window.fetch = (url, init) => (String(url).endsWith('/owner/reply')
        ? new Promise((go) => { window.release = () => go(send(url, init)); }) : send(url, init));
      document.querySelector('[data-card="web/ask"] .opt-btn').click();
      document.querySelector('[data-section="doing"] h2 button').click();
    })()`);
    const locked = await evalJs(`[...document.querySelectorAll('[data-card="web/ask"] .decision-box :is(button, textarea)')].map((el) => el.disabled)`);
    assert.deepEqual(locked, [true, true, true, true]);
    await evalJs(`window.release()`);
    await until(`document.querySelector('[data-section="waiting"] [data-card="web/ask"]')`);
    assert.deepEqual(errors, []);
  });

  test('a silent agent shows since when, why that may be, and what it means for the card', { skip }, async (t) => {
    const { b, write, seen, owner } = await board(t);
    await write('busy', 'doing', { body: 'Halfway.' });
    await write('ask', 'you', { ask: 'Ship it?', options: ['Yes', 'No'] });
    const question = (await owner('GET', '/owner/state')).data.questions[0];
    await owner('POST', '/owner/reply', { question_id: question.id_str, option: 'Yes' });
    await seen(3);
    const { evalJs, until, errors } = await page(t, b);
    const says = (key) => evalJs(`(() => {
      const card = document.querySelector('[data-card="web/${key}"]');
      if (!card.classList.contains('open')) card.querySelector('.card-top').click();
      return [card.querySelector('[data-agent-stale]').textContent, card.querySelector('.agent-away').textContent];
    })()`);
    const [chip, busy] = await says('busy');
    assert.match(chip, /^No contact since \d\d:\d\d$/);
    assert.match(busy, /^Build Bot .*session may have ended.*asleep.*last thing it reported/);
    assert.match((await says('ask'))[1], /^Build Bot has not picked up your reply.*session may have ended.*asleep.*saved/);
    await evalJs(`document.getElementById('lang-side').click()`);
    await until(`document.documentElement.lang.startsWith('zh')`);
    const zh = await says('ask');
    assert.match(zh[0], /\u8d77\u6ca1\u6709\u8054\u7cfb$/);
    assert.match(zh[1], /^Build Bot /);
    await seen(null);
    await evalJs(`document.getElementById('lang-side').click()`);
    await evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))`);
    await until(`document.querySelector('[data-card="web/busy"] [data-agent-stale]').textContent === 'No contact yet'`);
    // A relay speaks for an agent with a push channel, so the silence is the relay's.
    const { status } = await b.admin('PUT', '/admin/agents/bot/route', { channel: 'push-webhook', route: { target: 'hook' } });
    assert.equal(status, 200);
    await evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))`);
    await until(`/relay.*may have stopped/.test(document.querySelector('[data-card="web/busy"] .agent-away').textContent)`);
    assert.deepEqual(errors, []);
  });

  test('on a phone the buttons of a card stand below its title', { skip }, async (t) => {
    const { b, write } = await board(t);
    const title = 'Compare the three export formats and say which one keeps the notes';
    await write('look', 'done', { look: true, title, preview_url: 'https://preview.example.com/report' });
    await write('plain', 'doing', { title });
    const { evalJs, errors } = await page(t, b, { width: 390, height: 844, mobile: true });
    const boxes = await evalJs(`(() => {
      const box = (el) => { const { left, right, top, bottom, height } = el.getBoundingClientRect(); return { left, right, top, bottom, height }; };
      const of = (key) => { const card = document.querySelector('[data-card="web/' + key + '"]'); return { card: box(card), title: box(card.querySelector('.card-title')),
        sub: box(card.querySelector('.card-sub-row')), chev: box(card.querySelector('.card-chev')),
        buttons: [...card.querySelectorAll('.card-top-acts > :not(svg)')].map(box) }; };
      return { look: of('look'), plain: of('plain'), wide: document.documentElement.scrollWidth };
    })()`);
    const { look, plain, wide } = boxes;
    assert.equal(look.buttons.length, 2);
    assert.ok(look.title.right - look.title.left > 260, `the title has the card's width (${look.title.right - look.title.left})`);
    for (const button of look.buttons) {
      assert.ok(button.top >= look.sub.bottom && button.bottom <= look.card.bottom, 'below the title');
      assert.ok(button.height >= 44, `tall enough to press (${button.height})`);
    }
    assert.ok(Math.abs(look.buttons[0].left - look.title.left) < 2, 'in line with the title');
    assert.ok(Math.abs((look.chev.top - look.card.top) - (plain.chev.top - plain.card.top)) < 3 && look.chev.left > look.title.right - 2, 'the arrow keeps its corner');
    assert.equal(wide, 390);
    assert.deepEqual(errors, []);
  });

  test('the demo folds sections without storing anything, and a reset opens them again', { skip }, async (t) => {
    const b = await startBoard();
    t.after(() => b.close());
    const cdp = await openCdp(chrome, tempDir('sections-demo'));
    t.after(() => cdp.close());
    await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url: `${b.base}/demo` });
    const open = `document.querySelector('[data-section="doing"] h2 button')?.getAttribute('aria-expanded')`;
    const until = async (expr) => {
      for (let i = 0; i < 80 && !(await cdp.evalJs(`Boolean(${expr})`)); i += 1) await new Promise((r) => setTimeout(r, 50));
      assert.ok(await cdp.evalJs(`Boolean(${expr})`), expr);
    };
    await until(`${open} === 'true'`);
    await cdp.evalJs(`document.querySelector('[data-section="doing"] h2 button').click()`);
    await until(`${open} === 'false'`);
    assert.equal(await cdp.evalJs(`localStorage.getItem('wb-folds')`), null);
    await cdp.evalJs(`document.getElementById('logout-side').click()`);
    await until(`${open} === 'true'`);
  });
});
