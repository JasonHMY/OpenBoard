-- workboard-core schema. The server applies this file at every start; every statement is idempotent.

create table if not exists projects (
  id          bigint generated always as identity primary key,
  name        text not null unique check (name ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$'),
  created_at  timestamptz not null default now()
);

-- One row per agent, kept after removal so its history stays attributed.
create table if not exists agents (
  id            text primary key check (id ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' and length(id) between 2 and 48),
  label         text not null,
  kind          text not null check (kind ~ '^[a-z][a-z0-9-]{0,39}$'),
  channel       text not null check (channel = 'pull' or channel ~ '^push-[a-z][a-z0-9-]{0,30}$'),
  route         jsonb check ((channel = 'pull') = (route is null)),
  permissions   jsonb not null default '{"v": 1, "projects": "*", "actions": "*"}',
  token_sha256  text not null unique check (token_sha256 ~ '^[0-9a-f]{64}$'),
  manifest      jsonb not null default '{}',   -- what the install wrote on the agent's machine
  created_by    text not null,                 -- 'admin' or 'invite'
  created_at    timestamptz not null default now(),
  revoked_at    timestamptz,
  revoked_by    text,
  last_seen_at  timestamptz
);

-- holder null means the project owner holds the card. Every change bumps version.
create table if not exists cards (
  id          bigint generated always as identity primary key,
  project_id  bigint not null references projects(id),
  key         text not null check (key ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$'),
  title       text not null,
  state       text not null check (state in ('todo', 'doing', 'waiting', 'done')),
  body        text not null default '',
  holder      text references agents(id),
  version     integer not null check (version > 0),
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  updated_by  text not null,
  unique (project_id, key)
);

-- Questions go from an agent to the owner; replies go back. fetched_at (claimed) and acked_at + receipt are the
-- delivery receipts. Removing an agent withdraws its open questions and marks its unread replies receipt='checking'.
create table if not exists messages (
  id           bigint generated always as identity primary key,
  kind         text not null check (kind in ('question', 'reply')),
  agent_id     text not null references agents(id),
  project_id   bigint not null references projects(id),
  card_key     text,
  question_id  bigint references messages(id),
  body         text not null,
  options      jsonb,
  created_at   timestamptz not null default now(),
  answered_at  timestamptz,
  reply_kind   text check (reply_kind in ('reply', 'option')),
  fetched_at   timestamptz,
  acked_at     timestamptz,
  receipt      text check (receipt in ('delivered', 'checking', 'failed')),
  refusal      text,
  withdrawn_at timestamptz,
  check ((kind = 'reply') = (question_id is not null))
);
create index if not exists messages_open_replies on messages (agent_id, id)
  where kind = 'reply' and acked_at is null and withdrawn_at is null;
create index if not exists messages_open_questions on messages (id)
  where kind = 'question' and answered_at is null and withdrawn_at is null;

-- One-time login links, owner sessions and agent invitations. Only sha256 of each secret is stored.
create table if not exists owner_tokens (
  sha256      text primary key check (sha256 ~ '^[0-9a-f]{64}$'),
  kind        text not null check (kind in ('login', 'session', 'invite')),
  payload     jsonb not null default '{}',
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  used_at     timestamptz
);

-- Who did what, when. Append-only from the application.
create table if not exists audit (
  id       bigint generated always as identity primary key,
  at       timestamptz not null default now(),
  actor    text not null,
  action   text not null,
  project  text,
  target   text,
  detail   jsonb not null default '{}'
);
create index if not exists audit_recent on audit (id desc);
