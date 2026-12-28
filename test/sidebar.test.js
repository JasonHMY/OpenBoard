import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, test } from 'node:test';
import { promisify } from 'node:util';
import { createPool, migrate } from '../src/db.js';
import { findChrome, openBoardPage, openCdp } from './chrome.js';
import { matchT3Icons, readT3Icons } from '../src/t3-icons.js';
import { REPO, startBoard, tempDir } from './helpers.js';

const execFileP = promisify(execFile);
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

  test('board project sync-icons: T3 Code decides, other projects keep theirs, a page draws every kind', async (t) => {
    const home = tempDir('t3-home');
    const root = path.join(home, 'web');
    fs.mkdirSync(path.join(root, 'public'), { recursive: true });
    fs.writeFileSync(path.join(root, 'public', 'favicon.svg'), '\uFEFF<?xml version="1.0"?>\n<!-- made by hand -->\n<!DOCTYPE svg>\n<svg xmlns="http://www.w3.org/2000/svg"/>');
    fs.mkdirSync(path.join(home, 'slow'));
    fs.writeFileSync(path.join(home, 'slow', 'favicon.svg'), '<!---->'.repeat(2300));
    fs.writeFileSync(path.join(home, 'big.png'), Buffer.alloc(17 * 1024));
    // a cloned repository whose icon is a link to a file outside it, and one that is no picture
    for (const name of ['linked', 'linked-svg', 'fake']) fs.mkdirSync(path.join(home, name));
    fs.writeFileSync(path.join(home, 'secret.txt'), 'outside');
    fs.writeFileSync(path.join(home, 'outside.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    fs.symlinkSync(path.join(home, 'secret.txt'), path.join(home, 'linked', 'favicon.png'));
    fs.symlinkSync(path.join(home, 'outside.svg'), path.join(home, 'linked-svg', 'favicon.svg'));
    fs.writeFileSync(path.join(home, 'fake', 'favicon.png'), 'not a picture');
    const file = path.join(home, 'statev2.sqlite');
    const db = new DatabaseSync(file);
    db.exec(`create table projection_projects (project_id text, title text, workspace_root text, project_icon_json text,
      favicon_path text, updated_at text, deleted_at text, archived_at text)`);
    const add = db.prepare('insert into projection_projects values (?, ?, ?, ?, ?, ?, ?, ?)');
    const row = (title, { dir = home, icon = null, favicon = null, gone = null } = {}) =>
      add.run(title, title, dir, icon && JSON.stringify(icon), favicon, '2026-01-01', gone, null);
    row('API Server', { icon: { name: 'rocket', color: 'blue' } });
    row('Web', { dir: root });
    row('Large', { favicon: 'big.png' });
    row('Odd', { icon: { name: 'no-such-icon' } });
    row('Old', { icon: { name: 'map' }, gone: '2026-01-02' });
    for (const name of ['linked', 'linked-svg', 'fake', 'slow']) row(name, { dir: path.join(home, name) });
    row('Up', { dir: path.join(home, 'fake'), favicon: '../outside.svg' });
    row('Plain', { dir: path.join(home, 'plain') });
    db.close();

    const found = readT3Icons(file);
    assert.deepEqual(found.map((r) => r.title), ['API Server', 'Large', 'Odd', 'Web']);
    assert.equal(found[0].icon, 'rocket:blue');
    assert.match(found[3].icon, /^data:image\/svg\+xml;base64,/);
    assert.deepEqual(matchT3Icons([{ name: 'api-server' }, { name: 'x1', display_name: 'Web' }, { name: 'plain' }], found)
      .map((r) => [r.project.name, r.title]), [['api-server', 'API Server'], ['x1', 'Web']]);

    const board = await startBoard();
    t.after(() => board.close());
    const owner = await board.owner();
    for (const name of ['api-server', 'web', 'large', 'odd', 'plain']) await owner('POST', '/owner/projects', { action: 'add', name, icon: 'heart' });
    const run = async () => (await execFileP(process.execPath, [path.join(REPO, 'src/cli.js'), 'project', 'sync-icons', '--t3-db', file],
      { env: { ...process.env, BOARD_URL: board.base, BOARD_ADMIN_KEY: board.adminKey, BOARD_HOME: home } })).stdout;
    const first = await run();
    assert.match(first, /large: skipped, its picture is 17 KB/);
    assert.match(first, /odd: skipped, unknown icon no-such-icon/);
    assert.match(first, /Icons updated: api-server, web/);
    assert.match(await run(), /Icons are up to date/);
    const icons = Object.fromEntries((await owner('GET', '/owner/state')).data.projects.map((p) => [p.name, p.icon]));
    assert.equal(icons['api-server'], 'rocket:blue');
    assert.match(icons.web, /^data:image/);
    assert.deepEqual([icons.large, icons.odd, icons.plain], ['heart', 'heart', 'heart']);

    for (const bad of [[], [{ name: 'web' }], [{ name: 'web', icon: 'rocket:neon' }], [{ name: 'web', icon: 'data:text/html;base64,AAAA' }], 'x']) {
      assert.equal((await board.admin('POST', '/admin/projects/icons', { icons: bad })).status, 400);
    }
    const svg = await fetch(`${board.base}/project-icons/home.svg`);
    assert.equal(svg.headers.get('content-type'), 'image/svg+xml; charset=utf-8');
    assert.match(await svg.text(), /<symbol id="i" viewBox="0 0 24 24"[^>]*><path /);
    assert.equal((await fetch(`${board.base}/project-icons/constructor.svg`)).status, 404);
  });

  const chrome = findChrome();
  test('desktop sidebar: a floating panel, quiet counts, settings menu, icon picker and folded rail', { skip: !chrome ? 'Chrome not found' : false }, async (t) => {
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
    assert.deepEqual(rows.slice(0, 4).map((r) => r.key), ['proj:__all__', 'view:questions', 'proj:api-server', 'proj:web-app']);
    assert.equal(await cdp.evalJs(`Boolean(document.querySelector('.side-search, #cmdk-side'))`), false, 'no search box');
    const float = `(() => { const s = document.getElementById('side'), r = s.getBoundingClientRect(), c = getComputedStyle(s);
      return [r.left, r.top, innerHeight - r.bottom, parseFloat(c.borderRadius), c.boxShadow !== 'none', c.borderRightWidth]; })()`;
    assert.deepEqual(await cdp.evalJs(float), [12, 12, 12, 18, true, '0px']);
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

    // Agents and Activity open from Settings, and its row shows where you are.
    const page = await cdp.evalJs(`(() => {
      document.getElementById('side-settings').click();
      document.getElementById('agents-side').click();
      const at = { title: document.getElementById('view-title').textContent, closed: !document.getElementById('side-menu').matches(':popover-open'),
        current: document.getElementById('side-settings').getAttribute('aria-current') };
      document.querySelector('[data-nav-key="proj:__all__"]').click();
      return { ...at, after: document.getElementById('side-settings').getAttribute('aria-current') };
    })()`);
    assert.deepEqual(page, { title: 'Agents', closed: true, current: 'page', after: 'false' });

    // Pick an icon and save it.
    await cdp.evalJs(`(() => {
      document.getElementById('manage-projects').click();
      const row = document.querySelector('.proj-edit-row');
      row.querySelector('.icon-pick').click();
      row.querySelector('[data-icon="rocket"]').click();
      row.querySelector('.soft-btn').click();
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

  test('icon picker marks a coloured icon as picked, and saving the row keeps the stored icon', { skip: !chrome ? 'Chrome not found' : false }, async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    const owner = await board.owner();
    const picture = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    const stored = [['tinted', 'rocket:blue'], ['plain', 'map'], ['other', 'anchor:red'], ['custom', picture], ['bare', null]];
    for (const [name] of stored) await owner('POST', '/owner/projects', { action: 'add', name });
    // The signed-in page shows its sections once the board holds something.
    const token = await board.addAgent('bot');
    await board.act(token, 'write_card', { project: 'bare', key: 'work', base: null, title: 'Work', state: 'doing' });
    await board.admin('POST', '/admin/projects/icons', { icons: stored.filter(([, icon]) => icon).map(([name, icon]) => ({ name, icon })) });
    const projects = async () => (await owner('GET', '/owner/state')).data.projects;
    const icons = async () => Object.fromEntries((await projects()).map((p) => [p.name, p.icon]));

    const { evalJs, until, clean } = await openBoardPage(t, board);
    await evalJs(`el('#manage-projects').click()`);
    const marked = `Object.fromEntries(all('.proj-edit-row').map((row) => [row.querySelector('.proj-slug').textContent,
      [...row.querySelectorAll('.icon-grid [aria-pressed="true"]')].map((b) => b.dataset.icon)]))`;
    assert.deepEqual(await evalJs(marked), { tinted: ['rocket'], plain: ['map'], other: [], custom: [], bare: [] });

    // Saving a row without picking an icon leaves colours, pictures and other icons as they were.
    const row = (name) => `all('.proj-edit-row').find((r) => r.querySelector('.proj-slug').textContent === '${name}')`;
    const save = async (name) => {
      await evalJs(`(() => { const r = ${row(name)}; r.querySelector('input[type="text"]').value = '${name} saved'; r.querySelector('.soft-btn').click(); })()`);
      // The dialog is drawn again from the saved board, with the new name as the field's default.
      await until(`${row(name)}.querySelector('input[type="text"]').defaultValue === '${name} saved'`);
    };
    for (const [name] of stored) await save(name);
    assert.ok((await projects()).every((p) => p.display_name === `${p.name} saved`));
    assert.deepEqual(await icons(), Object.fromEntries(stored));
    assert.equal(await evalJs(`${row('tinted')}.querySelector('.icon-pick .nav-i').dataset.tint`), 'blue');

    // Confirming the already selected icon must not discard its colour.
    await evalJs(`window.oldRow = ${row('tinted')}; oldRow.querySelector('.icon-pick').click();
      oldRow.querySelector('[aria-pressed="true"]').click(); oldRow.querySelector('.soft-btn').click()`);
    await until(`!oldRow.isConnected`);
    assert.equal((await icons()).tinted, 'rocket:blue');

    // Picking another icon still moves the mark and replaces the stored one.
    await evalJs(`(() => { const r = ${row('tinted')}; r.querySelector('.icon-pick').click(); r.querySelector('[data-icon="heart"]').click(); })()`);
    assert.deepEqual((await evalJs(marked)).tinted, ['heart']);
    await evalJs(`window.oldRow = ${row('tinted')}; oldRow.querySelector('.soft-btn').click()`);
    await until(`!oldRow.isConnected`);
    assert.deepEqual((await evalJs(marked)).tinted, ['heart']);
    assert.equal(await evalJs(`${row('tinted')}.querySelector('.icon-pick .nav-i').hasAttribute('data-tint')`), false);
    assert.equal((await icons()).tinted, 'heart');
    await clean();
  });

  test('a keyboard focus in the sidebar is drawn whole and stands out, light and dark, wide and folded', { skip: !chrome ? 'Chrome not found' : false }, async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    const { evalJs, send, press, until, clean } = await openBoardPage(t, board, { demo: true });
    await evalJs(`el('.pothers-btn').getAttribute('aria-expanded') === 'true' || el('.pothers-btn').click()`);
    await press('Tab', 'Tab', 9);
    // Room between the ring and the box that cuts it off, and its contrast to the ground it is drawn on.
    const rings = `(() => {
      const box = el('#side-scroll').getBoundingClientRect();
      const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
      const seen = (...layers) => { for (const c of layers) { paint.fillStyle = c; paint.fillRect(0, 0, 1, 1); } return paint.getImageData(0, 0, 1, 1).data; };
      const light = (rgb) => [...rgb].slice(0, 3).map((v) => v / 255).map((v) => (v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4))
        .reduce((sum, v, i) => sum + v * [.2126, .7152, .0722][i], 0);
      const card = getComputedStyle(el('#side')).backgroundColor, picked = getComputedStyle(el('#side-glide')).backgroundColor;
      return all('#side-scroll button').filter((x) => x.offsetWidth).map((x) => {
        x.focus();
        const s = getComputedStyle(x), r = x.getBoundingClientRect(), out = parseFloat(s.outlineOffset) + parseFloat(s.outlineWidth);
        const ground = light(x.getAttribute('aria-current') === 'page' ? seen(card, picked) : seen(card)), ring = light(seen(s.outlineColor));
        return { name: x.dataset.navKey ?? (x.id || x.className), style: s.outlineStyle, width: parseFloat(s.outlineWidth),
          room: Math.min(r.left - out - box.left, box.right - r.right - out), contrast: (Math.max(ground, ring) + .05) / (Math.min(ground, ring) + .05) };
      });
    })()`;
    for (const theme of ['light', 'dark']) {
      await send('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: theme }] });
      for (const width of [260, 60]) {
        if (await evalJs(`el('#side').offsetWidth`) !== width) await evalJs(`el('#side-fold').click()`);
        await until(`el('#side').getBoundingClientRect().width === ${width}`);
        const list = await evalJs(rings);
        assert.ok(list.length >= 5);
        for (const ring of list) {
          const where = `${theme} ${width} ${JSON.stringify(ring)}`;
          assert.ok(ring.style === 'solid' && ring.width >= 2, where);
          assert.ok(ring.room >= 0, `cut off: ${where}`);
          assert.ok(ring.contrast >= 3, `too faint: ${where}`);
        }
      }
    }
    await clean();
  });
});
