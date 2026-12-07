-- Charge rules, stage CR3b (issue 151; docs/platform/charge-rules-plan.md
-- §7.4): staff change the price of a late charge that exists, WITHOUT
-- changing the return time. And N4 and N5 of Fable's review of PR 144.
--
-- What Mark asked for (7 Dec 2026). A one-day late charge of 300 exists and
-- staff agree 150: they open the late charge, type 150 with an optional
-- reason, and save. The recorded return time does not move. Until now no
-- path did this: Return is done, and edit_return_time() refuses the same
-- time ("unchanged") before it reads a charge or a waiver.
--
--  1. platform.change_late_charge(tenant, order, rental, request), new:
--     { "was_returned_at", "was_amount", "late_charge" | "waive_reason",
--       "difference"?, "reason"? }.
--       * Who: an owner or a manager always; staff with the change-price
--         permission (staff_can_change_price). The edit-return-time
--         permission is NOT asked. 0 is a waiver with a reason
--         ("waive_reason"), from the waive or the change-price permission
--         (decision E). Never the server: no grant to service_role, and
--         refused in the body too.
--       * No money on the late charge: the old charge is voided and the
--         new one written in its place (a waiver: a late_return of 0 with
--         "waived" and the reason). Money on it (or a difference stored
--         beside it before): it stays, and a difference of the new amount
--         less the old is stored beside it (300 paid, changed to 150: a
--         difference of -150, 150 in credit); a waiver there carries the
--         waiver's keys on that difference. rentals.late_charged is written
--         with the difference, in the same statement order as before, so
--         it and the late charges always agree.
--       * The return's time is read under the order's row and written back
--         as it is. "was_returned_at" and "was_amount" are what the caller
--         built the change on: another time or another amount now is
--         try_again (two people at once; the same change sent twice). The
--         same amount as now is "unchanged". A return that is not late is
--         "not_late"; an early return "early_return"; a reverted return
--         "not_returned"; an order that is not booked (cancelled, archived)
--         "not_booked".
--       * The amount is the app's, as everywhere (the price-trust limit,
--         phase-3-plan §14): the most that can be typed (what the late time
--         comes to with the booking's own discount, whatever staff changed
--         the late charge to before) is judged in lib/order-changes.ts. A
--         changed amount is a staff price change on the late lines, through
--         store_charges() as on Return (price_changed, override_reason,
--         override_by; price_change_not_allowed without the permission).
--  2. platform_private.edit_return(tenant, order, rental, request, mode),
--     new: the body of edit_return_time() as 20261214000100 left it, shared
--     by the two public functions instead of copied (the permission and a
--     few checks differ; the charges, the locks and the difference rules do
--     not). mode 'time' is edit_return_time() exactly as before, plus N5
--     below; mode 'charge' is change_late_charge(). platform.
--     edit_return_time() is re-created as a call of it (md5-checked first).
--  3. N5: a waiver through Edit return time when the return's late charges
--     already come to 0 with money on the late charge stored nothing: the
--     reason was kept on the audit event alone. The core now stores a
--     difference of nothing beside the late charge, carrying "waived", the
--     reason and "waiver_of" (the late charge's id). store_charges() takes
--     that shape only from the core (the transaction-local
--     platform.late_return_flag = 'waiver_record'); it is no money
--     (is_flag_only_charge(): a difference of 0 is never owed, paid or
--     shown as a charge) and took_returning_discount() does not read it
--     (it carries no returning_discount_at_booking flag).
--  4. N4: store_charges() counted a difference as beside a return's late
--     charge when every line named a rental of that return and started at
--     or after its booked end OR named no period. A difference whose lines
--     all lack a period (a goodwill credit) therefore counted, and was
--     asked for a waiver or stored as one. Now at least one line must name
--     a period at or after the booked end; lines with no period ride along.
--     The same rule for the differences already stored beside it.
--  5. platform.order_history(): the event "change_late_charge", with what
--     the late charges came to and come to. As 20261208000100 left it
--     otherwise.
--
-- Re-created from their latest definitions, md5-checked below:
-- store_charges() and edit_return_time() from 20261214000100, order_history()
-- from 20261208000100. None is one of the 26 functions 20261216000100
-- re-creates, which runs after this file.
--
-- Who is calling: read only through staff_may(), has_role(), app_uid() and
-- app_role(), as before. Locks: no new lock and no change to the lock order.
-- The core takes what edit_return_time() took: the order's row (for no key
-- update) and then its rentals' rows; it has the 6-second lock timeout, and
-- so have the two public functions. Grants: the two public functions to
-- authenticated only (not the server), as edit_return_time() was; the core
-- to nobody. change_late_charge() takes a price from the caller and writes
-- order_charges: it is the 14th price-writing function of
-- docs/platform/neon-move-plan.md §8a point 7 (revoked from authenticated
-- on Neon). Written once for Supabase and Neon (no auth schema object).

-- 0. The functions are as the earlier migrations left them -----------------------------------
do $guard$
declare
  v_expected constant jsonb := jsonb_build_object(
    'platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean,text[])',
      '55e39aed88ece130a207c534d52473bd',
    'platform.edit_return_time(uuid,uuid,uuid,jsonb)',
      '85360eb2d6e91d8f10e21b61307fa594',
    'platform.order_history(uuid,uuid)',
      '637cd4fb0af36c71a45cb1aab68dbb5b'
  );
  v_name text;
  v_md5 text;
begin
  for v_name in select jsonb_object_keys(v_expected) loop
    select md5(p.prosrc) into v_md5
    from pg_proc p
    where p.oid = v_name::regprocedure;
    if v_md5 is distinct from v_expected ->> v_name then
      raise exception '% is not the body 20261208000100 and 20261214000100 left (md5 %, expected %)',
        v_name, v_md5, v_expected ->> v_name;
    end if;
  end loop;
end;
$guard$;

-- 1. store_charges: as 20261214000100 left it, with N4 and the waiver's record (N5) ------------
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
revoke all on function platform_private.store_charges(uuid, uuid, text, jsonb, uuid[], integer, boolean, text[])
  from public, anon, authenticated;

-- 2. The return-time core: edit_return_time()'s body as 20261214000100 left it, with a mode ----
create function platform_private.edit_return(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_id uuid,
  p_request jsonb,
  p_mode text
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
  -- "free_booking": true (CR2, decision H), as return_rental() takes it.
  v_free_booking boolean := false;
  -- 'charge' (CR3b): the late charge's price changed, the time as it is.
  v_change boolean := p_mode is not distinct from 'charge';
  -- What the caller saw the return's late charges come to ("was_amount").
  v_was_amount bigint;
begin
  if p_mode is null or p_mode not in ('time', 'charge') then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  -- Who may: never the server; an owner, manager or staff member; then, to
  -- edit the time, the edit-return-time permission, and to change the
  -- charge the change-price permission, or for a waiver (a "waive_reason"
  -- sent) the waive permission (plan §7.4, decision E). The time's
  -- permission is not asked of a price change, nor the price's of a time.
  if platform_private.app_role() is not distinct from 'service_role'
    or not platform_private.has_role(p_tenant_id, platform_private.booking_roles('orders'))
    or (not v_change and not platform_private.staff_may(p_tenant_id, 'edit_return_time'))
    or (v_change and not platform_private.staff_may(p_tenant_id, 'change_price')
      and not (coalesce(jsonb_typeof(p_request -> 'waive_reason') = 'string', false)
        and platform_private.staff_may(p_tenant_id, 'waive_late_charge')))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_order_id is null or p_rental_id is null or p_request is null
    or jsonb_typeof(p_request) <> 'object'
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if (not v_change and v_key not in (
        'returned_at', 'was_returned_at', 'reason', 'late_charge', 'waive_reason', 'difference',
        'no_late_charge', 'free_booking'))
      or (v_change and v_key not in (
        'was_returned_at', 'was_amount', 'reason', 'late_charge', 'waive_reason', 'difference'))
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_at := platform_private.json_time(p_request, 'returned_at', 'invalid_request');
  v_was := platform_private.json_time(p_request, 'was_returned_at', 'invalid_request');
  v_reason := btrim(p_request ->> 'reason');
  if v_change then
    -- A price change: the time it was recorded at and the amount the late
    -- charges came to, as the caller saw them (both checked under the
    -- order's row); a reason is optional (blank is none).
    v_was_amount := platform_private.json_whole(p_request, 'was_amount', 'invalid_request');
    if v_was is null or v_was_amount is null
      or (p_request ? 'reason' and jsonb_typeof(p_request -> 'reason') not in ('string', 'null'))
      or length(coalesce(v_reason, '')) > 500
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_reason := nullif(v_reason, '');
  elsif v_at is null or v_was is null or jsonb_typeof(p_request -> 'reason') is distinct from 'string'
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
  -- A price change brings the new late charge or the waiver: one of them.
  if v_change and v_charge is null and v_waive is null then
    raise exception 'invalid_request' using errcode = '22023';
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
  if p_request ? 'free_booking' then
    if p_request -> 'free_booking' is distinct from 'true'::jsonb or not v_free then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_free_booking := true;
  end if;
  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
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
  -- A price change keeps the recorded time, read under the order's row.
  if v_change then
    v_at := v_main.returned_at;
  end if;
  -- The order's grace (CR2, plan §7.1), read under its row.
  select (o.charge_rules ->> 'grace_minutes')::integer into v_grace
  from platform.orders o where o.id = p_order_id;
  -- The rentals that return wrote, as return_rental() ordered them: the one
  -- named first, then the extras by position (the late charge's indexes).
  select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
  into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.return_id = v_main.return_id;
  -- The staff price changes in force on those rentals, for the late
  -- charge's lines (CR2, decision B), read under the order's row.
  perform platform_private.set_price_change_rules(p_tenant_id, p_order_id, v_rentals, null, '{}');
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
  if not v_change and v_at > clock_timestamp() then
    return jsonb_build_object('ok', false, 'reason', 'in_the_future');
  end if;
  if not v_change and exists (
    select 1 from platform.rentals n
    where n.id = any (v_rentals) and n.picked_up_at is not null and n.picked_up_at > v_at
  ) then
    return jsonb_build_object('ok', false, 'reason', 'before_pickup');
  end if;
  if not v_change and v_at = v_main.returned_at then
    return jsonb_build_object('ok', false, 'reason', 'unchanged');
  end if;

  v_late := v_at > v_main.ends_at + make_interval(mins => v_grace);
  -- A time that is not late takes no charge, no waiver and no
  -- "no_late_charge" (nothing to say it is free of).
  if not v_late and (v_charge is not null or v_waive is not null or v_free) then
    return jsonb_build_object('ok', false, 'reason', 'not_late');
  end if;
  -- A waiver from the waive or the change-price permission (CR2, decision
  -- E); the server has no grant here.
  if v_late and v_waive is not null
    and not (platform_private.staff_may(p_tenant_id, 'waive_late_charge')
      or platform_private.staff_may(p_tenant_id, 'change_price'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  -- Decision H, as return_rental() checks it.
  if v_late and v_free_booking and not coalesce((
      select (x.r ->> 'num')::bigint = (x.r ->> 'den')::bigint
      from (select platform_private.price_change_rules_for(
        p_tenant_id, p_order_id, array[p_rental_id], null, '{}') -> p_rental_id::text as r) x),
      false)
  then
    raise exception 'invalid_request' using errcode = '22023';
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
  -- A price change was built on what the late charges came to: if that is
  -- another amount now, someone changed it meanwhile (the second of two
  -- people, or the same change sent twice). And it must change something.
  if v_change and v_old_amount is distinct from v_was_amount then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if v_change and v_new_amount = v_old_amount then
    return jsonb_build_object('ok', false, 'reason', 'unchanged');
  end if;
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
      -- The new time first (CR2): store_charges() judges a difference that
      -- nets the late charges to 0 by the return as it now is, and by what
      -- the call says of it (no_late_charge, free_booking).
      update platform.rentals n set returned_at = v_at, late_charged = v_new_amount
      where n.id = any (v_rentals);
      if v_difference is not null then
        perform set_config('platform.late_return_flag',
          case when v_free_booking then 'free_booking' when v_free then 'no_late_charge' else '' end,
          true);
        perform platform_private.store_charges(
          p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_difference), v_rentals,
          cardinality(v_rentals), true, array['difference']);
        perform set_config('platform.late_return_flag', '', true);
      elsif v_waive is not null and v_main.return_charge_id is not null then
        -- N5 (review of PR 144): a waiver when the late charges already
        -- come to 0 with money on the late charge writes no money
        -- difference. Its reason is stored on a charge all the same (plan
        -- §7.4: every path to 0 is a waiver with a reason, stored): a
        -- difference of nothing beside the late charge, carrying the
        -- waiver's keys (store_charges(), "a second difference of nothing").
        perform set_config('platform.late_return_flag', 'waiver_record', true);
        perform platform_private.store_charges(
          p_tenant_id, p_order_id, v_currency,
          jsonb_build_array(jsonb_build_object(
            'kind', 'difference',
            'priced_at', platform_private.json_time_text(v_at),
            'total', 0, 'tax_total', 0, 'rate_groups', '[]'::jsonb, 'lines', '[]'::jsonb,
            'snapshot', jsonb_build_object(
              'waived', true, 'reason', v_waive,
              'waiver_of', jsonb_build_array(v_main.return_charge_id),
              'period_start', platform_private.json_time_text(v_main.ends_at),
              'period_end', platform_private.json_time_text(v_at)))),
          v_rentals, cardinality(v_rentals), true, array['difference']);
        perform set_config('platform.late_return_flag', '', true);
      end if;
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
    if v_money then
      -- The difference, or the waiver's record: the one charge written, if any.
      select c.id into v_new_id
      from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.id <> all (v_before);
    end if;

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text,
      case when v_change then 'change_late_charge' else 'edit_return_time' end, null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'was_returned_at', v_main.returned_at,
        'returned_at', v_at, 'reason', v_reason, 'late', v_late,
        'was_amount', v_old_amount, 'amount', v_new_amount,
        'waived', v_waive is not null, 'waive_reason', v_waive,
        'no_late_charge', v_free, 'free_booking', v_free_booking,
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

revoke all on function platform_private.edit_return(uuid, uuid, uuid, jsonb, text)
  from public, anon, authenticated;
alter function platform_private.edit_return(uuid, uuid, uuid, jsonb, text) set lock_timeout = '6s';

comment on function platform_private.edit_return(uuid, uuid, uuid, jsonb, text) is
  'The core of platform.edit_return_time() (mode time) and platform.change_late_charge() (mode charge): a returned rental''s time or late charge changed under the order''s row. Called only by those two.';

-- 3. edit_return_time: the core, mode 'time' -------------------------------------------------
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
begin
  return platform_private.edit_return(p_tenant_id, p_order_id, p_rental_id, p_request, 'time');
end;
$function$;

revoke all on function platform.edit_return_time(uuid, uuid, uuid, jsonb)
  from public, anon, service_role;
grant execute on function platform.edit_return_time(uuid, uuid, uuid, jsonb) to authenticated;
-- create or replace sets the function's settings anew: the 6-second lock
-- timeout of every booking function is set again.
alter function platform.edit_return_time(uuid, uuid, uuid, jsonb) set lock_timeout = '6s';

-- 4. change_late_charge: the core, mode 'charge' ---------------------------------------------
create function platform.change_late_charge(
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
begin
  return platform_private.edit_return(p_tenant_id, p_order_id, p_rental_id, p_request, 'charge');
end;
$function$;

revoke all on function platform.change_late_charge(uuid, uuid, uuid, jsonb)
  from public, anon, service_role;
grant execute on function platform.change_late_charge(uuid, uuid, uuid, jsonb) to authenticated;
alter function platform.change_late_charge(uuid, uuid, uuid, jsonb) set lock_timeout = '6s';

comment on function platform.change_late_charge(uuid, uuid, uuid, jsonb) is
  'Changes the price of a returned rental''s late charge without changing the return time (charge-rules-plan.md §7.4, issue 151). The change-price permission; 0 is a waiver with a reason, from the waive or the change-price permission. Never the server.';

-- 5. order_history: as 20261208000100 left it, with the event change_late_charge -------------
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
          -- change_late_charge (CR3b): what the late charges came to, and come to.
          'was_amount', case when a.action = 'change_late_charge' then a.after -> 'was_amount' end,
          'amount', case when a.action = 'change_late_charge' then a.after -> 'amount' end,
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
          'return_early', 'edit_return_time', 'change_late_charge', 'archive', 'unarchive',
          'hold_expired',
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
