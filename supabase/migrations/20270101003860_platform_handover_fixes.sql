-- HAND-OVER AND CHANGES (Mark, 24 to 26 Dec 2026).
--
-- A return is late by the database's clock, with 10 minutes for the counter:
--   return_rental(), return_early(): priced before the end and its grace,
--   confirmed more than 10 minutes later and after them: stale_price, with
--   "why": "late_now".
-- A pickup is for a booking whose time is not over: pick_up() answers
--   rental_over, with "rental_id" (the first) and "rental_ids" (all of them).
--   "already_out": [rental ids] says, for each one named, that the customer
--   has had the vehicle since the booked start: it takes the right to edit
--   return times. The rental and its record are then dated with that start, and
--   no reading is taken. Not when the records show the vehicle on another
--   hand-over during the booking: bike_elsewhere, with "order_id" and
--   "order_number". History has it ("already_out").
-- return_rental() refuses a time at which the vehicle was with a later
--   hand-over already: bike_out_since, "why": "return_time".
-- The undo of a return: revert_return() answers bike_out_since, with
--   "order_id" and "order_number", when one of its bikes or extras has gone
--   out again since.
-- cancel_order(), the whole order: sold_items_out while items for sale are
--   handed over; undoing the pickup puts them back.
-- report_gear_problem(), set_stock_quantity(): a piece that is out with a
--   customer is not free, also when its booked time is over.
-- restore_order(), back as a draft: an order whose customer was deleted
--   answers customer_anonymised, as an online booking does.
-- return_early() with "No charge": months not begun that nobody paid are no
--   longer owed. Its charge then holds credit lines, exactly those that
--   early_drops() works out under the order's row (else charges_changed), and
--   place_early_drops() sets each amount against the charge it came from. The
--   trigger order_charges_apply_credit() leaves that one charge alone
--   (platform.early_drop, transaction-local); nothing else sets it.
-- Limits of size on what an order, a product and a unit store, and on one
--   call: import_fleet() takes 1,000 models and 1,000 vehicles
--   (invalid_request), save_price_rule() a list of 5,000 products
--   (invalid_season).
--
-- Bodies alone, each behind a guard, and the same order of locks. One lock is
-- new: restore_order() takes the customer's row for key share, in its place
-- after the order's.

set local lock_timeout = '10s';

-- 0. What this migration expects to find ---------------------------------------------------------
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in select * from (values
    ('platform.pick_up(uuid,uuid,jsonb)',
      '8acc1e4eddfffbdf3c8c00e172c22da6'),
    ('platform.order_history(uuid,uuid)',
      '7bfc723ec6177866448ed6ae547f994c'),
    ('platform.return_rental(uuid,uuid,uuid,jsonb)',
      '1d569b097d05e603cb9efbf48f9cdb49'),
    ('platform.return_early(uuid,uuid,uuid,jsonb)',
      '20d22159d5735077e35361d040e34830'),
    ('platform.revert_return(uuid,uuid,uuid)',
      '3d2c8a59c95740159d9eb8d68b8eddf1'),
    ('platform_private.cancel_reservation(uuid,uuid,uuid,text,text)',
      '708b6eb578717cd06f8a37fc87fb143c'),
    ('platform.report_gear_problem(uuid,uuid,text,integer,uuid[],date,date,text)',
      '368bfc8239e2011e41370f8d6d4dcb89'),
    ('platform.set_stock_quantity(uuid,uuid,integer)',
      '49c4c9b6f9e318588a5299d3cf991c93'),
    ('platform.restore_order(uuid,uuid)',
      '08f309023a34d415330b05db1f5d8ba9'),
    ('platform_private.order_charges_apply_credit()',
      '9805c1da91acadba97e37b761c4e95b8'),
    ('platform.import_fleet(uuid,jsonb,jsonb)',
      'ec892f46e5a350757892266ca53d0cdf'),
    ('platform.save_price_rule(uuid,jsonb)',
      '9f6969873cd329018548425984dab673')) f(name, body)
  loop
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.body then
      raise exception 'handover: % is not the newest body (md5 %)', v.name, v_md5;
    end if;
  end loop;
end;
$guard$;

create temporary table handover_before on commit drop as
select p.oid, p.prosecdef, p.provolatile, p.proowner, p.proacl::text as acl, p.proconfig
from pg_proc p
where p.oid = any (array[
  to_regprocedure('platform.pick_up(uuid,uuid,jsonb)'),
  to_regprocedure('platform.order_history(uuid,uuid)'),
  to_regprocedure('platform.return_rental(uuid,uuid,uuid,jsonb)'),
  to_regprocedure('platform.return_early(uuid,uuid,uuid,jsonb)'),
  to_regprocedure('platform.revert_return(uuid,uuid,uuid)'),
  to_regprocedure('platform_private.cancel_reservation(uuid,uuid,uuid,text,text)'),
  to_regprocedure('platform.report_gear_problem(uuid,uuid,text,integer,uuid[],date,date,text)'),
  to_regprocedure('platform.set_stock_quantity(uuid,uuid,integer)'),
  to_regprocedure('platform.restore_order(uuid,uuid)'),
  to_regprocedure('platform_private.order_charges_apply_credit()'),
  to_regprocedure('platform.import_fleet(uuid,jsonb,jsonb)'),
  to_regprocedure('platform.save_price_rule(uuid,jsonb)')]);

-- When each of these units was really with a customer -------------------------------------------
-- One row for each hand-over: from the rental's pickup or the start of that
-- reservation's block, whichever is later (a swap starts a block), until the
-- swap or the return; "ended" is null while it is out. Once a bike was swapped
-- away, a pickup made again gives its rental a later time than the swap: then
-- the swap's own time counts. A read, no lock: the caller holds the units'.
create function platform_private.unit_uses(p_tenant_id uuid, p_unit_ids uuid[])
returns table (
  unit_id uuid,
  order_id uuid,
  rental_id uuid,
  reservation_id uuid,
  is_out boolean,
  began timestamptz,
  ended timestamptz
)
language sql
stable
security definer
set search_path = ''
as $function$
  select b.unit_id, r.booking_id, r.rental_id, r.id, r.state = 'out',
    case
      when r.swapped_at is not null
        and (n.picked_up_at is null or n.picked_up_at > r.swapped_at) then r.swapped_at
      else greatest(lower(b.period), n.picked_up_at)
    end,
    case when r.state = 'returned' then coalesce(r.swapped_at, n.returned_at) end
  from platform.unit_blocks b
  join platform.reservations r on r.tenant_id = b.tenant_id and r.id = b.reservation_id
  join platform.rentals n on n.tenant_id = r.tenant_id and n.id = r.rental_id
  where b.tenant_id = p_tenant_id and b.unit_id = any (p_unit_ids)
    and r.state in ('out', 'returned');
$function$;
revoke all on function platform_private.unit_uses(uuid, uuid[]) from public, anon, authenticated, service_role;

-- What "No charge" drops --------------------------------------------------------------------------
-- An early return with "No charge" (Mark, 25 Dec 2026): what is paid stays with
-- the shop, and months not begun that are not paid are no longer owed. This is
-- the one place that says what those are; return_early() asks it under the
-- order's row, and the window through early_return_drops().
--
-- From each open charge that is no difference, that no live difference names
-- (its price was changed after a payment), and of which nothing has begun at the
-- return: the lines of the rentals returned, with the VAT stored on them, at
-- most what is open on that charge at that VAT rate. A month has begun once
-- it started longer ago than the order's grace; a returned rental's first
-- month always has.
--
-- "lines": one for each line dropped, whole or in part ("rental" its place in
-- p_rentals, "charge_id", "gross" what it takes off). "months": the periods of
-- those rentals not begun, dropped or not. "changed": one of them stays owed
-- or paid because a difference names its charge. Amounts are text. A read, no
-- lock.
create function platform_private.early_drops(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rentals uuid[],
  p_at timestamptz
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  with grace as (
    select make_interval(mins => (o.charge_rules ->> 'grace_minutes')::integer) as after
    from platform.orders o
    where o.id = p_order_id and o.tenant_id = p_tenant_id
  ),
  charges as (
    select c.id, c.kind, exists (
        select 1 from platform.order_charges d
        where d.tenant_id = p_tenant_id and d.order_id = p_order_id
          and d.kind = 'difference' and d.status <> 'void' and d.total <> 0
          and d.snapshot -> 'difference_of' ? c.id::text
      ) as named
    from platform.order_charges c
    where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status <> 'void'
  ),
  ahead as (
    select l.id, l.charge_id, l.position, array_position(p_rentals, l.rental_id) - 1 as rental,
      l.product_id, l.product_type, l.period_start, l.period_end, l.amount, l.tax_rate_bp,
      coalesce(l.tax_inclusive, true) as inclusive, l.tax_amount,
      l.amount + case when l.tax_inclusive is false then l.tax_amount else 0 end as gross
    from platform.order_lines l
    join charges c on c.id = l.charge_id
    join platform.rentals n on n.id = l.rental_id
    cross join grace g
    where l.rental_id = any (p_rentals) and l.kind in ('period', 'extra') and l.closed_at is null
      and l.amount > 0 and l.period_end > p_at and p_at <= l.period_start + g.after
      and l.period_start > n.starts_at
  ),
  open as (
    select m.charge_id, row_number() over (
        order by m.due, m.created_at, m.kind_rank, m.charge_id) as pos
    from platform_private.order_charge_money(p_tenant_id, p_order_id) m
    join charges c on c.id = m.charge_id
    where m.total > 0 and m.open > 0 and c.kind <> 'difference' and not c.named
      and m.charge_id in (select a.charge_id from ahead a)
      -- Nothing on it has begun, of any rental.
      and not exists (
        select 1 from platform.order_lines l
        left join platform.rentals n on n.id = l.rental_id and n.id = any (p_rentals)
        cross join grace g
        where l.charge_id = m.charge_id
          and (l.kind not in ('period', 'extra') or l.period_start is null
            or p_at > l.period_start + g.after or l.period_start <= n.starts_at)
      )
      and not exists (
        select 1 from platform_private.charge_parts(m.charge_id) x where x.gross < x.placed)
  ),
  filled as (
    select a.*, o.pos,
      least(a.gross, greatest(0, x.gross - x.placed - coalesce(sum(a.gross) over (
        partition by a.charge_id, a.tax_rate_bp order by a.rental, a.position, a.id
        rows between unbounded preceding and 1 preceding), 0)))::bigint as take
    from ahead a
    join open o on o.charge_id = a.charge_id
    join lateral platform_private.charge_parts(a.charge_id) x
      on x.rate_bp is not distinct from a.tax_rate_bp
  ),
  -- A line dropped whole takes its stored VAT with it; of a part, the VAT is
  -- its share, rounded half up.
  dropped as (
    select f.*, case when f.take = f.gross then f.tax_amount
        else div(2 * f.tax_amount::numeric * f.take + f.gross, 2 * f.gross)::bigint end as tax
    from filled f
    where f.take > 0
  )
  select jsonb_build_object(
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
          'rental', d.rental, 'charge_id', d.charge_id, 'product_id', d.product_id,
          'product_type', d.product_type,
          'period_start', platform_private.json_time_text(greatest(d.period_start, p_at)),
          'period_end', platform_private.json_time_text(d.period_end),
          'amount', (d.take - case when d.inclusive then 0 else d.tax end)::text,
          'tax_rate_bp', d.tax_rate_bp, 'tax_inclusive', d.inclusive,
          'tax_amount', d.tax::text, 'gross', d.take::text)
        order by d.pos, d.rental, d.position, d.id)
      from dropped d), '[]'::jsonb),
    'months', coalesce((
      select jsonb_agg(distinct jsonb_build_array(
        a.rental, extract(epoch from greatest(a.period_start, p_at)),
        extract(epoch from a.period_end)))
      from ahead a), '[]'::jsonb),
    'changed', exists (
      select 1 from ahead a join charges c on c.id = a.charge_id
      where c.named or c.kind = 'difference'));
$function$;
revoke all on function platform_private.early_drops(uuid, uuid, uuid[], timestamptz) from public, anon, authenticated, service_role;

-- Sets what "No charge" drops against the charges it came from: for each, the
-- early return's charge gives and that charge takes, by "credit_applied" rows
-- that add up to 0, at that charge's own VAT rates. p_lines: the "lines" of
-- early_drops(). It takes the order's row itself, as every function that
-- writes ledger rows does; return_early() holds it already.
create function platform_private.place_early_drops(
  p_tenant_id uuid,
  p_order_id uuid,
  p_charge_id uuid,
  p_currency text,
  p_lines jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_drop record;
  v_payment uuid;
begin
  perform 1 from platform.orders o where o.id = p_order_id and o.tenant_id = p_tenant_id for no key update;
  for v_drop in
    select g.charge_id, sum(g.gross)::bigint as amount,
      jsonb_agg(jsonb_build_object('rate_bp', g.rate_bp, 'gross', g.gross::text)
        order by g.rate_bp nulls last) as groups
    from (
      select (e.value ->> 'charge_id')::uuid as charge_id,
        (e.value ->> 'tax_rate_bp')::integer as rate_bp,
        sum((e.value ->> 'gross')::bigint)::bigint as gross, min(e.ord) as ord
      from jsonb_array_elements(p_lines) with ordinality e(value, ord)
      group by 1, 2
    ) g
    group by g.charge_id
    order by min(g.ord)
  loop
    insert into platform.payments (
      tenant_id, order_id, kind, amount, currency, source, received_at
    )
    values (
      p_tenant_id, p_order_id, 'credit_applied', v_drop.amount, p_currency, 'system',
      clock_timestamp()
    )
    returning id into v_payment;
    insert into platform.payment_allocations (
      tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups
    )
    values
      (p_tenant_id, p_order_id, v_payment, p_charge_id, -v_drop.amount, 'transfer',
        platform_private.negate_groups(v_drop.groups)),
      (p_tenant_id, p_order_id, v_payment, v_drop.charge_id, v_drop.amount, 'transfer',
        v_drop.groups);
  end loop;
end;
$function$;
revoke all on function platform_private.place_early_drops(uuid, uuid, uuid, text, jsonb) from public, anon, authenticated, service_role;

-- The same for the window: what "No charge" would drop for this rental and its
-- extras that are out, what is paid on the order's charges, and what is open on
-- them now. A read, no lock.
create function platform.early_return_drops(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_id uuid,
  p_at timestamptz
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'work');
  v_rentals uuid[];
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null or p_at is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  -- As return_early() lists them: the rental first, then its extras.
  select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
  into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
    and (n.id = p_rental_id or n.parent_rental_id = p_rental_id)
    and exists (select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'out');
  if p_rental_id <> all (v_rentals) then
    return jsonb_build_object('ok', false, 'reason', 'not_out');
  end if;
  return jsonb_build_object('ok', true, 'rental_ids', to_jsonb(v_rentals))
    || (platform_private.early_drops(p_tenant_id, p_order_id, v_rentals, p_at) - 'months')
    || (select jsonb_build_object(
        'open', coalesce(sum(greatest(m.open, 0)) filter (where m.total > 0), 0)::text,
        'paid', coalesce((
          -- Money only: what an earlier return dropped is a credit, not paid.
          select sum(a.amount)
          from platform.payment_allocations a
          join platform.payments p on p.id = a.payment_id and p.kind <> 'credit_applied'
          join platform.order_charges c on c.id = a.charge_id and c.status <> 'void' and c.total > 0
          where c.tenant_id = p_tenant_id and c.order_id = p_order_id), 0)::text)
      from platform_private.order_charge_money(p_tenant_id, p_order_id) m
      where m.status <> 'void');
end;
$function$;
revoke all on function platform.early_return_drops(uuid, uuid, uuid, timestamptz) from public, anon;
grant execute on function platform.early_return_drops(uuid, uuid, uuid, timestamptz) to authenticated, service_role;

-- Limits of size ------------------------------------------------------------------------------
-- Far over what any screen sends. Counted here first: a row over one of them
-- stops this migration with the column's name, and nothing of it is kept.
do $sizes$
declare
  v record;
begin
  for v in
    select 'order_lines.note' as col, count(*) as n from platform.order_lines where length(note) > 2000
    union all select 'order_lines.snapshot', count(*) from platform.order_lines where length(snapshot::text) > 65536
    union all select 'order_charges.snapshot', count(*) from platform.order_charges where length(snapshot::text) > 1000000
    union all select 'order_charges.rate_groups', count(*) from platform.order_charges where length(rate_groups::text) > 16384
    union all select 'products.photos', count(*) from platform.products where length(array_to_string(photos, '')) > 3600
    union all select 'units.qr_token', count(*) from platform.units where length(qr_token) > 64
  loop
    if v.n > 0 then
      raise exception 'handover: % rows over the limit of platform.%', v.n, v.col;
    end if;
  end loop;
end;
$sizes$;

alter table platform.order_lines
  add constraint order_lines_note_size check (length(note) <= 2000),
  add constraint order_lines_snapshot_size check (length(snapshot::text) <= 65536);
-- One charge holds the prices of every bike on it: 200 bikes, the most an
-- order takes, stay far under this.
alter table platform.order_charges
  add constraint order_charges_snapshot_size check (length(snapshot::text) <= 1000000),
  add constraint order_charges_rate_groups_size check (length(rate_groups::text) <= 16384);
alter table platform.products
  add constraint products_photos_size check (length(array_to_string(photos, '')) <= 3600);
alter table platform.units
  add constraint units_qr_token_size check (length(qr_token) <= 64);

-- pick_up(): a booking whose time is over ---------------------------------------------------------
create or replace function platform.pick_up(
  p_tenant_id uuid,
  p_order_id uuid,
  p_request jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'work');
  v_request jsonb := coalesce(p_request, '{}'::jsonb);
  v_key text;
  v_asked uuid[];
  v_location uuid;
  v_location_sent boolean;
  v_rentals uuid[];
  v_sales uuid[];
  v_sale_products uuid[];
  v_locked uuid[];
  v_target uuid[];
  v_units uuid[];
  v_status text;
  v_blockers jsonb;
  v_now timestamptz;
  v_line uuid;
  v_sale record;
  -- "checks" (check-out PR 1): null when the key is absent.
  v_checks jsonb;
  v_read_units uuid[] := '{}';
  v_unit uuid;
  v_lower record;
  v_written jsonb;
  -- Before the booked start (20270101003800).
  v_early boolean := false;
  v_soon record;
  v_busy record;
  v_expired_products uuid[];
  v_expired_locations uuid[];
  -- "already_out" (20270101003860): the rentals the customer already has, by
  -- their bikes; with their extras; and their reservations.
  v_ticked uuid[] := '{}';
  v_ticked_all uuid[] := '{}';
  v_ticked_target uuid[] := '{}';
  v_over uuid[];
  v_elsewhere record;
  v_since record;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if jsonb_typeof(v_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_request) loop
    if v_key not in ('rental_ids', 'location_id', 'checks', 'early', 'already_out') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if v_request ? 'checks' then
    v_checks := platform_private.check_request(v_request -> 'checks', 'checks');
  end if;
  if v_request ? 'early' then
    if jsonb_typeof(v_request -> 'early') <> 'boolean' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_early := (v_request ->> 'early')::boolean;
  end if;
  if v_request ? 'rental_ids' and jsonb_typeof(v_request -> 'rental_ids') <> 'null' then
    if jsonb_typeof(v_request -> 'rental_ids') <> 'array'
      or jsonb_array_length(v_request -> 'rental_ids') not between 1 and 200
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    select array_agg(platform_private.json_uuid(
      jsonb_build_object('id', e.value), 'id', 'invalid_request'))
    into v_asked
    from jsonb_array_elements(v_request -> 'rental_ids') e;
    if array_position(v_asked, null) is not null then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    if exists (
      select 1 from unnest(v_asked) a
      where not exists (
        select 1 from platform.rentals n
        where n.id = a and n.tenant_id = p_tenant_id and n.order_id = p_order_id
      )
    ) then
      return jsonb_build_object('ok', false, 'reason', 'not_found');
    end if;
  end if;
  if v_request ? 'already_out' then
    if jsonb_typeof(v_request -> 'already_out') <> 'array'
      or jsonb_array_length(v_request -> 'already_out') not between 1 and 200
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    select array_agg(distinct platform_private.json_uuid(
      jsonb_build_object('id', e.value), 'id', 'invalid_request'))
    into v_ticked
    from jsonb_array_elements(v_request -> 'already_out') e;
    if array_position(v_ticked, null) is not null then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    -- It dates the pickup back, so it takes the right to edit return times.
    if platform_private.app_role() is not distinct from 'service_role'
      or not platform_private.staff_may(p_tenant_id, 'edit_return_time')
    then
      return jsonb_build_object('ok', false, 'reason', 'not_allowed');
    end if;
  end if;
  if v_checks is not null and exists (
    select 1 from jsonb_array_elements(v_checks) c
    where not exists (
      select 1 from platform.rentals n
      where n.id = (c.value ->> 'rental_id')::uuid
        and n.tenant_id = p_tenant_id and n.order_id = p_order_id
    )
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  v_location := platform_private.json_uuid(v_request, 'location_id', 'invalid_request');
  v_location_sent := v_location is not null;
  if v_location is not null and not exists (
    select 1 from platform.locations l where l.id = v_location and l.tenant_id = p_tenant_id
  ) then
    raise exception 'location_not_found' using errcode = 'P0001';
  end if;

  -- 1. Unlocked: the rentals to hand over (with their extras), the items
  -- for sale not handed over yet, and where from.
  select coalesce(array_agg(n.id order by n.id), '{}') into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
    and (v_asked is null or n.id = any (v_asked) or n.parent_rental_id = any (v_asked))
    and exists (
      select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'reserved'
    );
  select coalesce(array_agg(l.id order by l.id), '{}'),
    coalesce(array_agg(l.product_id order by l.id), '{}')
  into v_sales, v_sale_products
  from platform.order_lines l
  join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
  where l.tenant_id = p_tenant_id and l.order_id = p_order_id and l.kind = 'sale_item'
    and l.product_id is not null
    and coalesce((
      select sum(m.quantity) from platform.stock_movements m where m.order_line_id = l.id and m.kind in ('sold', 'returned')
    ), 0) >= 0;
  if cardinality(v_sales) > 0 and v_location is null then
    select min(r.location_id::text)::uuid into v_location
    from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out')
    having count(distinct r.location_id) = 1;
    if v_location is null then
      return jsonb_build_object('ok', false, 'reason', 'location_needed');
    end if;
  end if;

  -- 2. Product-and-location locks, sorted once; then the units' locks.
  v_locked := platform_private.lock_order_stock(
    p_tenant_id, p_order_id, '{}', v_sale_products,
    array_fill(v_location, array[cardinality(v_sale_products)]));
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select coalesce(array_agg(r.id order by r.id), '{}') into v_target
  from platform.reservations r
  where r.rental_id = any (v_rentals) and r.state = 'reserved';
  select coalesce(array_agg(distinct b.unit_id), '{}') into v_units
  from platform.unit_blocks b where b.reservation_id = any (v_target);
  perform platform_private.lock_units(v_units);

  -- 3. The order's row, first of the rows; then settle a run-out hold.
  perform 1 from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id
  for no key update;
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());

  -- 4. Read again under the order's row.
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select o.status into v_status from platform.orders o where o.id = p_order_id;
  if v_status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_booked');
  end if;
  -- The rentals were chosen before any lock: read them again (a revert, a
  -- return or a cancel may have landed in between).
  if v_rentals is distinct from (
    select coalesce(array_agg(n.id order by n.id), '{}')
    from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
      and (v_asked is null or n.id = any (v_asked) or n.parent_rental_id = any (v_asked))
      and exists (
        select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'reserved'
      )
  ) or v_target is distinct from (
    select coalesce(array_agg(r.id order by r.id), '{}') from platform.reservations r
    where r.rental_id = any (v_rentals) and r.state = 'reserved'
  ) or v_sales is distinct from (
    select coalesce(array_agg(l.id order by l.id), '{}')
    from platform.order_lines l
    join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
    where l.tenant_id = p_tenant_id and l.order_id = p_order_id and l.kind = 'sale_item'
      and l.product_id is not null
      and coalesce((
        select sum(m.quantity) from platform.stock_movements m where m.order_line_id = l.id and m.kind in ('sold', 'returned')
      ), 0) >= 0
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  -- The place the items for sale leave from, when the call did not name
  -- it, was worked out from the live reservations before any lock: work it
  -- out again (a move_unit() between that read and the locks takes the
  -- reservations to another place; review of PR 94). Its locks were taken
  -- for the first place.
  if cardinality(v_sales) > 0 and not v_location_sent
    and v_location is distinct from (
      select min(r.location_id::text)::uuid
      from platform.reservations r
      where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
        and r.state in ('held', 'reserved', 'out')
      having count(distinct r.location_id) = 1
    )
  then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if cardinality(v_target) = 0 and cardinality(v_sales) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'nothing_to_pick_up');
  end if;

  if cardinality(v_ticked) > 0 then
    -- Each names a bike (or a rental of its own) of this pickup; its extras go
    -- with it.
    if exists (
      select 1 from unnest(v_ticked) k
      where not exists (
        select 1 from platform.rentals n
        where n.id = k and n.id = any (v_rentals) and n.parent_rental_id is null)
    ) then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    select array_agg(n.id order by n.id) into v_ticked_all
    from platform.rentals n
    where n.id = any (v_rentals) and (n.id = any (v_ticked) or n.parent_rental_id = any (v_ticked));
    select coalesce(array_agg(r.id order by r.id), '{}') into v_ticked_target
    from platform.reservations r
    where r.id = any (v_target) and r.rental_id = any (v_ticked_all);
  end if;

  -- The checks against what this call hands over, read above under the
  -- order's row (check-out PR 1).
  if v_checks is not null then
    if exists (
      select 1 from jsonb_array_elements(v_checks) c
      where not exists (
        select 1 from platform.rentals n
        where n.id = (c.value ->> 'rental_id')::uuid and n.id = any (v_rentals)
          and n.product_type = 'vehicle'
          -- Nobody read a vehicle the customer already has.
          and n.id <> all (v_ticked_all)
      )
    ) then
      return jsonb_build_object('ok', false, 'reason', 'check_mismatch');
    end if;
    -- A vehicle with no unit needs no entry: "blocked" says so below.
    if exists (
      select 1 from platform.reservations r
      join platform.unit_blocks b on b.reservation_id = r.id
      where r.id = any (v_target) and r.product_type = 'vehicle'
        and r.id <> all (v_ticked_target)
        and not exists (
          select 1 from jsonb_array_elements(v_checks) c
          where (c.value ->> 'rental_id')::uuid = r.rental_id
        )
    ) then
      return jsonb_build_object('ok', false, 'reason', 'check_missing');
    end if;
    -- The shop's distance unit changed under an open page.
    if exists (
      select 1 from jsonb_array_elements(v_checks) c
      where c.value ->> 'odometer_unit' <> (
        select t.distance_unit from platform.tenants t where t.id = p_tenant_id)
    ) then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
    end if;
    select coalesce(array_agg(distinct b.unit_id), '{}') into v_read_units
    from platform.reservations r
    join platform.unit_blocks b on b.reservation_id = r.id
    join jsonb_array_elements(v_checks) c on (c.value ->> 'rental_id')::uuid = r.rental_id
    where r.id = any (v_target) and c.value ? 'odometer_km';
  end if;

  -- The unit rows, one pass in id order, each once: a unit that gets a
  -- reading at the strength the odometer's writer needs, never waited for;
  -- every other for key share, as before.
  for v_unit in select u from unnest(v_units) u order by u loop
    if v_unit = any (v_read_units) then
      begin
        perform 1 from platform.units u where u.id = v_unit for no key update nowait;
      exception
        when lock_not_available then
          return jsonb_build_object('ok', false, 'reason', 'try_again');
      end;
    else
      perform 1 from platform.units u where u.id = v_unit for key share;
    end if;
  end loop;

  v_blockers := platform_private.pickup_blockers(p_tenant_id, p_order_id, v_rentals);
  if jsonb_array_length(v_blockers) > 0 then
    return jsonb_build_object('ok', false, 'reason', 'blocked', 'blockers', v_blockers);
  end if;
  v_now := clock_timestamp();
  -- A booking whose time is over is not handed over: its dates are changed
  -- first (Mark, 24 Dec 2026). Unless the customer has had the vehicle all
  -- along and only the press was missing ("already_out"), said for each rental
  -- by itself.
  if exists (
    select 1 from platform.rentals n where n.id = any (v_ticked) and n.ends_at > v_now
  ) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  select array_agg(x.id order by x.position, x.id) into v_over
  from (
    select distinct m.id, m.position
    from platform.rentals n
    join platform.rentals m on m.id = coalesce(n.parent_rental_id, n.id)
    where n.id = any (v_rentals) and n.id <> all (v_ticked_all) and n.ends_at <= v_now
  ) x;
  if v_over is not null then
    return jsonb_build_object(
      'ok', false, 'reason', 'rental_over', 'rental_id', v_over[1],
      'rental_ids', to_jsonb(v_over));
  end if;
  -- The records say otherwise: during this booking the vehicle, or one of its
  -- extras, was with another hand-over.
  if cardinality(v_ticked_target) > 0 then
    select x.order_id, o.number, r.rental_id into v_elsewhere
    from platform.reservations r
    join platform.unit_blocks b on b.reservation_id = r.id
    join platform.rentals n on n.id = r.rental_id
    join platform_private.unit_uses(p_tenant_id, v_units) x
      on x.unit_id = b.unit_id and x.rental_id <> r.rental_id
      and x.began < n.ends_at and coalesce(x.ended, 'infinity'::timestamptz) > n.starts_at
    join platform.orders o on o.id = x.order_id
    where r.id = any (v_ticked_target)
    order by n.position, x.began, x.reservation_id
    limit 1;
    if found then
      return jsonb_build_object(
        'ok', false, 'reason', 'bike_elsewhere', 'rental_id', v_elsewhere.rental_id,
        'order_id', v_elsewhere.order_id, 'order_number', v_elsewhere.number);
    end if;
  end if;
  -- Before the booked start the vehicle must be free from now on: another
  -- booking, a hold or a repair in between is in the way, asked or not. What
  -- a hold that has run out still keeps is released below; what a returned
  -- rental still keeps ends with it.
  select r.rental_id, b.unit_id into v_busy
  from platform.reservations r
  join platform.unit_blocks b on b.reservation_id = r.id
  join platform.unit_blocks x on x.unit_id = b.unit_id and x.id <> b.id
    and x.period && tstzrange(v_now, lower(b.period), '[)')
  left join platform.reservations y on y.id = x.reservation_id
  where r.id = any (v_target) and lower(b.period) > v_now
    and y.state is distinct from 'returned'
    and not (y.state is not distinct from 'held' and y.hold_expires_at <= v_now)
  order by r.rental_id, b.unit_id
  limit 1;
  if found then
    return jsonb_build_object(
      'ok', false, 'reason', 'busy_before_start', 'rental_id', v_busy.rental_id,
      'unit_id', v_busy.unit_id);
  end if;
  -- From 60 minutes before the start staff simply hand over. Earlier than
  -- that the screen asks once, and sends "early" with the yes (Mark, 25 Dec
  -- 2026). Of several rentals, the one that starts last is named.
  if not v_early then
    select coalesce(n.parent_rental_id, n.id) as rental_id, r.starts_at into v_soon
    from platform.reservations r
    join platform.rentals n on n.id = r.rental_id
    where r.id = any (v_target) and lower(r.block_period) > v_now
      and r.starts_at > v_now + interval '60 minutes'
    order by r.starts_at desc, n.position
    limit 1;
    if found then
      return jsonb_build_object(
        'ok', false, 'reason', 'before_pickup_time', 'rental_id', v_soon.rental_id,
        'starts_at', v_soon.starts_at);
    end if;
  end if;
  -- A reading below the vehicle's: asked by the writer's own rule. Dated
  -- before the latest live reading it is only logged, and not asked about.
  if cardinality(v_read_units) > 0 then
    select r.rental_id, u.id as unit_id, u.current_odometer_km as current into v_lower
    from platform.reservations r
    join platform.unit_blocks b on b.reservation_id = r.id
    join platform.units u on u.id = b.unit_id
    join jsonb_array_elements(v_checks) c on (c.value ->> 'rental_id')::uuid = r.rental_id
    where r.id = any (v_target)
      and (c.value ->> 'odometer_km')::numeric < u.current_odometer_km
      and not coalesce((c.value ->> 'confirm_lower')::boolean, false)
      and not coalesce(v_now < (
        select o.at from platform.odometer_readings o
        where o.unit_id = u.id and o.superseded_by is null
        order by o.at desc, o.seq desc
        limit 1), false)
    order by r.rental_id
    limit 1;
    if found then
      return jsonb_build_object(
        'ok', false, 'reason', 'lower_reading', 'rental_id', v_lower.rental_id,
        'unit_id', v_lower.unit_id, 'current', v_lower.current);
    end if;
  end if;

  -- 5. Write, in an inner block: a refusal undoes it and nothing else.
  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    -- Holds that have run out, on a vehicle handed over before its start.
    -- Under the product locks held; only their blocks go.
    select array_agg(r.product_id), array_agg(r.location_id)
    into v_expired_products, v_expired_locations
    from platform.reservations r
    where r.id = any (v_target) and lower(r.block_period) > v_now;
    if v_expired_products is not null then
      perform platform_private.expire_holds(
        p_tenant_id, v_expired_products, v_expired_locations, v_now);
    end if;
    perform 1 from platform.reservations r where r.id = any (v_target) order by r.id for update;
    update platform.reservations r set state = 'out' where r.id = any (v_target);
    -- Handed over before the booked start: the vehicle is taken from now on.
    -- The booked dates and the reservation's own period stay, so
    -- revert_pickup() knows where the block began. Its unit's lock is held.
    update platform.unit_blocks b
    set period = tstzrange(
      greatest(v_now, (
        select max(upper(x.period)) from platform.unit_blocks x
        where x.unit_id = b.unit_id and x.id <> b.id
          and upper(x.period) > v_now and upper(x.period) <= lower(b.period)
      )), upper(b.period), '[)')
    where b.reservation_id = any (v_target) and lower(b.period) > v_now;
    update platform.rentals n
    set picked_up_at = case when n.id = any (v_ticked_all) then n.starts_at else v_now end,
      picked_up_by = platform_private.app_uid()
    where n.id = any (v_rentals);

    -- What each vehicle showed (check-out PR 1).
    v_written := platform_private.write_checks(
      p_tenant_id, p_order_id, array(select unnest(v_target) except select unnest(v_ticked_target)),
      v_checks, 'out', 'pickup', v_now);
    -- One the customer already had: its record says the booked start, and no
    -- reading.
    for v_since in
      select r.id, n.starts_at
      from platform.reservations r
      join platform.rentals n on n.id = r.rental_id
      where r.id = any (v_ticked_target)
      order by r.id
    loop
      v_written := v_written || platform_private.write_checks(
        p_tenant_id, p_order_id, array[v_since.id], null, 'out', 'pickup', v_since.starts_at);
    end loop;

    -- Items for sale leave stock now (plan §3.4). The guard takes the
    -- product-and-location lock this call already holds.
    for v_sale in
      select l.id, l.product_id, l.quantity
      from platform.order_lines l
      where l.id = any (v_sales)
      order by l.product_id, l.id
    loop
      v_line := v_sale.id;
      insert into platform.stock_movements (
        tenant_id, product_id, location_id, kind, quantity, order_line_id
      )
      values (p_tenant_id, v_sale.product_id, v_location, 'sold', -v_sale.quantity, v_sale.id);
    end loop;
    v_line := null;

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'pick_up', null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_target),
        'sale_line_ids', to_jsonb(v_sales), 'picked_up_at', v_now)
        || case when v_checks is null then '{}'::jsonb
          else jsonb_build_object('checks', v_written) end
        || case when cardinality(v_ticked) = 0 then '{}'::jsonb
          else jsonb_build_object('already_out', to_jsonb(v_ticked)) end);
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm, 'line', v_line);
  end;

  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id),
    'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_target),
    'sale_line_ids', to_jsonb(v_sales), 'picked_up_at', v_now);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- order_history(): what the customer already had --------------------------------------------------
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
          -- HANDOVER: a pickup recorded later, its rentals ("already_out").
          'already_out', case when a.action = 'pick_up' then a.after -> 'already_out' end,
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
          'source', p.source, 'received_at', p.received_at))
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

-- return_rental(): late by now; not after the next hand-over --------------------------------------
create or replace function platform.return_rental(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_id uuid,
  p_request jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'work');
  v_service boolean := platform_private.app_role() is not distinct from 'service_role';
  v_request jsonb := coalesce(p_request, '{}'::jsonb);
  v_key text;
  v_sent_at timestamptz;
  v_charge jsonb;
  v_waive text;
  v_reason text;
  v_free boolean := false;
  -- Decision H (CR2): the late time is free because the booking was (a
  -- 100% staff price change in force on the rental named).
  v_free_booking boolean := false;
  v_rentals uuid[];
  v_locked uuid[];
  v_target uuid[];
  v_units uuid[];
  v_status text;
  v_currency text;
  v_grace integer;
  v_main record;
  v_now timestamptz;
  -- Issue 234 R-B: the time the app priced at (P).
  v_priced timestamptz;
  v_at timestamptz;
  v_late boolean;
  v_line jsonb;
  v_index bigint;
  v_before uuid[];
  v_charge_id uuid;
  v_return_id uuid := gen_random_uuid();
  v_block record;
  v_end timestamptz;
  v_next timestamptz;
  v_clipped uuid[] := '{}';
  -- "check_in" (check-out PR 1), as the one entry of an array that names
  -- the rental; null when the key is absent.
  v_checks jsonb;
  v_read_unit uuid;
  v_unit uuid;
  v_current numeric;
  v_written jsonb;
  -- The hand-over after this one, of one of these units.
  v_since record;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null or jsonb_typeof(v_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_request) loop
    if v_key not in (
      'returned_at', 'late_charge', 'waive_reason', 'reason', 'no_late_charge', 'free_booking',
      'priced_at', 'check_in')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if v_request ? 'check_in' then
    v_checks := jsonb_build_array(
      platform_private.check_request(v_request -> 'check_in', 'check_in') -> 0
      || jsonb_build_object('rental_id', p_rental_id));
  end if;
  v_sent_at := platform_private.json_time(v_request, 'returned_at', 'invalid_request');
  -- Issue 234 R-B: "priced_at", the time the app priced the change at
  -- (P), only beside the time recorded and equal to it: a change the app
  -- priced at P is recorded at P.
  if v_request ? 'priced_at' then
    v_priced := platform_private.json_time(v_request, 'priced_at', 'invalid_request');
    if v_priced is null or v_sent_at is null or v_priced <> v_sent_at
      -- never beside a reason: a priced return is not a correction
      or v_request ? 'reason' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  if v_request ? 'late_charge' and jsonb_typeof(v_request -> 'late_charge') <> 'null' then
    v_charge := v_request -> 'late_charge';
    if jsonb_typeof(v_charge) <> 'object' or v_sent_at is null then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  if v_request ? 'waive_reason' and jsonb_typeof(v_request -> 'waive_reason') <> 'null' then
    v_waive := btrim(v_request ->> 'waive_reason');
    if jsonb_typeof(v_request -> 'waive_reason') <> 'string'
      or length(v_waive) not between 1 and 500 or v_charge is not null
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  -- Why a return is dated before now (20261207000100): text, 500 at most;
  -- blank is no reason.
  if v_request ? 'reason' and jsonb_typeof(v_request -> 'reason') <> 'null' then
    if jsonb_typeof(v_request -> 'reason') <> 'string'
      or length(v_request ->> 'reason') > 500
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_reason := nullif(btrim(v_request ->> 'reason'), '');
  end if;
  -- A late time priced at 0 (20261207000100): true only, with the time
  -- priced, never beside a charge or a waiver.
  if v_request ? 'no_late_charge' then
    if v_request -> 'no_late_charge' is distinct from 'true'::jsonb
      or v_sent_at is null or v_charge is not null or v_waive is not null
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_free := true;
  end if;
  -- "free_booking": true (CR2, decision H), only beside "no_late_charge":
  -- the late time costs nothing because the booking was free. Checked
  -- under the order's row below against the change in force.
  if v_request ? 'free_booking' then
    if v_request -> 'free_booking' is distinct from 'true'::jsonb or not v_free then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_free_booking := true;
  end if;
  if not exists (
    select 1 from platform.rentals n
    where n.id = p_rental_id and n.tenant_id = p_tenant_id and n.order_id = p_order_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- 1. Unlocked: the rental and its extras that are out, the named one
  -- first, then the extras by position (the late charge's line indexes).
  select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
  into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
    and (n.id = p_rental_id or n.parent_rental_id = p_rental_id)
    and exists (select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'out');
  -- The staff price changes in force on those rentals, for the late
  -- charge's lines (CR2, decision B: a carried change is accepted on them,
  -- as extend_rental() does). Read again under the order's row below.
  perform platform_private.set_price_change_rules(p_tenant_id, p_order_id, v_rentals, null, '{}');

  -- 2. Locks: products and places, then the units of the blocks it moves.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select coalesce(array_agg(r.id order by r.id), '{}') into v_target
  from platform.reservations r
  where r.rental_id = any (v_rentals) and r.state = 'out';
  select coalesce(array_agg(distinct b.unit_id), '{}') into v_units
  from platform.unit_blocks b where b.reservation_id = any (v_target);
  perform platform_private.lock_units(v_units);

  -- 3. The order's row; settle a run-out hold.
  perform 1 from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id
  for no key update;
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());

  -- 4. Read again.
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select o.status, o.currency into v_status, v_currency
  from platform.orders o where o.id = p_order_id;
  if v_status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_booked');
  end if;
  -- The rentals were chosen before any lock: read them again.
  if v_rentals is distinct from (
    select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
    from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
      and (n.id = p_rental_id or n.parent_rental_id = p_rental_id)
      and exists (
        select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'out'
      )
  ) or v_target is distinct from (
    select coalesce(array_agg(r.id order by r.id), '{}') from platform.reservations r
    where r.rental_id = any (v_rentals) and r.state = 'out'
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if p_rental_id <> all (v_rentals) then
    return jsonb_build_object('ok', false, 'reason', 'not_out');
  end if;
  if platform_private.price_change_rules_moved(p_tenant_id, p_order_id, v_rentals, null, '{}') then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;

  select n.ends_at, n.picked_up_at into v_main from platform.rentals n where n.id = p_rental_id;
  v_now := clock_timestamp();
  v_at := coalesce(v_sent_at, v_now);
  if v_at > v_now then
    return jsonb_build_object('ok', false, 'reason', 'in_the_future');
  end if;
  -- Issue 234 R-B: a price worked out more than 30 minutes before now
  -- (the database's clock, every lock held) is not taken: stale_price,
  -- nothing written. The app checks the same by its own clock first.
  if v_priced is not null and v_now - v_priced > interval '30 minutes' then
    return jsonb_build_object('ok', false, 'reason', 'stale_price');
  end if;
  -- Not late when it was priced, but late by now: priced again, so that the
  -- late time is on the screen. Up to 10 minutes between opening the return
  -- and confirming it make nobody late.
  if v_priced is not null and v_now - v_priced > interval '10 minutes' and exists (
    select 1 from platform.orders o
    where o.id = p_order_id
      and v_at <= v_main.ends_at
        + make_interval(mins => (o.charge_rules ->> 'grace_minutes')::integer)
      and v_now > v_main.ends_at
        + make_interval(mins => (o.charge_rules ->> 'grace_minutes')::integer))
  then
    return jsonb_build_object('ok', false, 'reason', 'stale_price', 'why', 'late_now');
  end if;
  if exists (
    select 1 from platform.rentals n
    where n.id = any (v_rentals) and n.picked_up_at is not null and n.picked_up_at > v_at
  ) then
    return jsonb_build_object('ok', false, 'reason', 'before_pickup');
  end if;
  -- At that time one of these bikes (or extras) was with the next hand-over
  -- already: it was back before that. The units' locks are held.
  select x.order_id, o.number, x.began into v_since
  from platform_private.unit_uses(p_tenant_id, v_units) mine
  join platform_private.unit_uses(p_tenant_id, v_units) x
    on x.unit_id = mine.unit_id and x.rental_id <> mine.rental_id and x.began > mine.began
  join platform.orders o on o.id = x.order_id
  where mine.reservation_id = any (v_target) and x.began <= v_at
  order by x.began, x.reservation_id
  limit 1;
  if found then
    return jsonb_build_object(
      'ok', false, 'reason', 'bike_out_since', 'why', 'return_time',
      'order_id', v_since.order_id, 'order_number', v_since.number, 'since', v_since.began);
  end if;
  -- A return dated more than two minutes before now (the database's clock)
  -- is a correction of the recorded time, as edit_return_time() is: it
  -- needs staff_can_edit_return_time (owners and managers always; never
  -- the server, which records a return as it happens) and a reason, kept
  -- on the return's audit event below (order_history() shows it). Two
  -- minutes allow for the app's clock and the database's.
  -- Issue 234 R-B: a return the app priced at P (priced_at, checked
  -- above to be at most 30 minutes back) is the return as it happened,
  -- recorded at P: no correction, so no permission and no reason.
  if v_at < v_now - interval '2 minutes' and v_priced is null then
    if v_service or not platform_private.staff_may(p_tenant_id, 'edit_return_time') then
      return jsonb_build_object('ok', false, 'reason', 'back_dated_not_allowed');
    end if;
    if v_reason is null then
      return jsonb_build_object('ok', false, 'reason', 'reason_needed');
    end if;
  end if;
  -- The order's grace (CR2, plan §7.1): fixed when the order was made,
  -- never the shop's setting of today.
  select (o.charge_rules ->> 'grace_minutes')::integer into v_grace
  from platform.orders o where o.id = p_order_id;
  v_late := v_at > v_main.ends_at + make_interval(mins => v_grace);

  if not v_late and (v_charge is not null or v_waive is not null or v_free) then
    return jsonb_build_object('ok', false, 'reason', 'not_late');
  end if;
  -- A waiver from the waive or the change-price permission (CR2, decision
  -- E), never from the server.
  if v_late and v_waive is not null
    and (v_service or not (platform_private.staff_may(p_tenant_id, 'waive_late_charge')
      or platform_private.staff_may(p_tenant_id, 'change_price')))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  -- Decision H: only with a 100% staff price change in force on the rental
  -- named (its vehicle line), the read set_price_change_rules() makes, of
  -- rows this call holds under the order's row. No permission: whoever may
  -- record the return may send it.
  if v_late and v_free_booking and not coalesce((
      select (x.r ->> 'num')::bigint = (x.r ->> 'den')::bigint
      from (select platform_private.price_change_rules_for(
        p_tenant_id, p_order_id, array[p_rental_id], null, '{}') -> p_rental_id::text as r) x),
      false)
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_late and v_charge is null and v_waive is null and not v_free then
    return jsonb_build_object(
      'ok', false, 'reason', 'late_charge_needed',
      'late_from', v_main.ends_at + make_interval(mins => v_grace),
      'ends_at', v_main.ends_at);
  end if;
  if v_waive is not null then
    v_charge := jsonb_build_object(
      'kind', 'late_return',
      'priced_at', platform_private.json_time_text(v_at),
      'total', 0, 'tax_total', 0, 'rate_groups', '[]'::jsonb, 'lines', '[]'::jsonb,
      'snapshot', jsonb_build_object(
        'waived', true, 'reason', v_waive,
        'period_start', platform_private.json_time_text(v_main.ends_at),
        'period_end', platform_private.json_time_text(v_at)));
  elsif v_charge is not null then
    -- A late charge is from each rental's end to the return time, for the
    -- rentals returned here, and more than 0. store_charges() checks that
    -- it adds up.
    if v_charge ->> 'kind' is distinct from 'late_return'
      or coalesce(platform_private.json_whole(v_charge, 'total', 'invalid_charge'), 0) <= 0
      or coalesce(platform_private.json_whole(v_charge, 'deposit', 'invalid_charge'), 0) <> 0
      or jsonb_typeof(v_charge -> 'lines') is distinct from 'array'
      or jsonb_array_length(v_charge -> 'lines') = 0
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    for v_line in select e.value from jsonb_array_elements(v_charge -> 'lines') e loop
      if jsonb_typeof(v_line) <> 'object' then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      v_index := platform_private.json_whole(v_line, 'rental', 'invalid_charge');
      if v_line ->> 'kind' not in ('period', 'extra')
        or v_index is null or v_index >= cardinality(v_rentals)
        or platform_private.json_time(v_line, 'period_end', 'invalid_charge') is distinct from v_at
        or platform_private.json_time(v_line, 'period_start', 'invalid_charge') is distinct from (
          select n.ends_at from platform.rentals n where n.id = v_rentals[v_index + 1])
      then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
    end loop;
  end if;

  -- The check-in of the rental named (check-out PR 1).
  if v_checks is not null then
    if not exists (
      select 1 from platform.rentals n
      where n.id = p_rental_id and n.product_type = 'vehicle'
    ) then
      return jsonb_build_object('ok', false, 'reason', 'check_mismatch');
    end if;
    -- The shop's distance unit changed under an open page.
    if v_checks -> 0 ->> 'odometer_unit' <> (
      select t.distance_unit from platform.tenants t where t.id = p_tenant_id)
    then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
    end if;
    if v_checks -> 0 ? 'odometer_km' then
      select b.unit_id into v_read_unit
      from platform.reservations r
      join platform.unit_blocks b on b.reservation_id = r.id
      where r.id = any (v_target) and r.rental_id = p_rental_id;
    end if;
  end if;

  -- The unit rows, one pass in id order, each once: the unit that gets a
  -- reading at the strength the odometer's writer needs, never waited for;
  -- every other for key share, as before.
  for v_unit in select u from unnest(v_units) u order by u loop
    if v_unit = v_read_unit then
      begin
        perform 1 from platform.units u where u.id = v_unit for no key update nowait;
      exception
        when lock_not_available then
          return jsonb_build_object('ok', false, 'reason', 'try_again');
      end;
    else
      perform 1 from platform.units u where u.id = v_unit for key share;
    end if;
  end loop;

  -- A reading below the vehicle's: asked by the writer's own rule. Dated
  -- before the latest live reading it is only logged, and not asked about.
  if v_read_unit is not null then
    select u.current_odometer_km into v_current
    from platform.units u where u.id = v_read_unit;
    if (v_checks -> 0 ->> 'odometer_km')::numeric < v_current
      and not coalesce((v_checks -> 0 ->> 'confirm_lower')::boolean, false)
      and not coalesce(v_at < (
        select o.at from platform.odometer_readings o
        where o.unit_id = v_read_unit and o.superseded_by is null
        order by o.at desc, o.seq desc
        limit 1), false)
    then
      return jsonb_build_object(
        'ok', false, 'reason', 'lower_reading', 'rental_id', p_rental_id,
        'unit_id', v_read_unit, 'current', v_current);
    end if;
  end if;

  -- 5. Write: rentals, reservations, blocks, then the charge.
  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_target) order by r.id for update;

    for v_block in
      select b.id, b.unit_id, b.period, r.id as reservation_id,
        upper(r.block_period) - r.ends_at as buffer_after
      from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      where b.reservation_id = any (v_target)
      order by hashtext(b.unit_id::text), b.unit_id
    loop
      select min(lower(x.period)) into v_next
      from platform.unit_blocks x
      where x.unit_id = v_block.unit_id and x.id <> v_block.id
        and lower(x.period) > lower(v_block.period);
      v_end := least(
        greatest(v_at + v_block.buffer_after, lower(v_block.period) + interval '1 second'),
        coalesce(v_next, 'infinity'::timestamptz));
      if v_end < v_at + v_block.buffer_after then
        v_clipped := v_clipped || v_block.unit_id;
      end if;
      if upper_inf(v_block.period) or v_end <> upper(v_block.period) then
        perform set_config('platform.returning_reservation', v_block.reservation_id::text, true);
        update platform.unit_blocks b
        set period = tstzrange(lower(b.period), v_end, '[)')
        where b.id = v_block.id;
        perform set_config('platform.returning_reservation', '', true);
      end if;
    end loop;

    update platform.reservations r set state = 'returned' where r.id = any (v_target);

    -- What each vehicle showed (check-out PR 1).
    v_written := platform_private.write_checks(
      p_tenant_id, p_order_id, v_target, v_checks, 'in', 'return', v_at);

    if v_charge is not null then
      select coalesce(array_agg(c.id), '{}') into v_before
      from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id;
      perform platform_private.store_charges(
        p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_charge), v_rentals,
        cardinality(v_rentals), true, array['late_return']);
      select c.id into v_charge_id
      from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.id <> all (v_before);
    end if;

    update platform.rentals n
    set returned_at = v_at, returned_by = platform_private.app_uid(),
      return_id = v_return_id, return_charge_id = v_charge_id
    where n.id = any (v_rentals);

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'return', null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_target),
        'returned_at', v_at, 'late', v_late, 'charge_id', v_charge_id,
        'waived', v_waive is not null, 'waive_reason', v_waive, 'reason', v_reason,
        'free_booking', v_free_booking,
        -- Late and not waived: whether a charge was stored (false: the late
        -- time priced at 0, nothing to pay).
        'with_money', case when v_late and v_waive is null then v_charge is not null end,
        'clipped_unit_ids', to_jsonb(v_clipped))
        || case when v_checks is null then '{}'::jsonb
          else jsonb_build_object('checks', v_written) end);
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id),
    'rental_ids', to_jsonb(v_rentals), 'returned_at', v_at, 'late', v_late,
    'charge_id', v_charge_id, 'clipped_unit_ids', to_jsonb(v_clipped));
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- return_early(): late by now; "No charge" drops months not begun ---------------------------------
create or replace function platform.return_early(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_id uuid,
  p_request jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_choice text;
  v_difference jsonb;
  v_has_change boolean := false;
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'work');
  v_key text;
  v_sent_at timestamptz;
  v_charge jsonb;
  v_line jsonb;
  v_leftover text;
  v_rentals uuid[];
  v_target uuid[];
  v_units uuid[];
  v_locked uuid[];
  v_status text;
  v_currency text;
  v_main record;
  v_now timestamptz;
  -- Issue 234 R-B: the time the app priced at (P).
  v_priced timestamptz;
  v_at timestamptz;
  v_index bigint;
  v_block record;
  v_end timestamptz;
  v_clipped uuid[] := '{}';
  v_before uuid[];
  v_charge_id uuid;
  v_return_id uuid := gen_random_uuid();
  v_closed uuid[];
  v_credit bigint;
  -- "check_in" (check-out PR 3): null when the key is absent.
  v_checks jsonb;
  v_read_unit uuid;
  v_unit uuid;
  v_current numeric;
  v_written jsonb;
  -- "No charge": the months it drops.
  v_drops jsonb;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null or p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('returned_at', 'charge', 'price_change', 'charges', 'priced_at', 'check_in') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if p_request ? 'check_in' then
    v_checks := jsonb_build_array(
      platform_private.check_request(p_request -> 'check_in', 'check_in') -> 0
      || jsonb_build_object('rental_id', p_rental_id));
  end if;
  v_sent_at := platform_private.json_time(p_request, 'returned_at', 'invalid_request');
  -- Issue 234 R-B: "priced_at", the time the app priced the change at
  -- (P), only beside the time recorded and equal to it: a change the app
  -- priced at P is recorded at P.
  if p_request ? 'priced_at' then
    v_priced := platform_private.json_time(p_request, 'priced_at', 'invalid_request');
    if v_priced is null or v_sent_at is null or v_priced <> v_sent_at then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  v_charge := p_request -> 'charge';
  -- A rental with a staff price change, returned early (Mark, 4 Dec 2026,
  -- decision 2): "price_change" is the choice for the days used: "keep"
  -- (the same percentage off: the early_return charge alone, as before),
  -- "recalculate" (the standard price: a difference charge taking back
  -- what was charged for the time used and billing it at list, its period
  -- line marked price_change_dropped) or "new" (a new price, the same
  -- shape with the period line a new change, needing
  -- staff_can_change_price). "charges" is that one difference charge.
  v_choice := p_request ->> 'price_change';
  v_difference := p_request -> 'charges';
  if (p_request ? 'price_change' and (jsonb_typeof(p_request -> 'price_change') <> 'string'
      or v_choice not in ('keep', 'recalculate', 'new')))
    or (v_difference is not null and (jsonb_typeof(v_difference) <> 'array'
      or jsonb_array_length(v_difference) <> 1
      or v_choice is distinct from 'recalculate' and v_choice is distinct from 'new'))
    or (v_choice in ('recalculate', 'new') and v_difference is null)
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if jsonb_typeof(v_charge) is distinct from 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
  perform platform_private.store_charges(
    p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_charge), null, 200, false,
    array['early_return']);
  if v_difference is not null then
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, v_difference, null, 200, false, array['difference']);
    -- Its lines: credits (what was charged for the time used, taken back)
    -- and the main rental's period line for the time used, marked as the
    -- choice says.
    if exists (
      select 1 from jsonb_array_elements(v_difference -> 0 -> 'lines') e
      where e.value ->> 'kind' not in ('credit', 'period')
        or (e.value ->> 'kind' = 'period' and (
          e.value -> 'rental' is distinct from '0'::jsonb
          or (v_choice = 'recalculate' and e.value -> 'price_change_dropped' is distinct from 'true'::jsonb)
          or (v_choice = 'new' and e.value -> 'price_changed' is distinct from 'true'::jsonb)))
    ) or (
      select count(*) from jsonb_array_elements(v_difference -> 0 -> 'lines') e
      where e.value ->> 'kind' = 'period') <> 1
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
  end if;
  v_leftover := v_charge -> 'snapshot' -> 'rental_change' ->> 'leftover';
  if v_leftover is null
    or v_leftover not in ('credit', 'refund', 'no_charge')
    or platform_private.json_int(v_charge, 'total', 'invalid_charge') > 0
    or exists (
      select 1 from jsonb_array_elements(coalesce(v_charge -> 'lines', '[]'::jsonb)) e
      where e.value ->> 'kind' <> 'credit')
  then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;
  if not platform_private.rental_change_allowed(p_tenant_id, 'leftover', v_leftover) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if not exists (
    select 1 from platform.rentals n
    where n.id = p_rental_id and n.tenant_id = p_tenant_id and n.order_id = p_order_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- 1. Unlocked: the rental and its extras that are out, the named one
  -- first, then the extras by position (the charge's line indexes).
  select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
  into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
    and (n.id = p_rental_id or n.parent_rental_id = p_rental_id)
    and exists (select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'out');

  -- 2. Locks: products and places, then the units of the blocks it ends.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select coalesce(array_agg(r.id order by r.id), '{}') into v_target
  from platform.reservations r
  where r.rental_id = any (v_rentals) and r.state = 'out';
  select coalesce(array_agg(distinct b.unit_id), '{}') into v_units
  from platform.unit_blocks b where b.reservation_id = any (v_target);
  perform platform_private.lock_units(v_units);

  -- 3. The order's row; settle a run-out hold.
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());

  -- 4. Read again.
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select o.status into v_status from platform.orders o where o.id = p_order_id;
  if v_status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_booked');
  end if;
  if v_rentals is distinct from (
    select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
    from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
      and (n.id = p_rental_id or n.parent_rental_id = p_rental_id)
      and exists (
        select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'out')
  ) or v_target is distinct from (
    select coalesce(array_agg(r.id order by r.id), '{}') from platform.reservations r
    where r.rental_id = any (v_rentals) and r.state = 'out'
  ) or v_units is distinct from (
    select coalesce(array_agg(distinct b.unit_id), '{}')
    from platform.unit_blocks b where b.reservation_id = any (v_target)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if p_rental_id <> all (v_rentals) then
    return jsonb_build_object('ok', false, 'reason', 'not_out');
  end if;
  -- The rentals it returns early with their changes: it makes them
  -- shorter, so a change may be dropped there without the permission
  -- (decision 2). The main rental's change needs the choice.
  perform platform_private.set_price_change_rules(
    p_tenant_id, p_order_id, v_rentals, null, v_rentals);
  v_has_change := (
    nullif(current_setting('platform.price_change_rules', true), '')::jsonb
  ) ? p_rental_id::text;
  if v_has_change and v_choice is null then
    return jsonb_build_object('ok', false, 'reason', 'price_change_choice_needed');
  end if;
  if not v_has_change and v_choice is not null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  select n.ends_at, n.picked_up_at into v_main from platform.rentals n where n.id = p_rental_id;
  v_now := clock_timestamp();
  v_at := coalesce(v_sent_at, v_now);
  if v_at > v_now then
    return jsonb_build_object('ok', false, 'reason', 'in_the_future');
  end if;
  -- Issue 234 R-B: a price worked out more than 30 minutes before now
  -- (the database's clock, every lock held) is not taken: stale_price,
  -- nothing written. The app checks the same by its own clock first.
  if v_priced is not null and v_now - v_priced > interval '30 minutes' then
    return jsonb_build_object('ok', false, 'reason', 'stale_price');
  end if;
  -- Not late when it was priced, but late by now: priced again, so that the
  -- late time is on the screen. Up to 10 minutes between opening the return
  -- and confirming it make nobody late.
  if v_priced is not null and v_now - v_priced > interval '10 minutes' and exists (
    select 1 from platform.orders o
    where o.id = p_order_id
      and v_at <= v_main.ends_at
        + make_interval(mins => (o.charge_rules ->> 'grace_minutes')::integer)
      and v_now > v_main.ends_at
        + make_interval(mins => (o.charge_rules ->> 'grace_minutes')::integer))
  then
    return jsonb_build_object('ok', false, 'reason', 'stale_price', 'why', 'late_now');
  end if;
  if exists (
    select 1 from platform.rentals n
    where n.id = any (v_rentals) and n.picked_up_at is not null and n.picked_up_at > v_at
  ) then
    return jsonb_build_object('ok', false, 'reason', 'before_pickup');
  end if;
  if v_at >= v_main.ends_at then
    return jsonb_build_object('ok', false, 'reason', 'not_early');
  end if;
  -- Each credit line takes back part of a period of one of the rentals
  -- returned, from the return time on.
  for v_line in select e.value from jsonb_array_elements(coalesce(v_charge -> 'lines', '[]'::jsonb)) e loop
    v_index := platform_private.json_whole(v_line, 'rental', 'invalid_charge');
    if v_index is null or v_index >= cardinality(v_rentals)
      or platform_private.json_time(v_line, 'period_start', 'invalid_charge') < v_at
      or platform_private.json_time(v_line, 'period_end', 'invalid_charge') > (
        select n.ends_at from platform.rentals n where n.id = v_rentals[v_index + 1])
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
  end loop;
  -- "No charge": the shop keeps what is paid, and months not begun that nobody
  -- paid are dropped: these lines and no others (20270101003860). A line for
  -- any other time is no "No charge"; the right months at other amounts mean
  -- that somebody paid, or a price changed, since they were shown.
  if v_leftover = 'no_charge' then
    v_drops := platform_private.early_drops(p_tenant_id, p_order_id, v_rentals, v_at);
    if exists (
      select 1 from jsonb_array_elements(coalesce(v_charge -> 'lines', '[]'::jsonb)) e
      where not v_drops -> 'months' @> jsonb_build_array(jsonb_build_array(
        platform_private.json_whole(e.value, 'rental', 'invalid_charge'),
        extract(epoch from platform_private.json_time(e.value, 'period_start', 'invalid_charge')),
        extract(epoch from platform_private.json_time(e.value, 'period_end', 'invalid_charge'))))
    ) then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    if (
      select jsonb_agg(x.line order by x.line)
      from (
        select jsonb_build_array(
          platform_private.json_whole(e.value, 'rental', 'invalid_charge'),
          e.value ->> 'product_id',
          extract(epoch from platform_private.json_time(e.value, 'period_start', 'invalid_charge')),
          extract(epoch from platform_private.json_time(e.value, 'period_end', 'invalid_charge')),
          -platform_private.json_int(e.value, 'amount', 'invalid_charge'),
          -coalesce(platform_private.json_int(e.value, 'tax_amount', 'invalid_charge'), 0),
          platform_private.json_whole(e.value, 'tax_rate_bp', 'invalid_charge'),
          coalesce((e.value ->> 'tax_inclusive')::boolean, true)) as line
        from jsonb_array_elements(coalesce(v_charge -> 'lines', '[]'::jsonb)) e
      ) x
    ) is distinct from (
      select jsonb_agg(x.line order by x.line)
      from (
        select jsonb_build_array(
          (e.value ->> 'rental')::bigint, e.value ->> 'product_id',
          extract(epoch from (e.value ->> 'period_start')::timestamptz),
          extract(epoch from (e.value ->> 'period_end')::timestamptz),
          (e.value ->> 'amount')::bigint, (e.value ->> 'tax_amount')::bigint,
          (e.value ->> 'tax_rate_bp')::bigint, (e.value ->> 'tax_inclusive')::boolean) as line
        from jsonb_array_elements(v_drops -> 'lines') e
      ) x
    ) then
      return jsonb_build_object('ok', false, 'reason', 'charges_changed');
    end if;
  end if;

  -- The check-in of the rental named (check-out PR 3), as return_rental()
  -- takes it.
  if v_checks is not null then
    if not exists (
      select 1 from platform.rentals n
      where n.id = p_rental_id and n.product_type = 'vehicle'
    ) then
      return jsonb_build_object('ok', false, 'reason', 'check_mismatch');
    end if;
    -- The shop's distance unit changed under an open page.
    if v_checks -> 0 ->> 'odometer_unit' <> (
      select t.distance_unit from platform.tenants t where t.id = p_tenant_id)
    then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
    end if;
    if v_checks -> 0 ? 'odometer_km' then
      select b.unit_id into v_read_unit
      from platform.reservations r
      join platform.unit_blocks b on b.reservation_id = r.id
      where r.id = any (v_target) and r.rental_id = p_rental_id;
    end if;
  end if;

  -- The unit rows, one pass in id order, each once: the unit that gets a
  -- reading at the strength the odometer's writer needs, never waited for;
  -- every other for key share, as before.
  for v_unit in select u from unnest(v_units) u order by u loop
    if v_unit = v_read_unit then
      begin
        perform 1 from platform.units u where u.id = v_unit for no key update nowait;
      exception
        when lock_not_available then
          return jsonb_build_object('ok', false, 'reason', 'try_again');
      end;
    else
      perform 1 from platform.units u where u.id = v_unit for key share;
    end if;
  end loop;

  -- A reading below the vehicle's: asked by the writer's own rule.
  v_current := platform_private.lower_reading(v_read_unit, v_checks -> 0, v_at);
  if v_current is not null then
    return jsonb_build_object(
      'ok', false, 'reason', 'lower_reading', 'rental_id', p_rental_id,
      'unit_id', v_read_unit, 'current', v_current);
  end if;

  -- 5. Write: rentals, reservations, blocks, then the charge.
  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_target) order by r.id for update;

    for v_block in
      select b.id, b.unit_id, b.period, upper(r.block_period) - r.ends_at as buffer_after
      from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      where b.reservation_id = any (v_target)
      order by hashtext(b.unit_id::text), b.unit_id
    loop
      v_end := platform_private.block_end_at(v_block.id, v_at, v_block.buffer_after);
      if v_end < v_at + v_block.buffer_after then
        v_clipped := v_clipped || v_block.unit_id;
      end if;
      if upper_inf(v_block.period) or v_end <> upper(v_block.period) then
        update platform.unit_blocks b set period = tstzrange(lower(b.period), v_end, '[)')
        where b.id = v_block.id;
      end if;
    end loop;
    update platform.reservations r set state = 'returned' where r.id = any (v_target);

    -- What each vehicle showed (check-out PR 3).
    v_written := platform_private.write_checks(
      p_tenant_id, p_order_id, v_target, v_checks, 'in', 'return_early', v_at);

    select coalesce(array_agg(c.id), '{}') into v_before
    from platform.order_charges c where c.tenant_id = p_tenant_id and c.order_id = p_order_id;
    -- What "No charge" drops goes onto the very months it came from, below:
    -- the credit trigger, which fills the oldest charge first, leaves it alone.
    if jsonb_array_length(v_drops -> 'lines') > 0 then
      perform set_config('platform.early_drop', p_order_id::text, true);
    end if;
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_charge), v_rentals,
      cardinality(v_rentals), true, array['early_return']);
    select c.id into v_charge_id
    from platform.order_charges c
    where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.id <> all (v_before);
    perform set_config('platform.early_drop', '', true);
    if jsonb_array_length(v_drops -> 'lines') > 0 then
      perform platform_private.place_early_drops(
        p_tenant_id, p_order_id, v_charge_id, v_currency, v_drops -> 'lines');
    end if;
    -- The choice for the days used: the difference charge (recalculate or
    -- new), each line checked against the rental's rule by store_charges();
    -- "keep" is said in History here, as a kept change is elsewhere.
    if v_difference is not null then
      perform platform_private.store_charges(
        p_tenant_id, p_order_id, v_currency, v_difference, v_rentals,
        cardinality(v_rentals), true, array['difference']);
    elsif v_choice = 'keep' then
      perform platform_private.audit(
        p_tenant_id, 'bookings', p_order_id::text, 'price_change_kept', null,
        jsonb_build_object(
          'rental_id', p_rental_id,
          'percent_bp', round((current_setting('platform.price_change_rules', true)::jsonb
            -> p_rental_id::text ->> 'num')::numeric * 10000
            / (current_setting('platform.price_change_rules', true)::jsonb
            -> p_rental_id::text ->> 'den')::numeric)::integer));
    end if;

    -- The billed periods left unused: closed at the return time
    -- (revert_return() opens them again by that time).
    with closed as (
      update platform.order_lines l set closed_at = v_at
      from platform.order_charges c
      where c.id = l.charge_id and c.status <> 'void' and l.rental_id = any (v_rentals)
        and l.kind in ('period', 'extra') and l.closed_at is null and l.period_end > v_at
      returning l.id
    )
    select coalesce(array_agg(closed.id order by closed.id), '{}') into v_closed from closed;

    update platform.rentals n
    set returned_at = v_at, returned_by = platform_private.app_uid(),
      return_id = v_return_id, return_charge_id = v_charge_id
    where n.id = any (v_rentals);

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'return_early', null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_target),
        'returned_at', v_at, 'charge_id', v_charge_id, 'leftover', v_leftover,
        'total', (v_charge ->> 'total'), 'closed_line_ids', to_jsonb(v_closed),
        'clipped_unit_ids', to_jsonb(v_clipped), 'price_change', v_choice)
        || case when v_checks is null then '{}'::jsonb
          else jsonb_build_object('checks', v_written) end);
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  v_credit := ((platform_private.order_money_core(p_tenant_id, p_order_id)) ->> 'credit')::bigint;
  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id),
    'rental_ids', to_jsonb(v_rentals), 'returned_at', v_at, 'charge_id', v_charge_id,
    'clipped_unit_ids', to_jsonb(v_clipped),
    'refund_due', case when v_leftover = 'refund'
      then least(v_credit, -platform_private.json_int(v_charge, 'total', 'invalid_charge'))
      else 0 end);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- revert_return(): not when the bike has gone out again -------------------------------------------
create or replace function platform.revert_return(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'revert');
  v_main record;
  v_rentals uuid[];
  v_target uuid[];
  v_locked uuid[];
  v_units uuid[];
  v_status text;
  v_block record;
  -- The early return's difference charge (decision 2's recalculate or new
  -- price), taken back with the return (Mark, 4 Dec 2026).
  v_diff record;
  v_diff_money bigint;
  v_taken uuid;
  v_restored jsonb := '[]'::jsonb;
  -- The jobs whose holds are in the way (fleet care 5b).
  v_jobs jsonb;
  v_others boolean;
  -- The hand-over since, of one of these units.
  v_since record;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  select n.return_id, n.return_charge_id, n.status, n.returned_at, n.late_charged into v_main
  from platform.rentals n
  where n.id = p_rental_id and n.tenant_id = p_tenant_id and n.order_id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_main.return_id is null or v_main.status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_returned');
  end if;

  -- 1. Unlocked: what that return wrote.
  select coalesce(array_agg(n.id order by n.id), '{}') into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.return_id = v_main.return_id;
  select coalesce(array_agg(r.id order by r.id), '{}') into v_target
  from platform.reservations r
  where r.rental_id = any (v_rentals) and r.state = 'returned' and r.swapped_at is null;

  -- 2. Locks: the order's live rows and the ones it makes live again.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, v_target, '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select coalesce(array_agg(distinct b.unit_id), '{}') into v_units
  from platform.unit_blocks b where b.reservation_id = any (v_target);
  perform platform_private.lock_units(v_units);

  -- 3. The order's row; settle a run-out hold.
  perform 1 from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id
  for no key update;
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());

  -- 4. Read again.
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select o.status into v_status from platform.orders o where o.id = p_order_id;
  if v_status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_booked');
  end if;
  -- The return as it stands under the order's row: another revert and
  -- return in between would have given it another id.
  if (select n.return_id from platform.rentals n where n.id = p_rental_id)
      is distinct from v_main.return_id
    or (select n.return_charge_id from platform.rentals n where n.id = p_rental_id)
      is distinct from v_main.return_charge_id
    -- Its status too: read before the locks (cancel_rental, stage 5, will
    -- cancel a rental under this same row; review of PR 94).
    or (select n.status from platform.rentals n where n.id = p_rental_id)
      is distinct from 'booked'
  then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if v_rentals is distinct from (
    select coalesce(array_agg(n.id order by n.id), '{}') from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.return_id = v_main.return_id
  ) or v_target is distinct from (
    select coalesce(array_agg(r.id order by r.id), '{}') from platform.reservations r
    where r.rental_id = any (v_rentals) and r.state = 'returned' and r.swapped_at is null
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if cardinality(v_target) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'not_returned');
  end if;
  -- Money on the return's charge: refused, nothing written. So is a return
  -- whose time was edited with money moved (a difference beside the charge,
  -- stage 6).
  if v_main.late_charged is not null then
    return jsonb_build_object('ok', false, 'reason', 'charge_has_money');
  end if;
  if v_main.return_charge_id is not null and exists (
    select 1 from platform.order_charges c
    where c.id = v_main.return_charge_id and c.status <> 'void'
  ) and coalesce((
    select sum(a.amount)
    from platform.payment_allocations a
    -- A credit charge set against it (credit_applied: not money, §6.4) is
    -- not money on it: the void undoes that row and the credit is back
    -- (stage 6; an early return's own credit, applied to an unpaid charge).
    join platform.payments f on f.id = a.payment_id and f.kind <> 'credit_applied'
    where a.charge_id = v_main.return_charge_id
  ), 0) <> 0 then
    return jsonb_build_object('ok', false, 'reason', 'charge_has_money');
  end if;

  -- One of these bikes (or extras) is out on another reservation, or went out
  -- again at or after this return. A booking that is still ahead is no
  -- hand-over. The units' locks are held, and a pickup needs them, so the
  -- answer can't change before the write.
  select x.order_id, o.number into v_since
  from platform_private.unit_uses(p_tenant_id, v_units) x
  join platform.orders o on o.id = x.order_id
  where x.reservation_id <> all (v_target) and (x.is_out or x.began >= v_main.returned_at)
  order by x.is_out desc, x.began desc, x.reservation_id
  limit 1;
  if found then
    return jsonb_build_object(
      'ok', false, 'reason', 'bike_out_since', 'order_id', v_since.order_id,
      'order_number', v_since.number);
  end if;

  perform 1 from platform.units u where u.id = any (v_units) order by u.id for key share;

  -- 5. Write: rentals, reservations, blocks, then the charge.
  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_target) order by r.id for update;

    -- Each block back to the booked end (the reservation's block_period,
    -- kept in step by extend_rental()). A reservation a swap closed is not
    -- among them: it stays returned (§14, stage 4).
    -- Longer than now: the guard refuses it on a unit no longer in the
    -- fleet, and the exclusion constraint if the time was booked since.
    for v_block in
      select b.id, upper(r.block_period) as booked_end, b.period
      from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      where b.reservation_id = any (v_target)
      order by hashtext(b.unit_id::text), b.unit_id
    loop
      if upper_inf(v_block.period) or upper(v_block.period) <> v_block.booked_end then
        update platform.unit_blocks b
        set period = tstzrange(lower(b.period), v_block.booked_end, '[)')
        where b.id = v_block.id;
      end if;
    end loop;

    update platform.reservations r set state = 'out' where r.id = any (v_target);
    -- Its check-in records are voided (check-out PR 1). The odometer log and
    -- the vehicle keep the reading: it was read.
    update platform.inspections i
    set voided_at = clock_timestamp(), voided_by = platform_private.app_uid()
    where i.reservation_id = any (v_target) and i.kind = 'in' and i.voided_at is null;
    -- An early return's closed periods open again (they were closed at its
    -- time, stage 6).
    if exists (
      select 1 from platform.order_charges c
      where c.id = v_main.return_charge_id and c.kind = 'early_return'
    ) then
      update platform.order_lines l set closed_at = null
      where l.rental_id = any (v_rentals) and l.closed_at = v_main.returned_at;
    end if;
    update platform.rentals n
    set returned_at = null, returned_by = null, return_id = null, return_charge_id = null,
      late_charged = null
    where n.id = any (v_rentals);
    -- The return's charge, voided (it holds no money: checked above). The
    -- credit trigger runs and finds nothing to release.
    update platform.order_charges c set status = 'void'
    where c.id = v_main.return_charge_id and c.status = 'open';
    -- An early return that recalculated a special price, or set a new one,
    -- wrote a difference charge beside its own (return_early(), "price_change"
    -- in its snapshot, written in the same transaction). Reverting the return
    -- restores the special price whole (Mark, 4 Dec 2026): that charge is
    -- voided when it holds no money, and when it does it stays and a credit
    -- beside it takes it back line by line (each line's period and amount,
    -- negated: a period line becomes a credit line, a credit line a manual
    -- line). The rental's change is then in force again
    -- (price_change_rules_for() leaves out a line taken back whole).
    for v_diff in
      select c.id, c.total, c.tax_total, c.rate_groups, c.snapshot, c.currency
      from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id
        and c.kind = 'difference' and c.status <> 'void' and c.snapshot ? 'price_change'
        and c.created_at = (
          select r.created_at from platform.order_charges r where r.id = v_main.return_charge_id)
        and exists (
          select 1 from platform.order_lines l
          where l.charge_id = c.id and l.rental_id = any (v_rentals))
      order by c.id
    loop
      select coalesce(sum(a.amount), 0) into v_diff_money
      from platform.payment_allocations a
      join platform.payments f on f.id = a.payment_id and f.kind <> 'credit_applied'
      where a.charge_id = v_diff.id;
      if v_diff_money = 0 then
        update platform.order_charges c set status = 'void' where c.id = v_diff.id;
        v_restored := v_restored || jsonb_build_object('charge_id', v_diff.id, 'voided', true);
      else
        insert into platform.order_charges (
          tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total, deposit,
          rate_groups, snapshot
        )
        values (
          p_tenant_id, p_order_id, 'difference', v_diff.currency, now(), null,
          -v_diff.total, -v_diff.tax_total, 0,
          coalesce((
            select jsonb_agg(
              (select jsonb_object_agg(k.key, case
                  when k.key = 'rate_bp' then k.value
                  when jsonb_typeof(k.value) = 'number' then to_jsonb(-(k.value #>> '{}')::numeric)
                  when jsonb_typeof(k.value) = 'string' and (k.value #>> '{}') ~ '^-?[0-9]+$'
                    then to_jsonb((-(k.value #>> '{}')::bigint)::text)
                  else k.value end)
               from jsonb_each(g.value) k))
            from jsonb_array_elements(v_diff.rate_groups) g), '[]'::jsonb),
          jsonb_build_object(
            'non_taxable', (-coalesce((v_diff.snapshot ->> 'non_taxable')::bigint, 0))::text,
            'totals', jsonb_build_object('total', (-v_diff.total)::text, 'vat', (-v_diff.tax_total)::text),
            'difference_of', jsonb_build_array(v_diff.id),
            'taken_back_by', 'revert_return')
        )
        returning id into v_taken;
        insert into platform.order_lines (
          tenant_id, order_id, charge_id, rental_id, kind, product_id, product_type,
          period_start, period_end, quantity, amount, tax_rate_bp, tax_profile_id,
          tax_profile_name, tax_inclusive, tax_amount, deposit, currency, note, position
        )
        select p_tenant_id, p_order_id, v_taken, l.rental_id,
          case when l.amount > 0 then 'credit' else 'manual' end,
          l.product_id, l.product_type, l.period_start, l.period_end, l.quantity,
          -l.amount, l.tax_rate_bp, l.tax_profile_id, l.tax_profile_name, l.tax_inclusive,
          -l.tax_amount, 0, l.currency, 'Taken back from charge ' || v_diff.id, l.position
        from platform.order_lines l where l.charge_id = v_diff.id;
        v_restored := v_restored || jsonb_build_object(
          'charge_id', v_diff.id, 'voided', false, 'credit_charge_id', v_taken);
      end if;
    end loop;
    if jsonb_array_length(v_restored) > 0 then
      perform platform_private.audit(
        p_tenant_id, 'bookings', p_order_id::text, 'price_change_restored', null,
        jsonb_build_object('rental_id', p_rental_id, 'charges', v_restored));
    end if;

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'revert_return', null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_target),
        'voided_charge_id', v_main.return_charge_id));
  exception
    when exclusion_violation then
      -- What stands in the time this undo wanted. One that is a job's (its
      -- own hold, still downtime on its own vehicle) is named: voiding the
      -- job clears it (fleet care 5b).
      select
        jsonb_agg(x.job order by x.opened_at, x.job_id) filter (where x.job_id is not null),
        bool_or(x.job_id is null)
      into v_jobs, v_others
      from (
        select j.id as job_id, j.opened_at,
          jsonb_build_object(
            'job_id', j.id, 'unit_id', j.unit_id, 'status', j.status,
            'opened_at', j.opened_at,
            'tasks', coalesce((
              select jsonb_agg(
                jsonb_build_object('task_id', t.id, 'code', t.code, 'name', t.name)
                order by t.position, t.id)
              from platform.maintenance_job_tasks mt
              join platform.service_tasks t on t.id = mt.task_id
              where mt.job_id = j.id), '[]'::jsonb),
            'from', min(lower(b.period)),
            'until', case when not bool_or(upper_inf(b.period)) then max(upper(b.period)) end
          ) as job
        from platform.unit_blocks w
        join platform.reservations r on r.id = w.reservation_id
        join platform.unit_blocks b
          on b.unit_id = w.unit_id
          and lower(b.period) < upper(r.block_period)
          and (upper_inf(b.period) or upper(b.period) > lower(w.period))
          and (b.reservation_id is null or b.reservation_id <> all (v_target))
        left join platform.maintenance_jobs j
          on j.unit_id = b.unit_id and b.kind = 'downtime'
          and (j.block_id = b.id or b.id = any (j.earlier_block_ids))
        where w.reservation_id = any (v_target)
        group by j.id
      ) x;
      if v_jobs is not null then
        return jsonb_build_object('ok', false, 'reason', 'unit_taken',
          'in_the_way', jsonb_build_object('jobs', v_jobs, 'others', v_others));
      end if;
      return jsonb_build_object('ok', false, 'reason', 'unit_taken');
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id),
    'rental_ids', to_jsonb(v_rentals), 'voided_charge_id', v_main.return_charge_id);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- cancel_reservation(): not while sold items are handed over --------------------------------------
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
set lock_timeout = '6s'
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
  -- Items for sale that the customer has: the pickup is undone first, which
  -- puts them back in stock.
  if v_whole and exists (
    select 1 from platform.stock_movements m
    join platform.order_lines l on l.id = m.order_line_id
    where l.tenant_id = p_tenant_id and l.order_id = p_order_id
      and m.kind in ('sold', 'returned')
    group by l.id
    having sum(m.quantity) < 0
  ) then
    return jsonb_build_object('ok', false, 'reason', 'sold_items_out');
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
    -- The whole order's charges go, a refunded or written-off credit charge
    -- with them; a write-off is kept on the money it kept (Mark, 1 Dec 2026).
    perform platform_private.void_order_charges(p_tenant_id, p_order_id);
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

-- report_gear_problem(): what is out is not free --------------------------------------------------
create or replace function platform.report_gear_problem(
  p_product_id uuid,
  p_location_id uuid,
  p_kind text,
  p_quantity integer default null,
  p_unit_ids uuid[] default null,
  p_happened_on date default null,
  p_expected_back date default null,
  p_notes text default null
)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_product platform.products;
  v_today date;
  v_on date;
  v_notes text := nullif(btrim(p_notes), '');
  v_from timestamptz := date_trunc('minute', now());
  v_ids uuid[];
  v_free uuid[];
  v_units uuid[];
  v_labels jsonb;
begin
  if p_kind is null or p_kind not in ('repair', 'lost', 'damaged') then
    raise exception 'invalid_kind' using errcode = 'P0001';
  end if;
  v_product := platform_private.stock_product(
    p_product_id, p_location_id,
    platform_private.gear_roles(case p_kind
      when 'repair' then 'mark_repair'
      when 'lost' then 'mark_lost'
      else 'write_off'
    end),
    '{gear}');

  v_today := platform_private.location_today(p_location_id);
  v_on := coalesce(p_happened_on, v_today);
  if v_on > v_today then
    raise exception 'date_in_future' using errcode = 'P0001';
  end if;
  if p_expected_back is not null and (p_kind <> 'repair' or p_expected_back < v_on) then
    raise exception 'expected_before_happened' using errcode = 'P0001';
  end if;
  if length(v_notes) > 500 then
    raise exception 'notes_too_long' using errcode = 'P0001';
  end if;

  select array_agg(distinct u) into v_ids from unnest(p_unit_ids) u where u is not null;
  if v_ids is null and (p_quantity is null or p_quantity < 1 or p_quantity > 1000) then
    raise exception 'quantity_out_of_range' using errcode = 'P0001';
  end if;
  if v_ids is not null and p_quantity is not null and p_quantity <> cardinality(v_ids) then
    raise exception 'quantity_out_of_range' using errcode = 'P0001';
  end if;

  perform platform_private.lock_product_stock(p_product_id, array[p_location_id]);
  perform platform_private.lock_units(array(
    select id from platform.units
    where product_id = p_product_id and location_id = p_location_id
      and status in ('active', 'maintenance')
  ));

  -- In use and free: unlabelled ones first, the newest of those first.
  select coalesce(array_agg(u.id order by (u.label is not null), u.created_at desc, u.id), '{}')
  into v_free
  from platform.units u
  where u.product_id = p_product_id and u.location_id = p_location_id
    and u.status = 'active'
    and not exists (
      select 1 from platform.unit_blocks b
      where b.unit_id = u.id and (upper_inf(b.period) or upper(b.period) > now())
    )
    -- Still with a customer after its booked time.
    and not exists (
      select 1 from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      where b.unit_id = u.id and r.state = 'out'
    );

  if v_ids is not null then
    if exists (
      select 1 from unnest(v_ids) i
      where not exists (
        select 1 from platform.units u
        where u.id = i and u.product_id = p_product_id and u.location_id = p_location_id
      )
    ) then
      raise exception 'unit_not_found' using errcode = 'P0001';
    end if;
    if not v_ids <@ v_free then
      raise exception 'unit_not_free' using errcode = 'P0001';
    end if;
    v_units := v_ids;
  else
    if cardinality(v_free) < p_quantity then
      raise exception 'not_enough_free'
        using errcode = 'P0001', detail = cardinality(v_free)::text;
    end if;
    v_units := v_free[1:p_quantity];
  end if;

  select jsonb_agg(u.label order by u.label) filter (where u.label is not null)
  into v_labels
  from platform.units u
  where u.id = any (v_units);

  if p_kind = 'repair' then
    insert into platform.unit_blocks (tenant_id, unit_id, kind, period)
    select v_product.tenant_id, u, 'downtime', tstzrange(v_from, null, '[)')
    from unnest(v_units) u;
    update platform.units
    set problem_on = v_on, expected_back = p_expected_back, problem_notes = v_notes
    where id = any (v_units);
  elsif p_kind = 'lost' then
    update platform.units
    set status = 'lost', problem_on = v_on, expected_back = null, problem_notes = v_notes
    where id = any (v_units);
  else
    -- Damaged for good. A unit with bookings on record is retired, not
    -- deleted, so its history stays.
    delete from platform.units u
    where u.id = any (v_units)
      and not exists (
        select 1 from platform.unit_blocks b
        where b.unit_id = u.id and b.kind <> 'downtime'
      );
    update platform.units set status = 'retired'
    where id = any (v_units);
  end if;

  perform platform_private.audit(
    v_product.tenant_id, 'products', p_product_id::text,
    case p_kind
      when 'repair' then 'units_in_repair'
      when 'lost' then 'units_lost'
      else 'units_written_off'
    end,
    null,
    jsonb_strip_nulls(jsonb_build_object(
      'quantity', cardinality(v_units),
      'location_id', p_location_id,
      'reason', case when p_kind = 'damaged' then 'damaged' end,
      'happened_on', v_on,
      'expected_back', p_expected_back,
      'notes', v_notes,
      'labels', v_labels)));
  return jsonb_build_object('quantity', cardinality(v_units));
end;
$$;

-- set_stock_quantity(): what is out is not free ---------------------------------------------------
create or replace function platform.set_stock_quantity(p_product_id uuid, p_location_id uuid, p_quantity integer)
returns jsonb
language plpgsql
set search_path = ''
as $$
declare
  v_product platform.products;
  v_current integer;
  v_max integer := 100000;
  v_free uuid[];
  v_remove uuid[];
begin
  v_product := platform_private.stock_product(
    p_product_id, p_location_id, '{owner,manager}', '{gear,sale_item}');
  -- At most 1,000 units of gear in one place: a typo can't make a million rows.
  if v_product.type = 'gear' then
    v_max := 1000;
  end if;
  if p_quantity is null or p_quantity < 0 or p_quantity > v_max then
    raise exception 'quantity_out_of_range' using errcode = 'P0001';
  end if;
  perform platform_private.lock_product_stock(p_product_id, array[p_location_id]);

  if v_product.type = 'sale_item' then
    select coalesce(sum(quantity), 0) into v_current
    from platform.stock_movements
    where product_id = p_product_id and location_id = p_location_id;
    if p_quantity <> v_current then
      insert into platform.stock_movements (tenant_id, product_id, location_id, kind, quantity)
      values (
        v_product.tenant_id, p_product_id, p_location_id,
        case when exists (
          select 1 from platform.stock_movements
          where product_id = p_product_id and location_id = p_location_id
        ) then 'adjusted' else 'received' end,
        p_quantity - v_current
      );
    end if;
  else
    perform platform_private.lock_units(array(
      select id from platform.units
      where product_id = p_product_id and location_id = p_location_id
        and status in ('active', 'maintenance')
    ));
    select count(*) into v_current
    from platform.units
    where product_id = p_product_id and location_id = p_location_id
      and status in ('active', 'maintenance');

    if p_quantity > v_current then
      insert into platform.units (tenant_id, product_id, product_type, location_id)
      select v_product.tenant_id, p_product_id, 'gear', p_location_id
      from generate_series(1, p_quantity - v_current);
    elsif p_quantity < v_current then
      select coalesce(array_agg(u.id order by (u.label is not null), u.created_at desc, u.id), '{}')
      into v_free
      from platform.units u
      where u.product_id = p_product_id and u.location_id = p_location_id
        and u.status in ('active', 'maintenance')
        and not exists (
          select 1 from platform.unit_blocks b
          where b.unit_id = u.id and (upper_inf(b.period) or upper(b.period) > now())
        )
        -- Still with a customer after its booked time.
        and not exists (
          select 1 from platform.unit_blocks b
          join platform.reservations r on r.id = b.reservation_id
          where b.unit_id = u.id and r.state = 'out'
        );
      if cardinality(v_free) < v_current - p_quantity then
        raise exception 'units_blocked'
          using errcode = 'P0001', detail = (v_current - cardinality(v_free))::text;
      end if;
      v_remove := v_free[1:v_current - p_quantity];
      delete from platform.units u
      where u.id = any (v_remove)
        and not exists (
          select 1 from platform.unit_blocks b
          where b.unit_id = u.id and b.kind <> 'downtime'
        );
      update platform.units set status = 'retired'
      where id = any (v_remove);
    end if;
  end if;

  if p_quantity <> v_current then
    perform platform_private.audit(
      v_product.tenant_id, 'products', p_product_id::text, 'stock_adjust',
      jsonb_build_object('quantity', v_current, 'location_id', p_location_id),
      jsonb_build_object('quantity', p_quantity, 'location_id', p_location_id));
  end if;
  return jsonb_build_object('from', v_current, 'to', p_quantity);
end;
$$;

-- restore_order(): not for a deleted customer -----------------------------------------------------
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
  v_customer record;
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
  -- Its customer was deleted: as an online booking answers above. Their row
  -- for key share, so a delete or a merge that is under way is waited for and
  -- then read.
  perform 1 from platform.customers c
  where c.tenant_id = p_tenant_id
    and c.id = (select o.customer_id from platform.orders o where o.id = p_order_id)
  for key share;
  select c.merged_into_id, c.anonymised_at into v_customer
  from platform.customers c
  where c.tenant_id = p_tenant_id
    and c.id = (select o.customer_id from platform.orders o where o.id = p_order_id);
  if v_customer.anonymised_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'customer_anonymised');
  elsif v_customer.merged_into_id is not null then
    return jsonb_build_object('ok', false, 'reason', 'customer_merged');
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

-- order_charges_apply_credit(): what "No charge" drops is placed by return_early() ----------------
create or replace function platform_private.order_charges_apply_credit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_order record;
begin
  if tg_op = 'INSERT' then
    for v_order in
      select distinct n.tenant_id, n.order_id from new_rows n order by n.order_id
    loop
      -- return_early() sets this one against the months it drops itself.
      continue when current_setting('platform.early_drop', true) = v_order.order_id::text;
      perform platform_private.apply_order_credit(v_order.tenant_id, v_order.order_id);
    end loop;
  else
    for v_order in
      select distinct n.tenant_id, n.order_id
      from new_rows n
      join old_rows o on o.id = n.id
      where o.status is distinct from n.status
      order by n.order_id
    loop
      perform platform_private.apply_order_credit(v_order.tenant_id, v_order.order_id);
    end loop;
  end if;
  return null;
end;
$function$;

-- import_fleet(): 1,000 models and 1,000 vehicles in one call -------------------------------------
create or replace function platform.import_fleet(p_tenant_id uuid, p_models jsonb, p_units jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  v_currency text;
  v_models int;
  v_units int;
begin
  if not platform_private.has_role(p_tenant_id, '{owner,manager}') then
    raise exception 'only_owner_or_manager' using errcode = '42501';
  end if;
  if (case when jsonb_typeof(p_models) = 'array' then jsonb_array_length(p_models) > 1000 end)
    or (case when jsonb_typeof(p_units) = 'array' then jsonb_array_length(p_units) > 1000 end)
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  select currency into v_currency from platform.tenants where id = p_tenant_id;

  insert into platform.products (id, tenant_id, catalog_id, name, make, model, vehicle_type, cc, transmission, categories)
  select m.id, p_tenant_id, m.catalog_id, m.name, m.make, m.model, m.vehicle_type, m.cc, m.transmission,
    coalesce(m.categories, '{}')
  from jsonb_to_recordset(coalesce(p_models, '[]')) as m (
    id uuid, catalog_id uuid, name text, make text, model text, vehicle_type text,
    cc int, transmission public.transmission, categories text[]
  );
  get diagnostics v_models = row_count;

  with incoming as (
    select gen_random_uuid() as id, u.*
    from jsonb_to_recordset(coalesce(p_units, '[]')) as u (
      product_id uuid, location_id uuid, plate text, plate_pending boolean,
      frame_number text, engine_number text, colour text, model_year smallint,
      current_odometer_km numeric, purchase_date date, purchase_price bigint,
      purchased_from text
    )
  ),
  added as (
    insert into platform.units (
      id, tenant_id, product_id, location_id, plate, plate_pending, frame_number,
      engine_number, colour, model_year, current_odometer_km
    )
    select id, p_tenant_id, product_id, location_id, plate, coalesce(plate_pending, plate is null),
      frame_number, engine_number, colour, model_year, coalesce(current_odometer_km, 0)
    from incoming
    returning id
  ),
  money as (
    insert into platform.unit_financials (
      tenant_id, unit_id, currency, purchase_date, purchase_price, purchased_from
    )
    select p_tenant_id, i.id, v_currency, i.purchase_date, i.purchase_price, i.purchased_from
    from incoming i
    where i.purchase_date is not null or i.purchase_price is not null or i.purchased_from is not null
    returning 1
  )
  select count(*) into v_units from added;

  perform platform_private.audit(p_tenant_id, 'fleet', p_tenant_id::text, 'import',
    null, jsonb_build_object('products', v_models, 'units', v_units));
  return jsonb_build_object('products', v_models, 'units', v_units);
end;
$function$
;

-- save_price_rule(): a list of 5,000 products -----------------------------------------------------
create or replace function platform.save_price_rule(p_tenant_id uuid, p_rule jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_row platform.price_rules;
  v_id uuid;
  v_key text;
  v_before jsonb;
  v_after jsonb;
begin
  if p_rule is null or jsonb_typeof(p_rule) <> 'object' then
    raise exception 'invalid_season' using errcode = '22023';
  end if;
  if not platform_private.has_role(p_tenant_id, platform_private.pricing_roles('write')) then
    raise exception 'only_owner_or_manager' using errcode = '42501';
  end if;
  for v_key in select jsonb_object_keys(p_rule) loop
    if v_key not in (
      'id', 'name', 'starts_on', 'ends_on', 'repeats_yearly', 'adjust_bp', 'all_products',
      'active', 'product_ids', 'delete'
    ) then
      raise exception 'invalid_season' using errcode = '22023';
    end if;
  end loop;
  if p_rule ? 'name' and jsonb_typeof(p_rule -> 'name') <> 'string'
    or p_rule ? 'starts_on' and jsonb_typeof(p_rule -> 'starts_on') <> 'null' and (case
      when jsonb_typeof(p_rule -> 'starts_on') = 'string'
        and (p_rule ->> 'starts_on') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      then not pg_catalog.pg_input_is_valid(p_rule ->> 'starts_on', 'date')
      else true
    end)
    or p_rule ? 'ends_on' and jsonb_typeof(p_rule -> 'ends_on') <> 'null' and (case
      when jsonb_typeof(p_rule -> 'ends_on') = 'string'
        and (p_rule ->> 'ends_on') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      then not pg_catalog.pg_input_is_valid(p_rule ->> 'ends_on', 'date')
      else true
    end)
    or p_rule ? 'repeats_yearly' and jsonb_typeof(p_rule -> 'repeats_yearly') <> 'boolean'
    or p_rule ? 'all_products' and jsonb_typeof(p_rule -> 'all_products') <> 'boolean'
    or p_rule ? 'active' and jsonb_typeof(p_rule -> 'active') <> 'boolean'
    or p_rule ? 'delete' and jsonb_typeof(p_rule -> 'delete') <> 'boolean'
    or p_rule ? 'adjust_bp' and (
      jsonb_typeof(p_rule -> 'adjust_bp') <> 'number'
      or (p_rule ->> 'adjust_bp') !~ '^-?[0-9]{1,6}$'
    )
    or p_rule ? 'product_ids' and (
      jsonb_typeof(p_rule -> 'product_ids') <> 'array'
      or (case when jsonb_typeof(p_rule -> 'product_ids') = 'array'
        then jsonb_array_length(p_rule -> 'product_ids') > 5000 end)
      or exists (
        select 1 from jsonb_array_elements(p_rule -> 'product_ids') e
        where jsonb_typeof(e) <> 'string'
          or (e #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      )
    )
  then
    raise exception 'invalid_season' using errcode = '22023';
  end if;
  v_id := platform_private.json_uuid(p_rule, 'id', 'invalid_season');

  if v_id is null then
    if not (p_rule ? 'name' and p_rule ? 'starts_on' and p_rule ? 'ends_on' and p_rule ? 'adjust_bp')
      or p_rule ->> 'starts_on' is null or p_rule ->> 'ends_on' is null
      or coalesce((p_rule ->> 'delete')::boolean, false)
    then
      raise exception 'invalid_season' using errcode = '22023';
    end if;
    insert into platform.price_rules (
      tenant_id, name, starts_on, ends_on, repeats_yearly, adjust_bp, all_products, active
    )
    values (
      p_tenant_id, btrim(p_rule ->> 'name'), (p_rule ->> 'starts_on')::date,
      (p_rule ->> 'ends_on')::date, coalesce((p_rule ->> 'repeats_yearly')::boolean, false),
      (p_rule ->> 'adjust_bp')::int, coalesce((p_rule ->> 'all_products')::boolean, false),
      coalesce((p_rule ->> 'active')::boolean, true)
    )
    returning * into v_row;
    v_id := v_row.id;
  else
    select * into v_row from platform.price_rules
    where id = v_id and tenant_id = p_tenant_id
    for update;
    if not found then
      raise exception 'invalid_season' using errcode = '22023';
    end if;
    if coalesce((p_rule ->> 'delete')::boolean, false) then
      delete from platform.price_rules where id = v_id;
      return v_id;
    end if;
    update platform.price_rules
    set name = case when p_rule ? 'name' then btrim(p_rule ->> 'name') else name end,
        starts_on = coalesce((p_rule ->> 'starts_on')::date, starts_on),
        ends_on = coalesce((p_rule ->> 'ends_on')::date, ends_on),
        repeats_yearly = coalesce((p_rule ->> 'repeats_yearly')::boolean, repeats_yearly),
        adjust_bp = coalesce((p_rule ->> 'adjust_bp')::int, adjust_bp),
        all_products = coalesce((p_rule ->> 'all_products')::boolean, all_products),
        active = coalesce((p_rule ->> 'active')::boolean, active)
    where id = v_id
    returning * into v_row;
  end if;

  -- The products it names: the whole list replaced, in product-id order. A
  -- season for every product names none.
  if p_rule ? 'product_ids' or v_row.all_products then
    select coalesce(jsonb_agg(l.product_id order by l.product_id), '[]'::jsonb) into v_before
    from platform.price_rule_products l
    where l.rule_id = v_id;
    delete from platform.price_rule_products where rule_id = v_id;
    if not v_row.all_products then
      insert into platform.price_rule_products (rule_id, product_id, tenant_id)
      select distinct v_id, (e #>> '{}')::uuid, p_tenant_id
      from jsonb_array_elements(coalesce(p_rule -> 'product_ids', '[]'::jsonb)) e
      order by 2;
    end if;
    select coalesce(jsonb_agg(l.product_id order by l.product_id), '[]'::jsonb) into v_after
    from platform.price_rule_products l
    where l.rule_id = v_id;
    if v_after is distinct from v_before then
      perform platform_private.audit(
        p_tenant_id, 'price_rules', v_id::text, 'price_rule_change',
        jsonb_build_object('products', v_before),
        jsonb_build_object('products', v_after)
      );
    end if;
  end if;
  return v_id;
end;
$function$;

-- The end check -----------------------------------------------------------------------------------
do $check$
declare
  v record;
begin
  for v in select * from (values
    ('platform.pick_up(uuid,uuid,jsonb)',
      '3bbbc598fe7f0a38c28efc1a377835c1'),
    ('platform.order_history(uuid,uuid)',
      'f073f569c58209d8d3a13bb82fe2224f'),
    ('platform.return_rental(uuid,uuid,uuid,jsonb)',
      '9584f291c2dcfa8f752bc7cb565aafac'),
    ('platform.return_early(uuid,uuid,uuid,jsonb)',
      '3d7c5119b58decc84720df6681b6edab'),
    ('platform.revert_return(uuid,uuid,uuid)',
      '6554b45cfeae589f292e0879b2ff7342'),
    ('platform_private.cancel_reservation(uuid,uuid,uuid,text,text)',
      '8f2cd469069096bb8143b0fc0c06e8e3'),
    ('platform.report_gear_problem(uuid,uuid,text,integer,uuid[],date,date,text)',
      '069674c3769c067e8388b516dfb4ec2a'),
    ('platform.set_stock_quantity(uuid,uuid,integer)',
      'e52318f884ed20800d2ba184ad9b7362'),
    ('platform.restore_order(uuid,uuid)',
      'bb9fcab5c8aaf53bd3ae6766abbb2c53'),
    ('platform_private.order_charges_apply_credit()',
      '5362443ace04862a9867df7fdbdd9a70'),
    ('platform.import_fleet(uuid,jsonb,jsonb)',
      '1874533d4ce0e183267f7f93b0768bf5'),
    ('platform.save_price_rule(uuid,jsonb)',
      '9557127c5183a2a04a399f79d5ebe6d5'),
    ('platform_private.unit_uses(uuid,uuid[])',
      '38a15b2e8ddcb71945f1b3acdc5619e9'),
    ('platform_private.early_drops(uuid,uuid,uuid[],timestamptz)',
      '49c825b27d6edb8b4b0cf45047ee0351'),
    ('platform_private.place_early_drops(uuid,uuid,uuid,text,jsonb)',
      '09cab6ab3be946115cbae603b562dc5a'),
    ('platform.early_return_drops(uuid,uuid,uuid,timestamptz)',
      'a56dfd89582c409ff60fa314f2efc76c')) f(name, body)
  loop
    if not exists (
      select 1 from pg_proc p
      where p.oid = to_regprocedure(v.name) and md5(p.prosrc) = v.body)
    then
      raise exception 'handover: % is not as wanted', v.name;
    end if;
  end loop;
  -- The same owner, rights and settings as before, for every role.
  if (select count(*) from handover_before) <> 12 or exists (
    select 1 from handover_before b
    left join pg_proc p on p.oid = b.oid
    where (p.prosecdef, p.provolatile, p.proowner, p.proacl::text, p.proconfig)
      is distinct from (b.prosecdef, b.provolatile, b.proowner, b.acl, b.proconfig))
  then
    raise exception 'handover: the rights or settings of a function changed';
  end if;
  if exists (
    select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where p.oid = to_regprocedure('platform_private.unit_uses(uuid,uuid[])')
      and a.grantee <> p.proowner)
  then
    raise exception 'handover: unit_uses() is not closed';
  end if;
end;
$check$;
