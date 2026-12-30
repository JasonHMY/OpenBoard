-- OpenBoard SQLite schema (parity with PostgreSQL v2 schema).
-- Requires custom deterministic functions regexp(pattern, value) and now() registered on the connection.
-- Schema user_version is managed idempotently by src/db.js migrate().

create table if not exists board_meta (
  id           smallint primary key check (id = 1),
  instance_id  text not null check (instance_id regexp '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
);

create table if not exists projects (
  id            integer primary key autoincrement,
  name          text not null unique check (name regexp '^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$'),
  display_name  text,
  sort_order    integer not null default 0,
  in_others     boolean not null default 0 check (in_others in (0, 1)),
  hidden        boolean not null default 0 check (hidden in (0, 1)),
  icon          text,
  created_at    timestamptz not null default (now())
);

-- One row per agent, kept after removal so its history stays attributed.
create table if not exists agents (
  id              text primary key check (id regexp '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' and length(id) between 2 and 48),
  label           text not null,
  kind            text not null check (kind regexp '^[a-z][a-z0-9-]{0,39}$'),
  channel         text not null check (channel = 'pull' or channel regexp '^push-[a-z][a-z0-9-]{0,30}$'),
  route           json check ((channel = 'pull') = (route is null)),
  route_version   integer not null default 1 check (route_version >= 1),
  route_bound_by  text not null default 'legacy' check (route_bound_by in ('admin', 'legacy')),
  permissions     json not null default '{"v": 1, "projects": "*", "actions": "*"}',
  token_sha256    text not null unique check (token_sha256 regexp '^[0-9a-f]{64}$'),
  manifest        json not null default '{}',
  created_by      text not null,
  created_at      timestamptz not null default (now()),
  revoked_at      timestamptz,
  revoked_by      text,
  last_seen_at    timestamptz,
  computer        json,
  computer_history json,
  model_speed     json
);

-- holder null means the project owner holds the card. Every change bumps version.
create table if not exists cards (
  id           integer primary key autoincrement,
  project_id   bigint not null references projects(id),
  key          text not null check (key regexp '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$'),
  title        text not null,
  state        text not null check (state in ('todo', 'doing', 'queued', 'waiting', 'you', 'stopped', 'done')),
  body         text not null default '',
  holder       text references agents(id),
  version      integer not null check (version > 0),
  ask          text,
  suggest      text,
  options      json,
  steps        json,
  due_at       timestamptz,
  look         boolean not null default 0 check (look in (0, 1)),
  seen_at      timestamptz,
  answered_at  timestamptz,
  last_answer  text,
  preview_url  text,
  created_at   timestamptz not null default (now()),
  updated_at   timestamptz not null default (now()),
  updated_by   text not null,
  unique (project_id, key)
);

-- Questions go from an agent to the owner; replies and owner tasks go back.
create table if not exists messages (
  id             integer primary key autoincrement,
  kind           text not null check (kind in ('question', 'reply', 'task')),
  source         text not null default 'ask_owner' check (source in ('ask_owner', 'card_you')),
  card_id        bigint references cards(id),
  agent_id       text not null references agents(id),
  project_id     bigint not null references projects(id),
  card_key       text,
  question_id    bigint references messages(id),
  body           text not null,
  suggest        text,
  options        json,
  created_at     timestamptz not null default (now()),
  answered_at    timestamptz,
  reply_kind     text check (reply_kind in ('reply', 'option')),
  fetched_at     timestamptz,
  acked_at       timestamptz,
  receipt        text check (receipt in ('delivered', 'checking', 'failed')),
  refusal        text,
  withdrawn_at   timestamptz,
  cancelled_at   timestamptz,
  superseded_by  bigint references messages(id),
  hold_until     timestamptz,
  check ((kind = 'reply') = (question_id is not null)),
  check ((source <> 'card_you') or (kind = 'question' and card_id is not null))
);

create index if not exists messages_open_replies on messages (agent_id, id)
  where kind = 'reply' and acked_at is null and withdrawn_at is null;
create index if not exists messages_open_questions on messages (id)
  where kind = 'question' and answered_at is null and withdrawn_at is null;
create unique index if not exists messages_open_card_you on messages (card_id)
  where source = 'card_you' and kind = 'question' and answered_at is null and withdrawn_at is null;
create index if not exists messages_open_outbound on messages (agent_id, id)
  where kind in ('reply', 'task') and acked_at is null and withdrawn_at is null and cancelled_at is null and superseded_by is null;
create index if not exists messages_open_tasks on messages (id)
  where kind = 'task' and cancelled_at is null and superseded_by is null and (acked_at is null or receipt in ('checking', 'failed'));

-- What only the owner can do and no agent waits for (src/todos.js). told is the state an agent last heard of.
create table if not exists todos (
  id          integer primary key autoincrement,
  project_id  bigint not null references projects(id),
  title       text not null,
  note        text,
  copy_text   text,
  link        text,
  due_on      text,
  word        text,
  card_key    text,
  added_by    text references agents(id),  -- null: the owner
  state       text not null check (state in ('open', 'done', 'parked', 'dropped')),
  changed_by  text not null check (changed_by in ('owner', 'agent')),
  proof       text,
  told        text,
  untold_at   timestamptz,
  pressed_at  timestamptz,
  owner_at    timestamptz,
  notice_id   bigint references messages(id),
  cid         text unique,
  rev         integer not null check (rev > 0),
  created_at  timestamptz not null default (now()),
  updated_at  timestamptz not null default (now())
);
create index if not exists todos_project on todos (project_id, state, updated_at);
create index if not exists todos_untold on todos (id) where told is null or told <> state;

-- One-time login links, owner sessions and agent invitations. Only sha256 of each secret is stored.
create table if not exists owner_tokens (
  sha256      text primary key check (sha256 regexp '^[0-9a-f]{64}$'),
  kind        text not null check (kind in ('login', 'session', 'invite')),
  payload     json not null default '{}',
  created_at  timestamptz not null default (now()),
  expires_at  timestamptz not null,
  used_at     timestamptz
);

-- Who did what, when. Append-only from the application.
create table if not exists audit (
  id       integer primary key autoincrement,
  at       timestamptz not null default (now()),
  actor    text not null,
  action   text not null,
  project  text,
  target   text,
  detail   json not null default '{}'
);
create index if not exists audit_recent on audit (id desc);
