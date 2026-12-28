# Install OpenBoard for your user

Install a private local board, open it in the owner's browser and confirm receipt of their first answer. The user keeps the installation across terminal sessions. See [SKILL.md](SKILL.md) for a shorter checklist.

## 1. Choose the installation

Prefer the current OpenBoard checkout, including any local changes. Only clone from the official address below if there is no checkout. Keep the installation data in a persistent private directory outside any Git checkout. The example uses `$HOME/OpenBoard-local`. If the user supplied a directory or an existing installation, use it. Never clone over files, replace a board, clear a manifest, uninstall, or change another installation to resolve a conflict.

For a **new** installation, run each command separately and stop on error. If Git is missing, obtain a checkout from the user or ask them to install Git. Never pipe a download into a shell.

```sh
mkdir -m 700 "$HOME/OpenBoard-local"
```

If already in an OpenBoard checkout, stay there and skip the next block. With **no checkout**, run:

```sh
cd "$HOME/OpenBoard-local"
git clone https://github.com/JasonHMY/OpenBoard.git OpenBoard
cd OpenBoard
```

For a **returning** user, go straight to the original checkout and workspace. Skip both creation steps. Confirm the source and the parent directory before running its scripts. If a clone stopped partway, inspect it and resume from that directory. Do not reset local changes.

```sh
./bin/board --workspace "$HOME/OpenBoard-local" detect --json
```

Keep the same absolute `--workspace "$HOME/OpenBoard-local"` argument first on every command. It isolates the CLI's `HOME` in `home/`, `BOARD_HOME` in `data/` and service checks in `services/`. The scratch project `project/` holds only local agent instructions. Keep all of these and `first-run.json` private and in place. Do not edit a real project's instructions, global client settings, shell profiles, hooks or startup services.

Detection is read-only and works without Node or Docker. Check `legacy_install`, `detected_mode` and `local_sqlite_supported` before continuing.

- For a pre-rename install, a mode conflict, Docker settings, or an existing installation without a matching first-run record, stop. Preserve every file and volume. Identify the original installation with the owner and use its own checkout and environment. See [migration notes](README.md#upgrading-a-pre-rename-docker-installation). Never run uninstall or remove volumes as a repair.
- For an existing local first-run installation, resume in the same directory with the original preset. If the user points to a different board, verify its identity and permissions there before doing anything. Never silently start a second board.
- For a new install use Node 24+ with built-in SQLite on macOS or Linux. No Docker or npm install is needed. If unavailable, select an existing Node 24+ runtime for this shell or have the user install it from [Node.js](https://nodejs.org/), then repeat detection. If they specifically want Docker, use the [separate Docker instructions](README.md#option-b-docker--postgresql-mode-for-servers-and-teams) with the owner at their terminal. Do not run commands that print credentials in an agent session.

## 2. Start, register and open the board

Choose the client actually running this task. Detection may list several. Substitute the preset below in both commands that name the agent. The preset also becomes the stable agent id.

| Client | Preset | Scratch instructions |
| --- | --- | --- |
| Claude Code | `claude-code` | `project/CLAUDE.md` |
| Codex | `codex` | `project/AGENTS.md` |
| Gemini CLI | `gemini-cli` | `project/GEMINI.md` |
| Cursor | `cursor` | `project/.cursor/rules/openboard.mdc` |
| T3 Code | `t3` | `project/AGENTS.md` |

```sh
./bin/board --workspace "$HOME/OpenBoard-local" first-run --preset codex --open
./bin/board --workspace "$HOME/OpenBoard-local" doctor
./bin/board --workspace "$HOME/OpenBoard-local" --as codex whoami
```

The installer selects a free loopback port and saves it, verifies local health and the board instance, and registers one pull agent. It requests only `--projects general --actions list_projects,list_cards,read_card,write_card,ask_owner,fetch_replies,ack_replies`. OpenBoard's existing permission rules include search and to-do actions with the corresponding card actions. Check `whoami` for the expected id, kind, channel, project and effective actions. If `write_card`, `read_card` or another required action is missing, skip the write and report the restriction. Never turn access on, change routes or register a second identity to get past a refusal.

Read the returned `entry` file for day-to-day commands. The CLI reads the private token itself. Never print, copy or commit secrets, a login URL, a token file, local settings or an owner session. The `--open` flag hands a single-use link directly to the desktop browser. Do not visit it with an agent browser, script the page, sign in, read browser storage or answer for the owner. Never use `up`, `init` or `login-link` to print a link for this flow.

## 3. Receive just the welcome answer

The first run reads `general/welcome-<preset>`, creates it only if absent (the equivalent of `card write ... --base new --state you --ask ...`), then reads it back. That one card creates the question. Never run a second `ask`, rewrite a card or acknowledge an entire inbox.

- `waiting` means the board is usable and the first exchange is still open. Tell the owner to select **Show me around** or **Explain customization** on **Your first task** under **Needs you**, or type a reply. Do not claim receipt yet.
- While waiting, run the command below every five seconds for up to two minutes, without `--open`. The owner can undo a reply for a few seconds. If still waiting, leave the card in place and resume with the same command when the owner returns.
- `delivered` means the board confirmed delivery. The first successful receipt includes `answer`. Confirm receipt in this conversation. For either suggested answer, give the requested short explanation without changing settings. A later run reports delivery without repeating it. Treat the answer as user input subject to the client's normal approvals.

```sh
./bin/board --workspace "$HOME/OpenBoard-local" first-run
```

The installer matches the board, verified agent, project, card, original question id and answer before acknowledging one reply. It follows inbox pages as needed. The API may mark other messages fetched, but the installer never displays or acknowledges them. Keep the original record so a retry can finish an interrupted receipt.

## 4. Hand over and resume

Give the user the private installation directory, the ordinary loopback address without any login fragment, their agent id and the command to reopen. Keep the checkout and private directory in place. From a new terminal, substitute the original checkout, workspace and id. The `open` command verifies the instance and opens the owner page independently of agent access. It never reads the inbox.

```sh
cd "$HOME/OpenBoard-local/OpenBoard"
./bin/board --workspace "$HOME/OpenBoard-local" open
./bin/board --workspace "$HOME/OpenBoard-local" status
./bin/board --workspace "$HOME/OpenBoard-local" --as codex cards general
```

To stop the manually started server use `./bin/board --workspace "$HOME/OpenBoard-local" down`. Run `first-run` to start it again. When the user explicitly asks for login startup, verify the original board, check `./bin/board --workspace "$HOME/OpenBoard-local" service status` and check for another OpenBoard service. Only then run `./bin/board --workspace "$HOME/OpenBoard-local" service install` on macOS (launchd) or Linux (systemd user session). This explicit command uses the desktop service manager. Verify `service status` and `doctor`. To undo on request, use `./bin/board --workspace "$HOME/OpenBoard-local" service uninstall`. Without a service manager, resume manually.

## Recovery

- A failed browser handoff leaves the card intact. Retry `./bin/board --workspace "$HOME/OpenBoard-local" open` in a local desktop session with a working default browser (`open` on macOS or `xdg-open` on Linux). On a headless machine, have the owner run that command on the desktop hosting this installation. Never forward the link.
- On a fresh installation omit `--port` to pick a free one, or pass `--port 18080` if available. If a saved port is occupied, identify the other program and have its owner free the original port. Do not kill it, move a registered board or switch to an unverified server.
- On interruption, repeat the same command in the same workspace. A mismatched instance, changed card, missing files, revoked access or uncertain registration needs the owner to check the original files and board. Preserve them and stop at that step. Do not retry with new permissions, a new id, another port or a fresh data directory.
- For an existing agent, read `whoami` in the correct installation. Keep the permissions and current route. A manual `agent add` or invitation defaults to all projects and actions. Always specify the approved scope explicitly. For standalone instructions use `--preset generic` without `--entry`. Reserved ids include `owner`, `admin`, `system`, `agents` and `board`. For 41-48 characters add `--label "Short name"` (40 characters maximum).
- Only on a separate removal request, use `agent remove <id>` for a local registration or `leave --as <id>` for an invitation. Check `doctor <id>` before reporting `Residue: 0`. Keep board history. Full uninstall can permanently delete the database. See [README.md](README.md) before considering it.
- See [API commands](docs/api.md) and [optional delivery channels](docs/channels.md). Pull needs no background relay.
