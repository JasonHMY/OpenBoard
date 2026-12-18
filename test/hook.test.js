import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { describe, test } from 'node:test';
import { startBoard } from './helpers.js';
import { main as cli } from '../src/cli.js';
import {
  applyHookConfigPlan,
  beginEntry,
  hookScriptPath,
  hooksDir,
  installHookFile,
  newManifest,
  planHookConfigEntry,
  planHookFile,
  undoEntry,
  undoManifest,
} from '../src/install.js';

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

function assertSingleReminder(res, label) {
  assert.equal(res.status, 0, `${label}: exit 0`);
  assert.equal(res.stderr, '', `${label}: empty stderr`);
  const lines = res.stdout.trim().split('\n').filter(Boolean);
  assert.equal(lines.length, 1, `${label}: exactly 1 line`);
  assert.match(lines[0], /^\[openboard\] /, `${label}: must start with [openboard] reminder`);
}

describe('Batch 4C: Universal reminder hook & reversible --with-hook manifest entries', () => {
  test('supports Claude Code, Codex (stdin & argv), T3 Code, and OpenBot payloads and ignores unrelated events', () => {
    // 1. Claude Code substantive Stop message -> 1 reminder line
    assertSingleReminder(runHook(JSON.stringify({
      hook_event_name: 'Stop',
      stop_hook_active: false,
      last_assistant_message: 'Finished refactoring the authentication middleware and verified all tests.',
    })), 'claude-stop');

    // 2. Claude Code stop_hook_active: true & unrelated PreToolUse event -> silent exit 0
    for (const ignored of [
      { hook_event_name: 'Stop', stop_hook_active: true, last_assistant_message: 'Long message.' },
      { hook_event_name: 'PreToolUse', last_assistant_message: 'About to call tool.' },
      { type: 'tool-call', 'last-assistant-message': 'Running shell command.' },
      { type: 'agent-turn-complete', 'turn-type': 'subagent', 'last-assistant-message': 'Internal helper turn.' },
      { event: 'heartbeat', text: 'Still alive ping.' },
      { event: 'tool_call', body: 'Reading file.' },
    ]) {
      const r = runHook(JSON.stringify(ignored));
      assert.equal(r.status, 0);
      assert.equal(r.stdout, '', `unrelated event must stay silent: ${JSON.stringify(ignored)}`);
    }

    // 3. Codex stdin and argv[2] payload
    assertSingleReminder(runHook(JSON.stringify({
      type: 'agent-turn-complete',
      'turn-type': 'user',
      'last-assistant-message': 'Implemented the database migration and added regression tests.',
    })), 'codex-stdin');

    assertSingleReminder(runHook('', {
      argv: [JSON.stringify({
        type: 'agent-turn-complete',
        'last-assistant-message': 'Completed build and uploaded artifacts.',
      })],
    }), 'codex-argv');

    // 4. T3 Code & OpenBot generic event/text/body payloads
    assertSingleReminder(runHook(JSON.stringify({
      event: 'turn_end',
      thread_id: 'th-1',
      text: 'Shipped Batch 4C tests.',
    })), 't3-turn-end');

    assertSingleReminder(runHook(JSON.stringify({
      event: 'reply',
      bot_id: 'bot-1',
      body: 'Updated weekly review summary.',
    })), 'openbot-reply');
  });

  test('filters short acks and fails open with exit 0 on malformed JSON, >64 KiB stdin, and hanging stdin timeout', async () => {
    const shortAcks = ['ok', 'OK!', 'done.', 'thanks', 'Got it', 'LGTM', '\u6536\u5230', '\u597d\u7684', '   ', ''];
    for (const msg of shortAcks) {
      const r = runHook(JSON.stringify({ event: 'turn_end', text: msg }));
      assert.equal(r.status, 0, `short ack ${JSON.stringify(msg)} must exit 0`);
      assert.equal(r.stdout, '', `short ack ${JSON.stringify(msg)} must stay silent`);
    }

    const badJson = runHook('{not valid json');
    assert.equal(badJson.status, 0);
    assert.equal(badJson.stdout, '');
    assert.equal(badJson.stderr, '');

    const huge = runHook(JSON.stringify({ event: 'turn_end', text: 'x'.repeat(80 * 1024) }));
    assert.equal(huge.status, 0);
    assert.equal(huge.stdout, '');
    assert.equal(huge.stderr, '');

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

  test('P1-3 & P2-1: JSON --with-hook preserves >53-bit integers/decimals losslessly, rejects duplicate keys, and enforces strict hook_file path/symlink checks', async (t) => {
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

    const env = {
      ...process.env,
      HOME: work,
      BOARD_ROOT: ROOT,
      BOARD_HOME: home,
      BOARD_URL: board.base,
      BOARD_ADMIN_KEY: board.adminKey,
    };

    // P1-3: Duplicate JSON keys AND raw-JSON non-object hooks (`{"hooks": 1.00}`) MUST be refused without modifying file!
    for (const [tag, badRaw] of [
      ['dup', '{"a": 1, "a": 2}\n'],
      ['raw-hooks', '{"hooks": 1.00}\n'],
      ['raw-stop', '{"hooks": {"Stop": 1.00}}\n'],
    ]) {
      const badFile = path.join(work, `${tag}.json`);
      fs.writeFileSync(badFile, badRaw);
      const id = `hook-${tag}`;
      const badRes = await runCliCapture([
        'agent', 'add', id, '--kind', 'claude-code', '--with-hook', '--hook-config', badFile,
      ], env);
      assert.notEqual(badRes.code, 0, `${tag} must be refused`);
      assert.equal(fs.readFileSync(badFile, 'utf8'), badRaw, `${tag} file must stay untouched`);
      assert.equal((await runCliCapture(['agent', 'remove', id], env)).code, 0);
    }

    // P1-3: Unrelated >53-bit integer (9007199254740993) and exact decimal (1.00) MUST survive both install AND undo verbatim!
    const settingsFile = path.join(work, 'settings.json');
    const otherHook = { hooks: [{ type: 'command', command: '/usr/local/bin/my-other-hook' }] };
    const initialRaw = `{
  "theme": "dark",
  "account_id": 9007199254740993,
  "ratio": 1.00,
  "hooks": {
    "Stop": [
      ${JSON.stringify(otherHook)}
    ]
  }
}
`;
    fs.writeFileSync(settingsFile, initialRaw);

    const addRes = await runCliCapture([
      'agent', 'add', 'hook-json', '--kind', 'claude-code', '--with-hook', '--hook-config', settingsFile,
    ], env);
    assert.equal(addRes.code, 0, addRes.error?.message || addRes.stdout);
    const afterAddRaw = fs.readFileSync(settingsFile, 'utf8');
    assert.equal(afterAddRaw.includes('9007199254740993'), true, 'big integer must survive install verbatim');
    assert.equal(afterAddRaw.includes('1.00'), true, 'decimal literal must survive install verbatim');
    assert.equal(fs.existsSync(hookScriptPath(home, 'hook-json')), true);

    const afterAdd = JSON.parse(afterAddRaw);
    assert.equal(afterAdd.theme, 'dark');
    assert.equal(afterAdd.hooks.Stop.length, 2);
    assert.deepEqual(afterAdd.hooks.Stop[0], otherHook);
    assert.equal(afterAdd.hooks.Stop[1].wb_hook_id, 'wb-hook:hook-json');

    // User modifies installed hook entry -> remove without --force refuses
    const editedRaw = afterAddRaw.replace('--agent hook-json', '--agent hook-json --custom');
    fs.writeFileSync(settingsFile, editedRaw);
    const remBlocked = await runCliCapture(['agent', 'remove', 'hook-json'], env);
    assert.notEqual(remBlocked.code, 0);
    assert.equal(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).hooks.Stop.length, 2);

    // Restore original entry and remove cleanly -> 9007199254740993 & 1.00 STILL verbatim, otherHook intact, 0 residue!
    fs.writeFileSync(settingsFile, afterAddRaw);
    const remOk = await runCliCapture(['agent', 'remove', 'hook-json'], env);
    assert.equal(remOk.code, 0, remOk.error?.message || remOk.stdout);
    const afterRemRaw = fs.readFileSync(settingsFile, 'utf8');
    assert.equal(afterRemRaw.includes('9007199254740993'), true, 'big integer must survive undo verbatim');
    assert.equal(afterRemRaw.includes('1.00'), true, 'decimal literal must survive undo verbatim');
    assert.deepEqual(JSON.parse(afterRemRaw).hooks.Stop, [otherHook]);
    assert.equal(fs.existsSync(hookScriptPath(home, 'hook-json')), false);

    // P2-1: undoEntry rejects non-canonical ".." path AND rejects symlinked hooks dir!
    const targetScript = hookScriptPath(home, 'hook-json');
    fs.mkdirSync(hooksDir(home), { recursive: true, mode: 0o700 });
    fs.writeFileSync(targetScript, 'precious', { mode: 0o700 });
    const dotdotPath = `${hooksDir(home)}/../hooks/wb-hook.hook-json.mjs`;
    assert.equal(undoEntry(home, { type: 'hook_file', path: dotdotPath }, 'hook-json', { force: true }).ok, false);
    assert.equal(fs.existsSync(targetScript), true);

    // Symlinked hooks dir refused
    fs.rmSync(hooksDir(home), { recursive: true, force: true });
    const decoyDir = path.join(work, 'decoy-hooks');
    fs.mkdirSync(decoyDir, { recursive: true });
    fs.writeFileSync(path.join(decoyDir, 'wb-hook.hook-json.mjs'), 'keep');
    fs.symlinkSync(decoyDir, hooksDir(home));
    assert.equal(undoEntry(home, { type: 'hook_file', path: targetScript }, 'hook-json', { force: true }).ok, false);
    assert.equal(fs.existsSync(path.join(decoyDir, 'wb-hook.hook-json.mjs')), true);
  });

  test('P1-1: TOML scanner rejects quoted notify keys & invalid syntax, handles nested arrays & multiline strings, and produces tomllib-valid TOML', async (t) => {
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

    // Reject bare notify, quoted notify, unicode-escaped notify, [notify] / [notify.delivery] / [["notify"]] tables, and broken TOML!
    const badConfigs = [
      ['bare', 'notify = ["/usr/bin/true"]\n'],
      ['dquote', '"notify" = ["custom"]\n'],
      ['squote', "'notify' = ['custom']\n"],
      ['uesc', '"\\u006eotify" = ["custom"]\n'],
      ['tbl', 'model = "x"\n\n[notify]\nenabled = true\n'],
      ['subtbl', 'model = "x"\n\n[other]\na = 1\n\n[notify.delivery]\nmode = "push"\n'],
      ['arrtbl', 'model = "x"\n\n[["notify"]]\nname = "a"\n'],
      ['broken', 'banner = """unterminated\n'],
    ];
    for (const [tag, content] of badConfigs) {
      const f = path.join(work, `${tag}.toml`);
      fs.writeFileSync(f, content);
      const id = `hook-bad-${tag}`;
      const r = await runCliCapture(['agent', 'add', id, '--kind', 'codex', '--with-hook', '--hook-config', f], env);
      assert.notEqual(r.code, 0, `${tag} must be refused`);
      assert.equal(fs.readFileSync(f, 'utf8'), content, `${tag} file must remain untouched`);
      assert.equal((await runCliCapture(['agent', 'remove', id], env)).code, 0);
    }

    // Complex valid TOML with nested multi-line array starting with "[", multiline string containing "[fake]" & notify=, and real [table]!
    const tomlFile = path.join(work, 'complex.toml');
    const originalToml = [
      'model = "gpt-example"',
      'matrix = [',
      '  [1, 2],',
      '  [3, 4],',
      ']',
      'banner = """',
      '[not_a_table]',
      'notify = ["inside_string"]',
      '"""',
      '',
      '[mcp_servers.demo]',
      'command = "echo"',
      '',
    ].join('\n');
    fs.writeFileSync(tomlFile, originalToml);

    const addOk = await runCliCapture([
      'agent', 'add', 'hook-toml', '--kind', 'codex', '--with-hook', '--hook-config', tomlFile,
    ], env);
    assert.equal(addOk.code, 0, addOk.error?.message || addOk.stdout);
    const installedToml = fs.readFileSync(tomlFile, 'utf8');

    // Verify with real Python tomllib parser that the modified TOML is 100% valid with top-level notify!
    const parsed = spawnSync(
      'python3',
      ['-c', 'import json, sys, tomllib; d = tomllib.loads(sys.stdin.read()); print(json.dumps({"notify": d.get("notify"), "matrix": d.get("matrix"), "cmd": d["mcp_servers"]["demo"]["command"]}))'],
      { input: installedToml, encoding: 'utf8' },
    );
    assert.equal(parsed.status, 0, `tomllib parse failed: ${parsed.stderr}`);
    const tomlObj = JSON.parse(parsed.stdout);
    assert.ok(Array.isArray(tomlObj.notify) && tomlObj.notify.includes('hook-toml'));
    assert.deepEqual(tomlObj.matrix, [[1, 2], [3, 4]]);
    assert.equal(tomlObj.cmd, 'echo');

    // Remove cleanly -> restores exact original byte-for-byte!
    const remOk = await runCliCapture(['agent', 'remove', 'hook-toml'], env);
    assert.equal(remOk.code, 0, remOk.error?.message || remOk.stdout);
    assert.equal(fs.readFileSync(tomlFile, 'utf8'), originalToml);
    assert.equal(fs.existsSync(hookScriptPath(home, 'hook-toml')), false);
  });

  test('P1-2: interrupted install (pending WAL entry before or after disk write) preserves format/digest protection and recovers cleanly', (t) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-hook-wal-home-'));
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-hook-wal-work-'));
    fs.chmodSync(home, 0o700);
    t.after(() => {
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(work, { recursive: true, force: true });
    });

    const id = 'wal-bot';
    const settingsFile = path.join(work, 'settings.json');
    const initialJson = '{"theme": "dark"}\n';
    fs.writeFileSync(settingsFile, initialJson);

    // Simulate WAL write-ahead plan persisted BEFORE writing disk
    const filePlan = planHookFile(home, id, HOOK_SCRIPT);
    const cfgPlan = planHookConfigEntry({ configPath: settingsFile, format: 'json', id, scriptPath: filePlan.path });

    // Case A: crash BEFORE disk write -> pending WAL entries undo cleanly leaving original file intact
    const mBefore = newManifest(id);
    beginEntry(home, mBefore, { type: 'hook_file', path: filePlan.path, sha256: filePlan.sha256 });
    beginEntry(home, mBefore, { type: 'hook_config_entry', path: cfgPlan.path, ...cfgPlan.meta });
    const undoBefore = undoManifest(home, mBefore);
    assert.equal(undoBefore.ok, true);
    assert.equal(fs.readFileSync(settingsFile, 'utf8'), initialJson);

    // Case B: crash AFTER writing both hook_file AND settings.json, BEFORE finishEntry (both still 'pending'!)
    const mAfter = newManifest(id);
    beginEntry(home, mAfter, { type: 'hook_file', path: filePlan.path, sha256: filePlan.sha256 });
    installHookFile(home, id, filePlan);
    beginEntry(home, mAfter, { type: 'hook_config_entry', path: cfgPlan.path, ...cfgPlan.meta });
    applyHookConfigPlan(cfgPlan);

    // Subcase B1: user edits the JSON hook entry after the crash -> undo without --force MUST refuse (not treat as TOML or drop script!)
    const writtenJson = fs.readFileSync(settingsFile, 'utf8');
    fs.writeFileSync(settingsFile, writtenJson.replace('--agent wal-bot', '--agent wal-bot --user-edit'));
    const undoTampered = undoManifest(home, mAfter, { force: false });
    assert.equal(undoTampered.ok, false);
    assert.equal(fs.existsSync(filePlan.path), true, 'hook script must NOT be deleted when config undo refuses');

    // Subcase B2: restore untouched JSON and re-run undoManifest -> removes JSON entry AND hook script cleanly!
    fs.writeFileSync(settingsFile, writtenJson);
    const undoClean = undoManifest(home, mAfter, { force: false });
    assert.equal(undoClean.ok, true);
    assert.equal(fs.existsSync(filePlan.path), false);
    assert.equal(JSON.parse(fs.readFileSync(settingsFile, 'utf8')).hooks, undefined);

    // Case C: entry missing format or sha256 fails closed without --force
    assert.equal(undoEntry(home, { type: 'hook_config_entry', path: settingsFile, wb_hook_id: 'wb-hook:wal-bot' }, id, { force: false }).ok, false);
    fs.mkdirSync(hooksDir(home), { recursive: true, mode: 0o700 });
    fs.writeFileSync(filePlan.path, 'edited', { mode: 0o700 });
    assert.equal(undoEntry(home, { type: 'hook_file', path: filePlan.path }, id, { force: false }).ok, false);

    // Case D: TOML 8-hex \UXXXXXXXX escape works in normal values and catches escaped "notify" keys
    const tomlOk = path.join(work, 'unicode-ok.toml');
    const tomlOkText = 'model = "demo"\n\n[ui]\nlabel = "\\U0001F600"\n';
    fs.writeFileSync(tomlOk, tomlOkText);
    const pOk = planHookConfigEntry({ configPath: tomlOk, format: 'toml', id: 'u8-bot', scriptPath: '/tmp/wb-hook.u8-bot.mjs' });
    applyHookConfigPlan(pOk);
    const afterOk = fs.readFileSync(tomlOk, 'utf8');
    const pyCheck = spawnSync('python3', ['-c', 'import sys, tomllib; d = tomllib.loads(sys.stdin.read()); assert d["ui"]["label"] == "\\U0001F600"; assert "notify" in d'], {
      input: afterOk, encoding: 'utf8',
    });
    assert.equal(pyCheck.status, 0, pyCheck.stderr);
    const undoOk = undoEntry(home, { type: 'hook_config_entry', path: pOk.path, ...pOk.meta }, 'u8-bot');
    assert.equal(undoOk.ok, true);
    assert.equal(fs.readFileSync(tomlOk, 'utf8'), tomlOkText);

    const tomlEscNotify = path.join(work, 'unicode-notify.toml');
    fs.writeFileSync(tomlEscNotify, '"\\U0000006Eotify" = ["custom"]\n');
    assert.throws(
      () => planHookConfigEntry({ configPath: tomlEscNotify, format: 'toml', id: 'u8-bot', scriptPath: '/tmp/wb-hook.u8-bot.mjs' }),
      /already defines a top-level notify/i,
    );
  });
});
