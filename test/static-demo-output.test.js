import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { buildStaticDemo } from '../scripts/build-static-demo.mjs';
import { REPO, tempDir } from './helpers.js';

test('static demo accepts a new nested path or an empty directory, but never rebuilds in place', () => {
  const dir = tempDir('demo-output');
  for (const out of [dir, path.join(tempDir('demo-parent'), 'new', 'site')]) {
    const { outDir, files } = buildStaticDemo(out);
    assert.equal(outDir, out);
    for (const file of files) assert.ok(fs.statSync(path.join(out, file)).isFile());
    const index = path.join(out, 'index.html');
    fs.writeFileSync(index, 'keep');
    assert.throws(() => buildStaticDemo(out), /empty/i);
    assert.equal(fs.readFileSync(index, 'utf8'), 'keep');
  }
});

test('static demo CLI leaves even hidden entries alone', () => {
  const dir = tempDir('demo-existing');
  const file = path.join(dir, '.keep');
  fs.writeFileSync(file, 'keep');
  const result = spawnSync(process.execPath, [path.join(REPO, 'scripts/build-static-demo.mjs'),
    '--out=' + dir], { encoding: 'utf8' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /empty/i);
  assert.equal(fs.readFileSync(file, 'utf8'), 'keep');
  assert.deepEqual(fs.readdirSync(dir), ['.keep']);
});

test('static demo rejects files, dangling links and links anywhere in the output path', () => {
  const dir = tempDir('demo-path');
  const file = path.join(dir, 'file');
  const link = path.join(dir, 'alias');
  const real = tempDir('demo-real');
  const dangling = path.join(dir, 'dangling');
  fs.writeFileSync(file, 'keep');
  fs.symlinkSync(real, link);
  fs.symlinkSync(path.join(dir, 'missing'), dangling);
  for (const out of [file, path.join(file, 'site'), link, path.join(link, 'new', 'site'), dangling]) {
    assert.throws(() => buildStaticDemo(out));
  }
  assert.equal(fs.readFileSync(file, 'utf8'), 'keep');
  assert.equal(fs.readlinkSync(link), real);
  assert.equal(fs.readlinkSync(dangling), path.join(dir, 'missing'));
  assert.deepEqual(fs.readdirSync(real), []);
});

test('static demo rejects invalid values and even an empty working directory', (t) => {
  const dir = fs.realpathSync(tempDir('demo-cwd'));
  t.mock.method(process, 'cwd', () => dir);
  for (const out of [null, [], 42, dir, path.join(dir, 'new', '..')]) {
    assert.throws(() => buildStaticDemo(out));
  }
  assert.deepEqual(fs.readdirSync(dir), []);
});

for (const name of ['index.html', 'demo-preview.html', 'manifest.webmanifest', 'app.js']) {
  test('static demo preserves a file created just before writing ' + name, (t) => {
    const dir = tempDir('demo-collision');
    const method = name === 'app.js' ? 'copyFileSync' : 'writeFileSync';
    const original = fs[method];
    const write = fs.writeFileSync;
    t.mock.method(fs, method, (...args) => {
      const dst = args[method === 'copyFileSync' ? 1 : 0];
      if (path.basename(dst) === name) write(dst, 'keep', { flag: 'wx' });
      return original(...args);
    });
    assert.throws(() => buildStaticDemo(dir), { code: 'EEXIST' });
    assert.equal(fs.readFileSync(path.join(dir, name), 'utf8'), 'keep');
    if (name !== 'index.html') assert.ok(fs.existsSync(path.join(dir, 'index.html')));
    assert.throws(() => buildStaticDemo(dir), /empty/i);
  });
}

for (const kind of ['link', 'file']) {
  test('static demo stops if design-system appears as a ' + kind + ' during export', (t) => {
    const dir = tempDir('demo-interrupt');
    const other = tempDir('demo-other');
    const nested = path.join(dir, 'design-system');
    const write = fs.writeFileSync;
    t.mock.method(fs, 'writeFileSync', (dst, ...args) => {
      write(dst, ...args);
      if (path.basename(dst) === 'index.html') {
        if (kind === 'link') fs.symlinkSync(other, nested);
        else write(nested, 'keep');
      }
    });
    assert.throws(() => buildStaticDemo(dir));
    assert.deepEqual(fs.readdirSync(other), []);
    if (kind === 'link') assert.equal(fs.readlinkSync(nested), other);
    else assert.equal(fs.readFileSync(nested, 'utf8'), 'keep');
    assert.ok(fs.existsSync(path.join(dir, 'index.html')));
    assert.throws(() => buildStaticDemo(dir), /empty/i);
  });
}

if (process.platform === 'darwin') {
  test('static demo accepts the macOS /var temporary directory alias', (t) => {
    const dir = fs.mkdtempSync('/var/tmp/demo-output-');
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const { outDir } = buildStaticDemo(dir);
    assert.equal(outDir, dir);
    assert.ok(fs.existsSync(path.join('/private' + dir, 'index.html')));
  });
}

for (const script of ['privacy-scan.js', 'build-static-demo.mjs']) {
  test(`direct and symlinked ${script} run, importing it does not`, () => {
    const cwd = tempDir('cli');
    assert.equal(spawnSync('git', ['init', '-q'], { cwd }).status, 0);
    fs.writeFileSync(path.join(cwd, 'sample'), 'example');
    const deny = path.join(tempDir('terms'), 'list');
    fs.writeFileSync(deny, 'absent-word');
    const source = path.resolve(REPO, 'scripts', script);
    const alias = path.join(tempDir('alias'), script);
    fs.symlinkSync(source, alias);
    const invoke = (args) => {
      const result = spawnSync(process.execPath, args, { cwd, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      return result.stdout;
    };
    for (const entry of [alias, path.relative(cwd, alias), source]) {
      if (script === 'privacy-scan.js') {
        assert.match(invoke([entry, '--deny-list', deny]), /privacy-scan: 1 terms, 1 files/);
      } else {
        const out = path.join(tempDir('output'), 'site');
        assert.match(invoke([entry, '--out', out]), /static-demo: built/);
        assert.ok(fs.existsSync(path.join(out, 'index.html')));
      }
    }
    assert.equal(invoke(['-e', `import(${JSON.stringify(alias)})`]), '');
  });
}
