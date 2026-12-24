-- Sales reports and extra charges: a row of the list says what extra charge
-- its money went to ("Extra charge", with its reason), on the page and in the
-- CSV.
--
-- Extra charges typed by staff (20270101002950) move no figure of a report: a
-- sale is money that moved (sales_moves()), whatever it paid. Only the name
-- of a row was missing.
--
-- platform.sales_rows() is re-created as 20270101003010 left it, plus one key:
--   extra_charges   [{ reason, amount }], by reason, [] for most rows: what of
--                   the row's own money was placed on staff charges, with the
--                   row's sign (minus on a refund). An overpayment that paid a
--                   charge added later has it too, on the day it came in. A
--                   charge removed after its money was given back keeps the
--                   names of both rows. The reason's code, never the note.
--
-- Locks: none; a stable read. Its grants stay. Deploy order: before the
-- screens that read the key. Written once for Supabase and Neon.

-- 1. lock_timeout, and what this migration expects to find ------------------------------------
do $guard$
declare
  v_md5 text;
begin
  perform set_config('lock_timeout', '3s', true);
  select md5(p.prosrc) into v_md5 from pg_proc p
  where p.oid = to_regprocedure('platform.sales_rows(uuid,jsonb,jsonb,integer)');
  if v_md5 is distinct from '079c0eb5851555f070c76f2cc540e6b8' then
    raise exception 'sales_rows() is not the body its latest migration left (md5 %)',
      coalesce(v_md5, 'none: it is missing');
  end if;
  if to_regclass('platform.staff_charges') is null then
    raise exception 'platform.staff_charges is missing: 20270101002950 comes first';
  end if;
end;
$guard$;

-- 2. The list, as it stood, plus extra_charges -------------------------------------------------
create or replace function platform.sales_rows(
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
      'recorded_by_name', platform_private.person_name(m.who),
      -- What of this row's own money was placed on extra charges typed by
      -- staff (20270101002950), by reason: a name for the row, in no figure.
      'extra_charges', coalesce((
        select jsonb_agg(jsonb_build_object('reason', x.reason, 'amount', x.amount)
          order by x.reason)
        from (
          select s.reason, sum(a.amount) as amount
          from platform.payment_allocations a
          join platform.staff_charges s
            on s.tenant_id = p_tenant_id and s.charge_id = a.charge_id
          where a.payment_id = m.payment_id and a.tenant_id = p_tenant_id
          group by s.reason
          having sum(a.amount) <> 0
        ) x), '[]')) as entry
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

-- 3. The end check: still a definer, stable, pinned, and only a signed-in member's -------------
do $check$
declare
  v_name text;
begin
  foreach v_name in array array['platform.sales_rows(uuid,jsonb,jsonb,integer)']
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
