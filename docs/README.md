# OpenBoard Documentation

Technical and operational guides for OpenBoard, grouped by audience.

## Getting Started and Daily Use

- [README](../README.md) ([Simplified Chinese](../README.zh-CN.md)) -- overview, local SQLite and Docker + PostgreSQL quick start, highlights, and environment variables.
- [AGENT_INSTALL.md](../AGENT_INSTALL.md) -- end-to-end setup for coding agents: detect environment, start or resume the board, register an agent, complete the first decision loop, and verify reversible agent removal with `board doctor <id>` (`board doctor` without an id checks the environment).
- [SKILL.md](../SKILL.md) -- day-to-day agent instructions for cards, questions, replies, and owner to-dos.
- [SUPPORT.md](../SUPPORT.md) -- where to ask questions, report bugs, or propose changes.

### Working with cards and projects

- **Hand off an answer.** If an agent has not picked up your reply after two minutes, open the waiting card and choose **Give to another agent**. Check the recipient, question and answer before confirming. The new agent takes over the card. You cannot undo a handoff. If the original agent picks up the answer first, the board stops the handoff. You can change the [reminder delay](customization.md#fields).
- **Reorder projects.** Drag a project in the sidebar or in **Manage projects**. On a touch screen, press and hold before dragging. You can also use **Up** and **Down**. Choose **Undo** to restore the previous order.
- **Return to a card.** Open the card, open the menu at its end and choose **Copy link**. The address contains the project name and card key. It grants no access. Sign in to the board if prompted.

## Customization, Upgrades, and Operations

- [docs/customization.md](customization.md) -- configure board name, icon, accent color, language, timezone, section/status labels, desktop alerts, and your own CLI agent presets in `custom/settings.json` without editing code.
- [docs/upgrading.md](upgrading.md) -- backup-first upgrade and recovery workflow (`scripts/upgrade.mjs`) for stopped local SQLite and manually hosted local PostgreSQL checkouts, plus explicit scope boundaries.
- [docs/channels.md](channels.md) -- pull vs. push delivery (`pull`, `push-webhook`, `push-t3`, `push-openbot`), host relay setup, target allowlists, and delivery security guarantees.
- [docs/api.md](api.md) -- agent HTTP API (`POST /api/v1/<action>`), stateless Streamable HTTP MCP (`POST /mcp`), local stdio MCP bridge (`./bin/board --as <id> mcp`), read/write switches, schemas, and error codes.

## Architecture, Forking, and Security

- [docs/architecture.md](architecture.md) -- system surfaces, module map, SQLite/PostgreSQL parity, state and trust boundaries, extension points, and keeping a fork compatible with upstream.
- [SECURITY.md](../SECURITY.md) -- threat model, login-link and origin-scoped session flow, Preview Drawer sandbox, and private vulnerability reporting.
- [TRADEMARK.md](../TRADEMARK.md) -- MIT code license versus reserved OpenBoard brand and icon assets for forks.
- [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) -- notices for vendored frontend motion and number-formatting libraries.

## Contributing, Roadmap, and Releases

- [ROADMAP.md](../ROADMAP.md) -- shipped capabilities, current focus, and explicit non-goals.
- [CONTRIBUTING.md](../CONTRIBUTING.md) -- contribution scope, PR rules, development setup, and repository invariants.
- [CLAUDE.md](../CLAUDE.md) -- core code red lines and verification commands for coding agents working in this repo.
- [changelog.d/README.md](../changelog.d/README.md) -- changelog fragment format checked by `node scripts/check-changelog.mjs`.
- [docs/RELEASING.md](RELEASING.md) -- versioning, release security boundaries, and pre-release checklist.
- [CHANGELOG.md](../CHANGELOG.md) -- release history.

## Reading Paths

- **Run OpenBoard**: [README](../README.md) -> [AGENT_INSTALL.md](../AGENT_INSTALL.md) -> [docs/customization.md](customization.md) -> [docs/upgrading.md](upgrading.md).
- **Integrate an agent or push channel**: [docs/api.md](api.md) -> [docs/channels.md](channels.md) -> [SKILL.md](../SKILL.md).
- **Fork or contribute**: [docs/architecture.md](architecture.md) -> [CONTRIBUTING.md](../CONTRIBUTING.md) -> [CLAUDE.md](../CLAUDE.md) -> [ROADMAP.md](../ROADMAP.md).
