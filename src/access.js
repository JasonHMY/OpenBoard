// An agent's two switches, read and write, on top of its stored permissions. `actions` is the permanent list; `until`
// holds the switches that are on for a limited time. Their actions stay out of the permanent list, so a server that
// does not know `until` sees them as off.

// Every action belongs to exactly one switch.
export const SWITCHES = Object.freeze({
  read: Object.freeze(['list_projects', 'list_cards', 'search_cards', 'read_card', 'list_todos']),
  write: Object.freeze(['write_card', 'ask_owner', 'fetch_replies', 'ack_replies', 'add_todo', 'edit_todo', 'complete_todo']),
});

const ALL = Object.freeze(Object.values(SWITCHES).flat());

export const switchOf = (action) => Object.keys(SWITCHES).find((name) => SWITCHES[name].includes(action));

export function allows(rule, value) {
  if (rule === '*') return true;
  return Array.isArray(rule) && rule.includes(value);
}

// Actions added later, for lists made before them: whoever may do the first may do these too. Search is a way of
// listing. A to-do carries text like a card's body, so it is read by who reads cards and written by who writes them.
const COMES_WITH = Object.freeze({
  list_cards: ['search_cards'],
  read_card: ['list_todos'],
  write_card: ['add_todo', 'edit_todo', 'complete_todo'],
});

function permanentActions(p) {
  if (p?.actions === '*') return ALL;
  const list = Array.isArray(p?.actions) ? p.actions : [];
  const more = Object.entries(COMES_WITH).flatMap(([first, rest]) => (list.includes(first) ? rest : []));
  return [...list, ...more.filter((action) => !list.includes(action))];
}

function liveUntil(p, name, now) {
  const until = p?.until?.[name];
  return until && Date.parse(until) > now ? until : null;
}

// What the agent may do right now.
export function effectivePermissions(p, now = Date.now()) {
  if (!p) return p;
  if (p.actions === '*') return { v: 1, projects: p.projects, actions: '*' };
  const actions = new Set(permanentActions(p));
  for (const [name, list] of Object.entries(SWITCHES)) {
    if (liveUntil(p, name, now)) list.forEach((a) => actions.add(a));
  }
  return { v: 1, projects: p.projects, actions: [...actions] };
}

// What one switch holds: its permanently allowed actions and, when it is on for a limited time, until when.
export function switchState(p, name, now = Date.now()) {
  const permanent = new Set(permanentActions(p));
  return { actions: SWITCHES[name].filter((a) => permanent.has(a)), until: liveUntil(p, name, now) };
}

// How a state reads: on (everything it covers is allowed), partial (a hand-picked part of it), or off.
export function describeSwitch(name, { actions, until }) {
  const on = Boolean(until) || actions.length === SWITCHES[name].length;
  return { on, partial: !on && actions.length > 0, until: until ?? null };
}

export function accessOf(p, now = Date.now()) {
  return Object.fromEntries(Object.keys(SWITCHES).map((name) => {
    const shown = describeSwitch(name, switchState(p, name, now));
    const ended = p?.until?.[name];
    return [name, { ...shown, expired_at: !shown.on && ended && Date.parse(ended) <= now ? ended : null }];
  }));
}

// The stored permissions with one switch put into `state`. Other switches and the project list are kept.
export function withSwitch(p, name, state) {
  const own = new Set(SWITCHES[name]);
  const permanent = new Set([...permanentActions(p).filter((a) => !own.has(a)), ...state.actions]);
  const until = { ...p.until };
  delete until[name];
  if (state.until) until[name] = state.until;
  const timed = Object.keys(until).length > 0;
  const extra = [...permanent].filter((a) => !ALL.includes(a));
  const actions = !timed && ALL.every((a) => permanent.has(a)) ? '*' : [...ALL.filter((a) => permanent.has(a)), ...extra];
  return { v: 1, projects: p.projects, actions, ...(timed ? { until } : {}) };
}
