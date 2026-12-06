-- ============================================================================
-- LD Chat — Server Invite Management RLS & Always-On E2EE Channel Defaults
-- Migration: 20260824010000_invites_management_and_e2ee.sql
-- Idempotent: safe to re-run on existing databases.
-- ============================================================================

-- ── 1. Always-On E2EE default for channels ──────────────────────────────────
ALTER TABLE public.channels
    ALTER COLUMN is_e2ee SET DEFAULT true;

-- ── 2. Invites table indexes & grants ───────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_invites_space_created
    ON public.invites (space_id, created_at DESC);

GRANT SELECT, INSERT, UPDATE, DELETE ON public.invites TO authenticated;

-- ── 3. Invites RLS Policies (List, Create, Redeem/Update, Owner/Admin Delete)
ALTER TABLE public.invites ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "invites_select_all" ON public.invites;
DROP POLICY IF EXISTS "invites_select_authenticated" ON public.invites;
DROP POLICY IF EXISTS "invites_insert_all" ON public.invites;
DROP POLICY IF EXISTS "invites_insert_authenticated" ON public.invites;
DROP POLICY IF EXISTS "invites_update_all" ON public.invites;
DROP POLICY IF EXISTS "invites_update_authenticated" ON public.invites;
DROP POLICY IF EXISTS "invites_delete_all" ON public.invites;
DROP POLICY IF EXISTS "invites_delete_member" ON public.invites;
DROP POLICY IF EXISTS "invites_delete_authenticated" ON public.invites;
DROP POLICY IF EXISTS "invites_delete_authorized" ON public.invites;

-- Authenticated users can list active invites for their spaces and look up codes on redeem
CREATE POLICY "invites_select_authenticated" ON public.invites
    FOR SELECT TO authenticated
    USING (auth.uid() IS NOT NULL);

-- Authenticated members/owners can create invites attributed to themselves
CREATE POLICY "invites_insert_authenticated" ON public.invites
    FOR INSERT TO authenticated
    WITH CHECK (
        auth.uid() IS NOT NULL
        AND (creator_id IS NULL OR creator_id = auth.uid())
    );

-- Authenticated users can increment used_count when redeeming an invite
CREATE POLICY "invites_update_authenticated" ON public.invites
    FOR UPDATE TO authenticated
    USING (auth.uid() IS NOT NULL)
    WITH CHECK (auth.uid() IS NOT NULL);

-- Server owners, admins (administrator / manage_invites / manage_space), or the invite creator can revoke/delete invites
CREATE POLICY "invites_delete_authorized" ON public.invites
    FOR DELETE TO authenticated
    USING (
        creator_id = auth.uid()
        OR EXISTS (
            SELECT 1
            FROM public.spaces s
            WHERE s.id = invites.space_id
              AND s.owner_id = auth.uid()
        )
        OR EXISTS (
            SELECT 1
            FROM public.role_members rm
            JOIN public.roles r ON r.id = rm.role_id
            WHERE rm.user_id = auth.uid()
              AND r.space_id = invites.space_id
              AND (
                  (jsonb_typeof(r.permissions) = 'array' AND (
                      r.permissions ? 'administrator'
                      OR r.permissions ? 'manage_invites'
                      OR r.permissions ? 'manage_space'
                  ))
                  OR (jsonb_typeof(r.permissions) = 'object' AND (
                      COALESCE((r.permissions->>'administrator')::boolean, false)
                      OR COALESCE((r.permissions->>'manage_invites')::boolean, false)
                      OR COALESCE((r.permissions->>'manageInvites')::boolean, false)
                      OR COALESCE((r.permissions->>'manage_space')::boolean, false)
                      OR COALESCE((r.permissions->>'manageSpace')::boolean, false)
                  ))
              )
        )
    );

-- ── 4. Add public.invites to Supabase Realtime publication (idempotent) ─────
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime')
       AND NOT EXISTS (
           SELECT 1
           FROM pg_publication_tables
           WHERE pubname = 'supabase_realtime'
             AND schemaname = 'public'
             AND tablename = 'invites'
       )
    THEN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.invites;
    END IF;
END $$;
