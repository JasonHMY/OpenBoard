---
name: openboard-setup
description: Install or resume a private local OpenBoard for Claude Code, Codex, Gemini CLI, Cursor or T3 Code, open the owner's browser, and verify the first card and reply. Use when the user asks to set up OpenBoard or start using it with their agent.
---

# OpenBoard setup

Use the current OpenBoard checkout if available. Otherwise clone https://github.com/JasonHMY/OpenBoard. Follow [AGENT_INSTALL.md](AGENT_INSTALL.md). Use one persistent private installation directory outside other projects. For an existing installation use its original directory and agent. Use its absolute path in place of the example on every command. Do not edit global settings, the user's project, hooks or login services during setup.

1. From the checkout, run `./bin/board --workspace "$HOME/OpenBoard-local" detect --json`. Detection is read-only. The unscoped `./bin/board detect --json` checks the default environment and cannot verify this workspace. Stop for legacy, mixed or unrelated installs. Keep data intact. Local setup needs Node 24+ with SQLite, no Docker. See [recovery](AGENT_INSTALL.md#recovery) if a step fails.
2. Run `./bin/board --workspace "$HOME/OpenBoard-local" first-run --preset codex --open`. Substitute the actual client preset, such as `claude-code` or `gemini-cli`. Keep `--workspace "$HOME/OpenBoard-local"` on all commands. Read the returned scratch project instructions. The desktop browser alone receives the login link. Never print credentials, visit that link, obtain an owner session or answer for the owner.
3. Check `./bin/board --workspace "$HOME/OpenBoard-local" doctor` and `./bin/board --workspace "$HOME/OpenBoard-local" --as codex whoami` using the same id. Verify the instance, agent, pull channel and `general` scope. If `write_card`, `read_card` or another required permission is missing, skip the check and report it. Never expand permissions or replace an identity.
4. At `waiting`, tell the owner to click an option or type a reply on **Your first task** under **Needs you**. Run `./bin/board --workspace "$HOME/OpenBoard-local" first-run` every five seconds for up to two minutes. Resume later with the same command. It reuses the original card and acknowledges only its matching reply. Do not send a second question or acknowledge the inbox yourself.
5. Confirm receipt only at `delivered`. Give the user the installation directory, safe board address and command to reopen with `./bin/board --workspace "$HOME/OpenBoard-local" open`. Enable login startup only when explicitly requested, following [the handover steps](AGENT_INSTALL.md#4-hand-over-and-resume).

Additional registrations are separate. For manual ids avoid `owner`, `admin`, `system`, `agents` and `board`. For 41-48 characters add `--label "Short name"` (40 characters maximum). Use explicit projects and actions. For OpenBot or a generic agent, see [supported agents](README.md#supported-agents). Optional push-webhook and push-t3 require explicit setup per [channels](docs/channels.md).

Never uninstall to recover. For a requested removal, use `agent remove <id>` or `leave --as <id>` for an invited agent. Check `doctor <id>` before claiming `Residue: 0`.
