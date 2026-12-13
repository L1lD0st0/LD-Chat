create table if not exists public.activity_summaries (
  user_id uuid primary key,
  summary jsonb not null default '{}'::jsonb,
  is_public boolean not null default true,
  updated_at timestamptz not null default now(),
  constraint activity_summaries_summary_size check (pg_column_size(summary) <= 16384)
);

alter table public.activity_summaries enable row level security;

drop policy if exists activity_summaries_select on public.activity_summaries;
drop policy if exists activity_summaries_insert on public.activity_summaries;
drop policy if exists activity_summaries_update on public.activity_summaries;
drop policy if exists activity_summaries_delete on public.activity_summaries;

create policy activity_summaries_select on public.activity_summaries
  for select to authenticated using (is_public = true or auth.uid() = user_id);
create policy activity_summaries_insert on public.activity_summaries
  for insert to authenticated with check (auth.uid() = user_id);
create policy activity_summaries_update on public.activity_summaries
  for update to authenticated using (auth.uid() = user_id) with check (auth.uid() = user_id);
create policy activity_summaries_delete on public.activity_summaries
  for delete to authenticated using (auth.uid() = user_id);

grant select, insert, update, delete on public.activity_summaries to authenticated;
grant all on public.activity_summaries to service_role;
