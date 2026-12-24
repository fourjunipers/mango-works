-- Sales reports, merge 1, part two: money owed, and cash paid out by kind
-- (the plan is "MW Sales Reports Plan", revision 2, sections 4 and 5).
--
--  1. lock_timeout.
--  2. What this migration expects to find.
--  3. platform.money_owed().
--  4. platform.cash_out_by_kind().
--  5. The end check.
--
-- MONEY. money_owed() works out open, credit and deposit_held for every
-- order of a shop in one go. THE RULES ARE order_money_core()'S, WRITTEN
-- AGAIN, as customer_order_money() writes them for one customer: one call of
-- the core per order would take minutes for a large shop. The migration that
-- changes order_money_core(), order_charge_money(), payment_money() or
-- deposit_left() changes both. tests/db/money-owed.test.ts and
-- sales-parity.test.ts compare the two order by order, and
-- sales-one-place.test.ts pins the four.
--
-- Locks: none. Both are stable reads. No table is locked or changed and no
-- index is added: the opening block only sets this migration's own 3-second
-- lock timeout. No existing function is re-created. Written once for
-- Supabase and Neon.
--
-- Deploy order: none. Nothing reads these before merge 2.

-- 1. lock_timeout -----------------------------------------------------------------------------
do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

-- 2. What this migration expects to find ------------------------------------------------------
-- None of these is changed.
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in
    select * from (values
      ('platform_private.cash_location(uuid,uuid)', '7462187fb940958a2b381c7636cc2780'),
      ('platform_private.cash_moves(uuid,uuid,boolean,timestamp with time zone)',
        '5bf3ce64c2df4a7e6397dc2285414a90'),
      ('platform_private.deposit_left(uuid)', '157904273097cc40ffd4df7618d780cc'),
      ('platform_private.is_flag_only_charge(text,bigint)', 'a3f03d2e78c0946df080960e9bc5efa2'),
      ('platform_private.order_charge_money(uuid,uuid)', '8226ea26e769f8edaf72020a1ac72277'),
      ('platform_private.order_money_core(uuid,uuid)', '0ecbc2877ddbd4efe769620715fe7cde'),
      ('platform_private.payment_money(uuid,uuid)', '6353156d2baa5a4fbce479edc6541e6b')
    ) as t(name, md5)
  loop
    v_md5 := null;
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.md5 then
      raise exception '% is not the body its latest migration left (md5 %, expected %): check money_owed() and cash_out_by_kind()',
        v.name, coalesce(v_md5, 'none: it is missing'), v.md5;
    end if;
  end loop;
end;
$guard$;

-- 3. Money owed (MONEY) -----------------------------------------------------------------------
-- p_filters   location_id (an order's place is cash_location()'s, as in
--             sales_moves()), page (from 1) and page_size (1 to 1,000, 50 if
--             not said). None is needed: '{}' is the whole shop.
--
-- Answers { ok: false, reason } (not_allowed, not_found); or
--   currency, as_of (the moment "now" and "later" were judged), filters
--   totals   due_now, due_later, credit, deposits_held: of every order the
--            filter leaves, whatever the page
--   orders   how many orders are in each of the four
--   page, page_size, total (the orders with any of the four)
--   rows     the page: those who owe most now first, then most later, then
--            most credit, then most deposits; each order_id, order_number,
--            status, customer_id, customer_name, location_id,
--            location_name, due_now, due_since (the oldest open charge that
--            is due), due_later, next_due (the first that is not), credit,
--            deposits_held.
--
-- Due now and Due later are the open charges, split as the order page does
-- (order-view-read.ts): due when due_at, or created_at for a charge with no
-- due time, has come. A draft and a request nobody has answered owe
-- nothing: those are left out of these two, and of nothing else. Credit and
-- deposits held are of every order, canceled ones too.
create function platform.money_owed(p_tenant_id uuid, p_filters jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_key text;
  v_location_id uuid;
  v_page bigint;
  v_size bigint;
  v_now timestamptz := now();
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
    if v_key not in ('location_id', 'page', 'page_size') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_location_id := platform_private.json_uuid(p_filters, 'location_id', 'invalid_request');
  v_page := coalesce(platform_private.json_whole(p_filters, 'page', 'invalid_request'), 1);
  v_size := coalesce(platform_private.json_whole(p_filters, 'page_size', 'invalid_request'), 50);
  if v_page not between 1 and 1000000 or v_size not between 1 and 1000 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
  if v_location_id is not null and not exists (
    select 1 from platform.locations l where l.tenant_id = p_tenant_id and l.id = v_location_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  with placed_on_charge as (
    select a.charge_id, sum(a.amount) as amount
    from platform.payment_allocations a
    where a.tenant_id = p_tenant_id
    group by a.charge_id
  ),
  placed_by_payment as (
    select a.payment_id, sum(a.amount) as amount
    from platform.payment_allocations a
    where a.tenant_id = p_tenant_id
    group by a.payment_id
  ),
  reversals as (
    select v.reverses_payment_id as id
    from platform.payments v
    where v.tenant_id = p_tenant_id and v.kind = 'reversal'
  ),
  -- order_charge_money(): a charge's total less what is placed on it. One
  -- that only carries a flag has a total of 0, so it is in no figure.
  charge_money as (
    select c.order_id, c.total, c.total - coalesce(a.amount, 0) as open,
      coalesce(c.due_at, c.created_at) as due
    from platform.order_charges c
    left join placed_on_charge a on a.charge_id = c.id
    where c.tenant_id = p_tenant_id and c.status <> 'void'
  ),
  -- payment_money() and deposit_left(): one payment or deposit with all that
  -- went out of it, but for what was reversed.
  payment_rows as (
    select p.order_id, p.id, p.kind, p.amount,
      case
        when p.kind in ('payment', 'withholding', 'deposit_in') then p.id
        when p.kind in ('refund', 'credit_write_off') then p.refunds_payment_id
        when p.kind = 'chargeback' then p.reverses_payment_id
        else p.deposit_source_id
      end as family,
      r.id is not null as reversed,
      coalesce(a.amount, 0) as placed
    from platform.payments p
    left join reversals r on r.id = p.id
    left join placed_by_payment a on a.payment_id = p.id
    where p.tenant_id = p_tenant_id
  ),
  families as (
    select r.order_id,
      min(r.kind) filter (where r.id = r.family) as kind,
      bool_or(r.reversed) filter (where r.id = r.family) as reversed,
      sum(case when r.id = r.family then r.amount when r.reversed then 0 else -r.amount end)
        as kept,
      sum(r.placed) as placed
    from payment_rows r
    where r.family is not null
    group by r.order_id, r.family
  ),
  parts (order_id, due_now, due_later, due_since, next_due, credit, deposits_held) as (
    select m.order_id,
      case when m.due <= v_now then m.open else 0 end,
      case when m.due <= v_now then 0 else m.open end,
      case when m.due <= v_now then m.due end,
      case when m.due > v_now then m.due end,
      0::numeric, 0::numeric
    from charge_money m
    join platform.orders o on o.tenant_id = p_tenant_id and o.id = m.order_id
    where m.total > 0 and m.open > 0 and o.status not in ('draft', 'requested')
    union all
    select m.order_id, 0, 0, null, null, -m.open, 0
    from charge_money m
    where m.total < 0 and m.open < 0
    union all
    select f.order_id, 0, 0, null, null, greatest(f.kept - f.placed, 0), 0
    from families f
    where f.kind in ('payment', 'withholding')
    union all
    select f.order_id, 0, 0, null, null, 0, f.kept
    from families f
    where f.kind = 'deposit_in' and not f.reversed
  ),
  owed as (
    select p.order_id, sum(p.due_now) as due_now, sum(p.due_later) as due_later,
      min(p.due_since) as due_since, min(p.next_due) as next_due, sum(p.credit) as credit,
      sum(p.deposits_held) as deposits_held
    from parts p
    group by p.order_id
    having sum(p.due_now) <> 0 or sum(p.due_later) <> 0 or sum(p.credit) <> 0
      or sum(p.deposits_held) <> 0
  ),
  -- cash_location(): the order's first rental, else the default location.
  first_rentals as (
    select distinct on (n.order_id) n.order_id, n.location_id
    from platform.rentals n
    where n.tenant_id = p_tenant_id
    order by n.order_id, n.position, n.id
  ),
  listed as materialized (
    select w.*, coalesce(f.location_id, h.id) as location_id,
      o.number, o.status, o.customer_id
    from owed w
    join platform.orders o on o.tenant_id = p_tenant_id and o.id = w.order_id
    left join first_rentals f on f.order_id = w.order_id
    left join (
      select l.id from platform.locations l
      where l.tenant_id = p_tenant_id and l.is_default limit 1
    ) h on true
    where v_location_id is null or coalesce(f.location_id, h.id) = v_location_id
  ),
  page as (
    select l.*
    from listed l
    order by l.due_now desc, l.due_later desc, l.credit desc, l.deposits_held desc, l.order_id
    limit v_size offset (v_page - 1) * v_size
  )
  select jsonb_build_object(
    'ok', true,
    'currency', v_currency,
    'as_of', v_now,
    'filters', jsonb_build_object('location_id', v_location_id),
    'totals', jsonb_build_object(
      'due_now', coalesce(sum(l.due_now), 0),
      'due_later', coalesce(sum(l.due_later), 0),
      'credit', coalesce(sum(l.credit), 0),
      'deposits_held', coalesce(sum(l.deposits_held), 0)),
    'orders', jsonb_build_object(
      'due_now', count(*) filter (where l.due_now <> 0),
      'due_later', count(*) filter (where l.due_later <> 0),
      'credit', count(*) filter (where l.credit <> 0),
      'deposits_held', count(*) filter (where l.deposits_held <> 0)),
    'page', v_page,
    'page_size', v_size,
    'total', count(*),
    'rows', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'order_id', g.order_id, 'order_number', g.number, 'status', g.status,
          'customer_id', g.customer_id, 'customer_name', c.full_name,
          'location_id', g.location_id, 'location_name', p.name,
          'due_now', g.due_now, 'due_since', g.due_since,
          'due_later', g.due_later, 'next_due', g.next_due,
          'credit', g.credit, 'deposits_held', g.deposits_held)
          order by g.due_now desc, g.due_later desc, g.credit desc, g.deposits_held desc,
            g.order_id), '[]')
      from page g
      left join platform.customers c on c.tenant_id = p_tenant_id and c.id = g.customer_id
      left join platform.locations p on p.tenant_id = p_tenant_id and p.id = g.location_id))
    into v_answer
  from listed l;
  return v_answer;
end;
$function$;

revoke all on function platform.money_owed(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.money_owed(uuid, jsonb) to authenticated;

comment on function platform.money_owed(uuid, jsonb) is
  'What customers owe the shop now and later, and the credit and deposits it holds of theirs, with the orders. Owners and managers. Reads only.';

-- 4. Cash paid out by kind --------------------------------------------------------------------
-- p_filters   from, to (YYYY-MM-DD, both counted, 366 days at most), and
--             location_id if wanted.
--
-- Cash paid out of the drawer and not voided, on the day it was paid at its
-- location, as cash_moves() has it: by the location's zone as it is now,
-- which after a corrected zone can be another day than the one stored with
-- the expense.
--
-- Answers { ok: false, reason } (not_allowed, not_found); or currency,
-- filters, total, count; by_kind: every kind, also those with nothing, each
-- kind, amount, count; by_day: the days that have any, each day, amount,
-- count.
create function platform.cash_out_by_kind(p_tenant_id uuid, p_filters jsonb)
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
    if v_key not in ('from', 'to', 'location_id') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  foreach v_key in array array['from', 'to'] loop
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
  if v_dates[2] - v_dates[1] not between 0 and 365 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_location_id := platform_private.json_uuid(p_filters, 'location_id', 'invalid_request');
  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
  if v_location_id is not null and not exists (
    select 1 from platform.locations l where l.tenant_id = p_tenant_id and l.id = v_location_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  with spent as materialized (
    select e.category, e.amount, platform_private.cash_business_date(e.at, l.timezone) as day
    from platform.locations l
    join platform.cash_expenses e on e.tenant_id = p_tenant_id and e.location_id = l.id
    where l.tenant_id = p_tenant_id
      and (v_location_id is null or l.id = v_location_id)
      and e.voided_at is null
      -- Wide enough for every zone; the day itself is judged below.
      and e.at >= (v_dates[1] - 1)::timestamp at time zone 'UTC'
      and e.at < (v_dates[2] + 2)::timestamp at time zone 'UTC'
  ),
  counted as materialized (
    select s.* from spent s where s.day between v_dates[1] and v_dates[2]
  )
  select jsonb_build_object(
    'ok', true,
    'currency', v_currency,
    'filters', jsonb_build_object(
      'from', v_dates[1], 'to', v_dates[2], 'location_id', v_location_id),
    'total', coalesce(sum(c.amount), 0),
    'count', count(*),
    -- From the list, and from the rows too: a new kind is never left out.
    'by_kind', (
      select jsonb_agg(jsonb_build_object('kind', k.kind, 'amount', k.amount, 'count', k.n)
        order by k.place, k.kind)
      from (
        select x.kind, min(x.place) as place, coalesce(sum(x.amount), 0) as amount,
          count(x.amount) as n
        from (
          select a.kind, a.place, null::bigint as amount
          from unnest(array['fuel', 'parts', 'supplies', 'repair', 'delivery', 'other'])
            with ordinality a(kind, place)
          union all
          select r.category, null, r.amount from counted r
        ) x
        group by x.kind
      ) k),
    'by_day', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'day', d.day, 'amount', d.amount, 'count', d.n) order by d.day), '[]')
      from (
        select r.day, sum(r.amount) as amount, count(*) as n from counted r group by r.day
      ) d))
    into v_answer
  from counted c;
  return v_answer;
end;
$function$;

revoke all on function platform.cash_out_by_kind(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.cash_out_by_kind(uuid, jsonb) to authenticated;

comment on function platform.cash_out_by_kind(uuid, jsonb) is
  'Cash paid out of the drawer in a period, by kind and by day, without what was voided. Owners and managers. Reads only.';

-- 5. The end check ----------------------------------------------------------------------------
-- Each a definer, stable, exactly search_path "", an ACL, and exactly
-- authenticated may call it (besides its owner): no PUBLIC, no anon.
do $check$
declare
  v_name text;
begin
  foreach v_name in array array[
    'platform.money_owed(uuid,jsonb)', 'platform.cash_out_by_kind(uuid,jsonb)']
  loop
    if to_regprocedure(v_name) is null or not exists (
      select from pg_proc p
      where p.oid = to_regprocedure(v_name)
        and p.prosecdef
        and p.provolatile = 's'
        and p.proconfig is not distinct from array['search_path=""']
        and p.proacl is not null
        and array(
          select case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end
          from aclexplode(p.proacl) a
          where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner
          order by 1) = array['authenticated']
    ) then
      raise exception 'money-owed: %: not a definer, not stable, not pinned, or not callable by exactly its owner and authenticated',
        v_name;
    end if;
  end loop;
end
$check$;
