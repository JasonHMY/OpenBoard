import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, test } from 'node:test';
import { assembleReleaseNotes, validateChangelogDir } from '../scripts/check-changelog.mjs';

const ROOT = path.resolve(new URL('..', import.meta.url).pathname);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

describe('open-source governance, templates, changelog, and workflow safety', () => {
  test('all governance docs and GitHub templates exist, are ASCII-only, and contain no legacy naming or curl|sh', () => {
    const required = [
      'CONTRIBUTING.md',
      'CODE_OF_CONDUCT.md',
      'TRADEMARK.md',
      'SUPPORT.md',
      'CHANGELOG.md',
      'changelog.d/README.md',
      'docs/RELEASING.md',
      '.github/dependabot.yml',
      '.github/PULL_REQUEST_TEMPLATE.md',
      '.github/ISSUE_TEMPLATE/config.yml',
      '.github/ISSUE_TEMPLATE/bug_report.yml',
      '.github/ISSUE_TEMPLATE/feature_request.yml',
      '.github/workflows/ci.yml',
      '.github/workflows/pr-policy.yml',
    ];
    for (const rel of required) {
      const full = path.join(ROOT, rel);
      assert.equal(fs.existsSync(full), true, `missing ${rel}`);
      const text = fs.readFileSync(full, 'utf8');
      assert.equal(/[^\x09\x0a\x0d\x20-\x7e]/.test(text), false, `${rel} must be pure ASCII`);
      assert.equal(/workboard/i.test(text), false, `${rel} must not contain legacy workboard name`);
      assert.equal(/(?:curl|wget)[^\n|]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b|(?:ba|z)?sh\s+<\(\s*(?:curl|wget)\b/i.test(text), false, `${rel} must not pipe download into shell`);
    }

    assert.match(read('.github/ISSUE_TEMPLATE/config.yml'), /^blank_issues_enabled:\s*(true|false)$/m);
    assert.match(read('CONTRIBUTING.md'), /approved/);
    assert.match(read('CONTRIBUTING.md'), /3 open PRs/);
    assert.match(read('CONTRIBUTING.md'), /changelog\.d/);
    assert.match(read('TRADEMARK.md'), /MIT License/);
    assert.match(read('docs/RELEASING.md'), /Tag Ruleset/);
    assert.match(read('docs/RELEASING.md'), /Trusted Publishing/);
    assert.match(read('docs/RELEASING.md'), /privacy-scan\.js/);
  });

  test('check-changelog.mjs validates repo changelog.d and enforces format, ASCII, NUL, and secret redaction', (t) => {
    // Current repo changelog.d must pass cleanly.
    const live = validateChangelogDir(path.join(ROOT, 'changelog.d'));
    assert.equal(live.ok, true, live.errors.join('; '));

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ob-changelog-'));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

    // Valid fragments assemble grouped by Keep a Changelog order.
    fs.writeFileSync(path.join(tmp, 'README.md'), 'ignored\n', 'utf8');
    fs.writeFileSync(path.join(tmp, 'fix-a.md'), '- Fixed: Prevent duplicate retry.\n', 'utf8');
    fs.writeFileSync(path.join(tmp, 'feat-b.md'), '- Added: Local SQLite mode.\n- Security: Tighten lock permissions.\n', 'utf8');
    const okRes = validateChangelogDir(tmp);
    assert.equal(okRes.ok, true, okRes.errors.join('; '));
    assert.equal(okRes.entries.length, 3);
    const md = assembleReleaseNotes('0.2.0', okRes.entries, '2026-12-18');
    assert.match(md, /^## \[0\.2\.0\] - 2026-12-18/m);
    assert.ok(md.indexOf('### Added') < md.indexOf('### Fixed'));
    assert.ok(md.indexOf('### Fixed') < md.indexOf('### Security'));

    // Bad format, non-ASCII, NUL bytes, and secret patterns must all fail without echoing secret text.
    const fakeSecret = `wba_${'A'.repeat(43)}`;
    const gluedSecret = `prefix_${fakeSecret}EXTRA`;
    const fakeSlack = `${'xoxb'}-${'1'.repeat(10)}-abcdef`;
    fs.writeFileSync(path.join(tmp, 'bad-format.md'), 'Forgot bullet prefix\n', 'utf8');
    fs.writeFileSync(path.join(tmp, 'bad-ascii.md'), '- Fixed: smart quote \u201ctest\u201d\n', 'utf8');
    fs.writeFileSync(path.join(tmp, 'bad-nul.md'), Buffer.from('- Fixed: bad\0byte\n'));
    fs.writeFileSync(path.join(tmp, 'bad-secret.md'), `- Fixed: leaked ${fakeSecret}\n`, 'utf8');
    fs.writeFileSync(path.join(tmp, 'bad-secret2.md'), `- Fixed: ${gluedSecret}\n`, 'utf8');
    fs.writeFileSync(path.join(tmp, 'bad-secret3.md'), `- Fixed: ${fakeSlack}\n`, 'utf8');
    fs.writeFileSync(path.join(tmp, 'inject\n::warning::pwn.md'), '- Fixed: bad filename\n', 'utf8');

    const badRes = validateChangelogDir(tmp);
    assert.equal(badRes.ok, false);
    const joined = badRes.errors.join('\n');
    assert.match(joined, /"bad-format\.md":1/);
    assert.match(joined, /"bad-ascii\.md":1.*non-ASCII/);
    assert.match(joined, /"bad-nul\.md".*NUL/);
    assert.match(joined, /"bad-secret\.md":1.*board secret/);
    assert.match(joined, /"bad-secret2\.md":1.*board secret/);
    assert.match(joined, /"bad-secret3\.md":1.*Slack token/);
    assert.equal(joined.includes('\n::warning::'), false, 'filenames must be JSON-escaped so workflow commands cannot inject');
    assert.equal(joined.includes(fakeSecret), false, 'error output must never echo the secret value');

    // Strict SemVer validation rejects leading zeros and empty prerelease identifiers.
    assert.throws(() => assembleReleaseNotes('01.02.03', []), /Invalid SemVer/);
    assert.throws(() => assembleReleaseNotes('1.0.0-..', []), /Invalid SemVer/);
    assert.throws(() => assembleReleaseNotes('1.0.0-01', []), /Invalid SemVer/);
    assert.match(assembleReleaseNotes('1.0.0-rc.1+build.4', []), /^## \[1\.0\.0-rc\.1\+build\.4\]/m);

    // Explicit --dir with missing value or non-existent path exits 2.
    for (const badArgs of [['--dir'], ['--dir', ''], ['--dir', path.join(tmp, 'does-not-exist')]]) {
      let exitCode = 0;
      try {
        execFileSync(process.execPath, [path.join(ROOT, 'scripts/check-changelog.mjs'), ...badArgs], { encoding: 'utf8', stdio: 'pipe' });
      } catch (e) {
        exitCode = e.status;
      }
      assert.equal(exitCode, 2, `expected exit 2 for ${JSON.stringify(badArgs)}`);
    }

    // CLI invocation exits 1 on invalid dir and 0 on clean repo dir.
    const cliOk = execFileSync(process.execPath, [path.join(ROOT, 'scripts/check-changelog.mjs')], { encoding: 'utf8' });
    assert.match(cliOk, /^changelog: ok/);
    let cliFailed = false;
    try {
      execFileSync(process.execPath, [path.join(ROOT, 'scripts/check-changelog.mjs'), '--dir', tmp], { encoding: 'utf8', stdio: 'pipe' });
    } catch (e) {
      cliFailed = true;
      assert.equal(e.status, 1);
      assert.equal(String(e.stderr || '').includes(fakeSecret), false);
    }
    assert.equal(cliFailed, true);
  });

  test('GitHub workflows enforce SHA pinning, minimal permissions, pull_request_target safety, and zero expression injection', () => {
    const wfDir = path.join(ROOT, '.github/workflows');
    const files = fs.readdirSync(wfDir).filter((f) => f.endsWith('.yml')).sort();
    assert.ok(files.includes('ci.yml'), 'ci.yml must exist');
    assert.ok(files.includes('pr-policy.yml'), 'pr-policy.yml must exist');

    const UNTRUSTED_EXPR_RE = /\$\{\{\s*(?:github\.event\.|github\.head_ref\b|github\.ref_name\b|inputs\.|github\.actor\b)/;

    for (const file of files) {
      const text = fs.readFileSync(path.join(wfDir, file), 'utf8');
      assert.match(text, /^permissions:/m, `${file} must declare explicit permissions`);

      // Every third-party uses: must be pinned to a full 40-hex commit SHA.
      const usesLines = text.match(/^\s*(?:-\s+)?uses:\s*\S+/gm) ?? [];
      assert.ok(usesLines.length > 0, `${file} should reference pinned actions`);
      for (const line of usesLines) {
        if (/uses:\s*\.\//.test(line)) continue;
        assert.match(line, /@[0-9a-f]{40}\b/, `${file}: action not pinned to full 40-char SHA: ${line.trim()}`);
      }

      // Extract run: and script: blocks (both inline and multiline) and forbid untrusted ${{ }} interpolation.
      const lines = text.split('\n');
      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        const m = /^(\s*)(?:-\s+)?(run|script):\s*(.*)$/.exec(line);
        if (!m) continue;
        const baseIndent = m[1].length + (line.includes('- ') ? 2 : 0);
        const rest = m[3].trim();
        if (rest && !/^[|>][+-]?$/.test(rest)) {
          assert.equal(UNTRUSTED_EXPR_RE.test(rest), false, `${file}:${i + 1} untrusted expression in ${m[2]}: ${rest}`);
          continue;
        }
        for (let j = i + 1; j < lines.length; j += 1) {
          const blk = lines[j];
          if (!blk.trim()) continue;
          const indent = blk.length - blk.trimStart().length;
          if (indent <= baseIndent) break;
          assert.equal(UNTRUSTED_EXPR_RE.test(blk), false, `${file}:${j + 1} untrusted expression in ${m[2]} block: ${blk.trim()}`);
        }
      }
    }

    // pr-policy.yml specific invariants (pull_request_target hardening + triggers + bot exemption).
    const prPolicy = read('.github/workflows/pr-policy.yml');
    assert.match(prPolicy, /pull_request_target:/);
    assert.equal(/actions\/checkout/.test(prPolicy), false, 'pr-policy.yml must never check out untrusted PR code');
    assert.equal(/^\s*(?:-\s+)?run:/m.test(prPolicy), false, 'pr-policy.yml must not execute shell steps');
    assert.match(prPolicy, /- edited/);
    assert.match(prPolicy, /- closed/);
    assert.match(prPolicy, /isBot/);
    assert.match(prPolicy, /github-actions\[bot\]/);
    assert.match(prPolicy, /pr\.state !== 'open'/);
    assert.match(prPolicy, /MAX_ISSUE_REFS/);

    // ci.yml specific invariants (fetch-depth: 0 for git show tests).
    const ci = read('.github/workflows/ci.yml');
    assert.match(ci, /fetch-depth:\s*0/);
    assert.match(ci, /persist-credentials:\s*false/);
    assert.match(ci, /check-changelog\.mjs/);

    // release.yml specific invariants (validate gate, environment & variable gates, zero secrets in job if:).
    if (files.includes('release.yml')) {
      const rel = read('.github/workflows/release.yml');
      assert.match(rel, /concurrency:/);
      assert.match(rel, /needs:\s*validate/);
      assert.match(rel, /environment:\s*release-docker/);
      assert.match(rel, /environment:\s*release-npm/);
      assert.match(rel, /environment:\s*release-github/);
      assert.match(rel, /vars\.RELEASE_REPOSITORY/);
      assert.match(rel, /vars\.ENABLE_DOCKER_PUBLISH/);
      assert.match(rel, /vars\.ENABLE_NPM_PUBLISH/);
      assert.match(rel, /vars\.ENABLE_GH_RELEASE/);
      assert.match(rel, /id-token:\s*write/);
      assert.equal(/^\s*if:.*secrets\./m.test(rel), false, 'release.yml must never reference secrets in job-level if:');
    }
  });
});
