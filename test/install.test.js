import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import {
  beginEntry, entryBlock, finishEntry, idPattern, insertBlock, mask, newManifest, readManifest, scanForId, step, undoManifest,
  writeStandalone, writeToken,
} from '../src/install.js';
import { tempDir } from './helpers.js';

describe('manifest, marker blocks and undo', () => {
  for (const [name, original] of [
    ['missing file', null],
    ['empty file', ''],
    ['no trailing newline', '# Rules\nBe kind.'],
    ['one trailing newline', '# Rules\nBe kind.\n'],
    ['blank line at the end', '# Rules\nBe kind.\n\n'],
  ]) {
    test(`insert then undo restores the ${name} byte for byte`, () => {
      const home = tempDir('home');
      const file = path.join(tempDir('proj'), 'AGENTS.md');
      if (original !== null) fs.writeFileSync(file, original);
      const manifest = newManifest('agent-x', { BOARD_MACHINE: 'test-machine' });
      const e = beginEntry(home, manifest, { type: 'marker_block', path: file, marker: 'wb-agent:agent-x' });
      finishEntry(home, manifest, e, insertBlock(file, 'agent-x', entryBlock('agent-x', ['hello'])));
      assert.match(fs.readFileSync(file, 'utf8'), /<!-- wb-agent:agent-x begin -->\nhello\n<!-- wb-agent:agent-x end -->\n$/);
      const result = undoManifest(home, readManifest(home, 'agent-x'));
      assert.equal(result.ok, true);
      if (original === null) assert.equal(fs.existsSync(file), false);
      else assert.equal(fs.readFileSync(file, 'utf8'), original);
      assert.equal(readManifest(home, 'agent-x'), null);
    });
  }

  test('a block edited after install is left alone unless forced', () => {
    const home = tempDir('home');
    const file = path.join(tempDir('proj'), 'CLAUDE.md');
    fs.writeFileSync(file, 'mine\n');
    const manifest = newManifest('agent-y');
    const e = beginEntry(home, manifest, { type: 'marker_block', path: file });
    finishEntry(home, manifest, e, insertBlock(file, 'agent-y', entryBlock('agent-y', ['original'])));
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('original', 'edited by hand'));
    const refused = undoManifest(home, readManifest(home, 'agent-y'));
    assert.equal(refused.ok, false);
    assert.match(refused.steps[0].note, /changed since install/);
    assert.ok(readManifest(home, 'agent-y'), 'the manifest stays so the undo can be retried');
    const forced = undoManifest(home, readManifest(home, 'agent-y'), { force: true });
    assert.equal(forced.ok, true);
    assert.equal(fs.readFileSync(file, 'utf8'), 'mine\n');
  });

  test('undo runs in reverse and a pending entry from an interrupted add is still undone', () => {
    const home = tempDir('home');
    const manifest = newManifest('agent-z');
    finishEntry(home, manifest, beginEntry(home, manifest, { type: 'site_agent_row', target: 'agents/agent-z' }));
    const entry = path.join(home, 'agents', 'wb-agent.agent-z.md');
    finishEntry(home, manifest, beginEntry(home, manifest, { type: 'file_created', path: entry }), writeStandalone(entry, 'x'));
    const secret = beginEntry(home, manifest, { type: 'secret_ref', path: path.join(home, 'agents', 'wb-agent.agent-z.token') });
    writeToken(home, 'agent-z', `wba_${'t'.repeat(43)}`);
    assert.equal(secret.status, 'pending');
    const result = undoManifest(home, readManifest(home, 'agent-z'));
    assert.deepEqual(result.steps.map((s) => s.seq), [3, 2, 1]);
    assert.deepEqual(fs.readdirSync(path.join(home, 'agents')), []);
  });

  test('undo never deletes a file outside the paths an install of that id creates', () => {
    const home = tempDir('home');
    const victim = path.join(tempDir('elsewhere'), 'important.txt');
    fs.writeFileSync(victim, 'keep me\n');
    const manifest = newManifest('agent-w');
    manifest.entries.push({ seq: 1, type: 'secret_ref', path: victim, status: 'done' });
    manifest.entries.push({ seq: 2, type: 'file_created', path: victim, sha256: 'x', status: 'done' });
    for (const entry of manifest.entries) {
      const result = undoManifest(home, { ...manifest, entries: [entry] });
      assert.equal(result.ok, false);
      assert.match(result.steps[0].note, /unexpected .* path; not touched/);
    }
    assert.equal(fs.readFileSync(victim, 'utf8'), 'keep me\n');
  });

  test('a step that failed is never undone, so a file that was already there survives', () => {
    const home = tempDir('home');
    fs.mkdirSync(path.join(home, 'agents'), { recursive: true });
    const existing = path.join(home, 'agents', 'wb-agent.agent-v.token');
    fs.writeFileSync(existing, 'not ours\n');
    const manifest = newManifest('agent-v');
    assert.throws(() => step(home, manifest, { type: 'secret_ref', path: existing }, () => writeToken(home, 'agent-v', `wba_${'v'.repeat(43)}`)), /EEXIST/);
    assert.equal(readManifest(home, 'agent-v').entries[0].status, 'failed');
    const result = undoManifest(home, readManifest(home, 'agent-v'));
    assert.equal(result.ok, true);
    assert.equal(result.steps[0].note, 'never written');
    assert.equal(fs.readFileSync(existing, 'utf8'), 'not ours\n');
  });

  test('ids match as whole words only', () => {
    const re = idPattern('codex');
    assert.equal(re.test('agent codex here'), true);
    assert.equal(re.test('wb-agent:codex'), true);
    assert.equal(re.test('wb-agent.codex.token'), true);
    assert.equal(re.test('codex-worker-main'), false);
    assert.equal(re.test('mycodex'), false);
  });

  test('residue reports distinguish an ordinary mention from an install marker without printing either line', () => {
    const file = path.join(tempDir('scan'), 'notes.md');
    fs.writeFileSync(file, 'private sample for winter\n<!-- wb-agent:winter begin -->\n{"wb_hook_id":"wb-hook:winter"}\n');
    const hits = scanForId([file], 'winter');
    assert.deepEqual(hits, [
      { path: file, line: 1, why: 'name match only' },
      { path: file, line: 2, why: 'installation marker' },
      { path: file, line: 3, why: 'installation marker' },
    ]);
  });

  test('the residue scan finds names and lines, and never shows a token', () => {
    const dir = tempDir('scan');
    const token = `wba_${'s'.repeat(43)}`;
    fs.writeFileSync(path.join(dir, 'notes.md'), `line one\nagent-q uses ${token}\n`);
    fs.writeFileSync(path.join(dir, 'wb-agent.agent-q.token'), `${token}\n`);
    const hits = scanForId([dir], 'agent-q');
    assert.equal(hits.length, 2);
    assert.ok(hits.every((h) => !JSON.stringify(h).includes(token)));
    assert.equal(mask(`Bearer ${token}`), 'Bearer ****');
  });
});
