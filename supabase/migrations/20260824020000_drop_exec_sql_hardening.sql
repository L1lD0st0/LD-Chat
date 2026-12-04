-- Hardening migration: remove arbitrary SQL execution RPC (public.exec_sql)
-- Drops all overloads of public.exec_sql idempotently and reloads PostgREST schema cache.

DROP FUNCTION IF EXISTS public.exec_sql(text);

DO $$
DECLARE
    r record;
BEGIN
    FOR r IN
        SELECT p.oid::regprocedure AS sig
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname = 'exec_sql'
    LOOP
        EXECUTE format('DROP FUNCTION IF EXISTS %s;', r.sig);
    END LOOP;
END
$$;

NOTIFY pgrst, 'reload schema';
