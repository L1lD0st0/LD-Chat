-- Activity badge category discovery counts (games & artists).
-- Survives local `activity_tracks` LIMIT 20 pruning and syncs sparsely with
-- existing badge totals.

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS unique_games_count INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS unique_artists_count INTEGER NOT NULL DEFAULT 0;
