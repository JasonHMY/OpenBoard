import assert from 'node:assert/strict';
import { test } from 'node:test';
import { tx } from '../src/db.js';
import { findChrome, openCdp, ownPoll } from './chrome.js';
import { startBoard, tempDir } from './helpers.js';

const HISTORY = [
  'Goal: keep the login flow stable for every browser we support.', '',
  '12-20 09:00 Reproduced the redirect loop on the staging build and saved the request trace.', '',
  '12-21 14:30 Found the cause: the session cookie was cleared before the redirect had written it.', '',
  '12-22 18:05 Fixed it and verified on staging; the release waits for tomorrow morning.',
].join('\n');
const day = 86_400_000;

async function writer(board) {
  await board.project('alpha');
  const token = await board.addAgent('bot-a');
  const write = async (key, extra) => {
    const r = await board.act(token, 'write_card', { project: 'alpha', key, base: null, title: `Card ${key}`, state: 'doing', ...extra });
    assert.equal(r.status, 200, JSON.stringify(r.data));
  };
  return { token, write };
}

// Backdates the named cards and adds 1000 newer ones, so the page's snapshot no longer carries them.
async function bury(board, ...keys) {
  await tx(board.pool, async (c) => {
    const { rows } = await c.query("select id from projects where name = 'alpha'");
    for (const key of keys) {
      await c.query('update cards set updated_at = $1 where key = $2', [new Date(Date.now() - 400 * day).toISOString(), key]);
    }
    for (let i = 0; i < 1000; i += 1) {
      await c.query(
        "insert into cards (project_id, key, title, state, version, updated_by, updated_at) values ($1, $2, $3, 'done', 1, 'owner', $4)",
        [rows[0].id, `filler-${i}`, `Filler ${i}`, new Date(Date.now() - 3 * day - i * 1000).toISOString()],
      );
    }
  });
}

async function buryOneCard(board, write) {
  await write('archive-target', { title: 'Quarterly archive target', state: 'done' });
  await bury(board, 'archive-target');
}

test('the search for older cards is for the owner and returns only cards the snapshot left out', async (t) => {
  const board = await startBoard();
  t.after(() => board.close());
  const { write } = await writer(board);
  const owner = await board.owner();
  const search = (query) => owner('GET', `/owner/search?query=${encodeURIComponent(query)}`);
  const state = async () => (await owner('GET', '/owner/state')).data;
  assert.equal((await state()).has_older_cards, false);
  await buryOneCard(board, write);
  const snapshot = await state();
  assert.equal(snapshot.has_older_cards, true);
  assert.equal(snapshot.cards.some((c) => c.key === 'archive-target'), false);

  const found = await search('  ARCHIVE Target ');
  assert.equal(found.status, 200, JSON.stringify(found.data));
  assert.deepEqual(found.data.cards.map((c) => [c.project, c.key, c.title, c.state, c.agent_stale, c.reply_issue, c.pending_undo]),
    [['alpha', 'archive-target', 'Quarterly archive target', 'done', false, null, null]]);
  assert.deepEqual(Object.keys(found.data.cards[0]).sort(), Object.keys(snapshot.cards[0]).sort());
  assert.deepEqual((await search('filler')).data.cards, [], 'cards the page already has are not repeated');
  // The snapshot adds the named older cards once each and ignores names that are not cards.
  const named = await owner('GET', '/owner/state?keep=alpha/archive-target&keep=alpha/filler-1&keep=alpha/none&keep=nonsense&keep=alpha/a%00');
  assert.equal(named.status, 200, JSON.stringify(named.data));
  assert.equal(named.data.cards.length, snapshot.cards.length + 1);
  assert.equal(named.data.cards.filter((c) => c.key === 'archive-target').length, 1);
  assert.deepEqual((await search('%')).data.cards, [], 'query characters are plain text');
  assert.equal((await search('  ')).status, 400);
  assert.equal((await search('x'.repeat(201))).status, 400);
  assert.equal((await fetch(`${board.base}/owner/search?query=archive`)).status, 401);
  await board.pool.query("update projects set hidden = true where name = 'alpha'");
  assert.deepEqual((await search('archive')).data.cards, [], 'the page does not list hidden projects');
});

test('an older card found by search still shows what became of the owner reply and its agent', async (t) => {
  const board = await startBoard();
  t.after(() => board.close());
  const { token, write } = await writer(board);
  const owner = await board.owner();
  const state = async () => (await owner('GET', '/owner/state')).data;
  const answer = async (key, extra) => {
    await write(key, { state: 'you', ask: 'Ship it?', options: ['Ship it', 'Wait'] });
    const question = (await state()).questions.find((q) => q.key === key);
    const r = await owner('POST', '/owner/reply', { question_id: question.id_str, option: 'Ship it', ...extra });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data.reply_id_str;
  };
  const lost = await answer('lost-reply');
  const acked = await board.act(token, 'ack_replies', { receipts: [{ reply_id: lost, status: 'failed', refusal: 'hook offline' }] });
  assert.equal(acked.status, 200, JSON.stringify(acked.data));
  await answer('held-reply', { undo_window_ms: 15000 });
  await write('quiet-work', {});
  await board.pool.query('update agents set last_seen_at = $1 where id = $2', [new Date(Date.now() - 3 * 3_600_000).toISOString(), 'bot-a']);

  const keys = ['held-reply', 'lost-reply', 'quiet-work'];
  const status = (cards) => cards.filter((c) => keys.includes(c.key)).sort((a, b) => a.key.localeCompare(b.key))
    .map((c) => [c.key, c.agent_stale, c.reply_issue, c.pending_undo]);
  const recent = status((await state()).cards);
  assert.deepEqual(recent.map(([key, stale, issue, undo]) => [key, stale, issue?.status ?? null, Boolean(undo)]),
    [['held-reply', true, null, true], ['lost-reply', false, 'failed', false], ['quiet-work', true, null, false]]);
  await bury(board, ...keys);
  assert.deepEqual(status((await state()).cards), []);
  const found = await owner('GET', '/owner/search?query=card');
  assert.deepEqual(status(found.data.cards), recent);
});

test('long cards open on their newest entry, replies are confirmed plainly, and older cards can be found', { timeout: 120000 }, async (t) => {
  const chrome = findChrome();
  if (!chrome) return t.skip('Chrome unavailable');
  const board = await startBoard();
  t.after(() => board.close());
  const { token, write } = await writer(board);
  // A done card older than the newest 1000 the page loads.
  await buryOneCard(board, write);
  await write('story', { body: HISTORY });
  await write('brief', { body: '12-20 09:00 Started.\n\n12-21 10:00 Done.' });
  await write('table', { body: HISTORY.replace('Goal:', '| Browser | Result |\n| --- | --- |\n| Firefox | ok |\n\nGoal:') });
  await write('choice', { state: 'you', ask: 'Ship it today?', options: ['Ship it', 'Wait'], body: HISTORY });
  await write('free', { state: 'you', ask: 'Which name?', body: 'Waiting for a name.' });

  const { send, evalJs, on, close } = await openCdp(chrome, tempDir('card-history'));
  t.after(close);
  const errors = [];
  await send('Runtime.enable');
  await send('Page.enable');
  on('Runtime.exceptionThrown', (e) => errors.push(e.exceptionDetails.text));
  const resize = (width, height, mobile) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile });
  await resize(1280, 900, false);
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.el = (s) => document.querySelector(s);
    const interval = window.setInterval;
    window.setInterval = (fn, ms, ...args) => {
      if (ms === 10000) { window.poll = ${ownPoll}(fn); return 0; }
      return interval(fn, ms, ...args);
    };` });
  const ready = async (condition) => {
    for (let i = 0; i < 300; i += 1) {
      if (await evalJs(`Boolean(${condition})`)) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.fail(`Timed out waiting for ${condition}: ${errors}`);
  };
  const loaded = new Promise((resolve) => on('Page.loadEventFired', resolve));
  await send('Page.navigate', { url: (await board.admin('POST', '/admin/login-links', {})).data.url });
  await loaded;
  await ready("window.poll && el('[data-card=\"alpha/story\"]')");
  const open = (key) => evalJs(`el('[data-card="alpha/${key}"]:not(.open) > .card-top')?.click()`);
  const card = (key, inner) => `el('[data-card="alpha/${key}"] ${inner}')`;

  // Long history: the newest entry shows, the rest is in Details, which stays as the owner left it.
  await open('story');
  await ready(card('story', 'details.card-more'));
  const shown = await evalJs(`(() => {
    const body = ${card('story', '.card-body-wrap')};
    const fold = body.querySelector('details.card-more');
    const latest = body.innerText;
    return { latest, open: fold.open, label: fold.querySelector('summary').textContent, older: fold.textContent };
  })()`);
  assert.match(shown.latest, /Fixed it and verified/);
  assert.doesNotMatch(shown.latest, /Reproduced/);
  assert.equal(shown.open, false);
  assert.equal(shown.label, 'Details');
  assert.match(shown.older, /Earlier progress[\s\S]*Goal:[\s\S]*Reproduced[\s\S]*Found the cause/);
  await evalJs(`${card('story', 'details.card-more > summary')}.click()`);
  await ready(`${card('story', 'details.card-more')}.open`);
  assert.match(await evalJs(`${card('story', 'details.card-more')}.innerText`), /Goal:[\s\S]*Reproduced[\s\S]*Found the cause/);
  await board.act(token, 'write_card', {
    project: 'alpha', key: 'brief', base: (await board.act(token, 'read_card', { project: 'alpha', key: 'brief' })).data.card.write_base, title: 'Card brief 2',
  });
  await evalJs('document.activeElement?.blur(); poll()');
  await ready("el('[data-card=\"alpha/brief\"]').textContent.includes('Card brief 2')");
  assert.equal(await evalJs(`${card('story', 'details.card-more')}.open`), true);
  // A short card has nothing to unfold. One with a table shows it at once, and one that waits on the owner its question,
  // its buttons and the newest entry; one press shows all the rest.
  const all = [/Goal: keep the login flow stable/, /Reproduced the redirect loop/, /Found the cause/, /Fixed it and verified on staging/];
  for (const [key, first, whole] of [['brief', [/Started/, /Done/], []], ['table', [/Firefox\s+ok/], all], ['choice', [/Ship it today\?/, /Ship it\n/, /Wait/, all[3]], all]]) {
    await open(key);
    await ready(card(key, '.card-body-wrap > *'));
    const words = () => evalJs(`${card(key, '.card-body-wrap')}.innerText`);
    for (const said of first) assert.match(await words(), said, key);
    assert.equal(await evalJs(`Boolean(${card(key, 'details.card-more')})`), whole.length > 0, key);
    if (whole.length) await evalJs(`${card(key, 'details.card-more > summary')}.click()`);
    for (const said of [...first, ...whole]) assert.match(await words(), said, `${key}, unfolded`);
  }

  // A picked option says only that it was picked; nothing about queues.
  await evalJs("el('#lang-top').click()");
  await ready("document.documentElement.lang.startsWith('zh')");
  await open('choice');
  await evalJs(`${card('choice', '.opt-btn')}.click()`);
  await ready("[...document.querySelectorAll('.ds-toast-stack__msg')].some((m) => m.textContent === '\\u5df2\\u9009\\u300cShip it\\u300d')");
  await evalJs("el('#lang-top').click()");
  await ready("document.documentElement.lang.startsWith('en')");
  await open('free');
  await evalJs(`(() => {
    const field = ${card('free', 'textarea[data-qkey]')};
    field.value = 'Call it beacon';
    field.dispatchEvent(new Event('input'));
    field.form.requestSubmit();
  })()`);
  await ready("[...document.querySelectorAll('.ds-toast-stack__msg')].some((m) => m.textContent === 'Reply saved')");

  // Quick jump finds a finished card the page did not load, and keeps it on the board.
  const search = (words) => evalJs(`(() => {
    const field = el('#cmdk-input');
    field.value = '${words}';
    field.dispatchEvent(new Event('input'));
  })()`);
  const title = "[...document.querySelectorAll('.cmdk-item-title')].find((x) => x.textContent === 'Quarterly archive target')";
  assert.equal(await evalJs("Boolean(el('[data-card=\"alpha/archive-target\"]'))"), false);
  await evalJs("el('#cmdk-top').click()");
  await search('archive target');
  await ready(title);
  await evalJs(`${title}.closest('button').click()`);
  await ready("el('[data-card=\"alpha/archive-target\"].open') && !el('#cmdk-dialog').open");
  await evalJs('document.activeElement?.blur(); poll()');
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(await evalJs("Boolean(el('[data-card=\"alpha/archive-target\"].open'))"), true);

  // Every refresh brings the found card's current version, never the copy taken when it was found.
  const titled = "el('[data-card=\"alpha/archive-target\"]')?.textContent.includes('Archive target, renamed')";
  await board.pool.query("update cards set title = 'Archive target, renamed' where key = 'archive-target'");
  await evalJs('document.activeElement?.blur(); poll()');
  assert.equal(await evalJs(titled), true, 'a change to a card older than the snapshot reaches the page');
  await board.pool.query("delete from cards where key = 'archive-target'");
  await evalJs('document.activeElement?.blur(); poll()');
  await ready("!el('[data-card=\"alpha/archive-target\"]')");

  // Phones: the first row of the menu finds cards, and the search closes once one is picked.
  assert.equal(await evalJs("Boolean(el('#find-top').offsetWidth)"), false, 'desktop has its own quick jump button');
  await resize(390, 844, true);
  await ready("matchMedia('(max-width: 959px)').matches && !el('#find-top').hidden");
  await evalJs("el('#top-more').click()");
  const row = await evalJs(`(() => {
    const first = [...document.querySelectorAll('#top-more-menu button')].find((b) => !b.hidden);
    return [first.id, first.textContent, first.offsetHeight >= 44];
  })()`);
  assert.deepEqual(row, ['find-top', 'Find a card', true]);
  await evalJs("el('#find-top').click()");
  await ready("el('#cmdk-dialog').open && document.activeElement === el('#cmdk-input')");
  assert.deepEqual(await evalJs(`[el('#cmdk-close').offsetHeight >= 44, el('#top-more-menu').hidden,
    el('#cmdk-dialog').getBoundingClientRect().right <= innerWidth, document.documentElement.scrollWidth <= innerWidth]`),
  [true, true, true, true]);
  await search('Card story');
  await ready("el('.cmdk-item-title')?.textContent === 'Card story'");
  await evalJs("el('.cmdk-item').click()");
  await ready("!el('#cmdk-dialog').open && el('[data-card=\"alpha/story\"].open')");
  assert.equal(await evalJs('document.documentElement.scrollWidth <= innerWidth'), true);
  assert.deepEqual(errors, []);
});
