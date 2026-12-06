-- LD Chat v0.1.31 Security, DM, RLS & Moderation Hardening Migration
-- Applied to live Postgres & tracked in repository.

BEGIN;

-- =============================================================================
-- 1. Schema adjustments
-- =============================================================================
ALTER TABLE public.spaces ALTER COLUMN icon_hash DROP NOT NULL;
ALTER TABLE public.channels ADD COLUMN IF NOT EXISTS topic text;
ALTER TABLE public.channels ADD COLUMN IF NOT EXISTS slow_mode_seconds integer NOT NULL DEFAULT 0;
ALTER TABLE public.channels ADD COLUMN IF NOT EXISTS is_nsfw boolean NOT NULL DEFAULT false;

-- =============================================================================
-- 2. Hierarchy & Role/Admin Helpers (matches Rust spaces.rs: higher position = higher rank)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.highest_role_position(target_space_id uuid, target_user_id uuid)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT CASE
    WHEN target_user_id IS NULL THEN -1
    WHEN EXISTS (
      SELECT 1 FROM public.spaces s
      WHERE s.id = target_space_id AND s.owner_id = target_user_id
    ) THEN 2147483647
    ELSE COALESCE((
      SELECT max(r.position)
      FROM public.role_members rm
      JOIN public.roles r ON r.id = rm.role_id
      WHERE rm.user_id = target_user_id
        AND r.space_id = target_space_id
    ), 0)
  END;
$$;

CREATE OR REPLACE FUNCTION public.role_has_admin(perms jsonb)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE
    WHEN jsonb_typeof(perms) = 'object' THEN
      lower(coalesce(perms ->> 'administrator', 'false')) IN ('true', '1')
    WHEN jsonb_typeof(perms) = 'array' THEN
      perms ? 'administrator'
    ELSE false
  END;
$$;

CREATE OR REPLACE FUNCTION public.is_server_admin(p_server_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL
    AND (
      EXISTS (
        SELECT 1 FROM public.spaces s
        WHERE s.id = p_server_id AND s.owner_id = auth.uid()
      )
      OR public.has_space_permission(p_server_id, 'administrator')
    );
$$;

-- Also verify caller is not currently timed out when checking space membership/messaging
CREATE OR REPLACE FUNCTION public.is_not_timed_out(target_space_id uuid, target_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.spaces s
    WHERE s.id = target_space_id AND s.owner_id = target_user_id
  )
  OR NOT EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.space_id = target_space_id
      AND m.user_id = target_user_id
      AND m.timeout_until IS NOT NULL
      AND m.timeout_until > now()
  );
$$;

-- =============================================================================
-- 3. DM & Group DM Channels + channel_members RLS & RPC Hardening
-- =============================================================================
DROP POLICY IF EXISTS "channel_members_write" ON public.channel_members;
DROP POLICY IF EXISTS "channel_members_insert_authorized" ON public.channel_members;
DROP POLICY IF EXISTS "channel_members_update_authorized" ON public.channel_members;
DROP POLICY IF EXISTS "channel_members_delete_authorized" ON public.channel_members;

-- Only channel creator (for brand-new empty DM/Group DM) or existing channel manager can insert.
-- Outsiders can NEVER add themselves to an existing DM!
CREATE POLICY "channel_members_insert_authorized" ON public.channel_members
  FOR INSERT TO authenticated
  WITH CHECK (
    public.can_manage_channel(channel_id)
    OR (
      user_id = auth.uid()
      AND EXISTS (
        SELECT 1 FROM public.channels c
        WHERE c.id = channel_id
          AND c.space_id IS NULL
          AND c.channel_type IN ('dm', 'group_dm')
          AND NOT EXISTS (
            SELECT 1 FROM public.channel_members cm2
            WHERE cm2.channel_id = channel_id
          )
      )
    )
  );

CREATE POLICY "channel_members_update_authorized" ON public.channel_members
  FOR UPDATE TO authenticated
  USING (public.can_manage_channel(channel_id))
  WITH CHECK (public.can_manage_channel(channel_id));

CREATE POLICY "channel_members_delete_authorized" ON public.channel_members
  FOR DELETE TO authenticated
  USING (user_id = auth.uid() OR public.can_manage_channel(channel_id));

-- Channels policies: keep DM creation clean without deadlocking on is_dm_participant
DROP POLICY IF EXISTS "channels_insert_dm" ON public.channels;
DROP POLICY IF EXISTS "channels_write_manage_channels" ON public.channels;
DROP POLICY IF EXISTS "channels_insert_authorized" ON public.channels;
DROP POLICY IF EXISTS "channels_update_authorized" ON public.channels;
DROP POLICY IF EXISTS "channels_delete_authorized" ON public.channels;

CREATE POLICY "channels_insert_dm" ON public.channels
  FOR INSERT TO authenticated
  WITH CHECK (
    space_id IS NULL
    AND auth.uid() IS NOT NULL
    AND channel_type IN ('dm', 'group_dm')
  );

CREATE POLICY "channels_insert_authorized" ON public.channels
  FOR INSERT TO authenticated
  WITH CHECK (
    (space_id IS NOT NULL AND public.has_space_permission(space_id, 'manage_channels'))
  );

CREATE POLICY "channels_update_authorized" ON public.channels
  FOR UPDATE TO authenticated
  USING (
    (space_id IS NOT NULL AND public.has_space_permission(space_id, 'manage_channels'))
    OR (space_id IS NULL AND public.is_dm_participant(id))
  )
  WITH CHECK (
    (space_id IS NOT NULL AND public.has_space_permission(space_id, 'manage_channels'))
    OR (space_id IS NULL AND public.is_dm_participant(id))
  );

CREATE POLICY "channels_delete_authorized" ON public.channels
  FOR DELETE TO authenticated
  USING (
    (space_id IS NOT NULL AND public.has_space_permission(space_id, 'manage_channels'))
    OR (space_id IS NULL AND public.is_dm_participant(id))
  );

-- Harden create_dm_channel: strictly authenticated, never trust spoofed caller ID,
-- never let non-members hijack an existing DM channel.
CREATE OR REPLACE FUNCTION public.create_dm_channel(
  p_channel_id uuid,
  p_peer_user_id uuid,
  p_caller_user_id uuid DEFAULT NULL::uuid
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller uuid := auth.uid();
  v_member_count integer;
  v_is_space_ch boolean;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'not authenticated';
  END IF;
  IF p_channel_id IS NULL OR p_peer_user_id IS NULL THEN
    RAISE EXCEPTION 'invalid_arguments';
  END IF;
  IF p_caller_user_id IS NOT NULL AND p_caller_user_id <> v_caller THEN
    RAISE EXCEPTION 'caller_mismatch';
  END IF;

  SELECT (space_id IS NOT NULL) INTO v_is_space_ch
  FROM public.channels WHERE id = p_channel_id;

  IF COALESCE(v_is_space_ch, false) THEN
    RAISE EXCEPTION 'not_a_dm_channel';
  END IF;

  -- Create channel row if caller hasn't inserted it yet
  INSERT INTO public.channels (id, name, channel_type, position, is_e2ee)
  VALUES (p_channel_id, 'Direkt Mesaj', 'dm', 0, true)
  ON CONFLICT (id) DO NOTHING;

  SELECT count(*) INTO v_member_count
  FROM public.channel_members
  WHERE channel_id = p_channel_id;

  IF v_member_count > 0 AND NOT EXISTS (
    SELECT 1 FROM public.channel_members
    WHERE channel_id = p_channel_id AND user_id = v_caller
  ) THEN
    RAISE EXCEPTION 'permission_denied';
  END IF;

  INSERT INTO public.channel_members (channel_id, user_id, joined_at)
  VALUES (p_channel_id, v_caller, now())
  ON CONFLICT (channel_id, user_id) DO NOTHING;

  INSERT INTO public.channel_members (channel_id, user_id, joined_at)
  VALUES (p_channel_id, p_peer_user_id, now())
  ON CONFLICT (channel_id, user_id) DO NOTHING;
END;
$$;

REVOKE ALL ON FUNCTION public.create_dm_channel(uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_dm_channel(uuid, uuid, uuid) TO authenticated, service_role;

-- Harden add_channel_members: strictly authenticated & caller must manage channel or create new group DM
CREATE OR REPLACE FUNCTION public.add_channel_members(
  p_channel_id uuid,
  p_user_ids uuid[]
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller uuid := auth.uid();
  v_space_id uuid;
  v_existing_count integer;
  uid uuid;
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'not authenticated';
  END IF;

  SELECT space_id INTO v_space_id FROM public.channels WHERE id = p_channel_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'channel_not_found';
  END IF;

  SELECT count(*) INTO v_existing_count
  FROM public.channel_members WHERE channel_id = p_channel_id;

  IF NOT (
    public.can_manage_channel(p_channel_id)
    OR (v_space_id IS NULL AND v_existing_count = 0 AND v_caller = ANY(p_user_ids))
  ) THEN
    RAISE EXCEPTION 'permission_denied';
  END IF;

  FOREACH uid IN ARRAY p_user_ids LOOP
    IF uid IS NOT NULL THEN
      INSERT INTO public.channel_members (channel_id, user_id, joined_at)
      VALUES (p_channel_id, uid, now())
      ON CONFLICT (channel_id, user_id) DO NOTHING;
    END IF;
  END LOOP;
END;
$$;

REVOKE ALL ON FUNCTION public.add_channel_members(uuid, uuid[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.add_channel_members(uuid, uuid[]) TO authenticated, service_role;

-- Harden resolve_dm_channel if present
DO $$
BEGIN
  IF to_regprocedure('public.resolve_dm_channel(uuid,uuid)') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.resolve_dm_channel(uuid, uuid) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.resolve_dm_channel(uuid, uuid) TO authenticated, service_role;
  END IF;
END $$;

-- =============================================================================
-- 4. Private Spaces & Invites Hardening
-- =============================================================================
DROP POLICY IF EXISTS "invites_select_authenticated" ON public.invites;
DROP POLICY IF EXISTS "invites_insert_authenticated" ON public.invites;
DROP POLICY IF EXISTS "invites_select_member" ON public.invites;
DROP POLICY IF EXISTS "invites_insert_authorized" ON public.invites;

CREATE POLICY "invites_select_member" ON public.invites
  FOR SELECT TO authenticated
  USING (public.is_space_member(space_id));

CREATE POLICY "invites_insert_authorized" ON public.invites
  FOR INSERT TO authenticated
  WITH CHECK (
    (creator_id IS NULL OR creator_id = auth.uid())
    AND (
      public.is_space_member(space_id)
      OR public.has_space_permission(space_id, 'manage_invites')
    )
  );

DROP POLICY IF EXISTS "spaces_select_member_or_public" ON public.spaces;
CREATE POLICY "spaces_select_member_or_public" ON public.spaces
  FOR SELECT
  USING (public.is_space_member(id) OR COALESCE(is_public, false));

DROP POLICY IF EXISTS "memberships_insert_via_invite_or_public" ON public.memberships;
DROP POLICY IF EXISTS "memberships_insert_self_public_or_owner" ON public.memberships;
CREATE POLICY "memberships_insert_self_public_or_owner" ON public.memberships
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = auth.uid()
    AND (
      EXISTS (
        SELECT 1 FROM public.spaces s
        WHERE s.id = space_id
          AND (s.owner_id = auth.uid() OR COALESCE(s.is_public, false))
      )
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.bans b
      WHERE b.space_id = memberships.space_id
        AND b.user_id = auth.uid()
    )
  );

-- Lock row during invite redemption and do not double-count already-members
CREATE OR REPLACE FUNCTION public.redeem_space_invite(p_code text)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_code text := upper(trim(p_code));
  v_invite public.invites%ROWTYPE;
  v_already boolean;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'not authenticated';
  END IF;

  SELECT * INTO v_invite
  FROM public.invites
  WHERE upper(code) = v_code
    AND (expires_at IS NULL OR expires_at > now())
    AND (max_uses IS NULL OR used_count < max_uses)
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'invite_invalid';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.bans b
    WHERE b.space_id = v_invite.space_id AND b.user_id = auth.uid()
  ) THEN
    RAISE EXCEPTION 'banned';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.memberships m
    WHERE m.space_id = v_invite.space_id AND m.user_id = auth.uid()
  ) INTO v_already;

  IF v_already THEN
    RETURN v_invite.space_id;
  END IF;

  INSERT INTO public.memberships (space_id, user_id)
  VALUES (v_invite.space_id, auth.uid())
  ON CONFLICT (space_id, user_id) DO NOTHING;

  IF FOUND THEN
    UPDATE public.invites
    SET used_count = COALESCE(used_count, 0) + 1
    WHERE id = v_invite.id;
  END IF;

  RETURN v_invite.space_id;
END;
$$;

REVOKE ALL ON FUNCTION public.redeem_space_invite(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.redeem_space_invite(text) TO authenticated, service_role;

-- =============================================================================
-- 5. Privilege Escalation, Role Hierarchy & Messages INSERT/UPDATE Hardening
-- =============================================================================
DROP POLICY IF EXISTS "spaces_update_owner_or_admin" ON public.spaces;
CREATE POLICY "spaces_update_owner_or_admin" ON public.spaces
  FOR UPDATE TO authenticated
  USING (owner_id = auth.uid() OR public.has_space_permission(id, 'manage_space'))
  WITH CHECK (
    (owner_id = auth.uid() AND EXISTS (
      SELECT 1 FROM public.spaces s WHERE s.id = spaces.id AND s.owner_id = auth.uid()
    ))
    OR (
      public.has_space_permission(id, 'manage_space')
      AND owner_id = (SELECT s.owner_id FROM public.spaces s WHERE s.id = spaces.id)
    )
  );

DROP POLICY IF EXISTS "roles_write_manage_roles" ON public.roles;
DROP POLICY IF EXISTS "roles_insert_manage_roles" ON public.roles;
DROP POLICY IF EXISTS "roles_update_manage_roles" ON public.roles;
DROP POLICY IF EXISTS "roles_delete_manage_roles" ON public.roles;

CREATE POLICY "roles_insert_manage_roles" ON public.roles
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.spaces s WHERE s.id = space_id AND s.owner_id = auth.uid())
    OR (
      public.has_space_permission(space_id, 'manage_roles')
      AND position < public.highest_role_position(space_id, auth.uid())
      AND (
        NOT public.role_has_admin(permissions)
        OR public.has_space_permission(space_id, 'administrator')
      )
    )
  );

CREATE POLICY "roles_update_manage_roles" ON public.roles
  FOR UPDATE TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.spaces s WHERE s.id = space_id AND s.owner_id = auth.uid())
    OR (
      public.has_space_permission(space_id, 'manage_roles')
      AND position < public.highest_role_position(space_id, auth.uid())
    )
  )
  WITH CHECK (
    EXISTS (SELECT 1 FROM public.spaces s WHERE s.id = space_id AND s.owner_id = auth.uid())
    OR (
      public.has_space_permission(space_id, 'manage_roles')
      AND position < public.highest_role_position(space_id, auth.uid())
      AND (
        NOT public.role_has_admin(permissions)
        OR public.has_space_permission(space_id, 'administrator')
      )
    )
  );

CREATE POLICY "roles_delete_manage_roles" ON public.roles
  FOR DELETE TO authenticated
  USING (
    EXISTS (SELECT 1 FROM public.spaces s WHERE s.id = space_id AND s.owner_id = auth.uid())
    OR (
      public.has_space_permission(space_id, 'manage_roles')
      AND position < public.highest_role_position(space_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS "role_members_write_manage_roles" ON public.role_members;
DROP POLICY IF EXISTS "role_members_insert_manage_roles" ON public.role_members;
DROP POLICY IF EXISTS "role_members_update_manage_roles" ON public.role_members;
DROP POLICY IF EXISTS "role_members_delete_manage_roles" ON public.role_members;

CREATE POLICY "role_members_insert_manage_roles" ON public.role_members
  FOR INSERT TO authenticated
  WITH CHECK (
    EXISTS (
      SELECT 1 FROM public.roles r
      JOIN public.spaces s ON s.id = r.space_id
      WHERE r.id = role_id
        AND (
          s.owner_id = auth.uid()
          OR (
            public.has_space_permission(r.space_id, 'manage_roles')
            AND r.position < public.highest_role_position(r.space_id, auth.uid())
            AND (
              NOT public.role_has_admin(r.permissions)
              OR public.has_space_permission(r.space_id, 'administrator')
            )
            AND public.highest_role_position(r.space_id, auth.uid()) > public.highest_role_position(r.space_id, role_members.user_id)
          )
        )
    )
  );

CREATE POLICY "role_members_delete_manage_roles" ON public.role_members
  FOR DELETE TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.roles r
      JOIN public.spaces s ON s.id = r.space_id
      WHERE r.id = role_id
        AND (
          s.owner_id = auth.uid()
          OR (
            public.has_space_permission(r.space_id, 'manage_roles')
            AND r.position < public.highest_role_position(r.space_id, auth.uid())
            AND public.highest_role_position(r.space_id, auth.uid()) > public.highest_role_position(r.space_id, role_members.user_id)
          )
        )
    )
  );

-- Fix broken messages UPDATE policy (previous ILIKE matched "administrator":false!)
DROP POLICY IF EXISTS "messages_update_author_or_moderator" ON public.messages;
CREATE POLICY "messages_update_author_or_moderator" ON public.messages
  FOR UPDATE TO authenticated
  USING (
    sender_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.channels c
      WHERE c.id = messages.channel_id
        AND c.space_id IS NOT NULL
        AND public.has_space_permission(c.space_id, 'manage_messages')
    )
  )
  WITH CHECK (
    sender_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.channels c
      WHERE c.id = messages.channel_id
        AND c.space_id IS NOT NULL
        AND public.has_space_permission(c.space_id, 'manage_messages')
    )
  );

-- Harden messages INSERT: must be participant, not timed out, and cannot spoof author_is_bot/bot-plaintext
DROP POLICY IF EXISTS "messages_insert_authenticated" ON public.messages;
CREATE POLICY "messages_insert_authenticated" ON public.messages
  FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() IS NOT NULL
    AND sender_id = auth.uid()
    AND COALESCE(author_is_bot, false) = false
    AND ciphertext <> 'bot-plaintext'
    AND iv <> 'bot-plaintext'
    AND content IS NULL
    AND embed IS NULL
    AND components IS NULL
    AND public.is_channel_participant(channel_id)
    AND (
      NOT EXISTS (
        SELECT 1 FROM public.channels c
        WHERE c.id = messages.channel_id AND c.space_id IS NOT NULL
      )
      OR EXISTS (
        SELECT 1 FROM public.channels c
        WHERE c.id = messages.channel_id
          AND c.space_id IS NOT NULL
          AND public.is_not_timed_out(c.space_id, auth.uid())
      )
    )
  );

-- Idempotent reaction setter RPC (prevents double-click toggle inversion)
CREATE OR REPLACE FUNCTION public.set_message_reaction(
  p_message_id uuid,
  p_emoji text,
  p_add boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_channel uuid;
  v_reactions jsonb;
  v_idx int;
  v_entry jsonb;
  v_users jsonb;
BEGIN
  IF v_uid IS NULL THEN RAISE EXCEPTION 'not authenticated'; END IF;
  IF p_emoji IS NULL OR length(trim(p_emoji)) = 0 THEN RAISE EXCEPTION 'invalid_emoji'; END IF;

  SELECT channel_id, COALESCE(reactions, '[]'::jsonb)
    INTO v_channel, v_reactions
  FROM public.messages
  WHERE id = p_message_id AND deleted_at IS NULL
  FOR UPDATE;

  IF v_channel IS NULL THEN RAISE EXCEPTION 'message_not_found'; END IF;
  IF NOT public.is_channel_participant(v_channel) THEN RAISE EXCEPTION 'permission_denied'; END IF;

  SELECT ord - 1 INTO v_idx
  FROM jsonb_array_elements(v_reactions) WITH ORDINALITY AS t(e, ord)
  WHERE e ->> 'emoji' = p_emoji
  LIMIT 1;

  IF p_add THEN
    IF v_idx IS NULL THEN
      v_reactions := v_reactions || jsonb_build_array(
        jsonb_build_object('emoji', p_emoji, 'userIds', jsonb_build_array(v_uid), 'count', 1)
      );
    ELSE
      v_entry := v_reactions -> v_idx;
      v_users := COALESCE(v_entry -> 'userIds', '[]'::jsonb);
      IF NOT (v_users ? v_uid::text) THEN
        v_users := v_users || jsonb_build_array(v_uid);
        v_entry := jsonb_set(v_entry, '{userIds}', v_users, true);
        v_entry := jsonb_set(v_entry, '{count}', to_jsonb(jsonb_array_length(v_users)), true);
        v_reactions := jsonb_set(v_reactions, array[v_idx::text], v_entry, true);
      END IF;
    END IF;
  ELSE
    IF v_idx IS NOT NULL THEN
      v_entry := v_reactions -> v_idx;
      v_users := COALESCE(v_entry -> 'userIds', '[]'::jsonb);
      IF v_users ? v_uid::text THEN
        SELECT COALESCE(jsonb_agg(u), '[]'::jsonb) INTO v_users
        FROM jsonb_array_elements_text(v_users) u WHERE u <> v_uid::text;
        IF jsonb_array_length(v_users) = 0 THEN
          v_reactions := v_reactions - v_idx;
        ELSE
          v_entry := jsonb_set(v_entry, '{userIds}', v_users, true);
          v_entry := jsonb_set(v_entry, '{count}', to_jsonb(jsonb_array_length(v_users)), true);
          v_reactions := jsonb_set(v_reactions, array[v_idx::text], v_entry, true);
        END IF;
      END IF;
    END IF;
  END IF;

  UPDATE public.messages SET reactions = v_reactions WHERE id = p_message_id;
  RETURN v_reactions;
END;
$$;

REVOKE ALL ON FUNCTION public.set_message_reaction(uuid, text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_message_reaction(uuid, text, boolean) TO authenticated, service_role;

-- =============================================================================
-- 6. Storage Buckets Hardening (keep SELECT public for avatars/banners, restrict write/delete to authenticated)
-- =============================================================================
DROP POLICY IF EXISTS "Avatars Upload Access" ON storage.objects;
DROP POLICY IF EXISTS "Avatars Update Access" ON storage.objects;
DROP POLICY IF EXISTS "Avatars Delete Access" ON storage.objects;
DROP POLICY IF EXISTS "Banners Upload Access" ON storage.objects;
DROP POLICY IF EXISTS "Banners Update Access" ON storage.objects;
DROP POLICY IF EXISTS "Banners Delete Access" ON storage.objects;
DROP POLICY IF EXISTS "Files Upload Access" ON storage.objects;
DROP POLICY IF EXISTS "Files Update Access" ON storage.objects;
DROP POLICY IF EXISTS "Files Delete Access" ON storage.objects;

CREATE POLICY "Avatars Upload Access" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'avatars' AND auth.uid() IS NOT NULL);
CREATE POLICY "Avatars Update Access" ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'avatars' AND auth.uid() IS NOT NULL)
  WITH CHECK (bucket_id = 'avatars' AND auth.uid() IS NOT NULL);
CREATE POLICY "Avatars Delete Access" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'avatars' AND auth.uid() IS NOT NULL);

CREATE POLICY "Banners Upload Access" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'banners' AND auth.uid() IS NOT NULL);
CREATE POLICY "Banners Update Access" ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'banners' AND auth.uid() IS NOT NULL)
  WITH CHECK (bucket_id = 'banners' AND auth.uid() IS NOT NULL);
CREATE POLICY "Banners Delete Access" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'banners' AND auth.uid() IS NOT NULL);

CREATE POLICY "Files Upload Access" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'files' AND auth.uid() IS NOT NULL);
CREATE POLICY "Files Update Access" ON storage.objects
  FOR UPDATE TO authenticated
  USING (bucket_id = 'files' AND auth.uid() IS NOT NULL)
  WITH CHECK (bucket_id = 'files' AND auth.uid() IS NOT NULL);
CREATE POLICY "Files Delete Access" ON storage.objects
  FOR DELETE TO authenticated
  USING (bucket_id = 'files' AND auth.uid() IS NOT NULL);

-- =============================================================================
-- 7. Bans SELECT & Memberships Timeout UPDATE Policies
-- =============================================================================
DROP POLICY IF EXISTS "bans_manage" ON public.bans;
DROP POLICY IF EXISTS "bans_select_self_or_moderator" ON public.bans;
DROP POLICY IF EXISTS "bans_write_moderator" ON public.bans;
DROP POLICY IF EXISTS "bans_update_moderator" ON public.bans;
DROP POLICY IF EXISTS "bans_delete_moderator" ON public.bans;

CREATE POLICY "bans_select_self_or_moderator" ON public.bans
  FOR SELECT TO authenticated
  USING (user_id = auth.uid() OR public.has_space_permission(space_id, 'ban_members'));

CREATE POLICY "bans_write_moderator" ON public.bans
  FOR INSERT TO authenticated
  WITH CHECK (public.has_space_permission(space_id, 'ban_members'));

CREATE POLICY "bans_update_moderator" ON public.bans
  FOR UPDATE TO authenticated
  USING (public.has_space_permission(space_id, 'ban_members'))
  WITH CHECK (public.has_space_permission(space_id, 'ban_members'));

CREATE POLICY "bans_delete_moderator" ON public.bans
  FOR DELETE TO authenticated
  USING (public.has_space_permission(space_id, 'ban_members'));

DROP POLICY IF EXISTS "memberships_update_timeout" ON public.memberships;
CREATE POLICY "memberships_update_timeout" ON public.memberships
  FOR UPDATE TO authenticated
  USING (
    public.has_space_permission(space_id, 'kick_members')
    OR public.has_space_permission(space_id, 'ban_members')
    OR public.has_space_permission(space_id, 'manage_space')
  )
  WITH CHECK (
    public.has_space_permission(space_id, 'kick_members')
    OR public.has_space_permission(space_id, 'ban_members')
    OR public.has_space_permission(space_id, 'manage_space')
  );

COMMIT;
