import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { promisify } from 'node:util';
import { STRINGS } from '../public/i18n.js';
import { loadConfig } from '../src/config.js';
import { SECTION_TITLES, contrast, parseSettings, readSettings, shades } from '../src/settings.js';
import { findChrome, openBoardPage } from './chrome.js';
import { REPO, startBoard, tempDir } from './helpers.js';

const execFileP = promisify(execFile);
const read = (file) => fs.readFileSync(path.join(REPO, file), 'utf8');
const PNG = `data:image/png;base64,${fs.readFileSync(path.join(REPO, 'public/icon-180.png')).toString('base64')}`;
const custom = (settings) => {
  const dir = tempDir('custom');
  const save = (value) => fs.writeFileSync(path.join(dir, 'settings.json'), typeof value === 'string' ? value : JSON.stringify(value));
  if (settings !== undefined) save(settings);
  return { dir, save, file: path.join(dir, 'settings.json') };
};
const skipped = (value) => parseSettings(value).problems.map((p) => p.path);

describe('settings.json: what is accepted', () => {
  test('every documented field is kept, and presets pass without a word', () => {
    const { settings, problems } = parseSettings({
      name: ' Night Shift ', icon: 'rocket', theme: { mode: 'dark', accent: '#7C3AED' }, language: 'zh', timezone: 'Europe/Berlin',
      sections: { order: ['doing', 'you'], hidden: ['queued'], names: { look: { en: 'Review', zh: '\u5ba1\u9605' } } },
      statuses: { stopped: 'Blocked' }, notifications: { events: ['you'] }, presets: { mine: { kind: 'x' } },
    });
    assert.deepEqual(problems, []);
    assert.equal(settings.presets, undefined);
    assert.equal(settings.words.en.title, 'Night Shift');
    assert.equal(settings.words.zh.secLook, '\u5ba1\u9605');
    // A section named after a status follows its new name unless it has one of its own.
    assert.deepEqual([settings.words.en.state_stopped, settings.words.en.secStopped], ['Blocked', 'Blocked']);
    assert.deepEqual([settings.order, settings.hidden, settings.notify], [['doing', 'you'], ['queued'], ['you']]);
    assert.deepEqual([settings.mode, settings.language, settings.timezone], ['dark', 'zh', 'Europe/Berlin']);
  });

  test('the example in docs/customization.md is valid, and the page names every field and value', () => {
    const doc = read('docs/customization.md');
    const example = JSON.parse(/```json\n([\s\S]*?)```/.exec(doc)[1]);
    assert.deepEqual(parseSettings(example).problems, []);
    for (const id of Object.keys(SECTION_TITLES)) assert.ok(doc.includes(`\`${id}\``), id);
    for (const key of [...Object.keys(example), 'presets']) assert.match(doc, new RegExp(`\\| \`${key}[.\`]`), key);
  });

  test('docs/customization.md places the file for a private installation and sorts what custom/ holds', () => {
    const doc = read('docs/customization.md');
    assert.match(doc, /--workspace DIR[^\n]*`DIR\/data\/custom\/settings\.json`/);
    // The install guide forbids `up` for a private installation: it prints a sign-in link.
    assert.match(doc, /^ *\| Private installation \| `\.\/bin\/board --workspace DIR down`, then `\.\/bin\/board --workspace DIR first-run`/m);
    // Only settings.json is loaded; the rest of the layout is kept and applied by hand.
    for (const [entry, how] of [['settings\\.json', 'loaded'], ['fork/style\\.css', 'by hand'], ['fork/words\\.md', 'by hand'], ['scripts/', 'you start']]) {
      assert.match(doc, new RegExp(`^  ${entry} .*${how}`, 'm'), entry);
    }
    // The style example aims at sections the page really has.
    const css = /```css\n([\s\S]*?)```/.exec(doc)?.[1] ?? '';
    const aimed = [...css.matchAll(/data-section="([\w-]+)"/g)].map((found) => found[1]);
    assert.ok(aimed.length, 'a css example that picks a section');
    for (const id of aimed) assert.ok(Object.hasOwn(SECTION_TITLES, id), id);
  });

  test('a bad field is skipped and named; the good ones beside it still count', () => {
    const { settings, problems } = parseSettings({
      name: 'Kept', language: 'fr', timezone: 'Mars/Base', script: 'x.js', css: 'body{}',
      theme: { mode: 'neon', accent: 'red;}body{display:none', font: 'x' },
      sections: { order: ['you', 'nope', 'you'], hidden: 'you', names: { you: 7, doing: 'Now', constructor: 'x' } },
      statuses: { paused: 'x', done: 'a\u0000b', you: 'x'.repeat(41), todo: '\u202eevil', doing: { en: 'Go', fr: 'Allez' } },
      notifications: { events: ['doing'] },
    });
    assert.deepEqual(problems.map((p) => p.path).sort(), [
      'css', 'language', 'notifications.events', 'script', 'sections.hidden', 'sections.names.constructor', 'sections.names.you',
      'sections.order', 'statuses.doing.fr', 'statuses.done', 'statuses.paused', 'statuses.todo', 'statuses.you',
      'theme.accent', 'theme.font', 'theme.mode', 'timezone'].sort());
    assert.equal(settings.words.en.title, 'Kept');
    assert.equal(settings.words.en.secDoing, 'Now');
    assert.deepEqual([settings.words.en.state_doing, settings.words.zh.state_doing], ['Go', undefined]);
    assert.deepEqual(settings.order, ['you']);
    assert.equal(settings.accent, undefined);
    // Reasons never repeat a value: someone may have pasted a password there.
    assert.doesNotMatch(JSON.stringify(problems), /display:none|x\.js|Mars|evil/);
  });

  test('odd shapes never throw, and names from the file never reach the log as they are', () => {
    for (const value of [null, [], 'x', 7, { theme: [] }, { sections: null }, { statuses: 'x' }, { notifications: [] }]) {
      assert.ok(parseSettings(value).problems.length, JSON.stringify(value));
    }
    assert.deepEqual(skipped(JSON.parse('{"__proto__":{"name":"x"},"a\\nb":1}')), ['__proto__', '(other)']);
    assert.deepEqual(skipped({}), []);
    assert.ok(parseSettings(Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`k${i}`, 1]))).problems.length <= 20);
  });

  test('only an explicit empty event list turns alerts off', () => {
    const events = (events) => parseSettings({ notifications: { events } }).settings.notify;
    assert.equal(events(['stop']), undefined);
    assert.deepEqual(events([]), []);
    assert.deepEqual(events(['you', 'stop']), ['you']);
  });

  test('icons: a Lucide name or a small picture, never a path or an address', () => {
    for (const icon of ['rocket', PNG, 'data:image/svg+xml;base64,PHN2Zy8+']) assert.deepEqual(skipped({ icon }), [], icon.slice(0, 30));
    for (const icon of ['../../secret.png', '/etc/passwd', 'https://example.com/a.png', 'data:text/html;base64,AAAA', 'rocket:blue',
      'constructor', '', 'data:image/png;base64,AAAA', PNG.replace('image/png', 'image/jpeg'),
      `data:image/png;base64,${'A'.repeat(90_000)}`]) assert.deepEqual(skipped({ icon }), ['icon'], icon.slice(0, 30));
  });

  test('SVG exports may include an XML declaration, comments and a document type', () => {
    const from = (svg) => skipped({ icon: 'data:image/svg+xml;base64,' + Buffer.from(svg).toString('base64') });
    assert.deepEqual(from('<!-- Drawing -->\n<svg/>'), []);
    assert.deepEqual(from('<?xml version="1.0"?>\n<!DOCTYPE svg>\n<!-- Export -->\n<svg></svg>'), []);
    assert.deepEqual(from('<!-- <svg/> --> <html></html>'), ['icon']);
  });

  test('any accent is shaded until text and buttons can be read, in light and dark', () => {
    for (const hex of ['#ffd60a', '#ffffff', '#000000', '#7c3aed', '#0a0', '#ff2d55', '#808080']) {
      const { fill, text, 'fill-dark': fillDark, 'text-dark': textDark } = shades(hex);
      for (const value of [fill, text, fillDark, textDark]) assert.match(value, /^#[0-9a-f]{6}$/);
      assert.ok(contrast(text, '#f2f2f7') >= 4.5 && contrast('#ffffff', text) >= 4.5, `${hex} text`);
      assert.ok(contrast(textDark, '#2c2c2e') >= 4.5, `${hex} dark text`);
      assert.ok(contrast(fill, '#f2f2f7') >= 3 && contrast(fillDark, '#2c2c2e') >= 3, `${hex} fill`);
    }
    assert.equal(shades('#7c3aed').fill, '#7c3aed');
  });

  test('the section and status names here are the ones the page draws', () => {
    const drawn = /const SECTION_IDS = \[([^\]]+)\]/.exec(read('public/app.js'))[1].match(/[a-z-]+/g);
    assert.deepEqual(Object.keys(SECTION_TITLES), drawn);
    for (const key of Object.values(SECTION_TITLES)) assert.ok(STRINGS.en[key] && STRINGS.zh[key], key);
  });
});

describe('settings.json: reading the file', () => {
  test('where it is: next to the board data, or the folder named', () => {
    const base = { BOARD_ADMIN_KEY: 'k'.repeat(40), DATABASE_URL: 'sqlite:/tmp/none.db' };
    assert.equal(loadConfig(base).customDir, null);
    assert.equal(loadConfig({ ...base, BOARD_HOME: '/data/board' }).customDir, '/data/board/custom');
    assert.equal(loadConfig({ ...base, BOARD_LOCAL_ENV: '/data/other/local.env' }).customDir, '/data/other/custom');
    assert.equal(loadConfig({ ...base, BOARD_HOME: '/data/board', BOARD_CUSTOM_DIR: '/srv/look' }).customDir, '/srv/look');
    assert.throws(() => loadConfig({ ...base, BOARD_CUSTOM_DIR: 'look' }), /BOARD_CUSTOM_DIR must be an absolute path/);
  });

  test('only a small regular JSON file is read', () => {
    const c = custom();
    assert.deepEqual(readSettings(c.file), { settings: {}, problems: [] });
    const secret = path.join(c.dir, 'secret.json');
    fs.writeFileSync(secret, '{"name":"stolen"}');
    fs.symlinkSync(secret, c.file);
    assert.match(readSettings(c.file).problems[0].why, /regular file/);
    fs.unlinkSync(c.file);
    fs.mkdirSync(c.file);
    assert.match(readSettings(c.file).problems[0].why, /regular file/);
    fs.rmdirSync(c.file);
    for (const [text, why] of [['{"name":', /not valid JSON/], [' '.repeat(200 * 1024), /over 128 KB/],
      [JSON.stringify({ name: `wba_${'a'.repeat(43)}` }), /secret/]]) {
      c.save(text);
      const got = readSettings(c.file);
      assert.equal(got.settings, null);
      assert.match(got.problems[0].why, why);
      assert.equal(got.problems[0].path, 'settings.json');
    }
    c.save(`\uFEFF${JSON.stringify({ name: 'With a mark' })}`);
    assert.deepEqual(readSettings(c.file).problems, []);
  });

  test('node src/settings.js checks a file and says what it skips', async () => {
    const c = custom({ name: 'Fine' });
    const run = () => execFileP(process.execPath, [path.join(REPO, 'src/settings.js'), c.file]);
    assert.match((await run()).stdout, /^ok/);
    c.save({ theme: { accent: 'red' } });
    await assert.rejects(run(), (e) => e.code === 1 && /theme\.accent: /.test(e.stdout));
    fs.unlinkSync(c.file);
    await assert.rejects(run(), (e) => e.code === 1 && /does not exist/.test(e.stdout));
  });
});

describe('settings.json: what the server sends', () => {
  test('only a local installation falls back to the host zone when the saved zone is missing', () => {
    const base = { BOARD_ADMIN_KEY: 'k'.repeat(40), DATABASE_URL: 'sqlite:/tmp/none.db' };
    const local = { ...base, BOARD_LOCAL_ENV: '/data/local.env' };
    assert.equal(loadConfig(local).tz, Intl.DateTimeFormat().resolvedOptions().timeZone);
    assert.equal(loadConfig({ ...local, BOARD_TZ: 'UTC' }).tz, 'UTC');
    assert.equal(loadConfig(base).tz, 'UTC');
    assert.equal(loadConfig({ ...base, DATABASE_URL: 'postgres://db/board' }).tz, 'UTC');
  });

  test('without a file nothing changes', async (t) => {
    const b = await startBoard({ BOARD_CUSTOM_DIR: custom().dir });
    t.after(() => b.close());
    const html = await (await fetch(b.base)).text();
    assert.match(html, /<html lang="en">/);
    assert.match(html, /<title>OpenBoard<\/title>/);
    assert.doesNotMatch(html, /ob-look|board-icon/);
    assert.equal(await (await fetch(`${b.base}/manifest.webmanifest`)).text(), read('public/manifest.webmanifest'));
    assert.equal((await fetch(`${b.base}/board-icon`)).status, 404);
    const owner = await b.owner();
    const { data } = await owner('GET', '/owner/state');
    assert.deepEqual([data.settings, data.tz], [{}, 'UTC']);
  });

  test('look before sign-in, the rest for the owner only, and nothing that was not asked for', async (t) => {
    const c = custom({
      name: '</title><script>alert(1)</script>$&"', icon: PNG, theme: { accent: '#7c3aed' }, language: 'zh', timezone: 'Asia/Tokyo',
      sections: { hidden: ['tasks'], names: { you: 'Private words' } }, presets: { inner: { entry: '/private/preset' } }, bogus: 'value-canary',
    });
    const b = await startBoard({ BOARD_CUSTOM_DIR: c.dir, BOARD_TZ: 'Europe/Berlin' });
    t.after(() => b.close());
    const res = await fetch(b.base);
    const html = await res.text();
    const plainCsp = res.headers.get('content-security-policy').replace(/nonce-[\w-]+/, 'nonce');
    assert.equal(plainCsp, "default-src 'self'; script-src 'self'; style-src 'self' 'nonce'; img-src 'self' data:; connect-src 'self'; "
      + "frame-ancestors 'none'; base-uri 'none'; form-action 'self'; frame-src 'none'");
    assert.match(html, /<html lang="zh">/);
    assert.ok(html.includes('<title>&lt;/title&gt;&lt;script&gt;alert(1)&lt;/script&gt;$&amp;&quot;</title>'));
    assert.doesNotMatch(html, /<script>alert|Private words|Tokyo|canary|preset/);
    const manifest = await (await fetch(b.base + /rel="manifest" href="([^"]+)"/.exec(html)[1])).json();
    assert.equal(manifest.name, '</title><script>alert(1)</script>$&"');
    assert.deepEqual([manifest.icons.length, manifest.icons[0].sizes, manifest.icons[0].type], [1, '180x180', 'image/png']);
    const icon = await fetch(b.base + manifest.icons[0].src);
    assert.deepEqual([icon.status, icon.headers.get('content-type'), icon.headers.get('x-content-type-options')], [200, 'image/png', 'nosniff']);
    assert.equal(icon.headers.get('content-security-policy'), "default-src 'none'; sandbox");
    assert.equal((await fetch(`${b.base}/owner/state`)).status, 401);
    // The demo is not this board.
    const demo = await (await fetch(`${b.base}/demo`)).text();
    assert.doesNotMatch(demo, /alert\(1\)|ob-look/);
    const demoManifest = await (await fetch(b.base + /rel="manifest" href="([^"]+)"/.exec(demo)[1])).json();
    assert.equal(demoManifest.name, 'OpenBoard');

    const owner = await b.owner();
    const { data } = await owner('GET', '/owner/state');
    assert.equal(data.tz, 'Asia/Tokyo');
    assert.equal((await b.admin('GET', '/admin/info')).data.tz, 'Asia/Tokyo');
    assert.equal(data.settings.words.en.secYou, 'Private words');
    assert.deepEqual(data.settings.problems, ['bogus']);
    assert.deepEqual(Object.keys(data.settings).sort(), ['accent', 'hidden', 'icon', 'problems', 'words']);
    assert.doesNotMatch(JSON.stringify(data), /canary|preset/);
    // An agent sees none of it.
    await b.project('p');
    const token = await b.addAgent('bot', { permissions: { v: 1, projects: ['p'], actions: '*' } });
    const me = await fetch(`${b.base}/api/v1/me`, { headers: { authorization: `Bearer ${token}` } });
    assert.doesNotMatch(await me.text(), /Private words|settings/);
  });

  test('a saved change needs no restart, and a broken save keeps the last good one', async (t) => {
    const c = custom({ name: 'First' });
    const b = await startBoard({ BOARD_CUSTOM_DIR: c.dir });
    t.after(() => b.close());
    const owner = await b.owner();
    const now = async () => (await owner('GET', '/owner/state')).data.settings;
    assert.equal((await now()).words.en.title, 'First');
    c.save({ name: 'Second one' });
    assert.equal((await now()).words.en.title, 'Second one');
    c.save('{ broken');
    assert.deepEqual([(await now()).words.en.title, (await now()).problems], ['Second one', ['settings.json']]);
    assert.match(await (await fetch(b.base)).text(), /<title>Second one<\/title>/);
    fs.unlinkSync(c.file);
    assert.deepEqual(await now(), {});
  });

  test('states and actions keep their stored names', async (t) => {
    const b = await startBoard({ BOARD_CUSTOM_DIR: custom({ statuses: { stopped: 'Blocked' }, sections: { hidden: ['stopped'] } }).dir });
    t.after(() => b.close());
    await b.project('p');
    const token = await b.addAgent('bot', { permissions: { v: 1, projects: ['p'], actions: '*' } });
    const card = (state) => b.act(token, 'write_card', { project: 'p', key: 'one', base: null, title: 'T', state, body: 'x' });
    assert.ok((await card('Blocked')).status >= 400);
    assert.equal((await card('stopped')).status, 200);
    assert.equal((await b.act(token, 'read_card', { project: 'p', key: 'one' })).data.card.state, 'stopped');
  });
});

describe('settings.json: what the page does', { skip: !findChrome() && 'Chrome not found' }, () => {
  const card = (b, key, state, extra = '') => b.pool.query(`insert into cards (project_id, key, title, state, body, version, updated_by${extra && ', look'})
    values ((select id from projects where name = 'p'), $1, $2, $3, 'x', 1, 'owner'${extra && ', true'})`, [key, `Card ${key}`, state]);
  async function board(t, settings) {
    const c = custom(settings);
    const b = await startBoard({ BOARD_CUSTOM_DIR: c.dir });
    t.after(() => b.close());
    await b.project('p');
    await card(b, 'busy', 'doing');
    await card(b, 'later', 'queued');
    await card(b, 'stuck', 'stopped');
    return { b, c };
  }
  const heads = `all('.focus-col > .sec').map((s) => s.dataset.section)`;

  test('order, names, hidden sections and the way back to them', async (t) => {
    const { b, c } = await board(t, {
      name: 'Night Shift', theme: { accent: '#7c3aed' },
      sections: { order: ['queued', 'doing'], hidden: ['stopped'], names: { doing: 'In progress' } }, statuses: { stopped: 'Blocked' },
    });
    const page = await openBoardPage(t, b);
    assert.deepEqual(await page.evalJs(heads), ['queued', 'doing', 'hidden']);
    assert.equal(await page.evalJs(`el('[data-section="doing"] h2 span').textContent`), 'In progress');
    assert.equal(await page.evalJs(`el('#brand-name').textContent + '|' + document.title`), 'Night Shift|(1) Night Shift');
    assert.equal(await page.evalJs(`getComputedStyle(document.documentElement).getPropertyValue('--own-fill')`), '#7c3aed');
    // What it hides still counts as waiting for the owner, in its colour.
    assert.equal(await page.evalJs(`el('[data-section="hidden"] .pill-stop').textContent`), '1');
    await page.evalJs(`el('[data-section="hidden"] button').focus(), el('[data-section="hidden"] button').click()`);
    assert.deepEqual(await page.evalJs(heads), ['queued', 'doing', 'hidden', 'stopped']);
    assert.equal(await page.evalJs(`el('[data-section="stopped"] h2 span').textContent`), 'Blocked');
    await page.evalJs('window.poll()');
    assert.equal(await page.evalJs(`document.activeElement.getAttribute('aria-expanded')`), 'true');
    await page.evalJs(`el('[data-section="hidden"] button').click()`);
    assert.equal(await page.evalJs(`Boolean(el('[data-card="p/stuck"]'))`), false);
    // Search finds a card in a hidden section and shows it.
    await page.evalJs(`el('#cmdk-top').click(), el('#cmdk-input').value = 'stuck', el('#cmdk-input').dispatchEvent(new Event('input'))`);
    assert.match(await page.evalJs(`el('#cmdk-list').textContent`), /Blocked/);
    await page.press('Enter', 'Enter', 13);
    assert.equal(await page.evalJs(`el('[data-card="p/stuck"]').classList.contains('open')`), true);
    // A saved change reaches the open page, and a skipped field is named on it.
    c.save({ name: 'Day Shift', theme: { accent: 'red' } });
    await page.evalJs('window.poll()');
    await page.until(`el('#brand-name').textContent === 'Day Shift'`);
    assert.deepEqual(await page.evalJs(heads), ['stopped', 'todos', 'doing', 'queued']); // a project's page has its to-do line
    assert.match(await page.evalJs(`el('#settings-note').hidden ? '' : el('#settings-note').textContent`), /theme\.accent/);
    assert.equal(await page.evalJs(`document.documentElement.hasAttribute('data-accent')`), false);
    c.save({});
    await page.evalJs('window.poll()');
    await page.until(`el('#settings-note').hidden && el('#brand-name').textContent === 'OpenBoard'`);
    await page.clean();
  });

  test('hidden work is not an empty board, even before expanding it', async (t) => {
    const { b } = await board(t, { sections: { hidden: ['doing', 'queued', 'stopped'] } });
    const page = await openBoardPage(t, b);
    assert.deepEqual(await page.evalJs(heads), ['hidden']);
    assert.equal(await page.evalJs(`Boolean(el('.focus-col .empty-box'))`), false);
    await page.evalJs(`el('[data-section="hidden"] button').click()`);
    assert.equal(await page.evalJs(`Boolean(el('.focus-col .empty-box'))`), false);
    await page.clean();
  });

  test('long board and section names fit a phone', async (t) => {
    const word = 'W'.repeat(40);
    const { b } = await board(t, { name: word, sections: { names: { doing: word, stopped: word } } });
    const page = await openBoardPage(t, b, { width: 390, height: 844, mobile: true });
    assert.equal(await page.evalJs('document.documentElement.scrollWidth'), 390);
    assert.equal(await page.evalJs(`el('#top-more').getBoundingClientRect().right <= 390`), true);
    await page.clean();
  });

  test('a hidden decision can still be answered', async (t) => {
    const { b } = await board(t, { sections: { hidden: ['you', 'todos'] } });
    const token = await b.addAgent('bot', { permissions: { v: 1, projects: ['p'], actions: '*' } });
    assert.equal((await b.act(token, 'ask_owner', { project: 'p', question: 'Ship it?' })).status, 200);
    const page = await openBoardPage(t, b);
    assert.equal(await page.evalJs(`el('[data-section="hidden"] .pill-you').textContent`), '1');
    await page.evalJs(`el('[data-section="hidden"] button').click()`);
    assert.equal(await page.evalJs(`el('[data-question] textarea') !== null`), true);
    // A project page keeps its to-do line one press away.
    await page.evalJs(`el('#plist button').click()`);
    assert.equal(await page.evalJs(`Boolean(el('[data-section="todos"] input'))`), true);
    await page.clean();
  });

  test('the welcome words matched by the page are the ones first-run writes', () => {
    for (const key of ['welcomeTitle', 'welcomeAsk', 'welcomeTour', 'welcomeCustomize']) {
      assert.ok(read('src/first-run.js').includes(`'${STRINGS.en[key]}'`), key);
    }
  });

  test('browser language sets the initial page and welcome labels without changing the question', async (t) => {
    const { b } = await board(t);
    await b.project('general');
    const token = await b.addAgent('bot', { permissions: { v: 1, projects: ['general'], actions: '*' } });
    const welcome = { project: 'general', key: 'welcome-bot', base: null, state: 'you', title: 'Your first task',
      ask: 'What would you like me to work on first?', options: ['Show me around', 'Explain customization'] };
    assert.equal((await b.act(token, 'write_card', welcome)).status, 200);
    // The same words elsewhere are someone's own: a card whose key is not its holder's, and an independent question.
    assert.equal((await b.act(token, 'write_card', { ...welcome, key: 'welcome-other' })).status, 200);
    const asked = await b.act(token, 'ask_owner', { project: 'general', question: welcome.ask, options: welcome.options });
    assert.equal(asked.status, 200);
    const page = await openBoardPage(t, b, { before: `Object.defineProperty(navigator, 'language', {value: 'zh-TW'})` });
    const own = '[data-card="general/welcome-bot"]';
    // One card that needs the owner is open at a time.
    const open = (card) => page.evalJs(`el('${card}').classList.contains('open') || el('${card} .card-top').click()`);
    const words = `[document.documentElement.lang, el('${own} .card-title').textContent, el('${own} .ask-text').textContent,
      ...all('${own} .opt-btn').map(b => b.textContent)]`;
    await open(own);
    assert.equal(await page.evalJs('document.documentElement.lang'), 'zh');
    assert.equal(await page.evalJs("localStorage.getItem('wb-lang')"), null);
    const zh = STRINGS.zh;
    assert.deepEqual(await page.evalJs(words), ['zh', zh.welcomeTitle, zh.welcomeAsk, zh.welcomeTour, zh.welcomeCustomize]);
    await page.evalJs(`all('#vlist .nav-row')[1].click()`);
    const inboxTitle = await page.evalJs(`el('[data-question] .card-title[title="welcome-bot"]').textContent`);
    await page.evalJs(`el('#cmdk-top').click()`);
    const search = (query) => page.evalJs(`el('#cmdk-input').value = ${JSON.stringify(query)},
      el('#cmdk-input').dispatchEvent(new Event('input')), all('.cmdk-item-title').map(x => x.textContent)`);
    assert.ok(inboxTitle.endsWith(zh.welcomeTitle));
    assert.deepEqual(await search(zh.welcomeTitle), [zh.welcomeTitle]);
    assert.ok((await search(welcome.title)).includes(zh.welcomeTitle));
    await page.evalJs(`el('#cmdk-close').click(); all('#vlist .nav-row')[0].click()`);
    assert.equal(await page.evalJs(`el('[data-card="general/welcome-other"] .card-title').textContent`), welcome.title);
    await open('[data-question]');
    assert.deepEqual(await page.evalJs(`[el('[data-question] .ask-text').textContent,
      ...all('[data-question] .opt-btn').map(b => b.textContent)]`), [welcome.ask, ...welcome.options]);
    await open(own);
    await page.evalJs(`el('#lang-side').click()`);
    assert.deepEqual(await page.evalJs(words), ['en', welcome.title, welcome.ask, ...welcome.options]);
    await page.send('Page.reload');
    await page.until(`document.readyState === 'complete' && el('${own}')`);
    assert.equal(await page.evalJs('document.documentElement.lang'), 'en');
    await open(own);
    await page.evalJs(`el('#lang-side').click(); el('${own} .opt-btn').click()`);
    await page.until(`el('[data-section="waiting"] [data-card="general/welcome-bot"]')`);
    const { data } = await (await b.owner())('GET', '/owner/state');
    assert.equal(data.cards.find(c => c.key === welcome.key).last_answer, welcome.options[0]);
    await page.clean();
  });

  test('language and appearance are only the start: a choice in this browser wins', async (t) => {
    const { b } = await board(t, { language: 'zh', theme: { mode: 'dark' }, statuses: { doing: { en: 'Going' } } });
    const page = await openBoardPage(t, b, { width: 390, height: 844, mobile: true });
    const look = `[document.documentElement.lang, document.documentElement.dataset.theme ?? 'auto', el('[data-section="doing"] h2 span').textContent]`;
    assert.deepEqual(await page.evalJs(look), ['zh', 'dark', STRINGS.zh.secDoing]);
    assert.equal(await page.evalJs('document.documentElement.scrollWidth <= innerWidth'), true);
    await page.evalJs(`el('#lang-top').click(), el('#theme-top').click()`);
    assert.deepEqual(await page.evalJs(look), ['en', 'auto', 'Going']);
    await page.send('Page.reload');
    await page.until(`document.readyState === 'complete' && el('[data-section="doing"]')`);
    assert.deepEqual(await page.evalJs(look), ['en', 'auto', 'Going']);
    await page.clean();
  });

  test('the sign-in page wears the name and icon, and signing out leaves nothing else', async (t) => {
    const { b } = await board(t, { name: 'Night Shift', icon: 'rocket', sections: { names: { doing: 'Private words' } } });
    const page = await openBoardPage(t, b);
    const icon = await page.evalJs(`el('.side .brand-icon').getAttribute('src')`);
    assert.match(icon, /^\/board-icon\?v=[0-9a-f]{12}$/);
    await page.evalJs(`el('#logout-side').click()`);
    await page.until(`el('.sign-in-box')`);
    assert.equal(await page.evalJs(`el('.sign-in-box h2').textContent`), 'Sign in to Night Shift');
    await page.until(`el('.sign-in-box img').naturalWidth > 0`);
    assert.equal(await page.evalJs(`el('.sign-in-box img').getAttribute('src')`), icon);
    assert.doesNotMatch(await page.evalJs('document.documentElement.outerHTML'), /Private words/);
    await page.clean();
  });

  test('desktop alerts only for the kinds asked for', async (t) => {
    const { b, c } = await board(t, { name: 'Night Shift', notifications: { events: ['look'] } });
    const page = await openBoardPage(t, b, { before: `
      window.notices = [];
      window.Notification = class { static permission = 'granted'; static requestPermission = async () => 'granted'; constructor(title) { notices.push(title); } };` });
    const box = await page.evalJs(`(() => { el('#side-settings').click(); const r = el('#notify-side').getBoundingClientRect(); return [r.x + 5, r.y + 5]; })()`);
    for (const type of ['mousePressed', 'mouseReleased']) await page.send('Input.dispatchMouseEvent', { type, x: box[0], y: box[1], button: 'left', clickCount: 1 });
    await page.until(`el('#notify-side').getAttribute('aria-pressed') === 'true'`);
    await card(b, 'stuck-two', 'stopped');
    await page.evalJs('window.poll()');
    await page.until(`el('[data-card="p/stuck-two"]')`);
    assert.deepEqual(await page.evalJs('notices'), []);
    await card(b, 'seen', 'done', 'look');
    await page.evalJs('window.poll()');
    await page.until(`el('[data-card="p/seen"]')`);
    assert.deepEqual(await page.evalJs('notices'), ['Night Shift']);
    c.save({ notifications: { events: [] } });
    await page.evalJs('window.poll()');
    await page.until(`el('#notify-side').hidden`);
    await page.clean();
  });
});
