-- A restored order comes back with its money, and asks for a deposit that ended
-- (Mark, 26 Dec 2026). MONEY.
--
-- 1. KEPT AT THE CANCEL. "Keep the money" writes one credit_write_off for each
--    payment. The restore takes each back by a "reversal" row that names it,
--    the ledger's own way since 20261203000100 (keep_written_off_credit()):
--    nothing is deleted, order_balance(), payment_money(), Money owed and the
--    customer's totals leave a reversed write-off out already, and
--    sales_moves() has its line ("write_off_reversed": Credit kept, less, on
--    the day of the restore; sales don't move). No cash moves, and it gets no
--    paper. A refund that was given stays given.
-- 2. A DEPOSIT THAT ENDED OR WAS KEPT BEFORE THE LAST RESTORE covers its bikes
--    no more (order_deposits()): a card hold let go at the cancel is asked for
--    again. On an order that was never restored every number is as it was. An
--    end is dated by the earlier of when it happened and when it was written,
--    because a provider's news can come after the restore.
-- 3. The warning "order canceled" of a payment that counts again is settled by
--    the restore, with the note "Restored".
--
-- NEW: platform_private.restore_money(), called by restore_order() alone.
-- MADE AGAIN, bodies alone, each behind a guard:
--   platform_private.order_deposits()  marked "RESTORE", begin and end
--   platform.restore_order()           two calls of restore_money()
--
-- LOCKS. None new: restore_order() holds the order's row when it calls. Then
-- the ledger's rows (3.9), then the warning's row, as level_payment() does.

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
    ('platform_private.order_deposits(uuid,uuid)', '40aa15de8bfc24066a35fea909d84b17'),
    ('platform.restore_order(uuid,uuid)', '4c8d53a0e81ca3dcfb89ba2c39dc7b4d'),
    -- Not made again; the restore rests on how they read a reversed write-off.
    ('platform_private.order_balance(uuid,uuid)', '526c0506129d889af33524bbeb05d52c'),
    ('platform_private.payment_money(uuid,uuid)', '6353156d2baa5a4fbce479edc6541e6b'),
    ('platform_private.apply_order_credit(uuid,uuid)', '61ab839f5badaffe78f7dbbef3bab0d2'),
    ('platform_private.write_off_credit(uuid,uuid,text,boolean)',
      '267b78191f58520149d94be29ed2fa68')) f(name, body)
  loop
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.body then
      raise exception 'restore-money: % is not the newest body (md5 %)', v.name, v_md5;
    end if;
  end loop;
end;
$guard$;

create temporary table restore_money_before on commit drop as
select p.oid, p.prosecdef, p.provolatile, p.proowner, p.proacl::text as acl, p.proconfig
from pg_proc p
where p.oid = any (array[
  to_regprocedure('platform_private.order_deposits(uuid,uuid)'),
  to_regprocedure('platform.restore_order(uuid,uuid)')]);

-- 1. The money of a restored order ----------------------------------------------------------------
create function platform_private.restore_money(
  p_tenant_id uuid,
  p_order_id uuid,
  p_canceled_at timestamptz
)
returns void
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_who uuid := case when platform_private.app_role() is distinct from 'service_role'
    then platform_private.app_uid() end;
begin
  -- The order's row, which restore_order() holds already (no wait).
  perform 1 from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id
  for no key update;

  -- 1. What was kept after that cancel (write_off_credit(): one row for each
  -- payment, naming it). A row the cancel itself wrote carries the cancel's
  -- own time and stands for an earlier "keep": it stays, as does anything
  -- kept before.
  insert into platform.payments (
    tenant_id, order_id, kind, amount, currency, reverses_payment_id, source, recorded_by,
    received_at, rate_groups
  )
  select w.tenant_id, w.order_id, 'reversal', w.amount, w.currency, w.id,
    case when v_who is null then 'system' else 'staff' end, v_who, clock_timestamp(),
    w.rate_groups
  from platform.payments w
  where w.tenant_id = p_tenant_id and w.order_id = p_order_id
    and w.kind = 'credit_write_off' and w.refunds_payment_id is not null
    and w.created_at > p_canceled_at
    and not exists (
      select 1 from platform.payments v
      where v.kind = 'reversal' and v.reverses_payment_id = w.id)
  order by w.created_at, w.id;
  if found then
    perform platform_private.apply_order_credit(p_tenant_id, p_order_id);
  end if;

  -- 2. "Paid, but the order was canceled": no matter any more, when that
  -- payment counts on the order again. Its line needs a person who settled it.
  if v_who is not null then
    update platform.payment_red_lines l
    set settled_at = clock_timestamp(), settled_by = v_who, note = 'Restored'
    where l.tenant_id = p_tenant_id and l.order_id = p_order_id
      and l.what = 'order_canceled' and l.settled_at is null
      and exists (
        select 1
        from platform_private.payment_money(p_tenant_id, p_order_id) m
        join platform.payments p on p.id = m.payment_id
        where p.provider_ref = l.ref and m.out_amount = 0);
  end if;
end;
$function$;

revoke all on function platform_private.restore_money(uuid, uuid, timestamptz)
  from public, anon, authenticated, service_role;

-- 2. order_deposits(): as the deposit rule left it, with "RESTORE" ---------------------------------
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
  -- RESTORE (20270101003830), begin: when the order was last brought back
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

-- 3. restore_order(): as 20270101003800 left it, with the two calls --------------------------------
create or replace function platform.restore_order(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_caller text := platform_private.order_caller(p_tenant_id, p_order_id, 'cancel', 'cancel');
  v_locked uuid[];
  v_order record;
  v_rentals uuid[];
  v_charges uuid[];
  v_lines jsonb;
  v_line jsonb;
  v_answer jsonb;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  select o.channel, o.status, o.cancel_reason, o.canceled_at into v_order
  from platform.orders o where o.id = p_order_id;
  -- Moto Mangos' orders and the api's stay the server's.
  if platform_private.app_role() is distinct from 'service_role'
    and v_order.channel in ('marketplace', 'api')
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  -- A booking of the shop's own page is reserved again at once: a draft of
  -- it helps nobody (Mark, 25 Dec 2026). Read here with no lock, only to say
  -- what comes back; reserve_core() reads it again under the order's row.
  if v_order.channel = 'booking_page' then
    if v_order.status <> 'canceled' then
      return jsonb_build_object('ok', false, 'reason', 'not_canceled');
    end if;
    if v_order.cancel_reason = 'expired' or v_order.canceled_at is null then
      return jsonb_build_object('ok', false, 'reason', 'not_restorable');
    end if;
    -- Canceled while it was still an unpaid hold: it was never a booking.
    if not exists (
      select 1 from platform.payments p
      where p.tenant_id = p_tenant_id and p.order_id = p_order_id
    ) and not exists (
      select 1 from platform.audit_events a
      where a.tenant_id = p_tenant_id and a.entity = 'bookings'
        and a.entity_id = p_order_id::text
        and (a.action = 'confirm'
          or (a.action = 'reserve' and a.after -> 'hold' = 'false'::jsonb))
    ) then
      return jsonb_build_object('ok', false, 'reason', 'never_confirmed');
    end if;

    -- The rentals that cancel took, as booked, in their own order.
    select jsonb_agg(
      jsonb_build_object(
        'rental_id', n.id,
        'product_id', n.product_id,
        'location_id', n.location_id,
        'starts_at', to_char(n.starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'ends_at', to_char(n.ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'quantity', n.quantity)
      || case when n.parent_rental_id is null then '{}'::jsonb else jsonb_build_object(
        'parent', (
          select count(*)
          from platform.rentals m
          join platform.rentals parent on parent.id = n.parent_rental_id
          where m.tenant_id = n.tenant_id and m.order_id = n.order_id
            and m.status = 'canceled' and m.canceled_at = v_order.canceled_at
            and m.position < parent.position
        )) end
      order by n.position)
    into v_lines
    from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'canceled'
      and n.canceled_at = v_order.canceled_at;
    if v_lines is null then
      return jsonb_build_object('ok', false, 'reason', 'not_restorable');
    end if;

    -- A product retired meanwhile has nothing free, and is named as such.
    select l.value into v_line
    from jsonb_array_elements(v_lines) with ordinality l(value, ord)
    join platform.products p on p.id = (l.value ->> 'product_id')::uuid
    where p.tenant_id = p_tenant_id and p.retired_at is not null
    order by l.ord
    limit 1;
    if v_line is not null then
      v_answer := jsonb_build_object('ok', false, 'reason', 'unavailable');
    else
      begin
        v_answer := platform_private.reserve_core(
          p_tenant_id, jsonb_build_object('id', p_order_id), v_lines,
          jsonb_build_object('action', 'restore'));
      exception
        when sqlstate 'P0001' then
          -- Its customer was deleted; or a product or a place went, or the
          -- customer changed, between the read above and the locks.
          v_answer := jsonb_build_object('ok', false, 'reason',
            case when sqlerrm in ('customer_merged', 'customer_anonymised') then sqlerrm
              when sqlerrm in ('product_not_found', 'location_not_found', 'try_again')
                then 'try_again'
              else null end);
          if v_answer ->> 'reason' is null then
            raise;
          end if;
      end;
      if (v_answer ->> 'ok')::boolean then
        -- reserve_core() holds the order's row, still canceled by that cancel.
        perform platform_private.restore_money(p_tenant_id, p_order_id, v_order.canceled_at);
        return platform_private.edit_answer(p_tenant_id, p_order_id)
          || jsonb_build_object(
            'rental_ids', v_answer -> 'rental_ids', 'charge_ids', v_answer -> 'charge_ids');
      end if;
      v_line := v_lines -> (v_answer ->> 'line')::integer;
    end if;
    -- Which bike is missing.
    return (v_answer - 'line') || case when v_line is null then '{}'::jsonb else (
      select jsonb_build_object('rental_id', v_line -> 'rental_id', 'product_name', p.name)
      from platform.products p
      where p.id = (v_line ->> 'product_id')::uuid and p.tenant_id = p_tenant_id) end;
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
  set status = 'draft', cancelled_by = null, cancel_reason = null, cancel_note = null, no_show = false,
    canceled_at = null
  where o.id = p_order_id;
  -- Un-voided in one statement: the credit trigger runs once.
  update platform.order_charges c set status = 'open' where c.id = any (v_charges);
  perform platform_private.restore_money(p_tenant_id, p_order_id, v_order.canceled_at);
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

-- 4. The end check -------------------------------------------------------------------------------
do $check$
declare
  v record;
begin
  for v in select * from (values
    ('platform_private.order_deposits(uuid,uuid)', 'f97f3b74fb2b7a4f4cfecc097f593d13'),
    ('platform.restore_order(uuid,uuid)', '08f309023a34d415330b05db1f5d8ba9'),
    ('platform_private.restore_money(uuid,uuid,timestamp with time zone)',
      'a87391c7abd746aad891eae65f818be4')) f(name, body)
  loop
    if not exists (
      select 1 from pg_proc p
      where p.oid = to_regprocedure(v.name) and md5(p.prosrc) = v.body)
    then
      raise exception 'restore-money: % is not as wanted', v.name;
    end if;
  end loop;
  -- The same owner, rights and settings as before, for every role.
  if (select count(*) from restore_money_before) <> 2 or exists (
    select 1 from restore_money_before b
    left join pg_proc p on p.oid = b.oid
    where (p.prosecdef, p.provolatile, p.proowner, p.proacl::text, p.proconfig)
      is distinct from (b.prosecdef, b.provolatile, b.proowner, b.acl, b.proconfig))
  then
    raise exception 'restore-money: the rights or settings of a function changed';
  end if;
  if exists (
    select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where p.oid = to_regprocedure(
        'platform_private.restore_money(uuid,uuid,timestamp with time zone)')
      and a.grantee <> p.proowner)
  then
    raise exception 'restore-money: restore_money() is not closed';
  end if;
end;
$check$;
