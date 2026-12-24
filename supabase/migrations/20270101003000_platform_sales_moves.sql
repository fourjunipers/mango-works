-- Sales reports, merge 1, part one: what each row of the payments ledger
-- counts for (the plan is "MW Sales Reports Plan", revision 2, sections 1, 3
-- and 5).
--
--  1. lock_timeout and the one table lock.
--  2. What this migration expects to find (md5 of the bodies whose rules
--     sales_moves() repeats).
--  3. platform_private.report_roles(): who may read the reports.
--  4. payments_received_idx: the ledger by time.
--  5. platform_private.sales_unknown() and platform_private.sales_moves().
--  6. platform.sales_summary(): the figures of the Sales page in one call.
--  7. The end check.
--
-- Sales are money received for rentals on the day it was received, less
-- money given back on the day it was given back. sales_moves() IS THE ONLY
-- PLACE A SIGN IS DECIDED: every report adds up its rows and nothing else.
--
-- THE LEDGER'S RULES AND THE CASH CLOSE'S ARE WRITTEN A SECOND TIME HERE.
-- A migration that changes what a row of platform.payments means, how an
-- order's "paid" or its deposits are worked out, or an order's place or day
-- (cash_location(), cash_business_date()), changes sales_moves() with it.
-- apps/platform/tests/db/sales-parity.test.ts and sales-one-place.test.ts
-- hold them together.
--
-- Locks: every function here is a stable read that takes none. The migration
-- takes one, on platform.payments, in share mode: what building an index
-- asks for. Reads go on under it; a payment, a refund or a deposit waits
-- until the migration commits, which is the build and nothing slower (the
-- functions after it touch no table). 70,000 ledger rows of one shop took
-- 39 ms on a laptop (sales-speed.test.ts prints it), and staging and live
-- hold far fewer:
-- a payment typed at that moment is a moment slower, well inside the
-- ledger's own 6-second lock timeout, and none is refused. Not
-- "concurrently": that can't run inside the migration's transaction, and a
-- build that fails would leave a broken index behind. The migration itself
-- waits at most 3 seconds for the lock; then it fails with 55P03, nothing is
-- kept and it can be run again.
--
-- No existing function is re-created. Written once for Supabase and Neon.
-- Deploy order: none. Nothing reads this before merge 2.

-- 1. lock_timeout and the lock ----------------------------------------------------------------
do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.payments in share mode;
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
      ('platform_private.apply_order_credit(uuid,uuid)',
        '61ab839f5badaffe78f7dbbef3bab0d2'),
      ('platform_private.cash_business_date(timestamp with time zone,text)',
        'e43ab8dcac93e275ced6a62ffd554f9b'),
      ('platform_private.cash_location(uuid,uuid)',
        '7462187fb940958a2b381c7636cc2780'),
      ('platform_private.cash_moves(uuid,uuid,boolean,timestamp with time zone)',
        '5bf3ce64c2df4a7e6397dc2285414a90'),
      ('platform_private.deposit_left(uuid)',
        '157904273097cc40ffd4df7618d780cc'),
      ('platform_private.keep_written_off_credit(uuid,uuid)',
        '4e29def432e9e73c4f3ab6a4f9937574'),
      ('platform_private.order_money_core(uuid,uuid)',
        '0ecbc2877ddbd4efe769620715fe7cde'),
      ('platform_private.payment_money(uuid,uuid)',
        '6353156d2baa5a4fbce479edc6541e6b'),
      ('platform_private.payment_vat(jsonb)',
        'f5121d0648b675203ba7d34d11c9ec40'),
      ('platform_private.record_chargeback(uuid,jsonb)',
        'de3d61945fb65fc639883e185c82fe53'),
      ('platform_private.record_deposit(uuid,jsonb,boolean)',
        '4339c41333ff8bf8892b6782cc48f0d8'),
      ('platform_private.record_payment(uuid,jsonb,boolean,uuid)',
        'd389f061162bc59803ccc54fb224e138'),
      ('platform_private.record_refund(uuid,jsonb,boolean)',
        '626e9e4e4035a527bce6a3f3f8e252c0'),
      ('platform_private.record_reversal(uuid,jsonb)',
        'a8237eaa55cc659ab2ba7daa7841e23b'),
      ('platform_private.write_off_credit(uuid,uuid,text,boolean)',
        '267b78191f58520149d94be29ed2fa68')
    ) as t(name, md5)
  loop
    v_md5 := null;
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.md5 then
      raise exception '% is not the body its latest migration left (md5 %, expected %): check sales_moves()',
        v.name, coalesce(v_md5, 'none: it is missing'), v.md5;
    end if;
  end loop;
end;
$guard$;

-- 3. Who may read the reports -----------------------------------------------------------------
-- Owners and managers only (Mark, 23 Dec 2026). The one list.
create function platform_private.report_roles()
returns platform.platform_role[]
language sql
stable
security definer
set search_path = ''
as $function$
  select '{owner,manager}'::platform.platform_role[];
$function$;

revoke all on function platform_private.report_roles()
  from public, anon, authenticated, service_role;

-- 4. The ledger by time -----------------------------------------------------------------------
-- The id last, for the list's cursor (part two): time, then id.
create index payments_received_idx on platform.payments (tenant_id, received_at, id);

-- 5. What each ledger row counts for (MONEY) --------------------------------------------------

-- A row the rule does not name stops the report. A figure without it would
-- be wrong and would look right.
create function platform_private.sales_unknown(p_what text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  raise exception 'sales_move_unknown' using errcode = 'P0001',
    detail = format('sales_moves() has no rule for: %s', coalesce(p_what, 'nothing'));
end;
$function$;

revoke all on function platform_private.sales_unknown(text)
  from public, anon, authenticated, service_role;

-- One row per ledger row that counts, for the calendar days p_from to p_to
-- (both included) at p_location_id, or everywhere when that is null.
--
-- line          what the row is, one word per kind of move (below).
-- sales, deposits, credit_kept, tax_withheld
--               the row's amount, with its sign, in the column it counts in,
--               and 0 in the others. Never added across columns.
-- vat           the row's own stored VAT, with the sign of its sales. 0 on a
--               row that does not count in sales: a write-off that names a
--               payment stores VAT too, and it is never taken off.
-- day           the calendar date of received_at where the order belongs:
--               the cash close's own day and place (cash_business_date(),
--               cash_location()). With every location asked for, each row
--               still has the date of its own.
-- method        the ledger's own; empty on a deposit's capture, a chargeback,
--               a reversal, a write-off.
-- entered_at    when the row was written, which may be days after `at`.
--
-- Rows that count nowhere are not returned: credit_applied (money counted
-- when it was paid), a card hold, its release, and what is captured from it
-- (the payment beside the capture is the sale).
--
-- A kind of row, or a reversal of a row, that is not named here raises
-- sales_move_unknown, and so does an order with no location: it has no day.
create function platform_private.sales_moves(
  p_tenant_id uuid,
  p_from date,
  p_to date,
  p_location_id uuid
)
returns table (
  payment_id uuid, order_id uuid, day date, location_id uuid,
  at timestamp with time zone, entered_at timestamp with time zone,
  line text, method text,
  sales bigint, deposits bigint, credit_kept bigint, tax_withheld bigint, vat bigint,
  who uuid
)
language sql
stable
security definer
set search_path = ''
as $function$
  with ledger as materialized (
    -- A coarse range on the time, for the index: a calendar day lies within
    -- a day and a half of the same day in UTC. The date itself is below.
    -- vat is the row's stored VAT as it stands; whether it counts is below.
    -- Nearly every row has one rate: its VAT is read where it stands, which is
    -- the sum of one. Several, none or no list at all go through the sum.
    select p.id, p.order_id, p.kind, p.method, p.amount, p.received_at, p.created_at,
      p.recorded_by, p.reverses_payment_id, p.deposit_source_id, p.capture_id,
      case when jsonb_array_length(p.rate_groups) = 1
        then coalesce((p.rate_groups -> 0 ->> 'vat')::bigint, 0)
        else coalesce((
          select sum((g.value ->> 'vat')::bigint)
          from jsonb_array_elements(p.rate_groups) g(value)
        ), 0)::bigint
      end as vat
    from platform.payments p
    where p.tenant_id = p_tenant_id
      and p.received_at >= (p_from - 2)::timestamp at time zone 'UTC'
      and p.received_at < (p_to + 3)::timestamp at time zone 'UTC'
  ),
  orders as materialized (
    select distinct m.order_id from ledger m
  ),
  -- Where each order belongs, as cash_location() says it, for all of them at
  -- once: the first rental's location, else the shop's default.
  first_rentals as materialized (
    select distinct on (n.order_id) n.order_id, n.location_id
    from platform.rentals n
    where n.tenant_id = p_tenant_id
      and n.order_id in (select o.order_id from orders o)
    order by n.order_id, n.position, n.id
  ),
  places as materialized (
    select o.order_id, l.id as location_id,
      coalesce(l.timezone, platform_private.sales_unknown('an order with no location'))
        as timezone
    from orders o
    left join first_rentals f on f.order_id = o.order_id
    left join platform.locations l
      on l.tenant_id = p_tenant_id
      and l.id = coalesce(f.location_id,
        (select d.id from platform.locations d
         where d.tenant_id = p_tenant_id and d.is_default limit 1))
  ),
  -- The rows asked for and no other. Both "offset 0" stay: Postgres never
  -- moves a condition or a column across one. The place and the days are
  -- judged between them and not later: a row that no rule names, on another
  -- day or at another place, then never reaches sales_unknown(), whatever
  -- plan Postgres picks. (Not "materialized", which does the same and writes
  -- a year's rows to disk on the way.)
  days as (
    select x.*,
      -- The kind of the row this one is about: what a reversal undoes, what a
      -- capture draws on, and for a kept deposit's payment what its capture
      -- drew on. Looked up only for those three, which are few.
      case
        when x.kind in ('reversal', 'deposit_capture') then (
          select a.kind
          from platform.payments a
          where a.tenant_id = p_tenant_id
            and a.id = case x.kind
              when 'reversal' then x.reverses_payment_id
              else x.deposit_source_id
            end)
        when x.kind = 'payment' and x.capture_id is not null then (
          select a.kind
          from platform.payments c
          join platform.payments a on a.tenant_id = p_tenant_id and a.id = c.deposit_source_id
          where c.tenant_id = p_tenant_id and c.id = x.capture_id)
      end as about
    from (
      -- cash_business_date()'s one expression, written here and not called: a
      -- function with settings of its own is called once per row, and with it a
      -- year's summary missed its 500 ms. sales-parity.test.ts compares the
      -- two. Worked out once per row, for the condition and the answer.
      select m.*, w.location_id, (m.received_at at time zone w.timezone)::date as day
      from ledger m
      join places w on w.order_id = m.order_id
      where (p_location_id is null or w.location_id = p_location_id)
      offset 0
    ) x
    where x.day between p_from and p_to
    offset 0
  ),
  named as (
    select d.*,
      case d.kind
        when 'payment' then
          case
            when d.capture_id is null then 'payment'
            when d.about = 'deposit_in' then 'kept_from_deposit'
            when d.about = 'deposit_hold' then 'kept_from_hold'
            else platform_private.sales_unknown(
              'a payment kept from ' || coalesce(d.about, 'nothing'))
          end
        when 'refund' then 'refund'
        when 'chargeback' then 'chargeback'
        when 'withholding' then 'tax_withheld'
        when 'credit_write_off' then 'credit_written_off'
        when 'deposit_in' then 'deposit_taken'
        when 'deposit_out' then 'deposit_given_back'
        when 'deposit_capture' then
          case d.about
            when 'deposit_in' then 'deposit_kept'
            when 'deposit_hold' then 'nothing'
            else platform_private.sales_unknown(
              'a capture from ' || coalesce(d.about, 'nothing'))
          end
        when 'reversal' then
          case d.about
            when 'refund' then 'refund_returned'
            when 'chargeback' then 'chargeback_returned'
            when 'deposit_out' then 'deposit_returned'
            when 'credit_write_off' then 'write_off_reversed'
            else platform_private.sales_unknown(
              'a reversal of ' || coalesce(d.about, 'nothing'))
          end
        when 'credit_applied' then 'nothing'
        when 'deposit_hold' then 'nothing'
        when 'deposit_release' then 'nothing'
        else platform_private.sales_unknown('the kind ' || d.kind)
      end as line
    from days d
  )
  select n.id, n.order_id, n.day, n.location_id, n.received_at, n.created_at, n.line, n.method,
    n.amount * r.sales, n.amount * r.deposits, n.amount * r.credit_kept,
    n.amount * r.tax_withheld,
    n.vat * r.sales, n.recorded_by
  from named n
  -- The plan's table, "What each ledger row adds to". A line is in one
  -- column. 'nothing' is not here, so those rows go.
  join (values
    ('payment',             1,  0,  0, 0),
    ('kept_from_deposit',   1,  0,  0, 0),
    ('kept_from_hold',      1,  0,  0, 0),
    ('refund',             -1,  0,  0, 0),
    ('chargeback',         -1,  0,  0, 0),
    ('refund_returned',     1,  0,  0, 0),
    ('chargeback_returned', 1,  0,  0, 0),
    ('deposit_taken',       0,  1,  0, 0),
    ('deposit_given_back',  0, -1,  0, 0),
    ('deposit_returned',    0,  1,  0, 0),
    ('deposit_kept',        0, -1,  0, 0),
    ('credit_written_off',  0,  0,  1, 0),
    ('write_off_reversed',  0,  0, -1, 0),
    ('tax_withheld',        0,  0,  0, 1)
  ) as r(line, sales, deposits, credit_kept, tax_withheld) on r.line = n.line;
$function$;

revoke all on function platform_private.sales_moves(uuid, date, date, uuid)
  from public, anon, authenticated, service_role;

-- 6. The Sales page's figures (MONEY) ---------------------------------------------------------
-- Adds up sales_moves(); decides no sign and no period.
--
-- p_filters:
--   "from", "to", "compare_from", "compare_to"
--                 the period and what it is compared with, as "2026-12-31",
--                 all four required, both ends included, each period at most
--                 366 days. Which days to compare with is the caller's to
--                 say: nothing here works it out.
--   "location_id"  one place; "recorded_by" one person's rows;
--   "method"       only rows the ledger gave that method. A capture, a
--                  chargeback, a reversal and a write-off have none, so they
--                  are left out under any method.
-- Any other key, or a value of another shape, raises invalid_request.
--
-- Answers { ok: false, reason }: not_allowed (not an owner or a manager of
-- the shop), not_found (the location is not the shop's); or
--   currency, filters (as used), filtered (whether any of the three is set)
--   totals, compare  each period: from, to, rows, sales, vat (in the sales),
--                    before_vat, orders_paid, deposits, credit_kept,
--                    tax_withheld. rows counts every row, those that are no
--                    sale too: the rows the list shows.
--   change           the sales less the sales compared with
-- and for the period itself:
--   by_method        payments and refunds, by how the money moved
--   kept             what was kept from deposits, and from card holds
--   bank             taken back by the bank, and returned by it
--                    (by_method's net, kept and bank's net add up to sales)
--   deposits         taken, given back, returned by the bank, kept; and by
--                    method what was taken and given back
--   by_day, by_month the days and months that have a row
create function platform.sales_summary(p_tenant_id uuid, p_filters jsonb)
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
  v_currency text;
  v_answer jsonb;
begin
  if p_tenant_id is null or p_filters is null or jsonb_typeof(p_filters) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if not platform_private.has_role(p_tenant_id, platform_private.report_roles()) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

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

  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
  if v_location_id is not null and not exists (
    select 1 from platform.locations l where l.tenant_id = p_tenant_id and l.id = v_location_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  with moves as materialized (
    select p.period, m.order_id, m.day, m.line, m.method, m.sales, m.deposits, m.credit_kept,
      m.tax_withheld, m.vat
    from (values (1, v_dates[1], v_dates[2]), (2, v_dates[3], v_dates[4])) p(period, first, last)
    cross join lateral platform_private.sales_moves(
      p_tenant_id, p.first, p.last, v_location_id) m
    where (v_method is null or m.method = v_method)
      and (v_recorded_by is null or m.who = v_recorded_by)
  ),
  -- Few rows from here on: one per period, day, line and method.
  parts as materialized (
    select m.period, m.day, m.line, m.method, count(*) as n, sum(m.sales) as sales,
      sum(m.deposits) as deposits, sum(m.credit_kept) as credit_kept,
      sum(m.tax_withheld) as tax_withheld, sum(m.vat) as vat
    from moves m
    group by m.period, m.day, m.line, m.method
  ),
  paid as (
    select m.period, count(distinct m.order_id) as orders
    from moves m
    where m.line in ('payment', 'kept_from_deposit', 'kept_from_hold')
    group by m.period
  ),
  totals as (
    select w.period, coalesce(sum(p.sales), 0) as sales,
      jsonb_build_object(
        'from', v_dates[2 * w.period - 1], 'to', v_dates[2 * w.period],
        'rows', coalesce(sum(p.n), 0), 'sales', coalesce(sum(p.sales), 0),
        'vat', coalesce(sum(p.vat), 0),
        'before_vat', coalesce(sum(p.sales), 0) - coalesce(sum(p.vat), 0),
        'orders_paid', coalesce((select o.orders from paid o where o.period = w.period), 0),
        'deposits', coalesce(sum(p.deposits), 0),
        'credit_kept', coalesce(sum(p.credit_kept), 0),
        'tax_withheld', coalesce(sum(p.tax_withheld), 0)) as figures
    from (values (1), (2)) w(period)
    left join parts p on p.period = w.period
    group by w.period
  ),
  -- The period itself, by line and method.
  lines as (
    select p.line, p.method, sum(p.sales) as sales, sum(p.deposits) as deposits
    from parts p
    where p.period = 1
    group by p.line, p.method
  )
  select jsonb_build_object(
    'ok', true,
    'currency', v_currency,
    'filters', jsonb_build_object(
      'location_id', v_location_id, 'method', v_method, 'recorded_by', v_recorded_by),
    'filtered', num_nonnulls(v_location_id, v_method, v_recorded_by) > 0,
    'totals', (select t.figures from totals t where t.period = 1),
    'compare', (select t.figures from totals t where t.period = 2),
    'change', (select sum(case t.period when 1 then t.sales else -t.sales end) from totals t),
    'by_method', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'method', b.method, 'received', b.received, 'refunded', b.refunded, 'net', b.net)
          order by b.method), '[]')
      from (
        select l.method, coalesce(sum(l.sales) filter (where l.line = 'payment'), 0) as received,
          coalesce(-sum(l.sales) filter (where l.line = 'refund'), 0) as refunded,
          sum(l.sales) as net
        from lines l
        where l.line in ('payment', 'refund')
        group by l.method
      ) b),
    'kept', (
      select jsonb_build_object(
        'from_deposits', coalesce(sum(l.sales) filter (where l.line = 'kept_from_deposit'), 0),
        'from_holds', coalesce(sum(l.sales) filter (where l.line = 'kept_from_hold'), 0))
      from lines l),
    'bank', (
      select jsonb_build_object(
        'taken_back', coalesce(-sum(l.sales) filter (where l.line = 'chargeback'), 0),
        'returned', coalesce(sum(l.sales) filter (where l.line <> 'chargeback'), 0),
        'net', coalesce(sum(l.sales), 0))
      from lines l
      where l.line in ('chargeback', 'chargeback_returned', 'refund_returned')),
    'deposits', (
      select jsonb_build_object(
        'taken', coalesce(sum(l.deposits) filter (where l.line = 'deposit_taken'), 0),
        'given_back', coalesce(-sum(l.deposits) filter (where l.line = 'deposit_given_back'), 0),
        'returned', coalesce(sum(l.deposits) filter (where l.line = 'deposit_returned'), 0),
        'kept', coalesce(-sum(l.deposits) filter (where l.line = 'deposit_kept'), 0),
        'by_method', (
          select coalesce(jsonb_agg(jsonb_build_object(
              'method', b.method, 'taken', b.taken, 'given_back', b.given_back)
              order by b.method), '[]')
          from (
            select x.method,
              coalesce(sum(x.deposits) filter (where x.line = 'deposit_taken'), 0) as taken,
              coalesce(-sum(x.deposits) filter (where x.line = 'deposit_given_back'), 0)
                as given_back
            from lines x
            where x.line in ('deposit_taken', 'deposit_given_back')
            group by x.method
          ) b))
      from lines l),
    'by_day', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'day', b.day, 'rows', b.n, 'sales', b.sales, 'vat', b.vat) order by b.day), '[]')
      from (
        select p.day, sum(p.n) as n, sum(p.sales) as sales, sum(p.vat) as vat
        from parts p where p.period = 1 group by p.day
      ) b),
    'by_month', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'month', b.month, 'rows', b.n, 'sales', b.sales, 'vat', b.vat) order by b.month), '[]')
      from (
        select to_char(p.day, 'YYYY-MM') as month, sum(p.n) as n, sum(p.sales) as sales,
          sum(p.vat) as vat
        from parts p where p.period = 1 group by 1
      ) b))
  into v_answer;
  return v_answer;
end;
$function$;

revoke all on function platform.sales_summary(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.sales_summary(uuid, jsonb) to authenticated;

comment on function platform.sales_summary(uuid, jsonb) is
  'A shop''s sales for a period and for the one it is compared with: totals, by method, by day and month, deposits beside them. Owners and managers. Reads only.';

-- 7. The end check ----------------------------------------------------------------------------
-- Each a definer, stable, exactly search_path "", an ACL, and exactly these
-- roles may call it (besides its owner): no PUBLIC, no anon, nobody else.
do $check$
declare
  v record;
  v_oid oid;
begin
  for v in
    select * from (values
      ('platform_private.report_roles()', array[]::text[]),
      ('platform_private.sales_unknown(text)', array[]::text[]),
      ('platform_private.sales_moves(uuid,date,date,uuid)', array[]::text[]),
      ('platform.sales_summary(uuid,jsonb)', array['authenticated'])
    ) as t(name, grantees)
  loop
    v_oid := to_regprocedure(v.name);
    if v_oid is null or not exists (
      select from pg_proc p
      where p.oid = v_oid
        and p.prosecdef
        and p.provolatile = 's'
        and p.proconfig is not distinct from array['search_path=""']
        and p.proacl is not null
        and array(
          select case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end
          from aclexplode(p.proacl) a
          where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner
          order by 1) = v.grantees
    ) then
      raise exception 'sales-moves: %: not a definer, not stable, not pinned, or not callable by exactly its owner and %',
        v.name, v.grantees;
    end if;
  end loop;
  if to_regclass('platform.payments_received_idx') is null then
    raise exception 'sales-moves: payments_received_idx is missing';
  end if;
end
$check$;
