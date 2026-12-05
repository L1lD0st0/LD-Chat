-- Message updates (tombstones/edits) must be limited to the author or to
-- server moderators (owner / administrator / manage_messages), so an admin can
-- delete bot or member messages without allowing every member to tombstone
-- anyone's messages.
drop policy if exists "messages_update_authenticated" on public.messages;

create policy "messages_update_author_or_moderator"
on public.messages
for update
using (
  sender_id = auth.uid()
  or exists (
    select 1
    from public.channels c
    where c.id = messages.channel_id
      and c.space_id is not null
      and (
        exists (
          select 1 from public.spaces s
          where s.id = c.space_id and s.owner_id = auth.uid()
        )
        or exists (
          select 1
          from public.memberships m
          join public.role_members rm
            on rm.user_id = m.user_id and rm.space_id = m.space_id
          join public.roles r on r.id = rm.role_id
          where m.space_id = c.space_id
            and m.user_id = auth.uid()
            and (
              r.permissions::text ilike '%administrator%'
              or r.permissions::text ilike '%manage_messages%'
            )
        )
      )
  )
)
with check (
  sender_id = auth.uid()
  or exists (
    select 1
    from public.channels c
    where c.id = messages.channel_id
      and c.space_id is not null
      and (
        exists (
          select 1 from public.spaces s
          where s.id = c.space_id and s.owner_id = auth.uid()
        )
        or exists (
          select 1
          from public.memberships m
          join public.role_members rm
            on rm.user_id = m.user_id and rm.space_id = m.space_id
          join public.roles r on r.id = rm.role_id
          where m.space_id = c.space_id
            and m.user_id = auth.uid()
            and (
              r.permissions::text ilike '%administrator%'
              or r.permissions::text ilike '%manage_messages%'
            )
        )
      )
  )
);
