-- Cross-device read state watermarks (channel_read_states)
-- Each user owns strictly their own read watermarks (`user_id = auth.uid()`).

CREATE TABLE IF NOT EXISTS public.channel_read_states (
    user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    channel_id UUID NOT NULL REFERENCES public.channels(id) ON DELETE CASCADE,
    last_read_message_id UUID NULL,
    last_read_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (user_id, channel_id)
);

CREATE INDEX IF NOT EXISTS idx_channel_read_states_user
    ON public.channel_read_states (user_id, updated_at DESC);

ALTER TABLE public.channel_read_states ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS channel_read_states_select_own ON public.channel_read_states;
CREATE POLICY channel_read_states_select_own
    ON public.channel_read_states
    FOR SELECT
    TO authenticated
    USING (user_id = auth.uid());

DROP POLICY IF EXISTS channel_read_states_insert_own ON public.channel_read_states;
CREATE POLICY channel_read_states_insert_own
    ON public.channel_read_states
    FOR INSERT
    TO authenticated
    WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS channel_read_states_update_own ON public.channel_read_states;
CREATE POLICY channel_read_states_update_own
    ON public.channel_read_states
    FOR UPDATE
    TO authenticated
    USING (user_id = auth.uid())
    WITH CHECK (user_id = auth.uid());

DROP POLICY IF EXISTS channel_read_states_delete_own ON public.channel_read_states;
CREATE POLICY channel_read_states_delete_own
    ON public.channel_read_states
    FOR DELETE
    TO authenticated
    USING (user_id = auth.uid());
