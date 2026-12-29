import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { STRINGS } from '../public/i18n.js';
import { findChrome, openBoardPage } from './chrome.js';
import { startBoard } from './helpers.js';

const skip = findChrome() ? false : 'Chrome not found';
const { en, zh } = STRINGS;
const OPTIONS = [en.welcomeTour, en.welcomeCustomize];
const WELCOME = { project: 'general', key: 'welcome-bot', base: null, state: 'you', title: en.welcomeTitle, ask: en.welcomeAsk, options: OPTIONS };
const CARD = '[data-card="general/welcome-bot"]';
const CHINESE = `Object.defineProperty(navigator, 'language', { value: 'zh-CN' });`;

async function firstCard(t) {
  const b = await startBoard({ BOARD_TZ: 'UTC' });
  t.after(() => b.close());
  await b.project('general');
  const token = await b.addAgent('bot', { permissions: { v: 1, projects: ['general'], actions: '*' } });
  assert.equal((await b.act(token, 'write_card', WELCOME)).data.status, 'adopted');
  const owner = await b.owner();
  const state = async () => (await owner('GET', '/owner/state')).data;
  // Answers without an undo hold, so a test can go straight on.
  const reply = async (match, answer) => {
    const q = (await state()).questions.find(match);
    assert.equal((await owner('POST', '/owner/reply', { question_id: q.id_str, ...answer })).status, 200);
  };
  return { b, token, owner, state, reply };
}

const openCard = async (page, sel = CARD) => {
  await page.until(`el('${sel} .card-top')`);
  await page.evalJs(`el('${sel}').classList.contains('open') || el('${sel} .card-top').click()`);
};
const lastAnswer = async (page, sel = CARD) => {
  await openCard(page, sel);
  return page.evalJs(`el('${sel} .last-ans').textContent`);
};
const view = (page, index) => page.evalJs(`all('#vlist .nav-row')[${index}].click()`);
// What the inbox says about each answered question, newest first.
const answered = async (page) => {
  await view(page, 1);
  await page.until(`el('.q-reply')`);
  return page.evalJs(`all('.q-item').filter((row) => row.querySelector('.q-reply'))
    .map((row) => [row.querySelector('.q-body').textContent, row.querySelector('.q-reply').textContent])`);
};
const toast = async (page) => {
  await page.until(`el('.ds-toast-stack__msg')`);
  return page.evalJs(`[el('.ds-toast-stack__msg').textContent, el('.undo-about').textContent,
    el('.ds-toast-stack__msg').closest('li, [data-visible], .ds-toast-stack > *').querySelector('button').getAttribute('aria-label')]`);
};

describe('The first card is echoed in the page language', { skip }, () => {
  test('a pressed option reads in Chinese wherever it comes back, and stays English in storage', async (t) => {
    const { b, state } = await firstCard(t);
    const page = await openBoardPage(t, b, { before: `${CHINESE}
      const send = window.fetch;
      window.fetch = (url, init) => (window.holdReads && String(url).includes('/owner/state') ? new Promise(() => {}) : send(url, init));` });
    await openCard(page);
    // Until the board is read again the page shows what it sent.
    await page.evalJs(`window.holdReads = true; el('${CARD} .opt-btn').click()`);
    const [said, about, name] = await toast(page);
    assert.equal(said, zh.repliedChoice.replace('{choice}', zh.welcomeTour));
    for (const text of [about, name]) {
      assert.ok(text.includes(zh.welcomeAsk) && text.includes(zh.welcomeTitle), text);
      assert.ok(!text.includes(en.welcomeAsk) && !text.includes(en.welcomeTitle), text);
    }
    const shown = `${zh.lastAnswerLabel}: ${zh.welcomeTour}`;
    assert.equal(await lastAnswer(page), shown);

    // Opened again inside the undo window, the card itself offers Undo.
    await page.send('Page.reload');
    await page.until(`document.readyState === 'complete' && el('${CARD} [data-card-undo]')`);
    assert.equal(await page.evalJs(`el('${CARD} [data-card-undo]').getAttribute('aria-label')`), `${zh.undo} general / ${zh.welcomeTitle}`);
    assert.equal(await lastAnswer(page), shown);
    assert.deepEqual(await answered(page), [[zh.welcomeAsk, zh.welcomeTour]]);

    // The English page shows the stored words.
    await page.evalJs(`el('#lang-side').click()`);
    assert.deepEqual(await answered(page), [[en.welcomeAsk, en.welcomeTour]]);
    await view(page, 0);
    assert.equal(await lastAnswer(page), `${en.lastAnswerLabel}: ${en.welcomeTour}`);

    const data = await state();
    const card = data.cards.find((c) => c.key === WELCOME.key);
    assert.deepEqual([card.title, card.ask, card.options, card.last_answer], [en.welcomeTitle, en.welcomeAsk, OPTIONS, en.welcomeTour]);
    const [row] = data.answered;
    assert.deepEqual([row.body, row.options, row.reply, row.reply_kind], [en.welcomeAsk, OPTIONS, en.welcomeTour, 'option']);
    await page.clean();
  });

  test('the history stays in Chinese after the card is closed and after the agent reuses it', async (t) => {
    const { b, token, state, reply } = await firstCard(t);
    await reply((q) => q.key === WELCOME.key, { option: en.welcomeCustomize });
    // A reply the agent could not take in offers Retry and Reopen, which name the card.
    const { replies } = (await b.act(token, 'fetch_replies')).data;
    assert.equal(replies[0].text, en.welcomeCustomize);
    await b.act(token, 'ack_replies', { receipts: [{ reply_id: replies[0].reply_id, status: 'failed', refusal: 'Busy' }] });
    const page = await openBoardPage(t, b, { before: `${CHINESE} window.asked = []; window.confirm = (text) => { asked.push(text); return true; };` });
    await openCard(page);
    const names = await page.evalJs(`all('${CARD} [data-reply-retry], ${CARD} [data-reply-reopen]').map((x) => x.getAttribute('aria-label'))`);
    assert.deepEqual(names, [zh.replyRetry, zh.replyReopen].map((action) => `${action} general / ${zh.welcomeTitle}`));
    await page.evalJs(`el('${CARD} [data-card-close]').click()`);
    assert.deepEqual(await page.evalJs('asked'), [`${zh.confirmClose}\n${zh.welcomeTitle}`]);
    await page.until(`all('[data-section^="done"] ${CARD}').length`);

    // Closing clears the question and options from the card. The answered question still has its own.
    const closed = (await state()).cards.find((c) => c.key === WELCOME.key);
    assert.deepEqual([closed.state, closed.ask, closed.options], ['done', null, null]);
    assert.equal(await page.evalJs(`el('${CARD} .card-title').textContent`), zh.welcomeTitle);
    assert.equal(await lastAnswer(page), `${zh.lastAnswerLabel}: ${zh.welcomeCustomize}`);
    assert.deepEqual(await answered(page), [[zh.welcomeAsk, zh.welcomeCustomize]]);
    const meta = await page.evalJs(`el('.q-item .q-meta').textContent`);
    assert.ok(meta.includes(zh.welcomeTitle) && !meta.includes(en.welcomeTitle), meta);

    // The agent's own title is shown as written; the first question keeps its Chinese.
    const { card } = (await b.act(token, 'read_card', { project: 'general', key: WELCOME.key })).data;
    const next = { project: 'general', key: WELCOME.key, base: card.write_base, state: 'doing', title: 'Reading the docs' };
    assert.equal((await b.act(token, 'write_card', next)).data.status, 'adopted');
    await page.send('Page.reload');
    await page.until(`document.readyState === 'complete' && el('#vlist .nav-row')`);
    assert.deepEqual(await answered(page), [[zh.welcomeAsk, zh.welcomeCustomize]]);
    assert.ok((await page.evalJs(`el('.q-item .q-meta').textContent`)).includes(next.title));
    await view(page, 0);
    await page.until(`el('${CARD} .card-title')`);
    assert.equal(await page.evalJs(`el('${CARD} .card-title').textContent`), next.title);
    assert.equal(await lastAnswer(page), `${zh.lastAnswerLabel}: ${zh.welcomeCustomize}`);
    await page.clean();
  });

  test('typed words stay as written, even when they match an option', async (t) => {
    const { b, state } = await firstCard(t);
    const page = await openBoardPage(t, b, { before: CHINESE });
    await openCard(page);
    await page.evalJs(`el('${CARD} textarea').value = ${JSON.stringify(en.welcomeTour)};
      el('${CARD} textarea').dispatchEvent(new Event('input')); el('${CARD} .reply-form button').click()`);
    assert.equal((await toast(page))[0], zh.repliedText);
    await page.until(`el('[data-section="waiting"] ${CARD}')`);
    assert.equal(await lastAnswer(page), `${zh.lastAnswerLabel}: ${en.welcomeTour}`);
    assert.deepEqual(await answered(page), [[zh.welcomeAsk, en.welcomeTour]]);
    assert.equal((await state()).answered[0].reply_kind, 'reply');
    await page.clean();
  });

  test("the same words in someone's own question or card are not translated", async (t) => {
    const { b, token, reply } = await firstCard(t);
    await reply((q) => q.key === WELCOME.key, { text: 'Later' });
    // Another key, custom options on a welcome key, and an independent question.
    const other = { ...WELCOME, key: 'welcome-other' };
    assert.equal((await b.act(token, 'write_card', other)).data.status, 'adopted');
    const alt = await b.addAgent('alt', { permissions: { v: 1, projects: ['general'], actions: '*' } });
    const custom = { ...WELCOME, key: 'welcome-alt', options: [en.welcomeTour, 'Start with the docs'] };
    assert.equal((await b.act(alt, 'write_card', custom)).data.status, 'adopted');
    assert.equal((await b.act(token, 'ask_owner', { project: 'general', question: en.welcomeAsk, options: OPTIONS })).status, 200);
    const page = await openBoardPage(t, b, { before: CHINESE });
    await view(page, 1);
    await page.until(`all('[data-question] .opt-btn').length === 6`);
    await reply((q) => q.key === custom.key, { option: en.welcomeTour });
    await reply((q) => q.source !== 'card_you', { option: en.welcomeTour });
    await view(page, 0);
    await page.evalJs('window.poll()');
    await openCard(page, '[data-card="general/welcome-other"]');
    await page.evalJs(`el('[data-card="general/welcome-other"] .opt-btn').click()`);
    assert.equal((await toast(page))[0], zh.repliedChoice.replace('{choice}', en.welcomeTour));
    for (const key of ['welcome-other', 'welcome-alt']) {
      const sel = `[data-card="general/${key}"]`;
      await page.until(`el('[data-section="waiting"] ${sel}')`);
      assert.equal(await lastAnswer(page, sel), `${zh.lastAnswerLabel}: ${en.welcomeTour}`, key);
    }
    const rows = await answered(page);
    assert.deepEqual(rows.filter(([body]) => body === en.welcomeAsk), Array(3).fill([en.welcomeAsk, en.welcomeTour]));
    assert.deepEqual(rows.filter(([body]) => body !== en.welcomeAsk), [[zh.welcomeAsk, 'Later']]);
    await page.clean();
  });
});
