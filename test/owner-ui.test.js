import assert from 'node:assert/strict';
import { test } from 'node:test';
import { findChrome, openCdp, ownPoll } from './chrome.js';
import { startBoard, tempDir } from './helpers.js';

test('owner controls, attention changes and invite lifetime in isolated Chrome', { timeout: 45000 }, async t => {
  const chrome = findChrome();
  if (!chrome) return t.skip('Chrome unavailable');
  const board = await startBoard();
  t.after(() => board.close());
  const { send, evalJs, on, close } = await openCdp(chrome, tempDir('owner-ui'));
  t.after(close);
  const errors = [];
  await send('Runtime.enable');
  await send('Page.enable');
  on('Runtime.exceptionThrown', e => errors.push(e.exceptionDetails.text));
  const resize = width => send('Emulation.setDeviceMetricsOverride', {
    width, height: 844, deviceScaleFactor: 2, mobile: true,
  });
  await resize(390);
  await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.el = s => document.querySelector(s);
    window.press = s => el(s).click();
    window.confirms = [];
    window.confirm = msg => { confirms.push(msg); return !!window.accept; };
    window.requests = 0;
    window.notices = [];
    window.Notification = class {
      static permission = 'default';
      static async requestPermission() { requests++; return this.permission = window.choice || 'granted'; }
      constructor(...args) { notices.push(args); }
    };
    Object.defineProperty(navigator, 'clipboard', { value: { async writeText(value) {
      window.copied = value === el('#invite-code').value && !!value;
    } } });
    const interval = window.setInterval;
    window.setInterval = (fn, ms, ...args) => {
      if (ms === 10000) { window.poll = ${ownPoll}(fn); return 0; }
      return interval(fn, ms, ...args);
    };
    const realFetch = window.fetch;
    window.posts = [];
    window.fetch = async (path, init) => {
      if (init?.body && path !== '/owner/login') posts.push([path, JSON.parse(init.body)]);
      if (path === '/owner/invites' && window.delayCode) {
        return new Promise(resolve => window.finish = () => resolve(Response.json(
          { ok: true, code: 'discard-this' }, { status: 201 })));
      }
      if (path === '/owner/state' && window.expire) return Response.json({}, { status: 401 });
      if (path === '/owner/card/snooze' && window.conflict) {
        return Response.json({ error: conflict }, { status: 409 });
      }
      const response = await realFetch(path, init);
      if (path !== '/owner/state' || !response.ok) return response;
      const data = await response.json();
      if (window.hold) data.cards[0].pending_undo = {
        reply_id_str: '999', hold_until: new Date(Date.now() + 60000).toISOString(),
      };
      if (window.extra) data.questions.push({ id_str: '888', project: 'alpha', source: 'ask', body: 'Another?' });
      data.cards.push(...(window.hiddenCards || []));
      return Response.json(data);
    };
  ` });
  async function ready(condition) {
    for (let i = 0; i < 120; i++) {
      if (await evalJs(`Boolean(${condition})`)) return;
      await new Promise(resolve => setTimeout(resolve, 35));
    }
    assert.fail(`Timed out waiting for ${condition}: ${errors}`);
  }
  async function login() {
    const link = (await board.admin('POST', '/admin/login-links', {})).data.url;
    const loaded = new Promise(resolve => on('Page.loadEventFired', resolve));
    await send('Page.navigate', { url: link });
    await loaded;
    await ready("window.poll && el('.signed-in')");
  }
  async function tap(selector) {
    const point = await evalJs(`(() => {
      const rect = el('${selector}').getBoundingClientRect();
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    })()`);
    await send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
    await send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  }
  await login();
  assert.equal(await evalJs("!!el('.empty-box') && !el('#first-steps')"), true);
  await board.project('alpha');
  await evalJs('poll()');
  assert.equal(await evalJs("el('#first-steps').querySelectorAll('li').length"), 3);
  await evalJs("press('.mtab:nth-child(2)')");
  assert.equal(await evalJs("!!el('.empty-box') && !el('#first-steps')"), true);
  await evalJs("press('.mtab'); press('#top-more')");
  assert.equal(await evalJs(`[...document.querySelectorAll('#top-more-menu button')].every(b =>
    b.offsetHeight >= 44 && b.offsetWidth >= 44)`), true);
  await evalJs("press('#notify-top')");
  assert.equal(await evalJs('requests'), 0);
  await tap('#top-more');
  await ready("!el('#top-more-menu').hidden");
  await tap('#notify-top');
  await ready("requests === 1 && el('#notify-side').getAttribute('aria-pressed') === 'true'");
  await resize(1024);
  // CSS can update a frame before the matchMedia change handler.
  await ready("matchMedia('(pointer: coarse)').matches && !el('.top-actions').offsetWidth && el('#top-more-menu').getAttribute('role') === 'group'");
  const token = await board.addAgent('bot-a');
  await board.addAgent('bot-b');
  const result = await board.act(token, 'write_card', {
    project: 'alpha', key: 'choice', title: 'Private card', base: null, state: 'you', ask: 'Decide?',
  });
  assert.equal(result.status, 200);
  await evalJs(`window.hiddenCards = [{ project: 'hidden', key: 'other', state: 'you' }]; poll()`);
  await evalJs('poll()');
  assert.deepEqual(await evalJs('[document.title, notices]'), ['(1) OpenBoard', [['OpenBoard']]]);
  const refreshed = new Promise(resolve => on('Page.loadEventFired', resolve));
  await send('Page.reload', { ignoreCache: true });
  await refreshed;
  await ready("window.poll && el('[data-card-snooze]')");
  await evalJs('poll()');
  assert.deepEqual(await evalJs('[document.title, notices, requests]'), ['(1) OpenBoard', [], 0]);
  await evalJs("window.extra = true; poll()");
  assert.equal(await evalJs('document.title'), '(2) OpenBoard');
  await evalJs('window.extra = false; poll()');
  await evalJs(`window.draft = el('textarea[data-qkey]'); draft.value = 'keep me';
    draft.dispatchEvent(new Event('input')); draft.focus(); draft.setSelectionRange(2, 5); poll()`);
  assert.deepEqual(await evalJs('[draft.isConnected, draft.selectionStart, draft.selectionEnd]'), [true, 2, 5]);
  await evalJs("draft.blur(); getSelection().removeAllRanges(); draft.setSelectionRange(2, 5); press('[data-card-close]')");
  assert.deepEqual(await evalJs("[confirms.length, posts.length, el('textarea[data-qkey]').value]"), [1, 0, 'keep me']);
  await evalJs('window.hold = true; poll()');
  assert.equal(await evalJs("el('[data-card-close]').disabled && el('[data-card-snooze]').disabled"), true);
  await evalJs('window.hold = false; poll()');
  for (const issue of ['pending_undo', 'stale_version']) {
    await evalJs(`window.conflict = '${issue}'; press('[data-card-snooze]')`);
    await ready("!el('[data-card-snooze]').disabled && el('textarea[data-qkey]').value === 'keep me'");
  }
  await evalJs("window.conflict = ''; press('[data-card-snooze]')");
  await ready("el('[data-card-resume]')");
  const [route, payload] = await evalJs('posts.at(-1)');
  assert.equal(route, '/owner/card/snooze');
  assert.deepEqual(payload, { project: 'alpha', key: 'choice', version: result.data.card.version, due_at: payload.due_at });
  assert.ok(Date.parse(payload.due_at) > Date.now());
  await evalJs("press('[data-card-resume]')");
  await ready("el('[data-card-snooze]') && !el('[data-card-resume]')");
  assert.equal(await evalJs('posts.at(-1)[1].due_at'), null);
  assert.deepEqual(await evalJs(`(() => {
    const field = el('textarea[data-qkey]');
    return [field.value, field.selectionStart, field.selectionEnd];
  })()`), ['keep me', 2, 5]);
  await evalJs("window.accept = true; press('[data-card-close]')");
  await ready("document.title === 'OpenBoard' && !el('[data-card-snooze]')");
  assert.deepEqual(await evalJs('posts.at(-1)'), ['/owner/card/close',
    { project: 'alpha', key: 'choice', version: payload.version + 2 }]);
  await evalJs(`press('#agents-side'); window.row = el('tbody tr'); poll()`);
  assert.equal(await evalJs('row.isConnected'), true);
  await evalJs(`window.accept = false; press('[data-revoke="bot-a"]')`);
  assert.equal(await evalJs("posts.some(([path]) => path.endsWith('/revoke'))"), false);
  await evalJs(`window.accept = true; press('[data-revoke="bot-a"]')`);
  await ready(`!el('[data-revoke="bot-a"]') && el('[data-revoke="bot-b"]')`);
  assert.deepEqual(await evalJs('posts.at(-1)'), ['/owner/agents/revoke', { id: 'bot-a' }]);
  const create = "press('#create-invite'); press('#invite-submit')";
  await evalJs(create);
  await ready("el('#invite-code').value");
  assert.deepEqual(await evalJs('posts.at(-1)'), ['/owner/invites',
    { minutes: 60, permissions: { v: 1, projects: ['alpha'], actions: '*' } }]);
  await evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', { ctrlKey: true, key: 'k' }));
    press('#invite-copy')`);
  assert.deepEqual(await evalJs(`[copied, el('#cmdk-dialog').open,
    JSON.stringify([localStorage, sessionStorage, notices]).includes(el('#invite-code').value)]`), [true, false, false]);
  await evalJs("press('#invite-close'); window.delayCode = true; " + create);
  await ready('window.finish');
  await evalJs("press('#invite-close'); press('#create-invite'); finish()");
  assert.equal(await evalJs("el('#invite-code').value"), '');
  await evalJs("window.delayCode = false; press('#invite-submit')");
  await ready("el('#invite-code').value");
  await evalJs('window.expire = true; poll()');
  await ready("el('.sign-in-box')");
  assert.deepEqual(await evalJs(`[el('#invite-code').value, el('#invite-dialog').open, document.title,
    el('.top-actions').offsetWidth > 0]`), ['', false, 'OpenBoard', true]);
  await login();
  assert.deepEqual(await evalJs("[notices, requests, el('#notify-side').getAttribute('aria-pressed')]"), [[], 0, 'false']);
  await evalJs("window.choice = 'denied'");
  await tap('#side-settings');
  await ready("el('#side-menu').matches(':popover-open')");
  await tap('#notify-side');
  await ready("requests === 1");
  assert.equal(await evalJs("el('#notify-side').getAttribute('aria-pressed')"), 'false');
  await evalJs("window.Notification = undefined; window.extra = true; poll()");
  assert.equal(await evalJs("document.title"), '(1) OpenBoard');
  await evalJs(create);
  await ready("el('#invite-code').value");
  await evalJs("press('#logout-side')");
  await ready("el('.sign-in-box')");
  assert.deepEqual(await evalJs("[el('#invite-code').value, document.title]"), ['', 'OpenBoard']);
  // An expired session also closes an open settings menu, which lives outside the sidebar.
  await login();
  await evalJs("press('#side-settings')");
  assert.equal(await evalJs("el('#side-menu').matches(':popover-open')"), true);
  await evalJs('window.expire = true; poll()');
  await ready("el('.sign-in-box')");
  assert.equal(await evalJs("el('#side-menu').matches(':popover-open')"), false);
  assert.deepEqual(errors, []);
});

test('a replacement login preserves task text in the old tab only, without resubmitting', { timeout: 30000 }, async t => {
  const chrome = findChrome();
  if (!chrome) return t.skip('Chrome unavailable');
  const board = await startBoard();
  t.after(() => board.close());
  await board.project('first');
  await board.addAgent('sender');
  const { send, evalJs, on, close } = await openCdp(chrome, tempDir('draft-tabs'));
  t.after(close);
  await send('Page.enable');
  const link = async () => (await board.admin('POST', '/admin/login-links', {})).data.url;
  async function until(expression) {
    for (let i = 0; i < 100; i++) {
      if (await evalJs('Boolean(' + expression + ')')) return;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    assert.fail('Expected browser state: ' + expression);
  }
  async function draft(submit) {
    const loaded = new Promise(resolve => on('Page.loadEventFired', resolve));
    await send('Page.navigate', { url: await link() });
    await loaded;
    await until("document.querySelector('.signed-in')");
    assert.equal(await evalJs("!document.querySelector('#recovered-task') && !document.querySelector('#compose-text').value"), true);
    await evalJs(`(() => {
      const el = id => document.getElementById(id);
      el('compose-toggle').click();
      el('compose-agent').value = 'sender';
      el('compose-agent').dispatchEvent(new Event('change'));
      el('compose-text').value = 'keep in old tab';
      window.originalSession = localStorage.getItem('wb-session');
      window.posts = 0;
      const previous = window.fetch;
      window.fetch = (url, ...args) => {
        if (url !== '/owner/task') return previous(url, ...args);
        posts++;
        return new Promise(resolve => { window.completeTask = status => resolve(Response.json(status === 200 ? { ok: true, task_id_str: '1' } : {}, { status })); });
      };
      if (${submit}) el('compose-form').requestSubmit();
    })()`);
    assert.equal(await evalJs('posts'), Number(submit));
  }
  for (const status of [null, 503, 200]) {
    const pending = status !== null;
    await draft(pending);
    await send('Runtime.evaluate', {
      expression: 'window.peer = window.open(' + JSON.stringify(await link()) + ', "_blank"); true', userGesture: true,
    });
    await until("peer && peer.document.querySelector('.signed-in') && document.querySelector('.sign-in-box')");
    assert.equal(await evalJs("document.querySelector('#task-recovery').open"), false);
    await evalJs("document.querySelector('#task-recovery summary').click()");
    assert.equal(await evalJs("document.querySelector('#recovered-task').value"), 'keep in old tab');
    if (pending) await evalJs('completeTask(' + status + ')');
    if (status === 200) await until("!document.querySelector('#task-recovery')");
    assert.deepEqual(await evalJs(`[
      !!localStorage.getItem('wb-session') && localStorage.getItem('wb-session') !== originalSession,
      document.querySelector('#compose-text').value,
      document.querySelector('#recovered-task')?.value ?? null,
      document.querySelector('#recovered-task')?.readOnly ?? null,
      peer.document.querySelector('#compose-text').value,
      peer.document.querySelector('#recovered-task') === null,
      JSON.stringify([localStorage,sessionStorage]).includes('keep in old tab'), posts
    ]`), [true, '', status === 200 ? null : 'keep in old tab', status === 200 ? null : true, '', true, false, Number(pending)]);
    if (status === 503) {
      await evalJs("document.querySelector('#task-recovery button').click()");
      assert.equal(await evalJs("document.querySelector('#task-recovery') === null"), true);
    }
    await evalJs("peer.document.querySelector('#logout-side').click()");
    await until("!localStorage.getItem('wb-session') && !document.querySelector('#recovered-task')");
    await evalJs('peer.close()');
  }
  // A session can expire before the owner ever presses Send. Keep a copy in
  // the old tab only, with no recipient and no transfer into a new sign-in.
  await draft(false);
  await evalJs(`document.activeElement.blur(); window.fetch = async () => Response.json({}, { status: 401 });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))`);
  await until("document.querySelector('.sign-in-box')");
  assert.deepEqual(await evalJs(`[
    document.querySelector('#recovered-task')?.value, document.querySelector('#task-recovery')?.open,
    document.querySelector('#compose-text').value, JSON.stringify([localStorage,sessionStorage]).includes('keep in old tab'), posts
  ]`), ['keep in old tab', false, '', false, 0]);

  await draft(false);
  await evalJs("document.querySelector('#logout-side').click()");
  await until("document.querySelector('.sign-in-box')");
  assert.equal(await evalJs("!document.querySelector('#recovered-task') && !document.querySelector('#compose-text').value"), true);
});
