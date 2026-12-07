-- The Neon move, PR 2b: our own users table, platform.users
-- (docs/platform/neon-move-plan.md §8a point 4; decisions D2 to D4 and
-- notes L1, L2 and L4, Mark and Fable, 7 Dec 2026). Supabase first: the
-- keys move here, so that on Neon only the four feeders (section 8) are
-- left out of the baseline and nothing else about the table differs.
--
-- What this does:
--   1. Locks the tables it changes (section 1, below: which, in what order,
--      and why).
--   2. Checks the four function bodies it re-creates (section 2).
--   3. Creates platform.users (id, email, created_at, disabled_at): RLS on,
--      no policy, no right for any API role (D2). It is read only inside
--      security definer functions and through foreign keys.
--   4. Fills it from auth.users, under the lock, so no sign-up lands between
--      the fill and the feeders.
--   5. Before each key: refuses (with the table, the column and the count)
--      if any row names an id that is not a user.
--   6. Moves the 8 keys that pointed at auth.users and adds 7 on Phase 3's
--      plain-id "who" columns. Delete rules:
--        * cascade (unchanged): profiles.id, memberships.user_id,
--          platform_admins.user_id. A user with no history may still be
--          removed, with their profile and their access.
--        * no action (was set null): audit_events.actor,
--          unit_blocks.created_by, unit_renewals.recorded_by,
--          stock_movements.created_by, reservations.created_by.
--        * no action (new): customers.created_by,
--          customers.marketplace_account_id, orders.created_by,
--          rentals.picked_up_by, rentals.returned_by,
--          order_lines.override_by, payments.recorded_by. Every uuid column
--          of public, platform and platform_private that names a user and
--          had no key (read from the final schema, 7 Dec 2026). Two named
--          users without a key and are left so on purpose:
--          platform_admin_events.actor and .user_id, whose rows "are never
--          changed, not even when a user goes" (20261119000100).
--        So the database itself refuses to delete a user who has history
--        (D4): the delete feeder (section 8) wipes and disables instead.
--   7. Re-points the 2 function reads of auth.users at platform.users:
--      platform.tenant_members() and
--      platform_private.unit_renewals_set_recorded_by().
--   8. The four feeders. The three triggers GoTrue's tables carry today
--      (on_auth_user_created, on_auth_user_email_changed,
--      on_auth_identity_created) are kept: only the first two functions are
--      re-created, and handle_line_identity() is unchanged (it writes the
--      profile only). The fourth, on_auth_user_deleted, is new.
--
-- Who is calling: nothing here reads auth.uid() or auth.role(). The
-- re-created functions call platform_private.app_uid() where they did.
--
-- Hosted Supabase: postgres does not own auth.users or auth.identities
-- (supabase_auth_admin does). Creating a trigger needs the TRIGGER right
-- and the lock and the drops need the rights on auth.users that postgres
-- holds there; checked on staging, read only (docs/PROGRESS.md, Neon PR 2b).
--
-- Not re-created here: edit_return_time(), store_charges() and every other
-- charge function (CR3b, 20261215000100, is built in parallel).

-- 1. Locks -----------------------------------------------------------------------------------------
--
-- The CLI sends the file as one transaction; LOCK TABLE is allowed there
-- only inside a DO block (20261124000100). Every lock below is held until
-- the commit.
--
-- lock_timeout is 3 seconds, transaction-local, set before the first table
-- lock. It counts PER LOCK, not in total: each of the 14 LOCK TABLE targets
-- (and any lock a later statement asks for) may wait up to 3 seconds, so a
-- busy database could hold the migration for up to 14 × 3 s before it
-- fails. When one runs out: 55P03, the whole file rolls back with nothing
-- written, and the push is simply sent again. Push while nobody is booking.
--
-- Which tables, in what order, and why:
--   a. The booking side, in a booking's own order (root CLAUDE.md, lock
--      order: customer rows, the order, rentals, reservations, blocks,
--      lines, payments, stock movements), then unit_renewals, the team
--      tables and the audit log:
--        platform.customers, orders, rentals       SHARE ROW EXCLUSIVE (a key is added)
--        platform.reservations, unit_blocks        ACCESS EXCLUSIVE (a key is dropped)
--        platform.order_lines, payments            SHARE ROW EXCLUSIVE
--        platform.stock_movements, unit_renewals,
--        memberships, platform_admins, audit_events  ACCESS EXCLUSIVE
--   b. auth.users, ACCESS EXCLUSIVE (the plan asked for SHARE ROW
--      EXCLUSIVE before the fill; see below).
--   c. public.profiles, ACCESS EXCLUSIVE.
--   d. platform.users is created in this transaction (its own ACCESS
--      EXCLUSIVE). Nothing here locks auth.identities, public.bookings or
--      public.shop_members: only function bodies name them.
--
-- Why ACCESS EXCLUSIVE on auth.users, not SHARE ROW EXCLUSIVE: dropping a
-- key that references auth.users takes ACCESS EXCLUSIVE on auth.users
-- itself (measured on the local stack, Postgres 17: `alter table ... drop
-- constraint` holds AccessExclusiveLock on the referenced table). Taking
-- SHARE ROW EXCLUSIVE first and upgrading at the first drop would let a
-- sign-in that has read auth.users (ACCESS SHARE) and then wants to update
-- it (ROW EXCLUSIVE, refused by our SHARE ROW EXCLUSIVE) wait for us while
-- we wait for its read: a deadlock. Taken once at its full strength, the
-- lock has no upgrade. It is stronger than SHARE ROW EXCLUSIVE, so a
-- sign-up still cannot land between the fill and the feeders; sign-ins and
-- sign-ups simply wait for the commit (they would have waited at the drop
-- anyway).
--
-- Can this order deadlock?
--   * With a sign-up: no. A sign-up takes auth.users first (its insert),
--     then profiles (handle_new_user()). We take auth.users before
--     profiles, and nothing a sign-up touches comes before auth.users in
--     our list (sign-ups touch none of the platform tables in a.).
--   * With a booking: not through auth.users or platform.users. Today a
--     booking takes ROW SHARE on auth.users through the created_by keys
--     only after writing a reservation, a block or a stock movement, which
--     we lock first (a.), so a booking in flight is waited for at a. and a
--     booking that comes later waits at a. too. Within a., the order is a
--     booking's own; a writer whose order differs (an audit row written
--     before a reservation, say) could still meet us in a cycle. Postgres
--     then breaks it after deadlock_timeout (40P01): the booking answers
--     try_again (packages/booking/src/try-again.ts) or the migration rolls
--     back whole and is sent again. Nothing is left half done either way.
--   * With a Moto Mangos booking (public.bookings): it takes ROW SHARE on
--     profiles through its customer key and touches no table in a. or b.,
--     so it only waits for us at c.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.customers, platform.orders, platform.rentals
    in share row exclusive mode;
  lock table platform.reservations, platform.unit_blocks
    in access exclusive mode;
  lock table platform.order_lines, platform.payments
    in share row exclusive mode;
  lock table platform.stock_movements, platform.unit_renewals,
    platform.memberships, platform.platform_admins, platform.audit_events
    in access exclusive mode;
  lock table auth.users in access exclusive mode;
  lock table public.profiles in access exclusive mode;
end
$$;

-- 2. The functions are as the earlier migrations left them ----------------------------------------

do $guard$
declare
  v_expected constant jsonb := jsonb_build_object(
    -- 20261024000200, never re-created since.
    'public.handle_new_user()', 'ce94b9f6ac2f818d1521d2328c598586',
    'public.handle_user_email_change()', '176bee98e4279a40b751cada3414e2c0',
    -- 20261110000100, never re-created since (not in 20261216000100: it
    -- reads auth.users only).
    'platform.tenant_members(uuid)', '2e0f070372fabc729d67fd6d159c71f0',
    -- 20261216000100 (its latest definition).
    'platform_private.unit_renewals_set_recorded_by()', 'eba78c99dc475388ce1d5a9aa256f294'
  );
  v_name text;
  v_md5 text;
begin
  for v_name in select jsonb_object_keys(v_expected) loop
    select md5(p.prosrc) into v_md5
    from pg_proc p
    where p.oid = v_name::regprocedure;
    if v_md5 is distinct from v_expected ->> v_name then
      raise exception '% is not the body the earlier migrations left (md5 %, expected %)',
        v_name, v_md5, v_expected ->> v_name;
    end if;
  end loop;
  if exists (
    select 1 from pg_trigger
    where tgrelid = 'auth.users'::regclass and tgname = 'on_auth_user_deleted'
  ) then
    raise exception 'auth.users already has a trigger on_auth_user_deleted';
  end if;
end
$guard$;

-- 3. The table -------------------------------------------------------------------------------------

create table platform.users (
  id uuid primary key,
  -- Null for a user with no address (LINE gives none) and once wiped.
  email text,
  created_at timestamptz not null default now(),
  -- Set when the user is disabled: a user with history is never deleted
  -- (D4). Their personal details are wiped and the row stays.
  disabled_at timestamptz
);

comment on table platform.users is
  'Our own users table (Neon move PR 2b, D2). One row per sign-in identity; '
  'every key that names a user points here. No API role may read or write it: '
  'only security definer functions and foreign keys reach it. On Supabase, '
  'triggers on auth.users keep it equal to auth.users.';

alter table platform.users enable row level security;
-- No policy, and no right for any API role (D2), the service role
-- included. The table's owner keeps its own.
revoke all on platform.users from public, anon, authenticated, service_role;

-- 4. The fill, under the lock -----------------------------------------------------------------------

insert into platform.users (id, email, created_at)
select u.id, u.email, coalesce(u.created_at, now())
from auth.users u;

-- 5 and 6. The keys -------------------------------------------------------------------------------
-- Each column is checked for ids with no user before its key is added.

do $keys$
declare
  -- table, column, constraint name, delete rule; the 8 moved keys keep
  -- their names.
  v_keys constant text[][] := array[
    ['public.profiles', 'id', 'profiles_id_fkey', 'cascade'],
    ['platform.memberships', 'user_id', 'memberships_user_id_fkey', 'cascade'],
    ['platform.platform_admins', 'user_id', 'platform_admins_user_id_fkey', 'cascade'],
    ['platform.audit_events', 'actor', 'audit_events_actor_fkey', 'no action'],
    ['platform.unit_blocks', 'created_by', 'unit_blocks_created_by_fkey', 'no action'],
    ['platform.unit_renewals', 'recorded_by', 'unit_renewals_recorded_by_fkey', 'no action'],
    ['platform.stock_movements', 'created_by', 'stock_movements_created_by_fkey', 'no action'],
    ['platform.reservations', 'created_by', 'reservations_created_by_fkey', 'no action'],
    ['platform.customers', 'created_by', 'customers_created_by_fkey', 'no action'],
    ['platform.customers', 'marketplace_account_id', 'customers_marketplace_account_id_fkey', 'no action'],
    ['platform.orders', 'created_by', 'orders_created_by_fkey', 'no action'],
    ['platform.rentals', 'picked_up_by', 'rentals_picked_up_by_fkey', 'no action'],
    ['platform.rentals', 'returned_by', 'rentals_returned_by_fkey', 'no action'],
    ['platform.order_lines', 'override_by', 'order_lines_override_by_fkey', 'no action'],
    ['platform.payments', 'recorded_by', 'payments_recorded_by_fkey', 'no action']
  ];
  v_moved constant int := 8;
  v_count bigint;
  i int;
begin
  -- No key may point at auth.* but the 8 moved here.
  select count(*) into v_count
  from pg_constraint c
  join pg_class f on f.oid = c.confrelid
  where c.contype = 'f' and f.relnamespace = 'auth'::regnamespace
    and c.connamespace::regnamespace::text in ('public', 'platform', 'platform_private');
  if v_count <> v_moved then
    raise exception 'expected % keys into auth.*, found %', v_moved, v_count;
  end if;

  for i in 1 .. array_length(v_keys, 1) loop
    execute format(
      'select count(*) from %s t where t.%I is not null
         and not exists (select 1 from platform.users u where u.id = t.%I)',
      v_keys[i][1], v_keys[i][2], v_keys[i][2]
    ) into v_count;
    if v_count > 0 then
      raise exception '%.%: % row(s) name a user that does not exist in auth.users',
        v_keys[i][1], v_keys[i][2], v_count
        using errcode = '23503';
    end if;

    if i <= v_moved then
      execute format('alter table %s drop constraint %I', v_keys[i][1], v_keys[i][3]);
    end if;
    execute format(
      'alter table %s add constraint %I foreign key (%I) references platform.users (id) on delete %s',
      v_keys[i][1], v_keys[i][3], v_keys[i][2], v_keys[i][4]
    );
  end loop;
end
$keys$;

-- 7. The two reads of auth.users ------------------------------------------------------------------

-- platform.tenant_members(), from 20261110000100 (its latest definition):
-- `join auth.users` becomes `join platform.users`; nothing else changes.
create or replace function platform.tenant_members(p_tenant_id uuid)
returns table (
  membership_id uuid,
  user_id uuid,
  role platform.platform_role,
  name text,
  email text,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select m.id, m.user_id, m.role, p.name, coalesce(p.email, u.email), m.created_at
  from platform.memberships m
  join platform.users u on u.id = m.user_id
  left join public.profiles p on p.id = m.user_id
  where m.tenant_id = p_tenant_id
    and platform_private.is_member(p_tenant_id)
  order by m.role, coalesce(p.name, u.email);
$$;

-- platform_private.unit_renewals_set_recorded_by(), from 20261216000100 (its
-- latest definition): `auth.users` becomes `platform.users`; nothing else
-- changes. (The key is now `no action`, so a user named here is never
-- removed and the "emptied by the key" branch is not reached; it is kept
-- as it was.)
create or replace function platform_private.unit_renewals_set_recorded_by()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $function$
begin
  if tg_op = 'INSERT' then
    if (select platform_private.app_uid()) is null then
      raise exception 'recorded_by_required' using errcode = '42501';
    end if;
    new.recorded_by := (select platform_private.app_uid());
  elsif new.recorded_by is distinct from old.recorded_by then
    if new.recorded_by is null
      and not exists (select 1 from platform.users u where u.id = old.recorded_by)
    then
      return new;
    end if;
    new.recorded_by := old.recorded_by;
  end if;
  return new;
end;
$function$;

-- 8. The four feeders ------------------------------------------------------------------------------

-- A new user: our row first, then the profile (20261024000200's insert,
-- unchanged). The trigger on_auth_user_created is kept.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into platform.users (id, email, created_at)
  values (new.id, new.email, coalesce(new.created_at, now()));
  insert into public.profiles (id, email, name)
  values (
    new.id,
    new.email,
    coalesce(
      new.raw_user_meta_data ->> 'full_name',
      new.raw_user_meta_data ->> 'name'
    )
  );
  return new;
end;
$$;

-- An email change: our row, then the profile. The trigger
-- on_auth_user_email_changed (after update of email, when it differs) is
-- kept.
create or replace function public.handle_user_email_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update platform.users set email = new.email where id = new.id;
  update public.profiles set email = new.email where id = new.id;
  return new;
end;
$$;

-- A new identity: public.handle_line_identity() and its trigger
-- on_auth_identity_created are unchanged (they write the profile's
-- line_user_id; our table holds no identity).

-- A delete in auth.users (D4, L1, L4).
--
-- Our row is deleted if nothing refers to it: its profile, team
-- memberships and platform admin row go with it (cascade). If a key
-- refuses (23503, and only then), the user has history and is wiped and
-- disabled instead:
--   * a Moto Mangos booking still open (pending_vendor, confirmed_unpaid,
--     paid, picked_up) refuses the delete, as the bookings key did before;
--   * the user's access goes: platform.memberships, platform.platform_admins
--     and public.shop_members rows are deleted here, so the last-owner rules
--     (memberships_keep_an_owner, protect_last_owner) still refuse;
--   * the profile's personal details are wiped (name, email, whatsapp,
--     line_user_id) and its role goes back to 'customer';
--   * finished Moto Mangos bookings lose their delivery address and place;
--     the booking, its prices, its events, its reviews and its Stripe ids
--     stay as the record;
--   * our row loses its email and gets disabled_at.
-- A shop's own customer records (platform.customers) are the shop's and are
-- not touched (L4). Any other error refuses the delete.
--
-- Locks: our row first (the delete, or `for no key update` on the wipe
-- path), then the profile's row `for update` (so a new booking, whose key
-- takes it `for key share`, waits rather than land between the check and
-- the wipe), then memberships, platform_admins and shop_members rows, then
-- bookings. No unit, product, listing, coupon or order row and no advisory
-- lock. A booking takes our row only `for key share`, through a key.
create function platform_private.handle_auth_user_deleted()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $function$
begin
  begin
    delete from platform.users where id = old.id;
    return old;
  exception when foreign_key_violation then
    -- The user has history: wipe and disable below.
    null;
  end;

  perform 1 from platform.users where id = old.id for no key update;
  perform 1 from public.profiles where id = old.id for update;

  if exists (
    select 1 from public.bookings b
    where b.customer_id = old.id
      and b.status in ('pending_vendor', 'confirmed_unpaid', 'paid', 'picked_up')
  ) then
    raise exception 'user_has_open_bookings'
      using errcode = '23503',
        detail = 'A Moto Mangos booking of this customer''s is still open.';
  end if;

  delete from platform.memberships where user_id = old.id;
  delete from platform.platform_admins where user_id = old.id;
  delete from public.shop_members where user_id = old.id;

  update public.profiles
  set name = null, email = null, whatsapp = null, line_user_id = null,
    role = 'customer'
  where id = old.id;

  update public.bookings
  set delivery_address = null, delivery_location = null
  where customer_id = old.id
    and (delivery_address is not null or delivery_location is not null);

  update platform.users
  set email = null, disabled_at = coalesce(disabled_at, now())
  where id = old.id;

  return old;
end;
$function$;

revoke all on function platform_private.handle_auth_user_deleted()
  from public, anon, authenticated, service_role;

create trigger on_auth_user_deleted
after delete on auth.users
for each row execute function platform_private.handle_auth_user_deleted();

-- 9. End check ------------------------------------------------------------------------------------

do $check$
declare
  v_count bigint;
begin
  select count(*) into v_count
  from pg_constraint c
  join pg_class f on f.oid = c.confrelid
  where c.contype = 'f' and f.relnamespace = 'auth'::regnamespace
    and c.connamespace::regnamespace::text in ('public', 'platform', 'platform_private');
  if v_count <> 0 then
    raise exception '% key(s) still point at auth.*', v_count;
  end if;

  select count(*) into v_count
  from pg_constraint
  where contype = 'f' and confrelid = 'platform.users'::regclass;
  if v_count <> 15 then
    raise exception 'expected 15 keys into platform.users, found %', v_count;
  end if;

  select count(*) into v_count
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'platform', 'platform_private')
    and p.prokind in ('f', 'p')
    and p.prosrc ~* 'auth\.(users|identities)';
  if v_count <> 0 then
    raise exception '% function(s) still read auth.users or auth.identities', v_count;
  end if;

  if (select count(*) from auth.users) <> (select count(*) from platform.users)
    or exists (
      select 1 from auth.users a
      left join platform.users u using (id)
      where u.id is null or u.email is distinct from a.email
    )
  then
    raise exception 'platform.users is not equal to auth.users after the fill';
  end if;

  if (
    select string_agg(tgname, ',' order by tgname) from pg_trigger
    where tgrelid = 'auth.users'::regclass and not tgisinternal
  ) <> 'on_auth_user_created,on_auth_user_deleted,on_auth_user_email_changed' then
    raise exception 'auth.users does not carry exactly the three user feeders';
  end if;
end
$check$;
