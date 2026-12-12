-- Step 4.5's Neon-only step (docs/platform/neon-move-plan.md §8b.9 row 4.5;
-- carried from Fable's review of step 4.4). The new stack only, local and
-- Neon: the runner applies it after every earlier step; the Supabase CLI
-- never reads supabase/neon-only. It grants and revokes nothing: it is an
-- end check of Better Auth's login role, better_auth_login, tighter than the
-- earlier steps' (20261221000200, 20261222000200 and 20261223000200 are
-- merged history and are not edited). Four new checks, then 20261223000200's
-- whole check restated, so this file alone says what the role may do:
--
-- 1. The role's attributes are bootstrap.sql's: login, noinherit, and no
--    superuser, createrole, createdb, replication or bypassrls. (A
--    superuser would pass every privilege check below, so this runs first.)
--
-- 2. No pg_default_acl entry made by better_auth_login (ALTER DEFAULT
--    PRIVILEGES FOR ROLE better_auth_login) or naming it as a grantee: either
--    would hand out or receive rights on objects nobody has made yet, which
--    no check of today's objects sees.
--
-- 3. Schema better_auth holds exactly Better Auth's four tables, account,
--    session, user and verification, and no other relation (table, view,
--    materialized view, foreign table, sequence): a fifth fails, and so does
--    one of the four missing.
--
-- 4. Each of select, insert, update and delete is checked SEPARATELY on each
--    of the four. The earlier checks asked
--    has_table_privilege(role, table, 'select, insert, update, delete'),
--    which is true when ANY one is held, so a table with SELECT only passed.
--    And none of truncate, references (on the table or a column), trigger or
--    (Postgres 17 and later) maintain.
--
-- Its reach otherwise is as 20261223000200 left it: USAGE on better_auth and
-- platform_private; EXECUTE on five functions (link_user, disable_user,
-- wipe_user, user_disabled, sync_admin_role); CREATE in no schema and no
-- database; no membership; and schema public as 20261221000200 left it.
--
-- Locks: none taken (it only reads the catalog). The 3-second lock timeout
-- is set as in every step. It may run again.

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

do $check$
declare
  v_bad text;
  v_forbidden text[] := array['truncate', 'references', 'trigger'];
  v_five regprocedure[] := array[
    'platform_private.link_user(uuid, text, text)'::regprocedure,
    'platform_private.disable_user(uuid)'::regprocedure,
    'platform_private.wipe_user(uuid)'::regprocedure,
    'platform_private.user_disabled(uuid)'::regprocedure,
    'platform_private.sync_admin_role(uuid, boolean)'::regprocedure];
begin
  -- 1. Attributes, as bootstrap.sql creates the role.
  if exists (
    select from pg_roles
    where rolname = 'better_auth_login'
      and (not rolcanlogin or rolinherit or rolsuper or rolcreaterole
           or rolcreatedb or rolreplication or rolbypassrls)
  ) then
    raise exception 'better-auth-login-end-check: better_auth_login''s attributes are not bootstrap.sql''s (login noinherit nosuperuser nocreaterole nocreatedb noreplication nobypassrls)';
  end if;

  -- 2. Default privileges made by or naming the role.
  if exists (
    select from pg_default_acl d
    where d.defaclrole = 'better_auth_login'::regrole
       or exists (select from aclexplode(d.defaclacl) a
                  where a.grantee = 'better_auth_login'::regrole)
  ) then
    raise exception 'better-auth-login-end-check: default privileges made by or naming better_auth_login';
  end if;

  -- 3. Exactly the four relations in better_auth.
  select string_agg(c.relname, ', ' order by c.relname collate "C") into v_bad
  from pg_class c
  where c.relnamespace = 'better_auth'::regnamespace
    and c.relkind in ('r', 'p', 'v', 'm', 'f', 'S');
  if v_bad is distinct from 'account, session, user, verification'
     or exists (
       select from pg_class c
       where c.relnamespace = 'better_auth'::regnamespace
         and c.relname in ('account', 'session', 'user', 'verification')
         and c.relkind <> 'r'
     ) then
    raise exception 'better-auth-login-end-check: Better Auth''s tables are not exactly account, session, user, verification (found: %)',
      coalesce(v_bad, 'none');
  end if;

  -- 4. Each right on each table, separately; and none of the others.
  select string_agg(r.privilege || ' on better_auth.' || c.relname, ', '
                    order by r.privilege || ' on better_auth.' || c.relname collate "C") into v_bad
  from pg_class c,
       unnest(array['select', 'insert', 'update', 'delete']) as r(privilege)
  where c.relnamespace = 'better_auth'::regnamespace and c.relkind = 'r'
    and not has_table_privilege('better_auth_login', c.oid, r.privilege);
  if v_bad is not null then
    raise exception 'better-auth-login-end-check: better_auth_login lacks %', v_bad;
  end if;

  -- maintain exists from Postgres 17 (Neon's and the local stack's).
  if (case when current_setting('server_version_num') ~ '^[0-9]{1,9}$'
           then current_setting('server_version_num')::integer else 0 end) >= 170000 then
    v_forbidden := v_forbidden || 'maintain'::text;
  end if;
  select string_agg(r.privilege || ' on better_auth.' || c.relname, ', '
                    order by r.privilege || ' on better_auth.' || c.relname collate "C") into v_bad
  from pg_class c, unnest(v_forbidden) as r(privilege)
  where c.relnamespace = 'better_auth'::regnamespace and c.relkind = 'r'
    and (has_table_privilege('better_auth_login', c.oid, r.privilege)
      or (r.privilege = 'references'
          and has_any_column_privilege('better_auth_login', c.oid, 'references')));
  if v_bad is not null then
    raise exception 'better-auth-login-end-check: better_auth_login holds %', v_bad;
  end if;

  -- 20261223000200's check, restated.

  -- Rights on tables, views, sequences and columns it can reach, outside
  -- the four tables: none.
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
    raise exception 'better-auth-login-end-check: better_auth_login holds a right on %', v_bad;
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
    raise exception 'better-auth-login-end-check: better_auth_login may use or create in %', v_bad;
  end if;

  -- Databases: CREATE in none.
  select string_agg(d.datname, ', ' order by d.datname) into v_bad
  from pg_database d
  where d.datallowconn
    and has_database_privilege('better_auth_login', d.oid, 'create');
  if v_bad is not null then
    raise exception 'better-auth-login-end-check: better_auth_login may create in database %', v_bad;
  end if;

  -- Functions it can reach: the five only.
  select string_agg(p.oid::regprocedure::text, ', ') into v_bad
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname not in ('pg_catalog', 'information_schema')
    and has_schema_privilege('better_auth_login', n.oid, 'usage')
    and has_function_privilege('better_auth_login', p.oid, 'execute')
    and p.oid <> all (v_five);
  if v_bad is not null then
    raise exception 'better-auth-login-end-check: better_auth_login may execute %', v_bad;
  end if;

  -- Every grantee of the five is the owner or better_auth_login (PUBLIC
  -- included), and every grantee of link_session() is its owner.
  select string_agg(p.oid::regprocedure::text || ' to ' ||
           case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end, ', ') into v_bad
  from pg_proc p, aclexplode(p.proacl) a
  where p.oid = any (v_five)
    and a.grantee <> p.proowner
    and a.grantee <> 'better_auth_login'::regrole;
  if v_bad is not null then
    raise exception 'better-auth-login-end-check: % granted to someone other than its owner and better_auth_login', v_bad;
  end if;
  if exists (
    select from pg_proc p
    where p.oid = any (v_five || 'platform_private.link_session()'::regprocedure)
      and p.proacl is null
  ) then
    raise exception 'better-auth-login-end-check: a function keeps the default EXECUTE for PUBLIC (other than its owner)';
  end if;
  if exists (
    select from pg_proc p, aclexplode(p.proacl) a
    where p.oid = 'platform_private.link_session()'::regprocedure
      and a.grantee <> p.proowner
  ) then
    raise exception 'better-auth-login-end-check: link_session() granted to someone other than its owner';
  end if;

  -- Through a membership too: the five are executable by better_auth_login
  -- and by no API role nor Neon's anonymous (where it exists);
  -- link_session() by none of them.
  select string_agg(p.proname || ' ' || ro.rolname, ', ') into v_bad
  from pg_proc p, pg_roles ro
  where p.oid = any (v_five)
    and ro.rolname in ('better_auth_login', 'anon', 'authenticated', 'service_role',
                       'platform_server', 'anonymous')
    and has_function_privilege(ro.oid, p.oid, 'execute') <> (ro.rolname = 'better_auth_login');
  if v_bad is not null then
    raise exception 'better-auth-login-end-check: wrong EXECUTE on %', v_bad;
  end if;
  select string_agg(ro.rolname, ', ') into v_bad
  from pg_roles ro
  where ro.rolname in ('better_auth_login', 'anon', 'authenticated', 'service_role',
                       'platform_server', 'anonymous')
    and has_function_privilege(ro.oid, 'platform_private.link_session()'::regprocedure, 'execute');
  if v_bad is not null then
    raise exception 'better-auth-login-end-check: % may execute link_session()', v_bad;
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
    raise exception 'better-auth-login-end-check: better_auth_login is in a role membership';
  end if;

  -- Schema public: PUBLIC holds nothing; the three API roles hold USAGE;
  -- platform_server and Neon's anonymous hold none, by name or through a
  -- membership.
  if exists (
    select from pg_namespace n, aclexplode(n.nspacl) a
    where n.nspname = 'public' and a.grantee = 0
  ) then
    raise exception 'better-auth-login-end-check: PUBLIC holds a right on schema public';
  end if;
  if not (has_schema_privilege('anon', 'public', 'usage')
      and has_schema_privilege('authenticated', 'public', 'usage')
      and has_schema_privilege('service_role', 'public', 'usage')) then
    raise exception 'better-auth-login-end-check: an API role lost USAGE on schema public';
  end if;
  select string_agg(ro.rolname, ', ' order by ro.rolname) into v_bad
  from pg_roles ro
  where ro.rolname in ('platform_server', 'anonymous')
    and has_schema_privilege(ro.oid, 'public', 'usage');
  if v_bad is not null then
    raise exception 'better-auth-login-end-check: % may use schema public', v_bad;
  end if;
end
$check$;
