-- Fleet care 5b PR 1 (issue 337; docs/phase-1b-plan.md §2.3, §2.4, §2.7): the
-- job functions. A maintenance job is opened, closed, logged as done already,
-- or voided; it can hold its vehicle; and it writes the vehicle's reading.
--
--   platform.open_job()    an open job, with or without a hold on the vehicle.
--   platform.close_job()   an open job is done: its hold ends, its reading is
--       written.
--   platform.log_job()     a job that is done already, in one call.
--   platform.void_job()    owner and manager: a job that should not be there.
--       Its hold's blocks go whole. Its costs and its reading stay.
--   platform.open_jobs()   the read: the shop's open jobs, or some vehicles'.
--   seven helpers in platform_private, executable by nobody.
--
-- and re-creates, behind an md5 guard, platform.revert_return(): one answer
-- more. When a job's hold is what stands in the way of undoing a return, the
-- refusal names the job. Only an owner or a manager clears it, by voiding the
-- job (Mark, 23 Dec 2026). With no job in the way it answers as it did.
--
-- Rules
--   * What staff meet in normal work is returned, {"ok": false, "reason"},
--     with nothing written. A call that makes no sense, or an id that is not
--     there, raises (22023 invalid_request, not_a_vehicle; P0001
--     unit_not_found, job_not_found, task_not_found, task_archived,
--     date_in_future).
--   * A job's block is one its block_id or earlier_block_ids names that is
--     still downtime AND on the job's own vehicle. That one rule serves the
--     hold, a refused hold's "conflict", open_jobs(), void_job() and
--     revert_return(). A block somebody moved to another vehicle is not the
--     job's any more, and no job function touches it.
--   * The reading: a job's day may be past, and a number may be typed wrong.
--     job_reading() decides where in the vehicle's log it belongs, and asks
--     when it does not fit; platform_private.write_odometer() stays the one
--     writer. A voided job's reading is skipped, unless it is the vehicle's
--     latest: then the vehicle shows it, and it is always asked about.
--     Known limit (Mark, 23 Dec 2026): a job from before a speedometer was
--     replaced can't be saved.
--   * A call sent twice (idempotency_key) is answered with the first job. It
--     is the same call when the function, the person and the request are the
--     same. The costs are compared with the amounts as first sent, which
--     stay behind the cost table's row security; the fingerprint on the job's
--     row leaves them out, so it gives no amount away.
--
-- Locks (root CLAUDE.md › Lock order, the job functions): the vehicle's lock
-- through lock_units(); then rows: the vehicle's `for no key update nowait`
-- (only when a reading is written), the job's blocks `for update nowait`, the
-- job's `for no key update`, its tasks, its cost, the reading. No product
-- lock and no order row. `nowait` because a sale, a typed reading and "End
-- downtime" hold the row first and then ask for the vehicle's lock.
-- One known crossing: an insert here takes the shop's row `for key share` by
-- its keys after the vehicle's lock, so a delete of the whole shop can end in
-- a deadlock Postgres breaks on one side (try_again here, nothing written).
--
-- This migration's own lock: maintenance_jobs, once, under the 3-second
-- transaction-local lock timeout. A wait fails with 55P03, nothing is kept
-- and the push can be sent again.
--
-- Written once for Supabase and Neon: no auth schema, no extension, no role
-- setting.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.maintenance_jobs in access exclusive mode;
end
$$;

-- 0. revert_return() is the one its latest migration left ---------------------------------------
do $guard$
declare
  v_md5 text;
begin
  select md5(p.prosrc) into v_md5
  from pg_proc p where p.oid = to_regprocedure('platform.revert_return(uuid,uuid,uuid)');
  if v_md5 is distinct from 'b4e4d8d47c3198b8a35a3127059bae00' then
    raise exception 'platform.revert_return is not the body its latest migration left (md5 %)',
      coalesce(v_md5, 'none: it is missing');
  end if;
end;
$guard$;

-- 1. The job's row ------------------------------------------------------------------------------
alter table platform.maintenance_jobs
  add column idempotency_key uuid,
  add column request_hash text,
  add column earlier_block_ids uuid[] not null default '{}',
  add constraint maintenance_jobs_key_pair
    check ((idempotency_key is null) = (request_hash is null)),
  add constraint maintenance_jobs_history_has_no_call
    check (not is_history or (idempotency_key is null and earlier_block_ids = '{}'));

create unique index maintenance_jobs_idempotency_key
  on platform.maintenance_jobs (tenant_id, idempotency_key)
  where idempotency_key is not null;
create index maintenance_jobs_open
  on platform.maintenance_jobs (tenant_id, unit_id)
  where status = 'open';

comment on table platform.maintenance_jobs is
  'A maintenance job on a vehicle: open, done or void. Written only by the job functions (open_job, close_job, log_job, void_job) and, for "last done" entries (is_history), by platform.set_last_done().';
comment on column platform.maintenance_jobs.idempotency_key is
  'The key of the call that made the job, one per opened form. The same call again is answered with this job.';
comment on column platform.maintenance_jobs.request_hash is
  'A fingerprint of that call: the function and the request, without the key and the two costs.';
comment on column platform.maintenance_jobs.block_id is
  'The job''s hold on its vehicle. It is the job''s only while the block is downtime on the job''s own vehicle.';
comment on column platform.maintenance_jobs.earlier_block_ids is
  'Holds of this job that ended before it got a new one. Voiding the job removes them too.';
comment on table platform.maintenance_job_costs is
  'What a maintenance job cost. Apart from the job because fewer people may read it. Both current amounts null means "no cost"; such a row still keeps the shop''s currency locked. Written only by the job functions.';

-- 2. The helpers --------------------------------------------------------------------------------
-- A job as a call sends it, checked whole before any lock and any cast: every
-- key known, every type right, the required ones there and not null. Answers
-- it with its texts trimmed (a blank one is null).
create function platform_private.check_job(p_job jsonb, p_required text[], p_optional text[])
returns jsonb
language plpgsql
immutable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_job jsonb := p_job;
  v_key text;
  v_text text;
  v_max integer;
  v_task jsonb;
  v_task_id uuid;
  v_seen uuid[] := '{}';
  v_tasks jsonb := '[]'::jsonb;
  v_km numeric;
begin
  if p_job is null or jsonb_typeof(p_job) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  foreach v_key in array p_required loop
    if not (p_job ? v_key) then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  for v_key in select jsonb_object_keys(p_job) loop
    if not (v_key = any (p_required) or v_key = any (p_optional))
      -- Null means "none" for these alone.
      or (jsonb_typeof(p_job -> v_key) = 'null' and (
        v_key = any (p_required)
        or v_key not in ('notes', 'done_by_kind', 'done_by_user', 'garage_name',
          'parts_cost', 'labour_cost', 'hold_until')))
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;

  perform platform_private.json_uuid(p_job, 'id', 'invalid_request');
  perform platform_private.json_uuid(p_job, 'unit_id', 'invalid_request');
  perform platform_private.json_uuid(p_job, 'idempotency_key', 'invalid_request');
  perform platform_private.json_uuid(p_job, 'done_by_user', 'invalid_request');
  perform platform_private.json_time(p_job, 'expected_updated_at', 'invalid_request');
  perform platform_private.json_time(p_job, 'hold_until', 'invalid_request');
  perform platform_private.json_whole(p_job, 'parts_cost', 'invalid_request');
  perform platform_private.json_whole(p_job, 'labour_cost', 'invalid_request');
  if platform_private.json_day(p_job, 'done_on', 'invalid_request') < date '2000-01-01' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  foreach v_key in array array['notes', 'garage_name', 'done_by_kind', 'lower_answer'] loop
    if p_job ? v_key and jsonb_typeof(p_job -> v_key) not in ('string', 'null') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  foreach v_key in array array['notes', 'garage_name'] loop
    if p_job ? v_key then
      v_max := case v_key when 'notes' then 2000 else 200 end;
      v_text := nullif(btrim(p_job ->> v_key, E' \t\n\r'), '');
      if char_length(v_text) > v_max then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      v_job := v_job || jsonb_build_object(v_key, v_text);
    end if;
  end loop;

  if p_job ->> 'done_by_kind' not in ('in_house', 'garage')
    or p_job ->> 'lower_answer' not in ('earlier_today', 'log_only', 'odometer_wrong')
    or (p_job ->> 'done_by_user' is not null
      and p_job ->> 'done_by_kind' is distinct from 'in_house')
    or (v_job ->> 'garage_name' is not null
      and p_job ->> 'done_by_kind' is distinct from 'garage')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  if p_job ? 'odometer_km' then
    if jsonb_typeof(p_job -> 'odometer_km') <> 'number' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_km := (p_job ->> 'odometer_km')::numeric;
    if v_km < 0 or v_km > 99999999.9 or v_km <> round(v_km, 1) then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;

  if p_job ? 'hold' and jsonb_typeof(p_job -> 'hold') <> 'boolean' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  -- A hold says when it ends, null for "until I close the job"; without a
  -- hold there is no end to give.
  if (p_job ? 'hold_until') <> coalesce((p_job -> 'hold')::boolean, false) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  if p_job ? 'tasks' then
    if jsonb_typeof(p_job -> 'tasks') <> 'array' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    if jsonb_array_length(p_job -> 'tasks') > 50 then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    for v_task in select e from jsonb_array_elements(p_job -> 'tasks') e loop
      if jsonb_typeof(v_task) <> 'object' then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      if exists (select 1 from jsonb_object_keys(v_task) k where k not in ('task_id', 'note'))
        or jsonb_typeof(v_task -> 'note') not in ('string', 'null')
      then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      v_task_id := platform_private.json_uuid(v_task, 'task_id', 'invalid_request');
      v_text := nullif(btrim(v_task ->> 'note', E' \t\n\r'), '');
      if v_task_id is null or v_task_id = any (v_seen) or char_length(v_text) > 500 then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      v_seen := v_seen || v_task_id;
      v_tasks := v_tasks || jsonb_build_object('task_id', v_task_id, 'note', v_text);
    end loop;
    v_job := v_job || jsonb_build_object('tasks', v_tasks);
  end if;
  return v_job;
end;
$function$;

-- Whether this caller may send this job's costs: null for yes, or for a call
-- that sends none. A cost key counts even when it is null.
create function platform_private.job_cost_refusal(p_tenant_id uuid, p_job jsonb)
returns text
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if not (p_job ?| array['parts_cost', 'labour_cost']) then
    return null;
  end if;
  if not exists (
    select 1 from platform.tenants t
    where t.id = p_tenant_id and t.track_maintenance_costs)
  then
    return 'costs_off';
  end if;
  if not (p_tenant_id = any (platform_private.job_cost_tenant_ids())) then
    return 'cost_not_allowed';
  end if;
  return null;
end;
$function$;

-- The last microsecond of a day at a place: one before the next day begins.
-- Where the clocks go back over midnight, the next day begins twice; the
-- first time counts. Read from the wall clock at midnight and from the second
-- before it: only one of the two is the earlier midnight there.
create function platform_private.local_day_end(p_day date, p_zone text)
returns timestamptz
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select least(
    (p_day + 1)::timestamp at time zone p_zone,
    (((p_day + 1)::timestamp - interval '1 second') at time zone p_zone) + interval '1 second'
  ) - interval '1 microsecond';
$function$;

-- Where a job's reading belongs in its vehicle's log. The caller holds the
-- vehicle's lock and its row, so the log stands still. Answers
--   {"ok": true, "day", "at", "confirm"}  what to give write_odometer(); `at`
--       null is "now", `confirm` is "the vehicle's reading was wrong"; or
--   {"ok": false, "reason", "current", "current_at", "current_from_void",
--    "earlier", "later", "answers"}       the question, and the answers there
--       are to it. An answer that is not among them asks again.
-- Readings are the live ones by time, then by seq: a new one at an equal time
-- comes after those there. A voided job's is skipped unless it is the latest.
create function platform_private.job_reading(
  p_unit_id uuid, p_day date, p_km numeric, p_answer text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_zone text;
  v_current numeric;
  v_is_today boolean;
  v_day date;
  v_day_end timestamptz;
  v_latest record;
  v_above_at timestamptz;
  v_moment timestamptz;
  v_before record;
  v_after record;
  v_reason text := 'lower_reading';
  v_answers text[];
begin
  select u.current_odometer_km, l.timezone into v_current, v_zone
  from platform.units u
  join platform.locations l on l.id = u.location_id
  where u.id = p_unit_id;
  v_day := coalesce(p_day, (v_now at time zone v_zone)::date);
  if v_day > (v_now at time zone v_zone)::date then
    raise exception 'date_in_future' using errcode = 'P0001';
  end if;
  v_is_today := v_day = (v_now at time zone v_zone)::date;
  v_day_end := platform_private.local_day_end(v_day, v_zone);

  -- 1. Done today and not below the vehicle's reading: now.
  if v_is_today and p_km >= v_current then
    return jsonb_build_object('ok', true, 'day', v_day, 'at', null, 'confirm', false);
  end if;

  select r.id, r.km, r.at, coalesce(j.status = 'void', false) as from_void into v_latest
  from platform.odometer_readings r
  left join platform.maintenance_jobs j on j.id = r.job_id
  where r.unit_id = p_unit_id and r.superseded_by is null
  order by r.at desc, r.seq desc
  limit 1;

  -- 2. The job's moment: just before that day's first reading above it, else
  -- the end of that day.
  select r.at into v_above_at
  from platform.odometer_readings r
  where r.unit_id = p_unit_id and r.superseded_by is null and r.km > p_km
    and r.at > platform_private.local_day_end(v_day - 1, v_zone) and r.at <= v_day_end
    and (r.id = v_latest.id or not exists (
      select 1 from platform.maintenance_jobs j where j.id = r.job_id and j.status = 'void'))
  order by r.at, r.seq
  limit 1;
  v_moment := case
    when v_above_at is not null then v_above_at - interval '1 microsecond'
    when v_is_today then v_now
    else v_day_end end;

  -- 3. The readings around it.
  select r.id, r.km, r.at into v_before
  from platform.odometer_readings r
  where r.unit_id = p_unit_id and r.superseded_by is null and r.at <= v_moment
    and (r.id = v_latest.id or not exists (
      select 1 from platform.maintenance_jobs j where j.id = r.job_id and j.status = 'void'))
  order by r.at desc, r.seq desc
  limit 1;
  select r.id, r.km, r.at into v_after
  from platform.odometer_readings r
  where r.unit_id = p_unit_id and r.superseded_by is null and r.at > v_moment
    and (r.id = v_latest.id or not exists (
      select 1 from platform.maintenance_jobs j where j.id = r.job_id and j.status = 'void'))
  order by r.at, r.seq
  limit 1;

  if v_after.id is null then
    -- 4. Nothing later: it is the vehicle's reading, or that one is wrong.
    if p_km >= v_current then
      return jsonb_build_object('ok', true, 'day', v_day, 'at', v_moment, 'confirm', false);
    end if;
    v_answers := array['odometer_wrong'];
  elsif p_km > v_current then
    -- 5. Something is later, and the vehicle never showed this much.
    v_reason := 'above_odometer';
    v_answers := '{}';
  elsif v_latest.from_void and p_km < v_latest.km
    and (v_after.id = v_latest.id or not v_is_today)
  then
    -- 6. The vehicle's reading is a voided job's. It can be put right from
    -- here only when no true reading stands between, and only from a moment
    -- not before it: write_odometer() merely logs an earlier one.
    v_answers := case
      when v_after.id = v_latest.id and (v_is_today or v_latest.at <= v_day_end)
        then array['odometer_wrong', 'log_only']
      else array['log_only'] end;
  elsif p_km < v_before.km then
    -- 7. Below the reading before it.
    v_answers := array['log_only'];
  elsif p_km > v_after.km then
    -- 8. Above the reading after it.
    v_reason := 'above_later_reading';
    v_answers := array['log_only'];
  elsif v_is_today then
    -- 9. It fits, earlier today; or the vehicle's reading is wrong.
    v_answers := array['earlier_today'];
  else
    return jsonb_build_object('ok', true, 'day', v_day, 'at', v_moment, 'confirm', false);
  end if;
  if v_is_today and not ('odometer_wrong' = any (v_answers)) then
    v_answers := v_answers || 'odometer_wrong'::text;
  end if;

  if p_answer = any (v_answers) then
    return jsonb_build_object('ok', true, 'day', v_day,
      'at', case
        when p_answer <> 'odometer_wrong' then v_moment
        when not v_is_today then v_day_end end,
      'confirm', p_answer = 'odometer_wrong');
  end if;
  return jsonb_build_object(
    'ok', false, 'reason', v_reason,
    'current', v_current, 'current_at', v_latest.at,
    'current_from_void', coalesce(v_latest.from_void, false),
    'earlier', case when v_before.id is not null then
      jsonb_build_object('km', v_before.km, 'at', v_before.at) end,
    'later', case when v_after.id is not null then
      jsonb_build_object('km', v_after.km, 'at', v_after.at) end,
    'answers', to_jsonb(v_answers));
end;
$function$;

-- When a hold on a vehicle can start: {"ok": true, "from"}, or the refusal,
-- naming what is in the way. The caller holds the vehicle's lock. p_skip: a
-- block that is not in the way (the hold being lengthened).
create function platform_private.job_hold_start(
  p_tenant_id uuid, p_unit_id uuid, p_until timestamptz, p_skip uuid default null)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_now timestamptz := clock_timestamp();
  -- Whole milliseconds, rounded up: "End downtime" reads the start through a
  -- JavaScript Date and writes it back, and a start cut down to the
  -- millisecond would overlap the block it was put behind.
  v_from timestamptz := date_trunc('milliseconds', v_now + interval '999 microseconds');
  v_end timestamptz;
  v_block uuid;
begin
  -- Out now, even past its booked end: nothing is free.
  select b.id into v_block
  from platform.unit_blocks b
  join platform.reservations r on r.id = b.reservation_id
  where b.unit_id = p_unit_id and r.state = 'out'
  order by lower(b.period)
  limit 1;
  if v_block is null then
    -- A returned rental's buffer: the hold starts behind it, and behind the
    -- next one if that follows on.
    loop
      select upper(b.period) into v_end
      from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      where b.unit_id = p_unit_id and r.state = 'returned'
        and b.period @> v_from and not upper_inf(b.period)
      limit 1;
      exit when v_end is null;
      v_from := date_trunc('milliseconds', v_end + interval '999 microseconds');
    end loop;
    if p_until <= v_from then
      return jsonb_build_object('ok', false, 'reason', 'hold_until_past', 'earliest', v_from);
    end if;
    select b.id into v_block
    from platform.unit_blocks b
    where b.unit_id = p_unit_id and b.period && tstzrange(v_from, p_until, '[)')
      and b.id is distinct from p_skip
    order by lower(b.period)
    limit 1;
    if v_block is null then
      return jsonb_build_object('ok', true, 'from', v_from);
    end if;
  end if;
  return (
    select jsonb_build_object(
      'ok', false, 'reason', 'unit_taken',
      'conflict', jsonb_build_object(
        'kind', case
          when b.kind = 'allocation' then 'booking'
          when j.id is not null then 'job'
          else b.kind end,
        -- An order is not a mechanic's to open; its number is enough.
        'order_id', case
          when platform_private.my_role(p_tenant_id) <> 'mechanic' then r.booking_id end,
        'order_number', o.number,
        'from', lower(b.period), 'until', upper(b.period),
        'out', coalesce(r.state = 'out', false),
        'expires_at', case when b.kind = 'hold' then r.hold_expires_at end,
        'expired', coalesce(b.kind = 'hold' and r.hold_expires_at <= v_now, false),
        'job_id', j.id),
      'free_until', case
        when r.state is distinct from 'out' and lower(b.period) > v_from
          then lower(b.period) end)
    from platform.unit_blocks b
    left join platform.reservations r on r.id = b.reservation_id
    left join platform.orders o on o.id = r.booking_id
    left join lateral (
      select m.id from platform.maintenance_jobs m
      where m.unit_id = b.unit_id and b.kind = 'downtime'
        and (m.block_id = b.id or b.id = any (m.earlier_block_ids))
      order by m.opened_at, m.id
      limit 1
    ) j on true
    where b.id = v_block);
end;
$function$;

-- Ends a job's hold at the current whole minute; one that begins at or after
-- it is deleted, one that has ended already is left. The caller holds the
-- vehicle's lock and the block's row. Answers whether it did anything.
create function platform_private.end_job_hold(p_block_id uuid)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_minute timestamptz := date_trunc('minute', v_now);
begin
  delete from platform.unit_blocks b
  where b.id = p_block_id and lower(b.period) >= v_minute;
  if found then
    return true;
  end if;
  update platform.unit_blocks b
  set period = tstzrange(lower(b.period), v_minute, '[)')
  where b.id = p_block_id and (upper_inf(b.period) or upper(b.period) > v_now);
  return found;
end;
$function$;

-- A job's tasks, added or their note changed, in task-id order (an unchanged
-- row is not touched; the caller deletes the dropped ones BEFORE the job's
-- own row changes), then its cost. p_first: the call that made the job, whose
-- amounts are kept as first sent. p_currency is the shop's as read before any
-- lock: if it changed since, the key on (shop, currency) refuses the row.
create function platform_private.write_job_parts(
  p_tenant_id uuid, p_unit_id uuid, p_job_id uuid, p_job jsonb, p_currency text, p_first boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_task record;
  v_parts bigint := platform_private.json_whole(p_job, 'parts_cost', 'invalid_request');
  v_labour bigint := platform_private.json_whole(p_job, 'labour_cost', 'invalid_request');
begin
  for v_task in
    select (e ->> 'task_id')::uuid as task_id, e ->> 'note' as note, t.id, t.note as was
    from jsonb_array_elements(p_job -> 'tasks') e
    left join platform.maintenance_job_tasks t
      on t.job_id = p_job_id and t.task_id = (e ->> 'task_id')::uuid
    order by 1
  loop
    if v_task.id is null then
      insert into platform.maintenance_job_tasks (tenant_id, job_id, unit_id, task_id, note)
      values (p_tenant_id, p_job_id, p_unit_id, v_task.task_id, v_task.note);
    elsif v_task.note is distinct from v_task.was then
      update platform.maintenance_job_tasks t set note = v_task.note where t.id = v_task.id;
    end if;
  end loop;

  if not (p_job ?| array['parts_cost', 'labour_cost']) then
    return;
  end if;
  -- Nothing left to keep: the row goes, and its hold on the currency.
  delete from platform.maintenance_job_costs c
  where c.job_id = p_job_id
    and c.first_parts_cost is null and c.first_labour_cost is null
    and case when p_job ? 'parts_cost' then v_parts else c.parts_cost end is null
    and case when p_job ? 'labour_cost' then v_labour else c.labour_cost end is null;
  update platform.maintenance_job_costs c
  set parts_cost = case when p_job ? 'parts_cost' then v_parts else c.parts_cost end,
    labour_cost = case when p_job ? 'labour_cost' then v_labour else c.labour_cost end
  where c.job_id = p_job_id;
  if not found and num_nonnulls(v_parts, v_labour) > 0 then
    insert into platform.maintenance_job_costs (
      job_id, tenant_id, currency, parts_cost, labour_cost, first_parts_cost, first_labour_cost)
    values (
      p_job_id, p_tenant_id, p_currency, v_parts, v_labour,
      case when p_first then v_parts end, case when p_first then v_labour end);
  end if;
end;
$function$;

revoke all on function platform_private.check_job(jsonb, text[], text[])
  from public, anon, authenticated, service_role;
revoke all on function platform_private.job_cost_refusal(uuid, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function platform_private.local_day_end(date, text)
  from public, anon, authenticated, service_role;
revoke all on function platform_private.job_reading(uuid, date, numeric, text)
  from public, anon, authenticated, service_role;
revoke all on function platform_private.job_hold_start(uuid, uuid, timestamptz, uuid)
  from public, anon, authenticated, service_role;
revoke all on function platform_private.end_job_hold(uuid)
  from public, anon, authenticated, service_role;
revoke all on function platform_private.write_job_parts(uuid, uuid, uuid, jsonb, text, boolean)
  from public, anon, authenticated, service_role;

-- 3. The writers --------------------------------------------------------------------------------
-- The numbers in the comments are the steps of the plan, the same in each:
-- 1 role, 2 shape, 3 costs, 4 found, 5 the vehicle's lock, 6 read again,
-- 7 a vehicle, 8 sent twice, 9 to 11 the rows, 12 the job's state, 13 tasks,
-- 14 who did it, 15 a task or a note, 16 the hold, 17 the reading, 18 write.
create function platform.open_job(p_tenant_id uuid, p_job jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_job jsonb;
  v_reason text;
  v_unit_id uuid;
  v_key uuid;
  v_hash text;
  v_currency text;
  v_unit platform.units%rowtype;
  v_twin platform.maintenance_jobs%rowtype;
  v_task record;
  v_person uuid;
  v_hold jsonb;
  v_block uuid;
  v_id uuid;
  v_constraint text;
begin
  -- 1 to 3.
  if not platform_private.has_role(p_tenant_id, platform_private.care_roles('job')) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  v_job := platform_private.check_job(p_job, array['unit_id', 'idempotency_key'], array[
    'tasks', 'notes', 'done_by_kind', 'done_by_user', 'garage_name', 'parts_cost',
    'labour_cost', 'hold', 'hold_until']);
  v_reason := platform_private.job_cost_refusal(p_tenant_id, v_job);
  if v_reason is not null then
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;
  v_unit_id := (v_job ->> 'unit_id')::uuid;
  v_key := (v_job ->> 'idempotency_key')::uuid;
  v_person := (v_job ->> 'done_by_user')::uuid;
  v_hash := md5('open_job ' || (
    p_job - array['idempotency_key', 'parts_cost', 'labour_cost'])::text);

  -- 4 to 6. Not found, or another shop's: the same answer.
  if not exists (
    select 1 from platform.units u where u.id = v_unit_id and u.tenant_id = p_tenant_id)
  then
    raise exception 'unit_not_found' using errcode = 'P0001';
  end if;
  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
  perform platform_private.lock_units(array[v_unit_id]);
  select * into v_unit
  from platform.units u where u.id = v_unit_id and u.tenant_id = p_tenant_id;
  if v_unit.id is null then
    raise exception 'unit_not_found' using errcode = 'P0001';
  end if;
  -- 7.
  if v_unit.product_type <> 'vehicle' then
    raise exception 'not_a_vehicle' using errcode = '22023';
  end if;

  -- 8. The job as it is now, whatever happened to it since.
  select * into v_twin
  from platform.maintenance_jobs j
  where j.tenant_id = p_tenant_id and j.idempotency_key = v_key;
  if v_twin.id is not null then
    if v_twin.request_hash <> v_hash
      or v_twin.created_by is distinct from (select platform_private.app_uid())
      or (v_job ?| array['parts_cost', 'labour_cost'] and (
        select (c.first_parts_cost, c.first_labour_cost) is distinct from (
          (v_job ->> 'parts_cost')::bigint, (v_job ->> 'labour_cost')::bigint)
        from (select 1) one
        left join platform.maintenance_job_costs c on c.job_id = v_twin.id))
    then
      return jsonb_build_object('ok', false, 'reason', 'key_reused', 'job_id', v_twin.id);
    end if;
    return jsonb_build_object(
      'ok', true, 'repeat', true, 'job_id', v_twin.id, 'status', v_twin.status,
      'updated_at', v_twin.updated_at,
      'hold', (
        select jsonb_build_object(
          'block_id', b.id, 'from', lower(b.period), 'until', upper(b.period))
        from platform.unit_blocks b
        where b.id = v_twin.block_id and b.kind = 'downtime' and b.unit_id = v_twin.unit_id));
  end if;

  if v_unit.status in ('sold', 'retired', 'lost') then
    return jsonb_build_object('ok', false, 'reason', 'unit_not_in_fleet');
  end if;
  -- 13.
  for v_task in
    select t.id, t.archived_at
    from jsonb_array_elements(v_job -> 'tasks') e
    left join platform.service_tasks t
      on t.id = (e ->> 'task_id')::uuid and t.tenant_id = p_tenant_id
  loop
    if v_task.id is null then
      raise exception 'task_not_found' using errcode = 'P0001';
    elsif v_task.archived_at is not null then
      raise exception 'task_archived' using errcode = 'P0001';
    end if;
  end loop;
  -- 14.
  if v_person is not null and not exists (
    select 1 from platform.memberships m
    where m.tenant_id = p_tenant_id and m.user_id = v_person)
  then
    return jsonb_build_object('ok', false, 'reason', 'invalid_person');
  end if;
  -- 15.
  if coalesce(jsonb_array_length(v_job -> 'tasks'), 0) = 0 and v_job ->> 'notes' is null then
    return jsonb_build_object('ok', false, 'reason', 'nothing_done');
  end if;
  -- 16.
  if (v_job -> 'hold')::boolean then
    v_hold := platform_private.job_hold_start(
      p_tenant_id, v_unit_id, (v_job ->> 'hold_until')::timestamptz);
    if not (v_hold ->> 'ok')::boolean then
      return v_hold;
    end if;
    -- 18.
    insert into platform.unit_blocks (tenant_id, unit_id, kind, period)
    values (p_tenant_id, v_unit_id, 'downtime', tstzrange(
      (v_hold ->> 'from')::timestamptz, (v_job ->> 'hold_until')::timestamptz, '[)'))
    returning id into v_block;
  end if;
  insert into platform.maintenance_jobs (
    tenant_id, unit_id, status, opened_at, done_by_kind, done_by_user, garage_name, notes,
    block_id, idempotency_key, request_hash)
  values (
    p_tenant_id, v_unit_id, 'open', clock_timestamp(), v_job ->> 'done_by_kind', v_person,
    v_job ->> 'garage_name', v_job ->> 'notes', v_block, v_key, v_hash)
  returning id into v_id;
  perform platform_private.write_job_parts(
    p_tenant_id, v_unit_id, v_id, v_job, v_currency, true);

  return (
    select jsonb_build_object(
      'ok', true, 'repeat', false, 'job_id', j.id, 'status', j.status,
      'updated_at', j.updated_at,
      'hold', case when b.id is not null then jsonb_build_object(
        'block_id', b.id, 'from', lower(b.period), 'until', upper(b.period)) end)
    from platform.maintenance_jobs j
    left join platform.unit_blocks b on b.id = j.block_id
    where j.id = v_id);
exception
  -- Somebody holds a row this may not wait for, or something was booked
  -- without this vehicle's lock: nothing is written, and it can be sent again.
  when lock_not_available or deadlock_detected or exclusion_violation then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  when foreign_key_violation then
    get stacked diagnostics v_constraint = constraint_name;
    -- The shop's currency changed since this call read it.
    if v_constraint = 'maintenance_job_costs_currency_fkey' then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
    end if;
    raise;
  when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    -- The same key, for another vehicle, a moment earlier.
    if v_constraint = 'maintenance_jobs_idempotency_key' then
      return jsonb_build_object('ok', false, 'reason', 'key_reused', 'job_id', (
        select j.id from platform.maintenance_jobs j
        where j.tenant_id = p_tenant_id and j.idempotency_key = v_key));
    end if;
    raise;
end;
$function$;

create function platform.log_job(p_tenant_id uuid, p_job jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_job jsonb;
  v_reason text;
  v_unit_id uuid;
  v_key uuid;
  v_hash text;
  v_currency text;
  v_unit platform.units%rowtype;
  v_twin platform.maintenance_jobs%rowtype;
  v_task record;
  v_person uuid;
  v_place jsonb;
  v_reading jsonb;
  v_id uuid;
  v_constraint text;
begin
  -- 1 to 3.
  if not platform_private.has_role(p_tenant_id, platform_private.care_roles('job')) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  v_job := platform_private.check_job(p_job,
    array['unit_id', 'idempotency_key', 'odometer_km'], array[
    'tasks', 'notes', 'done_by_kind', 'done_by_user', 'garage_name', 'parts_cost',
    'labour_cost', 'done_on', 'lower_answer']);
  v_reason := platform_private.job_cost_refusal(p_tenant_id, v_job);
  if v_reason is not null then
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;
  v_unit_id := (v_job ->> 'unit_id')::uuid;
  v_key := (v_job ->> 'idempotency_key')::uuid;
  v_person := (v_job ->> 'done_by_user')::uuid;
  v_hash := md5('log_job ' || (
    p_job - array['idempotency_key', 'parts_cost', 'labour_cost'])::text);

  -- 4 to 6. Not found, or another shop's: the same answer.
  if not exists (
    select 1 from platform.units u where u.id = v_unit_id and u.tenant_id = p_tenant_id)
  then
    raise exception 'unit_not_found' using errcode = 'P0001';
  end if;
  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
  perform platform_private.lock_units(array[v_unit_id]);
  select * into v_unit
  from platform.units u where u.id = v_unit_id and u.tenant_id = p_tenant_id;
  if v_unit.id is null then
    raise exception 'unit_not_found' using errcode = 'P0001';
  end if;
  -- 7. Any status: a sold vehicle's last service is still worth knowing.
  if v_unit.product_type <> 'vehicle' then
    raise exception 'not_a_vehicle' using errcode = '22023';
  end if;

  -- 8. The job as it is now, whatever happened to it since.
  select * into v_twin
  from platform.maintenance_jobs j
  where j.tenant_id = p_tenant_id and j.idempotency_key = v_key;
  if v_twin.id is not null then
    if v_twin.request_hash <> v_hash
      or v_twin.created_by is distinct from (select platform_private.app_uid())
      or (v_job ?| array['parts_cost', 'labour_cost'] and (
        select (c.first_parts_cost, c.first_labour_cost) is distinct from (
          (v_job ->> 'parts_cost')::bigint, (v_job ->> 'labour_cost')::bigint)
        from (select 1) one
        left join platform.maintenance_job_costs c on c.job_id = v_twin.id))
    then
      return jsonb_build_object('ok', false, 'reason', 'key_reused', 'job_id', v_twin.id);
    end if;
    return jsonb_build_object(
      'ok', true, 'repeat', true, 'job_id', v_twin.id, 'status', v_twin.status,
      'updated_at', v_twin.updated_at, 'done_on', v_twin.done_on,
      'odometer_km', v_twin.odometer_km, 'current_odometer_km', v_unit.current_odometer_km,
      'moved', false);
  end if;

  -- 9. Read again under the row: a typed reading takes no vehicle's lock.
  select * into v_unit
  from platform.units u where u.id = v_unit_id
  for no key update nowait;
  -- 13.
  for v_task in
    select t.id, t.archived_at
    from jsonb_array_elements(v_job -> 'tasks') e
    left join platform.service_tasks t
      on t.id = (e ->> 'task_id')::uuid and t.tenant_id = p_tenant_id
  loop
    if v_task.id is null then
      raise exception 'task_not_found' using errcode = 'P0001';
    elsif v_task.archived_at is not null then
      raise exception 'task_archived' using errcode = 'P0001';
    end if;
  end loop;
  -- 14.
  if v_person is not null and not exists (
    select 1 from platform.memberships m
    where m.tenant_id = p_tenant_id and m.user_id = v_person)
  then
    return jsonb_build_object('ok', false, 'reason', 'invalid_person');
  end if;
  -- 15.
  if coalesce(jsonb_array_length(v_job -> 'tasks'), 0) = 0 and v_job ->> 'notes' is null then
    return jsonb_build_object('ok', false, 'reason', 'nothing_done');
  end if;
  -- 17.
  v_place := platform_private.job_reading(
    v_unit_id, (v_job ->> 'done_on')::date, (v_job ->> 'odometer_km')::numeric,
    v_job ->> 'lower_answer');
  if not (v_place ->> 'ok')::boolean then
    return v_place;
  end if;

  -- 18.
  insert into platform.maintenance_jobs (
    tenant_id, unit_id, status, opened_at, done_on, closed_at, odometer_km, done_by_kind,
    done_by_user, garage_name, notes, idempotency_key, request_hash)
  values (
    p_tenant_id, v_unit_id, 'done', clock_timestamp(), (v_place ->> 'day')::date,
    clock_timestamp(), (v_job ->> 'odometer_km')::numeric, v_job ->> 'done_by_kind',
    v_person, v_job ->> 'garage_name', v_job ->> 'notes', v_key, v_hash)
  returning id into v_id;
  perform platform_private.write_job_parts(
    p_tenant_id, v_unit_id, v_id, v_job, v_currency, true);
  v_reading := platform_private.write_odometer(
    p_tenant_id, v_unit_id, (v_job ->> 'odometer_km')::numeric, 'service',
    (v_place ->> 'at')::timestamptz, v_id, null, (v_place ->> 'confirm')::boolean);
  -- job_reading() asked everything there is to ask, under the same row.
  if not (v_reading ->> 'ok')::boolean then
    raise exception 'reading_refused' using errcode = 'P0001';
  end if;

  return (
    select jsonb_build_object(
      'ok', true, 'repeat', false, 'job_id', j.id, 'status', j.status,
      'updated_at', j.updated_at, 'done_on', j.done_on, 'odometer_km', j.odometer_km,
      'current_odometer_km', v_reading -> 'current', 'moved', v_reading -> 'moved')
    from platform.maintenance_jobs j where j.id = v_id);
exception
  when lock_not_available or deadlock_detected or exclusion_violation then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  when foreign_key_violation then
    get stacked diagnostics v_constraint = constraint_name;
    -- The shop's currency changed since this call read it.
    if v_constraint = 'maintenance_job_costs_currency_fkey' then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
    end if;
    raise;
  when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    -- The same key, for another vehicle, a moment earlier.
    if v_constraint = 'maintenance_jobs_idempotency_key' then
      return jsonb_build_object('ok', false, 'reason', 'key_reused', 'job_id', (
        select j.id from platform.maintenance_jobs j
        where j.tenant_id = p_tenant_id and j.idempotency_key = v_key));
    end if;
    raise;
end;
$function$;

create function platform.close_job(p_tenant_id uuid, p_job jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_job jsonb;
  v_reason text;
  v_id uuid;
  v_unit_id uuid;
  v_currency text;
  v_row platform.maintenance_jobs%rowtype;
  v_block uuid;
  v_task record;
  v_kind text;
  v_person uuid;
  v_garage text;
  v_notes text;
  v_place jsonb;
  v_reading jsonb;
  v_hold_ended boolean := false;
  v_constraint text;
begin
  -- 1 to 3.
  if not platform_private.has_role(p_tenant_id, platform_private.care_roles('job')) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  v_job := platform_private.check_job(p_job,
    array['id', 'expected_updated_at', 'odometer_km'], array[
    'tasks', 'notes', 'done_by_kind', 'done_by_user', 'garage_name', 'parts_cost',
    'labour_cost', 'done_on', 'lower_answer']);
  v_reason := platform_private.job_cost_refusal(p_tenant_id, v_job);
  if v_reason is not null then
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;
  v_id := (v_job ->> 'id')::uuid;

  -- 4 to 6. Not found, or another shop's: the same answer. A job never
  -- changes its vehicle.
  select j.unit_id into v_unit_id
  from platform.maintenance_jobs j where j.id = v_id and j.tenant_id = p_tenant_id;
  if v_unit_id is null then
    raise exception 'job_not_found' using errcode = 'P0001';
  end if;
  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
  perform platform_private.lock_units(array[v_unit_id]);
  select * into v_row
  from platform.maintenance_jobs j where j.id = v_id and j.tenant_id = p_tenant_id;
  if v_row.id is null then
    raise exception 'job_not_found' using errcode = 'P0001';
  end if;

  -- 9 to 11. The vehicle's row, the job's own hold, the job.
  perform 1 from platform.units u where u.id = v_unit_id for no key update nowait;
  select b.id into v_block
  from platform.unit_blocks b
  where b.id = v_row.block_id and b.kind = 'downtime' and b.unit_id = v_unit_id
  for update nowait;
  select * into v_row
  from platform.maintenance_jobs j
  where j.id = v_id and j.tenant_id = p_tenant_id
  for no key update;
  -- 12.
  if v_row.is_history then
    return jsonb_build_object('ok', false, 'reason', 'history_job');
  end if;
  if v_row.status <> 'open' then
    return jsonb_build_object('ok', false, 'reason', 'not_open', 'status', v_row.status);
  end if;
  if v_row.updated_at <> (v_job ->> 'expected_updated_at')::timestamptz then
    return jsonb_build_object('ok', false, 'reason', 'stale');
  end if;
  -- 13. One the job has already may be archived since.
  for v_task in
    select t.id, t.archived_at, mt.id as has_it
    from jsonb_array_elements(v_job -> 'tasks') e
    left join platform.service_tasks t
      on t.id = (e ->> 'task_id')::uuid and t.tenant_id = p_tenant_id
    left join platform.maintenance_job_tasks mt on mt.job_id = v_id and mt.task_id = t.id
  loop
    if v_task.id is null then
      raise exception 'task_not_found' using errcode = 'P0001';
    elsif v_task.archived_at is not null and v_task.has_it is null then
      raise exception 'task_archived' using errcode = 'P0001';
    end if;
  end loop;
  -- 14. What is left out stays; the person belongs to in_house and the
  -- garage's name to garage. Somebody on the job already may have left.
  v_kind := case when v_job ? 'done_by_kind'
    then v_job ->> 'done_by_kind' else v_row.done_by_kind end;
  v_person := case when v_kind = 'in_house' then
    case when v_job ? 'done_by_user'
      then (v_job ->> 'done_by_user')::uuid else v_row.done_by_user end end;
  v_garage := case when v_kind = 'garage' then
    case when v_job ? 'garage_name'
      then v_job ->> 'garage_name' else v_row.garage_name end end;
  if v_person is distinct from v_row.done_by_user and v_person is not null and not exists (
    select 1 from platform.memberships m
    where m.tenant_id = p_tenant_id and m.user_id = v_person)
  then
    return jsonb_build_object('ok', false, 'reason', 'invalid_person');
  end if;
  -- 15.
  v_notes := case when v_job ? 'notes' then v_job ->> 'notes' else v_row.notes end;
  if v_notes is null and (case
    when v_job ? 'tasks' then jsonb_array_length(v_job -> 'tasks') = 0
    else not exists (select 1 from platform.maintenance_job_tasks t where t.job_id = v_id) end)
  then
    return jsonb_build_object('ok', false, 'reason', 'nothing_done');
  end if;
  -- 17.
  v_place := platform_private.job_reading(
    v_unit_id, (v_job ->> 'done_on')::date, (v_job ->> 'odometer_km')::numeric,
    v_job ->> 'lower_answer');
  if not (v_place ->> 'ok')::boolean then
    return v_place;
  end if;

  -- 18. The hold; the dropped tasks while the job is still open, so that the
  -- audit log never says they were done; the job; the rest.
  if v_block is not null then
    v_hold_ended := platform_private.end_job_hold(v_block);
  end if;
  if v_job ? 'tasks' then
    delete from platform.maintenance_job_tasks t
    where t.job_id = v_id and not exists (
      select 1 from jsonb_array_elements(v_job -> 'tasks') e
      where (e ->> 'task_id')::uuid = t.task_id);
  end if;
  update platform.maintenance_jobs j
  set status = 'done', done_on = (v_place ->> 'day')::date, closed_at = clock_timestamp(),
    odometer_km = (v_job ->> 'odometer_km')::numeric, done_by_kind = v_kind,
    done_by_user = v_person, garage_name = v_garage, notes = v_notes,
    -- A block that is no longer this job's is forgotten, and left alone.
    block_id = case when v_block is not null then j.block_id end
  where j.id = v_id;
  perform platform_private.write_job_parts(
    p_tenant_id, v_unit_id, v_id, v_job, v_currency, false);
  v_reading := platform_private.write_odometer(
    p_tenant_id, v_unit_id, (v_job ->> 'odometer_km')::numeric, 'service',
    (v_place ->> 'at')::timestamptz, v_id, null, (v_place ->> 'confirm')::boolean);
  -- job_reading() asked everything there is to ask, under the same row.
  if not (v_reading ->> 'ok')::boolean then
    raise exception 'reading_refused' using errcode = 'P0001';
  end if;

  return (
    select jsonb_build_object(
      'ok', true, 'job_id', j.id, 'status', j.status, 'updated_at', j.updated_at,
      'done_on', j.done_on, 'odometer_km', j.odometer_km,
      'current_odometer_km', v_reading -> 'current', 'moved', v_reading -> 'moved',
      'hold_ended', v_hold_ended)
    from platform.maintenance_jobs j where j.id = v_id);
exception
  when lock_not_available or deadlock_detected or exclusion_violation then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  when foreign_key_violation then
    get stacked diagnostics v_constraint = constraint_name;
    -- The shop's currency changed since this call read it.
    if v_constraint = 'maintenance_job_costs_currency_fkey' then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
    end if;
    raise;
end;
$function$;

create function platform.void_job(p_tenant_id uuid, p_job_id uuid, p_reason text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_why text := nullif(btrim(p_reason, E' \t\n\r'), '');
  v_unit_id uuid;
  v_row platform.maintenance_jobs%rowtype;
  v_blocks uuid[];
begin
  -- 1, 2.
  if not platform_private.has_role(p_tenant_id, platform_private.care_roles('void')) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_job_id is null or v_why is null or char_length(v_why) > 500 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  -- 4 to 6.
  select j.unit_id into v_unit_id
  from platform.maintenance_jobs j where j.id = p_job_id and j.tenant_id = p_tenant_id;
  if v_unit_id is null then
    raise exception 'job_not_found' using errcode = 'P0001';
  end if;
  perform platform_private.lock_units(array[v_unit_id]);
  select * into v_row
  from platform.maintenance_jobs j where j.id = p_job_id and j.tenant_id = p_tenant_id;
  if v_row.id is null then
    raise exception 'job_not_found' using errcode = 'P0001';
  end if;
  -- 10, 11. Every hold the job has had, then the job.
  select coalesce(array_agg(x.id), '{}') into v_blocks
  from (
    select b.id
    from platform.unit_blocks b
    where (b.id = v_row.block_id or b.id = any (v_row.earlier_block_ids))
      and b.kind = 'downtime' and b.unit_id = v_unit_id
    order by b.id
    for update nowait
  ) x;
  select * into v_row
  from platform.maintenance_jobs j
  where j.id = p_job_id and j.tenant_id = p_tenant_id
  for no key update;
  -- 12.
  if v_row.is_history then
    return jsonb_build_object('ok', false, 'reason', 'history_job');
  end if;
  if v_row.status = 'void' then
    return jsonb_build_object('ok', false, 'reason', 'already_void');
  end if;

  -- 18. Whole, ended or not: an ended one can still stand in the way of
  -- undoing a return. The audit log keeps each.
  delete from platform.unit_blocks b where b.id = any (v_blocks);
  update platform.maintenance_jobs j
  set status = 'void', voided_by = (select platform_private.app_uid()), void_reason = v_why,
    closed_at = coalesce(j.closed_at, clock_timestamp()), block_id = null,
    earlier_block_ids = '{}'
  where j.id = p_job_id;
  return (
    select jsonb_build_object(
      'ok', true, 'job_id', j.id, 'status', j.status, 'updated_at', j.updated_at,
      'hold_removed', cardinality(v_blocks) > 0)
    from platform.maintenance_jobs j where j.id = p_job_id);
exception
  when lock_not_available or deadlock_detected or exclusion_violation then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.open_job(uuid, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function platform.log_job(uuid, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function platform.close_job(uuid, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function platform.void_job(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function platform.open_job(uuid, jsonb) to authenticated;
grant execute on function platform.log_job(uuid, jsonb) to authenticated;
grant execute on function platform.close_job(uuid, jsonb) to authenticated;
grant execute on function platform.void_job(uuid, uuid, text) to authenticated;

-- 4. The read -----------------------------------------------------------------------------------
-- Every open job of the shop (p_unit_ids null) or of some vehicles, oldest
-- first, on a vehicle that has left the fleet too. No money, no customer and
-- no note's text. A plan for every call: with p_unit_ids null or a list, one
-- kept plan is wrong for one of the two.
create function platform.open_jobs(p_tenant_id uuid, p_unit_ids uuid[] default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
set plan_cache_mode = 'force_custom_plan'
as $function$
declare
  v_role text := platform_private.read_role(p_tenant_id);
  v_as_of timestamptz := clock_timestamp();
begin
  if v_role is null
    or not exists (select 1 from platform.tenants t where t.id = p_tenant_id)
    or (v_role <> 'service_role'
      and not v_role::platform.platform_role = any (platform_private.care_roles('read')))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  return jsonb_build_object('ok', true, 'as_of', v_as_of, 'jobs', coalesce((
    select jsonb_agg(jsonb_build_object(
      'job_id', j.id, 'unit_id', j.unit_id, 'unit_status', u.status,
      'opened_at', j.opened_at, 'updated_at', j.updated_at,
      'tasks', coalesce((
        select jsonb_agg(jsonb_build_object('task_id', t.id, 'code', t.code, 'name', t.name)
          order by t.position, t.id)
        from platform.maintenance_job_tasks mt
        join platform.service_tasks t on t.id = mt.task_id
        where mt.job_id = j.id), '[]'::jsonb),
      'has_note', j.notes is not null,
      'hold', jsonb_build_object(
        'state', case
          when b.id is null then 'none'
          when upper_inf(b.period) or upper(b.period) > v_as_of then 'running'
          else 'ended' end,
        'block_id', b.id, 'from', lower(b.period), 'until', upper(b.period)))
      order by j.opened_at, j.id)
    from platform.maintenance_jobs j
    join platform.units u on u.id = j.unit_id
    left join platform.unit_blocks b
      on b.id = j.block_id and b.kind = 'downtime' and b.unit_id = j.unit_id
    where j.tenant_id = p_tenant_id and j.status = 'open'
      and (p_unit_ids is null or j.unit_id = any (p_unit_ids))), '[]'::jsonb));
end;
$function$;

revoke all on function platform.open_jobs(uuid, uuid[])
  from public, anon, authenticated, service_role;
grant execute on function platform.open_jobs(uuid, uuid[]) to authenticated, service_role;

-- 5. Undoing a return names the job in its way ---------------------------------------------------
-- As it was but for its answer to exclusion_violation. No lock is added: the
-- vehicles' locks are held there, and nothing is written.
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
  -- The jobs whose holds are in the way (fleet care 5b).
  v_jobs jsonb;
  v_others boolean;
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
      -- What stands in the time this undo wanted. One that is a job's (its
      -- own hold, still downtime on its own vehicle) is named: voiding the
      -- job clears it (fleet care 5b).
      select
        jsonb_agg(x.job order by x.opened_at, x.job_id) filter (where x.job_id is not null),
        bool_or(x.job_id is null)
      into v_jobs, v_others
      from (
        select j.id as job_id, j.opened_at,
          jsonb_build_object(
            'job_id', j.id, 'unit_id', j.unit_id, 'status', j.status,
            'opened_at', j.opened_at,
            'tasks', coalesce((
              select jsonb_agg(
                jsonb_build_object('task_id', t.id, 'code', t.code, 'name', t.name)
                order by t.position, t.id)
              from platform.maintenance_job_tasks mt
              join platform.service_tasks t on t.id = mt.task_id
              where mt.job_id = j.id), '[]'::jsonb),
            'from', min(lower(b.period)),
            'until', case when not bool_or(upper_inf(b.period)) then max(upper(b.period)) end
          ) as job
        from platform.unit_blocks w
        join platform.reservations r on r.id = w.reservation_id
        join platform.unit_blocks b
          on b.unit_id = w.unit_id
          and lower(b.period) < upper(r.block_period)
          and (upper_inf(b.period) or upper(b.period) > lower(w.period))
          and (b.reservation_id is null or b.reservation_id <> all (v_target))
        left join platform.maintenance_jobs j
          on j.unit_id = b.unit_id and b.kind = 'downtime'
          and (j.block_id = b.id or b.id = any (j.earlier_block_ids))
        where w.reservation_id = any (v_target)
        group by j.id
      ) x;
      if v_jobs is not null then
        return jsonb_build_object('ok', false, 'reason', 'unit_taken',
          'in_the_way', jsonb_build_object('jobs', v_jobs, 'others', v_others));
      end if;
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

-- 6. End check ----------------------------------------------------------------------------------
do $check$
declare
  v record;
begin
  if (select count(*) from pg_constraint c
      where c.conrelid = 'platform.maintenance_jobs'::regclass and c.convalidated
        and c.conname in ('maintenance_jobs_key_pair', 'maintenance_jobs_history_has_no_call')) <> 2
    or (select count(*) from pg_index i
        where i.indrelid = 'platform.maintenance_jobs'::regclass and i.indisvalid
          and i.indexrelid in (to_regclass('platform.maintenance_jobs_idempotency_key'),
            to_regclass('platform.maintenance_jobs_open'))) <> 2
  then
    raise exception 'maintenance_jobs: a check or an index is missing';
  end if;
  -- The functions: definer, volatility, settings, and executable by exactly
  -- who they should be (grantees besides the owner).
  for v in
    select * from (values
      ('platform_private.check_job(jsonb,text[],text[])', 'i', false, array[]::text[]),
      ('platform_private.job_cost_refusal(uuid,jsonb)', 's', false, array[]::text[]),
      ('platform_private.local_day_end(date,text)', 's', false, array[]::text[]),
      ('platform_private.job_reading(uuid,date,numeric,text)', 'v', false, array[]::text[]),
      ('platform_private.job_hold_start(uuid,uuid,timestamp with time zone,uuid)', 'v', false,
        array[]::text[]),
      ('platform_private.end_job_hold(uuid)', 'v', false, array[]::text[]),
      ('platform_private.write_job_parts(uuid,uuid,uuid,jsonb,text,boolean)', 'v', false,
        array[]::text[]),
      ('platform.open_job(uuid,jsonb)', 'v', false, array['authenticated']),
      ('platform.close_job(uuid,jsonb)', 'v', false, array['authenticated']),
      ('platform.log_job(uuid,jsonb)', 'v', false, array['authenticated']),
      ('platform.void_job(uuid,uuid,text)', 'v', false, array['authenticated']),
      ('platform.open_jobs(uuid,uuid[])', 's', true, array['authenticated', 'service_role']),
      ('platform.revert_return(uuid,uuid,uuid)', 'v', false, array['authenticated'])
    ) as t(name, volatility, planned, grantees)
  loop
    if not exists (
      select from pg_proc p
      where p.oid = to_regprocedure(v.name)
        and p.prosecdef
        and p.provolatile::text = v.volatility
        and (select array_agg(c order by c) from unnest(p.proconfig) c)
          = case when v.planned
              then array['lock_timeout=6s', 'plan_cache_mode=force_custom_plan', 'search_path=""']
              else array['lock_timeout=6s', 'search_path=""'] end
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
