import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import { createPool, migrate } from '../src/db.js';
import { findChrome, openCdp } from './chrome.js';
import { REPO, startBoard, tempDir } from './helpers.js';

const read = (file) => fs.readFileSync(path.join(REPO, file), 'utf8');
const symbolIcons = [...read('public/index.html').matchAll(/<symbol id="p-([a-z-]+)"/g)].map((m) => m[1]);

describe('Sidebar project list and project icons', () => {
  test('server and demo store accept exactly the icons drawn in index.html', () => {
    assert.ok(symbolIcons.length > 20);
    for (const file of ['src/server.js', 'public/demo-data.js']) {
      const list = read(file).match(/PROJECT_ICONS = new Set\(\[([^\]]+)\]/)[1];
      assert.deepEqual([...list.matchAll(/'([a-z-]+)'/g)].map((m) => m[1]), symbolIcons, file);
    }
  });

  test('SQLite migrate() adds projects.icon to an existing board and keeps its rows', async (t) => {
    const dbPath = path.join(tempDir('sidebar-mig'), 'board.db');
    const old = read('schema-sqlite.sql').replace(/^\s*icon\s+text,\s*$/m, '');
    const raw = new DatabaseSync(dbPath);
    raw.function('regexp', { deterministic: true }, (p, v) => (v != null && new RegExp(p).test(String(v)) ? 1 : 0));
    raw.function('now', () => new Date().toISOString());
    raw.exec(old);
    raw.exec("insert into projects (name) values ('kept')");
    raw.close();
    fs.chmodSync(dbPath, 0o600);

    const pool = createPool(`sqlite:${dbPath}`);
    t.after(() => pool.end());
    await migrate(pool);
    await migrate(pool);
    const { rows } = await pool.query('select name, icon from projects');
    assert.deepEqual(rows.map((r) => ({ ...r })), [{ name: 'kept', icon: null }]);
  });

  test('POST /owner/projects saves, keeps, clears and validates the icon', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    const owner = await board.owner();
    const post = (body) => owner('POST', '/owner/projects', body);

    assert.equal((await post({ action: 'add', name: 'alpha', icon: 'rocket' })).data.project.icon, 'rocket');
    assert.equal((await post({ action: 'add', name: 'beta' })).data.project.icon, null);
    assert.equal((await post({ action: 'update', name: 'alpha', hidden: true })).data.project.icon, 'rocket');
    assert.equal((await post({ action: 'update', name: 'beta', icon: 'map' })).data.project.icon, 'map');
    for (const icon of ['nope', '', 7, ['map'], '"><script>']) {
      assert.equal((await post({ action: 'update', name: 'beta', icon })).status, 400);
    }
    const state = await owner('GET', '/owner/state');
    assert.deepEqual(state.data.projects.map((p) => [p.name, p.icon]), [['alpha', 'rocket'], ['beta', 'map']]);
    assert.equal((await post({ action: 'update', name: 'beta', icon: null })).data.project.icon, null);
  });

  const chrome = findChrome();
  test('desktop sidebar: distinct icons, quiet counts, settings menu, icon picker and folded rail', { skip: !chrome ? 'Chrome not found' : false }, async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    const cdp = await openCdp(chrome, tempDir('sidebar-chrome'));
    t.after(() => cdp.close());
    const errors = [];
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    cdp.on('Runtime.exceptionThrown', (p) => errors.push(p.exceptionDetails.text));
    cdp.on('Log.entryAdded', (p) => { if (p.entry.level === 'error') errors.push(p.entry.text); });
    await cdp.send('Page.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 860, deviceScaleFactor: 1, mobile: false });
    await cdp.send('Page.navigate', { url: `${board.base}/demo` });
    const until = async (expr) => {
      for (let i = 0; i < 80; i += 1) {
        if (await cdp.evalJs(`Boolean(${expr})`)) return;
        await new Promise((r) => setTimeout(r, 50));
      }
      assert.fail(`Timed out: ${expr}`);
    };
    await until(`document.querySelector('#plist .nav-row')`);

    const rows = await cdp.evalJs(`(() => {
      document.querySelector('.pothers-btn').click();
      return [...document.querySelectorAll('#side .nav-list .nav-row')].map((b) => ({
        key: b.dataset.navKey,
        icon: b.querySelector('use').getAttribute('href'),
        drawn: b.querySelector('svg').getBoundingClientRect().width > 0,
        pills: b.querySelectorAll('.pill:not([hidden])').length,
      }));
    })()`);
    assert.deepEqual(rows.slice(0, 4).map((r) => r.key), ['proj:__all__', 'view:questions', 'view:agents', 'view:activity']);
    assert.equal(new Set(rows.map((r) => r.icon)).size, rows.length, 'every row has its own icon');
    assert.ok(rows.every((r) => r.drawn && r.pills <= 1));
    assert.ok(rows.filter((r) => r.key.startsWith('view:')).every((r) => r.pills === 0));
    assert.equal(await cdp.evalJs(`document.querySelectorAll('.pj-stack').length`), 0);

    // Settings opens inside the viewport; opening shortcuts closes it.
    const menu = await cdp.evalJs(`(() => {
      document.getElementById('side-settings').click();
      const m = document.getElementById('side-menu');
      const r = m.getBoundingClientRect();
      const open = m.matches(':popover-open') && r.top >= 0 && r.bottom <= innerHeight;
      document.getElementById('shortcuts-side').click();
      return { open, closed: !m.matches(':popover-open'), dialog: document.getElementById('shortcuts-dialog').open };
    })()`);
    assert.deepEqual(menu, { open: true, closed: true, dialog: true });
    await cdp.evalJs(`document.getElementById('shortcuts-close').click()`);

    // Pick an icon and save it.
    await cdp.evalJs(`(() => {
      document.getElementById('manage-projects').click();
      const row = document.querySelector('.proj-edit-row');
      row.querySelector('.icon-pick').click();
      row.querySelector('[data-icon="rocket"]').click();
      row.querySelector('.pri-btn').click();
    })()`);
    await until(`document.querySelector('[data-nav-key="proj:api-server"] use').getAttribute('href') === '#p-rocket'`);
    await cdp.evalJs(`document.getElementById('projects-close').click()`);

    // Folding keeps every icon at the same x position and names stay available to assistive tech.
    const xs = `[...document.querySelectorAll('#side .nav-list .nav-row:not(.pothers-btn) .nav-i')].map((el) => Math.round(el.getBoundingClientRect().left))`;
    const before = await cdp.evalJs(xs);
    await cdp.evalJs(`document.getElementById('side-fold').click()`);
    await until(`Math.round(document.getElementById('side').getBoundingClientRect().width) === 60`);
    assert.deepEqual(await cdp.evalJs(xs), before);
    assert.equal(await cdp.evalJs(`document.getElementById('side-fold').getAttribute('aria-expanded')`), 'false');
    assert.equal(await cdp.evalJs(`document.querySelector('[data-nav-key="proj:api-server"]').title`), 'API Server');
    assert.equal(await cdp.evalJs(`document.getElementById('side').scrollWidth <= 60`), true);
    assert.deepEqual(errors, []);
  });
});
