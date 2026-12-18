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
  const isBlocked = opts.isBlocked ?? (() => false);
  const isOwnerPageUrl = opts.isOwnerPageUrl ?? (() => false);
  const isHiddenLink = opts.isHiddenLink ?? (() => false);
  const onUnboldUnsafe = opts.onUnboldUnsafe ?? (() => false);
  const previewAttr = opts.previewAttr ?? (() => '');
  const parseTime = opts.parseTime ?? defaultParseTime;
  const formatDay = opts.formatDay ?? defaultFormatDay;
  const atDayTime = opts.atDayTime ?? defaultAtDayTime;
  const advanceDay = opts.advanceDay ?? ((day, e, prev, t) => t + DAY);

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

  function rich(text, urls, { at: atTime, lead: isNote = false, outdated = [], ownerBody = false } = {}) {
    if (isBlocked(text, ownerBody)) {
      return `<div class="rich"><div>${escHtml(labels.privateHidden)}</div></div>`;
    }
    const source = String(text || '').split(BODY_BREAK).join('\n');
    const legacy = !source.includes('\n');
    const codes = [];
    let t = source.replace(/```(?:[ \t]*[A-Za-z0-9_+.-]*[ \t]*\n)?([\s\S]*?)```|`([^`\n]+)`/g, (m, fenced, inlineCode) => {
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
      return linkSplitter(plain(x, ownerBody))
        .map((part, i) => {
          if (i % 2 === 1) {
            if (ownerBody && isOwnerPageUrl(part)) {
              return `<a href="${escHtml(part)}" target="_blank" rel="noopener noreferrer">${escHtml(labels.openPrivatePage)}</a>`;
            }
            if (ownerBody && isHiddenLink(part, ownerBody)) return escHtml(labels.privateHidden);
            urls?.add(part);
            return `<a href="${escHtml(part)}" target="_blank" rel="noopener"${ownerBody ? '' : previewAttr(part)}>${escHtml(part)}</a>`;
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
          !inlineCodeOnly && codes[idx].box ? codeBox(codes[idx].c)
            : plain(codes[idx].c) ? `<code>${escHtml(plain(codes[idx].c))}</code>` : ''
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
      return !boxed(l) && !!(parseChart(l) || parseEvent(l));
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
      && !blockStartRe.test(head) && !BODY_BULLET.test(head) && !headStepRe.test(head)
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
  window.wbBody = { escHtml, splitLinks, hydrateMeters, createRichBodyRenderer };
}
