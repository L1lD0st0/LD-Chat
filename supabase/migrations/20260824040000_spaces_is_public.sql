-- Allow server creators to choose whether a space appears in public discovery
-- or stays invite-only. Existing spaces default to public for backwards compatibility.
ALTER TABLE public.spaces
    ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT true;

CREATE INDEX IF NOT EXISTS idx_spaces_is_public
    ON public.spaces (is_public);
