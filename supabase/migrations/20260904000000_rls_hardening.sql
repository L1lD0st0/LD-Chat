-- Hardening migration: membership/permission based RLS + RPCs.
-- SECURITY DEFINER helpers bypass RLS internally to avoid policy recursion.

create or replace function public.is_space_member(target_space_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null
    and exists (
      select 1
      from public.spaces s
      where s.id = target_space_id
        and (
          s.owner_id = auth.uid()
          or exists (
            select 1 from public.memberships m
            where m.space_id = target_space_id and m.user_id = auth.uid()
          )
        )
    )
    and not exists (
      select 1 from public.bans b
      where b.space_id = target_space_id and b.user_id = auth.uid()
    );
$$;

create or replace function public.has_space_permission(target_space_id uuid, p_perm text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null
    and exists (select 1 from public.spaces s where s.id = target_space_id and s.owner_id = auth.uid())
    or (
      auth.uid() is not null
      and exists (
        select 1 from public.memberships m
        where m.space_id = target_space_id and m.user_id = auth.uid()
      )
      and not exists (
        select 1 from public.bans b
        where b.space_id = target_space_id and b.user_id = auth.uid()
      )
      and exists (
        select 1
        from public.role_members rm
        join public.roles r on r.id = rm.role_id
        where rm.user_id = auth.uid()
          and r.space_id = target_space_id
          and (
            (jsonb_typeof(r.permissions) = 'object' and (
              lower(coalesce(r.permissions ->> 'administrator', 'false')) in ('true','1')
              or lower(coalesce(r.permissions ->> p_perm, 'false')) in ('true','1')
              or lower(coalesce(r.permissions ->> (case p_perm when 'manage_messages' then 'manageMessages' when 'manage_roles' then 'manageRoles' when 'manage_channels' then 'manageChannels' when 'ban_members' then 'banMembers' when 'kick_members' then 'kickMembers' when 'manage_invites' then 'manageInvites' when 'manage_space' then 'manageSpace' when 'send_messages' then 'sendMessages' when 'read_messages' then 'readMessages' else p_perm end), 'false')) in ('true','1')
            ))
            or (jsonb_typeof(r.permissions) = 'array' and (
              r.permissions ? 'administrator' or r.permissions ? p_perm or r.permissions ? (case p_perm when 'manage_messages' then 'manageMessages' when 'manage_roles' then 'manageRoles' when 'manage_channels' then 'manageChannels' when 'ban_members' then 'banMembers' when 'kick_members' then 'kickMembers' when 'manage_invites' then 'manageInvites' when 'manage_space' then 'manageSpace' when 'send_messages' then 'sendMessages' when 'read_messages' then 'readMessages' else p_perm end)
            ))
          )
      )
    );
$$;


create or replace function public.is_dm_participant(p_channel_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null and exists (
    select 1 from public.channel_members cm
    where cm.channel_id = p_channel_id and cm.user_id = auth.uid()
  );
$$;

create or replace function public.can_manage_channel(p_channel_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null and exists (
    select 1 from public.channels c
    where c.id = p_channel_id
      and (
        (c.space_id is not null and public.has_space_permission(c.space_id, 'manage_channels'))
        or (c.space_id is null and exists (
          select 1 from public.channel_members cm
          where cm.channel_id = c.id and cm.user_id = auth.uid()
        ))
      )
  );
$$;

create or replace function public.is_channel_participant(p_channel_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select auth.uid() is not null
    and exists (
      select 1 from public.channels c
      where c.id = p_channel_id
        and (
          (c.space_id is not null and public.is_space_member(c.space_id))
          or (c.space_id is null and exists (
            select 1 from public.channel_members cm
            where cm.channel_id = c.id and cm.user_id = auth.uid()
          ))
        )
    );
$$;

create or replace function public.redeem_space_invite(p_code text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_code text := upper(trim(p_code));
  v_invite public.invites%rowtype;
begin
  if auth.uid() is null then
    raise exception 'not authenticated';
  end if;

  select * into v_invite
  from public.invites
  where upper(code) = v_code
    and (expires_at is null or expires_at > now())
    and (max_uses is null or used_count < max_uses)
  limit 1;

  if not found then
    raise exception 'invite_invalid';
  end if;

  if exists (select 1 from public.bans b where b.space_id = v_invite.space_id and b.user_id = auth.uid()) then
    raise exception 'banned';
  end if;

  insert into public.memberships (space_id, user_id)
  values (v_invite.space_id, auth.uid())
  on conflict (space_id, user_id) do nothing;

  update public.invites set used_count = coalesce(used_count, 0) + 1 where id = v_invite.id;

  return v_invite.space_id;
end;
$$;

create or replace function public.toggle_message_reaction(p_message_id uuid, p_emoji text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_channel uuid;
  v_reactions jsonb;
  v_idx int;
  v_entry jsonb;
  v_users jsonb;
begin
  if v_uid is null then raise exception 'not authenticated'; end if;
  if p_emoji is null or length(trim(p_emoji)) = 0 then raise exception 'invalid_emoji'; end if;

  select channel_id, coalesce(reactions, '[]'::jsonb)
    into v_channel, v_reactions
  from public.messages where id = p_message_id;

  if v_channel is null then raise exception 'message_not_found'; end if;
  if not public.is_channel_participant(v_channel) then raise exception 'permission_denied'; end if;

  select ord - 1 into v_idx
  from jsonb_array_elements(v_reactions) with ordinality as t(e, ord)
  where e ->> 'emoji' = p_emoji
  limit 1;

  if v_idx is null then
    v_reactions := v_reactions || jsonb_build_array(
      jsonb_build_object('emoji', p_emoji, 'userIds', jsonb_build_array(v_uid), 'count', 1)
    );
  else
    v_entry := v_reactions -> v_idx;
    v_users := coalesce(v_entry -> 'userIds', '[]'::jsonb);
    if v_users ? v_uid::text then
      select coalesce(jsonb_agg(u), '[]'::jsonb) into v_users
      from jsonb_array_elements_text(v_users) u where u <> v_uid::text;
      if jsonb_array_length(v_users) = 0 then
        v_reactions := v_reactions - v_idx;
      else
        v_entry := jsonb_set(v_entry, '{userIds}', v_users, true);
        v_entry := jsonb_set(v_entry, '{count}', to_jsonb(jsonb_array_length(v_users)), true);
        v_reactions := jsonb_set(v_reactions, array[v_idx::text], v_entry, true);
      end if;
    else
      v_users := v_users || jsonb_build_array(v_uid);
      v_entry := jsonb_set(v_entry, '{userIds}', v_users, true);
      v_entry := jsonb_set(v_entry, '{count}', to_jsonb(jsonb_array_length(v_users)), true);
      v_reactions := jsonb_set(v_reactions, array[v_idx::text], v_entry, true);
    end if;
  end if;

  update public.messages set reactions = v_reactions where id = p_message_id;
  return v_reactions;
end;
$$;

revoke all on function public.redeem_space_invite(text) from public;
revoke all on function public.toggle_message_reaction(uuid, text) from public;
grant execute on function public.redeem_space_invite(text) to authenticated;
grant execute on function public.toggle_message_reaction(uuid, text) to authenticated;

-- ---------------------------------------------------------------------------
-- Policies
-- ---------------------------------------------------------------------------
drop policy if exists "spaces_select_member_or_public" on public.spaces;
drop policy if exists "spaces_update_owner_or_admin" on public.spaces;
drop policy if exists "memberships_select_member" on public.memberships;
drop policy if exists "memberships_insert_via_invite_or_public" on public.memberships;
drop policy if exists "memberships_delete_self_or_kick" on public.memberships;
drop policy if exists "roles_select_member" on public.roles;
drop policy if exists "roles_write_manage_roles" on public.roles;
drop policy if exists "role_members_select_member" on public.role_members;
drop policy if exists "role_members_write_manage_roles" on public.role_members;
drop policy if exists "channels_select_participant" on public.channels;
drop policy if exists "channels_write_manage_channels" on public.channels;
drop policy if exists "channel_members_select_self_or_manager" on public.channel_members;
drop policy if exists "channel_members_write" on public.channel_members;
drop policy if exists "bans_manage" on public.bans;
drop policy if exists "messages_select_participant" on public.messages;
drop policy if exists "invites_update_authorized" on public.invites;
drop policy if exists "invites_delete_authorized_v2" on public.invites;
drop policy if exists "spaces_select_authenticated" on public.spaces;
drop policy if exists "spaces_update_owner" on public.spaces;
drop policy if exists "spaces_delete_owner" on public.spaces;
create policy "spaces_select_member_or_public" on public.spaces
  for select using (public.is_space_member(id) or coalesce(is_public, false) or custom_link is not null);
create policy "spaces_update_owner_or_admin" on public.spaces
  for update using (owner_id = auth.uid() or public.has_space_permission(id, 'manage_space'))
  with check (owner_id = auth.uid() or public.has_space_permission(id, 'manage_space'));
create policy "spaces_delete_owner" on public.spaces
  for delete using (owner_id = auth.uid());

drop policy if exists "memberships_select_authenticated" on public.memberships;
drop policy if exists "memberships_insert_own" on public.memberships;
drop policy if exists "memberships_delete_own" on public.memberships;
create policy "memberships_select_member" on public.memberships
  for select using (user_id = auth.uid() or public.is_space_member(space_id));
create policy "memberships_insert_via_invite_or_public" on public.memberships
  for insert with check (
    user_id = auth.uid()
    and (
      exists (select 1 from public.spaces s where s.id = space_id and (coalesce(s.is_public, false) or s.custom_link is not null))
      or exists (
        select 1 from public.invites i
        where i.space_id = space_id
          and (i.expires_at is null or i.expires_at > now())
          and (i.max_uses is null or i.used_count < i.max_uses)
      )
    )
    and not exists (select 1 from public.bans b where b.space_id = space_id and b.user_id = auth.uid())
  );
create policy "memberships_delete_self_or_kick" on public.memberships
  for delete using (user_id = auth.uid() or public.has_space_permission(space_id, 'kick_members'));

drop policy if exists "roles_select_authenticated" on public.roles;
drop policy if exists "roles_insert_authenticated" on public.roles;
drop policy if exists "roles_update_authenticated" on public.roles;
drop policy if exists "roles_delete_authenticated" on public.roles;
create policy "roles_select_member" on public.roles
  for select using (public.is_space_member(space_id));
create policy "roles_write_manage_roles" on public.roles
  for all using (public.has_space_permission(space_id, 'manage_roles'))
  with check (public.has_space_permission(space_id, 'manage_roles'));

drop policy if exists "role_members_select_authenticated" on public.role_members;
drop policy if exists "role_members_insert_authenticated" on public.role_members;
drop policy if exists "role_members_delete_authenticated" on public.role_members;
create policy "role_members_select_member" on public.role_members
  for select using (exists (
    select 1 from public.roles r where r.id = role_id and public.is_space_member(r.space_id)
  ));
create policy "role_members_write_manage_roles" on public.role_members
  for all using (exists (
    select 1 from public.roles r where r.id = role_id and public.has_space_permission(r.space_id, 'manage_roles')
  ))
  with check (exists (
    select 1 from public.roles r where r.id = role_id and public.has_space_permission(r.space_id, 'manage_roles')
  ));

drop policy if exists "channels_select_authenticated" on public.channels;
drop policy if exists "channels_insert_authenticated" on public.channels;
drop policy if exists "channels_update_authenticated" on public.channels;
drop policy if exists "channels_delete_authenticated" on public.channels;
drop policy if exists "channels_select_participant" on public.channels;
drop policy if exists "channels_write_manage_channels" on public.channels;
create policy "channels_select_participant" on public.channels
  for select using (
    (space_id is not null and public.is_space_member(space_id))
    or (space_id is null and public.is_dm_participant(id))
  );
create policy "channels_write_manage_channels" on public.channels
  for all using (
    (space_id is not null and public.has_space_permission(space_id, 'manage_channels'))
    or (space_id is null and public.is_dm_participant(id))
  )
  with check (
    (space_id is not null and public.has_space_permission(space_id, 'manage_channels'))
    or (space_id is null and public.is_dm_participant(id))
  );

drop policy if exists "channel_members_select_authenticated" on public.channel_members;
drop policy if exists "channel_members_insert_authenticated" on public.channel_members;
drop policy if exists "channel_members_update_authenticated" on public.channel_members;
drop policy if exists "channel_members_delete_authenticated" on public.channel_members;
drop policy if exists "channel_members_select_self_or_manager" on public.channel_members;
drop policy if exists "channel_members_write" on public.channel_members;
create policy "channel_members_select_self_or_manager" on public.channel_members
  for select using (user_id = auth.uid() or public.can_manage_channel(channel_id));
create policy "channel_members_write" on public.channel_members
  for all using (user_id = auth.uid() or public.can_manage_channel(channel_id))
  with check (user_id = auth.uid() or public.can_manage_channel(channel_id));

drop policy if exists "bans_select_authenticated" on public.bans;
drop policy if exists "bans_insert_authenticated" on public.bans;
drop policy if exists "bans_delete_authenticated" on public.bans;
create policy "bans_manage" on public.bans
  for all using (public.has_space_permission(space_id, 'ban_members'))
  with check (public.has_space_permission(space_id, 'ban_members'));

drop policy if exists "messages_select_authenticated" on public.messages;
create policy "messages_select_participant" on public.messages
  for select using (public.is_channel_participant(channel_id));

drop policy if exists "invites_update_authenticated" on public.invites;
drop policy if exists "invites_delete_authorized" on public.invites;
create policy "invites_update_authorized" on public.invites
  for update using (
    creator_id = auth.uid()
    or public.has_space_permission(space_id, 'manage_invites')
    or public.has_space_permission(space_id, 'manage_space')
  )
  with check (
    creator_id = auth.uid()
    or public.has_space_permission(space_id, 'manage_invites')
    or public.has_space_permission(space_id, 'manage_space')
  );
create policy "invites_delete_authorized_v2" on public.invites
  for delete using (
    creator_id = auth.uid()
    or public.has_space_permission(space_id, 'manage_invites')
    or public.has_space_permission(space_id, 'manage_space')
  );




-- Hard DELETE: only the author or a server moderator.
drop policy if exists "messages_delete_authenticated" on public.messages;
drop policy if exists "messages_delete_author_or_moderator" on public.messages;
create policy "messages_delete_author_or_moderator" on public.messages
  for delete using (
    sender_id = auth.uid()
    or exists (
      select 1 from public.channels c
      where c.id = messages.channel_id
        and c.space_id is not null
        and public.has_space_permission(c.space_id, 'manage_messages')
    )
  );
