import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { findChrome, openBoardPage } from './chrome.js';
import { startBoard } from './helpers.js';
import { STRINGS } from '../public/i18n.js';

const skip = findChrome() ? false : 'Chrome not found';

async function board(t) {
  const b = await startBoard({ BOARD_TZ: 'UTC' });
  t.after(() => b.close());
  await b.project('web');
  const token = await b.addAgent('bot', { label: 'Build Bot' });
  await b.act(token, 'write_card', { project: 'web', key: 'busy', base: null, title: 'Busy card', state: 'doing' });
  return b;
}

// window.broken: 'net' for no connection, 'server' for a 500, nothing for a board that answers.
const breakable = (start) => `
  window.broken = ${JSON.stringify(start)};
  window.reads = 0;
  const realFetch = window.fetch;
  window.fetch = async (url, init) => {
    if (!String(url).startsWith('/owner/state')) return realFetch(url, init);
    window.reads += 1;
    if (window.broken === 'cut') return new Response('{"cards":');
    if (window.broken === 'net') throw new TypeError('offline');
    if (window.broken === 'server') return new Response('{}', { status: 500 });
    return realFetch(url, init);
  };`;
const notice = `el('#load-error')`;

describe('When the board cannot be read', () => {
  for (const how of ['net', 'server', 'cut']) {
    test(`a refresh that fails keeps what is shown and offers another try (${how})`, { skip }, async (t) => {
      const { evalJs, until, clean } = await openBoardPage(t, await board(t), { width: 390, height: 844, mobile: true, before: breakable('') });
      await until(`el('.card')`);
      assert.equal(await evalJs(`${notice}.hidden`), true);
      await evalJs(`window.broken = '${how}'; poll()`);
      await until(`!${notice}.hidden`);
      assert.deepEqual(await evalJs(`[${notice}.querySelector('span').textContent, el('#load-again').textContent, el('#load-again').offsetHeight >= 44, all('.card').length]`),
        [STRINGS.en.loadFailed, 'Try again', true, 1]);
      // Pressed while it still fails, it asks once more and stays.
      const reads = await evalJs('window.reads');
      await evalJs(`el('#load-again').click()`);
      // The button keeps focus while busy and ignores clicks until the previous read finishes.
      await until(`window.reads === ${reads + 1} && el('#load-again').ariaBusy === 'false' && !el('#load-again').disabled`);
      assert.deepEqual(await evalJs(`[${notice}.hidden, all('.card').length]`), [false, 1]);
      await evalJs(`window.broken = ''; el('#load-again').click()`);
      await until(`${notice}.hidden`);
      assert.equal(await evalJs('window.reads'), reads + 2);
      assert.equal(await evalJs(`all('.card').length`), 1);
      // It also goes away by itself.
      await evalJs(`window.broken = '${how}'; poll()`);
      await until(`!${notice}.hidden`);
      await evalJs(`window.broken = ''; poll()`);
      await until(`${notice}.hidden`);
      await clean();
    });

    test(`a first visit that fails says so and can be tried again (${how})`, { skip }, async (t) => {
      const { evalJs, until, clean } = await openBoardPage(t, await board(t), { before: `${breakable(how)} /* /owner/state */` });
      await until(`!${notice}.hidden`);
      assert.equal(await evalJs(`el('#main').textContent.includes(${JSON.stringify(STRINGS.en.signInTitle)})`), false, 'signed in, so it does not ask to sign in');
      await evalJs(`window.broken = ''; el('#load-again').click()`);
      await until(`${notice}.hidden && el('.card')`);
      await clean();
    });
  }
});

test('a dropped login request exits the waiting screen without replaying the link', { skip }, async (t) => {
  const { evalJs, until, clean } = await openBoardPage(t, await board(t), { before: `
    // No /owner/state until signed in.
    window.attempts = 0;
    window.fetch = async () => { attempts++; throw new TypeError('offline'); };` });
  await until("el('.sign-in-box .error-text') && window.poll");
  await evalJs('poll()');
  assert.deepEqual(await evalJs("[attempts, location.hash, el('.sign-in-box .error-text').textContent]"), [1, '', STRINGS.en.loginUnconfirmed]);
  await clean();
});

test('a slow refresh completes even when two more intervals elapse', { skip }, async (t) => {
  const { evalJs, until, clean } = await openBoardPage(t, await board(t));
  await evalJs(`window.beforeSlow = fetch; window.reads = 0;
    window.fetch = async (...args) => {
      reads++;
      const data = await (await beforeSlow(...args)).json();
      if (reads === 1) await new Promise(r => { window.release = r; });
      data.cards[0].title = 'Updated';
      return Response.json(data);
    };
    window.firstPoll = poll(); true`);
  await until('window.release');
  await evalJs('poll(); poll(); release(); firstPoll');
  await until("el('.card-title').textContent.includes('Updated')");
  assert.equal(await evalJs('reads'), 1);
  await clean();
});

test('a cut task receipt keeps the text and reads back without dispatching twice', { skip }, async (t) => {
  const { evalJs, until, clean } = await openBoardPage(t, await board(t));
  await evalJs(`window.original = fetch; window.posts = 0; window.reads = 0;
    window.fetch = async (url, init) => {
      if (url === '/owner/task') { posts++; await original(url, init); return new Response('{"ok":'); }
      if (url.startsWith('/owner/state')) reads++;
      return original(url, init);
    };
    el('#compose-toggle').click();
    el('#compose-text').value = 'Pick up order';
    el('#compose-form').requestSubmit()`);
  await until("reads && el('#compose-err').textContent && !el('#compose-send').disabled");
  assert.deepEqual(await evalJs("[posts, el('#compose-text').value]"), [1, 'Pick up order']);
  await clean();
});

test('session expiry during task verification leaves an in-memory copy only in this tab', { skip }, async (t) => {
  const { evalJs, until, clean } = await openBoardPage(t, await board(t));
  await evalJs(`window.original = fetch; window.posts = 0;
    window.fetch = async (url, init) => {
      if (url === '/owner/task') { posts++; return new Response('{"ok":'); }
      if (url.startsWith('/owner/state')) return Response.json({}, { status: 401 });
      return original(url, init);
    };
    el('#compose-toggle').click();
    el('#compose-text').value = 'Keep this task';
    el('#compose-form').requestSubmit()`);
  await until("el('.sign-in-box')");
  assert.deepEqual(await evalJs(`[posts, el('#recovered-task')?.value, el('#recovered-task')?.readOnly,
    JSON.stringify([localStorage, sessionStorage]).includes('Keep this task')]`), [1, 'Keep this task', true, false]);
  await evalJs("el('#task-recovery summary').click(); el('#task-recovery button').click()");
  assert.equal(await evalJs("!!el('#task-recovery')"), false);
  await clean();
});

test('a retry says which task or list it is about', { skip }, async (t) => {
  const b = await board(t);
  const owner = await b.owner();
  for (const text of ['Pick up order', 'Water the plants']) assert.equal((await owner('POST', '/owner/task', { project: 'web', text })).status, 200);
  const { evalJs, until, clean } = await openBoardPage(t, b, { before: `
    const realFetch = window.fetch;
    window.fetch = async (url, init) => {
      if (window.cutFold && String(url).startsWith('/owner/todos')) throw new TypeError('offline');
      return realFetch(url, init);
    };` });
  await evalJs(`el('[data-nav-key="view:questions"]').click()`);
  const retries = `all('.q-item button').filter((x) => x.textContent === ${JSON.stringify(STRINGS.en.taskRetry)}).map((x) => x.getAttribute('aria-label'))`;
  await until(`${retries}.length === 2`);
  assert.deepEqual((await evalJs(retries)).sort(), ['Retry web / Pick up order', 'Retry web / Water the plants']);

  // The list that could not be read: its button names it, and drops the name once it only shows older ones.
  const { data } = await owner('POST', '/owner/todo/add', { project: 'web', title: 'Old plan', cid: 'old-plan-1' });
  assert.equal((await owner('POST', '/owner/todo/state', { project: 'web', id: data.todo.id, rev: data.todo.rev, state: 'parked' })).status, 200);
  await evalJs(`poll()`);
  await evalJs(`el('[data-nav-key="proj:web"]').click(); window.cutFold = true`);
  const fold = `el('[data-todo-fold="parked"]')`;
  await until(`${fold}?.offsetHeight`);
  await evalJs(`${fold}.click()`);
  const more = `${fold}.closest('.todo-fold').querySelector('.todo-more')`;
  await until(`!${more}.hidden`);
  assert.deepEqual(await evalJs(`[${more}.textContent, ${more}.getAttribute('aria-label')]`),
    [STRINGS.en.tryAgain, `${STRINGS.en.tryAgain} ${await evalJs(`${fold}.firstElementChild.textContent`)}`]);
  await evalJs(`window.cutFold = false; ${more}.click()`);
  await until(`${more}.hidden`);
  assert.equal(await evalJs(`${more}.hasAttribute('aria-label')`), false);
  await clean();
});
