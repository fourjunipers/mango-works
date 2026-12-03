-- Deposit follow-ups, the swap race and the alert place key (after the
-- Fable reviews of PR 102, stage 6; PR 103, stage 7; PR 105, stage 8).
-- docs/phase-3-plan.md §3.6, §4.2-4.4, §6.4 and §14 (2 Dec 2026).
--
-- Builds on 20261205000100_platform_order_jobs. No earlier migration is
-- touched.
--
--  1. The functions replaced here are as stages 6 to 8 left them (guard).
--  2. deposit_left(): a deposit_in or deposit_hold that a reversal undid
--     has nothing left (review of PR 103, N7). No function writes such a
--     reversal before Phase 7, but every reader already leaves a reversed
--     deposit row out of "taken" (order_deposits); deposit_left() counted
--     it, so order_money_core()'s deposit_held and holds_open (and through
--     them the archive refusal "deposit_held") still saw it, and a return
--     could be drawn on money that never arrived.
--  3. deposits_required(): what an order's deposit asks for, in one place,
--     read by order_deposits() and order_money_core() alike:
--       per rental not cancelled: the deposits of its lines on charges that
--         are not void (a cancelled rental's is dropped even while a paid
--         charge carrying it stays: Mark, 2 Dec 2026);
--       the order's own: what those charges carry that no line naming a
--         rental does. A deposit on a line that names no rental is the
--         order's own (§6.4: a deposit is a rental's or the order's; item
--         4 of the follow-ups: the stage 7 read dropped it); and nothing
--         at all once every rental is cancelled.
--  4. order_deposits() re-created to read 3 (its "taken" is unchanged).
--  5. order_money_core() re-created: deposit_required is 3's total (it
--     summed every non-void charge's deposit, a cancelled rental's
--     included: Mark's open item of 2 Dec 2026).
--  6. swap_rental_unit() re-created: a move_unit() of the old bike, or of
--     the new bike's unit, that committed before the swap read anything is
--     a stale view, answered
--     try_again (nothing written), not raised as invalid_charge (stage 6's
--     race, about 1 run in 3).
--     Also (Mark, 3 Dec 2026, from the Fable review of PR 106): a manual
--     swap price needs staff_can_change_price (price_change_not_allowed).
--  7. rentals_past_end() re-created: the place of a rental past its end is
--     its as-booked place (rentals.location_id) and that place's time zone,
--     not its live reservation's, which move_unit() changes: the end of
--     rental and overdue keys and their grouping no longer repeat after a
--     move (re-check of PR 105, finding 1).
--
-- Who is calling: nothing here reads the caller but swap_rental_unit(),
-- through platform_private.status_caller() (app_uid()/app_role()), as
-- before.
--
-- Lock order (plan §4.2, §4.3; root CLAUDE.md): unchanged. The deposit
-- functions and rentals_past_end() take no lock. swap_rental_unit() answers
-- the new try_again before its first lock, as its other unlocked checks do.

-- 1. The functions are as stages 6 to 8 left them ---------------------------------------------

do $guard$
declare
  v_expected constant jsonb := jsonb_build_object(
    'platform_private.deposit_left(uuid)', '9f27952485edb5e2e70554ee43619a2c',
    'platform_private.order_money_core(uuid,uuid)', 'b1eaab9bfb3bce8672cb61a46f03c663',
    'platform_private.order_deposits(uuid,uuid)', 'e4973f154c066396c7a7ffa6ac799bf4',
    'platform.swap_rental_unit(uuid,uuid,uuid,jsonb)', 'd3df0f5faa81bf27f2c129d24d96363e',
    'platform_private.rentals_past_end(timestamp with time zone,uuid)',
      '48485d6db74a9a2e6b38ac84bd4c8175'
  );
  v_name text;
  v_md5 text;
begin
  for v_name in select jsonb_object_keys(v_expected) loop
    select md5(p.prosrc) into v_md5
    from pg_proc p
    where p.oid = v_name::regprocedure;
    if v_md5 is distinct from v_expected ->> v_name then
      raise exception '% is not the body stages 6 to 8 left (md5 %, expected %)',
        v_name, v_md5, v_expected ->> v_name;
    end if;
  end loop;
end;
$guard$;

-- 2. deposit_left ---------------------------------------------------------------------------------
-- What is left of a deposit_in (money) or a deposit_hold (a card hold) to
-- return, release or keep: its amount less the rows that draw on it, a
-- reversed return counted back; nothing when the deposit row itself was
-- undone by a reversal (the money never arrived, or the hold was taken
-- back). As the payments ledger (stage 3) wrote it, with that one case
-- added. record_deposit() reads it to bound a return, a release or a keep,
-- so nothing can be drawn on a reversed deposit (deposit_exceeded, left 0).
create or replace function platform_private.deposit_left(p_deposit_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $function$
  select case
    when exists (
      select 1 from platform.payments v
      where v.kind = 'reversal' and v.reverses_payment_id = d.id
    ) then 0
    else d.amount - coalesce((
      select sum(x.amount)
      from platform.payments x
      where x.deposit_source_id = d.id
        and not exists (
          select 1 from platform.payments v
          where v.kind = 'reversal' and v.reverses_payment_id = x.id
        )
    ), 0)
  end::bigint
  from platform.payments d
  where d.id = p_deposit_id;
$function$;

revoke all on function platform_private.deposit_left(uuid) from public, anon, authenticated;

-- 3. deposits_required ----------------------------------------------------------------------------
-- What an order's deposit asks for (plan §6.4 "The deposit on an order",
-- decision 37): { required: [{ rental_id, amount }] in the rentals' order,
-- order_required, required_total }. Read by order_deposits() (the page) and
-- order_money_core() (order_money's deposit_required), so the two can't
-- disagree.
--   required        per rental not cancelled: the deposits of its lines on
--                   charges that are not void. A cancelled rental asks for
--                   nothing (Mark, 2 Dec 2026), even while the paid charge
--                   that carried its deposit stays.
--   order_required  the order's own: what its non-void charges carry that
--                   no line naming a rental does (the per-order mode, and a
--                   deposit on a line that names no rental: §6.4 knows a
--                   rental's deposit and the order's, nothing else). It is
--                   0 once the order has rentals and every one is
--                   cancelled: nothing left to hand over. An order with no
--                   rental at all keeps it.
-- A long rental's deposit is on its first charge only (planBookedCharges;
-- order_charges_deposit_kind_check), so it is asked once.
create function platform_private.deposits_required(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  with line_deposits as (
    select l.rental_id, l.deposit
    from platform.order_lines l
    join platform.order_charges c
      on c.id = l.charge_id and c.tenant_id = p_tenant_id and c.status <> 'void'
    where l.tenant_id = p_tenant_id and l.order_id = p_order_id
  ),
  rental_required as (
    select d.rental_id, sum(d.deposit)::bigint as amount
    from line_deposits d
    join platform.rentals n
      on n.id = d.rental_id and n.tenant_id = p_tenant_id and n.status <> 'canceled'
    group by d.rental_id
    having sum(d.deposit) <> 0
  ),
  charge_required as (
    select case
      -- Only an order whose rentals are all cancelled: an order with no
      -- rental at all (a sale, a charge added by hand) still asks for the
      -- deposit its charges carry.
      when exists (
        select 1 from platform.rentals n
        where n.tenant_id = p_tenant_id and n.order_id = p_order_id)
      and not exists (
        select 1 from platform.rentals n
        where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status <> 'canceled')
      then 0
      else greatest(
        coalesce((
          select sum(c.deposit) from platform.order_charges c
          where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status <> 'void'), 0)
        -- Only lines naming a rental are a rental's; a cancelled one's is
        -- taken off here too, so it is dropped, not moved to the order.
        - coalesce((
          select sum(d.deposit) from line_deposits d where d.rental_id is not null), 0),
        0)
    end::bigint as amount
  )
  select jsonb_build_object(
    'required', coalesce((
      select jsonb_agg(jsonb_build_object('rental_id', r.rental_id, 'amount', r.amount)
        order by n.position, n.id)
      from rental_required r
      join platform.rentals n on n.id = r.rental_id and n.tenant_id = p_tenant_id), '[]'::jsonb),
    'order_required', (select c.amount from charge_required c),
    'required_total', (select c.amount from charge_required c)
      + coalesce((select sum(r.amount) from rental_required r), 0));
$function$;

revoke all on function platform_private.deposits_required(uuid, uuid)
  from public, anon, authenticated;

-- 4. order_deposits -------------------------------------------------------------------------------
-- As stage 7 left it (guard above), its required amounts from
-- deposits_required().
--   taken     one entry per deposit_in (charged) or deposit_hold (held), in
--             time order, each with its events in time order:
--               held      the deposit_hold (a card hold; not money);
--               released  a deposit_release recorded by staff or a provider;
--               expired   a deposit_release recorded by the system (a hold
--                         that ran out; Phase 7 writes these);
--               charged   the deposit_in (money held);
--               refunded  a deposit_out;
--               kept      a deposit_capture (it became a payment, method
--                         deposit, which is in the balance as a payment).
--             A row that a reversal undid is left out (deposit_left() gives
--             such a deposit row nothing left). `left`: what is still held
--             of it.
-- The ledger's deposit rows name no rental, so `taken` is the order's;
-- with one rental asking for a deposit it is that rental's.
create or replace function platform_private.order_deposits(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  with undone as (
    select v.reverses_payment_id as id
    from platform.payments v
    where v.tenant_id = p_tenant_id and v.order_id = p_order_id and v.kind = 'reversal'
  ),
  sources as (
    select d.id, d.kind, d.amount, d.method, d.received_at, d.created_at
    from platform.payments d
    where d.tenant_id = p_tenant_id and d.order_id = p_order_id
      and d.kind in ('deposit_in', 'deposit_hold')
      and d.id not in (select u.id from undone u where u.id is not null)
  ),
  events as (
    select s.id as source_id,
      case s.kind when 'deposit_hold' then 'held' else 'charged' end as type,
      s.received_at as at, s.created_at, s.amount, s.id as row_id
    from sources s
    union all
    select x.deposit_source_id,
      case x.kind
        when 'deposit_release' then case when x.source = 'system' then 'expired' else 'released' end
        when 'deposit_out' then 'refunded'
        when 'deposit_capture' then 'kept'
      end,
      x.received_at, x.created_at, x.amount, x.id
    from platform.payments x
    join sources s on s.id = x.deposit_source_id
    where x.tenant_id = p_tenant_id and x.order_id = p_order_id
      and x.kind in ('deposit_release', 'deposit_out', 'deposit_capture')
      and x.id not in (select u.id from undone u where u.id is not null)
  )
  select platform_private.deposits_required(p_tenant_id, p_order_id)
    || jsonb_build_object(
    'taken', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', s.id,
          'mode', case s.kind when 'deposit_hold' then 'hold' else 'charge' end,
          'method', s.method,
          'amount', s.amount,
          'left', platform_private.deposit_left(s.id),
          'events', (
            select jsonb_agg(jsonb_build_object('type', e.type, 'at', e.at, 'amount', e.amount)
              order by e.at, e.created_at, e.row_id)
            from events e where e.source_id = s.id))
        order by s.received_at, s.created_at, s.id)
      from sources s), '[]'::jsonb),
    'held', coalesce((
      select sum(platform_private.deposit_left(s.id)) from sources s
      where s.kind = 'deposit_in'), 0),
    'holds_open', coalesce((
      select sum(platform_private.deposit_left(s.id)) from sources s
      where s.kind = 'deposit_hold'), 0));
$function$;

revoke all on function platform_private.order_deposits(uuid, uuid)
  from public, anon, authenticated;

-- 5. order_money_core -----------------------------------------------------------------------------
-- As stage 6 left it (guard above), with deposit_required from
-- deposits_required() (a cancelled rental's deposit left out, a deposit on
-- a line with no rental the order's own): the same total order_deposits()
-- gives the page. deposit_held and holds_open read deposit_left(), which
-- now gives a reversed deposit row nothing.
create or replace function platform_private.order_money_core(p_tenant_id uuid, p_order_id uuid)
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
          and p.kind = 'credit_write_off' and p.refunds_payment_id is null
          and not exists (
            select 1 from platform.payments v
            where v.kind = 'reversal' and v.reverses_payment_id = p.id)), 0),
    'deposit_required',
      (platform_private.deposits_required(p_tenant_id, p_order_id) ->> 'required_total')::bigint,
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

-- 6. swap_rental_unit -----------------------------------------------------------------------------
-- As stage 6 left it (guard above; its full description is there), with
-- one change: a stale view after a move_unit() that committed before this
-- call read anything is answered try_again (nothing locked or written),
-- not raised as invalid_charge, on either bike: a credit line naming the
-- product the credited period was priced for while the old bike's
-- reservation names another, or a period line naming the product the new
-- bike's unit was last moved off. The re-read under the locks can't catch
-- these: the move landed before the unlocked read, which already sees it.
-- Second change (Mark, 3 Dec 2026, from the Fable review of PR 106): a
-- manual price needs staff_can_change_price (price_change_not_allowed).
-- Reasons: as stage 6's, try_again now also for that stale view, and
-- price_change_not_allowed.
create or replace function platform.swap_rental_unit(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_id uuid,
  p_request jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'work');
  v_key text;
  v_new_unit uuid;
  v_was_unit uuid;
  v_sent_at timestamptz;
  v_repair boolean;
  v_charge jsonb;
  v_line jsonb;
  v_option text;
  v_leftover text;
  v_rental record;
  v_old record;
  v_block record;
  v_unit record;
  v_period record;
  v_at timestamptz;
  v_now timestamptz;
  v_buffer interval;
  v_locked uuid[];
  v_status text;
  v_currency text;
  v_product uuid;
  v_new_res uuid;
  v_new_period tstzrange;
  v_end timestamptz;
  v_before uuid[];
  v_charge_id uuid;
  v_closed uuid[];
  v_extras uuid[];
  v_periods integer := 0;
  v_total bigint;
  v_later uuid[];
  v_reason text;
  v_credit bigint;
  -- The credit line names the product the caller saw for the old bike, and
  -- a move_unit() has since taken the reservation to another (below).
  v_stale boolean := false;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null or p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('unit_id', 'was_unit_id', 'at', 'repair', 'charge', 'charges', 'replace') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_new_unit := platform_private.json_uuid(p_request, 'unit_id', 'invalid_request');
  v_was_unit := platform_private.json_uuid(p_request, 'was_unit_id', 'invalid_request');
  v_sent_at := platform_private.json_time(p_request, 'at', 'invalid_request');
  if p_request ? 'repair' and jsonb_typeof(p_request -> 'repair') not in ('boolean', 'null') then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_repair := coalesce((p_request ->> 'repair')::boolean, false);
  v_charge := p_request -> 'charge';
  if v_new_unit is null or v_was_unit is null or jsonb_typeof(v_charge) is distinct from 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_new_unit = v_was_unit then
    return jsonb_build_object('ok', false, 'reason', 'same_unit');
  end if;
  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
  perform platform_private.store_charges(
    p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_charge), null, 200, false,
    array['swap']);
  v_option := v_charge -> 'snapshot' -> 'rental_change' ->> 'option';
  v_leftover := v_charge -> 'snapshot' -> 'rental_change' ->> 'leftover';
  v_total := platform_private.json_int(v_charge, 'total', 'invalid_charge');
  -- What a cheaper bike leaves over (review of PR 102): "no charge" keeps it,
  -- so the charge is 0; a credit below 0 is kept as credit or refunded.
  if v_option is null
    or (v_option = 'manual' and length(btrim(coalesce(
      v_charge -> 'snapshot' -> 'rental_change' ->> 'manual_reason', ''))) not between 1 and 500)
    or (v_leftover = 'no_charge' and v_total <> 0)
    or (v_total < 0 and v_leftover is distinct from 'credit' and v_leftover is distinct from 'refund')
    or (v_leftover is not null and v_leftover not in ('credit', 'refund', 'no_charge'))
  then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;
  -- The later periods re-issued for the new bike (Mark, 1 Dec 2026): their
  -- shape as store_charges() and replace_charges() take them; each new
  -- period charge due at its period's start.
  perform platform_private.edit_charges(p_tenant_id, p_order_id, p_request, array['period', 'difference']);
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_request -> 'charges', '[]'::jsonb)) c
    where c.value ->> 'kind' = 'period' and (
      platform_private.json_time(c.value, 'due_at', 'invalid_charge') is null
      or platform_private.json_time(c.value, 'due_at', 'invalid_charge') is distinct from (
        select min((e.value ->> 'period_start')::timestamptz)
        from jsonb_array_elements(c.value -> 'lines') e))
  ) then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;
  if not platform_private.rental_change_allowed(p_tenant_id, 'swap', v_option)
    or (v_leftover is not null
      and not platform_private.rental_change_allowed(p_tenant_id, 'leftover', v_leftover))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  -- A manual price is a price change (Mark, 3 Dec 2026, from the Fable
  -- review of PR 106; deposit follow-ups item 8): staff need
  -- staff_can_change_price, as staff_may() reads it (owners and managers
  -- always, as for every staff permission). The server has no role and may,
  -- as order_view()'s `may.change_price` says. Refused before any lock,
  -- nothing written. The shop's own options (remainder, prorated, no
  -- charge) are priced by @mango/core, not changed by hand: unaffected.
  if v_option = 'manual'
    and platform_private.app_role() is distinct from 'service_role'
    and not platform_private.staff_may(p_tenant_id, 'change_price')
  then
    return jsonb_build_object('ok', false, 'reason', 'price_change_not_allowed');
  end if;

  -- 1. Unlocked: the rental, its one live reservation (out) and its block;
  -- the new bike.
  select n.id, n.status, n.product_type, n.ends_at, n.picked_up_at into v_rental
  from platform.rentals n
  where n.id = p_rental_id and n.tenant_id = p_tenant_id and n.order_id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  select r.id, r.state, r.product_id, r.location_id, r.ends_at, r.block_period, r.channel, r.mode
  into v_old
  from platform.reservations r
  where r.rental_id = p_rental_id and r.state in ('held', 'reserved', 'out')
  order by r.id
  limit 1;
  if v_rental.status <> 'booked' or v_rental.product_type <> 'vehicle' or v_old.id is null
    or v_old.state <> 'out'
    or (select count(*) from platform.reservations r
        where r.rental_id = p_rental_id and r.state in ('held', 'reserved', 'out')) <> 1
  then
    return jsonb_build_object('ok', false, 'reason', 'not_out');
  end if;
  select b.id, b.unit_id, b.period into v_block
  from platform.unit_blocks b where b.reservation_id = v_old.id;
  if v_block.unit_id is distinct from v_was_unit then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  v_now := clock_timestamp();
  v_at := coalesce(v_sent_at, v_now);
  if v_at > v_now then
    return jsonb_build_object('ok', false, 'reason', 'in_the_future');
  end if;
  -- Overdue: return it first (§6.2). A swap time at or past the end is
  -- the same.
  if v_rental.ends_at <= v_now or v_at >= v_rental.ends_at then
    return jsonb_build_object('ok', false, 'reason', 'rental_overdue');
  end if;
  if v_at <= lower(v_block.period) or (v_rental.picked_up_at is not null and v_at <= v_rental.picked_up_at) then
    return jsonb_build_object('ok', false, 'reason', 'before_pickup');
  end if;
  select u.id, u.product_id, u.location_id into v_unit
  from platform.units u
  join platform.products p on p.id = u.product_id and p.type = 'vehicle'
  where u.id = v_new_unit and u.tenant_id = p_tenant_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'unit_not_found');
  end if;
  if v_unit.location_id <> v_old.location_id then
    return jsonb_build_object('ok', false, 'reason', 'wrong_location');
  end if;
  v_buffer := upper(v_old.block_period) - v_old.ends_at;
  v_new_period := tstzrange(v_at, v_old.ends_at + v_buffer, '[)');

  -- The billed period the swap falls in: the rental's period line whose
  -- period holds the swap time, on a charge that is not void. The swap's
  -- new period line runs to its end; its credit line names the old bike.
  select l.id, l.period_end, l.product_id into v_period
  from platform.order_lines l
  join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
  where l.rental_id = p_rental_id and l.kind = 'period' and l.closed_at is null
    and l.period_start <= v_at and l.period_end > v_at
  order by l.period_start desc, l.id
  limit 1;
  for v_line in select e.value from jsonb_array_elements(v_charge -> 'lines') e loop
    if coalesce(platform_private.json_whole(v_line, 'rental', 'invalid_charge'), -1) <> 0
      or v_line ->> 'kind' not in ('period', 'credit')
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    if v_line ->> 'kind' = 'period' then
      v_periods := v_periods + 1;
      if platform_private.json_time(v_line, 'period_start', 'invalid_charge') is distinct from v_at
        or platform_private.json_time(v_line, 'period_end', 'invalid_charge')
          is distinct from coalesce(v_period.period_end, v_rental.ends_at)
      then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      if platform_private.json_uuid(v_line, 'product_id', 'invalid_charge') is distinct from v_unit.product_id
      then
        -- The new bike's period is priced for the product the caller read
        -- its unit on. A move_unit() of that unit that committed before
        -- this call read it has put it on another product (the other side
        -- of stage 6's race; deposit follow-ups item 5): the unit's latest
        -- product change (units_audit, as every unit update is) moved it
        -- off exactly the product the caller names. A stale view,
        -- try_again (nothing locked or written yet). Any other product is
        -- the caller's mistake.
        if platform_private.json_uuid(v_line, 'product_id', 'invalid_charge') = (
          select (a.before ->> 'product_id')::uuid
          from platform.audit_events a
          where a.tenant_id = p_tenant_id and a.entity = 'units'
            and a.entity_id = v_new_unit::text and a.action = 'update'
            and a.before ->> 'product_id' is distinct from a.after ->> 'product_id'
          order by a.id desc
          limit 1)
        then
          v_stale := true;
        else
          raise exception 'invalid_charge' using errcode = '22023';
        end if;
      end if;
    elsif platform_private.json_uuid(v_line, 'product_id', 'invalid_charge') is distinct from v_old.product_id
    then
      -- The credit takes back part of the period it falls in, priced for
      -- the old bike as the caller read it: its live reservation's product.
      -- A move_unit() of the old bike that committed before this call read
      -- anything has taken the reservation to another product (stage 6's
      -- race, about 1 run in 3; deposit follow-ups item 5). The caller then
      -- names the product the credited period line was priced for, which
      -- the reservation no longer names: a stale view, answered try_again
      -- (nothing is locked or written yet), and priced again from what the
      -- order is now. Any other product is the caller's mistake.
      if platform_private.json_uuid(v_line, 'product_id', 'invalid_charge') = v_period.product_id
        and v_period.product_id is distinct from v_old.product_id
      then
        v_stale := true;
      else
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
    end if;
  end loop;
  if v_periods <> 1 then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;
  -- Every line checked first, so a charge wrong in some other way is still
  -- refused as one.
  if v_stale then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;

  -- 2. Locks: the order's products and places with the new bike's, then
  -- both bikes.
  v_locked := platform_private.lock_order_stock(
    p_tenant_id, p_order_id, '{}', array[v_unit.product_id], array[v_unit.location_id]);
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  perform platform_private.lock_units(array[v_was_unit, v_new_unit]);

  -- 3. The order's row; settle a run-out hold (a booked order has none).
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());
  select o.status into v_status from platform.orders o where o.id = p_order_id;
  if v_status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_booked');
  end if;

  -- 4. Read again: everything chosen before the locks.
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) or (
    select count(*) from platform.reservations r
    where r.rental_id = p_rental_id and r.state in ('held', 'reserved', 'out')
  ) <> 1 or not exists (
    select 1 from platform.reservations r
    where r.id = v_old.id and r.state = 'out' and r.product_id = v_old.product_id
      and r.location_id = v_old.location_id and r.ends_at = v_old.ends_at
  ) or not exists (
    select 1 from platform.unit_blocks b
    where b.id = v_block.id and b.reservation_id = v_old.id and b.unit_id = v_block.unit_id
      and b.period = v_block.period
  ) or (select count(*) from platform.unit_blocks b where b.reservation_id = v_old.id) <> 1
    or (select n.ends_at from platform.rentals n where n.id = p_rental_id) <> v_rental.ends_at
    or (select n.status from platform.rentals n where n.id = p_rental_id) <> 'booked'
    -- Under the unit locks: both bikes are still the products and places
    -- read (a move_unit() needs the unit's lock).
    or not exists (
      select 1 from platform.units u
      where u.id = v_was_unit and u.product_id = v_old.product_id
        and u.location_id = v_old.location_id)
    or not exists (
      select 1 from platform.units u
      where u.id = v_new_unit and u.product_id = v_unit.product_id
        and u.location_id = v_unit.location_id)
    or (
      select l.id from platform.order_lines l
      join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
      where l.rental_id = p_rental_id and l.kind = 'period' and l.closed_at is null
        and l.period_start <= v_at and l.period_end > v_at
      order by l.period_start desc, l.id
      limit 1
    ) is distinct from v_period.id
  then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  -- Overdue by now: the end has passed while the call waited.
  if v_rental.ends_at <= clock_timestamp() then
    return jsonb_build_object('ok', false, 'reason', 'rental_overdue');
  end if;
  -- A long rental's later periods, not yet started, are re-priced for the
  -- new bike (Mark, 1 Dec 2026): the call names every charge that holds one
  -- of this rental's period lines starting at or after the end of the period
  -- the swap falls in, each as the caller saw it ("replace"; one with money
  -- stays beside a difference, one without is voided), and sends their new
  -- charges ("charges"). Checked under the order's row: charges_changed
  -- when the order's charges are not what the caller priced from.
  select coalesce(array_agg(distinct c.id order by c.id), '{}') into v_later
  from platform.order_charges c
  join platform.order_lines l on l.charge_id = c.id
  where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status <> 'void'
    and l.rental_id = p_rental_id and l.kind = 'period' and l.closed_at is null
    and l.period_start >= coalesce(v_period.period_end, v_rental.ends_at);
  if v_later is distinct from (
    select coalesce(array_agg(distinct (e.value ->> 'charge_id')::uuid order by (e.value ->> 'charge_id')::uuid), '{}')
    from jsonb_array_elements(coalesce(p_request -> 'replace', '[]'::jsonb)) e
  ) then
    return jsonb_build_object('ok', false, 'reason', 'charges_changed');
  end if;
  if cardinality(v_later) > 0
    and jsonb_array_length(coalesce(p_request -> 'charges', '[]'::jsonb)) = 0
  then
    return jsonb_build_object('ok', false, 'reason', 'later_periods_needed');
  end if;
  -- Nothing to re-issue, nothing to charge: "charges" come only with the
  -- later periods they replace (re-check of PR 102).
  if cardinality(v_later) = 0
    and jsonb_array_length(coalesce(p_request -> 'charges', '[]'::jsonb)) > 0
  then
    return jsonb_build_object('ok', false, 'reason', 'no_later_periods');
  end if;
  v_reason := platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', true);
  if v_reason is not null then
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;

  -- The unit rows, in id order: the old bike's for no key update without
  -- waiting when it goes into repair (§4.3), else key share.
  begin
    if v_repair then
      if v_was_unit < v_new_unit then
        perform 1 from platform.units u where u.id = v_was_unit for no key update nowait;
        perform 1 from platform.units u where u.id = v_new_unit for key share;
      else
        perform 1 from platform.units u where u.id = v_new_unit for key share;
        perform 1 from platform.units u where u.id = v_was_unit for no key update nowait;
      end if;
    else
      perform 1 from platform.units u
      where u.id in (v_was_unit, v_new_unit) order by u.id for key share;
    end if;
  exception
    when lock_not_available then
      return jsonb_build_object('ok', false, 'reason', 'unit_busy');
  end;
  -- The product rows, in id order, all at once at the strength each needs:
  -- the old one `for no key update` when its bike goes into repair (the
  -- counts trigger takes it so), else `for share`, as a booking does.
  for v_product in
    select distinct x.id from unnest(array[v_old.product_id, v_unit.product_id]) x(id) order by x.id
  loop
    if v_repair and v_product = v_old.product_id then
      perform 1 from platform.products p where p.id = v_product for no key update;
    else
      perform 1 from platform.products p where p.id = v_product for share;
    end if;
  end loop;

  -- Under those rows: the new bike in the fleet and active, free for its
  -- time (a hold that has run out aside), and not on the order at a time
  -- that overlaps or touches its new one.
  if not exists (select 1 from platform.units u where u.id = v_new_unit and u.status = 'active') then
    return jsonb_build_object('ok', false, 'reason', 'unit_not_active');
  end if;
  if platform_private.unit_on_order(
    p_order_id, v_new_unit, tstzrange(v_at, v_old.ends_at, '[]'), array[v_old.id])
  then
    return jsonb_build_object('ok', false, 'reason', 'unit_twice');
  end if;
  if not platform_private.unit_free_except(v_new_unit, v_new_period, '{}') then
    return jsonb_build_object('ok', false, 'reason', 'unit_taken');
  end if;

  -- 5. Write: the rental, the reservations, the blocks, the old bike, then
  -- the charge and the closed period.
  begin
    perform 1 from platform.rentals n where n.id = p_rental_id for no key update;
    select coalesce(array_agg(r.id order by r.id), '{}') into v_extras
    from platform.reservations r
    where r.parent_id = v_old.id and r.state in ('held', 'reserved', 'out');
    perform 1 from platform.reservations r
    where r.id = v_old.id or r.id = any (v_extras)
    order by r.id
    for update;
    perform platform_private.expire_holds(
      p_tenant_id, array[v_unit.product_id], array[v_unit.location_id], now());

    v_end := platform_private.block_end_at(v_block.id, v_at, v_buffer);
    if upper_inf(v_block.period) or v_end <> upper(v_block.period) then
      update platform.unit_blocks b set period = tstzrange(lower(b.period), v_end, '[)')
      where b.id = v_block.id;
    end if;
    update platform.reservations r set state = 'returned', swapped_at = v_at
    where r.id = v_old.id;

    insert into platform.reservations (
      tenant_id, booking_id, rental_id, product_id, product_type, location_id, starts_at, ends_at,
      block_period, quantity, shortage, channel, mode, state, created_by
    )
    values (
      p_tenant_id, p_order_id, p_rental_id, v_unit.product_id, 'vehicle', v_old.location_id, v_at,
      v_old.ends_at, v_new_period, 1, 0, v_old.channel, v_old.mode, 'out',
      platform_private.app_uid()
    )
    returning id into v_new_res;
    update platform.reservations r set parent_id = v_new_res where r.id = any (v_extras);
    insert into platform.unit_blocks (tenant_id, unit_id, kind, period, reservation_id)
    values (p_tenant_id, v_new_unit, 'allocation', v_new_period, v_new_res);

    if v_repair then
      update platform.units u set status = 'maintenance'
      where u.id = v_was_unit and u.status = 'active';
    end if;

    -- The later periods with no money go first (re-check of PR 102): the
    -- swap charge's credit is applied as soon as it is stored, oldest due
    -- first, and must never land on a charge about to be replaced. Checked
    -- again as it writes; any refusal is raised, so the whole swap is undone.
    v_reason := platform_private.replace_charges(
      p_tenant_id, p_order_id, p_request -> 'replace', true, true);
    if v_reason is not null then
      raise exception '%', v_reason using errcode = 'P0001';
    end if;
    select coalesce(array_agg(c.id), '{}') into v_before
    from platform.order_charges c where c.tenant_id = p_tenant_id and c.order_id = p_order_id;
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_charge), array[p_rental_id], 1, true,
      array['swap']);
    select c.id into v_charge_id
    from platform.order_charges c
    where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.id <> all (v_before);
    update platform.order_lines l set closed_at = v_at
    where l.id = v_period.id
    returning array[l.id] into v_closed;
    -- The later periods: the new bike's charges (and a difference beside
    -- each one with money) stored; the old bike's later lines that stay
    -- (with money) are closed at the swap.
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, p_request -> 'charges',
      platform_private.order_rental_ids(p_tenant_id, p_order_id),
      cardinality(platform_private.order_rental_ids(p_tenant_id, p_order_id)), true,
      array['period', 'difference']);
    update platform.order_lines l set closed_at = v_at
    from platform.order_charges c
    where c.id = l.charge_id and c.status <> 'void' and c.id = any (v_later)
      and l.rental_id = p_rental_id and l.kind = 'period' and l.closed_at is null;

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'swap', null,
      jsonb_build_object(
        'rental_id', p_rental_id, 'at', v_at, 'from_unit_id', v_was_unit, 'to_unit_id', v_new_unit,
        'from_reservation_id', v_old.id, 'to_reservation_id', v_new_res, 'repair', v_repair,
        'option', v_option, 'leftover', v_leftover, 'charge_id', v_charge_id,
        'total', (v_charge ->> 'total'), 'closed_line_ids', to_jsonb(coalesce(v_closed, '{}'))));
  exception
    when exclusion_violation then
      return jsonb_build_object('ok', false, 'reason', 'unit_taken');
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id),
    'rental_id', p_rental_id, 'reservation_id', v_new_res, 'unit_id', v_new_unit,
    'charge_id', v_charge_id, 'at', v_at,
    'clipped', v_end < v_at + v_buffer,
    'later_charge_ids', to_jsonb(v_later),
    -- As return_early() answers it: what is left to refund when the shop's
    -- choice was refund (review of PR 102).
    'refund_due', case when v_leftover = 'refund'
      then least(
        ((platform_private.order_money_core(p_tenant_id, p_order_id)) ->> 'credit')::bigint,
        greatest(-v_total, 0))
      else 0 end);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.swap_rental_unit(uuid, uuid, uuid, jsonb) from public, anon;
grant execute on function platform.swap_rental_unit(uuid, uuid, uuid, jsonb)
  to authenticated, service_role;
-- create or replace sets the function's settings anew: the 6-second lock
-- timeout of every booking function (§4.4) is set again.
alter function platform.swap_rental_unit(uuid, uuid, uuid, jsonb) set lock_timeout = '6s';

-- 7. rentals_past_end -----------------------------------------------------------------------------
-- As stage 8 left it (guard above), with the place of each rental its
-- as-booked place (rentals.location_id) and that place's time zone, where
-- it read its live `out` reservation's place. move_unit() takes an out
-- bike's reservation to its new place, so the keys and the grouping of
-- queue_due_messages() (end_of_rental:<order>:<place>:<end>,
-- overdue_staff and overdue_customer:<order>:<place>:<end>:<day>) named a
-- new place after a move, and the same order, end and day was queued again
-- (re-check of PR 105, finding 1; deposit follow-ups item 6). The as-booked
-- place never changes, so each message is queued once, worded and counted
-- (days_reached()) in that place's time zone; overdue_alerts() counts in the
-- same zone, so the Dashboard and the queue still agree. The product and
-- the plate are still as they are now (what is out with the customer).
--
-- The rentals that are out at p_now and whose booked end has passed: what
-- queue_due_messages() and overdue_alerts() look at. One row per rental
-- (a vehicle or a gear line; an extra goes with its vehicle and is left
-- out), from its live `out` reservation (the product and unit as they are
-- now). overdue_at is the end plus the shop's grace (§6.3, decision 21): a
-- rental is late from then. (Stage 7's today_board() and order_list() flag
-- a return late at its end itself, at once (SPEC); alerts wait for the
-- grace.)
create or replace function platform_private.rentals_past_end(
  p_now timestamptz,
  p_tenant_id uuid default null
)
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
    n.location_id,
    l.timezone
  from platform.rentals n
  join platform.orders o on o.id = n.order_id and o.tenant_id = n.tenant_id
  join platform.reservations r
    on r.tenant_id = n.tenant_id and r.rental_id = n.id and r.state = 'out'
  -- The as-booked place, never the reservation's (see above).
  join platform.locations l on l.id = n.location_id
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
