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
- **Each agent** may use the eight actions its permissions allow, on the projects they allow. Agents never get the
  admin key or owner sessions. The owner can switch an agent's reading or writing off, or on until a set time; each
  change is in the audit log.
- **The owner** signs in with a one-time link and may read everything and answer questions.

## Threat model

| Threat | Defence |
|---|---|
| A token is guessed | 256 random bits; malformed tokens are refused before the database; after 30 bad tokens a minute from one address, further bad ones get `429`. Good tokens are never blocked by someone else's bad ones. |
| A token leaks from the database | Only SHA-256 is stored. Card and message text containing a board secret is refused (`credential_blocked`). |
| A token leaks from its file | The file is created 0600 in a 0700 directory and never printed (only an 8-character fingerprint). Remove the agent to kill it; the next request gets `401`. |
| A removed agent keeps working | Revocation is checked on every request; nothing is cached. Removal then withdraws its questions, returns unread replies to the owner and hands its cards back. |
| A caller learns which tokens exist or were revoked | Missing, malformed, unknown and revoked tokens get the identical `401 {"error":"bad_token"}`. |
| An agent writes over someone else's change | Every write must carry the `write_base` it read; a stale base is refused (`stale-base`). Bases are signed, so they cannot be guessed. |
| An agent reaches a project it should not | Project and action permissions are checked on every call; `list_projects` hides the rest. |
| A flood of requests | 120 requests a minute per token, 10 login or join attempts a minute per address, 256 KB bodies, 30 s request timeout. |
| Login link stolen from logs or history | The secret travels in the URL fragment (`#t=`), which browsers do not send to servers or in `Referer`; the page removes it from the address bar at once. Links work once and expire after 15 minutes. |
| The owner session leaks to another local service | No cookie is used: a cookie for `127.0.0.1` would be sent to every port on that host. The page keeps the session in its own origin's storage (scheme, host and port) and sends it as `Authorization: Bearer wbs_…`. Stored hashed; 7-day expiry; `board sessions revoke` ends all sessions. |
| Cross-site requests or DNS rebinding against the page | No ambient credentials exist, so a foreign page cannot act for the owner. Owner endpoints also require an allowed `Host`, a same-origin `Origin` when present, and a JSON body (a plain form post gets `415`). `/mcp` refuses foreign `Origin` headers. |
| A removed agent finishes a write that was already in flight | Every write first takes a shared lock on the agent's row and checks it is not revoked; revocation takes an exclusive lock on the same row. A write either completes before the revocation (and removal then hands its card back) or gets `401`. |
| A token is pasted somewhere it should not be | Board secrets are refused in card text, questions, options, replies, receipts, routes, labels and manifests, and masked in logs. `board doctor <id> --deep` also looks for copies of the agent's token in common agent config files, and `board uninstall` scans the home directory for any agent token left behind. |
| Script injection through card text | The page inserts all agent text as text, never HTML, under a strict Content Security Policy. |
| Session logs leak through the model speed upload | `board speed` sends only hours, model names and counts; a model run from a local file or cloud resource keeps its last path part, a fine-tune its base model. `--dry-run` prints the rows without sending them. |
| Untrusted preview pages stealing the owner session | Framing is off by default (`frame-src 'none'`). Admins may allowlist explicit `https://` preview origins via `BOARD_PREVIEW_ORIGINS` (never the board's own origin). Allowed previews open in a sandboxed iframe (`sandbox="allow-scripts"`, without `allow-same-origin` or `allow-top-navigation`) with `referrerpolicy="no-referrer"`, giving each preview an opaque origin that cannot access `localStorage` or the parent window. |
| The board is reached from the network | Docker publishes it on `127.0.0.1` only; the database is not published at all. |
| Install leftovers | Every install step is written to a manifest first and undone in reverse; a step that failed is never undone, and files are deleted only at the exact paths an install creates. The board's copy of a manifest is never used to delete anything (an agent can write it). `board doctor <id>` and `board uninstall` exit non-zero while anything is left. |
| Uninstall removes something that was not the install's | A `.env` that existed before `setup`, and images that were present before the install, are kept. `setup` and `uninstall` refuse to act when the running board belongs to another checkout. |

## Login link flow

1. `board init` or `board login-link` asks the server (with the admin key) for a link. The server stores the SHA-256
   of 32 random bytes with a 15-minute expiry and returns `<public url>/login#t=wbl_…`.
2. The owner opens it. The page reads the fragment, removes it from the address bar with `history.replaceState`,
   and posts it to `/owner/login` as JSON.
3. The server spends the link in one statement (`used_at is null and expires_at > now()`), so two tabs cannot both
   use it, and answers `link_used`, `link_expired` or `link_invalid` otherwise.
4. On success it creates a session secret, stores its SHA-256, and returns the secret in the JSON answer. The page
   keeps it in `localStorage` for its own origin and sends it as a bearer header. The link secret never becomes a
   session secret and is never stored.

## Limits and advice

- Rate limits live in the server's memory: one server process is assumed. Behind Docker every client may share one
  address, so per-address limits are shared too.
- Plain HTTP is fine on `127.0.0.1`. To reach the board from other machines, put it behind a TLS proxy, set
  `BOARD_PUBLIC_URL` to the `https://` address, and consider blocking `/admin/` at the proxy.
- The compose project name is fixed (`openboard`): run one board per machine.
- The app connects to its own database as the database owner. Back up the `db-data` volume if the cards matter.
- Audit entries record who did what and when. They contain card and reply text, so treat backups as private.
