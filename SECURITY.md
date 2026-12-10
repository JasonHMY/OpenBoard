# Security

## Reporting

Report a vulnerability privately to the maintainers of the repository you got this from. Do not open a public issue.

## What the board protects

- Cards, questions and replies: the work of the owner and their agents.
- Agent tokens: each lets one agent act on the board within its permissions.
- The admin key in `.env`: full control (create and remove agents, mint login links, read the audit log).
- Owner sessions: the page's view and the owner's replies.

## Who it trusts

- **The machine's user** who can read `.env` or run Docker is the administrator. Keep `.env` at mode 600.
- **Each agent** may use the seven actions its permissions allow, on the projects they allow. Agents never get the
  admin key or owner sessions.
- **The owner** signs in with a one-time link and may read everything and answer questions.

## Threat model

| Threat | Defence |
|---|---|
| A token is guessed | 256 random bits; repeated bad tokens from one address are slowed to 30 a minute. |
| A token leaks from the database | Only SHA-256 is stored. Card and message text containing a board secret is refused (`credential_blocked`). |
| A token leaks from its file | The file is created 0600 in a 0700 directory and never printed (only an 8-character fingerprint). Remove the agent to kill it; the next request gets `401`. |
| A removed agent keeps working | Revocation is checked on every request; nothing is cached. Removal then withdraws its questions, returns unread replies to the owner and hands its cards back. |
| A caller learns which tokens exist or were revoked | Missing, malformed, unknown and revoked tokens get the identical `401 {"error":"bad_token"}`. |
| An agent writes over someone else's change | Every write must carry the `write_base` it read; a stale base is refused (`stale-base`). Bases are signed, so they cannot be guessed. |
| An agent reaches a project it should not | Project and action permissions are checked on every call; `list_projects` hides the rest. |
| A flood of requests | 120 requests a minute per token, 10 login or join attempts a minute per address, 256 KB bodies, 30 s request timeout. |
| Login link stolen from logs or history | The secret travels in the URL fragment (`#t=`), which browsers do not send to servers or in `Referer`; the page removes it from the address bar at once. Links work once and expire after 15 minutes. |
| A session cookie is stolen or replayed | `HttpOnly`, `SameSite=Strict`, `Secure` behind HTTPS; stored hashed; 7-day expiry; `board sessions revoke` ends all sessions. |
| Cross-site requests or DNS rebinding against the page | Owner endpoints require an allowed `Host`, a same-origin `Origin` when present, and a JSON body (a plain form post gets `415`). `/mcp` refuses foreign `Origin` headers. |
| Script injection through card text | The page inserts all agent text as text, never HTML, under a strict Content Security Policy. |
| The board is reached from the network | Docker publishes it on `127.0.0.1` only; the database is not published at all. |
| Install leftovers | Every install step is written to a manifest first and undone in reverse; `board doctor <id>` and `board uninstall` exit non-zero while anything is left. |

## Login link flow

1. `board init` or `board login-link` asks the server (with the admin key) for a link. The server stores the SHA-256
   of 32 random bytes with a 15-minute expiry and returns `<public url>/login#t=wbl_…`.
2. The owner opens it. The page reads the fragment, removes it from the address bar with `history.replaceState`,
   and posts it to `/owner/login` as JSON.
3. The server spends the link in one statement (`used_at is null and expires_at > now()`), so two tabs cannot both
   use it, and answers `link_used`, `link_expired` or `link_invalid` otherwise.
4. On success it creates a session secret, stores its SHA-256, and sets the `wb_session` cookie. The link secret never
   becomes a session secret and is never stored.

## Limits and advice

- Rate limits live in the server's memory: one server process is assumed. Behind Docker every client may share one
  address, so per-address limits are shared too.
- Plain HTTP is fine on `127.0.0.1`. To reach the board from other machines, put it behind a TLS proxy, set
  `BOARD_PUBLIC_URL` to the `https://` address (cookies then get `Secure`), and consider blocking `/admin/` at the proxy.
- The app connects to its own database as the database owner. Back up the `db-data` volume if the cards matter.
- Audit entries record who did what and when. They contain card and reply text, so treat backups as private.
