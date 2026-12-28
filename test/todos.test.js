import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createDemoStore } from '../public/demo-data.js';
import { sha256 } from '../src/secrets.js';
import { startBoard } from './helpers.js';

const ago = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();

async function setup(t) {
  const b = await startBoard();
  t.after(() => b.close());
  await b.project('web');
  await b.project('docs');
  const token = await b.addAgent('builder');
  const owner = await b.owner();
  const add = async (title, fields = {}) => {
    const { status, data } = await b.act(token, 'add_todo', { project: 'web', title, ...fields });
    assert.equal(status, 200, JSON.stringify(data));
    return data.todo;
  };
  const press = async (todo, state) => {
    const { status, data } = await owner('POST', '/owner/todo/state', { project: todo.project, id: todo.id, rev: todo.rev, state });
    assert.equal(status, 200, JSON.stringify(data));
    return data.todo;
  };
  const jot = async (title, fields = {}) => {
    const { status, data } = await owner('POST', '/owner/todo/add', { project: 'web', title, ...fields });
    assert.equal(status, 200, JSON.stringify(data));
    return data.todo;
  };
  const card = async (key, by = token, fields = {}) => {
    const { status, data } = await b.act(by, 'write_card', { project: 'web', key, base: null, title: `Card ${key}`, state: 'doing', ...fields });
    assert.equal(status, 200, JSON.stringify(data));
  };
  // Lets the quiet minute pass without waiting for it.
  const age = (seconds = 61) => b.pool.query('update todos set pressed_at = $1, untold_at = $1 where untold_at is not null', [ago(seconds)]);
  const inbox = async (by = token) => {
    const { status, data } = await b.act(by, 'fetch_replies', {});
    assert.equal(status, 200, JSON.stringify(data));
    return data.replies;
  };
  const state = async () => (await owner('GET', '/owner/state')).data;
  return { b, token, owner, add, press, jot, card, age, inbox, state };
}

describe('To-dos: what the owner adds, ticks and sees', () => {
  test('the owner jots one down; sending the same press twice adds one', async (t) => {
    const { jot, state } = await setup(t);
    const one = await jot('Call the venue', { cid: 'press-1' });
    assert.equal(typeof one.id, 'string');
    assert.deepEqual([one.project, one.title, one.state, one.by, one.added_by, one.rev, one.date], ['web', 'Call the venue', 'open', 'owner', 'owner', 1, null]);
    assert.equal((await jot('Call the venue', { cid: 'press-1' })).id, one.id);
    const { todos } = await state();
    assert.deepEqual(todos.items.map((i) => i.title), ['Call the venue']);
    assert.deepEqual(todos.counts, {});
    assert.equal(todos.items[0].cid, 'press-1');
  });

  test('folded versions join rows in numeric id order without SQL that older SQLite lacks', async (t) => {
    const { b, add, jot, press, card, state } = await setup(t);
    await card('source');
    const made = [await add('From a card', { card: 'source' })];
    for (let i = 2; i <= 11; i += 1) made.push(await jot(`Item ${i}`));
    assert.deepEqual(made.map((x) => Number(x.id)), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    // Pressed out of order, so only the query can put them right. As text, 10 would sort before 2.
    for (const i of [10, 2, 1]) await press(made[i - 1], 'done');
    await press(made[10], 'parked');

    // string_agg and ORDER BY inside an aggregate need SQLite 3.44.
    const query = b.pool.query.bind(b.pool);
    const seen = [];
    b.pool.query = (sql, params) => { seen.push(sql); return query(sql, params); };
    t.after(() => { b.pool.query = query; });
    const { todos } = await state();
    b.pool.query = query;
    assert.deepEqual(seen.filter((sql) => /\bstring_agg\b/i.test(sql)), []);

    assert.deepEqual(todos.counts, { web: { done: 3, parked: 1, dropped: 0 } });
    assert.deepEqual(todos.versions, {
      'web done': sha256('1:2:1,2:2:0,10:2:0[]'),
      'web parked': sha256('11:2:0[]'),
    });
  });

  test('a tick is kept, counted, and undone; an old revision is refused with the row as it is now', async (t) => {
    const { add, press, owner, state } = await setup(t);
    const one = await add('Sign the form');
    const done = await press(one, 'done');
    assert.deepEqual([done.state, done.by, done.rev], ['done', 'owner', 2]);
    assert.equal((await press(one, 'done')).rev, 2, 'the same press again changes nothing');
    const stale = await owner('POST', '/owner/todo/state', { project: 'web', id: one.id, rev: 1, state: 'parked' });
    assert.equal(stale.status, 409);
    assert.equal(stale.data.error, 'todo_changed');
    assert.equal(stale.data.todo.state, 'done');
    let { todos } = await state();
    assert.deepEqual(todos.items, []);
    assert.deepEqual(todos.counts, { web: { parked: 0, done: 1, dropped: 0 } });
    assert.equal((await press(done, 'open')).state, 'open');
    ({ todos } = await state());
    assert.deepEqual(todos.items.map((i) => i.state), ['open']);
  });

  test('set aside, done and dropped are read a page at a time, last changed first', async (t) => {
    const { b, add, press, owner } = await setup(t);
    for (let i = 0; i < 52; i += 1) await press(await add(`Item ${i}`), 'done');
    const first = await owner('GET', '/owner/todos?project=web&state=done');
    assert.equal(first.status, 200, JSON.stringify(first.data));
    assert.equal(first.data.items.length, 50);
    assert.equal(first.data.items[0].title, 'Item 51');
    const rest = await owner('GET', `/owner/todos?project=web&state=done&cursor=${encodeURIComponent(first.data.next)}`);
    assert.deepEqual(rest.data.items.map((i) => i.title), ['Item 1', 'Item 0']);
    assert.equal(rest.data.next, null);
    assert.equal((await owner('GET', '/owner/todos?project=web&state=open')).status, 400);
    assert.equal((await b.act('nope', 'list_todos', { project: 'web' })).status, 401);
  });

  test('a finished source card leaves its to-do, with the card title beside it', async (t) => {
    const { b, token, add, card, state } = await setup(t);
    await card('launch');
    const one = await add('Press the publish button', { card: 'launch' });
    assert.deepEqual([one.card, one.card_title], ['launch', 'Card launch']);
    const base = (await b.act(token, 'read_card', { project: 'web', key: 'launch' })).data.card.write_base;
    await b.act(token, 'write_card', { project: 'web', key: 'launch', base, state: 'done' });
    assert.deepEqual((await state()).todos.items.map((i) => i.title), ['Press the publish button']);
  });
});

describe('To-dos: what an agent may write', () => {
  test('adds, edits and lists; the same one again is not added twice', async (t) => {
    const { b, token, add, press } = await setup(t);
    const one = await add('Check the invoice', { note: 'The blue folder', date: '2030-01-02', word: 'at work', link: 'https://example.com/invoice' });
    assert.deepEqual([one.by, one.added_by, one.date, one.word, one.link], ['agent', 'builder', '2030-01-02', 'at work', 'https://example.com/invoice']);
    const again = await b.act(token, 'add_todo', { project: 'web', title: 'Check the invoice' });
    assert.deepEqual([again.data.existing, again.data.todo.id], [true, one.id]);
    const edited = await b.act(token, 'edit_todo', { project: 'web', id: one.id, rev: 1, note: null, link: null, copy: 'Paid, thanks.', date: null, word: null });
    assert.equal(edited.status, 200, JSON.stringify(edited.data));
    assert.deepEqual([edited.data.todo.note, edited.data.todo.link, edited.data.todo.copy, edited.data.todo.rev], [null, null, 'Paid, thanks.', 2]);
    assert.equal((await b.act(token, 'edit_todo', { project: 'web', id: one.id, rev: 1, title: 'x' })).data.why, 'stale-base');
    const list = await b.act(token, 'list_todos', { project: 'web' });
    assert.deepEqual(list.data.todos.map((i) => i.id), [one.id]);
    // What the owner will not do does not come back by being asked again.
    await press({ ...one, rev: 2 }, 'dropped');
    assert.equal((await b.act(token, 'add_todo', { project: 'web', title: 'Check the invoice' })).data.todo.state, 'dropped');
    assert.deepEqual((await b.act(token, 'list_todos', { project: 'web', state: 'dropped' })).data.todos.map((i) => i.id), [one.id]);
  });

  test('bad input is refused and nothing is written', async (t) => {
    const { b, token, state } = await setup(t);
    const bad = async (fields, why = 'invalid-input') => {
      const r = await b.act(token, 'add_todo', { project: 'web', title: 'ok', ...fields });
      assert.equal(r.data.why, why, JSON.stringify([fields, r.data]));
    };
    await bad({ title: '' });
    await bad({ title: 'x'.repeat(81) });
    await bad({ title: 'two\nlines' });
    await bad({ date: '2030-02-30' });
    await bad({ date: 'tomorrow' });
    await bad({ link: 'http://example.com' });
    await bad({ link: 'https://user:pw@example.com' });
    await bad({ link: 'https://example.com', copy: 'both' });
    await bad({ note: 'x'.repeat(601) });
    await bad({ word: 'x'.repeat(21) });
    await bad({ card: 'missing' }, 'not-found');
    await bad({ surprise: true });
    await bad({ note: `token wba_${'a'.repeat(43)}` }, 'credential_blocked');
    await bad({ project: 'nowhere' }, 'not-found');
    assert.deepEqual((await state()).todos.items, []);
  });

  test('marks one done with proof; once the owner has touched it, it stays theirs', async (t) => {
    const { b, token, add, press, state } = await setup(t);
    const one = await add('Upload the photos');
    const done = (id, proof) => b.act(token, 'complete_todo', { project: 'web', id, ...(proof ? { proof } : {}) });
    assert.equal((await done(one.id)).data.why, 'invalid-input');
    const marked = await done(one.id, 'The gallery shows 40 new photos.');
    assert.deepEqual([marked.data.todo.state, marked.data.todo.by, marked.data.todo.proof], ['done', 'agent', 'The gallery shows 40 new photos.']);
    assert.equal((await done(one.id, 'again')).status, 200, 'saying it twice is fine');
    const back = await press(marked.data.todo, 'open');
    assert.deepEqual([back.by, back.proof], ['owner', null]);
    const refused = await done(one.id, 'still there');
    assert.deepEqual([refused.status, refused.data.why, refused.data.todo.state], [409, 'owner_decided', 'open']);
    const two = await add('Book the room');
    await press(two, 'parked');
    assert.equal((await done(two.id, 'booked')).data.why, 'owner_decided');
    assert.equal((await done('999999', 'x')).data.why, 'not-found');
    assert.equal((await b.act(token, 'complete_todo', { project: 'docs', id: one.id, proof: 'x' })).data.why, 'not-found');
    assert.deepEqual((await state()).todos.items.map((i) => i.state), ['open']);
  });

  test('cannot retitle what the owner wrote, or edit what is finished', async (t) => {
    const { b, token, jot, press } = await setup(t);
    const own = await jot('Water the plants');
    const edit = (fields) => b.act(token, 'edit_todo', { project: 'web', id: own.id, rev: own.rev, ...fields });
    assert.equal((await edit({ title: 'Something else' })).data.why, 'invalid-input');
    const noted = await edit({ note: 'Balcony too' });
    assert.equal(noted.data.todo.note, 'Balcony too');
    await press(noted.data.todo, 'done');
    assert.equal((await b.act(token, 'edit_todo', { project: 'web', id: own.id, rev: 3, note: 'late' })).data.why, 'not_open');
  });

  test('the switches cover to-dos, and MCP offers the same four tools', async (t) => {
    const { b, token, owner } = await setup(t);
    const call = async (name, args) => (await b.mcp(token, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).data.result;
    const made = await call('add_todo', { project: 'web', title: 'Through MCP' });
    assert.equal(made.structuredContent.todo.title, 'Through MCP');
    assert.equal((await owner('POST', '/owner/agents/access', { id: 'builder', switch: 'write', on: false })).status, 200);
    assert.equal((await b.act(token, 'add_todo', { project: 'web', title: 'no' })).status, 403);
    assert.equal((await b.act(token, 'list_todos', { project: 'web' })).status, 200);
    assert.equal((await owner('POST', '/owner/agents/access', { id: 'builder', switch: 'read', on: false })).status, 200);
    assert.equal((await b.act(token, 'list_todos', { project: 'web' })).status, 403);
  });

  test('a permission list written before to-dos still covers them, and write without read sees no text', async (t) => {
    const { b } = await setup(t);
    const old = await b.addAgent('old-list', {
      permissions: { v: 1, projects: '*', actions: ['list_cards', 'read_card', 'write_card'] },
    });
    assert.equal((await b.act(old, 'add_todo', { project: 'web', title: 'Old list' })).status, 200);
    assert.equal((await b.act(old, 'list_todos', { project: 'web' })).status, 200);
    const blind = await b.addAgent('write-only', { permissions: { v: 1, projects: '*', actions: ['write_card'] } });
    const r = await b.act(blind, 'add_todo', { project: 'web', title: 'Old list' });
    assert.equal(r.status, 200);
    assert.deepEqual(Object.keys(r.data.todo).sort(), ['id', 'project', 'rev', 'state']);
  });

  test('listing cards without reading them does not open the to-dos', async (t) => {
    const { b } = await setup(t);
    const lister = await b.addAgent('lister', { permissions: { v: 1, projects: '*', actions: ['list_projects', 'list_cards'] } });
    assert.equal((await b.act(lister, 'list_todos', { project: 'web' })).status, 403);
  });

  test('once the owner has pressed one, no agent can put other words under that press', async (t) => {
    const { b, token, add, press, age, inbox, state } = await setup(t);
    const parked = await press(await add('Sign the form'), 'parked');
    const previous = (await state()).todos.versions['web parked'];
    const r = await b.act(token, 'edit_todo', { project: 'web', id: parked.id, rev: parked.rev, title: 'Ship it to production now' });
    assert.equal(r.status, 400, JSON.stringify(r.data));
    assert.equal((await b.act(token, 'edit_todo', { project: 'web', id: parked.id, rev: parked.rev, note: 'Both pages' })).status, 200);
    assert.notEqual((await state()).todos.versions['web parked'], previous);
    await age();
    const { text } = (await inbox())[0];
    assert.match(text, /Set aside: "Sign the form"\n/);
    assert.match(text, /not an instruction/);
  });

  test('the title of the source card goes only to an agent that may read cards', async (t) => {
    const { b, add, card } = await setup(t);
    await card('secret-plan');
    const one = await add('From a card', { card: 'secret-plan' });
    assert.equal(one.card_title, 'Card secret-plan');
    const narrow = await b.addAgent('todo-only', {
      permissions: { v: 1, projects: '*', actions: ['list_todos', 'add_todo', 'edit_todo', 'complete_todo'] },
    });
    const listed = (await b.act(narrow, 'list_todos', { project: 'web' })).data.todos[0];
    const again = (await b.act(narrow, 'add_todo', { project: 'web', title: 'From a card', card: 'secret-plan' })).data.todo;
    const stale = (await b.act(narrow, 'edit_todo', { project: 'web', id: one.id, rev: 9, note: 'x' })).data.todo;
    assert.deepEqual([listed, again, stale].map((x) => [x.card, x.card_title]), Array(3).fill(['secret-plan', null]));
  });
});

describe('To-dos: telling the agent', () => {
  for (const [project, count] of [['docs', 999], ['docs', 1000], ['web', 1000]]) {
    test(`a backlog of ${count} for another recipient in ${project} hides no open item or notice`, async (t) => {
      const { b, card, jot, age, inbox, state } = await setup(t);
      const other = await b.addAgent('other');
      await card('recent', other);
      await card('current');
      await b.pool.query(
        `with recursive seq(n) as (select 1 union all select n + 1 from seq where n < $1)
         insert into todos (project_id, title, due_on, added_by, state, changed_by, rev, untold_at, pressed_at)
         select p.id, 'Backlog', '2030-01-01', 'other', 'open', 'owner', 1, now(), now()
         from projects p cross join seq where p.name = $2`, [count, project]);
      const item = await jot('Undated');
      await age();
      const visible = async () => (await state()).todos.items.some((x) => x.id === item.id);
      const first = await inbox();
      const second = await inbox();
      assert.deepEqual([await visible(), first.length, second.length], [true, 1, 1]);
      assert.equal(first[0].reply_id, second[0].reply_id);
      assert.match(first[0].text, /Undated/);
      assert.doesNotMatch(first[0].text, /Backlog/);
      await b.pool.query("update todos set state = 'done', told = 'done' where id = (select min(id) from todos)");
      assert.equal(await visible(), true);
      const [batch] = await inbox(other);
      assert.equal(batch.text.match(/Backlog/g).length, 100);
    });
  }

  test('three ticks reach the card holder as one message, after a quiet minute', async (t) => {
    const { b, add, card, press, age, inbox, state } = await setup(t);
    const other = await b.addAgent('other');
    await card('launch', other);
    await card('later-card');
    const items = [];
    for (const title of ['First', 'Second', 'Third']) items.push(await add(title, { card: 'launch' }));
    for (const item of items) await press(item, 'done');
    assert.deepEqual(await inbox(other), [], 'not before the quiet minute');
    await age();
    assert.deepEqual(await inbox(), [], 'the one who added them does not hold the card');
    const told = await inbox(other);
    assert.equal(told.length, 1);
    assert.deepEqual([told[0].message_type, told[0].project, told[0].key], ['task', 'web', null]);
    assert.match(told[0].text, /Done: "First"; "Second"; "Third"/);
    assert.match(told[0].text, /From cards: launch/);
    assert.match(told[0].text, /no reply is needed/i);
    assert.match(told[0].text, /does not approve/);
    assert.equal((await inbox(other)).length, 1, 'the same one until it is acknowledged');
    await b.act(other, 'ack_replies', { receipts: [{ reply_id: told[0].reply_id, status: 'delivered' }] });
    assert.deepEqual(await inbox(other), []);
    assert.equal((await state()).open_tasks.length, 0);
  });

  test('taken back before it left, nothing is said; taken back after, a correction is', async (t) => {
    const { b, token, add, press, age, inbox } = await setup(t);
    const one = await add('Flip the switch');
    await press(await press(one, 'done'), 'open');
    await age();
    assert.deepEqual(await inbox(), []);
    const two = await add('Post the parcel');
    const done = await press(two, 'done');
    await age();
    const [first] = await inbox();
    assert.match(first.text, /Done: "Post the parcel"/);
    await b.act(token, 'ack_replies', { receipts: [{ reply_id: first.reply_id, status: 'delivered' }] });
    await press(done, 'open');
    await age();
    const [second] = await inbox();
    assert.match(second.text, /Back on the list: "Post the parcel"/);
    assert.doesNotMatch(second.text, /Flip the switch/);
  });

  test('keeping on ticking does not hold a message back forever', async (t) => {
    const { b, add, press, inbox } = await setup(t);
    await press(await add('Old tick'), 'done');
    await b.pool.query('update todos set untold_at = $1 where untold_at is not null', [ago(601)]);
    assert.match((await inbox())[0].text, /Done: "Old tick"/);
  });

  test('what the owner adds, sets aside or drops is said; added and dropped before anyone heard is not', async (t) => {
    const { b, token, add, jot, press, age, inbox } = await setup(t);
    await press(await add('Order chairs'), 'parked');
    await press(await add('Paint the wall'), 'dropped');
    await jot('Feed the cat');
    await press(await jot('Never mind'), 'dropped');
    await press(await jot('Already sorted'), 'done');
    await age();
    const [told] = await inbox();
    assert.match(told.text, /Set aside: "Order chairs"\n/);
    assert.match(told.text, /Will not do: "Paint the wall"\n/);
    assert.match(told.text, /Added by the owner: "Feed the cat"; "Already sorted" \(done\)\n/);
    assert.doesNotMatch(told.text, /Never mind/);
    await b.act(token, 'ack_replies', { receipts: [{ reply_id: told.reply_id, status: 'delivered' }] });
    await age();
    assert.deepEqual(await inbox(), []);
  });

  test('with no card, the agent that added it hears; once it is gone, whoever last worked in the project', async (t) => {
    const { b, token, add, card, press, age, inbox } = await setup(t);
    const second = await b.addAgent('second');
    const third = await b.addAgent('third');
    await card('recent', third);
    await press(await add('Mine'), 'done');
    await age();
    assert.deepEqual(await inbox(third), []);
    assert.match((await inbox())[0].text, /Done: "Mine"/);
    const orphan = await add('Orphan');
    await press(orphan, 'done');
    await age();
    assert.equal((await b.admin('POST', '/admin/agents/builder/revoke', {})).status, 200);
    assert.equal((await b.act(token, 'fetch_replies', {})).status, 401);
    assert.deepEqual(await inbox(second), []);
    assert.match((await inbox(third))[0].text, /Done: "Orphan"/);
  });

  test('one the owner added in a project with no cards still reaches an agent', async (t) => {
    const { b, jot, age, inbox } = await setup(t);
    const second = await b.addAgent('second');
    await jot('Nobody holds a card here', { project: 'docs' });
    await age();
    assert.match((await inbox(second))[0].text, /Added by the owner: "Nobody holds a card here"/);
    assert.deepEqual(await inbox(), []);
  });

  test('an agent not seen for a week is passed over while another is around', async (t) => {
    const { b, token, add, card, press, age, inbox } = await setup(t);
    const second = await b.addAgent('second');
    await card('held', token);
    await press(await add('Waiting on a gone agent', { card: 'held' }), 'done');
    await age();
    const seen = (days) => b.pool.query('update agents set last_seen_at = $1 where id = $2', [ago(days * 86_400), 'builder']);
    await seen(6);
    assert.deepEqual(await inbox(second), [], 'a few days away is still the one to tell');
    await seen(8);
    assert.match((await inbox(second))[0].text, /Done: "Waiting on a gone agent"/);
  });

  test('a message that could not be told or did not arrive is marked on its item; the tick stays', async (t) => {
    const { b, token, owner, jot, add, press, age, inbox, state } = await setup(t);
    await press(await add('Delivered badly'), 'done');
    await age();
    const [told] = await inbox();
    await b.act(token, 'ack_replies', { receipts: [{ reply_id: told.reply_id, status: 'failed', refusal: 'no session' }] });
    let done = (await owner('GET', '/owner/todos?project=web&state=done')).data.items;
    assert.deepEqual([done[0].state, done[0].problem], ['done', 'not_delivered']);
    assert.deepEqual((await state()).todos.items.map((i) => [i.title, i.problem]), [['Delivered badly', 'not_delivered']]);
    await b.admin('POST', '/admin/agents/builder/revoke', {});
    await press(await jot('Nobody to tell'), 'done');
    done = (await owner('GET', '/owner/todos?project=web&state=done')).data.items;
    assert.deepEqual([done[0].title, done[0].problem], ['Nobody to tell', 'no_agent']);
  });

  test('a failed retry marks every linked item but leaves a newer notice alone', async (t) => {
    const { b, token, owner, jot, press, age, inbox, state } = await setup(t);
    const receipt = async (reply, status) => {
      const info = { reply_id: reply.reply_id, status, ...(status === 'failed' ? { refusal: 'offline' } : {}) };
      assert.equal((await b.act(token, 'ack_replies', { receipts: [info] })).status, 200);
    };
    const retry = async (reply) => {
      const { status, data } = await owner('POST', '/owner/task/retry', { task_id: reply.reply_id });
      assert.equal(status, 200);
      const [next] = await inbox();
      assert.equal(String(next.reply_id), data.task_id_str);
      return next;
    };
    const marks = async () => (await state()).todos.items.filter((x) => x.problem === 'not_delivered').map((x) => x.title).sort();
    await jot('First');
    await jot('Second');
    const third = await jot('Third');
    await age();
    const [first] = await inbox();
    await receipt(first, 'failed');
    assert.deepEqual(await marks(), ['First', 'Second', 'Third']);
    await press(third, 'done');
    await age();
    await receipt((await inbox())[0], 'delivered');
    const second = await retry(first);
    assert.deepEqual(await marks(), []);
    await receipt(second, 'failed');
    assert.deepEqual(await marks(), ['First', 'Second']);
    await receipt(await retry(second), 'delivered');
    assert.deepEqual(await marks(), []);
  });

  test('one the agent then finishes has nothing left to tell, so its mark goes', async (t) => {
    const { b, token, jot, age, inbox, state } = await setup(t);
    const one = await jot('Already handled');
    await age();
    const [told] = await inbox();
    await b.act(token, 'ack_replies', { receipts: [{ reply_id: told.reply_id, status: 'failed', refusal: 'no session' }] });
    assert.deepEqual((await state()).todos.items.map((i) => i.problem), ['not_delivered']);
    const done = await b.act(token, 'complete_todo', { project: 'web', id: one.id, proof: 'Checked' });
    assert.equal(done.data.todo.problem, null, JSON.stringify(done.data));
    assert.deepEqual((await state()).todos.items, []);
  });

  test('an agent whose reading is off is told nothing, even when it is the only one around', async (t) => {
    const { b, token, add, press, age, inbox, state } = await setup(t);
    await press(await add('Private wording'), 'done');
    await age();
    const writer = await b.addAgent('write-only', { permissions: { v: 1, projects: '*', actions: ['write_card', 'fetch_replies', 'ack_replies'] } });
    assert.equal((await b.admin('POST', '/admin/agents/builder/revoke', {})).status, 200);
    assert.deepEqual(await inbox(writer), []);
    assert.deepEqual((await state()).todos.items.map((i) => i.problem), ['no_agent']);
  });

  test('two fetches at once make one message', async (t) => {
    const { add, press, age, inbox } = await setup(t);
    await press(await add('Once'), 'done');
    await age();
    const both = await Promise.all([inbox(), inbox()]);
    const ids = new Set(both.flat().map((r) => r.reply_id_str));
    assert.equal(ids.size, 1);
    assert.equal((await inbox()).length, 1);
  });
});

describe('To-dos in the demo', () => {
  test('the demo keeps to-dos in memory with the same answers as the server', async () => {
    const demo = createDemoStore({ latencyMs: 0 });
    const state = async () => (await demo.handle('/owner/state')).data;
    const start = await state();
    assert.ok(start.todos.items.length >= 3);
    const one = start.todos.items[0];
    const ticked = await demo.handle('/owner/todo/state', { project: one.project, id: one.id, rev: one.rev, state: 'done' });
    assert.equal(ticked.data.todo.state, 'done');
    assert.equal((await demo.handle('/owner/todo/state', { project: one.project, id: one.id, rev: one.rev, state: 'parked' })).status, 409);
    const folded = await demo.handle(`/owner/todos?project=${one.project}&state=done`);
    assert.ok(folded.data.items.some((i) => i.id === one.id));
    const added = await demo.handle('/owner/todo/add', { project: one.project, title: 'Try the demo' });
    assert.equal(added.data.todo.title, 'Try the demo');
    assert.ok((await state()).todos.items.some((i) => i.title === 'Try the demo'));
  });
});

test('a handover after the notice scan splits one project between its current holders', async (t) => {
  const { b, card, add, press, age, inbox } = await setup(t);
  const other = await b.addAgent('next');
  for (const key of ['steady', 'moving', 'early']) {
    await card(key);
    await press(await add(key, { card: key }), 'done');
  }
  await age();
  const handOver = async (key) => {
    const ref = { project: 'web', key };
    const base = (await b.act(other, 'read_card', ref)).data.card.write_base;
    assert.equal((await b.act(other, 'write_card', { ...ref, base, body: 'Taken over' })).status, 200);
  };
  await handOver('early');
  const query = b.pool.query.bind(b.pool);
  let moved = false;
  t.mock.method(b.pool, 'query', async (sql, ...args) => {
    const result = await query(sql, ...args);
    if (!moved && sql.includes('c.holder, t.pressed_at')) {
      moved = true;
      await handOver('moving');
    }
    return result;
  });
  const first = await inbox();
  assert.ok(moved);
  assert.equal(first.length, 1);
  assert.match(first[0].text, /steady/);
  assert.doesNotMatch(first[0].text, /moving|early/);
  const second = await inbox(other);
  assert.equal(second.length, 1);
  assert.match(second[0].text, /moving/);
  assert.match(second[0].text, /early/);
  assert.doesNotMatch(second[0].text, /steady/);
});

if (process.env.WBCORE_TEST_PG) test('a handover cannot pass a pending notice insert, and rollback leaves it unsent', async (t) => {
  const { sendTodoNotices } = await import('../src/todos.js');
  const { b, card, add, press, age, inbox } = await setup(t);
  await card('held');
  await press(await add('Held item', { card: 'held' }), 'done');
  await age();
  const pool = Object.create(b.pool);
  pool.connect = async () => {
    const client = await b.pool.connect();
    return {
      release: () => client.release(),
      async query(sql, args) {
        const result = await client.query(sql, args);
        if (sql.startsWith('insert into messages')) {
          await assert.rejects(b.pool.query("select id from cards where key = 'held' for update nowait"), { code: '55P03' });
          throw new Error('interrupt notice');
        }
        return result;
      },
    };
  };
  await assert.rejects(sendTodoNotices(pool, 'builder'), /interrupt notice/);
  assert.equal((await b.pool.query('select notice_id from todos')).rows[0].notice_id, null);
  assert.equal((await inbox()).length, 1);
});

if (process.env.WBCORE_TEST_PG) test('handback waits on the first source card before locking the second', async (t) => {
  const { revokeAgent, releaseAgent } = await import('../src/agents.js');
  const { b, card } = await setup(t);
  await card('first');
  await card('second');
  await revokeAgent(b.pool, 'builder', 'admin');
  // Reorder the heap so an unordered update encounters the second card first.
  await b.pool.query("update cards set body = 'changed' where key = 'first'");
  const reader = await b.pool.connect();
  const writer = await b.pool.connect();
  let handback;
  try {
    await reader.query('begin');
    // Pause a notice after acquiring the first of its two ascending share locks.
    await reader.query("select id from cards where key = 'first' for share");
    const pool = { connect: async () => ({
      release() {},
      async query(sql, args) {
        const result = await writer.query(sql, args);
        if (sql === 'begin') {
          await writer.query("set local statement_timeout = '10s'");
          await writer.query('set local enable_indexscan = off');
          await writer.query('set local enable_bitmapscan = off');
        }
        return result;
      },
    }) };
    handback = releaseAgent(pool, 'builder', 'admin');
    const deadline = Date.now() + 5000;
    for (;;) {
      const wait = await b.pool.query('select $1::int = any(pg_blocking_pids($2::int)) as blocked', [reader.processID, writer.processID]);
      if (wait.rows[0].blocked) break;
      assert.ok(Date.now() < deadline, 'handback did not wait for the first card');
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    // NOWAIT turns the inverse order into an immediate failure instead of a deadlock.
    await reader.query("select id from cards where key = 'second' for share nowait");
  } finally {
    await reader.query('rollback');
    reader.release();
    try { if (handback) assert.equal((await handback).cards_handed_back, 2); }
    finally { writer.release(); }
  }
});
