# Install OpenBoard for your user

Install a private local board, open it in the owner's browser and confirm receipt of their first answer. The user keeps the installation across terminal sessions. See [SKILL.md](SKILL.md) for a shorter checklist.

## 1. Choose the installation

First distinguish an existing board from a new private installation. `--workspace` sees only the selected directory. It neither searches default settings or old services nor imports previous cards. An empty directory says nothing about previous data. If the user expects an existing board, use its original checkout and settings. If the path is unknown, ask for it before creating anything. Never clear a manifest, remove an agent or uninstall to fix setup.

For a new board prefer the current OpenBoard checkout, including local changes. Keep the data in a persistent private directory outside any Git checkout. Substitute the user's chosen path for `$HOME/OpenBoard-local` throughout.

Run each command separately and stop on error. If Git is missing, obtain a checkout from the user or ask them to install Git. Never pipe a download into a shell.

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

Choose the AI client running this task. In T3 Code, follow the underlying client. Claude Code uses `claude-code`, Codex uses `codex`, and Gemini CLI uses `gemini-cli`. Use `t3` only for a T3-native installation. A model name or the list of installed apps alone does not identify the client. `recommended_preset` from detection follows the shell marker of the running Claude Code, Codex, Gemini CLI or Cursor. Without any marker it names a client only when exactly one is found installed (never T3 Code), which does not prove that client is running. In all other cases it is `generic`, including conflicting markers. `first-run` does not accept `generic`: choose from the table below, and ask the user if you cannot tell. Substitute the preset for `codex` below. It becomes the stable agent id. For an existing installation keep its original id even if the current model differs.

| Client | Preset | Scratch instructions |
| --- | --- | --- |
| Claude Code | `claude-code` | `project/CLAUDE.md` |
| Codex | `codex` | `project/AGENTS.md` |
| Gemini CLI | `gemini-cli` | `project/GEMINI.md` |
| Cursor | `cursor` | `project/.cursor/rules/openboard.mdc` |
| T3 Code | `t3` | `project/AGENTS.md` |

Tell the owner to answer **Your first task** under **Needs you** when the browser opens. They can choose **Show me around**, **Explain customization** or enter their own reply. Run the installer in the foreground. Give it time to start and wait for up to 120 seconds (allow at least 150 seconds for the command). If the tool returns a running process, stay with that process until it finishes.

If only the browser fails to open, for example on a computer without a desktop, `first-run` exits with code 2 and prints no JSON. The message says `This is not a failed install`, what is saved and the owner's next commands. Do not stop the setup or reinstall. Pass the message to the owner, continue with the checks below and resume with `first-run --wait` once the owner can open the board. Any other error still stops the setup.

The welcome card follows the page language. The agent receives the original English option value even when the owner clicks a Chinese button. Free text is sent as written.

```sh
./bin/board --workspace "$HOME/OpenBoard-local" first-run --preset codex --open --wait
./bin/board --workspace "$HOME/OpenBoard-local" doctor
./bin/board --workspace "$HOME/OpenBoard-local" --as codex whoami
```

The installer selects a free loopback port and saves it, verifies local health and the board instance, and registers one pull agent. It requests only `--projects general --actions list_projects,list_cards,read_card,write_card,ask_owner,fetch_replies,ack_replies`. OpenBoard's existing permission rules include search and to-do actions with the corresponding card actions. Check `whoami` for the expected id, kind, channel, project and effective actions. If `write_card`, `read_card` or another required action is missing, skip the write and report the restriction. Never turn access on, change routes or register a second identity to get past a refusal.

A new local board saves the computer's time zone unless you set `BOARD_TZ` first. Only `board up` accepts `--tz`. Keep any existing `local.env`, including a saved `UTC`. See [customization](docs/customization.md) to change the display time zone.

Use the returned `entry` for daily work after the welcome exchange. During setup use only `first-run` to handle the answer. Do not run `replies` or `ack` separately. The CLI reads the private token itself. Never print, copy or commit secrets, a login URL, a token file, local settings or an owner session. The `--open` flag hands a single-use link directly to the desktop browser. Do not visit it with an agent browser, script the page, sign in, read browser storage or answer for the owner. Never use `up`, `init` or `login-link` to print a link for this flow.

## 3. Receive just the welcome answer

The first run reads `general/welcome-<preset>`, creates it only if absent (the equivalent of `card write ... --base new --state you --ask ...`), then reads it back. That one card creates the question. Never run a second `ask`, rewrite a card or acknowledge an entire inbox.

- `--open` opens the browser once. `--wait` watches the welcome card until the reply is available after its undo window. The CLI returns one JSON result. Ctrl+C pauses the wait.
- `delivered` confirms receipt. The first successful result includes `answer`. Confirm it in this conversation. For an offered choice, give the requested explanation without changing settings. Follow normal approvals for any requested work.
- `waiting` leaves the same question open. Resume with the command below when the owner returns. For a single immediate check omit `--wait`. To bound a shorter wait use `--wait=SECONDS` (1 to 120).

```sh
./bin/board --workspace "$HOME/OpenBoard-local" first-run --wait
```

The answer comes from the agent's card read. The installer matches the reply id in the local audit trail and acknowledges that id only. It never claims other replies or tasks. If another session already acknowledged the answer, only the same agent and exact reply with a confirmed `delivered` receipt count. For a mismatch, use `open` and have the owner check delivery on the original card. Keep the installation record.

## 4. Hand over and resume

Give the user the private installation directory, the ordinary loopback address without any login fragment, their agent id and the command to reopen. Keep a persistent checkout and private directory. Some agents clean up temporary processes when a turn ends. If the page stops responding, use the original checkout, workspace and id in a regular terminal. The `open` command restarts the local server if needed and opens the owner page without reading replies. Resume a pending first exchange with `first-run --wait`. In the examples below, replace both the checkout/workspace paths (`$HOME/OpenBoard-local/OpenBoard` and `$HOME/OpenBoard-local`) and the agent id (`codex`) with the user's actual paths and preset.

```sh
cd "$HOME/OpenBoard-local/OpenBoard"
./bin/board --workspace "$HOME/OpenBoard-local" open
./bin/board --workspace "$HOME/OpenBoard-local" first-run --wait
./bin/board --workspace "$HOME/OpenBoard-local" status
./bin/board --workspace "$HOME/OpenBoard-local" --as codex cards general
```

To stop the manually started server use `./bin/board --workspace "$HOME/OpenBoard-local" down`. Run `first-run` to start it again. When the user explicitly asks for login startup, verify the original board, check `./bin/board --workspace "$HOME/OpenBoard-local" service status` and check for another OpenBoard service. Only then run `./bin/board --workspace "$HOME/OpenBoard-local" service install` on macOS (launchd) or Linux (systemd user session). This explicit command uses the desktop service manager. Verify `service status` and `doctor`. To undo on request, use `./bin/board --workspace "$HOME/OpenBoard-local" service uninstall`. If service installation fails, check `service status` and use `open` to restart manually. A restored definition does not mean the service is running.

## Recovery

- A failed browser handoff leaves the card intact. Retry `./bin/board --workspace "$HOME/OpenBoard-local" open` in a local desktop session with a working default browser (`open` on macOS or `xdg-open` on Linux). If there is no desktop launcher, the owner alone can run `./bin/board --workspace "$HOME/OpenBoard-local" login-link` in a trusted private terminal on the host and use the link in their own browser. Never run that command for them or forward its output. The board listens only on the host. If the owner's browser is on another computer, the owner first forwards the same port over their own SSH access, for example `ssh -L PORT:127.0.0.1:PORT HOST`, with the port from the board address. If a result includes `browser: "failed"` and `delivered`, the answer still arrived.
- On a fresh installation omit `--port` to pick a free one, or pass `--port 18080` if available. If a saved port is occupied, identify the other program and have its owner free the original port. Do not kill it, move a registered board or switch to an unverified server.
- Resume interrupted registration with `first-run` in the same workspace. It can retry an unused id or finish local steps with a verified token. If the server registered the id but the token was lost, it cannot be reissued. Preserve all files. Do not remove the agent. Its id cannot be reused. Use `open` and ask the owner to check Agents, all projects and cards. If the owner confirms this was a new, empty board, they may choose a separate empty directory. Otherwise leave the original intact for the owner to recover.
- For a permission or identity problem, use `open` on the verified instance so the owner can review access. Never change permissions automatically. If the instance itself does not match or the card was edited, stop and check the original directory and card with the owner.
- For an existing agent, read `whoami` in the correct installation. Keep the permissions and current route. A manual `agent add` or invitation defaults to all projects and actions. Always specify the approved scope explicitly. For standalone instructions use `--preset generic` without `--entry`. Reserved ids include `owner`, `admin`, `system`, `agents` and `board`. For 41-48 characters add `--label "Short name"` (40 characters maximum).
- Only on a separate removal request, use `agent remove <id>` for a local registration or `leave --as <id>` for an invitation. Check `doctor <id>` before reporting `Residue: 0`. Keep board history. For the whole private installation, follow [Retire a private installation](#retire-a-private-installation). `uninstall` is not the way to do it.
- See [API commands](docs/api.md) and [optional delivery channels](docs/channels.md). Pull needs no background relay.

## Retire a private installation

Only on the owner's request. With `--workspace`, `uninstall` is refused, including with `--force`, `--docker` and `--json`, because a private workspace has no Trash and `--docker` could target another installation. Do not work around this by running `uninstall` without `--workspace`: that targets a different board. `uninstall --check` only reads and stays available. Always put `--workspace` before the command.

1. For agents whose instructions or hooks are outside the private directory, run `./bin/board --workspace "$HOME/OpenBoard-local" agent remove <id>`.
2. If login startup was enabled, run `./bin/board --workspace "$HOME/OpenBoard-local" service uninstall`. Stopping the server alone leaves the service definition behind. If a push relay was set up, also run `./bin/board --workspace "$HOME/OpenBoard-local" relay stop` and `relay uninstall-service` the same way.
3. Run `./bin/board --workspace "$HOME/OpenBoard-local" down`.
4. Keep or back up the whole private directory. It holds the cards and private credentials, so copy it only to a private place. The owner decides if and when to discard it.
