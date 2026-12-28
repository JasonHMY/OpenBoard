import assert from 'node:assert/strict';
import { test } from 'node:test';
import { startBoard } from './helpers.js';

test('GET /admin/questions matches the page questions with one read-only query', async (t) => {
  const board = await startBoard();
  t.after(() => board.close());
  await board.project('app');
  const token = await board.addAgent('asker');
  const gone = await board.addAgent('gone');
  const owner = await board.owner();
  const ok = async (by, name, input) => {
    const r = await board.act(by, name, input);
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data;
  };
  const card = (key, by = token) => ok(by, 'write_card', {
    project: 'app', key, base: null, title: `Card ${key}`, state: 'you', ask: `Ship ${key}?`, suggest: 'Yes', options: ['Yes', 'No'],
  });
  const ask = (question, fields = {}, by = token) => ok(by, 'ask_owner', { project: 'app', question, ...fields });
  const open = async () => (await owner('GET', '/owner/state')).data.questions;
  const find = async (body) => (await open()).find((q) => q.body === body);

  await card('plain');
  await card('old');
  await ok(token, 'write_card', { project: 'app', key: 'linked', base: null, title: 'Linked', state: 'doing' });
  await ask('No card?');
  await ask('About a card?', { key: 'linked' });
  await ask('Taken back?');
  await ask('Answered?');
  await card('revoked', gone);
  await ask('From a revoked agent?', {}, gone);

  const reply = async (body, extra = {}) => {
    const q = await find(body);
    const r = await owner('POST', '/owner/reply', { question_id: q.id_str, text: 'Yes', ...extra });
    assert.equal(r.status, 200, JSON.stringify(r.data));
    return r.data;
  };
  const undone = await reply('Taken back?', { undo_window_ms: 15000 });
  assert.equal((await owner('POST', '/owner/reply/undo', { reply_id: undone.reply_id_str })).status, 200);
  await reply('Answered?');
  assert.equal((await board.admin('POST', '/admin/agents/gone/revoke', {})).status, 200);
  // A card older than the newest 1000 is left out of the page's card list, but its question still needs a version.
  await board.pool.query("update cards set updated_at = '2000-01-01T00:00:00Z' where key = 'old'");
  for (let i = 0; i < 1000; i += 1) {
    await board.pool.query(
      `insert into cards (project_id, key, title, state, holder, version, updated_by)
       select id, $1, 'Filler', 'done', 'asker', 1, 'asker' from projects where name = 'app'`, [`filler-${i}`]);
  }

  const expected = await open();
  assert.deepEqual(
    expected.map((q) => q.body).sort(),
    ['About a card?', 'From a revoked agent?', 'No card?', 'Ship old?', 'Ship plain?', 'Ship revoked?', 'Taken back?'],
  );
  assert.ok(expected.every((q) => typeof q.question_version === 'string' && q.question_version !== 'undefined'));

  const query = board.pool.query.bind(board.pool);
  const seen = [];
  board.pool.query = (sql, params) => { seen.push(sql); return query(sql, params); };
  t.after(() => { board.pool.query = query; });
  const got = await board.admin('GET', '/admin/questions');
  board.pool.query = query;

  assert.equal(got.status, 200);
  assert.deepEqual(got.data, { questions: expected });
  assert.equal(seen.length, 1, `expected one query, got ${seen.length}`);
  assert.match(seen[0], /^\s*select\b/i);
});
