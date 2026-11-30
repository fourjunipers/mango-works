-- Phase 3, stage 4: the status machine (docs/phase-3-plan.md §2.3, §2.6,
-- §3.4, §3.5, §6.3, §6.4, §8 row 4, §9.2 ⚑ 9; docs/platform/3m-open-points.md
-- point 3).
--
-- Builds on 20261130000100_platform_payments_ledger. No earlier migration is
-- touched.
--
--  1. The functions replaced here are as the ledger left them (guard).
--  2. Columns and checks: tenants.late_return_grace_minutes (decision 21;
--     no writer yet, migration 9 adds it with the other order settings);
--     what a return wrote on its rentals (return_id, return_charge_id); a
--     stock movement's order line; who cancelled and why, tied together.
--  3. unit_blocks_guard re-created: the return path may lengthen a lost
--     unit's out allocation (§6.3), nothing else may; it reads the caller
--     through app_uid().
--  4. store_charges re-created with the kinds it accepts (a late charge).
--  5. Reads: order_state() (the derived state), pickup_blockers() (§3.5),
--     order_money_core() (order_money() without its caller check, for the
--     archive rule and the 7-day job).
--  6. Helpers: who may call (status_caller), the order's stock locks
--     (lock_order_stock).
--  7. The transitions: pick_up, revert_pickup, return_rental,
--     revert_return, archive_order (with its core), unarchive_order.
--  8. cancel_order re-created: a no-show on a Moto Mangos order only after
--     the pickup time plus the shop's grace (3m-open-points point 3).
--  9. queue_renewal_notifications re-created: lost vehicles get no renewal
--     reminder (the owner, 30 Nov 2026).
-- 10. units_guard re-created: no sale or retirement while the unit is out
--     (the owner, 30 Nov 2026).
--
-- Who is calling: everything here reads the caller through
-- platform_private.app_uid() and app_role() (decision 43).
--
-- Lock order (plan §4.2, §4.3; root CLAUDE.md). Every transition takes
--   1. product-and-location advisory locks, sorted once, from the order's
--      live reservations (plus, for revert_return, the reservations it
--      makes live again, and for pick_up and revert_pickup the places of
--      the items for sale it moves stock for), then reads them again
--      (try_again if one names another product or place, or is new);
--   2. unit advisory locks of the blocks it changes or checks, sorted;
--   3. rows: the order's row `for no key update`; the units' rows `for key
--      share` in id order; the rentals' rows in id order; the reservations
--      in id order; then blocks, charges, lines, stock movements. No product,
--      listing, coupon or customer row.
-- Then it settles a hold that has run out (plan §3.3 step 4), by the clock,
-- with every lock held. The settlement is kept whatever the call answers:
-- refusals are returned, never raised. The work runs in an inner block, so
-- a refusal raised inside it (stock_below_zero, unit_not_in_fleet, a unit
-- taken meanwhile) undoes that block and nothing else.
--
-- A function that writes platform.order_charges holds the order's row first
-- (return_rental, revert_return): they are on the reviewed list of
-- apps/platform/tests/db/charge-writers.test.ts.

-- 1. The functions are as the ledger left them --------------------------------------------------

do $guard$
declare
  v_expected constant jsonb := jsonb_build_object(
    'platform.cancel_order(uuid,uuid,text,text)', '2fd5e246fec2bfdd4b5ae75a4e5663e2',
    'platform_private.unit_blocks_guard()', '14ad2e0876bf0e91b734680f27b2899e',
    'platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean)',
      'dde72fb6652a4a044fc8bd8e85774143',
    'platform.order_money(uuid,uuid)', 'ab5abfbb4c7088fea7009a99e7a7d0af'
  );
  v_name text;
  v_md5 text;
begin
  for v_name in select jsonb_object_keys(v_expected) loop
    select md5(p.prosrc) into v_md5
    from pg_proc p
    where p.oid = v_name::regprocedure;
    if v_md5 is distinct from v_expected ->> v_name then
      raise exception '% is not the body the ledger left (md5 %, expected %)',
        v_name, v_md5, v_expected ->> v_name;
    end if;
  end loop;
end;
$guard$;

-- 2. Columns and checks --------------------------------------------------------------------------

-- The late-return grace (decision 21): a recorded return later than the
-- rental's end plus this many minutes is late, and a late charge is offered
-- (or waived with a reason). Default 60. Settings › Orders writes it from
-- migration 9 (stage 8); until then only the default is in use.
alter table platform.tenants
  add column late_return_grace_minutes integer not null default 60
    constraint tenants_late_return_grace_minutes_check
    check (late_return_grace_minutes between 0 and 1440);

-- What a return wrote, so revert_return() undoes exactly that: one id per
-- return (a vehicle and the extras returned with it share it), and the
-- late charge it stored (a waived one too: a charge of 0 with the reason).
alter table platform.rentals
  add column return_id uuid,
  add column return_charge_id uuid,
  add constraint rentals_return_charge_fkey
    foreign key (tenant_id, order_id, return_charge_id)
    references platform.order_charges (tenant_id, order_id, id),
  add constraint rentals_return_check
    check ((return_id is null or returned_at is not null)
      and (return_charge_id is null or return_id is not null));

create index rentals_return_charge_idx on platform.rentals (return_charge_id)
  where return_charge_id is not null;

-- An item for sale handed over at pickup is a 'sold' movement naming its
-- line; revert_pickup() puts it back with a 'returned' movement naming the
-- same line. A line is handed over while its movements add up below 0.
alter table platform.stock_movements
  add column order_line_id uuid,
  add constraint stock_movements_order_line_fkey
    foreign key (tenant_id, order_line_id) references platform.order_lines (tenant_id, id);

create index stock_movements_order_line_idx on platform.stock_movements (order_line_id)
  where order_line_id is not null;

-- Only pick_up() and revert_pickup() name a line, and only with 'sold' or
-- 'returned' (review of PR 94: an owner's own 'adjusted' row naming a line
-- made the line read as handed over, and the next pickup skipped it). The
-- check holds for everyone, the server too; the members' insert policy,
-- as 20261113000300 wrote it, gains "names no line".
alter table platform.stock_movements
  add constraint stock_movements_order_line_kind_check
    check (order_line_id is null or kind in ('sold', 'returned'));

drop policy "Owners and managers record stock" on platform.stock_movements;
create policy "Owners and managers record stock"
on platform.stock_movements for insert to authenticated
with check (
  kind in ('received', 'adjusted')
  and order_line_id is null
  and tenant_id = any ((select platform_private.my_tenant_ids('{owner,manager}'))::uuid[])
);

-- Who cancelled and why (§9.2 ⚑ 9, the owner's lists of 25 Nov 2026):
-- 'system' is written only with 'expired', and 'expired' only by 'system'
-- (a hold that ran out: settle_order_hold(), the sweep's path); staff and
-- the server pick 'customer' or 'shop'. no_show is the reason 'no_show'.
alter table platform.orders
  add constraint orders_cancel_system_check
    check ((cancelled_by = 'system') is not distinct from (cancel_reason = 'expired')),
  add constraint orders_no_show_check
    check (no_show = (cancel_reason is not distinct from 'no_show'));

-- 3. unit_blocks_guard ---------------------------------------------------------------------------
-- As 20261116000100 left it, with two changes:
--   * created_by is read through app_uid() (decision 43);
--   * the return path may lengthen a LOST unit's out allocation (§6.3,
--     decisions 7 and 19): a scooter marked lost while out, found and
--     brought back late, is returned like any other. return_rental() sets
--     the transaction-local marker platform.returning_reservation to the
--     reservation's id just before it moves that reservation's blocks, and
--     clears it straight after. Only an update of an allocation of that
--     reservation, on the same unit, from the same start, while the
--     reservation is still 'out', and only on a unit that is 'lost'.
--     Every other lengthening on a sold, retired or lost unit is refused as
--     before (unit_not_in_fleet), in the same transaction too.

create or replace function platform_private.unit_blocks_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_moved boolean := tg_op = 'UPDATE' and new.unit_id <> old.unit_id;
  v_status text;
begin
  if tg_op = 'INSERT' then
    -- Whoever is signed in, never what was sent. Empty for the service role.
    new.created_by := platform_private.app_uid();
  end if;

  -- Namespace 1a01 keeps this apart from any other advisory lock.
  if v_moved then
    -- Two bikes: always in the order of the locks' own keys, as everywhere.
    perform platform_private.lock_units(array[old.unit_id, new.unit_id]);
  else
    perform pg_advisory_xact_lock(x'1a01'::int, hashtext(new.unit_id::text));
  end if;

  -- A new block, a block moved to another bike, or a period that now covers
  -- time it didn't before: the bike must be in the fleet. Shortening a block
  -- (ending it) stays possible on any bike.
  if tg_op = 'INSERT' or v_moved or not new.period <@ old.period then
    select u.status into v_status from platform.units u where u.id = new.unit_id;
    if v_status in ('sold', 'retired', 'lost') then
      -- The one exception: return_rental() bringing a lost unit back late.
      if not (
        v_status = 'lost'
        and tg_op = 'UPDATE'
        and not v_moved
        and old.kind = 'allocation' and new.kind = 'allocation'
        and old.reservation_id is not null
        and new.reservation_id = old.reservation_id
        and lower(new.period) = lower(old.period)
        and old.reservation_id::text
          = coalesce(nullif(current_setting('platform.returning_reservation', true), ''), '-')
        and exists (
          select 1 from platform.reservations r
          where r.id = old.reservation_id and r.state = 'out'
        )
      ) then
        raise exception 'unit_not_in_fleet' using errcode = 'P0001';
      end if;
    end if;
  end if;
  return new;
end;
$function$;

-- A trigger function: nobody calls it.
revoke all on function platform_private.unit_blocks_guard() from public, anon, authenticated;

-- 4. store_charges -------------------------------------------------------------------------------
-- As 20261125000100 left it, with the kinds it accepts as a parameter:
-- reserve_core() stores 'booking' and 'period' charges (the default, so its
-- calls are unchanged); return_rental() stores one 'late_return' charge.

drop function platform_private.store_charges(uuid, uuid, text, jsonb, uuid[], integer, boolean);

create function platform_private.store_charges(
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
    v_total := platform_private.json_whole(v_charge, 'total', 'invalid_charge');
    v_tax := platform_private.json_whole(v_charge, 'tax_total', 'invalid_charge');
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
      v_vat := platform_private.json_whole(v_group, 'vat', 'invalid_charge');
      v_net := platform_private.json_whole(v_group, 'net', 'invalid_charge');
      v_gross := platform_private.json_whole(v_group, 'gross', 'invalid_charge');
      if v_vat is null or v_net is null or v_gross is null or v_gross <> v_net + v_vat then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      v_sum_vat := v_sum_vat + v_vat;
      v_sum_gross := v_sum_gross + v_gross;
    end loop;
    v_non_taxable := coalesce(
      platform_private.json_whole(v_snapshot, 'non_taxable', 'invalid_charge'), 0);
    if v_sum_vat <> v_tax or v_sum_gross + v_non_taxable <> v_total then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    -- Where the snapshot says what the invoice came to, it is this.
    if jsonb_typeof(v_snapshot -> 'totals') = 'object' and (
      platform_private.json_whole(v_snapshot -> 'totals', 'total', 'invalid_charge')
        is distinct from v_total
      or platform_private.json_whole(v_snapshot -> 'totals', 'vat', 'invalid_charge')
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
      v_amount := platform_private.json_whole(v_line, 'amount', 'invalid_charge');
      v_line_tax := coalesce(platform_private.json_whole(v_line, 'tax_amount', 'invalid_charge'), 0);
      v_line_deposit := coalesce(platform_private.json_whole(v_line, 'deposit', 'invalid_charge'), 0);
      v_rate := platform_private.json_whole(v_line, 'tax_rate_bp', 'invalid_charge');
      if jsonb_typeof(v_line -> 'kind') is distinct from 'string'
        or v_line_kind not in ('period', 'extra', 'sale_item', 'fee', 'manual')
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

-- 5. Reads ---------------------------------------------------------------------------------------

-- What an order is (plan §2.3, S3). For a 'booked' order, its derived state,
-- from the reservations of its booked rentals and its items for sale:
--   reserved   nothing out or handed over yet;
--   picked_up  everything out or handed over;
--   returned   everything back (items for sale handed over count as done);
--   mixed      more than one of those.
-- A rental's stage is its reservations': out if one is out, else reserved if
-- one is held or reserved, else returned if one is returned (a swap leaves
-- an old row returned beside a live one). An item for sale is handed over
-- while its movements add up below 0. An order with nothing but items for
-- sale handed over is 'returned' (it is done, and can be archived). Any
-- other stored status (new, draft, requested, archived, canceled) is
-- answered as it is. Null for no such order. Writes nothing, locks nothing.
create function platform_private.order_state(p_tenant_id uuid, p_order_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $function$
  with o as (
    select o.status from platform.orders o
    where o.id = p_order_id and o.tenant_id = p_tenant_id
  ),
  rental_stage as (
    select case
        when bool_or(r.state = 'out') then 'out'
        when bool_or(r.state in ('held', 'reserved')) then 'reserved'
        when bool_or(r.state = 'returned') then 'returned'
      end as stage
    from platform.rentals n
    join platform.reservations r on r.rental_id = n.id
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
    group by n.id
  ),
  sale_stage as (
    select case when coalesce(sum(m.quantity), 0) < 0 then 'handed' else 'reserved' end as stage
    from platform.order_lines l
    join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
    left join platform.stock_movements m
      on m.order_line_id = l.id and m.kind in ('sold', 'returned')
    where l.tenant_id = p_tenant_id and l.order_id = p_order_id and l.kind = 'sale_item'
    group by l.id
  ),
  stages as (
    select stage from rental_stage where stage is not null
    union all
    select stage from sale_stage
  )
  select case
    when not exists (select 1 from o) then null
    when (select status from o) <> 'booked' then (select status from o)
    when not exists (select 1 from stages where stage <> 'handed') then
      case when exists (select 1 from stages) then 'returned' else 'reserved' end
    when (select count(distinct stage) from stages where stage <> 'handed') > 1 then 'mixed'
    when exists (select 1 from stages where stage = 'reserved') then
      case when exists (select 1 from stages where stage = 'handed') then 'mixed' else 'reserved' end
    when exists (select 1 from stages where stage = 'out') then 'picked_up'
    else 'returned'
  end;
$function$;

revoke all on function platform_private.order_state(uuid, uuid) from public, anon, authenticated;

-- What stops a pickup (plan §3.5), for the rentals named (and nothing else
-- of the order but its customer): [{ rental_id, unit_id, reason }] in a
-- stable order, empty when nothing does. Reasons:
--   no_customer      the order has no customer (rental_id empty);
--   shortage         a live reservation still waits for units;
--   no_unit          a vehicle rental with no unit;
--   unit_not_active  a unit in repair, lost, sold or retired;
--   unit_out         a unit still out on another rental (an overdue return).
-- Phases 4 and 5 add theirs. No override in Phase 3. Writes nothing.
create function platform_private.pickup_blockers(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_ids uuid[]
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  with live as (
    select r.id, r.rental_id, r.product_type, r.shortage
    from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.rental_id = any (p_rental_ids) and r.state in ('held', 'reserved')
  ),
  found as (
    select 0 as k, null::uuid as rental_id, null::uuid as unit_id, 'no_customer' as reason
    from platform.orders o
    where o.id = p_order_id and o.tenant_id = p_tenant_id and o.customer_id is null
    union all
    select 1, l.rental_id, null, 'shortage' from live l where l.shortage > 0
    union all
    select 2, l.rental_id, null, 'no_unit' from live l
    where l.product_type = 'vehicle'
      and not exists (select 1 from platform.unit_blocks b where b.reservation_id = l.id)
    union all
    select 3, l.rental_id, b.unit_id, 'unit_not_active'
    from live l
    join platform.unit_blocks b on b.reservation_id = l.id
    join platform.units u on u.id = b.unit_id
    where u.status <> 'active'
    union all
    select 4, l.rental_id, b.unit_id, 'unit_out'
    from live l
    join platform.unit_blocks b on b.reservation_id = l.id
    where exists (
      select 1
      from platform.unit_blocks x
      join platform.reservations y on y.id = x.reservation_id
      where x.unit_id = b.unit_id and y.id <> l.id and y.state = 'out'
    )
  )
  select coalesce(jsonb_agg(
    jsonb_build_object('rental_id', f.rental_id, 'unit_id', f.unit_id, 'reason', f.reason)
    order by f.k, f.rental_id, f.unit_id), '[]'::jsonb)
  from found f;
$function$;

revoke all on function platform_private.pickup_blockers(uuid, uuid, uuid[])
  from public, anon, authenticated;

-- The same read for the order page: owners, managers and staff of the shop,
-- and the server. No rentals named: every booked rental with a live
-- reservation.
create function platform.pickup_blockers(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_ids uuid[] default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  if platform_private.app_role() is distinct from 'service_role'
    and not platform_private.has_role(p_tenant_id, platform_private.booking_roles('orders'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if not exists (
    select 1 from platform.orders o where o.id = p_order_id and o.tenant_id = p_tenant_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object(
    'ok', true,
    'blockers', platform_private.pickup_blockers(
      p_tenant_id, p_order_id,
      coalesce(p_rental_ids, array(
        select n.id from platform.rentals n
        where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'))));
end;
$function$;

revoke all on function platform.pickup_blockers(uuid, uuid, uuid[]) from public, anon;
grant execute on function platform.pickup_blockers(uuid, uuid, uuid[])
  to authenticated, service_role;

-- order_money() without its caller check, so the archive rule (and the
-- 7-day job, migration 9, which runs with nobody signed in) read the very
-- same sums. The body is order_money()'s as the ledger wrote it.
create function platform_private.order_money_core(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  select jsonb_build_object(
    'ok', true,
    'order_id', p_order_id,
    'balance', platform_private.order_balance(p_tenant_id, p_order_id),
    'open', coalesce((
      select sum(m.open) from platform_private.order_charge_money(p_tenant_id, p_order_id) m
      where m.status <> 'void' and m.total > 0 and m.open > 0), 0),
    'credit', coalesce((
      select sum(-m.open) from platform_private.order_charge_money(p_tenant_id, p_order_id) m
      where m.status <> 'void' and m.total < 0 and m.open < 0), 0)
      + coalesce((
        select sum(m.free) from platform_private.payment_money(p_tenant_id, p_order_id) m
        where m.free > 0), 0),
    'paid', coalesce((
      select sum(m.amount - m.out_amount)
      from platform_private.payment_money(p_tenant_id, p_order_id) m), 0)
      - coalesce((
        select sum(p.amount) from platform.payments p
        where p.tenant_id = p_tenant_id and p.order_id = p_order_id
          and p.kind = 'credit_write_off' and p.refunds_payment_id is null), 0),
    'deposit_required', coalesce((
      select sum(c.deposit) from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status <> 'void'), 0),
    'deposit_held', coalesce((
      select sum(platform_private.deposit_left(d.id)) from platform.payments d
      where d.tenant_id = p_tenant_id and d.order_id = p_order_id and d.kind = 'deposit_in'), 0),
    'holds_open', coalesce((
      select sum(platform_private.deposit_left(d.id)) from platform.payments d
      where d.tenant_id = p_tenant_id and d.order_id = p_order_id and d.kind = 'deposit_hold'),
      0),
    'open_chargeback', exists (
      select 1 from platform.payments p
      where p.tenant_id = p_tenant_id and p.order_id = p_order_id and p.kind = 'chargeback'
        and not exists (
          select 1 from platform.payments v
          where v.kind = 'reversal' and v.reverses_payment_id = p.id)),
    'charges', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'charge_id', m.charge_id, 'kind', m.kind, 'status', m.status, 'total', m.total,
          'allocated', m.allocated,
          'open', case when m.status = 'void' then 0 else m.open end,
          'settled', m.status <> 'void' and m.open = 0,
          'due', m.due,
          'from_credit', coalesce((
            select sum(a.amount) from platform.payment_allocations a
            where a.charge_id = m.charge_id and a.reason in ('credit', 'transfer')), 0))
        order by m.due, m.created_at, m.kind_rank, m.charge_id)
      from platform_private.order_charge_money(p_tenant_id, p_order_id) m), '[]'::jsonb)
  );
$function$;

revoke all on function platform_private.order_money_core(uuid, uuid)
  from public, anon, authenticated;

-- order_money(): as the ledger wrote it, its sums now read from
-- order_money_core(), plus 'state' (order_state()).
create or replace function platform.order_money(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  if platform_private.app_role() is distinct from 'service_role'
    and not platform_private.has_role(p_tenant_id, platform_private.pricing_roles('read'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if not exists (
    select 1 from platform.orders o where o.id = p_order_id and o.tenant_id = p_tenant_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return platform_private.order_money_core(p_tenant_id, p_order_id)
    || jsonb_build_object('state', platform_private.order_state(p_tenant_id, p_order_id));
end;
$function$;

-- 6. Helpers -------------------------------------------------------------------------------------

-- Whether the caller may make this transition (plan §3.9, §3.10). p_kind:
--   'work'      pick up, return: the server for any order; an owner,
--               manager or staff member for any order of the shop (a Moto
--               Mangos order is picked up and returned at the counter too);
--   'revert'    a revert: an owner or manager, or staff with
--               staff_can_revert (off by default). Never the server: a
--               revert is a person correcting a mistake;
--   'settings'  archive, unarchive: the server, an owner or a manager.
-- 'not_found' for no such order or another shop's, only once the caller is
-- known to be someone who may ask.
create function platform_private.status_caller(
  p_tenant_id uuid,
  p_order_id uuid,
  p_kind text
)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_service boolean := platform_private.app_role() is not distinct from 'service_role';
  v_allowed boolean;
begin
  v_allowed := case p_kind
    when 'work' then
      v_service or platform_private.has_role(p_tenant_id, platform_private.booking_roles('orders'))
    when 'revert' then
      not v_service
      and platform_private.has_role(p_tenant_id, platform_private.booking_roles('orders'))
      and platform_private.staff_may(p_tenant_id, 'revert')
    when 'settings' then
      v_service
      or platform_private.has_role(p_tenant_id, platform_private.booking_roles('order_settings'))
  end;
  if v_allowed is not true then
    return 'not_allowed';
  end if;
  if p_order_id is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if not exists (
    select 1 from platform.orders o where o.id = p_order_id and o.tenant_id = p_tenant_id
  ) then
    return 'not_found';
  end if;
  return 'ok';
end;
$function$;

revoke all on function platform_private.status_caller(uuid, uuid, text)
  from public, anon, authenticated;

-- Class 1 of the lock order for an order (plan §3.3 steps 1 and 2, §4.2):
-- reads the order's live reservations (and p_more, reservations the caller
-- will make live again) unlocked, takes the product-and-location advisory
-- locks they name together with the (p_products[i], p_locations[i]) pairs
-- the caller adds, sorted once, then reads them again. Answers the ids it
-- locked for, or null when a row now names another product or place, or is
-- new: these are not the right locks (try_again). The caller checks once
-- more under the order's row that no live reservation is outside the ids.
create function platform_private.lock_order_stock(
  p_tenant_id uuid,
  p_order_id uuid,
  p_more uuid[],
  p_products uuid[],
  p_locations uuid[]
)
returns uuid[]
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_ids uuid[];
  v_product_ids uuid[];
  v_location_ids uuid[];
begin
  select coalesce(array_agg(r.id), '{}'), coalesce(array_agg(r.product_id), '{}'),
    coalesce(array_agg(r.location_id), '{}')
  into v_ids, v_product_ids, v_location_ids
  from platform.reservations r
  where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
    and (r.state in ('held', 'reserved', 'out') or r.id = any (coalesce(p_more, '{}')));

  perform platform_private.lock_products_stock(
    v_product_ids || coalesce(p_products, '{}'), v_location_ids || coalesce(p_locations, '{}'));

  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and (r.state in ('held', 'reserved', 'out') or r.id = any (coalesce(p_more, '{}')))
      and not exists (
        select 1 from unnest(v_ids, v_product_ids, v_location_ids) t(id, product_id, location_id)
        where t.id = r.id and t.product_id = r.product_id and t.location_id = r.location_id
      )
  ) then
    return null;
  end if;
  return v_ids;
end;
$function$;

revoke all on function platform_private.lock_order_stock(uuid, uuid, uuid[], uuid[], uuid[])
  from public, anon, authenticated;
alter function platform_private.lock_order_stock(uuid, uuid, uuid[], uuid[], uuid[])
  set lock_timeout = '6s';

-- A time as the order functions write it into a request: UTC, microseconds.
create function platform_private.json_time_text(p timestamptz)
returns text
language sql
immutable
set search_path = ''
as $function$
  select to_char(p at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');
$function$;

revoke all on function platform_private.json_time_text(timestamptz) from public, anon, authenticated;

-- 7. The transitions -----------------------------------------------------------------------------
-- Each answers { ok: true, order_id, state, ... } or { ok: false, reason }
-- with nothing written (but a hold that had run out stays settled). Common
-- reasons: not_allowed, not_found, try_again (the order's rows moved under
-- the call, or Postgres broke a deadlock: send it again), not_booked (the
-- order is not 'booked', which includes a hold that has just been settled).
-- A request that could not have come from our own code raises
-- invalid_request or invalid_charge (22023). Each has the 6-second lock
-- timeout; callers answer try_again for 55P03, 57014 and 40P01
-- (packages/booking/src/try-again.ts).

-- pick_up(): rentals reserved → out (plan §2.3, §3.4, §3.5).
--
-- p_request (optional): {
--   "rental_ids":  the rentals to hand over; their extras go with them.
--                  Absent: every booked rental with a reserved row.
--   "location_id": where items for sale are handed over from. Absent: the
--                  one place of the order's live reservations.
-- }
-- Every item for sale on the order not handed over yet is handed over with
-- the first pickup: a 'sold' stock movement naming its line, at that place.
-- Reasons: blocked (with "blockers": pickup_blockers()), before_pickup_time
-- (a reservation's block, buffer included, has not started: change the
-- dates first), nothing_to_pick_up, location_needed (items for sale and no
-- single place), stock_below_zero (with "line": the order line), not_found
-- (a rental not on the order).
create function platform.pick_up(
  p_tenant_id uuid,
  p_order_id uuid,
  p_request jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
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
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if jsonb_typeof(v_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_request) loop
    if v_key not in ('rental_ids', 'location_id') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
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

  perform 1 from platform.units u where u.id = any (v_units) order by u.id for key share;

  v_blockers := platform_private.pickup_blockers(p_tenant_id, p_order_id, v_rentals);
  if jsonb_array_length(v_blockers) > 0 then
    return jsonb_build_object('ok', false, 'reason', 'blocked', 'blockers', v_blockers);
  end if;
  v_now := clock_timestamp();
  if exists (
    select 1 from platform.reservations r
    where r.id = any (v_target) and lower(r.block_period) > v_now
  ) then
    return jsonb_build_object('ok', false, 'reason', 'before_pickup_time');
  end if;

  -- 5. Write, in an inner block: a refusal undoes it and nothing else.
  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_target) order by r.id for update;
    update platform.reservations r set state = 'out' where r.id = any (v_target);
    update platform.rentals n
    set picked_up_at = v_now, picked_up_by = platform_private.app_uid()
    where n.id = any (v_rentals);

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
        'sale_line_ids', to_jsonb(v_sales), 'picked_up_at', v_now));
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

revoke all on function platform.pick_up(uuid, uuid, jsonb) from public, anon;
grant execute on function platform.pick_up(uuid, uuid, jsonb) to authenticated, service_role;
alter function platform.pick_up(uuid, uuid, jsonb) set lock_timeout = '6s';

-- revert_pickup(): rentals out → reserved (setting staff_can_revert). Their
-- extras that are out go back with them. No rentals named: every rental of
-- the order that is out. When nothing of the order is out or returned
-- afterwards, the items for sale come back into stock ('returned'
-- movements naming their lines, at the place each left from).
-- Reasons: not_out (nothing named is out), not_found.
create function platform.revert_pickup(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_ids uuid[] default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'revert');
  v_rentals uuid[];
  v_sold record;
  v_pairs_p uuid[];
  v_pairs_l uuid[];
  v_handed text[];
  v_locked uuid[];
  v_target uuid[];
  v_status text;
  v_back uuid[] := '{}';
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_ids is not null and (
    cardinality(p_rental_ids) = 0 or array_position(p_rental_ids, null) is not null
  ) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if exists (
    select 1 from unnest(coalesce(p_rental_ids, '{}')) a
    where not exists (
      select 1 from platform.rentals n
      where n.id = a and n.tenant_id = p_tenant_id and n.order_id = p_order_id
    )
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- 1. Unlocked: the rentals that are out, and where the items for sale
  -- handed over left from (each line, place and quantity still out).
  select coalesce(array_agg(n.id order by n.id), '{}') into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
    and (p_rental_ids is null or n.id = any (p_rental_ids)
      or n.parent_rental_id = any (p_rental_ids))
    and exists (select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'out');
  select coalesce(array_agg(x.product_id order by x.line), '{}'),
    coalesce(array_agg(x.location_id order by x.line), '{}'),
    coalesce(array_agg(x.line order by x.line), '{}')
  into v_pairs_p, v_pairs_l, v_handed
  from (
    select m.order_line_id::text || ':' || m.location_id::text || ':' || sum(m.quantity) as line,
      m.product_id, m.location_id
    from platform.stock_movements m
    join platform.order_lines l on l.id = m.order_line_id
    where l.tenant_id = p_tenant_id and l.order_id = p_order_id
      and m.kind in ('sold', 'returned')
    group by m.order_line_id, m.product_id, m.location_id
    having sum(m.quantity) < 0
  ) x;

  -- 2. Product-and-location locks (no block changes: no unit lock).
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', v_pairs_p, v_pairs_l);
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select coalesce(array_agg(r.id order by r.id), '{}') into v_target
  from platform.reservations r
  where r.rental_id = any (v_rentals) and r.state = 'out';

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
  if v_rentals is distinct from (
    select coalesce(array_agg(n.id order by n.id), '{}')
    from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
      and (p_rental_ids is null or n.id = any (p_rental_ids)
        or n.parent_rental_id = any (p_rental_ids))
      and exists (
        select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'out'
      )
  ) or v_target is distinct from (
    select coalesce(array_agg(r.id order by r.id), '{}') from platform.reservations r
    where r.rental_id = any (v_rentals) and r.state = 'out'
  ) or v_handed is distinct from (
    select coalesce(array_agg(x.line order by x.line), '{}')
    from (
      select m.order_line_id::text || ':' || m.location_id::text || ':' || sum(m.quantity) as line
      from platform.stock_movements m
      join platform.order_lines l on l.id = m.order_line_id
      where l.tenant_id = p_tenant_id and l.order_id = p_order_id
        and m.kind in ('sold', 'returned')
      group by m.order_line_id, m.product_id, m.location_id
      having sum(m.quantity) < 0
    ) x
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if cardinality(v_target) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'not_out');
  end if;

  -- 5. Write.
  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_target) order by r.id for update;
    update platform.reservations r set state = 'reserved' where r.id = any (v_target);
    update platform.rentals n set picked_up_at = null, picked_up_by = null
    where n.id = any (v_rentals);

    -- Nothing of the order is out or back now: the items for sale are put
    -- back where they left from.
    if not exists (
      select 1 from platform.reservations r
      join platform.rentals n on n.id = r.rental_id and n.status = 'booked'
      where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
        and r.state in ('out', 'returned')
    ) then
      for v_sold in
        select m.order_line_id, m.product_id, m.location_id, -sum(m.quantity) as quantity
        from platform.stock_movements m
        join platform.order_lines l on l.id = m.order_line_id
        where l.tenant_id = p_tenant_id and l.order_id = p_order_id
          and m.kind in ('sold', 'returned')
        group by m.order_line_id, m.product_id, m.location_id
        having sum(m.quantity) < 0
        order by m.product_id, m.order_line_id, m.location_id
      loop
        insert into platform.stock_movements (
          tenant_id, product_id, location_id, kind, quantity, order_line_id
        )
        values (
          p_tenant_id, v_sold.product_id, v_sold.location_id, 'returned', v_sold.quantity,
          v_sold.order_line_id
        );
        v_back := v_back || v_sold.order_line_id;
      end loop;
    end if;

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'revert_pickup', null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_target),
        'sale_line_ids', to_jsonb(v_back)));
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id),
    'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_target),
    'sale_line_ids', to_jsonb(v_back));
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.revert_pickup(uuid, uuid, uuid[]) from public, anon, service_role;
grant execute on function platform.revert_pickup(uuid, uuid, uuid[]) to authenticated;
alter function platform.revert_pickup(uuid, uuid, uuid[]) set lock_timeout = '6s';

-- return_rental(): a rental out → returned, with its extras that are out
-- (plan §2.3, §2.6, §6.3; decisions 7, 8, 19, 21). Never refused for being
-- late.
--
-- p_request (optional): {
--   "returned_at":  the recorded return time; absent: now. Never in the
--                   future, never before the pickup.
--   "late_charge":  the late charge, worked out by @mango/core
--                   (extensionPrice) before the call, in store_charges()'s
--                   shape: { "kind": "late_return", "priced_at", "total",
--                   "tax_total", "rate_groups", "snapshot", "lines": [...] }.
--                   Each line is a period or extra line of one of the
--                   rentals returned ("rental": 0 for the one named, then
--                   its extras by position), from that rental's end to the
--                   return time. Needs "returned_at", so both sides price
--                   the same moment.
--   "waive_reason": the late charge waived (staff_can_waive_late_charge;
--                   never the server), stored as a late charge of 0 with
--                   the reason (§6.3).
-- }
-- Late = the recorded time is after the rental's end plus the shop's grace
-- (late_return_grace_minutes, 60 by default). Not late: no charge is taken.
--
-- The block's end becomes the recorded time plus the after-buffer the
-- rental was booked with, clipped at the start of the unit's next block
-- (the next booking is then at risk, "turnaround short", read in stage 7).
-- A return before the booked end frees the unit from then on and moves no
-- money (crediting the unused part is return_early(), stage 6). A unit
-- marked lost while out is returned the same way (unit_blocks_guard's one
-- exception, under the platform.returning_reservation marker).
--
-- Reasons: not_out, in_the_future, before_pickup, late_charge_needed (with
-- "late_from": the end plus the grace), not_late (a charge or a waiver for
-- a return in time), not_found.
create function platform.return_rental(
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
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'work');
  v_service boolean := platform_private.app_role() is not distinct from 'service_role';
  v_request jsonb := coalesce(p_request, '{}'::jsonb);
  v_key text;
  v_sent_at timestamptz;
  v_charge jsonb;
  v_waive text;
  v_rentals uuid[];
  v_locked uuid[];
  v_target uuid[];
  v_units uuid[];
  v_status text;
  v_currency text;
  v_grace integer;
  v_main record;
  v_now timestamptz;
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
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null or jsonb_typeof(v_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_request) loop
    if v_key not in ('returned_at', 'late_charge', 'waive_reason') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_sent_at := platform_private.json_time(v_request, 'returned_at', 'invalid_request');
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

  select n.ends_at, n.picked_up_at into v_main from platform.rentals n where n.id = p_rental_id;
  v_now := clock_timestamp();
  v_at := coalesce(v_sent_at, v_now);
  if v_at > v_now then
    return jsonb_build_object('ok', false, 'reason', 'in_the_future');
  end if;
  if exists (
    select 1 from platform.rentals n
    where n.id = any (v_rentals) and n.picked_up_at is not null and n.picked_up_at > v_at
  ) then
    return jsonb_build_object('ok', false, 'reason', 'before_pickup');
  end if;
  select t.late_return_grace_minutes into v_grace from platform.tenants t where t.id = p_tenant_id;
  v_late := v_at > v_main.ends_at + make_interval(mins => v_grace);

  if not v_late and (v_charge is not null or v_waive is not null) then
    return jsonb_build_object('ok', false, 'reason', 'not_late');
  end if;
  if v_late and v_waive is not null
    and (v_service or not platform_private.staff_may(p_tenant_id, 'waive_late_charge'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if v_late and v_charge is null and v_waive is null then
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

  perform 1 from platform.units u where u.id = any (v_units) order by u.id for key share;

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
        'waived', v_waive is not null, 'waive_reason', v_waive,
        'clipped_unit_ids', to_jsonb(v_clipped)));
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

revoke all on function platform.return_rental(uuid, uuid, uuid, jsonb) from public, anon;
grant execute on function platform.return_rental(uuid, uuid, uuid, jsonb)
  to authenticated, service_role;
alter function platform.return_rental(uuid, uuid, uuid, jsonb) set lock_timeout = '6s';

-- revert_return(): a return undone, returned → out (setting
-- staff_can_revert; plan §2.3, S5, re-check 11). Everything that return
-- wrote is undone: the rental and the extras returned with it are out
-- again, each block's end goes back to the booked end (refused unit_taken
-- if that time has been booked since), and the return's late charge is
-- voided. **Refused charge_has_money if any money is allocated to that
-- charge**: a revert undoes one step and must not move money that a tax
-- invoice already shows against the charge (cancel_order, by contrast,
-- voids a paid charge and leaves the money as credit).
-- Reasons: not_returned, charge_has_money, unit_taken, unit_not_in_fleet (a
-- block that would lengthen on a unit sold, retired or lost since),
-- not_found.
create function platform.revert_return(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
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
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  select n.return_id, n.return_charge_id, n.status into v_main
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
  where r.rental_id = any (v_rentals) and r.state = 'returned';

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
    where r.rental_id = any (v_rentals) and r.state = 'returned'
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if cardinality(v_target) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'not_returned');
  end if;
  -- Money on the return's charge: refused, nothing written.
  if v_main.return_charge_id is not null and exists (
    select 1 from platform.order_charges c
    where c.id = v_main.return_charge_id and c.status <> 'void'
  ) and coalesce((
    select sum(a.amount) from platform.payment_allocations a
    where a.charge_id = v_main.return_charge_id
  ), 0) <> 0 then
    return jsonb_build_object('ok', false, 'reason', 'charge_has_money');
  end if;

  perform 1 from platform.units u where u.id = any (v_units) order by u.id for key share;

  -- 5. Write: rentals, reservations, blocks, then the charge.
  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_target) order by r.id for update;

    -- Each block back to the booked end (the reservation's block_period).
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
    update platform.rentals n
    set returned_at = null, returned_by = null, return_id = null, return_charge_id = null
    where n.id = any (v_rentals);
    -- The return's charge, voided (it holds no money: checked above). The
    -- credit trigger runs and finds nothing to release.
    update platform.order_charges c set status = 'void'
    where c.id = v_main.return_charge_id and c.status = 'open';

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'revert_return', null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_target),
        'voided_charge_id', v_main.return_charge_id));
  exception
    when exclusion_violation then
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

revoke all on function platform.revert_return(uuid, uuid, uuid) from public, anon, service_role;
grant execute on function platform.revert_return(uuid, uuid, uuid) to authenticated;
alter function platform.revert_return(uuid, uuid, uuid) set lock_timeout = '6s';

-- archive_core(): a returned order → archived (decision 12; plan §6.4). The
-- rule reads order_money_core(), the same sums as the order page:
--   not_returned     the order's state is not 'returned';
--   open_chargeback  a chargeback not reversed (decision 35);
--   credit           credit left (unplaced money or a credit charge);
--   open_balance     a charge still open, or a balance owed;
--   deposit_held     a cash deposit not returned, or a card hold not
--                    released (the shop still holds the customer's money).
-- An order that is archived already is answered ok ('repeat'). The order's
-- row only (after the product locks of anything still live, so a run-out
-- hold can be settled first). No caller check: archive_order() is the
-- staff's way in, and the 7-day job (migration 9) calls this.
create function platform_private.archive_core(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_locked uuid[];
  v_status text;
  v_money jsonb;
begin
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  perform 1 from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;

  select o.status into v_status from platform.orders o where o.id = p_order_id;
  if v_status = 'archived' then
    return jsonb_build_object('ok', true, 'order_id', p_order_id, 'state', 'archived',
      'repeat', true);
  end if;
  if v_status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_booked');
  end if;
  if platform_private.order_state(p_tenant_id, p_order_id) <> 'returned' then
    return jsonb_build_object('ok', false, 'reason', 'not_returned');
  end if;
  v_money := platform_private.order_money_core(p_tenant_id, p_order_id);
  if (v_money ->> 'open_chargeback')::boolean then
    return jsonb_build_object('ok', false, 'reason', 'open_chargeback');
  end if;
  if (v_money ->> 'credit')::bigint > 0 then
    return jsonb_build_object('ok', false, 'reason', 'credit');
  end if;
  if (v_money ->> 'open')::bigint > 0 or (v_money ->> 'balance')::bigint <> 0 then
    return jsonb_build_object('ok', false, 'reason', 'open_balance');
  end if;
  if (v_money ->> 'deposit_held')::bigint > 0 or (v_money ->> 'holds_open')::bigint > 0 then
    return jsonb_build_object('ok', false, 'reason', 'deposit_held');
  end if;

  update platform.orders o
  set status = 'archived', archived_at = clock_timestamp()
  where o.id = p_order_id;
  perform platform_private.audit(
    p_tenant_id, 'bookings', p_order_id::text, 'archive', null, '{}'::jsonb);
  return jsonb_build_object('ok', true, 'order_id', p_order_id, 'state', 'archived');
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform_private.archive_core(uuid, uuid) from public, anon, authenticated;
alter function platform_private.archive_core(uuid, uuid) set lock_timeout = '6s';

-- archive_order(): by hand (owner, manager; the server).
create function platform.archive_order(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'settings');
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  return platform_private.archive_core(p_tenant_id, p_order_id);
end;
$function$;

revoke all on function platform.archive_order(uuid, uuid) from public, anon;
grant execute on function platform.archive_order(uuid, uuid) to authenticated, service_role;
alter function platform.archive_order(uuid, uuid) set lock_timeout = '6s';

-- unarchive_order(): archived → booked (owner, manager; the server). An
-- order that is booked already is answered ok ('repeat'). Reasons:
-- not_archived (any other status).
create function platform.unarchive_order(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'settings');
  v_locked uuid[];
  v_status text;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  perform 1 from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id
  for no key update;
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select o.status into v_status from platform.orders o where o.id = p_order_id;
  if v_status = 'booked' then
    return jsonb_build_object('ok', true, 'order_id', p_order_id,
      'state', platform_private.order_state(p_tenant_id, p_order_id), 'repeat', true);
  end if;
  if v_status <> 'archived' then
    return jsonb_build_object('ok', false, 'reason', 'not_archived');
  end if;
  update platform.orders o set status = 'booked', archived_at = null where o.id = p_order_id;
  perform platform_private.audit(
    p_tenant_id, 'bookings', p_order_id::text, 'unarchive', null, '{}'::jsonb);
  return jsonb_build_object('ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id));
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.unarchive_order(uuid, uuid) from public, anon;
grant execute on function platform.unarchive_order(uuid, uuid) to authenticated, service_role;
alter function platform.unarchive_order(uuid, uuid) set lock_timeout = '6s';

-- 8. cancel_order --------------------------------------------------------------------------------
-- As 20261125000100 left it, plus the no-show rule by channel
-- (3m-open-points point 3, decided by the owner 26 Nov 2026; §9.2 ⚑ 9):
-- on a Moto Mangos order a no-show may be recorded only from the pickup
-- time (the order's first rental) plus the shop's grace
-- (late_return_grace_minutes); on every other channel at any time.
-- Who cancelled is 'customer' or 'shop', never 'system' (the database's
-- own, with 'expired', for a hold that ran out). A paid charge is voided
-- with the rest and its money left as credit (the ledger's triggers):
-- unlike revert_return(), which refuses a charge with money on it.
-- Reasons added: too_early_for_no_show.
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
    end if;
  end if;
  return platform_private.cancel_reservation(p_tenant_id, p_order_id, null, v_by, v_reason);
end;
$function$;

alter function platform.cancel_order(uuid, uuid, text, text) set lock_timeout = '6s';

-- 9. Renewal reminders leave lost vehicles out -----------------------------------------------------
-- The owner, 30 Nov 2026: a vehicle marked lost gets no tax or insurance
-- renewal reminder (nor the "expired" message, nor a place in the monthly
-- digest: all three read the same list). Set back to active, it is in the
-- list again from the next run; a reminder day it passed while lost is not
-- sent late, only the nearest one, as for a record added late. As
-- 20261111000200 left it (guard below), with 'lost' added to the statuses
-- left out.

do $guard$
begin
  if (
    select md5(p.prosrc) from pg_proc p
    where p.oid = 'platform_private.queue_renewal_notifications(timestamptz)'::regprocedure
  ) is distinct from 'c0dbdfe39eded35da1c385b1321c6e5d' then
    raise exception 'queue_renewal_notifications is not the body 20261111000200 left';
  end if;
end;
$guard$;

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
    t.renewal_reminder_days
  from platform.unit_renewals r
  join platform.units u on u.id = r.unit_id
  join platform.locations l on l.id = u.location_id
  join platform.tenants t on t.id = r.tenant_id
  where u.status not in ('sold', 'retired', 'lost')
  order by r.unit_id, r.kind, r.expires_at desc;

  insert into platform.notification_outbox (tenant_id, kind, dedupe_key, payload)
  select n.tenant_id, 'renewal_reminder', 'renewal:' || n.id || ':' || d.days,
    jsonb_build_object('renewal_id', n.id, 'unit_id', n.unit_id, 'plate', n.plate,
      'renewal_kind', n.kind, 'expires_at', n.expires_at, 'days_before', d.days)
  from renewal_now n
  cross join lateral (
    select min(x) as days from unnest(n.renewal_reminder_days) x where n.expires_at - x <= n.today
  ) d
  where d.days is not null and n.expires_at >= n.today
  on conflict (tenant_id, dedupe_key) do nothing;
  get diagnostics v_rows = row_count;
  v_added := v_added + v_rows;

  insert into platform.notification_outbox (tenant_id, kind, dedupe_key, payload)
  select n.tenant_id, 'renewal_expired', 'renewal:' || n.id || ':expired',
    jsonb_build_object('renewal_id', n.id, 'unit_id', n.unit_id, 'plate', n.plate,
      'renewal_kind', n.kind, 'expires_at', n.expires_at)
  from renewal_now n
  where n.expires_at < n.today
  on conflict (tenant_id, dedupe_key) do nothing;
  get diagnostics v_rows = row_count;
  v_added := v_added + v_rows;

  insert into platform.notification_outbox (tenant_id, kind, dedupe_key, payload)
  select t.id, 'renewal_digest', 'digest:' || to_char(d.today, 'YYYY-MM'),
    jsonb_build_object('month', to_char(d.today, 'YYYY-MM'), 'items', i.items)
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

-- 10. Sold or retired: not while the unit is out ----------------------------------------------------
-- Mark, 30 Nov 2026 (review of PR 94): a unit can't be set to sold or
-- retired while a reservation on it is out (picked up, not returned). A
-- late return must never fail (decision 7), and the return path lengthens
-- only a LOST unit's block (section 3). If the bike is missing, staff mark
-- it lost, which stays allowed at any time (decision 19). As
-- 20261123000100 left units_guard (guard below), with that one refusal,
-- unit_is_out, checked under the unit's lock before unit_has_future_blocks.

do $guard$
begin
  if (
    select md5(p.prosrc) from pg_proc p
    where p.oid = 'platform_private.units_guard()'::regprocedure
  ) is distinct from '414c054d2fff79d4900e1ce0f986a5c7' then
    raise exception 'units_guard is not the body 20261123000100 left';
  end if;
end;
$guard$;

create or replace function platform_private.units_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_role platform.platform_role;
  v_free text[] := array['current_odometer_km', 'status', 'updated_at'];
  v_changed text;
begin
  if new.product_type = 'gear' then
    v_free := v_free || array['problem_on', 'expected_back', 'problem_notes'];
  end if;

  if (select platform_private.app_uid()) is not null then
    v_role := platform_private.my_role(new.tenant_id);
    if v_role is null or v_role not in ('owner', 'manager') then
      -- A lost unit's problem line (the day, the notes) is for whoever may
      -- mark a unit lost: the rule update_unit_problem() has. A mechanic
      -- edits the line of a unit in repair, not of a lost one.
      if new.product_type = 'gear' and old.status = 'lost'
        and (v_role is null or v_role <> all (platform_private.gear_roles('mark_lost')))
        and (new.problem_on, new.expected_back, new.problem_notes)
          is distinct from (old.problem_on, old.expected_back, old.problem_notes)
      then
        raise exception 'role_not_allowed' using errcode = '42501';
      end if;
      if (to_jsonb(new) - v_free) is distinct from (to_jsonb(old) - v_free) then
        raise exception 'only_owner_or_manager' using errcode = '42501';
      end if;
      if new.status is distinct from old.status then
        if old.status in ('active', 'maintenance') and new.status in ('active', 'maintenance') then
          null;
        elsif old.status in ('active', 'maintenance') and new.status = 'lost' then
          if v_role is distinct from 'staff' then
            raise exception 'role_not_allowed' using errcode = '42501';
          end if;
        else
          raise exception 'only_owner_or_manager' using errcode = '42501';
        end if;
      end if;
    end if;
  end if;

  -- Another product: only inside move_unit(), and only for the unit it is
  -- moving right now. Before any lock is asked for.
  if new.product_id <> old.product_id
    and nullif(current_setting('platform.moving_unit', true), '')
      is distinct from new.id::text
  then
    raise exception 'use_move_unit' using errcode = 'P0001';
  end if;

  -- Sold, retired or lost: one unit per transaction, unless the transaction
  -- holds every such unit's lock already. Before this unit's lock is asked
  -- for, so a refused statement has taken no second lock.
  if (new.status in ('sold', 'retired') and old.status not in ('sold', 'retired'))
    or (new.status = 'lost' and old.status <> 'lost')
  then
    v_changed := nullif(current_setting('platform.unit_status_change', true), '');
    if platform_private.holds_unit_lock(new.id) then
      -- Held already. Fine beside other held units, and for the one unit
      -- this trigger locked itself a moment ago; not beside another one.
      if v_changed is null then
        perform set_config('platform.unit_status_change', 'held', true);
      elsif v_changed not in ('held', new.id::text) then
        raise exception 'one_unit_status_change' using errcode = 'P0001';
      end if;
    else
      if v_changed is not null then
        raise exception 'one_unit_status_change' using errcode = 'P0001';
      end if;
      perform set_config('platform.unit_status_change', new.id::text, true);
    end if;
  end if;

  -- Selling or retiring: its future blocks must be moved or ended first.
  if new.status in ('sold', 'retired') and old.status not in ('sold', 'retired') then
    -- Wait for anyone writing this bike's blocks right now (same lock as
    -- unit_blocks_guard), so the check below sees what they saved.
    perform pg_advisory_xact_lock(
      platform_private.unit_lock_class(), platform_private.unit_lock_key(new.id));
    -- Not while it is out (picked up, not returned), even past its end: a
    -- late return must never fail (decision 7), and a sold or retired
    -- unit's block can't be lengthened. A bike that is missing is marked
    -- lost instead (Mark, 30 Nov 2026; review of PR 94).
    if exists (
      select 1 from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      where b.unit_id = new.id and r.state = 'out'
    ) then
      raise exception 'unit_is_out' using errcode = 'P0001';
    end if;
    if exists (
      select 1 from platform.unit_blocks b
      where b.unit_id = new.id and (upper_inf(b.period) or upper(b.period) > now())
    ) then
      raise exception 'unit_has_future_blocks' using errcode = 'P0001';
    end if;
  end if;

  -- Lost, at any time: while it is out, and with bookings ahead. Its
  -- bookings keep their blocks (they are at risk; staff move them); its
  -- downtime from now on is cleared.
  if new.status = 'lost' and old.status <> 'lost' then
    perform pg_advisory_xact_lock(
      platform_private.unit_lock_class(), platform_private.unit_lock_key(new.id));
    delete from platform.unit_blocks b
    where b.unit_id = new.id and b.kind = 'downtime' and lower(b.period) >= now();
    update platform.unit_blocks b
    set period = tstzrange(lower(b.period), now(), '[)')
    where b.unit_id = new.id and b.kind = 'downtime'
      and (upper_inf(b.period) or upper(b.period) > now());
    new.expected_back := null;
  end if;

  -- Another product or another place: its bookings must be there already.
  -- move_unit() takes them there first; a place change made any other way
  -- is refused while a booking still names where the unit was. It reads the
  -- unit's blocks, so it waits for anyone writing them (the same lock).
  if new.product_id <> old.product_id or new.location_id <> old.location_id then
    perform pg_advisory_xact_lock(
      platform_private.unit_lock_class(), platform_private.unit_lock_key(new.id));
    if exists (
      select 1
      from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      where b.unit_id = new.id
        and (upper_inf(b.period) or upper(b.period) > now())
        and r.state in ('held', 'reserved', 'out')
        and (r.product_id <> new.product_id or r.location_id <> new.location_id)
    ) then
      raise exception 'unit_has_bookings' using errcode = 'P0001';
    end if;
  end if;

  if old.status = 'lost' and new.status <> 'lost' then
    new.problem_on := null;
    new.expected_back := null;
    new.problem_notes := null;
  end if;
  return new;
end;
$function$;
