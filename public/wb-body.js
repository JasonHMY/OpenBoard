// Pure card-body structured renderer shared by private OpenBoard and open-source OpenBoard.
// Untrusted card text is strictly escaped; only the closed set of structured blocks is parsed.

const COPY_SVG = '<svg viewBox="0 0 16 16" aria-hidden="true"><rect x="5" y="5" width="8.5" height="8.5" rx="1.6" fill="none" stroke="currentColor" stroke-width="1.5"/><path d="M10.5 3.2V3a1.4 1.4 0 0 0-1.4-1.4H3.4A1.4 1.4 0 0 0 2 3v5.7A1.4 1.4 0 0 0 3.4 10h.3" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>';
const CHECK_MARK = '\u2713';
const BODY_BREAK = /\r\n|[\n\r\v\f\u001c-\u001e\u0085\u2028\u2029]/;
const BODY_BREAK_SPLIT = /(\r\n|[\n\r\v\f\u001c-\u001e\u0085\u2028\u2029])/;
const BODY_BULLET = /^-(?: +(.*)|$)/;
const BOLD_WORD = /[A-Za-z0-9_]/;
const PIPE_ROW_RE = /^\s*\|(.+)\|\s*$/;
const SEP_CELL_RE = /^:?-{2,}:?$/;
const CHART_ITEM_RE = /^(.+?)\s*=\s*(\d{1,6})\s*\/\s*(\d{1,6})$/;
const CIRCLED = '\u2460\u2461\u2462\u2463\u2464\u2465\u2466\u2467\u2468\u2469\u246a\u246b\u246c\u246d\u246e\u246f\u2470\u2471\u2472\u2473';
const DEFAULT_CIRCLED_AFTER = /[\s:;.,!?(\u3001\u3002\uff0c\uff1a\uff1b\uff01\uff1f\uff08]/;
const HOUR = 36e5;
const DAY = 24 * HOUR;

const DEFAULT_TAG_CLASS = {
  done: 't-done',
  verified: 't-done',
  doing: 't-doing',
  'in progress': 't-doing',
  pending: 't-doing',
  remaining: 't-doing',
  'needs you': 't-you',
  unverified: 't-unk',
  blocked: 't-stop',
  failed: 't-stop',
  issue: 't-stop',
  paused: 't-hold',
  'not started': 't-hold',
};

const DEFAULT_LABELS = {
  copy: 'Copy',
  outdated: 'Outdated',
  timelineNow: 'When written',
  timelineUnsure: 'Date omitted; order relative to writing is uncertain',
  timelineUnsureSr: ' (Date omitted; order relative to writing is uncertain)',
  timelineLabel: 'Timeline',
  timelineSplitLabel: 'Timeline: past events above the writing line, planned events below',
  progressLabel: 'Progress',
  tableLabel: 'Comparison table',
  metricsLabel: 'Metrics',
  diffLabel: 'Comparison',
  beforeLabel: 'Before',
  afterLabel: 'After',
  emptyChangesLabel: 'No differences',
  recommended: 'Recommended',
  pickLabel: 'Choose',
  tabsLabel: 'Tabs',
  privateHidden: '(Hidden private link)',
  openPrivatePage: 'Open private page',
};

const DEFAULT_PROG_RE = /^\s*Progress:\s*(\d{1,3})\s*\/\s*(\d{1,3})(?:\s+(.+))?\s*$/i;
const DEFAULT_CHART_RE = /^\s*Chart:\s*(.*)$/i;
const DEFAULT_EVENT_RE = /^\s*Timeline:\s*(?:(\d{1,2})-(\d{1,2})\s+)?(\d{1,2}):(\d{2})\s+(\S.*)$/i;
const DEFAULT_BLOCK_START = /^\s*(?:- |\||Progress:|Chart:|Timeline:)/i;
const DEFAULT_LEGACY_LEAD_RE = /(^|[\s:;.,!?])(\d{1,2})\)\s*/g;
const DEFAULT_LEGACY_CHECK1_RE = /(^|[\s:;.,!?])1\)/;
const DEFAULT_LEGACY_CHECK2_RE = /(^|[\s:;.,!?])2\)/;
const DEFAULT_LEGACY_STEP_RE = /^\s*\d{1,2}(?:\.\s|\)\s*)(.*)$/;
const DEFAULT_HEAD_STEP_RE = /^\s*\d{1,2}(?:\.\s|\))/;
const DEFAULT_URL_RE = /https?:\/\/[^\s<>"'\u201c\u201d\u2018\u2019\u300c\u300d\u300e\u300f\u300a\u300b\u3008\u3009\u3010\u3011\u3014\u3015\uff08\uff09\uff0c\u3002\uff1b\u3001\uff01\uff1f\u0000]+/g;

export function escHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

export function splitLinks(s) {
  const text = String(s ?? '');
  const parts = [];
  const urls = new RegExp(DEFAULT_URL_RE.source, 'g');
  let from = 0;
  for (let match; (match = urls.exec(text));) {
    let depth = 0;
    let length = 0;
    for (const char of match[0]) {
      if (char === '(') depth++;
      if (char === ')') {
        if (!depth) break;
        depth--;
      }
      length += char.length;
    }
    parts.push(text.slice(from, match.index), match[0].slice(0, length));
    from = urls.lastIndex = match.index + length;
  }
  parts.push(text.slice(from));
  return parts;
}

export function hydrateMeters(root) {
  if (!root || typeof root.querySelectorAll !== 'function') return;
  for (const el of root.querySelectorAll('[data-wb-pct]')) {
    const raw = String(el?.dataset?.wbPct ?? '');
    if (!/^(?:100|[1-9]?\d)$/.test(raw)) continue;
    const pct = Number(raw);
    if (Number.isFinite(pct) && pct >= 0 && pct <= 100 && el.style) {
      el.style.width = `${pct}%`;
    }
  }
}

const boundRoots = new WeakSet();
const blockOptions = new WeakMap();
const disclosureState = new WeakMap();

function selectTab(block, index) {
  const tabs = block.querySelectorAll('[data-wb-tab-idx]');
  const active = Number.isInteger(index) && index >= 0 && index < tabs.length ? index : 0;
  tabs.forEach((tab, i) => {
    tab.setAttribute('aria-selected', String(i === active));
    tab.tabIndex = i === active ? 0 : -1;
  });
  block.querySelectorAll('[role="tabpanel"]').forEach((panel, i) => { panel.hidden = i !== active; });
  return active;
}

export function hydrateInteractiveBlocks(root, opts = {}) {
  if (!root?.querySelectorAll) return;
  for (const block of root.querySelectorAll('[data-wb-block-id]')) {
    const state = opts.getState?.(block.dataset.wbBlockId);
    if (block.hasAttribute('data-wb-tabs')) selectTab(block, state);
    else if (block.matches('details')) {
      if (typeof state === 'boolean') block.open = state;
      // Setting open during restoration also queues a native toggle event.
      disclosureState.set(block, block.open);
    }
  }
  blockOptions.set(root, opts);
  if (boundRoots.has(root)) return;
  boundRoots.add(root);
  function activate(event) {
    const button = event.target.closest?.('[data-wb-tab-idx], [data-wb-option-pick]');
    const block = button?.closest('[data-wb-block-id]');
    if (!block || !root.contains(block)) return;
    const { setState, onPickOption } = blockOptions.get(root);
    const id = block.dataset.wbBlockId;
    if (button.hasAttribute('data-wb-tab-idx')) {
      let index = Number(button.dataset.wbTabIdx);
      const keyboard = event.type === 'keydown';
      if (keyboard) {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        const tabs = block.querySelectorAll('[data-wb-tab-idx]');
        index = (index + tabs.length + (event.key === 'ArrowRight' ? 1 : -1)) % tabs.length;
        tabs[index].focus();
      }
      const active = selectTab(block, index);
      setState?.(id, active);
    } else if (event.type === 'click') {
      onPickOption?.(button.dataset.wbOptionPick, button);
    }
  }
  root.addEventListener('click', activate);
  root.addEventListener('keydown', activate);
  root.addEventListener('toggle', ({ target }) => {
    if (!target.matches('details[data-wb-block-id]') || disclosureState.get(target) === target.open) return;
    disclosureState.set(target, target.open);
    blockOptions.get(root).setState?.(target.dataset.wbBlockId, target.open);
  }, true);
}

function escapeRe(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function unboldLine(line) {
  const marks = [...line.matchAll(/\*+/g)].filter((m) => m[0].length === 2).map((m) => m.index);
  const code = (i) => BOLD_WORD.test(line[i - 1] || '') && BOLD_WORD.test(line[i + 2] || '');
  let out = '';
  let at = 0;
  for (let k = 0; k + 1 < marks.length; k += 2) {
    const a = marks[k];
    const b = marks[k + 1];
    const inner = line.slice(a + 2, b);
    const bold = inner && !/^[\s/\\)\]}]/.test(inner) && !/[\s/\\(\[{]$/.test(inner) && !(code(a) && code(b));
    out += line.slice(at, a) + (bold ? inner : line.slice(a, b + 2));
    at = b + 2;
  }
  return out + line.slice(at);
}

const defaultParseTime = (x) => (typeof x === 'number' ? (x < 1e12 ? x * 1000 : x) : Date.parse(x));
const defaultFormatDay = (t) => (Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : '');
const defaultAtDayTime = (day, e) => Date.parse(`${day}T${String(e.h).padStart(2, '0')}:${String(e.mi).padStart(2, '0')}:00Z`);

export function createRichBodyRenderer(opts = {}) {
  const inlineStyles = opts.inlineStyles === true;
  const tagClass = opts.tagClass ?? DEFAULT_TAG_CLASS;
  const labels = { ...DEFAULT_LABELS, ...(opts.labels ?? {}) };
  const progRe = opts.progRe ?? DEFAULT_PROG_RE;
  const chartRe = opts.chartRe ?? DEFAULT_CHART_RE;
  const eventRe = opts.eventRe ?? DEFAULT_EVENT_RE;
  const blockStartRe = opts.blockStartRe ?? DEFAULT_BLOCK_START;
  const circledAfterRe = opts.circledAfterRe ?? DEFAULT_CIRCLED_AFTER;
  const legacyLeadRe = opts.legacyLeadRe ?? DEFAULT_LEGACY_LEAD_RE;
  const legacyCheck1Re = opts.legacyCheck1Re ?? DEFAULT_LEGACY_CHECK1_RE;
  const legacyCheck2Re = opts.legacyCheck2Re ?? DEFAULT_LEGACY_CHECK2_RE;
  const legacyStepRe = opts.legacyStepRe ?? DEFAULT_LEGACY_STEP_RE;
  const headStepRe = opts.headStepRe ?? DEFAULT_HEAD_STEP_RE;
  const linkSplitter = opts.splitLinks ?? splitLinks;
  const plain = opts.plain ?? ((s) => String(s ?? ''));
  // The cards a text names: cutCards(text, project) gives words, card, words and so on, for a text of that project;
  // cardLink(card) the HTML that stands for one.
  const cutCards = opts.cutCards ?? ((s) => [s]);
  const cardLink = opts.cardLink ?? (() => '');
  const nameCards = opts.nameCards ?? ((s) => s);
  const isBlocked = opts.isBlocked ?? (() => false);
  const isOwnerPageUrl = opts.isOwnerPageUrl ?? (() => false);
  const isHiddenLink = opts.isHiddenLink ?? (() => false);
  const onUnboldUnsafe = opts.onUnboldUnsafe ?? (() => false);
  const previewAttr = opts.previewAttr ?? (() => '');
  const parseTime = opts.parseTime ?? defaultParseTime;
  const formatDay = opts.formatDay ?? defaultFormatDay;
  const atDayTime = opts.atDayTime ?? defaultAtDayTime;
  const advanceDay = opts.advanceDay ?? ((day, e, prev, t) => t + DAY);

  const metricRe = opts.metricRe ?? /^\s*Metrics:\s*(.*)$/i;
  const diffRe = opts.diffRe ?? /^\s*Diff:(?:\s*(.+))?\s*$/i;
  const optionRe = opts.optionRe ?? /^\s*Options:(?:\s*(.+))?\s*$/i;
  const recommendedRe = opts.recommendedRe ?? /\[Recommended\]$/i;
  const impactRe = opts.impactRe ?? /^Impact:\s*(.*)$/i;
  const tabsRe = opts.tabsRe ?? /^\s*Tabs:\s*(.*)$/i;
  const tabRe = opts.tabRe ?? /^\s*Tab:\s*(.*)$/i;
  const detailsRe = opts.detailsRe ?? /^\s*Details:\s*(.+?)\s*$/i;
  const prefixes = [metricRe, diffRe, optionRe, tabsRe, tabRe, detailsRe];
  const startsStructured = line => prefixes.some(re => re.test(line));
  const cells = s => s.split('|').map(x => x.trim());

  // The block that starts at line i: its kind and the line after its last one, null for a plain line. Whoever takes a
  // text apart asks here too, so a block is never cut. stops: a line that ends a block though it reads like part of it.
  function structuredRun(lines, i, stops = () => false) {
    const line = lines[i];
    const run = (kind, accepts) => {
      let end = i + 1;
      while (accepts && end < lines.length && accepts(lines[end]) && !stops(lines[end])) end++;
      return { kind, end };
    };
    if (metricRe.test(line)) return run('metrics');
    const diff = line.match(diffRe);
    if (diff) return run('diff', cells(diff[1] || '').length < 2 && (l => /^\s*\|/.test(l)));
    if (optionRe.test(line)) return run('options', l => BODY_BULLET.test(l.trim()));
    const tabs = tabsRe.test(line);
    if (tabs || tabRe.test(line)) return run('tabs', l => tabRe.test(l) || (tabs && /^\s*-\s+\[/.test(l)));
    if (detailsRe.test(line)) {
      return run('details', l => l.trim() && (/^\s/.test(l) || BODY_BULLET.test(l))
        && !startsStructured(l) && (BODY_BULLET.test(l.trim()) || !blockStartRe.test(l)));
    }
    return null;
  }

  function metricItem(item) {
    const pair = item.split('=').map(x => x.trim());
    if (pair.length !== 2 || !pair[0]) return null;
    const match = pair[1].match(/^([^()]+)(?:\(([^()]+)\))?$/);
    if (!match) return null;
    const values = match[1].split('->').map(x => x.trim());
    if (values.length > 2 || values.some(x => !x)) return null;
    const suffix = match[2]?.trim().split(/\s+/) ?? [];
    const word = /^(positive|warning|danger|negative|neutral|accent)$/.test(suffix.at(-1)) ? suffix.pop() : 'neutral';
    const tone = word === 'negative' ? 'danger' : word;   // cards write it so
    if (suffix.length > 1 || (match[2] && !match[2].trim())) return null;
    return { label: pair[0], values, delta: suffix[0], tone };
  }

  function diffRows(lines, fields) {
    if (fields.length) {
      return fields.map(field => {
        const colon = field.search(/[:\uff1a]/);
        if (colon < 1) return [];
        return [field.slice(0, colon), ...field.slice(colon + 1).split('->')].map(x => x.trim());
      });
    }
    const rows = lines.map(line => {
      const m = line.match(PIPE_ROW_RE);
      return m ? cells(m[1]) : [];
    });
    const separator = row => row?.length === 3 && row.every(x => SEP_CELL_RE.test(x));
    if (separator(rows[1]) && rows[0].length === 3 && rows[0].every(Boolean)) rows.splice(0, 2);
    else if (rows[0]?.length === 3 && rows[0][0] && rows[0][1].toLowerCase() === labels.beforeLabel.toLowerCase()
      && rows[0][2].toLowerCase() === labels.afterLabel.toLowerCase()) rows.shift();
    return rows;
  }

  function parseOption(line) {
    const [heading, ...parts] = cells(line);
    const title = heading.replace(recommendedRe, '').trim();
    if (!title || parts.some(x => !x)) return null;
    const sections = [];
    for (const part of parts) {
      const impact = part.match(impactRe);
      const kind = impact ? 'impact' : /^\+(?:\s|$)/.test(part) ? 'pro' : /^-(?:\s|$)/.test(part) ? 'con' : 'summary';
      if ((kind === 'summary' && sections.length) || (impact && !impact[1]?.trim()) || /^[+-]$/.test(part)) return null;
      sections.push({ kind, part });
    }
    return { title, recommended: title !== heading, sections };
  }

  const tagKeys = Object.keys(tagClass);
  const tagWords = tagKeys.map(escapeRe).join('|');
  const tagRe = tagKeys.length ? new RegExp(`(?<!\\[)\\[(${tagWords})\\](?!\\])`, 'g') : null;
  const tagLeadRe = tagKeys.length ? new RegExp(`^(?:\\[(?:${tagWords})\\](?!\\])\\s*){1,2}`) : null;

  const codeBox = (c) => (
    `<div class="code"><pre><code>${escHtml(c)}</code></pre>`
    + `<button class="copy" data-a="copycode" aria-label="${escHtml(labels.copy)}">${COPY_SVG}<span>${escHtml(labels.copy)}</span></button></div>`
  );

  const unbold = (s) => {
    const raw = String(s ?? '');
    const out = raw.split(BODY_BREAK_SPLIT).map(unboldLine).join('');
    return out !== raw && onUnboldUnsafe(raw, out) ? raw : out;
  };

  function parseTableBlock(lines) {
    if (lines.length < 2) return null;
    const rows = [];
    for (const raw of lines) {
      const m = raw.match(PIPE_ROW_RE);
      if (!m) return null;
      rows.push(m[1].split('|').map((c) => c.trim()));
    }
    const header = rows[0];
    let body = rows.slice(1);
    if (body.length && body[0].length === header.length && body[0].every((c) => SEP_CELL_RE.test(c))) {
      body = body.slice(1);
    }
    const cols = header.length;
    if (cols < 2 || cols > 8) return null;
    if (!header.every((c) => c.length > 0)) return null;
    if (body.length < 1 || body.length > 50) return null;
    if ((cols > 3 || body.length > 8) && rows.length - body.length < 2) return null;
    if (body.some((r) => r.length !== cols)) return null;
    return { header, body };
  }

  function parseChart(line) {
    const m = line.match(chartRe);
    if (!m) return null;
    const [title, ...cells] = m[1].split('|').map((c) => c.trim());
    const rows = cells.map((c) => c.match(CHART_ITEM_RE));
    if (!title || rows.length < 2 || rows.length > 5 || rows.some((r) => !r || +r[3] < 1 || +r[2] > +r[3])) {
      return null;
    }
    return { title, rows: rows.map((r) => ({ label: r[1], done: r[2], total: r[3] })) };
  }

  function parseEvent(line) {
    const m = line.match(eventRe);
    if (!m) return null;
    const [, mo, d, h, mi, text] = m;
    if ((mo && new Date(Date.UTC(2024, mo - 1, d)).getUTCMonth() !== mo - 1) || +h > 23 || +mi > 59) return null;
    return { day: mo ? `${mo}-${d}` : '', hm: `${h}:${mi}`, mo: +mo, d: +d, h: +h, mi: +mi, text: text.trim() };
  }

  function placeEvents(events, at) {
    let prev = NaN;
    let unsure = false;
    for (const e of events) {
      if (e.mo) {
        const y = +formatDay(at).slice(0, 4);
        const when = (year) => atDayTime(`${year}-${String(e.mo).padStart(2, '0')}-${String(e.d).padStart(2, '0')}`, e);
        e.t = when(y);
        if (Math.abs(e.t - at) > 183 * DAY) e.t = when(e.t > at ? y - 1 : y + 1);
        unsure = false;
      } else if (Number.isFinite(prev)) {
        const day = formatDay(prev);
        e.t = atDayTime(day, e);
        if (prev - e.t >= 12 * HOUR) e.t = advanceDay(day, e, prev, e.t);
      } else {
        e.t = atDayTime(formatDay(at), e);
        unsure = Math.abs(e.t - at) >= 12 * HOUR;
      }
      e.unsure = unsure;
      prev = e.t;
    }
  }

  const circledWords = (text) => (text.match(/[\p{L}\p{N}]/gu) || []).length >= 2;

  function circledParts(line) {
    const at = [];
    for (let i = 0; i < line.length && at.length < CIRCLED.length; i++) {
      if (line[i] === CIRCLED[at.length] && (!i || circledAfterRe.test(line[i - 1]))) at.push(i);
    }
    const parts = at.map((from, k) => [line[from], line.slice(from + 1, at[k + 1]).trim()]);
    return parts.length >= 2 && parts.every(([, text]) => circledWords(text))
      ? { lead: line.slice(0, at[0]).trim(), parts }
      : null;
  }

  const meterFill = (pct, full, extraAttrs = '') => (
    inlineStyles
      ? `<i class="used${full ? ' is-done' : ''}"${extraAttrs} style="width:${pct}%"></i>`
      : `<i class="used${full ? ' is-done' : ''}"${extraAttrs} data-wb-pct="${pct}"></i>`
  );

  function rich(text, urls, { at: atTime, lead: isNote = false, outdated = [], ownerBody = false, project = '' } = {}) {
    if (isBlocked(text, ownerBody)) {
      return `<div class="rich"><div>${escHtml(labels.privateHidden)}</div></div>`;
    }
    const source = String(text || '').replaceAll('\u0000', '\ufffd').split(BODY_BREAK).join('\n');
    const legacy = !source.includes('\n');
    const codes = [];
    let t = source.replace(/```(?:[ \t]*[A-Za-z0-9_+.-]*[ \t]*\n)?([\s\S]*?)```|`([^`\n]+)`/g, (m, fenced, inlineCode) => {
      // A card's number between backquotes, and nothing else, is that card.
      if (inlineCode && cutCards(m, project).length > 1) return inlineCode;
      codes.push(fenced !== undefined
        ? { box: true, c: fenced.replace(/\n$/, '') }
        : { box: inlineCode.length >= 24, c: inlineCode });
      return `\u0000${codes.length - 1}\u0000`;
    });
    if (legacy && legacyCheck1Re.test(t) && legacyCheck2Re.test(t)) {
      let n = 1;
      const lead = new RegExp(legacyLeadRe.source, legacyLeadRe.flags);
      t = t.replace(lead, (m, pre, d) => (+d === n ? `${pre}\n${n++}) ` : m));
    }
    const tagSpan = (word) => `<span class="v-tag ${tagClass[word]}">${escHtml(word)}</span>`;
    const inline = (x, { allowTags = false, leadingOnly = false, inlineCodeOnly = false } = {}) => {
      let tagCount = 0;
      const named = cutCards(x, project).map((part) => (typeof part === 'string' ? part : `\u0000${codes.push({ html: cardLink(part) }) - 1}\u0000`)).join('');
      // [words](address): the words stand for the address, and what marked them as a link or as bold goes.
      const parts = linkSplitter(plain(named, ownerBody)), words = [];
      for (let i = 1; i < parts.length; i += 2) {
        const [before, after] = [parts[i - 1], parts[i + 1]], mark = /\[([^\[\]\n\u0000]{1,200})\]\($/.exec(before);
        if (!mark?.[1].trim() || !after.startsWith(')')) continue;
        const bold = after.startsWith(')**') && before.slice(0, mark.index).endsWith('**') ? 2 : 0;
        words[i] = escHtml(unbold(mark[1].trim()));
        parts[i - 1] = before.slice(0, mark.index - bold);
        parts[i + 1] = after.slice(1 + bold);
      }
      return parts
        .map((part, i) => {
          if (i % 2 === 1) {
            const title = words[i] ? ` title="${escHtml(part)}"` : '';
            if (ownerBody && isOwnerPageUrl(part)) {
              return `<a href="${escHtml(part)}" target="_blank" rel="noopener noreferrer">${words[i] ?? escHtml(labels.openPrivatePage)}</a>`;
            }
            if (ownerBody && isHiddenLink(part, ownerBody)) return escHtml(labels.privateHidden);
            urls?.add(part);
            return `<a href="${escHtml(part)}" target="_blank" rel="noopener"${title}${ownerBody ? '' : previewAttr(part)}>${words[i] ?? escHtml(part)}</a>`;
          }
          let out = escHtml(unbold(part));
          if (allowTags && tagRe) {
            if (leadingOnly) {
              if (i === 0) out = out.replace(tagLeadRe, (m) => m.replace(tagRe, (_, word) => tagSpan(word)));
            } else {
              out = out.replace(tagRe, (m, word) => (++tagCount > 2 ? m : tagSpan(word)));
            }
          }
          return out;
        }).join('')
        .replace(/\u0000(\d+)\u0000/g, (m, idx) => (
          codes[idx].html ?? (!inlineCodeOnly && codes[idx].box ? codeBox(codes[idx].c)
            : plain(codes[idx].c) ? `<code>${escHtml(plain(codes[idx].c))}</code>` : '')
        ));
    };

    let html = '';
    let block = [];
    let list = '';
    let drawn = false;
    const flush = () => {
      if (!block.length) return;
      html += list ? `<${list}>${block.map((x) => `<li>${x}</li>`).join('')}</${list}>`
        : `<div>${block.join('<br>')}</div>`;
      block = [];
      list = '';
    };
    const lines = t.split('\n');
    const isOutdated = (line, i) => outdated.some((ref) => ref.index === i && ref.text === line);
    const markOutdated = (content, line, i) => (isOutdated(line, i)
      ? `<span class="cover-outdated">${content}</span> <span class="cover-old-label">${escHtml(labels.outdated)}</span>`
      : content);
    const boxed = (l) => [...l.matchAll(/\u0000(\d+)\u0000/g)].some((m) => codes[m[1]].box);
    const counts = { tabs: 0, opts: 0, disc: 0 };
    const blockId = kind => `data-wb-block-id="${kind}-${counts[kind]++}"`;
    // Attributes and button labels must never contain markup, even for inline code or links.
    const asWritten = s => plain(s.replace(/\u0000(\d+)\u0000/g, (_, n) => codes[n].c), ownerBody);
    const textOnly = s => escHtml(nameCards(asWritten(s), project));
    const content = s => inline(s, { inlineCodeOnly: true });
    const heading = title => title ? `<strong>${textOnly(title)}</strong>` : '';

    function structured(i) {
      const line = lines[i];
      const { end } = structuredRun(lines, i, boxed);
      const under = lines.slice(i + 1, end);
      const result = html => ({ end, html });
      const metric = line.match(metricRe);
      if (metric) {
        const items = cells(metric[1]);
        if (items.length < 2 || items.length > 4) return result();
        const metrics = items.map(metricItem);
        if (metrics.some(x => !x)) return result();
        const cards = metrics.map(({ label, values, delta, tone }) =>
          `<div class="v-metric"><span class="v-metric-l">${textOnly(label)}</span>`
          + `<span class="v-metric-v num${delta ? '' : ' is-' + tone}">${values.map(textOnly).join(' &rarr; ')}</span>`
          + (delta ? `<span class="v-metric-d is-${tone}">${textOnly(delta)}</span>` : '') + '</div>');
        return result(`<div class="v-metrics" role="group" aria-label="${escHtml(labels.metricsLabel)}">${cards.join('')}</div>`);
      }
      const diff = line.match(diffRe);
      if (diff) {
        const [title, ...fields] = cells(diff[1] || '');
        const rows = diffRows(under, fields);
        if (!rows.length || rows.length > 50 || rows.some(r => r.length !== 3 || !r.every(Boolean)
          || r.every(x => SEP_CELL_RE.test(x)))) return result();
        const cell = (side, label, value) => `<div class="ds-iui-diff__cell ds-iui-diff__cell--${side}">`
          + `<span class="ds-iui-diff__cell-tag">${escHtml(label)}</span>${content(value)}</div>`;
        // Only what differs is listed; with no difference at all one line says so.
        const list = rows.filter(([, before, after]) => textOnly(before) !== textOnly(after)).map(([field, before, after]) =>
          `<div class="ds-iui-diff__row" data-changed="true"><div class="ds-iui-diff__row-label">${textOnly(field)}</div>`
            + `<div class="ds-iui-diff__pair">${cell('before', labels.beforeLabel, before)}${cell('after', labels.afterLabel, after)}</div></div>`);
        return result('<div class="v-diff ds-iui-diff"><div class="ds-iui-diff__head">'
          + `<span class="ds-iui-diff__label">${title ? textOnly(title) : escHtml(labels.diffLabel)}</span></div>`
          + (list.length ? `<div class="ds-iui-diff__list">${list.join('')}</div>`
            : `<div class="ds-iui-diff__empty">${escHtml(labels.emptyChangesLabel)}</div>`) + '</div>');
      }
      const options = line.match(optionRe);
      if (options) {
        let title = options[1]?.trim() || '';
        let items = under.map(l => l.trim().slice(1).trim());
        if (!items.length && title.includes('||')) {
          items = title.split('||').map(x => x.trim().replace(BODY_BULLET, '$1'));
          title = '';
        }
        if (items.length < 2 || items.length > 4) return result();
        const choices = items.map(parseOption);
        if (choices.some(x => !x)) return result();
        const cards = choices.map(choice => {
          const name = textOnly(choice.title);
          return `<div class="v-opt${choice.recommended ? ' is-rec' : ''}"><strong>${name}</strong>`
            + (choice.recommended ? `<span class="v-opt-badge">${escHtml(labels.recommended)}</span>` : '')
            + choice.sections.map(({ kind, part }) => `<div class="v-opt-${kind}">${content(part)}</div>`).join('')
            + `<button type="button" class="v-opt-pick" data-wb-option-pick="${escHtml(asWritten(choice.title))}">${escHtml(labels.pickLabel)} ${name}</button></div>`;
        });
        return result(`<div class="v-opts" ${blockId('opts')}>${heading(title)}${cards.join('')}</div>`);
      }
      const tabs = line.match(tabsRe);
      if (tabs || tabRe.test(line)) {
        const group = tabs ? under : [line, ...under];
        if (group.length < 2 || group.length > 5) return result();
        const pairs = group.map(l => {
          const tab = l.match(tabRe);
          return tab ? cells(tab[1]) : l.match(/^\s*-\s+\[([^\]]+)\]\s+(.+)$/)?.slice(1).map(x => x.trim());
        });
        if (pairs.some(p => p?.length !== 2 || !p.every(Boolean))) return result();
        const title = tabs?.[1]?.trim();
        const buttons = pairs.map(([name], k) => `<button type="button" role="tab" data-wb-tab-idx="${k}"`
          + ` aria-selected="${!k}" tabindex="${k ? -1 : 0}">${textOnly(name)}</button>`);
        const panels = pairs.map(([name, value], k) => `<div role="tabpanel" aria-label="${textOnly(name)}" tabindex="0"`
          + `${k ? ' hidden' : ''}>${content(value)}</div>`);
        return result(`<div class="v-tabs" data-wb-tabs ${blockId('tabs')}>${heading(title)}`
          + `<div role="tablist" aria-label="${title ? textOnly(title) : escHtml(labels.tabsLabel)}">${buttons.join('')}</div>`
          + panels.join('') + '</div>');
      }
      const details = line.match(detailsRe);
      if (details) {
        if (!details[1]?.trim() || !under.length) return result();
        return result(`<details class="v-disc" ${blockId('disc')}><summary>${textOnly(details[1])}</summary>`
          + `<div class="v-disc-body">${under.map(l => content(l.trim())).join('<br>')}</div></details>`);
      }
    }

    const opensBlock = (k) => {
      const l = lines[k];
      const pm = l.match(progRe);
      if (BODY_BULLET.test(l)) return !!BODY_BULLET.exec(l)[1]?.trim();
      if (pm) return +pm[2] >= 1 && +pm[1] <= +pm[2];
      if (PIPE_ROW_RE.test(l)) {
        let j = k;
        while (j < lines.length && PIPE_ROW_RE.test(lines[j])) j++;
        return !!parseTableBlock(lines.slice(k, j));
      }
      return !boxed(l) && !!(parseChart(l) || parseEvent(l) || startsStructured(l));
    };
    const circledList = (i) => {
      const plainLine = (k) => !isOutdated(lines[k], k) && !boxed(lines[k]) && !BODY_BULLET.test(lines[k]);
      const run = [];
      const from = CIRCLED.indexOf(lines[i].trim()[0]);
      for (let k = i; from >= 0 && k < lines.length && plainLine(k); k++) {
        const m = lines[k].match(/^\s*(\S)(.*)$/);
        if (!m || m[1] !== CIRCLED[from + run.length] || !circledWords(m[2])) break;
        run.push([m[1], m[2].trim()]);
      }
      const one = run.length < 2 && plainLine(i) ? circledParts(lines[i]) : null;
      const parts = run.length >= 2 ? run : one?.parts;
      if (!parts) return null;
      const items = parts.map(([mark, itemText]) => `<li><span class="v-cn">${mark}</span><span>${inline(itemText, { allowTags: true, leadingOnly: true })}</span></li>`);
      return {
        end: i + (run.length >= 2 ? run.length : 1),
        html: (one?.lead ? `<div>${inline(one.lead, { allowTags: true, leadingOnly: true })}</div>` : '')
          + `<ol class="v-circ" role="list">${items.join('')}</ol>`,
      };
    };
    const first = lines.findIndex((l) => l.trim());
    const head = lines[first] ?? '';
    const after = lines[first + 1];
    const sumAt = isNote && !legacy && after !== undefined && (!after.trim() || opensBlock(first + 1))
      && lines.slice(first + 1).some((l) => l.trim()) && head.trim().length <= 120
      && !startsStructured(head) && !blockStartRe.test(head) && !BODY_BULLET.test(head) && !headStepRe.test(head)
      && !boxed(head) ? first : -1;
    const at = parseTime(atTime);
    let run = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (!parseEvent(line)) run = null;
      else if (!run) {
        const at0 = Number.isFinite(at);
        const byLine = new Map();
        for (let k = i, e; k < lines.length && (e = parseEvent(lines[k])); k++) byLine.set(k, e);
        const events = [...byLine.values()];
        if (at0) placeEvents(events, at);
        run = { byLine, marked: false, split: at0 && events.every((x, k) => !x.unsure && (!k || x.t >= events[k - 1].t)) };
      }
      if (run && boxed(line) && Number.isFinite(at) && !run.byLine.get(i).unsure && run.byLine.get(i).t > at) run.marked = true;
      if (!line.trim()) { flush(); continue; }
      if (i === sumAt) {
        flush();
        drawn = true;
        html += `<div class="v-sum">${markOutdated(inline(line.trim(), { allowTags: true, leadingOnly: true }), line, i)}</div>`;
        continue;
      }
      const parsedBlock = startsStructured(line) && !boxed(line) && structured(i);
      if (parsedBlock) {
        flush();
        if (parsedBlock.html) {
          drawn = true;
          html += parsedBlock.html;
        } else {
          // A malformed group must not turn its suffix into a valid table or tab group.
          for (let k = i; k < parsedBlock.end; k++) block.push(markOutdated(inline(lines[k]), lines[k], k));
        }
        i = parsedBlock.end - 1;
        continue;
      }
      const chart = !boxed(line) && parseChart(line);
      if (chart) {
        flush();
        drawn = true;
        html += `<figure class="v-bars"><figcaption>${inline(chart.title, { inlineCodeOnly: true })}</figcaption><div class="v-bars-g">${chart.rows.map(({ label, done, total }) => {
          const full = +done === +total;
          const pct = Math.round((done / total) * 100);
          return `<span class="bl">${inline(label, { inlineCodeOnly: true })}</span><div class="meter" aria-hidden="true">${meterFill(pct, full)}</div>`
            + `<span class="bv num">${done}/${total}${full ? `<span class="v-prog-ok" aria-hidden="true">${CHECK_MARK}</span>` : ''}</span>`;
        }).join('')}</div></figure>`;
        continue;
      }
      if (!boxed(line) && parseEvent(line)) {
        flush();
        drawn = true;
        const known = Number.isFinite(at);
        const { split } = run;
        let j = i;
        while (j < lines.length && run.byLine.has(j) && !boxed(lines[j])) j++;
        let rows = '';
        for (let k = i; k < j; k++) {
          const x = run.byLine.get(k);
          const plan = known && !x.unsure && x.t > at;
          const isFirstPlan = split && plan && !run.marked;
          if (isFirstPlan) {
            rows += `<li class="now"><span class="tl-t"></span><span class="tl-r" aria-hidden="true"></span><span class="tl-x">${escHtml(labels.timelineNow)}</span></li>`;
          }
          const cls = !known || x.unsure ? '' : !plan ? ' class="past"' : isFirstPlan ? ' class="plan next"' : ' class="plan"';
          if (plan) run.marked = true;
          const q = x.unsure
            ? `<span class="v-tag t-unk tl-q" title="${escHtml(labels.timelineUnsure)}" aria-hidden="true">?</span><span class="vh">${escHtml(labels.timelineUnsureSr)}</span>`
            : '';
          rows += `<li${cls}><span class="tl-t num">${x.day ? `<span class="day">${escHtml(x.day)}</span>` : ''}${escHtml(x.hm)}</span><span class="tl-r" aria-hidden="true"></span>`
            + `<span class="tl-x">${inline(x.text, { allowTags: true, leadingOnly: true, inlineCodeOnly: true })}${q}</span></li>`;
        }
        html += `<ol class="v-tl" role="list" aria-label="${escHtml(split ? labels.timelineSplitLabel : labels.timelineLabel)}">${rows}</ol>`;
        i = j - 1;
        continue;
      }
      const pm = line.match(progRe);
      if (pm) {
        const done = Number(pm[1]);
        const total = Number(pm[2]);
        if (total >= 1 && done <= total) {
          flush();
          const pct = Math.round((done / total) * 100);
          const labelHtml = pm[3] ? inline(pm[3].trim(), { inlineCodeOnly: true }) : '';
          const label = labelHtml ? `<span class="v-prog-label">${labelHtml}</span>` : '';
          html += `<div class="v-prog" role="progressbar" aria-valuenow="${done}" aria-valuemin="0" aria-valuemax="${total}" aria-label="${escHtml(labels.progressLabel)} ${done}/${total}">`
            + `<div class="v-prog-row"><span class="v-prog-frac num">${done}/${total}</span><span class="v-prog-pct num">${pct}%</span>${done === total ? `<span class="v-prog-ok" aria-hidden="true">${CHECK_MARK}</span>` : ''}${label}</div>`
            + `<div class="meter">${meterFill(pct, done === total, ` data-prog data-v="${pct}"`)}</div></div>`;
          continue;
        }
      }
      if (PIPE_ROW_RE.test(line)) {
        let j = i;
        while (j < lines.length && PIPE_ROW_RE.test(lines[j])) j++;
        const tableLines = lines.slice(i, j);
        const parsed = parseTableBlock(tableLines);
        if (parsed) {
          const ths = parsed.header.map((c) => inline(c, { inlineCodeOnly: true }));
          if (ths.every((h) => h.length > 0)) {
            flush();
            const trs = parsed.body.map((r) => (
              `<tr>${r.map((c) => `<td>${inline(c, { allowTags: true, inlineCodeOnly: true })}</td>`).join('')}</tr>`
            )).join('');
            html += `<div class="v-tbl-wrap" role="region" aria-label="${escHtml(labels.tableLabel)}" tabindex="0"><table class="v-tbl${parsed.header.length > 3 ? ' wide' : ''}"><thead><tr>`
              + `${ths.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead><tbody>${trs}</tbody></table></div>`;
            i = j - 1;
            continue;
          }
        }
        if (list !== '') flush();
        for (const raw of tableLines) block.push(inline(raw.trim(), { allowTags: true, leadingOnly: true }));
        i = j - 1;
        continue;
      }
      const bullet = !legacy && line.match(BODY_BULLET);
      const step = legacy && line.match(legacyStepRe);
      const circled = !bullet && !step && circledList(i);
      if (circled) {
        flush();
        html += circled.html;
        i = circled.end - 1;
        continue;
      }
      const kind = bullet ? 'ul' : step ? 'ol' : '';
      if (kind !== list) flush();
      list = kind;
      const content = inline(bullet ? bullet[1] || '' : step ? step[1] : line.trim(), { allowTags: true, leadingOnly: true });
      if (content || !bullet) block.push(markOutdated(content, line, i));
    }
    flush();
    return `<div class="rich${drawn ? ' nb' : ''}">${html}</div>`;
  }

  return {
    rich,
    unbold,
    codeBox,
    parseTableBlock,
    parseChart,
    parseEvent,
    structuredRun,
    placeEvents,
    circledParts,
    BODY_BREAK,
    BODY_BULLET,
    PIPE_ROW_RE,
    SEP_CELL_RE,
    PROG_RE: progRe,
  };
}

if (typeof window !== 'undefined') {
  window.wbBody = { escHtml, splitLinks, hydrateMeters, hydrateInteractiveBlocks, createRichBodyRenderer };
}
