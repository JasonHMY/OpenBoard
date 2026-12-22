// Model speed: each agent sends hourly sums from its own session logs (`board speed`), and the page
// averages them over a day, a week or a month. Only numbers and model names are stored.
import { Revoked } from './actions.js';
import { tx } from './db.js';
import { HttpError } from './http.js';
import { MODEL_NAME, timeable } from './speed-collect.js';

const DAY_S = 86_400;
const PERIODS = { day: 24, week: 7 * 24, month: 30 * 24 }; // hours
const KEPT_DAYS = 32;
const MAX_DAYS = 40; // days in one upload
const MAX_ROWS = 2000; // rows of one day

const utcDay = (seconds) => new Date(seconds * 1000).toISOString().slice(0, 10);
const bad = (message) => new HttpError(400, { error: 'invalid_input', message });
const count = (n) => Number.isSafeInteger(n) && n >= 0;

// A row is [epochHour, model, replies, samples, tokens, ms]: `samples` of the `replies` were timed, and
// `tokens` in `ms` are theirs alone.
function goodRow(row, day) {
  if (!Array.isArray(row) || row.length !== 6) return false;
  const [hour, model, replies, samples, tokens, ms] = row;
  return count(hour) && utcDay(hour * 3600) === day
    && typeof model === 'string' && MODEL_NAME.test(model)
    && count(replies) && count(samples) && count(tokens) && count(ms) && samples <= replies
    && (samples ? timeable(samples, tokens, ms) : !tokens && !ms);
}

function uploadedDays(body) {
  const keys = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o).sort().join() : null);
  if (keys(body) !== 'days' || !Array.isArray(body.days) || body.days.length > MAX_DAYS
    || body.days.some((d) => keys(d) !== 'day,rows' || !/^\d{4}-\d\d-\d\d$/.test(d.day) || !Array.isArray(d.rows))) {
    throw bad(`send {"days": [{"day": "YYYY-MM-DD", "rows": [...]}]} with at most ${MAX_DAYS} days`);
  }
  return body.days;
}

// Replaces every day sent, whole. A bad row drops alone; a day with nothing usable keeps what is stored.
export async function saveModelSpeed(pool, agentId, body, now = Date.now()) {
  const sent = uploadedDays(body);
  const seconds = Math.floor(now / 1000);
  const [oldest, newest] = [utcDay(seconds - KEPT_DAYS * DAY_S), utcDay(seconds + DAY_S)];
  return tx(pool, async (c) => {
    const { rows } = await c.query('select revoked_at, model_speed from agents where id = $1 for update', [agentId]);
    if (!rows[0] || rows[0].revoked_at) throw new Revoked('agent revoked');
    const days = rows[0].model_speed?.days ?? {};
    const lastDay = Object.keys(days).sort().pop() ?? null;
    let accepted = 0;
    let rejected = 0;
    for (const { day, rows: list } of sent) {
      const good = day >= oldest && day <= newest ? list.slice(0, MAX_ROWS).filter((row) => goodRow(row, day)) : [];
      rejected += list.length - good.length;
      if (day < oldest || day > newest || (list.length && !good.length)) continue;
      if (good.length) days[day] = good;
      else delete days[day];
      accepted += 1;
    }
    for (const day of Object.keys(days)) if (day < oldest) delete days[day];
    if (accepted) await c.query('update agents set model_speed = $2 where id = $1', [agentId, { at: seconds, days }]);
    return { ok: true, accepted_days: accepted, rejected_rows: rejected, last_day: lastDay };
  });
}

// One name for one model, whatever a client called it: provider path, date stamp, window and effort level
// say nothing about which model it is. "-max" stays: it is part of real model names.
export function modelName(raw) {
  let s = String(raw).toLowerCase().split('/').pop().replace(/\s+/g, '-')
    .replace(/^(?:[a-z-]+\.)?anthropic\./, '').replace(/-v\d+:\d+$/, '');
  for (let before = ''; before !== s;) {
    before = s;
    s = s.replace(/(.)(?:\[[^\]]*\]|-?\([^)]*\)|[-@]20\d{6}|[-@]20\d\d-\d\d-\d\d)$/, '$1');
    if (/\d.*-(?:minimal|low|medium|high|xhigh)$/.test(s)) s = s.replace(/-(?:minimal|low|medium|high|xhigh)$/, '');
  }
  return s.replace(/(?<=^|-)(\d{1,2})-(\d{1,2})(?=-|$)/g, '$1.$2') // claude-opus-4-5 is 4.5
    .split(/[-:]/).map((part) => (/^(?:gpt|glm|oss)$/.test(part) ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1)))
    .join(' ').replace(/^GPT (?=\d)/, 'GPT-') || String(raw);
}

// Tokens over time, never an average of averages: hours, agents and computers all add up first.
export async function readModelSpeed(pool, now = Date.now()) {
  const { rows } = await pool.query('select model_speed from agents where revoked_at is null and model_speed is not null');
  const hour = Math.floor(now / 3_600_000);
  const sums = Object.fromEntries(Object.keys(PERIODS).map((period) => [period, new Map()]));
  const used = new Set();
  let at = 0;
  for (const { model_speed: stored } of rows) {
    at = Math.max(at, stored.at);
    for (const [start, model, replies, , tokens, ms] of Object.values(stored.days).flat()) {
      if (!replies || start <= hour - PERIODS.month) continue;
      const name = modelName(model);
      used.add(name);
      for (const [period, hours] of Object.entries(PERIODS)) {
        if (start <= hour - hours) continue;
        const sum = sums[period].get(name) ?? [0, 0];
        sums[period].set(name, [sum[0] + tokens, sum[1] + ms]);
      }
    }
  }
  const list = (period) => [...used].map((name) => {
    const [tokens, ms] = sums[period].get(name) ?? [0, 0];
    return { name, speed: ms ? Math.round(tokens / ms * 10_000) / 10 : null };
  }).sort((a, b) => (b.speed ?? -1) - (a.speed ?? -1) || (a.name < b.name ? -1 : 1));
  return {
    at: at ? new Date(at * 1000).toISOString() : null,
    periods: Object.fromEntries(Object.keys(PERIODS).map((period) => [period, list(period)])),
  };
}
