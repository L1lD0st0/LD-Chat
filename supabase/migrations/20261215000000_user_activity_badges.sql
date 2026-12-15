-- ============================================================================
-- LD Chat Migration: Game & Music Activity Badges
-- Adds persistent total_game_seconds, total_music_seconds and
-- show_activity_badges visibility flag to public.users.
-- ============================================================================

ALTER TABLE public.users ADD COLUMN IF NOT EXISTS total_game_seconds BIGINT NOT NULL DEFAULT 0;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS total_music_seconds BIGINT NOT NULL DEFAULT 0;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS show_activity_badges BOOLEAN NOT NULL DEFAULT true;
