# Contributing to OpenBoard

Thank you for helping improve OpenBoard. Clear, well-verified pull requests are the easiest to review and merge.

## Contribution Scope

These rules apply to contributors outside the maintainer team (repository owners, members, and collaborators). Maintainers and automated dependency bots follow repository CI gates directly.

### Pull requests welcome without a prior issue

- Bug fixes with a reproducible case and regression test.
- Documentation, typo fixes, and UI translations (`public/i18n.js`, keeping `en` and `zh` keys in parity).
- Test improvements and reliability fixes.
- Small, self-contained agent preset or adapter additions that strictly follow the documented contracts in `docs/`.

### Changes that require an `approved` issue first

Open a Feature Request issue using the repository issue form and wait for a maintainer to add the `approved` label before writing code for:

- New core features or changes to existing user-facing workflows.
- Visual or layout overhauls.
- Database schema changes, wire contract changes (`/api/v1/*`, `/mcp`, `/owner/*`, `/admin/*`), or new dependencies.
- Authentication, authorization, relay allowlist, or security-boundary changes.
- CI, release pipeline, or packaging changes.

Broad product ideas and open-ended questions belong in GitHub Discussions when enabled (or a short question issue).

## Pull Request Rules

1. **One problem per PR.** Keep changes focused. Unrelated refactors, cleanups, or a second feature belong in separate PRs.
2. **At most 3 open PRs per external contributor.** If you already have 3 open PRs, finish or close one before opening another. Automated checks label excess PRs (`pr-limit-exceeded`).
3. **Keep PRs mergeable.** Resolve merge conflicts promptly; PRs left conflicted with no activity for 7 days may be closed.
4. **Show concrete verification evidence.** "Tests pass" is not enough. Describe how you reproduced the issue or verified the behavior and what you observed.
   - For UI changes, attach before and after screenshots (or a short recording for motion/timing changes) directly in the GitHub PR description. Never commit screenshots or temporary binaries into the repository.
5. **AI-assisted contributions.** Disclose any AI model/tool used in the PR template. You remain responsible for reading, testing, and understanding every line you submit. Unverified drive-by AI PRs will be closed without review.
6. **Add a changelog fragment.** User-visible changes should include a short fragment file in `changelog.d/` (see [changelog.d/README.md](changelog.d/README.md)) instead of editing `CHANGELOG.md` directly.
7. **Zero secrets or private data.** Never commit tokens (`wba_*`, `wbl_*`, `wbs_*`, `wbi_*`), `.env` files, personal file paths, or private data. Keep CJK text strictly inside `public/i18n.js` and `README.zh-CN.md` (plus the single language switcher link in `README.md`); keep all other documentation, templates, and changelog fragments pure ASCII English.

## PR Labels Used by Automation

| Label | Meaning |
| --- | --- |
| `approved` | Maintainer approved this feature issue; a PR closing it passes the issue gate. |
| `needs-approved-issue` | A maintainer marked this PR as requiring a linked issue (`Closes #<n>`) with the `approved` label. |
| `pr-limit-exceeded` | Author currently has more than 3 open external PRs. |
| `policy-exempt` | Maintainer explicitly exempted this PR from automated policy checks. |
| `size/XL` | Advisory hint when a PR changes more than 1,000 lines; consider splitting. |

## Development Setup

Requirements: Node 24 (`>=24`) for local SQLite tests (`npm test`, no `npm ci` required), and PostgreSQL 17/18 server binaries (`initdb`, `pg_ctl`) for PostgreSQL parity testing.

```sh
git clone <repository-url> OpenBoard
cd OpenBoard
npm test
npm ci
PG_BIN=/path/to/postgresql/bin ./scripts/test-local
node scripts/check-changelog.mjs
```

### Repository Invariants

- Production dependencies stay minimal (`pg` only; no `devDependencies`, no frontend build step).
- All PNG icons under `public/` must remain metadata-stripped and listed in the allowlist checked by `test/packaging.test.js`.
- Never instruct users to pipe remote downloads directly into a shell in documentation or scripts.
- Report security vulnerabilities privately following [SECURITY.md](SECURITY.md) rather than opening a public issue.
