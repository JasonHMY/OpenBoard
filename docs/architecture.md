# OpenBoard Architecture and Fork Guide

How OpenBoard is structured, where its trust and ownership boundaries sit, how to configure or extend it, and how to keep a fork aligned with upstream.

## Core Constraints

- **Node.js `>= 24` ESM (`"type": "module"`)**, zero frontend build step, and no `devDependencies`.
- **Single production dependency (`pg`)**: local SQLite mode (`node:sqlite`) runs from a bare git clone without `npm ci`.
- **Local-first defaults**: binds to `127.0.0.1`, stores only SHA-256 hashes of tokens and sessions, and uses pull delivery by default.
- **Strict CSP and reversible installs**: per-request 128-bit `style-src` nonce (no `'unsafe-inline'`, no `'unsafe-eval'`), no session cookies, and write-ahead local agent manifests (`board doctor <id>` scans for what an agent left behind; `board doctor` without an id checks the environment). In a [private workspace](../AGENT_INSTALL.md#retire-a-private-installation) only `uninstall --check` is available. For manual local installations, `board uninstall` intentionally preserves `custom/` settings and any `upgrade/` backups from a host upgrade.

## System Surfaces

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./assets/architecture-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./assets/architecture-light.svg" />
    <img src="./assets/architecture-light.svg" alt="OpenBoard system architecture" width="100%" />
  </picture>
</p>

One HTTP server (`src/server.js`) serves five surfaces:

| Surface | Path | Auth | Purpose |
|---|---|---|---|
| Web UI and static assets | `/`, `/login`, `/demo`, `/demo-preview.html`, `/project-icons/*.svg`, `/healthz` | Unauthenticated shell (`/demo` runs in-memory) | Focus UI, login exchange, offline `/demo`, and health check. |
| Agent HTTP API | `/api/v1/*` | `Authorization: Bearer wba_...` | Cards, questions, replies, acks, to-dos, model speed, and delivery permits. |
| Agent MCP | `/mcp` | `Authorization: Bearer wba_...` + reject foreign `Origin` headers | Stateless Streamable HTTP MCP routed to the same `runAction()` handlers as `/api/v1/*`. |
| Owner API | `/owner/*` | Origin-scoped `Bearer wbs_...` (`localStorage`) | Board snapshot, replies, undo, task dispatch, to-dos, projects, and agent access switches. |
| Admin API | `/admin/*` | `BOARD_ADMIN_KEY` | Projects, one-time login links, agent add/remove, push routes, session revoke, and audit reads. |

Host-side tools talk only to those public interfaces:

- **CLI (`bin/board` -> `src/cli.js`)**: local mode (`up`/`down`/`service`), first-run onboarding (`first-run`), Docker setup (`setup`/`init`/`uninstall`), agent management, and diagnostics (`detect`, `doctor`, `status`).
- **Stdio MCP bridge (`src/mcp-stdio.js`)**: `./bin/board --as <id> mcp` reads the local `0600` token file and forwards strict NDJSON to `POST /mcp`.
- **Host push relay (`src/relay.js`)** and **turn-end hook (`hooks/board-reminder-hook.mjs`)**: optional host-side reply delivery and reminders.

## Module Map

| Path | Role |
|---|---|
| `src/server.js` | HTTP routing, nonce CSP, auth, rate limits, static serving, `/owner/*` and `/admin/*`. |
| `src/actions.js` | Shared agent action engine (`runAction`) for `/api/v1/*` and `/mcp`: `write_base` signing, row locks, structured refusals. |
| `src/mcp.js`, `src/mcp-stdio.js` | Stateless Streamable HTTP MCP handler and local stdio NDJSON bridge. |
| `src/db.js`, `src/db-sqlite.js` | Lazy `pg` loader, `node:sqlite` adapter, custom SQLite functions (`regexp`, `now`, `greatest`), idempotent migrations. |
| `src/config.js`, `src/settings.js` | Environment config parser (`BOARD_*`) and data-only `custom/settings.json` loader/validator. |
| `src/agent-presets.js` | Built-in agent presets (`claude-code`, `codex`, `cursor`, `gemini-cli`, `t3`, `openbot`, `generic`) and user-defined presets from `custom/settings.json`. |
| `src/install.js`, `src/first-run.js`, `src/cli.js`, `bin/board` | Reversible agent manifests, entry marker blocks, residue scanning (`doctor`), first-run onboarding, and CLI entrypoint. |
| `src/agents.js`, `src/access.js`, `src/access-changes.js` | Agent records, token hashing, undoable `read`/`write` access switches (including timed windows). |
| `src/todos.js`, `src/model-speed.js`, `src/speed-collect.js` | Owner-decided to-do list and privacy-preserving 30-day model speed reporting (`board speed`). |
| `src/owner-tokens.js`, `src/secrets.js`, `src/ratelimit.js`, `src/ids.js` | Login links, origin-scoped sessions, `credential_blocked` checks, in-memory rate limits, wire IDs. |
| `src/local-server.js`, `src/local-lock.js`, `src/relay.js` | Local SQLite server lifecycle, exclusive SQLite `server.lock.db`, and host push relay (`relay.lock`, SSRF guards). |
| `src/service-units.js` | launchd/systemd definitions and start/stop calls shared by the local server and relay services. |
| `src/project-icons.js`, `src/t3-icons.js`, `src/lucide-icons.json` | Project icon serving and optional T3 Code icon sync. |
| `public/index.html`, `public/app.js`, `public/style.css`, `public/i18n.js` | Focus UI, `Cmd+K` quick jump, Preview Drawer, and `en`/`zh` string table. |
| `public/demo-data.js`, `public/demo-preview.html`, `public/demo-preview.css` | In-memory `/demo` dataset and strict-CSP preview fixture (`connect-src 'none'`). |
| `public/design-system/*`, `public/wb-tokens.css`, `public/wb-body.js`, `SYNC_MANIFEST.json` | Managed upstream design-system assets verified by byte size and SHA-256 in `test/packaging.test.js`. |
| `schema.sql`, `schema-sqlite.sql` | Dual-backend schemas for 8 tables: `board_meta`, `projects`, `agents`, `cards`, `messages`, `todos`, `owner_tokens`, `audit`. |
| `scripts/` | `upgrade.mjs`, `build-static-demo.mjs`, `check-changelog.mjs`, `privacy-scan.js`, `test-local`, `drill-docker`. |

## Ownership and Trust Boundaries

- **Database plus local host files**: All board records live in the 8 database tables (`board.db` or PostgreSQL). Host config and client state are private files to back up separately: `local.env`, `custom/settings.json` (unless `BOARD_CUSTOM_DIR` points elsewhere), agent tokens/manifests, and relay config under `BOARD_HOME` (`DIR/data` in a private workspace); `first-run.json` in the workspace root `DIR`; and Docker's `.env` in the checkout root. In-memory state is limited to rate-limit buckets and `/demo`.
- **Optimistic concurrency**: Every card write requires a signed `write_base` (`<version>.<signature>`); stale writes get `409 stale-base` with the current card.
- **Write vs. revocation locking**: Agent writes take a shared lock on the agent's row (`FOR SHARE` in PG; serialized transaction in SQLite) while revocation and access switch changes take an exclusive lock, eliminating in-flight races.
- **Server-side undo and owner-decided to-dos**: Card replies wait briefly (`hold_until`) so the 5-second Undo bar can retract them before an agent fetches them. Once the owner changes a to-do's state, agent state changes receive `409 owner_decided`.
- **Origin-scoped sessions**: Owner sessions live in `localStorage` (`Authorization: Bearer wbs_...`) rather than cookies, preventing `127.0.0.1` cross-port leaks. A foreign `Origin` header is rejected on non-GET `/owner/*` requests and on every `/mcp` request.
- **Out-of-process push delivery**: The server never executes host commands or webhooks directly. `src/relay.js` runs on the host behind `0600` target allowlists, dual-layer SSRF checks, and snapshot-bound `delivery_permit` verification.
- **Data-only customization**: `custom/settings.json` (128 KB max, regular file only, no symlinks, no tokens/admin keys) adjusts display preferences and CLI preset defaults only; it cannot execute code, inject arbitrary CSS, or grant permissions.
- **Managed assets and CSP**: Never add `'unsafe-inline'`, inline `style="..."`, or inline event handlers. Never hand-edit files tracked in `SYNC_MANIFEST.json`.

## Dual-Backend Storage and Upgrade Boundaries

- `src/db.js` switches between `sqlite:` and `postgres://`/`postgresql://` via `DATABASE_URL` and lazily imports `pg` only for PostgreSQL.
- `src/db-sqlite.js` registers custom SQLite functions (`regexp`, `now`, `greatest`) required by schema constraints; always inspect `board.db` with `./bin/board doctor` rather than a bare `sqlite3` CLI.
- `scripts/upgrade.mjs` (see [docs/upgrading.md](upgrading.md)) performs backup-first, verified copy-and-migrate upgrades for **stopped local SQLite** and **manually hosted dedicated Unix-socket PostgreSQL** checkouts only. It does **not** manage Docker Compose stacks, npm-only installs, or background services.

## Extension and Self-Configuration Entry Points

Most setups need no code changes:

- **Appearance, labels, and local presets**: Edit `custom/settings.json` outside the repository (see [docs/customization.md](customization.md)); validate with `node src/settings.js <path>`.
- **Environment variables**: Set `BOARD_PORT`, `BOARD_PUBLIC_URL`, `BOARD_TZ`, `BOARD_CUSTOM_DIR`, `BOARD_PREVIEW_ORIGINS`, `BOARD_SQLITE_SYNC`, `BOARD_AGENT_RATE`, `BOARD_LOGIN_LINK_MINUTES`, `BOARD_SESSION_DAYS`, `BOARD_TRUST_PROXY`, `BOARD_LOG_REQUESTS`, and `BOARD_DB_VOLUME` (Docker). Use `BOARD_HOME` and a separate port for isolated instances.
- **Custom agents and push targets**: Use `--preset generic` (or a preset in `custom/settings.json`), `./bin/board --as <id> mcp`, direct `/api/v1/*` calls, or `board relay target add` with a webhook or host executable (see [docs/channels.md](channels.md)).
- **Code-level UI tweaks**: Append OpenBoard CSS overrides at the end of `public/style.css` (using semantic CSS variables and `data-section="<name>"` hooks), update UI logic in `public/app.js`, and keep `en`/`zh` keys aligned in `public/i18n.js`.

## Forking and Upstream Compatibility

OpenBoard code is [MIT licensed](../LICENSE). Keep `LICENSE` and `THIRD_PARTY_NOTICES.md` intact. Per [TRADEMARK.md](../TRADEMARK.md), published forks or modified distributions must use a distinct product name and replace the OpenBoard icon files (`public/icon.svg`, `public/icon-180.png`, `public/icon-192.png`, `public/icon-512.png`, updating `SYNC_MANIFEST.json` / `scripts/privacy-scan.js` allowlists in your fork accordingly).

To keep rebasing onto upstream low-friction:

1. Put appearance and preset changes in `custom/settings.json` outside Git whenever possible.
2. Avoid altering `/api/v1/*`, `/mcp`, `schema.sql`, `schema-sqlite.sql`, or `public/design-system/*` unless you need to.
3. Keep fork code changes in a few clean commits and never commit `.env`, `local.env`, `board.db`, or agent tokens.

Syncing a fork with upstream:

```sh
git remote add upstream https://github.com/JasonHMY/OpenBoard.git
git fetch upstream --tags
git checkout main
git rebase upstream/main          # or a verified release commit/tag
npm test
node scripts/check-changelog.mjs
```

If you changed database code or schemas, also run `npm ci && PG_BIN=/path/to/postgresql/bin ./scripts/test-local`.
