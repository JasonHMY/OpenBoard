import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { findChrome, openBoardPage } from './chrome.js';
import { startBoard } from './helpers.js';
import { tsParam } from '../src/db.js';
import { STRINGS } from '../public/i18n.js';

const skip = findChrome() ? false : 'Chrome not found';
const EN = STRINGS.en;

// A card whose answer waits for its agent, one ordinary waiting card, and agents that may and may not take over.
async function board(t, { others = ['ada', 'max'], labels = {} } = {}) {
  const b = await startBoard({ BOARD_TZ: 'UTC' });
  t.after(() => b.close());
  for (const name of ['web', 'api']) await b.project(name);
  const token = await b.addAgent('bot', { label: labels.bot ?? 'Build Bot' });
  const extra = {
    ada: { label: 'Ada' },
    max: { label: 'Max', permissions: { v: 1, projects: ['web'], actions: ['write_card', 'ask_owner', 'fetch_replies', 'ack_replies'] } },
    away: { label: 'Other Project', permissions: { v: 1, projects: ['api'], actions: '*' } },
    deaf: { label: 'No Inbox', permissions: { v: 1, projects: ['web'], actions: ['list_cards'] } },
  };
  for (const id of [...others, 'away', 'deaf']) await b.addAgent(id, extra[id] ?? { label: labels[id] });
  const owner = await b.owner();
  for (const key of ['ship', 'calm']) {
    const made = await b.act(token, 'write_card', {
      project: 'web', key, base: null, title: `Card ${key}`, state: 'you', ask: `Ship ${key} today?`, options: ['Yes', 'No'],
    });
    assert.equal(made.status, 200, JSON.stringify(made.data));
    const { data } = await owner('GET', '/owner/state');
    const q = data.questions.find((x) => x.key === key);
    assert.equal((await owner('POST', '/owner/reply', { question_id: q.id, question_version: q.question_version, option: 'Yes' })).status, 200);
  }
  return { b, token, owner };
}

// Stands in for the server's side: which card carries unclaimed_reply, and what a reassignment answers.
// window.answer: 'ok', 'claimed', 'refused', 'lost' (saved nowhere, no answer), or a promise to wait for first.
const server = `
  window.late = true;
  window.answer = 'ok';
  window.sent = [];
  window.drop = [];
  window.eligible = ['ada', 'max'];
  window.reversed = false;
  window.hold = null;
  const realFetch = window.fetch;
  window.fetch = async (url, init) => {
    if (String(url).startsWith('/owner/state')) {
      const res = await realFetch(url, init);
      const data = await res.json();
      data.agents = data.agents.filter((a) => !window.drop.includes(a.id));
      if (window.reversed) data.agents.reverse();
      for (const c of data.cards) {
        c.pending_undo = null;
        c.unclaimed_reply = window.late && c.key === 'ship' ? {
          reply_id: 71, reply_id_str: '71', agent_id: 'bot', question: 'Ship ship today?', text: 'Yes',
          eligible_agents: window.eligible.filter((id) => data.agents.some((a) => a.id === id)),
        } : null;
      }
      return Response.json(data);
    }
    if (String(url).endsWith('/owner/reply/retry')) {
      window.sent.push(JSON.parse(init.body));
      if (window.hold) await window.hold;
      if (window.answer === 'lost') throw new TypeError('offline');
      if (window.answer === 'refused') return Response.json({ error: 'agent_revoked', message: 'gone' }, { status: 409 });
      window.late = false;
      if (window.answer === 'claimed') return Response.json({ error: 'already_claimed', message: 'fetched' }, { status: 409 });
      return Response.json({ ok: true, action: 'reassign', reply_id_str: '72' });
    }
    return realFetch(url, init);
  };`;

const open = `el('[data-reply-reassign]')`;
const dialog = `el('#reassign-dialog')`;
const pick = `${dialog}.querySelector('select')`;
const go = `${dialog}.querySelector('[type="submit"]')`;
const err = `${dialog}.querySelector('[role="alert"]')`;
const choose = (id) => `${pick}.value = '${id}'; ${pick}.dispatchEvent(new Event('change', { bubbles: true }))`;
const pill = `el('#async-pill').textContent`;

async function page(t, options = {}, size = {}) {
  const made = await board(t, options);
  const p = await openBoardPage(t, made.b, { ...size, before: server });
  await p.until(`el('[data-card="web/ship"]')`);
  return { ...made, ...p };
}

describe('An answer nobody has picked up', () => {
  test('only its card says so, and nothing is sent before the owner confirms who gets it', { skip }, async (t) => {
    const { evalJs, until, clean } = await page(t);
    await until(open);
    assert.equal(await evalJs(`all('[data-reply-reassign]').length`), 1);
    assert.equal(await evalJs(`el('[data-card="web/calm"] .reply-issue-bar').hidden`), true);
    const bar = `el('[data-card="web/ship"] .reply-issue-bar')`;
    assert.match(await evalJs(`${bar}.textContent`), /Build Bot/);
    assert.equal(await evalJs(`${bar}.offsetHeight > 0`), true);

    await evalJs(`${open}.click()`);
    assert.equal(await evalJs(`${dialog}.open`), true);
    // Only those the server names are offered: not the agent that already has it, nor one it would refuse.
    assert.deepEqual(await evalJs(`[...${pick}.options].map((o) => o.value)`), ['', 'ada', 'max']);
    assert.deepEqual(await evalJs(`[${pick}.value, ${go}.disabled]`), ['', true]);

    await evalJs(choose('ada'));
    const said = await evalJs(`${dialog}.innerText`);
    for (const words of ['Build Bot will not get this answer', 'cannot be undone', 'Ada takes over this card', 'all of it', 'Card ship', 'Ship ship today?', 'Yes']) {
      assert.ok(said.includes(words), `${words}\n${said}`);
    }
    await evalJs(choose('max'));
    assert.equal(await evalJs(`${dialog}.innerText.includes('all of it')`), false, 'Max may not read cards');
    assert.deepEqual(await evalJs('sent'), []);

    await evalJs(`${go}.click()`);
    await until(`!${dialog}.open`);
    assert.deepEqual(await evalJs('sent'), [{ action: 'reassign', reply_id: '71', agent_id: 'max' }]);
    await until(`!${open} && ${pill}.includes('Max')`);
    await clean();
  });

  test('on the real board the next agent gets the answer and the first one does not', { skip }, async (t) => {
    const { b, token, owner } = await board(t, { others: [] });
    const ada = await b.addAgent('ada', { label: 'Ada' });
    const { rows } = await b.pool.query("select id from messages where kind = 'reply' and card_key = 'ship'");
    await b.pool.query(`update messages set created_at = ${tsParam(b.pool, 2)} where id = cast($1 as bigint)`,
      [rows[0].id, new Date(Date.now() - 300_000).toISOString()]);
    const { evalJs, until, clean } = await openBoardPage(t, b);
    await until(open);
    assert.equal(await evalJs(`all('[data-reply-reassign]').length`), 1);
    await evalJs(`${open}.click()`);
    assert.deepEqual(await evalJs(`[...${pick}.options].map((o) => o.value)`), ['', 'ada']);
    const holder = async () => (await owner('GET', '/owner/state')).data.cards.find((c) => c.key === 'ship').holder;
    assert.equal(await holder(), 'bot');
    await evalJs(`${go}.click()`);
    await until(`!${dialog}.open && !${open} && ${pill}.includes('Ada')`);
    assert.equal(await holder(), 'ada');
    const got = async (who) => (await b.act(who, 'fetch_replies')).data.replies.map((r) => [r.key, r.text]);
    assert.deepEqual(await got(token), [['calm', 'Yes']]);
    assert.deepEqual(await got(ada), [['ship', 'Yes']]);

    // Picked up between the owner opening the list and pressing: the server refuses and the page says so.
    const calm = await b.pool.query("select id from messages where kind = 'reply' and card_key = 'calm'");
    await b.pool.query(`update messages set fetched_at = null, created_at = ${tsParam(b.pool, 2)} where id = cast($1 as bigint)`,
      [calm.rows[0].id, new Date(Date.now() - 300_000).toISOString()]);
    await evalJs('poll()');
    await until(open);
    await evalJs(`${open}.click()`);
    assert.deepEqual(await got(token), [['calm', 'Yes']]);
    await evalJs(`${go}.click()`);
    await until(`${err}.textContent === ${JSON.stringify(EN.replyReassignGone)} && ${go}.disabled`);
    assert.deepEqual(await got(ada), [['ship', 'Yes']]);
    await clean();
  });

  test('the list to confirm shows what was answered, even after the card asks something else', { skip }, async (t) => {
    const { b, token } = await board(t, { others: [] });
    // May take the card over, but may not read it.
    const max = await b.addAgent('max', {
      label: 'Max', permissions: { v: 1, projects: ['web'], actions: ['write_card', 'ask_owner', 'fetch_replies', 'ack_replies'] },
    });
    const { rows } = await b.pool.query("select id from messages where kind = 'reply' and card_key = 'ship'");
    await b.pool.query(`update messages set created_at = ${tsParam(b.pool, 2)} where id = cast($1 as bigint)`,
      [rows[0].id, new Date(Date.now() - 300_000).toISOString()]);
    const read = await b.act(token, 'read_card', { project: 'web', key: 'ship' });
    const changed = await b.act(token, 'write_card', {
      project: 'web', key: 'ship', base: read.data.card.write_base, ask: 'Drop the database today?',
    });
    assert.equal(changed.status, 200, JSON.stringify(changed.data));

    const { evalJs, until, clean } = await openBoardPage(t, b);
    await until(open);
    await evalJs(`${open}.click()`);
    await evalJs(choose('max'));
    const shown = await evalJs(`all('#reassign-dialog dd').map((d) => d.textContent)`);
    assert.deepEqual(shown.slice(1), ['Ship ship today?', 'Yes']);
    await evalJs(`${go}.click()`);
    await until(`!${dialog}.open && !${open}`);
    const got = (await b.act(max, 'fetch_replies')).data.replies;
    assert.deepEqual(got.map((r) => [r.question, r.text]), [shown.slice(1)]);
    await b.act(max, 'ack_replies', { receipts: [{ reply_id: got[0].reply_id_str, status: 'delivered' }] });
    assert.deepEqual((await b.act(max, 'fetch_replies')).data.replies, []);
    assert.deepEqual((await b.act(token, 'fetch_replies')).data.replies.map((r) => r.key), ['calm']);
    await clean();
  });

  test('agents of one name are told apart by their id, and the choice stays with the id', { skip }, async (t) => {
    const labels = { 'ada-2': 'Ada', 'bot-2': 'Build Bot' };
    const { evalJs, until, clean } = await page(t, { others: ['ada', 'ada-2', 'bot-2', 'max'], labels });
    await evalJs(`window.eligible = ['ada', 'ada-2', 'bot-2', 'max']; poll()`);
    await until(open);
    const bar = `el('[data-card="web/ship"] .reply-issue-msg').textContent`;
    assert.equal(await evalJs(bar), 'Build Bot (bot) has not picked up your answer');
    await evalJs(`${open}.click()`);
    const names = `[...${pick}.options].slice(1).map((o) => o.text)`;
    assert.deepEqual(await evalJs(names), ['Ada (ada)', 'Ada (ada-2)', 'Build Bot (bot-2)', 'Max'], 'a name of its own stays as it is');
    await evalJs(choose('ada-2'));
    const now = `[${pick}.value, ${pick}.selectedOptions[0].text, ${go}.textContent, ...[...${dialog}.querySelectorAll('#reassign-what p')].map((p) => p.textContent)]`;
    const told = (from, to) => ['ada-2', to, `Give to ${to}`, `${from} will not get this answer. This cannot be undone.`,
      `${to} takes over this card and will see all of it, with the question and answer below.`];
    assert.deepEqual(await evalJs(now), told('Build Bot (bot)', 'Ada (ada-2)'));

    // Refreshes that change the order or who else has the name move neither the choice nor what it says.
    await evalJs('window.reversed = true; poll()');
    assert.deepEqual(await evalJs(now), told('Build Bot (bot)', 'Ada (ada-2)'));
    await evalJs(`window.drop = ['ada', 'bot-2']; poll()`);
    assert.deepEqual(await evalJs(now), told('Build Bot', 'Ada'));
    await evalJs('window.drop = []; poll()');
    assert.deepEqual(await evalJs(now), told('Build Bot (bot)', 'Ada (ada-2)'));

    await evalJs(`${go}.click()`);
    await until(`!${dialog}.open && document.body.innerText.includes('Given to Ada (ada-2)')`);
    assert.deepEqual(await evalJs('sent.map((x) => x.agent_id)'), ['ada-2']);
    await clean();
  });

  test('the longest names alike are still told apart in full on a phone', { skip }, async (t) => {
    const label = '\u5c0f'.repeat(40);
    const [one, two] = ['x', 'y'].map((end) => 'a'.repeat(47) + end);
    const { evalJs, until, clean } = await page(t, { others: [one, two], labels: { bot: label, [one]: label, [two]: label } },
      { width: 390, height: 844, mobile: true });
    await evalJs(`window.eligible = ['${one}', '${two}']; poll()`);
    await until(open);
    const whole = (node) => `(({ scrollWidth: all, clientWidth: seen }) => all <= seen)(${node})`;
    assert.equal(await evalJs(`${whole(`el('[data-card="web/ship"] .reply-issue-bar')`)} && document.documentElement.scrollWidth <= innerWidth`), true);
    await evalJs(`${open}.click(); ${choose(two)}`);
    assert.deepEqual(await evalJs(`[${whole(dialog)}, ${whole(go)}, ${go}.textContent.includes('(${two})'),
      ${dialog}.getBoundingClientRect().right <= innerWidth]`), [true, true, true, true]);
    await evalJs(`${go}.click()`);
    const said = `all('#async-pill .ds-async-pill__text, .ds-toast-stack__msg').find((x) => x.textContent.includes('(${two})'))`;
    await until(said);
    assert.equal(await evalJs(whole(said)), true, 'the id is not cut off');
    assert.deepEqual(await evalJs('sent.map((x) => x.agent_id)'), [two]);
    await clean();
  });

  test('closing it sends nothing, and a refresh keeps the choice, the focus and the way back', { skip }, async (t) => {
    const { evalJs, until, press, send, clean } = await page(t);
    await until(open);
    const { nodes } = await send('Accessibility.getFullAXTree');
    assert.ok(nodes.some((n) => n.role.value === 'button' && /Card ship/.test(n.name?.value) && n.name.value.startsWith(EN.replyReassign)));

    // A refresh does not take the focus off the card's button.
    await evalJs(`${open}.focus(); poll()`);
    assert.equal(await evalJs(`document.activeElement === ${open}`), true);
    for (const type of ['keyDown', 'keyUp']) await send('Input.dispatchKeyEvent', { type, key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, ...(type === 'keyDown' ? { text: '\r' } : {}) });
    await until(`${dialog}?.open`);
    assert.equal(await evalJs(`document.activeElement === ${pick}`), true);
    await evalJs(choose('ada'));
    await evalJs('poll()');
    assert.deepEqual(await evalJs(`[${dialog}.open, ${pick}.value, document.activeElement === ${pick}]`), [true, 'ada', true]);
    await press('Escape', 'Escape', 27);
    await until(`!${dialog}.open`);
    await until(`document.activeElement === ${open}`);
    assert.equal(await evalJs(`${dialog}.textContent`), '');
    assert.deepEqual(await evalJs('sent'), []);

    // Opened again, it asks again.
    await evalJs(`${open}.click()`);
    assert.equal(await evalJs(`${pick}.value`), '');
    await clean();
  });

  test('pressed again while it is on its way, it goes once', { skip }, async (t) => {
    const { evalJs, until, press, clean } = await page(t);
    await until(open);
    await evalJs(`window.hold = new Promise((r) => { window.release = r; }); ${open}.click(); ${choose('ada')}`);
    await evalJs(`${go}.click(); ${go}.click(); ${dialog}.querySelector('form').requestSubmit()`);
    await until('sent.length');
    assert.equal(await evalJs(`${go}.disabled`), true);
    // Put away and refreshed meanwhile, the card does not offer it a second time.
    await press('Escape', 'Escape', 27);
    await evalJs('poll()');
    assert.equal(await evalJs(`${open}.disabled`), true);
    await evalJs('release()');
    await until(`!${open} && ${pill}.includes('Ada')`);
    assert.equal(await evalJs('sent.length'), 1);
    await clean();
  });

  test('picked up in the meantime, it says so and cannot be sent', { skip }, async (t) => {
    const { evalJs, until, clean } = await page(t);
    await until(open);
    await evalJs(`${open}.click(); ${choose('ada')}`);
    await evalJs(`window.late = false; poll()`);
    await until(`${err}.textContent === ${JSON.stringify(EN.replyReassignGone)}`);
    assert.deepEqual(await evalJs(`[${dialog}.open, ${go}.disabled, ${pick}.disabled, sent.length]`), [true, true, true, 0]);
    assert.equal(await evalJs(`${dialog}.contains(document.activeElement)`), true);
    await clean();
  });

  test('the server has the last word: claimed, refused and unanswered', { skip }, async (t) => {
    const { evalJs, until, clean } = await page(t);
    await until(open);
    await evalJs(`${open}.click(); ${choose('ada')}`);
    for (const [answer, words] of [['refused', EN.agent_revoked], ['lost', EN.ownerWriteFailed]]) {
      await evalJs(`${choose('ada')}; window.answer = '${answer}'; ${go}.click()`);
      await until(`${err}.textContent === ${JSON.stringify(words)} && !${go}.disabled`);
      assert.deepEqual(await evalJs(`[${dialog}.open, ${pick}.value]`), [true, 'ada']);
    }
    await evalJs(`window.answer = 'claimed'; ${go}.click()`);
    await until(`${err}.textContent === ${JSON.stringify(EN.replyReassignGone)}`);
    assert.deepEqual(await evalJs(`[${dialog}.open, ${go}.disabled]`), [true, true]);
    await clean();
  });

  test('a chosen agent that goes away is never swapped for another', { skip }, async (t) => {
    const { evalJs, until, clean } = await page(t);
    await until(open);
    await evalJs(`${open}.click(); ${choose('ada')}`);
    await evalJs(`window.drop = ['ada']; poll()`);
    await until(`${err}.textContent === ${JSON.stringify(EN.newTaskAgentGoneErr)}`);
    assert.deepEqual(await evalJs(`[${pick}.value, ${go}.disabled]`), ['', true]);
    await evalJs(`window.drop = ['ada', 'max']; poll()`);
    await until(`${err}.textContent === ${JSON.stringify(EN.replyReassignNobody)}`);
    assert.deepEqual(await evalJs(`[${go}.disabled, sent.length]`), [true, 0]);
    await clean();
  });

  test('with nobody else to give it to, the card says that instead', { skip }, async (t) => {
    const { evalJs, until, clean } = await page(t, { others: [] });
    const bar = `el('[data-card="web/ship"] .reply-issue-bar')`;
    await until(`${bar}.textContent.includes(${JSON.stringify(EN.replyReassignNobody)})`);
    assert.equal(await evalJs(open), null);
    await clean();
  });

  test('one other agent is filled in, and still has to be confirmed', { skip }, async (t) => {
    const { evalJs, until, clean } = await page(t, { others: ['ada'] });
    await until(open);
    await evalJs(`${open}.click()`);
    assert.deepEqual(await evalJs(`[${pick}.value, ${go}.disabled, sent.length]`), ['ada', false, 0]);
    assert.match(await evalJs(`${go}.textContent`), /Ada/);
    await clean();
  });

  for (const [width, height] of [[1280, 820], [768, 1024], [390, 844]]) {
    test(`it fits and can be pressed at ${width} wide, with less motion too`, { skip }, async (t) => {
      const { evalJs, until, send, clean } = await page(t, {}, { width, height, mobile: width < 960 });
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] });
      await evalJs(`el('#lang-side').click()`);
      await until(`document.documentElement.lang === 'zh' && ${open}`);
      await evalJs(`${open}.scrollIntoView({ block: 'center' })`);
      const minHeight = width < 960 ? 44 : 32;
      assert.equal(await evalJs(`${open}.offsetHeight >= ${minHeight}`), true);
      await evalJs(`${open}.click(); ${choose('ada')}`);
      assert.deepEqual(await evalJs(`(() => {
        const d = ${dialog};
        const box = d.getBoundingClientRect();
        return [document.documentElement.scrollWidth <= innerWidth, d.scrollWidth <= d.clientWidth,
          box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight,
          [${pick}, ${go}].every((x) => x.offsetHeight >= ${minHeight}),
          d.getAnimations({ subtree: true }).map((a) => a.transitionProperty ?? a.animationName).filter((name) => !/color|opacity/.test(name))];
      })()`), [true, true, true, true, []]);
      await clean();
    });
  }
});
