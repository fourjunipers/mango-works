-- Order follow-ups (after stage 9, PR 106, and the deposit follow-ups, PR
-- 107, with the Fable review of PR 107). docs/phase-3-plan.md §3.2, §3.8
-- row 12, §3.10, §4.2-4.4, §6.2, §6.3, §9.2 answer 8 and §14 (2-4 Dec 2026).
--
-- Builds on 20261207000100_platform_return_time_rule. No earlier migration
-- is touched. Six functions are re-created, each read from the database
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
--  1c. A price change survives a re-price as the same percentage off
--     (Mark, 4 Dec 2026; review of PR 110, S1). A change stores its ratio
--     on each line (price_change_num / price_change_den: the staff discount
--     over the rental's price before it, ฿150 / ฿600 for ฿600 to ฿450).
--     A re-price sends the rental's new lines with "price_change_carried":
--     true and "price_change_off", the staff discount it put on that line.
--     How the database tells a carried change from a new one, without
--     trusting the caller:
--       - the change carried is the rental's own latest change, read from
--         its lines (charges are never edited), never from the request;
--       - the line's staff discount must be that ratio of the line's price
--         before it (amount + price_change_off), rounded half up: the
--         percentage can't be raised or lowered (invalid_charge);
--       - carrying needs no staff_can_change_price only in a re-price of
--         the charges that hold the change: edit_charges() (every
--         re-price's dry run, before its locks) names those rentals in a
--         transaction-local setting, platform.price_change_carry; anywhere
--         else (an extension, a new order) carrying is a new change and
--         needs the permission;
--       - in such a re-price, a new line of a changed rental with neither
--         marker drops the change: price_change_not_allowed without the
--         permission (check_price_changes()).
--     A carried line keeps the source's override_by, override_reason and
--     ratio, marked price_change_carried; History says "price change kept
--     (25% off)" (order_history(), "price_change_kept", with percent_bp).
--     New columns on order_lines: price_change_num, price_change_den,
--     price_change_carried, with order_lines_price_change_check.
--     check_price_changes() is new; edit_charges() is re-created to call it.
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
    'platform_private.edit_charges(uuid,uuid,jsonb,text[])', 'd7f27138b12dfe2835bfcf695a7a6a83'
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
  v_source record;
  v_carry uuid[] := coalesce(
    string_to_array(nullif(current_setting('platform.price_change_carry', true), ''), ',')::uuid[],
    '{}');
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
          'price_change_off'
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
      -- A staff price change (§9.2 answer 8), new or carried (header, items
      -- 1 and 1c). The amount is still the caller's (the database can't
      -- price: the price-trust limit, §14); what is checked here is who may
      -- say the price was changed by hand, and that a carried change keeps
      -- its percentage. Checked in the dry run too, so every caller refuses
      -- it before its first lock.
      v_changed := false;
      v_carried := false;
      v_override := null;
      v_num := null;
      v_den := null;
      v_off := null;
      v_by := null;
      -- A new change: "price_changed": true (exactly true; null or no key is
      -- none), its ratio ("price_change_num" / "price_change_den": what the
      -- change took off the rental's price before it), and the reason when
      -- staff gave one (optional, Mark, 4 Dec 2026: 1 to 500 characters,
      -- blank is none).
      if v_line ? 'price_changed' and jsonb_typeof(v_line -> 'price_changed') <> 'null' then
        if v_line -> 'price_changed' is distinct from 'true'::jsonb then
          raise exception 'invalid_charge' using errcode = '22023';
        end if;
        v_changed := true;
      end if;
      -- A carried change: "price_change_carried": true, with
      -- "price_change_off", the staff discount on this line.
      if v_line ? 'price_change_carried' and jsonb_typeof(v_line -> 'price_change_carried') <> 'null' then
        if v_line -> 'price_change_carried' is distinct from 'true'::jsonb then
          raise exception 'invalid_charge' using errcode = '22023';
        end if;
        v_carried := true;
      end if;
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
      if (v_changed or v_carried) and (
        v_line_kind = 'credit'
        or (v_changed and v_carried)
        or (v_changed and (v_num is null or v_den is null or v_num < 1 or v_num > v_den))
        or (v_carried and (v_off is null or v_rental is null))
      ) then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      if v_changed or v_carried then
        if v_may_change_price is null then
          -- staff_may() answers no for the server (no role) and for anyone
          -- not an owner, manager or staff member of this shop.
          v_may_change_price := platform_private.staff_may(p_tenant_id, 'change_price');
        end if;
        -- A new change needs the permission. A carried one needs it too,
        -- unless the call re-prices the charges that hold the rental's
        -- change (edit_charges() names those rentals in
        -- platform.price_change_carry): carrying it then changes nothing.
        if not v_may_change_price and (
          v_changed
          or p_rental_ids is null
          or not (p_rental_ids[v_rental + 1] = any (v_carry))
        ) then
          raise exception 'price_change_not_allowed' using errcode = 'P0001';
        end if;
      end if;
      -- A carried change keeps the source's percentage, who made it and why:
      -- the rental's latest changed line (any charge, any status: charges
      -- are never edited, so its figures are as they were made). Its staff
      -- discount must be the ratio of the line's price before it, rounded
      -- half up as quote() rounds (a whole number of minor units).
      if v_carried and p_rental_ids is not null then
        select l.override_by, l.override_reason, l.price_change_num, l.price_change_den
        into v_source
        from platform.order_lines l
        where l.tenant_id = p_tenant_id and l.order_id = p_order_id
          and l.rental_id = p_rental_ids[v_rental + 1] and l.override_by is not null
        order by l.created_at desc, l.id desc
        limit 1;
        if not found
          or v_off <> ((v_amount + v_off) * v_source.price_change_num * 2 + v_source.price_change_den)
            / (2 * v_source.price_change_den)
        then
          raise exception 'invalid_charge' using errcode = '22023';
        end if;
        v_by := v_source.override_by;
        v_override := v_source.override_reason;
        v_num := v_source.price_change_num;
        v_den := v_source.price_change_den;
      elsif v_changed then
        -- Who changed it: the caller, read in the one place that reads it.
        v_by := platform_private.app_uid();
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
          'repair', case when a.action = 'swap' then a.after -> 'repair' end)) as detail
      from platform.audit_events a
      where a.tenant_id = p_tenant_id and a.entity = 'bookings'
        and a.entity_id = p_order_id::text
        and a.action in (
          'draft', 'reserve', 'add', 'confirm', 'save', 'change_dates', 'cancel',
          'cancel_rental', 'unreserve', 'restore', 'swap_coupon', 'assign', 'move',
          'pick_up', 'revert_pickup', 'return', 'revert_return', 'extend', 'swap',
          'return_early', 'edit_return_time', 'archive', 'unarchive', 'hold_expired',
          'expire')
      union all
      select p.created_at, 2, p.id::text, p.recorded_by, p.kind,
        jsonb_strip_nulls(jsonb_build_object(
          'amount', p.amount, 'currency', p.currency, 'method', p.method,
          'source', p.source, 'received_at', p.received_at))
      from platform.payments p
      where p.tenant_id = p_tenant_id and p.order_id = p_order_id
      union all
      select l.created_at, 3, l.id::text, l.override_by, 'price_changed',
        jsonb_strip_nulls(jsonb_build_object(
          'product_name', pr.name, 'list_price', l.list_price, 'amount', l.amount,
          'currency', l.currency, 'reason', l.override_reason))
      from platform.order_lines l
      left join platform.products pr on pr.id = l.product_id and pr.tenant_id = p_tenant_id
      where l.tenant_id = p_tenant_id and l.order_id = p_order_id
        -- A price change is a line with who changed it; its reason is
        -- optional (Mark, 4 Dec 2026) and left out of `detail` when there
        -- is none (jsonb_strip_nulls).
        and l.override_by is not null and not l.price_change_carried
      union all
      -- A change a re-price carried (review of PR 110, S1): "price change
      -- kept (25% off)", by whoever made it, with its reason if any.
      select l.created_at, 3, l.id::text, l.override_by, 'price_change_kept',
        jsonb_strip_nulls(jsonb_build_object(
          'product_name', pr.name, 'list_price', l.list_price, 'amount', l.amount,
          'currency', l.currency, 'reason', l.override_reason,
          'percent_bp', round(l.price_change_num * 10000.0 / l.price_change_den)::integer))
      from platform.order_lines l
      left join platform.products pr on pr.id = l.product_id and pr.tenant_id = p_tenant_id
      where l.tenant_id = p_tenant_id and l.order_id = p_order_id and l.price_change_carried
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

-- 7. check_price_changes and edit_charges ------------------------------------------------------
-- What a re-price must do with a staff price change (review of PR 110, S1;
-- Mark, 4 Dec 2026; header, item 1c). Every re-price (change_rental_dates,
-- cancel_rental, unreserve_order, save_order, swap_order_coupon, and a
-- swap's re-issued later months) checks its "replace" and "charges" here,
-- through edit_charges(), before its first lock. The replaced charges are
-- read from the database, never from the caller, and a charge's lines are
-- never edited, so what they hold can't change under the call:
--   * the rentals whose change the replaced charges hold (a line with
--     override_by) are named in platform.price_change_carry, a
--     transaction-local setting store_charges() reads: a carried line is
--     taken without staff_can_change_price only for those rentals;
--   * each new period or extra line of such a rental must carry the change
--     ("price_change_carried") or make a new one ("price_changed"): one
--     with neither would drop it, a change of its percentage to nothing,
--     which needs staff_can_change_price (price_change_not_allowed).
-- Only these two functions set or read the setting. Each API call is its
-- own transaction, and set_config is not reachable through it, so a caller
-- can't name rentals of its own.
create function platform_private.check_price_changes(
  p_tenant_id uuid,
  p_order_id uuid,
  p_request jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_rentals uuid[] := platform_private.order_rental_ids(p_tenant_id, p_order_id);
  v_changed uuid[];
  v_rental uuid;
  v_line jsonb;
begin
  select coalesce(array_agg(distinct l.rental_id), '{}') into v_changed
  from platform.order_lines l
  where l.tenant_id = p_tenant_id and l.order_id = p_order_id
    and l.override_by is not null and l.rental_id is not null
    and l.charge_id in (
      select (e.value ->> 'charge_id')::uuid
      from jsonb_array_elements(
        case when jsonb_typeof(p_request -> 'replace') = 'array'
          then p_request -> 'replace' else '[]'::jsonb end) e
      where jsonb_typeof(e.value) = 'object'
        and e.value ->> 'charge_id' ~ '^[0-9a-fA-F-]{36}$');
  perform set_config('platform.price_change_carry', array_to_string(v_changed, ','), true);
  if cardinality(v_changed) = 0
    or jsonb_typeof(p_request -> 'charges') is distinct from 'array'
  then
    return;
  end if;
  for v_line in
    select l.value
    from jsonb_array_elements(p_request -> 'charges') c,
      jsonb_array_elements(
        case when jsonb_typeof(c.value -> 'lines') = 'array' then c.value -> 'lines' else '[]'::jsonb end) l
    where l.value ->> 'kind' in ('period', 'extra')
  loop
    if jsonb_typeof(v_line -> 'rental') <> 'number' then
      continue;
    end if;
    v_rental := v_rentals[(v_line ->> 'rental')::numeric::integer + 1];
    if v_rental = any (v_changed)
      and v_line -> 'price_change_carried' is distinct from 'true'::jsonb
      and v_line -> 'price_changed' is distinct from 'true'::jsonb
      and not platform_private.staff_may(p_tenant_id, 'change_price')
    then
      raise exception 'price_change_not_allowed' using errcode = 'P0001';
    end if;
  end loop;
end;
$function$;
revoke all on function platform_private.check_price_changes(uuid, uuid, jsonb)
  from public, anon, authenticated;

-- edit_charges(): as 20261202000100 left it (guard above), with the price
-- changes checked first (check_price_changes(), which also names the
-- rentals whose change the call may carry), and the dry run of the charges
-- given the order's rentals by position, so a carried line is checked
-- against its rental's change before any lock.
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
begin
  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
  perform platform_private.check_price_changes(p_tenant_id, p_order_id, p_request);
  perform platform_private.store_charges(
    p_tenant_id, p_order_id, v_currency, p_request -> 'charges',
    platform_private.order_rental_ids(p_tenant_id, p_order_id), 200, false, p_kinds);
  perform platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', false);
  return p_request -> 'charges';
end;
$function$;
revoke all on function platform_private.edit_charges(uuid, uuid, jsonb, text[])
  from public, anon, authenticated;
