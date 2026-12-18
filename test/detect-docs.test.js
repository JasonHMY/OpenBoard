import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, test } from 'node:test';
import { startBoard } from './helpers.js';
import { main as cli } from '../src/cli.js';
import { defaultEntryPath } from '../src/install.js';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const BOARD_BIN = path.join(ROOT, 'bin', 'board');

async function runCliCapture(argv, env) {
  let stdout = '';
  let stderr = '';
  const origOut = process.stdout.write.bind(process.stdout);
  const origErr = process.stderr.write.bind(process.stderr);
  process.stdout.write = (chunk) => { stdout += String(chunk); return true; };
  process.stderr.write = (chunk) => { stderr += String(chunk); return true; };
  let code;
  let error = null;
  try {
    code = await cli(argv, env);
  } catch (e) {
    error = e;
    code = e.exitCode ?? 2;
  } finally {
    process.stdout.write = origOut;
    process.stderr.write = origErr;
  }
  return { code, stdout, stderr, error };
}

describe('Batch 4D: Zero-write bin/board detect, --preset defaults & agent setup docs', () => {
  test('bin/board detect works with or without Node 24, falls back to generic/pull, and creates ZERO files or directories', (t) => {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-detect-empty-'));
    t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));
    const fakeHome = path.join(sandbox, 'home');
    const fakeBoardHome = path.join(sandbox, 'board-home-must-not-exist');
    const fakeApps = path.join(sandbox, 'apps');
    fs.mkdirSync(fakeHome, { recursive: true });
    fs.mkdirSync(fakeApps, { recursive: true });

    // 1. Minimal PATH with NO node and NO docker -> pure bash detect still exits 0 and emits valid JSON!
    const noNode = spawnSync('/usr/bin/env', ['bash', BOARD_BIN, 'detect', '--json'], {
      cwd: sandbox,
      env: {
        PATH: '/usr/bin:/bin',
        HOME: fakeHome,
        BOARD_HOME: fakeBoardHome,
        BOARD_DOCKER: 'nonexistent-docker-binary',
        BOARD_DETECT_APPS_DIR: fakeApps,
      },
      encoding: 'utf8',
    });
    assert.equal(noNode.status, 0, `detect failed without node: ${noNode.stderr}`);
    const data1 = JSON.parse(noNode.stdout);
    assert.equal(data1.docker, false);
    assert.equal(data1.compose, false);
    assert.equal(data1.node24, false);
    assert.deepEqual(data1.clients, []);
    assert.equal(data1.recommended_preset, 'generic');
    assert.equal(data1.recommended_channel, 'pull');

    // Strictly ZERO writes: fakeBoardHome must NOT exist and fakeHome must still be empty!
    assert.equal(fs.existsSync(fakeBoardHome), false, 'detect must never create BOARD_HOME');
    assert.deepEqual(fs.readdirSync(fakeHome), [], 'detect must never create files in HOME');

    // 2. Human-readable output also exits 0 with zero writes
    const human = spawnSync('/usr/bin/env', ['bash', BOARD_BIN, 'detect'], {
      cwd: sandbox,
      env: {
        PATH: '/usr/bin:/bin',
        HOME: fakeHome,
        BOARD_HOME: fakeBoardHome,
        BOARD_DOCKER: 'nonexistent-docker-binary',
        BOARD_DETECT_APPS_DIR: fakeApps,
      },
      encoding: 'utf8',
    });
    assert.equal(human.status, 0, human.stderr);
    assert.match(human.stdout, /recommended preset:\s+generic/i);
    assert.equal(fs.existsSync(fakeBoardHome), false);

    // 3. Single client (.codex only) with Node 24 in isolated PATH -> recommends codex
    const fakeHomeCodex = path.join(sandbox, 'home-codex');
    fs.mkdirSync(path.join(fakeHomeCodex, '.codex'), { recursive: true });
    const onlyCodex = spawnSync('/bin/bash', [BOARD_BIN, 'detect', '--json'], {
      cwd: sandbox,
      env: {
        PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
        HOME: fakeHomeCodex,
        BOARD_HOME: fakeBoardHome,
        BOARD_DOCKER: 'nonexistent-docker-binary',
        BOARD_DETECT_APPS_DIR: fakeApps,
      },
      encoding: 'utf8',
    });
    assert.equal(onlyCodex.status, 0, onlyCodex.stderr);
    const dataCodex = JSON.parse(onlyCodex.stdout);
    assert.equal(dataCodex.node24, true);
    assert.deepEqual(dataCodex.clients, ['codex']);
    assert.equal(dataCodex.recommended_preset, 'codex');
    assert.equal(dataCodex.recommended_channel, 'pull');
    assert.equal(fs.existsSync(fakeBoardHome), false);

    // 4. With Node 24 in PATH and all 4 client directories present -> detects all 4, still creates ZERO files!
    fs.mkdirSync(path.join(fakeHome, '.t3'));
    fs.mkdirSync(path.join(fakeHome, '.claude'));
    fs.mkdirSync(path.join(fakeHome, '.codex'));
    fs.mkdirSync(path.join(fakeHome, '.openbot'));
    const withClients = spawnSync('/bin/bash', [BOARD_BIN, 'detect', '--json'], {
      cwd: sandbox,
      env: {
        ...process.env,
        HOME: fakeHome,
        BOARD_HOME: fakeBoardHome,
        BOARD_DOCKER: 'nonexistent-docker-binary',
        BOARD_DETECT_APPS_DIR: fakeApps,
      },
      encoding: 'utf8',
    });
    assert.equal(withClients.status, 0, withClients.stderr);
    const data2 = JSON.parse(withClients.stdout);
    assert.equal(data2.node24, true);
    assert.deepEqual(data2.clients, ['t3', 'claude-code', 'codex', 'openbot']);
    assert.equal(data2.recommended_preset, 't3');
    assert.equal(data2.recommended_channel, 'pull');
    assert.equal(fs.existsSync(fakeBoardHome), false);
  });

  test('--preset applies safe defaults on agent add/join, allows explicit overrides, and rejects unknown presets', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-preset-home-'));
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-preset-work-'));
    fs.chmodSync(home, 0o700);
    t.after(() => {
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(work, { recursive: true, force: true });
    });

    const origCwd = process.cwd();
    process.chdir(work);
    t.after(() => process.chdir(origCwd));

    const env = {
      ...process.env,
      HOME: work,
      BOARD_ROOT: ROOT,
      BOARD_HOME: home,
      BOARD_URL: board.base,
      BOARD_ADMIN_KEY: board.adminKey,
    };

    // Unknown preset -> exit 2
    const bad = await runCliCapture(['agent', 'add', 'bad-preset', '--preset', 'bogus'], env);
    assert.equal(bad.code, 2);

    // --preset claude-code -> defaults kind=claude-code and entry=./CLAUDE.md
    const cc = await runCliCapture(['agent', 'add', 'cc-bot', '--preset', 'claude-code'], env);
    assert.equal(cc.code, 0, cc.error?.message || cc.stdout);
    assert.equal(fs.existsSync(path.join(work, 'CLAUDE.md')), true);
    assert.equal((await board.admin('GET', '/admin/agents/cc-bot')).data.agent.kind, 'claude-code');
    assert.equal((await runCliCapture(['agent', 'remove', 'cc-bot'], env)).code, 0);
    assert.equal(fs.existsSync(path.join(work, 'CLAUDE.md')), false);

    // --preset generic on join -> defaults kind=other and standalone entry file
    const inv = await board.admin('POST', '/admin/invites', { minutes: 10 });
    const gen = await runCliCapture(['join', '--code', inv.data.code, '--id', 'gen-bot', '--preset', 'generic'], env);
    assert.equal(gen.code, 0, gen.error?.message || gen.stdout);
    assert.equal(fs.existsSync(defaultEntryPath(home, 'gen-bot')), true);
    assert.equal((await board.admin('GET', '/admin/agents/gen-bot')).data.agent.kind, 'other');

    // Explicit --kind and --entry override --preset codex defaults
    const customEntry = path.join(work, 'CUSTOM.md');
    const ov = await runCliCapture([
      'agent', 'add', 'ov-bot', '--preset', 'codex', '--kind', 'custom-kind', '--entry', customEntry,
    ], env);
    assert.equal(ov.code, 0, ov.error?.message || ov.stdout);
    assert.equal(fs.existsSync(customEntry), true);
    assert.equal(fs.existsSync(path.join(work, 'AGENTS.md')), false);
    assert.equal((await board.admin('GET', '/admin/agents/ov-bot')).data.agent.kind, 'custom-kind');

    // --preset t3 with explicit .toml --hook-config preserves .toml format inference instead of forcing json
    const tomlCfg = path.join(work, 'custom.toml');
    fs.writeFileSync(tomlCfg, 'model = "demo"\n', 'utf8');
    const hookToml = await runCliCapture([
      'agent', 'add', 'toml-bot', '--preset', 't3', '--entry', path.join(work, 'T3.md'),
      '--with-hook', '--hook-config', tomlCfg,
    ], env);
    assert.equal(hookToml.code, 0, hookToml.error?.message || hookToml.stdout);
    assert.match(fs.readFileSync(tomlCfg, 'utf8'), /^notify = \[/m);
    assert.equal((await runCliCapture(['agent', 'remove', 'toml-bot'], env)).code, 0);
    assert.equal(fs.readFileSync(tomlCfg, 'utf8'), 'model = "demo"\n');

    // --preset codex with extensionless --hook-config uses preset's toml default
    const noExtCfg = path.join(work, 'codex-config-noext');
    fs.writeFileSync(noExtCfg, 'model = "demo"\n', 'utf8');
    const hookCodex = await runCliCapture([
      'agent', 'add', 'codex-noext-bot', '--preset', 'codex', '--entry', path.join(work, 'CX.md'),
      '--with-hook', '--hook-config', noExtCfg,
    ], env);
    assert.equal(hookCodex.code, 0, hookCodex.error?.message || hookCodex.stdout);
    assert.match(fs.readFileSync(noExtCfg, 'utf8'), /^notify = \[/m);
    assert.equal((await runCliCapture(['agent', 'remove', 'codex-noext-bot'], env)).code, 0);
    assert.equal(fs.readFileSync(noExtCfg, 'utf8'), 'model = "demo"\n');
  });

  test('SKILL.md, README.md, AGENT_INSTALL.md, and docs/channels.md stay ASCII, never pipe curl|sh, and document honest driver coverage', () => {
    const docs = ['SKILL.md', 'README.md', 'AGENT_INSTALL.md', path.join('docs', 'channels.md')];
    for (const rel of docs) {
      const full = path.join(ROOT, rel);
      assert.equal(fs.existsSync(full), true, `${rel} must exist`);
      const text = fs.readFileSync(full, 'utf8');
      assert.equal(/[\u3400-\u9fff]/.test(text), false, `${rel} must not contain CJK`);
      assert.equal(/(?:curl|wget)[^\n|]*\|\s*(?:ba)?sh\b/i.test(text), false, `${rel} must never pipe download into shell`);
    }
    const skill = fs.readFileSync(path.join(ROOT, 'SKILL.md'), 'utf8');
    assert.match(skill, /\.\/bin\/board detect/);
    assert.match(skill, /--preset/);
    assert.match(skill, /Residue: 0/);
    assert.match(skill, /push-webhook/);
    assert.match(skill, /push-t3/);

    const channels = fs.readFileSync(path.join(ROOT, 'docs', 'channels.md'), 'utf8');
    assert.match(channels, /board relay target add/);
    assert.match(channels, /board agent route/);
    assert.match(channels, /delivery_permit/);
    assert.match(channels, /allowed_destinations/);
  });
});
