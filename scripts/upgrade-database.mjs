import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { migrate } from '../src/db.js';
import { parseSqliteUrl, pgToSqliteSql, registerSqliteFunctions } from '../src/db-sqlite.js';

const tables = ['board_meta', 'projects', 'agents', 'cards', 'messages', 'todos', 'owner_tokens', 'audit'];

export function syncPath(file) {
  const fd = fs.openSync(file, 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

export const fingerprint = (text) => createHash('sha256').update(text).digest('hex');

function schema(db) {
  return fingerprint(JSON.stringify([
    db.prepare('select instance_id from board_meta where id = 1').get(),
    db.prepare('pragma user_version').get(),
    db.prepare('select type, name, tbl_name, sql from sqlite_schema order by type, name').all(),
  ]));
}

export function sqliteState(url) {
  const file = parseSqliteUrl(url);
  checkPrivate(file);
  checkSqliteFiles(file);
  const db = new DatabaseSync(file, { readOnly: true });
  try { return schema(db); } finally { db.close(); }
}

export function checkPrivate(file, directory = false) {
  const s = fs.lstatSync(file);
  if (s.uid !== process.getuid() || (s.mode & 0o077) ||
      !(directory ? s.isDirectory() : s.isFile() && s.nlink === 1)) throw new Error('Unsafe path');
}

export function checkSqliteFiles(file) {
  checkPrivate(path.dirname(file), true);
  for (const suffix of ['', '-wal', '-shm', '-journal']) {
    if (fs.lstatSync(file + suffix, { throwIfNoEntry: false })) checkPrivate(file + suffix);
  }
}

// Compare all original columns, including access grants, token hashes and 64-bit IDs.
// Reject data rewrites. This tool is only for additive schema migrations.
async function snapshot(db, columns = {}) {
  const digest = createHash('sha256');
  for (const table of tables) {
    const key = table === 'owner_tokens' ? 'sha256' : 'id';
    const query = `select ${columns[table] || '*'} from ${table} order by ${key}`;
    let names;
    if (db instanceof DatabaseSync) {
      const stmt = db.prepare(query);
      stmt.setReadBigInts(true);
      names = stmt.columns().map((c) => c.name);
      for (const row of stmt.iterate()) digest.update(JSON.stringify(row, (_, n) => typeof n === 'bigint' ? n.toString() : n));
    } else {
      names = (await db.query(`select * from ${table} limit 0`)).fields.map((f) => f.name);
      const { rows } = await db.query(`select row_to_json(r)::text as value from (${query}) r`);
      for (const row of rows) digest.update(row.value);
    }
    if (names.some((n) => !/^[a-z_][a-z_0-9]*$/.test(n))) throw new Error('Unexpected column');
    columns[table] ??= names.map((n) => `"${n}"`).join(',');
    digest.update(table);
  }
  return { columns, hash: digest.digest('hex') };
}

async function verifySqlite(db, original) {
  if (db.prepare('pragma integrity_check').get().integrity_check !== 'ok' ||
      db.prepare('pragma foreign_key_check').get() ||
      (await snapshot(db, original.columns)).hash !== original.hash) throw new Error('Copy mismatch');
}

async function sqliteCopy(url, dir, use) {
  const file = parseSqliteUrl(url);
  checkPrivate(file);
  checkSqliteFiles(file);
  const db = new DatabaseSync(file);
  try {
    registerSqliteFunctions(db, () => new Date().toISOString());
    // Keep one handle locked through backup, rehearsal and commit. Never rename an open WAL database.
    db.exec('pragma foreign_keys=on; pragma synchronous=full; pragma locking_mode=exclusive; begin exclusive; commit');
    const id = db.prepare('select instance_id from board_meta where id = 1').get()?.instance_id;
    if (!id) throw new Error('Empty board');
    const original = await snapshot(db);
    const before = schema(db);
    const backup = path.join(dir, 'backup.db');
    const candidate = path.join(dir, 'rehearsal.db');
    db.prepare('vacuum into ?').run(backup);
    syncPath(backup);
    syncPath(dir);
    fs.copyFileSync(backup, candidate, fs.constants.COPYFILE_EXCL);
    const check = async () => {
      const copy = new DatabaseSync(candidate, { readOnly: true });
      try {
        registerSqliteFunctions(copy, () => new Date().toISOString());
        await verifySqlite(copy, original);
        return { before, after: schema(copy) };
      } finally { copy.close(); }
    };
    if ((await check()).after !== before) throw new Error('Restored schema mismatch');
    const expected = await use(`sqlite:${candidate}`, check, id);

    // Run the same migration on the locked connection. Keep the transaction open
    // until the schema and every original board row match the rehearsal.
    db.exec('begin exclusive');
    try {
      await migrate({
        dialect: 'sqlite',
        filePath: file,
        _runTx: (fn) => fn({
          exec: (sql) => db.exec(sql),
          query(sql, params = []) {
            const rows = db.prepare(pgToSqliteSql(sql)).all(...params);
            return { rows, rowCount: rows.length };
          },
        }),
      });
      await verifySqlite(db, original);
      if (schema(db) !== expected.after) throw new Error('Unexpected live schema');
      db.exec('commit');
    } catch (err) {
      if (db.isTransaction) db.exec('rollback');
      throw err;
    }
  } finally { db.close(); }
}

async function postgresCopy(url, dir, use) {
  // Restrict both libpq tools and node-postgres to the same private local socket.
  const match = /^postgres(?:ql)?:\/\/([a-z_][a-z0-9_]*)@localhost:([1-9][0-9]{0,4})\/([a-z_][a-z0-9_]*)\?host=(\/[A-Za-z0-9_./-]+)$/.exec(url);
  if (!match || !path.isAbsolute(process.env.PG_BIN || '')) throw new Error('Local PostgreSQL required');
  const [, user, port, database, host] = match;
  if (Number(port) > 65535 || ['postgres', 'template0', 'template1'].includes(database)) throw new Error('Expected a board database');
  checkPrivate(host, true);
  const sock = fs.lstatSync(path.join(host, `.s.PGSQL.${port}`));
  if (!sock.isSocket() || sock.uid !== process.getuid()) throw new Error('Unsafe socket');
  const { default: pg } = await import('pg');
  const client = (name) => new pg.Client({ host, port: Number(port), user, database: name, connectionTimeoutMillis: 5000 });
  const pgTool = (tool, ...args) => execFileSync(path.join(process.env.PG_BIN, tool),
    ['-w', '-h', host, '-p', port, '-U', user, ...args],
    { env: { PATH: process.env.PATH, LC_ALL: 'C', PGPASSFILE: '/dev/null' }, stdio: 'ignore' });
  const source = client(database);
  source.on('error', () => {});
  await source.connect();
  try {
    await source.query('begin');
    await source.query('set local search_path = public, pg_catalog');
    await source.query(`lock table ${tables.join(', ')} in share row exclusive mode nowait`);
    const exclusive = async () => {
      await source.query('select pg_stat_clear_snapshot()');
      const { rows: [r] } = await source.query(`
        select current_setting('listen_addresses') = '' and inet_server_addr() is null
          and current_setting('server_version_num')::integer / 10000 in (17, 18)
          and current_setting('unix_socket_directories') = $1
          and current_database() = $2 and current_user = $3
          and exists (select 1 from board_meta where id = 1)
          and not exists (select 1 from pg_stat_activity where datname = current_database() and pid <> pg_backend_pid())
          as ok`, [host, database, user]);
      if (!r.ok) throw new Error('Not exclusive');
    };
    await exclusive();
    const original = await snapshot(source);
    const dump = path.join(dir, 'backup.dump');
    pgTool('pg_dump', '-Fc', '--lock-wait-timeout=5s', '-f', dump, database);
    syncPath(dump);
    const name = 'openboard_' + randomUUID().replaceAll('-', '');
    fs.writeFileSync(path.join(dir, 'candidate-name'), name + '\n', { flag: 'wx', flush: true });
    syncPath(dir);
    pgTool('createdb', '-T', 'template0', name);
    pgTool('pg_restore', '-1', '-d', name, dump);
    const check = async () => {
      const copy = client(name);
      await copy.connect();
      try {
        await copy.query('set search_path = public, pg_catalog');
        if ((await snapshot(copy, original.columns)).hash !== original.hash) throw new Error('Copy mismatch');
      } finally { await copy.end(); }
      await exclusive();
    };
    await check();
    return await use(url.replace(`/${database}?`, `/${name}?`), check);
  } finally {
    // Disconnect rolls back the read/lock transaction even after a client or process failure.
    await source.end();
  }
}

export function restoreCopy(url, dir, use) {
  return url.startsWith('sqlite:') ? sqliteCopy(url, dir, use) : postgresCopy(url, dir, use);
}
