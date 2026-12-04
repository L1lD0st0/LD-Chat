-- ============================================================================
-- LD Chat — Automatic OpenMLS Group KeyPackage + Welcome + Commit Handshake
-- Migration: 20260824030000_mls_auto_handshake.sql
-- Idempotent: safe to re-run on existing databases.
-- ============================================================================

-- ── 1. Helper: check if caller is a member or owner of a channel ────────────
CREATE OR REPLACE FUNCTION public.is_channel_participant(p_channel_id uuid, p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
    SELECT EXISTS (
        SELECT 1
        FROM public.channels ch
        LEFT JOIN public.spaces s ON s.id = ch.space_id
        WHERE ch.id = p_channel_id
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

GRANT EXECUTE ON FUNCTION public.is_channel_participant(uuid, uuid) TO authenticated;

-- ── 2. OpenMLS Public KeyPackage Pool (public.mls_key_packages) ─────────────
-- Stores ONLY public TLS-serialized OpenMLS KeyPackages (RFC 9420).
-- Private HPKE init keys and Ed25519 signature keys NEVER leave the device.
CREATE TABLE IF NOT EXISTS public.mls_key_packages (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id     uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
    key_package text NOT NULL,
    consumed    boolean NOT NULL DEFAULT false,
    consumed_by uuid REFERENCES public.users (id) ON DELETE SET NULL,
    consumed_at timestamptz,
    created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_mls_key_packages_user_unused
    ON public.mls_key_packages (user_id, created_at ASC)
    WHERE consumed = false;

CREATE INDEX IF NOT EXISTS idx_mls_key_packages_user_created
    ON public.mls_key_packages (user_id, created_at DESC);

ALTER TABLE public.mls_key_packages ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "mls_kp_select_authenticated" ON public.mls_key_packages;
DROP POLICY IF EXISTS "mls_kp_insert_own" ON public.mls_key_packages;
DROP POLICY IF EXISTS "mls_kp_update_authenticated" ON public.mls_key_packages;
DROP POLICY IF EXISTS "mls_kp_delete_own" ON public.mls_key_packages;

CREATE POLICY "mls_kp_select_authenticated"
    ON public.mls_key_packages FOR SELECT TO authenticated
    USING (auth.uid() IS NOT NULL);

CREATE POLICY "mls_kp_insert_own"
    ON public.mls_key_packages FOR INSERT TO authenticated
    WITH CHECK (user_id = auth.uid());

CREATE POLICY "mls_kp_update_authenticated"
    ON public.mls_key_packages FOR UPDATE TO authenticated
    USING (auth.uid() IS NOT NULL)
    WITH CHECK (auth.uid() IS NOT NULL);

CREATE POLICY "mls_kp_delete_own"
    ON public.mls_key_packages FOR DELETE TO authenticated
    USING (user_id = auth.uid());

GRANT SELECT, INSERT, UPDATE, DELETE ON public.mls_key_packages TO authenticated;

-- Atomic KeyPackage claimer using FOR UPDATE SKIP LOCKED so concurrent group
-- members adding the same joining user never consume the same KeyPackage.
CREATE OR REPLACE FUNCTION public.claim_mls_key_package(p_user_id uuid)
RETURNS TABLE(id uuid, user_id uuid, key_package text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_caller uuid := auth.uid();
    v_row public.mls_key_packages%ROWTYPE;
BEGIN
    IF v_caller IS NULL THEN
        RAISE EXCEPTION 'Unauthenticated';
    END IF;

    SELECT kp.*
    INTO v_row
    FROM public.mls_key_packages kp
    WHERE kp.user_id = p_user_id
      AND kp.consumed = false
    ORDER BY kp.created_at ASC
    LIMIT 1
    FOR UPDATE SKIP LOCKED;

    IF NOT FOUND THEN
        RETURN;
    END IF;

    UPDATE public.mls_key_packages kp
    SET consumed = true,
        consumed_by = v_caller,
        consumed_at = now()
    WHERE kp.id = v_row.id;

    RETURN QUERY SELECT v_row.id, v_row.user_id, v_row.key_package;
END;
$$;

GRANT EXECUTE ON FUNCTION public.claim_mls_key_package(uuid) TO authenticated;

-- ── 3. Upgrade public.mls_welcomes (sender_id, key_package_id, epoch, encoding)
CREATE TABLE IF NOT EXISTS public.mls_welcomes (
    channel_id     uuid NOT NULL,
    user_id        uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
    envelope       text NOT NULL,
    created_at     timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (channel_id, user_id)
);

ALTER TABLE public.mls_welcomes
    ADD COLUMN IF NOT EXISTS sender_id uuid REFERENCES public.users (id) ON DELETE SET NULL;

ALTER TABLE public.mls_welcomes
    ADD COLUMN IF NOT EXISTS key_package_id uuid;

ALTER TABLE public.mls_welcomes
    ADD COLUMN IF NOT EXISTS epoch bigint NOT NULL DEFAULT 0;

ALTER TABLE public.mls_welcomes
    ADD COLUMN IF NOT EXISTS encoding text NOT NULL DEFAULT 'dh_v1';

CREATE INDEX IF NOT EXISTS idx_mls_welcomes_user
    ON public.mls_welcomes (user_id, created_at DESC);

ALTER TABLE public.mls_welcomes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "read own welcomes" ON public.mls_welcomes;
DROP POLICY IF EXISTS "owner inserts welcomes" ON public.mls_welcomes;
DROP POLICY IF EXISTS "mls_welcomes_select_member" ON public.mls_welcomes;
DROP POLICY IF EXISTS "mls_welcomes_insert_member" ON public.mls_welcomes;
DROP POLICY IF EXISTS "mls_welcomes_update_member" ON public.mls_welcomes;
DROP POLICY IF EXISTS "mls_welcomes_delete_member" ON public.mls_welcomes;

-- Recipient reads their own Welcomes; sender can verify/upsert their sent Welcomes.
CREATE POLICY "mls_welcomes_select_member"
    ON public.mls_welcomes FOR SELECT TO authenticated
    USING (
        user_id = auth.uid()
        OR sender_id = auth.uid()
        OR public.is_channel_participant(channel_id, auth.uid())
    );

-- Any existing participant (owner or already-joined MLS member) can deliver a Welcome.
CREATE POLICY "mls_welcomes_insert_member"
    ON public.mls_welcomes FOR INSERT TO authenticated
    WITH CHECK (
        auth.uid() IS NOT NULL
        AND (sender_id IS NULL OR sender_id = auth.uid())
        AND public.is_channel_participant(channel_id, auth.uid())
    );

-- Upsert support (ON CONFLICT (channel_id, user_id) DO UPDATE) requires UPDATE policy.
CREATE POLICY "mls_welcomes_update_member"
    ON public.mls_welcomes FOR UPDATE TO authenticated
    USING (
        user_id = auth.uid()
        OR sender_id = auth.uid()
        OR public.is_channel_participant(channel_id, auth.uid())
    )
    WITH CHECK (
        auth.uid() IS NOT NULL
        AND (sender_id IS NULL OR sender_id = auth.uid())
        AND public.is_channel_participant(channel_id, auth.uid())
    );

-- Recipient deletes Welcome once consumed; sender/owner may also clean up stale Welcomes.
CREATE POLICY "mls_welcomes_delete_member"
    ON public.mls_welcomes FOR DELETE TO authenticated
    USING (
        user_id = auth.uid()
        OR sender_id = auth.uid()
        OR public.is_channel_participant(channel_id, auth.uid())
    );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.mls_welcomes TO authenticated;

-- ── 4. Ordered OpenMLS Commits (public.mls_commits) ─────────────────────────
-- UNIQUE (channel_id, epoch) enforces strict linearizable epoch ordering:
-- if two members concurrently commit epoch N -> N+1, the second receives 409,
-- discards its speculative state, pulls the winning commit, and retries cleanly.
CREATE TABLE IF NOT EXISTS public.mls_commits (
    id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    channel_id  uuid NOT NULL REFERENCES public.channels (id) ON DELETE CASCADE,
    epoch       bigint NOT NULL,
    sender_id   uuid NOT NULL REFERENCES public.users (id) ON DELETE CASCADE,
    commit_data text NOT NULL,
    created_at  timestamptz NOT NULL DEFAULT now(),
    UNIQUE (channel_id, epoch)
);

CREATE INDEX IF NOT EXISTS idx_mls_commits_channel_epoch
    ON public.mls_commits (channel_id, epoch ASC);

ALTER TABLE public.mls_commits ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "mls_commits_select_participant" ON public.mls_commits;
DROP POLICY IF EXISTS "mls_commits_insert_participant" ON public.mls_commits;
DROP POLICY IF EXISTS "mls_commits_delete_owner" ON public.mls_commits;

CREATE POLICY "mls_commits_select_participant"
    ON public.mls_commits FOR SELECT TO authenticated
    USING (public.is_channel_participant(channel_id, auth.uid()));

CREATE POLICY "mls_commits_insert_participant"
    ON public.mls_commits FOR INSERT TO authenticated
    WITH CHECK (
        sender_id = auth.uid()
        AND public.is_channel_participant(channel_id, auth.uid())
    );

CREATE POLICY "mls_commits_delete_owner"
    ON public.mls_commits FOR DELETE TO authenticated
    USING (
        EXISTS (
            SELECT 1
            FROM public.channels ch
            JOIN public.spaces s ON s.id = ch.space_id
            WHERE ch.id = mls_commits.channel_id
              AND s.owner_id = auth.uid()
        )
    );

GRANT SELECT, INSERT, DELETE ON public.mls_commits TO authenticated;

-- ── 5. Ensure all existing non-category server channels have is_e2ee = true ─
UPDATE public.channels
SET is_e2ee = true
WHERE channel_type <> 'category'
  AND is_e2ee = false;

-- ── 6. Add MLS tables to Supabase Realtime publication (idempotent) ─────────
DO $$
DECLARE
    tbl text;
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        FOREACH tbl IN ARRAY ARRAY['mls_key_packages', 'mls_welcomes', 'mls_commits'] LOOP
            IF NOT EXISTS (
                SELECT 1
                FROM pg_publication_tables
                WHERE pubname = 'supabase_realtime'
                  AND schemaname = 'public'
                  AND tablename = tbl
            ) THEN
                EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
            END IF;
        END LOOP;
    END IF;
END $$;

-- Reload PostgREST schema cache so new tables and RPCs are immediately visible.
NOTIFY pgrst, 'reload schema';
