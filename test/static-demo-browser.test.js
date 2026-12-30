import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { test } from 'node:test';
import { buildStaticDemo } from '../scripts/build-static-demo.mjs';
import { findChrome, openCdp } from './chrome.js';
import { tempDir } from './helpers.js';

test('static demo boots under a subpath with readable counts, local preview and strict CSP', { timeout: 30000 }, async (t) => {
  const chrome = findChrome();
  if (!chrome) return t.skip('Chrome unavailable');
  const { outDir, files } = buildStaticDemo(path.join(tempDir('demo-site'), 'site'));
  const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript',
    '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
  const requests = [];
  const server = http.createServer((req, res) => {
    const name = new URL(req.url, 'http://localhost').pathname;
    requests.push(name);
    const rel = name.startsWith('/OpenBoard/') && (name.slice('/OpenBoard/'.length) || 'index.html');
    if (!files.includes(rel)) return res.writeHead(404).end();
    res.setHeader('Content-Type', types[path.extname(rel)]);
    res.end(fs.readFileSync(path.join(outDir, rel)));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const cdp = await openCdp(chrome, tempDir('static-chrome'));
  t.after(() => cdp.close());
  await cdp.send('Page.enable');
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.violations = [];
    Object.defineProperty(window, 'Notification', { get() { violations.push('notification'); } });
    for (const method of ['getItem', 'setItem', 'removeItem', 'clear']) {
      const original = Storage.prototype[method];
      Storage.prototype[method] = function(key, ...rest) {
        if (this !== localStorage || !['wb-demo-lang', 'wb-demo-theme'].includes(key)) violations.push(method);
        return original.call(this, key, ...rest);
      };
    }
    document.addEventListener('securitypolicyviolation', e => window.violations.push(e.effectiveDirective));
  ` });
  const loaded = new Promise(resolve => cdp.on('Page.loadEventFired', resolve));
  await cdp.send('Page.navigate', { url: 'http://127.0.0.1:' + server.address().port + '/OpenBoard/' });
  await loaded;
  const counts = await cdp.evalJs(`new Promise(resolve => {
    const start = performance.now();
    function ready() {
      const items = Array.from(document.querySelectorAll('.sec-count'), el => el.textContent.trim());
      if (items.length || performance.now() - start > 4000) resolve(items);
      else requestAnimationFrame(ready);
    }
    ready();
  })`);
  assert.deepEqual(await cdp.evalJs('window.violations'), []);
  assert.equal(await cdp.evalJs("document.querySelector('#notify-top').hidden && document.querySelector('#notify-side').hidden"), true);
  assert.match(await cdp.evalJs('document.title'), /^\([1-9][0-9]*\) OpenBoard$/);
  assert.ok(counts.length > 0, 'static demo must show section counts');
  for (const value of counts) assert.match(value, /^[0-9]+$/);
  assert.equal(await cdp.evalJs('document.querySelectorAll("number-flow").length'), 0);
  assert.deepEqual(await cdp.evalJs("[...document.querySelectorAll('.computers bdi')].map(el => el.textContent)"),
    ['Studio', 'Build server']);
  await cdp.evalJs("document.querySelector('.computers summary').click()");
  for (let i = 0; i < 100 && !await cdp.evalJs("!!document.querySelector('.computer-plot')"); i++) {
    await new Promise(resolve => setTimeout(resolve, 30));
  }
  assert.equal(await cdp.evalJs("document.querySelectorAll('.computer-plot').length"), 3);
  const framePath = await cdp.evalJs(`new Promise(resolve => {
    const frame = document.getElementById('pv-frame');
    frame.addEventListener('load', () => resolve(new URL(frame.src).pathname), { once: true });
    document.querySelector('[data-card="web-app/release-report"] [data-preview-open]').click();
    if (!document.getElementById('pv-drawer').open) resolve('drawer did not open');
  })`);
  assert.equal(framePath, '/OpenBoard/demo-preview.html');
  assert.ok(requests.includes(framePath));
  assert.deepEqual(requests.filter(url => !url.startsWith('/OpenBoard/')), []);
  assert.deepEqual(await cdp.evalJs('window.violations'), []);
});
