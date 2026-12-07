-- Charge rules, stage CR2: the migration (docs/platform/charge-rules-plan.md
-- draft 7, §8 and §9 row CR2; Mark's decisions D1 to D7, §1.1, A to I).
--
-- 1. The settings (§3.1). pricing_settings.day_counting ('periods_24h', the
--    default, or 'calendar_days') and pricing_settings.late_hourly (false);
--    tenants.no_show_wait_minutes (60, 0 to 1,440: the Moto Mangos no-show
--    wait, its own setting from now, Q3); tenants.late_return_grace_minutes
--    defaults to 0 and every shop's is set to 0 (D2; Mark, 5 Dec 2026: BSR
--    uses no grace). Saved by save_order_settings() (owners and managers;
--    42501 for anyone else) and audited by tenants_audit and
--    pricing_settings_audit as before. No new table, policy or grant.
-- 2. orders.charge_rules (§7.1): { version 1, day_counting, grace_minutes,
--    late_hourly }, the keys snapshot version 3 stores once per charge (CR1),
--    so store_charges() compares the two as they are. Every existing order,
--    drafts included, gets the default rules (24-hour periods, grace 0,
--    hourly late off), never its shop's settings: that is how it was priced.
--    Then not null, and its shape checked.
-- 3. Written by the database only: a before-insert trigger copies the
--    shop's rules onto every new order (a committed read, no lock; whatever
--    the caller sent is replaced), and a before-update trigger refuses any
--    change to them (charge_rules_fixed), for the service role too. The
--    table's owner can disable the trigger, as this migration's backfill
--    does. Rules are fixed per order at creation, drafts
--    included (Q8).
-- 4. platform_private.charged_days(starts, ends, zone, day_counting):
--    rentalDays()'s SQL twin (day counting only; @mango/core rental-days.ts),
--    with a parity test. edit_charges()'s "fewer rental days" uses it.
-- 5. Re-created from their latest definitions (md5-checked below), changing
--    only what CR2 needs:
--      * store_charges() (20261211000200): charge_rules_changed when a
--        charge's snapshot rules are not the order's (§7.3); a late_return of
--        0 only as the waiver, judged on the total; the waiver's keys only
--        on the waiver and on a difference that nets a return's late charges
--        to 0 when the return is late and the call sends neither
--        no_late_charge nor free_booking, where they are required
--        (waive_reason_needed) (§7.4);
--      * edit_charges() (20261208000100): charged_days();
--      * return_rental() (20261207000100) and edit_return_time()
--        (20261208000100): late by the order's grace; a waiver from the
--        waive or the change-price permission (decision E); free_booking
--        beside no_late_charge only with a 100% staff price change in force
--        on the rental named, no permission (decision H); the rentals'
--        price-change rules set before the late charge is stored, as
--        extend_rental() does (decision B). edit_return_time() writes the
--        new time before a difference, so store_charges() judges the return
--        as it now is;
--      * cancel_order() (20261202000100): the no-show wait;
--      * rentals_past_end() (20261206000100): the order's grace;
--      * today_board() (20261204000100): each return item's order grace;
--      * order_view() (20261211000200): the order's rules and the no-show
--        wait;
--      * save_order_settings() and order_settings() (20261205000100): the
--        three new keys.
--
-- Not changed (checked): price_change_rules_for(), swap_rental_unit() and
-- order_charges_guard() (PR 141 re-creates them) are only called, never
-- re-created; extend_rental(), swap_rental_unit(), return_early(),
-- change_rental_dates() and the other edits read no grace and count no
-- days in SQL; overdue_alerts() and timeline() follow rentals_past_end();
-- public.rental_days() (the legacy marketplace) is unchanged until 3M.
--
-- Who is calling: read only through staff_may(), app_uid() and app_role(),
-- as before. Locks: no new lock and no change to the lock order. The new
-- reads are of rows each function already reads or holds (the order's row,
-- its rentals and charges); edit_return_time() still takes the rentals'
-- rows before it writes a charge. Lock timeouts and grants are set again
-- as they were. The charge-writers and lock-takers lists are unchanged.
-- Written once for Supabase and Neon (no auth.* object).

-- 0. The functions are as 20261202000100 to 20261212000100 left them --------------------------
do $guard$
declare
  v_expected constant jsonb := jsonb_build_object(
    'platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean,text[])',
      '5944654ca3a2ec2e0c43029304c702b9',
    'platform_private.edit_charges(uuid,uuid,jsonb,text[])', 'a5b7f65495ad2cd1840e6f2042b09f00',
    'platform.return_rental(uuid,uuid,uuid,jsonb)', '634873c0d1a27586c0d5fd6b88bbba41',
    'platform.edit_return_time(uuid,uuid,uuid,jsonb)', 'ce0d9083900cfa2d0bba681138fbf9cb',
    'platform.cancel_order(uuid,uuid,text,text)', '918acf280610e8a38b6c846b89965b2d',
    'platform_private.rentals_past_end(timestamptz,uuid)', '2137b7736cfcf856623004ed6cc0b29f',
    'platform.today_board(uuid,uuid)', '6d9453eae7cea87e4d8ac4d8434e9033',
    'platform.order_view(uuid,uuid)', '02afe41221705d20a0620588fd28a64a',
    'platform.save_order_settings(uuid,jsonb)', '29b219999447f1fb0f259762a1259940',
    'platform_private.order_settings(uuid)', '4e42c03d21675140603a2c035d0847d7'
  );
  v_name text;
  v_md5 text;
begin
  for v_name in select jsonb_object_keys(v_expected) loop
    select md5(p.prosrc) into v_md5
    from pg_proc p
    where p.oid = v_name::regprocedure;
    if v_md5 is distinct from v_expected ->> v_name then
      raise exception '% is not the body 20261202000100 to 20261212000100 left (md5 %, expected %)',
        v_name, v_md5, v_expected ->> v_name;
    end if;
  end loop;
end;
$guard$;

-- 1. The settings ----------------------------------------------------------------------------------
alter table platform.pricing_settings
  add column day_counting text not null default 'periods_24h'
    constraint pricing_settings_day_counting_check
    check (day_counting in ('periods_24h', 'calendar_days')),
  add column late_hourly boolean not null default false;

alter table platform.tenants
  add column no_show_wait_minutes integer not null default 60
    constraint tenants_no_show_wait_minutes_check
    check (no_show_wait_minutes between 0 and 1440);
alter table platform.tenants alter column late_return_grace_minutes set default 0;

comment on column platform.pricing_settings.day_counting is
  'Charge rules: count rental days by 24-hour periods from pickup, or by calendar days in the place''s time zone (charge-rules-plan.md §3, §5).';
comment on column platform.pricing_settings.late_hourly is
  'Charge rules: charge the last part-day of a late return by the product''s hourly price, never more than that day (charge-rules-plan.md §6).';
comment on column platform.tenants.no_show_wait_minutes is
  'How long after its pickup time a Moto Mangos booking can be marked a no-show (charge-rules-plan.md Q3). 0 to 1,440.';

-- 2. orders.charge_rules ---------------------------------------------------------------------------
-- The default rules: 24-hour periods, no grace, no hourly late charge.
create function platform_private.default_charge_rules()
returns jsonb
language sql
immutable
set search_path = ''
as $function$
  select '{"version": 1, "day_counting": "periods_24h", "grace_minutes": 0, "late_hourly": false}'::jsonb;
$function$;
revoke all on function platform_private.default_charge_rules() from public, anon, authenticated;

-- A shop's rules as they are now, in the stored form: what a new order
-- takes, and what create_order's dry run compares a quote with (the order
-- does not exist yet). A shop with no pricing_settings row has the column
-- defaults. Reads only, no lock.
create function platform_private.shop_charge_rules(p_tenant_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  select jsonb_build_object(
    'version', 1,
    'day_counting', coalesce(s.day_counting, 'periods_24h'),
    'grace_minutes', t.late_return_grace_minutes,
    'late_hourly', coalesce(s.late_hourly, false))
  from platform.tenants t
  left join platform.pricing_settings s on s.tenant_id = t.id
  where t.id = p_tenant_id;
$function$;
revoke all on function platform_private.shop_charge_rules(uuid) from public, anon, authenticated;

alter table platform.orders add column charge_rules jsonb;

comment on column platform.orders.charge_rules is
  'The charge rules the order was made with (charge-rules-plan.md §7.1): copied from the shop by a trigger at insert, never changed afterwards. Every later pricing of the order uses them; store_charges() refuses a charge priced with others.';

-- backfill: start
-- Every existing order, drafts included, gets the default rules (they were
-- all priced by them), with the table's own triggers off for this one
-- statement (filling a new column is not a change to the order, and the
-- fixed-rules trigger below does not exist yet). Every shop's grace to 0
-- (§3.1). Live has no orders table yet; on staging only test orders.
alter table platform.orders disable trigger user;
update platform.orders set charge_rules = platform_private.default_charge_rules()
where charge_rules is distinct from platform_private.default_charge_rules();
alter table platform.orders enable trigger user;
update platform.tenants set late_return_grace_minutes = 0 where late_return_grace_minutes <> 0;
-- backfill: end

alter table platform.orders alter column charge_rules set not null;
-- A literal default (the default rules), so an insert may leave the column
-- out; the orders_charge_rules trigger below overwrites it with the shop's
-- rules on every insert in any case. A literal, not a call: a column
-- default runs with the inserting role's rights.
alter table platform.orders alter column charge_rules set default
  '{"version": 1, "day_counting": "periods_24h", "grace_minutes": 0, "late_hourly": false}'::jsonb;
-- The stored form: an object with exactly version 1 and the three keys,
-- each of its type and range. (A CASE, so a value of the wrong shape is
-- refused, never an error of an operator on it.)
alter table platform.orders add constraint orders_charge_rules_check check (
  case when jsonb_typeof(charge_rules) = 'object'
    and charge_rules ?& array['version', 'day_counting', 'grace_minutes', 'late_hourly']
    and (charge_rules - array['version', 'day_counting', 'grace_minutes', 'late_hourly'])
      = '{}'::jsonb
    and jsonb_typeof(charge_rules -> 'grace_minutes') = 'number'
  then
    charge_rules -> 'version' = '1'::jsonb
    and charge_rules -> 'day_counting' in ('"periods_24h"'::jsonb, '"calendar_days"'::jsonb)
    and (charge_rules ->> 'grace_minutes')::numeric between 0 and 1440
    and (charge_rules ->> 'grace_minutes')::numeric
      = trunc((charge_rules ->> 'grace_minutes')::numeric)
    and jsonb_typeof(charge_rules -> 'late_hourly') = 'boolean'
  else false end);

-- 3. Written by the database only ------------------------------------------------------------------
-- Every new order takes its shop's rules as they are when it is inserted
-- (Q8: drafts too). Orders are inserted only by the order functions, so no
-- function body changes for it; whatever an insert sent is replaced.
create function platform_private.orders_charge_rules()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  new.charge_rules := platform_private.shop_charge_rules(new.tenant_id);
  return new;
end;
$function$;
revoke all on function platform_private.orders_charge_rules() from public, anon, authenticated;

create trigger orders_charge_rules
before insert on platform.orders
for each row execute function platform_private.orders_charge_rules();

-- And never changes: no later function, backfill or hand edit can re-price
-- an order's future charges by changing its rules.
create function platform_private.orders_charge_rules_fixed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  raise exception 'charge_rules_fixed' using errcode = 'P0001';
end;
$function$;
revoke all on function platform_private.orders_charge_rules_fixed() from public, anon, authenticated;

create trigger orders_charge_rules_fixed
before update on platform.orders
for each row
when (old.charge_rules is distinct from new.charge_rules)
execute function platform_private.orders_charge_rules_fixed();

-- 4. charged_days ------------------------------------------------------------------------------------
-- rentalDays()'s SQL twin (packages/core/src/rental-days.ts), day counting
-- only: every started 24 hours on the wall clock of p_zone. On calendar
-- days the span is first widened to 00:00 on the pickup date and to 00:00
-- after the return date, where a return at the first instant of a date
-- (00:00, or 01:00 where the clocks skip midnight) ends the day before. A
-- span that does not run forward on the wall clock is null (rentalDays()
-- refuses it). Called only inside security-definer functions: no grant.
create function platform_private.charged_days(
  p_starts timestamptz,
  p_ends timestamptz,
  p_zone text,
  p_day_counting text
)
returns integer
language plpgsql
stable
set search_path = ''
as $function$
declare
  v_from timestamp := p_starts at time zone p_zone;
  v_to timestamp := p_ends at time zone p_zone;
  v_first timestamp;
begin
  if v_from is null or v_to is null or not v_to > v_from then
    return null;
  end if;
  if p_day_counting = 'calendar_days' then
    v_from := date_trunc('day', v_from);
    -- The first instant of the return's date on the clock: local midnight
    -- read back, which is 01:00 on a date whose midnight is skipped.
    v_first := (date_trunc('day', v_to) at time zone p_zone) at time zone p_zone;
    v_to := case when v_to = v_first then date_trunc('day', v_to)
      else date_trunc('day', v_to) + interval '1 day' end;
  elsif p_day_counting is distinct from 'periods_24h' then
    raise exception 'invalid_day_counting' using errcode = '22023';
  end if;
  return ceil(extract(epoch from (v_to - v_from)) / 86400)::integer;
end;
$function$;
revoke all on function platform_private.charged_days(timestamptz, timestamptz, text, text)
  from public, anon, authenticated;

-- -- 5a. store_charges: as 20261211000200 left it, with the charge rules check and the ฿0 late 
-- charges (header, item 5)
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
    if v_signed and ((v_difference and v_total = 0 and not v_flag_only) or v_deposit <> 0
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
    if not v_waiver and coalesce(v_snapshot -> 'charge_rules',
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
    -- so a later re-price of the booked time is never counted. The return's
    -- late charges are the late charge, the live differences beside it
    -- written after it, and this one. The waiver's keys are asked for only
    -- when they then total 0 with money on the late charge, the return is
    -- late by SQL's test (its recorded time after the booked end plus the
    -- order's grace) and the call sends neither no_late_charge nor
    -- free_booking: that ฿0 is staff taking the late charge away. In every
    -- other case they are refused (a correction to a time not late, or to
    -- late with nothing to pay, needs no waiver).
    if v_kind = 'difference' and p_store then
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
          ) = cardinality(v_line_rentals);
      end if;
      if v_late_id is not null then
        select v_late_amount + coalesce(sum(d.total), 0) into v_late_total
        from platform.order_charges d
        where d.tenant_id = p_tenant_id and d.order_id = p_order_id
          and d.kind = 'difference' and d.status <> 'void'
          and d.seq > v_late_seq and d.id is distinct from v_charge_id
          and exists (select 1 from platform.order_lines l where l.charge_id = d.id)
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

-- -- 5b. edit_charges: as 20261208000100 left it, "fewer rental days" by charged_days()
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
    join platform.orders o on o.id = n.order_id
    join platform.locations l on l.id = n.location_id
    where jsonb_typeof(e.value) = 'object'
      and (e.value ->> 'ends_at') ~ '^\d{4}-' and (e.value ->> 'starts_at') ~ '^\d{4}-'
      -- Fewer rental days (Mark, 4 Dec 2026), so a move within the same
      -- number of days carries the price without asking. Counted as the
      -- pricer counts them (CR2, plan §7.3): charged_days(), rentalDays()'s
      -- SQL twin, by the order's day counting on the clock of the rental's
      -- as-booked place.
      and platform_private.charged_days((e.value ->> 'starts_at')::timestamptz,
          (e.value ->> 'ends_at')::timestamptz, l.timezone, o.charge_rules ->> 'day_counting')
        < platform_private.charged_days(n.starts_at, n.ends_at, l.timezone,
          o.charge_rules ->> 'day_counting');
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

-- -- 5c. return_rental: as 20261207000100 left it (its description is there), with the order's grace, 
-- decision E's waiver, decision H's free_booking and the rentals' price-change rules
create or replace function platform.return_rental(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_id uuid,
  p_request jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'work');
  v_service boolean := platform_private.app_role() is not distinct from 'service_role';
  v_request jsonb := coalesce(p_request, '{}'::jsonb);
  v_key text;
  v_sent_at timestamptz;
  v_charge jsonb;
  v_waive text;
  v_reason text;
  v_free boolean := false;
  -- Decision H (CR2): the late time is free because the booking was (a
  -- 100% staff price change in force on the rental named).
  v_free_booking boolean := false;
  v_rentals uuid[];
  v_locked uuid[];
  v_target uuid[];
  v_units uuid[];
  v_status text;
  v_currency text;
  v_grace integer;
  v_main record;
  v_now timestamptz;
  v_at timestamptz;
  v_late boolean;
  v_line jsonb;
  v_index bigint;
  v_before uuid[];
  v_charge_id uuid;
  v_return_id uuid := gen_random_uuid();
  v_block record;
  v_end timestamptz;
  v_next timestamptz;
  v_clipped uuid[] := '{}';
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null or jsonb_typeof(v_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_request) loop
    if v_key not in (
      'returned_at', 'late_charge', 'waive_reason', 'reason', 'no_late_charge', 'free_booking')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_sent_at := platform_private.json_time(v_request, 'returned_at', 'invalid_request');
  if v_request ? 'late_charge' and jsonb_typeof(v_request -> 'late_charge') <> 'null' then
    v_charge := v_request -> 'late_charge';
    if jsonb_typeof(v_charge) <> 'object' or v_sent_at is null then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  if v_request ? 'waive_reason' and jsonb_typeof(v_request -> 'waive_reason') <> 'null' then
    v_waive := btrim(v_request ->> 'waive_reason');
    if jsonb_typeof(v_request -> 'waive_reason') <> 'string'
      or length(v_waive) not between 1 and 500 or v_charge is not null
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  -- Why a return is dated before now (20261207000100): text, 500 at most;
  -- blank is no reason.
  if v_request ? 'reason' and jsonb_typeof(v_request -> 'reason') <> 'null' then
    if jsonb_typeof(v_request -> 'reason') <> 'string'
      or length(v_request ->> 'reason') > 500
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_reason := nullif(btrim(v_request ->> 'reason'), '');
  end if;
  -- A late time priced at 0 (20261207000100): true only, with the time
  -- priced, never beside a charge or a waiver.
  if v_request ? 'no_late_charge' then
    if v_request -> 'no_late_charge' is distinct from 'true'::jsonb
      or v_sent_at is null or v_charge is not null or v_waive is not null
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_free := true;
  end if;
  -- "free_booking": true (CR2, decision H), only beside "no_late_charge":
  -- the late time costs nothing because the booking was free. Checked
  -- under the order's row below against the change in force.
  if v_request ? 'free_booking' then
    if v_request -> 'free_booking' is distinct from 'true'::jsonb or not v_free then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_free_booking := true;
  end if;
  if not exists (
    select 1 from platform.rentals n
    where n.id = p_rental_id and n.tenant_id = p_tenant_id and n.order_id = p_order_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- 1. Unlocked: the rental and its extras that are out, the named one
  -- first, then the extras by position (the late charge's line indexes).
  select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
  into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
    and (n.id = p_rental_id or n.parent_rental_id = p_rental_id)
    and exists (select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'out');
  -- The staff price changes in force on those rentals, for the late
  -- charge's lines (CR2, decision B: a carried change is accepted on them,
  -- as extend_rental() does). Read again under the order's row below.
  perform platform_private.set_price_change_rules(p_tenant_id, p_order_id, v_rentals, null, '{}');

  -- 2. Locks: products and places, then the units of the blocks it moves.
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
  select o.status, o.currency into v_status, v_currency
  from platform.orders o where o.id = p_order_id;
  if v_status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_booked');
  end if;
  -- The rentals were chosen before any lock: read them again.
  if v_rentals is distinct from (
    select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
    from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
      and (n.id = p_rental_id or n.parent_rental_id = p_rental_id)
      and exists (
        select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'out'
      )
  ) or v_target is distinct from (
    select coalesce(array_agg(r.id order by r.id), '{}') from platform.reservations r
    where r.rental_id = any (v_rentals) and r.state = 'out'
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if p_rental_id <> all (v_rentals) then
    return jsonb_build_object('ok', false, 'reason', 'not_out');
  end if;
  if platform_private.price_change_rules_moved(p_tenant_id, p_order_id, v_rentals, null, '{}') then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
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
  -- A return dated more than two minutes before now (the database's clock)
  -- is a correction of the recorded time, as edit_return_time() is: it
  -- needs staff_can_edit_return_time (owners and managers always; never
  -- the server, which records a return as it happens) and a reason, kept
  -- on the return's audit event below (order_history() shows it). Two
  -- minutes allow for the app's clock and the database's.
  if v_at < v_now - interval '2 minutes' then
    if v_service or not platform_private.staff_may(p_tenant_id, 'edit_return_time') then
      return jsonb_build_object('ok', false, 'reason', 'back_dated_not_allowed');
    end if;
    if v_reason is null then
      return jsonb_build_object('ok', false, 'reason', 'reason_needed');
    end if;
  end if;
  -- The order's grace (CR2, plan §7.1): fixed when the order was made,
  -- never the shop's setting of today.
  select (o.charge_rules ->> 'grace_minutes')::integer into v_grace
  from platform.orders o where o.id = p_order_id;
  v_late := v_at > v_main.ends_at + make_interval(mins => v_grace);

  if not v_late and (v_charge is not null or v_waive is not null or v_free) then
    return jsonb_build_object('ok', false, 'reason', 'not_late');
  end if;
  -- A waiver from the waive or the change-price permission (CR2, decision
  -- E), never from the server.
  if v_late and v_waive is not null
    and (v_service or not (platform_private.staff_may(p_tenant_id, 'waive_late_charge')
      or platform_private.staff_may(p_tenant_id, 'change_price')))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  -- Decision H: only with a 100% staff price change in force on the rental
  -- named (its vehicle line), the read set_price_change_rules() makes, of
  -- rows this call holds under the order's row. No permission: whoever may
  -- record the return may send it.
  if v_late and v_free_booking and not coalesce((
      select (x.r ->> 'num')::bigint = (x.r ->> 'den')::bigint
      from (select platform_private.price_change_rules_for(
        p_tenant_id, p_order_id, array[p_rental_id], null, '{}') -> p_rental_id::text as r) x),
      false)
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_late and v_charge is null and v_waive is null and not v_free then
    return jsonb_build_object(
      'ok', false, 'reason', 'late_charge_needed',
      'late_from', v_main.ends_at + make_interval(mins => v_grace),
      'ends_at', v_main.ends_at);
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
    -- A late charge is from each rental's end to the return time, for the
    -- rentals returned here, and more than 0. store_charges() checks that
    -- it adds up.
    if v_charge ->> 'kind' is distinct from 'late_return'
      or coalesce(platform_private.json_whole(v_charge, 'total', 'invalid_charge'), 0) <= 0
      or coalesce(platform_private.json_whole(v_charge, 'deposit', 'invalid_charge'), 0) <> 0
      or jsonb_typeof(v_charge -> 'lines') is distinct from 'array'
      or jsonb_array_length(v_charge -> 'lines') = 0
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    for v_line in select e.value from jsonb_array_elements(v_charge -> 'lines') e loop
      if jsonb_typeof(v_line) <> 'object' then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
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

  perform 1 from platform.units u where u.id = any (v_units) order by u.id for key share;

  -- 5. Write: rentals, reservations, blocks, then the charge.
  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_target) order by r.id for update;

    for v_block in
      select b.id, b.unit_id, b.period, r.id as reservation_id,
        upper(r.block_period) - r.ends_at as buffer_after
      from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      where b.reservation_id = any (v_target)
      order by hashtext(b.unit_id::text), b.unit_id
    loop
      select min(lower(x.period)) into v_next
      from platform.unit_blocks x
      where x.unit_id = v_block.unit_id and x.id <> v_block.id
        and lower(x.period) > lower(v_block.period);
      v_end := least(
        greatest(v_at + v_block.buffer_after, lower(v_block.period) + interval '1 second'),
        coalesce(v_next, 'infinity'::timestamptz));
      if v_end < v_at + v_block.buffer_after then
        v_clipped := v_clipped || v_block.unit_id;
      end if;
      if upper_inf(v_block.period) or v_end <> upper(v_block.period) then
        perform set_config('platform.returning_reservation', v_block.reservation_id::text, true);
        update platform.unit_blocks b
        set period = tstzrange(lower(b.period), v_end, '[)')
        where b.id = v_block.id;
        perform set_config('platform.returning_reservation', '', true);
      end if;
    end loop;

    update platform.reservations r set state = 'returned' where r.id = any (v_target);

    if v_charge is not null then
      select coalesce(array_agg(c.id), '{}') into v_before
      from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id;
      perform platform_private.store_charges(
        p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_charge), v_rentals,
        cardinality(v_rentals), true, array['late_return']);
      select c.id into v_charge_id
      from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.id <> all (v_before);
    end if;

    update platform.rentals n
    set returned_at = v_at, returned_by = platform_private.app_uid(),
      return_id = v_return_id, return_charge_id = v_charge_id
    where n.id = any (v_rentals);

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'return', null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_target),
        'returned_at', v_at, 'late', v_late, 'charge_id', v_charge_id,
        'waived', v_waive is not null, 'waive_reason', v_waive, 'reason', v_reason,
        'free_booking', v_free_booking,
        -- Late and not waived: whether a charge was stored (false: the late
        -- time priced at 0, nothing to pay).
        'with_money', case when v_late and v_waive is null then v_charge is not null end,
        'clipped_unit_ids', to_jsonb(v_clipped)));
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id),
    'rental_ids', to_jsonb(v_rentals), 'returned_at', v_at, 'late', v_late,
    'charge_id', v_charge_id, 'clipped_unit_ids', to_jsonb(v_clipped));
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.return_rental(uuid, uuid, uuid, jsonb) from public, anon;
grant execute on function platform.return_rental(uuid, uuid, uuid, jsonb)
  to authenticated, service_role;
alter function platform.return_rental(uuid, uuid, uuid, jsonb) set lock_timeout = '6s';

-- -- 5d. edit_return_time: as 20261208000100 left it, with the same changes as return_rental(), and 
-- the new time written before a difference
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
  -- "free_booking": true (CR2, decision H), as return_rental() takes it.
  v_free_booking boolean := false;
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
      'no_late_charge', 'free_booking')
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

revoke all on function platform.edit_return_time(uuid, uuid, uuid, jsonb)
  from public, anon, service_role;
grant execute on function platform.edit_return_time(uuid, uuid, uuid, jsonb) to authenticated;
alter function platform.edit_return_time(uuid, uuid, uuid, jsonb) set lock_timeout = '6s';

-- -- 5e. cancel_order: as 20261202000100 left it, the Moto Mangos no-show from pickup plus the shop's 
-- no_show_wait_minutes
create or replace function platform.cancel_order(
  p_tenant_id uuid,
  p_order_id uuid,
  p_cancelled_by text default null,
  p_cancel_reason text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.order_caller(p_tenant_id, p_order_id, 'cancel', 'cancel');
  v_by text;
  v_reason text;
  v_order record;
  v_pickup timestamptz;
  v_judged boolean := false;
  v_answer jsonb;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  v_by := coalesce(p_cancelled_by,
    case when platform_private.app_role() is not distinct from 'service_role'
      then 'customer' else 'shop' end);
  v_reason := coalesce(p_cancel_reason,
    case when v_by = 'customer' then 'customer_request' else 'shop_request' end);
  if v_by not in ('customer', 'shop')
    or v_reason not in ('customer_request', 'shop_request', 'no_show', 'other')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_reason = 'no_show' then
    -- The shop's no-show wait (CR2, plan Q3), no longer the grace.
    select o.channel, t.no_show_wait_minutes as grace into v_order
    from platform.orders o
    join platform.tenants t on t.id = o.tenant_id
    where o.id = p_order_id;
    if v_order.channel = 'marketplace' then
      select min(n.starts_at) into v_pickup
      from platform.rentals n
      where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status <> 'canceled';
      if v_pickup is null
        or clock_timestamp() < v_pickup + make_interval(mins => v_order.grace)
      then
        return jsonb_build_object('ok', false, 'reason', 'too_early_for_no_show');
      end if;
      v_judged := true;
    end if;
  end if;
  begin
    v_answer := platform_private.cancel_reservation(p_tenant_id, p_order_id, null, v_by, v_reason);
    if v_judged and (v_answer ->> 'ok')::boolean and (
      select min(n.starts_at) from platform.rentals n
      where n.tenant_id = p_tenant_id and n.order_id = p_order_id
        and (n.status <> 'canceled' or n.canceled_at = now())
    ) is distinct from v_pickup then
      raise exception 'pickup_moved' using errcode = 'RSV04';
    end if;
  exception
    when sqlstate 'RSV04' then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
  end;
  return v_answer;
end;
$function$;

alter function platform.cancel_order(uuid, uuid, text, text) set lock_timeout = '6s';

-- -- 5f. rentals_past_end: as 20261206000100 left it, overdue_at from the order's grace
create or replace function platform_private.rentals_past_end(
  p_now timestamptz,
  p_tenant_id uuid default null
)
returns table (
  tenant_id uuid,
  order_id uuid,
  order_number bigint,
  customer_id uuid,
  rental_id uuid,
  product_name text,
  plate text,
  ends_at timestamptz,
  overdue_at timestamptz,
  location_id uuid,
  timezone text
)
language sql
stable
security definer
set search_path = ''
as $function$
  select distinct on (n.id)
    n.tenant_id, n.order_id, o.number, o.customer_id, n.id, p.name,
    (select u.plate from platform.unit_blocks b join platform.units u on u.id = b.unit_id
     where b.reservation_id = r.id order by u.plate limit 1),
    n.ends_at,
    -- The order's grace (CR2, plan §2.3), not the shop's setting of today.
    n.ends_at + make_interval(mins => (o.charge_rules ->> 'grace_minutes')::integer),
    n.location_id,
    l.timezone
  from platform.rentals n
  join platform.orders o on o.id = n.order_id and o.tenant_id = n.tenant_id
  join platform.reservations r
    on r.tenant_id = n.tenant_id and r.rental_id = n.id and r.state = 'out'
  -- The as-booked place, never the reservation's (see above).
  join platform.locations l on l.id = n.location_id
  join platform.products p on p.id = r.product_id
  join platform.tenants t on t.id = n.tenant_id
  where o.status = 'booked'
    and n.status = 'booked'
    and n.parent_rental_id is null
    and n.ends_at <= p_now
    and (p_tenant_id is null or n.tenant_id = p_tenant_id)
  order by n.id, r.created_at desc, r.id;
$function$;

revoke all on function platform_private.rentals_past_end(timestamptz, uuid)
  from public, anon, authenticated;

-- -- 5g. today_board: as 20261204000100 left it, each return item with its order's grace_minutes
create or replace function platform.today_board(
  p_tenant_id uuid,
  p_location_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_role text := platform_private.read_role(p_tenant_id);
  v_full boolean;
  v_tz text;
  v_on date;
  v_d0 timestamptz;
  v_d1 timestamptz;
  v_d2 timestamptz;
  v_d9 timestamptz;
  v_now timestamptz := now();
  v_items jsonb;
  v_risk jsonb;
begin
  if not platform_private.reads_units(v_role) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  v_full := platform_private.reads_orders(v_role);
  select l.timezone into v_tz
  from platform.locations l
  where l.tenant_id = p_tenant_id
    and (l.id = p_location_id or (p_location_id is null and l.is_default));
  if v_tz is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  v_on := (v_now at time zone v_tz)::date;
  v_d0 := v_on::timestamp at time zone v_tz;
  v_d1 := (v_on + 1)::timestamp at time zone v_tz;
  v_d2 := (v_on + 2)::timestamp at time zone v_tz;
  v_d9 := (v_on + 9)::timestamp at time zone v_tz;

  with risk as (
    select a.reservation_id, jsonb_agg(jsonb_build_object(
        'reason', a.reason, 'unit_id', a.unit_id, 'since', a.since,
        'other_order_id', a.other_order_id, 'short_by_minutes', a.short_by_minutes)
      order by a.reason, a.unit_id) as reasons
    from platform_private.at_risk(p_tenant_id, v_now) a
    group by a.reservation_id
  ),
  live as (
    select r.*
    from platform.reservations r
    join platform.rentals n
      on n.id = r.rental_id and n.tenant_id = p_tenant_id and n.status = 'booked'
    join platform.orders o
      on o.id = r.booking_id and o.tenant_id = p_tenant_id and o.status in ('new', 'booked')
    where r.tenant_id = p_tenant_id
      and (p_location_id is null or r.location_id = p_location_id)
      and ((r.state in ('held', 'reserved') and r.starts_at < v_d9
          and (r.state <> 'held' or r.hold_expires_at > v_now))
        or (r.state = 'out' and r.ends_at < v_d9))
  ),
  items as (
    select l.*, x.kind, x.tab
    from live l
    cross join lateral (
      select 'pickup' as kind,
        case
          when l.starts_at < v_d0 then 'late'
          when l.starts_at < v_d1 then 'today'
          when l.starts_at < v_d2 then 'tomorrow'
          else 'upcoming'
        end as tab
      where l.state in ('held', 'reserved')
      union all
      select 'return',
        case
          when l.ends_at < v_now then 'late'
          when l.ends_at < v_d1 then 'today'
          when l.ends_at < v_d2 then 'tomorrow'
          else 'upcoming'
        end
      where l.state = 'out'
    ) x
  )
  select coalesce(jsonb_agg(
      jsonb_build_object(
        'tab', i.tab, 'kind', i.kind, 'reservation_id', i.id, 'rental_id', i.rental_id,
        'order_id', i.booking_id, 'number', o.number, 'product_id', i.product_id,
        'product_name', p.name, 'product_type', i.product_type, 'quantity', i.quantity,
        'location_id', i.location_id, 'starts_at', i.starts_at, 'ends_at', i.ends_at,
        'state', i.state, 'shortage', i.shortage,
        'overdue', i.state = 'out' and i.ends_at < v_now,
        -- A return's own order's grace (CR2, plan §2.3): the board's
        -- "within the grace" is judged by it, never by the shop's setting.
        'grace_minutes', case when i.kind = 'return'
          then (o.charge_rules ->> 'grace_minutes')::integer end,
        'units', platform_private.reservation_units(p_tenant_id, i.id),
        'at_risk', coalesce(k.reasons, '[]'::jsonb))
      || case when v_full then jsonb_build_object(
          'customer_name', c.full_name, 'customer_phone', c.phone,
          'balance', platform_private.order_balance(p_tenant_id, i.booking_id))
        else '{}'::jsonb end
      order by case i.kind when 'return' then i.ends_at else i.starts_at end, i.id),
    '[]'::jsonb)
  into v_items
  from items i
  join platform.orders o on o.id = i.booking_id and o.tenant_id = p_tenant_id
  join platform.products p on p.id = i.product_id and p.tenant_id = p_tenant_id
  left join platform.customers c on c.id = o.customer_id and c.tenant_id = p_tenant_id
  left join risk k on k.reservation_id = i.id;

  return jsonb_build_object(
    'ok', true, 'date', v_on, 'time_zone', v_tz,
    'counts', jsonb_build_object(
      'today', (select count(*) from jsonb_array_elements(v_items) e where e ->> 'tab' = 'today'),
      'tomorrow', (select count(*) from jsonb_array_elements(v_items) e
        where e ->> 'tab' = 'tomorrow'),
      'upcoming', (select count(*) from jsonb_array_elements(v_items) e
        where e ->> 'tab' = 'upcoming'),
      'late', (select count(*) from jsonb_array_elements(v_items) e where e ->> 'tab' = 'late'),
      'at_risk', (select count(*) from jsonb_array_elements(v_items) e
        where e -> 'at_risk' <> '[]'::jsonb and e ->> 'kind' = 'pickup')),
    'items', v_items);
end;
$function$;

revoke all on function platform.today_board(uuid, uuid) from public, anon;
grant execute on function platform.today_board(uuid, uuid) to authenticated, service_role;

-- -- 5h. order_view: as 20261211000200 left it, with order.charge_rules and 
-- settings.no_show_wait_minutes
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
      'payment_after_archive_at', v_order.payment_after_archive_at,
      -- The rules the order was made with (CR2, plan §7.1).
      'charge_rules', v_order.charge_rules),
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
        'time_step_minutes', t.time_step_minutes,
        -- The Moto Mangos no-show wait (CR2, plan Q3).
        'no_show_wait_minutes', t.no_show_wait_minutes)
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

-- -- 5i. order_settings: as 20261205000100 left it, with the three new keys
create or replace function platform_private.order_settings(p_tenant_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  select jsonb_build_object(
    'time_step_minutes', t.time_step_minutes,
    'late_return_grace_minutes', t.late_return_grace_minutes,
    'no_show_wait_minutes', t.no_show_wait_minutes,
    'day_counting', coalesce(s.day_counting, 'periods_24h'),
    'late_hourly', coalesce(s.late_hourly, false),
    'overdue_alert_days', to_jsonb(t.overdue_alert_days),
    'overdue_customer_days', to_jsonb(t.overdue_customer_days),
    'end_of_rental_email', t.end_of_rental_email,
    'archive_after_days', t.archive_after_days,
    'swap_options', to_jsonb(coalesce(s.swap_options,
      array['remainder', 'prorated', 'no_charge', 'manual'])),
    'swap_default', coalesce(s.swap_default, 'remainder'),
    'swap_keep_discount', coalesce(s.swap_keep_discount, true),
    'leftover_options', to_jsonb(coalesce(s.leftover_options,
      array['credit', 'refund', 'no_charge'])),
    'leftover_default', coalesce(s.leftover_default, 'credit'))
  from platform.tenants t
  left join platform.pricing_settings s on s.tenant_id = t.id
  where t.id = p_tenant_id;
$function$;

revoke all on function platform_private.order_settings(uuid) from public, anon, authenticated;

-- -- 5j. save_order_settings: as 20261205000100 left it (its description is there), taking 
-- day_counting, late_hourly (pricing_settings) and no_show_wait_minutes (tenants). Lock order 
-- unchanged: the shop's row, then its pricing_settings row
create or replace function platform.save_order_settings(p_tenant_id uuid, p_settings jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_key text;
  v_valid boolean;
  v_tenant platform.tenants;
  v_pricing record;
  v_swap_options text[];
  v_leftover_options text[];
  v_swap_default text;
  v_leftover_default text;
  v_pricing_keys constant text[] := array[
    'swap_options', 'swap_default', 'swap_keep_discount', 'leftover_options',
    'leftover_default', 'day_counting', 'late_hourly'];
  v_swap_all constant text[] := array['remainder', 'prorated', 'no_charge', 'manual'];
  v_leftover_all constant text[] := array['credit', 'refund', 'no_charge'];
begin
  if not platform_private.has_role(
    p_tenant_id, platform_private.booking_roles('order_settings'))
  then
    raise exception 'only_owner_or_manager' using errcode = '42501';
  end if;
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' then
    return jsonb_build_object('ok', false, 'reason', 'invalid_setting', 'setting', null);
  end if;

  -- Each value checked on its own first; nothing is written until all are.
  for v_key in select k from jsonb_object_keys(p_settings) k order by k loop
    v_valid := case v_key
      when 'time_step_minutes' then
        case when platform_private.json_whole_between(p_settings -> v_key, 1, 60)
          then (p_settings ->> v_key)::numeric::integer in (1, 5, 10, 15, 30, 60)
          else false end
      when 'late_return_grace_minutes' then
        platform_private.json_whole_between(p_settings -> v_key, 0, 1440)
      -- Charge rules (CR2, plan §3.1).
      when 'no_show_wait_minutes' then
        platform_private.json_whole_between(p_settings -> v_key, 0, 1440)
      when 'day_counting' then
        jsonb_typeof(p_settings -> v_key) = 'string'
        and (p_settings ->> v_key) in ('periods_24h', 'calendar_days')
      when 'late_hourly' then jsonb_typeof(p_settings -> v_key) = 'boolean'
      when 'overdue_alert_days' then
        platform_private.json_day_list(p_settings -> v_key) is not null
      when 'overdue_customer_days' then
        platform_private.json_day_list(p_settings -> v_key) is not null
      when 'end_of_rental_email' then jsonb_typeof(p_settings -> v_key) = 'boolean'
      when 'archive_after_days' then
        platform_private.json_whole_between(p_settings -> v_key, 1, 365)
      when 'swap_options' then
        platform_private.json_choice_list(p_settings -> v_key, v_swap_all) is not null
      when 'swap_default' then
        jsonb_typeof(p_settings -> v_key) = 'string'
        and (p_settings ->> v_key) = any (v_swap_all)
      when 'swap_keep_discount' then jsonb_typeof(p_settings -> v_key) = 'boolean'
      when 'leftover_options' then
        platform_private.json_choice_list(p_settings -> v_key, v_leftover_all) is not null
      when 'leftover_default' then
        jsonb_typeof(p_settings -> v_key) = 'string'
        and (p_settings ->> v_key) = any (v_leftover_all)
      else false
    end;
    if not v_valid then
      return jsonb_build_object('ok', false, 'reason', 'invalid_setting', 'setting', v_key);
    end if;
  end loop;

  -- The shop's row first (lock order above).
  select * into v_tenant from platform.tenants t where t.id = p_tenant_id for no key update;

  -- The pricing settings: what is sent over what is stored (or the defaults
  -- of a shop that has no row yet), then the defaults checked against their
  -- lists together, so a list and its default can change in one call.
  if p_settings ?| v_pricing_keys then
    select s.swap_options, s.swap_default, s.swap_keep_discount, s.leftover_options,
      s.leftover_default, s.day_counting, s.late_hourly
    into v_pricing
    from platform.pricing_settings s
    where s.tenant_id = p_tenant_id
    for no key update;
    v_swap_options := coalesce(
      platform_private.json_choice_list(p_settings -> 'swap_options', v_swap_all),
      v_pricing.swap_options, v_swap_all);
    v_swap_default := coalesce(p_settings ->> 'swap_default', v_pricing.swap_default, 'remainder');
    v_leftover_options := coalesce(
      platform_private.json_choice_list(p_settings -> 'leftover_options', v_leftover_all),
      v_pricing.leftover_options, v_leftover_all);
    v_leftover_default := coalesce(
      p_settings ->> 'leftover_default', v_pricing.leftover_default, 'credit');
    if not v_swap_default = any (v_swap_options) then
      return jsonb_build_object('ok', false, 'reason', 'invalid_setting',
        'setting', case when p_settings ? 'swap_default' then 'swap_default' else 'swap_options' end);
    end if;
    if not v_leftover_default = any (v_leftover_options) then
      return jsonb_build_object('ok', false, 'reason', 'invalid_setting',
        'setting', case when p_settings ? 'leftover_default' then 'leftover_default'
          else 'leftover_options' end);
    end if;
  end if;

  update platform.tenants t
  set time_step_minutes = coalesce((p_settings ->> 'time_step_minutes')::numeric::integer,
        t.time_step_minutes),
      late_return_grace_minutes = coalesce(
        (p_settings ->> 'late_return_grace_minutes')::numeric::integer, t.late_return_grace_minutes),
      no_show_wait_minutes = coalesce(
        (p_settings ->> 'no_show_wait_minutes')::numeric::integer, t.no_show_wait_minutes),
      overdue_alert_days = coalesce(
        platform_private.json_day_list(p_settings -> 'overdue_alert_days'), t.overdue_alert_days),
      overdue_customer_days = coalesce(
        platform_private.json_day_list(p_settings -> 'overdue_customer_days'),
        t.overdue_customer_days),
      end_of_rental_email = coalesce((p_settings ->> 'end_of_rental_email')::boolean,
        t.end_of_rental_email),
      archive_after_days = coalesce((p_settings ->> 'archive_after_days')::numeric::integer,
        t.archive_after_days)
  where t.id = p_tenant_id
    and (t.time_step_minutes, t.late_return_grace_minutes, t.no_show_wait_minutes,
      t.overdue_alert_days, t.overdue_customer_days, t.end_of_rental_email, t.archive_after_days)
    is distinct from (
      coalesce((p_settings ->> 'time_step_minutes')::numeric::integer, t.time_step_minutes),
      coalesce((p_settings ->> 'late_return_grace_minutes')::numeric::integer,
        t.late_return_grace_minutes),
      coalesce((p_settings ->> 'no_show_wait_minutes')::numeric::integer, t.no_show_wait_minutes),
      coalesce(platform_private.json_day_list(p_settings -> 'overdue_alert_days'),
        t.overdue_alert_days),
      coalesce(platform_private.json_day_list(p_settings -> 'overdue_customer_days'),
        t.overdue_customer_days),
      coalesce((p_settings ->> 'end_of_rental_email')::boolean, t.end_of_rental_email),
      coalesce((p_settings ->> 'archive_after_days')::numeric::integer, t.archive_after_days));

  if p_settings ?| v_pricing_keys then
    insert into platform.pricing_settings as s (
      tenant_id, currency, swap_options, swap_default, swap_keep_discount,
      leftover_options, leftover_default, day_counting, late_hourly)
    values (p_tenant_id, v_tenant.currency, v_swap_options, v_swap_default,
      coalesce((p_settings ->> 'swap_keep_discount')::boolean, v_pricing.swap_keep_discount, true),
      v_leftover_options, v_leftover_default,
      coalesce(p_settings ->> 'day_counting', v_pricing.day_counting, 'periods_24h'),
      coalesce((p_settings ->> 'late_hourly')::boolean, v_pricing.late_hourly, false))
    on conflict (tenant_id) do update
    set swap_options = excluded.swap_options,
        swap_default = excluded.swap_default,
        swap_keep_discount = excluded.swap_keep_discount,
        leftover_options = excluded.leftover_options,
        leftover_default = excluded.leftover_default,
        day_counting = excluded.day_counting,
        late_hourly = excluded.late_hourly
    where (s.swap_options, s.swap_default, s.swap_keep_discount, s.leftover_options,
        s.leftover_default, s.day_counting, s.late_hourly)
      is distinct from (excluded.swap_options, excluded.swap_default,
        excluded.swap_keep_discount, excluded.leftover_options, excluded.leftover_default,
        excluded.day_counting, excluded.late_hourly);
  end if;

  return jsonb_build_object('ok', true, 'settings', platform_private.order_settings(p_tenant_id));
end;
$function$;

revoke all on function platform.save_order_settings(uuid, jsonb) from public, anon, service_role;
grant execute on function platform.save_order_settings(uuid, jsonb) to authenticated;
alter function platform.save_order_settings(uuid, jsonb) set lock_timeout = '6s';
