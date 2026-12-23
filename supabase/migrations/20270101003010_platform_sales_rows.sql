-- Sales reports, merge 1, part two: the list, and the comparison with the
-- cash close (the plan is "MW Sales Reports Plan", revision 2, sections 2.1,
-- 3 and 5).
--
--  1. lock_timeout.
--  2. What this migration expects to find.
--  3. platform.sales_rows(): the list and the CSV, page by page.
--  4. platform.sales_cash_check(): one day at one location beside its close.
--  5. The end check.
--
-- Both read platform_private.sales_moves(), which alone decides what a row
-- counts for, its day and its place. The cash comparison repeats one rule of
-- the cash close: which rows no close will ever count, "before the first
-- close" (cash_close_preview() and close_cash(): the start line).
-- apps/platform/tests/db/sales-cash-check.test.ts runs it beside the real
-- functions, and sales-one-place.test.ts pins them.
--
-- Locks: none. Both are stable reads. No table is locked or changed and no
-- index is added: the opening block only sets this migration's own 3-second
-- lock timeout. No existing function is re-created. Written once for
-- Supabase and Neon.
--
-- Deploy order: none. Nothing reads these before merge 2.

-- 1. lock_timeout -----------------------------------------------------------------------------
do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

-- 2. What this migration expects to find ------------------------------------------------------
-- None of these is changed.
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in
    select * from (values
      ('platform.cash_close_preview(uuid,uuid)', 'f72ceb5e9f44908aa5ac8665c4c8838e'),
      ('platform.close_cash(uuid,jsonb)', '6f9d273afd6bf9f379ad75544154d693'),
      ('platform_private.cash_business_date(timestamp with time zone,text)',
        'e43ab8dcac93e275ced6a62ffd554f9b'),
      ('platform_private.cash_location(uuid,uuid)', '7462187fb940958a2b381c7636cc2780'),
      ('platform_private.cash_moves(uuid,uuid,boolean,timestamp with time zone)',
        '5bf3ce64c2df4a7e6397dc2285414a90'),
      ('platform_private.sales_moves(uuid,date,date,uuid)', 'f20b876db06e153b11b4fae9ac73cc62')
    ) as t(name, md5)
  loop
    v_md5 := null;
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.md5 then
      raise exception '% is not the body its latest migration left (md5 %, expected %): check sales_cash_check()',
        v.name, coalesce(v_md5, 'none: it is missing'), v.md5;
    end if;
  end loop;
end;
$guard$;

-- 3. The list ---------------------------------------------------------------------------------
-- p_filters   exactly sales_summary()'s: the four dates are asked for, and
--             the two of the comparison are checked and not used.
-- p_cursor    null for the first page, then the "next" of the page before:
--             { at, id }. The time is text with its microseconds; a
--             JavaScript date would drop them, and lose or repeat rows.
-- p_limit     1 to 1,000 rows (the CSV), 50 if not said (the page).
--
-- Answers { ok: false, reason } as sales_summary() does; or
--   rows   newest first, by time and then id. Each: payment_id, order_id,
--          order_number, customer_id, customer_name, at, day, location_id,
--          location_name, timezone, entered_at, entered_day (another day
--          than "day" on a row typed later), line, method, is_sale, amount
--          (the row's own, with its sign, whichever column it counts in),
--          sales, deposits, credit_kept, tax_withheld, vat, before_vat,
--          recorded_by, recorded_by_name.
--   next   the cursor of the next page; null on the last.
--
-- A page is read from the last days that have a row backwards, a few days
-- first and then as many as should fill it, each day once: a page of a year
-- does not read the year, unless the filter leaves too little to fill it. The days are sales_moves()'s own, asked for by its own arguments.
create function platform.sales_rows(
  p_tenant_id uuid,
  p_filters jsonb,
  p_cursor jsonb default null,
  p_limit integer default 50
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_key text;
  v_text text;
  v_dates date[] := '{}';
  v_location_id uuid;
  v_recorded_by uuid;
  v_method text;
  v_at timestamptz;
  v_id uuid;
  v_first date;
  v_last date;
  v_newest timestamptz;
  v_days integer := 0;
  v_width integer := 4;
  v_page jsonb := '[]';
  v_found integer;
  v_answer jsonb;
begin
  if p_tenant_id is null or p_filters is null or jsonb_typeof(p_filters) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if not platform_private.has_role(p_tenant_id, platform_private.report_roles()) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  -- The filters, as sales_summary() checks them (sales-rows.test.ts sends
  -- both the same ones).
  for v_key in select jsonb_object_keys(p_filters) loop
    if v_key not in ('from', 'to', 'compare_from', 'compare_to', 'location_id', 'method',
      'recorded_by')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  foreach v_key in array array['from', 'to', 'compare_from', 'compare_to'] loop
    v_text := p_filters ->> v_key;
    if jsonb_typeof(p_filters -> v_key) is distinct from 'string'
      or v_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    begin
      v_dates := v_dates || v_text::date;
    exception when datetime_field_overflow or invalid_datetime_format then
      raise exception 'invalid_request' using errcode = '22023';
    end;
  end loop;
  if v_dates[2] - v_dates[1] not between 0 and 365
    or v_dates[4] - v_dates[3] not between 0 and 365
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_location_id := platform_private.json_uuid(p_filters, 'location_id', 'invalid_request');
  v_recorded_by := platform_private.json_uuid(p_filters, 'recorded_by', 'invalid_request');
  v_method := p_filters ->> 'method';
  if coalesce(jsonb_typeof(p_filters -> 'method'), 'null') not in ('string', 'null')
    or v_method not in ('cash', 'transfer', 'card', 'promptpay', 'deposit', 'other')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  -- The page.
  if p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if p_cursor is not null and jsonb_typeof(p_cursor) <> 'null' then
    if jsonb_typeof(p_cursor) <> 'object' or p_cursor - array['at', 'id'] <> '{}'::jsonb then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_at := platform_private.json_time(p_cursor, 'at', 'invalid_request');
    v_id := platform_private.json_uuid(p_cursor, 'id', 'invalid_request');
    if v_at is null or v_id is null then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;

  if v_location_id is not null and not exists (
    select 1 from platform.locations l where l.tenant_id = p_tenant_id and l.id = v_location_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- No calendar date is more than a day past the date in UTC.
  v_last := least(v_dates[2], coalesce((v_at at time zone 'UTC')::date + 1, v_dates[2]));
  loop
    -- Where the next row can be at all. A row keeps its own method and
    -- person whatever it counts for; its day and place are not judged here.
    select max(p.received_at) into v_newest
    from platform.payments p
    where p.tenant_id = p_tenant_id
      and p.received_at >= (v_dates[1] - 2)::timestamp at time zone 'UTC'
      and p.received_at < (v_last + 3)::timestamp at time zone 'UTC'
      and (v_at is null or p.received_at <= v_at)
      and (v_method is null or p.method = v_method)
      and (v_recorded_by is null or p.recorded_by = v_recorded_by);
    exit when v_newest is null;
    v_last := least(v_last, (v_newest at time zone 'UTC')::date + 1);
    exit when v_last < v_dates[1];
    v_first := greatest(v_dates[1], v_last - v_width);
    -- Of these days, at most what a whole page can take.
    select v_page || coalesce(jsonb_agg(to_jsonb(x)), '[]') into v_page
    from (
      select m.*
      from platform_private.sales_moves(p_tenant_id, v_first, v_last, v_location_id) m
      where (v_method is null or m.method = v_method)
        and (v_recorded_by is null or m.who = v_recorded_by)
        and (v_at is null or (m.at, m.payment_id) < (v_at, v_id))
      order by m.at desc, m.payment_id desc
      limit p_limit + 1
    ) x;
    exit when v_first <= v_dates[1];
    -- An earlier day at a place far behind UTC can hold a later time than
    -- v_first's own at another place: only what is past all of those is
    -- sure to come next.
    select count(*) into v_found
    from jsonb_array_elements(v_page) e
    where (e.value ->> 'at')::timestamptz >= (v_first + 1)::timestamp at time zone 'UTC';
    exit when v_found > p_limit;
    -- As many days as the rows still wanted should take, and half as many
    -- again, going by the days read; all that are left when they had none.
    v_days := v_days + v_last - v_first + 1;
    v_found := jsonb_array_length(v_page);
    v_width := case when v_found = 0 then 366
      else least(366, 4 + (v_days::bigint * (p_limit + 1) * 3) / (v_found * 2)) end;
    v_last := v_first - 1;
  end loop;
  select coalesce(jsonb_agg(x.value order by x.at desc, x.id desc), '[]'), count(*)
    into v_page, v_found
  from (
    select e.value, (e.value ->> 'at')::timestamptz as at, (e.value ->> 'payment_id')::uuid as id
    from jsonb_array_elements(v_page) e
    order by 2 desc, 3 desc
    limit p_limit + 1
  ) x;

  select jsonb_build_object(
    'ok', true,
    'rows', coalesce(jsonb_agg(r.entry order by r.n) filter (where r.n <= p_limit), '[]'),
    'next', case when v_found > p_limit then
      (jsonb_agg(jsonb_build_object('at', r.entry -> 'at', 'id', r.entry -> 'payment_id'))
        filter (where r.n = p_limit)) -> 0 end)
    into v_answer
  from (
    select e.n, jsonb_build_object(
      'payment_id', m.payment_id,
      'order_id', m.order_id,
      'order_number', o.number,
      'customer_id', o.customer_id,
      'customer_name', c.full_name,
      'at', to_char(m.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'day', m.day,
      'location_id', m.location_id,
      'location_name', l.name,
      'timezone', l.timezone,
      'entered_at', to_char(m.entered_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'entered_day', platform_private.cash_business_date(m.entered_at, l.timezone),
      'line', m.line,
      'method', m.method,
      'is_sale', m.sales <> 0,
      'amount', m.sales + m.deposits + m.credit_kept + m.tax_withheld,
      'sales', m.sales,
      'deposits', m.deposits,
      'credit_kept', m.credit_kept,
      'tax_withheld', m.tax_withheld,
      'vat', m.vat,
      'before_vat', m.sales - m.vat,
      'recorded_by', m.who,
      'recorded_by_name', platform_private.person_name(m.who)) as entry
    from jsonb_array_elements(v_page) with ordinality e(value, n)
    cross join lateral jsonb_to_record(e.value) as m(
      payment_id uuid, order_id uuid, day date, location_id uuid, at timestamptz,
      entered_at timestamptz, line text, method text, sales bigint, deposits bigint,
      credit_kept bigint, tax_withheld bigint, vat bigint, who uuid)
    left join platform.orders o on o.tenant_id = p_tenant_id and o.id = m.order_id
    left join platform.customers c on c.tenant_id = p_tenant_id and c.id = o.customer_id
    left join platform.locations l on l.tenant_id = p_tenant_id and l.id = m.location_id
  ) r;
  return v_answer;
end;
$function$;

revoke all on function platform.sales_rows(uuid, jsonb, jsonb, integer)
  from public, anon, authenticated, service_role;
grant execute on function platform.sales_rows(uuid, jsonb, jsonb, integer) to authenticated;

comment on function platform.sales_rows(uuid, jsonb, jsonb, integer) is
  'The rows behind sales_summary(), newest first, a page at a time. Owners and managers. Reads only.';

-- 4. One day beside its cash close (MONEY) ----------------------------------------------------
-- Page: the cash rows of the day at the location (sales_moves(), method
-- cash). Close: what that day's live close counted. A close counts all that
-- no close has counted yet, up to its day, so the two may rightly differ:
--
--   page - close = the day's rows that this close did not count
--                - the rows this close counted that the page puts elsewhere
--
-- and every such row is in exactly one sentence. Sales and cash deposits are
-- compared apart. A kept deposit, a refund that came back and tax the
-- customer kept back move no cash, whatever method is stored with them.
--
-- Answers { ok: false, reason } (not_allowed, not_found); or
--   currency, location_id, day, timezone
--   today        the location's own date now
--   ever_closed  the location has a close, a reopened one too
--   close      the day's live close: id, business_date, at, closed_by; null
--              when there is none ("close" is then 0 below)
--   sales, deposits   each { page, close, difference }
--   sentences  in this order, sales before deposits within each kind, each
--              { kind, money, amount, day, location_id, location_name,
--              close_id, rows }:
--     before_first_close      this day's, in no live close, entered before
--                             the location's first close or, when it has
--                             none, before today. No close counts it.
--     not_counted_yet         this day's, in no live close, all others
--     counted_in_other_close  this day's, in the close close_id of "day" at
--                             "location"
--     also_from_other_day     the close's, on "day" of this location
--     also_from_other_place   the close's, on an order that is at
--                             "location" now
--              amount is as the money moved: less than 0 where more went
--              out than came in.
--
-- The words for not_counted_yet follow from ever_closed, today and the day
-- asked for. "The next close counts it" is not always true:
--   ever_closed, day not after today    "The next close counts it."
--   ever_closed, day after today        "A close on or after [day] counts it."
--   never closed, day not after today   "Counted only if the first close is
--                                       made today." Tomorrow the same row
--                                       is before_first_close.
--   never closed, day after today       "Counted only if the first close is
--                                       made by [day]", and then by a close
--                                       on or after it.
-- before_first_close is final in every case: "No close counts it."
--
-- A remainder between the two sides raises cash_check_remainder: it can't
-- be, and it is never shown.
create function platform.sales_cash_check(p_tenant_id uuid, p_location_id uuid, p_day date)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_zone text;
  v_currency text;
  v_today date;
  v_ever_closed boolean;
  v_start_date date;
  v_start_zone text;
  v_close platform.cash_closes%rowtype;
  v_page_sales bigint;
  v_page_deposits bigint;
  v_named_sales bigint;
  v_named_deposits bigint;
  v_close_sales bigint;
  v_close_deposits bigint;
  v_sentences jsonb;
begin
  if p_tenant_id is null or p_location_id is null or p_day is null or not isfinite(p_day) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if not platform_private.has_role(p_tenant_id, platform_private.report_roles()) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  select l.timezone, t.currency into v_zone, v_currency
  from platform.locations l
  join platform.tenants t on t.id = l.tenant_id
  where l.tenant_id = p_tenant_id and l.id = p_location_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- The start line, as cash_close_preview() and close_cash() have it: the
  -- first close ever made here, a reopened one too, else today.
  select c.business_date, c.timezone into v_start_date, v_start_zone
  from platform.cash_closes c
  where c.tenant_id = p_tenant_id and c.location_id = p_location_id
  order by c.at, c.id limit 1;
  v_ever_closed := found;
  v_today := platform_private.cash_business_date(clock_timestamp(), v_zone);
  if not v_ever_closed then
    v_start_date := v_today;
    v_start_zone := v_zone;
  end if;

  -- The day's live close: one at most (cash_closes_one_live).
  select * into v_close
  from platform.cash_closes c
  where c.tenant_id = p_tenant_id and c.location_id = p_location_id
    and c.business_date = p_day and c.status = 'closed';
  v_close_sales := coalesce(v_close.cash_in - v_close.cash_refunds, 0);
  v_close_deposits := coalesce(v_close.deposit_cash_in - v_close.deposit_cash_out, 0);

  with page as materialized (
    select m.payment_id, m.order_id, m.line, m.day, m.at, m.entered_at,
      case when m.sales <> 0 then 'sales' else 'deposits' end as money,
      m.sales + m.deposits as amount
    from platform_private.sales_moves(p_tenant_id, p_day, p_day, p_location_id) m
    where m.method = 'cash'
      -- Only what moves cash: tax the customer kept back may be stored with
      -- the method of its payment.
      and m.line in ('payment', 'refund', 'deposit_taken', 'deposit_given_back')
  ),
  counted as materialized (
    select i.payment_id, i.amount, i.bucket
    from platform.cash_close_items i
    where i.tenant_id = p_tenant_id and i.close_id = v_close.id and i.live
      and i.payment_id is not null
  ),
  apart as (
    -- The day's rows that this close did not count.
    select p.payment_id, p.order_id, p.line, p.day as row_day, p.at, p.money, p.amount,
      case
        when i.id is not null then 3
        when platform_private.cash_business_date(
          greatest(p.at, p.entered_at), v_start_zone) < v_start_date then 1
        else 2
      end as rank,
      c.business_date as day, coalesce(c.location_id, p_location_id) as location_id,
      c.id as close_id
    from page p
    -- One live close at most counted it (cash_close_items_payment_live).
    left join platform.cash_close_items i
      on i.tenant_id = p_tenant_id and i.payment_id = p.payment_id and i.live
    left join platform.cash_closes c on c.tenant_id = p_tenant_id and c.id = i.close_id
    where i.close_id is distinct from v_close.id or i.id is null
    union all
    -- The rows it counted that are not the day's here: where they are now.
    select k.payment_id, y.order_id,
      case k.bucket
        when 'cash_in' then 'payment'
        when 'cash_refunds' then 'refund'
        when 'deposit_cash_in' then 'deposit_taken'
        else 'deposit_given_back'
      end,
      d.day, y.received_at,
      case when k.bucket in ('cash_in', 'cash_refunds') then 'sales' else 'deposits' end,
      k.amount,
      case when l.id = p_location_id then 4 else 5 end,
      case when l.id = p_location_id then d.day end, l.id, null::uuid
    from counted k
    join platform.payments y on y.tenant_id = p_tenant_id and y.id = k.payment_id
    join platform.locations l on l.tenant_id = p_tenant_id
      and l.id = platform_private.cash_location(p_tenant_id, y.order_id)
    cross join lateral (
      select platform_private.cash_business_date(y.received_at, l.timezone) as day
    ) d
    where not exists (select 1 from page p where p.payment_id = k.payment_id)
  ),
  sentences as (
    select a.rank, a.money, a.day, a.location_id, a.close_id, sum(a.amount) as amount,
      jsonb_agg(jsonb_build_object(
        'payment_id', a.payment_id, 'order_id', a.order_id, 'order_number', o.number,
        'line', a.line, 'amount', a.amount, 'at', a.at, 'day', a.row_day)
        order by a.at, a.payment_id) as entries
    from apart a
    left join platform.orders o on o.tenant_id = p_tenant_id and o.id = a.order_id
    group by a.rank, a.money, a.day, a.location_id, a.close_id
  )
  select
    (select coalesce(sum(p.amount) filter (where p.money = 'sales'), 0) from page p),
    (select coalesce(sum(p.amount) filter (where p.money = 'deposits'), 0) from page p),
    coalesce(sum(case when s.rank <= 3 then s.amount else -s.amount end)
      filter (where s.money = 'sales'), 0),
    coalesce(sum(case when s.rank <= 3 then s.amount else -s.amount end)
      filter (where s.money = 'deposits'), 0),
    coalesce(jsonb_agg(jsonb_build_object(
      'kind', (array['before_first_close', 'not_counted_yet', 'counted_in_other_close',
        'also_from_other_day', 'also_from_other_place'])[s.rank],
      'money', s.money, 'amount', s.amount, 'day', s.day, 'location_id', s.location_id,
      'location_name', l.name, 'close_id', s.close_id, 'rows', s.entries)
      order by s.rank, s.money desc, s.day, l.name, s.location_id), '[]')
    into v_page_sales, v_page_deposits, v_named_sales, v_named_deposits, v_sentences
  from sentences s
  left join platform.locations l on l.tenant_id = p_tenant_id and l.id = s.location_id;

  -- The close's side is its own stored figure and not its rows' sum, so
  -- this compares two things.
  if v_page_sales - v_close_sales <> v_named_sales
    or v_page_deposits - v_close_deposits <> v_named_deposits
  then
    raise exception 'cash_check_remainder' using errcode = 'P0001',
      detail = format('day %s: sales %s, deposits %s', p_day,
        v_page_sales - v_close_sales - v_named_sales,
        v_page_deposits - v_close_deposits - v_named_deposits);
  end if;

  return jsonb_build_object(
    'ok', true,
    'currency', v_currency,
    'location_id', p_location_id,
    'day', p_day,
    'timezone', v_zone,
    'today', v_today,
    'ever_closed', v_ever_closed,
    'close', case when v_close.id is not null then jsonb_build_object(
      'id', v_close.id, 'business_date', v_close.business_date, 'at', v_close.at,
      'closed_by', v_close.closed_by) end,
    'sales', jsonb_build_object('page', v_page_sales, 'close', v_close_sales,
      'difference', v_page_sales - v_close_sales),
    'deposits', jsonb_build_object('page', v_page_deposits, 'close', v_close_deposits,
      'difference', v_page_deposits - v_close_deposits),
    'sentences', v_sentences);
end;
$function$;

revoke all on function platform.sales_cash_check(uuid, uuid, date)
  from public, anon, authenticated, service_role;
grant execute on function platform.sales_cash_check(uuid, uuid, date) to authenticated;

comment on function platform.sales_cash_check(uuid, uuid, date) is
  'One day''s cash at one location beside that day''s cash close, and every row between the two. Owners and managers. Reads only.';

-- 5. The end check ----------------------------------------------------------------------------
-- Each a definer, stable, exactly search_path "", an ACL, and exactly
-- authenticated may call it (besides its owner): no PUBLIC, no anon.
do $check$
declare
  v_name text;
begin
  foreach v_name in array array[
    'platform.sales_rows(uuid,jsonb,jsonb,integer)',
    'platform.sales_cash_check(uuid,uuid,date)']
  loop
    if to_regprocedure(v_name) is null or not exists (
      select from pg_proc p
      where p.oid = to_regprocedure(v_name)
        and p.prosecdef
        and p.provolatile = 's'
        and p.proconfig is not distinct from array['search_path=""']
        and p.proacl is not null
        and array(
          select case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end
          from aclexplode(p.proacl) a
          where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner
          order by 1) = array['authenticated']
    ) then
      raise exception 'sales-rows: %: not a definer, not stable, not pinned, or not callable by exactly its owner and authenticated',
        v_name;
    end if;
  end loop;
end
$check$;
