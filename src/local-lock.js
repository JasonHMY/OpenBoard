import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

// Kernel-enforced single-instance lock for local SQLite mode using Node 24's built-in node:sqlite.
// Zero python3 dependency; OS kernel auto-releases EXCLUSIVE lock immediately on SIGKILL.
// Probe uses timeout=0 so a second process discovers contention in 0ms without blocking.

export const localServerLockPath = (home) => path.join(home, 'server.lock.db');

function ensureLockFile(lockPath) {
  const dir = path.dirname(lockPath);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const nofollow = fs.constants.O_NOFOLLOW || 0;
  try {
    const fd = fs.openSync(lockPath, fs.constants.O_CREAT | fs.constants.O_EXCL | fs.constants.O_RDWR | nofollow, 0o600);
    fs.closeSync(fd);
  } catch (err) {
    if (err.code !== 'EEXIST') throw err;
    const st = fs.lstatSync(lockPath);
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new Error(`Lock file must be a regular file (not a symlink): ${lockPath}`);
    }
    if ((st.mode & 0o077) !== 0) fs.chmodSync(lockPath, 0o600);
  }
}

export function acquireLocalServerLock(lockPath) {
  ensureLockFile(lockPath);
  // Small busy timeout avoids colliding with a transient 0ms probe while still failing fast when another server holds the lock.
  const db = new DatabaseSync(lockPath, { timeout: 150 });
  try {
    db.exec('pragma locking_mode = exclusive');
    db.exec('begin exclusive');
  } catch (err) {
    try { db.close(); } catch {}
    const lockedErr = new Error(`Local OpenBoard server lock is already held: ${lockPath}`);
    lockedErr.code = 'server_locked';
    lockedErr.cause = err;
    throw lockedErr;
  }
  let released = false;
  return {
    lockPath,
    release() {
      if (released) return;
      released = true;
      try { db.exec('rollback'); } catch {}
      try { db.close(); } catch {}
    },
  };
}

// Non-blocking 0ms probe without creating stray lock files.
export function probeLocalServerLock(lockPath) {
  if (!fs.existsSync(lockPath)) return { held: false };
  const st = fs.lstatSync(lockPath);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`Lock file must be a regular file (not a symlink): ${lockPath}`);
  }
  let db;
  try {
    db = new DatabaseSync(lockPath, { timeout: 0 });
    db.exec('pragma locking_mode = exclusive');
    db.exec('begin exclusive');
    db.exec('rollback');
    return { held: false };
  } catch (err) {
    const base = typeof err?.errcode === 'number' ? (err.errcode & 0xff) : 0;
    if (base === 5 || base === 6 || /database is locked|busy/i.test(String(err?.message || ''))) {
      return { held: true };
    }
    throw err;
  } finally {
    if (db) {
      try { db.close(); } catch {}
    }
  }
}
