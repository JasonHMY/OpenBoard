import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { MAX_PICTURE_BYTES, ICON_COLORS } from './project-icons.js';

// Reads the icons T3 Code shows for its projects from its local database, read-only. T3 Code has no public interface for
// them, so any layout this does not know is an error and leaves the board as it is.
export const t3DatabasePath = (home = os.homedir()) => path.join(home, '.t3', 'userdata', 'statev2.sqlite');

const TYPES = { '.png': 'png', '.jpg': 'jpeg', '.jpeg': 'jpeg', '.gif': 'gif', '.webp': 'webp', '.ico': 'x-icon', '.svg': 'svg+xml' };
// Where T3 Code looks by itself when a project has no icon of its own.
const FOUND = ['', 'public/', 'web/public/', 'app/', 'src/', 'src/app/', 'assets/', 'static/']
  .flatMap((dir) => ['favicon.svg', 'favicon.ico', 'favicon.png', 'icon.svg', 'icon.png', 'icon.ico'].map((name) => dir + name))
  .filter((name) => !/^icon\./.test(name));

// Skips the XML declaration, comments and doctype in one pass, then expects <svg.
function startsAsSvg(text) {
  let at = 0;
  for (;;) {
    while (at < text.length && !text[at].trim()) at += 1;
    const end = text.startsWith('<!--', at) ? '-->' : /^<(?:\?|!doctype)/i.test(text.slice(at, at + 9)) ? '>' : null;
    if (!end) return /^<svg[\s>]/i.test(text.slice(at, at + 5));
    const to = text.indexOf(end, at + 2);
    if (to < 0) return false;
    at = to + end.length;
  }
}

// What a picture of each type starts with, so nothing but a picture is ever sent.
const STARTS = {
  png: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  jpeg: (b) => b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  gif: (b) => /^GIF8[79]a$/.test(b.toString('latin1', 0, 6)),
  webp: (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP',
  'x-icon': (b) => b.subarray(0, 4).equals(Buffer.from([0, 0, 1, 0])),
  'svg+xml': (b) => startsAsSvg(b.toString('utf8')),
};

// The project's folder may be a repository someone else wrote: a link in it must not lead to a file outside.
function picture(root, name) {
  let file;
  try { file = fs.realpathSync(path.resolve(root, name)); } catch { return null; }
  const type = file.startsWith(root + path.sep) && TYPES[path.extname(file).toLowerCase()];
  if (!type) return null;
  const fd = fs.openSync(file, 'r');
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile()) return null;
    if (info.size > MAX_PICTURE_BYTES) return { tooLarge: info.size };
    const body = fs.readFileSync(fd);
    return STARTS[type](body) ? { icon: `data:image/${type};base64,${body.toString('base64')}` } : null;
  } finally {
    fs.closeSync(fd);
  }
}

function projectPicture(folder, favicon) {
  if (typeof folder !== 'string' || !path.isAbsolute(folder)) return null;
  let root;
  try { root = fs.realpathSync(folder); } catch { return null; }
  if (root === fs.realpathSync(os.homedir())) return null;
  for (const name of favicon ? [favicon] : FOUND) {
    const found = picture(root, name);
    if (found) return found;
  }
  return null;
}

// [{ title, icon } or { title, tooLarge }] for every T3 Code project that shows an icon of its own
export function readT3Icons(file = t3DatabasePath()) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    const rows = db.prepare(`select title, workspace_root, project_icon_json, favicon_path from projection_projects
      where deleted_at is null and archived_at is null order by updated_at, project_id`).all();
    return rows.flatMap((row) => {
      if (typeof row.title !== 'string' || !row.title.trim()) return [];
      let chosen = null;
      try { chosen = JSON.parse(row.project_icon_json ?? 'null'); } catch {}
      const look = typeof chosen?.name === 'string'
        ? { icon: ICON_COLORS.includes(chosen.color) ? `${chosen.name}:${chosen.color}` : chosen.name }
        : projectPicture(row.workspace_root, row.favicon_path);
      return look ? [{ title: row.title.trim(), ...look }] : [];
    });
  } finally {
    db.close();
  }
}

const plain = (name) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '');

// Pairs each board project with the T3 Code project of the same name (its name or its display name).
export function matchT3Icons(projects, found) {
  const byName = new Map(found.map((row) => [plain(row.title), row]));
  return projects.flatMap((project) => {
    const row = byName.get(plain(project.name)) ?? (project.display_name && byName.get(plain(project.display_name)));
    return row ? [{ ...row, project }] : [];
  });
}
