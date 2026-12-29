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

    // 4. With Node 24 in PATH and all 6 client directories present -> detects all 6, still creates ZERO files!
    fs.mkdirSync(path.join(fakeHome, '.cursor'));
    fs.mkdirSync(path.join(fakeHome, '.gemini'));
    fs.mkdirSync(path.join(fakeHome, '.t3'));
    fs.mkdirSync(path.join(fakeHome, '.claude'));
    fs.mkdirSync(path.join(fakeHome, '.codex'));
    fs.mkdirSync(path.join(fakeHome, '.openbot'));
    const inherited = { ...process.env };
    for (const name of ['CLAUDECODE', 'CODEX_THREAD_ID', 'GEMINI_CLI', 'CURSOR_AGENT']) delete inherited[name];
    const withClients = spawnSync('/bin/bash', [BOARD_BIN, 'detect', '--json'], {
      cwd: sandbox,
      env: {
        ...inherited,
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
    assert.deepEqual(data2.clients, ['claude-code', 'codex', 'cursor', 'gemini-cli', 't3', 'openbot']);
    assert.equal(data2.recommended_preset, 'generic');
    assert.equal(data2.recommended_channel, 'pull');
    assert.equal(fs.existsSync(fakeBoardHome), false);

    // 5. Unset HOME, BOARD_HOME, and XDG_CONFIG_HOME still works with Bash 3.2 set -u and zero writes
    const noHome = spawnSync('/bin/bash', [BOARD_BIN, 'detect', '--json'], {
      cwd: sandbox,
      env: {
        PATH: '/usr/bin:/bin',
        BOARD_DOCKER: 'nonexistent-docker-binary',
        BOARD_DETECT_APPS_DIR: fakeApps,
      },
      encoding: 'utf8',
    });
    assert.equal(noHome.status, 0, `detect failed without HOME: ${noHome.stderr}`);
    const dataNoHome = JSON.parse(noHome.stdout);
    assert.deepEqual(dataNoHome.clients, []);
    assert.equal(dataNoHome.recommended_preset, 'generic');

    // 6. Control chars (ESC, BEL, BS, FF, quotes, backslash) in node --version emit valid JSON,
    //    and a stub docker binary receives ONLY read-only version checks with zero file writes
    const stubBin = path.join(sandbox, 'stub-bin');
    fs.mkdirSync(stubBin, { recursive: true });
    const dockerLog = path.join(sandbox, 'docker-calls.log');
    const stubNode = path.join(stubBin, 'node');
    const stubDocker = path.join(stubBin, 'docker');
    fs.writeFileSync(
      stubNode,
      '#!/bin/sh\nif [ "$1" = "--version" ]; then printf \'v24.0.0\\033\\007\\010\\014"\\\\ok\\n\'; exit 0; fi\nexit 0\n',
      { mode: 0o755 },
    );
    fs.writeFileSync(
      stubDocker,
      `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(dockerLog)}\nif [ "$1" = "version" ]; then echo "27.0.0"; exit 0; fi\nif [ "$1" = "compose" ]; then echo "2.29.0"; exit 0; fi\nexit 1\n`,
      { mode: 0o755 },
    );
    const fakeHomeClean = path.join(sandbox, 'home-stub');
    fs.mkdirSync(fakeHomeClean, { recursive: true });
    const withStubs = spawnSync('/bin/bash', [BOARD_BIN, 'detect', '--json'], {
      cwd: sandbox,
      env: {
        PATH: `${stubBin}:/usr/bin:/bin`,
        HOME: fakeHomeClean,
        BOARD_HOME: fakeBoardHome,
        BOARD_DOCKER: stubDocker,
        BOARD_DETECT_APPS_DIR: fakeApps,
      },
      encoding: 'utf8',
    });
    assert.equal(withStubs.status, 0, withStubs.stderr);
    const dataStub = JSON.parse(withStubs.stdout);
    assert.equal(dataStub.docker, true);
    assert.equal(dataStub.compose, true);
    assert.equal(dataStub.node24, true);
    assert.equal(dataStub.node_version, 'v24.0.0\x1b\x07\x08\x0c"\\ok');
    assert.equal(fs.existsSync(fakeBoardHome), false);
    assert.deepEqual(fs.readdirSync(fakeHomeClean), []);
    const calls = fs.readFileSync(dockerLog, 'utf8').trim().split('\n');
    assert.equal(calls.length, 2);
    assert.match(calls[0], /^version --format /);
    assert.match(calls[1], /^compose version --short$/);
  });

  test('bin/board detect recommends the running client, never the first installed one', (t) => {
    const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-detect-run-'));
    t.after(() => fs.rmSync(sandbox, { recursive: true, force: true }));
    const apps = path.join(sandbox, 'apps');
    fs.mkdirSync(path.join(apps, 'T3 Code.app'), { recursive: true });
    const home = (name, ...dirs) => {
      const dir = path.join(sandbox, name);
      for (const d of ['', ...dirs]) fs.mkdirSync(path.join(dir, d), { recursive: true });
      return dir;
    };
    const empty = home('empty');
    const two = home('two', '.claude', '.codex');
    const one = home('one', '.cursor');
    const none = path.join(sandbox, 'no-apps');
    const detect = (HOME, BOARD_DETECT_APPS_DIR, extra = {}, args = ['--json']) => {
      const r = spawnSync('/bin/bash', [BOARD_BIN, 'detect', ...args], {
        cwd: sandbox,
        env: { PATH: '/usr/bin:/bin', HOME, BOARD_DETECT_APPS_DIR, BOARD_DOCKER: 'nonexistent-docker-binary', ...extra },
        encoding: 'utf8',
      });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    };
    const preset = (...args) => JSON.parse(detect(...args)).recommended_preset;

    // T3 Code is a host for other clients. Finding only its app says nothing about which one is running.
    assert.deepEqual(JSON.parse(detect(empty, apps)).clients, ['t3']);
    assert.equal(preset(empty, apps), 'generic');
    assert.match(detect(empty, apps, {}, []), /recommended preset: generic .*AGENT_INSTALL\.md/);
    // Each client's own shell marker names it, installed or not.
    for (const [env, expected] of [
      [{ CLAUDECODE: '1' }, 'claude-code'],
      [{ CODEX_THREAD_ID: 'example-thread' }, 'codex'],
      [{ GEMINI_CLI: '1' }, 'gemini-cli'],
      [{ CURSOR_AGENT: '1' }, 'cursor'],
    ]) {
      assert.equal(preset(empty, apps, env), expected);
      assert.equal(preset(two, apps, env), expected);
    }
    // Several installed clients and no marker: the guide decides.
    assert.equal(preset(two, none), 'generic');
    // Nested clients inherit each other's markers, so two markers prove nothing.
    assert.equal(preset(two, apps, { CLAUDECODE: '1', CODEX_THREAD_ID: 'example-thread' }), 'generic');
    assert.equal(preset(one, none, { CLAUDECODE: '1', GEMINI_CLI: '1' }), 'generic');
    // One installed client keeps the previous recommendation.
    assert.equal(preset(one, none), 'cursor');
    // Settings and credentials are not markers, and their values are never printed.
    const out = detect(empty, apps, {
      CLAUDECODE: '0', CODEX_HOME: '/example', T3CODE_THREAD_ID: 'private-value',
      ANTHROPIC_API_KEY: 'private-value', GEMINI_API_KEY: 'private-value',
    });
    assert.equal(JSON.parse(out).recommended_preset, 'generic');
    assert.doesNotMatch(out, /private-value|\/example/);
    assert.doesNotMatch(detect(empty, apps, { CODEX_THREAD_ID: 'private-value' }), /private-value/);
    assert.deepEqual(fs.readdirSync(empty), []);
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

    // --preset codex with uppercase .TOML --hook-config uses TOML consistently in both CLI and install.js
    const upperTomlCfg = path.join(work, 'CONFIG.TOML');
    fs.writeFileSync(upperTomlCfg, 'model = "demo"\n', 'utf8');
    const hookUpperToml = await runCliCapture([
      'agent', 'add', 'upper-toml-bot', '--preset', 'codex', '--entry', path.join(work, 'UP.md'),
      '--with-hook', '--hook-config', upperTomlCfg,
    ], env);
    assert.equal(hookUpperToml.code, 0, hookUpperToml.error?.message || hookUpperToml.stdout);
    assert.match(fs.readFileSync(upperTomlCfg, 'utf8'), /^notify = \[/m);
    assert.equal((await runCliCapture(['agent', 'remove', 'upper-toml-bot'], env)).code, 0);
    assert.equal(fs.readFileSync(upperTomlCfg, 'utf8'), 'model = "demo"\n');

    // Shared AGENTS.md created by t3 + joined by codex leaves ZERO empty file in BOTH removal orders
    const sharedEntry = path.join(work, 'AGENTS.md');
    assert.equal(fs.existsSync(sharedEntry), false);
    // Order 1: creator (t3-first) removed first, second agent (codex-second) removed second
    assert.equal((await runCliCapture(['agent', 'add', 't3-first', '--preset', 't3'], env)).code, 0);
    assert.equal((await runCliCapture(['agent', 'add', 'codex-second', '--preset', 'codex'], env)).code, 0);
    assert.equal(fs.existsSync(sharedEntry), true);
    assert.equal((await runCliCapture(['agent', 'remove', 't3-first'], env)).code, 0);
    assert.equal(fs.existsSync(sharedEntry), true);
    assert.equal((await runCliCapture(['agent', 'remove', 'codex-second'], env)).code, 0);
    assert.equal(fs.existsSync(sharedEntry), false, 'removing creator first then second agent must delete empty shared AGENTS.md');

    // Order 2: second agent removed first, creator removed second
    assert.equal((await runCliCapture(['agent', 'add', 't3-alpha', '--preset', 't3'], env)).code, 0);
    assert.equal((await runCliCapture(['agent', 'add', 'codex-beta', '--preset', 'codex'], env)).code, 0);
    assert.equal((await runCliCapture(['agent', 'remove', 'codex-beta'], env)).code, 0);
    assert.equal(fs.existsSync(sharedEntry), true);
    assert.equal((await runCliCapture(['agent', 'remove', 't3-alpha'], env)).code, 0);
    assert.equal(fs.existsSync(sharedEntry), false, 'removing second agent first then creator must delete empty shared AGENTS.md');

    // Symlink --entry is refused before writing
    const realTarget = path.join(work, 'real-target.md');
    const symEntry = path.join(work, 'sym-entry.md');
    fs.writeFileSync(realTarget, '# keep\n', 'utf8');
    fs.symlinkSync(realTarget, symEntry);
    const symRes = await runCliCapture(['agent', 'add', 'sym-bot', '--preset', 'generic', '--entry', symEntry], env);
    assert.equal(symRes.code, 1);
    assert.equal(fs.readFileSync(realTarget, 'utf8'), '# keep\n');
    await runCliCapture(['agent', 'remove', 'sym-bot'], env);
  });

  test('SKILL.md, README.md, AGENT_INSTALL.md, and docs/channels.md stay ASCII, never pipe curl|sh, and document honest driver coverage', () => {
    const docs = ['SKILL.md', 'README.md', 'AGENT_INSTALL.md', 'SECURITY.md', path.join('docs', 'channels.md')];
    for (const rel of docs) {
      const full = path.join(ROOT, rel);
      assert.equal(fs.existsSync(full), true, `${rel} must exist`);
      const text = fs.readFileSync(full, 'utf8');
      const cjkText = rel === 'README.md'
        ? text.replace(/<a href="\.\/README\.zh-CN\.md">\u7b80\u4f53\u4e2d\u6587<\/a>/, '')
        : text;
      assert.equal(/[\u3400-\u9fff]/.test(cjkText), false, `${rel} must not contain CJK`);
      assert.equal(/(?:curl|wget)[^\n|]*\|\s*(?:ba)?sh\b/i.test(text), false, `${rel} must never pipe download into shell`);
      assert.equal(/workboard/i.test(text), false, `${rel} must use OpenBoard naming instead of workboard`);
    }
    const skill = fs.readFileSync(path.join(ROOT, 'SKILL.md'), 'utf8');
    assert.match(skill, /name:\s*openboard-setup/);
    assert.match(skill, /OpenBoard/);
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

for (const file of ['AGENT_INSTALL.md', 'SKILL.md']) {
  const guide = fs.readFileSync(path.join(ROOT, file), 'utf8');
  test(file + ' scopes the write check to allowed projects and actions', () => {
    assert.match(guide, /whoami[\s\S]*write_card[\s\S]*read_card[\s\S]*skip/i);
    assert.match(guide, /leave --as/);
  });
  test(file + ' explains how to use a long id', () => {
    assert.match(guide, /41-48.*--label.*40/);
    assert.match(guide, /owner.*admin.*system.*agents.*board/);
  });
}
