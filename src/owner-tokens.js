import { audit, isSqlite, tx } from './db.js';
import { isSecretShape, newSecret, sha256 } from './secrets.js';

// One-time login links, owner sessions and agent invitations. Each secret is shown once; only sha256 is kept.

function futureMinutesExpr(c, paramIdx) {
  return isSqlite(c)
    ? `strftime('%Y-%m-%dT%H:%M:%fZ', now(), '+' || $${paramIdx} || ' minutes')`
    : `now() + make_interval(mins => $${paramIdx})`;
}

function futureDaysExpr(c, paramIdx) {
  return isSqlite(c)
    ? `strftime('%Y-%m-%dT%H:%M:%fZ', now(), '+' || $${paramIdx} || ' days')`
    : `now() + make_interval(days => $${paramIdx})`;
}

export async function mintLoginLink(pool, config, actor = 'admin') {
  const token = newSecret('wbl');
  await tx(pool, async (c) => {
    await c.query(
      `insert into owner_tokens (sha256, kind, expires_at) values ($1, 'login', ${futureMinutesExpr(c, 2)})`,
      [sha256(token), config.loginLinkMinutes],
    );
    await audit(c, { actor, action: 'owner.login_link', detail: { minutes: config.loginLinkMinutes } });
  });
  return { url: `${config.publicUrl}/login#t=${token}`, minutes: config.loginLinkMinutes };
}

// Spends a login link exactly once and opens a session. Returns { session } or { error }.
export async function consumeLoginLink(pool, config, token) {
  if (!isSecretShape(token, 'wbl')) return { error: 'link_invalid' };
  const hash = sha256(token);
  return tx(pool, async (c) => {
    const spent = await c.query(
      `update owner_tokens set used_at = now()
       where sha256 = $1 and kind = 'login' and used_at is null and expires_at > now() returning 1`,
      [hash],
    );
    if (!spent.rows.length) {
      const seen = await c.query("select used_at, expires_at <= now() as expired from owner_tokens where sha256 = $1 and kind = 'login'", [hash]);
      const row = seen.rows[0];
      return { error: !row ? 'link_invalid' : row.used_at ? 'link_used' : 'link_expired' };
    }
    const session = newSecret('wbs');
    await c.query(
      `insert into owner_tokens (sha256, kind, expires_at) values ($1, 'session', ${futureDaysExpr(c, 2)})`,
      [sha256(session), config.sessionDays],
    );
    await audit(c, { actor: 'owner', action: 'owner.login' });
    return { session, maxAge: config.sessionDays * 86400 };
  });
}

export async function sessionValid(pool, token) {
  if (!isSecretShape(token, 'wbs')) return false;
  const { rows } = await pool.query(
    "select 1 from owner_tokens where sha256 = $1 and kind = 'session' and used_at is null and expires_at > now()",
    [sha256(token)],
  );
  return rows.length > 0;
}

export async function endSession(pool, token) {
  if (!isSecretShape(token, 'wbs')) return;
  await pool.query("update owner_tokens set used_at = now() where sha256 = $1 and kind = 'session' and used_at is null", [sha256(token)]);
}

export async function endAllSessions(pool, actor = 'admin') {
  return tx(pool, async (c) => {
    const { rowCount } = await c.query("update owner_tokens set used_at = now() where kind = 'session' and used_at is null");
    await audit(c, { actor, action: 'owner.sessions_revoked', detail: { sessions: rowCount } });
    return rowCount;
  });
}

export async function createInvite(pool, { permissions, minutes }, actor = 'admin') {
  const code = newSecret('wbi');
  await tx(pool, async (c) => {
    await c.query(
      `insert into owner_tokens (sha256, kind, payload, expires_at) values ($1, 'invite', $2, ${futureMinutesExpr(c, 3)})`,
      [sha256(code), { permissions }, minutes],
    );
    await audit(c, { actor, action: 'invite.create', detail: { minutes, projects: permissions.projects } });
  });
  return code;
}

// Spends an invitation inside the caller's transaction. Returns its payload or null.
export async function consumeInvite(c, code) {
  if (!isSecretShape(code, 'wbi')) return null;
  const { rows } = await c.query(
    `update owner_tokens set used_at = now()
     where sha256 = $1 and kind = 'invite' and used_at is null and expires_at > now() returning payload`,
    [sha256(code)],
  );
  return rows[0]?.payload ?? null;
}
