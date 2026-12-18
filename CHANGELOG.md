# Changelog

All notable user-visible changes to OpenBoard are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

Contributors add fragment files under `changelog.d/` instead of editing this file in PRs; fragments are assembled into versioned sections at release time.

## [Unreleased]

## [0.1.0] - 2026-12-18

### Added

- Initial public release of OpenBoard: single-column focus UI, collapsible project sidebar, inline decision replies, bottom Task Composer, `Cmd+K` quick jump, keyboard shortcuts, light/dark themes, and English/Chinese UI.
- Seven core agent actions over JSON HTTP (`/api/v1/*`), Streamable HTTP MCP (`/mcp`), and CLI (`./bin/board`) with optimistic concurrency (`write_base`) and full audit logging.
- Reversible per-agent installs (`agent add`, `agent remove`, `doctor <id>`, `uninstall` with `Residue: 0`), opt-in sandboxed Preview Drawer, and optional host push relay (`push-webhook`, `push-t3`, `push-openbot`).
