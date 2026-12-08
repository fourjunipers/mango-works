-- The Neon move, PR 2b's follow-up: a disabled user can write nothing that
-- names them (the review of PR 159, finding F1; edited in place, still
-- local only, after the review of PR 161: F1 reviews, F2 the lock order,
-- the wider end check).
--
-- A user with history is wiped and disabled by the delete feeder
-- platform_private.handle_auth_user_deleted() (20261217000100), never
-- deleted. An access token issued before the delete stays valid for up to
-- an hour, and with it the user could write a name and a WhatsApp number back
-- into the wiped profile, make a shop (create_shop()) and accept an invite
-- (accept_shop_invite()), and review a returned booking. An insert that was
-- waiting for the wipe's lock on the profile also landed once the wipe
-- committed.
--
-- One trigger function, platform_private.refuse_disabled_user(), refuses
-- with 42501 (`user_disabled`):
--   * before insert on public.shop_members (user_id), public.bookings
--     (customer_id), platform.memberships (user_id) and public.reviews (the
--     customer of the booking it reviews, read with no lock; a booking that
--     isn't there leaves the review to its own key): it takes the user's
--     platform.users row `for key share`, then the profile's row `for key
--     share`, then reads disabled_at in a new statement. That is the delete
--     feeder's own order (the user's row, then the profile's). The wipe holds
--     the profile's row `for update` until it commits, so an insert that
--     arrives during the wipe waits at the profile's row; the read after it
--     is a new statement with a new snapshot (read committed, a volatile
--     function), so it sees the committed wipe and refuses. On the delete
--     path (a user with no history) the delete of the user's row makes the
--     insert wait at the first lock; the row is gone afterwards and the
--     insert's own key answers 23503.
--   * before update on public.profiles: no lock. The update already holds
--     the profile's row, so it waited for the wipe there and reads disabled_at
--     after it. The wipe's own update of the profile passes, because the wipe
--     sets disabled_at last.
-- The five triggers are named `<table>_refuse_disabled_user`, so they fire
-- before the tables' other before triggers (alphabetical order), with one
-- exception that does not matter: on public.reviews it fires after
-- reviews_fill_from_booking, which only copies the booking's shop and model.
--
-- Deadlocks: a writer that names a user takes the user's row, then the
-- profile's, the delete feeder's order. create_shop() and
-- accept_shop_invite() insert the shop_members row (the user's row, then
-- the profile's) before they update the profile's role (the profile's row),
-- so they keep that order too. Nothing else is locked by the guard.
--
-- Locks of this migration: lock_timeout is 3 seconds, transaction-local, set
-- before the first table lock; it counts for each lock on its own, not for
-- the whole migration. CREATE TRIGGER takes SHARE ROW EXCLUSIVE on its
-- table; the five are taken up front, at that strength (no upgrade later),
-- in this order: platform.memberships, public.shop_members, public.profiles,
-- public.bookings, public.reviews. That is the order in which
-- create_shop(), accept_shop_invite() and the wipe's own writes reach these
-- tables (the wipe: memberships, shop_members, the profile, bookings); only
-- the rare delete of a user without history has another order (the
-- cascade from platform.users reaches the profile first).
--
-- 20261217000100 and older are not edited. No function is re-created.

-- 1. The locks, before anything else.
do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.memberships in share row exclusive mode;
  lock table public.shop_members in share row exclusive mode;
  lock table public.profiles in share row exclusive mode;
  lock table public.bookings in share row exclusive mode;
  lock table public.reviews in share row exclusive mode;
end
$$;

-- 2. What this migration expects to find.
do $$
begin
  if to_regprocedure('platform_private.refuse_disabled_user()') is not null then
    raise exception 'refuse_disabled_user() exists already';
  end if;
  if to_regclass('platform.users') is null
     or to_regprocedure('platform_private.handle_auth_user_deleted()') is null then
    raise exception '20261217000100 (platform.users) must come first';
  end if;
end
$$;

-- 3. The function.
create function platform_private.refuse_disabled_user()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $$
declare
  v_user uuid;
  v_disabled timestamptz;
begin
  if tg_op = 'UPDATE' then
    -- public.profiles: the update holds the profile's row already.
    v_user := new.id;
  else
    if tg_table_schema = 'public' and tg_table_name = 'bookings' then
      v_user := new.customer_id;
    elsif (tg_table_schema = 'public' and tg_table_name = 'shop_members')
       or (tg_table_schema = 'platform' and tg_table_name = 'memberships') then
      v_user := new.user_id;
    elsif tg_table_schema = 'public' and tg_table_name = 'reviews' then
      -- The booking's customer, read with no lock.
      select b.customer_id into v_user
      from public.bookings b
      where b.id = new.booking_id;
    else
      raise exception 'refuse_disabled_user() on %.%', tg_table_schema, tg_table_name;
    end if;
    if v_user is null then
      return new;
    end if;
    -- The delete feeder's order: the user's row, then the profile's.
    perform 1 from platform.users where id = v_user for key share;
    perform 1 from public.profiles where id = v_user for key share;
  end if;
  -- A new statement: it sees a wipe that committed while this one waited.
  select u.disabled_at into v_disabled from platform.users u where u.id = v_user;
  if v_disabled is not null then
    raise exception 'user_disabled' using errcode = '42501';
  end if;
  return new;
end
$$;

comment on function platform_private.refuse_disabled_user() is
  'Refuses (42501 user_disabled) an insert into public.shop_members, public.bookings, platform.memberships or public.reviews (the booking''s customer), or an update of public.profiles, for a user whose platform.users row is disabled (Neon PR 2b follow-up, the review of PR 159, F1). Inserts lock the user''s row, then the profile''s, both for key share (the delete feeder''s order), then read disabled_at in a new statement; the profile update takes no lock.';

revoke all on function platform_private.refuse_disabled_user()
  from public, anon, authenticated, service_role;

-- 4. The triggers.
create trigger profiles_refuse_disabled_user
  before update on public.profiles
  for each row execute function platform_private.refuse_disabled_user();

create trigger memberships_refuse_disabled_user
  before insert on platform.memberships
  for each row execute function platform_private.refuse_disabled_user();

create trigger shop_members_refuse_disabled_user
  before insert on public.shop_members
  for each row execute function platform_private.refuse_disabled_user();

create trigger bookings_refuse_disabled_user
  before insert on public.bookings
  for each row execute function platform_private.refuse_disabled_user();

create trigger reviews_refuse_disabled_user
  before insert on public.reviews
  for each row execute function platform_private.refuse_disabled_user();

-- 5. The end check: no disabled user is still a member of a shop or has an
-- open Moto Mangos booking (the wipe's four open statuses).
do $$
declare
  v_members bigint;
  v_open bigint;
begin
  select (select count(*) from public.shop_members m
            join platform.users u on u.id = m.user_id where u.disabled_at is not null)
       + (select count(*) from platform.memberships m
            join platform.users u on u.id = m.user_id where u.disabled_at is not null)
    into v_members;
  select count(*) into v_open
  from public.bookings b
  join platform.users u on u.id = b.customer_id
  where u.disabled_at is not null
    and b.status in ('pending_vendor', 'confirmed_unpaid', 'paid', 'picked_up');
  if v_members <> 0 or v_open <> 0 then
    raise exception 'disabled users still have % member rows and % open Moto Mangos bookings',
      v_members, v_open;
  end if;
end
$$;
