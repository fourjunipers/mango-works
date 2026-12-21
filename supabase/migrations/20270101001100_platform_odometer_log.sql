-- Fleet care 1 (issue 337; docs/phase-1b-plan.md §2.2; Mark's answers of
-- 20 Dec 2026): the odometer readings log.
--
-- Until now a vehicle's odometer was one column, units.current_odometer_km,
-- written by a direct update (the fleet list's quick form, the Details
-- form, move_unit()'s details). A typed value replaced the last one and
-- only the audit log remembered. From here:
--
--   platform.odometer_readings   every reading, append-only.
--   platform_private.write_odometer()   the ONE writer of
--       units.current_odometer_km and of the log. Granted to nobody.
--   platform.record_odometer()   a typed reading (source `manual`), for
--       owner, manager, staff, mechanic and the server.
--   platform_private.units_guard()   re-created: any other change of the
--       column is refused `use_record_odometer`, for every role, the
--       service role and the database's owner.
--   platform.move_unit()   re-created: its details' odometer goes through
--       the writer.
--
-- The rules (Mark, 20 Dec 2026):
--   * "When" is the reading's `at`. When none is given it is
--     clock_timestamp() read AFTER the unit's row is held, and "in the
--     future" is judged by the same clock: a call that began first but got
--     the row second is the later reading. Ties on `at` break by `seq`, an
--     identity column (insertion order), never by uuid.
--   * A reading dated before the latest live reading is logged as typed and
--     changes nothing else: the current value stays, nothing is superseded,
--     no question is asked, whatever its value.
--   * Otherwise a value below the unit's current one is answered
--     `lower_reading` (returned, with `current`; nothing written) unless
--     confirmed. Confirmed, it is a correction: `is_correction`, and every
--     live reading above it gets `superseded_by`.
--   * The same value again: a reading is logged, the unit is not touched.
--   * The unit's value changes in one UPDATE of that column alone, so the
--     audit log gets exactly one row, with who.
--   * Sold, retired and lost vehicles take readings. Gear takes none
--     (`not_a_vehicle`).
--   * A new vehicle gets a `first` reading at its value (a trigger, so
--     import_fleet() and a direct insert are covered without re-creating
--     them). Gear gets none.
--   * `job_id` has no key yet: the jobs table comes with fleet care 2. A
--     check keeps it empty until then. `check_out` and `check_in` are
--     accepted as sources and `rental_id` has its key: the entry point for
--     Phase 5, which will call the writer from inside pick_up() and
--     return_rental() with the unit's lock held.
--   * No audit trigger on the log: it is its own history (Mark, Q8).
--
-- move_unit(), as 20261124000100 left it (md5-checked below), with:
--   * `confirm_lower_odometer` an allowed details key. It must be a JSON
--     boolean and `current_odometer_km` a JSON number: anything else is
--     refused `invalid_request` (22023) in the key loop, before any lock
--     (Postgres would read the text 'yes' or the number 1 as true);
--   * the retired-product check, both times, skipped for the product the
--     unit is already on (the app now sends every Details save of a vehicle
--     here; a sold vehicle on a retired product must still save its colour);
--   * under the unit's row, straight after the stale check: the details'
--     odometer counts only when it differs from the row's (the app before
--     this change resends the value on every save: no reading, no refusal);
--     a lower one without the confirmation is answered `lower_reading` with
--     nothing written;
--   * `current_odometer_km` gone from its UPDATE of the unit; after the
--     `done` marker the writer is called (source `manual`), only when the
--     value differs. `updated_at` in the answer is then the writer's.
--   Signature, definer, search path, lock timeout and grants unchanged.
--
-- units_guard(), as 20261201000100 left it (md5-checked below), with one
-- check more, after the role block and before any lock is asked for. The
-- column stays in the "free" list, so who may record is decided by
-- record_odometer() and not by a second rule here.
--
-- Locks (root CLAUDE.md › Lock order). write_odometer() takes no advisory
-- lock. It takes the unit's row `for no key update`:
--   * called with nothing in hand (record_odometer()): it waits for the
--     row, under the function's 6-second lock timeout. It holds nothing a
--     unit-lock holder waits for, and what it takes after the row (the
--     reading's insert, the supersede updates of that unit's own readings,
--     the unit's UPDATE with its audit row) is taken by nobody who does not
--     hold that row. A booking holds the unit's row `for key share`, which
--     does not conflict.
--   * called by a transaction that holds the unit's lock (move_unit(); from
--     Phase 5, pick_up() and return_rental()): WITHOUT waiting, and a row
--     that is held is answered `try_again` (the rule "stronger only
--     nowait"). It reads pg_locks through holds_unit_lock().
-- An odometer-only UPDATE takes no product row (units_counts_after_update
-- acts on a status or product change) and no unit lock (the guard asks for
-- it on a block, a status or a place change).
--
-- This migration's own locks: CREATE TABLE with its foreign keys and CREATE
-- TRIGGER on platform.units take SHARE ROW EXCLUSIVE on platform.rentals,
-- units, users and tenants. They are taken up front in the opening block,
-- rentals BEFORE units (a swap updates rentals, then units:
-- 20270101000400), then users and tenants, under the 3-second
-- transaction-local lock timeout, so a wait fails with nothing kept (55P03)
-- and the push can be sent again. No top-level LOCK TABLE.
--
-- Back-fill: one `first` reading per vehicle (sold, retired and lost ones
-- and a value of 0 included), at its current value, dated from the unit's
-- last audited odometer change with its actor, else the unit's created_at
-- with nobody. Gear: none. No unit row is written (counted and md5-checked
-- around the insert).
--
-- Deploy rule: the app and this migration go together. That rule is what
-- covers the app before this change, on a database with this migration:
--   * its quick odometer form is a direct UPDATE of the column: refused
--     (`use_record_odometer`);
--   * its Details save WITHOUT a move (the product and place unchanged) is
--     a direct UPDATE of the unit too, with the odometer among its columns.
--     It passes when the odometer is unchanged (the guard sees no change of
--     the column) and is refused `use_record_odometer`, the whole save, when
--     the odometer changed;
--   * its Details save WITH a move goes through move_unit() and still
--     works: the same value resent writes nothing, a changed value is
--     logged, and a lower one is answered `lower_reading`, which that app
--     shows as a failed save.
-- The app after this change, on a database without this migration, has no
-- record_odometer().
--
-- Written once for Supabase and Neon: no auth.*, no extension, no role
-- setting. Who is calling is read through platform_private.app_uid() and
-- app_role().

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.rentals in share row exclusive mode;
  lock table platform.units in share row exclusive mode;
  lock table platform.users in share row exclusive mode;
  lock table platform.tenants in share row exclusive mode;
end
$$;

-- 0. Each re-created function is as its latest migration left it -------------------------------
-- units_guard(): 20261201000100. move_unit(): 20261124000100.
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in
    select * from (values
      ('platform_private.units_guard()', '154d4fa99e5f45e6d584366097c892a8'),
      ('platform.move_unit(uuid,uuid,uuid,uuid,integer,timestamp with time zone,jsonb)',
        'e92b87b9788430e4e1b1dcffb0599a92')
    ) as t(name, md5)
  loop
    if to_regprocedure(v.name) is null then
      raise exception '% is missing', v.name;
    end if;
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.md5 then
      raise exception '% is not the body its latest migration left (md5 %, expected %)',
        v.name, v_md5, v.md5;
    end if;
  end loop;
end;
$guard$;

-- 1. The log ------------------------------------------------------------------------------------
create table platform.odometer_readings (
  id uuid primary key default gen_random_uuid(),
  -- Insertion order: the tie-break for two readings with the same `at`.
  seq bigint generated always as identity,
  tenant_id uuid not null references platform.tenants (id) on delete cascade,
  unit_id uuid not null,
  km numeric(9, 1) not null constraint odometer_readings_km_not_negative check (km >= 0),
  source text not null constraint odometer_readings_source check (
    source in ('first', 'manual', 'service', 'check_out', 'check_in')),
  at timestamptz not null,
  is_correction boolean not null default false,
  superseded_by uuid,
  -- The jobs table comes with fleet care 2, and its key with it.
  job_id uuid constraint odometer_readings_job_later check (job_id is null),
  rental_id uuid,
  recorded_by uuid constraint odometer_readings_recorded_by_fkey
    references platform.users (id),
  note text constraint odometer_readings_note_length check (char_length(note) <= 500),
  created_at timestamptz not null default now(),
  constraint odometer_readings_tenant_id_id_key unique (tenant_id, id),
  constraint odometer_readings_seq_key unique (seq),
  constraint odometer_readings_unit_fkey foreign key (tenant_id, unit_id)
    references platform.units (tenant_id, id) on delete cascade,
  constraint odometer_readings_superseded_by_fkey foreign key (tenant_id, superseded_by)
    references platform.odometer_readings (tenant_id, id),
  constraint odometer_readings_rental_fkey foreign key (tenant_id, rental_id)
    references platform.rentals (tenant_id, id),
  constraint odometer_readings_not_its_own check (superseded_by <> id)
);

comment on table platform.odometer_readings is
  'Every odometer reading of a vehicle, append-only. Written only by platform_private.write_odometer(), the first-reading trigger on units and the back-fill.';

-- One `first` reading per unit.
create unique index odometer_readings_one_first
  on platform.odometer_readings (unit_id) where source = 'first';
-- The latest live reading of a unit; a unit's history.
create index odometer_readings_unit_latest
  on platform.odometer_readings (unit_id, at desc, seq desc) where superseded_by is null;
create index odometer_readings_unit_seq on platform.odometer_readings (unit_id, seq);
-- The keys' own indexes.
create index odometer_readings_tenant on platform.odometer_readings (tenant_id);
create index odometer_readings_superseded_by
  on platform.odometer_readings (superseded_by) where superseded_by is not null;
create index odometer_readings_rental
  on platform.odometer_readings (rental_id) where rental_id is not null;
create index odometer_readings_recorded_by
  on platform.odometer_readings (recorded_by) where recorded_by is not null;

alter table platform.odometer_readings enable row level security;

-- Everyone in the shop but a driver reads it. Nobody writes it directly.
create policy "Shop staff read odometer readings" on platform.odometer_readings
  for select to authenticated
  using (
    tenant_id = any ((
      select platform_private.my_tenant_ids(
        '{owner,manager,staff,mechanic}'::platform.platform_role[])
    )::uuid[])
  );

revoke all on table platform.odometer_readings from public, anon, authenticated, service_role;
grant select on table platform.odometer_readings to authenticated, service_role;
revoke all on sequence platform.odometer_readings_seq_seq
  from public, anon, authenticated, service_role;

-- Append-only, for the database's owner too: a row changes once, when a
-- correction supersedes it, and in that column alone.
create function platform_private.odometer_readings_guard()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if old.superseded_by is null and new.superseded_by is not null
    and (to_jsonb(new) - 'superseded_by') = (to_jsonb(old) - 'superseded_by')
  then
    return new;
  end if;
  raise exception 'odometer_readings_append_only' using errcode = 'P0001';
end;
$function$;

revoke all on function platform_private.odometer_readings_guard()
  from public, anon, authenticated, service_role;

create trigger odometer_readings_guard
before update on platform.odometer_readings
for each row execute function platform_private.odometer_readings_guard();

-- 2. The one writer ----------------------------------------------------------------------------
create function platform_private.write_odometer(
  p_tenant_id uuid,
  p_unit_id uuid,
  p_km numeric,
  p_source text,
  p_at timestamp with time zone default null,
  p_job_id uuid default null,
  p_rental_id uuid default null,
  p_confirm_lower boolean default false,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_unit platform.units%rowtype;
  v_now timestamptz;
  v_at timestamptz;
  v_latest_at timestamptz;
  v_id uuid;
  v_correction boolean := false;
  v_moved boolean := false;
  v_updated_at timestamptz;
begin
  if p_tenant_id is null or p_unit_id is null
    or p_km is null or p_km < 0 or p_km > 99999999.9 or p_km <> round(p_km, 1)
    or p_source is null
    or p_source not in ('manual', 'service', 'check_out', 'check_in')
    or char_length(p_note) > 500
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  -- The unit's row. A caller that holds the unit's lock never waits for it
  -- (root CLAUDE.md › Lock order: stronger than key share only nowait); a
  -- caller with nothing in hand waits, under this function's lock timeout.
  if platform_private.holds_unit_lock(p_unit_id) then
    begin
      select * into v_unit
      from platform.units u
      where u.id = p_unit_id and u.tenant_id = p_tenant_id
      for no key update nowait;
    exception
      when lock_not_available then
        return jsonb_build_object('ok', false, 'reason', 'try_again');
    end;
  else
    select * into v_unit
    from platform.units u
    where u.id = p_unit_id and u.tenant_id = p_tenant_id
    for no key update;
  end if;
  -- Not found, or another shop's: the same answer.
  if v_unit.id is null then
    raise exception 'unit_not_found' using errcode = 'P0001';
  end if;
  if v_unit.product_type <> 'vehicle' then
    raise exception 'not_a_vehicle' using errcode = '22023';
  end if;

  -- The clock, read with the row held: readings of one unit are stamped in
  -- the order they get the row, whenever their transactions began.
  v_now := clock_timestamp();
  v_at := coalesce(p_at, v_now);
  if v_at > v_now then
    raise exception 'reading_in_future' using errcode = '22023';
  end if;

  select r.at into v_latest_at
  from platform.odometer_readings r
  where r.unit_id = p_unit_id and r.superseded_by is null
  order by r.at desc, r.seq desc
  limit 1;

  -- Dated before the latest: logged as typed, and nothing else.
  if v_latest_at is not null and v_at < v_latest_at then
    insert into platform.odometer_readings (
      tenant_id, unit_id, km, source, at, job_id, rental_id, recorded_by, note)
    values (
      p_tenant_id, p_unit_id, p_km, p_source, v_at, p_job_id, p_rental_id,
      (select platform_private.app_uid()), p_note)
    returning id into v_id;
    return jsonb_build_object(
      'ok', true, 'reading_id', v_id, 'current', v_unit.current_odometer_km,
      'moved', false, 'correction', false, 'updated_at', v_unit.updated_at);
  end if;

  if p_km < v_unit.current_odometer_km then
    if p_confirm_lower is not true then
      return jsonb_build_object(
        'ok', false, 'reason', 'lower_reading',
        'current', v_unit.current_odometer_km);
    end if;
    v_correction := true;
  end if;

  insert into platform.odometer_readings (
    tenant_id, unit_id, km, source, at, is_correction, job_id, rental_id,
    recorded_by, note)
  values (
    p_tenant_id, p_unit_id, p_km, p_source, v_at, v_correction, p_job_id,
    p_rental_id, (select platform_private.app_uid()), p_note)
  returning id into v_id;

  if v_correction then
    update platform.odometer_readings r
    set superseded_by = v_id
    where r.unit_id = p_unit_id
      and r.superseded_by is null
      and r.km > p_km
      and r.id <> v_id;
  end if;

  v_updated_at := v_unit.updated_at;
  if p_km is distinct from v_unit.current_odometer_km then
    -- The one statement that changes the column: units_guard lets it
    -- through for this unit only, between the two lines that set the marker.
    perform set_config('platform.writing_odometer', p_unit_id::text, true);
    update platform.units u
    set current_odometer_km = p_km
    where u.id = p_unit_id
    returning u.updated_at into v_updated_at;
    perform set_config('platform.writing_odometer', '', true);
    v_moved := true;
  end if;

  return jsonb_build_object(
    'ok', true, 'reading_id', v_id, 'current', p_km,
    'moved', v_moved, 'correction', v_correction, 'updated_at', v_updated_at);
end;
$function$;

revoke all on function platform_private.write_odometer(
  uuid, uuid, numeric, text, timestamp with time zone, uuid, uuid, boolean, text)
  from public, anon, authenticated, service_role;

-- 3. A typed reading ---------------------------------------------------------------------------
create function platform.record_odometer(
  p_tenant_id uuid,
  p_unit_id uuid,
  p_km numeric,
  p_at timestamp with time zone default null,
  p_confirm_lower boolean default false,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if (select platform_private.app_role()) is distinct from 'service_role'
    and not platform_private.has_role(
      p_tenant_id, '{owner,manager,staff,mechanic}'::platform.platform_role[])
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  return platform_private.write_odometer(
    p_tenant_id, p_unit_id, p_km, 'manual', p_at, null, null, p_confirm_lower, p_note);
end;
$function$;

revoke all on function platform.record_odometer(
  uuid, uuid, numeric, timestamp with time zone, boolean, text)
  from public, anon, authenticated, service_role;
grant execute on function platform.record_odometer(
  uuid, uuid, numeric, timestamp with time zone, boolean, text)
  to authenticated, service_role;

-- 4. units_guard: as 20261201000100 left it, with the odometer's one writer --------------------
create or replace function platform_private.units_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_role platform.platform_role;
  v_free text[] := array['current_odometer_km', 'status', 'updated_at'];
  v_changed text;
begin
  if new.product_type = 'gear' then
    v_free := v_free || array['problem_on', 'expected_back', 'problem_notes'];
  end if;

  if (select platform_private.app_uid()) is not null then
    v_role := platform_private.my_role(new.tenant_id);
    if v_role is null or v_role not in ('owner', 'manager') then
      -- A lost unit's problem line (the day, the notes) is for whoever may
      -- mark a unit lost: the rule update_unit_problem() has. A mechanic
      -- edits the line of a unit in repair, not of a lost one.
      if new.product_type = 'gear' and old.status = 'lost'
        and (v_role is null or v_role <> all (platform_private.gear_roles('mark_lost')))
        and (new.problem_on, new.expected_back, new.problem_notes)
          is distinct from (old.problem_on, old.expected_back, old.problem_notes)
      then
        raise exception 'role_not_allowed' using errcode = '42501';
      end if;
      if (to_jsonb(new) - v_free) is distinct from (to_jsonb(old) - v_free) then
        raise exception 'only_owner_or_manager' using errcode = '42501';
      end if;
      if new.status is distinct from old.status then
        if old.status in ('active', 'maintenance') and new.status in ('active', 'maintenance') then
          null;
        elsif old.status in ('active', 'maintenance') and new.status = 'lost' then
          if v_role is distinct from 'staff' then
            raise exception 'role_not_allowed' using errcode = '42501';
          end if;
        else
          raise exception 'only_owner_or_manager' using errcode = '42501';
        end if;
      end if;
    end if;
  end if;

  -- The odometer: only inside platform_private.write_odometer(), and only
  -- for the unit it is writing right now. For every role, the service role
  -- and the database's owner. Before any lock is asked for.
  if new.current_odometer_km is distinct from old.current_odometer_km
    and nullif(current_setting('platform.writing_odometer', true), '')
      is distinct from new.id::text
  then
    raise exception 'use_record_odometer' using errcode = 'P0001';
  end if;

  -- Another product: only inside move_unit(), and only for the unit it is
  -- moving right now. Before any lock is asked for.
  if new.product_id <> old.product_id
    and nullif(current_setting('platform.moving_unit', true), '')
      is distinct from new.id::text
  then
    raise exception 'use_move_unit' using errcode = 'P0001';
  end if;

  -- Sold, retired or lost: one unit per transaction, unless the transaction
  -- holds every such unit's lock already. Before this unit's lock is asked
  -- for, so a refused statement has taken no second lock.
  if (new.status in ('sold', 'retired') and old.status not in ('sold', 'retired'))
    or (new.status = 'lost' and old.status <> 'lost')
  then
    v_changed := nullif(current_setting('platform.unit_status_change', true), '');
    if platform_private.holds_unit_lock(new.id) then
      -- Held already. Fine beside other held units, and for the one unit
      -- this trigger locked itself a moment ago; not beside another one.
      if v_changed is null then
        perform set_config('platform.unit_status_change', 'held', true);
      elsif v_changed not in ('held', new.id::text) then
        raise exception 'one_unit_status_change' using errcode = 'P0001';
      end if;
    else
      if v_changed is not null then
        raise exception 'one_unit_status_change' using errcode = 'P0001';
      end if;
      perform set_config('platform.unit_status_change', new.id::text, true);
    end if;
  end if;

  -- Selling or retiring: its future blocks must be moved or ended first.
  if new.status in ('sold', 'retired') and old.status not in ('sold', 'retired') then
    -- Wait for anyone writing this bike's blocks right now (same lock as
    -- unit_blocks_guard), so the check below sees what they saved.
    perform pg_advisory_xact_lock(
      platform_private.unit_lock_class(), platform_private.unit_lock_key(new.id));
    -- Not while it is out (picked up, not returned), even past its end: a
    -- late return must never fail (decision 7), and a sold or retired
    -- unit's block can't be lengthened. A bike that is missing is marked
    -- lost instead (Mark, 30 Nov 2026; review of PR 94).
    if exists (
      select 1 from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      where b.unit_id = new.id and r.state = 'out'
    ) then
      raise exception 'unit_is_out' using errcode = 'P0001';
    end if;
    if exists (
      select 1 from platform.unit_blocks b
      where b.unit_id = new.id and (upper_inf(b.period) or upper(b.period) > now())
    ) then
      raise exception 'unit_has_future_blocks' using errcode = 'P0001';
    end if;
  end if;

  -- Lost, at any time: while it is out, and with bookings ahead. Its
  -- bookings keep their blocks (they are at risk; staff move them); its
  -- downtime from now on is cleared.
  if new.status = 'lost' and old.status <> 'lost' then
    perform pg_advisory_xact_lock(
      platform_private.unit_lock_class(), platform_private.unit_lock_key(new.id));
    delete from platform.unit_blocks b
    where b.unit_id = new.id and b.kind = 'downtime' and lower(b.period) >= now();
    update platform.unit_blocks b
    set period = tstzrange(lower(b.period), now(), '[)')
    where b.unit_id = new.id and b.kind = 'downtime'
      and (upper_inf(b.period) or upper(b.period) > now());
    new.expected_back := null;
  end if;

  -- Another product or another place: its bookings must be there already.
  -- move_unit() takes them there first; a place change made any other way
  -- is refused while a booking still names where the unit was. It reads the
  -- unit's blocks, so it waits for anyone writing them (the same lock).
  if new.product_id <> old.product_id or new.location_id <> old.location_id then
    perform pg_advisory_xact_lock(
      platform_private.unit_lock_class(), platform_private.unit_lock_key(new.id));
    if exists (
      select 1
      from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      where b.unit_id = new.id
        and (upper_inf(b.period) or upper(b.period) > now())
        and r.state in ('held', 'reserved', 'out')
        and (r.product_id <> new.product_id or r.location_id <> new.location_id)
    ) then
      raise exception 'unit_has_bookings' using errcode = 'P0001';
    end if;
  end if;

  if old.status = 'lost' and new.status <> 'lost' then
    new.problem_on := null;
    new.expected_back := null;
    new.problem_notes := null;
  end if;
  return new;
end;
$function$;

-- 5. move_unit: as 20261124000100 left it, with the odometer through the writer ----------------
create or replace function platform.move_unit(
  p_tenant_id uuid,
  p_unit_id uuid,
  p_product_id uuid,
  p_location_id uuid,
  p_expected_bookings integer default null,
  p_expected_updated_at timestamp with time zone default null,
  p_details jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_key text;
  v_unit platform.units%rowtype;
  v_from_product uuid;
  v_from_location uuid;
  v_product_ids uuid[];
  v_location_ids uuid[];
  v_r platform.reservations%rowtype;
  v_new_id uuid;
  v_moved uuid[] := '{}';
  v_booking record;
  v_bookings integer;
  v_updated_at timestamptz;
  v_km numeric;
  v_writes_odometer boolean := false;
  v_written jsonb;
begin
  if (select platform_private.app_role()) is distinct from 'service_role'
    and not platform_private.has_role(
      p_tenant_id, '{owner,manager}'::platform.platform_role[])
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  -- One call per transaction, whatever the first one answered: the marker
  -- is 'started', then the unit being moved, then 'done'.
  if nullif(current_setting('platform.moving_unit', true), '') is not null then
    raise exception 'one_move_per_transaction' using errcode = 'P0001';
  end if;
  perform set_config('platform.moving_unit', 'started', true);
  if p_unit_id is null or p_product_id is null or p_location_id is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if p_details is not null then
    if jsonb_typeof(p_details) <> 'object' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    for v_key in select jsonb_object_keys(p_details) loop
      if v_key not in (
        'plate', 'plate_pending', 'frame_number', 'engine_number', 'colour',
        'model_year', 'notes', 'current_odometer_km', 'confirm_lower_odometer'
      ) then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      -- The two odometer keys by their JSON type, before any lock: the
      -- confirmation is true or false and nothing Postgres would read as
      -- one ('yes', 1), the reading a number.
      if v_key = 'confirm_lower_odometer'
        and jsonb_typeof(p_details -> v_key) is distinct from 'boolean'
      then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      if v_key = 'current_odometer_km'
        and jsonb_typeof(p_details -> v_key) is distinct from 'number'
      then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end loop;
  end if;

  -- Not found, or another shop's: the same answer.
  select * into v_unit
  from platform.units u
  where u.id = p_unit_id and u.tenant_id = p_tenant_id;
  if not found then
    raise exception 'unit_not_found' using errcode = 'P0001';
  end if;
  -- A retired product takes no unit. The product the unit is already on is
  -- not asked: a vehicle that stays where it is (a sold one on a retired
  -- product, say) saves its details.
  if not exists (
    select 1 from platform.products p
    where p.id = p_product_id and p.tenant_id = p_tenant_id
      and (p.retired_at is null or p.id = v_unit.product_id)
  ) then
    raise exception 'product_not_found' using errcode = 'P0001';
  end if;
  -- A scooter can't become a helmet.
  if not exists (
    select 1 from platform.products p
    where p.id = p_product_id and p.type = v_unit.product_type
  ) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if not exists (
    select 1 from platform.locations l
    where l.id = p_location_id and l.tenant_id = p_tenant_id
  ) then
    raise exception 'location_not_found' using errcode = 'P0001';
  end if;

  -- 1. Product-and-location locks: where it is, where it goes, and whatever
  -- its bookings name, sorted once.
  select array_agg(x.product_id), array_agg(x.location_id)
  into v_product_ids, v_location_ids
  from (
    select v_unit.product_id as product_id, v_unit.location_id as location_id
    union
    select p_product_id, p_location_id
    union
    select r.product_id, r.location_id
    from platform.unit_blocks b
    join platform.reservations r on r.id = b.reservation_id
    where b.unit_id = p_unit_id
  ) x;
  perform platform_private.lock_products_stock(v_product_ids, v_location_ids);

  -- 2. The unit's lock.
  perform platform_private.lock_units(array[p_unit_id]);

  -- 3. Rows: the unit, without waiting, then the products in id order.
  begin
    select * into v_unit
    from platform.units u
    where u.id = p_unit_id
    for no key update nowait;
  exception
    when lock_not_available then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
  end;
  if v_unit.id is null or not exists (
    select 1 from platform.units u where u.id = p_unit_id
  ) then
    raise exception 'unit_not_found' using errcode = 'P0001';
  end if;
  if p_expected_updated_at is not null and v_unit.updated_at <> p_expected_updated_at then
    return jsonb_build_object('ok', false, 'reason', 'stale');
  end if;
  v_from_product := v_unit.product_id;
  v_from_location := v_unit.location_id;

  -- The odometer, read under the unit's row. Only a value that differs from
  -- the row's is a reading (a form that sends the same value again writes
  -- none). A lower one is asked about before anything is written.
  if p_details ? 'current_odometer_km' then
    v_km := (p_details ->> 'current_odometer_km')::numeric;
    v_writes_odometer := v_km is distinct from v_unit.current_odometer_km;
    if v_writes_odometer and v_km < v_unit.current_odometer_km
      and coalesce((p_details ->> 'confirm_lower_odometer')::boolean, false) is not true
    then
      return jsonb_build_object(
        'ok', false, 'reason', 'lower_reading',
        'current', v_unit.current_odometer_km);
    end if;
  end if;

  -- Both products at once, in id order, at the strongest strength this
  -- transaction needs: the unit's triggers below ask for nothing stronger.
  perform 1 from platform.products p
  where p.id in (v_from_product, p_product_id)
  order by p.id
  for no key update;
  if not exists (
    select 1 from platform.products p
    where p.id = p_product_id and p.tenant_id = p_tenant_id
      and (p.retired_at is null or p.id = v_from_product)
  ) then
    raise exception 'product_not_found' using errcode = 'P0001';
  end if;

  -- Under the locks. The unit was somewhere else when the locks were chosen,
  -- or one of its bookings names a product that was not locked: start again.
  if exists (
      select 1
      from (
        select v_from_product as product_id, v_from_location as location_id
        union
        select r.product_id, r.location_id
        from platform.unit_blocks b
        join platform.reservations r on r.id = b.reservation_id
        where b.unit_id = p_unit_id
      ) needed
      where not exists (
        select 1 from unnest(v_product_ids, v_location_ids) t(product_id, location_id)
        where t.product_id = needed.product_id and t.location_id = needed.location_id
      )
    )
  then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;

  -- The bookings the person was warned about: the ones that hold this unit
  -- from now on.
  select count(distinct r.booking_id) into v_bookings
  from platform.reservations r
  where r.state in ('held', 'reserved', 'out')
    and exists (
      select 1 from platform.unit_blocks b
      where b.reservation_id = r.id and b.unit_id = p_unit_id
        and (upper_inf(b.period) or upper(b.period) > now())
    );
  if p_expected_bookings is not null and v_bookings <> p_expected_bookings then
    return jsonb_build_object(
      'ok', false, 'reason', 'bookings_changed', 'bookings', v_bookings);
  end if;

  -- Where it already is: no booking moves, and with no details to save
  -- there is nothing to write.
  if v_from_product = p_product_id and v_from_location = p_location_id then
    v_bookings := 0;
    if p_details is null or (p_details - 'confirm_lower_odometer') = '{}'::jsonb then
      return jsonb_build_object(
        'ok', true, 'unit_id', p_unit_id, 'bookings', 0,
        'reservation_ids', '[]'::jsonb, 'updated_at', v_unit.updated_at);
    end if;
  end if;

  -- The reservations follow, in id order.
  for v_r in
    select r.*
    from platform.reservations r
    where r.state in ('held', 'reserved', 'out')
      and (r.product_id <> p_product_id or r.location_id <> p_location_id)
      and exists (
        select 1 from platform.unit_blocks b
        where b.reservation_id = r.id and b.unit_id = p_unit_id
          and (upper_inf(b.period) or upper(b.period) > now())
      )
    order by r.id
    for update of r
  loop
    if v_r.quantity = 1 then
      update platform.reservations r
      set product_id = p_product_id, location_id = p_location_id
      where r.id = v_r.id;
      v_new_id := v_r.id;
    else
      -- A row for several units: this unit's part becomes a row of its own,
      -- in the same booking and the same rental.
      insert into platform.reservations (
        tenant_id, booking_id, parent_id, product_id, product_type, location_id,
        starts_at, ends_at, block_period, quantity, shortage, channel, mode, state,
        hold_expires_at, created_by, rental_id
      )
      values (
        v_r.tenant_id, v_r.booking_id, v_r.parent_id, p_product_id, v_r.product_type,
        p_location_id, v_r.starts_at, v_r.ends_at, v_r.block_period, 1, 0,
        v_r.channel, v_r.mode, v_r.state, v_r.hold_expires_at, v_r.created_by,
        v_r.rental_id
      )
      returning id into v_new_id;
      update platform.unit_blocks b
      set reservation_id = v_new_id
      where b.reservation_id = v_r.id and b.unit_id = p_unit_id;
      update platform.reservations r
      set quantity = r.quantity - 1
      where r.id = v_r.id;
    end if;
    v_moved := v_moved || v_new_id;
  end loop;

  -- The unit itself, with the rest of the form in the same statement. Its
  -- guard finds every booking already where it is going, and lets the
  -- product change through for this unit only, between the two lines that
  -- set the marker. Anything this refuses (a plate another vehicle has,
  -- say) undoes the whole call.
  perform set_config('platform.moving_unit', p_unit_id::text, true);
  update platform.units u
  set product_id = p_product_id,
    location_id = p_location_id,
    plate = case when p_details ? 'plate' then p_details ->> 'plate' else u.plate end,
    plate_pending = case when p_details ? 'plate_pending'
      then (p_details ->> 'plate_pending')::boolean else u.plate_pending end,
    frame_number = case when p_details ? 'frame_number'
      then p_details ->> 'frame_number' else u.frame_number end,
    engine_number = case when p_details ? 'engine_number'
      then p_details ->> 'engine_number' else u.engine_number end,
    colour = case when p_details ? 'colour' then p_details ->> 'colour' else u.colour end,
    model_year = case when p_details ? 'model_year'
      then (p_details ->> 'model_year')::integer else u.model_year end,
    notes = case when p_details ? 'notes' then p_details ->> 'notes' else u.notes end
  where u.id = p_unit_id
  returning u.updated_at into v_updated_at;
  perform set_config('platform.moving_unit', 'done', true);

  -- The odometer goes through its one writer, after the move: a reading in
  -- the log, and the unit's value in a statement of its own. This call holds
  -- the unit's lock and its row, so the writer waits for nothing.
  if v_writes_odometer then
    v_written := platform_private.write_odometer(
      p_tenant_id, p_unit_id, v_km, 'manual', null, null, null,
      coalesce((p_details ->> 'confirm_lower_odometer')::boolean, false), null);
    if (v_written ->> 'ok')::boolean is not true then
      -- Not reachable under this call's locks; nothing half-saved if it is.
      raise exception 'odometer_not_written: %', v_written using errcode = 'P0001';
    end if;
    v_updated_at := (v_written ->> 'updated_at')::timestamptz;
  end if;

  -- One event per booking.
  for v_booking in
    select r.booking_id, array_agg(r.id order by r.id) as ids
    from platform.reservations r
    where r.id = any (v_moved)
    group by r.booking_id
    order by r.booking_id
  loop
    perform platform_private.audit(
      p_tenant_id, 'bookings', v_booking.booking_id::text, 'move', null,
      jsonb_build_object(
        'unit_id', p_unit_id,
        'reservation_ids', to_jsonb(v_booking.ids),
        'from', jsonb_build_object(
          'product_id', v_from_product, 'location_id', v_from_location),
        'to', jsonb_build_object(
          'product_id', p_product_id, 'location_id', p_location_id)));
  end loop;

  return jsonb_build_object(
    'ok', true,
    'unit_id', p_unit_id,
    'bookings', v_bookings,
    'reservation_ids', to_jsonb(v_moved),
    'updated_at', v_updated_at);
exception
  when deadlock_detected then
    -- Everything this call did is undone, the marker with it: set it again,
    -- so that this answer too closes the transaction to a second call.
    perform set_config('platform.moving_unit', 'done', true);
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- 6. Back-fill: one first reading per vehicle ---------------------------------------------------
do $backfill$
declare
  v_units bigint;
  v_md5 text;
  v_units_after bigint;
  v_md5_after text;
  v_vehicles bigint;
  v_written bigint;
begin
  select count(*), md5(coalesce(string_agg(u::text, '|' order by u.id), ''))
  into v_units, v_md5
  from platform.units u;
  select count(*) into v_vehicles from platform.units u where u.product_type = 'vehicle';

  insert into platform.odometer_readings (
    tenant_id, unit_id, km, source, at, recorded_by)
  select u.tenant_id, u.id, u.current_odometer_km, 'first',
    least(coalesce(a.at, u.created_at), now()),
    (select p.id from platform.users p where p.id = a.actor)
  from platform.units u
  left join lateral (
    select e.at, e.actor
    from platform.audit_events e
    where e.tenant_id = u.tenant_id
      and e.entity = 'units'
      and e.entity_id = u.id::text
      and e.action = 'update'
      and e.after ? 'current_odometer_km'
    order by e.id desc
    limit 1
  ) a on true
  where u.product_type = 'vehicle'
  order by u.created_at, u.id;
  get diagnostics v_written = row_count;

  select count(*), md5(coalesce(string_agg(u::text, '|' order by u.id), ''))
  into v_units_after, v_md5_after
  from platform.units u;

  if v_written <> v_vehicles then
    raise exception 'back-fill: % first readings for % vehicles', v_written, v_vehicles;
  end if;
  if v_units_after <> v_units or v_md5_after is distinct from v_md5 then
    raise exception 'back-fill: a unit row changed (% rows before, % after)',
      v_units, v_units_after;
  end if;
end;
$backfill$;

-- 7. A new vehicle's first reading -------------------------------------------------------------
create function platform_private.units_first_reading()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  insert into platform.odometer_readings (
    tenant_id, unit_id, km, source, at, recorded_by)
  values (
    new.tenant_id, new.id, new.current_odometer_km, 'first',
    least(new.created_at, now()), (select platform_private.app_uid()));
  return null;
end;
$function$;

revoke all on function platform_private.units_first_reading()
  from public, anon, authenticated, service_role;

create trigger units_first_reading
after insert on platform.units
for each row
when (new.product_type = 'vehicle')
execute function platform_private.units_first_reading();

-- 8. End check ----------------------------------------------------------------------------------
do $check$
declare
  v record;
  v_oid oid;
  v_bad bigint;
begin
  -- Every vehicle: exactly one first reading, equal to its current value;
  -- gear: no reading at all.
  select count(*) into v_bad
  from platform.units u
  where u.product_type = 'vehicle'
    and (select count(*) from platform.odometer_readings r
         where r.unit_id = u.id and r.source = 'first' and r.km = u.current_odometer_km
           and r.tenant_id = u.tenant_id) <> 1;
  if v_bad > 0 then
    raise exception '% vehicles without their one first reading', v_bad;
  end if;
  if (select count(*) from platform.odometer_readings)
    <> (select count(*) from platform.units u where u.product_type = 'vehicle')
  then
    raise exception 'readings and vehicles differ in number';
  end if;

  -- The table: row security on, one policy, read-only for the API roles.
  if not (select c.relrowsecurity from pg_class c
          where c.oid = 'platform.odometer_readings'::regclass)
    or (select count(*) from pg_policy p
        where p.polrelid = 'platform.odometer_readings'::regclass) <> 1
  then
    raise exception 'odometer_readings: row security off, or not exactly one policy';
  end if;
  if (
    select array_agg(a.grantee::regrole::text || ' ' || a.privilege_type
      order by a.grantee::regrole::text, a.privilege_type)
    from pg_class c, aclexplode(c.relacl) a
    where c.oid = 'platform.odometer_readings'::regclass and a.grantee <> c.relowner
  ) is distinct from array['authenticated SELECT', 'service_role SELECT']
  then
    raise exception 'odometer_readings: grants are not SELECT for authenticated and service_role alone';
  end if;

  -- The functions: definers, pinned, and executable by exactly who they
  -- should be (grantees besides the owner).
  for v in
    select * from (values
      ('platform_private.write_odometer(uuid,uuid,numeric,text,timestamp with time zone,uuid,uuid,boolean,text)',
        array['lock_timeout=6s', 'search_path=""'], true, array[]::text[]),
      ('platform.record_odometer(uuid,uuid,numeric,timestamp with time zone,boolean,text)',
        array['lock_timeout=6s', 'search_path=""'], true,
        array['authenticated', 'service_role']),
      ('platform.move_unit(uuid,uuid,uuid,uuid,integer,timestamp with time zone,jsonb)',
        array['lock_timeout=6s', 'search_path=""'], true,
        array['authenticated', 'service_role']),
      ('platform_private.units_guard()', array['search_path=""'], true, array[]::text[]),
      ('platform_private.units_first_reading()', array['search_path=""'], true,
        array[]::text[]),
      ('platform_private.odometer_readings_guard()', array['search_path=""'], false,
        array[]::text[])
    ) as t(name, config, definer, grantees)
  loop
    v_oid := to_regprocedure(v.name);
    if v_oid is null or not exists (
      select from pg_proc p
      where p.oid = v_oid
        and p.prosecdef = v.definer
        and (select array_agg(c order by c) from unnest(p.proconfig) c) = v.config
        and p.proacl is not null
        and coalesce((
          select array_agg(distinct a.grantee::regrole::text order by a.grantee::regrole::text)
          from aclexplode(p.proacl) a
          where a.grantee <> p.proowner), array[]::text[]) = v.grantees
    ) then
      raise exception '%: missing, not pinned, or executable by someone it should not be',
        v.name;
    end if;
  end loop;
end
$check$;
