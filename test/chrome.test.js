import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import { test } from 'node:test';
import { findChrome } from './chrome.js';
import { TMP } from './helpers.js';

const alive = (pid) => {
  try { process.kill(pid, 0); return true; } catch { return false; }
};

test('a browser quits when the test that opened it is killed', { skip: !findChrome() && 'Chrome not installed' }, async () => {
  const child = spawn(process.execPath, ['--input-type=module', '-e', `
    import { findChrome, openCdp } from ${JSON.stringify(new URL('./chrome.js', import.meta.url).href)};
    const page = await openCdp(findChrome(), ${JSON.stringify(path.join(TMP, 'killed-chrome'))});
    console.log(await page.evalJs('1 + 1'), page.pid);
    setInterval(() => {}, 1000);
  `], { stdio: ['ignore', 'pipe', 'inherit'] });
  const [said] = await once(child.stdout, 'data');
  const [sum, pid] = String(said).trim().split(' ').map(Number);
  try {
    assert.equal(sum, 2);
    assert.ok(alive(pid));
    child.kill('SIGKILL');
    await once(child, 'exit');
    for (let i = 0; i < 100 && alive(pid); i += 1) await new Promise((r) => setTimeout(r, 100));
    assert.equal(alive(pid), false, 'the browser is still running');
  } finally {
    child.kill('SIGKILL');
    if (alive(pid)) process.kill(pid, 'SIGKILL');
  }
});
