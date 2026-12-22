-- Check-out PR 1 (SPEC › Check-out and check-in, the Free tier): what a
-- vehicle's odometer and fuel gauge showed when it was handed over and when
-- it came back. The database only: no app code sends the new keys yet.
--
--   platform.inspections   one row per vehicle and hand-over ("out" or "in"):
--       the reading as staff typed it (in the shop's unit) and in km, the
--       fuel in eighths, or why there is no reading. It names the odometer
--       log's row for that reading. Append-only: a row is voided once, when
--       the hand-over is undone, and never changed otherwise.
--
--   platform_private.check_request()   the shape of the new request keys,
--       before any cast or lock (invalid_request, 22023).
--   platform_private.write_checks()    the rows, and the calls of the
--       odometer's one writer, platform_private.write_odometer().
--
-- Re-created, each behind an md5 guard on the body it had (signature,
-- definer, search path, the 6-second lock timeout and grants unchanged):
--   platform.pick_up()        takes "checks": one entry per vehicle rental.
--   platform.return_rental()  takes "check_in": one object, for the rental
--       the call names.
--   platform.revert_pickup()  voids the check-out record of the reservation
--       it undoes (the vehicle the rental has now; after a swap the old
--       vehicle's records stay).
--   platform.revert_return()  voids the check-in records of the reservations
--       it opens again.
--
-- The new keys are optional. Without them each function answers, refuses and
-- audits what it did before; the one difference is a row for each vehicle
-- handed over or taken back, with no reading and no reason ("No reading"),
-- and nothing in the odometer log.
--
-- One entry:
--   {"rental_id": uuid,          only in "checks", and needed there
--    "odometer_km": 12240.0,     the reading in km; the three go together
--    "odometer_typed": 12240.0,  as typed, in the shop's unit
--    "odometer_unit": "km",      "km" or "mi"
--    "fuel": 6,                  eighths, 0 to 8; null or left out: none
--    "confirm_lower": true,      "yes, lower than the last reading"
--    "no_reading_reason": "…"}   instead of the reading, 1 to 200 characters
-- A key sent as null is invalid_request, except "fuel".
--
-- New refusals, returned with nothing written, after the function's own:
--   check_mismatch  an entry for a rental this call does not hand over, or
--                   for one that is not a vehicle;
--   check_missing   (pick_up() alone) "checks" was sent and a vehicle with a
--                   unit has no entry;
--   try_again       the entry's unit is not the shop's any more, or the
--                   vehicle's row is held by someone else;
--   lower_reading   with rental_id, unit_id and current: asked by the
--                   writer's own two comparisons. A reading dated before the
--                   vehicle's latest is only logged, and never asked about.
-- In pick_up(), "blocked" and "before_pickup_time" come between try_again
-- and lower_reading, where they were.
--
-- Miles: km = round(typed × 1.609344, 1), exactly, in numeric. The same as
-- toKm() in apps/platform/lib/distance.ts (pinned by a sweep).
--
-- Where each function takes its locks (root CLAUDE.md › Lock order; no new
-- class and no new order):
--   * pick_up(): the product-and-location locks (lock_order_stock()), the
--     units' locks (lock_units()), the order's row `for no key update`, the
--     run-out hold settled, everything read again; then the unit rows in one
--     pass in id order, each once: a unit that gets a reading `for no key
--     update nowait` (held by someone: try_again), every other `for key
--     share`; then the clock. Then it writes: the rentals' rows, the
--     reservations' rows, write_checks(), the stock movements.
--   * return_rental(): the same up to the order's row. It reads the clock
--     and answers its own refusals under that row, as before; then the unit
--     rows in the same one pass; then it writes: rentals, reservations,
--     blocks, write_checks(), the charge. A reading is dated at the return's
--     time, so nothing here depends on the clock being read after the unit
--     rows: a reading saved in between is newer and wins.
--   * revert_pickup(): the product-and-location locks, the order's row; no
--     unit lock and no unit row, as before. The rentals' and reservations'
--     rows, then its records are voided (class 3.9), then the stock.
--   * revert_return(): the product-and-location locks, the units' locks, the
--     order's row, the unit rows `for key share`, as before. The rentals',
--     reservations' and blocks' rows, then its records are voided, then the
--     charge.
--   * check_request() takes no lock. write_checks() asks for none itself:
--     its caller holds the order's row, the units' locks and rows. The
--     writer it calls finds the unit's lock held and the unit's row already
--     this transaction's, so it waits for nothing.
--
-- This migration's own locks: SHARE ROW EXCLUSIVE on every table the new
-- table has a key to, all in the opening block, with no upgrade later, under
-- a 3-second lock timeout. platform.units comes after rentals, reservations
-- and odometer_readings, the order the app writes them in (a swap, a move
-- and the odometer's writer; 20270101001100 did the same). A wait fails with
-- 55P03 and nothing kept; the push can be sent again. No row is written.
--
-- Written once for Supabase and Neon: no auth.*, no extension, no role
-- setting. `create or replace` keeps each function's grantees, which differ
-- between the two stacks for return_rental() (a price writer: on the new
-- stack platform_server's, not authenticated's).

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.tenants in share row exclusive mode;
  lock table platform.orders in share row exclusive mode;
  lock table platform.rentals in share row exclusive mode;
  lock table platform.reservations in share row exclusive mode;
  lock table platform.odometer_readings in share row exclusive mode;
  lock table platform.units in share row exclusive mode;
  lock table platform.users in share row exclusive mode;
end
$$;

-- 0. The bodies are the ones this migration was written against ----------------------------------
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in
    select * from (values
      ('platform.pick_up(uuid,uuid,jsonb)', '95f4e991528d19bdcfbf4bf00d439853'),
      ('platform.revert_pickup(uuid,uuid,uuid[])', 'c4009f5376e3ddc841421e8d8e13869c'),
      ('platform.return_rental(uuid,uuid,uuid,jsonb)', 'b178a40098d70b24a0789c6c1e9c09e1'),
      ('platform.revert_return(uuid,uuid,uuid)', '187dfac0f1ea0710c7e1a531ad1394e1'),
      -- Called, not re-created: the rule of the lower reading is copied.
      ('platform_private.write_odometer(uuid,uuid,numeric,text,timestamp with time zone,uuid,uuid,boolean,text)',
        'c3593640775d4468e17a062776ac3494')
    ) as t(name, md5)
  loop
    if to_regprocedure(v.name) is null then
      raise exception '% is missing', v.name;
    end if;
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.md5 then
      raise exception '% is not the body this migration was written against (md5 %, expected %)',
        v.name, v_md5, v.md5;
    end if;
  end loop;
end
$guard$;

-- 1. The table -----------------------------------------------------------------------------------
create table platform.inspections (
  id uuid primary key default gen_random_uuid(),
  -- Insertion order.
  seq bigint generated always as identity,
  tenant_id uuid not null references platform.tenants (id) on delete cascade,
  order_id uuid not null,
  rental_id uuid not null,
  reservation_id uuid not null,
  unit_id uuid not null,
  kind text not null constraint inspections_kind check (kind in ('out', 'in')),
  via text not null constraint inspections_via check (
    via in ('pickup', 'return', 'return_early', 'swap', 'correction')),
  odometer_km numeric(9, 1),
  -- As staff typed it, in the shop's unit at that moment.
  odometer_typed numeric(9, 1),
  odometer_unit text constraint inspections_odometer_unit check (odometer_unit in ('km', 'mi')),
  fuel_eighths smallint constraint inspections_fuel check (fuel_eighths between 0 and 8),
  no_reading_reason text constraint inspections_reason_length check (
    char_length(no_reading_reason) between 1 and 200),
  reading_id uuid,
  corrects_id uuid,
  -- The hand-over's time.
  at timestamptz not null,
  recorded_by uuid constraint inspections_recorded_by_fkey references platform.users (id),
  voided_at timestamptz,
  voided_by uuid constraint inspections_voided_by_fkey references platform.users (id),
  created_at timestamptz not null default now(),
  constraint inspections_tenant_id_id_key unique (tenant_id, id),
  constraint inspections_seq_key unique (seq),
  constraint inspections_order_fkey foreign key (tenant_id, order_id)
    references platform.orders (tenant_id, id),
  constraint inspections_rental_fkey foreign key (tenant_id, order_id, rental_id)
    references platform.rentals (tenant_id, order_id, id),
  constraint inspections_reservation_fkey foreign key (tenant_id, reservation_id)
    references platform.reservations (tenant_id, id),
  constraint inspections_unit_fkey foreign key (tenant_id, unit_id)
    references platform.units (tenant_id, id) on delete cascade,
  constraint inspections_reading_fkey foreign key (tenant_id, reading_id)
    references platform.odometer_readings (tenant_id, id),
  constraint inspections_corrects_fkey foreign key (tenant_id, corrects_id)
    references platform.inspections (tenant_id, id),
  constraint inspections_not_its_own check (corrects_id <> id),
  constraint inspections_kind_via check (
    case via
      when 'pickup' then kind = 'out'
      when 'return' then kind = 'in'
      when 'return_early' then kind = 'in'
      else true
    end),
  -- The reading's three columns: all set or all empty, and the km exactly
  -- what the typed value is.
  constraint inspections_odometer check (
    case
      when odometer_km is null then odometer_typed is null and odometer_unit is null
      else odometer_typed is not null and odometer_unit is not null
        and odometer_typed >= 0
        and odometer_km = case odometer_unit
          when 'mi' then round(odometer_typed * 1.609344, 1)
          else odometer_typed
        end
    end),
  -- A reading is in the odometer log too; a reason is for no reading.
  constraint inspections_reading_logged check ((reading_id is null) = (odometer_km is null)),
  constraint inspections_reason_or_reading check (
    no_reading_reason is null or odometer_km is null),
  constraint inspections_voided check ((voided_at is null) = (voided_by is null))
);

comment on table platform.inspections is
  'What a vehicle''s odometer and fuel gauge showed at a hand-over: one live row per reservation and kind (out, in). Written only by pick_up(), return_rental() and, voided, by revert_pickup() and revert_return().';

create unique index inspections_one_live
  on platform.inspections (reservation_id, kind) where voided_at is null;
create index inspections_order on platform.inspections (tenant_id, order_id);
create index inspections_rental on platform.inspections (tenant_id, rental_id);
create index inspections_reservation on platform.inspections (tenant_id, reservation_id);
create index inspections_unit on platform.inspections (tenant_id, unit_id);
create index inspections_reading on platform.inspections (reading_id) where reading_id is not null;
create index inspections_corrects on platform.inspections (corrects_id) where corrects_id is not null;

-- The odometer log's key to rentals keeps its delete action, on purpose now.
comment on constraint odometer_readings_rental_fkey on platform.odometer_readings is
  'No delete action, on purpose (check-out PR 1): nothing deletes a rental but its shop''s delete, which takes the readings in the same statement.';

-- 2. The guards ----------------------------------------------------------------------------------
-- A row changes once: voided_at and voided_by get their values, and nothing
-- else moves. It is deleted only with its shop, or, when voided, with its
-- vehicle: by then that row is gone, and this lets the key's own cascade
-- through. A live record keeps its vehicle: that delete is refused with
-- 23503 (unit_in_use), the code the vehicle's bookings refuse it with, so
-- the answer is the same whichever key Postgres checks first (the app
-- offers "retire instead" for that code). Anything else is refused with
-- 42501 (append_only), a direct delete of a live record included, for the
-- service role and the database's owner too.
create function platform_private.inspections_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if tg_op = 'UPDATE' then
    if old.voided_at is null and new.voided_at is not null and new.voided_by is not null
      and to_jsonb(new) - array['voided_at', 'voided_by']
        = to_jsonb(old) - array['voided_at', 'voided_by']
    then
      return new;
    end if;
  elsif not exists (select 1 from platform.tenants t where t.id = old.tenant_id) then
    return old;
  elsif not exists (select 1 from platform.units u where u.id = old.unit_id) then
    if old.voided_at is null then
      raise exception 'unit_in_use' using errcode = '23503',
        detail = 'a live hand-over record names this vehicle';
    end if;
    return old;
  end if;
  raise exception 'append_only' using errcode = '42501',
    detail = 'platform.inspections is append-only';
end;
$function$;

revoke all on function platform_private.inspections_guard()
  from public, anon, authenticated, service_role;

create trigger inspections_guard
before update or delete on platform.inspections
for each row execute function platform_private.inspections_guard();

create trigger inspections_no_truncate
before truncate on platform.inspections
for each statement execute function platform_private.ledger_no_truncate();

-- 3. Row security and grants ---------------------------------------------------------------------
-- Everyone in the shop but a driver reads (no customer and no money in it).
-- Nobody writes directly: the functions below do.
alter table platform.inspections enable row level security;

create policy "Shop staff read inspections" on platform.inspections
  for select to authenticated
  using (
    tenant_id = any ((
      select platform_private.my_tenant_ids(
        '{owner,manager,staff,mechanic}'::platform.platform_role[])
    )::uuid[])
  );

revoke all on table platform.inspections from public, anon, authenticated, service_role;
grant select on table platform.inspections to authenticated, service_role;
revoke all on sequence platform.inspections_seq_seq from public, anon, authenticated, service_role;

-- 4. check_request(): the shape of "checks" and "check_in" ---------------------------------------
-- Raises invalid_request (22023) for anything that is not the shape in the
-- header. No cast before its type is known, no lock, no table read. Answers
-- the entries as an array (one entry for "check_in"), each with the keys
-- that were sent, its rental_id in lower case and its reason trimmed.
create function platform_private.check_request(p_value jsonb, p_key text)
returns jsonb
language plpgsql
immutable
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_entries jsonb;
  v_entry jsonb;
  v_rental uuid;
  v_seen uuid[] := '{}';
  v_key text;
  v_km numeric;
  v_typed numeric;
  v_reason text;
  v_out jsonb := '[]'::jsonb;
begin
  if p_key = 'checks' then
    if jsonb_typeof(p_value) is distinct from 'array' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    if jsonb_array_length(p_value) not between 1 and 200 then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_entries := p_value;
  elsif p_key = 'check_in' then
    v_entries := jsonb_build_array(p_value);
  else
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  for v_entry in select e.value from jsonb_array_elements(v_entries) e loop
    if jsonb_typeof(v_entry) is distinct from 'object' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    for v_key in select jsonb_object_keys(v_entry) loop
      if v_key not in (
        'odometer_km', 'odometer_typed', 'odometer_unit', 'fuel', 'confirm_lower',
        'no_reading_reason')
        and not (v_key = 'rental_id' and p_key = 'checks')
      then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end loop;

    if p_key = 'checks' then
      v_rental := platform_private.json_uuid(v_entry, 'rental_id', 'invalid_request');
      if v_rental is null or v_rental = any (v_seen) then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      v_seen := v_seen || v_rental;
      v_entry := v_entry || jsonb_build_object('rental_id', v_rental);
    end if;

    -- A reading or a reason: exactly one of the two.
    if (v_entry ?| array['odometer_km', 'odometer_typed', 'odometer_unit'])
      = (v_entry ? 'no_reading_reason')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    if v_entry ? 'no_reading_reason' then
      if jsonb_typeof(v_entry -> 'no_reading_reason') <> 'string' then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      v_reason := btrim(v_entry ->> 'no_reading_reason', E' \t\r\n');
      if char_length(v_reason) not between 1 and 200 then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      v_entry := v_entry || jsonb_build_object('no_reading_reason', v_reason);
    else
      if jsonb_typeof(v_entry -> 'odometer_km') is distinct from 'number'
        or jsonb_typeof(v_entry -> 'odometer_typed') is distinct from 'number'
        or jsonb_typeof(v_entry -> 'odometer_unit') is distinct from 'string'
      then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      v_km := (v_entry ->> 'odometer_km')::numeric;
      v_typed := (v_entry ->> 'odometer_typed')::numeric;
      if v_km not between 0 and 99999999.9 or v_km <> round(v_km, 1)
        or v_typed not between 0 and 99999999.9 or v_typed <> round(v_typed, 1)
        or v_km <> (case v_entry ->> 'odometer_unit'
          when 'km' then v_typed
          when 'mi' then round(v_typed * 1.609344, 1)
          else -1
        end)
      then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end if;

    if v_entry ? 'fuel' and jsonb_typeof(v_entry -> 'fuel') <> 'null' and (
      jsonb_typeof(v_entry -> 'fuel') <> 'number' or v_entry ->> 'fuel' !~ '^[0-8]$')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    if v_entry ? 'confirm_lower' and jsonb_typeof(v_entry -> 'confirm_lower') <> 'boolean' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_out := v_out || jsonb_build_array(v_entry);
  end loop;
  return v_out;
end;
$function$;

revoke all on function platform_private.check_request(jsonb, text)
  from public, anon, authenticated, service_role;

-- 5. write_checks(): the records and the readings ------------------------------------------------
-- For each vehicle of the reservations named, in rental order: its reading
-- through the odometer's one writer, then its record, which names that
-- reading (a record never changes, so the reading is there first). A vehicle
-- with no entry gets a record with no reading and no reason. The caller
-- holds the order's row, the units' locks and their rows, and has asked
-- about a lower reading; an answer of the writer that is not ok is raised
-- (P0001) and undoes the caller's write. Answers what it wrote, for the
-- caller's audit event.
create function platform_private.write_checks(
  p_tenant_id uuid,
  p_order_id uuid,
  p_reservation_ids uuid[],
  p_checks jsonb,
  p_kind text,
  p_via text,
  p_at timestamptz
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v record;
  v_written jsonb;
  v_reading uuid;
  v_id uuid;
  v_out jsonb := '[]'::jsonb;
begin
  for v in
    select r.id as reservation_id, r.rental_id, b.unit_id,
      (c.value ->> 'odometer_km')::numeric as km,
      (c.value ->> 'odometer_typed')::numeric as typed,
      c.value ->> 'odometer_unit' as unit,
      (c.value ->> 'fuel')::smallint as fuel,
      coalesce((c.value ->> 'confirm_lower')::boolean, false) as confirm_lower,
      c.value ->> 'no_reading_reason' as reason
    from platform.reservations r
    join platform.unit_blocks b on b.reservation_id = r.id
    left join jsonb_array_elements(coalesce(p_checks, '[]'::jsonb)) c
      on (c.value ->> 'rental_id')::uuid = r.rental_id
    where r.id = any (p_reservation_ids) and r.tenant_id = p_tenant_id
      and r.booking_id = p_order_id and r.product_type = 'vehicle'
    order by r.rental_id
  loop
    v_reading := null;
    if v.km is not null then
      v_written := platform_private.write_odometer(
        p_tenant_id, v.unit_id, v.km,
        case p_kind when 'out' then 'check_out' when 'in' then 'check_in' end,
        p_at, null, v.rental_id, v.confirm_lower, null);
      if not (v_written ->> 'ok')::boolean then
        raise exception '%', v_written ->> 'reason' using errcode = 'P0001';
      end if;
      v_reading := (v_written ->> 'reading_id')::uuid;
    end if;
    insert into platform.inspections (
      tenant_id, order_id, rental_id, reservation_id, unit_id, kind, via, odometer_km,
      odometer_typed, odometer_unit, fuel_eighths, no_reading_reason, reading_id, at, recorded_by)
    values (
      p_tenant_id, p_order_id, v.rental_id, v.reservation_id, v.unit_id, p_kind, p_via, v.km,
      v.typed, v.unit, v.fuel, v.reason, v_reading, p_at, (select platform_private.app_uid()))
    returning id into v_id;
    v_out := v_out || jsonb_build_object(
      'inspection_id', v_id, 'rental_id', v.rental_id, 'unit_id', v.unit_id,
      'odometer_km', v.km, 'odometer_typed', v.typed, 'odometer_unit', v.unit,
      'fuel', v.fuel, 'no_reading_reason', v.reason, 'reading_id', v_reading);
  end loop;
  return v_out;
end;
$function$;

revoke all on function platform_private.write_checks(
  uuid, uuid, uuid[], jsonb, text, text, timestamptz)
  from public, anon, authenticated, service_role;

-- 6. pick_up(): with "checks" --------------------------------------------------------------------
-- As 20261201000100 left it, but for the lines marked "check-out PR 1".
create or replace function platform.pick_up(
  p_tenant_id uuid,
  p_order_id uuid,
  p_request jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'work');
  v_request jsonb := coalesce(p_request, '{}'::jsonb);
  v_key text;
  v_asked uuid[];
  v_location uuid;
  v_location_sent boolean;
  v_rentals uuid[];
  v_sales uuid[];
  v_sale_products uuid[];
  v_locked uuid[];
  v_target uuid[];
  v_units uuid[];
  v_status text;
  v_blockers jsonb;
  v_now timestamptz;
  v_line uuid;
  v_sale record;
  -- "checks" (check-out PR 1): null when the key is absent.
  v_checks jsonb;
  v_read_units uuid[] := '{}';
  v_unit uuid;
  v_lower record;
  v_written jsonb;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if jsonb_typeof(v_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_request) loop
    if v_key not in ('rental_ids', 'location_id', 'checks') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if v_request ? 'checks' then
    v_checks := platform_private.check_request(v_request -> 'checks', 'checks');
  end if;
  if v_request ? 'rental_ids' and jsonb_typeof(v_request -> 'rental_ids') <> 'null' then
    if jsonb_typeof(v_request -> 'rental_ids') <> 'array'
      or jsonb_array_length(v_request -> 'rental_ids') not between 1 and 200
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    select array_agg(platform_private.json_uuid(
      jsonb_build_object('id', e.value), 'id', 'invalid_request'))
    into v_asked
    from jsonb_array_elements(v_request -> 'rental_ids') e;
    if array_position(v_asked, null) is not null then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    if exists (
      select 1 from unnest(v_asked) a
      where not exists (
        select 1 from platform.rentals n
        where n.id = a and n.tenant_id = p_tenant_id and n.order_id = p_order_id
      )
    ) then
      return jsonb_build_object('ok', false, 'reason', 'not_found');
    end if;
  end if;
  if v_checks is not null and exists (
    select 1 from jsonb_array_elements(v_checks) c
    where not exists (
      select 1 from platform.rentals n
      where n.id = (c.value ->> 'rental_id')::uuid
        and n.tenant_id = p_tenant_id and n.order_id = p_order_id
    )
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  v_location := platform_private.json_uuid(v_request, 'location_id', 'invalid_request');
  v_location_sent := v_location is not null;
  if v_location is not null and not exists (
    select 1 from platform.locations l where l.id = v_location and l.tenant_id = p_tenant_id
  ) then
    raise exception 'location_not_found' using errcode = 'P0001';
  end if;

  -- 1. Unlocked: the rentals to hand over (with their extras), the items
  -- for sale not handed over yet, and where from.
  select coalesce(array_agg(n.id order by n.id), '{}') into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
    and (v_asked is null or n.id = any (v_asked) or n.parent_rental_id = any (v_asked))
    and exists (
      select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'reserved'
    );
  select coalesce(array_agg(l.id order by l.id), '{}'),
    coalesce(array_agg(l.product_id order by l.id), '{}')
  into v_sales, v_sale_products
  from platform.order_lines l
  join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
  where l.tenant_id = p_tenant_id and l.order_id = p_order_id and l.kind = 'sale_item'
    and l.product_id is not null
    and coalesce((
      select sum(m.quantity) from platform.stock_movements m where m.order_line_id = l.id and m.kind in ('sold', 'returned')
    ), 0) >= 0;
  if cardinality(v_sales) > 0 and v_location is null then
    select min(r.location_id::text)::uuid into v_location
    from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out')
    having count(distinct r.location_id) = 1;
    if v_location is null then
      return jsonb_build_object('ok', false, 'reason', 'location_needed');
    end if;
  end if;

  -- 2. Product-and-location locks, sorted once; then the units' locks.
  v_locked := platform_private.lock_order_stock(
    p_tenant_id, p_order_id, '{}', v_sale_products,
    array_fill(v_location, array[cardinality(v_sale_products)]));
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select coalesce(array_agg(r.id order by r.id), '{}') into v_target
  from platform.reservations r
  where r.rental_id = any (v_rentals) and r.state = 'reserved';
  select coalesce(array_agg(distinct b.unit_id), '{}') into v_units
  from platform.unit_blocks b where b.reservation_id = any (v_target);
  perform platform_private.lock_units(v_units);

  -- 3. The order's row, first of the rows; then settle a run-out hold.
  perform 1 from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id
  for no key update;
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());

  -- 4. Read again under the order's row.
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select o.status into v_status from platform.orders o where o.id = p_order_id;
  if v_status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_booked');
  end if;
  -- The rentals were chosen before any lock: read them again (a revert, a
  -- return or a cancel may have landed in between).
  if v_rentals is distinct from (
    select coalesce(array_agg(n.id order by n.id), '{}')
    from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
      and (v_asked is null or n.id = any (v_asked) or n.parent_rental_id = any (v_asked))
      and exists (
        select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'reserved'
      )
  ) or v_target is distinct from (
    select coalesce(array_agg(r.id order by r.id), '{}') from platform.reservations r
    where r.rental_id = any (v_rentals) and r.state = 'reserved'
  ) or v_sales is distinct from (
    select coalesce(array_agg(l.id order by l.id), '{}')
    from platform.order_lines l
    join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
    where l.tenant_id = p_tenant_id and l.order_id = p_order_id and l.kind = 'sale_item'
      and l.product_id is not null
      and coalesce((
        select sum(m.quantity) from platform.stock_movements m where m.order_line_id = l.id and m.kind in ('sold', 'returned')
      ), 0) >= 0
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  -- The place the items for sale leave from, when the call did not name
  -- it, was worked out from the live reservations before any lock: work it
  -- out again (a move_unit() between that read and the locks takes the
  -- reservations to another place; review of PR 94). Its locks were taken
  -- for the first place.
  if cardinality(v_sales) > 0 and not v_location_sent
    and v_location is distinct from (
      select min(r.location_id::text)::uuid
      from platform.reservations r
      where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
        and r.state in ('held', 'reserved', 'out')
      having count(distinct r.location_id) = 1
    )
  then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if cardinality(v_target) = 0 and cardinality(v_sales) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'nothing_to_pick_up');
  end if;

  -- The checks against what this call hands over, read above under the
  -- order's row (check-out PR 1).
  if v_checks is not null then
    if exists (
      select 1 from jsonb_array_elements(v_checks) c
      where not exists (
        select 1 from platform.rentals n
        where n.id = (c.value ->> 'rental_id')::uuid and n.id = any (v_rentals)
          and n.product_type = 'vehicle'
      )
    ) then
      return jsonb_build_object('ok', false, 'reason', 'check_mismatch');
    end if;
    -- A vehicle with no unit needs no entry: "blocked" says so below.
    if exists (
      select 1 from platform.reservations r
      join platform.unit_blocks b on b.reservation_id = r.id
      where r.id = any (v_target) and r.product_type = 'vehicle'
        and not exists (
          select 1 from jsonb_array_elements(v_checks) c
          where (c.value ->> 'rental_id')::uuid = r.rental_id
        )
    ) then
      return jsonb_build_object('ok', false, 'reason', 'check_missing');
    end if;
    -- The shop's distance unit changed under an open page.
    if exists (
      select 1 from jsonb_array_elements(v_checks) c
      where c.value ->> 'odometer_unit' <> (
        select t.distance_unit from platform.tenants t where t.id = p_tenant_id)
    ) then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
    end if;
    select coalesce(array_agg(distinct b.unit_id), '{}') into v_read_units
    from platform.reservations r
    join platform.unit_blocks b on b.reservation_id = r.id
    join jsonb_array_elements(v_checks) c on (c.value ->> 'rental_id')::uuid = r.rental_id
    where r.id = any (v_target) and c.value ? 'odometer_km';
  end if;

  -- The unit rows, one pass in id order, each once: a unit that gets a
  -- reading at the strength the odometer's writer needs, never waited for;
  -- every other for key share, as before.
  for v_unit in select u from unnest(v_units) u order by u loop
    if v_unit = any (v_read_units) then
      begin
        perform 1 from platform.units u where u.id = v_unit for no key update nowait;
      exception
        when lock_not_available then
          return jsonb_build_object('ok', false, 'reason', 'try_again');
      end;
    else
      perform 1 from platform.units u where u.id = v_unit for key share;
    end if;
  end loop;

  v_blockers := platform_private.pickup_blockers(p_tenant_id, p_order_id, v_rentals);
  if jsonb_array_length(v_blockers) > 0 then
    return jsonb_build_object('ok', false, 'reason', 'blocked', 'blockers', v_blockers);
  end if;
  v_now := clock_timestamp();
  if exists (
    select 1 from platform.reservations r
    where r.id = any (v_target) and lower(r.block_period) > v_now
  ) then
    return jsonb_build_object('ok', false, 'reason', 'before_pickup_time');
  end if;
  -- A reading below the vehicle's: asked by the writer's own rule. Dated
  -- before the latest live reading it is only logged, and not asked about.
  if cardinality(v_read_units) > 0 then
    select r.rental_id, u.id as unit_id, u.current_odometer_km as current into v_lower
    from platform.reservations r
    join platform.unit_blocks b on b.reservation_id = r.id
    join platform.units u on u.id = b.unit_id
    join jsonb_array_elements(v_checks) c on (c.value ->> 'rental_id')::uuid = r.rental_id
    where r.id = any (v_target)
      and (c.value ->> 'odometer_km')::numeric < u.current_odometer_km
      and not coalesce((c.value ->> 'confirm_lower')::boolean, false)
      and not coalesce(v_now < (
        select o.at from platform.odometer_readings o
        where o.unit_id = u.id and o.superseded_by is null
        order by o.at desc, o.seq desc
        limit 1), false)
    order by r.rental_id
    limit 1;
    if found then
      return jsonb_build_object(
        'ok', false, 'reason', 'lower_reading', 'rental_id', v_lower.rental_id,
        'unit_id', v_lower.unit_id, 'current', v_lower.current);
    end if;
  end if;

  -- 5. Write, in an inner block: a refusal undoes it and nothing else.
  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_target) order by r.id for update;
    update platform.reservations r set state = 'out' where r.id = any (v_target);
    update platform.rentals n
    set picked_up_at = v_now, picked_up_by = platform_private.app_uid()
    where n.id = any (v_rentals);

    -- What each vehicle showed (check-out PR 1).
    v_written := platform_private.write_checks(
      p_tenant_id, p_order_id, v_target, v_checks, 'out', 'pickup', v_now);

    -- Items for sale leave stock now (plan §3.4). The guard takes the
    -- product-and-location lock this call already holds.
    for v_sale in
      select l.id, l.product_id, l.quantity
      from platform.order_lines l
      where l.id = any (v_sales)
      order by l.product_id, l.id
    loop
      v_line := v_sale.id;
      insert into platform.stock_movements (
        tenant_id, product_id, location_id, kind, quantity, order_line_id
      )
      values (p_tenant_id, v_sale.product_id, v_location, 'sold', -v_sale.quantity, v_sale.id);
    end loop;
    v_line := null;

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'pick_up', null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_target),
        'sale_line_ids', to_jsonb(v_sales), 'picked_up_at', v_now)
        || case when v_checks is null then '{}'::jsonb
          else jsonb_build_object('checks', v_written) end);
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm, 'line', v_line);
  end;

  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id),
    'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_target),
    'sale_line_ids', to_jsonb(v_sales), 'picked_up_at', v_now);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- 7. return_rental(): with "check_in" -------------------------------------------------------------
-- As 20261231000300 left it, but for the lines marked "check-out PR 1".
create or replace function platform.return_rental(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_id uuid,
  p_request jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'work');
  v_service boolean := platform_private.app_role() is not distinct from 'service_role';
  v_request jsonb := coalesce(p_request, '{}'::jsonb);
  v_key text;
  v_sent_at timestamptz;
  v_charge jsonb;
  v_waive text;
  v_reason text;
  v_free boolean := false;
  -- Decision H (CR2): the late time is free because the booking was (a
  -- 100% staff price change in force on the rental named).
  v_free_booking boolean := false;
  v_rentals uuid[];
  v_locked uuid[];
  v_target uuid[];
  v_units uuid[];
  v_status text;
  v_currency text;
  v_grace integer;
  v_main record;
  v_now timestamptz;
  -- Issue 234 R-B: the time the app priced at (P).
  v_priced timestamptz;
  v_at timestamptz;
  v_late boolean;
  v_line jsonb;
  v_index bigint;
  v_before uuid[];
  v_charge_id uuid;
  v_return_id uuid := gen_random_uuid();
  v_block record;
  v_end timestamptz;
  v_next timestamptz;
  v_clipped uuid[] := '{}';
  -- "check_in" (check-out PR 1), as the one entry of an array that names
  -- the rental; null when the key is absent.
  v_checks jsonb;
  v_read_unit uuid;
  v_unit uuid;
  v_current numeric;
  v_written jsonb;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null or jsonb_typeof(v_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_request) loop
    if v_key not in (
      'returned_at', 'late_charge', 'waive_reason', 'reason', 'no_late_charge', 'free_booking',
      'priced_at', 'check_in')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if v_request ? 'check_in' then
    v_checks := jsonb_build_array(
      platform_private.check_request(v_request -> 'check_in', 'check_in') -> 0
      || jsonb_build_object('rental_id', p_rental_id));
  end if;
  v_sent_at := platform_private.json_time(v_request, 'returned_at', 'invalid_request');
  -- Issue 234 R-B: "priced_at", the time the app priced the change at
  -- (P), only beside the time recorded and equal to it: a change the app
  -- priced at P is recorded at P.
  if v_request ? 'priced_at' then
    v_priced := platform_private.json_time(v_request, 'priced_at', 'invalid_request');
    if v_priced is null or v_sent_at is null or v_priced <> v_sent_at
      -- never beside a reason: a priced return is not a correction
      or v_request ? 'reason' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  if v_request ? 'late_charge' and jsonb_typeof(v_request -> 'late_charge') <> 'null' then
    v_charge := v_request -> 'late_charge';
    if jsonb_typeof(v_charge) <> 'object' or v_sent_at is null then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  if v_request ? 'waive_reason' and jsonb_typeof(v_request -> 'waive_reason') <> 'null' then
    v_waive := btrim(v_request ->> 'waive_reason');
    if jsonb_typeof(v_request -> 'waive_reason') <> 'string'
      or length(v_waive) not between 1 and 500 or v_charge is not null
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  -- Why a return is dated before now (20261207000100): text, 500 at most;
  -- blank is no reason.
  if v_request ? 'reason' and jsonb_typeof(v_request -> 'reason') <> 'null' then
    if jsonb_typeof(v_request -> 'reason') <> 'string'
      or length(v_request ->> 'reason') > 500
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_reason := nullif(btrim(v_request ->> 'reason'), '');
  end if;
  -- A late time priced at 0 (20261207000100): true only, with the time
  -- priced, never beside a charge or a waiver.
  if v_request ? 'no_late_charge' then
    if v_request -> 'no_late_charge' is distinct from 'true'::jsonb
      or v_sent_at is null or v_charge is not null or v_waive is not null
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_free := true;
  end if;
  -- "free_booking": true (CR2, decision H), only beside "no_late_charge":
  -- the late time costs nothing because the booking was free. Checked
  -- under the order's row below against the change in force.
  if v_request ? 'free_booking' then
    if v_request -> 'free_booking' is distinct from 'true'::jsonb or not v_free then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_free_booking := true;
  end if;
  if not exists (
    select 1 from platform.rentals n
    where n.id = p_rental_id and n.tenant_id = p_tenant_id and n.order_id = p_order_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- 1. Unlocked: the rental and its extras that are out, the named one
  -- first, then the extras by position (the late charge's line indexes).
  select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
  into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
    and (n.id = p_rental_id or n.parent_rental_id = p_rental_id)
    and exists (select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'out');
  -- The staff price changes in force on those rentals, for the late
  -- charge's lines (CR2, decision B: a carried change is accepted on them,
  -- as extend_rental() does). Read again under the order's row below.
  perform platform_private.set_price_change_rules(p_tenant_id, p_order_id, v_rentals, null, '{}');

  -- 2. Locks: products and places, then the units of the blocks it moves.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select coalesce(array_agg(r.id order by r.id), '{}') into v_target
  from platform.reservations r
  where r.rental_id = any (v_rentals) and r.state = 'out';
  select coalesce(array_agg(distinct b.unit_id), '{}') into v_units
  from platform.unit_blocks b where b.reservation_id = any (v_target);
  perform platform_private.lock_units(v_units);

  -- 3. The order's row; settle a run-out hold.
  perform 1 from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id
  for no key update;
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());

  -- 4. Read again.
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select o.status, o.currency into v_status, v_currency
  from platform.orders o where o.id = p_order_id;
  if v_status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_booked');
  end if;
  -- The rentals were chosen before any lock: read them again.
  if v_rentals is distinct from (
    select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
    from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
      and (n.id = p_rental_id or n.parent_rental_id = p_rental_id)
      and exists (
        select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'out'
      )
  ) or v_target is distinct from (
    select coalesce(array_agg(r.id order by r.id), '{}') from platform.reservations r
    where r.rental_id = any (v_rentals) and r.state = 'out'
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if p_rental_id <> all (v_rentals) then
    return jsonb_build_object('ok', false, 'reason', 'not_out');
  end if;
  if platform_private.price_change_rules_moved(p_tenant_id, p_order_id, v_rentals, null, '{}') then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;

  select n.ends_at, n.picked_up_at into v_main from platform.rentals n where n.id = p_rental_id;
  v_now := clock_timestamp();
  v_at := coalesce(v_sent_at, v_now);
  if v_at > v_now then
    return jsonb_build_object('ok', false, 'reason', 'in_the_future');
  end if;
  -- Issue 234 R-B: a price worked out more than 30 minutes before now
  -- (the database's clock, every lock held) is not taken: stale_price,
  -- nothing written. The app checks the same by its own clock first.
  if v_priced is not null and v_now - v_priced > interval '30 minutes' then
    return jsonb_build_object('ok', false, 'reason', 'stale_price');
  end if;
  if exists (
    select 1 from platform.rentals n
    where n.id = any (v_rentals) and n.picked_up_at is not null and n.picked_up_at > v_at
  ) then
    return jsonb_build_object('ok', false, 'reason', 'before_pickup');
  end if;
  -- A return dated more than two minutes before now (the database's clock)
  -- is a correction of the recorded time, as edit_return_time() is: it
  -- needs staff_can_edit_return_time (owners and managers always; never
  -- the server, which records a return as it happens) and a reason, kept
  -- on the return's audit event below (order_history() shows it). Two
  -- minutes allow for the app's clock and the database's.
  -- Issue 234 R-B: a return the app priced at P (priced_at, checked
  -- above to be at most 30 minutes back) is the return as it happened,
  -- recorded at P: no correction, so no permission and no reason.
  if v_at < v_now - interval '2 minutes' and v_priced is null then
    if v_service or not platform_private.staff_may(p_tenant_id, 'edit_return_time') then
      return jsonb_build_object('ok', false, 'reason', 'back_dated_not_allowed');
    end if;
    if v_reason is null then
      return jsonb_build_object('ok', false, 'reason', 'reason_needed');
    end if;
  end if;
  -- The order's grace (CR2, plan §7.1): fixed when the order was made,
  -- never the shop's setting of today.
  select (o.charge_rules ->> 'grace_minutes')::integer into v_grace
  from platform.orders o where o.id = p_order_id;
  v_late := v_at > v_main.ends_at + make_interval(mins => v_grace);

  if not v_late and (v_charge is not null or v_waive is not null or v_free) then
    return jsonb_build_object('ok', false, 'reason', 'not_late');
  end if;
  -- A waiver from the waive or the change-price permission (CR2, decision
  -- E), never from the server.
  if v_late and v_waive is not null
    and (v_service or not (platform_private.staff_may(p_tenant_id, 'waive_late_charge')
      or platform_private.staff_may(p_tenant_id, 'change_price')))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  -- Decision H: only with a 100% staff price change in force on the rental
  -- named (its vehicle line), the read set_price_change_rules() makes, of
  -- rows this call holds under the order's row. No permission: whoever may
  -- record the return may send it.
  if v_late and v_free_booking and not coalesce((
      select (x.r ->> 'num')::bigint = (x.r ->> 'den')::bigint
      from (select platform_private.price_change_rules_for(
        p_tenant_id, p_order_id, array[p_rental_id], null, '{}') -> p_rental_id::text as r) x),
      false)
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_late and v_charge is null and v_waive is null and not v_free then
    return jsonb_build_object(
      'ok', false, 'reason', 'late_charge_needed',
      'late_from', v_main.ends_at + make_interval(mins => v_grace),
      'ends_at', v_main.ends_at);
  end if;
  if v_waive is not null then
    v_charge := jsonb_build_object(
      'kind', 'late_return',
      'priced_at', platform_private.json_time_text(v_at),
      'total', 0, 'tax_total', 0, 'rate_groups', '[]'::jsonb, 'lines', '[]'::jsonb,
      'snapshot', jsonb_build_object(
        'waived', true, 'reason', v_waive,
        'period_start', platform_private.json_time_text(v_main.ends_at),
        'period_end', platform_private.json_time_text(v_at)));
  elsif v_charge is not null then
    -- A late charge is from each rental's end to the return time, for the
    -- rentals returned here, and more than 0. store_charges() checks that
    -- it adds up.
    if v_charge ->> 'kind' is distinct from 'late_return'
      or coalesce(platform_private.json_whole(v_charge, 'total', 'invalid_charge'), 0) <= 0
      or coalesce(platform_private.json_whole(v_charge, 'deposit', 'invalid_charge'), 0) <> 0
      or jsonb_typeof(v_charge -> 'lines') is distinct from 'array'
      or jsonb_array_length(v_charge -> 'lines') = 0
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    for v_line in select e.value from jsonb_array_elements(v_charge -> 'lines') e loop
      if jsonb_typeof(v_line) <> 'object' then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      v_index := platform_private.json_whole(v_line, 'rental', 'invalid_charge');
      if v_line ->> 'kind' not in ('period', 'extra')
        or v_index is null or v_index >= cardinality(v_rentals)
        or platform_private.json_time(v_line, 'period_end', 'invalid_charge') is distinct from v_at
        or platform_private.json_time(v_line, 'period_start', 'invalid_charge') is distinct from (
          select n.ends_at from platform.rentals n where n.id = v_rentals[v_index + 1])
      then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
    end loop;
  end if;

  -- The check-in of the rental named (check-out PR 1).
  if v_checks is not null then
    if not exists (
      select 1 from platform.rentals n
      where n.id = p_rental_id and n.product_type = 'vehicle'
    ) then
      return jsonb_build_object('ok', false, 'reason', 'check_mismatch');
    end if;
    -- The shop's distance unit changed under an open page.
    if v_checks -> 0 ->> 'odometer_unit' <> (
      select t.distance_unit from platform.tenants t where t.id = p_tenant_id)
    then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
    end if;
    if v_checks -> 0 ? 'odometer_km' then
      select b.unit_id into v_read_unit
      from platform.reservations r
      join platform.unit_blocks b on b.reservation_id = r.id
      where r.id = any (v_target) and r.rental_id = p_rental_id;
    end if;
  end if;

  -- The unit rows, one pass in id order, each once: the unit that gets a
  -- reading at the strength the odometer's writer needs, never waited for;
  -- every other for key share, as before.
  for v_unit in select u from unnest(v_units) u order by u loop
    if v_unit = v_read_unit then
      begin
        perform 1 from platform.units u where u.id = v_unit for no key update nowait;
      exception
        when lock_not_available then
          return jsonb_build_object('ok', false, 'reason', 'try_again');
      end;
    else
      perform 1 from platform.units u where u.id = v_unit for key share;
    end if;
  end loop;

  -- A reading below the vehicle's: asked by the writer's own rule. Dated
  -- before the latest live reading it is only logged, and not asked about.
  if v_read_unit is not null then
    select u.current_odometer_km into v_current
    from platform.units u where u.id = v_read_unit;
    if (v_checks -> 0 ->> 'odometer_km')::numeric < v_current
      and not coalesce((v_checks -> 0 ->> 'confirm_lower')::boolean, false)
      and not coalesce(v_at < (
        select o.at from platform.odometer_readings o
        where o.unit_id = v_read_unit and o.superseded_by is null
        order by o.at desc, o.seq desc
        limit 1), false)
    then
      return jsonb_build_object(
        'ok', false, 'reason', 'lower_reading', 'rental_id', p_rental_id,
        'unit_id', v_read_unit, 'current', v_current);
    end if;
  end if;

  -- 5. Write: rentals, reservations, blocks, then the charge.
  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_target) order by r.id for update;

    for v_block in
      select b.id, b.unit_id, b.period, r.id as reservation_id,
        upper(r.block_period) - r.ends_at as buffer_after
      from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      where b.reservation_id = any (v_target)
      order by hashtext(b.unit_id::text), b.unit_id
    loop
      select min(lower(x.period)) into v_next
      from platform.unit_blocks x
      where x.unit_id = v_block.unit_id and x.id <> v_block.id
        and lower(x.period) > lower(v_block.period);
      v_end := least(
        greatest(v_at + v_block.buffer_after, lower(v_block.period) + interval '1 second'),
        coalesce(v_next, 'infinity'::timestamptz));
      if v_end < v_at + v_block.buffer_after then
        v_clipped := v_clipped || v_block.unit_id;
      end if;
      if upper_inf(v_block.period) or v_end <> upper(v_block.period) then
        perform set_config('platform.returning_reservation', v_block.reservation_id::text, true);
        update platform.unit_blocks b
        set period = tstzrange(lower(b.period), v_end, '[)')
        where b.id = v_block.id;
        perform set_config('platform.returning_reservation', '', true);
      end if;
    end loop;

    update platform.reservations r set state = 'returned' where r.id = any (v_target);

    -- What each vehicle showed (check-out PR 1).
    v_written := platform_private.write_checks(
      p_tenant_id, p_order_id, v_target, v_checks, 'in', 'return', v_at);

    if v_charge is not null then
      select coalesce(array_agg(c.id), '{}') into v_before
      from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id;
      perform platform_private.store_charges(
        p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_charge), v_rentals,
        cardinality(v_rentals), true, array['late_return']);
      select c.id into v_charge_id
      from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.id <> all (v_before);
    end if;

    update platform.rentals n
    set returned_at = v_at, returned_by = platform_private.app_uid(),
      return_id = v_return_id, return_charge_id = v_charge_id
    where n.id = any (v_rentals);

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'return', null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_target),
        'returned_at', v_at, 'late', v_late, 'charge_id', v_charge_id,
        'waived', v_waive is not null, 'waive_reason', v_waive, 'reason', v_reason,
        'free_booking', v_free_booking,
        -- Late and not waived: whether a charge was stored (false: the late
        -- time priced at 0, nothing to pay).
        'with_money', case when v_late and v_waive is null then v_charge is not null end,
        'clipped_unit_ids', to_jsonb(v_clipped))
        || case when v_checks is null then '{}'::jsonb
          else jsonb_build_object('checks', v_written) end);
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id),
    'rental_ids', to_jsonb(v_rentals), 'returned_at', v_at, 'late', v_late,
    'charge_id', v_charge_id, 'clipped_unit_ids', to_jsonb(v_clipped));
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- 8. revert_pickup(): voids the check-out record ---------------------------------------------------
-- As 20261201000100 left it, but for the one update of platform.inspections.
create or replace function platform.revert_pickup(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_ids uuid[] default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'revert');
  v_rentals uuid[];
  v_sold record;
  v_pairs_p uuid[];
  v_pairs_l uuid[];
  v_handed text[];
  v_locked uuid[];
  v_target uuid[];
  v_status text;
  v_back uuid[] := '{}';
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_ids is not null and (
    cardinality(p_rental_ids) = 0 or array_position(p_rental_ids, null) is not null
  ) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if exists (
    select 1 from unnest(coalesce(p_rental_ids, '{}')) a
    where not exists (
      select 1 from platform.rentals n
      where n.id = a and n.tenant_id = p_tenant_id and n.order_id = p_order_id
    )
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- 1. Unlocked: the rentals that are out, and where the items for sale
  -- handed over left from (each line, place and quantity still out).
  select coalesce(array_agg(n.id order by n.id), '{}') into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
    and (p_rental_ids is null or n.id = any (p_rental_ids)
      or n.parent_rental_id = any (p_rental_ids))
    and exists (select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'out');
  select coalesce(array_agg(x.product_id order by x.line), '{}'),
    coalesce(array_agg(x.location_id order by x.line), '{}'),
    coalesce(array_agg(x.line order by x.line), '{}')
  into v_pairs_p, v_pairs_l, v_handed
  from (
    select m.order_line_id::text || ':' || m.location_id::text || ':' || sum(m.quantity) as line,
      m.product_id, m.location_id
    from platform.stock_movements m
    join platform.order_lines l on l.id = m.order_line_id
    where l.tenant_id = p_tenant_id and l.order_id = p_order_id
      and m.kind in ('sold', 'returned')
    group by m.order_line_id, m.product_id, m.location_id
    having sum(m.quantity) < 0
  ) x;

  -- 2. Product-and-location locks (no block changes: no unit lock).
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', v_pairs_p, v_pairs_l);
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select coalesce(array_agg(r.id order by r.id), '{}') into v_target
  from platform.reservations r
  where r.rental_id = any (v_rentals) and r.state = 'out';

  -- 3. The order's row; settle a run-out hold.
  perform 1 from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id
  for no key update;
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());

  -- 4. Read again.
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select o.status into v_status from platform.orders o where o.id = p_order_id;
  if v_status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_booked');
  end if;
  if v_rentals is distinct from (
    select coalesce(array_agg(n.id order by n.id), '{}')
    from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
      and (p_rental_ids is null or n.id = any (p_rental_ids)
        or n.parent_rental_id = any (p_rental_ids))
      and exists (
        select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'out'
      )
  ) or v_target is distinct from (
    select coalesce(array_agg(r.id order by r.id), '{}') from platform.reservations r
    where r.rental_id = any (v_rentals) and r.state = 'out'
  ) or v_handed is distinct from (
    select coalesce(array_agg(x.line order by x.line), '{}')
    from (
      select m.order_line_id::text || ':' || m.location_id::text || ':' || sum(m.quantity) as line
      from platform.stock_movements m
      join platform.order_lines l on l.id = m.order_line_id
      where l.tenant_id = p_tenant_id and l.order_id = p_order_id
        and m.kind in ('sold', 'returned')
      group by m.order_line_id, m.product_id, m.location_id
      having sum(m.quantity) < 0
    ) x
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if cardinality(v_target) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'not_out');
  end if;

  -- 5. Write.
  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_target) order by r.id for update;
    update platform.reservations r set state = 'reserved' where r.id = any (v_target);
    update platform.rentals n set picked_up_at = null, picked_up_by = null
    where n.id = any (v_rentals);
    -- Its check-out records are voided (check-out PR 1). The odometer log and
    -- the vehicle keep the reading: it was read.
    update platform.inspections i
    set voided_at = clock_timestamp(), voided_by = platform_private.app_uid()
    where i.reservation_id = any (v_target) and i.kind = 'out' and i.voided_at is null;

    -- Nothing of the order is out or back now: the items for sale are put
    -- back where they left from.
    if not exists (
      select 1 from platform.reservations r
      join platform.rentals n on n.id = r.rental_id and n.status = 'booked'
      where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
        and r.state in ('out', 'returned')
    ) then
      for v_sold in
        select m.order_line_id, m.product_id, m.location_id, -sum(m.quantity) as quantity
        from platform.stock_movements m
        join platform.order_lines l on l.id = m.order_line_id
        where l.tenant_id = p_tenant_id and l.order_id = p_order_id
          and m.kind in ('sold', 'returned')
        group by m.order_line_id, m.product_id, m.location_id
        having sum(m.quantity) < 0
        order by m.product_id, m.order_line_id, m.location_id
      loop
        insert into platform.stock_movements (
          tenant_id, product_id, location_id, kind, quantity, order_line_id
        )
        values (
          p_tenant_id, v_sold.product_id, v_sold.location_id, 'returned', v_sold.quantity,
          v_sold.order_line_id
        );
        v_back := v_back || v_sold.order_line_id;
      end loop;
    end if;

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'revert_pickup', null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_target),
        'sale_line_ids', to_jsonb(v_back)));
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id),
    'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_target),
    'sale_line_ids', to_jsonb(v_back));
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- 9. revert_return(): voids the check-in records ---------------------------------------------------
-- As 20261208000100 left it, but for the one update of platform.inspections and
-- a digit class spelled [0-9] (a migration names no class that reads the locale).
create or replace function platform.revert_return(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'revert');
  v_main record;
  v_rentals uuid[];
  v_target uuid[];
  v_locked uuid[];
  v_units uuid[];
  v_status text;
  v_block record;
  -- The early return's difference charge (decision 2's recalculate or new
  -- price), taken back with the return (Mark, 4 Dec 2026).
  v_diff record;
  v_diff_money bigint;
  v_taken uuid;
  v_restored jsonb := '[]'::jsonb;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  select n.return_id, n.return_charge_id, n.status, n.returned_at, n.late_charged into v_main
  from platform.rentals n
  where n.id = p_rental_id and n.tenant_id = p_tenant_id and n.order_id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_main.return_id is null or v_main.status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_returned');
  end if;

  -- 1. Unlocked: what that return wrote.
  select coalesce(array_agg(n.id order by n.id), '{}') into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.return_id = v_main.return_id;
  select coalesce(array_agg(r.id order by r.id), '{}') into v_target
  from platform.reservations r
  where r.rental_id = any (v_rentals) and r.state = 'returned' and r.swapped_at is null;

  -- 2. Locks: the order's live rows and the ones it makes live again.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, v_target, '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select coalesce(array_agg(distinct b.unit_id), '{}') into v_units
  from platform.unit_blocks b where b.reservation_id = any (v_target);
  perform platform_private.lock_units(v_units);

  -- 3. The order's row; settle a run-out hold.
  perform 1 from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id
  for no key update;
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());

  -- 4. Read again.
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select o.status into v_status from platform.orders o where o.id = p_order_id;
  if v_status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_booked');
  end if;
  -- The return as it stands under the order's row: another revert and
  -- return in between would have given it another id.
  if (select n.return_id from platform.rentals n where n.id = p_rental_id)
      is distinct from v_main.return_id
    or (select n.return_charge_id from platform.rentals n where n.id = p_rental_id)
      is distinct from v_main.return_charge_id
    -- Its status too: read before the locks (cancel_rental, stage 5, will
    -- cancel a rental under this same row; review of PR 94).
    or (select n.status from platform.rentals n where n.id = p_rental_id)
      is distinct from 'booked'
  then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if v_rentals is distinct from (
    select coalesce(array_agg(n.id order by n.id), '{}') from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.return_id = v_main.return_id
  ) or v_target is distinct from (
    select coalesce(array_agg(r.id order by r.id), '{}') from platform.reservations r
    where r.rental_id = any (v_rentals) and r.state = 'returned' and r.swapped_at is null
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if cardinality(v_target) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'not_returned');
  end if;
  -- Money on the return's charge: refused, nothing written. So is a return
  -- whose time was edited with money moved (a difference beside the charge,
  -- stage 6).
  if v_main.late_charged is not null then
    return jsonb_build_object('ok', false, 'reason', 'charge_has_money');
  end if;
  if v_main.return_charge_id is not null and exists (
    select 1 from platform.order_charges c
    where c.id = v_main.return_charge_id and c.status <> 'void'
  ) and coalesce((
    select sum(a.amount)
    from platform.payment_allocations a
    -- A credit charge set against it (credit_applied: not money, §6.4) is
    -- not money on it: the void undoes that row and the credit is back
    -- (stage 6; an early return's own credit, applied to an unpaid charge).
    join platform.payments f on f.id = a.payment_id and f.kind <> 'credit_applied'
    where a.charge_id = v_main.return_charge_id
  ), 0) <> 0 then
    return jsonb_build_object('ok', false, 'reason', 'charge_has_money');
  end if;

  perform 1 from platform.units u where u.id = any (v_units) order by u.id for key share;

  -- 5. Write: rentals, reservations, blocks, then the charge.
  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_target) order by r.id for update;

    -- Each block back to the booked end (the reservation's block_period,
    -- kept in step by extend_rental()). A reservation a swap closed is not
    -- among them: it stays returned (§14, stage 4).
    -- Longer than now: the guard refuses it on a unit no longer in the
    -- fleet, and the exclusion constraint if the time was booked since.
    for v_block in
      select b.id, upper(r.block_period) as booked_end, b.period
      from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      where b.reservation_id = any (v_target)
      order by hashtext(b.unit_id::text), b.unit_id
    loop
      if upper_inf(v_block.period) or upper(v_block.period) <> v_block.booked_end then
        update platform.unit_blocks b
        set period = tstzrange(lower(b.period), v_block.booked_end, '[)')
        where b.id = v_block.id;
      end if;
    end loop;

    update platform.reservations r set state = 'out' where r.id = any (v_target);
    -- Its check-in records are voided (check-out PR 1). The odometer log and
    -- the vehicle keep the reading: it was read.
    update platform.inspections i
    set voided_at = clock_timestamp(), voided_by = platform_private.app_uid()
    where i.reservation_id = any (v_target) and i.kind = 'in' and i.voided_at is null;
    -- An early return's closed periods open again (they were closed at its
    -- time, stage 6).
    if exists (
      select 1 from platform.order_charges c
      where c.id = v_main.return_charge_id and c.kind = 'early_return'
    ) then
      update platform.order_lines l set closed_at = null
      where l.rental_id = any (v_rentals) and l.closed_at = v_main.returned_at;
    end if;
    update platform.rentals n
    set returned_at = null, returned_by = null, return_id = null, return_charge_id = null,
      late_charged = null
    where n.id = any (v_rentals);
    -- The return's charge, voided (it holds no money: checked above). The
    -- credit trigger runs and finds nothing to release.
    update platform.order_charges c set status = 'void'
    where c.id = v_main.return_charge_id and c.status = 'open';
    -- An early return that recalculated a special price, or set a new one,
    -- wrote a difference charge beside its own (return_early(), "price_change"
    -- in its snapshot, written in the same transaction). Reverting the return
    -- restores the special price whole (Mark, 4 Dec 2026): that charge is
    -- voided when it holds no money, and when it does it stays and a credit
    -- beside it takes it back line by line (each line's period and amount,
    -- negated: a period line becomes a credit line, a credit line a manual
    -- line). The rental's change is then in force again
    -- (price_change_rules_for() leaves out a line taken back whole).
    for v_diff in
      select c.id, c.total, c.tax_total, c.rate_groups, c.snapshot, c.currency
      from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id
        and c.kind = 'difference' and c.status <> 'void' and c.snapshot ? 'price_change'
        and c.created_at = (
          select r.created_at from platform.order_charges r where r.id = v_main.return_charge_id)
        and exists (
          select 1 from platform.order_lines l
          where l.charge_id = c.id and l.rental_id = any (v_rentals))
      order by c.id
    loop
      select coalesce(sum(a.amount), 0) into v_diff_money
      from platform.payment_allocations a
      join platform.payments f on f.id = a.payment_id and f.kind <> 'credit_applied'
      where a.charge_id = v_diff.id;
      if v_diff_money = 0 then
        update platform.order_charges c set status = 'void' where c.id = v_diff.id;
        v_restored := v_restored || jsonb_build_object('charge_id', v_diff.id, 'voided', true);
      else
        insert into platform.order_charges (
          tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total, deposit,
          rate_groups, snapshot
        )
        values (
          p_tenant_id, p_order_id, 'difference', v_diff.currency, now(), null,
          -v_diff.total, -v_diff.tax_total, 0,
          coalesce((
            select jsonb_agg(
              (select jsonb_object_agg(k.key, case
                  when k.key = 'rate_bp' then k.value
                  when jsonb_typeof(k.value) = 'number' then to_jsonb(-(k.value #>> '{}')::numeric)
                  when jsonb_typeof(k.value) = 'string' and (k.value #>> '{}') ~ '^-?[0-9]+$'
                    then to_jsonb((-(k.value #>> '{}')::bigint)::text)
                  else k.value end)
               from jsonb_each(g.value) k))
            from jsonb_array_elements(v_diff.rate_groups) g), '[]'::jsonb),
          jsonb_build_object(
            'non_taxable', (-coalesce((v_diff.snapshot ->> 'non_taxable')::bigint, 0))::text,
            'totals', jsonb_build_object('total', (-v_diff.total)::text, 'vat', (-v_diff.tax_total)::text),
            'difference_of', jsonb_build_array(v_diff.id),
            'taken_back_by', 'revert_return')
        )
        returning id into v_taken;
        insert into platform.order_lines (
          tenant_id, order_id, charge_id, rental_id, kind, product_id, product_type,
          period_start, period_end, quantity, amount, tax_rate_bp, tax_profile_id,
          tax_profile_name, tax_inclusive, tax_amount, deposit, currency, note, position
        )
        select p_tenant_id, p_order_id, v_taken, l.rental_id,
          case when l.amount > 0 then 'credit' else 'manual' end,
          l.product_id, l.product_type, l.period_start, l.period_end, l.quantity,
          -l.amount, l.tax_rate_bp, l.tax_profile_id, l.tax_profile_name, l.tax_inclusive,
          -l.tax_amount, 0, l.currency, 'Taken back from charge ' || v_diff.id, l.position
        from platform.order_lines l where l.charge_id = v_diff.id;
        v_restored := v_restored || jsonb_build_object(
          'charge_id', v_diff.id, 'voided', false, 'credit_charge_id', v_taken);
      end if;
    end loop;
    if jsonb_array_length(v_restored) > 0 then
      perform platform_private.audit(
        p_tenant_id, 'bookings', p_order_id::text, 'price_change_restored', null,
        jsonb_build_object('rental_id', p_rental_id, 'charges', v_restored));
    end if;

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'revert_return', null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_target),
        'voided_charge_id', v_main.return_charge_id));
  exception
    when exclusion_violation then
      return jsonb_build_object('ok', false, 'reason', 'unit_taken');
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id),
    'rental_ids', to_jsonb(v_rentals), 'voided_charge_id', v_main.return_charge_id);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- 10. End check ----------------------------------------------------------------------------------
do $check$
declare
  v record;
  v_oid oid;
  -- A price writer's member grant is platform_server's on the new stack.
  v_member text := case when to_regrole('platform_server') is null
    then 'authenticated' else 'platform_server' end;
begin
  if not (select c.relrowsecurity from pg_class c where c.oid = 'platform.inspections'::regclass)
    or (select count(*) from pg_policy p where p.polrelid = 'platform.inspections'::regclass) <> 1
  then
    raise exception 'inspections: row security off, or not exactly one policy';
  end if;
  if (
    select array_agg(a.grantee::regrole::text || ' ' || a.privilege_type
      order by a.grantee::regrole::text, a.privilege_type)
    from pg_class c, aclexplode(c.relacl) a
    where c.oid = 'platform.inspections'::regclass and a.grantee <> c.relowner
  ) is distinct from array['authenticated SELECT', 'service_role SELECT']
  then
    raise exception 'inspections: grants are not SELECT for authenticated and service_role alone';
  end if;
  if (select count(*) from pg_trigger t
      where t.tgrelid = 'platform.inspections'::regclass and not t.tgisinternal
        and t.tgenabled = 'O'
        and t.tgname in ('inspections_guard', 'inspections_no_truncate')) <> 2
  then
    raise exception 'inspections: a guard is missing or off';
  end if;
  if (select c.confdeltype from pg_constraint c
      where c.conrelid = 'platform.odometer_readings'::regclass
        and c.conname = 'odometer_readings_rental_fkey') is distinct from 'a'
  then
    raise exception 'odometer_readings_rental_fkey has a delete action';
  end if;

  -- The functions: definer, volatility, settings, and executable by exactly
  -- who they should be (grantees besides the owner; PUBLIC reads as "-").
  for v in
    select * from (values
      ('platform.pick_up(uuid,uuid,jsonb)', true, 'v', array['authenticated', 'service_role']),
      ('platform.revert_pickup(uuid,uuid,uuid[])', true, 'v', array['authenticated']),
      ('platform.return_rental(uuid,uuid,uuid,jsonb)', true, 'v',
        array[v_member, 'service_role']),
      ('platform.revert_return(uuid,uuid,uuid)', true, 'v', array['authenticated']),
      ('platform_private.inspections_guard()', true, 'v', array[]::text[]),
      ('platform_private.check_request(jsonb,text)', false, 'i', array[]::text[]),
      ('platform_private.write_checks(uuid,uuid,uuid[],jsonb,text,text,timestamp with time zone)',
        true, 'v', array[]::text[])
    ) as t(name, definer, volatility, grantees)
  loop
    v_oid := to_regprocedure(v.name);
    if v_oid is null or not exists (
      select from pg_proc p
      where p.oid = v_oid
        and p.prosecdef = v.definer
        and p.provolatile::text = v.volatility
        and (select array_agg(c order by c) from unnest(p.proconfig) c)
          = array['lock_timeout=6s', 'search_path=""']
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
