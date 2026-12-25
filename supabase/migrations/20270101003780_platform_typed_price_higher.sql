-- A price typed by staff may also be higher than the list (one-order-page
-- plan, 14.5; Mark, 25 Dec 2026): the fraction gets a sign. A Click at 250 a
-- day typed 300 took -50 of 250 "off". At most ten times the price is added,
-- so no price is more than eleven times what it was (a slip of the finger).
--
--   1. The table's rule order_lines_price_change_check: the top number is not
--      0, not above the bottom one, and not below minus ten times it. Weaker
--      than before, so every row there is passes it.
--   2. platform_private.store_charges(), from its newest body (20261215000100,
--      which the guard below compares), in three places and nothing else:
--      a. the fraction of a new change may be below 0 (the same bounds);
--      b. a kept change is worked out with its sign: what is added is rounded
--         half up, as priceChangeOff() in packages/core does. For a price
--         under the list the sum is the one it was;
--      c. what was taken off ("price_change_off", "discount_total") may be
--         below 0 on a line with a change, new or kept; on every other line
--         it may not, as before.
-- Not touched: order_history(), whose percentage has a sign already, and every
-- other function. No lock is new. Owner, settings and rights stay as they
-- were; the end check compares them. Written once for Supabase and Neon.
--
-- Deploy order: this first, then the app: the old app never sends a number
-- below 0, so it goes on as before.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

do $guard$
declare
  v_md5 text;
begin
  select md5(p.prosrc) into v_md5 from pg_proc p
  where p.oid = to_regprocedure(
    'platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean,text[])');
  if v_md5 is distinct from '35bc2d651c585a10eccae4666dc07b83' then
    raise exception 'typed-price-higher: store_charges() is not the newest body (md5 %)', v_md5;
  end if;
end;
$guard$;

create temporary table typed_price_higher_before on commit drop as
select p.oid, p.prosecdef, p.provolatile, p.proowner, p.proacl::text as acl, p.proconfig
from pg_proc p
where p.oid = to_regprocedure(
  'platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean,text[])');

alter table platform.order_lines
  drop constraint order_lines_price_change_check,
  add constraint order_lines_price_change_check
  check (
    (override_by is null) = (price_change_num is null)
    and (price_change_num is null) = (price_change_den is null)
    and (price_change_num is null or (
      price_change_num <> 0
      and price_change_num <= price_change_den
      and price_change_num >= -10 * price_change_den::numeric
      and price_change_den > 0))
    and (not price_change_carried or override_by is not null)
  );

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
  -- Charge rules (CR2, plan §7.3): the rules every priced charge of the
  -- order must carry, read once. An order there is: its own (fixed when it
  -- was inserted); before the order exists (create_order's dry run): the
  -- shop's now, which the insert trigger will copy onto it.
  v_order_rules jsonb;
  -- The ฿0 late charge and its waiver (plan §7.4): a late_return of 0 (the
  -- waiver itself), and the waiver's keys on a charge's snapshot.
  v_waiver boolean;
  v_waiver_keys boolean;
  -- A difference of nothing that only records a waiver (CR3b, N5; below).
  v_waiver_record boolean;
  -- What the call says of a late return (set by edit_return_time() around
  -- its store, transaction-local): 'no_late_charge', 'free_booking', or
  -- none.
  v_late_flag text := coalesce(
    nullif(current_setting('platform.late_return_flag', true), ''), 'none');
  -- A difference's lines: their rentals and period starts, to tell whether
  -- it sits beside a return's late charge.
  v_line_rentals uuid[];
  v_line_starts timestamptz[];
  v_late_id uuid;
  v_late_amount bigint;
  v_late_seq bigint;
  v_late_total bigint;
  v_late_now boolean;
  v_needs_waiver boolean;
begin
  if p_charges is null or jsonb_typeof(p_charges) = 'null' then
    return;
  end if;
  if jsonb_typeof(p_charges) <> 'array' or jsonb_array_length(p_charges) > 60 then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;
  v_order_rules := coalesce(
    (select o.charge_rules from platform.orders o
     where o.id = p_order_id and o.tenant_id = p_tenant_id),
    platform_private.shop_charge_rules(p_tenant_id));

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
    -- A second difference of nothing (CR3b, N5 of the review of PR 144): the
    -- record of a waiver made when the return's late charges already come
    -- to 0 with money on the late charge, so no money difference is written
    -- and the reason would be kept on the audit event alone. It carries the
    -- waiver's keys and the late charge it is beside ("waiver_of"), and
    -- nothing else: no VAT, no rate group, no line, no deposit, no charge
    -- rules (it prices nothing). Only the return-time core writes one, and
    -- says so around its store (platform.late_return_flag, transaction-
    -- local): never a caller's charge. Like the flag-only difference it is
    -- no money (is_flag_only_charge(): a difference of 0), so it is never
    -- owed, paid or shown as a charge.
    v_waiver_record := coalesce(v_difference and v_total = 0 and v_tax = 0 and v_deposit = 0
      and p_store and v_late_flag = 'waiver_record'
      and v_snapshot -> 'waived' = 'true'::jsonb
      and jsonb_typeof(v_snapshot -> 'waiver_of') = 'array'
      and jsonb_array_length(coalesce(v_charge -> 'rate_groups', '[]'::jsonb)) = 0
      and jsonb_array_length(coalesce(v_charge -> 'lines', '[]'::jsonb)) = 0, false);
    if v_signed and ((v_difference and v_total = 0 and not v_flag_only and not v_waiver_record)
      or v_deposit <> 0
      or sign(v_tax) * sign(v_total) < 0)
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    v_sign := case when v_signed and v_total < 0 then -1 else 1 end;
    -- ฿0 late charges, judged on the charge's total, never on single lines
    -- (CR2, plan §7.4; decision E). The waiver's keys ("waived": true and
    -- "reason", 1 to 500 characters once trimmed) go only on a late_return
    -- or a difference, and only together. A late_return whose total is 0 is
    -- the waiver: nothing priced (no line, no rate group, no VAT, no
    -- deposit) and both keys. A late_return above 0 is an ordinary charge
    -- whatever its lines hold (a free line, a line changed to 0), and never
    -- carries the keys. Where a difference may carry them is decided below,
    -- once its lines are read.
    v_waiver := v_kind = 'late_return' and v_total = 0;
    v_waiver_keys := v_snapshot ? 'waived';
    if v_waiver_keys and (
      v_snapshot -> 'waived' is distinct from 'true'::jsonb
      or jsonb_typeof(v_snapshot -> 'reason') is distinct from 'string'
      or length(btrim(v_snapshot ->> 'reason')) not between 1 and 500
      or v_kind not in ('late_return', 'difference')
      or (v_kind = 'late_return' and not v_waiver)
    ) then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    if v_waiver and (
      not v_waiver_keys or v_tax <> 0 or v_deposit <> 0
      or jsonb_array_length(coalesce(v_charge -> 'rate_groups', '[]'::jsonb)) <> 0
      or jsonb_array_length(coalesce(v_charge -> 'lines', '[]'::jsonb)) <> 0
    ) then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    -- The order's charge rules (CR2, plan §7.3): every charge but the
    -- waiver (which prices nothing) carries the rules it was priced with,
    -- once, at the top of its snapshot, and they are the order's. A
    -- snapshot without them reads as the default rules (version 1 and 2
    -- snapshots were priced by them) and is compared like any other, so
    -- leaving them out never passes on an order with other rules.
    if not v_waiver and not v_waiver_record and coalesce(v_snapshot -> 'charge_rules',
        platform_private.default_charge_rules()) is distinct from v_order_rules
    then
      raise exception 'charge_rules_changed' using errcode = 'P0001';
    end if;
    v_line_rentals := '{}';
    v_line_starts := '{}';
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
      v_line_rentals := v_line_rentals || v_rental_id;
      v_line_starts := v_line_starts || v_period_start;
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
        v_num := platform_private.json_int(v_line, 'price_change_num', 'invalid_charge');
        v_den := platform_private.json_whole(v_line, 'price_change_den', 'invalid_charge');
      elsif v_line ? 'price_change_num' or v_line ? 'price_change_den' then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      if v_carried then
        v_off := platform_private.json_int(v_line, 'price_change_off', 'invalid_charge');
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
        or (v_changed and (v_num is null or v_den is null or v_num = 0
          or v_num < -10 * v_den::numeric or v_num > v_den))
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
            -- A price above the list: what is added, rounded half up.
            when (v_rule ->> 'num')::bigint < 0 then
              -(((v_amount + v_off) * -(v_rule ->> 'num')::bigint * 2 + (v_rule ->> 'den')::bigint)
                / (2 * (v_rule ->> 'den')::bigint))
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
          case when v_changed or v_carried
            then platform_private.json_int(v_line, 'discount_total', 'invalid_charge')
            else platform_private.json_whole(v_line, 'discount_total', 'invalid_charge') end,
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
          case when v_changed or v_carried
            then platform_private.json_int(v_line, 'discount_total', 'invalid_charge')
            else platform_private.json_whole(v_line, 'discount_total', 'invalid_charge') end,
          platform_private.json_uuid(v_line, 'tax_profile_id', 'invalid_charge');
      end if;
      v_position := v_position + 1;
    end loop;
    if v_sum_line_tax <> v_tax or v_sum_line_gross <> v_total
      or v_sum_line_deposit > v_deposit
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;

    -- A difference that nets a return's late charges to ฿0 (CR2, plan §7.4;
    -- Fable's re-check of draft 6, finding 2, and of draft 7, finding 1).
    -- Judged when the charge is stored, under the order's row (every writer
    -- of order_charges holds it), so the late charge and the differences
    -- beside it are read as they are. A difference sits beside a late
    -- charge when every one of its lines names a rental of that return
    -- (rentals.return_charge_id, a live late_return) and starts at or after
    -- that rental's booked end (or names no period: a credit line may not),
    -- and at least one of them names a period there (CR3b, N4 of the review
    -- of PR 144: a difference whose lines all lack a period, a goodwill
    -- credit say, is not about the late time; lines with no period ride
    -- along, they are never the only kind), so a later re-price of the
    -- booked time is never counted. The return's
    -- late charges are the late charge, the live differences beside it
    -- written after it, and this one. The waiver's keys are asked for only
    -- when they then total 0 with money on the late charge, the return is
    -- late by SQL's test (its recorded time after the booked end plus the
    -- order's grace) and the call sends neither no_late_charge nor
    -- free_booking: that ฿0 is staff taking the late charge away. In every
    -- other case they are refused (a correction to a time not late, or to
    -- late with nothing to pay, needs no waiver).
    if v_kind = 'difference' and p_store and not v_waiver_record then
      v_late_id := null;
      v_needs_waiver := false;
      if cardinality(v_line_rentals) > 0 and array_position(v_line_rentals, null) is null then
        select c.id, c.total, c.seq into v_late_id, v_late_amount, v_late_seq
        from platform.order_charges c
        where c.tenant_id = p_tenant_id and c.order_id = p_order_id
          and c.kind = 'late_return' and c.status <> 'void'
          and c.id = all (
            select n.return_charge_id from unnest(v_line_rentals, v_line_starts) x(rental_id, starts)
            join platform.rentals n on n.id = x.rental_id
            where x.starts is null or x.starts >= n.ends_at)
          and (
            select count(*) from unnest(v_line_rentals, v_line_starts) x(rental_id, starts)
            join platform.rentals n on n.id = x.rental_id
            where x.starts is null or x.starts >= n.ends_at
          ) = cardinality(v_line_rentals)
          and exists (
            select 1 from unnest(v_line_rentals, v_line_starts) x(rental_id, starts)
            join platform.rentals n on n.id = x.rental_id
            where x.starts is not null and x.starts >= n.ends_at);
      end if;
      if v_late_id is not null then
        select v_late_amount + coalesce(sum(d.total), 0) into v_late_total
        from platform.order_charges d
        where d.tenant_id = p_tenant_id and d.order_id = p_order_id
          and d.kind = 'difference' and d.status <> 'void'
          and d.seq > v_late_seq and d.id is distinct from v_charge_id
          and exists (
            select 1 from platform.order_lines l
            join platform.rentals n on n.id = l.rental_id
            where l.charge_id = d.id and l.period_start is not null
              and l.period_start >= n.ends_at)
          and not exists (
            select 1 from platform.order_lines l
            left join platform.rentals n on n.id = l.rental_id
            where l.charge_id = d.id
              and (n.id is null or n.return_charge_id is distinct from v_late_id
                or (l.period_start is not null and l.period_start < n.ends_at)));
        select exists (
          select 1 from platform.rentals n
          join platform.orders o on o.id = n.order_id
          where n.tenant_id = p_tenant_id and n.order_id = p_order_id
            and n.return_charge_id = v_late_id and n.parent_rental_id is null
            and n.returned_at > n.ends_at
              + make_interval(mins => (o.charge_rules ->> 'grace_minutes')::integer))
        into v_late_now;
        v_needs_waiver := v_late_total + v_total = 0 and v_late_amount > 0
          and v_late_now and v_late_flag = 'none';
      end if;
      if v_needs_waiver and not v_waiver_keys then
        raise exception 'waive_reason_needed' using errcode = 'P0001';
      end if;
      if v_waiver_keys and not v_needs_waiver then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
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

do $check$
begin
  if (
    select count(*) from pg_proc p
    join typed_price_higher_before b on b.oid = p.oid
    where p.prosecdef = b.prosecdef and p.provolatile = b.provolatile
      and p.proowner = b.proowner and p.proacl::text is not distinct from b.acl
      and coalesce(array(select unnest(p.proconfig) order by 1), '{}')
        = coalesce(array(select unnest(b.proconfig) order by 1), '{}')
  ) <> 1 then
    raise exception 'typed-price-higher: store_charges() is not what it was apart from its body';
  end if;
end;
$check$;
