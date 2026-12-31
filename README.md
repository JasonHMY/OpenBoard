<div align="center">

<img src="./public/icon.svg" alt="OpenBoard logo" width="76" height="76" />

<h1>OpenBoard</h1>

<p><strong>Follow your AI coding agents and answer their questions in one place.</strong></p>

<p>
  <strong>English</strong> &middot;
  <a href="./README.zh-CN.md">简体中文</a>
</p>

</div>

OpenBoard is for anyone running Claude Code, Codex, Gemini CLI or other coding agents side by side. It is a free, open-source task board on your own computer. Agents post their progress and ask when they need a decision. Pick an option or type a reply, and it goes back to the agent that asked.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/assets/hero-dark.png" />
    <source media="(prefers-color-scheme: light)" srcset="./docs/assets/hero-light.png" />
    <img src="./docs/assets/hero-light.png" alt="OpenBoard desktop and mobile focus stream" width="100%" />
  </picture>
</p>

## Quick Start

Copy this message and send it to your coding agent:

```text
Use the current OpenBoard
checkout or clone
https://github.com/JasonHMY/OpenBoard
if absent, then follow
AGENT_INSTALL.md to install or
resume in a private folder with
its own HOME, BOARD_HOME, port
and scratch project
instructions, keep my data,
leave global settings, existing
projects and startup services
alone, open the owner page in my
local browser without showing
credentials or answering for me,
and post one welcome card and
acknowledge only my reply to it.
```

The agent installs OpenBoard in its own folder, leaves your other projects alone and opens the board in your browser. Answer the first question under **Needs you** yourself, and the agent confirms your reply. Keep sign-in links private.

You need Node 24+ on macOS, Linux or [Windows with WSL2](#platform-support). On Linux without a desktop, the page cannot open by itself: see [Recovery](AGENT_INSTALL.md#recovery). The agent follows [AGENT_INSTALL.md](AGENT_INSTALL.md). Clients that support skills can use [SKILL.md](SKILL.md).

[Manual install](#manual-install) &middot; [Customize](#customize-your-board) &middot; [Upgrade](#upgrading-and-rollback) &middot; [Docs](docs/README.md) &middot; [Security](SECURITY.md)

## Why OpenBoard?

| If you already use | What OpenBoard adds |
|---|---|
| Linear / Jira | Keep the team roadmap there and collect agent decisions in one inbox. |
| GitHub Issues | Review progress across repositories and reply directly to the agent handling a card. |
| Terminal Tabs | Find blocked tasks and finished work without reading through session logs. |
| Agent Frameworks | Keep your existing runtimes and give them a shared place to ask for input. |

## Highlights

- **Local SQLite or Docker + PostgreSQL** -- run directly on Node 24's built-in `node:sqlite` with no Docker, no PostgreSQL, and no `npm ci`, or deploy with Docker Compose and PostgreSQL 17. Only one production dependency (`pg`) and zero frontend build step.
- **Single-column priority focus UI + login-free `/demo`** -- blocking questions (`Needs you`) and deliverables (`Done - look`) rise to the top automatically, with inline replies, a 5-second Top Layer Undo stack, structured step meters, a morphing Task Composer, `Cmd+K` quick jump, `?` shortcuts, light/dark themes, English/Chinese UI, and an offline interactive `/demo` showcase that needs no sign-in.
- **A to-do list for what only you can do** -- tick, set aside, or drop items per project with Undo; agents can add items and tick them with proof, never undo what you pressed, and hear what you did in one message.
- **[Computer status](docs/customization.md#show-computer-usage-on-your-board)** -- Run `./bin/board computer --as my-agent` on a Mac or Linux computer to see CPU, memory and disk use on your private board.
- **Parallel-safe optimistic concurrency** -- every card carries a signed `write_base` token (`<version>.<signature>`), so parallel agents never silently overwrite each other.
- **Three transports, one contract** -- the same actions over CLI (`./bin/board`), plain JSON HTTP (`/api/v1/*`), and stateless Streamable HTTP MCP (`/mcp`).
- **Opt-in sandboxed Preview Drawer** -- inspect HTML reports or visual deliverables in an isolated `sandbox="allow-scripts"` side drawer (`frame-src 'none'` by default; allowlist exact HTTPS origins via `BOARD_PREVIEW_ORIGINS`).
- **Reversible per-agent installs** -- each agent receives its own `0600` scoped token and reversible local manifest. Removing an agent revokes its token immediately, returns unfinished cards, reverts touched files, and checks for leftover files. Look for `0 hits` and `exit 0` in the output of `board doctor <id>`.
- **Pull by default, optional host push wakeup** -- agents pull replies anywhere (including Docker-only hosts), or wake up via the built-in host relay (webhook or custom command) with strict destination allowlists, dual-layer SSRF checks, and snapshot-bound delivery permits.
- **Access you can change later** -- switch an agent's reading or writing off, on, or on until a set time, from the Agents page or `board agent access`. Every change is logged and can be undone.
- **Complete audit trail** -- every card write, question, reply, task, route update, acknowledgement, agent add/remove, and token revocation is recorded.

## Platform Support

Local mode requires **Node 24+**. Run directly on macOS or Linux. On **Windows via WSL2**, install Node and run the commands inside your Linux distribution, keeping both the checkout and SQLite data in your Linux home directory. Without systemd, start manually using the commands below.

## Manual Install

Typing the commands yourself and want to see your first card? Use [Option A](#option-a-local-board-in-a-private-folder).

- **Private workspace (Option A)** -- creates a first card for you to answer. `--workspace <dir>` gives the board a separate home, an available local port and a scratch project for the agent instructions.
- **Manual host mode (`./bin/board up`)** -- uses `${BOARD_HOME:-~/.config/openboard}` directly without `--workspace` (default port `8080`; pass `--port <port>` on first start, e.g. `./bin/board up --port 18080`). It only starts the server, so a new board is empty.
- **Docker + PostgreSQL** -- for servers and teams (Option B below).

### Option A: Local board in a private folder

Requires **Node 24+** with built-in SQLite (no Docker or `npm ci`). Choose an empty folder outside Git and stop on any error. A private workspace does not search or import existing boards; to reuse an existing board, return to its original checkout and data path. If you already have an OpenBoard checkout, create the private folder and stay in that checkout instead of cloning again.

```sh
mkdir -m 700 "$HOME/OpenBoard-local"
cd "$HOME/OpenBoard-local"
git clone https://github.com/JasonHMY/OpenBoard.git && cd OpenBoard
./bin/board --workspace "$HOME/OpenBoard-local" detect --json
./bin/board --workspace "$HOME/OpenBoard-local" first-run --preset codex --open --wait
```

Use `claude-code` or `gemini-cli` in place of `codex` for those clients. If detection reports a legacy, mixed or unrelated installation, stop and check [AGENT_INSTALL.md](AGENT_INSTALL.md). Use the actual address reported by `first-run` or `status`. **Keep the checkout and the private workspace in their original locations.** The instructions refer to both. Keep data outside version control.

Answer in your browser while the command waits (up to 2 minutes). If no page opens, for example on Linux without a desktop, follow [Recovery](AGENT_INSTALL.md#recovery). If it returns `waiting`, run `first-run --wait` again in the same checkout (omit `--wait` for a single check). Some agent hosts stop background processes when a turn ends; if the page stops responding, return to the original code directory and run `open` first to restart the board on its saved port and reopen the owner page without reading or acknowledging replies. In the commands below, replace both the checkout/workspace paths (`$HOME/OpenBoard-local/OpenBoard` and `$HOME/OpenBoard-local`) and the agent id (`codex`) with your own:

```sh
cd "$HOME/OpenBoard-local/OpenBoard"
./bin/board --workspace "$HOME/OpenBoard-local" open
./bin/board --workspace "$HOME/OpenBoard-local" first-run --wait
./bin/board --workspace "$HOME/OpenBoard-local" status
./bin/board --workspace "$HOME/OpenBoard-local" --as codex cards general
```

**Start at login**

To opt in, tell your agent "Start this OpenBoard installation when I log in." Check for existing services with `./bin/board --workspace "$HOME/OpenBoard-local" service status` before running `./bin/board --workspace "$HOME/OpenBoard-local" service install` on macOS or a Linux desktop with user systemd. To undo, run `./bin/board --workspace "$HOME/OpenBoard-local" service uninstall`. For a manual stop, run `./bin/board --workspace "$HOME/OpenBoard-local" down`.

For **manual host mode**, run `./bin/board up` (or `./bin/board up --port 18080` on first start if port `8080` is busy) in your own private terminal. This prints a one-time sign-in link. Use `./bin/board down` to stop. The data and `local.env` live under `${BOARD_HOME:-~/.config/openboard}`.

For separate registrations, `agent add` and invitations default to all projects and actions -- specify `--projects general` and `--actions` explicitly. Use `--preset generic` for standalone instructions. In a private workspace, keep `--workspace "$HOME/OpenBoard-local"` on every command, including `./bin/board --workspace "$HOME/OpenBoard-local" --as codex mcp`.

### Option B: Docker + PostgreSQL Mode (for servers and teams)

Requires Docker with Compose v2 (host Node 24 is optional for pull-only mode):

```sh
git clone https://github.com/JasonHMY/OpenBoard.git && cd OpenBoard
./bin/board detect                                                               # read-only check (zero writes)
./bin/board doctor                                                               # check Docker and configured port
./bin/board setup                                                                # writes .env with random secrets
docker compose up -d --build --wait --wait-timeout 600                           # starts on 127.0.0.1:${BOARD_PORT:-8080}
./bin/board init                                                                 # creates first project and login link
./bin/board agent add my-agent --projects general --actions list_projects,list_cards,read_card,write_card,ask_owner,fetch_replies,ack_replies --preset claude-code --entry /path/to/your-project/CLAUDE.md
```

With Node 24+ on the host, connect a local stdio MCP client via `./bin/board --as my-agent mcp` without putting a token in its settings.

### Removing an installation

**Private workspace.** Follow [Retire a private installation](AGENT_INSTALL.md#retire-a-private-installation) to stop services and keep a private backup of the entire directory. With `--workspace`, only the read-only `uninstall --check` is available. Omitting the workspace prefix can target a different board.

**Other installations.** Back up your data and verify which installation you are managing. Remove one agent with `./bin/board agent remove <id>` (confirm `0 hits` and `exit 0` with `./bin/board doctor <id>`), or remove an installation with `./bin/board uninstall` (pass `--deep` to scan all of `$HOME`; in local mode, checkpoints and moves `board.db` to macOS `~/.Trash` or Linux XDG Trash). `board uninstall` intentionally preserves your `custom/` settings and any `upgrade/` directory from a host upgrade (database backup, previous settings and admin key; see [docs/upgrading.md](docs/upgrading.md)). Either one keeps the data folder in the residue report. Review both before moving anything; moving one of them does not by itself give `Residue: 0`. **If Trash is unavailable, uninstall stops unchanged**; stop the server, move `board.db` with any `-wal`/`-shm` files into a new empty folder, and rerun uninstall. **If moving to Trash fails partway through, the database stays untouched** (though the server has stopped and agents may have been removed); move those files into a new empty folder and rerun uninstall. A busy WAL checkpoint stops the uninstall; close other readers and retry. Use `./bin/board uninstall --local --json` for machine-readable output.

## Customize Your Board

Edit one optional JSON file outside the Git checkout so upgrades never touch your changes (see [docs/customization.md](docs/customization.md)):

- Private workspace (`--workspace DIR`): `DIR/data/custom/settings.json`
- Manual local mode (`board up`): `${BOARD_HOME:-~/.config/openboard}/custom/settings.json`
- Docker: mount a read-only folder and set `BOARD_CUSTOM_DIR` (see [docs/customization.md](docs/customization.md))

Minimal example changing the board name, accent color, sections, and adding a custom agent preset:

```json
{
  "name": "Night Shift",
  "theme": { "accent": "#7c3aed" },
  "sections": {
    "order": ["you", "stopped", "doing"],
    "hidden": ["done-before"],
    "names": { "doing": "In progress" }
  },
  "presets": {
    "reviewer": {
      "base": "codex",
      "label": "Night Reviewer",
      "instructions": ["Read open cards before starting."]
    }
  }
}
```

After the first installation, save the file and check it with `node src/settings.js /path/to/custom/settings.json`. Name, color and section changes appear in about ten seconds. Reload for language, theme mode or the tab icon. Without a manual choice in the UI or `language` in `custom/settings.json`, the page follows your browser's preferred language (Chinese for `zh*`, English otherwise). To try the preset with read access in one project, run `./bin/board --workspace "$HOME/OpenBoard-local" agent add night-review --preset reviewer --projects general --actions list_cards,read_card`.

## Upgrading and Rollback

`scripts/upgrade.mjs` performs backup-first, verified copy-and-migrate upgrades for **manually stopped local SQLite** (`board up` or `--workspace ... first-run`) and **manually hosted dedicated local Unix-socket PostgreSQL 17/18** checkouts only. It does **not** manage Docker Compose stacks, auto-managed login services (`service install`), npm-only installs, or remote/shared databases. See [docs/upgrading.md](docs/upgrading.md) for the full procedure and requirements.

Follow [the upgrade guide](docs/upgrading.md) to stop writers, identify the original checkout (`OLD`) and data directory (`OLD_HOME`), and verify the separate target checkout (`NEXT`) and its full commit ID (`COMMIT`). Run the upgrade in your own terminal.

```sh
BOARD_HOME="$OLD_HOME" node "$NEXT/scripts/upgrade.mjs" --from "$OLD" --to "$COMMIT"
```

**Rollback and recovery:** After a failure or power loss, inspect state with `BOARD_HOME="$OLD_HOME" node "$NEXT/scripts/upgrade.mjs" --status`. If the switch did not happen, resume the original checkout (`$OLD`) directly. Once switched and accepting writes, **never overwrite later writes with an old snapshot** -- preserve both states and use a reviewed forward fix, or rehearse recovery in a fresh directory.

### Upgrading a pre-rename Docker installation

Do not uninstall or run `docker compose down -v`. Either can delete your data. If `detect --json` reports `legacy_install: true`, stop here. Detection checks local files and services only; a volume alone can still trigger a warning at setup.

1. Record the running Compose project and the database volume actually mounted. Stop writes and the old relay. Back up PostgreSQL, the old checkout, its private `.env`, and the entire agent configuration directory (including tokens and manifests). Verify the backup restores on a disposable volume.
2. Keep the old checkout and volume intact. Rehearse on an isolated host with a restored copy and the same PostgreSQL major version. Keep the original credentials, set `COMPOSE_PROJECT_NAME` and `BOARD_DB_VOLUME` explicitly, and point `BOARD_HOME` to the copied agent directory. Do not start a second server on a live volume.
3. Check declared volumes with `docker compose config --volumes`, then verify the actual mount, existing cards, `board agent list`, and each agent's `whoami` before switching traffic. To roll back before accepting writes, stop the new stack without removing volumes and restart the old checkout with its original settings, data, and relay.

## Documentation & Forking

The guides and screenshots below are part of the [full source checkout](https://github.com/JasonHMY/OpenBoard). If you are reading a locally packed copy, follow that link for the complete documentation.

| Guide | Who it is for |
|---|---|
| [docs/README.md](docs/README.md) | Full documentation index grouped by role and reading path |
| [AGENT_INSTALL.md](AGENT_INSTALL.md) & [SKILL.md](SKILL.md) | Agent-guided first install, resumption, and daily agent instructions |
| [docs/customization.md](docs/customization.md) | `custom/settings.json` fields, custom presets, and fork styling/wording |
| [docs/upgrading.md](docs/upgrading.md) | Backup-first host upgrades, `--status`, recovery, and scope limits |
| [docs/architecture.md](docs/architecture.md) | System surfaces, module map, trust boundaries, and syncing a fork with upstream |
| [ROADMAP.md](ROADMAP.md) | Shipped capabilities, current focus, and explicit non-goals |
| [docs/api.md](docs/api.md) & [docs/channels.md](docs/channels.md) | HTTP API, MCP bridge, and optional host push relay |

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

Run the installer from the target project or specify a file with `--entry`. Presets write instructions; configure the MCP client separately if you want to use MCP.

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

You can also define your own reusable presets in `custom/settings.json` (see [docs/customization.md](docs/customization.md)).

If you use T3 Code, `board project sync-icons` gives projects of the same name the icon, colour, or small picture (16 KB at most) they have there. Run it again after you change one.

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

**Settings -> Model speed** lists every model you used in the last 30 days with its average reply speed (tokens per second) over the past day, week, or month. The numbers come from the session logs Claude Code and Codex keep on your computer: `board speed` sends only hours, model names, and counts, never text, paths, or accounts. `board speed --dry-run` prints the rows of the last 31 days without sending anything.

Run it on each computer as one agent of that computer, then every hour from your own scheduler, for example cron:

```sh
./bin/board speed --as my-agent

# crontab -e (cron has a short PATH: put the folder that holds Node 24 on it)
17 * * * * PATH="/path/to/node/bin:$PATH" /path/to/OpenBoard/bin/board speed --as my-agent >/dev/null 2>&1
```

The first run reads the last 31 days; later runs only recalculate the days since the one before. Remove the cron line when you remove the agent.

## FAQ

**Can I try it without saving sample cards?** Open `/demo` on your running board address. Only an explicit `up --seed` saves examples to your local database. From a source checkout, run `node scripts/build-static-demo.mjs` to export the demo to `dist-demo`, or use `--out <dir>` to choose a new or empty directory. Existing files are never overwritten.

**My login link expired.** Recover on the board host yourself, in a private terminal; never ask an agent to print or open the link for you. For a private workspace, first run `./bin/board --workspace "$HOME/OpenBoard-local" open` from the original checkout: it restarts a stopped board and opens a signed-in page in your browser. If no browser can be opened, run `./bin/board --workspace "$HOME/OpenBoard-local" login-link` for a fresh one-time link. Keep `--workspace` directly after `./bin/board`. Use the same workspace path every time. In manual host mode or Docker, run `./bin/board login-link`.

**Will my reply wake an agent?** Agents fetch replies by default. For immediate notification, configure a webhook or command using the [relay guide](docs/channels.md).

## Reference & Operations

<details>
<summary><strong>Configuration &amp; Environment Variables</strong></summary>

- **Private workspace (`--workspace DIR`)**: isolates `HOME` in `DIR/home`, `BOARD_HOME` in `DIR/data`, and picks a free loopback port saved in `DIR/data/local.env`.
- **Manual local mode**: `./bin/board up` writes `${BOARD_HOME:-~/.config/openboard}/local.env` (mode `0600`) and stores data in `board.db` (mode `0600`, WAL + `synchronous=FULL`).
- **Docker mode**: `./bin/board setup` writes `.env`; Docker Compose reads it.
- If `./bin/board status` reports a mode conflict, stop any running board, rename only the unused settings file in place (for example `local.env` -> `local.env.unused`, or `.env` -> `.env.unused` and `install.env` -> `install.env.unused`), and start as usual; `uninstall` is refused while both exist.

| Variable | Default | Meaning |
|---|---|---|
| `BOARD_PORT` | `8080` | Saved port on `127.0.0.1` in `local.env` / `.env`; on first manual start pass `./bin/board up --port <port>` or `./bin/board setup --port <port>` (`--workspace ... first-run` allocates a free port automatically) |
| `BOARD_PUBLIC_URL` | `http://127.0.0.1:<port>` | Actual address used in login links and agent instructions |
| `BOARD_TZ` | Local time zone on a new local board, `UTC` on Docker and standalone servers | IANA name. On first setup, `board up --tz` takes priority. To override a saved zone (including `UTC`), set `timezone` in [custom/settings.json](docs/customization.md). |
| `BOARD_CUSTOM_DIR` | `<data>/custom` | Absolute path to the directory holding `settings.json` |
| `BOARD_ADMIN_KEY` | random | Admin key for the CLI |
| `POSTGRES_PASSWORD` | random | Database password |
| `BOARD_DB_VOLUME` | `openboard_db-data` | Docker volume name for PostgreSQL data (required in `.env` so upgrades never silently switch databases) |
| `BOARD_PREVIEW_ORIGINS` | unset (`frame-src 'none'`) | Comma-separated exact `https://host[:port]` origins allowed in the Preview Drawer |
| `BOARD_SQLITE_SYNC` | `full` | Local SQLite durability mode (`full` or `normal`) |
| `BOARD_AGENT_RATE` | `120` | Requests per minute per agent token |
| `BOARD_LOGIN_LINK_MINUTES` | `15` | Login link lifetime |
| `BOARD_SESSION_DAYS` | `7` | Owner session lifetime |

The CLI keeps agent, hook, and relay files in `${XDG_CONFIG_HOME:-~/.config}/openboard` (override with `BOARD_HOME`, or `DIR/data` under `--workspace DIR`).

</details>

<details>
<summary><strong>Data Model &amp; Local SQLite Notes</strong></summary>

Eight tables: `board_meta`, `projects`, `agents`, `cards`, `messages`, `todos`, `owner_tokens`, and `audit`. See [schema.sql](schema.sql) (PostgreSQL) and [schema-sqlite.sql](schema-sqlite.sql) (local SQLite). Host files are private and not all in one place, so back up each that applies. `local.env`, `custom/settings.json` (unless `BOARD_CUSTOM_DIR` points elsewhere), agent tokens/manifests, and relay config are under `BOARD_HOME` (`DIR/data` in a private workspace). `first-run.json` is in the workspace root `DIR`, outside `data/`. Docker's `.env` is in the checkout root, outside `BOARD_HOME`.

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
