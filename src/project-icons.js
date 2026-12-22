import fs from 'node:fs';

// A project's icon is one of: a Lucide name ("rocket"), a name with a colour ("rocket:blue"), or a small picture as a
// data URI. Owners pick from the curated names on the page; `board project sync-icons` sends the others.
const { icons, aliases } = JSON.parse(fs.readFileSync(new URL('./lucide-icons.json', import.meta.url), 'utf8'));
export const ICON_COLORS = Object.freeze(['gray', 'red', 'orange', 'amber', 'yellow', 'lime', 'green', 'emerald', 'teal',
  'cyan', 'sky', 'blue', 'indigo', 'violet', 'purple', 'fuchsia', 'pink', 'rose']);
export const MAX_PICTURE_BYTES = 16 * 1024;
const PICTURE = /^data:image\/(?:png|jpeg|gif|webp|x-icon|svg\+xml);base64,([A-Za-z0-9+/]+={0,2})$/;

const own = (record, key) => (typeof key === 'string' && Object.hasOwn(record, key) ? record[key] : undefined);
const drawing = (name) => own(icons, name) ?? own(icons, own(aliases, name));

export function validProjectIcon(value) {
  if (typeof value !== 'string') return false;
  const picture = PICTURE.exec(value);
  if (picture) return Buffer.byteLength(picture[1], 'base64') <= MAX_PICTURE_BYTES;
  const [name, color, ...rest] = value.split(':');
  return Boolean(drawing(name)) && !rest.length && (color === undefined || ICON_COLORS.includes(color));
}

// The page draws /project-icons/<name>.svg#i through <use>, so an icon takes the colour of its row.
export function iconFile(name) {
  const inside = drawing(name);
  return inside && '<svg xmlns="http://www.w3.org/2000/svg"><symbol id="i" viewBox="0 0 24 24" fill="none" stroke="currentColor"'
    + ` stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${inside}</symbol></svg>`;
}
