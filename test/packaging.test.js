import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { REPO } from './helpers.js';

const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8');

describe('packaging', () => {
  test('Node 24 everywhere and pg is the only production dependency', () => {
    const pkg = JSON.parse(read('package.json'));
    assert.equal(pkg.engines.node, '>=24');
    assert.deepEqual(Object.keys(pkg.dependencies), ['pg']);
    assert.equal(pkg.devDependencies, undefined);
    assert.equal(pkg.license, 'MIT');
    assert.match(read('Dockerfile'), /^FROM node:24-/m);
  });

  test('bin/board knows every image the install can pull', () => {
    const listed = /pulled_images=\(([^)]*)\)/.exec(read('bin/board'))[1].trim().split(/\s+/);
    const db = /image:\s*(postgres:\S+)/.exec(read('docker-compose.yml'))[1];
    const base = /^FROM\s+(\S+)/m.exec(read('Dockerfile'))[1];
    assert.deepEqual(listed.sort(), [db, base].sort());
    assert.match(read('docker-compose.yml'), /image: workboard-core-app:local/);
    assert.match(read('bin/board'), /app_image=workboard-core-app:local/);
  });

  test('the board is only published on 127.0.0.1 and the database not at all', () => {
    const compose = read('docker-compose.yml');
    assert.match(compose, /- "127\.0\.0\.1:\$\{BOARD_PORT:-8080\}:8080"/);
    assert.equal((compose.match(/ports:/g) ?? []).length, 1);
  });

  test('no CJK text outside the page string table', () => {
    const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], { cwd: REPO, encoding: 'utf8' })
      .split('\n').filter(Boolean).filter((f) => f !== 'public/i18n.js' && fs.existsSync(path.join(REPO, f)));
    const cjk = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/;
    const offenders = files.filter((f) => cjk.test(read(f)));
    assert.deepEqual(offenders, []);
  });

  test('the page has English and Chinese strings with the same keys', async () => {
    const { STRINGS } = await import('../public/i18n.js');
    assert.deepEqual(Object.keys(STRINGS.zh).sort(), Object.keys(STRINGS.en).sort());
  });

  test('install docs never pipe a download into a shell', () => {
    for (const f of ['AGENT_INSTALL.md', 'README.md']) {
      if (!fs.existsSync(path.join(REPO, f))) continue;
      assert.doesNotMatch(read(f), /(curl|wget)[^\n|]*\|\s*(sudo\s+)?(ba)?sh/);
    }
  });
});
