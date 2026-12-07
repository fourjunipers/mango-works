-- Issues 138 and 139: which period line is billed, read one way by the app
-- and the database.
--
-- Issue 138 (https://github.com/fourjunipers/mango-works/issues/138):
-- swap_rental_unit() picked "the billed period" the swap falls in as the
-- rental's open period line holding the swap time, on a live charge, newest
-- period start first, then by line id, with no taken-back check. A re-price
-- beside a paid charge leaves two open lines of one period: the paid
-- charge's, taken back by the difference's credit, and the difference's new
-- line. The pick then fell to the line ids (random UUIDs): on the superseded
-- line, the swap closed it and left the billed line running beside the new
-- bike's period (or, when the two periods differ, refused the app's request
-- as invalid_charge). The app builds the swap from billedLines(), which
-- applies the rule, so the two could pick different lines.
--
-- Issue 139 (https://github.com/fourjunipers/mango-works/issues/139): one
-- call can write two differences (one rate up, another down; reached by
-- changing a product's tax, then re-pricing the order at the same price).
-- The second difference's credit taking back the old line has the same
-- rental, period and amount as the first difference's NEW line, and a
-- greater seq, so the new line counted as taken back too: nothing billed
-- (Return early credited 0), and a staff special price dropped on the next
-- re-price.
--
-- CORRECTION to 20261212000100 (already applied, so not edited there): its
-- header says one transaction's charges "never take back each other's
-- lines". That was wrong when one call writes two differences: issue 139.
-- From this migration the rule compares batches, so it is true by
-- construction.
--
-- 1. order_charges.batch: the call that wrote the charge. Every charge one
--    transaction writes for an order shares the seq of its first such
--    charge (a before-insert trigger; nobody sets it). Every writer of an
--    order's charges holds the order's row first (lock order, root
--    CLAUDE.md; the charge-writers test), so within an order the batches
--    follow the order of the calls, and every charge of a later call has a
--    greater batch than every charge of an earlier one. Existing rows: one
--    batch per order and created_at (now(), the transaction's start: one
--    call), the least seq among them. Phase 3 is not on live; on staging
--    only test orders.
-- 2. platform_private.line_taken_back(line): the taken-back rule, written
--    once. A line is taken back by a credit line on a live charge of a
--    LATER batch (never the same call), with the same rental, the same
--    period and minus its amount. It replaces the seq comparison of
--    20261212000100 (a later charge) with a later call. The app's
--    isTakenBack() (apps/platform/lib/price-change-carry.ts) compares
--    order_charges.batch the same way.
-- 3. price_change_rules_for(), re-created from 20261212000100 (its latest
--    definition), its taken-back check replaced by line_taken_back().
-- 4. swap_rental_unit(), re-created from 20261208000100 (its latest
--    definition), with line_taken_back() in its two picks of the billed
--    period (before the locks and in the re-check under them). Nothing else
--    in it changes.
-- 5. order_charges_guard(), re-created from 20261203000100 (its latest
--    definition), refusing a change to seq or batch as to a charge's
--    amounts (issue 138's comment, (a)), for the service role and the
--    database's owner too (after an "alter ... drop identity", say).
--
-- Checked and left alone (they pick no billed period, or need none):
--   * swap_rental_unit()'s later periods (v_later, and the close of their
--     lines): every live charge with an open line of the rental starting at
--     or after the billed period's end, taken back or not. Those are the
--     charges a re-issue must replace: a kept charge whose line a
--     difference took back is still part of what bills that month.
--   * return_early(): closes every open period and extra line of the
--     rental ending after the return, taken back or not (closing a taken-
--     back line bills nothing); its credits come from the app's request.
--   * revert_return(): opens again the lines closed at the return's time,
--     and mirrors one charge's lines by charge id.
--   * extend_rental(), edit_return_time(), return_rental(): read no stored
--     line; the request's lines are checked against the rental's times.
--   * cancel_rental(), change_rental_dates(), save_order(),
--     swap_order_coupon(), edit_charges(): the charges they replace come by
--     id; the change in force comes from price_change_rules_for().
--   * store_charges(), reserve_core(), order_charge_money(),
--     took_returning_discount(): read charge kinds, not period lines.
--
-- Who is calling: unchanged (swap_rental_unit() reads it as before; the new
-- functions read none). Lock order: unchanged. line_taken_back() takes no
-- lock; the batch trigger takes none (it reads and sets a transaction-local
-- setting). swap_rental_unit()'s 6-second lock timeout and the grants are
-- set again as they were. The charge-writers list is unchanged.

-- 0. The functions are as 20261203000100 to 20261212000100 left them -----------------------

do $guard$
declare
  v_expected constant jsonb := jsonb_build_object(
    'platform.swap_rental_unit(uuid,uuid,uuid,jsonb)', 'd7e077a06ebbbd2ef62723d5371ce1f6',
    'platform_private.price_change_rules_for(uuid,uuid,uuid[],uuid[],uuid[])',
      '91a522f428937ef52c1115541ce2e8e0',
    'platform_private.order_charges_guard()', 'e6c01b768ae5454e700a56ab50785316'
  );
  v_name text;
  v_md5 text;
begin
  for v_name in select jsonb_object_keys(v_expected) loop
    select md5(p.prosrc) into v_md5
    from pg_proc p
    where p.oid = v_name::regprocedure;
    if v_md5 is distinct from v_expected ->> v_name then
      raise exception '% is not the body 20261203000100 to 20261212000100 left (md5 %, expected %)',
        v_name, v_md5, v_expected ->> v_name;
    end if;
  end loop;
end;
$guard$;

-- 1. order_charges.batch ---------------------------------------------------------------------------
alter table platform.order_charges add column batch bigint;

-- One statement with the table's own triggers off: numbering a row is not a
-- change to the charge (as 20261212000100 numbered seq).
alter table platform.order_charges disable trigger user;
update platform.order_charges c
set batch = n.batch
from (
  select o.id, min(o.seq) over (partition by o.order_id, o.created_at) as batch
  from platform.order_charges o
) n
where n.id = c.id;
alter table platform.order_charges enable trigger user;

alter table platform.order_charges alter column batch set not null;
-- The trigger below sets it on every insert. The default only lets an
-- insert leave it out (as the app's types then say); the check refuses the
-- default, so a charge is never written without its batch.
alter table platform.order_charges alter column batch set default 0;
alter table platform.order_charges add constraint order_charges_batch_check check (batch > 0);

-- Each insert: the batch this transaction has for the order, or, for its
-- first charge of the order, the charge's own seq (an identity default,
-- filled in before a before-row trigger runs). Whatever the caller sent is
-- overwritten. The setting is transaction-local: it ends with the call, and
-- a sub-transaction rolled back takes it back with the rows it wrote.
create function platform_private.order_charges_batch()
returns trigger
language plpgsql
set search_path = ''
as $function$
declare
  v_key constant text := 'platform.charge_batch_' || replace(new.order_id::text, '-', '');
  v_batch text := current_setting(v_key, true);
begin
  if coalesce(v_batch, '') = '' then
    v_batch := new.seq::text;
    perform set_config(v_key, v_batch, true);
  end if;
  new.batch := v_batch::bigint;
  return new;
end;
$function$;
revoke all on function platform_private.order_charges_batch() from public, anon, authenticated;

create trigger order_charges_batch
before insert on platform.order_charges
for each row execute function platform_private.order_charges_batch();

comment on column platform.order_charges.batch is
  'The call that wrote the charge: the seq of the first charge that transaction wrote for the order. A line is taken back only by a credit on a charge of a greater batch (platform_private.line_taken_back()).';
comment on column platform.order_charges.seq is
  'The order the charges were written in (never ties; within an order, the order of writes under the order''s row). batch is taken from it. (20261212000100 compared seq in the taken-back rule; one call''s two differences then took back each other''s lines, issue 139: the rule compares batch now.)';

-- 2. line_taken_back -------------------------------------------------------------------------------
-- The taken-back rule, in one place (issues 138, 139): a line is taken back
-- by a credit line on a live charge written by a LATER call (a greater
-- batch), with the same rental, the same period and minus its amount. The
-- app's isTakenBack() reads the same rule.
create function platform_private.line_taken_back(p_line_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $function$
  select exists (
    select 1
    from platform.order_lines l
    join platform.order_charges c on c.id = l.charge_id
    join platform.order_lines t
      on t.tenant_id = l.tenant_id and t.order_id = l.order_id
      and t.rental_id = l.rental_id and t.kind = 'credit'
      and t.period_start is not distinct from l.period_start
      and t.period_end is not distinct from l.period_end
      and t.amount = -l.amount
    join platform.order_charges tc on tc.id = t.charge_id and tc.status <> 'void'
    where l.id = p_line_id
      and tc.batch > c.batch);
$function$;
revoke all on function platform_private.line_taken_back(uuid) from public, anon, authenticated;

-- 3. price_change_rules_for ------------------------------------------------------------------------
-- As 20261212000100, its taken-back check now line_taken_back() (a later
-- call, not a later charge). The comment there stands otherwise.
create or replace function platform_private.price_change_rules_for(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rentals uuid[],
  p_from_charges uuid[],
  p_shorter uuid[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_rules jsonb := '{}'::jsonb;
  v_rental uuid;
  v_source record;
begin
  foreach v_rental in array coalesce(p_rentals, '{}') loop
    select l.override_by, l.override_reason, l.price_change_num, l.price_change_den
    into v_source
    from platform.order_lines l
    join platform.order_charges c on c.id = l.charge_id
    where l.tenant_id = p_tenant_id and l.order_id = p_order_id and l.rental_id = v_rental
      and l.kind in ('period', 'extra')
      and c.status <> 'void'
      and (p_from_charges is null or c.id = any (p_from_charges))
      -- Not taken back by a later call's credit (line_taken_back(), shared
      -- with swap_rental_unit(); issue 139: one call's two differences
      -- never take back each other's lines).
      and not platform_private.line_taken_back(l.id)
    -- The latest written is the one in force (two changes on one rental:
    -- the later; a change dropped later: none).
    order by l.created_at desc, l.id desc
    limit 1;
    if found and v_source.override_by is not null then
      v_rules := v_rules || jsonb_build_object(v_rental::text, jsonb_build_object(
        'num', v_source.price_change_num, 'den', v_source.price_change_den,
        'by', v_source.override_by, 'reason', v_source.override_reason,
        'shorter', v_rental = any (coalesce(p_shorter, '{}'))));
    end if;
  end loop;
  return v_rules;
end;
$function$;
revoke all on function platform_private.price_change_rules_for(uuid, uuid, uuid[], uuid[], uuid[])
  from public, anon, authenticated;

-- 4. swap_rental_unit ------------------------------------------------------------------------------
-- As 20261208000100 left it (guard above; its description is there), with
-- line_taken_back() in the two picks of the billed period.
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
  v_same boolean := false;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null or p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('unit_id', 'was_unit_id', 'at', 'repair', 'charge', 'charges', 'replace', 'same_price') then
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
  -- The swap charge re-prices the rental's current period too: its change
  -- (on its charges that are not void) is carried onto the new bike's
  -- period line, the same percentage off (Mark, 4 Dec 2026, decision 4).
  perform platform_private.set_price_change_rules(
    p_tenant_id, p_order_id, array[p_rental_id], null, '{}');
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
  if not v_same and platform_private.price_change_rules_moved(
    p_tenant_id, p_order_id, array[p_rental_id], null, '{}')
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

    if not v_same then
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

    end if;

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'swap', null,
      jsonb_build_object(
        'rental_id', p_rental_id, 'at', v_at, 'from_unit_id', v_was_unit, 'to_unit_id', v_new_unit,
        'from_reservation_id', v_old.id, 'to_reservation_id', v_new_res, 'repair', v_repair,
        'option', v_option, 'leftover', v_leftover, 'charge_id', v_charge_id,
        'total', (v_charge ->> 'total'), 'closed_line_ids', to_jsonb(coalesce(v_closed, '{}')),
        'same_price', v_same));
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

-- 5. order_charges_guard ---------------------------------------------------------------------------
-- As 20261203000100 left it (guard above), with seq and batch fixed too.
create or replace function platform_private.order_charges_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  -- seq and batch too (issue 138's comment, (a)): the taken-back rule
  -- reads batch, and batch comes from seq.
  if (new.tenant_id, new.order_id, new.kind, new.currency, new.priced_at, new.due_at,
      new.total, new.tax_total, new.deposit, new.rate_groups, new.snapshot,
      new.seq, new.batch)
    is distinct from
     (old.tenant_id, old.order_id, old.kind, old.currency, old.priced_at, old.due_at,
      old.total, old.tax_total, old.deposit, old.rate_groups, old.snapshot,
      old.seq, old.batch)
  then
    raise exception 'charge_fixed' using errcode = 'P0001';
  end if;
  if new.status = 'void' and old.status <> 'void' then
    -- A refunded or written-off one: on its own, never; with the whole
    -- order's charges (a cancel, or a run-out online hold settled), yes: the
    -- marker void_order_charges() sets names the order (review of PR 100,
    -- fix 2; a written-off one since Mark's decision of 1 Dec 2026, its
    -- write-off then kept on the order's payments).
    if old.total < 0
      and exists (
        select 1 from platform.payment_allocations a
        where a.charge_id = old.id and a.reason in ('refund', 'write_off'))
      and coalesce(current_setting('platform.voiding_order', true), '') <> old.order_id::text
    then
      raise exception 'credit_refunded' using errcode = 'P0001';
    end if;
    new.voided_at := now();
  elsif new.status <> 'void' then
    new.voided_at := null;
  end if;
  return new;
end;
$function$;
revoke all on function platform_private.order_charges_guard() from public, anon, authenticated;
