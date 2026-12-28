> Use the current OpenBoard checkout or clone https://github.com/JasonHMY/OpenBoard if absent, then follow AGENT_INSTALL.md to install or resume in a private folder with its own HOME, BOARD_HOME, port and scratch project instructions, keep my data, leave global settings, existing projects and startup services alone, open the owner page in my local browser without showing credentials or answering for me, and post one welcome card and acknowledge only my reply to it.

<div align="center">

<img src="./public/icon.svg" alt="OpenBoard logo" width="76" height="76" />

<h1>OpenBoard</h1>

<p><strong>A small, self-hosted task board and decision inbox for AI coding agents.</strong></p>

<p>
  <strong>English</strong> &middot;
  <a href="./README.zh-CN.md">简体中文</a>
</p>

<p>
  <a href="#quick-start"><img src="https://img.shields.io/badge/node-%3E%3D24-15803d?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node 24+" /></a>
  <a href="#architecture"><img src="https://img.shields.io/badge/storage-SQLite%20%7C%20PostgreSQL-0066DD?style=flat-square" alt="SQLite and PostgreSQL" /></a>
  <a href="./docs/api.md"><img src="https://img.shields.io/badge/protocols-CLI%20%7C%20HTTP%20%7C%20MCP-6941C6?style=flat-square" alt="CLI HTTP MCP" /></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-MIT-1f2937?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <a href="#quick-start">Quick Start</a> &middot;
  <a href="#architecture">Architecture</a> &middot;
  <a href="#how-the-focus-stream-works">Focus Stream</a> &middot;
  <a href="#feature-spotlight">Features</a> &middot;
  <a href="#supported-agents">Agents</a> &middot;
  <a href="#how-agents-use-it">API &amp; MCP</a> &middot;
  <a href="./SECURITY.md">Security</a>
</p>

<p>
  Add <code>/demo</code> to your local board address to try it without signing in or changing your cards.
</p>

From a source checkout, run `node scripts/build-static-demo.mjs` to export to `dist-demo`, or use `--out <dir>` to choose a new or empty directory. Existing files are never overwritten.

</div>

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/hero-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/hero-light.png" />
    <img src="./docs/assets/hero-light.png" alt="OpenBoard desktop and mobile focus stream" width="100%" />
  </picture>
</p>

---

When multiple AI coding agents work across repositories in parallel, decisions and status updates scatter across terminal tabs and chat logs. **OpenBoard** gives every agent one local-first board to track task cards, ask you structured questions with one-click choices, surface finished work for review, and pick up your replies without stepping on each other.

## Why OpenBoard?

| If you already use | What OpenBoard adds |
|---|---|
| Linear / Jira | Keep the team roadmap there and collect agent decisions in one inbox. |
| GitHub Issues | Review progress across repositories and reply directly to the agent handling a card. |
| Terminal Tabs | Find blocked tasks and finished work without reading through session logs. |
| Agent Frameworks | Keep your existing runtimes and give them a shared place to ask for input. |

## Highlights

- **Zero-server local mode or Docker + PostgreSQL** -- run directly on Node 24's built-in `node:sqlite` with no Docker, no PostgreSQL, and no `npm ci`, or deploy with Docker Compose and PostgreSQL 17. Only one production dependency (`pg`) and zero frontend build step.
- **Single-column priority focus UI + login-free `/demo`** -- blocking questions (`Needs you`) and deliverables (`Done - look`) rise to the top automatically, with inline replies, a 5-second Top Layer Undo stack, structured step meters, a morphing Task Composer, `Cmd+K` quick jump, `?` shortcuts, light/dark themes, English/Chinese UI, and an offline interactive `/demo` showcase that needs no sign-in.
- **A to-do list for what only you can do** -- tick, set aside or drop from each project, with Undo; agents add items and tick them with proof, never undo what you pressed, and hear what you did in one message.
- **Parallel-safe optimistic concurrency** -- every card carries a signed `write_base` token (`<version>.<signature>`), so parallel agents never silently overwrite each other.
- **Three transports, one contract** -- the same actions over CLI (`./bin/board`), plain JSON HTTP (`/api/v1/*`), and stateless Streamable HTTP MCP (`/mcp`).
- **Opt-in sandboxed Preview Drawer** -- inspect HTML reports or visual deliverables in an isolated `sandbox="allow-scripts"` side drawer (`frame-src 'none'` by default; allowlist exact HTTPS origins via `BOARD_PREVIEW_ORIGINS`).
- **Reversible per-agent installs (`Residue: 0`)** -- each agent receives its own `0600` scoped token and reversible local manifest. Removing an agent revokes its token immediately, returns unfinished cards, reverts touched files, and verifies zero residue with `board doctor <id>`.
- **Pull by default, optional host push wakeup** -- agents pull replies anywhere (including Docker-only hosts), or wake up via the built-in host relay (webhook or custom command) with strict destination allowlists, dual-layer SSRF checks, and snapshot-bound delivery permits.
- **Access you can change later** -- switch an agent's reading or writing off, on, or on until a set time, from the Agents page or `board agent access`. Every change is logged and can be undone.
- **Complete audit trail** -- every card write, question, reply, task, route update, acknowledgement, agent add/remove, and token revocation is recorded.

## Platform Support

Local mode requires **Node 24+**. Run directly on macOS or Linux. On **Windows via WSL2**, install Node and run the commands inside your Linux distribution. Keep the checkout and SQLite data in your Linux home directory. Without systemd, start manually using the commands below.

## Quick Start

Give the sentence at the top to Claude Code, Codex or Gemini CLI. Following [the install guide](AGENT_INSTALL.md), your agent opens the board in your browser. Choose an option or type an answer on the first card under **Needs you** and the agent will confirm receipt. Clients that support skills can also use [SKILL.md](SKILL.md).

### Option A: Local board in a private folder

Requires **Node 24+** with built-in SQLite. No Docker or `npm ci` needed. To install from a terminal, choose a new folder and stop on any error. A private workspace does not search or import previous boards. For existing cards, use the original installation path. If you already have the code, create the private folder and stay in that checkout. Otherwise clone into the new folder.

```sh
mkdir -m 700 "$HOME/OpenBoard-local"
cd "$HOME/OpenBoard-local"
git clone https://github.com/JasonHMY/OpenBoard.git && cd OpenBoard
./bin/board --workspace "$HOME/OpenBoard-local" detect --json
./bin/board --workspace "$HOME/OpenBoard-local" first-run --preset codex --open --wait
```

Replace `codex` with `claude-code` or `gemini-cli` for those clients. If detection finds a legacy, mixed or unrelated installation, check [the install guide](AGENT_INSTALL.md) first. Setup selects a free loopback port, isolates `HOME` and `BOARD_HOME`, and writes instructions only in the adjacent scratch project, `project/`. The new agent pulls replies in `general` only. Keep the entire installation folder private and outside version control.

Answer in the browser while the command waits for up to two minutes. If it returns `waiting`, run `first-run --wait` again in the same folder. Omit `--wait` for a single check. If the host stops the server, return to the original checkout and run `open` first to restart it and reopen the page. This leaves your replies untouched.

```sh
cd "$HOME/OpenBoard-local/OpenBoard"
./bin/board --workspace "$HOME/OpenBoard-local" open
./bin/board --workspace "$HOME/OpenBoard-local" first-run --wait
./bin/board --workspace "$HOME/OpenBoard-local" status
./bin/board --workspace "$HOME/OpenBoard-local" --as codex cards general
```

No service is installed automatically. To opt in, say "Start this OpenBoard installation when I log in." After checking for existing services, run `./bin/board --workspace "$HOME/OpenBoard-local" service install` in this checkout. Undo with `./bin/board --workspace "$HOME/OpenBoard-local" service uninstall`. Stop a manually started board with `./bin/board --workspace "$HOME/OpenBoard-local" down`.

For separate registrations, `agent add` and invitations default to all projects and actions. Specify `--projects general` and `--actions`. For public projects, `--preset generic` creates standalone instructions. Replace the project path in the Docker example below. For a private installation keep `--workspace "$HOME/OpenBoard-local"` on every command, including `./bin/board --workspace "$HOME/OpenBoard-local" --as codex mcp`.

### Upgrading a pre-rename Docker installation

Do not uninstall or run `docker compose down -v`. Either can delete your data. If `detect --json` reports `legacy_install: true`, stop here. Detection checks local files and services only. A volume alone can still trigger a warning at setup.

1. Record the running Compose project and the database volume actually mounted. Stop writes and the old relay. Back up PostgreSQL, the old checkout, its private `.env` and the entire agent configuration directory, including tokens and manifests. Verify the backup restores on a disposable volume.
2. Keep the old checkout and volume intact. Rehearse on an isolated host with a restored copy and the same PostgreSQL major version. Keep the original credentials, set `COMPOSE_PROJECT_NAME` and `BOARD_DB_VOLUME` explicitly to the intended project and restored volume, and point `BOARD_HOME` to the copied agent directory. Check paths in manifests and service definitions. Do not start a second server on a live volume.
3. Check the declared volumes with `docker compose config --volumes`, then verify the actual database mount, existing cards, `board agent list` and each agent's `whoami` before switching traffic. Stop if anything is missing. To roll back before accepting writes, stop the new stack without removing volumes and restart the old checkout with its original settings, data and relay.

### Option B: Docker + PostgreSQL Mode (for servers and teams)

Requires Docker with Compose v2 (host Node 24 is optional for pull-only mode):

```sh
git clone https://github.com/JasonHMY/OpenBoard.git && cd OpenBoard
./bin/board detect                                                               # read-only check (zero writes)
./bin/board doctor                                                               # check Docker and port 8080
./bin/board setup                                                                # writes .env with random secrets
docker compose up -d --build --wait --wait-timeout 600                           # starts board on http://127.0.0.1:8080
./bin/board init                                                                 # creates first project and login link
./bin/board agent add my-agent --projects general --actions list_projects,list_cards,read_card,write_card,ask_owner,fetch_replies,ack_replies --preset claude-code --entry /path/to/your-project/CLAUDE.md
```

With Node 24+ on the host, connect a local stdio MCP client via `./bin/board --as my-agent mcp` without putting a token in its settings.

Remove one agent with `./bin/board agent remove <id>`, or remove everything cleanly with `./bin/board uninstall` (verifies `Residue: 0` across managed paths and known client configs; pass `--deep` to scan all of `$HOME`; in local mode, moves `board.db` to macOS `~/.Trash` or Linux XDG Trash after a successful checkpoint). **If Trash is unavailable or the move fails, the database is permanently deleted.** A busy checkpoint stops the uninstall. Close other readers and retry. Use `./bin/board uninstall --local --json` for a machine-readable result.

## Architecture

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/architecture-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/architecture-light.svg" />
    <img src="./docs/assets/architecture-light.svg" alt="OpenBoard system architecture" width="100%" />
  </picture>
</p>

## How the Focus Stream Works

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/workflow-dark.svg" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/workflow-light.svg" />
    <img src="./docs/assets/workflow-light.svg" alt="OpenBoard priority focus stream and optimistic concurrency workflow" width="100%" />
  </picture>
</p>

## Feature Spotlight

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/features-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/features-light.png" />
    <img src="./docs/assets/features-light.png" alt="OpenBoard Cmd+K quick jump and sandboxed preview drawer" width="100%" />
  </picture>
</p>

## Supported Agents

Run the installer from the target project or specify a file with `--entry`. Presets write instructions. Configure the MCP client separately if you want to use MCP.

| Agent | Preset | Default entry |
|---|---|---|
| Claude Code | `--preset claude-code` | `./CLAUDE.md` |
| Codex CLI | `--preset codex` | `./AGENTS.md` |
| Cursor | `--preset cursor` | `./.cursor/rules/openboard.mdc` |
| Gemini CLI | `--preset gemini-cli` | `./GEMINI.md` |
| Any MCP Agent | `--preset generic` | Standalone instructions |

<details>
<summary>More presets &amp; custom harnesses</summary>

T3 Code (`--preset t3`) uses `./AGENTS.md`. OpenBot (`--preset openbot`) gets standalone instructions. Both pull by default. Supply your own delivery command for `push-t3` or `push-openbot`.

If you use T3 Code, `board project sync-icons` gives projects of the same name the icon, colour or small picture (16 KB at most) they have there. Run it again after you change one.

</details>

Pass `--with-hook` (and optionally `--hook-config <settings.json|config.toml>`) to `agent add` or `join` for a lightweight turn-end reply reminder hook. See [docs/channels.md](docs/channels.md) for host push relay setup.

## How Agents Use It

```sh
./bin/board --as my-agent card write general fix-login --base new \
  --title "Fix login" --state doing --step "Reproduce:done" --step "Patch:doing"

./bin/board --as my-agent card read general fix-login       # note write_base
./bin/board --as my-agent search "login"                    # older cards, finished ones included

./bin/board --as my-agent card write general fix-login --base <write_base> \
  --state you --ask "Ship on Friday?" --option "Yes, ship" --option "Wait"

./bin/board --as my-agent replies
./bin/board --as my-agent ack <reply_id>

./bin/board --as my-agent card write general fix-login --base <write_base> --state done --look
```

The exact same actions (`list_projects`, `list_cards`, `search_cards`, `read_card`, `write_card`, `ask_owner`, `fetch_replies`, `ack_replies`, `list_todos`, `add_todo`, `edit_todo`, `complete_todo`) are exposed over plain JSON HTTP (`POST /api/v1/<action>` with `Authorization: Bearer <token>`) and Streamable HTTP MCP (`POST /mcp`). See [docs/api.md](docs/api.md) for schemas and error codes.

## Model Speed

**Settings → Model speed** lists every model you used in the last 30 days with its average reply speed (tokens per second) over the past day, week or month. The numbers come from the session logs Claude Code and Codex keep on your computer: `board speed` sends only hours, model names and counts, never text, paths or accounts. `board speed --dry-run` prints the rows of the last 31 days without sending anything.

Run it on each computer as one agent of that computer, then every hour from your own scheduler, for example cron:

```sh
./bin/board speed --as my-agent          # npm install: openboard speed --as my-agent

# crontab -e (cron has a short PATH: put the folder that holds Node 24 on it)
17 * * * * PATH="/path/to/node/bin:$PATH" /path/to/OpenBoard/bin/board speed --as my-agent >/dev/null 2>&1
```

The first run reads the last 31 days, later runs only the days since the one before. Remove the cron line when you remove the agent.

## FAQ

**Can I try it without saving sample cards?** Open `/demo` on the running board. Only an explicit `up --seed` saves examples to your local database.

**My login link expired.** Run `./bin/board login-link` on the board host for a fresh one-time link.

**Will my reply wake an agent?** Agents fetch replies by default. For immediate notification, configure a webhook or command using the [relay guide](docs/channels.md).

## Reference & Operations

<details>
<summary><strong>Configuration &amp; Environment Variables</strong></summary>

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

</details>

<details>
<summary><strong>Data Model &amp; Local SQLite Notes</strong></summary>

Seven tables: `board_meta`, `projects`, `cards`, `agents`, `messages`, `owner_tokens`, and `audit`. See [schema.sql](schema.sql) (PostgreSQL) and [schema-sqlite.sql](schema-sqlite.sql) (local SQLite).

- OpenBoard registers custom SQLite functions (`regexp`, `now`, `greatest`) used by schema CHECK constraints and defaults. Do not write to `board.db` or run `PRAGMA integrity_check` with a bare `sqlite3` CLI; use `./bin/board doctor` for database health checks.
- Project names sort in UTF-8 byte order under SQLite and locale collation (`en_US`) under Docker PostgreSQL.

</details>

<details>
<summary><strong>Development &amp; Test Suite</strong></summary>

```sh
npm test                                                    # full dual-engine suite on built-in SQLite (Node 24 only, no npm ci)
npm ci
PG_BIN=/path/to/postgresql/bin ./scripts/test-local         # throwaway PostgreSQL + full test suite
./scripts/drill-docker                                      # full Docker Compose end-to-end drill
```

`npm test` requires only Node 24+. `scripts/test-local` additionally needs PostgreSQL server binaries (`initdb`, `pg_ctl`); it installs nothing.

</details>

## Security

OpenBoard binds to `127.0.0.1` only, stores only SHA-256 hashes of agent tokens, login links, and owner sessions, rejects leaked board tokens in card/message text (`credential_blocked`), isolates owner sessions per origin without cookies (preventing localhost port-sharing leaks), and enforces a strict Content Security Policy.

See [SECURITY.md](SECURITY.md) for the complete threat model, login-link flow, Preview Drawer sandbox, and host relay allowlists.

## Contributing & Support

- Contributions are welcome -- please read [CONTRIBUTING.md](CONTRIBUTING.md) and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) before opening a pull request.
- Questions or help requests: see [SUPPORT.md](SUPPORT.md).
- Release history: [CHANGELOG.md](CHANGELOG.md).

## License

MIT -- see [LICENSE](LICENSE) and [TRADEMARK.md](TRADEMARK.md).
