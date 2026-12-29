// The owner's own settings: custom/settings.json beside the board's data, never in this repository. It changes how the
// page looks and reads, and holds the owner's agent presets (src/agent-presets.js, command line only): no field runs
// code, names another file or an address, or grants anything. docs/customization.md lists the fields. Check a file with:
// node src/settings.js <path to settings.json>
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { iconFile, validProjectIcon } from './project-icons.js';
import { containsBoardSecret } from './secrets.js';

export const SETTINGS_FILE = 'settings.json';
const MAX_FILE_BYTES = 128 * 1024;
const MAX_PICTURE_BYTES = 64 * 1024;
const MAX_NAME = 40;
const MAX_PROBLEMS = 20;
const LANGUAGES = ['en', 'zh'];
const MODES = ['auto', 'light', 'dark'];
const STATUSES = ['you', 'todo', 'doing', 'queued', 'waiting', 'stopped', 'done'];
const ALERTS = ['you', 'look', 'stopped'];
// The sections of the board in the order the page shows them, and the key of each heading in public/i18n.js.
export const SECTION_TITLES = Object.freeze({
  you: 'secYou',
  look: 'secLook',
  stopped: 'secStopped',
  todos: 'secTodos',
  doing: 'secDoing',
  queued: 'secQueued',
  waiting: 'secWaiting',
  todo: 'secTodo',
  tasks: 'openTasks',
  'done-hour': 'secDoneHour',
  'done-today': 'secDoneToday',
  'done-before': 'secDoneBefore',
});
const SECTIONS = Object.keys(SECTION_TITLES);
const PICTURE = /^data:(image\/(?:png|jpeg|webp|svg\+xml));base64,([A-Za-z0-9+/]+={0,2})$/;

// The folder that holds settings.json: BOARD_CUSTOM_DIR, else "custom" in the board's data folder. Null when neither is known.
export function customDir(env) {
  const named = env.BOARD_CUSTOM_DIR?.trim();
  if (named) {
    if (!path.isAbsolute(named)) throw new Error('BOARD_CUSTOM_DIR must be an absolute path');
    return path.normalize(named);
  }
  const home = env.BOARD_HOME || (env.BOARD_LOCAL_ENV && path.dirname(path.resolve(env.BOARD_LOCAL_ENV)));
  return home ? path.join(path.resolve(home), 'custom') : null;
}

// ---- Colour. One accent is given; the shades that carry text are moved towards black or white until they can be read.
const channels = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const mix = (from, to, part) => `#${channels(from).map((c, i) => Math.round(c + (channels(to)[i] - c) * part).toString(16).padStart(2, '0')).join('')}`;
const luminance = (hex) => channels(hex).map((c) => c / 255)
  .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
export function contrast(a, b) {
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}
function readable(hex, towards, ground, ratio) {
  let shade = hex;
  for (let i = 1; i <= 50 && contrast(shade, ground) < ratio; i += 1) shade = mix(hex, towards, i / 50);
  return shade;
}

const LIGHT_GROUND = '#f2f2f7'; // the page; cards are white
const DARK_GROUND = '#2c2c2e'; // the lightest dark surface
// Text also stands on a wash of its own colour (12% in light, 20% in dark). WCAG: 4.5 for text, 3 for shapes and rings.
export function shades(accent) {
  const hex = accent.length === 4 ? `#${[...accent.slice(1)].map((c) => c + c).join('')}` : accent;
  const fill = readable(hex.toLowerCase(), '#000000', LIGHT_GROUND, 3);
  const fillDark = readable(hex.toLowerCase(), '#ffffff', DARK_GROUND, 3);
  return {
    fill,
    text: readable(fill, '#000000', mix(LIGHT_GROUND, fill, 0.12), 4.5),
    'fill-dark': fillDark,
    'text-dark': readable(fillDark, '#ffffff', mix(DARK_GROUND, fillDark, 0.2), 4.5),
  };
}

// ---- Fields. Each check returns the value to keep, or throws the reason. A reason never repeats the value.
const refuse = (why) => { throw new Error(why); };
const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const oneOf = (list) => (value) => (list.includes(value) ? value : refuse(`must be one of: ${list.join(', ')}`));

export function textLine(value, max = MAX_NAME) {
  const kept = typeof value === 'string' ? value.trim() : '';
  if (!kept || [...kept].length > max) refuse(`must be text of 1 to ${max} characters`);
  // Control characters, line separators and marks that turn the reading direction around.
  if (/[\p{Cc}\u2028-\u202e\u2066-\u2069]/u.test(kept)) refuse('must be one line of plain text');
  return kept;
}

function icon(value) {
  const picture = typeof value === 'string' && PICTURE.exec(value);
  if (picture) {
    const body = Buffer.from(picture[2], 'base64');
    if (body.length > MAX_PICTURE_BYTES) refuse('is a picture over 64 KB');
    const matches = {
      'image/png': () => body.length >= 33 && body.toString('hex', 0, 16) === '89504e470d0a1a0a0000000d49484452'
        && body.readUInt32BE(16) && body.readUInt32BE(20) && body.subarray(-8, -4).toString('ascii') === 'IEND',
      'image/jpeg': () => body.toString('hex', 0, 3) === 'ffd8ff' && body.subarray(-2).toString('hex') === 'ffd9',
      'image/webp': () => body.toString('ascii', 0, 4) === 'RIFF' && body.toString('ascii', 8, 15) === 'WEBPVP8',
      'image/svg+xml': () => {
        // Check the root element without interpreting the XML prologue or resolving declarations.
        const source = body.toString('utf8').replace(/<!--[\s\S]*?-->/g, '').trimStart();
        return /^(?:<\?xml\s[^>]*\?>\s*)?(?:<!DOCTYPE\s+svg\b[^>]*>\s*)?<svg[\s/>]/.test(source);
      },
    };
    if (!matches[picture[1]]()) refuse('must match its image type');
    return { type: picture[1], body };
  }
  if (typeof value !== 'string' || !/^[a-z0-9-]+$/.test(value) || !validProjectIcon(value)) {
    refuse('must be a Lucide icon name such as "rocket", or a png, jpeg, webp or svg picture as a data:image/...;base64 text');
  }
  return { drawn: value };
}

function timezone(value) {
  try {
    if (typeof value === 'string' && value) return new Intl.DateTimeFormat('en', { timeZone: value }) && value;
  } catch { /* refused below */ }
  return refuse('must be an IANA time zone such as Europe/Berlin');
}

// How long an owner reply may stay unfetched before its card says so. The floor is above the longest undo window.
function reminderSeconds(value) {
  return Number.isInteger(value) && value >= 30 && value <= 86400 ? value : refuse('must be a whole number from 30 to 86400');
}

// Returns {settings, problems}: what may be used, and [{path, why}] for what was skipped. Never throws on content.
export function parseSettings(raw) {
  const problems = [];
  const skip = (where, why) => { if (problems.length < MAX_PROBLEMS) problems.push({ path: where, why }); };
  if (!isObject(raw)) return { settings: null, problems: [{ path: SETTINGS_FILE, why: 'must hold one JSON object: { ... }' }] };

  const words = {};
  const say = (lang, key, value) => { (words[lang] ??= {})[key] = value; };
  const field = (where, check, value) => {
    try {
      return check(value);
    } catch (e) {
      skip(where, e.message);
      return undefined;
    }
  };
  // Runs `known[key](value, path)` for each key of an object and names the keys nobody knows.
  const each = (value, where, known) => {
    if (!isObject(value)) return skip(where, 'must be an object: { ... }');
    for (const [key, inner] of Object.entries(value)) {
      const at = `${where ? `${where}.` : ''}${/^[\w-]{1,40}$/.test(key) ? key : '(other)'}`;
      if (Object.hasOwn(known, key)) known[key](inner, at);
      else skip(at, 'is not a setting');
    }
  };
  const list = (allowed) => (value, at) => {
    if (!Array.isArray(value)) return void skip(at, 'must be a list: [ ... ]');
    if (value.some((item) => !allowed.includes(item)) || new Set(value).size !== value.length) {
      skip(at, `may name each of these once: ${allowed.join(', ')}`);
    }
    return [...new Set(value.filter((item) => allowed.includes(item)))];
  };
  // A label is one text for every language, or {"en": ..., "zh": ...}. `keep` gets each language's text.
  const label = (keep) => (value, at) => {
    if (!isObject(value)) {
      const said = field(at, textLine, value);
      if (said) for (const lang of LANGUAGES) keep(lang, said);
      return;
    }
    each(value, at, Object.fromEntries(LANGUAGES.map((lang) => [lang, (inner, where) => {
      const said = field(where, textLine, inner);
      if (said) keep(lang, said);
    }])));
  };

  const settings = {};
  const headings = {};
  const set = (key, check) => (value, at) => {
    const kept = field(at, check, value);
    if (kept !== undefined) settings[key] = kept;
  };
  const setList = (key, allowed) => (value, at) => {
    const kept = list(allowed)(value, at);
    if (kept && (kept.length || value.length === 0)) settings[key] = kept;
  };
  each(raw, '', {
    name(value, at) {
      const said = field(at, textLine, value);
      if (!said) return;
      settings.name = said;
      for (const lang of LANGUAGES) for (const key of ['title', 'actor_system']) say(lang, key, said);
    },
    icon: set('icon', icon),
    language: set('language', oneOf(LANGUAGES)),
    replyReminderSeconds: set('replyReminderSeconds', reminderSeconds),
    timezone: set('timezone', timezone),
    theme: (value, at) => each(value, at, {
      mode: set('mode', oneOf(MODES)),
      accent: set('accent', (hex) => (/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(hex) ? shades(hex) : refuse('must be a colour such as #7c3aed'))),
    }),
    sections: (value, at) => each(value, at, {
      order: setList('order', SECTIONS),
      hidden: setList('hidden', SECTIONS),
      names: (names, where) => each(names, where, Object.fromEntries(SECTIONS.map((id) => [id,
        label((lang, said) => { headings[`${lang} ${id}`] = said; })]))),
    }),
    statuses: (value, at) => each(value, at, Object.fromEntries(STATUSES.map((status) => [status, label((lang, said) => {
      say(lang, `state_${status}`, said);
      if (SECTION_TITLES[status]) say(lang, SECTION_TITLES[status], said); // its section reads the same unless named below
    })]))),
    notifications: (value, at) => each(value, at, { events: setList('notify', ALERTS) }),
    presets() { /* agent presets belong to the command line; the server and the page never see them */ },
  });
  for (const [key, said] of Object.entries(headings)) {
    const [lang, id] = key.split(' ');
    say(lang, SECTION_TITLES[id], said);
  }
  if (Object.keys(words).length) settings.words = words;
  if (settings.icon?.drawn) settings.icon = drawnIcon(settings.icon.drawn, settings.accent?.text);
  return { settings, problems };
}

// A Lucide drawing in white on a square of the accent.
function drawnIcon(name, ground = '#0055c4') {
  const symbol = /<symbol.*<\/symbol>/s.exec(iconFile(name))[0];
  return {
    type: 'image/svg+xml',
    body: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><rect width="120" height="120" fill="${ground}"/>`
      + `${symbol}<use href="#i" x="28" y="28" width="64" height="64" color="#ffffff"/></svg>`),
  };
}

// The JSON in one settings.json: {raw}, or {problem} saying why the file cannot be used. No file gives {}.
export function readSettingsJson(file, { adminKey = null } = {}) {
  const bad = (problem) => ({ problem });
  let fd;
  try {
    // Never through a link, and never waiting on a pipe.
    fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    return bad(e.code === 'ELOOP' ? 'must be a regular file, not a link' : `cannot be read (${e.code})`);
  }
  let source;
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) return bad('must be a regular file');
    if (st.size > MAX_FILE_BYTES) return bad('is over 128 KB');
    source = fs.readFileSync(fd, 'utf8').replace(/^\uFEFF/, '');
  } catch (e) {
    return bad(`cannot be read (${e.code})`);
  } finally {
    fs.closeSync(fd);
  }
  if (containsBoardSecret(source, adminKey)) return bad('contains a board secret (a token or the admin key); take it out');
  try {
    return { raw: JSON.parse(source) };
  } catch {
    return bad('is not valid JSON');
  }
}

// Reads one settings.json. No file is no settings; a file that cannot be used gives settings: null.
export function readSettings(file, { adminKey = null } = {}) {
  const { raw, problem } = readSettingsJson(file, { adminKey });
  if (problem) return { settings: null, problems: [{ path: SETTINGS_FILE, why: problem }] };
  return raw === undefined ? { settings: {}, problems: [] } : parseSettings(raw);
}

// The settings as they are now, for a running server: read again when the file changes, so saving it is enough. A save
// that cannot be read keeps the last good settings. Returns a function giving {settings, look, icon, problems}, the same
// object until something changes. `look` is what the page may show before sign-in.
export function watchSettings(dir, { adminKey = null, log = () => {} } = {}) {
  const file = dir && path.join(dir, SETTINGS_FILE);
  let stamp = 'ENOENT';
  let current = { settings: {}, look: null, icon: null, problems: [] };
  return () => {
    if (!file) return current;
    let now;
    try {
      const st = fs.lstatSync(file, { bigint: true });
      now = `${st.ino} ${st.size} ${st.mtimeNs} ${st.ctimeNs}`;
    } catch (e) {
      now = e.code;
    }
    if (now === stamp) return current;
    stamp = now;
    const { settings, problems } = readSettings(file, { adminKey });
    for (const { path: at, why } of problems) log(`settings: ${at} ${why}; skipped (${file})`);
    current = settings ? { ...forPage(settings), problems } : { ...current, problems };
    return current;
  };
}

function forPage(settings) {
  const { icon: picture, name, words, accent, mode, language } = settings;
  const icon = picture && { ...picture, hash: crypto.createHash('sha256').update(picture.type).update(picture.body).digest('hex').slice(0, 12) };
  const href = icon && `/board-icon?v=${icon.hash}`;
  const title = name && Object.fromEntries(LANGUAGES.map((lang) => [lang, { title: name, actor_system: name }]));
  const look = JSON.parse(JSON.stringify({ words: title, icon: href, accent, mode, language }));
  return { settings: { ...settings, icon: href, words }, look: Object.keys(look).length ? look : null, icon: icon ?? null };
}

// What the signed-in owner's page gets: named fields only, so nothing added to the file later slips through.
export function ownerSettings({ settings, problems }) {
  const { words, icon, accent, order, hidden, notify } = settings;
  return { words, icon, accent, order, hidden, notify, problems: problems.length ? problems.map((p) => p.path) : undefined };
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const file = process.argv[2];
  if (!file || process.argv.length > 3) {
    process.stderr.write('usage: node src/settings.js <path to settings.json>\n');
    process.exit(2);
  }
  // Imported here, not at the top: the presets module imports this one.
  import('./agent-presets.js').then(({ presetProblems }) => {
    const { raw } = readSettingsJson(file);
    const problems = fs.existsSync(file) ? [...readSettings(file).problems, ...presetProblems(raw)]
      : [{ path: file, why: 'does not exist' }];
    process.stdout.write(problems.length ? problems.map((p) => `${p.path}: ${p.why}\n`).join('') : `ok: ${file}\n`);
    process.exit(problems.length ? 1 : 0);
  });
}
