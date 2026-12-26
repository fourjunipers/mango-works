-- THE INVOICE AND THE ORDER SUMMARY (documents-and-emails.md, part 2.4). MONEY: reads only.
--
-- An invoice is a bill for money that is still owed on an order: what the
-- order costs, what is paid, what is open and until when, and the deposit
-- apart. It is no tax paper. It writes nothing in the ledger, no report
-- reads it, and nothing is due because of it: what is owed is the order's
-- own (platform_private.order_money_core()), today as before.
--
-- It is kept in platform.documents as the kind 'INV', which stood ready
-- there (20270101003220): its series, its guard (never changed; its personal
-- details erased once) and its place in the customer's delete
-- (customers_erase_papers(), 20270101003650). No table changes.
--
-- THE RULES
--   * Its total is what is open less the credit on the order. Nothing open:
--     no invoice. A deposit is no sale: it stands apart, is in no total, and
--     alone makes no invoice.
--   * One line for each charge that is not voided, named as every paper names
--     it (paper_charge()), with its whole amount; a credit is below 0. They
--     add up to what the order costs, and that less what is paid is what is
--     due: checked here, else there is no invoice (paper_sum_mismatch).
--   * Never changed. The order says whether its newest invoice still fits
--     (order_invoices()), and a new one can be made. An older one is
--     "replaced" by being older: nothing is written on it.
--   * Pressed twice, or by two people at once: the order's row makes them take
--     turns, and an invoice that would say the same as the newest one is that
--     one again (repeat: true). No number is taken.
--   * Due by: the day the oldest charge still open was due, at the order's
--     place. A charge with no due day was due when it was made.
--   * The papers it lists are the live tax invoices, receipts, credit notes
--     and refund receipts, the last two below 0. No deposit slip.
--   * A footer that names a receipt or a tax invoice is left out: nothing on
--     a bill may read as one.
--   * Also for a customer who withholds tax, who gets no other paper: a bill
--     is what such a company pays on. So "withholds tax" may still be set on
--     an order whose only papers are invoices: order_buyer() and
--     save_order_buyer() are written again, each with that one condition more.
--   * Not for a draft or a request, a hold that ran out, an order of Moto
--     Mangos, an order with nobody to make it out to, or while papers are off.
--
-- THE ORDER SUMMARY is the same content with no number, no due day and
-- nothing stored: platform.order_summary() works it out when it is asked.
--
-- Locks (root CLAUDE.md, the invoice): issue_invoice() takes the order's row
-- `for no key update` first, with nothing in hand; its customer's `for key
-- share`, then read again, so that a delete comes wholly before or after; the
-- shop's `for key share`; the one counter, through papers_take_numbers()
-- (class 3.11); then it inserts the paper. The 6-second lock timeout; a
-- caller answers `try_again` for 55P03, 57014 and 40P01. The rest are reads.


-- 1. The guard: the bodies this was written against ----------------------------------------------
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in select * from (values
    -- Written again here.
    ('platform.order_buyer(uuid,uuid)', 'b0636b90775340de2f87d0016fcbe22b'),
    ('platform.save_order_buyer(uuid,uuid,jsonb)', '4689aa3f2cf1b1b6339690c146e550b9'),
    -- Not written again: the bill's figures, names, number and erasing are theirs.
    ('platform_private.order_money_core(uuid,uuid)', '8d4d853d5fe078283545f6cdaab02202'),
    ('platform_private.order_charge_money(uuid,uuid)', '8226ea26e769f8edaf72020a1ac72277'),
    ('platform_private.charge_parts(uuid)', 'cc80ec752abd779dcd9b187c88285c7d'),
    ('platform_private.paper_charge(uuid,uuid,text,text)', '2479f1a27c2e281501c467bbff679dcc'),
    ('platform_private.paper_buyer(uuid,uuid)', '723d5372b8bf48f2be637b1b6f243272'),
    ('platform_private.papers_take_numbers(uuid,jsonb)', '5de698bede0744f0953ca35b66eeefec'),
    ('platform_private.documents_guard()', 'fbcfaa17b72d7348d90f12b6ec7c04ee'),
    ('platform_private.customers_erase_papers()', '88bcee6fd667a74bb7b4f57c22013fd2')) f(name, body)
  loop
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.body then
      raise exception 'invoice: % is not the newest body (md5 %)', v.name, v_md5;
    end if;
  end loop;
  if to_regprocedure('platform.issue_invoice(uuid,uuid)') is not null then
    raise exception 'invoice: platform.issue_invoice() is there already';
  end if;
end;
$guard$;

create temporary table invoice_before on commit drop as
select p.oid, p.prosecdef, p.provolatile, p.proowner, p.proacl::text as acl, p.proconfig
from pg_proc p
where p.oid = any (array[
  to_regprocedure('platform.order_buyer(uuid,uuid)'),
  to_regprocedure('platform.save_order_buyer(uuid,uuid,jsonb)')]);

-- 2. "Withholds tax" beside an invoice -----------------------------------------------------------
-- As 20270101003650 wrote it, but an invoice is no paper that stops it.
create or replace function platform.order_buyer(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_role text := platform_private.read_role(p_tenant_id);
  v_customer_id uuid;
  v_row platform.order_buyers%rowtype;
begin
  if v_role is null or (v_role <> 'service_role'
    and v_role <> all (platform_private.paper_roles('read')::text[]))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  select o.customer_id into v_customer_id from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  select * into v_row from platform.order_buyers b
  where b.tenant_id = p_tenant_id and b.order_id = p_order_id;
  return jsonb_build_object(
    'ok', true,
    'customer_id', v_customer_id,
    'saved', case when coalesce(v_row.name, v_row.address, v_row.tax_id, v_row.branch) is not null
      then jsonb_build_object(
        'name', v_row.name, 'address', v_row.address, 'tax_id', v_row.tax_id,
        'branch', v_row.branch) end,
    'withholds_tax', coalesce(v_row.withholds_tax, false),
    'may_withhold', not platform_private.order_took_money(p_tenant_id, p_order_id)
      and not exists (
        select 1 from platform.documents d
        where d.tenant_id = p_tenant_id and d.order_id = p_order_id and d.kind <> 'INV'),
    'may_stop_withholding', not platform_private.order_took_money(p_tenant_id, p_order_id),
    'paper_to', platform_private.paper_buyer(p_tenant_id, p_order_id));
end;
$function$;

-- As 20270101003650 wrote it, with the same one condition more.
create or replace function platform.save_order_buyer(p_tenant_id uuid, p_order_id uuid, p_buyer jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  c_texts constant text[] := array['name', 'address', 'tax_id', 'branch'];
  v_me uuid := (select platform_private.app_uid());
  v_key text;
  v_sent uuid;
  v_customer_id uuid;
  v_deleted timestamptz;
  v_old platform.order_buyers%rowtype;
  v_new platform.order_buyers%rowtype;
  v_text text;
  v_signs text;
begin
  if p_tenant_id is null or p_order_id is null or p_buyer is null
    or jsonb_typeof(p_buyer) <> 'object' or not p_buyer ? 'customer_id'
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_buyer) loop
    if v_key <> all (c_texts || array['customer_id', 'withholds_tax'])
      or (v_key = any (c_texts) and jsonb_typeof(p_buyer -> v_key) not in ('string', 'null'))
      or (v_key = 'withholds_tax' and jsonb_typeof(p_buyer -> v_key) <> 'boolean')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_sent := platform_private.json_uuid(p_buyer, 'customer_id', 'invalid_request');
  if char_length(p_buyer ->> 'name') > 200 or char_length(p_buyer ->> 'address') > 500
    or char_length(p_buyer ->> 'tax_id') > 40 or char_length(p_buyer ->> 'branch') > 60
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_me is null
    or not platform_private.has_role(p_tenant_id, platform_private.paper_roles('save_buyer'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  perform 1 from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = p_order_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  select o.customer_id into v_customer_id from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = p_order_id;
  if v_customer_id is distinct from v_sent then
    return jsonb_build_object('ok', false, 'reason', 'customer_changed');
  end if;
  if v_customer_id is not null then
    perform 1 from platform.customers c
    where c.tenant_id = p_tenant_id and c.id = v_customer_id
    for key share;
    -- Read again, in a new statement: a delete may have been waited for.
    select c.anonymised_at into v_deleted from platform.customers c
    where c.tenant_id = p_tenant_id and c.id = v_customer_id;
    if v_deleted is not null then
      return jsonb_build_object('ok', false, 'reason', 'customer_anonymised');
    end if;
  end if;

  select * into v_old from platform.order_buyers b
  where b.tenant_id = p_tenant_id and b.order_id = p_order_id;
  v_new := v_old;
  v_new.withholds_tax := coalesce(
    (p_buyer -> 'withholds_tax')::boolean, v_old.withholds_tax, false);
  -- A text loses the white space around it, a name and a tax ID also the
  -- line ends in it; a blank one is none.
  foreach v_key in array c_texts loop
    if p_buyer ? v_key then
      v_text := btrim(p_buyer ->> v_key, E' \t\r\n');
      if v_key <> 'address' then
        v_text := regexp_replace(v_text, '[ \t\r\n]+', ' ', 'g');
      end if;
      if platform_private.paper_text_problem(v_text, 600) = 'empty' then
        v_text := null;
      end if;
      v_new := jsonb_populate_record(v_new, jsonb_build_object(v_key, v_text));
    end if;
  end loop;

  foreach v_key in array array['name', 'address'] loop
    if platform_private.paper_text_problem(to_jsonb(v_new) ->> v_key, 600) is not null then
      return jsonb_build_object('ok', false, 'reason', 'unprintable', 'field', v_key);
    end if;
  end loop;
  if v_new.name is null and coalesce(v_new.address, v_new.tax_id, v_new.branch) is not null then
    return jsonb_build_object('ok', false, 'reason', 'name_missing');
  end if;
  if v_new.tax_id is not null then
    v_signs := regexp_replace(v_new.tax_id, '[ ./-]', '', 'g');
    if v_signs !~ '^[A-Za-z0-9]{5,20}$' then
      return jsonb_build_object('ok', false, 'reason', 'tax_id_unfit');
    end if;
    if v_signs ~ '^[0-9]+$' and exists (
      select 1 from platform.tenants t where t.id = p_tenant_id and t.country = 'TH')
    then
      if char_length(v_signs) <> 13 then
        return jsonb_build_object('ok', false, 'reason', 'tax_id_unfit');
      end if;
      v_new.tax_id := v_signs;
    end if;
  end if;
  if v_new.branch <> 'head_office' and v_new.branch !~ '^[0-9]{5}$' then
    return jsonb_build_object('ok', false, 'reason', 'branch_unfit');
  end if;
  if v_new.withholds_tax and not coalesce(v_old.withholds_tax, false) and exists (
    select 1 from platform.documents d
    where d.tenant_id = p_tenant_id and d.order_id = p_order_id and d.kind <> 'INV')
  then
    return jsonb_build_object('ok', false, 'reason', 'has_papers');
  end if;
  if v_new.withholds_tax <> coalesce(v_old.withholds_tax, false)
    and platform_private.order_took_money(p_tenant_id, p_order_id)
  then
    return jsonb_build_object('ok', false, 'reason', 'money_taken');
  end if;

  if v_new.name is null and not v_new.withholds_tax then
    delete from platform.order_buyers b
    where b.tenant_id = p_tenant_id and b.order_id = p_order_id;
  else
    insert into platform.order_buyers as b (
      tenant_id, order_id, customer_id, name, address, tax_id, branch, withholds_tax, updated_by)
    values (
      p_tenant_id, p_order_id, v_customer_id, v_new.name, v_new.address, v_new.tax_id,
      v_new.branch, v_new.withholds_tax, v_me)
    on conflict (tenant_id, order_id) do update
    set customer_id = excluded.customer_id, name = excluded.name, address = excluded.address,
      tax_id = excluded.tax_id, branch = excluded.branch,
      withholds_tax = excluded.withholds_tax, updated_by = excluded.updated_by,
      updated_at = clock_timestamp();
  end if;
  return jsonb_build_object(
    'ok', true, 'withholds_tax', v_new.withholds_tax,
    'paper_to', platform_private.paper_buyer(p_tenant_id, p_order_id));
end;
$function$;

-- 3. What a bill holds ---------------------------------------------------------------------------
-- The frozen content (PaperContent of apps/platform/lib/papers/content.ts) of
-- an order's invoice or summary, as the order is now. Seller, buyer and lines
-- are written as paper_content() writes them: change the two together.
-- Raises when it can't be made: the names of paper_content()'s refusals.
create function platform_private.bill_content(
  p_tenant_id uuid,
  p_order_id uuid,
  p_summary boolean
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  -- The most a bill may be: below the drawing's own limits (content.ts).
  c_lines constant integer := 200;
  c_papers constant integer := 200;
  c_letters constant integer := 60000;
  c_money constant bigint := 999999999999;
  v_set platform.document_settings%rowtype;
  v_number bigint;
  v_shop record;
  v_zone text;
  v_place text;
  v_language text;
  v_money jsonb;
  v_buyer jsonb;
  v_footer text;
  v_sums record;
  v_groups jsonb;
  v_papers jsonb;
  v_net bigint;
  v_held bigint;
  v_due bigint;
begin
  select * into strict v_set from platform.document_settings s
  where s.tenant_id = p_tenant_id;
  select o.number into strict v_number from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = p_order_id;
  if v_number is null or v_number < 1 then
    raise exception 'paper_sum_mismatch' using errcode = 'P0001';
  end if;
  select t.name, t.locale,
    coalesce((
      select ps.tax_inclusive from platform.pricing_settings ps
      where ps.tenant_id = t.id), true) as inclusive
  into strict v_shop
  from platform.tenants t where t.id = p_tenant_id;
  v_language := case when v_shop.locale like 'th%' then 'th' else 'en' end;
  select l.timezone, l.name into v_zone, v_place from platform.locations l
  where l.tenant_id = p_tenant_id
    and l.id = platform_private.cash_location(p_tenant_id, p_order_id);
  if v_zone is null then
    raise exception 'paper_no_place' using errcode = 'P0001';
  end if;

  v_money := platform_private.order_money_core(p_tenant_id, p_order_id);
  -- What is owed; below 0: credit.
  v_net := (v_money ->> 'open')::bigint - (v_money ->> 'credit')::bigint;

  -- The charges, each with its rates. A free one has none, and says so.
  select coalesce(jsonb_agg(
      jsonb_build_object(
        'kind', 'charge',
        'charge', k.says -> 'charge', 'title', k.says -> 'title', 'plate', k.says -> 'plate',
        'starts', k.says -> 'starts', 'ends', k.says -> 'ends',
        'quantity', k.says -> 'quantity', 'list_price', null, 'discount', null,
        'amount', c.total,
        'rates', coalesce(r.rates, jsonb_build_array(null)))
      order by c.seq, c.id), '[]'::jsonb) as lines,
    count(*) as n, coalesce(sum(c.total), 0)::bigint as total,
    coalesce(max(abs(c.total)), 0) as widest,
    coalesce(sum(char_length(k.says ->> 'title')), 0) as letters,
    min(m.due) filter (where m.total > 0 and m.open > 0) as due
  into v_sums
  from platform_private.order_charge_money(p_tenant_id, p_order_id) m
  join platform.order_charges c on c.tenant_id = p_tenant_id and c.id = m.charge_id
  cross join lateral (
    select platform_private.paper_charge(p_tenant_id, c.id, v_language, v_zone) as says
  ) k
  cross join lateral (
    select jsonb_agg(p.rate_bp order by p.rate_bp nulls last) as rates
    from platform_private.charge_parts(c.id) p
    where p.gross <> 0
  ) r
  where m.status <> 'void';

  -- VAT per rate, each charge rounded by itself, as the ledger rounds. Kept in
  -- the content, never printed: a bill works out no VAT.
  select coalesce(jsonb_agg(
      jsonb_build_object('rate_bp', g.rate_bp, 'gross', g.gross, 'net', g.net, 'vat', g.vat)
      order by g.rate_bp nulls last), '[]'::jsonb)
  into v_groups
  from (
    select (f.value ->> 'rate_bp')::integer as rate_bp,
      sum((f.value ->> 'gross')::bigint)::bigint as gross,
      sum((f.value ->> 'net')::bigint)::bigint as net,
      sum((f.value ->> 'vat')::bigint)::bigint as vat
    from platform_private.order_charge_money(p_tenant_id, p_order_id) m
    cross join lateral jsonb_array_elements(platform_private.payment_vat((
      select jsonb_agg(jsonb_build_object('rate_bp', p.rate_bp, 'gross', p.gross))
      from platform_private.charge_parts(m.charge_id) p))) f(value)
    where m.status <> 'void'
    group by 1
  ) g;
  if not v_set.vat_registered and exists (
    select 1 from jsonb_array_elements(v_groups) g(value)
    where (g.value ->> 'rate_bp')::integer > 0)
  then
    raise exception 'paper_vat_unregistered' using errcode = 'P0001';
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
      'number', d.code, 'date', d.doc_date,
      'total', case when d.kind in ('CN', 'RF') then -d.total else d.total end)
      order by d.issued_at, d.created_at, (d.kind in ('CN', 'RF')), d.code), '[]'::jsonb)
  into v_papers
  from platform.documents d
  where d.tenant_id = p_tenant_id and d.order_id = p_order_id
    and d.kind in ('TI', 'RC', 'CN', 'RF') and d.status = 'issued';

  if v_sums.n > c_lines or jsonb_array_length(v_papers) > c_papers
    or jsonb_array_length(v_groups) > 20 or v_sums.letters > c_letters
  then
    raise exception 'paper_too_long' using errcode = 'P0001';
  end if;
  -- What the order costs, less what is paid, is what is owed. The ledger works
  -- out each by itself; a bill whose figures disagree is not made.
  if v_sums.total - (v_money ->> 'paid')::bigint <> v_net
    or (v_money ->> 'paid')::bigint < 0 or v_sums.total < 0
    or greatest(v_sums.total, v_sums.widest, (v_money ->> 'paid')::bigint) > c_money
  then
    raise exception 'paper_sum_mismatch' using errcode = 'P0001';
  end if;

  v_held := (v_money ->> 'deposit_held')::bigint + (v_money ->> 'holds_open')::bigint;
  v_due := (v_money ->> 'deposit_due')::bigint;
  v_buyer := platform_private.paper_buyer(p_tenant_id, p_order_id);
  -- Only a footer our server has measured, and none that names another paper.
  v_footer := case when v_set.footer_measured
      and v_set.footer !~* 'receipt|tax[ \t\n\u00a0-]*invoice|ใบเสร็จ|ใบกำกับ'
    then platform_private.paper_text(v_set.footer, 500, 'paper_text_unprintable') end;

  return jsonb_build_object(
    'language', v_language,
    'seller', jsonb_build_object(
      'legal_name', platform_private.paper_text(v_set.legal_name, 300, 'paper_text_unprintable'),
      'trade_name', case when v_shop.name is distinct from v_set.legal_name
        then platform_private.paper_text(v_shop.name, 300, null) end,
      'address', platform_private.paper_text(v_set.address, 600, 'paper_text_unprintable'),
      'tax_id', platform_private.paper_text(v_set.tax_id, 60, 'paper_text_unprintable'),
      'branch', platform_private.paper_branch(v_set.branch, 'paper_text_unprintable'),
      'phone', null, 'email', null,
      -- No setting holds it yet: until one does, a shop's footer can.
      'how_to_pay', null,
      'footer', v_footer),
    'buyer', jsonb_build_object(
      'name', platform_private.paper_text(v_buyer ->> 'name', 300, 'paper_name_unprintable'),
      'address', platform_private.paper_text(v_buyer ->> 'address', 600, 'paper_name_unprintable'),
      'tax_id', platform_private.paper_text(v_buyer ->> 'tax_id', 60, 'paper_name_unprintable'),
      'branch', platform_private.paper_branch(v_buyer ->> 'branch', 'paper_name_unprintable'),
      'nationality', null, 'passport_encrypted', null),
    'order', jsonb_build_object(
      'number', v_number, 'place', platform_private.paper_text(v_place, 300, null)),
    'lines', v_sums.lines,
    'rate_groups', v_groups,
    'prices_include_vat', v_shop.inclusive,
    'payment', null, 'corrects', null, 'reason', null, 'reason_typed', null,
    'deposit_slip_numbers', null, 'deposit_held_after', null, 'deposit_return', null,
    'bill', jsonb_build_object(
      'order_total', v_sums.total,
      'paid', (v_money ->> 'paid')::bigint,
      'due', greatest(v_net, 0),
      'credit', greatest(-v_net, 0),
      'due_on', case when not p_summary and v_net > 0
        then to_char(v_sums.due at time zone v_zone, 'YYYY-MM-DD') end,
      'papers', v_papers,
      'deposit', case when v_held > 0 or v_due > 0
        then jsonb_build_object('held', v_held, 'due', v_due) end),
    'agreement', null);
end;
$function$;

revoke all on function platform_private.bill_content(uuid, uuid, boolean)
  from public, anon, authenticated, service_role;

-- What an invoice says about its ORDER, to compare it with the order now. Not
-- the shop's own details and language, not a vehicle's model name (a rename
-- is no change of the order), not the papers issued since (what was paid
-- says that), and not the buyer of an invoice whose personal details were
-- erased.
create function platform_private.bill_facts(p_content jsonb, p_erased boolean)
returns jsonb
language sql
immutable
set search_path = ''
as $function$
  select jsonb_build_object(
    'bill', (p_content -> 'bill') - 'papers',
    'rates', p_content -> 'rate_groups',
    'lines', (
      select jsonb_agg(l.value - 'title' order by l.n)
      from jsonb_array_elements(p_content -> 'lines') with ordinality l(value, n)),
    'buyer', case when not p_erased then p_content -> 'buyer' end);
$function$;

revoke all on function platform_private.bill_facts(jsonb, boolean)
  from public, anon, authenticated, service_role;

-- Would a new invoice say word for word what this one says? The papers
-- issued are left out, as above.
create function platform_private.bill_same(p_one jsonb, p_other jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $function$
  select (p_one - 'bill') = (p_other - 'bill')
    and (p_one -> 'bill') - 'papers' = (p_other -> 'bill') - 'papers';
$function$;

revoke all on function platform_private.bill_same(jsonb, jsonb)
  from public, anon, authenticated, service_role;

-- Why an order gets no invoice (or no summary) now; null when it can. The one
-- place for it: the button and the function that makes it ask here.
create function platform_private.bill_refusal(
  p_tenant_id uuid,
  p_order_id uuid,
  p_summary boolean
)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_order record;
  v_money jsonb;
begin
  select o.status, o.channel, o.hold_expires_at, c.anonymised_at into v_order
  from platform.orders o
  left join platform.customers c on c.tenant_id = o.tenant_id and c.id = o.customer_id
  where o.tenant_id = p_tenant_id and o.id = p_order_id;
  if not exists (
    select 1 from platform.document_settings s
    where s.tenant_id = p_tenant_id and s.on_since is not null)
  then
    return 'papers_off';
  end if;
  if v_order.channel = 'marketplace' then
    return 'marketplace';
  end if;
  if v_order.status in ('draft', 'requested') then
    return 'order_draft';
  end if;
  if p_summary then
    -- An order of nothing but credits is no overview either.
    if (
      select coalesce(sum(m.total), 0)
      from platform_private.order_charge_money(p_tenant_id, p_order_id) m
      where m.status <> 'void') <= 0
    then
      return 'nothing_on_it';
    end if;
    return null;
  end if;
  if v_order.status = 'new' and v_order.hold_expires_at <= clock_timestamp() then
    return 'hold_expired';
  end if;
  v_money := platform_private.order_money_core(p_tenant_id, p_order_id);
  if (v_money ->> 'open')::bigint <= (v_money ->> 'credit')::bigint then
    return 'nothing_open';
  end if;
  if v_order.anonymised_at is not null then
    return 'customer_anonymised';
  end if;
  if coalesce(btrim(platform_private.paper_buyer(p_tenant_id, p_order_id) ->> 'name'), '') = ''
  then
    return 'customer_needed';
  end if;
  return null;
end;
$function$;

revoke all on function platform_private.bill_refusal(uuid, uuid, boolean)
  from public, anon, authenticated, service_role;

-- 4. "Make an invoice" ---------------------------------------------------------------------------
-- Owner, manager, staff: who may make a missing paper.
--
-- Answers { ok: true, document_id, code, total, repeat } or { ok: false, reason }:
--   not_allowed, not_found
--   papers_off            the shop has not switched papers on
--   marketplace           an order of Moto Mangos
--   order_draft           a draft or a request
--   hold_expired          its hold ran out
--   nothing_open          nothing is owed (a deposit alone is no debt for a sale)
--   customer_needed       no customer and no name under "Paper to"
--   customer_anonymised   the customer was deleted
--   paper_failed          `why`: what paper_content() would say too
create function platform.issue_invoice(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_me uuid := (select platform_private.app_uid());
  v_role text := platform_private.read_role(p_tenant_id);
  v_order record;
  v_why text;
  v_content jsonb;
  v_last record;
  v_zone text;
  v_now timestamptz;
  v_date date;
  v_year integer;
  v_number bigint;
  v_code text;
  v_id uuid;
begin
  if p_tenant_id is null or p_order_id is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_role is null or (v_role <> 'service_role'
    and v_role <> all (platform_private.paper_roles('make_missing')::text[]))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  perform 1 from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = p_order_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  select o.customer_id, o.currency into v_order from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = p_order_id;
  -- An invoice holds the buyer's address until the customer is deleted: a
  -- delete under way would not see one that is not committed. The statements
  -- after this read what the delete left.
  if v_order.customer_id is not null then
    perform 1 from platform.customers c
    where c.tenant_id = p_tenant_id and c.id = v_order.customer_id
    for key share;
  end if;

  v_why := platform_private.bill_refusal(p_tenant_id, p_order_id, false);
  if v_why is not null then
    return jsonb_build_object('ok', false, 'reason', v_why);
  end if;

  begin
    v_content := platform_private.bill_content(p_tenant_id, p_order_id, false);

    select d.id, d.code, d.total, d.content into v_last
    from platform.documents d
    where d.tenant_id = p_tenant_id and d.order_id = p_order_id and d.kind = 'INV'
    order by d.created_at desc, d.year desc, d.number desc
    limit 1;
    if found and platform_private.bill_same(v_last.content, v_content) then
      return jsonb_build_object('ok', true, 'document_id', v_last.id, 'code', v_last.code,
        'total', v_last.total, 'repeat', true);
    end if;

    perform 1 from platform.tenants t where t.id = p_tenant_id for key share;
    select l.timezone into strict v_zone from platform.locations l
    where l.tenant_id = p_tenant_id
      and l.id = platform_private.cash_location(p_tenant_id, p_order_id);
    -- The day it is made, at the order's place.
    v_now := clock_timestamp();
    v_date := (v_now at time zone v_zone)::date;
    v_year := extract(year from v_date)::integer;
    v_number := (platform_private.papers_take_numbers(p_tenant_id, jsonb_build_array(
      jsonb_build_object('kind', 'INV', 'year', v_year))) ->> ('INV' || v_year))::bigint;
    select (s.letters ->> 'INV') || '-' || v_year::text || '-' || lpad(v_number::text, 5, '0')
    into strict v_code
    from platform.document_settings s where s.tenant_id = p_tenant_id;
    insert into platform.documents (
      tenant_id, order_id, customer_id, payment_id, kind, year, number, code, doc_date,
      issued_at, currency, currency_exponent, total, content, template_version, created_by,
      created_at)
    values (
      p_tenant_id, p_order_id, v_order.customer_id, null, 'INV', v_year, v_number, v_code,
      v_date, v_now, v_order.currency, platform_private.currency_exponent(v_order.currency),
      (v_content -> 'bill' ->> 'due')::bigint, v_content, 1, v_me, v_now)
    returning id into v_id;
  exception
    -- Somebody else is busy with it: the caller says "try again".
    when lock_not_available or deadlock_detected then
      raise;
    when others then
      -- The number is given back with the block.
      return jsonb_build_object('ok', false, 'reason', 'paper_failed',
        'why', case when sqlstate = 'P0001' then sqlerrm else sqlstate end);
  end;
  return jsonb_build_object('ok', true, 'document_id', v_id, 'code', v_code,
    'total', (v_content -> 'bill' ->> 'due')::bigint, 'repeat', false);
end;
$function$;

revoke all on function platform.issue_invoice(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.issue_invoice(uuid, uuid) to authenticated, service_role;

-- 5. The reads -----------------------------------------------------------------------------------
-- An order's invoices, the newest first, each with how it stands:
--   current    the newest, and the order still says the same
--   changed    the newest, and the order was changed since
--   settled    the newest, and nothing is open any more
--   replaced   a newer one was made
-- `why_not`: why no invoice can be made now, by the names of issue_invoice(),
-- or 'same': the newest already says all of it.
create function platform.order_invoices(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_role text := platform_private.read_role(p_tenant_id);
  v_why text;
  v_last record;
  v_money jsonb;
  v_now jsonb;
  v_state text;
begin
  if v_role is null or (v_role <> 'service_role'
    and v_role <> all (platform_private.paper_roles('read')::text[]))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if not exists (
    select 1 from platform.orders o
    where o.tenant_id = p_tenant_id and o.id = p_order_id)
  then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  v_why := platform_private.bill_refusal(p_tenant_id, p_order_id, false);

  select d.id, d.total, d.content, d.erased_at into v_last
  from platform.documents d
  where d.tenant_id = p_tenant_id and d.order_id = p_order_id and d.kind = 'INV'
  order by d.created_at desc, d.year desc, d.number desc
  limit 1;
  if found then
    v_money := platform_private.order_money_core(p_tenant_id, p_order_id);
    if (v_money ->> 'open')::bigint <= (v_money ->> 'credit')::bigint then
      v_state := 'settled';
    else
      begin
        v_now := platform_private.bill_content(p_tenant_id, p_order_id, false);
        v_state := case
          when platform_private.bill_facts(v_last.content, v_last.erased_at is not null)
            = platform_private.bill_facts(v_now, v_last.erased_at is not null)
          then 'current' else 'changed' end;
        if v_why is null and platform_private.bill_same(v_last.content, v_now) then
          v_why := 'same';
        end if;
      exception
        -- No bill can be made of the order as it is: the amount alone says
        -- whether this one still fits.
        when raise_exception then
          v_state := case
            when v_last.total = (v_money ->> 'open')::bigint - (v_money ->> 'credit')::bigint
            then 'current' else 'changed' end;
      end;
    end if;
  end if;

  return jsonb_build_object(
    'ok', true,
    'on', v_why is distinct from 'papers_off',
    'may_make', v_why is null,
    'why_not', v_why,
    'may_summary', platform_private.bill_refusal(p_tenant_id, p_order_id, true) is null,
    'invoices', coalesce((
      select jsonb_agg(jsonb_build_object(
          'document_id', d.id, 'code', d.code, 'date', d.doc_date, 'total', d.total,
          'currency', d.currency, 'first_printed_at', d.first_printed_at,
          'state', case when d.id = v_last.id then v_state else 'replaced' end)
        order by d.created_at desc, d.year desc, d.number desc)
      from platform.documents d
      where d.tenant_id = p_tenant_id and d.order_id = p_order_id and d.kind = 'INV'),
      '[]'::jsonb));
end;
$function$;

revoke all on function platform.order_invoices(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.order_invoices(uuid, uuid) to authenticated, service_role;

-- The order summary: the `Paper` the PDF is drawn from, worked out now. It has
-- no number and is kept nowhere.
-- Refusals: not_allowed, not_found, papers_off, marketplace, order_draft,
-- nothing_on_it, paper_failed (`why`).
create function platform.order_summary(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_role text := platform_private.read_role(p_tenant_id);
  v_why text;
  v_content jsonb;
  v_currency text;
  v_zone text;
begin
  if v_role is null or (v_role <> 'service_role'
    and v_role <> all (platform_private.paper_roles('read')::text[]))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  select o.currency into v_currency from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  v_why := platform_private.bill_refusal(p_tenant_id, p_order_id, true);
  if v_why is not null then
    return jsonb_build_object('ok', false, 'reason', v_why);
  end if;
  begin
    v_content := platform_private.bill_content(p_tenant_id, p_order_id, true);
  exception
    when raise_exception then
      return jsonb_build_object('ok', false, 'reason', 'paper_failed', 'why', sqlerrm);
  end;
  select l.timezone into v_zone from platform.locations l
  where l.tenant_id = p_tenant_id
    and l.id = platform_private.cash_location(p_tenant_id, p_order_id);
  return jsonb_build_object('ok', true, 'paper', jsonb_build_object(
    'kind', 'order_summary',
    'template_version', 1,
    'number', null,
    'date', to_char(now() at time zone v_zone, 'YYYY-MM-DD'),
    'currency', v_currency,
    'currency_exponent', platform_private.currency_exponent(v_currency),
    'total', v_content -> 'bill' -> 'order_total',
    'status', 'issued',
    'replaces', null,
    'content', v_content));
end;
$function$;

revoke all on function platform.order_summary(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.order_summary(uuid, uuid) to authenticated, service_role;

-- 6. The end check -------------------------------------------------------------------------------
do $check$
declare
  v record;
begin
  -- Written again: nothing but the body changed.
  if (
    select count(*) from pg_proc p
    join invoice_before b on b.oid = p.oid
    where p.prosecdef = b.prosecdef and p.provolatile = b.provolatile
      and p.proowner = b.proowner and p.proacl::text is not distinct from b.acl
      and coalesce(array(select unnest(p.proconfig) order by 1), '{}')
        = coalesce(array(select unnest(b.proconfig) order by 1), '{}')
  ) <> 2 then
    raise exception 'invoice: a re-created function is not what it was apart from its body';
  end if;
  for v in
    select * from (values
      ('platform_private.bill_content(uuid,uuid,boolean)', array['search_path=""'], true, 's',
        array[]::text[]),
      ('platform_private.bill_facts(jsonb,boolean)', array['search_path=""'], false, 'i',
        array[]::text[]),
      ('platform_private.bill_same(jsonb,jsonb)', array['search_path=""'], false, 'i',
        array[]::text[]),
      ('platform_private.bill_refusal(uuid,uuid,boolean)', array['search_path=""'], true, 's',
        array[]::text[]),
      ('platform.issue_invoice(uuid,uuid)', array['lock_timeout=6s', 'search_path=""'], true,
        'v', array['authenticated', 'service_role']),
      ('platform.order_invoices(uuid,uuid)', array['search_path=""'], true, 's',
        array['authenticated', 'service_role']),
      ('platform.order_summary(uuid,uuid)', array['search_path=""'], true, 's',
        array['authenticated', 'service_role'])
    ) as t(name, config, definer, volatility, grantees)
  loop
    if not exists (
      select from pg_proc p
      where p.oid = to_regprocedure(v.name)
        and p.prosecdef = v.definer and p.provolatile::text = v.volatility
        and (select array_agg(c order by c) from unnest(p.proconfig) c) = v.config
        and p.proacl is not null
        and coalesce((
          select array_agg(distinct a.grantee::regrole::text order by a.grantee::regrole::text)
          from aclexplode(p.proacl) a
          where a.grantee <> p.proowner), array[]::text[]) = v.grantees)
    then
      raise exception 'invoice: %: missing, not pinned, or executable by someone it should not be',
        v.name;
    end if;
  end loop;
end;
$check$;

