-- The platform's money: what a charge, a payment, a deposit and a close refuse.
--
-- 1. platform_private.replace_charges() (one more parameter, p_partial): a new
--     price names every live difference of the charge it replaces, else
--     charges_changed. platform.swap_rental_unit(), which checks its own set,
--     passes p_partial.
-- 2. platform_private.record_refund(), record_deposit(): an archived order
--     takes no refund and no deposit from staff (order_archived). What the
--     server reports is recorded; the order is unarchived and flagged, as
--     record_payment() does.
-- 3. platform_private.ledger_repeat(): a key is a repeat only of the same
--     amount, method and deposit; for a split refund, of the sum of its rows.
--     Anything else is key_reused.
-- 4. platform_private.record_payment(), record_deposit(): on a hold that has
--     run out, staff get hold_expired with nothing written; what the server
--     reports is recorded (after_hold in the answer) and the order's new
--     column money_after_hold_at is set. platform.order_view() gives it.
-- 5. platform.close_cash(): an opening float below what the last close left
--     needs a note (note_needed, with what was left).
-- 6. platform.canceled_orders_holding(): the canceled orders that still have
--     a deposit held or credit left. Owners and managers.
-- 7. The service role can no longer delete a row of platform.order_charges: a
--     charge is voided.
--
-- Every re-created function starts from its newest body, which the guard below
-- compares. docs/platform/money-fixes-functions.md lists what changed in each.
-- Owner, settings and rights stay as they were; the end check compares them.
--
-- Locks: no function takes a lock it did not take before (root CLAUDE.md).
-- The migration itself takes one table lock, on platform.orders, for an
-- instant and waited for at most 3 seconds: a new column with no default.
-- Written once for Supabase and Neon. Deploy order: the migration first; the
-- app reads what is new only when it is there.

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
    ('platform_private.replace_charges(uuid,uuid,jsonb,boolean,boolean)', '044004f9af5994414a76fe2b47bd38f5'),
    ('platform.swap_rental_unit(uuid,uuid,uuid,jsonb)', '85c8b88e9b7f33e15ea8a5c780be1f96'),
    ('platform_private.record_refund(uuid,jsonb,boolean)', 'dfaad2ef0812d06fe5e32b70bd6ef360'),
    ('platform_private.record_deposit(uuid,jsonb,boolean)', '4339c41333ff8bf8892b6782cc48f0d8'),
    ('platform_private.ledger_repeat(uuid,uuid,text[],jsonb)', 'f8430fd07c949dcb5474c129df2402cc'),
    ('platform_private.record_payment(uuid,jsonb,boolean,uuid)', 'd389f061162bc59803ccc54fb224e138'),
    ('platform.order_view(uuid,uuid)', '10e2f113c8137c711e63408ee3510867'),
    ('platform.close_cash(uuid,jsonb)', '6f9d273afd6bf9f379ad75544154d693')) f(name, body)
  loop
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.body then
      raise exception 'money-fixes: % is not the newest body (md5 %)', v.name, v_md5;
    end if;
  end loop;
end;
$guard$;

create temporary table money_fixes_before on commit drop as
select p.oid, p.prosecdef, p.provolatile, p.proowner, p.proacl::text as acl, p.proconfig
from pg_proc p
where p.oid = any (array[
  to_regprocedure('platform.swap_rental_unit(uuid,uuid,uuid,jsonb)'),
  to_regprocedure('platform_private.record_refund(uuid,jsonb,boolean)'),
  to_regprocedure('platform_private.record_deposit(uuid,jsonb,boolean)'),
  to_regprocedure('platform_private.ledger_repeat(uuid,uuid,text[],jsonb)'),
  to_regprocedure('platform_private.record_payment(uuid,jsonb,boolean,uuid)'),
  to_regprocedure('platform.order_view(uuid,uuid)'),
  to_regprocedure('platform.close_cash(uuid,jsonb)')]);

-- 1. A difference is stored once ----------------------------------------------------------------
-- replace_charges(): one more parameter, so it is dropped and made again.
-- p_partial: the caller (swap_rental_unit()) has checked its own full set and
-- may leave out a difference it doesn't replace.
drop function platform_private.replace_charges(uuid, uuid, jsonb, boolean, boolean);

create function platform_private.replace_charges(p_tenant_id uuid, p_order_id uuid, p_replace jsonb, p_under_row boolean, p_write boolean DEFAULT false, p_partial boolean DEFAULT false)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
        -- What staff typed themselves is no price of the booking: no edit
        -- replaces it (20270101002950). Only void_staff_charge(), or the
        -- cancel of the whole order, takes one off.
        and c.kind <> 'staff_charge'
    ) or coalesce((
      select sum(a.amount) from platform.payment_allocations a where a.charge_id = v_ids[v_i]
    ), 0) <> v_seen[v_i] then
      return 'charges_changed';
    end if;
  end loop;

  -- A charge with money keeps its place and a difference is stored beside it,
  -- which names it (snapshot.difference_of). Whoever replaces the charge again
  -- names every such live difference too. One left out means the order changed
  -- since the caller read it: read again, as for any other charge that moved.
  if not p_partial and exists (
    select 1
    from unnest(v_ids, v_seen) n(id, allocated)
    join platform.order_charges d
      on d.tenant_id = p_tenant_id and d.order_id = p_order_id
      and d.kind = 'difference' and d.status <> 'void'
      and d.snapshot -> 'difference_of' ? n.id::text
    where n.allocated <> 0
      and d.id <> all (v_ids)
      and not platform_private.is_flag_only_charge(d.kind, d.total)
      and exists (select 1 from platform.order_lines l where l.charge_id = d.id)
  ) then
    return 'charges_changed';
  end if;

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

revoke all on function
  platform_private.replace_charges(uuid, uuid, jsonb, boolean, boolean, boolean)
from public, anon, authenticated, service_role;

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
set lock_timeout = '6s'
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
  -- Issue 234 R-B: the time the app priced at (P).
  v_priced timestamptz;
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
  -- Issue 265: how many leading entries of "charges" are the pairs stored
  -- before the swap charge, and the two parts.
  v_pairs_first integer := 0;
  v_pairs jsonb;
  v_rest jsonb;
  v_closed uuid[];
  v_extras uuid[];
  v_periods integer := 0;
  v_total bigint;
  v_later uuid[];
  -- Issue 143: where the later months start, the rental and its extras, whether
  -- any later line of the rental is there, and the charges live before the
  -- writes.
  v_from timestamptz;
  v_own uuid[];
  v_has_later boolean := false;
  v_live uuid[];
  -- Issue 247: the rental's live later months (a period line of it from
  -- v_from on, still billed), and the rental's index on the order.
  v_months tstzrange[] := '{}';
  v_index integer;
  v_reason text;
  v_credit bigint;
  -- The credit line names the product the caller saw for the old bike, and
  -- a move_unit() has since taken the reservation to another (below).
  v_stale boolean := false;
  v_same boolean := false;
  -- "check_in" (the old bike) and "check_out" (the new one), check-out PR 3:
  -- null when the key is absent.
  v_in jsonb;
  v_out jsonb;
  v_row_unit uuid;
  v_busy text;
  v_current numeric;
  v_checks jsonb := '{}'::jsonb;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null or p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('unit_id', 'was_unit_id', 'at', 'repair', 'charge', 'charges', 'replace', 'same_price', 'priced_at',
        'pairs_first', 'check_in', 'check_out') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  -- The two readings, one object each, both of the one shape "check_in" has.
  if p_request ? 'check_in' then
    v_in := platform_private.check_request(p_request -> 'check_in', 'check_in') -> 0
      || jsonb_build_object('rental_id', p_rental_id);
  end if;
  if p_request ? 'check_out' then
    v_out := platform_private.check_request(p_request -> 'check_out', 'check_in') -> 0
      || jsonb_build_object('rental_id', p_rental_id);
  end if;
  -- Issue 265: "pairs_first", how many leading entries of "charges" are the
  -- same-priced months' pairs, stored before the swap charge. Absent or
  -- null: 0. Otherwise a JSON number that is a whole number from 0 to the
  -- length of "charges" (0 when "charges" is no array), read as text before
  -- it is cast; anything else is refused here, nothing written.
  if p_request ? 'pairs_first' and jsonb_typeof(p_request -> 'pairs_first') <> 'null' then
    if jsonb_typeof(p_request -> 'pairs_first') <> 'number'
      or (p_request ->> 'pairs_first') !~ '^[0-9]{1,6}$'
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_pairs_first := (p_request ->> 'pairs_first')::integer;
    if jsonb_typeof(p_request -> 'charges') is distinct from 'array' then
      if v_pairs_first > 0 then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    elsif v_pairs_first > jsonb_array_length(p_request -> 'charges') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  v_new_unit := platform_private.json_uuid(p_request, 'unit_id', 'invalid_request');
  v_was_unit := platform_private.json_uuid(p_request, 'was_unit_id', 'invalid_request');
  v_sent_at := platform_private.json_time(p_request, 'at', 'invalid_request');
  -- Issue 234 R-B: "priced_at", the time the app priced the change at
  -- (P), only beside the time recorded and equal to it: a change the app
  -- priced at P is recorded at P.
  if p_request ? 'priced_at' then
    v_priced := platform_private.json_time(p_request, 'priced_at', 'invalid_request');
    if v_priced is null or v_sent_at is null or v_priced <> v_sent_at then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  if p_request ? 'repair' and jsonb_typeof(p_request -> 'repair') not in ('boolean', 'null') then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_repair := coalesce((p_request ->> 'repair')::boolean, false);
  v_charge := p_request -> 'charge';
  -- A swap to a bike of the same price only changes the vehicle (Mark, 4
  -- Dec 2026, decision 3): "same_price": true, and no charge, no later
  -- periods, nothing replaced. Every charge stays exactly as it is. Whether
  -- the prices are the same is the caller's (the price-trust limit, §14).
  if p_request ? 'same_price' and p_request -> 'same_price' is distinct from 'true'::jsonb then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_same := p_request ? 'same_price';
  if v_new_unit is null or v_was_unit is null
    or (v_same and (p_request ? 'charge' or p_request ? 'charges' or p_request ? 'replace'))
    or (not v_same and jsonb_typeof(v_charge) is distinct from 'object')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_new_unit = v_was_unit then
    return jsonb_build_object('ok', false, 'reason', 'same_unit');
  end if;
  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
  if not v_same then
  -- The rental and its extras (issue 247): read before any lock, read again
  -- under the order's row. Their staff price changes in force, from every
  -- charge, are the rules the dry runs and the writes below all read
  -- (issue 247 item 2: a re-price beside a paid month has taken the change
  -- back on the paid charges and written it again on its difference).
  select coalesce(array_agg(n.id order by n.id), '{}') || p_rental_id into v_own
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.parent_rental_id = p_rental_id;
  perform platform_private.set_price_change_rules(
    p_tenant_id, p_order_id, v_own, null, '{}');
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
  -- The later periods re-issued for the new bike (Mark, 1 Dec 2026): the
  -- list they replace in the shape replace_charges() takes; each new period
  -- charge due at its period's start. The charges themselves are checked by
  -- store_charges() with every lock held (below, beside the clock).
  perform platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', false);
  -- The later months' charges read as charges before anything reads into
  -- them (Fable review of PR 275): absent, null or an array of objects, and
  -- each period charge's lines an array of objects. Anything else is
  -- refused invalid_charge, nothing written; store_charges() checks the
  -- rest with every lock held. Each step is guarded by CASE, so nothing is
  -- extracted from a value of the wrong type, whatever order the planner
  -- takes; a line's period_start is read by json_time() below, which
  -- refuses one that is not a time invalid_charge.
  if (p_request ? 'charges'
      and jsonb_typeof(p_request -> 'charges') not in ('array', 'null'))
    or exists (
      select 1
      from jsonb_array_elements(case when jsonb_typeof(p_request -> 'charges') = 'array'
        then p_request -> 'charges' else '[]'::jsonb end) c
      where case
        when jsonb_typeof(c.value) <> 'object' then true
        when c.value ->> 'kind' is distinct from 'period' then false
        when jsonb_typeof(c.value -> 'lines') is distinct from 'array' then true
        else exists (
          select 1
          from jsonb_array_elements(case when jsonb_typeof(c.value -> 'lines') = 'array'
            then c.value -> 'lines' else '[]'::jsonb end) e
          where jsonb_typeof(e.value) <> 'object')
      end)
  then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_request -> 'charges', '[]'::jsonb)) c
    where c.value ->> 'kind' = 'period' and (
      platform_private.json_time(c.value, 'due_at', 'invalid_charge') is null
      or platform_private.json_time(c.value, 'due_at', 'invalid_charge') is distinct from (
        select min(platform_private.json_time(e.value, 'period_start', 'invalid_charge'))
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
  -- Issue 234 R-B: a price worked out more than 30 minutes before now
  -- (the database's clock, every lock held) is not taken: stale_price,
  -- nothing written. The app checks the same by its own clock first.
  if v_priced is not null and v_now - v_priced > interval '30 minutes' then
    return jsonb_build_object('ok', false, 'reason', 'stale_price');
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
  -- period holds the swap time, on a charge that is not void, and not taken
  -- back by a later call's credit (issue 138: line_taken_back(), the rule
  -- the app's billedLines() applies; a re-price beside a paid charge leaves
  -- the paid charge's line open beside the line written in its place). The
  -- swap's new period line runs to its end; its credit line names the old
  -- bike.
  select l.id, l.period_end, l.product_id into v_period
  from platform.order_lines l
  join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
  where l.rental_id = p_rental_id and l.kind = 'period' and l.closed_at is null
    and l.period_start <= v_at and l.period_end > v_at
    and not platform_private.line_taken_back(l.id)
  order by l.period_start desc, l.id
  limit 1;
  if not v_same then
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
        -- of stage 6's race; deposit follow-ups item 5). Stale when the
        -- unit was on the named product at some moment since the charge
        -- was priced: an update of the unit audited since then (units_audit
        -- audits every unit update) whose before-image names that product.
        -- The unit is on another product now, so that update, or one after
        -- it, moved it off the named product inside the window, however
        -- many moves followed (M3: A to B to C, priced as A). (No "product
        -- changed" filter is needed: an update that left the product as it
        -- was is followed, inside the window, by the move off it.) A
        -- product the unit left before the window is the caller's mistake
        -- (M4), as is one it never held. The window starts two minutes
        -- before priced_at: a move that committed between the caller's read
        -- and its pricing is audited at its own transaction's start (now()),
        -- which may come a moment before priced_at; the app's clock and the
        -- database's agree well inside that. priced_at is the caller's: one
        -- sent far back only turns an invalid_charge into a try_again, with
        -- nothing written either way.
        if exists (
          select 1
          from platform.audit_events a
          where a.tenant_id = p_tenant_id and a.entity = 'units'
            and a.entity_id = v_new_unit::text and a.action = 'update'
            and a.at >= platform_private.json_time(v_charge, 'priced_at', 'invalid_charge')
              - interval '2 minutes'
            and (a.before ->> 'product_id')::uuid
              = platform_private.json_uuid(v_line, 'product_id', 'invalid_charge'))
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
  -- The change in force, read again under the order's row (review of PR
  -- 110, L1): a call that landed after the rules were read may have
  -- dropped or replaced it. Nothing is written yet.
  if not v_same and (
    platform_private.price_change_rules_moved(
      p_tenant_id, p_order_id, v_own, null, '{}')
    or v_own is distinct from (
      select coalesce(array_agg(n.id order by n.id), '{}') || p_rental_id
      from platform.rentals n
      where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.parent_rental_id = p_rental_id))
  then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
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
        and not platform_private.line_taken_back(l.id)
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
  if not v_same then
  -- A long rental's later months, not yet started, are re-issued for the
  -- new bike (Mark, 1 Dec 2026), by line, not by charge (issue 143; Mark,
  -- 15 Dec 2026, approach C). "replace" keeps its meaning for every edit:
  -- a charge there with no money is voided, one with money stays with a
  -- difference beside it. The call names, each as the caller saw it, every
  -- charge that is not void and holds a line of this rental (any kind,
  -- closed or not, taken back or not) starting at or after the end of the
  -- period the swap falls in: one with money; one with no money only when
  -- every line it has is a later line of the rental or its extras (it bills
  -- nothing else, so voiding it drops nothing else). A charge with no money
  -- that also bills the current month, another vehicle or another rental's
  -- extras (a re-price's merged difference) stays out of it and keeps its
  -- lines; the new charges ("charges") take back each later month's lines
  -- of the rental on every charge that stays and bill the new bike's
  -- (laterMonthsOf() in @mango/booking). Checked under the order's row:
  -- charges_changed when the order's charges are not what the caller priced
  -- from; and, once written, that each later month bills the new lines and
  -- nothing else (below).
  v_from := coalesce(v_period.period_end, v_rental.ends_at);
  -- The live later months (issue 247): the rental's period lines from v_from
  -- on that are still billed (open, on a charge that is not void, not taken
  -- back), the months the app reads from billedLines(). A later line of the
  -- rental or its extras in none of them is dead (dates shortened or moved
  -- earlier before pickup): left as it is, and it must come to 0 (below).
  select coalesce(array_agg(tstzrange(l.period_start, l.period_end, '[)') order by l.period_start, l.id), '{}')
  into v_months
  from platform.order_lines l
  join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
  where c.tenant_id = p_tenant_id and c.order_id = p_order_id
    and l.rental_id = p_rental_id and l.kind = 'period' and l.closed_at is null
    and l.period_start >= v_from
    and not platform_private.line_taken_back(l.id);
  v_has_later := cardinality(v_months) > 0;
  -- The set, by the lines of the rental and its extras in a live month:
  -- a charge with money; or with no money when every line it has is one.
  select coalesce(array_agg(distinct c.id order by c.id), '{}') into v_later
  from platform.order_charges c
  join platform.order_lines l on l.charge_id = c.id
  where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status <> 'void'
    and l.rental_id = any (v_own) and l.period_start <@ any (v_months)
    and (
      coalesce((
        select sum(a.amount) from platform.payment_allocations a where a.charge_id = c.id
      ), 0) <> 0
      or not exists (
        select 1 from platform.order_lines x
        where x.charge_id = c.id
          and not coalesce(x.rental_id = any (v_own) and x.period_start <@ any (v_months), false)
      )
    );
  if v_later is distinct from (
    select coalesce(array_agg(distinct (e.value ->> 'charge_id')::uuid order by (e.value ->> 'charge_id')::uuid), '{}')
    from jsonb_array_elements(coalesce(p_request -> 'replace', '[]'::jsonb)) e
  ) then
    return jsonb_build_object('ok', false, 'reason', 'charges_changed');
  end if;
  -- New charges come exactly when there are later lines to re-issue.
  if v_has_later
    and jsonb_array_length(coalesce(p_request -> 'charges', '[]'::jsonb)) = 0
  then
    return jsonb_build_object('ok', false, 'reason', 'later_periods_needed');
  end if;
  -- Nothing to re-issue, nothing to charge: "charges" come only with the
  -- later periods they replace (re-check of PR 102).
  if not v_has_later
    and jsonb_array_length(coalesce(p_request -> 'charges', '[]'::jsonb)) > 0
  then
    return jsonb_build_object('ok', false, 'reason', 'no_later_periods');
  end if;
  -- Every live month is billed for the new bike: a period line of the
  -- rental starting at its start (issue 247 item 3). Since issue 265 a month
  -- that prices the same sends one too, the new bike's period charge beside
  -- a difference taking back the old lines; a request that sends none for a
  -- month is answered later_periods_needed, nothing written. A line that
  -- does not read as a time or a whole number is refused invalid_charge
  -- here.
  v_index := array_position(platform_private.order_rental_ids(p_tenant_id, p_order_id), p_rental_id) - 1;
  if exists (
    select 1 from unnest(v_months) m(r)
    where not exists (
      select 1
      from jsonb_array_elements(coalesce(p_request -> 'charges', '[]'::jsonb)) c,
        jsonb_array_elements(c.value -> 'lines') e
      where e.value ->> 'kind' = 'period'
        and platform_private.json_whole(e.value, 'rental', 'invalid_charge') = v_index
        and platform_private.json_time(e.value, 'period_start', 'invalid_charge') = lower(m.r))
  ) then
    return jsonb_build_object('ok', false, 'reason', 'later_periods_needed');
  end if;
  -- p_partial: the set was checked above; a difference that also bills
  -- something else is left out of it on purpose.
  v_reason := platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', true,
    p_partial => true);
  if v_reason is not null then
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;

  end if;

  -- The unit rows, one pass in id order, each once: the old bike's for no
  -- key update without waiting when it goes into repair (§4.3; unit_busy),
  -- and so either bike's when it gets a reading (check-out PR 3;
  -- try_again); else key share.
  begin
    for v_row_unit in select u from unnest(array[v_was_unit, v_new_unit]) u order by u loop
      v_busy := 'unit_busy';
      if v_repair and v_row_unit = v_was_unit then
        perform 1 from platform.units u where u.id = v_row_unit for no key update nowait;
      elsif (case when v_row_unit = v_was_unit then v_in else v_out end) ? 'odometer_km' then
        v_busy := 'try_again';
        perform 1 from platform.units u where u.id = v_row_unit for no key update nowait;
      else
        perform 1 from platform.units u where u.id = v_row_unit for key share;
      end if;
    end loop;
  exception
    when lock_not_available then
      return jsonb_build_object('ok', false, 'reason', v_busy);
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

  -- The readings (check-out PR 3), after every refusal of the swap's own:
  -- the shop's distance unit changed under an open page; then a reading
  -- below its vehicle's, asked by the writer's own rule, the old bike's
  -- first. "check" says which of the two.
  if exists (
    select 1 from platform.tenants t
    where t.id = p_tenant_id
      and (v_in ->> 'odometer_unit' <> t.distance_unit
        or v_out ->> 'odometer_unit' <> t.distance_unit))
  then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  v_current := platform_private.lower_reading(v_was_unit, v_in, v_at);
  if v_current is not null then
    return jsonb_build_object(
      'ok', false, 'reason', 'lower_reading', 'check', 'check_in', 'rental_id', p_rental_id,
      'unit_id', v_was_unit, 'current', v_current);
  end if;
  v_current := platform_private.lower_reading(v_new_unit, v_out, v_at);
  if v_current is not null then
    return jsonb_build_object(
      'ok', false, 'reason', 'lower_reading', 'check', 'check_out', 'rental_id', p_rental_id,
      'unit_id', v_new_unit, 'current', v_current);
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
    -- Issue 253 (f): the clock read again with every lock held, nothing
    -- written yet. A call that waited for its locks may have passed the 30
    -- minutes since P, or the rental's end, meanwhile (the checks before the
    -- locks keep the refusals' order; these are the ones that hold).
    v_now := clock_timestamp();
    if v_priced is not null and v_now - v_priced > interval '30 minutes' then
      return jsonb_build_object('ok', false, 'reason', 'stale_price');
    end if;
    if v_rental.ends_at <= v_now then
      return jsonb_build_object('ok', false, 'reason', 'rental_overdue');
    end if;
    -- The later months' charges checked, nothing written, with every lock
    -- held (issue 247; the writers of order_charges take the order's row
    -- first). Under the rules set before the locks and read again under the
    -- order's row, which the writes read too: the swap charge re-prices the
    -- rental's current period, and its change (on its charges that are not
    -- void) is carried onto the new bike's period line, the same percentage
    -- off (Mark, 4 Dec 2026, decision 4); an extra's own change onto its
    -- lines. invalid_charge is raised; a refusal it raises as P0001 (say
    -- price_change_not_allowed) is answered by the handler below. Either
    -- way nothing is written.
    if not v_same then
      perform platform_private.store_charges(
        p_tenant_id, p_order_id, v_currency, p_request -> 'charges',
        platform_private.order_rental_ids(p_tenant_id, p_order_id), 200, false,
        array['period', 'difference']);
    end if;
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

    -- What each vehicle showed (check-out PR 3): the old one coming back,
    -- the new one going out.
    v_in := platform_private.write_checks(
      p_tenant_id, p_order_id, array[v_old.id],
      case when v_in is not null then jsonb_build_array(v_in) end, 'in', 'swap', v_at);
    v_out := platform_private.write_checks(
      p_tenant_id, p_order_id, array[v_new_res],
      case when v_out is not null then jsonb_build_array(v_out) end, 'out', 'swap', v_at);
    if p_request ? 'check_in' then
      v_checks := v_checks || jsonb_build_object('check_in', v_in);
    end if;
    if p_request ? 'check_out' then
      v_checks := v_checks || jsonb_build_object('check_out', v_out);
    end if;

    if not v_same then
    -- The later periods with no money go first (re-check of PR 102): a
    -- charge's credit is applied as soon as it is stored, oldest due first,
    -- and must never land on a charge about to be replaced. Checked
    -- again as it writes; any refusal is raised, so the whole swap is undone.
    -- The charges live before any write (issue 143): what each later month
    -- billed, against which the new lines are checked below.
    select coalesce(array_agg(c.id), '{}') into v_live
    from platform.order_charges c
    where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status <> 'void';
    v_reason := platform_private.replace_charges(
      p_tenant_id, p_order_id, p_request -> 'replace', true, true, p_partial => true);
    if v_reason is not null then
      raise exception '%', v_reason using errcode = 'P0001';
    end if;
    -- The later months, in two parts (issue 265): the same-priced months'
    -- pairs ("pairs_first" of them, first in "charges") before the swap
    -- charge, every other charge after it. A pair's take-back is a credit,
    -- applied as it is stored to the oldest open charge: stored after the
    -- swap charge, it paid the swap charge (due at once) and left the
    -- month's period charge owed at the month's start; stored first, it
    -- pays its own month. Every other charge is stored after the swap
    -- charge, as before, so a cheaper month's credit pays the swap charge.
    -- With no pairs, "charges" is stored whole after the swap charge, as
    -- before.
    if v_pairs_first > 0 then
      select coalesce(jsonb_agg(c.value order by c.i), '[]'::jsonb) into v_pairs
      from jsonb_array_elements(p_request -> 'charges') with ordinality c(value, i)
      where c.i <= v_pairs_first;
      select coalesce(jsonb_agg(c.value order by c.i), '[]'::jsonb) into v_rest
      from jsonb_array_elements(p_request -> 'charges') with ordinality c(value, i)
      where c.i > v_pairs_first;
      perform platform_private.store_charges(
        p_tenant_id, p_order_id, v_currency, v_pairs,
        platform_private.order_rental_ids(p_tenant_id, p_order_id),
        cardinality(platform_private.order_rental_ids(p_tenant_id, p_order_id)), true,
        array['period', 'difference']);
    else
      v_rest := p_request -> 'charges';
    end if;
    -- The swap charge: the one charge new since v_before, looked up before
    -- the rest are stored.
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
    -- The rest of the later months: the new bike's charges (and the
    -- differences beside what stays) stored after the swap charge, as
    -- before; the old bike's later lines on the charges that stay are closed
    -- at the swap (issue 143: a later line only, on any charge live before
    -- the call, so a line of an earlier month is left as it was).
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, v_rest,
      platform_private.order_rental_ids(p_tenant_id, p_order_id),
      cardinality(platform_private.order_rental_ids(p_tenant_id, p_order_id)), true,
      array['period', 'difference']);
    update platform.order_lines l set closed_at = v_at
    from platform.order_charges c
    where c.id = l.charge_id and c.status <> 'void' and c.id = any (v_live)
      and l.rental_id = p_rental_id and l.kind = 'period' and l.closed_at is null
      and l.period_start <@ any (v_months);
    -- Nothing billed twice, nothing dropped (issue 143; issue 247): every
    -- live later month has a new period line of the rental from this call;
    -- and for the rental and each of its extras, at each period start from
    -- v_from on, the lines on charges that are not void, less the lines this
    -- call bills (its new charges' period and extra lines), come to 0: each
    -- old line taken back exactly, and a dead month left at 0. Otherwise the
    -- caller priced from other charges (an app that leaves an extra's line
    -- out, say), and the whole swap is undone.
    if exists (
      select 1 from unnest(v_months) m(r)
      where not exists (
        select 1
        from platform.order_lines n
        join platform.order_charges d on d.id = n.charge_id and d.status <> 'void'
        where d.tenant_id = p_tenant_id and d.order_id = p_order_id and d.id <> all (v_live)
          and n.rental_id = p_rental_id and n.kind = 'period'
          and n.period_start = lower(m.r))
    ) or exists (
      select 1
      from platform.order_lines l
      join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id
        and l.rental_id = any (v_own) and l.period_start >= v_from
        and not (c.id <> all (v_live) and l.kind in ('period', 'extra'))
      group by l.rental_id, l.period_start
      having sum(l.amount) <> 0
    ) then
      raise exception 'charges_changed' using errcode = 'P0001';
    end if;

    end if;

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'swap', null,
      jsonb_build_object(
        'rental_id', p_rental_id, 'at', v_at, 'from_unit_id', v_was_unit, 'to_unit_id', v_new_unit,
        'from_reservation_id', v_old.id, 'to_reservation_id', v_new_res, 'repair', v_repair,
        'option', v_option, 'leftover', v_leftover, 'charge_id', v_charge_id,
        'total', (v_charge ->> 'total'), 'closed_line_ids', to_jsonb(coalesce(v_closed, '{}')),
        'same_price', v_same) || v_checks);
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

-- 2. An archived order takes no refund and no deposit from staff ---------------------------------
create or replace function platform_private.record_refund(p_tenant_id uuid, p_refund jsonb, p_staff boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_order_id uuid;
  v_amount bigint;
  v_method text;
  v_received timestamptz;
  v_source text;
  v_payment_id uuid;
  v_charge_id uuid;
  v_owed_again bigint;
  v_key uuid;
  v_currency text;
  v_status text;
  v_repeat uuid;
  v_pay record;
  -- The one payment of a named or picked refund; null when none is.
  v_pay_id uuid;
  v_picked boolean := false;
  v_split boolean := false;
  v_named boolean;
  v_single boolean;
  v_credit_charges bigint;
  v_left bigint;
  v_take bigint;
  v_need bigint;
  v_x bigint;
  v_owed bigint := 0;
  v_stuck bigint := 0;
  v_groups jsonb;
  v_fit jsonb;
  v_group record;
  v_payers uuid[];
  v_pass integer;
  -- Staff named a payment: each payment judged as if it were the one named.
  v_j integer;
  v_sim_inv jsonb;
  v_sim_left bigint;
  v_fits boolean;
  v_pays boolean;
  v_named_fits boolean := true;
  v_named_pays boolean := true;
  v_best uuid;
  v_best_pays boolean := false;
  v_vat_left jsonb;
  v_i integer;
  -- The order's payments, latest first: what a row may still take of each
  -- (v_room), its unplaced money not yet taken (v_free) and what its
  -- invoice has left, rate by rate (v_inv).
  v_pids uuid[] := '{}';
  v_room bigint[] := '{}';
  v_free bigint[] := '{}';
  v_inv jsonb[] := '{}';
  -- The payments whose allocations step 3 takes, by their place above.
  v_from integer[] := '{}';
  -- One element per refund row: { payment_id, amount, parts, plan, look }.
  v_rows jsonb := '[]'::jsonb;
  v_row record;
  v_id uuid;
  v_ids uuid[] := '{}';
begin
  perform platform_private.ledger_request(p_refund, array['payment_id', 'charge_id', 'owed_again']);
  v_order_id := platform_private.json_uuid(p_refund, 'order_id', 'invalid_request');
  v_amount := platform_private.json_whole(p_refund, 'amount', 'invalid_request');
  v_method := p_refund ->> 'method';
  v_received := platform_private.json_time(p_refund, 'received_at', 'invalid_request');
  v_source := case when p_staff then 'staff' else p_refund ->> 'source' end;
  v_payment_id := platform_private.json_uuid(p_refund, 'payment_id', 'invalid_request');
  v_charge_id := platform_private.json_uuid(p_refund, 'charge_id', 'invalid_request');
  v_owed_again := platform_private.json_whole(p_refund, 'owed_again', 'invalid_request');
  v_key := platform_private.json_uuid(p_refund, 'idempotency_key', 'invalid_request');
  if v_order_id is null or v_amount is null or v_amount < 1 or v_method is null
    or v_source is null or (not p_staff and v_source = 'staff')
    or (v_received is null and not p_staff)
    or (v_payment_id is null and v_method in ('card', 'promptpay'))
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_received := coalesce(v_received, clock_timestamp());

  select o.currency, o.status into v_currency, v_status
  from platform.orders o
  where o.id = v_order_id and o.tenant_id = p_tenant_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  v_repeat := platform_private.ledger_repeat(p_tenant_id, v_order_id, array['refund'], p_refund);
  if v_repeat is not null then
    -- The first call's other rows, by the keys it gave them.
    v_ids := array[v_repeat];
    if v_key is not null then
      v_ids := v_ids || array(
        select p.id
        from generate_series(2, 1 + (
          select count(*)::integer from platform.payments x
          where x.tenant_id = p_tenant_id and x.order_id = v_order_id and x.kind = 'payment'
        )) g(n)
        join platform.payments p
          on p.tenant_id = p_tenant_id
          and p.idempotency_key = md5(v_key::text || ':' || g.n::text)::uuid
          and p.order_id = v_order_id and p.kind = 'refund'
        order by g.n);
    end if;
  else
    -- An archived order is closed for staff; what the server reports is
    -- recorded, and the order is unarchived and flagged (below, once
    -- nothing refuses the refund any more).
    if v_status = 'archived' and p_staff then
      return jsonb_build_object('ok', false, 'reason', 'order_archived');
    end if;
    perform platform_private.apply_order_credit(p_tenant_id, v_order_id);

    -- The order's payments, latest first.
    for v_row in
      select m.payment_id, m.amount - m.out_amount as left_of, m.free
      from platform_private.payment_money(p_tenant_id, v_order_id) m
      where m.kind = 'payment'
      order by m.received_at desc, m.created_at desc, m.payment_id
    loop
      v_pids := array_append(v_pids, v_row.payment_id);
      v_room := array_append(v_room, greatest(v_row.left_of, 0));
      v_free := array_append(v_free, greatest(v_row.free, 0));
      v_inv := array_append(v_inv, platform_private.payment_invoice_left(v_row.payment_id));
    end loop;

    -- The payment: the one named, else one with that much unplaced (oldest
    -- first), else the latest with that much left.
    v_named := v_payment_id is not null;
    v_single := v_named or (p_refund ->> 'provider') is not null;
    if v_named then
      select m.payment_id, m.amount - m.out_amount as left_of, m.free into v_pay
      from platform_private.payment_money(p_tenant_id, v_order_id) m
      where m.payment_id = v_payment_id and m.kind = 'payment';
      if not found then
        return jsonb_build_object('ok', false, 'reason', 'invalid_payment');
      end if;
      v_picked := true;
    else
      select m.payment_id, m.amount - m.out_amount as left_of, m.free into v_pay
      from platform_private.payment_money(p_tenant_id, v_order_id) m
      where m.kind = 'payment' and m.amount - m.out_amount >= v_amount
      order by (m.free >= v_amount) desc,
        case when m.free >= v_amount then m.received_at end,
        m.received_at desc, m.created_at desc, m.payment_id
      limit 1;
      v_picked := found;
      -- Split (issue 131): no provider reference, and either no payment
      -- has that much left or the pick's plan would reach its allocations
      -- while another payment holds credit.
      if (p_refund ->> 'provider') is null then
        if not v_picked then
          v_split := true;
        else
          select coalesce(sum(-m.open), 0)::bigint into v_credit_charges
          from platform_private.order_charge_money(p_tenant_id, v_order_id) m
          where m.status <> 'void' and m.total < 0 and m.open < 0;
          v_split := v_amount - least(v_amount, greatest(v_pay.free, 0)) - v_credit_charges > 0
            and exists (
              select 1 from platform_private.payment_money(p_tenant_id, v_order_id) m
              where m.payment_id <> v_pay.payment_id and m.free > 0
            );
        end if;
      end if;
      if not v_picked and not v_split then
        return jsonb_build_object('ok', false, 'reason', 'refund_exceeds_payment');
      end if;
    end if;
    if v_picked then
      v_pay_id := v_pay.payment_id;
    end if;
    if v_picked and not v_split and v_amount > v_pay.left_of then
      return jsonb_build_object(
        'ok', false, 'reason', 'refund_exceeds_payment', 'left', v_pay.left_of);
    end if;

    -- Staff named a payment (the header, 4). Each payment that has the
    -- whole amount left is judged as if it were the one named, the named
    -- one first: its unplaced money, then the credit charges, oldest first.
    -- It fits when its invoice has every rate of every credit charge it
    -- would take; it pays when it paid each of those charges that names
    -- what it credits. Refused only when another payment fits and the named
    -- one does not, or fits without having paid while the other paid.
    if p_staff and v_named then
      for v_j in
        select g.j from generate_subscripts(v_pids, 1) g(j)
        where v_pids[g.j] = v_pay_id or v_room[g.j] >= v_amount
        order by (v_pids[g.j] = v_pay_id) desc, g.j
      loop
        v_sim_inv := v_inv[v_j];
        v_sim_left := v_amount;
        v_fits := true;
        v_pays := true;
        v_take := least(v_sim_left, v_free[v_j], v_room[v_j]);
        if v_take > 0 then
          v_fit := platform_private.refund_fit(
            v_sim_inv, platform_private.take_free_parts(v_pids[v_j], v_take));
          v_sim_inv := v_fit -> 'left';
          v_sim_left := v_sim_left - v_take;
        end if;
        for v_row in
          select m.charge_id, -m.open as credit
          from platform_private.order_charge_money(p_tenant_id, v_order_id) m
          where m.status <> 'void' and m.total < 0 and m.open < 0
          order by m.created_at, m.charge_id
        loop
          exit when v_sim_left = 0;
          v_take := least(v_sim_left, v_row.credit);
          v_payers := array(
            select platform_private.refund_credit_payers(p_tenant_id, v_order_id, v_row.charge_id));
          if cardinality(v_payers) > 0 and v_pids[v_j] <> all (v_payers) then
            v_pays := false;
          end if;
          for v_group in
            select (e.value ->> 'rate_bp')::integer as rate_bp,
              -((e.value ->> 'gross')::bigint) as gross
            from jsonb_array_elements(platform_private.charge_split(v_row.charge_id, -v_take))
              with ordinality e(value, ord)
            order by e.ord
          loop
            if platform_private.refund_rate_left(v_sim_inv, v_group.rate_bp) < v_group.gross then
              v_fits := false;
            end if;
            v_sim_inv := platform_private.refund_fit(
              v_sim_inv,
              jsonb_build_array(jsonb_build_object(
                'rate_bp', v_group.rate_bp, 'gross', v_group.gross::text))) -> 'left';
          end loop;
          v_sim_left := v_sim_left - v_take;
        end loop;
        if v_pids[v_j] = v_pay_id then
          v_named_fits := v_fits;
          v_named_pays := v_pays;
          -- Nothing can be better than the one named.
          exit when v_fits and v_pays;
        elsif v_fits and (v_best is null or (v_pays and not v_best_pays)) then
          v_best := v_pids[v_j];
          v_best_pays := v_pays;
        end if;
      end loop;
      if v_best is not null
        and (not v_named_fits or (not v_named_pays and v_best_pays))
      then
        return jsonb_build_object(
          'ok', false, 'reason', 'refund_other_payment', 'payment_id', v_best);
      end if;
    end if;

    -- 1. Unplaced money: the payment's, or (split) every payment's, oldest
    --    first. Never more than is left of the payment it sits on.
    v_left := v_amount;
    if v_split then
      for v_row in
        select m.payment_id, m.free
        from platform_private.payment_money(p_tenant_id, v_order_id) m
        where m.kind = 'payment' and m.free > 0
        order by m.received_at, m.created_at, m.payment_id
      loop
        exit when v_left = 0;
        v_i := array_position(v_pids, v_row.payment_id);
        v_take := least(v_left, v_free[v_i], v_room[v_i]);
        continue when v_take < 1;
        v_fit := platform_private.refund_fit(
          v_inv[v_i], platform_private.take_free_parts(v_pids[v_i], v_take));
        v_inv[v_i] := v_fit -> 'left';
        v_room[v_i] := v_room[v_i] - v_take;
        v_free[v_i] := v_free[v_i] - v_take;
        v_rows := platform_private.refund_row_add(
          v_rows, v_pids[v_i], v_take, v_fit -> 'parts', '[]'::jsonb,
          (v_fit ->> 'look')::boolean);
        v_left := v_left - v_take;
      end loop;
    else
      v_i := array_position(v_pids, v_pay_id);
      v_take := least(v_left, v_free[v_i], v_room[v_i]);
      if v_take > 0 then
        v_fit := platform_private.refund_fit(
          v_inv[v_i], platform_private.take_free_parts(v_pids[v_i], v_take));
        v_inv[v_i] := v_fit -> 'left';
        v_room[v_i] := v_room[v_i] - v_take;
        v_free[v_i] := v_free[v_i] - v_take;
        v_rows := platform_private.refund_row_add(
          v_rows, v_pids[v_i], v_take, v_fit -> 'parts', '[]'::jsonb,
          (v_fit ->> 'look')::boolean);
        v_left := v_left - v_take;
      end if;
    end if;

    -- 2. The order's credit charges, oldest first: each rate group of the
    --    credit on the payments the rule gives it (the header).
    if v_left > 0 then
      for v_row in
        select m.charge_id, -m.open as credit
        from platform_private.order_charge_money(p_tenant_id, v_order_id) m
        where m.status <> 'void' and m.total < 0 and m.open < 0
        order by m.created_at, m.charge_id
      loop
        exit when v_left = 0;
        v_take := least(v_left, v_row.credit);
        v_groups := platform_private.charge_split(v_row.charge_id, -v_take);
        v_payers := array(
          select platform_private.refund_credit_payers(p_tenant_id, v_order_id, v_row.charge_id));
        for v_group in
          select (e.value ->> 'rate_bp')::integer as rate_bp,
            -((e.value ->> 'gross')::bigint) as gross
          from jsonb_array_elements(v_groups) with ordinality e(value, ord)
          order by e.ord
        loop
          v_need := v_group.gross;
          if v_single then
            -- One row, on the payment named (or, with a provider's
            -- reference, picked): where its invoice lacks the rate, by the
            -- end of the rule (refund_fit()), and marked.
            v_i := array_position(v_pids, v_pay_id);
            v_fit := platform_private.refund_fit(
              v_inv[v_i],
              jsonb_build_array(jsonb_build_object(
                'rate_bp', v_group.rate_bp, 'gross', v_need::text)));
            v_inv[v_i] := v_fit -> 'left';
            v_room[v_i] := v_room[v_i] - v_need;
            v_rows := platform_private.refund_row_add(
              v_rows, v_pids[v_i], v_need, v_fit -> 'parts',
              jsonb_build_array(jsonb_build_object(
                'charge_id', v_row.charge_id, 'amount', -v_need,
                'groups', jsonb_build_array(jsonb_build_object(
                  'rate_bp', v_group.rate_bp, 'gross', (-v_need)::text)))),
              (v_fit ->> 'look')::boolean);
            v_need := 0;
          else
            -- Pass 1: a payment that paid the credited charge and has the
            -- whole amount of the rate; 2: each of them for what it has;
            -- 3 and 4: the same over the other payments; 5: the end of the
            -- rule, whatever is left of a payment, its VAT its invoice's.
            for v_pass in 1..5 loop
              exit when v_need = 0;
              for v_i in
                select g.j from generate_subscripts(v_pids, 1) g(j)
                where case
                    when v_pass in (1, 2) then v_pids[g.j] = any (v_payers)
                    when v_pass in (3, 4) then v_pids[g.j] <> all (v_payers)
                    else true
                  end
                order by (v_pids[g.j] = any (v_payers)) desc, g.j
              loop
                exit when v_need = 0;
                v_x := least(
                  platform_private.refund_rate_left(v_inv[v_i], v_group.rate_bp), v_room[v_i]);
                v_x := case
                  when v_pass in (1, 3) then case when v_x >= v_need then v_need else 0 end
                  when v_pass in (2, 4) then least(v_need, greatest(v_x, 0))
                  else least(v_need, v_room[v_i])
                end;
                continue when v_x < 1;
                v_fit := platform_private.refund_fit(
                  v_inv[v_i],
                  jsonb_build_array(jsonb_build_object(
                    'rate_bp', v_group.rate_bp, 'gross', v_x::text)));
                v_inv[v_i] := v_fit -> 'left';
                v_room[v_i] := v_room[v_i] - v_x;
                v_rows := platform_private.refund_row_add(
                  v_rows, v_pids[v_i], v_x, v_fit -> 'parts',
                  jsonb_build_array(jsonb_build_object(
                    'charge_id', v_row.charge_id, 'amount', -v_x,
                    'groups', jsonb_build_array(jsonb_build_object(
                      'rate_bp', v_group.rate_bp, 'gross', (-v_x)::text)))),
                  (v_fit ->> 'look')::boolean);
                v_need := v_need - v_x;
              end loop;
            end loop;
            if v_need > 0 then
              -- Nothing is left of any payment.
              return jsonb_build_object('ok', false, 'reason', 'refund_exceeds_payment');
            end if;
          end if;
        end loop;
        v_left := v_left - v_take;
      end loop;
    end if;

    -- 3. One payment's own allocations: what the refund takes off paid
    --    charges (owed again).
    if v_left > 0 then
      -- Credit no row above took and a refund could take: on a withholding
      -- (no refund takes it), or unplaced on another payment that has
      -- something left.
      if exists (
        select 1 from platform_private.payment_money(p_tenant_id, v_order_id) m
        where m.kind <> 'payment' and m.free > 0
      ) or exists (
        select 1 from generate_subscripts(v_pids, 1) g(j)
        where v_free[g.j] > 0 and v_room[g.j] > 0
      ) then
        return jsonb_build_object('ok', false, 'reason', 'refund_credit_first');
      end if;
      -- Unplaced money that can't leave through its own payment (nothing
      -- is left of it): it pays what this step opens straight back.
      select coalesce(sum(f.free), 0)::bigint into v_stuck from unnest(v_free) f(free);
      -- The payment: the one named or picked; else the latest with that
      -- much left; else, for what the stuck money pays back, each payment,
      -- latest first.
      if v_pay_id is not null and v_room[array_position(v_pids, v_pay_id)] >= v_left then
        v_from := array[array_position(v_pids, v_pay_id)];
      else
        select g.j into v_i from generate_subscripts(v_pids, 1) g(j)
        where v_room[g.j] >= v_left
        order by g.j
        limit 1;
        if found then
          v_from := array[v_i];
        elsif v_left <= v_stuck then
          v_from := array(
            select g.j from generate_subscripts(v_pids, 1) g(j)
            where v_room[g.j] > 0 order by g.j);
        else
          return jsonb_build_object('ok', false, 'reason', 'refund_exceeds_payment');
        end if;
      end if;
      if v_charge_id is not null and cardinality(v_from) = 1 and not exists (
        select 1
        from platform.payment_allocations a
        join platform.payments f on f.id = a.payment_id
        where a.charge_id = v_charge_id and a.tenant_id = p_tenant_id and a.order_id = v_order_id
          and (f.id = v_pids[v_from[1]]
            or (f.kind in ('refund', 'credit_write_off') and f.refunds_payment_id = v_pids[v_from[1]])
            or (f.kind = 'chargeback' and f.reverses_payment_id = v_pids[v_from[1]]))
        having sum(a.amount) > 0
      ) then
        return jsonb_build_object('ok', false, 'reason', 'invalid_charge');
      end if;
      foreach v_i in array v_from loop
        exit when v_left = 0;
        v_need := least(v_left, v_room[v_i]);
        for v_row in
          select a.charge_id, sum(a.amount)::bigint as held
          from platform.payment_allocations a
          join platform.payments f on f.id = a.payment_id
          join platform.order_charges c on c.id = a.charge_id
          where a.tenant_id = p_tenant_id and a.order_id = v_order_id and c.total > 0
            and (f.id = v_pids[v_i]
              or (f.kind in ('refund', 'credit_write_off') and f.refunds_payment_id = v_pids[v_i])
              or (f.kind = 'chargeback' and f.reverses_payment_id = v_pids[v_i]))
          group by a.charge_id, c.due_at, c.created_at
          having sum(a.amount) > 0
          order by (a.charge_id = v_charge_id) desc nulls last,
            coalesce(c.due_at, c.created_at) desc, c.created_at desc, a.charge_id desc
        loop
          exit when v_need = 0;
          v_take := least(v_need, v_row.held);
          v_groups := platform_private.charge_split(v_row.charge_id, -v_take);
          v_fit := platform_private.refund_fit(
            v_inv[v_i], platform_private.negate_groups(v_groups));
          v_inv[v_i] := v_fit -> 'left';
          v_room[v_i] := v_room[v_i] - v_take;
          v_rows := platform_private.refund_row_add(
            v_rows, v_pids[v_i], v_take, v_fit -> 'parts',
            jsonb_build_array(jsonb_build_object(
              'charge_id', v_row.charge_id, 'amount', -v_take, 'groups', v_groups)),
            (v_fit ->> 'look')::boolean);
          v_need := v_need - v_take;
          v_left := v_left - v_take;
          v_owed := v_owed + v_take;
        end loop;
      end loop;
    end if;
    if v_left > 0 then
      -- Not reachable: what is left of a payment is its unplaced money plus
      -- what it holds on charges.
      raise exception 'refund_not_placed' using errcode = 'P0001';
    end if;

    -- Issue 130: no more off paid charges than staff agreed to. What the
    -- stuck money pays straight back is not owed again.
    v_owed := greatest(v_owed - v_stuck, 0);
    if v_owed_again is not null and v_owed > v_owed_again then
      return jsonb_build_object('ok', false, 'reason', 'credit_changed', 'owed', v_owed);
    end if;

    if v_status = 'archived' then
      perform platform_private.unarchive_for_ledger(v_order_id);
    end if;

    -- One refund row per payment, in the order above: the first with the
    -- request's key, row n with md5(key || ':' || n).
    for v_row in
      select e.value, e.ord::integer as n
      from jsonb_array_elements(v_rows) with ordinality e(value, ord)
      order by e.ord
    loop
      -- Each row is on another payment, so what a row's invoice has left is
      -- not changed by the rows before it.
      v_vat_left := platform_private.payment_vat_left((v_row.value ->> 'payment_id')::uuid);
      insert into platform.payments (
        tenant_id, order_id, kind, method, amount, currency, refunds_payment_id, provider,
        provider_ref, source, recorded_by, received_at, idempotency_key, receipt_ref, note,
        rate_groups, invoice_left, vat_from_invoice
      )
      values (
        p_tenant_id, v_order_id, 'refund', v_method, (v_row.value ->> 'amount')::bigint,
        v_currency, (v_row.value ->> 'payment_id')::uuid,
        p_refund ->> 'provider', p_refund ->> 'provider_ref', v_source,
        case when p_staff then platform_private.app_uid() end, v_received,
        case when v_row.n = 1 then v_key
          else md5(v_key::text || ':' || v_row.n::text)::uuid end,
        p_refund ->> 'receipt_ref', p_refund ->> 'note',
        platform_private.refund_vat(v_vat_left, v_row.value -> 'parts'), v_vat_left,
        coalesce((v_row.value ->> 'look')::boolean, false)
      )
      returning id into v_id;
      v_ids := v_ids || v_id;

      insert into platform.payment_allocations (
        tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups
      )
      select p_tenant_id, v_order_id, v_id, (e.value ->> 'charge_id')::uuid,
        (e.value ->> 'amount')::bigint, 'refund', e.value -> 'groups'
      from jsonb_array_elements(v_row.value -> 'plan') with ordinality e(value, ord)
      order by e.ord;
    end loop;

    perform platform_private.apply_order_credit(p_tenant_id, v_order_id);
  end if;

  -- The answer, over every row of this refund (ledger_answer()'s keys, and
  -- payment_ids).
  return (
    select jsonb_build_object(
      'ok', true,
      'payment_id', v_ids[1],
      'payment_ids', to_jsonb(v_ids),
      'order_id', v_order_id,
      'kind', 'refund',
      'amount', sum(p.amount)::bigint,
      'placed', coalesce((
        select sum(a.amount) from platform.payment_allocations a where a.payment_id = any (v_ids)
      ), 0),
      'balance', platform_private.order_balance(p_tenant_id, v_order_id)
    ) || case when v_repeat is not null then jsonb_build_object('repeat', true) else '{}'::jsonb end
    from platform.payments p
    where p.id = any (v_ids) and p.tenant_id = p_tenant_id
  );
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

-- record_deposit() is under 4, with both changes.

-- 3. A key is a repeat only of the same money ---------------------------------------------------
create or replace function platform_private.ledger_repeat(
  p_tenant_id uuid,
  p_order_id uuid,
  p_kinds text[],
  p_request jsonb
)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_key uuid := platform_private.json_uuid(p_request, 'idempotency_key', 'invalid_request');
  v_row record;
  v_amount bigint;
begin
  if v_key is not null then
    select p.id, p.order_id, p.kind, p.amount, p.method, p.deposit_source_id into v_row
    from platform.payments p
    where p.tenant_id = p_tenant_id and p.idempotency_key = v_key;
    if found then
      if v_row.order_id <> p_order_id or v_row.kind <> all (p_kinds) then
        raise exception 'key_reused' using errcode = '22023';
      end if;
      -- The same key with other money is no repeat: only what the first call
      -- saved is there. A refund split over several payments counts with all
      -- its rows, by the keys record_refund() gave them: md5(key || ':' || n).
      v_amount := v_row.amount;
      if v_row.kind = 'refund' then
        v_amount := v_amount + coalesce((
          select sum(p.amount)
          from generate_series(2, 1 + (
            select count(*)::integer from platform.payments x
            where x.tenant_id = p_tenant_id and x.order_id = p_order_id and x.kind = 'payment'
          )) g(n)
          join platform.payments p
            on p.tenant_id = p_tenant_id
            and p.idempotency_key = md5(v_key::text || ':' || g.n::text)::uuid
            and p.order_id = p_order_id and p.kind = 'refund'), 0);
      end if;
      if (p_request ? 'amount'
          and platform_private.json_whole(p_request, 'amount', 'invalid_request')
            is distinct from v_amount)
        or (p_request ? 'method' and p_request ->> 'method' is distinct from v_row.method)
        or (p_request ? 'deposit_source_id'
          and platform_private.json_uuid(p_request, 'deposit_source_id', 'invalid_request')
            is distinct from v_row.deposit_source_id)
      then
        raise exception 'key_reused' using errcode = '22023';
      end if;
      return v_row.id;
    end if;
  end if;
  if (p_request ->> 'provider') is not null then
    select p.id into v_row
    from platform.payments p
    where p.provider = p_request ->> 'provider'
      and p.provider_ref = p_request ->> 'provider_ref'
      and p.kind = p_kinds[1]
      and p.tenant_id = p_tenant_id;
    if found then
      return v_row.id;
    end if;
  end if;
  return null;
end;
$function$;

-- 4. Money on a hold that has run out ------------------------------------------------------------
-- When the server last recorded money after the order's hold had run out.
alter table platform.orders add column money_after_hold_at timestamptz;

create or replace function platform_private.record_payment(
  p_tenant_id uuid,
  p_payment jsonb,
  p_staff boolean,
  p_capture_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_order_id uuid;
  v_kind text;
  v_amount bigint;
  v_method text;
  v_received timestamptz;
  v_source text;
  v_status text;
  v_currency text;
  v_repeat uuid;
  v_balance bigint;
  v_left bigint;
  v_take bigint;
  v_groups jsonb;
  v_parts jsonb := '[]'::jsonb;
  v_plan jsonb := '[]'::jsonb;
  v_charge record;
  v_id uuid;
  v_hold_ends timestamptz;
  v_cancel_reason text;
  v_after_hold boolean := false;
begin
  perform platform_private.ledger_request(p_payment, array['kind']);
  v_order_id := platform_private.json_uuid(p_payment, 'order_id', 'invalid_request');
  v_kind := coalesce(p_payment ->> 'kind', 'payment');
  v_amount := platform_private.json_whole(p_payment, 'amount', 'invalid_request');
  v_method := case when p_capture_id is not null then 'deposit' else p_payment ->> 'method' end;
  v_received := platform_private.json_time(p_payment, 'received_at', 'invalid_request');
  v_source := case when p_staff then 'staff' else p_payment ->> 'source' end;
  if v_order_id is null or v_amount is null or v_amount < 1
    or v_kind not in ('payment', 'withholding')
    or (v_kind = 'payment' and v_method is null)
    or v_source is null or (not p_staff and v_source = 'staff')
    -- A provider's or the system's row is dated by its caller, never now.
    or (v_received is null and not p_staff)
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_received := coalesce(v_received, clock_timestamp());

  select o.status, o.currency, o.hold_expires_at, o.cancel_reason
  into v_status, v_currency, v_hold_ends, v_cancel_reason
  from platform.orders o
  where o.id = v_order_id and o.tenant_id = p_tenant_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  v_repeat := platform_private.ledger_repeat(p_tenant_id, v_order_id, array[v_kind], p_payment);
  if v_repeat is not null then
    return platform_private.ledger_answer(p_tenant_id, v_repeat, true);
  end if;

  if v_status = 'archived' then
    if p_staff then
      return jsonb_build_object('ok', false, 'reason', 'order_archived');
    end if;
    perform platform_private.unarchive_for_ledger(v_order_id);
  end if;

  -- Money on a hold that has run out: the vehicle is free for the next
  -- customer. Staff are refused, with nothing written; the hold itself is
  -- settled by the next order function (it frees units, which needs the stock
  -- locks, and this function holds the order's row alone). What the server
  -- reports is money that has moved: recorded and flagged, also when the order
  -- was canceled as expired meanwhile.
  -- A kept deposit (p_capture_id) is money the shop has already: not asked.
  if v_kind = 'payment' and p_capture_id is null then
    if v_status = 'new' and v_hold_ends <= clock_timestamp() then
      if p_staff then
        return jsonb_build_object('ok', false, 'reason', 'hold_expired');
      end if;
      v_after_hold := true;
    elsif v_status = 'canceled' and v_cancel_reason = 'expired' and not p_staff then
      v_after_hold := true;
    end if;
  end if;

  -- Credit the order already has goes first; then this payment.
  perform platform_private.apply_order_credit(p_tenant_id, v_order_id);

  if p_staff then
    v_balance := platform_private.order_balance(p_tenant_id, v_order_id);
    if v_amount > greatest(v_balance, 0) then
      return jsonb_build_object(
        'ok', false, 'reason', 'overpayment', 'open', greatest(v_balance, 0));
    end if;
  end if;

  v_left := v_amount;
  for v_charge in
    select c.charge_id, c.open
    from platform_private.open_charges(p_tenant_id, v_order_id) c
    order by c.pos
  loop
    exit when v_left = 0;
    v_take := least(v_left, v_charge.open);
    v_groups := platform_private.charge_split(v_charge.charge_id, v_take);
    v_plan := v_plan || jsonb_build_object(
      'charge_id', v_charge.charge_id, 'amount', v_take, 'groups', v_groups);
    v_parts := v_parts || v_groups;
    v_left := v_left - v_take;
  end loop;
  -- Money on no charge: taxed at the shop's default rate (K11).
  if v_left > 0 then
    v_parts := v_parts || jsonb_build_object(
      'rate_bp', platform_private.default_tax_rate(p_tenant_id), 'gross', v_left::text);
  end if;

  if v_after_hold then
    update platform.orders o set money_after_hold_at = clock_timestamp() where o.id = v_order_id;
  end if;

  insert into platform.payments (
    tenant_id, order_id, kind, method, amount, currency, capture_id, provider, provider_ref,
    source, recorded_by, received_at, idempotency_key, receipt_ref, note, rate_groups
  )
  values (
    p_tenant_id, v_order_id, v_kind, v_method, v_amount, v_currency, p_capture_id,
    p_payment ->> 'provider', p_payment ->> 'provider_ref', v_source,
    case when p_staff then platform_private.app_uid() end, v_received,
    platform_private.json_uuid(p_payment, 'idempotency_key', 'invalid_request'),
    p_payment ->> 'receipt_ref', p_payment ->> 'note',
    -- A withholding is a certificate, not money: no tax invoice of its own.
    case when v_kind = 'payment' then platform_private.payment_vat(v_parts) end
  )
  returning id into v_id;

  insert into platform.payment_allocations (
    tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups
  )
  select p_tenant_id, v_order_id, v_id, (e.value ->> 'charge_id')::uuid,
    (e.value ->> 'amount')::bigint, 'receipt', e.value -> 'groups'
  from jsonb_array_elements(v_plan) with ordinality e(value, ord)
  order by e.ord;

  return platform_private.ledger_answer(p_tenant_id, v_id, false)
    || case when v_after_hold then jsonb_build_object('after_hold', true) else '{}'::jsonb end;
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

create or replace function platform_private.record_deposit(p_tenant_id uuid, p_deposit jsonb, p_staff boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_order_id uuid;
  v_kind text;
  v_amount bigint;
  v_method text;
  v_received timestamptz;
  v_source text;
  v_source_id uuid;
  v_currency text;
  v_repeat uuid;
  v_from record;
  v_left bigint;
  v_balance bigint;
  v_groups jsonb;
  v_id uuid;
  v_answer jsonb;
  v_status text;
  v_hold_ends timestamptz;
  v_cancel_reason text;
  v_after_hold boolean := false;
begin
  perform platform_private.ledger_request(p_deposit, array['kind', 'deposit_source_id']);
  v_order_id := platform_private.json_uuid(p_deposit, 'order_id', 'invalid_request');
  v_kind := p_deposit ->> 'kind';
  v_amount := platform_private.json_whole(p_deposit, 'amount', 'invalid_request');
  v_method := p_deposit ->> 'method';
  v_received := platform_private.json_time(p_deposit, 'received_at', 'invalid_request');
  v_source := case when p_staff then 'staff' else p_deposit ->> 'source' end;
  v_source_id := platform_private.json_uuid(p_deposit, 'deposit_source_id', 'invalid_request');
  if v_order_id is null or v_amount is null or v_amount < 1
    or v_kind is null or v_kind not in (
      'deposit_in', 'deposit_out', 'deposit_hold', 'deposit_release', 'deposit_capture')
    or (v_kind in ('deposit_in', 'deposit_out', 'deposit_hold') and v_method is null)
    or (v_kind in ('deposit_release', 'deposit_capture') and v_method is not null)
    or (v_kind in ('deposit_in', 'deposit_hold')) <> (v_source_id is null)
    or v_source is null or (not p_staff and v_source = 'staff')
    or (v_received is null and not p_staff)
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_received := coalesce(v_received, clock_timestamp());

  select o.currency, o.status, o.hold_expires_at, o.cancel_reason
  into v_currency, v_status, v_hold_ends, v_cancel_reason
  from platform.orders o
  where o.id = v_order_id and o.tenant_id = p_tenant_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  v_repeat := platform_private.ledger_repeat(p_tenant_id, v_order_id, array[v_kind], p_deposit);
  if v_repeat is not null then
    v_answer := platform_private.ledger_answer(p_tenant_id, v_repeat, true);
    if v_kind = 'deposit_capture' then
      -- The answer is the payment the capture became.
      select platform_private.ledger_answer(p_tenant_id, p.id, true)
        || jsonb_build_object('capture_id', v_repeat)
      into v_answer
      from platform.payments p
      where p.capture_id = v_repeat;
    end if;
    return v_answer;
  end if;

  -- An archived order is closed for staff, whichever way the deposit moves;
  -- what the server reports is recorded, and the order is unarchived and
  -- flagged (below, once nothing refuses the deposit any more).
  if v_status = 'archived' and p_staff then
    return jsonb_build_object('ok', false, 'reason', 'order_archived');
  end if;

  -- A new deposit on a hold that has run out: the vehicle is free for the next
  -- customer. Staff are refused, with nothing written; the hold itself is
  -- settled by the next order function (it frees units, which needs the stock
  -- locks, and this function holds the order's row alone). What the server
  -- reports is money that has moved: recorded and flagged, also when the order
  -- was canceled as expired meanwhile.
  -- One given back, released or kept is money the shop has already: not asked.
  if v_kind in ('deposit_in', 'deposit_hold') then
    if v_status = 'new' and v_hold_ends <= clock_timestamp() then
      if p_staff then
        return jsonb_build_object('ok', false, 'reason', 'hold_expired');
      end if;
      v_after_hold := true;
    elsif v_status = 'canceled' and v_cancel_reason = 'expired' and not p_staff then
      v_after_hold := true;
    end if;
  end if;

  if v_source_id is not null then
    select d.id, d.kind into v_from
    from platform.payments d
    where d.id = v_source_id and d.tenant_id = p_tenant_id and d.order_id = v_order_id
      and d.kind in ('deposit_in', 'deposit_hold');
    -- Money is returned, a hold is released; either can be kept.
    if not found
      or (v_kind = 'deposit_out' and v_from.kind <> 'deposit_in')
      or (v_kind = 'deposit_release' and v_from.kind <> 'deposit_hold')
    then
      return jsonb_build_object('ok', false, 'reason', 'invalid_deposit');
    end if;
    v_left := platform_private.deposit_left(v_source_id);
    if v_amount > v_left then
      return jsonb_build_object('ok', false, 'reason', 'deposit_exceeded', 'left', v_left);
    end if;
  end if;

  if v_kind = 'deposit_capture' and p_staff then
    perform platform_private.apply_order_credit(p_tenant_id, v_order_id);
    v_balance := platform_private.order_balance(p_tenant_id, v_order_id);
    if v_amount > greatest(v_balance, 0) then
      return jsonb_build_object(
        'ok', false, 'reason', 'overpayment', 'open', greatest(v_balance, 0));
    end if;
  end if;

  if v_status = 'archived' then
    perform platform_private.unarchive_for_ledger(v_order_id);
  end if;

  -- VAT on a deposit is the shop's setting (decision 42): on receipt, at
  -- the default rate; or none.
  if platform_private.deposit_needs_tax_invoice(p_tenant_id, v_kind) then
    v_groups := platform_private.payment_vat(jsonb_build_array(jsonb_build_object(
      'rate_bp', platform_private.default_tax_rate(p_tenant_id), 'gross', v_amount::text)));
  end if;

  if v_after_hold then
    update platform.orders o set money_after_hold_at = clock_timestamp() where o.id = v_order_id;
  end if;

  insert into platform.payments (
    tenant_id, order_id, kind, method, amount, currency, deposit_source_id, provider,
    provider_ref, source, recorded_by, received_at, idempotency_key, receipt_ref, note,
    rate_groups
  )
  values (
    p_tenant_id, v_order_id, v_kind, v_method, v_amount, v_currency, v_source_id,
    p_deposit ->> 'provider', p_deposit ->> 'provider_ref', v_source,
    case when p_staff then platform_private.app_uid() end, v_received,
    platform_private.json_uuid(p_deposit, 'idempotency_key', 'invalid_request'),
    p_deposit ->> 'receipt_ref', p_deposit ->> 'note', v_groups
  )
  returning id into v_id;

  if v_kind <> 'deposit_capture' then
    return platform_private.ledger_answer(p_tenant_id, v_id, false)
      || case when v_after_hold then jsonb_build_object('after_hold', true) else '{}'::jsonb end;
  end if;

  -- The kept deposit's payment. Overpayment was judged above for staff; a
  -- provider's capture is recorded whatever is open.
  v_answer := platform_private.record_payment(
    p_tenant_id,
    jsonb_build_object(
      'order_id', v_order_id, 'amount', v_amount,
      'received_at', to_char(v_received at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
      || case when p_staff then '{}'::jsonb else jsonb_build_object('source', v_source) end
      || case when p_deposit ? 'note'
        then jsonb_build_object('note', p_deposit -> 'note') else '{}'::jsonb end,
    p_staff,
    v_id);
  if (v_answer ->> 'ok')::boolean is not true then
    -- The capture must not stand without its payment.
    raise exception 'capture_not_recorded: %', v_answer ->> 'reason' using errcode = 'P0001';
  end if;
  return v_answer || jsonb_build_object('capture_id', v_id);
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

create or replace function platform.order_view(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_role text := platform_private.read_role(p_tenant_id);
  v_service boolean;
  v_order platform.orders;
  v_now timestamptz := now();
  v_tz text;
  v_risk jsonb;
begin
  if not platform_private.reads_orders(v_role) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  v_service := v_role = 'service_role';
  select * into v_order from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  v_tz := platform_private.order_time_zone(p_tenant_id, p_order_id);
  -- The order's at-risk reasons, once: { rental id: [...] }.
  select coalesce(jsonb_object_agg(k.id, k.reasons), '{}'::jsonb) into v_risk
  from (
    select a.rental_id::text as id, jsonb_agg(jsonb_build_object(
        'reason', a.reason, 'unit_id', a.unit_id, 'since', a.since,
        'other_order_id', a.other_order_id, 'short_by_minutes', a.short_by_minutes)
      order by a.reason, a.unit_id) as reasons
    from platform_private.at_risk(p_tenant_id, v_now, p_order_id) a
    group by a.rental_id
  ) k;

  return jsonb_build_object(
    'ok', true,
    'order', jsonb_build_object(
      'id', v_order.id, 'number', v_order.number, 'code', v_order.code,
      'status', v_order.status,
      'state', platform_private.order_state(p_tenant_id, p_order_id),
      'channel', v_order.channel, 'mode', v_order.mode, 'currency', v_order.currency,
      'time_zone', v_tz,
      'location_name', (
        select l.name from platform.rentals n
        join platform.locations l on l.id = n.location_id and l.tenant_id = p_tenant_id
        where n.tenant_id = p_tenant_id and n.order_id = p_order_id
        order by n.position, n.id limit 1),
      'created_at', v_order.created_at, 'created_by', v_order.created_by,
      'created_by_name', platform_private.person_name(v_order.created_by),
      'hold_expires_at', v_order.hold_expires_at, 'notes', v_order.notes,
      'coupon_id', v_order.coupon_id, 'coupon_amount', v_order.coupon_amount,
      'archived_at', v_order.archived_at, 'canceled_at', v_order.canceled_at,
      'cancelled_by', v_order.cancelled_by, 'cancel_reason', v_order.cancel_reason,
      'no_show', v_order.no_show,
      'cancel_recorded_by_name', (
        select platform_private.person_name(a.actor) from platform.audit_events a
        where a.tenant_id = p_tenant_id and a.entity = 'bookings'
          and a.entity_id = p_order_id::text and a.action = 'cancel'
          and a.after ? 'cancelled_by'
        order by a.at desc, a.id desc limit 1),
      'payment_after_archive_at', v_order.payment_after_archive_at,
      'money_after_hold_at', v_order.money_after_hold_at,
      -- The rules the order was made with (CR2, plan §7.1).
      'charge_rules', v_order.charge_rules),
    'customer', (
      select jsonb_build_object(
        'id', c.id, 'name', c.full_name, 'phone', c.phone, 'email', c.email,
        'line_id', c.line_id, 'nationality', c.nationality, 'language', c.language,
        'notes', c.notes,
        'completed_rentals', platform_private.completed_rentals(p_tenant_id, c.id))
      from platform.customers c
      where c.id = v_order.customer_id and c.tenant_id = p_tenant_id),
    'rentals', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', n.id, 'parent_rental_id', n.parent_rental_id, 'position', n.position,
          'product_id', n.product_id, 'product_name', p.name, 'product_type', n.product_type,
          -- The rental's product now (issue 333, point 3): what the screen
          -- names wherever it means the bike. product_id and product_name
          -- above stay as booked.
          'current_product_id', coalesce(cp.id, n.product_id),
          'current_product_name', coalesce(cp.name, p.name),
          'location_id', n.location_id, 'quantity', n.quantity, 'status', n.status,
          'stage', case
            when n.status <> 'booked' then case when n.status = 'draft' and v_order.status = 'new'
              then 'held' else n.status end
            else coalesce(s.stage, 'canceled') end,
          'starts_at', n.starts_at, 'ends_at', n.ends_at,
          'picked_up_at', n.picked_up_at, 'returned_at', n.returned_at,
          'canceled_at', n.canceled_at,
          'units', coalesce(uu.units, '[]'::jsonb),
          'shortage', coalesce(s.shortage, false),
          'overdue', coalesce(s.overdue, false),
          'at_risk', coalesce(v_risk -> (n.id::text), '[]'::jsonb))
        order by n.position, n.id)
      from platform.rentals n
      join platform.products p on p.id = n.product_id and p.tenant_id = p_tenant_id
      left join lateral (
        select
          case
            when bool_or(r.state = 'out') then 'out'
            when bool_or(r.state = 'held') then 'held'
            when bool_or(r.state = 'reserved') then 'reserved'
            when bool_or(r.state = 'returned') then 'returned'
          end as stage,
          bool_or(r.state in ('held', 'reserved', 'out')) as live,
          bool_or(r.state in ('held', 'reserved', 'out') and r.shortage > 0) as shortage,
          bool_or(r.state = 'out' and r.ends_at < v_now) as overdue
        from platform.reservations r
        where r.tenant_id = p_tenant_id and r.rental_id = n.id
      ) s on true
      -- The rental's units now: those of its live reservations; once none
      -- is live, those of the reservations it was returned from (a swap's
      -- old one left out).
      left join lateral (
        select jsonb_agg(e.value order by r.created_at, r.id, e.ord) as units
        from platform.reservations r
        cross join lateral jsonb_array_elements(
          platform_private.reservation_units(p_tenant_id, r.id)) with ordinality e(value, ord)
        where r.tenant_id = p_tenant_id and r.rental_id = n.id and r.swapped_at is null
          and case when coalesce(s.live, false) then r.state in ('held', 'reserved', 'out')
            else r.state = 'returned' end
      ) uu on true
      -- The rental's product now (issue 333, point 3), by the reservations
      -- its units above come from: the live ones'; once none is live, that
      -- of the reservations it was returned from (a swap's old one left
      -- out). Named only when they all agree: a rental of several units
      -- whose reservations name more than one product (one unit of two
      -- moved to another product) has no one current product, and neither
      -- has a rental with no such reservation (a draft, a cancelled or an
      -- expired one): product_id is null here and the rental keeps its
      -- booked product. A swap (swap_rental_unit()) and a unit moved to
      -- another product (move_unit(), which takes along every live
      -- reservation with a block of the unit's still ahead, a rental that
      -- is out included) change the reservation's product, never the
      -- rental's.
      left join lateral (
        select case when count(distinct r.product_id) = 1
          then (array_agg(r.product_id))[1] end as product_id
        from platform.reservations r
        where r.tenant_id = p_tenant_id and r.rental_id = n.id and r.swapped_at is null
          and case when coalesce(s.live, false) then r.state in ('held', 'reserved', 'out')
            else r.state = 'returned' end
      ) cr on true
      left join platform.products cp
        on cp.id = coalesce(cr.product_id, n.product_id) and cp.tenant_id = p_tenant_id
      where n.tenant_id = p_tenant_id and n.order_id = p_order_id), '[]'::jsonb),
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', l.id, 'charge_id', l.charge_id, 'rental_id', l.rental_id, 'kind', l.kind,
          'product_id', l.product_id, 'product_name', p.name, 'product_type', l.product_type,
          'period_start', l.period_start, 'period_end', l.period_end, 'closed_at', l.closed_at,
          'quantity', l.quantity, 'list_price', l.list_price, 'amount', l.amount,
          'discount_total', l.discount_total, 'tax_rate_bp', l.tax_rate_bp,
          'tax_inclusive', l.tax_inclusive, 'tax_amount', l.tax_amount, 'deposit', l.deposit,
          'override_reason', l.override_reason, 'note', l.note, 'position', l.position,
          -- A staff price change, with or without its reason (Mark, 4 Dec
          -- 2026): marked by who changed it.
          'price_changed', l.override_by is not null,
          'periods', l.snapshot -> 'periods',
          'void', c.status = 'void')
        order by c.created_at, l.position, l.id)
      from platform.order_lines l
      join platform.order_charges c on c.id = l.charge_id and c.tenant_id = p_tenant_id
      left join platform.products p on p.id = l.product_id and p.tenant_id = p_tenant_id
      where l.tenant_id = p_tenant_id and l.order_id = p_order_id), '[]'::jsonb),
    'charges', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', c.id, 'kind', c.kind, 'status', c.status, 'due_at', c.due_at,
          'priced_at', c.priced_at, 'created_at', c.created_at, 'voided_at', c.voided_at,
          'total', c.total, 'tax_total', c.tax_total, 'deposit', c.deposit,
          'rate_groups', c.rate_groups,
          'swap_at', case when c.kind = 'swap' then c.priced_at end)
        order by coalesce(c.due_at, c.created_at), c.created_at, c.id)
      from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id
        -- Never a ฿0 difference that only stores the returning-discount
        -- decision (issue 122): it is not a charge to show.
        and not platform_private.is_flag_only_charge(c.kind, c.total)), '[]'::jsonb),
    'money', platform_private.order_money_core(p_tenant_id, p_order_id),
    'payments', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', p.id, 'kind', p.kind, 'method', p.method, 'amount', p.amount,
          'received_at', p.received_at, 'source', p.source,
          'recorded_by_name', platform_private.person_name(p.recorded_by),
          'reversed', exists (
            select 1 from platform.payments v
            where v.tenant_id = p_tenant_id and v.kind = 'reversal'
              and v.reverses_payment_id = p.id),
          'vat', (
            select sum((g ->> 'vat')::bigint) from jsonb_array_elements(
              case when jsonb_typeof(p.rate_groups) = 'array' then p.rate_groups
              else '[]'::jsonb end) g))
        order by p.received_at, p.created_at, p.id)
      from platform.payments p
      where p.tenant_id = p_tenant_id and p.order_id = p_order_id
        and p.kind in (
          'payment', 'refund', 'withholding', 'reversal', 'chargeback', 'credit_write_off')),
      '[]'::jsonb),
    'deposits', platform_private.order_deposits(p_tenant_id, p_order_id),
    'blockers', platform_private.pickup_blockers(
      p_tenant_id, p_order_id,
      array(select n.id from platform.rentals n
        where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked')),
    'settings', (
      select jsonb_build_object(
        'late_return_grace_minutes', t.late_return_grace_minutes,
        'time_step_minutes', t.time_step_minutes,
        -- The Moto Mangos no-show wait (CR2, plan Q3).
        'no_show_wait_minutes', t.no_show_wait_minutes)
      from platform.tenants t where t.id = p_tenant_id),
    'may', jsonb_build_object(
      'work', true,
      -- As store_charges() takes a price change: never from the server
      -- (review of PR 110). A manual swap price is the one the server may
      -- still send (swap_rental_unit(), Mark, 3 Dec 2026); no screen of the
      -- server's reads this.
      'change_price', platform_private.staff_may(p_tenant_id, 'change_price'),
      'waive_late_charge', not v_service
        and platform_private.staff_may(p_tenant_id, 'waive_late_charge'),
      'edit_return_time', not v_service
        and platform_private.staff_may(p_tenant_id, 'edit_return_time'),
      'revert', not v_service and platform_private.staff_may(p_tenant_id, 'revert'),
      'refund', v_service or platform_private.staff_may(p_tenant_id, 'refund'),
      'write_off_credit', v_service or platform_private.staff_may(p_tenant_id, 'write_off_credit'),
      'archive', v_service or v_role = any (platform_private.booking_roles('order_settings')::text[]))
  );
end;
$function$;

-- 5. An opening float below what was left ---------------------------------------------------------

create or replace function platform.close_cash(p_tenant_id uuid, p_close jsonb)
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
  v_seen_collected bigint;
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
  v_collected bigint;
  v_deposit_in bigint;
  v_deposit_out bigint;
  v_before bigint;
  v_left bigint;
  v_left_day date;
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
      'cash_in', 'cash_refunds', 'cash_paid_out', 'cash_collected', 'deposit_cash_in',
      'deposit_cash_out', 'removed_before')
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
  v_seen_collected := platform_private.json_whole(v_seen, 'cash_collected', 'invalid_request');
  v_seen_deposit_in := platform_private.json_whole(v_seen, 'deposit_cash_in', 'invalid_request');
  v_seen_deposit_out :=
    platform_private.json_whole(v_seen, 'deposit_cash_out', 'invalid_request');
  v_seen_before := platform_private.json_whole(v_seen, 'removed_before', 'invalid_request');
  if v_location_id is null or v_date is null or v_float is null or v_counted is null
    or v_removed is null or v_removed_before is null
    or v_seen_in is null or v_seen_refunds is null or v_seen_paid_out is null
    or v_seen_collected is null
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
  -- What the drawer should have started with: what the last live close left,
  -- or, when every close so far was reopened, the float of the latest one
  -- (as cash_close_preview() shows it). Nothing before the first close.
  if v_last.id is not null then
    v_left := v_last.counted_cash - v_last.cash_removed;
    v_left_day := v_last.business_date;
  else
    select c.opening_float into v_left
    from platform.cash_closes c
    where c.tenant_id = p_tenant_id and c.location_id = v_location_id and c.status = 'reopened'
    order by c.at desc, c.id desc limit 1;
  end if;

  -- 8. ONE read of the movements. The figures and the items both come from
  -- it; the ledger is not read again.
  select
    coalesce(jsonb_agg(jsonb_build_object(
      'source', m.source, 'id', m.id, 'business_date', m.business_date,
      'bucket', m.bucket, 'amount', m.amount)), '[]'),
    coalesce(sum(m.amount) filter (where m.bucket = 'cash_in'), 0),
    coalesce(-sum(m.amount) filter (where m.bucket = 'cash_refunds'), 0),
    coalesce(-sum(m.amount) filter (where m.bucket = 'cash_paid_out'), 0),
    coalesce(-sum(m.amount) filter (where m.bucket = 'cash_collected'), 0),
    coalesce(sum(m.amount) filter (where m.bucket = 'deposit_cash_in'), 0),
    coalesce(-sum(m.amount) filter (where m.bucket = 'deposit_cash_out'), 0)
    into v_moves, v_in, v_refunds, v_paid_out, v_collected, v_deposit_in, v_deposit_out
  from platform_private.cash_moves(
    p_tenant_id, v_location_id, true,
    (v_start_date - 3)::timestamp at time zone 'UTC') m
  where platform_private.cash_business_date(m.entered_at, v_start_zone) >= v_start_date
    and m.business_date <= v_today;

  -- 9. What the caller saw, then the note.
  if v_in <> v_seen_in
    or v_refunds <> v_seen_refunds
    or v_paid_out <> v_seen_paid_out
    or v_collected <> v_seen_collected
    or v_deposit_in <> v_seen_deposit_in
    or v_deposit_out <> v_seen_deposit_out
    or v_before <> v_seen_before
  then
    return jsonb_build_object('ok', false, 'reason', 'figures_changed',
      'figures', jsonb_build_object(
        'cash_in', v_in, 'cash_refunds', v_refunds, 'cash_paid_out', v_paid_out,
        'cash_collected', v_collected, 'deposit_cash_in', v_deposit_in,
        'deposit_cash_out', v_deposit_out,
        'removed_before', v_before));
  end if;
  v_expected := v_float + v_in - v_refunds - v_paid_out - v_collected
    + v_deposit_in - v_deposit_out;
  -- A float below what was left: the drawer is short before the day began, and
  -- the difference below would be 0. More than was left hides nothing.
  if v_note is null and v_float < v_left then
    return jsonb_build_object('ok', false, 'reason', 'note_needed',
        'expected_cash', v_expected, 'difference', v_counted - v_expected)
      || case when v_last.id is null then jsonb_build_object('reopened_float', v_left)
        else jsonb_build_object('float_carried', v_left, 'float_from', v_left_day) end;
  end if;
  if v_note is null and (v_counted <> v_expected or v_removed_before < v_before) then
    return jsonb_build_object('ok', false, 'reason', 'note_needed',
      'expected_cash', v_expected, 'difference', v_counted - v_expected);
  end if;

  -- 10. ONE write: the close and its items, from the same variable.
  begin
    with made as (
      insert into platform.cash_closes (
        tenant_id, location_id, business_date, timezone, currency, opening_float,
        float_carried, cash_in, cash_refunds, cash_paid_out, cash_collected, deposit_cash_in,
        deposit_cash_out, expected_cash, counted_cash, difference, cash_removed,
        cash_removed_before, note, closed_by, at, idempotency_key)
      select p_tenant_id, v_location_id, v_today, v_zone, t.currency, v_float,
        v_last.counted_cash - v_last.cash_removed, v_in, v_refunds, v_paid_out,
        v_collected, v_deposit_in, v_deposit_out, v_expected, v_counted, v_counted - v_expected,
        v_removed,
        v_removed_before, v_note, v_me, v_now, v_idempotency
      from platform.tenants t
      where t.id = p_tenant_id
      returning *
    ),
    items as (
      insert into platform.cash_close_items (
        tenant_id, close_id, payment_id, expense_id, collection_id, business_date, bucket,
        amount, late)
      select p_tenant_id, made.id,
        case when m.source = 'payment' then m.id end,
        case when m.source = 'expense' then m.id end,
        case when m.source = 'collection' then m.id end,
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
      if v_constraint in ('cash_close_items_payment_live', 'cash_close_items_expense_live',
        'cash_close_items_collection_live')
      then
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

-- 6. Canceled orders that still hold money --------------------------------------------------------

-- For the Dashboard: the canceled orders with a deposit still held or credit
-- left, all of them added up and the newest 20 by number. Owners and managers,
-- as money_owed(), whose figures these are (order_money_core()'s, worked out
-- for many orders at once): canceled-orders-holding.test.ts holds the two
-- together.
create function platform.canceled_orders_holding(p_tenant_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_currency text;
  v_answer jsonb;
begin
  if p_tenant_id is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if not platform_private.has_role(p_tenant_id, platform_private.report_roles()) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;

  with canceled as materialized (
    select o.id, o.number, o.customer_id
    from platform.orders o
    where o.tenant_id = p_tenant_id and o.status = 'canceled'
      and exists (
        select 1 from platform.payments p
        where p.tenant_id = p_tenant_id and p.order_id = o.id)
  ),
  -- Every row of those orders' ledger, in the family of the payment or the
  -- deposit it belongs to.
  payment_rows as materialized (
    select p.order_id, p.id, p.kind, p.amount, p.reverses_payment_id,
      case
        when p.kind in ('payment', 'withholding', 'deposit_in') then p.id
        when p.kind in ('refund', 'credit_write_off') then p.refunds_payment_id
        when p.kind = 'chargeback' then p.reverses_payment_id
        else p.deposit_source_id
      end as family
    from canceled o
    join platform.payments p on p.tenant_id = p_tenant_id and p.order_id = o.id
  ),
  reversals as (
    select r.reverses_payment_id as id from payment_rows r where r.kind = 'reversal'
  ),
  placed as materialized (
    select a.payment_id, a.charge_id, a.amount
    from canceled o
    join platform.payment_allocations a on a.tenant_id = p_tenant_id and a.order_id = o.id
  ),
  placed_by_payment as (
    select a.payment_id, sum(a.amount) as amount from placed a group by a.payment_id
  ),
  placed_on_charge as (
    select a.charge_id, sum(a.amount) as amount from placed a group by a.charge_id
  ),
  families as (
    select r.order_id,
      min(r.kind) filter (where r.id = r.family) as kind,
      bool_or(v.id is not null) filter (where r.id = r.family) as reversed,
      sum(case when r.id = r.family then r.amount when v.id is not null then 0
        else -r.amount end) as kept,
      sum(coalesce(a.amount, 0)) as placed
    from payment_rows r
    left join reversals v on v.id = r.id
    left join placed_by_payment a on a.payment_id = r.id
    where r.family is not null
    group by r.order_id, r.family
  ),
  parts (order_id, credit, deposits_held) as (
    select c.order_id, coalesce(a.amount, 0) - c.total, 0::numeric
    from canceled o
    join platform.order_charges c on c.tenant_id = p_tenant_id and c.order_id = o.id
    left join placed_on_charge a on a.charge_id = c.id
    where c.status <> 'void' and c.total < 0 and c.total < coalesce(a.amount, 0)
    union all
    select f.order_id, greatest(f.kept - f.placed, 0), 0
    from families f
    where f.kind in ('payment', 'withholding')
    union all
    select f.order_id, 0, f.kept
    from families f
    where f.kind = 'deposit_in' and not f.reversed
  ),
  holding as materialized (
    select p.order_id, sum(p.credit) as credit, sum(p.deposits_held) as deposits_held
    from parts p
    group by p.order_id
    having sum(p.credit) <> 0 or sum(p.deposits_held) <> 0
  ),
  newest as (
    select h.*, o.number, o.customer_id
    from holding h
    join canceled o on o.id = h.order_id
    order by o.number desc
    limit 20
  )
  select jsonb_build_object(
    'ok', true,
    'currency', v_currency,
    'as_of', now(),
    'count', count(*),
    'totals', jsonb_build_object(
      'credit', coalesce(sum(h.credit), 0),
      'deposits_held', coalesce(sum(h.deposits_held), 0)),
    'rows', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'order_id', n.order_id, 'order_number', n.number, 'customer_name', c.full_name,
          'credit', n.credit, 'deposits_held', n.deposits_held)
          order by n.number desc), '[]')
      from newest n
      left join platform.customers c on c.tenant_id = p_tenant_id and c.id = n.customer_id))
    into v_answer
  from holding h;
  return v_answer;
end;
$function$;
revoke all on function platform.canceled_orders_holding(uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.canceled_orders_holding(uuid) to authenticated;

-- 7. A charge is voided, never deleted ------------------------------------------------------------
revoke delete on platform.order_charges from service_role;

-- 8. The end check --------------------------------------------------------------------------------
do $check$
begin
  -- The re-created functions: their bodies alone changed.
  if (
    select count(*) from pg_proc p
    join money_fixes_before b on b.oid = p.oid
    where p.prosecdef = b.prosecdef and p.provolatile = b.provolatile
      and p.proowner = b.proowner and p.proacl::text is not distinct from b.acl
      and array(select unnest(p.proconfig) order by 1)
        = array(select unnest(b.proconfig) order by 1)
  ) <> 7 then
    raise exception 'money-fixes: a re-created function is not what it was apart from its body';
  end if;
  if to_regprocedure('platform_private.replace_charges(uuid,uuid,jsonb,boolean,boolean)') is not null
    or not exists (
      select 1 from pg_proc p
      where p.oid = to_regprocedure(
          'platform_private.replace_charges(uuid,uuid,jsonb,boolean,boolean,boolean)')
        and p.prosecdef and p.provolatile = 'v' and p.proconfig = array['search_path=""']
        and p.proacl is not null
        and not exists (select 1 from aclexplode(p.proacl) a where a.grantee <> p.proowner))
  then
    raise exception 'money-fixes: replace_charges() is not one volatile definer, pinned, its owner''s alone';
  end if;
  if not exists (
    select 1 from pg_proc p
    where p.oid = to_regprocedure('platform.canceled_orders_holding(uuid)')
      and p.prosecdef and p.provolatile = 's' and p.proconfig = array['search_path=""']
      and array(select a.grantee::regrole::text from aclexplode(p.proacl) a
        where a.grantee <> p.proowner) = array['authenticated'])
  then
    raise exception 'money-fixes: canceled_orders_holding() is not a stable definer, pinned, the members'' alone';
  end if;
  if has_table_privilege('service_role', 'platform.order_charges', 'delete') then
    raise exception 'money-fixes: the service role can still delete a charge';
  end if;
end;
$check$;
