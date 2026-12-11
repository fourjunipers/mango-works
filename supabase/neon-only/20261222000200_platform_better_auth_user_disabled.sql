-- Step 4.3's Neon-only step (docs/platform/neon-move-plan.md §8b.9 row 4.3;
-- Mark, 11 Dec 2026). The new stack only, local and Neon: the runner applies
-- it after 20261222000100_platform_better_auth_session_link; the Supabase CLI
-- never reads supabase/neon-only. Two things:
--
-- 1. Better Auth's login role, better_auth_login, gets EXECUTE on
--    platform_private.user_disabled(uuid): the session-create hook's
--    read-only check (a disabled user gets a clean 403; the trigger
--    link_session() is the guard and needs no grant). Its reach is now
--    exactly: USAGE on better_auth and platform_private, select, insert,
--    update and delete on Better Auth's four tables, EXECUTE on four
--    functions (link_user, disable_user, wipe_user, user_disabled), CREATE
--    nowhere, no membership. The end check restates all of it.
--
-- 2. Fable's N1 on PR 178: the end check also refuses USAGE on schema public
--    held, by name or through a membership, by platform_server or Neon's
--    anonymous (where it exists), beside 20261221000200's check that PUBLIC
--    holds none. Neither needs it (20261221000200 says why), and either
--    holding it would reopen what that step closed. Nothing is revoked
--    here: neither holds it.
--
-- 20261221000200 is merged history and is not edited. Locks: no table's.
-- GRANT updates the function's catalog row; the 3-second lock timeout makes
-- a wait for a concurrent change of it fail with nothing kept (55P03), and
-- the run can be sent again. It may run again: the grant is a no-op the
-- second time.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

do $$
begin
  if not exists (select from pg_catalog.pg_roles where rolname = 'better_auth_login') then
    raise exception 'better_auth_login does not exist: run the bootstrap (packages/db/stack/bootstrap.sql) on this database''s cluster first';
  end if;
end
$$;

grant execute on function platform_private.user_disabled(uuid) to better_auth_login;

-- End check: better_auth_login's whole reach, and schema public.
do $check$
declare
  v_bad text;
begin
  -- Rights on tables, views, sequences and columns it can reach: the four
  -- tables' rows, nothing else.
  select string_agg(n.nspname || '.' || c.relname, ', ' order by n.nspname, c.relname) into v_bad
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname not in ('pg_catalog', 'information_schema')
    and n.nspname not like 'pg_toast%' and n.nspname not like 'pg_temp%'
    and has_schema_privilege('better_auth_login', n.oid, 'usage')
    and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
    and not (n.nspname = 'better_auth' and c.relkind = 'r')
    and (case when c.relkind = 'S'
           then has_sequence_privilege('better_auth_login', c.oid, 'usage, select, update')
           else has_table_privilege('better_auth_login', c.oid,
                  'select, insert, update, delete, truncate, references, trigger')
             or has_any_column_privilege('better_auth_login', c.oid,
                  'select, insert, update, references')
         end);
  if v_bad is not null then
    raise exception 'better-auth-user-disabled: better_auth_login holds a right on %', v_bad;
  end if;

  if exists (
    select from pg_class c
    where c.relnamespace = 'better_auth'::regnamespace and c.relkind = 'r'
      and (not has_table_privilege('better_auth_login', c.oid, 'select, insert, update, delete')
        or has_table_privilege('better_auth_login', c.oid, 'truncate')
        or has_table_privilege('better_auth_login', c.oid, 'references')
        or has_table_privilege('better_auth_login', c.oid, 'trigger'))
  ) then
    raise exception 'better-auth-user-disabled: better_auth_login''s rights on its tables are not exactly select, insert, update, delete';
  end if;

  -- Schemas: USAGE on better_auth and platform_private only, CREATE nowhere.
  select string_agg(n.nspname, ', ' order by n.nspname) into v_bad
  from pg_namespace n
  where n.nspname not in ('pg_catalog', 'information_schema')
    and n.nspname not like 'pg_toast%' and n.nspname not like 'pg_temp%'
    and (has_schema_privilege('better_auth_login', n.oid, 'create')
      or (has_schema_privilege('better_auth_login', n.oid, 'usage')
          and n.nspname not in ('better_auth', 'platform_private')));
  if v_bad is not null then
    raise exception 'better-auth-user-disabled: better_auth_login may use or create in %', v_bad;
  end if;

  -- Functions it can reach: the four only.
  select string_agg(p.oid::regprocedure::text, ', ') into v_bad
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname not in ('pg_catalog', 'information_schema')
    and has_schema_privilege('better_auth_login', n.oid, 'usage')
    and has_function_privilege('better_auth_login', p.oid, 'execute')
    and p.oid not in ('platform_private.link_user(uuid, text, text)'::regprocedure,
                      'platform_private.disable_user(uuid)'::regprocedure,
                      'platform_private.wipe_user(uuid)'::regprocedure,
                      'platform_private.user_disabled(uuid)'::regprocedure);
  if v_bad is not null then
    raise exception 'better-auth-user-disabled: better_auth_login may execute %', v_bad;
  end if;

  -- The four are executable by better_auth_login and by no API role; the
  -- trigger function by none of them.
  select string_agg(p.proname || ' ' || ro.rolname, ', ') into v_bad
  from pg_proc p, pg_roles ro
  where p.oid in ('platform_private.link_user(uuid, text, text)'::regprocedure,
                  'platform_private.disable_user(uuid)'::regprocedure,
                  'platform_private.wipe_user(uuid)'::regprocedure,
                  'platform_private.user_disabled(uuid)'::regprocedure)
    and ro.rolname in ('better_auth_login', 'anon', 'authenticated', 'service_role', 'platform_server')
    and has_function_privilege(ro.oid, p.oid, 'execute') <> (ro.rolname = 'better_auth_login');
  if v_bad is not null then
    raise exception 'better-auth-user-disabled: wrong EXECUTE on %', v_bad;
  end if;
  select string_agg(ro.rolname, ', ') into v_bad
  from pg_roles ro
  where ro.rolname in ('better_auth_login', 'anon', 'authenticated', 'service_role', 'platform_server', 'anonymous')
    and has_function_privilege(ro.oid, 'platform_private.link_session()'::regprocedure, 'execute');
  if v_bad is not null then
    raise exception 'better-auth-user-disabled: % may execute link_session()', v_bad;
  end if;

  -- No membership that passes rights either way (an ADMIN-only one, which
  -- Neon gives the role's maker, passes none).
  if exists (
    select from pg_auth_members m
    join pg_roles a on a.oid = m.roleid join pg_roles b on b.oid = m.member
    where (m.inherit_option or m.set_option)
      and ((a.rolname = 'better_auth_login' and not b.rolsuper)
           or b.rolname = 'better_auth_login')
  ) then
    raise exception 'better-auth-user-disabled: better_auth_login is in a role membership';
  end if;

  -- Schema public: PUBLIC holds nothing (20261221000200); the three API
  -- roles hold USAGE; platform_server and Neon's anonymous hold none, by
  -- name or through a membership (has_schema_privilege sees both).
  if exists (
    select from pg_namespace n, aclexplode(n.nspacl) a
    where n.nspname = 'public' and a.grantee = 0
  ) then
    raise exception 'better-auth-user-disabled: PUBLIC holds a right on schema public';
  end if;
  if not (has_schema_privilege('anon', 'public', 'usage')
      and has_schema_privilege('authenticated', 'public', 'usage')
      and has_schema_privilege('service_role', 'public', 'usage')) then
    raise exception 'better-auth-user-disabled: an API role lost USAGE on schema public';
  end if;
  select string_agg(ro.rolname, ', ' order by ro.rolname) into v_bad
  from pg_roles ro
  where ro.rolname in ('platform_server', 'anonymous')
    and has_schema_privilege(ro.oid, 'public', 'usage');
  if v_bad is not null then
    raise exception 'better-auth-user-disabled: % may use schema public', v_bad;
  end if;
end
$check$;
