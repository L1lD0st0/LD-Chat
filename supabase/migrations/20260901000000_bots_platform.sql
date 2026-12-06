-- ============================================================================
-- LD Chat — bot platform (bots, tokens, per-server installs, slash commands,
-- interactions, an event log for the bot gateway).
--
-- Idempotent: every statement is `if not exists` / `drop ... if exists` guarded,
-- so it is safe to re-run on an existing database.
--
-- NAMING: the DB calls the app's "servers" `spaces`, and members live in
-- `memberships`. This migration keeps that vocabulary: `server_bots.server_id`
-- references `spaces(id)` and any "member" check goes through `memberships`.
--
-- SECURITY MODEL (short):
--   * A bot is a normal `users` row with `is_bot = true` and `bot_owner_id`
--     pointing at the human who created it, so every existing FK keeps working.
--   * The bot's API credential is a random bearer token; ONLY its SHA-256 hex
--     hash is stored (`bot_tokens.token_hash`). The raw token is returned once.
--   * Bots act through the `bot-api` edge function with the service role, so
--     all permission enforcement for bots lives there (checked against
--     `server_bots.permissions`). Nothing authenticates as a bot over PostgREST.
--   * Humans (JWT) get RLS: owners see their bots, server admins manage installs,
--     members read the slash-command catalogue of their server.
--   * `bot_events` and `bot_rate_limits` are service-role only: no RLS policy
--     exists for anon/authenticated, and their table privileges are revoked.
--
-- ============================================================================

-- ============================================================================
-- 1. Permission bitmask (documentation; stored as bigint in server_bots)
-- ============================================================================
--
--   READ_MESSAGES       1 << 0  =    1
--   SEND_MESSAGES       1 << 1  =    2
--   MANAGE_MESSAGES     1 << 2  =    4
--   KICK_MEMBERS        1 << 3  =    8
--   BAN_MEMBERS         1 << 4  =   16
--   TIMEOUT_MEMBERS     1 << 5  =   32
--   MANAGE_ROLES        1 << 6  =   64
--   CONNECT_VOICE       1 << 7  =  128
--   SPEAK_VOICE         1 << 8  =  256
--   USE_SLASH_COMMANDS  1 << 9  =  512
--
-- Bits are additive; `permissions = 3` grants READ_MESSAGES + SEND_MESSAGES.
-- The same constants are mirrored as BOT_PERMISSIONS in
-- `supabase/functions/bot-api/index.ts` — keep both in sync.
-- ============================================================================

-- ============================================================================
-- 2. users: bot identity columns (the app's user/profile table)
-- ============================================================================
-- `id` has no FK to auth.users, so a bot user needs no auth account at all.
alter table public.users add column if not exists is_bot boolean not null default false;
alter table public.users add column if not exists bot_owner_id uuid
  references public.users (id) on delete set null;
alter table public.users add column if not exists bot_description text;

create index if not exists idx_users_bot_owner
  on public.users (bot_owner_id)
  where bot_owner_id is not null;

-- ============================================================================
-- 3. role_members: guarantee the space_id column (some installs created the
--    table before it existed). Role assignment from the bot API relies on it.
-- ============================================================================
alter table public.role_members add column if not exists space_id uuid
  references public.spaces (id) on delete cascade;

-- ============================================================================
-- 4. bot_tokens — hashed API credentials (raw token never stored)
-- ============================================================================
create table if not exists public.bot_tokens (
  id          uuid primary key default gen_random_uuid(),
  bot_user_id uuid not null references public.users (id) on delete cascade,
  token_hash  text not null unique,
  created_at  timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at  timestamptz
);

create index if not exists idx_bot_tokens_bot on public.bot_tokens (bot_user_id);

comment on table public.bot_tokens is
  'Bot API tokens. Only the SHA-256 hex digest of the token is stored; the raw token is shown once at creation.';

-- ============================================================================
-- 5. server_bots — which bot is installed on which server (space)
-- ============================================================================
create table if not exists public.server_bots (
  server_id   uuid not null references public.spaces (id) on delete cascade,
  bot_user_id uuid not null references public.users (id) on delete cascade,
  permissions bigint not null default 0 check (permissions >= 0),
  added_by    uuid references public.users (id) on delete set null,
  created_at  timestamptz not null default now(),
  primary key (server_id, bot_user_id)
);

create index if not exists idx_server_bots_bot on public.server_bots (bot_user_id);

comment on column public.server_bots.permissions is
  'Bitmask: READ_MESSAGES 1<<0, SEND_MESSAGES 1<<1, MANAGE_MESSAGES 1<<2, KICK_MEMBERS 1<<3, BAN_MEMBERS 1<<4, TIMEOUT_MEMBERS 1<<5, MANAGE_ROLES 1<<6, CONNECT_VOICE 1<<7, SPEAK_VOICE 1<<8, USE_SLASH_COMMANDS 1<<9.';

-- ============================================================================
-- 6. bot_commands — slash-command schemas (global when server_id is null)
-- ============================================================================
create table if not exists public.bot_commands (
  id           uuid primary key default gen_random_uuid(),
  bot_user_id  uuid not null references public.users (id) on delete cascade,
  server_id    uuid references public.spaces (id) on delete cascade,
  name         text not null,
  description  text not null default '',
  options_json jsonb not null default '[]'::jsonb,
  created_at   timestamptz not null default now()
);

-- Per-server commands: a plain unique constraint is enough here.
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.bot_commands'::regclass
      and conname = 'bot_commands_scope_key'
  ) then
    alter table public.bot_commands
      add constraint bot_commands_scope_key unique (bot_user_id, server_id, name);
  end if;
end $$;

-- Global commands (server_id is null): NULLs never collide in a unique
-- constraint, so a partial unique index is the only way to enforce this.
create unique index if not exists bot_commands_global_key
  on public.bot_commands (bot_user_id, name)
  where server_id is null;

create index if not exists idx_bot_commands_bot on public.bot_commands (bot_user_id);
create index if not exists idx_bot_commands_server on public.bot_commands (server_id);

-- ============================================================================
-- 7. bot_interactions — a user invoking a bot (button / slash command)
-- ============================================================================
create table if not exists public.bot_interactions (
  id           uuid primary key default gen_random_uuid(),
  bot_user_id  uuid references public.users (id) on delete cascade,
  server_id    uuid references public.spaces (id) on delete cascade,
  channel_id   uuid references public.channels (id) on delete cascade,
  message_id   uuid references public.messages (id) on delete set null,
  custom_id    text,
  user_id      uuid references public.users (id) on delete set null,
  payload      jsonb not null default '{}'::jsonb,
  created_at   timestamptz not null default now(),
  responded_at timestamptz
);

create index if not exists idx_bot_interactions_bot_created
  on public.bot_interactions (bot_user_id, created_at desc);
create index if not exists idx_bot_interactions_server
  on public.bot_interactions (server_id);
create index if not exists idx_bot_interactions_user
  on public.bot_interactions (user_id);

-- ============================================================================
-- 8. bot_events — append-only event log consumed by the bot gateway (SSE)
-- ============================================================================
create table if not exists public.bot_events (
  id          bigserial primary key,
  server_id   uuid references public.spaces (id) on delete cascade,
  bot_user_id uuid references public.users (id) on delete cascade,
  event_type  text not null check (event_type <> ''),
  payload     jsonb not null default '{}'::jsonb,
  created_at  timestamptz not null default now()
);

create index if not exists idx_bot_events_bot_id
  on public.bot_events (bot_user_id, id);
create index if not exists idx_bot_events_server_id
  on public.bot_events (server_id, id);
create index if not exists idx_bot_events_created
  on public.bot_events (created_at desc);

-- ============================================================================
-- 9. bot_rate_limits — durable fallback for the in-memory limiter in bot-api.
--    The edge function keeps a per-isolate Map; this table is the shared,
--    multi-isolate option (key = '<bot_id>:<channel_id>' or any scope key).
-- ============================================================================
create table if not exists public.bot_rate_limits (
  key            text primary key,
  window_started timestamptz not null default now(),
  count          integer not null default 0 check (count >= 0)
);

-- ============================================================================
-- 10. messages: rich bot content columns
-- ----------------------------------------------------------------------------
-- The real messages table stores ONLY E2EE envelopes:
--   ciphertext text not null check (ciphertext <> ''),
--   iv         text not null check (iv <> ''),
--   client_created_at timestamptz not null.
-- Bot messages are plaintext by design (there is no human key to encrypt to),
-- so they need a plaintext column. `content` is that column; E2EE rows leave it
-- NULL and keep their ciphertext. Clients must render `content` when
-- `author_is_bot = true` and the E2EE path otherwise.
--
-- Compromise (documented in the task report): the NOT NULL + `<> ''` checks on
-- ciphertext/iv are left untouched. Bot inserts therefore write the non-empty
-- sentinel 'bot-plaintext' into ciphertext/iv (never real content) and keep
-- crypto_meta NULL, so no client can mistake a bot row for a decryptable one.
-- ============================================================================
alter table public.messages add column if not exists content text;
alter table public.messages add column if not exists embed jsonb;
alter table public.messages add column if not exists components jsonb;
alter table public.messages add column if not exists author_is_bot boolean not null default false;

create index if not exists idx_messages_author_is_bot
  on public.messages (channel_id, server_received_at desc)
  where author_is_bot;

-- ============================================================================
-- 11. Helper: is the caller an owner/admin of this server (space)?
--     SECURITY DEFINER so RLS policies can resolve roles/role_members without
--     depending on the caller's own row visibility. `to_jsonb(permissions)`
--     keeps this working whether roles.permissions is jsonb (this schema) or a
--     bigint bitmask (some deployed variants).
-- ============================================================================
create or replace function public.is_server_admin(p_server_id uuid)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select
    exists (
      select 1 from public.spaces s
      where s.id = p_server_id
        and s.owner_id = auth.uid()
    )
    or exists (
      select 1
      from public.role_members rm
      join public.roles r on r.id = rm.role_id
      where rm.space_id = p_server_id
        and rm.user_id = auth.uid()
        and (
          r.name ilike 'admin%'
          or r.name ilike 'owner%'
          or r.name ilike 'moderator%'
          or coalesce((to_jsonb(r.permissions) ->> 'administrator')::boolean, false)
        )
    );
$$;

revoke all on function public.is_server_admin(uuid) from public;
grant execute on function public.is_server_admin(uuid) to authenticated, service_role;

-- ============================================================================
-- 12. Event fan-out triggers
--     AFTER INSERT on messages  -> one MESSAGE_CREATE row per installed bot
--     AFTER DELETE on messages  -> one MESSAGE_DELETE row per installed bot
--     Both are best-effort: the exception handler swallows everything so a bot
--     fan-out can never make a user's message insert/delete fail.
-- ============================================================================
create or replace function public.bot_events_message_create()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_server_id uuid;
begin
  begin
    select c.space_id into v_server_id
    from public.channels c
    where c.id = new.channel_id;

    if v_server_id is not null then
      insert into public.bot_events (server_id, bot_user_id, event_type, payload)
      select
        v_server_id,
        sb.bot_user_id,
        'MESSAGE_CREATE',
        jsonb_build_object(
          'message_id',   new.id,
          'channel_id',   new.channel_id,
          'server_id',    v_server_id,
          'author_id',    new.sender_id,
          'content',      new.content,
          'embed',        new.embed,
          'components',   new.components,
          'author_is_bot', new.author_is_bot,
          'created_at',   new.server_received_at
        )
      from public.server_bots sb
      where sb.server_id = v_server_id;
    end if;
  exception
    when others then
      -- best effort: never fail the original message insert
      null;
  end;

  return new;
end;
$$;

create or replace function public.bot_events_message_delete()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_server_id uuid;
begin
  begin
    select c.space_id into v_server_id
    from public.channels c
    where c.id = old.channel_id;

    if v_server_id is not null then
      insert into public.bot_events (server_id, bot_user_id, event_type, payload)
      select
        v_server_id,
        sb.bot_user_id,
        'MESSAGE_DELETE',
        jsonb_build_object(
          'message_id', old.id,
          'channel_id', old.channel_id,
          'server_id',  v_server_id,
          'author_id',  old.sender_id
        )
      from public.server_bots sb
      where sb.server_id = v_server_id;
    end if;
  exception
    when others then
      null;
  end;

  return old;
end;
$$;

drop trigger if exists bot_events_message_create on public.messages;
create trigger bot_events_message_create
  after insert on public.messages
  for each row execute function public.bot_events_message_create();

drop trigger if exists bot_events_message_delete on public.messages;
create trigger bot_events_message_delete
  after delete on public.messages
  for each row execute function public.bot_events_message_delete();

-- ============================================================================
-- 13. Row Level Security
-- ============================================================================

-- ---- bot_tokens: owner sees metadata only; token_hash is not granted. -------
alter table public.bot_tokens enable row level security;

drop policy if exists bot_tokens_select_owner on public.bot_tokens;
create policy bot_tokens_select_owner on public.bot_tokens
  for select to authenticated
  using (
    exists (
      select 1 from public.users u
      where u.id = bot_tokens.bot_user_id
        and u.bot_owner_id = auth.uid()
    )
  );

-- No policy for anon/authenticated writes: only the bot-api service role
-- issues, rotates or revokes tokens.
revoke all on public.bot_tokens from anon, authenticated;
-- Column-level SELECT: `select=*` is deliberately impossible, so token_hash
-- can never be pulled by a client even by accident.
grant select (id, bot_user_id, created_at, last_used_at, revoked_at)
  on public.bot_tokens to authenticated;

-- ---- server_bots: members read, admins manage -------------------------------
alter table public.server_bots enable row level security;

drop policy if exists server_bots_select_member on public.server_bots;
create policy server_bots_select_member on public.server_bots
  for select to authenticated
  using (is_space_member(server_id) or is_server_admin(server_id));

drop policy if exists server_bots_insert_admin on public.server_bots;
create policy server_bots_insert_admin on public.server_bots
  for insert to authenticated
  with check (is_server_admin(server_id));

drop policy if exists server_bots_update_admin on public.server_bots;
create policy server_bots_update_admin on public.server_bots
  for update to authenticated
  using (is_server_admin(server_id))
  with check (is_server_admin(server_id));

drop policy if exists server_bots_delete_admin on public.server_bots;
create policy server_bots_delete_admin on public.server_bots
  for delete to authenticated
  using (is_server_admin(server_id));

-- ---- bot_commands: readable by server members (slash menu) -----------------
alter table public.bot_commands enable row level security;

drop policy if exists bot_commands_select_member on public.bot_commands;
create policy bot_commands_select_member on public.bot_commands
  for select to authenticated
  using (
    server_id is null
    or is_space_member(server_id)
    or exists (
      select 1 from public.users u
      where u.id = bot_commands.bot_user_id
        and u.bot_owner_id = auth.uid()
    )
  );

-- Writes stay with the bot API (service role): a bot's command schema is
-- published by the bot, never by a client.

-- ---- bot_interactions: owner, the invoking user, and server admins ---------
alter table public.bot_interactions enable row level security;

drop policy if exists bot_interactions_select_visible on public.bot_interactions;
create policy bot_interactions_select_visible on public.bot_interactions
  for select to authenticated
  using (
    user_id = auth.uid()
    or exists (
      select 1 from public.users u
      where u.id = bot_interactions.bot_user_id
        and u.bot_owner_id = auth.uid()
    )
    or (server_id is not null and is_server_admin(server_id))
  );

-- ---- bot_events / bot_rate_limits: service role only -----------------------
alter table public.bot_events enable row level security;
alter table public.bot_rate_limits enable row level security;

-- No policies at all -> RLS denies everyone but the service role (which
-- bypasses RLS). Explicit revokes below also block accidental direct reads.

-- ============================================================================
-- 14. Grants
-- ============================================================================
grant usage on schema public to anon, authenticated, service_role;

-- service_role: full control (the bot-api function is the only writer).
grant all on public.bot_tokens, public.server_bots, public.bot_commands,
              public.bot_interactions, public.bot_events, public.bot_rate_limits
  to service_role;
grant all on sequence public.bot_events_id_seq to service_role;

-- authenticated: read-only, RLS-limited surface (bot_tokens keeps its
-- column-level grant from section 13).
revoke all on public.server_bots, public.bot_commands, public.bot_interactions,
              public.bot_events, public.bot_rate_limits
  from anon, authenticated;

grant select on public.server_bots, public.bot_commands, public.bot_interactions
  to authenticated;

-- bot_events / bot_rate_limits: not readable through PostgREST at all.
revoke all on public.bot_events, public.bot_rate_limits from anon;

-- ============================================================================
-- 15. Realtime: nothing. Bot events are delivered by the bot-api SSE gateway,
--     not by Supabase Realtime (the log is service-role only on purpose).
-- ============================================================================
