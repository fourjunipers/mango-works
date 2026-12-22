-- Cash close 2 (Free tier; docs/platform/SPEC.md › Sales history, "Daily
-- close"; Mark's decisions of 22 Dec 2026): the close itself, on the tables
-- and cash_moves() of cash close 1 (20270101001500), which are not changed.
--
--   platform.cash_close_preview(tenant, location)   owner, manager, staff.
--       What the Cash page shows. Reads only.
--   platform.close_cash(tenant, close)              owner, manager, staff.
--       Closes TODAY at the location. The only writer of cash_closes and
--       cash_close_items, but for a reopen's one change of each.
--   platform.reopen_cash_close(tenant, id, reason)  owner, manager.
--       Today's close only, and only while no later live close of the
--       location exists (not_latest): its movements are uncounted again.
--
-- MONEY. What the preview and the close work out, each the same way (the
-- tests hold the two together: a close goes through only when the six
-- figures it works out are the six the preview showed):
--   * The start line: the first instant of the business date of the
--     location's earliest close (by `at`, any status) in the time zone
--     STORED on that close. A movement is on or after it when the date of
--     its entered_at in that zone is on or after that date; no midnight is
--     worked out. With no close yet: today.
--   * What counts: every movement on or after the line, dated today or
--     earlier, that no live close has counted.
--   * cash_moves() is given a coarse bound, 00:00 UTC three days before the
--     line's date. A day starts at most 14 hours before 00:00 UTC of its
--     date, so that is always more than two days before the line; the line
--     itself is tested on the date. The 14 hours hold for named time zones
--     only (known limits, below).
--   * The carried float: the last live close's count less its cash taken
--     out. Empty when no live close exists.
--   * Already taken out: cash_removed of the LATEST reopened close since
--     the last live close (by `at`), else 0. One row, never a sum:
--     cash_removed is a total already.
--   * expected = float + cash in - cash refunds - cash paid out
--                + deposits taken - deposits given back
--     difference = counted - expected
--
-- Locks (root CLAUDE.md › Lock order, the cash close): close_cash() and
-- reopen_cash_close() each take ONE row lock that can wait, the location's
-- row, `for no key update`, first and with nothing in hand, under the
-- 6-second lock timeout (55P03; the caller answers try_again). After it
-- they write cash rows only and take key shares through foreign keys. The
-- clock is read once, after that lock. The preview takes no lock.
--
-- Known limits:
--   * An order with no rental belongs to the shop's default location. When
--     it takes cash and then gets its first rental at another location, its
--     uncounted cash moves there. If the cash was taken before that
--     location's start line, no close counts it. Only possible in a shop
--     with several locations. Example: 500 baht on 5 January, the order's
--     first rental at location A, and A's first close on 10 January.
--   * The 14 hours behind the coarse bound are true of named time zones
--     only (Asia/Bangkok), not of an offset written as a zone (+07:00),
--     which a location can still store. Refusing those comes in a PR of its
--     own, merged before any screen can close a day.
--
-- This migration creates three functions and nothing else: it takes no lock
-- on a table. Written once for Supabase and Neon: no auth.*, no extension.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

-- 1. The preview (MONEY) ------------------------------------------------------------------------
create function platform.cash_close_preview(p_tenant_id uuid, p_location_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_me uuid := (select platform_private.app_uid());
  v_zone text;
  v_currency text;
  v_today date;
  v_start_date date;
  v_start_zone text;
  v_last platform.cash_closes%rowtype;
  v_before bigint;
  v_reopened_float bigint;
  v_figures jsonb;
  v_rows jsonb;
  v_ahead jsonb;
  v_takings jsonb;
begin
  if p_tenant_id is null or p_location_id is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_me is null
    or not platform_private.has_role(p_tenant_id, platform_private.cash_roles('read'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  select l.timezone, t.currency into v_zone, v_currency
  from platform.locations l
  join platform.tenants t on t.id = l.tenant_id
  where l.tenant_id = p_tenant_id and l.id = p_location_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  v_today := platform_private.cash_business_date(clock_timestamp(), v_zone);

  -- The start line.
  select c.business_date, c.timezone into v_start_date, v_start_zone
  from platform.cash_closes c
  where c.tenant_id = p_tenant_id and c.location_id = p_location_id
  order by c.at, c.id limit 1;
  if not found then
    v_start_date := v_today;
    v_start_zone := v_zone;
  end if;

  -- The last live close, and the latest reopened one since.
  select * into v_last
  from platform.cash_closes c
  where c.tenant_id = p_tenant_id and c.location_id = p_location_id and c.status = 'closed'
  order by c.at desc, c.id desc limit 1;
  select c.cash_removed, case when v_last.id is null then c.opening_float end
    into v_before, v_reopened_float
  from platform.cash_closes c
  where c.tenant_id = p_tenant_id and c.location_id = p_location_id and c.status = 'reopened'
    and (v_last.id is null or c.at > v_last.at)
  order by c.at desc, c.id desc limit 1;
  v_before := coalesce(v_before, 0);

  -- The uncounted movements: up to today, and those dated ahead.
  with moves as materialized (
    select m.*, m.business_date > v_today as ahead,
      exists (
        select 1 from platform.cash_closes c
        where c.tenant_id = p_tenant_id and c.location_id = p_location_id
          and c.status = 'closed' and c.business_date >= m.business_date) as late,
      o.number as order_number
    from platform_private.cash_moves(
      p_tenant_id, p_location_id, true,
      (v_start_date - 3)::timestamp at time zone 'UTC') m
    left join platform.orders o on o.tenant_id = p_tenant_id and o.id = m.order_id
    where platform_private.cash_business_date(m.entered_at, v_start_zone) >= v_start_date
  ),
  shown as (
    select m.ahead, m.at, m.id, jsonb_build_object(
      'source', m.source, 'id', m.id, 'business_date', m.business_date, 'bucket', m.bucket,
      'amount', m.amount, 'at', m.at, 'order_id', m.order_id, 'order_number', m.order_number,
      'who', m.who, 'late', m.late) as entry
    from moves m
  )
  select
    (select jsonb_build_object(
      'cash_in', coalesce(sum(m.amount) filter (where m.bucket = 'cash_in'), 0),
      'cash_refunds', coalesce(-sum(m.amount) filter (where m.bucket = 'cash_refunds'), 0),
      'cash_paid_out', coalesce(-sum(m.amount) filter (where m.bucket = 'cash_paid_out'), 0),
      'deposit_cash_in',
        coalesce(sum(m.amount) filter (where m.bucket = 'deposit_cash_in'), 0),
      'deposit_cash_out',
        coalesce(-sum(m.amount) filter (where m.bucket = 'deposit_cash_out'), 0),
      'removed_before', v_before)
     from moves m where not m.ahead),
    (select coalesce(jsonb_agg(s.entry order by s.at, s.id), '[]') from shown s where not s.ahead),
    (select coalesce(jsonb_agg(s.entry order by s.at, s.id), '[]') from shown s where s.ahead)
    into v_figures, v_rows, v_ahead;

  -- For information, never in the drawer: today's payments and refunds by
  -- every other method, each as its own figure. A kept deposit is a payment
  -- with method deposit. The day comes first (a coarse range on the time,
  -- then the date itself); an order's location is looked up only for the
  -- day's orders.
  with day as materialized (
    select p.order_id, p.kind, p.method, p.amount
    from platform.payments p
    where p.tenant_id = p_tenant_id
      and p.kind in ('payment', 'refund') and p.method <> 'cash'
      and p.received_at >= (v_today - 2)::timestamp at time zone 'UTC'
      and p.received_at < (v_today + 3)::timestamp at time zone 'UTC'
      and platform_private.cash_business_date(p.received_at, v_zone) = v_today
  ),
  here as materialized (
    select o.order_id
    from (select distinct d.order_id from day d) o
    where platform_private.cash_location(p_tenant_id, o.order_id) = p_location_id
  ),
  by_method as (
    select d.method,
      coalesce(sum(d.amount) filter (where d.kind = 'payment'), 0) as received,
      coalesce(sum(d.amount) filter (where d.kind = 'refund'), 0) as refunded
    from day d
    join here h on h.order_id = d.order_id
    group by d.method
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'method', b.method, 'received', b.received, 'refunded', b.refunded)
      order by b.method), '[]')
    into v_takings
  from by_method b;

  return jsonb_build_object(
    'ok', true,
    'today', v_today,
    'timezone', v_zone,
    'currency', v_currency,
    'start_date', v_start_date,
    'last_close', case when v_last.id is not null then jsonb_build_object(
      'id', v_last.id, 'business_date', v_last.business_date, 'at', v_last.at,
      'closed_by', v_last.closed_by, 'expected_cash', v_last.expected_cash,
      'counted_cash', v_last.counted_cash, 'difference', v_last.difference,
      'cash_removed', v_last.cash_removed) end,
    'closed_today', exists (
      select 1 from platform.cash_closes c
      where c.tenant_id = p_tenant_id and c.location_id = p_location_id
        and c.status = 'closed' and c.business_date = v_today),
    'float_carried', v_last.counted_cash - v_last.cash_removed,
    -- The float to type again when every close so far was reopened: their
    -- movements count again, so what is in the drawer now is not it.
    'reopened_float', v_reopened_float,
    -- Handed back whole as close_cash()'s "seen".
    'figures', v_figures,
    'rows', v_rows,
    'dated_ahead', v_ahead,
    'other_takings', v_takings);
end;
$function$;

revoke all on function platform.cash_close_preview(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.cash_close_preview(uuid, uuid) to authenticated;

comment on function platform.cash_close_preview(uuid, uuid) is
  'What a location''s cash close would count now: the six figures close_cash() must be sent back as seen, their rows, the float to carry, and today''s takings by other methods. Reads only.';

-- 2. Close (MONEY) ------------------------------------------------------------------------------
--   p_close: { "location_id", "business_date", "opening_float",
--     "counted_cash"         what is in the drawer PLUS cash_removed_before,
--     "cash_removed"         taken out since the last live close, in total,
--     "cash_removed_before"  already taken out by a reopened close, as staff
--                            have it: what was shown, or less (with a note)
--                            when money was put back,
--     "seen": { "cash_in", "cash_refunds", "cash_paid_out",
--               "deposit_cash_in", "deposit_cash_out", "removed_before" },
--     "note", "idempotency_key" }
--   Every figure is required, 0 included. Answers { ok, reason, ... }:
--   not_allowed, idempotency_key_required, not_found, key_reused,
--   date_changed, already_closed, earlier_than_last_close, figures_changed,
--   note_needed, try_again; nothing is written by any of them.
create function platform.close_cash(p_tenant_id uuid, p_close jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_me uuid := (select platform_private.app_uid());
  v_key text;
  v_seen jsonb;
  v_location_id uuid;
  v_date date;
  v_float bigint;
  v_counted bigint;
  v_removed bigint;
  v_removed_before bigint;
  v_note text;
  v_idempotency uuid;
  v_seen_in bigint;
  v_seen_refunds bigint;
  v_seen_paid_out bigint;
  v_seen_deposit_in bigint;
  v_seen_deposit_out bigint;
  v_seen_before bigint;
  v_zone text;
  v_now timestamptz;
  v_today date;
  v_start_date date;
  v_start_zone text;
  v_last platform.cash_closes%rowtype;
  v_row platform.cash_closes%rowtype;
  v_moves jsonb;
  v_in bigint;
  v_refunds bigint;
  v_paid_out bigint;
  v_deposit_in bigint;
  v_deposit_out bigint;
  v_before bigint;
  v_expected bigint;
  v_constraint text;
begin
  -- 1. The request, by its JSON types, before any cast, read or lock.
  if p_tenant_id is null or p_close is null or jsonb_typeof(p_close) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_close) loop
    if v_key not in (
      'location_id', 'business_date', 'opening_float', 'counted_cash', 'cash_removed',
      'cash_removed_before', 'seen', 'note', 'idempotency_key')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_seen := p_close -> 'seen';
  if jsonb_typeof(v_seen) is distinct from 'object'
    or coalesce(jsonb_typeof(p_close -> 'note'), 'null') not in ('string', 'null')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_seen) loop
    if v_key not in (
      'cash_in', 'cash_refunds', 'cash_paid_out', 'deposit_cash_in', 'deposit_cash_out',
      'removed_before')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_location_id := platform_private.json_uuid(p_close, 'location_id', 'invalid_request');
  v_date := platform_private.json_day(p_close, 'business_date', 'invalid_request');
  v_float := platform_private.json_whole(p_close, 'opening_float', 'invalid_request');
  v_counted := platform_private.json_whole(p_close, 'counted_cash', 'invalid_request');
  v_removed := platform_private.json_whole(p_close, 'cash_removed', 'invalid_request');
  v_removed_before :=
    platform_private.json_whole(p_close, 'cash_removed_before', 'invalid_request');
  v_note := p_close ->> 'note';
  v_idempotency := platform_private.json_uuid(p_close, 'idempotency_key', 'invalid_request');
  v_seen_in := platform_private.json_whole(v_seen, 'cash_in', 'invalid_request');
  v_seen_refunds := platform_private.json_whole(v_seen, 'cash_refunds', 'invalid_request');
  v_seen_paid_out := platform_private.json_whole(v_seen, 'cash_paid_out', 'invalid_request');
  v_seen_deposit_in := platform_private.json_whole(v_seen, 'deposit_cash_in', 'invalid_request');
  v_seen_deposit_out :=
    platform_private.json_whole(v_seen, 'deposit_cash_out', 'invalid_request');
  v_seen_before := platform_private.json_whole(v_seen, 'removed_before', 'invalid_request');
  if v_location_id is null or v_date is null or v_float is null or v_counted is null
    or v_removed is null or v_removed_before is null
    or v_seen_in is null or v_seen_refunds is null or v_seen_paid_out is null
    or v_seen_deposit_in is null or v_seen_deposit_out is null or v_seen_before is null
    or v_removed_before > v_removed
    or v_removed > v_counted
    -- Never more than was shown: more cash taken out now goes in cash_removed.
    or v_removed_before > v_seen_before
    or char_length(v_note) > 2000
    or btrim(v_note) = ''
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  -- 2. Who.
  if v_me is null
    or not platform_private.has_role(p_tenant_id, platform_private.cash_roles('close'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if v_idempotency is null then
    return jsonb_build_object('ok', false, 'reason', 'idempotency_key_required');
  end if;

  -- 3. The one lock: the location's row, where another close, a reopen and
  -- a void of it take their turns.
  select l.timezone into v_zone
  from platform.locations l
  where l.tenant_id = p_tenant_id and l.id = v_location_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- 4. Now, read once with the lock in hand.
  v_now := clock_timestamp();
  v_today := platform_private.cash_business_date(v_now, v_zone);

  -- 5. A key seen before. Only a true resend is answered with its close: the
  -- same caller, everything typed the same, and that close still live.
  -- "seen" is not compared (the figures may have moved since). Before the
  -- date is looked at: a resend just after midnight gets its first answer.
  select * into v_row
  from platform.cash_closes c
  where c.tenant_id = p_tenant_id and c.idempotency_key = v_idempotency;
  if found then
    if v_row.status <> 'closed'
      or (v_row.closed_by, v_row.location_id, v_row.business_date, v_row.opening_float,
          v_row.counted_cash, v_row.cash_removed, v_row.cash_removed_before, v_row.note)
        is distinct from (v_me, v_location_id, v_date, v_float,
          v_counted, v_removed, v_removed_before, v_note)
    then
      return jsonb_build_object('ok', false, 'reason', 'key_reused');
    end if;
    return jsonb_build_object(
      'ok', true, 'repeat', true, 'close_id', v_row.id, 'at', v_row.at,
      'business_date', v_row.business_date, 'expected_cash', v_row.expected_cash,
      'counted_cash', v_row.counted_cash, 'difference', v_row.difference,
      'cash_removed', v_row.cash_removed);
  end if;

  -- 6. The day.
  if v_date <> v_today then
    return jsonb_build_object('ok', false, 'reason', 'date_changed', 'today', v_today);
  end if;
  select * into v_row
  from platform.cash_closes c
  where c.tenant_id = p_tenant_id and c.location_id = v_location_id and c.status = 'closed'
    and c.business_date >= v_today
  order by c.business_date limit 1;
  if found then
    -- A live close dated later: only after the location's zone was moved back.
    return jsonb_build_object(
      'ok', false,
      'reason', case when v_row.business_date = v_today
        then 'already_closed' else 'earlier_than_last_close' end,
      'close_id', v_row.id, 'business_date', v_row.business_date,
      'closed_by', v_row.closed_by, 'at', v_row.at);
  end if;

  -- 7. The start line, the last live close, and what a reopened close since
  -- had already taken out. The lock keeps the location's closes still.
  select c.business_date, c.timezone into v_start_date, v_start_zone
  from platform.cash_closes c
  where c.tenant_id = p_tenant_id and c.location_id = v_location_id
  order by c.at, c.id limit 1;
  if not found then
    v_start_date := v_today;
    v_start_zone := v_zone;
  end if;
  select * into v_last
  from platform.cash_closes c
  where c.tenant_id = p_tenant_id and c.location_id = v_location_id and c.status = 'closed'
  order by c.at desc, c.id desc limit 1;
  select c.cash_removed into v_before
  from platform.cash_closes c
  where c.tenant_id = p_tenant_id and c.location_id = v_location_id and c.status = 'reopened'
    and (v_last.id is null or c.at > v_last.at)
  order by c.at desc, c.id desc limit 1;
  v_before := coalesce(v_before, 0);

  -- 8. ONE read of the movements. The figures and the items both come from
  -- it; the ledger is not read again.
  select
    coalesce(jsonb_agg(jsonb_build_object(
      'source', m.source, 'id', m.id, 'business_date', m.business_date,
      'bucket', m.bucket, 'amount', m.amount)), '[]'),
    coalesce(sum(m.amount) filter (where m.bucket = 'cash_in'), 0),
    coalesce(-sum(m.amount) filter (where m.bucket = 'cash_refunds'), 0),
    coalesce(-sum(m.amount) filter (where m.bucket = 'cash_paid_out'), 0),
    coalesce(sum(m.amount) filter (where m.bucket = 'deposit_cash_in'), 0),
    coalesce(-sum(m.amount) filter (where m.bucket = 'deposit_cash_out'), 0)
    into v_moves, v_in, v_refunds, v_paid_out, v_deposit_in, v_deposit_out
  from platform_private.cash_moves(
    p_tenant_id, v_location_id, true,
    (v_start_date - 3)::timestamp at time zone 'UTC') m
  where platform_private.cash_business_date(m.entered_at, v_start_zone) >= v_start_date
    and m.business_date <= v_today;

  -- 9. What the caller saw, then the note.
  if v_in <> v_seen_in
    or v_refunds <> v_seen_refunds
    or v_paid_out <> v_seen_paid_out
    or v_deposit_in <> v_seen_deposit_in
    or v_deposit_out <> v_seen_deposit_out
    or v_before <> v_seen_before
  then
    return jsonb_build_object('ok', false, 'reason', 'figures_changed',
      'figures', jsonb_build_object(
        'cash_in', v_in, 'cash_refunds', v_refunds, 'cash_paid_out', v_paid_out,
        'deposit_cash_in', v_deposit_in, 'deposit_cash_out', v_deposit_out,
        'removed_before', v_before));
  end if;
  v_expected := v_float + v_in - v_refunds - v_paid_out + v_deposit_in - v_deposit_out;
  if v_note is null and (v_counted <> v_expected or v_removed_before < v_before) then
    return jsonb_build_object('ok', false, 'reason', 'note_needed',
      'expected_cash', v_expected, 'difference', v_counted - v_expected);
  end if;

  -- 10. ONE write: the close and its items, from the same variable.
  begin
    with made as (
      insert into platform.cash_closes (
        tenant_id, location_id, business_date, timezone, currency, opening_float,
        float_carried, cash_in, cash_refunds, cash_paid_out, deposit_cash_in,
        deposit_cash_out, expected_cash, counted_cash, difference, cash_removed,
        cash_removed_before, note, closed_by, at, idempotency_key)
      select p_tenant_id, v_location_id, v_today, v_zone, t.currency, v_float,
        v_last.counted_cash - v_last.cash_removed, v_in, v_refunds, v_paid_out, v_deposit_in,
        v_deposit_out, v_expected, v_counted, v_counted - v_expected, v_removed,
        v_removed_before, v_note, v_me, v_now, v_idempotency
      from platform.tenants t
      where t.id = p_tenant_id
      returning *
    ),
    items as (
      insert into platform.cash_close_items (
        tenant_id, close_id, payment_id, expense_id, business_date, bucket, amount, late)
      select p_tenant_id, made.id,
        case when m.source = 'payment' then m.id end,
        case when m.source = 'expense' then m.id end,
        m.business_date, m.bucket, m.amount,
        -- This statement does not see the close it makes: another live
        -- close of the location, dated on or after the movement.
        exists (
          select 1 from platform.cash_closes c
          where c.tenant_id = p_tenant_id and c.location_id = v_location_id
            and c.status = 'closed' and c.business_date >= m.business_date)
      from made
      cross join jsonb_to_recordset(v_moves) as m(
        source text, id uuid, business_date date, bucket text, amount bigint)
    )
    select * into v_row from made;
  exception
    when unique_violation then
      get stacked diagnostics v_constraint = constraint_name;
      -- The key, used at another location at the same moment.
      if v_constraint = 'cash_closes_idempotency_key' then
        return jsonb_build_object('ok', false, 'reason', 'key_reused');
      end if;
      -- A movement that another location's close counted at the same moment
      -- (its order got its first rental there in between).
      if v_constraint in ('cash_close_items_payment_live', 'cash_close_items_expense_live') then
        return jsonb_build_object('ok', false, 'reason', 'try_again');
      end if;
      raise;
  end;

  return jsonb_build_object(
    'ok', true, 'repeat', false, 'close_id', v_row.id, 'at', v_row.at,
    'business_date', v_row.business_date, 'expected_cash', v_row.expected_cash,
    'counted_cash', v_row.counted_cash, 'difference', v_row.difference,
    'cash_removed', v_row.cash_removed);
end;
$function$;

revoke all on function platform.close_cash(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.close_cash(uuid, jsonb) to authenticated;

comment on function platform.close_cash(uuid, jsonb) is
  'Closes a location''s cash drawer for today: counts every uncounted cash movement from the location''s start line to today, once.';

-- 3. Reopen (MONEY) -----------------------------------------------------------------------------
--   Answers { ok, reason }: not_allowed, reason_needed, not_found,
--   already_reopened, not_today, not_latest (a later live close of the
--   location exists, by when each was made); nothing is written by any of
--   them.
create function platform.reopen_cash_close(p_tenant_id uuid, p_close_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_me uuid := (select platform_private.app_uid());
  v_location_id uuid;
  v_zone text;
  v_now timestamptz;
  v_row platform.cash_closes%rowtype;
begin
  if p_tenant_id is null or p_close_id is null or char_length(p_reason) > 500 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_me is null
    or not platform_private.has_role(p_tenant_id, platform_private.cash_roles('reopen'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    return jsonb_build_object('ok', false, 'reason', 'reason_needed');
  end if;

  -- Where it is, read with no lock (a close never changes its location).
  select c.location_id into v_location_id
  from platform.cash_closes c
  where c.tenant_id = p_tenant_id and c.id = p_close_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- The one lock, then now, then the close read again under it.
  select l.timezone into v_zone
  from platform.locations l
  where l.tenant_id = p_tenant_id and l.id = v_location_id
  for no key update;
  v_now := clock_timestamp();
  select * into v_row
  from platform.cash_closes c
  where c.tenant_id = p_tenant_id and c.id = p_close_id;

  if v_row.status <> 'closed' then
    return jsonb_build_object('ok', false, 'reason', 'already_reopened');
  end if;
  if v_row.business_date <> platform_private.cash_business_date(v_now, v_zone) then
    return jsonb_build_object('ok', false, 'reason', 'not_today');
  end if;
  -- A later live close started from this one's count: freeing this one's
  -- movements would count them on top of it. Judged by when each was made,
  -- not by its date (the location's zone may have been moved and put back).
  if exists (
    select 1 from platform.cash_closes c
    where c.tenant_id = p_tenant_id and c.location_id = v_location_id
      and c.status = 'closed' and c.at > v_row.at
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_latest');
  end if;

  update platform.cash_closes c
  set status = 'reopened', reopened_at = v_now, reopened_by = v_me, reopen_reason = p_reason
  where c.id = p_close_id;
  update platform.cash_close_items i
  set live = false
  where i.tenant_id = p_tenant_id and i.close_id = p_close_id and i.live;

  return jsonb_build_object('ok', true, 'close_id', p_close_id, 'reopened_at', v_now);
end;
$function$;

revoke all on function platform.reopen_cash_close(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function platform.reopen_cash_close(uuid, uuid, text) to authenticated;

comment on function platform.reopen_cash_close(uuid, uuid, text) is
  'Reopens today''s cash close, once, with a reason: the row is kept and its movements are uncounted again. Refused as not_latest when the location has a later live close.';

-- 4. End check ----------------------------------------------------------------------------------
do $check$
declare
  v record;
  v_oid oid;
begin
  -- Each runs as its owner, with its volatility and settings pinned, and is
  -- executable by members alone (grantees besides the owner).
  for v in
    select * from (values
      ('platform.cash_close_preview(uuid,uuid)', array['search_path=""'], 's'),
      ('platform.close_cash(uuid,jsonb)', array['lock_timeout=6s', 'search_path=""'], 'v'),
      ('platform.reopen_cash_close(uuid,uuid,text)',
        array['lock_timeout=6s', 'search_path=""'], 'v')
    ) as t(name, config, volatility)
  loop
    v_oid := to_regprocedure(v.name);
    if v_oid is null or not exists (
      select from pg_proc p
      where p.oid = v_oid
        and p.prosecdef
        and p.provolatile::text = v.volatility
        and (select array_agg(c order by c) from unnest(p.proconfig) c) = v.config
        and p.proacl is not null
        and coalesce((
          select array_agg(distinct a.grantee::regrole::text order by a.grantee::regrole::text)
          from aclexplode(p.proacl) a
          where a.grantee <> p.proowner), array[]::text[]) = array['authenticated']
    ) then
      raise exception '%: missing, not pinned, or executable by someone it should not be',
        v.name;
    end if;
  end loop;
end
$check$;
