-- ============================================================================
-- LD Chat Migration: Server-Synced User Profile Gradient
-- Adds nullable `profile_gradient` column to `public.users` so each user's
-- chosen profile background gradient syncs across devices and is visible to all users.
-- ============================================================================

ALTER TABLE public.users ADD COLUMN IF NOT EXISTS profile_gradient TEXT DEFAULT NULL;
