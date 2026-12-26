-- Undo payment (documents-and-emails.md, part 2.2). MONEY.
--
-- Staff typed 5,000 instead of 500. platform.undo_payment() takes one entry
-- back whole, so that the books are as if it had never been typed: the money
-- received, the charges it paid, the drawer, the sales of the day, and its
-- paper. The ledger stays append-only: the entry stays, and a second row,
-- marked typed_wrong, takes back exactly what the first one did.
--
--   a payment          a "refund" row that names it, whole, the same way of
--                      paying, with the payment's own VAT, and allocations
--                      that take back its own, charge by charge. Never
--                      through record_refund(), which gives back the order's
--                      credit first and so another payment's money.
--   a deposit taken    a "deposit_out" row that names it, whole. The deposit
--   (deposit_in)       rule then asks for the deposit again by itself.
--
-- A press that stored rental and deposit (take_order_money()) made two rows:
-- each is undone by itself. No refund and no deposit given back is undone.
--
-- Its live paper is canceled. No credit note, no refund receipt, no slip for
-- the row that undoes it, and nothing is "missing": paper_due().
--
-- WHO AND WHEN (platform_private.undo_refusal(), the one place): an owner or
-- a manager; the entry's own business day at the order's place; before the
-- cash close; typed by staff, never a provider's; not made from a kept
-- deposit; nothing refunded, written off, charged back, given back or kept
-- from it; its credit not used elsewhere; the order not archived.
--
-- LOCKS. The order's row (for no key update), then the row of the order's
-- place (for no key update), the one lock a cash close takes: an undo and a
-- close of that place take turns, and "is it counted?" and "is it still
-- today?" are asked only with both in hand. Nothing that holds a location's
-- row waits for an order's row. Then the ledger's rows, and last the paper's
-- own row (its update). No number is taken.
--
-- RE-CREATED, bodies alone, each behind a guard:
--   platform_private.paper_due()       an undone deposit and the row that
--                                      undoes it get no paper either
--   platform_private.order_deposits()  an undone deposit was never taken
--   platform.order_history()           says which row is an undo
--   platform.sales_summary()           "Orders that paid" leaves out a payment
--                                      that was undone; no amount changes
-- Widened: payments_typed_wrong_check, to a deposit_out row.

-- 0. lock_timeout, and what this migration expects to find --------------------------------------
do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in select * from (values
    ('platform_private.paper_due(uuid,uuid)', 'd93e6b5220893a54b71da14d42ac1b6b'),
    ('platform_private.order_deposits(uuid,uuid)', '40aa15de8bfc24066a35fea909d84b17'),
    ('platform.order_history(uuid,uuid)', '7bfc723ec6177866448ed6ae547f994c'),
    ('platform.sales_summary(uuid,jsonb)', 'f9113970878a390e6fce1f6e005c4d08')) f(name, body)
  loop
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.body then
      raise exception 'undo-payment: % is not the newest body (md5 %)', v.name, v_md5;
    end if;
  end loop;
  if to_regprocedure('platform.undo_payment(uuid,jsonb)') is not null then
    raise exception 'undo-payment: platform.undo_payment() is there already';
  end if;
  if exists (select 1 from platform.payments p where p.typed_wrong) then
    raise exception 'undo-payment: a row is marked typed_wrong already, and nothing wrote that mark';
  end if;
end;
$guard$;

create temporary table undo_payment_before on commit drop as
select p.oid, p.prosecdef, p.provolatile, p.proowner, p.proacl::text as acl, p.proconfig
from pg_proc p
where p.oid = any (array[
  to_regprocedure('platform_private.paper_due(uuid,uuid)'),
  to_regprocedure('platform_private.order_deposits(uuid,uuid)'),
  to_regprocedure('platform.order_history(uuid,uuid)'),
  to_regprocedure('platform.sales_summary(uuid,jsonb)')]);

-- 1. The mark, on a deposit given back too ------------------------------------------------------
alter table platform.payments
  drop constraint payments_typed_wrong_check,
  add constraint payments_typed_wrong_check
    check (not typed_wrong or kind in ('refund', 'deposit_out'));

comment on column platform.payments.typed_wrong is
  'A refund or deposit_out row that undoes an entry typed wrong (platform.undo_payment(), its one writer). It gets no paper, and the entry it names is not missing one.';

-- One undo of an entry, whatever happens.
create unique index payments_one_undo on platform.payments (
  tenant_id, coalesce(refunds_payment_id, deposit_source_id)) where typed_wrong;

-- 2. The four bodies ---------------------------------------------------------------------------
-- paper_due(): as it stood (20270101003220), with deposits.
create or replace function platform_private.paper_due(p_tenant_id uuid, p_payment_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_row platform.payments%rowtype;
  v_on timestamptz;
  v_registered boolean;
  v_channel text;
  v_of text;
begin
  select * into v_row from platform.payments p
  where p.tenant_id = p_tenant_id and p.id = p_payment_id;
  if not found then
    return 'none';
  end if;
  select s.on_since, s.vat_registered into v_on, v_registered
  from platform.document_settings s where s.tenant_id = p_tenant_id;
  if v_on is null or v_row.created_at < v_on then
    return 'before_switch';
  end if;
  if v_row.kind not in ('payment', 'refund', 'deposit_in', 'deposit_out')
    or v_row.typed_wrong
  then
    return 'none';
  end if;
  if v_row.kind in ('payment', 'deposit_in') and exists (
    select 1 from platform.payments u
    where u.tenant_id = p_tenant_id and u.order_id = v_row.order_id and u.typed_wrong
      and coalesce(u.refunds_payment_id, u.deposit_source_id) = v_row.id
  ) then
    return 'undone';
  end if;
  if v_row.kind in ('refund', 'deposit_out') and exists (
    select 1 from platform.payments v
    where v.tenant_id = p_tenant_id and v.kind = 'reversal'
      and v.reverses_payment_id = v_row.id
  ) then
    return 'reversed';
  end if;
  select o.channel into v_channel from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = v_row.order_id;
  if v_channel = 'marketplace' then
    return 'marketplace';
  end if;
  if exists (
    select 1 from platform.order_buyers b
    where b.tenant_id = p_tenant_id and b.order_id = v_row.order_id and b.withholds_tax
  ) then
    return 'withholds_tax';
  end if;

  if v_row.kind = 'payment' then
    return case
      when v_registered and exists (
        select 1 from jsonb_array_elements(coalesce(v_row.rate_groups, '[]'::jsonb)) g(value)
        where (g.value ->> 'rate_bp')::integer > 0 and (g.value ->> 'gross')::bigint > 0)
      then 'TI' else 'RC'
    end;
  end if;
  if v_row.kind = 'deposit_in' then
    return 'DP';
  end if;

  -- A refund, or a deposit given back: by the paper of the row it names,
  -- else by what that row is due.
  select d.kind into v_of
  from platform.documents d
  where d.tenant_id = p_tenant_id
    and d.payment_id = coalesce(v_row.refunds_payment_id, v_row.deposit_source_id)
    and d.kind in ('TI', 'RC', 'DP')
  order by (d.status = 'issued') desc, d.created_at desc, d.id
  limit 1;
  if not found then
    v_of := platform_private.paper_due(
      p_tenant_id, coalesce(v_row.refunds_payment_id, v_row.deposit_source_id));
  end if;
  return case
    when v_row.kind = 'refund' and v_of = 'TI' then case
      when exists (
        select 1 from jsonb_array_elements(coalesce(v_row.rate_groups, '[]'::jsonb)) g(value)
        where (g.value ->> 'rate_bp')::integer > 0 and (g.value ->> 'gross')::bigint > 0)
      then 'CN' else 'RF' end
    when v_row.kind = 'refund' and v_of = 'RC' then 'RF'
    when v_row.kind = 'deposit_out' and v_of = 'DP' then 'DR'
    -- The row it names gets no paper (recorded before the switch, a card
    -- hold): neither does this one, for the same reason.
    when v_of in ('before_switch', 'undone', 'marketplace', 'withholds_tax') then v_of
    else 'none'
  end;
end;
$function$;

-- order_deposits(): as it stood (20270101003740), less what was undone.
create or replace function platform_private.order_deposits(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  with recursive undone as (
    select v.reverses_payment_id as id
    from platform.payments v
    where v.tenant_id = p_tenant_id and v.order_id = p_order_id and v.kind = 'reversal'
  ),
  sources as (
    select d.id, d.kind, d.amount, d.method, d.received_at, d.created_at,
      d.deposit_covers as covers,
      platform_private.deposit_left(d.id) as left_now
    from platform.payments d
    where d.tenant_id = p_tenant_id and d.order_id = p_order_id
      and d.kind in ('deposit_in', 'deposit_hold')
      and d.id not in (select u.id from undone u where u.id is not null)
      -- Typed wrong and undone (undo_payment()): it was never taken.
      and not exists (
        select 1 from platform.payments w
        where w.tenant_id = p_tenant_id and w.order_id = p_order_id
          and w.deposit_source_id = d.id and w.typed_wrong)
  ),
  events as (
    select s.id as source_id,
      case s.kind when 'deposit_hold' then 'held' else 'charged' end as type,
      s.received_at as at, s.created_at, s.amount, s.id as row_id, null::text as kind
    from sources s
    union all
    select x.deposit_source_id,
      case x.kind
        when 'deposit_release' then case when x.source = 'system' then 'expired' else 'released' end
        when 'deposit_out' then 'refunded'
        when 'deposit_capture' then 'kept'
      end,
      x.received_at, x.created_at, x.amount, x.id, x.kind
    from platform.payments x
    join sources s on s.id = x.deposit_source_id
    where x.tenant_id = p_tenant_id and x.order_id = p_order_id
      and x.kind in ('deposit_release', 'deposit_out', 'deposit_capture')
      and x.id not in (select u.id from undone u where u.id is not null)
  ),
  asked as (
    select platform_private.deposits_required(p_tenant_id, p_order_id) as j
  ),
  -- Each entry's covers, split: still in hand; kept; and, of a hold, ended.
  -- Money given back is in none of them.
  split as (
    select s.id, s.kind, s.created_at, s.covers,
      least(s.covers, s.left_now) as firm,
      least(s.covers, s.left_now + coalesce((
        select sum(e.amount) from events e
        where e.source_id = s.id and e.kind = 'deposit_capture'), 0)) as firm_and_kept,
      (select max(e.created_at) from events e
        where e.source_id = s.id and e.kind = 'deposit_release') as ended_at
    from sources s
  ),
  limited as (
    select s.id, 'kept' as part, s.firm_and_kept - s.firm as amount, s.created_at as at,
      coalesce((
        select sum(f.firm) from split f
        where not exists (
          select 1 from platform.rentals n
          where n.tenant_id = p_tenant_id and n.order_id = p_order_id
            and n.created_at > s.created_at and n.created_at <= f.created_at)), 0) as less
    from split s
    union all
    select s.id, 'ended', s.covers - s.firm_and_kept, s.ended_at, 0
    from split s
    where s.kind = 'deposit_hold'
  ),
  parts as (
    select row_number() over (order by l.at, l.part, l.id) as i,
      l.amount::bigint as amount, l.less::bigint as less, b.rentals
    from limited l
    cross join lateral (
      select coalesce(array_agg(n.id order by n.position, n.id), '{}') as rentals
      from platform.rentals n
      where n.tenant_id = p_tenant_id and n.order_id = p_order_id
        and n.status <> 'canceled' and n.returned_at is null
        and n.created_at <= l.at) b
    where l.amount > 0
  ),
  capped as (
    select p.i, p.amount,
      coalesce((
        select sum((r.value ->> 'amount')::bigint)
        from jsonb_array_elements(a.j -> 'required') r
        where (r.value ->> 'rental_id')::uuid = any (p.rentals)), 0)
      -- The order's own (per order, a percentage) is no bike's: it counts as
      -- covered while any bike is out or reserved. Once none is, it asks 0.
      + (a.j ->> 'order_required')::bigint
      - p.less as most
    from parts p, asked a
  ),
  run as (
    select 0::bigint as i, 0::numeric as so_far
    union all
    select c.i, greatest(r.so_far, least(r.so_far + c.amount, c.most))
    from run r
    join capped c on c.i = r.i + 1
  ),
  sums as (
    select
      coalesce((
        select sum(s.left_now) from sources s where s.kind = 'deposit_in'), 0) as held,
      coalesce((
        select sum(s.left_now) from sources s where s.kind = 'deposit_hold'), 0) as holds_open,
      coalesce((select sum(s.firm) from split s), 0) as firm,
      (select max(r.so_far) from run r) as from_parts
  )
  select a.j
    || jsonb_build_object(
    'taken', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', s.id,
          'mode', case s.kind when 'deposit_hold' then 'hold' else 'charge' end,
          'method', s.method,
          'amount', s.amount,
          'left', s.left_now,
          'covers', s.covers,
          'events', (
            select jsonb_agg(jsonb_build_object('type', e.type, 'at', e.at, 'amount', e.amount)
              order by e.at, e.created_at, e.row_id)
            from events e where e.source_id = s.id))
        order by s.received_at, s.created_at, s.id)
      from sources s), '[]'::jsonb),
    'coverage', jsonb_build_object(
      'firm', t.firm,
      'parts', coalesce((
        select jsonb_agg(jsonb_build_object(
          'amount', p.amount, 'rentals', to_jsonb(p.rentals), 'less', p.less) order by p.i)
        from parts p), '[]'::jsonb)),
    'held', t.held,
    'holds_open', t.holds_open,
    'covered', t.firm + t.from_parts,
    'due', greatest(
      (a.j ->> 'required_total')::bigint
        - greatest(t.firm + t.from_parts, t.held + t.holds_open), 0))
  from asked a, sums t;
$function$;

-- order_history(): as it stood (20270101003740), and "typed_wrong".
create or replace function platform.order_history(p_tenant_id uuid, p_order_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '6s'
AS $function$
begin
  if not platform_private.reads_orders(platform_private.read_role(p_tenant_id)) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if not exists (
    select 1 from platform.orders o where o.id = p_order_id and o.tenant_id = p_tenant_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object('ok', true, 'events', coalesce((
    select jsonb_agg(jsonb_build_object(
        'at', e.at, 'event', e.event, 'by', platform_private.person_name(e.actor),
        'detail', e.detail)
      order by e.at, e.k, e.id)
    from (
      select a.at, 1 as k, a.id::text as id, a.actor, a.action as event,
        jsonb_strip_nulls(jsonb_build_object(
          'status', a.after ->> 'status',
          'cancelled_by', a.after ->> 'cancelled_by',
          'cancel_reason', a.after ->> 'cancel_reason',
          'was_returned_at', a.after -> 'was_returned_at',
          'returned_at', a.after -> 'returned_at',
          'reason', a.after ->> 'reason',
          'late', a.after -> 'late',
          'waived', a.after -> 'waived',
          'waive_reason', a.after ->> 'waive_reason',
          -- A late return with no late charge because the booking was free
          -- (charge rules decision H, issue 163): return_rental() and
          -- edit_return_time() record it; the History card says so.
          'free_booking', a.after -> 'free_booking',
          'with_money', a.after -> 'with_money',
          -- change_late_charge (CR3b): what the late charges came to, and come to.
          'was_amount', case when a.action = 'change_late_charge' then a.after -> 'was_amount' end,
          -- An extra charge typed by staff (20270101002950): its amount and
          -- which charge; "reason" above is its code, never the typed note.
          'amount', case when a.action in ('change_late_charge', 'add_staff_charge', 'void_staff_charge', 'set_deposit')
            then a.after -> 'amount' end,
          -- The deposit's pencil (the deposit rule): which choice, and above
          -- in "amount" what the order asks after it.
          'deposit_mode', case when a.action = 'set_deposit' then a.after ->> 'mode' end,
          'charge_id', case when a.action in ('add_staff_charge', 'void_staff_charge')
            then a.after -> 'charge_id' end,
          'customer_changed', a.after -> 'customer_changed',
          'notes_changed', a.after -> 'notes_changed',
          'coupon_amount', a.after -> 'coupon_amount',
          'channel', case when a.action in ('draft', 'reserve') then a.after ->> 'channel' end,
          -- A hold and a reserve both record the action "reserve" (issue
          -- 333, point 6): the row's "hold" as recorded, true for a hold
          -- and false for a reserve; absent on a row written before the key
          -- and on every other event (jsonb_strip_nulls leaves it out).
          'hold', case when a.action = 'reserve' then a.after -> 'hold' end,
          'rental_ids', a.after -> 'rental_ids',
          'rental_id', a.after -> 'rental_id',
          -- change_dates: each rental's old and new dates.
          'rentals', case when a.action = 'change_dates' then (
            select jsonb_agg(jsonb_build_object(
                'rental_id', x.value -> 'rental_id',
                'starts_at', x.value -> 'starts_at', 'ends_at', x.value -> 'ends_at',
                'was_starts_at', x.value -> 'was_starts_at',
                'was_ends_at', x.value -> 'was_ends_at'))
            from jsonb_array_elements(a.after -> 'rentals') x) end,
          -- extend: the old and the new end.
          'was_ends_at', case when a.action = 'extend' then a.after -> 'was_ends_at' end,
          'ends_at', case when a.action = 'extend' then a.after -> 'ends_at' end,
          -- swap: when, and the old and new bike by plate and product.
          'at', case when a.action = 'swap' then a.after -> 'at' end,
          'from_plate', case when a.action = 'swap' then (
            select u.plate from platform.units u
            where u.tenant_id = p_tenant_id and u.id::text = a.after ->> 'from_unit_id') end,
          'to_plate', case when a.action = 'swap' then (
            select u.plate from platform.units u
            where u.tenant_id = p_tenant_id and u.id::text = a.after ->> 'to_unit_id') end,
          'from_product', case when a.action = 'swap' then (
            select p.name from platform.units u
            join platform.products p on p.id = u.product_id and p.tenant_id = p_tenant_id
            where u.tenant_id = p_tenant_id and u.id::text = a.after ->> 'from_unit_id') end,
          'to_product', case when a.action = 'swap' then (
            select p.name from platform.units u
            join platform.products p on p.id = u.product_id and p.tenant_id = p_tenant_id
            where u.tenant_id = p_tenant_id and u.id::text = a.after ->> 'to_unit_id') end,
          'repair', case when a.action = 'swap' then a.after -> 'repair' end,
          -- What became of a staff price change, by whoever made the call
          -- (Mark, 4 Dec 2026): kept at its percentage, or dropped.
          'percent_bp', case when a.action = 'price_change_kept' then a.after -> 'percent_bp' end,
          'price_change', case when a.action = 'return_early' then a.after ->> 'price_change' end))
          as detail
      from platform.audit_events a
      where a.tenant_id = p_tenant_id and a.entity = 'bookings'
        and a.entity_id = p_order_id::text
        and a.action in (
          'draft', 'reserve', 'add', 'confirm', 'save', 'change_dates', 'cancel',
          'cancel_rental', 'unreserve', 'restore', 'swap_coupon', 'assign', 'move',
          'pick_up', 'revert_pickup', 'return', 'revert_return', 'extend', 'swap',
          'return_early', 'edit_return_time', 'change_late_charge', 'archive', 'unarchive',
          'hold_expired',
          'add_staff_charge', 'void_staff_charge', 'set_deposit',
          'expire', 'price_change_kept', 'price_change_dropped', 'price_change_restored')
      union all
      select p.created_at, 2, p.id::text, p.recorded_by, p.kind,
        jsonb_strip_nulls(jsonb_build_object(
          'amount', p.amount, 'currency', p.currency, 'method', p.method,
          'source', p.source, 'received_at', p.received_at,
          -- The row that undoes an entry typed wrong (undo_payment()).
          'typed_wrong', case when p.typed_wrong then true end))
      from platform.payments p
      where p.tenant_id = p_tenant_id and p.order_id = p_order_id
      union all
      -- A new staff price change: one entry for each rental's change,
      -- however many month lines it is spread over (Mark, 4 Dec 2026,
      -- decision 1: one line for the whole rental), with its reason when
      -- there is one (jsonb_strip_nulls). A kept change is said by the
      -- audit ("price_change_kept", above), once per call.
      select min(l.created_at), 3, min(l.id::text), l.override_by, 'price_changed',
        jsonb_strip_nulls(jsonb_build_object(
          'product_name', min(pr.name), 'list_price', sum(l.list_price),
          'amount', sum(l.amount), 'currency', min(l.currency),
          'reason', min(l.override_reason),
          'percent_bp', round(min(l.price_change_num) * 10000.0 / min(l.price_change_den))::integer))
      from platform.order_lines l
      left join platform.products pr on pr.id = l.product_id and pr.tenant_id = p_tenant_id
      where l.tenant_id = p_tenant_id and l.order_id = p_order_id
        and l.override_by is not null and not l.price_change_carried
      group by l.rental_id, l.created_at, l.override_by
    ) e), '[]'::jsonb));
end;
$function$;

-- sales_summary(): as it stood (20270101003700), but for orders_paid.
create or replace function platform.sales_summary(p_tenant_id uuid, p_filters jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_key text;
  v_text text;
  v_dates date[] := '{}';
  v_location_id uuid;
  v_recorded_by uuid;
  v_method text;
  v_currency text;
  v_answer jsonb;
begin
  if p_tenant_id is null or p_filters is null or jsonb_typeof(p_filters) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if not platform_private.has_role(p_tenant_id, platform_private.report_roles()) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  for v_key in select jsonb_object_keys(p_filters) loop
    if v_key not in ('from', 'to', 'compare_from', 'compare_to', 'location_id', 'method',
      'recorded_by')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  foreach v_key in array array['from', 'to', 'compare_from', 'compare_to'] loop
    v_text := p_filters ->> v_key;
    if jsonb_typeof(p_filters -> v_key) is distinct from 'string'
      or v_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    begin
      v_dates := v_dates || v_text::date;
    exception when datetime_field_overflow or invalid_datetime_format then
      raise exception 'invalid_request' using errcode = '22023';
    end;
  end loop;
  if v_dates[2] - v_dates[1] not between 0 and 365
    or v_dates[4] - v_dates[3] not between 0 and 365
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_location_id := platform_private.json_uuid(p_filters, 'location_id', 'invalid_request');
  v_recorded_by := platform_private.json_uuid(p_filters, 'recorded_by', 'invalid_request');
  v_method := p_filters ->> 'method';
  if coalesce(jsonb_typeof(p_filters -> 'method'), 'null') not in ('string', 'null')
    or v_method not in ('cash', 'transfer', 'card', 'promptpay', 'terminal', 'deposit',
      'other')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
  if v_location_id is not null and not exists (
    select 1 from platform.locations l where l.tenant_id = p_tenant_id and l.id = v_location_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  with moves as materialized (
    select p.period, m.payment_id, m.order_id, m.day, m.line, m.method, m.sales, m.deposits, m.credit_kept,
      m.tax_withheld, m.vat
    from (values (1, v_dates[1], v_dates[2]), (2, v_dates[3], v_dates[4])) p(period, first, last)
    cross join lateral platform_private.sales_moves(
      p_tenant_id, p.first, p.last, v_location_id) m
    where (v_method is null or m.method = v_method)
      and (v_recorded_by is null or m.who = v_recorded_by)
  ),
  -- Few rows from here on: one per period, day, line and method.
  parts as materialized (
    select m.period, m.day, m.line, m.method, count(*) as n, sum(m.sales) as sales,
      sum(m.deposits) as deposits, sum(m.credit_kept) as credit_kept,
      sum(m.tax_withheld) as tax_withheld, sum(m.vat) as vat
    from moves m
    group by m.period, m.day, m.line, m.method
  ),
  paid as (
    select m.period, count(distinct m.order_id) as orders
    from moves m
    where m.line in ('payment', 'kept_from_deposit', 'kept_from_hold')
      -- A payment typed wrong and undone was never paid.
      and not exists (
        select 1 from platform.payments u
        where u.tenant_id = p_tenant_id and u.typed_wrong
          and u.refunds_payment_id = m.payment_id)
    group by m.period
  ),
  totals as (
    select w.period, coalesce(sum(p.sales), 0) as sales,
      jsonb_build_object(
        'from', v_dates[2 * w.period - 1], 'to', v_dates[2 * w.period],
        'rows', coalesce(sum(p.n), 0), 'sales', coalesce(sum(p.sales), 0),
        'vat', coalesce(sum(p.vat), 0),
        'before_vat', coalesce(sum(p.sales), 0) - coalesce(sum(p.vat), 0),
        'orders_paid', coalesce((select o.orders from paid o where o.period = w.period), 0),
        'deposits', coalesce(sum(p.deposits), 0),
        'credit_kept', coalesce(sum(p.credit_kept), 0),
        'tax_withheld', coalesce(sum(p.tax_withheld), 0)) as figures
    from (values (1), (2)) w(period)
    left join parts p on p.period = w.period
    group by w.period
  ),
  -- The period itself, by line and method.
  lines as (
    select p.line, p.method, sum(p.sales) as sales, sum(p.deposits) as deposits
    from parts p
    where p.period = 1
    group by p.line, p.method
  )
  select jsonb_build_object(
    'ok', true,
    'currency', v_currency,
    'filters', jsonb_build_object(
      'location_id', v_location_id, 'method', v_method, 'recorded_by', v_recorded_by),
    'filtered', num_nonnulls(v_location_id, v_method, v_recorded_by) > 0,
    'totals', (select t.figures from totals t where t.period = 1),
    'compare', (select t.figures from totals t where t.period = 2),
    'change', (select sum(case t.period when 1 then t.sales else -t.sales end) from totals t),
    'by_method', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'method', b.method, 'received', b.received, 'refunded', b.refunded, 'net', b.net)
          order by b.method), '[]')
      from (
        select l.method, coalesce(sum(l.sales) filter (where l.line = 'payment'), 0) as received,
          coalesce(-sum(l.sales) filter (where l.line = 'refund'), 0) as refunded,
          sum(l.sales) as net
        from lines l
        where l.line in ('payment', 'refund')
        group by l.method
      ) b),
    'kept', (
      select jsonb_build_object(
        'from_deposits', coalesce(sum(l.sales) filter (where l.line = 'kept_from_deposit'), 0),
        'from_holds', coalesce(sum(l.sales) filter (where l.line = 'kept_from_hold'), 0))
      from lines l),
    'bank', (
      select jsonb_build_object(
        'taken_back', coalesce(-sum(l.sales) filter (where l.line = 'chargeback'), 0),
        'returned', coalesce(sum(l.sales) filter (where l.line <> 'chargeback'), 0),
        'net', coalesce(sum(l.sales), 0))
      from lines l
      where l.line in ('chargeback', 'chargeback_returned', 'refund_returned')),
    'deposits', (
      select jsonb_build_object(
        'taken', coalesce(sum(l.deposits) filter (where l.line = 'deposit_taken'), 0),
        'given_back', coalesce(-sum(l.deposits) filter (where l.line = 'deposit_given_back'), 0),
        'returned', coalesce(sum(l.deposits) filter (where l.line = 'deposit_returned'), 0),
        'kept', coalesce(-sum(l.deposits) filter (where l.line = 'deposit_kept'), 0),
        'by_method', (
          select coalesce(jsonb_agg(jsonb_build_object(
              'method', b.method, 'taken', b.taken, 'given_back', b.given_back)
              order by b.method), '[]')
          from (
            select x.method,
              coalesce(sum(x.deposits) filter (where x.line = 'deposit_taken'), 0) as taken,
              coalesce(-sum(x.deposits) filter (where x.line = 'deposit_given_back'), 0)
                as given_back
            from lines x
            where x.line in ('deposit_taken', 'deposit_given_back')
            group by x.method
          ) b))
      from lines l),
    'by_day', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'day', b.day, 'rows', b.n, 'sales', b.sales, 'vat', b.vat) order by b.day), '[]')
      from (
        select p.day, sum(p.n) as n, sum(p.sales) as sales, sum(p.vat) as vat
        from parts p where p.period = 1 group by p.day
      ) b),
    'by_month', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'month', b.month, 'rows', b.n, 'sales', b.sales, 'vat', b.vat) order by b.month), '[]')
      from (
        select to_char(p.day, 'YYYY-MM') as month, sum(p.n) as n, sum(p.sales) as sales,
          sum(p.vat) as vat
        from parts p where p.period = 1 group by 1
      ) b))
  into v_answer;
  return v_answer;
end;
$function$;

-- 3. May it be undone, and if not, why: the one place -------------------------------------------
-- Null: yes. undo_payment() asks with both locks in hand; undoable_payments()
-- asks without, for the page. p_now is the caller's one read of the clock.
create function platform_private.undo_refusal(
  p_tenant_id uuid,
  p_payment_id uuid,
  p_now timestamptz
)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_row platform.payments%rowtype;
  v_status text;
  v_place uuid;
  v_zone text;
  v_today date;
begin
  select * into v_row from platform.payments p
  where p.tenant_id = p_tenant_id and p.id = p_payment_id;
  if not found then
    return 'not_found';
  end if;
  if v_row.kind not in ('payment', 'deposit_in') then
    return 'undo_not_possible';
  end if;
  select o.status into v_status from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = v_row.order_id;
  if v_status = 'archived' then
    return 'order_archived';
  end if;
  if v_row.source <> 'staff' or v_row.provider is not null then
    return 'undo_provider';
  end if;
  if v_row.capture_id is not null then
    return 'undo_from_deposit';
  end if;
  if exists (
    select 1 from platform.payments u
    where u.tenant_id = p_tenant_id and u.order_id = v_row.order_id and u.typed_wrong
      and coalesce(u.refunds_payment_id, u.deposit_source_id) = v_row.id
  ) then
    return 'undo_already';
  end if;
  -- Refunded, written off, charged back; a deposit given back or kept. Even
  -- when the server has reversed that since: money moved on it.
  if exists (
    select 1 from platform.payments x
    where x.tenant_id = p_tenant_id and x.order_id = v_row.order_id
      and v_row.id in (x.refunds_payment_id, x.reverses_payment_id, x.deposit_source_id)
  ) then
    return case when v_row.kind = 'deposit_in' then 'undo_deposit_used' else 'undo_has_refund' end;
  end if;
  if v_row.kind = 'payment' and (
    -- Its own money, moved from the charge it paid to another one.
    exists (
      select 1
      from platform.payment_allocations a
      where a.tenant_id = p_tenant_id and a.order_id = v_row.order_id
        and a.payment_id = v_row.id
      group by a.charge_id
      having sum(a.amount) > 0 and bool_or(a.reason = 'credit')
    )
    -- Or a credit that stands on what it paid, used: given back, kept, or set
    -- against a charge this payment did not pay.
    or exists (
      select 1
      from platform.order_charges c
      join platform.payment_allocations a
        on a.tenant_id = c.tenant_id and a.order_id = c.order_id and a.charge_id = c.id
        and a.amount < 0
      join platform.payments f on f.id = a.payment_id
      where c.tenant_id = p_tenant_id and c.order_id = v_row.order_id
        and c.total < 0 and c.status <> 'void'
        and f.kind in ('refund', 'credit_write_off', 'credit_applied')
        and f.reverses_payment_id is null
        and not exists (
          select 1 from platform.payments v
          where v.tenant_id = p_tenant_id and v.reverses_payment_id = f.id)
        and v_row.id in (
          select platform_private.refund_credit_payers(p_tenant_id, v_row.order_id, c.id))
        and not (f.kind = 'credit_applied' and exists (
          select 1
          from platform.payment_allocations s
          where s.payment_id = f.id and s.amount > 0
            and (
              select coalesce(sum(m.amount), 0) from platform.payment_allocations m
              where m.payment_id = v_row.id and m.charge_id = s.charge_id) > 0))
    )
  ) then
    return 'undo_credit_used';
  end if;

  -- The day, at the order's place, as the cash close and Sales have it. No
  -- place, no day: refused.
  v_place := platform_private.cash_location(p_tenant_id, v_row.order_id);
  select l.timezone into v_zone
  from platform.locations l where l.tenant_id = p_tenant_id and l.id = v_place;
  v_today := platform_private.cash_business_date(p_now, v_zone);
  if v_today is null
    or platform_private.cash_business_date(v_row.received_at, v_zone) is distinct from v_today
  then
    return 'undo_day_over';
  end if;
  -- Cash: counted, by its own id, by any live close. Any other way of paying
  -- is in no drawer, so there it is the close itself, made after it.
  if exists (
    select 1 from platform.cash_close_items i
    where i.tenant_id = p_tenant_id and i.payment_id = v_row.id and i.live
  ) or (v_row.method is distinct from 'cash' and exists (
    select 1 from platform.cash_closes c
    where c.tenant_id = p_tenant_id and c.location_id = v_place and c.status = 'closed'
      and c.business_date = v_today and c.at >= v_row.created_at
  )) then
    return 'undo_cash_closed';
  end if;
  return null;
end;
$function$;

revoke all on function platform_private.undo_refusal(uuid, uuid, timestamptz)
  from public, anon, authenticated, service_role;

comment on function platform_private.undo_refusal(uuid, uuid, timestamptz) is
  'Why a ledger entry may not be undone, or null when it may: the one place that decides. Who may is asked by its callers.';

-- 4. What the order page offers "Undo" on ------------------------------------------------------
create function platform.undoable_payments(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  if p_tenant_id is null or p_order_id is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if (select platform_private.app_uid()) is null
    or not platform_private.has_role(p_tenant_id, '{owner,manager}'::platform.platform_role[])
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  return jsonb_build_object('ok', true, 'payments', coalesce((
    select jsonb_agg(jsonb_build_object(
        'payment_id', p.id, 'kind', p.kind, 'method', p.method, 'amount', p.amount,
        'received_at', p.received_at,
        -- Its live paper, which the undo cancels: a printed one is taken back.
        'has_paper', exists (
          select 1 from platform.documents d
          where d.tenant_id = p_tenant_id and d.payment_id = p.id and d.status = 'issued'))
      order by p.received_at, p.created_at, p.id)
    from platform.payments p
    where p.tenant_id = p_tenant_id and p.order_id = p_order_id
      and p.kind in ('payment', 'deposit_in')
      and platform_private.undo_refusal(p_tenant_id, p.id, clock_timestamp()) is null
  ), '[]'::jsonb));
end;
$function$;

revoke all on function platform.undoable_payments(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.undoable_payments(uuid, uuid) to authenticated;

comment on function platform.undoable_payments(uuid, uuid) is
  'An order''s entries that can be undone at this moment, for the order page. Owners and managers. Reads only.';

-- 5. Undo (MONEY) ------------------------------------------------------------------------------
-- p_request: "payment_id" and "idempotency_key", both needed, nothing else.
create function platform.undo_payment(p_tenant_id uuid, p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_me uuid := (select platform_private.app_uid());
  v_key text;
  v_payment_id uuid;
  v_idempotency uuid;
  v_order_id uuid;
  v_place uuid;
  v_now timestamptz;
  v_row platform.payments%rowtype;
  v_found platform.payments%rowtype;
  v_refusal text;
  v_vat_left jsonb;
  v_groups jsonb;
  v_id uuid;
begin
  -- 1. The request, and who.
  if p_tenant_id is null or p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('payment_id', 'idempotency_key') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_payment_id := platform_private.json_uuid(p_request, 'payment_id', 'invalid_request');
  v_idempotency := platform_private.json_uuid(p_request, 'idempotency_key', 'invalid_request');
  if v_payment_id is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_me is null
    or not platform_private.has_role(p_tenant_id, '{owner,manager}'::platform.platform_role[])
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if v_idempotency is null then
    return jsonb_build_object('ok', false, 'reason', 'idempotency_key_required');
  end if;

  -- 2. The order's row. An entry never changes its order.
  select p.order_id into v_order_id from platform.payments p
  where p.tenant_id = p_tenant_id and p.id = v_payment_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  perform 1 from platform.orders o
  where o.id = v_order_id and o.tenant_id = p_tenant_id
  for no key update;

  -- 3. The same press sent again: its first answer, whatever has happened
  -- since (the day may be over, the drawer closed).
  select * into v_found from platform.payments p
  where p.tenant_id = p_tenant_id and p.idempotency_key = v_idempotency;
  if found then
    if not v_found.typed_wrong
      or coalesce(v_found.refunds_payment_id, v_found.deposit_source_id) <> v_payment_id
    then
      return jsonb_build_object('ok', false, 'reason', 'key_reused');
    end if;
    return platform_private.ledger_answer(p_tenant_id, v_found.id, true);
  end if;

  -- 4. The place's row, where a cash close takes its turn. An order changes
  -- its place only under its own row, which is held.
  v_place := platform_private.cash_location(p_tenant_id, v_order_id);
  perform 1 from platform.locations l
  where l.tenant_id = p_tenant_id and l.id = v_place
  for no key update;

  -- 5. Now, read once with both locks in hand; and may it be undone?
  v_now := clock_timestamp();
  v_refusal := platform_private.undo_refusal(p_tenant_id, v_payment_id, v_now);
  if v_refusal is not null then
    return jsonb_build_object('ok', false, 'reason', v_refusal);
  end if;
  select * into v_row from platform.payments p
  where p.tenant_id = p_tenant_id and p.id = v_payment_id;

  -- 6. The row that takes it back.
  if v_row.kind = 'deposit_in' then
    insert into platform.payments (
      tenant_id, order_id, kind, method, amount, currency, deposit_source_id, source,
      recorded_by, received_at, idempotency_key, rate_groups, typed_wrong
    )
    values (
      p_tenant_id, v_order_id, 'deposit_out', v_row.method, v_row.amount, v_row.currency,
      v_row.id, 'staff', v_me, v_now, v_idempotency, v_row.rate_groups, true
    )
    returning id into v_id;
  else
    -- Nothing was given back on it, so all its net and all its VAT is left,
    -- and refund_vat() must answer exactly the payment's own.
    v_vat_left := platform_private.payment_vat_left(v_row.id);
    v_groups := platform_private.refund_vat(v_vat_left, coalesce(v_row.rate_groups,
      jsonb_build_array(jsonb_build_object('rate_bp', null, 'gross', v_row.amount::text))));
    insert into platform.payments (
      tenant_id, order_id, kind, method, amount, currency, refunds_payment_id, source,
      recorded_by, received_at, idempotency_key, rate_groups, invoice_left, typed_wrong
    )
    values (
      p_tenant_id, v_order_id, 'refund', v_row.method, v_row.amount, v_row.currency,
      v_row.id, 'staff', v_me, v_now, v_idempotency, v_groups, v_vat_left, true
    )
    returning id into v_id;
    if platform_private.payment_vat_left(v_row.id) <> '[]'::jsonb then
      raise exception 'undo_vat_mismatch' using errcode = 'P0001';
    end if;

    -- What it holds on charges, taken back: its own money and nobody else's.
    -- None where it holds none (the order was canceled).
    insert into platform.payment_allocations (
      tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups
    )
    select p_tenant_id, v_order_id, v_id, h.charge_id, -h.amount, 'refund',
      coalesce((
        select jsonb_agg(
          jsonb_build_object('rate_bp', g.rate_bp, 'gross', (-g.gross)::text)
          order by g.rate_bp nulls last)
        from (
          select (e.value ->> 'rate_bp')::integer as rate_bp,
            sum((e.value ->> 'gross')::bigint)::bigint as gross
          from platform.payment_allocations x, jsonb_array_elements(x.rate_groups) e(value)
          where x.payment_id = v_row.id and x.charge_id = h.charge_id
          group by (e.value ->> 'rate_bp')::integer
          having sum((e.value ->> 'gross')::bigint) <> 0
        ) g
      ), '[]'::jsonb)
    from (
      select a.charge_id, sum(a.amount)::bigint as amount
      from platform.payment_allocations a
      where a.payment_id = v_row.id
      group by a.charge_id
      having sum(a.amount) <> 0
    ) h
    order by h.charge_id;

    -- What is open again takes what the order has in credit, as it would
    -- have if this payment had never been there.
    perform platform_private.apply_order_credit(p_tenant_id, v_order_id);
  end if;

  -- 7. Its live paper (made again or not) is canceled; its number stays used.
  update platform.documents d
  set status = 'canceled', canceled_at = v_now, canceled_by = v_me
  where d.tenant_id = p_tenant_id and d.payment_id = v_row.id and d.status = 'issued';

  return platform_private.ledger_answer(p_tenant_id, v_id, false);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  -- The same key at this instant on another order: the next call finds it.
  when unique_violation then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.undo_payment(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.undo_payment(uuid, jsonb) to authenticated;

comment on function platform.undo_payment(uuid, jsonb) is
  'Takes back a payment or a deposit typed wrong, on its own day and before the cash close, so that the books are as if it had never been typed. Owners and managers.';

-- 6. The end check -----------------------------------------------------------------------------
do $check$
begin
  if (
    select count(*) from pg_proc p
    join undo_payment_before b on b.oid = p.oid
    where p.prosecdef = b.prosecdef and p.provolatile = b.provolatile
      and p.proowner = b.proowner and p.proacl::text is not distinct from b.acl
      and coalesce(array(select unnest(p.proconfig) order by 1), '{}')
        = coalesce(array(select unnest(b.proconfig) order by 1), '{}')
  ) <> 4 then
    raise exception 'undo-payment: a re-created function is not what it was apart from its body';
  end if;
  if not exists (
    select 1 from pg_proc p
    where p.oid = to_regprocedure('platform.undo_payment(uuid,jsonb)')
      and p.prosecdef and p.provolatile = 'v'
      and array(select unnest(p.proconfig) order by 1) = array['lock_timeout=6s', 'search_path=""']
      and array(select a.grantee::regrole::text from aclexplode(p.proacl) a
        where a.grantee <> p.proowner) = array['authenticated'])
  then
    raise exception 'undo-payment: undo_payment() is not a volatile definer, pinned, 6 seconds, the members'' alone';
  end if;
  if not exists (
    select 1 from pg_proc p
    where p.oid = to_regprocedure('platform.undoable_payments(uuid,uuid)')
      and p.prosecdef and p.provolatile = 's' and p.proconfig = array['search_path=""']
      and array(select a.grantee::regrole::text from aclexplode(p.proacl) a
        where a.grantee <> p.proowner) = array['authenticated'])
  then
    raise exception 'undo-payment: undoable_payments() is not a stable definer, pinned, the members'' alone';
  end if;
  if exists (
    select 1 from pg_proc p, aclexplode(p.proacl) a
    where p.oid = to_regprocedure('platform_private.undo_refusal(uuid,uuid,timestamp with time zone)')
      and a.grantee <> p.proowner)
  then
    raise exception 'undo-payment: undo_refusal() can be called from outside';
  end if;
end;
$check$;
