# Changelog Fragments

To avoid merge conflicts across concurrent pull requests, do **not** edit `CHANGELOG.md` directly in feature or fix PRs.

Instead, add a small Markdown file in this directory named `<short-slug>.md` (for example, `fix-login-redirect.md`).

## Format

Each non-empty line must start with `- <Category>: ` using one of the six Keep a Changelog categories:

- `Added`
- `Changed`
- `Deprecated`
- `Removed`
- `Fixed`
- `Security`

Example (`changelog.d/fix-login-redirect.md`):

```markdown
- Fixed: Preserve the selected project filter when signing in via a one-time login link.
```

Rules enforced by `node scripts/check-changelog.mjs`:

- Pure ASCII text only (no CJK characters or NUL bytes).
- At least 1 and at most 20 non-empty lines per fragment.
- No board tokens or secret patterns.
- Pure internal refactors, CI tweaks, or typo-only PRs do not require a fragment.
