import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { findChrome, openBoardPage, openCdp } from './chrome.js';
import { expireTokens, startBoard, tempDir } from './helpers.js';

const chrome = findChrome();
const skip = !chrome ? 'Chrome not found' : false;
const day = (ahead) => new Date(Date.now() + ahead * 86_400_000).toISOString().slice(0, 10);

async function board(t) {
  const b = await startBoard({ BOARD_TZ: 'UTC' });
  t.after(() => b.close());
  await b.project('web');
  const token = await b.addAgent('bot', { label: 'Build Bot' });
  const owner = await b.owner();
  await b.act(token, 'write_card', { project: 'web', key: 'launch', base: null, title: 'Launch page', state: 'doing' });
  const add = async (title, fields = {}) => {
    const { status, data } = await b.act(token, 'add_todo', { project: 'web', title, ...fields });
    assert.equal(status, 200, JSON.stringify(data));
    return data.todo;
  };
  await add('Sign the form', { date: day(0), note: 'Both pages.', copy: 'Signed, thank you.', card: 'launch' });
  await add('Book the room', { date: day(5), word: 'due' });
  await add('Water the plants');
  const server = async () => Object.fromEntries((await owner('GET', '/owner/state')).data.todos.items.map((i) => [i.title, i.state]));
  return { b, owner, server };
}

async function page(t, b, { width = 1280, height = 900, mobile = false } = {}) {
  const cdp = await openCdp(chrome, tempDir('todos-chrome'));
  t.after(() => cdp.close());
  const errors = [];
  await cdp.send('Runtime.enable');
  cdp.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text));
  await cdp.send('Page.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: mobile ? 2 : 1, mobile });
  if (mobile) await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `window.__csp = []; document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(e.violatedDirective));`,
  });
  const link = await b.admin('POST', '/admin/login-links', {});
  await cdp.send('Page.navigate', { url: link.data.url });
  const until = async (expr) => {
    for (let i = 0; i < 160; i += 1) {
      if (await cdp.evalJs(`Boolean(${expr})`)) return;
      await new Promise((r) => setTimeout(r, 50));
    }
    assert.fail(`Timed out: ${expr}`);
  };
  await until(`document.querySelector('.focus-col [data-section="todos"] .todo-it')`);
  const toProject = async () => {
    await cdp.evalJs(`localStorage.setItem('wb-project', 'web')`);
    await cdp.send('Page.reload');
    await until(`document.querySelector('[data-section="todos"] .todo-add')`);
  };
  const enter = async () => {
    const key = { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13 };
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', text: '\r', ...key });
    await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', ...key });
  };
  const clean = async () => assert.deepEqual([errors, await cdp.evalJs('window.__csp')], [[], []]);
  return { ...cdp, until, toProject, enter, clean };
}

const row = (title) => `[...document.querySelectorAll('[data-section="todos"] .todo-it:not(.gone)')]
  .find((el) => el.querySelector('.todo-title').textContent === ${JSON.stringify(title)})`;
const titles = `[...document.querySelectorAll('[data-section="todos"] > .todo-card .todo-it:not(.gone) .todo-title')].map((el) => el.textContent)`;
const groups = `[...document.querySelectorAll('[data-section="todos"] > .todo-card .todo-when')].map((el) => el.textContent)`;

describe('To-dos on the page', () => {
  test('the focus stream shows the next two weeks; a project lists everything, ticks and undoes', { skip }, async (t) => {
    const { b, server } = await board(t);
    const { evalJs, until, toProject, clean } = await page(t, b);
    assert.deepEqual(await evalJs(titles), ['Sign the form', 'Book the room']);
    assert.equal(await evalJs(`document.querySelectorAll('[data-section="todos"] .todo-add, [data-section="todos"] .todo-fold').length`), 0);

    await toProject();
    assert.deepEqual(await evalJs(titles), ['Sign the form', 'Book the room', 'Water the plants']);
    const labels = await evalJs(groups);
    assert.deepEqual([labels.length, labels[0], labels[2], labels[1].endsWith('due')], [3, 'Now', 'No date', true], labels.join(' | '));

    // The database also says open before the first tick has reached it. Wait for both writes.
    await evalJs(`(() => {
      const send = window.fetch;
      window.savedStates = [];
      window.fetch = async (url, init) => {
        const response = await send(url, init);
        if (String(url).endsWith('/owner/todo/state') && response.ok) window.savedStates.push(JSON.parse(init.body).state);
        return response;
      };
    })()`);
    await evalJs(`${row('Sign the form')}.querySelector('.todo-ck').click()`);
    assert.equal(await evalJs(`${row('Sign the form')}.querySelector('.todo-ck').getAttribute('aria-checked')`), 'true');
    await until(`document.querySelector('.ds-toast-stack__action')`);
    await evalJs(`document.querySelector('.ds-toast-stack__action').click()`);
    await until(`${row('Sign the form')}.querySelector('.todo-ck').getAttribute('aria-checked') === 'false'`);
    await until('window.savedStates.length === 2');
    assert.deepEqual(await evalJs('window.savedStates'), ['done', 'open']);
    assert.equal((await server())['Sign the form'], 'open');

    // Ticked and left alone, the row goes to the fold.
    await evalJs(`${row('Sign the form')}.querySelector('.todo-ck').click()`);
    await until(`!(${row('Sign the form')})`);
    await until(`document.querySelector('[data-todo-fold="done"] .sec-count')?.textContent === '1'`);
    await evalJs(`document.querySelector('[data-todo-fold="done"]').click()`);
    await until(`document.querySelector('.todo-fold .todo-it.done')`);
    assert.equal((await server())['Sign the form'], undefined, 'no longer among the open ones');
    await clean();
  });

  test('a row opens, is set aside and put back; a new one is added with Enter', { skip }, async (t) => {
    const { b, server } = await board(t);
    const { evalJs, until, toProject, enter, send, clean } = await page(t, b);
    await toProject();
    await evalJs(`${row('Sign the form')}.querySelector('.todo-tx').click()`);
    assert.deepEqual(await evalJs(`(() => {
      const el = ${row('Sign the form')};
      return [el.querySelector('.todo-tx').getAttribute('aria-expanded'), el.querySelector('.todo-note').textContent,
        el.querySelector('.todo-quote').textContent, el.querySelector('.todo-src').textContent,
        [...el.querySelectorAll('[data-todo-act]')].map((x) => x.dataset.todoAct)];
    })()`), ['true', 'Both pages.', 'Signed, thank you.', 'From: Launch page', ['copy', 'park', 'drop']]);

    await evalJs(`${row('Sign the form')}.querySelector('[data-todo-act="park"]').click()`);
    await until(`document.querySelector('[data-todo-fold="parked"] .sec-count')?.textContent === '1'`);
    await evalJs(`document.querySelector('[data-todo-fold="parked"]').click()`);
    await until(`document.querySelector('.todo-fold .todo-it')`);
    await evalJs(`document.querySelector('.todo-fold .todo-it .todo-tx').click()`);
    await evalJs(`document.querySelector('.todo-fold .todo-it [data-todo-act="back"]').click()`);
    await until(`${titles}.includes('Sign the form')`);

    await evalJs(`document.querySelector('.todo-add input').focus()`);
    await send('Input.insertText', { text: 'Call the venue' });
    await enter();
    await until(`${titles}.includes('Call the venue')`);
    assert.deepEqual(await evalJs(`[document.activeElement === document.querySelector('.todo-add input'), document.activeElement.value]`), [true, '']);
    for (let i = 0; i < 100 && (await server())['Call the venue'] !== 'open'; i += 1) await new Promise((r) => setTimeout(r, 50));
    assert.equal((await server())['Call the venue'], 'open');
    await clean();
  });

  test('when read-back also fails each add keeps its own retry without touching the next draft', { skip }, async (t) => {
    const { b, owner } = await board(t);
    const { evalJs, until, toProject, clean } = await page(t, b);
    await toProject();
    await evalJs(`(() => {
      const real = window.fetch;
      window.adds = [];
      window.fetch = async (url, opts) => {
        if (String(url).startsWith('/owner/state') && window.adds.length <= 2) throw new TypeError('offline');
        if (!String(url).endsWith('/owner/todo/add')) return real(url, opts);
        window.adds.push(JSON.parse(opts.body));
        if (window.adds.length === 1) throw new TypeError('offline');
        const response = await real(url, opts);
        if (window.adds.length === 2) throw new TypeError('lost response');
        return response;
      };
      const form = document.querySelector('.todo-add');
      const input = form.querySelector('input');
      for (const title of ['First', 'Second']) { input.value = title; form.requestSubmit(); }
      input.value = 'Next draft';
    })()`);
    const retry = (title) => `${row(title)}?.querySelector('.todo-tx:has(.todo-mark.bad)')`;
    await until(`${retry('Second')}`);
    assert.equal(await evalJs(`document.querySelector('.todo-add input').value`), 'Next draft');
    assert.ok(await evalJs(`Boolean(${retry('First')})`));
    await evalJs(`${retry('Second')}.click(); ${retry('First')}.click()`);
    await until(`!document.querySelector('.todo-it:not(.gone)[data-todo^="new:"]')`);
    const requests = await evalJs('window.adds');
    assert.deepEqual(requests.slice(2), [requests[1], requests[0]]);
    assert.equal(await evalJs(`document.querySelector('.todo-add input').value`), 'Next draft');
    await evalJs(`document.querySelector('.todo-add input').value = 'Second'; document.querySelector('.todo-add').requestSubmit()`);
    await until(`!document.querySelector('.todo-it:not(.gone)[data-todo^="new:"]')`);
    const items = (await owner('GET', '/owner/state')).data.todos.items;
    assert.deepEqual(items.map((i) => i.title).filter((x) => ['First', 'Second'].includes(x)).sort(), ['First', 'Second', 'Second']);
    await clean();
  });

  test('a press the board did not take leaves the message that says it will be told', { skip }, async (t) => {
    const { b } = await board(t);
    const { evalJs, until, toProject, clean } = await page(t, b);
    await toProject();
    const said = `[...document.querySelectorAll('.ds-toast-stack__item:not([data-leaving]) .ds-toast-stack__msg')].map((el) => el.textContent)`;
    await evalJs(`(() => { const real = window.fetch; window.lost = () => true;
      window.fetch = (url, opts) => (String(url).includes('/owner/todo/state') && window.lost(opts.body)
        ? Promise.reject(new TypeError('offline')) : real(url, opts)); })()`);
    const ring = (title) => `${row(title)}.querySelector('.todo-ck')`;
    await evalJs(`${ring('Sign the form')}.click()`);
    await until(`${ring('Sign the form')}.getAttribute('aria-checked') === 'false'`);
    assert.deepEqual(await evalJs(said), []);

    // Two of three are taken: only those are still said to be told.
    const lost = await evalJs(`${row('Book the room')}.dataset.todo`);
    await evalJs(`window.lost = (body) => JSON.parse(body).id === ${JSON.stringify(lost)}`);
    await evalJs(`for (const el of [${ring('Sign the form')}, ${ring('Book the room')}, ${ring('Water the plants')}]) el.click()`);
    await until(`${ring('Book the room')}.getAttribute('aria-checked') === 'false'`);
    assert.deepEqual(await evalJs(said), ['2 ticked. The agent will be told.']);
    await clean();
  });

  test('on a phone nothing runs off the side and the targets are large enough', { skip }, async (t) => {
    const { b } = await board(t);
    const { evalJs, toProject, clean } = await page(t, b, { width: 390, height: 844, mobile: true });
    await toProject();
    await evalJs(`${row('Sign the form')}.querySelector('.todo-tx').click()`);
    const size = await evalJs(`(async () => {
      await new Promise((r) => setTimeout(r, 600));
      const box = (el) => el.getBoundingClientRect();
      return {
        over: document.documentElement.scrollWidth - innerWidth,
        small: [...document.querySelectorAll('.todo-ck, .todo-tx, .todo-it.open .todo-btn')]
          .filter((el) => box(el).height < 43.5 || box(el).width < 43.5).map((el) => el.className),
      };
    })()`);
    assert.deepEqual(size, { over: 0, small: [] });
    await clean();
  });

  test('the demo shows to-dos and takes a tick', { skip }, async (t) => {
    const b = await startBoard();
    t.after(() => b.close());
    const cdp = await openCdp(chrome, tempDir('todos-chrome'));
    t.after(() => cdp.close());
    const errors = [];
    await cdp.send('Runtime.enable');
    cdp.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails.exception?.description ?? p.exceptionDetails.text));
    await cdp.send('Page.enable');
    await cdp.send('Page.navigate', { url: `${b.base}/demo` });
    const until = async (expr) => {
      for (let i = 0; i < 160; i += 1) {
        if (await cdp.evalJs(`Boolean(${expr})`)) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.fail(`Timed out: ${expr}`);
    };
    await until(`document.querySelector('[data-section="todos"] .todo-it')`);
    const first = await cdp.evalJs(`document.querySelector('[data-section="todos"] .todo-it').dataset.todo`);
    await cdp.evalJs(`document.querySelector('[data-section="todos"] .todo-ck').click()`);
    await until(`!document.querySelector('[data-section="todos"] .todo-it[data-todo="${first}"]')`);
    assert.deepEqual(errors, []);
  });
});

test('a cut tick receipt triggers a read instead of a second write', { skip }, async (t) => {
  const { b } = await board(t);
  const { evalJs, until, clean } = await page(t, b);
  await evalJs(`window.real = fetch; window.posts = 0; window.reads = 0;
    window.fetch = async (url, init) => {
      if (url === '/owner/todo/state') {
        if (++posts > 1) throw new TypeError('repeated');
        await real(url, init);
        return new Response('{"todo":');
      }
      if (url.startsWith('/owner/state')) reads++;
      return real(url, init);
    };
    ${row('Sign the form')}.querySelector('.todo-ck').click()`);
  await until(`reads && !${row('Sign the form')}`);
  assert.equal(await evalJs('posts'), 1);
  await clean();
});

test('unticking retires that undo even when the item is immediately set aside', { skip }, async (t) => {
  const { b } = await board(t);
  const { evalJs, until, toProject, clean } = await page(t, b);
  await toProject();
  const toast = '.ds-toast-stack__item:not([data-leaving])';
  const first = row('Sign the form'), second = row('Book the room');
  await evalJs(`window.firstRing = ${first}.querySelector('.todo-ck');
    window.secondRing = ${second}.querySelector('.todo-ck');
    firstRing.click(); secondRing.click(); firstRing.click()`);
  const messages = `[...document.querySelectorAll('${toast} .ds-toast-stack__msg')].map(el => el.textContent)`;
  assert.equal(await evalJs(messages + '.length'), 1);
  assert.doesNotMatch(await evalJs(messages + '[0]'), /2 ticked/);
  await evalJs(`secondRing.click(); ${first}.querySelector('.todo-tx').click();
    ${first}.querySelector('[data-todo-act="park"]').click()`);
  await until(`document.querySelector('[data-todo-fold="parked"] .sec-count')?.textContent === '1'`);
  assert.equal(await evalJs(messages + '.length'), 1);
  await clean();
});

test('an open fold picks up a replacement even when the count stays the same', { skip }, async (t) => {
  const { b, owner } = await board(t);
  const set = async (item, state) => {
    const r = await owner('POST', '/owner/todo/state', { project: 'web', id: item.id, rev: item.rev, state });
    assert.equal(r.status, 200);
    return r.data.todo;
  };
  const [one, two] = (await owner('GET', '/owner/state')).data.todos.items;
  const done = await set(one, 'done');
  const { evalJs, until, toProject, clean } = await page(t, b);
  await toProject();
  await evalJs(`document.querySelector('[data-todo-fold="done"]').click()`);
  const name = "document.querySelector('.todo-fold .todo-it:not(.gone) .todo-title')?.textContent";
  await until(name + ' === ' + JSON.stringify(one.title));
  await set(done, 'open');
  await set(two, 'done');
  await evalJs("document.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }))");
  await until(name + ' === ' + JSON.stringify(two.title));
  await clean();
});

async function todoPage(t) {
  const { b, owner } = await board(t);
  const page = await openBoardPage(t, b, { before: "if (self === top) localStorage.setItem('wb-project', 'web')" });
  await page.until("el('.todo-add input')");
  await page.evalJs(`window.add = text => {
    el('.todo-add input').value = text;
    el('.todo-add').requestSubmit();
  }`);
  return { b, owner, ...page };
}

for (const reason of ['add', 'refresh', 'peer expiry', 'logout', 'peer logout', 'replacement']) {
  test(`to-do text stays only in its original tab on expiry: ${reason}`, { skip }, async t => {
    const { b, evalJs, until, clean } = await todoPage(t);
    await evalJs(`window.posts = 0; const send = fetch;
      window.fetch = async (url, init) => {
        if (url === '/owner/todo/add' && ++posts === 1) throw new TypeError('offline');
        return send(url, init);
      };
      add('First pending')`);
    await until("el('.todo-it .todo-mark.bad')");
    await evalJs(`el('.todo-add input').value = 'Next pending';
      window.peerChange = newValue => {
        const key = 'wb-session', oldValue = localStorage.getItem(key);
        if (newValue === null) localStorage.removeItem(key);
        else localStorage.setItem(key, newValue);
        dispatchEvent(new StorageEvent('storage', { key, oldValue, newValue, storageArea: localStorage }));
      }`);
    if (reason === 'add' || reason === 'refresh') {
      await expireTokens(b.pool, 'session');
      await evalJs(reason === 'add' ? "el('.todo-add').requestSubmit()" : 'poll()');
    } else if (reason === 'logout') await evalJs("el('#logout-side').click()");
    else await evalJs(reason === 'peer expiry' ? "peerChange('')" : reason === 'replacement' ? "peerChange('replacement')" : 'peerChange(null)');
    await until("el('.sign-in-box')");
    const expired = ['add', 'refresh', 'peer expiry'].includes(reason);
    const recovered = "all('#todo-recovery textarea[readonly]').map(x => x.value)";
    assert.deepEqual(await evalJs(recovered), expired ? ['First pending', 'Next pending'] : []);
    assert.equal(await evalJs("JSON.stringify([localStorage, sessionStorage]).includes('pending')"), false);
    assert.equal(await evalJs('posts'), reason === 'add' ? 2 : 1);
    if (expired) {
      assert.equal(await evalJs("localStorage.getItem('wb-session')"), '');
      await evalJs(reason === 'refresh' ? 'peerChange(null)' : "peerChange('replacement')");
      assert.deepEqual(await evalJs(recovered), []);
    }
    await clean();
  });
}

test('leaving warns for to-do drafts, unconfirmed adds and recovered text only', { skip }, async t => {
  const { b, evalJs, until } = await todoPage(t);
  const canLeave = () => evalJs("dispatchEvent(new Event('beforeunload', { cancelable: true }))");
  assert.equal(await canLeave(), true);
  await evalJs("el('.todo-add input').value = 'Keep'; el('.todo-add input').dispatchEvent(new Event('input'))");
  assert.equal(await canLeave(), false);
  await evalJs("el('.todo-add input').value = ''; el('.todo-add input').dispatchEvent(new Event('input'))");
  assert.equal(await canLeave(), true);
  await evalJs(`const send = fetch;
    window.fetch = (url, init) => url === '/owner/todo/add' ? Promise.reject(new TypeError()) : send(url, init);
    add('Keep')`);
  await until("el('.todo-it .todo-mark.bad')");
  assert.equal(await canLeave(), false);
  await expireTokens(b.pool, 'session');
  await evalJs('poll()');
  assert.equal(await canLeave(), false);
  await evalJs("el('#todo-recovery button').click()");
  assert.equal(await canLeave(), true);
});

const todoAction = "el('.ds-toast-stack__item:not([data-leaving]) .ds-toast-stack__action')";
for (const target of ['parked', 'done', 'done with another edit']) {
  test(`a lost ${target} response preserves a subsequent Undo`, { skip }, async t => {
    const { evalJs, until, owner } = await todoPage(t);
    await evalJs(`const send = fetch;
      window.fetch = async (url, init) => {
        const response = await send(url, init);
        if (url === '/owner/todo/state' && !window.lose) {
          await new Promise(resolve => window.lose = resolve);
          throw new TypeError('lost');
        }
        if (url === '/owner/todo/state' && response.ok) window.saved = true;
        return response;
      };
      ${target.startsWith('done') ? "el('.todo-ck').click()" : "el('.todo-tx').click(); el('[data-todo-act=park]').click()"}`);
    await until('window.lose');
    if (target.includes('edit')) {
      const [item] = (await owner('GET', '/owner/todos?project=web&state=done')).data.items;
      for (const state of ['open', 'parked']) {
        const r = await owner('POST', '/owner/todo/state', { ...item, state });
        assert.equal(r.status, 200);
        item.rev = r.data.todo.rev;
      }
      await evalJs(`${todoAction}.click(); lose()`);
      await until("el('[data-todo-fold=parked] .sec-count').textContent === '1'");
      assert.equal(await evalJs(`Boolean(${todoAction})`), false);
      return;
    }
    await evalJs(`${todoAction}.click(); lose()`);
    await until(`${todoAction} && ${todoAction}.parentElement.textContent.includes('Sign the form')`);
    assert.equal((await owner('GET', '/owner/state')).data.todos.counts.web[target], 1);
    await evalJs(`${todoAction}.click()`);
    await until(`window.saved && ${row('Sign the form')} && !el('[data-todo-fold=${target}] .sec-count').textContent`);
    assert.ok((await owner('GET', '/owner/state')).data.todos.items.some(i => i.title === 'Sign the form'));
  });
}

for (const act of ['park', 'back']) {
  test(`offline ${act} restores the row and retries just that move`, { skip }, async t => {
    const { evalJs, until, owner } = await todoPage(t);
    const item = row('Sign the form');
    if (act === 'back') {
      const [todo] = (await owner('GET', '/owner/state')).data.todos.items;
      await owner('POST', '/owner/todo/state', { ...todo, state: 'parked' });
      await evalJs("poll()");
      await evalJs("el('[data-todo-fold=parked]').click()");
      await until(`${item}?.closest('.todo-fold')`);
    }
    await evalJs(`const send = fetch; window.writes = [];
      window.fetch = (url, init) => {
        if (url === '/owner/todo/state') writes.push(JSON.parse(init.body));
        if (!window.online) return Promise.reject(new TypeError('offline'));
        return send(url, init);
      };
      ${item}.querySelector('.todo-tx').click();
      ${item}.querySelector('[data-todo-act=${act}]').click()`);
    await until("!el('#load-error').hidden");
    assert.equal(await evalJs(`Boolean(${item}?.closest('.todo-fold')) && !!${item}`), act === 'back');
    assert.ok(await evalJs(`!!${item}`));
    await evalJs(`window.online = true; ${todoAction}.click()`);
    await until("writes.length === 2 && el('#load-error').hidden");
    const [first, second] = await evalJs('writes');
    assert.deepEqual(second, first);
    assert.equal((await owner('GET', '/owner/state')).data.todos.items.some(i => i.id === first.id), act === 'back');
  });
}

for (const mode of ['late', 'error', 'retry', 'unchanged']) {
  test(`fold read: ${mode}`, { skip }, async t => {
    const { owner, evalJs, until } = await todoPage(t);
    const set = async (todo, state) => (await owner('POST', '/owner/todo/state', { ...todo, state })).data.todo;
    const [one, two] = (await owner('GET', '/owner/state')).data.todos.items;
    const first = await set(one, 'parked');
    await evalJs('poll()');
    await evalJs(`const send = fetch; window.reads = 0;
      window.fetch = async (url, init) => {
        const r = await send(url, init);
        if (url.startsWith('/owner/todos?') && ++reads === 1) {
          await new Promise(resolve => window.release = resolve);
          if (['error', 'retry'].includes('${mode}')) throw new TypeError('offline');
        }
        return r;
      };
      el('[data-todo-fold=parked]').click()`);
    await until('window.release');
    if (mode === 'unchanged' || mode === 'retry') {
      await evalJs('release()');
      if (mode === 'retry') {
        await until("el('.todo-fold .todo-more:not([hidden])')");
        await evalJs('poll()');
      }
      await until("el('.todo-fold .todo-title')");
      await evalJs("window.titleNode = el('.todo-fold .todo-title').firstChild.firstChild");
      for (let i = 0; i < 3; i++) await evalJs('poll()');
      assert.deepEqual(await evalJs("[reads, titleNode === el('.todo-fold .todo-title').firstChild.firstChild]"), [mode === 'retry' ? 2 : 1, true]);
      return;
    }
    await set(first, 'open');
    await set(two, 'parked');
    await evalJs('poll()');
    await evalJs(`window.seen = [];
      new MutationObserver(() => seen.push(el('.todo-fold .todo-title')?.textContent))
        .observe(el('#main'), { childList: true, subtree: true });
      release()`);
    await until("reads > 1 && el('.todo-fold .todo-title')?.textContent === 'Book the room'");
    assert.equal(await evalJs("seen.includes('Sign the form')"), false);
  });
}

test('read-back confirms only the matching add even with identical titles', { skip }, async t => {
  const { evalJs, until, owner } = await todoPage(t);
  await evalJs(`const send = fetch; window.adds = [];
    window.fetch = async (url, init) => {
      if (url !== '/owner/todo/add') return send(url, init);
      adds.push(JSON.parse(init.body).cid);
      if (adds.length === 1) throw new TypeError('offline');
      const response = await send(url, init);
      if (adds.length === 2) throw new TypeError('lost');
      return response;
    };
    add('Extra')`);
  await until("el('.todo-it .todo-mark.bad')");
  await evalJs("add('Extra'); el('.todo-add input').value = 'Next'");
  await until("all('.todo-it:not(.gone):not([data-todo^=\"new:\"]) .todo-title').some(x => x.textContent === 'Extra')");
  assert.equal(await evalJs(`${titles}.filter(s => s === 'Extra').length`), 2);
  await evalJs("el('.todo-it:not(.gone) .todo-mark.bad').closest('button').click()");
  await until("!el('.todo-it:not(.gone)[data-todo^=\"new:\"]')");
  assert.deepEqual(await evalJs("[adds[2] === adds[0], el('.todo-add input').value]"), [true, 'Next']);
  assert.equal((await owner('GET', '/owner/state')).data.todos.items.filter(i => i.title === 'Extra').length, 2);
});

for (const act of ['park', 'back']) {
  test(`retrying a lost ${act} must not reverse a later move in another tab`, { skip }, async t => {
    const { owner, evalJs, until } = await todoPage(t);
    const item = row('Sign the form');
    if (act === 'back') {
      const [one] = (await owner('GET', '/owner/state')).data.todos.items;
      await owner('POST', '/owner/todo/state', { ...one, state: 'parked' });
      await evalJs('poll()');
      await evalJs("el('[data-todo-fold=parked]').click()");
      await until(`${item}?.closest('.todo-fold')`);
    }
    await evalJs(`const send = fetch; window.writes = [];
      window.fetch = async (url, init) => {
        const r = await send(url, init);
        if (url === '/owner/todo/state') {
          writes.push(r.status);
          if (writes.length === 1) {
            window.saved = (await r.json()).todo;
            throw new TypeError('lost');
          }
        }
        if (writes.length > 1 && url.startsWith('/owner/state')) window.checked = true;
        return r;
      };
      ${item}.querySelector('.todo-tx').click();
      ${item}.querySelector('[data-todo-act=${act}]').click()`);
    await until(`window.saved && ${todoAction}?.textContent === 'Try again'`);
    const saved = await evalJs('saved');
    const later = await owner('POST', '/owner/todo/state', { ...saved, state: act === 'park' ? 'open' : 'parked' });
    assert.equal(later.status, 200);
    await evalJs(`${todoAction}.click()`);
    await until('window.checked');
    assert.deepEqual(await evalJs('writes'), [200, 409]);
    assert.equal((await owner('GET', '/owner/state')).data.todos.items.some(i => i.id === saved.id), act === 'park');
    assert.match(await evalJs("el('#async-pill').textContent"), /changed.*choose again/i);
  });
}
