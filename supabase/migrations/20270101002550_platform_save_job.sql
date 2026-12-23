-- Fleet care 5b PR 2 (issue 337; docs/phase-1b-plan.md §2.3, §2.7): save_job(),
-- which changes a maintenance job that is there.
--
--   platform.save_job(p_tenant_id, p_job)
--       "id" and "expected_updated_at" are required. A key left out means no
--       change: "tasks" (the whole new list), "notes", who did it, the two
--       costs, and the hold ("hold", "hold_until", "hold_seen").
--       {"ok": true, "job_id", "status", "updated_at", "hold",
--        "removed_from_finished": [task ids]}
--
-- Rules
--   * Owner, manager, staff and mechanic, for a finished job too: its tasks,
--     note, who did it and costs may change, never its day, its km or its
--     hold. A task taken off a finished job counts from the job before it
--     again; the audit log keeps who took it off and the day it was done
--     (Mark, 23 Dec 2026).
--   * A form sends the hold's keys only when the person changed the hold.
--     "hold_seen" is the hold as the form was given it, {"block_id", "until"}
--     or null for none. If the job's hold is another one now (ended,
--     shortened, moved to another vehicle, removed), the answer is `stale`:
--     a hold somebody ended is never put back by an old form.
--   * A running hold keeps its block when its end changes. One that has ended
--     is kept in earlier_block_ids and the new one is a new block, from now.
--   * A job's hold is its block only while that is downtime on the job's own
--     vehicle, as in the other job functions. Another one is forgotten, and
--     left alone.
--   * Everything else is as in 20270101002500_platform_job_functions, whose
--     helpers do the work and are not changed here. check_job() does not know
--     "hold_seen": it is taken out and checked here.
--
-- Locks (root CLAUDE.md › Lock order, the job functions): the vehicle's lock
-- through lock_units(); then rows: the job's block `for update nowait`, only
-- when the call names the hold; the job's row `for no key update`; its tasks;
-- its cost. No reading is written, so the vehicle's own row is not locked,
-- but for the key of a new hold's block.
--
-- This migration's own lock: maintenance_jobs, once, for its comment, under
-- the 3-second transaction-local lock timeout. A wait fails with 55P03,
-- nothing is kept and the push can be sent again.
--
-- Written once for Supabase and Neon: no auth schema, no extension, no role
-- setting.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.maintenance_jobs in share update exclusive mode;
end
$$;

comment on table platform.maintenance_jobs is
  'A maintenance job on a vehicle: open, done or void. Written only by the job functions (open_job, save_job, close_job, log_job, void_job) and, for "last done" entries (is_history), by platform.set_last_done().';

-- The numbers in the comments are the steps of 20270101002500: 1 role,
-- 2 shape, 3 costs, 4 found, 5 the vehicle's lock, 6 read again, 10 and 11
-- the rows, 12 the job's state, 13 tasks, 14 who did it, 15 a task or a note,
-- 16 the hold, 18 write.
create function platform.save_job(p_tenant_id uuid, p_job jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_job jsonb;
  v_seen jsonb := p_job -> 'hold_seen';
  v_reason text;
  v_id uuid;
  v_unit_id uuid;
  v_currency text;
  v_row platform.maintenance_jobs%rowtype;
  v_now timestamptz;
  v_block uuid;
  v_from timestamptz;
  v_end timestamptz;
  v_running boolean;
  v_until timestamptz := null;
  v_change text;
  v_start jsonb;
  v_new uuid;
  v_task record;
  v_kind text;
  v_person uuid;
  v_garage text;
  v_notes text;
  v_removed uuid[] := '{}';
  v_constraint text;
begin
  -- 1 to 3.
  if not platform_private.has_role(p_tenant_id, platform_private.care_roles('job')) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  v_job := platform_private.check_job(
    case when jsonb_typeof(p_job) = 'object' then p_job - 'hold_seen' else p_job end,
    array['id', 'expected_updated_at'], array[
    'tasks', 'notes', 'done_by_kind', 'done_by_user', 'garage_name', 'parts_cost',
    'labour_cost', 'hold', 'hold_until']);
  -- The hold as the form saw it comes with a hold asked for, and only then.
  if (v_seen is not null) <> coalesce((v_job -> 'hold')::boolean, false) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if jsonb_typeof(v_seen) <> 'null' then
    if jsonb_typeof(v_seen) <> 'object' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    if not (v_seen ?& array['block_id', 'until'])
      or v_seen - array['block_id', 'until'] <> '{}'::jsonb
      or platform_private.json_uuid(v_seen, 'block_id', 'invalid_request') is null
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    perform platform_private.json_time(v_seen, 'until', 'invalid_request');
  end if;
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

  -- 10, 11. The job's own hold, its row only when the call names the hold;
  -- then the job.
  if v_job ? 'hold' then
    perform 1
    from platform.unit_blocks b
    where b.id = v_row.block_id and b.kind = 'downtime' and b.unit_id = v_unit_id
    for update nowait;
  end if;
  select * into v_row
  from platform.maintenance_jobs j
  where j.id = v_id and j.tenant_id = p_tenant_id
  for no key update;
  select b.id, lower(b.period), upper(b.period) into v_block, v_from, v_end
  from platform.unit_blocks b
  where b.id = v_row.block_id and b.kind = 'downtime' and b.unit_id = v_unit_id;
  -- 12.
  if v_row.is_history then
    return jsonb_build_object('ok', false, 'reason', 'history_job');
  end if;
  if v_row.status = 'void' then
    return jsonb_build_object('ok', false, 'reason', 'job_void');
  end if;
  if v_row.status = 'done' and v_job ? 'hold' then
    return jsonb_build_object('ok', false, 'reason', 'not_open', 'status', v_row.status);
  end if;
  if v_row.updated_at <> (v_job ->> 'expected_updated_at')::timestamptz
    or (v_seen is not null and (v_block, v_end) is distinct from (
      (v_seen ->> 'block_id')::uuid, (v_seen ->> 'until')::timestamptz))
  then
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

  -- 16. What becomes of the hold: 'end', 'move' its end, 'make' a new one, or
  -- nothing (null). An open end is the last of all.
  v_now := clock_timestamp();
  v_running := v_block is not null and (v_end is null or v_end > v_now);
  if not (v_job -> 'hold')::boolean then
    v_change := case when v_running then 'end' end;
  elsif (v_job -> 'hold')::boolean then
    v_until := (v_job ->> 'hold_until')::timestamptz;
    if v_block is not null and (
      (v_until is null and v_end is null)
      -- A form shows whole minutes: the date it was given is no new date,
      -- also when it has passed since.
      or date_trunc('minute', v_until) = date_trunc('minute', v_end))
    then
      v_change := null;
    elsif v_running and v_until <= greatest(v_now, v_from) then
      return jsonb_build_object('ok', false, 'reason', 'hold_until_past',
        'earliest', greatest(v_now, v_from));
    elsif v_running and v_until < coalesce(v_end, 'infinity') then
      v_change := 'move';
    else
      -- Longer, or new: the vehicle has to be in the fleet and free.
      v_change := case when v_running then 'move' else 'make' end;
      if exists (
        select 1 from platform.units u
        where u.id = v_unit_id and u.status in ('sold', 'retired', 'lost'))
      then
        return jsonb_build_object('ok', false, 'reason', 'unit_not_in_fleet');
      end if;
      v_start := platform_private.job_hold_start(
        p_tenant_id, v_unit_id, v_until, case when v_running then v_block end);
      if not (v_start ->> 'ok')::boolean then
        return v_start;
      end if;
    end if;
  end if;

  -- 18. The hold; the dropped tasks; the job; the rest.
  if v_change = 'end' then
    perform platform_private.end_job_hold(v_block);
  elsif v_change = 'move' then
    update platform.unit_blocks b set period = tstzrange(v_from, v_until, '[)')
    where b.id = v_block;
  elsif v_change = 'make' then
    insert into platform.unit_blocks (tenant_id, unit_id, kind, period)
    values (p_tenant_id, v_unit_id, 'downtime', tstzrange(
      (v_start ->> 'from')::timestamptz, v_until, '[)'))
    returning id into v_new;
  end if;
  if v_job ? 'tasks' then
    with dropped as (
      delete from platform.maintenance_job_tasks t
      where t.job_id = v_id and not exists (
        select 1 from jsonb_array_elements(v_job -> 'tasks') e
        where (e ->> 'task_id')::uuid = t.task_id)
      returning t.task_id
    )
    select coalesce(array_agg(d.task_id order by d.task_id), '{}') into v_removed
    from dropped d;
  end if;
  update platform.maintenance_jobs j
  set done_by_kind = v_kind, done_by_user = v_person, garage_name = v_garage, notes = v_notes,
    -- A block that is no longer this job's is forgotten, and left alone; one
    -- just deleted is null already.
    block_id = case when v_new is not null then v_new when v_block is not null then j.block_id end,
    earlier_block_ids = case when v_new is not null and v_block is not null
      then j.earlier_block_ids || v_block else j.earlier_block_ids end
  where j.id = v_id;
  perform platform_private.write_job_parts(
    p_tenant_id, v_unit_id, v_id, v_job, v_currency, false);

  return (
    select jsonb_build_object(
      'ok', true, 'job_id', j.id, 'status', j.status, 'updated_at', j.updated_at,
      'hold', case when b.id is not null then jsonb_build_object(
        'block_id', b.id, 'from', lower(b.period), 'until', upper(b.period)) end,
      'removed_from_finished',
        to_jsonb(case when j.status = 'done' then v_removed else '{}'::uuid[] end))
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
end;
$function$;

revoke all on function platform.save_job(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.save_job(uuid, jsonb) to authenticated;

-- End check -------------------------------------------------------------------------------------
do $check$
begin
  if not exists (
    select from pg_proc p
    where p.oid = to_regprocedure('platform.save_job(uuid,jsonb)')
      and p.prosecdef
      and p.provolatile::text = 'v'
      and (select array_agg(c order by c) from unnest(p.proconfig) c)
        = array['lock_timeout=6s', 'search_path=""']
      and p.proacl is not null
      and (
        select array_agg(distinct a.grantee::regrole::text order by a.grantee::regrole::text)
        from aclexplode(p.proacl) a
        where a.grantee <> p.proowner) = array['authenticated']
  ) then
    raise exception 'platform.save_job: missing, not pinned, or executable by someone it should not be';
  end if;
end
$check$;
