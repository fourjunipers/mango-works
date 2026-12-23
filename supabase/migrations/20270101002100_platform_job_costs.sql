-- Fleet care 5a (issue 337; docs/phase-1b-plan.md §2.1, §2.3): what a
-- maintenance job cost, who sees it, correcting a renewal, and the reminder
-- queue that a corrected renewal would break. No function writes a job's
-- costs yet: fleet care 5b's job functions do.
--
--   platform.maintenance_job_costs       a job's parts and labour cost, apart
--       from the job because fewer people may read it.
--   platform.tenants.staff_can_see_job_costs   off by default.
--   platform_private.job_cost_tenant_ids()     the shops whose job costs the
--       caller may read: owner, manager and mechanic; staff with the setting
--       on; drivers never; nobody while the shop does not track costs (saved
--       costs are kept and hidden).
--   platform.update_renewal()            corrects a renewal and its cost.
--   platform_private.unit_renewals_cancel_messages()   the trigger that takes
--       back the queued messages of a renewal that is corrected or deleted.
--   platform_private.renewal_message_key()     the one place a renewal
--       message's key is worded.
--
-- and re-creates, each behind an md5 guard:
--   platform_private.care_roles()        plus 'cost'.
--   platform_private.staff_may()         plus see_job_costs.
--   platform.save_staff_permissions()    plus staff_can_see_job_costs.
--   platform.currency_locked()           plus job costs.
--   platform_private.queue_renewal_notifications()   as below.
--
-- The amounts as first sent (for fleet care 5b): a job function that is sent
-- twice compares the costs it is given with the ones the first call was
-- given. Those are money, so they are kept here, behind this table's row
-- security, never on the job's row: first_parts_cost and first_labour_cost,
-- written with the row and fixed after. Both are null when the costs came
-- later than the job. A job whose costs are taken away keeps its row, with
-- both amounts null, as long as it has a first amount.
--
-- The reminder queue. A message's key was the renewal and the reminder day,
-- so a renewal whose date was corrected kept its old message and never got
-- the new one (the key was taken). Now:
--   * the key names the renewal, its kind, its expiry date and the reminder
--     day (or "expired"). The rows already there get theirs from their own
--     payload, which holds the date and kind they were written about: a
--     message queued or sent before this migration is not queued twice.
--   * a renewal's date, kind or vehicle changed, or the renewal deleted, by
--     anyone and any path (staff and mechanics may update the table
--     directly), cancels its queued messages. A sent one is left alone.
--   * a message in a sender's hands at that moment (a live lease) may be
--     gone already. It is not cancelled: the sender records it as sent. If
--     it was not sent, it is stale from now on and is never tried again.
--   * a renewal corrected back gets its cancelled message again: the queue
--     re-opens the row under that key. Never a sent one.
--   * messages queued about a date or kind the renewal no longer has are
--     cancelled here; the next run queues the right ones.
-- A check on the outbox refuses a renewal message with a key of the old
-- form: a run of the old queue that waited behind this migration fails whole
-- instead of queueing everything again, and the next hour's run is right.
-- The monthly digest is as it was: it lists what it read when it was queued.
--
-- Locks (root CLAUDE.md › Lock order, the renewals):
--   * update_renewal(): with a cost to save, the shop's row `for key share`
--     first, as the shop's delete takes that row before its renewals'. Then
--     the renewal's row (its UPDATE), the trigger's outbox rows, then the
--     cost row. Every change of a renewal, by any path, also takes the
--     shop's row `for key share` after the renewal's, by the key of the
--     audit row it writes: a call without a cost can still cross a delete of
--     the whole shop there, and Postgres ends one of the two (40P01).
--   * the trigger: with the renewal's row held by its statement, that
--     renewal's queued outbox rows `for update` in id order.
--   * a delete of a renewal: its row, the cost row (the cascade), then the
--     trigger's outbox rows.
--   * the queue: the renewals it has a message for `for share`, each after
--     its shop's row `for key share`, all `skip locked` (never waits), then
--     outbox rows in key order.
--
-- This migration's own locks, each once at its strongest mode, in the
-- opening block under the 3-second transaction-local lock timeout: a wait
-- fails with 55P03, nothing is kept and the push can be sent again.
--
-- Written once for Supabase and Neon: no auth.*, no extension, no role
-- setting.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.tenants in access exclusive mode;
  lock table platform.maintenance_jobs in share row exclusive mode;
  lock table platform.unit_renewals in share row exclusive mode;
  lock table platform.notification_outbox in access exclusive mode;
end
$$;

-- 0. The functions re-created below are the ones their latest migrations left -------------------
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in
    select * from (values
      ('platform_private.staff_may(uuid,text)',
        '1c9cbe0e31dfb615ba30cdccddef3af2'),
      ('platform.save_staff_permissions(uuid,jsonb)',
        'c01abcb1cc76297c17fb6f25bc643309'),
      ('platform_private.queue_renewal_notifications(timestamp with time zone)',
        'f39e58800a41281d6859ba034b862c96'),
      ('platform_private.care_roles(text)',
        '21c0fa33e9eb0b46bfbba11280cd5ded'),
      ('platform.currency_locked(uuid)',
        '09d8e566c082a1abeb9f9134b1b5c947')
    ) as t(name, md5)
  loop
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.md5 then
      raise exception '% is not the body its latest migration left (md5 %, expected %)',
        v.name, coalesce(v_md5, 'none: it is missing'), v.md5;
    end if;
  end loop;
end;
$guard$;

-- 1. Who may do what ----------------------------------------------------------------------------
-- 'cost' is without staff: theirs is the shop's setting, read below.
create or replace function platform_private.care_roles(p_action text)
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
    when 'cost' then '{owner,manager,mechanic}'
    when 'void' then '{owner,manager}'
    when 'setup' then '{owner,manager}'
    else '{}'
  end)::platform.platform_role[];
$function$;

revoke all on function platform_private.care_roles(text)
  from public, anon, authenticated, service_role;
grant execute on function platform_private.care_roles(text) to authenticated;

-- 2. The setting --------------------------------------------------------------------------------
-- Written only by save_staff_permissions(): no column grant.
alter table platform.tenants
  add column staff_can_see_job_costs boolean not null default false;

comment on column platform.tenants.staff_can_see_job_costs is
  'Whether staff see and enter the costs of maintenance jobs. Owners, managers and mechanics always do; drivers never.';

-- As it stood (20261124000100), plus see_job_costs. It answers for owners,
-- managers and staff; a mechanic's right to costs is care_roles('cost').
create or replace function platform_private.staff_may(p_tenant_id uuid, p_permission text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_role platform.platform_role;
  v_on boolean;
begin
  if p_permission is null or p_permission not in (
    'change_price', 'waive_late_charge', 'edit_return_time', 'revert', 'refund',
    'write_off_credit', 'see_job_costs'
  ) then
    raise exception 'invalid_permission' using errcode = '22023';
  end if;
  if (select platform_private.app_uid()) is null then
    return false;
  end if;
  v_role := platform_private.my_role(p_tenant_id);
  if v_role in ('owner', 'manager') then
    return true;
  end if;
  if v_role is distinct from 'staff' then
    return false;
  end if;
  select case p_permission
      when 'change_price' then t.staff_can_change_price
      when 'waive_late_charge' then t.staff_can_waive_late_charge
      when 'edit_return_time' then t.staff_can_edit_return_time
      when 'revert' then t.staff_can_revert
      when 'refund' then t.staff_can_refund
      when 'write_off_credit' then t.staff_can_write_off_credit
      when 'see_job_costs' then t.staff_can_see_job_costs
    end
  into v_on
  from platform.tenants t
  where t.id = p_tenant_id;
  return coalesce(v_on, false);
end;
$function$;

revoke all on function platform_private.staff_may(uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function platform_private.staff_may(uuid, text) to authenticated;

-- As it stood (20261124000100), plus the seventh permission.
create or replace function platform.save_staff_permissions(p_tenant_id uuid, p_permissions jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_key text;
  v_saved jsonb;
begin
  if not platform_private.has_role(
    p_tenant_id, platform_private.booking_roles('order_settings'))
  then
    raise exception 'only_owner_or_manager' using errcode = '42501';
  end if;
  if p_permissions is null or jsonb_typeof(p_permissions) <> 'object' then
    raise exception 'invalid_permissions' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_permissions) loop
    if v_key not in (
      'staff_can_change_price', 'staff_can_waive_late_charge',
      'staff_can_edit_return_time', 'staff_can_revert', 'staff_can_refund',
      'staff_can_write_off_credit', 'staff_can_see_job_costs'
    ) or jsonb_typeof(p_permissions -> v_key) <> 'boolean' then
      raise exception 'invalid_permissions' using errcode = '22023';
    end if;
  end loop;

  update platform.tenants t
  set staff_can_change_price = coalesce(
        (p_permissions ->> 'staff_can_change_price')::boolean, t.staff_can_change_price),
      staff_can_waive_late_charge = coalesce(
        (p_permissions ->> 'staff_can_waive_late_charge')::boolean,
        t.staff_can_waive_late_charge),
      staff_can_edit_return_time = coalesce(
        (p_permissions ->> 'staff_can_edit_return_time')::boolean,
        t.staff_can_edit_return_time),
      staff_can_revert = coalesce(
        (p_permissions ->> 'staff_can_revert')::boolean, t.staff_can_revert),
      staff_can_refund = coalesce(
        (p_permissions ->> 'staff_can_refund')::boolean, t.staff_can_refund),
      staff_can_write_off_credit = coalesce(
        (p_permissions ->> 'staff_can_write_off_credit')::boolean,
        t.staff_can_write_off_credit),
      staff_can_see_job_costs = coalesce(
        (p_permissions ->> 'staff_can_see_job_costs')::boolean,
        t.staff_can_see_job_costs)
  where t.id = p_tenant_id
  returning jsonb_build_object(
    'staff_can_change_price', t.staff_can_change_price,
    'staff_can_waive_late_charge', t.staff_can_waive_late_charge,
    'staff_can_edit_return_time', t.staff_can_edit_return_time,
    'staff_can_revert', t.staff_can_revert,
    'staff_can_refund', t.staff_can_refund,
    'staff_can_write_off_credit', t.staff_can_write_off_credit,
    'staff_can_see_job_costs', t.staff_can_see_job_costs)
  into v_saved;

  return jsonb_build_object('ok', true, 'permissions', v_saved);
end;
$function$;

revoke all on function platform.save_staff_permissions(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.save_staff_permissions(uuid, jsonb) to authenticated;

-- The shops whose job costs the caller may read, and enter. In the policy
-- below, so `authenticated` may execute it. Empty when none, never null.
create function platform_private.job_cost_tenant_ids()
returns uuid[]
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select coalesce(array_agg(t.id), '{}')
  from platform.memberships m
  join platform.tenants t on t.id = m.tenant_id
  where m.user_id = (select platform_private.app_uid())
    and t.track_maintenance_costs
    and (
      m.role = any (platform_private.care_roles('cost'))
      or (m.role = 'staff' and t.staff_can_see_job_costs)
    );
$function$;

revoke all on function platform_private.job_cost_tenant_ids()
  from public, anon, authenticated, service_role;
grant execute on function platform_private.job_cost_tenant_ids() to authenticated;

-- 3. A job's costs ------------------------------------------------------------------------------
create table platform.maintenance_job_costs (
  job_id uuid primary key,
  tenant_id uuid not null references platform.tenants (id) on delete cascade,
  currency text not null,
  -- Minor units of currency. Null: not given.
  parts_cost bigint constraint maintenance_job_costs_parts_cost check (parts_cost >= 0),
  labour_cost bigint constraint maintenance_job_costs_labour_cost check (labour_cost >= 0),
  -- What the job's own first save was given.
  first_parts_cost bigint
    constraint maintenance_job_costs_first_parts_cost check (first_parts_cost >= 0),
  first_labour_cost bigint
    constraint maintenance_job_costs_first_labour_cost check (first_labour_cost >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint maintenance_job_costs_an_amount check (
    num_nonnulls(parts_cost, labour_cost, first_parts_cost, first_labour_cost) >= 1),
  constraint maintenance_job_costs_job_fkey foreign key (tenant_id, job_id)
    references platform.maintenance_jobs (tenant_id, id) on delete cascade,
  constraint maintenance_job_costs_currency_fkey foreign key (tenant_id, currency)
    references platform.tenants (id, currency) on delete cascade
);

comment on table platform.maintenance_job_costs is
  'What a maintenance job cost. Apart from the job because fewer people may read it. Both current amounts null means "no cost"; such a row still keeps the shop''s currency locked. Nothing writes it until fleet care 5b''s job functions.';
comment on column platform.maintenance_job_costs.first_parts_cost is
  'The amounts sent by the call that made the job. Written once, by open_job() and log_job()';
comment on column platform.maintenance_job_costs.first_labour_cost is
  'The amounts sent by the call that made the job. Written once, by open_job() and log_job()';

create index maintenance_job_costs_job on platform.maintenance_job_costs (tenant_id, job_id);

create function platform_private.maintenance_job_costs_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if new.job_id is distinct from old.job_id
    or new.tenant_id is distinct from old.tenant_id
    or new.first_parts_cost is distinct from old.first_parts_cost
    or new.first_labour_cost is distinct from old.first_labour_cost
  then
    raise exception 'maintenance_job_cost_fixed' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;

revoke all on function platform_private.maintenance_job_costs_guard()
  from public, anon, authenticated, service_role;

create trigger maintenance_job_costs_guard
before update on platform.maintenance_job_costs
for each row execute function platform_private.maintenance_job_costs_guard();

create trigger maintenance_job_costs_set_updated_at
before update on platform.maintenance_job_costs
for each row execute function platform_private.set_updated_at();

create trigger maintenance_job_costs_audit
after insert or update or delete on platform.maintenance_job_costs
for each row execute function platform_private.audit_row('job_id');

alter table platform.maintenance_job_costs enable row level security;
revoke all on platform.maintenance_job_costs from public, anon, authenticated, service_role;
grant select on platform.maintenance_job_costs to authenticated, service_role;

create policy "Those who may see job costs read them"
on platform.maintenance_job_costs for select to authenticated
using (tenant_id = any ((select platform_private.job_cost_tenant_ids())::uuid[]));

-- As it stood (20270101001900), plus the last line: a job's cost, hidden or
-- not, fixes the shop's currency.
create or replace function platform.currency_locked(p_tenant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select platform_private.is_member(p_tenant_id) and (
    exists (select 1 from platform.product_pricing where tenant_id = p_tenant_id)
    or exists (select 1 from platform.price_templates where tenant_id = p_tenant_id)
    or exists (select 1 from platform.pricing_settings where tenant_id = p_tenant_id)
    or exists (select 1 from platform.unit_financials where tenant_id = p_tenant_id)
    or exists (select 1 from platform.unit_renewal_costs where tenant_id = p_tenant_id)
    or exists (
      select 1 from platform.coupons
      where tenant_id = p_tenant_id and (kind = 'fixed' or min_spend is not null)
    )
    or exists (select 1 from platform.coupon_redemptions where tenant_id = p_tenant_id)
    or exists (select 1 from platform.orders where tenant_id = p_tenant_id)
    or exists (select 1 from platform.cash_expenses where tenant_id = p_tenant_id)
    or exists (select 1 from platform.cash_closes where tenant_id = p_tenant_id)
    or exists (select 1 from platform.cash_collections where tenant_id = p_tenant_id)
    or exists (select 1 from platform.maintenance_job_costs where tenant_id = p_tenant_id)
  );
$function$;

revoke all on function platform.currency_locked(uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.currency_locked(uuid) to authenticated, service_role;

-- 4. The reminder queue --------------------------------------------------------------------------
-- p_what: the reminder day, or 'expired'. The date is worded as JSON words
-- it (year-month-day), whatever the session's DateStyle.
create function platform_private.renewal_message_key(
  p_renewal_id uuid, p_kind text, p_expires_at date, p_what text)
returns text
language sql
stable
set search_path = ''
set lock_timeout = '6s'
as $function$
  select 'renewal:' || p_renewal_id || ':' || p_kind || ':'
    || (to_jsonb(p_expires_at) #>> '{}') || ':' || p_what;
$function$;

revoke all on function platform_private.renewal_message_key(uuid, text, date, text)
  from public, anon, authenticated, service_role;

-- Every renewal message there is, whatever became of it.
update platform.notification_outbox x
set dedupe_key = platform_private.renewal_message_key(
  (x.payload ->> 'renewal_id')::uuid, x.payload ->> 'renewal_kind',
  (x.payload ->> 'expires_at')::date,
  case x.kind when 'renewal_expired' then 'expired' else x.payload ->> 'days_before' end)
where x.kind in ('renewal_reminder', 'renewal_expired');

-- Queued about a date, a kind or a vehicle the renewal no longer has, or
-- about a renewal that is gone.
update platform.notification_outbox x
set status = 'cancelled', held_reason = null, claimed_until = null
where x.kind in ('renewal_reminder', 'renewal_expired') and x.status = 'queued'
  and not exists (
    select 1 from platform.unit_renewals r
    where r.id = (x.payload ->> 'renewal_id')::uuid and r.tenant_id = x.tenant_id
      and r.kind = x.payload ->> 'renewal_kind'
      and r.expires_at = (x.payload ->> 'expires_at')::date
      and r.unit_id = (x.payload ->> 'unit_id')::uuid);

alter table platform.notification_outbox
  add constraint notification_outbox_renewal_key_check check (
    kind not in ('renewal_reminder', 'renewal_expired')
    or dedupe_key like 'renewal:%:%:%:%');

-- The trigger's question: a renewal's queued messages.
create index notification_outbox_renewal_idx
  on platform.notification_outbox (tenant_id, ((payload ->> 'renewal_id')))
  where status = 'queued' and kind in ('renewal_reminder', 'renewal_expired');

create function platform_private.unit_renewals_cancel_messages()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_now timestamptz;
begin
  if tg_op = 'UPDATE' and new.expires_at = old.expires_at and new.kind = old.kind
    and new.unit_id = old.unit_id
  then
    return null;
  end if;
  perform 1 from platform.notification_outbox x
  where x.tenant_id = old.tenant_id and x.payload ->> 'renewal_id' = old.id::text
    and x.status = 'queued' and x.kind in ('renewal_reminder', 'renewal_expired')
  order by x.id
  for update;
  if not found then
    return null;
  end if;
  -- Read with the rows held.
  v_now := clock_timestamp();
  -- In a sender's hands: it may be sent already, so the sender says what
  -- became of it; stale from now on, so it is never tried again.
  update platform.notification_outbox x
  set stale_after = least(x.stale_after, v_now)
  where x.tenant_id = old.tenant_id and x.payload ->> 'renewal_id' = old.id::text
    and x.status = 'queued' and x.kind in ('renewal_reminder', 'renewal_expired')
    and x.claimed_until > v_now;
  update platform.notification_outbox x
  set status = 'cancelled', held_reason = null, claimed_until = null
  where x.tenant_id = old.tenant_id and x.payload ->> 'renewal_id' = old.id::text
    and x.status = 'queued' and x.kind in ('renewal_reminder', 'renewal_expired')
    and (x.claimed_until is null or x.claimed_until <= v_now);
  return null;
end;
$function$;

revoke all on function platform_private.unit_renewals_cancel_messages()
  from public, anon, authenticated, service_role;

create trigger unit_renewals_cancel_messages
after update or delete on platform.unit_renewals
for each row execute function platform_private.unit_renewals_cancel_messages();

-- As it stood (20261205000100): which renewals count, when a message is due
-- and stale, and the digest. New: the key, and the renewals held.
create or replace function platform_private.queue_renewal_notifications(p_now timestamptz default now())
returns int
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_added int := 0;
  v_rows int;
begin
  create temporary table renewal_now on commit drop as
  select distinct on (r.unit_id, r.kind)
    r.id, r.tenant_id, r.unit_id, r.kind, r.expires_at, u.plate,
    (p_now at time zone l.timezone)::date as today,
    l.timezone,
    t.renewal_reminder_days
  from platform.unit_renewals r
  join platform.units u on u.id = r.unit_id
  join platform.locations l on l.id = u.location_id
  join platform.tenants t on t.id = r.tenant_id
  where u.status not in ('sold', 'retired', 'lost')
  order by r.unit_id, r.kind, r.expires_at desc;

  -- What is due now, a message a row. The key names what the message is
  -- about: the renewal, its kind, its expiry date and the reminder day.
  create temporary table renewal_due on commit drop as
  select m.*,
    platform_private.renewal_message_key(m.renewal_id, m.renewal_kind, m.expires_at, m.what)
      as dedupe_key
  from (
    select n.tenant_id, n.id as renewal_id, n.unit_id, n.kind as renewal_kind, n.expires_at,
      'renewal_reminder' as kind, d.days::text as what,
      jsonb_build_object('renewal_id', n.id, 'unit_id', n.unit_id, 'plate', n.plate,
        'renewal_kind', n.kind, 'expires_at', n.expires_at, 'days_before', d.days,
        'timezone', n.timezone) as payload,
      (n.expires_at - d.days)::timestamp at time zone n.timezone as due_at,
      (n.expires_at + 1)::timestamp at time zone n.timezone as stale_after
    from renewal_now n
    cross join lateral (
      select min(x) as days from unnest(n.renewal_reminder_days) x where n.expires_at - x <= n.today
    ) d
    where d.days is not null and n.expires_at >= n.today
    union all
    select n.tenant_id, n.id, n.unit_id, n.kind, n.expires_at,
      'renewal_expired', 'expired',
      jsonb_build_object('renewal_id', n.id, 'unit_id', n.unit_id, 'plate', n.plate,
        'renewal_kind', n.kind, 'expires_at', n.expires_at, 'timezone', n.timezone),
      (n.expires_at + 1)::timestamp at time zone n.timezone,
      (n.expires_at + 8)::timestamp at time zone n.timezone
    from renewal_now n
    where n.expires_at < n.today
  ) m;

  -- Already queued, sent or given up on: nothing to do. A message a
  -- correction took back is queued again when the renewal is corrected back.
  delete from renewal_due d
  using platform.notification_outbox x
  where x.tenant_id = d.tenant_id and x.dedupe_key = d.dedupe_key
    and not (x.status = 'cancelled' or x.status = 'expired' and d.stale_after > p_now);

  -- The renewals a message is about, held until this run ends, so that a
  -- correction or a delete either comes first (the row is passed over here,
  -- and the next run reads the new date) or waits, and then finds the
  -- message to cancel. Never waits. The shop's row, which the insert's key
  -- takes, comes first and the same way.
  create temporary table renewal_held on commit drop as
  select r.id, r.unit_id, r.kind, r.expires_at
  from platform.tenants t
  join platform.unit_renewals r on r.tenant_id = t.id
  where r.id in (select d.renewal_id from renewal_due d)
  order by r.id
  for key share of t skip locked
  for share of r skip locked;

  insert into platform.notification_outbox as x (
    tenant_id, kind, dedupe_key, payload, due_at, stale_after)
  select d.tenant_id, d.kind, d.dedupe_key, d.payload, d.due_at, d.stale_after
  from renewal_due d
  -- As it was read: a renewal corrected since then waits for the next run.
  join renewal_held h on h.id = d.renewal_id and h.unit_id = d.unit_id
    and h.kind = d.renewal_kind and h.expires_at = d.expires_at
  order by d.tenant_id, d.dedupe_key
  on conflict (tenant_id, dedupe_key) do update
  set status = 'queued', payload = excluded.payload, due_at = excluded.due_at,
      stale_after = excluded.stale_after, held_reason = 'sending_off',
      next_attempt_at = null, claimed_until = null, last_error = null, expired_at = null
  where x.status = 'cancelled' or x.status = 'expired' and excluded.stale_after > p_now;
  get diagnostics v_rows = row_count;
  v_added := v_added + v_rows;

  insert into platform.notification_outbox (
    tenant_id, kind, dedupe_key, payload, due_at, stale_after)
  select t.id, 'renewal_digest', 'digest:' || to_char(d.today, 'YYYY-MM'),
    jsonb_build_object('month', to_char(d.today, 'YYYY-MM'), 'items', i.items,
      'timezone', l.timezone),
    (date_trunc('month', d.today::timestamp)
      + make_interval(days => t.renewal_digest_day - 1)) at time zone l.timezone,
    (date_trunc('month', d.today::timestamp) + interval '1 month') at time zone l.timezone
  from platform.tenants t
  join platform.locations l on l.tenant_id = t.id and l.is_default
  cross join lateral (select (p_now at time zone l.timezone)::date as today) d
  cross join lateral (
    select jsonb_agg(jsonb_build_object('renewal_id', n.id, 'unit_id', n.unit_id, 'plate', n.plate,
        'renewal_kind', n.kind, 'expires_at', n.expires_at) order by n.expires_at, n.plate) as items
    from renewal_now n
    where n.tenant_id = t.id
      and date_trunc('month', n.expires_at::timestamp) = date_trunc('month', d.today::timestamp)
  ) i
  where t.renewal_digest_day is not null
    and extract(day from d.today) >= t.renewal_digest_day
    and i.items is not null
  on conflict (tenant_id, dedupe_key) do nothing;
  get diagnostics v_rows = row_count;
  v_added := v_added + v_rows;

  drop table renewal_now, renewal_due, renewal_held;
  return v_added;
end;
$$;

revoke all on function platform_private.queue_renewal_notifications(timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function platform_private.queue_renewal_notifications(timestamptz)
  to service_role;

-- 5. Correcting a renewal ------------------------------------------------------------------------
-- p_renewal: {"id", "kind", "provider", "reference_no", "starts_at",
-- "expires_at"}, all present (provider, reference_no and starts_at may be
-- null), and optionally "cost", a string of digits in minor units: left out,
-- the cost stays; null removes it. The vehicle is not changed here.
--
-- It runs as the caller, so the tables' own policies apply; the checks below
-- say the same in words. The last save wins. recorded_by stays who first
-- recorded it; the audit log has who changed it.
--
-- Answers {"id"}. Raises, in this order: not_allowed (42501);
-- invalid_renewal (22023); only_owner_or_manager (42501, a cost given or
-- removed); renewal_not_found (P0001). A refusal leaves nothing saved.
create function platform.update_renewal(p_tenant_id uuid, p_renewal jsonb)
returns jsonb
language plpgsql
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_key text;
  v_id uuid;
begin
  if not platform_private.has_role(
    p_tenant_id, '{owner,manager,staff,mechanic}'::platform.platform_role[]
  ) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if p_renewal is null or jsonb_typeof(p_renewal) <> 'object' then
    raise exception 'invalid_renewal' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_renewal) loop
    if v_key not in (
      'id', 'kind', 'provider', 'reference_no', 'starts_at', 'expires_at', 'cost'
    ) then
      raise exception 'invalid_renewal' using errcode = '22023';
    end if;
  end loop;
  if not p_renewal ?& array['id', 'kind', 'provider', 'reference_no', 'starts_at', 'expires_at']
    or exists (
      select 1
      from unnest(array['id', 'kind', 'provider', 'reference_no', 'starts_at',
        'expires_at', 'cost']) k
      where jsonb_typeof(p_renewal -> k) not in ('string', 'null')
    )
    or coalesce(p_renewal ->> 'id', '')
      !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    or (p_renewal ->> 'kind') is null
    or coalesce(p_renewal ->> 'expires_at', '') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or (p_renewal ->> 'starts_at') is not null
      and (p_renewal ->> 'starts_at') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    or (p_renewal ->> 'cost') is not null and (p_renewal ->> 'cost') !~ '^[0-9]{1,18}$'
  then
    raise exception 'invalid_renewal' using errcode = '22023';
  end if;
  if p_renewal ? 'cost'
    and not platform_private.has_role(p_tenant_id, '{owner,manager}'::platform.platform_role[])
  then
    raise exception 'only_owner_or_manager' using errcode = '42501';
  end if;

  -- The cost's key takes the shop's row. Taken here instead, before the
  -- renewal's: a delete of the shop holds the shop's row and then asks for
  -- the renewal's. The caller is an owner or a manager by now, whom the row
  -- policies let lock it.
  if (p_renewal ->> 'cost') is not null then
    perform 1 from platform.tenants t where t.id = p_tenant_id for key share;
    if not found then
      raise exception 'renewal_not_found' using errcode = 'P0001';
    end if;
  end if;

  begin
    update platform.unit_renewals r
    set kind = p_renewal ->> 'kind',
        provider = nullif(p_renewal ->> 'provider', ''),
        reference_no = nullif(p_renewal ->> 'reference_no', ''),
        starts_at = (p_renewal ->> 'starts_at')::date,
        expires_at = (p_renewal ->> 'expires_at')::date
    where r.tenant_id = p_tenant_id and r.id = (p_renewal ->> 'id')::uuid
    returning r.id into v_id;
  exception
    -- A kind there is not, a text too long, an expiry before the start; a
    -- day that does not exist.
    when check_violation or datetime_field_overflow or invalid_datetime_format then
      raise exception 'invalid_renewal' using errcode = '22023';
  end;
  -- Not there, or another shop's: the same answer.
  if v_id is null then
    raise exception 'renewal_not_found' using errcode = 'P0001';
  end if;

  if (p_renewal ->> 'cost') is not null then
    insert into platform.unit_renewal_costs as c (tenant_id, renewal_id, currency, cost)
    select t.id, v_id, t.currency, (p_renewal ->> 'cost')::bigint
    from platform.tenants t
    where t.id = p_tenant_id
    on conflict (renewal_id) do update set cost = excluded.cost;
  elsif p_renewal ? 'cost' then
    delete from platform.unit_renewal_costs c
    where c.tenant_id = p_tenant_id and c.renewal_id = v_id;
  end if;
  return jsonb_build_object('id', v_id);
end;
$function$;

revoke all on function platform.update_renewal(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.update_renewal(uuid, jsonb) to authenticated;

-- 6. End check ----------------------------------------------------------------------------------
do $check$
declare
  v record;
begin
  if not (select c.relrowsecurity from pg_class c
          where c.oid = 'platform.maintenance_job_costs'::regclass)
    or (select count(*) from pg_policy p
        where p.polrelid = 'platform.maintenance_job_costs'::regclass) <> 1
  then
    raise exception 'maintenance_job_costs: row security off, or not exactly one policy';
  end if;
  if (
    select array_agg(a.grantee::regrole::text || ' ' || a.privilege_type
      order by a.grantee::regrole::text, a.privilege_type)
    from pg_class c, aclexplode(c.relacl) a
    where c.oid = 'platform.maintenance_job_costs'::regclass and a.grantee <> c.relowner
  ) is distinct from array['authenticated SELECT', 'service_role SELECT']
  then
    raise exception 'maintenance_job_costs: grants are not SELECT for authenticated and service_role alone';
  end if;
  if (select count(*) from pg_trigger t
      where not t.tgisinternal and t.tgenabled = 'O' and (
        t.tgrelid = 'platform.maintenance_job_costs'::regclass
          and t.tgname in ('maintenance_job_costs_guard', 'maintenance_job_costs_set_updated_at',
            'maintenance_job_costs_audit')
        or t.tgrelid = 'platform.unit_renewals'::regclass
          and t.tgname = 'unit_renewals_cancel_messages')) <> 4
  then
    raise exception 'a trigger is missing';
  end if;

  -- No renewal message is queued about anything but its renewal as it is.
  if exists (
    select 1 from platform.notification_outbox x
    where x.kind in ('renewal_reminder', 'renewal_expired') and x.status = 'queued'
      and not exists (
        select 1 from platform.unit_renewals r
        where r.tenant_id = x.tenant_id
          and x.dedupe_key = platform_private.renewal_message_key(r.id, r.kind, r.expires_at,
            coalesce(x.payload ->> 'days_before', 'expired')))
  ) then
    raise exception 'a queued renewal message does not match its renewal';
  end if;

  -- The functions: definer, volatility, settings, and executable by exactly
  -- who they should be (grantees besides the owner). `timeout`: whether the
  -- 6-second lock timeout is set; the ones without it are as they were.
  for v in
    select * from (values
      ('platform_private.care_roles(text)', false, 'i', true, array['authenticated']),
      ('platform_private.job_cost_tenant_ids()', true, 's', true, array['authenticated']),
      ('platform_private.staff_may(uuid,text)', true, 's', false, array['authenticated']),
      ('platform.save_staff_permissions(uuid,jsonb)', true, 'v', true, array['authenticated']),
      ('platform.currency_locked(uuid)', true, 's', false,
        array['authenticated', 'service_role']),
      ('platform.update_renewal(uuid,jsonb)', false, 'v', true, array['authenticated']),
      ('platform_private.maintenance_job_costs_guard()', true, 'v', true, array[]::text[]),
      ('platform_private.renewal_message_key(uuid,text,date,text)', false, 's', true,
        array[]::text[]),
      ('platform_private.unit_renewals_cancel_messages()', true, 'v', true, array[]::text[]),
      ('platform_private.queue_renewal_notifications(timestamp with time zone)', true, 'v',
        false, array['service_role'])
    ) as t(name, definer, volatility, timeout, grantees)
  loop
    if not exists (
      select from pg_proc p
      where p.oid = to_regprocedure(v.name)
        and p.prosecdef = v.definer
        and p.provolatile::text = v.volatility
        and (select array_agg(c order by c) from unnest(p.proconfig) c)
          = case when v.timeout then array['lock_timeout=6s', 'search_path=""']
              else array['search_path=""'] end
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
