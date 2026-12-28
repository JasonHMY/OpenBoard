# OpenBoard Roadmap

This roadmap summarizes what OpenBoard ships today, what is actively being refined, and what is intentionally out of scope. It is directional -- not a schedule or commitment.

## Status Key

- `[Shipped]` -- implemented and covered by automated tests in this repository.
- `[In progress]` -- active refinement of existing workflows and documentation.
- `[Out of scope]` -- intentionally excluded to keep OpenBoard small, auditable, and easy to fork.

## Shipped `[Shipped]`

- **Dual-backend storage**: Zero-dependency local SQLite (`node:sqlite`, Node 24+) and Docker Compose + PostgreSQL 17/18 with shared 8-table schema and behavioral parity.
- **Unified agent contract**: One action layer (`src/actions.js`) across CLI (`./bin/board`), HTTP JSON (`/api/v1/*`), stateless Streamable HTTP MCP (`/mcp`), and the local stdio MCP bridge (`./bin/board --as <id> mcp`).
- **Focus Stream UI and `/demo`**: Priority ordering (`Needs you`, `Done - look`, `Doing`), inline replies with a 5-second server-backed Undo window, structured step meters, `Cmd+K` quick jump, `?` shortcuts, light/dark themes, English/Chinese UI, and an offline `/demo` with static export (`scripts/build-static-demo.mjs`).
- **First-run onboarding**: Guided agent install and end-to-end decision-loop verification (`src/first-run.js`, [AGENT_INSTALL.md](AGENT_INSTALL.md)).
- **Data-only customization and local presets**: External `custom/settings.json` (`src/settings.js`, `src/agent-presets.js`, [docs/customization.md](docs/customization.md)) for board name, icon, accent color, language, timezone, section/status labels, desktop alerts, and custom CLI agent presets without editing code or weakening CSP.
- **Backup-first host upgrades**: Verified copy-and-migrate upgrade and recovery script (`scripts/upgrade.mjs`, [docs/upgrading.md](docs/upgrading.md)) for stopped local SQLite and manually hosted dedicated Unix-socket PostgreSQL checkouts.
- **Concurrency, access control, and owner to-dos**: Signed `write_base` optimistic locking, undoable `read`/`write` access switches (including timed windows), owner-decided to-dos (`todos`), and a complete audit trail.
- **Reversible installs and optional host push relay**: Write-ahead manifests, agent removal checks with `board doctor <id>` (look for `0 hits` and `exit 0`), manual uninstall that preserves `custom/` settings and `upgrade/` backups, `push-webhook` / `push-t3` / `push-openbot` relay with `0600` allowlists, SSRF guards, and snapshot-bound `delivery_permit`.
- **Sandboxed Preview Drawer and model speed**: Opt-in `BOARD_PREVIEW_ORIGINS` iframe sandbox (`sandbox="allow-scripts"`) and local model speed reporting (`board speed`).

## Current Focus `[In progress]`

- **Release readiness and documentation polish**: Keep repository docs, showcase screenshots, changelog fragments, and privacy/packaging gates aligned as changes merge.
- **Operational clarity**: Keep upgrade, recovery, and customization boundaries explicit so operators know what is automated (stopped host SQLite and dedicated Unix-socket PostgreSQL checkouts) versus manual (Docker Compose stacks and managed services).

## Explicit Non-Goals `[Out of scope]`

OpenBoard is meant to stay small enough for one developer or coding agent to read, audit, and fork cleanly:

- **Native desktop or mobile apps**: OpenBoard stays a responsive web UI and a single Node CLI.
- **Hosted multi-tenant SaaS, user billing, or cloud relay services**: Built for single-owner and small self-hosted setups on `127.0.0.1` or behind your own TLS proxy.
- **Frontend build toolchains or large dependency trees**: Keep zero build step, no `devDependencies`, and `pg` as the only production dependency.
- **In-process plugin marketplaces or arbitrary custom scripts inside the server**: Keep extensions outside the server via HTTP/MCP/CLI, host relay commands, `custom/settings.json`, or a clean fork.
- **Piping remote downloads into a shell**: Installation stays auditable via trusted Git checkouts or verified release artifacts.

## Proposing Changes

- Bug fixes, documentation improvements, tests, and small preset fixes are welcome directly via pull request; see [CONTRIBUTING.md](CONTRIBUTING.md).
- Core features, schema or wire-contract changes, and security-boundary changes require an `approved` Feature Request issue first.
- For usage questions and ideas, see [SUPPORT.md](SUPPORT.md).
