-- TWO THINGS FOR A SHOP'S FIRST DAY (Mark, 25 Dec 2026).
--
-- A. RESTORE. A booking of the shop's own page that a person canceled comes
-- back, by the owner, a manager or staff: reserved again at once, at the
-- prices it had, with its money and deposit as they stand. It replaces the
-- rule of 1 Dec 2026 (review of PR 100, fix 6) that a member can't restore an
-- online order.
--   - restore_order() works out what the cancel took and hands it to
--     reserve_core(), which takes stock as it does for any order: the same
--     locks, the same attempts, the same last word of the exclusion
--     constraint. The new action "restore" differs in this: the order must be
--     canceled, by that very cancel; the bikes it had are asked first; it is
--     never saved short, whatever the shop allows; and nothing is priced (the
--     charges the cancel voided open again, the coupon it had is counted
--     again without being judged again).
--   - Not free: unavailable, with "rental_id" and "product_name", and nothing
--     is changed.
--   - An unpaid hold that ran out: not_restorable, as today. One canceled
--     before it was ever paid or confirmed: never_confirmed.
--   - A walk-in or phone order still comes back as a draft. Moto Mangos' and
--     the api's stay the server's.
-- No message is queued here.
--
-- B. EARLY PICKUP. pick_up() refused every pickup before the booked start.
--   - From 60 minutes before the start it hands over with no question.
--   - Earlier: before_pickup_time, now with "starts_at" and "rental_id", until
--     the call says "early": true.
--   - The vehicle's block opens now; the booked dates, the reservation's own
--     period and the price stay. revert_pickup() puts the block back, and
--     takes the units' locks for it.
--   - Another booking, a hold or a repair between now and the start:
--     busy_before_start, with "rental_id" and "unit_id". The refusals there
--     were ("blocked": still out, in repair, ...) come before both.
--
-- LOCKS (root CLAUDE.md). reserve_core(): unchanged; the order's row inside
-- the attempt, after its unit locks. restore_order() holds nothing when it
-- calls it. pick_up(): unchanged, and between the rentals and the reservations
-- the release of holds that have run out, under the product locks it holds.
-- revert_pickup(): the units' locks, after the product locks and before the
-- order's row.

set local lock_timeout = '10s';

-- 0. What this migration expects to find ---------------------------------------------------------
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in select * from (values
    ('platform_private.reserve_core(uuid,jsonb,jsonb,jsonb)',
      'b0ebbf489dba4247bcee946071932fa8'),
    ('platform.restore_order(uuid,uuid)',
      '0d1f5577fdd7ca5056279880c64ca03f'),
    ('platform.pick_up(uuid,uuid,jsonb)',
      'c0c6d0005c6dc3a797355ca9a8810e66'),
    ('platform.revert_pickup(uuid,uuid,uuid[])',
      'c6e58491d5ee161619935df0c33e5d4b')) f(name, body)
  loop
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.body then
      raise exception 'restore-early: % is not the body this was written against (md5 %)',
        v.name, v_md5;
    end if;
  end loop;
end;
$guard$;

-- 1. reserve_core(): a new action, "restore" -----------------------------------------------------
create or replace function platform_private.reserve_core(p_tenant_id uuid, p_order jsonb, p_rentals jsonb, p_request jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '6s'
AS $function$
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
  -- The rental's own time (what is stored), and the time this call must find
  -- a bike free for: online, with the time between on both sides.
  v_periods tstzrange[] := '{}';
  v_search tstzrange[] := '{}';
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
  -- Issue 119: a draft priced again at Reserve or Hold ("priced_as"), and
  -- its own coupon taken off ("coupon_off").
  v_reprice boolean := false;
  v_coupon_off boolean := false;
  -- The best-fit order of one product, place and window, kept for the
  -- lines that share them.
  v_rank_key text;
  v_rank_now text;
  v_ranked uuid[];
  -- A canceled booking of the shop's own page brought back ("restore",
  -- 20270101004030): its canceled reservations, the bikes they held (flat,
  -- as v_named_unit), and the charges that open again.
  v_restore boolean := false;
  v_was_ids uuid[] := '{}';
  v_was_line integer[] := '{}';
  v_was_unit uuid[] := '{}';
  v_need integer;
  v_open_again uuid[] := '{}';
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
    if v_key not in ('action', 'coupon', 'charges', 'replace', 'priced_as', 'coupon_off') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_action := p_request ->> 'action';
  if jsonb_typeof(p_request -> 'action') is distinct from 'string'
    or v_action not in ('hold', 'reserve', 'draft', 'add', 'restore')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_add := v_action = 'add';
  v_hold := v_action = 'hold';
  v_draft := v_action = 'draft';
  -- A restore says nothing but that: the prices, the coupon and the charges
  -- are the order's own.
  v_restore := v_action = 'restore';
  if v_restore and (select count(*) from jsonb_object_keys(p_request)) <> 1 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  -- Issue 119: "priced_as" is "draft" only, on a Reserve or Hold, and
  -- brings the charges and the charges they replace (both arrays, checked
  -- below as an addition's are); "coupon_off" is true only, beside it, with
  -- no coupon sent. Neither on a new order (checked below).
  if p_request ? 'priced_as' then
    if jsonb_typeof(p_request -> 'priced_as') is distinct from 'string'
      or (p_request ->> 'priced_as') <> 'draft'
      or v_action not in ('hold', 'reserve')
      or jsonb_typeof(p_request -> 'charges') is distinct from 'array'
      or jsonb_typeof(p_request -> 'replace') is distinct from 'array'
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_reprice := true;
  end if;
  if p_request ? 'coupon_off' then
    if p_request -> 'coupon_off' is distinct from 'true'::jsonb
      or not v_reprice
      or (p_request ? 'coupon' and jsonb_typeof(p_request -> 'coupon') <> 'null')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_coupon_off := true;
  end if;
  -- Only an addition, or a draft priced again, replaces charges; an
  -- addition never brings a coupon (stage 5).
  if (p_request ? 'replace' and jsonb_typeof(p_request -> 'replace') <> 'null'
      and not v_add and not v_reprice)
    or (v_add and p_request ? 'coupon' and jsonb_typeof(p_request -> 'coupon') <> 'null')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  v_order_id := platform_private.json_uuid(p_order, 'id', 'invalid_request');
  v_existing := v_order_id is not null;
  if (v_reprice or v_restore) and not v_existing then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_existing then
    -- Only its id: what the order is, is read from its row.
    if (select count(*) from jsonb_object_keys(p_order)) <> 1 or v_draft
      or (not v_add and not v_reprice
        and p_request ? 'charges' and jsonb_typeof(p_request -> 'charges') <> 'null')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    -- Not found, or another shop's: the same answer.
    select o.channel, o.mode, o.customer_id, o.status, o.hold_expires_at,
      o.coupon_id, o.coupon_amount, o.cancel_reason, o.canceled_at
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
    elsif v_reprice then
      -- Issue 119: the draft's charges, as change_rental_dates() stores
      -- them (their lines name any of the order's rentals by position).
      v_kinds := array['booking', 'period', 'addition', 'difference'];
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
  -- the phone are a signed-in member's. Neither may use the other's, but
  -- that the team adds to an order from the booking page as to one of its
  -- own (order_caller() says the same): then by the counter's rules,
  -- and only once it is confirmed (save_order() asks no one else for lines).
  if v_add and v_channel = 'booking_page' and v_staff and not v_service then
    if platform_private.online_hold(p_tenant_id, v_order_id) then
      return jsonb_build_object('ok', false, 'reason', 'online_hold', 'line', null);
    end if;
    v_online := false;
  end if;
  if v_restore then
    -- A booking of the shop's own page, by the team or the server, and by
    -- the counter's rules: no time between, never saved short.
    if v_channel <> 'booking_page' then
      return jsonb_build_object('ok', false, 'reason', 'not_allowed', 'line', null);
    end if;
    v_online := false;
  elsif (v_online and not v_service) or (not v_online and not v_staff) then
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
  elsif v_restore then
    if v_found.status <> 'canceled' then
      return jsonb_build_object('ok', false, 'reason', 'not_canceled', 'line', null);
    end if;
    if v_found.cancel_reason = 'expired' or v_found.canceled_at is null then
      return jsonb_build_object('ok', false, 'reason', 'not_restorable', 'line', null);
    end if;
  elsif v_existing then
    -- Issue 119: priced as a draft and no longer one (held, reserved or
    -- cancelled meanwhile, a run-out hold included: its charges are a held
    -- order's): status_changed now, before the pick could answer for the
    -- order's own units, and nothing written. Checked again under the row.
    if v_reprice and v_found.status <> 'draft' then
      return jsonb_build_object('ok', false, 'reason', 'status_changed', 'line', null);
    end if;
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
  select t.allow_overbooking and not v_online and not v_restore, t.hold_minutes, t.currency
  into v_overbook, v_hold_minutes, v_currency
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
    select p.id, p.type, p.tracking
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

    -- The rental's own time is what a booking stores. An online booking must
    -- find the bike free with the time between on both sides as well, by the
    -- one rule availability() asks too; staff are not bound by it.
    v_periods[v_i] := tstzrange(v_starts[v_i], v_ends[v_i], '[)');
    v_search[v_i] := case when v_online
      then platform_private.online_window(v_product_ids[v_i], v_starts[v_i], v_ends[v_i])
      else v_periods[v_i] end;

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
  if v_existing and not v_coupon_sent and not v_add and not v_coupon_off then
    -- Issue 119, the explicit-key rule: a draft priced again whose order
    -- has a coupon says what becomes of it ("coupon" or "coupon_off").
    -- Checked again under the order's row.
    if v_reprice and v_found.coupon_id is not null then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    -- (Nested: v_found is only set for an order there is.)
    if v_found.coupon_id is not null and v_found.coupon_amount is not null then
      v_coupon_id := v_found.coupon_id;
      v_coupon_amount := v_found.coupon_amount;
    end if;
  end if;

  -- The charges, checked before any lock; stored with the order. A draft
  -- priced again (issue 119) goes through edit_charges(), as the stage 5
  -- edits do: it sets each rental's staff price change rule from the
  -- charges it replaces (set_price_change_rules(), read by store_charges()
  -- when it stores them under the order's row), then checks the charges
  -- and the shape of the ones they replace, writing nothing.
  if v_reprice then
    perform platform_private.edit_charges(p_tenant_id, v_order_id, p_request, v_kinds);
  else
    perform platform_private.store_charges(
      p_tenant_id, v_order_id, v_currency, p_request -> 'charges', null, v_base + v_count,
      false, v_kinds);
  end if;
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

  -- A restore: the bikes the cancel took off the order, as its audit event
  -- wrote them down. What those reservations left on a bike (a cancel after
  -- the start keeps the time until then) is this order's own, and in
  -- nobody's way below.
  if v_restore then
    select coalesce(array_agg(r.id), '{}') into v_was_ids
    from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = v_order_id
      and r.rental_id = any (v_rental_ids) and r.state = 'cancelled';
    select coalesce(array_agg(x.line order by x.line, x.ord), '{}'),
      coalesce(array_agg(x.unit_id order by x.line, x.ord), '{}')
    into v_was_line, v_was_unit
    from (
      select array_position(v_rental_ids, r.rental_id) as line, w.ord,
        w.unit_id::uuid as unit_id
      from (
        select a.after
        from platform.audit_events a
        where a.tenant_id = p_tenant_id and a.entity = 'bookings'
          and a.entity_id = v_order_id::text and a.action = 'cancel'
          and a.after ? 'cancelled_by'
        order by a.id desc
        limit 1
      ) c
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(c.after -> 'lines') = 'array'
          then c.after -> 'lines' else '[]'::jsonb end) l
      join platform.reservations r
        on r.id = (l.value ->> 'reservation_id')::uuid and r.id = any (v_was_ids)
      cross join lateral jsonb_array_elements_text(l.value -> 'unit_ids')
        with ordinality w(unit_id, ord)
    ) x;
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
                v_product_ids[v_i], v_location_ids[v_i], v_search[v_i])
            )
        ) then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'unit_taken', 'line', v_i - 1);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        -- Free, but owed to a reservation that is short: not this line's.
        v_demand := platform_private.shortage_demand(
          v_product_ids[v_i], v_location_ids[v_i], v_search[v_i]);
        if v_demand > 0 then
          select count(*) into v_free
          from platform_private.free_units(
            v_product_ids[v_i], v_location_ids[v_i], v_search[v_i]) f(id)
          where f.id <> all (v_exclude)
            and not exists (
              select 1 from unnest(v_pick_unit, v_pick_period) t(u, period)
              where t.u = f.id and t.period && v_search[v_i]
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

      -- A restore: the bikes it had, those that are free, before any other
      -- is looked for. Where a short reservation waits for a bike of this
      -- product, what is free is counted below instead.
      if v_restore then
        for v_i in 1..v_count loop
          continue when v_types[v_i] = 'service';
          continue when platform_private.shortage_demand(
            v_product_ids[v_i], v_location_ids[v_i], v_search[v_i]) > 0;
          select coalesce(array_agg(x.id order by x.ord), '{}') into v_units
          from (
            select w.u as id, w.ord
            from unnest(v_was_unit, v_was_line) with ordinality w(u, line, ord)
            join platform.units u on u.id = w.u and u.tenant_id = p_tenant_id
              and u.product_id = v_product_ids[v_i] and u.location_id = v_location_ids[v_i]
            where w.line = v_i
              and w.u <> all (v_exclude)
              and platform_private.unit_free_except(w.u, v_search[v_i], v_was_ids)
              and not exists (
                select 1 from unnest(v_pick_unit, v_pick_line) t(u, line)
                where t.u = w.u
                  and tstzrange(v_starts[t.line], v_ends[t.line], '[]')
                    && tstzrange(v_starts[v_i], v_ends[v_i], '[]')
              )
            order by w.ord
            limit v_quantities[v_i]
          ) x;
          v_pick_unit := v_pick_unit || v_units;
          v_pick_line := v_pick_line || array_fill(v_i, array[cardinality(v_units)]);
          v_pick_period := v_pick_period || array_fill(v_periods[v_i], array[cardinality(v_units)]);
        end loop;
      end if;

      -- Then best fit: the unit whose previous block ends closest before
      -- this window; then the one whose next block starts soonest after;
      -- then the lower lock key. A unit with no earlier block sorts last,
      -- so long gaps stay whole. A unit this order already takes for a
      -- rental time that overlaps or touches this line's is not picked
      -- again.
      for v_i in 1..v_count loop
        exit when v_draft;
        continue when v_types[v_i] = 'service' or v_i = any (v_named_line);
        -- A restore has some of them already.
        v_need := v_quantities[v_i];
        if v_restore then
          v_need := v_need - (select count(*) from unnest(v_pick_line) l where l = v_i);
          continue when v_need = 0;
        end if;
        -- What is free, less what short reservations are waiting for: the
        -- ones saved already, and this call's own earlier lines.
        v_demand := platform_private.shortage_demand(
            v_product_ids[v_i], v_location_ids[v_i], v_search[v_i])
          + coalesce((
            select sum(v_short[j])
            from generate_series(1, v_count) j
            where j <> v_i
              and v_product_ids[j] = v_product_ids[v_i]
              and v_location_ids[j] = v_location_ids[v_i]
              and v_periods[j] && v_search[v_i]
          ), 0);
        -- How many this line may take. With nothing owed to a short
        -- reservation that is all it asks for (the pick below can't return
        -- more units than are free), so the free units are only counted
        -- when something is owed: one read fewer for every other line,
        -- which is most of them.
        if v_demand > 0 then
          select count(*) into v_free
          from platform_private.free_units(
            v_product_ids[v_i], v_location_ids[v_i], v_search[v_i]) f(id)
          where f.id <> all (v_exclude)
            -- Only a unit this call picked already is looked for among the
            -- picks (stage 5: a 200-line order looked through every pick for
            -- every free unit of every line).
            and case when f.id = any (v_pick_unit) then not exists (
              select 1 from unnest(v_pick_unit, v_pick_period, v_pick_line) t(u, period, line)
              where t.u = f.id and (
                t.period && v_search[v_i]
                or tstzrange(v_starts[t.line], v_ends[t.line], '[]')
                  && tstzrange(v_starts[v_i], v_ends[v_i], '[]'))
            ) else true end
            and case when f.id = any (v_own_unit) then not exists (
              select 1 from unnest(v_own_unit, v_own_time) o(u, t)
              where o.u = f.id and o.t && tstzrange(v_starts[v_i], v_ends[v_i], '[]')
            ) else true end;
          v_take := least(v_need, greatest(v_free - v_demand, 0));
        else
          v_take := v_need;
        end if;
        -- The free units in best-fit order, worked out once per product,
        -- place and window in an attempt (stage 5): a group booking's lines
        -- share them, and nothing this pick does changes them (the blocks
        -- are written after it). Each line then takes the first ones no
        -- earlier line of this call has taken for a time that overlaps or
        -- touches its own.
        v_rank_now := v_product_ids[v_i]::text || '|' || v_location_ids[v_i]::text || '|'
          || v_search[v_i]::text;
        if v_rank_key is distinct from v_rank_now then
          select coalesce(array_agg(f.id
            order by before.ends desc nulls last, after.starts asc nulls last,
              hashtext(f.id::text), f.id), '{}')
          into v_ranked
          from platform_private.free_units(
            v_product_ids[v_i], v_location_ids[v_i], v_search[v_i]) f(id)
          left join lateral (
            select max(upper(b.period)) as ends
            from platform.unit_blocks b
            where b.unit_id = f.id and upper(b.period) <= lower(v_search[v_i])
          ) before on true
          left join lateral (
            select min(lower(b.period)) as starts
            from platform.unit_blocks b
            where b.unit_id = f.id and lower(b.period) >= upper(v_search[v_i])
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
                t.period && v_search[v_i]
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
        if cardinality(v_units) < v_need then
          if not v_overbook then
            v_refusal := jsonb_build_object('ok', false, 'reason', 'unavailable', 'line', v_i - 1);
            raise exception 'refused' using errcode = 'RSV03';
          end if;
          -- Overbooking: saved with the units it could get.
          v_short[v_i] := v_need - cardinality(v_units);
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
        -- Issue 119: priced as a draft, and still one (read under its row,
        -- before a hold that has run out is settled: a held order's charges
        -- are not a draft's); then the charges it replaces, as the caller
        -- saw them (money included).
        if v_reprice then
          select o.status into v_status from platform.orders o where o.id = v_order_id;
          if v_status <> 'draft' then
            v_refusal := jsonb_build_object('ok', false, 'reason', 'status_changed', 'line', null);
            raise exception 'refused' using errcode = 'RSV03';
          end if;
          v_reason := platform_private.replace_charges(
            p_tenant_id, v_order_id, p_request -> 'replace', true);
          if v_reason is not null then
            v_refusal := jsonb_build_object('ok', false, 'reason', v_reason, 'line', null);
            raise exception 'refused' using errcode = 'RSV03';
          end if;
        end if;
        -- A hold that has run out is settled first, by the clock, with
        -- every lock held; then this call carries on from the draft.
        perform platform_private.settle_order_hold(p_tenant_id, v_order_id, clock_timestamp());
        select o.status into v_status from platform.orders o where o.id = v_order_id;
        if v_restore then
          if v_status <> 'canceled' then
            v_refusal := jsonb_build_object('ok', false, 'reason', 'not_canceled', 'line', null);
            raise exception 'refused' using errcode = 'RSV03';
          end if;
          -- Restored and canceled again meanwhile: another cancel, other
          -- rentals and bikes.
          if not exists (
            select 1 from platform.orders o
            where o.id = v_order_id and o.canceled_at = v_found.canceled_at
              and o.customer_id is not distinct from v_customer_id
          ) then
            v_refusal := jsonb_build_object('ok', false, 'reason', 'try_again', 'line', null);
            raise exception 'refused' using errcode = 'RSV03';
          end if;
        elsif v_status <> 'draft' then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'not_draft', 'line', null);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        -- The order's own coupon, read again under its row.
        if not v_coupon_sent then
          select o.coupon_id, o.coupon_amount into v_recorded
          from platform.orders o where o.id = v_order_id;
          -- Issue 119: the draft's own coupon comes off (it holds no use):
          -- not taken again, and cleared from the order below.
          if v_coupon_off then
            if v_recorded.coupon_id is null then
              raise exception 'invalid_request' using errcode = '22023';
            end if;
            v_coupon_id := null;
            v_coupon_amount := null;
          elsif v_reprice and v_recorded.coupon_id is not null then
            -- Issue 119, the explicit-key rule, under the row (the check
            -- that counts): priced again with neither "coupon" nor
            -- "coupon_off" on an order with a coupon. Raised, so nothing
            -- this call did stays.
            raise exception 'invalid_request' using errcode = '22023';
          elsif v_recorded.coupon_id is not null and v_recorded.coupon_amount is not null then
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
          where n.tenant_id = p_tenant_id and n.order_id = v_order_id
            and case when v_restore
              then n.status = 'canceled' and n.canceled_at = v_found.canceled_at
              else n.status = 'draft' end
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
              and n.status = case when v_restore then 'canceled' else 'draft' end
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
            platform_private.unit_free_except(t.u, v_search[v_i], v_was_ids)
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
          from platform_private.marketplace_peaks(
            v_product_ids[v_i], tstzrange(v_starts[v_i], upper(v_search[v_i]), '[)')) k;
          -- This call's own earlier lines for the same product.
          select coalesce(sum(v_quantities[j]), 0)::integer into v_own
          from generate_series(1, v_i - 1) j
          where v_product_ids[j] = v_product_ids[v_i]
            and v_periods[j] && v_search[v_i];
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
        -- A restore keeps the price it had: the coupon it was given is not
        -- judged again. Its use is counted again, under this row.
        if not v_restore and (not found or not v_coupon.active or v_coupon.archived_at is not null
          or v_coupon.currency is distinct from v_currency
          or (v_coupon.kind = 'fixed' and v_coupon_amount > v_coupon.amount)
          -- "Accept coupons" off, or never saved: no code on any channel.
          -- A plain read: a booking never locks a pricing row.
          or not coalesce((
            select s.coupons_enabled from platform.pricing_settings s
            where s.tenant_id = p_tenant_id
          ), false))
        then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'coupon_not_valid', 'line', null);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        -- A limit per customer needs a customer to count (plan §5.1).
        if not v_restore and v_coupon.max_uses_per_customer is not null
          and v_customer_id is null
        then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'customer_needed', 'line', null);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        -- The uses, when the coupon has a limit to hold them to. A hold
        -- that has run out holds no use, swept yet or not.
        if not v_restore
          and (v_coupon.max_uses is not null or v_coupon.max_uses_per_customer is not null)
        then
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
      elsif v_restore then
        update platform.orders o
        set status = 'booked', cancelled_by = null, cancel_reason = null, cancel_note = null,
          no_show = false, canceled_at = null
        where o.id = v_order_id;
        update platform.rentals n set status = 'booked'
        where n.id = any (v_rental_ids);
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

        -- A restore after the start: what the canceled reservations kept of
        -- these bikes is part of the new blocks. Under the units' locks.
        if v_restore then
          delete from platform.unit_blocks b
          using unnest(v_pick_unit, v_pick_period) t(u, period)
          where b.unit_id = t.u and b.period && t.period and b.reservation_id = any (v_was_ids);
        end if;
        insert into platform.unit_blocks (tenant_id, unit_id, kind, period, reservation_id)
        select p_tenant_id, t.u, case when v_hold then 'hold' else 'allocation' end,
          t.period, v_reservation_ids[t.line]
        from unnest(v_pick_unit, v_pick_period, v_pick_line) t(u, period, line)
        order by hashtext(t.u::text), t.u;
      end if;

      -- 9. The charges and their lines; then the coupon's use, with the
      -- order's customer. The amounts are the quote's; the database does
      -- not work them out.
      if v_restore then
        -- The charges that cancel voided, opened again in one statement: the
        -- credit trigger runs once and sets the order's money against them.
        select coalesce(array_agg(c.id order by c.id), '{}') into v_open_again
        from platform.order_charges c
        where c.tenant_id = p_tenant_id and c.order_id = v_order_id and c.status = 'void'
          and c.voided_at = v_found.canceled_at;
        update platform.order_charges c set status = 'open' where c.id = any (v_open_again);
      elsif not v_existing then
        perform platform_private.store_charges(
          p_tenant_id, v_order_id, v_currency, p_request -> 'charges', v_rental_ids, v_count,
          true);
      elsif v_reprice then
        -- Issue 119: the draft's charges priced again: the ones they replace
        -- (voided when they hold no money), then the new ones, their lines
        -- naming any of the order's rentals by position.
        perform platform_private.replace_charges(
          p_tenant_id, v_order_id, p_request -> 'replace', true, true);
        perform platform_private.store_charges(
          p_tenant_id, v_order_id, v_currency, p_request -> 'charges',
          platform_private.order_rental_ids(p_tenant_id, v_order_id),
          cardinality(platform_private.order_rental_ids(p_tenant_id, v_order_id)), true, v_kinds);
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
              and (b.reservation_id is null or b.reservation_id <> all (v_was_ids))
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
    case when v_add then 'add' when v_draft then 'draft' when v_restore then 'restore'
      else 'reserve' end,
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
          'coupon_id', v_coupon_id, 'amount', v_coupon_amount::text)) end
      -- Issue 119: the draft's own coupon came off at Reserve or Hold.
      || case when v_coupon_off then jsonb_build_object('coupon_off', true) else '{}'::jsonb end
      -- A restore says that the order is booked again (one that comes back as
      -- a draft doesn't: restore_order()), and what came back.
      || case when v_restore then jsonb_build_object(
        'status', 'booked', 'rental_ids', to_jsonb(v_rental_ids),
        'charge_ids', to_jsonb(v_open_again)) else '{}'::jsonb end);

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

  return platform_private.order_answer(p_tenant_id, v_order_id)
    || case when v_restore then jsonb_build_object(
      'rental_ids', to_jsonb(v_rental_ids), 'charge_ids', to_jsonb(v_open_again))
      else '{}'::jsonb end;
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again', 'line', null);
end;
$function$;
revoke all on function platform_private.reserve_core(uuid, jsonb, jsonb, jsonb)
  from public, anon, authenticated, service_role;

-- 2. restore_order(): a booking of the shop's own page is reserved again -------------------------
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

-- 3. pick_up(): before the booked start ----------------------------------------------------------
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
  -- Before the booked start (20270101004030).
  v_early boolean := false;
  v_soon record;
  v_busy record;
  v_expired_products uuid[];
  v_expired_locations uuid[];
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if jsonb_typeof(v_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_request) loop
    if v_key not in ('rental_ids', 'location_id', 'checks', 'early') then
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

  -- The checks against what this call hands over, read above under the
  -- order's row (check-out PR 1).
  if v_checks is not null then
    if exists (
      select 1 from jsonb_array_elements(v_checks) c
      where not exists (
        select 1 from platform.rentals n
        where n.id = (c.value ->> 'rental_id')::uuid and n.id = any (v_rentals)
          and n.product_type = 'vehicle'
      )
    ) then
      return jsonb_build_object('ok', false, 'reason', 'check_mismatch');
    end if;
    -- A vehicle with no unit needs no entry: "blocked" says so below.
    if exists (
      select 1 from platform.reservations r
      join platform.unit_blocks b on b.reservation_id = r.id
      where r.id = any (v_target) and r.product_type = 'vehicle'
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
    set picked_up_at = v_now, picked_up_by = platform_private.app_uid()
    where n.id = any (v_rentals);

    -- What each vehicle showed (check-out PR 1).
    v_written := platform_private.write_checks(
      p_tenant_id, p_order_id, v_target, v_checks, 'out', 'pickup', v_now);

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
          else jsonb_build_object('checks', v_written) end);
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

-- 4. revert_pickup(): the block goes back to the booked start ------------------------------------
create or replace function platform.revert_pickup(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_ids uuid[] default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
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
  v_units uuid[];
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

  -- 2. Product-and-location locks; then the units' locks: a block that a
  -- pickup before the start opened earlier goes back to the booked start.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', v_pairs_p, v_pairs_l);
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
    update platform.unit_blocks b
    set period = tstzrange(lower(r.block_period), upper(b.period), '[)')
    from platform.reservations r
    where r.id = b.reservation_id and r.id = any (v_target)
      and lower(b.period) < lower(r.block_period)
      and (upper_inf(b.period) or upper(b.period) > lower(r.block_period));
    -- Its check-out records are voided (check-out PR 1). The odometer log and
    -- the vehicle keep the reading: it was read.
    update platform.inspections i
    set voided_at = clock_timestamp(), voided_by = platform_private.app_uid()
    where i.reservation_id = any (v_target) and i.kind = 'out' and i.voided_at is null;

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

-- 5. The end check -------------------------------------------------------------------------------
do $check$
declare
  v record;
begin
  for v in select * from (values
    ('platform_private.reserve_core(uuid,jsonb,jsonb,jsonb)',
      '647d1f335e581a88b727e750affe716b', false, false),
    ('platform.restore_order(uuid,uuid)',
      '4c8d53a0e81ca3dcfb89ba2c39dc7b4d', true, true),
    ('platform.pick_up(uuid,uuid,jsonb)',
      '9fb15585f8e5cb5318ae90db811d9b52', true, true),
    ('platform.revert_pickup(uuid,uuid,uuid[])',
      'aad3b3dc9978a83bba22e1fe55a09f11', true, false)) f(name, body, member, server)
  loop
    if not exists (
      select 1 from pg_proc p
      where p.oid = to_regprocedure(v.name) and md5(p.prosrc) = v.body and p.prosecdef
        and 'search_path=""' = any (p.proconfig) and 'lock_timeout=6s' = any (p.proconfig)
        and not has_function_privilege('anon', p.oid, 'execute')
        and has_function_privilege('authenticated', p.oid, 'execute') = v.member
        and has_function_privilege('service_role', p.oid, 'execute') = v.server
    ) then
      raise exception 'restore-early: % is not as wanted', v.name;
    end if;
  end loop;
end;
$check$;
