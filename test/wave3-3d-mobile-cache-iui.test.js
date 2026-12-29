import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';
import { STRINGS } from '../public/i18n.js';
import { findChrome, openCdp, ownPoll } from './chrome.js';
import { startBoard, tempDir } from './helpers.js';

test('shell, rewritten module graph and owner state agree on asset versions', async (t) => {
  const board = await startBoard();
  t.after(() => board.close());
  const get = (path, headers) => fetch(board.base + path, { headers });
  const html = await (await get('/')).text();
  const version = html.match(/name="ob-app-version" content="([a-f0-9]{12})"/)?.[1];
  assert.ok(version);
  const owner = await board.owner();
  assert.equal((await owner('GET', '/owner/state')).data.asset_version, version);
  assert.doesNotMatch(html, /<script[^>]+src="\/design-system\/ds.js/);
  const urls = [...html.matchAll(/<(?:script|link)\b[^>]+(?:href|src)="([^"]+)"/g)].map(m => m[1]);
  const app = await (await get(urls.find(u => u.startsWith('/app.js')))).text();
  const modules = [...app.matchAll(/from '\.(\/[^']+)'/g)].map(m => m[1]);
  assert.deepEqual(modules.map(u => u.split('?')[0]).sort(),
    ['/demo-data.js', '/design-system/ds.js', '/i18n.js', '/wb-body.js']);
  for (const path of ['/design-system/ds.js', '/wb-body.js']) {
    assert.ok(modules.includes(urls.find(u => u.startsWith(path))));
  }
  for (const url of new Set([...urls, ...modules])) {
    const res = await get(url);
    const hash = createHash('sha256').update(new Uint8Array(await res.arrayBuffer())).digest('hex').slice(0, 12);
    assert.ok(url.endsWith('?v=' + hash), url);
    assert.equal(res.headers.get('etag'), `W/"${hash}"`);
    assert.equal(res.headers.get('cache-control'), 'public, max-age=31536000, immutable');
    const cached = await get(url, { 'if-none-match': `"older", "${hash}"` });
    assert.equal(cached.status, 304);
    assert.equal(await cached.text(), '');
    assert.equal(cached.headers.get('etag'), res.headers.get('etag'));
  }
  for (const path of ['/app.js', '/app.js?v=bad', '/sw.js']) {
    const res = await get(path, { 'if-none-match': 'W/"old"' });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-cache');
    assert.equal((await get(path, { 'if-none-match': res.headers.get('etag') })).status, 304);
    if (path === '/sw.js') {
      const sw = await get(path + '?v=' + res.headers.get('etag').slice(3, -1));
      assert.equal(sw.headers.get('cache-control'), 'no-cache');
    }
  }
  const preview = await get('/demo-preview.html?v=123456789abc');
  assert.equal(preview.headers.get('cache-control'), 'no-store');
  assert.match(preview.headers.get('content-security-policy'), /connect-src 'none'/);
});

test('worker never stores documents or private requests and can retry offline', async () => {
  const code = fs.readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8');
  assert.match(code, /ob-shell-v1/);
  assert.doesNotMatch(code, /<script|\.addAll\(/i);
  const events = {};
  const stored = new Map();
  const origin = 'https://example.org';
  const lifecycle = [];
  let network;
  vm.runInNewContext(code, {
    URL, Response,
    self: {
      location: { origin }, addEventListener: (name, fn) => { events[name] = fn; },
      skipWaiting: async () => lifecycle.push('installed'), clients: { claim: async () => lifecycle.push('claimed') },
    },
    caches: {
      keys: async () => ['other', 'ob-shell-v0', 'ob-shell-v1'],
      delete: async key => lifecycle.push(key),
      open: async () => ({ match: async req => stored.get(req.url), put: async (req, res) => stored.set(req.url, res) }),
    },
    fetch: async () => { if (!network) throw new Error('offline'); return network; },
  });
  async function dispatch(name, request) {
    const pending = [];
    let response;
    events[name]({ request, waitUntil: p => pending.push(p), respondWith: p => { response = p; } });
    const result = await response;
    await Promise.all(pending);
    return result;
  }
  await dispatch('install');
  await dispatch('activate');
  assert.deepEqual(lifecycle, ['installed', 'ob-shell-v0', 'claimed']);
  const request = (url, extra) => dispatch('fetch', { method: 'GET', url: new URL(url, origin).href, ...extra });
  const suffix = '?v=123456789abc';
  for (const path of ['/owner/state', '/owner/private.js', '/api/v1/read.js', '/admin/projects.js', '/mcp', '/mcp/private.js', '/demo-preview.html', 'https://elsewhere.org/a.js']) {
    assert.equal(await request(path + suffix), undefined);
  }
  for (const path of ['/app.js', '/app.js?v=bad', '/app.js?v=123456789abc0']) assert.equal(await request(path), undefined);
  const asset = '/app.js' + suffix;
  assert.equal(await request(asset, { method: 'POST' }), undefined);
  const page = await request('/', { mode: 'navigate' });
  assert.equal(page.status, 503);
  const text = await page.text();
  assert.match(text, /Retry/);
  assert.doesNotMatch(text, /<script/i);
  for (const [mime, policy, type, ok] of [
    ['Text/HTML; charset=utf-8', 'public', 'basic', true],
    ['text/javascript', 'public, no-store', 'basic', true],
    ['text/javascript', 'no-cache', 'basic', true],
    ['text/javascript', 'public', 'cors', true],
    ['text/javascript', 'public', 'basic', false],
    ['text/javascript', 'public', 'basic', true],
  ]) {
    assert.equal(stored.size, 0);
    network = { ok, type, headers: new Headers({ 'content-type': mime, 'cache-control': policy }), clone() { return this; } };
    assert.equal(await request('/', { mode: 'navigate' }), network);
    assert.equal(stored.size, 0);
    assert.equal(await request(asset), network);
  }
  assert.equal(stored.size, 1);
  network = null;
  assert.ok(await request(asset));
});

test('review language and interactive block labels are paired', () => {
  assert.deepEqual(Object.keys(STRINGS.en).sort(), Object.keys(STRINGS.zh).sort());
  assert.equal(STRINGS.en.secLook, 'Done \u00b7 review');
  assert.equal(STRINGS.en.markSeen, 'Got it');
  assert.equal(STRINGS.zh.tabAgents, '\u667a\u80fd\u4f53');
  assert.match(STRINGS.zh.noProjects, /\u300cboard project add .+\u300d/);
  for (const key of ['moreMenu', 'newVersionAvailable', 'refreshNow', 'metricsLabel', 'diffLabel',
    'diffBefore', 'diffAfter', 'diffEmpty', 'optionsLabel',
    'optionRecommended', 'optionPick', 'tabsLabel', 'detailsLabel']) assert.ok(STRINGS.en[key] && STRINGS.zh[key]);
});

test('390px touch menu, live selections, keyed rows and rich card state under strict CSP', async t => {
  const chrome = findChrome();
  if (!chrome) return t.skip('Chrome binary not available');
  const board = await startBoard();
  t.after(() => board.close());
  await board.project('mobile');
  const token = await board.addAgent('tester', { label: 'Tester' });
  await board.addAgent('unchanged', { label: 'Unchanged' });
  const body = [
    'Metrics: Items=12 (+2 positive) | Errors=0',
    'Diff: Review | Name: Old -> New | Count: 1 -> 1',
    'Options: Alpha [Recommended] || Beta',
    'Tabs: Breakdown', 'Tab: First | One', 'Tab: Second | Two',
    'Details: Notes', '  Extra context',
  ].join('\n');
  await board.act(token, 'write_card', { project: 'mobile', key: 'sample', state: 'you',
    base: null, title: 'Review changes', ask: 'Ready?', body, options: ['Go', 'Stop'] });
  const link = (await board.admin('POST', '/admin/login-links', {})).data.url;
  const { send, evalJs, on, close } = await openCdp(chrome, tempDir('mobile'));
  t.after(close);
  const errors = [];
  on('Runtime.exceptionThrown', e => errors.push(e.exceptionDetails.text));
  on('Log.entryAdded', ({ entry }) => { if (/security policy/i.test(entry.text)) errors.push(entry.text); });
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true });
  await send('Page.addScriptToEvaluateOnNewDocument', { source: `
    const interval = window.setInterval;
    window.setInterval = (fn, ms, ...args) => {
      if (ms === 10000) { window.poll = ${ownPoll}(fn); return 0; }
      return interval(fn, ms, ...args);
    };
    const realFetch = window.fetch;
    window.fetch = async (...args) => {
      if (args[0] === '/owner/reply') {
        window.replyAttempts = (window.replyAttempts || 0) + 1;
        return Response.json({}, { status: 503 });
      }
      const res = await realFetch(...args);
      if (!window.revision || !res.ok || !['/owner/state', '/owner/audit?limit=100'].includes(args[0])) return res;
      const data = await res.json();
      if (data.cards) {
        data.asset_version = 'abcdef012345';
        data.cards[0].body += '\\nRevision ' + revision;
        data.questions[0].body = 'Question ' + revision;
        data.agents[0].label = 'Agent ' + revision;
      } else data.entries[0].action = 'Activity ' + revision;
      return Response.json(data);
    };
    window.first = selector => document.querySelector(selector);
    window.click = selector => first(selector).click();
  ` });
  await send('Page.navigate', { url: link });
  async function ready(condition) {
    for (let i = 0; i < 100; i++) {
      if (await evalJs(`Boolean(${condition})`)) return;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    assert.fail(`Timed out: ${condition}, ${errors}`);
  }
  await ready('window.poll && document.querySelector(".decision-box")');
  assert.equal(await evalJs(`!!first('#top-more')`), true);
  await ready('navigator.serviceWorker.controller');
  assert.equal(await evalJs(`first('#update-banner').hidden`), true);
  await evalJs(`click('#top-more'); click('#theme-top')`);
  assert.equal(await evalJs(`document.documentElement.dataset.theme`), 'light');
  await evalJs(`click('#top-more'); click('#shortcuts-top')`);
  assert.equal(await evalJs(`first('#shortcuts-dialog').open`), true);
  await evalJs(`click('#shortcuts-close')`);
  assert.equal(await evalJs(`[...document.querySelectorAll('input,textarea,select')]
    .every(e => parseFloat(getComputedStyle(e).fontSize) >= 16)`), true);
  assert.deepEqual(await evalJs(`(() => {
    click('#top-more');
    return [first('#cmdk-top').offsetWidth >= 44, first('#top-more').getAttribute('aria-expanded'),
      [...document.querySelectorAll('#top-more,#top-more-menu button,.mtab,.mview')].every(e => e.offsetWidth >= 44 && e.offsetHeight >= 44),
      document.documentElement.scrollWidth <= 390];
  })()`), [true, 'true', true, true]);
  await evalJs(`document.dispatchEvent(new KeyboardEvent('keydown', {key:'Escape'}))`);
  assert.equal(await evalJs(`first('#top-more-menu').hidden`), true);
  await evalJs(`click('#top-more'); click('#main')`);
  assert.equal(await evalJs(`first('#top-more-menu').hidden`), true);
  await evalJs(`click('#top-more'); click('#lang-top')`);
  assert.equal(await evalJs(`first('.v-metrics').ariaLabel`), STRINGS.zh.metricsLabel);
  await evalJs(`click('#top-more'); click('#lang-top'); click('.card-more > summary');
    click('[data-wb-tab-idx="1"]'); click('.v-opt.is-rec button')`);
  await ready('first(".card-more").open');
  assert.deepEqual(await evalJs(`['.v-tabs [role="tabpanel"]:not([hidden])', '.dt-sub + *'].map((s) => first(s).checkVisibility() && first(s).innerText)`), ['Two', 'Extra context']);
  assert.equal(await evalJs(`first('.decision-box textarea').value`), 'Alpha');
  assert.equal(await evalJs('window.replyAttempts || 0'), 0);
  await evalJs(`window.revision = 1; window.poll()`);
  await ready('first("#main").textContent.includes("Revision 1")');
  assert.deepEqual(await evalJs(`[first('[data-wb-tab-idx="1"]').ariaSelected,
    first('.card-more').open, first('#update-banner').hidden,
    first('.decision-box textarea').value]`), ['true', true, false, 'Alpha']);
  await evalJs(`document.dispatchEvent(new Event('visibilitychange'))`);
  for (const [index, selector, label] of [[1, '.ask-text', 'Question'], [2, 'tbody tr', 'Agent'], [3, 'tbody tr', 'Activity']]) {
    await evalJs(`click('.mview:nth-child(${index})')`);
    await ready(`first('${selector}') && first('#main').textContent.includes('${label} ')`);
    if (index === 1) {
      await evalJs(`click('.opt-btn')`);
      await ready('window.replyAttempts === 1 && !first(".opt-btn").disabled');
      assert.equal(await evalJs(`first('.decision-box textarea').value`), 'Alpha');
    }
    await evalJs(`window.row = first('${selector}'); window.container = first('#main').firstElementChild;
      window.sibling = first('tbody tr:nth-child(2)'); poll()`);
    assert.equal(await evalJs(`row === first('${selector}')`), true);
    const expected = await evalJs(`(() => {
      const range = document.createRange();
      range.selectNodeContents(row);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      window.selected = getSelection().toString();
      return '${label} ' + (++window.revision);
    })()`);
    await evalJs('poll()');
    assert.equal(await evalJs(`!!selected && selected === getSelection().toString() && row.isConnected`), true);
    await evalJs(`getSelection().removeAllRanges(); document.dispatchEvent(new Event('pointerup'))`);
    await ready(`first('#main').textContent.includes('${expected}')`);
    assert.equal(await evalJs('container.isConnected'), true);
    if (index === 2) assert.equal(await evalJs('sibling.isConnected'), true);
  }
  // An unsent draft prevented the prior refresh. Clearing it permits a foreground reload.
  await evalJs(`click('.mview'); const field = first('.decision-box textarea');
    field.value = ''; field.dispatchEvent(new Event('input')); field.blur();
    document.dispatchEvent(new Event('visibilitychange'))`);
  await ready('window.poll && !window.revision && document.querySelector(".decision-box")');
  assert.equal(await evalJs(`first('#update-banner').hidden`), true);
  assert.deepEqual(errors, []);
});
