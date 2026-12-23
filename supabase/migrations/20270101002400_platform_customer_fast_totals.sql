
-- Customer profiles, PR 3: the totals of a customer's profile, read at once
-- (docs/phase-1b-plan.md, section 12; the plan is "MW Customer Profiles",
-- revision 2 of the merge and anonymise plan, section 4).
--
--  1. lock_timeout.
--  2. What this migration expects to find (md5 of the bodies it re-creates
--     or repeats the rules of).
--  3. platform_private.customer_order_money(): one row per order of one
--     customer.
--  4. platform.customer_view(), re-created: only its totals query changes.
--  5. The end check.
--
-- customer_view() worked out its totals with one order_money_core() call per
-- order: right, and slow (500 orders took over a second). The new function
-- reads the customer's orders, charges, allocations and payments once each
-- and groups them by order. The answer of customer_view() is the same, key
-- for key and figure for figure.
--
-- THE RULES ARE order_money_core()'S, WRITTEN A SECOND TIME. The migration
-- that changes order_money_core(), order_charge_money(), payment_money() or
-- deposit_left() changes customer_order_money() with it.
-- tests/db/customer-profiles-totals.test.ts compares the two, order by order.
--
-- No table is locked or changed and no index is added: the opening block
-- only sets this migration's own 3-second lock timeout. Both functions are
-- stable reads that take no lock. Written once for Supabase and Neon.
--
-- Deploy order: none. The app reads the same answer before and after.

-- 1. lock_timeout -----------------------------------------------------------------------------
do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

-- 2. What this migration expects to find ------------------------------------------------------
-- customer_view(): 20270101001600. The other four are not changed: they are
-- the rules customer_order_money() repeats, so it must be read again if one
-- of them has moved on.
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in
    select * from (values
      ('platform.customer_view(uuid,uuid)', '3082c96c253b89177694f751612b624b'),
      ('platform_private.order_money_core(uuid,uuid)', '0ecbc2877ddbd4efe769620715fe7cde'),
      ('platform_private.order_charge_money(uuid,uuid)', '8226ea26e769f8edaf72020a1ac72277'),
      ('platform_private.payment_money(uuid,uuid)', '6353156d2baa5a4fbce479edc6541e6b'),
      ('platform_private.deposit_left(uuid)', '157904273097cc40ffd4df7618d780cc')
    ) as t(name, md5)
  loop
    if to_regprocedure(v.name) is null then
      raise exception '% is missing', v.name;
    end if;
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.md5 then
      raise exception '% is not the body its latest migration left (md5 %, expected %)',
        v.name, v_md5, v.md5;
    end if;
  end loop;
end;
$guard$;

-- 3. The money of each of a customer's orders -------------------------------------------------
-- One row per order, drafts included (status says so). Each figure is
-- order_money_core()'s; charged is the sum of the charges not voided.
--
-- A payment's "family" is the payment and what was taken back from it: its
-- refunds and write-offs (refunds_payment_id) and its chargeback
-- (reverses_payment_id). A deposit's, or a card hold's, is what was given
-- back, released or kept from it (deposit_source_id). Every row of a family
-- is on the same order (the keys of platform.payments).
--
-- TWO RULES, APART. A refund, write-off or chargeback that was reversed is
-- not money that went out. What it took off a charge still counts in what
-- is placed: the reversal put the money back on a charge by rows of the
-- payment itself, beside those.
create function platform_private.customer_order_money(p_tenant_id uuid, p_customer_id uuid)
returns table (
  order_id uuid, status text, currency text, charged bigint, paid bigint, open bigint,
  credit bigint, deposit_held bigint, holds_open bigint
)
language sql
stable
security definer
set search_path to ''
as $function$
  with orders as materialized (
    select o.id, o.status, o.currency
    from platform.orders o
    where o.tenant_id = p_tenant_id and o.customer_id = p_customer_id
  ),
  allocations as materialized (
    select a.order_id, a.charge_id, a.payment_id, a.amount
    from orders o
    join platform.payment_allocations a on a.tenant_id = p_tenant_id and a.order_id = o.id
  ),
  payments as materialized (
    select p.order_id, p.id, p.kind, p.amount, p.reverses_payment_id,
      case
        when p.kind in ('payment', 'withholding', 'deposit_in', 'deposit_hold') then p.id
        when p.kind in ('refund', 'credit_write_off') then p.refunds_payment_id
        when p.kind = 'chargeback' then p.reverses_payment_id
        else p.deposit_source_id
      end as family
    from orders o
    join platform.payments p on p.tenant_id = p_tenant_id and p.order_id = o.id
  ),
  -- One charge: its total and what is placed on it. A charge that only
  -- carries a flag has a total of 0, so it is in no figure.
  charge_money as (
    select c.order_id, c.total, c.total - coalesce(a.placed, 0) as open
    from orders o
    join platform.order_charges c on c.tenant_id = p_tenant_id and c.order_id = o.id
    left join (
      select x.charge_id, sum(x.amount) as placed from allocations x group by x.charge_id
    ) a on a.charge_id = c.id
    where c.status <> 'void'
  ),
  charge_sums as (
    select m.order_id, sum(m.total) as charged,
      sum(m.open) filter (where m.total > 0 and m.open > 0) as open,
      sum(-m.open) filter (where m.total < 0 and m.open < 0) as credit
    from charge_money m
    group by m.order_id
  ),
  -- One ledger row: was it reversed, and what it placed.
  payment_rows as (
    select p.order_id, p.id, p.kind, p.amount, p.family, v.id is not null as reversed,
      coalesce(a.placed, 0) as placed
    from payments p
    left join (
      select x.id, x.reverses_payment_id from payments x where x.kind = 'reversal'
    ) v on v.reverses_payment_id = p.id
    left join (
      select x.payment_id, sum(x.amount) as placed from allocations x group by x.payment_id
    ) a on a.payment_id = p.id
  ),
  -- One payment, deposit or card hold: what is left of it. free is worked
  -- out here, per payment, so that one below 0 never lowers another's.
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
  family_sums as (
    select f.order_id,
      sum(f.kept) filter (where f.kind in ('payment', 'withholding')) as paid,
      sum(f.kept - f.placed) filter (
        where f.kind in ('payment', 'withholding') and f.kept - f.placed > 0) as free,
      sum(f.kept) filter (where f.kind = 'deposit_in' and not f.reversed) as deposit_held,
      sum(f.kept) filter (where f.kind = 'deposit_hold' and not f.reversed) as holds_open
    from families f
    group by f.order_id
  ),
  -- A credit charge written off names no payment: the shop kept that money.
  kept_sums as (
    select r.order_id, sum(r.amount) as kept
    from payment_rows r
    where r.kind = 'credit_write_off' and r.family is null and not r.reversed
    group by r.order_id
  )
  select o.id, o.status, o.currency, coalesce(c.charged, 0)::bigint,
    (coalesce(f.paid, 0) - coalesce(k.kept, 0))::bigint, coalesce(c.open, 0)::bigint,
    (coalesce(c.credit, 0) + coalesce(f.free, 0))::bigint,
    coalesce(f.deposit_held, 0)::bigint, coalesce(f.holds_open, 0)::bigint
  from orders o
  left join charge_sums c on c.order_id = o.id
  left join family_sums f on f.order_id = o.id
  left join kept_sums k on k.order_id = o.id;
$function$;

-- Called only by customer_view(), which runs as its owner and has checked
-- the caller: granted to nobody.
revoke all on function platform_private.customer_order_money(uuid, uuid)
  from public, anon, authenticated, service_role;

-- 4. customer_view(): the same answer, its totals read at once --------------------------------
create or replace function platform.customer_view(p_tenant_id uuid, p_customer_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_row platform.customers%rowtype;
  v_totals jsonb;
begin
  if not platform_private.reads_orders(platform_private.read_role(p_tenant_id)) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  select * into v_row
  from platform.customers c
  where c.id = p_customer_id and c.tenant_id = p_tenant_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_row.merged_into_id is not null then
    return jsonb_build_object('ok', true, 'merged_into', v_row.merged_into_id);
  end if;
  if v_row.anonymised_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'anonymised');
  end if;

  select coalesce(jsonb_agg(
      jsonb_build_object(
        'currency', t.currency, 'orders', t.orders, 'charged', t.charged,
        'paid', t.paid, 'owed', t.owed, 'credit', t.credit)
      order by t.currency), '[]'::jsonb)
  into v_totals
  from (
    -- What each order's own page says, read for all the orders at once.
    select m.currency, count(*)::integer as orders,
      coalesce(sum(m.charged), 0)::bigint as charged,
      coalesce(sum(m.paid), 0)::bigint as paid,
      coalesce(sum(m.open), 0)::bigint as owed,
      coalesce(sum(m.credit), 0)::bigint as credit
    from platform_private.customer_order_money(p_tenant_id, p_customer_id) m
    where m.status <> 'draft'
    group by m.currency
  ) t;

  return jsonb_build_object(
    'ok', true,
    'customer', jsonb_build_object(
      'id', v_row.id, 'full_name', v_row.full_name, 'phone', v_row.phone,
      'email', v_row.email, 'line_id', v_row.line_id, 'nationality', v_row.nationality,
      'language', v_row.language, 'local_address', v_row.local_address,
      'notes', v_row.notes, 'tags', to_jsonb(v_row.tags),
      'archived_at', v_row.archived_at, 'created_at', v_row.created_at,
      'updated_at', v_row.updated_at),
    'flag', jsonb_build_object(
      'do_not_rent', v_row.do_not_rent, 'reason', v_row.do_not_rent_reason,
      'at', v_row.do_not_rent_at,
      'by', platform_private.person_name(v_row.do_not_rent_by)),
    'totals', v_totals,
    'completed_rentals', platform_private.completed_rentals(p_tenant_id, p_customer_id));
end;
$function$;

revoke all on function platform.customer_view(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.customer_view(uuid, uuid)
  to authenticated, service_role;

-- 5. The end check ----------------------------------------------------------------------------
-- Each a definer, stable, exactly search_path "", an ACL, and exactly these
-- roles may call it (besides its owner): no PUBLIC, no anon, nobody else.
do $check$
declare
  v record;
  v_oid oid;
begin
  for v in
    select * from (values
      ('platform_private.customer_order_money(uuid,uuid)', array[]::text[]),
      ('platform.customer_view(uuid,uuid)', array['authenticated', 'service_role'])
    ) as t(name, grantees)
  loop
    v_oid := to_regprocedure(v.name);
    if v_oid is null or not exists (
      select from pg_proc p
      where p.oid = v_oid
        and p.prosecdef
        and p.provolatile = 's'
        and p.proconfig is not distinct from array['search_path=""']
        and p.proacl is not null
        and array(
          select case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end
          from aclexplode(p.proacl) a
          where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner
          order by 1) = v.grantees
    ) then
      raise exception 'customer-fast-totals: %: not a definer, not stable, not pinned, or not callable by exactly its owner and %',
        v.name, v.grantees;
    end if;
  end loop;
end
$check$;
