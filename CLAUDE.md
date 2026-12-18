# OpenBoard

OpenBoard is a lightweight, self-hosted task board and question inbox for AI coding agents.

## Tech Stack & Verification

- **Runtime**: Node.js `>= 24` ESM (`"type": "module"`), zero build step, no `devDependencies`. `pg` is the only production dependency.
- **Database backends**: Embedded SQLite (`node:sqlite`, `schema-sqlite.sql`) and PostgreSQL 17/18 (`pg`, `schema.sql`), wired through `src/db.js`.
- **Required checks before opening or updating a PR**:
  - `npm test` (`node --test --test-concurrency=4 test/*.test.js`) -- must pass completely with zero failures.
  - `node scripts/check-changelog.mjs` -- validates `changelog.d/` fragments.
  - When local PostgreSQL binaries (`initdb`, `pg_ctl`) are available and database/query code changed, also run: `PG_BIN=/path/to/postgresql/bin ./scripts/test-local`.
- **Never skip or weaken tests** to make a check pass. Add regression tests for every bug fix or behavior change.

## Core Code Red Lines

1. **Strict Nonce CSP (`src/server.js`, `public/`)**:
   - Pages enforce `default-src 'self'; script-src 'self'; style-src 'self' 'nonce-<per-request-nonce>'` (`frame-ancestors 'none'; base-uri 'none'`).
   - **Never** introduce `'unsafe-inline'`, `'unsafe-eval'`, inline `style="..."` attributes, inline event handlers (`onclick=`, etc.), or inline `<script>` execution.
   - Preserve per-request nonce injection via `<meta name="csp-nonce" content="__CSP_NONCE__">` in `public/index.html`, and preserve the stricter `DEMO_PREVIEW_CSP` (`connect-src 'none'; form-action 'none'; frame-src 'none'`) on `/demo-preview.html`.
2. **SQLite / PostgreSQL Dual-Backend Contract (`src/db.js`, `schema-sqlite.sql`, `schema.sql`)**:
   - Keep schema, migrations, optimistic concurrency (`write_base`), idempotency keys, and wire IDs behaviorally identical across SQLite and PostgreSQL.
   - Any change to `/api/v1/*`, `/mcp`, `/owner/*`, `/admin/*`, or database schemas requires parity in both backends and corresponding tests.
3. **Managed Design-System Assets (`SYNC_MANIFEST.json`, `public/design-system/`)**:
   - `public/design-system/tokens.css`, `public/design-system/components.css`, `public/design-system/ds.js`, and all other entries listed in `SYNC_MANIFEST.json` are managed upstream assets verified by byte size and SHA-256 in `test/packaging.test.js`.
   - **Never hand-edit** files inside `public/design-system/` or break `SYNC_MANIFEST.json` checksums. Put OpenBoard-specific styles and logic in `public/style.css` and `public/app.js`, and keep `THIRD_PARTY_NOTICES.md` intact.
4. **Packaging, Localization & Encoding**:
   - Keep `public/i18n.js` `en` and `zh` keys in exact parity.
   - Keep CJK text strictly inside `public/i18n.js`, `README.zh-CN.md`, and the single language-switcher link in `README.md`. Keep all other source files, docs, templates, and changelog fragments pure ASCII English.
   - Keep `pg` as the sole dependency in `package.json`. Keep PNGs metadata-stripped and allowlisted (`scripts/privacy-scan.js`, `test/packaging.test.js`). Never instruct piping remote downloads into a shell.

## Cloud Sandbox & Branch Boundaries

- **Branch & PR workflow**: Commit all changes only to a `claude/*` branch and open a Pull Request targeting `main`. **Never push directly to `main`** and never force-push.
- **Privacy & secrets**: Never write or commit personal email addresses, internal machine names, private local filesystem paths, credentials, tokens, `.env` files, or private user data anywhere in code, docs, tests, or commit messages.
- **No publishing or destructive actions**: Never publish to npm, create release tags, alter repository/branch protection settings, drop external databases, or trigger external webhooks/notifications from a sandbox run.
- **PR hygiene**: Follow `CONTRIBUTING.md` (one focused problem per PR; add a pure-ASCII fragment under `changelog.d/` for user-visible changes; include concrete reproduction and verification output in the PR description).
