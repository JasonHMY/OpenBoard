-- OpenBoard schema (v2 additive migration). Applied at every start inside an advisory-locked transaction.

create table if not exists board_meta (
  id           smallint primary key check (id = 1),
  instance_id  text not null check (instance_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
);

create table if not exists projects (
  id            bigint generated always as identity primary key,
  name          text not null unique check (name ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$'),
  display_name  text,
  sort_order    integer not null default 0,
  in_others     boolean not null default false,
  hidden        boolean not null default false,
  icon          text,
  created_at    timestamptz not null default now()
);
alter table projects add column if not exists display_name text;
alter table projects add column if not exists sort_order integer not null default 0;
alter table projects add column if not exists in_others boolean not null default false;
alter table projects add column if not exists hidden boolean not null default false;
alter table projects add column if not exists icon text;

-- One row per agent, kept after removal so its history stays attributed.
create table if not exists agents (
  id            text primary key check (id ~ '^[a-z][a-z0-9]*(-[a-z0-9]+)*$' and length(id) between 2 and 48),
  label         text not null,
  kind          text not null check (kind ~ '^[a-z][a-z0-9-]{0,39}$'),
  channel       text not null check (channel = 'pull' or channel ~ '^push-[a-z][a-z0-9-]{0,30}$'),
  route         jsonb check ((channel = 'pull') = (route is null)),
  route_version integer not null default 1 constraint agents_route_version_check check (route_version >= 1),
  route_bound_by text not null default 'legacy' constraint agents_route_bound_by_check check (route_bound_by in ('admin', 'legacy')),
  permissions   jsonb not null default '{"v": 1, "projects": "*", "actions": "*"}',
  token_sha256  text not null unique check (token_sha256 ~ '^[0-9a-f]{64}$'),
  manifest      jsonb not null default '{}',   -- what the install wrote on the agent's machine
  created_by    text not null,                 -- 'admin' or 'invite'
  created_at    timestamptz not null default now(),
  revoked_at    timestamptz,
  revoked_by    text,
  last_seen_at  timestamptz,
  computer      jsonb,
  computer_history jsonb,
  model_speed   jsonb                          -- hourly sums `board speed` sends: numbers and model names
);
alter table agents add column if not exists route_version integer not null default 1;
alter table agents add column if not exists route_bound_by text not null default 'legacy';
alter table agents add column if not exists model_speed jsonb;
alter table agents add column if not exists computer jsonb;
alter table agents add column if not exists computer_history jsonb;

-- holder null means the project owner holds the card. Every change bumps version.
create table if not exists cards (
  id           bigint generated always as identity primary key,
  project_id   bigint not null references projects(id),
  key          text not null check (key ~ '^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$'),
  title        text not null,
  state        text not null constraint cards_state_v2_check
                 check (state in ('todo', 'doing', 'queued', 'waiting', 'you', 'stopped', 'done')),
  body         text not null default '',
  holder       text references agents(id),
  version      integer not null check (version > 0),
  ask          text,
  suggest      text,
  options      jsonb,
  steps        jsonb,
  due_at       timestamptz,
  look         boolean not null default false,
  seen_at      timestamptz,
  answered_at  timestamptz,
  last_answer  text,
  preview_url  text,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  updated_by   text not null,
  unique (project_id, key)
);
alter table cards add column if not exists ask text;
alter table cards add column if not exists suggest text;
alter table cards add column if not exists options jsonb;
alter table cards add column if not exists steps jsonb;
alter table cards add column if not exists due_at timestamptz;
alter table cards add column if not exists look boolean not null default false;
alter table cards add column if not exists seen_at timestamptz;
alter table cards add column if not exists answered_at timestamptz;
alter table cards add column if not exists last_answer text;
alter table cards add column if not exists preview_url text;

-- Questions go from an agent to the owner; replies and owner tasks go back.
-- fetched_at (claimed) and acked_at + receipt are delivery receipts.
-- cancelled_at marks an owner-cancelled task terminally; withdrawn_at without cancelled_at keeps revoked tasks retryable.
create table if not exists messages (
  id             bigint generated always as identity primary key,
  kind           text not null constraint messages_kind_v2_check
                   check (kind in ('question', 'reply', 'task')),
  source         text not null default 'ask_owner' check (source in ('ask_owner', 'card_you')),
  card_id        bigint references cards(id),
  agent_id       text not null references agents(id),
  project_id     bigint not null references projects(id),
  card_key       text,
  question_id    bigint references messages(id),
  body           text not null,
  suggest        text,
  options        jsonb,
  created_at     timestamptz not null default now(),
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
  constraint messages_question_link_v2_check check ((kind = 'reply') = (question_id is not null)),
  constraint messages_card_you_link_check check ((source <> 'card_you') or (kind = 'question' and card_id is not null))
);
alter table messages add column if not exists source text not null default 'ask_owner' check (source in ('ask_owner', 'card_you'));
alter table messages add column if not exists card_id bigint references cards(id);
alter table messages add column if not exists suggest text;
alter table messages add column if not exists cancelled_at timestamptz;
alter table messages add column if not exists superseded_by bigint references messages(id);
alter table messages add column if not exists hold_until timestamptz;

-- Upgrade unnamed v1 CHECK constraints to validated named v2 constraints (fail-closed on unknown/tampered shapes).
-- Case-preserving ASCII normalization (no locale-dependent lower()) so non-English locales such as Turkish work safely.
do $$
declare
  rec record;
  v1_name text;
  norm text;
  want_cards_v2 text := 'CHECK((state=ANY(ARRAY[''todo''::text,''doing''::text,''queued''::text,''waiting''::text,''you''::text,''stopped''::text,''done''::text])))';
  want_cards_v1 text := 'CHECK((state=ANY(ARRAY[''todo''::text,''doing''::text,''waiting''::text,''done''::text])))';
  want_kind_v2 text := 'CHECK((kind=ANY(ARRAY[''question''::text,''reply''::text,''task''::text])))';
  want_kind_v1 text := 'CHECK((kind=ANY(ARRAY[''question''::text,''reply''::text])))';
  want_qlink text := 'CHECK(((kind=''reply''::text)=(question_idISNOTNULL)))';
  want_card_you text := 'CHECK(((source<>''card_you''::text)OR((kind=''question''::text)AND(card_idISNOTNULL))))';
  want_route_ver text := 'CHECK((route_version>=1))';
  want_route_bound text := 'CHECK((route_bound_by=ANY(ARRAY[''admin''::text,''legacy''::text])))';
begin
  -- 1. cards_state_v2_check (replaces v1 state check)
  select conname, convalidated, pg_get_constraintdef(oid) as def
    into rec
    from pg_constraint
   where conrelid = 'cards'::regclass and contype = 'c' and conname = 'cards_state_v2_check';
  if found then
    norm := regexp_replace(rec.def, '\s+', '', 'g');
    if not rec.convalidated or norm collate "C" <> want_cards_v2 collate "C" then
      raise exception 'cards_state_v2_check invalid or tampered: validated=%, def=%', rec.convalidated, rec.def;
    end if;
  else
    select conname into v1_name
      from pg_constraint
     where conrelid = 'cards'::regclass and contype = 'c'
       and regexp_replace(pg_get_constraintdef(oid), '\s+', '', 'g') collate "C" = want_cards_v1 collate "C"
     limit 1;
    if v1_name is null then
      raise exception 'cards_state_v2_check migration failed: expected v1 state constraint not found';
    end if;
    execute format('alter table cards drop constraint %I', v1_name);
    alter table cards add constraint cards_state_v2_check
      check (state in ('todo', 'doing', 'queued', 'waiting', 'you', 'stopped', 'done'));
  end if;

  -- 2. messages_kind_v2_check (replaces v1 kind check)
  select conname, convalidated, pg_get_constraintdef(oid) as def
    into rec
    from pg_constraint
   where conrelid = 'messages'::regclass and contype = 'c' and conname = 'messages_kind_v2_check';
  if found then
    norm := regexp_replace(rec.def, '\s+', '', 'g');
    if not rec.convalidated or norm collate "C" <> want_kind_v2 collate "C" then
      raise exception 'messages_kind_v2_check invalid or tampered: validated=%, def=%', rec.convalidated, rec.def;
    end if;
  else
    select conname into v1_name
      from pg_constraint
     where conrelid = 'messages'::regclass and contype = 'c'
       and regexp_replace(pg_get_constraintdef(oid), '\s+', '', 'g') collate "C" = want_kind_v1 collate "C"
     limit 1;
    if v1_name is null then
      raise exception 'messages_kind_v2_check migration failed: expected v1 kind constraint not found';
    end if;
    execute format('alter table messages drop constraint %I', v1_name);
    alter table messages add constraint messages_kind_v2_check
      check (kind in ('question', 'reply', 'task'));
  end if;

  -- 3. messages_question_link_v2_check (replaces v1 unnamed question_id link check)
  select conname, convalidated, pg_get_constraintdef(oid) as def
    into rec
    from pg_constraint
   where conrelid = 'messages'::regclass and contype = 'c' and conname = 'messages_question_link_v2_check';
  if found then
    norm := regexp_replace(rec.def, '\s+', '', 'g');
    if not rec.convalidated or norm collate "C" <> want_qlink collate "C" then
      raise exception 'messages_question_link_v2_check invalid or tampered: validated=%, def=%', rec.convalidated, rec.def;
    end if;
  else
    select conname into v1_name
      from pg_constraint
     where conrelid = 'messages'::regclass and contype = 'c'
       and regexp_replace(pg_get_constraintdef(oid), '\s+', '', 'g') collate "C" = want_qlink collate "C"
     limit 1;
    if v1_name is null then
      raise exception 'messages_question_link_v2_check migration failed: expected v1 question_id link constraint not found';
    end if;
    execute format('alter table messages drop constraint %I', v1_name);
    alter table messages add constraint messages_question_link_v2_check
      check ((kind = 'reply') = (question_id is not null));
  end if;

  -- 4. messages_card_you_link_check (brand-new v2 constraint: add if missing, verify if present)
  select conname, convalidated, pg_get_constraintdef(oid) as def
    into rec
    from pg_constraint
   where conrelid = 'messages'::regclass and contype = 'c' and conname = 'messages_card_you_link_check';
  if found then
    norm := regexp_replace(rec.def, '\s+', '', 'g');
    if not rec.convalidated or norm collate "C" <> want_card_you collate "C" then
      raise exception 'messages_card_you_link_check invalid or tampered: validated=%, def=%', rec.convalidated, rec.def;
    end if;
  else
    alter table messages add constraint messages_card_you_link_check
      check ((source <> 'card_you') or (kind = 'question' and card_id is not null));
  end if;

  -- 5. agents_route_version_check (add if missing, verify exact validated definition if present)
  select conname, convalidated, pg_get_constraintdef(oid) as def
    into rec
    from pg_constraint
   where conrelid = 'agents'::regclass and contype = 'c' and conname = 'agents_route_version_check';
  if found then
    norm := regexp_replace(rec.def, '\s+', '', 'g');
    if not rec.convalidated or norm collate "C" <> want_route_ver collate "C" then
      raise exception 'agents_route_version_check invalid or tampered: validated=%, def=%', rec.convalidated, rec.def;
    end if;
  else
    alter table agents add constraint agents_route_version_check check (route_version >= 1);
  end if;

  -- 6. agents_route_bound_by_check (add if missing, verify exact validated definition if present)
  select conname, convalidated, pg_get_constraintdef(oid) as def
    into rec
    from pg_constraint
   where conrelid = 'agents'::regclass and contype = 'c' and conname = 'agents_route_bound_by_check';
  if found then
    norm := regexp_replace(rec.def, '\s+', '', 'g');
    if not rec.convalidated or norm collate "C" <> want_route_bound collate "C" then
      raise exception 'agents_route_bound_by_check invalid or tampered: validated=%, def=%', rec.convalidated, rec.def;
    end if;
  else
    alter table agents add constraint agents_route_bound_by_check check (route_bound_by in ('admin', 'legacy'));
  end if;
end $$;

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
  id          bigint generated always as identity primary key,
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
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);
create index if not exists todos_project on todos (project_id, state, updated_at);
create index if not exists todos_untold on todos (id) where told is null or told <> state;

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
