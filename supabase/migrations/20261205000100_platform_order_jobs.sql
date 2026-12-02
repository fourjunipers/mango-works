-- Phase 3, stage 8: jobs, the notification outbox and the order settings
-- (docs/phase-3-plan.md §3.6, §3.8 row 9, §4.2 to §4.4, §6.3, §8 row 8,
-- §14; decisions 12, 16, 21, 28, 43).
--
-- Builds on 20261203000100_platform_rental_changes. Sorts after stage 7's
-- 20261204000100_platform_order_reads and uses nothing of it.
--
--  1. The one function re-created here is as stage 4 left it (guard).
--  2. Shop settings on tenants (§3.6): overdue_alert_days, overdue_customer_days,
--     end_of_rental_email, archive_after_days. late_return_grace_minutes is
--     stage 4's; time_step_minutes stage 2a's.
--  3. notification_outbox: the kinds end_of_rental, overdue_staff and
--     overdue_customer; channel and recipient; when a message became due
--     and when it is too old to send; the held reason "sending off"
--     (decision 28); the sender's attempts and lease; the status `expired`.
--  4. queue_renewal_notifications re-created: its rows say when they fall
--     due and go stale, like the new kinds (lost vehicles still left out).
--  5. save_order_settings(): the one writer of the shop's order settings
--     (the time step, the grace, §3.6's four, stage 6's swap and leftover
--     settings).
--  6. The three jobs: queue_due_messages(), close_expired_holds_on_orders(),
--     archive_settled_orders(), with their by-hand wrappers; one message per
--     order (Mark, 2 Dec 2026); orders.unarchived_at, so an order unarchived
--     by hand is not archived again at once (Mark, 2 Dec 2026).
--  7. overdue_alerts(): the Dashboard's read of rentals that are late.
--  8. The sender's two calls: claim_outbox_messages(), finish_outbox_message().
--  9. The schedules, in one place (order_job_schedules()).
--
-- Who is calling: nothing here reads auth.uid() or auth.role(); the role
-- checks go through has_role() (decision 43), and the sender's calls and the
-- by-hand job wrappers are granted to the service role only.
--
-- Jobs only queue (root CLAUDE.md, "Not tied to Supabase"): nothing here
-- calls the outside world. The sender is apps/platform/lib/outbox.
--
-- Lock order (root CLAUDE.md; plan §4.2, §4.3):
--  * queue_due_messages() takes one lock of its own, a job lock in class
--    1a10 asked for without waiting (pg_try_advisory_xact_lock): a second
--    runner answers `running` at once. Then outbox inserts only (class 3.9);
--    their foreign keys take key-share locks on the shop's and customer's
--    rows, which nothing that writes those rows blocks for longer than a
--    statement. No other lock.
--  * close_expired_holds_on_orders() takes no advisory lock. Per order: the
--    order's row `for no key update skip locked` (class 3.1: an order busy
--    elsewhere is skipped, never waited on), then settle_order_hold() as
--    every order function runs it: rentals, coupon redemptions, charges and
--    ledger rows, all after the order's row (3.7, 3.9). It is only run on
--    orders that hold no `held` reservation (the sweep has expired them), so
--    it locks no reservation and deletes no block: those need the product
--    lock, which this job never takes (Mark, 1 Dec 2026: the job settles
--    through settle_order_hold(), voiding an online order's charges).
--  * archive_settled_orders() takes no advisory lock either. Per order: the
--    order's row `for no key update skip locked`, then, under it, a check
--    that no reservation of the order is live, then archive_core(). The
--    check is what keeps the lock order: archive_core() takes the product
--    locks of the order's LIVE reservations before the order's row, and a
--    reservation becomes live only through a function that holds that row
--    (revert_return, add_to_order, hold_order, reserve_order, restore and
--    the like). So with the row held and none live, archive_core()'s first
--    class is empty, its own `for no key update` on the row is ours already,
--    and no advisory lock is ever taken after an order's row. An order with
--    a live reservation is skipped before archive_core() is called (§14,
--    the review of PR 94).
--  * save_order_settings() takes the shop's row (its update), then the
--    shop's pricing_settings row (insert or update). No booking takes
--    either row; save_booking_rules() takes the shop's row first too.
--  * claim_outbox_messages() and finish_outbox_message() take outbox rows
--    only, `for update skip locked`: the stale ones in id order, the due ones
--    oldest first (due_at, id). Skipped, never waited for, so no order of
--    theirs can deadlock.
-- Each job and the settings writer has lock_timeout = '6s'.

-- 1. The function re-created here is as stage 4 left it ------------------------------------------

do $guard$
declare
  v_expected constant jsonb := jsonb_build_object(
    'platform_private.queue_renewal_notifications(timestamp with time zone)',
      '301c7de41ef6253f087c831062295b40'
  );
  v_name text;
  v_md5 text;
begin
  for v_name in select jsonb_object_keys(v_expected) loop
    select md5(p.prosrc) into v_md5
    from pg_proc p
    where p.oid = v_name::regprocedure;
    if v_md5 is distinct from v_expected ->> v_name then
      raise exception '% is not the body stage 4 left (md5 %, expected %)',
        v_name, v_md5, v_expected ->> v_name;
    end if;
  end loop;
end;
$guard$;

-- 2. Shop settings --------------------------------------------------------------------------------

-- A list of whole days, each 1 to 365, at most 10 of them, sorted and
-- without repeats (the writer sorts them; the check holds every writer to it).
create function platform_private.valid_day_list(p_days integer[])
returns boolean
language sql
immutable
set search_path = ''
as $function$
  select p_days is not null
    and cardinality(p_days) <= 10
    and array_position(p_days, null) is null
    and coalesce(0 < all (p_days) and 366 > all (p_days), true)
    and p_days = array(select distinct d from unnest(p_days) d order by d);
$function$;

revoke all on function platform_private.valid_day_list(integer[]) from public, anon;
-- A check constraint runs as whoever writes the row: owners and managers
-- update their shop's row directly (its name, renewal settings, currency),
-- and the server writes it too, so both must be able to run the check. It
-- reads nothing and writes nothing.
grant execute on function platform_private.valid_day_list(integer[]) to authenticated, service_role;

-- §3.6. Staff alerts repeat on these days after a rental became overdue
-- (SPEC: "e.g. 1, 3, 15 and 30 days"); customer reminders are a separate,
-- optional list (off: empty). The end-of-rental email is on by default.
-- An order is archived this many days after its last return when settled
-- (decision 12).
alter table platform.tenants
  add column overdue_alert_days integer[] not null default '{1,3,15,30}'
    constraint tenants_overdue_alert_days_check
    check (platform_private.valid_day_list(overdue_alert_days)),
  add column overdue_customer_days integer[] not null default '{}'
    constraint tenants_overdue_customer_days_check
    check (platform_private.valid_day_list(overdue_customer_days)),
  add column end_of_rental_email boolean not null default true,
  add column archive_after_days integer not null default 7
    constraint tenants_archive_after_days_check
    check (archive_after_days between 1 and 365);

-- 3. The outbox -----------------------------------------------------------------------------------

-- Rows hold facts, never text: the sender words them in the reader's
-- language when it sends. No contact detail is copied here: a customer's
-- address is read when the message is sent (customer_id), the shop's from
-- its own settings.
alter table platform.notification_outbox
  drop constraint notification_outbox_kind_check,
  add constraint notification_outbox_kind_check check (kind in (
    'renewal_reminder', 'renewal_expired', 'renewal_digest',
    'end_of_rental', 'overdue_staff', 'overdue_customer')),
  drop constraint notification_outbox_status_check,
  add constraint notification_outbox_status_check
    check (status in ('queued', 'sent', 'failed', 'cancelled', 'expired')),
  -- How it goes: email in Phase 3 (LINE is Phase 6).
  add column channel text not null default 'email'
    constraint notification_outbox_channel_check check (channel in ('email', 'line')),
  -- To whom: the shop (its staff) or the order's customer.
  add column recipient text not null default 'shop'
    constraint notification_outbox_recipient_check check (recipient in ('shop', 'customer')),
  add column customer_id uuid,
  -- When the message fell due, and the moment after which it is no longer
  -- worth sending (the sender marks it expired then: no flood of old
  -- messages when sending is switched on, plan §3.6). Null: never stale.
  -- Rows already there get theirs below, before the defaults are set.
  add column due_at timestamptz,
  add column stale_after timestamptz,
  -- Why a queued message waits. Phase 3 ships with sending off (decision
  -- 28): every row is queued "sending off". The sender clears it when it
  -- claims the row with sending on.
  add column held_reason text
    constraint notification_outbox_held_reason_check
    check (held_reason in ('sending_off')),
  -- The sender's bookkeeping: tries so far, when to try again, its lease on
  -- a row it is sending (so two runs never send one message twice), the
  -- last error, and when it gave up or expired.
  add column attempts integer not null default 0
    constraint notification_outbox_attempts_check check (attempts >= 0),
  add column next_attempt_at timestamptz,
  add column claimed_until timestamptz,
  add column last_error text,
  add column failed_at timestamptz,
  add column expired_at timestamptz,
  add constraint notification_outbox_customer_fkey
    foreign key (tenant_id, customer_id) references platform.customers (tenant_id, id),
  add constraint notification_outbox_recipient_customer_check
    check ((recipient = 'customer') = (customer_id is not null)),
  add constraint notification_outbox_held_check
    check (held_reason is null or status = 'queued');

-- The renewal rows already queued (staging has some; live has had the
-- renewal job since 12 Nov 2026). First, for every row, whatever its shop:
-- due when it was queued, held "sending off" while queued. Then their stale
-- moments as section 4 now writes them, in the shop's default place's time
-- zone (a renewal row does not name its place): a shop with no default
-- place keeps stale_after empty (never stale) rather than failing the
-- migration (review of PR 105). So turning sending on does not send them
-- once they are old.
update platform.notification_outbox x
set due_at = x.created_at,
    held_reason = case when x.status = 'queued' then 'sending_off' end;

update platform.notification_outbox x
set stale_after = case x.kind
      when 'renewal_reminder' then
        ((x.payload ->> 'expires_at')::date + 1)::timestamp at time zone l.timezone
      when 'renewal_expired' then
        ((x.payload ->> 'expires_at')::date + 8)::timestamp at time zone l.timezone
      when 'renewal_digest' then
        (to_date(x.payload ->> 'month', 'YYYY-MM') + interval '1 month')::timestamp
          at time zone l.timezone
    end
from platform.locations l
where l.tenant_id = x.tenant_id and l.is_default;

alter table platform.notification_outbox
  alter column due_at set default now(),
  alter column due_at set not null,
  alter column held_reason set default 'sending_off';

-- The sender's question: what is queued and due, oldest first.
create index notification_outbox_due_idx on platform.notification_outbox (due_at, id)
  where status = 'queued';
-- The Dashboard's and the queue's: an order's messages (one per order per
-- due moment or alert day, Mark, 2 Dec 2026).
create index notification_outbox_order_idx
  on platform.notification_outbox (tenant_id, ((payload ->> 'order_id')))
  where kind in ('end_of_rental', 'overdue_staff', 'overdue_customer');

-- 4. Renewal reminders: due and stale ------------------------------------------------------------
-- As stage 4 left it (lost, sold and retired vehicles left out), plus when
-- each message is due and stale and the place's time zone in its facts:
--   reminder  due the day it reaches its reminder day; stale once the
--             renewal has expired (an "expired" message takes over);
--   expired   due the day after expiry; stale 7 days later;
--   digest    due the shop's digest day; stale at the month's end.
-- Days are the place's calendar days, as before.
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

  insert into platform.notification_outbox (
    tenant_id, kind, dedupe_key, payload, due_at, stale_after)
  select n.tenant_id, 'renewal_reminder', 'renewal:' || n.id || ':' || d.days,
    jsonb_build_object('renewal_id', n.id, 'unit_id', n.unit_id, 'plate', n.plate,
      'renewal_kind', n.kind, 'expires_at', n.expires_at, 'days_before', d.days,
      'timezone', n.timezone),
    (n.expires_at - d.days)::timestamp at time zone n.timezone,
    (n.expires_at + 1)::timestamp at time zone n.timezone
  from renewal_now n
  cross join lateral (
    select min(x) as days from unnest(n.renewal_reminder_days) x where n.expires_at - x <= n.today
  ) d
  where d.days is not null and n.expires_at >= n.today
  on conflict (tenant_id, dedupe_key) do nothing;
  get diagnostics v_rows = row_count;
  v_added := v_added + v_rows;

  insert into platform.notification_outbox (
    tenant_id, kind, dedupe_key, payload, due_at, stale_after)
  select n.tenant_id, 'renewal_expired', 'renewal:' || n.id || ':expired',
    jsonb_build_object('renewal_id', n.id, 'unit_id', n.unit_id, 'plate', n.plate,
      'renewal_kind', n.kind, 'expires_at', n.expires_at, 'timezone', n.timezone),
    (n.expires_at + 1)::timestamp at time zone n.timezone,
    (n.expires_at + 8)::timestamp at time zone n.timezone
  from renewal_now n
  where n.expires_at < n.today
  on conflict (tenant_id, dedupe_key) do nothing;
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

  drop table renewal_now;
  return v_added;
end;
$$;

-- 5. The order settings ---------------------------------------------------------------------------

-- Whether a JSON value is a whole number in [p_min, p_max].
create function platform_private.json_whole_between(p_value jsonb, p_min integer, p_max integer)
returns boolean
language sql
immutable
set search_path = ''
as $function$
  -- The cast only once the value is known to be a number (case, not and:
  -- SQL does not promise to evaluate and's left side first).
  select case when jsonb_typeof(p_value) = 'number' then
      (p_value #>> '{}')::numeric = trunc((p_value #>> '{}')::numeric)
      and (p_value #>> '{}')::numeric between p_min and p_max
    else false end;
$function$;

revoke all on function platform_private.json_whole_between(jsonb, integer, integer)
  from public, anon;

-- A JSON array of whole days (1 to 365, at most 10) as a sorted list without
-- repeats, or null when it is anything else.
create function platform_private.json_day_list(p_value jsonb)
returns integer[]
language sql
immutable
set search_path = ''
as $function$
  -- A key that was not sent (null) is null, never an empty list: the
  -- writer keeps the stored value then.
  select case
    when p_value is null or jsonb_typeof(p_value) <> 'array'
      or jsonb_array_length(p_value) > 10 then null
    when exists (
      select 1 from jsonb_array_elements(p_value) e
      where not platform_private.json_whole_between(e, 1, 365)
    ) then null
    else array(
      select distinct (e #>> '{}')::numeric::integer d from jsonb_array_elements(p_value) e order by d)
  end;
$function$;

revoke all on function platform_private.json_day_list(jsonb) from public, anon;

-- A JSON array of distinct choices from p_allowed (1 or more), or null.
create function platform_private.json_choice_list(p_value jsonb, p_allowed text[])
returns text[]
language sql
immutable
set search_path = ''
as $function$
  select case
    when p_value is null or jsonb_typeof(p_value) <> 'array'
      or jsonb_array_length(p_value) = 0 then null
    when exists (
      select 1 from jsonb_array_elements(p_value) e
      where jsonb_typeof(e) <> 'string' or not (e #>> '{}') = any (p_allowed)
    ) then null
    when (select count(distinct e #>> '{}') from jsonb_array_elements(p_value) e)
      <> jsonb_array_length(p_value) then null
    -- Kept in the order of p_allowed, so a list reads the same however it came.
    else array(
      select a from unnest(p_allowed) with ordinality u(a, i)
      where a in (select e #>> '{}' from jsonb_array_elements(p_value) e)
      order by i)
  end;
$function$;

revoke all on function platform_private.json_choice_list(jsonb, text[]) from public, anon;

-- save_order_settings(tenant, settings): Settings › Orders (plan §9, §3.6,
-- §9.1, products-redesign §9.19). Owner and manager only (booking_roles'
-- order_settings action, §3.9: "Archive, unarchive; Settings › Orders and
-- staff permissions"); staff never, whatever their permissions; the server
-- has no grant (a setting is a person's change, audited with their id).
-- Any subset of these keys (a whole number may be written 7 or 7.0, JSON
-- has one kind of number; 7.5 is invalid_setting; review of PR 105):
--   time_step_minutes          1, 5, 10, 15, 30 or 60 (§9.1)
--   late_return_grace_minutes  0 to 1440 (decision 21, §6.3)
--   overdue_alert_days         staff alerts, whole days 1 to 365, at most 10
--   overdue_customer_days      customer reminders, the same; [] is off
--   end_of_rental_email        true or false
--   archive_after_days         1 to 365 (decision 12)
--   swap_options, swap_default, swap_keep_discount,
--   leftover_options, leftover_default    (pricing_settings, stage 6)
-- The time step is the step of the date-and-time pickers only: no stored
-- time is held to it (create_order and the edits take any minute), so a
-- change leaves every booking as it is (§14, stage 8).
-- Answers { ok: true, settings } or { ok: false, reason: 'invalid_setting',
-- setting } with nothing written. Raises 42501 for anyone else. Each change
-- is audited by the tables' own audit triggers (tenants_audit,
-- pricing_settings_audit), before and after; a key sent with the value it
-- already has writes nothing.
-- Locks: the shop's row (its update), then the shop's pricing_settings row.
create function platform.save_order_settings(p_tenant_id uuid, p_settings jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_key text;
  v_valid boolean;
  v_tenant platform.tenants;
  v_pricing record;
  v_swap_options text[];
  v_leftover_options text[];
  v_swap_default text;
  v_leftover_default text;
  v_pricing_keys constant text[] := array[
    'swap_options', 'swap_default', 'swap_keep_discount', 'leftover_options',
    'leftover_default'];
  v_swap_all constant text[] := array['remainder', 'prorated', 'no_charge', 'manual'];
  v_leftover_all constant text[] := array['credit', 'refund', 'no_charge'];
begin
  if not platform_private.has_role(
    p_tenant_id, platform_private.booking_roles('order_settings'))
  then
    raise exception 'only_owner_or_manager' using errcode = '42501';
  end if;
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_setting', 'setting', null);
  end if;

  -- Each value checked on its own first; nothing is written until all are.
  for v_key in select k from jsonb_object_keys(p_settings) k order by k loop
    v_valid := case v_key
      when 'time_step_minutes' then
        case when platform_private.json_whole_between(p_settings -> v_key, 1, 60)
          then (p_settings ->> v_key)::numeric::integer in (1, 5, 10, 15, 30, 60)
          else false end
      when 'late_return_grace_minutes' then
        platform_private.json_whole_between(p_settings -> v_key, 0, 1440)
      when 'overdue_alert_days' then
        platform_private.json_day_list(p_settings -> v_key) is not null
      when 'overdue_customer_days' then
        platform_private.json_day_list(p_settings -> v_key) is not null
      when 'end_of_rental_email' then jsonb_typeof(p_settings -> v_key) = 'boolean'
      when 'archive_after_days' then
        platform_private.json_whole_between(p_settings -> v_key, 1, 365)
      when 'swap_options' then
        platform_private.json_choice_list(p_settings -> v_key, v_swap_all) is not null
      when 'swap_default' then
        jsonb_typeof(p_settings -> v_key) = 'string'
        and (p_settings ->> v_key) = any (v_swap_all)
      when 'swap_keep_discount' then jsonb_typeof(p_settings -> v_key) = 'boolean'
      when 'leftover_options' then
        platform_private.json_choice_list(p_settings -> v_key, v_leftover_all) is not null
      when 'leftover_default' then
        jsonb_typeof(p_settings -> v_key) = 'string'
        and (p_settings ->> v_key) = any (v_leftover_all)
      else false
    end;
    if not v_valid then
      return jsonb_build_object('ok', false, 'reason', 'invalid_setting', 'setting', v_key);
    end if;
  end loop;

  -- The shop's row first (lock order above).
  select * into v_tenant from platform.tenants t where t.id = p_tenant_id for no key update;

  -- The pricing settings: what is sent over what is stored (or the defaults
  -- of a shop that has no row yet), then the defaults checked against their
  -- lists together, so a list and its default can change in one call.
  if p_settings ?| v_pricing_keys then
    select s.swap_options, s.swap_default, s.swap_keep_discount, s.leftover_options,
      s.leftover_default
    into v_pricing
    from platform.pricing_settings s
    where s.tenant_id = p_tenant_id
    for no key update;
    v_swap_options := coalesce(
      platform_private.json_choice_list(p_settings -> 'swap_options', v_swap_all),
      v_pricing.swap_options, v_swap_all);
    v_swap_default := coalesce(p_settings ->> 'swap_default', v_pricing.swap_default, 'remainder');
    v_leftover_options := coalesce(
      platform_private.json_choice_list(p_settings -> 'leftover_options', v_leftover_all),
      v_pricing.leftover_options, v_leftover_all);
    v_leftover_default := coalesce(
      p_settings ->> 'leftover_default', v_pricing.leftover_default, 'credit');
    if not v_swap_default = any (v_swap_options) then
      return jsonb_build_object('ok', false, 'reason', 'invalid_setting',
        'setting', case when p_settings ? 'swap_default' then 'swap_default' else 'swap_options' end);
    end if;
    if not v_leftover_default = any (v_leftover_options) then
      return jsonb_build_object('ok', false, 'reason', 'invalid_setting',
        'setting', case when p_settings ? 'leftover_default' then 'leftover_default'
          else 'leftover_options' end);
    end if;
  end if;

  update platform.tenants t
  set time_step_minutes = coalesce((p_settings ->> 'time_step_minutes')::numeric::integer,
        t.time_step_minutes),
      late_return_grace_minutes = coalesce(
        (p_settings ->> 'late_return_grace_minutes')::numeric::integer, t.late_return_grace_minutes),
      overdue_alert_days = coalesce(
        platform_private.json_day_list(p_settings -> 'overdue_alert_days'), t.overdue_alert_days),
      overdue_customer_days = coalesce(
        platform_private.json_day_list(p_settings -> 'overdue_customer_days'),
        t.overdue_customer_days),
      end_of_rental_email = coalesce((p_settings ->> 'end_of_rental_email')::boolean,
        t.end_of_rental_email),
      archive_after_days = coalesce((p_settings ->> 'archive_after_days')::numeric::integer,
        t.archive_after_days)
  where t.id = p_tenant_id
    and (t.time_step_minutes, t.late_return_grace_minutes, t.overdue_alert_days,
      t.overdue_customer_days, t.end_of_rental_email, t.archive_after_days)
    is distinct from (
      coalesce((p_settings ->> 'time_step_minutes')::numeric::integer, t.time_step_minutes),
      coalesce((p_settings ->> 'late_return_grace_minutes')::numeric::integer,
        t.late_return_grace_minutes),
      coalesce(platform_private.json_day_list(p_settings -> 'overdue_alert_days'),
        t.overdue_alert_days),
      coalesce(platform_private.json_day_list(p_settings -> 'overdue_customer_days'),
        t.overdue_customer_days),
      coalesce((p_settings ->> 'end_of_rental_email')::boolean, t.end_of_rental_email),
      coalesce((p_settings ->> 'archive_after_days')::numeric::integer, t.archive_after_days));

  if p_settings ?| v_pricing_keys then
    insert into platform.pricing_settings as s (
      tenant_id, currency, swap_options, swap_default, swap_keep_discount,
      leftover_options, leftover_default)
    values (p_tenant_id, v_tenant.currency, v_swap_options, v_swap_default,
      coalesce((p_settings ->> 'swap_keep_discount')::boolean, v_pricing.swap_keep_discount, true),
      v_leftover_options, v_leftover_default)
    on conflict (tenant_id) do update
    set swap_options = excluded.swap_options,
        swap_default = excluded.swap_default,
        swap_keep_discount = excluded.swap_keep_discount,
        leftover_options = excluded.leftover_options,
        leftover_default = excluded.leftover_default
    where (s.swap_options, s.swap_default, s.swap_keep_discount, s.leftover_options,
        s.leftover_default)
      is distinct from (excluded.swap_options, excluded.swap_default,
        excluded.swap_keep_discount, excluded.leftover_options, excluded.leftover_default);
  end if;

  return jsonb_build_object('ok', true, 'settings', platform_private.order_settings(p_tenant_id));
end;
$function$;

revoke all on function platform.save_order_settings(uuid, jsonb) from public, anon, service_role;
grant execute on function platform.save_order_settings(uuid, jsonb) to authenticated;
alter function platform.save_order_settings(uuid, jsonb) set lock_timeout = '6s';

-- The shop's order settings as save_order_settings() takes them (a shop with
-- no pricing_settings row has the column defaults).
create function platform_private.order_settings(p_tenant_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  select jsonb_build_object(
    'time_step_minutes', t.time_step_minutes,
    'late_return_grace_minutes', t.late_return_grace_minutes,
    'overdue_alert_days', to_jsonb(t.overdue_alert_days),
    'overdue_customer_days', to_jsonb(t.overdue_customer_days),
    'end_of_rental_email', t.end_of_rental_email,
    'archive_after_days', t.archive_after_days,
    'swap_options', to_jsonb(coalesce(s.swap_options,
      array['remainder', 'prorated', 'no_charge', 'manual'])),
    'swap_default', coalesce(s.swap_default, 'remainder'),
    'swap_keep_discount', coalesce(s.swap_keep_discount, true),
    'leftover_options', to_jsonb(coalesce(s.leftover_options,
      array['credit', 'refund', 'no_charge'])),
    'leftover_default', coalesce(s.leftover_default, 'credit'))
  from platform.tenants t
  left join platform.pricing_settings s on s.tenant_id = t.id
  where t.id = p_tenant_id;
$function$;

revoke all on function platform_private.order_settings(uuid) from public, anon, authenticated;

-- 6. The jobs -------------------------------------------------------------------------------------

-- A moment plus whole calendar days in a time zone: the same wall-clock time
-- that many days later, so a day is 23 or 25 hours across a daylight-saving
-- change (overdue days, archive days).
create function platform_private.plus_local_days(p_at timestamptz, p_days integer, p_timezone text)
returns timestamptz
language sql
stable
set search_path = ''
as $function$
  select ((p_at at time zone p_timezone) + make_interval(days => p_days)) at time zone p_timezone;
$function$;

revoke all on function platform_private.plus_local_days(timestamptz, integer, text)
  from public, anon;

-- How many whole calendar days have been reached from p_from by p_to in a
-- time zone: the largest d with plus_local_days(p_from, d) <= p_to, 0 when
-- none. The one rule for "days late" (the Dashboard) and for which alert day
-- is reached (the queue), so the two never disagree, also in the hour
-- around a clock change, where a wall-clock subtraction alone would say a
-- day had passed before plus_local_days() reaches it (re-check of PR 105).
-- Worked out directly: the wall-clock difference, then corrected by one
-- either way against plus_local_days() itself.
create function platform_private.days_reached(
  p_from timestamptz,
  p_to timestamptz,
  p_timezone text
)
returns integer
language sql
stable
set search_path = ''
as $function$
  select case
    when p_to < p_from then 0
    when platform_private.plus_local_days(p_from, g.d + 1, p_timezone) <= p_to then g.d + 1
    when g.d > 0 and platform_private.plus_local_days(p_from, g.d, p_timezone) > p_to then g.d - 1
    else g.d
  end
  from (
    select greatest(0, extract(day from
      (p_to at time zone p_timezone) - (p_from at time zone p_timezone)))::integer as d
  ) g;
$function$;

revoke all on function platform_private.days_reached(timestamptz, timestamptz, text)
  from public, anon;

-- The latest of p_days reached by p_days_reached, or null.
create function platform_private.latest_alert_day(p_days integer[], p_days_reached integer)
returns integer
language sql
immutable
set search_path = ''
as $function$
  select max(x) from unnest(p_days) x where x <= p_days_reached;
$function$;

revoke all on function platform_private.latest_alert_day(integer[], integer) from public, anon;

-- The rentals that are out at p_now and whose booked end has passed: what
-- queue_due_messages() and overdue_alerts() look at. One row per rental
-- (a vehicle or a gear line; an extra goes with its vehicle and is left
-- out), from its live `out` reservation (the place, its time zone, the
-- product and unit as they are now). overdue_at is the end plus the shop's
-- grace (§6.3, decision 21): a rental is late from then. (Stage 7's
-- today_board() and order_list() flag a return late at its end itself, at
-- once (SPEC); alerts wait for the grace.)
create function platform_private.rentals_past_end(p_now timestamptz, p_tenant_id uuid default null)
returns table (
  tenant_id uuid,
  order_id uuid,
  order_number bigint,
  customer_id uuid,
  rental_id uuid,
  product_name text,
  plate text,
  ends_at timestamptz,
  overdue_at timestamptz,
  location_id uuid,
  timezone text
)
language sql
stable
security definer
set search_path = ''
as $function$
  select distinct on (n.id)
    n.tenant_id, n.order_id, o.number, o.customer_id, n.id, p.name,
    (select u.plate from platform.unit_blocks b join platform.units u on u.id = b.unit_id
     where b.reservation_id = r.id order by u.plate limit 1),
    n.ends_at,
    n.ends_at + make_interval(mins => t.late_return_grace_minutes),
    r.location_id,
    l.timezone
  from platform.rentals n
  join platform.orders o on o.id = n.order_id and o.tenant_id = n.tenant_id
  join platform.reservations r
    on r.tenant_id = n.tenant_id and r.rental_id = n.id and r.state = 'out'
  join platform.locations l on l.id = r.location_id
  join platform.products p on p.id = r.product_id
  join platform.tenants t on t.id = n.tenant_id
  where o.status = 'booked'
    and n.status = 'booked'
    and n.parent_rental_id is null
    and n.ends_at <= p_now
    and (p_tenant_id is null or n.tenant_id = p_tenant_id)
  order by n.id, r.created_at desc, r.id;
$function$;

revoke all on function platform_private.rentals_past_end(timestamptz, uuid)
  from public, anon, authenticated;

-- The facts of an order's message (end of rental, overdue): the order, its
-- place and that place's time zone, the booked end the message is about and
-- when lateness began, the alert day, and the rentals it is about (each with
-- its own end). Facts, never words: the sender words them.
create function platform_private.order_message_facts(
  p_order_id uuid,
  p_order_number bigint,
  p_location_id uuid,
  p_ends_at timestamptz,
  p_overdue_at timestamptz,
  p_timezone text,
  p_days integer,
  p_rentals jsonb
)
returns jsonb
language sql
immutable
set search_path = ''
as $function$
  select jsonb_strip_nulls(jsonb_build_object(
    'order_id', p_order_id, 'order_number', p_order_number, 'location_id', p_location_id,
    'ends_at', platform_private.json_time_text(p_ends_at),
    'overdue_at', platform_private.json_time_text(p_overdue_at),
    'timezone', p_timezone, 'days_overdue', p_days, 'rentals', p_rentals));
$function$;

revoke all on function platform_private.order_message_facts(
  uuid, bigint, uuid, timestamptz, timestamptz, text, integer, jsonb) from public, anon;

-- One rental in an order's message.
create function platform_private.rental_fact(
  p_rental_id uuid,
  p_product_name text,
  p_plate text,
  p_ends_at timestamptz
)
returns jsonb
language sql
immutable
set search_path = ''
as $function$
  select jsonb_strip_nulls(jsonb_build_object(
    'rental_id', p_rental_id, 'product_name', p_product_name, 'plate', p_plate,
    'ends_at', platform_private.json_time_text(p_ends_at)));
$function$;

revoke all on function platform_private.rental_fact(uuid, text, text, timestamptz)
  from public, anon;

-- queue_due_messages(): the outbox rows that are due at p_now, for every
-- shop (plan §3.6). Inserts outbox rows only; each row once (its dedupe key),
-- so a second run writes nothing new. **One message per order, place and
-- booked end** (Mark, 2 Dec 2026): bikes of one order due back together at
-- one place share one message, which lists them; each place's message is
-- worded in that place's time zone. Extras go with their vehicle and are
-- never listed, and a rental no longer out is not listed
-- (rentals_past_end()):
--   end_of_rental     to the customer, when the booked end passes and the
--                     rentals are still out (shop setting end_of_rental_email;
--                     the customer needs an email address). Due at the end;
--                     stale a day later, and not queued at all once stale.
--   overdue_staff     to the shop, on each of overdue_alert_days, counted
--                     from the end plus the grace in the place's own calendar
--                     days (days_reached(): daylight saving included). A run
--                     that finds several days reached at once (the job was
--                     down) queues only the latest, as the renewal reminders
--                     do. Due when that day was reached; stale a day later.
--   overdue_customer  the same on overdue_customer_days, to the customer.
-- Every key names the order, the place and the booked end (and the alert
-- day): bikes due back at different times each get every alert, and an
-- extension that moves the end starts a new series (Mark, 2 Dec 2026,
-- re-check of PR 105: no alert is lost).
-- Returns how many of each it added, or { ran: false } when another run
-- holds the job lock (one runner, plan §3.6). p_tenant_id: one shop only (a
-- by-hand run, the tests); the schedule runs every shop.
create function platform_private.queue_due_messages(
  p_now timestamptz default now(),
  p_tenant_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_end int;
  v_staff int;
  v_customer int;
begin
  -- One runner: the job's own lock (class 1a10), asked for without waiting.
  -- A second run answers at once and writes nothing.
  if not pg_try_advisory_xact_lock(x'1a10'::int, 1) then
    return jsonb_build_object('ran', false, 'reason', 'running');
  end if;

  -- Every rental out past its booked end, with its shop's switch, whether
  -- the customer has an address, and, for each of the two alert lists, its
  -- latest day reached and when it was reached.
  create temporary table due_rentals on commit drop as
  select d.*, t.end_of_rental_email,
    c.email is not null and c.archived_at is null as customer_has_email,
    s.day as staff_day,
    platform_private.plus_local_days(d.overdue_at, s.day, d.timezone) as staff_reached,
    k.day as customer_day,
    platform_private.plus_local_days(d.overdue_at, k.day, d.timezone) as customer_reached
  from platform_private.rentals_past_end(p_now, p_tenant_id) d
  join platform.tenants t on t.id = d.tenant_id
  left join platform.customers c on c.id = d.customer_id
  cross join lateral (
    select platform_private.days_reached(d.overdue_at, p_now, d.timezone) as days
  ) r
  cross join lateral (
    select platform_private.latest_alert_day(t.overdue_alert_days, r.days) as day
  ) s
  cross join lateral (
    select platform_private.latest_alert_day(t.overdue_customer_days, r.days) as day
  ) k;

  -- End of rental: one per order, place and booked end.
  insert into platform.notification_outbox (
    tenant_id, kind, channel, recipient, customer_id, dedupe_key, payload, due_at, stale_after)
  select d.tenant_id, 'end_of_rental', 'email', 'customer', d.customer_id,
    'end_of_rental:' || d.order_id || ':' || d.location_id || ':'
      || platform_private.json_time_text(d.ends_at),
    platform_private.order_message_facts(d.order_id, d.order_number, d.location_id, d.ends_at,
      null, d.timezone, null,
      jsonb_agg(platform_private.rental_fact(d.rental_id, d.product_name, d.plate, d.ends_at)
        order by d.product_name, d.plate, d.rental_id)),
    d.ends_at, d.ends_at + interval '1 day'
  from due_rentals d
  where d.end_of_rental_email and d.customer_has_email
    and d.ends_at + interval '1 day' > p_now
  group by d.tenant_id, d.order_id, d.order_number, d.customer_id, d.location_id, d.timezone,
    d.ends_at
  order by d.tenant_id, d.order_id, d.location_id, d.ends_at
  on conflict (tenant_id, dedupe_key) do nothing;
  get diagnostics v_end = row_count;

  -- Overdue, to the shop: one per order, place, booked end and alert day.
  insert into platform.notification_outbox (
    tenant_id, kind, channel, recipient, dedupe_key, payload, due_at, stale_after)
  select d.tenant_id, 'overdue_staff', 'email', 'shop',
    'overdue_staff:' || d.order_id || ':' || d.location_id || ':'
      || platform_private.json_time_text(d.ends_at) || ':' || d.staff_day,
    platform_private.order_message_facts(d.order_id, d.order_number, d.location_id, d.ends_at,
      d.overdue_at, d.timezone, d.staff_day,
      jsonb_agg(platform_private.rental_fact(d.rental_id, d.product_name, d.plate, d.ends_at)
        order by d.product_name, d.plate, d.rental_id)),
    d.staff_reached, d.staff_reached + interval '1 day'
  from due_rentals d
  where d.staff_day is not null
  group by d.tenant_id, d.order_id, d.order_number, d.location_id, d.timezone, d.ends_at,
    d.overdue_at, d.staff_day, d.staff_reached
  order by d.tenant_id, d.order_id, d.location_id, d.ends_at, d.staff_day
  on conflict (tenant_id, dedupe_key) do nothing;
  get diagnostics v_staff = row_count;

  -- Overdue, to the customer: the same, with an address.
  insert into platform.notification_outbox (
    tenant_id, kind, channel, recipient, customer_id, dedupe_key, payload, due_at, stale_after)
  select d.tenant_id, 'overdue_customer', 'email', 'customer', d.customer_id,
    'overdue_customer:' || d.order_id || ':' || d.location_id || ':'
      || platform_private.json_time_text(d.ends_at) || ':' || d.customer_day,
    platform_private.order_message_facts(d.order_id, d.order_number, d.location_id, d.ends_at,
      d.overdue_at, d.timezone, d.customer_day,
      jsonb_agg(platform_private.rental_fact(d.rental_id, d.product_name, d.plate, d.ends_at)
        order by d.product_name, d.plate, d.rental_id)),
    d.customer_reached, d.customer_reached + interval '1 day'
  from due_rentals d
  where d.customer_day is not null and d.customer_has_email
  group by d.tenant_id, d.order_id, d.order_number, d.customer_id, d.location_id, d.timezone,
    d.ends_at, d.overdue_at, d.customer_day, d.customer_reached
  order by d.tenant_id, d.order_id, d.location_id, d.ends_at, d.customer_day
  on conflict (tenant_id, dedupe_key) do nothing;
  get diagnostics v_customer = row_count;

  drop table due_rentals;
  return jsonb_build_object('ran', true, 'end_of_rental', v_end, 'overdue_staff', v_staff,
    'overdue_customer', v_customer);
end;
$function$;

revoke all on function platform_private.queue_due_messages(timestamptz, uuid)
  from public, anon, authenticated, service_role;
alter function platform_private.queue_due_messages(timestamptz, uuid) set lock_timeout = '6s';

-- close_expired_holds_on_orders(): the orders still `new` whose hold has run
-- out by the clock and whose held reservations the sweep has already
-- expired (M4, plan §3.6). Each is settled as every order function settles
-- it (decision 5): a staff order becomes a draft, an online one is
-- canceled as `expired` with its charges voided (Mark, 1 Dec 2026). The
-- order's row is taken `skip locked`: an order some call is working on is
-- left for that call (which settles it itself) or for the next run. No
-- advisory lock, no reservation, no block: an order that still has a held
-- reservation waits for the sweep (`waiting`). p_limit orders a run;
-- p_tenant_id one shop only (by hand, the tests). An order that raises an
-- error is undone on its own (its subtransaction), counted `failed` and
-- named in a warning, and the run goes on to the next order (review of PR
-- 105): one broken order never holds up every other shop's.
-- Answers { closed, skipped, waiting, failed }.
create function platform_private.close_expired_holds_on_orders(
  p_limit integer default 500,
  p_tenant_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_order record;
  v_closed int := 0;
  v_skipped int := 0;
  v_waiting int := 0;
  v_failed int := 0;
begin
  for v_order in
    select o.id, o.tenant_id
    from platform.orders o
    where o.status = 'new' and o.hold_expires_at <= clock_timestamp()
      and (p_tenant_id is null or o.tenant_id = p_tenant_id)
      and not exists (
        select 1 from platform.reservations r
        where r.tenant_id = o.tenant_id and r.booking_id = o.id and r.state = 'held')
    order by o.id
    limit p_limit
  loop
    begin
      -- Class 3.1, first and only lock this job asks for itself. Busy: skip.
      perform 1 from platform.orders o
      where o.id = v_order.id and o.tenant_id = v_order.tenant_id and o.status = 'new'
      for no key update skip locked;
      if not found then
        -- Locked by a call that settles it itself, or settled already.
        v_skipped := v_skipped + 1;
        continue;
      end if;
      -- Read again under the row. Nothing makes a reservation held without
      -- this row (hold_order takes it), so what is read here stays true.
      if exists (
        select 1 from platform.reservations r
        where r.tenant_id = v_order.tenant_id and r.booking_id = v_order.id
          and r.state = 'held'
      ) then
        v_waiting := v_waiting + 1;
        continue;
      end if;
      -- Judged by the clock with the row held, as the order functions do.
      if platform_private.settle_order_hold(v_order.tenant_id, v_order.id, clock_timestamp()) then
        v_closed := v_closed + 1;
      else
        v_skipped := v_skipped + 1;
      end if;
    exception
      when lock_not_available or deadlock_detected then
        -- This order's work is undone (its subtransaction); the next run
        -- tries again.
        v_skipped := v_skipped + 1;
      when others then
        -- Undone too, and said: the run carries on with the next order.
        -- (A cancel of the whole statement, 57014, is not caught here.)
        v_failed := v_failed + 1;
        raise warning 'close_expired_holds_on_orders: order % failed: % (%)',
          v_order.id, sqlerrm, sqlstate;
    end;
  end loop;
  return jsonb_build_object('closed', v_closed, 'skipped', v_skipped, 'waiting', v_waiting,
    'failed', v_failed);
end;
$function$;

revoke all on function platform_private.close_expired_holds_on_orders(integer, uuid)
  from public, anon, authenticated, service_role;
alter function platform_private.close_expired_holds_on_orders(integer, uuid) set lock_timeout = '6s';

-- When an order was last unarchived (by hand, or by a provider payment that
-- unarchives it, stage 3): the archive job counts its days from the later of
-- this and the last return, so an order staff unarchive is not archived
-- again by the next hourly run (Mark, 2 Dec 2026). Kept by a trigger, so
-- every path that moves an order out of `archived` records it.
alter table platform.orders add column unarchived_at timestamptz;

create function platform_private.orders_unarchived_at()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  if old.status = 'archived' and new.status <> 'archived' then
    new.unarchived_at := clock_timestamp();
  end if;
  return new;
end;
$function$;

revoke all on function platform_private.orders_unarchived_at() from public, anon;

create trigger orders_unarchived_at
before update of status on platform.orders
for each row execute function platform_private.orders_unarchived_at();

-- When an order was last given back: its rentals' recorded returns and, for
-- items for sale, their hand-over. Null when nothing was.
create function platform_private.order_returned_at(p_tenant_id uuid, p_order_id uuid)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $function$
  select greatest(
    (select max(n.returned_at) from platform.rentals n
     where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'),
    (select max(m.created_at) from platform.stock_movements m
     join platform.order_lines l on l.id = m.order_line_id
     where l.tenant_id = p_tenant_id and l.order_id = p_order_id and m.kind = 'sold'));
$function$;

revoke all on function platform_private.order_returned_at(uuid, uuid)
  from public, anon, authenticated;

-- Whether an order is due for the archive job at p_now: booked, everything
-- back, and archive_after_days of the shop's calendar (its default place's
-- time zone) past the later of its last return and its last unarchive (Mark,
-- 2 Dec 2026). The money rules are archive_core()'s (and archive_settled()).
create function platform_private.archive_due(p_tenant_id uuid, p_order_id uuid, p_now timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select coalesce((
    select platform_private.plus_local_days(
        greatest(platform_private.order_returned_at(p_tenant_id, p_order_id), o.unarchived_at),
        t.archive_after_days, l.timezone) <= p_now
    from platform.tenants t
    join platform.locations l on l.tenant_id = t.id and l.is_default
    join platform.orders o on o.id = p_order_id and o.tenant_id = t.id
    where t.id = p_tenant_id), false)
    and platform_private.order_state(p_tenant_id, p_order_id) = 'returned';
$function$;

revoke all on function platform_private.archive_due(uuid, uuid, timestamptz)
  from public, anon, authenticated;

-- Whether an order's money would let archive_core() archive it: nothing
-- open or owed, no credit, no deposit or card hold held, no open chargeback
-- (the same sums, order_money_core()). The archive job keeps every other
-- order out of its candidates, so orders it must refuse never use up a
-- run's limit (review of PR 105: three refused orders ahead of a settled
-- one starved it for ever). archive_core() still decides, under the row.
create function platform_private.archive_settled(p_tenant_id uuid, p_order_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select (m ->> 'open')::bigint = 0 and (m ->> 'balance')::bigint = 0
    and (m ->> 'credit')::bigint = 0 and (m ->> 'deposit_held')::bigint = 0
    and (m ->> 'holds_open')::bigint = 0 and not (m ->> 'open_chargeback')::boolean
  from platform_private.order_money_core(p_tenant_id, p_order_id) m;
$function$;

revoke all on function platform_private.archive_settled(uuid, uuid)
  from public, anon, authenticated;

-- archive_settled_orders(): decision 12, the 7-day job. Every booked order
-- whose last return is the shop's archive_after_days behind p_now is given
-- to archive_core(), stage 4's rule: archived when nothing is owed, no
-- credit is left, no deposit or card hold is held and no chargeback is open;
-- otherwise left as it is with archive_core()'s reason (counted in the
-- answer). Lock order (header): the order's row `skip locked` first, then,
-- under it, no live reservation, then archive_core(), whose product locks
-- are then provably none. p_tenant_id: one shop only (by hand, the tests).
-- The candidates are only orders whose money is settled (archive_settled()),
-- and p_limit counts orders archived, not orders looked at: refused orders
-- never starve the rest (review of PR 105). An order that raises an error is
-- undone on its own, counted `failed`, named in a warning, and the run goes
-- on. Answers { archived, skipped, not_ready, refused, failed }; `refused`
-- holds archive_core()'s reasons for an order whose money changed between
-- the candidates and its row.
create function platform_private.archive_settled_orders(
  p_now timestamptz default now(),
  p_limit integer default 500,
  p_tenant_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_order record;
  v_answer jsonb;
  v_archived int := 0;
  v_skipped int := 0;
  v_not_ready int := 0;
  v_refused jsonb := '{}';
  v_failed int := 0;
begin
  for v_order in
    select o.id, o.tenant_id
    from platform.orders o
    where o.status = 'booked'
      and (p_tenant_id is null or o.tenant_id = p_tenant_id)
      and platform_private.archive_due(o.tenant_id, o.id, p_now)
      and platform_private.archive_settled(o.tenant_id, o.id)
    order by o.id
  loop
    exit when v_archived >= p_limit;
    begin
      perform 1 from platform.orders o
      where o.id = v_order.id and o.tenant_id = v_order.tenant_id and o.status = 'booked'
      for no key update skip locked;
      if not found then
        v_skipped := v_skipped + 1;
        continue;
      end if;
      -- Under the row: no live reservation (so archive_core() takes no
      -- product lock after this row: header), and still due (a return time
      -- edited or reverted meanwhile is seen here).
      if exists (
        select 1 from platform.reservations r
        where r.tenant_id = v_order.tenant_id and r.booking_id = v_order.id
          and r.state in ('held', 'reserved', 'out')
      ) or not platform_private.archive_due(v_order.tenant_id, v_order.id, p_now) then
        v_not_ready := v_not_ready + 1;
        continue;
      end if;
      v_answer := platform_private.archive_core(v_order.tenant_id, v_order.id);
      if (v_answer ->> 'ok')::boolean then
        v_archived := v_archived + 1;
      else
        v_refused := jsonb_set(v_refused, array[v_answer ->> 'reason'],
          to_jsonb(coalesce((v_refused ->> (v_answer ->> 'reason'))::int, 0) + 1));
      end if;
    exception
      when lock_not_available or deadlock_detected then
        v_skipped := v_skipped + 1;
      when others then
        v_failed := v_failed + 1;
        raise warning 'archive_settled_orders: order % failed: % (%)',
          v_order.id, sqlerrm, sqlstate;
    end;
  end loop;
  return jsonb_build_object('archived', v_archived, 'skipped', v_skipped,
    'not_ready', v_not_ready, 'refused', v_refused, 'failed', v_failed);
end;
$function$;

revoke all on function platform_private.archive_settled_orders(timestamptz, integer, uuid)
  from public, anon, authenticated, service_role;
alter function platform_private.archive_settled_orders(timestamptz, integer, uuid)
  set lock_timeout = '6s';

-- The jobs by hand, for the server (service role) only, as
-- platform.queue_renewal_notifications() is.
create function platform.queue_due_messages(
  p_now timestamptz default now(),
  p_tenant_id uuid default null
)
returns jsonb
language sql
security definer
set search_path = ''
as $function$
  select platform_private.queue_due_messages(p_now, p_tenant_id);
$function$;

create function platform.close_expired_holds_on_orders(p_tenant_id uuid default null)
returns jsonb
language sql
security definer
set search_path = ''
as $function$
  select platform_private.close_expired_holds_on_orders(500, p_tenant_id);
$function$;

create function platform.archive_settled_orders(
  p_now timestamptz default now(),
  p_tenant_id uuid default null
)
returns jsonb
language sql
security definer
set search_path = ''
as $function$
  select platform_private.archive_settled_orders(p_now, 500, p_tenant_id);
$function$;

revoke all on function platform.queue_due_messages(timestamptz, uuid) from public, anon, authenticated;
grant execute on function platform.queue_due_messages(timestamptz, uuid) to service_role;
revoke all on function platform.close_expired_holds_on_orders(uuid) from public, anon, authenticated;
grant execute on function platform.close_expired_holds_on_orders(uuid) to service_role;
revoke all on function platform.archive_settled_orders(timestamptz, uuid) from public, anon, authenticated;
grant execute on function platform.archive_settled_orders(timestamptz, uuid) to service_role;
alter function platform.queue_due_messages(timestamptz, uuid) set lock_timeout = '6s';
alter function platform.close_expired_holds_on_orders(uuid) set lock_timeout = '6s';
alter function platform.archive_settled_orders(timestamptz, uuid) set lock_timeout = '6s';

-- 7. The Dashboard's overdue read -----------------------------------------------------------------

-- overdue_alerts(tenant): the shop's rentals that are late now (out past
-- their end plus the grace, §6.3), for the Dashboard's Late tab (decision
-- 28: alerts go to the Dashboard in Phase 3). Everyone in the shop may read
-- it (the board is everyone's, §9): no customer and no money in it. Each
-- row: the order, the rental, what is out, the end, when it became late,
-- whole days late and the latest alert day reached, both by days_reached()
-- (the queue's own rule), and whether the staff alert for that day, about
-- this rental and this booked end, is in the outbox. Reads only.
create function platform.overdue_alerts(p_tenant_id uuid, p_now timestamptz default now())
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  if not platform_private.has_role(p_tenant_id, platform_private.booking_roles('read')) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'order_id', d.order_id, 'order_number', d.order_number, 'rental_id', d.rental_id,
        'product_name', d.product_name, 'plate', d.plate,
        'ends_at', d.ends_at, 'overdue_at', d.overdue_at, 'timezone', d.timezone,
        'days_late', r.days,
        'alert_day', a.day,
        -- The staff alert for that day about this booked end lists this
        -- rental (one message per order, place and end: Mark, 2 Dec 2026).
        'alert_queued', a.day is not null and exists (
          select 1 from platform.notification_outbox x
          where x.tenant_id = p_tenant_id and x.kind = 'overdue_staff'
            and x.payload ->> 'order_id' = d.order_id::text
            and x.payload ->> 'ends_at' = platform_private.json_time_text(d.ends_at)
            and (x.payload ->> 'days_overdue')::int = a.day
            and x.payload -> 'rentals'
              @> jsonb_build_array(jsonb_build_object('rental_id', d.rental_id))))
      order by d.overdue_at, d.rental_id)
    from platform_private.rentals_past_end(p_now, p_tenant_id) d
    join platform.tenants t on t.id = d.tenant_id
    cross join lateral (
      select platform_private.days_reached(d.overdue_at, p_now, d.timezone) as days
    ) r
    cross join lateral (
      select platform_private.latest_alert_day(t.overdue_alert_days, r.days) as day
    ) a
    where d.overdue_at < p_now), '[]'::jsonb);
end;
$function$;

revoke all on function platform.overdue_alerts(uuid, timestamptz) from public, anon;
grant execute on function platform.overdue_alerts(uuid, timestamptz) to authenticated, service_role;

-- 8. The sender's calls ---------------------------------------------------------------------------
-- The sender (apps/platform/lib/outbox) runs in the app, with the service
-- role, and only while the shop-independent switch is on (decision 28).
-- With it off it never calls these: nothing is claimed, everything stays
-- queued "sending off".

-- Whether a queued message is no longer worth sending at p_now: past its
-- stale moment, or about rentals none of which is still out (returned, or
-- back in the shop's hands some other way). A message about several keeps
-- going while any is out (it lists them as they were when it was queued).
create function platform_private.outbox_stale(p_row platform.notification_outbox, p_now timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select (p_row.stale_after is not null and p_row.stale_after <= p_now)
    or (p_row.kind in ('end_of_rental', 'overdue_staff', 'overdue_customer')
      and not exists (
        select 1
        from jsonb_array_elements(coalesce(p_row.payload -> 'rentals', '[]'::jsonb)) e
        join platform.reservations r
          on r.tenant_id = p_row.tenant_id
          and r.rental_id = (e ->> 'rental_id')::uuid
          and r.state = 'out'));
$function$;

revoke all on function platform_private.outbox_stale(platform.notification_outbox, timestamptz)
  from public, anon, authenticated;

-- claim_outbox_messages(limit, now, lease): first marks `expired` every
-- queued message that is stale (above), then claims up to p_limit queued
-- messages that are due (and due again, for a retry), oldest first, for
-- p_lease_seconds: each claim adds an attempt and clears the held reason.
-- A message another run holds the lease on, or whose row is locked, is left
-- alone. Answers the claimed messages with what the sender needs to word
-- and address them, read now: the addresses (a customer's email; for the
-- shop, its default place's email, else its owners' and managers'), the
-- language (the customer's, or the shop's locale), the shop's name and the
-- reply-to address (decision 16: a neutral sender, replies to the shop).
-- p_tenant_id limits a run to one shop (the tests; a by-hand run).
-- Locks: outbox rows only, `for update skip locked` (never waits): the stale
-- ones in id order, the due ones oldest first (due_at, id).
create function platform.claim_outbox_messages(
  p_limit integer default 50,
  p_now timestamptz default now(),
  p_lease_seconds integer default 300,
  p_tenant_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_expired int;
  v_claimed jsonb;
begin
  if p_limit is null or p_limit < 1 or p_limit > 500 or p_now is null
    or p_lease_seconds is null or p_lease_seconds < 30 or p_lease_seconds > 3600
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  with stale as (
    select x.id from platform.notification_outbox x
    where x.status = 'queued' and (x.claimed_until is null or x.claimed_until <= p_now)
      and (p_tenant_id is null or x.tenant_id = p_tenant_id)
      and platform_private.outbox_stale(x, p_now)
    order by x.id
    for update skip locked
  )
  update platform.notification_outbox x
  set status = 'expired', expired_at = p_now, held_reason = null, claimed_until = null
  from stale
  where x.id = stale.id;
  get diagnostics v_expired = row_count;

  with picked as (
    select x.id from platform.notification_outbox x
    where x.status = 'queued'
      and coalesce(x.next_attempt_at, x.due_at) <= p_now
      and (x.claimed_until is null or x.claimed_until <= p_now)
      and (p_tenant_id is null or x.tenant_id = p_tenant_id)
    order by x.due_at, x.id
    limit p_limit
    for update skip locked
  ),
  claimed as (
    update platform.notification_outbox x
    set claimed_until = p_now + make_interval(secs => p_lease_seconds),
        attempts = x.attempts + 1,
        held_reason = null
    from picked
    where x.id = picked.id
    returning x.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id, 'tenant_id', c.tenant_id, 'kind', c.kind, 'channel', c.channel,
      'recipient', c.recipient, 'attempt', c.attempts, 'due_at', c.due_at,
      'payload', c.payload, 'shop_name', t.name,
      'language', case when c.recipient = 'customer' then coalesce(cu.language, t.locale)
        else t.locale end,
      'to', case when c.recipient = 'customer' then
          case when cu.email is null then '[]'::jsonb else jsonb_build_array(cu.email::text) end
        else coalesce(
          case when l.email is null then null else jsonb_build_array(l.email) end,
          (select jsonb_agg(distinct pr.email order by pr.email)
           from platform.memberships m
           join public.profiles pr on pr.id = m.user_id
           where m.tenant_id = c.tenant_id and m.role in ('owner', 'manager')
             and pr.email is not null),
          '[]'::jsonb) end,
      'reply_to', case when c.recipient = 'customer' then l.email end)
    order by c.due_at, c.id), '[]'::jsonb)
  into v_claimed
  from claimed c
  join platform.tenants t on t.id = c.tenant_id
  left join platform.locations l on l.tenant_id = c.tenant_id and l.is_default
  left join platform.customers cu on cu.id = c.customer_id;

  return jsonb_build_object('expired', v_expired, 'messages', v_claimed);
end;
$function$;

revoke all on function platform.claim_outbox_messages(integer, timestamptz, integer, uuid)
  from public, anon, authenticated;
grant execute on function platform.claim_outbox_messages(integer, timestamptz, integer, uuid)
  to service_role;
alter function platform.claim_outbox_messages(integer, timestamptz, integer, uuid)
  set lock_timeout = '6s';

-- finish_outbox_message(id, attempt, outcome, retry_at, error): what became
-- of one claimed message. Only the claim that holds it may answer (its
-- attempt number; a lease that ran out and was claimed again has a higher
-- one): otherwise `stale_claim` and nothing is written.
--   sent    status sent, sent_at now
--   retry   still queued, tried again from p_retry_at (the sender's backoff)
--   failed  status failed (the sender gave up, or there is no address)
create function platform.finish_outbox_message(
  p_id bigint,
  p_attempt integer,
  p_outcome text,
  p_retry_at timestamptz default null,
  p_error text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if p_outcome is null or p_outcome not in ('sent', 'retry', 'failed')
    or (p_outcome = 'retry' and p_retry_at is null)
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  update platform.notification_outbox x
  set status = case p_outcome when 'retry' then 'queued' else p_outcome end,
      sent_at = case when p_outcome = 'sent' then clock_timestamp() else x.sent_at end,
      failed_at = case when p_outcome = 'failed' then clock_timestamp() else x.failed_at end,
      next_attempt_at = case when p_outcome = 'retry' then p_retry_at else x.next_attempt_at end,
      last_error = case when p_outcome = 'sent' then x.last_error else left(p_error, 500) end,
      claimed_until = null
  where x.id = p_id and x.status = 'queued' and x.attempts = p_attempt
    and x.claimed_until is not null;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'stale_claim');
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;

revoke all on function platform.finish_outbox_message(bigint, integer, text, timestamptz, text)
  from public, anon, authenticated;
grant execute on function platform.finish_outbox_message(bigint, integer, text, timestamptz, text)
  to service_role;
alter function platform.finish_outbox_message(bigint, integer, text, timestamptz, text)
  set lock_timeout = '6s';

-- 9. The schedules --------------------------------------------------------------------------------
-- The one place the jobs' run times are written. To change one, change it
-- here in a new migration and call platform_private.schedule_order_jobs()
-- again (cron.schedule() replaces a job of the same name). After the Neon
-- move the per-environment scheduling script calls the same function on
-- live only (neon-move-plan §7.3). Every job is safe when it does not run:
-- an order function settles a run-out hold itself, a late rental is flagged
-- on the Dashboard by overdue_alerts() whatever the outbox holds, and
-- archiving waits. Times (UTC):
--   queue_due_messages             every 5 minutes (an end-of-rental email
--                                  at most 5 minutes after the end)
--   close_expired_holds_on_orders  every 5 minutes, 2 minutes after
--   archive_settled_orders         hourly at :37. The plan's "nightly" for
--                                  shops in many time zones: each shop's days
--                                  are counted in its own zone, so a run an
--                                  hour suits all of them (§14, stage 8)
create function platform_private.order_job_schedules()
returns table (jobname text, schedule text, command text)
language sql
immutable
set search_path = ''
as $function$
  values
    ('platform-queue-due-messages', '*/5 * * * *',
      'select platform_private.queue_due_messages()'),
    ('platform-close-expired-holds-on-orders', '2-59/5 * * * *',
      'select platform_private.close_expired_holds_on_orders()'),
    ('platform-archive-settled-orders', '37 * * * *',
      'select platform_private.archive_settled_orders()');
$function$;

revoke all on function platform_private.order_job_schedules()
  from public, anon, authenticated, service_role;

create function platform_private.schedule_order_jobs()
returns integer
language plpgsql
set search_path = ''
as $function$
declare
  v_job record;
  v_count integer := 0;
begin
  for v_job in select * from platform_private.order_job_schedules() loop
    perform cron.schedule(v_job.jobname, v_job.schedule, v_job.command);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$function$;

revoke all on function platform_private.schedule_order_jobs()
  from public, anon, authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_available_extensions where name = 'pg_cron') then
    create extension if not exists pg_cron with schema pg_catalog;
    perform platform_private.schedule_order_jobs();
  else
    raise notice 'pg_cron is not available: the order jobs are not scheduled (each is safe when it does not run)';
  end if;
end;
$$;
