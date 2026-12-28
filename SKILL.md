---
name: openboard-setup
description: Install or resume a private local OpenBoard for Claude Code, Codex, Gemini CLI, Cursor or T3 Code, open the owner's browser, and verify the first card and reply. Use when the user asks to set up OpenBoard or start using it with their agent.
---

# OpenBoard setup

Use the current OpenBoard checkout if available. Otherwise clone `https://github.com/JasonHMY/OpenBoard.git` into a persistent checkout. Follow [AGENT_INSTALL.md](AGENT_INSTALL.md). Use one persistent private installation directory outside other projects. A private workspace does not check default or old boards. If the user expects existing cards, use the original directory and agent or ask for the path before creating a board. Use its absolute path in place of the example on every command. Do not edit global settings, the user's project, hooks or login services during setup.

1. From the checkout, run `./bin/board --workspace "$HOME/OpenBoard-local" detect --json`. Detection is read-only. The unscoped `./bin/board detect --json` checks the default environment and cannot verify this workspace. Stop for legacy, mixed or unrelated installs. Keep data intact. Local setup needs Node 24+ with SQLite, no Docker. See [recovery](AGENT_INSTALL.md#recovery) if a step fails.
2. Choose the actual client, including inside T3 Code. Use `claude-code` for Claude Code, `codex` for Codex and `gemini-cli` for Gemini CLI. Use `t3` only for T3 itself. Keep existing ids. Substitute the preset below and tell the owner to choose an option or type a reply on **Your first task** under **Needs you**.
   Run `./bin/board --workspace "$HOME/OpenBoard-local" first-run --preset codex --open --wait` in the foreground. Allow at least 150 seconds for startup and the two-minute wait. Stay with the process until it exits. Only the desktop browser receives the login link. Never print credentials, visit the link, obtain an owner session or answer for the owner.
3. Check `./bin/board --workspace "$HOME/OpenBoard-local" doctor` and `./bin/board --workspace "$HOME/OpenBoard-local" --as codex whoami` using the same id. Verify the instance, agent, pull channel and `general` scope. If `write_card`, `read_card` or another required permission is missing, skip the check and report it. Never expand permissions or replace an identity.
4. At `delivered`, confirm receipt and respond to the answer. At `waiting` or after Ctrl+C, resume with `./bin/board --workspace "$HOME/OpenBoard-local" first-run --wait`. Omit `--wait` for a single check. Never send another question or acknowledge the inbox yourself.
5. Hand over the private directory, safe board address and scratch project instructions. If the host cleans up the server, return to the persistent checkout and run `./bin/board --workspace "$HOME/OpenBoard-local" open` before resuming. Only enable login startup on explicit request, following [the handover steps](AGENT_INSTALL.md#4-hand-over-and-resume).

Additional registrations are separate. For manual ids avoid `owner`, `admin`, `system`, `agents` and `board`. For 41-48 characters add `--label "Short name"` (40 characters maximum). Use explicit projects and actions. For OpenBot or a generic agent, see [supported agents](README.md#supported-agents). Optional push-webhook and push-t3 require explicit setup per [channels](docs/channels.md).

If registration cannot be verified, keep all files and use `open` to review Agents and existing work with the owner. Removing an id permanently retires it. Follow [recovery](AGENT_INSTALL.md#recovery) for a missing token, failed browser launch or service error. Never uninstall to recover. For a requested removal, use `agent remove <id>` or `leave --as <id>` for an invited agent. Check `doctor <id>` before claiming `Residue: 0`.
