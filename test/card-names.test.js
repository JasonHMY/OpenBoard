import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findChrome, openCdp } from './chrome.js';
import { startBoard, tempDir } from './helpers.js';

const pause = (ms) => new Promise((r) => setTimeout(r, ms));

test('a question says the title of the card it is about, not its key', { skip: !findChrome() }, async (t) => {
  const board = await startBoard();
  t.after(() => board.close());
  await board.project('app');
  const token = await board.addAgent('bot', { permissions: { v: 1, projects: ['app'], actions: '*' } });
  await board.act(token, 'write_card', { project: 'app', key: 'ship-1225', base: null, title: 'Ship the sign-in page', state: 'doing' });
  for (const question of ['Ship tonight?', 'Ship tomorrow?']) {
    const { status, data } = await board.act(token, 'ask_owner', { project: 'app', key: 'ship-1225', question });
    assert.equal(status, 200, JSON.stringify(data));
  }
  const cdp = await openCdp(findChrome(), tempDir('names-chrome'));
  t.after(() => cdp.close());
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await cdp.send('Page.navigate', { url: (await board.admin('POST', '/admin/login-links', {})).data.url });
  const until = async (js, what) => {
    for (let i = 0; i < 100; i += 1) { if (await cdp.evalJs(js)) return; await pause(50); }
    assert.fail(what);
  };
  const titles = `[...document.querySelectorAll('[data-question] .card-title')].map((e) => [e.textContent, e.title])`;
  await until(`${titles}.length === 2`, 'both questions are drawn');
  const shown = await cdp.evalJs(titles);
  assert.deepEqual(shown, Array(2).fill(['Question \u00b7 Ship the sign-in page', 'ship-1225']), 'the key is in the tooltip');
  assert.doesNotMatch(await cdp.evalJs('document.body.innerText'), /-1225/);
});

test('a card named in a text is said by its title and opens from there; code, paths and plain words stay', { skip: !findChrome() }, async (t) => {
  const board = await startBoard();
  t.after(() => board.close());
  await board.project('app');
  await board.project('docs');
  const token = await board.addAgent('bot', { permissions: { v: 1, projects: '*', actions: '*' } });
  const write = async (project, key, card) => {
    const { status, data } = await board.act(token, 'write_card', { project, key, base: null, state: 'doing', ...card });
    assert.equal(status, 200, JSON.stringify(data));
  };
  await write('docs', 'fees-1225', { title: 'Ask about <b>fees</b>' });
  await write('app', 'sign-in', { title: 'The sign-in page' });
  await write('app', 'twice-1', { title: 'One' });
  await write('docs', 'twice-1', { title: 'Two' });
  await write('app', 'names', { title: 'Names others', body: [
    'After docs/fees-1225 and docs / fees-1225, then `docs/fees-1225` (docs/fees-1225).',
    '', '| Card | Now |', '| --- | --- |', '| docs/fees-1225 | waits |', '',
    'The sign-in page is app/sign-in. twice-1 is ours. docs/other-1225 is none, and fees-1225 alone is not a card of this project.',
    'Kept: docs/fees-1225.md, src/docs/fees-1225, `cat docs/fees-1225`, https://a.example/fees-1225',
    '', '```', 'open docs/fees-1225', '```'].join('\n') });
  await write('app', 'asks', { title: 'Asks', state: 'you', ask: 'Pay as docs/fees-1225 says?', suggest: 'Wait for docs/fees-1225',
    body: 'Options:\n- Pay docs/fees-1225 | now\n- Follow fees-1225 | later' });
  await write('app', 'steps', { title: 'Steps', steps: [{ name: 'After docs/fees-1225', status: 'stop', why: 'docs/fees-1225 is still open and nobody has said when it will be done' }] });
  const cdp = await openCdp(findChrome(), tempDir('named-chrome'));
  t.after(() => cdp.close());
  const errors = [];
  cdp.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text));
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await cdp.send('Page.navigate', { url: (await board.admin('POST', '/admin/login-links', {})).data.url });
  const until = async (js, what) => {
    for (let i = 0; i < 100; i += 1) { if (await cdp.evalJs(js)) return; await pause(50); }
    assert.fail(what);
  };
  const card = (id) => `document.querySelector('[data-card="${id}"]')`;
  await until(`Boolean(${card('app/names')} && ${card('app/asks')}?.querySelector('.ask-text'))`, 'the cards are drawn');
  assert.deepEqual(await cdp.evalJs(`[...${card('app/asks')}.querySelectorAll('.ask-text, .suggest-line span:last-child')].map((e) => e.textContent)`),
    ['Pay as Ask about <b>fees</b> says?', 'Wait for Ask about <b>fees</b>']);
  // An option is read by its title, and answered in the words it was written in.
  const picks = `[...${card('app/asks')}.querySelectorAll('.v-opt-pick')]`;
  assert.deepEqual(await cdp.evalJs(`${picks}.map((e) => e.textContent.replace(/^\\S+ /, ''))`), ['Pay Ask about <b>fees</b>', 'Follow fees-1225']);
  await cdp.evalJs(`${picks}[0].click()`);
  assert.equal(await cdp.evalJs(`${card('app/asks')}.querySelector('.decision-box textarea').value`), 'Pay docs/fees-1225');
  await cdp.evalJs(`${card('app/names')}.querySelector('.card-top').click()`);
  await until(`${card('app/names')}.querySelectorAll('a[data-named-card]').length > 0`, 'the body is open');
  const text = await cdp.evalJs(`${card('app/names')}.querySelector('.card-body-wrap').textContent`);
  const title = 'Ask about <b>fees</b>';
  assert.ok(text.includes(`After ${title} and ${title}, then ${title} (${title}).`), text);
  assert.ok(text.includes('The sign-in page is The sign-in page. One is ours. docs/other-1225 is none, and fees-1225 alone is not a card of this project.'), text);
  for (const kept of ['docs/fees-1225.md', 'src/docs/fees-1225', 'cat docs/fees-1225', 'https://a.example/fees-1225', 'open docs/fees-1225']) assert.ok(text.includes(kept), kept);
  assert.equal(await cdp.evalJs(`${card('app/names')}.querySelector('td a')?.textContent`), title);
  await cdp.evalJs(`${card('app/steps')}.querySelector('.card-top').click()`);
  await until(`Boolean(${card('app/steps')}.querySelector('.step-why a'))`, 'the steps are open');
  assert.deepEqual(await cdp.evalJs(`[...${card('app/steps')}.querySelectorAll('.steps-now, .step-name, .step-why')].map((e) => e.textContent)`),
    [`After ${title}`, `After ${title}`, `${title} is still open and nobody has said when it will be done`]);
  assert.ok(await cdp.evalJs(`${card('app/steps')}.querySelector('.step-name').offsetWidth`) > 200, 'a long reason leaves the step its line');
  assert.equal(await cdp.evalJs('document.documentElement.scrollWidth - innerWidth'), 0);
  await cdp.evalJs(`${card('app/names')}.querySelector('a[data-named-card="docs/fees-1225"]').click()`);
  await until(`${card('docs/fees-1225')}?.querySelector('.card-top').getAttribute('aria-expanded') === 'true'`, 'the named card is open');
  assert.equal(await cdp.evalJs('location.hash'), '');
  assert.deepEqual(errors, []);
});
