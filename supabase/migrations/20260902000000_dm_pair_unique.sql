-- ============================================================================
-- 20260902000000_dm_pair_unique.sql
--
-- Deterministic 1:1 DM identity on the control plane.
--
-- Problem: a DM channel is defined only by rows in `channel_members`. If one of
-- the two membership rows is missing (failed RPC, RLS rejection, partial sync),
-- the client cannot recognise the channel it already has, so `dm_open` creates
-- a second channel with a brand new uuid. Two users then see several "chats"
-- with the same person.
--
-- Fix: give every 1:1 DM channel a `dm_pair_key` = `min(user_a,user_b)` ||
-- ':' || `max(user_a,user_b)` (order independent — both participants compute
-- the same value) and enforce it with a partial UNIQUE index. A trigger keeps
-- the key in sync from `channel_members`; a helper RPC resolves a pair to its
-- existing channel before anything is created.
--
-- The Rust client does NOT depend on this migration for local correctness: the
-- local SQLite path (`dm_pairs`, migration 0018) is authoritative and binds the
-- pair on create/adopt. This file only stops duplicates from being created
-- server-side (and lets any client find them cheaply).
--
-- Idempotent: safe to re-run.
-- ============================================================================

-- ── 1. Column + unique index ────────────────────────────────────────────────
ALTER TABLE public.channels ADD COLUMN IF NOT EXISTS dm_pair_key text;

-- Partial index: only DM channels carry a key; NULLs (group_dm, space channels,
-- legacy duplicates) are ignored by the uniqueness rule.
CREATE UNIQUE INDEX IF NOT EXISTS channels_dm_pair_key_uidx
    ON public.channels (dm_pair_key)
    WHERE dm_pair_key IS NOT NULL;

-- ── 2. Canonical key helper ─────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.dm_pair_key(p_user_a uuid, p_user_b uuid)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT LEAST(p_user_a::text, p_user_b::text) || ':' || GREATEST(p_user_a::text, p_user_b::text);
$$;

GRANT EXECUTE ON FUNCTION public.dm_pair_key(uuid, uuid) TO anon, authenticated, service_role;

-- ── 3. Recompute the key of one channel from its member set ─────────────────
-- Only channels that are strictly 1:1 (exactly two distinct members) get a key.
-- Anything else is cleared, and a key already owned by another channel is never
-- taken over: the oldest channel keeps it (existing clients keep their history,
-- and the Rust `find_direct_dm` merges stragglers locally).
CREATE OR REPLACE FUNCTION public.sync_dm_pair_key(p_channel_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_members uuid[];
    v_key     text;
BEGIN
    SELECT array_agg(user_id) INTO v_members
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
        -- A concurrent insert won the key; leave this channel unkeyed.
        NULL;
END;
$$;

GRANT EXECUTE ON FUNCTION public.sync_dm_pair_key(uuid) TO anon, authenticated, service_role;

-- ── 4. Triggers on channel_members ──────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.tg_channel_members_dm_pair()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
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

-- ── 5. Backfill existing DMs (oldest channel per pair keeps the key) ────────
DO $$
DECLARE
    r record;
BEGIN
    FOR r IN
        SELECT c.id
        FROM public.channels c
        JOIN public.channel_members m ON m.channel_id = c.id
        WHERE c.space_id IS NULL
          AND c.channel_type = 'dm'
        GROUP BY c.id
        HAVING count(*) = 2
        ORDER BY min(c.created_at) ASC, c.id ASC
    LOOP
        PERFORM public.sync_dm_pair_key(r.id);
    END LOOP;
END;
$$;

-- ── 6. Pair resolver (used by clients / future RPCs) ────────────────────────
-- Returns the id of the existing 1:1 DM channel for the pair, or NULL.
-- Read-only: callers that need creation keep their current flow.
CREATE OR REPLACE FUNCTION public.resolve_dm_channel(p_user_a uuid, p_user_b uuid)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER SET search_path = public
AS $$
    SELECT c.id
    FROM public.channels c
    WHERE c.dm_pair_key = public.dm_pair_key(p_user_a, p_user_b)
    LIMIT 1;
$$;

GRANT EXECUTE ON FUNCTION public.resolve_dm_channel(uuid, uuid) TO anon, authenticated, service_role;

-- ── 7. Make create_dm_channel reuse the existing channel for a pair ─────────
-- Keeps the old signature (p_channel_id, p_peer_user_id, p_caller_user_id) so
-- shipped clients keep working; the caller's channel id is used only when the
-- pair has no channel yet.
CREATE OR REPLACE FUNCTION public.create_dm_channel(
    p_channel_id uuid,
    p_peer_user_id uuid,
    p_caller_user_id uuid DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER SET search_path = public
AS $$
DECLARE
    v_caller uuid := COALESCE(p_caller_user_id, auth.uid());
    v_target uuid := p_channel_id;
BEGIN
    IF v_caller IS NOT NULL AND p_peer_user_id IS NOT NULL THEN
        -- Reuse the canonical channel for this pair when one already exists.
        v_target := COALESCE(public.resolve_dm_channel(v_caller, p_peer_user_id), p_channel_id);
    END IF;

    IF v_caller IS NOT NULL THEN
        INSERT INTO public.channel_members (channel_id, user_id, joined_at)
        VALUES (v_target, v_caller, now())
        ON CONFLICT (channel_id, user_id) DO NOTHING;
    END IF;

    IF p_peer_user_id IS NOT NULL THEN
        INSERT INTO public.channel_members (channel_id, user_id, joined_at)
        VALUES (v_target, p_peer_user_id, now())
        ON CONFLICT (channel_id, user_id) DO NOTHING;
    END IF;

    PERFORM public.sync_dm_pair_key(v_target);
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_dm_channel(uuid, uuid, uuid) TO anon, authenticated, service_role;

-- ── 8. Documented cleanup path (NOT run automatically) ──────────────────────
-- Channels left without a key are legacy duplicates of a pair that already has
-- a canonical channel. Deleting them would delete their messages, so it is left
-- to an operator:
--
--   SELECT c.id, c.created_at
--   FROM public.channels c
--   WHERE c.space_id IS NULL AND c.channel_type = 'dm' AND c.dm_pair_key IS NULL;
--
-- The Rust client (`Database::find_direct_dm`) resolves such pairs to the oldest
-- channel locally and never creates a third one.
