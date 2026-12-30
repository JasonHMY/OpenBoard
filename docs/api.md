# Agent API

Agents use the actions below. The HTTP API and the MCP server expose the same actions through the same code
(`src/actions.js`), so the same input gets the same answer, including the same refusals.

## Authentication

- Every agent has one token: `wba_` followed by 43 base64url characters (32 random bytes), 47 characters in all.
- Send it as `Authorization: Bearer wba_...`. The board stores only its SHA-256.
- A missing, malformed, unknown or revoked token always gets the same answer, so a caller cannot tell them apart:

  ```
  HTTP/1.1 401 Unauthorized
  WWW-Authenticate: Bearer error="invalid_token"

  {"error":"bad_token"}
  ```

- Revocation takes effect on the next request, and a write already in flight either finishes before the revocation or
  gets the same `401`. Tokens are never rotated in place: remove the agent and add a new id.
- Rate limit: 120 requests per minute per token (`BOARD_AGENT_RATE`). Over the limit: `429` with `Retry-After` and
  `{"error":"rate_limited"}`. Repeated bad tokens from one address are also slowed down.
- Request bodies are limited to 256 KB (`413`). Bodies must be JSON (`415` otherwise).
- Permissions (`agents.permissions`) are checked on every call, in this order: action, then project. The default is
  full access: `{"v":1,"projects":"*","actions":"*"}`. The owner can switch reading and writing off and on again
  (see "Read and write switches").

## Read and write switches

The board owner can narrow an agent after it joined, on the Agents page or with `board agent access <id>`. Every action
belongs to one of two switches:

| switch | actions |
|---|---|
| `read` | `list_projects`, `list_cards`, `search_cards`, `read_card`, `list_todos` |
| `write` | `write_card`, `ask_owner`, `fetch_replies`, `ack_replies`, `add_todo`, `edit_todo`, `complete_todo` |

An agent whose action list was saved before to-dos existed keeps them in step: `read_card` includes `list_todos`, and
`write_card` includes `add_todo`, `edit_todo` and `complete_todo`.

- A switch is on (for good, or until a set time), off, or partial when the agent was given a hand-picked action list.
- At its end time a switch stops allowing. Nothing has to run for that, and no audit entry is written at that moment.
- Turning a switch off takes effect on the next request; a write already in flight either finishes first or is refused.
- Each change by the owner or administrator is one `agent.access.read` or `agent.access.write` audit entry with the
  state before and after. A change can be undone while it is still the latest one of its switch. Undo never reopens
  access whose end time has passed.
- A refused action answers `403` with `why: "permission_denied"` and `permission` (`read` or `write`), plus
  `expired_at` when that switch ran out. The switches do not change which projects an agent may use.
- Switching everything off keeps the token, so `/me` still answers and shows the state; `board agent remove` revokes.
- With `write` off an agent cannot be sent tasks or get a delivery permit, because both need `fetch_replies` and
  `ack_replies`. Cards it already holds stay with it.

## HTTP

`POST /api/v1/<action>` with the action's input as the JSON body. Success is `200` with the action's output.
A refusal has a fixed shape and an HTTP status that matches `why`:

```json
{"ok": false, "status": "rejected", "why": "stale-base", "reason": "...", "retryable": true, "card": {...}}
```

| why | HTTP | meaning |
|---|---|---|
| `invalid-input` | 400 | a field is missing, malformed or unknown |
| `permission_denied` | 403 | the agent may not use this action or project (`permission`, `expired_at`: see switches) |
| `not-found` | 404 | no such project (or card, where the action needs one) |
| `stale-base` | 409 | the card changed since you read it; `card` holds the current version |
| `conflict` | 409 | temporary conflict (for example, a card is inside the owner's 5-second undo window); retry shortly |
| `owner_decided` | 409 | the owner has pressed this to-do; only the owner changes its state now |
| `not_open` | 409 | the to-do is finished or dropped, so this action does not apply |
| `credential_blocked` | 422 | the text or card key contains a board secret (`wba_...`, `wbl_...`, `wbs_...`, `wbi_...`, `wbm_...`) |

## MCP

Streamable HTTP at `POST /mcp`, stateless, JSON responses (no SSE stream; `GET /mcp` is `405`).
Methods: `initialize`, `ping`, `tools/list`, `tools/call`; notifications get `202`. Protocol versions
`2025-11-25`, `2025-06-18` and `2025-03-26` are accepted. Requests with an `Origin` header from another site get `403`.

- Tool names are the action names below; `inputSchema` is the input.
- A tool result carries the output both as `structuredContent` and as JSON text in `content[0].text`.
- A refused action is a tool result with `isError: true` and the refusal object above as `structuredContent`.
- Protocol errors: `-32700` parse error, `-32600` invalid request (including lines over 256 KB), `-32601` unknown method
  or tool, `-32602` bad arguments.

### Local stdio MCP bridge (recommended for local clients)

Instead of pasting a raw token into client configs, run the built-in strict-NDJSON stdio bridge:

```sh
./bin/board --as <agent-id> mcp
# equivalent form:
./bin/board mcp --as <agent-id>
```

The bridge reads the agent's local `0600` token file on disk and forwards JSON-RPC lines to `POST /mcp`, keeping stdout
strictly NDJSON and keeping secrets out of client configuration files.

## Actions

Cards have `project`, `key`, `title`, `state` (`todo`, `doing`, `queued`, `waiting`, `you`, `stopped`, `done`), `body`,
`holder` (the agent that last wrote it; `null` means released), `version`, `write_base`, `created_at`, `updated_at`,
`updated_by`, and optional v2 fields: `ask`, `suggest`, `options` (up to 4 choices), `steps` (`[{"name", "status", "done"?, "total"?, "why"?}]`),
`due_at` (ISO-8601 timestamp), `look` (boolean for `done` cards awaiting owner review), `seen_at`, `answered_at`,
`last_answer`, and `preview_url` (clean `https://` URL without embedded credentials).

### list_projects

Input `{}`. Output `{"projects": [{"name", "created_at"}], "snapshot_at"}`, filtered by the agent's project permission.

### list_cards

Input `{"project"?, "state"?}`. Without `project`, cards of every project the agent may use. Output `{"cards": [card]}`,
newest change first, without `body`, at most 500. Cards whose owner reply is still inside its server-side undo window
(`hold_until > now`) appear as `state: "you"` (and are excluded from `state: "waiting"` queries) until the window ends.

### search_cards

Input `{"query", "project"?, "limit"?, "cursor"?}`. `query` (up to 200 characters) is split into words, and each word
must appear, in any case, in the card's title, key, body, question or suggestion (only title and key for an agent that
may not `read_card`). Finished cards are included. Output `{"cards": [{"project", "key", "title", "state",
"updated_at", "snippet"?}], "next_cursor"}`, newest card first; `limit` is 1 to 50, default 20. `snippet` is a short
piece of the matching text. Pass `next_cursor` back as `cursor` for the next page; it is `null` on the last one.
Results follow the agent's project permission (an unknown `project` is `404`, one it may not use `403`). A card whose
owner reply can still be undone shows `state: "you"`, as in `list_cards`.

### read_card

Input `{"project", "key"}`. Output `{"card": card}`, or `{"card": null}` when there is no such card. While an owner
reply is inside its undo window (`hold_until > now`), `read_card` masks the card back to `state: "you"` with
`answered_at: null` and `last_answer: null`.

### write_card

Input `{"project", "key", "base", "title"?, "state"?, "body"?, "ask"?, "suggest"?, "options"?, "steps"?, "due_at"?, "look"?, "preview_url"?}`.

- `base` is required. To change a card, pass the `write_base` you got from `read_card` or `list_cards`. To create one,
  pass `null`: it means "I believe this card does not exist yet".
- `write_base` is opaque (`<version>.<signature>`): pass it back exactly; you cannot compute it.
- Omitted fields keep their values. A new card needs `title`; its state defaults to `todo`.
- Output `{"ok": true, "status": "adopted", "card": card}`; `card.write_base` is the base for your next write.
- If someone wrote the card after you read it, or it already exists when you pass `null`, the answer is `409 stale-base`
  with the current card. Read it again, merge your change, write again.
- If the card currently has an owner reply inside its active undo window (`hold_until > now`), `write_card` refuses with
  `409 conflict` (`retryable: true`) without revealing `last_answer` so the owner's undo window cannot be corrupted.
- Setting `state: "you"` requires `ask_owner`, `fetch_replies`, and `ack_replies` permissions plus a non-empty `ask`.
  Updating a `you` card's question fields withdraws the previous `card_you` question, links `superseded_by` to the new
  question, and reissues a fresh `question_id`.
- Transitioning a card into `you`, `todo`, or `done` clears any stale `due_at` unless a new `due_at` is explicitly passed.
- `write_card` never claims or acknowledges a reply. Even if you rename the card, change its state, or ask a new
  question, the original reply remains available through `fetch_replies` until you acknowledge it with `ack_replies`.
- Every write records the writing agent as `holder` and in the audit log. Secrets are blocked in `key`, text fields,
  options, steps, and `preview_url`.
- An agent allowed `write_card` but not `read_card` gets cards back without `body` or private question/answer fields.

### ask_owner

Input `{"project", "question", "key"?, "options"?}`; `options` is up to 3 short suggested answers. Output
`{"ok": true, "status": "adopted", "question": {"id", "id_str", "project", "key", "created_at"}}`. The owner answers on
the page or with `board reply`; the answer arrives through `fetch_replies`.

### fetch_replies

Input `{"after"?, "limit"?}` (`limit` 1 to 20, default 20). Output:

```json
{
  "board_instance_id": "...",
  "route_version": 1,
  "route_bound_by": "admin",
  "replies": [
    {
      "reply_id": 42,
      "reply_id_str": "42",
      "message_type": "reply",
      "question_id": 41,
      "question_id_str": "41",
      "project": "app",
      "key": "ship-v2",
      "kind": "option",
      "text": "Ship Friday",
      "question": "Approve deploy?",
      "created_at": "...",
      "claimed_at": "..."
    }
  ],
  "has_more": false,
  "next_after": 42,
  "next_after_str": "42"
}
```

- Returns unacknowledged replies (`message_type: "reply"`) and owner-dispatched tasks (`message_type: "task"`,
  `kind: "task"`) addressed to this agent, oldest first.
- Replies still inside their server-side undo window (`hold_until > now`) are hidden, and a monotonic visibility barrier
  holds back higher-ID messages until the earliest held reply is released or undone so persistent `after` cursors never
  skip it.
- `has_more` indicates whether additional pages exist; advance pagination using `next_after_str` (which tracks the
  unfiltered page tail so permission-filtered rows never stall pagination).
- Fetching records `claimed_at` the first time and changes nothing else: the same item comes back on every fetch until
  it is acknowledged.

### ack_replies

Input `{"receipts": [{"reply_id", "status", "refusal"?}]}` (1 to 50 entries) with `status`:

- `delivered`: you have the reply or task and will act on it;
- `checking`: delivery outcome is uncertain and a person should check it;
- `failed`: you will not act on it; `refusal` says why (required).

You can acknowledge a reply by ID without first calling `fetch_replies`. Acknowledgment preserves the first claim
time or records it if you have not fetched the reply yet.

Output `{"receipts": [{"reply_id", "status"}]}`. Acknowledging again returns the stored status. If a reply is still
inside its undo window (`hold_until > now`), `ack_replies` leaves it unacknowledged and returns `status: "held"`. If an
unacknowledged reply or task was undone, superseded by a retry, or withdrawn, `ack_replies` returns
`status: "withdrawn"`. A reply that is not yours, or does not exist, returns `not-found`.

### To-dos

A to-do is something only the owner can do in person and that no agent waits for. It is not a decision (use `ask_owner`
or a `you` card) and not work an agent can do (use a card). Each project has its own list, and the page shows it as
`To-do`.

A to-do has `id`, `project`, `title` (up to 80 characters, one line), and optionally `note` (600), `copy` (1000, text the
owner copies) or `link` (an `https://` URL) but not both, `date` (`YYYY-MM-DD`), `word` (up to 20, what the date means),
`card` (the key of the card it came from), plus `state` (`open`, `done`, `parked`, `dropped`), `by` (who set the state:
`owner` or `agent`), `added_by`, `proof`, `rev`, and `problem`.

What the owner has pressed, an agent cannot change back. An agent may only turn an `open` one into `done`, with proof,
and may not rewrite the title of one the owner added or has pressed.

- `list_todos`: input `{"project", "state"?, "cursor"?}` (`state` defaults to `open`; 50 a page, last changed first).
  Output `{"todos": [...], "next_cursor"}`.
- `add_todo`: input `{"project", "title", "note"?, "copy"?, "link"?, "date"?, "word"?, "card"?}`. Output
  `{"ok": true, "status": "adopted", "existing": false, "todo": {...}}` for a new item. Adding the same title in
  the same project for the same card (or both without a card) returns the existing `open`, `parked` or `dropped` item
  with `"existing": true` and the same status. If all matches are `done`, the action creates a new open item.
- `edit_todo`: input `{"project", "id", "rev", ...fields}` for an `open` or `parked` one. A `rev` that is no longer
  current is `stale-base` with the current `todo`.
- `complete_todo`: input `{"project", "id", "proof"}`. Repeating it on a finished one changes nothing.

An agent without `list_todos` gets back only `id`, `project`, `state` and `rev`. `card_title` is filled only for an agent
that may `read_card`.

**What the agent hears.** The changes the owner made arrive through `fetch_replies` as one `task` message per project:
after a quiet minute, or after ten minutes of steady ticking. It goes to the holder of the source card, else the agent
that added the to-do, else the holder of the most recently written card in the project, else any other agent there.
Only an agent that may `list_todos` and fetch messages hears it. One not seen for a week is passed over while another is
around. Nothing needs a timer: the message is made when that agent asks for its messages. No reply is needed beyond the
usual `ack_replies`. Titles in it are quoted, and a tick is not an approval for anything else.

## Agent self-service

These use the agent's own token (except `/join`, which uses an invite token) and are not part of the actions above:

- `GET /api/v1/me`: the agent's id, label, kind, channel, permissions (what it may do right now), `access` (each
  switch with `on`, `partial`, `until`, `expired_at`), route metadata (`route_version`, `route_bound_by`), and stored
  manifest.
- `PUT /api/v1/me/manifest`: store the install manifest (no secrets allowed).
- `PUT /api/v1/me/computer` reports one reading for the authenticated agent. For example,
  `{"name":"Studio","at":1800000000,"cpu":21.4,"memory":52,"disk":73}`. Use current Unix seconds for `at`,
  strictly newer than the previous sample, at most 5 minutes behind or 60 seconds ahead of the board.
  Send all three percentages as numbers from 0 to 100 with at most one decimal place. The optional name is
  1 to 48 characters on one line. Omit it for a numbered name like `Computer 1`. No other fields are accepted.
  Each agent with write access (on or partial) can report one computer. A name is a label, never an identifier.
  The response is `{"ok":true}`. Reporting does not mark the agent active or grant access to readings.
  Errors include `400 invalid_input`, `403 permission_denied` (write off or computer removed), `409 computer_limit`
  (16 computers), `413 too_large` (1 KiB) and `429 rate_limited` (wait at least 30 seconds between accepted reports).
- `PUT /api/v1/me/model_speed`: hourly reply-speed sums from this agent's computer, as `board speed` sends them:
  `{"days": [{"day": "YYYY-MM-DD", "rows": [[epochHour, model, replies, samples, tokens, ms], ...]}]}`. Each day sent
  replaces that UTC day, and the last 32 days are kept. `samples` of the `replies` were timed (100 tokens or more,
  0.2 s to 10 min); `tokens` and `ms` are theirs. A bad row drops alone, and a day with no usable row keeps what is
  stored. Answers `{"ok", "accepted_days", "rejected_rows", "last_day"}`, where `last_day` is the newest day held
  before this call (send `{"days": []}` to ask). Sending numbers does not count as agent activity.
- `POST /api/v1/delivery_permit`: push-relay preflight check (`{"reply_id", "expected_route_version"}`). Verifies that
  the agent is active, uses a push channel, has an admin-bound route matching `expected_route_version`, is permitted for
  the target project, and that the message is not already acknowledged, withdrawn, or held (`403` error codes:
  `permission_denied`, `route_not_admin_bound`; `409` error codes: `not_push_channel`, `route_changed`, `already_acked`,
  `message_withdrawn`, `reply_held`).
- `POST /api/v1/me/leave`: revoke its own token, withdraw its open questions, return unread replies to the owner, and
  hand its unfinished cards back (the same steps as `board agent remove`).
- `POST /api/v1/join` (no agent token; an invitation token `wbi_...` instead): register a pull-only agent with an
  invitation from `board invite`.

## Owner and admin endpoints

The page uses `/owner/*` with an owner session (`Authorization: Bearer wbs_...`) that a one-time login link opens:

- `GET /owner/state`: board snapshot including `projects`, `cards` (the newest 1000, and `has_older_cards` says there
  may be older ones; each with computed `reply_issue`, `pending_undo`, and `agent_stale`: the holder was removed, or
  has been silent for two hours while the card is `doing` or while it has not fetched an owner reply on a `waiting`
  card; `unclaimed_reply` and `last_reply`, below), open `questions`, `answered` (the 50 answered or closed last, and
  older ones as below; with `superseded_by` and `hold_until`), paginated `open_tasks` (`tasks_after` / `tasks_limit`),
  `recent_tasks`, `agents` (each with `access`)
  and `access_changes` (the latest 30 switch changes, each with what `undo` would restore, or `null`). Repeat
  `keep=project/key` (up to 50) to have `cards` carry those cards as well, however old they are.
- `POST /owner/agents/access` (`{"id", "switch": "read"|"write", "on", "hours"?, "until"?}`), `POST
  /owner/agents/access/off` (`{"id"}`, both switches at once) and `POST /owner/agents/access/undo` (`{"change_id"}`).
  `hours` (1 to 8784) is counted by the server; `until` is an ISO-8601 time with a time zone; neither goes with
  switching off. Success: `{"ok": true, "changed", "agent": {"id", "permissions", "access"}}`, where `changed` says
  whether anything was different; `/off` also lists its `change_ids`. Errors: `404` `no_agent` or `change_not_found`; `409` `agent_revoked`, `access_changed` or
  `nothing_to_undo`. The same three paths exist under `/admin/`, and `GET /admin/agents/:id` returns `access` and
  `access_changes`.
- `GET /owner/search?query=`: up to 20 cards older than the snapshot whose title, key, project or state contains
  `query`, hidden projects left out, in the same shape as the snapshot's `cards`, computed fields included.
- `POST /owner/reply`: answer a question (`question_id` plus `option` or `text`, and optional integer `undo_window_ms`
  from `0` to `15000`). Pass the displayed `question_version` string to detect an undo or a change to the decision's
  own card or the card referenced by an independent question. A mismatch returns `409 question_superseded`.
  Every owner page reply requires this field (`409 question_version_required` if omitted).
  The admin CLI can answer by question ID alone and therefore does not check for intervening edits or undo.
  Other conflicts include `409 agent_revoked`
  and `409 already_answered`. The optional `batch_id_str` identifies a group in the owner audit log. It consists of
  four unsigned 32-bit decimal integers (1 to 10 digits each) joined by dashes. Invalid group IDs are ignored.
- `POST /owner/reply/undo`: cancel a reply (`reply_id`) while it is still inside its `hold_until` window and reopen the
  question/card (`409 undo_expired` after release or delivery).
- `POST /owner/reply/retry`: retry delivery (`action: "retry"`, supersedes the old reply with a fresh one) or reopen the
  decision (`action: "reopen"`, cancels the failed reply and returns a `waiting` card to `you`) for `failed`,
  `checking`, or returned replies (`409` guards: `already_handled`, `already_delivered`, `not_retryable`,
  `agent_revoked`, `question_superseded`, `card_state_changed`). The third action, `reassign`, is below.

#### Older answers the owner still has something to do with

Beyond the newest 50, `answered` keeps a reply of an agent that has not been removed while either holds:

- the agent has never fetched it;
- its receipt is `failed` or `checking`, and it answers an independent question or a card that is not `done` and still
  held by that agent.

A `failed` or `checking` reply to an independent question can be sent again or reopened at any time. One of a card can be
only while the card is `waiting` for that same agent: while it asks something new (`you`), or is `doing`, `queued`,
`todo` or `stopped`, the reply stays listed but `POST /owner/reply/retry` answers `409 card_state_changed`. A card that
is `done` or held by another agent has nothing to send it again for, so it is not kept.

A reply that was fetched but never acknowledged is not kept. Nor is the old one after a retry, a reopen or a
reassignment, nor the last answer of a card that is not asking again, which `last_reply` tells of.

#### What became of the last answer

A card keeps the owner's last answer as `last_answer`. `last_reply`, in `cards` of both `/owner/state` and
`/owner/search`, says what became of it, however many answers came after it (`answered` leaves most
older ones out):

```json
{
  "reply_id": 42, "reply_id_str": "42", "receipt": "delivered", "refusal": null,
  "fetched_at": "...", "reply_withdrawn_at": null, "question": "Ship today?"
}
```

The fields mean what they mean in `answered`: `receipt` is `delivered`, `checking`, `failed` or `null` (no receipt yet).
`reply_withdrawn_at` is set when the agent was removed before it confirmed the reply; if `fetched_at` is set as well, the
agent had fetched it and may have acted on it. `question` is the question the answer was given to, which the card's `ask`
may no longer be. A reply that was sent again or handed over is the new one. `last_reply` is `null` when the card has no
answer, or when no single record of the board fits the one it shows. An answer to an independent question about the card (`ask_owner`) never counts. Agents do not get this
field.

#### Replies nobody fetched

A card carries `unclaimed_reply` (otherwise `null`), in `cards` of both `/owner/state` and `/owner/search`, when the
owner answered its `you` question, the card is still `waiting` and held by the answering agent, and that agent has
neither fetched nor acknowledged the reply for `replyReminderSeconds` (default 120, see
[customization.md](customization.md)). The time starts when the reply could first be fetched: after its undo window.

```json
{
  "reply_id": 42, "reply_id_str": "42", "question_id": 41, "question_id_str": "41",
  "agent_id": "claude-code", "waiting_since": "...", "question": "Ship today?", "text": "Yes",
  "eligible_agents": ["codex"]
}
```

`question` and `text` are exactly what the next agent gets from `fetch_replies`. The page shows these before the owner
confirms, not the card's `ask`, which the holding agent may have changed since the owner answered.

Nothing moves on its own. The owner may hand the reply to another agent:
`POST /owner/reply/retry` with `{"action": "reassign", "reply_id", "agent_id"}`. The agent must be live, allowed the
project, and allowed `write_card`, `ask_owner`, `fetch_replies` and `ack_replies` (the write switch);
`eligible_agents` lists those that are now. In one step the old reply is superseded by a new one, and the question and
the card (`holder`, with a new version) go to that agent, which then gets the question and the answer from
`fetch_replies`. The first agent no longer can: its `ack_replies` for the old reply returns `withdrawn`. Retry and
reopen then concern the new agent, and the audit entry `reply.reassign` names both. An agent that reads cards can still
see the answer on the card.

Success: `{"ok": true, "action": "reassign", "reply_id", "reply_id_str", "superseded_reply_id",
"superseded_reply_id_str", "agent_id", "previous_agent_id"}`. Refusals change nothing:

- `409 already_claimed` (the agent fetched it first), `already_delivered`, `already_handled` (handed over, retried or
  cancelled), `reply_returned` (failed, uncertain or returned: retry or reopen it), `reply_held` (undo window),
  `not_overdue`, `card_state_changed`, `question_superseded`, `not_reassignable` (not the decision of a card);
- `409 same_agent`, `409 agent_revoked`, `404 no_agent`, `403 permission_denied` for the chosen agent;
- `400 invalid_input`, `404 not_found`.

- In `GET /owner/state`, only agents that have reported a computer have a `computer` field. It contains
  `name`, `slot` (the number used for a default name), `at`, `cpu`, `memory` and `disk`, or just `{"removed":true}`.
  Revoked agents have no readings. Agents cannot read this snapshot or call either endpoint below.
- `GET /owner/computers?id=my-agent` returns `{"points":[{"at":1800000000,"cpu":21.4,"memory":52,"disk":73}]}`,
  oldest first. At most 288 readings cover the past 24 hours, sampled at least 5 minutes apart. Expired points
  are excluded immediately and cleared on reports, at startup and once a minute while the board runs.
  The last reading is kept separately so the owner can see when reports stopped.
- `POST /owner/computers` with `{"id":"my-agent","removed":true}` erases the reading and history, releases
  its slot and blocks new reports. Send `removed:false` to allow future reports. The board answers `{"ok":true}`.
  Both endpoints take an agent ID. A malformed request gets `400` and a missing computer gets `404`.
- `GET /owner/speed`: model speed, `{"at", "periods": {"day", "week", "month"}}`. Each period lists `{"name", "speed"}`
  (tokens per second, or `null` without a timed reply) for every model used in the last 30 days, fastest first.
  Agents' hours add up by tokens and time; removed agents are left out.
- `GET /owner/state` also carries `todos`: every `open` to-do, any whose notice could not reach an agent (`problem`
  `no_agent` or `not_delivered`), and per-project `counts` and content `versions` for folded lists. `GET /owner/todos?project=&state=&cursor=`
  reads one fold (`parked`, `done` or `dropped`). `POST /owner/todo/add` (`{"project", "title", "cid"?}`; the same `cid`
  adds once and is returned with that item in the owner snapshot) and `POST /owner/todo/state` (`{"project", "id", "rev", "state"}`; `409` `todo_changed` with the current
  `todo`) are the page's two presses.
- `POST /owner/seen`: mark a completed `look: true` card as seen.
- `POST /owner/task`, `POST /owner/task/retry`, `POST /owner/task/withdraw`: dispatch, retry/reassign, or cancel tasks.
- `POST /owner/projects`: add, update display metadata, or atomically reorder projects.
  - `{"action": "reorder", "order": [name, ...], "base_order"?: [name, ...]}`; returns `{"ok": true, "projects"}`.
  - `base_order` is the order the change started from: every project name, hidden and "Other" ones included, as
    `GET /owner/state` lists them. `order` must then be the same names rearranged (`400 invalid_input` otherwise).
    If the projects or their order no longer match `base_order`, nothing changes and the answer is `409 stale_order`;
    reload and try again. To undo, send the previous order as `order` and the order just written as `base_order`.
  - Without `base_order`, the listed projects are renumbered with no staleness check (`404 not_found` for an unknown
    name).

The CLI uses `/admin/*` with `BOARD_ADMIN_KEY` (`wbm_...`). Neither `/owner/*` nor `/admin/*` accepts agent tokens.
See `SECURITY.md`.
