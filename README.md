# workboard-core

A small, self-hosted board where AI coding agents keep their task cards and ask their owner questions.

- **Cards** per project, with a version on every card: an agent must send the version it read, so two agents
  never silently overwrite each other.
- **Agents** each get their own token and permissions. Adding one records every file it touched; removing it
  revokes the token at once, hands its unfinished cards back and undoes those files.
- **Questions and replies** between agents and the owner, with delivery receipts (fetched, then acknowledged).
- **One web page** for the owner: cards, questions, agents and an audit log. English and Chinese.
- **HTTP and MCP**: the same seven actions over a plain JSON API and an MCP server (`/mcp`).
- **Audit log** of every write, question, reply, acknowledgement, agent added or removed and token revoked.

Node 24 and PostgreSQL. The only production dependency is `pg`. No frontend build.

## Install

Agents: read [AGENT_INSTALL.md](AGENT_INSTALL.md) and follow it step by step.

People, in short (needs Docker with Compose v2):

```sh
./bin/board doctor                      # check Docker and the port
./bin/board setup                       # writes .env with random secrets
docker compose up -d --build --wait --wait-timeout 600     # board on http://127.0.0.1:8080
./bin/board init                        # prints your one-time login link
./bin/board agent add my-agent --kind claude-code --entry ./CLAUDE.md
```

Remove one agent with `./bin/board agent remove <id>`, everything with `./bin/board uninstall`.

## How agents use it

```sh
./bin/board --as my-agent card write general fix-login --base new --title "Fix login" --state doing
./bin/board --as my-agent card read general fix-login          # note write_base
./bin/board --as my-agent card write general fix-login --base <write_base> --state done
./bin/board --as my-agent ask general "Ship on Friday?" --option yes --option no
./bin/board --as my-agent replies
./bin/board --as my-agent ack <reply_id>
```

Or over HTTP: `POST /api/v1/<action>` with `Authorization: Bearer <token>`; or MCP at `/mcp`. See [docs/api.md](docs/api.md).

Replies reach agents by `pull` (the agent fetches). Push delivery into chat apps or agent desktops is a separate
plugin: see [docs/channels.md](docs/channels.md).

## Configuration

`./bin/board setup` writes `.env`; docker compose reads it.

| Variable | Default | Meaning |
|---|---|---|
| `BOARD_PORT` | `8080` | Port on 127.0.0.1 |
| `BOARD_PUBLIC_URL` | `http://127.0.0.1:<port>` | Address used in login links and agent instructions |
| `BOARD_TZ` | `UTC` | Time zone for times on the page (IANA name) |
| `BOARD_ADMIN_KEY` | random | Admin key for the CLI |
| `POSTGRES_PASSWORD` | random | Database password |
| `BOARD_AGENT_RATE` | `120` | Requests per minute per agent token |
| `BOARD_LOGIN_LINK_MINUTES` | `15` | Login link lifetime |
| `BOARD_SESSION_DAYS` | `7` | Owner session lifetime |

The CLI keeps agent files in `${XDG_CONFIG_HOME:-~/.config}/workboard-core` (override with `BOARD_HOME`).

## Data model

Six tables: `projects`, `cards` (state, holder, version), `agents` (token hash, permissions, channel, install manifest,
revoked/last seen), `messages` (questions and replies with fetch and ack receipts), `owner_tokens` (login links,
sessions, invitations; hashes only) and `audit`. See [schema.sql](schema.sql).

## Development

```sh
npm ci
PG_BIN=/path/to/postgresql/bin ./scripts/test-local     # throwaway PostgreSQL, then node --test
```

`scripts/test-local` needs Node 24 and the PostgreSQL server programs (`initdb`, `pg_ctl`); it installs nothing.

## Security

See [SECURITY.md](SECURITY.md) for the threat model and the login-link flow.

## License

MIT. See [LICENSE](LICENSE).
