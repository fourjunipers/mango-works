-- Issue 320, item 1 (https://github.com/fourjunipers/mango-works/issues/320;
-- Mark, 19 Dec 2026): Change coupon on a held order that has an added
-- rental prices the booked part alone with the new coupon. The added
-- rental never gets the booking's coupon. The app (repriceBooking(),
-- apps/platform/lib/order-changes.ts) now re-prices and sends the booked
-- part only: the added rental's charge is not replaced and not sent, and
-- keeps its id, kind, price and payments. Example: A held 3 days, 900 less
-- a 10% coupon = 810; B added for 3 days at 900; swapped for a 20% coupon:
-- 720 + 900 = 1,620, the coupon 180 (before: one booking charge of 1,440,
-- the coupon 360).
--
-- swap_order_coupon() is re-created from its latest definition
-- (20261227000100), md5-checked below. One statement is added to its body,
-- straight after edit_charges() has checked the shape of "charges" and
-- "replace" (edit_charges() reads, and takes no lock), ahead of the
-- function's own first read of the order and of every lock. It reads the
-- request only.
--
-- The rule, as change_rental_dates() has it since 20270101000800, in one
-- scan of the five places a charge keeps a discount: snapshot.discounts,
-- snapshot.quote.discounts, snapshot.lines[].discounts,
-- snapshot.quote.lines[].discounts, and each sent line's
-- snapshot.discounts. An entry whose "source" is "coupon" is refused
-- (invalid_request, 22023, nothing written):
--   * on a charge of kind "addition";
--   * on a "period" charge billing a rental that an addition sent beside it
--     bills (an added rental's later month). The two rental indexes are
--     compared as whole numbers, each read as json_whole() reads one (a
--     JSON number or a string of 1 to 18 digits): a null, a missing key or
--     anything else matches nothing, so two lines on no rental are never
--     "the same rental", and one index spelled 1 and "1" is one index.
-- A returning-customer, staff or other discount is not touched: the rule
-- matches "source": "coupon" only. A booking charge, and a period charge of
-- a booked rental, carry the coupon as before.
--
-- What the function does NOT enforce (Mark, 19 Dec 2026, Q6): which
-- rentals a booking charge may bill. A request that sends the whole order
-- as one booking charge with the coupon on every line (the app before this
-- fix) is saved as before; the split is the app's. Nor is a paid added
-- rental's difference covered: nothing in the request says whose
-- difference it is.
--
-- Locks: no lock added, moved or dropped. The statement runs before the
-- first lock and takes none. No new lock taker, no new charge writer and
-- no new price writer. This migration locks no table: `create or replace
-- function`, `revoke` and `alter function` take catalog row locks only, so
-- the opening block only sets the 3-second lock timeout. The function sets
-- lock_timeout 6s again. It reads no time of its own.
--
-- Who may call: unchanged. `create or replace` keeps the owner and the ACL,
-- and nothing is granted here; the end check pins the grantees.
--
-- Deploy order (the reverse mix; tests/db/coupon-swap.test.ts RM1, RM2,
-- W3): the request's shape does not change and no key is added. The new
-- app against the old body: its request (the booked part's charges alone,
-- the coupon's amount) is saved the same, 1,620. The old app against this
-- body: its request (one booking charge of 1,440 billing both rentals, the
-- coupon 360) is saved as before; it never sends an addition in a swap, so
-- the rule refuses none of its requests. Release's app has no caller of
-- this function.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

-- 0. The function is as 20261227000100 left it ----------------------------------------------------
do $guard$
declare
  v_name constant text := 'platform.swap_order_coupon(uuid,uuid,jsonb)';
  v_md5 text;
begin
  if to_regprocedure(v_name) is null then
    raise exception '% is missing', v_name;
  end if;
  select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v_name);
  if v_md5 is distinct from '70096561604cc4f648d2f607f3dd6a3d' then
    raise exception '% is not the body 20261227000100 left (md5 %, expected %)',
      v_name, v_md5, '70096561604cc4f648d2f607f3dd6a3d';
  end if;
end;
$guard$;

-- 1. swap_order_coupon() -------------------------------------------------------------------------
-- p_request: { "coupon", "charges", "replace", "priced_as" }
create or replace function platform.swap_order_coupon(p_tenant_id uuid, p_order_id uuid, p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.order_caller(p_tenant_id, p_order_id, 'reserve', 'channel');
  v_key text;
  v_coupon_id uuid;
  v_amount bigint;
  v_found record;
  v_status text;
  v_order record;
  v_locked uuid[];
  v_old uuid;
  v_coupon record;
  v_uses record;
  v_reason text;
  v_priced_as text;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_request is null or jsonb_typeof(p_request) <> 'object' or not p_request ? 'coupon' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('coupon', 'charges', 'replace', 'priced_as') then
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
  if jsonb_typeof(p_request -> 'coupon') <> 'null' then
    if jsonb_typeof(p_request -> 'coupon') <> 'object' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    for v_key in select jsonb_object_keys(p_request -> 'coupon') loop
      if v_key not in ('coupon_id', 'amount') then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end loop;
    v_coupon_id := platform_private.json_uuid(p_request -> 'coupon', 'coupon_id', 'invalid_request');
    v_amount := platform_private.json_whole(p_request -> 'coupon', 'amount', 'invalid_request');
    if v_coupon_id is null or v_amount is null or v_amount < 1 then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  perform platform_private.edit_charges(
    p_tenant_id, p_order_id, p_request, array['booking', 'period', 'addition', 'difference']);
  -- Issue 320 (Mark, 19 Dec 2026): an added rental never gets the booking's
  -- coupon, on a coupon swap either. One scan of the five places a charge
  -- sent keeps a discount (store_charges() never reads a snapshot's
  -- discounts), as change_rental_dates() has it since 20270101000800. No
  -- entry whose "source" is "coupon":
  --   * on an addition;
  --   * on a period charge billing a rental that an addition sent beside it
  --     bills (an added rental's later month).
  -- Each level's type is checked before it is read. It reads the request
  -- only and takes no lock.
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
        s.kind = 'addition'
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
  select o.status, o.channel into v_found from platform.orders o where o.id = p_order_id;
  if v_coupon_id is not null and (v_found.channel = 'api' or not exists (
    select 1 from platform.coupons c where c.id = v_coupon_id and c.tenant_id = p_tenant_id
  )) then
    return jsonb_build_object('ok', false, 'reason', 'coupon_not_valid');
  end if;
  if v_found.status not in ('new', 'draft') then
    return jsonb_build_object('ok', false, 'reason', 'not_editable');
  end if;
  -- Issue 133, before any lock: still priced the way the request was.
  if (v_found.status = 'draft') is distinct from (v_priced_as = 'draft') then
    return jsonb_build_object('ok', false, 'reason', 'status_changed');
  end if;

  -- Locks: the order's live reservations' products and places; no unit.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  if platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp()) then
    return jsonb_build_object('ok', false, 'reason', 'hold_expired');
  end if;
  select o.status, o.customer_id, o.currency into v_order
  from platform.orders o where o.id = p_order_id;
  v_status := v_order.status;
  -- Issue 133, under the order's row (after a run-out hold is settled):
  -- the status the charges were priced under, read again; nothing written.
  if v_status in ('draft', 'new', 'booked')
    and (v_status = 'draft') is distinct from (v_priced_as = 'draft')
  then
    return jsonb_build_object('ok', false, 'reason', 'status_changed');
  end if;
  if v_status is distinct from v_found.status or exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  v_reason := platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', true);
  if v_reason is not null then
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;

  -- Both coupons' rows, old and new, in id order (plan §4.2, class 3.5).
  select x.coupon_id into v_old
  from platform.coupon_redemptions x
  where x.tenant_id = p_tenant_id and x.booking_id = p_order_id and x.released_at is null
  order by x.id limit 1;
  perform 1 from platform.coupons c
  where c.id in (v_old, v_coupon_id)
  order by c.id
  for update;

  begin
    -- The old use first.
    update platform.coupon_redemptions x set released_at = now()
    where x.tenant_id = p_tenant_id and x.booking_id = p_order_id and x.released_at is null;
    if v_coupon_id is not null then
      select c.active, c.archived_at, c.currency, c.kind, c.amount,
        c.max_uses, c.max_uses_per_customer, c.with_returning_discount
      into v_coupon
      from platform.coupons c where c.id = v_coupon_id;
      if not v_coupon.active or v_coupon.archived_at is not null
        or v_coupon.currency is distinct from v_order.currency
        or (v_coupon.kind = 'fixed' and v_amount > v_coupon.amount)
        or not coalesce((
          select s.coupons_enabled from platform.pricing_settings s where s.tenant_id = p_tenant_id
        ), false)
      then
        raise exception 'coupon_not_valid' using errcode = 'P0001';
      end if;
      -- Stage 12 (Mark, 5 Dec 2026, option A): the booking took the
      -- returning-customer discount, so a coupon that can't be combined
      -- with it is refused; the order keeps the discount. Read under the
      -- order's row, after the coupon rows; the sub-transaction undoes the
      -- old use given back above, so nothing is written.
      -- Held orders only: a draft is not a booking yet.
      if v_status = 'new' and not v_coupon.with_returning_discount
        and platform_private.took_returning_discount(p_tenant_id, p_order_id)
      then
        raise exception 'coupon_not_combinable_with_returning' using errcode = 'RSV05';
      end if;
      if v_status = 'new' then
        if v_coupon.max_uses_per_customer is not null and v_order.customer_id is null then
          raise exception 'customer_needed' using errcode = 'P0001';
        end if;
        if v_coupon.max_uses is not null or v_coupon.max_uses_per_customer is not null then
          select u.total, u.customer into v_uses
          from platform_private.coupon_uses(v_coupon_id, v_order.customer_id, null) u;
          if v_uses.total >= v_coupon.max_uses
            or v_uses.customer >= v_coupon.max_uses_per_customer
          then
            raise exception 'coupon_used_up' using errcode = 'P0001';
          end if;
        end if;
        insert into platform.coupon_redemptions (
          tenant_id, coupon_id, booking_id, customer_id, amount
        )
        values (p_tenant_id, v_coupon_id, p_order_id, v_order.customer_id, v_amount);
      end if;
    end if;
    update platform.orders o set coupon_id = v_coupon_id, coupon_amount = v_amount
    where o.id = p_order_id;
    perform platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', true, true);
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_order.currency, p_request -> 'charges',
      platform_private.order_rental_ids(p_tenant_id, p_order_id),
      cardinality(platform_private.order_rental_ids(p_tenant_id, p_order_id)), true,
      array['booking', 'period', 'addition', 'difference']);
    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'swap_coupon', null,
      jsonb_build_object(
        'from', v_old, 'to', v_coupon_id,
        'amount', case when v_amount is null then null else v_amount::text end));
  exception
    -- Case 5's refusal by its own code (RSV05), not by the message text
    -- (CLAUDE.md, Neon move); stage 5's P0001 reasons are as they were.
    when sqlstate 'RSV05' then
      return jsonb_build_object('ok', false, 'reason', 'coupon_not_combinable_with_returning');
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;
  return platform_private.edit_answer(p_tenant_id, p_order_id);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.swap_order_coupon(uuid, uuid, jsonb) from public, anon;
alter function platform.swap_order_coupon(uuid, uuid, jsonb) set lock_timeout = '6s';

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
  foreach v_name in array array['platform.swap_order_coupon(uuid,uuid,jsonb)'] loop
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
