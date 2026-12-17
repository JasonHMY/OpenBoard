// Safe PostgreSQL bigint ID parsing and wire formatting (never rounds IDs above Number.MAX_SAFE_INTEGER).

export const PG_BIGINT_MAX = 9223372036854775807n;
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const DECIMAL_RE = /^(?:0|[1-9]\d{0,18})$/;

export function parsePgBigInt(value, { allowZero = false } = {}) {
  let raw;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) return null;
    raw = String(value);
  } else if (typeof value === 'string') {
    if (!DECIMAL_RE.test(value)) return null;
    raw = value;
  } else {
    return null;
  }
  const n = BigInt(raw);
  if (n > PG_BIGINT_MAX) return null;
  if (allowZero ? n < 0n : n < 1n) return null;
  return n.toString();
}

export function formatWireId(value) {
  if (value === null || value === undefined) return null;
  const s = String(value);
  const n = BigInt(s);
  return n <= MAX_SAFE ? Number(n) : s;
}

export function formatWireIdStr(value) {
  if (value === null || value === undefined) return null;
  return String(value);
}
