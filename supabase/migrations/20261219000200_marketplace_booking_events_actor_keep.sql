-- The Neon move, PR 2e: a booking event keeps its actor. The key from
-- public.booking_events.actor_id to public.profiles changes from
-- `on delete set null` to `on delete no action`, so a user who acted on a
-- Moto Mangos booking has history, and their delete becomes a wipe and
-- disable (D4) instead of depending on the order Postgres runs its keys.
--
-- Why. The delete feeder (platform_private.handle_auth_user_deleted(),
-- 20261217000100) deletes the user's platform.users row, which cascades to
-- public.profiles. If a key refuses (23503), the feeder wipes and disables
-- the user instead; any other error refuses the delete. booking_events is
-- append-only: a trigger (booking_events_append_only) raises P0001 on any
-- update or delete, so the old set-null action on actor_id could only ever
-- raise. Postgres runs a parent's key triggers in name order, which follows
-- the order the constraints were created in, and a dump and restore can
-- change it:
--   - on Supabase, bookings_customer_id_fkey (restrict) ran first; a customer
--     with a booking got 23503 and the wipe, before the set-null was tried;
--   - on the new stack (the baseline is a pg_dump) booking_events'
--     set-null ran first and raised P0001: the same customer's delete was
--     refused;
--   - on both stacks, a shop staff member who acted on a booking event and
--     has no booking of their own was refused (P0001), never wiped.
-- With `no action` the event's row is checked, never changed: the delete is
-- refused with 23503 and the feeder wipes and disables the user, whose
-- profile row (and so the event's actor) stays. apps/platform/tests/db/
-- users-table.test.ts holds the rule (every key that acts on a user's
-- delete is pinned with its reason) and both cases, on both stacks.
--
-- `no action`, not `restrict`: both refuse with 23503 on Postgres 17, but
-- Postgres 18 reports a restrict key's refusal as 23001 (neon-move-plan.md,
-- the note on Postgres 18), which the feeder does not catch.
--
-- Nothing else changes: same name, same column, not deferrable, validated
-- when added; on update stays no action. No function, trigger, grant,
-- policy or row changes, and the generated types do not change (a key's
-- delete rule is not in them).
--
-- Locks of this migration: lock_timeout is 3 seconds, transaction-local,
-- set before the first table lock; it counts for each lock on its own. A
-- foreign key's DROP CONSTRAINT takes ACCESS EXCLUSIVE on both its tables
-- (ADD CONSTRAINT then needs only SHARE ROW EXCLUSIVE), so both are taken
-- up front at ACCESS EXCLUSIVE, with no upgrade later, in this order:
--   1. public.profiles, the parent;
--   2. then public.booking_events.
-- Every other writer that touches both reaches profiles first:
--   - the user-delete path deletes the profile (a cascade from
--     platform.users), and only then do the keys look at booking_events; the
--     wipe locks the profile's row and never writes booking_events;
--   - a booking's writer checks its key to profiles (bookings.customer_id)
--     when it inserts the booking, before any event of that booking, and an
--     event's insert checks its actor's profile row before it is written.
-- A writer that already holds booking_events and then needs profiles could
-- still meet this migration the other way round; the 3-second timeout (or
-- Postgres' deadlock check) ends that with nothing changed, and the
-- migration can be run again.
--
-- Local only until Mark says "push to staging". Older migrations are not
-- edited; supabase/baseline is not changed (the new stack loads the
-- baseline, then this migration through the runner).

-- 1. The locks, before anything else.
do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table public.profiles in access exclusive mode;
  lock table public.booking_events in access exclusive mode;
end
$$;

-- 2. What this migration expects to find: the key exactly as it is today,
-- and no other key from booking_events to profiles.
do $$
declare
  v_ok boolean;
  v_count int;
begin
  select count(*) into v_count
  from pg_constraint c
  where c.contype = 'f'
    and c.conrelid = 'public.booking_events'::regclass
    and c.confrelid = 'public.profiles'::regclass;
  if v_count <> 1 then
    raise exception 'expected 1 key from public.booking_events to public.profiles, found %', v_count;
  end if;

  select c.conkey = array[(select a.attnum from pg_attribute a
                             where a.attrelid = c.conrelid and a.attname = 'actor_id')]
     and c.confkey = array[(select a.attnum from pg_attribute a
                              where a.attrelid = c.confrelid and a.attname = 'id')]
     and c.confdeltype = 'n'
     and c.confupdtype = 'a'
     and c.confmatchtype = 's'
     and not c.condeferrable
     and c.convalidated
  into v_ok
  from pg_constraint c
  where c.conrelid = 'public.booking_events'::regclass
    and c.conname = 'booking_events_actor_id_fkey'
    and c.contype = 'f'
    and c.confrelid = 'public.profiles'::regclass;
  if v_ok is not true then
    raise exception 'public.booking_events.booking_events_actor_id_fkey: expected "FOREIGN KEY (actor_id) REFERENCES public.profiles(id) ON DELETE SET NULL", not deferrable, validated; found "%"',
      coalesce((select pg_get_constraintdef(c.oid) from pg_constraint c
                where c.conrelid = 'public.booking_events'::regclass
                  and c.conname = 'booking_events_actor_id_fkey'), '<none>');
  end if;
end
$$;

-- 3. Dropped and added again under the same name.
alter table public.booking_events
  drop constraint booking_events_actor_id_fkey,
  add constraint booking_events_actor_id_fkey
    foreign key (actor_id) references public.profiles (id)
    on delete no action;

-- 4. End check.
do $$
declare
  v_ok boolean;
begin
  select c.conkey = array[(select a.attnum from pg_attribute a
                             where a.attrelid = c.conrelid and a.attname = 'actor_id')]
     and c.confkey = array[(select a.attnum from pg_attribute a
                              where a.attrelid = c.confrelid and a.attname = 'id')]
     and c.confdeltype = 'a'
     and c.confupdtype = 'a'
     and c.confmatchtype = 's'
     and not c.condeferrable
     and c.convalidated
  into v_ok
  from pg_constraint c
  where c.conrelid = 'public.booking_events'::regclass
    and c.conname = 'booking_events_actor_id_fkey'
    and c.contype = 'f'
    and c.confrelid = 'public.profiles'::regclass;
  if v_ok is not true then
    raise exception 'booking_events_actor_id_fkey is not on delete no action, not deferrable and validated';
  end if;
end
$$;
