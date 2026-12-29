import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { ALLOW_PNG, verifyCleanPng } from '../scripts/privacy-scan.js';
import { REPO } from './helpers.js';

const GUIDE_DOCS = [
  'docs/README.md',
  'docs/architecture.md',
  'ROADMAP.md',
];

const SHOWCASE_PNGS = [
  'docs/assets/hero-light.png',
  'docs/assets/hero-dark.png',
  'docs/assets/features-light.png',
  'docs/assets/features-dark.png',
  'docs/assets/hero-light.zh-CN.png',
  'docs/assets/hero-dark.zh-CN.png',
  'docs/assets/features-light.zh-CN.png',
  'docs/assets/features-dark.zh-CN.png',
];

function collectRelativeRefs(text) {
  const refs = new Set();
  for (const m of text.matchAll(/(?:src|srcset|href)=["']([^"']+)["']/g)) {
    const ref = m[1].trim().split('#')[0];
    if (ref && !/^[a-z]+:/i.test(ref)) refs.add(ref);
  }
  for (const m of text.matchAll(/!?\[[^\]]*\]\(([^)\s]+)(?:\s+["'][^"']*["'])?\)/g)) {
    const ref = m[1].trim().split('#')[0];
    if (ref && !/^[a-z]+:/i.test(ref)) refs.add(ref);
  }
  return refs;
}

describe('project guide docs and showcase PNGs', () => {
  test('docs/README.md, docs/architecture.md, and ROADMAP.md are pure ASCII, clean, and all relative links resolve', () => {
    for (const rel of GUIDE_DOCS) {
      const full = path.join(REPO, rel);
      assert.equal(fs.existsSync(full), true, `missing ${rel}`);
      const text = fs.readFileSync(full, 'utf8');
      assert.equal(/[^\x09\x0a\x0d\x20-\x7e]/.test(text), false, `${rel} must be pure ASCII`);
      assert.equal(/workboard/i.test(text), false, `${rel} must not contain legacy naming`);
      assert.equal(/(?:curl|wget)[^\n|]*\|\s*(?:sudo\s+)?(?:ba|z)?sh\b/i.test(text), false, `${rel} must not pipe remote download into shell`);
      assert.equal(/\/Users\/|\/home\/[a-z0-9_-]+\//i.test(text), false, `${rel} must not contain personal filesystem paths`);

      const refs = collectRelativeRefs(text);
      assert.ok(refs.size > 0, `${rel} should link to repository docs`);
      for (const ref of refs) {
        const resolved = path.resolve(path.dirname(full), ref);
        assert.ok(resolved.startsWith(`${REPO}${path.sep}`), `${rel} link escapes repo: ${ref}`);
        assert.equal(fs.existsSync(resolved), true, `${rel} references missing path: ${ref}`);
      }
    }

    const docsIndex = fs.readFileSync(path.join(REPO, 'docs/README.md'), 'utf8');
    assert.match(docsIndex, /customization\.md/);
    assert.match(docsIndex, /upgrading\.md/);

    const arch = fs.readFileSync(path.join(REPO, 'docs/architecture.md'), 'utf8');
    assert.match(arch, /SYNC_MANIFEST\.json/);
    assert.match(arch, /write_base/);
    assert.match(arch, /TRADEMARK\.md/);
    assert.match(arch, /src\/agent-presets\.js/);
    assert.match(arch, /src\/settings\.js/);

    const roadmap = fs.readFileSync(path.join(REPO, 'ROADMAP.md'), 'utf8');
    assert.match(roadmap, /\[Shipped\]/);
    assert.match(roadmap, /\[Out of scope\]/);
  });

  test('the hero and feature showcase PNGs of both languages are clean and match managed dimensions', () => {
    for (const rel of SHOWCASE_PNGS) {
      const expected = ALLOW_PNG.get(rel);
      assert.ok(expected, `missing ALLOW_PNG entry for ${rel}`);
      const buf = fs.readFileSync(path.join(REPO, rel));
      assert.equal(verifyCleanPng(buf, expected), null, `${rel} must pass verifyCleanPng`);
    }
  });
});
