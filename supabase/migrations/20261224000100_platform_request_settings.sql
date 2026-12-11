-- Neon step 5.1: public.request_settings(), which reports what a call through
-- the Data API ran as (docs/platform/neon-move-plan.md, stage 5 build
-- outline, row 5.1). The factories' tests read it to prove each Neon-side
-- factory runs as its role with the right sub; 5.6's smoke checks read the
-- statement_timeout through it on live.
--
-- Where and how (Fable's design read F2; Mark's decision (a), 12 Dec 2026):
-- - In schema public, never platform: anon has no USAGE on platform or
--   platform_private, and must not get it.
-- - SECURITY DEFINER, so that it may call platform_private.app_role() and
--   app_uid() for anon too (neither is executable by anon). Both read the
--   request's claims (request.jwt.claims), which are the same inside a
--   definer function: it reports the caller's role and sub, never its owner.
--   current_user is the owner here, so it is not read.
-- - role_setting is current_setting('role'): the role the Data API set for
--   the request. A definer function does not change it (seen red first,
--   apps/platform/tests/db/request-settings.test.ts), so it reports the
--   caller's role too, read beside the claims' role.
-- - stable, search path ''.
-- - EXECUTE revoked from PUBLIC by name (and from the three API roles, which
--   Supabase's default privileges grant it to), then granted by name to
--   anon, authenticated and service_role. platform_server and
--   better_auth_login hold no USAGE on public (Mark's option A, step 4.2), so
--   they cannot call it (Q3, decided (a)); neither gets a grant here.
--
-- No table is locked or changed.

create function public.request_settings()
returns jsonb
language sql
stable
security definer
set search_path = ''
as $$
  select pg_catalog.jsonb_build_object(
    'role', platform_private.app_role(),
    'sub', platform_private.app_uid(),
    'statement_timeout', pg_catalog.current_setting('statement_timeout'),
    'role_setting', pg_catalog.current_setting('role')
  )
$$;

revoke all on function public.request_settings() from public, anon, authenticated, service_role;
grant execute on function public.request_settings() to anon, authenticated, service_role;
