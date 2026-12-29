import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { findChrome, openBoardPage } from './chrome.js';
import { setNextSeq, startBoard } from './helpers.js';
import { STRINGS } from '../public/i18n.js';

const skip = findChrome() ? false : 'Chrome not found';

async function board(t) {
  const b = await startBoard({ BOARD_TZ: 'UTC' });
  t.after(() => b.close());
  for (const name of ['web', 'api']) await b.project(name);
  const token = await b.addAgent('bot', { label: 'Build Bot' });
  const act = async (action, input) => {
    const { status, data } = await b.act(token, action, input);
    assert.equal(status, 200, JSON.stringify(data));
    return data;
  };
  const ask = (project, key, suggest, options) => act('write_card', {
    project, key, base: null, title: `Card ${key}`, state: 'you', ask: 'Which one?', ...(suggest ? { suggest } : {}), options,
  });
  const owner = await b.owner();
  const states = async () => Object.fromEntries((await owner('GET', '/owner/state')).data.cards.map((c) => [c.key, [c.state, c.last_answer].filter(Boolean).join(' ')]));
  return { b, act, ask, owner, states };
}

// window.lose(body) says which replies get no answer.
const losing = `
  window.lose = () => false;
  window.sent = [];
  const realFetch = window.fetch;
  window.fetch = async (url, init) => {
    if (String(url).endsWith('/owner/reply')) {
      window.sent.push(JSON.parse(init.body));
      if (window.lose(JSON.parse(init.body))) return new Response('{}', { status: 500 });
    }
    return realFetch(url, init);
  };`;
const rows = `all('#batch-list label').map((x) => [x.querySelector('.batch-title').textContent, x.querySelector('.batch-proj').textContent, x.querySelector('.batch-pick').textContent, x.querySelector('input').checked])`;
const toasts = `all('.ds-toast-stack__item:not([data-leaving]) .ds-toast-stack__msg').map((x) => x.textContent)`;

describe('Decide together', () => {
  test('concurrent Undo actions name their cards on screen and in the accessibility tree', { skip }, async (t) => {
    const { b, ask } = await board(t);
    for (const project of ['web', 'api']) await ask(project, 'same', 'Yes', ['Yes', 'No']);
    const { evalJs, until, send, resize, clean } = await openBoardPage(t, b);
    for (const project of ['web', 'api']) await evalJs(`unfold('[data-card="${project}/same"]').querySelector('.opt-btn').click()`);
    await until(`all('.ds-toast-stack__item:not([data-entering]) .ds-toast-stack__action').length === 2`);
    const visible = await evalJs(`all('.ds-toast-stack__item').map((item) => item.innerText)`);
    const { nodes } = await send('Accessibility.getFullAXTree');
    const names = nodes.filter((n) => n.role.value === 'button' && n.name?.value.includes('Undo')).map((n) => n.name.value);
    for (const project of ['web', 'api']) {
      for (const words of [visible, names]) {
        assert.ok(words.some((s) => s.includes('Card same') && s.includes(project)), JSON.stringify(words));
      }
    }
    for (const width of [1280, 390]) {
      await resize(width, 844);
      await until(`el('.ds-toast-stack').getAnimations({ subtree: true }).length === 0`);
      const boxes = await evalJs(`all('.ds-toast-stack__item').map((item) => item.getBoundingClientRect().toJSON())`);
      assert.equal(boxes.length, 2);
      assert.ok(boxes[0].bottom <= boxes[1].top, JSON.stringify(boxes));
      assert.ok(boxes.every((box) => box.left >= 0 && box.right <= width), JSON.stringify(boxes));
    }
    await clean();
  });

  test('only an exact suggestion for one option is listed, and nothing is ticked beforehand', { skip }, async (t) => {
    const { b, act, ask } = await board(t);
    for (const [i, [suggest, option]] of [['-3', '3'], ['.25', '25'], ['--force', 'force'], ['5%', '5'], ['go', '!go']].entries()) {
      await ask('web', 'symbol-' + i, suggest, [option, 'Other']);
    }
    await ask('web', 'same', 'Ship it', ['Hold', 'Ship it']);
    await ask('web', 'reason', 'Tag v2.0-rc.1 first, then watch it for a day', ['Tag v2.0', 'Tag v2.0-rc.1']);
    await ask('api', 'zh', '\u5148\u53d1\u5019\u9009\u7248\u518d\u770b\u4e00\u5929', ['\u5148\u53d1\u5019\u9009\u7248', '\u76f4\u63a5\u53d1']);
    await ask('web', 'tag', 'Tag v2.0-rc.1', ['Tag v2.0', 'Tag v2.0-rc.1']);
    await ask('api', 'exact', '\u300c\u53d1\u5e03\u300d\u3002', ['\u53d1\u5e03', '\u53d6\u6d88']);
    await ask('web', 'negative', 'Yes is a bad idea', ['Yes', 'No']);
    await ask('api', 'negative', '\u53d1\u5e03\u4e0d\u5408\u9002', ['\u53d1\u5e03', '\u53d6\u6d88']);
    await ask('api', 'case', 'yes', ['Yes', 'No']);
    await ask('api', 'ambiguous', 'Yes', ['Yes', 'Yes!']);
    await ask('api', 'none', null, ['Yes', 'No']);
    await ask('api', 'other', 'Ask the designer', ['Yes', 'No']);
    await ask('api', 'part', 'Ship-shape comes first', ['Ship', 'Hold']);
    await ask('api', 'against', 'Do not ship', ['Ship', 'Hold']);
    await ask('api', 'both', 'Ship or hold, both are fine', ['Ship', 'Hold']);
    await act('ask_owner', { project: 'api', question: 'Rename the queue?', options: ['Yes', 'No'] });
    const { evalJs, until, press, clean } = await openBoardPage(t, b);
    assert.equal(await evalJs(`el('[data-section="you"] .card-stack').firstElementChild.textContent`), '3 have a suggestion');
    await evalJs(`el('.batch-row').click()`);
    await until(`el('#batch-dialog').open`);
    assert.deepEqual((await evalJs(rows)).sort(), [
      ['Card exact', 'api', '\u300c\u53d1\u5e03\u300d\u3002', false],
      ['Card same', 'web', 'Ship it', false],
      ['Card tag', 'web', 'Tag v2.0-rc.1', false],
    ]);
    const all = `el('#batch-all')`;
    assert.deepEqual(await evalJs(`[el('#batch-send').disabled, ${all}.checked]`), [true, false]);
    await evalJs(`${all}.click()`);
    assert.deepEqual(await evalJs(`[el('#batch-send').textContent, el('#batch-send').disabled, all('#batch-list input').every((x) => x.checked)]`), ['Answer 3', false, true]);
    await evalJs(`el('#batch-list input').click()`);
    assert.deepEqual(await evalJs(`[el('#batch-send').textContent, ${all}.checked, ${all}.indeterminate]`), ['Answer 2', false, true]);
    await press('Escape', 'Escape', 27);
    await until(`!el('#batch-dialog').open`);
    // On the page of one project only its own; a single one needs no list.
    await evalJs(`all('#plist .nav-row').find((x) => x.textContent.startsWith('web')).click()`);
    await until(`el('.batch-row')?.textContent === '2 have a suggestion'`);
    await clean();
  });

  test('matching titles still show each question and the full suggestion on a phone', { skip }, async (t) => {
    const { b, act, states } = await board(t);
    for (const key of ['one', 'two']) {
      await act('write_card', { project: 'web', key, base: null, title: 'Release', state: 'you',
        ask: `Publish report ${key}?`, suggest: 'Yes!', options: ['Yes', 'No'] });
    }
    const { evalJs, until, clean } = await openBoardPage(t, b, { width: 390, height: 844, mobile: true });
    await evalJs(`el('.batch-row').click()`);
    await until(`el('#batch-dialog').open`);
    const lines = await evalJs(`all('#batch-list label').map((row) => row.innerText)`);
    for (const key of ['one', 'two']) {
      assert.ok(lines.some((line) => line.includes(`Publish report ${key}?`) && line.includes('Yes!')), lines.join(' | '));
    }
    assert.equal(await evalJs(`el('#batch-list').scrollWidth <= el('#batch-list').clientWidth`), true);
    assert.equal(await evalJs(`all('#batch-list input:checked').length`), 0);
    await evalJs(`el('#batch-all').click(); el('#batch-send').click()`);
    await until(`${toasts}.includes('2 answered as suggested')`);
    assert.deepEqual(await states(), { one: 'waiting Yes', two: 'waiting Yes' });
    await clean();
  });

  test('the ticked ones go in one press, with one message whose Undo takes all of them back', { skip }, async (t) => {
    const { b, ask, states } = await board(t);
    for (const key of ['one', 'two', 'three', 'four', 'five']) await ask('web', key, 'Yes', ['Yes', 'No']);
    const { evalJs, until, clean } = await openBoardPage(t, b, { before: losing });
    await evalJs(`el('.batch-row').click(); el('#batch-all').click(); all('#batch-list input').at(-1).click(); el('#batch-send').click()`);
    await until(`${toasts}.includes('4 answered as suggested')`);
    assert.deepEqual(await evalJs(toasts), ['4 answered as suggested']);
    assert.equal(await evalJs(`all('[data-section="you"] .card').length`), 1);
    assert.equal(await evalJs(`el('.batch-row')`), null, 'one is left, which needs no list');
    assert.equal(Object.values(await states()).filter((x) => x === 'waiting Yes').length, 4);
    await evalJs(`el('.ds-toast-stack__item:not([data-leaving]) .ds-toast-stack__action').click()`);
    await until(`all('[data-section="you"] .card').length === 5`);
    // The cards come back at once; the pill says so when the server has them back too.
    await until(`el('#async-pill .ds-async-pill__text').textContent === '${STRINGS.en.undone}'`);
    assert.deepEqual(new Set(Object.values(await states())), new Set(['you']));
    await clean();
  });

  for (const slow of [0, 1]) {
    test(`a held response at index ${slow} does not block Undo or bring an undone reply back`, { skip }, async (t) => {
      const { b, ask, states } = await board(t);
      for (const key of ['one', 'two']) await ask('web', key, 'Yes', ['Yes', 'No']);
      const { evalJs, until, clean } = await openBoardPage(t, b, { before: `
        const send = window.fetch;
        let index = 0;
        window.undos = [];
        window.fetch = async (url, init) => {
          if (String(url).endsWith('/owner/reply/undo')) {
            const response = await send(url, init);
            window.undos.push(response.status);
            return response;
          }
          if (String(url).endsWith('/owner/reply') && index++ === ${slow}) {
            const response = await send(url, init);
            await new Promise((resolve) => { window.release = resolve; });
            return response;
          }
          return send(url, init);
        };` });
      await evalJs(`el('.batch-row').click(); el('#batch-all').click(); el('#batch-send').click()`);
      const undo = `el('.ds-toast-stack__item:not([data-leaving]) .ds-toast-stack__action')`;
      await until(`window.release && ${undo}`);
      assert.deepEqual(await evalJs(toasts), ['1 answered as suggested']);
      await evalJs(`${undo}.click()`);
      await until(`el('#async-pill .ds-async-pill__text').textContent === '${STRINGS.en.undone}'`);
      assert.deepEqual(Object.values(await states()).sort(), ['waiting Yes', 'you']);
      await evalJs('window.release()');
      await until(undo);
      assert.deepEqual(await evalJs(toasts), ['1 answered as suggested']);
      await evalJs(`${undo}.click()`);
      // The first Undo's success message may still be visible while the second request is in flight.
      await until(`window.undos.length === 2 && all('[data-section="you"] .card').length === 2 && el('#async-pill .ds-async-pill__text').textContent === '${STRINGS.en.undone}'`);
      assert.deepEqual(await evalJs('window.undos'), [200, 200]);
      assert.deepEqual(await states(), { one: 'you', two: 'you' });
      await clean();
    });
  }

  test('a card undone before the responses arrive stays out of the batch', { skip }, async (t) => {
    const { b, ask, states } = await board(t);
    for (const key of ['one', 'two']) await ask('web', key, 'Yes', ['Yes', 'No']);
    const { evalJs, until, clean } = await openBoardPage(t, b, { before: `
      const send = window.fetch;
      window.held = [];
      window.fetch = async (url, init) => {
        const response = await send(url, init);
        if (String(url).endsWith('/owner/reply')) await new Promise((resolve) => window.held.push(resolve));
        return response;
      };` });
    await evalJs(`el('.batch-row').click(); el('#batch-all').click(); el('#batch-send').click()`);
    await until('window.held.length === 2');
    await evalJs('poll()');
    await until(`all('[data-card-undo]').length === 2`);
    await evalJs(`el('[data-card-undo]').click()`);
    await until(`el('#async-pill .ds-async-pill__text').textContent === '${STRINGS.en.undone}'`);
    await evalJs('window.held.forEach((release) => release())');
    await until(`${toasts}.length`);
    assert.deepEqual(await evalJs(toasts), ['1 answered as suggested']);
    assert.deepEqual(Object.values(await states()).sort(), ['waiting Yes', 'you']);
    await clean();
  });

  test('responses arriving after the hold show expiry without offering Undo', { skip }, async (t) => {
    const { b, ask } = await board(t);
    for (const key of ['one', 'two']) await ask('web', key, 'Yes', ['Yes', 'No']);
    const { evalJs, until, clean } = await openBoardPage(t, b);
    await evalJs(`const now = Date.now(); Date.now = () => now + 16000;
      el('.batch-row').click(); el('#batch-all').click(); el('#batch-send').click()`);
    await until(`!el('[data-section="you"]')`);
    assert.deepEqual(await evalJs(toasts), []);
    await until(`el('#async-pill .ds-async-pill__text').textContent === 'Undo expired for 2.'`);
    await clean();
  });

  test('one that does not go through stays, says so, and does not hold back the others', { skip }, async (t) => {
    const { b, ask, owner, states } = await board(t);
    for (const key of ['one', 'two', 'three']) await ask('web', key, 'Yes', ['Yes', 'No']);
    const id = (await owner('GET', '/owner/state')).data.questions.find((q) => q.key === 'two').id_str;
    const { evalJs, until, clean } = await openBoardPage(t, b, { before: losing });
    await evalJs(`window.lose = (body) => body.question_id === '${id}'; el('.batch-row').click(); el('#batch-all').click(); el('#batch-send').click()`);
    await until(`${toasts}.includes('2 answered, 1 did not go through')`);
    assert.deepEqual(await evalJs(toasts), ['2 answered, 1 did not go through']);
    await until(`all('[data-section="you"] .card').length === 1`);
    const left = `el('[data-card="web/two"]')`;
    assert.equal(await evalJs(`${left}.querySelector('.reply-status').textContent`), STRINGS.en.batchNotSent);
    assert.equal(await evalJs(`all('[data-card="web/two"] .decision-box :is(button, textarea)').some((x) => x.disabled)`), false);
    assert.deepEqual(await states(), { one: 'waiting Yes', two: 'you', three: 'waiting Yes' });
    // Its words stay through a refresh and go once it is answered.
    await evalJs(`poll()`);
    assert.equal(await evalJs(`${left}.querySelector('.reply-status').textContent`), STRINGS.en.batchNotSent);
    await evalJs(`window.lose = () => false; ${left}.querySelector('.opt-btn').click()`);
    await until(`!el('[data-section="you"]')`);
    assert.equal((await states()).two, 'waiting Yes');
    await clean();
  });

  test('when none goes through all stay, and an Undo that half fails says how many', { skip }, async (t) => {
    const { b, ask, states } = await board(t);
    for (const key of ['one', 'two', 'three']) await ask('web', key, 'Yes', ['Yes', 'No']);
    const { evalJs, until, clean } = await openBoardPage(t, b, { before: losing });
    const go = `el('.batch-row').click(); el('#batch-all').click(); el('#batch-send').click()`;
    const pill = `el('#async-pill .ds-async-pill__text').textContent`;
    await evalJs(`window.lose = () => true; ${go}`);
    await until(`${pill} === '${STRINGS.en.batchNone}'`);
    // The open one says so by its buttons, a folded one on its head.
    assert.deepEqual([await evalJs(toasts), await evalJs(`all('[data-section="you"] :is(.reply-status, .card-unsent)').filter((x) => x.checkVisibility() && x.textContent).map((x) => x.textContent)`)], [[], Array(3).fill(STRINGS.en.batchNotSent)]);
    assert.deepEqual(new Set(Object.values(await states())), new Set(['you']));

    await evalJs(`window.lose = () => false; ${go}`);
    await until(`${toasts}.includes('3 answered as suggested')`);
    await evalJs(`(() => {
      const send = window.fetch;
      let lost = false;
      window.fetch = (url, init) => {
        if (lost || !String(url).endsWith('/owner/reply/undo')) return send(url, init);
        lost = true;
        return Promise.reject(new TypeError('offline'));
      };
      el('.ds-toast-stack__item:not([data-leaving]) .ds-toast-stack__action').click();
    })()`);
    await until(`${pill} === '2 undone, 1 could not be undone'`);
    await until(`all('[data-section="you"] .card').length === 2 && all('[data-section="waiting"] .card').length === 1`);
    assert.deepEqual(Object.values(await states()).sort(), ['waiting Yes', 'you', 'you']);
    await clean();
  });

  test('a question that changed meanwhile keeps its new words and says so', { skip }, async (t) => {
    const { b, act, ask, states } = await board(t);
    for (const key of ['one', 'two']) await ask('web', key, 'Yes', ['Yes', 'No']);
    const { evalJs, until, clean } = await openBoardPage(t, b);
    await evalJs(`el('.batch-row').click(); el('#batch-all').click()`);
    const { card } = await act('read_card', { project: 'web', key: 'two' });
    await act('write_card', { project: 'web', key: 'two', base: card.write_base, title: 'Card two', state: 'you', ask: 'Really?', suggest: 'No', options: ['Yes', 'No'] });
    await evalJs(`el('#batch-send').click()`);
    await until(`el('[data-card="web/two"] .ask-text')?.textContent === 'Really?' && el('[data-card="web/two"] .reply-status').textContent`);
    assert.equal(await evalJs(`el('[data-card="web/two"] .reply-status').textContent`), STRINGS.en.questionSuperseded);
    assert.deepEqual(await states(), { one: 'waiting Yes', two: 'you' });
    await clean();
  });
});

test('a cut batch receipt keeps the draft and does not hide an unanswered question', { skip }, async (t) => {
  const { b, ask } = await board(t);
  for (const key of ['one', 'two']) await ask('web', key, 'Yes', ['Yes', 'No']);
  const { evalJs, until, clean } = await openBoardPage(t, b);
  await evalJs(`window.real = fetch; window.sent = 0; window.reads = 0;
    window.fetch = (url, init) => {
      if (url === '/owner/reply') { sent++; return Promise.resolve(new Response('{"ok":')); }
      if (url.startsWith('/owner/state')) reads++;
      return real(url, init);
    };
    const box = el('textarea[data-qkey]');
    box.value = 'My notes'; box.dispatchEvent(new Event('input'));
    el('.batch-row').click(); el('#batch-all').click(); el('#batch-send').click()`);
  await until("reads && all('[data-section=\"you\"] .card').length === 2 && el('.decision-box textarea')");
  assert.deepEqual(await evalJs(`[sent, all('textarea[data-qkey]').some(x => x.value === 'My notes'), ${toasts}.length]`), [2, true, 0]);
  await clean();
});

test('two independent questions about one card have distinct Undo labels', { skip }, async (t) => {
  const { b, act, owner } = await board(t);
  await act('write_card', { project: 'web', key: 'event', title: 'Event', state: 'doing', base: null });
  const prompts = ['Change dates?', 'Change rooms?'];
  for (const question of prompts) await act('ask_owner', { project: 'web', key: 'event', question, options: ['Yes', 'No'] });
  const { evalJs, until, resize, clean } = await openBoardPage(t, b);
  const stack = '.ds-toast-stack__item:not([data-leaving])';
  for (const prompt of prompts) await evalJs(`unfold('[data-question="' + all('[data-question]').find(x => x.textContent.includes('${prompt}')).dataset.question + '"]').querySelector('.opt-btn').click()`);
  await until(`all('${stack} button').length === 2`);
  for (const width of [390, 1280]) {
    await resize(width, 844);
    await until("!el('.ds-toast-stack').getAnimations({ subtree: true }).length");
    const rows = await evalJs(`all('${stack}').map(el => ({
      title: el.innerText, name: el.querySelector('button').getAttribute('aria-label'),
      box: el.getBoundingClientRect().toJSON(), overflow: el.scrollWidth - el.clientWidth }))`);
    for (const prompt of prompts) assert.ok(rows.some((x) => x.title.includes(prompt) && x.name.includes(prompt)));
    assert.ok(rows.every(({ box, overflow }) => box.left >= 0 && box.right <= width && overflow <= 0));
    assert.ok(rows[0].box.bottom <= rows[1].box.top);
  }
  await evalJs(`const sendUndo = fetch;
    window.fetch = async (...args) => {
      const response = await sendUndo(...args);
      if (args[0] === '/owner/reply/undo') window.takenBack = response.ok;
      return response;
    };
    all('${stack} button').find(b => b.getAttribute('aria-label').includes('Change dates?')).click()`);
  await until('window.takenBack');
  await until("el('[data-question] .ask-text')?.textContent.includes('Change dates?')");
  await until("!el('[data-question] .decision-box button:disabled')");
  assert.deepEqual((await owner('GET', '/owner/state')).data.questions.map(q => q.body), [prompts[0]]);
  await clean();
});

test('an English full stop or single quotes decorate a recommendation without changing numeric options', { skip }, async (t) => {
  const { b, ask, states } = await board(t);
  await ask('web', 'period', 'Ship it.', ['Ship it', 'Wait']);
  await ask('web', 'quotes', "'Yes'", ['Yes', 'No']);
  await ask('web', 'decimal', '.50', ['50', '100']);
  await ask('web', 'number', '10.', ['10', '20']);
  await ask('web', 'percent', '10%', ['10', '20']);
  await ask('web', 'negative', '-10', ['10', '20']);
  const { evalJs, until, clean } = await openBoardPage(t, b);
  await evalJs("el('.batch-row').click()");
  assert.deepEqual(await evalJs(`${rows}.map(row => row[2]).sort()`), ["'Yes'", 'Ship it.']);
  await evalJs("el('#batch-all').click(); el('#batch-send').click()");
  await until(`${toasts}.includes('2 answered as suggested')`);
  const saved = await states();
  assert.equal(saved.period, 'waiting Ship it');
  assert.equal(saved.quotes, 'waiting Yes');
  await clean();
});

for (const change of ['title', 'undo', 'independent undo']) {
  test(`only stale replies with a version are refused after ${change}`, async (t) => {
    const { b, act, ask, owner } = await board(t);
    if (change === 'independent undo') {
      await act('ask_owner', { project: 'web', question: 'Ready?' });
      await setNextSeq(b.pool, 'messages', '9007199254740993');
    } else await ask('web', 'one', 'Yes', ['Yes', 'No']);
    const read = async () => (await owner('GET', '/owner/state')).data.questions[0];
    const q = await read();
    const reply = (version) => owner('POST', '/owner/reply', {
      question_id: q.id_str, text: 'No', undo_window_ms: 15000, question_version: version,
    });
    if (change === 'title') {
      const { card } = await act('read_card', { project: 'web', key: 'one' });
      await act('write_card', { project: 'web', key: 'one', state: 'you', title: 'Revised', base: card.write_base });
    } else {
      const old = await reply(q.question_version);
      assert.equal(old.status, 200);
      assert.equal((await owner('POST', '/owner/reply/undo', { reply_id: old.data.reply_id_str })).status, 200);
    }
    const stale = await reply(q.question_version);
    assert.equal(stale.status, 409);
    assert.equal(stale.data.error, 'question_superseded');
    assert.equal((await reply((await read()).question_version)).status, 200);
  });
}

test('a refreshed batch drops changed selections only', { skip }, async (t) => {
  const { b, ask, act, owner } = await board(t);
  for (const key of ['one', 'two', 'three', 'four']) await ask('web', key, 'Yes', ['Yes', 'No']);
  const { evalJs, clean } = await openBoardPage(t, b);
  const field = `el('[data-card="web/four"] textarea')`;
  await evalJs(`unfold('[data-card="web/four"]'); ${field}.value = 'Hold this'; ${field}.dispatchEvent(new Event('input'))`);
  await evalJs("el('.batch-row').click(); el('#batch-all').click()");
  const four = (await act('read_card', { project: 'web', key: 'four' })).card;
  await act('write_card', { project: 'web', key: 'four', ask: 'New wording?', base: four.write_base });
  const { card } = await act('read_card', { project: 'web', key: 'one' });
  await act('write_card', { project: 'web', key: 'one', state: 'you', title: 'Revised', base: card.write_base });
  const q = (await owner('GET', '/owner/state')).data.questions.find(q => q.key === 'two');
  const r = await owner('POST', '/owner/reply', { question_id: q.id_str, option: 'No', undo_window_ms: 15000 });
  await owner('POST', '/owner/reply/undo', { reply_id: r.data.reply_id_str });
  await evalJs('poll()');
  assert.deepEqual((await evalJs(rows)).map(([title,,, checked]) => [title, checked]).sort(),
    [['Card four', false], ['Card three', true], ['Card two', false], ['Revised', false]]);
  assert.equal(await evalJs(`${field}.value`), '');
  assert.match(await evalJs(`${field}.form.querySelector('.reply-status').textContent`), /Hold this/);
  await clean();
});

test('a stale typed reply stays in a notice after a title change', { skip }, async (t) => {
  const { b, act, ask, states } = await board(t);
  await ask('web', 'one', 'Yes', ['Yes', 'No']);
  const { evalJs, until, clean } = await openBoardPage(t, b);
  await evalJs(`el('.reply-form textarea').value = 'Check again';
    el('.reply-form textarea').dispatchEvent(new Event('input'))`);
  const { card } = await act('read_card', { project: 'web', key: 'one' });
  await act('write_card', { project: 'web', key: 'one', state: 'you', title: 'Revised', base: card.write_base });
  await evalJs("el('.reply-form button').click()");
  await until("el('.card-title').textContent === 'Revised'");
  assert.equal((await states()).one, 'you');
  assert.equal(await evalJs("el('.reply-form textarea:enabled').value"), '');
  assert.match(await evalJs("el('.reply-status').textContent"), /Check again/);
  await clean();
});

test('a failed independent Undo can retry the same held reply', { skip }, async (t) => {
  const { b, act, owner } = await board(t);
  await act('ask_owner', { project: 'web', question: 'Proceed?', options: ['Yes', 'No'] });
  const { evalJs, until, clean } = await openBoardPage(t, b);
  const undo = "el('.ds-toast-stack__item:not([data-leaving]) .ds-toast-stack__action')";
  await evalJs("el('[data-question] .opt-btn').click()");
  await until(undo);
  const [saved] = (await owner('GET', '/owner/state')).data.answered;
  await evalJs(`window.tried = []; const send = fetch;
    window.fetch = (url, init) => {
      if (url === '/owner/reply/undo') {
        tried.push(JSON.parse(init.body).reply_id);
        if (tried.length === 1) return Promise.reject(new TypeError('offline'));
      }
      return send(url, init);
    };
    window.firstUndo = ${undo}; firstUndo.click()`);
  await until(`${undo} && ${undo} !== firstUndo`);
  assert.equal((await owner('GET', '/owner/state')).data.answered[0].hold_until, saved.hold_until);
  await evalJs(`${undo}.click()`);
  await until("tried.length === 2 && el('[data-question] .opt-btn:enabled') && el('#async-pill').textContent.includes('Undone')");
  assert.deepEqual(await evalJs('tried'), [saved.reply_id_str, saved.reply_id_str]);
  assert.equal((await owner('GET', '/owner/state')).data.questions.length, 1);
  await clean();
});

for (const lost of [1, 2]) {
  test(`reconcile ${lost} lost batch receipts and a lost Undo receipt`, { skip }, async t => {
    const { b, ask, states } = await board(t);
    for (const key of ['one', 'two']) await ask('web', key, 'Yes', ['Yes', 'No']);
    const { evalJs, until } = await openBoardPage(t, b);
    await evalJs(`const send = fetch;
      let lose = ${lost}, undo = 1;
      window.fetch = async (url, init) => {
        const r = await send(url, init);
        if ((url === '/owner/reply' && lose-- > 0) || (url === '/owner/reply/undo' && undo-- > 0)) throw new TypeError('lost');
        return r;
      };
      el('.batch-row').click(); el('#batch-all').click(); el('#batch-send').click()`);
    await until(`${toasts}.includes('2 answered as suggested')`);
    await evalJs("el('.ds-toast-stack__item:not([data-leaving]) button').click()");
    await until("el('#async-pill .ds-async-pill__text').textContent === 'Undone'");
    assert.deepEqual(await states(), { one: 'you', two: 'you' });
  });
}

for (const action of ['answer', 'undo']) {
  test(`a manual refresh supersedes the batch ${action} check`, { skip }, async t => {
    const { b, ask, states } = await board(t);
    for (const key of ['one', 'two']) await ask('web', key, 'Yes', ['Yes', 'No']);
    const { evalJs, until, press, clean } = await openBoardPage(t, b);
    const undo = "el('.ds-toast-stack__item:not([data-leaving]) button').click()";
    await evalJs(`const send = fetch, reads = [];
      let lost = false;
      window.fetch = async (url, init) => {
        const r = await send(url, init);
        if (!lost && url === '${action === 'answer' ? '/owner/reply' : '/owner/reply/undo'}') {
          lost = true;
          throw new TypeError('lost');
        }
        if (lost && reads.length < 2 && url.startsWith('/owner/state')) {
          const data = await r.json();
          await new Promise(resolve => reads.push(resolve));
          return Response.json(data);
        }
        return r;
      };
      el('.batch-row').click(); el('#batch-all').click(); el('#batch-send').click()`);
    if (action === 'undo') {
      await until(`${toasts}.includes('2 answered as suggested')`);
      await evalJs(undo);
    }
    await until('reads.length === 1');
    await press('r', 'KeyR', 82);
    await until('reads.length === 2');
    await evalJs('reads[0](); new Promise(requestAnimationFrame)');
    await evalJs('reads[1](); new Promise(requestAnimationFrame)');
    if (action === 'answer') {
      // One frame can pass before the winning read is parsed and the batch is confirmed.
      await until(`${toasts}.includes('2 answered as suggested')`);
      assert.deepEqual(await evalJs(toasts), ['2 answered as suggested']);
      await evalJs(undo);
    }
    await until("el('#async-pill .ds-async-pill__text').textContent === 'Undone'");
    assert.deepEqual(await states(), { one: 'you', two: 'you' });
    await clean();
  });
}

test('a batch check judges the board now on the page, not the one read before a slow audit', { skip }, async t => {
  const { b, ask, owner } = await board(t);
  for (const key of ['one', 'two']) await ask('web', key, 'Yes', ['Yes', 'No']);
  const { evalJs, until, press, clean } = await openBoardPage(t, b);
  await evalJs(`const send = fetch;
    let lost, reads = 0;
    window.fetch = async (url, init) => {
      const r = await send(url, init);
      if (!lost && url === '/owner/reply') { lost = JSON.parse(init.body).question_id; throw new TypeError('lost'); }
      if (url.startsWith('/owner/audit')) await new Promise(resolve => window.audit = resolve);
      if (url.startsWith('/owner/state')) setTimeout(() => reads++, 100);
      return r;
    };
    el('.batch-row').click(); el('#batch-all').click(); el('#batch-send').click()`);
  await until('window.audit && reads === 1');
  const lost = await evalJs('lost');
  const { reply_id_str } = (await owner('GET', '/owner/state')).data.answered.find(q => q.id_str === lost);
  assert.equal((await owner('POST', '/owner/reply/undo', { reply_id: reply_id_str })).status, 200);
  await press('r', 'KeyR', 82);
  await until('reads === 2');
  await evalJs('audit()');
  await until("all('.decision-box .opt-btn:first-child:enabled').length === 1");
  assert.equal((await owner('GET', '/owner/state')).data.questions.length, 1);
  await clean();
});

for (const source of ['reply', 'peer']) {
  test(`signing out clears both drafts when expiry comes from a ${source}`, { skip }, async t => {
    const { b, ask } = await board(t);
    await ask('web', 'one', 'Yes', ['Yes', 'No']);
    const { evalJs, until, clean } = await openBoardPage(t, b, { before: "if (self === top) localStorage.setItem('wb-project', 'web')" });
    await evalJs(`el('.todo-add input').value = 'Next item';
      const box = el('.reply-form textarea');
      box.value = 'My reply'; box.dispatchEvent(new Event('input'));
      window.fetch = () => new Promise(resolve => window.expire = () => resolve(Response.json({}, { status: 401 })));
      el('.reply-form button').click(); el('#logout-side').click()`);
    if (source === 'peer') {
      await evalJs(`const key = 'wb-session', oldValue = localStorage.getItem(key);
        localStorage.setItem(key, '');
        dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue: '', storageArea: localStorage }))`);
    }
    await evalJs('expire()');
    await until("el('.sign-in-box')");
    assert.deepEqual(await evalJs("[sessionStorage.getItem('wb-reply-drafts'), el('#todo-recovery')]"), [null, null]);
    await clean();
  });
}

test('simultaneous batches with repeated titles identify each question', { skip }, async t => {
  const { b, act } = await board(t);
  const prompts = ['Move tables?', 'Book chairs?', 'Send maps?', 'Order lunch?'];
  for (const [i, ask] of prompts.entries()) {
    await act('write_card', { project: 'web', key: 'item' + i, base: null, title: 'Event',
      state: 'you', ask, suggest: 'Yes', options: ['Yes', 'No'] });
  }
  const { evalJs, until } = await openBoardPage(t, b);
  for (const count of [1, 2]) {
    await evalJs(`el('.batch-row').click();
      all('#batch-list input').slice(0, 2).forEach(box => box.click());
      el('#batch-send').click()`);
    await until(`${toasts}.filter(x => x === '2 answered as suggested').length === ${count}`);
  }
  const names = await evalJs(`all('.ds-toast-stack__item:not([data-leaving])').map(item =>
    [item.querySelector('.undo-about').textContent, item.querySelector('button').getAttribute('aria-label')])`);
  for (const [i, prompt] of prompts.entries()) {
    assert.ok(names[Math.floor(i / 2)].every(name => name.includes(prompt)), prompt);
  }
});

for (const attempt of ['stale', 'missing', 'after undo']) {
  test(`linked independent answer with ${attempt} version requires review`, async t => {
    const { b, act } = await board(t);
    const owner = await b.owner({ raw: true });
    const input = { project: 'web', key: 'order' };
    const { card } = await act('write_card', { ...input, title: 'Order one', state: 'doing', base: null });
    await act('ask_owner', { ...input, question: 'Approve?', options: ['Yes', 'No'] });
    const read = async () => (await owner('GET', '/owner/state')).data.questions[0];
    const q = await read();
    const answer = question_version => owner('POST', '/owner/reply', {
      question_id: q.id_str, option: 'Yes', question_version, undo_window_ms: 15000,
    });
    if (attempt === 'after undo') {
      const saved = await answer(q.question_version);
      assert.equal(saved.status, 200);
      assert.equal((await owner('POST', '/owner/reply/undo', { reply_id: saved.data.reply_id_str })).status, 200);
    } else {
      await act('write_card', { ...input, title: 'Order ten', base: card.write_base });
    }
    const result = await answer(attempt === 'missing' ? undefined : q.question_version);
    assert.equal(result.status, 409);
    assert.equal(result.data.error, attempt === 'missing' ? 'question_version_required' : 'question_superseded');
    assert.match(result.data.message, /refresh/i);
    assert.equal((await answer((await read()).question_version)).status, 200);
    assert.equal((await act('read_card', input)).card.state, 'doing');
  });
}

test('legacy admin replies still accept a linked question without the new version', async t => {
  const { b, act } = await board(t);
  const input = { project: 'web', key: 'meeting' };
  await act('write_card', { ...input, title: 'Plan meeting', state: 'doing', base: null });
  const { question } = await act('ask_owner', { ...input, question: 'Ready?' });
  assert.equal((await b.admin('POST', '/admin/reply', { question_id: question.id_str, text: 'Yes' })).status, 200);
});

test('a linked question refreshes its changed card title and keeps the typed answer', { skip }, async t => {
  const { b, act, owner } = await board(t);
  const input = { project: 'web', key: 'order' };
  const { card } = await act('write_card', { ...input, title: 'One item', state: 'doing', base: null });
  await act('ask_owner', { ...input, question: 'Approve?' });
  const { evalJs, until } = await openBoardPage(t, b);
  await evalJs(`const box = el('[data-question] textarea'); box.value = 'Keep this'; box.dispatchEvent(new Event('input'))`);
  await act('write_card', { ...input, title: 'Ten items', base: card.write_base });
  await evalJs("el('[data-question] .reply-form button').click()");
  await until("el('[data-question] .card-title')?.textContent.includes('Ten items')");
  assert.equal(await evalJs("el('[data-question] textarea:enabled').value"), '');
  assert.match(await evalJs("el('[data-question] .reply-status').textContent"), /Keep this/);
  assert.equal((await owner('GET', '/owner/state')).data.questions.length, 1);
  await evalJs("el('[data-question] textarea').value = 'New answer'; el('[data-question] .reply-form button').click()");
  await until("el('.ds-toast-stack__action')");
  assert.equal((await owner('GET', '/owner/state')).data.answered[0].reply, 'New answer');
});

for (const refreshFirst of [false, true]) {
  test(`late batch rejection never fills a rewritten question (refresh first: ${refreshFirst})`, { skip }, async t => {
    const { b, act, ask, states } = await board(t);
    for (const key of ['one', 'two']) await ask('web', key, 'Yes', ['Yes', 'No']);
    const { evalJs, until, clean } = await openBoardPage(t, b);
    const box = `el('[data-card="web/two"] textarea')`;
    const note = `el('[data-card="web/two"] .reply-status')`;
    const type = value => evalJs(`${box}.value = '${value}'; ${box}.dispatchEvent(new Event('input'))`);
    const rewrite = async ask => {
      const { card } = await act('read_card', { project: 'web', key: 'two' });
      await act('write_card', { project: 'web', key: 'two', base: card.write_base, ask });
    };
    await evalJs(`unfold('[data-card="web/two"]')`);
    await type('First draft');
    await evalJs(`const send = fetch;
      window.fetch = async (url, init) => {
        const r = await send(url, init);
        if (url === '/owner/reply' && r.status === 409) await new Promise(resolve => window.release = resolve);
        if (url.startsWith('/owner/state') && window.released) window.checked = true;
        return r;
      };
      el('.batch-row').click(); el('#batch-all').click()`);
    await rewrite('Second question?');
    await evalJs("el('#batch-send').click()");
    await until('window.release');
    await evalJs('poll()');
    await type('Second draft');
    await rewrite('Third question?');
    if (refreshFirst) await evalJs('poll()');
    await evalJs('window.released = true; release()');
    await until(`window.checked && el('[data-card="web/two"] .ask-text').textContent === 'Third question?'`);
    assert.equal(await evalJs(`${box}.value`), '');
    for (const draft of ['First draft', 'Second draft']) assert.ok((await evalJs(`${note}.textContent`)).includes(draft));
    await evalJs(`${box}.form.requestSubmit()`);
    assert.equal((await states()).two, 'you');
    await clean();
  });
}

test('earlier text stays copyable across refresh and rewrite until dismissed or answered', { skip }, async t => {
  const { b, act, ask } = await board(t);
  await ask('web', 'one', 'Yes', ['Yes', 'No']);
  const { evalJs, until, clean } = await openBoardPage(t, b);
  const rewrite = async ask => {
    const { card } = await act('read_card', { project: 'web', key: 'one' });
    await act('write_card', { project: 'web', key: 'one', base: card.write_base, ask });
    await evalJs('poll()');
  };
  const type = () => evalJs(`el('.reply-form textarea').value = 'Old words';
    el('.reply-form textarea').dispatchEvent(new Event('input'))`);
  const note = "el('.reply-status')";
  await type();
  await rewrite('New question?');
  await evalJs('poll()');
  await rewrite('Another question?');
  assert.equal(await evalJs("el('.reply-form textarea').value"), '');
  assert.match(await evalJs(`${note}.textContent`), /Old words/);
  await evalJs(`${note}.querySelector('button').click()`);
  await evalJs('poll()');
  assert.doesNotMatch(await evalJs(`${note}.textContent`), /Old words/);
  await type();
  await rewrite('Last question?');
  assert.match(await evalJs(`${note}.textContent`), /Old words/);
  await evalJs("el('.opt-btn').click()");
  await until("el('.ds-toast-stack__action')");
  assert.equal(await evalJs("JSON.stringify(sessionStorage).includes('Old words')"), false);
  await clean();
});

test('the next question on a card does not show what was written for the last one', { skip }, async t => {
  const { b, act, ask, owner } = await board(t);
  await ask('web', 'one', 'Yes', ['Yes', 'No']);
  const { evalJs, until, clean } = await openBoardPage(t, b);
  await evalJs(`el('.reply-form textarea').value = 'Room A only';
    el('.reply-form textarea').dispatchEvent(new Event('input'))`);
  const [q] = (await owner('GET', '/owner/state')).data.questions;
  assert.equal((await owner('POST', '/owner/reply', { question_id: q.id_str, text: 'Room B' })).status, 200);
  await evalJs('poll()');
  await until("!el('.reply-form')");
  const { card } = await act('read_card', { project: 'web', key: 'one' });
  await act('write_card', { project: 'web', key: 'one', base: card.write_base, state: 'you', ask: 'What is the budget?' });
  await evalJs('poll()');
  await until("el('.ask-text')?.textContent === 'What is the budget?'");
  assert.equal(await evalJs("el('.reply-form textarea').value"), '');
  assert.equal(await evalJs("el('.reply-status').textContent"), '');
  await clean();
});

test('a signed-out tab keeps unsent words when another tab expires, and drops them when it signs out', { skip }, async t => {
  const { b, ask } = await board(t);
  await ask('web', 'one', 'Yes', ['Yes', 'No']);
  const { evalJs, until, clean } = await openBoardPage(t, b);
  await evalJs(`el('.reply-form textarea').value = 'Old words';
    el('.reply-form textarea').dispatchEvent(new Event('input'));
    el('#compose-text').value = 'Old task';
    window.peer = newValue => {
      const key = 'wb-session', oldValue = localStorage.getItem(key);
      if (newValue === null) localStorage.removeItem(key); else localStorage.setItem(key, newValue);
      dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue, storageArea: localStorage }));
    };
    window.fetch = async () => new Response('{}', { status: 401 });
    poll()`);
  await until("el('.sign-in-box')");
  const kept = "[JSON.stringify(sessionStorage).includes('Old words'), Boolean(el('#task-recovery'))]";
  assert.deepEqual(await evalJs(kept), [true, true]);
  // The other tab's expiry can arrive after this tab's own.
  for (const value of ['', 'another session', '']) {
    await evalJs(`peer('${value}')`);
    assert.deepEqual(await evalJs(kept), [true, true], value);
  }
  await evalJs('peer(null)');
  assert.deepEqual(await evalJs(kept), [false, false]);
  await clean();
});

test('batch number contract records only four unsigned 32-bit values without rejecting the reply', async t => {
  const { act, owner } = await board(t);
  for (const n of ['4294967295', '4294967296']) {
    const { question } = await act('ask_owner', { project: 'web', question: 'Proceed?' });
    const batch_id_str = `1-0-${n}-3`;
    const result = await owner('POST', '/owner/reply', { question_id: question.id_str, text: 'Yes', batch_id_str });
    assert.equal(result.status, 200);
    const audit = (await owner('GET', '/owner/audit')).data.entries.find(e => e.target === `reply:${result.data.reply_id_str}`);
    assert.equal(audit.detail.batch_id_str, n === '4294967295' ? batch_id_str : undefined);
  }
});

for (const kind of ['card decision', 'independent question']) {
  test(`raw owner reply requires a version for ${kind}`, async t => {
    const { b, act, ask } = await board(t);
    if (kind === 'card decision') await ask('web', 'one', 'Yes', ['Yes', 'No']);
    else await act('ask_owner', { project: 'web', question: 'Proceed?' });
    const raw = await b.owner({ raw: true });
    const [q] = (await raw('GET', '/owner/state')).data.questions;
    const reply = await raw('POST', '/owner/reply', { question_id: q.id_str, text: 'Yes' });
    assert.equal(reply.status, 409);
    assert.equal(reply.data.error, 'question_version_required');
    assert.match(reply.data.message, /refresh/i);
    assert.equal((await raw('GET', '/owner/state')).data.questions[0].id_str, q.id_str);
  });
}

// The board saves the first reply, or never gets it, and the page hears nothing back.
const cutFirstReply = (arrives) => `
  if (self === top) {
    const real = window.fetch;
    window.fetch = async (url, init) => {
      if (url !== '/owner/reply' || sessionStorage.getItem('cut')) return real(url, init);
      sessionStorage.setItem('cut', '1');
      ${arrives ? 'await real(url, init);' : ''}
      window.cut = true;
      return new Promise((resolve) => { window.fail = () => resolve(new Response('', { status: 502 })); });
    };
  }`;

async function loneQuestion(t, { arrives = true } = {}) {
  const ctx = await board(t);
  await ctx.act('write_card', { project: 'web', key: 'other', title: 'Other work', state: 'doing', base: null });
  await ctx.act('ask_owner', { project: 'web', question: 'Move the date?', options: ['Yes', 'No'] });
  const page = await openBoardPage(t, ctx.b, { before: cutFirstReply(arrives) });
  const read = async () => (await ctx.owner('GET', '/owner/state')).data;
  return { ...ctx, ...page, read };
}

const typeAndSend = `(() => { const box = el('[data-question] textarea'); box.value = 'Move it'; box.dispatchEvent(new Event('input'));
  el('[data-question] .reply-form button').click(); })()`;
const undoButton = `el('.ds-toast-stack__item:not([data-leaving]) .ds-toast-stack__action')`;

for (const reload of [true, false]) {
  test(`a reply saved without an answer ${reload ? 'and a reload ' : ''}can still be undone, and is not sent twice`, { skip }, async (t) => {
    const { evalJs, until, send, read, clean } = await loneQuestion(t);
    await evalJs(typeAndSend);
    await until('window.cut');
    if (reload) await send('Page.reload');
    else await evalJs('window.fail()');
    await until(`window.cut !== ${reload} && ${undoButton}`);
    assert.deepEqual(await evalJs(toasts), [STRINGS.en.repliedText]);
    assert.equal(await evalJs(`el('[data-question]')`), null, 'no box left to send the words from again');
    assert.deepEqual((await read()).answered.map((q) => q.reply), ['Move it']);
    assert.deepEqual(await evalJs(`[sessionStorage.getItem('wb-reply-drafts'), sessionStorage.getItem('wb-reply-presses')]`), [null, null]);
    await evalJs(`${undoButton}.click()`);
    await until(`el('#async-pill .ds-async-pill__text').textContent === '${STRINGS.en.undone}' && el('[data-question] textarea')`);
    assert.equal((await read()).questions.length, 1);
    await clean();
  });
}

test('an answer from another page is never claimed by a reply that did not arrive', { skip }, async (t) => {
  const { evalJs, until, send, owner, read, clean } = await loneQuestion(t, { arrives: false });
  await evalJs(typeAndSend);
  await until('window.cut');
  const { id_str } = (await read()).questions[0];
  assert.equal((await owner('POST', '/owner/reply', { question_id: id_str, text: 'Move it', undo_window_ms: 15000 })).status, 200);
  await send('Page.reload');
  await until(`!window.cut && el('.focus-col .sec') && sessionStorage.getItem('wb-reply-presses') === null`);
  assert.deepEqual(await evalJs(toasts), []);
  assert.equal((await read()).answered.length, 1);
  await clean();
});

test('signing out forgets a reply still unheard of', { skip }, async (t) => {
  const { evalJs, until, clean } = await loneQuestion(t, { arrives: false });
  await evalJs(typeAndSend);
  await until('window.cut');
  await evalJs('window.fail()');
  await until(`el('[data-question] textarea')?.disabled === false`);
  assert.notEqual(await evalJs(`sessionStorage.getItem('wb-reply-presses')`), null);
  await evalJs(`el('#logout-side').click()`);
  await until("el('.sign-in-box')");
  assert.equal(await evalJs(`sessionStorage.getItem('wb-reply-presses')`), null);
  await clean();
});

test('two batches that share title and question are told apart by what each one chose', { skip }, async (t) => {
  const { b, act } = await board(t);
  for (const n of [1, 2, 3, 4]) {
    await act('write_card', { project: 'web', key: `slot-${n}`, base: null, title: 'Booking', state: 'you',
      ask: 'Which slot?', suggest: `Slot ${n}`, options: [`Slot ${n}`, 'None'] });
  }
  const { evalJs, until, resize, clean } = await openBoardPage(t, b);
  const stack = '.ds-toast-stack__item:not([data-leaving])';
  for (const [n, picked] of [[1, ['Slot 1', 'Slot 2']], [2, ['Slot 3', 'Slot 4']]]) {
    await evalJs(`el('.batch-row').click();
      for (const row of all('#batch-list label')) if (${JSON.stringify(picked)}.includes(row.querySelector('.batch-pick').textContent)) row.querySelector('input').click();
      el('#batch-send').click()`);
    await until(`all('${stack} button').length === ${n}`);
  }
  for (const width of [390, 1280]) {
    await resize(width, 844);
    await until("!el('.ds-toast-stack').getAnimations({ subtree: true }).length");
    const rows = await evalJs(`all('${stack}').map((x) => ({ text: x.querySelector('.undo-about').textContent,
      shown: x.querySelector('.undo-about').checkVisibility(), name: x.querySelector('button').getAttribute('aria-label'), box: x.getBoundingClientRect().toJSON(), overflow: x.scrollWidth - x.clientWidth }))`);
    for (const picked of [['Slot 1', 'Slot 2'], ['Slot 3', 'Slot 4']]) {
      const [row, ...more] = rows.filter((x) => picked.every((slot) => x.text.includes(slot)));
      assert.equal(more.length, 0, JSON.stringify(rows));
      assert.ok(row && /^Slot \d, Slot \d/.test(row.text), JSON.stringify(rows));
      assert.ok(row.name.includes(row.text), row.name);
    }
    assert.ok(rows.every(({ shown, box, overflow }) => shown && box.left >= 0 && box.right <= width && overflow <= 0), JSON.stringify(rows));
  }
  await clean();
});
