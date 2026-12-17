-- Issue 119 (https://github.com/fourjunipers/mango-works/issues/119; Mark,
-- 16-17 Dec 2026): on Reserve or Hold of a draft the draft's discounts are
-- decided again, at today's prices. The app prices the draft again
-- (repriceBooking() with `reserve`, apps/platform/lib/order-changes.ts),
-- shows it, and Confirm sends what was shown (confirmReserve(),
-- lib/order-edit-confirm.ts): the charges, the charges they replace, how it
-- was priced, and the coupon kept (its amount) or taken off.
--
-- reserve_existing() and reserve_core() are re-created from their latest
-- definitions, md5-checked below (reserve_existing: 20261125000100, its
-- only body; reserve_core: 20261202000100, its latest), with three optional
-- keys for hold_order() and reserve_order(), with the meanings they have on
-- change_rental_dates() (20261227000100, 20270101000200):
--   * "priced_as": "draft" and nothing else. With it, "charges" (an array)
--     and "replace" (an array) are required; without it neither is taken
--     on a Reserve or Hold, as before. An order that is not a draft is
--     answered status_changed before any lock, a run-out hold included
--     (nothing written), and again under the order's row, before a run-out
--     hold is settled (the settlement after the loop is kept, as for any
--     refusal); then the charges replaced are checked as an addition's are
--     (charges_changed). Before any lock, edit_charges() sets each
--     rental's staff price change rule from the charges replaced and
--     checks the charges, as the stage 5 edits do.
--     In step 9 they are replaced and the new ones stored, their lines
--     naming the order's rentals by position (kinds booking, period,
--     addition, difference), as change_rental_dates() stores them.
--   * "coupon_off": true, only beside "priced_as" and with no coupon sent:
--     the draft's own coupon lost to a strictly bigger returning-customer
--     discount. Its coupon is not taken again and the order's coupon_id and
--     coupon_amount are cleared (step 7's update, as for an order with no
--     coupon). A draft holds no use, so there is none to release and no
--     coupon row is taken. Read under the order's row, an order with no
--     coupon is invalid_request. The audit detail says coupon_off.
--   * A coupon kept is sent as "coupon": { coupon_id, amount }, the key
--     the functions already take; it is checked again under its row as
--     before (coupon_not_valid, coupon_used_up) and its use written with
--     the order.
--   * The explicit-key rule (Fable's review of PR 292; Mark, 17 Dec 2026):
--     with "priced_as", an order with a recorded coupon must be sent
--     exactly one of "coupon" (what it takes now) or "coupon_off"; neither
--     is invalid_request, with nothing written, and the recorded coupon is
--     never taken again at the amount it was saved at. Checked before the
--     locks from the order as read then, and under the order's row, which
--     is the check that counts. The app answers coupon_not_valid, nothing
--     sent, when the draft's own coupon is not applied for any reason but
--     a bigger returning-customer discount (it takes nothing today, or its
--     own rules refuse it).
-- Anything else is invalid_request, before any lock, with nothing written.
-- Without the keys each function is exactly as before: release's app
-- sends none, and the draft's saved charges and coupon are reserved or
-- held as they stand.
--
-- Locks: no lock is added or moved. The charges are written in class 3.9
-- (root CLAUDE.md), under the order's row that reserve_core() already takes
-- in its attempt for an order there is (class 3.1), after the coupon's row
-- and the reservations and blocks; apply_order_credit() finds that row
-- held. No new lock taker and no new charge writer: reserve_core() is in
-- lock-takers.test.ts and charge-writers.test.ts already. This migration
-- locks no table: `create or replace function`, `revoke` and `alter
-- function` take catalog row locks only.
--
-- Who may call: unchanged. `create or replace` keeps the owner and the ACL,
-- and nothing is granted here; the end check pins both functions' grantees
-- (their owner only) and settings.
--
-- Deploy order (Mark, 17 Dec 2026, Q5): the new app sends the keys on every
-- Reserve and Hold, so against the old functions every Reserve of a draft
-- is refused invalid_request with nothing written until this migration is
-- pushed (tests/db/reserve-discounts.test.ts, the reverse mix). The app on
-- release against these functions: as before.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

-- 0. The functions are as their latest migrations left them --------------------------------------
do $guard$
declare
  v_expected constant jsonb := jsonb_build_object(
    'platform_private.reserve_existing(uuid,uuid,text,jsonb)', '66e6b5c6b8f76b5ca9498e6dafa33dba',
    'platform_private.reserve_core(uuid,jsonb,jsonb,jsonb)', 'cb2562c39d5104d6a1b38f5ad4205933');
  v_name text;
  v_md5 text;
begin
  for v_name in select jsonb_object_keys(v_expected) loop
    if to_regprocedure(v_name) is null then
      raise exception '% is missing', v_name;
    end if;
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v_name);
    if v_md5 is distinct from v_expected ->> v_name then
      raise exception '% is not the body its latest migration left (md5 %, expected %)',
        v_name, v_md5, v_expected ->> v_name;
    end if;
  end loop;
end;
$guard$;

-- 1. reserve_existing()
create or replace function platform_private.reserve_existing(
  p_tenant_id uuid,
  p_order_id uuid,
  p_action text,
  p_request jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_key text;
  v_rentals jsonb;
begin
  if p_order_id is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if p_request is not null and jsonb_typeof(p_request) <> 'null' then
    if jsonb_typeof(p_request) <> 'object' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    -- Issue 119: a draft priced again at Reserve or Hold also sends its
    -- charges, the charges they replace, how it was priced and whether the
    -- coupon comes off; reserve_core() checks them.
    for v_key in select jsonb_object_keys(p_request) loop
      if v_key not in ('coupon', 'charges', 'replace', 'priced_as', 'coupon_off') then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end loop;
  end if;

  -- The rentals as booked, in their own order. Read unlocked: reserve_core()
  -- reads them again under the order's row and answers try_again if they
  -- changed.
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
          and m.status <> 'canceled' and m.position < parent.position
      )) end
    order by n.position)
  into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status <> 'canceled';

  if v_rentals is null then
    -- No such order, or another shop's; or an order with nothing to take.
    if not exists (
      select 1 from platform.orders o where o.id = p_order_id and o.tenant_id = p_tenant_id
    ) then
      -- reserve_core() answers not_allowed before not_found, as for any order.
      return platform_private.reserve_core(
        p_tenant_id, jsonb_build_object('id', p_order_id),
        '[{}]'::jsonb, jsonb_build_object('action', p_action));
    end if;
    if not platform_private.has_role(p_tenant_id, platform_private.booking_roles('reserve'))
      and platform_private.app_role() is distinct from 'service_role'
    then
      return jsonb_build_object('ok', false, 'reason', 'not_allowed', 'line', null);
    end if;
    return jsonb_build_object('ok', false, 'reason', 'nothing_to_reserve', 'line', null);
  end if;

  return platform_private.reserve_core(
    p_tenant_id,
    jsonb_build_object('id', p_order_id),
    v_rentals,
    jsonb_build_object('action', p_action)
      || case when p_request ? 'coupon'
        then jsonb_build_object('coupon', p_request -> 'coupon') else '{}'::jsonb end
      -- Issue 119: the other keys, only those sent and each as it was sent.
      || case when jsonb_typeof(p_request) = 'object'
        then p_request - 'coupon' else '{}'::jsonb end);
end;
$function$;

revoke all on function platform_private.reserve_existing(uuid, uuid, text, jsonb)
  from public, anon, authenticated;

-- 2. reserve_core()
create or replace function platform_private.reserve_core(
  p_tenant_id uuid,
  p_order jsonb,
  p_rentals jsonb,
  p_request jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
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
  v_periods tstzrange[] := '{}';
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
  -- The shop's default buffers, for a vehicle with none of its own.
  v_shop_before integer;
  v_shop_after integer;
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
    or v_action not in ('hold', 'reserve', 'draft', 'add')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_add := v_action = 'add';
  v_hold := v_action = 'hold';
  v_draft := v_action = 'draft';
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
  if v_reprice and not v_existing then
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
      o.coupon_id, o.coupon_amount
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
  -- the phone are a signed-in member's. Neither may use the other's.
  if (v_online and not v_service) or (not v_online and not v_staff) then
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
  select t.allow_overbooking and not v_online, t.hold_minutes,
    t.buffer_before_minutes, t.buffer_after_minutes, t.currency
  into v_overbook, v_hold_minutes, v_shop_before, v_shop_after, v_currency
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
    select p.id, p.type, p.tracking, p.buffer_before_minutes, p.buffer_after_minutes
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

    -- The window, widened by the product's own buffers, else for a vehicle
    -- the shop's default buffers, else not at all.
    v_periods[v_i] := tstzrange(
      v_starts[v_i] - make_interval(mins => coalesce(
        v_product.buffer_before_minutes,
        case when v_product.type = 'vehicle' then v_shop_before end, 0)),
      v_ends[v_i] + make_interval(mins => coalesce(
        v_product.buffer_after_minutes,
        case when v_product.type = 'vehicle' then v_shop_after end, 0)),
      '[)');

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
                v_product_ids[v_i], v_location_ids[v_i], v_periods[v_i])
            )
        ) then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'unit_taken', 'line', v_i - 1);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        -- Free, but owed to a reservation that is short: not this line's.
        v_demand := platform_private.shortage_demand(
          v_product_ids[v_i], v_location_ids[v_i], v_periods[v_i]);
        if v_demand > 0 then
          select count(*) into v_free
          from platform_private.free_units(
            v_product_ids[v_i], v_location_ids[v_i], v_periods[v_i]) f(id)
          where f.id <> all (v_exclude)
            and not exists (
              select 1 from unnest(v_pick_unit, v_pick_period) t(u, period)
              where t.u = f.id and t.period && v_periods[v_i]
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

      -- Then best fit: the unit whose previous block ends closest before
      -- this window; then the one whose next block starts soonest after;
      -- then the lower lock key. A unit with no earlier block sorts last,
      -- so long gaps stay whole. A unit this order already takes for a
      -- rental time that overlaps or touches this line's is not picked
      -- again.
      for v_i in 1..v_count loop
        exit when v_draft;
        continue when v_types[v_i] = 'service' or v_i = any (v_named_line);
        -- What is free, less what short reservations are waiting for: the
        -- ones saved already, and this call's own earlier lines.
        v_demand := platform_private.shortage_demand(
            v_product_ids[v_i], v_location_ids[v_i], v_periods[v_i])
          + coalesce((
            select sum(v_short[j])
            from generate_series(1, v_count) j
            where j <> v_i
              and v_product_ids[j] = v_product_ids[v_i]
              and v_location_ids[j] = v_location_ids[v_i]
              and v_periods[j] && v_periods[v_i]
          ), 0);
        -- How many this line may take. With nothing owed to a short
        -- reservation that is all it asks for (the pick below can't return
        -- more units than are free), so the free units are only counted
        -- when something is owed: one read fewer for every other line,
        -- which is most of them.
        if v_demand > 0 then
          select count(*) into v_free
          from platform_private.free_units(
            v_product_ids[v_i], v_location_ids[v_i], v_periods[v_i]) f(id)
          where f.id <> all (v_exclude)
            -- Only a unit this call picked already is looked for among the
            -- picks (stage 5: a 200-line order looked through every pick for
            -- every free unit of every line).
            and case when f.id = any (v_pick_unit) then not exists (
              select 1 from unnest(v_pick_unit, v_pick_period, v_pick_line) t(u, period, line)
              where t.u = f.id and (
                t.period && v_periods[v_i]
                or tstzrange(v_starts[t.line], v_ends[t.line], '[]')
                  && tstzrange(v_starts[v_i], v_ends[v_i], '[]'))
            ) else true end
            and case when f.id = any (v_own_unit) then not exists (
              select 1 from unnest(v_own_unit, v_own_time) o(u, t)
              where o.u = f.id and o.t && tstzrange(v_starts[v_i], v_ends[v_i], '[]')
            ) else true end;
          v_take := least(v_quantities[v_i], greatest(v_free - v_demand, 0));
        else
          v_take := v_quantities[v_i];
        end if;
        -- The free units in best-fit order, worked out once per product,
        -- place and window in an attempt (stage 5): a group booking's lines
        -- share them, and nothing this pick does changes them (the blocks
        -- are written after it). Each line then takes the first ones no
        -- earlier line of this call has taken for a time that overlaps or
        -- touches its own.
        v_rank_now := v_product_ids[v_i]::text || '|' || v_location_ids[v_i]::text || '|'
          || v_periods[v_i]::text;
        if v_rank_key is distinct from v_rank_now then
          select coalesce(array_agg(f.id
            order by before.ends desc nulls last, after.starts asc nulls last,
              hashtext(f.id::text), f.id), '{}')
          into v_ranked
          from platform_private.free_units(
            v_product_ids[v_i], v_location_ids[v_i], v_periods[v_i]) f(id)
          left join lateral (
            select max(upper(b.period)) as ends
            from platform.unit_blocks b
            where b.unit_id = f.id and upper(b.period) <= lower(v_periods[v_i])
          ) before on true
          left join lateral (
            select min(lower(b.period)) as starts
            from platform.unit_blocks b
            where b.unit_id = f.id and lower(b.period) >= upper(v_periods[v_i])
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
                t.period && v_periods[v_i]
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
        if cardinality(v_units) < v_quantities[v_i] then
          if not v_overbook then
            v_refusal := jsonb_build_object('ok', false, 'reason', 'unavailable', 'line', v_i - 1);
            raise exception 'refused' using errcode = 'RSV03';
          end if;
          -- Overbooking: saved with the units it could get.
          v_short[v_i] := v_quantities[v_i] - cardinality(v_units);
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
        if v_status <> 'draft' then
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
          where n.tenant_id = p_tenant_id and n.order_id = v_order_id and n.status = 'draft'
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
              and n.status = 'draft'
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
            platform_private.unit_free_except(t.u, v_periods[v_i], '{}')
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
          from platform_private.marketplace_peaks(v_product_ids[v_i], v_periods[v_i]) k;
          -- This call's own earlier lines for the same product.
          select coalesce(sum(v_quantities[j]), 0)::integer into v_own
          from generate_series(1, v_i - 1) j
          where v_product_ids[j] = v_product_ids[v_i]
            and v_periods[j] && v_periods[v_i];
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
        if not found or not v_coupon.active or v_coupon.archived_at is not null
          or v_coupon.currency is distinct from v_currency
          or (v_coupon.kind = 'fixed' and v_coupon_amount > v_coupon.amount)
          -- "Accept coupons" off, or never saved: no code on any channel.
          -- A plain read: a booking never locks a pricing row.
          or not coalesce((
            select s.coupons_enabled from platform.pricing_settings s
            where s.tenant_id = p_tenant_id
          ), false)
        then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'coupon_not_valid', 'line', null);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        -- A limit per customer needs a customer to count (plan §5.1).
        if v_coupon.max_uses_per_customer is not null and v_customer_id is null then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'customer_needed', 'line', null);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        -- The uses, when the coupon has a limit to hold them to. A hold
        -- that has run out holds no use, swept yet or not.
        if v_coupon.max_uses is not null or v_coupon.max_uses_per_customer is not null then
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

        insert into platform.unit_blocks (tenant_id, unit_id, kind, period, reservation_id)
        select p_tenant_id, t.u, case when v_hold then 'hold' else 'allocation' end,
          t.period, v_reservation_ids[t.line]
        from unnest(v_pick_unit, v_pick_period, v_pick_line) t(u, period, line)
        order by hashtext(t.u::text), t.u;
      end if;

      -- 9. The charges and their lines; then the coupon's use, with the
      -- order's customer. The amounts are the quote's; the database does
      -- not work them out.
      if not v_existing then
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
    case when v_add then 'add' when v_draft then 'draft' else 'reserve' end,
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
      || case when v_coupon_off then jsonb_build_object('coupon_off', true) else '{}'::jsonb end);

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

  return platform_private.order_answer(p_tenant_id, v_order_id);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again', 'line', null);
end;
$function$;

revoke all on function platform_private.reserve_core(uuid, jsonb, jsonb, jsonb)
  from public, anon, authenticated;
alter function platform_private.reserve_core(uuid, jsonb, jsonb, jsonb) set lock_timeout = '6s';

-- End check: both security definer and volatile, with exactly their
-- settings (reserve_core: search_path "" and lock_timeout 6s;
-- reserve_existing: search_path ""), an ACL, EXECUTE only, and their owner
-- the only grantee. No PUBLIC, no anon, no authenticated, nobody else.
do $check$
declare
  v_pins constant jsonb := jsonb_build_object(
    'platform_private.reserve_existing(uuid,uuid,text,jsonb)', jsonb_build_array('search_path=""'),
    'platform_private.reserve_core(uuid,jsonb,jsonb,jsonb)', jsonb_build_array('lock_timeout=6s', 'search_path=""'));
  v_name text;
  v_oid oid;
begin
  for v_name in select jsonb_object_keys(v_pins) loop
    v_oid := to_regprocedure(v_name);
    if v_oid is null or not exists (
      select from pg_proc p
      where p.oid = v_oid
        and p.prosecdef
        and p.provolatile = 'v'
        and p.proconfig is not null
        and (select array_agg(c order by c) from unnest(p.proconfig) c)
          = (select array_agg(c order by c) from jsonb_array_elements_text(v_pins -> v_name) c)
        and p.proacl is not null
        and not exists (
          select from aclexplode(p.proacl) a where a.privilege_type <> 'EXECUTE'
        )
        and (select array_agg(distinct
               case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end)
             from aclexplode(p.proacl) a)
          = array[pg_get_userbyid(p.proowner)]
    ) then
      raise exception '%: not a volatile definer, not pinned, or its grantees changed', v_name;
    end if;
  end loop;
end
$check$;
