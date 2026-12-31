import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { REPO, freePort, reservePort, run, tempDir } from './helpers.js';

const read = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');

const EXPECTED_EN_PROMPT =
  'Use the current OpenBoard checkout or clone https://github.com/JasonHMY/OpenBoard if absent, ' +
  'then follow AGENT_INSTALL.md to install or resume in a private folder with its own HOME, BOARD_HOME, ' +
  'port and scratch project instructions, keep my data, leave global settings, existing projects and ' +
  'startup services alone, open the owner page in my local browser without showing credentials or ' +
  'answering for me, and post one welcome card and acknowledge only my reply to it.';

const EXPECTED_ZH_PROMPT =
  '\u8bf7\u4f18\u5148\u7528\u5f53\u524d\u7684 OpenBoard \u6e90\u7801\uff0c\u6ca1\u6709\u5c31\u4ece ' +
  'https://github.com/JasonHMY/OpenBoard \u4e0b\u8f7d\uff0c\u6309 AGENT_INSTALL.md \u5728\u72ec\u7acb\u76ee\u5f55' +
  '\u5b89\u88c5\u6216\u7eed\u7528\uff0c\u9694\u79bb HOME\u3001BOARD_HOME \u548c\u7aef\u53e3\uff0c\u53ea\u5199' +
  '\u4e34\u65f6\u9879\u76ee\u8bf4\u660e\uff0c\u4fdd\u7559\u6570\u636e\uff0c\u4e0d\u6539\u5168\u5c40\u6216\u73b0\u6709' +
  '\u9879\u76ee\u914d\u7f6e\u3001\u4e0d\u88c5\u81ea\u542f\u670d\u52a1\uff0c\u5728\u672c\u673a\u6d4f\u89c8\u5668' +
  '\u4e3a\u6211\u6253\u5f00\u4e3b\u4eba\u9875\uff0c\u4e0d\u663e\u793a\u51ed\u636e\u3001\u4e0d\u4ee3\u7b54\uff0c' +
  '\u53d1\u4e00\u5f20\u9996\u95ee\u5361\u5e76\u53ea\u63a5\u6536\u548c\u786e\u8ba4\u6211\u5bf9\u5b83\u7684\u56de\u590d\u3002';

// The one line (paragraph or list item) that carries a marker.
function lineWith(file, marker) {
  const found = read(file).split('\n').filter((l) => l.includes(marker));
  assert.equal(found.length, 1, `${file} needs exactly one line with ${marker}, found ${found.length}`);
  return found[0];
}

function section(file, heading) {
  const body = read(file).split(`\n## ${heading}\n`)[1];
  assert.ok(body, `${file} needs the section ${heading}`);
  return body.split('\n## ')[0];
}

function headingAnchors(text) {
  return new Set(
    [...text.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) =>
      m[1].trim().toLowerCase().replace(/[^\p{L}\p{N}\s-]/gu, '').replace(/ /g, '-')),
  );
}

describe('README release guide alignment', () => {
  test('both READMEs say what OpenBoard is, show it, then give the verbatim agent prompt to copy', () => {
    const squash = (s) => s.replace(/\s+/g, '');
    for (const [file, prompt, heading, suffix] of [['README.md', EXPECTED_EN_PROMPT, 'Quick Start', '.png'],
      ['README.zh-CN.md', EXPECTED_ZH_PROMPT, '\u5feb\u901f\u5f00\u59cb', '.zh-CN.png']]) {
      const text = read(file);
      const block = /```text\n([\s\S]*?)\n```/.exec(section(file, heading));
      assert.ok(block, `${file} needs a copyable prompt under ${heading}`);
      if (file === 'README.md') assert.equal(block[1].replace(/\n/g, ' '), prompt);
      assert.equal(squash(block[1]), squash(prompt), `${file} prompt wording`);
      assert.equal(squash(text).split(squash(prompt)).length, 2, `${file} must give the prompt once`);
      // GitHub does not wrap code blocks: 32 columns fit beside the copy button on a phone,
      // and a CJK character takes 1.7. Only the repository URL may scroll.
      for (const line of block[1].split('\n').filter((l) => !/^https:\S+$/.test(l))) {
        const columns = [...line].reduce((sum, ch) => sum + (ch > '\u2e7f' ? 1.7 : 1), 0);
        assert.ok(columns <= 32.5, `${file} prompt line is too wide for a phone: ${line}`);
      }
      const order = ['<h1>OpenBoard</h1>', '<p><strong>', `docs/assets/hero-light${suffix}`, `\n## ${heading}\n`, block[1], 'mkdir -m 700']
        .map((mark) => text.indexOf(mark));
      assert.ok(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1])), `${file} order: ${order}`);
      // Each README shows the board in its own language, never the other set.
      assert.deepEqual([...new Set(text.match(/docs\/assets\/[\w.-]+\.png/g))].sort(),
        ['features-dark', 'features-light', 'hero-dark', 'hero-light'].map((n) => `docs/assets/${n}${suffix}`), `${file} pictures`);
    }
    const en = read('README.md');

    // README.md stays pure ASCII except the single controlled Chinese language-switcher link.
    const enStripped = en.replace(/<a href="\.\/README\.zh-CN\.md">\u7b80\u4f53\u4e2d\u6587<\/a>/, '');
    assert.equal(/[^\x09\x0a\x0d\x20-\x7e]/.test(enStripped), false, 'README.md must remain pure ASCII');
  });

  test('both READMEs link all guide docs, preserve AGENT_INSTALL anchors, and avoid emails or npm claims', () => {
    const requiredLinks = [
      'AGENT_INSTALL.md',
      'docs/README.md',
      'docs/architecture.md',
      'docs/customization.md',
      'docs/upgrading.md',
      'ROADMAP.md',
      'SKILL.md',
      'docs/api.md',
      'docs/channels.md',
      'SECURITY.md',
    ];
    const requiredCommands = [
      'detect --json',
      'first-run --preset codex --open --wait',
      '--workspace "$HOME/OpenBoard-local" open',
      '--workspace "$HOME/OpenBoard-local" status',
      '--workspace "$HOME/OpenBoard-local" down',
      'service install',
      'service uninstall',
      'node src/settings.js',
      'agent add night-review --preset reviewer --projects general --actions list_cards,read_card',
      'scripts/upgrade.mjs" --from',
      'scripts/upgrade.mjs" --status',
    ];

    for (const file of ['README.md', 'README.zh-CN.md']) {
      const text = read(file);
      assert.doesNotMatch(text, /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/, `${file} must not contain emails`);
      assert.doesNotMatch(text, /npm install:\s*openboard|openboard speed/i, `${file} must not claim npm CLI availability`);

      const repo = 'https://github.com/JasonHMY/OpenBoard';
      for (const [url] of text.matchAll(/https:\/\/github\.com\/[^\s)"<>]+/g)) {
        assert.ok(url === repo || url === repo + '.git' || url.startsWith(repo + '/'), `${file} unexpected GitHub URL: ${url}`);
      }
      assert.ok(text.includes(file === 'README.md' ? 'Start this OpenBoard installation when I log in.'
        : '\u8bf7\u8ba9\u8fd9\u4e2a OpenBoard \u5728\u6211\u767b\u5f55\u7535\u8111\u65f6\u81ea\u52a8\u542f\u52a8\u3002'), file);
      for (const link of requiredLinks) {
        assert.equal(text.includes(link), true, `${file} must link ${link}`);
      }
      for (const cmd of requiredCommands) {
        assert.equal(text.includes(cmd), true, `${file} must include command snippet: ${cmd}`);
      }
    }

    // Preserve anchors referenced by AGENT_INSTALL.md
    const enAnchors = headingAnchors(read('README.md'));
    const installDoc = read('AGENT_INSTALL.md');
    for (const m of installDoc.matchAll(/\(README\.md#([^)]+)\)/g)) {
      assert.equal(enAnchors.has(m[1]), true, `README.md missing anchor #${m[1]} referenced by AGENT_INSTALL.md`);
    }
  });

  test('manual install points first-card readers to Option A and does not promise a page without a desktop', () => {
    for (const [file, heading, anchor, empty] of [
      ['README.md', 'Manual Install', '(#option-a-local-board-in-a-private-folder)', /a new board is empty/],
      ['README.zh-CN.md', '\u624b\u52a8\u5b89\u88c5', '(#\u65b9\u6848-a\u5728\u72ec\u7acb\u76ee\u5f55\u5b89\u88c5\u672c\u673a\u7248)', /\u65b0\u770b\u677f\u662f\u7a7a\u7684/]]) {
      const manual = section(file, heading);
      const up = manual.indexOf('(`./bin/board up`)') + manual.indexOf('\uff08`./bin/board up`\uff09') + 1;
      const at = manual.indexOf(anchor);
      assert.ok(at >= 0 && at < up, `${file} must name Option A before manual host mode`);
      assert.match(manual.slice(up).split('\n')[0], empty, file);
      assert.equal(read(file).split('(AGENT_INSTALL.md#recovery)').length, 3, `${file} needs both recovery links`);
    }
    assert.ok(headingAnchors(read('AGENT_INSTALL.md')).has('recovery'));
  });

  test('inline customization JSON examples in both READMEs pass src/settings.js validation', (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-readme-settings-'));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

    const headings = { 'README.md': 'Customize Your Board', 'README.zh-CN.md': '\u81ea\u5b9a\u4e49\u770b\u677f' };
    for (const [file, heading] of Object.entries(headings)) {
      const match = /```json\n([\s\S]*?)\n```/.exec(section(file, heading));
      assert.ok(match, `${file} must include a JSON customization example`);
      assert.ok(JSON.parse(match[1]).presets, `${file} customization example must show a preset`);
      const cfgPath = path.join(tmp, `${file}.json`);
      fs.writeFileSync(cfgPath, match[1], 'utf8');
      const out = execFileSync(process.execPath, [path.join(REPO, 'src/settings.js'), cfgPath], {
        cwd: REPO,
        env: { PATH: process.env.PATH, HOME: tmp, BOARD_HOME: path.join(tmp, 'data') },
        encoding: 'utf8',
      });
      assert.doesNotMatch(out, /invalid|warning|error/i, `${file} JSON example must validate cleanly: ${out}`);
    }
  });

  test('sub-docs accurately describe host files and uninstall preservation of custom settings', () => {
    const arch = read('docs/architecture.md');
    assert.doesNotMatch(arch, /All persistent state lives in the 8 database tables/i);
    assert.match(arch, /custom\/settings\.json/);

    const docsIndex = read('docs/README.md');
    assert.doesNotMatch(docsIndex, /uninstall with zero residue/i);

    const roadmap = read('ROADMAP.md');
    assert.doesNotMatch(roadmap, /clean uninstall \(`Residue: 0`\)/i);
  });

  test('host files are placed where the code writes them, so a backup of BOARD_HOME alone is not enough', () => {
    for (const file of ['README.md', 'docs/architecture.md']) {
      const line = lineWith(file, '`first-run.json`');
      assert.match(line, /`first-run\.json`[^.;]*workspace root/, file);
      assert.match(line, /`\.env`[^.;]*checkout root/, file);
    }
    const zh = lineWith('README.zh-CN.md', '`first-run.json`');
    assert.match(zh, /`first-run\.json`[^\u3002\uff1b]*\u5de5\u4f5c\u533a\u6839\u76ee\u5f55/);
    assert.match(zh, /`\.env`[^\u3002\uff1b]*\u6e90\u7801\u6839\u76ee\u5f55/);
  });

  test('sign-in recovery spells out the workspace prefix and tries open before printing a link', () => {
    const prefix = './bin/board --workspace "$HOME/OpenBoard-local"';
    for (const [file, marker] of [['README.md', '**My login link expired.**'],
      ['README.zh-CN.md', '**\u767b\u5f55\u94fe\u63a5\u5931\u6548\u4e86\u600e\u4e48\u529e\uff1f**']]) {
      const line = lineWith(file, marker);
      const open = line.indexOf(`\`${prefix} open\``);
      const link = line.indexOf(`\`${prefix} login-link\``);
      assert.ok(open >= 0 && link > open, `${file} must give the full open command, then the full login-link command`);
    }
  });

  test('both READMEs send workspace owners to the retirement guide before listing destructive commands', () => {
    const anchor = 'retire-a-private-installation';
    assert.ok(headingAnchors(read('AGENT_INSTALL.md')).has(anchor));
    for (const file of ['README.md', 'README.zh-CN.md']) {
      const text = read(file);
      const guide = text.indexOf(`(AGENT_INSTALL.md#${anchor})`);
      const uninstall = text.indexOf('`./bin/board uninstall`');
      assert.ok(guide >= 0 && guide < uninstall, file);
      const note = lineWith(file, `(AGENT_INSTALL.md#${anchor})`);
      assert.match(note, /--workspace/, file);
      assert.match(note, /`uninstall --check`/, file);
    }
  });

  test('uninstall notes name both kept folders and do not promise a clean report', () => {
    for (const [file, marker] of [['README.md', '`board uninstall` intentionally preserves'],
      ['README.zh-CN.md', '`board uninstall` \u4f1a\u523b\u610f\u4fdd\u7559'],
      ['docs/architecture.md', '`board uninstall` intentionally preserves'],
      ['docs/customization.md', '`board uninstall` never deletes']]) {
      const at = read(file).indexOf(marker);
      assert.ok(at >= 0, `${file} must describe what uninstall keeps`);
      const paragraph = read(file).slice(at).split('\n\n')[0];
      assert.match(paragraph, /`upgrade\/?`/, `${file} must say upgrade/ stays too`);
      assert.doesNotMatch(paragraph, /for a clean report|if you want a `Residue: 0` report|\u5982\u9700\u770b\u5230 `Residue: 0`/, file);
    }
  });

  test('architecture states the Origin check as the server applies it', () => {
    const line = lineWith('docs/architecture.md', '**Origin-scoped sessions**');
    assert.match(line, /non-GET `\/owner\/\*`/);
    assert.match(line, /every `\/mcp`/);
  });

  test('agent removal instructions use the diagnostic output for an individual agent', () => {
    for (const file of ['README.md', 'README.zh-CN.md', 'ROADMAP.md']) {
      const note = lineWith(file, '`board doctor <id>`');
      assert.match(note, /`0 hits`/, file);
      assert.match(note, /`exit 0`/, file);
    }
  });

  test('guide pages use doctor <id> for agent residue and plain doctor for the environment', () => {
    for (const [file, marker] of [['docs/README.md', '[AGENT_INSTALL.md](../AGENT_INSTALL.md) -- end-to-end'],
      ['docs/architecture.md', '**Strict CSP and reversible installs**']]) {
      const line = lineWith(file, marker);
      assert.match(line, /`board doctor <id>`/, file);
      assert.match(line, /without an id[^.;)]*environment/, file);
    }
  });

  test('customization does not read as if an npm release exists', () => {
    const lines = read('docs/customization.md').split('\n').filter((l) => /from an installed package|npm root -g/.test(l));
    assert.ok(lines.length > 0);
    for (const line of lines) assert.match(line, /npm pack|packed yourself/, line);
  });

  test('manual host mode README documents --port on first start and succeeds when default port 8080 is busy', async (t) => {
    for (const [file, marker] of [
      ['README.md', '**Manual host mode (`./bin/board up`)**'],
      ['README.zh-CN.md', '**\u624b\u52a8\u672c\u673a\u6a21\u5f0f\uff08`./bin/board up`\uff09**'],
    ]) {
      const line = lineWith(file, marker);
      assert.match(line, /--port/, `${file} manual host mode must mention --port`);
      assert.doesNotMatch(line, /\bBOARD_PORT\b/, `${file} manual host mode must not tell first-start users to use BOARD_PORT`);
      const row = lineWith(file, '| `BOARD_PORT` |');
      assert.match(row, /--port/, `${file} BOARD_PORT table row must explain using --port on first manual start`);
    }
    let holder = null;
    try {
      holder = await reservePort(8080);
      t.after(() => new Promise((r) => holder.close(r)));
    } catch {}
    const home = tempDir('readme-port');
    const boardHome = path.join(home, '.config', 'openboard');
    const env = { ...process.env, HOME: home, BOARD_HOME: boardHome, BOARD_DOCKER: 'nonexistent-docker-binary' };
    for (const k of ['BOARD_WORKSPACE', 'BOARD_PORT', 'DATABASE_URL']) delete env[k];
    t.after(async () => {
      if (fs.existsSync(path.join(boardHome, 'local.env'))) {
        await run(path.join(REPO, 'bin', 'board'), ['down', '--force'], { cwd: home, env }).catch(() => {});
      }
    });
    const port = await freePort();
    assert.equal((await run(path.join(REPO, 'bin', 'board'), ['up'], { cwd: home, env: { ...env, BOARD_PORT: String(port) } })).code, 2);
    const viaFlag = await run(path.join(REPO, 'bin', 'board'), ['up', '--port', String(port)], { cwd: home, env });
    assert.equal(viaFlag.code, 0, viaFlag.all);
    const st = JSON.parse((await run(path.join(REPO, 'bin', 'board'), ['status', '--json'], { cwd: home, env })).out);
    assert.equal(st.healthy, true);
    assert.equal(st.port, port);
  });

  test('recovery command blocks in READMEs and AGENT_INSTALL tell users to replace both paths and agent id', () => {
    for (const [file, pathRe, agentRe] of [
      ['README.md', /replace[^.\n]*(checkout|workspace|paths)/i, /replace[^.\n]*`codex`|agent id/i],
      ['README.zh-CN.md', /\u66ff\u6362[^\u3002\n]*(\u8def\u5f84|\u76ee\u5f55)/, /\u66ff\u6362[^\u3002\n]*`codex`|\u52a9\u624b/],
      ['AGENT_INSTALL.md', /replace[^.\n]*(checkout|workspace|paths)/i, /replace[^.\n]*`codex`|agent id/i],
    ]) {
      const text = read(file);
      const idx = text.indexOf('--as codex cards general');
      assert.ok(idx > 0, `${file} missing recovery cards command`);
      const nearby = text.slice(Math.max(0, idx - 650), idx + 200);
      assert.match(nearby, pathRe, `${file} recovery block must explain replacing checkout/workspace paths`);
      assert.match(nearby, agentRe, `${file} recovery block must explain replacing codex agent id`);
    }
  });
});
