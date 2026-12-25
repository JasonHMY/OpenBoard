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
