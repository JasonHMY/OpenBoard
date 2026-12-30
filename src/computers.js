// One computer per reporting agent. Only the owner snapshot includes the small current reading.
import { accessOf } from './access.js';
import { Revoked } from './actions.js';
import { AGENT_ID } from './agents.js';
import { tx } from './db.js';
import { HttpError } from './http.js';
import { containsBoardSecret } from './secrets.js';

const DAY = 86400;
const bad = () => new HttpError(400, { error: 'invalid_input' });
const missing = () => new HttpError(404, { error: 'not_found' });
const validId = (id) => typeof id === 'string' && id.length >= 2 && id.length <= 48 && AGENT_ID.test(id);
const recent = (history, now) => (history?.points ?? []).filter(p => p.at > now - DAY);

export async function saveComputer(pool, id, body, adminKey, now = Math.floor(Date.now() / 1000)) {
  const { name, at, cpu, memory, disk } = body ?? {};
  if (!Number.isSafeInteger(at) || at < now - 300 || at > now + 60
    || ![cpu, memory, disk].every(v => typeof v === 'number' && Number.isInteger(v * 10) && v >= 0 && v <= 100)
    || Object.keys(body).some(k => !['name', 'at', 'cpu', 'memory', 'disk'].includes(k))
    || (name !== undefined && (typeof name !== 'string' || !name.trim() || [...name].length > 48
      || /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069]/u.test(name) || containsBoardSecret(name, adminKey)))) throw bad();
  return tx(pool, async c => {
    const { rows: [agent] } = await c.query(
      'select revoked_at, permissions, computer, computer_history from agents where id = $1 for update', [id]);
    if (!agent || agent.revoked_at) throw new Revoked('agent revoked');
    const prev = agent.computer;
    const { write } = accessOf(agent.permissions);
    if (prev?.removed || !(write.on || write.partial)) throw new HttpError(403, { error: 'permission_denied' });
    if (prev && now - prev.received < 30) throw new HttpError(429, { error: 'rate_limited' }, { 'retry-after': String(30 - now + prev.received) });
    if (prev && at <= prev.at) throw bad();
    let slot = prev?.slot;
    if (!slot) {
      // Serialize only enrollment, including simultaneous first reports on an empty board.
      await c.query('select id from board_meta where id = 1 for update');
      const { rows } = await c.query('select computer from agents where revoked_at is null and computer is not null');
      const used = new Set(rows.map(r => r.computer.slot));
      slot = 1;
      while (used.has(slot)) slot++;
      if (slot > 16) throw new HttpError(409, { error: 'computer_limit' });
    }
    const point = { at, cpu, memory, disk };
    const current = { ...point, slot, name: name?.trim() ?? 'Computer ' + slot, received: now };
    const points = recent(agent.computer_history, now);
    if (!points.length || at - points.at(-1).at >= 300) points.push(point);
    await c.query('update agents set computer = $2, computer_history = $3 where id = $1',
      [id, current, { points: points.slice(-288) }]);
    return { ok: true };
  });
}

export async function computerHistory(pool, id, now = Math.floor(Date.now() / 1000)) {
  if (!validId(id)) throw bad();
  const { rows: [row] } = await pool.query(
    'select computer, computer_history from agents where id = $1 and revoked_at is null', [id]);
  if (!row?.computer?.slot) throw missing();
  return { points: recent(row.computer_history, now) };
}

// Expire history even after reporting stops. The last reading stays visibly dated until removed.
export async function pruneComputers(pool, now = Math.floor(Date.now() / 1000)) {
  const { rows } = await pool.query('select id, computer_history from agents where computer_history is not null');
  for (const row of rows) {
    if (row.computer_history?.points?.[0]?.at > now - DAY) continue;
    await tx(pool, async c => {
      const { rows: [locked] } = await c.query('select computer_history from agents where id = $1 for update', [row.id]);
      const points = recent(locked?.computer_history, now);
      await c.query('update agents set computer_history = $2 where id = $1', [row.id, points.length ? { points } : null]);
    });
  }
}

export async function setComputerRemoved(pool, body) {
  const { id, removed } = body ?? {};
  if (!validId(id) || typeof removed !== 'boolean' || Object.keys(body).length !== 2) throw bad();
  return tx(pool, async c => {
    const { rows: [row] } = await c.query('select computer from agents where id = $1 and revoked_at is null for update', [id]);
    if (!row?.computer) throw missing();
    if (removed || row.computer.removed) {
      await c.query('update agents set computer = $2, computer_history = null where id = $1', [id, removed ? { removed } : null]);
    }
    return { ok: true };
  });
}
