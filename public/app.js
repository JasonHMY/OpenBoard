import {
  asyncPill, autoHeight, closeMenu, closeSheet, drawer, flip, glide, growPanel, keepAnchor, morphTray, numberFlow, openSheet, toastStack,
} from './design-system/ds.js';
import { createDemoStore } from './demo-data.js';
import { BODY_PATTERNS, BODY_TAG_CLASS, dayIn, formatWhen, STRINGS } from './i18n.js';
import { createRichBodyRenderer, escHtml, hydrateInteractiveBlocks, hydrateMeters, splitLinks } from './wb-body.js';

// OpenBoard owner page. Untrusted card/question text is rendered via DOM textContent
// or through wb-body.js's strictly escaped block renderer (zero inline styles for strict CSP).

const APP_VERSION = document.querySelector('meta[name="ob-app-version"]')?.content;
const cardUiState = new Map();
const STATIC_DEMO = document.querySelector('meta[name="openboard-static-demo"]')?.content === '1';
const IS_DEMO = STATIC_DEMO || location.pathname === '/demo';
const DEMO_PREVIEW_PATH = '/demo-preview.html';
const ALL_PROJECT = '__all__';
const THEMES = ['auto', 'light', 'dark'];
const MAX_PENDING_UNDOS = 3;
const CSP_NONCE = document.querySelector('meta[name="csp-nonce"]')?.getAttribute('content') || undefined;
let demoStore = IS_DEMO ? createDemoStore() : null;

// Sections that ask nothing of the owner fold away, and this browser remembers which. Older finished cards start folded.
const CARD_WORDS = new Set(['you', 'todo', 'doing', 'queued', 'waiting', 'stopped', 'done']);
// The board's sections in their usual order; the owner's settings may put some first or away.
const SECTION_IDS = ['you', 'look', 'stopped', 'todos', 'doing', 'queued', 'waiting', 'todo', 'tasks', 'done-hour', 'done-today', 'done-before'];
const FOLDABLE = ['doing', 'queued', 'waiting', 'todo', 'done-hour', 'done-today', 'done-before'];
const sectionOpen = (section) => ui.folds[section] ?? !['done-today', 'done-before'].includes(section);

// The owner's own settings (docs/customization.md). The page carries what may be seen before sign-in; the rest comes with
// the board and is gone after signing out. What this browser remembers wins over their language and appearance.
// With neither, the page speaks Chinese to a Chinese browser and English to any other.
const LOOK = JSON.parse((!IS_DEMO && document.querySelector('meta[name="ob-look"]')?.content) || '{}');
const own = () => ui.data?.settings ?? LOOK;

const ui = {
  lang: LOOK.language ?? (/^zh/i.test(navigator.language) ? 'zh' : 'en'),
  theme: LOOK.mode ?? 'auto',
  view: 'board', // 'board' | 'questions' | 'agents' | 'activity' | 'speed'
  project: ALL_PROJECT,
  sideFolded: false,
  othersOpen: false,
  folds: {},
  hiddenOpen: false,
  openCards: new Set(),
  drafts: new Map(),
  taskPagesLoaded: 1,
  openTasks: [],
  data: null,
  audit: [],
  auditDone: false,
  speed: null,
  speedPeriod: 'week',
  speedFailed: false,
  error: null,
  dirtyWhileTyping: false,
  dirtyWhileSelecting: false,
  dirtyWhileAiming: false,
};

try {
  if (IS_DEMO) {
    const savedLang = localStorage.getItem('wb-demo-lang');
    if (savedLang && STRINGS[savedLang]) ui.lang = savedLang;
    const savedTheme = localStorage.getItem('wb-demo-theme');
    if (savedTheme && THEMES.includes(savedTheme)) ui.theme = savedTheme;
  } else {
    const savedLang = localStorage.getItem('wb-lang');
    if (savedLang && STRINGS[savedLang]) ui.lang = savedLang;
    const savedTheme = localStorage.getItem('wb-theme');
    if (savedTheme && THEMES.includes(savedTheme)) ui.theme = savedTheme;
    const savedView = localStorage.getItem('wb-tab');
    if (savedView && ['board', 'questions', 'agents', 'activity', 'speed'].includes(savedView)) ui.view = savedView;
    const savedProj = localStorage.getItem('wb-project');
    if (savedProj) ui.project = savedProj;
    if (localStorage.getItem('wb-side-folded') === '1') ui.sideFolded = true;
    const savedFolds = JSON.parse(localStorage.getItem('wb-folds') ?? 'null');
    for (const section of FOLDABLE) if (typeof savedFolds?.[section] === 'boolean') ui.folds[section] = savedFolds[section];
  }
} catch { /* storage may be blocked; defaults apply */ }

function loadSavedDrafts() {
  if (IS_DEMO) return;
  try {
    const raw = sessionStorage.getItem('wb-reply-drafts');
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      for (const [k, v] of Object.entries(parsed)) {
        if (typeof v === 'string' && v) ui.drafts.set(k, v);
      }
    }
  } catch { /* ignore */ }
}

// Replies to independent questions whose answer this tab has not heard yet: the question, and a random mark that went
// with the press. Never the words. A card's own question needs none of this, since the card carries its Undo.
const PRESS_KEY = 'wb-reply-presses';
const PRESS_KEPT_MS = 60_000; // well past the longest undo hold
const presses = new Map();
function loadPresses() {
  if (IS_DEMO) return;
  try {
    for (const [qKey, press] of JSON.parse(sessionStorage.getItem(PRESS_KEY) ?? '[]')) presses.set(qKey, press);
  } catch { /* ignore */ }
}

function persistPresses() {
  if (IS_DEMO) return;
  try {
    if (presses.size) sessionStorage.setItem(PRESS_KEY, JSON.stringify([...presses]));
    else sessionStorage.removeItem(PRESS_KEY);
  } catch { /* ignore */ }
}

function forgetPress(qKey) {
  if (presses.delete(qKey)) persistPresses();
}

function dropDrafts() {
  ui.drafts.clear();
  presses.clear();
  persistPresses();
}

function persistDrafts() {
  if (IS_DEMO) return;
  try {
    if (!ui.drafts.size) {
      sessionStorage.removeItem('wb-reply-drafts');
      return;
    }
    sessionStorage.setItem('wb-reply-drafts', JSON.stringify(Object.fromEntries(ui.drafts)));
  } catch { /* ignore */ }
}

loadSavedDrafts();
loadPresses();

const t = (key) => own().words?.[ui.lang]?.[key] ?? STRINGS[ui.lang]?.[key] ?? STRINGS.en[key] ?? key;
const fill = (key, values) => t(key).replace(/\{(\w+)\}/g, (_, name) => values[name]);
const tKnown = (key) => (key ? (STRINGS[ui.lang]?.[key] ?? STRINGS.en[key] ?? '') : '');
const $ = (id) => document.getElementById(id);
// The card first-run makes (src/first-run.js) is stored in English. The page shows its title, and its own question and
// options, in the page's language only where they are exactly as written. Nothing stored or sent changes.
const WELCOME = new Map(['welcomeAsk', 'welcomeTour', 'welcomeCustomize'].map((key) => [STRINGS.en[key], key]));
const welcomeWord = (text) => (WELCOME.has(text) ? t(WELCOME.get(text)) : text);
const welcomeOptions = (options) => JSON.stringify(options) === JSON.stringify([STRINGS.en.welcomeTour, STRINGS.en.welcomeCustomize]);
// An answered question is told by itself: its card may have moved on.
const isWelcomeQuestion = (q) => q?.source === 'card_you' && q.project === 'general' && q.key === `welcome-${q.agent_id}`
  && q.body === STRINGS.en.welcomeAsk && welcomeOptions(q.options);
const shownWord = (q, text) => (isWelcomeQuestion(q) ? welcomeWord(text) : text);
// A reply is one of the first card's words only when its option was pressed; typed words stay as typed.
const shownReply = (q) => (q.reply_kind === 'option' ? shownWord(q, q.reply) : q.reply);
// Closing a card clears its question and options. The question it was made with still tells that it is the first card.
const isWelcomeCard = (c) => c?.project === 'general' && c.key === `welcome-${c.holder}` && c.title === STRINGS.en.welcomeTitle
  && ((c.ask === STRINGS.en.welcomeAsk && welcomeOptions(c.options))
    || (c.state === 'done' && !c.ask && !c.options && isWelcomeQuestion(c.first_asked)));
const cardTitle = (c) => isWelcomeCard(c) ? t('welcomeTitle') : c.title;

const currentLocale = () => (ui.lang === 'zh' ? 'zh-CN' : 'en-US');
const prefersReducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function remember(key, value) {
  if (IS_DEMO) {
    const demoKey = key === 'wb-theme' ? 'wb-demo-theme' : key === 'wb-lang' ? 'wb-demo-lang' : null;
    if (!demoKey) return;
    try { localStorage.setItem(demoKey, value); } catch { /* ignore */ }
    return;
  }
  try { localStorage.setItem(key, value); } catch { /* ignore */ }
}

function applyTheme() {
  if (ui.theme === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', ui.theme);
  const { accent } = own();
  document.documentElement.toggleAttribute('data-accent', Boolean(accent));
  for (const [name, value] of Object.entries(accent ?? {})) document.documentElement.style.setProperty(`--own-${name}`, value);
}

const iconSrc = () => own().icon ?? (STATIC_DEMO ? './icon.svg' : '/icon.svg');

function themeLabel() {
  if (ui.theme === 'light') return t('themeLight');
  if (ui.theme === 'dark') return t('themeDark');
  return t('themeAuto');
}

function cycleTheme() {
  ui.theme = THEMES[(THEMES.indexOf(ui.theme) + 1) % THEMES.length];
  remember('wb-theme', ui.theme);
  applyTheme();
  render();
}

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) {
    if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  }
  return el;
}

function svgIcon(id, cls = 'chev') {
  const ns = 'http://www.w3.org/2000/svg';
  const s = document.createElementNS(ns, 'svg');
  s.setAttribute('class', cls);
  s.setAttribute('aria-hidden', 'true');
  const u = document.createElementNS(ns, 'use');
  u.setAttribute('href', `#${id}`);
  s.append(u);
  return s;
}

// Track active IME composition globally so native <dialog> cancel and keydown shortcuts never fire mid-composition.
let imeComposing = false;
document.addEventListener('compositionstart', () => { imeComposing = true; }, true);
document.addEventListener('compositionend', () => { imeComposing = false; }, true);
window.addEventListener('blur', () => { imeComposing = false; });
const isComposingEvent = (ev) => imeComposing || Boolean(ev?.isComposing) || ev?.keyCode === 229;

// Top async status pill + dedicated 3-slot Top Layer undo toast stack.
const pillApi = asyncPill($('async-pill'));
const undoStack = toastStack({ maxVisible: MAX_PENDING_UNDOS, gap: 10, duration: 5000 });
function syncUndoStackLabel() {
  undoStack?.el?.setAttribute('aria-label', t('notificationsLabel'));
}
syncUndoStackLabel();

function showStatusDone(msg, opts) {
  pillApi?.done(msg, opts);
}

function showStatusError(msg, opts) {
  pillApi?.error(msg, opts);
}

// Keyed NumberFlow helper preserving inner <number-flow> across updates and locale switches.
const flowRegistry = new WeakMap();
function setFlowCount(host, value, still = false) {
  const num = Number(value) || 0;
  // Static exports cannot authorize NumberFlow's shadow stylesheet.
  if (!CSP_NONCE) {
    host.textContent = String(num);
    return;
  }
  const locales = currentLocale();
  const existing = flowRegistry.get(host);
  // A number rolls when it changes, not when another project's takes its place: rolling measures the page each time,
  // which is most of what a switch costs on a slow phone.
  if (still) {
    existing?.api.destroy();
    flowRegistry.delete(host);
    host.textContent = String(num);
    return;
  }
  if (existing && existing.api.el?.isConnected && host.contains(existing.api.el)) {
    if (existing.num === num && existing.locales === locales) return;
    existing.api.update(num, { locales });
    Object.assign(existing, { num, locales });
    return;
  }
  const api = numberFlow(host, num, { nonce: CSP_NONCE, locales });
  if (api) flowRegistry.set(host, { api, num, locales });
  else host.textContent = String(num);
}

const boardTz = (d = ui.data) => d?.tz || 'UTC';
// clock: the hour matters on any day. Without it only today, yesterday and tomorrow have one.
const when = (value, clock = false) => formatWhen(value, { lang: ui.lang, tz: boardTz(), clock });

function buildRichRenderer() {
  return createRichBodyRenderer({
    inlineStyles: false,
    tagClass: BODY_TAG_CLASS,
    cutCards,
    cardLink,
    nameCards,
    ...BODY_PATTERNS,
    labels: {
      copy: t('copy'),
      outdated: t('outdated'),
      timelineNow: t('timelineNow'),
      timelineUnsure: t('timelineUnsure'),
      timelineUnsureSr: t('timelineUnsureSr'),
      timelineLabel: t('timelineLabel'),
      timelineSplitLabel: t('timelineSplitLabel'),
      progressLabel: t('progressLabel'),
      tableLabel: t('tableLabel'),
      metricsLabel: t('metricsLabel'),
      diffLabel: t('diffLabel'),
      beforeLabel: t('diffBefore'),
      afterLabel: t('diffAfter'),
      emptyChangesLabel: t('diffEmpty'),
      recommended: t('optionRecommended'),
      pickLabel: t('optionPick'),
      tabsLabel: t('tabsLabel'),
    },
  });
}

function renderRichBody(text, updatedAt, cardKey, canReply) {
  const wrap = h('div');
  const renderer = buildRichRenderer();
  wrap.innerHTML = renderer.rich(text, null, { at: updatedAt, project: cardKey.split('/')[0] });
  hydrateMeters(wrap);
  const el = wrap.firstElementChild || wrap;
  for (const options of el.querySelectorAll('.v-opts')) {
    options.setAttribute('role', 'group');
    options.setAttribute('aria-label', t('optionsLabel'));
    if (!canReply) options.querySelectorAll('.v-opt-pick').forEach(button => button.remove());
  }
  for (const fold of el.querySelectorAll('.v-disc')) fold.replaceWith(...openPart(fold));
  shortLinks(el);
  // Bind to the retained node, since the temporary parsing wrapper is discarded.
  hydrateInteractiveBlocks(el, {
    getState: id => cardUiState.get(`${cardKey}::${id}`),
    setState: (id, value) => cardUiState.set(`${cardKey}::${id}`, value),
    onPickOption(name) {
      const field = el.closest('.card-body-wrap')?.querySelector('.decision-box textarea');
      if (!canReply || !field || field.disabled || field.readOnly) return;
      const draft = field.value;
      if (draft.split('\n').includes(name)) return;
      const next = draft ? `${draft}\n${name}` : name;
      if (next.length > field.maxLength) return;
      field.value = next;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    },
  });
  el.addEventListener('click', async (ev) => {
    const btn = ev.target.closest?.('button[data-a="copycode"]');
    if (!btn) return;
    ev.stopPropagation();
    const code = btn.parentElement?.querySelector('pre code')?.textContent ?? '';
    try {
      await navigator.clipboard.writeText(code);
      btn.classList.add('done');
      const span = btn.querySelector('span');
      if (span) span.textContent = t('copied');
      setTimeout(() => {
        btn.classList.remove('done');
        if (span) span.textContent = t('copy');
      }, 1500);
    } catch { /* clipboard unavailable */ }
  });
  return el;
}

// A long card keeps its history as entries that start with a time, oldest first. The newest one shows and the rest
// fold under it. Cards with charts, timelines, tables or other visual blocks stay whole.
const STAMP = /(?:(?:\d{4}-)?(?:0?[1-9]|1[0-2])-(?:0?[1-9]|[12]\d|3[01])[ \t]+)?(?:[01]?\d|2[0-3]):[0-5]\d/.source;
const ENTRY_START = new RegExp(String.raw`^\s*(?:\[${STAMP}\]|${STAMP}(?:[ \t]+|[:\uff1a]|$))`);
const VISUAL_LINE = /^\s*(?:(?:Chart|Timeline|Metrics|Diff|Options|Tabs)\s*:|(?:\u5c0f\u56fe|\u65f6\u95f4\u7ebf)\s*[:\uff1a])/i;
const TABLE_ROW = /^\s*\|.*\|\s*$/;

// {older, latest, count}, or null when the card reads fine as it is.
function splitHistory(body) {
  if ([...body.replaceAll('**', '')].length < 260) return null;
  const lines = body.split(/\r\n|[\n\r\v\f\u001c-\u001e\u0085\u2028\u2029]/);
  if (lines.some((line, i) => VISUAL_LINE.test(line) || (TABLE_ROW.test(line) && TABLE_ROW.test(lines[i + 1] ?? '')))) return null;
  const starts = [];
  let fence = '';
  let seen = false;
  for (const [i, line] of lines.entries()) {
    const text = line.trim();
    if (fence) {
      if (text.startsWith(fence) && [...text].every((ch) => ch === fence[0])) fence = '';
      continue;
    }
    fence = /^(?:`{3,}|~{3,})/.exec(text)?.[0] ?? '';
    const head = /^\*\*([^*]+)\*\*/.exec(text)?.[1] ?? text;
    if (!fence && seen && ENTRY_START.test(head)) starts.push(i);
    seen ||= Boolean(text);
  }
  if (!starts.length) return null;
  const at = starts.at(-1);
  return { older: lines.slice(0, at).join('\n').trim(), latest: lines.slice(at).join('\n').trim(), count: starts.length + 1 };
}

// ---- Every open card has one skeleton: what the owner has to decide and its buttons, up to three things to know, one line
// of progress, then the last row with Details on the left and the menu on the right. All the rest of the card is in Details.
const LEAD_MAX = 3; // pieces
const LEAD_SIZE = 200; // about this many wide characters, twice as many narrow ones
const LEAD_SLACK = 60; // what is left over and not worth a press
const ASK_SIZE = 90;
const bodyParts = createRichBodyRenderer({ ...BODY_PATTERNS });
const WIDE = /[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]/;
const STAMP_LINE = new RegExp(String.raw`^\s*(?:\*\*)?(?:\[${STAMP}\]|${STAMP})(?:\*\*)?\s*[:\uff1a]?\s*$`);
const LIST_LINE = /^\s*(?:(?:[-*\u2022]|\d{1,2}[.)])\s+|\d{1,2}[\u3001\uff09]\s*|[\u2460-\u2473])\S/;
const HEAD_LINE = /[:\uff1a]\s*(?:\*\*)?\s*$|^\s*(?:#+\s|\*\*[^*]+\*\*\s*$)/;
const NEXT_LINE = /^\s*(?:-\s+)?(?:\*\*)?(?:Next(?: steps?)?|\u4e0b\u4e00\u6b65)(?:\*\*)?\s*[:\uff1a]/i;
const withoutLinks = (text) => splitLinks(text).filter((_, i) => i % 2 === 0).join('');
const asksIn = (text) => /[?\uff1f]/.test(withoutLinks(text));
const isLong = (piece) => piece.kind === 'fold' || (piece.kind === 'code' && piece.rows > 8)
  || (piece.kind === 'events' && piece.rows > 4) || (piece.kind === 'table' && piece.rows > 8);

// How much there is to read in a text. An address is no reading.
function textSize(text) {
  let size = 0;
  for (const ch of withoutLinks(text).replaceAll('**', '')) size += WIDE.test(ch) ? 1 : 0.5;
  return size;
}

// Where the sentences of a line end. Nothing ends inside an address, code or bold words.
const SENTENCE_END = /[\u3002\uff01\uff1f]+["'\u201d\u2019\u300d\uff09)]*|[!?]+["')\u201d\u300d\uff09]*(?=\s|$|\p{Script=Han})|(?<=[^\s.]{2})\.["')]*(?=\s+["'(]?[\p{Lu}\p{Script=Han}]|\s*$)/gu;
function sentenceEnds(line) {
  const masked = splitLinks(line).map((part, i) => (i % 2 ? '\0'.repeat(part.length) : part)).join('')
    .replace(/`[^`]+`|\*\*[^*]+\*\*/g, (span) => '\0'.repeat(span.length));
  return [...masked.matchAll(SENTENCE_END)].map((m) => m.index + m[0].length);
}

// A text as the pieces its reader takes one at a time: a paragraph, a bullet, a whole table or drawn block. Every line of
// it is in exactly one piece, in order.
function bodyPieces(text) {
  const lines = String(text ?? '').split(bodyParts.BODY_BREAK);
  const pieces = [];
  const fences = (line) => line.split('```').length - 1;
  const boxed = (line) => /```|`[^`\n]{24,}`/.test(line);
  for (let i = 0; i < lines.length;) {
    const start = i;
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }
    const upTo = (accepts) => { while (i < lines.length && accepts(lines[i])) i += 1; };
    const fenceEnd = fences(line) % 2 ? lines.findIndex((other, at) => at > i && fences(other) % 2) : -1;
    const block = boxed(line) ? null : bodyParts.structuredRun(lines, i, boxed);
    let kind = 'text';
    if (fenceEnd > 0) {
      kind = 'code';
      i = fenceEnd + 1;
    } else if (bodyParts.PIPE_ROW_RE.test(line)) {
      upTo((row) => bodyParts.PIPE_ROW_RE.test(row));
      if (bodyParts.parseTableBlock(lines.slice(start, i))) kind = 'table';
    } else if (!boxed(line) && bodyParts.parseEvent(line)) {
      kind = 'events';
      upTo((row) => !boxed(row) && bodyParts.parseEvent(row));
    } else if (block) {
      kind = block.kind === 'details' ? 'fold' : 'drawn';
      i = block.end;
    } else {
      i += 1;
      if (!boxed(line) && (bodyParts.parseChart(line) || bodyParts.PROG_RE.test(line))) kind = 'drawn';
      else if (/^\s*```.*```\s*$/.test(line)) kind = 'code';
      else if (LIST_LINE.test(line)) kind = 'item';
      // a short line that names what follows goes with it
      else if (STAMP_LINE.test(line) || (textSize(line) <= 24 && HEAD_LINE.test(line) && !asksIn(line))) kind = 'name';
    }
    pieces.push({ kind, rows: i - start, gap: start > 0 && !lines[start - 1].trim(), text: lines.slice(start, i).join('\n') });
  }
  // so does a longer line that announces a list or a block
  pieces.forEach((piece, i) => {
    if (piece.kind === 'text' && /[:\uff1a]\s*$/.test(piece.text) && /^(?:item|table|drawn|code|events|fold)$/.test(pieces[i + 1]?.kind)) piece.kind = 'name';
  });
  return pieces;
}
const joinPieces = (pieces) => pieces.map((piece, i) => (i && piece.gap ? '\n' : '') + piece.text).join('\n');

// What stays in sight of a text (lead) and what goes in Details (rest): from its start, up to three pieces and about 200
// characters. said: the title, the question and its options. A line of the text that is one of them word for word is left out;
// "-5" is not "5".
function splitLead(text, said = []) {
  const known = new Set(said.filter((x) => typeof x === 'string').map((x) => x.trim()));
  const pieces = bodyPieces(text).filter((piece) => piece.kind !== 'text' || !known.has(piece.text.trim()));
  const sizeOf = (list) => list.reduce((sum, piece) => sum + (/^(?:text|name|item)$/.test(piece.kind) ? textSize(piece.text) : 0), 0);
  const lead = [];
  let room = LEAD_SIZE;
  let count = 0;
  let i = 0;
  while (i < pieces.length && count < LEAD_MAX) {
    let j = i;
    while (pieces[j]?.kind === 'name') j += 1;
    const at = pieces[j];
    if (!at || isLong(at)) break;
    let end = j + 1;
    let cost = 1;
    if (at.kind === 'item') {
      // a short list is one thing to read; a long one is not cut in the middle, unless it is all there is
      while (pieces[end]?.kind === 'item' && !pieces[end].gap) end += 1;
      cost = Math.min(end - j, 2);
      if (end - j > 3) {
        if (lead.length) break;
        end = j + 3;
        cost = 3;
      }
      while (!lead.length && end - j > 1 && sizeOf(pieces.slice(i, end)) > room) end -= 1;
    }
    const taken = pieces.slice(i, end);
    const size = sizeOf(taken);
    if (lead.length && (count + cost > LEAD_MAX || size > room)) break;
    if (size > room && at.kind === 'text') {
      const cut = legacyList(at.text) ? 0 : sentenceEnds(at.text).findLast((to) => textSize(at.text.slice(0, to)) <= room) ?? 0;
      if (cut && at.text.slice(cut).trim()) {
        lead.push(...pieces.slice(i, j), { ...at, text: at.text.slice(0, cut) });
        pieces[j] = { ...at, text: at.text.slice(cut).trim() };
        i = j;
        break;
      }
    }
    lead.push(...taken);
    room -= size;
    count += cost;
    i = end;
  }
  const rest = pieces.slice(i);
  // a line or two left over is not worth a press, as long as three stay three
  if (lead.length && rest.every((piece) => /^(?:text|name|item)$/.test(piece.kind))
      && [...lead, ...rest].filter((piece) => piece.kind !== 'name').length <= LEAD_MAX && sizeOf(rest) <= LEAD_SLACK) {
    return { lead: joinPieces([...lead, ...rest]), rest: '' };
  }
  return { lead: joinPieces(lead), rest: joinPieces(rest) };
}
// "1) ... 2) ..." in a card of one line is drawn as a list, which a cut would break.
const legacyList = (text) => /(?:^|\s)1[).]/.test(text) && /\s2[).]/.test(text);

// What comes next is the other half of a result: that line comes out of Details and stands last.
function nextInSight({ lead, rest }) {
  const says = (piece) => /^(?:text|name|item)$/.test(piece.kind) && NEXT_LINE.test(piece.text);
  if (!rest || bodyPieces(lead).some(says)) return { lead, rest };
  const pieces = bodyPieces(rest);
  const at = pieces.findLastIndex(says);
  if (at < 0) return { lead, rest };
  let end = at + 1;
  if (pieces[at].kind === 'name' && pieces[end] && !isLong(pieces[end])) {
    end += 1;
    while (pieces[end - 1].kind === 'item' && pieces[end]?.kind === 'item' && end - at < 4) end += 1;
  }
  const next = pieces.splice(at, end - at);
  return { lead: joinPieces([...(lead ? [{ text: lead }] : []), { ...next[0], gap: true }, ...next.slice(1)]), rest: joinPieces(pieces) };
}

// A long question: the sentence that asks is the one in bold. The words round it are things to know and come after it.
function splitAsk(text) {
  const ask = String(text ?? '').trim();
  if (textSize(ask) <= ASK_SIZE && !bodyParts.BODY_BREAK.test(ask)) return { ask, more: '' };
  const pieces = bodyPieces(ask);
  const at = Math.max(0, pieces.findIndex((piece) => piece.kind === 'text' && asksIn(piece.text)));
  if (pieces[at]?.kind !== 'text') return { ask, more: '' };
  const line = pieces[at].text;
  const others = (left) => joinPieces([...pieces.slice(0, at), ...(left ? [{ ...pieces[at], text: left }] : []), ...pieces.slice(at + 1)]);
  if (textSize(line) <= ASK_SIZE || legacyList(line)) return { ask: line.trim(), more: others('') };
  const ends = sentenceEnds(line);
  if (line.slice(ends.at(-1) ?? 0).trim()) ends.push(line.length);
  const sentences = ends.map((end, i) => [ends[i - 1] ?? 0, end]);
  if (sentences.length < 2) return { ask: line.trim(), more: others('') };
  const [from, to] = sentences.find((span) => asksIn(line.slice(...span))) ?? sentences[0];
  const left = [line.slice(0, from).trim(), line.slice(to).trim()].filter(Boolean).join(' ');
  return { ask: line.slice(from, to).trim(), more: others(left) };
}

// Details is the one fold: a part its agent folded in the text stands open in it, under its own name.
function openPart(fold) {
  const rows = [[]];
  for (const node of [...fold.querySelector('.v-disc-body').childNodes]) {
    if (node.nodeName === 'BR') rows.push([]);
    else rows.at(-1).push(node);
  }
  const isList = rows.every(([first]) => first?.nodeType === Node.TEXT_NODE && /^-\s/.test(first.data));
  if (isList) for (const [first] of rows) first.data = first.data.replace(/^-\s+/, '');
  return [h('h5', { class: 'dt-sub' }, ...fold.querySelector('summary').childNodes),
    isList ? h('ul', {}, ...rows.map((row) => h('li', {}, row))) : h('div', {}, ...rows.flatMap((row, i) => (i ? [h('br'), ...row] : row)))];
}

// A bare address says where it goes, not how; the whole of it is in its tooltip.
function shortLinks(root) {
  const names = new Map();
  for (const link of root.querySelectorAll('a[href]')) {
    const address = link.getAttribute('href');
    if (link.textContent !== address || address.length <= 40) continue;
    let url;
    try { url = new URL(address); } catch { continue; }
    const steps = url.pathname.split('/').filter(Boolean);
    let last = steps.at(-1) ?? '';
    try { last = decodeURIComponent(last); } catch { /* shown as written */ }
    if ([...last].length > 28) last = `${[...last].slice(0, 27).join('')}\u2026`;
    const name = [url.host, steps.length > 1 && '\u2026', last].filter(Boolean).join('/');
    const same = names.get(name) ?? names.set(name, []).get(name);
    if (!same.includes(address)) same.push(address);
    link.title = address;
    link.textContent = `${name}${same.indexOf(address) ? ` ${same.indexOf(address) + 1}` : ''} \u2197`;
    link.dataset.short = '';
  }
  return root;
}
// Copied, it is the whole address again.
document.addEventListener('copy', (ev) => {
  const selection = getSelection();
  if (!selection.rangeCount || ev.target.closest?.('input, textarea')) return;
  const { startContainer, startOffset, endContainer, endOffset } = selection.getRangeAt(0);
  const names = [...document.querySelectorAll('a[data-short]')].map((link) => link.firstChild).filter((name) => {
    const own = document.createRange();
    own.selectNodeContents(name);
    const picked = selection.getRangeAt(0);
    return picked.compareBoundaryPoints(Range.START_TO_START, own) <= 0 && picked.compareBoundaryPoints(Range.END_TO_END, own) >= 0
      && name.parentElement.checkVisibility();
  });
  if (!names.length) return;
  // The links themselves say the whole of it while the text is read, so nothing is looked up by its words.
  const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
  const shown = names.map((name) => name.data);
  for (const name of names) name.data = name.parentElement.title;
  selection.setBaseAndExtent(startContainer, startOffset, endContainer, names.includes(endContainer) ? endContainer.length : endOffset);
  const text = selection.toString();
  names.forEach((name, n) => { name.data = shown[n]; });
  selection.setBaseAndExtent(anchorNode, anchorOffset, focusNode, focusOffset);
  ev.preventDefault();
  ev.clipboardData.setData('text/plain', text);
});

// A fold in a card remembers whether the owner opened it.
function cardFold(id, name, attrs, summary, ...inside) {
  const key = `${id}::${name}`;
  const { open: byItself = false, ...rest } = attrs;
  const fold = h('details', rest, h('summary', { 'data-action': name }, ...summary), ...inside);
  fold.open = cardUiState.get(key) ?? byItself;
  let shown = fold.open;
  fold.addEventListener('toggle', () => {
    if (fold.open === shown) return;
    shown = fold.open;
    cardUiState.set(key, shown);
  });
  return fold;
}
const detailPart = (name, ...nodes) => {
  const inside = nodes.filter(Boolean);
  return inside.length ? h('section', { class: 'dt' }, name && h('h4', { text: name }), ...inside) : null;
};

// The words of a card in the parts its skeleton has places for. asked: the words round its question.
function cardWords(c, id, { isYou, canReply, asked = '', said = [] }) {
  const draw = (text, part, reply = false) => text && renderRichBody(bodyParts.BODY_BREAK.test(c.body ?? '') || part.startsWith('ask') ? `${text}\n` : text,
    c.updated_at, part ? `${id}::${part}` : id, reply);
  const history = splitHistory(c.body ?? '');
  const known = [cardTitle(c), c.title, ...said];
  const before = splitLead(asked, known);
  const parts = splitLead(history?.latest ?? c.body ?? '', known);
  const { lead, rest } = isYou ? parts : nextInSight(parts);
  return {
    sight: [draw(before.lead, 'ask'), draw(lead, '', canReply)].filter(Boolean),
    details: [detailPart('', draw(before.rest, 'askrest')), detailPart('', draw(rest, 'rest', canReply)),
      detailPart(t('earlierProgress'), history && draw(history.older, 'older'))].filter(Boolean),
  };
}

// Owner session lives strictly in origin-bound localStorage (never in cookies).
// In /demo mode, real owner storage is NEVER read, written, or cleared.
let session = null;
if (!IS_DEMO) {
  try { session = localStorage.getItem('wb-session'); } catch { /* ignore */ }
}
let sessionEpoch = 0;
let loggingOut = false;

// Permission belongs to the origin. Opt-in belongs to the current sign-in.
let notifyEnabled = false;
let notifyPending = false;
if (!IS_DEMO && session) {
  try {
    notifyEnabled = localStorage.getItem('ob-notify') === '1' && window.Notification?.permission === 'granted';
  } catch { /* Blocked storage or notifications. */ }
}

function setNotifications(enabled) {
  if (IS_DEMO) return;
  notifyEnabled = enabled;
  remember('ob-notify', enabled ? '1' : '0');
}

function syncNotificationControls() {
  for (const button of [$('notify-side'), $('notify-top')]) {
    button.hidden = IS_DEMO || !ui.data || own().notify?.length === 0;
    if (button.hidden) continue;
    button.textContent = t(notifyEnabled ? 'notifyOn' : 'notifyOff');
    if (button.id === 'notify-top' && compactTop.matches) {
      button.setAttribute('role', 'menuitemcheckbox');
      button.setAttribute('aria-checked', String(notifyEnabled));
      button.removeAttribute('aria-pressed');
    } else {
      button.removeAttribute('aria-checked');
      button.setAttribute('aria-pressed', String(notifyEnabled));
    }
    button.setAttribute('aria-busy', String(notifyPending));
  }
}

async function toggleNotifications(event) {
  if (IS_DEMO || !event.isTrusted || !session || !ui.data || loggingOut || notifyPending) return;
  if (notifyEnabled) {
    setNotifications(false);
    syncNotificationControls();
    return;
  }
  const epoch = sessionEpoch;
  notifyPending = true;
  syncNotificationControls();
  let permission;
  try {
    const api = window.Notification;
    permission = api?.permission;
    if (permission === 'default') permission = await api.requestPermission();
  } catch { /* Not supported in every browsing context. */ }
  if (epoch !== sessionEpoch) return;
  notifyPending = false;
  if (loggingOut) return;
  setNotifications(permission === 'granted');
  if (!notifyEnabled) showStatusError(t('notifyUnavailable'));
  syncNotificationControls();
}

const ALERT_KIND = { question: 'you', stop: 'stopped' };
function notifyNewAttention(previous, next) {
  if (IS_DEMO || !notifyEnabled || !previous || loggingOut) return;
  const before = new Set();
  const after = new Set();
  projectCounts(ALL_PROJECT, previous, before);
  projectCounts(ALL_PROJECT, next, after);
  const wanted = (id) => {
    const kind = id.slice(0, id.indexOf(':'));
    return !next.settings?.notify || next.settings.notify.includes(ALERT_KIND[kind] ?? kind);
  };
  if (![...after].some(id => !before.has(id) && wanted(id))) return;
  try {
    if (window.Notification?.permission === 'granted') {
      new window.Notification(t('title'));
      return;
    }
  } catch { /* Some browsers expose the API but block construction. */ }
  setNotifications(false);
  showStatusError(t('notifyUnavailable'));
}

$('notify-side').addEventListener('click', toggleNotifications);
$('notify-top').addEventListener('click', toggleNotifications);

function keepSession(value) {
  if (IS_DEMO) return;
  notifyPending = false;
  setNotifications(false);
  session = value;
  try {
    // Empty means expired. Removing the key means an explicit sign-out.
    if (value !== null) localStorage.setItem('wb-session', value);
    else localStorage.removeItem('wb-session');
  } catch { /* ignore */ }
}

// A board read that hears nothing may be on a connection that died without a word. The page then says so and asks again
// beside it, once for each wait. Whichever is answered first is taken, so a board that is only slow still loads.
const UNHEARD_MS = 8_000;
const ASK_AGAIN_MS = 10_000;
function askBoard(pathname, init, unheard) {
  return new Promise((resolve, reject) => {
    const first = new AbortController();
    let other = null;
    let timer = null;
    let done = false;
    // Silence is counted from the last piece of an answer, so a slow one that is still coming is left alone.
    const wait = (ms) => {
      clearTimeout(timer);
      if (!done) timer = setTimeout(again, ms);
    };
    const ask = async (controller) => {
      const limit = setTimeout(() => controller.abort(), 60_000);
      try {
        const res = await fetch(pathname, { ...init, signal: controller.signal });
        // An answer counts once all of it is here. A refusal keeps its status even when its words are lost.
        try {
          const pieces = res.clone().body.getReader();
          do wait(UNHEARD_MS); while (!(await pieces.read()).done);
        } catch (error) {
          if (res.ok) throw error;
        }
        return res;
      } finally {
        clearTimeout(limit);
      }
    };
    const finish = (settle, value, loser) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      loser?.abort();
      settle(value);
    };
    const again = () => {
      other?.abort();
      if (!unheard()) { first.abort(); return; } // a newer read has taken its place
      other = new AbortController();
      ask(other).then((res) => finish(resolve, res, first), () => {});
      wait(ASK_AGAIN_MS);
    };
    wait(UNHEARD_MS);
    ask(first).then((res) => finish(resolve, res, other), (error) => finish(reject, error, other));
  });
}

async function api(pathname, body, { keepalive = false, unheard } = {}) {
  if (IS_DEMO) {
    return demoStore.handle(pathname, body);
  }
  const headers = session ? { authorization: `Bearer ${session}` } : {};
  // no-store: a repeated read must not wait in the browser behind one that is never answered.
  const init = body === undefined
    ? { headers, credentials: 'omit', cache: 'no-store' }
    : {
      method: 'POST',
      credentials: 'omit',
      keepalive,
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    };
  const epoch = sessionEpoch;
  const path = pathname.split('?')[0];
  // A network that drops without a word would otherwise hold these for good.
  const reorder = body?.action === 'reorder';
  if (['/owner/state', '/owner/computers', '/owner/login', '/owner/reply', '/owner/reply/undo'].includes(path) || reorder) {
    init.signal = AbortSignal.timeout(body ? 15_000 : 60_000);
  }
  let res, data;
  try {
    res = await (unheard ? askBoard(pathname, init, unheard) : fetch(pathname, init));
    data = await res.json();
  } catch { /* Keep a refusal status even when its explanation was lost. */ }
  if (res && !res.ok) return { status: res.status, data: data ?? {} };
  // A 2xx header alone says nothing about the body. Never replace a snapshot or retire a draft on it.
  let valid = data && typeof data === 'object' && !Array.isArray(data);
  if (valid && body) valid = data.ok === true;
  if (valid && path === '/owner/state') {
    valid = ['projects', 'cards', 'questions', 'agents', 'open_tasks'].every((key) => Array.isArray(data[key]));
  } else if (valid && path === '/owner/reply') {
    valid = Boolean(data.reply_id_str ?? data.reply_id) && Number.isFinite(Date.parse(data.hold_until));
  } else if (valid && path === '/owner/task') {
    valid = Boolean(data.task_id_str ?? data.task_id);
  } else if (valid && path.startsWith('/owner/todo/')) {
    const todo = data.todo;
    valid = todo?.id && Number.isInteger(todo.rev) && todo.project === body.project
      && (body.id ? todo.id === body.id && todo.state === body.state : Boolean(todo.state));
  } else if (valid && path === '/owner/login') valid = Boolean(data.session);
  else if (valid && path === '/owner/todos') valid = Array.isArray(data.items);
  else if (valid && path === '/owner/audit') valid = Array.isArray(data.entries);
  if (valid) return { status: res.status, data };

  // Replies, ticks and a new project order reconcile their own group once, after settling their local state.
  if (body && !reorder && session && epoch === sessionEpoch && !loggingOut &&
      !['/owner/login', '/owner/logout', '/owner/reply', '/owner/reply/undo', '/owner/todo/state'].includes(path)) {
    await load({ preservePages: true });
  }
  return { status: 0, data: { message: t(path === '/owner/task' ? 'newTaskNetErr' : 'ownerWriteFailed') } };
}

// Server-backed 5-second Undo state machine for Needs-you replies (strictly scoped by immutable question_id).
const UNDO_WINDOW_MS = 5000;
const pendingReplies = new Map();
const optimisticUndos = new Map();
let replyEntrySeq = 0;

function qIdStr(q) {
  return q ? (q.id_str ?? String(q.id)) : null;
}

function cardId(c) {
  return `${c.project}/${c.key}`;
}

// A card that a question or a task is about, by its title. Its key is not words to read: it goes in the tooltip.
function aboutCard({ project, key }) {
  const card = ui.data?.cards.find((c) => c.project === project && c.key === key);
  return card ? cardTitle(card) : t('anotherCard');
}
// The cards a text of one project names: "project/key", or a key alone when it has a number in it. Alone it is a card of that
// same project, never of another one: whoever writes there could give a card this name and put its title in this text. Words
// and paths often look like a project and a key, so only a card that is on the board counts. Code blocks, paths and addresses
// are left. The text comes back cut at them: words, card, words and so on.
let namedCards = null;
function cutCards(text, own) {
  const all = ui.data?.cards;
  if (!all?.length) return [text];
  if (namedCards?.all !== all || namedCards.count !== all.length) {
    const visible = visibleProjectSet(ui.data), cards = all.filter((c) => visible.has(c.project));
    const byName = new Map(cards.map((c) => [`${c.project}/${c.key}`, c]));
    const projects = [...new Set(cards.map((c) => c.project))].sort((a, b) => b.length - a.length)
      .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
    const card = `(?<![A-Za-z0-9/._~@#=-])(?:(${projects})[ \\t]*/[ \\t]*([A-Za-z0-9](?:[A-Za-z0-9._:-]*[A-Za-z0-9])?)|([A-Za-z0-9]+(?:-[A-Za-z0-9]+)+))(?![A-Za-z0-9/_-]|\\.[A-Za-z0-9])`;
    namedCards = { all, count: all.length, byName, whole: new RegExp(`^${card}$`), some: new RegExp('```[^]*?```|`([^`\\n]+)`|' + card, 'g') };
  }
  const { byName, whole, some } = namedCards;
  const find = (project, key, alone) => (alone ? /\d/.test(alone) && byName.get(`${own}/${alone}`) : byName.get(`${project}/${key}`)) || null;
  const out = [''];
  splitLinks(text).forEach((part, i) => {   // every other part is an address
    let from = 0;
    if (i % 2 === 0) for (const match of part.matchAll(some)) {
      const inside = match[1] && whole.exec(match[1]);
      const found = inside ? find(...inside.slice(1)) : match[2] || match[4] ? find(...match.slice(2, 5)) : null;
      if (!found) continue;
      out[out.length - 1] += part.slice(from, match.index);
      out.push(found, '');
      from = match.index + match[0].length;
    }
    out[out.length - 1] += part.slice(from);
  });
  return out;
}
const nameCards = (text, own) => cutCards(text, own).map((part) => (typeof part === 'string' ? part : part.title)).join('');
const cardLink = (c) => `<a href="#" data-named-card="${escHtml(cardId(c))}" title="${escHtml(c.key)}">${escHtml(c.title)}</a>`;
// The same for a text that is drawn as it is written.
const saidText = (text, own) => cutCards(String(text ?? ''), own).map((part) => (typeof part === 'string' ? part
  : h('a', { href: '#', 'data-named-card': cardId(part), title: part.key, text: part.title })));
// And where an address in it can be pressed.
const linkedText = (text, own) => saidText(text, own).flatMap((part) => (typeof part !== 'string' ? part
  : splitLinks(part).map((piece, i) => (i % 2 ? h('a', { href: piece, target: '_blank', rel: 'noopener', text: piece }) : piece))));
const askLine = (text, own) => shortLinks(h('div', { class: 'ask-text' }, linkedText(text, own)));
document.addEventListener('click', (ev) => {
  const link = ev.target.closest?.('a[data-named-card]');
  if (!link) return;
  ev.preventDefault();
  const c = ui.data?.cards.find((x) => cardId(x) === link.dataset.namedCard);
  if (c) goToCard(c);
});

function metaLine({ agent_id, project, key, created_at }) {
  return h('span', { title: key || null, text: `${agentName(agent_id)} \u00b7 ${projectLabel(project)}${key ? ` \u00b7 ${t('about')} ${aboutCard({ project, key })}` : ''} \u00b7 ${when(created_at)}` });
}

function getDisplayData() {
  const d = ui.data;
  if (!d) return null;
  if (!pendingReplies.size && !optimisticUndos.size) return d;

  const rawQuestions = d.questions ?? [];
  const rawQById = new Map(rawQuestions.map((q) => [qIdStr(q), q]));
  const hiddenQIds = new Set();
  const pendingByCard = new Map();
  for (const [qKey, entry] of pendingReplies) {
    if (entry.state !== 'undoable' && entry.state !== 'committed_awaiting_sync') continue;
    hiddenQIds.add(qKey);
    const rawQ = rawQById.get(qKey) ?? entry.questionSnapshot;
    const keyForCard = entry.cardId || (rawQ?.project && rawQ?.key ? `${rawQ.project}/${rawQ.key}` : null);
    if (keyForCard && rawQ && rawQ.source === 'card_you') pendingByCard.set(keyForCard, entry);
  }

  const visibleQuestions = rawQuestions.filter((q) => !hiddenQIds.has(qIdStr(q)));
  const visibleQIds = new Set(visibleQuestions.map((q) => qIdStr(q)));
  const undoByCard = new Map();
  for (const [qKey, entry] of optimisticUndos) {
    if (entry.questionSnapshot && !visibleQIds.has(qKey)) {
      visibleQuestions.push(entry.questionSnapshot);
      visibleQIds.add(qKey);
    }
    if (entry.cardId) undoByCard.set(entry.cardId, entry);
  }

  const stillHasCardYouQ = new Set();
  for (const q of visibleQuestions) {
    if (q.source === 'card_you' && q.key) stillHasCardYouQ.add(`${q.project}/${q.key}`);
  }

  const cards = (d.cards ?? []).map((c) => {
    const id = cardId(c);
    if (undoByCard.has(id) && c.state === 'waiting') {
      return { ...c, state: 'you', last_answer: null, answered_at: null, pending_undo: null };
    }
    const pending = pendingByCard.get(id);
    if (c.state === 'you' && pending && !stillHasCardYouQ.has(id)) {
      return { ...c, state: 'waiting', last_answer: pending.answerPreview };
    }
    return c;
  });

  return { ...d, cards, questions: visibleQuestions };
}

function pruneSyncedReplies(serverData, completedLoadSeq = loadSeq) {
  const serverQIds = new Set((serverData?.questions ?? []).map((q) => qIdStr(q)));
  for (const [qKey, entry] of pendingReplies) {
    if (entry.state === 'sending') continue;
    const postCommitLoad = Number.isInteger(entry.committedLoadSeq) && completedLoadSeq > entry.committedLoadSeq;
    if (entry.state === 'undoable' && entry.questionSnapshot.source !== 'card_you' && postCommitLoad) {
      const answered = serverData.answered?.find(q => qIdStr(q) === qKey);
      if (serverQIds.has(qKey) || (answered && (answered.reply_id_str !== entry.replyIdStr || answered.fetched_at))) {
        clearPendingReplyByIds({ replyIdStr: entry.replyIdStr });
        continue;
      }
    }
    if (!serverQIds.has(qKey) && (postCommitLoad || entry.state === 'committed_awaiting_sync')) {
      entry.serverSynced = true;
    }
    if (entry.state === 'committed_awaiting_sync' && (entry.serverSynced || postCommitLoad || !serverQIds.has(qKey))) {
      pendingReplies.delete(qKey);
    }
  }
}

// Only the exact question and version being edited may put text into the answer field.
const draftKey = q => `${qIdStr(q)}:${q.question_version}`;
// The question and the ones it was rewritten from. The next question on a card is another matter.
const wordingsOf = q => {
  const ids = [qIdStr(q)];
  for (const id of ids) {
    for (const a of ui.data?.answered ?? []) {
      if (a.superseded_by_str === id && !ids.includes(qIdStr(a))) ids.push(qIdStr(a));
    }
  }
  return ids;
};
const earlierDrafts = q => {
  const ids = wordingsOf(q);
  return [...ui.drafts.keys()].filter(key => key !== draftKey(q) && ids.includes(key.split(':')[0]));
};
const replyNote = q => wordingsOf(q).map(id => replyNotes.get(id)).find(Boolean);
const dropReplyNote = q => wordingsOf(q).forEach(id => replyNotes.delete(id));

function clearPendingReplyByIds({ replyIdStr = null, questionIdStr = null } = {}) {
  for (const [qKey, entry] of [...pendingReplies.entries()]) {
    if ((questionIdStr && qKey === String(questionIdStr)) || (replyIdStr && entry.replyIdStr === String(replyIdStr))) {
      entry.suppressedDismiss = true;
      if (entry.toastId) undoStack.dismiss(entry.toastId, 'action');
      pendingReplies.delete(qKey);
    }
  }
}

function hasActiveUndoToastForReply(replyIdStr) {
  if (!replyIdStr) return false;
  for (const entry of pendingReplies.values()) {
    if (entry.state === 'undoable' && entry.toastId && entry.replyIdStr === String(replyIdStr)) return true;
  }
  return false;
}

// Takes back every reply one message was about.
async function undoReplies(entries) {
  const list = entries.filter((entry) => entry.state === 'undoable' && entry.sessionEpoch === sessionEpoch);
  if (!list.length || loggingOut) return;
  const reqEpoch = sessionEpoch;
  for (const entry of list) {
    entry.state = 'undoing';
    entry.suppressedDismiss = true;
    pendingReplies.delete(entry.qKey);
    optimisticUndos.set(entry.qKey, entry);
    if (entry.draftBackup) ui.drafts.set(entry.draftKey + ':undo', entry.draftBackup);
  }
  persistDrafts();
  youWanted = list[0].cardId ?? questionId(list[0].questionSnapshot);
  render({ animateFlip: true });
  youWanted = '';

  const answers = await Promise.all(list.map((entry) => api('/owner/reply/undo', { reply_id: entry.replyIdStr }).catch(() => null)));
  if (reqEpoch !== sessionEpoch) return;
  for (const entry of list) optimisticUndos.delete(entry.qKey);
  if (answers.some((r) => r?.status === 401)) {
    handleUnauthorized(reqEpoch);
    return;
  }
  const verify = typeof list[0].group === 'string' && answers.some(unconfirmed);
  const board = verify && await readForBatch({ forceRender: true });
  if (reqEpoch !== sessionEpoch) return;
  const expired = (r) => r?.status === 409 && r.data?.error === 'undo_expired';
  answers.forEach((r, i) => {
    const entry = list[i];
    const { qKey, draftBackup } = entry;
    if (board && unconfirmed(r) && board.questions.some(q => qIdStr(q) === qKey
        && q.question_version !== entry.questionSnapshot.question_version)) answers[i] = { status: 200 };
    if (unconfirmed(answers[i]) && entry.questionSnapshot.source !== 'card_you'
        && Date.parse(entry.holdUntil) > Date.now()) {
      Object.assign(entry, { state: 'undoable', suppressedDismiss: false, committedLoadSeq: loadSeq });
      pendingReplies.set(qKey, entry);
      sayReplied([entry], t('undoRetry'), UNDO_WINDOW_MS);
    }
    if (expired(r) && draftBackup && ui.drafts.get(entry.draftKey + ':undo') === draftBackup) ui.drafts.delete(entry.draftKey + ':undo');
  });
  persistDrafts();
  const bad = answers.filter((r) => r?.status !== 200);
  if (verify && !board) showStatusError(t('checkBatch'));
  else if (!bad.length) showStatusDone(t('undone'));
  else if (bad.length < list.length) showStatusError(fill('undoneSome', { n: list.length - bad.length, bad: bad.length }));
  else if (expired(bad[0])) showStatusError(t('undoExpired'));
  else showStatusError(tKnown(bad[0]?.data?.error) || bad[0]?.data?.message || bad[0]?.data?.error || t('undoFailed'));
  if (!verify) await load({ preservePages: true, forceRender: true });
}

async function undoCardPendingReply(c, btnEl) {
  const replyIdStr = c?.pending_undo?.reply_id_str;
  const questionIdStr = c?.pending_undo?.question_id_str ?? null;
  if (!replyIdStr || loggingOut || btnEl.disabled) return;
  btnEl.disabled = true;
  clearPendingReplyByIds({ replyIdStr, questionIdStr });
  const reqEpoch = sessionEpoch;
  let r;
  try {
    r = await api('/owner/reply/undo', { reply_id: replyIdStr });
  } catch {
    if (reqEpoch === sessionEpoch) {
      btnEl.disabled = false;
      showStatusError(t('undoFailed'));
    }
    return;
  }
  if (reqEpoch !== sessionEpoch) return;
  if (r.status === 401) {
    handleUnauthorized(reqEpoch);
    return;
  }
  if (r.status === 200) {
    clearPendingReplyByIds({ replyIdStr, questionIdStr });
    showStatusDone(t('undone'));
    youWanted = cardId(c);
  } else if (r.status === 409 && r.data?.error === 'undo_expired') {
    showStatusError(t('undoExpired'));
  } else {
    showStatusError(tKnown(r.data?.error) || r.data?.message || r.data?.error || t('undoFailed'));
  }
  await load({ preservePages: true, forceRender: true });
  youWanted = '';
}

async function retryOrReopenReply({ replyIdStr, action, btnEl, peerBtns = [], statusEl = null, card = null }) {
  if (!replyIdStr || loggingOut || btnEl?.disabled) return;
  const allBtns = [btnEl, ...peerBtns].filter(Boolean);
  for (const b of allBtns) b.disabled = true;
  if (statusEl) statusEl.textContent = '';
  const reqEpoch = sessionEpoch;
  let r;
  try {
    r = await api('/owner/reply/retry', { reply_id: replyIdStr, action });
  } catch {
    if (reqEpoch === sessionEpoch) {
      for (const b of allBtns) b.disabled = false;
      if (statusEl) statusEl.textContent = t('loadFailed');
      showStatusError(t('loadFailed'));
    }
    return;
  }
  if (reqEpoch !== sessionEpoch) return;
  if (r.status === 401) {
    handleUnauthorized(reqEpoch);
    return;
  }
  if (r.status === 200) {
    showStatusDone(action === 'retry' ? t('replyRetried') : t('replyReopened'));
    if (card && action === 'reopen') youWanted = cardId(card);
    await load({ preservePages: true, forceRender: true });
    youWanted = '';
    return;
  }
  for (const b of allBtns) b.disabled = false;
  const msg = r.data?.error === 'agent_revoked'
    ? t('agentRevokedReply')
    : r.data?.error === 'question_superseded'
      ? t('questionSuperseded')
      : (tKnown(r.data?.error) || r.data?.message || r.data?.error || String(r.status));
  if (statusEl) statusEl.textContent = msg;
  showStatusError(msg);
  await load({ preservePages: true, forceRender: true });
}

// ---- Give an answer its agent never picked up to another one. Only the owner's own press sends it: the list says first
// who loses the answer and what the next one gets to see, and it never picks somebody else by itself.
const reassignDialog = h('dialog', { id: 'reassign-dialog', class: 'modal', 'aria-labelledby': 'reassign-title' });
document.body.append(reassignDialog);
let reassign = null; // what the open list is about: { id: the card, replyIdStr, from: the agent's id, busy, over }

// The server says who may take the card over; the page only adds their names.
const reassignTargets = (c) => ui.data.agents.filter((a) => c.unclaimed_reply.eligible_agents.includes(a.id));
const unclaimedCard = (id, replyIdStr) => ui.data?.cards.find((c) => cardId(c) === id && c.state === 'waiting'
  && c.unclaimed_reply?.reply_id_str === replyIdStr);

// Names need not be unique. Where two agents show the same one, and only there, the id says which is meant.
function agentNamed(id) {
  const name = agentName(id);
  return ui.data?.agents.some((a) => a.id !== id && agentName(a.id) === name) ? `${name} (${id})` : name;
}

function openReassign(c) {
  const replyIdStr = c.unclaimed_reply.reply_id_str;
  if (loggingOut || reassignDialog.open || ownerWrites.has('reply:' + replyIdStr)) return;
  const targets = reassignTargets(c);
  reassign = { id: cardId(c), replyIdStr, from: c.unclaimed_reply.agent_id, busy: false, over: false };
  const about = (label, text) => text && [h('dt', { text: t(label) }), h('dd', { text })];
  reassignDialog.replaceChildren(h('form', { onsubmit: sendReassign },
    h('div', { class: 'modal-head' },
      h('h2', { id: 'reassign-title', text: t('replyReassignTitle') }),
      h('button', { type: 'button', class: 'util-btn', 'data-ds-instant': true, text: t('close'), onclick: () => reassignDialog.close() })),
    h('label', { class: 'reassign-to' }, h('span', { text: t('taskReassign') }),
      h('select', { class: 'task-select', 'aria-describedby': 'reassign-what', onchange: () => { sayReassign(''); syncReassign(); } })),
    h('div', { id: 'reassign-what', 'aria-live': 'polite' }, h('p'), h('p')),
    h('dl', {}, about('replyReassignCard', `${projectLabel(c.project)} / ${cardTitle(c)}`), about('replyReassignQuestion', c.unclaimed_reply.question),
      about('replyReassignAnswer', c.unclaimed_reply.text)),
    h('p', { class: 'form-err', role: 'alert' }),
    h('button', { type: 'submit', class: 'pri-btn' })));
  reassignDialog.querySelector('[type="submit"]').style.overflowWrap = 'anywhere'; // an id may be one long word
  fillReassign(targets, targets.length === 1 ? targets[0].id : '');
  syncReassign();
  reassignDialog.showModal();
  reassignDialog.querySelector('select').focus();
}

function fillReassign(targets, chosen) {
  const select = reassignDialog.querySelector('select');
  select.replaceChildren(h('option', { value: '', text: t('newTaskPickAgent') }),
    ...targets.map((a) => h('option', { value: a.id, text: agentNamed(a.id) })));
  select.value = chosen;
}

const sayReassign = (text) => { reassignDialog.querySelector('[role="alert"]').textContent = text; };

// Runs on every change of the choice and on every refresh. The options are only replaced when they differ, which
// would otherwise close a list the owner is looking at.
function syncReassign() {
  const select = reassignDialog.querySelector('select');
  const button = reassignDialog.querySelector('[type="submit"]');
  const c = unclaimedCard(reassign.id, reassign.replyIdStr);
  if (!reassign.busy && !reassign.over) {
    if (!c) {
      reassign.over = true;
      sayReassign(t('replyReassignGone'));
    } else {
      const targets = reassignTargets(c);
      const same = targets.length === select.options.length - 1
        && targets.every((a, i) => a.id === select.options[i + 1].value && agentNamed(a.id) === select.options[i + 1].textContent);
      if (!same) {
        const was = select.value;
        const still = targets.some((a) => a.id === was);
        fillReassign(targets, still ? was : '');
        if (!targets.length) sayReassign(t('replyReassignNobody'));
        else if (was && !still) sayReassign(t('newTaskAgentGoneErr'));
      }
    }
  }
  const to = select.value ? select.selectedOptions[0].textContent : '';
  const agent = ui.data?.agents.find((a) => a.id === select.value);
  const sees = to && fill(allowsPerm(agent?.permissions?.actions, 'read_card') ? 'replyReassignSeesCard' : 'replyReassignSees', { to });
  const lines = reassignDialog.querySelector('#reassign-what').children;
  [fill('replyReassignLoses', { from: agentNamed(reassign.from) }), sees].forEach((text, i) => {
    if (lines[i].textContent !== text) lines[i].textContent = text;
  });
  button.textContent = reassign.busy ? t('saving') : to ? fill('replyReassignTo', { to }) : t('replyReassign');
  const focused = document.activeElement;
  select.disabled = reassign.busy || reassign.over;
  button.disabled = reassign.busy || reassign.over || !to;
  // A control that is switched off lets go of the focus.
  if (reassignDialog.open && focused?.disabled) reassignDialog.querySelector('.modal-head button').focus();
}

async function sendReassign(ev) {
  ev.preventDefault();
  const job = reassign;
  const select = reassignDialog.querySelector('select');
  const target = 'reply:' + job.replyIdStr;
  if (loggingOut || job.busy || job.over || !select.value || ownerWrites.has(target)) return;
  const to = select.selectedOptions[0].textContent;
  const alike = to !== agentName(select.value);
  const reqEpoch = sessionEpoch;
  job.busy = true;
  ownerWrites.add(target);
  sayReassign('');
  syncReassign();
  const r = await api('/owner/reply/retry', { action: 'reassign', reply_id: job.replyIdStr, agent_id: select.value });
  if (reqEpoch !== sessionEpoch) return;
  if (r.status === 401) {
    handleUnauthorized(reqEpoch);
    return;
  }
  ownerWrites.delete(target);
  job.busy = false;
  // The owner may have closed the list, or opened one about another card, while this was on its way.
  const shown = () => reassignDialog.open && reassign === job;
  if (r.status === 200) {
    // The pill cuts a long line short, and with it the id that tells two agents apart. A notice shows all of it.
    if (alike) undoStack.push(fill('replyReassigned', { to }));
    else showStatusDone(fill('replyReassigned', { to }));
    job.over = true;
    await load({ preservePages: true, forceRender: true });
    if (reqEpoch === sessionEpoch && shown()) reassignDialog.close();
    return;
  }
  await load({ preservePages: true, forceRender: true });
  if (reqEpoch !== sessionEpoch) return;
  const msg = unconfirmed(r) ? t('ownerWriteFailed')
    : unclaimedCard(job.id, job.replyIdStr) ? tKnown(r.data?.error) || t('replyReassignFailed') : t('replyReassignGone');
  if (!shown()) {
    showStatusError(msg);
    return;
  }
  syncReassign();
  sayReassign(msg);
  if (!job.over) reassignDialog.querySelector('[type="submit"]').focus();
}

wireModalDialog(reassignDialog);
// The button that opened it may have been drawn again since, or be gone with what it offered.
reassignDialog.addEventListener('close', () => {
  if (reassignDialog.open) return; // opened again before this was told
  reassignDialog.replaceChildren(); // the answer does not stay on the page, least of all after signing out
  const card = reassign && cardRegistry.get(reassign.id);
  const button = card?.issueBarEl.querySelector('[data-reply-reassign]');
  if (button && ownerWrites.has('reply:' + reassign.replyIdStr)) button.disabled = true;
  // This is told late. The owner may be somewhere else by now, in a menu, say, that would close.
  const at = document.activeElement;
  if (at && at !== document.body && !at.disabled && !reassignDialog.contains(at)) return;
  (button && !button.disabled ? button : card?.topEl)?.focus({ preventScroll: true });
});

// What a message's replies become once it can no longer take them back.
function settleReplies(entries) {
  for (const entry of entries) {
    if (entry.state !== 'undoable') continue;
    if (entry.serverSynced) pendingReplies.delete(entry.qKey);
    else entry.state = 'committed_awaiting_sync';
  }
}

function flushOldestUndoableIfAtCap() {
  const messages = new Map(); // replies sent together share one
  for (const entry of pendingReplies.values()) {
    if (entry.state === 'undoable') messages.set(entry.group, [...(messages.get(entry.group) ?? []), entry]);
  }
  for (const entries of [...messages.values()].slice(0, Math.max(0, messages.size - MAX_PENDING_UNDOS + 1))) {
    for (const entry of entries) entry.suppressedDismiss = true;
    if (entries[0].toastId) undoStack.dismiss(entries[0].toastId, 'flush');
    settleReplies(entries);
  }
}

// The stack appends each notice synchronously. Keep the original message and name its action.
function labelReplyUndo(entries) {
  const item = undoStack.el.lastElementChild;
  const names = entries.map(({ questionSnapshot: q }) => {
    if (!q) return '';
    // Independent questions can share a card, and different cards can share a title.
    const title = q.key && aboutCard(q);
    const repeated = ui.data.cards.some(c => c.project === q.project && c.key !== q.key && cardTitle(c) === title);
    const question = entries.length === 1 || !title || repeated ? shownWord(q, q.body) : '';
    return [question, projectLabel(q.project), title].filter(Boolean).join(' / ');
  }).filter(Boolean);
  if (!names.length) return;
  // Two messages can name the same titles and questions. Then what this one chose goes first, where it is not cut off.
  const mine = new Set(entries.map((entry) => entry.qKey));
  const said = (q) => JSON.stringify([q.project, q.key ? aboutCard(q) : '', q.body]);
  const others = [...ui.data.questions, ...ui.data.answered, ...[...pendingReplies.values()].map((entry) => entry.questionSnapshot)]
    .filter((q) => q && !mine.has(qIdStr(q)));
  const twins = typeof entries[0].group === 'string'
    && entries.some(({ questionSnapshot: q }) => others.some((other) => said(other) === said(q)));
  const chose = twins ? [...new Set(entries.map((entry) => entry.answerPreview))].join(', ') + ' - ' : '';
  const about = chose + names.join(', ');
  const message = item.querySelector('.ds-toast-stack__msg');
  const copy = h('span', { class: 'undo-copy' }, h('span', { class: 'undo-about', text: about }));
  message.replaceWith(copy);
  copy.append(message);
  item.querySelector('button').setAttribute('aria-label', `${t('undo')} ${about}`);
}

// Answers given one after another are checked against the board once, when none is on its way or can still be taken
// back. A failed one is checked at once, and the ten-second refresh goes on meanwhile.
function readAfterReplies() {
  if (loggingOut || [...pendingReplies.values()].some((e) => e.state === 'sending' || e.state === 'undoable')) return;
  load({ preservePages: true });
}

function sayReplied(entries, message, longest) {
  const left = Math.min(...entries.map((entry) => Date.parse(entry.holdUntil) - Date.now()));
  if (left <= 0) {
    settleReplies(entries);
    showStatusError(t('undoExpired'));
    readAfterReplies();
    return;
  }
  let deadline;
  const toastId = undoStack.push(message, {
    duration: Number.isFinite(left) ? Math.min(longest, left) : longest,
    action: { label: t('undo'), run: () => undoReplies(entries.filter((e) => e.toastId === toastId)) },
    onDismiss: (reason) => {
      clearTimeout(deadline);
      if (reason === 'replaced' || reason === 'action' || !entries.some((entry) => entry.state === 'undoable' && !entry.suppressedDismiss)) return;
      settleReplies(entries);
      readAfterReplies();
    },
  });
  labelReplyUndo(entries);
  // Hover and focus pause the toast timer, but never the server hold.
  if (Number.isFinite(left)) deadline = setTimeout(() => undoStack.dismiss(toastId, 'timeout'), left);
  for (const entry of entries) entry.toastId = toastId;
  return toastId;
}

function newReply({ questionSnapshot, payload, answerPreview, group = null, undoMs = UNDO_WINDOW_MS }) {
  const qKey = qIdStr(questionSnapshot);
  const id = ++replyEntrySeq;
  const entry = {
    id,
    group: group ?? id,
    sessionEpoch,
    qKey,
    cardId: questionSnapshot.source === 'card_you' ? cardId(questionSnapshot) : null,
    questionSnapshot,
    payload: { question_id: qKey, question_version: questionSnapshot.question_version, ...payload, undo_window_ms: undoMs },
    answerPreview,
    draftKey: draftKey(questionSnapshot),
    earlier: earlierDrafts(questionSnapshot),
    draftBackup: ui.drafts.get(draftKey(questionSnapshot)) ?? (typeof payload.text === 'string' ? payload.text : ''),
    replyIdStr: null,
    holdUntil: null,
    committedLoadSeq: null,
    serverSynced: false,
    state: 'sending',
    suppressedDismiss: false,
    toastId: 0,
    sendPromise: null,
  };
  if (entry.draftBackup && !ui.drafts.has(entry.draftKey)) {
    ui.drafts.set(entry.draftKey, entry.draftBackup);
    persistDrafts();
  }
  pendingReplies.set(qKey, entry);
  if (payload.batch_id_str && questionSnapshot.source !== 'card_you') {
    presses.set(qKey, { mark: payload.batch_id_str, version: questionSnapshot.question_version, at: Date.now() });
    persistPresses();
  }
  return entry;
}

const pressMark = () => crypto.getRandomValues(new Uint32Array(4)).join('-');

// Whether the reply on the board is the one this press saved. The same words sent from another page never count.
const ownReply = (audit, mark, answer) => Boolean(answer?.reply_id_str && audit.data?.entries?.some(e => e.action === 'reply.send'
  && e.detail?.batch_id_str === mark && e.target === `reply:${answer.reply_id_str}`));

// A press that heard nothing, on this page or before it was loaded again: once the board shows its question answered,
// the audit says whether that press did it, and only then is Undo offered.
let recovering = null;
function recoverReplies() {
  recovering ??= findSavedReplies().finally(() => { recovering = null; });
  return recovering;
}

async function findSavedReplies() {
  const reqEpoch = sessionEpoch;
  for (const [qKey, press] of presses) {
    if (!pendingReplies.has(qKey) && Date.now() - press.at > PRESS_KEPT_MS) forgetPress(qKey);
  }
  const answeredQ = (qKey) => ui.data?.answered.find(q => qIdStr(q) === qKey);
  const free = (qKey) => !pendingReplies.has(qKey) && !optimisticUndos.has(qKey);
  const found = [...presses].filter(([qKey]) => free(qKey) && answeredQ(qKey));
  if (!found.length || loggingOut) return;
  const audit = await api('/owner/audit?limit=500');
  if (reqEpoch !== sessionEpoch || loggingOut || audit.status !== 200) return;
  for (const [qKey, press] of found) {
    const answer = answeredQ(qKey);
    if (!answer || !free(qKey)) continue;
    forgetPress(qKey);
    if (!ownReply(audit, press.mark, answer) || answer.fetched_at || !(Date.parse(answer.hold_until) > Date.now())) continue;
    const entry = newReply({ questionSnapshot: { ...answer, question_version: press.version }, payload: {}, answerPreview: answer.reply });
    flushOldestUndoableIfAtCap();
    replySaved(entry, answer);
    pillApi?.dismiss(); // whatever said it did not go through
    render({ animateFlip: true });
    sayReplied([entry], answer.reply_kind === 'option' ? fill('repliedChoice', { choice: answer.reply }) : t('repliedText'), UNDO_WINDOW_MS);
  }
}

function replySaved(entry, data) {
  forgetPress(entry.qKey);
  for (const key of [entry.draftKey, ...entry.earlier]) ui.drafts.delete(key);
  dropReplyNote(entry.questionSnapshot);
  persistDrafts();
  entry.replyIdStr = String(data.reply_id_str ?? data.reply_id);
  entry.holdUntil = data.hold_until ?? null;
  entry.committedLoadSeq = loadSeq;
  entry.state = 'undoable';
}

async function queueReplyWithUndo({ q, payload, answerPreview, buttonEl, cardEl }) {
  const qKey = qIdStr(q);
  if (!qKey || loggingOut || pendingReplies.has(qKey) || optimisticUndos.has(qKey)) return;

  // 1. Keep draft intact until the server durably persists the reply with a 5-second undo hold window.
  const reqEpoch = sessionEpoch;
  if (cardEl) {
    cardEl.querySelectorAll('.decision-box button, .decision-box textarea').forEach((el) => { el.disabled = true; });
  }

  const entry = newReply({ questionSnapshot: q, payload: { ...payload, batch_id_str: pressMark() }, answerPreview });
  const label = buttonEl ? [...buttonEl.childNodes] : [];
  if (buttonEl) {
    buttonEl.classList.add('is-confirmed');
    if (payload.option) buttonEl.textContent = `\u2713 ${shownWord(q, payload.option)}`;
  }
  const restoreDraftOnFailure = () => {
    pendingReplies.delete(qKey);
    // A failed send must not leave a reused question row locked or marked as sent.
    if (cardEl?.hasAttribute('data-question')) {
      cardEl.querySelectorAll('.decision-box button, .decision-box textarea').forEach(el => { el.disabled = false; });
      buttonEl?.classList.remove('is-confirmed');
      buttonEl?.replaceChildren(...label);
    }
  };

  entry.sendPromise = (async () => {
    let r;
    try {
      r = await api('/owner/reply', entry.payload);
    } catch {
      if (reqEpoch === sessionEpoch) {
        restoreDraftOnFailure();
        if (!loggingOut) {
          render({ animateFlip: true });
          showStatusError(t('replyFailed'));
          await load({ preservePages: true });
        }
      }
      return false;
    }
    if (reqEpoch !== sessionEpoch) return false;
    if (!unconfirmed(r)) forgetPress(qKey); // the board has answered: saved, or refused
    if (r.status === 401) {
      restoreDraftOnFailure();
      handleUnauthorized(reqEpoch);
      return false;
    }
    if (r.status !== 200) {
      restoreDraftOnFailure();
      if (!loggingOut) {
        if (r.status === 409 && r.data?.error === 'question_superseded') {
          showStatusError(t('questionSuperseded'));
          await load({ preservePages: true, forceRender: true });
        } else if (r.status === 409 && r.data?.error === 'agent_revoked') {
          showStatusError(t('agentRevokedReply'));
          await load({ preservePages: true, forceRender: true });
        } else {
          render({ animateFlip: true });
          showStatusError(tKnown(r.data?.error) || r.data?.message || r.data?.error || t('replyFailed'));
          await load({ preservePages: true });
          await recovering; // the read above starts the check when it finds the question answered
        }
      }
      return pendingReplies.has(qKey);
    }

    // 2. Server durably saved the reply inside its 5s hold_until window -> clear draft and show Undo toast.
    flushOldestUndoableIfAtCap();
    replySaved(entry, r.data);

    if (!prefersReducedMotion() && !loggingOut) {
      await sleep(160);
      if (entry.sessionEpoch !== sessionEpoch || entry.state !== 'undoable') return true;
      if (cardEl && cardEl.isConnected) {
        cardEl.classList.add('is-resolving');
        await sleep(140);
        cardEl.classList.remove('is-resolving');
      }
    }
    if (entry.sessionEpoch !== sessionEpoch || entry.state !== 'undoable') return true;

    if (!loggingOut) {
      render({ animateFlip: true });
      sayReplied([entry], payload.option ? fill('repliedChoice', { choice: shownWord(q, payload.option) }) : t('repliedText'), UNDO_WINDOW_MS);
    }
    return true;
  })();

  await entry.sendPromise;
}

// Whether an option is the one a comparison calls name, by itself or with more words after it.
const AFTER_NAME = /^(?:\s*[:\uff1a,\uff0c\u3001(\uff08|\u2014]|\s+[-\u2013])\s*/;
const optionNamed = (option, name) => option === name || (option.startsWith(name) && AFTER_NAME.test(option.slice(name.length)));
const clauses = (text) => text.split(/[,;\uff0c\uff1b\u3002]|\.(?=\s|$)/).map((part) => part.trim().replace(/^[+-]\s+/, '')).filter(Boolean);

// A choice compared in the text: its name, and what is said of it there.
function comparedChoice(pick) {
  const said = [];
  const walk = document.createTreeWalker(pick.parentElement, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) if (!pick.contains(walk.currentNode)) said.push(...clauses(walk.currentNode.data));
  return { name: pick.dataset.wbOptionPick, said };
}

// The button of an option compared in the text says its name alone when all the rest of it stands in that choice word for
// word. A condition told nowhere else stays on the button. What is sent is always the whole option.
function shortName(option, options, compared) {
  const named = compared.filter(({ name }) => optionNamed(option, name));
  if (named.length !== 1 || options.filter((other) => optionNamed(other, named[0].name)).length !== 1) return option;
  const [{ name, said }] = named;
  const rest = option.slice(name.length).replace(AFTER_NAME, '').replace(/[)\uff09]\s*$/, '');
  return clauses(rest).every((part) => said.includes(part)) ? name : option;
}

// ---- One decision stands open at a time: the first, until the owner opens another or folds it. Each page keeps its own,
// with the order it was drawn in: when the open one has been answered, the one after it opens.
const youPages = new Map(); // project (or all) -> { ids, open, folded: the owner put that one away }
let youWanted = ''; // a decision to open as soon as the page has it
const questionId = (q) => `q:${qIdStr(q)}`; // a question without a card of its own; a card's id has a slash

// Returns the decision this draw opened by itself, if any.
function pickYou(ids) {
  const was = youPages.get(ui.project);
  let { open = '', folded = false } = was ?? {};
  let turned = '';
  if (youWanted && ids.includes(youWanted)) {
    open = youWanted;
    folded = false;
    youWanted = '';
  } else if (!ids.includes(open)) {
    open = was?.ids.slice(was.ids.indexOf(open) + 1).find((id) => ids.includes(id)) ?? ids[0] ?? '';
    folded = false;
    if (was?.open) turned = open;
  }
  youPages.set(ui.project, { ids, open, folded });
  return turned;
}

const youOpen = (id) => {
  const page = youPages.get(ui.project);
  return page?.open === id && !page.folded;
};

// What a folded decision must not hide: why its answer did not go through, or words typed and not sent.
function foldedNote(q) {
  if (!q) return '';
  const typed = [draftKey(q), ...earlierDrafts(q)].some((key) => ui.drafts.get(key)?.trim());
  return replyNote(q) || (typed ? t('unsentWords') : '');
}

// ---- Decide together: the open questions whose suggestion names one of their options, in one list. Nothing is ticked
// beforehand, since the board cannot tell which answers are easy to take back. Each goes as its own reply.
const BATCH_UNDO_MS = 15_000; // the longest the server holds a reply
const BATCH_TOAST_MS = 10_000;
const replyNotes = new Map(); // question -> why its answer did not go through

// Leave explanations and ambiguous matches for the individual card. Send the option as written.
function suggestedOption({ suggest, options }) {
  // Only the suggestion may decorate an option. Signs, units and filename prefixes are meaningful.
  const unmark = (text) => text.trim().replace(/(?:[!\uFF01\u3002]|(?<=\p{L})\.)$/u, '')
    .replace(/^(?:"(.+)"|'(.+)'|\u201C(.+)\u201D|\u2018(.+)\u2019|\u300C(.+)\u300D)$/u, '$1$2$3$4$5').trim();
  const said = unmark(suggest ?? '');
  if (!said) return null;
  const matches = (options ?? []).filter((option) => unmark(option) === said);
  return matches.length === 1 && (matches[0] === suggest || matches[0] === said) ? matches[0] : null;
}

function suggestedAnswers(d) {
  const visible = visibleProjectSet(d);
  return (d?.questions ?? [])
    .filter((q) => (ui.project === ALL_PROJECT ? visible.has(q.project) : q.project === ui.project) && !pendingReplies.has(qIdStr(q)))
    .map((q) => ({ q, option: suggestedOption(q) }))
    .filter(({ option }) => option);
}

let batch = []; // what the open list shows: { q, option, box }

function syncBatch() {
  const n = batch.filter(({ box }) => box.checked).length;
  $('batch-all').checked = n === batch.length;
  $('batch-all').indeterminate = n > 0 && n < batch.length;
  $('batch-send').textContent = fill('batchSend', { n });
  $('batch-send').disabled = !n;
}

function openBatch() {
  const dialog = $('batch-dialog');
  const rows = suggestedAnswers(getDisplayData());
  if (!rows.length) { if (dialog.open) dialog.close(); return; }
  const previous = new Map(dialog.open ? batch.map(row => [qIdStr(row.q), row]) : []);
  const unchanged = q => previous.has(qIdStr(q)) && previous.get(qIdStr(q)).q.question_version === q.question_version;
  if (previous.size === rows.length && rows.every(({ q }) => unchanged(q))) return;
  batch = rows.map(({ q, option }) => {
    const box = h('input', { type: 'checkbox', onchange: syncBatch });
    box.checked = unchanged(q) && Boolean(previous.get(qIdStr(q))?.box.checked);
    return { q, option, box };
  });
  $('batch-title').textContent = t('batchTitle');
  $('batch-close').textContent = t('close');
  $('batch-all').nextElementSibling.textContent = t('batchAll');
  $('batch-list').replaceChildren(...batch.map(({ q, option, box }) => h('label', { class: 'batch-item' }, box,
    h('span', { class: 'batch-what' },
      h('span', { class: 'batch-title', text: aboutCard(q) }),
      h('span', { class: 'batch-proj', text: projectLabel(q.project) }),
      h('span', { class: 'batch-question', text: q.body }),
      h('span', {}, h('span', { class: 'suggest-lab', text: t('suggestLabel') }),
        h('span', { class: 'batch-pick', text: q.suggest }),
        option !== q.suggest && h('span', { text: ' \u2192 ' + option }))))));
  syncBatch();
  if (!dialog.open) dialog.showModal();
}

function whyNotSent(r) {
  if (r?.data?.error === 'question_superseded') return t('questionSuperseded');
  if (r?.data?.error === 'agent_revoked') return t('agentRevokedReply');
  return tKnown(r?.data?.error) || r?.data?.message || t('batchNotSent');
}

const unconfirmed = r => !r?.status || r.status >= 500;

async function answerTogether(rows) {
  const reqEpoch = sessionEpoch;
  const group = pressMark();
  const entries = rows.filter(({ q }) => !pendingReplies.has(qIdStr(q)) && !optimisticUndos.has(qIdStr(q)))
    .map(({ q, option }) => newReply({ questionSnapshot: q, payload: { option, batch_id_str: group }, answerPreview: option, group, undoMs: BATCH_UNDO_MS }));
  if (!entries.length || loggingOut) return;
  flushOldestUndoableIfAtCap();
  render();
  pillApi?.busy(t('saving'));
  let frame;
  let toastId;
  const bad = [], uncertain = [];
  // Combine answers that arrive in the same frame. Never wait for the slowest one to offer Undo.
  const announce = () => {
    frame = null;
    if (reqEpoch !== sessionEpoch || loggingOut) return;
    if (toastId) undoStack.dismiss(toastId, 'replaced');
    const saved = entries.filter((e) => e.state === 'undoable' && pendingReplies.get(e.qKey) === e);
    const now = Date.now();
    const expired = entries.filter((e) => !e.suppressedDismiss && Date.parse(e.holdUntil) <= now);
    settleReplies(saved.filter((e) => Date.parse(e.holdUntil) <= now));
    const active = saved.filter((e) => Date.parse(e.holdUntil) > now);
    if (expired.length) showStatusError(fill('batchExpired', { n: expired.length }));
    else if (uncertain.length) showStatusError(t('checkBatch'));
    else if (bad.length === entries.length) showStatusError(t('batchNone'));
    else if (active.length) pillApi?.dismiss();
    if (active.length) {
      const message = fill(bad.length ? 'batchSome' : 'batchDone', { n: active.length, bad: bad.length });
      toastId = sayReplied(active, message, BATCH_TOAST_MS);
    }
    render({ animateFlip: true });
  };
  for (const entry of entries) {
    entry.sendPromise = (async () => {
      const r = await api('/owner/reply', entry.payload).catch(() => null);
      if (reqEpoch !== sessionEpoch) return false;
      if (r?.status === 401) { handleUnauthorized(reqEpoch); return false; }
      if (pendingReplies.get(entry.qKey) !== entry) return true; // already undone on the card
      if (r?.status === 200) {
        replySaved(entry, r.data);
      } else if (unconfirmed(r)) {
        uncertain.push(entry);
      } else {
        bad.push(entry);
        pendingReplies.delete(entry.qKey);
        replyNotes.set(entry.qKey, whyNotSent(r));
      }
      frame ??= requestAnimationFrame(announce);
      return r?.status === 200;
    })();
  }
  await Promise.all(entries.map((entry) => entry.sendPromise));
  if (reqEpoch !== sessionEpoch) return;
  const verify = uncertain.length > 0;
  if (verify) {
    // Identical answers from a different tab must never join this Undo.
    const [audit, read] = await Promise.all([api('/owner/audit?limit=500'), readForBatch()]);
    if (reqEpoch !== sessionEpoch) return;
    const board = read && ui.data; // another read may have landed while the audit was on its way
    for (const entry of uncertain.splice(0)) {
      if (pendingReplies.get(entry.qKey) !== entry) continue;
      const answer = board?.answered.find(q => qIdStr(q) === entry.qKey);
      if (ownReply(audit, group, answer)) {
        replySaved(entry, answer);
      } else {
        pendingReplies.delete(entry.qKey);
        const open = board?.questions.some(q => qIdStr(q) === entry.qKey);
        (open ? bad : uncertain).push(entry);
        replyNotes.set(entry.qKey, t(open ? 'batchNotSent' : 'checkBatch'));
      }
    }
    frame ??= requestAnimationFrame(announce);
  }
  if (frame != null) {
    cancelAnimationFrame(frame);
    announce();
  }
  if (!verify) await load({ preservePages: true, forceRender: Boolean(bad.length) });
}

wireModalDialog($('batch-dialog'));
$('batch-close').addEventListener('click', () => $('batch-dialog').close());
$('batch-all').addEventListener('change', (ev) => {
  for (const { box } of batch) box.checked = ev.target.checked;
  syncBatch();
});
$('batch-form').addEventListener('submit', (ev) => {
  ev.preventDefault();
  $('batch-dialog').close();
  answerTogether(batch.filter(({ box }) => box.checked));
});

async function signInFromLink() {
  if (location.pathname !== '/login') return;
  const token = new URLSearchParams(location.hash.slice(1)).get('t');
  history.replaceState(null, '', '/');
  if (!token) return;
  $('main').replaceChildren(h('div', { class: 'panel sign-in-box' }, t('signingIn')));
  const { status, data } = await api('/owner/login', { token }).catch(() => ({ status: 0 }));
  if (status === 200 && data.session) {
    sessionEpoch += 1;
    keepSession(data.session);
  } else {
    ui.error = status === 0 ? t('loginUnconfirmed') : tKnown(data.error) || t('link_invalid');
  }
}

function hasActiveMainSelection() {
  const selection = window.getSelection();
  return Boolean(selection && !selection.isCollapsed && selection.rangeCount
    && selection.getRangeAt(0).intersectsNode($('main')));
}

function deferForSelection() {
  if (!hasActiveMainSelection()) return false;
  ui.dirtyWhileSelecting = true;
  return true;
}

function flushSelection() {
  if (!ui.dirtyWhileSelecting || hasActiveMainSelection()) return;
  ui.dirtyWhileSelecting = false;
  if (focusedReplyQuestionKey(getDisplayData()).typing) ui.dirtyWhileTyping = true;
  else render();
}
document.addEventListener('selectionchange', flushSelection);
document.addEventListener('pointerup', flushSelection);

// News never takes a card's button from under the pointer or the keyboard: the draw waits for a press to end, and for a
// button only pointed at or focused, three seconds at most. A question that is no longer open cannot be answered meanwhile.
const AIM_HOLD_MS = 3000;
let pressedBtn = null;
let aimTimer = null;
const cardButtonAt = (target) => target?.closest?.('#main .card :is(button, summary)') ?? null;

function deferForAim(d) {
  if (!pressedBtn?.isConnected && !document.querySelector('#main .card button:is(:hover, :focus-visible)')) return false;
  const open = new Set(d.questions.map(qIdStr));
  for (const box of $('main').querySelectorAll('.decision-box[data-qkey]')) {
    if (!open.has(box.dataset.qkey)) for (const el of box.querySelectorAll('button')) el.disabled = true;
  }
  ui.dirtyWhileAiming = true;
  aimTimer ??= setTimeout(() => {
    aimTimer = null;
    if (!pressedBtn?.isConnected || pressedBtn.disabled) flushAim();
  }, AIM_HOLD_MS);
  return true;
}

function flushAim() {
  if (!ui.dirtyWhileAiming) return;
  clearAim();
  if (deferForSelection()) return;
  if (focusedReplyQuestionKey(getDisplayData()).typing) ui.dirtyWhileTyping = true;
  else render({ animateFlip: true });
}

function clearAim() {
  ui.dirtyWhileAiming = false;
  clearTimeout(aimTimer);
  aimTimer = null;
}

document.addEventListener('pointerdown', (ev) => { pressedBtn = cardButtonAt(ev.target); }, true);
for (const type of ['pointerup', 'pointercancel']) {
  // the click comes after the release, on a touch screen a moment later
  document.addEventListener(type, () => setTimeout(() => {
    pressedBtn = null;
    if (!document.querySelector('#main .card button:is(:hover, :focus-visible)')) flushAim();
  }, 60), true);
}
for (const type of ['pointerout', 'focusout']) {
  document.addEventListener(type, (ev) => {
    if (cardButtonAt(ev.target) && !pressedBtn && !cardButtonAt(ev.relatedTarget)) flushAim();
  });
}

function focusedReplyQuestionKey(newData) {
  const active = document.activeElement;
  if (!active || !$('main')?.contains(active)) return { typing: false, questionGone: false };
  const isField = active.tagName === 'TEXTAREA' || active.tagName === 'INPUT' || active.tagName === 'SELECT';
  if (!isField) return { typing: false, questionGone: false };
  // Redrawing keeps the to-do add line and what is in it, so news need not wait for it to lose the focus.
  if (active.closest('.todo-add')) return { typing: false, questionGone: false };
  const focusedQKey = active.getAttribute('data-qkey');
  if (!focusedQKey) return { typing: true, questionGone: false };
  const nextQIds = new Set((newData?.questions ?? []).map((q) => qIdStr(q)));
  return { typing: true, questionGone: !nextQIds.has(focusedQKey) };
}

let loadSeq = 0;
// A later page of tasks was asked for and is not here yet. A board read that takes its place brings that page too.
let loadingMoreTasks = false;

// What could not be read the last time it was asked for: the board, or the page that reads for itself. What was read
// before stays, with a line that says so and a button that asks again; it goes with the first answer.
const unread = new Set();
function markRead(what, ok) {
  if (ok) unread.delete(what);
  else unread.add(what);
  syncLoadError();
}

function syncLoadError() {
  $('load-error').firstElementChild.textContent = t('loadFailed');
  $('load-again').textContent = t('tryAgain');
  $('load-error').hidden = !(unread.has('board') || unread.has(ui.view));
}

function readAgain() {
  return Promise.all([
    load({ preservePages: true, forceRender: true, userTriggered: true }),
    ui.view === 'activity' && loadAudit(),
    ui.view === 'speed' && loadSpeed(),
  ]);
}

$('load-again').addEventListener('click', async (ev) => {
  const button = ev.currentTarget;
  if (button.ariaBusy === 'true') return;
  button.ariaBusy = 'true'; // not disabled: that would take the focus off it
  try { await readAgain(); } finally { button.ariaBusy = 'false'; }
});

// Only this tab may recover an interrupted task. Never persist it or restore a recipient.
let recoveredTask = null;
function discardRecoveredTask() {
  recoveredTask = null;
  $('task-recovery')?.remove();
}

function handleUnauthorized(expectedEpoch = sessionEpoch, { preserveUncommittedDrafts = true, sessionChanged = false } = {}) {
  if (expectedEpoch !== sessionEpoch) return;
  if (loggingOut) preserveUncommittedDrafts = false;
  let expired = preserveUncommittedDrafts && !sessionChanged;
  // A response can beat the other tab's storage event to the event loop.
  if (!sessionChanged && session && !IS_DEMO) {
    try {
      const latest = localStorage.getItem('wb-session');
      if (latest !== session && !(loggingOut && latest === '')) {
        sessionChanged = true;
        expired = expired && latest === '';
        if (latest === null) preserveUncommittedDrafts = false;
      }
    } catch { expired = false; }
  }
  // Signing in again leads back to the card in the address. Signing out leaves no trace of it.
  if (!preserveUncommittedDrafts) leaveCard();
  else if (cardInAddress() !== null) wantCard(cardInAddress());
  cardNote = '';
  recoveredTodos = expired ? todoDrafts() : [];
  const draft = $('compose-text').value;
  if (preserveUncommittedDrafts && draft.trim()) {
    recoveredTask = { text: draft, sending: composeSubmitting, epoch: sessionEpoch };
  }
  sessionEpoch += 1;
  closeInvite();
  ownerWrites.clear();
  orderWrite = null;
  loggingOut = false;
  loadSeq += 1;
  loadingMoreTasks = false;
  for (const entry of pendingReplies.values()) {
    entry.suppressedDismiss = true;
    entry.state = 'aborted';
  }
  if (!preserveUncommittedDrafts) dropDrafts();
  persistDrafts();
  cardUiState.clear();
  keptCards.clear();
  forgetTodos();
  doneOpen.clear();
  ui.dirtyWhileSelecting = false;
  pendingReplies.clear();
  optimisticUndos.clear();
  replyNotes.clear();
  undoStack.clear();
  if (sessionChanged) {
    session = null;
    notifyEnabled = false;
    notifyPending = false;
  } else keepSession(expired ? '' : null);
  ui.data = null;
  unread.clear();
  ui.openTasks = [];
  ui.audit = [];
  ui.speed = null;
  ui.speedFailed = false;
  teardownBoardRegistry();
  closePreview({ restoreFocus: false });
  composeSubmitting = false;
  setComposerLocked(false);
  forceCloseComposer(true);
  if ($('cmdk-dialog')?.open) $('cmdk-dialog').close();
  if ($('shortcuts-dialog')?.open) $('shortcuts-dialog').close();
  if ($('projects-dialog')?.open) $('projects-dialog').close();
  $('projects-sheet').close();
  $('batch-dialog').close();
  reassignDialog.close();
  render();
}

// A refresh can supersede a batch check. Only the winning read can confirm it.
const batchChecks = [];
function readForBatch(options) {
  const check = new Promise(resolve => batchChecks.push(resolve));
  load(options);
  return check;
}

let boardRead = null;
let syncAsked = false; // the header says "Syncing" until the read asked for, or one that replaces it, answers
async function load(options) {
  const previous = ui.data;
  const read = readBoard(options);
  boardRead = read;
  try { await read; } finally {
    if (boardRead === read) {
      boardRead = null;
      for (const resolve of batchChecks.splice(0)) resolve(ui.data === previous ? null : ui.data);
    }
  }
  if (presses.size) recoverReplies();
}

async function readBoard({ preservePages = true, forceRender = false, userTriggered = false, reportFailure = userTriggered } = {}) {
  const seq = ++loadSeq;
  const reqEpoch = sessionEpoch;
  if (!IS_DEMO && !session) {
    ui.data = null;
    render();
    return;
  }
  if (userTriggered) {
    syncAsked = true;
    pillApi?.busy(t('syncing'));
  }
  const asked = new Set(keptCards.keys());
  // Nothing heard yet: the line the page already has says so. False once a newer read has taken this one's place.
  const unheard = () => {
    if (seq !== loadSeq || reqEpoch !== sessionEpoch) return false;
    markRead('board', false);
    return true;
  };
  let res;
  try {
    res = await api(statePath(), undefined, { unheard });
  } catch {
    res = { status: 0 }; // told below, as an answer that is no use
  }
  if (reqEpoch !== sessionEpoch || seq !== loadSeq) return;
  const { status, data } = res;
  if (status === 401) {
    handleUnauthorized(reqEpoch);
    return;
  }
  if (status !== 200) {
    syncAsked = false;
    loadingMoreTasks = false;
    markRead('board', false);
    if (computers.isConnected) syncComputers();
    if (reportFailure) showStatusError(t('loadFailed'));
    if (forceRender || !ui.data) render();
    return;
  }
  let allTasks = [...(data.open_tasks ?? [])];
  const seenTaskIds = new Set(allTasks.map((tk) => tk.id_str));
  let hasMore = Boolean(data.has_more_open_tasks);
  let nextAfter = data.open_tasks_next_after;
  const targetPages = preservePages ? Math.max(1, ui.taskPagesLoaded) + (loadingMoreTasks ? 1 : 0) : 1;
  let pagesFetched = 1;
  while (pagesFetched < targetPages && hasMore && nextAfter) {
    const nextRes = await api(`/owner/state?tasks_after=${encodeURIComponent(nextAfter)}`, undefined, { unheard })
      .catch(() => ({ status: 0 }));
    if (reqEpoch !== sessionEpoch || seq !== loadSeq) return;
    if (nextRes.status === 401) {
      handleUnauthorized(reqEpoch);
      return;
    }
    if (nextRes.status !== 200) {
      syncAsked = false;
      loadingMoreTasks = false;
      markRead('board', false);
      if (reportFailure) showStatusError(t('loadFailed'));
      return;
    }
    const chunk = nextRes.data.open_tasks ?? [];
    for (const tk of chunk) {
      if (!seenTaskIds.has(tk.id_str)) {
        seenTaskIds.add(tk.id_str);
        allTasks.push(tk);
      }
    }
    hasMore = Boolean(nextRes.data.has_more_open_tasks);
    nextAfter = nextRes.data.open_tasks_next_after;
    pagesFetched += 1;
    if (!chunk.length) break;
  }
  if (reqEpoch !== sessionEpoch || seq !== loadSeq) return;
  syncAsked = false;
  loadingMoreTasks = false;
  markRead('board', true);
  ui.error = null;
  data.has_more_open_tasks = hasMore;
  data.open_tasks_next_after = nextAfter;
  ui.taskPagesLoaded = pagesFetched;
  ui.openTasks = allTasks;
  keepOpenedCards(data, asked);
  notifyNewAttention(ui.data, data);
  if (orderWrite) data.projects = inOrder(data.projects, orderWrite.want);
  ui.data = data;
  pruneSyncedReplies(data, seq);
  pruneTodoPresses(seq);
  for (const item of data.todos?.items ?? []) {
    if (item.cid && todoAdds.get(item.cid)?.project === item.project) todoAdds.delete(item.cid);
  }
  if ($('batch-dialog').open) openBatch();
  if (reassignDialog.open) syncReassign();

  const visibleProjects = data.projects.filter((p) => !p.hidden);
  if (ui.project !== ALL_PROJECT && !visibleProjects.some((p) => p.name === ui.project)) {
    ui.project = ALL_PROJECT;
  }
  if (userTriggered) showStatusDone(t('synced'));
  if (wantedCard !== null && (asked.has(wantedCard) || !CARD_NAME.test(wantedCard)) && showWantedCard()) return;

  if (!forceRender && deferForSelection()) {
    renderChrome();
    return;
  }
  const typingState = focusedReplyQuestionKey(getDisplayData());
  if (!forceRender && typingState.typing && !typingState.questionGone) {
    ui.dirtyWhileTyping = true;
    renderChrome();
    return;
  }
  ui.dirtyWhileTyping = false;
  if (!forceRender && deferForAim(getDisplayData())) {
    renderChrome();
    return;
  }
  render({ animateFlip: true });
}

async function loadMoreTasks() {
  if (loadingMoreTasks || !ui.data?.has_more_open_tasks || !ui.data.open_tasks_next_after) return;
  loadingMoreTasks = true;
  const seq = ++loadSeq;
  const reqEpoch = sessionEpoch;
  // A page that hears nothing is handed to a read of the whole board, which has its own waits and asks again.
  const unheard = () => {
    if (seq === loadSeq && reqEpoch === sessionEpoch) {
      markRead('board', false);
      load();
    }
    return false;
  };
  try {
    const { status, data } = await api(`/owner/state?tasks_after=${encodeURIComponent(ui.data.open_tasks_next_after)}`,
      undefined, { unheard });
    if (reqEpoch !== sessionEpoch || seq !== loadSeq) return;
    if (status === 401) {
      handleUnauthorized(reqEpoch);
      return;
    }
    if (status !== 200) return;
    const seen = new Set(ui.openTasks.map((tk) => tk.id_str));
    for (const tk of data.open_tasks ?? []) {
      if (!seen.has(tk.id_str)) {
        seen.add(tk.id_str);
        ui.openTasks.push(tk);
      }
    }
    ui.data.has_more_open_tasks = Boolean(data.has_more_open_tasks);
    ui.data.open_tasks_next_after = data.open_tasks_next_after;
    ui.taskPagesLoaded += 1;
    render();
  } finally {
    if (seq === loadSeq) loadingMoreTasks = false; // else the read that took its place still owes the page
  }
}

async function loadAudit(more = false) {
  const reqEpoch = sessionEpoch;
  const last = ui.audit.at(-1);
  const beforeId = more && last ? (last.id_str ?? String(last.id)) : '';
  const before = beforeId ? `&before=${encodeURIComponent(beforeId)}` : '';
  const { status, data } = await api(`/owner/audit?limit=100${before}`).catch(() => ({}));
  if (reqEpoch !== sessionEpoch) return;
  if (status === 401) {
    handleUnauthorized(reqEpoch);
    return;
  }
  markRead('activity', status === 200);
  if (status !== 200) return;
  // Keep older pages when polling the head of the activity feed.
  const overlap = !more && ui.audit.length > 100 && data.entries.length === 100
    ? ui.audit.findIndex(row => qIdStr(row) === qIdStr(data.entries.at(-1))) : -1;
  if (overlap >= 0) {
    ui.audit = data.entries.concat(ui.audit.slice(overlap + 1));
  } else {
    if (more && beforeId !== qIdStr(ui.audit.at(-1))) return;
    ui.audit = more ? ui.audit.concat(data.entries) : data.entries;
    ui.auditDone = data.entries.length < 100;
  }
  if (ui.view === 'activity' && !deferForSelection()) render();
}

// Model speed is read when its page opens and again after five minutes. One read carries every period, so a
// switch between them asks nothing.
let speedReadAt = 0;
async function loadSpeed() {
  const reqEpoch = sessionEpoch;
  speedReadAt = Date.now();
  const { status, data } = await api('/owner/speed').catch(() => ({}));
  if (reqEpoch !== sessionEpoch) return;
  if (status === 401) {
    handleUnauthorized(reqEpoch);
    return;
  }
  ui.speedFailed = status !== 200;
  markRead('speed', !ui.speedFailed);
  if (!ui.speedFailed) ui.speed = data;
  if (ui.view === 'speed' && !deferForSelection()) render();
}

function projectLabel(name) {
  const p = ui.data?.projects.find((x) => x.name === name);
  return p?.display_name || name;
}

const holderOf = (c, d = ui.data) => d?.agents.find((a) => a.id === c.holder);

function agentName(id) {
  if (!id) return t('holderOwner');
  const a = ui.data?.agents.find((x) => x.id === id);
  if (!a) return id;
  return a.revoked_at ? `${a.label} ${t('revokedMark')}` : a.label;
}

function actorName(actor) {
  return actor?.startsWith('agent:') ? agentName(actor.slice(6)) : named('actor_', actor);
}

// The page's words for a code the server keeps, or the code itself when there are none.
function named(prefix, code) {
  const key = prefix + String(code).replace(/\W/g, '_');
  const words = t(key);
  return words === key ? String(code) : words;
}

function allowsPerm(rule, value) {
  return rule === '*' || (Array.isArray(rule) && rule.includes(value));
}

function eligibleAgentsForProject(projectName) {
  return (ui.data?.agents ?? []).filter((a) => (
    !a.revoked_at &&
    allowsPerm(a.permissions?.projects, projectName) &&
    allowsPerm(a.permissions?.actions, 'fetch_replies') &&
    allowsPerm(a.permissions?.actions, 'ack_replies')
  ));
}

function visibleProjectSet(d = getDisplayData()) {
  return new Set((d?.projects ?? []).filter((p) => !p.hidden).map((p) => p.name));
}

function projectCounts(projectName, d = getDisplayData(), attention = null) {
  const visible = visibleProjectSet(d);
  const match = (proj) => (projectName === ALL_PROJECT ? visible.has(proj) : proj === projectName);
  const cards = (d?.cards ?? []).filter((c) => match(c.project));
  const standaloneQs = (d?.questions ?? []).filter((q) => q.source !== 'card_you' && match(q.project));
  const count = (state, predicate) => {
    const matches = cards.filter(predicate);
    if (attention) for (const c of matches) attention.add(state + ':' + cardId(c));
    return matches.length;
  };
  if (attention) for (const q of standaloneQs) attention.add('question:' + qIdStr(q));
  const you = count('you', c => c.state === 'you') + standaloneQs.length;
  const look = count('look', c => c.state === 'done' && c.look && !c.seen_at);
  const stop = count('stop', c => c.state === 'stopped');
  const doing = cards.filter((c) => c.state === 'doing').length;
  const queued = cards.filter((c) => c.state === 'queued').length;
  const waiting = cards.filter((c) => c.state === 'waiting').length;
  const todo = cards.filter((c) => c.state === 'todo').length;
  return { you, look, stop, doing, queued, waiting, todo };
}

// A project's icon: a picture, one of the "p-*" symbols in index.html, or another Lucide icon the server draws, with an
// optional colour ("rocket:blue"). A project without one gets the folder.
const PROJECT_ICONS = [...document.querySelectorAll('symbol[id^="p-"]')].map((el) => el.id.slice(2));

function projectIcon(value) {
  if (value?.startsWith('data:image/')) {
    const img = h('img', { class: 'nav-i pj-img', alt: '' });
    img.src = value;
    return img;
  }
  const [name, color] = (value ?? '').split(':');
  const icon = svgIcon(name && PROJECT_ICONS.includes(name) ? `p-${name}` : 'i-folder', 'nav-i');
  if (name && !PROJECT_ICONS.includes(name)) icon.firstChild.setAttribute('href', `/project-icons/${encodeURIComponent(name)}.svg#i`);
  if (color) icon.dataset.tint = color;
  return icon;
}

function selectProject(proj) {
  leaveCard();
  const changed = ui.view !== 'board' || ui.project !== proj;
  ui.view = 'board';
  ui.project = proj;
  remember('wb-tab', 'board');
  remember('wb-project', proj);
  render({ animateFlip: !changed });
  if (changed) $('mobile-projects').querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest', inline: 'center' });
}

// A row of tabs fades out on the left by what has scrolled off there, so nothing fades at the start.
for (const row of [$('mobile-projects'), $('mobile-views')]) {
  row.addEventListener('scroll', () => {
    row.style.setProperty('--fade-l', `${Math.min(22, Math.max(0, row.scrollLeft))}px`);
  }, { passive: true });
  // A tab the Tab key lands on is brought clear of the fades. The browser leaves one that already shows in part where
  // it is, and a swipe still coasting carries the row on after the key, so it is brought back once the row rests.
  // A finger or a wheel takes the row over.
  let keyed = null;
  const reveal = () => {
    if (keyed && keyed === document.activeElement) keyed.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };
  row.addEventListener('keyup', (ev) => {
    if (ev.key !== 'Tab') return;
    keyed = ev.target;
    reveal();
  });
  row.addEventListener('scrollend', reveal);
  for (const type of ['pointerdown', 'wheel']) row.addEventListener(type, () => { keyed = null; }, { passive: true });
}

function selectView(view) {
  leaveCard();
  ui.view = view;
  remember('wb-tab', view);
  if (view === 'activity') loadAudit();
  if (view === 'speed') loadSpeed();
  render({ animateFlip: false });
}

// Keyed sidebar buttons so ds.glide and ds.numberFlow persist across updates.
const sideNavRegistry = new Map();
let sideGlideHandle = null;

function ensureSideRow(navKey, { icon, label, count, tone, isActive, onClick }) {
  let rec = sideNavRegistry.get(navKey);
  if (!rec) {
    const nameEl = h('span', { class: 'nav-l' });
    const countEl = h('span');
    const btn = h('button', { type: 'button', class: 'nav-row', 'data-nav-key': navKey }, nameEl, countEl);
    rec = { btn, nameEl, countEl };
    btn.addEventListener('click', () => rec.onClick());
    sideNavRegistry.set(navKey, rec);
  }
  rec.onClick = onClick;
  if (rec.icon !== icon) {
    rec.iconEl?.remove();
    rec.iconEl = icon.startsWith('i-') ? svgIcon(icon, 'nav-i') : projectIcon(icon.slice('project '.length));
    rec.icon = icon;
    rec.btn.prepend(rec.iconEl);
  }
  rec.nameEl.textContent = label;
  if (ui.sideFolded) rec.btn.title = label;
  else rec.btn.removeAttribute('title');
  rec.btn.setAttribute('aria-current', isActive ? 'page' : 'false');
  rec.countEl.className = tone ? `pill pill-${tone}` : 'nav-n';
  rec.countEl.hidden = !count;
  if (count) setFlowCount(rec.countEl, count);
  return rec.btn;
}

// One number per project, only when something needs the owner. Colour names the most urgent reason.
function attentionBadge(counts) {
  return {
    count: counts.you + counts.stop + counts.look,
    tone: counts.you ? 'you' : counts.stop ? 'stop' : 'look',
  };
}

function attentionPill(counts) {
  const { count, tone } = attentionBadge(counts);
  return count ? h('span', { class: `pill pill-${tone}`, text: String(count) }) : null;
}

function syncSideGlide() {
  const scrollEl = $('side-scroll');
  const layerEl = $('side-glide');
  if (!scrollEl || !layerEl) return;
  const signedIn = Boolean(ui.data);
  if (!signedIn || $('side').hidden || drag?.up || sliding) { // while rows move, the open one wears its own ground
    scrollEl.dataset.glideActive = 'false';
    sideGlideHandle = glide(layerEl, null);
    return;
  }
  const activeBtn = scrollEl.querySelector('.nav-row[aria-current="page"]');
  if (!activeBtn || activeBtn.offsetParent === null) {
    scrollEl.dataset.glideActive = 'false';
    sideGlideHandle = glide(layerEl, null);
    return;
  }
  scrollEl.dataset.glideActive = 'true';
  sideGlideHandle = glide(layerEl, activeBtn);
}

if (typeof ResizeObserver === 'function' && $('side-scroll')) {
  new ResizeObserver(() => {
    if ($('side-scroll')?.dataset.glideActive === 'true') sideGlideHandle?.sync?.();
  }).observe($('side-scroll'));
}

function renderChrome() {
  syncComputers();
  document.documentElement.lang = ui.lang;
  const d = getDisplayData();
  const allCounts = projectCounts(ALL_PROJECT, d);
  const attention = allCounts.you + allCounts.look + allCounts.stop;
  document.title = (attention ? '(' + attention + ') ' : '') + t('title');
  syncNotificationControls();
  syncUndoStackLabel();
  syncLoadError();
  syncCardNote();
  for (const img of document.querySelectorAll('.brand-icon')) if (img.getAttribute('src') !== iconSrc()) img.src = iconSrc();
  const skipped = own().problems ?? [];
  $('settings-note').textContent = fill('settingsSkipped', { list: skipped.join(', ') });
  $('settings-note').hidden = !skipped.length;
  $('brand-name').textContent = t('title');
  $('brand-name-mobile').textContent = t('title');
  $('demo-badge-side').textContent = t('demoBadge');
  $('demo-badge-side').hidden = !IS_DEMO;
  $('demo-badge-mobile').textContent = t('demoBadge');
  $('demo-badge-mobile').hidden = !IS_DEMO;
  const [themeName, themeValue] = $('theme-side').children;
  themeName.textContent = t('appearance');
  themeValue.textContent = themeLabel();
  $('theme-top').textContent = themeLabel();
  const [langName, langValue] = $('lang-side').children;
  langName.textContent = t('languageLabel');
  langValue.textContent = t('language');
  $('shortcuts-side').firstElementChild.textContent = t('shortcutsTitle');
  $('lang-top').textContent = t('language');
  $('logout-side').textContent = IS_DEMO ? t('demoReset') : t('logout');
  $('logout-top').textContent = IS_DEMO ? t('demoReset') : t('logout');
  $('manage-projects').setAttribute('aria-label', t('manageProjects'));
  $('manage-projects').title = t('manageProjects');
  $('side-projects-label').textContent = t('projectsHeading');
  $('side-settings-label').textContent = t('settings');
  $('top-more').setAttribute('aria-label', t('moreMenu'));
  $('shortcuts-top').textContent = t('shortcutsTitle');
  $('find-top').textContent = t('findCards');
  $('update-message').textContent = t('newVersionAvailable');
  $('refresh-now').textContent = t('refreshNow');
  $('update-banner').hidden = !APP_VERSION || !ui.data?.asset_version || APP_VERSION === ui.data.asset_version;
  for (const [id, label] of [['cmdk-top', 'findCards'], ['all-projects', 'allProjects'], ['projects-sheet-close', 'close'],
    ['side', 'projectsHeading'], ['plist', 'projectsHeading'], ['vlist', 'viewsLabel'], ['compose-project', 'composeProject'],
    ['compose-agent', 'composeRecipient']]) {
    $(id).setAttribute('aria-label', t(label));
  }
  $('projects-sheet-title').textContent = t('allProjects');
  const [findName, findKeys] = $('find-side').children;
  findName.textContent = t('findCards');
  findKeys.textContent = /Mac|iP(?:hone|ad)/.test(navigator.platform) ? '\u2318K' : 'Ctrl K';
  $('pv-ext').textContent = t('openInNewTab');
  $('pv-close').textContent = t('close');
  $('compose-toggle').textContent = t('newTaskBtn');
  $('compose-cancel').textContent = t('close');
  $('compose-text').setAttribute('placeholder', t('newTaskPlaceholder'));
  $('compose-hint').textContent = t('newTaskHint');
  $('compose-send').textContent = t('send');
  $('cmdk-label').textContent = t('cmdkBtn');
  $('cmdk-input').setAttribute('placeholder', t('cmdkPlaceholder'));
  $('cmdk-close').textContent = t('close');
  $('shortcuts-title').textContent = t('shortcutsTitle');
  $('shortcuts-close').textContent = t('close');

  const signedIn = Boolean(d);
  // Signed in, and the first read failed: the sidebar keeps the name and the settings that need no board.
  const unreadBoard = !signedIn && Boolean(session) && unread.has('board');
  $('shell').classList.toggle('signed-in', signedIn || unreadBoard);
  $('shell').classList.toggle('side-folded', ui.sideFolded);
  $('side').hidden = !signedIn && !unreadBoard;
  for (const el of [$('side-projects-label').parentElement, ...['find', 'agents', 'activity', 'speed'].map((id) => $(`${id}-side`)), $('side-menu').querySelector('hr')]) {
    el.hidden = !signedIn;
  }
  $('logout-top').hidden = !signedIn && !unreadBoard;
  $('cmdk-top').hidden = !signedIn;
  $('shortcuts-top').hidden = !signedIn || !compactTop.matches;
  $('find-top').hidden = !signedIn || !compactTop.matches;
  $('mobile-nav').hidden = !signedIn;
  const hasVisibleProjects = signedIn && (d?.projects ?? []).some((p) => !p.hidden);
  $('compose-dock').hidden = !hasVisibleProjects;
  if (!hasVisibleProjects) forceCloseComposer(false);
  else if (composerOpen) syncComposerControls();

  const foldLabel = t(ui.sideFolded ? 'expandSidebar' : 'collapseSidebar');
  $('side-fold').setAttribute('aria-label', foldLabel);
  $('side-fold').setAttribute('aria-expanded', String(!ui.sideFolded));
  $('side-fold').title = foldLabel;
  if (!$('side-fold').firstChild) $('side-fold').append(svgIcon('i-panel', 'nav-i'));
  $('side-settings').title = ui.sideFolded ? t('settings') : '';

  if (!signedIn) {
    letGo(false);
    if (!unreadBoard && $('side-menu').matches(':popover-open')) $('side-menu').hidePopover();
    $('view-title').textContent = t('title');
    syncSideGlide();
    return;
  }

  const visibleProjects = d.projects.filter((p) => !p.hidden);
  const mainProjects = visibleProjects.filter((p) => !p.in_others);
  const otherProjects = visibleProjects.filter((p) => p.in_others);

  if (ui.view === 'board') {
    $('view-title').textContent = ui.project === ALL_PROJECT ? t('allFocus') : projectLabel(ui.project);
  } else if (ui.view === 'questions') {
    $('view-title').textContent = t('tabQuestions');
  } else if (ui.view === 'agents') {
    $('view-title').textContent = t('tabAgents');
  } else if (ui.view === 'speed') {
    $('view-title').textContent = t('tabSpeed');
  } else {
    $('view-title').textContent = t('tabActivity');
  }

  const liveNavKeys = new Set();

  // Focus and the inbox first, then projects. Rows are keyed so focus, the glide and counters survive a refresh.
  const sideRow = (key, row) => {
    liveNavKeys.add(key);
    return ensureSideRow(key, row);
  };
  const inboxCount = d.questions.length + (d.open_tasks_total ?? ui.openTasks.length);
  const views = [
    ['questions', t('tabQuestions'), inboxCount],
    ['agents', t('tabAgents'), d.agents.filter((a) => !a.revoked_at).length],
    ['activity', t('tabActivity'), 0],
    ['speed', t('tabSpeed'), 0],
  ];
  // On a desktop the pages an owner rarely opens are in the Settings menu.
  for (const [id, label, count] of views.slice(1)) {
    const row = $(`${id}-side`);
    row.firstElementChild.textContent = label;
    if (row.children[1]) row.children[1].textContent = count || '';
    row.setAttribute('aria-current', ui.view === id ? 'page' : 'false');
  }
  $('side-settings').setAttribute('aria-current', views.slice(1).some(([id]) => ui.view === id) ? 'page' : 'false');
  syncChildList($('vlist'), [
    sideRow(`proj:${ALL_PROJECT}`, {
      icon: 'i-focus',
      label: t('allFocus'),
      ...attentionBadge(allCounts),
      isActive: ui.view === 'board' && ui.project === ALL_PROJECT,
      onClick: () => selectProject(ALL_PROJECT),
    }),
    sideRow('view:questions', {
      icon: 'i-inbox', label: t('tabQuestions'), count: inboxCount, isActive: ui.view === 'questions', onClick: () => selectView('questions'),
    }),
  ]);

  const projectRow = (p) => sideRow(`proj:${p.name}`, {
    icon: `project ${p.icon ?? ''}`,
    label: p.display_name || p.name,
    ...attentionBadge(projectCounts(p.name, d)),
    isActive: ui.view === 'board' && ui.project === p.name,
    onClick: () => selectProject(p.name),
  });
  syncChildList($('plist'), mainProjects.map(projectRow));

  // Collapsible Others group. While closed, its row carries the attention of the projects inside.
  const pothers = $('pothers');
  if (otherProjects.length) {
    let list = pothers.querySelector(':scope > .nav-list');
    if (!list) {
      list = h('div', { class: 'nav-list', id: 'pothers-list' });
      sortByHand(list, $('side-scroll'));
      pothers.replaceChildren(h('button', {
        type: 'button',
        class: 'nav-row pothers-btn',
        'data-ds-instant': true,
        'aria-controls': 'pothers-list',
        onclick: () => { ui.othersOpen = !ui.othersOpen; renderChrome(); },
      }, svgIcon('i-chev', 'nav-i'), h('span', { class: 'nav-l' }), h('span')), list);
    }
    const [toggle] = pothers.children;
    const [, label, badge] = toggle.children;
    const sum = { you: 0, stop: 0, look: 0 };
    for (const p of otherProjects) {
      const c = projectCounts(p.name, d);
      for (const k of Object.keys(sum)) sum[k] += c[k];
    }
    const { count, tone } = attentionBadge(sum);
    toggle.setAttribute('aria-expanded', String(ui.othersOpen));
    label.textContent = t('othersGroup');
    badge.className = `pill pill-${tone}`;
    badge.textContent = String(count);
    badge.hidden = ui.othersOpen || !count;
    list.hidden = !ui.othersOpen;
    syncChildList(list, otherProjects.map(projectRow));
  } else {
    pothers.replaceChildren();
  }

  for (const key of [...sideNavRegistry.keys()]) {
    if (!liveNavKeys.has(key)) sideNavRegistry.delete(key);
  }

  // Keep the actual focused tab through badge updates and reordering.
  const buttons = [...$('mobile-projects').children, ...$('mobile-views').children];
  const mobile = new Map(buttons.map(btn => [btn.dataset.mobileKey, btn]));
  const tab = (key, cls, onclick, selected, label, pill) => {
    const btn = mobile.get(key) ?? h('button', {
      type: 'button', class: cls, 'data-ds-instant': true, 'data-mobile-key': key, onclick,
    });
    if (selected !== null) btn.setAttribute('aria-selected', String(selected));
    btn.replaceChildren(label);
    if (pill) btn.append(pill);
    return btn;
  };
  const projectTab = (name, label, counts) => tab(`project:${name}`, 'mtab', () => selectProject(name),
    ui.view === 'board' && ui.project === name, label, attentionPill(counts));
  syncChildList($('mobile-projects'), [
    projectTab(ALL_PROJECT, t('allFocus'), allCounts),
    ...visibleProjects.map(p => projectTab(p.name, p.display_name || p.name, projectCounts(p.name, d))),
  ]);
  syncChildList($('mobile-views'), [
    ...views.map(([id, label, count]) => tab(`view:${id}`, 'mview', () => selectView(id),
      ui.view === id, count ? `${label} (${count})` : label)),
    tab('manage', 'mview', openProjectsDialog, null, t('manageProjects')),
  ]);

  if ($('projects-dialog').open) syncProjectRows();
  // The list changed under the row in hand: what is seen no longer says where it would land.
  if (drag?.up && !sameList([...drag.list.children], drag.rows.map((r) => r.el))) letGo(false);
  syncSideGlide();
}

// ---- Projects in the owner's order: a row is dragged in the sidebar or in Manage projects, or moved there by Up and Down.
// The new order shows at once and is saved against the one it came from, so it never overwrites an order set elsewhere. ----
const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const projectNames = () => ui.data.projects.map((p) => p.name);
function inOrder(projects, names) {
  const at = new Map(names.map((name, i) => [name, i]));
  return [...projects].sort((a, b) => (at.get(a.name) ?? names.length) - (at.get(b.name) ?? names.length));
}

let orderWrite = null; // the save under way: { want, again }. A move made meanwhile is saved after it.
let orderToast = 0;
let sliding = 0;

// Rows go from where they are seen to the places `change` gives them.
function slideRows(change) {
  sliding += 1;
  flip(document.querySelectorAll('#plist > *, #pothers-list > *, #projects-list > *'), change, { scale: false }).finally(() => {
    sliding -= 1;
    if (sliding) return;
    for (const row of document.querySelectorAll('.sorting-row')) if (row !== drag?.row) row.classList.remove('sorting-row');
    syncSideGlide();
  });
}

function showOrder(names, tidy) {
  slideRows(() => {
    tidy?.();
    ui.data.projects = inOrder(ui.data.projects, names);
    renderChrome();
  });
}

// Said over an open dialog too. What its button does is only right for the order on show now.
function sayOrder(message, label, run) {
  undoStack.dismiss(orderToast, 'replaced');
  const shown = projectNames();
  orderToast = undoStack.push(message, label && { action: { label: t(label), run: () => {
    if (!ui.data) return;
    if (sameList(projectNames(), shown)) run();
    else sayOrder(t('projectOrderChanged'));
  } } });
}

function setOrder(names, message, { back = true, tidy } = {}) {
  const from = projectNames();
  showOrder(names, tidy);
  if (back) sayOrder(message, 'undo', () => setOrder(from, t('undone'), { back: false }));
  else sayOrder(message);
  saveOrder(from, names, () => setOrder(names, message, { back }));
}

// Puts a project before or after another one. `place` is where that is in the list the owner moved it in.
function moveProject(name, beside, after, place, tidy) {
  const names = projectNames().filter((x) => x !== name);
  names.splice(names.indexOf(beside) + (after ? 1 : 0), 0, name);
  setOrder(names, fill('projectMoved', { name: projectLabel(name), n: place }), { tidy });
}

async function saveOrder(base, want, again) {
  if (orderWrite) {
    Object.assign(orderWrite, { want, again });
    return;
  }
  const write = orderWrite = { want, again };
  const epoch = sessionEpoch;
  let status = 200;
  let order;
  while (status === 200 && !sameList(base, write.want)) {
    order = write.want;
    ({ status } = await api('/owner/projects', { action: 'reorder', order, base_order: base }));
    if (epoch !== sessionEpoch) return;
    if (status === 200) base = order;
  }
  orderWrite = null;
  if (status === 401) {
    handleUnauthorized(epoch);
    return;
  }
  if (status !== 200) {
    undoStack.dismiss(orderToast, 'replaced');
    showOrder(base);
  }
  await load({ preservePages: true });
  // Without an answer the board may still have saved it: what was just read tells.
  if (status === 200 || epoch !== sessionEpoch || orderWrite || sameList(projectNames(), write.want)) return;
  // Trying again starts from the order on show, so only from one the owner knows: where it began, or what was sent.
  const known = sameList(projectNames(), base) || sameList(projectNames(), order);
  if (status === 409 || !known) sayOrder(t('projectOrderChanged'));
  else sayOrder(t('projectOrderFailed'), 'tryAgain', write.again);
}

// Press and move with a mouse; hold still first with a finger, so that a swipe still scrolls. The row stays under the
// pointer and the others make room where it would land. Escape, or letting go well beside the list, puts it back.
const HOLD_MS = 350;
const DRAG_SLACK = 6;
let drag = null;
let dropped = false;

function sortByHand(list, scroller, skip = null) {
  list.addEventListener('pointerdown', (ev) => {
    if (drag || !ev.isPrimary || ev.button !== 0 || (skip && ev.target.closest(skip))) return;
    const row = [...list.children].find((el) => el.contains(ev.target));
    if (!row) return;
    drag = { list, scroller, row, id: ev.pointerId, touch: ev.pointerType !== 'mouse', x: ev.clientX, y: ev.clientY, x0: ev.clientX, y0: ev.clientY, up: false };
    if (drag.touch) drag.timer = setTimeout(pickUp, HOLD_MS);
  });
  // A finger on a list that is still coasting cannot be kept from scrolling it, so it picks nothing up.
  list.addEventListener('touchstart', (ev) => { if (!ev.cancelable && !drag?.up) letGo(false); }, { passive: true });
  // In place before the finger lands: a listener added later could no longer keep the page from scrolling.
  list.addEventListener('touchmove', (ev) => { if (drag?.up) ev.preventDefault(); }, { passive: false });
  list.addEventListener('contextmenu', (ev) => { if (drag?.touch) ev.preventDefault(); });
  list.addEventListener('dragstart', (ev) => ev.preventDefault());
}

function pickUp() {
  const { list, scroller, row } = drag;
  const rows = [...list.children].map((el) => ({ el, top: el.offsetTop, height: el.offsetHeight }));
  const from = rows.findIndex((r) => r.el === row);
  if (from < 0) {
    letGo(false);
    return;
  }
  Object.assign(drag, { up: true, rows, from, to: from, start: drag.y + scroller.scrollTop, gap: rows.length > 1 ? rows[1].top - rows[0].top - rows[0].height : 0 });
  document.documentElement.classList.add('sorting');
  row.classList.add('sorting-row');
  try { list.setPointerCapture(drag.id); } catch { /* the pointer has just gone */ }
  syncSideGlide();
  drag.frame = requestAnimationFrame(scrollAtEdge);
}

function carry() {
  const { rows, from, scroller, x, y, start, gap } = drag;
  const own = rows[from], last = rows.at(-1), box = scroller.getBoundingClientRect();
  const want = y + scroller.scrollTop - start;
  const by = Math.max(rows[0].top - own.top, Math.min(last.top + last.height - own.top - own.height, want));
  drag.past = Math.sign(want - by);
  const passed = ({ top, height }, i) => (i < from ? own.top + by < top + height / 2 : own.top + own.height + by > top + height / 2);
  let to = from;
  if (x > box.left - 60 && x < box.right + 60) {
    const above = rows.findIndex((r, i) => i < from && passed(r, i));
    to = above >= 0 ? above : rows.findLastIndex((r, i) => i === from || (i > from && passed(r, i)));
  }
  drag.to = to;
  own.el.style.translate = `0 ${by}px`;
  for (const [i, { el }] of rows.entries()) {
    if (i === from) continue;
    const room = i >= to && i < from ? 1 : i > from && i <= to ? -1 : 0;
    el.style.translate = `0 ${room * (own.height + gap)}px`;
  }
}

// Near an edge of a long list it scrolls on, until the row stands at the end.
function scrollAtEdge() {
  if (!drag?.up) return;
  const { scroller, y } = drag, box = scroller.getBoundingClientRect();
  const near = (space) => Math.max(0, Math.min(1, 1 - space / 56));
  const step = Math.round(14 * (near(box.bottom - y) - near(y - box.top)));
  if (step && Math.sign(step) !== drag.past) {
    scroller.scrollTop += step;
    carry();
  }
  drag.frame = requestAnimationFrame(scrollAtEdge);
}

function letGo(keep) {
  const d = drag;
  if (!d) return;
  drag = null;
  clearTimeout(d.timer);
  if (!d.up) return;
  cancelAnimationFrame(d.frame);
  dropped = true;
  const tidy = () => {
    document.documentElement.classList.remove('sorting');
    for (const { el } of d.rows) el.style.translate = '';
  };
  const name = (i) => d.rows[i].el.dataset.project ?? d.rows[i].el.dataset.navKey.slice('proj:'.length);
  if (keep && d.to !== d.from) moveProject(name(d.from), name(d.to), d.to > d.from, d.to + 1, tidy);
  else slideRows(tidy);
}

document.addEventListener('pointermove', (ev) => {
  if (ev.pointerId !== drag?.id) return;
  drag.x = ev.clientX;
  drag.y = ev.clientY;
  if (!drag.touch && !ev.buttons) letGo(false); // it was let go where the page could not see it
  else if (drag.up) carry();
  else if (Math.hypot(drag.x - drag.x0, drag.y - drag.y0) >= DRAG_SLACK) {
    if (drag.touch) letGo(false);
    else pickUp();
  }
});
document.addEventListener('pointerup', (ev) => { if (ev.pointerId === drag?.id) letGo(true); });
document.addEventListener('pointercancel', (ev) => { if (ev.pointerId === drag?.id) letGo(false); });
window.addEventListener('blur', () => letGo(false));
// The click that ends a drag opens nothing.
document.addEventListener('pointerdown', () => { dropped = false; }, true);
document.addEventListener('click', (ev) => {
  if (!dropped || !ev.detail) return;
  dropped = false;
  ev.preventDefault();
  ev.stopImmediatePropagation();
}, true);
document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Escape' || !drag?.up) return;
  ev.preventDefault();
  ev.stopImmediatePropagation();
  letGo(false);
}, true);
sortByHand($('plist'), $('side-scroll'));
sortByHand($('projects-list'), $('projects-dialog'), 'button, input');


// Phones: every project on one sheet, so the last of a long row of tabs is one press away.
function openProjectsSheet() {
  const d = getDisplayData();
  if (!d) return;
  const sheet = $('projects-sheet');
  const row = (name, label, icon) => h('button', {
    type: 'button',
    class: 'nav-row',
    'aria-current': ui.view === 'board' && ui.project === name ? 'page' : 'false',
    onclick: () => { closeSheet(sheet); selectProject(name); },
  }, icon, h('span', { class: 'nav-l', text: label }), attentionPill(projectCounts(name, d)));
  $('projects-sheet-list').replaceChildren(
    row(ALL_PROJECT, t('allFocus'), svgIcon('i-focus', 'nav-i')),
    ...d.projects.filter((p) => !p.hidden).map((p) => row(p.name, p.display_name || p.name, projectIcon(p.icon))));
  openSheet(sheet, $('all-projects'));
}
$('all-projects').addEventListener('click', openProjectsSheet);
$('projects-sheet-close').addEventListener('click', () => closeSheet($('projects-sheet')));

// Preserve DOM identity and NEVER move an element containing document.activeElement (prevents focus/IME loss).
function syncChildList(parent, nextNodes) {
  const nextSet = new Set(nextNodes);
  for (const cur of [...parent.children]) {
    if (!nextSet.has(cur)) cur.remove();
  }
  const active = document.activeElement;
  const anchorIdx = active && parent.contains(active)
    ? nextNodes.findIndex((node) => node.parentNode === parent && node.contains(active))
    : -1;
  if (anchorIdx >= 0) {
    const anchor = nextNodes[anchorIdx];
    let beforeRef = anchor;
    for (let i = anchorIdx - 1; i >= 0; i -= 1) {
      const node = nextNodes[i];
      if (node.parentNode !== parent || node.nextSibling !== beforeRef) {
        parent.insertBefore(node, beforeRef);
      }
      beforeRef = node;
    }
    let afterRef = anchor.nextSibling;
    for (let i = anchorIdx + 1; i < nextNodes.length; i += 1) {
      const node = nextNodes[i];
      if (node === afterRef) {
        afterRef = afterRef.nextSibling;
      } else {
        parent.insertBefore(node, afterRef);
      }
    }
    return;
  }
  let cursor = parent.firstElementChild;
  for (const node of nextNodes) {
    if (cursor === node) {
      cursor = cursor.nextElementSibling;
    } else {
      parent.insertBefore(node, cursor);
    }
  }
}

// Keyed board registries for persistent cards, 2-layer autoHeight, and decoupled FLIP.
let boardHost = null;
let boardLastProject = null;
const switchingProject = () => boardLastProject !== null && boardLastProject !== ui.project;
const sectionRegistry = new Map();
const cardRegistry = new Map();
const standaloneQRegistry = new Map();
const activeAutoHeightCards = new Set();

function teardownBoardRegistry() {
  for (const entry of [...cardRegistry.values(), ...standaloneQRegistry.values()]) {
    entry.autoHeightApi?.destroy?.();
  }
  cardRegistry.clear();
  sectionRegistry.clear();
  standaloneQRegistry.clear();
  activeAutoHeightCards.clear();
  // Keep only the project sections that still hold a draft, detached from the old board.
  for (const [project, box] of todoBoxes) {
    if (box.input?.value) box.sec.remove();
    else todoBoxes.delete(project);
  }
  boardHost = null;
  boardLastProject = null;
}

function render({ animateFlip = false } = {}) {
  clearAim();
  syncTodoWarning();
  applyTheme();
  renderChrome();
  const main = $('main');
  if (!ui.data || ui.view === 'board') listView = null;
  main.classList.toggle('wide', ui.view === 'agents' || ui.view === 'activity');
  const d = getDisplayData();
  if (!d) {
    teardownBoardRegistry();
    if (session && unread.has('board')) { // signed in, and the line above says what is wrong
      main.replaceChildren();
      return;
    }
    main.replaceChildren(h('div', { class: 'panel sign-in-box' },
      h('img', { src: iconSrc(), alt: '', width: 48, height: 48 }),
      h('h2', { text: fill('signInTitle', { name: t('title') }) }),
      ui.error ? h('p', { class: 'error-text', text: ui.error }) : null,
      h('p', { class: 'muted', text: t('signInBody') }),
      recoveredTodos.length > 0 && h('details', { id: 'todo-recovery' },
        h('summary', { text: t('recoverTodos') }),
        h('p', { class: 'muted', text: t('recoverTodoHint') }),
        ...recoveredTodos.map(({ project, title }) => h('label', {}, project,
          h('textarea', { readonly: true, rows: 2, autocomplete: 'off', text: title }))),
        h('button', { type: 'button', class: 'ghost-btn', text: t('discardTask'), onclick: discardRecoveredTodos })),
      recoveredTask && h('details', { id: 'task-recovery' },
        h('summary', { text: t('recoverTask') }),
        h('p', { class: 'muted', text: t(recoveredTask.sending ? 'recoverSending' : 'recoverUnsent') }),
        h('textarea', { id: 'recovered-task', readonly: true, rows: 4, autocomplete: 'off',
          'aria-label': t('recoverTask'), text: recoveredTask.text }),
        h('button', { type: 'button', class: 'ghost-btn', text: t('discardTask'), onclick: discardRecoveredTask })),
      h('a', { class: 'ghost-btn demo-entry-btn', href: '/demo', text: t('tryDemo') })));
    return;
  }
  if (ui.view === 'board') {
    const canFlip = animateFlip
      && boardHost?.isConnected
      && main.contains(boardHost)
      && boardLastProject === ui.project
      && !prefersReducedMotion();
    if (canFlip) {
      const targets = [...boardHost.querySelectorAll('.card[data-card], .card[data-question]')].filter((el) => {
        if (activeAutoHeightCards.has(el)) return false;
        const outer = el.querySelector(':scope > .card-body-outer');
        if (outer && typeof outer.getAnimations === 'function' && outer.getAnimations().length > 0) return false;
        return true;
      });
      // A section goes as one, its heading and its ground with its cards: a heading that jumped ahead lay under the cards
      // still on their way. A card then slides by what is left, measured once its section has its first frame.
      const sections = [...boardHost.children];
      const parts = () => boardHost.querySelectorAll('.sec-head, .batch-row, .card');
      const had = new Set(parts());
      flip(targets, async () => {
        flip(sections, () => syncBoardView(d, main), { scale: false });
        await null;
      }, { scale: true, scaleCorrect: true });
      // What is new fades in, faint while a heading on its way down still passes over it.
      for (const el of parts()) if (!had.has(el)) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 300, easing: 'ease-in' });
    } else {
      syncBoardView(d, main);
    }
    boardLastProject = ui.project;
    return;
  }
  teardownBoardRegistry();
  syncListView(main, d);
}

function findCardQuestion(c, d = getDisplayData()) {
  return (d?.questions ?? []).find((q) => (
    q.project === c.project && q.key === c.key && q.source === 'card_you'
  )) ?? (d?.questions ?? []).find((q) => q.project === c.project && q.key === c.key) ?? null;
}

function renderStepsRing(steps) {
  const total = steps.length;
  const doneCount = steps.filter((s) => s.status === 'done').length;
  const hasStop = steps.some((s) => s.status === 'stop');
  const isDone = doneCount === total;
  const r = 6.5;
  const circ = 2 * Math.PI * r;
  const filled = total ? (doneCount / total) * circ : 0;
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 18 18');
  svg.setAttribute('aria-hidden', 'true');
  const track = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
  track.setAttribute('class', 'sr-t');
  track.setAttribute('cx', '9');
  track.setAttribute('cy', '9');
  track.setAttribute('r', String(r));
  svg.append(track);
  if (doneCount > 0) {
    const arc = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    arc.setAttribute('class', 'sr-f');
    arc.setAttribute('cx', '9');
    arc.setAttribute('cy', '9');
    arc.setAttribute('r', String(r));
    arc.setAttribute('transform', 'rotate(-90 9 9)');
    arc.setAttribute('stroke-dasharray', `${filled.toFixed(2)} ${circ.toFixed(2)}`);
    svg.append(arc);
  }
  return h('span', { class: `steps-ring${isDone ? ' is-done' : hasStop ? ' is-stop' : ''}` },
    svg,
    h('span', { class: 'num', text: `${doneCount}/${total}` }),
    h('span', { class: 'sr-only', text: ` ${t('stepsLabel')}` }));
}

function renderStepsList(steps, project) {
  return h('ul', { class: 'steps-list' }, ...steps.map((s) => {
    const iconId = s.status === 'done' ? 'i-step-done' : s.status === 'doing' ? 'i-step-doing' : s.status === 'stop' ? 'i-step-stop' : 'i-step-todo';
    const statusText = t(`step_${s.status}`) || s.status;
    return h('li', { class: `step-row s-${s.status}` },
      svgIcon(iconId, `step-ic s-${s.status}`),
      h('span', { class: 'sr-only', text: `${statusText}: ` }),
      h('span', { class: 'step-name' }, saidText(s.name, project)),
      s.total ? h('span', { class: 'num muted', text: `${s.done ?? 0}/${s.total}` }) : null,
      s.why ? h('span', { class: 'step-why' }, saidText(s.why, project)) : null);
  }));
}

// One line of progress: how many are done and the step the owner would ask about. Pressed, every step.
function renderStepsBox(steps, project, id) {
  const said = (text) => nameCards(String(text ?? ''), project);
  const stuck = steps.findIndex((s) => s.status === 'stop');
  const doing = steps.filter((s) => s.status === 'doing');
  const next = steps.find((s) => s.status === 'todo');
  const now = stuck >= 0 ? fill('stepStuck', { n: stuck + 1, why: said(steps[stuck].why || steps[stuck].name) })
    : doing.length ? fill(doing.length > 1 ? 'stepsDoing' : 'stepDoing', { name: said(doing[0].name), n: doing.length - 1 })
      : next ? fill('stepNext', { name: said(next.name) }) : '';
  return cardFold(id, 'steps', { class: 'steps-box' },
    [renderStepsRing(steps), now && h('span', { class: `steps-now${stuck >= 0 ? ' is-stop' : ''}`, text: now })],
    renderStepsList(steps, project));
}

function renderDecisionBox(c, q, cardEl, { ask = q?.body || c.ask, compared = [] } = {}) {
  const suggestText = q?.suggest || c.suggest;
  const options = (q?.options?.length ? q.options : c.options) ?? [];
  const qKey = qIdStr(q);

  const box = h('div', { class: 'decision-box', 'data-qkey': qKey || '' });
  const shown = (text) => shownWord(q, text);
  if (ask) box.append(askLine(shown(ask), c.project));
  // A suggestion that is one of the options is said by that option's own button. Any other keeps its line, and marks none.
  const picked = qKey ? suggestedOption({ suggest: suggestText, options }) : null;
  const suggestEl = suggestText && !picked && shortLinks(h('div', { class: 'suggest-line' },
    h('span', { class: 'suggest-lab', text: t('suggestLabel') }),
    h('span', {}, linkedText(suggestText, c.project))));

  if (!qKey) {
    if (suggestEl) box.append(suggestEl);
    return box;
  }

  const key = draftKey(q);
  const earlier = earlierDrafts(q);
  const note = earlier.length ? t('questionSuperseded') : replyNote(q);
  const statusEl = h('span', { class: note ? 'reply-status bad' : 'reply-status', role: 'status', text: note });
  if (earlier.length) {
    for (const id of earlier) statusEl.append('\n' + fill('earlierDraft', { text: ui.drafts.get(id) }));
    statusEl.append(h('button', { type: 'button', class: 'ghost-btn', text: t('close'), onclick: () => {
      for (const id of earlier) ui.drafts.delete(id);
      dropReplyNote(q);
      persistDrafts();
      render();
    } }));
  }
  const textarea = h('textarea', {
    placeholder: t('replyPlaceholder'),
    maxlength: 4000,
    rows: 1,
    'data-qkey': qKey,
    oninput: (ev) => {
      if (ev.target.value) ui.drafts.set(key, ev.target.value);
      else ui.drafts.delete(key);
      persistDrafts();
    },
    onblur: () => { if (ui.dirtyWhileTyping) load(); },
  });
  textarea.value = ui.drafts.get(key) ?? '';
  const previous = cardEl?.querySelector('textarea[data-qkey]');
  if (previous?.dataset.qkey === qKey && previous.value === textarea.value) {
    textarea.setSelectionRange(previous.selectionStart, previous.selectionEnd, previous.selectionDirection);
  }

  if (options.length) {
    const inOrder = picked ? [picked, ...options.filter((opt) => opt !== picked)] : options;
    box.append(h('div', { class: 'opt-row' }, ...inOrder.map((opt) => {
      const name = shortName(opt, options, compared);
      const btn = h('button', {
        type: 'button',
        class: opt === picked ? 'opt-btn opt-suggested' : 'opt-btn',
        title: name === opt ? null : shown(opt),
        onclick: (ev) => {
          ev.stopPropagation();
          queueReplyWithUndo({
            q,
            payload: { option: opt },
            answerPreview: opt,
            buttonEl: btn,
            cardEl,
          });
        },
      }, shown(name), opt === picked && h('span', { class: 'sr-only', text: t('suggestedChoice') }));
      return btn;
    })));
  }

  if (suggestEl) box.append(suggestEl);

  const sendBtn = h('button', { type: 'submit', class: 'soft-btn', text: t('send') });
  const form = h('form', {
    class: 'reply-form',
    onsubmit: (ev) => {
      ev.preventDefault();
      const text = textarea.value.trim();
      if (!text) return;
      queueReplyWithUndo({
        q,
        payload: { text },
        answerPreview: text,
        buttonEl: sendBtn,
        cardEl,
      });
    },
  }, textarea, sendBtn, statusEl);
  box.append(form);
  // An answer on its way keeps the form locked when the board is drawn again.
  if (pendingReplies.get(qKey)?.state === 'sending') {
    for (const el of box.querySelectorAll('button, textarea')) el.disabled = true;
  }
  return box;
}

function parseHttpsPreviewUrl(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return u;
  } catch {
    return null;
  }
}

function resolvePreviewTarget(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const trimmed = raw.trim();
  if (IS_DEMO) {
    const href = STATIC_DEMO ? '.' + DEMO_PREVIEW_PATH : DEMO_PREVIEW_PATH;
    if (trimmed === DEMO_PREVIEW_PATH || trimmed === href) return { href, allowDrawer: true };
    const u = parseHttpsPreviewUrl(trimmed);
    return u ? { href: u.toString(), allowDrawer: false } : null;
  }
  const u = parseHttpsPreviewUrl(trimmed);
  if (!u) return null;
  const allowDrawer = u.origin !== location.origin && (ui.data?.preview_origins ?? []).includes(u.origin);
  return { href: u.toString(), allowDrawer };
}

// Vaul-style native Top Layer side preview drawer (<dialog class="ds-drawer">).
let pvTriggerEl = null;
let pvTriggerCardId = null;

function clearDrawerHandleDrag() {
  const el = $('pv-drawer');
  if (el) delete el.dataset.handleDrag;
}

function onPreviewClosed() {
  clearDrawerHandleDrag();
  $('pv-frame')?.setAttribute('src', 'about:blank');
  if (pvTriggerEl && !pvTriggerEl.isConnected && pvTriggerCardId) {
    const fallback = document.querySelector(`[data-card="${CSS.escape(pvTriggerCardId)}"] [data-preview-open]`)
      || document.querySelector(`[data-card="${CSS.escape(pvTriggerCardId)}"] .card-top`);
    fallback?.focus?.({ preventScroll: true });
  }
  pvTriggerEl = null;
  pvTriggerCardId = null;
}

const pvDrawerApi = drawer($('pv-drawer'), {
  stage: $('shell'),
  side: 'right',
  onClose: onPreviewClosed,
});

const pvHandleEl = $('pv-drawer')?.querySelector('[data-ds-drawer-handle]');
if (pvHandleEl) {
  pvHandleEl.addEventListener('pointerdown', (ev) => {
    if (ev.button !== undefined && ev.button !== 0) return;
    $('pv-drawer').dataset.handleDrag = '1';
  });
  window.addEventListener('pointerup', clearDrawerHandleDrag);
  window.addEventListener('pointercancel', clearDrawerHandleDrag);
}

// The left edge sets the width and keeps it for the next preview; dragged back to the full window, or double-clicked, it
// follows the window again.
const PV_WIDTH_KEY = 'wb-preview-width';
const PV_MIN = 420;
const pvResizeEl = $('pv-resize');
let pvWidth = NaN;
try { if (!IS_DEMO) pvWidth = Number.parseFloat(localStorage.getItem(PV_WIDTH_KEY)); } catch { /* storage is off */ }
function setPreviewWidth(px, { keep = false } = {}) {
  const el = $('pv-drawer');
  const width = Number.isFinite(px) ? Math.round(Math.max(PV_MIN, Math.min(innerWidth, px))) : innerWidth;
  const full = width >= innerWidth - 4;
  if (full) el.style.removeProperty('--pv-width');
  else el.style.setProperty('--pv-width', `${width}px`);
  pvResizeEl.setAttribute('aria-valuenow', String(full ? innerWidth : width));
  pvResizeEl.setAttribute('aria-valuemax', String(innerWidth));
  if (!keep) return;
  pvWidth = full ? NaN : width;
  if (IS_DEMO) return;
  try {
    if (full) localStorage.removeItem(PV_WIDTH_KEY);
    else localStorage.setItem(PV_WIDTH_KEY, String(width));
  } catch { /* storage is off: the width lasts until the reload */ }
}
pvResizeEl.addEventListener('pointerdown', (ev) => {
  if (ev.button !== 0) return;
  ev.preventDefault();
  ev.stopPropagation(); // the drawer's own drag closes it
  const el = $('pv-drawer');
  const from = el.getBoundingClientRect().width + ev.clientX;
  const move = (e) => setPreviewWidth(from - e.clientX);
  const end = () => {
    delete el.dataset.resizing;
    pvResizeEl.removeEventListener('pointermove', move);
    setPreviewWidth(el.getBoundingClientRect().width, { keep: true });
  };
  el.dataset.resizing = '1';
  pvResizeEl.setPointerCapture(ev.pointerId);
  pvResizeEl.addEventListener('pointermove', move);
  pvResizeEl.addEventListener('lostpointercapture', end, { once: true });
});
pvResizeEl.addEventListener('dblclick', () => setPreviewWidth(NaN, { keep: true }));
pvResizeEl.addEventListener('keydown', (ev) => {
  const now = $('pv-drawer').getBoundingClientRect().width;
  const next = { ArrowLeft: now + 24, ArrowRight: now - 24, Home: NaN, End: PV_MIN }[ev.key];
  if (next === undefined) return;
  ev.preventDefault();
  setPreviewWidth(next, { keep: true });
});

function openPreview(title, url, triggerEl = document.activeElement, triggerCardId = null) {
  const target = resolvePreviewTarget(url);
  if (!target || !target.allowDrawer) return;
  pvTriggerEl = triggerEl instanceof HTMLElement ? triggerEl : null;
  pvTriggerCardId = triggerCardId;
  setPreviewWidth(pvWidth);
  pvResizeEl.setAttribute('aria-label', t('previewResize'));
  pvResizeEl.title = t('previewResizeHint');
  $('pv-title').textContent = title || t('previewDrawerTitle');
  $('pv-ext').setAttribute('href', target.href);
  const frame = $('pv-frame');
  if (frame.getAttribute('src') !== target.href) frame.setAttribute('src', target.href);
  pvDrawerApi?.open(pvTriggerEl || document.activeElement);
}

function closePreview({ restoreFocus = true } = {}) {
  if ($('pv-drawer')?.open) {
    pvDrawerApi?.close({ restoreFocus });
  } else {
    clearDrawerHandleDrag();
    $('pv-frame')?.setAttribute('src', 'about:blank');
  }
}

function renderPreviewControl(c) {
  const target = resolvePreviewTarget(c.preview_url);
  if (!target) return null;
  const id = cardId(c);
  if (target.allowDrawer) {
    return h('button', {
      type: 'button',
      class: 'pv-pill',
      'data-preview-open': '1',
      text: t('previewLink'),
      onclick: (ev) => {
        ev.stopPropagation();
        openPreview(c.title, target.href, ev.currentTarget, id);
      },
    });
  }
  return h('a', {
    class: 'pv-pill',
    href: target.href,
    target: '_blank',
    rel: 'noopener noreferrer',
    'data-preview-ext': '1',
    text: t('previewLink'),
    onclick: (ev) => { ev.stopPropagation(); },
  });
}

async function markCardSeen(c, cardEl, btnEl) {
  if (loggingOut || btnEl.disabled) return;
  btnEl.disabled = true;
  const reqEpoch = sessionEpoch;
  if (!prefersReducedMotion() && cardEl?.isConnected) {
    cardEl.classList.add('is-resolving');
  }
  let r;
  try {
    r = await api('/owner/seen', { project: c.project, key: c.key });
  } catch {
    if (reqEpoch === sessionEpoch) {
      btnEl.disabled = false;
      cardEl?.classList.remove('is-resolving');
      showStatusError(t('loadFailed'));
    }
    return;
  }
  if (reqEpoch !== sessionEpoch) return;
  if (r.status === 401) {
    handleUnauthorized(reqEpoch);
    return;
  }
  if (r.status === 200) {
    cardEl?.classList.remove('is-resolving');
    showStatusDone(t('markedSeen'));
    await load({ forceRender: true });
  } else {
    btnEl.disabled = false;
    cardEl?.classList.remove('is-resolving');
    showStatusError(r.data?.message || r.data?.error || String(r.status));
  }
}

const ownerWrites = new Set();

async function ownerWrite(target, controls, path, payload) {
  if (loggingOut || ownerWrites.has(target)) return;
  const epoch = sessionEpoch;
  ownerWrites.add(target);
  for (const button of controls) button.disabled = true;
  pillApi?.busy(t('saving'));
  try {
    const { status, data } = await api(path, payload);
    if (epoch !== sessionEpoch) return;
    if (status === 401) { handleUnauthorized(epoch); return; }
    if (status === 200 && data?.ok) {
      // Snoozing here changes only the due time of this exact question.
      if (path === '/owner/card/snooze' && data.card?.state === 'you') {
        const q = ui.data.questions.find(q => q.source === 'card_you' && cardId(q) === target);
        if (q?.question_version === String(payload.version) && ui.drafts.has(draftKey(q))) {
          ui.drafts.set(draftKey({ ...q, question_version: data.card.version }), ui.drafts.get(draftKey(q)));
          ui.drafts.delete(draftKey(q));
          persistDrafts();
        }
      }
      if (path === '/owner/agents/revoke') {
        const agent = ui.data.agents.find(a => a.id === payload.id);
        if (agent) agent.revoked_at = data.agent.revoked_at;
        controls[0].hidden = true;
      }
      showStatusDone(t('questionUpdated'));
    } else {
      const known = ['pending_undo', 'stale_version', 'card_done', 'access_changed', 'nothing_to_undo', 'agent_revoked'];
      showStatusError(t(known.includes(data?.error) ? data.error : 'ownerWriteFailed'));
      if (status !== 409) return;
    }
    // A switch keeps the focus after a click, which otherwise holds back the redraw that shows its new state.
    await load({ reportFailure: true, forceRender: path.startsWith('/owner/agents/access') });
  } catch {
    if (epoch === sessionEpoch) showStatusError(t('ownerWriteFailed'));
  } finally {
    if (epoch === sessionEpoch) {
      ownerWrites.delete(target);
      for (const button of controls) button.disabled = false;
    }
  }
}

function undoPending(c) {
  const sameCard = entry => entry.cardId === cardId(c);
  return Date.parse(c.pending_undo?.hold_until) > Date.now()
    || [...pendingReplies.values()].some(entry => sameCard(entry) && entry.state !== 'committed_awaiting_sync')
    || [...optimisticUndos.values()].some(sameCard);
}

// What is seldom pressed waits behind one button; what cannot be taken back is last and set apart.
function cardActions(c, { open = false } = {}) {
  const { project, key, version } = c;
  const controls = [];
  const add = (action, label, confirmKey) => {
    const button = h('button', {
      type: 'button', class: `ds-menu__item${action === 'close' ? ' ds-menu__item--danger is-apart' : ''}`,
      [`data-card-${action}`]: true, 'data-action': action, text: t(label), disabled: undoPending(c),
    });
    button.addEventListener('click', () => {
      if (ownerWrites.has(cardId(c))) return;
      if (undoPending(c)) { showStatusError(t('pending_undo')); return; }
      if (confirmKey && !window.confirm(t(confirmKey) + '\n' + cardTitle(c))) return;
      const payload = { project, key, version };
      const closing = action === 'close';
      if (!closing) payload.due_at = action === 'resume' ? null : new Date(Date.now() + 86400000).toISOString();
      ownerWrite(cardId(c), controls, closing ? '/owner/card/close' : '/owner/card/snooze', payload);
    });
    controls.push(button);
  };
  if (c.state !== 'done') {
    add('snooze', 'cardSnooze', c.due_at ? 'replaceDue' : null);
    if (c.due_at) add('resume', 'clearDue');
  }
  const calm = controls.length;
  if (c.state !== 'done' || c.look) add('close', 'cardClose', 'confirmClose');
  const link = h('button', { type: 'button', class: 'ds-menu__item', 'data-action': 'link', text: t('copyLink'), onclick: () => copyCardLink(c, menu) });
  const menu = h('details', { class: 'ds-menu card-menu', open, 'data-kept': open },
    h('summary', { class: 'tool-btn', 'data-action': 'menu', 'aria-label': t('moreActions'), title: t('moreActions') }, svgIcon('i-more', 'ic')),
    h('div', { class: 'ds-menu__panel card-actions' }, ...controls.slice(0, calm), link, ...controls.slice(calm)));
  return menu;
}

// It opens upwards where there is no room under it. Drawn again while open, it only turns when it no longer fits. On a
// screen too low for either it stands beside its button, between the bar at the top and New task, and scrolls: half
// an item shows at its end, to tell that there is more. With `reveal`, a button that is off the screen is brought back first.
function placeMenu(menu, up = false, { reveal = false } = {}) {
  const height = 44 * menu.querySelectorAll('.ds-menu__item').length + 40;
  const bar = getComputedStyle($('top')).position === 'sticky' ? $('top').getBoundingClientRect().bottom : 0;
  const end = innerHeight - 64;
  if (reveal) {
    const at = menu.getBoundingClientRect();
    scrollBy({ top: Math.min(at.top - bar, 0) || Math.max(at.bottom - end, 0), behavior: 'instant' });
  }
  const { top, bottom } = menu.getBoundingClientRect();
  const fits = { up: top - bar >= height, down: end - bottom >= height };
  menu.classList.toggle('is-up', fits.up && (up || !fits.down));
  menu.classList.toggle('is-side', !fits.up && !fits.down);
  const space = end - bar - 16;
  const room = height <= space ? height : 44 * Math.max(1, Math.floor((space - 28) / 44)) + 28;
  menu.style.setProperty('--menu-room', `${room}px`);
  menu.style.setProperty('--menu-top', `${Math.max(bar + 8, Math.min(top, end - 8 - room)) - top}px`);
}

// One listener each for every card's menu, since cards are drawn again and again.
const openCardMenu = () => document.querySelector('.card-menu[open]:not([data-closing])');
for (const type of ['pointerdown', 'focusin']) {
  document.addEventListener(type, (ev) => {
    const menu = openCardMenu();
    if (!menu || menu.contains(ev.target)) return;
    // a window that comes back tells of the focus it had all along: only one that leaves the menu closes it
    if (type === 'pointerdown' || menu.contains(ev.relatedTarget)) closeMenu(menu);
  });
}
// Turning a phone moves the card, and what had room may have none now. An open menu is placed again whenever the window
// gets another size. The page is scrolled to its button only when the device itself tells of a turn and the window has its
// new width, whichever comes first, and once for both. No other change of size may take the page from who is scrolling it.
const TURN_MS = 1000; // a word of a turn and a new width further apart have nothing to do with each other
let turn = {};
function cancelTurn() { turn = {}; }
for (const type of ['touchmove', 'wheel']) window.addEventListener(type, cancelTurn, { capture: true, passive: true });
const direction = () => screen.orientation?.angle ?? window.orientation;
let lastDirection = direction();
let windowWidth = innerWidth;
function noteTurn(part) {
  const dir = direction();
  if (part === 'told' && dir != null && dir === lastDirection) return;
  if (part === 'told') lastDirection = dir;
  const menu = openCardMenu();
  if (turn.menu !== menu) turn = { menu };
  const pending = turn;
  const now = performance.now();
  const other = part === 'told' ? 'sized' : 'told';
  const whole = now - turn[other] < TURN_MS;
  turn[other] = -Infinity;
  turn[part] = whole || !menu ? -Infinity : now;
  // two frames on, the page is laid out for its new size
  if (whole) requestAnimationFrame(() => requestAnimationFrame(() => replaceMenu(turn === pending && menu === openCardMenu())));
}
function replaceMenu(reveal) {
  const menu = openCardMenu();
  if (menu) placeMenu(menu, menu.classList.contains('is-up'), { reveal });
}
window.addEventListener('resize', () => {
  if (innerWidth !== windowWidth) noteTurn('sized');
  windowWidth = innerWidth;
  replaceMenu(false);
});
if (screen.orientation?.addEventListener) screen.orientation.addEventListener('change', () => noteTurn('told'));
else window.addEventListener('orientationchange', () => noteTurn('told'));
document.addEventListener('click', (ev) => {
  const menu = ev.target.closest?.('.card-menu');
  if (!menu) return;
  cancelTurn();
  if (ev.target.closest('.ds-menu__item')) {
    closeMenu(menu, { focus: menu.contains(document.activeElement) });
  } else if (ev.target.closest('summary') && menu.open) {
    ev.preventDefault();
    // pressed again on its way out, it opens again from where it is
    if (menu.hasAttribute('data-closing')) {
      growPanel(menu.querySelector('.ds-menu__panel'), true);
      menu.removeAttribute('data-closing');
    } else closeMenu(menu);
  } else if (ev.target.closest('summary')) {
    placeMenu(menu);
    menu.removeAttribute('data-kept');
    // opened here and not by the browser, to start at its first item again
    ev.preventDefault();
    menu.open = true;
    menu.querySelector('.ds-menu__panel').scrollTop = 0;
  }
});
// Before the page's own Escape, which would close what is behind the menu.
document.addEventListener('keydown', (ev) => {
  const menu = ev.key === 'Escape' && !isComposingEvent(ev) && !document.querySelector('dialog[open]:not(#pv-drawer)') && openCardMenu();
  if (!menu) return;
  ev.preventDefault();
  ev.stopPropagation();
  closeMenu(menu, { focus: true });
}, true);

async function copyCardLink(c, menu) {
  const id = cardId(c);
  const address = location.origin + cardAddress(id);
  try {
    await navigator.clipboard.writeText(address);
    showStatusDone(t('linkCopied'));
  } catch {
    // A board opened over plain http has no clipboard. The page is not redrawn while the field has the focus.
    const entry = cardRegistry.get(id);
    // Replaying the height change at the bottom of the page would push the field back out of view.
    if (entry?.isOpen && !activeAutoHeightCards.has(entry.el)) restHeight(entry);
    else finishOpening(entry);
    const field = h('input', { class: 'card-link', type: 'text', readonly: true, value: address, 'aria-label': t('cardLink') });
    const row = menu.closest('.card-end');
    row.querySelector('.card-link')?.remove();
    row.append(field);
    field.focus({ preventScroll: true });
    field.select();
    field.scrollIntoView({ block: 'nearest' });
    showStatusError(t('linkByHand'));
  }
}

const sentReply = (c) => [...pendingReplies.values()].find((e) => e.cardId === cardId(c));
// The question the last answer was given to: the one just answered here, else the one the board remembers.
const answeredQuestion = (c) => sentReply(c)?.questionSnapshot ?? c.last_answered;

// A card keeps the words of its last answer, not how it was given: the reply just sent, or on a first card the question
// last answered, knows that.
function lastAnswer(c) {
  const sent = [...pendingReplies.values()].find((e) => e.cardId === cardId(c) && (e.payload.option ?? e.payload.text));
  if (sent) return sent.payload.option ? shownWord(sent.questionSnapshot, c.last_answer) : c.last_answer;
  const q = c.last_answered;
  return q?.reply === c.last_answer ? shownReply(q) : c.last_answer;
}

function populateCardBody(entry, c, { isYou, q }) {
  const bodyWrap = entry.bodyWrap;
  const active = document.activeElement;
  const activeIsSameReply = Boolean(
    isYou
    && q
    && active
    && bodyWrap.contains(active)
    && active.tagName === 'TEXTAREA'
    && active.getAttribute('data-qkey') === qIdStr(q)
    && entry.questionId === qIdStr(q) && entry.questionVersion === q.question_version,
  );
  if (activeIsSameReply) return;

  const id = cardId(c);
  const options = (isYou && (q?.options?.length ? q.options : c.options)) || [];
  const answer = c.last_answer && !isYou ? h('div', { class: 'last-ans', text: `${t('lastAnswerLabel')}: ${lastAnswer(c)}` }) : null;
  const waits = c.state === 'waiting' && answer;
  // An answer stands under the question it was given to. The card may ask another by now, so its own ask does not tell.
  const asks = isYou ? q?.body || c.ask : waits ? sentReply(c)?.questionSnapshot.body ?? c.last_reply?.question ?? '' : '';
  const { ask, more } = splitAsk(shownWord(isYou ? q : answeredQuestion(c), asks));
  const words = cardWords(c, id, { isYou, canReply: isYou && Boolean(q), asked: more, said: [ask, isYou && (q?.suggest || c.suggest), ...options] });
  const { sight, details } = words;

  // A choice compared in the text and offered as a button is pressed there only.
  const picksIn = (parts) => parts.flatMap((node) => [...node.querySelectorAll('.v-opt-pick')]);
  const compared = picksIn(sight).map(comparedChoice);
  if (isYou) {
    for (const pick of picksIn([...sight, ...details])) {
      if (options.some((opt) => optionNamed(opt, pick.dataset.wbOptionPick))) pick.remove();
    }
  }

  const nodes = [];
  if (isYou) {
    nodes.push(renderDecisionBox(c, q, entry.el, { ask, compared }));
  } else if (waits) {
    // the answer stands where the buttons were
    nodes.push(h('div', { class: 'decision-box is-answered' }, ask && askLine(ask, c.project), answer));
  } else if (answer) {
    // Only one known to have reached its agent goes to Details. The board has no last_reply where no record fits the answer.
    if (c.last_reply?.receipt === 'delivered') details.push(detailPart('', answer));
    else nodes.push(h('div', { class: 'ans-late' }, answer, c.last_reply ? receiptBadge(c.last_reply) : h('span', { class: 'badge', text: t('receipt_unknown') })));
  }
  const holder = holderOf(c);
  if (c.agent_stale && !holder?.revoked_at) {
    const why = t(holder?.channel?.startsWith('push-') ? 'awayRelay' : 'awaySession');
    // The bar above already says that the answer waits.
    const text = c.state === 'waiting' && c.unclaimed_reply && !c.reply_issue ? why
      : fill(c.state === 'waiting' ? 'awayReply' : 'awayWork', { agent: agentName(c.holder), why });
    nodes.push(h('p', { class: 'agent-away', text }));
  }
  nodes.push(...sight);
  // finished, its steps are a record
  if (c.steps?.length && c.state === 'done') details.push(detailPart(t('stepsLabel'), renderStepsList(c.steps, c.project)));
  else if (c.steps?.length) nodes.push(renderStepsBox(c.steps, c.project, id));

  const focusedAction = bodyWrap.contains(active) ? active?.dataset.action : null;
  const choices = () => [...bodyWrap.querySelectorAll('.decision-box button')];
  const focusedChoice = entry.questionId === qIdStr(q) ? choices().indexOf(active) : -1;
  const openMenu = bodyWrap.querySelector('.card-menu[open]:not([data-closing])');
  const menu = cardActions(c, { open: Boolean(openMenu) });
  nodes.push(h('div', { class: 'card-end' },
    details.length > 0 && cardFold(id, 'details', { class: 'card-more', open: !nodes.length }, [t('detailsLabel')], ...details),
    menu));
  const scrolled = openMenu?.querySelector('.ds-menu__panel').scrollTop;
  bodyWrap.replaceChildren(...nodes);
  if (openMenu) {
    placeMenu(menu, openMenu.classList.contains('is-up'));
    menu.querySelector('.ds-menu__panel').scrollTop = scrolled;
  }
  if (focusedAction) {
    bodyWrap.querySelector(`[data-action="${focusedAction}"]`)?.focus({ preventScroll: true });
  } else if (focusedChoice >= 0 && choices()[focusedChoice]?.textContent === active.textContent) {
    choices()[focusedChoice].focus({ preventScroll: true });
  }
  entry.questionId = isYou ? qIdStr(q) : null;
  entry.questionVersion = q?.question_version;
}

function toggleCardExpanded(entry, id, isYou) {
  if (isYou) {
    const page = youPages.get(ui.project);
    const nextOpen = !youOpen(id);
    const other = nextOpen && !page.folded && youEntry(page.open);
    Object.assign(page, nextOpen ? { open: id, folded: false } : { folded: true });
    if (other) putAway(other, entry);
  } else if (ui.openCards.has(id)) {
    ui.openCards.delete(id);
  } else {
    ui.openCards.add(id);
  }
  setCardOpenState(entry, isYou ? youOpen(id) : ui.openCards.has(id), { animate: true });
}

const youEntry = (id) => (id.startsWith('q:') ? standaloneQRegistry.get(id.slice(2)) : cardRegistry.get(id));

// The open decision folds as another opens. When it stands above, what was pressed stays under the finger: the page
// scrolls by what went, and what it cannot scroll slides.
function putAway(old, pressed) {
  if (!(old.el.compareDocumentPosition(pressed.el) & Node.DOCUMENT_POSITION_FOLLOWING)) {
    setCardOpenState(old, false, { animate: true });
    return;
  }
  const all = [...boardHost.children];
  const below = [...old.el.parentElement.children, ...all.slice(all.indexOf(old.el.closest('.sec')) + 1)]
    .filter((el) => old.el.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
  flip(below, () => keepAnchor({ find: () => pressed.topEl }, () => setCardOpenState(old, false)), { scale: false });
}

// The ring under the title goes while the progress line of the open card shows the same.
function syncStepsRing(entry) {
  const ring = entry.subRowEl.querySelector('.steps-ring');
  if (ring) ring.hidden = entry.isOpen && Boolean(entry.bodyWrap.querySelector(':scope > .steps-box'));
}

function syncFoldedNote(entry) {
  const note = entry.isOpen ? '' : foldedNote(entry.question);
  entry.noteEl.textContent = note;
  entry.noteEl.hidden = !note;
}

// A body that opened or folded at once is not animated to its height afterwards. Heights are watched again once the card
// has stopped moving: while it is scaled, a height reads wrong.
function restHeight(entry) {
  const { el, bodyOuter, bodySizer } = entry;
  entry.autoHeightApi?.destroy();
  entry.autoHeightApi = null;
  const watch = () => {
    const moves = el.getAnimations().filter((a) => a.playState === 'running');
    if (moves.length) Promise.allSettled(moves.map((a) => a.finished)).then(watch); // the next draw may have replaced a move
    else if (el.isConnected) entry.autoHeightApi ??= autoHeight(bodyOuter, { content: bodySizer });
  };
  requestAnimationFrame(watch);
}

function setCardOpenState(entry, nextOpen, { animate = false } = {}) {
  const { el, topEl, bodyOuter, bodySizer } = entry;
  const wasOpen = entry.isOpen;
  entry.isOpen = nextOpen;
  el.classList.toggle('open', nextOpen);
  topEl.setAttribute('aria-expanded', nextOpen ? 'true' : 'false');
  const seq = ++entry.animSeq;

  syncFoldedNote(entry);
  if (nextOpen) {
    entry.fill();
  }
  syncStepsRing(entry);

  // What shows can be pressed, also while the card is still opening: the part not shown yet is cut off, and a press there
  // goes to what is seen there.
  bodyOuter.inert = !nextOpen;
  if (!animate || wasOpen === nextOpen || prefersReducedMotion()) {
    bodyOuter.dataset.collapsed = nextOpen ? 'false' : 'true';
    bodySizer.dataset.collapsed = nextOpen ? 'false' : 'true';
    activeAutoHeightCards.delete(el);
    if (wasOpen !== nextOpen) restHeight(entry);
    return;
  }

  // Exclude card from any concurrent poll-triggered FLIP.
  activeAutoHeightCards.add(el);
  bodyOuter.dataset.collapsed = nextOpen ? 'false' : 'true';
  bodySizer.dataset.collapsed = nextOpen ? 'false' : 'true';

  const settle = () => {
    if (entry.animSeq !== seq) return;
    const anims = typeof bodyOuter.getAnimations === 'function' ? bodyOuter.getAnimations() : [];
    if (anims.length) Promise.allSettled(anims.map((a) => a.finished)).then(settle); // news may have set it a new height
    else activeAutoHeightCards.delete(el);
  };
  requestAnimationFrame(() => requestAnimationFrame(settle));
}

// Before the keyboard or a link field takes focus, finish this card and anything that can still move it.
function finishOpening(entry) {
  if (!entry?.isOpen || !activeAutoHeightCards.has(entry.el)) return;
  entry.animSeq += 1;
  activeAutoHeightCards.delete(entry.el);
  restHeight(entry);
  const above = [...boardHost.querySelectorAll('.card-body-outer')]
    .filter((outer) => outer.compareDocumentPosition(entry.el) & Node.DOCUMENT_POSITION_FOLLOWING);
  const moves = entry.el.getAnimations({ subtree: true });
  for (let box = entry.el.parentElement; box && box !== boardHost.parentElement; box = box.parentElement) above.push(box);
  for (const move of [...moves, ...above.flatMap((el) => el.getAnimations())]) {
    if (move.effect.getComputedTiming().endTime !== Infinity) move.finish();
  }
}

document.addEventListener('keydown', (ev) => {
  if (ev.key !== 'Tab') return;
  for (const entry of [...cardRegistry.values(), ...standaloneQRegistry.values()]) finishOpening(entry);
}, true);

// What a card on the board is made of, kept from one draw to the next: its head, which opens and folds it, and its body.
function cardShell(id, attrs, isOpen) {
  const dotEl = h('span', { class: 'dot' });
  const titleRowEl = h('div', { class: 'card-title-row' });
  const subRowEl = h('div', { class: 'card-sub-row' });
  const headMainEl = h('div', { class: 'card-head-main', 'data-ds-flip-keep': true }, titleRowEl, subRowEl);
  const topActsEl = h('div', { class: 'card-top-acts', 'data-ds-flip-keep': true });
  const topEl = h('div', {
    class: 'card-top',
    role: 'button',
    tabindex: '0',
    'aria-expanded': isOpen ? 'true' : 'false',
  }, dotEl, headMainEl, topActsEl);

  const bodyWrap = h('div', { class: 'card-body-wrap' });
  const bodySizer = h('div', {
    class: 'card-body-sizer',
    'data-ds-auto-height-content': true,
    'data-collapsed': isOpen ? 'false' : 'true',
  }, bodyWrap);
  const bodyOuter = h('div', {
    class: 'card-body-outer',
    'data-collapsed': isOpen ? 'false' : 'true',
  }, bodySizer);
  bodyOuter.inert = !isOpen;

  const issueBarEl = h('div', { class: 'reply-issue-bar', hidden: true });
  const el = h('article', { class: 'card', ...attrs }, topEl, issueBarEl, bodyOuter);
  const autoHeightApi = autoHeight(bodyOuter, { content: bodySizer });
  const entry = {
    id,
    el,
    topEl,
    issueBarEl,
    dotEl,
    titleRowEl,
    subRowEl,
    noteEl: h('span', { class: 'card-unsent', hidden: true }),
    topActsEl,
    bodyOuter,
    bodySizer,
    bodyWrap,
    autoHeightApi,
    isOpen,
    isYou: false,
    question: null,
    questionId: null,
    animSeq: 0,
    fill: () => {},
  };

  topEl.addEventListener('click', () => toggleCardExpanded(entry, id, entry.isYou));
  topEl.addEventListener('keydown', (ev) => {
    if (ev.target !== topEl || isComposingEvent(ev)) return;
    if (ev.key === 'Enter' || ev.key === ' ') {
      ev.preventDefault();
      toggleCardExpanded(entry, id, entry.isYou);
    }
  });
  return entry;
}

// Which project, and for when: one run of plain words under the title.
function cardWhere(project, due = '', overdue = false) {
  if (!project && !due) return [];
  return [h('span', { class: 'card-where' },
    project && h('span', { class: 'card-proj', text: projectLabel(project) }),
    project && due && t('listComma'),
    due && h('span', { class: overdue ? 'due-chip overdue' : 'due-chip', text: project ? due[0].toLowerCase() + due.slice(1) : due }))];
}

function ensureCardNode(c, { section, inCalm = false, showProject = false, displayData }) {
  const id = cardId(c);
  const isYou = section === 'you';
  const isLook = section === 'look';
  const isStop = section === 'stopped';
  const isOpen = isYou ? youOpen(id) : ui.openCards.has(id);
  const q = isYou ? findCardQuestion(c, displayData) : null;

  let entry = cardRegistry.get(id);
  if (!entry) {
    entry = cardShell(id, { 'data-card': id }, isOpen);
    cardRegistry.set(id, entry);
  }

  entry.isYou = isYou;
  entry.question = q;
  entry.fill = () => populateCardBody(entry, c, { isYou, q });

  const dotClass = isLook ? 'dot-look' : `dot-${c.state}`;
  const dueMs = c.due_at ? Date.parse(c.due_at) : NaN;
  const overdue = Number.isFinite(dueMs) && dueMs < Date.now() && c.state !== 'done';

  entry.el.className = `card${isYou ? ' is-you' : ''}${isLook ? ' is-look' : ''}${isStop ? ' is-stop' : ''}${inCalm ? ' in-calm' : ''}${isOpen ? ' open' : ''}`;
  entry.topEl.title = `${c.key} \u00b7 v${c.version}`;
  entry.dotEl.className = `dot ${dotClass}`;
  entry.topEl.setAttribute('aria-expanded', isOpen ? 'true' : 'false');

  entry.titleRowEl.replaceChildren(h('span', { class: 'card-title', text: cardTitle(c) }));

  const subNodes = [];
  // finished and waiting to be read, a full ring says nothing its section does not
  if (c.steps?.length && !(isLook && c.steps.every((s) => s.status === 'done'))) subNodes.push(renderStepsRing(c.steps));
  const due = Number.isFinite(dueMs) && `${overdue ? t('overdueLabel') : t('dueLabel')} ${when(c.due_at, true)}`;
  subNodes.push(...cardWhere(showProject && c.project, due, overdue));
  subNodes.push(h('span', { text: `${agentName(c.holder)} \u00b7 ${when(c.updated_at)}` }));
  if (c.agent_stale) {
    const holder = holderOf(c, displayData);
    subNodes.push(h('span', {
      class: 'badge warn',
      'data-agent-stale': '1',
      text: holder?.revoked_at ? t('agentRevokedBadge')
        : holder?.last_seen_at ? fill('noContactSince', { time: when(holder.last_seen_at, true) }) : t('noContact'),
    }));
  }
  if (c.state === 'waiting' && c.reply_issue) {
    const issueLabel = c.reply_issue.status === 'checking'
      ? t('replyIssueChecking')
      : c.reply_issue.status === 'returned'
        ? t('replyIssueReturned')
        : t('replyIssueFailed');
    subNodes.push(h('span', { class: 'badge warn', 'data-reply-issue-badge': '1', text: issueLabel }));
  }
  entry.subRowEl.replaceChildren(...subNodes, entry.noteEl);
  syncFoldedNote(entry);

  const actNodes = [];
  const pvCtrl = renderPreviewControl(c);
  if (pvCtrl) actNodes.push(pvCtrl);
  if (
    c.state === 'waiting'
    && c.pending_undo?.reply_id_str
    && Date.parse(c.pending_undo.hold_until) > Date.now()
    && !hasActiveUndoToastForReply(c.pending_undo.reply_id_str)
  ) {
    const undoBtn = h('button', {
      type: 'button',
      class: 'ghost-btn',
      'data-card-undo': '1',
      'aria-label': `${t('undo')} ${projectLabel(c.project)} / ${cardTitle(c)}`,
      text: t('undo'),
      onclick: (ev) => {
        ev.stopPropagation();
        undoCardPendingReply(c, undoBtn);
      },
    });
    actNodes.push(undoBtn);
  }
  if (isLook) {
    const seenBtn = h('button', {
      type: 'button',
      class: 'soft-btn seen-btn',
      text: t('markSeen'),
      onclick: (ev) => {
        ev.stopPropagation();
        markCardSeen(c, entry.el, seenBtn);
      },
    });
    actNodes.push(seenBtn);
  }
  actNodes.push(svgIcon('i-chev', 'card-chev'));
  entry.topActsEl.classList.toggle('has-btns', actNodes.length > 1);
  entry.topActsEl.replaceChildren(...actNodes);

  const unclaimed = c.state === 'waiting' && !c.reply_issue && c.unclaimed_reply;
  entry.issueBarEl.classList.toggle('is-unclaimed', Boolean(unclaimed));
  if (unclaimed) {
    const focused = entry.issueBarEl.contains(document.activeElement);
    const button = reassignTargets(c).length ? h('button', {
      type: 'button',
      class: 'ghost-btn',
      'data-reply-reassign': unclaimed.reply_id_str,
      'aria-haspopup': 'dialog',
      'aria-label': `${t('replyReassign')} ${projectLabel(c.project)} / ${cardTitle(c)}`,
      disabled: ownerWrites.has('reply:' + unclaimed.reply_id_str),
      text: t('replyReassign'),
      onclick: () => openReassign(c),
    }) : null;
    entry.issueBarEl.replaceChildren(
      h('span', { class: 'reply-issue-msg', text: fill('replyUnclaimed', { agent: agentNamed(unclaimed.agent_id) }) }),
      button ?? h('span', { class: 'reply-status', text: t('replyReassignNobody') }));
    entry.issueBarEl.hidden = false;
    if (focused) (button ?? entry.topEl).focus({ preventScroll: true });
  } else if (c.state === 'waiting' && c.reply_issue) {
    const issue = c.reply_issue;
    const issueLabel = issue.status === 'checking'
      ? t('replyIssueChecking')
      : issue.status === 'returned'
        ? t('replyIssueReturned')
        : t('replyIssueFailed');
    const detail = issue.agent_revoked
      ? t('agentRevokedReply')
      : (issue.refusal ? `${issueLabel}: ${issue.refusal}` : issueLabel);
    const issueStatusEl = h('span', { class: 'reply-status' });
    const acts = h('div', { class: 'reply-issue-acts' });
    if (!issue.agent_revoked) {
      let retryBtn;
      let reopenBtn;
      retryBtn = h('button', {
        type: 'button',
        class: 'ghost-btn',
        'data-reply-retry': issue.reply_id_str,
        'aria-label': `${t('replyRetry')} ${projectLabel(c.project)} / ${cardTitle(c)}`,
        text: t('replyRetry'),
        onclick: (ev) => {
          ev.stopPropagation();
          retryOrReopenReply({ replyIdStr: issue.reply_id_str, action: 'retry', btnEl: retryBtn, peerBtns: [reopenBtn], statusEl: issueStatusEl });
        },
      });
      reopenBtn = h('button', {
        type: 'button',
        class: 'ghost-btn',
        'data-reply-reopen': issue.reply_id_str,
        'aria-label': `${t('replyReopen')} ${projectLabel(c.project)} / ${cardTitle(c)}`,
        text: t('replyReopen'),
        onclick: (ev) => {
          ev.stopPropagation();
          retryOrReopenReply({ replyIdStr: issue.reply_id_str, action: 'reopen', btnEl: reopenBtn, peerBtns: [retryBtn], statusEl: issueStatusEl, card: c });
        },
      });
      acts.append(retryBtn, reopenBtn, issueStatusEl);
    }
    entry.issueBarEl.replaceChildren(h('span', { class: 'reply-issue-msg', text: detail }), acts);
    entry.issueBarEl.hidden = false;
  } else {
    entry.issueBarEl.hidden = true;
    entry.issueBarEl.replaceChildren();
  }

  if (isOpen) {
    populateCardBody(entry, c, { isYou, q });
  } else if (entry.isOpen) {
    entry.bodyWrap.replaceChildren();   // a new state closed it: the old state's buttons go
  }
  if (entry.isOpen !== isOpen) {
    setCardOpenState(entry, isOpen, { animate: false });
  }
  syncStepsRing(entry);
  return entry.el;
}

const questionCard = (q) => ({ project: q.project, key: q.key, ask: q.body, suggest: q.suggest, options: q.options });
const questionTitle = (q) => h('span', { class: 'card-title', title: q.key || null, text: q.key ? `${t('askLabel')} \u00b7 ${aboutCard(q)}` : t('askLabel') });
const questionFrom = (q) => h('span', { text: `${agentName(q.agent_id)} \u00b7 ${when(q.created_at)}` });

// A question without a card of its own: what asks is over the buttons, the rest of a long one under them.
function questionBody(q, cardEl) {
  const id = questionId(q);
  const { ask, more } = splitAsk(q.body);
  const draw = (text, part) => text && renderRichBody(`${text}\n`, q.created_at, `${q.project}/${id}::${part}`, false);
  const { lead, rest } = splitLead(more, [ask, q.suggest, ...(q.options ?? [])]);
  return [renderDecisionBox(questionCard(q), q, cardEl, { ask }), lead && draw(lead, 'ask'),
    rest && h('div', { class: 'card-end' }, cardFold(id, 'details', { class: 'card-more', open: !lead }, [t('detailsLabel')], detailPart('', draw(rest, 'rest'))))].filter(Boolean);
}

// On the Questions page each open question stands in full.
function renderStandaloneQuestionCard(q) {
  const cardEl = h('article', { class: 'card is-you open', 'data-question': qIdStr(q) });
  cardEl.append(
    h('div', { class: 'card-top' },
      h('span', { class: 'dot dot-you' }),
      h('div', { class: 'card-head-main' },
        h('div', { class: 'card-title-row' }, questionTitle(q)),
        h('div', { class: 'card-sub-row' }, ...cardWhere(q.project), questionFrom(q)))),
    h('div', { class: 'card-body-wrap' }, ...questionBody(q, cardEl)),
  );
  return cardEl;
}

function ensureStandaloneQuestionNode(q, showProject) {
  const qKey = qIdStr(q);
  const isOpen = youOpen(questionId(q));
  let entry = standaloneQRegistry.get(qKey);
  if (!entry) {
    entry = cardShell(questionId(q), { 'data-question': qKey }, isOpen);
    entry.isYou = true;
    entry.dotEl.classList.add('dot-you');
    entry.topActsEl.append(svgIcon('i-chev', 'card-chev'));
    standaloneQRegistry.set(qKey, entry);
  }
  if (entry.version === q.question_version && document.activeElement?.getAttribute('data-qkey') === qKey && entry.el.contains(document.activeElement)) {
    return entry.el;
  }
  entry.version = q.question_version;
  entry.question = q;
  entry.fill = () => entry.bodyWrap.replaceChildren(...questionBody(q, entry.el));
  entry.el.className = `card is-you${isOpen ? ' open' : ''}`;
  entry.topEl.setAttribute('aria-expanded', String(isOpen));
  entry.titleRowEl.replaceChildren(questionTitle(q), h('span', { class: 'card-asks' }, saidText(q.body, q.project)));
  entry.subRowEl.replaceChildren(...cardWhere(showProject && q.project), questionFrom(q), entry.noteEl);
  syncFoldedNote(entry);
  if (entry.isOpen !== isOpen) setCardOpenState(entry, isOpen);
  else if (isOpen) entry.fill();
  return entry.el;
}

function ensureSectionNode(secKey, titleText, count) {
  let rec = sectionRegistry.get(secKey);
  if (!rec) {
    const titleSpan = h('span');
    const countSpan = h('span', { class: 'sec-count num' });
    const foldBtn = FOLDABLE.includes(secKey)
      ? h('button', { type: 'button', class: 'fold-head', onclick: () => toggleSection(secKey) }, titleSpan, countSpan, svgIcon('i-chev'))
      : null;
    const listEl = h('div', { class: foldBtn ? 'calm-list' : 'card-stack' });
    const secEl = h('section', { class: 'sec', 'data-section': secKey },
      h('div', { class: 'sec-head' }, h('h2', {}, ...(foldBtn ? [foldBtn] : [titleSpan, countSpan]))),
      listEl);
    rec = { secEl, titleSpan, countSpan, foldBtn, listEl };
    sectionRegistry.set(secKey, rec);
  }
  rec.titleSpan.textContent = titleText;
  setFlowCount(rec.countSpan, count, switchingProject());
  const open = !rec.foldBtn || sectionOpen(secKey);
  rec.foldBtn?.setAttribute('aria-expanded', open ? 'true' : 'false');
  rec.listEl.hidden = !open;
  return rec;
}

// What is below slides from where it was, and an opened list fades in.
function toggleSection(section) {
  ui.folds[section] = !sectionOpen(section);
  remember('wb-folds', JSON.stringify(ui.folds));
  const { secEl, listEl } = sectionRegistry.get(section);
  const all = [...boardHost.children];
  flip(all.slice(all.indexOf(secEl) + 1), () => render({ animateFlip: false }), { scale: false });
  if (sectionOpen(section)) listEl.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'ease' });
}

// Finished cards in the focus stream: a row a project, whose cards come when it is opened.
const doneOpen = new Set(); // "section project"
function doneRows(rec, section, list, makeCard) {
  rec.groups ??= new Map();
  const byProject = new Map();
  for (const c of list) byProject.set(c.project, [...(byProject.get(c.project) ?? []), c]);
  return [...byProject].map(([project, cards]) => {
    let group = rec.groups.get(project);
    if (!group) {
      const name = h('span', { class: 'nav-l' });
      const count = h('span', { class: 'sec-count num' });
      const listEl = h('div', { class: 'done-cards' });
      const btn = h('button', { type: 'button', class: 'done-row', onclick: () => {
        const key = `${section} ${project}`;
        if (!doneOpen.delete(key)) doneOpen.add(key);
        render();
        if (doneOpen.has(key)) listEl.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'ease' });
      } }, name, count, svgIcon('i-chev'));
      group = { el: h('div', { class: 'done-group' }, btn, listEl), name, count, btn, listEl };
      rec.groups.set(project, group);
    }
    const open = doneOpen.has(`${section} ${project}`);
    group.name.textContent = projectLabel(project);
    group.count.textContent = String(cards.length);
    group.btn.setAttribute('aria-expanded', String(open));
    group.listEl.hidden = !open;
    syncChildList(group.listEl, open ? cards.map(makeCard) : []);
    return group.el;
  });
}

// The section each card belongs in right now. Finished cards go by when they were last written, in the board's time zone.
function sectionFinder(d, now = Date.now()) {
  const tz = boardTz(d);
  const today = dayIn(tz, now);
  return (c) => {
    if (c.state !== 'done') return c.state;
    if (c.look && !c.seen_at) return 'look';
    const at = Date.parse(c.updated_at);
    if (now - at < 3_600_000) return 'done-hour';
    return dayIn(tz, at) === today ? 'done-today' : 'done-before';
  };
}

function firstSteps(visible) {
  const current = $('first-steps');
  if (current?.lang === ui.lang && current.querySelector('li:last-child button').disabled === !visible.size) return current;
  const step = (key, action, disabled = false) => h('li', {},
    h('button', { type: 'button', class: 'ghost-btn', text: t(key), onclick: action, disabled }));
  return h('section', { id: 'first-steps', class: 'panel', lang: ui.lang },
    h('h2', { text: t('getStarted') }),
    h('ol', {},
      step('manageProjects', openProjectsDialog),
      step('createInvite', openInvite, !visible.size),
      step('newTaskBtn', openComposer, !visible.size)));
}

// ---- To-dos: what only the owner can do and no agent waits for. A press shows at once; each to-do sends one request
// at a time, with the rev the last answer left. A ticked row stays where it is for a moment, so ticking several in a
// row never moves the next one from under the pointer.
const TODO_HOLD_MS = 4000;
const TODO_FOLDS = [['parked', 'todoParked'], ['done', 'todoDoneFold'], ['dropped', 'todoDropped']];
const TODO_MOVED = { parked: 'todoParkedToast', dropped: 'todoDroppedToast', open: 'todoBackToast' };
const todoPresses = new Map(); // id -> { todo: as the board last had it, want, held, sending, settled: load it beat }
const todoAdds = new Map(); // cid -> a to-do the board has not answered for yet
const todoFolds = new Map(); // "project state" -> { open, items, next, pages, snapshot, stale, loading, error }
const todoBoxes = new Map(); // project (or all) -> its section
const todoAll = new Set(); // project (or all) whose whole list is open
let todoOpenRow = '';
let todoBatch = []; // ticked in one go; they share a message and its Undo
let todoHoldTimer = null;
let todoToast = 0;
const todoToasts = new Map(); // toast id -> { list: what it says will be told, said: its words for a list }

// Keep only the text and original add IDs in this tab, never a form that could resubmit.
let recoveredTodos = [];
function todoDrafts() {
  const drafts = [...todoAdds.values()].map(({ project, title, cid }) => ({ project, title, cid }));
  for (const [project, box] of todoBoxes) {
    if (box.input?.value.trim()) drafts.push({ project, title: box.input.value });
  }
  return drafts;
}

function discardRecoveredTodos() {
  recoveredTodos = [];
  $('todo-recovery')?.remove();
  syncTodoWarning();
}

const hasTodoDrafts = () => recoveredTodos.length || todoDrafts().length;
function warnAboutTodos(event) {
  if (!hasTodoDrafts()) return;
  event.preventDefault();
  event.returnValue = true;
}

function syncTodoWarning() {
  if (IS_DEMO) return;
  if (hasTodoDrafts()) window.addEventListener('beforeunload', warnAboutTodos);
  else window.removeEventListener('beforeunload', warnAboutTodos);
}

function forgetTodos() {
  clearTimeout(todoHoldTimer);
  for (const kept of [todoPresses, todoAdds, todoFolds, todoBoxes, todoToasts, todoAll]) kept.clear();
  todoBatch = [];
  todoOpenRow = '';
}

const todoToday = (d) => dayIn(boardTz(d));
const byDay = (a, b) => String(a.date ?? '~').localeCompare(String(b.date ?? '~'))
  || String(a.word ?? '').localeCompare(String(b.word ?? ''))
  || String(a.created_at).localeCompare(String(b.created_at));

// What is open, or ticked a moment ago, with the presses the board does not show yet.
function openTodos(d) {
  const byId = new Map((d.todos?.items ?? []).map((item) => [item.id, item]));
  for (const [id, press] of todoPresses) {
    byId.set(id, { ...press.todo, state: press.want, held: press.held, by: press.want === press.todo.state ? press.todo.by : 'owner' });
  }
  for (const item of todoAdds.values()) byId.set(item.id, item);
  return [...byId.values()].filter((item) => item.state === 'open' || item.held).sort(byDay);
}

// Rows under the day they are for: now (today and overdue), each later day with its word, then the undated.
function todoLines(items, today) {
  const lines = [];
  let last = null;
  const rank = (item) => (item.date && item.date <= today ? 0 : item.date ? 1 : 2);
  for (const item of [...items].sort((a, b) => rank(a) - rank(b) || byDay(a, b))) {
    const group = rank(item) === 0 ? 'now' : item.date ? `${item.date} ${item.word ?? ''}` : 'later';
    if (group !== last) {
      const label = group === 'now' ? t('todoNow') : group === 'later' ? t('todoLater')
        : [when(item.date), item.word].filter(Boolean).join(' \u00b7 ');
      lines.push({ key: `when ${group}`, label });
      last = group;
    }
    lines.push({ key: item.id, todo: item });
  }
  return lines;
}

// What a list shows before the rest is opened. The focus stream: overdue, today and the next two weeks. A project: all of
// a short list, the first two days of a long one, or its first few when none has a day.
const TODO_SOON_DAYS = 14;
const TODO_LONG = 6;
function todoNear(items, today, isAll) {
  if (isAll) {
    const last = new Date(Date.parse(today) + TODO_SOON_DAYS * 86_400_000).toISOString().slice(0, 10);
    return items.filter((item) => item.date && item.date <= last);
  }
  if (items.length < TODO_LONG) return items;
  const dayOf = (item) => item.date && (item.date <= today ? today : item.date);
  const days = [...new Set(items.map(dayOf).filter(Boolean))].slice(0, 2);
  return days.length ? items.filter((item) => days.includes(dayOf(item))) : items.slice(0, TODO_LONG - 1);
}

// A snapshot asked for after a press was answered is the truth again, whatever has happened elsewhere since.
function pruneTodoPresses(seq) {
  for (const [id, press] of todoPresses) {
    if (!press.sending && !press.held && press.settled < seq) todoPresses.delete(id);
  }
}

// The folds already read follow the press until they are read again.
function moveInFolds(todo) {
  for (const [key, fold] of todoFolds) {
    const [project, state] = key.split(' ');
    if (project !== todo.project) continue;
    fold.items = fold.items.filter((x) => x.id !== todo.id);
    if (state === todo.state) fold.items.unshift(todo);
    fold.stale = true;
  }
}

async function sendTodo(press, verify = null) {
  if (press.sending) return;
  press.sending = true;
  const epoch = sessionEpoch;
  while (verify || press.want !== press.todo.state) {
    const had = press.todo;
    const checkingUndo = Boolean(verify);
    const sent = verify ?? press.want;
    verify = null;
    let r = null;
    try {
      r = await api('/owner/todo/state', { project: had.project, id: had.id, rev: had.rev, state: checkingUndo ? had.state : sent });
    } catch { /* told below */ }
    if (epoch !== sessionEpoch) return;
    if (r?.status === 401) { handleUnauthorized(epoch); return; }
    const unknown = unconfirmed(r);
    if (unknown && !checkingUndo && press.want === had.state) {
      // At the original revision this is a no-op. A change returns the current row, even in a fold.
      verify = sent;
      continue;
    }
    if (r?.data?.todo) press.todo = r.data.todo;
    if (r?.status === 200) continue;
    // A conflict reports the current row. Never replay an old choice against its newer revision.
    if (r?.data?.error === 'todo_changed' && press.todo.state === press.want) continue;
    unsayTodo(press.todo.id);
    if (checkingUndo && press.want === had.state && press.todo.rev === had.rev + 1 && press.todo.state === sent
        && press.todo.by === 'owner' && press.todo.title === had.title) {
      // Another tab could have made the same change. Let the owner confirm before reversing it.
      sayTodos([{ id: had.id, was: had.state, state: sent, press }], () => had.title + ' - ' + t('todo_changed'));
    } else if (unknown && (checkingUndo || press.want !== 'done')) {
      const retry = { id: had.id, was: press.want, state: had.state, press, verify: checkingUndo ? sent : null };
      sayTodos([retry], () => had.title + ' - ' + t('todoUnconfirmed'), 'tryAgain');
    }
    press.want = press.todo.state;
    press.held = false;
    render();
    showStatusError(tKnown(r?.data?.error) || r?.data?.message || t('todoFailed'));
  }
  press.sending = false;
  press.settled = loadSeq;
  moveInFolds(press.todo);
  load({ preservePages: true });
}

function pressTodo(todo, want, held = false) {
  unsayTodo(todo.id);
  let press = todoPresses.get(todo.id);
  if (!press) todoPresses.set(todo.id, press = { todo, want: todo.state, held: false, sending: false });
  press.want = want;
  press.held = held;
  sendTodo(press);
  return press;
}

function undoTodos(list) {
  for (const { id, was, state, press: made, verify } of list) {
    const press = todoPresses.get(id) ?? made;
    if (press !== made || press.want !== state) continue;
    todoPresses.set(id, press);
    press.want = was;
    press.held = false;
    sendTodo(press, verify);
  }
  if (todoBatch === list) todoBatch = [];
  render();
}

function sayTodos(list, said, action = 'undo') {
  const id = undoStack.push(said(list), {
    duration: UNDO_WINDOW_MS, action: { label: t(action), run: () => undoTodos(list) },
    onDismiss: (reason) => {
      todoToasts.delete(id);
      if (reason !== 'action') list.length = 0; // a retiring button can still receive a click
    },
  });
  todoToasts.set(id, { list, said });
  return id;
}

const saidTicked = (list) => (list.length > 1 ? fill('todoWillTellMany', { n: list.length }) : t('todoWillTell'));

// A later press or a refusal retires that item's earlier undo, including in a grouped notice.
function unsayTodo(todoId) {
  const keep = (entry) => entry.id !== todoId;
  if (todoBatch.some((entry) => entry.id === todoId)) todoBatch = todoBatch.filter(keep);
  for (const [id, { list, said }] of [...todoToasts]) {
    const left = list.filter(keep);
    if (left.length === list.length) continue;
    undoStack.dismiss(id, 'replaced');
    if (!left.length) continue;
    const next = sayTodos(left, said);
    if (id === todoToast) { todoToast = next; todoBatch = left; }
  }
}

function settleTodos() {
  for (const press of todoPresses.values()) press.held = false;
  todoBatch = [];
  render();
}

function tickTodo(todo) {
  const current = todoPresses.get(todo.id)?.want ?? todo.state;
  if (current === 'done') { // a second press takes the tick off where it stands
    pressTodo(todo, 'open');
    render();
    return;
  }
  const press = pressTodo(todo, 'done', true);
  todoBatch = [...todoBatch, { id: todo.id, was: current, state: 'done', press }];
  if (todoToast) undoStack.dismiss(todoToast, 'replaced');
  todoToast = sayTodos(todoBatch, saidTicked);
  clearTimeout(todoHoldTimer);
  todoHoldTimer = setTimeout(settleTodos, TODO_HOLD_MS);
  render();
}

function moveTodo(todo, state) {
  const was = todoPresses.get(todo.id)?.want ?? todo.state;
  todoOpenRow = '';
  const press = pressTodo(todo, state);
  sayTodos([{ id: todo.id, was, state, press }], () => t(TODO_MOVED[state]));
  render();
}

function addTodo(project, input) {
  const title = input.value.trim();
  if (!title) return;
  const cid = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  input.value = '';
  todoAll.add(project); // it has no day yet, so it stands among the rest
  const item = {
    id: `new:${cid}`, cid, project, title, state: 'open', date: null, rev: 0, by: 'owner', added_by: 'owner',
    created_at: new Date().toISOString(), pending: true,
  };
  todoAdds.set(cid, item);
  sendTodoAdd(item);
}

async function sendTodoAdd(item) {
  const epoch = sessionEpoch;
  const { project, title, cid } = item;
  item.failed = false;
  render();
  let r = null;
  try {
    r = await api('/owner/todo/add', { project, title, cid });
  } catch { /* told below */ }
  if (epoch !== sessionEpoch) {
    if (r?.status === 200 && recoveredTodos.some(draft => draft.cid === cid)) {
      recoveredTodos = recoveredTodos.filter(draft => draft.cid !== cid);
      render();
    }
    return;
  }
  if (r?.status === 401) { handleUnauthorized(epoch); return; }
  if (!todoAdds.has(cid)) return; // A snapshot already confirmed this submission.
  if (r?.status === 200 && r.data.todo) {
    todoAdds.delete(cid);
    const items = ui.data?.todos?.items;
    if (items && !items.some((item) => item.id === r.data.todo.id)) items.push(r.data.todo);
    render();
    load({ preservePages: true });
    return;
  }
  item.failed = true;
  if (r?.data?.error) showStatusError(tKnown(r.data.error) || t('todoFailed'));
  render();
}

function todoRing() {
  const ns = 'http://www.w3.org/2000/svg';
  const shape = (name, attrs) => {
    const el = document.createElementNS(ns, name);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    return el;
  };
  const svg = shape('svg', { viewBox: '0 0 24 24', 'aria-hidden': 'true', focusable: 'false' });
  svg.append(
    shape('circle', { class: 'ds-check-ring__dash', cx: 12, cy: 12, r: 10.2 }),
    shape('circle', { class: 'ds-check-ring__arc', cx: 12, cy: 12, r: 10.2, pathLength: 100 }),
    shape('circle', { class: 'ds-check-ring__disc', cx: 12, cy: 12, r: 11.2 }),
    shape('path', { class: 'ds-check-ring__tick', d: 'M7.6 12.4l3 3 5.9-6.2', pathLength: 20 }),
  );
  return h('span', { class: 'ds-check-ring', 'data-state': 'todo' }, svg);
}

async function copyTodo(todo, button) {
  try {
    await navigator.clipboard.writeText(todo.copy);
    button.textContent = t('todoCopied');
    setTimeout(() => { button.textContent = t('todoCopy'); }, 1500);
  } catch {
    showStatusError(t('manualCopy'));
  }
}

function todoDetail(row) {
  const todo = row.todo;
  const act = (name, label, run, cls = 'todo-btn') => h('button', {
    type: 'button', class: cls, 'data-todo-act': name, text: t(label), disabled: todo.pending,
    onclick: (ev) => run(row.todo, ev.currentTarget),
  });
  const link = parseHttpsPreviewUrl(todo.link);
  return [
    todo.note && h('p', { class: 'todo-note', text: todo.note }),
    todo.copy && h('p', { class: 'todo-quote', text: todo.copy }),
    todo.state === 'done' && todo.proof && h('p', { class: 'todo-note muted', text: fill('todoProof', { proof: todo.proof }) }),
    h('div', { class: 'todo-acts' },
      todo.copy && act('copy', 'todoCopy', copyTodo, 'todo-btn primary'),
      link && h('a', { class: 'todo-btn primary', href: link.href, target: '_blank', rel: 'noopener noreferrer', text: t('todoOpen') }),
      todo.state === 'open' && act('park', 'todoPark', (item) => moveTodo(item, 'parked')),
      todo.state === 'open' && act('drop', 'todoDrop', (item) => moveTodo(item, 'dropped')),
      todo.state !== 'open' && act('back', 'todoBack', (item) => moveTodo(item, 'open')),
      todo.card_title && h('span', { class: 'todo-src', text: fill('todoFrom', { title: todo.card_title }) })),
  ].filter(Boolean);
}

function makeTodoRow(key) {
  const ring = todoRing();
  const ck = h('button', { type: 'button', class: 'todo-ck', role: 'checkbox' }, ring);
  const titleText = h('span');
  const mark = h('small', { class: 'todo-mark' });
  const proj = h('small', { class: 'todo-proj' });
  const tx = h('button', { type: 'button', class: 'todo-tx' },
    h('span', { class: 'todo-words' }, h('span', { class: 'todo-title' }, titleText), mark), proj, svgIcon('i-chev'));
  const detail = h('div', { class: 'todo-detail-in' });
  const el = h('div', { class: 'todo-it' },
    h('div', { class: 'todo-clip' }, h('div', { class: 'todo-row' }, ck, tx), h('div', { class: 'todo-detail' }, detail)));
  const row = { el, ck, ring, tx, titleText, mark, proj, detail, sig: '', todo: null };
  ck.addEventListener('click', () => tickTodo(row.todo));
  tx.addEventListener('click', () => {
    if (row.todo.failed) return sendTodoAdd(row.todo);
    todoOpenRow = todoOpenRow === key ? '' : key;
    render();
  });
  return row;
}

function updateTodoRow(row, key, todo, project) {
  row.todo = todo;
  const done = todo.state === 'done';
  const open = todoOpenRow === key;
  row.el.dataset.todo = todo.id;
  row.el.classList.toggle('done', done);
  row.el.classList.toggle('open', open);
  row.ring.dataset.state = done ? 'done' : 'todo';
  row.ck.setAttribute('aria-checked', String(done));
  row.ck.setAttribute('aria-label', todo.title);
  row.ck.disabled = Boolean(todo.pending);
  row.tx.disabled = Boolean(todo.pending && !todo.failed);
  if (todo.pending) row.tx.removeAttribute('aria-expanded');
  else row.tx.setAttribute('aria-expanded', String(open));
  if (row.titleText.textContent !== todo.title) row.titleText.textContent = todo.title;
  row.proj.textContent = project ?? '';
  const problem = todo.failed ? 'todoRetryAdd' : todo.problem === 'no_agent' ? 'todoNoAgent' : todo.problem === 'not_delivered' ? 'todoNotDelivered' : null;
  row.mark.textContent = problem ? t(problem) : done && todo.by === 'agent' ? t('todoByAgent') : '';
  row.mark.classList.toggle('bad', Boolean(problem));
  row.detail.inert = !open;
  const sig = JSON.stringify([todo.state, todo.rev, todo.note, todo.copy, todo.link, todo.proof, todo.card_title, ui.lang]);
  // What folds away keeps what it showed until it has.
  if (open && sig !== row.sig) {
    row.sig = sig;
    row.detail.replaceChildren(...todoDetail(row));
  }
}

// A row on its way out folds up, and the focus in it goes to the row that takes its place.
function leaveTodoRow(el, list) {
  if (el.contains(document.activeElement)) {
    const rows = [...list.querySelectorAll(':scope > .todo-it:not(.gone)')];
    const at = rows.indexOf(el);
    const next = [...rows.slice(at + 1), ...rows.slice(0, at).reverse()][0]?.querySelector('.todo-ck')
      ?? list.parentElement.querySelector('.todo-add input');
    next?.focus({ preventScroll: true });
  }
  el.classList.add('gone');
  el.inert = true;
  setTimeout(() => el.remove(), prefersReducedMotion() ? 0 : 400);
}

function makeTodoRest(scope) {
  const label = h('span');
  const button = h('button', { type: 'button', onclick: () => {
    if (!todoAll.delete(scope)) todoAll.add(scope);
    render();
  } }, label, svgIcon('i-chev'));
  return { el: h('div', { class: 'todo-rest' }, button), label, button, todo: null };
}

function syncTodoList(list, rows, lines) {
  const wanted = new Set(lines.map((line) => line.key));
  for (const [key, row] of rows) {
    if (wanted.has(key)) continue;
    rows.delete(key);
    if (row.todo) leaveTodoRow(row.el, list);
    else row.el.remove();
  }
  const active = document.activeElement;
  let next = list.firstElementChild;
  for (const line of lines) {
    let row = rows.get(line.key);
    if (!row) {
      row = line.todo ? makeTodoRow(line.key) : line.rest ? makeTodoRest(line.scope) : { el: h('div', { class: 'todo-when' }), todo: null };
      rows.set(line.key, row);
    }
    if (line.todo) updateTodoRow(row, line.key, line.todo, line.project);
    else if (line.rest) {
      const all = todoAll.has(line.scope);
      row.label.textContent = all ? t('showFewer') : fill('moreCount', { n: line.rest });
      row.button.setAttribute('aria-expanded', String(all));
    } else row.el.textContent = line.label;
    while (next?.classList.contains('gone')) next = next.nextElementSibling;
    if (row.el === next) next = next.nextElementSibling;
    else list.insertBefore(row.el, next);
  }
  if (active && active !== document.activeElement && list.contains(active)) active.focus({ preventScroll: true });
}

const foldVersion = (todos, project, state) => todos.versions?.[`${project} ${state}`] ?? todos;

async function readTodoFold(project, state, more = false) {
  const fold = todoFolds.get(`${project} ${state}`);
  if (!fold || fold.loading) return;
  const epoch = sessionEpoch;
  const snapshot = ui.data.todos;
  Object.assign(fold, { loading: true, error: false, stale: false, snapshot: foldVersion(snapshot, project, state) });
  const current = () => !fold.stale && fold.snapshot === foldVersion(ui.data.todos, project, state);
  try {
    // Refresh every page the owner has opened, even if another device changed only a note.
    const query = new URLSearchParams({ project, state });
    const items = new Map((more ? fold.items : []).map((item) => [item.id, item]));
    let next = more ? fold.next : null;
    let pages = more ? fold.pages || 0 : 0;
    const target = more ? pages + 1 : fold.pages || 1;
    do {
      if (next) query.set('cursor', next);
      const r = await api(`/owner/todos?${query}`);
      if (epoch !== sessionEpoch) return;
      if (r.status !== 200) throw new Error('refused');
      for (const item of r.data.items) items.set(item.id, item);
      next = r.data.next;
      pages++;
    } while (next && pages < target && current());
    if (current()) Object.assign(fold, { items: [...items.values()], next, pages });
  } catch {
    if (epoch !== sessionEpoch) return;
    if (current()) fold.error = snapshot;
  }
  fold.loading = false;
  render();
}

function makeTodoFold(project, state, label) {
  const title = h('span');
  const count = h('span', { class: 'sec-count num' });
  const bad = h('small', { class: 'todo-mark bad' });
  const button = h('button', { type: 'button', class: 'fold-head', 'data-todo-fold': state }, title, count, bad, svgIcon('i-chev'));
  const list = h('div', { class: 'todo-list' });
  const say = h('p', { class: 'muted todo-say', role: 'status' });
  const more = h('button', { type: 'button', class: 'ghost-btn todo-more' });
  const body = h('div', {}, h('div', { class: 'todo-card' }, list), say, more);
  const el = h('div', { class: 'todo-fold' }, h('div', { class: 'sec-head' }, button), body);
  button.addEventListener('click', () => {
    const key = `${project} ${state}`;
    const fold = todoFolds.get(key) ?? { open: false, items: [], next: null };
    todoFolds.set(key, fold);
    fold.open = !fold.open;
    if (fold.open) fold.stale = true;
    else fold.snapshot = null;
    fold.error = false;
    render();
  });
  more.addEventListener('click', () => {
    const fold = todoFolds.get(`${project} ${state}`);
    readTodoFold(project, state, !fold.error);
  });
  return { el, state, label, title, count, bad, button, list, say, more, body, rows: new Map() };
}

function drawTodoFold(d, project, part) {
  const fold = todoFolds.get(`${project} ${part.state}`);
  const total = d.todos?.counts?.[project]?.[part.state] ?? 0;
  // What was just pressed shows where it went before the board says so.
  const items = new Map((fold?.items ?? []).map((item) => [item.id, item]));
  for (const [id, press] of todoPresses) {
    if (press.todo.project !== project) continue;
    if (press.want === part.state && !press.held) items.set(id, { ...press.todo, state: press.want, by: items.get(id)?.by ?? 'owner' });
    else items.delete(id);
  }
  const shown = fold?.open ? [...items.values()].filter((item) => item.state === part.state) : [];
  part.el.hidden = !total && !shown.length;
  part.title.textContent = t(part.label);
  part.count.textContent = total ? String(total) : '';
  // One that no agent could be told about says so without the fold being opened.
  const stuck = d.todos?.items.find((item) => item.project === project && item.state === part.state && item.problem);
  part.bad.textContent = stuck ? t(stuck.problem === 'no_agent' ? 'todoNoAgent' : 'todoNotDelivered') : '';
  part.button.setAttribute('aria-expanded', String(Boolean(fold?.open)));
  part.body.hidden = !fold?.open;
  if (!fold?.open) return;
  const refresh = fold.error ? fold.error !== d.todos : fold.stale || fold.snapshot !== foldVersion(d.todos, project, part.state);
  if (!part.el.hidden && !fold.loading && refresh) readTodoFold(project, part.state);
  syncTodoList(part.list, part.rows, shown.map((item) => ({ key: `${part.state} ${item.id}`, todo: item })));
  part.say.textContent = fold.error ? t('loadFailed') : fold.loading && !fold.items.length ? t('todoLoading') : '';
  part.say.hidden = !part.say.textContent;
  part.more.textContent = t(fold.error ? 'tryAgain' : 'todoMore');
  if (fold.error) part.more.setAttribute('aria-label', `${t('tryAgain')} ${t(part.label)}`);
  else part.more.removeAttribute('aria-label');
  part.more.hidden = !(fold.error || fold.next);
}

function makeTodoBox(scope) {
  const title = h('span');
  const count = h('span', { class: 'sec-count num' });
  const head = h('div', { class: 'sec-head' }, h('h2', {}, title, count));
  const list = h('div', { class: 'todo-list' });
  const card = h('div', { class: 'todo-card' }, list);
  let input = null;
  if (scope !== ALL_PROJECT) {
    input = h('input', { type: 'text', maxlength: 80, enterkeyhint: 'done', autocomplete: 'off' });
    input.addEventListener('input', syncTodoWarning);
    const form = h('form', { class: 'todo-add' }, h('span', { 'aria-hidden': 'true', text: '+' }), input);
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      addTodo(scope, input);
    });
    card.append(form);
  }
  const folds = scope === ALL_PROJECT ? [] : TODO_FOLDS.map(([state, label]) => makeTodoFold(scope, state, label));
  const sec = h('section', { class: 'sec', 'data-section': 'todos' }, head, card, ...folds.map((part) => part.el));
  return { sec, head, title, count, card, list, input, folds, rows: new Map(), empty: true };
}

// What is open, by day: on a project's page its own, in the focus stream every project's with the name at the end.
// Returns null when there is nothing to draw.
function todoSection(d) {
  if (!d.todos) return null;
  const scope = ui.project;
  const isAll = scope === ALL_PROJECT;
  const visible = visibleProjectSet(d);
  const today = todoToday(d);
  const shown = openTodos(d).filter((item) => (isAll ? visible.has(item.project) : item.project === scope));
  if (isAll && !shown.length) return null;
  const near = todoNear(shown, today, isAll);
  const rest = shown.length - near.length;
  const lines = todoLines(rest && todoAll.has(scope) ? shown : near, today);
  if (isAll) for (const line of lines) if (line.todo) line.project = projectLabel(line.todo.project);
  if (rest) lines.push({ key: 'rest', rest, scope });
  let box = todoBoxes.get(scope);
  if (!box) todoBoxes.set(scope, box = makeTodoBox(scope));
  box.title.textContent = t('secTodos');
  const waiting = shown.filter((item) => item.state === 'open').length;
  box.waiting = waiting;
  box.count.textContent = waiting ? String(waiting) : '';
  syncTodoList(box.list, box.rows, lines);
  if (box.input) {
    const hint = t(lines.length ? 'todoAddShort' : 'todoAdd');
    box.input.placeholder = hint;
    box.input.setAttribute('aria-label', t('todoAdd'));
  }
  for (const part of box.folds) drawTodoFold(d, scope, part);
  box.head.hidden = !lines.length;
  box.empty = !lines.length && box.folds.every((part) => part.el.hidden);
  return box;
}

let hiddenSec = null; // kept, so a refresh does not take the focus off it
function hiddenHead(total, urgent) {
  if (!hiddenSec) {
    const btn = h('button', { type: 'button', class: 'fold-head', onclick: () => { ui.hiddenOpen = !ui.hiddenOpen; render(); } },
      h('span'), h('span'), svgIcon('i-chev'));
    hiddenSec = h('section', { class: 'sec', 'data-section': 'hidden' }, h('div', { class: 'sec-head' }, h('h2', {}, btn)));
  }
  const btn = hiddenSec.querySelector('button');
  btn.setAttribute('aria-expanded', String(ui.hiddenOpen));
  btn.children[0].textContent = t('hiddenSections');
  btn.children[1].className = urgent.count ? `pill pill-${urgent.tone}` : 'sec-count num';
  btn.children[1].textContent = String(urgent.count || total || '');
  return hiddenSec;
}

function syncBoardView(d, main) {
  if (!d.projects.length) {
    teardownBoardRegistry();
    main.replaceChildren(h('div', { class: 'empty-box', text: t('noProjects') }));
    return;
  }

  if (!boardHost || !main.contains(boardHost)) {
    boardHost = h('div', { class: 'focus-col' });
    main.replaceChildren(boardHost);
  }

  const visible = visibleProjectSet(d);
  const isAll = ui.project === ALL_PROJECT;
  const match = (proj) => (isAll ? visible.has(proj) : proj === ui.project);

  const cards = d.cards.filter((c) => match(c.project));
  const standaloneQs = d.questions.filter((q) => q.source !== 'card_you' && match(q.project));
  const projTasks = ui.openTasks.filter((tk) => match(tk.project));

  const sectionOf = sectionFinder(d);
  const inSection = new Map();
  for (const c of cards) {
    const section = sectionOf(c);
    if (!inSection.has(section)) inSection.set(section, []);
    inSection.get(section).push(c);
  }

  const liveCardIds = new Set();
  const liveQIds = new Set();
  const liveSectionKeys = new Set();
  const nextSections = [];

  const mountCardSection = (titleKey, section, extraQs = []) => {
    const list = inSection.get(section) ?? [];
    const total = list.length + extraQs.length;
    if (!total) return;
    liveSectionKeys.add(section);
    const rec = ensureSectionNode(section, t(titleKey), total);
    const childNodes = [];
    if (!rec.listEl.hidden) {
      const byProject = isAll && ['done-today', 'done-before'].includes(section);
      const makeCard = (c) => {
        liveCardIds.add(cardId(c));
        return ensureCardNode(c, { section, inCalm: Boolean(rec.foldBtn), showProject: isAll && !byProject, displayData: d });
      };
      childNodes.push(...(byProject ? doneRows(rec, section, list, makeCard) : list.map(makeCard)));
    }
    for (const q of extraQs) {
      liveQIds.add(qIdStr(q));
      childNodes.push(ensureStandaloneQuestionNode(q, isAll));
    }
    if (section === 'you') {
      const n = suggestedAnswers(d).length;
      rec.batchRow ??= h('button', { type: 'button', class: 'batch-row', 'aria-haspopup': 'dialog', onclick: openBatch }, h('span'), svgIcon('i-chev'));
      rec.batchRow.firstElementChild.textContent = fill('batchRow', { n });
      if (n > 1) childNodes.unshift(rec.batchRow);
    }
    syncChildList(rec.listEl, childNodes);
    nextSections.push(rec.secEl);
  };

  // What waits for a day is read by its day, the nearest first; what waits for no day comes after.
  inSection.get('waiting')?.sort((a, b) => (Date.parse(a.due_at) || Infinity) - (Date.parse(b.due_at) || Infinity) || 0);

  const mountYou = () => {
    const turned = pickYou([...(inSection.get('you') ?? []).map(cardId), ...standaloneQs.map(questionId)]);
    mountCardSection('secYou', 'you', standaloneQs);
    if (!turned) return;
    // It fades in, and cannot be pressed until it stands: the press was for the one before.
    const { bodyWrap } = youEntry(turned);
    bodyWrap.classList.add('is-next');
    setTimeout(() => bodyWrap.classList.remove('is-next'), 450);
  };
  const todos = todoSection(d);
  const mountTasks = () => {
    if (!projTasks.length && !d.has_more_open_tasks) return;
    liveSectionKeys.add('tasks');
    let tasksRec = sectionRegistry.get('tasks');
    if (!tasksRec) {
      const titleSpan = h('span');
      const countSpan = h('span', { class: 'sec-count num' });
      const panelEl = h('div', { class: 'panel' });
      const secEl = h('section', { class: 'sec', 'data-section': 'tasks' },
        h('div', { class: 'sec-head' }, h('h2', {}, titleSpan, countSpan)),
        panelEl);
      tasksRec = { secEl, titleSpan, countSpan, panelEl };
      sectionRegistry.set('tasks', tasksRec);
    }
    tasksRec.titleSpan.textContent = t('openTasks');
    setFlowCount(tasksRec.countSpan, projTasks.length, switchingProject());
    tasksRec.panelEl.replaceChildren(
      ...(projTasks.length ? projTasks.map(openTaskRow) : [h('p', { class: 'muted', text: t('noTasks') })]),
      ...(d.has_more_open_tasks
        ? [h('p', {}, h('button', { type: 'button', class: 'ghost-btn', onclick: loadMoreTasks }, t('loadMore')))]
        : []),
    );
    nextSections.push(tasksRec.secEl);
  };
  const mounts = {
    you: mountYou,
    look: () => mountCardSection('secLook', 'look'),
    stopped: () => mountCardSection('secStopped', 'stopped'),
    todos: () => { if (todos) nextSections.push(todos.sec); },
    doing: () => mountCardSection('secDoing', 'doing'),
    queued: () => mountCardSection('secQueued', 'queued'),
    waiting: () => mountCardSection('secWaiting', 'waiting'),
    todo: () => mountCardSection('secTodo', 'todo'),
    tasks: mountTasks,
    'done-hour': () => mountCardSection('secDoneHour', 'done-hour'),
    'done-today': () => mountCardSection('secDoneToday', 'done-today'),
    'done-before': () => mountCardSection('secDoneBefore', 'done-before'),
  };
  const order = [...new Set([...(own().order ?? []), ...SECTION_IDS])];
  const hidden = order.filter((id) => own().hidden?.includes(id));
  for (const id of order) if (!hidden.includes(id)) mounts[id]();

  // What the owner's settings hide is one press away at the end, and says when something in there waits for the owner.
  const away = Object.fromEntries(hidden.map((id) => [id, inSection.get(id)?.length ?? 0]));
  if ('you' in away) away.you += standaloneQs.length;
  if ('todos' in away) away.todos = todos?.waiting ?? 0;
  if ('tasks' in away) away.tasks = projTasks.length;
  const total = Object.values(away).reduce((sum, n) => sum + n, 0);
  // A to-do section holding only its add line does not make a page with something on it.
  if (!total && !d.has_more_open_tasks && nextSections.every((sec) => sec === todos?.sec && todos.empty)) {
    const gettingStarted = isAll && !d.cards.length && !d.questions.length && !ui.openTasks.length;
    nextSections.unshift(gettingStarted ? firstSteps(visible) : h('div', { class: 'empty-box', text: t('noCards') }));
  }
  if (total || (todos && hidden.includes('todos')) || (d.has_more_open_tasks && hidden.includes('tasks'))) {
    nextSections.push(hiddenHead(total, attentionBadge({ you: away.you ?? 0, stop: away.stopped ?? 0, look: away.look ?? 0 })));
    if (ui.hiddenOpen) for (const id of hidden) mounts[id]();
  }
  syncChildList(boardHost, nextSections);

  // Clean up removed card ResizeObservers & section entries.
  for (const [id, entry] of [...cardRegistry.entries()]) {
    if (!liveCardIds.has(id)) {
      entry.autoHeightApi?.destroy?.();
      activeAutoHeightCards.delete(entry.el);
      cardRegistry.delete(id);
    }
  }
  for (const [qKey, entry] of [...standaloneQRegistry.entries()]) {
    if (!liveQIds.has(qKey)) {
      entry.autoHeightApi?.destroy?.();
      activeAutoHeightCards.delete(entry.el);
      standaloneQRegistry.delete(qKey);
    }
  }
  for (const secKey of [...sectionRegistry.keys()]) {
    if (!liveSectionKeys.has(secKey)) sectionRegistry.delete(secKey);
  }
}

function openTaskRow(task) {
  const statusEl = h('span', { class: 'reply-status' });
  const eligible = eligibleAgentsForProject(task.project);
  const currentActive = eligible.some((a) => a.id === task.agent_id);

  let targetSelect = null;
  if (eligible.length > 0) {
    const defaultAgentId = currentActive ? task.agent_id : eligible[0].id;
    targetSelect = h('select', { class: 'task-select', 'aria-label': t('taskReassign') },
      ...eligible.map((a) => h('option', { value: a.id, selected: a.id === defaultAgentId }, a.label || a.id)));
    targetSelect.value = defaultAgentId;
  }

  const cancel = async () => {
    const reqEpoch = sessionEpoch;
    const { status: code, data } = await api('/owner/task/withdraw', { task_id: task.id_str });
    if (reqEpoch !== sessionEpoch) return;
    if (code === 401) { handleUnauthorized(reqEpoch); return; }
    if (code === 200) {
      showStatusDone(t('taskCancelled'));
      await load({ forceRender: true });
    } else {
      statusEl.textContent = data.message || data.error || String(code);
    }
  };
  const retry = async () => {
    if (!eligible.length) return;
    const claimed = task.status === 'claimed';
    if (claimed && !window.confirm(t('taskRetryClaimedWarn'))) return;
    const chosen = targetSelect ? targetSelect.value : task.agent_id;
    const reqEpoch = sessionEpoch;
    const { status: code, data } = await api('/owner/task/retry', {
      task_id: task.id_str,
      agent_id: chosen,
      force_claimed: claimed,
    });
    if (reqEpoch !== sessionEpoch) return;
    if (code === 401) { handleUnauthorized(reqEpoch); return; }
    if (code === 200) {
      showStatusDone(t('taskRetried'));
      await load({ forceRender: true });
    } else {
      statusEl.textContent = data.message || data.error || String(code);
    }
  };

  const isWarn = task.status === 'failed' || task.status === 'returned' || task.status === 'checking';
  return h('div', { class: 'q-item' },
    h('div', { class: 'q-meta' },
      metaLine(task),
      h('span', { class: isWarn ? 'badge warn' : 'badge', text: task.status === 'returned' ? returnedText(task) : t(`receipt_${task.status}`) })),
    h('div', { class: 'q-body' }, saidText(task.body, task.project)),
    h('div', { class: 'task-actions' },
      targetSelect,
      h('button', {
        type: 'button', class: 'ghost-btn', disabled: !eligible.length, onclick: retry,
        'aria-label': eligible.length ? `${t('taskRetry')} ${projectLabel(task.project)} / ${task.body}` : null,
      }, eligible.length ? t('taskRetry') : t('taskNoActiveAgent')),
      h('button', { type: 'button', class: 'danger-btn', onclick: cancel }, t('taskCancel')),
      statusEl));
}

// Fetched is not confirmed: the agent may have acted on it before it was removed.
const returnedText = (message) => t(message.fetched_at ? 'receipt_returned_claimed' : 'receipt_returned');

function receiptBadge(q) {
  if (q.withdrawn_at && !q.reply_id) {
    if (q.superseded_by) return h('span', { class: 'badge', text: t('questionUpdated') });
    if (q.agent_revoked_at) return h('span', { class: 'badge warn', text: t('withdrawn') });
    return h('span', { class: 'badge', text: t('questionClosed') });
  }
  if (q.reply_withdrawn_at) return h('span', { class: 'badge warn', text: returnedText(q) });
  if (q.receipt === 'delivered') return h('span', { class: 'badge ok', text: t('receipt_delivered') });
  if (q.receipt === 'checking') return h('span', { class: 'badge warn', text: t('receipt_checking') });
  if (q.receipt === 'failed') return h('span', { class: 'badge warn', text: `${t('receipt_failed')}: ${q.refusal ?? ''}` });
  if (q.fetched_at) return h('span', { class: 'badge', text: t('receipt_claimed') });
  return h('span', { class: 'badge', text: t('receipt_queued') });
}

function answeredRowActions(q) {
  if (!q.reply_id || q.withdrawn_at) return null;
  if (q.receipt !== 'failed' && q.receipt !== 'checking' && !q.reply_withdrawn_at) return null;
  const replyIdStr = String(q.reply_id_str ?? q.reply_id);
  const statusEl = h('span', { class: 'reply-status' });
  if (q.agent_revoked_at) {
    statusEl.textContent = t('agentRevokedReply');
    return h('div', { class: 'task-actions' }, statusEl);
  }
  let retryBtn;
  let reopenBtn;
  const about = `${projectLabel(q.project)} / ${q.key ? aboutCard(q) : q.body}`;
  retryBtn = h('button', {
    type: 'button',
    class: 'ghost-btn',
    'data-reply-retry': replyIdStr,
    'aria-label': `${t('replyRetry')} ${about}`,
    text: t('replyRetry'),
    onclick: () => retryOrReopenReply({ replyIdStr, action: 'retry', btnEl: retryBtn, peerBtns: [reopenBtn], statusEl }),
  });
  reopenBtn = h('button', {
    type: 'button',
    class: 'ghost-btn',
    'data-reply-reopen': replyIdStr,
    'aria-label': `${t('replyReopen')} ${about}`,
    text: t('replyReopen'),
    onclick: () => retryOrReopenReply({ replyIdStr, action: 'reopen', btnEl: reopenBtn, peerBtns: [retryBtn], statusEl }),
  });
  return h('div', { class: 'task-actions' }, retryBtn, reopenBtn, statusEl);
}

let listView = null;

// Compare exact row signatures, including labels resolved from other lists.
// Each panel keeps its scroll container and only replaces changed rows.
function syncRows(host, rows, makeRow, dependencies) {
  const previous = listView.rows.get(host) ?? new Map();
  const next = new Map();
  let changed = rows.length !== previous.size;
  const today = dayIn(boardTz()); // after midnight a clock alone would name the wrong day
  for (const [index, row] of rows.entries()) {
    const key = qIdStr(row);
    const signature = JSON.stringify([row, dependencies?.(row), today]);
    const old = previous.get(key);
    const node = old?.signature === signature ? old.node : makeRow(row);
    if (node !== host.children[index]) changed = true;
    next.set(key, { signature, node });
  }
  if (!changed) return;
  syncChildList(host, Array.from(next.values(), entry => entry.node));
  listView.rows.set(host, next);
}

function loadMoreButton(action) {
  return h('p', {}, h('button', { type: 'button', class: 'ghost-btn', onclick: action }, t('loadMore')));
}

function syncMoreButton(host, button, available) {
  if (!available) button.remove();
  else if (!button.parentNode) host.append(button);
}

function questionPanel(title, empty, className) {
  const heading = h('h2', { text: t(title) });
  const list = h('div', { class: className });
  const placeholder = h('p', { class: 'muted', text: t(empty) });
  const panel = h('div', { class: 'panel' }, heading, list, placeholder);
  const labels = row => [agentName(row.agent_id), projectLabel(row.project)];
  function update(rows, makeRow, count, dependencies = labels) {
    const text = count == null ? t(title) : `${t(title)} (${count})`;
    if (heading.textContent !== text) heading.textContent = text;
    if (placeholder.hidden !== Boolean(rows.length)) placeholder.hidden = Boolean(rows.length);
    syncRows(list, rows, makeRow, dependencies);
  }
  return { panel, update };
}

function answeredRow(q) {
  return h('div', { class: 'q-item' },
    h('div', { class: 'q-meta' },
      metaLine(q),
      receiptBadge(q)),
    h('div', { class: 'q-body' }, saidText(shownWord(q, q.body), q.project)),
    q.reply_id ? h('div', { class: 'q-reply', text: shownReply(q) }) : null,
    answeredRowActions(q));
}

function questionsView() {
  const more = loadMoreButton(loadMoreTasks);
  const open = questionPanel('openQuestions', 'noQuestions', 'card-stack');
  const tasks = questionPanel('openTasks', 'noTasks');
  const answered = questionPanel('answeredQuestions', 'noAnswered');
  return {
    root: h('div', {}, open.panel, tasks.panel, answered.panel),
    update(d) {
      open.update(d.questions, renderStandaloneQuestionCard, d.questions.length,
        q => [agentName(q.agent_id), projectLabel(q.project), ui.drafts.get(draftKey(q)), earlierDrafts(q), replyNote(q)]);
      tasks.update(ui.openTasks, openTaskRow, d.open_tasks_total ?? ui.openTasks.length, task => [
        projectLabel(task.project), agentName(task.agent_id),
        eligibleAgentsForProject(task.project).map(a => [a.id, a.label]),
      ]);
      syncMoreButton(tasks.panel, more, d.has_more_open_tasks);
      answered.update(d.answered, answeredRow);
    },
  };
}

function formatPermissions(p) {
  if (!p) return '';
  const projs = p.projects === '*' ? t('allProjectsAccess') : (p.projects ?? []).join(', ');
  const acts = p.actions === '*' ? t('allActionsAccess') : (p.actions ?? []).join(', ');
  return `${projs} \u00b7 ${acts}`;
}

// The read and write switches an agent has after joining. The server decides what each covers; this shows and sets them.
function accessControls(a) {
  const controls = [];
  const change = (path, payload) => ownerWrite('agent:' + a.id, controls, path, payload);
  const rows = ['read', 'write'].map((name) => {
    const state = a.access[name];
    const label = t(name === 'read' ? 'accessRead' : 'accessWrite');
    const box = h('input', { type: 'checkbox', role: 'switch', class: 'ds-switch', 'data-access': name, 'aria-label': `${label} ${a.id}` });
    box.checked = state.on;
    let until = null;
    const set = async (body) => {
      await change('/owner/agents/access', { id: a.id, switch: name, ...body });
      // A change that took effect redrew this row; otherwise these go back to what still holds.
      box.checked = state.on;
      if (until) until.value = state.until ? 'keep' : '';
    };
    box.addEventListener('change', () => set({ on: box.checked }));
    if (state.on) {
      until = h('select', { class: 'task-select', 'data-until': name, 'aria-label': `${t('accessEnds')} ${label} ${a.id}` },
        state.until ? h('option', { value: 'keep', text: fill('accessUntil', { time: when(state.until, true) }) }) : null,
        [['', 'accessNoEnd'], ['1', 'accessHour'], ['24', 'accessDay'], ['168', 'accessWeek']]
          .map(([value, key]) => h('option', { value, text: t(key) })));
      until.value = state.until ? 'keep' : '';
      until.addEventListener('change', () => {
        if (until.value !== 'keep') set(until.value ? { on: true, hours: Number(until.value) } : { on: true });
      });
    }
    controls.push(...[box, until].filter(Boolean));
    const note = state.partial ? t('accessPartial') : state.expired_at ? fill('accessEnded', { time: when(state.expired_at, true) }) : null;
    return h('div', { class: 'access-row' },
      h('label', { class: 'access-switch' }, box, h('span', { text: label })),
      until, note ? h('span', { class: 'muted', text: note }) : null);
  });
  const states = Object.values(a.access);
  let off = null;
  if (states.some((state) => state.on || state.partial)) {
    off = h('button', { type: 'button', class: 'ghost-btn', 'data-access-off': a.id, text: t('accessAllOff') });
    off.addEventListener('click', () => change('/owner/agents/access/off', { id: a.id }));
    controls.push(off);
  }
  const { projects, actions } = a.permissions;
  return h('div', { class: 'access' },
    h('div', { text: projects === '*' ? t('allProjectsAccess') : projects.join(', ') }),
    rows,
    states.some((state) => state.partial) ? h('div', { class: 'muted', text: actions.join(', ') }) : null,
    off, a.computer?.removed && computerControl(a.id, false));
}

const accessState = (state) => `${t(state.on ? 'accessOn' : state.partial ? 'accessPartial' : 'accessOff')}${state.until ? ` ${fill('accessUntil', { time: when(state.until, true) })}` : ''}`;

function accessChangeRow(c) {
  let undo = null;
  if (c.undo) {
    undo = h('button', { type: 'button', class: 'ghost-btn', 'data-access-undo': c.id, text: t('undo') });
    undo.addEventListener('click', () => ownerWrite('change:' + c.id, [undo], '/owner/agents/access/undo', { change_id: c.id }));
  }
  return h('div', { class: 'access-change' },
    h('span', { class: 'muted', text: when(c.at, true) }),
    h('span', { text: `${agentName(c.agent)} \u00b7 ${t(c.switch === 'read' ? 'accessRead' : 'accessWrite')}: ${accessState(c.before)} \u2192 ${accessState(c.after)}` }),
    undo);
}

function agentRow(a) {
  const revoke = h('button', {
    type: 'button', class: 'danger-btn', text: t('revokeAgent'), 'data-revoke': a.id,
    'aria-label': t('revokeAgent') + ' ' + a.id,
  });
  revoke.addEventListener('click', () => {
    if (a.revoked_at || ownerWrites.has('agent:' + a.id) || !window.confirm(t('confirmRevoke') + '\n' + a.id)) return;
    ownerWrite('agent:' + a.id, [revoke], '/owner/agents/revoke', { id: a.id });
  });
  return h('tr', {},
    h('td', { 'data-label': t('agentId'), text: a.id }),
    h('td', { class: 'agent-name', text: a.label || a.id }),
    h('td', { 'data-label': t('agentKind'), text: a.kind }),
    h('td', { 'data-label': t('agentChannel'), text: a.channel === 'pull' ? t('channelPull') : a.channel }),
    h('td', { class: 'detail', 'data-label': t('agentPermissions') }, a.revoked_at || !a.access ? formatPermissions(a.permissions) : accessControls(a)),
    h('td', { class: 'agent-status' }, h('span', { class: a.revoked_at ? 'badge warn' : 'badge ok', text: a.revoked_at ? `${t('revoked')} ${when(a.revoked_at)}` : t('active') })),
    h('td', { 'data-label': t('agentLastSeen'), text: when(a.last_seen_at) }),
    h('td', { class: 'agent-action' }, a.revoked_at ? null : revoke));
}

function detailValue(key, value) {
  if (typeof value === 'boolean') return t(value ? 'yes' : 'no');
  if (key === 'state' || key === 'prev_state') return named(CARD_WORDS.has(value) ? 'state_' : 'was_', value);
  if (key === 'status' || key === 'receipt') return named('receipt_', value);
  if (key === 'agent' || key === 'from_agent') return agentName(value);
  if (key.endsWith('_at') || key.endsWith('_until')) return when(value, true);
  if (typeof value === 'string') return value;
  if (typeof value.on === 'boolean') return accessState(value);
  return Array.isArray(value) && value.every((x) => typeof x === 'string') ? value.join(', ') : JSON.stringify(value);
}

function summary(detail) {
  if (!detail || typeof detail !== 'object') return '';
  // An id is kept twice, as a number and as text; once is enough to read.
  const text = Object.entries(detail).filter(([k, v]) => v !== null && v !== undefined && !k.endsWith('_id_str'))
    .map(([k, v]) => `${named('f_', k)}: ${detailValue(k, v)}`).join(' \u00b7 ');
  return text.length > 300 ? `${text.slice(0, 300)}\u2026` : text;
}

function activityRow(e) {
  return h('tr', {},
    h('td', { text: when(e.at, true) }),
    h('td', { text: actorName(e.actor) }),
    h('td', { text: named('act_', e.action) }),
    h('td', { text: [e.project ? projectLabel(e.project) : null, e.target].filter(Boolean).join(' \u00b7 ') }),
    h('td', { class: 'detail', text: summary(e.detail) }));
}

function tableView(activity) {
  const columns = activity ? ['when', 'who', 'what', 'where', 'details']
    : ['agentId', 'agentLabel', 'agentKind', 'agentChannel', 'agentPermissions', 'agentStatus', 'agentLastSeen', 'cmdkGroupActions'];
  const body = h('tbody');
  const table = h('table', { class: activity ? 'data-tbl' : 'data-tbl agents-table' },
    h('thead', {}, h('tr', {}, columns.map(key => h('th', { text: t(key) })))), body);
  const empty = h('div', { class: 'empty-box', text: t(activity ? 'noActivity' : 'noAgents') });
  const more = activity ? loadMoreButton(() => loadAudit(true)) : null;
  const create = activity ? null : h('button', {
    type: 'button', class: 'pri-btn', id: 'create-invite', text: t('createInvite'), onclick: openInvite,
  });
  const panel = h('div', { class: 'panel table-wrap' }, create, table, empty);
  // The agents view also lists the latest access changes, each of which can be put back.
  const changes = h('div', { class: 'access-changes' });
  const changesPanel = h('div', { class: 'panel' }, h('h2', { text: t('accessChanges') }), changes);
  return {
    root: activity ? panel : h('div', {}, panel, changesPanel),
    update(d) {
      if (create) create.textContent = visibleProjectSet(d).size ? t('createInvite') : t('manageProjects');
      const rows = activity ? ui.audit : d.agents;
      if (table.hidden !== !rows.length) table.hidden = !rows.length;
      if (empty.hidden !== Boolean(rows.length)) empty.hidden = Boolean(rows.length);
      if (more) syncMoreButton(panel, more, rows.length && !ui.auditDone);
      if (activity) {
        syncRows(body, rows, activityRow, e => [actorName(e.actor), projectLabel(e.project)]);
        return;
      }
      syncRows(body, rows, agentRow);
      const recent = (d.access_changes ?? []).slice(0, 10);
      changesPanel.hidden = !recent.length;
      syncRows(changes, recent, accessChangeRow, (c) => agentName(c.agent));
    },
  };
}

// A single list moves between the sidebar and the phone board. Keep the native disclosures and focus across polls.
const computers = h('section', { class: 'computers' });
const metrics = ['cpu', 'memory', 'disk'];

function trend(points, key, now, reading) {
  const ns = 'http://www.w3.org/2000/svg';
  const plot = document.createElementNS(ns, 'svg');
  const value = reading[key] + '%';
  plot.setAttribute('role', 'img');
  plot.setAttribute('viewBox', '0 0 288 100');
  plot.setAttribute('preserveAspectRatio', 'none');
  if (key === 'disk') {
    plot.setAttribute('class', 'computer-meter');
    plot.setAttribute('aria-label', t(key) + ' ' + value);
    const bar = document.createElementNS(ns, 'rect');
    bar.setAttribute('width', value);
    bar.setAttribute('height', '100%');
    bar.setAttribute('rx', '2');
    plot.append(bar);
  } else {
    const values = points.map(p => p[key]);
    plot.setAttribute('aria-label', fill('computerRange', { metric: t(key), min: Math.min(...values), max: Math.max(...values) }));
    // Close each shaded stretch on the baseline, leaving missing intervals unpainted.
    let line = '', area = '';
    for (const [i, p] of points.entries()) {
      // Leave four viewBox units on each side for the round caps, even at 0% and 100%.
      const x = (284 - Math.max(0, now - p.at) * 280 / 86400).toFixed(2);
      const y = (96 - 0.92 * p[key]).toFixed(2);
      if (!i || p.at - points[i - 1].at > 600) {
        line += `M${x} ${y}h0`;
        area += `M${x} 100`;
      }
      line += `L${x} ${y}`;
      area += `L${x} ${y}`;
      if (!points[i + 1] || points[i + 1].at - p.at > 600) area += `V100Z`;
    }
    for (const [cls, d] of [['computer-area', area], ['computer-line', line]]) {
      const path = document.createElementNS(ns, 'path');
      path.setAttribute('class', cls);
      path.setAttribute('d', d);
      plot.append(path);
    }
  }
  return h('div', { class: 'computer-plot' }, h('span', { text: t(key) }), h('b', { text: value }), plot);
}

// Keep the readings on the server until Undo expires. Clearing a session cancels its pending removals.
const removingComputers = new Map();

function computerControl(id, removed) {
  const button = h('button', { type: 'button', class: 'computer-control', text: t(removed ? 'removeComputer' : 'allowComputer') });
  if (!removed) button.setAttribute('aria-label', button.textContent + ' ' + id);
  button.onclick = async () => {
    const write = () => ownerWrite('computer:' + id, [button], '/owner/computers', { id, removed });
    if (!removed) {
      await write();
      if (!button.isConnected && document.activeElement === document.body) {
        document.querySelector(`[data-revoke="${CSS.escape(id)}"]`)?.closest('tr')?.querySelector('[data-access]')?.focus();
      }
      return;
    }
    const row = button.closest('details');
    const next = row.nextElementSibling ?? row.previousElementSibling;
    const epoch = sessionEpoch;
    removingComputers.set(id, epoch);
    syncComputers();
    (next?.querySelector('summary') ?? $(compactTop.matches ? 'all-projects' : 'side-settings')).focus();
    undoStack.push(fill('computerRemoved', { name: row.querySelector('bdi').textContent }), {
      duration: UNDO_WINDOW_MS,
      action: { label: t('undo'), run: () => {
        syncComputers();
        const group = computers.querySelector('.computer-group');
        if (group) group.open = true;
        computers.querySelector(`[data-computer="${CSS.escape(id)}"] summary`)?.focus();
      } },
      onDismiss: async reason => {
        if (reason === 'timeout' || reason === 'swipe') await write();
        if (removingComputers.get(id) === epoch) removingComputers.delete(id);
        if (epoch === sessionEpoch && reason !== 'clear') syncComputers();
      },
    });
  };
  return button;
}

function computerRow(id) {
  const summary = h('summary');
  const plots = h('div', { class: 'computer-plots muted' });
  const remove = computerControl(id, true);
  const hint = h('span', { class: 'computer-hint', id: 'computer-hint-' + id });
  remove.setAttribute('aria-describedby', hint.id);
  const row = h('details', { 'data-computer': id }, summary, plots, h('div', { class: 'computer-actions' }, remove, hint));
  let reading, drawn, requested;
  async function draw() {
    if (!row.open || !row.isConnected || computers.hidden || row.parentElement.matches('details:not([open])')) return;
    if (unread.has('board')) {
      row.classList.add('offline');
      requested = null;
      if (!plots.childElementCount) plots.textContent = t('trendFailed');
      return;
    }
    const epoch = sessionEpoch;
    const key = [reading.at, ui.lang, Math.floor(Date.now() / 60000)].join('/');
    if (requested === key) return;
    requested = key;
    if (!plots.childElementCount) plots.textContent = t('loading');
    const { status, data } = await api('/owner/computers?id=' + encodeURIComponent(id)).catch(() => ({}));
    if (epoch !== sessionEpoch || requested !== key || !row.isConnected) return;
    if (status === 401) return handleUnauthorized(epoch);
    if (status !== 200 || !Array.isArray(data?.points)) {
      row.classList.add('offline');
      if (!plots.childElementCount) plots.textContent = t('trendFailed');
      return;
    }
    row.classList.remove('offline');
    const now = Math.floor(Date.now() / 1000);
    const points = data.points.filter(p => p.at > now - 86400);
    if (reading.at > now - 86400 && reading.at > (points.at(-1)?.at ?? 0)) points.push(reading);
    plots.replaceChildren(...(points.length
      ? metrics.map(k => trend(points, k, now, reading)) : [t('noReadings')]));
  }
  row.ontoggle = () => {
    if (!row.open && row.classList.contains('offline')) requested = null;
    draw();
  };
  row.update = (sample) => {
    reading = sample;
    const at = sample.at * 1000;
    const age = Date.now() - at;
    const stale = age > 180000;
    const stamp = !stale ? '' : dayIn(boardTz(), at) !== dayIn(boardTz()) ? when(new Date(at).toISOString(), true)
      : age < 3600000 ? fill('minutesAgo', { count: Math.floor(age / 60000) })
        : t('today') + ' ' + when(new Date(at).toISOString(), true);
    const key = [sample.at, ui.lang, stale, stamp].join('/');
    if (drawn !== key) {
      drawn = key;
      row.classList.toggle('stale', stale);
      const full = !stale && sample.disk >= 90;
      row.classList.toggle('disk-alert', full);
      summary.setAttribute('aria-label', [sample.name, stamp, ...metrics.map(k => t(k) + ' ' + sample[k] + '%'),
        full ? t('diskFull') : ''].filter(Boolean).join(', '));
      plots.setAttribute('role', 'group');
      plots.setAttribute('aria-label', t('computerDay'));
      hint.textContent = fill('computerHint', { page: t('tabAgents') });
      remove.textContent = t('removeComputer');
      remove.setAttribute('aria-label', remove.textContent + ' ' + sample.name);
      summary.replaceChildren(h('bdi', { text: sample.name }),
        ...(stale ? [h('span', { class: 'computer-old', text: stamp })] : []),
        h('span', { class: 'computer-values' }, metrics.map(k => {
          const warn = full && k === 'disk';
          return h('span', { class: warn ? 'computer-full' : '' }, t(k) + ' ',
            h('b', { text: sample[k] + '%' }), warn && h('span', { class: 'sr-only', text: t('diskFull') }));
        })));
    }
    draw();
    return row;
  };
  return row;
}

function syncComputers() {
  const agents = (ui.data?.agents ?? []).filter(a => !a.revoked_at && a.computer?.slot && removingComputers.get(a.id) !== sessionEpoch);
  if (!agents.length) {
    computers.replaceChildren();
    computers.remove();
    return;
  }
  const phone = compactTop.matches;
  computers.hidden = phone && ui.view !== 'board';
  computers.setAttribute('aria-label', t('computers'));
  if (phone && computers.nextElementSibling !== $('main')) $('main').before(computers);
  if (!phone && computers.parentElement !== $('side-scroll')) $('side-scroll').append(computers);
  const old = new Map([...computers.querySelectorAll('[data-computer]')].map(el => [el.dataset.computer, el]));
  const rows = agents.map(a => (old.get(a.id) ?? computerRow(a.id)).update(a.computer));
  if (!phone || rows.length <= 3) return syncChildList(computers, rows);

  const group = computers.querySelector('.computer-group') ?? h('details', { class: 'computer-group' }, h('summary'));
  const alerts = agents.filter((a, i) => rows[i].classList.contains('disk-alert')).map(a => a.computer.disk);
  const stale = rows.filter(row => row.classList.contains('stale')).length;
  const summary = group.firstElementChild;
  summary.replaceChildren(h('span', {}, fill('computerCount', { count: rows.length }),
    alerts.length ? h('span', { class: 'computer-full' }, t('disk') + ' ' + Math.max(...alerts) + '%',
      h('span', { class: 'sr-only', text: t('diskFull') })) : null,
    stale ? h('span', { class: 'computer-old', text: fill('computerStale', { count: stale }) }) : null));
  group.ontoggle = () => { if (group.open) syncComputers(); };
  syncChildList(group, [summary, ...rows]);
  syncChildList(computers, [group]);
}

const SPEED_PERIODS = [['day', 'speedDay'], ['week', 'speedWeek'], ['month', 'speedMonth']];
function speedView() {
  const at = h('p', { class: 'speed-at muted' });
  const head = h('div', { class: 'speed-head' },
    h('div', { class: 'ds-segmented speed-period', role: 'radiogroup', 'aria-label': t('speedPeriod') },
      SPEED_PERIODS.map(([period, label]) => h('label', {},
        h('input', {
          type: 'radio', name: 'speed-period', value: period, checked: period === ui.speedPeriod,
          onchange: () => { ui.speedPeriod = period; draw(); },
        }),
        h('span', { text: t(label) }))),
      h('i', { class: 'ds-segmented__thumb', 'aria-hidden': 'true' })),
    at);
  const list = h('ol', { class: 'panel speed-list' });
  const empty = h('div', { class: 'empty-box' });
  let drawn = [];
  // The board also names models it has no number for; those are not shown.
  const timed = (period) => (ui.speed?.periods[period] ?? []).filter((r) => r.speed !== null);
  function draw() {
    // Redrawn only for new numbers or another period, so a poll never disturbs a selection.
    if (drawn[0] === ui.speed && drawn[1] === ui.speedPeriod && drawn[2] === ui.speedFailed) return;
    drawn = [ui.speed, ui.speedPeriod, ui.speedFailed];
    const rows = timed(ui.speedPeriod);
    head.hidden = !SPEED_PERIODS.some(([period]) => timed(period).length);
    list.hidden = !rows.length;
    empty.hidden = Boolean(rows.length) || !(ui.speed || ui.speedFailed);
    empty.textContent = empty.hidden ? '' : t(ui.speed ? 'speedEmpty' : 'loadFailed');
    at.textContent = ui.speed?.at ? fill('speedUpdated', { time: when(ui.speed.at, true) }) : '';
    const most = Math.max(...rows.map((r) => r.speed));
    list.replaceChildren(...rows.map((r) => {
      const bar = h('i');
      bar.style.width = `${Math.max(2, Math.round(r.speed / most * 100))}%`;
      return h('li', {}, h('span', { class: 'speed-name', text: r.name }),
        h('span', { class: 'speed-bar', 'aria-hidden': 'true' }, bar),
        h('span', { class: 'speed-value', text: `${r.speed} token/s` }));
    }));
  }
  return { root: h('div', { class: 'speed' }, head, list, empty), update: draw };
}

function syncListView(main, d) {
  const key = `${ui.lang}:${ui.view}`;
  if (listView?.key !== key) {
    const view = ui.view === 'questions' ? questionsView() : ui.view === 'speed' ? speedView() : tableView(ui.view === 'activity');
    listView = { ...view, key, rows: new Map() };
    main.replaceChildren(view.root);
  }
  listView.update(d);
}

// Helper for backdrop click-to-close + IME-safe native dialog cancel.
function wireModalDialog(dlg, onClose) {
  if (!dlg) return;
  dlg.addEventListener('cancel', (ev) => {
    if (imeComposing) {
      ev.preventDefault();
      return;
    }
    onClose?.();
  });
  dlg.addEventListener('click', (ev) => {
    if (ev.target !== dlg) return;
    const r = dlg.getBoundingClientRect();
    if (ev.clientX < r.left || ev.clientX > r.right || ev.clientY < r.top || ev.clientY > r.bottom) {
      if (typeof dlg.close === 'function' && dlg.open) dlg.close();
      onClose?.();
    }
  });
}

const inviteDialog = $('invite-dialog');
let inviteSequence = 0;
let inviteTimer;

function clearInvite() {
  inviteSequence += 1;
  clearTimeout(inviteTimer);
  $('invite-code').value = '';
  $('invite-project').replaceChildren();
  $('invite-result').hidden = true;
  $('invite-error').textContent = '';
  $('invite-form').hidden = false;
  $('invite-project').disabled = false;
  $('invite-submit').disabled = false;
}

function closeInvite() {
  clearInvite();
  if (inviteDialog.open) inviteDialog.close();
}

function openInvite() {
  if (loggingOut || !ui.data || inviteDialog.open) return;
  const visible = visibleProjectSet();
  if (!visible.size) { openProjectsDialog(); return; }
  clearInvite();
  $('invite-title').textContent = t('createInvite');
  $('invite-close').textContent = t('close');
  $('invite-scope').textContent = t('inviteScope');
  $('invite-submit').textContent = t('createInvite');
  $('invite-copy').textContent = t('copy');
  $('invite-hint').textContent = t('inviteHint');
  $('invite-project').replaceChildren(...[...visible].map(name =>
    h('option', { value: name, selected: name === ui.project, text: name })));
  inviteDialog.showModal();
}

wireModalDialog(inviteDialog, clearInvite);
inviteDialog.addEventListener('close', () => { if (!inviteDialog.open) clearInvite(); });
$('invite-close').addEventListener('click', closeInvite);
window.addEventListener('pagehide', closeInvite);

$('invite-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (!inviteDialog.open || loggingOut || $('invite-submit').disabled) return;
  const project = $('invite-project').value;
  if (!visibleProjectSet().has(project)) {
    $('invite-error').textContent = t('inviteUnavailable');
    return;
  }
  const request = ++inviteSequence;
  const epoch = sessionEpoch;
  $('invite-error').textContent = '';
  $('invite-project').disabled = true;
  $('invite-submit').disabled = true;
  $('invite-submit').textContent = t('saving');
  const { status, data } = await api('/owner/invites', {
    minutes: 60, permissions: { v: 1, projects: [project], actions: '*' },
  }).catch(() => ({}));
  if (epoch !== sessionEpoch || loggingOut || request !== inviteSequence || !inviteDialog.open) return;
  if (status === 401) { handleUnauthorized(epoch); return; }
  $('invite-submit').textContent = t('createInvite');
  if (status !== 201 || !data?.ok || typeof data.code !== 'string' || !data.code) {
    $('invite-error').textContent = t('ownerWriteFailed');
    $('invite-project').disabled = false;
    $('invite-submit').disabled = false;
    return;
  }
  $('invite-form').hidden = true;
  $('invite-code').value = data.code;
  $('invite-result').hidden = false;
  $('invite-copy').focus();
  inviteTimer = setTimeout(closeInvite, 3600000);
});

$('invite-copy').addEventListener('click', async () => {
  const input = $('invite-code');
  if (!inviteDialog.open || !input.value || loggingOut) return;
  const request = inviteSequence;
  try {
    await navigator.clipboard.writeText(input.value);
    if (request === inviteSequence) $('invite-copy').textContent = t('copied');
  } catch {
    if (request !== inviteSequence) return;
    input.focus();
    input.select();
    $('invite-error').textContent = t('manualCopy');
  }
});

// Manage Projects dialog
function renderProjectsDialog() {
  const d = ui.data;
  if (!d) return;
  $('projects-dialog-title').textContent = t('manageProjects');
  $('projects-close').textContent = t('close');
  $('projects-hint').textContent = t('manageProjectsHint');
  $('projects-add-title').textContent = t('addProjectHeading');
  $('projects-slug-label').textContent = t('projectSlugLabel');
  $('projects-display-label').textContent = t('projectDisplayLabel');
  $('projects-add-btn').textContent = t('addProjectBtn');
  $('projects-err').textContent = '';

  $('projects-list').replaceChildren();
  syncProjectRows();
}

// The rows in the board's order. A row already there stays as it is, with what is typed in it.
function syncProjectRows() {
  const list = $('projects-list');
  const made = new Map([...list.children].map((row) => [row.dataset.project, row]));
  const rows = ui.data.projects.map((p) => {
    if (made.has(p.name)) return made.get(p.name);
    const nameInput = h('input', { type: 'text', maxlength: 80, value: p.display_name ?? '', placeholder: p.name });
    const inOthersBox = h('input', { type: 'checkbox' });
    inOthersBox.checked = Boolean(p.in_others);
    const hiddenBox = h('input', { type: 'checkbox' });
    hiddenBox.checked = Boolean(p.hidden);
    const currentIcon = p.icon?.split(':', 1)[0];
    let picked = null;
    const iconBtn = h('button', {
      type: 'button', class: 'nav-act icon-pick', 'aria-label': t('projectIcon'), title: t('projectIcon'), 'aria-expanded': 'false',
      onclick: () => toggleIcons(iconGrid.hidden),
    }, projectIcon(p.icon));
    const iconGrid = h('div', { class: 'icon-grid', role: 'group', 'aria-label': t('projectIcon'), hidden: true },
      ...PROJECT_ICONS.map((name) => h('button', {
        type: 'button', class: 'nav-act', 'aria-label': name, 'aria-pressed': String(name === currentIcon), 'data-icon': name,
        onclick: () => {
          picked = name === currentIcon ? null : name;
          iconBtn.replaceChildren(projectIcon(picked ?? p.icon));
          for (const b of iconGrid.children) b.setAttribute('aria-pressed', String(b.dataset.icon === name));
          toggleIcons(false);
          iconBtn.focus();
        },
      }, svgIcon(`p-${name}`, 'nav-i'))));
    const toggleIcons = (open) => {
      iconGrid.hidden = !open;
      iconBtn.setAttribute('aria-expanded', String(open));
    };

    const saveRow = async () => {
      const reqEpoch = sessionEpoch;
      pillApi?.busy(t('saving'));
      const r = await api('/owner/projects', {
        action: 'update',
        name: p.name,
        display_name: nameInput.value.trim(),
        in_others: inOthersBox.checked,
        hidden: hiddenBox.checked,
        ...(picked ? { icon: picked } : {}),
      });
      if (reqEpoch !== sessionEpoch) return;
      if (r.status === 401) { handleUnauthorized(reqEpoch); return; }
      if (r.status === 200) {
        showStatusDone(t('projectUpdated'));
        await load({ forceRender: true });
        renderProjectsDialog();
      } else {
        const msg = r.data.message || r.data.error || String(r.status);
        $('projects-err').textContent = msg;
        showStatusError(msg);
      }
    };

    const move = (delta) => {
      const names = projectNames();
      const at = names.indexOf(p.name);
      moveProject(p.name, names[at + delta], delta > 0, at + delta + 1);
    };

    return h('div', { class: 'proj-edit-row', 'data-project': p.name },
      h('div', { class: 'proj-edit-top' },
        iconBtn,
        h('span', { class: 'proj-slug', text: p.name }),
        nameInput),
      iconGrid,
      h('div', { class: 'proj-edit-controls' },
        h('label', {}, inOthersBox, h('span', { text: t('inOthers') })),
        h('label', {}, hiddenBox, h('span', { text: t('hidden') })),
        h('button', { type: 'button', class: 'ghost-btn', onclick: () => move(-1) }, t('moveUp')),
        h('button', { type: 'button', class: 'ghost-btn', onclick: () => move(1) }, t('moveDown')),
        h('button', { type: 'button', class: 'soft-btn', onclick: saveRow }, t('save'))));
  });
  syncChildList(list, rows);
  for (const [i, row] of rows.entries()) {
    const [up, down] = row.querySelectorAll('.ghost-btn');
    const pressed = document.activeElement;
    up.disabled = i === 0;
    down.disabled = i === rows.length - 1;
    if (pressed === up && up.disabled) down.focus();
    else if (pressed === down && down.disabled) up.focus();
  }
}

function openProjectsDialog() {
  renderProjectsDialog();
  const dlg = $('projects-dialog');
  if (typeof dlg.showModal === 'function') {
    if (!dlg.open) dlg.showModal();
  } else {
    dlg.setAttribute('open', '');
  }
}

wireModalDialog($('projects-dialog'));
$('projects-close').addEventListener('click', () => {
  const dlg = $('projects-dialog');
  if (typeof dlg.close === 'function') dlg.close();
  else dlg.removeAttribute('open');
});

$('projects-add-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  $('projects-err').textContent = '';
  const name = $('proj-new-slug').value.trim();
  const displayName = $('proj-new-display').value.trim();
  const reqEpoch = sessionEpoch;
  pillApi?.busy(t('saving'));
  const r = await api('/owner/projects', {
    action: 'add',
    name,
    ...(displayName ? { display_name: displayName } : {}),
  });
  if (reqEpoch !== sessionEpoch) return;
  if (r.status === 401) { handleUnauthorized(reqEpoch); return; }
  if (r.status === 200 || r.status === 201) {
    $('proj-new-slug').value = '';
    $('proj-new-display').value = '';
    showStatusDone(t('projectAdded'));
    await load({ forceRender: true });
    renderProjectsDialog();
  } else {
    const msg = r.data.message || r.data.error || String(r.status);
    $('projects-err').textContent = msg;
    showStatusError(msg);
  }
});

// The desktop toolbar and the compact menu share their actions.
const compactTop = window.matchMedia('(max-width: 959px)');
const more = $('top-more');
const menu = $('top-more-menu');
function showMenu(open) {
  more.setAttribute('aria-expanded', String(open));
  menu.hidden = compactTop.matches && !open;
  if (open) menu.querySelector('button:not([hidden])')?.focus();
}
function syncMenuMode() {
  showMenu(false);
  menu.setAttribute('role', compactTop.matches ? 'menu' : 'group');
  for (const item of menu.children) item.setAttribute('role', compactTop.matches ? 'menuitem' : 'button');
  $('shortcuts-top').hidden = !ui.data || !compactTop.matches;
  $('find-top').hidden = !ui.data || !compactTop.matches;
  syncNotificationControls();
}
syncMenuMode();
compactTop.addEventListener('change', syncMenuMode);
compactTop.addEventListener('change', syncComputers);
more.addEventListener('click', () => showMenu(menu.hidden));
$('shortcuts-top').addEventListener('click', openShortcuts);
$('find-top').addEventListener('click', () => {
  showMenu(false);
  openCmdk(more);
});
document.addEventListener('click', ev => {
  if (compactTop.matches && !menu.hidden && !more.contains(ev.target)) showMenu(false);
});
document.addEventListener('focusin', ev => {
  if (!menu.hidden && !menu.contains(ev.target) && ev.target !== more && compactTop.matches) showMenu(false);
});
menu.addEventListener('keydown', ev => {
  if (!compactTop.matches || !['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(ev.key)) return;
  ev.preventDefault();
  const items = [...menu.querySelectorAll('button:not([hidden])')];
  const index = items.indexOf(document.activeElement) + (ev.key === 'ArrowDown' ? 1 : -1);
  items[ev.key === 'Home' ? 0 : ev.key === 'End' ? items.length - 1 : (index + items.length) % items.length].focus();
});

// Wire global chrome controls
const toggleLang = () => {
  ui.lang = ui.lang === 'en' ? 'zh' : 'en';
  remember('wb-lang', ui.lang);
  render();
  if ($('projects-dialog').open) renderProjectsDialog();
};

async function resetDemo() {
  if (!IS_DEMO) return;
  leaveCard();
  sessionEpoch += 1;
  closeInvite();
  ownerWrites.clear();
  orderWrite = null;
  loadSeq += 1;
  loadingMoreTasks = false;
  loggingOut = false;
  for (const entry of pendingReplies.values()) {
    entry.suppressedDismiss = true;
    entry.state = 'aborted';
  }
  cardUiState.clear();
  keptCards.clear();
  ui.dirtyWhileSelecting = false;
  pendingReplies.clear();
  optimisticUndos.clear();
  replyNotes.clear();
  undoStack.clear();
  ui.drafts.clear();
  ui.openCards.clear();
  youPages.clear();
  ui.audit = [];
  ui.auditDone = false;
  ui.speed = null;
  ui.speedPeriod = 'week';
  ui.view = 'board';
  ui.project = ALL_PROJECT;
  ui.sideFolded = false;
  ui.taskPagesLoaded = 1;
  ui.dirtyWhileTyping = false;
  ui.folds = {};
  doneOpen.clear();
  forgetTodos();
  ui.othersOpen = false;
  ui.error = null;
  closePreview({ restoreFocus: false });
  composeSubmitting = false;
  setComposerLocked(false);
  forceCloseComposer(true);
  if ($('compose-project')) {
    $('compose-project').replaceChildren();
    $('compose-project').value = '';
  }
  if ($('compose-agent')) {
    $('compose-agent').replaceChildren();
    $('compose-agent').value = '';
  }
  if ($('compose-err')) $('compose-err').textContent = '';
  composeSelectedProject = '';
  composeRecipient = '';
  composeNeedsReconfirm = false;
  if ($('cmdk-dialog')?.open) $('cmdk-dialog').close();
  if ($('shortcuts-dialog')?.open) $('shortcuts-dialog').close();
  if ($('projects-dialog')?.open) $('projects-dialog').close();
  $('projects-add-form')?.reset?.();
  if ($('projects-err')) $('projects-err').textContent = '';
  if ($('cmdk-input')) $('cmdk-input').value = '';
  demoStore = createDemoStore();
  teardownBoardRegistry();
  await load({ preservePages: false, forceRender: true });
  showStatusDone(t('demoResetDone'));
}

const doLogout = async () => {
  if (IS_DEMO) {
    await resetDemo();
    return;
  }
  if (loggingOut) return;
  loggingOut = true;
  closeInvite();
  const logoutEpoch = sessionEpoch;
  const inFlightPromises = [];
  for (const entry of [...pendingReplies.values()]) {
    entry.suppressedDismiss = true;
    if (entry.toastId) undoStack.dismiss(entry.toastId, 'abort');
    if (entry.state === 'sending' && entry.sendPromise) inFlightPromises.push(entry.sendPromise);
  }
  if (inFlightPromises.length) {
    const results = await Promise.allSettled(inFlightPromises);
    if (logoutEpoch !== sessionEpoch) return;
    if (results.some((r) => r.status !== 'fulfilled' || r.value !== true)) {
      loggingOut = false;
      render({ animateFlip: true });
      showStatusError(t('replyFailed'));
      return;
    }
  }
  if (logoutEpoch !== sessionEpoch) return;
  loadSeq += 1;
  // Start the request with this session, then clear all tabs before a peer can mistake logout for expiry.
  const request = api('/owner/logout', {}).catch(() => {});
  handleUnauthorized(logoutEpoch, { preserveUncommittedDrafts: false });
  await request;
};

const toggleSidebar = () => {
  ui.sideFolded = !ui.sideFolded;
  remember('wb-side-folded', ui.sideFolded ? '1' : '0');
  renderChrome();
};

$('lang-side').addEventListener('click', toggleLang);
$('lang-top').addEventListener('click', toggleLang);
$('theme-side').addEventListener('click', cycleTheme);
$('theme-top').addEventListener('click', cycleTheme);
$('logout-side').addEventListener('click', doLogout);
$('logout-top').addEventListener('click', doLogout);
$('manage-projects').addEventListener('click', openProjectsDialog);
$('agents-side').addEventListener('click', () => selectView('agents'));
$('activity-side').addEventListener('click', () => selectView('activity'));
$('speed-side').addEventListener('click', () => selectView('speed'));
for (const id of ['find-side', 'agents-side', 'activity-side', 'speed-side', 'shortcuts-side', 'logout-side']) {
  $(id).addEventListener('click', () => $('side-menu').hidePopover());
}
$('find-side').addEventListener('click', () => openCmdk($('side-settings')));

// Task Composer ("New task" / POST /owner/task) powered by single-surface ds.morphTray.
// Explicit recipient state machine so background refreshes never silently substitute a disappeared agent.
let composerOpen = false;
let composeSubmitting = false;
let composeSelectedProject = '';
let composeRecipient = '';
let composeNeedsReconfirm = false;
let composeHideTimer = null;

function clearComposeHideTimer() {
  if (composeHideTimer !== null) {
    clearTimeout(composeHideTimer);
    composeHideTimer = null;
  }
}

function onComposerClosed() {
  composerOpen = false;
  if ($('compose-err')) $('compose-err').textContent = '';
  composeSelectedProject = '';
  composeRecipient = '';
  composeNeedsReconfirm = false;
  clearComposeHideTimer();
  const hideNow = () => {
    composeHideTimer = null;
    if (!composerOpen && $('compose-panel')) $('compose-panel').hidden = true;
  };
  if (prefersReducedMotion()) hideNow();
  else composeHideTimer = setTimeout(hideNow, 260);
}

// Capture-phase guards run BEFORE ds.morphTray's bubble listeners so submit lock and IME Escape never close the tray.
$('compose-dock').addEventListener('click', (ev) => {
  if (!composeSubmitting) return;
  if (ev.target?.classList?.contains('ds-morph-tray__scrim') || ev.target?.closest?.('[data-ds-tray-close]')) {
    ev.preventDefault();
    ev.stopImmediatePropagation();
  }
}, true);

$('compose-dock').addEventListener('keydown', (ev) => {
  if (ev.key === 'Escape' && (composeSubmitting || isComposingEvent(ev))) {
    ev.preventDefault();
    ev.stopImmediatePropagation();
  }
}, true);

const trayApi = morphTray($('compose-dock'), {
  initial: 'fab',
  onDismiss: onComposerClosed,
});

function setComposerLocked(locked) {
  $('compose-project').disabled = locked;
  $('compose-text').readOnly = locked;
  if (locked) {
    $('compose-agent').disabled = true;
    $('compose-send').disabled = true;
  }
}

function syncComposerAgents({ userInitiated = false, forceReconfirm = false } = {}) {
  const projSel = $('compose-project');
  const agSel = $('compose-agent');
  if (userInitiated) {
    composeRecipient = '';
    composeNeedsReconfirm = false;
  }
  if (forceReconfirm) {
    composeRecipient = '';
    composeNeedsReconfirm = true;
  }
  const eligible = projSel.value ? eligibleAgentsForProject(projSel.value) : [];
  if (composeRecipient && !eligible.some((a) => a.id === composeRecipient)) {
    composeRecipient = '';
    composeNeedsReconfirm = true;
  }
  if (eligible.length === 0) {
    agSel.replaceChildren(h('option', { value: '' }, t('taskNoActiveAgent')));
    agSel.value = '';
    agSel.disabled = true;
    $('compose-send').disabled = true;
    if (composeNeedsReconfirm) $('compose-err').textContent = t('newTaskAgentGoneErr');
    return;
  }
  if (userInitiated && !composeNeedsReconfirm && eligible.length === 1) {
    composeRecipient = eligible[0].id;
  }
  if (composeRecipient && !composeNeedsReconfirm) {
    if (eligible.length === 1) {
      agSel.replaceChildren(h('option', { value: eligible[0].id }, eligible[0].label || eligible[0].id));
    } else {
      agSel.replaceChildren(
        h('option', { value: '' }, t('newTaskPickAgent')),
        ...eligible.map((a) => h('option', { value: a.id }, a.label || a.id)),
      );
    }
    agSel.value = composeRecipient;
  } else {
    agSel.replaceChildren(
      h('option', { value: '' }, t('newTaskPickAgent')),
      ...eligible.map((a) => h('option', { value: a.id }, a.label || a.id)),
    );
    agSel.value = '';
    if (composeNeedsReconfirm) $('compose-err').textContent = t('newTaskAgentGoneErr');
  }
  agSel.disabled = composeSubmitting;
  $('compose-send').disabled = composeSubmitting;
}

function syncComposerControls({ userInitiated = false } = {}) {
  const visible = (ui.data?.projects ?? []).filter((p) => !p.hidden);
  const projSel = $('compose-project');
  const prevProj = composeSelectedProject || projSel.value;
  projSel.replaceChildren(...visible.map((p) => h('option', { value: p.name }, p.display_name || p.name)));
  const preferred = visible.some((p) => p.name === prevProj)
    ? prevProj
    : (ui.project !== ALL_PROJECT && visible.some((p) => p.name === ui.project) ? ui.project : visible[0]?.name ?? '');
  const unexpectedProjectSwap = !userInitiated && Boolean(prevProj) && preferred !== prevProj;
  projSel.value = preferred;
  composeSelectedProject = preferred;
  syncComposerAgents({ userInitiated, forceReconfirm: unexpectedProjectSwap });
  if (composeSubmitting) setComposerLocked(true);
}

function openComposer() {
  if (!ui.data) return;
  const visible = ui.data.projects.filter((p) => !p.hidden);
  if (!visible.length) return;
  clearComposeHideTimer();
  const wasOpen = composerOpen;
  composerOpen = true;
  $('compose-err').textContent = '';
  $('compose-panel').hidden = false;
  syncComposerControls({ userInitiated: !wasOpen });
  trayApi?.go('tray', { focus: false });
  $('compose-text').focus({ preventScroll: true });
}

function requestCloseComposer() {
  if (composeSubmitting) return;
  if (trayApi?.mode() !== 'fab') trayApi?.close({ restoreFocus: true });
  else onComposerClosed();
}

function forceCloseComposer(clearText = false) {
  if (clearText && $('compose-text')) $('compose-text').value = '';
  if (trayApi?.mode() !== 'fab') {
    trayApi?.close({ restoreFocus: false });
  } else {
    onComposerClosed();
  }
  if (!composerOpen && prefersReducedMotion() && $('compose-panel')) {
    $('compose-panel').hidden = true;
  }
}

$('compose-toggle').addEventListener('click', openComposer);
$('compose-cancel').addEventListener('click', requestCloseComposer);
$('compose-project').addEventListener('change', () => {
  if (composeSubmitting) return;
  $('compose-err').textContent = '';
  composeSelectedProject = $('compose-project').value;
  syncComposerAgents({ userInitiated: true });
});
$('compose-agent').addEventListener('change', () => {
  if (composeSubmitting) return;
  composeRecipient = $('compose-agent').value;
  if (composeRecipient) {
    composeNeedsReconfirm = false;
    $('compose-err').textContent = '';
  }
});
$('compose-text').addEventListener('keydown', (ev) => {
  if (isComposingEvent(ev)) return;
  if ((ev.metaKey || ev.ctrlKey) && ev.key === 'Enter') {
    ev.preventDefault();
    if (!composeSubmitting) $('compose-form').requestSubmit();
  }
});
$('compose-form').addEventListener('submit', async (ev) => {
  ev.preventDefault();
  if (composeSubmitting) return;
  $('compose-err').textContent = '';
  const project = $('compose-project').value;
  const agentId = $('compose-agent').value;
  const text = $('compose-text').value.trim();
  if (!project || !text) return;
  const eligible = eligibleAgentsForProject(project);
  if (eligible.length === 0) {
    $('compose-err').textContent = t('taskNoActiveAgent');
    return;
  }
  if (composeNeedsReconfirm || !agentId || agentId !== composeRecipient || !eligible.some((a) => a.id === agentId)) {
    $('compose-err').textContent = composeNeedsReconfirm ? t('newTaskAgentGoneErr') : t('newTaskPickAgentErr');
    return;
  }
  composeSubmitting = true;
  setComposerLocked(true);
  const reqEpoch = sessionEpoch;
  pillApi?.busy(t('dispatchingTask'));
  try {
    let r;
    try {
      r = await api('/owner/task', { project, text, agent_id: agentId });
    } catch {
      if (reqEpoch === sessionEpoch) {
        $('compose-err').textContent = t('newTaskNetErr');
        showStatusError(t('newTaskNetErr'));
      }
      return;
    }
    if (reqEpoch !== sessionEpoch) {
      if (r.status === 200 && recoveredTask?.epoch === reqEpoch) discardRecoveredTask();
      return;
    }
    if (r.status === 401) {
      handleUnauthorized(reqEpoch);
      return;
    }
    if (r.status === 200) {
      const stillSameDraft = $('compose-text').value.trim() === text;
      forceCloseComposer(stillSameDraft);
      showStatusDone(t('newTaskSent'));
      await load({ forceRender: true });
    } else {
      const msg = r.data.message || r.data.error || String(r.status);
      $('compose-err').textContent = msg;
      showStatusError(msg);
    }
  } finally {
    if (reqEpoch === sessionEpoch) {
      composeSubmitting = false;
      setComposerLocked(false);
      if (ui.data && composerOpen) syncComposerControls();
    }
  }
});

// Cmd+K Quick Jump Palette (.ds-cmd + 0ms [data-ds-instant] selection)
let cmdkItems = [];
let cmdkActive = 0;
let cmdkTriggerEl = null;

// ---- A card's own address: this page with "#card=project/key". What follows the # stays in the browser: no server or
// log gets it, and it opens nothing without a sign-in. A page of the board that is not about that card drops it.
const CARD_NAME = /^[A-Za-z0-9][\w.-]{0,62}\/[A-Za-z0-9][\w.-]{0,79}$/;
const WANTED_KEY = 'wb-card-wanted';
const cardAddress = (id) => `${IS_DEMO ? location.pathname : '/'}#card=${id}`;
const cardInAddress = () => new URLSearchParams(location.hash.slice(1)).get('card');

// The card an opened address names, until the board has shown it or does not have it. This tab remembers it past a sign-in.
let wantedCard = null;
let cardNote = ''; // why it is not shown: 'cardMissing' or 'cardHidden'
if (!IS_DEMO) try { wantedCard = sessionStorage.getItem(WANTED_KEY); } catch { /* ignore */ }

function wantCard(id) {
  wantedCard = id;
  if (IS_DEMO) return;
  try {
    if (id === null) sessionStorage.removeItem(WANTED_KEY);
    else sessionStorage.setItem(WANTED_KEY, id);
  } catch { /* ignore */ }
}

function leaveCard() {
  wantCard(null);
  cardNote = '';
  syncCardNote();
  if (cardInAddress() !== null) history.replaceState(null, '', location.pathname);
}

const cardNoteButton = h('button', { type: 'button', class: 'ghost-btn', onclick: () => (cardNote === 'cardHidden' ? openProjectsDialog() : leaveCard()) });
const cardNoteEl = h('div', { id: 'card-note', class: 'top-note', role: 'status', hidden: true }, h('span'), cardNoteButton);
$('load-error').after(cardNoteEl);
function syncCardNote() {
  cardNoteEl.hidden = !cardNote;
  if (!cardNote) return;
  cardNoteEl.firstChild.textContent = fill(cardNote, { project: projectLabel(wantedCard?.split('/')[0]) });
  cardNoteButton.textContent = t(cardNote === 'cardHidden' ? 'manageProjects' : 'close');
}

// Says whether it drew the board. A card of a hidden project is shown as soon as that project is.
function showWantedCard() {
  const id = wantedCard;
  const c = ui.data.cards.find((x) => cardId(x) === id);
  const project = c && ui.data.projects.find((p) => p.name === c.project);
  cardNote = !c ? 'cardMissing' : project.hidden ? 'cardHidden' : '';
  if (!c) wantCard(null);
  if (cardNote) {
    const isNew = cardNoteEl.hidden;
    syncCardNote();
    if (isNew) cardNoteEl.scrollIntoView({ block: 'nearest' });
    return false;
  }
  if (project.in_others) ui.othersOpen = true;
  goToCard(c);
  // Other cards may stand open too: the one asked for goes to the top, clear of the bar on a phone, and is tinted a moment.
  const el = document.querySelector(`[data-card="${CSS.escape(id)}"]`), bar = $('top');
  const under = getComputedStyle(bar).position === 'sticky' ? bar.offsetHeight : 0;
  scrollBy({ top: el.getBoundingClientRect().top - under - 12, behavior: 'instant' });
  const tint = 'color-mix(in srgb, var(--accent) 10%, var(--card))';
  const edges = el.closest('.calm-list') && { boxShadow: `-12px 0 0 2px ${tint}, 12px 0 0 2px ${tint}` }; // a card in a list stands in from its sides
  el.animate([{ backgroundColor: tint, ...edges }, {}], { id: 'card-asked', duration: 1600, easing: 'ease-in' });
  history.replaceState(null, '', cardAddress(id));
  return true;
}

function openCardAddress() {
  if (cardInAddress() !== null) wantCard(cardInAddress());
  if (wantedCard === null) return;
  if (ui.data?.cards.some((c) => cardId(c) === wantedCard)) {
    if (!showWantedCard()) render();
    return;
  }
  if (CARD_NAME.test(wantedCard)) keepCard(wantedCard, null); // the next read asks for it by name
  if (ui.data || boardRead) load({ forceRender: true });
}
window.addEventListener('hashchange', () => {
  if (loggingOut) return;
  if (cardInAddress() === null) leaveCard();
  else openCardAddress();
});

function keepCard(id, c) {
  keptCards.set(id, c);
  if (keptCards.size > 50) keptCards.delete(keptCards.keys().next().value); // the server names at most 50
}

// Shows a card on the board, open, wherever it was named or found.
function goToCard(c) {
  leaveCard();
  if (ui.data && !ui.data.cards.some((x) => cardId(x) === cardId(c))) {
    keepCard(cardId(c), c);
    ui.data.cards.push(c);
  }
  ui.view = 'board';
  ui.project = visibleProjectSet().has(c.project) ? c.project : ALL_PROJECT;
  const id = cardId(c), latest = getDisplayData();   // the card may have moved since it was drawn
  const section = sectionFinder(latest)(latest.cards.find((x) => cardId(x) === id) ?? c);
  ui.folds[section] = true;
  if (own().hidden?.includes(section)) ui.hiddenOpen = true;
  ui.openCards.add(id);
  youWanted = id;
  remember('wb-tab', 'board');
  remember('wb-project', ui.project);
  render({ animateFlip: false });
  youWanted = '';
  const el = document.querySelector(`[data-card="${CSS.escape(id)}"]`);
  el?.scrollIntoView({ block: 'nearest' });
  el?.querySelector('.card-top').focus({ preventScroll: true });
}

// The page holds only the newest cards. Older ones are asked for while the owner types; once opened, every
// refresh asks for them by name, so they stay on the board and never go stale.
let olderCards = [];
let olderTimer;
const keptCards = new Map();

function statePath() {
  const names = [...keptCards.keys()].map((id) => ['keep', id]);
  return names.length ? `/owner/state?${new URLSearchParams(names)}` : '/owner/state';
}

function keepOpenedCards(data, asked) {
  const fresh = new Map(data.cards.map((c) => [cardId(c), c]));
  for (const [id, card] of keptCards) {
    if (fresh.has(id)) keptCards.set(id, fresh.get(id));
    else if (asked.has(id)) keptCards.delete(id); // gone from the board
    else if (card) data.cards.push(card); // opened while this refresh was on its way
  }
}

function findOlderCards() {
  clearTimeout(olderTimer);
  olderCards = [];
  const query = $('cmdk-input').value.trim();
  if (!query || !ui.data?.has_older_cards) return;
  olderTimer = setTimeout(async () => {
    const epoch = sessionEpoch;
    const res = await api(`/owner/search?query=${encodeURIComponent(query)}`).catch(() => null);
    if (epoch !== sessionEpoch || res?.status !== 200 || query !== $('cmdk-input').value.trim() || !$('cmdk-dialog').open) return;
    olderCards = res.data.cards;
    // Keep the highlighted row: the older cards are listed above the actions.
    const chosen = cmdkItems[cmdkActive];
    const again = buildCmdkItems($('cmdk-input').value)
      .findIndex((item) => item.group === chosen?.group && item.title === chosen?.title && item.sub === chosen?.sub);
    if (again >= 0) cmdkActive = again;
    renderCmdkList();
  }, 250);
}

function buildCmdkItems(query) {
  const q = query.trim().toLowerCase();
  const matches = (...parts) => !q || parts.some((s) => String(s ?? '').toLowerCase().includes(q));
  const items = [];
  const d = getDisplayData();
  if (!d) return items;

  const visible = d.projects.filter((p) => !p.hidden);
  const visibleSet = new Set(visible.map((p) => p.name));
  if (matches(t('allFocus'), 'all', 'focus')) {
    items.push({ group: t('cmdkGroupProjects'), title: t('allFocus'), sub: '', run: () => selectProject(ALL_PROJECT) });
  }
  for (const p of visible) {
    if (matches(p.name, p.display_name)) {
      items.push({
        group: t('cmdkGroupProjects'),
        title: p.display_name || p.name,
        sub: p.display_name ? p.name : '',
        run: () => selectProject(p.name),
      });
    }
  }
  const loaded = new Set(d.cards.map(cardId));
  for (const c of [...d.cards, ...olderCards.filter((older) => !loaded.has(cardId(older)))]) {
    if (!visibleSet.has(c.project)) continue;
    const title = cardTitle(c);
    if (matches(title, c.title, c.key, c.project, projectLabel(c.project), c.state)) {
      items.push({
        group: t('cmdkGroupCards'),
        title,
        sub: `${projectLabel(c.project)} \u00b7 ${t(`state_${c.state}`)}`,
        run: () => goToCard(c),
      });
    }
  }
  const actions = [
    [t('newTaskBtn'), 'new task', () => openComposer()],
    [t('tabQuestions'), 'inbox questions tasks', () => selectView('questions')],
    [t('tabAgents'), 'agents', () => selectView('agents')],
    [t('tabActivity'), 'activity audit', () => selectView('activity')],
    [t('tabSpeed'), 'model speed tokens', () => selectView('speed')],
    [t('manageProjects'), 'projects settings', () => openProjectsDialog()],
    [themeLabel(), 'theme light dark', () => cycleTheme()],
    [t('language'), 'language chinese english', () => toggleLang()],
  ];
  for (const [title, kw, run] of actions) {
    if (matches(title, kw)) items.push({ group: t('cmdkGroupActions'), title, sub: '', run });
  }
  return items.slice(0, 40);
}

function renderCmdkList() {
  cmdkItems = buildCmdkItems($('cmdk-input').value);
  if (cmdkActive >= cmdkItems.length) cmdkActive = Math.max(0, cmdkItems.length - 1);
  const list = $('cmdk-list');
  if (!cmdkItems.length) {
    list.replaceChildren(h('p', { class: 'ds-cmd__empty', text: t('cmdkEmpty') }));
    return;
  }
  const nodes = [];
  let lastGroup = null;
  cmdkItems.forEach((item, idx) => {
    if (item.group !== lastGroup) {
      lastGroup = item.group;
      nodes.push(h('div', { class: 'ds-cmd__group cmdk-group', text: item.group }));
    }
    const isSel = idx === cmdkActive;
    nodes.push(h('button', {
      type: 'button',
      role: 'option',
      'data-ds-instant': true,
      'aria-selected': isSel ? 'true' : 'false',
      class: isSel ? 'ds-cmd__item cmdk-item is-active' : 'ds-cmd__item cmdk-item',
      onclick: () => {
        closeCmdk({ restoreFocus: false });
        item.run();
      },
    },
    h('span', { class: 'cmdk-item-title', text: item.title }),
    item.sub ? h('span', { class: 'ds-cmd__meta cmdk-item-sub', text: item.sub }) : null));
  });
  list.replaceChildren(...nodes);
  list.querySelector('.ds-cmd__item[aria-selected="true"]')?.scrollIntoView?.({ block: 'nearest' });
}

function openCmdk(trigger = document.activeElement) {
  if (!ui.data) return;
  cmdkTriggerEl = trigger instanceof HTMLElement ? trigger : null;
  cmdkTriggerEl?.focus({ preventScroll: true }); // a tap does not focus a button everywhere, and Escape goes back to what had it
  const dlg = $('cmdk-dialog');
  $('cmdk-input').value = '';
  cmdkActive = 0;
  findOlderCards();
  renderCmdkList();
  if (typeof dlg.showModal === 'function') {
    if (!dlg.open) dlg.showModal();
  } else {
    dlg.setAttribute('open', '');
  }
  $('cmdk-input').focus();
}

function closeCmdk({ restoreFocus = true } = {}) {
  const dlg = $('cmdk-dialog');
  if (typeof dlg.close === 'function') {
    if (dlg.open) dlg.close();
  } else {
    dlg.removeAttribute('open');
  }
  if (restoreFocus && cmdkTriggerEl?.isConnected) cmdkTriggerEl.focus({ preventScroll: true });
  cmdkTriggerEl = null;
}

wireModalDialog($('cmdk-dialog'), () => {
  if (cmdkTriggerEl?.isConnected) cmdkTriggerEl.focus({ preventScroll: true });
  cmdkTriggerEl = null;
});
$('cmdk-top').addEventListener('click', () => openCmdk($('cmdk-top')));
$('cmdk-close').addEventListener('click', () => closeCmdk({ restoreFocus: true }));
$('cmdk-input').addEventListener('input', () => {
  cmdkActive = 0;
  findOlderCards();
  renderCmdkList();
});
$('cmdk-input').addEventListener('keydown', (ev) => {
  if (isComposingEvent(ev)) return;
  if (ev.key === 'ArrowDown') {
    ev.preventDefault();
    if (cmdkItems.length) {
      cmdkActive = (cmdkActive + 1) % cmdkItems.length;
      renderCmdkList();
    }
  } else if (ev.key === 'ArrowUp') {
    ev.preventDefault();
    if (cmdkItems.length) {
      cmdkActive = (cmdkActive - 1 + cmdkItems.length) % cmdkItems.length;
      renderCmdkList();
    }
  } else if (ev.key === 'Enter') {
    ev.preventDefault();
    const chosen = cmdkItems[cmdkActive];
    if (chosen) {
      closeCmdk({ restoreFocus: false });
      chosen.run();
    }
  }
});

// Shortcuts Sheet
function openShortcuts() {
  const rows = [
    ['\u2318K / Ctrl+K', t('scCmdk')],
    ['N', t('scNewTask')],
    ['R', t('scRefresh')],
    ['T', t('scTheme')],
    ['Esc', t('scEsc')],
    ['?', t('scHelp')],
  ];
  $('shortcuts-list').replaceChildren(...rows.map(([keys, desc]) => h('div', { class: 'sc-row' },
    h('dt', {}, h('kbd', { text: keys })),
    h('dd', { text: desc }))));
  const dlg = $('shortcuts-dialog');
  if (typeof dlg.showModal === 'function') {
    if (!dlg.open) dlg.showModal();
  } else {
    dlg.setAttribute('open', '');
  }
}

function closeShortcuts() {
  const dlg = $('shortcuts-dialog');
  if (typeof dlg.close === 'function') {
    if (dlg.open) dlg.close();
  } else {
    dlg.removeAttribute('open');
  }
}

wireModalDialog($('shortcuts-dialog'));
$('shortcuts-side').addEventListener('click', openShortcuts);
$('shortcuts-close').addEventListener('click', closeShortcuts);

$('side-fold').addEventListener('click', toggleSidebar);
$('pv-close').addEventListener('click', () => closePreview({ restoreFocus: true }));

document.addEventListener('keydown', (ev) => {
  if (isComposingEvent(ev) || inviteDialog.open) return;
  if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') {
    if (!ui.data) return;
    ev.preventDefault();
    if ($('cmdk-dialog').open) closeCmdk({ restoreFocus: true });
    else openCmdk();
    return;
  }
  if (ev.key === 'Escape') {
    if (compactTop.matches && !menu.hidden) {
      showMenu(false);
      more.focus();
      return;
    }
    if (document.querySelector('dialog[open]:not(#pv-drawer)')) return;
    if ($('pv-drawer')?.open) { closePreview({ restoreFocus: true }); return; }
    if (composerOpen && !$('compose-dock').contains(document.activeElement)) {
      requestCloseComposer();
      return;
    }
    return;
  }
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) return;
  if (document.querySelector('dialog[open]')) return;
  if (!ui.data || ev.metaKey || ev.ctrlKey || ev.altKey) return;
  if (ev.key === '?') {
    ev.preventDefault();
    openShortcuts();
  } else if (ev.key.toLowerCase() === 'n') {
    ev.preventDefault();
    openComposer();
  } else if (ev.key.toLowerCase() === 'r') {
    ev.preventDefault();
    readAgain();
  } else if (ev.key.toLowerCase() === 't') {
    ev.preventDefault();
    cycleTheme();
  }
});

// One read of what is on screen. The ten-second refresh leaves a read under way alone. Coming back to the page or the
// network does not: that read may have gone out on a connection that will never answer, so a new one takes its place.
function refresh({ replace = false } = {}) {
  if (computers.isConnected && document.visibilityState === 'visible' && unread.has('board')) syncComputers();
  if (document.visibilityState !== 'visible' || !(ui.data || unread.has('board'))
      || ((boardRead || loadingMoreTasks) && !replace) || loggingOut) return;
  const staleSpeed = ui.view === 'speed' && (ui.speedFailed || Date.now() - speedReadAt > 300_000);
  return Promise.all([load({ preservePages: true, userTriggered: replace && syncAsked }),
    ui.view === 'activity' && loadAudit(), staleSpeed && loadSpeed()]);
}

// Server-side hold_until makes replies durable immediately on submit; bfcache pageshow reconciles latest state.
window.addEventListener('pageshow', (ev) => {
  if (IS_DEMO) return;
  if (ev.persisted && session && !loggingOut) {
    load({ preservePages: true, forceRender: true });
  }
});

function idleForUpdate() {
  return !document.activeElement?.matches('input, textarea, select, [contenteditable]')
    && !document.querySelector('dialog[open]') && !composerOpen && !composeSubmitting && !recoveredTask
    && $('top-more').getAttribute('aria-expanded') === 'false'
    && !ui.drafts.size && !$('compose-text').value && !$('proj-new-slug').value && !$('proj-new-display').value
    && !hasTodoDrafts()
    && !pendingReplies.size && !optimisticUndos.size
    && !loggingOut && !imeComposing && window.getSelection()?.isCollapsed;
}

$('refresh-now').addEventListener('click', () => location.reload());
if (!IS_DEMO) {
  window.addEventListener('pagehide', discardRecoveredTask);
  window.addEventListener('pagehide', discardRecoveredTodos);
  window.addEventListener('storage', event => {
    if (event.storageArea !== localStorage) return;
    if (event.key === null || event.key === 'wb-session') {
      if (!session && event.newValue === '') return; // already expired here too
      const peerExpired = event.key === 'wb-session' && event.newValue === '' && event.oldValue === session;
      const signedOut = !peerExpired && !event.newValue;
      if (signedOut) {
        discardRecoveredTask();
        dropDrafts();
        persistDrafts();
      }
      if (!peerExpired && event.newValue !== '') discardRecoveredTodos();
      if (!session || event.newValue === session) return;
      // Recheck storage on expiry: a newer sign-in or logout may already have followed it.
      handleUnauthorized(sessionEpoch, { sessionChanged: !peerExpired, preserveUncommittedDrafts: !signedOut });
    } else if (event.key === 'ob-notify' && event.newValue !== '1') {
      notifyEnabled = false;
      syncNotificationControls();
    }
  });
  navigator.serviceWorker?.register('/sw.js').catch(() => {});
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !$('update-banner').hidden && idleForUpdate()) location.reload();
    else refresh({ replace: true });
  });
  // A read says more than the event: a board on this computer still answers without a network.
  for (const type of ['online', 'offline']) window.addEventListener(type, () => refresh({ replace: true }));
  await signInFromLink();
}
openCardAddress();
await load({ forceRender: true });
if (ui.view === 'activity' && ui.data) loadAudit();
if (ui.view === 'speed' && ui.data) loadSpeed();
if (!IS_DEMO) {
  setInterval(() => refresh(), 10_000);
}
