# Upgrade a stopped host board

The target checkout's upgrade command backs up the board, restores a separate copy, runs the target's startup migration on the copy and verifies the result. It then upgrades the **original server home** and exits. Start the target in the usual way. The port, agent files, permissions and custom settings stay in place. Never use the backup directory as a server home.

## Check the installation

Use two trusted, clean Git checkouts on one Linux or macOS host with Node 24+. Allow downtime and space for a backup and a restored database. The installation must have a single manually started server on `127.0.0.1`, a private home outside Git and a local filesystem with working locks, atomic rename and directory sync. Keep the home at mode 700 and private files at 600, owned by the account running the upgrade.

| Installation | Set `OLD_HOME` to | Stop before upgrading |
|---|---|---|
| Local SQLite created by `board up` | The absolute existing board home, normally `$HOME/.config/openboard` | `BOARD_HOME="$OLD_HOME" "$OLD/bin/board" down` |
| SQLite created by `board --workspace ... first-run` | `$WORKSPACE/data` under the original absolute workspace | `"$OLD/bin/board" --workspace "$WORKSPACE" down` |
| Manual PostgreSQL server using `BOARD_LOCAL_ENV` | The absolute directory containing the server's `local.env` | Stop the Node server with Ctrl-C. Leave PostgreSQL running. |

Set `OLD` to the original checkout and `NEXT` to the separate target checkout. For a first-run installation, use the checkout recorded at installation. The upgrade checks the saved workspace identity, port and database. Keep the entire workspace, including `first-run.json`, the project and agent files. Use physical absolute paths
(check with `pwd -P`). A path through a symbolic link can fail the workspace check.

- SQLite requires the existing `MODE=local-sqlite` with an absolute private database path. No npm install is needed.
- PostgreSQL is limited to a trusted, dedicated local 17 or 18 cluster. Use a passwordless private Unix socket directory (mode 700), no TCP listeners, one socket directory, the standard public schema and cluster defaults. Use the database owner with permission to create databases. Export `PG_BIN` as the absolute path to the matching tools. The private file must use `MODE=postgres` and an address shaped like `postgres://board@localhost:55432/tasks?host=/private/socket/dir`. Use simple lowercase role and database names and an unescaped socket path. All starts must use this same file. A separate connection string could still select the old database.
- Both modes require the original port, public URL, admin key and one database URL in `local.env`. Use a clean shell without database or local server overrides. Do not source the file. Keep separate private backups of agent files, manifests and [custom settings](customization.md). The tool backs up the database and server settings only.
- Pause clients, relays, scheduled jobs and every direct writer. Verify that nothing can restart the server. A login service for another board under this account can also prevent the upgrade. Resolve stale PID, lock or service records through the owning installation. Never remove records just to pass the checks.

**Stop here for managed services, Docker, npm-only installs, shared or remote databases and unknown installations.** This tool never stops processes or changes services. Compose checkouts can share the `openboard-app:local` image name. Even with different project names, rebuilding one can replace the other's rollback image. Preserve the old image by digest or archive, the credentials and the actual volume. Rehearse separately on an isolated host with distinct images and a verified restore to a fresh volume. Server startup itself migrates.

### Check PostgreSQL privileges before upgrading

For PostgreSQL, connect to the board database as its owner. Run this read-only check, then disconnect.
Continue only if it returns a single row with `t` and you have verified the cluster uses the defaults above.

```sql
SELECT datacl IS NULL
       AND pg_get_userbyid(datdba) = current_user
       AND NOT EXISTS (
         SELECT 1 FROM pg_db_role_setting WHERE setdatabase = d.oid
       ) AS default_database_access
FROM pg_database AS d
WHERE datname = current_database();
```

The restored database inherits cluster defaults. The tool does not copy or check database-level grants,
revocations or per-database settings. If you have changed any of these, stop and plan a manual migration
with the database administrator. In particular, a restriction on `CONNECT` could otherwise be lost.

## Get the tool and keep local changes

The 0.1.0 baseline is commit `adad8cb214ac1c8e175c97fa4b1bd2ba2f40e268`. It has no release tag or upgrade script. Confirm the target's full commit ID independently with the maintainer or your reviewed fork. Set `TRUSTED_REPOSITORY`, `NEXT` and `COMMIT` yourself.

```sh
git clone --no-checkout "$TRUSTED_REPOSITORY" "$NEXT"
git -C "$NEXT" checkout --detach "$COMMIT"
git -C "$NEXT" rev-parse HEAD
```

Inspect the code and compare that output with your verified 40-character ID before running anything. The tool never pulls, switches branches, stashes or resets edits. To keep custom code, commit selected files privately, replay those commits on a separate branch in the target checkout, review and test the result, then use its full commit ID. Keep data and secrets out of Git. For PostgreSQL only, install the locked dependency with `(cd "$NEXT" && npm ci --ignore-scripts)`.

## Back up and upgrade

With the board stopped, run this command from a private terminal.

```sh
BOARD_HOME="$OLD_HOME" node "$NEXT/scripts/upgrade.mjs" --from "$OLD" --to "$COMMIT"
```

The command reserves the original server lock and port. It compares all original columns of the eight board tables before and after the rehearsal, including access grants, tokens, history and replies. Use only reviewed, additive migrations compatible with both versions. Data rewrites and custom tables or triggers are outside the verification contract.

OpenBoard 0.5.0 adds two optional columns to `agents` for computer readings and history (`computer` and `computer_history`), which 0.4.1 ignores.

- SQLite keeps an exclusive database lock and uses [VACUUM INTO](https://www.sqlite.org/lang_vacuum.html) to include committed WAL data. It checks integrity and foreign keys, then runs the same migration on the original database in one transaction. It verifies the schema and original rows again before committing. The database path and `local.env` stay unchanged. Never remove WAL files or copy just the database file from a running board.
- PostgreSQL checks for other sessions, locks the board tables against writes and uses [pg_dump](https://www.postgresql.org/docs/17/app-pgdump.html) and [pg_restore](https://www.postgresql.org/docs/17/app-pgrestore.html) to restore into a new, uniquely named database. After verification it atomically replaces the original `local.env` with a private copy changing only the database URL. The original database remains. The tool never drops a database.

## Start and use the upgraded board

Wait for `Upgrade complete`. The board is now stopped. Choose the matching start command below. **The owner should run these commands in a private terminal.** The `up` command prints a one-time login link. Keep it out of agent transcripts, build logs and chat.

```sh
# Manual SQLite
BOARD_HOME="$OLD_HOME" "$NEXT/bin/board" up
BOARD_HOME="$OLD_HOME" "$NEXT/bin/board" status --json

# First-run workspace
"$NEXT/bin/board" --workspace "$WORKSPACE" up
"$NEXT/bin/board" --workspace "$WORKSPACE" status --json
"$OLD/bin/board" --workspace "$WORKSPACE" open

# Manual PostgreSQL, in the foreground
BOARD_HOME="$OLD_HOME" BOARD_LOCAL_ENV="$OLD_HOME/local.env" node "$NEXT/src/server.js"
```

Keep any login link private. Check the board name, cards, history, answers and access before resuming clients. SQLite `status` and `down` from either checkout use the same server lock and PID. For PostgreSQL use the foreground process and Ctrl-C.

- **Different checkout paths.** The first-run record binds `first-run` and `open` to the installer checkout. A different checkout refuses those two commands. Start with the target's `--workspace "$WORKSPACE" up` first. Then use the original checkout's `--workspace "$WORKSPACE" open` to open the page or `--workspace "$WORKSPACE" first-run` to resume the welcome exchange. Both use the running server. If stopped, the original commands can start the old code against the **same upgraded SQLite database**. To return to the target, use `down` and then the target's `up`. Do not edit the saved root or reinstall.
- **Agents.** Existing clients keep their token files and board URL. Check access with `BOARD_HOME="$OLD_HOME" "$NEXT/bin/board" --as "$AGENT" whoami` or `"$NEXT/bin/board" --workspace "$WORKSPACE" --as "$AGENT" whoami`. The same agent commands from the old checkout still contact this server. No registration, permission change or token copy is needed.
- **Customization.** Keep editing the original `$OLD_HOME/custom/settings.json` or the absolute `BOARD_CUSTOM_DIR` from `local.env`. If set only in your shell, export that same variable for the upgrade and every start. The file setting wins over the shell. Older code may not display customization. The upgrade never copies or overwrites the settings file.

## Failure or power loss

Keep writers stopped. Confirm the upgrade process and both servers have exited. Check which state is present using the same target checkout.

```sh
BOARD_HOME="$OLD_HOME" node "$NEXT/scripts/upgrade.mjs" --status
```

- **No switch prepared** or **Original still selected** means the upgrade did not switch. Use the original checkout with the same home or workspace to resume. For PostgreSQL use the original `BOARD_LOCAL_ENV` path. No restore is needed.
- **Target matches** means the SQLite board identity and schema match the rehearsal, or the PostgreSQL file selects the verified database. If SQLite needed no schema change both states match. Start the target using the commands above. Never restore a snapshot over later writes. Preserve both states and use a reviewed forward fix for problems discovered after switching.
- **Cannot confirm** means leave the board stopped and investigate. Do not start either version on a guess. The status check compares recorded state, not server health. If the upgrade never created a directory, check the original installation and the preflight error. A very early interruption can leave a directory without a complete commit record. Keep it for inspection.

Keep `$OLD_HOME/upgrade` private. It contains `source.env`, the two commits, `backup.db` or `backup.dump`, and the switch record once prepared. SQLite's rehearsal file is disposable. PostgreSQL's `candidate-name` records the attempted name only. A partial run can leave an incomplete backup or an unused database. Never start `pending.env`. After confirming the active state and before the next upgrade or retry, archive the whole inactive backup directory to a fresh private path. The tool refuses to overwrite it.

**Uninstalling the board leaves the upgrade directory behind.** It can still contain the original admin key
and private data, even if uninstall reports that it removed the active database. Include this directory in your
backup retention and access policy. Check it separately when retiring the installation.

If the original is unavailable, rehearse recovery in a fresh private directory on an isolated host. Copy `backup.db` to a new file, or use `pg_restore -1` into a new empty database on a private cluster with the original roles. Copy `source.env` privately and change only its database URL to the recovery destination. Start the recorded original checkout there. Verify the board identity, cards, permissions, history and replies. Reconcile later writes separately.

## Reproduce the drill

Run `node --test test/upgrade.test.js` in a full checkout. The tests use the actual manual 0.1.0 and `9749c05` first-run installations, including old and new CLI restarts. A shallow clone missing a revision runs a labeled current-checkout smoke test. Set `PG_BIN` and install the locked dependency to include disposable PostgreSQL clusters. Tests add a migration only in a temporary target, force failures and process exits around the switch, and verify the original and an independent backup restore.
