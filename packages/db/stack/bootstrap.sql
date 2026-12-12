-- The bootstrap (neon-move-plan.md §7.5 "Stage 2 in detail", Roles; §8a
-- points 7 and 9). Run once, as the database's owner, on an empty database,
-- before the baseline (supabase/baseline):
--   on Neon, after the Data API was enabled while the database was empty
--   (it brings `authenticator`, `authenticated` and `anonymous`, which belong
--   to Neon and are used as they are, never altered);
--   locally, by the image's first start, after local-roles.sh has made
--   `authenticator` and `authenticated`.
-- Plain SQL: psql and pg's query() can both run it. Nothing here names the
-- `auth` schema or a `postgres` role.

-- The roles a token may name, besides Neon's `authenticated`. Each is made
-- with its attributes, and a role that is already there with others is
-- refused rather than changed:
--   anon             the signed-out caller (the 207 grants to anon stay);
--   service_role     server code that sees past RLS (bypassrls, spike row 3);
--   platform_server  the server-only role for the price-writing functions
--                    (§8a point 7): no bypassrls, never treated as
--                    service_role; its EXECUTE grants come in PR 2f's
--                    Neon-only step, so here it has none.
do $$
declare
  r record;
begin
  for r in
    select * from (values
      ('anon', false),
      ('service_role', true),
      ('platform_server', false)
    ) as t(name, bypass)
  loop
    if not exists (select from pg_catalog.pg_roles where rolname = r.name) then
      execute format(
        'create role %I nologin noinherit nocreatedb nocreaterole %s',
        r.name, case when r.bypass then 'bypassrls' else 'nobypassrls' end);
    end if;
    if exists (
      select from pg_catalog.pg_roles
      where rolname = r.name
        and (rolcanlogin or rolinherit or rolsuper or rolcreatedb
             or rolcreaterole or rolreplication or rolbypassrls <> r.bypass)
    ) then
      raise exception 'bootstrap: role % exists with other attributes', r.name;
    end if;
  end loop;
end
$$;

-- The login role may take each of them (PostgREST and the Data API run
-- `set role` to the token's `role` claim). `authenticated` is granted to it
-- already: by Neon, or locally by local-roles.sh. Each membership says its
-- options, so nothing depends on whether Neon's authenticator inherits: never
-- inherited (authenticator gets a role's rights only by `set role`), set
-- allowed. Run again, the grant sets the same options.
grant anon to authenticator with inherit false, set true;
grant service_role to authenticator with inherit false, set true;
grant platform_server to authenticator with inherit false, set true;

-- Whoever runs the bootstrap may take service_role (step 5.0 D1, decided by
-- Mark): the scripts' direct entry (@mango/db/direct) runs as the owner and
-- switches with `set local role service_role` inside one transaction. On
-- Postgres 16+ the role that made service_role (Neon's owner) holds it with
-- ADMIN only, which allows no `set role`: without this line the switch is
-- refused with 42501. Never inherited, so the owner gets nothing outside that
-- switch. Locally the runner is the superuser, which needs none; the grant
-- does no harm there. Run again, it sets the same options.
grant service_role to current_user with inherit false, set true;

-- Better Auth's login role (neon-move-plan.md §8b.5 and §8b.9 step 4.2):
-- Better Auth reaches the database by a direct pooled connection under a
-- role of its own, never through the Data API, so no token names it and
-- authenticator is not granted it. Login, nothing else: no inherit, no
-- createdb or createrole, no bypassrls. Its rights (schema better_auth, its
-- four tables, the three platform_private functions) come with step 4.2's
-- Neon-only step (supabase/neon-only/20261221000200), after the migration
-- that makes them; here it has none.
--
-- No password here: this file is plain SQL and names no secret. It is set
-- from the environment by whoever runs the bootstrap: locally the image's
-- better-auth-login.sh (BETTER_AUTH_LOGIN_PASSWORD), on Neon the owner role
-- with psql reading it from the environment (docs/platform/new-stack.md).
-- Until then the role cannot sign in.
--
-- Its search path is its own schema (Mark, 11 Dec 2026), so Better Auth
-- never relies on public, which the same Neon-only step closes to PUBLIC.
-- A role-level setting, which root CLAUDE.md keeps off Neon's Data API roles
-- (Neon ignores them there and we may not alter its roles): this role is our
-- own and connects directly, where Postgres applies it at sign-in.
do $$
begin
  if not exists (select from pg_catalog.pg_roles where rolname = 'better_auth_login') then
    create role better_auth_login login noinherit nocreatedb nocreaterole nobypassrls;
  end if;
  if exists (
    select from pg_catalog.pg_roles
    where rolname = 'better_auth_login'
      and (not rolcanlogin or rolinherit or rolsuper or rolcreatedb
           or rolcreaterole or rolreplication or rolbypassrls)
  ) then
    raise exception 'bootstrap: role better_auth_login exists with other attributes';
  end if;
end
$$;
alter role better_auth_login set search_path = better_auth;

-- Schema `extensions`, as on Supabase (the review's F11), with PostGIS and
-- pgcrypto in it. btree_gist and citext, which migrations created, come with
-- the baseline (schema.sql's first lines).
create schema if not exists extensions;
grant usage on schema extensions to anon, authenticated, service_role;
create extension if not exists postgis with schema extensions;
create extension if not exists pgcrypto with schema extensions;
