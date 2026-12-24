-- An odometer reading is asked about, never refused (issue 337;
-- docs/phase-1b-plan.md §2.3). Mark, 23 Dec 2026: "There should never be a
-- block from somebody changing the odometer, higher or lower. A question is
-- all right. But ultimately they can enter any number they want."
--
-- Two places had no way on:
--   platform_private.job_reading()   a finished job of a past day whose
--       reading is above the vehicle's, while a later reading is there. It
--       still answers `above_odometer`, now with "log_only" to choose: the job
--       keeps its reading, the log gets it at the job's moment, and the
--       vehicle's odometer stays. Nothing else in the function changes. This
--       ends the known limit in 20270101002500: a job from before a
--       speedometer was replaced can be saved.
--   platform.set_last_done()         a "last done" above the vehicle's
--       reading. A sixth parameter, p_above_ok (false when left out). Without
--       it the answer is `above_odometer`, as before; with true the entry is
--       saved. No reading is written and the vehicle's odometer stays. The
--       function with five parameters is dropped here: a call that leaves the
--       sixth out finds this one, and there are never two.
--
-- And a new odometer starts the count again. Mark, 23 Dec 2026: "if somebody
-- puts in a new odometer and updates the odometer to 0, then the 3,000 km
-- countdown (or whatever mileage they use) starts from there. No need to ask
-- for last done date or get more in depth."
--   platform.service_basis()         while the vehicle's odometer is below the
--       km a task counts from, the distance counts from the first live lower
--       reading after the last one at or above that km, and `counted_from`
--       says so (`odometer_changed`: true; the key is left out otherwise).
--       When no reading was ever that high (a job done just before the
--       speedometer was replaced, entered afterwards), the log's highest
--       reading takes that km's place in the search. A vehicle whose odometer
--       was never lowered counts as before. A reading that was only logged is
--       skipped in both searches. The days go on as they were. Once the
--       odometer is at or above that km again, the count is as before, so a
--       typing mistake put right leaves it alone. A task that was never done does the
--       same from what the odometer showed at its start. Nothing is stored:
--       it is worked out here, where what a task counts from always was.
--       Limits: docs/phase-1b-plan.md, section 2.4.
--
--   odometer_readings_unit_superseded   an index of a vehicle's corrected
--       readings, which are few. service_basis() asks of every vehicle with a
--       task that was never done whether it has one; without the index that
--       reads the vehicle's whole log, which grows for as long as the shop
--       is open.
--
-- Each function is guarded by the md5 of the text it replaces.
--
-- Locks: none is added or changed in either function (root CLAUDE.md › Lock
-- order, the care writers and the job functions; service_basis() is a read and takes
-- none). This migration's own locks, both taken at its start and both under
-- the 3-second transaction-local lock timeout:
--   1. maintenance_jobs, in the mode that only another fleet care migration
--      waits for, so that the two take turns.
--   2. odometer_readings, `share`, which the index needs.
-- What waits meanwhile: every save that writes a reading (the odometer box,
-- Details with another odometer, a new vehicle, a pickup or a return with a
-- reading, a finished job) and the delete of a vehicle. Reads go on, and so
-- does every other save. They wait from the moment this migration asks for
-- the second lock, for at most 3 seconds while it waits for saves that are
-- under way, and then until it commits: one read of the readings to build
-- the index, and three functions. A save that waits longer than its own lock
-- timeout (6 seconds) fails with nothing saved, says so, and has to be pressed
-- again; a shorter wait is only a slow save. If the migration can't have a
-- lock within its 3 seconds it fails with 55P03, nothing is kept and the push
-- can be sent again.
--
-- Written once for Supabase and Neon: no auth schema, no extension, no role
-- setting.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.maintenance_jobs in share update exclusive mode;
  lock table platform.odometer_readings in share mode;
end
$$;

do $guard$
declare
  v record;
begin
  for v in
    select * from (values
      ('platform_private.job_reading(uuid,date,numeric,text)', '350fd21248b09e77f89caf84582b0a82'),
      ('platform.set_last_done(uuid,uuid,uuid,date,numeric)', '05f3ecbc308d8d68704331613ea05e78'),
      ('platform.service_basis(uuid,uuid[])', '9b5033f04f8adb4848917eaf4c22331d')
    ) as f (name, expected)
  loop
    if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure(v.name))
      is distinct from v.expected
    then
      raise exception '% is not the version this migration replaces', v.name;
    end if;
  end loop;
  -- What must be the same afterwards, for the end check.
  perform set_config('mw.service_basis_before', (
    select concat_ws(' | ', p.proowner::regrole, p.prosecdef, p.provolatile, p.proacl::text)
    from pg_proc p
    where p.oid = 'platform.service_basis(uuid,uuid[])'::regprocedure), true);
end
$guard$;

-- 1. A job's reading ----------------------------------------------------------------------------
-- As 20270101002500 left it, but for step 5. What it answers is told there.
create or replace function platform_private.job_reading(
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
    -- 5. Something is later, and the vehicle never showed this much. Only a
    -- past day comes here (1. took today's): it can be kept as that day's.
    v_reason := 'above_odometer';
    v_answers := array['log_only'];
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

revoke all on function platform_private.job_reading(uuid, date, numeric, text)
  from public, anon, authenticated, service_role;

-- 2. "Last done" --------------------------------------------------------------------------------
-- As 20270101001200 left it, but for the sixth parameter and what it does.
drop function platform.set_last_done(uuid, uuid, uuid, date, numeric);

create function platform.set_last_done(
  p_tenant_id uuid,
  p_unit_id uuid,
  p_task_id uuid,
  p_done_on date,
  p_km numeric,
  p_above_ok boolean default false
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_unit platform.units%rowtype;
  v_task platform.service_tasks%rowtype;
  v_removing boolean;
  v_job uuid;
  v_now timestamptz;
  v_today date;
  v_attempt integer := 0;
begin
  if (select platform_private.app_role()) is distinct from 'service_role'
    and not platform_private.has_role(
      p_tenant_id, platform_private.care_roles('last_done'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_tenant_id is null or p_unit_id is null or p_task_id is null
    or (p_done_on is null) <> (p_km is null)
    or p_done_on < date '2000-01-01' or not isfinite(p_done_on)
    or p_km < 0 or p_km > 99999999.9 or p_km <> round(p_km, 1)
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_removing := p_done_on is null;

  select * into v_unit
  from platform.units u
  where u.id = p_unit_id and u.tenant_id = p_tenant_id;
  -- Not found, or another shop's: the same answer.
  if v_unit.id is null then
    raise exception 'unit_not_found' using errcode = 'P0001';
  end if;
  if v_unit.product_type <> 'vehicle' then
    raise exception 'not_a_vehicle' using errcode = '22023';
  end if;
  select * into v_task
  from platform.service_tasks t
  where t.id = p_task_id and t.tenant_id = p_tenant_id;
  if v_task.id is null then
    raise exception 'task_not_found' using errcode = 'P0001';
  end if;
  -- An archived task's entry can still be removed.
  if not v_removing and v_task.archived_at is not null then
    raise exception 'task_archived' using errcode = 'P0001';
  end if;

  loop
    v_attempt := v_attempt + 1;
    -- The entry there is, its job's row held. A twin that removed it while
    -- this waited leaves nothing to find.
    select j.id into v_job
    from platform.maintenance_job_tasks t
    join platform.maintenance_jobs j on j.id = t.job_id
    where t.unit_id = p_unit_id and t.task_id = p_task_id and t.is_history
    for no key update of j;

    if v_removing then
      if v_job is null then
        return jsonb_build_object('ok', true, 'removed', false);
      end if;
      -- Its task row goes by the key's cascade.
      delete from platform.maintenance_jobs j where j.id = v_job;
      return jsonb_build_object('ok', true, 'removed', true);
    end if;

    -- The clock, read with the row held (or none to hold).
    v_now := clock_timestamp();
    select (v_now at time zone l.timezone)::date into v_today
    from platform.locations l where l.id = v_unit.location_id;
    if p_done_on > v_today then
      raise exception 'date_in_future' using errcode = 'P0001';
    end if;
    -- Asked once, never refused: with the yes it is saved, and the vehicle's
    -- own reading is left as it is.
    if p_km > v_unit.current_odometer_km and p_above_ok is not true then
      return jsonb_build_object(
        'ok', false, 'reason', 'above_odometer',
        'current', v_unit.current_odometer_km);
    end if;

    if v_job is not null then
      -- One UPDATE of the job; the trigger carries it to the task row.
      update platform.maintenance_jobs j
      set done_on = p_done_on, odometer_km = p_km, closed_at = v_now
      where j.id = v_job;
      return jsonb_build_object('ok', true, 'job_id', v_job, 'replaced', true);
    end if;

    begin
      insert into platform.maintenance_jobs (
        tenant_id, unit_id, status, is_history, opened_at, done_on, closed_at,
        odometer_km)
      values (
        p_tenant_id, p_unit_id, 'done', true, v_now, p_done_on, v_now, p_km)
      returning id into v_job;
      insert into platform.maintenance_job_tasks (tenant_id, job_id, unit_id, task_id)
      values (p_tenant_id, v_job, p_unit_id, p_task_id);
      return jsonb_build_object('ok', true, 'job_id', v_job, 'replaced', false);
    exception
      when foreign_key_violation then
        -- The vehicle was deleted after the checks above.
        raise exception 'unit_not_found' using errcode = 'P0001';
      when unique_violation then
        -- A twin's entry landed first: find it and replace it. Once only.
        if v_attempt >= 2 then
          return jsonb_build_object('ok', false, 'reason', 'try_again');
        end if;
        v_job := null;
    end;
  end loop;
end;
$function$;

revoke all on function platform.set_last_done(uuid, uuid, uuid, date, numeric, boolean)
  from public, anon, authenticated, service_role;
grant execute on function platform.set_last_done(uuid, uuid, uuid, date, numeric, boolean)
  to authenticated, service_role;

-- 3. What a task counts from --------------------------------------------------------------------
-- A vehicle's corrected readings: `lowered` below asks whether there is one.
create index odometer_readings_unit_superseded
  on platform.odometer_readings (unit_id) where superseded_by is not null;

-- As 20270101001200 left it, with 20270101001550's setting, but for the
-- distance after the odometer was changed (counted, lowered, logs, placed).
create or replace function platform.service_basis(p_tenant_id uuid, p_unit_ids uuid[] default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
set plan_cache_mode = force_custom_plan
as $function$
declare
  v_role text := platform_private.read_role(p_tenant_id);
  v_defaults jsonb;
  v_result jsonb;
begin
  if p_tenant_id is null or v_role is null or (
    v_role <> 'service_role'
    and not (v_role = any (platform_private.care_roles('read')::text[])))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  select jsonb_build_object('warn_km', t.service_warn_km, 'warn_days', t.service_warn_days)
  into v_defaults
  from platform.tenants t where t.id = p_tenant_id;
  if v_defaults is null then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  with u as materialized (
    select u.id, u.product_id, u.location_id, u.status,
      u.current_odometer_km as current_km, u.created_at, l.timezone
    from platform.units u
    join platform.locations l on l.id = u.location_id
    where u.tenant_id = p_tenant_id
      and u.product_type = 'vehicle'
      and u.status in ('active', 'maintenance')
      and (p_unit_ids is null or u.id = any (p_unit_ids))
  ),
  -- The effective row per vehicle and task: the vehicle's own if it has
  -- one, else its product's. Decided here and nowhere else.
  pairs as materialized (
    select u.id as unit_id, e.schedule_id, e.task_id, e.starts_at, e.every_km,
      t.position
    from u
    cross join lateral (
      select coalesce(us.id, ps.id) as schedule_id,
        coalesce(us.task_id, ps.task_id) as task_id,
        coalesce(us.enabled, ps.enabled) as enabled,
        coalesce(us.starts_at, ps.starts_at) as starts_at,
        case when us.id is not null then us.every_km else ps.every_km end as every_km
      from (
        select s.id, s.task_id, s.enabled, s.starts_at, s.every_km
        from platform.service_schedules s
        where s.tenant_id = p_tenant_id and s.product_id = u.product_id
      ) ps
      full join (
        select s.id, s.task_id, s.enabled, s.starts_at, s.every_km
        from platform.service_schedules s
        where s.tenant_id = p_tenant_id and s.unit_id = u.id
      ) us on us.task_id = ps.task_id
    ) e
    join platform.service_tasks t
      on t.id = e.task_id and t.tenant_id = p_tenant_id and t.archived_at is null
    where e.enabled
  ),
  -- What each counts from: the newest done job, else the start.
  counted as materialized (
    select p.unit_id, p.schedule_id, p.position, p.every_km,
      u.current_km, u.timezone, d.done_on, d.done_km, d.is_history,
      greatest(p.starts_at, u.created_at) as start_at
    from pairs p
    join u on u.id = p.unit_id
    left join lateral (
      select jt.done_on, jt.done_km, jt.is_history
      from platform.maintenance_job_tasks jt
      where jt.unit_id = p.unit_id and jt.task_id = p.task_id
        and jt.tenant_id = p_tenant_id and jt.done_on is not null
      order by jt.done_on desc, jt.done_km desc
      limit 1
    ) d on true
  ),
  -- The vehicles whose distance may have started again: the odometer is
  -- below a job's km, or was once lowered and a task counts from its start.
  -- Only their logs are read, each once. "is true" keeps the planner from
  -- reading the shop's whole log beside each vehicle's own few rows.
  lowered as materialized (
    select c.unit_id
    from (
      select c.unit_id,
        bool_or(c.done_on is not null and c.current_km < c.done_km) as below_a_job,
        bool_or(c.done_on is null) as from_a_start
      from counted c
      where c.every_km is not null
      group by c.unit_id) c
    where c.below_a_job or (c.from_a_start and exists (
      select from platform.odometer_readings r
      where r.unit_id = c.unit_id and r.superseded_by is not null
        and (r.tenant_id = p_tenant_id) is true))
  ),
  -- Each one's readings that moved the odometer, in the order they were
  -- typed, which is the order of their dates too. One that was only logged (a
  -- reading with a later date was there when it was typed) is left out: it
  -- says nothing about when the odometer changed. `kms` and `ats` have the
  -- corrected ones as well; `lowering` says which are live lower readings,
  -- the only ones a distance can start again from.
  -- `live_kms`: those lower readings; beside each, in `live_highest`, the
  -- highest reading from it on, negated so that the array goes up as
  -- width_bucket() wants it.
  logs as materialized (
    select l.unit_id, m.highest, m.kms, m.ats, g.live_kms, g.live_highest
    from lowered l
    cross join lateral (
      select max(w.km) as highest,
        array_agg(w.km order by w.seq) as kms,
        array_agg(w.at order by w.seq) as ats,
        array_agg(w.lowering order by w.seq) as lowering
      from (
        select r.seq, r.km, r.at,
          r.is_correction and r.superseded_by is null as lowering,
          max(r.at) over (order by r.seq
            rows between unbounded preceding and 1 preceding) as latest_before
        from platform.odometer_readings r
        where r.unit_id = l.unit_id and (r.tenant_id = p_tenant_id) is true
      ) w
      where w.latest_before is null or w.at >= w.latest_before
    ) m
    cross join lateral (
      select array_agg(m.kms[p.n] order by p.n) as live_kms,
        array_agg(-(select max(x.km) from unnest(m.kms[p.n:]) as x (km)) order by p.n)
          as live_highest
      from unnest(array_positions(m.lowering, true)) as p (n)
    ) g
  ),
  -- Where the distance starts again (`again_km`): the first live reading
  -- after the last one at or above the km it counts from, which is the first
  -- live one with nothing that high from there on. When no reading ever
  -- reached that km, the highest one stands for it: the job was done, or
  -- "last done" typed, above everything in the log. Null when the odometer
  -- shows that km (or that highest reading) or has passed it again, and when
  -- it was never lowered.
  -- A full join, though every log has its vehicle in `counted`: it is never
  -- run as a loop over all pairs, whatever the planner guesses of the two.
  placed as (
    select f.unit_id, f.current_km, f.timezone, f.schedule_id, f.position, f.done_on, f.done_km,
      f.is_history, f.start_at,
      case when f.every_km is not null and f.highest is not null then
        f.live_kms[width_bucket(-least(f.from_km, f.highest), f.live_highest) + 1] end as again_km
    from (
      select c.unit_id, c.schedule_id, c.position, c.every_km, c.current_km,
        c.timezone, c.done_on,
        c.done_km, c.is_history, c.start_at,
        g.highest, g.live_kms, g.live_highest,
        -- For a task never done: what the odometer showed at its start,
        -- corrected since or not.
        case when c.done_on is not null then c.done_km
          else g.kms[greatest(1, width_bucket(c.start_at, g.ats))] end as from_km
      from counted c
      full join logs g on g.unit_id = c.unit_id
    ) f
  ),
  basis as (
    select c.unit_id, c.schedule_id, c.position,
      case
        -- The days go on from the job or the start; only the distance is new.
        when c.again_km is not null then jsonb_build_object(
          'on', coalesce(c.done_on, (c.start_at at time zone c.timezone)::date),
          'km', c.again_km,
          'kind', case when c.done_on is null then 'start'
            when c.is_history then 'last_done' else 'job' end,
          'odometer_changed', true)
        when c.done_on is not null then jsonb_build_object(
          'on', c.done_on, 'km', c.done_km,
          'kind', case when c.is_history then 'last_done' else 'job' end)
        else jsonb_build_object(
          'on', (c.start_at at time zone c.timezone)::date,
          'km', least(c.current_km, coalesce(
            (select r.km from platform.odometer_readings r
             where r.unit_id = c.unit_id and r.tenant_id = p_tenant_id
               and r.superseded_by is null and r.at <= c.start_at
             order by r.at desc, r.seq desc limit 1),
            (select r.km from platform.odometer_readings r
             where r.unit_id = c.unit_id and r.tenant_id = p_tenant_id
               and r.superseded_by is null
             order by r.at asc, r.seq asc limit 1),
            c.current_km)),
          'kind', 'start')
      end as counted_from
    from placed c
  ),
  unit_tasks as (
    select b.unit_id, jsonb_agg(
      jsonb_build_object('schedule_id', b.schedule_id, 'counted_from', b.counted_from)
      order by b.position, b.schedule_id) as tasks
    from basis b
    group by b.unit_id
  )
  select jsonb_build_object(
    'ok', true,
    'as_of', now(),
    'defaults', v_defaults,
    'tasks', coalesce((
      select jsonb_object_agg(t.id, jsonb_build_object(
        'code', t.code, 'name', t.name, 'position', t.position))
      from platform.service_tasks t
      where t.tenant_id = p_tenant_id and t.archived_at is null), '{}'::jsonb),
    'schedules', coalesce((
      select jsonb_object_agg(s.id, jsonb_build_object(
        'task_id', s.task_id,
        'on', case when s.product_id is not null then 'product' else 'unit' end,
        'every_km', s.every_km, 'every_days', s.every_days,
        'every_months', s.every_months, 'warn_km', s.warn_km, 'warn_days', s.warn_days))
      from platform.service_schedules s
      where s.tenant_id = p_tenant_id
        and s.id in (select p.schedule_id from pairs p)), '{}'::jsonb),
    'locations', coalesce((
      select jsonb_object_agg(l.id, jsonb_build_object('time_zone', l.timezone))
      from platform.locations l
      where l.tenant_id = p_tenant_id
        and l.id in (select u.location_id from u)), '{}'::jsonb),
    'units', coalesce((
      select jsonb_agg(jsonb_build_object(
        'unit_id', u.id, 'product_id', u.product_id, 'location_id', u.location_id,
        'status', u.status, 'current_km', u.current_km,
        'out_until', (
          select max(r.ends_at)
          from platform.unit_blocks b
          join platform.reservations r on r.id = b.reservation_id
          where b.unit_id = u.id and b.tenant_id = p_tenant_id and r.state = 'out'),
        'tasks', coalesce(ut.tasks, '[]'::jsonb))
        order by u.id)
      from u
      left join unit_tasks ut on ut.unit_id = u.id), '[]'::jsonb))
  into v_result;
  return v_result;
end;
$function$;

-- End check -------------------------------------------------------------------------------------
do $check$
declare
  v record;
begin
  for v in
    select * from (values
      ('platform_private.job_reading(uuid,date,numeric,text)', null::text[]),
      ('platform.set_last_done(uuid,uuid,uuid,date,numeric,boolean)',
        array['authenticated', 'service_role'])
    ) as f (name, grantees)
  loop
    if not exists (
      select from pg_proc p
      where p.oid = to_regprocedure(v.name)
        and p.prosecdef
        and p.provolatile::text = 'v'
        and (select array_agg(c order by c) from unnest(p.proconfig) c)
          = array['lock_timeout=6s', 'search_path=""']
        and p.proacl is not null
        and (
          select array_agg(distinct a.grantee::regrole::text order by a.grantee::regrole::text)
          from aclexplode(p.proacl) a
          where a.grantee <> p.proowner) is not distinct from v.grantees
    ) then
      raise exception '%: missing, not pinned, or executable by someone it should not be', v.name;
    end if;
  end loop;
  if (
    select count(*) from pg_proc p
    where p.pronamespace = 'platform'::regnamespace and p.proname = 'set_last_done') <> 1
  then
    raise exception 'platform.set_last_done: there must be exactly one';
  end if;
  if (
    select array_agg(c order by c) from pg_proc p, unnest(p.proconfig) c
    where p.oid = 'platform.service_basis(uuid,uuid[])'::regprocedure)
    is distinct from
      array['lock_timeout=6s', 'plan_cache_mode=force_custom_plan', 'search_path=""']
  then
    raise exception 'platform.service_basis: its settings are not the three expected';
  end if;
  if (
    select concat_ws(' | ', p.proowner::regrole, p.prosecdef, p.provolatile, p.proacl::text)
    from pg_proc p
    where p.oid = 'platform.service_basis(uuid,uuid[])'::regprocedure)
    is distinct from current_setting('mw.service_basis_before', true)
  then
    raise exception 'platform.service_basis: its owner, volatility or grants changed';
  end if;
  if not exists (
    select from pg_index i
    where i.indexrelid = to_regclass('platform.odometer_readings_unit_superseded')
      and i.indrelid = 'platform.odometer_readings'::regclass
      and i.indisvalid and i.indpred is not null)
  then
    raise exception 'platform.odometer_readings_unit_superseded: missing';
  end if;
end
$check$;
