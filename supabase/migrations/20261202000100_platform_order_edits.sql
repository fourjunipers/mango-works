-- Phase 3, stage 5: order edits, add to order, coupon swap (docs/phase-3-plan.md
-- §2.3, §3.3, §5.2, §5.3, §6.3, §6.4 "Credit", §8 row 5, and the §14 items
-- given to stage 5).
--
-- Builds on 20261201000100_platform_order_status. No earlier migration is
-- touched.
--
--  1. The functions replaced here are as stage 4 left them (guard).
--  2. Columns and guards: when a rental was canceled and a charge voided
--     (restore_order() brings back exactly what the order's cancel took);
--     a charge's amounts never change after it is stored, and a credit
--     charge that was refunded or written off can't be voided (§14, review
--     of PR 88).
--  3. store_charges re-created: 'addition' and 'difference' charges; a
--     difference below 0 is a credit, its rate groups negative and adding up
--     to its total with what is not taxable; 'credit' lines (§14).
--  4. replace_charges(): the charges an edit re-prices. One with money on it
--     is kept and the caller sends a difference charge beside it
--     (chargeDifference() in @mango/core); one with none is voided. Each as
--     the caller saw it (its money included), checked again under the
--     order's row.
--  5. reserve_core re-created with a fourth action, 'add': lines added to an
--     order there is (a draft, a held order or a booked one, picked up or
--     not), through the same pick, locks and checks (M6, decision 20).
--  6. The order functions: save_order, add_to_order, change_rental_dates,
--     cancel_rental, unreserve_order, restore_order, swap_order_coupon.
--  7. cancel_order re-created: the no-show rule's pickup time is read again
--     under the order's row (§14, stage 4).
--
-- Who is calling: everything here reads the caller through
-- platform_private.app_uid() and app_role() (decision 43).
--
-- Lock order (plan §4.2, §4.3; root CLAUDE.md). Every function here takes
--   1. product-and-location advisory locks, sorted once, from the order's
--      live reservations (and, for an addition, the products it adds), then
--      reads them again (try_again when a row names another product or place,
--      or is new);
--   2. unit advisory locks of the blocks it moves, releases or adds, sorted;
--   3. rows: the order's row `for no key update`; units `for key share` in id
--      order; products and listings (an addition only, as reserve_core);
--      coupon rows `for update` in id order (both, on a coupon swap); rentals
--      in id order; reservations in id order; blocks; charges, lines,
--      redemptions.
-- A function that picks units (an addition) does so in attempts, the order's
-- row inside each attempt after its unit locks, as reserve_core always has.
-- change_rental_dates chooses its units before any lock and checks them
-- again under the locks (try_again when one was taken meanwhile).
-- Then a hold that has run out is settled (plan §3.3 step 4), by the clock,
-- with every lock held, and kept whatever the call answers. Functions that
-- need the hold (save_order, add_to_order and change_rental_dates on a held
-- order, swap_order_coupon) answer hold_expired; the others carry on.
--
-- Every function here that writes platform.order_charges holds the order's
-- row first: they are on the reviewed list of
-- apps/platform/tests/db/charge-writers.test.ts.

-- 1. The functions are as stage 4 left them ------------------------------------------------------

do $guard$
declare
  v_expected constant jsonb := jsonb_build_object(
    'platform_private.reserve_core(uuid,jsonb,jsonb,jsonb)', 'a37a2299609be7fa7e186b5f5a2a7ba2',
    'platform.cancel_order(uuid,uuid,text,text)', '54680b77c7714ff22e9fce6cd399d9d1',
    'platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean,text[])',
      '628b7309b9f957554451ecbc2d6514f3',
    'platform_private.settle_order_hold(uuid,uuid,timestamptz)', '9e342a6a770b669be29c87b49121f1e0',
    'platform_private.cancel_reservation(uuid,uuid,uuid,text,text)', '6da9aa9b8044065219fff8f1158e1dd1'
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

-- 2. Columns and guards --------------------------------------------------------------------------

-- When a rental was canceled, and when a charge was voided: written by the
-- triggers below, in the transaction's own time (now()), so everything one
-- cancel_order() took carries the order's canceled_at. restore_order() brings
-- back exactly those, and not a rental cancel_rental() took before, nor a
-- charge an edit voided.
alter table platform.rentals add column canceled_at timestamptz;
alter table platform.order_charges add column voided_at timestamptz;

create function platform_private.rentals_canceled_at()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if new.status = 'canceled' and (tg_op = 'INSERT' or old.status <> 'canceled') then
    new.canceled_at := now();
  elsif new.status <> 'canceled' then
    new.canceled_at := null;
  end if;
  return new;
end;
$function$;
revoke all on function platform_private.rentals_canceled_at() from public, anon, authenticated;

create trigger rentals_canceled_at
before insert or update of status on platform.rentals
for each row execute function platform_private.rentals_canceled_at();

-- A charge is stored once and never edited except its status (plan §3.2):
-- its amounts, kind, dates and snapshot are refused any change, for every
-- role, the owner too (§14, review of PR 88: a changed total would run no
-- credit). A credit charge (total below 0) that a refund or a write-off has
-- settled can't be voided: the void would give that allocation back and the
-- balance would rise with nothing paid (§14, review of PR 88).
create function platform_private.order_charges_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if (new.tenant_id, new.order_id, new.kind, new.currency, new.priced_at, new.due_at,
      new.total, new.tax_total, new.deposit, new.rate_groups, new.snapshot)
    is distinct from
     (old.tenant_id, old.order_id, old.kind, old.currency, old.priced_at, old.due_at,
      old.total, old.tax_total, old.deposit, old.rate_groups, old.snapshot)
  then
    raise exception 'charge_fixed' using errcode = 'P0001';
  end if;
  if new.status = 'void' and old.status <> 'void' then
    -- A refunded one: on its own, never; with the whole order's charges (a
    -- cancel, or a run-out online hold settled), yes: the marker those two
    -- set names the order (review of PR 100, fix 2). A written-off one:
    -- never (the whole-order void leaves it).
    if old.total < 0 and (
      exists (
        select 1 from platform.payment_allocations a
        where a.charge_id = old.id and a.reason = 'write_off')
      or (
        exists (
          select 1 from platform.payment_allocations a
          where a.charge_id = old.id and a.reason = 'refund')
        and coalesce(current_setting('platform.voiding_order', true), '') <> old.order_id::text)
    ) then
      raise exception 'credit_refunded' using errcode = 'P0001';
    end if;
    new.voided_at := now();
  elsif new.status <> 'void' then
    new.voided_at := null;
  end if;
  return new;
end;
$function$;
revoke all on function platform_private.order_charges_guard() from public, anon, authenticated;

create trigger order_charges_guard
before update on platform.order_charges
for each row execute function platform_private.order_charges_guard();

-- The two statements that void a whole order's charges, re-created from
-- 20261125000100 (guard above) with only the marker around that statement:
-- the run-out settlement of an online hold, and the cancel core.

create or replace function platform_private.settle_order_hold(
  p_tenant_id uuid,
  p_order_id uuid,
  p_now timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_order record;
  v_held uuid[];
  v_online boolean;
begin
  select o.status, o.hold_expires_at, o.channel into v_order
  from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id;
  if not found or v_order.status <> 'new' or v_order.hold_expires_at > p_now then
    return false;
  end if;

  perform 1 from platform.reservations r
  where r.tenant_id = p_tenant_id and r.booking_id = p_order_id and r.state = 'held'
  order by r.id
  for update;
  select coalesce(array_agg(r.id order by r.id), '{}') into v_held
  from platform.reservations r
  where r.tenant_id = p_tenant_id and r.booking_id = p_order_id and r.state = 'held';

  if cardinality(v_held) > 0 then
    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'expire', null,
      jsonb_build_object(
        'reservation_ids', to_jsonb(v_held),
        'lines', (
          select jsonb_agg(
            jsonb_build_object(
              'reservation_id', i.id,
              'unit_ids', coalesce((
                select jsonb_agg(b.unit_id order by hashtext(b.unit_id::text), b.unit_id)
                from platform.unit_blocks b
                where b.reservation_id = i.id
              ), '[]'::jsonb))
            order by i.id)
          from unnest(v_held) i(id)
        )));
    delete from platform.unit_blocks b where b.reservation_id = any (v_held);
    update platform.reservations r set state = 'expired' where r.id = any (v_held);
  end if;
  perform platform_private.release_coupon_use(p_tenant_id, p_order_id);

  v_online := v_order.channel in ('booking_page', 'marketplace', 'api');
  if v_online then
    update platform.rentals n set status = 'canceled'
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status <> 'canceled';
    -- The whole order's charges go: a credit charge a refund settled goes
    -- with them (review of PR 100, fix 2), which order_charges_guard allows
    -- only under this marker; the order's credit is then what was paid less
    -- what was refunded. A credit charge a write-off settled stays: its
    -- write-off names no payment, so voiding it would leave money out of
    -- the order on no payment and no charge (the ledger's credit could not
    -- see it). It holds nothing either way (total and write-off cancel out).
    perform set_config('platform.voiding_order', p_order_id::text, true);
    update platform.order_charges c set status = 'void'
    where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status = 'open'
      and not (c.total < 0 and exists (
        select 1 from platform.payment_allocations a
        where a.charge_id = c.id and a.reason = 'write_off'));
    perform set_config('platform.voiding_order', '', true);
    update platform.orders o
    set status = 'canceled', hold_expires_at = null, cancelled_by = 'system',
      cancel_reason = 'expired', canceled_at = p_now
    where o.id = p_order_id;
  else
    update platform.rentals n set status = 'draft'
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked';
    update platform.orders o
    set status = 'draft', hold_expires_at = null
    where o.id = p_order_id;
  end if;

  perform platform_private.audit(
    p_tenant_id, 'bookings', p_order_id::text, 'hold_expired', null,
    jsonb_build_object(
      'status', case when v_online then 'canceled' else 'draft' end,
      'hold_expires_at', v_order.hold_expires_at));
  return true;
end;
$function$;
revoke all on function platform_private.settle_order_hold(uuid, uuid, timestamptz)
  from public, anon, authenticated;

create or replace function platform_private.cancel_reservation(
  p_tenant_id uuid,
  p_order_id uuid,
  p_reservation_id uuid,
  p_cancelled_by text,
  p_cancel_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_whole boolean := p_reservation_id is null;
  v_status text;
  v_ids uuid[];
  v_product_ids uuid[];
  v_location_ids uuid[];
  v_cancelled uuid[];
  v_lines jsonb;
  v_lock_ids uuid[];
  v_lock_products uuid[];
  v_lock_locations uuid[];
begin
  if p_order_id is null
    or p_cancelled_by is null or p_cancelled_by not in ('customer', 'shop', 'system')
    or p_cancel_reason is null
    or p_cancel_reason not in ('expired', 'customer_request', 'shop_request', 'no_show', 'other')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  -- Not found, or another shop's: the same answer.
  if not exists (
    select 1 from platform.orders o where o.id = p_order_id and o.tenant_id = p_tenant_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  select coalesce(array_agg(r.id), '{}'), coalesce(array_agg(r.product_id), '{}'),
    coalesce(array_agg(r.location_id), '{}')
  into v_ids, v_product_ids, v_location_ids
  from platform.reservations r
  where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
    and (v_whole or r.id = p_reservation_id or r.parent_id = p_reservation_id);
  if not v_whole and cardinality(v_ids) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- Product locks, then unit locks, then rows. For one row too, the locks
  -- of every live reservation of the order: a hold that has run out is
  -- settled below for the whole order, each reservation under its own
  -- product's lock.
  if not v_whole then
    select v_ids || coalesce(array_agg(r.id), '{}'),
      v_product_ids || coalesce(array_agg(r.product_id), '{}'),
      v_location_ids || coalesce(array_agg(r.location_id), '{}')
    into v_lock_ids, v_lock_products, v_lock_locations
    from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_ids);
  else
    v_lock_ids := v_ids;
    v_lock_products := v_product_ids;
    v_lock_locations := v_location_ids;
  end if;
  perform platform_private.lock_products_stock(v_lock_products, v_lock_locations);
  -- The locks were chosen from what the rows named a moment ago. If a unit
  -- was moved meanwhile (move_unit) a row names another product or place
  -- now, or the order has a new row: these are not the right locks.
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and (v_whole or r.id = p_reservation_id or r.parent_id = p_reservation_id
        or r.state in ('held', 'reserved', 'out'))
      and not exists (
        select 1 from unnest(v_lock_ids, v_lock_products, v_lock_locations)
          t(id, product_id, location_id)
        where t.id = r.id and t.product_id = r.product_id and t.location_id = r.location_id
      )
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  perform platform_private.lock_units(array(
    select b.unit_id from platform.unit_blocks b where b.reservation_id = any (v_ids)
  ));

  -- The order's row, first of the rows.
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  -- The coupon's row, before the reservations: the use is given back
  -- under it.
  perform 1 from platform.coupons c
  where c.id in (
    select x.coupon_id from platform.coupon_redemptions x
    where x.tenant_id = p_tenant_id and x.booking_id = p_order_id
      and x.released_at is null
  )
  order by c.id
  for update;
  perform 1 from platform.reservations r
  where r.id = any (v_ids)
  order by r.id
  for update;

  -- A hold that has run out is settled first; the cancel carries on.
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());

  select o.status into v_status from platform.orders o where o.id = p_order_id;
  if v_status = 'archived' then
    return jsonb_build_object('ok', false, 'reason', 'not_cancellable');
  end if;
  if v_whole and v_status = 'canceled' then
    return jsonb_build_object('ok', true, 'order_id', p_order_id, 'reservation_ids', '[]'::jsonb);
  end if;
  -- Read again, under the order's row.
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and (v_whole or r.id = p_reservation_id or r.parent_id = p_reservation_id)
      and r.id <> all (v_ids)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if exists (
    select 1 from platform.reservations r
    where r.id = any (v_ids) and r.state in ('out', 'returned')
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_cancellable');
  end if;

  select coalesce(array_agg(r.id order by r.id), '{}') into v_cancelled
  from platform.reservations r
  where r.id = any (v_ids) and r.state in ('held', 'reserved');

  if cardinality(v_cancelled) > 0 then
    -- The units each row held, before its blocks go.
    select jsonb_agg(
      jsonb_build_object(
        'reservation_id', i.id,
        'unit_ids', coalesce((
          select jsonb_agg(b.unit_id order by hashtext(b.unit_id::text), b.unit_id)
          from platform.unit_blocks b
          where b.reservation_id = i.id
        ), '[]'::jsonb))
      order by i.id)
    into v_lines
    from unnest(v_cancelled) i(id);

    delete from platform.unit_blocks b
    where b.reservation_id = any (v_cancelled) and lower(b.period) >= now();
    update platform.unit_blocks b
    set period = tstzrange(lower(b.period), now(), '[)')
    where b.reservation_id = any (v_cancelled)
      and (upper_inf(b.period) or upper(b.period) > now());
    update platform.reservations r
    set state = 'cancelled', hold_expires_at = null
    where r.id = any (v_cancelled);
    -- The coupon's use is given back once nothing of the booking is left.
    perform platform_private.release_coupon_use(p_tenant_id, p_order_id);
  end if;

  if v_whole then
    update platform.rentals n set status = 'canceled'
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status <> 'canceled';
    -- The whole order's charges go: a credit charge a refund settled goes
    -- with them (review of PR 100, fix 2), which order_charges_guard allows
    -- only under this marker; the order's credit is then what was paid less
    -- what was refunded. A credit charge a write-off settled stays: its
    -- write-off names no payment, so voiding it would leave money out of
    -- the order on no payment and no charge (the ledger's credit could not
    -- see it). It holds nothing either way (total and write-off cancel out).
    perform set_config('platform.voiding_order', p_order_id::text, true);
    update platform.order_charges c set status = 'void'
    where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status = 'open'
      and not (c.total < 0 and exists (
        select 1 from platform.payment_allocations a
        where a.charge_id = c.id and a.reason = 'write_off'));
    perform set_config('platform.voiding_order', '', true);
    update platform.orders o
    set status = 'canceled', hold_expires_at = null, cancelled_by = p_cancelled_by,
      cancel_reason = p_cancel_reason, no_show = (p_cancel_reason = 'no_show'),
      canceled_at = now()
    where o.id = p_order_id;
  else
    -- A rental with nothing live left.
    update platform.rentals n set status = 'canceled'
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id
      and n.id in (select r.rental_id from platform.reservations r where r.id = any (v_cancelled))
      and not exists (
        select 1 from platform.reservations r
        where r.rental_id = n.id and r.state in ('held', 'reserved', 'out')
      );
  end if;

  if v_whole or cardinality(v_cancelled) > 0 then
    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'cancel', null,
      jsonb_build_object('reservation_ids', to_jsonb(v_cancelled), 'lines', v_lines)
      || case when v_whole then jsonb_build_object(
        'cancelled_by', p_cancelled_by, 'cancel_reason', p_cancel_reason)
        else '{}'::jsonb end);
  end if;

  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id, 'reservation_ids', to_jsonb(v_cancelled));
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform_private.cancel_reservation(uuid, uuid, uuid, text, text)
  from public, anon, authenticated;
alter function platform_private.cancel_reservation(uuid, uuid, uuid, text, text)
  set lock_timeout = '6s';

-- 3. store_charges --------------------------------------------------------------------------------
-- As stage 4 left it (guard above), with 'difference' charges (a total that
-- may be below 0: a credit, every rate group, its VAT and what is not taxable
-- of the total's sign, §14) and 'credit' lines (0 or below, only in a
-- difference). The kinds a caller accepts are still its parameter.

create or replace function platform_private.store_charges(
  p_tenant_id uuid,
  p_order_id uuid,
  p_currency text,
  p_charges jsonb,
  p_rental_ids uuid[],
  p_line_count integer,
  p_store boolean,
  p_kinds text[] default array['booking', 'period']
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_charge jsonb;
  v_line jsonb;
  v_group jsonb;
  v_key text;
  v_snapshot jsonb;
  v_kind text;
  v_priced timestamptz;
  v_due timestamptz;
  v_total bigint;
  v_tax bigint;
  v_deposit bigint;
  v_non_taxable bigint;
  v_vat bigint;
  v_net bigint;
  v_gross bigint;
  v_sum_vat bigint;
  v_sum_gross bigint;
  v_sum_line_tax bigint;
  v_sum_line_gross bigint;
  v_sum_line_deposit bigint;
  v_charge_id uuid;
  v_position integer := 0;
  v_rental bigint;
  v_line_kind text;
  v_product_id uuid;
  v_product_type text;
  v_period_start timestamptz;
  v_period_end timestamptz;
  v_quantity bigint;
  v_amount bigint;
  v_line_tax bigint;
  v_line_deposit bigint;
  v_rate bigint;
  v_bookings integer := 0;
  -- A difference charge (stage 5): its total may be below 0 (a credit), and
  -- everything in it has the total's sign.
  v_difference boolean;
  v_sign integer;
  v_i integer;
  v_j integer;
begin
  if p_charges is null or jsonb_typeof(p_charges) = 'null' then
    return;
  end if;
  if jsonb_typeof(p_charges) <> 'array' or jsonb_array_length(p_charges) > 60 then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;

  for v_i in 0..jsonb_array_length(p_charges) - 1 loop
    v_charge := p_charges -> v_i;
    if jsonb_typeof(v_charge) <> 'object' then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    for v_key in select jsonb_object_keys(v_charge) loop
      if v_key not in (
        'kind', 'priced_at', 'due_at', 'total', 'tax_total', 'deposit', 'rate_groups',
        'snapshot', 'lines'
      ) then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
    end loop;

    v_kind := v_charge ->> 'kind';
    v_priced := platform_private.json_time(v_charge, 'priced_at', 'invalid_charge');
    v_due := platform_private.json_time(v_charge, 'due_at', 'invalid_charge');
    v_difference := v_charge ->> 'kind' = 'difference';
    if v_difference then
      v_total := platform_private.json_int(v_charge, 'total', 'invalid_charge');
      v_tax := platform_private.json_int(v_charge, 'tax_total', 'invalid_charge');
    else
      v_total := platform_private.json_whole(v_charge, 'total', 'invalid_charge');
      v_tax := platform_private.json_whole(v_charge, 'tax_total', 'invalid_charge');
    end if;
    v_deposit := coalesce(platform_private.json_whole(v_charge, 'deposit', 'invalid_charge'), 0);
    v_snapshot := v_charge -> 'snapshot';
    if jsonb_typeof(v_charge -> 'kind') is distinct from 'string'
      or not (v_kind = any (p_kinds))
      or v_priced is null or v_total is null or v_tax is null
      or jsonb_typeof(v_snapshot) is distinct from 'object'
      or jsonb_typeof(coalesce(v_charge -> 'rate_groups', '[]'::jsonb)) <> 'array'
      or jsonb_typeof(coalesce(v_charge -> 'lines', '[]'::jsonb)) <> 'array'
      or jsonb_array_length(coalesce(v_charge -> 'lines', '[]'::jsonb)) > 400
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    -- A difference is a change, never nothing; it carries no deposit (decision
    -- 37: the deposit is the first charge's), and its VAT has its total's sign.
    if v_difference and (v_total = 0 or v_deposit <> 0 or sign(v_tax) * sign(v_total) < 0) then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    v_sign := case when v_difference and v_total < 0 then -1 else 1 end;
    if v_kind = 'booking' then
      v_bookings := v_bookings + 1;
      if v_bookings > 1 then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
    end if;

    -- The rate groups add up to the totals.
    v_sum_vat := 0;
    v_sum_gross := 0;
    for v_group in select e.value from jsonb_array_elements(
      coalesce(v_charge -> 'rate_groups', '[]'::jsonb)) e
    loop
      if jsonb_typeof(v_group) <> 'object' then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      -- A credit's groups are negative (§14, stage 5): each part times the
      -- charge's sign is a whole number, so a group can't pull against it.
      v_vat := v_sign * platform_private.json_int(v_group, 'vat', 'invalid_charge');
      v_net := v_sign * platform_private.json_int(v_group, 'net', 'invalid_charge');
      v_gross := v_sign * platform_private.json_int(v_group, 'gross', 'invalid_charge');
      if v_vat is null or v_net is null or v_gross is null or v_gross <> v_net + v_vat
        or v_vat < 0 or v_net < 0 or v_gross < 0
      then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      v_vat := v_sign * v_vat;
      v_net := v_sign * v_net;
      v_gross := v_sign * v_gross;
      v_sum_vat := v_sum_vat + v_vat;
      v_sum_gross := v_sum_gross + v_gross;
    end loop;
    v_non_taxable := coalesce(
      platform_private.json_int(v_snapshot, 'non_taxable', 'invalid_charge'), 0);
    if v_sum_vat <> v_tax or v_sum_gross + v_non_taxable <> v_total
      or v_sign * v_non_taxable < 0
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    -- Where the snapshot says what the invoice came to, it is this.
    if jsonb_typeof(v_snapshot -> 'totals') = 'object' and (
      platform_private.json_int(v_snapshot -> 'totals', 'total', 'invalid_charge')
        is distinct from v_total
      or platform_private.json_int(v_snapshot -> 'totals', 'vat', 'invalid_charge')
        is distinct from v_tax
    ) then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    if jsonb_typeof(v_snapshot -> 'deposit') = 'object'
      and platform_private.json_whole(v_snapshot -> 'deposit', 'amount', 'invalid_charge')
        is distinct from v_deposit
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;

    if p_store then
      insert into platform.order_charges (
        tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total, deposit,
        rate_groups, snapshot
      )
      values (
        p_tenant_id, p_order_id, v_kind, p_currency, v_priced, v_due, v_total, v_tax, v_deposit,
        coalesce(v_charge -> 'rate_groups', '[]'::jsonb), v_snapshot
      )
      returning id into v_charge_id;
    end if;

    v_sum_line_tax := 0;
    v_sum_line_gross := 0;
    v_sum_line_deposit := 0;
    for v_j in 0..jsonb_array_length(coalesce(v_charge -> 'lines', '[]'::jsonb)) - 1 loop
      v_line := v_charge -> 'lines' -> v_j;
      if jsonb_typeof(v_line) <> 'object' then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      for v_key in select jsonb_object_keys(v_line) loop
        if v_key not in (
          'rental', 'kind', 'product_id', 'product_type', 'period_start', 'period_end',
          'quantity', 'included_quantity', 'charged_quantity', 'list_price', 'season_total',
          'discount_total', 'amount', 'tax_rate_bp', 'tax_profile_id', 'tax_profile_name',
          'tax_inclusive', 'tax_amount', 'deposit', 'snapshot', 'note'
        ) then
          raise exception 'invalid_charge' using errcode = '22023';
        end if;
      end loop;
      v_line_kind := v_line ->> 'kind';
      v_rental := platform_private.json_whole(v_line, 'rental', 'invalid_charge');
      v_product_id := platform_private.json_uuid(v_line, 'product_id', 'invalid_charge');
      v_product_type := v_line ->> 'product_type';
      v_period_start := platform_private.json_time(v_line, 'period_start', 'invalid_charge');
      v_period_end := platform_private.json_time(v_line, 'period_end', 'invalid_charge');
      v_quantity := coalesce(platform_private.json_whole(v_line, 'quantity', 'invalid_charge'), 1);
      -- A credit line (what a difference takes back of an earlier charge)
      -- is 0 or below, its VAT too; every other line 0 or above.
      if v_line ->> 'kind' = 'credit' then
        v_amount := platform_private.json_int(v_line, 'amount', 'invalid_charge');
        v_line_tax := coalesce(platform_private.json_int(v_line, 'tax_amount', 'invalid_charge'), 0);
        if not v_difference or v_amount > 0 or v_line_tax > 0 then
          raise exception 'invalid_charge' using errcode = '22023';
        end if;
      else
        v_amount := platform_private.json_whole(v_line, 'amount', 'invalid_charge');
        v_line_tax := coalesce(platform_private.json_whole(v_line, 'tax_amount', 'invalid_charge'), 0);
      end if;
      v_line_deposit := coalesce(platform_private.json_whole(v_line, 'deposit', 'invalid_charge'), 0);
      v_rate := platform_private.json_whole(v_line, 'tax_rate_bp', 'invalid_charge');
      if jsonb_typeof(v_line -> 'kind') is distinct from 'string'
        or v_line_kind not in ('period', 'extra', 'sale_item', 'fee', 'manual', 'credit')
        or v_amount is null
        or v_quantity not between 1 and 100000
        or (v_rental is not null and v_rental >= p_line_count)
        or (v_line_kind in ('period', 'extra') and v_rental is null)
        or (v_product_id is null) <> (v_product_type is null)
        or (v_product_type is not null
          and v_product_type not in ('vehicle', 'gear', 'service', 'sale_item'))
        or (v_period_start is not null and v_period_end is not null
          and v_period_end <= v_period_start)
        or (v_rate is not null and v_rate > 10000)
        or (v_line ? 'tax_inclusive'
          and jsonb_typeof(v_line -> 'tax_inclusive') not in ('boolean', 'null'))
        or (v_line ? 'snapshot' and jsonb_typeof(v_line -> 'snapshot') not in ('object', 'null'))
        or (v_line ? 'tax_profile_name'
          and jsonb_typeof(v_line -> 'tax_profile_name') not in ('string', 'null'))
        or (v_line ? 'note' and jsonb_typeof(v_line -> 'note') not in ('string', 'null'))
      then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      v_sum_line_tax := v_sum_line_tax + v_line_tax;
      -- What the line comes to in the total: its amount, and its VAT when
      -- the VAT is added on top (an inclusive amount holds its VAT already).
      v_sum_line_gross := v_sum_line_gross + v_amount
        + case when (v_line ->> 'tax_inclusive')::boolean is false then v_line_tax else 0 end;
      v_sum_line_deposit := v_sum_line_deposit + v_line_deposit;

      if p_store then
        insert into platform.order_lines (
          tenant_id, order_id, charge_id, rental_id, kind, product_id, product_type,
          period_start, period_end, quantity, included_quantity, charged_quantity,
          list_price, season_total, discount_total, amount, tax_rate_bp, tax_profile_id,
          tax_profile_name, tax_inclusive, tax_amount, deposit, currency, snapshot, note,
          position
        )
        values (
          p_tenant_id, p_order_id, v_charge_id,
          case when v_rental is not null then p_rental_ids[v_rental + 1] end,
          v_line_kind, v_product_id, v_product_type, v_period_start, v_period_end,
          v_quantity,
          platform_private.json_whole(v_line, 'included_quantity', 'invalid_charge'),
          platform_private.json_whole(v_line, 'charged_quantity', 'invalid_charge'),
          platform_private.json_whole(v_line, 'list_price', 'invalid_charge'),
          platform_private.json_int(v_line, 'season_total', 'invalid_charge'),
          platform_private.json_whole(v_line, 'discount_total', 'invalid_charge'),
          v_amount, v_rate,
          platform_private.json_uuid(v_line, 'tax_profile_id', 'invalid_charge'),
          v_line ->> 'tax_profile_name',
          (v_line ->> 'tax_inclusive')::boolean,
          v_line_tax, v_line_deposit, p_currency,
          case when jsonb_typeof(v_line -> 'snapshot') = 'object' then v_line -> 'snapshot' end,
          v_line ->> 'note',
          v_position
        );
      else
        -- The same reads, so a dry run refuses what storing would.
        perform platform_private.json_whole(v_line, 'included_quantity', 'invalid_charge'),
          platform_private.json_whole(v_line, 'charged_quantity', 'invalid_charge'),
          platform_private.json_whole(v_line, 'list_price', 'invalid_charge'),
          platform_private.json_int(v_line, 'season_total', 'invalid_charge'),
          platform_private.json_whole(v_line, 'discount_total', 'invalid_charge'),
          platform_private.json_uuid(v_line, 'tax_profile_id', 'invalid_charge');
      end if;
      v_position := v_position + 1;
    end loop;
    if v_sum_line_tax <> v_tax or v_sum_line_gross <> v_total
      or v_sum_line_deposit > v_deposit
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
  end loop;
end;
$function$;
revoke all on function platform_private.store_charges(uuid, uuid, text, jsonb, uuid[], integer, boolean, text[])
  from public, anon, authenticated;

-- 4. Helpers -------------------------------------------------------------------------------------

-- The charges an edit re-prices (plan §3.2, S5): p_replace is
--   [ { "charge_id", "allocated" } ]   (or null: none)
-- with "allocated" what the caller saw on the charge when it priced the edit
-- (order_money()'s allocated). Shape only, unless p_under_row: then each
-- must still be this order's, not void, with that much on it, else
-- 'charges_changed' (a payment, a refund or another edit landed between
-- the caller's read and the order's row; price again). With p_write the
-- ones that hold no money are voided, in one statement (the credit trigger
-- runs once); the ones with money stay as they are, and the caller has sent
-- a difference charge for the change (chargeDifference() in @mango/core). A
-- paid charge is never voided by an edit: a tax invoice already shows money
-- against it (as revert_return; unlike cancel_order).
-- The caller holds the order's row (plan §6.4: a writer of order_charges
-- holds it first).
create function platform_private.replace_charges(
  p_tenant_id uuid,
  p_order_id uuid,
  p_replace jsonb,
  p_under_row boolean,
  p_write boolean default false
)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_item jsonb;
  v_key text;
  v_ids uuid[] := '{}';
  v_seen bigint[] := '{}';
  v_id uuid;
  v_allocated bigint;
  v_i integer;
begin
  if p_replace is null or jsonb_typeof(p_replace) = 'null' then
    return null;
  end if;
  if jsonb_typeof(p_replace) <> 'array' or jsonb_array_length(p_replace) > 60 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_item in select e.value from jsonb_array_elements(p_replace) e loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    for v_key in select jsonb_object_keys(v_item) loop
      if v_key not in ('charge_id', 'allocated') then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end loop;
    v_id := platform_private.json_uuid(v_item, 'charge_id', 'invalid_request');
    v_allocated := platform_private.json_int(v_item, 'allocated', 'invalid_request');
    if v_id is null or v_allocated is null or v_id = any (v_ids) then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_ids := v_ids || v_id;
    v_seen := v_seen || v_allocated;
  end loop;
  if not p_under_row then
    return null;
  end if;

  for v_i in 1..cardinality(v_ids) loop
    if not exists (
      select 1 from platform.order_charges c
      where c.id = v_ids[v_i] and c.tenant_id = p_tenant_id and c.order_id = p_order_id
        and c.status <> 'void'
    ) or coalesce((
      select sum(a.amount) from platform.payment_allocations a where a.charge_id = v_ids[v_i]
    ), 0) <> v_seen[v_i] then
      return 'charges_changed';
    end if;
  end loop;

  if p_write then
    -- One rule with editCharges(): a charge whose allocations add up to 0
    -- (never paid, or paid and refunded in full) holds no money and is
    -- voided; the caller sent its whole new price (review of PR 100, fix 3).
    update platform.order_charges c set status = 'void'
    where c.id = any (v_ids)
      and coalesce((
        select sum(a.amount) from platform.payment_allocations a where a.charge_id = c.id
      ), 0) = 0;
  end if;
  return null;
end;
$function$;
revoke all on function platform_private.replace_charges(uuid, uuid, jsonb, boolean, boolean)
  from public, anon, authenticated;

-- Whether a unit could hold p_period if the blocks of the reservations in
-- p_except were not there: free_units()' rule for one unit (in the fleet and
-- active; no block in the way but a hold that has run out; not still out on
-- an overdue rental), with the caller's own blocks left out. A date change
-- asks it of the unit a reservation holds now (plan §8 row 5: keep the unit
-- when it is free).
create function platform_private.unit_free_except(
  p_unit_id uuid,
  p_period tstzrange,
  p_except uuid[]
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (select 1 from platform.units u where u.id = p_unit_id and u.status = 'active')
    and not exists (
      select 1 from platform.unit_blocks b
      where b.unit_id = p_unit_id and b.period && p_period
        and (b.reservation_id is null or b.reservation_id <> all (p_except))
        and not (
          b.kind = 'hold'
          and exists (
            select 1 from platform.reservations r
            where r.id = b.reservation_id and r.state = 'held' and r.hold_expires_at <= now()
          )
        )
    )
    and not exists (
      select 1
      from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      where b.unit_id = p_unit_id and r.state = 'out' and r.ends_at < now()
        and r.id <> all (p_except)
    );
$function$;
revoke all on function platform_private.unit_free_except(uuid, tstzrange, uuid[])
  from public, anon, authenticated;

-- Whether a unit is on the order already, on a live reservation (other than
-- those in p_except) whose rental time overlaps or touches p_time (Mark, 25
-- Nov 2026: a unit is on an order only once at overlapping or touching
-- times; create_order's unit_twice). p_time is a rental time, both ends in.
create function platform_private.unit_on_order(
  p_order_id uuid,
  p_unit_id uuid,
  p_time tstzrange,
  p_except uuid[]
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1
    from platform.reservations r
    join platform.unit_blocks b on b.reservation_id = r.id
    where r.booking_id = p_order_id and r.state in ('held', 'reserved', 'out')
      and not (r.state = 'held' and r.hold_expires_at <= now())
      and r.id <> all (p_except) and b.unit_id = p_unit_id
      and tstzrange(r.starts_at, r.ends_at, '[]') && p_time
  );
$function$;

revoke all on function platform_private.unit_on_order(uuid, uuid, tstzrange, uuid[])
  from public, anon, authenticated;

-- The order's rentals by position: what a charge line's "rental" index names.
create function platform_private.order_rental_ids(p_tenant_id uuid, p_order_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $function$
  select coalesce(array_agg(n.id order by n.position), '{}')
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id;
$function$;
revoke all on function platform_private.order_rental_ids(uuid, uuid)
  from public, anon, authenticated;

-- What an edit answers: the order as order_answer() has it, and its state.
create function platform_private.edit_answer(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  select platform_private.order_answer(p_tenant_id, p_order_id)
    || jsonb_build_object('state', platform_private.order_state(p_tenant_id, p_order_id));
$function$;
revoke all on function platform_private.edit_answer(uuid, uuid) from public, anon, authenticated;

-- The charges sent with an edit: checked before any lock, as store_charges()
-- would store them (any of the order's rentals by position, up to 200).
-- Answers the request's charges, or null.
create function platform_private.edit_charges(
  p_tenant_id uuid,
  p_order_id uuid,
  p_request jsonb,
  p_kinds text[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_currency text;
begin
  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
  perform platform_private.store_charges(
    p_tenant_id, p_order_id, v_currency, p_request -> 'charges', null, 200, false, p_kinds);
  perform platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', false);
  return p_request -> 'charges';
end;
$function$;
revoke all on function platform_private.edit_charges(uuid, uuid, jsonb, text[])
  from public, anon, authenticated;

-- 5. reserve_core, with additions ----------------------------------------------------------------
-- As 20261125000100 left it (guard above), with a fourth action, 'add'
-- (save_order and add_to_order): p_order is { "id" } of an order there is,
-- the lines are new (no rental_id), p_request may carry "charges" (kinds
-- booking, period, addition, difference) and "replace" (replace_charges()),
-- never a coupon. What the order is decides what the lines take: a draft
-- nothing (draft rentals), a held order a hold to the order's own expiry, a
-- booked order stock (reserved, whether or not something is out). Under the
-- order's row: a held order whose hold has run out is settled and the call
-- answered hold_expired (it needed the hold); the order's status, its
-- rentals and its live reservations are read again (try_again); an order is
-- 200 lines at most (too_many_lines: the cap stays per order, reviewed with
-- add_to_order, §14); the replaced charges are checked (charges_changed).
-- The new rentals take the next positions. The rest is as before.

create or replace function platform_private.reserve_core(
  p_tenant_id uuid,
  p_order jsonb,
  p_rentals jsonb,
  p_request jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  c_attempts constant integer := 3;
  v_service boolean := platform_private.app_role() is not distinct from 'service_role';
  v_staff boolean;
  v_channel text;
  v_mode text;
  v_online boolean;
  v_action text;
  v_key text;
  v_count integer;
  v_line jsonb;
  v_product record;
  v_i integer;
  v_parent bigint;
  v_id uuid;
  v_quantity bigint;
  v_units uuid[];
  -- The order.
  v_order_id uuid;
  v_existing boolean;
  v_found record;
  v_status text;
  v_customer_id uuid;
  v_notes text;
  v_idem uuid;
  v_repeat boolean := false;
  v_code text;
  v_tries integer;
  v_number bigint;
  -- One entry per line, in the order sent.
  v_rental_ids uuid[] := '{}';
  v_product_ids uuid[] := '{}';
  v_location_ids uuid[] := '{}';
  v_types text[] := '{}';
  v_starts timestamptz[] := '{}';
  v_ends timestamptz[] := '{}';
  v_periods tstzrange[] := '{}';
  v_quantities integer[] := '{}';
  v_parents integer[] := '{}';
  -- The pairs to lock: the lines', and for an order there is, those its
  -- live reservations name.
  v_lock_products uuid[];
  v_lock_locations uuid[];
  v_live_ids uuid[] := '{}';
  v_live_products uuid[] := '{}';
  v_live_locations uuid[] := '{}';
  -- The units the order has on its live reservations, each with its rental
  -- time (both ends in): an addition never takes one for a time that
  -- overlaps or touches it (Mark, 25 Nov 2026; review of PR 100, fix 4).
  v_own_unit uuid[] := '{}';
  v_own_time tstzrange[] := '{}';
  -- The named units of every line, flat: v_named_unit[k] is named by line
  -- v_named_line[k].
  v_named_line integer[] := '{}';
  v_named_unit uuid[] := '{}';
  -- The units picked in one attempt, flat, the same way.
  v_pick_line integer[];
  v_pick_unit uuid[];
  v_pick_period tstzrange[];
  -- Picked, then found taken once their locks were held: left out next time.
  v_exclude uuid[] := '{}';
  v_stale uuid[];
  v_attempt integer;
  v_done boolean := false;
  v_refused_line integer;
  -- A refusal met inside an attempt: the attempt is undone, then answered.
  v_refusal jsonb;
  v_reservation_ids uuid[];
  v_constraint text;
  -- A hold, and when it runs out.
  v_hold boolean;
  v_draft boolean;
  v_hold_minutes integer;
  v_expires timestamptz;
  -- The shortage rule: may this call save a line short, and by how much.
  v_overbook boolean := false;
  v_short integer[];
  v_free integer;
  v_demand integer;
  v_take integer;
  -- The shop's default buffers, for a vehicle with none of its own.
  v_shop_before integer;
  v_shop_after integer;
  -- The Moto Mangos cap.
  v_listing record;
  v_peaks record;
  v_own integer;
  -- The coupon: which one, and what the quote says it took.
  v_coupon_id uuid;
  v_coupon_amount bigint;
  v_coupon_sent boolean := false;
  v_recorded record;
  v_currency text;
  v_coupon record;
  v_uses record;
  -- Stage 5: lines added to an order there is (save_order, add_to_order).
  v_add boolean := false;
  v_base integer := 0;
  v_kinds text[] := array['booking', 'period'];
  v_reason text;
  -- The best-fit order of one product, place and window, kept for the
  -- lines that share them.
  v_rank_key text;
  v_rank_now text;
  v_ranked uuid[];
begin
  -- 1. The caller, then the request -------------------------------------
  v_staff := platform_private.has_role(p_tenant_id, platform_private.booking_roles('reserve'));
  if not v_service and not v_staff then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed', 'line', null);
  end if;

  if p_order is null or jsonb_typeof(p_order) <> 'object'
    or p_request is null or jsonb_typeof(p_request) <> 'object'
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_order) loop
    if v_key not in ('id', 'channel', 'mode', 'customer_id', 'notes', 'idempotency_key') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('action', 'coupon', 'charges', 'replace') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_action := p_request ->> 'action';
  if jsonb_typeof(p_request -> 'action') is distinct from 'string'
    or v_action not in ('hold', 'reserve', 'draft', 'add')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_add := v_action = 'add';
  v_hold := v_action = 'hold';
  v_draft := v_action = 'draft';
  -- Only an addition replaces charges; it never brings a coupon (stage 5).
  if (p_request ? 'replace' and jsonb_typeof(p_request -> 'replace') <> 'null' and not v_add)
    or (v_add and p_request ? 'coupon' and jsonb_typeof(p_request -> 'coupon') <> 'null')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  v_order_id := platform_private.json_uuid(p_order, 'id', 'invalid_request');
  v_existing := v_order_id is not null;
  if v_existing then
    -- Only its id: what the order is, is read from its row.
    if (select count(*) from jsonb_object_keys(p_order)) <> 1 or v_draft
      or (not v_add and p_request ? 'charges' and jsonb_typeof(p_request -> 'charges') <> 'null')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    -- Not found, or another shop's: the same answer.
    select o.channel, o.mode, o.customer_id, o.status, o.hold_expires_at,
      o.coupon_id, o.coupon_amount
    into v_found
    from platform.orders o
    where o.id = v_order_id and o.tenant_id = p_tenant_id;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'not_found', 'line', null);
    end if;
    v_channel := v_found.channel;
    v_mode := v_found.mode;
    v_customer_id := v_found.customer_id;
    if v_add then
      -- What the order is decides what its new lines take: a draft nothing,
      -- a held order a hold to the order's own expiry, a booked order stock.
      -- Read again under the order's row.
      v_draft := v_found.status = 'draft';
      v_hold := v_found.status = 'new';
      v_kinds := array['booking', 'period', 'addition', 'difference'];
      select count(*)::integer into v_base
      from platform.rentals n
      where n.tenant_id = p_tenant_id and n.order_id = v_order_id;
    end if;
  else
    v_order_id := gen_random_uuid();
    v_channel := p_order ->> 'channel';
    v_mode := p_order ->> 'mode';
    if jsonb_typeof(p_order -> 'channel') is distinct from 'string'
      or v_channel not in ('walk_in', 'phone', 'booking_page', 'marketplace', 'api')
      or jsonb_typeof(p_order -> 'mode') is distinct from 'string'
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  v_online := v_channel in ('booking_page', 'marketplace', 'api');

  -- Online channels are the server's (the service role); the counter and
  -- the phone are a signed-in member's. Neither may use the other's.
  if (v_online and not v_service) or (not v_online and not v_staff) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed', 'line', null);
  end if;

  -- Only a draft is held or reserved, or a hold that has run out (settled
  -- below, under the order's row). Anything else is told so now, before
  -- the pick could trip over the order's own units; the same is checked
  -- again under the row.
  if v_existing and v_add then
    if v_found.status not in ('draft', 'new', 'booked') then
      return jsonb_build_object('ok', false, 'reason', 'not_editable', 'line', null);
    end if;
  elsif v_existing then
    if not (
      v_found.status = 'draft'
      or (v_found.status = 'new' and v_found.hold_expires_at <= clock_timestamp())
    ) then
      return jsonb_build_object('ok', false, 'reason', 'not_draft', 'line', null);
    end if;
  end if;

  if not v_existing then
    -- A request-mode booking holds no unit until the shop accepts it (3M).
    if (v_online and v_mode not in ('instant', 'now')) or (not v_online and v_mode <> 'staff') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    -- "Ride today" is Moto Mangos' alone.
    if v_mode = 'now' and v_channel <> 'marketplace' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;

    -- A repeat of a call already answered: the order it made.
    v_idem := platform_private.json_uuid(p_order, 'idempotency_key', 'invalid_request');
    if v_idem is not null then
      select o.id into v_id
      from platform.orders o
      where o.tenant_id = p_tenant_id and o.idempotency_key = v_idem;
      if found then
        return platform_private.order_answer(p_tenant_id, v_id)
          || jsonb_build_object('repeat', true);
      end if;
    end if;

    -- Not found, archived, or another shop's: the same answer.
    v_customer_id := platform_private.json_uuid(p_order, 'customer_id', 'invalid_request');
    if v_customer_id is not null and not exists (
      select 1 from platform.customers c
      where c.id = v_customer_id and c.tenant_id = p_tenant_id and c.archived_at is null
    ) then
      raise exception 'customer_not_found' using errcode = 'P0001';
    end if;

    if p_order ? 'notes' and jsonb_typeof(p_order -> 'notes') <> 'null' then
      v_notes := p_order ->> 'notes';
      if jsonb_typeof(p_order -> 'notes') <> 'string' or length(v_notes) not between 1 and 4000 then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end if;
  end if;

  -- The shop's settings. Only a signed-in member's booking can be saved
  -- short; an online channel never creates a shortage.
  select t.allow_overbooking and not v_online, t.hold_minutes,
    t.buffer_before_minutes, t.buffer_after_minutes, t.currency
  into v_overbook, v_hold_minutes, v_shop_before, v_shop_after, v_currency
  from platform.tenants t
  where t.id = p_tenant_id;
  v_overbook := coalesce(v_overbook, false);
  if v_hold and v_add then
    -- Lines added to a held order run out with it.
    v_expires := v_found.hold_expires_at;
  elsif v_hold then
    v_expires := platform_private.hold_expiry(now(), v_hold_minutes);
  end if;

  if jsonb_typeof(p_rentals) is distinct from 'array'
    or jsonb_array_length(p_rentals) not between 1 and 200
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_count := jsonb_array_length(p_rentals);

  for v_i in 1..v_count loop
    v_line := p_rentals -> (v_i - 1);
    if jsonb_typeof(v_line) <> 'object' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    for v_key in select jsonb_object_keys(v_line) loop
      if v_key not in (
        'product_id', 'location_id', 'starts_at', 'ends_at', 'quantity', 'parent', 'unit_ids',
        'rental_id'
      ) then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end loop;

    v_rental_ids[v_i] := platform_private.json_uuid(v_line, 'rental_id', 'invalid_request');
    if (v_rental_ids[v_i] is not null) <> (v_existing and not v_add) then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_product_ids[v_i] := platform_private.json_uuid(v_line, 'product_id', 'invalid_request');
    v_location_ids[v_i] := platform_private.json_uuid(v_line, 'location_id', 'invalid_request');
    v_starts[v_i] := platform_private.json_time(v_line, 'starts_at', 'invalid_request');
    v_ends[v_i] := platform_private.json_time(v_line, 'ends_at', 'invalid_request');
    v_quantity := platform_private.json_whole(v_line, 'quantity', 'invalid_request');
    if v_product_ids[v_i] is null or v_location_ids[v_i] is null
      or v_starts[v_i] is null or v_ends[v_i] is null or v_ends[v_i] <= v_starts[v_i]
      or v_quantity is null or v_quantity not between 1 and 1000
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_quantities[v_i] := v_quantity;

    -- Not found, retired, or another shop's: the same answer.
    select p.id, p.type, p.tracking, p.buffer_before_minutes, p.buffer_after_minutes
    into v_product
    from platform.products p
    where p.id = v_product_ids[v_i] and p.tenant_id = p_tenant_id and p.retired_at is null;
    if not found then
      raise exception 'product_not_found' using errcode = 'P0001';
    end if;
    -- An item for sale is sold, not reserved.
    if v_product.type not in ('vehicle', 'gear', 'service') then
      raise exception 'not_reservable' using errcode = 'P0001';
    end if;
    -- A vehicle rental is one vehicle (decision 2): one line per bike.
    if v_product.type = 'vehicle' and v_quantity <> 1 then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_types[v_i] := v_product.type;
    if not exists (
      select 1 from platform.locations l
      where l.id = v_location_ids[v_i] and l.tenant_id = p_tenant_id
    ) then
      raise exception 'location_not_found' using errcode = 'P0001';
    end if;

    -- The window, widened by the product's own buffers, else for a vehicle
    -- the shop's default buffers, else not at all.
    v_periods[v_i] := tstzrange(
      v_starts[v_i] - make_interval(mins => coalesce(
        v_product.buffer_before_minutes,
        case when v_product.type = 'vehicle' then v_shop_before end, 0)),
      v_ends[v_i] + make_interval(mins => coalesce(
        v_product.buffer_after_minutes,
        case when v_product.type = 'vehicle' then v_shop_after end, 0)),
      '[)');

    -- An extra: gear or a service, with an earlier vehicle line.
    v_parents[v_i] := 0;
    if v_line ? 'parent' and jsonb_typeof(v_line -> 'parent') <> 'null' then
      v_parent := platform_private.json_whole(v_line, 'parent', 'invalid_request') + 1;
      if v_parent >= v_i or v_product.type = 'vehicle' then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      v_parents[v_i] := v_parent;
      if v_types[v_parents[v_i]] <> 'vehicle' then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end if;

    -- Named units: staff only, and only where a unit is a thing with a
    -- name (a vehicle, or gear tracked unit by unit). One per unit wanted.
    if v_line ? 'unit_ids' and jsonb_typeof(v_line -> 'unit_ids') <> 'null' then
      if v_online or v_draft or v_product.tracking <> 'unit'
        or jsonb_typeof(v_line -> 'unit_ids') <> 'array'
        or jsonb_array_length(v_line -> 'unit_ids') <> v_quantity
      then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      select array_agg(distinct platform_private.json_uuid(
        jsonb_build_object('id', e.value), 'id', 'invalid_request'))
      into v_units
      from jsonb_array_elements(v_line -> 'unit_ids') e;
      if cardinality(v_units) <> v_quantity or array_position(v_units, null) is not null then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      -- Not this product's at this place, or another shop's: the same answer.
      if exists (
        select 1 from unnest(v_units) n
        where not exists (
          select 1 from platform.units u
          where u.id = n and u.tenant_id = p_tenant_id
            and u.product_id = v_product_ids[v_i] and u.location_id = v_location_ids[v_i]
        )
      ) then
        raise exception 'unit_not_found' using errcode = 'P0001';
      end if;
      -- The same unit on an earlier line whose rental time overlaps or
      -- touches this one's: a bike is never on an order twice at the same
      -- time. Another period of the same unit is fine.
      if exists (
        select 1
        from unnest(v_named_unit, v_named_line) t(u, line)
        where t.u = any (v_units)
          and tstzrange(v_starts[t.line], v_ends[t.line], '[]')
            && tstzrange(v_starts[v_i], v_ends[v_i], '[]')
      ) then
        return jsonb_build_object('ok', false, 'reason', 'unit_twice', 'line', v_i - 1);
      end if;
      v_named_unit := v_named_unit || v_units;
      v_named_line := v_named_line || array_fill(v_i, array[cardinality(v_units)]);
    end if;
  end loop;

  -- The coupon, as decideDiscounts() and the quote left it: which one, and
  -- what it took. One per order. Whose use it is, is the order's customer.
  if p_request ? 'coupon' and jsonb_typeof(p_request -> 'coupon') <> 'null' then
    if jsonb_typeof(p_request -> 'coupon') <> 'object' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    for v_key in select jsonb_object_keys(p_request -> 'coupon') loop
      if v_key not in ('coupon_id', 'amount') then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end loop;
    v_coupon_id := platform_private.json_uuid(p_request -> 'coupon', 'coupon_id', 'invalid_request');
    v_coupon_amount := platform_private.json_whole(p_request -> 'coupon', 'amount', 'invalid_request');
    -- A coupon that takes nothing is not applied and is not a use; and
    -- the api channel takes no coupon yet.
    if v_coupon_id is null or v_coupon_amount is null or v_coupon_amount < 1
      or v_channel = 'api'
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    -- No such coupon, or another shop's: the same answer, before any lock.
    if not exists (
      select 1 from platform.coupons c
      where c.id = v_coupon_id and c.tenant_id = p_tenant_id
    ) then
      return jsonb_build_object('ok', false, 'reason', 'coupon_not_valid', 'line', null);
    end if;
  end if;

  -- An order there is, with no coupon sent: the one recorded on it, when it
  -- was saved as a draft or held (read again under the order's row).
  v_coupon_sent := v_coupon_id is not null;
  if v_existing and not v_coupon_sent and not v_add then
    -- (Nested: v_found is only set for an order there is.)
    if v_found.coupon_id is not null and v_found.coupon_amount is not null then
      v_coupon_id := v_found.coupon_id;
      v_coupon_amount := v_found.coupon_amount;
    end if;
  end if;

  -- The charges, checked before any lock; stored with the order.
  perform platform_private.store_charges(
    p_tenant_id, v_order_id, v_currency, p_request -> 'charges', null, v_base + v_count, false,
    v_kinds);
  -- The charges an addition replaces: their shape, before any lock.
  if v_add then
    perform platform_private.replace_charges(
      p_tenant_id, v_order_id, p_request -> 'replace', false);
  end if;

  -- 2. The product-and-location locks, sorted once ----------------------
  -- Every line's, and for an order there is, those its live reservations
  -- name (a hold that has run out is released under them). A draft takes
  -- no stock and no lock.
  if not v_draft then
    v_lock_products := v_product_ids;
    v_lock_locations := v_location_ids;
    if v_existing then
      select coalesce(array_agg(r.id), '{}'), coalesce(array_agg(r.product_id), '{}'),
        coalesce(array_agg(r.location_id), '{}')
      into v_live_ids, v_live_products, v_live_locations
      from platform.reservations r
      where r.tenant_id = p_tenant_id and r.booking_id = v_order_id
        and r.state in ('held', 'reserved', 'out');
      v_lock_products := v_lock_products || v_live_products;
      v_lock_locations := v_lock_locations || v_live_locations;
      if v_add then
        select coalesce(array_agg(b.unit_id), '{}'),
          coalesce(array_agg(tstzrange(r.starts_at, r.ends_at, '[]')), '{}')
        into v_own_unit, v_own_time
        from platform.reservations r
        join platform.unit_blocks b on b.reservation_id = r.id
        where r.tenant_id = p_tenant_id and r.booking_id = v_order_id
          and r.state in ('held', 'reserved', 'out')
          and not (r.state = 'held' and r.hold_expires_at <= now());
      end if;
    end if;
    perform platform_private.lock_products_stock(v_lock_products, v_lock_locations);

    -- The locks were chosen from what the rows named a moment ago. A unit
    -- moved meanwhile (move_unit), or a reservation added: not the right
    -- locks.
    if v_existing and exists (
      select 1 from platform.reservations r
      where r.tenant_id = p_tenant_id and r.booking_id = v_order_id
        and r.state in ('held', 'reserved', 'out')
        and not exists (
          select 1 from unnest(v_live_ids, v_live_products, v_live_locations)
            t(id, product_id, location_id)
          where t.id = r.id and t.product_id = r.product_id and t.location_id = r.location_id
        )
    ) then
      return jsonb_build_object('ok', false, 'reason', 'try_again', 'line', null);
    end if;

    -- The same call sent twice at once: the second waited for these locks
    -- behind the first, and answers what the first made.
    if v_idem is not null then
      select o.id into v_id
      from platform.orders o
      where o.tenant_id = p_tenant_id and o.idempotency_key = v_idem;
      if found then
        return platform_private.order_answer(p_tenant_id, v_id)
          || jsonb_build_object('repeat', true);
      end if;
    end if;
  end if;

  -- 4. Pick, lock the picked units, read again --------------------------
  -- No other booking of these products is picking now. A downtime write or
  -- a unit leaving the fleet holds only its unit's lock, so it can still
  -- land between the pick and the lock. Each attempt is a sub-transaction:
  -- when a picked unit turns out taken, undoing the attempt gives its unit
  -- locks back, and the next attempt takes its own in key order again.
  --
  -- A refusal met inside an attempt is noted and raised (RSV03), so the
  -- attempt is undone whole; it is answered after the loop.
  for v_attempt in 1..c_attempts loop
    v_pick_line := '{}';
    v_pick_unit := '{}';
    v_pick_period := '{}';
    v_stale := '{}';
    v_short := array_fill(0, array[v_count]);
    v_rank_key := null;
    begin
      -- Named units first, so no other line's pick takes one of them.
      for v_i in 1..v_count loop
        exit when v_draft;
        select coalesce(array_agg(u), '{}') into v_units
        from unnest(v_named_unit, v_named_line) n(u, line)
        where n.line = v_i;
        continue when cardinality(v_units) = 0;
        -- On the order already for a time that overlaps or touches this
        -- line's: as create_order answers two such lines.
        if exists (
          select 1 from unnest(v_own_unit, v_own_time) o(u, t)
          where o.u = any (v_units) and o.t && tstzrange(v_starts[v_i], v_ends[v_i], '[]')
        ) then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'unit_twice', 'line', v_i - 1);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        if exists (
          select 1 from unnest(v_units) n
          where n = any (v_exclude)
            or n not in (
              select platform_private.free_units(
                v_product_ids[v_i], v_location_ids[v_i], v_periods[v_i])
            )
        ) then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'unit_taken', 'line', v_i - 1);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        -- Free, but owed to a reservation that is short: not this line's.
        v_demand := platform_private.shortage_demand(
          v_product_ids[v_i], v_location_ids[v_i], v_periods[v_i]);
        if v_demand > 0 then
          select count(*) into v_free
          from platform_private.free_units(
            v_product_ids[v_i], v_location_ids[v_i], v_periods[v_i]) f(id)
          where f.id <> all (v_exclude)
            and not exists (
              select 1 from unnest(v_pick_unit, v_pick_period) t(u, period)
              where t.u = f.id and t.period && v_periods[v_i]
            );
          if cardinality(v_units) > v_free - v_demand then
            v_refusal := jsonb_build_object('ok', false, 'reason', 'unavailable', 'line', v_i - 1);
            raise exception 'refused' using errcode = 'RSV03';
          end if;
        end if;
        v_pick_unit := v_pick_unit || v_units;
        v_pick_line := v_pick_line || array_fill(v_i, array[cardinality(v_units)]);
        v_pick_period := v_pick_period || array_fill(v_periods[v_i], array[cardinality(v_units)]);
      end loop;

      -- Then best fit: the unit whose previous block ends closest before
      -- this window; then the one whose next block starts soonest after;
      -- then the lower lock key. A unit with no earlier block sorts last,
      -- so long gaps stay whole. A unit this order already takes for a
      -- rental time that overlaps or touches this line's is not picked
      -- again.
      for v_i in 1..v_count loop
        exit when v_draft;
        continue when v_types[v_i] = 'service' or v_i = any (v_named_line);
        -- What is free, less what short reservations are waiting for: the
        -- ones saved already, and this call's own earlier lines.
        v_demand := platform_private.shortage_demand(
            v_product_ids[v_i], v_location_ids[v_i], v_periods[v_i])
          + coalesce((
            select sum(v_short[j])
            from generate_series(1, v_count) j
            where j <> v_i
              and v_product_ids[j] = v_product_ids[v_i]
              and v_location_ids[j] = v_location_ids[v_i]
              and v_periods[j] && v_periods[v_i]
          ), 0);
        -- How many this line may take. With nothing owed to a short
        -- reservation that is all it asks for (the pick below can't return
        -- more units than are free), so the free units are only counted
        -- when something is owed: one read fewer for every other line,
        -- which is most of them.
        if v_demand > 0 then
          select count(*) into v_free
          from platform_private.free_units(
            v_product_ids[v_i], v_location_ids[v_i], v_periods[v_i]) f(id)
          where f.id <> all (v_exclude)
            -- Only a unit this call picked already is looked for among the
            -- picks (stage 5: a 200-line order looked through every pick for
            -- every free unit of every line).
            and case when f.id = any (v_pick_unit) then not exists (
              select 1 from unnest(v_pick_unit, v_pick_period, v_pick_line) t(u, period, line)
              where t.u = f.id and (
                t.period && v_periods[v_i]
                or tstzrange(v_starts[t.line], v_ends[t.line], '[]')
                  && tstzrange(v_starts[v_i], v_ends[v_i], '[]'))
            ) else true end
            and case when f.id = any (v_own_unit) then not exists (
              select 1 from unnest(v_own_unit, v_own_time) o(u, t)
              where o.u = f.id and o.t && tstzrange(v_starts[v_i], v_ends[v_i], '[]')
            ) else true end;
          v_take := least(v_quantities[v_i], greatest(v_free - v_demand, 0));
        else
          v_take := v_quantities[v_i];
        end if;
        -- The free units in best-fit order, worked out once per product,
        -- place and window in an attempt (stage 5): a group booking's lines
        -- share them, and nothing this pick does changes them (the blocks
        -- are written after it). Each line then takes the first ones no
        -- earlier line of this call has taken for a time that overlaps or
        -- touches its own.
        v_rank_now := v_product_ids[v_i]::text || '|' || v_location_ids[v_i]::text || '|'
          || v_periods[v_i]::text;
        if v_rank_key is distinct from v_rank_now then
          select coalesce(array_agg(f.id
            order by before.ends desc nulls last, after.starts asc nulls last,
              hashtext(f.id::text), f.id), '{}')
          into v_ranked
          from platform_private.free_units(
            v_product_ids[v_i], v_location_ids[v_i], v_periods[v_i]) f(id)
          left join lateral (
            select max(upper(b.period)) as ends
            from platform.unit_blocks b
            where b.unit_id = f.id and upper(b.period) <= lower(v_periods[v_i])
          ) before on true
          left join lateral (
            select min(lower(b.period)) as starts
            from platform.unit_blocks b
            where b.unit_id = f.id and lower(b.period) >= upper(v_periods[v_i])
          ) after on true
          where f.id <> all (v_exclude);
          v_rank_key := v_rank_now;
        end if;
        select coalesce(array_agg(x.id order by x.ord), '{}') into v_units
        from (
          select r.id, r.ord
          from unnest(v_ranked) with ordinality r(id, ord)
          where case when r.id = any (v_pick_unit) then not exists (
              select 1 from unnest(v_pick_unit, v_pick_period, v_pick_line) t(u, period, line)
              where t.u = r.id and (
                t.period && v_periods[v_i]
                or tstzrange(v_starts[t.line], v_ends[t.line], '[]')
                  && tstzrange(v_starts[v_i], v_ends[v_i], '[]'))
            ) else true end
            and case when r.id = any (v_own_unit) then not exists (
              select 1 from unnest(v_own_unit, v_own_time) o(u, t)
              where o.u = r.id and o.t && tstzrange(v_starts[v_i], v_ends[v_i], '[]')
            ) else true end
          order by r.ord
          limit v_take
        ) x;
        if cardinality(v_units) < v_quantities[v_i] then
          if not v_overbook then
            v_refusal := jsonb_build_object('ok', false, 'reason', 'unavailable', 'line', v_i - 1);
            raise exception 'refused' using errcode = 'RSV03';
          end if;
          -- Overbooking: saved with the units it could get.
          v_short[v_i] := v_quantities[v_i] - cardinality(v_units);
        end if;
        v_pick_unit := v_pick_unit || v_units;
        v_pick_line := v_pick_line || array_fill(v_i, array[cardinality(v_units)]);
        v_pick_period := v_pick_period || array_fill(v_periods[v_i], array[cardinality(v_units)]);
      end loop;

      -- The unit locks of every line together, in key order.
      perform platform_private.lock_units(v_pick_unit);

      -- Rows. First the order's own row, for an order there is (plan §4.2,
      -- class 3.1): the order functions' turnstile. Taken here, after this
      -- attempt's unit locks, never before them.
      if v_existing and v_add then
        perform 1 from platform.orders o where o.id = v_order_id for no key update;
        -- A held order whose hold has run out is settled, and the addition
        -- (which needed the hold) is refused: the settlement is kept below.
        if platform_private.settle_order_hold(p_tenant_id, v_order_id, clock_timestamp()) then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'hold_expired', 'line', null);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        -- Read again: the order is what the call was priced and locked for.
        select o.status into v_status from platform.orders o where o.id = v_order_id;
        if v_status is distinct from v_found.status
          or v_base <> (
            select count(*) from platform.rentals n
            where n.tenant_id = p_tenant_id and n.order_id = v_order_id)
          or exists (
            select 1 from platform.reservations r
            where r.tenant_id = p_tenant_id and r.booking_id = v_order_id
              and r.state in ('held', 'reserved', 'out') and r.id <> all (v_live_ids)
          )
        then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'try_again', 'line', null);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        -- The order's own units, read again under its row: none of this
        -- call's picks is on it for a time that overlaps or touches (fix 4).
        if v_add and exists (
          select 1 from unnest(v_pick_unit, v_pick_line) t(u, line)
          where platform_private.unit_on_order(
            v_order_id, t.u, tstzrange(v_starts[t.line], v_ends[t.line], '[]'), '{}')
        ) then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'try_again', 'line', null);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        -- An order is 200 lines at most, however many calls made it.
        if v_base + v_count > 200 then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'too_many_lines', 'line', null);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        -- The charges it replaces, as the caller saw them (money included).
        v_reason := platform_private.replace_charges(
          p_tenant_id, v_order_id, p_request -> 'replace', true);
        if v_reason is not null then
          v_refusal := jsonb_build_object('ok', false, 'reason', v_reason, 'line', null);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
      elsif v_existing then
        perform 1 from platform.orders o where o.id = v_order_id for no key update;
        -- A hold that has run out is settled first, by the clock, with
        -- every lock held; then this call carries on from the draft.
        perform platform_private.settle_order_hold(p_tenant_id, v_order_id, clock_timestamp());
        select o.status into v_status from platform.orders o where o.id = v_order_id;
        if v_status <> 'draft' then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'not_draft', 'line', null);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        -- The order's own coupon, read again under its row.
        if not v_coupon_sent then
          select o.coupon_id, o.coupon_amount into v_recorded
          from platform.orders o where o.id = v_order_id;
          if v_recorded.coupon_id is not null and v_recorded.coupon_amount is not null then
            v_coupon_id := v_recorded.coupon_id;
            v_coupon_amount := v_recorded.coupon_amount;
          else
            v_coupon_id := null;
            v_coupon_amount := null;
          end if;
        end if;
        -- Read again: the rentals are the ones the locks were chosen for.
        if exists (
          select 1 from platform.rentals n
          where n.tenant_id = p_tenant_id and n.order_id = v_order_id and n.status = 'draft'
            and not exists (
              select 1
              from unnest(v_rental_ids, v_product_ids, v_location_ids, v_starts, v_ends, v_quantities)
                t(id, product_id, location_id, starts_at, ends_at, quantity)
              where t.id = n.id and t.product_id = n.product_id
                and t.location_id = n.location_id and t.starts_at = n.starts_at
                and t.ends_at = n.ends_at and t.quantity = n.quantity
            )
        ) or exists (
          select 1 from unnest(v_rental_ids) t(id)
          where not exists (
            select 1 from platform.rentals n
            where n.id = t.id and n.tenant_id = p_tenant_id and n.order_id = v_order_id
              and n.status = 'draft'
          )
        ) or exists (
          select 1 from platform.reservations r
          where r.tenant_id = p_tenant_id and r.booking_id = v_order_id
            and r.state in ('held', 'reserved', 'out')
        ) then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'try_again', 'line', null);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
      end if;

      -- Then the picked units' rows, in id order, before any other row
      -- lock. Deleting a unit takes no advisory lock: it locks the unit's
      -- row and then the product's. A booking that held the product's row
      -- first and met the unit's row at its block insert could wait on such
      -- a delete while the delete waits on it. Here the booking holds no
      -- product row yet, so it only waits; a unit deleted meanwhile is gone
      -- from the read below, and the booking picks again without it.
      perform 1 from platform.units u
      where u.id = any (v_pick_unit)
      order by u.id
      for key share;

      -- Under the locks: is each one still free?
      for v_i in 1..v_count loop
        -- free_units()' rule asked of each picked unit alone (stage 5: it
        -- listed every free unit of the product for every line, which was
        -- most of a 200-line order's time). The unit is still this
        -- product's at this place: a move_unit() needs its lock.
        select coalesce(array_agg(t.u), '{}') into v_units
        from unnest(v_pick_unit, v_pick_line) t(u, line)
        where t.line = v_i
          and not (
            platform_private.unit_free_except(t.u, v_periods[v_i], '{}')
            and exists (
              select 1 from platform.units u
              where u.id = t.u and u.product_id = v_product_ids[v_i]
                and u.location_id = v_location_ids[v_i]
            )
          );
        continue when cardinality(v_units) = 0;
        if v_i = any (v_named_line) then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'unit_taken', 'line', v_i - 1);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        v_refused_line := coalesce(v_refused_line, v_i);
        v_stale := v_stale || v_units;
      end loop;
      if cardinality(v_stale) > 0 then
        -- Plain variables keep their values when the attempt is undone.
        v_exclude := v_exclude || v_stale;
        raise exception 'pick_again' using errcode = 'RSV01';
      end if;

      -- The products' rows in id order. None was retired meanwhile.
      perform 1 from platform.products p
      where p.id = any (v_product_ids)
      order by p.id
      for share;
      if exists (
        select 1 from unnest(v_product_ids) i
        where not exists (
          select 1 from platform.products p
          where p.id = i and p.tenant_id = p_tenant_id and p.retired_at is null
        )
      ) then
        raise exception 'product_not_found' using errcode = 'P0001';
      end if;

      -- 5. Moto Mangos: the listings' rows, after the products' rows, in
      -- product-id order; then the cap. Two bookings of one product for two
      -- places hold different product-and-location locks, so this row is
      -- what makes them take turns: the second counts the first's rows.
      if v_channel = 'marketplace' and not v_draft then
        perform 1 from platform.product_listings l
        where l.product_id = any (v_product_ids)
        order by l.product_id
        for no key update;
        for v_i in 1..v_count loop
          continue when v_types[v_i] <> 'vehicle';
          select l.enabled, l.instant_units, l.request_units into v_listing
          from platform.product_listings l
          where l.product_id = v_product_ids[v_i] and l.tenant_id = p_tenant_id;
          if not found or not v_listing.enabled then
            v_refusal := jsonb_build_object('ok', false, 'reason', 'not_listed', 'line', v_i - 1);
            raise exception 'refused' using errcode = 'RSV03';
          end if;
          -- "Ride today" is not counted against the cap.
          continue when v_mode = 'now';
          select k.held, k.instant into v_peaks
          from platform_private.marketplace_peaks(v_product_ids[v_i], v_periods[v_i]) k;
          -- This call's own earlier lines for the same product.
          select coalesce(sum(v_quantities[j]), 0)::integer into v_own
          from generate_series(1, v_i - 1) j
          where v_product_ids[j] = v_product_ids[v_i]
            and v_periods[j] && v_periods[v_i];
          if v_peaks.held + v_own + v_quantities[v_i]
              > v_listing.instant_units + v_listing.request_units
            or v_peaks.instant + v_own + v_quantities[v_i] > v_listing.instant_units
          then
            v_refusal := jsonb_build_object('ok', false, 'reason', 'cap_reached', 'line', v_i - 1);
            raise exception 'refused' using errcode = 'RSV03';
          end if;
        end loop;
      end if;

      -- 6. The coupon's row, after the products' and the listings' rows
      -- and before the order, its rentals, any reservation or block. The
      -- rules ran before this transaction (decideDiscounts); what a save or
      -- another booking can have changed since is read again here, under
      -- the lock: switched off, archived, another currency, the shop's
      -- "Accept coupons" switch, and the uses, in total and by this
      -- order's customer. Two bookings after a coupon's last use take
      -- turns at this row, and the second counts the first's redemption.
      if v_coupon_id is not null and not v_draft then
        select c.active, c.archived_at, c.currency, c.kind, c.amount,
          c.max_uses, c.max_uses_per_customer
        into v_coupon
        from platform.coupons c
        where c.id = v_coupon_id and c.tenant_id = p_tenant_id
        for update;
        if not found or not v_coupon.active or v_coupon.archived_at is not null
          or v_coupon.currency is distinct from v_currency
          or (v_coupon.kind = 'fixed' and v_coupon_amount > v_coupon.amount)
          -- "Accept coupons" off, or never saved: no code on any channel.
          -- A plain read: a booking never locks a pricing row.
          or not coalesce((
            select s.coupons_enabled from platform.pricing_settings s
            where s.tenant_id = p_tenant_id
          ), false)
        then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'coupon_not_valid', 'line', null);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        -- A limit per customer needs a customer to count (plan §5.1).
        if v_coupon.max_uses_per_customer is not null and v_customer_id is null then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'customer_needed', 'line', null);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        -- The uses, when the coupon has a limit to hold them to. A hold
        -- that has run out holds no use, swept yet or not.
        if v_coupon.max_uses is not null or v_coupon.max_uses_per_customer is not null then
          select u.total, u.customer into v_uses
          from platform_private.coupon_uses(v_coupon_id, v_customer_id, null) u;
          if v_uses.total >= v_coupon.max_uses
            or v_uses.customer >= v_coupon.max_uses_per_customer
          then
            v_refusal := jsonb_build_object('ok', false, 'reason', 'coupon_used_up', 'line', null);
            raise exception 'refused' using errcode = 'RSV03';
          end if;
        end if;
      end if;

      -- 3. Holds that have run out on these products are released. The
      -- pick did not count them; their blocks must be gone before the
      -- constraint sees the new ones.
      if not v_draft then
        perform platform_private.expire_holds(p_tenant_id, v_product_ids, v_location_ids, now());
      end if;

      -- 7. The order and its rentals (plan §4.2, class 3.7): after the
      -- coupon's row, before the reservations. A new order has no number
      -- yet; it is written last of all.
      if v_existing and v_add then
        null;
      elsif v_existing then
        update platform.orders o
        set status = case when v_hold then 'new' else 'booked' end,
          hold_expires_at = v_expires,
          coupon_id = v_coupon_id,
          coupon_amount = v_coupon_amount
        where o.id = v_order_id;
        update platform.rentals n set status = 'booked'
        where n.id = any (v_rental_ids);
      else
        v_tries := 0;
        loop
          v_code := platform_private.order_code();
          insert into platform.orders (
            id, tenant_id, code, customer_id, status, hold_expires_at, channel, mode,
            currency, idempotency_key, notes, coupon_id, coupon_amount
          )
          values (
            v_order_id, p_tenant_id, v_code, v_customer_id,
            case when v_draft then 'draft' when v_hold then 'new' else 'booked' end,
            v_expires, v_channel, v_mode, v_currency, v_idem, v_notes,
            v_coupon_id, v_coupon_amount
          )
          on conflict do nothing;
          exit when found;
          -- The key is taken: the same call, answered already.
          if v_idem is not null and exists (
            select 1 from platform.orders o
            where o.tenant_id = p_tenant_id and o.idempotency_key = v_idem
          ) then
            raise exception 'repeat' using errcode = 'RSV02';
          end if;
          -- Else the code was: another one.
          v_tries := v_tries + 1;
          if v_tries >= 20 then
            raise exception 'order_code_clash' using errcode = 'P0001';
          end if;
        end loop;
      end if;

      if not v_existing or v_add then
        for v_i in 1..v_count loop
          insert into platform.rentals (
            tenant_id, order_id, parent_rental_id, product_id, product_type, location_id,
            quantity, starts_at, ends_at, status, position
          )
          values (
            p_tenant_id, v_order_id,
            case when v_parents[v_i] > 0 then v_rental_ids[v_parents[v_i]] end,
            v_product_ids[v_i], v_types[v_i], v_location_ids[v_i], v_quantities[v_i],
            v_starts[v_i], v_ends[v_i], case when v_draft then 'draft' else 'booked' end,
            v_base + v_i - 1
          )
          returning id into v_id;
          v_rental_ids[v_i] := v_id;
        end loop;
      end if;

      -- 8. The reservations, each with its rental, then the blocks in
      -- sorted unit order. The exclusion constraint has the last word.
      v_reservation_ids := '{}';
      if not v_draft then
        for v_i in 1..v_count loop
          insert into platform.reservations (
            tenant_id, booking_id, rental_id, parent_id, product_id, product_type, location_id,
            starts_at, ends_at, block_period, quantity, shortage, channel, mode, state,
            hold_expires_at
          )
          values (
            p_tenant_id, v_order_id, v_rental_ids[v_i],
            case when v_parents[v_i] > 0 then v_reservation_ids[v_parents[v_i]] end,
            v_product_ids[v_i], v_types[v_i], v_location_ids[v_i],
            v_starts[v_i], v_ends[v_i], v_periods[v_i], v_quantities[v_i], v_short[v_i],
            v_channel, v_mode, case when v_hold then 'held' else 'reserved' end,
            v_expires
          )
          returning id into v_id;
          v_reservation_ids[v_i] := v_id;
        end loop;

        insert into platform.unit_blocks (tenant_id, unit_id, kind, period, reservation_id)
        select p_tenant_id, t.u, case when v_hold then 'hold' else 'allocation' end,
          t.period, v_reservation_ids[t.line]
        from unnest(v_pick_unit, v_pick_period, v_pick_line) t(u, period, line)
        order by hashtext(t.u::text), t.u;
      end if;

      -- 9. The charges and their lines; then the coupon's use, with the
      -- order's customer. The amounts are the quote's; the database does
      -- not work them out.
      if not v_existing then
        perform platform_private.store_charges(
          p_tenant_id, v_order_id, v_currency, p_request -> 'charges', v_rental_ids, v_count,
          true);
      elsif v_add then
        -- The charges it replaces (voided when they hold no money), then the
        -- new ones, their lines naming any of the order's rentals by position.
        perform platform_private.replace_charges(
          p_tenant_id, v_order_id, p_request -> 'replace', true, true);
        perform platform_private.store_charges(
          p_tenant_id, v_order_id, v_currency, p_request -> 'charges',
          array(
            select n.id from platform.rentals n
            where n.tenant_id = p_tenant_id and n.order_id = v_order_id
            order by n.position),
          v_base + v_count, true, v_kinds);
      end if;
      if v_coupon_id is not null and not v_draft then
        insert into platform.coupon_redemptions (
          tenant_id, coupon_id, booking_id, customer_id, amount
        )
        values (p_tenant_id, v_coupon_id, v_order_id, v_customer_id, v_coupon_amount);
      end if;

      v_done := true;
    exception
      when sqlstate 'RSV01' then
        null;
      when sqlstate 'RSV02' then
        v_repeat := true;
      when sqlstate 'RSV03' then
        null;
      when exclusion_violation or foreign_key_violation then
        -- Only a unit that was reached without its lock (deleted, or a
        -- block written past the guard) is "taken, pick again": the
        -- exclusion constraint, or the block's own key to its unit. Any
        -- other key that fails (the order, a rental, the customer, a
        -- product) is a fault, and is raised as it is.
        get stacked diagnostics v_constraint = constraint_name;
        if sqlstate = '23503'
          and v_constraint is distinct from 'unit_blocks_tenant_id_unit_id_fkey'
        then
          raise;
        end if;
        -- Nothing of this attempt is kept. The units that are taken now
        -- are left out of the next attempt, and a line that named one is
        -- answered unit_taken there.
        v_refused_line := coalesce(v_refused_line, 1);
        select coalesce(array_agg(distinct t.u), '{}') into v_stale
        from unnest(v_pick_unit, v_pick_period) t(u, period)
        where not exists (select 1 from platform.units u where u.id = t.u)
          or exists (
            select 1 from platform.unit_blocks b
            where b.unit_id = t.u and b.period && t.period
          );
        v_exclude := v_exclude || v_stale;
    end;
    exit when v_done or v_repeat or v_refusal is not null;
  end loop;

  if v_repeat then
    select o.id into v_id
    from platform.orders o
    where o.tenant_id = p_tenant_id and o.idempotency_key = v_idem;
    return platform_private.order_answer(p_tenant_id, v_id) || jsonb_build_object('repeat', true);
  end if;

  if not v_done then
    -- Refused, with the attempt undone. A hold that had run out stays
    -- settled all the same (plan §3.3): the order's row, with no unit lock
    -- held now, then the settlement.
    if v_existing then
      perform 1 from platform.orders o where o.id = v_order_id for no key update;
      perform platform_private.settle_order_hold(p_tenant_id, v_order_id, clock_timestamp());
    end if;
    return coalesce(v_refusal, jsonb_build_object(
      'ok', false, 'reason', 'unavailable', 'line', coalesce(v_refused_line, 1) - 1));
  end if;

  -- 10. One audit event for the booking.
  perform platform_private.audit(
    p_tenant_id, 'bookings', v_order_id::text,
    case when v_add then 'add' when v_draft then 'draft' else 'reserve' end,
    null,
    jsonb_build_object(
      'channel', v_channel,
      'mode', v_mode,
      'hold', v_hold,
      'hold_expires_at', v_expires,
      'lines', (
        select jsonb_agg(
          jsonb_build_object(
            'rental_id', v_rental_ids[l.i],
            'reservation_id', v_reservation_ids[l.i],
            'unit_ids', coalesce((
              select jsonb_agg(t.u order by hashtext(t.u::text), t.u)
              from unnest(v_pick_unit, v_pick_line) t(u, line)
              where t.line = l.i
            ), '[]'::jsonb),
            'shortage', v_short[l.i],
            'product_id', v_product_ids[l.i],
            'location_id', v_location_ids[l.i],
            'starts_at', v_starts[l.i],
            'ends_at', v_ends[l.i],
            'quantity', v_quantities[l.i])
          order by l.i)
        from generate_series(1, v_count) l(i)
      ))
      || case when v_coupon_id is null or v_draft then '{}'::jsonb else jsonb_build_object(
        'coupon', jsonb_build_object(
          'coupon_id', v_coupon_id, 'amount', v_coupon_amount::text)) end);

  -- 11. Last of all (plan §4.2, class 3.10): the shop's counter, then the
  -- new order's own row, which this transaction inserted and nobody else
  -- can be waiting on.
  if not v_existing then
    update platform.order_counters c
    set next_number = c.next_number + 1
    where c.tenant_id = p_tenant_id
    returning c.next_number - 1 into v_number;
    update platform.orders o set number = v_number where o.id = v_order_id;
  end if;

  return platform_private.order_answer(p_tenant_id, v_order_id);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again', 'line', null);
end;
$function$;

revoke all on function platform_private.reserve_core(uuid, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
alter function platform_private.reserve_core(uuid, jsonb, jsonb, jsonb) set lock_timeout = '6s';

-- 6. The order functions -------------------------------------------------------------------------
-- Each answers { ok: true, order_id, state, ... } or { ok: false, reason }
-- with nothing written (but a hold that had run out stays settled). Common
-- reasons: not_allowed, not_found, try_again (the order's rows moved under
-- the call, or Postgres broke a deadlock: send it again), not_editable (the
-- order's status does not allow the edit), hold_expired, charges_changed
-- (a replaced charge is void now or its money changed: price again). A
-- request that could not have come from our own code raises
-- invalid_request or invalid_charge (22023). Each has the 6-second lock
-- timeout; callers answer try_again for 55P03, 57014 and 40P01
-- (packages/booking/src/try-again.ts).
--
-- Prices: every amount in "charges" is worked out by the caller's server
-- with @mango/core (quote(), chargeDifference()) from the database's own
-- inputs; the browser sends none. The database checks that they add up and
-- stores them; it cannot price, so it does not judge a price (docs/PROGRESS.md,
-- stage 5: where the price check lives).

-- add_to_order(): gear or another vehicle added to a booked order, reserved
-- or picked up (decision 20, M6), through reserve_core(). Its charges are
-- 'addition' (or a 'difference' beside a replaced charge that holds money).
-- p_request: { "lines": [ ... as create_order's ], "charges", "replace" }.
-- Reasons added: not_booked, too_many_lines, and reserve_core()'s own.
create function platform.add_to_order(p_tenant_id uuid, p_order_id uuid, p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_key text;
  v_status text;
  v_answer jsonb;
begin
  if p_order_id is null or p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('lines', 'charges', 'replace') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if jsonb_typeof(p_request -> 'charges') = 'array' and exists (
    select 1 from jsonb_array_elements(p_request -> 'charges') e
    where e.value ->> 'kind' is distinct from 'addition'
      and e.value ->> 'kind' is distinct from 'difference'
  ) then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;
  -- Read unlocked; reserve_core() reads it again under the order's row and
  -- answers try_again if it changed.
  select o.status into v_status
  from platform.orders o where o.id = p_order_id and o.tenant_id = p_tenant_id;
  if found and v_status <> 'booked' then
    if platform_private.app_role() is distinct from 'service_role'
      and not platform_private.has_role(p_tenant_id, platform_private.booking_roles('reserve'))
    then
      return jsonb_build_object('ok', false, 'reason', 'not_allowed', 'line', null);
    end if;
    return jsonb_build_object('ok', false, 'reason', 'not_booked', 'line', null);
  end if;
  v_answer := platform_private.reserve_core(
    p_tenant_id, jsonb_build_object('id', p_order_id), p_request -> 'lines',
    jsonb_build_object('action', 'add')
      || case when p_request ? 'charges'
        then jsonb_build_object('charges', p_request -> 'charges') else '{}'::jsonb end
      || case when p_request ? 'replace'
        then jsonb_build_object('replace', p_request -> 'replace') else '{}'::jsonb end);
  if (v_answer ->> 'ok')::boolean then
    v_answer := v_answer
      || jsonb_build_object('state', platform_private.order_state(p_tenant_id, p_order_id));
  end if;
  return v_answer;
end;
$function$;

revoke all on function platform.add_to_order(uuid, uuid, jsonb) from public, anon;
grant execute on function platform.add_to_order(uuid, uuid, jsonb) to authenticated, service_role;
alter function platform.add_to_order(uuid, uuid, jsonb) set lock_timeout = '6s';

-- save_order(): a draft, held or booked order edited (plan §3.3).
-- p_request is one of:
--   { "lines": [ new lines ], "charges", "replace" }: rentals added, through
--     reserve_core() (a draft's as drafts, a held order's held to its own
--     expiry, a booked order's reserved). The gate test of plan §10 item 5
--     is this against pick_up();
--   { "customer_id", "notes", "charges", "replace" } (any of them): the
--     order's customer (a coupon use it holds moves to the new customer,
--     counted under the coupon's row: coupon_used_up, customer_needed),
--     its notes (null clears them), and charges re-priced.
-- Dates change through change_rental_dates(), rentals go through
-- cancel_rental(), the coupon through swap_order_coupon(). A customer is
-- never changed in the same call as lines are added.
create function platform.save_order(p_tenant_id uuid, p_order_id uuid, p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text;
  v_key text;
  v_customer_id uuid;
  v_customer_sent boolean;
  v_notes text;
  v_notes_sent boolean;
  v_found record;
  v_locked uuid[];
  v_status text;
  v_redemption record;
  v_coupon record;
  v_uses record;
  v_reason text;
  v_currency text;
  v_answer jsonb;
begin
  if p_order_id is null or p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('lines', 'customer_id', 'notes', 'charges', 'replace') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;

  -- Lines added: reserve_core() does the rest.
  if p_request ? 'lines' and jsonb_typeof(p_request -> 'lines') <> 'null' then
    if p_request ? 'customer_id' or p_request ? 'notes' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_answer := platform_private.reserve_core(
      p_tenant_id, jsonb_build_object('id', p_order_id), p_request -> 'lines',
      jsonb_build_object('action', 'add')
        || case when p_request ? 'charges'
          then jsonb_build_object('charges', p_request -> 'charges') else '{}'::jsonb end
        || case when p_request ? 'replace'
          then jsonb_build_object('replace', p_request -> 'replace') else '{}'::jsonb end);
    if (v_answer ->> 'ok')::boolean then
      v_answer := v_answer
        || jsonb_build_object('state', platform_private.order_state(p_tenant_id, p_order_id));
    end if;
    return v_answer;
  end if;

  v_caller := platform_private.order_caller(p_tenant_id, p_order_id, 'reserve', 'channel');
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  v_customer_sent := p_request ? 'customer_id';
  v_customer_id := platform_private.json_uuid(p_request, 'customer_id', 'invalid_request');
  v_notes_sent := p_request ? 'notes';
  if v_notes_sent and jsonb_typeof(p_request -> 'notes') <> 'null' then
    v_notes := p_request ->> 'notes';
    if jsonb_typeof(p_request -> 'notes') <> 'string' or length(v_notes) not between 1 and 4000 then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  if not v_customer_sent and not v_notes_sent and not p_request ? 'charges' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  -- Not found, archived, or another shop's: the same answer.
  if v_customer_id is not null and not exists (
    select 1 from platform.customers c
    where c.id = v_customer_id and c.tenant_id = p_tenant_id and c.archived_at is null
  ) then
    return jsonb_build_object('ok', false, 'reason', 'customer_not_found');
  end if;
  perform platform_private.edit_charges(
    p_tenant_id, p_order_id, p_request, array['booking', 'period', 'addition', 'difference']);

  select o.status into v_found from platform.orders o where o.id = p_order_id;
  if v_found.status not in ('draft', 'new', 'booked') then
    return jsonb_build_object('ok', false, 'reason', 'not_editable');
  end if;

  -- Locks: the order's live reservations' products and places; no unit.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  if platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp()) then
    return jsonb_build_object('ok', false, 'reason', 'hold_expired');
  end if;
  select o.status, o.currency into v_status, v_currency from platform.orders o where o.id = p_order_id;
  if v_status is distinct from v_found.status or exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  v_reason := platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', true);
  if v_reason is not null then
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;

  -- The coupon's row, when a use the order holds moves to another customer.
  select x.id, x.coupon_id, x.customer_id into v_redemption
  from platform.coupon_redemptions x
  where x.tenant_id = p_tenant_id and x.booking_id = p_order_id and x.released_at is null
  order by x.id
  limit 1;
  if v_customer_sent and v_redemption.id is not null
    and v_redemption.customer_id is distinct from v_customer_id
  then
    select c.max_uses_per_customer into v_coupon
    from platform.coupons c where c.id = v_redemption.coupon_id
    for update;
    if v_coupon.max_uses_per_customer is not null then
      if v_customer_id is null then
        return jsonb_build_object('ok', false, 'reason', 'customer_needed');
      end if;
      select u.customer into v_uses
      from platform_private.coupon_uses(v_redemption.coupon_id, v_customer_id, p_order_id) u;
      if v_uses.customer >= v_coupon.max_uses_per_customer then
        return jsonb_build_object('ok', false, 'reason', 'coupon_used_up');
      end if;
    end if;
  end if;

  begin
    update platform.orders o
    set customer_id = case when v_customer_sent then v_customer_id else o.customer_id end,
      notes = case when v_notes_sent then v_notes else o.notes end
    where o.id = p_order_id;
    if v_customer_sent and v_redemption.id is not null then
      update platform.coupon_redemptions x set customer_id = v_customer_id
      where x.id = v_redemption.id;
    end if;
    perform platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', true, true);
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, p_request -> 'charges',
      platform_private.order_rental_ids(p_tenant_id, p_order_id),
      cardinality(platform_private.order_rental_ids(p_tenant_id, p_order_id)), true,
      array['booking', 'period', 'addition', 'difference']);
    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'save', null,
      jsonb_build_object(
        'customer_changed', v_customer_sent, 'notes_changed', v_notes_sent,
        'replaced', coalesce(p_request -> 'replace', '[]'::jsonb)));
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;
  return platform_private.edit_answer(p_tenant_id, p_order_id);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.save_order(uuid, uuid, jsonb) from public, anon;
grant execute on function platform.save_order(uuid, uuid, jsonb) to authenticated, service_role;
alter function platform.save_order(uuid, uuid, jsonb) set lock_timeout = '6s';

-- change_rental_dates(): new dates for rentals not yet picked up, on a
-- draft, a held order or a booked one (plan §3.3, §8 row 5). Each block
-- keeps its unit when that unit is free at the new time (its own blocks left
-- out); else another free unit of the same product at the same place is
-- taken, chosen before the locks and checked again under them (try_again
-- when it was taken meanwhile); none free: unavailable. An extra whose dates
-- were its vehicle's moves with it unless it is named itself. A
-- reservation's buffers stay what they were. A paid charge stays and the
-- caller sends a difference (replace_charges()). The coupon is re-decided
-- on the new dates, as cancel_rental does (review of PR 100, fix 7): an
-- order with a coupon sends "coupon_amount", its new amount, checked and
-- written under the coupon's row; a coupon that no longer applies (null, or
-- switched off, archived, of another currency, or a fixed coupon below the
-- amount) refuses the change with nothing written: take the coupon off first
-- (swap_order_coupon).
-- p_request: { "rentals": [ { "rental_id", "starts_at", "ends_at" } ],
--              "charges", "replace", "coupon_amount" }
-- Reasons added: not_editable (a rental out or returned: an extension is
-- stage 6's), unavailable (with "rental_id"), unit_taken (the exclusion
-- constraint had the last word), not_found (a rental not on the order),
-- coupon_not_valid.
create function platform.change_rental_dates(p_tenant_id uuid, p_order_id uuid, p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.order_caller(p_tenant_id, p_order_id, 'reserve', 'channel');
  v_key text;
  v_item jsonb;
  v_status text;
  v_currency text;
  -- The rentals that move, with their new dates and their dates as read.
  v_ids uuid[] := '{}';
  v_starts timestamptz[] := '{}';
  v_ends timestamptz[] := '{}';
  v_was_starts timestamptz[] := '{}';
  v_was_ends timestamptz[] := '{}';
  v_id uuid;
  v_start timestamptz;
  v_end timestamptz;
  v_row record;
  -- Their live reservations, and each one's new block period.
  v_res uuid[] := '{}';
  v_res_periods tstzrange[] := '{}';
  -- Their blocks: what each is now, and what it becomes.
  v_blocks uuid[] := '{}';
  v_block_res uuid[] := '{}';
  v_block_kind text[] := '{}';
  v_old_units uuid[] := '{}';
  v_old_periods tstzrange[] := '{}';
  v_new_units uuid[] := '{}';
  v_new_periods tstzrange[] := '{}';
  -- Each block's new rental time (both ends in), and the product and place
  -- its reservation named when the unit was chosen.
  v_new_times tstzrange[] := '{}';
  v_block_products uuid[] := '{}';
  v_block_locations uuid[] := '{}';
  v_time tstzrange;
  v_products uuid[] := '{}';
  v_locations uuid[] := '{}';
  v_period tstzrange;
  v_unit uuid;
  v_locked uuid[];
  v_reason text;
  v_i integer;
  -- The coupon, re-decided on the new dates.
  v_amount_sent boolean;
  v_coupon_amount bigint;
  v_coupon_id uuid;
  v_coupon_seen uuid;
  v_coupon record;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('rentals', 'charges', 'replace', 'coupon_amount') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_amount_sent := p_request ? 'coupon_amount';
  v_coupon_amount := platform_private.json_whole(p_request, 'coupon_amount', 'invalid_request');
  if v_amount_sent and v_coupon_amount is not null and v_coupon_amount < 1 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if jsonb_typeof(p_request -> 'rentals') is distinct from 'array'
    or jsonb_array_length(p_request -> 'rentals') not between 1 and 200
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_item in select e.value from jsonb_array_elements(p_request -> 'rentals') e loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    for v_key in select jsonb_object_keys(v_item) loop
      if v_key not in ('rental_id', 'starts_at', 'ends_at') then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end loop;
    v_id := platform_private.json_uuid(v_item, 'rental_id', 'invalid_request');
    v_start := platform_private.json_time(v_item, 'starts_at', 'invalid_request');
    v_end := platform_private.json_time(v_item, 'ends_at', 'invalid_request');
    if v_id is null or v_start is null or v_end is null or v_end <= v_start or v_id = any (v_ids) then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_ids := v_ids || v_id;
    v_starts := v_starts || v_start;
    v_ends := v_ends || v_end;
  end loop;
  perform platform_private.edit_charges(
    p_tenant_id, p_order_id, p_request, array['booking', 'period', 'addition', 'difference']);

  -- 1. Unlocked: the order, the rentals named, and the extras that follow.
  select o.status, o.coupon_id into v_status, v_coupon_seen from platform.orders o where o.id = p_order_id;
  if v_status not in ('draft', 'new', 'booked') then
    return jsonb_build_object('ok', false, 'reason', 'not_editable');
  end if;
  -- The coupon's amount: sent exactly when the order has a coupon.
  if v_amount_sent is distinct from (v_coupon_seen is not null) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if exists (
    select 1 from unnest(v_ids) t(id)
    where not exists (
      select 1 from platform.rentals n
      where n.id = t.id and n.tenant_id = p_tenant_id and n.order_id = p_order_id
        and n.status <> 'canceled'
    )
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  for v_row in
    select x.id, t.starts_at, t.ends_at
    from unnest(v_ids, v_starts, v_ends) t(id, starts_at, ends_at)
    join platform.rentals p on p.id = t.id
    join platform.rentals x on x.parent_rental_id = p.id
    where x.status <> 'canceled' and x.id <> all (v_ids)
      and x.starts_at = p.starts_at and x.ends_at = p.ends_at
    order by x.position
  loop
    v_ids := v_ids || v_row.id;
    v_starts := v_starts || v_row.starts_at;
    v_ends := v_ends || v_row.ends_at;
  end loop;
  select array_agg(n.starts_at order by t.ord), array_agg(n.ends_at order by t.ord)
  into v_was_starts, v_was_ends
  from unnest(v_ids) with ordinality t(id, ord)
  join platform.rentals n on n.id = t.id;

  if exists (
    select 1 from platform.reservations r
    where r.rental_id = any (v_ids) and r.state in ('out', 'returned')
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_editable');
  end if;

  -- 2. The new blocks, chosen before any lock: the same unit when free.
  if v_status <> 'draft' then
    for v_row in
      select r.id, r.product_id, r.location_id,
        tstzrange(t.starts_at - (r.starts_at - lower(r.block_period)),
          t.ends_at + (upper(r.block_period) - r.ends_at), '[)') as period
      from platform.reservations r
      join unnest(v_ids, v_starts, v_ends) t(id, starts_at, ends_at) on t.id = r.rental_id
      where r.state in ('held', 'reserved')
      order by r.id
    loop
      v_res := v_res || v_row.id;
      v_res_periods := v_res_periods || v_row.period;
      v_products := v_products || v_row.product_id;
      v_locations := v_locations || v_row.location_id;
    end loop;
    for v_row in
      select b.id, b.unit_id, b.kind, b.period, b.reservation_id, r.product_id, r.location_id,
        t.period as new_period, tstzrange(w.starts_at, w.ends_at, '[]') as new_time
      from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      join unnest(v_res, v_res_periods) t(id, period) on t.id = r.id
      join unnest(v_ids, v_starts, v_ends) w(id, starts_at, ends_at) on w.id = r.rental_id
      order by hashtext(b.unit_id::text), b.unit_id, b.id
    loop
      v_unit := null;
      v_time := v_row.new_time;
      -- Its own unit, unless another moving block already took it then, or
      -- the order has it at a time that overlaps or touches the new one
      -- (review of PR 100: a unit is on an order only once at such times).
      if platform_private.unit_free_except(v_row.unit_id, v_row.new_period, v_res)
        and not platform_private.unit_on_order(p_order_id, v_row.unit_id, v_time, v_res)
        and not exists (
          select 1 from unnest(v_new_units, v_new_periods, v_new_times) c(u, p, t)
          where c.u = v_row.unit_id and (c.p && v_row.new_period or c.t && v_time)
        )
      then
        v_unit := v_row.unit_id;
      else
        select f.id into v_unit
        from platform_private.free_units(v_row.product_id, v_row.location_id, v_row.new_period) f(id)
        where not exists (
          select 1 from unnest(v_new_units, v_new_periods, v_new_times) c(u, p, t)
          where c.u = f.id and (c.p && v_row.new_period or c.t && v_time)
        )
          and not platform_private.unit_on_order(p_order_id, f.id, v_time, v_res)
        order by hashtext(f.id::text), f.id
        limit 1;
      end if;
      if v_unit is null then
        return jsonb_build_object(
          'ok', false, 'reason', 'unavailable',
          'rental_id', (select r.rental_id from platform.reservations r where r.id = v_row.reservation_id));
      end if;
      v_blocks := v_blocks || v_row.id;
      v_block_res := v_block_res || v_row.reservation_id;
      v_block_kind := v_block_kind || v_row.kind;
      v_old_units := v_old_units || v_row.unit_id;
      v_old_periods := v_old_periods || v_row.period;
      v_new_units := v_new_units || v_unit;
      v_new_periods := v_new_periods || v_row.new_period;
      v_new_times := v_new_times || v_time;
      v_block_products := v_block_products || v_row.product_id;
      v_block_locations := v_block_locations || v_row.location_id;
    end loop;
  end if;

  -- 3. Locks: products and places, then the old and new units.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  perform platform_private.lock_units(v_old_units || v_new_units);

  -- 4. The order's row; a held order whose hold ran out is settled and kept.
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  if platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp()) then
    return jsonb_build_object('ok', false, 'reason', 'hold_expired');
  end if;

  -- 5. Read again: everything chosen before the locks.
  select o.status, o.currency, o.coupon_id into v_reason, v_currency, v_coupon_id
  from platform.orders o where o.id = p_order_id;
  if v_reason is distinct from v_status or exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) or exists (
    select 1
    from unnest(v_ids, v_was_starts, v_was_ends) t(id, starts_at, ends_at)
    left join platform.rentals n on n.id = t.id
    where n.id is null or n.status = 'canceled'
      or n.starts_at <> t.starts_at or n.ends_at <> t.ends_at
  ) or exists (
    select 1 from platform.reservations r
    where r.rental_id = any (v_ids) and r.state in ('held', 'reserved', 'out', 'returned')
      and (r.id <> all (v_res) or r.state not in ('held', 'reserved'))
  ) or (
    select count(*) from platform.unit_blocks b where b.reservation_id = any (v_res)
  ) <> cardinality(v_blocks) or exists (
    select 1
    from unnest(v_blocks, v_old_units, v_old_periods) t(id, u, p)
    left join platform.unit_blocks b on b.id = t.id
    where b.id is null or b.unit_id <> t.u or b.period <> t.p
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  -- Under the unit locks: each new place is still free (a booking of
  -- another order may have taken it before the locks); each unit is still
  -- the product and place its reservation names, as when it was chosen (a
  -- move_unit() needs the unit's lock: review of PR 100, fix 1); and the
  -- order still has it at no overlapping or touching time (fix 4).
  if exists (
    select 1 from unnest(v_new_units, v_new_periods) t(u, p)
    where not platform_private.unit_free_except(t.u, t.p, v_res)
  ) or exists (
    select 1
    from unnest(v_new_units, v_block_res, v_block_products, v_block_locations)
      t(u, r, product_id, location_id)
    join platform.reservations x on x.id = t.r
    where x.product_id <> t.product_id or x.location_id <> t.location_id
      or not exists (
        select 1 from platform.units u
        where u.id = t.u and u.product_id = t.product_id and u.location_id = t.location_id
      )
  ) or exists (
    select 1 from unnest(v_new_units, v_new_times) t(u, tm)
    where platform_private.unit_on_order(p_order_id, t.u, tm, v_res)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  v_reason := platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', true);
  if v_reason is not null then
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;
  -- The coupon as read before the locks (its amount was decided for it).
  if v_coupon_id is distinct from v_coupon_seen then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;

  perform 1 from platform.units u
  where u.id = any (v_old_units || v_new_units)
  order by u.id
  for key share;

  -- The coupon's row (class 3.5, after the unit rows), and under it whether
  -- the coupon still applies at the amount sent.
  if v_coupon_id is not null then
    select c.active, c.archived_at, c.currency, c.kind, c.amount into v_coupon
    from platform.coupons c where c.id = v_coupon_id
    for update;
    if v_coupon_amount is null or not v_coupon.active or v_coupon.archived_at is not null
      or v_coupon.currency is distinct from v_currency
      or (v_coupon.kind = 'fixed' and v_coupon_amount > v_coupon.amount)
      or not coalesce((
        select s.coupons_enabled from platform.pricing_settings s where s.tenant_id = p_tenant_id
      ), false)
    then
      return jsonb_build_object('ok', false, 'reason', 'coupon_not_valid');
    end if;
  end if;

  -- 6. Write: rentals, reservations, blocks, then the charges.
  begin
    perform 1 from platform.rentals n where n.id = any (v_ids) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_res) order by r.id for update;
    update platform.rentals n
    set starts_at = t.starts_at, ends_at = t.ends_at
    from unnest(v_ids, v_starts, v_ends) t(id, starts_at, ends_at)
    where n.id = t.id;
    update platform.reservations r
    set starts_at = t.starts_at, ends_at = t.ends_at, block_period = p.period
    from unnest(v_ids, v_starts, v_ends) t(id, starts_at, ends_at),
      unnest(v_res, v_res_periods) p(id, period)
    where r.rental_id = t.id and r.id = p.id;
    if cardinality(v_blocks) > 0 then
      -- Holds that have run out on these products go first: their blocks
      -- would meet the new ones at the constraint.
      perform platform_private.expire_holds(p_tenant_id, v_products, v_locations, now());
      delete from platform.unit_blocks b where b.id = any (v_blocks);
      insert into platform.unit_blocks (tenant_id, unit_id, kind, period, reservation_id)
      select p_tenant_id, t.u, t.kind, t.p, t.r
      from unnest(v_new_units, v_new_periods, v_block_kind, v_block_res) t(u, p, kind, r)
      order by hashtext(t.u::text), t.u;
    end if;
    if v_coupon_id is not null then
      update platform.coupon_redemptions x set amount = v_coupon_amount
      where x.tenant_id = p_tenant_id and x.booking_id = p_order_id and x.released_at is null;
      update platform.orders o set coupon_amount = v_coupon_amount where o.id = p_order_id;
    end if;
    perform platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', true, true);
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, p_request -> 'charges',
      platform_private.order_rental_ids(p_tenant_id, p_order_id),
      cardinality(platform_private.order_rental_ids(p_tenant_id, p_order_id)), true,
      array['booking', 'period', 'addition', 'difference']);
    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'change_dates', null,
      jsonb_build_object(
        'coupon_amount', case when v_coupon_id is not null then to_jsonb(v_coupon_amount::text) end,
        'rentals', (
          select jsonb_agg(jsonb_build_object(
            'rental_id', t.id, 'starts_at', t.starts_at, 'ends_at', t.ends_at,
            'was_starts_at', w.starts_at, 'was_ends_at', w.ends_at) order by t.ord)
          from unnest(v_ids, v_starts, v_ends) with ordinality t(id, starts_at, ends_at, ord)
          join unnest(v_ids, v_was_starts, v_was_ends) w(id, starts_at, ends_at) on w.id = t.id),
        'units_changed', (
          select coalesce(jsonb_agg(jsonb_build_object('from', t.o, 'to', t.n)), '[]'::jsonb)
          from unnest(v_old_units, v_new_units) t(o, n) where t.o <> t.n)));
  exception
    when exclusion_violation then
      return jsonb_build_object('ok', false, 'reason', 'unit_taken');
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return platform_private.edit_answer(p_tenant_id, p_order_id)
    || jsonb_build_object(
      'units_changed', (select count(*) from unnest(v_old_units, v_new_units) t(o, n) where t.o <> t.n));
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.change_rental_dates(uuid, uuid, jsonb) from public, anon;
grant execute on function platform.change_rental_dates(uuid, uuid, jsonb)
  to authenticated, service_role;
alter function platform.change_rental_dates(uuid, uuid, jsonb) set lock_timeout = '6s';

-- cancel_rental(): one rental, with the extras booked with it, cancelled on
-- an order that goes on (plan §2.3, §5.3, §6.4 "Credit"). Its stock is given
-- back (blocks from now on deleted, a block that has started clipped at
-- now, as cancel_order does); the rentals are 'canceled'. The order is
-- re-priced by the caller: the replaced charges with no money are voided,
-- one with money stays beside a difference charge (a credit when below 0),
-- which pays the order's other open charges first (§6.4). The coupon is
-- re-decided on what is left: "coupon_amount" is its new amount, or null
-- when it no longer applies (its use is given back); the use is changed
-- under the coupon's row (§5.3).
-- p_request: { "charges", "replace", "coupon_amount" } (any of them).
-- Reasons added: not_cancellable (the rental is out or returned, or the
-- order is archived or canceled), last_rental (nothing of the order would
-- be left: cancel the order), not_found.
create function platform.cancel_rental(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_id uuid,
  p_request jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.order_caller(p_tenant_id, p_order_id, 'cancel', 'cancel');
  v_request jsonb := coalesce(p_request, '{}'::jsonb);
  v_key text;
  v_status text;
  v_currency text;
  v_rentals uuid[];
  v_target uuid[];
  v_units uuid[];
  v_locked uuid[];
  v_amount_sent boolean;
  v_amount bigint;
  v_redemption record;
  v_order record;
  v_reason text;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null or jsonb_typeof(v_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_request) loop
    if v_key not in ('charges', 'replace', 'coupon_amount') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_amount_sent := v_request ? 'coupon_amount';
  v_amount := platform_private.json_whole(v_request, 'coupon_amount', 'invalid_request');
  if v_amount_sent and v_amount is not null and v_amount < 1 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  perform platform_private.edit_charges(
    p_tenant_id, p_order_id, v_request, array['booking', 'period', 'addition', 'difference']);
  if not exists (
    select 1 from platform.rentals n
    where n.id = p_rental_id and n.tenant_id = p_tenant_id and n.order_id = p_order_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- 1. Unlocked: the rental and its extras, and their reservations.
  select coalesce(array_agg(n.id order by n.id), '{}') into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status <> 'canceled'
    and (n.id = p_rental_id or n.parent_rental_id = p_rental_id);
  if p_rental_id <> all (v_rentals) then
    return jsonb_build_object('ok', false, 'reason', 'not_cancellable');
  end if;
  select coalesce(array_agg(r.id order by r.id), '{}') into v_target
  from platform.reservations r
  where r.rental_id = any (v_rentals) and r.state in ('held', 'reserved', 'out', 'returned');

  -- 2. Locks.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select coalesce(array_agg(distinct b.unit_id), '{}') into v_units
  from platform.unit_blocks b where b.reservation_id = any (v_target);
  perform platform_private.lock_units(v_units);

  -- 3. The order's row; the unit rows (class 3.2); then the coupon's row
  -- (3.5), before the reservations (review of PR 100, fix 5: §4.2).
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  perform 1 from platform.units u where u.id = any (v_units) order by u.id for key share;
  perform 1 from platform.coupons c
  where c.id in (
    select x.coupon_id from platform.coupon_redemptions x
    where x.tenant_id = p_tenant_id and x.booking_id = p_order_id and x.released_at is null
  )
  order by c.id
  for update;
  -- A hold that has run out is settled; the cancel carries on from it.
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());

  -- 4. Read again under the order's row.
  select o.status, o.currency, o.coupon_id, o.coupon_amount into v_order
  from platform.orders o where o.id = p_order_id;
  v_status := v_order.status;
  v_currency := v_order.currency;
  if v_status not in ('draft', 'new', 'booked') then
    return jsonb_build_object('ok', false, 'reason', 'not_cancellable');
  end if;
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) or v_rentals is distinct from (
    select coalesce(array_agg(n.id order by n.id), '{}')
    from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status <> 'canceled'
      and (n.id = p_rental_id or n.parent_rental_id = p_rental_id)
  ) or exists (
    select 1 from platform.reservations r
    where r.rental_id = any (v_rentals) and r.state in ('held', 'reserved', 'out', 'returned')
      and r.id <> all (v_target)
  ) or exists (
    -- A block on a unit not locked above. Fewer blocks than read (a hold
    -- that ran out, released by the sweep meanwhile) need no lock.
    select 1 from platform.unit_blocks b
    where b.reservation_id = any (v_target) and b.unit_id <> all (v_units)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if exists (
    select 1 from platform.reservations r
    where r.id = any (v_target) and r.state in ('out', 'returned')
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_cancellable');
  end if;
  if not exists (
    select 1 from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status <> 'canceled'
      and n.id <> all (v_rentals)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'last_rental');
  end if;
  v_reason := platform_private.replace_charges(p_tenant_id, p_order_id, v_request -> 'replace', true);
  if v_reason is not null then
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;
  if v_amount_sent and v_amount is not null and v_order.coupon_id is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  -- Under the coupon's row: a fixed coupon never takes more than its amount,
  -- as reserve_core and the swap check (review of PR 100, fix 8).
  if v_amount_sent and v_amount is not null and exists (
    select 1 from platform.coupons c
    where c.id = v_order.coupon_id and c.kind = 'fixed' and v_amount > c.amount
  ) then
    return jsonb_build_object('ok', false, 'reason', 'coupon_not_valid');
  end if;

  -- 5. Write: rentals, reservations, blocks, the coupon's use, charges.
  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_target) order by r.id for update;
    delete from platform.unit_blocks b
    where b.reservation_id = any (v_target) and lower(b.period) >= now();
    update platform.unit_blocks b
    set period = tstzrange(lower(b.period), now(), '[)')
    where b.reservation_id = any (v_target)
      and (upper_inf(b.period) or upper(b.period) > now());
    update platform.reservations r
    set state = 'cancelled', hold_expires_at = null
    where r.id = any (v_target) and r.state in ('held', 'reserved');
    update platform.rentals n set status = 'canceled' where n.id = any (v_rentals);

    if v_amount_sent then
      select x.id into v_redemption
      from platform.coupon_redemptions x
      where x.tenant_id = p_tenant_id and x.booking_id = p_order_id and x.released_at is null
      order by x.id limit 1;
      if v_amount is null then
        update platform.coupon_redemptions x set released_at = now()
        where x.tenant_id = p_tenant_id and x.booking_id = p_order_id and x.released_at is null;
        update platform.orders o set coupon_id = null, coupon_amount = null where o.id = p_order_id;
      else
        update platform.coupon_redemptions x set amount = v_amount
        where x.tenant_id = p_tenant_id and x.booking_id = p_order_id and x.released_at is null;
        update platform.orders o set coupon_amount = v_amount where o.id = p_order_id;
      end if;
    end if;

    perform platform_private.replace_charges(p_tenant_id, p_order_id, v_request -> 'replace', true, true);
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, v_request -> 'charges',
      platform_private.order_rental_ids(p_tenant_id, p_order_id),
      cardinality(platform_private.order_rental_ids(p_tenant_id, p_order_id)), true,
      array['booking', 'period', 'addition', 'difference']);
    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'cancel_rental', null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_target),
        'unit_ids', to_jsonb(v_units),
        'coupon_amount', case when v_amount_sent then to_jsonb(v_amount::text) end));
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return platform_private.edit_answer(p_tenant_id, p_order_id)
    || jsonb_build_object('rental_ids', to_jsonb(v_rentals));
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.cancel_rental(uuid, uuid, uuid, jsonb) from public, anon;
grant execute on function platform.cancel_rental(uuid, uuid, uuid, jsonb)
  to authenticated, service_role;
alter function platform.cancel_rental(uuid, uuid, uuid, jsonb) set lock_timeout = '6s';

-- unreserve_order(): a booked order with nothing out or returned goes back
-- to a draft (plan §2.3): its blocks are released (a block that has started
-- is clipped at now), its reservations cancelled, its rentals drafts again,
-- its coupon's use given back (the coupon stays recorded on the order, and
-- hold_order or reserve_order take it again). Its charges and lines are
-- kept. A member's, on a counter or phone order: an online order is never
-- a draft (drafts are staff's).
-- Reasons added: not_booked, picked_up (something is out or returned).
create function platform.unreserve_order(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.order_caller(p_tenant_id, p_order_id, 'reserve', 'members');
  v_target uuid[];
  v_units uuid[];
  v_locked uuid[];
  v_status text;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if exists (
    select 1 from platform.orders o
    where o.id = p_order_id and o.channel in ('booking_page', 'marketplace', 'api')
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select coalesce(array_agg(r.id order by r.id), '{}') into v_target
  from platform.reservations r where r.id = any (v_locked);
  select coalesce(array_agg(distinct b.unit_id), '{}') into v_units
  from platform.unit_blocks b where b.reservation_id = any (v_target);
  perform platform_private.lock_units(v_units);

  -- The order's row, the unit rows, then the coupon's row (§4.2; review of
  -- PR 100, fix 5).
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  perform 1 from platform.units u where u.id = any (v_units) order by u.id for key share;
  perform 1 from platform.coupons c
  where c.id in (
    select x.coupon_id from platform.coupon_redemptions x
    where x.tenant_id = p_tenant_id and x.booking_id = p_order_id and x.released_at is null
  )
  order by c.id
  for update;
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());

  select o.status into v_status from platform.orders o where o.id = p_order_id;
  if v_status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_booked');
  end if;
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) or exists (
    -- A block on a unit not locked above. Fewer blocks than read (a hold
    -- that ran out, released by the sweep meanwhile) need no lock.
    select 1 from platform.unit_blocks b
    where b.reservation_id = any (v_target) and b.unit_id <> all (v_units)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('out', 'returned')
  ) or exists (
    select 1 from platform.stock_movements m
    join platform.order_lines l on l.id = m.order_line_id
    where l.order_id = p_order_id
    having coalesce(sum(m.quantity), 0) <> 0
  ) then
    return jsonb_build_object('ok', false, 'reason', 'picked_up');
  end if;

  perform 1 from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
  order by n.id
  for no key update;
  perform 1 from platform.reservations r where r.id = any (v_target) order by r.id for update;

  delete from platform.unit_blocks b
  where b.reservation_id = any (v_target) and lower(b.period) >= now();
  update platform.unit_blocks b
  set period = tstzrange(lower(b.period), now(), '[)')
  where b.reservation_id = any (v_target)
    and (upper_inf(b.period) or upper(b.period) > now());
  update platform.reservations r set state = 'cancelled', hold_expires_at = null
  where r.id = any (v_target);
  update platform.rentals n set status = 'draft'
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked';
  update platform.orders o set status = 'draft', hold_expires_at = null where o.id = p_order_id;
  perform platform_private.release_coupon_use(p_tenant_id, p_order_id);
  perform platform_private.audit(
    p_tenant_id, 'bookings', p_order_id::text, 'unreserve', null,
    jsonb_build_object('reservation_ids', to_jsonb(v_target), 'unit_ids', to_jsonb(v_units)));
  return platform_private.edit_answer(p_tenant_id, p_order_id);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.unreserve_order(uuid, uuid) from public, anon, service_role;
grant execute on function platform.unreserve_order(uuid, uuid) to authenticated;
alter function platform.unreserve_order(uuid, uuid) set lock_timeout = '6s';

-- restore_order(): a canceled order back to a draft (plan §2.3). What its
-- cancel took comes back, and only that: the rentals and charges whose
-- canceled_at / voided_at is the order's canceled_at (one transaction's
-- now()). The charges are un-voided (plan §6.4: each starts from 0 and the
-- credit routine pays it again from what is still unplaced; if the credit
-- was refunded meanwhile it is simply open). cancelled_by, cancel_reason and
-- no_show are cleared together (the table checks of stage 4). Nothing is
-- reserved: hold_order or reserve_order do that. Who may: as cancel_order.
-- Reasons added: not_canceled, not_restorable (an online hold that ran out:
-- the server's, never a draft); not_allowed (an online order, for a member).
create function platform.restore_order(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.order_caller(p_tenant_id, p_order_id, 'cancel', 'cancel');
  v_locked uuid[];
  v_order record;
  v_rentals uuid[];
  v_charges uuid[];
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  -- An online order restored by a member would be a draft nobody can use:
  -- reserve_order answers not_allowed for an online channel. As
  -- unreserve_order (Mark, 1 Dec 2026; review of PR 100, fix 6).
  if platform_private.app_role() is distinct from 'service_role' and exists (
    select 1 from platform.orders o
    where o.id = p_order_id and o.channel in ('booking_page', 'marketplace', 'api')
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());
  select o.status, o.cancel_reason, o.canceled_at into v_order
  from platform.orders o where o.id = p_order_id;
  if v_order.status <> 'canceled' then
    return jsonb_build_object('ok', false, 'reason', 'not_canceled');
  end if;
  if v_order.cancel_reason = 'expired' or v_order.canceled_at is null then
    return jsonb_build_object('ok', false, 'reason', 'not_restorable');
  end if;

  select coalesce(array_agg(n.id order by n.id), '{}') into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'canceled'
    and n.canceled_at = v_order.canceled_at;
  select coalesce(array_agg(c.id order by c.id), '{}') into v_charges
  from platform.order_charges c
  where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status = 'void'
    and c.voided_at = v_order.canceled_at;

  perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
  update platform.rentals n set status = 'draft' where n.id = any (v_rentals);
  update platform.orders o
  set status = 'draft', cancelled_by = null, cancel_reason = null, no_show = false,
    canceled_at = null
  where o.id = p_order_id;
  -- Un-voided in one statement: the credit trigger runs once.
  update platform.order_charges c set status = 'open' where c.id = any (v_charges);
  perform platform_private.audit(
    p_tenant_id, 'bookings', p_order_id::text, 'restore', null,
    jsonb_build_object('rental_ids', to_jsonb(v_rentals), 'charge_ids', to_jsonb(v_charges)));
  return platform_private.edit_answer(p_tenant_id, p_order_id)
    || jsonb_build_object('rental_ids', to_jsonb(v_rentals), 'charge_ids', to_jsonb(v_charges));
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.restore_order(uuid, uuid) from public, anon;
grant execute on function platform.restore_order(uuid, uuid) to authenticated, service_role;
alter function platform.restore_order(uuid, uuid) set lock_timeout = '6s';

-- swap_order_coupon(): another coupon (or none) on a held or draft order
-- (plan §5.2). Prices are worked out first (the caller's quote); then, in
-- the §4.2 order, the order's row, then BOTH coupon rows, old and new, `for
-- update`, in id order. On a held order the old use is given back first,
-- then the new coupon's uses are counted under its row and its use written;
-- a draft holds no use, so only the coupon recorded on the order changes.
-- The charge is re-priced (replace_charges(): voided when it holds no
-- money, else a difference beside it). A refusal leaves the old use and
-- charge as they were. Swapping to the same coupon gives its use back and
-- takes it again (a new amount).
-- p_request: { "coupon": { "coupon_id", "amount" } | null, "charges", "replace" }
-- Reasons added: not_editable (not held or a draft), coupon_not_valid,
-- coupon_used_up, customer_needed.
create function platform.swap_order_coupon(p_tenant_id uuid, p_order_id uuid, p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.order_caller(p_tenant_id, p_order_id, 'reserve', 'channel');
  v_key text;
  v_coupon_id uuid;
  v_amount bigint;
  v_found record;
  v_status text;
  v_order record;
  v_locked uuid[];
  v_old uuid;
  v_coupon record;
  v_uses record;
  v_reason text;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_request is null or jsonb_typeof(p_request) <> 'object' or not p_request ? 'coupon' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('coupon', 'charges', 'replace') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if jsonb_typeof(p_request -> 'coupon') <> 'null' then
    if jsonb_typeof(p_request -> 'coupon') <> 'object' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    for v_key in select jsonb_object_keys(p_request -> 'coupon') loop
      if v_key not in ('coupon_id', 'amount') then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end loop;
    v_coupon_id := platform_private.json_uuid(p_request -> 'coupon', 'coupon_id', 'invalid_request');
    v_amount := platform_private.json_whole(p_request -> 'coupon', 'amount', 'invalid_request');
    if v_coupon_id is null or v_amount is null or v_amount < 1 then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  perform platform_private.edit_charges(
    p_tenant_id, p_order_id, p_request, array['booking', 'period', 'addition', 'difference']);
  select o.status, o.channel into v_found from platform.orders o where o.id = p_order_id;
  if v_coupon_id is not null and (v_found.channel = 'api' or not exists (
    select 1 from platform.coupons c where c.id = v_coupon_id and c.tenant_id = p_tenant_id
  )) then
    return jsonb_build_object('ok', false, 'reason', 'coupon_not_valid');
  end if;
  if v_found.status not in ('new', 'draft') then
    return jsonb_build_object('ok', false, 'reason', 'not_editable');
  end if;

  -- Locks: the order's live reservations' products and places; no unit.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  if platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp()) then
    return jsonb_build_object('ok', false, 'reason', 'hold_expired');
  end if;
  select o.status, o.customer_id, o.currency into v_order
  from platform.orders o where o.id = p_order_id;
  v_status := v_order.status;
  if v_status is distinct from v_found.status or exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  v_reason := platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', true);
  if v_reason is not null then
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;

  -- Both coupons' rows, old and new, in id order (plan §4.2, class 3.5).
  select x.coupon_id into v_old
  from platform.coupon_redemptions x
  where x.tenant_id = p_tenant_id and x.booking_id = p_order_id and x.released_at is null
  order by x.id limit 1;
  perform 1 from platform.coupons c
  where c.id in (v_old, v_coupon_id)
  order by c.id
  for update;

  begin
    -- The old use first.
    update platform.coupon_redemptions x set released_at = now()
    where x.tenant_id = p_tenant_id and x.booking_id = p_order_id and x.released_at is null;
    if v_coupon_id is not null then
      select c.active, c.archived_at, c.currency, c.kind, c.amount,
        c.max_uses, c.max_uses_per_customer
      into v_coupon
      from platform.coupons c where c.id = v_coupon_id;
      if not v_coupon.active or v_coupon.archived_at is not null
        or v_coupon.currency is distinct from v_order.currency
        or (v_coupon.kind = 'fixed' and v_amount > v_coupon.amount)
        or not coalesce((
          select s.coupons_enabled from platform.pricing_settings s where s.tenant_id = p_tenant_id
        ), false)
      then
        raise exception 'coupon_not_valid' using errcode = 'P0001';
      end if;
      if v_status = 'new' then
        if v_coupon.max_uses_per_customer is not null and v_order.customer_id is null then
          raise exception 'customer_needed' using errcode = 'P0001';
        end if;
        if v_coupon.max_uses is not null or v_coupon.max_uses_per_customer is not null then
          select u.total, u.customer into v_uses
          from platform_private.coupon_uses(v_coupon_id, v_order.customer_id, null) u;
          if v_uses.total >= v_coupon.max_uses
            or v_uses.customer >= v_coupon.max_uses_per_customer
          then
            raise exception 'coupon_used_up' using errcode = 'P0001';
          end if;
        end if;
        insert into platform.coupon_redemptions (
          tenant_id, coupon_id, booking_id, customer_id, amount
        )
        values (p_tenant_id, v_coupon_id, p_order_id, v_order.customer_id, v_amount);
      end if;
    end if;
    update platform.orders o set coupon_id = v_coupon_id, coupon_amount = v_amount
    where o.id = p_order_id;
    perform platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', true, true);
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_order.currency, p_request -> 'charges',
      platform_private.order_rental_ids(p_tenant_id, p_order_id),
      cardinality(platform_private.order_rental_ids(p_tenant_id, p_order_id)), true,
      array['booking', 'period', 'addition', 'difference']);
    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'swap_coupon', null,
      jsonb_build_object(
        'from', v_old, 'to', v_coupon_id,
        'amount', case when v_amount is null then null else v_amount::text end));
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;
  return platform_private.edit_answer(p_tenant_id, p_order_id);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.swap_order_coupon(uuid, uuid, jsonb) from public, anon;
grant execute on function platform.swap_order_coupon(uuid, uuid, jsonb)
  to authenticated, service_role;
alter function platform.swap_order_coupon(uuid, uuid, jsonb) set lock_timeout = '6s';

-- 7. cancel_order --------------------------------------------------------------------------------
-- As stage 4 left it (guard above), with the no-show rule's pickup time read
-- again under the order's row (§14, stage 4): it is read before any lock to
-- answer too_early_for_no_show at once, and dates now change through
-- change_rental_dates(), which takes the same row. Once the cancel holds the
-- row, the pickup time of the rentals it cancelled (canceled_at = now()) and
-- of any left is read again; if it is not what was judged, the cancel is
-- undone (an inner block) and answered try_again.
create or replace function platform.cancel_order(
  p_tenant_id uuid,
  p_order_id uuid,
  p_cancelled_by text default null,
  p_cancel_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.order_caller(p_tenant_id, p_order_id, 'cancel', 'cancel');
  v_by text;
  v_reason text;
  v_order record;
  v_pickup timestamptz;
  v_judged boolean := false;
  v_answer jsonb;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  v_by := coalesce(p_cancelled_by,
    case when platform_private.app_role() is not distinct from 'service_role'
      then 'customer' else 'shop' end);
  v_reason := coalesce(p_cancel_reason,
    case when v_by = 'customer' then 'customer_request' else 'shop_request' end);
  if v_by not in ('customer', 'shop')
    or v_reason not in ('customer_request', 'shop_request', 'no_show', 'other')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_reason = 'no_show' then
    select o.channel, t.late_return_grace_minutes as grace into v_order
    from platform.orders o
    join platform.tenants t on t.id = o.tenant_id
    where o.id = p_order_id;
    if v_order.channel = 'marketplace' then
      select min(n.starts_at) into v_pickup
      from platform.rentals n
      where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status <> 'canceled';
      if v_pickup is null
        or clock_timestamp() < v_pickup + make_interval(mins => v_order.grace)
      then
        return jsonb_build_object('ok', false, 'reason', 'too_early_for_no_show');
      end if;
      v_judged := true;
    end if;
  end if;
  begin
    v_answer := platform_private.cancel_reservation(p_tenant_id, p_order_id, null, v_by, v_reason);
    if v_judged and (v_answer ->> 'ok')::boolean and (
      select min(n.starts_at) from platform.rentals n
      where n.tenant_id = p_tenant_id and n.order_id = p_order_id
        and (n.status <> 'canceled' or n.canceled_at = now())
    ) is distinct from v_pickup then
      raise exception 'pickup_moved' using errcode = 'RSV04';
    end if;
  exception
    when sqlstate 'RSV04' then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
  end;
  return v_answer;
end;
$function$;

alter function platform.cancel_order(uuid, uuid, text, text) set lock_timeout = '6s';
