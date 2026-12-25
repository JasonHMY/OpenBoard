import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { findChrome, openBoardPage } from './chrome.js';
import { startBoard } from './helpers.js';

const skip = findChrome() ? false : 'Chrome not found';
const HOUR = 3600_000;
// A time zone where it is about noon now, so "earlier today" and "yesterday" both exist whenever this runs.
const noon = 12 - new Date().getUTCHours();
const NOON_TZ = `Etc/GMT${noon > 0 ? '-' : '+'}${Math.abs(noon)}`;
const day = (ahead) => new Date(Date.now() + noon * HOUR + ahead * 24 * HOUR).toISOString().slice(0, 10);

async function board(t) {
  const b = await startBoard({ BOARD_TZ: NOON_TZ });
  t.after(() => b.close());
  await b.project('web');
  await b.project('api');
  const token = await b.addAgent('bot', { label: 'Build Bot' });
  const act = async (action, input) => {
    const { status, data } = await b.act(token, action, input);
    assert.equal(status, 200, JSON.stringify(data));
    return data;
  };
  const write = (project, key, state, fields = {}) => act('write_card', { project, key, base: null, title: `Card ${key}`, state, ...fields });
  const todo = (project, title, ahead) => act('add_todo', { project, title, ...(ahead === undefined ? {} : { date: day(ahead) }) });
  return { b, write, todo };
}

// What the to-do list shows from top to bottom: a heading, a to-do with the project at its end, or the row for the rest.
const shown = `all('[data-section="todos"] > .todo-card > .todo-list > :not(.gone)').map((x) => x.matches('.todo-when') ? '# ' + x.textContent
  : x.matches('.todo-rest') ? '+ ' + x.textContent
    : x.querySelector('.todo-title').textContent + (x.querySelector('.todo-proj').textContent && ' @' + x.querySelector('.todo-proj').textContent))`;
const goTo = async ({ evalJs, until }, project) => {
  await evalJs(`all('#plist .nav-row').find((x) => x.querySelector('.nav-l').textContent === '${project}').click()`);
  await until(`el('#view-title').textContent === '${project}'`);
};

describe('Lists on the focus page', () => {
  test('project drafts survive refresh, failed reads and rebuilding the board', { skip }, async (t) => {
    const { b, todo } = await board(t);
    await todo('web', 'Existing', 0);
    const page = await openBoardPage(t, b);
    const { evalJs, clean } = page;
    const input = `el('.todo-add input')`;
    const write = (words) => evalJs(`${input}.value = '${words}'; ${input}.dispatchEvent(new Event('input', { bubbles: true }))`);
    await goTo(page, 'web');
    await write('first draft');
    await goTo(page, 'api');
    assert.equal(await evalJs(`${input}.value`), '');
    await write('second draft');
    await evalJs('poll()');
    await goTo(page, 'web');
    assert.equal(await evalJs(`${input}.value`), 'first draft');
    await evalJs(`(async () => {
      const send = window.fetch;
      window.fetch = () => Promise.reject(new TypeError('offline'));
      await poll();
      el('#lang-top').click();
      window.fetch = send;
    })()`);
    assert.equal(await evalJs(`${input}.value`), 'first draft');
    await evalJs(`el('#lang-top').click(); el('#vlist [data-nav-key="view:questions"]').click();`);
    await goTo(page, 'api');
    assert.equal(await evalJs(`${input}.value`), 'second draft');
    await goTo(page, 'web');
    assert.equal(await evalJs(`${input}.value`), 'first draft');
    await clean();
  });

  test('an unfocused to-do draft prevents automatic version reload', { skip }, async (t) => {
    const { b, todo } = await board(t);
    await todo('web', 'Existing', 0);
    const page = await openBoardPage(t, b);
    await goTo(page, 'web');
    const { evalJs, on } = page;
    const navigation = [];
    on('Page.frameRequestedNavigation', (e) => navigation.push(e.reason));
    await evalJs(`el('.todo-add input').value = 'unfinished'; el('.todo-add input').dispatchEvent(new Event('input', { bubbles: true }));
      el('#update-banner').hidden = false; document.dispatchEvent(new Event('visibilitychange'))`);
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.deepEqual(navigation, []);
    assert.equal(await evalJs(`el('.todo-add input')?.value`), 'unfinished');
  });

  test('to-dos of every project stand under their day for two weeks, the rest is one row', { skip }, async (t) => {
    const { b, todo } = await board(t);
    await todo('web', 'Late', -2);
    await todo('api', 'Today', 0);
    await todo('web', 'Tomorrow web', 1);
    await todo('api', 'Tomorrow api', 1);
    await todo('api', 'Last day in', 14);
    await todo('web', 'First day out', 15);
    await todo('web', 'Undated');
    const page = await openBoardPage(t, b);
    const { evalJs, until, clean } = page;
    const lines = async () => (await evalJs(shown)).map((x) => x.replace(/^# \d+ \w{3}$/, '# a day'));
    const near = ['# Now', 'Late @web', 'Today @api', '# tomorrow', 'Tomorrow web @web', 'Tomorrow api @api', '# a day', 'Last day in @api'];
    assert.deepEqual(await lines(), [...near, '+ 2 more']);
    assert.equal(await evalJs(`el('[data-section="todos"] .sec-count').textContent`), '7');
    await evalJs(`el('.todo-rest button').click()`);
    await until(`${shown}.includes('Undated @web')`);
    assert.deepEqual(await lines(), [...near, '# a day', 'First day out @web', '# No date', 'Undated @web', '+ Show fewer']);
    await evalJs(`el('.todo-rest button').click()`);
    await until(`!${shown}.includes('Undated @web')`);
    await clean();
  });

  test('a long to-do list of one project opens on its next two days; five are all shown', { skip }, async (t) => {
    const { b, todo } = await board(t);
    await todo('web', 'Now', 0);
    await todo('web', 'Next', 2);
    await todo('web', 'Next too', 2);
    await todo('web', 'Third day', 4);
    await todo('web', 'Undated');
    for (let i = 1; i <= 7; i += 1) await todo('api', `Plain ${i}`);
    const page = await openBoardPage(t, b);
    const { evalJs, until, send, clean } = page;
    const words = `${shown}.filter((x) => !x.startsWith('#'))`;
    await goTo(page, 'web');
    assert.deepEqual(await evalJs(words), ['Now', 'Next', 'Next too', 'Third day', 'Undated']);
    // The sixth makes it long. The one just written is not hidden from the one who wrote it.
    await evalJs(`el('.todo-add input').focus()`);
    await send('Input.insertText', { text: 'Sixth' });
    await evalJs(`el('.todo-add').requestSubmit()`);
    await until(`${words}.includes('Sixth')`);
    assert.deepEqual(await evalJs(words), ['Now', 'Next', 'Next too', 'Third day', 'Undated', 'Sixth', '+ Show fewer']);
    await evalJs(`el('.todo-rest button').click()`);
    await until(`${words}.at(-1) === '+ 3 more'`);
    assert.deepEqual(await evalJs(words), ['Now', 'Next', 'Next too', '+ 3 more']);
    // With no day on any of them, the first five stand for the rest.
    await goTo(page, 'api');
    assert.deepEqual((await evalJs(words)).slice(-2), ['Plain 5', '+ 2 more']);
    await clean();
  });

  test('what waits is sorted by its day, overdue first and undated last', { skip }, async (t) => {
    const { b, write } = await board(t);
    const due = (hours) => ({ due_at: new Date(Date.now() + hours * HOUR).toISOString() });
    await write('web', 'later', 'waiting', due(72));
    await write('web', 'late', 'waiting', due(-48));
    await write('api', 'soon', 'waiting', due(24));
    await write('web', 'some-day', 'waiting');
    const { evalJs, clean } = await openBoardPage(t, b);
    assert.deepEqual(await evalJs(`all('[data-section="waiting"] .card').map((x) => [x.dataset.card, Boolean(x.querySelector('.overdue'))])`),
      [['web/late', true], ['api/soon', false], ['web/later', false], ['web/some-day', false]]);
    await clean();
  });

  test('finished work is a row a project until one is opened', { skip }, async (t) => {
    const { b, write } = await board(t);
    for (const [project, key, hours] of [['web', 'a', 3], ['web', 'b', 4], ['api', 'c', 5], ['api', 'd', 40]]) {
      await write(project, key, 'done');
      await b.pool.query('update cards set updated_at = $2 where key = $1', [key, new Date(Date.now() - hours * HOUR).toISOString()]);
    }
    const page = await openBoardPage(t, b);
    const { evalJs, until, clean } = page;
    const rows = (section) => evalJs(`all('[data-section="${section}"] .done-row').map((x) => [x.querySelector('.nav-l').textContent, x.querySelector('.sec-count').textContent, x.getAttribute('aria-expanded')])`);
    const cards = (section) => evalJs(`all('[data-section="${section}"] .card').map((x) => x.dataset.card)`);
    await evalJs(`all('[data-section="done-today"] .fold-head, [data-section="done-before"] .fold-head').forEach((x) => x.click())`);
    assert.deepEqual([await rows('done-today'), await cards('done-today')], [[['web', '2', 'false'], ['api', '1', 'false']], []]);
    assert.deepEqual([await rows('done-before'), await cards('done-before')], [[['api', '1', 'false']], []]);
    await evalJs(`el('[data-section="done-today"] .done-row').click()`);
    await until(`el('[data-section="done-today"] .card')`);
    assert.deepEqual(await cards('done-today'), ['web/a', 'web/b']);
    assert.equal(await evalJs(`all('[data-section="done-today"] .card-proj').length`), 0, 'the row already names the project');
    await evalJs(`poll()`);
    assert.deepEqual(await cards('done-today'), ['web/a', 'web/b'], 'still open after a refresh');
    // On the page of one project the cards stand as before.
    await goTo(page, 'web');
    assert.deepEqual([await rows('done-today'), await cards('done-today')], [[], ['web/a', 'web/b']]);
    await clean();
  });
});

describe('The demo shows the lists', () => {
  test('decisions, days, finished work by project, a long list and all projects', { skip }, async (t) => {
    const b = await startBoard();
    t.after(() => b.close());
    const page = await openBoardPage(t, b, { demo: true });
    const { evalJs, until, clean } = page;
    assert.equal(await evalJs(`el('.batch-row').textContent`), '3 have a suggestion');
    assert.match((await evalJs(shown)).at(-1), /^\+ \d more$/);
    assert.ok((await evalJs(shown)).includes('# tomorrow'));
    await evalJs(`el('[data-section="done-before"] .fold-head').click()`);
    assert.ok(await evalJs(`all('[data-section="done-before"] .done-row').length >= 3`));
    await goTo(page, 'Web App');
    assert.match((await evalJs(shown)).at(-1), /^\+ \d more$/);
    await evalJs(`all('#vlist .nav-row')[0].click(); el('.batch-row').click(); el('#batch-all').click(); el('#batch-send').click()`);
    await until(`el('.ds-toast-stack__msg')?.textContent === '3 answered as suggested'`);
    await evalJs(`el('.ds-toast-stack__action').click()`);
    await until(`el('.batch-row')?.textContent === '3 have a suggestion'`);
    assert.ok(await evalJs(`(el('#all-projects').click(), all('#projects-sheet .nav-row').length)`) >= 7);
    await clean();
  });
});
