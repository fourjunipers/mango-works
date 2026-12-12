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
-- - stable, search path '', lock_timeout 6s (every function sets it, even
--   one that locks nothing).
-- - EXECUTE revoked from PUBLIC by name (and from the three API roles, which
--   Supabase's default privileges grant it to), then granted by name to
--   anon, authenticated and service_role. platform_server and
--   better_auth_login hold no USAGE on public (Mark's option A, step 4.2), so
--   they cannot call it (Q3, decided (a)); neither gets a grant here.
--
-- No table is locked or changed. The end check below refuses the migration
-- unless the function is as described and its grantees are exactly the owner,
-- anon, authenticated and service_role.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

create function public.request_settings()
returns jsonb
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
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

-- End check: security definer, stable, exactly search_path "" and
-- lock_timeout 6s, an ACL, and grantees exactly the owner, anon,
-- authenticated and service_role (no PUBLIC, grantee 0; no platform_server,
-- no better_auth_login, nobody else).
do $check$
begin
  if not exists (
    select from pg_proc p
    where p.oid = 'public.request_settings()'::regprocedure
      and p.prosecdef
      and p.provolatile = 's'
      and p.proconfig is not null
      and (select array_agg(c order by c) from unnest(p.proconfig) c)
        = array['lock_timeout=6s', 'search_path=""']
      and p.proacl is not null
      and (select array_agg(distinct a.grantee order by a.grantee)
           from aclexplode(p.proacl) a)
        = (select array_agg(distinct r order by r)
           from unnest(array[p.proowner, 'anon'::regrole::oid,
                             'authenticated'::regrole::oid,
                             'service_role'::regrole::oid]) r)
  ) then
    raise exception 'request_settings: not definer, not stable, not pinned, or executable by someone other than its owner, anon, authenticated and service_role';
  end if;
end
$check$;
