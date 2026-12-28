// Agent presets for `board agent add` and `board join`: the built-in ones, and the owner's own under "presets" in
// custom/settings.json. A preset only supplies defaults for the agent being added. It can never grant projects or
// actions, choose where a file is written, or run anything; a preset with any other field is refused as a whole.
import fs from 'node:fs';
import path from 'node:path';
import { KIND } from './agents.js';
import { idPattern } from './install.js';
import { SETTINGS_FILE, customDir, readSettingsJson, textLine } from './settings.js';

export const PRESETS = Object.freeze({
  'claude-code': Object.freeze({ kind: 'claude-code', entry: './CLAUDE.md', hookFormat: 'json' }),
  codex: Object.freeze({ kind: 'codex', entry: './AGENTS.md', hookFormat: 'toml' }),
  cursor: Object.freeze({ kind: 'cursor', entry: './.cursor/rules/openboard.mdc', hookFormat: 'json' }),
  'gemini-cli': Object.freeze({ kind: 'gemini-cli', entry: './GEMINI.md', hookFormat: 'json' }),
  t3: Object.freeze({ kind: 't3', entry: './AGENTS.md', hookFormat: 'json' }),
  openbot: Object.freeze({ kind: 'openbot', entry: null, hookFormat: 'json' }),
  generic: Object.freeze({ kind: 'other', entry: null, hookFormat: 'json' }),
});

const NAME = /^[a-z][a-z0-9-]{0,39}$/;
const MAX_LINES = 10;
const MAX_LINE = 200;
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const refuse = (why) => { throw new Error(why); };
// A name from the file is printed only when it is a plain word.
const shown = (key) => (/^[\w-]{1,40}$/.test(key) ? key : '(other)');

const FIELDS = {
  base: (value) => (typeof value === 'string' && Object.hasOwn(PRESETS, value) ? value
    : refuse(`must be one of: ${Object.keys(PRESETS).join(', ')}`)),
  kind: (value) => (typeof value === 'string' && KIND.test(value) ? value
    : refuse('must be a short lowercase word such as codex or aider')),
  label(value) {
    const kept = textLine(value);
    return kept.length <= 40 ? kept : refuse('must be text of 1 to 40 characters');
  },
  instructions(value) {
    if (!Array.isArray(value) || !value.length || value.length > MAX_LINES) refuse(`must be a list of 1 to ${MAX_LINES} lines`);
    return value.map((line) => {
      const kept = textLine(line, MAX_LINE);
      // The comment marks fence the block that "agent remove" takes out again.
      return /<!--|-->/.test(kept) ? refuse('must not hold HTML comment marks') : kept;
    });
  },
};

// One entry under "presets": {preset, problems}. `preset` is null when anything at all is wrong with it.
function parsePreset(name, value) {
  const at = `presets.${NAME.test(name) ? name : '(other)'}`;
  const bad = (why) => ({ preset: null, problems: [{ path: at, why }] });
  if (!NAME.test(name)) return bad('must be named with lowercase letters, digits and dashes, starting with a letter');
  if (Object.hasOwn(PRESETS, name)) return bad('is a built-in preset name; choose another');
  if (!isObject(value)) return bad('must be an object: { ... }');
  const kept = {};
  const problems = [];
  for (const [key, inner] of Object.entries(value)) {
    try {
      if (!Object.hasOwn(FIELDS, key)) refuse('is not a preset field');
      kept[key] = FIELDS[key](inner);
    } catch (e) {
      problems.push({ path: `${at}.${shown(key)}`, why: e.message });
    }
  }
  if (problems.length) return { preset: null, problems };
  const base = PRESETS[kept.base ?? 'generic'];
  return {
    // No entry: an own preset never writes into a project file unless --entry names one.
    preset: { kind: kept.kind ?? base.kind, entry: null, hookFormat: base.hookFormat, label: kept.label, instructions: kept.instructions },
    problems,
  };
}

// Everything wrong under "presets", for the settings check.
export function presetProblems(raw) {
  if (!isObject(raw) || raw.presets === undefined) return [];
  if (!isObject(raw.presets)) return [{ path: 'presets', why: 'must be an object: { ... }' }];
  return Object.entries(raw.presets).flatMap(([name, value]) => parsePreset(name, value).problems);
}

// The owner's preset of this name, read from the folder the board itself uses (`env` is what the board runs with).
// Throws what stops it from being used; no reason repeats a value from the file.
export function ownPreset(env, name, adminKey = null) {
  const file = path.join(customDir(env), SETTINGS_FILE);
  const { raw, problem } = readSettingsJson(file, { adminKey });
  if (problem) throw new Error(`${file} ${problem}`);
  const presets = raw?.presets ?? {};
  if (!isObject(presets)) throw new Error(`presets must be an object: { ... } (${file})`);
  if (!Object.hasOwn(presets, name) || Object.hasOwn(PRESETS, name)) {
    const names = [...Object.keys(PRESETS), ...Object.keys(presets).filter((n) => NAME.test(n) && !Object.hasOwn(PRESETS, n))];
    throw new Error(`--preset must be one of: ${names.join(', ')} (your own go under "presets" in ${file})`);
  }
  const { preset, problems } = parsePreset(name, presets[name]);
  if (!preset) throw new Error(`${problems.map((p) => `${p.path} ${p.why}`).join('; ')} (${file})`);
  return preset;
}

// The owner's settings file, when all it says about `id` is inside a usable preset of that name, else null. That is a
// setting the owner keeps, not something an install left behind. Any doubt gives null, so the file is reported.
export function presetOnlyFile(env, id, adminKey = null) {
  try {
    const file = path.join(customDir(env), SETTINGS_FILE);
    const presets = readSettingsJson(file, { adminKey }).raw?.presets;
    if (!isObject(presets) || !Object.hasOwn(presets, id) || !parsePreset(id, presets[id]).preset) return null;
    const mentions = (text) => text.match(new RegExp(idPattern(id), 'g'))?.length ?? 0;
    return mentions(fs.readFileSync(file, 'utf8')) <= mentions(JSON.stringify({ [id]: presets[id] })) ? file : null;
  } catch {
    return null;
  }
}
