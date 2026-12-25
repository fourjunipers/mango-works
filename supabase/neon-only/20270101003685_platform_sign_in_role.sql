-- What Better Auth's login role may call. The new stack only, local and Neon;
-- the Supabase CLI never reads this folder.
--
-- better_auth_login signs people in: it links a user (link_user()), asks
-- whether one is disabled (user_disabled()), keeps Moto Mangos' admin role in
-- step (sync_admin_role()) and counts the tries (take_sign_in_try()). Locking, unlocking and wiping a person
-- (disable_user(), enable_user(), wipe_user()) are for the database's owner:
-- the removal script (packages/db/users/remove-user.mts) and the SQL editor
-- connect as the owner. disable_user() was made again by 20270101003670, with
-- no grant; wipe_user()'s goes here.
--
-- The end check is the role's whole reach, in this one file, as
-- 20261225000200 has it but for the functions. That step and the ones before
-- it (20261221000200, 20261222000200, 20261223000200) are applied and stay as
-- they are; run again by hand they fail, because they expect the two rights
-- that are gone: run this file instead.
--
-- Locks: no table's. It updates two functions' catalog rows; the 3-second
-- lock timeout makes a wait fail with nothing kept (55P03). It may run again.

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

revoke execute on function platform_private.wipe_user(uuid) from better_auth_login;
grant execute on function platform_private.take_sign_in_try(text, text, text) to better_auth_login;

do $check$
declare
  v_bad text;
  v_forbidden text[] := array['truncate', 'references', 'trigger'];
  v_may regprocedure[] := array[
    'platform_private.link_user(uuid, text, text)'::regprocedure,
    'platform_private.user_disabled(uuid)'::regprocedure,
    'platform_private.sync_admin_role(uuid, boolean)'::regprocedure,
    'platform_private.take_sign_in_try(text, text, text)'::regprocedure];
begin
  -- 1. Attributes, as bootstrap.sql creates the role.
  if exists (
    select from pg_roles
    where rolname = 'better_auth_login'
      and (not rolcanlogin or rolinherit or rolsuper or rolcreaterole
           or rolcreatedb or rolreplication or rolbypassrls)
  ) then
    raise exception 'sign-in-role: better_auth_login''s attributes are not bootstrap.sql''s (login noinherit nosuperuser nocreaterole nocreatedb noreplication nobypassrls)';
  end if;

  -- Locking and wiping a person is for the database's owner alone.
  if has_function_privilege('better_auth_login', 'platform_private.disable_user(uuid)', 'execute')
    or has_function_privilege('better_auth_login', 'platform_private.enable_user(uuid)', 'execute')
    or has_function_privilege('better_auth_login', 'platform_private.wipe_user(uuid)', 'execute')
  then
    raise exception 'sign-in-role: better_auth_login may lock, unlock or wipe a person';
  end if;

  -- 2. Default privileges made by or naming the role.
  if exists (
    select from pg_default_acl d
    where d.defaclrole = 'better_auth_login'::regrole
       or exists (select from aclexplode(d.defaclacl) a
                  where a.grantee = 'better_auth_login'::regrole)
  ) then
    raise exception 'sign-in-role: default privileges made by or naming better_auth_login';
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
    raise exception 'sign-in-role: Better Auth''s tables are not exactly account, session, user, verification (found: %)',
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
    raise exception 'sign-in-role: better_auth_login lacks %', v_bad;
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
    raise exception 'sign-in-role: better_auth_login holds %', v_bad;
  end if;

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
    raise exception 'sign-in-role: better_auth_login holds a right on %', v_bad;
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
    raise exception 'sign-in-role: better_auth_login may use or create in %', v_bad;
  end if;

  -- Databases: CREATE in none.
  select string_agg(d.datname, ', ' order by d.datname) into v_bad
  from pg_database d
  where d.datallowconn
    and has_database_privilege('better_auth_login', d.oid, 'create');
  if v_bad is not null then
    raise exception 'sign-in-role: better_auth_login may create in database %', v_bad;
  end if;

  -- Functions it can reach: those only.
  select string_agg(p.oid::regprocedure::text, ', ') into v_bad
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname not in ('pg_catalog', 'information_schema')
    and has_schema_privilege('better_auth_login', n.oid, 'usage')
    and has_function_privilege('better_auth_login', p.oid, 'execute')
    and p.oid <> all (v_may);
  if v_bad is not null then
    raise exception 'sign-in-role: better_auth_login may execute %', v_bad;
  end if;

  -- Every grantee of those is the owner or better_auth_login (PUBLIC
  -- included), and every grantee of link_session() is its owner.
  select string_agg(p.oid::regprocedure::text || ' to ' ||
           case when a.grantee = 0 then 'PUBLIC' else a.grantee::regrole::text end, ', ') into v_bad
  from pg_proc p, aclexplode(p.proacl) a
  where p.oid = any (v_may)
    and a.grantee <> p.proowner
    and a.grantee <> 'better_auth_login'::regrole;
  if v_bad is not null then
    raise exception 'sign-in-role: % granted to someone other than its owner and better_auth_login', v_bad;
  end if;
  if exists (
    select from pg_proc p
    where p.oid = any (v_may || 'platform_private.link_session()'::regprocedure)
      and p.proacl is null
  ) then
    raise exception 'sign-in-role: a function keeps the default EXECUTE for PUBLIC (other than its owner)';
  end if;
  if exists (
    select from pg_proc p, aclexplode(p.proacl) a
    where p.oid = 'platform_private.link_session()'::regprocedure
      and a.grantee <> p.proowner
  ) then
    raise exception 'sign-in-role: link_session() granted to someone other than its owner';
  end if;

  -- Through a membership too: those are executable by better_auth_login
  -- and by no API role nor Neon's anonymous (where it exists);
  -- link_session() by none of them.
  select string_agg(p.proname || ' ' || ro.rolname, ', ') into v_bad
  from pg_proc p, pg_roles ro
  where p.oid = any (v_may)
    and ro.rolname in ('better_auth_login', 'anon', 'authenticated', 'service_role',
                       'platform_server', 'anonymous')
    and has_function_privilege(ro.oid, p.oid, 'execute') <> (ro.rolname = 'better_auth_login');
  if v_bad is not null then
    raise exception 'sign-in-role: wrong EXECUTE on %', v_bad;
  end if;
  select string_agg(ro.rolname, ', ') into v_bad
  from pg_roles ro
  where ro.rolname in ('better_auth_login', 'anon', 'authenticated', 'service_role',
                       'platform_server', 'anonymous')
    and has_function_privilege(ro.oid, 'platform_private.link_session()'::regprocedure, 'execute');
  if v_bad is not null then
    raise exception 'sign-in-role: % may execute link_session()', v_bad;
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
    raise exception 'sign-in-role: better_auth_login is in a role membership';
  end if;

  -- Schema public: PUBLIC holds nothing; the three API roles hold USAGE;
  -- platform_server and Neon's anonymous hold none, by name or through a
  -- membership.
  if exists (
    select from pg_namespace n, aclexplode(n.nspacl) a
    where n.nspname = 'public' and a.grantee = 0
  ) then
    raise exception 'sign-in-role: PUBLIC holds a right on schema public';
  end if;
  if not (has_schema_privilege('anon', 'public', 'usage')
      and has_schema_privilege('authenticated', 'public', 'usage')
      and has_schema_privilege('service_role', 'public', 'usage')) then
    raise exception 'sign-in-role: an API role lost USAGE on schema public';
  end if;
  select string_agg(ro.rolname, ', ' order by ro.rolname) into v_bad
  from pg_roles ro
  where ro.rolname in ('platform_server', 'anonymous')
    and has_schema_privilege(ro.oid, 'public', 'usage');
  if v_bad is not null then
    raise exception 'sign-in-role: % may use schema public', v_bad;
  end if;
end
$check$;
