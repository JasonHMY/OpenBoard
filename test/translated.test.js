import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { STRINGS } from '../public/i18n.js';
import { findChrome, openBoardPage } from './chrome.js';
import { REPO, startBoard } from './helpers.js';

const skip = findChrome() ? false : 'Chrome not found';

describe('Words for what the server keeps as codes', () => {
  test('every action the server records has words in both languages', () => {
    const src = path.join(REPO, 'src');
    const code = fs.readdirSync(src).filter((f) => f.endsWith('.js')).map((f) => fs.readFileSync(path.join(src, f), 'utf8')).join('\n');
    const actions = [...new Set([...code.matchAll(/action: '([a-z]+\.[a-z_.]+)'/g)].map((m) => m[1]))];
    assert.ok(actions.length > 25, String(actions));
    for (const action of [...actions, 'agent.access.read', 'agent.access.write']) {
      for (const lang of ['en', 'zh']) assert.ok(STRINGS[lang][`act_${action.replace(/\W/g, '_')}`], `${lang} ${action}`);
    }
  });

  test('a Chinese page shows no codes in the activity list, the tasks or the names for a screen reader', { skip }, async (t) => {
    const b = await startBoard({ BOARD_TZ: 'UTC' });
    t.after(() => b.close());
    await b.project('web');
    const token = await b.addAgent('bot', { label: 'Build Bot' });
    await b.act(token, 'write_card', { project: 'web', key: 'one', base: null, title: 'One', state: 'doing' });
    assert.equal((await (await b.owner())('POST', '/owner/task', { agent_id: 'bot', project: 'web', text: 'Look here' })).status, 200);
    const { evalJs, until, press, clean } = await openBoardPage(t, b, { width: 390, height: 844, mobile: true });
    await evalJs(`el('#lang-top').click()`);
    const names = `['#side', '#plist', '#vlist', '#compose-project', '#compose-agent'].map((id) => el(id).getAttribute('aria-label'))`;
    for (const name of await evalJs(names)) assert.match(name, /^[\u4e00-\u9fff]+$/);

    await evalJs(`all('.mview')[0].click()`);
    await until(`el('.q-item .badge')`);
    assert.equal(await evalJs(`el('.q-item .badge').textContent`), STRINGS.zh.receipt_queued);
    assert.ok(await evalJs(`el('.q-item .task-select').getBoundingClientRect().height >= 44`));

    await evalJs(`all('.mview')[2].click()`);
    await until(`all('tbody tr').length >= 3`);
    const rows = await evalJs(`all('tbody tr').map((r) => [...r.children].map((c) => c.textContent))`);
    const card = rows.find((r) => r[2] === STRINGS.zh.act_card_write);
    assert.ok(card, JSON.stringify(rows));
    assert.ok(card[4].includes(`${STRINGS.zh.f_state}: ${STRINGS.zh.state_doing}`), card[4]);
    assert.ok(rows.some((r) => r[1] === STRINGS.zh.actor_owner && r[2] === STRINGS.zh.act_task_send), JSON.stringify(rows));
    assert.doesNotMatch(JSON.stringify(rows), /[a-z]+_[a-z]+|[a-z]\.[a-z]/);
    await clean();
  });
});
