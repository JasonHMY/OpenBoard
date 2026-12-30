// One layout for every open card: only an unanswered decision stands on a warm ground, the suggested option comes first,
// and whatever is folded away stays within reach, on a phone too. The assertions are about what the owner sees and can
// press, not about where the page puts it.
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { tsParam } from '../src/db.js';
import { findChrome, openBoardPage, waitForCardHeights } from './chrome.js';
import { startBoard } from './helpers.js';

const skip = findChrome() ? false : 'Chrome not found';
const PHONE = { width: 390, height: 844, mobile: true };
const pause = (ms) => new Promise((r) => setTimeout(r, ms));

const probes = `
  window.card = (key) => el('[data-card="web/' + key + '"]');
  window.still = () => !document.getAnimations().some((a) => a.playState === 'running' && a.effect.getComputedTiming().iterations !== Infinity);
  window.shown = (node) => Boolean(node) && !node.closest('[inert]') && node.getBoundingClientRect().height > 0
    && node.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  // Whether words of a card are on screen as it stands.
  window.says = (key, words) => {
    const walk = document.createTreeWalker(card(key), NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) if (n.textContent.includes(words) && shown(n.parentElement)) return true;
    return false;
  };
  // The next fold or menu of a card that has not been pressed yet. Dialogs are not folds.
  window.tried = new WeakSet();
  window.openNext = (key) => {
    const next = [...card(key).querySelectorAll('details:not([open]) > summary, [aria-expanded="false"]:not([aria-haspopup="dialog"])')]
      .find((x) => !tried.has(x) && shown(x));
    if (!next) return false;
    tried.add(next);
    next.click();
    return true;
  };
  // The colour behind a card's words: its own ground over whatever it stands on.
  window.ground = (key) => {
    const layers = [];
    for (let n = key === 'question' ? el('[data-question]') : card(key); n; n = n.parentElement) layers.unshift(getComputedStyle(n).backgroundColor);
    const paint = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d');
    for (const colour of ['#fff', ...layers]) { paint.fillStyle = colour; paint.fillRect(0, 0, 1, 1); }
    return [...paint.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };`;

async function setup(t) {
  const b = await startBoard({ BOARD_TZ: 'UTC' });
  t.after(() => b.close());
  await b.project('web');
  const token = await b.addAgent('bot', { label: 'Build Bot' });
  const act = async (action, input) => {
    const { status, data } = await b.act(token, action, input);
    assert.equal(status, 200, JSON.stringify(data));
    return data;
  };
  const write = (key, fields) => act('write_card', { project: 'web', key, base: null, title: `Card ${key}`, ...fields });
  const owner = await b.owner();
  const state = async () => (await owner('GET', '/owner/state')).data;
  const stored = async (key) => (await state()).cards.find((c) => c.key === key);
  const answer = async (key, reply) => {
    const q = (await state()).questions.find((x) => x.key === key);
    assert.equal((await owner('POST', '/owner/reply', { question_id: q.id_str, ...reply })).status, 200);
  };
  const view = async (size) => {
    const page = await openBoardPage(t, b, { ...size, before: probes + (size?.before ?? '') });
    const settled = () => page.until('still()');
    const open = async (key) => {
      await page.until(`card('${key}')`);
      if (!(await page.evalJs(`card('${key}').classList.contains('open')`))) await page.evalJs(`card('${key}').querySelector('.card-top').click()`);
      // It can be used a frame or two after its last move ends. When frames come late, that shows.
      await page.until(`card('${key}').classList.contains('open') && still() && !card('${key}').querySelector('.card-body-outer').inert`);
    };
    // Opens folds and menus one at a time until the expression holds.
    const reach = async (key, expr) => {
      await page.evalJs('tried = new WeakSet()');
      for (;;) {
        if (await page.evalJs(`Boolean(${expr})`)) return true;
        if (!(await page.evalJs(`openNext('${key}')`))) return false;
        await settled();
      }
    };
    await settled();
    return { ...page, settled, open, reach };
  };
  return { b, act, write, answer, stored, state, view };
}

// The menu of a card. reachAll brings each item to view inside the menu alone, and tells what a finger there would hit and
// how tall it is.
const itemsOf = (key) => `window.menu = () => card('${key}').querySelector('.card-menu');
  window.panel = () => menu().querySelector('.ds-menu__panel');
  window.reachAll = () => [...menu().querySelectorAll('.ds-menu__item')].map((x) => {
    panel().scrollTop = x.offsetTop - panel().clientHeight / 2 + x.offsetHeight / 2;
    const r = x.getBoundingClientRect(), seen = (y) => x.contains(document.elementFromPoint(r.x + r.width / 2, y));
    return [x.textContent, r.height >= 44, seen(r.top + 2), seen(r.top + r.height / 2), seen(r.bottom - 2)];
  })`;

// The size of a phone's window and which way the device says it is held, together or one at a time.
const hold = (page, [width, height], way) => page.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true,
  screenOrientation: way === 'landscape' ? { type: 'landscapePrimary', angle: 90 } : { type: 'portraitPrimary', angle: 0 } });
const HIGH = [390, 844];
const WIDE = [844, 390];

const decision = (more = {}) => ({ state: 'you', ask: 'Which way?', suggest: 'Hold', options: ['Switch', 'Wait', 'Hold'], ...more });

describe('One layout for every card', () => {
  for (const scheme of ['light', 'dark']) {
    test(`only a decision still unanswered stands on a warm ground (${scheme})`, { skip }, async (t) => {
      const s = await setup(t);
      await s.write('pick', decision());
      await s.write('answered', decision());
      await s.answer('answered', { option: 'Wait' });
      await s.write('busy', { state: 'doing' });
      await s.write('stuck', { state: 'stopped' });
      await s.write('review', { state: 'done', look: true });
      await s.act('ask_owner', { project: 'web', question: 'Keep the old logs?', options: ['Keep', 'Delete'] });
      const page = await s.view();
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
      await page.until(`card('pick') && card('answered') && card('review') && el('[data-question]') && still()`);
      const grounds = () => page.evalJs(`Object.fromEntries(['pick', 'question', 'answered', 'busy', 'stuck', 'review'].map((k) => [k, ground(k)]))`);
      const at = await grounds();
      const warm = ([red, green, blue]) => red > green && green > blue;
      for (const key of ['pick', 'question']) assert.ok(warm(at[key]), `${key} is warm: ${at[key]}`);
      for (const key of ['answered', 'stuck', 'review']) assert.deepEqual(at[key], at.busy, `${key} has the plain ground`);
      assert.notDeepEqual(at.pick, at.busy);

      // Answered on the page, the card gives up its warm ground at once.
      await page.open('pick');
      await page.evalJs(`card('pick').querySelector('.opt-btn').click()`);
      await page.until(`card('pick') && !card('pick').closest('[data-section="you"]') && still()`);
      assert.deepEqual((await grounds()).pick, at.busy);
      await page.clean();
    });
  }

  test('the suggested option comes first on screen and every button still sends its own words', { skip }, async (t) => {
    const s = await setup(t);
    await s.write('pick', decision());
    const page = await s.view();
    await page.open('pick');
    const inOrder = await page.evalJs(`(() => {
      const buttons = [...card('pick').querySelectorAll('.opt-btn')];
      const name = (x) => ['Switch', 'Wait', 'Hold'].find((o) => x.textContent.startsWith(o));
      const at = (x) => x.getBoundingClientRect();
      return { dom: buttons.map(name), seen: [...buttons].sort((a, b) => at(a).top - at(b).top || at(a).left - at(b).left).map(name),
        marked: buttons.filter((x) => x.classList.contains('opt-suggested')).map(name) };
    })()`);
    assert.deepEqual(inOrder, { dom: ['Hold', 'Switch', 'Wait'], seen: ['Hold', 'Switch', 'Wait'], marked: ['Hold'] });
    await page.evalJs(`[...card('pick').querySelectorAll('.opt-btn')].find((x) => x.textContent.startsWith('Switch')).click()`);
    await page.until(`!card('pick')?.closest('[data-section="you"]')`);
    assert.equal((await s.stored('pick')).last_answer, 'Switch');
    await page.clean();
  });

  test('a single key never answers, whether the suggestion is word for word or only close', { skip }, async (t) => {
    const s = await setup(t);
    await s.write('exact', decision());
    await s.write('close', decision({ suggest: 'Hold, until somebody is on call' }));
    const page = await s.view();
    for (const key of ['exact', 'close']) {
      await page.open(key);
      for (const focus of ['document.activeElement.blur()', `card('${key}').querySelector('.card-top').focus()`]) {
        await page.evalJs(focus);
        for (const [name, code, vk] of [['y', 'KeyY', 89], ['Y', 'KeyY', 89], ['1', 'Digit1', 49], ['2', 'Digit2', 50], ['3', 'Digit3', 51]]) {
          await page.press(name, code, vk);
        }
      }
    }
    await pause(300);
    assert.deepEqual((await s.state()).cards.map((c) => c.state), ['you', 'you']);
    await page.clean();
  });

  test('a short result and its next step are in sight, and a long card loses none of its words or actions', { skip }, async (t) => {
    const s = await setup(t);
    await s.write('short', { state: 'done', look: true, body: 'Result: both formats import.\nNext step: run the nightly job once.' });
    const note = 'the sample file was read again and every row matched the expected totals.';
    await s.write('long', { state: 'doing', body: [
      'Result: the first pass is in.',
      '', `09:00 First round: ${note}`,
      '', `10:00 Second round: ${note}`,
      '', `11:00 Third round: ${note}`, '- Checked the header row', '- Checked the empty file', 'Next step: compare the totals.',
    ].join('\n'), steps: [{ name: 'Read the file', status: 'done' }, { name: 'Compare totals', status: 'doing' }] });
    const page = await s.view();
    await page.open('short');
    for (const words of ['both formats import', 'run the nightly job once']) assert.ok(await page.evalJs(`says('short', '${words}')`), words);
    assert.ok(await page.evalJs(`shown(card('short').querySelector('.seen-btn'))`), 'Mark seen needs no unfolding');

    await page.open('long');
    for (const words of ['the first pass is in', 'First round', 'Second round', 'Third round', 'Checked the empty file', 'compare the totals', 'Compare totals']) {
      assert.ok(await page.reach('long', `says('long', '${words}')`), `${words} can be reached`);
    }
    for (const action of ['close', 'link', 'snooze']) {
      assert.ok(await page.reach('long', `shown(card('long').querySelector('[data-action="${action}"]'))`), `${action} can be reached`);
    }
    await page.evalJs(`card('long').querySelector('[data-action="snooze"]').click()`);
    for (let i = 0; i < 100 && !(await s.stored('long')).due_at; i += 1) await pause(40);
    assert.ok((await s.stored('long')).due_at, 'and works from where it is');
    await page.clean();
  });

  test('a finished card shows an answer its agent has not fetched without unfolding anything', { skip }, async (t) => {
    const s = await setup(t);
    await s.write('ship', decision());
    await s.answer('ship', { text: 'Wait for the Monday window' });
    const { card } = await s.act('read_card', { project: 'web', key: 'ship' });
    await s.write('ship', { base: card.write_base, state: 'done', look: true, body: 'Result: released.' });
    const page = await s.view();
    await page.open('ship');
    assert.ok(await page.evalJs(`says('ship', 'Wait for the Monday window')`));
    await page.clean();
  });

  test('on a phone every control of an open card is at least 44px and nothing runs sideways', { skip }, async (t) => {
    const s = await setup(t);
    const steps = [{ name: 'Read the file', status: 'done' }, { name: 'Compare totals', status: 'doing' }];
    await s.write('pick', decision({ body: 'Background: the old format is still in use.', steps, preview_url: 'https://example.com/preview' }));
    await s.write('review', { state: 'done', look: true, body: 'Result: released.', preview_url: 'https://example.com/report' });
    await s.write('busy', { state: 'doing', body: 'Result: the first pass is in.', steps });
    const page = await s.view(PHONE);
    // Links within a sentence are text, not controls.
    const small = (key) => page.evalJs(`[...card('${key}').querySelectorAll('button, summary, a[href], [role="button"]')]
      .filter((x) => shown(x) && !x.closest('.rich'))
      .filter((x) => { const r = x.getBoundingClientRect(); return r.width < 43.5 || r.height < 43.5; })
      .map((x) => '${key}: ' + (x.textContent.trim() || x.getAttribute('aria-label')) + ' ' + Math.round(x.getBoundingClientRect().width) + 'x' + Math.round(x.getBoundingClientRect().height))`);
    const found = new Set();
    for (const key of ['pick', 'review', 'busy']) {
      await page.open(key);
      await page.evalJs('tried = new WeakSet()');
      do {
        await page.settled();
        for (const one of await small(key)) found.add(one);
        assert.equal(await page.evalJs('document.documentElement.scrollWidth - document.documentElement.clientWidth'), 0, key);
      } while (await page.evalJs(`openNext('${key}')`));
    }
    assert.deepEqual([...found], []);
    await page.clean();
  });

  // The page's list of answers holds the newest 50 of the whole board only. A card still tells what became of its own.
  test('an answer older than the newest 50 stays in sight until it has arrived, and one still waiting can be handed over or sent again', { skip }, async (t) => {
    const s = await setup(t);
    await s.b.addAgent('helper', { label: 'Helper' });
    const move = async (key, fields) => {
      const { card } = await s.act('read_card', { project: 'web', key });
      await s.write(key, { base: card.write_base, ...fields });
    };
    const waiting = { ship: 'Wait for the Monday window', stuck: 'Use the second key', slow: 'Take the small one', refused: 'Take the long way' };
    for (const [key, text] of Object.entries(waiting)) {
      await s.write(key, decision());
      await s.answer(key, { text });
    }
    const reply = Object.fromEntries((await s.state()).answered.map((q) => [q.key, q.reply_id_str]));
    await s.act('ack_replies', { receipts: [{ reply_id: reply.refused, status: 'failed', refusal: 'hook offline' }] });
    await move('ship', { state: 'done', look: true, body: 'Result: released.' });
    await move('stuck', { state: 'stopped', body: 'Result: the key is refused.' });
    // One that has arrived is a record, and goes to Details.
    await s.write('known', decision());
    await s.answer('known', { text: 'Keep both' });
    const known = (await s.state()).answered.find((q) => q.key === 'known').reply_id_str;
    await s.act('ack_replies', { receipts: [{ reply_id: known, status: 'delivered' }] });
    await move('known', { state: 'done', look: true, body: 'Result: both are kept.' });
    // The same on cards in progress and finished, once for each fate.
    for (const [key, status] of [['doing-in', 'delivered'], ['doing-out', null], ['doing-no', 'failed'], ['done-in', 'delivered'], ['done-out', null], ['done-no', 'failed']]) {
      await s.write(key, decision());
      await s.answer(key, { text: `Go with ${key}` });
      const id = (await s.state()).answered.find((q) => q.key === key).reply_id_str;
      if (status) await s.act('ack_replies', { receipts: [{ reply_id: id, status, ...(status === 'failed' ? { refusal: 'hook offline' } : {}) }] });
      await move(key, { state: key.split('-')[0], look: key.startsWith('done'), body: 'Result: the first pass is in.' });
    }
    // The board has no record of this answer.
    await s.write('lost', { state: 'done', look: true, body: 'Result: restored.' });
    const { pool } = s.b;
    const at = tsParam(pool, 1);
    await pool.query(`update cards set last_answer = 'Take the old one', answered_at = ${at} where key = 'lost'`, [new Date(Date.now() - 900_000).toISOString()]);
    await pool.query(`update messages set created_at = ${at} where kind = 'reply' and body <> 'Keep both'`, [new Date(Date.now() - 600_000).toISOString()]);
    const past = new Date(Date.now() - 600_000).toISOString(); // the question and its card share the time
    for (const table of [`messages set answered_at = ${at} where kind = 'question' and card_key <> 'known'`, `cards set answered_at = ${at} where key not in ('known', 'lost')`]) {
      await pool.query(`update ${table}`, [past]);
    }
    await pool.query(`insert into messages (kind, agent_id, project_id, body, answered_at)
      with recursive n(i) as (select 1 union all select i + 1 from n where i < 49)
      select 'question', 'bot', (select id from projects where name = 'web'), 'newer ' || i, ${at} from n`, [new Date(Date.now() - 1000).toISOString()]);
    const { answered } = await s.state();
    assert.deepEqual([answered.length, answered.filter((q) => q.key).map((q) => q.key)], [50, ['known']]);

    const page = await s.view();
    for (const [key, text] of Object.entries(waiting)) {
      await page.open(key);
      assert.ok(await page.evalJs(`says('${key}', '${text}')`), `${key} shows its answer without unfolding anything`);
    }
    // What a card that no longer waits says beside its answer. Nothing where it has arrived.
    const told = async (keys) => {
      const out = {};
      for (const key of keys) {
        await page.open(key);
        out[key] = await page.evalJs(`(() => { const late = card('${key}').querySelector('.ans-late'); return late && shown(late) ? late.querySelector('.badge').innerText : ''; })()`);
      }
      return out;
    };
    const fates = { ship: 'waiting to be fetched', stuck: 'waiting to be fetched', known: '', 'doing-in': '', 'doing-out': 'waiting to be fetched', 'doing-no': 'refused: hook offline',
      'done-in': '', 'done-out': 'waiting to be fetched', 'done-no': 'refused: hook offline', lost: 'delivery status unknown' };
    assert.deepEqual(await told(Object.keys(fates)), fates);
    for (const key of ['doing-in', 'done-in']) assert.ok(await page.reach(key, `says('${key}', 'Go with ${key}')`), `${key} keeps its answer in Details`);
    await page.evalJs(`el('#lang-side').click()`);
    await page.until(`document.documentElement.lang.startsWith('zh')`);
    assert.deepEqual(await told(['lost']), { lost: '\u9001\u8fbe\u72b6\u6001\u672a\u77e5' });
    await page.evalJs(`el('#lang-side').click()`);
    await page.until(`document.documentElement.lang === 'en'`);
    await page.open('known');
    assert.equal(await page.evalJs(`says('known', 'Keep both')`), false);
    assert.ok(await page.reach('known', `says('known', 'Keep both')`));

    await page.evalJs(`card('slow').querySelector('[data-reply-reassign]').click()`);
    await page.until(`el('#reassign-dialog').open`);
    assert.match(await page.evalJs(`el('#reassign-dialog').innerText`), /Take the small one/);
    await page.evalJs(`el('#reassign-dialog').close()`);
    await page.evalJs(`card('refused').querySelector('[data-reply-retry]').click()`);
    await page.until(`!card('refused').querySelector('[data-reply-retry]')`);
    const { replies } = await s.act('fetch_replies', {});
    assert.equal(replies.filter((r) => r.text === waiting.refused).length, 1, 'sent again, it reaches the agent');
    await page.clean();
  });

  // A card and a question of its own may be answered with the same words. Each answer has its own delivery.
  test('a finished card tells what became of its own answer, not of the same words given to another question', { skip }, async (t) => {
    const s = await setup(t);
    const { pool } = s.b;
    const at = tsParam(pool, 1);
    const finish = async (key) => {
      const { card } = await s.act('read_card', { project: 'web', key });
      await s.write(key, { base: card.write_base, state: 'done', look: true, body: 'Result: finished.' });
    };
    const replies = async (key, source) => (await s.state()).answered.filter((q) => q.key === key && q.source === source).map((q) => q.reply_id_str);
    const arrived = (reply_id) => s.act('ack_replies', { receipts: [{ reply_id, status: 'delivered' }] });
    const askAlso = async (key) => {
      await s.act('ask_owner', { project: 'web', key, question: 'Another question?' });
      await s.answer(key, { text: 'Yes' });
    };
    for (const key of ['other', 'own', 'old', 'twice']) {
      await s.write(key, decision());
      await s.answer(key, { text: 'Yes' });
    }
    // Asked again, the card gets the same words a second time. Only the first ones have arrived.
    await arrived((await replies('twice', 'card_you'))[0]);
    const { card } = await s.act('read_card', { project: 'web', key: 'twice' });
    await s.write('twice', { base: card.write_base, ...decision({ ask: 'And now?' }) });
    await s.answer('twice', { text: 'Yes' });
    for (const key of ['other', 'own', 'old', 'twice']) await finish(key);
    for (const key of ['other', 'own', 'old']) await askAlso(key);
    await arrived((await replies('other', 'ask_owner'))[0]);
    await arrived((await replies('own', 'card_you'))[0]);
    await arrived((await replies('old', 'ask_owner'))[0]);
    // The card's own answer has left the list of the newest 50; the one to the other question has not.
    const past = new Date(Date.now() - 600_000).toISOString();
    await pool.query(`update messages set answered_at = ${at} where kind = 'question' and source = 'card_you' and card_key = 'old'`, [past]);
    await pool.query(`update cards set answered_at = ${at} where key = 'old'`, [past]);
    await pool.query(`insert into messages (kind, agent_id, project_id, body, answered_at)
      with recursive n(i) as (select 1 union all select i + 1 from n where i < 43)
      select 'question', 'bot', (select id from projects where name = 'web'), 'newer ' || i, ${at} from n`, [new Date().toISOString()]);
    assert.deepEqual([await replies('old', 'card_you'), (await replies('old', 'ask_owner')).length], [[], 1]);
    assert.deepEqual([(await replies('other', 'card_you')).length, (await replies('twice', 'card_you')).length], [1, 2]);

    const page = await s.view();
    const seen = async (key) => {
      await page.open(key);
      return page.evalJs(`(() => { const late = card('${key}').querySelector('.ans-late'); return late && shown(late) ? late.innerText.replace(/\\s+/g, ' ') : null; })()`);
    };
    assert.match(await seen('other') ?? '', /Yes waiting to be fetched$/, 'the other question took the delivery');
    assert.equal(await seen('own'), null, 'the card\'s own answer has arrived');
    assert.ok(await page.reach('own', `says('own', 'Yes')`));
    assert.match(await seen('old') ?? '', /Yes waiting to be fetched$/, 'the answer that left the list took the delivery of the one still in it');
    assert.match(await seen('twice') ?? '', /Yes waiting to be fetched$/, 'the earlier answer took the delivery');
    await page.clean();
  });

  // While a card waits, the agent may write another question on it, or ask a second one and be removed before it is answered.
  test('an answer stands only under the question it was given to, whatever the card asks by now', { skip }, async (t) => {
    const s = await setup(t);
    const owner = await s.b.owner();
    const again = async (key, fields) => {
      const { card } = await s.act('read_card', { project: 'web', key });
      await s.write(key, { base: card.write_base, ...fields });
    };
    const first = { ask: 'Deploy to staging?', options: ['Yes', 'No'], suggest: 'No' };
    const long = `Deploy to staging?\n\n${'Staging holds a copy of last night. '.repeat(12)}\n\nThe last word on staging.`;
    for (const key of ['same', 'edited', 'revoked', 'lost', 'long']) {
      await s.write(key, decision({ ...first, ...(key === 'long' ? { ask: long } : {}) }));
      await s.answer(key, { option: 'Yes' });
      const { reply_id_str: id } = (await s.state()).answered.find((q) => q.key === key);
      if (key !== 'same') await s.act('ack_replies', { receipts: [{ reply_id: id, status: 'delivered' }] });
    }
    await again('edited', { state: 'waiting', ask: 'Deploy to production?' });
    await again('lost', { state: 'waiting', ask: 'Deploy to production?' });
    await again('long', { state: 'waiting', ask: `Deploy to production?\n\n${'Production has no copy. '.repeat(16)}` });
    await again('revoked', { state: 'you', ask: 'Deploy to production?' });
    // The board's record no longer fits the answer this card shows.
    await s.b.pool.query("update cards set last_answer = 'Maybe' where key = 'lost'");

    const page = await s.view();
    const look = async (key) => {
      await page.open(key);
      return page.evalJs(`(() => { const box = card('${key}').querySelector('.decision-box.is-answered');
        return [box.querySelector('.ask-text')?.innerText ?? null, box.querySelector('.last-ans').innerText]; })()`);
    };
    const all = (key) => page.evalJs(`card('${key}').querySelector('.card-body-wrap').textContent`);
    assert.deepEqual(await look('same'), ['Deploy to staging?', 'Your last answer: Yes']);
    assert.deepEqual(await look('edited'), ['Deploy to staging?', 'Your last answer: Yes']);
    assert.deepEqual(await look('lost'), [null, 'Your last answer: Maybe']);
    assert.deepEqual(await look('long'), ['Deploy to staging?', 'Your last answer: Yes']);
    assert.ok(await page.reach('long', `says('long', 'The last word on staging')`), 'the rest of the question is in Details');
    for (const key of ['edited', 'lost', 'long']) assert.doesNotMatch(await all(key), /production/i, key);

    assert.equal((await owner('POST', '/owner/agents/revoke', { id: 'bot' })).status, 200);
    await page.evalJs('poll()');
    await page.until(`!card('revoked')?.closest('[data-section="you"]')`);
    assert.deepEqual(await look('revoked'), ['Deploy to staging?', 'Your last answer: Yes']);
    assert.doesNotMatch(await all('revoked'), /production/i);
    await page.clean();
  });

  test('an answer its agent fetched before it was removed is not said to be unread', { skip }, async (t) => {
    const s = await setup(t);
    const owner = await s.b.owner();
    const finish = async (key) => {
      const { card } = await s.act('read_card', { project: 'web', key });
      await s.write(key, { base: card.write_base, state: 'done', look: true, body: 'Result: finished.' });
    };
    for (const key of ['picked', 'left']) {
      await s.write(key, decision());
      await s.answer(key, { option: 'Wait' });
      if (key === 'picked') assert.equal((await s.act('fetch_replies', {})).replies.length, 1);
      await finish(key);
    }
    assert.equal((await owner('POST', '/owner/agents/revoke', { id: 'bot' })).status, 200);
    const page = await s.view();
    const badge = async (key) => {
      await page.open(key);
      return page.evalJs(`card('${key}').querySelector('.ans-late > .badge').innerText`);
    };
    assert.deepEqual([await badge('picked'), await badge('left')],
      ['fetched, not confirmed; the agent was removed, returned to you', 'agent removed before fetching it; returned to you']);
    await page.evalJs(`el('#lang-side').click()`);
    await page.until(`document.documentElement.lang.startsWith('zh')`);
    assert.deepEqual([await badge('picked'), await badge('left')],
      ['\u5df2\u53d6\u8d70\uff0c\u672a\u786e\u8ba4\uff1bAgent \u5df2\u64a4\u9500\uff0c\u9000\u56de\u7ed9\u4f60', 'Agent \u53d6\u8d70\u524d\u5df2\u64a4\u9500\uff0c\u9000\u56de\u7ed9\u4f60']);
    await page.clean();
  });

  test('a copied text has the whole address where the link stood, and its other words as they were', { skip }, async (t) => {
    const s = await setup(t);
    const address = (name) => `https://example.com/reports/2026/december/release/${name}`;
    const short = (name) => `example.com/\u2026/${name} \u2197`;
    await s.write('pick', decision({
      ask: `Read ${address('guide%20%20final')} now?`,
      body: `Shown as ${short('notes.html')} here, it is ${address('notes.html')} and ${address('other.html')} too.\nThe second line.`,
    }));
    const page = await s.view();
    await page.open('pick');
    // from, to: [selector, text to start or end at]. Returns what is copied, and whether the selection is as it was.
    const copied = (from, to, back = false) => page.evalJs(`(() => {
      const at = ([sel, words], end) => {
        const walk = document.createTreeWalker(card('pick').querySelector(sel), NodeFilter.SHOW_TEXT);
        const nodes = [];
        while (walk.nextNode()) nodes.push(walk.currentNode);
        const node = end ? nodes.findLast((n) => n.data.includes(words)) : nodes.find((n) => n.data.includes(words));
        return [node, node.data.indexOf(words) + (end ? words.length : 0)];
      };
      const [start, end] = [at(${JSON.stringify(from)}, false), at(${JSON.stringify(to)}, true)];
      const picked = getSelection(), data = new DataTransfer();
      ${back ? 'picked.setBaseAndExtent(...end, ...start)' : 'picked.setBaseAndExtent(...start, ...end)'};
      const before = [picked.anchorNode, picked.anchorOffset, picked.focusNode, picked.focusOffset, picked.toString(), card('pick').innerHTML];
      const kept = start[0].parentElement.dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
      const after = [picked.anchorNode, picked.anchorOffset, picked.focusNode, picked.focusOffset, picked.toString(), card('pick').innerHTML];
      picked.removeAllRanges();
      return [kept ? null : data.getData('text/plain'), before.every((x, i) => x === after[i])];
    })()`);
    // Two spaces of the name are one on screen.
    assert.deepEqual(await copied(['.ask-text', 'Read'], ['.ask-text', 'now?']), [`Read ${address('guide%20%20final')} now?`, true]);
    // The same words in plain text stay.
    const whole = `Shown as ${short('notes.html')} here, it is ${address('notes.html')} and ${address('other.html')} too.\nThe second line.`;
    for (const back of [false, true]) {
      const [text, same] = await copied(['.rich', 'Shown'], ['.rich', 'second line.'], back);
      assert.equal(text.replace(/\n+/g, '\n'), whole);
      assert.equal(same, true, 'the selection and the page are as before');
    }
    // One link alone, from its first letter to its last; and one that is only half in the selection stays as shown.
    assert.deepEqual(await copied(['.rich a:nth-of-type(2)', 'example'], ['.rich a:nth-of-type(2)', '\u2197']), [address('other.html'), true]);
    assert.deepEqual(await copied(['.rich a', 'notes.html'], ['.rich', ' too.']), [`notes.html \u2197 and ${address('other.html')} too.`, true]);
    assert.deepEqual(await copied(['.rich a', 'example'], ['.rich a', 'example.com']), [null, true]);
    await page.clean();
  });

  for (const [width, height] of [[844, 390], [568, 320]]) {
    test(`on a phone on its side every item of a card's menu can be reached (${width}x${height})`, { skip }, async (t) => {
      const s = await setup(t);
      for (let i = 0; i < 10; i += 1) await s.write(`busy-${i}`, { state: 'doing', body: 'Result: the first pass is in.', due_at: '2030-01-05T09:00:00Z' });
      const page = await s.view({ width, height, mobile: true });
      await page.open('busy-5');
      await page.evalJs(itemsOf('busy-5'));
      const all = ['Snooze 24h', 'Cancel reminder', 'Copy link', 'Close card'];
      const names = await page.evalJs(`[...menu().querySelectorAll('.ds-menu__item')].map((x) => x.textContent)`);
      assert.equal(names.length, all.length);
      const bar = await page.evalJs(`el('#top').getBoundingClientRect().bottom`);
      // Its button right under the bar at the top, halfway, and low on the screen.
      for (const top of [bar + 4, (bar + height) / 2 - 22, height - 60]) {
        await page.evalJs(`scrollBy({ top: menu().getBoundingClientRect().top - ${top}, behavior: 'instant' }); menu().querySelector('summary').click()`);
        await page.until('menu().open');
        await page.settled();
        const scrolled = await page.evalJs('scrollY');
        // One item is cut by the end of the menu, which tells that there is more.
        assert.equal(await page.evalJs(`(() => { const end = panel().getBoundingClientRect().bottom;
          return [...menu().querySelectorAll('.ds-menu__item')].some((x) => { const r = x.getBoundingClientRect(); return r.top + 12 <= end && r.bottom - 12 >= end; }); })()`), true, 'there is more');
        assert.deepEqual(await page.evalJs('reachAll()'), names.map((name) => [name, true, true, true, true]), `button at ${Math.round(top)}`);
        // Read again, the menu stays where the finger left it.
        await page.evalJs(`panel().scrollTop = 1e4; window.at = panel().scrollTop; window.was = menu(); poll()`);
        await page.until('menu() !== was && menu().open');
        await page.settled();
        assert.deepEqual(await page.evalJs('[panel().scrollTop === at, scrollY]'), [true, scrolled]);
        assert.deepEqual(await page.evalJs('reachAll()'), names.map((name) => [name, true, true, true, true]), `read again, button at ${Math.round(top)}`);
        await page.evalJs(`menu().querySelector('summary').click()`);
        await page.until('!menu().open');
      }
      await page.clean();
    });
  }

  for (const [name, size] of [['a mouse', {}], ['a finger', PHONE]]) {
    test(`what an opening card shows can be pressed at once, and what it does not show yet leaves the card below alone (${name})`, { skip }, async (t) => {
      const s = await setup(t);
      for (const key of ['one', 'two', 'three', 'four']) await s.write(key, decision());
      const page = await s.view(size);
      await page.until(`el('[data-section="you"] .card.open')`);
      const [first, pressed, below] = await page.evalJs(`all('[data-section="you"] [data-card]').map((x) => x.dataset.card.slice(4))`);
      await page.evalJs(`card('${first}').querySelector('.card-top').click()`);
      await page.settled();
      await waitForCardHeights(page, pressed);
      // Slow enough to stop it wherever the test wants, however long a frame takes.
      await page.send('Animation.enable');
      await page.send('Animation.setPlaybackRate', { playbackRate: 0.01 });
      await page.evalJs(`window.outer = card('${pressed}').querySelector('.card-body-outer'); card('${pressed}').querySelector('.card-top').click()`);
      await page.until('outer.getAnimations().length');
      const seen = await page.evalJs(`(() => {
        const [grow] = outer.getAnimations();
        grow.pause();
        window.moves = [grow, ...outer.getAnimations({ subtree: true }).filter((a) => a !== grow)];
        const long = grow.effect.getComputedTiming().endTime, out = [];
        for (let step = 1; step < 20; step += 1) {
          for (const a of moves) { a.pause(); a.currentTime = Math.min(long * step / 20, a.effect.getComputedTiming().endTime); }
          const end = outer.getBoundingClientRect().bottom;
          for (const button of outer.querySelectorAll('.opt-btn')) {
            const r = button.getBoundingClientRect(), y = r.y + r.height / 2, hit = document.elementFromPoint(r.x + 20, y);
            out.push([y < end - 1 ? 'shown' : y > end + 1 ? 'not yet' : 'edge', button.contains(hit) ? 'button' : outer.contains(hit) ? 'body' : 'elsewhere']);
          }
        }
        return out.filter(([is]) => is !== 'edge').map((x) => x.join(': '));
      })()`);
      assert.deepEqual([...new Set(seen)].sort(), ['not yet: elsewhere', 'shown: button']);

      // Pressed for real while the card is still opening, it answers this card and leaves the one below as it was.
      const at = await page.evalJs(`(() => { const r = [...outer.querySelectorAll('.opt-btn')].find((x) => x.textContent.startsWith('Wait')).getBoundingClientRect(); return { x: r.x + 20, y: r.y + r.height / 2 }; })()`);
      assert.equal(await page.evalJs(`outer.getAnimations()[0].playState`), 'paused');
      if (size.mobile) {
        await page.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] });
        await page.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      } else {
        for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, ...at, button: 'left', clickCount: 1 });
      }
      await page.until(`!card('${pressed}')?.closest('[data-section="you"]')`);
      await page.send('Animation.setPlaybackRate', { playbackRate: 1 });
      const { cards } = await s.state();
      assert.deepEqual([pressed, below].map((key) => cards.find((c) => c.key === key)).map((c) => [c.state, c.last_answer]), [['waiting', 'Wait'], ['you', null]]);
      await page.clean();
    });
  }

  test('a card on its way shut cannot be pressed', { skip }, async (t) => {
    const s = await setup(t);
    await s.write('busy', { state: 'doing', body: 'Result: the first pass is in.' });
    const page = await s.view();
    await page.open('busy');
    await waitForCardHeights(page, 'busy');
    await page.send('Animation.enable');
    await page.send('Animation.setPlaybackRate', { playbackRate: 0.01 });
    await page.evalJs(`window.outer = card('busy').querySelector('.card-body-outer'); card('busy').querySelector('.card-top').click()`);
    await page.until('outer.getAnimations().length');
    assert.equal(await page.evalJs(`(() => { const r = outer.querySelector('.card-menu').getBoundingClientRect(); return outer.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })()`), false);
    await page.clean();
  });

  test('turning a phone while a card\'s menu is open leaves the menu on the screen, with every item in reach', { skip }, async (t) => {
    const s = await setup(t);
    for (let i = 0; i < 24; i += 1) await s.write(`busy-${i}`, { state: 'doing', body: 'Result: the first pass is in.', due_at: '2030-01-05T09:00:00Z' });
    const page = await s.view(PHONE);
    await page.open('busy-12');
    await page.evalJs(`${itemsOf('busy-12')};
      window.frames = (n = 4) => new Promise((done) => { const next = () => (n-- ? requestAnimationFrame(next) : done()); next(); });`);
    const names = await page.evalJs(`[...menu().querySelectorAll('.ds-menu__item')].map((x) => x.textContent)`);
    assert.equal(names.length, 4);
    const turn = async (width, height) => {
      await hold(page, [width, height], width > height ? 'landscape' : 'portrait');
      await page.until(`innerWidth === ${width} && screen.orientation.type.startsWith('${width > height ? 'landscape' : 'portrait'}')`);
      await page.evalJs('frames()');
      await page.settled();
    };
    // Under the bar at the top, halfway, and low on the screen, where it opens upwards.
    for (const share of [0.1, 0.5, 0.92]) {
      await page.evalJs(`scrollBy({ top: menu().getBoundingClientRect().top - ${share} * innerHeight, behavior: 'instant' }); menu().querySelector('summary').click()`);
      await page.until('menu().open');
      await page.settled();
      await page.evalJs('window.was = menu()');
      for (const [width, height] of [[844, 390], [390, 844]]) {
        await turn(width, height);
        const where = `button at ${share}, turned to ${width}x${height}`;
        assert.deepEqual(await page.evalJs('[menu() === was, menu().open]'), [true, true], 'not read again');
        const { top, bottom, left, right } = await page.evalJs('panel().getBoundingClientRect().toJSON()');
        assert.ok(top >= 0 && bottom <= height && left >= 0 && right <= width, `${where}: ${JSON.stringify([left, top, right, bottom])}`);
        assert.deepEqual(await page.evalJs('reachAll()'), names.map((name) => [name, true, true, true, true]), where);
        assert.equal(await page.evalJs(`(() => { const r = menu().getBoundingClientRect(); return menu().contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); })()`), true, `${where}: its button is in sight`);
      }
      await page.evalJs(`menu().querySelector('summary').click()`);
      await page.until('!menu().open');
    }
    await page.clean();
  });

  for (const [order, turn] of [
    ['before its new size', async (page, size, way, was) => { await hold(page, was, way); return () => hold(page, size, way); }],
    ['after its new size', async (page, size, way, was, from) => { await hold(page, size, from); return () => hold(page, size, way); }],
  ]) {
    test(`a phone that tells of its turn ${order} brings the page to the button of an open menu once for each turn`, { skip }, async (t) => {
      const s = await setup(t);
      for (let i = 0; i < 24; i += 1) await s.write(`busy-${i}`, { state: 'doing', body: 'Result: the first pass is in.', due_at: '2030-01-05T09:00:00Z' });
      const page = await s.view(PHONE);
      await hold(page, HIGH, 'portrait');
      await page.open('busy-12');
      await page.evalJs(`${itemsOf('busy-12')};
        window.heard = [];
        addEventListener('resize', () => heard.push('size'));
        screen.orientation.addEventListener('change', () => heard.push('turn'));
        window.frames = (n = 4) => new Promise((done) => { const next = () => (n-- ? requestAnimationFrame(next) : done()); next(); });
        // Whether the whole button lies clear of the bar at the top and of New task.
        window.inSight = () => { const r = menu().getBoundingClientRect(); return r.top >= el('#top').getBoundingClientRect().bottom - 1 && r.bottom <= innerHeight - 63; };
        scrollBy({ top: menu().getBoundingClientRect().top - 740, behavior: 'instant' });
        menu().querySelector('summary').click()`);
      await page.until('menu().open');
      await page.settled();
      for (const [size, way, was, from] of [[WIDE, 'landscape', HIGH, 'portrait'], [HIGH, 'portrait', WIDE, 'landscape']]) {
        await page.evalJs('heard = []');
        const rest = await turn(page, size, way, was, from);
        await page.until('heard.length === 1');
        await page.evalJs('frames()');
        await rest();
        await page.until('heard.length === 2');
        assert.deepEqual(await page.evalJs('heard'), order === 'before its new size' ? ['turn', 'size'] : ['size', 'turn']);
        await page.evalJs('frames()');
        assert.deepEqual(await page.evalJs('[menu().open, inSight()]'), [true, true], `turned to ${way}`);
        assert.ok((await page.evalJs('reachAll()')).every(([, ...ok]) => ok.every(Boolean)), 'every item in reach');
        // Once: the owner scrolls on, a bar takes some of the height, and the page stays.
        await page.evalJs(`heard = []; scrollBy({ top: 450, behavior: 'instant' })`);
        const at = await page.evalJs('scrollY');
        assert.equal(await page.evalJs('inSight()'), false);
        await hold(page, [size[0], size[1] - 54], way);
        await page.until('heard.length');
        await page.evalJs('frames()');
        assert.equal(await page.evalJs('scrollY'), at, `scrolled on after ${way}`);
        await hold(page, size, way);
        await page.until('heard.length === 2');
        await page.evalJs('frames()');
        await page.evalJs(`scrollBy({ top: menu().getBoundingClientRect().top - (innerHeight - 110), behavior: 'instant' })`);
      }
      await page.clean();
    });
  }

  test('a phone that reports a turn without an angle still brings the menu back', { skip }, async (t) => {
    const s = await setup(t);
    for (let i = 0; i < 24; i += 1) await s.write(`busy-${i}`, { state: 'doing' });
    const page = await s.view({ ...PHONE, before: `
      Object.defineProperty(screen, 'orientation', { value: undefined });
      Object.defineProperty(window, 'orientation', { value: undefined });` });
    await page.open('busy-12');
    await page.evalJs(`${itemsOf('busy-12')};
      menu().querySelector('summary').click();
      scrollBy({ top: menu().getBoundingClientRect().top + 150, behavior: 'instant' })`);
    await page.settled();
    assert.ok(await page.evalJs('menu().getBoundingClientRect().bottom < 0'));
    await page.evalJs("dispatchEvent(new Event('orientationchange'))");
    await page.resize(...WIDE, true);
    await page.until(`innerWidth === 844 && menu().open && menu().getBoundingClientRect().top >= el('#top').getBoundingClientRect().bottom - 1
      && menu().getBoundingClientRect().bottom <= innerHeight - 63`);
    await page.clean();
  });

  test('a turn stops following the menu when it closes, another opens or the owner scrolls', { skip }, async (t) => {
    const s = await setup(t);
    for (let i = 0; i < 24; i += 1) await s.write(`busy-${i}`, { state: 'doing' });
    const page = await s.view(PHONE);
    await hold(page, HIGH, 'portrait');
    await page.open('busy-12');
    await page.open('busy-8');
    await page.evalJs(`${itemsOf('busy-12')};
      window.other = card('busy-8').querySelector('.card-menu');
      window.frame = () => new Promise((done) => requestAnimationFrame(done))`);
    const moved = [];
    let way = 'portrait';
    for (const action of ['close', 'switch', 'touchmove', 'wheel']) {
      const width = way === 'portrait' ? 430 : 390;
      await page.evalJs(`other.open = false; menu().open = true;
        scrollBy({ top: menu().getBoundingClientRect().top - 300, behavior: 'instant' });
        window.resized = false; addEventListener('resize', () => resized = true, { once: true })`);
      await hold(page, [width, 600], way);
      await page.until(`resized && innerWidth === ${width}`);
      // Take over between the two frames the board gives the new layout.
      await page.evalJs(`window.result = null;
        screen.orientation.addEventListener('change', async () => {
          await frame();
          const action = '${action}';
          if (action === 'close' || action === 'switch') menu().open = false;
          if (action === 'switch') other.open = true;
          if (menu().open) document.dispatchEvent(new Event(action, { bubbles: true }));
          scrollBy({ top: (other.open ? other : menu()).getBoundingClientRect().top + 100, behavior: 'instant' });
          const at = scrollY;
          await frame();
          result = [at, scrollY];
        }, { once: true })`);
      way = way === 'portrait' ? 'landscape' : 'portrait';
      await hold(page, [width, 600], way);
      await page.until('result');
      const [at, after] = await page.evalJs('result');
      if (after !== at) moved.push([action, at, after]);
    }
    assert.deepEqual(moved, []);
    await page.clean();
  });

  // The bar of the browser that goes away, a keyboard, a window dragged smaller and a pinch are no turning of the phone.
  for (const [what, size, change] of [
    ['the browser\'s own bar comes back under a finger that scrolls', PHONE, { height: 790, finger: true }],
    ['a keyboard takes half the screen', PHONE, { height: 370 }],
    ['a window on a computer is made narrower', {}, { width: 700 }],
    ['the page is pinched larger', PHONE, { scale: 2 }],
    ['a keyboard comes up under a finger in a window that was made wider before', PHONE, { before: [430, 844], height: 360, finger: true }],
    ['a keyboard comes up under a finger after the phone was turned with no menu open', PHONE, { before: WIDE, height: 250, finger: true }],
    ['a window on a tablet is dragged from high to wide', PHONE, { width: 900 }],
    ['the phone repeats its current orientation before the window widens', PHONE, { width: 430, repeat: true }],
    ['the phone tells of a turn, but its window keeps its width', PHONE, { height: 790, told: true }],
  ]) {
    test(`with a card's menu open the page stays where the owner scrolled it when ${what}`, { skip }, async (t) => {
      const s = await setup(t);
      for (let i = 0; i < 24; i += 1) await s.write(`busy-${i}`, { state: 'doing', body: 'Result: the first pass is in.', due_at: '2030-01-05T09:00:00Z' });
      const page = await s.view(size);
      if (size.mobile) await hold(page, HIGH, 'portrait');
      if (change.before) {
        await hold(page, change.before, change.before === WIDE ? 'landscape' : 'portrait');
        await page.until(`innerWidth === ${change.before[0]}`);
      }
      await page.open('busy-12');
      await page.evalJs(`${itemsOf('busy-12')};
        window.told = 0; window.finger = null;
        addEventListener('resize', () => { told += 1; });
        addEventListener('touchmove', (ev) => { if (ev.isTrusted) finger = ev.touches[0].clientY; }, { passive: true });
        window.frames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        scrollBy({ top: menu().getBoundingClientRect().top - Math.min(350, innerHeight - 110), behavior: 'instant' });
        menu().querySelector('summary').click()`);
      await page.until('menu().open');
      await page.settled();
      const start = await page.evalJs('scrollY');
      const touch = (type, touchPoints = []) => page.send('Input.dispatchTouchEvent', { type, touchPoints });
      if (change.finger) {
        const { x, y } = await page.evalJs(`menu().querySelector('summary').getBoundingClientRect().toJSON()`);
        await touch('touchStart', [{ x: x + 16, y: y + 18 }]);
        for (let up = 25; up <= 350; up += 25) {
          await touch('touchMove', [{ x: x + 16, y: y + 18 - up }]);
          await page.evalJs('frames()');
        }
        // The browser may tell of several moves in one, so it is the place of the finger that counts, not their number.
        await page.until(`Math.abs(finger - ${y + 18 - 350}) < 1 && scrollY > ${start} && menu().getBoundingClientRect().bottom < 165`);
        await page.evalJs(`(async () => {
          for (let i = 0; i < 60; i += 1) {
            const was = scrollY;
            await frames();
            await frames();
            if (was === scrollY) return;
          }
          throw new Error('Page still moving after 240 frames at scrollY=' + scrollY);
        })()`);
      } else await page.evalJs(`scrollBy({ top: 450, behavior: 'instant' })`);
      await page.evalJs('frames()');
      const { bottom } = await page.evalJs('menu().getBoundingClientRect().toJSON()');
      assert.ok(bottom < 165, `its button is out of sight: ${bottom}`);
      const at = await page.evalJs('scrollY');
      if (change.scale) {
        await page.send('Emulation.setPageScaleFactor', { pageScaleFactor: change.scale });
        await page.until(`visualViewport.scale === ${change.scale}`);
      } else {
        const to = [change.width ?? change.before?.[0] ?? size.width, change.height ?? size.height ?? 900];
        if (change.repeat) await page.evalJs(`screen.orientation.dispatchEvent(new Event('change'))`);
        if (change.told) {
          await page.evalJs(`window.turns = 0; screen.orientation.addEventListener('change', () => { turns += 1; })`);
          await hold(page, HIGH, 'landscape');
          await page.until('turns === 1');
        }
        if (size.mobile) await hold(page, to, change.told || change.before === WIDE ? 'landscape' : 'portrait');
        else await page.resize(...to, false);
        await page.until('told');
      }
      await page.evalJs('frames()');
      await page.evalJs('frames()');
      assert.equal(await page.evalJs('menu().open'), true);
      // A new width sets the lines anew, so there it is the button that tells: it is not brought back.
      if (change.width) assert.ok(await page.evalJs('menu().getBoundingClientRect().bottom') < 165, 'pulled back to the menu');
      else assert.equal(await page.evalJs('scrollY'), at);
      if (change.told) {
        // Long after, the window gets another width. That word of the device was for no turn.
        await page.evalJs(`(() => { const now = performance.now.bind(performance); performance.now = () => now() + 60_000; told = 0; })()`);
        await hold(page, [600, 790], 'landscape');
        await page.until('told');
        await page.evalJs('frames()');
        await page.evalJs('frames()');
        assert.ok(await page.evalJs('menu().getBoundingClientRect().bottom') < 165, 'pulled back to the menu');
      }
      if (change.finger) {
        await touch('touchEnd');
        await page.evalJs('frames()');
        assert.equal(await page.evalJs('scrollY'), at, 'nor when the finger is lifted');
      }
      await page.clean();
    });
  }

  for (const [name, size] of [['a computer', {}], ['a phone', PHONE]]) {
    test(`the keyboard only gets to a button of an opening card that is in sight as a whole (${name})`, { skip }, async (t) => {
      const s = await setup(t);
      for (const key of ['one', 'two', 'three']) await s.write(key, decision());
      for (let i = 0; i < 12; i += 1) await s.write(`busy-${i}`, { state: 'doing' });
      const page = await s.view(size);
      await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
      await page.until(`el('[data-section="you"] .card.open')`);
      const [first, pressed, below] = await page.evalJs(`all('[data-section="you"] [data-card]').map((x) => x.dataset.card.slice(4))`);
      await page.evalJs(`window.top_ = (key) => card(key).querySelector('.card-top');
        window.outer = card('${pressed}').querySelector('.card-body-outer');
        window.moving = () => outer.getAnimations().length > 0;
        // Of the one with the focus: whether all of it can be seen and pressed, in its card and on the screen.
        window.whole = () => {
          const x = document.activeElement, r = x.getBoundingClientRect(), o = outer.getBoundingClientRect();
          const hit = (px, py) => x.contains(document.elementFromPoint(px, py));
          return { within: outer.contains(x), cut: r.top < o.top || r.bottom > o.bottom || outer.scrollTop !== 0,
            seen: hit(r.x + r.width / 2, r.top + 2) && hit(r.x + r.width / 2, r.y + r.height / 2) && hit(r.x + r.width / 2, r.bottom - 2),
            clear: getComputedStyle(outer.firstElementChild).opacity === '1' };
        };
        top_('${first}').click()`);
      await page.settled();
      await waitForCardHeights(page, pressed);
      const tab = async (modifiers = 0) => {
        for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9, modifiers });
      };
      const SHIFT = 8;
      const whole = { within: true, cut: false, seen: true, clear: true };
      const fold = async () => {
        await page.send('Animation.setPlaybackRate', { playbackRate: 1 });
        await page.settled();
        await page.evalJs(`top_('${pressed}').click()`);
        await page.settled();
        await waitForCardHeights(page, pressed);
      };
      await page.send('Animation.enable');
      // The card in the middle of the screen, and at its lower edge, where the body opens past it.
      for (const place of ['innerHeight / 2 - 60', 'innerHeight - 70']) {
        for (const when of ['opening', 'at once', 'given news while opening']) {
          await page.evalJs(`scrollBy({ top: top_('${pressed}').getBoundingClientRect().top - (${place}), behavior: 'instant' }); top_('${pressed}').focus({ preventScroll: true })`);
          await page.send('Animation.setPlaybackRate', { playbackRate: 0.01 });
          await page.press('Enter', 'Enter', 13, '\r');
          if (when !== 'at once') await page.until('moving()');
          if (when === 'given news while opening') {
            await page.evalJs(`window.was = outer.getAnimations()[0]; outer.querySelector('.card-body-wrap').append(Object.assign(document.createElement('p'), { textContent: 'News.' }))`);
            await page.until('moving() && outer.getAnimations()[0] !== was');
          }
          await tab();
          assert.deepEqual(await page.evalJs('whole()'), whole, `on from the title, ${place}, ${when}`);
          await fold();
        }
        // Back from the card below.
        await page.send('Animation.setPlaybackRate', { playbackRate: 0.01 });
        await page.evalJs(`top_('${pressed}').click()`);
        await page.until('moving()');
        await page.evalJs(`top_('${below}').focus({ preventScroll: true })`);
        await tab(SHIFT);
        assert.deepEqual(await page.evalJs('whole()'), whole, `back from below, ${place}`);
        await fold();
      }
      // On its way shut nothing changes: the motion goes on, and the keyboard passes the card by.
      await page.evalJs(`top_('${pressed}').click()`);
      await page.settled();
      await waitForCardHeights(page, pressed);
      await page.send('Animation.setPlaybackRate', { playbackRate: 0.01 });
      await page.evalJs(`top_('${pressed}').focus()`);
      await page.press('Enter', 'Enter', 13, '\r');
      await page.until('moving()');
      await tab();
      assert.deepEqual(await page.evalJs(`[moving(), document.activeElement === top_('${below}')]`), [true, true]);
      assert.deepEqual((await s.state()).answered, [], 'nothing was sent');
      await page.clean();
    });
  }

  test('the Tab key ends the motion of the opening card and of what moves it, and no other', { skip }, async (t) => {
    const s = await setup(t);
    for (const key of ['above', 'mine', 'below']) await s.write(key, { state: 'doing', body: 'Result: the first pass is in.\n\nThe second line.' });
    const page = await s.view();
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    const [above, mine, below] = await page.evalJs(`all('[data-section="doing"] [data-card]').map((x) => x.dataset.card.slice(4))`);
    await page.open(above);
    await page.open(below);
    await waitForCardHeights(page, above, mine, below);
    await page.send('Animation.enable');
    await page.send('Animation.setPlaybackRate', { playbackRate: 0.01 });
    await page.evalJs(`window.outer = (key) => card(key).querySelector('.card-body-outer');
      for (const key of ['${above}', '${below}', '${mine}']) card(key).querySelector('.card-top').click();
      window.glow = card('${above}').animate([{ opacity: 0.6 }, { opacity: 1 }], { duration: 1600 });`);
    await page.until(`['${above}', '${mine}', '${below}'].every((key) => outer(key).getAnimations().length)`);
    await page.evalJs(`card('${mine}').querySelector('.card-top').focus()`);
    for (const type of ['keyDown', 'keyUp']) await page.send('Input.dispatchKeyEvent', { type, key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
    assert.equal(await page.evalJs(`outer('${mine}').contains(document.activeElement)`), true);
    // The one above is folding, which would carry this card on; the one below and a glow move nothing.
    assert.deepEqual(await page.evalJs(`[...['${mine}', '${above}', '${below}'].map((key) => outer(key).getAnimations().length > 0), glow.playState]`), [false, false, true, 'running']);
    const at = await page.evalJs('document.activeElement.getBoundingClientRect().top');
    await page.send('Animation.setPlaybackRate', { playbackRate: 1 });
    await page.settled();
    assert.equal(await page.evalJs('document.activeElement.getBoundingClientRect().top'), at, 'what has the focus stays where it is');
    await page.clean();
  });

  test('a server that does not tell of the delivery leaves the page whole', { skip }, async (t) => {
    const s = await setup(t);
    await s.write('sent', decision());
    await s.answer('sent', { text: 'Go with sent' });
    for (const [key, state] of [['busy', 'doing'], ['past', 'done']]) {
      await s.write(key, decision());
      await s.answer(key, { text: `Go with ${key}` });
      const { card } = await s.act('read_card', { project: 'web', key });
      await s.write(key, { base: card.write_base, state, look: state === 'done', body: 'Result: the first pass is in.' });
    }
    const page = await s.view({ before: `const read = window.fetch;
      window.fetch = async (url, init) => {
        const r = await read(url, init);
        if (!String(url).includes('/owner/state')) return r;
        const data = await r.json();
        for (const c of data.cards) delete c.last_reply;
        window.stripped = true;
        return Response.json(data);
      };` });
    assert.equal(await page.evalJs('stripped'), true);
    for (const key of ['busy', 'past']) {
      await page.open(key);
      assert.ok(await page.evalJs(`says('${key}', 'Go with ${key}') && says('${key}', 'delivery status unknown') && says('${key}', 'the first pass is in')`), key);
    }
    await page.open('sent');
    assert.deepEqual(await page.evalJs(`[says('sent', 'Go with sent'), says('sent', 'Which way?')]`), [true, false], 'the answer stands alone');
    await page.clean();
  });

  test('a line that only looks like an option or a title stays on the card', { skip }, async (t) => {
    const s = await setup(t);
    // Not a repeat of the option next to it: a sign, a number mark, a bullet, a stop or a capital may be what the line is about.
    const kept = { minus: ['-5', '5'], plus: ['5', '-5'], hash: ['#5', '5'], head: ['# 5', '5'], item: ['- 5', '5'], stop: ['5.', '5'],
      more: ['> 5', '5'], asked: ['Ship?', 'Ship'], big: ['GO', 'go'], unit: ['5%', '5'] };
    // The same words, whatever space stands round them.
    const same = { plain: '5', spaced: '  5 ' };
    const rest = 'The old format is still in use.';
    for (const [key, [line, option]] of Object.entries(kept)) await s.write(key, decision({ body: line, suggest: option, options: [option, '10'] }));
    for (const [key, line] of Object.entries(same)) await s.write(key, decision({ body: `${line}\n\n${rest}`, suggest: '5', options: ['5', '10'] }));
    for (const word of ['false', 'null', 'undefined']) await s.write(word, { state: 'doing', body: word });
    await s.act('ask_owner', { project: 'web', question: `How far?\n\n-5\n\n${'The scale starts at zero. '.repeat(5)}`, options: ['5', '10'] });
    const page = await s.view();
    // Its words, in sight or in Details, without those of the question and its buttons.
    const words = (node) => page.evalJs(`(() => { const copy = ${node}.querySelector('.card-body-wrap').cloneNode(true);
      copy.querySelectorAll('.decision-box, .card-actions, summary').forEach((x) => x.remove()); return copy.textContent.trim(); })()`);
    for (const [key, [line]] of Object.entries(kept)) {
      await page.open(key);
      assert.equal(await words(`card('${key}')`), line, `${key}: ${line}`);
    }
    for (const word of ['false', 'null', 'undefined']) {
      await page.open(word);
      assert.equal(await words(`card('${word}')`), word);
      assert.ok(await page.evalJs(`says('${word}', '${word}')`), word);
    }
    await page.evalJs(`unfold('[data-question]')`);
    await page.until(`el('[data-question] .card-body-wrap')?.textContent && still()`);
    assert.match(await words(`el('[data-question]')`), /^-5/, 'nor does a question of its own lose one');
    for (const key of Object.keys(same)) {
      await page.open(key);
      assert.equal(await words(`card('${key}')`), rest, `${key}: what is on a button word for word is said once`);
    }
    await page.clean();
  });

  test('on a phone a menu that opened upwards stays on the screen when the board is read again', { skip }, async (t) => {
    const s = await setup(t);
    for (let i = 0; i < 16; i += 1) await s.write(`busy-${i}`, { state: 'doing', body: 'Result: the first pass is in.' });
    const page = await s.view(PHONE);
    await page.open('busy-8');
    await page.evalJs(`window.menu = () => card('busy-8').querySelector('.card-menu');
      scrollBy({ top: menu().getBoundingClientRect().bottom - innerHeight + 90, behavior: 'instant' });
      menu().querySelector('summary').click()`);
    await page.settled();
    const items = () => page.evalJs(`[...menu().querySelectorAll('.ds-menu__item')].map((x) => {
      const r = x.getBoundingClientRect();
      return [x.textContent, x.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))]; })`);
    const all = ['Snooze 24h', 'Copy link', 'Close card'].map((name) => [name, true]);
    assert.deepEqual(await items(), all);
    const top = await page.evalJs(`menu().querySelector('.ds-menu__panel').getBoundingClientRect().top`);
    await page.evalJs(`window.was = menu(); poll()`);
    await page.until(`menu() !== was && menu().open`);
    await page.settled();
    assert.deepEqual(await items(), all, 'every item can still be pressed where it is');
    assert.equal(await page.evalJs(`menu().querySelector('.ds-menu__panel').getBoundingClientRect().top`), top, 'and has not moved');
    await page.clean();
  });

  test('a long address in a question or a suggestion is as short as in the text, and leads and copies to the whole one', { skip }, async (t) => {
    const s = await setup(t);
    const address = (name) => `https://example.com/reports/2026/december/release/${name}.html`;
    const short = (name) => `example.com/\u2026/${name}.html \u2197`;
    await s.write('pick', decision({ ask: `Is ${address('notes')} ready?`, suggest: `Read ${address('advice')} first`, body: `Background: ${address('body')} has the rest.` }));
    await s.act('ask_owner', { project: 'web', question: `Keep ${address('logs')} online?`, options: ['Keep', 'Delete'] });
    await s.write('sent', decision({ ask: `Is ${address('sent')} ready?` }));
    await s.answer('sent', { option: 'Wait' });
    const page = await s.view();
    const links = (node) => page.evalJs(`[...${node}.querySelectorAll('a[href]')].map((a) => [a.textContent, a.href, a.title, a.target, a.rel])`);
    const link = (name) => [short(name), address(name), address(name), '_blank', 'noopener'];
    await page.open('pick');
    assert.deepEqual(await links(`card('pick').querySelector('.ask-text')`), [link('notes')]);
    assert.deepEqual(await links(`card('pick').querySelector('.suggest-line')`), [link('advice')]);
    assert.equal(await page.evalJs(`card('pick').querySelector('.ask-text').textContent`), `Is ${short('notes')} ready?`);
    await page.open('sent');
    assert.deepEqual(await links(`card('sent').querySelector('.ask-text')`), [link('sent')]);
    await page.evalJs(`unfold('[data-question]')`);
    await page.until(`el('[data-question] .ask-text') && still()`);
    assert.deepEqual(await links(`el('[data-question] .ask-text')`), [link('logs')]);
    // What is selected and copied has the whole address, in a question and in the text.
    const copied = (key, from, to = from) => page.evalJs(`(() => {
      const range = document.createRange(), data = new DataTransfer();
      range.setStart(card('${key}').querySelector('${from}').firstChild, 0);
      range.setEndAfter(card('${key}').querySelector('${to}').lastChild);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      const kept = card('${key}').querySelector('${from}').dispatchEvent(new ClipboardEvent('copy', { clipboardData: data, bubbles: true, cancelable: true }));
      getSelection().removeAllRanges();
      return [kept, data.getData('text/plain')];
    })()`);
    await page.open('pick');
    assert.deepEqual(await copied('pick', '.ask-text'), [false, `Is ${address('notes')} ready?`]);
    assert.deepEqual(await copied('pick', '.ask-text a'), [false, address('notes')]);
    await page.reach('pick', `says('pick', 'has the rest')`);
    assert.deepEqual(await copied('pick', '.rich a'), [false, address('body')]);
    assert.deepEqual(await copied('pick', '.card-title'), [true, ''], 'the browser copies all else itself');
    await page.clean();
  });

  test('a menu pressed again on its way out stays open', { skip }, async (t) => {
    const s = await setup(t);
    await s.write('busy', { state: 'doing', body: 'Result: the first pass is in.' });
    const page = await s.view();
    await page.open('busy');
    await page.evalJs(`window.menu = card('busy').querySelector('.card-menu'); menu.querySelector('summary').click()`);
    await page.settled();
    await page.evalJs(`menu.querySelector('summary').click()`);
    assert.equal(await page.evalJs(`menu.hasAttribute('data-closing')`), true);
    await page.evalJs(`menu.querySelector('summary').click()`);
    await page.settled();
    assert.deepEqual(await page.evalJs(`[menu.open, menu.hasAttribute('data-closing'), shown(menu.querySelector('[data-action="link"]'))]`), [true, false, true]);
    // And a third press puts it away.
    await page.evalJs(`menu.querySelector('summary').click()`);
    await page.until('!menu.open');
    await page.clean();
  });

  test('closing the hand-over window leaves the focus where the owner has gone since, and gives it back when it is lost', { skip }, async (t) => {
    const s = await setup(t);
    await s.b.addAgent('helper', { label: 'Helper' });
    await s.write('slow', decision());
    await s.answer('slow', { text: 'Take the small one' });
    await s.write('busy', { state: 'doing', body: 'Result: the first pass is in.' });
    const { pool } = s.b;
    await pool.query(`update messages set created_at = ${tsParam(pool, 1)} where kind = 'reply'`, [new Date(Date.now() - 600_000).toISOString()]);
    const page = await s.view();
    await page.send('Emulation.setFocusEmulationEnabled', { enabled: true });
    await page.open('slow');
    await page.open('busy');
    const show = async () => {
      await page.evalJs(`card('slow').querySelector('[data-reply-reassign]').focus(); card('slow').querySelector('[data-reply-reassign]').click()`);
      await page.until(`el('#reassign-dialog').open && still()`);
    };
    // The window is told that it has closed only after the owner has gone on.
    await show();
    await page.evalJs(`window.menu = card('busy').querySelector('.card-menu'); el('#reassign-dialog').close();
      menu.querySelector('summary').focus(); menu.querySelector('summary').click()`);
    await page.until(`!el('#reassign-dialog').childElementCount`);
    await page.settled();
    assert.deepEqual(await page.evalJs(`[menu.open, document.activeElement === menu.querySelector('summary')]`), [true, true]);
    await page.evalJs(`menu.querySelector('summary').click()`);
    await page.until('!menu.open');
    // The button that opened it was drawn again meanwhile, and the focus with it is gone.
    await show();
    await page.evalJs(`(() => { const old = card('slow').querySelector('[data-reply-reassign]'); old.replaceWith(old.cloneNode(true)); el('#reassign-dialog').close(); })()`);
    await page.until(`!el('#reassign-dialog').childElementCount`);
    assert.equal(await page.evalJs(`document.activeElement === card('slow').querySelector('[data-reply-reassign]')`), true);
    await page.clean();
  });

  test('the warm ground stays next to the one the owner chose, and words on it are easy to read', { skip }, async (t) => {
    const s = await setup(t);
    await s.write('pick', decision({ body: 'Background: the old format is still in use.' }));
    const page = await s.view();
    await page.open('pick');
    for (const [scheme, colour] of [['light', [255, 246, 234]], ['dark', [42, 33, 20]]]) {
      await page.send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
      await page.until('still()');
      // Mixed from the managed tokens, which have no colour of their own for it.
      const at = await page.evalJs(`ground('pick')`);
      assert.ok(at.every((v, i) => Math.abs(v - colour[i]) <= 6), `${scheme}: ${at} against ${colour}`);
      const weak = await page.evalJs(`(() => {
        const paint = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
        const over = (colours) => { for (const c of colours) { paint.fillStyle = c; paint.fillRect(0, 0, 1, 1); } return [...paint.getImageData(0, 0, 1, 1).data].slice(0, 3); };
        const light = (rgb) => { const [r, g, b] = rgb.map((v) => v / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
        const out = [];
        for (const node of card('pick').querySelectorAll('.card-title, .card-sub-row > *, .ask-text, .opt-btn, .soft-btn, .rich > *, summary')) {
          if (!shown(node) || !node.textContent.trim()) continue;
          const grounds = ['#fff'];
          for (let n = node; n; n = n.parentElement) grounds.splice(1, 0, getComputedStyle(n).backgroundColor);
          const [a, z] = [light(over(grounds)), light(over([...grounds, getComputedStyle(node).color]))].sort((x, y) => y - x);
          const ratio = (a + 0.05) / (z + 0.05);
          if (ratio < 4.5) out.push(node.className + ' ' + node.textContent.trim().slice(0, 20) + ' ' + ratio.toFixed(2));
        }
        return out;
      })()`);
      assert.deepEqual(weak, [], scheme);
    }
    await page.clean();
  });

  for (const size of [{}, PHONE]) {
    test(`the menu button of a card in a list is not cut off, and bringing it into view moves nothing sideways (${size.width ?? 1280}px)`, { skip }, async (t) => {
      const s = await setup(t);
      for (const [key, state] of [['busy', 'doing'], ['next', 'todo'], ['past', 'done']]) await s.write(key, { state, body: 'Result: the first pass is in.' });
      const page = await s.view(size);
      for (const key of ['busy', 'next', 'past']) {
        await page.until(`card('${key}') || el('.done-row, .sec-head [aria-expanded="false"]')`);
        await page.evalJs(`card('${key}') || all('.done-row, .sec-head [aria-expanded="false"]').forEach((x) => x.click())`);
        await page.open(key);
        const at = () => page.evalJs(`card('${key}').querySelector('.dot').getBoundingClientRect().left`);
        const before = await at();
        // As assistive technology does. A box that cuts off the button would scroll to show it.
        await page.evalJs(`card('${key}').querySelector('.card-menu > summary').scrollIntoView({ block: 'center' })`);
        assert.deepEqual([await at(), await page.evalJs(`card('${key}').scrollLeft`)], [before, 0], key);
      }
      await page.clean();
    });
  }
});
