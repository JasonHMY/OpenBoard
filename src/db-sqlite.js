import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Node 24 built-in SQLite adapter with PostgreSQL-compatible pool/tx/connect semantics:
// - Separate read-only WAL handle for non-tx SELECT queries (prevents dirty reads during async tx()).
// - Async FIFO write mutex serializing tx(), standalone writes, and pool.connect() transactions.
// - Declared-type row normalization via stmt.columns() + setReadBigInts(true) for full 64-bit IDs.
// - Custom deterministic regexp(), greatest(), and transaction-pinned now() functions.

const BIGINT_ID_TABLES = new Set(['projects', 'cards', 'messages', 'audit', 'todos']);
const SAFE_MIN = BigInt(-Number.MAX_SAFE_INTEGER);
const SAFE_MAX = BigInt(Number.MAX_SAFE_INTEGER);

export function parseSqliteUrl(databaseUrl) {
  if (typeof databaseUrl !== 'string' || !databaseUrl.startsWith('sqlite:')) {
    throw new Error('DATABASE_URL must start with sqlite:');
  }
  const rest = databaseUrl.slice('sqlite:'.length);
  if (!rest || rest.includes('\u0000')) {
    throw new Error('sqlite DATABASE_URL is empty or contains NUL bytes');
  }
  if (rest === ':memory:') return ':memory:';
  // Raw prefix slicing (never WHATWG URL) preserves spaces, #, ?, and % in file paths.
  const filePath = rest.startsWith('///') ? rest.slice(2) : rest;
  if (!path.isAbsolute(filePath)) {
    throw new Error('sqlite DATABASE_URL must use an absolute file path (or sqlite::memory:)');
  }
  const parts = filePath.split('/');
  if (parts.includes('..')) {
    throw new Error('sqlite DATABASE_URL must not contain ".." path segments');
  }
  return filePath;
}

function checkPrivateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const st = fs.lstatSync(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error(`SQLite directory must be a real directory (not a symlink): ${dir}`);
  }
  if (typeof process.getuid === 'function' && st.uid !== process.getuid()) {
    throw new Error(`SQLite directory must be owned by the current user: ${dir}`);
  }
  if ((st.mode & 0o077) !== 0) {
    throw new Error(`SQLite directory ${dir} must have private permissions (run: chmod 700 ${dir})`);
  }
}

function preparePrivateFile(filePath) {
  const dir = path.dirname(filePath);
  checkPrivateDir(dir);
  const nofollow = fs.constants.O_NOFOLLOW || 0;
  try {
    // Atomically pre-create with 0600 so SQLite -wal and -shm sidecars inherit 0600 permissions.
    const fd = fs.openSync(filePath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_RDWR | nofollow, 0o600);
    fs.closeSync(fd);
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    const st = fs.lstatSync(filePath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error(`SQLite database path must be a regular file (not a symlink): ${filePath}`);
    }
    if (typeof process.getuid === 'function' && st.uid !== process.getuid()) {
      throw new Error(`SQLite database file must be owned by the current user: ${filePath}`);
    }
    if ((st.mode & 0o077) !== 0) {
      fs.chmodSync(filePath, 0o600);
    }
  }
  for (const suffix of ['-wal', '-shm']) {
    const side = `${filePath}${suffix}`;
    try {
      const sst = fs.lstatSync(side);
      if (sst.isSymbolicLink() || !sst.isFile()) {
        throw new Error(`SQLite sidecar path must be a regular file (not a symlink): ${side}`);
      }
      if ((sst.mode & 0o077) !== 0) fs.chmodSync(side, 0o600);
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
  }
}

export function probeSqliteCapabilities(db) {
  const verRow = db.prepare('select sqlite_version() as v').get();
  const ver = String(verRow?.v || '0.0.0');
  const [maj, min] = ver.split('.').map(Number);
  if (!Number.isFinite(maj) || maj < 3 || (maj === 3 && min < 35)) {
    throw new Error(`OpenBoard requires SQLite >= 3.35.0 for RETURNING support; found ${ver}`);
  }
  const st = db.prepare('select 1 as x');
  if (typeof st.setReadBigInts !== 'function' || typeof st.columns !== 'function') {
    throw new Error('This Node.js build lacks StatementSync.setReadBigInts() or columns() required by OpenBoard');
  }
  return ver;
}

export function registerSqliteFunctions(db, getNow) {
  db.function('now', () => getNow());
  db.function('greatest', { deterministic: true }, (a, b) => {
    if (a === null || a === undefined) return b ?? null;
    if (b === null || b === undefined) return a;
    return a >= b ? a : b;
  });
  db.function('regexp', { deterministic: true }, (pattern, value) => {
    if (pattern === null || pattern === undefined || value === null || value === undefined) return 0;
    return new RegExp(String(pattern)).test(String(value)) ? 1 : 0;
  });
}

// Quote-aware single-statement SQL normalizer:
// - Rejects multi-statement SQL so prepare() never silently truncates trailing statements.
// - Strips only PG row-lock clauses (for update|share [of <alias>]) outside string literals.
// - Rewrites positional $N -> ?N outside string literals.
// - Fails closed if PG-only tokens (::, make_interval, pg_, any() remain outside string literals.
export function pgToSqliteSql(sql) {
  const segments = [];
  let i = 0;
  const n = sql.length;
  let buf = '';
  while (i < n) {
    const ch = sql[i];
    if (ch === "'") {
      if (buf) { segments.push({ code: true, text: buf }); buf = ''; }
      let lit = "'";
      i += 1;
      while (i < n) {
        const c = sql[i];
        lit += c;
        i += 1;
        if (c === "'") {
          if (i < n && sql[i] === "'") { lit += "'"; i += 1; }
          else break;
        }
      }
      segments.push({ code: false, text: lit });
      continue;
    }
    if (ch === '-' && sql[i + 1] === '-') {
      if (buf) { segments.push({ code: true, text: buf }); buf = ''; }
      let cmt = '--';
      i += 2;
      while (i < n && sql[i] !== '\n') { cmt += sql[i]; i += 1; }
      segments.push({ code: false, text: cmt });
      continue;
    }
    buf += ch;
    i += 1;
  }
  if (buf) segments.push({ code: true, text: buf });

  // Strip a single optional trailing semicolon in the final code segment, then reject any remaining ';'.
  let trailingStripped = false;
  for (let k = segments.length - 1; k >= 0; k -= 1) {
    if (!segments[k].code) continue;
    if (!trailingStripped) {
      segments[k].text = segments[k].text.replace(/;\s*$/, '');
      trailingStripped = true;
    }
    if (segments[k].text.includes(';')) {
      throw new Error('SQLite query adapter refuses multi-statement SQL');
    }
  }

  let out = '';
  for (const seg of segments) {
    if (!seg.code) {
      out += seg.text;
      continue;
    }
    let code = seg.text;
    code = code.replace(/\bfor\s+(?:update|share)(?:\s+of\s+[a-z_][a-z0-9_]*)?\b/gi, '');
    code = code.replace(/\$([1-9]\d*)\b/g, '?$1');
    if (/::|\bmake_interval\s*\(|\bpg_[a-z0-9_]*\b|\bany\s*\(/i.test(code)) {
      throw new Error(`Unsupported PostgreSQL syntax in SQLite query: ${code.trim().slice(0, 120)}`);
    }
    out += code;
  }
  return out.trim();
}

function coerceBindValue(v) {
  if (v === undefined || v === null) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v === 'bigint' || typeof v === 'number' || typeof v === 'string') return v;
  if (v instanceof Date) return v.toISOString();
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return v;
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function toSafeNumber(val, name) {
  if (typeof val === 'bigint') {
    if (val < SAFE_MIN || val > SAFE_MAX) {
      throw new RangeError(`SQLite integer column "${name}" exceeds safe JS integer range`);
    }
    return Number(val);
  }
  return Number(val);
}

function normalizeRows(rawRows, cols) {
  const out = new Array(rawRows.length);
  for (let r = 0; r < rawRows.length; r += 1) {
    const src = rawRows[r];
    const row = {};
    for (let c = 0; c < cols.length; c += 1) {
      const col = cols[c];
      const name = col.name;
      const val = src[name];
      if (val === null || val === undefined) {
        row[name] = null;
        continue;
      }
      const decl = col.type ? col.type.toLowerCase() : null;
      const isBigIntCol = decl === 'bigint' || (col.column === 'id' && BIGINT_ID_TABLES.has(col.table));
      if (isBigIntCol) {
        row[name] = String(val);
      } else if (decl === 'boolean') {
        row[name] = val === true || val === 1 || val === 1n;
      } else if (decl === 'json' || decl === 'jsonb') {
        row[name] = typeof val === 'string' ? JSON.parse(val) : val;
      } else if (decl === 'integer' || decl === 'int' || decl === 'smallint') {
        row[name] = toSafeNumber(val, name);
      } else if (decl === null && typeof val === 'bigint') {
        row[name] = toSafeNumber(val, name);
      } else {
        row[name] = val;
      }
    }
    out[r] = row;
  }
  return out;
}

function returnsRows(sql) {
  return /^\s*(?:select|with|pragma)\b/i.test(sql) || /\breturning\b/i.test(sql);
}

function isReadOnlySelect(sql) {
  return /^\s*select\b/i.test(sql) && !/\b(?:insert|update|delete|replace)\b/i.test(sql);
}

function runStatement(db, rawSql, params = []) {
  const sql = pgToSqliteSql(rawSql);
  const stmt = db.prepare(sql);
  stmt.setReadBigInts(true);
  const bound = params.map(coerceBindValue);
  if (returnsRows(sql)) {
    const cols = stmt.columns();
    const rawRows = stmt.all(...bound);
    const rows = normalizeRows(rawRows, cols);
    return { rows, rowCount: rows.length };
  }
  const info = stmt.run(...bound);
  return { rows: [], rowCount: Number(info.changes ?? 0) };
}

export function checkpointSqliteDbForArchive(filePath) {
  const st = fs.lstatSync(filePath);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`SQLite database path is not a regular file: ${filePath}`);
  }
  const db = new DatabaseSync(filePath);
  try {
    registerSqliteFunctions(db, () => new Date().toISOString());
    db.exec('pragma busy_timeout = 2000;');
    const row = db.prepare('pragma wal_checkpoint(truncate)').get();
    const busy = Number(row?.busy ?? 0);
    return { ok: busy === 0 };
  } finally {
    db.close();
  }
}

export function openSqliteDbForHealthCheck(filePath) {
  const st = fs.lstatSync(filePath);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`SQLite database path is not a regular file: ${filePath}`);
  }
  const db = new DatabaseSync(filePath, { readOnly: true });
  try {
    probeSqliteCapabilities(db);
    registerSqliteFunctions(db, () => new Date().toISOString());
    db.exec('pragma busy_timeout = 2000;');
    const check = db.prepare('pragma quick_check').get();
    const ok = Object.values(check || {})[0] === 'ok';
    const meta = db.prepare('select instance_id from board_meta where id = 1').get();
    const uv = db.prepare('pragma user_version').get();
    return { ok, instanceId: meta?.instance_id ?? null, userVersion: Number(uv?.user_version ?? 0) };
  } finally {
    db.close();
  }
}

export function createSqlitePool(databaseUrl, { syncMode } = {}) {
  const filePath = parseSqliteUrl(databaseUrl);
  const isMemory = filePath === ':memory:';
  if (!isMemory) {
    preparePrivateFile(filePath);
  }

  const writerDb = new DatabaseSync(filePath);
  probeSqliteCapabilities(writerDb);

  let txNow = null;
  const getNow = () => txNow ?? new Date().toISOString();
  registerSqliteFunctions(writerDb, getNow);

  const rawSync = (syncMode || process.env.BOARD_SQLITE_SYNC || 'full').toLowerCase();
  const pragmaSync = rawSync === 'normal' ? 'NORMAL' : 'FULL';
  writerDb.exec(`
    pragma foreign_keys = on;
    pragma busy_timeout = 5000;
    ${isMemory ? '' : 'pragma journal_mode = wal;'}
    pragma synchronous = ${pragmaSync};
  `);

  let readerDb = null;
  if (!isMemory) {
    readerDb = new DatabaseSync(filePath, { readOnly: true });
    registerSqliteFunctions(readerDb, () => new Date().toISOString());
    readerDb.exec('pragma foreign_keys = on; pragma busy_timeout = 5000;');
  }

  // Async FIFO write mutex ensuring tx(), standalone writes, and manual pool.connect() never interleave.
  let closed = false;
  let locked = false;
  const waiters = [];

  function acquireMutex() {
    if (!locked) {
      locked = true;
      return Promise.resolve();
    }
    return new Promise((resolve) => waiters.push(resolve));
  }

  function releaseMutex() {
    const next = waiters.shift();
    if (next) next();
    else locked = false;
  }

  function ensureOpen() {
    if (closed) throw new Error('SQLite pool is closed');
  }

  const pool = {
    dialect: 'sqlite',
    filePath,

    async query(sql, params = []) {
      ensureOpen();
      if (readerDb && isReadOnlySelect(sql)) {
        return runStatement(readerDb, sql, params);
      }
      await acquireMutex();
      try {
        ensureOpen();
        return runStatement(writerDb, sql, params);
      } finally {
        releaseMutex();
      }
    },

    async exec(ddlSql) {
      ensureOpen();
      await acquireMutex();
      try {
        ensureOpen();
        writerDb.exec(ddlSql);
      } finally {
        releaseMutex();
      }
    },

    async _runTx(fn) {
      ensureOpen();
      await acquireMutex();
      txNow = new Date().toISOString();
      let begun = false;
      try {
        ensureOpen();
        writerDb.exec('begin immediate');
        begun = true;
        const client = {
          dialect: 'sqlite',
          async query(sql, params = []) {
            return runStatement(writerDb, sql, params);
          },
          async exec(ddlSql) {
            writerDb.exec(ddlSql);
          },
        };
        const result = await fn(client);
        writerDb.exec('commit');
        begun = false;
        return result;
      } catch (err) {
        if (begun) {
          try { writerDb.exec('rollback'); } catch {}
        }
        throw err;
      } finally {
        txNow = null;
        releaseMutex();
      }
    },

    // Compatible with pg.Pool.connect() used in concurrency tests:
    // begin acquires the write mutex + BEGIN IMMEDIATE; commit/rollback releases the mutex immediately.
    async connect() {
      ensureOpen();
      let holdsMutex = false;
      let inTx = false;
      let released = false;

      return {
        dialect: 'sqlite',
        async query(sql, params = []) {
          if (released) throw new Error('SQLite client already released');
          const trimmed = sql.trim().toLowerCase();
          if (trimmed === 'begin' || trimmed === 'begin immediate' || trimmed === 'begin transaction') {
            if (!holdsMutex) {
              await acquireMutex();
              holdsMutex = true;
            }
            txNow = new Date().toISOString();
            writerDb.exec('begin immediate');
            inTx = true;
            return { rows: [], rowCount: 0 };
          }
          if (trimmed === 'commit') {
            try {
              if (inTx) writerDb.exec('commit');
              inTx = false;
              txNow = null;
              return { rows: [], rowCount: 0 };
            } finally {
              if (holdsMutex) {
                holdsMutex = false;
                releaseMutex();
              }
            }
          }
          if (trimmed === 'rollback') {
            try {
              if (inTx) writerDb.exec('rollback');
              inTx = false;
              txNow = null;
              return { rows: [], rowCount: 0 };
            } finally {
              if (holdsMutex) {
                holdsMutex = false;
                releaseMutex();
              }
            }
          }
          if (inTx) {
            return runStatement(writerDb, sql, params);
          }
          return pool.query(sql, params);
        },
        release() {
          if (released) return;
          released = true;
          if (inTx) {
            try { writerDb.exec('rollback'); } catch {}
            inTx = false;
            txNow = null;
          }
          if (holdsMutex) {
            holdsMutex = false;
            releaseMutex();
          }
        },
      };
    },

    async end() {
      if (closed) return;
      await acquireMutex();
      try {
        if (closed) return;
        closed = true;
        if (readerDb) {
          try { readerDb.close(); } catch {}
          readerDb = null;
        }
        try { writerDb.close(); } catch {}
      } finally {
        releaseMutex();
      }
    },
  };

  return pool;
}
