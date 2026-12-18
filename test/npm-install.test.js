import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { REPO, freePort, run, tempDir } from './helpers.js';

function cleanEnv(extra = {}) {
  return {
    PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`,
    ...extra,
  };
}

function parseNpmPackJson(stdout) {
  const parsed = JSON.parse(stdout);
  if (Array.isArray(parsed)) return parsed[0];
  if (parsed && typeof parsed === 'object') {
    const vals = Object.values(parsed);
    if (vals.length && vals[0] && typeof vals[0] === 'object') return vals[0];
    return parsed;
  }
  throw new Error('Unexpected npm pack --json output');
}

describe('npm packaging (openboard-ai), tarball allowlist, and symlinked bin execution', () => {
  test('package.json keeps private:true safety gate, os/bin/files allowlist, and packs cleanly', (t) => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
    const lock = JSON.parse(fs.readFileSync(path.join(REPO, 'package-lock.json'), 'utf8'));
    assert.equal(pkg.name, 'openboard-ai');
    assert.equal(lock.name, 'openboard-ai');
    assert.equal(lock.packages[''].name, 'openboard-ai');
    assert.equal(pkg.private, true, 'keep private:true until explicit maintainer npm publish approval');
    assert.deepEqual(pkg.os, ['darwin', 'linux']);
    assert.deepEqual(pkg.bin, { 'openboard-ai': 'bin/board', openboard: 'bin/board' });
    assert.deepEqual(lock.packages[''].bin, pkg.bin);

    const packDir = tempDir('npm-pack');
    const packOut = execFileSync('npm', ['pack', '--json', '--pack-destination', packDir], {
      cwd: REPO,
      encoding: 'utf8',
    });
    const meta = parseNpmPackJson(packOut);
    assert.ok(meta.filename, 'npm pack must report tarball filename');
    const packedFiles = new Set((meta.files || []).map((f) => f.path));

    for (const mustHave of [
      'bin/board',
      'src/cli.js',
      'src/server.js',
      'src/db-sqlite.js',
      'src/local-lock.js',
      'src/local-server.js',
      'schema.sql',
      'schema-sqlite.sql',
      'public/index.html',
      'LICENSE',
      'README.md',
      'SKILL.md',
      'AGENT_INSTALL.md',
      'SECURITY.md',
      'docs/api.md',
      'docs/channels.md',
    ]) {
      assert.equal(packedFiles.has(mustHave), true, `tarball must include ${mustHave}`);
    }
    for (const mustExclude of [
      '.env',
      'docker-compose.yml',
      'Dockerfile',
      'docs/RELEASING.md',
      'CHANGELOG.md',
      'CONTRIBUTING.md',
    ]) {
      assert.equal(packedFiles.has(mustExclude), false, `tarball must exclude ${mustExclude}`);
    }
    for (const f of packedFiles) {
      assert.equal(f.startsWith('test/'), false, `tarball must exclude test file ${f}`);
      assert.equal(f.startsWith('.github/'), false, `tarball must exclude workflow file ${f}`);
      assert.equal(f.startsWith('scripts/'), false, `tarball must exclude script ${f}`);
    }
    t.diagnostic(`packed ${meta.filename}: ${packedFiles.size} files`);
  });

  test('packed tarball installed behind npm-style relative symlinks runs local mode end-to-end and fails closed on Docker commands', async (t) => {
    const packDir = tempDir('npm-symlink-pack');
    const packOut = execFileSync('npm', ['pack', '--json', '--pack-destination', packDir], {
      cwd: REPO,
      encoding: 'utf8',
    });
    const meta = parseNpmPackJson(packOut);
    const tarball = path.join(packDir, meta.filename);

    // Simulate npm global prefix layout with real relative symlinks and ZERO node_modules inside the package.
    const prefix = tempDir('npm-prefix');
    const pkgDir = path.join(prefix, 'lib', 'node_modules', 'openboard-ai');
    const binDir = path.join(prefix, 'bin');
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.mkdirSync(binDir, { recursive: true });
    execFileSync('tar', ['-xzf', tarball, '-C', pkgDir, '--strip-components=1']);

    const openboardAiBin = path.join(binDir, 'openboard-ai');
    const openboardBin = path.join(binDir, 'openboard');
    fs.symlinkSync('../lib/node_modules/openboard-ai/bin/board', openboardAiBin);
    // Also verify chained relative symlink resolution
    fs.symlinkSync('./openboard-ai', openboardBin);

    const home = tempDir('npm-user-home');
    const boardHome = path.join(home, '.config', 'openboard');
    const env = cleanEnv({
      HOME: home,
      BOARD_HOME: boardHome,
      BOARD_DOCKER: 'nonexistent-docker-binary',
      BOARD_SCAN_DIRS: home,
      BOARD_DETECT_APPS_DIR: path.join(home, 'no-apps'),
    });

    t.after(async () => {
      if (fs.existsSync(path.join(boardHome, 'local.env'))) {
        await run(openboardAiBin, ['down', '--force'], { cwd: home, env }).catch(() => {});
      }
    });

    // 1. Relative symlink detect --json works with zero writes
    const det = await run(openboardAiBin, ['detect', '--json'], { cwd: home, env });
    assert.equal(det.code, 0, det.all);
    const detJson = JSON.parse(det.out);
    assert.equal(detJson.local_sqlite_supported, true);
    assert.equal(detJson.recommended_mode, 'local');
    assert.equal(fs.existsSync(boardHome), false);

    // 2. Docker setup fails closed cleanly in npm install (no docker-compose.yml)
    const setupFail = await run(openboardAiBin, ['setup'], { cwd: home, env });
    assert.equal(setupFail.code, 2, setupFail.all);
    assert.match(setupFail.err, /requires a full repository checkout/);

    // 3. Local up via chained relative symlink `openboard` starts server with zero node_modules
    const port = await freePort();
    const up = await run(openboardBin, ['up', '--port', String(port)], { cwd: home, env });
    assert.equal(up.code, 0, up.all);
    assert.match(up.out, /OpenBoard local server started/);
    assert.match(up.out, /\/login#t=wbl_/);

    // 4. status, doctor, down, and uninstall (Residue: 0) all succeed via symlinked bin
    const st = await run(openboardAiBin, ['status', '--json'], { cwd: home, env });
    assert.equal(st.code, 0, st.all);
    assert.equal(JSON.parse(st.out).healthy, true);

    const doc = await run(openboardAiBin, ['doctor'], { cwd: home, env });
    assert.equal(doc.code, 0, doc.all);
    assert.match(doc.out, /ok\s+local server is running and healthy/);

    const down = await run(openboardAiBin, ['down'], { cwd: home, env });
    assert.equal(down.code, 0, down.all);

    const uninst = await run(openboardAiBin, ['uninstall'], { cwd: home, env });
    assert.equal(uninst.code, 0, uninst.all);
    assert.match(uninst.out, /Residue: 0/);
    assert.equal(fs.existsSync(boardHome), false);
  });

  test('npm install -g --prefix creates working symlinked openboard-ai binary (skips gracefully when offline)', async (t) => {
    const packDir = tempDir('npm-global-pack');
    const packOut = execFileSync('npm', ['pack', '--json', '--pack-destination', packDir], {
      cwd: REPO,
      encoding: 'utf8',
    });
    const meta = parseNpmPackJson(packOut);
    const tarball = path.join(packDir, meta.filename);
    const prefix = tempDir('npm-global-prefix');

    const inst = await run('npm', ['install', '-g', '--prefix', prefix, '--prefer-offline', '--no-audit', '--no-fund', tarball], {
      cwd: packDir,
      env: cleanEnv({
        HOME: tempDir('npm-global-home'),
        npm_config_cache: path.join(os.homedir(), '.npm'),
      }),
    });
    if (inst.code !== 0) {
      t.skip(`npm offline install unavailable in this environment (${inst.err.trim().split('\n')[0] || `exit ${inst.code}`})`);
      return;
    }

    const binPath = path.join(prefix, 'bin', 'openboard-ai');
    assert.equal(fs.lstatSync(binPath).isSymbolicLink(), true);
    const det = await run(binPath, ['detect', '--json'], {
      cwd: packDir,
      env: cleanEnv({ HOME: tempDir('npm-det-home'), BOARD_DOCKER: 'nonexistent-docker-binary' }),
    });
    assert.equal(det.code, 0, det.all);
    assert.equal(JSON.parse(det.out).local_sqlite_supported, true);
  });
});
