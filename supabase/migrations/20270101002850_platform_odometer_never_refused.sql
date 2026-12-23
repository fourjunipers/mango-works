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
-- Each function is guarded by the md5 of the text it replaces.
--
-- Locks: none is added or changed in either function (root CLAUDE.md › Lock
-- order, the care writers and the job functions). This migration's own lock:
-- maintenance_jobs, once, so that it takes turns with another fleet care
-- migration, under the 3-second transaction-local lock timeout. It stops no
-- read and no save. A wait fails with 55P03, nothing is kept and the push can
-- be sent again.
--
-- Written once for Supabase and Neon: no auth schema, no extension, no role
-- setting.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.maintenance_jobs in share update exclusive mode;
end
$$;

do $guard$
declare
  v record;
begin
  for v in
    select * from (values
      ('platform_private.job_reading(uuid,date,numeric,text)', '350fd21248b09e77f89caf84582b0a82'),
      ('platform.set_last_done(uuid,uuid,uuid,date,numeric)', '05f3ecbc308d8d68704331613ea05e78')
    ) as f (name, expected)
  loop
    if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure(v.name))
      is distinct from v.expected
    then
      raise exception '% is not the version this migration replaces', v.name;
    end if;
  end loop;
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
end
$check$;
