-- ============================================================================
-- 20261216000000_dm_pair_and_friendship_rls_hardening.sql
--
-- Fixes & hardening for DMs and friendships:
--   1. Fix `channel_members_insert_authorized` tautology bug
--      (`cm2.channel_id = cm2.channel_id` -> `cm2.channel_id = channel_members.channel_id`).
--   2. Merge duplicate 1:1 DM channels safely, enforce `channels.dm_pair_key`
--      uniqueness, and make `create_dm_channel` + `resolve_dm_channel` atomic.
--   3. Harden `friendships` RLS against blocked-row deletion/hijacking and
--      unilateral `accepted` inserts, and add atomic `accept_friend_request`.
--
-- Idempotent: safe to re-run inside a transaction.
-- ============================================================================

BEGIN;

-- ============================================================================
-- 1. Fix `channel_members_insert_authorized` RLS tautology
-- ============================================================================
DROP POLICY IF EXISTS "channel_members_insert_authorized" ON public.channel_members;
CREATE POLICY "channel_members_insert_authorized" ON public.channel_members
  FOR INSERT TO authenticated
  WITH CHECK (
    public.can_manage_channel(channel_id)
    OR (
      user_id = auth.uid()
      AND EXISTS (
        SELECT 1
        FROM public.channels c
        WHERE c.id = channel_members.channel_id
          AND c.space_id IS NULL
          AND c.channel_type IN ('dm', 'group_dm')
          AND NOT EXISTS (
            SELECT 1
            FROM public.channel_members cm2
            WHERE cm2.channel_id = channel_members.channel_id
          )
      )
    )
  );

-- ============================================================================
-- 2. Canonical 1:1 DM pair key, duplicate merge & atomic `create_dm_channel`
-- ============================================================================
ALTER TABLE public.channels ADD COLUMN IF NOT EXISTS dm_pair_key text;

CREATE OR REPLACE FUNCTION public.dm_pair_key(p_user_a uuid, p_user_b uuid)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT LEAST(p_user_a::text, p_user_b::text) || ':' || GREATEST(p_user_a::text, p_user_b::text);
$$;

GRANT EXECUTE ON FUNCTION public.dm_pair_key(uuid, uuid) TO authenticated, service_role;

-- Merge any existing duplicate 1:1 DM channels (preserve the channel with the
-- most messages, breaking ties by most recent message then earliest creation).
DO $$
DECLARE
  v_pair RECORD;
  v_canon_id uuid;
  v_dup RECORD;
BEGIN
  FOR v_pair IN
    WITH dm_pairs AS (
      SELECT cm1.channel_id,
             LEAST(cm1.user_id, cm2.user_id) AS u1,
             GREATEST(cm1.user_id, cm2.user_id) AS u2
      FROM public.channel_members cm1
      JOIN public.channel_members cm2
        ON cm1.channel_id = cm2.channel_id AND cm1.user_id < cm2.user_id
      JOIN public.channels c
        ON c.id = cm1.channel_id AND c.space_id IS NULL AND c.channel_type = 'dm'
    )
    SELECT u1, u2
    FROM dm_pairs
    GROUP BY u1, u2
    HAVING COUNT(*) > 1
  LOOP
    SELECT c.id INTO v_canon_id
    FROM public.channels c
    WHERE c.space_id IS NULL
      AND c.channel_type = 'dm'
      AND EXISTS (SELECT 1 FROM public.channel_members m WHERE m.channel_id = c.id AND m.user_id = v_pair.u1)
      AND EXISTS (SELECT 1 FROM public.channel_members m WHERE m.channel_id = c.id AND m.user_id = v_pair.u2)
      AND (SELECT COUNT(*) FROM public.channel_members m WHERE m.channel_id = c.id) = 2
    ORDER BY
      (SELECT COUNT(*) FROM public.messages msg WHERE msg.channel_id = c.id) DESC,
      (SELECT MAX(msg.server_received_at) FROM public.messages msg WHERE msg.channel_id = c.id) DESC NULLS LAST,
      c.created_at ASC,
      c.id ASC
    LIMIT 1;

    IF v_canon_id IS NULL THEN
      CONTINUE;
    END IF;

    FOR v_dup IN
      SELECT c.id
      FROM public.channels c
      WHERE c.space_id IS NULL
        AND c.channel_type = 'dm'
        AND c.id <> v_canon_id
        AND EXISTS (SELECT 1 FROM public.channel_members m WHERE m.channel_id = c.id AND m.user_id = v_pair.u1)
        AND EXISTS (SELECT 1 FROM public.channel_members m WHERE m.channel_id = c.id AND m.user_id = v_pair.u2)
        AND (SELECT COUNT(*) FROM public.channel_members m WHERE m.channel_id = c.id) = 2
    LOOP
      UPDATE public.messages SET channel_id = v_canon_id WHERE channel_id = v_dup.id;
      UPDATE public.mls_commits SET channel_id = v_canon_id WHERE channel_id = v_dup.id;
      UPDATE public.bot_interactions SET channel_id = v_canon_id WHERE channel_id = v_dup.id;
      UPDATE public.discord_webhooks SET channel_id = v_canon_id WHERE channel_id = v_dup.id;

      IF to_regclass('public.channel_read_states') IS NOT NULL THEN
        INSERT INTO public.channel_read_states (user_id, channel_id, last_read_message_id, last_read_at, updated_at)
        SELECT user_id, v_canon_id, last_read_message_id, last_read_at, updated_at
        FROM public.channel_read_states
        WHERE channel_id = v_dup.id
        ON CONFLICT (user_id, channel_id) DO UPDATE
        SET last_read_at = GREATEST(public.channel_read_states.last_read_at, EXCLUDED.last_read_at),
            updated_at = GREATEST(public.channel_read_states.updated_at, EXCLUDED.updated_at);

        DELETE FROM public.channel_read_states WHERE channel_id = v_dup.id;
      END IF;

      -- Clear key from duplicate if it held it, then remove duplicate channel (cascades channel_members)
      DELETE FROM public.channels WHERE id = v_dup.id;
    END LOOP;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.sync_dm_pair_key(p_channel_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_members uuid[];
  v_key text;
BEGIN
  SELECT array_agg(user_id ORDER BY user_id) INTO v_members
  FROM public.channel_members
  WHERE channel_id = p_channel_id;

  IF v_members IS NULL OR array_length(v_members, 1) <> 2 OR v_members[1] = v_members[2] THEN
    UPDATE public.channels
    SET dm_pair_key = NULL
    WHERE id = p_channel_id AND dm_pair_key IS NOT NULL;
    RETURN;
  END IF;

  v_key := public.dm_pair_key(v_members[1], v_members[2]);

  UPDATE public.channels c
  SET dm_pair_key = v_key
  WHERE c.id = p_channel_id
    AND c.space_id IS NULL
    AND c.channel_type = 'dm'
    AND NOT EXISTS (
      SELECT 1 FROM public.channels o
      WHERE o.dm_pair_key = v_key AND o.id <> p_channel_id
    );
EXCEPTION
  WHEN unique_violation THEN
    NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_dm_pair_key(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_dm_pair_key(uuid) TO authenticated, service_role;

-- Backfill dm_pair_key across all existing 2-member DM channels
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT c.id
    FROM public.channels c
    JOIN public.channel_members m ON m.channel_id = c.id
    WHERE c.space_id IS NULL
      AND c.channel_type = 'dm'
    GROUP BY c.id
    HAVING COUNT(*) = 2
    ORDER BY MIN(c.created_at) ASC, c.id ASC
  LOOP
    PERFORM public.sync_dm_pair_key(r.id);
  END LOOP;
END;
$$;

DROP INDEX IF EXISTS public.channels_dm_pair_key_uidx;
CREATE UNIQUE INDEX IF NOT EXISTS channels_dm_pair_key_uidx
  ON public.channels (dm_pair_key)
  WHERE channel_type = 'dm' AND dm_pair_key IS NOT NULL;

CREATE OR REPLACE FUNCTION public.tg_channel_members_dm_pair()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM public.sync_dm_pair_key(COALESCE(NEW.channel_id, OLD.channel_id));
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS channel_members_dm_pair_ins ON public.channel_members;
CREATE TRIGGER channel_members_dm_pair_ins
  AFTER INSERT ON public.channel_members
  FOR EACH ROW EXECUTE FUNCTION public.tg_channel_members_dm_pair();

DROP TRIGGER IF EXISTS channel_members_dm_pair_del ON public.channel_members;
CREATE TRIGGER channel_members_dm_pair_del
  AFTER DELETE ON public.channel_members
  FOR EACH ROW EXECUTE FUNCTION public.tg_channel_members_dm_pair();

CREATE OR REPLACE FUNCTION public.resolve_dm_channel(p_user_a uuid, p_user_b uuid)
RETURNS uuid
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller uuid := auth.uid();
  v_key text;
  v_id uuid;
BEGIN
  IF v_caller IS NULL OR (v_caller <> p_user_a AND v_caller <> p_user_b) THEN
    RAISE EXCEPTION 'permission_denied';
  END IF;

  v_key := public.dm_pair_key(p_user_a, p_user_b);

  SELECT c.id INTO v_id
  FROM public.channels c
  WHERE c.channel_type = 'dm'
    AND c.dm_pair_key = v_key
  LIMIT 1;

  IF v_id IS NOT NULL THEN
    RETURN v_id;
  END IF;

  SELECT c.id INTO v_id
  FROM public.channels c
  WHERE c.space_id IS NULL
    AND c.channel_type = 'dm'
    AND EXISTS (SELECT 1 FROM public.channel_members cm1 WHERE cm1.channel_id = c.id AND cm1.user_id = p_user_a)
    AND EXISTS (SELECT 1 FROM public.channel_members cm2 WHERE cm2.channel_id = c.id AND cm2.user_id = p_user_b)
    AND (SELECT COUNT(*) FROM public.channel_members cm3 WHERE cm3.channel_id = c.id) = 2
  ORDER BY c.created_at ASC, c.id ASC
  LIMIT 1;

  RETURN v_id;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_dm_channel(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_dm_channel(uuid, uuid) TO authenticated, service_role;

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
  v_pair_key text;
  v_target uuid;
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

  v_pair_key := public.dm_pair_key(v_caller, p_peer_user_id);
  PERFORM pg_advisory_xact_lock(hashtext(v_pair_key));

  v_target := public.resolve_dm_channel(v_caller, p_peer_user_id);

  IF v_target IS NULL THEN
    SELECT (space_id IS NOT NULL) INTO v_is_space_ch
    FROM public.channels WHERE id = p_channel_id;

    IF COALESCE(v_is_space_ch, false) THEN
      RAISE EXCEPTION 'not_a_dm_channel';
    END IF;

    v_target := p_channel_id;

    INSERT INTO public.channels (id, name, channel_type, position, is_e2ee, dm_pair_key)
    VALUES (v_target, 'Direkt Mesaj', 'dm', 0, true, v_pair_key)
    ON CONFLICT DO NOTHING;

    -- Re-resolve in case an out-of-band insert won the pair key right before us
    v_target := COALESCE(public.resolve_dm_channel(v_caller, p_peer_user_id), v_target);
  END IF;

  SELECT COUNT(*) INTO v_member_count
  FROM public.channel_members
  WHERE channel_id = v_target;

  IF v_member_count > 0 AND NOT EXISTS (
    SELECT 1 FROM public.channel_members
    WHERE channel_id = v_target AND user_id = v_caller
  ) THEN
    RAISE EXCEPTION 'permission_denied';
  END IF;

  INSERT INTO public.channel_members (channel_id, user_id, joined_at)
  VALUES (v_target, v_caller, now())
  ON CONFLICT (channel_id, user_id) DO NOTHING;

  INSERT INTO public.channel_members (channel_id, user_id, joined_at)
  VALUES (v_target, p_peer_user_id, now())
  ON CONFLICT (channel_id, user_id) DO NOTHING;

  PERFORM public.sync_dm_pair_key(v_target);
END;
$$;

REVOKE ALL ON FUNCTION public.create_dm_channel(uuid, uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.create_dm_channel(uuid, uuid, uuid) TO authenticated, service_role;

-- ============================================================================
-- 3. Hardened `friendships` RLS + Atomic `accept_friend_request` RPC
-- ============================================================================
CREATE OR REPLACE FUNCTION public.is_blocked_by(p_peer_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL
    AND p_peer_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.friendships f
      WHERE f.user_id = p_peer_id
        AND f.friend_id = auth.uid()
        AND f.status = 'blocked'
    );
$$;

CREATE OR REPLACE FUNCTION public.has_accepted_reverse_friendship(p_peer_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT auth.uid() IS NOT NULL
    AND p_peer_id IS NOT NULL
    AND EXISTS (
      SELECT 1
      FROM public.friendships f
      WHERE f.user_id = p_peer_id
        AND f.friend_id = auth.uid()
        AND f.status = 'accepted'
    );
$$;

REVOKE ALL ON FUNCTION public.is_blocked_by(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_blocked_by(uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.has_accepted_reverse_friendship(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_accepted_reverse_friendship(uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS "friendships_select_authenticated" ON public.friendships;
DROP POLICY IF EXISTS "friendships_insert_own" ON public.friendships;
DROP POLICY IF EXISTS "friendships_update_own" ON public.friendships;
DROP POLICY IF EXISTS "friendships_delete_own" ON public.friendships;

CREATE POLICY "friendships_select_authenticated" ON public.friendships
  FOR SELECT TO authenticated
  USING (auth.uid() = user_id OR auth.uid() = friend_id);

CREATE POLICY "friendships_insert_own" ON public.friendships
  FOR INSERT TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND user_id <> friend_id
    AND (
      status = 'blocked'
      OR (status = 'pending' AND NOT public.is_blocked_by(friend_id))
      OR (
        status = 'accepted'
        AND public.has_accepted_reverse_friendship(friend_id)
        AND NOT public.is_blocked_by(friend_id)
      )
    )
  );

CREATE POLICY "friendships_update_own" ON public.friendships
  FOR UPDATE TO authenticated
  USING (
    (auth.uid() = user_id AND status IN ('pending', 'blocked'))
    OR (auth.uid() = friend_id AND status = 'pending')
  )
  WITH CHECK (
    (
      auth.uid() = user_id
      AND status IN ('pending', 'blocked')
      AND (status = 'blocked' OR NOT public.is_blocked_by(friend_id))
    )
    OR (
      auth.uid() = friend_id
      AND status = 'accepted'
      AND NOT public.is_blocked_by(user_id)
    )
  );

CREATE POLICY "friendships_delete_own" ON public.friendships
  FOR DELETE TO authenticated
  USING (
    (auth.uid() = user_id)
    OR (auth.uid() = friend_id AND status <> 'blocked')
  );

CREATE OR REPLACE FUNCTION public.accept_friend_request(p_requester_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_me uuid := auth.uid();
  v_already boolean;
BEGIN
  IF v_me IS NULL THEN
    RAISE EXCEPTION 'not authenticated';
  END IF;
  IF p_requester_id IS NULL OR p_requester_id = v_me THEN
    RAISE EXCEPTION 'invalid_arguments';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.friendships f
    WHERE f.status = 'blocked'
      AND (
        (f.user_id = v_me AND f.friend_id = p_requester_id)
        OR (f.user_id = p_requester_id AND f.friend_id = v_me)
      )
  ) THEN
    RAISE EXCEPTION 'blocked';
  END IF;

  UPDATE public.friendships
  SET status = 'accepted'
  WHERE user_id = p_requester_id
    AND friend_id = v_me
    AND status = 'pending';

  IF NOT FOUND THEN
    SELECT EXISTS (
      SELECT 1
      FROM public.friendships f
      WHERE f.user_id = p_requester_id
        AND f.friend_id = v_me
        AND f.status = 'accepted'
    ) INTO v_already;

    IF NOT v_already THEN
      RAISE EXCEPTION 'pending_request_not_found';
    END IF;
  END IF;

  INSERT INTO public.friendships (user_id, friend_id, status)
  VALUES (v_me, p_requester_id, 'accepted')
  ON CONFLICT (user_id, friend_id) DO UPDATE
  SET status = 'accepted';
END;
$$;

REVOKE ALL ON FUNCTION public.accept_friend_request(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_friend_request(uuid) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
