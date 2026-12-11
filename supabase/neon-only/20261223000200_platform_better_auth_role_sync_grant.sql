-- Step 4.4's Neon-only step (docs/platform/neon-move-plan.md §8b.9 row 4.4;
-- Mark, 12 Dec 2026). The new stack only, local and Neon: the runner applies
-- it after 20261223000100_platform_better_auth_role_sync; the Supabase CLI
-- never reads supabase/neon-only. Two things:
--
-- 1. Better Auth's login role, better_auth_login, gets EXECUTE on
--    platform_private.sync_admin_role(uuid, boolean): Moto Mangos'
--    session-create after-hook sets the user's admin role through it (admin
--    only when the app says the email is in ADMIN_EMAILS and Better Auth's
--    own row says it is verified). That is one new power: setting a user's
--    admin role within that rule. The role already controls Better Auth's
--    user rows (it could mark an address verified), requireAdmin() trusts
--    ADMIN_EMAILS on every request, not the role, and public.is_admin() is
--    read only by Storage policies, which the new stack does not have.
--    Its reach is now exactly: USAGE on better_auth and platform_private;
--    select, insert, update and delete on Better Auth's four tables; EXECUTE
--    on five functions (link_user, disable_user, wipe_user, user_disabled,
--    sync_admin_role); CREATE in no schema and no database; no membership.
--    The end check restates all of it.
--
-- 2. Three gaps in the earlier steps' end checks, closed here (fix 3e,
--    carried from step 4.3; 20261222000100 and 20261222000200 are merged
--    history and are not edited):
--    a. 20261222000200 checked Neon's anonymous against link_session() only;
--       here anonymous (where it exists) and PUBLIC are checked against all
--       five functions too.
--    b. Its reach check looked at schemas, relations and functions but not
--       at the database: CREATE on a database (which lets a role make a
--       schema of its own) is refused here, on every database that takes
--       connections.
--    c. 20261222000100's end check refused PUBLIC and three named roles on
--       link_session() and user_disabled(); here every grantee of
--       link_session() must be its owner, and every grantee of the five
--       must be the owner or better_auth_login, whatever the role's name.
--
-- Locks: no table's. GRANT updates the function's catalog row; the 3-second
-- lock timeout makes a wait for a concurrent change of it fail with nothing
-- kept (55P03), and the run can be sent again. It may run again: the grant is
-- a no-op the second time.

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

grant execute on function platform_private.sync_admin_role(uuid, boolean) to better_auth_login;

-- End check: better_auth_login's whole reach, and who may run the functions.
do $check$
declare
  v_bad text;
  v_five regprocedure[] := array[
    'platform_private.link_user(uuid, text, text)'::regprocedure,
    'platform_private.disable_user(uuid)'::regprocedure,
    'platform_private.wipe_user(uuid)'::regprocedure,
    'platform_private.user_disabled(uuid)'::regprocedure,
    'platform_private.sync_admin_role(uuid, boolean)'::regprocedure];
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
    raise exception 'better-auth-role-sync: better_auth_login holds a right on %', v_bad;
  end if;

  if exists (
    select from pg_class c
    where c.relnamespace = 'better_auth'::regnamespace and c.relkind = 'r'
      and (not has_table_privilege('better_auth_login', c.oid, 'select, insert, update, delete')
        or has_table_privilege('better_auth_login', c.oid, 'truncate')
        or has_table_privilege('better_auth_login', c.oid, 'references')
        or has_table_privilege('better_auth_login', c.oid, 'trigger'))
  ) then
    raise exception 'better-auth-role-sync: better_auth_login''s rights on its tables are not exactly select, insert, update, delete';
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
    raise exception 'better-auth-role-sync: better_auth_login may use or create in %', v_bad;
  end if;

  -- (3e b) Databases: CREATE in none (CONNECT and TEMPORARY, which every
  -- role holds through PUBLIC by default, are not reach into our schemas).
  select string_agg(d.datname, ', ' order by d.datname) into v_bad
  from pg_database d
  where d.datallowconn
    and has_database_privilege('better_auth_login', d.oid, 'create');
  if v_bad is not null then
    raise exception 'better-auth-role-sync: better_auth_login may create in database %', v_bad;
  end if;

  -- Functions it can reach: the five only.
  select string_agg(p.oid::regprocedure::text, ', ') into v_bad
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname not in ('pg_catalog', 'information_schema')
    and has_schema_privilege('better_auth_login', n.oid, 'usage')
    and has_function_privilege('better_auth_login', p.oid, 'execute')
    and p.oid <> all (v_five);
  if v_bad is not null then
    raise exception 'better-auth-role-sync: better_auth_login may execute %', v_bad;
  end if;

  -- (3e c) Every grantee of the five is the owner or better_auth_login
  -- (PUBLIC, grantee 0, included), and every grantee of link_session() is
  -- its owner: whatever the role is called.
  select string_agg(p.oid::regprocedure::text || ' to ' ||
           case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end, ', ') into v_bad
  from pg_proc p, aclexplode(p.proacl) a
  where p.oid = any (v_five)
    and a.grantee <> p.proowner
    and a.grantee <> 'better_auth_login'::regrole;
  if v_bad is not null then
    raise exception 'better-auth-role-sync: % granted to someone other than its owner and better_auth_login', v_bad;
  end if;
  if exists (
    select from pg_proc p
    where p.oid = any (v_five || 'platform_private.link_session()'::regprocedure)
      and p.proacl is null
  ) then
    raise exception 'better-auth-role-sync: a function keeps the default EXECUTE for PUBLIC (other than its owner)';
  end if;
  if exists (
    select from pg_proc p, aclexplode(p.proacl) a
    where p.oid = 'platform_private.link_session()'::regprocedure
      and a.grantee <> p.proowner
  ) then
    raise exception 'better-auth-role-sync: link_session() granted to someone other than its owner';
  end if;

  -- (3e a) Through a membership too: the five are executable by
  -- better_auth_login and by no API role nor Neon's anonymous (where it
  -- exists); link_session() by none of them.
  select string_agg(p.proname || ' ' || ro.rolname, ', ') into v_bad
  from pg_proc p, pg_roles ro
  where p.oid = any (v_five)
    and ro.rolname in ('better_auth_login', 'anon', 'authenticated', 'service_role',
                       'platform_server', 'anonymous')
    and has_function_privilege(ro.oid, p.oid, 'execute') <> (ro.rolname = 'better_auth_login');
  if v_bad is not null then
    raise exception 'better-auth-role-sync: wrong EXECUTE on %', v_bad;
  end if;
  select string_agg(ro.rolname, ', ') into v_bad
  from pg_roles ro
  where ro.rolname in ('better_auth_login', 'anon', 'authenticated', 'service_role',
                       'platform_server', 'anonymous')
    and has_function_privilege(ro.oid, 'platform_private.link_session()'::regprocedure, 'execute');
  if v_bad is not null then
    raise exception 'better-auth-role-sync: % may execute link_session()', v_bad;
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
    raise exception 'better-auth-role-sync: better_auth_login is in a role membership';
  end if;

  -- Schema public, as 20261222000200 left it: PUBLIC holds nothing; the three
  -- API roles hold USAGE; platform_server and Neon's anonymous hold none, by
  -- name or through a membership.
  if exists (
    select from pg_namespace n, aclexplode(n.nspacl) a
    where n.nspname = 'public' and a.grantee = 0
  ) then
    raise exception 'better-auth-role-sync: PUBLIC holds a right on schema public';
  end if;
  if not (has_schema_privilege('anon', 'public', 'usage')
      and has_schema_privilege('authenticated', 'public', 'usage')
      and has_schema_privilege('service_role', 'public', 'usage')) then
    raise exception 'better-auth-role-sync: an API role lost USAGE on schema public';
  end if;
  select string_agg(ro.rolname, ', ' order by ro.rolname) into v_bad
  from pg_roles ro
  where ro.rolname in ('platform_server', 'anonymous')
    and has_schema_privilege(ro.oid, 'public', 'usage');
  if v_bad is not null then
    raise exception 'better-auth-role-sync: % may use schema public', v_bad;
  end if;
end
$check$;
