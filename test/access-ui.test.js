import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findChrome, openCdp } from './chrome.js';
import { startBoard, tempDir } from './helpers.js';

test('the Agents page switches access, limits it in time, undoes and turns everything off', { timeout: 60000 }, async (t) => {
  const chrome = findChrome();
  if (!chrome) return t.skip('Chrome unavailable');
  const board = await startBoard();
  t.after(() => board.close());
  await board.project('alpha');
  const token = await board.addAgent('bot-a');
  const { send, evalJs, on, close } = await openCdp(chrome, tempDir('access-ui'));
  t.after(close);
  const errors = [];
  await send('Runtime.enable');
  await send('Page.enable');
  on('Runtime.exceptionThrown', (e) => errors.push(e.exceptionDetails.text));
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: 'window.el = (s) => document.querySelector(s);' });
  const ready = async (condition) => {
    for (let i = 0; i < 150; i += 1) {
      if (await evalJs(`Boolean(${condition})`)) return;
      await new Promise((resolve) => setTimeout(resolve, 40));
    }
    assert.fail(`Timed out waiting for ${condition}: ${errors}`);
  };
  const loaded = new Promise((resolve) => on('Page.loadEventFired', resolve));
  await send('Page.navigate', { url: (await board.admin('POST', '/admin/login-links', {})).data.url });
  await loaded;
  await ready("el('.signed-in')");
  await evalJs("el('#agents-side').click()");
  await ready("el('[data-access=\"write\"]')?.checked");
  const changes = "document.querySelectorAll('.access-change').length";
  const write = () => board.act(token, 'write_card', { project: 'alpha', key: 'k', base: null, title: 'k' });

  // A real click focuses the switch; the row must still be redrawn with its new state.
  await evalJs("el('[data-access=\"write\"]').focus(); el('[data-access=\"write\"]').click()");
  await ready(`${changes} === 1 && !el('[data-access="write"]').checked && !el('[data-until="write"]')`);
  assert.equal((await write()).status, 403);
  await evalJs("el('[data-access=\"write\"]').click()");
  await ready(`${changes} === 2 && el('[data-access="write"]').checked`);
  assert.equal((await write()).status, 200);

  await evalJs(`const until = el('[data-until="read"]'); until.focus(); until.value = '1'; until.dispatchEvent(new Event('change'))`);
  await ready(`${changes} === 3 && el('[data-until="read"]')?.value === 'keep'`);
  assert.match(await evalJs("el('[data-until=\"read\"]').selectedOptions[0].textContent"), /^until /);
  await evalJs("el('.access-change [data-access-undo]').click()");
  await ready(`${changes} === 4 && el('[data-until="read"]')?.value === ''`);

  await evalJs("el('[data-access-off=\"bot-a\"]').click()");
  await ready(`${changes} === 6 && !el('[data-access-off]')`);
  assert.equal((await board.act(token, 'list_projects')).status, 403);
  assert.deepEqual(await evalJs("[...document.querySelectorAll('[data-access]')].map((box) => box.checked)"), [false, false]);

  const fits = await evalJs(`(() => {
    const panel = el('.agents-table').parentElement;
    return [panel.scrollWidth <= panel.clientWidth, document.documentElement.scrollWidth <= innerWidth,
      [...document.querySelectorAll('.access-switch')].every((label) => label.offsetHeight >= 44)];
  })()`);
  assert.deepEqual(fits, [true, true, true]);
  assert.deepEqual(errors, []);
});
