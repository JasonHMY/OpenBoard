import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { ALLOW_PNG, verifyCleanPng } from '../scripts/privacy-scan.js';
import { REPO, startBoard, tempDir } from './helpers.js';

const read = (p) => fs.readFileSync(path.join(REPO, p), 'utf8');
const UTF8_FATAL = new TextDecoder('utf-8', { fatal: true });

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
    assert.match(read('docker-compose.yml'), /^name:\s*\$\{COMPOSE_PROJECT_NAME:-openboard\}$/m);
    assert.match(read('docker-compose.yml'), /image: openboard-app:local/);
    assert.match(read('docker-compose.yml'), /name:\s*\$\{BOARD_DB_VOLUME:\?/);
    assert.match(read('bin/board'), /app_image=openboard-app:local/);
  });

  test('the board is only published on 127.0.0.1 and the database not at all', () => {
    const compose = read('docker-compose.yml');
    assert.match(compose, /- "127\.0\.0\.1:\$\{BOARD_PORT:-8080\}:8080"/);
    assert.equal((compose.match(/ports:/g) ?? []).length, 1);
  });

  test('no CJK text outside the page string table, no unexpected binaries, and clean allowlisted PNG icons', () => {
    const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: REPO, encoding: 'utf8' })
      .split('\0').filter(Boolean).filter((f) => fs.existsSync(path.join(REPO, f)));
    const cjk = /[\u3000-\u303f\u3400-\u9fff\uff00-\uffef]/;
    const offenders = [];
    const pngSeen = new Set();
    for (const f of files) {
      const buf = fs.readFileSync(path.join(REPO, f));
      const expectedPng = ALLOW_PNG.get(f);
      if (expectedPng) {
        pngSeen.add(f);
        const pngErr = verifyCleanPng(buf, expectedPng);
        if (pngErr) offenders.push(`${f}: ${pngErr}`);
        continue;
      }
      if (buf.includes(0)) {
        offenders.push(`${f}: unexpected NUL/binary bytes`);
        continue;
      }
      let text;
      try {
        text = UTF8_FATAL.decode(buf);
      } catch {
        offenders.push(`${f}: invalid UTF-8`);
        continue;
      }
      const cjkCheckText = f === 'README.md'
        ? text.replace(/<a href="\.\/README\.zh-CN\.md">\u7b80\u4f53\u4e2d\u6587<\/a>/, '')
        : text;
      if (f !== 'public/i18n.js' && f !== 'README.zh-CN.md' && cjk.test(cjkCheckText)) offenders.push(`${f}: CJK text`);
    }
    assert.deepEqual(offenders, []);
    assert.deepEqual([...pngSeen].sort(), [...ALLOW_PNG.keys()].sort());
  });

  test('verifyCleanPng rejects metadata chunks, corrupted CRC, wrong dimensions, and trailing bytes', () => {
    const clean = fs.readFileSync(path.join(REPO, 'public/icon-180.png'));
    assert.equal(verifyCleanPng(clean, { width: 180, height: 180 }), null);
    assert.match(verifyCleanPng(clean, { width: 192, height: 192 }), /dimensions/);
    assert.match(verifyCleanPng(Buffer.concat([clean, Buffer.from([0x00])]), { width: 180, height: 180 }), /trailing/);
    const badCrc = Buffer.from(clean);
    badCrc[badCrc.length - 1] ^= 0xff;
    assert.match(verifyCleanPng(badCrc, { width: 180, height: 180 }), /CRC/);

    // Construct a synthetically valid tEXt chunk before IEND and assert verifyCleanPng rejects it.
    const iendOffset = clean.length - 12;
    const textType = Buffer.from('tEXt', 'ascii');
    const textData = Buffer.from('Comment\0secret', 'ascii');
    const textLen = Buffer.alloc(4);
    textLen.writeUInt32BE(textData.length, 0);
    // Compute IEEE CRC32 for type + data
    let c = 0xffffffff;
    for (const b of Buffer.concat([textType, textData])) {
      c ^= b;
      for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    }
    const textCrc = Buffer.alloc(4);
    textCrc.writeUInt32BE((c ^ 0xffffffff) >>> 0, 0);
    const tainted = Buffer.concat([clean.subarray(0, iendOffset), textLen, textType, textData, textCrc, clean.subarray(iendOffset)]);
    assert.match(verifyCleanPng(tainted, { width: 180, height: 180 }), /disallowed ancillary/);

    // Assert privacy-scan.js rejects an unexpected NUL-byte file instead of silently skipping it.
    const scratchRepo = tempDir('priv-scan-nul');
    const denyFile = path.join(tempDir('priv-scan-deny'), 'deny.txt');
    fs.writeFileSync(denyFile, 'secret-canary\n', 'utf8');
    execFileSync('git', ['init', '-q'], { cwd: scratchRepo });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: scratchRepo });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: scratchRepo });
    fs.writeFileSync(path.join(scratchRepo, 'smuggle.txt'), Buffer.from('hello\0secret-canary'));
    execFileSync('git', ['add', 'smuggle.txt'], { cwd: scratchRepo });
    execFileSync('git', ['commit', '-q', '-m', 'add'], { cwd: scratchRepo });
    let failed = false;
    try {
      execFileSync(process.execPath, [path.join(REPO, 'scripts/privacy-scan.js'), '--deny-list', denyFile], { cwd: scratchRepo, encoding: 'utf8' });
    } catch (e) {
      failed = true;
      assert.match(e.stdout || '', /BINARY.*smuggle\.txt.*NUL/);
    }
    assert.equal(failed, true);
  });

  test('SYNC_MANIFEST matches all synced assets and the server serves every static asset with strict CSP', async (t) => {
    const manifest = JSON.parse(read('SYNC_MANIFEST.json'));
    assert.equal(manifest.version, 1);
    assert.match(manifest.design_system_commit || '', /^[0-9a-f]{40}$/);
    assert.equal(manifest.assets.length, 10);
    for (const asset of manifest.assets) {
      const buf = fs.readFileSync(path.join(REPO, asset.path));
      assert.equal(buf.length, asset.bytes, `byte size mismatch for ${asset.path}`);
      assert.equal(crypto.createHash('sha256').update(buf).digest('hex'), asset.sha256, `sha256 mismatch for ${asset.path}`);
    }

    const board = await startBoard();
    t.after(() => board.close());
    const routes = [
      ['/wb-body.js', 'text/javascript'],
      ['/wb-tokens.css', 'text/css'],
      ['/design-system/tokens.css', 'text/css'],
      ['/design-system/components.css', 'text/css'],
      ['/design-system/ds.js', 'text/javascript'],
      ['/icon.svg', 'image/svg+xml'],
      ['/icon-180.png', 'image/png'],
      ['/icon-192.png', 'image/png'],
      ['/icon-512.png', 'image/png'],
      ['/manifest.webmanifest', 'application/manifest+json'],
    ];
    for (const [route, typePrefix] of routes) {
      const res = await fetch(`${board.base}${route}`);
      assert.equal(res.status, 200, `${route} expected 200`);
      assert.ok((res.headers.get('content-type') || '').startsWith(typePrefix), `${route} content-type`);
      const csp = res.headers.get('content-security-policy') || '';
      assert.match(csp, /style-src 'self'/);
      assert.doesNotMatch(csp, /unsafe-inline/);
    }

    // HTML shell routes emit a fresh per-request 128-bit style nonce (never script nonce, never unsafe-inline) with no-store.
    const seenNonces = new Set();
    for (const htmlRoute of ['/', '/', '/login']) {
      const res = await fetch(`${board.base}${htmlRoute}`);
      assert.equal(res.status, 200, `${htmlRoute} expected 200`);
      assert.equal(res.headers.get('cache-control'), 'no-store');
      const csp = res.headers.get('content-security-policy') || '';
      assert.doesNotMatch(csp, /unsafe-inline/);
      assert.match(csp, /script-src 'self';/);
      const styleMatch = /style-src 'self' 'nonce-([A-Za-z0-9_-]{22,})'/.exec(csp);
      assert.ok(styleMatch, `${htmlRoute} missing per-request style-src nonce: ${csp}`);
      const nonce = styleMatch[1];
      assert.equal(seenNonces.has(nonce), false, `${htmlRoute} reused CSP nonce`);
      seenNonces.add(nonce);
      const html = await res.text();
      assert.equal(html.includes(`<meta name="csp-nonce" content="${nonce}">`), true, `${htmlRoute} meta nonce mismatch`);
      assert.equal(html.includes('__CSP_NONCE__'), false, `${htmlRoute} leaked raw placeholder`);
    }
  });

  test('THIRD_PARTY_NOTICES.md ships MIT licenses for vendored motion kernel and CSS tokens keep zero hardcoded semantic hexes', () => {
    const notices = read('THIRD_PARTY_NOTICES.md');
    assert.equal(/[^\x09\x0a\x0d\x20-\x7e]/.test(notices), false, 'THIRD_PARTY_NOTICES.md must be pure ASCII');
    assert.doesNotMatch(notices, /workboard/i);
    assert.match(notices, /motion-dom.*15\.0\.3/);
    assert.match(notices, /Copyright \(c\) 2024 Motion B\.V\./);
    assert.match(notices, /number-flow.*0\.6\.2/);
    assert.match(notices, /Copyright \(c\) 2024 Maxwell Barvian/);

    const semanticVarHex = /--(bg|card|sunk|line|ink|muted|accent|accent-text|accent-ink|fill|dot|you|doing|done|stop|late|queued|follow|hold|card-you|tint-done|tint-stop)\s*:\s*[^;]*#[0-9a-f]{3,8}\b/i;
    for (const cssFile of ['public/wb-tokens.css', 'public/style.css']) {
      const stripped = read(cssFile).replace(/\/\*[\s\S]*?\*\//g, '');
      assert.doesNotMatch(stripped, semanticVarHex, `${cssFile} must map semantic tokens from design-system/tokens.css without hardcoded hexes`);
    }
    for (const demoFile of ['public/demo-data.js', 'public/demo-preview.html', 'public/demo-preview.css']) {
      const text = read(demoFile);
      assert.equal(/[^\x09\x0a\x0d\x20-\x7e]/.test(text), false, `${demoFile} must be pure ASCII`);
      assert.doesNotMatch(text, /workboard/i, `${demoFile} must not contain legacy naming`);
    }
  });

  test('every hover rule in style.css requires a fine pointer with hover', () => {
    const css = read('public/style.css').replace(/\/\*[\s\S]*?\*\//g, '');
    const parents = [], unguarded = [];
    for (const [, head, brace] of css.matchAll(/([^{}]*)([{}])/g)) {
      if (brace === '}') { parents.pop(); continue; }
      if (/:hover\b/i.test(head) && !parents.includes('@media (hover: hover) and (pointer: fine)')) unguarded.push(head.trim());
      parents.push(head.trim());
    }
    assert.deepEqual(unguarded, []);
  });

  test('the page has English and Chinese strings with the same keys', async () => {
    const { STRINGS } = await import('../public/i18n.js');
    assert.deepEqual(Object.keys(STRINGS.zh).sort(), Object.keys(STRINGS.en).sort());
  });

  test('verifyCleanPng rejects high-bit chunk type bytes that strip to ASCII', () => {
    const valid = fs.readFileSync(path.join(REPO, 'public/icon-180.png'));
    const forged = Buffer.from(valid);
    forged[12] |= 0x80; // 'I' (0x49) -> 0xC9
    assert.equal(verifyCleanPng(forged), 'non-ASCII PNG chunk type');
  });

  test('install docs never pipe a download into a shell', () => {
    for (const f of ['AGENT_INSTALL.md', 'README.md', 'README.zh-CN.md', 'SKILL.md', 'docs/channels.md']) {
      if (!fs.existsSync(path.join(REPO, f))) continue;
      assert.doesNotMatch(read(f), /(curl|wget)[^\n|]*\|\s*(sudo\s+)?(ba)?sh/);
    }
  });

  test('README local visual assets and links exist and showcase SVGs stay pure ASCII and script-free', () => {
    for (const docFile of ['README.md', 'README.zh-CN.md']) {
      const text = read(docFile);
      assert.doesNotMatch(text, /workboard/i, `${docFile} must not contain legacy workboard naming`);
      const relRefs = new Set();
      for (const m of text.matchAll(/(?:src|srcset|href)=["']([^"']+)["']/g)) {
        const ref = m[1].trim().split('#')[0];
        if (ref && !/^[a-z]+:/i.test(ref)) relRefs.add(ref);
      }
      for (const m of text.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g)) {
        const ref = m[1].trim().split('#')[0];
        if (ref && !/^[a-z]+:/i.test(ref)) relRefs.add(ref);
      }
      const headings = new Set(
        [...text.matchAll(/^#{1,6}\s+(.+)$/gm)].map((m) => m[1].trim().toLowerCase()
          .replace(/[^\p{L}\p{N}\s-]/gu, '')
          .replace(/\s+/g, '-')),
      );
      for (const m of text.matchAll(/href="#([^"]+)"/g)) {
        assert.equal(headings.has(m[1]), true, `${docFile} references missing heading anchor #${m[1]}`);
      }
      assert.ok(relRefs.size >= 12, `expected ${docFile} to reference showcase assets and local docs, found ${relRefs.size}`);
      for (const ref of relRefs) {
        const resolved = path.resolve(REPO, ref);
        assert.ok(resolved.startsWith(`${REPO}${path.sep}`), `${docFile} link escapes repo: ${ref}`);
        assert.equal(fs.existsSync(resolved), true, `${docFile} references missing local path: ${ref}`);
      }
    }

    const svgDir = path.join(REPO, 'docs', 'assets');
    const svgs = fs.readdirSync(svgDir).filter((f) => f.endsWith('.svg')).sort();
    assert.deepEqual(svgs, [
      'architecture-dark.svg',
      'architecture-light.svg',
      'workflow-dark.svg',
      'workflow-light.svg',
    ]);
    for (const f of svgs) {
      const text = fs.readFileSync(path.join(svgDir, f), 'utf8');
      assert.equal(/[^\x09\x0a\x0d\x20-\x7e]/.test(text), false, `${f} must be pure ASCII`);
      assert.match(text, /^<svg\b/);
      assert.doesNotMatch(
        text,
        /<script\b|<foreignObject\b|<image\b|<use\b|\bon[a-z]+\s*=|\b(?:xlink:)?href\s*=|@import|javascript:/i,
        `${f} must not contain scripts, external refs, or event handlers`,
      );
      assert.doesNotMatch(text, /workboard/i, `${f} must not contain legacy workboard naming`);
    }
  });
});
