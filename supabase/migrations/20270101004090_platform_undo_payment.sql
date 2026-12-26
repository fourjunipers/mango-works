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
-- from it; its credit not used elsewhere; the order not archived; no newer
-- deposit on the order.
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
--                                      that was undone; an undo is a figure of
--                                      its own, no net changes
--   platform_private.order_took_money()
--                                    an undone entry was never taken
--   platform.order_buyer()           "withholds tax" is open again after an undo
--   platform.save_order_buyer()      the same
--   platform_private.sales_moves()   an undo has lines of its own, under who typed the entry
--   platform.sales_rows()            finds an undo by who typed the entry
--   platform.sales_cash_check()      the two new lines
--   platform.cash_close_preview()    says which row is an undo; no figure of the drawer
--                                    changes
--   platform_private.record_reversal()
--                                    refuses the row that undoes an entry
-- New beside them: platform_private.order_has_papers().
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
    ('platform_private.order_deposits(uuid,uuid)', '2f373b097d376b64000ffef96ba0221a'),
    ('platform.order_history(uuid,uuid)', 'edaf5a1fac2a8830998233008df1829d'),
    ('platform.sales_summary(uuid,jsonb)', 'f9113970878a390e6fce1f6e005c4d08'),
    ('platform_private.order_took_money(uuid,uuid)', '7b7efb247f68622716e186053126944b'),
    ('platform.order_buyer(uuid,uuid)', 'b0636b90775340de2f87d0016fcbe22b'),
    ('platform.save_order_buyer(uuid,uuid,jsonb)', '4689aa3f2cf1b1b6339690c146e550b9'),
    ('platform_private.sales_moves(uuid,date,date,uuid)', '0e33192fc97b17323499c530da784c8a'),
    ('platform.sales_rows(uuid,jsonb,jsonb,integer)', 'b0793780f760ea9696a578a9a8eff89c'),
    ('platform.sales_cash_check(uuid,uuid,date)', '068d18354104a64b6452803e4b5ed627'),
    ('platform.cash_close_preview(uuid,uuid)', 'f72ceb5e9f44908aa5ac8665c4c8838e'),
    ('platform_private.record_reversal(uuid,jsonb)', 'a8237eaa55cc659ab2ba7daa7841e23b')) f(name, body)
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
  to_regprocedure('platform.sales_summary(uuid,jsonb)'),
  to_regprocedure('platform_private.order_took_money(uuid,uuid)'),
  to_regprocedure('platform.order_buyer(uuid,uuid)'),
  to_regprocedure('platform.save_order_buyer(uuid,uuid,jsonb)'),
  to_regprocedure('platform_private.sales_moves(uuid,date,date,uuid)'),
  to_regprocedure('platform.sales_rows(uuid,jsonb,jsonb,integer)'),
  to_regprocedure('platform.sales_cash_check(uuid,uuid,date)'),
  to_regprocedure('platform.cash_close_preview(uuid,uuid)'),
  to_regprocedure('platform_private.record_reversal(uuid,jsonb)')]);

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

-- 2. The bodies made again -----------------------------------------------------------------------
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

-- order_deposits(): as it stood (20270101004040, with its RESTORE), less what was undone.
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
      -- 004090, the one change to this body (these five lines): typed wrong
      -- and undone (undo_payment()), it was never taken.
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
  -- RESTORE (20270101004040), begin: when the order was last brought back
  -- after a cancel. What had left an entry before that (let go, run out, kept,
  -- given back) covers nothing any more: the entry covers no more than what
  -- was in hand of it then. Never restored: every number as it was.
  restored as (
    select max(a.at) as at
    from platform.audit_events a
    where a.tenant_id = p_tenant_id and a.entity = 'bookings'
      and a.entity_id = p_order_id::text and a.action = 'restore'
  ),
  since as (
    select s.id, s.kind, s.created_at, s.left_now,
      least(s.covers, s.amount - coalesce((
        select sum(e.amount) from events e, restored r
        where e.source_id = s.id and e.kind is not null
          and least(e.at, e.created_at) < r.at), 0))::bigint as covers
    from sources s
  ),
  -- RESTORE, end. The next reads "since" in place of "sources".
  -- Each entry's covers, split: still in hand; kept; and, of a hold, ended.
  -- Money given back is in none of them.
  split as (
    select s.id, s.kind, s.created_at, s.covers,
      least(s.covers, s.left_now) as firm,
      least(s.covers, s.left_now + coalesce((
        select sum(e.amount) from events e, restored r
        where e.source_id = s.id and e.kind = 'deposit_capture'
          -- RESTORE: only what was kept after it.
          and (least(e.at, e.created_at) < r.at) is not true), 0)) as firm_and_kept,
      (select max(e.created_at) from events e
        where e.source_id = s.id and e.kind = 'deposit_release') as ended_at
    from since s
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

-- order_history(): as it stood (20270101004020, with the pencil), and "typed_wrong".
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
          'percent_bp', case when a.action in ('price_change_kept', 'change_line_price')
            then a.after -> 'percent_bp' end,
          -- The pencil on a line: the price typed, for one day (hour, week,
          -- month), for which months, and whether it is the list's again.
          'product_name', case when a.action = 'change_line_price' then a.after ->> 'product_name' end,
          'each', case when a.action = 'change_line_price' then a.after -> 'each' end,
          'per', case when a.action = 'change_line_price' then a.after ->> 'per' end,
          'scope', case when a.action = 'change_line_price' then a.after ->> 'scope' end,
          'back_to_list', case when a.action = 'change_line_price' then a.after -> 'back_to_list' end,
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
          'change_line_price',
          'expire', 'price_change_kept', 'price_change_dropped', 'price_change_restored')
        -- What store_charges() says of the same call is said by the pencil's own line.
        and not (a.action in ('price_change_kept', 'price_change_dropped') and exists (
          select 1 from platform.audit_events p
          where p.tenant_id = p_tenant_id and p.entity = 'bookings'
            and p.entity_id = p_order_id::text and p.action = 'change_line_price' and p.at = a.at))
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
        -- The pencil says its own; and a month written again at the price it
        -- had (another bike's change) is no new change.
        and not exists (
          select 1 from platform.audit_events p
          where p.tenant_id = p_tenant_id and p.entity = 'bookings'
            and p.entity_id = p_order_id::text and p.action = 'change_line_price' and p.at = l.created_at)
        and not exists (
          select 1 from platform.order_lines w
          where w.tenant_id = l.tenant_id and w.order_id = l.order_id and w.rental_id = l.rental_id
            and w.kind = l.kind and w.created_at < l.created_at
            and w.period_start is not distinct from l.period_start
            and w.period_end is not distinct from l.period_end
            and w.price_change_num = l.price_change_num and w.price_change_den = l.price_change_den)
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
          'method', b.method, 'received', b.received, 'refunded', b.refunded,
          'undone', b.undone, 'net', b.net)
          order by b.method), '[]')
      from (
        select l.method, coalesce(sum(l.sales) filter (where l.line = 'payment'), 0) as received,
          coalesce(-sum(l.sales) filter (where l.line = 'refund'), 0) as refunded,
          coalesce(-sum(l.sales) filter (where l.line = 'payment_undone'), 0) as undone,
          sum(l.sales) as net
        from lines l
        where l.line in ('payment', 'refund', 'payment_undone')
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
        'undone', coalesce(-sum(l.deposits) filter (where l.line = 'deposit_undone'), 0),
        'returned', coalesce(sum(l.deposits) filter (where l.line = 'deposit_returned'), 0),
        'kept', coalesce(-sum(l.deposits) filter (where l.line = 'deposit_kept'), 0),
        'by_method', (
          select coalesce(jsonb_agg(jsonb_build_object(
              'method', b.method, 'taken', b.taken, 'given_back', b.given_back,
              'undone', b.undone)
              order by b.method), '[]')
          from (
            select x.method,
              coalesce(sum(x.deposits) filter (where x.line = 'deposit_taken'), 0) as taken,
              coalesce(-sum(x.deposits) filter (where x.line = 'deposit_given_back'), 0)
                as given_back,
              coalesce(-sum(x.deposits) filter (where x.line = 'deposit_undone'), 0) as undone
            from lines x
            where x.line in ('deposit_taken', 'deposit_given_back', 'deposit_undone')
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

-- order_took_money(): as it stood (20270101003650), less what was undone.
create or replace function platform_private.order_took_money(p_tenant_id uuid, p_order_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1 from platform.payments p
    where p.tenant_id = p_tenant_id and p.order_id = p_order_id
      and p.kind in ('payment', 'deposit_in')
      -- Typed wrong and undone: it was never taken.
      and not exists (
        select 1 from platform.payments u
        where u.tenant_id = p_tenant_id and u.order_id = p_order_id and u.typed_wrong
          and coalesce(u.refunds_payment_id, u.deposit_source_id) = p.id));
$function$;

-- order_has_papers(): whether a paper stands in the way of "withholds tax". The
-- papers of an undone entry do not: to the shop it was never typed. Any other
-- one does, canceled or not. The one place, for the two functions that ask.
create function platform_private.order_has_papers(p_tenant_id uuid, p_order_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1 from platform.documents d
    where d.tenant_id = p_tenant_id and d.order_id = p_order_id
      and not exists (
        select 1 from platform.payments u
        where u.tenant_id = p_tenant_id and u.order_id = p_order_id and u.typed_wrong
          and coalesce(u.refunds_payment_id, u.deposit_source_id) = d.payment_id));
$function$;

revoke all on function platform_private.order_has_papers(uuid, uuid)
  from public, anon, authenticated, service_role;

-- order_buyer(): as it stood (20270101003650), with order_has_papers().
create or replace function platform.order_buyer(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_role text := platform_private.read_role(p_tenant_id);
  v_customer_id uuid;
  v_row platform.order_buyers%rowtype;
begin
  if v_role is null or (v_role <> 'service_role'
    and v_role <> all (platform_private.paper_roles('read')::text[]))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  select o.customer_id into v_customer_id from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  select * into v_row from platform.order_buyers b
  where b.tenant_id = p_tenant_id and b.order_id = p_order_id;
  return jsonb_build_object(
    'ok', true,
    'customer_id', v_customer_id,
    'saved', case when coalesce(v_row.name, v_row.address, v_row.tax_id, v_row.branch) is not null
      then jsonb_build_object(
        'name', v_row.name, 'address', v_row.address, 'tax_id', v_row.tax_id,
        'branch', v_row.branch) end,
    'withholds_tax', coalesce(v_row.withholds_tax, false),
    'may_withhold', not platform_private.order_took_money(p_tenant_id, p_order_id)
      and not platform_private.order_has_papers(p_tenant_id, p_order_id),
    'may_stop_withholding', not platform_private.order_took_money(p_tenant_id, p_order_id),
    'paper_to', platform_private.paper_buyer(p_tenant_id, p_order_id));
end;
$function$;

-- save_order_buyer(): as it stood (20270101003650), with order_has_papers().
create or replace function platform.save_order_buyer(p_tenant_id uuid, p_order_id uuid, p_buyer jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  c_texts constant text[] := array['name', 'address', 'tax_id', 'branch'];
  v_me uuid := (select platform_private.app_uid());
  v_key text;
  v_sent uuid;
  v_customer_id uuid;
  v_deleted timestamptz;
  v_old platform.order_buyers%rowtype;
  v_new platform.order_buyers%rowtype;
  v_text text;
  v_signs text;
begin
  if p_tenant_id is null or p_order_id is null or p_buyer is null
    or jsonb_typeof(p_buyer) <> 'object' or not p_buyer ? 'customer_id'
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_buyer) loop
    if v_key <> all (c_texts || array['customer_id', 'withholds_tax'])
      or (v_key = any (c_texts) and jsonb_typeof(p_buyer -> v_key) not in ('string', 'null'))
      or (v_key = 'withholds_tax' and jsonb_typeof(p_buyer -> v_key) <> 'boolean')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_sent := platform_private.json_uuid(p_buyer, 'customer_id', 'invalid_request');
  if char_length(p_buyer ->> 'name') > 200 or char_length(p_buyer ->> 'address') > 500
    or char_length(p_buyer ->> 'tax_id') > 40 or char_length(p_buyer ->> 'branch') > 60
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_me is null
    or not platform_private.has_role(p_tenant_id, platform_private.paper_roles('save_buyer'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  perform 1 from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = p_order_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  select o.customer_id into v_customer_id from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = p_order_id;
  if v_customer_id is distinct from v_sent then
    return jsonb_build_object('ok', false, 'reason', 'customer_changed');
  end if;
  if v_customer_id is not null then
    perform 1 from platform.customers c
    where c.tenant_id = p_tenant_id and c.id = v_customer_id
    for key share;
    -- Read again, in a new statement: a delete may have been waited for.
    select c.anonymised_at into v_deleted from platform.customers c
    where c.tenant_id = p_tenant_id and c.id = v_customer_id;
    if v_deleted is not null then
      return jsonb_build_object('ok', false, 'reason', 'customer_anonymised');
    end if;
  end if;

  select * into v_old from platform.order_buyers b
  where b.tenant_id = p_tenant_id and b.order_id = p_order_id;
  v_new := v_old;
  v_new.withholds_tax := coalesce(
    (p_buyer -> 'withholds_tax')::boolean, v_old.withholds_tax, false);
  -- A text loses the white space around it, a name and a tax ID also the
  -- line ends in it; a blank one is none.
  foreach v_key in array c_texts loop
    if p_buyer ? v_key then
      v_text := btrim(p_buyer ->> v_key, E' \t\r\n');
      if v_key <> 'address' then
        v_text := regexp_replace(v_text, '[ \t\r\n]+', ' ', 'g');
      end if;
      if platform_private.paper_text_problem(v_text, 600) = 'empty' then
        v_text := null;
      end if;
      v_new := jsonb_populate_record(v_new, jsonb_build_object(v_key, v_text));
    end if;
  end loop;

  foreach v_key in array array['name', 'address'] loop
    if platform_private.paper_text_problem(to_jsonb(v_new) ->> v_key, 600) is not null then
      return jsonb_build_object('ok', false, 'reason', 'unprintable', 'field', v_key);
    end if;
  end loop;
  if v_new.name is null and coalesce(v_new.address, v_new.tax_id, v_new.branch) is not null then
    return jsonb_build_object('ok', false, 'reason', 'name_missing');
  end if;
  if v_new.tax_id is not null then
    v_signs := regexp_replace(v_new.tax_id, '[ ./-]', '', 'g');
    if v_signs !~ '^[A-Za-z0-9]{5,20}$' then
      return jsonb_build_object('ok', false, 'reason', 'tax_id_unfit');
    end if;
    if v_signs ~ '^[0-9]+$' and exists (
      select 1 from platform.tenants t where t.id = p_tenant_id and t.country = 'TH')
    then
      if char_length(v_signs) <> 13 then
        return jsonb_build_object('ok', false, 'reason', 'tax_id_unfit');
      end if;
      v_new.tax_id := v_signs;
    end if;
  end if;
  if v_new.branch <> 'head_office' and v_new.branch !~ '^[0-9]{5}$' then
    return jsonb_build_object('ok', false, 'reason', 'branch_unfit');
  end if;
  if v_new.withholds_tax and not coalesce(v_old.withholds_tax, false)
    and platform_private.order_has_papers(p_tenant_id, p_order_id)
  then
    return jsonb_build_object('ok', false, 'reason', 'has_papers');
  end if;
  if v_new.withholds_tax <> coalesce(v_old.withholds_tax, false)
    and platform_private.order_took_money(p_tenant_id, p_order_id)
  then
    return jsonb_build_object('ok', false, 'reason', 'money_taken');
  end if;

  if v_new.name is null and not v_new.withholds_tax then
    delete from platform.order_buyers b
    where b.tenant_id = p_tenant_id and b.order_id = p_order_id;
  else
    insert into platform.order_buyers as b (
      tenant_id, order_id, customer_id, name, address, tax_id, branch, withholds_tax, updated_by)
    values (
      p_tenant_id, p_order_id, v_customer_id, v_new.name, v_new.address, v_new.tax_id,
      v_new.branch, v_new.withholds_tax, v_me)
    on conflict (tenant_id, order_id) do update
    set customer_id = excluded.customer_id, name = excluded.name, address = excluded.address,
      tax_id = excluded.tax_id, branch = excluded.branch,
      withholds_tax = excluded.withholds_tax, updated_by = excluded.updated_by,
      updated_at = clock_timestamp();
  end if;
  return jsonb_build_object(
    'ok', true, 'withholds_tax', v_new.withholds_tax,
    'paper_to', platform_private.paper_buyer(p_tenant_id, p_order_id));
end;
$function$;

-- sales_moves(): as it stood (20270101003000). The row that undoes an entry is a
-- line of its own, and counts under the person who typed the entry.
create or replace function platform_private.sales_moves(
  p_tenant_id uuid,
  p_from date,
  p_to date,
  p_location_id uuid
)
returns table (
  payment_id uuid, order_id uuid, day date, location_id uuid,
  at timestamp with time zone, entered_at timestamp with time zone,
  line text, method text,
  sales bigint, deposits bigint, credit_kept bigint, tax_withheld bigint, vat bigint,
  who uuid
)
language sql
stable
security definer
set search_path = ''
as $function$
  with ledger as materialized (
    -- A coarse range on the time, for the index: a calendar day lies within
    -- a day and a half of the same day in UTC. The date itself is below.
    -- vat is the row's stored VAT as it stands; whether it counts is below.
    -- Nearly every row has one rate: its VAT is read where it stands, which is
    -- the sum of one. Several, none or no list at all go through the sum.
    select p.id, p.order_id, p.kind, p.method, p.amount, p.received_at, p.created_at,
      p.reverses_payment_id, p.deposit_source_id, p.capture_id, p.typed_wrong,
      -- Who typed the entry, for the row that undoes it too: a person's sales
      -- are then as if it had never been typed. The History says who undid it.
      case when p.typed_wrong
        then (
          select t.recorded_by from platform.payments t
          where t.tenant_id = p_tenant_id
            and t.id = coalesce(p.refunds_payment_id, p.deposit_source_id))
        else p.recorded_by
      end as recorded_by,
      case when jsonb_array_length(p.rate_groups) = 1
        then coalesce((p.rate_groups -> 0 ->> 'vat')::bigint, 0)
        else coalesce((
          select sum((g.value ->> 'vat')::bigint)
          from jsonb_array_elements(p.rate_groups) g(value)
        ), 0)::bigint
      end as vat
    from platform.payments p
    where p.tenant_id = p_tenant_id
      and p.received_at >= (p_from - 2)::timestamp at time zone 'UTC'
      and p.received_at < (p_to + 3)::timestamp at time zone 'UTC'
  ),
  -- Where each order belongs, as cash_location() says it, for all of them at
  -- once: the first rental's location, else the shop's default.
  places as materialized (
    select f.order_id, l.id as location_id,
      coalesce(l.timezone, platform_private.sales_unknown('an order with no location'))
        as timezone
    from (
      select distinct on (o.order_id) o.order_id, n.location_id
      from (select distinct m.order_id from ledger m) o
      left join platform.rentals n on n.tenant_id = p_tenant_id and n.order_id = o.order_id
      order by o.order_id, n.position, n.id
    ) f
    left join platform.locations l
      on l.tenant_id = p_tenant_id
      and l.id = coalesce(f.location_id,
        (select d.id from platform.locations d
         where d.tenant_id = p_tenant_id and d.is_default limit 1))
  ),
  -- The rows asked for and no other. Both "offset 0" stay: Postgres never
  -- moves a condition or a column across one. The place and the days are
  -- judged between them and not later: a row that no rule names, on another
  -- day or at another place, then never reaches sales_unknown(), whatever
  -- plan Postgres picks. (Not "materialized", which does the same and writes
  -- a year's rows to disk on the way.)
  days as (
    select x.*,
      -- The kind of the row this one is about: what a reversal undoes, what a
      -- capture draws on, and for a kept deposit's payment what its capture
      -- drew on. Looked up only for those three, which are few.
      case
        when x.kind in ('reversal', 'deposit_capture') then (
          select a.kind
          from platform.payments a
          where a.tenant_id = p_tenant_id
            and a.id = case x.kind
              when 'reversal' then x.reverses_payment_id
              else x.deposit_source_id
            end)
        when x.kind = 'payment' and x.capture_id is not null then (
          select a.kind
          from platform.payments c
          join platform.payments a on a.tenant_id = p_tenant_id and a.id = c.deposit_source_id
          where c.tenant_id = p_tenant_id and c.id = x.capture_id)
      end as about
    from (
      -- cash_business_date()'s one expression, written here and not called: a
      -- function with settings of its own is called once per row, and with it a
      -- year's summary missed its 500 ms. sales-parity.test.ts compares the
      -- two. Worked out once per row, for the condition and the answer.
      select m.*, w.location_id, (m.received_at at time zone w.timezone)::date as day
      from ledger m
      join places w on w.order_id = m.order_id
      where (p_location_id is null or w.location_id = p_location_id)
      offset 0
    ) x
    where x.day between p_from and p_to
    offset 0
  ),
  named as (
    select d.*,
      case d.kind
        when 'payment' then
          case
            when d.capture_id is null then 'payment'
            when d.about = 'deposit_in' then 'kept_from_deposit'
            when d.about = 'deposit_hold' then 'kept_from_hold'
            else platform_private.sales_unknown(
              'a payment kept from ' || coalesce(d.about, 'nothing'))
          end
        when 'refund' then case when d.typed_wrong then 'payment_undone' else 'refund' end
        when 'chargeback' then 'chargeback'
        when 'withholding' then 'tax_withheld'
        when 'credit_write_off' then 'credit_written_off'
        when 'deposit_in' then 'deposit_taken'
        when 'deposit_out' then
          case when d.typed_wrong then 'deposit_undone' else 'deposit_given_back' end
        when 'deposit_capture' then
          case d.about
            when 'deposit_in' then 'deposit_kept'
            when 'deposit_hold' then 'nothing'
            else platform_private.sales_unknown(
              'a capture from ' || coalesce(d.about, 'nothing'))
          end
        when 'reversal' then
          case d.about
            when 'refund' then 'refund_returned'
            when 'chargeback' then 'chargeback_returned'
            when 'deposit_out' then 'deposit_returned'
            when 'credit_write_off' then 'write_off_reversed'
            else platform_private.sales_unknown(
              'a reversal of ' || coalesce(d.about, 'nothing'))
          end
        when 'credit_applied' then 'nothing'
        when 'deposit_hold' then 'nothing'
        when 'deposit_release' then 'nothing'
        else platform_private.sales_unknown('the kind ' || d.kind)
      end as line
    from days d
  )
  select n.id, n.order_id, n.day, n.location_id, n.received_at, n.created_at, n.line, n.method,
    n.amount * r.sales, n.amount * r.deposits, n.amount * r.credit_kept,
    n.amount * r.tax_withheld,
    n.vat * r.sales, n.recorded_by
  from named n
  -- The plan's table, "What each ledger row adds to". A line is in one
  -- column. 'nothing' is not here, so those rows go.
  join (values
    ('payment',             1,  0,  0, 0),
    ('kept_from_deposit',   1,  0,  0, 0),
    ('kept_from_hold',      1,  0,  0, 0),
    ('refund',             -1,  0,  0, 0),
    ('payment_undone',     -1,  0,  0, 0),
    ('chargeback',         -1,  0,  0, 0),
    ('refund_returned',     1,  0,  0, 0),
    ('chargeback_returned', 1,  0,  0, 0),
    ('deposit_taken',       0,  1,  0, 0),
    ('deposit_given_back',  0, -1,  0, 0),
    ('deposit_undone',      0, -1,  0, 0),
    ('deposit_returned',    0,  1,  0, 0),
    ('deposit_kept',        0, -1,  0, 0),
    ('credit_written_off',  0,  0,  1, 0),
    ('write_off_reversed',  0,  0, -1, 0),
    ('tax_withheld',        0,  0,  0, 1)
  ) as r(line, sales, deposits, credit_kept, tax_withheld) on r.line = n.line;
$function$;

-- sales_rows(): as it stood (20270101003700). An undo is listed under who typed the
-- entry, so with a person asked for, any undo may be the next row.
create or replace function platform.sales_rows(
  p_tenant_id uuid,
  p_filters jsonb,
  p_cursor jsonb default null,
  p_limit integer default 50
)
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
  v_at timestamptz;
  v_id uuid;
  v_first date;
  v_last date;
  v_newest timestamptz;
  v_days integer := 0;
  v_width integer := 4;
  v_page jsonb := '[]';
  v_found integer;
  v_answer jsonb;
begin
  if p_tenant_id is null or p_filters is null or jsonb_typeof(p_filters) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if not platform_private.has_role(p_tenant_id, platform_private.report_roles()) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  -- The filters, as sales_summary() checks them (sales-rows.test.ts sends
  -- both the same ones).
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

  -- The page.
  if p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if p_cursor is not null and jsonb_typeof(p_cursor) <> 'null' then
    if jsonb_typeof(p_cursor) <> 'object' or p_cursor - array['at', 'id'] <> '{}'::jsonb then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_at := platform_private.json_time(p_cursor, 'at', 'invalid_request');
    v_id := platform_private.json_uuid(p_cursor, 'id', 'invalid_request');
    if v_at is null or v_id is null then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;

  if v_location_id is not null and not exists (
    select 1 from platform.locations l where l.tenant_id = p_tenant_id and l.id = v_location_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- No calendar date is more than a day past the date in UTC.
  v_last := least(v_dates[2], coalesce((v_at at time zone 'UTC')::date + 1, v_dates[2]));
  loop
    -- Where the next row can be at all. A row keeps its own method and
    -- person whatever it counts for, but an undo has the person who typed the
    -- entry; its day and place are not judged here.
    select max(p.received_at) into v_newest
    from platform.payments p
    where p.tenant_id = p_tenant_id
      and p.received_at >= (v_dates[1] - 2)::timestamp at time zone 'UTC'
      and p.received_at < (v_last + 3)::timestamp at time zone 'UTC'
      and (v_at is null or p.received_at <= v_at)
      and (v_method is null or p.method = v_method)
      and (v_recorded_by is null or p.recorded_by = v_recorded_by or p.typed_wrong);
    exit when v_newest is null;
    v_last := least(v_last, (v_newest at time zone 'UTC')::date + 1);
    exit when v_last < v_dates[1];
    v_first := greatest(v_dates[1], v_last - v_width);
    -- Of these days, at most what a whole page can take.
    select v_page || coalesce(jsonb_agg(to_jsonb(x)), '[]') into v_page
    from (
      select m.*
      from platform_private.sales_moves(p_tenant_id, v_first, v_last, v_location_id) m
      where (v_method is null or m.method = v_method)
        and (v_recorded_by is null or m.who = v_recorded_by)
        and (v_at is null or (m.at, m.payment_id) < (v_at, v_id))
      order by m.at desc, m.payment_id desc
      limit p_limit + 1
    ) x;
    exit when v_first <= v_dates[1];
    -- An earlier day at a place far behind UTC can hold a later time than
    -- v_first's own at another place: only what is past all of those is
    -- sure to come next.
    select count(*) into v_found
    from jsonb_array_elements(v_page) e
    where (e.value ->> 'at')::timestamptz >= (v_first + 1)::timestamp at time zone 'UTC';
    exit when v_found > p_limit;
    -- As many days as the rows still wanted should take, and half as many
    -- again, going by the days read; all that are left when they had none.
    v_days := v_days + v_last - v_first + 1;
    v_found := jsonb_array_length(v_page);
    v_width := case when v_found = 0 then 366
      else least(366, 4 + (v_days::bigint * (p_limit + 1) * 3) / (v_found * 2)) end;
    v_last := v_first - 1;
  end loop;
  select coalesce(jsonb_agg(x.value order by x.at desc, x.id desc), '[]'), count(*)
    into v_page, v_found
  from (
    select e.value, (e.value ->> 'at')::timestamptz as at, (e.value ->> 'payment_id')::uuid as id
    from jsonb_array_elements(v_page) e
    order by 2 desc, 3 desc
    limit p_limit + 1
  ) x;

  select jsonb_build_object(
    'ok', true,
    'rows', coalesce(jsonb_agg(r.entry order by r.n) filter (where r.n <= p_limit), '[]'),
    'next', case when v_found > p_limit then
      (jsonb_agg(jsonb_build_object('at', r.entry -> 'at', 'id', r.entry -> 'payment_id'))
        filter (where r.n = p_limit)) -> 0 end)
    into v_answer
  from (
    select e.n, jsonb_build_object(
      'payment_id', m.payment_id,
      'order_id', m.order_id,
      'order_number', o.number,
      'customer_id', o.customer_id,
      'customer_name', c.full_name,
      'at', to_char(m.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'day', m.day,
      'location_id', m.location_id,
      'location_name', l.name,
      'timezone', l.timezone,
      'entered_at', to_char(m.entered_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'entered_day', platform_private.cash_business_date(m.entered_at, l.timezone),
      'line', m.line,
      'method', m.method,
      'is_sale', m.sales <> 0,
      'amount', m.sales + m.deposits + m.credit_kept + m.tax_withheld,
      'sales', m.sales,
      'deposits', m.deposits,
      'credit_kept', m.credit_kept,
      'tax_withheld', m.tax_withheld,
      'vat', m.vat,
      'before_vat', m.sales - m.vat,
      'recorded_by', m.who,
      'recorded_by_name', platform_private.person_name(m.who),
      -- What of this row's own money was placed on extra charges typed by
      -- staff (20270101002950), by reason: a name for the row, in no figure.
      'extra_charges', coalesce((
        select jsonb_agg(jsonb_build_object('reason', x.reason, 'amount', x.amount)
          order by x.reason)
        from (
          select s.reason, sum(a.amount) as amount
          from platform.payment_allocations a
          join platform.staff_charges s
            on s.tenant_id = p_tenant_id and s.charge_id = a.charge_id
          where a.payment_id = m.payment_id and a.tenant_id = p_tenant_id
          group by s.reason
          having sum(a.amount) <> 0
        ) x), '[]')) as entry
    from jsonb_array_elements(v_page) with ordinality e(value, n)
    cross join lateral jsonb_to_record(e.value) as m(
      payment_id uuid, order_id uuid, day date, location_id uuid, at timestamptz,
      entered_at timestamptz, line text, method text, sales bigint, deposits bigint,
      credit_kept bigint, tax_withheld bigint, vat bigint, who uuid)
    left join platform.orders o on o.tenant_id = p_tenant_id and o.id = m.order_id
    left join platform.customers c on c.tenant_id = p_tenant_id and c.id = o.customer_id
    left join platform.locations l on l.tenant_id = p_tenant_id and l.id = m.location_id
  ) r;
  return v_answer;
end;
$function$;

-- sales_cash_check(): as it stood (20270101003010), with the two new lines.
create or replace function platform.sales_cash_check(p_tenant_id uuid, p_location_id uuid, p_day date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_zone text;
  v_currency text;
  v_today date;
  v_ever_closed boolean;
  v_start_date date;
  v_start_zone text;
  v_close platform.cash_closes%rowtype;
  v_page_sales bigint;
  v_page_deposits bigint;
  v_named_sales bigint;
  v_named_deposits bigint;
  v_close_sales bigint;
  v_close_deposits bigint;
  v_sentences jsonb;
begin
  if p_tenant_id is null or p_location_id is null or p_day is null or not isfinite(p_day) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if not platform_private.has_role(p_tenant_id, platform_private.report_roles()) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  select l.timezone, t.currency into v_zone, v_currency
  from platform.locations l
  join platform.tenants t on t.id = l.tenant_id
  where l.tenant_id = p_tenant_id and l.id = p_location_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- The start line, as cash_close_preview() and close_cash() have it: the
  -- first close ever made here, a reopened one too, else today.
  select c.business_date, c.timezone into v_start_date, v_start_zone
  from platform.cash_closes c
  where c.tenant_id = p_tenant_id and c.location_id = p_location_id
  order by c.at, c.id limit 1;
  v_ever_closed := found;
  v_today := platform_private.cash_business_date(clock_timestamp(), v_zone);
  if not v_ever_closed then
    v_start_date := v_today;
    v_start_zone := v_zone;
  end if;

  -- The day's live close: one at most (cash_closes_one_live).
  select * into v_close
  from platform.cash_closes c
  where c.tenant_id = p_tenant_id and c.location_id = p_location_id
    and c.business_date = p_day and c.status = 'closed';
  v_close_sales := coalesce(v_close.cash_in - v_close.cash_refunds, 0);
  v_close_deposits := coalesce(v_close.deposit_cash_in - v_close.deposit_cash_out, 0);

  with page as materialized (
    select m.payment_id, m.order_id, m.line, m.day, m.at, m.entered_at,
      case when m.sales <> 0 then 'sales' else 'deposits' end as money,
      m.sales + m.deposits as amount
    from platform_private.sales_moves(p_tenant_id, p_day, p_day, p_location_id) m
    where m.method = 'cash'
      -- Only what moves cash: tax the customer kept back may be stored with
      -- the method of its payment.
      and m.line in ('payment', 'refund', 'payment_undone', 'deposit_taken',
        'deposit_given_back', 'deposit_undone')
  ),
  counted as materialized (
    select i.payment_id, i.amount, i.bucket
    from platform.cash_close_items i
    where i.tenant_id = p_tenant_id and i.close_id = v_close.id and i.live
      and i.payment_id is not null
  ),
  apart as (
    -- The day's rows that this close did not count.
    select p.payment_id, p.order_id, p.line, p.day as row_day, p.at, p.money, p.amount,
      case
        when i.id is not null then 3
        when platform_private.cash_business_date(
          greatest(p.at, p.entered_at), v_start_zone) < v_start_date then 1
        else 2
      end as rank,
      c.business_date as day, coalesce(c.location_id, p_location_id) as location_id,
      c.id as close_id
    from page p
    -- One live close at most counted it (cash_close_items_payment_live).
    left join platform.cash_close_items i
      on i.tenant_id = p_tenant_id and i.payment_id = p.payment_id and i.live
    left join platform.cash_closes c on c.tenant_id = p_tenant_id and c.id = i.close_id
    where i.close_id is distinct from v_close.id or i.id is null
    union all
    -- The rows it counted that are not the day's here: where they are now.
    select k.payment_id, y.order_id,
      case k.bucket
        when 'cash_in' then 'payment'
        when 'cash_refunds' then case when y.typed_wrong then 'payment_undone' else 'refund' end
        when 'deposit_cash_in' then 'deposit_taken'
        else case when y.typed_wrong then 'deposit_undone' else 'deposit_given_back' end
      end,
      d.day, y.received_at,
      case when k.bucket in ('cash_in', 'cash_refunds') then 'sales' else 'deposits' end,
      k.amount,
      case when l.id = p_location_id then 4 else 5 end,
      case when l.id = p_location_id then d.day end, l.id, null::uuid
    from counted k
    join platform.payments y on y.tenant_id = p_tenant_id and y.id = k.payment_id
    join platform.locations l on l.tenant_id = p_tenant_id
      and l.id = platform_private.cash_location(p_tenant_id, y.order_id)
    cross join lateral (
      select platform_private.cash_business_date(y.received_at, l.timezone) as day
    ) d
    where not exists (select 1 from page p where p.payment_id = k.payment_id)
  ),
  sentences as (
    select a.rank, a.money, a.day, a.location_id, a.close_id, sum(a.amount) as amount,
      jsonb_agg(jsonb_build_object(
        'payment_id', a.payment_id, 'order_id', a.order_id, 'order_number', o.number,
        'line', a.line, 'amount', a.amount, 'at', a.at, 'day', a.row_day)
        order by a.at, a.payment_id) as entries
    from apart a
    left join platform.orders o on o.tenant_id = p_tenant_id and o.id = a.order_id
    group by a.rank, a.money, a.day, a.location_id, a.close_id
  )
  select
    (select coalesce(sum(p.amount) filter (where p.money = 'sales'), 0) from page p),
    (select coalesce(sum(p.amount) filter (where p.money = 'deposits'), 0) from page p),
    coalesce(sum(case when s.rank <= 3 then s.amount else -s.amount end)
      filter (where s.money = 'sales'), 0),
    coalesce(sum(case when s.rank <= 3 then s.amount else -s.amount end)
      filter (where s.money = 'deposits'), 0),
    coalesce(jsonb_agg(jsonb_build_object(
      'kind', (array['before_first_close', 'not_counted_yet', 'counted_in_other_close',
        'also_from_other_day', 'also_from_other_place'])[s.rank],
      'money', s.money, 'amount', s.amount, 'day', s.day, 'location_id', s.location_id,
      'location_name', l.name, 'close_id', s.close_id, 'rows', s.entries)
      order by s.rank, s.money desc, s.day, l.name, s.location_id), '[]')
    into v_page_sales, v_page_deposits, v_named_sales, v_named_deposits, v_sentences
  from sentences s
  left join platform.locations l on l.tenant_id = p_tenant_id and l.id = s.location_id;

  -- The close's side is its own stored figure and not its rows' sum, so
  -- this compares two things.
  if v_page_sales - v_close_sales <> v_named_sales
    or v_page_deposits - v_close_deposits <> v_named_deposits
  then
    raise exception 'cash_check_remainder' using errcode = 'P0001',
      detail = format('day %s: sales %s, deposits %s', p_day,
        v_page_sales - v_close_sales - v_named_sales,
        v_page_deposits - v_close_deposits - v_named_deposits);
  end if;

  return jsonb_build_object(
    'ok', true,
    'currency', v_currency,
    'location_id', p_location_id,
    'day', p_day,
    'timezone', v_zone,
    'today', v_today,
    'ever_closed', v_ever_closed,
    'close', case when v_close.id is not null then jsonb_build_object(
      'id', v_close.id, 'business_date', v_close.business_date, 'at', v_close.at,
      'closed_by', v_close.closed_by) end,
    'sales', jsonb_build_object('page', v_page_sales, 'close', v_close_sales,
      'difference', v_page_sales - v_close_sales),
    'deposits', jsonb_build_object('page', v_page_deposits, 'close', v_close_deposits,
      'difference', v_page_deposits - v_close_deposits),
    'sentences', v_sentences);
end;
$function$;

-- cash_close_preview(): as it stood (20270101001900). An undo stays among cash_refunds
-- or deposit_cash_out, as close_cash() stores it; its row says "undone", so that the page can
-- name it. Of the other takings, what was undone is a figure of its own.
create or replace function platform.cash_close_preview(p_tenant_id uuid, p_location_id uuid)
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
  v_moved bigint;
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
      o.number as order_number, k.collected_by
    from platform_private.cash_moves(
      p_tenant_id, p_location_id, true,
      (v_start_date - 3)::timestamp at time zone 'UTC') m
    left join platform.orders o on o.tenant_id = p_tenant_id and o.id = m.order_id
    left join platform.cash_collections k
      on m.source = 'collection' and k.tenant_id = p_tenant_id and k.id = m.id
    where platform_private.cash_business_date(m.entered_at, v_start_zone) >= v_start_date
  ),
  shown as (
    select m.ahead, m.at, m.id, jsonb_build_object(
      'source', m.source, 'id', m.id, 'business_date', m.business_date, 'bucket', m.bucket,
      'amount', m.amount, 'at', m.at, 'order_id', m.order_id, 'order_number', m.order_number,
      'who', m.who, 'collected_by', m.collected_by, 'late', m.late)
      || case when m.source = 'payment' and m.bucket in ('cash_refunds', 'deposit_cash_out')
          and exists (
            select 1 from platform.payments u
            where u.tenant_id = p_tenant_id and u.id = m.id and u.typed_wrong)
        then '{"undone": true}'::jsonb else '{}'::jsonb end as entry
    from moves m
  )
  select
    (select jsonb_build_object(
      'cash_in', coalesce(sum(m.amount) filter (where m.bucket = 'cash_in'), 0),
      'cash_refunds', coalesce(-sum(m.amount) filter (where m.bucket = 'cash_refunds'), 0),
      'cash_paid_out', coalesce(-sum(m.amount) filter (where m.bucket = 'cash_paid_out'), 0),
      'cash_collected', coalesce(-sum(m.amount) filter (where m.bucket = 'cash_collected'), 0),
      'deposit_cash_in',
        coalesce(sum(m.amount) filter (where m.bucket = 'deposit_cash_in'), 0),
      'deposit_cash_out',
        coalesce(-sum(m.amount) filter (where m.bucket = 'deposit_cash_out'), 0),
      'removed_before', v_before)
     from moves m where not m.ahead),
    (select coalesce(sum(m.amount), 0) from moves m where not m.ahead),
    (select coalesce(jsonb_agg(s.entry order by s.at, s.id), '[]') from shown s where not s.ahead),
    (select coalesce(jsonb_agg(s.entry order by s.at, s.id), '[]') from shown s where s.ahead)
    into v_figures, v_moved, v_rows, v_ahead;

  -- For information, never in the drawer: today's payments and refunds by
  -- every other method, each as its own figure. A kept deposit is a payment
  -- with method deposit. The day comes first (a coarse range on the time,
  -- then the date itself); an order's location is looked up only for the
  -- day's orders.
  with day as materialized (
    select p.order_id, p.kind, p.method, p.amount, p.typed_wrong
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
      coalesce(sum(d.amount) filter (where d.kind = 'refund' and not d.typed_wrong), 0)
        as refunded,
      coalesce(sum(d.amount) filter (where d.typed_wrong), 0) as undone
    from day d
    join here h on h.order_id = d.order_id
    group by d.method
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'method', b.method, 'received', b.received, 'refunded', b.refunded,
      'undone', b.undone)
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
    -- What should be in the drawer now: expected cash less what a reopened
    -- close had already taken out. For a warning alone. Never in "figures":
    -- close_cash() refuses a "seen" with any other key. Empty only when the
    -- location has no close at all, so no float is known.
    'drawer_now',
      coalesce(v_last.counted_cash - v_last.cash_removed, v_reopened_float)
        + v_moved - v_before,
    'rows', v_rows,
    'dated_ahead', v_ahead,
    'other_takings', v_takings);
end;
$function$;

-- record_reversal(): as it stood (20261130000100). A provider sends back a refund it
-- made, never an undo.
create or replace function platform_private.record_reversal(p_tenant_id uuid, p_reversal jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_order_id uuid;
  v_received timestamptz;
  v_source text;
  v_target_id uuid;
  v_currency text;
  v_repeat uuid;
  v_target record;
  v_id uuid;
begin
  perform platform_private.ledger_request(p_reversal, array['reverses_payment_id']);
  v_order_id := platform_private.json_uuid(p_reversal, 'order_id', 'invalid_request');
  v_received := platform_private.json_time(p_reversal, 'received_at', 'invalid_request');
  v_source := p_reversal ->> 'source';
  v_target_id := platform_private.json_uuid(p_reversal, 'reverses_payment_id', 'invalid_request');
  if v_order_id is null or v_target_id is null or v_received is null
    or v_source is null or v_source = 'staff'
    or p_reversal ? 'amount' or (p_reversal ->> 'method') is not null
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  select o.currency into v_currency
  from platform.orders o
  where o.id = v_order_id and o.tenant_id = p_tenant_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  v_repeat := platform_private.ledger_repeat(
    p_tenant_id, v_order_id, array['reversal'], p_reversal);
  if v_repeat is not null then
    return platform_private.ledger_answer(p_tenant_id, v_repeat, true);
  end if;

  select p.id, p.kind, p.amount, p.rate_groups into v_target
  from platform.payments p
  where p.id = v_target_id and p.tenant_id = p_tenant_id and p.order_id = v_order_id
    and p.kind in ('refund', 'chargeback', 'deposit_out') and not p.typed_wrong;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invalid_payment');
  end if;
  if exists (
    select 1 from platform.payments x where x.reverses_payment_id = v_target_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'already_reversed');
  end if;
  -- The money (or the deposit) is back: an archived order is unarchived
  -- and flagged.
  perform platform_private.unarchive_for_ledger(v_order_id);

  insert into platform.payments (
    tenant_id, order_id, kind, amount, currency, reverses_payment_id, provider, provider_ref,
    source, received_at, idempotency_key, receipt_ref, note, rate_groups
  )
  values (
    p_tenant_id, v_order_id, 'reversal', v_target.amount, v_currency, v_target.id,
    p_reversal ->> 'provider', p_reversal ->> 'provider_ref', v_source, v_received,
    platform_private.json_uuid(p_reversal, 'idempotency_key', 'invalid_request'),
    p_reversal ->> 'receipt_ref', p_reversal ->> 'note', v_target.rate_groups
  )
  returning id into v_id;

  if v_target.kind <> 'deposit_out' then
    perform platform_private.apply_order_credit(p_tenant_id, v_order_id);
  end if;
  return platform_private.ledger_answer(p_tenant_id, v_id, false);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  -- A row with the same provider reference, or the same idempotency key,
  -- written at this instant for another order: everything this call did
  -- is undone, and the next call finds that row.
  when unique_violation then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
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
  -- Last, so that its sentence is said only when nothing else stands in the
  -- way. What a deposit covers of the one asked is stored when it is taken,
  -- so one typed after this one covers too little once this one is gone.
  -- Asked of those that still stand: money of it is held or was kept. Two
  -- typed at the very same moment may be told apart the wrong way round
  -- (created_at is when each began); then the other one is undone first.
  if v_row.kind = 'deposit_in' and exists (
    select 1 from platform.payments d
    where d.tenant_id = p_tenant_id and d.order_id = v_row.order_id
      and d.kind in ('deposit_in', 'deposit_hold')
      and d.created_at > v_row.created_at
      and (platform_private.deposit_left(d.id) > 0 or exists (
        select 1 from platform.payments k
        where k.tenant_id = p_tenant_id and k.kind = 'deposit_capture'
          and k.deposit_source_id = d.id))
  ) then
    return 'undo_newer_deposit';
  end if;
  return null;
end;
$function$;

revoke all on function platform_private.undo_refusal(uuid, uuid, timestamptz)
  from public, anon, authenticated, service_role;

comment on function platform_private.undo_refusal(uuid, uuid, timestamptz) is
  'Why a ledger entry may not be undone, or null when it may: the one place that decides. Who may is asked by its callers.';

-- 4. What the order page offers "Undo" on ------------------------------------------------------
-- A deposit with a newer one on the order is offered too: the press then says
-- what to do first, where a missing button would say nothing.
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
      and coalesce(platform_private.undo_refusal(p_tenant_id, p.id, clock_timestamp()),
        'undo_newer_deposit') = 'undo_newer_deposit'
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
  ) <> 12 then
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
