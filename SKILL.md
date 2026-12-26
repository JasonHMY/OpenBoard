---
name: openboard-setup
description: Set up self-hosted OpenBoard on this machine, register the current AI agent, verify end-to-end card and reply flow, and hand over clean uninstall commands. Use when a user says "I want to use OpenBoard", "I want to use this Board", "set up OpenBoard", or asks to connect their Claude Code, Codex, Cursor, Gemini CLI, T3 Code, or OpenBot workspace to OpenBoard.
---

# OpenBoard Setup Skill (for AI Agents)

Follow these steps in order from the repository root. Stop and report the exact error if any step exits non-zero.

## Safety rules

- Never print, paste, or commit any token (`wba_*`, `wbl_*`, `wbs_*`, `wbi_*`) or `.env` secret.
- Never pipe downloads into a shell. Every script runs from this checked-out repository.
- Never open the owner's one-time login link yourself (opening it consumes it).
- Never modify global client config files (`~/.claude/settings.json`, `~/.codex/config.toml`) unless the user explicitly asks to enable the optional reminder hook.

## Step 1: Detect environment (read-only, zero writes)

```sh
./bin/board detect --json
```

- `detect --json` creates zero files and works with or without Node 24. If `legacy_install` is true, stop and follow the pre-rename migration notes in README.md. Note `local_sqlite_supported`, `recommended_mode` (`local` or `docker`), `docker`, `compose`, `node24`, `clients`, and `recommended_preset`.

## Step 2: Start the board and hand over the owner login link

### If `recommended_mode` is `local` (Node 24+, zero Docker, zero `npm ci`):

```sh
./bin/board up
./bin/board doctor
```

- Pass `--port <free-port>` to `up` if port `8080` is busy.
- `up` initializes `${BOARD_HOME:-~/.config/openboard}/local.env` and `board.db` (both `0600`), starts the local server on `127.0.0.1:<port>`, ensures project `general` exists, and prints a one-time login link (`http://127.0.0.1:<port>/login#t=wbl_...`).
- Confirm `./bin/board doctor` prints `ok    local server is running and healthy on 127.0.0.1:<port>`.
- Send the printed one-time login link directly to the user (never open it yourself; regenerate anytime with `./bin/board login-link`).
- Optional auto-start on login: `./bin/board service install`.

### If `recommended_mode` is `docker` (Docker + PostgreSQL):

```sh
./bin/board doctor
./bin/board setup
docker compose up -d --build --wait --wait-timeout 600
./bin/board doctor
./bin/board init
```

- Pass `--port <free-port>` to `setup` if port `8080` was busy.
- Confirm `./bin/board doctor` prints `ok    the board is running and healthy on 127.0.0.1:<port>`.
- Send the one-time login link printed by `./bin/board init` directly to the user. Remind them it expires in 15 minutes and can be regenerated with `./bin/board login-link`.

## Step 3: Register this agent with a preset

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
./bin/board agent add <agent-id> --projects general --preset cursor --entry "/path/to/project/.cursor/rules/openboard.mdc"
```

- For `openbot` or `generic`, omit `--entry`. OpenBoard creates a standalone file under `${BOARD_HOME:-~/.config/openboard}/agents/`.
- For a custom client, pass `--kind <kind>` and `--entry <file>` instead of a preset.
- Optional reminder hook (only if the user wants turn-end reminders): add `--with-hook` (and `--hook-config <path>` to register in a specific JSON or TOML config file with reversible undo).

## Step 4: Verify end-to-end card write and readback

Run `./bin/board --as <agent-id> whoami` and check the id, projects and actions. Only run the example below if the agent has both `write_card` and `read_card` in `general` (or substitute another allowed project). Otherwise skip the example and verify only the allowed actions. Do not expand access for this check.

Replace every agent id placeholder with the same id. On a rerun, read the existing check card first. If it exists, verify it without overwriting it.

```sh
./bin/board --as <agent-id> card write general setup-check-<agent-id> --base new \
  --title "OpenBoard setup verified" \
  --state done --look \
  --body "Initial OpenBoard check succeeded from <agent-id>." \
  --step "Start board:done" --step "Register agent:done"
./bin/board --as <agent-id> card read general setup-check-<agent-id>
```

- Confirm `card write` exits `0` with `"status": "adopted"`, and `card read` exits `0` returning the saved card (`"title": "OpenBoard setup verified"`).
- When you add progress to a card later, put it at the end of the body as a new line that starts with the time, `HH:MM` or `MM-DD HH:MM`. The page then opens on the latest entry and folds the earlier ones.

## Step 5: Optional host push wakeup (requires host Node 24)

`pull` is the default and works everywhere (including Docker-only machines). Only configure host push wakeup if the user asks for automatic wakeup and `./bin/board detect --json` reported `"host_relay_supported": true`:

- **`pull` and `push-webhook`** are automatically verified end-to-end by the test suite.
- **`push-t3` and `push-openbot`** require a local host delivery helper command and an explicit non-empty `--destinations` allowlist configured by the machine owner.

Example for a local webhook target:

```sh
./bin/board relay target add local-hook --type webhook \
  --url http://127.0.0.1:9000/hook --allow-local-http --agents <agent-id>
./bin/board agent route <agent-id> --channel push-webhook --route '{"target":"local-hook"}'
./bin/board relay once
./bin/board relay start
```

See [docs/channels.md](docs/channels.md) for `push-t3`, `push-openbot`, HMAC signing (`--secret-env` / `--secret-file`), and `launchd` / `systemd` service commands.

## Step 6: Hand over daily commands and zero-residue uninstall

Tell the user:

- Open the board with the login link from Step 2 (supports light/dark themes, English/Chinese, inline `Needs you` replies, bottom Task Composer, `Cmd+K` jump, and `?` shortcuts).
- Check board status anytime with `./bin/board status`; stop or restart local mode with `./bin/board down` and `./bin/board up`.
- Repeat step 3 for each additional local agent, or invite remote agents with `./bin/board invite --projects general`.
- An invited agent leaves with `./bin/board leave --as <id>`. If registration was not confirmed, check with the owner before retrying.
- As the administrator, remove one agent with `./bin/board agent remove <id>`. Check the exit code and the final `doctor` result. If it reports hits, follow [the uninstall checks](AGENT_INSTALL.md#6-hand-over-the-uninstall-commands) before claiming success.
- Remove everything from this machine: `./bin/board uninstall` (stops any shared relay and local server first, checkpoints WAL and moves `board.db` to Trash or permanently deletes it if Trash is unavailable or the move fails, and ends with `Residue: 0`), then delete the checkout folder.
