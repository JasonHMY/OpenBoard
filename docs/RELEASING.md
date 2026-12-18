# Release Process

This document defines the release standard for official OpenBoard releases.

## Versioning

OpenBoard follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html):

- While on `0.x.y`, minor bumps (`0.(x+1).0`) may include documented breaking changes; patch bumps (`0.x.(y+1)`) are backward-compatible fixes.
- Starting at `1.0.0`, breaking changes require a major version bump.
- Every release tag has the form `vX.Y.Z` and must match `version` in `package.json`.

## Security Boundaries (Outside the Workflow)

In-workflow checks (such as verifying that a tag is an ancestor of `origin/main`) are defense-in-depth only, because a tag push executes the workflow definition from the tagged commit. Real release protection lives in GitHub repository settings:

1. **Tag Ruleset (`v*`)**: Restrict creation, update, and deletion of `v*` tags to repository administrators/maintainers only.
2. **Branch Protection (`main`)**: Require passing CI checks (`governance`, `test-sqlite`, `test-postgres`, `docker-smoke`), disallow force pushes and branch deletion.
3. **Protected GitHub Environments** (for automated publish workflows): Configure dedicated environments (`release-docker`, `release-npm`, `release-github`) with required maintainer approval and deployment tag policy (`v*.*.*`). Store any release credentials only as environment secrets.
4. **Explicit Channel Switches (`.github/workflows/release.yml`)**: External publish jobs stay gated behind repository variables (`RELEASE_REPOSITORY` set to `<owner>/<repo>` with exact casing, plus `ENABLE_DOCKER_PUBLISH`, `ENABLE_NPM_PUBLISH`, `ENABLE_GH_RELEASE` set to `true`) and protected Environments (`release-docker`, `release-npm`, `release-github`) so dry runs or unconfigured forks never publish accidentally.
5. **Dry-Run Verification (`workflow_dispatch`)**: Run `Release` manually with `mode: dry-run` before your first real tag to verify SQLite tests, PostgreSQL tests, `npm pack --dry-run`, and a full QEMU `linux/amd64,linux/arm64` Docker build (`push: false`) without publishing externally.

## Repository Settings Checklist (Maintainer Setup)

Before accepting public external contributions or running automated releases, verify these repository settings on GitHub:

- Enable **Private Vulnerability Reporting** under Security settings.
- Enable **GitHub Discussions** (and once enabled, set `blank_issues_enabled: false` in `.github/ISSUE_TEMPLATE/config.yml`).
- Create repository labels: `approved`, `needs-approved-issue`, `policy-exempt`, `pr-limit-exceeded`, `needs-triage`, `size/XL`.
- Enable branch protection on `main` and the `v*` tag ruleset.

## Pre-Release Checklist

1. Ensure `main` is clean and active CI checks (`governance`, `test-sqlite`, `test-postgres`, `docker-smoke`) are green.
2. Run the mandatory privacy scan with the maintainer's external deny-list:
   ```sh
   node scripts/privacy-scan.js --deny-list /path/outside/repo/deny.txt
   ```
   Confirm `deny-list hits 0`, `secret hits 0`, `binary hits 0`.
3. Assemble `changelog.d/*.md` fragments into `CHANGELOG.md`:
   ```sh
   node scripts/check-changelog.mjs --assemble X.Y.Z
   ```
   Move the assembled section into `CHANGELOG.md`, remove the consumed fragment files, bump `package.json` (and `package-lock.json`), and merge to `main`.
4. Verify package tarball contents locally:
   ```sh
   npm pack --dry-run
   ```
5. Tag the merged commit on `main` (`git tag -a vX.Y.Z -m "vX.Y.Z"`) and push the tag.

## Distribution Channels

### GitHub Container Registry (`ghcr.io/<owner>/openboard`)

- Built for `linux/amd64` and `linux/arm64` from `Dockerfile` and tagged `vX.Y.Z`, `X.Y.Z`, and `latest`.
- **First-push caveat:** GHCR creates brand-new packages as **Private** even for public repositories. After the very first push, open Package Settings on GitHub and set visibility to **Public**, then verify an anonymous pull works (`docker manifest inspect ghcr.io/<owner>/openboard:vX.Y.Z`).

### npm (`openboard-ai`)

- The unscoped `openboard` and `openboard-cli` names on npm are owned by unrelated projects; official npm packaging uses `openboard-ai` exposing the `openboard-ai` and `openboard` binaries (local SQLite mode only; Docker mode requires a repository checkout).
- Keep `"private": true` in `package.json` until the maintainer explicitly approves the first npm publication PR.
- **Provenance `repository.url` requirement:** `npm publish --provenance` and npm OIDC Trusted Publishing require `package.json` to include `"repository": { "type": "git", "url": "https://github.com/<owner>/<repo>.git" }` matching the GitHub repository casing exactly. `release.yml` enforces both `"private": false` (absent) and an exact `repository.url` match before publishing.
- Prefer **npm OIDC Trusted Publishing** (`id-token: write`, `npm publish --provenance --access public`) with zero long-lived `NPM_TOKEN`.
- **First-time OIDC bootstrap:** npm Trusted Publishing requires the package entry to exist on npmjs.org before binding the GitHub Actions workflow as a trusted publisher, and newly created trusted publishers must complete their first OIDC publish within 2 days. For the initial `0.x.0` publish:
  1. Keep `ENABLE_NPM_PUBLISH` disabled for the initial tag (so `npm-publish` does not race or collide with the manual bootstrap of `0.x.0`).
  2. Publish `0.x.0` once manually as maintainer (with 2FA), immediately configure Trusted Publishing for `<owner>/OpenBoard` / `.github/workflows/release.yml` / environment `release-npm` in npm package settings, and revoke any temporary token.
  3. Enable `ENABLE_NPM_PUBLISH=true` and verify automated OIDC publishing on the next release tag (within 2 days of configuring the trusted publisher).

### Homebrew Tap (planned)

- Because `brew install --cask openboard` is taken by an unrelated whiteboard project, official Homebrew distribution uses a dedicated tap (`brew install <owner>/tap/openboard`) pointing at the tagged release archive and SHA-256 checksum.

## Rollback

- Never delete or move a published `vX.Y.Z` tag.
- For a bad release, publish a patch release `vX.Y.(Z+1)` reverting the regression, or update the container `latest` tag / npm `latest` dist-tag (once published) and document the incident in `CHANGELOG.md`.
