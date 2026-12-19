-- Issue 315 (https://github.com/fourjunipers/mango-works/issues/315; Mark,
-- 18 Dec 2026): follow-ups of PR 314. An added rental never gets the
-- booking's coupon, also when it is changed in one request with the booked
-- rental. The app (repriceBooking(), apps/platform/lib/order-changes.ts)
-- now prices the two parts apart and sends them as one request: at most one
-- booking charge (with the coupon's amount, as before) and the added
-- rental's charges as an "addition" (and its later months as "period"),
-- with no coupon on them. Example: A booked 3 days, 900 less a 10% coupon =
-- 810; B added for 3 days at 900; both moved a day: 810 + 900 = 1,710, the
-- coupon 90 (before: one booking charge of 1,620, the coupon 180).
--
-- change_rental_dates() is re-created from its latest definition
-- (20270101000700), md5-checked below. Two statements of its body change;
-- both read only the request and the order's row as before, ahead of any
-- lock.
--
-- 1. One rule for a coupon discount on a charge sent, in one scan of the
--    five places a charge keeps one: snapshot.discounts,
--    snapshot.quote.discounts, snapshot.lines[].discounts,
--    snapshot.quote.lines[].discounts, and each sent line's
--    snapshot.discounts. An entry whose "source" is "coupon" is refused
--    (invalid_request, 22023, nothing written):
--      * on any charge when the request carries "coupon_untouched" (the
--        kinds it takes: addition, period, difference). 20270101000700 read
--        the first two places only;
--      * WITHOUT THE KEY TOO, on a charge of kind "addition", and on a
--        "period" charge billing a rental that an addition sent beside it
--        bills (an added rental's later month). The two rental indexes
--        are compared as whole numbers, each read as json_whole() reads
--        one (a JSON number or a string of 1 to 18 digits): a null, a
--        missing key or anything else matches nothing, so two lines on no
--        rental are never "the same rental", and one index spelled 1 and
--        "1" is one index (review of PR 319). So the line of
--        20270101000700's header "Without the key the function is exactly as
--        before" no longer holds: without the key the function now also
--        refuses a coupon discount on an added rental's charge.
--    A returning-customer, staff or other discount is not touched: the rule
--    matches "source": "coupon" only. A booking charge, and a period charge
--    of a booked rental, carry the coupon as before. A paid added rental's
--    difference in a request without the key is not covered: nothing in the
--    request says whose difference it is. Nor is an added rental's later
--    month sent with no key and no addition beside it (not built; a
--    follow-up of issue 315): nothing in that request says the rental was
--    added.
--
-- 2. A coupon amount sent ("coupon_amount", whatever coupon key is beside
--    it) to an order that has no coupon at the check answers try_again,
--    nothing written, where 20270101000700 raised invalid_request: the
--    order's coupon came off between the app's read and the call (a race on
--    a value read before the locks answers a refusal the function already
--    gives). Every other mismatch there is invalid_request as before: no
--    amount and no key on an order with a coupon.
--
-- Locks: no lock added, moved or dropped. Both statements run before the
-- first lock and take none. No new lock taker and no new charge writer.
-- This migration locks no table: `create or replace function`, `revoke` and
-- `alter function` take catalog row locks only, so the opening block only
-- sets the 3-second lock timeout. The function sets lock_timeout 6s again.
-- It reads no time of its own.
--
-- Who may call: unchanged. `create or replace` keeps the owner and the ACL,
-- and nothing is granted here; the end check pins the grantees.
--
-- Deploy order (the reverse mix; tests/db/coupon-together.test.ts RM1, RM2,
-- tests/db/coupon-added.test.ts RM3): the request's shape does not change
-- and no key is added. The new app against the old body: its together
-- request (a booking charge, an addition, the coupon's amount) is saved the
-- same, 1,710. The old app (20270101000700's) against this body: its
-- together request (one booking charge of 1,620, the coupon 180) is saved
-- as before; it never sends an addition with a coupon discount (an added
-- rental changed alone is priced with no coupon), so rule 1 refuses none of
-- its requests. Release's app has no caller of this function.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

-- 0. The function is as 20270101000700 left it ----------------------------------------------------
do $guard$
declare
  v_name constant text := 'platform.change_rental_dates(uuid,uuid,jsonb)';
  v_md5 text;
begin
  if to_regprocedure(v_name) is null then
    raise exception '% is missing', v_name;
  end if;
  select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v_name);
  if v_md5 is distinct from '39d51342e31a4171420fe12602f43dc8' then
    raise exception '% is not the body 20270101000700 left (md5 %, expected %)',
      v_name, v_md5, '39d51342e31a4171420fe12602f43dc8';
  end if;
end;
$guard$;

-- 1. change_rental_dates() -----------------------------------------------------------------------
-- p_request: { "rentals": [ { "rental_id", "starts_at", "ends_at" } ],
--              "charges", "replace", "coupon_amount", "priced_as", "coupon_off",
--              "coupon_kept_as_booked", "coupon_dropped", "coupon_untouched" }
create or replace function platform.change_rental_dates(p_tenant_id uuid, p_order_id uuid, p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.order_caller(p_tenant_id, p_order_id, 'reserve', 'channel');
  v_key text;
  v_item jsonb;
  v_status text;
  v_currency text;
  -- The rentals that move, with their new dates and their dates as read.
  v_ids uuid[] := '{}';
  v_starts timestamptz[] := '{}';
  v_ends timestamptz[] := '{}';
  v_was_starts timestamptz[] := '{}';
  v_was_ends timestamptz[] := '{}';
  v_id uuid;
  v_start timestamptz;
  v_end timestamptz;
  v_row record;
  -- Their live reservations, and each one's new block period.
  v_res uuid[] := '{}';
  v_res_periods tstzrange[] := '{}';
  -- Their blocks: what each is now, and what it becomes.
  v_blocks uuid[] := '{}';
  v_block_res uuid[] := '{}';
  v_block_kind text[] := '{}';
  v_old_units uuid[] := '{}';
  v_old_periods tstzrange[] := '{}';
  v_new_units uuid[] := '{}';
  v_new_periods tstzrange[] := '{}';
  -- Each block's new rental time (both ends in), and the product and place
  -- its reservation named when the unit was chosen.
  v_new_times tstzrange[] := '{}';
  v_block_products uuid[] := '{}';
  v_block_locations uuid[] := '{}';
  v_time tstzrange;
  v_products uuid[] := '{}';
  v_locations uuid[] := '{}';
  v_period tstzrange;
  v_unit uuid;
  v_locked uuid[];
  v_reason text;
  v_i integer;
  -- The coupon, re-decided on the new dates.
  v_amount_sent boolean;
  v_coupon_amount bigint;
  v_coupon_id uuid;
  v_coupon_seen uuid;
  v_coupon record;
  v_priced_as text;
  -- Issue 243: the coupon comes off (the returning discount is bigger).
  v_coupon_off boolean;
  -- Issue 299: a held or booked order's coupon kept as booked (the shop's
  -- change set aside), or dropped (its own rules broken by the new dates).
  v_kept_as_booked boolean;
  v_dropped boolean;
  -- Issue 303: an added rental's change; the order's coupon left as it is.
  v_untouched boolean;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in (
      'rentals', 'charges', 'replace', 'coupon_amount', 'priced_as', 'coupon_off',
      'coupon_kept_as_booked', 'coupon_dropped', 'coupon_untouched'
    ) then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  -- Issue 133: the status the charges were priced under, "draft" or
  -- "booked" (any other status the edit accepts), required: left out it
  -- would silently price as before.
  if jsonb_typeof(p_request -> 'priced_as') is distinct from 'string'
    or (p_request ->> 'priced_as') not in ('draft', 'booked')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_priced_as := p_request ->> 'priced_as';
  v_amount_sent := p_request ? 'coupon_amount';
  v_coupon_amount := platform_private.json_whole(p_request, 'coupon_amount', 'invalid_request');
  if v_amount_sent and v_coupon_amount is not null and v_coupon_amount < 1 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  -- Issue 243 (Mark, 16 Dec 2026): "coupon_off" takes the coupon off the
  -- order, because the returning-customer discount is strictly bigger. It
  -- is a key of its own, never a bare null amount, which stays refused (an
  -- app sends that for an expired or used-up coupon too). Left out, or
  -- true: beside "coupon_amount": null, on a draft (a held or booked order
  -- keeps what it was booked with, Mark, 5 Dec 2026).
  v_coupon_off := p_request ? 'coupon_off';
  if v_coupon_off and (p_request -> 'coupon_off') is distinct from 'true'::jsonb then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_coupon_off and (p_request -> 'coupon_amount') is distinct from 'null'::jsonb then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_coupon_off and v_priced_as <> 'draft' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  -- Issue 299 (Mark, 17 Dec 2026): each true or left out, only as booked,
  -- never both, never beside coupon_off; kept with an amount, dropped with
  -- a null one.
  v_kept_as_booked := p_request ? 'coupon_kept_as_booked';
  v_dropped := p_request ? 'coupon_dropped';
  if v_kept_as_booked and (p_request -> 'coupon_kept_as_booked') is distinct from 'true'::jsonb then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_dropped and (p_request -> 'coupon_dropped') is distinct from 'true'::jsonb then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if (v_kept_as_booked or v_dropped) and (v_priced_as <> 'booked' or v_coupon_off) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_kept_as_booked and v_dropped then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_kept_as_booked and (jsonb_typeof(p_request -> 'coupon_amount') is distinct from 'string'
    and jsonb_typeof(p_request -> 'coupon_amount') is distinct from 'number')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_dropped and (p_request -> 'coupon_amount') is distinct from 'null'::jsonb then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  -- Issue 303 (Mark, 18 Dec 2026, Q1 A): true or left out, only as booked,
  -- never beside an amount or another coupon key.
  v_untouched := p_request ? 'coupon_untouched';
  if v_untouched and (p_request -> 'coupon_untouched') is distinct from 'true'::jsonb then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_untouched and (
    v_priced_as <> 'booked' or v_amount_sent or v_coupon_off or v_kept_as_booked or v_dropped
  ) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if jsonb_typeof(p_request -> 'rentals') is distinct from 'array'
    or jsonb_array_length(p_request -> 'rentals') not between 1 and 200
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_item in select e.value from jsonb_array_elements(p_request -> 'rentals') e loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    for v_key in select jsonb_object_keys(v_item) loop
      if v_key not in ('rental_id', 'starts_at', 'ends_at') then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end loop;
    v_id := platform_private.json_uuid(v_item, 'rental_id', 'invalid_request');
    v_start := platform_private.json_time(v_item, 'starts_at', 'invalid_request');
    v_end := platform_private.json_time(v_item, 'ends_at', 'invalid_request');
    if v_id is null or v_start is null or v_end is null or v_end <= v_start or v_id = any (v_ids) then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_ids := v_ids || v_id;
    v_starts := v_starts || v_start;
    v_ends := v_ends || v_end;
  end loop;
  perform platform_private.edit_charges(
    p_tenant_id, p_order_id, p_request, array['booking', 'period', 'addition', 'difference']);
  -- Issue 303: an added rental's charges alone, never a booking charge sent
  -- (edit_charges() has checked the shape of "charges" and "replace").
  if v_untouched and jsonb_typeof(p_request -> 'charges') = 'array' and exists (
    select 1 from jsonb_array_elements(p_request -> 'charges') e
    where jsonb_typeof(e.value) = 'object' and (e.value ->> 'kind') = 'booking'
  ) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  -- Issue 315 (Mark, 18 Dec 2026): one rule for a coupon discount on a
  -- charge sent, in one scan of the five places a charge keeps one
  -- (store_charges() never reads a snapshot's discounts). No entry whose
  -- "source" is "coupon":
  --   * on any charge under "coupon_untouched" (the kinds it takes:
  --     addition, period, difference);
  --   * on an addition, whatever the keys (an added rental never gets the
  --     booking's coupon, also when it is changed with the booked rental);
  --   * on a period charge billing a rental that an addition sent beside it
  --     bills (an added rental's later month in such a request).
  -- Each level's type is checked before it is read.
  if jsonb_typeof(p_request -> 'charges') = 'array' and exists (
    select 1
    from jsonb_array_elements(p_request -> 'charges') e
    cross join lateral (
      select
        case when jsonb_typeof(e.value) = 'object' then e.value ->> 'kind' end as kind,
        case
          when jsonb_typeof(e.value) = 'object' and jsonb_typeof(e.value -> 'lines') = 'array'
          then e.value -> 'lines'
          else '[]'::jsonb
        end as sent_lines,
        case
          when jsonb_typeof(e.value) = 'object' and jsonb_typeof(e.value -> 'snapshot') = 'object'
          then e.value -> 'snapshot'
        end as snap
    ) s
    cross join lateral (
      select case when jsonb_typeof(s.snap -> 'quote') = 'object' then s.snap -> 'quote' end as quote
    ) q
    cross join lateral (
      -- Place 1: snapshot.discounts.
      select d.value
      from jsonb_array_elements(
        case when jsonb_typeof(s.snap -> 'discounts') = 'array' then s.snap -> 'discounts' else '[]'::jsonb end
      ) d
      union all
      -- Place 2: snapshot.quote.discounts (a difference's quote).
      select d.value
      from jsonb_array_elements(
        case when jsonb_typeof(q.quote -> 'discounts') = 'array' then q.quote -> 'discounts' else '[]'::jsonb end
      ) d
      union all
      -- Place 3: snapshot.lines[].discounts.
      select d.value
      from jsonb_array_elements(
        case when jsonb_typeof(s.snap -> 'lines') = 'array' then s.snap -> 'lines' else '[]'::jsonb end
      ) l
      cross join lateral jsonb_array_elements(
        case
          when jsonb_typeof(l.value) = 'object' and jsonb_typeof(l.value -> 'discounts') = 'array'
          then l.value -> 'discounts'
          else '[]'::jsonb
        end
      ) d
      union all
      -- Place 4: snapshot.quote.lines[].discounts.
      select d.value
      from jsonb_array_elements(
        case when jsonb_typeof(q.quote -> 'lines') = 'array' then q.quote -> 'lines' else '[]'::jsonb end
      ) l
      cross join lateral jsonb_array_elements(
        case
          when jsonb_typeof(l.value) = 'object' and jsonb_typeof(l.value -> 'discounts') = 'array'
          then l.value -> 'discounts'
          else '[]'::jsonb
        end
      ) d
      union all
      -- Place 5: each sent line's snapshot.discounts.
      select d.value
      from jsonb_array_elements(s.sent_lines) l
      cross join lateral jsonb_array_elements(
        case
          when jsonb_typeof(l.value) = 'object' and jsonb_typeof(l.value -> 'snapshot') = 'object'
            and jsonb_typeof(l.value -> 'snapshot' -> 'discounts') = 'array'
          then l.value -> 'snapshot' -> 'discounts'
          else '[]'::jsonb
        end
      ) d
    ) d
    where jsonb_typeof(d.value) = 'object' and (d.value ->> 'source') = 'coupon'
      and (
        v_untouched
        or s.kind = 'addition'
        or (s.kind = 'period' and exists (
          select 1
          from jsonb_array_elements(s.sent_lines) pl
          cross join jsonb_array_elements(p_request -> 'charges') a
          cross join lateral jsonb_array_elements(
            case
              when jsonb_typeof(a.value) = 'object' and (a.value ->> 'kind') = 'addition'
                and jsonb_typeof(a.value -> 'lines') = 'array'
              then a.value -> 'lines'
              else '[]'::jsonb
            end
          ) al
          where jsonb_typeof(pl.value) = 'object' and jsonb_typeof(al.value) = 'object'
            -- The two rental indexes as whole numbers, each read as
            -- platform_private.json_whole() reads one: a JSON number or a
            -- string, of 1 to 18 digits. A JSON null, a missing key or
            -- anything else never matches (review of PR 319).
            and case
              when jsonb_typeof(pl.value -> 'rental') in ('number', 'string')
                and (pl.value ->> 'rental') ~ '^[0-9]{1,18}$'
                and jsonb_typeof(al.value -> 'rental') in ('number', 'string')
                and (al.value ->> 'rental') ~ '^[0-9]{1,18}$'
              then (pl.value ->> 'rental')::bigint = (al.value ->> 'rental')::bigint
              else false
            end
        ))
      )
  ) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  -- 1. Unlocked: the order, the rentals named, and the extras that follow.
  select o.status, o.coupon_id into v_status, v_coupon_seen from platform.orders o where o.id = p_order_id;
  if v_status not in ('draft', 'new', 'booked') then
    return jsonb_build_object('ok', false, 'reason', 'not_editable');
  end if;
  -- Issue 133, before any lock: still priced the way the request was.
  if (v_status = 'draft') is distinct from (v_priced_as = 'draft') then
    return jsonb_build_object('ok', false, 'reason', 'status_changed');
  end if;
  -- The coupon's amount, or "coupon_untouched" (issue 303): exactly one of
  -- the two when the order has a coupon, neither when it has none. The key
  -- on an order with no coupon is try_again: its coupon came off between
  -- the app's read and this one, and the app prices again (never a raised
  -- invalid_request, which would answer a race as a bad request). The same
  -- for a coupon amount sent, whatever coupon key is beside it (issue 315,
  -- Mark, 18 Dec 2026). Any other mismatch is a bad request: no amount and
  -- no key on an order with a coupon.
  if v_untouched then
    if v_coupon_seen is null then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
    end if;
  elsif v_amount_sent and v_coupon_seen is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  elsif v_amount_sent is distinct from (v_coupon_seen is not null) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  -- Issue 303: an added rental's charges alone, never a booking charge
  -- replaced (a charge's kind never changes after insert).
  if v_untouched and jsonb_typeof(p_request -> 'replace') = 'array' and exists (
    select 1
    from jsonb_array_elements(p_request -> 'replace') e
    join platform.order_charges c
      on c.id = (e.value ->> 'charge_id')::uuid and c.order_id = p_order_id
    where c.kind = 'booking'
  ) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if exists (
    select 1 from unnest(v_ids) t(id)
    where not exists (
      select 1 from platform.rentals n
      where n.id = t.id and n.tenant_id = p_tenant_id and n.order_id = p_order_id
        and n.status <> 'canceled'
    )
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  for v_row in
    select x.id, t.starts_at, t.ends_at
    from unnest(v_ids, v_starts, v_ends) t(id, starts_at, ends_at)
    join platform.rentals p on p.id = t.id
    join platform.rentals x on x.parent_rental_id = p.id
    where x.status <> 'canceled' and x.id <> all (v_ids)
      and x.starts_at = p.starts_at and x.ends_at = p.ends_at
    order by x.position
  loop
    v_ids := v_ids || v_row.id;
    v_starts := v_starts || v_row.starts_at;
    v_ends := v_ends || v_row.ends_at;
  end loop;
  select array_agg(n.starts_at order by t.ord), array_agg(n.ends_at order by t.ord)
  into v_was_starts, v_was_ends
  from unnest(v_ids) with ordinality t(id, ord)
  join platform.rentals n on n.id = t.id;

  if exists (
    select 1 from platform.reservations r
    where r.rental_id = any (v_ids) and r.state in ('out', 'returned')
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_editable');
  end if;

  -- 2. The new blocks, chosen before any lock: the same unit when free.
  if v_status <> 'draft' then
    for v_row in
      select r.id, r.product_id, r.location_id,
        tstzrange(t.starts_at - (r.starts_at - lower(r.block_period)),
          t.ends_at + (upper(r.block_period) - r.ends_at), '[)') as period
      from platform.reservations r
      join unnest(v_ids, v_starts, v_ends) t(id, starts_at, ends_at) on t.id = r.rental_id
      where r.state in ('held', 'reserved')
      order by r.id
    loop
      v_res := v_res || v_row.id;
      v_res_periods := v_res_periods || v_row.period;
      v_products := v_products || v_row.product_id;
      v_locations := v_locations || v_row.location_id;
    end loop;
    for v_row in
      select b.id, b.unit_id, b.kind, b.period, b.reservation_id, r.product_id, r.location_id,
        t.period as new_period, tstzrange(w.starts_at, w.ends_at, '[]') as new_time
      from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      join unnest(v_res, v_res_periods) t(id, period) on t.id = r.id
      join unnest(v_ids, v_starts, v_ends) w(id, starts_at, ends_at) on w.id = r.rental_id
      order by hashtext(b.unit_id::text), b.unit_id, b.id
    loop
      v_unit := null;
      v_time := v_row.new_time;
      -- Its own unit, unless another moving block already took it then, or
      -- the order has it at a time that overlaps or touches the new one
      -- (review of PR 100: a unit is on an order only once at such times).
      if platform_private.unit_free_except(v_row.unit_id, v_row.new_period, v_res)
        and not platform_private.unit_on_order(p_order_id, v_row.unit_id, v_time, v_res)
        and not exists (
          select 1 from unnest(v_new_units, v_new_periods, v_new_times) c(u, p, t)
          where c.u = v_row.unit_id and (c.p && v_row.new_period or c.t && v_time)
        )
      then
        v_unit := v_row.unit_id;
      else
        select f.id into v_unit
        from platform_private.free_units(v_row.product_id, v_row.location_id, v_row.new_period) f(id)
        where not exists (
          select 1 from unnest(v_new_units, v_new_periods, v_new_times) c(u, p, t)
          where c.u = f.id and (c.p && v_row.new_period or c.t && v_time)
        )
          and not platform_private.unit_on_order(p_order_id, f.id, v_time, v_res)
        order by hashtext(f.id::text), f.id
        limit 1;
      end if;
      if v_unit is null then
        return jsonb_build_object(
          'ok', false, 'reason', 'unavailable',
          'rental_id', (select r.rental_id from platform.reservations r where r.id = v_row.reservation_id));
      end if;
      v_blocks := v_blocks || v_row.id;
      v_block_res := v_block_res || v_row.reservation_id;
      v_block_kind := v_block_kind || v_row.kind;
      v_old_units := v_old_units || v_row.unit_id;
      v_old_periods := v_old_periods || v_row.period;
      v_new_units := v_new_units || v_unit;
      v_new_periods := v_new_periods || v_row.new_period;
      v_new_times := v_new_times || v_time;
      v_block_products := v_block_products || v_row.product_id;
      v_block_locations := v_block_locations || v_row.location_id;
    end loop;
  end if;

  -- 3. Locks: products and places, then the old and new units.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  perform platform_private.lock_units(v_old_units || v_new_units);

  -- 4. The order's row; a held order whose hold ran out is settled and kept.
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  if platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp()) then
    return jsonb_build_object('ok', false, 'reason', 'hold_expired');
  end if;

  -- 5. Read again: everything chosen before the locks.
  select o.status, o.currency, o.coupon_id into v_reason, v_currency, v_coupon_id
  from platform.orders o where o.id = p_order_id;
  -- Issue 133, under the order's row (after a run-out hold is settled):
  -- the status the charges were priced under, read again; nothing written.
  if v_reason in ('draft', 'new', 'booked')
    and (v_reason = 'draft') is distinct from (v_priced_as = 'draft')
  then
    return jsonb_build_object('ok', false, 'reason', 'status_changed');
  end if;
  if v_reason is distinct from v_status or exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) or exists (
    select 1
    from unnest(v_ids, v_was_starts, v_was_ends) t(id, starts_at, ends_at)
    left join platform.rentals n on n.id = t.id
    where n.id is null or n.status = 'canceled'
      or n.starts_at <> t.starts_at or n.ends_at <> t.ends_at
  ) or exists (
    select 1 from platform.reservations r
    where r.rental_id = any (v_ids) and r.state in ('held', 'reserved', 'out', 'returned')
      and (r.id <> all (v_res) or r.state not in ('held', 'reserved'))
  ) or (
    select count(*) from platform.unit_blocks b where b.reservation_id = any (v_res)
  ) <> cardinality(v_blocks) or exists (
    select 1
    from unnest(v_blocks, v_old_units, v_old_periods) t(id, u, p)
    left join platform.unit_blocks b on b.id = t.id
    where b.id is null or b.unit_id <> t.u or b.period <> t.p
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  -- Under the unit locks: each new place is still free (a booking of
  -- another order may have taken it before the locks); each unit is still
  -- the product and place its reservation names, as when it was chosen (a
  -- move_unit() needs the unit's lock: review of PR 100, fix 1); and the
  -- order still has it at no overlapping or touching time (fix 4).
  if exists (
    select 1 from unnest(v_new_units, v_new_periods) t(u, p)
    where not platform_private.unit_free_except(t.u, t.p, v_res)
  ) or exists (
    select 1
    from unnest(v_new_units, v_block_res, v_block_products, v_block_locations)
      t(u, r, product_id, location_id)
    join platform.reservations x on x.id = t.r
    where x.product_id <> t.product_id or x.location_id <> t.location_id
      or not exists (
        select 1 from platform.units u
        where u.id = t.u and u.product_id = t.product_id and u.location_id = t.location_id
      )
  ) or exists (
    select 1 from unnest(v_new_units, v_new_times) t(u, tm)
    where platform_private.unit_on_order(p_order_id, t.u, tm, v_res)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  v_reason := platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', true);
  if v_reason is not null then
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;
  -- The coupon as read before the locks (its amount was decided for it).
  if v_coupon_id is distinct from v_coupon_seen then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  -- Fable's review of PR 314, under the order's row: "coupon_untouched" only
  -- for an added rental's charges. No rental this call moves (those named
  -- and the extras that follow them) may have a line on an open booking
  -- charge, whatever the request sends or replaces.
  if v_untouched and exists (
    select 1
    from platform.order_lines l
    join platform.order_charges c on c.id = l.charge_id
    where l.order_id = p_order_id and l.rental_id = any (v_ids)
      and c.kind = 'booking' and c.status = 'open'
  ) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  perform 1 from platform.units u
  where u.id = any (v_old_units || v_new_units)
  order by u.id
  for key share;

  -- The coupon's row (class 3.5, after the unit rows), and under it whether
  -- the coupon still applies at the amount sent. Not under
  -- "coupon_untouched" (issue 303): the coupon is neither judged nor written.
  if v_coupon_id is not null and not v_untouched then
    select c.active, c.archived_at, c.currency, c.kind, c.amount into v_coupon
    from platform.coupons c where c.id = v_coupon_id
    for update;
    -- A coupon coming off is not checked: it is leaving. One kept as
    -- booked (issue 299) skips the shop's switch, archive and "Accept
    -- coupons"; its currency and a fixed coupon's cap are checked.
    if not (v_coupon_off or v_dropped) and (
      v_coupon_amount is null
      or v_coupon.currency is distinct from v_currency
      or (v_coupon.kind = 'fixed' and v_coupon_amount > v_coupon.amount)
      or (not v_kept_as_booked and (
        not v_coupon.active or v_coupon.archived_at is not null
        or not coalesce((
          select s.coupons_enabled from platform.pricing_settings s where s.tenant_id = p_tenant_id
        ), false)
      ))
    )
    then
      return jsonb_build_object('ok', false, 'reason', 'coupon_not_valid');
    end if;
  end if;

  -- 6. Write: rentals, reservations, blocks, then the charges.
  begin
    perform 1 from platform.rentals n where n.id = any (v_ids) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_res) order by r.id for update;
    update platform.rentals n
    set starts_at = t.starts_at, ends_at = t.ends_at
    from unnest(v_ids, v_starts, v_ends) t(id, starts_at, ends_at)
    where n.id = t.id;
    update platform.reservations r
    set starts_at = t.starts_at, ends_at = t.ends_at, block_period = p.period
    from unnest(v_ids, v_starts, v_ends) t(id, starts_at, ends_at),
      unnest(v_res, v_res_periods) p(id, period)
    where r.rental_id = t.id and r.id = p.id;
    if cardinality(v_blocks) > 0 then
      -- Holds that have run out on these products go first: their blocks
      -- would meet the new ones at the constraint.
      perform platform_private.expire_holds(p_tenant_id, v_products, v_locations, now());
      delete from platform.unit_blocks b where b.id = any (v_blocks);
      insert into platform.unit_blocks (tenant_id, unit_id, kind, period, reservation_id)
      select p_tenant_id, t.u, t.kind, t.p, t.r
      from unnest(v_new_units, v_new_periods, v_block_kind, v_block_res) t(u, p, kind, r)
      order by hashtext(t.u::text), t.u;
    end if;
    if v_coupon_off or v_dropped then
      -- A draft holds no use; one there is, is given back. A held or
      -- booked order's dropped coupon (issue 299) gives its use back the
      -- same way.
      update platform.coupon_redemptions x set released_at = now()
      where x.tenant_id = p_tenant_id and x.booking_id = p_order_id and x.released_at is null;
      update platform.orders o set coupon_id = null, coupon_amount = null where o.id = p_order_id;
    elsif v_coupon_id is not null and not v_untouched then
      update platform.coupon_redemptions x set amount = v_coupon_amount
      where x.tenant_id = p_tenant_id and x.booking_id = p_order_id and x.released_at is null;
      update platform.orders o set coupon_amount = v_coupon_amount where o.id = p_order_id;
    end if;
    perform platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', true, true);
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, p_request -> 'charges',
      platform_private.order_rental_ids(p_tenant_id, p_order_id),
      cardinality(platform_private.order_rental_ids(p_tenant_id, p_order_id)), true,
      array['booking', 'period', 'addition', 'difference']);
    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'change_dates', null,
      jsonb_build_object(
        'coupon_amount', case when v_coupon_id is not null and not v_untouched then to_jsonb(v_coupon_amount::text) end,
        'rentals', (
          select jsonb_agg(jsonb_build_object(
            'rental_id', t.id, 'starts_at', t.starts_at, 'ends_at', t.ends_at,
            'was_starts_at', w.starts_at, 'was_ends_at', w.ends_at) order by t.ord)
          from unnest(v_ids, v_starts, v_ends) with ordinality t(id, starts_at, ends_at, ord)
          join unnest(v_ids, v_was_starts, v_was_ends) w(id, starts_at, ends_at) on w.id = t.id),
        'units_changed', (
          select coalesce(jsonb_agg(jsonb_build_object('from', t.o, 'to', t.n)), '[]'::jsonb)
          from unnest(v_old_units, v_new_units) t(o, n) where t.o <> t.n))
        || case when v_coupon_off then jsonb_build_object('coupon_off', true) else '{}'::jsonb end
        || case when v_dropped then jsonb_build_object('coupon_dropped', true) else '{}'::jsonb end
        || case when v_kept_as_booked then jsonb_build_object('coupon_kept_as_booked', true) else '{}'::jsonb end
        || case when v_untouched then jsonb_build_object('coupon_untouched', true) else '{}'::jsonb end);
  exception
    when exclusion_violation then
      return jsonb_build_object('ok', false, 'reason', 'unit_taken');
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return platform_private.edit_answer(p_tenant_id, p_order_id)
    || jsonb_build_object(
      'units_changed', (select count(*) from unnest(v_old_units, v_new_units) t(o, n) where t.o <> t.n));
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.change_rental_dates(uuid, uuid, jsonb) from public, anon;
alter function platform.change_rental_dates(uuid, uuid, jsonb) set lock_timeout = '6s';

-- End check: security definer and volatile, with
-- exactly search_path "" and lock_timeout 6s, an ACL, EXECUTE only, and
-- exactly today's grantees: its owner and service_role, with authenticated
-- on Supabase or platform_server where that role exists (the new stack). No
-- PUBLIC, no anon, nobody else.
do $check$
declare
  v_name text;
  v_oid oid;
begin
  foreach v_name in array array['platform.change_rental_dates(uuid,uuid,jsonb)'] loop
    v_oid := to_regprocedure(v_name);
    if v_oid is null or not exists (
      select from pg_proc p
      where p.oid = v_oid
        and p.prosecdef
        and p.provolatile = 'v'
        and p.proconfig is not null
        and (select array_agg(c order by c) from unnest(p.proconfig) c)
          = array['lock_timeout=6s', 'search_path=""']
        and p.proacl is not null
        and not exists (
          select from aclexplode(p.proacl) a where a.privilege_type <> 'EXECUTE'
        )
        and (select array_agg(distinct
               case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end
               order by case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end)
             from aclexplode(p.proacl) a)
          = (select array_agg(r order by r)
             from unnest(array[
               pg_get_userbyid(p.proowner),
               'service_role',
               case when to_regrole('platform_server') is null then 'authenticated'
                 else 'platform_server' end
             ]) r)
    ) then
      raise exception '%: not a volatile definer, not pinned, or its grantees changed', v_name;
    end if;
  end loop;
end
$check$;
