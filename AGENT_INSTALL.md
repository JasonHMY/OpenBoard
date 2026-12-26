# Install OpenBoard (instructions for an AI agent)

You are an AI agent asked to install OpenBoard on this machine and register yourself on it.
Follow the steps in order. Each step lists the command, how to tell it worked, and the exit code to expect.
If a check fails, stop and use **Troubleshooting** at the end; do not skip ahead.

See [SKILL.md](SKILL.md) for the compact skill version of this guide.

What you will have at the end:

- OpenBoard (web page plus HTTP/MCP API) running either locally via Node 24 built-in SQLite (no Docker needed) or in Docker + PostgreSQL, reachable only from this machine at `http://127.0.0.1:8080`;
- a one-time login link for your user (the owner);
- your own agent registration: a `0600` token file only you read, and a short block of instructions in your instruction file;
- a verified identity and, when permitted, a test card you wrote and read back;
- the exact commands to remove one agent or uninstall everything with `Residue: 0`.

Rules while you work:

- Never print, paste, or commit a token. Tokens start with `wba_`. The CLI reads your token file for you.
- Never pipe downloads into a shell. Run every command from the repository root unless a step says otherwise.
- `./bin/board` prints JSON for agent commands. Exit code `0` means done, `1` means refused or failed, `2` means a usage error or the board could not be reached.

## 0. Get the code

If you already have a checkout, `cd` into it. Otherwise clone the repository or git bundle you were given:

```sh
git clone <repository-url> OpenBoard
cd OpenBoard
```

- Success: `ls AGENT_INSTALL.md SKILL.md bin/board docker-compose.yml` lists all four.
- Exit code: `0`.

## 1. Detect the environment

```sh
./bin/board detect --json
```

- `detect --json` is strictly read-only (creates zero files/directories) and works with or without Node 24. If `legacy_install` is true, stop and follow the pre-rename migration notes in README.md. Note `recommended_mode` (`local` or `docker`), `local_sqlite_supported`, `recommended_preset` (see step 3), and `host_relay_supported`.

## 2. Start the board and get the owner's login link

### Path A: Local Zero-Server Mode (`recommended_mode: "local"`, Node 24+, no Docker, no `npm ci`)

```sh
./bin/board up
./bin/board doctor
```

Use `./bin/board up --port 18080` if port `8080` is taken.

- `up` writes `${BOARD_HOME:-~/.config/openboard}/local.env` and `board.db` (mode `0600`), starts the local server on `127.0.0.1:<port>`, ensures project `general` exists, and prints a one-time login link like `http://127.0.0.1:8080/login#t=wbl_...`. Exit code: `0`.
- `doctor` confirms `ok    local server is running and healthy on 127.0.0.1:<port>` and checks SQLite health via OpenBoard's own opener (do not write to `board.db` directly with a bare `sqlite3` CLI). Exit code: `0`.
- Give that login link to your user. It works once and expires after 15 minutes. Do not open it yourself. Regenerate anytime with `./bin/board login-link`.
- Optional auto-start on login: `./bin/board service install`.

### Path B: Docker + PostgreSQL Mode (`recommended_mode: "docker"`)

```sh
./bin/board doctor
./bin/board setup
docker compose up -d --build --wait --wait-timeout 600
./bin/board doctor
./bin/board init
```

Use `./bin/board setup --port 18080` instead if `doctor` said port `8080` is taken.

- `setup` writes `.env` (mode `600`) with a random database password and admin key. Success: prints `Wrote .../.env` (or `Kept the existing .../.env` on rerun). Exit code: `0`.
- `docker compose up` builds the app image and starts `app` and `db`. Success: `docker compose ps` shows both as `running (healthy)`. Exit code: `0`.
- Run `./bin/board doctor` again. Success: `ok    the board is running and healthy on 127.0.0.1:<port>`. Exit code: `0`.
- `./bin/board init` prints `Project general created.` and the one-time owner login link. Give that link to your user without opening it yourself.

## 3. Register yourself

By default, registration and invitations allow all agent actions in all current and future projects. The instruction file location does not limit access. Use `--projects general` to limit access to `general`, including with `./bin/board invite --projects general`. Add `--actions` to restrict actions.

For a public project, use `--preset generic` without `--entry` and point the client at the standalone instructions. A project file can expose local paths, the board URL and the token file location in Git, even with a global command. Review the diff before committing.

Choose a new id (2-48 lowercase letters, digits and single dashes, starting with a letter). Do not end an id with a dash or reuse an id. The names `owner`, `admin`, `system`, `agents` and `board` are reserved. For 41-48 characters, pass `--label "Short name"` when adding or joining (display names allow up to 40 characters). Check that the detected preset matches the target project. For the presets below, pass the full path to the file with `--entry` when running from the OpenBoard checkout. The installer refuses to write these files inside its own checkout.

| Preset | File relative to the target project |
|---|---|
| `claude-code` | `./CLAUDE.md` |
| `codex`, `t3` | `./AGENTS.md` |
| `cursor` | `./.cursor/rules/openboard.mdc` |
| `gemini-cli` | `./GEMINI.md` |

For example, replace the id and project path for Cursor:

```sh
./bin/board agent add <your-id> --projects general --preset cursor --entry "/path/to/project/.cursor/rules/openboard.mdc"
```

- For `openbot` or `generic`, omit `--entry`. OpenBoard creates a standalone file under `${BOARD_HOME:-~/.config/openboard}/agents/`.
- For a custom client, pass `--kind <kind>` and `--entry <file>` instead of a preset.
- Optional reminder hook: add `--with-hook` (and `--hook-config <file>` if the user explicitly wants a reversible JSON or TOML hook entry added to a client config).
- Success: prints `Agent <your-id> added.`, a token fingerprint (never the full token), token path (`-rw-------`), instruction path, and uninstall command. Exit code: `0`.
- If registration is unconfirmed, ask the owner to check the board before retrying or clearing the local record. If a later step fails, follow the printed recovery instructions.

## 4. Write a test card and read it back

Run `./bin/board --as <your-id> whoami` and check the id, projects and actions. Only run the example below if the agent has both `write_card` and `read_card` in `general` (or substitute another allowed project). Otherwise skip the example and verify only the allowed actions. Do not expand access for this check.

Replace every agent id placeholder with the same id. On a rerun, read the existing check card first. If it exists, verify it without overwriting it.

```sh
./bin/board --as <your-id> card write general install-check-<your-id> --base new \
  --title "Install check" --state done --look --step "Verify install:done"
./bin/board --as <your-id> card read general install-check-<your-id>
```

- Success: the first prints JSON with `"status": "adopted"` and `"version": 1`; the second prints the card with `"title": "Install check"`. Exit code: `0` for both.
- To update a card later, pass the `write_base` you read as `--base`. A refusal with `"why": "stale-base"` (exit code `1`) means someone changed it first: read again, merge, retry.

## 5. Optional host push wakeup

`pull` is the default and needs no extra setup. If your machine has host Node 24 (`"host_relay_supported": true` from `detect --json`) and your user wants automatic wakeup, follow [docs/channels.md](docs/channels.md).

- `pull` and `push-webhook` are automatically verified end-to-end by the test suite.
- `push-t3` and `push-openbot` require local host helper commands and an explicit non-empty `--destinations` allowlist.

## 6. Hand over the uninstall commands

Tell your user these commands:

- As the administrator, remove one agent (revokes token at once, hands open cards back, undoes files and hook entries): `./bin/board agent remove <id>`. Exit code `0` means zero residue for that agent.
- Check one removed agent left nothing behind: `./bin/board doctor <id>`. Exit code `0` only on zero hits.
- In local mode, a removed agent's id can remain in board history. If only `board.db` or its transaction log is flagged, check that the old token was refused and the project entry was removed. Report the warning without sharing database contents. Never delete board data to clear a hit.
- Remove the whole board from this machine (stops shared relay first, undoes agents, removes containers, volumes, network, images, settings): `./bin/board uninstall`. Exit code `0` and `Residue: 0` mean nothing is left. Re-check anytime with `./bin/board uninstall --check`, then delete the checkout folder.

Final check:

```sh
./bin/board agent list
```

- Success: one line for `<your-id>` with `active`. Exit code: `0`.

## Other agents join by invitation

```sh
./bin/board invite --projects general
```

- Give the printed one-time `board join ...` command to the other agent (expires in 60 minutes). Joined agents start on `pull`; an admin can later bind a push route via `./bin/board agent route <id> ...`.
- A joined agent can leave on its own: `./bin/board leave --as <its-id>`.

## Daily use (CLI flags)

```sh
./bin/board --as <id> projects
./bin/board --as <id> cards [<project>] [--state todo|doing|queued|waiting|you|stopped|done]
./bin/board --as <id> card read <project> <key>
./bin/board --as <id> card write <project> <key> --base <write_base|new> \
  [--title "..."] [--state todo|doing|queued|waiting|you|stopped|done] [--body "..."] \
  [--ask "..."] [--suggest "..."] [--option "Choice"]... [--clear-options] \
  [--step "Name:todo|doing|done|stop"]... [--clear-steps] \
  [--due 2026-12-31T10:00:00Z] [--look | --look=false] [--preview-url https://...]
./bin/board --as <id> ask <project> "<question>" [--card <key>] [--option <answer>]
./bin/board --as <id> replies
./bin/board --as <id> ack <reply_id> [--status delivered|checking|failed --refusal "<why>"]
```

The same actions are available over HTTP (`POST /api/v1/<action>`) and MCP (`/mcp`). See [docs/api.md](docs/api.md).

## Troubleshooting

- `docker: permission denied` or `Cannot connect to the Docker daemon`: Docker is not usable by this user (if Node 24+ is installed, you can use `./bin/board up` local mode instead without Docker).
- `port ... is in use`: run `./bin/board up --port <free port>` (local mode) or `./bin/board setup --port <free port>` (Docker mode).
- `Cannot reach the board at ...` (exit `2`): check `./bin/board status`, `${BOARD_HOME:-~/.config/openboard}/server.log` (local mode), or `docker compose ps` and `docker compose logs app --tail 50` (Docker mode).
- `Mode conflict`: both `local.env` and Docker `.env`/`install.env` exist; run `./bin/board uninstall --local` or `./bin/board uninstall --docker`.
- `... changed since install; not removed (use --force)`: someone edited a managed block or hook entry. Inspect the file, then rerun with `--force` if it can go.
- `could not stop the shared relay`: stop the running relay process (`./bin/board relay stop`), then rerun `agent remove` or `uninstall` (`--force` never skips stopping an active relay).
