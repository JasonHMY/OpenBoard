import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { main as cliMain } from '../src/cli.js';
import { moveDbToTrash } from '../src/local-server.js';
import { freePort, startBoard, tempDir } from './helpers.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const BOARD_BIN = path.join(ROOT, 'bin', 'board');
const HOOK_SCRIPT = path.join(ROOT, 'hooks', 'board-reminder-hook.mjs');

async function runCli(argv, env) {
  const out = [];
  const origOut = process.stdout.write.bind(process.stdout);
  process.stdout.write = (chunk) => { out.push(String(chunk)); return true; };
  try {
    const code = await cliMain(argv, env);
    return { code, stdout: out.join(''), error: null };
  } catch (error) {
    return { code: error?.exitCode ?? error?.code ?? 1, stdout: out.join(''), error };
  } finally {
    process.stdout.write = origOut;
  }
}

describe('Wave 1 Batch 1C: Quick Start guard, targeted uninstall + Linux XDG Trash, hook --cli, and stdio MCP bridge', () => {
  test('both quick starts have runnable clone commands, an entry path and stdio MCP', () => {
    for (const file of ['README.md', 'README.zh-CN.md']) {
      const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
      const clones = text.match(/^git clone .+$/gm);
      assert.equal(clones.length, 2);
      const cwd = tempDir('clone');
      fs.mkdirSync(path.join(cwd, 'OpenBoard'));
      for (const line of clones) {
        assert.match(line, /^git clone https:\/\/github\.com\/[\w-]+\/OpenBoard\.git && cd OpenBoard$/);
        for (const shell of ['bash', 'zsh']) {
          const result = spawnSync(shell, ['-c', `git() { printf '%s\\n' "$@"; }\n${line}`], { cwd, encoding: 'utf8' });
          if (shell === 'zsh' && result.error?.code === 'ENOENT') continue;
          assert.equal(result.status, 0, result.stderr);
          assert.match(result.stdout, /^clone\nhttps:\/\/github\.com\/[\w-]+\/OpenBoard\.git\n$/);
        }
      }
      assert.match(text, /--entry \/path\/to\/your-project\/CLAUDE\.md/);
      assert.match(text, /\.\/bin\/board --as my-agent mcp/);
    }
  });

  test('generated commands quote the executable and keep arguments separate', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    const root = path.join(tempDir('commands'), "owner's copy");
    const bin = path.join(root, 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(path.join(bin, 'board'), '#!/bin/sh\nprintf "%s\\n" "$@"\n', { mode: 0o700 });
    const env = { HOME: tempDir('home'), BOARD_ROOT: root, BOARD_URL: board.base, BOARD_ADMIN_KEY: board.adminKey };
    const file = path.join(env.HOME, 'rules.md');
    const added = await runCli(['agent', 'add', 'test-bot', '--kind', 'other', '--entry', file], env);
    assert.equal(added.code, 0, added.error?.message);
    const projects = fs.readFileSync(file, 'utf8').match(/- `([^`]+ projects)`/)[1];
    for (const [cmd, args] of [[projects, ['--as', 'test-bot', 'projects']],
      [added.stdout.match(/Uninstall: (.+)/)[1], ['agent', 'remove', 'test-bot']]]) {
      const result = spawnSync('bash', ['-c', cmd], { encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.stdout.trim().split('\n'), args);
    }
  });

  test('installAgent refuses writing into OpenBoard own CLAUDE.md/AGENTS.md (including via symlink) and allows target project entry', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-1c-entry-home-'));
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-1c-entry-work-'));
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
    const origClaude = fs.readFileSync(path.join(ROOT, 'CLAUDE.md'), 'utf8');

    // Direct target inside OpenBoard repo -> exit 2, file untouched
    const direct = await runCli(['agent', 'add', 'bad-self-1', '--preset', 'claude-code', '--entry', path.join(ROOT, 'CLAUDE.md')], env);
    assert.equal(direct.code, 2);
    assert.match(direct.error?.message || '', /OpenBoard's own CLAUDE\.md/);
    assert.equal(fs.readFileSync(path.join(ROOT, 'CLAUDE.md'), 'utf8'), origClaude);

    // Symlink pointing to OpenBoard CLAUDE.md -> also refused via realpathSync
    const linkEntry = path.join(work, 'CLAUDE.md');
    fs.symlinkSync(path.join(ROOT, 'CLAUDE.md'), linkEntry);
    const viaLink = await runCli(['agent', 'add', 'bad-self-2', '--preset', 'claude-code', '--entry', linkEntry], env);
    assert.equal(viaLink.code, 2);
    assert.equal(fs.readFileSync(path.join(ROOT, 'CLAUDE.md'), 'utf8'), origClaude);

    // Target project directory -> succeeds and documents stdio MCP bridge
    const projEntry = path.join(work, 'my-proj', 'CLAUDE.md');
    fs.mkdirSync(path.dirname(projEntry), { recursive: true });
    const ok = await runCli(['agent', 'add', 'good-proj-bot', '--preset', 'claude-code', '--entry', projEntry], env);
    assert.equal(ok.code, 0, ok.error?.message);
    const content = fs.readFileSync(projEntry, 'utf8');
    assert.match(content, /--as good-proj-bot mcp/);
    assert.equal((await runCli(['agent', 'remove', 'good-proj-bot'], env)).code, 0);
  });

  test('reminder hook supports validated --cli, preserves wb_hook_id, and --with-hook fails clearly without host Node 24', async (t) => {
    const payload = JSON.stringify({ event: 'turn_end', text: 'Completed feature implementation and tests.' });
    const withCli = spawnSync(process.execPath, [HOOK_SCRIPT, '--agent', 'bot-x', '--cli', '/opt/openboard/bin/board'], {
      input: payload,
      encoding: 'utf8',
    });
    assert.equal(withCli.status, 0);
    assert.match(withCli.stdout, /\/opt\/openboard\/bin\/board --as bot-x card write/);
    assert.match(withCli.stdout, /\/opt\/openboard\/bin\/board --as bot-x replies/);

    // Invalid shell characters in --cli fall back cleanly to safe default
    const badCli = spawnSync(process.execPath, [HOOK_SCRIPT, '--agent', 'bot-x', '--cli', 'board;rm -rf /'], {
      input: payload,
      encoding: 'utf8',
    });
    assert.equal(badCli.status, 0);
    assert.match(badCli.stdout, /\(openboard --as bot-x card write\)/);
    assert.ok(!badCli.stdout.includes('rm -rf'));

    const board = await startBoard();
    t.after(() => board.close());
    await board.project('app');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-1c-hook-home-'));
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-1c-hook-work-'));
    fs.chmodSync(home, 0o700);
    t.after(() => {
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(work, { recursive: true, force: true });
    });

    const baseEnv = {
      ...process.env,
      HOME: work,
      BOARD_ROOT: ROOT,
      BOARD_HOME: home,
      BOARD_URL: board.base,
      BOARD_ADMIN_KEY: board.adminKey,
    };

    // Host without Node 24 (BOARD_HOST_NODE24=0 / Docker CLI fallback) refuses --with-hook clearly
    const noHostNode = await runCli(
      ['agent', 'add', 'hook-docker', '--kind', 'claude-code', '--with-hook'],
      { ...baseEnv, BOARD_HOST_NODE24: '0' },
    );
    assert.equal(noHostNode.code, 2);
    assert.match(noHostNode.error?.message || '', /requires Node 24\+ on the host/);

    // Host with Node 24 installs hook config with --cli <ROOT>/bin/board AND keeps wb_hook_id
    const cfgFile = path.join(work, 'settings.json');
    fs.writeFileSync(cfgFile, '{}\n');
    const ok = await runCli(
      ['agent', 'add', 'hook-cli', '--kind', 'claude-code', '--with-hook', '--hook-config', cfgFile],
      { ...baseEnv, BOARD_HOST_NODE24: '1' },
    );
    assert.equal(ok.code, 0, ok.error?.message);
    const parsed = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    assert.equal(parsed.hooks.Stop[0].wb_hook_id, 'wb-hook:hook-cli');
    assert.ok(parsed.hooks.Stop[0].hooks[0].command.includes(`--cli ${BOARD_BIN}`) || parsed.hooks.Stop[0].hooks[0].command.includes('--cli'));
    assert.equal((await runCli(['agent', 'remove', 'hook-cli'], { ...baseEnv, BOARD_HOST_NODE24: '1' })).code, 0);
  });

  test('moveDbToTrash writes Freedesktop XDG Trash file + RFC3986 .trashinfo on Linux', (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-1c-xdg-'));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const dataHome = path.join(tmp, 'xdg-data');
    const srcDir = path.join(tmp, 'dir with spaces');
    fs.mkdirSync(srcDir, { recursive: true });
    const dbFile = path.join(srcDir, 'board.db');
    fs.writeFileSync(dbFile, 'sqlite-bytes', { mode: 0o600 });

    const dest = moveDbToTrash(dbFile, {
      env: { HOME: tmp, XDG_DATA_HOME: dataHome },
      platform: 'linux',
      checkpointed: true,
    });
    assert.ok(dest.startsWith(path.join(dataHome, 'Trash', 'files') + path.sep));
    assert.equal(fs.existsSync(dbFile), false);
    assert.equal(fs.readFileSync(dest, 'utf8'), 'sqlite-bytes');

    const infoFile = path.join(dataHome, 'Trash', 'info', `${path.basename(dest)}.trashinfo`);
    assert.equal(fs.existsSync(infoFile), true);
    const infoText = fs.readFileSync(infoFile, 'utf8');
    assert.match(infoText, /^\[Trash Info\]\nPath=.*dir%20with%20spaces\/board\.db\nDeletionDate=\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\n$/);
  });

  test('bin/board uninstall skips unrelated $HOME/Documents by default and catches it only with --deep', async (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-1c-uninst-'));
    const home = path.join(tmp, 'home');
    const boardHome = path.join(tmp, 'board-home');
    fs.mkdirSync(path.join(home, 'Documents'), { recursive: true });
    fs.mkdirSync(path.join(home, '.Trash'), { recursive: true });
    fs.mkdirSync(boardHome, { recursive: true, mode: 0o700 });
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

    // Unrelated token-looking string in ~/Documents should NOT trigger default residue_check
    const fakeTok = `wba_${'Z'.repeat(43)}`;
    fs.writeFileSync(path.join(home, 'Documents', 'notes.txt'), `example ${fakeTok}\n`);

    const port = await freePort();
    const env = {
      ...process.env,
      HOME: home,
      BOARD_HOME: boardHome,
      BOARD_ROOT: ROOT,
      BOARD_SERVICE_DIR: path.join(tmp, 'services'),
    };
    delete env.BOARD_SCAN_DIRS;

    const up = spawnSync(BOARD_BIN, ['up', '--port', String(port)], { env, encoding: 'utf8' });
    assert.equal(up.status, 0, `${up.stdout}\n${up.stderr}`);

    // Add an agent with an entry file outside ~/Documents, then also verify manifest path export works on clean uninstall
    const projEntry = path.join(tmp, 'proj', 'CLAUDE.md');
    fs.mkdirSync(path.dirname(projEntry), { recursive: true });
    const add = spawnSync(BOARD_BIN, ['agent', 'add', 'u-bot', '--preset', 'claude-code', '--entry', projEntry], { env, encoding: 'utf8' });
    assert.equal(add.status, 0, `${add.stdout}\n${add.stderr}`);

    const uninst = spawnSync(BOARD_BIN, ['uninstall', '--local'], { env, encoding: 'utf8' });
    assert.equal(uninst.status, 0, `${uninst.stdout}\n${uninst.stderr}`);
    assert.match(uninst.stdout, /Residue: 0/);
    assert.match(uninst.stdout, /pass --deep to scan all of \$HOME/);

    const deepCheck = spawnSync(BOARD_BIN, ['uninstall', '--check', '--local', '--deep'], { env, encoding: 'utf8' });
    assert.equal(deepCheck.status, 1, 'deep check must find token in ~/Documents');
    assert.match(deepCheck.stdout, /notes\.txt/);

    // Verify a token leaked inside an installed agent's custom entry path IS caught by default non-deep uninstall!
    const up2 = spawnSync(BOARD_BIN, ['up', '--port', String(port)], { env, encoding: 'utf8' });
    assert.equal(up2.status, 0, `${up2.stdout}\n${up2.stderr}`);
    const leakedEntry = path.join(tmp, 'proj2', 'CLAUDE.md');
    fs.mkdirSync(path.dirname(leakedEntry), { recursive: true });
    fs.writeFileSync(leakedEntry, `# Existing project doc\nleaked=${fakeTok}\n`);
    const add2 = spawnSync(BOARD_BIN, ['agent', 'add', 'u-bot-2', '--preset', 'claude-code', '--entry', leakedEntry], { env, encoding: 'utf8' });
    assert.equal(add2.status, 0, `${add2.stdout}\n${add2.stderr}`);
    const uninst2 = spawnSync(BOARD_BIN, ['uninstall', '--local'], { env, encoding: 'utf8' });
    assert.equal(uninst2.status, 1, 'default non-deep uninstall must still scan exported manifest paths and flag leaked token');
    assert.match(uninst2.stdout, /CLAUDE\.md/);
  });

  test('bin/board --as <id> mcp and bin/board mcp --as <id> run strict NDJSON stdio MCP bridge end-to-end', async (t) => {
    const board = await startBoard();
    t.after(() => board.close());
    await board.project('demo');
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-1c-mcp-home-'));
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-1c-mcp-work-'));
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

    const add = await runCli(['agent', 'add', 'mcp-bot', '--kind', 'claude-code', '--entry', path.join(work, 'CLAUDE.md')], env);
    assert.equal(add.code, 0, add.error?.message);

    // Test both argument orders: `--as mcp-bot mcp` and `mcp --as mcp-bot`
    for (const argv of [['--as', 'mcp-bot', 'mcp'], ['mcp', '--as', 'mcp-bot']]) {
      const child = spawn(BOARD_BIN, argv, { env, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '';
      let stderr = '';
      child.stdout.on('data', (d) => { stdout += d.toString('utf8'); });
      child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });

      const requests = [
        JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } }),
        JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
        'not-valid-json',
        JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'list_projects', arguments: {} } }),
        JSON.stringify({
          jsonrpc: '2.0',
          id: 3,
          method: 'tools/call',
          params: {
            name: 'write_card',
            arguments: { project: 'demo', key: `k-${argv[0]}`, base: null, title: 'Via stdio MCP', state: 'doing' },
          },
        }),
      ];
      child.stdin.write(`${requests.join('\n')}\n`);
      child.stdin.end();

      const code = await new Promise((resolve) => child.once('exit', resolve));
      assert.equal(code, 0, `stderr: ${stderr}`);
      const lines = stdout.trim().split('\n');
      assert.equal(lines.length, 4, `expected 4 NDJSON lines (notification silent), got: ${stdout}`);
      const parsed = lines.map((l) => JSON.parse(l));
      assert.equal(parsed[0].id, 1);
      assert.equal(parsed[0].result.serverInfo.name, 'openboard');
      assert.equal(parsed[1].error.code, -32700);
      assert.equal(parsed[2].id, 2);
      assert.equal(parsed[2].result.structuredContent.projects[0].name, 'demo');
      assert.equal(parsed[3].id, 3);
      assert.equal(parsed[3].result.structuredContent.status, 'adopted');
    }
  });
});

test('a joined agent leaves only its own board, even on a machine managing another board', async (t) => {
  const home = tempDir('two-boards');
  const env = { HOME: home, BOARD_HOME: home, BOARD_ROOT: home, BOARD_PUBLIC_URL: 'https://local.example', BOARD_ADMIN_KEY: 'fixture' };
  const calls = [];
  const remote = 'https://invited.example';
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(url);
    if (url === remote + '/api/v1/join') return Response.json({ token: 'fixture' }, { status: 201 });
    if (url === remote + '/api/v1/me') return Response.json({ agent: { id: 'visitor', permissions: { actions: [] } } });
    if (url === remote + '/api/v1/me/manifest') return Response.json({ ok: true });
    return Response.json({ error: 'unexpected' }, { status: 500 });
  });
  const joined = await runCli(['join', '--url', remote, '--id', 'visitor', '--code', 'sample', '--preset', 'generic'], env);
  assert.equal(joined.code, 0);
  calls.length = 0;
  await runCli(['agent', 'remove', 'visitor'], env);
  await runCli(['leave', '--as', 'visitor'], { ...env, BOARD_URL: env.BOARD_PUBLIC_URL });
  assert.deepEqual(calls, []);
  assert.match(joined.stdout, /Uninstall: .* leave --as visitor/);
  await runCli(['leave', '--as', 'visitor'], env);
  assert.deepEqual(calls, [remote + '/api/v1/me/leave']);
});

for (const fault of ['offline', 'cut', 'refused', 'check']) {
  test('joining distinguishes uncertain registration from refusal and failed verification: ' + fault, async (t) => {
    const home = tempDir('join-result');
    const env = { HOME: home, BOARD_HOME: home, BOARD_ROOT: home };
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url) => {
      calls.push(new URL(url).pathname);
      if (fault === 'offline' || url.endsWith('/me')) throw new TypeError('offline');
      if (fault === 'cut') return new Response('{', { status: 201 });
      if (fault === 'refused') return Response.json({ error: 'invite_invalid' }, { status: 403 });
      return Response.json({ token: 'fixture' }, { status: 201 });
    });
    const r = await runCli(['join', '--url', 'https://invited.example', '--code', 'sample', '--id', 'visitor', '--kind', 'other'], env);
    assert.notEqual(r.code, 0);
    const record = path.join(home, 'agents', 'wb-agent.visitor.manifest.json');
    assert.equal(fs.existsSync(record), fault !== 'refused');
    assert.equal(fs.existsSync(path.join(home, 'agents', 'wb-agent.visitor.token')), fault === 'check');
    if (fault === 'check') assert.match(r.error.message, /leave --as visitor/);
    else if (fault !== 'refused') {
      assert.match(r.error.message, /not confirmed.*owner/i);
      assert.equal(JSON.parse(fs.readFileSync(record)).entries[0].status, 'pending');
      assert.deepEqual(calls, ['/api/v1/join']);
    }
  });
}

test('a successful status without a confirmed action never exits zero or repeats the write', async (t) => {
  const { writeToken } = await import('../src/install.js');
  const home = tempDir('confirmation');
  writeToken(home, 'writer', 'fixture');
  const env = { HOME: home, BOARD_HOME: home, BOARD_ROOT: home };
  const run = () => runCli(['--as', 'writer', 'todo', 'add', 'general', 'Bring key'], env);
  let writes = 0, response;
  t.mock.method(globalThis, 'fetch', async () => { writes++; return response; });
  for (const body of ['{"ok":', '{}', 'null', '{"ok":true}']) {
    response = new Response(body);
    assert.equal((await run()).code, 2);
  }
  response = Response.json({ error: 'invalid' }, { status: 400 });
  assert.equal((await run()).code, 1);
  response = Response.json({ ok: true, status: 'adopted', todo: { id: '1', rev: 1, state: 'open' } });
  assert.equal((await run()).code, 0);
  assert.equal(writes, 6);
});

for (const mode of ['offline', 'invalid', 'leave', 'local', 'missing']) {
  test('shared relay configuration survives a namesake on a different board: ' + mode, async (t) => {
    const { manifestPath, relayServicePath, saveRelayService } = await import('../src/install.js');
    const { relayTargetsPath, relayStatePath } = await import('../src/relay.js');
    const home = tempDir('unrelated-target');
    const env = { HOME: home, BOARD_HOME: home, BOARD_ROOT: home, BOARD_PUBLIC_URL: 'https://first.example' };
    const run = (...args) => runCli(args, env);
    for (const name of mode === 'leave' ? ['only'] : ['single', 'shared']) {
      const saved = await run('relay', 'target', 'add', name, '--type', 'webhook', '--url', 'https://hook.example',
        '--agents', name === 'shared' ? 'guest,helper' : 'guest');
      assert.equal(saved.code, 0);
    }
    saveRelayService(home, { bound_agents: ['guest'] });
    fs.writeFileSync(relayStatePath(home), JSON.stringify({ version: 1, items: { one: { agent_id: 'guest', board_instance_id: 'first' } } }), { mode: 0o600 });
    const files = [relayTargetsPath(home), relayServicePath(home), relayStatePath(home)];
    const snapshot = () => files.map(file => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null);
    const before = snapshot();
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url) => {
      calls.push(url);
      if (mode === 'offline') throw new TypeError('offline');
      if (url.endsWith('/join')) return Response.json({ token: 'fixture' }, { status: 201 });
      if (url.endsWith('/me')) return Response.json({ agent: { id: 'guest', permissions: { actions: [] } } });
      if (url.endsWith('/list_projects')) return Response.json({ error: 'revoked' }, { status: 401 });
      return Response.json({ ok: true, cards_handed_back: 0 });
    });
    if (mode !== 'missing') {
      const joined = await run('join', '--url', 'https://second.example', '--id', 'guest', '--code', 'sample', '--kind', 'other',
        ...(mode === 'invalid' ? ['--route', '{'] : []));
      if (mode === 'invalid') {
        assert.match(joined.error.message, /--route must be JSON/);
        assert.deepEqual(snapshot(), before);
        assert.equal(fs.existsSync(manifestPath(home, 'guest')), false);
        assert.deepEqual(calls, []);
        return;
      }
      if (mode === 'offline') assert.match(joined.error.message, /agent remove guest --local/);
      else assert.equal(joined.code, 0);
    }
    const cleanup = mode === 'leave' ? await run('leave', '--as', 'guest') : await run('agent', 'remove', 'guest', '--local');
    // The service name follows the confirmed local installation. Old targets and
    // another board's delivery history are separate and must survive byte for byte.
    const [targets, service, state] = snapshot();
    assert.equal(targets, before[0]);
    assert.equal(state, before[2]);
    assert.equal(service, mode === 'leave' || mode === 'local' ? null : before[1]);
    assert.equal(fs.existsSync(manifestPath(home, 'guest')), false);
    if (mode === 'offline') {
      assert.equal(cleanup.code, 0);
      assert.equal(calls.length, 1);
    } else assert.match(cleanup.stdout, /relay target remove/);
  });
}

test('remove only the matching installation from a shared target and the matching board from delivery history', async (t) => {
  const { relayTargetsPath, relayStatePath } = await import('../src/relay.js');
  const home = tempDir('mixed-relay');
  const env = { HOME: home, BOARD_HOME: home, BOARD_ROOT: home, BOARD_URL: 'https://current.example', BOARD_ADMIN_KEY: 'fixture' };
  const run = (...args) => runCli(args, env);
  const target = (name) => run('relay', 'target', 'add', name, '--type', 'webhook', '--url', 'https://hook.example', '--agents', 'guest,helper');
  let revoked = false;
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.endsWith('/info')) return Response.json({ board_instance_id: 'current', public_url: env.BOARD_URL });
    if (url.endsWith('/agents')) return Response.json({ token: 'fixture' }, { status: 201 });
    if (url.endsWith('/me')) return Response.json({ agent: { id: 'guest', permissions: { actions: [] } } });
    if (url.endsWith('/revoke')) revoked = true;
    if (url.endsWith('/list_projects')) return Response.json({ error: 'revoked' }, { status: 401 });
    return Response.json({ ok: true, agent: { revoked_at: revoked } });
  });
  assert.equal((await target('older')).code, 0);
  assert.equal((await run('agent', 'add', 'guest', '--kind', 'other')).code, 0);
  assert.equal((await target('current')).code, 0);
  fs.writeFileSync(relayStatePath(home), JSON.stringify({ version: 1, items: {
    a: { agent_id: 'guest', board_instance_id: 'other', status: 'delivered_pending_ack' },
    b: { agent_id: 'guest', board_instance_id: 'current', status: 'delivered_pending_ack' },
  } }), { mode: 0o600 });
  const result = await run('agent', 'remove', 'guest');
  assert.match(result.stdout, /relay target remove/);
  const { targets } = JSON.parse(fs.readFileSync(relayTargetsPath(home)));
  assert.deepEqual(targets.older.allowed_agent_ids, ['guest', 'helper']);
  assert.deepEqual(targets.current.allowed_agent_ids, ['helper']);
  assert.deepEqual(Object.keys(JSON.parse(fs.readFileSync(relayStatePath(home))).items), ['a']);
});
