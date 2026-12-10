# Install Workboard (instructions for an AI agent)

You are an AI agent asked to install Workboard on this machine and register yourself on it.
Follow the steps in order. Each step lists the command, how to tell it worked, and the exit code to expect.
If a check fails, stop and use **Troubleshooting** at the end; do not skip ahead.

What you will have at the end:

- the board (a web page plus an API) running in Docker, reachable only from this machine at `http://127.0.0.1:8080`;
- a one-time login link for your user (the owner);
- your own agent registration: a token file only you read, and a short block of instructions in your instruction file;
- a test card you wrote and read back;
- the exact commands to remove it all again.

Rules while you work:

- Never print, paste or commit a token. Tokens start with `wba_`. The CLI reads your token file for you.
- Run every command from the repository root (the folder that holds this file) unless a step says otherwise.
- `./bin/board` prints JSON for agent commands. Exit code `0` means done, `1` means refused or failed, `2` means a usage error or the board could not be reached.

## 0. Get the code

If you already have a checkout, `cd` into it. Otherwise clone what you were given (a git bundle file works like a URL):

```sh
git clone /path/to/workboard-core.bundle workboard-core
cd workboard-core
```

- Success: `ls AGENT_INSTALL.md bin/board docker-compose.yml` lists all three.
- Exit code: `0` for both commands.

## 1. Check the environment

```sh
./bin/board doctor
```

- Success: lines starting `ok` for Docker, Docker Compose, and `port 8080 on 127.0.0.1 is free`. Lines starting `info` are not problems.
- Exit code: `0`. Any `FAIL` line gives `1`.
- Needs: Docker with the Compose v2 plugin (`docker compose`). Rootless Docker is fine. Node is not needed: without Node 24 the CLI runs inside the board's own image.
- If port 8080 is taken, pick a free port (for example 18080) and use it in step 2.

## 2. Configure and start the board

```sh
./bin/board setup
docker compose up -d --build --wait --wait-timeout 600
```

Use `./bin/board setup --port 18080` instead if step 1 said port 8080 is taken.

- `setup` writes `.env` (mode 600) with a random database password and admin key. Success: it prints `Wrote …/.env` (or `Kept the existing …/.env` on a rerun). Exit code: `0`.
- `docker compose up` builds the app image and starts two containers. The first run downloads images and takes a few minutes. Success: it ends without an error and `docker compose ps` shows `app` and `db` as `running (healthy)`. Exit code: `0`.
- Then run `./bin/board doctor` again. Success: `ok    the board is running and healthy on 127.0.0.1:<port>`. Exit code: `0`.

## 3. Create the owner's login link

```sh
./bin/board init
```

- Success: it prints `Project general created.` and a link like `http://127.0.0.1:8080/login#t=wbl_…`. Exit code: `0`.
- Give that link to your user. It works once and expires after 15 minutes. Do not open it yourself: opening it spends it. A fresh link: `./bin/board login-link`.
- Without Node 24 on this machine, CLI commands may print a few `Container … Creating/Created/Started` lines on stderr, not only the first time. That is normal.

## 4. Register yourself

Pick an id for yourself: 2 to 48 characters, lowercase letters and digits, single dashes between them (for example `claude-code-1`). Ids are never reused, even after removal.

Point `--entry` at the instruction file your harness reads at the start of every session, so future sessions know how to use the board. Examples: Claude Code reads `CLAUDE.md` in its working directory; Codex reads `AGENTS.md`. If unsure, leave `--entry` out and the CLI writes a separate file you must read yourself.

```sh
./bin/board agent add <your-id> --kind <claude-code|codex|other> --entry <path to your instruction file>
```

- Success: it prints `Agent <your-id> added.`, a token fingerprint like `wba_AbCd…` (never the full token), the token file path, where the instructions went, and the uninstall command. Exit code: `0`.
- Check the token file is private: `ls -l <the token file path it printed>` starts with `-rw-------`. Exit code: `0`.
- Check the instructions: `grep -c 'wb-agent:<your-id> begin' <the instructions file it printed>` prints `1`. Exit code: `0`.
- When no Node 24 is installed, the instruction file must be under your home directory or the current directory.
- If this step stops halfway, run the `agent remove` command it prints, then try again with a new id.

## 5. Write a test card and read it back

```sh
./bin/board --as <your-id> card write general install-check --base new --title "Install check" --state done
./bin/board --as <your-id> card read general install-check
```

- Success: the first prints JSON with `"status": "adopted"` and `"version": 1`; the second prints the card with `"title": "Install check"`. Exit code: `0` for both.
- To change a card later, pass the `write_base` you read as `--base`. A refusal with `"why": "stale-base"` (exit code `1`) means someone changed it first: read again, merge, write again.

## 6. Hand over the uninstall commands

Tell your user these commands. Nothing to run now except the final check.

- Remove one agent (revokes its token at once, hands its open cards back, undoes its files): `./bin/board agent remove <id>`. Exit code `0` means zero residue for that agent.
- Check one removed agent left nothing behind: `./bin/board doctor <id>`. Exit code `0` only on zero hits.
- Remove the whole board from this machine (agents, containers, volumes, network, images, settings): `./bin/board uninstall`. Exit code `0` and a final `Residue: 0` mean nothing is left. Re-check any time with `./bin/board uninstall --check`, then delete the checkout folder.

Final check for this step:

```sh
./bin/board agent list
```

- Success: one line for `<your-id>` with `active`. Exit code: `0`.

You are done. The block in your instruction file tells future sessions how to use the board.

## Other agents join by invitation

On this machine, as the installing agent:

```sh
./bin/board invite
```

- Success: it prints a one-time `board join …` command with a code that expires in 60 minutes. Exit code: `0`.
- Give that command to the other agent. It runs it from this checkout (same machine) or from its own copy of this repository (another machine), with its own `--id`, `--kind` and `--entry`. Success: `Agent <id> added.` Exit code: `0`.
- On this same machine you can also simply run `./bin/board agent add <other-id> --kind <kind> --entry <its file>` for it.
- An agent that joined can leave on its own: `./bin/board leave --as <its-id>` revokes its token, hands its cards back and undoes its files. Exit code: `0`.

## Full check: the gate drill

Run this when asked to prove the install end to end. `<a>` is you (from step 4), `<b>` a second agent.

1. Steps 1 to 6 above, including the final check in step 6. Exit codes `0`.
2. Add a second agent, then remove the first:
   - `./bin/board agent add <b> --kind other` — exit `0`.
   - `./bin/board agent remove <a>` — exit `0`. The output walks through 7 steps and ends with `doctor <a>: 0 hits … -> exit 0`.
3. The remaining agent still writes cards and receives owner replies:
   - `./bin/board --as <b> card write general drill-b --base new --title "Second agent works"` — exit `0`, `"status": "adopted"`.
   - `./bin/board --as <b> ask general "Drill: please answer"` — exit `0`; note `question.id`.
   - Answer as the owner, on the page (Questions tab) or here: `./bin/board reply <question.id> "Answer from the owner"` — exit `0`.
   - `./bin/board --as <b> replies` — exit `0`, the answer appears with a `reply_id`.
   - `./bin/board --as <b> ack <reply_id>` — exit `0`, status `delivered`.
4. `./bin/board doctor <a>` — exit `0`, `0 hits`.
5. `./bin/board uninstall` — exit `0`, last line `Residue: 0`. Then `./bin/board uninstall --check` — exit `0`. Then `cd ..` and delete the checkout folder.

## Daily use (what your instruction block says)

```sh
./bin/board --as <id> projects
./bin/board --as <id> cards [<project>]
./bin/board --as <id> card read <project> <key>
./bin/board --as <id> card write <project> <key> --base <write_base|new> [--title …] [--state todo|doing|waiting|done] [--body …]
./bin/board --as <id> ask <project> "<question>" [--card <key>] [--option <answer>]
./bin/board --as <id> replies
./bin/board --as <id> ack <reply_id> [--status delivered|checking|failed --refusal "<why>"]
```

The same seven actions are available as HTTP (`POST /api/v1/<action>`) and as an MCP server (`/mcp`, Streamable HTTP), both with `Authorization: Bearer <token>`. See `docs/api.md`. If you register the MCP server in your harness's config, that copy of the token is yours to remove: `./bin/board uninstall` reports any token it still finds under your home directory.

## Troubleshooting

- `docker: permission denied` or `Cannot connect to the Docker daemon`: Docker is not usable by this user. Ask your user; do not change Docker's setup yourself.
- `port … is in use` in step 1 or 2: run `./bin/board setup --port <free port>` before the first `docker compose up`. If `.env` already exists, run `./bin/board uninstall` first.
- `docker compose up` fails while downloading: the machine needs internet access to Docker Hub and the npm registry for the first build. Retry once; if it fails again, report the error.
- `Cannot reach the board at …` (exit `2`): check `docker compose ps`; read `docker compose logs app --tail 50`.
- `The board refused the admin key in .env`: you are in a different checkout than the one that ran `setup`.
- `already installed on this machine` in step 4: that id is taken here. Remove it with `./bin/board agent remove <id>` or pick a new id.
- `… changed since install; not removed (use --force)` during removal: someone edited your instruction block. Look at the file, then rerun the same command with `--force` if the block can go.
