-- ============================================================================
-- veilanon Migration: Friend Requests Lookup, RLS & Realtime Stability Fix
-- Idempotent migration that ensures:
--   1. public.users profile columns exist and are nullable (prevents 400 upsert failures)
--   2. auth.users -> public.users trigger & backfill so every registered account is findable
--   3. Clean RLS policies & grants for users, devices, and friendships
--   4. REPLICA IDENTITY FULL + supabase_realtime publication for live INSERT/UPDATE/DELETE
--   5. Lookup indexes on users(lower(display_name)) and friendships(user_id, friend_id)
-- ============================================================================

-- ── 1. Ensure users profile columns exist and allow NULL ────────────────────
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS banner_hash text;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS bio text;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS custom_status text;
ALTER TABLE public.users ALTER COLUMN avatar_hash DROP NOT NULL;
ALTER TABLE public.users ALTER COLUMN banner_hash DROP NOT NULL;

-- ── 2. Lookup & friendship graph indexes ────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_users_display_name_lower
    ON public.users (lower(display_name));
CREATE INDEX IF NOT EXISTS idx_friendships_user_id
    ON public.friendships (user_id);
CREATE INDEX IF NOT EXISTS idx_friendships_friend_id
    ON public.friendships (friend_id);

-- ── 3. Robust auth.users -> public.users trigger + backfill missing rows ────
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    derived_username text;
    derived_display  text;
BEGIN
    derived_username := NULLIF(trim(COALESCE(
        new.raw_user_meta_data ->> 'username',
        split_part(COALESCE(new.email, ''), '@', 1)
    )), '');
    IF derived_username IS NULL THEN
        derived_username := 'user_' || left(new.id::text, 8);
    END IF;

    derived_display := NULLIF(trim(COALESCE(
        new.raw_user_meta_data ->> 'display_name',
        derived_username
    )), '');

    INSERT INTO public.users (id, username, display_name, created_at)
    VALUES (new.id, lower(derived_username), COALESCE(derived_display, lower(derived_username)), now())
    ON CONFLICT (id) DO UPDATE SET
        username = CASE
            WHEN public.users.username IS NULL
              OR public.users.username = ''
              OR public.users.username LIKE 'user\_%' ESCAPE '\'
            THEN EXCLUDED.username
            ELSE public.users.username
        END,
        display_name = CASE
            WHEN public.users.display_name IS NULL OR public.users.display_name = ''
            THEN EXCLUDED.display_name
            ELSE public.users.display_name
        END;

    RETURN new;
EXCEPTION WHEN unique_violation THEN
    -- Username collision: keep row guaranteed with deterministic suffix so signup never fails
    INSERT INTO public.users (id, username, display_name, created_at)
    VALUES (new.id, lower(derived_username) || '_' || left(new.id::text, 4), COALESCE(derived_display, lower(derived_username)), now())
    ON CONFLICT (id) DO NOTHING;
    RETURN new;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
    AFTER INSERT ON auth.users
    FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- Backfill any previously registered auth.users accounts whose public.users row
-- was missing due to earlier failed profile upserts.
INSERT INTO public.users (id, username, display_name, created_at)
SELECT
    au.id,
    lower(COALESCE(
        NULLIF(trim(au.raw_user_meta_data ->> 'username'), ''),
        NULLIF(trim(split_part(COALESCE(au.email, ''), '@', 1)), ''),
        'user_' || left(au.id::text, 8)
    )),
    COALESCE(
        NULLIF(trim(au.raw_user_meta_data ->> 'display_name'), ''),
        NULLIF(trim(au.raw_user_meta_data ->> 'username'), ''),
        NULLIF(trim(split_part(COALESCE(au.email, ''), '@', 1)), ''),
        'user_' || left(au.id::text, 8)
    ),
    COALESCE(au.created_at, now())
FROM auth.users au
WHERE NOT EXISTS (SELECT 1 FROM public.users u WHERE u.id = au.id)
ON CONFLICT DO NOTHING;

-- ── 4. Grants & RLS policies for users, devices, and friendships ────────────
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;
GRANT SELECT ON public.users TO anon, authenticated, service_role;
GRANT INSERT, UPDATE ON public.users TO authenticated, service_role;
GRANT SELECT ON public.devices TO anon, authenticated, service_role;
GRANT INSERT, UPDATE, DELETE ON public.devices TO authenticated, service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.friendships TO authenticated, service_role;

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "users_select_public" ON public.users;
DROP POLICY IF EXISTS "users_select_authenticated" ON public.users;
DROP POLICY IF EXISTS "users_select_all" ON public.users;
DROP POLICY IF EXISTS "users_insert_own" ON public.users;
DROP POLICY IF EXISTS "users_update_own" ON public.users;

CREATE POLICY "users_select_public" ON public.users
    FOR SELECT TO anon, authenticated
    USING (true);
CREATE POLICY "users_insert_own" ON public.users
    FOR INSERT TO authenticated
    WITH CHECK (id = auth.uid());
CREATE POLICY "users_update_own" ON public.users
    FOR UPDATE TO authenticated
    USING (id = auth.uid())
    WITH CHECK (id = auth.uid());

ALTER TABLE public.friendships ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "friendships_select_own" ON public.friendships;
DROP POLICY IF EXISTS "friendships_select_all" ON public.friendships;
DROP POLICY IF EXISTS "friendships_select_authenticated" ON public.friendships;
DROP POLICY IF EXISTS "friendships_insert_all" ON public.friendships;
DROP POLICY IF EXISTS "friendships_insert_own" ON public.friendships;
DROP POLICY IF EXISTS "friendships_update_all" ON public.friendships;
DROP POLICY IF EXISTS "friendships_update_own" ON public.friendships;
DROP POLICY IF EXISTS "friendships_delete_all" ON public.friendships;
DROP POLICY IF EXISTS "friendships_delete_own" ON public.friendships;

CREATE POLICY "friendships_select_authenticated" ON public.friendships
    FOR SELECT TO authenticated
    USING (auth.uid() = user_id OR auth.uid() = friend_id);

CREATE POLICY "friendships_insert_own" ON public.friendships
    FOR INSERT TO authenticated
    WITH CHECK (auth.uid() = user_id);

CREATE POLICY "friendships_update_own" ON public.friendships
    FOR UPDATE TO authenticated
    USING (auth.uid() = user_id OR auth.uid() = friend_id)
    WITH CHECK (auth.uid() = user_id OR auth.uid() = friend_id);

CREATE POLICY "friendships_delete_own" ON public.friendships
    FOR DELETE TO authenticated
    USING (auth.uid() = user_id OR auth.uid() = friend_id);

-- ── 5. Realtime REPLICA IDENTITY FULL + publication membership ──────────────
ALTER TABLE public.friendships REPLICA IDENTITY FULL;
ALTER TABLE public.users REPLICA IDENTITY FULL;

DO $$
BEGIN
    BEGIN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.friendships;
    EXCEPTION WHEN duplicate_object THEN
        NULL;
    END;
    BEGIN
        ALTER PUBLICATION supabase_realtime ADD TABLE public.users;
    EXCEPTION WHEN duplicate_object THEN
        NULL;
    END;
END $$;
