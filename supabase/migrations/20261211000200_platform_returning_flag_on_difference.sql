-- Issue 122 (Fable's re-check of PR 116): the returning-customer discount's
-- flag on a draft that holds a payment (docs/phase-3-plan.md §5.1).
--
-- While an order is a draft, every re-price decides the bigger discount
-- again and stores returning_discount_at_booking from that decision
-- (20261209000100). On a draft that holds a payment the paid charge stays,
-- with its old snapshot and old flag, and a difference charge is written
-- beside it, so the new decision was kept only in the difference charge,
-- which no reader read. After Reserve the flag could stay true (a coupon
-- that won on the draft) or false (a customer who became returning).
--
-- From this change repriceBooking() (apps/platform/lib/order-changes.ts)
-- writes the flag at the top of every difference charge's snapshot
-- (snapshot -> 'returning_discount_at_booking', a boolean). The newest
-- open difference that has it decides; without one, the rule of
-- 20261209000100 stands (an open booking, month or addition charge that
-- took it). A difference without the flag (a swap's later month, a late
-- charge) says nothing: its quote's flag is that edit's, not the
-- booking's. tookReturningDiscountAtBooking() in the app reads the same.
--
-- No backfill. A difference written before this change has no flag of its
-- own, and its quote can't be told apart from a swap's later month by its
-- shape; a charge's snapshot can't be changed after insert
-- (order_charges_guard). A wrong flag can only exist where the PR 116 app
-- re-priced a draft holding a payment and changed the decision, on a
-- database with 20261209000100: never live (it doesn't have it and runs the
-- release branch), and on staging only test orders since that push. The
-- PR says how to look for one.
--
-- Reads only, as before: stable, no lock, granted to nobody (case 5's
-- swap_order_coupon() calls it as its definer).
--
-- The same total (Fable's review of PR 132; Mark, 6 Dec 2026: store the
-- decision). A paid draft's re-price can change the decision and leave the
-- total as it was (฿600 with a ฿60 coupon paid as ฿540; the customer now
-- returning; the coupon taken off: the returning discount gives ฿540
-- again). That writes no money difference, so repriceBooking() sends a
-- difference of ฿0 carrying the flag, and nothing else. So:
--
--  1. is_flag_only_charge(): such a charge, by its kind and total (only
--     store_charges() writes one, and only with the flag).
--  2. store_charges() takes a difference of ฿0 only with the flag at the
--     top of its snapshot and nothing else in it (no VAT, rate group, line
--     or deposit). Every other difference of ฿0 is still refused. As
--     20261208000100 left it otherwise.
--  3. order_charge_money(), the one place the money reads charges from
--     (balance aside: a ฿0 charge adds nothing to it), leaves it out: it
--     is never open, owed, due, placed, credited or refunded, and the
--     archive's checks never see it. As 20261130000100 left it otherwise.
--  4. order_view() leaves it out of the charges: never shown. It has no
--     lines. As 20261208000100 left it otherwise.
--
-- Nothing re-prices it: it bills no rental (no line), so no edit's charge
-- set ever holds it, and only a whole-order void (a cancel) voids it.

create or replace function platform_private.took_returning_discount(p_tenant_id uuid, p_order_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select coalesce(
    -- The newest booking re-price's difference decides (issue 122). Two
    -- written by one re-price carry the same flag.
    (
      select (d.snapshot -> 'returning_discount_at_booking') = 'true'::jsonb
      from platform.order_charges d
      where d.tenant_id = p_tenant_id and d.order_id = p_order_id
        and d.status = 'open' and d.kind = 'difference'
        and jsonb_typeof(d.snapshot) = 'object'
        and jsonb_typeof(d.snapshot -> 'returning_discount_at_booking') = 'boolean'
      order by d.created_at desc, d.id desc
      limit 1
    ),
    exists (
      select 1 from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id
        and c.status = 'open' and c.kind in ('booking', 'period', 'addition')
        and jsonb_typeof(c.snapshot) = 'object'
        and (
          (c.snapshot -> 'returning_discount_at_booking') = 'true'::jsonb
          or (
            c.snapshot -> 'version' = '1'::jsonb
            and jsonb_typeof(c.snapshot -> 'discounts') = 'array'
            and exists (
              select 1 from jsonb_array_elements(c.snapshot -> 'discounts') d
              where d.value ->> 'source' = 'returning_customer'
            )
          )
        )
    )
  );
$function$;

revoke all on function platform_private.took_returning_discount(uuid, uuid)
  from public, anon, authenticated;

-- 1. is_flag_only_charge ------------------------------------------------------------------------
create function platform_private.is_flag_only_charge(p_kind text, p_total bigint)
returns boolean
language sql
immutable
set search_path = ''
as $function$
  select p_kind = 'difference' and p_total = 0;
$function$;
revoke all on function platform_private.is_flag_only_charge(text, bigint)
  from public, anon, authenticated;

-- 2. store_charges ------------------------------------------------------------------------------
create or replace function platform_private.store_charges(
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
  -- A difference charge (stage 5): its total may be below 0 (a credit), and
  -- everything in it has the total's sign. A swap or an early return (stage
  -- 6) too: their credit lines carry the unused part inside the charge.
  v_difference boolean;
  v_signed boolean;
  -- A difference of nothing that only stores a booking re-price's
  -- returning-discount decision (issue 122, below).
  v_flag_only boolean;
  v_sign integer;
  v_i integer;
  v_j integer;
  -- A staff price change on the line (header, item 1): whether there is
  -- one, its reason (or none), and whether the caller may change a price
  -- (asked once, on the first line that carries one).
  v_override text;
  v_changed boolean;
  v_carried boolean;
  v_may_change_price boolean;
  v_num bigint;
  v_den bigint;
  v_off bigint;
  v_by uuid;
  v_dropped boolean;
  v_expected_off bigint;
  v_rule jsonb;
  -- What this call may do with each rental's staff price change: set by
  -- set_price_change_rules() (header, item 1c). { rental_id: { num, den,
  -- by, reason, shorter } }; none for a rental means it has no change the
  -- call re-prices.
  v_rules jsonb := coalesce(
    nullif(current_setting('platform.price_change_rules', true), '')::jsonb, '{}'::jsonb);
  -- The rentals whose change this call kept or dropped (one History entry each).
  v_kept uuid[] := '{}';
  v_dropped_rentals uuid[] := '{}';
  v_rental_id uuid;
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
    v_difference := v_charge ->> 'kind' = 'difference';
    v_signed := v_charge ->> 'kind' in ('difference', 'swap', 'early_return');
    if v_signed then
      v_total := platform_private.json_int(v_charge, 'total', 'invalid_charge');
      v_tax := platform_private.json_int(v_charge, 'tax_total', 'invalid_charge');
    else
      v_total := platform_private.json_whole(v_charge, 'total', 'invalid_charge');
      v_tax := platform_private.json_whole(v_charge, 'tax_total', 'invalid_charge');
    end if;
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
    -- A difference is a change, never nothing, with one exception (issue
    -- 122): a difference of nothing that only stores a booking re-price's
    -- returning-discount decision, the flag at the top of its snapshot
    -- (true or false) and nothing else in it: no VAT, no rate group, no
    -- line, no deposit (and so nothing not taxable). It is never a line,
    -- never owed and never paid (order_charge_money() and order_view()
    -- leave it out); took_returning_discount() reads it. It, a swap and an
    -- early return carry no deposit (decision 37: the deposit is the first
    -- charge's), and their VAT has the total's sign. A swap or an early
    -- return may come to 0 ("no charge").
    -- (Never null: a missing flag is "no", not unknown, so the check below
    -- refuses it rather than letting a null condition through.)
    v_flag_only := coalesce(v_difference and v_total = 0 and v_tax = 0 and v_deposit = 0
      and jsonb_typeof(v_snapshot -> 'returning_discount_at_booking') is not distinct from 'boolean'
      and jsonb_array_length(coalesce(v_charge -> 'rate_groups', '[]'::jsonb)) = 0
      and jsonb_array_length(coalesce(v_charge -> 'lines', '[]'::jsonb)) = 0, false);
    if v_signed and ((v_difference and v_total = 0 and not v_flag_only) or v_deposit <> 0
      or sign(v_tax) * sign(v_total) < 0)
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    v_sign := case when v_signed and v_total < 0 then -1 else 1 end;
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
      -- A credit's groups are negative (§14, stage 5): each part times the
      -- charge's sign is a whole number, so a group can't pull against it.
      v_vat := v_sign * platform_private.json_int(v_group, 'vat', 'invalid_charge');
      v_net := v_sign * platform_private.json_int(v_group, 'net', 'invalid_charge');
      v_gross := v_sign * platform_private.json_int(v_group, 'gross', 'invalid_charge');
      if v_vat is null or v_net is null or v_gross is null or v_gross <> v_net + v_vat
        or v_vat < 0 or v_net < 0 or v_gross < 0
      then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      v_vat := v_sign * v_vat;
      v_net := v_sign * v_net;
      v_gross := v_sign * v_gross;
      v_sum_vat := v_sum_vat + v_vat;
      v_sum_gross := v_sum_gross + v_gross;
    end loop;
    v_non_taxable := coalesce(
      platform_private.json_int(v_snapshot, 'non_taxable', 'invalid_charge'), 0);
    if v_sum_vat <> v_tax or v_sum_gross + v_non_taxable <> v_total
      or v_sign * v_non_taxable < 0
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    -- Where the snapshot says what the invoice came to, it is this.
    if jsonb_typeof(v_snapshot -> 'totals') = 'object' and (
      platform_private.json_int(v_snapshot -> 'totals', 'total', 'invalid_charge')
        is distinct from v_total
      or platform_private.json_int(v_snapshot -> 'totals', 'vat', 'invalid_charge')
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
          'tax_inclusive', 'tax_amount', 'deposit', 'snapshot', 'note', 'price_changed',
          'override_reason', 'price_change_num', 'price_change_den', 'price_change_carried',
          'price_change_off', 'price_change_dropped'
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
      -- A credit line (what a difference, a swap or an early return takes
      -- back of an earlier charge) is 0 or below, its VAT too; every other
      -- line 0 or above.
      if v_line ->> 'kind' = 'credit' then
        v_amount := platform_private.json_int(v_line, 'amount', 'invalid_charge');
        v_line_tax := coalesce(platform_private.json_int(v_line, 'tax_amount', 'invalid_charge'), 0);
        if not v_signed or v_amount > 0 or v_line_tax > 0 then
          raise exception 'invalid_charge' using errcode = '22023';
        end if;
      else
        v_amount := platform_private.json_whole(v_line, 'amount', 'invalid_charge');
        v_line_tax := coalesce(platform_private.json_whole(v_line, 'tax_amount', 'invalid_charge'), 0);
      end if;
      v_line_deposit := coalesce(platform_private.json_whole(v_line, 'deposit', 'invalid_charge'), 0);
      v_rate := platform_private.json_whole(v_line, 'tax_rate_bp', 'invalid_charge');
      if jsonb_typeof(v_line -> 'kind') is distinct from 'string'
        or v_line_kind not in ('period', 'extra', 'sale_item', 'fee', 'manual', 'credit')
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
      -- A staff price change (§9.2 answer 8): new, kept (carried) or
      -- dropped (header, items 1 and 1c). The amount is still the caller's
      -- (the database can't price: the price-trust limit, §14); what is
      -- checked here is who may say a price was changed by hand, that a
      -- kept change keeps its percentage, and that a change is dropped
      -- only where it may be. Checked in the dry run too.
      v_changed := false;
      v_carried := false;
      v_dropped := false;
      v_override := null;
      v_num := null;
      v_den := null;
      v_off := null;
      v_by := null;
      v_rental_id := case when p_rental_ids is not null and v_rental is not null
        then p_rental_ids[v_rental + 1] end;
      v_rule := case when v_rental_id is not null then v_rules -> v_rental_id::text end;
      -- Each marker exactly true, null or no key being none.
      if v_line ? 'price_changed' and jsonb_typeof(v_line -> 'price_changed') <> 'null' then
        if v_line -> 'price_changed' is distinct from 'true'::jsonb then
          raise exception 'invalid_charge' using errcode = '22023';
        end if;
        v_changed := true;
      end if;
      if v_line ? 'price_change_carried' and jsonb_typeof(v_line -> 'price_change_carried') <> 'null' then
        if v_line -> 'price_change_carried' is distinct from 'true'::jsonb then
          raise exception 'invalid_charge' using errcode = '22023';
        end if;
        v_carried := true;
      end if;
      if v_line ? 'price_change_dropped' and jsonb_typeof(v_line -> 'price_change_dropped') <> 'null' then
        if v_line -> 'price_change_dropped' is distinct from 'true'::jsonb then
          raise exception 'invalid_charge' using errcode = '22023';
        end if;
        v_dropped := true;
      end if;
      -- A new change: its ratio ("price_change_num" / "price_change_den":
      -- what it took off the rental's price before it), and the reason when
      -- staff gave one (optional: 1 to 500 characters, blank is none). A
      -- kept one: "price_change_off", the staff discount on this line; its
      -- ratio, who and why are the rule's, never the caller's.
      if v_changed then
        v_num := platform_private.json_whole(v_line, 'price_change_num', 'invalid_charge');
        v_den := platform_private.json_whole(v_line, 'price_change_den', 'invalid_charge');
      elsif v_line ? 'price_change_num' or v_line ? 'price_change_den' then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      if v_carried then
        v_off := platform_private.json_whole(v_line, 'price_change_off', 'invalid_charge');
      elsif v_line ? 'price_change_off' then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      if v_line ? 'override_reason' and jsonb_typeof(v_line -> 'override_reason') <> 'null' then
        if jsonb_typeof(v_line -> 'override_reason') <> 'string'
          or length(btrim(v_line ->> 'override_reason')) > 500
          or not v_changed
        then
          raise exception 'invalid_charge' using errcode = '22023';
        end if;
        v_override := nullif(btrim(v_line ->> 'override_reason'), '');
      end if;
      if (v_changed or v_carried or v_dropped) and (
        v_line_kind not in ('period', 'extra')
        or (v_changed::integer + v_carried::integer + v_dropped::integer) > 1
        or (v_changed and (v_num is null or v_den is null or v_num < 1 or v_num > v_den))
        or (v_carried and (v_off is null or v_rental is null))
        or (v_dropped and v_rental is null)
      ) then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      if v_changed or v_dropped or (v_rule is not null and v_line_kind in ('period', 'extra')) then
        if v_may_change_price is null then
          -- staff_may() answers no for the server (no role) and for anyone
          -- not an owner, manager or staff member of this shop.
          v_may_change_price := platform_private.staff_may(p_tenant_id, 'change_price');
        end if;
      end if;
      -- Keeping or dropping needs a change to keep or drop: the rental's
      -- rule, set for this call (an owner can't "keep" a change that was
      -- dropped earlier, nor attribute one to its first maker).
      if (v_carried or v_dropped) and p_rental_ids is not null and v_rule is null then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      if v_changed and not v_may_change_price then
        -- A new change, and so a new percentage: the permission.
        raise exception 'price_change_not_allowed' using errcode = 'P0001';
      end if;
      if v_rule is not null and v_line_kind in ('period', 'extra') and not v_may_change_price
        and not v_carried and not (v_dropped and (v_rule ->> 'shorter')::boolean)
      then
        -- A line of a rental whose change the call re-prices that neither
        -- keeps it, nor drops it in a call that makes the rental shorter
        -- (Mark, 4 Dec 2026, decision 2): the change would be lost, a
        -- change of its percentage, which needs the permission.
        raise exception 'price_change_not_allowed' using errcode = 'P0001';
      end if;
      -- A kept change: the staff discount must be the rule's ratio of the
      -- line's price before it (amount + discount), rounded half up as
      -- quote() rounds, never the whole price unless the change is (no
      -- period made free: Mark, 4 Dec 2026, decisions 1 and 4).
      if v_carried and v_rule is not null then
        -- (Worked out apart: PL/pgSQL reads an IF's condition up to its
        -- first THEN, so a CASE can't sit inside one.)
        v_expected_off := case
            when (v_rule ->> 'num')::bigint = (v_rule ->> 'den')::bigint then v_amount + v_off
            when v_amount + v_off <= 0 then 0
            else least(
              ((v_amount + v_off) * (v_rule ->> 'num')::bigint * 2 + (v_rule ->> 'den')::bigint)
                / (2 * (v_rule ->> 'den')::bigint),
              v_amount + v_off - 1)
          end;
        if v_off <> v_expected_off then
          raise exception 'invalid_charge' using errcode = '22023';
        end if;
        v_by := (v_rule ->> 'by')::uuid;
        v_override := v_rule ->> 'reason';
        v_num := (v_rule ->> 'num')::bigint;
        v_den := (v_rule ->> 'den')::bigint;
        if not (v_rental_id = any (v_kept)) then
          v_kept := v_kept || v_rental_id;
        end if;
      elsif v_changed then
        -- Who changed it: the caller, read in the one place that reads it.
        v_by := platform_private.app_uid();
      elsif v_rule is not null and v_line_kind in ('period', 'extra') then
        -- Dropped (marked, or by a member who may change a price): the line
        -- at the price it was sent at, no change on it.
        v_carried := false;
        if not (v_rental_id = any (v_dropped_rentals)) then
          v_dropped_rentals := v_dropped_rentals || v_rental_id;
        end if;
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
          position, override_reason, override_by, price_change_num, price_change_den,
          price_change_carried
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
          v_position,
          v_override,
          v_by,
          v_num,
          v_den,
          v_carried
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
  -- History (Mark, 4 Dec 2026): what became of each rental's change, once
  -- per call, by whoever made the call (the audit's actor).
  if p_store then
    -- Once per rental per transaction (N1): a swap stores its own charge
    -- and its later months in two calls.
    foreach v_rental_id in array v_kept loop
      continue when exists (
        select 1 from platform.audit_events a
        where a.tenant_id = p_tenant_id and a.entity = 'bookings'
          and a.entity_id = p_order_id::text and a.action = 'price_change_kept'
          and a.after ->> 'rental_id' = v_rental_id::text and a.at = now());
      perform platform_private.audit(
        p_tenant_id, 'bookings', p_order_id::text, 'price_change_kept', null,
        jsonb_build_object(
          'rental_id', v_rental_id,
          'percent_bp', round((v_rules -> v_rental_id::text ->> 'num')::numeric * 10000
            / (v_rules -> v_rental_id::text ->> 'den')::numeric)::integer));
    end loop;
    foreach v_rental_id in array v_dropped_rentals loop
      continue when exists (
        select 1 from platform.audit_events a
        where a.tenant_id = p_tenant_id and a.entity = 'bookings'
          and a.entity_id = p_order_id::text and a.action = 'price_change_dropped'
          and a.after ->> 'rental_id' = v_rental_id::text and a.at = now());
      perform platform_private.audit(
        p_tenant_id, 'bookings', p_order_id::text, 'price_change_dropped', null,
        jsonb_build_object('rental_id', v_rental_id));
    end loop;
  end if;
end;
$function$;
revoke all on function platform_private.store_charges(uuid, uuid, text, jsonb, uuid[], integer, boolean, text[])
  from public, anon, authenticated;

-- 3. order_charge_money ---------------------------------------------------------------------------
create or replace function platform_private.order_charge_money(p_tenant_id uuid, p_order_id uuid)
returns table (
  charge_id uuid, kind text, status text, total bigint, allocated bigint, open bigint,
  due timestamptz, created_at timestamptz, kind_rank integer
)
language sql
stable
security definer
set search_path = ''
as $function$
  select c.id, c.kind, c.status, c.total, coalesce(a.allocated, 0)::bigint,
    (c.total - coalesce(a.allocated, 0))::bigint, coalesce(c.due_at, c.created_at),
    c.created_at,
    case c.kind
      when 'booking' then 1 when 'period' then 2 when 'extension' then 3
      when 'addition' then 4 else 5
    end
  from platform.order_charges c
  left join lateral (
    select sum(x.amount) as allocated
    from platform.payment_allocations x
    where x.charge_id = c.id
  ) a on true
  where c.tenant_id = p_tenant_id and c.order_id = p_order_id
    and not platform_private.is_flag_only_charge(c.kind, c.total);
$function$;

revoke all on function platform_private.order_charge_money(uuid, uuid)
  from public, anon, authenticated;

-- 4. order_view ---------------------------------------------------------------------------------
create or replace function platform.order_view(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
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
      'payment_after_archive_at', v_order.payment_after_archive_at),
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
        'time_step_minutes', t.time_step_minutes)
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

revoke all on function platform.order_view(uuid, uuid) from public, anon;
grant execute on function platform.order_view(uuid, uuid) to authenticated, service_role;
