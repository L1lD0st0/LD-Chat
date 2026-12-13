-- ============================================================================
-- LD Chat MLS KeyPackage, Membership Oracle & Space Owner Hardening (DRAFT)
-- Migration: 20261213010000_harden_mls_and_spaces_rls.sql
--
-- Apply AFTER pre-flight check alongside `20261213000000_harden_storage_objects_rls.sql`.
-- Safe & idempotent:
--   1. Restricts direct UPDATE on `public.mls_key_packages` strictly to row owner
--      (`user_id = auth.uid()`). Atomic claiming by group peers continues to run
--      through `SECURITY DEFINER` function `public.claim_mls_key_package(uuid)`.
--   2. Closes cross-user membership oracle & missing ban check in the 2-arg
--      `public.is_channel_participant(uuid, uuid)` helper used by MLS RLS policies.
--   3. Blocks non-owners (`manage_space` role) from reassigning `spaces.owner_id`.
-- ============================================================================

BEGIN;

-- 1. MLS KeyPackage Pool: disallow arbitrary third-party direct updates
DROP POLICY IF EXISTS "mls_kp_update_authenticated" ON public.mls_key_packages;
DROP POLICY IF EXISTS "mls_kp_update_own" ON public.mls_key_packages;

CREATE POLICY "mls_kp_update_own"
    ON public.mls_key_packages FOR UPDATE TO authenticated
    USING (user_id = auth.uid())
    WITH CHECK (user_id = auth.uid());

-- 2. Close ban bypass & cross-user oracle on 2-arg `is_channel_participant`
--    Caller (`auth.uid()`) MUST itself be a valid non-banned participant of
--    `p_channel_id` (via 1-arg `public.is_channel_participant(p_channel_id)`),
--    so outsiders cannot probe other users' channel/DM membership while group
--    peers can still target valid channel recipients (e.g. MLS Welcomes).
CREATE OR REPLACE FUNCTION public.is_channel_participant(p_channel_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT auth.uid() IS NOT NULL
       AND public.is_channel_participant(p_channel_id)
       AND EXISTS (
        SELECT 1
        FROM public.channels ch
        LEFT JOIN public.spaces s ON s.id = ch.space_id
        WHERE ch.id = p_channel_id
          AND (
              ch.space_id IS NULL
              OR NOT EXISTS (
                  SELECT 1
                  FROM public.bans b
                  WHERE b.space_id = ch.space_id
                    AND b.user_id = p_user_id
              )
          )
          AND (
              (s.id IS NOT NULL AND s.owner_id = p_user_id)
              OR (ch.space_id IS NOT NULL AND EXISTS (
                  SELECT 1
                  FROM public.memberships m
                  WHERE m.space_id = ch.space_id
                    AND m.user_id = p_user_id
              ))
              OR EXISTS (
                  SELECT 1
                  FROM public.channel_members cm
                  WHERE cm.channel_id = ch.id
                    AND cm.user_id = p_user_id
              )
          )
    );
$$;

-- 3. Prevent non-owners (`manage_space` role) from hijacking `spaces.owner_id`
CREATE OR REPLACE FUNCTION public.prevent_space_owner_hijack()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
    IF NEW.owner_id IS DISTINCT FROM OLD.owner_id
       AND auth.uid() IS NOT NULL
       AND OLD.owner_id <> auth.uid() THEN
        RAISE EXCEPTION 'Only the current space owner can transfer ownership';
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_space_owner_hijack ON public.spaces;
CREATE TRIGGER trg_prevent_space_owner_hijack
    BEFORE UPDATE ON public.spaces
    FOR EACH ROW
    EXECUTE FUNCTION public.prevent_space_owner_hijack();

COMMIT;
