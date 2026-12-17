import { STRINGS } from './i18n.js';

// The owner page. Everything agents wrote is inserted as text, never as HTML.
const STATES = ['you', 'doing', 'queued', 'waiting', 'todo', 'stopped', 'done'];
const ui = { lang: 'en', tab: 'board', project: null, data: null, extraTasks: [], audit: [], auditDone: false, error: null };
try {
  const saved = localStorage.getItem('wb-lang');
  if (saved && STRINGS[saved]) ui.lang = saved;
  const tab = localStorage.getItem('wb-tab');
  if (tab) ui.tab = tab;
} catch { /* storage may be blocked; defaults are fine */ }

const t = (key) => STRINGS[ui.lang][key] ?? STRINGS.en[key] ?? key;
const $ = (id) => document.getElementById(id);

function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'text') el.textContent = v;
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

function when(value) {
  if (!value) return t('never');
  const tz = ui.data?.tz || 'UTC';
  try {
    return new Intl.DateTimeFormat(ui.lang === 'zh' ? 'zh-CN' : 'en-GB', { timeZone: tz, dateStyle: 'medium', timeStyle: 'short' })
      .format(new Date(value));
  } catch {
    return new Date(value).toISOString();
  }
}

// The owner session lives in this origin's storage (host and port), never in a cookie.
let session = null;
try {
  session = localStorage.getItem('wb-session');
} catch { /* storage blocked: sign in again on each visit */ }

function keepSession(value) {
  session = value;
  try {
    if (value) localStorage.setItem('wb-session', value);
    else localStorage.removeItem('wb-session');
  } catch { /* not persisted */ }
}

async function api(path, body) {
  const headers = session ? { authorization: `Bearer ${session}` } : {};
  const res = await fetch(path, body === undefined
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
  $('main').replaceChildren(h('div', { class: 'panel' }, t('signingIn')));
  const { status, data } = await api('/owner/login', { token });
  if (status === 200 && data.session) keepSession(data.session);
  else ui.error = t(data.error) || t('link_invalid');
}

async function load() {
  if (!session) {
    ui.data = null;
    render();
    return;
  }
  const { status, data } = await api('/owner/state');
  if (status === 401) {
    keepSession(null);
    ui.data = null;
  } else if (status === 200) {
    ui.data = data;
    ui.extraTasks = [];
    if (!ui.project || !data.projects.some((p) => p.name === ui.project)) ui.project = data.projects[0]?.name ?? null;
  } else {
    ui.error = t('loadFailed');
  }
  render();
}

async function loadMoreTasks() {
  if (!ui.data?.has_more_open_tasks) return;
  const after = ui.data.open_tasks_next_after;
  const { status, data } = await api(`/owner/state?tasks_after=${encodeURIComponent(after)}`);
  if (status !== 200) return;
  ui.extraTasks = ui.extraTasks.concat(data.open_tasks ?? []);
  ui.data.has_more_open_tasks = data.has_more_open_tasks;
  ui.data.open_tasks_next_after = data.open_tasks_next_after;
  render();
}

async function loadAudit(more = false) {
  const before = more && ui.audit.length ? `&before=${ui.audit[ui.audit.length - 1].id}` : '';
  const { status, data } = await api(`/owner/audit?limit=100${before}`);
  if (status !== 200) return;
  ui.audit = more ? ui.audit.concat(data.entries) : data.entries;
  ui.auditDone = data.entries.length < 100;
  render();
}

function render() {
  document.documentElement.lang = ui.lang;
  document.title = t('title');
  $('title').textContent = t('title');
  $('lang').textContent = t('language');
  $('logout').textContent = t('logout');
  const signedIn = Boolean(ui.data);
  $('logout').hidden = !signedIn;
  $('tabs').hidden = !signedIn;
  if (!signedIn) {
    $('main').replaceChildren(h('div', { class: 'panel' },
      h('h2', { text: t('signInTitle') }),
      ui.error ? h('p', { class: 'error', text: ui.error }) : null,
      h('p', { class: 'muted', text: t('signInBody') })));
    return;
  }
  const open = ui.data.questions.length + (ui.data.open_tasks_total ?? 0);
  $('tabs').replaceChildren(...[
    ['board', t('tabBoard')],
    ['questions', open ? `${t('tabQuestions')} (${open})` : t('tabQuestions')],
    ['agents', t('tabAgents')],
    ['activity', t('tabActivity')],
  ].map(([id, label]) => h('button', {
    type: 'button',
    'aria-selected': ui.tab === id ? 'true' : 'false',
    onclick: () => { ui.tab = id; remember('wb-tab', id); if (id === 'activity') loadAudit(); render(); },
  }, label)));
  const view = { board: boardView, questions: questionsView, agents: agentsView, activity: activityView }[ui.tab] ?? boardView;
  $('main').replaceChildren(view());
}

function agentName(id) {
  if (!id) return t('holderOwner');
  const a = ui.data.agents.find((x) => x.id === id);
  if (!a) return id;
  return a.revoked_at ? `${a.label} ${t('revokedMark')}` : a.label;
}

function actorName(actor) {
  return actor?.startsWith('agent:') ? agentName(actor.slice(6)) : actor;
}

function boardView() {
  const d = ui.data;
  if (!d.projects.length) return h('div', { class: 'panel muted', text: t('noProjects') });
  const chips = h('div', { class: 'chips' }, d.projects.map((p) => h('button', {
    type: 'button',
    'aria-pressed': p.name === ui.project ? 'true' : 'false',
    onclick: () => { ui.project = p.name; render(); },
  }, p.name)));
  const cards = d.cards.filter((c) => c.project === ui.project);
  const columns = h('div', { class: 'columns' }, STATES.map((s) => {
    const list = cards.filter((c) => c.state === s);
    return h('section', { class: 'column' },
      h('h2', {}, `${t(`state_${s}`)} · ${list.length}`),
      list.length ? list.map(cardView) : h('p', { class: 'muted', text: t('noCards') }));
  }));
  return h('div', {}, chips, columns);
}

function cardView(c) {
  return h('details', { class: 'card' },
    h('summary', {}, c.title),
    h('div', { class: 'meta' }, `${c.key} · ${t('version')}${c.version} · ${t('holder')} ${agentName(c.holder)}`),
    h('div', { class: 'meta' }, `${t('updated')} ${when(c.updated_at)} ${t('by')} ${actorName(c.updated_by)}`),
    c.body ? h('pre', {}, c.body) : null);
}

function questionsView() {
  const d = ui.data;
  const tasks = (d.open_tasks ?? []).concat(ui.extraTasks);
  const open = h('div', { class: 'panel' }, h('h2', { text: t('openQuestions') }),
    d.questions.length ? d.questions.map(openQuestion) : h('p', { class: 'muted', text: t('noQuestions') }));
  const taskPanel = h('div', { class: 'panel' },
    h('h2', { text: `${t('openTasks')} (${d.open_tasks_total ?? tasks.length})` }),
    tasks.length ? tasks.map(openTaskRow) : h('p', { class: 'muted', text: t('noTasks') }),
    d.has_more_open_tasks ? h('p', {}, h('button', { type: 'button', class: 'ghost', onclick: loadMoreTasks }, t('loadMore'))) : null);
  const done = h('div', { class: 'panel' }, h('h2', { text: t('answeredQuestions') }),
    d.answered.length ? d.answered.map(answeredQuestion) : h('p', { class: 'muted', text: t('noAnswered') }));
  return h('div', {}, open, taskPanel, done);
}

function openTaskRow(task) {
  const status = h('span', { class: 'muted' });
  const cancel = async () => {
    const { status: code, data } = await api('/owner/task/withdraw', { task_id: task.id_str });
    status.textContent = code === 200 ? t('taskCancelled') : (data.message || data.error || String(code));
    if (code === 200) load();
  };
  const retry = async () => {
    const claimed = task.status === 'claimed';
    if (claimed && !window.confirm(t('taskRetryClaimedWarn'))) return;
    const { status: code, data } = await api('/owner/task/retry', { task_id: task.id_str, force_claimed: claimed });
    status.textContent = code === 200 ? t('taskRetried') : (data.message || data.error || String(code));
    if (code === 200) load();
  };
  return h('div', { class: 'q' },
    h('div', { class: 'meta' }, `${agentName(task.agent_id)} · ${task.project}${task.key ? ` · ${t('about')} ${task.key}` : ''} · ${when(task.created_at)}`),
    h('div', { class: 'body' }, task.body),
    h('div', { class: 'meta' },
      h('span', { class: task.status === 'failed' || task.status === 'returned' || task.status === 'checking' ? 'badge warn' : 'badge', text: task.status }),
      ' ',
      h('button', { type: 'button', class: 'ghost', onclick: cancel }, t('taskCancel')),
      ' ',
      h('button', { type: 'button', class: 'ghost', onclick: retry }, t('taskRetry')),
      ' ',
      status));
}

function questionMeta(q) {
  return h('div', { class: 'meta' },
    `${agentName(q.agent_id)} · ${q.project}${q.key ? ` · ${t('about')} ${q.key}` : ''} · ${when(q.created_at)}`);
}

function openQuestion(q) {
  const box = h('textarea', { placeholder: t('replyPlaceholder'), maxlength: 4000 });
  const status = h('span', { class: 'muted' });
  const reply = async (payload) => {
    const { status: code, data } = await api('/owner/reply', { question_id: q.id, ...payload });
    status.textContent = code === 200 ? t('sent') : (data.message || data.error || String(code));
    if (code === 200) load();
  };
  return h('div', { class: 'q' }, questionMeta(q), h('div', { class: 'body' }, q.body),
    h('form', { onsubmit: (e) => { e.preventDefault(); if (box.value.trim()) reply({ text: box.value }); } },
      (q.options ?? []).map((o) => h('button', { type: 'button', class: 'ghost', onclick: () => reply({ option: o }) }, o)),
      box, h('button', { type: 'submit', class: 'primary' }, t('send')), status));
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

function answeredQuestion(q) {
  return h('div', { class: 'q' }, questionMeta(q), h('div', { class: 'body' }, q.body),
    q.reply_id ? h('div', { class: 'reply' }, q.reply) : null,
    h('div', { class: 'meta' }, receiptBadge(q)));
}

function agentsView() {
  const d = ui.data;
  if (!d.agents.length) return h('div', { class: 'panel muted', text: t('noAgents') });
  return h('div', { class: 'panel table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, [t('agentId'), t('agentLabel'), t('agentKind'), t('agentChannel'), t('agentStatus'), t('agentLastSeen')].map((x) => h('th', {}, x)))),
    h('tbody', {}, d.agents.map((a) => h('tr', {},
      h('td', {}, a.id), h('td', {}, a.label), h('td', {}, a.kind),
      h('td', {}, a.channel === 'pull' ? t('channelPull') : a.channel),
      h('td', {}, h('span', { class: a.revoked_at ? 'badge warn' : 'badge ok', text: a.revoked_at ? `${t('revoked')} ${when(a.revoked_at)}` : t('active') })),
      h('td', {}, when(a.last_seen_at)))))));
}

function activityView() {
  if (!ui.audit.length) return h('div', { class: 'panel muted', text: t('noActivity') });
  return h('div', { class: 'panel table-wrap' }, h('table', {},
    h('thead', {}, h('tr', {}, [t('when'), t('who'), t('what'), t('where'), t('details')].map((x) => h('th', {}, x)))),
    h('tbody', {}, ui.audit.map((e) => h('tr', {},
      h('td', {}, when(e.at)), h('td', {}, actorName(e.actor)), h('td', {}, e.action),
      h('td', {}, [e.project, e.target].filter(Boolean).join(' · ')),
      h('td', { class: 'detail' }, summary(e.detail)))))),
    ui.auditDone ? null : h('p', {}, h('button', { type: 'button', class: 'ghost', onclick: () => loadAudit(true) }, t('loadMore'))));
}

function summary(detail) {
  if (!detail || typeof detail !== 'object') return '';
  const text = Object.entries(detail).filter(([, v]) => v !== null && v !== undefined)
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`).join(' · ');
  return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

function remember(key, value) {
  try { localStorage.setItem(key, value); } catch { /* not persisted */ }
}

$('lang').addEventListener('click', () => {
  ui.lang = ui.lang === 'en' ? 'zh' : 'en';
  remember('wb-lang', ui.lang);
  render();
});
$('logout').addEventListener('click', async () => {
  await api('/owner/logout', {});
  keepSession(null);
  ui.data = null;
  render();
});

await signInFromLink();
await load();
if (ui.tab === 'activity') loadAudit();
setInterval(() => { if (document.visibilityState === 'visible' && ui.data) load(); }, 10_000);
