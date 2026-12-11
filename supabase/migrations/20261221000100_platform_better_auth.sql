-- The Neon move, step 4.2: Better Auth's tables and our three functions
-- (docs/platform/neon-move-plan.md §8b.9 row 4.2; D3, D4, L2, L3; §8b.3 to
-- §8b.6). Written once for both stacks: Supabase applies it as it is, and so
-- does the new stack (local and Neon). Better Auth's login role exists on
-- the new stack only (packages/db/stack/bootstrap.sql), so its grants are the
-- Neon-only step that follows (supabase/neon-only/20261221000200_
-- platform_better_auth_grants.sql); here nothing is granted to anyone.
--
-- What this does:
--   1. Schema better_auth and Better Auth's four tables (user, session,
--      account, verification), from the SQL better-auth 1.7.28 generates
--      (packages/db/better-auth/generate-sql.mts: its own planner,
--      getMigrations().compileMigrations(), the SQL `auth generate` prints
--      for the Kysely adapter), with uuid ids. No right for PUBLIC or any API
--      role, no RLS (no API role can reach the schema; Better Auth's role is
--      not the owner, so RLS with no policy would shut it out too).
--   2. platform_private.link_user(id, email, name): the link (D3), which
--      Better Auth's session-create before-hook calls (step 4.3).
--   3. platform_private.disable_user(id): the disable (L2).
--   4. platform_private.wipe_user(id): the wipe (D4, L3).
--   EXECUTE on each is revoked from PUBLIC (and the API roles) by name.
--
-- Why a schema of its own, named better_auth: the auth schema is Supabase's
-- on Supabase and Neon's on Neon (root CLAUDE.md: nothing new in it), and
-- public and platform are served by the Data API. A schema that no API role
-- may use keeps Better Auth's rows (password hashes, session tokens, OAuth
-- tokens) out of every token's reach. The name is the one the trials used
-- (§8b.10, T4), and says whose tables they are.
--
-- Changes made to the generated SQL, and why:
--   * every name qualified with better_auth. (the generator writes bare
--     names and relies on the search path), and `create schema better_auth`
--     added before them;
--   * nothing else: the columns, their types, defaults and order, the keys
--     (session and account cascade from user, as Better Auth expects), the
--     unique constraints and the three indexes are as generated.
--     better-auth.stack.test.mts runs Better Auth's own planner against the
--     result and expects it to find nothing to create or change.
-- Better Auth's user table has no key to platform.users, and ours none to
-- it: at sign-up Better Auth inserts its user before the hook links ours
-- (in the same transaction, T6), and platform.users exists on Supabase,
-- where Better Auth is not used until the cutover. The link keeps the two
-- in step (same id, which is the token's sub).
--
-- Locks: no existing table is locked, altered or written. The new schema,
-- tables and functions are this transaction's own; the function bodies name
-- platform.users, public.profiles, platform.memberships,
-- platform.platform_admins, public.shop_members and public.bookings, but
-- CREATE FUNCTION takes no lock on them. lock_timeout is 3 seconds,
-- transaction-local, before anything else, so a catalog wait fails with
-- nothing kept (55P03) and the push can be sent again.
--
-- No existing function is re-created, so there is no body to check by md5.
-- Who is calling is read nowhere here (no app_uid(), no auth.*): the three
-- functions are called by Better Auth's login role or the owner, never
-- through the API.
--
-- Lock order (root CLAUDE.md, the `platform.users` line): the link takes the
-- user's row and then the profile's; the disable and the wipe take the
-- user's row `for no key update`, then the profile's row `for update`, then
-- the user's access rows, then (the wipe) finished Moto Mangos bookings,
-- then Better Auth's rows for that user, which nothing else in the database
-- locks. No advisory lock, no unit, product, listing, coupon or order row:
-- the delete feeder's order (20261217000100), unchanged. Each has the
-- 6-second lock timeout.

set local lock_timeout = '3s';

-- 1. Better Auth's tables ----------------------------------------------------------------------------

create schema better_auth;

comment on schema better_auth is
  'Better Auth''s own tables (Neon move step 4.2), as better-auth 1.7.28 generates them, '
  'uuid ids. No API role may use this schema. On the new stack only Better Auth''s login '
  'role (better_auth_login) reads and writes it (Neon-only step 20261221000200).';

create table better_auth."user" ("id" uuid default pg_catalog.gen_random_uuid() not null primary key, "name" text not null, "email" text not null unique, "emailVerified" boolean not null, "image" text, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz default CURRENT_TIMESTAMP not null);

create table better_auth."session" ("id" uuid default pg_catalog.gen_random_uuid() not null primary key, "expiresAt" timestamptz not null, "token" text not null unique, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz not null, "ipAddress" text, "userAgent" text, "userId" uuid not null references better_auth."user" ("id") on delete cascade);

create table better_auth."account" ("id" uuid default pg_catalog.gen_random_uuid() not null primary key, "accountId" text not null, "providerId" text not null, "userId" uuid not null references better_auth."user" ("id") on delete cascade, "accessToken" text, "refreshToken" text, "idToken" text, "accessTokenExpiresAt" timestamptz, "refreshTokenExpiresAt" timestamptz, "scope" text, "password" text, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz not null);

create table better_auth."verification" ("id" uuid default pg_catalog.gen_random_uuid() not null primary key, "identifier" text not null, "value" text not null, "expiresAt" timestamptz not null, "createdAt" timestamptz default CURRENT_TIMESTAMP not null, "updatedAt" timestamptz default CURRENT_TIMESTAMP not null);

create index "session_userId_idx" on better_auth."session" ("userId");

create index "account_userId_idx" on better_auth."account" ("userId");

create index "verification_identifier_idx" on better_auth."verification" ("identifier");

-- No right for anyone but the owner: a new schema and new tables give
-- PUBLIC nothing, and these revokes also undo any default privilege a
-- stack may hold for the owner (Supabase's own, in any schema or none).
-- platform_server and Neon's anonymous exist on the new stack only and are
-- checked by the Neon-only step's end check.
revoke all on schema better_auth from public, anon, authenticated, service_role;
revoke all on all tables in schema better_auth from public, anon, authenticated, service_role;

-- 2. The link (D3) -----------------------------------------------------------------------------------
--
-- Called by Better Auth's session-create before-hook on every session create
-- (step 4.3), with Better Auth's user as the hook reads it through its own
-- adapter (T6: at sign-up that row is not committed yet, so this function
-- takes the values and reads no Better Auth table). A failure refuses the
-- session.
--   * Our row (platform.users) and the profile are made if missing: an upsert.
--   * The email is Better Auth's: an email change is carried to our row and
--     the profile on the next session create.
--   * A placeholder address (Better Auth requires one; a LINE user with no
--     email gets one under the reserved .invalid domain, T5) is stored as
--     null in ours. Recognised by its domain alone, in any case: the address
--     ends in ".invalid" or "@invalid".
--   * The name is written only when the profile is made: afterwards the
--     profile's name is the user's own to change.
--   * A disabled user is refused (42501, user_disabled), and nothing changes.
-- Locks: the user's row (inserted, or `for no key update` if it is there:
-- an insert that finds the row takes no lock on it, and the select after it
-- takes it), then the profile's row. Nothing else.
create function platform_private.link_user(p_user_id uuid, p_email text, p_name text)
returns void
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_email text := case
    when p_email is null
      or lower(p_email) like '%.invalid'
      or lower(p_email) like '%@invalid'
    then null
    else p_email
  end;
  v_disabled timestamptz;
begin
  if p_user_id is null then
    raise exception 'user_id_required' using errcode = '22004';
  end if;

  insert into platform.users (id, email)
  values (p_user_id, v_email)
  on conflict (id) do nothing;

  select u.disabled_at into v_disabled
  from platform.users u
  where u.id = p_user_id
  for no key update;

  if v_disabled is not null then
    raise exception 'user_disabled' using errcode = '42501',
      detail = 'A disabled user gets no session (D4, L2).';
  end if;

  update platform.users
  set email = v_email
  where id = p_user_id and email is distinct from v_email;

  insert into public.profiles (id, email, name)
  values (p_user_id, v_email, p_name)
  on conflict (id) do update
    set email = excluded.email
    where public.profiles.email is distinct from excluded.email;
end;
$function$;

revoke all on function platform_private.link_user(uuid, text, text)
  from public, anon, authenticated, service_role;

-- 3. The disable (L2) --------------------------------------------------------------------------------
--
-- What stops a disabled user: the link refuses their next session; their
-- Better Auth sessions are deleted here, so a session already open ends
-- within the cookie cache's age (5 minutes, §8b.5) and a token already
-- signed within 60 seconds; their access goes now (memberships,
-- platform_admins, shop_members), so the RLS helpers find nothing at once;
-- and refuse_disabled_user() (20261218000100) refuses anything new that
-- names them. Their personal details, Better Auth user, account and
-- verifications stay (a disable is not a wipe, L3). Run again, it changes
-- nothing more and keeps the first disabled_at.
--
-- Refused: an id that is no user (P0002, user_not_found); a shop's last
-- owner (the last-owner rules on memberships and shop_members, as for the
-- delete feeder). Either way nothing changes.
--
-- Locks: the delete feeder's wipe path (20261217000100): the user's row
-- `for no key update`, then the profile's row `for update` (so an insert
-- that names the user waits there and then reads disabled_at, as the guard
-- expects), then memberships, platform_admins and shop_members rows, then
-- the user's own Better Auth sessions.
create function platform_private.disable_user(p_user_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  perform 1 from platform.users where id = p_user_id for no key update;
  if not found then
    raise exception 'user_not_found' using errcode = 'P0002';
  end if;
  perform 1 from public.profiles where id = p_user_id for update;

  delete from platform.memberships where user_id = p_user_id;
  delete from platform.platform_admins where user_id = p_user_id;
  delete from public.shop_members where user_id = p_user_id;

  update platform.users
  set disabled_at = now()
  where id = p_user_id and disabled_at is null;

  delete from better_auth."session" where "userId" = p_user_id;
end;
$function$;

revoke all on function platform_private.disable_user(uuid)
  from public, anon, authenticated, service_role;

-- 4. The wipe (D4, L3) -------------------------------------------------------------------------------
--
-- When a person asks for their data to be deleted. As the delete feeder's
-- wipe path (20261217000100), and more:
--   * refused (23503, user_has_open_bookings) while a Moto Mangos booking of
--     theirs is still open, and nothing changes;
--   * their access goes (memberships, platform_admins, shop_members);
--   * the profile's personal details are wiped (name, email, whatsapp,
--     line_user_id) and its role goes back to 'customer';
--   * finished Moto Mangos bookings lose their delivery address and place;
--     the booking, its prices, events, reviews and Stripe ids stay as the
--     record; a shop's own customer records are the shop's (L4);
--   * our row stays, with no email and disabled_at set (kept if it was set);
--   * Better Auth's user is deleted, and with it (by its keys) their
--     accounts and sessions, and the verification rows that name them: by
--     their id (password reset, account delete) or by their address inside
--     a JSON value (the email link, an OAuth state that links an account).
--     The person may sign up again, and is then a new user (L3).
-- Our row is never deleted here: a user with no history is removed only by
-- the delete feeder on Supabase (or, after the cutover, not at all).
--
-- A user disabled earlier: the guard (refuse_disabled_user()) refuses any
-- update of a disabled user's profile, so disabled_at is cleared for the
-- profile's update and set again, to its first value, in the same
-- transaction under the user's row lock. No other session can see the gap.
--
-- Refused as well: an id that is no user (P0002, user_not_found); a shop's
-- last owner.
--
-- Locks: as the disable, then the bookings, then Better Auth's verification
-- rows and user (its account and session rows by cascade).
create function platform_private.wipe_user(p_user_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_disabled timestamptz;
  v_emails text[];
begin
  select u.disabled_at into v_disabled
  from platform.users u
  where u.id = p_user_id
  for no key update;
  if not found then
    raise exception 'user_not_found' using errcode = 'P0002';
  end if;
  perform 1 from public.profiles where id = p_user_id for update;

  if exists (
    select 1 from public.bookings b
    where b.customer_id = p_user_id
      and b.status in ('pending_vendor', 'confirmed_unpaid', 'paid', 'picked_up')
  ) then
    raise exception 'user_has_open_bookings'
      using errcode = '23503',
        detail = 'A Moto Mangos booking of this customer''s is still open.';
  end if;

  -- Every address the user is known by, before any is wiped: ours, the
  -- profile's and Better Auth's, lower-cased (Better Auth stores them so).
  select array_agg(distinct lower(e)) into v_emails
  from (
    select email from platform.users where id = p_user_id
    union all
    select email from public.profiles where id = p_user_id
    union all
    select email from better_auth."user" where id = p_user_id
  ) x(e)
  where e is not null;

  delete from platform.memberships where user_id = p_user_id;
  delete from platform.platform_admins where user_id = p_user_id;
  delete from public.shop_members where user_id = p_user_id;

  if v_disabled is not null then
    update platform.users set disabled_at = null where id = p_user_id;
  end if;

  update public.profiles
  set name = null, email = null, whatsapp = null, line_user_id = null,
    role = 'customer'
  where id = p_user_id;

  update public.bookings
  set delivery_address = null, delivery_location = null
  where customer_id = p_user_id
    and (delivery_address is not null or delivery_location is not null);

  update platform.users
  set email = null, disabled_at = coalesce(v_disabled, now())
  where id = p_user_id;

  -- The casts sit inside a case: Postgres does not promise the order in
  -- which a WHERE's checks run, so a cast beside pg_input_is_valid() could
  -- meet a value that is not JSON first.
  delete from better_auth."verification" v
  where v."value" = p_user_id::text
    or case
      when pg_catalog.pg_input_is_valid(v."value", 'jsonb') then (
        jsonb_typeof(v."value"::jsonb) = 'object'
        and (
          lower(v."value"::jsonb ->> 'email') = any (v_emails)
          or lower(v."value"::jsonb -> 'link' ->> 'email') = any (v_emails)
          or v."value"::jsonb -> 'link' ->> 'userId' = p_user_id::text
        )
      )
      else false
    end;

  delete from better_auth."user" where id = p_user_id;
end;
$function$;

revoke all on function platform_private.wipe_user(uuid)
  from public, anon, authenticated, service_role;

-- 5. End check ---------------------------------------------------------------------------------------

do $check$
declare
  v_bad text;
begin
  select string_agg(c.relname, ', ' order by c.relname) into v_bad
  from pg_class c
  where c.relnamespace = 'better_auth'::regnamespace and c.relkind = 'r';
  if v_bad is distinct from 'account, session, user, verification' then
    raise exception 'better_auth holds tables %, not the four', v_bad;
  end if;

  select string_agg(r || ' on ' || c.relname, ', ') into v_bad
  from pg_class c, unnest(array['anon', 'authenticated', 'service_role']) r
  where c.relnamespace = 'better_auth'::regnamespace
    and (has_table_privilege(r, c.oid, 'select, insert, update, delete, truncate, references, trigger')
      or has_any_column_privilege(r, c.oid, 'select, insert, update, references'));
  if v_bad is not null then
    raise exception 'an API role holds a right in better_auth: %', v_bad;
  end if;

  select string_agg(r, ', ') into v_bad
  from unnest(array['anon', 'authenticated', 'service_role']) r
  where has_schema_privilege(r, 'better_auth', 'usage, create');
  if v_bad is not null then
    raise exception 'an API role may use schema better_auth: %', v_bad;
  end if;

  select string_agg(p.proname, ', ') into v_bad
  from pg_proc p
  where p.oid in ('platform_private.link_user(uuid, text, text)'::regprocedure,
                  'platform_private.disable_user(uuid)'::regprocedure,
                  'platform_private.wipe_user(uuid)'::regprocedure)
    and (coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
      or has_function_privilege('anon', p.oid, 'execute')
      or has_function_privilege('authenticated', p.oid, 'execute')
      or has_function_privilege('service_role', p.oid, 'execute'));
  if v_bad is not null then
    raise exception 'executable by PUBLIC or an API role: %', v_bad;
  end if;
end
$check$;
