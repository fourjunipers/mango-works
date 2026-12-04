-- Order follow-ups (after stage 9, PR 106, and the deposit follow-ups, PR
-- 107, with the Fable review of PR 107). docs/phase-3-plan.md §3.2, §3.8
-- row 12, §3.10, §4.2-4.4, §6.2, §6.3, §9.2 answer 8 and §14 (2-4 Dec 2026).
--
-- Builds on 20261207000100_platform_return_time_rule. No earlier migration
-- is touched. Nine functions are re-created, each read from the database
-- first behind the MD5 guard below, as earlier migrations do:
--
--  1. store_charges(): a line may carry a staff price change (§9.2 answer
--     8, recorded 2 Dec 2026): "price_changed": true, and "override_reason"
--     when staff gave one. The reason is optional (Mark's decision, 4 Dec
--     2026, which settles §3.10's "always with a reason" against answer
--     8's "optional"): 1 to 500 characters when given, blank kept as none.
--     Taken only from a member staff_may(…, 'change_price') answers yes for
--     (owners and managers always, staff when the shop allows it; never the
--     server, which has no role). Kept on the line as
--     order_lines.override_by = the caller (platform_private.app_uid()),
--     the mark of a price change, and override_reason (null when none),
--     the two columns the plan gave the line in migration 2. Refused before
--     anything is written: price_change_not_allowed (P0001) for a caller
--     who may not; invalid_charge (22023) for a reason over 500 characters
--     or not text, a reason with no change, price_changed anything but
--     true, or a change on a credit line (a credit takes back an earlier
--     line; it is not a price). The check runs in store_charges()' dry run
--     too, which its callers run on the charges they were sent before their
--     first lock; a refusal raised later, inside an order function's inner
--     block, undoes that block's writes as any refusal there does.
--     order_lines_override_check now asks a reason only to come with who
--     gave it (it asked a reason of every override_by).
--  1c. A price change and what later changes do to it (review of PR 110,
--     S1; Mark's decisions of 4 Dec 2026).
--     A change stores its ratio on each of its lines (price_change_num /
--     price_change_den: the staff discount over the rental's price before
--     it, ฿17,500 / ฿22,500 for ฿22,500 changed to ฿5,000); New order
--     spreads it as the same percentage off every month (decision 1, in
--     @mango/core). Every call that prices a rental with a change first sets
--     its rules, set_price_change_rules(), in a transaction-local setting
--     (platform.price_change_rules) that store_charges() reads, before its
--     first lock: for each rental it prices, the change in force, read from
--     the database, never from the request: the rental's most recently
--     written period (or extra) line on a live charge (among the charges a
--     re-price replaces, or else the order's charges that are not void),
--     leaving out a line a later credit took back whole; if that line has
--     no change, there is none, so a change dropped stays dropped (review
--     of PR 110, S1: a paid charge is never voided by a re-price, so its
--     superseded line stays live). "Shorter" is fewer rental days (whole
--     days of 24 hours, counted up). extend_rental() and swap_rental_unit()
--     read the change in force again under the order's row and answer
--     try_again if it moved (L1); revert_return() takes back an early
--     return's difference charge, restoring the special price whole (S2).
--     Callers: edit_charges() (every re-price: change dates, cancel a
--     rental, unreserve, save_order, the coupon, a swap's later months; a
--     date change to fewer days is "shorter"), extend_rental() (longer),
--     return_early() (shorter, under its locks), and swap_rental_unit()
--     for its own charge. Then each period or extra line of such a rental
--     must be one of:
--       - kept ("price_change_carried", with "price_change_off"): the staff
--         discount the rule's ratio of the line's price before it, rounded
--         half up, never the whole price unless the change is (no period
--         made free): the percentage can't be raised or lowered
--         (invalid_charge); who made it, why and the ratio are the rule's;
--       - dropped ("price_change_dropped"): the standard price, taken
--         without staff_can_change_price only in a call that makes the
--         rental shorter (decision 2's "recalculate");
--       - a new change ("price_changed"): staff_can_change_price;
--     anything else (a line that would lose the change) needs the
--     permission (price_change_not_allowed). A marker on a rental with no
--     rule is invalid_charge, for anyone: nothing to keep or drop (an owner
--     can't "keep" a change dropped earlier). History: "price_change_kept"
--     (with percent_bp) and "price_change_dropped", once per rental per
--     call, by whoever made the call (store_charges(), and return_early()
--     for "keep"). A swap to a bike of the same price only changes the
--     vehicle (decision 3: "same_price", no charge at all); a swap to
--     another price carries the change onto its own charge too (decision
--     4). New columns on order_lines: price_change_num, price_change_den,
--     price_change_carried, with order_lines_price_change_check.
--  1b. order_history() and order_view() re-created (MD5-guarded) to know a
--     price change by override_by instead of override_reason: History lists
--     it with its reason when there is one ("price_changed"), and the page's
--     lines carry "price_changed". Nothing else in them changes.
--  2. edit_return_time(): takes "no_late_charge": true exactly as
--     return_rental() does since 20261207000100 (Mark, 4 Dec 2026): a late
--     time the app priced at 0 is recorded late with no late charge and no
--     waiver. The same guards: true only, never beside "late_charge" or
--     "waive_reason", and a time that is not late with it is not_late.
--     Against the return's charges it is a new late amount of 0: a late
--     charge without money is voided as before; one with money stays and a
--     difference of minus what the return's late charges come to is asked
--     ("difference_needed"), as for any edit to a time that is not late.
--  3. swap_rental_unit(), from the Fable review of PR 107:
--     M3  the new bike's unit moved twice (A to B to C) after the caller
--         priced it as A: try_again, not invalid_charge. The stale view is
--         now "the unit was on the product the period line names at some
--         moment since the charge was priced", read from units_audit (every
--         unit update is audited): an update of the unit, since the charge's
--         priced_at less two minutes, whose before-image names that product.
--         The unit is on another product now (checked first), so such an
--         update means it was moved off that product inside the window,
--         however many moves followed (stage 1's latest-move-only lookup
--         missed the first of two).
--     M4  a product the unit was moved off long before the charge was
--         priced is the caller's mistake: invalid_charge, not try_again for
--         ever (the latest-move lookup answered try_again for it whatever
--         the age of the move, and every retry priced the same mistake).
--         The two minutes: a move that committed between the caller's read
--         and its pricing is audited at its own transaction's start, which
--         may be a moment before the caller's priced_at.
--     M6  its header comment says what the stale views are now.
--
-- Who is calling: only through platform_private.app_uid() and app_role()
-- (store_charges' override_by and staff_may(); the reads as before; edit_return_time() and
-- swap_rental_unit() as before). Nothing reads auth.* (caller pin 20).
--
-- Lock order (plan §4.2, §4.3; root CLAUDE.md): unchanged. store_charges()
-- takes no lock (the price-change check reads the caller's role and the
-- shop's setting, never a row lock). edit_return_time() takes the order's
-- row only, as before. swap_rental_unit() answers its stale view before its
-- first lock, as before. The 6-second lock timeouts and the grants are set
-- again as they were. The charge-writers list is unchanged: store_charges()
-- was already on it, and no new writer of order_charges is added.

-- 1. The functions are as 20261202000100 to 20261206000100 left them --------------------

do $guard$
declare
  v_expected constant jsonb := jsonb_build_object(
    'platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean,text[])',
      'a6b2d415823f31ff3b96da25c040fd55',
    'platform.edit_return_time(uuid,uuid,uuid,jsonb)', '953807ca56bb7e1fe78bb7843fa9f033',
    'platform.swap_rental_unit(uuid,uuid,uuid,jsonb)', '9bd4c9a5b4e0fcfab0fd3ad86d36160c',
    'platform.order_history(uuid,uuid)', '1882b01d97a6f922fd7a77ebb4818243',
    'platform.order_view(uuid,uuid)', 'c8ec31b3d0b81e8a8187edd1bd8c1c85',
    'platform_private.edit_charges(uuid,uuid,jsonb,text[])', 'd7f27138b12dfe2835bfcf695a7a6a83',
    'platform.extend_rental(uuid,uuid,uuid,jsonb)', '0f049ab80e1a716cdb9a8ffa5e1f600d',
    'platform.return_early(uuid,uuid,uuid,jsonb)', '3cc905b6ad880432313fe67b4cc6f039',
    'platform.revert_return(uuid,uuid,uuid)', '7d2346898412b6d538454bac05edf4a4'
  );
  v_name text;
  v_md5 text;
begin
  for v_name in select jsonb_object_keys(v_expected) loop
    select md5(p.prosrc) into v_md5
    from pg_proc p
    where p.oid = v_name::regprocedure;
    if v_md5 is distinct from v_expected ->> v_name then
      raise exception '% is not the body 20261202000100 to 20261206000100 left (md5 %, expected %)',
        v_name, v_md5, v_expected ->> v_name;
    end if;
  end loop;
end;
$guard$;

-- 1b. A price change's reason is optional (Mark, 4 Dec 2026) ------------------------------
-- Migration 2 asked a reason of every line with an override_by. A staff
-- price change is now marked by override_by (who changed it) alone; a
-- reason, when there is one, still needs who gave it. No line carries
-- either before this migration (nothing wrote them), so nothing is checked
-- against the new rule but what is written from now on.
alter table platform.order_lines drop constraint order_lines_override_check;
alter table platform.order_lines add constraint order_lines_override_check
  check (override_reason is null or (override_by is not null and length(btrim(override_reason)) between 1 and 500));

-- A price change's ratio (review of PR 110, S1; Mark, 4 Dec 2026: a change
-- survives a re-price as the same percentage off). price_change_num /
-- price_change_den is what the staff discount took off the rental's price
-- before it (฿600 to ฿450: 150 / 600), the same on every line of one change
-- and on every line that carries it; price_change_carried marks a line a
-- re-price carried the change onto (header, item 1c). Who changed it
-- (override_by) and the ratio come together, a ratio between 0 and 1.
alter table platform.order_lines
  add column price_change_num bigint,
  add column price_change_den bigint,
  add column price_change_carried boolean not null default false;
alter table platform.order_lines add constraint order_lines_price_change_check
  check (
    (override_by is null) = (price_change_num is null)
    and (price_change_num is null) = (price_change_den is null)
    and (price_change_num is null or price_change_num between 1 and price_change_den)
    and (not price_change_carried or override_by is not null)
  );

-- 2. store_charges ---------------------------------------------------------------------------
-- As stage 6 left it (guard above), with a staff price change on a line
-- (header, item 1). Everything else is unchanged.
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
    -- A difference is a change, never nothing; it, a swap and an early
    -- return carry no deposit (decision 37: the deposit is the first
    -- charge's), and their VAT has the total's sign. A swap or an early
    -- return may come to 0 ("no charge").
    if v_signed and ((v_difference and v_total = 0) or v_deposit <> 0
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

-- 3. edit_return_time ------------------------------------------------------------------------
-- As stage 6 left it (guard above), with "no_late_charge" (header, item 2;
-- the request's other keys and the reasons are as stage 6 describes them).
-- p_request: { "returned_at", "was_returned_at", "reason", "late_charge",
--              "waive_reason", "difference", "no_late_charge" }
create or replace function platform.edit_return_time(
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
  v_key text;
  v_at timestamptz;
  v_was timestamptz;
  v_reason text;
  v_charge jsonb;
  v_waive text;
  v_difference jsonb;
  v_main record;
  v_rentals uuid[];
  v_status text;
  v_currency text;
  v_grace integer;
  v_late boolean;
  v_line jsonb;
  v_index bigint;
  v_old record;
  v_old_amount bigint;
  v_new_amount bigint;
  v_money boolean;
  v_before uuid[];
  v_new_id uuid;
  -- "no_late_charge": true (Mark, 4 Dec 2026), as return_rental() takes it.
  v_free boolean := false;
begin
  if platform_private.app_role() is not distinct from 'service_role'
    or not platform_private.has_role(p_tenant_id, platform_private.booking_roles('orders'))
    or not platform_private.staff_may(p_tenant_id, 'edit_return_time')
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_order_id is null or p_rental_id is null or p_request is null
    or jsonb_typeof(p_request) <> 'object'
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in (
      'returned_at', 'was_returned_at', 'reason', 'late_charge', 'waive_reason', 'difference',
      'no_late_charge')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_at := platform_private.json_time(p_request, 'returned_at', 'invalid_request');
  v_was := platform_private.json_time(p_request, 'was_returned_at', 'invalid_request');
  v_reason := btrim(p_request ->> 'reason');
  if v_at is null or v_was is null or jsonb_typeof(p_request -> 'reason') is distinct from 'string'
    or length(v_reason) not between 1 and 500
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if p_request ? 'late_charge' and jsonb_typeof(p_request -> 'late_charge') <> 'null' then
    v_charge := p_request -> 'late_charge';
  end if;
  if p_request ? 'waive_reason' and jsonb_typeof(p_request -> 'waive_reason') <> 'null' then
    v_waive := btrim(p_request ->> 'waive_reason');
    if jsonb_typeof(p_request -> 'waive_reason') <> 'string'
      or length(v_waive) not between 1 and 500 or v_charge is not null
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  if p_request ? 'difference' and jsonb_typeof(p_request -> 'difference') <> 'null' then
    v_difference := p_request -> 'difference';
  end if;
  -- A late time the app priced at 0 (a few hours booked are billed a whole
  -- day): recorded late with no late charge and no waiver (Mark, 4 Dec
  -- 2026), with return_rental()'s guards: exactly true (not "yes", not
  -- false), never beside a late charge or a waiver. "returned_at" is
  -- always sent here. The database can't check the 0 itself (the price is
  -- the app's): the price-trust limit of §14, as for return_rental().
  if p_request ? 'no_late_charge' then
    if p_request -> 'no_late_charge' is distinct from 'true'::jsonb
      or v_charge is not null or v_waive is not null
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_free := true;
  end if;
  select t.currency, t.late_return_grace_minutes into v_currency, v_grace
  from platform.tenants t where t.id = p_tenant_id;
  if v_charge is not null then
    if jsonb_typeof(v_charge) <> 'object' or v_charge ->> 'kind' is distinct from 'late_return'
      or coalesce(platform_private.json_whole(v_charge, 'total', 'invalid_charge'), 0) <= 0
      or coalesce(platform_private.json_whole(v_charge, 'deposit', 'invalid_charge'), 0) <> 0
      or jsonb_typeof(v_charge -> 'lines') is distinct from 'array'
      or jsonb_array_length(v_charge -> 'lines') = 0
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_charge), null, 200, false,
      array['late_return']);
  end if;
  if v_difference is not null then
    if jsonb_typeof(v_difference) <> 'object' or v_difference ->> 'kind' is distinct from 'difference' then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_difference), null, 200, false,
      array['difference']);
  end if;
  if not exists (
    select 1 from platform.orders o where o.id = p_order_id and o.tenant_id = p_tenant_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- The order's row: the only lock (§4.3). Everything is read under it.
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  select o.status into v_status from platform.orders o where o.id = p_order_id;
  select n.return_id, n.return_charge_id, n.returned_at, n.ends_at, n.status, n.late_charged
  into v_main
  from platform.rentals n
  where n.id = p_rental_id and n.tenant_id = p_tenant_id and n.order_id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_main.return_id is null or v_main.status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_returned');
  end if;
  if v_status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_booked');
  end if;
  if v_main.returned_at is distinct from v_was then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  -- The rentals that return wrote, as return_rental() ordered them: the one
  -- named first, then the extras by position (the late charge's indexes).
  select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
  into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.return_id = v_main.return_id;
  select c.id, c.kind, c.status, c.total,
    -- Money on it, as revert_return() counts it: a credit charge set against
    -- it (a credit_applied row) is not money (review of PR 102).
    coalesce((
      select sum(a.amount)
      from platform.payment_allocations a
      join platform.payments f on f.id = a.payment_id and f.kind <> 'credit_applied'
      where a.charge_id = c.id), 0) as held
  into v_old
  from platform.order_charges c where c.id = v_main.return_charge_id;
  if v_old.kind = 'early_return' then
    return jsonb_build_object('ok', false, 'reason', 'early_return');
  end if;
  if v_at > clock_timestamp() then
    return jsonb_build_object('ok', false, 'reason', 'in_the_future');
  end if;
  if exists (
    select 1 from platform.rentals n
    where n.id = any (v_rentals) and n.picked_up_at is not null and n.picked_up_at > v_at
  ) then
    return jsonb_build_object('ok', false, 'reason', 'before_pickup');
  end if;
  if v_at = v_main.returned_at then
    return jsonb_build_object('ok', false, 'reason', 'unchanged');
  end if;

  v_late := v_at > v_main.ends_at + make_interval(mins => v_grace);
  -- A time that is not late takes no charge, no waiver and no
  -- "no_late_charge" (nothing to say it is free of).
  if not v_late and (v_charge is not null or v_waive is not null or v_free) then
    return jsonb_build_object('ok', false, 'reason', 'not_late');
  end if;
  if v_late and v_waive is not null and not platform_private.staff_may(p_tenant_id, 'waive_late_charge')
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  -- Late with nothing to pay needs no waiver: no charge is stored, and the
  -- new late amount below is 0.
  if v_late and v_charge is null and v_waive is null and not v_free then
    return jsonb_build_object(
      'ok', false, 'reason', 'late_charge_needed',
      'late_from', v_main.ends_at + make_interval(mins => v_grace), 'ends_at', v_main.ends_at);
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
    for v_line in select e.value from jsonb_array_elements(v_charge -> 'lines') e loop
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

  -- What the return's late charges come to now, and with the new time.
  -- Once a difference was stored beside the late charge (late_charged set),
  -- every later edit is a difference too, whatever the charge holds now: a
  -- refund off the late charge must not leave the difference behind when the
  -- charge is voided (review of PR 102).
  v_money := v_main.late_charged is not null
    or (v_old.id is not null and v_old.status <> 'void' and v_old.held <> 0);
  v_old_amount := coalesce(
    v_main.late_charged, case when v_old.id is not null and v_old.status <> 'void' then v_old.total end, 0);
  v_new_amount := coalesce(platform_private.json_int(v_charge, 'total', 'invalid_charge'), 0);
  if v_money then
    if v_new_amount = v_old_amount then
      if v_difference is not null then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
    elsif v_difference is null
      or platform_private.json_int(v_difference, 'total', 'invalid_charge')
        is distinct from v_new_amount - v_old_amount
    then
      return jsonb_build_object(
        'ok', false, 'reason', 'difference_needed', 'amount', v_new_amount - v_old_amount);
    end if;
  elsif v_difference is not null then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;

  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    select coalesce(array_agg(c.id), '{}') into v_before
    from platform.order_charges c where c.tenant_id = p_tenant_id and c.order_id = p_order_id;
    if v_money then
      if v_difference is not null then
        perform platform_private.store_charges(
          p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_difference), v_rentals,
          cardinality(v_rentals), true, array['difference']);
      end if;
      update platform.rentals n set returned_at = v_at, late_charged = v_new_amount
      where n.id = any (v_rentals);
    else
      update platform.order_charges c set status = 'void'
      where c.id = v_old.id and c.status = 'open';
      if v_charge is not null then
        perform platform_private.store_charges(
          p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_charge), v_rentals,
          cardinality(v_rentals), true, array['late_return']);
      end if;
      select c.id into v_new_id
      from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.id <> all (v_before);
      update platform.rentals n
      set returned_at = v_at, return_charge_id = v_new_id, late_charged = null
      where n.id = any (v_rentals);
    end if;
    if v_money and v_difference is not null then
      select c.id into v_new_id
      from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.id <> all (v_before);
    end if;

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'edit_return_time', null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'was_returned_at', v_main.returned_at,
        'returned_at', v_at, 'reason', v_reason, 'late', v_late,
        'waived', v_waive is not null, 'waive_reason', v_waive,
        'no_late_charge', v_free,
        'voided_charge_id', case when not v_money then v_old.id end,
        'charge_id', v_new_id, 'with_money', v_money));
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id),
    'rental_ids', to_jsonb(v_rentals), 'returned_at', v_at, 'late', v_late,
    'charge_id', v_new_id, 'with_money', v_money);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.edit_return_time(uuid, uuid, uuid, jsonb)
  from public, anon, service_role;
grant execute on function platform.edit_return_time(uuid, uuid, uuid, jsonb) to authenticated;
alter function platform.edit_return_time(uuid, uuid, uuid, jsonb) set lock_timeout = '6s';

-- 4. swap_rental_unit ------------------------------------------------------------------------
-- As 20261206000100 left it (guard above), with the new bike's stale view
-- read anew (header, item 3: M3, M4). What it is now (M6: the comment of
-- 20261206000100 spoke of "the product the unit was last moved off"):
--   * Two stale views, after a move_unit() that committed before this call
--     read anything, are answered try_again before any lock (nothing
--     written), and priced again by the caller from what the order is now.
--     The re-read under the locks can't see them: the move landed before
--     the unlocked read.
--       - the old bike: a credit line naming the product its credited
--         period line was priced for, while the old bike's reservation
--         names another (the move took the reservation with it);
--       - the new bike: a period line naming a product the new bike's unit
--         was on at some moment since the charge was priced (its priced_at
--         less two minutes), read from units_audit, though the unit is on
--         another product now: however many moves since.
--   * Any other product on either line is invalid_charge: the caller's
--     mistake, a product the unit left before the charge was priced
--     included (it would be try_again on every retry otherwise).
--   * A manual price needs staff_can_change_price (Mark, 3 Dec 2026):
--     price_change_not_allowed before any lock.
-- Reasons: as stage 6's, with try_again for the stale views and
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
  -- period holds the swap time, on a charge that is not void. The swap's
  -- new period line runs to its end; its credit line names the old bike.
  select l.id, l.period_end, l.product_id into v_period
  from platform.order_lines l
  join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
  where l.rental_id = p_rental_id and l.kind = 'period' and l.closed_at is null
    and l.period_start <= v_at and l.period_end > v_at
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

-- 5. order_history ---------------------------------------------------------------------------
-- As 20261204000100 left it (guard above; its description is there), a
-- price change known by override_by, its reason optional (header, 1b).
create or replace function platform.order_history(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  if not platform_private.reads_orders(platform_private.read_role(p_tenant_id)) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if not exists (
    select 1 from platform.orders o where o.id = p_order_id and o.tenant_id = p_tenant_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object('ok', true, 'events', coalesce((
    select jsonb_agg(jsonb_build_object(
        'at', e.at, 'event', e.event, 'by', platform_private.person_name(e.actor),
        'detail', e.detail)
      order by e.at, e.k, e.id)
    from (
      select a.at, 1 as k, a.id::text as id, a.actor, a.action as event,
        jsonb_strip_nulls(jsonb_build_object(
          'status', a.after ->> 'status',
          'cancelled_by', a.after ->> 'cancelled_by',
          'cancel_reason', a.after ->> 'cancel_reason',
          'was_returned_at', a.after -> 'was_returned_at',
          'returned_at', a.after -> 'returned_at',
          'reason', a.after ->> 'reason',
          'late', a.after -> 'late',
          'waived', a.after -> 'waived',
          'waive_reason', a.after ->> 'waive_reason',
          'with_money', a.after -> 'with_money',
          'customer_changed', a.after -> 'customer_changed',
          'notes_changed', a.after -> 'notes_changed',
          'coupon_amount', a.after -> 'coupon_amount',
          'channel', case when a.action in ('draft', 'reserve') then a.after ->> 'channel' end,
          'rental_ids', a.after -> 'rental_ids',
          'rental_id', a.after -> 'rental_id',
          -- change_dates: each rental's old and new dates.
          'rentals', case when a.action = 'change_dates' then (
            select jsonb_agg(jsonb_build_object(
                'rental_id', x.value -> 'rental_id',
                'starts_at', x.value -> 'starts_at', 'ends_at', x.value -> 'ends_at',
                'was_starts_at', x.value -> 'was_starts_at',
                'was_ends_at', x.value -> 'was_ends_at'))
            from jsonb_array_elements(a.after -> 'rentals') x) end,
          -- extend: the old and the new end.
          'was_ends_at', case when a.action = 'extend' then a.after -> 'was_ends_at' end,
          'ends_at', case when a.action = 'extend' then a.after -> 'ends_at' end,
          -- swap: when, and the old and new bike by plate and product.
          'at', case when a.action = 'swap' then a.after -> 'at' end,
          'from_plate', case when a.action = 'swap' then (
            select u.plate from platform.units u
            where u.tenant_id = p_tenant_id and u.id::text = a.after ->> 'from_unit_id') end,
          'to_plate', case when a.action = 'swap' then (
            select u.plate from platform.units u
            where u.tenant_id = p_tenant_id and u.id::text = a.after ->> 'to_unit_id') end,
          'from_product', case when a.action = 'swap' then (
            select p.name from platform.units u
            join platform.products p on p.id = u.product_id and p.tenant_id = p_tenant_id
            where u.tenant_id = p_tenant_id and u.id::text = a.after ->> 'from_unit_id') end,
          'to_product', case when a.action = 'swap' then (
            select p.name from platform.units u
            join platform.products p on p.id = u.product_id and p.tenant_id = p_tenant_id
            where u.tenant_id = p_tenant_id and u.id::text = a.after ->> 'to_unit_id') end,
          'repair', case when a.action = 'swap' then a.after -> 'repair' end,
          -- What became of a staff price change, by whoever made the call
          -- (Mark, 4 Dec 2026): kept at its percentage, or dropped.
          'percent_bp', case when a.action = 'price_change_kept' then a.after -> 'percent_bp' end,
          'price_change', case when a.action = 'return_early' then a.after ->> 'price_change' end))
          as detail
      from platform.audit_events a
      where a.tenant_id = p_tenant_id and a.entity = 'bookings'
        and a.entity_id = p_order_id::text
        and a.action in (
          'draft', 'reserve', 'add', 'confirm', 'save', 'change_dates', 'cancel',
          'cancel_rental', 'unreserve', 'restore', 'swap_coupon', 'assign', 'move',
          'pick_up', 'revert_pickup', 'return', 'revert_return', 'extend', 'swap',
          'return_early', 'edit_return_time', 'archive', 'unarchive', 'hold_expired',
          'expire', 'price_change_kept', 'price_change_dropped', 'price_change_restored')
      union all
      select p.created_at, 2, p.id::text, p.recorded_by, p.kind,
        jsonb_strip_nulls(jsonb_build_object(
          'amount', p.amount, 'currency', p.currency, 'method', p.method,
          'source', p.source, 'received_at', p.received_at))
      from platform.payments p
      where p.tenant_id = p_tenant_id and p.order_id = p_order_id
      union all
      -- A new staff price change: one entry for each rental's change,
      -- however many month lines it is spread over (Mark, 4 Dec 2026,
      -- decision 1: one line for the whole rental), with its reason when
      -- there is one (jsonb_strip_nulls). A kept change is said by the
      -- audit ("price_change_kept", above), once per call.
      select min(l.created_at), 3, min(l.id::text), l.override_by, 'price_changed',
        jsonb_strip_nulls(jsonb_build_object(
          'product_name', min(pr.name), 'list_price', sum(l.list_price),
          'amount', sum(l.amount), 'currency', min(l.currency),
          'reason', min(l.override_reason),
          'percent_bp', round(min(l.price_change_num) * 10000.0 / min(l.price_change_den))::integer))
      from platform.order_lines l
      left join platform.products pr on pr.id = l.product_id and pr.tenant_id = p_tenant_id
      where l.tenant_id = p_tenant_id and l.order_id = p_order_id
        and l.override_by is not null and not l.price_change_carried
      group by l.rental_id, l.created_at, l.override_by
    ) e), '[]'::jsonb));
end;
$function$;

revoke all on function platform.order_history(uuid, uuid) from public, anon;
grant execute on function platform.order_history(uuid, uuid) to authenticated, service_role;

-- 6. order_view ------------------------------------------------------------------------------
-- As 20261204000100 left it (guard above; its description is there), each
-- line with "price_changed" (header, 1b), and may.change_price false for
-- the server, as store_charges() has it (review of PR 110).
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
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id), '[]'::jsonb),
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

-- 7. set_price_change_rules and edit_charges ----------------------------------------------------
-- What a call may do with a rental's staff price change (review of PR 110,
-- S1; Mark's decisions of 4 Dec 2026; header, item 1c), set once per call
-- before its first lock, in a transaction-local setting that
-- store_charges() reads (platform.price_change_rules). For each rental the
-- call re-prices, its change's source, read from the database, never from
-- the caller: the latest changed line (override_by) on `p_from_charges`
-- (the charges a re-price replaces) or, when that is null, on the order's
-- charges that are not void (an extension, an early return, a swap's own
-- charge). A charge's lines are never edited, so what is read can't change
-- under the call. "shorter": the call makes the rental shorter (an early
-- return, or a date change to fewer days), where its change may be dropped
-- without the permission (decision 2). Merged into what the call set
-- before (a swap sets its own rental after edit_charges()). Only this
-- function sets the setting; each API call is its own transaction and
-- set_config is not reachable through it.
-- The rules themselves, for `p_rentals`: { rental_id: { num, den, by,
-- reason, shorter } }. A rental's change in force is read from its most
-- recently written period (or extra) line on a live charge (not void;
-- among `p_from_charges` when given), leaving out a line a later credit
-- line took back whole (the same period, minus the same amount: what a
-- re-price beside a paid charge, or a revert, writes). If that line has no
-- change, the rental has none (review of PR 110, S1: a paid charge is
-- never voided by a re-price, so its superseded changed line stays live;
-- Mark, 4 Dec 2026: a special price dropped on a booking stays dropped).
create function platform_private.price_change_rules_for(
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
      and not exists (
        select 1 from platform.order_lines t
        join platform.order_charges tc on tc.id = t.charge_id and tc.status <> 'void'
        where t.tenant_id = p_tenant_id and t.order_id = p_order_id
          and t.rental_id = l.rental_id and t.kind = 'credit'
          and t.period_start is not distinct from l.period_start
          and t.period_end is not distinct from l.period_end
          and t.amount = -l.amount)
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

create function platform_private.set_price_change_rules(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rentals uuid[],
  p_from_charges uuid[],
  p_shorter uuid[]
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  perform set_config('platform.price_change_rules', (
    coalesce(nullif(current_setting('platform.price_change_rules', true), '')::jsonb, '{}'::jsonb)
    || platform_private.price_change_rules_for(
      p_tenant_id, p_order_id, p_rentals, p_from_charges, p_shorter)
    -- A rental named but with no change in force loses any rule set before.
    - coalesce((
      select array_agg(r::text) from unnest(coalesce(p_rentals, '{}')) r
      where not (platform_private.price_change_rules_for(
        p_tenant_id, p_order_id, p_rentals, p_from_charges, p_shorter) ? r::text)), '{}')
  )::text, true);
end;
$function$;
revoke all on function platform_private.set_price_change_rules(uuid, uuid, uuid[], uuid[], uuid[])
  from public, anon, authenticated;

-- Whether the change in force of any of `p_rentals` is no longer what this
-- call's rules say (review of PR 110, L1): read again under the order's
-- row by a call that set its rules before its first lock (extend_rental(),
-- swap_rental_unit()), which then answers try_again with nothing written.
create function platform_private.price_change_rules_moved(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rentals uuid[],
  p_from_charges uuid[],
  p_shorter uuid[]
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_now jsonb := platform_private.price_change_rules_for(
    p_tenant_id, p_order_id, p_rentals, p_from_charges, p_shorter);
  v_set jsonb := coalesce(
    nullif(current_setting('platform.price_change_rules', true), '')::jsonb, '{}'::jsonb);
  v_rental uuid;
begin
  foreach v_rental in array coalesce(p_rentals, '{}') loop
    if (v_now -> v_rental::text) is distinct from (v_set -> v_rental::text) then
      return true;
    end if;
  end loop;
  return false;
end;
$function$;
revoke all on function platform_private.price_change_rules_moved(uuid, uuid, uuid[], uuid[], uuid[])
  from public, anon, authenticated;

-- edit_charges(): as 20261202000100 left it (guard above), with the
-- call's price-change rules set first (set_price_change_rules(): the
-- replaced charges' changes, and the rentals a date change makes shorter),
-- and the dry run of the charges given the order's rentals by position, so
-- every line is checked against its rental's rule before any lock.
create or replace function platform_private.edit_charges(
  p_tenant_id uuid,
  p_order_id uuid,
  p_request jsonb,
  p_kinds text[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_currency text;
  v_replaced uuid[] := '{}';
  v_changed uuid[] := '{}';
  v_shorter uuid[] := '{}';
begin
  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
  -- The replaced charges' changes, and the rentals a date change makes
  -- shorter (fewer days than they have now: "rentals" is change_rental_dates'
  -- list; the call reads the rentals again under its locks and answers
  -- try_again if they moved).
  if jsonb_typeof(p_request -> 'replace') = 'array' then
    select coalesce(array_agg(distinct (e.value ->> 'charge_id')::uuid), '{}') into v_replaced
    from jsonb_array_elements(p_request -> 'replace') e
    where jsonb_typeof(e.value) = 'object' and e.value ->> 'charge_id' ~ '^[0-9a-fA-F-]{36}$';
  end if;
  select coalesce(array_agg(distinct l.rental_id), '{}') into v_changed
  from platform.order_lines l
  where l.tenant_id = p_tenant_id and l.order_id = p_order_id
    and l.charge_id = any (v_replaced) and l.override_by is not null and l.rental_id is not null;
  if jsonb_typeof(p_request -> 'rentals') = 'array' then
    select coalesce(array_agg(n.id), '{}') into v_shorter
    from jsonb_array_elements(p_request -> 'rentals') e
    join platform.rentals n on n.tenant_id = p_tenant_id and n.order_id = p_order_id
      and n.id::text = e.value ->> 'rental_id'
    where jsonb_typeof(e.value) = 'object'
      and (e.value ->> 'ends_at') ~ '^\d{4}-' and (e.value ->> 'starts_at') ~ '^\d{4}-'
      -- Fewer rental days (Mark, 4 Dec 2026): whole days of 24 hours,
      -- counted up, so a move within the same number of days carries the
      -- price without asking (the app counts the same way).
      and ceil(extract(epoch from (e.value ->> 'ends_at')::timestamptz
          - (e.value ->> 'starts_at')::timestamptz) / 86400)
        < ceil(extract(epoch from n.ends_at - n.starts_at) / 86400);
  end if;
  perform platform_private.set_price_change_rules(
    p_tenant_id, p_order_id, v_changed, v_replaced, v_shorter);
  perform platform_private.store_charges(
    p_tenant_id, p_order_id, v_currency, p_request -> 'charges',
    platform_private.order_rental_ids(p_tenant_id, p_order_id), 200, false, p_kinds);
  perform platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', false);
  return p_request -> 'charges';
end;
$function$;
revoke all on function platform_private.edit_charges(uuid, uuid, jsonb, text[])
  from public, anon, authenticated;

-- 8. extend_rental -------------------------------------------------------------------------------
-- As 20261203000100 left it (guard above; its description is there), with
-- the price-change rules of the rentals it extends (Mark, 4 Dec 2026,
-- decision 2: a longer rental keeps its change, the same percentage off).
create or replace function platform.extend_rental(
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
  v_new_end timestamptz;
  v_was_end timestamptz;
  v_charges jsonb;
  v_charge jsonb;
  v_line jsonb;
  v_from timestamptz;
  v_to timestamptz;
  v_main_line boolean;
  v_index bigint;
  v_rentals uuid[];
  v_res uuid[];
  v_blocks uuid[];
  v_units uuid[];
  v_periods tstzrange[];
  v_new_periods tstzrange[];
  v_block_res uuid[];
  v_products uuid[];
  v_locations uuid[];
  v_locked uuid[];
  v_status text;
  v_currency text;
  v_in_way record;
  v_before uuid[];
  v_charge_ids uuid[];
  v_i integer;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null or p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('ends_at', 'was_ends_at', 'charges') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_new_end := platform_private.json_time(p_request, 'ends_at', 'invalid_request');
  v_was_end := platform_private.json_time(p_request, 'was_ends_at', 'invalid_request');
  v_charges := p_request -> 'charges';
  if v_new_end is null or v_was_end is null
    or jsonb_typeof(v_charges) is distinct from 'array'
    or jsonb_array_length(v_charges) not between 1 and 60
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_new_end <= v_was_end then
    return jsonb_build_object('ok', false, 'reason', 'not_later');
  end if;
  -- The charges' shape, as store_charges() would store them.
  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
  perform platform_private.store_charges(
    p_tenant_id, p_order_id, v_currency, v_charges, null, 200, false, array['extension']);
  -- One after another from the old end to the new, each due at its start,
  -- every line of a charge billing that charge's period, the rental named
  -- on each.
  v_from := v_was_end;
  for v_i in 0..jsonb_array_length(v_charges) - 1 loop
    v_charge := v_charges -> v_i;
    if jsonb_array_length(coalesce(v_charge -> 'lines', '[]'::jsonb)) = 0
      or platform_private.json_time(v_charge, 'due_at', 'invalid_charge') is distinct from v_from
      or coalesce(platform_private.json_whole(v_charge, 'deposit', 'invalid_charge'), 0) <> 0
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    v_to := platform_private.json_time(v_charge -> 'lines' -> 0, 'period_end', 'invalid_charge');
    v_main_line := false;
    for v_line in select e.value from jsonb_array_elements(v_charge -> 'lines') e loop
      if v_line ->> 'kind' not in ('period', 'extra')
        or platform_private.json_time(v_line, 'period_start', 'invalid_charge') is distinct from v_from
        or platform_private.json_time(v_line, 'period_end', 'invalid_charge') is distinct from v_to
      then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      if platform_private.json_whole(v_line, 'rental', 'invalid_charge') = 0
        and v_line ->> 'kind' = 'period'
      then
        v_main_line := true;
      end if;
    end loop;
    if v_to is null or v_to <= v_from or not v_main_line then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    v_from := v_to;
  end loop;
  if v_from is distinct from v_new_end then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;
  if not exists (
    select 1 from platform.rentals n
    where n.id = p_rental_id and n.tenant_id = p_tenant_id and n.order_id = p_order_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- 1. Unlocked: the rental and the extras that end with it (the named one
  -- first, then the extras by position: the charge lines' indexes), their
  -- live reservations and blocks, and each block's new period.
  select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
  into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
    and (n.id = p_rental_id or (n.parent_rental_id = p_rental_id and n.ends_at = v_was_end
      -- An extra still reserved or out: one returned on its own stays as it is
      -- (review of PR 102).
      and exists (
        select 1 from platform.reservations x
        where x.rental_id = n.id and x.state in ('reserved', 'out'))));
  if p_rental_id <> all (v_rentals) then
    return jsonb_build_object('ok', false, 'reason', 'not_extendable');
  end if;
  -- A staff price change on a rental it extends carries on, the same
  -- percentage off the added time, without asking (Mark, 4 Dec 2026,
  -- decision 2): each extension line of such a rental keeps it (or, with
  -- staff_can_change_price, makes a new one); the source is the change on
  -- its charges that are not void (header, item 1c).
  perform platform_private.set_price_change_rules(p_tenant_id, p_order_id, v_rentals, null, '{}');
  if exists (
    select 1 from platform.rentals n where n.id = any (v_rentals) and n.ends_at <> v_was_end
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if exists (
    select 1 from unnest(v_rentals) t(id)
    where not exists (
      select 1 from platform.reservations r
      where r.rental_id = t.id and r.state in ('reserved', 'out'))
  ) or exists (
    select 1 from platform.reservations r where r.rental_id = any (v_rentals) and r.state = 'held'
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_extendable');
  end if;
  if exists (
    select 1 from jsonb_array_elements(v_charges) c, jsonb_array_elements(c.value -> 'lines') e
    where (e.value ->> 'rental')::bigint >= cardinality(v_rentals)
  ) then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;
  select coalesce(array_agg(r.id order by r.id), '{}'),
    coalesce(array_agg(r.product_id order by r.id), '{}'),
    coalesce(array_agg(r.location_id order by r.id), '{}')
  into v_res, v_products, v_locations
  from platform.reservations r
  where r.rental_id = any (v_rentals) and r.state in ('reserved', 'out');
  select coalesce(array_agg(b.id order by b.id), '{}'),
    coalesce(array_agg(b.unit_id order by b.id), '{}'),
    coalesce(array_agg(b.period order by b.id), '{}'),
    coalesce(array_agg(tstzrange(lower(b.period), v_new_end + (upper(r.block_period) - r.ends_at), '[)')
      order by b.id), '{}'),
    coalesce(array_agg(b.reservation_id order by b.id), '{}')
  into v_blocks, v_units, v_periods, v_new_periods, v_block_res
  from platform.unit_blocks b
  join platform.reservations r on r.id = b.reservation_id
  where b.reservation_id = any (v_res);

  -- 2. Locks: products and places, then the units of the blocks it moves.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  perform platform_private.lock_units(v_units);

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
  if platform_private.price_change_rules_moved(p_tenant_id, p_order_id, v_rentals, null, '{}') then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;

  -- 4. Read again: everything chosen before the locks.
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) or v_rentals is distinct from (
    select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
    from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
      and (n.id = p_rental_id or (n.parent_rental_id = p_rental_id and n.ends_at = v_was_end
        and exists (
          select 1 from platform.reservations x
          where x.rental_id = n.id and x.state in ('reserved', 'out'))))
  ) or exists (
    select 1 from platform.rentals n where n.id = any (v_rentals) and n.ends_at <> v_was_end
  ) or v_res is distinct from (
    select coalesce(array_agg(r.id order by r.id), '{}') from platform.reservations r
    where r.rental_id = any (v_rentals) and r.state in ('reserved', 'out')
  ) or exists (
    select 1 from platform.reservations r where r.rental_id = any (v_rentals) and r.state = 'held'
  ) or (
    select count(*) from platform.unit_blocks b where b.reservation_id = any (v_res)
  ) <> cardinality(v_blocks) or exists (
    select 1
    from unnest(v_blocks, v_units, v_periods) t(id, u, p)
    left join platform.unit_blocks b on b.id = t.id
    where b.id is null or b.unit_id <> t.u or b.period <> t.p
  ) or exists (
    -- Under the unit locks: each unit is still the product and place its
    -- reservation names (a move_unit() needs the unit's lock).
    select 1
    from unnest(v_units, v_block_res) t(u, r)
    join platform.reservations x on x.id = t.r
    where not exists (
      select 1 from platform.units u
      where u.id = t.u and u.product_id = x.product_id and u.location_id = x.location_id)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;

  perform 1 from platform.units u where u.id = any (v_units) order by u.id for key share;

  -- 5. Write: rentals, reservations, blocks, then the charges.
  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_res) order by r.id for update;
    -- Holds that have run out on these products go first: their blocks would
    -- meet the longer ones at the constraint.
    perform platform_private.expire_holds(p_tenant_id, v_products, v_locations, now());
    -- The booking in the way, by name: not this rental's own blocks, not a
    -- hold that has run out.
    select r.booking_id, o.number, b.reservation_id is null as downtime into v_in_way
    from unnest(v_units, v_new_periods, v_blocks) t(u, p, id)
    join platform.unit_blocks b on b.unit_id = t.u and b.period && t.p and b.id <> all (v_blocks)
    left join platform.reservations r on r.id = b.reservation_id
    left join platform.orders o on o.id = r.booking_id
    where not (b.kind = 'hold' and r.state = 'held' and r.hold_expires_at <= now())
    order by lower(b.period), b.id
    limit 1;
    if found then
      return jsonb_build_object(
        'ok', false, 'reason', 'unit_taken', 'downtime', v_in_way.downtime,
        'order_id', v_in_way.booking_id, 'order_number', v_in_way.number);
    end if;

    update platform.rentals n set ends_at = v_new_end where n.id = any (v_rentals);
    update platform.reservations r
    set ends_at = v_new_end,
      block_period = tstzrange(lower(r.block_period), v_new_end + (upper(r.block_period) - r.ends_at), '[)')
    where r.id = any (v_res);
    update platform.unit_blocks b set period = t.p
    from unnest(v_blocks, v_new_periods) t(id, p)
    where b.id = t.id;

    select coalesce(array_agg(c.id), '{}') into v_before
    from platform.order_charges c where c.tenant_id = p_tenant_id and c.order_id = p_order_id;
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, v_charges, v_rentals, cardinality(v_rentals), true,
      array['extension']);
    select coalesce(array_agg(c.id order by c.due_at, c.id), '{}') into v_charge_ids
    from platform.order_charges c
    where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.id <> all (v_before);

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'extend', null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_res),
        'was_ends_at', v_was_end, 'ends_at', v_new_end, 'charge_ids', to_jsonb(v_charge_ids)));
  exception
    when exclusion_violation then
      return jsonb_build_object('ok', false, 'reason', 'unit_taken');
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id),
    'rental_ids', to_jsonb(v_rentals), 'ends_at', v_new_end, 'charge_ids', to_jsonb(v_charge_ids));
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.extend_rental(uuid, uuid, uuid, jsonb) from public, anon;
grant execute on function platform.extend_rental(uuid, uuid, uuid, jsonb)
  to authenticated, service_role;
alter function platform.extend_rental(uuid, uuid, uuid, jsonb) set lock_timeout = '6s';

-- 9. return_early --------------------------------------------------------------------------------
-- As 20261203000100 left it (guard above; its description is there), with
-- the choice for a rental with a staff price change (Mark, 4 Dec 2026,
-- decision 2): "price_change" keep, recalculate (the default on the page)
-- or new, and for the last two one difference charge. A rental with a
-- change returned early without a choice answers price_change_choice_needed.
-- p_request: { "returned_at", "charge", "price_change", "charges" }
create or replace function platform.return_early(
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
  v_choice text;
  v_difference jsonb;
  v_has_change boolean := false;
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'work');
  v_key text;
  v_sent_at timestamptz;
  v_charge jsonb;
  v_line jsonb;
  v_leftover text;
  v_rentals uuid[];
  v_target uuid[];
  v_units uuid[];
  v_locked uuid[];
  v_status text;
  v_currency text;
  v_main record;
  v_now timestamptz;
  v_at timestamptz;
  v_index bigint;
  v_block record;
  v_end timestamptz;
  v_clipped uuid[] := '{}';
  v_before uuid[];
  v_charge_id uuid;
  v_return_id uuid := gen_random_uuid();
  v_closed uuid[];
  v_credit bigint;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null or p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('returned_at', 'charge', 'price_change', 'charges') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_sent_at := platform_private.json_time(p_request, 'returned_at', 'invalid_request');
  v_charge := p_request -> 'charge';
  -- A rental with a staff price change, returned early (Mark, 4 Dec 2026,
  -- decision 2): "price_change" is the choice for the days used: "keep"
  -- (the same percentage off: the early_return charge alone, as before),
  -- "recalculate" (the standard price: a difference charge taking back
  -- what was charged for the time used and billing it at list, its period
  -- line marked price_change_dropped) or "new" (a new price, the same
  -- shape with the period line a new change, needing
  -- staff_can_change_price). "charges" is that one difference charge.
  v_choice := p_request ->> 'price_change';
  v_difference := p_request -> 'charges';
  if (p_request ? 'price_change' and (jsonb_typeof(p_request -> 'price_change') <> 'string'
      or v_choice not in ('keep', 'recalculate', 'new')))
    or (v_difference is not null and (jsonb_typeof(v_difference) <> 'array'
      or jsonb_array_length(v_difference) <> 1
      or v_choice is distinct from 'recalculate' and v_choice is distinct from 'new'))
    or (v_choice in ('recalculate', 'new') and v_difference is null)
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if jsonb_typeof(v_charge) is distinct from 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
  perform platform_private.store_charges(
    p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_charge), null, 200, false,
    array['early_return']);
  if v_difference is not null then
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, v_difference, null, 200, false, array['difference']);
    -- Its lines: credits (what was charged for the time used, taken back)
    -- and the main rental's period line for the time used, marked as the
    -- choice says.
    if exists (
      select 1 from jsonb_array_elements(v_difference -> 0 -> 'lines') e
      where e.value ->> 'kind' not in ('credit', 'period')
        or (e.value ->> 'kind' = 'period' and (
          e.value -> 'rental' is distinct from '0'::jsonb
          or (v_choice = 'recalculate' and e.value -> 'price_change_dropped' is distinct from 'true'::jsonb)
          or (v_choice = 'new' and e.value -> 'price_changed' is distinct from 'true'::jsonb)))
    ) or (
      select count(*) from jsonb_array_elements(v_difference -> 0 -> 'lines') e
      where e.value ->> 'kind' = 'period') <> 1
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
  end if;
  v_leftover := v_charge -> 'snapshot' -> 'rental_change' ->> 'leftover';
  if v_leftover is null
    or v_leftover not in ('credit', 'refund', 'no_charge')
    or platform_private.json_int(v_charge, 'total', 'invalid_charge') > 0
    -- "No charge": the shop keeps the unused part, so the charge is 0
    -- (review of PR 102).
    or (v_leftover = 'no_charge' and platform_private.json_int(v_charge, 'total', 'invalid_charge') <> 0)
    or exists (
      select 1 from jsonb_array_elements(coalesce(v_charge -> 'lines', '[]'::jsonb)) e
      where e.value ->> 'kind' <> 'credit')
  then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;
  if not platform_private.rental_change_allowed(p_tenant_id, 'leftover', v_leftover) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if not exists (
    select 1 from platform.rentals n
    where n.id = p_rental_id and n.tenant_id = p_tenant_id and n.order_id = p_order_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- 1. Unlocked: the rental and its extras that are out, the named one
  -- first, then the extras by position (the charge's line indexes).
  select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
  into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
    and (n.id = p_rental_id or n.parent_rental_id = p_rental_id)
    and exists (select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'out');

  -- 2. Locks: products and places, then the units of the blocks it ends.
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
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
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
    select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
    from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
      and (n.id = p_rental_id or n.parent_rental_id = p_rental_id)
      and exists (
        select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'out')
  ) or v_target is distinct from (
    select coalesce(array_agg(r.id order by r.id), '{}') from platform.reservations r
    where r.rental_id = any (v_rentals) and r.state = 'out'
  ) or v_units is distinct from (
    select coalesce(array_agg(distinct b.unit_id), '{}')
    from platform.unit_blocks b where b.reservation_id = any (v_target)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if p_rental_id <> all (v_rentals) then
    return jsonb_build_object('ok', false, 'reason', 'not_out');
  end if;
  -- The rentals it returns early with their changes: it makes them
  -- shorter, so a change may be dropped there without the permission
  -- (decision 2). The main rental's change needs the choice.
  perform platform_private.set_price_change_rules(
    p_tenant_id, p_order_id, v_rentals, null, v_rentals);
  v_has_change := (
    nullif(current_setting('platform.price_change_rules', true), '')::jsonb
  ) ? p_rental_id::text;
  if v_has_change and v_choice is null then
    return jsonb_build_object('ok', false, 'reason', 'price_change_choice_needed');
  end if;
  if not v_has_change and v_choice is not null then
    raise exception 'invalid_request' using errcode = '22023';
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
  if v_at >= v_main.ends_at then
    return jsonb_build_object('ok', false, 'reason', 'not_early');
  end if;
  -- Each credit line takes back part of a period of one of the rentals
  -- returned, from the return time on.
  for v_line in select e.value from jsonb_array_elements(coalesce(v_charge -> 'lines', '[]'::jsonb)) e loop
    v_index := platform_private.json_whole(v_line, 'rental', 'invalid_charge');
    if v_index is null or v_index >= cardinality(v_rentals)
      or platform_private.json_time(v_line, 'period_start', 'invalid_charge') < v_at
      or platform_private.json_time(v_line, 'period_end', 'invalid_charge') > (
        select n.ends_at from platform.rentals n where n.id = v_rentals[v_index + 1])
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
  end loop;

  perform 1 from platform.units u where u.id = any (v_units) order by u.id for key share;

  -- 5. Write: rentals, reservations, blocks, then the charge.
  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_target) order by r.id for update;

    for v_block in
      select b.id, b.unit_id, b.period, upper(r.block_period) - r.ends_at as buffer_after
      from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      where b.reservation_id = any (v_target)
      order by hashtext(b.unit_id::text), b.unit_id
    loop
      v_end := platform_private.block_end_at(v_block.id, v_at, v_block.buffer_after);
      if v_end < v_at + v_block.buffer_after then
        v_clipped := v_clipped || v_block.unit_id;
      end if;
      if upper_inf(v_block.period) or v_end <> upper(v_block.period) then
        update platform.unit_blocks b set period = tstzrange(lower(b.period), v_end, '[)')
        where b.id = v_block.id;
      end if;
    end loop;
    update platform.reservations r set state = 'returned' where r.id = any (v_target);

    select coalesce(array_agg(c.id), '{}') into v_before
    from platform.order_charges c where c.tenant_id = p_tenant_id and c.order_id = p_order_id;
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_charge), v_rentals,
      cardinality(v_rentals), true, array['early_return']);
    select c.id into v_charge_id
    from platform.order_charges c
    where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.id <> all (v_before);
    -- The choice for the days used: the difference charge (recalculate or
    -- new), each line checked against the rental's rule by store_charges();
    -- "keep" is said in History here, as a kept change is elsewhere.
    if v_difference is not null then
      perform platform_private.store_charges(
        p_tenant_id, p_order_id, v_currency, v_difference, v_rentals,
        cardinality(v_rentals), true, array['difference']);
    elsif v_choice = 'keep' then
      perform platform_private.audit(
        p_tenant_id, 'bookings', p_order_id::text, 'price_change_kept', null,
        jsonb_build_object(
          'rental_id', p_rental_id,
          'percent_bp', round((current_setting('platform.price_change_rules', true)::jsonb
            -> p_rental_id::text ->> 'num')::numeric * 10000
            / (current_setting('platform.price_change_rules', true)::jsonb
            -> p_rental_id::text ->> 'den')::numeric)::integer));
    end if;

    -- The billed periods left unused: closed at the return time
    -- (revert_return() opens them again by that time).
    with closed as (
      update platform.order_lines l set closed_at = v_at
      from platform.order_charges c
      where c.id = l.charge_id and c.status <> 'void' and l.rental_id = any (v_rentals)
        and l.kind in ('period', 'extra') and l.closed_at is null and l.period_end > v_at
      returning l.id
    )
    select coalesce(array_agg(closed.id order by closed.id), '{}') into v_closed from closed;

    update platform.rentals n
    set returned_at = v_at, returned_by = platform_private.app_uid(),
      return_id = v_return_id, return_charge_id = v_charge_id
    where n.id = any (v_rentals);

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'return_early', null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_target),
        'returned_at', v_at, 'charge_id', v_charge_id, 'leftover', v_leftover,
        'total', (v_charge ->> 'total'), 'closed_line_ids', to_jsonb(v_closed),
        'clipped_unit_ids', to_jsonb(v_clipped), 'price_change', v_choice));
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  v_credit := ((platform_private.order_money_core(p_tenant_id, p_order_id)) ->> 'credit')::bigint;
  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id),
    'rental_ids', to_jsonb(v_rentals), 'returned_at', v_at, 'charge_id', v_charge_id,
    'clipped_unit_ids', to_jsonb(v_clipped),
    'refund_due', case when v_leftover = 'refund'
      then least(v_credit, -platform_private.json_int(v_charge, 'total', 'invalid_charge'))
      else 0 end);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.return_early(uuid, uuid, uuid, jsonb) from public, anon;
grant execute on function platform.return_early(uuid, uuid, uuid, jsonb)
  to authenticated, service_role;
alter function platform.return_early(uuid, uuid, uuid, jsonb) set lock_timeout = '6s';

-- 10. revert_return ------------------------------------------------------------------------------
-- As 20261203000100 left it (guard above; its description is there), and
-- reverting an early return that recalculated a special price or set a
-- new one takes that return's difference charge back too (Mark, 4 Dec
-- 2026; review of PR 110, S2): voided without money, credited beside it
-- with money, said in History ("price_change_restored"). The order's row
-- is held (as before), so it stays a reviewed charge writer.
create or replace function platform.revert_return(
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
  -- The early return's difference charge (decision 2's recalculate or new
  -- price), taken back with the return (Mark, 4 Dec 2026).
  v_diff record;
  v_diff_money bigint;
  v_taken uuid;
  v_restored jsonb := '[]'::jsonb;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  select n.return_id, n.return_charge_id, n.status, n.returned_at, n.late_charged into v_main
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
  where r.rental_id = any (v_rentals) and r.state = 'returned' and r.swapped_at is null;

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
    where r.rental_id = any (v_rentals) and r.state = 'returned' and r.swapped_at is null
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if cardinality(v_target) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'not_returned');
  end if;
  -- Money on the return's charge: refused, nothing written. So is a return
  -- whose time was edited with money moved (a difference beside the charge,
  -- stage 6).
  if v_main.late_charged is not null then
    return jsonb_build_object('ok', false, 'reason', 'charge_has_money');
  end if;
  if v_main.return_charge_id is not null and exists (
    select 1 from platform.order_charges c
    where c.id = v_main.return_charge_id and c.status <> 'void'
  ) and coalesce((
    select sum(a.amount)
    from platform.payment_allocations a
    -- A credit charge set against it (credit_applied: not money, §6.4) is
    -- not money on it: the void undoes that row and the credit is back
    -- (stage 6; an early return's own credit, applied to an unpaid charge).
    join platform.payments f on f.id = a.payment_id and f.kind <> 'credit_applied'
    where a.charge_id = v_main.return_charge_id
  ), 0) <> 0 then
    return jsonb_build_object('ok', false, 'reason', 'charge_has_money');
  end if;

  perform 1 from platform.units u where u.id = any (v_units) order by u.id for key share;

  -- 5. Write: rentals, reservations, blocks, then the charge.
  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_target) order by r.id for update;

    -- Each block back to the booked end (the reservation's block_period,
    -- kept in step by extend_rental()). A reservation a swap closed is not
    -- among them: it stays returned (§14, stage 4).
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
    -- An early return's closed periods open again (they were closed at its
    -- time, stage 6).
    if exists (
      select 1 from platform.order_charges c
      where c.id = v_main.return_charge_id and c.kind = 'early_return'
    ) then
      update platform.order_lines l set closed_at = null
      where l.rental_id = any (v_rentals) and l.closed_at = v_main.returned_at;
    end if;
    update platform.rentals n
    set returned_at = null, returned_by = null, return_id = null, return_charge_id = null,
      late_charged = null
    where n.id = any (v_rentals);
    -- The return's charge, voided (it holds no money: checked above). The
    -- credit trigger runs and finds nothing to release.
    update platform.order_charges c set status = 'void'
    where c.id = v_main.return_charge_id and c.status = 'open';
    -- An early return that recalculated a special price, or set a new one,
    -- wrote a difference charge beside its own (return_early(), "price_change"
    -- in its snapshot, written in the same transaction). Reverting the return
    -- restores the special price whole (Mark, 4 Dec 2026): that charge is
    -- voided when it holds no money, and when it does it stays and a credit
    -- beside it takes it back line by line (each line's period and amount,
    -- negated: a period line becomes a credit line, a credit line a manual
    -- line). The rental's change is then in force again
    -- (price_change_rules_for() leaves out a line taken back whole).
    for v_diff in
      select c.id, c.total, c.tax_total, c.rate_groups, c.snapshot, c.currency
      from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id
        and c.kind = 'difference' and c.status <> 'void' and c.snapshot ? 'price_change'
        and c.created_at = (
          select r.created_at from platform.order_charges r where r.id = v_main.return_charge_id)
        and exists (
          select 1 from platform.order_lines l
          where l.charge_id = c.id and l.rental_id = any (v_rentals))
      order by c.id
    loop
      select coalesce(sum(a.amount), 0) into v_diff_money
      from platform.payment_allocations a
      join platform.payments f on f.id = a.payment_id and f.kind <> 'credit_applied'
      where a.charge_id = v_diff.id;
      if v_diff_money = 0 then
        update platform.order_charges c set status = 'void' where c.id = v_diff.id;
        v_restored := v_restored || jsonb_build_object('charge_id', v_diff.id, 'voided', true);
      else
        insert into platform.order_charges (
          tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total, deposit,
          rate_groups, snapshot
        )
        values (
          p_tenant_id, p_order_id, 'difference', v_diff.currency, now(), null,
          -v_diff.total, -v_diff.tax_total, 0,
          coalesce((
            select jsonb_agg(
              (select jsonb_object_agg(k.key, case
                  when k.key = 'rate_bp' then k.value
                  when jsonb_typeof(k.value) = 'number' then to_jsonb(-(k.value #>> '{}')::numeric)
                  when jsonb_typeof(k.value) = 'string' and (k.value #>> '{}') ~ '^-?\d+$'
                    then to_jsonb((-(k.value #>> '{}')::bigint)::text)
                  else k.value end)
               from jsonb_each(g.value) k))
            from jsonb_array_elements(v_diff.rate_groups) g), '[]'::jsonb),
          jsonb_build_object(
            'non_taxable', (-coalesce((v_diff.snapshot ->> 'non_taxable')::bigint, 0))::text,
            'totals', jsonb_build_object('total', (-v_diff.total)::text, 'vat', (-v_diff.tax_total)::text),
            'difference_of', jsonb_build_array(v_diff.id),
            'taken_back_by', 'revert_return')
        )
        returning id into v_taken;
        insert into platform.order_lines (
          tenant_id, order_id, charge_id, rental_id, kind, product_id, product_type,
          period_start, period_end, quantity, amount, tax_rate_bp, tax_profile_id,
          tax_profile_name, tax_inclusive, tax_amount, deposit, currency, note, position
        )
        select p_tenant_id, p_order_id, v_taken, l.rental_id,
          case when l.amount > 0 then 'credit' else 'manual' end,
          l.product_id, l.product_type, l.period_start, l.period_end, l.quantity,
          -l.amount, l.tax_rate_bp, l.tax_profile_id, l.tax_profile_name, l.tax_inclusive,
          -l.tax_amount, 0, l.currency, 'Taken back from charge ' || v_diff.id, l.position
        from platform.order_lines l where l.charge_id = v_diff.id;
        v_restored := v_restored || jsonb_build_object(
          'charge_id', v_diff.id, 'voided', false, 'credit_charge_id', v_taken);
      end if;
    end loop;
    if jsonb_array_length(v_restored) > 0 then
      perform platform_private.audit(
        p_tenant_id, 'bookings', p_order_id::text, 'price_change_restored', null,
        jsonb_build_object('rental_id', p_rental_id, 'charges', v_restored));
    end if;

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
alter function platform.revert_return(uuid, uuid, uuid) set lock_timeout = '6s';
revoke all on function platform.revert_return(uuid, uuid, uuid) from public, anon, service_role;
grant execute on function platform.revert_return(uuid, uuid, uuid) to authenticated;
