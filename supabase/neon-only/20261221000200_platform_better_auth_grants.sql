-- Step 4.2's Neon-only step (docs/platform/neon-move-plan.md §8b.9 row 4.2;
-- Mark's answer of 11 Dec 2026 on schema public). The new stack only, local
-- and Neon: the runner applies it after 20261221000100_platform_better_auth;
-- the Supabase CLI never reads supabase/neon-only. Two things:
--
-- 1. Better Auth's login role, better_auth_login (made by the bootstrap,
--    packages/db/stack/bootstrap.sql; it does not exist on Supabase), gets
--    exactly its job: USAGE on schema better_auth and select, insert, update
--    and delete on its four tables (Better Auth needs no more: uuid ids, so
--    no sequence; it never creates or alters a table at run time); USAGE on
--    platform_private and EXECUTE on the three functions there
--    (link_user, disable_user, wipe_user), which no other role may call. No
--    function in platform_private is executable by PUBLIC, so the USAGE
--    reaches those three and nothing else. Nothing in public, platform or
--    extensions, no CREATE anywhere, no membership.
--
-- 2. PUBLIC loses USAGE on schema public. Every role used to reach public
--    through PUBLIC (and so the 35 functions there that PUBLIC may execute,
--    the ones anon calls), Better Auth's login role and Neon's `anonymous`
--    (a token with no role) included; Postgres has no way to refuse one role
--    what PUBLIC holds. Who loses it, and whether they need it:
--      anon, authenticated, service_role  hold USAGE by name already (the
--          baseline's grants, as on Supabase): unchanged. Restated below.
--      authenticator  the Data API's login role. Does not need it: PostgREST
--          reads its schema cache from the catalog and runs each request as
--          the token's role (`set role`), whose own USAGE then applies.
--          Proved locally (postgrest.stack.test.mts, types.stack.test.mts,
--          the apps' suites); Neon's own authenticator is a Neon proof item
--          (neon-move-plan.md §8b.9 row 4.2).
--      platform_server  does not need it: its 14 functions are in platform
--          and run as their owner with an empty search path
--          (price-writers.test.ts).
--      better_auth_login  does not need it: its search path is better_auth
--          (the bootstrap), its functions are in platform_private.
--      Neon's anonymous  must not have it: a token with no role.
--      the owner (postgres locally, the owner role on Neon), the migration
--          runner and any pg_cron job (none on the new stack; stage 7's
--          jobs run as the owner)  keep it: the owner owns schema public
--          (through pg_database_owner).
--      pg_read_all_data, pg_write_all_data, superusers  keep it by their
--          nature; nobody here is a member of them but superusers and, on
--          Neon, neon_superuser (the owner's group).
--    So no role gets an explicit grant it did not hold by name before.
--
-- The 14 price-writing revokes are the other Neon-only step
-- (20261220000100). Locks: no table's. GRANT and REVOKE update catalog rows
-- of the schemas, tables and functions named; the 3-second lock timeout
-- makes a wait for a concurrent change of one of them fail with nothing kept
-- (55P03), and the run can be sent again. No function is created or
-- replaced. It may run again: every grant and revoke is a no-op the second
-- time.

set local lock_timeout = '3s';

do $$
begin
  if not exists (select from pg_catalog.pg_roles where rolname = 'better_auth_login') then
    raise exception 'better_auth_login does not exist: run the bootstrap (packages/db/stack/bootstrap.sql) on this database''s cluster first';
  end if;
end
$$;

-- 1. Better Auth's login role.
grant usage on schema better_auth to better_auth_login;
grant select, insert, update, delete on table
  better_auth."user", better_auth."session", better_auth."account", better_auth."verification"
  to better_auth_login;
grant usage on schema platform_private to better_auth_login;
grant execute on function
  platform_private.link_user(uuid, text, text),
  platform_private.disable_user(uuid),
  platform_private.wipe_user(uuid)
  to better_auth_login;

-- 2. Schema public: PUBLIC's USAGE goes; the three API roles keep theirs by
-- name (already granted; restated so this file says who keeps it).
revoke usage on schema public from public;
grant usage on schema public to anon, authenticated, service_role;

-- End check: what better_auth_login may do, exactly, and schema public.
do $check$
declare
  v_bad text;
begin
  -- Rights on tables, views, sequences and columns it can reach (in a
  -- schema it may use): the four tables' rows, nothing else. (A right that
  -- PUBLIC holds in a schema it may not use reaches nothing: PostGIS's
  -- three tables in extensions, which only the API roles may use.)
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
    raise exception 'better-auth-grants: better_auth_login holds a right on %', v_bad;
  end if;

  if exists (
    select from pg_class c
    where c.relnamespace = 'better_auth'::regnamespace and c.relkind = 'r'
      and (not has_table_privilege('better_auth_login', c.oid, 'select, insert, update, delete')
        or has_table_privilege('better_auth_login', c.oid, 'truncate')
        or has_table_privilege('better_auth_login', c.oid, 'references')
        or has_table_privilege('better_auth_login', c.oid, 'trigger'))
  ) then
    raise exception 'better-auth-grants: better_auth_login''s rights on its tables are not exactly select, insert, update, delete';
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
    raise exception 'better-auth-grants: better_auth_login may use or create in %', v_bad;
  end if;

  -- Functions it can reach (a schema it may use): the three only.
  select string_agg(p.oid::regprocedure::text, ', ') into v_bad
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname not in ('pg_catalog', 'information_schema')
    and has_schema_privilege('better_auth_login', n.oid, 'usage')
    and has_function_privilege('better_auth_login', p.oid, 'execute')
    and p.oid not in ('platform_private.link_user(uuid, text, text)'::regprocedure,
                      'platform_private.disable_user(uuid)'::regprocedure,
                      'platform_private.wipe_user(uuid)'::regprocedure);
  if v_bad is not null then
    raise exception 'better-auth-grants: better_auth_login may execute %', v_bad;
  end if;

  -- The three are executable by better_auth_login and by no API role.
  select string_agg(p.proname || ' ' || ro.rolname, ', ') into v_bad
  from pg_proc p, pg_roles ro
  where p.oid in ('platform_private.link_user(uuid, text, text)'::regprocedure,
                  'platform_private.disable_user(uuid)'::regprocedure,
                  'platform_private.wipe_user(uuid)'::regprocedure)
    and ro.rolname in ('better_auth_login', 'anon', 'authenticated', 'service_role', 'platform_server')
    and has_function_privilege(ro.oid, p.oid, 'execute') <> (ro.rolname = 'better_auth_login');
  if v_bad is not null then
    raise exception 'better-auth-grants: wrong EXECUTE on %', v_bad;
  end if;

  -- No API role (Neon's anonymous where it exists) may use better_auth.
  select string_agg(ro.rolname, ', ') into v_bad
  from pg_roles ro
  where ro.rolname in ('anon', 'authenticated', 'service_role', 'platform_server', 'anonymous', 'authenticator')
    and (has_schema_privilege(ro.oid, 'better_auth', 'usage, create')
      or exists (select from pg_class c
                 where c.relnamespace = 'better_auth'::regnamespace
                   and has_table_privilege(ro.oid, c.oid, 'select, insert, update, delete, truncate, references, trigger')));
  if v_bad is not null then
    raise exception 'better-auth-grants: % may reach better_auth', v_bad;
  end if;

  -- No membership that passes rights either way. (On Neon the owner role
  -- made better_auth_login, and Postgres gives a role's maker an ADMIN-only
  -- membership, neither INHERIT nor SET: it passes no right.)
  if exists (
    select from pg_auth_members m
    join pg_roles a on a.oid = m.roleid join pg_roles b on b.oid = m.member
    where (m.inherit_option or m.set_option)
      and ((a.rolname = 'better_auth_login' and not b.rolsuper)
           or b.rolname = 'better_auth_login')
  ) then
    raise exception 'better-auth-grants: better_auth_login is in a role membership';
  end if;

  -- Schema public: PUBLIC holds nothing; the three API roles hold USAGE.
  if exists (
    select from pg_namespace n, aclexplode(n.nspacl) a
    where n.nspname = 'public' and a.grantee = 0
  ) then
    raise exception 'better-auth-grants: PUBLIC still holds a right on schema public';
  end if;
  if not (has_schema_privilege('anon', 'public', 'usage')
      and has_schema_privilege('authenticated', 'public', 'usage')
      and has_schema_privilege('service_role', 'public', 'usage')) then
    raise exception 'better-auth-grants: an API role lost USAGE on schema public';
  end if;
end
$check$;
