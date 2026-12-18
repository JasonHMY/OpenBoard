import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { describe, test } from 'node:test';
import { startBoard } from './helpers.js';
import { main as cli } from '../src/cli.js';
import { hookScriptPath, undoEntry } from '../src/install.js';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const HOOK_SCRIPT = path.join(ROOT, 'hooks', 'board-reminder-hook.mjs');

function runHook(input, { argv = [], env = {} } = {}) {
  return spawnSync(process.execPath, [HOOK_SCRIPT, ...argv], {
    input,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    timeout: 5000,
  });
}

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

describe('Batch 4C: Universal reminder hook & reversible --with-hook manifest entries', () => {
  test('supports Claude Code, Codex (stdin & argv), T3 Code, and OpenBot payloads and respects stop_hook_active', () => {
    // 1. Claude Code substantive message -> 1 reminder line
    const cc = runHook(JSON.stringify({
      hook_event_name: 'Stop',
      stop_hook_active: false,
      last_assistant_message: 'Finished refactoring the authentication middleware and verified all tests.',
    }));
    assert.equal(cc.status, 0);
    assert.equal(cc.stderr, '');
    const ccLines = cc.stdout.trim().split('\n').filter(Boolean);
    assert.equal(ccLines.length, 1);
    assert.match(ccLines[0], /workboard/i);

    // 2. Claude Code stop_hook_active: true -> silent exit 0 (anti-loop)
    const ccLoop = runHook(JSON.stringify({
      hook_event_name: 'Stop',
      stop_hook_active: true,
      last_assistant_message: 'Long substantive message that should not re-trigger.',
    }));
    assert.equal(ccLoop.status, 0);
    assert.equal(ccLoop.stdout, '');

    // 3. Codex stdin and argv[2] payload
    const codexStdin = runHook(JSON.stringify({
      type: 'agent-turn-complete',
      'turn-type': 'user',
      'last-assistant-message': 'Implemented the database migration and added regression tests.',
    }));
    assert.equal(codexStdin.status, 0);
    assert.equal(codexStdin.stdout.trim().split('\n').length, 1);

    const codexArgv = runHook('', {
      argv: [JSON.stringify({
        type: 'agent-turn-complete',
        'last-assistant-message': 'Completed build and uploaded artifacts.',
      })],
    });
    assert.equal(codexArgv.status, 0);
    assert.equal(codexArgv.stdout.trim().split('\n').length, 1);

    // 4. T3 Code & OpenBot generic event/text/body payloads
    const t3 = runHook(JSON.stringify({ event: 'turn_end', thread_id: 'th-1', text: 'Shipped Batch 4C tests.' }));
    assert.equal(t3.status, 0);
    assert.equal(t3.stdout.trim().split('\n').length, 1);

    const ob = runHook(JSON.stringify({ event: 'reply', bot_id: 'bot-1', body: 'Updated weekly review summary.' }));
    assert.equal(ob.status, 0);
    assert.equal(ob.stdout.trim().split('\n').length, 1);
  });

  test('filters short acks and fails open with exit 0 on malformed JSON, >64 KiB stdin, and hanging stdin timeout', async () => {
    const shortAcks = ['ok', 'OK!', 'done.', 'thanks', 'Got it', 'LGTM', '\u6536\u5230', '\u597d\u7684', '   ', ''];
    for (const msg of shortAcks) {
      const r = runHook(JSON.stringify({ event: 'turn_end', text: msg }));
      assert.equal(r.status, 0, `short ack ${JSON.stringify(msg)} must exit 0`);
      assert.equal(r.stdout, '', `short ack ${JSON.stringify(msg)} must stay silent`);
    }

    // Malformed JSON -> fail open exit 0
    const badJson = runHook('{not valid json');
    assert.equal(badJson.status, 0);
    assert.equal(badJson.stdout, '');
    assert.equal(badJson.stderr, '');

    // Oversized >64 KiB payload -> fail open exit 0
    const huge = runHook(JSON.stringify({ event: 'turn_end', text: 'x'.repeat(80 * 1024) }));
    assert.equal(huge.status, 0);
    assert.equal(huge.stdout, '');
    assert.equal(huge.stderr, '');

    // Hanging stdin (never closed) -> exits 0 cleanly within timeout (~150ms configured)
    const started = Date.now();
    const child = spawn(process.execPath, [HOOK_SCRIPT], {
      env: { ...process.env, WB_HOOK_TIMEOUT_MS: '150' },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    const exitCode = await new Promise((resolve) => child.once('exit', resolve));
    const elapsed = Date.now() - started;
    assert.equal(exitCode, 0);
    assert.equal(out, '');
    assert.equal(err, '');
    assert.ok(elapsed < 2000, `expected quick fail-open timeout, took ${elapsed}ms`);
  });

  test('--with-hook JSON config preserves other hooks, protects user edits without --force, and removes with 0 residue', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-hook-json-home-'));
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-hook-json-work-'));
    fs.chmodSync(home, 0o700);
    t.after(() => {
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(work, { recursive: true, force: true });
    });

    const settingsFile = path.join(work, 'settings.json');
    const otherHook = { hooks: [{ type: 'command', command: '/usr/local/bin/my-other-hook' }] };
    fs.writeFileSync(settingsFile, `${JSON.stringify({ theme: 'dark', hooks: { Stop: [otherHook] } }, null, 2)}\n`);

    const env = {
      ...process.env,
      HOME: work,
      BOARD_ROOT: ROOT,
      BOARD_HOME: home,
      BOARD_URL: board.base,
      BOARD_ADMIN_KEY: board.adminKey,
    };

    const addRes = await runCliCapture([
      'agent', 'add', 'hook-json', '--kind', 'claude-code', '--with-hook', '--hook-config', settingsFile,
    ], env);
    assert.equal(addRes.code, 0, addRes.error?.message || addRes.stdout);
    assert.equal(fs.existsSync(hookScriptPath(home, 'hook-json')), true);

    const afterAdd = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    assert.equal(afterAdd.theme, 'dark');
    assert.equal(afterAdd.hooks.Stop.length, 2);
    assert.deepEqual(afterAdd.hooks.Stop[0], otherHook);
    assert.equal(afterAdd.hooks.Stop[1].wb_hook_id, 'wb-hook:hook-json');

    // User modifies the installed hook entry -> remove without --force MUST refuse and keep the entry!
    const savedBeforeEdit = fs.readFileSync(settingsFile, 'utf8');
    afterAdd.hooks.Stop[1].hooks[0].command += ' --custom-flag';
    fs.writeFileSync(settingsFile, `${JSON.stringify(afterAdd, null, 2)}\n`);
    const remBlocked = await runCliCapture(['agent', 'remove', 'hook-json'], env);
    assert.notEqual(remBlocked.code, 0);
    assert.equal(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).hooks.Stop.length, 2);

    // Restore original entry and remove cleanly -> preserves otherHook & theme, removes hook file, doctor 0 hits!
    fs.writeFileSync(settingsFile, savedBeforeEdit);
    const remOk = await runCliCapture(['agent', 'remove', 'hook-json'], env);
    assert.equal(remOk.code, 0, remOk.error?.message || remOk.stdout);
    const afterRemove = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
    assert.equal(afterRemove.theme, 'dark');
    assert.deepEqual(afterRemove.hooks.Stop, [otherHook]);
    assert.equal(fs.existsSync(hookScriptPath(home, 'hook-json')), false);

    // Tampered hook_file path outside BOARD_HOME/hooks/wb-hook.<id>.mjs MUST be refused by undoEntry!
    const outside = path.join(work, 'keep-me.txt');
    fs.writeFileSync(outside, 'precious');
    const badUndo = undoEntry(home, { type: 'hook_file', path: outside }, 'hook-json', { force: true });
    assert.equal(badUndo.ok, false);
    assert.equal(fs.existsSync(outside), true);
  });

  test('--with-hook TOML config rejects existing notify key, protects user edits, and restores byte-for-byte on remove', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-hook-toml-home-'));
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-hook-toml-work-'));
    fs.chmodSync(home, 0o700);
    t.after(() => {
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(work, { recursive: true, force: true });
    });

    const env = {
      ...process.env,
      HOME: work,
      BOARD_ROOT: ROOT,
      BOARD_HOME: home,
      BOARD_URL: board.base,
      BOARD_ADMIN_KEY: board.adminKey,
    };

    // Refuse clobbering an existing user `notify = ...` key in TOML!
    const conflictToml = path.join(work, 'conflict.toml');
    const conflictOriginal = 'notify = ["/usr/bin/true"]\n';
    fs.writeFileSync(conflictToml, conflictOriginal);
    const conflictRes = await runCliCapture([
      'agent', 'add', 'hook-conflict', '--kind', 'codex', '--with-hook', '--hook-config', conflictToml,
    ], env);
    assert.notEqual(conflictRes.code, 0);
    assert.equal(fs.readFileSync(conflictToml, 'utf8'), conflictOriginal);
    assert.equal((await runCliCapture(['agent', 'remove', 'hook-conflict'], env)).code, 0);

    // Clean TOML install with an existing [table] section -> notify MUST be placed ABOVE [table] (top-level!),
    // edit blocked without --force, and clean remove restores exact original byte-for-byte!
    const tomlFile = path.join(work, 'config.toml');
    const originalToml = 'model = "gpt-example"\n\n[mcp_servers.demo]\ncommand = "echo"\n';
    fs.writeFileSync(tomlFile, originalToml);
    const addOk = await runCliCapture([
      'agent', 'add', 'hook-toml', '--kind', 'codex', '--with-hook', '--hook-config', tomlFile,
    ], env);
    assert.equal(addOk.code, 0, addOk.error?.message || addOk.stdout);
    const installedToml = fs.readFileSync(tomlFile, 'utf8');
    assert.match(installedToml, /# wb-hook:hook-toml begin/);
    assert.match(installedToml, /notify = \[/);
    assert.ok(installedToml.indexOf('notify = [') < installedToml.indexOf('[mcp_servers.demo]'), 'notify must stay top-level above [table]');

    // User edits block -> remove without --force refuses
    fs.writeFileSync(tomlFile, installedToml.replace('# wb_hook_id', '# edited_hook_id'));
    assert.notEqual((await runCliCapture(['agent', 'remove', 'hook-toml'], env)).code, 0);

    // Restore block and remove cleanly -> restores exact original byte-for-byte and leaves 0 residue!
    fs.writeFileSync(tomlFile, installedToml);
    const remOk = await runCliCapture(['agent', 'remove', 'hook-toml'], env);
    assert.equal(remOk.code, 0, remOk.error?.message || remOk.stdout);
    assert.equal(fs.readFileSync(tomlFile, 'utf8'), originalToml);
    assert.equal(fs.existsSync(hookScriptPath(home, 'hook-toml')), false);
  });
});
