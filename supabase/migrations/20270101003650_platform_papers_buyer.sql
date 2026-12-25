-- Papers, part 1.3 (documents-and-emails.md §5, §8 and its part of §15): the
-- buyer of an order's papers, a paper made again, original and copy, and
-- what "Delete customer" erases.
--
--  1. lock_timeout and the locks this migration takes.
--  2. What this migration expects to find.
--  3. Who may do what: paper_roles(), re-created with four more actions.
--  4. Numbers in one place: papers_take_numbers(), taken out of papers_make(),
--     which is re-created.
--  5. The buyer: customer_became(), clear_order_buyer(), order_buyer(),
--     save_order_buyer().
--  6. Another customer on the order clears the buyer (a trigger on orders).
--  7. reissue_document(): a paper made again.
--  8. mark_printed(): original and copy.
--  9. What a customer's delete erases (a trigger on customers).
-- 10. The vehicles a charge was for: reservation_units, charge_lines(),
--     charge_plates(); paper_charge() re-created.
-- 11. The end check.
--
-- A PAPER MADE AGAIN (MONEY): "The new paper copies the old one's frozen
-- content; only the buyer's details change." No amount, VAT, line or date is
-- worked out again. The old paper keeps its number and is canceled; the new
-- one has the next number of the old one's year and the old date. The credit
-- notes and refund receipts on it are made again in the same step, because
-- they name it by its number. It is refused once the paper's month is over at
-- the order's place, until Korn has answered (Korn 21 and 22).
--
-- Only a tax invoice or a receipt is made again (its notes with it). A
-- deposit's slip is no tax paper, and every return slip names every deposit
-- slip of its order: that one is left as it is.
--
-- THE BUYER'S DETAILS ARE ONE CUSTOMER'S. When the order goes from one
-- customer to another, or to none, they are cleared at the end of that
-- transaction; a merge is no other customer and leaves them. Details saved
-- before the order had a customer become its first customer's. When the
-- customer is deleted they are erased. "Withholds tax" is a fact about the order's money, not
-- about a person: once money was taken it stays through both, because without
-- it the order's payments would be listed as missing a paper, and a wrong tax
-- invoice would be one press away.
--
-- Locks (root CLAUDE.md, the Papers line), always in this order:
--   save_order_buyer()   the order's row, the customer's FOR KEY SHARE, the
--                        buyer's row (its insert, update or delete).
--   reissue_document()   the order's row, the customers' FOR KEY SHARE in id
--                        order (the order's; with a typed reason also the old
--                        paper's), the shop's and the payments' FOR KEY SHARE, the papers'
--                        rows in id order, the counters in the order of their
--                        letters, then the new papers.
--   mark_printed()       the one paper's row (its UPDATE).
--   papers_make()        as before; for a deposit's slip the customer's row
--                        FOR KEY SHARE first.
--   a customer's delete  holds the customer's row FOR UPDATE; then the
--                        buyers' rows in order-id order, then the papers'
--                        rows in id order. Never an order's row.
-- So nothing that holds a buyer's or a paper's row waits for a customer's.
--
-- This migration's own locks: CREATE TRIGGER on platform.orders,
-- platform.customers and platform.unit_blocks, taken up front under a 3-second transaction-local lock
-- timeout, so a wait fails with nothing kept (55P03) and it can be run again.
--
-- Written once for Supabase and Neon: no auth.*, no extension, no role
-- setting. Deploy order: none; nothing calls the new functions before the
-- screens.

-- 1. lock_timeout and the locks -------------------------------------------------------------
do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.orders in share row exclusive mode;
  lock table platform.customers in share row exclusive mode;
  lock table platform.unit_blocks in share row exclusive mode;
end
$$;

-- 2. What this migration expects to find ------------------------------------------------------
-- The three that are re-created, and what the rest relies on: who a paper is
-- made out to, the three changes a paper's guard lets through, the history of
-- ids only, and the delete whose update of the customer starts the erasing.
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in
    select * from (values
      ('platform_private.paper_roles(text)', 'fc8c6ab6d3018e2aded74e1d120439a5'),
      ('platform_private.papers_make(uuid,uuid,uuid[],uuid)', 'bd58c72757680178dab9cac40b86cad1'),
      ('platform_private.paper_charge(uuid,uuid,text,text)', '62d44d60330c373e00ad7e2835de9f43'),
      ('platform_private.paper_buyer(uuid,uuid)', '723d5372b8bf48f2be637b1b6f243272'),
      ('platform_private.documents_guard()', 'fbcfaa17b72d7348d90f12b6ec7c04ee'),
      ('platform_private.documents_audit()', '44f098a1623517c6dfc712a97e136938'),
      ('platform_private.order_buyers_audit()', '40cd0cd8ed8dc6f8250f327324cdb728'),
      -- File storage's body (20270101003620), which stands before this one. It only adds:
      -- the passport number, the customer's files, files_left. Still one update of the customer.
      ('platform.anonymise_customer(uuid,jsonb)', 'b5d7fab071f1a2a772922285a2c756bf')
    ) as t(name, md5)
  loop
    if to_regprocedure(v.name) is null then
      raise exception '% is missing', v.name;
    end if;
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.md5 then
      raise exception '% is not the body its latest migration left (md5 %, expected %)',
        v.name, v_md5, v.md5;
    end if;
  end loop;
end;
$guard$;

-- 3. Who may do what ----------------------------------------------------------------------------
-- As 20270101003220 wrote it, with four more actions.
create or replace function platform_private.paper_roles(p_action text)
returns platform.platform_role[]
language sql
immutable
set search_path = ''
as $function$
  select case p_action
    -- An order's papers, a paper, and "Make paper" on the order.
    when 'read' then '{owner,manager,staff}'::platform.platform_role[]
    when 'make_missing' then '{owner,manager,staff}'::platform.platform_role[]
    -- "Paper to" on the order, and printing a paper (part 1.3).
    when 'save_buyer' then '{owner,manager,staff}'::platform.platform_role[]
    when 'print' then '{owner,manager,staff}'::platform.platform_role[]
    -- "Make the paper again" and "Print the original again" (part 1.3).
    when 'reissue' then '{owner,manager}'::platform.platform_role[]
    when 'print_original' then '{owner,manager}'::platform.platform_role[]
    -- The Papers page.
    when 'list' then '{owner,manager}'::platform.platform_role[]
    -- Seller's details, first numbers, switching papers on.
    when 'settings' then '{owner}'::platform.platform_role[]
    -- An unknown action is nobody's. Never null: my_tenant_ids(null) means
    -- every role.
    else '{}'::platform.platform_role[]
  end;
$function$;

-- 4. Numbers in one place -----------------------------------------------------------------------
-- Takes the numbers of some papers of one shop: p_papers is a list of
-- objects with "kind" and "year", one for each paper. Answers the first
-- number of each series, { "TI2026": 42 }; the papers of a series take the
-- numbers from there on.
--
-- One statement adds to the counter's row and returns it: a second
-- transaction waits there for the first one's commit. ALL the counters are
-- taken here, in the order of the kinds' letters and then of the year, each
-- once: a counter's row is the last lock of all (root CLAUDE.md, lock order
-- 3.11), so nothing may be locked after this but the papers' own rows.
-- A series that is the first of its kind in the shop starts at the owner's
-- first number; any other at 1. No lock timeout of its own: its caller's.
create function platform_private.papers_take_numbers(p_tenant_id uuid, p_papers jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_set platform.document_settings%rowtype;
  v_one record;
  v_first bigint;
  v_number bigint;
  v_next jsonb := '{}'::jsonb;
begin
  select * into strict v_set from platform.document_settings s where s.tenant_id = p_tenant_id;
  for v_one in
    select t.value ->> 'kind' as kind, (t.value ->> 'year')::integer as year,
      count(*) as papers
    from jsonb_array_elements(p_papers) t(value)
    group by 1, 2
    order by v_set.letters ->> (t.value ->> 'kind'), 2
  loop
    v_first := case
      when exists (
        select 1 from platform.document_counters c
        where c.tenant_id = p_tenant_id and c.kind = v_one.kind)
      then 1
      else coalesce((v_set.first_numbers ->> v_one.kind)::bigint, 1)
    end;
    insert into platform.document_counters as c (tenant_id, kind, year, next_number)
    values (p_tenant_id, v_one.kind, v_one.year, v_first + v_one.papers)
    on conflict (tenant_id, kind, year)
    do update set next_number = c.next_number + v_one.papers
    returning c.next_number - v_one.papers into v_number;
    v_next := v_next || jsonb_build_object(v_one.kind || v_one.year, v_number);
  end loop;
  return v_next;
end;
$function$;

revoke all on function platform_private.papers_take_numbers(uuid, jsonb)
  from public, anon, authenticated, service_role;

-- As 20270101003220 wrote it, but for two things: the numbers come from
-- papers_take_numbers(), and a deposit's slip waits for a delete of its
-- customer that is under way.
create or replace function platform_private.papers_make(
  p_tenant_id uuid,
  p_order_id uuid,
  p_payment_ids uuid[],
  p_by uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_set platform.document_settings%rowtype;
  v_zone text;
  v_todo jsonb := '[]'::jsonb;
  v_one record;
  v_kind text;
  v_next jsonb;
  v_number bigint;
  v_content jsonb;
  v_id uuid;
  v_code text;
  v_customer_id uuid;
  v_made jsonb := '[]'::jsonb;
begin
  select * into v_set from platform.document_settings s where s.tenant_id = p_tenant_id;
  if v_set.on_since is null then
    raise exception 'papers_off' using errcode = 'P0001';
  end if;
  select l.timezone into v_zone from platform.locations l
  where l.tenant_id = p_tenant_id
    and l.id = platform_private.cash_location(p_tenant_id, p_order_id);
  if v_zone is null then
    raise exception 'paper_no_place' using errcode = 'P0001';
  end if;
  select o.customer_id into v_customer_id from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = p_order_id;

  -- What to make: money in before money out (a credit note names its
  -- invoice), then by the date and the id.
  for v_one in
    select p.id, p.kind, p.received_at, p.currency, p.amount,
      (p.received_at at time zone v_zone)::date as doc_date
    from platform.payments p
    where p.tenant_id = p_tenant_id and p.order_id = p_order_id
      and p.id = any (p_payment_ids)
    order by (p.kind in ('refund', 'deposit_out')), p.received_at, p.created_at, p.id
  loop
    v_kind := platform_private.paper_due(p_tenant_id, v_one.id);
    if v_kind <> all (platform_private.paper_kinds()) then
      raise exception 'paper_not_due' using errcode = 'P0001';
    end if;
    v_todo := v_todo || jsonb_build_object(
      'id', v_one.id, 'kind', v_kind, 'doc_date', v_one.doc_date,
      'year', extract(year from v_one.doc_date)::integer,
      'received_at', v_one.received_at, 'currency', v_one.currency, 'amount', v_one.amount);
  end loop;
  if jsonb_array_length(v_todo) = 0 then
    return v_made;
  end if;

  -- A deposit's slip holds the buyer's address and tax ID only until the
  -- customer is deleted. A delete that is under way does not see a slip that
  -- is not committed, so a slip waits for it here and then reads who the
  -- buyer is now (part 1.3). A tax paper keeps what is printed on it either
  -- way and waits for nobody.
  if v_customer_id is not null and exists (
    select 1 from jsonb_array_elements(v_todo) t(value) where t.value ->> 'kind' in ('DP', 'DR'))
  then
    perform 1 from platform.customers c
    where c.tenant_id = p_tenant_id and c.id = v_customer_id
    for key share;
  end if;

  -- What the papers' keys take, before any counter.
  perform 1 from platform.tenants t where t.id = p_tenant_id for key share;
  perform 1 from platform.payments p
  where p.tenant_id = p_tenant_id and p.id = any (p_payment_ids)
  order by p.id
  for key share;

  -- The counters, all first, in the order of the letters.
  v_next := platform_private.papers_take_numbers(p_tenant_id, v_todo);

  -- The papers, in order.
  for v_one in
    select t.value ->> 'kind' as kind, (t.value ->> 'year')::integer as year,
      (t.value ->> 'id')::uuid as id, (t.value ->> 'doc_date')::date as doc_date,
      (t.value ->> 'received_at')::timestamptz as received_at,
      t.value ->> 'currency' as currency, (t.value ->> 'amount')::bigint as amount
    from jsonb_array_elements(v_todo) with ordinality t(value, n)
    order by t.n
  loop
    v_content := platform_private.paper_content(p_tenant_id, v_one.id, v_one.kind);
    v_number := (v_next ->> (v_one.kind || v_one.year))::bigint;
    v_next := v_next || jsonb_build_object(v_one.kind || v_one.year, v_number + 1);
    v_code := (v_set.letters ->> v_one.kind) || '-' || v_one.year::text || '-'
      || lpad(v_number::text, 5, '0');
    insert into platform.documents (
      tenant_id, order_id, customer_id, payment_id, kind, year, number, code, doc_date,
      issued_at, currency, currency_exponent, total, content, template_version,
      corrects_document_id, created_by)
    values (
      p_tenant_id, p_order_id, v_customer_id, v_one.id, v_one.kind, v_one.year, v_number,
      v_code, v_one.doc_date, v_one.received_at, v_one.currency,
      platform_private.currency_exponent(v_one.currency), v_one.amount, v_content, 1,
      platform_private.paper_corrects(p_tenant_id, v_one.id, v_one.kind), p_by)
    returning id into v_id;
    v_made := v_made || jsonb_build_object(
      'document_id', v_id, 'code', v_code, 'kind', v_one.kind, 'payment_id', v_one.id);
  end loop;
  return v_made;
end;
$function$;

-- 5. The buyer ----------------------------------------------------------------------------------

-- Whether customer p_from is p_to today: the same one, or merged into them,
-- through any number of merges. Null is nobody, and only nobody is nobody.
create function platform_private.customer_became(p_tenant_id uuid, p_from uuid, p_to uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  with recursive chain (id) as (
    select p_from where p_from is not null
    union
    select c.merged_into_id
    from chain k
    join platform.customers c on c.tenant_id = p_tenant_id and c.id = k.id
    where c.merged_into_id is not null
  )
  select p_from is not distinct from p_to or exists (select 1 from chain k where k.id = p_to);
$function$;

revoke all on function platform_private.customer_became(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

-- Whether money was taken on the order: a payment or a deposit, whatever
-- became of it later.
create function platform_private.order_took_money(p_tenant_id uuid, p_order_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1 from platform.payments p
    where p.tenant_id = p_tenant_id and p.order_id = p_order_id
      and p.kind in ('payment', 'deposit_in'));
$function$;

revoke all on function platform_private.order_took_money(uuid, uuid)
  from public, anon, authenticated, service_role;

-- Clears the buyer's details of an order: the row goes. Where "withholds tax"
-- is set and money was taken, the row stays with that alone (the header) and
-- names p_customer_id. The caller holds the order's row, or the customer's
-- for update.
create function platform_private.clear_order_buyer(
  p_tenant_id uuid,
  p_order_id uuid,
  p_customer_id uuid
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if platform_private.order_took_money(p_tenant_id, p_order_id) then
    update platform.order_buyers b
    set name = null, address = null, tax_id = null, branch = null,
      customer_id = p_customer_id, updated_at = clock_timestamp()
    where b.tenant_id = p_tenant_id and b.order_id = p_order_id and b.withholds_tax;
    if found then
      return;
    end if;
  end if;
  delete from platform.order_buyers b
  where b.tenant_id = p_tenant_id and b.order_id = p_order_id;
end;
$function$;

revoke all on function platform_private.clear_order_buyer(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

-- What the form "Paper to" shows. A read: stable, no lock. Answers
--   { ok, customer_id, saved, withholds_tax, may_withhold,
--     may_stop_withholding, paper_to }
-- or { ok: false, reason }: not_allowed, not_found.
-- `saved` is null when nothing is; `paper_to` is paper_buyer()'s answer: who
-- the next paper is made out to.
create function platform.order_buyer(p_tenant_id uuid, p_order_id uuid)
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
        where d.tenant_id = p_tenant_id and d.order_id = p_order_id),
    'may_stop_withholding', not platform_private.order_took_money(p_tenant_id, p_order_id),
    'paper_to', platform_private.paper_buyer(p_tenant_id, p_order_id));
end;
$function$;

revoke all on function platform.order_buyer(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.order_buyer(uuid, uuid) to authenticated, service_role;

-- "Paper to": who an order's papers are made out to. Owner, manager, staff.
--
-- p_buyer:
--   "customer_id"    required: the order's customer the form showed, or null
--   "name", "address", "tax_id", "branch"   text, or null to empty it
--   "withholds_tax"  true or false
-- A key left out leaves what is saved. Any other key, a value of another
-- shape or a text that is too long raises invalid_request (22023).
--
-- Papers already made do not change (reissue_document()).
--
-- A TAX ID IS CHECKED FOR ITS FORM ONLY, never looked up: letters, digits,
-- spaces, ". - /", with 5 to 20 letters and digits. In a shop in Thailand one
-- of digits alone has exactly 13 and is kept as those digits; a foreign one of
-- digits alone is typed with its country in front.
--
-- Answers { ok: true, withholds_tax, paper_to } or { ok: false, reason }:
--   not_allowed, not_found
--   customer_changed      the order has another customer than the form showed
--   customer_anonymised   the customer was deleted: no new details of theirs
--   unprintable           `field`: letters a paper can't print
--   name_missing          an address, a tax ID or a branch and no name
--   tax_id_unfit          not the form of a tax ID
--   branch_unfit          not 'head_office' and not five digits
--   has_papers            "withholds tax" set on an order that has a paper
--   money_taken           "withholds tax" set or taken away after money was
--                         taken, whether the order has a paper or not
-- A refusal keeps nothing of the call.
--
-- Locks: the order's row (FOR NO KEY UPDATE), which every payment holds too;
-- then its customer's FOR KEY SHARE, so that a delete of them comes wholly
-- before or after; then the buyer's row.
create function platform.save_order_buyer(p_tenant_id uuid, p_order_id uuid, p_buyer jsonb)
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
    where d.tenant_id = p_tenant_id and d.order_id = p_order_id)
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

revoke all on function platform.save_order_buyer(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.save_order_buyer(uuid, uuid, jsonb) to authenticated;

-- 6. Another customer on the order --------------------------------------------------------------
-- The order went from one customer to another, or to none: the buyer's details
-- were not theirs, and are cleared. Whichever function wrote the order's row.
-- Details saved while the order had no customer were typed for this order:
-- its first customer keeps them and they take that customer's id, so that the
-- next change clears them and a delete of that customer erases them.
--
-- At the end of the transaction, because only then can a merge be told from
-- another customer: merge_customers() moves the orders first and writes who
-- was merged into whom after that. After a merge the details stay, under the
-- id they were saved with (customer_became() follows it).
create function platform_private.orders_clear_buyer()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_customer_id uuid;
  v_saved_for uuid;
begin
  select o.customer_id into v_customer_id from platform.orders o
  where o.tenant_id = new.tenant_id and o.id = new.id;
  if not found then
    return null;
  end if;
  select b.customer_id into v_saved_for from platform.order_buyers b
  where b.tenant_id = new.tenant_id and b.order_id = new.id;
  if not found then
    return null;
  end if;
  if v_saved_for is null then
    update platform.order_buyers b
    set customer_id = v_customer_id, updated_at = clock_timestamp()
    where b.tenant_id = new.tenant_id and b.order_id = new.id
      and v_customer_id is not null;
  elsif not platform_private.customer_became(new.tenant_id, v_saved_for, v_customer_id) then
    perform platform_private.clear_order_buyer(new.tenant_id, new.id, v_customer_id);
  end if;
  return null;
end;
$function$;

revoke all on function platform_private.orders_clear_buyer()
  from public, anon, authenticated, service_role;

create constraint trigger orders_clear_buyer
after update of customer_id on platform.orders
deferrable initially deferred
for each row
when (old.customer_id is distinct from new.customer_id)
execute function platform_private.orders_clear_buyer();

-- 7. A paper made again (MONEY) -----------------------------------------------------------------
-- "Make the paper again": owner and manager. For a tax invoice or a receipt;
-- its live credit notes and refund receipts are made again with it.
--
-- p_request:
--   "buyer"    required: who the dialog showed the paper would be made out
--              to, as `paper_to` of order_buyer() or save_order_buyer()
--              answers it ("name", "address", "tax_id", "branch"; its
--              "source" may be there and is not read)
--   "reason"   text, up to 500 letters, or null: stands on the canceled
--              paper's row, never on a paper. It goes when the customer that
--              paper was made for is deleted; were they deleted already, it is
--              not kept
-- Any other key or shape raises invalid_request (22023).
--
-- Answers { ok: true, document_id, code, documents: [{ document_id, code,
-- kind, replaces_document_id, replaces_code }] }, the invoice first, or
-- { ok: false, reason }:
--   not_allowed, not_found
--   replaced              made again already: `document_id`, `code` of the
--                         paper that stands now
--   canceled              canceled, with none in its place
--   follows_paper         a note: `document_id`, `code` of the paper it is on
--   wrong_kind            neither a tax invoice nor a receipt
--   month_over            the paper's month is over at the order's place
--   customer_anonymised   the customer was deleted: the paper is all there is
--   buyer_missing         nobody to make it out to
--   buyer_changed         `paper_to`: the buyer is not the one the dialog showed
--   too_long              the buyer's name is longer than a paper holds
--   unprintable           the buyer's name in letters a paper can't print
--   same_buyer            it, and each note on it, has this buyer already
-- Nothing is kept of a call that is refused.
--
-- Two at once: the second waits at the order's row, then finds the paper
-- canceled and answers `replaced` with the first one's.
create function platform.reissue_document(
  p_tenant_id uuid,
  p_document_id uuid,
  p_request jsonb
)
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
  v_reason text;
  v_order_id uuid;
  v_customer_id uuid;
  v_deleted timestamptz;
  v_papers_customer_id uuid;
  v_old platform.documents%rowtype;
  v_other record;
  v_zone text;
  v_paper_to jsonb;
  v_problem text;
  v_buyer jsonb;
  v_ids uuid[];
  v_todo jsonb;
  v_next jsonb;
  v_letters jsonb;
  v_codes jsonb := '{}'::jsonb;
  v_one record;
  v_number bigint;
  v_id uuid;
  v_invoice_id uuid;
  v_content jsonb;
  v_made jsonb := '[]'::jsonb;
begin
  if p_tenant_id is null or p_document_id is null or p_request is null
    or jsonb_typeof(p_request) <> 'object'
    or jsonb_typeof(p_request -> 'buyer') is distinct from 'object'
    or coalesce(jsonb_typeof(p_request -> 'reason'), 'null') not in ('string', 'null')
    or char_length(p_request ->> 'reason') > 500
    or exists (select 1 from jsonb_object_keys(p_request) k(key)
      where k.key not in ('buyer', 'reason'))
    or exists (select 1 from jsonb_each(p_request -> 'buyer') b
      where b.key <> all (c_texts || 'source'::text)
        or jsonb_typeof(b.value) not in ('string', 'null'))
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_reason := nullif(btrim(p_request ->> 'reason', E' \t\r\n'), '');
  if v_me is null
    or not platform_private.has_role(p_tenant_id, platform_private.paper_roles('reissue'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  -- A paper's order never changes.
  select d.order_id into v_order_id from platform.documents d
  where d.tenant_id = p_tenant_id and d.id = p_document_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- The order's row: every writer of its papers holds it. All is read under it.
  perform 1 from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = v_order_id
  for no key update;
  select * into strict v_old from platform.documents d
  where d.tenant_id = p_tenant_id and d.id = p_document_id;

  if v_old.status = 'canceled' then
    with recursive line (id) as (
      select v_old.id
      union
      select r.id from line n
      join platform.documents r
        on r.tenant_id = p_tenant_id and r.replaces_document_id = n.id
    )
    select d.id, d.code into v_other
    from line n join platform.documents d on d.tenant_id = p_tenant_id and d.id = n.id
    where d.status = 'issued'
    limit 1;
    if found then
      return jsonb_build_object(
        'ok', false, 'reason', 'replaced', 'document_id', v_other.id, 'code', v_other.code);
    end if;
    return jsonb_build_object('ok', false, 'reason', 'canceled');
  end if;
  if v_old.kind in ('CN', 'RF') then
    select d.id, d.code into v_other from platform.documents d
    where d.tenant_id = p_tenant_id and d.id = v_old.corrects_document_id;
    return jsonb_build_object(
      'ok', false, 'reason', 'follows_paper', 'document_id', v_other.id, 'code', v_other.code);
  end if;
  if v_old.kind not in ('TI', 'RC') then
    return jsonb_build_object('ok', false, 'reason', 'wrong_kind');
  end if;

  -- The month, at the order's place, by the clock now that the row is held.
  -- A shop has no time zone of its own; it always keeps one place.
  select l.timezone into v_zone from platform.locations l
  where l.tenant_id = p_tenant_id
    and l.id = platform_private.cash_location(p_tenant_id, v_order_id);
  if v_zone is null then
    raise exception 'paper_no_place' using errcode = 'P0001';
  end if;
  if date_trunc('month', clock_timestamp() at time zone v_zone)
    > date_trunc('month', v_old.doc_date::timestamp)
  then
    return jsonb_build_object('ok', false, 'reason', 'month_over');
  end if;

  -- The customers: a delete comes wholly before this or after it. The order's;
  -- and, for a typed reason, whoever the old paper's customer is today (after
  -- any merge): the reason stands on that paper and goes with that customer.
  select o.customer_id into v_customer_id from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = v_order_id;
  if v_reason is not null and v_old.customer_id is not null then
    with recursive chain (id, next_id) as (
      select c.id, c.merged_into_id from platform.customers c
      where c.tenant_id = p_tenant_id and c.id = v_old.customer_id
      union
      select c.id, c.merged_into_id from chain k
      join platform.customers c on c.tenant_id = p_tenant_id and c.id = k.next_id
    )
    select k.id into v_papers_customer_id from chain k where k.next_id is null;
  end if;
  perform 1 from platform.customers c
  where c.tenant_id = p_tenant_id and c.id in (v_customer_id, v_papers_customer_id)
  order by c.id
  for key share;
  -- Read again, in new statements: a delete or a merge may have been waited for.
  if v_reason is not null and v_old.customer_id is not null and not exists (
    select 1 from platform.customers c
    where c.tenant_id = p_tenant_id and c.id = v_papers_customer_id
      and c.anonymised_at is null and c.merged_into_id is null)
  then
    v_reason := null;
  end if;
  if v_customer_id is not null then
    select c.anonymised_at into v_deleted from platform.customers c
    where c.tenant_id = p_tenant_id and c.id = v_customer_id;
    if v_deleted is not null then
      return jsonb_build_object('ok', false, 'reason', 'customer_anonymised');
    end if;
  end if;

  -- The buyer: who a new paper of the order would be made out to, and the
  -- very one the dialog showed.
  v_paper_to := platform_private.paper_buyer(p_tenant_id, v_order_id);
  foreach v_key in array c_texts loop
    if v_paper_to ->> v_key is distinct from p_request -> 'buyer' ->> v_key then
      return jsonb_build_object('ok', false, 'reason', 'buyer_changed', 'paper_to', v_paper_to);
    end if;
    -- The lengths are those of the paper's texts below.
    v_problem := platform_private.paper_text_problem(v_paper_to ->> v_key,
      case v_key when 'name' then 300 when 'address' then 600 else 60 end);
    if v_problem = 'too_long' then
      return jsonb_build_object('ok', false, 'reason', 'too_long');
    elsif v_problem in ('unprintable', 'marks') then
      return jsonb_build_object('ok', false, 'reason', 'unprintable');
    end if;
  end loop;
  -- As paper_content() writes it (papers-again.test.ts holds the two equal).
  v_buyer := jsonb_build_object(
    'name', platform_private.paper_text(v_paper_to ->> 'name', 300, 'paper_name_unprintable'),
    'address', platform_private.paper_text(
      v_paper_to ->> 'address', 600, 'paper_name_unprintable'),
    'tax_id', platform_private.paper_text(v_paper_to ->> 'tax_id', 60, 'paper_name_unprintable'),
    'branch', platform_private.paper_branch(v_paper_to ->> 'branch', 'paper_name_unprintable'),
    'nationality', null,
    'passport_encrypted', null);
  if v_buyer ->> 'name' is null then
    return jsonb_build_object('ok', false, 'reason', 'buyer_missing');
  end if;

  -- The paper and the live notes on it, the paper first, then as they were
  -- numbered.
  select array_agg(d.id),
    jsonb_agg(
      jsonb_build_object('id', d.id, 'kind', d.kind, 'year', d.year, 'code', d.code)
      order by (d.id <> v_old.id), d.kind, d.year, d.number)
  into v_ids, v_todo
  from platform.documents d
  where d.tenant_id = p_tenant_id and d.status = 'issued'
    and (d.id = v_old.id
      or (d.corrects_document_id = v_old.id and d.kind in ('CN', 'RF')));
  if not exists (
    select 1 from platform.documents d
    where d.tenant_id = p_tenant_id and d.id = any (v_ids)
      and d.content -> 'buyer' is distinct from v_buyer)
  then
    return jsonb_build_object('ok', false, 'reason', 'same_buyer');
  end if;

  -- What the new papers' keys take, then the old papers' rows, then every
  -- counter. Nothing is locked after a counter but the new papers.
  perform 1 from platform.tenants t where t.id = p_tenant_id for key share;
  perform 1 from platform.payments p
  where p.tenant_id = p_tenant_id
    and p.id in (select d.payment_id from platform.documents d
      where d.tenant_id = p_tenant_id and d.id = any (v_ids))
  order by p.id
  for key share;
  perform 1 from platform.documents d
  where d.tenant_id = p_tenant_id and d.id = any (v_ids)
  order by d.id
  for no key update;
  update platform.documents d
  set status = 'canceled', canceled_at = clock_timestamp(), canceled_by = v_me,
    cancel_reason = case when d.id = v_old.id then v_reason end
  where d.tenant_id = p_tenant_id and d.id = any (v_ids);
  v_next := platform_private.papers_take_numbers(p_tenant_id, v_todo);

  -- Every new number first: a note names the invoice and the notes before it.
  select s.letters into v_letters from platform.document_settings s
  where s.tenant_id = p_tenant_id;
  for v_one in
    select t.n, t.value ->> 'kind' as kind, t.value ->> 'year' as year,
      t.value ->> 'code' as code
    from jsonb_array_elements(v_todo) with ordinality t(value, n)
    order by t.n
  loop
    v_number := (v_next ->> (v_one.kind || v_one.year))::bigint;
    v_next := v_next || jsonb_build_object(v_one.kind || v_one.year, v_number + 1);
    v_codes := v_codes || jsonb_build_object(v_one.code, jsonb_build_object(
      'number', v_number,
      'code', (v_letters ->> v_one.kind) || '-' || v_one.year || '-'
        || lpad(v_number::text, 5, '0')));
  end loop;

  for v_one in
    select d.*
    from jsonb_array_elements(v_todo) with ordinality t(value, n)
    join platform.documents d
      on d.tenant_id = p_tenant_id and d.id = (t.value ->> 'id')::uuid
    order by t.n
  loop
    -- The frozen content as it is, with the buyer; on a note also the new
    -- numbers of the papers it names.
    v_content := v_one.content || jsonb_build_object('buyer', v_buyer);
    if v_one.id <> v_old.id then
      v_content := v_content || jsonb_build_object(
        'corrects', (v_one.content -> 'corrects') || jsonb_build_object(
          'number', v_codes -> v_old.code -> 'code',
          'earlier', (
            select coalesce(jsonb_agg(
              coalesce(v_codes -> e.code -> 'code', to_jsonb(e.code)) order by e.n), '[]'::jsonb)
            from jsonb_array_elements_text(v_one.content -> 'corrects' -> 'earlier')
              with ordinality e(code, n))));
    end if;
    insert into platform.documents (
      tenant_id, order_id, customer_id, payment_id, kind, year, number, code, doc_date,
      issued_at, currency, currency_exponent, total, content, template_version,
      corrects_document_id, replaces_document_id, created_by)
    values (
      p_tenant_id, v_order_id, v_customer_id, v_one.payment_id, v_one.kind, v_one.year,
      (v_codes -> v_one.code ->> 'number')::bigint, v_codes -> v_one.code ->> 'code',
      v_one.doc_date, v_one.issued_at, v_one.currency, v_one.currency_exponent, v_one.total,
      v_content, v_one.template_version, v_invoice_id, v_one.id, v_me)
    returning id into v_id;
    -- The invoice comes first; the notes after it name it.
    v_invoice_id := coalesce(v_invoice_id, v_id);
    v_made := v_made || jsonb_build_object(
      'document_id', v_id, 'code', v_codes -> v_one.code ->> 'code', 'kind', v_one.kind,
      'replaces_document_id', v_one.id, 'replaces_code', v_one.code);
  end loop;
  return jsonb_build_object(
    'ok', true, 'document_id', v_invoice_id, 'code', v_codes -> v_old.code ->> 'code',
    'documents', v_made);
end;
$function$;

revoke all on function platform.reissue_document(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.reissue_document(uuid, uuid, jsonb) to authenticated;

-- 8. Original and copy --------------------------------------------------------------------------
-- A paper is printed. The first print is recorded and is the original; every
-- later one is a copy. p_original_again: "Print the original again" (the
-- printer jammed), for owner and manager, written into the history.
--
-- Answers { ok: true, print, first_printed_at }, print being 'original',
-- 'copy' or 'canceled' (a canceled paper has no original: nothing is
-- recorded), or { ok: false, reason }: not_allowed, not_found.
--
-- Two at the same moment: both update the one row where it was never
-- printed; the second waits for the first and then finds it printed.
-- One lock: the paper's row.
create function platform.mark_printed(
  p_tenant_id uuid,
  p_document_id uuid,
  p_original_again boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_me uuid := (select platform_private.app_uid());
  v_again boolean := coalesce(p_original_again, false);
  v_doc record;
  v_first boolean;
begin
  if p_tenant_id is null or p_document_id is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_me is null or not platform_private.has_role(p_tenant_id,
    platform_private.paper_roles(case when v_again then 'print_original' else 'print' end))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  update platform.documents d
  set first_printed_at = clock_timestamp(), first_printed_by = v_me
  where d.tenant_id = p_tenant_id and d.id = p_document_id
    and d.status = 'issued' and d.first_printed_at is null;
  v_first := found;
  select d.status, d.code, d.order_id, d.first_printed_at into v_doc
  from platform.documents d
  where d.tenant_id = p_tenant_id and d.id = p_document_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_again and not v_first and v_doc.status = 'issued' then
    perform platform_private.audit(
      p_tenant_id, 'documents', p_document_id::text, 'print_original', null,
      jsonb_build_object('order_id', v_doc.order_id, 'code', v_doc.code));
  end if;
  return jsonb_build_object(
    'ok', true,
    'print', case
      when v_doc.status = 'canceled' then 'canceled'
      when v_first or v_again then 'original'
      else 'copy' end,
    'first_printed_at', v_doc.first_printed_at);
end;
$function$;

revoke all on function platform.mark_printed(uuid, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function platform.mark_printed(uuid, uuid, boolean) to authenticated;

-- 9. What a customer's delete erases ------------------------------------------------------------
-- It hangs on the customer's row (anonymise_customer()'s one update of it),
-- in the delete's own transaction, which holds that row FOR UPDATE. For the
-- customer and for everybody merged into them:
--   the buyer's details of an order    gone
--   a deposit's slip, an invoice       address, tax ID, branch, passport and
--                                      typed reason gone; the name and the
--                                      nationality stay
--   a tax invoice, a receipt, a credit note, a refund receipt
--                                      whole, because the law asks for it
--   the typed reason of any canceled paper   gone
-- A paper is its customer's by the plain id it was made with, whoever the
-- order belongs to now. One made while the order had no customer yet goes
-- with the order's customer.
create function platform_private.customers_erase_papers()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_people uuid[];
  v_id uuid;
begin
  with recursive chain (id) as (
    select new.id
    union
    select c.id from chain k
    join platform.customers c on c.tenant_id = new.tenant_id and c.merged_into_id = k.id
  )
  select array_agg(k.id) into v_people from chain k;

  for v_id in
    select b.order_id from platform.order_buyers b
    where b.tenant_id = new.tenant_id
      and (b.customer_id = any (v_people) or exists (
        select 1 from platform.orders o
        where o.tenant_id = b.tenant_id and o.id = b.order_id and o.customer_id = new.id))
    order by b.order_id
    for update
  loop
    perform platform_private.clear_order_buyer(new.tenant_id, v_id, new.id);
  end loop;

  for v_id in
    select d.id from platform.documents d
    where d.tenant_id = new.tenant_id
      and (d.customer_id = any (v_people) or (d.customer_id is null and exists (
        select 1 from platform.orders o
        where o.tenant_id = d.tenant_id and o.id = d.order_id and o.customer_id = new.id)))
      and (d.cancel_reason is not null
        or (d.kind in ('DP', 'DR', 'INV') and d.erased_at is null))
    order by d.id
    for no key update
  loop
    update platform.documents d
    set cancel_reason = null,
      erased_at = case when d.kind in ('DP', 'DR', 'INV')
        then coalesce(d.erased_at, clock_timestamp()) end,
      content = case when d.kind in ('DP', 'DR', 'INV') and d.erased_at is null
        then d.content || jsonb_build_object(
          'buyer', (d.content -> 'buyer') || jsonb_build_object(
            'address', null, 'tax_id', null, 'branch', null, 'passport_encrypted', null),
          'reason_typed', null)
        else d.content end
    where d.id = v_id;
  end loop;
  return null;
end;
$function$;

revoke all on function platform_private.customers_erase_papers()
  from public, anon, authenticated, service_role;

create trigger customers_erase_papers
after update of anonymised_at on platform.customers
for each row
when (old.anonymised_at is null and new.anonymised_at is not null)
execute function platform_private.customers_erase_papers();

-- 10. The vehicles a charge was for -----------------------------------------------------------
-- THE FAULT. paper_charge() read a charge's vehicles from the blocks its
-- rentals have now, and a cancel deletes them. Two bikes of one model, both
-- paid, one canceled: the credit note named the bike that stays, and an
-- invoice for both, made late, named only that one too.
--
-- THE RULE: a paper names the vehicles that its charge was for.
--   * A vehicle that lost its last block is remembered: reservation_units.
--   * A price change (kind difference) holds the whole new price and, as
--     credits, the whole old one. It is about the things whose own amounts
--     do not cancel out: of two bikes with one canceled, the canceled one.
--     Its names, times and quantity follow the same lines (charge_lines()).
--   * After a swap, a charge is for the vehicle that served it: the one the
--     rental had when the charge was made, or the next one where the charge's
--     time starts at or after the swap. The swap's own charge is about both.
--   * Several vehicles: every plate, in the order of the lines. If one is not
--     known, or they are together longer than the line holds, none is
--     printed: a plate that is there is never the only one of several.
--   * Vehicles alone. A helmet's own label is no plate.

-- What a reservation's vehicles were when its last blocks were deleted: written
-- by the trigger below, read by charge_plates(). The ids are plain: nothing
-- here holds up a delete of a unit, and a row waits for nobody but another
-- delete of the same reservation's blocks, which its locks keep out already.
-- Vehicles only (nothing else has a plate), and nothing of a hold on an order
-- that never took money: no paper can come of it.
create table platform_private.reservation_units (
  tenant_id uuid not null references platform.tenants (id) on delete cascade,
  reservation_id uuid not null primary key,
  unit_ids uuid[] not null,
  removed_at timestamptz not null default clock_timestamp()
);

create index reservation_units_tenant_idx on platform_private.reservation_units (tenant_id);

comment on table platform_private.reservation_units is
  'The vehicles a reservation had when its last blocks were deleted (a cancel, a paid hold that ran out, a change of dates). Read by platform_private.charge_plates() alone.';

alter table platform_private.reservation_units enable row level security;
revoke all on table platform_private.reservation_units
  from public, anon, authenticated, service_role;

create function platform_private.unit_blocks_remember()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  insert into platform_private.reservation_units as m (tenant_id, reservation_id, unit_ids)
  select b.tenant_id, b.reservation_id, array_agg(b.unit_id order by b.unit_id)
  from gone b
  join platform.units u on u.tenant_id = b.tenant_id and u.id = b.unit_id
    and u.product_type = 'vehicle'
  join platform.reservations r on r.tenant_id = b.tenant_id and r.id = b.reservation_id
  where (b.kind <> 'hold' or platform_private.order_took_money(b.tenant_id, r.booking_id))
    -- The whole shop is being deleted: nothing to remember.
    and exists (select 1 from platform.tenants t where t.id = b.tenant_id)
  group by b.tenant_id, b.reservation_id
  order by b.reservation_id
  on conflict (reservation_id) do update
  set unit_ids = excluded.unit_ids, removed_at = excluded.removed_at;
  return null;
end;
$function$;

revoke all on function platform_private.unit_blocks_remember()
  from public, anon, authenticated, service_role;

create trigger unit_blocks_remember
after delete on platform.unit_blocks
referencing old table as gone
for each statement
execute function platform_private.unit_blocks_remember();

-- The lines a charge is about: every line, but of a price change only those
-- of the things whose amounts do not cancel out (all, when all do).
create function platform_private.charge_lines(p_tenant_id uuid, p_charge_id uuid)
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $function$
  with lines as (
    select l.id, c.kind = 'difference' as differs,
      sum(l.amount) over (partition by l.rental_id,
        case when l.rental_id is null then l.product_id end) as moved
    from platform.order_charges c
    join platform.order_lines l on l.tenant_id = c.tenant_id and l.charge_id = c.id
    where c.tenant_id = p_tenant_id and c.id = p_charge_id
  )
  select coalesce(
    array_agg(x.id) filter (where not x.differs or x.moved <> 0),
    array_agg(x.id), '{}')
  from lines x;
$function$;

revoke all on function platform_private.charge_lines(uuid, uuid)
  from public, anon, authenticated, service_role;

-- The plates of the vehicles a charge was for, "1AB 1234, 2CD 5678" (a
-- vehicle without a plate: its label), or null: no vehicle, or one that is
-- not known.
create function platform_private.charge_plates(p_tenant_id uuid, p_charge_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $function$
  with served as (
    -- Each vehicle rental the charge is about, and when its time starts.
    select l.rental_id, c.kind, c.created_at as charged_at,
      min(l.position) as position, min(l.period_start) as starts
    from platform.order_charges c
    join platform.order_lines l on l.tenant_id = c.tenant_id
      and l.id = any (platform_private.charge_lines(p_tenant_id, p_charge_id))
    join platform.rentals n on n.tenant_id = l.tenant_id and n.id = l.rental_id
      and n.product_type = 'vehicle'
    where c.tenant_id = p_tenant_id and c.id = p_charge_id
    group by l.rental_id, c.kind, c.created_at
  ),
  chain as (
    -- The rental's reservations one after the other: each that was swapped
    -- out, then the newest of the others.
    select s.*, r.id as reservation_id, r.swapped_at,
      row_number() over w as step,
      lead(r.created_at) over w as next_made
    from served s
    join lateral (
      select v.id, v.swapped_at, v.created_at from platform.reservations v
      where v.tenant_id = p_tenant_id and v.rental_id = s.rental_id
        and v.swapped_at is not null
      union all
      (select v.id, v.swapped_at, v.created_at from platform.reservations v
        where v.tenant_id = p_tenant_id and v.rental_id = s.rental_id and v.swapped_at is null
        order by v.created_at desc, v.id desc
        limit 1)
    ) r on true
    window w as (partition by s.rental_id
      order by (r.swapped_at is null), r.swapped_at, r.created_at, r.id)
  ),
  held as (
    -- The one that had the vehicle; for the swap's own charge also the one
    -- before it.
    select k.*, min(k.step) filter (
      where k.next_made is null
        or (k.next_made > k.charged_at
          and (k.starts is null or k.swapped_at is null or k.starts < k.swapped_at)))
      over (partition by k.rental_id) as at_step
    from chain k
  ),
  vehicles as (
    select s.rental_id, s.position, h.step,
      coalesce(
        (select array_agg(b.unit_id order by b.unit_id) from platform.unit_blocks b
          where b.tenant_id = p_tenant_id and b.reservation_id = h.reservation_id),
        (select m.unit_ids from platform_private.reservation_units m
          where m.tenant_id = p_tenant_id and m.reservation_id = h.reservation_id)) as unit_ids
    from served s
    left join held h on h.rental_id = s.rental_id
      and (h.step = h.at_step or (h.kind = 'swap' and h.step = h.at_step - 1))
  ),
  plates as (
    select v.position, v.step, v.rental_id, (
      select string_agg(coalesce(u.plate, u.label), ', ' order by u.id)
      from platform.units u
      where u.tenant_id = p_tenant_id and u.id = any (v.unit_ids)) as plate
    from vehicles v
  ),
  each_once as (
    select p.plate, min(p.position * 1000 + coalesce(p.step, 0)) as place
    from plates p group by p.plate
  )
  select case when bool_and(e.plate is not null)
    then string_agg(e.plate, ', ' order by e.place, e.plate) end
  from each_once e;
$function$;

revoke all on function platform_private.charge_plates(uuid, uuid)
  from public, anon, authenticated, service_role;

-- As 20270101003220 wrote it, but for the vehicles and the lines (above).
create or replace function platform_private.paper_charge(
  p_tenant_id uuid,
  p_charge_id uuid,
  p_language text,
  p_zone text
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  select jsonb_build_object(
    'charge', case
      when c.kind in ('booking', 'period') then 'rental'
      when c.kind = 'extension' then 'extension'
      when c.kind = 'addition' then 'item'
      when s.reason in ('damage', 'lost_item', 'fuel', 'cleaning') then s.reason
      else 'other' end,
    'title', coalesce(
      platform_private.paper_text(concat_ws(': ', w.words, i.names), 500, null),
      platform_private.paper_text(w.words, 500, null)),
    'plate', platform_private.paper_text(case when s.charge_id is null then i.plate else (
      select coalesce(u.plate, u.label) from platform.units u
      where u.tenant_id = p_tenant_id and u.id = s.unit_id) end, 60, null),
    'starts', case when i.periods = 1
      then to_char(i.period_start at time zone p_zone, 'YYYY-MM-DD"T"HH24:MI') end,
    'ends', case when i.periods = 1
      then to_char(i.period_end at time zone p_zone, 'YYYY-MM-DD"T"HH24:MI') end,
    'quantity', case when i.items = 1 and i.quantity >= 1 and s.charge_id is null
      then i.quantity end,
    'void', c.status = 'void')
  from platform.order_charges c
  left join platform.staff_charges s
    on s.tenant_id = p_tenant_id and s.charge_id = c.id
  cross join lateral (
    select case c.kind
      when 'staff_charge' then case
        when s.reason in ('damage', 'lost_item', 'fuel', 'cleaning') then null
        when p_language = 'th' then 'ค่าใช้จ่ายเพิ่มเติม (อื่น ๆ)'
        else 'Extra charge (Other)' end
      when 'early_return' then case p_language when 'th' then 'คืนก่อนกำหนด' else 'Early return' end
      when 'late_return' then case p_language when 'th' then 'คืนล่าช้า' else 'Late return' end
      when 'swap' then case p_language when 'th' then 'เปลี่ยนรถ' else 'Vehicle swap' end
      when 'difference' then case p_language when 'th' then 'ปรับราคา' else 'Price change' end
      when 'cancellation_fee'
        then case p_language when 'th' then 'ค่าธรรมเนียมการยกเลิก' else 'Cancellation fee' end
      when 'booking' then null when 'period' then null when 'extension' then null
      when 'addition' then null
      else case p_language when 'th' then 'รายการอื่น' else 'Other charge' end
    end as words
  ) w
  cross join lateral (
    select count(*) as items,
      case when count(distinct pr.name) between 1 and 8
        then string_agg(distinct pr.name, ', ') end as names,
      count(distinct (l.period_start, l.period_end))
        filter (where l.period_start is not null and l.period_end is not null) as periods,
      min(l.period_start) as period_start, max(l.period_end) as period_end,
      min(l.quantity) as quantity,
      platform_private.charge_plates(p_tenant_id, c.id) as plate
    from platform.order_lines l
    left join platform.products pr on pr.tenant_id = p_tenant_id and pr.id = l.product_id
    where l.tenant_id = p_tenant_id
      and l.id = any (platform_private.charge_lines(p_tenant_id, c.id))
  ) i
  where c.tenant_id = p_tenant_id and c.id = p_charge_id;
$function$;

-- 11. The end check -----------------------------------------------------------------------------
do $check$
declare
  v record;
  v_oid oid;
begin
  for v in
    select * from (values
      ('platform_private.paper_roles(text)', array['search_path=""'], false, 'i',
        array['authenticated']),
      ('platform_private.papers_take_numbers(uuid,jsonb)', array['search_path=""'], true, 'v',
        array[]::text[]),
      ('platform_private.papers_make(uuid,uuid,uuid[],uuid)', array['search_path=""'], true,
        'v', array[]::text[]),
      ('platform_private.customer_became(uuid,uuid,uuid)', array['search_path=""'], true, 's',
        array[]::text[]),
      ('platform_private.order_took_money(uuid,uuid)', array['search_path=""'], true, 's',
        array[]::text[]),
      ('platform_private.clear_order_buyer(uuid,uuid,uuid)', array['search_path=""'], true, 'v',
        array[]::text[]),
      ('platform_private.orders_clear_buyer()', array['lock_timeout=6s', 'search_path=""'],
        true, 'v', array[]::text[]),
      ('platform_private.customers_erase_papers()', array['search_path=""'], true, 'v',
        array[]::text[]),
      ('platform_private.unit_blocks_remember()', array['search_path=""'], true, 'v',
        array[]::text[]),
      ('platform_private.charge_lines(uuid,uuid)', array['search_path=""'], true, 's',
        array[]::text[]),
      ('platform_private.charge_plates(uuid,uuid)', array['search_path=""'], true, 's',
        array[]::text[]),
      ('platform_private.paper_charge(uuid,uuid,text,text)', array['search_path=""'], true, 's',
        array[]::text[]),
      ('platform.order_buyer(uuid,uuid)', array['search_path=""'], true, 's',
        array['authenticated', 'service_role']),
      ('platform.save_order_buyer(uuid,uuid,jsonb)', array['lock_timeout=6s', 'search_path=""'],
        true, 'v', array['authenticated']),
      ('platform.reissue_document(uuid,uuid,jsonb)', array['lock_timeout=6s', 'search_path=""'],
        true, 'v', array['authenticated']),
      ('platform.mark_printed(uuid,uuid,boolean)', array['lock_timeout=6s', 'search_path=""'],
        true, 'v', array['authenticated'])
    ) as t(name, config, definer, volatility, grantees)
  loop
    v_oid := to_regprocedure(v.name);
    if v_oid is null or not exists (
      select from pg_proc p
      where p.oid = v_oid
        and p.prosecdef = v.definer
        and p.provolatile::text = v.volatility
        and (select array_agg(c order by c) from unnest(p.proconfig) c) = v.config
        and p.proacl is not null
        and coalesce((
          select array_agg(distinct a.grantee::regrole::text order by a.grantee::regrole::text)
          from aclexplode(p.proacl) a
          where a.grantee <> p.proowner), array[]::text[]) = v.grantees
    ) then
      raise exception '%: missing, not pinned, or executable by someone it should not be',
        v.name;
    end if;
  end loop;

  if not exists (
    select 1 from pg_trigger t
    where t.tgrelid = 'platform.orders'::regclass and t.tgname = 'orders_clear_buyer'
      and t.tgenabled = 'O' and t.tgdeferrable and t.tginitdeferred
      and t.tgfoid = 'platform_private.orders_clear_buyer()'::regprocedure
  ) then
    raise exception 'orders_clear_buyer is not on platform.orders, deferred';
  end if;
  if not exists (
    select 1 from pg_trigger t
    where t.tgrelid = 'platform.customers'::regclass and t.tgname = 'customers_erase_papers'
      and t.tgenabled = 'O' and not t.tgdeferrable
      and t.tgfoid = 'platform_private.customers_erase_papers()'::regprocedure
  ) then
    raise exception 'customers_erase_papers is not on platform.customers';
  end if;
  if not exists (
    select 1 from pg_trigger t
    where t.tgrelid = 'platform.unit_blocks'::regclass and t.tgname = 'unit_blocks_remember'
      and t.tgenabled = 'O' and t.tgoldtable = 'gone'
      and t.tgfoid = 'platform_private.unit_blocks_remember()'::regprocedure
  ) then
    raise exception 'unit_blocks_remember is not on platform.unit_blocks';
  end if;
  if not (select c.relrowsecurity from pg_class c
      where c.oid = 'platform_private.reservation_units'::regclass)
    or exists (
      select 1 from pg_class c, aclexplode(c.relacl) a
      where c.oid = 'platform_private.reservation_units'::regclass and a.grantee <> c.relowner)
  then
    raise exception 'platform_private.reservation_units is open to somebody';
  end if;
end
$check$;
