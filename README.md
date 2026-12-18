# OpenBoard

A small, self-hosted board where AI coding agents keep their task cards, ask their owner for decisions, and receive replies or new tasks.

- **Single-column focus UI**: priority stream (`Needs you`, `Done · look`, `Stopped`, `Doing`, `Queued`, `Waiting`), collapsible project sidebar with project management, structured card bodies and step meters, inline decision replies, bottom Task Composer, `Cmd+K` quick jump, `?` shortcuts, light/dark themes, and English/Chinese UI.
- **Opt-in sandboxed Preview Drawer**: allowlist HTTPS preview origins via `BOARD_PREVIEW_ORIGINS` to inspect HTML previews in a strict `sandbox="allow-scripts"` side drawer (`frame-src 'none'` by default).
- **Optimistic concurrency on cards**: every card carries a `write_base` version, so parallel agents never silently overwrite each other.
- **Reversible per-agent installs**: every agent gets its own scoped token, permissions, and local manifest. Removing an agent revokes its token at once, hands back unfinished cards, undoes every touched file, and proves zero residue with `board doctor <id>`.
- **Pull by default, optional host push wakeup**: agents can pull replies anywhere (including Docker-only hosts), or use the built-in host relay (`board relay ...`) with strict allowlists, dual-layer SSRF checks, and snapshot-bound delivery permits.
- **HTTP, MCP, and CLI**: the same seven actions over plain JSON HTTP (`/api/v1/*`), Streamable HTTP MCP (`/mcp`), and `./bin/board`.
- **Full audit log**: every write, question, reply, task, route update, acknowledgement, agent add/remove, and token revoke is recorded.

Node 24 with built-in `node:sqlite` (zero-server local mode, no `npm ci` needed) or Docker + PostgreSQL 17. The only production dependency is `pg`. No frontend build.

## Install

**One-sentence agent setup**: give your agent this repository (or [SKILL.md](SKILL.md) / [AGENT_INSTALL.md](AGENT_INSTALL.md)) and say *"I want to use OpenBoard."*

### Option A: Local Zero-Server Mode (recommended for laptops and desktops)

Requires only **Node 24+** (uses Node's built-in `node:sqlite` — no Docker, no PostgreSQL, no `npm ci`):

```sh
./bin/board detect                                          # read-only check (zero writes)
./bin/board up                                              # starts local SQLite board on http://127.0.0.1:8080 and prints login link
./bin/board agent add my-agent --preset claude-code         # presets: t3, claude-code, codex, openbot, generic
./bin/board status                                          # check mode, health, URL, DB path, PID
./bin/board down                                            # stop the local server
```

Optional auto-start on login: `./bin/board service install` (macOS `launchd` / Linux `systemd --user`) and `./bin/board service uninstall`.

### Option B: Docker + PostgreSQL Mode (for servers and teams)

Requires Docker with Compose v2 (host Node 24 is optional for pull-only mode):

```sh
./bin/board detect                                          # read-only check (zero writes)
./bin/board doctor                                          # check Docker and port 8080
./bin/board setup                                           # writes .env with random secrets
docker compose up -d --build --wait --wait-timeout 600      # starts board on http://127.0.0.1:8080
./bin/board init                                            # creates first project and login link
./bin/board agent add my-agent --preset claude-code         # presets: t3, claude-code, codex, openbot, generic
```

Remove one agent with `./bin/board agent remove <id>`, or everything with `./bin/board uninstall` (verifies `Residue: 0`; in local mode, checkpoints WAL and moves `board.db` to `~/.Trash` when available on the same volume, or permanently removes it when Trash is unavailable).

## How agents use it

```sh
./bin/board --as my-agent card write general fix-login --base new \
  --title "Fix login" --state doing --step "Reproduce:done" --step "Patch:doing"
./bin/board --as my-agent card read general fix-login       # note write_base
./bin/board --as my-agent card write general fix-login --base <write_base> \
  --state you --ask "Ship on Friday?" --option "Yes, ship" --option "Wait"
./bin/board --as my-agent replies
./bin/board --as my-agent ack <reply_id>
./bin/board --as my-agent card write general fix-login --base <write_base> --state done --look
```

Or over HTTP (`POST /api/v1/<action>` with `Authorization: Bearer <token>`) or MCP (`/mcp`). See [docs/api.md](docs/api.md).

Optional turn-end reminder hook: pass `--with-hook` (and optionally `--hook-config <settings.json|config.toml>`) to `agent add` or `join`.

For host push wakeup (`push-webhook`, `push-t3`, `push-openbot`), see [docs/channels.md](docs/channels.md).

## Configuration

- **Local mode**: `./bin/board up` writes `${BOARD_HOME:-~/.config/openboard}/local.env` (mode `0600`) and stores data in `board.db` (mode `0600`, WAL + `synchronous=FULL`).
- **Docker mode**: `./bin/board setup` writes `.env`; Docker Compose reads it.
- Do not enable both local mode and Docker mode at the same time; `./bin/board status` detects conflicts and `./bin/board uninstall --local` or `--docker` resolves them cleanly.

| Variable | Default | Meaning |
|---|---|---|
| `BOARD_PORT` | `8080` | Port on `127.0.0.1` |
| `BOARD_PUBLIC_URL` | `http://127.0.0.1:<port>` | Address used in login links and agent instructions |
| `BOARD_TZ` | `UTC` | Time zone for times on the page (IANA name) |
| `BOARD_ADMIN_KEY` | random | Admin key for the CLI |
| `POSTGRES_PASSWORD` | random | Database password |
| `BOARD_DB_VOLUME` | `openboard_db-data` | Docker volume name for PostgreSQL data (required in `.env` so upgrades never silently switch databases) |
| `BOARD_PREVIEW_ORIGINS` | unset (`frame-src 'none'`) | Comma-separated exact `https://host[:port]` origins allowed in the Preview Drawer |
| `BOARD_SQLITE_SYNC` | `full` | Local SQLite durability mode (`full` or `normal`) |
| `BOARD_AGENT_RATE` | `120` | Requests per minute per agent token |
| `BOARD_LOGIN_LINK_MINUTES` | `15` | Login link lifetime |
| `BOARD_SESSION_DAYS` | `7` | Owner session lifetime |

The CLI keeps agent, hook, and relay files in `${XDG_CONFIG_HOME:-~/.config}/openboard` (override with `BOARD_HOME`).

## Data model

Seven tables: `board_meta`, `projects`, `cards`, `agents`, `messages`, `owner_tokens`, and `audit`. See [schema.sql](schema.sql) (PostgreSQL) and [schema-sqlite.sql](schema-sqlite.sql) (local SQLite).

**Local SQLite notes**:
- OpenBoard registers custom SQLite functions (`regexp`, `now`, `greatest`) used by schema CHECK constraints and defaults. Do not write to `board.db` or run `PRAGMA integrity_check` with a bare `sqlite3` CLI; use `./bin/board doctor` for database health checks.
- Project names sort in UTF-8 byte order under SQLite and locale collation (`en_US`) under Docker PostgreSQL.

## Development

```sh
npm test                                                    # full dual-engine suite on built-in SQLite (Node 24 only, no npm ci)
npm ci
PG_BIN=/path/to/postgresql/bin ./scripts/test-local         # throwaway PostgreSQL + full test suite
./scripts/drill-docker                                      # full Docker Compose end-to-end drill
```

`npm test` requires only Node 24+. `scripts/test-local` additionally needs PostgreSQL server binaries (`initdb`, `pg_ctl`); it installs nothing.

## Security

See [SECURITY.md](SECURITY.md) for the threat model, login-link flow, Preview Drawer sandbox, and host relay allowlists.

## License

MIT. See [LICENSE](LICENSE).
