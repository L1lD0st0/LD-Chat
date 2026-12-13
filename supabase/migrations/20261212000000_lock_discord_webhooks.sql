-- Lock down legacy discord_webhooks table: it is unused by the client and its
-- old policy exposed every row to any authenticated user (USING true).
alter table public.discord_webhooks enable row level security;
drop policy if exists discord_webhooks_all on public.discord_webhooks;
revoke all on table public.discord_webhooks from anon, authenticated;
