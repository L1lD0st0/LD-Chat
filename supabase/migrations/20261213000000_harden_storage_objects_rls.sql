-- ============================================================================
-- LD Chat Storage Bucket RLS Hardening (DRAFT — DO NOT APPLY BLINDLY)
-- Migration: 20261213000000_harden_storage_objects_rls.sql
--
-- PRE-FLIGHT CHECK (run on Supabase SQL Editor BEFORE applying):
--   SELECT bucket_id, COUNT(*) AS total, COUNT(owner) AS with_owner
--   FROM storage.objects
--   GROUP BY bucket_id;
--
-- Purpose:
--   1. Drops legacy permissive public/anon write policies on storage.objects
--      (`20260820163000_explicit_storage_bucket_policies.sql`).
--   2. Restricts INSERT / UPDATE / DELETE on avatars, banners, and files to
--      `authenticated` users, scoped to `owner = auth.uid()` on mutations.
--   3. Restricts `files` bucket SELECT (metadata/downloads via storage RLS)
--      to `authenticated` users instead of anonymous `public`/`anon`.
-- ============================================================================

-- 1. Ensure buckets exist with proper visibility
--    Note: Keep `avatars` and `banners` public-read if public URL rendering is used,
--    while locking `files` down to authenticated access.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES
    ('avatars', 'avatars', true, 10485760, ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif']),
    ('banners', 'banners', true, 15728640, ARRAY['image/jpeg', 'image/png', 'image/webp', 'image/gif']),
    ('files', 'files', false, 52428800, NULL)
ON CONFLICT (id) DO UPDATE SET
    public = EXCLUDED.public,
    file_size_limit = EXCLUDED.file_size_limit,
    allowed_mime_types = EXCLUDED.allowed_mime_types;

-- 2. Drop all legacy storage.objects policies created by earlier migrations
DROP POLICY IF EXISTS "Banners Public Read Access" ON storage.objects;
DROP POLICY IF EXISTS "Banners Upload Access" ON storage.objects;
DROP POLICY IF EXISTS "Banners Update Access" ON storage.objects;
DROP POLICY IF EXISTS "Banners Delete Access" ON storage.objects;

DROP POLICY IF EXISTS "Avatars Public Read Access" ON storage.objects;
DROP POLICY IF EXISTS "Avatars Upload Access" ON storage.objects;
DROP POLICY IF EXISTS "Avatars Update Access" ON storage.objects;
DROP POLICY IF EXISTS "Avatars Delete Access" ON storage.objects;

DROP POLICY IF EXISTS "Files Public Read Access" ON storage.objects;
DROP POLICY IF EXISTS "Files Upload Access" ON storage.objects;
DROP POLICY IF EXISTS "Files Update Access" ON storage.objects;
DROP POLICY IF EXISTS "Files Delete Access" ON storage.objects;

-- 3. BANNERS: public read, authenticated insert, owner-only update/delete
CREATE POLICY "banners_select_public" ON storage.objects
    FOR SELECT TO anon, authenticated
    USING (bucket_id = 'banners');

CREATE POLICY "banners_insert_auth" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'banners' AND (owner IS NULL OR owner = auth.uid()));

CREATE POLICY "banners_update_owner" ON storage.objects
    FOR UPDATE TO authenticated
    USING (bucket_id = 'banners' AND owner = auth.uid())
    WITH CHECK (bucket_id = 'banners' AND owner = auth.uid());

CREATE POLICY "banners_delete_owner" ON storage.objects
    FOR DELETE TO authenticated
    USING (bucket_id = 'banners' AND owner = auth.uid());

-- 4. AVATARS: public read, authenticated insert, owner-only update/delete
CREATE POLICY "avatars_select_public" ON storage.objects
    FOR SELECT TO anon, authenticated
    USING (bucket_id = 'avatars');

CREATE POLICY "avatars_insert_auth" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'avatars' AND (owner IS NULL OR owner = auth.uid()));

CREATE POLICY "avatars_update_owner" ON storage.objects
    FOR UPDATE TO authenticated
    USING (bucket_id = 'avatars' AND owner = auth.uid())
    WITH CHECK (bucket_id = 'avatars' AND owner = auth.uid());

CREATE POLICY "avatars_delete_owner" ON storage.objects
    FOR DELETE TO authenticated
    USING (bucket_id = 'avatars' AND owner = auth.uid());

-- 5. FILES (E2EE attachments): authenticated read/insert, owner-only update/delete
CREATE POLICY "files_select_auth" ON storage.objects
    FOR SELECT TO authenticated
    USING (bucket_id = 'files');

CREATE POLICY "files_insert_auth" ON storage.objects
    FOR INSERT TO authenticated
    WITH CHECK (bucket_id = 'files' AND (owner IS NULL OR owner = auth.uid()));

CREATE POLICY "files_update_owner" ON storage.objects
    FOR UPDATE TO authenticated
    USING (bucket_id = 'files' AND owner = auth.uid())
    WITH CHECK (bucket_id = 'files' AND owner = auth.uid());

CREATE POLICY "files_delete_owner" ON storage.objects
    FOR DELETE TO authenticated
    USING (bucket_id = 'files' AND owner = auth.uid());
