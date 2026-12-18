import { BODY_PATTERNS, BODY_TAG_CLASS, STRINGS } from './i18n.js';
import { createRichBodyRenderer, hydrateMeters } from './wb-body.js';

// OpenBoard owner page. Untrusted card/question text is rendered via DOM textContent
// or through wb-body.js's strictly escaped block renderer (zero inline styles for strict CSP).

const ALL_PROJECT = '__all__';
const THEMES = ['auto', 'light', 'dark'];

const ui = {
  lang: 'en',
  theme: 'auto',
  view: 'board', // 'board' | 'questions' | 'agents' | 'activity'
  project: ALL_PROJECT,
  sideFolded: false,
  othersOpen: false,
  doneOpen: false,
  openCards: new Set(),
  collapsedYou: new Set(),
  drafts: new Map(),
  taskPagesLoaded: 1,
  openTasks: [],
  data: null,
  audit: [],
  auditDone: false,
  error: null,
  dirtyWhileTyping: false,
};

try {
  const savedLang = localStorage.getItem('wb-lang');
  if (savedLang && STRINGS[savedLang]) ui.lang = savedLang;
  const savedTheme = localStorage.getItem('wb-theme');
  if (savedTheme && THEMES.includes(savedTheme)) ui.theme = savedTheme;
  const savedView = localStorage.getItem('wb-tab');
  if (savedView && ['board', 'questions', 'agents', 'activity'].includes(savedView)) ui.view = savedView;
  const savedProj = localStorage.getItem('wb-project');
  if (savedProj) ui.project = savedProj;
  if (localStorage.getItem('wb-side-folded') === '1') ui.sideFolded = true;
} catch { /* storage may be blocked; defaults apply */ }

const t = (key) => STRINGS[ui.lang]?.[key] ?? STRINGS.en[key] ?? key;
const $ = (id) => document.getElementById(id);

function remember(key, value) {
  try { localStorage.setItem(key, value); } catch { /* ignore */ }
}

function applyTheme() {
  if (ui.theme === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', ui.theme);
}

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

let toastTimer = null;
function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2400);
}

function when(value) {
  if (!value) return t('never');
  const tz = ui.data?.tz || 'UTC';
  try {
    return new Intl.DateTimeFormat(ui.lang === 'zh' ? 'zh-CN' : 'en-GB', {
      timeZone: tz,
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(value));
  } catch {
    return new Date(value).toISOString();
  }
}

function buildRichRenderer() {
  return createRichBodyRenderer({
    inlineStyles: false,
    tagClass: BODY_TAG_CLASS,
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
    },
  });
}

function renderRichBody(text, updatedAt) {
  const wrap = h('div');
  const renderer = buildRichRenderer();
  wrap.innerHTML = renderer.rich(text, null, { at: updatedAt, lead: true });
  hydrateMeters(wrap);
  const el = wrap.firstElementChild || wrap;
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

// Owner session lives strictly in origin-bound localStorage (never in cookies).
let session = null;
try { session = localStorage.getItem('wb-session'); } catch { /* ignore */ }

function keepSession(value) {
  session = value;
  try {
    if (value) localStorage.setItem('wb-session', value);
    else localStorage.removeItem('wb-session');
  } catch { /* ignore */ }
}

async function api(pathname, body) {
  const headers = session ? { authorization: `Bearer ${session}` } : {};
  const res = await fetch(pathname, body === undefined
    ? { headers, credentials: 'omit' }
    : { method: 'POST', credentials: 'omit', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

async function signInFromLink() {
  if (location.pathname !== '/login') return;
  const token = new URLSearchParams(location.hash.slice(1)).get('t');
  history.replaceState(null, '', '/');
  if (!token) return;
  $('main').replaceChildren(h('div', { class: 'panel sign-in-box' }, t('signingIn')));
  const { status, data } = await api('/owner/login', { token });
  if (status === 200 && data.session) keepSession(data.session);
  else ui.error = t(data.error) || t('link_invalid');
}

function isTypingInMain() {
  const active = document.activeElement;
  if (!active || !$('main')?.contains(active)) return false;
  return active.tagName === 'TEXTAREA' || active.tagName === 'INPUT' || active.tagName === 'SELECT';
}

let loadSeq = 0;
let loadingMoreTasks = false;

function handleUnauthorized() {
  loadSeq += 1;
  keepSession(null);
  ui.data = null;
  ui.openTasks = [];
  closePreview();
  closeComposer(true);
  if ($('cmdk-dialog')?.open) $('cmdk-dialog').close();
  if ($('shortcuts-dialog')?.open) $('shortcuts-dialog').close();
  render();
}

async function load({ preservePages = true, forceRender = false } = {}) {
  const seq = ++loadSeq;
  if (!session) {
    ui.data = null;
    render();
    return;
  }
  const { status, data } = await api('/owner/state');
  if (seq !== loadSeq) return;
  if (status === 401) {
    handleUnauthorized();
    return;
  }
  if (status !== 200) {
    ui.error = t('loadFailed');
    render();
    return;
  }
  ui.error = null;
  let allTasks = [...(data.open_tasks ?? [])];
  const seenTaskIds = new Set(allTasks.map((tk) => tk.id_str));
  let hasMore = Boolean(data.has_more_open_tasks);
  let nextAfter = data.open_tasks_next_after;
  const targetPages = preservePages ? Math.max(1, ui.taskPagesLoaded) : 1;
  let pagesFetched = 1;
  while (pagesFetched < targetPages && hasMore && nextAfter) {
    const nextRes = await api(`/owner/state?tasks_after=${encodeURIComponent(nextAfter)}`);
    if (seq !== loadSeq) return;
    if (nextRes.status === 401) {
      handleUnauthorized();
      return;
    }
    if (nextRes.status !== 200) break;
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
  if (seq !== loadSeq) return;
  data.has_more_open_tasks = hasMore;
  data.open_tasks_next_after = nextAfter;
  ui.taskPagesLoaded = pagesFetched;
  ui.openTasks = allTasks;
  ui.data = data;

  const visibleProjects = data.projects.filter((p) => !p.hidden);
  if (ui.project !== ALL_PROJECT && !visibleProjects.some((p) => p.name === ui.project)) {
    ui.project = ALL_PROJECT;
  }
  if (!forceRender && isTypingInMain()) {
    ui.dirtyWhileTyping = true;
    renderChrome();
    return;
  }
  ui.dirtyWhileTyping = false;
  render();
}

async function loadMoreTasks() {
  if (loadingMoreTasks || !ui.data?.has_more_open_tasks || !ui.data.open_tasks_next_after) return;
  loadingMoreTasks = true;
  const seq = ++loadSeq;
  try {
    const { status, data } = await api(`/owner/state?tasks_after=${encodeURIComponent(ui.data.open_tasks_next_after)}`);
    if (status === 401) {
      handleUnauthorized();
      return;
    }
    if (status !== 200 || seq !== loadSeq) return;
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
    loadingMoreTasks = false;
  }
}

async function loadAudit(more = false) {
  const last = ui.audit[ui.audit.length - 1];
  const beforeId = more && last ? (last.id_str ?? String(last.id)) : '';
  const before = beforeId ? `&before=${encodeURIComponent(beforeId)}` : '';
  const { status, data } = await api(`/owner/audit?limit=100${before}`);
  if (status === 401) {
    handleUnauthorized();
    return;
  }
  if (status !== 200) return;
  ui.audit = more ? ui.audit.concat(data.entries) : data.entries;
  ui.auditDone = data.entries.length < 100;
  render();
}

function projectLabel(name) {
  const p = ui.data?.projects.find((x) => x.name === name);
  return p?.display_name || name;
}

function agentName(id) {
  if (!id) return t('holderOwner');
  const a = ui.data?.agents.find((x) => x.id === id);
  if (!a) return id;
  return a.revoked_at ? `${a.label} ${t('revokedMark')}` : a.label;
}

function actorName(actor) {
  return actor?.startsWith('agent:') ? agentName(actor.slice(6)) : actor;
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

function visibleProjectSet() {
  return new Set((ui.data?.projects ?? []).filter((p) => !p.hidden).map((p) => p.name));
}

function projectCounts(projectName) {
  const d = ui.data;
  const visible = visibleProjectSet();
  const match = (proj) => (projectName === ALL_PROJECT ? visible.has(proj) : proj === projectName);
  const cards = d.cards.filter((c) => match(c.project));
  const standaloneQs = d.questions.filter((q) => q.source !== 'card_you' && match(q.project));
  const you = cards.filter((c) => c.state === 'you').length + standaloneQs.length;
  const look = cards.filter((c) => c.state === 'done' && c.look && !c.seen_at).length;
  const stop = cards.filter((c) => c.state === 'stopped').length;
  const doing = cards.filter((c) => c.state === 'doing').length;
  const queued = cards.filter((c) => c.state === 'queued').length;
  const waiting = cards.filter((c) => c.state === 'waiting').length;
  const todo = cards.filter((c) => c.state === 'todo').length;
  return { you, look, stop, doing, queued, waiting, todo };
}

function renderStackBar(counts) {
  const segs = [
    ['b-you', counts.you],
    ['b-stop', counts.stop],
    ['b-look', counts.look],
    ['b-doing', counts.doing],
    ['b-queued', counts.queued],
    ['b-waiting', counts.waiting],
    ['b-todo', counts.todo],
  ].filter(([, n]) => n > 0);
  if (!segs.length) return null;
  const bar = h('span', { class: 'pj-stack', 'aria-hidden': 'true' });
  for (const [cls, n] of segs) {
    const seg = h('i', { class: cls });
    seg.style.flexGrow = String(n);
    bar.append(seg);
  }
  return bar;
}

function renderBadges(counts) {
  const wrap = h('span', { class: 'pj-badges' });
  if (counts.you) wrap.append(h('span', { class: 'pill pill-you', text: String(counts.you) }));
  if (counts.look) wrap.append(h('span', { class: 'pill pill-look', text: String(counts.look) }));
  if (counts.stop) wrap.append(h('span', { class: 'pill pill-stop', text: String(counts.stop) }));
  if (!counts.you && !counts.look && !counts.stop && counts.doing) {
    wrap.append(h('span', { class: 'pill pill-doing', text: String(counts.doing) }));
  }
  return wrap;
}

function selectProject(proj) {
  ui.view = 'board';
  ui.project = proj;
  remember('wb-tab', 'board');
  remember('wb-project', proj);
  render();
}

function selectView(view) {
  ui.view = view;
  remember('wb-tab', view);
  if (view === 'activity' && !ui.audit.length) loadAudit();
  render();
}

function renderChrome() {
  document.documentElement.lang = ui.lang;
  document.title = t('title');
  $('brand-name').textContent = t('title');
  $('brand-name-mobile').textContent = t('title');
  $('theme-side').textContent = themeLabel();
  $('theme-top').textContent = themeLabel();
  $('lang-side').textContent = t('language');
  $('lang-top').textContent = t('language');
  $('logout-side').textContent = t('logout');
  $('logout-top').textContent = t('logout');
  $('manage-projects').textContent = t('manageProjects');
  $('cmdk-side').textContent = t('cmdkBtn');
  $('cmdk-top').textContent = '⌘K';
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

  const signedIn = Boolean(ui.data);
  $('shell').classList.toggle('signed-in', signedIn);
  $('shell').classList.toggle('side-folded', ui.sideFolded);
  $('side').hidden = !signedIn;
  $('logout-top').hidden = !signedIn;
  $('cmdk-top').hidden = !signedIn;
  $('mobile-nav').hidden = !signedIn;
  const hasVisibleProjects = signedIn && (ui.data?.projects ?? []).some((p) => !p.hidden);
  $('compose-dock').hidden = !hasVisibleProjects;
  if (!hasVisibleProjects) closeComposer(false);
  else if (!$('compose-panel').hidden) syncComposerControls();

  $('side-fold').setAttribute('aria-label', t('collapseSidebar'));
  $('side-fold').setAttribute('title', t('collapseSidebar'));
  $('side-fold').replaceChildren(svgIcon('i-chev'));
  $('side-rail').setAttribute('aria-label', t('expandSidebar'));
  $('side-rail').setAttribute('title', t('expandSidebar'));
  $('side-rail').replaceChildren(svgIcon('i-chev'));

  if (!signedIn) {
    $('view-title').textContent = t('title');
    return;
  }

  const d = ui.data;
  const visibleProjects = d.projects.filter((p) => !p.hidden);
  const mainProjects = visibleProjects.filter((p) => !p.in_others);
  const otherProjects = visibleProjects.filter((p) => p.in_others);

  if (ui.view === 'board') {
    $('view-title').textContent = ui.project === ALL_PROJECT ? t('allFocus') : projectLabel(ui.project);
  } else if (ui.view === 'questions') {
    $('view-title').textContent = t('tabQuestions');
  } else if (ui.view === 'agents') {
    $('view-title').textContent = t('tabAgents');
  } else {
    $('view-title').textContent = t('tabActivity');
  }

  // Desktop project list
  const plist = $('plist');
  const allCounts = projectCounts(ALL_PROJECT);
  plist.replaceChildren(
    h('button', {
      type: 'button',
      class: 'pj',
      'aria-current': ui.view === 'board' && ui.project === ALL_PROJECT ? 'page' : 'false',
      onclick: () => selectProject(ALL_PROJECT),
    }, h('span', { class: 'pj-name', text: t('allFocus') }), renderBadges(allCounts), renderStackBar(allCounts)),
    ...mainProjects.map((p) => {
      const c = projectCounts(p.name);
      return h('button', {
        type: 'button',
        class: 'pj',
        'aria-current': ui.view === 'board' && ui.project === p.name ? 'page' : 'false',
        onclick: () => selectProject(p.name),
      }, h('span', { class: 'pj-name', text: p.display_name || p.name }), renderBadges(c), renderStackBar(c));
    }),
  );

  // Collapsible Others group
  const pothers = $('pothers');
  if (otherProjects.length) {
    const toggle = h('button', {
      type: 'button',
      class: 'pothers-btn',
      'aria-expanded': ui.othersOpen ? 'true' : 'false',
      onclick: () => { ui.othersOpen = !ui.othersOpen; renderChrome(); },
    }, svgIcon('i-chev'), h('span', { text: `${t('othersGroup')} (${otherProjects.length})` }));
    const list = h('div', { class: 'pothers-list', hidden: !ui.othersOpen },
      ...otherProjects.map((p) => {
        const c = projectCounts(p.name);
        return h('button', {
          type: 'button',
          class: 'pj',
          'aria-current': ui.view === 'board' && ui.project === p.name ? 'page' : 'false',
          onclick: () => selectProject(p.name),
        }, h('span', { class: 'pj-name', text: p.display_name || p.name }), renderBadges(c), renderStackBar(c));
      }));
    pothers.replaceChildren(toggle, list);
  } else {
    pothers.replaceChildren();
  }

  // Secondary views
  const inboxCount = d.questions.length + (d.open_tasks_total ?? ui.openTasks.length);
  const views = [
    ['questions', t('tabQuestions'), inboxCount],
    ['agents', t('tabAgents'), d.agents.filter((a) => !a.revoked_at).length],
    ['activity', t('tabActivity'), 0],
  ];
  $('vlist').replaceChildren(...views.map(([id, label, count]) => h('button', {
    type: 'button',
    class: 'pj',
    'aria-current': ui.view === id ? 'page' : 'false',
    onclick: () => selectView(id),
  }, h('span', { class: 'pj-name', text: label }), count ? h('span', { class: id === 'questions' ? 'pill pill-you' : 'pill pill-muted', text: String(count) }) : null)));

  // Mobile nav bars
  $('mobile-projects').replaceChildren(
    h('button', {
      type: 'button',
      class: 'mtab',
      'aria-selected': ui.view === 'board' && ui.project === ALL_PROJECT ? 'true' : 'false',
      onclick: () => selectProject(ALL_PROJECT),
    }, t('allFocus'), renderBadges(projectCounts(ALL_PROJECT))),
    ...visibleProjects.map((p) => h('button', {
      type: 'button',
      class: 'mtab',
      'aria-selected': ui.view === 'board' && ui.project === p.name ? 'true' : 'false',
      onclick: () => selectProject(p.name),
    }, p.display_name || p.name, renderBadges(projectCounts(p.name)))),
  );
  $('mobile-views').replaceChildren(
    ...views.map(([id, label, count]) => h('button', {
      type: 'button',
      class: 'mview',
      'aria-selected': ui.view === id ? 'true' : 'false',
      onclick: () => selectView(id),
    }, count ? `${label} (${count})` : label)),
    h('button', { type: 'button', class: 'mview', onclick: openProjectsDialog }, t('manageProjects')),
  );
}

function render() {
  applyTheme();
  renderChrome();
  const main = $('main');
  main.classList.toggle('wide', ui.view === 'agents' || ui.view === 'activity');
  if (!ui.data) {
    main.replaceChildren(h('div', { class: 'panel sign-in-box' },
      h('img', { src: '/icon.svg', alt: '', width: 48, height: 48 }),
      h('h2', { text: t('signInTitle') }),
      ui.error ? h('p', { class: 'error-text', text: ui.error }) : null,
      h('p', { class: 'muted', text: t('signInBody') })));
    return;
  }
  const viewFn = {
    board: boardView,
    questions: questionsView,
    agents: agentsView,
    activity: activityView,
  }[ui.view] ?? boardView;
  main.replaceChildren(viewFn());
}

function cardId(c) {
  return `${c.project}/${c.key}`;
}

function findCardQuestion(c) {
  return (ui.data?.questions ?? []).find((q) => (
    q.project === c.project && q.key === c.key && q.source === 'card_you'
  )) ?? (ui.data?.questions ?? []).find((q) => q.project === c.project && q.key === c.key) ?? null;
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

function renderStepsBox(steps) {
  const doneCount = steps.filter((s) => s.status === 'done').length;
  const allDone = doneCount === steps.length;
  const activeStep = steps.find((s) => s.status === 'stop') ?? steps.find((s) => s.status === 'doing') ?? null;
  const segBar = h('div', { class: 'steps-segs', 'aria-hidden': 'true' },
    ...steps.map((s) => h('span', { class: `steps-seg s-${s.status}` })));
  return h('div', { class: 'steps-box' },
    h('div', { class: 'steps-row' },
      segBar,
      h('span', { class: `num steps-frac${allDone ? ' is-done' : ''}`, text: `${doneCount}/${steps.length}` }),
      h('span', { class: 'sr-only', text: ` ${t('stepsLabel')}` }),
      activeStep ? h('span', { class: `steps-now${activeStep.status === 'stop' ? ' stop' : ''}`, text: activeStep.name }) : null),
    h('ul', { class: 'steps-list' }, ...steps.map((s) => {
      const iconId = s.status === 'done' ? 'i-step-done' : s.status === 'doing' ? 'i-step-doing' : s.status === 'stop' ? 'i-step-stop' : 'i-step-todo';
      const statusText = t(`step_${s.status}`) || s.status;
      return h('li', { class: `step-row s-${s.status}` },
        svgIcon(iconId, `step-ic s-${s.status}`),
        h('span', { class: 'sr-only', text: `${statusText}: ` }),
        h('span', { class: 'step-name', text: s.name }),
        s.total ? h('span', { class: 'num muted', text: `${s.done ?? 0}/${s.total}` }) : null,
        s.why ? h('span', { class: 'step-why', text: s.why }) : null);
    })));
}

function renderDecisionBox(c, q) {
  const askText = q?.body || c.ask;
  const suggestText = q?.suggest || c.suggest;
  const options = (q?.options?.length ? q.options : c.options) ?? [];
  const qKey = q ? (q.id_str ?? String(q.id)) : null;

  const box = h('div', { class: 'decision-box' });
  if (askText) box.append(h('div', { class: 'ask-text', text: askText }));
  if (suggestText) {
    box.append(h('div', { class: 'suggest-line' },
      h('span', { class: 'suggest-lab', text: t('suggestLabel') }),
      h('span', { text: suggestText })));
  }

  if (!qKey) return box;

  const statusEl = h('span', { class: 'reply-status' });
  const textarea = h('textarea', {
    placeholder: t('replyPlaceholder'),
    maxlength: 4000,
    rows: 1,
    oninput: (ev) => { ui.drafts.set(qKey, ev.target.value); },
    onblur: () => { if (ui.dirtyWhileTyping) load({ forceRender: true }); },
  });
  textarea.value = ui.drafts.get(qKey) ?? '';

  const sendReply = async (payload) => {
    statusEl.textContent = '…';
    const { status: code, data } = await api('/owner/reply', { question_id: qKey, ...payload });
    if (code === 200) {
      ui.drafts.delete(qKey);
      showToast(t('sent'));
      await load({ forceRender: true });
    } else {
      statusEl.textContent = data.message || data.error || String(code);
    }
  };

  if (options.length) {
    box.append(h('div', { class: 'opt-row' }, ...options.map((opt, idx) => h('button', {
      type: 'button',
      class: idx === 0 ? 'opt-btn opt-first' : 'opt-btn',
      onclick: (ev) => { ev.stopPropagation(); sendReply({ option: opt }); },
    }, opt))));
  }

  const form = h('form', {
    class: 'reply-form',
    onsubmit: (ev) => {
      ev.preventDefault();
      if (textarea.value.trim()) sendReply({ text: textarea.value.trim() });
    },
  }, textarea, h('button', { type: 'submit', class: 'pri-btn', text: t('send') }), statusEl);
  box.append(form);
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

function isAllowedPreviewUrl(raw) {
  const u = parseHttpsPreviewUrl(raw);
  if (!u || u.origin === location.origin) return false;
  return (ui.data?.preview_origins ?? []).includes(u.origin);
}

function openPreview(title, url) {
  if (!isAllowedPreviewUrl(url)) return;
  const u = parseHttpsPreviewUrl(url);
  if (!u) return;
  $('pv-title').textContent = title || t('previewDrawerTitle');
  $('pv-ext').setAttribute('href', u.toString());
  const frame = $('pv-frame');
  if (frame.getAttribute('src') !== u.toString()) frame.setAttribute('src', u.toString());
  $('pv-scrim').hidden = false;
  $('pv-drawer').hidden = false;
}

function closePreview() {
  $('pv-drawer').hidden = true;
  $('pv-scrim').hidden = true;
  $('pv-frame').setAttribute('src', 'about:blank');
}

function renderPreviewControl(c) {
  const u = parseHttpsPreviewUrl(c.preview_url);
  if (!u) return null;
  if (isAllowedPreviewUrl(c.preview_url)) {
    return h('button', {
      type: 'button',
      class: 'pv-pill',
      'data-preview-open': '1',
      text: t('previewLink'),
      onclick: (ev) => {
        ev.stopPropagation();
        openPreview(c.title, u.toString());
      },
    });
  }
  return h('a', {
    class: 'pv-pill',
    href: u.toString(),
    target: '_blank',
    rel: 'noopener noreferrer',
    'data-preview-ext': '1',
    text: t('previewLink'),
    onclick: (ev) => { ev.stopPropagation(); },
  });
}

function renderCard(c, { section, inCalm = false, showProject = false } = {}) {
  const id = cardId(c);
  const isYou = section === 'you';
  const isLook = section === 'look';
  const isStop = section === 'stopped';
  const isOpen = isYou ? !ui.collapsedYou.has(id) : ui.openCards.has(id);

  const dotClass = isLook ? 'dot-look' : `dot-${c.state}`;
  const dueMs = c.due_at ? Date.parse(c.due_at) : NaN;
  const overdue = Number.isFinite(dueMs) && dueMs < Date.now() && c.state !== 'done';

  const topActs = h('div', { class: 'card-top-acts' });
  const pvCtrl = renderPreviewControl(c);
  if (pvCtrl) topActs.append(pvCtrl);
  if (isLook) {
    topActs.append(h('button', {
      type: 'button',
      class: 'seen-btn',
      text: t('markSeen'),
      onclick: async (ev) => {
        ev.stopPropagation();
        const r = await api('/owner/seen', { project: c.project, key: c.key });
        if (r.status === 200) {
          showToast(t('markedSeen'));
          await load({ forceRender: true });
        }
      },
    }));
  }
  topActs.append(svgIcon('i-chev', 'card-chev'));

  const subRow = h('div', { class: 'card-sub-row' });
  if (c.steps?.length && !isOpen) {
    subRow.append(renderStepsRing(c.steps));
  }
  if (Number.isFinite(dueMs)) {
    subRow.append(h('span', {
      class: overdue ? 'due-chip overdue' : 'due-chip',
      text: `${overdue ? t('overdueLabel') : t('dueLabel')} · ${when(c.due_at)}`,
    }));
  }
  subRow.append(h('span', { text: `${agentName(c.holder)} · ${when(c.updated_at)}` }));

  const cardEl = h('article', {
    class: `card${isYou ? ' is-you' : ''}${isLook ? ' is-look' : ''}${isStop ? ' is-stop' : ''}${inCalm ? ' in-calm' : ''}${isOpen ? ' open' : ''}`,
    'data-card': id,
  });

  const top = h('div', {
    class: 'card-top',
    role: 'button',
    tabindex: '0',
    'aria-expanded': isOpen ? 'true' : 'false',
    onclick: () => {
      if (isYou) {
        if (ui.collapsedYou.has(id)) ui.collapsedYou.delete(id);
        else ui.collapsedYou.add(id);
      } else if (ui.openCards.has(id)) {
        ui.openCards.delete(id);
      } else {
        ui.openCards.add(id);
      }
      render();
    },
    onkeydown: (ev) => {
      if (ev.key === 'Enter' || ev.key === ' ') {
        ev.preventDefault();
        top.click();
      }
    },
  },
  h('span', { class: `dot ${dotClass}` }),
  h('div', { class: 'card-head-main' },
    h('div', { class: 'card-title-row' },
      showProject ? h('span', { class: 'card-proj', text: projectLabel(c.project) }) : null,
      h('span', { class: 'card-title', text: c.title })),
    subRow),
  topActs);
  cardEl.append(top);

  if (isOpen) {
    const bodyWrap = h('div', { class: 'card-body-wrap' });
    if (c.body) bodyWrap.append(renderRichBody(c.body, c.updated_at));
    if (c.steps?.length) bodyWrap.append(renderStepsBox(c.steps));
    if (c.last_answer && !isYou) {
      bodyWrap.append(h('div', { class: 'last-ans', text: `${t('lastAnswerLabel')}: ${c.last_answer}` }));
    }
    if (isYou) {
      bodyWrap.append(renderDecisionBox(c, findCardQuestion(c)));
    }
    bodyWrap.append(h('div', { class: 'card-meta-line' },
      h('span', { text: `${c.key} · ${t('version')}${c.version}` }),
      h('span', { text: `${t('updated')} ${when(c.updated_at)} ${t('by')} ${actorName(c.updated_by)}` })));
    cardEl.append(bodyWrap);
  }
  return cardEl;
}

function renderStandaloneQuestionCard(q, showProject) {
  const qKey = q.id_str ?? String(q.id);
  const cardEl = h('article', { class: 'card is-you open' });
  cardEl.append(
    h('div', { class: 'card-top' },
      h('span', { class: 'dot dot-you' }),
      h('div', { class: 'card-head-main' },
        h('div', { class: 'card-title-row' },
          showProject ? h('span', { class: 'card-proj', text: projectLabel(q.project) }) : null,
          h('span', { class: 'card-title', text: q.key ? `${t('askLabel')} · ${q.key}` : t('askLabel') })),
        h('div', { class: 'card-sub-row' },
          h('span', { text: `${agentName(q.agent_id)} · ${when(q.created_at)}` })))),
    h('div', { class: 'card-body-wrap' }, renderDecisionBox({ ask: q.body, suggest: q.suggest, options: q.options }, q)),
  );
  void qKey;
  return cardEl;
}

function boardView() {
  const d = ui.data;
  if (!d.projects.length) return h('div', { class: 'empty-box', text: t('noProjects') });

  const visible = visibleProjectSet();
  const isAll = ui.project === ALL_PROJECT;
  const match = (proj) => (isAll ? visible.has(proj) : proj === ui.project);

  const cards = d.cards.filter((c) => match(c.project));
  const standaloneQs = d.questions.filter((q) => q.source !== 'card_you' && match(q.project));
  const projTasks = ui.openTasks.filter((tk) => match(tk.project));

  const secYou = cards.filter((c) => c.state === 'you');
  const secLook = cards.filter((c) => c.state === 'done' && c.look && !c.seen_at);
  const secStop = cards.filter((c) => c.state === 'stopped');
  const secDoing = cards.filter((c) => c.state === 'doing');
  const secQueued = cards.filter((c) => c.state === 'queued');
  const secWaiting = cards.filter((c) => c.state === 'waiting');
  const secTodo = cards.filter((c) => c.state === 'todo');
  const secDone = cards.filter((c) => c.state === 'done' && (!c.look || c.seen_at));

  const wrap = h('div', { class: 'focus-col' });
  const sectionBlock = (titleKey, list, { section, calm = false, extraNodes = [] } = {}) => {
    const total = list.length + extraNodes.length;
    if (!total) return;
    const container = h('div', { class: calm ? 'calm-list' : 'card-stack' },
      ...list.map((c) => renderCard(c, { section, inCalm: calm, showProject: isAll })),
      ...extraNodes);
    wrap.append(h('section', { class: 'sec', 'data-section': section },
      h('div', { class: 'sec-head' },
        h('h2', {}, t(titleKey), h('span', { class: 'sec-count num', text: String(total) }))),
      container));
  };

  sectionBlock('secYou', secYou, {
    section: 'you',
    extraNodes: standaloneQs.map((q) => renderStandaloneQuestionCard(q, isAll)),
  });
  sectionBlock('secLook', secLook, { section: 'look' });
  sectionBlock('secStopped', secStop, { section: 'stopped' });
  sectionBlock('secDoing', secDoing, { section: 'doing', calm: true });
  sectionBlock('secQueued', secQueued, { section: 'queued', calm: true });
  sectionBlock('secWaiting', secWaiting, { section: 'waiting', calm: true });
  sectionBlock('secTodo', secTodo, { section: 'todo', calm: true });

  if (projTasks.length || d.has_more_open_tasks) {
    wrap.append(h('section', { class: 'sec', 'data-section': 'tasks' },
      h('div', { class: 'sec-head' },
        h('h2', {}, t('openTasks'), h('span', { class: 'sec-count num', text: String(projTasks.length) }))),
      h('div', { class: 'panel' },
        ...(projTasks.length ? projTasks.map(openTaskRow) : [h('p', { class: 'muted', text: t('noTasks') })]),
        d.has_more_open_tasks
          ? h('p', {}, h('button', { type: 'button', class: 'ghost-btn', onclick: loadMoreTasks }, t('loadMore')))
          : null)));
  }

  if (secDone.length) {
    const foldBtn = h('button', {
      type: 'button',
      class: 'fold-head',
      'aria-expanded': ui.doneOpen ? 'true' : 'false',
      onclick: () => { ui.doneOpen = !ui.doneOpen; render(); },
    }, svgIcon('i-chev'), h('span', { text: t('secDone') }), h('span', { class: 'sec-count num', text: String(secDone.length) }));
    const doneWrap = h('section', { class: 'sec', 'data-section': 'done' }, foldBtn);
    if (ui.doneOpen) {
      doneWrap.append(h('div', { class: 'calm-list' },
        ...secDone.map((c) => renderCard(c, { section: 'done', inCalm: true, showProject: isAll }))));
    }
    wrap.append(doneWrap);
  }

  if (!wrap.childNodes.length) {
    wrap.append(h('div', { class: 'empty-box', text: t('noCards') }));
  }
  return wrap;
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
    const { status: code, data } = await api('/owner/task/withdraw', { task_id: task.id_str });
    if (code === 200) {
      showToast(t('taskCancelled'));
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
    const { status: code, data } = await api('/owner/task/retry', {
      task_id: task.id_str,
      agent_id: chosen,
      force_claimed: claimed,
    });
    if (code === 200) {
      showToast(t('taskRetried'));
      await load({ forceRender: true });
    } else {
      statusEl.textContent = data.message || data.error || String(code);
    }
  };

  const isWarn = task.status === 'failed' || task.status === 'returned' || task.status === 'checking';
  return h('div', { class: 'q-item' },
    h('div', { class: 'q-meta' },
      h('span', { text: `${agentName(task.agent_id)} · ${projectLabel(task.project)}${task.key ? ` · ${t('about')} ${task.key}` : ''} · ${when(task.created_at)}` }),
      h('span', { class: isWarn ? 'badge warn' : 'badge', text: task.status })),
    h('div', { class: 'q-body', text: task.body }),
    h('div', { class: 'task-actions' },
      targetSelect,
      h('button', { type: 'button', class: 'ghost-btn', disabled: !eligible.length, onclick: retry },
        eligible.length ? t('taskRetry') : t('taskNoActiveAgent')),
      h('button', { type: 'button', class: 'danger-btn', onclick: cancel }, t('taskCancel')),
      statusEl));
}

function receiptBadge(q) {
  if (q.withdrawn_at && !q.reply_id) return h('span', { class: 'badge warn', text: t('withdrawn') });
  if (q.reply_withdrawn_at) return h('span', { class: 'badge warn', text: t('receipt_returned') });
  if (q.receipt === 'delivered') return h('span', { class: 'badge ok', text: t('receipt_delivered') });
  if (q.receipt === 'checking') return h('span', { class: 'badge warn', text: t('receipt_checking') });
  if (q.receipt === 'failed') return h('span', { class: 'badge warn', text: `${t('receipt_failed')}: ${q.refusal ?? ''}` });
  if (q.fetched_at) return h('span', { class: 'badge', text: t('receipt_claimed') });
  return h('span', { class: 'badge', text: t('receipt_queued') });
}

function questionsView() {
  const d = ui.data;
  const openPanel = h('div', { class: 'panel' },
    h('h2', { text: `${t('openQuestions')} (${d.questions.length})` }),
    d.questions.length
      ? h('div', { class: 'card-stack' }, ...d.questions.map((q) => renderStandaloneQuestionCard(q, true)))
      : h('p', { class: 'muted', text: t('noQuestions') }));

  const taskPanel = h('div', { class: 'panel' },
    h('h2', { text: `${t('openTasks')} (${d.open_tasks_total ?? ui.openTasks.length})` }),
    ui.openTasks.length ? ui.openTasks.map(openTaskRow) : h('p', { class: 'muted', text: t('noTasks') }),
    d.has_more_open_tasks
      ? h('p', {}, h('button', { type: 'button', class: 'ghost-btn', onclick: loadMoreTasks }, t('loadMore')))
      : null);

  const answeredPanel = h('div', { class: 'panel' },
    h('h2', { text: t('answeredQuestions') }),
    d.answered.length
      ? d.answered.map((q) => h('div', { class: 'q-item' },
        h('div', { class: 'q-meta' },
          h('span', { text: `${agentName(q.agent_id)} · ${projectLabel(q.project)}${q.key ? ` · ${t('about')} ${q.key}` : ''} · ${when(q.created_at)}` }),
          receiptBadge(q)),
        h('div', { class: 'q-body', text: q.body }),
        q.reply_id ? h('div', { class: 'q-reply', text: q.reply }) : null))
      : h('p', { class: 'muted', text: t('noAnswered') }));

  return h('div', {}, openPanel, taskPanel, answeredPanel);
}

function formatPermissions(p) {
  if (!p) return '';
  const projs = p.projects === '*' ? t('allProjectsAccess') : (p.projects ?? []).join(', ');
  const acts = p.actions === '*' ? t('allActionsAccess') : (p.actions ?? []).join(', ');
  return `${projs} · ${acts}`;
}

function agentsView() {
  const d = ui.data;
  if (!d.agents.length) return h('div', { class: 'empty-box', text: t('noAgents') });
  return h('div', { class: 'panel table-wrap' }, h('table', { class: 'data-tbl' },
    h('thead', {}, h('tr', {}, [
      t('agentId'), t('agentLabel'), t('agentKind'), t('agentChannel'), t('agentPermissions'), t('agentStatus'), t('agentLastSeen'),
    ].map((x) => h('th', { text: x })))),
    h('tbody', {}, ...d.agents.map((a) => h('tr', {},
      h('td', { text: a.id }),
      h('td', { text: a.label }),
      h('td', { text: a.kind }),
      h('td', { text: a.channel === 'pull' ? t('channelPull') : a.channel }),
      h('td', { class: 'detail', text: formatPermissions(a.permissions) }),
      h('td', {}, h('span', { class: a.revoked_at ? 'badge warn' : 'badge ok', text: a.revoked_at ? `${t('revoked')} ${when(a.revoked_at)}` : t('active') })),
      h('td', { text: when(a.last_seen_at) }))))));
}

function summary(detail) {
  if (!detail || typeof detail !== 'object') return '';
  const text = Object.entries(detail).filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join(' · ');
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

function activityView() {
  if (!ui.audit.length) return h('div', { class: 'empty-box', text: t('noActivity') });
  return h('div', { class: 'panel table-wrap' },
    h('table', { class: 'data-tbl' },
      h('thead', {}, h('tr', {}, [t('when'), t('who'), t('what'), t('where'), t('details')].map((x) => h('th', { text: x })))),
      h('tbody', {}, ...ui.audit.map((e) => h('tr', {},
        h('td', { text: when(e.at) }),
        h('td', { text: actorName(e.actor) }),
        h('td', { text: e.action }),
        h('td', { text: [e.project ? projectLabel(e.project) : null, e.target].filter(Boolean).join(' · ') }),
        h('td', { class: 'detail', text: summary(e.detail) }))))),
    ui.auditDone ? null : h('p', {}, h('button', { type: 'button', class: 'ghost-btn', onclick: () => loadAudit(true) }, t('loadMore'))));
}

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

  const projects = d.projects;
  const list = $('projects-list');
  list.replaceChildren(...projects.map((p, idx) => {
    const nameInput = h('input', { type: 'text', maxlength: 80, value: p.display_name ?? '', placeholder: p.name });
    const inOthersBox = h('input', { type: 'checkbox' });
    inOthersBox.checked = Boolean(p.in_others);
    const hiddenBox = h('input', { type: 'checkbox' });
    hiddenBox.checked = Boolean(p.hidden);

    const saveRow = async () => {
      const r = await api('/owner/projects', {
        action: 'update',
        name: p.name,
        display_name: nameInput.value.trim(),
        in_others: inOthersBox.checked,
        hidden: hiddenBox.checked,
      });
      if (r.status === 200) {
        showToast(t('projectUpdated'));
        await load({ forceRender: true });
        renderProjectsDialog();
      } else {
        $('projects-err').textContent = r.data.message || r.data.error || String(r.status);
      }
    };

    const move = async (delta) => {
      const target = idx + delta;
      if (target < 0 || target >= projects.length) return;
      const order = projects.map((x) => x.name);
      [order[idx], order[target]] = [order[target], order[idx]];
      const r = await api('/owner/projects', { action: 'reorder', order });
      if (r.status === 200) {
        await load({ forceRender: true });
        renderProjectsDialog();
      } else {
        $('projects-err').textContent = r.data.message || r.data.error || String(r.status);
      }
    };

    return h('div', { class: 'proj-edit-row' },
      h('div', { class: 'proj-edit-top' },
        h('span', { class: 'proj-slug', text: p.name }),
        nameInput),
      h('div', { class: 'proj-edit-controls' },
        h('label', {}, inOthersBox, h('span', { text: t('inOthers') })),
        h('label', {}, hiddenBox, h('span', { text: t('hidden') })),
        h('button', { type: 'button', class: 'ghost-btn', disabled: idx === 0, onclick: () => move(-1) }, t('moveUp')),
        h('button', { type: 'button', class: 'ghost-btn', disabled: idx === projects.length - 1, onclick: () => move(1) }, t('moveDown')),
        h('button', { type: 'button', class: 'pri-btn', onclick: saveRow }, t('save'))));
  }));
}

function openProjectsDialog() {
  renderProjectsDialog();
  const dlg = $('projects-dialog');
  if (typeof dlg.showModal === 'function') dlg.showModal();
  else dlg.setAttribute('open', '');
}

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
  const r = await api('/owner/projects', {
    action: 'add',
    name,
    ...(displayName ? { display_name: displayName } : {}),
  });
  if (r.status === 200 || r.status === 201) {
    $('proj-new-slug').value = '';
    $('proj-new-display').value = '';
    showToast(t('projectAdded'));
    await load({ forceRender: true });
    renderProjectsDialog();
  } else {
    $('projects-err').textContent = r.data.message || r.data.error || String(r.status);
  }
});

// Wire global chrome controls
const toggleLang = () => {
  ui.lang = ui.lang === 'en' ? 'zh' : 'en';
  remember('wb-lang', ui.lang);
  render();
  if ($('projects-dialog').open) renderProjectsDialog();
};
const doLogout = async () => {
  loadSeq += 1;
  await api('/owner/logout', {});
  handleUnauthorized();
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
// Task Composer ("New task" / POST /owner/task)
// Explicit recipient state machine so background refreshes never silently substitute a disappeared agent.
let composeSubmitting = false;
let composeSelectedProject = '';
let composeRecipient = '';
let composeNeedsReconfirm = false;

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
  $('compose-err').textContent = '';
  syncComposerControls({ userInitiated: $('compose-panel').hidden });
  $('compose-panel').hidden = false;
  $('compose-toggle').hidden = true;
  $('compose-text').focus();
}

function closeComposer(clearText = false) {
  const panel = $('compose-panel');
  if (panel) panel.hidden = true;
  const toggle = $('compose-toggle');
  if (toggle) toggle.hidden = false;
  if ($('compose-err')) $('compose-err').textContent = '';
  if (clearText && $('compose-text')) $('compose-text').value = '';
  composeSelectedProject = '';
  composeRecipient = '';
  composeNeedsReconfirm = false;
}

$('compose-toggle').addEventListener('click', openComposer);
$('compose-cancel').addEventListener('click', () => {
  if (!composeSubmitting) closeComposer(false);
});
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
  try {
    let r;
    try {
      r = await api('/owner/task', { project, text, agent_id: agentId });
    } catch {
      $('compose-err').textContent = t('newTaskNetErr');
      return;
    }
    if (r.status === 401) {
      handleUnauthorized();
      return;
    }
    if (r.status === 200) {
      const stillSameDraft = $('compose-text').value.trim() === text;
      closeComposer(stillSameDraft);
      showToast(t('newTaskSent'));
      await load({ forceRender: true });
    } else {
      $('compose-err').textContent = r.data.message || r.data.error || String(r.status);
    }
  } finally {
    composeSubmitting = false;
    setComposerLocked(false);
    if (ui.data && !$('compose-panel').hidden) syncComposerControls();
  }
});

// Cmd+K Quick Jump Palette
let cmdkItems = [];
let cmdkActive = 0;

function buildCmdkItems(query) {
  const q = query.trim().toLowerCase();
  const matches = (...parts) => !q || parts.some((s) => String(s ?? '').toLowerCase().includes(q));
  const items = [];
  const d = ui.data;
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
  for (const c of d.cards) {
    if (!visibleSet.has(c.project)) continue;
    if (matches(c.title, c.key, c.project, projectLabel(c.project), c.state)) {
      items.push({
        group: t('cmdkGroupCards'),
        title: c.title,
        sub: `${projectLabel(c.project)} · ${t(`state_${c.state}`)}`,
        run: () => {
          ui.view = 'board';
          ui.project = visible.some((p) => p.name === c.project) ? c.project : ALL_PROJECT;
          if (c.state === 'done' && (!c.look || c.seen_at)) ui.doneOpen = true;
          ui.collapsedYou.delete(cardId(c));
          ui.openCards.add(cardId(c));
          remember('wb-tab', 'board');
          remember('wb-project', ui.project);
          render();
          document.querySelector(`[data-card="${CSS.escape(cardId(c))}"]`)?.scrollIntoView?.({ block: 'nearest' });
        },
      });
    }
  }
  const actions = [
    [t('newTaskBtn'), 'new task', () => openComposer()],
    [t('tabQuestions'), 'inbox questions tasks', () => selectView('questions')],
    [t('tabAgents'), 'agents', () => selectView('agents')],
    [t('tabActivity'), 'activity audit', () => selectView('activity')],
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
    list.replaceChildren(h('p', { class: 'muted', text: t('cmdkEmpty') }));
    return;
  }
  const nodes = [];
  let lastGroup = null;
  cmdkItems.forEach((item, idx) => {
    if (item.group !== lastGroup) {
      lastGroup = item.group;
      nodes.push(h('div', { class: 'cmdk-group', text: item.group }));
    }
    nodes.push(h('button', {
      type: 'button',
      role: 'option',
      class: idx === cmdkActive ? 'cmdk-item is-active' : 'cmdk-item',
      onclick: () => {
        closeCmdk();
        item.run();
      },
    },
    h('span', { class: 'cmdk-item-title', text: item.title }),
    item.sub ? h('span', { class: 'cmdk-item-sub', text: item.sub }) : null));
  });
  list.replaceChildren(...nodes);
}

function openCmdk() {
  if (!ui.data) return;
  const dlg = $('cmdk-dialog');
  $('cmdk-input').value = '';
  cmdkActive = 0;
  renderCmdkList();
  if (typeof dlg.showModal === 'function') {
    if (!dlg.open) dlg.showModal();
  } else {
    dlg.setAttribute('open', '');
  }
  $('cmdk-input').focus();
}

function closeCmdk() {
  const dlg = $('cmdk-dialog');
  if (typeof dlg.close === 'function') {
    if (dlg.open) dlg.close();
  } else {
    dlg.removeAttribute('open');
  }
}

$('cmdk-side').addEventListener('click', openCmdk);
$('cmdk-top').addEventListener('click', openCmdk);
$('cmdk-close').addEventListener('click', closeCmdk);
$('cmdk-input').addEventListener('input', () => {
  cmdkActive = 0;
  renderCmdkList();
});
$('cmdk-input').addEventListener('keydown', (ev) => {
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
      closeCmdk();
      chosen.run();
    }
  }
});

// Shortcuts Sheet
function openShortcuts() {
  const rows = [
    ['⌘K / Ctrl+K', t('scCmdk')],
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

$('shortcuts-side').addEventListener('click', openShortcuts);
$('shortcuts-close').addEventListener('click', closeShortcuts);

$('side-fold').addEventListener('click', toggleSidebar);
$('side-rail').addEventListener('click', toggleSidebar);
$('pv-close').addEventListener('click', closePreview);
$('pv-scrim').addEventListener('click', closePreview);
document.addEventListener('keydown', (ev) => {
  if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === 'k') {
    if (!ui.data) return;
    ev.preventDefault();
    if ($('cmdk-dialog').open) closeCmdk();
    else openCmdk();
    return;
  }
  if (ev.key === 'Escape') {
    if (!$('pv-drawer').hidden) { closePreview(); return; }
    if (!$('compose-panel').hidden) { closeComposer(false); return; }
    return;
  }
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || document.activeElement?.isContentEditable) return;
  if ($('projects-dialog').open || $('cmdk-dialog').open || $('shortcuts-dialog').open) return;
  if (!ui.data || ev.metaKey || ev.ctrlKey || ev.altKey) return;
  if (ev.key === '?') {
    ev.preventDefault();
    openShortcuts();
  } else if (ev.key.toLowerCase() === 'n') {
    ev.preventDefault();
    openComposer();
  } else if (ev.key.toLowerCase() === 'r') {
    ev.preventDefault();
    load({ preservePages: true, forceRender: true });
  } else if (ev.key.toLowerCase() === 't') {
    ev.preventDefault();
    cycleTheme();
  }
});

await signInFromLink();
await load({ forceRender: true });
if (ui.view === 'activity' && ui.data) loadAudit();
setInterval(() => {
  if (document.visibilityState === 'visible' && ui.data && !loadingMoreTasks) load({ preservePages: true });
}, 10_000);
