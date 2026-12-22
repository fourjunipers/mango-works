-- Fleet care 4 (issue 337; docs/phase-1b-plan.md §2.1, §2.3, §3; Mark's
-- answers of 20 and 22 Dec 2026): service tasks, schedules, the jobs tables,
-- "last done", the Fleet care settings and the read behind "what is due".
--
--   platform.service_tasks           a shop's tasks: 8 built in (seeded here
--       and for every new shop), plus its own.
--   platform.service_schedules       how often: one row per task on a vehicle
--       product (the template) or on one vehicle (which replaces the
--       template's row for that vehicle).
--   platform.maintenance_jobs        a job on a vehicle. Complete here, so
--       fleet care 5 alters nothing; until then its only rows are the
--       "last done" entries (is_history).
--   platform.maintenance_job_tasks   the tasks of a job, with a copy of the
--       job's day and reading while it is done: what the read looks up.
--   platform.tenants                 track_maintenance_costs,
--       service_warn_km, service_warn_days.
--
--   platform_private.care_roles()        who may do what (the app's mirror:
--       apps/platform/lib/care-permissions.ts).
--   platform.set_last_done()             sets, replaces or removes a
--       vehicle's "last done" entry for one task.
--   platform.save_service_task()         adds, renames, archives and orders
--       a shop's tasks.
--   platform.save_service_schedule()     saves a product's or a vehicle's
--       schedule rows.
--   platform.save_fleet_care_settings()  the three settings.
--   platform.service_basis()             one jsonb value with everything
--       serviceState() in @mango/core needs: the effective schedule of every
--       vehicle and task and what each counts from. It works out no state
--       and knows no "today".
--
-- The odometer log (20270101001100):
--   * job_id gets its key: (tenant_id, unit_id, job_id) to maintenance_jobs,
--     so a reading can only name a job of its own vehicle, and a check
--     keeps a job on `service` readings only. write_odometer() is not
--     re-created: it inserts the job it is given (md5-checked below).
--   * the odometer log refuses delete and truncate, for every role, the
--     service role and the database's owner. A reading goes only with its
--     vehicle or its shop (the keys' own cascades).
--
-- The rules (Mark, 20 and 22 Dec 2026):
--   * Nothing is seeded but the 8 tasks. A shop sees nothing due until it
--     saves a schedule.
--   * A schedule row carries `starts_at`: what a vehicle counts from when it
--     has no job and no "last done" entry. It is clock_timestamp() read
--     after the save's locks. It is set again when a row goes from off to
--     on, and when it gains a kind of limit it did not have (km, or days or
--     months). A changed value, days to months, or a changed warning keeps
--     it. A vehicle's own new row takes its product row's start only when
--     that row is on and has every kind of limit the new row has (km; days
--     or months). Otherwise it starts now: nothing was being counted for it.
--   * The start in km is the vehicle's newest LIVE reading at or before the
--     later of starts_at and the vehicle's created_at, never above its
--     current value; with none, its earliest live reading.
--   * Known limits: a wrong reading dated before the start and never
--     corrected is the start; a vehicle moved onto a product counts from
--     that product's row. "Last done" is the cure for both.
--   * "Last done" on a sold, retired or lost vehicle is taken. Gear has no
--     schedule and no entry (`not_a_vehicle`).
--   * A job's day is 1 January 2000 or later and a real day, never
--     infinite: the read's callers parse it. set_last_done() refuses any
--     other (`invalid_request`), and so does the table.
--   * A "last done" km above the vehicle's reading is answered
--     `above_odometer` (returned, with `current`). The reading is read
--     without a lock: a soft rule.
--
-- Locks (root CLAUDE.md › Lock order, the care writers). No function here
-- takes an advisory lock, and none holds a unit, product or order row while
-- it waits for another:
--   * set_last_done(): the entry's job row `for no key update`, then its
--     task row (class 3.9: job, then its tasks). Its inserts' keys take the
--     unit's, the task's and the shop's rows `for key share`.
--   * save_service_task(): the shop's service_tasks rows `for no key
--     update` in id order.
--   * save_service_schedule(): the product's or the vehicle's row `for key
--     share`, then that target's schedule rows `for no key update` in
--     task-id order.
--   * save_fleet_care_settings(): the shop's row, by its one UPDATE.
--   * service_basis(): stable, no lock.
--
-- This migration's own locks, all in the opening block at their strongest
-- mode, with no upgrade later (20261219000100): ACCESS EXCLUSIVE on
-- platform.tenants (the new columns) first, SHARE ROW EXCLUSIVE on units,
-- ACCESS EXCLUSIVE on odometer_readings (the dropped check, the new check,
-- the key, the triggers), SHARE ROW EXCLUSIVE on products, unit_blocks and
-- users (the keys). Under the 3-second transaction-local lock timeout: a
-- wait fails with 55P03 and nothing kept. A writer already past its first
-- write (a reading inserted, the shop's row not yet needed) can cross these
-- locks, and Postgres ends that as 40P01, on one side or the other. Either
-- way nothing is kept and the push can be sent again.
--
-- Written once for Supabase and Neon: no auth.*, no extension, no role
-- setting. Who is calling is read through platform_private.app_uid(),
-- app_role(), has_role() and read_role(). Every grant is here: the new
-- stack's roles (platform_server, better_auth_login) get nothing.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.tenants in access exclusive mode;
  lock table platform.units in share row exclusive mode;
  lock table platform.odometer_readings in access exclusive mode;
  lock table platform.products in share row exclusive mode;
  lock table platform.unit_blocks in share row exclusive mode;
  lock table platform.users in share row exclusive mode;
end
$$;

-- 0. The odometer's four bodies are as 20270101001100 left them --------------------------------
-- None is re-created here. Units and readings are counted and md5-summed
-- now and again at the end: this migration writes no row of either.
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in
    select * from (values
      ('platform_private.write_odometer(uuid,uuid,numeric,text,timestamp with time zone,uuid,uuid,boolean,text)',
        'c3593640775d4468e17a062776ac3494'),
      ('platform.record_odometer(uuid,uuid,numeric,timestamp with time zone,boolean,text)',
        'c4126d506550b5069bf0a98423af9301'),
      ('platform.move_unit(uuid,uuid,uuid,uuid,integer,timestamp with time zone,jsonb)',
        'f34d7bcf0dc25eab0e58657d4361e4ca'),
      ('platform_private.units_guard()', '8006a8b85822834ffacd04d2d6930800')
    ) as t(name, md5)
  loop
    if to_regprocedure(v.name) is null then
      raise exception '% is missing', v.name;
    end if;
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.md5 then
      raise exception '% is not the body 20270101001100 left (md5 %, expected %)',
        v.name, v_md5, v.md5;
    end if;
  end loop;

  perform set_config('platform.fleet_care_4_before', (
    select (select count(*) from platform.units)
      || ' ' || coalesce((select md5(string_agg(u::text, '|' order by u.id))
                          from platform.units u), '-')
      || ' ' || (select count(*) from platform.odometer_readings)
      || ' ' || coalesce((select md5(string_agg(r::text, '|' order by r.seq))
                          from platform.odometer_readings r), '-')), true);
end;
$guard$;

-- 1. Who may do what ----------------------------------------------------------------------------
-- In the new tables' policies, so `authenticated` may execute it. Not the
-- service role: nothing it calls as itself asks.
create function platform_private.care_roles(p_action text)
returns platform.platform_role[]
language sql
immutable
set search_path = ''
set lock_timeout = '6s'
as $function$
  select (case p_action
    when 'read' then '{owner,manager,staff,mechanic}'
    when 'job' then '{owner,manager,staff,mechanic}'
    when 'last_done' then '{owner,manager,mechanic}'
    when 'void' then '{owner,manager}'
    when 'setup' then '{owner,manager}'
    else '{}'
  end)::platform.platform_role[];
$function$;

revoke all on function platform_private.care_roles(text)
  from public, anon, authenticated, service_role;
grant execute on function platform_private.care_roles(text) to authenticated;

-- 2. The shop's settings ------------------------------------------------------------------------
-- Written only by save_fleet_care_settings(): no column grant. Members read
-- them with the rest of the shop's row.
alter table platform.tenants
  add column track_maintenance_costs boolean not null default true,
  add column service_warn_km numeric(8, 1) not null default 300
    constraint tenants_service_warn_km_check check (service_warn_km >= 0),
  add column service_warn_days integer not null default 7
    constraint tenants_service_warn_days_check check (
      service_warn_days >= 0 and service_warn_days <= 3660);

-- 3. Tasks --------------------------------------------------------------------------------------
create table platform.service_tasks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references platform.tenants (id) on delete cascade,
  -- A built-in task: the app names it per language.
  code text constraint service_tasks_code check (code in (
    'oil', 'tyre_front', 'tyre_rear', 'brakes', 'belt', 'battery', 'gps_battery',
    'smart_key_battery')),
  -- A shop's own task.
  name text constraint service_tasks_name check (
    name = btrim(name) and char_length(name) >= 1 and char_length(name) <= 80),
  position integer not null constraint service_tasks_position check (position >= 1),
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint service_tasks_tenant_id_id_key unique (tenant_id, id),
  constraint service_tasks_code_or_name check ((code is null) <> (name is null))
);

comment on table platform.service_tasks is
  'A shop''s service tasks: the 8 built in (code) and its own (name). Written only by the seed, the trigger on tenants and platform.save_service_task(). Never deleted while the shop exists.';

create unique index service_tasks_code_key
  on platform.service_tasks (tenant_id, code) where code is not null;
create unique index service_tasks_name_key
  on platform.service_tasks (tenant_id, lower(name))
  where code is null and archived_at is null;
create index service_tasks_position on platform.service_tasks (tenant_id, position);

create function platform_private.service_tasks_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if tg_op = 'DELETE' then
    -- Only with its shop (the key's own cascade).
    if not exists (select 1 from platform.tenants t where t.id = old.tenant_id) then
      return old;
    end if;
    raise exception 'service_task_kept' using errcode = 'P0001';
  end if;
  if new.id is distinct from old.id
    or new.tenant_id is distinct from old.tenant_id
    or new.code is distinct from old.code
  then
    raise exception 'service_task_fixed' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;

revoke all on function platform_private.service_tasks_guard()
  from public, anon, authenticated, service_role;

create trigger service_tasks_guard
before update or delete on platform.service_tasks
for each row execute function platform_private.service_tasks_guard();

create trigger service_tasks_set_updated_at
before update on platform.service_tasks
for each row execute function platform_private.set_updated_at();

create trigger service_tasks_audit
after insert or update or delete on platform.service_tasks
for each row execute function platform_private.audit_row();

-- 4. Schedules ----------------------------------------------------------------------------------
create table platform.service_schedules (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references platform.tenants (id) on delete cascade,
  task_id uuid not null,
  -- The template for every vehicle of a product, or one vehicle's own row.
  product_id uuid,
  unit_id uuid,
  -- On a vehicle's row, false means "not for this vehicle".
  enabled boolean not null default true,
  every_km numeric(8, 1) constraint service_schedules_every_km check (every_km > 0),
  every_days integer constraint service_schedules_every_days check (
    every_days >= 1 and every_days <= 3660),
  every_months integer constraint service_schedules_every_months check (
    every_months >= 1 and every_months <= 120),
  -- Null: the shop's default. 0: no warning.
  warn_km numeric(8, 1) constraint service_schedules_warn_km check (warn_km >= 0),
  warn_days integer constraint service_schedules_warn_days check (
    warn_days >= 0 and warn_days <= 3660),
  -- What a vehicle counts from when it has no job and no "last done" entry.
  starts_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint service_schedules_tenant_id_id_key unique (tenant_id, id),
  constraint service_schedules_one_target check ((product_id is null) <> (unit_id is null)),
  constraint service_schedules_days_or_months check (
    every_days is null or every_months is null),
  constraint service_schedules_enabled_has_interval check (
    not enabled or every_km is not null or every_days is not null
    or every_months is not null),
  constraint service_schedules_task_fkey foreign key (tenant_id, task_id)
    references platform.service_tasks (tenant_id, id),
  constraint service_schedules_product_fkey foreign key (tenant_id, product_id)
    references platform.products (tenant_id, id) on delete cascade,
  constraint service_schedules_unit_fkey foreign key (tenant_id, unit_id)
    references platform.units (tenant_id, id) on delete cascade
);

comment on table platform.service_schedules is
  'How often a task is due: a row per task on a vehicle product (the template) or on one vehicle (which replaces the template''s row). Written only by platform.save_service_schedule().';

create unique index service_schedules_product_task
  on platform.service_schedules (product_id, task_id) where product_id is not null;
create unique index service_schedules_unit_task
  on platform.service_schedules (unit_id, task_id) where unit_id is not null;
create index service_schedules_task on platform.service_schedules (task_id);

create function platform_private.service_schedules_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if tg_op = 'UPDATE' and (
    new.id is distinct from old.id
    or new.tenant_id is distinct from old.tenant_id
    or new.task_id is distinct from old.task_id
    or new.product_id is distinct from old.product_id
    or new.unit_id is distinct from old.unit_id)
  then
    raise exception 'service_schedule_fixed' using errcode = 'P0001';
  end if;
  if tg_op = 'INSERT' then
    if new.product_id is not null and exists (
      select 1 from platform.products p where p.id = new.product_id and p.type <> 'vehicle')
    then
      raise exception 'not_a_vehicle' using errcode = '22023';
    end if;
    if new.unit_id is not null and exists (
      select 1 from platform.units u
      where u.id = new.unit_id and u.product_type <> 'vehicle')
    then
      raise exception 'not_a_vehicle' using errcode = '22023';
    end if;
  end if;
  return new;
end;
$function$;

revoke all on function platform_private.service_schedules_guard()
  from public, anon, authenticated, service_role;

create trigger service_schedules_guard
before insert or update on platform.service_schedules
for each row execute function platform_private.service_schedules_guard();

create trigger service_schedules_set_updated_at
before update on platform.service_schedules
for each row execute function platform_private.set_updated_at();

create trigger service_schedules_audit
after insert or update or delete on platform.service_schedules
for each row execute function platform_private.audit_row();

-- 5. Jobs ---------------------------------------------------------------------------------------
create table platform.maintenance_jobs (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references platform.tenants (id) on delete cascade,
  unit_id uuid not null,
  status text not null default 'open' constraint maintenance_jobs_status check (
    status in ('open', 'done', 'void')),
  -- A "last done" entry: a day and a reading typed for one task, no work.
  is_history boolean not null default false,
  opened_at timestamptz not null default now(),
  -- A day the read's callers can parse: a year typed as 26 is no day.
  done_on date constraint maintenance_jobs_done_on check (
    done_on >= date '2000-01-01' and isfinite(done_on)),
  closed_at timestamptz,
  odometer_km numeric(9, 1) constraint maintenance_jobs_odometer_km check (odometer_km >= 0),
  done_by_kind text constraint maintenance_jobs_done_by_kind check (
    done_by_kind in ('in_house', 'garage')),
  done_by_user uuid constraint maintenance_jobs_done_by_user_fkey
    references platform.users (id),
  garage_name text constraint maintenance_jobs_garage_name check (
    char_length(garage_name) <= 200),
  notes text constraint maintenance_jobs_notes check (char_length(notes) <= 2000),
  -- The downtime block the job holds the vehicle with (fleet care 5).
  block_id uuid,
  created_by uuid default platform_private.app_uid()
    constraint maintenance_jobs_created_by_fkey references platform.users (id),
  voided_by uuid constraint maintenance_jobs_voided_by_fkey references platform.users (id),
  void_reason text constraint maintenance_jobs_void_reason check (
    char_length(void_reason) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint maintenance_jobs_tenant_id_id_key unique (tenant_id, id),
  constraint maintenance_jobs_tenant_unit_id_key unique (tenant_id, unit_id, id),
  constraint maintenance_jobs_done_is_complete check (
    status <> 'done'
    or (done_on is not null and odometer_km is not null and closed_at is not null)),
  constraint maintenance_jobs_open_not_done check (status <> 'open' or done_on is null),
  constraint maintenance_jobs_void_by check (status <> 'void' or voided_by is not null),
  constraint maintenance_jobs_history_is_bare check (
    not is_history
    or (status = 'done' and block_id is null and done_by_kind is null
        and done_by_user is null and garage_name is null and notes is null)),
  constraint maintenance_jobs_unit_fkey foreign key (tenant_id, unit_id)
    references platform.units (tenant_id, id) on delete cascade,
  constraint maintenance_jobs_block_fkey foreign key (tenant_id, block_id)
    references platform.unit_blocks (tenant_id, id) on delete set null (block_id)
);

comment on table platform.maintenance_jobs is
  'A maintenance job on a vehicle. Until fleet care 5 its only rows are "last done" entries (is_history), written by platform.set_last_done().';

create index maintenance_jobs_unit on platform.maintenance_jobs (unit_id, opened_at desc);
create index maintenance_jobs_block
  on platform.maintenance_jobs (block_id) where block_id is not null;
create index maintenance_jobs_created_by
  on platform.maintenance_jobs (created_by) where created_by is not null;
create index maintenance_jobs_done_by_user
  on platform.maintenance_jobs (done_by_user) where done_by_user is not null;
create index maintenance_jobs_voided_by
  on platform.maintenance_jobs (voided_by) where voided_by is not null;

create function platform_private.maintenance_jobs_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if new.id is distinct from old.id
    or new.tenant_id is distinct from old.tenant_id
    or new.unit_id is distinct from old.unit_id
    or new.is_history is distinct from old.is_history
  then
    raise exception 'maintenance_job_fixed' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;

revoke all on function platform_private.maintenance_jobs_guard()
  from public, anon, authenticated, service_role;

create trigger maintenance_jobs_guard
before update on platform.maintenance_jobs
for each row execute function platform_private.maintenance_jobs_guard();

create trigger maintenance_jobs_set_updated_at
before update on platform.maintenance_jobs
for each row execute function platform_private.set_updated_at();

create trigger maintenance_jobs_audit
after insert or update or delete on platform.maintenance_jobs
for each row execute function platform_private.audit_row();

-- 6. A job's tasks ------------------------------------------------------------------------------
create table platform.maintenance_job_tasks (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references platform.tenants (id) on delete cascade,
  job_id uuid not null,
  unit_id uuid not null,
  task_id uuid not null,
  note text constraint maintenance_job_tasks_note check (char_length(note) <= 500),
  -- Copies of the job's, kept by the two triggers below: set only while the
  -- job is done. The read looks these up and never visits the job.
  done_on date,
  done_km numeric(9, 1),
  is_history boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint maintenance_job_tasks_tenant_id_id_key unique (tenant_id, id),
  constraint maintenance_job_tasks_job_task_key unique (job_id, task_id),
  constraint maintenance_job_tasks_done_pair check ((done_on is null) = (done_km is null)),
  constraint maintenance_job_tasks_job_fkey foreign key (tenant_id, unit_id, job_id)
    references platform.maintenance_jobs (tenant_id, unit_id, id) on delete cascade,
  constraint maintenance_job_tasks_task_fkey foreign key (tenant_id, task_id)
    references platform.service_tasks (tenant_id, id)
);

comment on table platform.maintenance_job_tasks is
  'The tasks of a maintenance job. done_on, done_km and is_history are copies of the job''s, written only by the two triggers.';

-- One "last done" entry per vehicle and task.
create unique index maintenance_job_tasks_one_history
  on platform.maintenance_job_tasks (unit_id, task_id) where is_history;
-- What a vehicle's task counts from: the newest done row.
create index maintenance_job_tasks_last_done
  on platform.maintenance_job_tasks (unit_id, task_id, done_on desc, done_km desc)
  where done_on is not null;
create index maintenance_job_tasks_task on platform.maintenance_job_tasks (task_id);

-- The copies have one writer: this, on every insert and update of a task
-- row, reads them from the job, whatever the statement gave.
create function platform_private.maintenance_job_tasks_fill()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_job platform.maintenance_jobs%rowtype;
begin
  if tg_op = 'UPDATE' and (
    new.id is distinct from old.id
    or new.tenant_id is distinct from old.tenant_id
    or new.job_id is distinct from old.job_id
    or new.task_id is distinct from old.task_id)
  then
    raise exception 'maintenance_job_task_fixed' using errcode = 'P0001';
  end if;
  select * into v_job from platform.maintenance_jobs j where j.id = new.job_id;
  -- No such job: the key refuses the row.
  if v_job.id is null then
    return new;
  end if;
  new.unit_id := v_job.unit_id;
  new.is_history := v_job.is_history;
  if v_job.status = 'done' then
    new.done_on := v_job.done_on;
    new.done_km := v_job.odometer_km;
  else
    new.done_on := null;
    new.done_km := null;
  end if;
  return new;
end;
$function$;

revoke all on function platform_private.maintenance_job_tasks_fill()
  from public, anon, authenticated, service_role;

create trigger maintenance_job_tasks_fill
before insert or update on platform.maintenance_job_tasks
for each row execute function platform_private.maintenance_job_tasks_fill();

create trigger maintenance_job_tasks_set_updated_at
before update on platform.maintenance_job_tasks
for each row execute function platform_private.set_updated_at();

create trigger maintenance_job_tasks_audit
after insert or update or delete on platform.maintenance_job_tasks
for each row execute function platform_private.audit_row();

-- A job done, reopened, voided, or its day or reading changed: its task
-- rows are written again, and the trigger above reads the job.
create function platform_private.maintenance_jobs_copy_done()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  update platform.maintenance_job_tasks t
  set done_on = case when new.status = 'done' then new.done_on end,
      done_km = case when new.status = 'done' then new.odometer_km end
  where t.job_id = new.id;
  return null;
end;
$function$;

revoke all on function platform_private.maintenance_jobs_copy_done()
  from public, anon, authenticated, service_role;

create trigger maintenance_jobs_copy_done
after update of status, done_on, odometer_km on platform.maintenance_jobs
for each row
when (old.status is distinct from new.status
  or old.done_on is distinct from new.done_on
  or old.odometer_km is distinct from new.odometer_km)
execute function platform_private.maintenance_jobs_copy_done();

-- 7. Row security and grants ---------------------------------------------------------------------
-- Everyone in the shop but a driver reads. Nobody signed in writes directly,
-- and the service role's default rights on a new platform table are taken
-- back to the same: the functions below are the writers.
alter table platform.service_tasks enable row level security;
alter table platform.service_schedules enable row level security;
alter table platform.maintenance_jobs enable row level security;
alter table platform.maintenance_job_tasks enable row level security;

create policy "Shop staff read service tasks" on platform.service_tasks
  for select to authenticated
  using (
    tenant_id = any ((
      select platform_private.my_tenant_ids(platform_private.care_roles('read'))
    )::uuid[])
  );
create policy "Shop staff read service schedules" on platform.service_schedules
  for select to authenticated
  using (
    tenant_id = any ((
      select platform_private.my_tenant_ids(platform_private.care_roles('read'))
    )::uuid[])
  );
create policy "Shop staff read maintenance jobs" on platform.maintenance_jobs
  for select to authenticated
  using (
    tenant_id = any ((
      select platform_private.my_tenant_ids(platform_private.care_roles('read'))
    )::uuid[])
  );
create policy "Shop staff read maintenance job tasks" on platform.maintenance_job_tasks
  for select to authenticated
  using (
    tenant_id = any ((
      select platform_private.my_tenant_ids(platform_private.care_roles('read'))
    )::uuid[])
  );

revoke all on table platform.service_tasks from public, anon, authenticated, service_role;
revoke all on table platform.service_schedules from public, anon, authenticated, service_role;
revoke all on table platform.maintenance_jobs from public, anon, authenticated, service_role;
revoke all on table platform.maintenance_job_tasks
  from public, anon, authenticated, service_role;
grant select on table platform.service_tasks to authenticated, service_role;
grant select on table platform.service_schedules to authenticated, service_role;
grant select on table platform.maintenance_jobs to authenticated, service_role;
grant select on table platform.maintenance_job_tasks to authenticated, service_role;

-- 8. The 8 built-in tasks ------------------------------------------------------------------------
-- For every shop there is, and by a trigger for every new one. Each insert
-- writes its audit row (with nobody as the actor here): 8 per shop, wanted.
insert into platform.service_tasks (tenant_id, code, position)
select t.id, c.code, c.position
from platform.tenants t
cross join (values
  ('oil', 1), ('tyre_front', 2), ('tyre_rear', 3), ('brakes', 4), ('belt', 5),
  ('battery', 6), ('gps_battery', 7), ('smart_key_battery', 8)
) as c(code, position);

create function platform_private.tenants_add_service_tasks()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  insert into platform.service_tasks (tenant_id, code, position)
  values
    (new.id, 'oil', 1), (new.id, 'tyre_front', 2), (new.id, 'tyre_rear', 3),
    (new.id, 'brakes', 4), (new.id, 'belt', 5), (new.id, 'battery', 6),
    (new.id, 'gps_battery', 7), (new.id, 'smart_key_battery', 8);
  return null;
end;
$function$;

revoke all on function platform_private.tenants_add_service_tasks()
  from public, anon, authenticated, service_role;

create trigger tenants_add_service_tasks
after insert on platform.tenants
for each row execute function platform_private.tenants_add_service_tasks();

-- 9. The odometer log: the key to jobs, and no delete or truncate --------------------------------
alter table platform.odometer_readings
  drop constraint odometer_readings_job_later,
  add constraint odometer_readings_job_fkey foreign key (tenant_id, unit_id, job_id)
    references platform.maintenance_jobs (tenant_id, unit_id, id),
  add constraint odometer_readings_job_is_service check (
    job_id is null or source = 'service');

create index odometer_readings_job
  on platform.odometer_readings (job_id) where job_id is not null;

-- A reading goes only with its vehicle or its shop: by then that row is
-- gone, and this lets the key's own cascade through. Anything else is
-- refused, for the service role and the database's owner too.
create function platform_private.odometer_readings_no_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if not exists (select 1 from platform.tenants t where t.id = old.tenant_id)
    or not exists (select 1 from platform.units u where u.id = old.unit_id)
  then
    return old;
  end if;
  raise exception 'odometer_readings_append_only' using errcode = 'P0001';
end;
$function$;

revoke all on function platform_private.odometer_readings_no_delete()
  from public, anon, authenticated, service_role;

create trigger odometer_readings_no_delete
before delete on platform.odometer_readings
for each row execute function platform_private.odometer_readings_no_delete();

create function platform_private.odometer_readings_no_truncate()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  raise exception 'odometer_readings_append_only' using errcode = 'P0001';
end;
$function$;

revoke all on function platform_private.odometer_readings_no_truncate()
  from public, anon, authenticated, service_role;

create trigger odometer_readings_no_truncate
before truncate on platform.odometer_readings
for each statement execute function platform_private.odometer_readings_no_truncate();

-- 10. "Last done" --------------------------------------------------------------------------------
create function platform.set_last_done(
  p_tenant_id uuid,
  p_unit_id uuid,
  p_task_id uuid,
  p_done_on date,
  p_km numeric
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
    if p_km > v_unit.current_odometer_km then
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

revoke all on function platform.set_last_done(uuid, uuid, uuid, date, numeric)
  from public, anon, authenticated, service_role;
grant execute on function platform.set_last_done(uuid, uuid, uuid, date, numeric)
  to authenticated, service_role;

-- 11. A shop's tasks -----------------------------------------------------------------------------
create function platform.save_service_task(p_tenant_id uuid, p_task jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_key text;
  v_id uuid;
  v_name text;
  v_archived boolean;
  v_position integer;
  v_row platform.service_tasks%rowtype;
  v_count integer;
begin
  if (select platform_private.app_role()) is distinct from 'service_role'
    and not platform_private.has_role(p_tenant_id, platform_private.care_roles('setup'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  -- The shape, before any cast or lock.
  if p_tenant_id is null or p_task is null or jsonb_typeof(p_task) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_task) loop
    if v_key not in ('id', 'name', 'archived', 'position') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_id := platform_private.json_uuid(p_task, 'id', 'invalid_request');
  if p_task ? 'name' then
    if jsonb_typeof(p_task -> 'name') <> 'string' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_name := btrim(p_task ->> 'name');
    if char_length(v_name) < 1 or char_length(v_name) > 80 then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  if p_task ? 'archived' then
    if jsonb_typeof(p_task -> 'archived') <> 'boolean' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_archived := (p_task -> 'archived')::boolean;
  end if;
  if p_task ? 'position' then
    if jsonb_typeof(p_task -> 'position') <> 'number'
      or (case when jsonb_typeof(p_task -> 'position') = 'number' then
            (p_task ->> 'position')::numeric < 1
            or (p_task ->> 'position')::numeric > 100000
            or (p_task ->> 'position')::numeric <> trunc((p_task ->> 'position')::numeric)
          else true end)
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_position := (p_task ->> 'position')::numeric::integer;
  end if;
  -- A new task needs its name, and starts in use.
  if v_id is null and (v_name is null or v_archived is true) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  -- Every task of the shop, in id order: two saves take turns here.
  perform 1
  from platform.service_tasks t
  where t.tenant_id = p_tenant_id
  order by t.id
  for no key update;

  if v_id is not null then
    select * into v_row
    from platform.service_tasks t
    where t.id = v_id and t.tenant_id = p_tenant_id;
    if v_row.id is null then
      raise exception 'task_not_found' using errcode = 'P0001';
    end if;
    if v_name is not null and v_row.code is not null then
      raise exception 'builtin_task' using errcode = 'P0001';
    end if;
  end if;
  -- A name in use by another of the shop's own tasks that is not archived.
  if coalesce(v_archived, v_row.archived_at is not null, false) is false
    and coalesce(v_name, v_row.name) is not null
    and exists (
      select 1 from platform.service_tasks t
      where t.tenant_id = p_tenant_id and t.code is null and t.archived_at is null
        and lower(t.name) = lower(coalesce(v_name, v_row.name))
        and t.id is distinct from v_id)
  then
    raise exception 'name_taken' using errcode = 'P0001';
  end if;

  select count(*) into v_count
  from platform.service_tasks t where t.tenant_id = p_tenant_id;

  if v_id is null then
    insert into platform.service_tasks (tenant_id, name, position)
    values (p_tenant_id, v_name, v_count + 1)
    returning * into v_row;
    v_count := v_count + 1;
  else
    update platform.service_tasks t
    set name = coalesce(v_name, t.name),
        archived_at = case
          when v_archived is null then t.archived_at
          when v_archived then coalesce(t.archived_at, clock_timestamp())
          else null end
    where t.id = v_id
    returning * into v_row;
  end if;

  -- Its place among the others, and every position 1 to n again.
  if v_position is not null then
    v_position := least(v_position, v_count);
    update platform.service_tasks t
    set position = o.place
    from (
      select x.id, case when x.rank < v_position then x.rank else x.rank + 1 end as place
      from (
        select t2.id, row_number() over (order by t2.position, t2.id) as rank
        from platform.service_tasks t2
        where t2.tenant_id = p_tenant_id and t2.id <> v_row.id
      ) x
      union all
      select v_row.id, v_position
    ) o
    where t.id = o.id and t.position is distinct from o.place;
    v_row.position := v_position;
  end if;

  return jsonb_build_object(
    'ok', true, 'task_id', v_row.id, 'position', v_row.position,
    'archived', v_row.archived_at is not null);
end;
$function$;

revoke all on function platform.save_service_task(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.save_service_task(uuid, jsonb)
  to authenticated, service_role;

-- 12. A product's or a vehicle's schedule --------------------------------------------------------
create function platform.save_service_schedule(p_tenant_id uuid, p_schedule jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_key text;
  v_product uuid;
  v_unit uuid;
  v_unit_product uuid;
  v_type text;
  v_row jsonb;
  v_task uuid;
  v_seen uuid[] := '{}';
  v_remove boolean;
  v_number numeric;
  v_now timestamptz;
  v_start timestamptz;
  v_saved integer := 0;
  v_removed integer := 0;
  v_deleted integer;
  v record;
begin
  if (select platform_private.app_role()) is distinct from 'service_role'
    and not platform_private.has_role(p_tenant_id, platform_private.care_roles('setup'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  -- The shape, at every level, before any cast or lock.
  if p_tenant_id is null or p_schedule is null or jsonb_typeof(p_schedule) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_schedule) loop
    if v_key not in ('product_id', 'unit_id', 'tasks') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_product := platform_private.json_uuid(p_schedule, 'product_id', 'invalid_request');
  v_unit := platform_private.json_uuid(p_schedule, 'unit_id', 'invalid_request');
  if (v_product is null) = (v_unit is null) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if not (p_schedule ? 'tasks') or jsonb_typeof(p_schedule -> 'tasks') <> 'array'
    or (case when jsonb_typeof(p_schedule -> 'tasks') = 'array' then
          jsonb_array_length(p_schedule -> 'tasks') < 1
          or jsonb_array_length(p_schedule -> 'tasks') > 50
        else true end)
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_row in select jsonb_array_elements(p_schedule -> 'tasks') loop
    if jsonb_typeof(v_row) <> 'object' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    for v_key in select jsonb_object_keys(v_row) loop
      if v_key not in (
        'task_id', 'remove', 'enabled', 'every_km', 'every_days', 'every_months',
        'warn_km', 'warn_days')
      then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end loop;
    v_task := platform_private.json_uuid(v_row, 'task_id', 'invalid_request');
    if v_task is null or v_task = any (v_seen) then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_seen := v_seen || v_task;
    if (v_row ? 'remove' and jsonb_typeof(v_row -> 'remove') <> 'boolean')
      or (v_row ? 'enabled' and jsonb_typeof(v_row -> 'enabled') <> 'boolean')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    -- The five numbers: each absent, null or a JSON number in its range.
    foreach v_key in array array['every_km', 'every_days', 'every_months', 'warn_km', 'warn_days']
    loop
      if v_row ? v_key and jsonb_typeof(v_row -> v_key) not in ('null', 'number') then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      v_number := case when jsonb_typeof(v_row -> v_key) = 'number'
        then (v_row ->> v_key)::numeric end;
      if v_number is not null and (
        case v_key
          when 'every_km' then
            v_number <= 0 or v_number > 9999999.9 or v_number <> round(v_number, 1)
          when 'warn_km' then
            v_number < 0 or v_number > 9999999.9 or v_number <> round(v_number, 1)
          when 'every_days' then
            v_number < 1 or v_number > 3660 or v_number <> trunc(v_number)
          when 'every_months' then
            v_number < 1 or v_number > 120 or v_number <> trunc(v_number)
          else v_number < 0 or v_number > 3660 or v_number <> trunc(v_number)
        end)
      then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end loop;
    v_remove := coalesce((v_row -> 'remove')::boolean, false);
    if not v_remove then
      if not (v_row ? 'enabled')
        or (jsonb_typeof(v_row -> 'every_days') = 'number'
            and jsonb_typeof(v_row -> 'every_months') = 'number')
        or ((v_row -> 'enabled')::boolean
            and coalesce(jsonb_typeof(v_row -> 'every_km'), 'null') = 'null'
            and coalesce(jsonb_typeof(v_row -> 'every_days'), 'null') = 'null'
            and coalesce(jsonb_typeof(v_row -> 'every_months'), 'null') = 'null')
      then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end if;
  end loop;

  -- What it names, before any lock.
  if v_product is not null then
    select p.type into v_type
    from platform.products p where p.id = v_product and p.tenant_id = p_tenant_id;
    if v_type is null then
      raise exception 'product_not_found' using errcode = 'P0001';
    end if;
  else
    select u.product_type, u.product_id into v_type, v_unit_product
    from platform.units u where u.id = v_unit and u.tenant_id = p_tenant_id;
    if v_type is null then
      raise exception 'unit_not_found' using errcode = 'P0001';
    end if;
  end if;
  if v_type <> 'vehicle' then
    raise exception 'not_a_vehicle' using errcode = '22023';
  end if;
  if exists (
    select 1 from unnest(v_seen) s(id)
    where not exists (
      select 1 from platform.service_tasks t
      where t.id = s.id and t.tenant_id = p_tenant_id))
  then
    raise exception 'task_not_found' using errcode = 'P0001';
  end if;
  if exists (
    select 1
    from jsonb_array_elements(p_schedule -> 'tasks') e
    join platform.service_tasks t on t.id = (e ->> 'task_id')::uuid
    where t.archived_at is not null
      and coalesce((e -> 'remove')::boolean, false) is false)
  then
    raise exception 'task_archived' using errcode = 'P0001';
  end if;

  -- The target's row: a delete of it waits for this, or this finds it gone.
  if v_product is not null then
    perform 1 from platform.products p
    where p.id = v_product and p.tenant_id = p_tenant_id
    for key share;
    if not found then
      raise exception 'product_not_found' using errcode = 'P0001';
    end if;
  else
    select u.product_id into v_unit_product
    from platform.units u
    where u.id = v_unit and u.tenant_id = p_tenant_id
    for key share;
    if not found then
      raise exception 'unit_not_found' using errcode = 'P0001';
    end if;
  end if;
  -- Its schedule rows, in task-id order: two saves take turns here.
  perform 1
  from platform.service_schedules s
  where s.tenant_id = p_tenant_id
    and case when v_product is not null then s.product_id = v_product
             else s.unit_id = v_unit end
  order by s.task_id
  for no key update;
  v_now := clock_timestamp();

  for v in
    select
      (e ->> 'task_id')::uuid as task_id,
      coalesce((e -> 'remove')::boolean, false) as remove,
      (e -> 'enabled')::boolean as enabled,
      case when jsonb_typeof(e -> 'every_km') = 'number'
        then (e ->> 'every_km')::numeric end as every_km,
      case when jsonb_typeof(e -> 'every_days') = 'number'
        then (e ->> 'every_days')::numeric::integer end as every_days,
      case when jsonb_typeof(e -> 'every_months') = 'number'
        then (e ->> 'every_months')::numeric::integer end as every_months,
      case when jsonb_typeof(e -> 'warn_km') = 'number'
        then (e ->> 'warn_km')::numeric end as warn_km,
      case when jsonb_typeof(e -> 'warn_days') = 'number'
        then (e ->> 'warn_days')::numeric::integer end as warn_days
    from jsonb_array_elements(p_schedule -> 'tasks') e
    order by (e ->> 'task_id')::uuid
  loop
    if v.remove then
      delete from platform.service_schedules s
      where s.tenant_id = p_tenant_id and s.task_id = v.task_id
        and case when v_product is not null then s.product_id = v_product
                 else s.unit_id = v_unit end;
      get diagnostics v_deleted = row_count;
      v_removed := v_removed + v_deleted;
      continue;
    end if;
    -- A row there is keeps its start unless it goes from off to on or gains
    -- a kind of limit; then, and for a row a twin has just inserted, the
    -- clock is read as the row is written.
    if v_product is not null then
      insert into platform.service_schedules as s (
        tenant_id, task_id, product_id, enabled, every_km, every_days, every_months,
        warn_km, warn_days, starts_at)
      values (
        p_tenant_id, v.task_id, v_product, v.enabled, v.every_km, v.every_days,
        v.every_months, v.warn_km, v.warn_days, v_now)
      on conflict (product_id, task_id) where product_id is not null do update
      set enabled = excluded.enabled,
          every_km = excluded.every_km,
          every_days = excluded.every_days,
          every_months = excluded.every_months,
          warn_km = excluded.warn_km,
          warn_days = excluded.warn_days,
          starts_at = case
            when (not s.enabled and excluded.enabled)
              or (s.every_km is null and excluded.every_km is not null)
              or (s.every_days is null and s.every_months is null
                  and (excluded.every_days is not null
                       or excluded.every_months is not null))
            then clock_timestamp() else s.starts_at end;
    else
      -- A vehicle's new row takes its product row's start when that row is
      -- on and has every kind of limit the new row has; otherwise now.
      select coalesce((
        select ps.starts_at from platform.service_schedules ps
        where ps.product_id = v_unit_product and ps.task_id = v.task_id
          and ps.enabled
          and (v.every_km is null or ps.every_km is not null)
          and ((v.every_days is null and v.every_months is null)
               or ps.every_days is not null or ps.every_months is not null)), v_now)
      into v_start;
      insert into platform.service_schedules as s (
        tenant_id, task_id, unit_id, enabled, every_km, every_days, every_months,
        warn_km, warn_days, starts_at)
      values (
        p_tenant_id, v.task_id, v_unit, v.enabled, v.every_km, v.every_days,
        v.every_months, v.warn_km, v.warn_days, v_start)
      on conflict (unit_id, task_id) where unit_id is not null do update
      set enabled = excluded.enabled,
          every_km = excluded.every_km,
          every_days = excluded.every_days,
          every_months = excluded.every_months,
          warn_km = excluded.warn_km,
          warn_days = excluded.warn_days,
          starts_at = case
            when (not s.enabled and excluded.enabled)
              or (s.every_km is null and excluded.every_km is not null)
              or (s.every_days is null and s.every_months is null
                  and (excluded.every_days is not null
                       or excluded.every_months is not null))
            then clock_timestamp() else s.starts_at end;
    end if;
    v_saved := v_saved + 1;
  end loop;

  return jsonb_build_object('ok', true, 'saved', v_saved, 'removed', v_removed);
end;
$function$;

revoke all on function platform.save_service_schedule(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.save_service_schedule(uuid, jsonb)
  to authenticated, service_role;

-- 13. The Fleet care settings --------------------------------------------------------------------
create function platform.save_fleet_care_settings(p_tenant_id uuid, p_settings jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_key text;
  v_number numeric;
  v_result jsonb;
begin
  if (select platform_private.app_role()) is distinct from 'service_role'
    and not platform_private.has_role(p_tenant_id, platform_private.care_roles('setup'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_tenant_id is null or p_settings is null or jsonb_typeof(p_settings) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_settings) loop
    if v_key not in ('track_maintenance_costs', 'service_warn_km', 'service_warn_days') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if p_settings ? 'track_maintenance_costs'
    and jsonb_typeof(p_settings -> 'track_maintenance_costs') <> 'boolean'
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  foreach v_key in array array['service_warn_km', 'service_warn_days'] loop
    if p_settings ? v_key then
      if jsonb_typeof(p_settings -> v_key) <> 'number' then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      v_number := (p_settings ->> v_key)::numeric;
      if (case v_key
            when 'service_warn_km' then
              v_number < 0 or v_number > 9999999.9 or v_number <> round(v_number, 1)
            else v_number < 0 or v_number > 3660 or v_number <> trunc(v_number)
          end)
      then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end if;
  end loop;

  update platform.tenants t
  set track_maintenance_costs = case when p_settings ? 'track_maintenance_costs'
        then (p_settings -> 'track_maintenance_costs')::boolean
        else t.track_maintenance_costs end,
      service_warn_km = case when p_settings ? 'service_warn_km'
        then (p_settings ->> 'service_warn_km')::numeric else t.service_warn_km end,
      service_warn_days = case when p_settings ? 'service_warn_days'
        then (p_settings ->> 'service_warn_days')::numeric::integer
        else t.service_warn_days end
  where t.id = p_tenant_id
  returning jsonb_build_object(
    'ok', true,
    'track_maintenance_costs', t.track_maintenance_costs,
    'service_warn_km', t.service_warn_km,
    'service_warn_days', t.service_warn_days)
  into v_result;
  if v_result is null then
    raise exception 'tenant_not_found' using errcode = 'P0001';
  end if;
  return v_result;
end;
$function$;

revoke all on function platform.save_fleet_care_settings(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.save_fleet_care_settings(uuid, jsonb)
  to authenticated, service_role;

-- 14. What is due: the inputs --------------------------------------------------------------------
-- A definer read: no row security stands behind it, so every table is
-- filtered by p_tenant_id here, and the caller is checked first.
create function platform.service_basis(p_tenant_id uuid, p_unit_ids uuid[] default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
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
    select u.id as unit_id, e.schedule_id, e.task_id, e.starts_at, t.position
    from u
    cross join lateral (
      select coalesce(us.id, ps.id) as schedule_id,
        coalesce(us.task_id, ps.task_id) as task_id,
        coalesce(us.enabled, ps.enabled) as enabled,
        coalesce(us.starts_at, ps.starts_at) as starts_at
      from (
        select s.id, s.task_id, s.enabled, s.starts_at
        from platform.service_schedules s
        where s.tenant_id = p_tenant_id and s.product_id = u.product_id
      ) ps
      full join (
        select s.id, s.task_id, s.enabled, s.starts_at
        from platform.service_schedules s
        where s.tenant_id = p_tenant_id and s.unit_id = u.id
      ) us on us.task_id = ps.task_id
    ) e
    join platform.service_tasks t
      on t.id = e.task_id and t.tenant_id = p_tenant_id and t.archived_at is null
    where e.enabled
  ),
  basis as materialized (
    select p.unit_id, p.schedule_id, p.position,
      case
        when d.done_on is not null then jsonb_build_object(
          'on', d.done_on, 'km', d.done_km,
          'kind', case when d.is_history then 'last_done' else 'job' end)
        else (
          select jsonb_build_object(
            'on', (x.t at time zone u.timezone)::date,
            'km', least(u.current_km, coalesce(
              (select r.km from platform.odometer_readings r
               where r.unit_id = u.id and r.tenant_id = p_tenant_id
                 and r.superseded_by is null and r.at <= x.t
               order by r.at desc, r.seq desc limit 1),
              (select r.km from platform.odometer_readings r
               where r.unit_id = u.id and r.tenant_id = p_tenant_id
                 and r.superseded_by is null
               order by r.at asc, r.seq asc limit 1),
              u.current_km)),
            'kind', 'start')
          from (select greatest(p.starts_at, u.created_at) as t) x)
      end as counted_from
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

revoke all on function platform.service_basis(uuid, uuid[])
  from public, anon, authenticated, service_role;
grant execute on function platform.service_basis(uuid, uuid[])
  to authenticated, service_role;

-- 15. End check ---------------------------------------------------------------------------------
do $check$
declare
  v record;
  v_oid oid;
  v_table text;
  v_shops bigint;
begin
  -- No unit and no reading was written.
  if current_setting('platform.fleet_care_4_before', true) is distinct from (
    select (select count(*) from platform.units)
      || ' ' || coalesce((select md5(string_agg(u::text, '|' order by u.id))
                          from platform.units u), '-')
      || ' ' || (select count(*) from platform.odometer_readings)
      || ' ' || coalesce((select md5(string_agg(r::text, '|' order by r.seq))
                          from platform.odometer_readings r), '-'))
  then
    raise exception 'a unit or a reading changed';
  end if;

  -- Every shop has its 8 tasks, at positions 1 to 8, and one audit row each.
  select count(*) into v_shops from platform.tenants;
  if (select count(*) from platform.service_tasks) <> 8 * v_shops
    or exists (
      select 1 from platform.tenants t
      where (select array_agg(s.code order by s.position)
             from platform.service_tasks s where s.tenant_id = t.id)
        is distinct from array['oil', 'tyre_front', 'tyre_rear', 'brakes', 'belt',
          'battery', 'gps_battery', 'smart_key_battery'])
  then
    raise exception 'not every shop has its 8 tasks';
  end if;
  if (select count(*) from platform.audit_events e
      where e.entity = 'service_tasks' and e.action = 'insert') <> 8 * v_shops
  then
    raise exception 'the seeded tasks'' audit rows are not 8 a shop';
  end if;

  -- The four tables: row security on, one policy, read-only for the API roles.
  foreach v_table in array array[
    'platform.service_tasks', 'platform.service_schedules',
    'platform.maintenance_jobs', 'platform.maintenance_job_tasks']
  loop
    if not (select c.relrowsecurity from pg_class c where c.oid = v_table::regclass)
      or (select count(*) from pg_policy p where p.polrelid = v_table::regclass) <> 1
    then
      raise exception '%: row security off, or not exactly one policy', v_table;
    end if;
    if (
      select array_agg(a.grantee::regrole::text || ' ' || a.privilege_type
        order by a.grantee::regrole::text, a.privilege_type)
      from pg_class c, aclexplode(c.relacl) a
      where c.oid = v_table::regclass and a.grantee <> c.relowner
    ) is distinct from array['authenticated SELECT', 'service_role SELECT']
    then
      raise exception '%: grants are not SELECT for authenticated and service_role alone',
        v_table;
    end if;
  end loop;

  -- The log: its key to jobs, the check, and no check left from before.
  if (select count(*) from pg_constraint c
      where c.conrelid = 'platform.odometer_readings'::regclass
        and c.conname in ('odometer_readings_job_fkey', 'odometer_readings_job_is_service')
        and c.convalidated) <> 2
    or exists (select 1 from pg_constraint c
               where c.conrelid = 'platform.odometer_readings'::regclass
                 and c.conname = 'odometer_readings_job_later')
  then
    raise exception 'odometer_readings: the job key or its check is not as meant';
  end if;

  -- The functions: definer, volatility, settings, and executable by exactly
  -- who they should be (grantees besides the owner).
  for v in
    select * from (values
      ('platform_private.care_roles(text)', false, 'i', array['authenticated']),
      ('platform.set_last_done(uuid,uuid,uuid,date,numeric)', true, 'v',
        array['authenticated', 'service_role']),
      ('platform.save_service_task(uuid,jsonb)', true, 'v',
        array['authenticated', 'service_role']),
      ('platform.save_service_schedule(uuid,jsonb)', true, 'v',
        array['authenticated', 'service_role']),
      ('platform.save_fleet_care_settings(uuid,jsonb)', true, 'v',
        array['authenticated', 'service_role']),
      ('platform.service_basis(uuid,uuid[])', true, 's',
        array['authenticated', 'service_role']),
      ('platform_private.tenants_add_service_tasks()', true, 'v', array[]::text[]),
      ('platform_private.service_tasks_guard()', true, 'v', array[]::text[]),
      ('platform_private.service_schedules_guard()', true, 'v', array[]::text[]),
      ('platform_private.maintenance_jobs_guard()', true, 'v', array[]::text[]),
      ('platform_private.maintenance_job_tasks_fill()', true, 'v', array[]::text[]),
      ('platform_private.maintenance_jobs_copy_done()', true, 'v', array[]::text[]),
      ('platform_private.odometer_readings_no_delete()', true, 'v', array[]::text[]),
      ('platform_private.odometer_readings_no_truncate()', true, 'v', array[]::text[])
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

  -- The odometer's four bodies, untouched.
  if (select md5(p.prosrc) from pg_proc p
      where p.oid = 'platform_private.write_odometer(uuid,uuid,numeric,text,timestamp with time zone,uuid,uuid,boolean,text)'::regprocedure)
       <> 'c3593640775d4468e17a062776ac3494'
    or (select md5(p.prosrc) from pg_proc p
        where p.oid = 'platform.record_odometer(uuid,uuid,numeric,timestamp with time zone,boolean,text)'::regprocedure)
       <> 'c4126d506550b5069bf0a98423af9301'
    or (select md5(p.prosrc) from pg_proc p
        where p.oid = 'platform.move_unit(uuid,uuid,uuid,uuid,integer,timestamp with time zone,jsonb)'::regprocedure)
       <> 'f34d7bcf0dc25eab0e58657d4361e4ca'
    or (select md5(p.prosrc) from pg_proc p
        where p.oid = 'platform_private.units_guard()'::regprocedure)
       <> '8006a8b85822834ffacd04d2d6930800'
  then
    raise exception 'an odometer function changed';
  end if;
end
$check$;
