-- Papers, part 1.2 (documents-and-emails.md §2 to §5, §8 and its part of §15;
-- Mark's decisions of 23 Dec 2026): the tables, the numbers, and the trigger
-- that makes a paper for each payment.
--
--  1. lock_timeout and the locks this migration takes.
--  2. platform.payments.typed_wrong: the mark of an undone payment's refund.
--  3. Who may do what, and the one place that decides whether a shop may
--     switch papers on.
--  4. The tables: document_settings, document_counters, documents,
--     order_buyers.
--  5. Row security and grants.
--  6. The guards and the history (ids only).
--  7. What a paper is made of: paper_due(), paper_buyer(), paper_content().
--  8. papers_make(): numbers and rows. issue_payment_paper(): the trigger.
--  9. papers_missing() and make_missing_paper().
-- 10. The reads: order_documents(), document_view(), papers_list().
-- 11. save_document_settings().
-- 12. The end check.
--
-- THE RULE OF A PAPER (MONEY). A paper's total is its payment row's amount;
-- its VAT is that row's stored rate_groups. Nothing here works out VAT, and
-- nobody can type an amount on a paper.
--
-- TAKING MONEY NEVER FAILS BECAUSE OF A PAPER. The trigger
-- (issue_payment_paper(), deferred, on platform.payments) makes the paper in
-- an inner block with its own 2-second lock timeout. If that fails, the
-- block is undone, number included, the payment stays, and the payment is
-- "missing": worked out, never stored (papers_missing()). The button
-- (make_missing_paper()) makes it later with the payment's date and the next
-- number.
--
-- WHILE A SHOP HAS NOT SWITCHED PAPERS ON NOTHING CHANGES. The trigger reads
-- the shop's one settings row by its key, finds none (or no on_since) and
-- returns: no row, no lock, no paper. Switching on is refused on every shop
-- until platform_private.papers_switch_open names it (section 3).
--
-- "Since papers were switched on" has one meaning everywhere: the time the
-- row was RECORDED (created_at), never the date typed on it.
--
-- Rows that get no paper (paper_due()): credit used on another charge, both
-- kinds of write-off, a reversal, a card hold placed or released, the row
-- that takes a kept deposit (its payment has the paper), tax withheld, a
-- chargeback, a refund marked "typed wrong" and the payment it undoes; and
-- every row of a Moto Mangos order, of an order whose customer withholds
-- tax, and of a payment recorded before the switch (its refund included).
--
-- Not in this part: reissue_document(), save_order_buyer(), undo_payment(),
-- what a customer's delete erases, the PDFs and the screens.
--
-- Locks (root CLAUDE.md, three new lines; documents-and-emails.md §5):
--   1. The counter's row (platform.document_counters) is the last lock of
--      all, after order_counters.
--   2. A transaction that needs two series takes all their counters first,
--      in the order of the kinds' letters, then of the year.
--   3. Making a missing paper takes the order's row first.
-- The trigger runs at the end of the payment's transaction, which holds the
-- order's row already (the ledger's one lock). Before the counters,
-- papers_make() takes the shop's row and the payments' rows FOR KEY SHARE
-- (what the papers' foreign keys take anyway), so nothing is locked after a
-- counter but the new papers' own rows. No advisory lock; no unit, product,
-- listing, coupon or customer row.
--
-- This migration's own locks: ALTER TABLE on platform.payments (a column
-- with a constant default and a check: no rewrite; the check is validated
-- under the lock by one pass over the table, which is small), CREATE TRIGGER
-- on it, and CREATE TABLE with foreign keys to payments, orders and tenants.
-- They are taken up front in the opening block under a 3-second
-- transaction-local lock timeout, so a wait fails with nothing kept (55P03)
-- and the migration can be run again. No top-level LOCK TABLE.
--
-- Written once for Supabase and Neon: no auth.*, no extension, no role
-- setting. Deploy order: none; nothing reads this before the screens.

-- 1. lock_timeout and the locks -------------------------------------------------------------
do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.payments in access exclusive mode;
  lock table platform.orders in share row exclusive mode;
  lock table platform.tenants in share row exclusive mode;
end
$$;

-- 2. The mark "typed wrong" ---------------------------------------------------------------------
-- Undo payment (part 2.2) writes one refund row with this mark. The trigger
-- and the missing list must know it today: such a row makes no credit note,
-- and the payment it undoes is on no list. Nothing writes it yet.
alter table platform.payments
  add column typed_wrong boolean not null default false,
  add constraint payments_typed_wrong_check check (not typed_wrong or kind = 'refund');

comment on column platform.payments.typed_wrong is
  'A refund row that undoes a payment typed wrong (Undo payment). It gets no paper, and the payment it names is not missing one.';

-- 3. Who may do what; the switch's one gate ----------------------------------------------------
-- documents-and-emails.md §2, "Who may do what".
create function platform_private.paper_roles(p_action text)
returns platform.platform_role[]
language sql
immutable
set search_path = ''
as $function$
  select case p_action
    -- An order's papers, a paper, and "Make paper" on the order.
    when 'read' then '{owner,manager,staff}'::platform.platform_role[]
    when 'make_missing' then '{owner,manager,staff}'::platform.platform_role[]
    -- The Papers page.
    when 'list' then '{owner,manager}'::platform.platform_role[]
    -- Seller's details, first numbers, switching papers on.
    when 'settings' then '{owner}'::platform.platform_role[]
    -- An unknown action is nobody's. Never null: my_tenant_ids(null) means
    -- every role.
    else '{}'::platform.platform_role[]
  end;
$function$;

revoke all on function platform_private.paper_roles(text)
  from public, anon, authenticated, service_role;
-- The read policies below call it as the reader.
grant execute on function platform_private.paper_roles(text) to authenticated;

-- THE ONE PLACE THAT DECIDES whether a shop may switch papers on. Empty:
-- refused on every shop, until Korn's answers are in. A shop is opened by
-- one row here, written by a migration (or, in a test, by the database's
-- owner). Nobody is granted anything on it.
create table platform_private.papers_switch_open (
  tenant_id uuid primary key references platform.tenants (id) on delete cascade,
  opened_at timestamptz not null default now()
);

comment on table platform_private.papers_switch_open is
  'The shops that may switch papers on. Empty until Korn''s answers are in; read only by platform_private.papers_switch_allowed().';

alter table platform_private.papers_switch_open enable row level security;
revoke all on table platform_private.papers_switch_open
  from public, anon, authenticated, service_role;

create function platform_private.papers_switch_allowed(p_tenant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1 from platform_private.papers_switch_open o where o.tenant_id = p_tenant_id);
$function$;

revoke all on function platform_private.papers_switch_allowed(uuid)
  from public, anon, authenticated, service_role;

-- The seven kinds of paper, in one place.
create function platform_private.paper_kinds()
returns text[]
language sql
immutable
set search_path = ''
as $function$
  select array['TI', 'RC', 'CN', 'RF', 'DP', 'DR', 'INV'];
$function$;

revoke all on function platform_private.paper_kinds()
  from public, anon, authenticated, service_role;

-- The letters of a shop's series: one entry per kind, 1 to 8 capital letters
-- or digits, and no two kinds with the same letters.
create function platform_private.document_letters_ok(p_letters jsonb)
returns boolean
language sql
immutable
set search_path = ''
as $function$
  select coalesce(
    jsonb_typeof(p_letters) = 'object'
    and (select count(*) from jsonb_object_keys(p_letters)) = 7
    and (
      select count(*) = 7 and count(distinct e.value) = 7
        and bool_and(
          jsonb_typeof(p_letters -> e.key) = 'string' and e.value ~ '^[A-Z0-9]{1,8}$')
      from jsonb_each_text(p_letters) e
      where e.key = any (platform_private.paper_kinds())),
    false);
$function$;

revoke all on function platform_private.document_letters_ok(jsonb)
  from public, anon, authenticated, service_role;

-- Text a paper can print: Latin letters (with accents) and Thai, digits,
-- spaces and common signs. Anything else (Cyrillic, Greek, Chinese, Arabic,
-- Japanese, Korean) would print as empty boxes, so the paper is not made.
-- By code point, with no regular expression.
create function platform_private.paper_text_ok(p_text text)
returns boolean
language sql
immutable
set search_path = ''
as $function$
  select not exists (
    select 1
    from string_to_table(coalesce(p_text, ''), null) c(ch)
    where not (
      ascii(c.ch) between 32 and 126        -- ASCII
      or ascii(c.ch) in (9, 10, 13)         -- tab and line ends (an address)
      or ascii(c.ch) between 160 and 591    -- Latin-1 and Latin Extended A, B
      or ascii(c.ch) between 3584 and 3711  -- Thai
      or ascii(c.ch) between 8192 and 8303  -- general punctuation
      or ascii(c.ch) between 8352 and 8383  -- currency signs
    ));
$function$;

revoke all on function platform_private.paper_text_ok(text)
  from public, anon, authenticated, service_role;

-- 4. The tables ---------------------------------------------------------------------------------
-- One row per shop, from the owner's first save. No row, or no on_since:
-- papers are off and nothing below runs.
create table platform.document_settings (
  tenant_id uuid primary key references platform.tenants (id) on delete cascade,
  legal_name text constraint document_settings_legal_name_check check (
    char_length(legal_name) between 1 and 200),
  address text constraint document_settings_address_check check (
    char_length(address) between 1 and 500),
  tax_id text constraint document_settings_tax_id_check check (
    char_length(tax_id) between 1 and 40),
  -- Head office or a branch number. PRINTED ONLY: it picks no series.
  branch text constraint document_settings_branch_check check (
    char_length(branch) between 1 and 60),
  vat_registered boolean not null default false,
  letters jsonb not null default
    '{"TI": "TI", "RC": "RC", "CN": "CN", "RF": "RF", "DP": "DP", "DR": "DR", "INV": "INV"}'::jsonb
    constraint document_settings_letters_check check (
      platform_private.document_letters_ok(letters)),
  -- The first number of a kind's first series, where the owner set one (to
  -- carry on from another system). Every later year starts at 1.
  first_numbers jsonb not null default '{}'::jsonb
    constraint document_settings_first_numbers_check check (
      jsonb_typeof(first_numbers) = 'object'),
  footer text constraint document_settings_footer_check check (
    char_length(footer) between 1 and 500),
  -- Since when papers are on. Set once; never emptied or moved.
  on_since timestamptz,
  on_by uuid,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint document_settings_on_together check ((on_since is null) = (on_by is null)),
  -- Papers that are on can print their seller.
  constraint document_settings_on_details check (
    on_since is null
    or (legal_name is not null and address is not null
      and (not vat_registered or (tax_id is not null and branch is not null))))
);

comment on table platform.document_settings is
  'A shop''s seller details, series letters and first numbers, and since when papers are on. Written only by platform.save_document_settings().';

create table platform.document_counters (
  tenant_id uuid not null references platform.tenants (id) on delete cascade,
  kind text not null constraint document_counters_kind_check check (
    kind in ('TI', 'RC', 'CN', 'RF', 'DP', 'DR', 'INV')),
  year integer not null constraint document_counters_year_check check (
    year between 1900 and 9999),
  next_number bigint not null constraint document_counters_next_number_check check (
    next_number >= 1),
  constraint document_counters_pkey primary key (tenant_id, kind, year)
);

comment on table platform.document_counters is
  'The next number of each series: one per shop, kind of paper and year. Its row is the last lock a transaction takes. Written only by platform_private.papers_make().';

create table platform.documents (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references platform.tenants (id) on delete cascade,
  order_id uuid not null,
  -- The order's customer when the paper was made: a PLAIN id, no key. A
  -- customer's delete erases by it; a merge leaves it as it was made.
  customer_id uuid,
  -- The ledger row the paper is for. Empty for an agreement or an invoice.
  payment_id uuid,
  kind text not null constraint documents_kind_check check (
    kind in ('TI', 'RC', 'CN', 'RF', 'DP', 'DR', 'INV')),
  year integer not null,
  number bigint not null constraint documents_number_check check (number >= 1),
  -- The number as printed: letters, year, number. "TI-2026-00042".
  code text not null constraint documents_code_check check (
    char_length(code) between 1 and 40),
  -- The paper's date: when the money was received, at the order's place.
  doc_date date not null,
  issued_at timestamptz not null,
  -- The payment row's currency. No key of its own to the shop's currency:
  -- the payment's (payments_currency_fkey) and the order's hold it already,
  -- and apps/platform/lib/tenant-settings.ts lists those keys by name.
  currency text not null,
  -- Minor units: the payment row's amount.
  total bigint not null constraint documents_total_check check (total > 0),
  -- Frozen: seller, buyer, lines, list prices, discounts, amounts, VAT per
  -- rate, method, plates, dates, and the figures of the paper a credit note
  -- names. Personal details are fields of their own in it.
  content jsonb not null constraint documents_content_check check (
    jsonb_typeof(content) = 'object'),
  template_version integer not null constraint documents_template_version_check check (
    template_version >= 1),
  status text not null default 'issued' constraint documents_status_check check (
    status in ('issued', 'canceled')),
  canceled_at timestamptz,
  canceled_by uuid,
  cancel_reason text constraint documents_cancel_reason_check check (
    char_length(cancel_reason) between 1 and 500),
  first_printed_at timestamptz,
  first_printed_by uuid,
  -- Personal details of a slip or an invoice were erased (a deleted customer).
  erased_at timestamptz,
  -- A credit note or refund receipt: the paper it corrects. A return slip:
  -- the deposit slip.
  corrects_document_id uuid,
  -- A paper made again: the one it replaces.
  replaces_document_id uuid,
  -- Who made it: empty when the payment's own transaction did, signed in or not.
  created_by uuid,
  created_at timestamptz not null default now(),
  constraint documents_tenant_id_id_key unique (tenant_id, id),
  -- The same number twice in a series is refused.
  constraint documents_number_key unique (tenant_id, kind, year, number),
  constraint documents_code_key unique (tenant_id, code),
  constraint documents_order_fkey foreign key (tenant_id, order_id)
    references platform.orders (tenant_id, id),
  constraint documents_payment_fkey foreign key (tenant_id, payment_id)
    references platform.payments (tenant_id, id),
  constraint documents_corrects_fkey foreign key (tenant_id, corrects_document_id)
    references platform.documents (tenant_id, id),
  constraint documents_replaces_fkey foreign key (tenant_id, replaces_document_id)
    references platform.documents (tenant_id, id),
  constraint documents_cancel_together check (
    (status = 'issued' and canceled_at is null and canceled_by is null
      and cancel_reason is null)
    or (status = 'canceled' and canceled_at is not null)),
  constraint documents_printed_together check (
    (first_printed_at is null) = (first_printed_by is null))
);

comment on table platform.documents is
  'A shop''s papers, each with its number and its frozen content. Written only by platform_private.papers_make(); three changes pass its guard: canceled once, first printed once, personal details erased.';
comment on column platform.documents.total is
  'Minor units of `currency`: the payment row''s amount.';

-- One live paper per ledger row.
create unique index documents_payment_live
  on platform.documents (payment_id) where status = 'issued' and payment_id is not null;
create index documents_payment on platform.documents (tenant_id, payment_id)
  where payment_id is not null;
create index documents_order on platform.documents (tenant_id, order_id);
create index documents_created on platform.documents (tenant_id, created_at, id);
create index documents_customer on platform.documents (tenant_id, customer_id)
  where customer_id is not null;
create index documents_corrects on platform.documents (tenant_id, corrects_document_id)
  where corrects_document_id is not null;
create index documents_replaces on platform.documents (tenant_id, replaces_document_id)
  where replaces_document_id is not null;

-- Per order, optional: who the papers are made out to.
create table platform.order_buyers (
  tenant_id uuid not null references platform.tenants (id) on delete cascade,
  order_id uuid not null,
  -- The order's customer when the details were saved: a PLAIN id, no key.
  -- Details saved for another customer than the order's are never printed.
  customer_id uuid,
  name text constraint order_buyers_name_check check (char_length(name) between 1 and 200),
  address text constraint order_buyers_address_check check (
    char_length(address) between 1 and 500),
  tax_id text constraint order_buyers_tax_id_check check (char_length(tax_id) between 1 and 40),
  branch text constraint order_buyers_branch_check check (char_length(branch) between 1 and 60),
  -- "This customer withholds tax": the order gets no papers.
  withholds_tax boolean not null default false,
  updated_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint order_buyers_pkey primary key (tenant_id, order_id),
  constraint order_buyers_order_fkey foreign key (tenant_id, order_id)
    references platform.orders (tenant_id, id)
);

comment on table platform.order_buyers is
  'Who an order''s papers are made out to, when it is not just the customer''s name. Written only by platform.save_order_buyer() (part 1.3).';

create index order_buyers_customer on platform.order_buyers (tenant_id, customer_id)
  where customer_id is not null;

-- 5. Row security and grants --------------------------------------------------------------------
alter table platform.document_settings enable row level security;
alter table platform.document_counters enable row level security;
alter table platform.documents enable row level security;
alter table platform.order_buyers enable row level security;

-- Owners read the seller's details. Owners, managers and staff read papers
-- and buyers. Mechanics and drivers: nothing. No signed-in user reads the
-- counters (the server may, as it may the order counter). Nobody writes any
-- of them directly, the server included.
create policy "Owners read document settings" on platform.document_settings
  for select to authenticated
  using (
    tenant_id = any ((
      select platform_private.my_tenant_ids(platform_private.paper_roles('settings'))
    )::uuid[])
  );
create policy "No signed-in user reads document counters" on platform.document_counters
  for select to authenticated
  using (false);
create policy "Owners, managers and staff read documents" on platform.documents
  for select to authenticated
  using (
    tenant_id = any ((
      select platform_private.my_tenant_ids(platform_private.paper_roles('read'))
    )::uuid[])
  );
create policy "Owners, managers and staff read order buyers" on platform.order_buyers
  for select to authenticated
  using (
    tenant_id = any ((
      select platform_private.my_tenant_ids(platform_private.paper_roles('read'))
    )::uuid[])
  );

revoke all on table platform.document_settings from public, anon, authenticated, service_role;
revoke all on table platform.document_counters from public, anon, authenticated, service_role;
revoke all on table platform.documents from public, anon, authenticated, service_role;
revoke all on table platform.order_buyers from public, anon, authenticated, service_role;
grant select on table platform.document_settings to authenticated, service_role;
grant select on table platform.document_counters to service_role;
grant select on table platform.documents to authenticated, service_role;
grant select on table platform.order_buyers to authenticated, service_role;

-- 6. The guards and the history -----------------------------------------------------------------
-- For every role, the service role and the database's owner.

-- Once on, papers can't be switched off, and a series that has begun keeps
-- its letters and its first number.
create function platform_private.document_settings_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_kind text;
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from platform.tenants t where t.id = old.tenant_id) then
      return old;
    end if;
    if old.on_since is not null then
      raise exception 'papers_on' using errcode = '42501',
        detail = 'Papers that are on are never switched off.';
    end if;
    return old;
  end if;
  if new.tenant_id is distinct from old.tenant_id then
    raise exception 'tenant_is_fixed' using errcode = '42501';
  end if;
  if old.on_since is not null and new.on_since is distinct from old.on_since then
    raise exception 'papers_on' using errcode = '42501',
      detail = 'Papers that are on are never switched off, and the moment stays.';
  end if;
  select c.kind into v_kind
  from platform.document_counters c
  where c.tenant_id = new.tenant_id
    and (new.letters ->> c.kind is distinct from old.letters ->> c.kind
      or new.first_numbers -> c.kind is distinct from old.first_numbers -> c.kind)
  order by c.kind
  limit 1;
  if found then
    raise exception 'series_started' using errcode = '42501',
      detail = format('The series %s has begun: its letters and first number stay.', v_kind);
  end if;
  return new;
end;
$function$;

-- A paper: canceled once, first printed once, erased. Nothing else, ever.
create function platform_private.documents_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_cancel constant text[] := array['status', 'canceled_at', 'canceled_by', 'cancel_reason'];
  v_printed constant text[] := array['first_printed_at', 'first_printed_by'];
  v_old jsonb;
  v_new jsonb;
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from platform.tenants t where t.id = old.tenant_id) then
      return old;
    end if;
    raise exception 'append_only' using errcode = '42501',
      detail = format('platform.%I is append-only', tg_table_name);
  end if;
  v_old := to_jsonb(old);
  v_new := to_jsonb(new);
  -- Canceled, once.
  if old.status = 'issued' and new.status = 'canceled'
    and (v_new - v_cancel) = (v_old - v_cancel)
  then
    return new;
  end if;
  -- First printed, once.
  if old.first_printed_at is null and new.first_printed_at is not null
    and (v_new - v_printed) = (v_old - v_printed)
  then
    return new;
  end if;
  -- The typed reason erased.
  if old.cancel_reason is not null and new.cancel_reason is null
    and (v_new - 'cancel_reason') = (v_old - 'cancel_reason')
  then
    return new;
  end if;
  -- Personal details erased, once: a slip or an invoice only. A paper issued
  -- for tax keeps what is printed on it.
  if old.kind in ('DP', 'DR', 'INV') and old.erased_at is null and new.erased_at is not null
    and (v_new - array['content', 'erased_at', 'cancel_reason'])
      = (v_old - array['content', 'erased_at', 'cancel_reason'])
    and (new.cancel_reason is null or new.cancel_reason is not distinct from old.cancel_reason)
  then
    return new;
  end if;
  raise exception 'append_only' using errcode = '42501',
    detail = format('platform.%I is append-only', tg_table_name);
end;
$function$;

revoke all on function platform_private.document_settings_guard()
  from public, anon, authenticated, service_role;
revoke all on function platform_private.documents_guard()
  from public, anon, authenticated, service_role;

create trigger document_settings_guard
before update or delete on platform.document_settings
for each row execute function platform_private.document_settings_guard();
create trigger documents_guard
before update or delete on platform.documents
for each row execute function platform_private.documents_guard();
create trigger documents_no_truncate
before truncate on platform.documents
for each statement execute function platform_private.ledger_no_truncate();
create trigger document_settings_no_truncate
before truncate on platform.document_settings
for each statement execute function platform_private.ledger_no_truncate();

-- THE HISTORY OF order_buyers AND documents STORES IDS ONLY. The shared
-- audit trigger copies whole rows, and these hold a customer's name, address
-- and tax ID. So they get their own: ids, the kind and number of a paper,
-- its state, and whether there is a reason; never a name, an address, a tax
-- ID, the frozen content or the reason's text.
create function platform_private.documents_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_before jsonb;
  v_after jsonb;
begin
  -- The whole tenant is being deleted: its audit rows go with it.
  if not exists (select 1 from platform.tenants t where t.id = new.tenant_id) then
    return null;
  end if;
  v_after := jsonb_build_object(
    'order_id', new.order_id, 'customer_id', new.customer_id, 'payment_id', new.payment_id,
    'kind', new.kind, 'code', new.code, 'status', new.status,
    'corrects_document_id', new.corrects_document_id,
    'replaces_document_id', new.replaces_document_id,
    'has_reason', new.cancel_reason is not null,
    'printed', new.first_printed_at is not null,
    'erased', new.erased_at is not null);
  if tg_op = 'UPDATE' then
    v_before := jsonb_build_object(
      'order_id', old.order_id, 'customer_id', old.customer_id, 'payment_id', old.payment_id,
      'kind', old.kind, 'code', old.code, 'status', old.status,
      'corrects_document_id', old.corrects_document_id,
      'replaces_document_id', old.replaces_document_id,
      'has_reason', old.cancel_reason is not null,
      'printed', old.first_printed_at is not null,
      'erased', old.erased_at is not null);
    select jsonb_object_agg(n.key, n.value), jsonb_object_agg(n.key, v_before -> n.key)
    into v_after, v_before
    from jsonb_each(v_after) n
    where n.value is distinct from v_before -> n.key;
    if v_after is null then
      return null;
    end if;
  else
    v_after := jsonb_strip_nulls(v_after);
  end if;
  insert into platform.audit_events (tenant_id, entity, entity_id, action, actor, before, after)
  values (
    new.tenant_id, 'documents', new.id::text, lower(tg_op),
    (select platform_private.app_uid()), v_before, v_after);
  return null;
end;
$function$;

create function platform_private.order_buyers_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_tenant uuid := case when tg_op = 'DELETE' then old.tenant_id else new.tenant_id end;
  v_order uuid := case when tg_op = 'DELETE' then old.order_id else new.order_id end;
  v_before jsonb;
  v_after jsonb;
begin
  if not exists (select 1 from platform.tenants t where t.id = v_tenant) then
    return null;
  end if;
  if tg_op <> 'INSERT' then
    v_before := jsonb_build_object(
      'order_id', old.order_id, 'customer_id', old.customer_id,
      'withholds_tax', old.withholds_tax);
  end if;
  if tg_op <> 'DELETE' then
    v_after := jsonb_build_object(
      'order_id', new.order_id, 'customer_id', new.customer_id,
      'withholds_tax', new.withholds_tax);
  end if;
  insert into platform.audit_events (tenant_id, entity, entity_id, action, actor, before, after)
  values (
    v_tenant, 'order_buyers', v_order::text, lower(tg_op),
    (select platform_private.app_uid()), v_before, v_after);
  return null;
end;
$function$;

revoke all on function platform_private.documents_audit()
  from public, anon, authenticated, service_role;
revoke all on function platform_private.order_buyers_audit()
  from public, anon, authenticated, service_role;

create trigger documents_audit
after insert or update on platform.documents
for each row execute function platform_private.documents_audit();
create trigger order_buyers_audit
after insert or update or delete on platform.order_buyers
for each row execute function platform_private.order_buyers_audit();
-- The seller's details are the shop's own: the shared audit, whole rows.
create trigger document_settings_audit
after insert or update on platform.document_settings
for each row execute function platform_private.audit_row('tenant_id');

-- 7. What a paper is made of --------------------------------------------------------------------

-- WHICH PAPER A LEDGER ROW IS DUE, the one place that says so. Answers a
-- kind ('TI', 'RC', 'CN', 'RF', 'DP', 'DR'), or in small letters why the row
-- gets none: 'before_switch', 'none' (the kind of row never has one),
-- 'undone', 'marketplace', 'withholds_tax'. It does not look whether the
-- paper exists.
--
-- The kind of paper follows the sale, not the shop: a payment with no VAT
-- rate above 0% in it gets a receipt, from a registered shop too. A refund
-- follows the paper it corrects (a receipt's refund stays a refund receipt
-- after the shop registers); a return slip follows the deposit's slip.
create function platform_private.paper_due(p_tenant_id uuid, p_payment_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_row platform.payments%rowtype;
  v_on timestamptz;
  v_registered boolean;
  v_channel text;
  v_of text;
begin
  select * into v_row from platform.payments p
  where p.tenant_id = p_tenant_id and p.id = p_payment_id;
  if not found then
    return 'none';
  end if;
  select s.on_since, s.vat_registered into v_on, v_registered
  from platform.document_settings s where s.tenant_id = p_tenant_id;
  if v_on is null or v_row.created_at < v_on then
    return 'before_switch';
  end if;
  if v_row.kind not in ('payment', 'refund', 'deposit_in', 'deposit_out')
    or (v_row.kind = 'refund' and v_row.typed_wrong)
  then
    return 'none';
  end if;
  if v_row.kind = 'payment' and exists (
    select 1 from platform.payments u
    where u.tenant_id = p_tenant_id and u.refunds_payment_id = v_row.id
      and u.kind = 'refund' and u.typed_wrong
  ) then
    return 'undone';
  end if;
  select o.channel into v_channel from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = v_row.order_id;
  if v_channel = 'marketplace' then
    return 'marketplace';
  end if;
  if exists (
    select 1 from platform.order_buyers b
    where b.tenant_id = p_tenant_id and b.order_id = v_row.order_id and b.withholds_tax
  ) then
    return 'withholds_tax';
  end if;

  if v_row.kind = 'payment' then
    return case
      when v_registered and exists (
        select 1 from jsonb_array_elements(coalesce(v_row.rate_groups, '[]'::jsonb)) g(value)
        where (g.value ->> 'rate_bp')::integer > 0 and (g.value ->> 'gross')::bigint > 0)
      then 'TI' else 'RC'
    end;
  end if;
  if v_row.kind = 'deposit_in' then
    return 'DP';
  end if;

  -- A refund, or a deposit given back: by the paper of the row it names,
  -- else by what that row is due.
  select d.kind into v_of
  from platform.documents d
  where d.tenant_id = p_tenant_id
    and d.payment_id = coalesce(v_row.refunds_payment_id, v_row.deposit_source_id)
    and d.kind in ('TI', 'RC', 'DP')
  order by (d.status = 'issued') desc, d.created_at desc, d.id
  limit 1;
  if not found then
    v_of := platform_private.paper_due(
      p_tenant_id, coalesce(v_row.refunds_payment_id, v_row.deposit_source_id));
  end if;
  return case
    when v_row.kind = 'refund' and v_of = 'TI' then 'CN'
    when v_row.kind = 'refund' and v_of = 'RC' then 'RF'
    when v_row.kind = 'deposit_out' and v_of = 'DP' then 'DR'
    -- The row it names gets no paper (recorded before the switch, a card
    -- hold): neither does this one, for the same reason.
    when v_of in ('before_switch', 'undone', 'marketplace', 'withholds_tax') then v_of
    else 'none'
  end;
end;
$function$;

revoke all on function platform_private.paper_due(uuid, uuid)
  from public, anon, authenticated, service_role;

-- WHO A PAPER IS MADE OUT TO: the order's own details (order_buyers), else
-- the customer's name, else nobody (a walk-in customer; the paper prints
-- those words). Details saved for another customer than the order's are not
-- used, unless that customer was merged into the order's.
create function platform_private.paper_buyer(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_customer_id uuid;
  v_customer_name text;
  v_buyer platform.order_buyers%rowtype;
  v_at uuid;
  v_hops integer := 0;
  v_own boolean := false;
begin
  select o.customer_id, c.full_name into v_customer_id, v_customer_name
  from platform.orders o
  left join platform.customers c on c.tenant_id = o.tenant_id and c.id = o.customer_id
  where o.tenant_id = p_tenant_id and o.id = p_order_id;
  select * into v_buyer from platform.order_buyers b
  where b.tenant_id = p_tenant_id and b.order_id = p_order_id;
  if found then
    -- Saved for nobody, or for the order's customer, or for one merged into them.
    v_at := v_buyer.customer_id;
    v_own := v_at is null or v_at = v_customer_id;
    while not v_own and v_at is not null and v_hops < 20 loop
      select c.merged_into_id into v_at from platform.customers c
      where c.tenant_id = p_tenant_id and c.id = v_at;
      v_own := v_at is not null and v_at = v_customer_id;
      v_hops := v_hops + 1;
    end loop;
  end if;
  if v_own and coalesce(
    nullif(btrim(v_buyer.name), ''), v_buyer.address, v_buyer.tax_id, v_buyer.branch)
    is not null
  then
    return jsonb_strip_nulls(jsonb_build_object(
      'source', 'order',
      'name', coalesce(nullif(btrim(v_buyer.name), ''), v_customer_name),
      'address', v_buyer.address, 'tax_id', v_buyer.tax_id, 'branch', v_buyer.branch));
  end if;
  if v_customer_name is not null then
    return jsonb_build_object('source', 'customer', 'name', v_customer_name);
  end if;
  return jsonb_build_object('source', 'walk_in', 'name', null);
end;
$function$;

revoke all on function platform_private.paper_buyer(uuid, uuid)
  from public, anon, authenticated, service_role;

-- THE FROZEN CONTENT of the paper of one ledger row (MONEY). Reads only.
-- Raises, and so leaves the paper missing, rather than freeze anything that
-- does not add up or can't be printed:
--   paper_no_place          the order has no place, so the paper has no date
--   paper_sum_mismatch      the row's rate groups do not add up to its amount
--   paper_vat_unregistered  VAT on a paper of a shop that is not registered
--   paper_lines_mismatch    its allocations are more than its amount
--   paper_invoice_missing   a credit note with no paper to name
--   paper_name_unprintable  the buyer's details in letters a paper can't print
--   paper_text_unprintable  anything else in such letters
--
-- THE LINES, the second check's rule, word for word: "A payment's lines come
-- only from the allocations written with it (reason receipt, or refund for a
-- refund), never from later ones. What they don't cover is 'Paid in
-- advance'." Only record_payment() writes a 'receipt' row and only
-- record_refund() a 'refund' row, each with its payment. So a paper made at
-- once and one made after a cancel have the same lines. Money on no charge
-- has a line of its own: rest 'advance', or on a refund 'returned'.
create function platform_private.paper_content(
  p_tenant_id uuid,
  p_payment_id uuid,
  p_kind text
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_row platform.payments%rowtype;
  v_set platform.document_settings%rowtype;
  v_order record;
  v_zone text;
  v_buyer jsonb;
  v_rates jsonb;
  v_vat bigint;
  v_gross bigint;
  v_lines jsonb;
  v_placed bigint;
  v_of platform.documents%rowtype;
  v_earlier_net bigint;
  v_earlier jsonb;
  v_corrects jsonb;
  v_from_deposit jsonb;
  v_content jsonb;
begin
  select * into strict v_row from platform.payments p
  where p.tenant_id = p_tenant_id and p.id = p_payment_id;
  select * into strict v_set from platform.document_settings s
  where s.tenant_id = p_tenant_id;
  select o.id, o.code, o.number, o.channel into strict v_order from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = v_row.order_id;

  -- The paper's date: when the money was received, at the order's place
  -- (the cash close's own place and day).
  select l.timezone into v_zone from platform.locations l
  where l.tenant_id = p_tenant_id
    and l.id = platform_private.cash_location(p_tenant_id, v_row.order_id);
  if v_zone is null then
    raise exception 'paper_no_place' using errcode = 'P0001';
  end if;

  -- VAT per rate: the row's own stored groups, as whole numbers. A slip has none.
  select coalesce(jsonb_agg(
      jsonb_build_object(
        'rate_bp', (g.value ->> 'rate_bp')::integer,
        'gross', (g.value ->> 'gross')::bigint,
        'net', (g.value ->> 'net')::bigint,
        'vat', (g.value ->> 'vat')::bigint)
      order by (g.value ->> 'rate_bp')::integer nulls last),
      '[]'::jsonb),
    coalesce(sum((g.value ->> 'vat')::bigint), 0),
    coalesce(sum((g.value ->> 'gross')::bigint), 0)
  into v_rates, v_vat, v_gross
  from jsonb_array_elements(
    case when p_kind in ('DP', 'DR') then '[]'::jsonb
      else coalesce(v_row.rate_groups, '[]'::jsonb) end) g(value);
  if jsonb_array_length(v_rates) > 0 and v_gross <> v_row.amount then
    raise exception 'paper_sum_mismatch' using errcode = 'P0001';
  end if;
  if v_vat <> 0 and (p_kind in ('RC', 'RF') or not v_set.vat_registered) then
    raise exception 'paper_vat_unregistered' using errcode = 'P0001';
  end if;

  -- The lines: one per charge, with the amount it got; what stands under it
  -- (the product, plates, dates, list price and discount) is copied now.
  if p_kind in ('DP', 'DR') then
    v_lines := '[]'::jsonb;
  else
    select coalesce(jsonb_agg(x.line order by x.seq, x.charge_id), '[]'::jsonb),
      coalesce(sum(x.amount), 0)
    into v_lines, v_placed
    from (
      select c.seq, c.id as charge_id, w.amount,
        jsonb_build_object(
          'charge_id', c.id, 'kind', c.kind, 'amount', w.amount,
          'rates', (
            select coalesce(jsonb_agg(
              jsonb_build_object('rate_bp', r.rate_bp, 'gross', r.gross)
              order by r.rate_bp nulls last), '[]'::jsonb)
            from (
              select t.rate_bp, sum(t.gross)::bigint as gross
              from (
                select (g.value ->> 'rate_bp')::integer as rate_bp,
                  abs((g.value ->> 'gross')::bigint) as gross
                from platform.payment_allocations a2,
                  jsonb_array_elements(a2.rate_groups) g(value)
                where a2.tenant_id = p_tenant_id and a2.payment_id = v_row.id
                  and a2.charge_id = c.id and a2.reason = w.reason
                union all
                -- What the groups leave of the amount carries no rate.
                select null::integer, w.amount - coalesce((
                  select sum(abs((g.value ->> 'gross')::bigint))
                  from platform.payment_allocations a3,
                    jsonb_array_elements(a3.rate_groups) g(value)
                  where a3.tenant_id = p_tenant_id and a3.payment_id = v_row.id
                    and a3.charge_id = c.id and a3.reason = w.reason), 0)
              ) t
              group by t.rate_bp
              having sum(t.gross) <> 0
            ) r),
          'items', (
            select coalesce(jsonb_agg(
              jsonb_strip_nulls(jsonb_build_object(
                'kind', l.kind, 'product_id', l.product_id, 'product_name', pr.name,
                'product_type', l.product_type, 'rental_id', l.rental_id,
                'plates', (
                  select jsonb_agg(distinct coalesce(u.plate, u.label))
                  from platform.reservations v
                  join platform.unit_blocks k
                    on k.tenant_id = p_tenant_id and k.reservation_id = v.id
                  join platform.units u on u.tenant_id = p_tenant_id and u.id = k.unit_id
                  where v.tenant_id = p_tenant_id and v.rental_id = l.rental_id
                    and coalesce(u.plate, u.label) is not null),
                'period_start', l.period_start, 'period_end', l.period_end,
                'quantity', l.quantity, 'list_price', l.list_price,
                'discount_total', l.discount_total, 'amount', l.amount,
                'tax_rate_bp', l.tax_rate_bp, 'tax_inclusive', l.tax_inclusive,
                'tax_amount', l.tax_amount))
              order by l.position, l.id), '[]'::jsonb)
            from platform.order_lines l
            left join platform.products pr
              on pr.tenant_id = p_tenant_id and pr.id = l.product_id
            where l.tenant_id = p_tenant_id and l.charge_id = c.id)) as line
      from (
        select a.charge_id, a.reason,
          (case when v_row.kind = 'refund' then -1 else 1 end * sum(a.amount))::bigint
            as amount
        from platform.payment_allocations a
        where a.tenant_id = p_tenant_id and a.payment_id = v_row.id
          and a.reason = case when v_row.kind = 'refund' then 'refund' else 'receipt' end
        group by a.charge_id, a.reason
      ) w
      join platform.order_charges c on c.tenant_id = p_tenant_id and c.id = w.charge_id
    ) x;
    if v_placed > v_row.amount or exists (
      select 1 from jsonb_array_elements(v_lines) l(value)
      where (l.value ->> 'amount')::bigint <= 0
    ) then
      raise exception 'paper_lines_mismatch' using errcode = 'P0001';
    end if;
    if v_placed < v_row.amount then
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'rest', case when v_row.kind = 'refund' then 'returned' else 'advance' end,
        'amount', v_row.amount - v_placed));
    end if;
  end if;

  -- The paper this one names, and its figures.
  if p_kind in ('CN', 'RF', 'DR') then
    select * into v_of from platform.documents d
    where d.tenant_id = p_tenant_id and d.status = 'issued'
      and d.payment_id = coalesce(v_row.refunds_payment_id, v_row.deposit_source_id)
      and d.kind = case p_kind when 'CN' then 'TI' when 'RF' then 'RC' else 'DP' end;
    if not found then
      raise exception 'paper_invoice_missing' using errcode = 'P0001';
    end if;
    if p_kind = 'DR' then
      v_corrects := jsonb_build_object(
        'document_id', v_of.id, 'code', v_of.code, 'kind', v_of.kind, 'date', v_of.doc_date,
        'total', v_of.total);
    else
      -- A second note on one invoice starts from what the first one left
      -- (until Korn 17 is answered), and names the earlier notes.
      select coalesce(sum((e.content ->> 'before_vat')::bigint), 0),
        coalesce(jsonb_agg(e.code order by e.year, e.number), '[]'::jsonb)
      into v_earlier_net, v_earlier
      from platform.documents e
      where e.tenant_id = p_tenant_id and e.corrects_document_id = v_of.id
        and e.status = 'issued' and e.kind in ('CN', 'RF');
      v_corrects := jsonb_build_object(
        'document_id', v_of.id, 'code', v_of.code, 'kind', v_of.kind, 'date', v_of.doc_date,
        'total', v_of.total,
        'before_vat', (v_of.content ->> 'before_vat')::bigint,
        'invoice_vat', (v_of.content ->> 'vat')::bigint,
        'original_value', (v_of.content ->> 'before_vat')::bigint - v_earlier_net,
        'difference', v_row.amount - v_vat,
        'right_value', (v_of.content ->> 'before_vat')::bigint - v_earlier_net
          - (v_row.amount - v_vat),
        'vat', v_vat,
        'earlier', v_earlier);
    end if;
  end if;

  -- Paid from the deposit: the slip of the deposit it was kept from.
  if v_row.kind = 'payment' and v_row.capture_id is not null then
    select jsonb_strip_nulls(jsonb_build_object(
      'payment_id', k.deposit_source_id, 'document_id', d.id, 'code', d.code))
    into v_from_deposit
    from platform.payments k
    left join platform.documents d
      on d.tenant_id = p_tenant_id and d.payment_id = k.deposit_source_id
      and d.kind = 'DP' and d.status = 'issued'
    where k.tenant_id = p_tenant_id and k.id = v_row.capture_id;
  end if;

  v_buyer := platform_private.paper_buyer(p_tenant_id, v_row.order_id);
  if not platform_private.paper_text_ok(v_buyer::text) then
    raise exception 'paper_name_unprintable' using errcode = 'P0001';
  end if;

  v_content := jsonb_build_object(
    'seller', jsonb_strip_nulls(jsonb_build_object(
      'legal_name', v_set.legal_name, 'address', v_set.address, 'tax_id', v_set.tax_id,
      'branch', v_set.branch, 'vat_registered', v_set.vat_registered,
      'footer', v_set.footer)),
    'buyer', v_buyer,
    'order', jsonb_build_object('id', v_order.id, 'code', v_order.code, 'number', v_order.number),
    'payment', jsonb_strip_nulls(jsonb_build_object(
      'id', v_row.id, 'kind', v_row.kind, 'method', v_row.method,
      'received_at', v_row.received_at, 'receipt_ref', v_row.receipt_ref)),
    'date', (v_row.received_at at time zone v_zone)::date,
    'timezone', v_zone,
    'currency', v_row.currency,
    'lines', v_lines,
    'rates', v_rates,
    'total', v_row.amount,
    'before_vat', v_row.amount - v_vat,
    'vat', v_vat)
    || case when v_corrects is null then '{}'::jsonb
         else jsonb_build_object('corrects', v_corrects) end
    || case when v_from_deposit is null then '{}'::jsonb
         else jsonb_build_object('from_deposit', v_from_deposit) end
    -- The end of the refund rule: its VAT follows the invoice; for a look.
    || case when v_row.vat_from_invoice then jsonb_build_object('look', true)
         else '{}'::jsonb end;
  if not platform_private.paper_text_ok(v_content::text) then
    raise exception 'paper_text_unprintable' using errcode = 'P0001';
  end if;
  return v_content;
end;
$function$;

revoke all on function platform_private.paper_content(uuid, uuid, text)
  from public, anon, authenticated, service_role;

-- 8. Numbers and rows; the trigger (MONEY) ------------------------------------------------------

-- Makes the papers of some ledger rows of ONE order, in one step. The caller
-- holds the order's row. Raises when any of them can't be made; the caller's
-- block undoes all of it, numbers included.
--
-- How a number is taken: one statement adds to the counter's row and returns
-- it. A second transaction waits there for the first one's commit, then gets
-- the next number. All the counters this call needs are taken first, in the
-- order of the kinds' letters and then of the year (a refund over two
-- payments can need CN and RF), each once for all its papers.
--
-- The year is that of the paper's date. A series that is the first of its
-- kind in the shop starts at the owner's first number; any other at 1.
--
-- It has NO lock timeout of its own, on purpose: it runs under its caller's,
-- 2 seconds in the trigger and 6 in make_missing_paper().
create function platform_private.papers_make(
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
  v_next jsonb := '{}'::jsonb;
  v_first bigint;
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

  -- What the papers' keys take, before any counter.
  perform 1 from platform.tenants t where t.id = p_tenant_id for key share;
  perform 1 from platform.payments p
  where p.tenant_id = p_tenant_id and p.id = any (p_payment_ids)
  order by p.id
  for key share;

  -- The counters, all first, in the order of the letters.
  for v_one in
    select t.value ->> 'kind' as kind, (t.value ->> 'year')::integer as year,
      count(*) as papers
    from jsonb_array_elements(v_todo) t(value)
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
      issued_at, currency, total, content, template_version, corrects_document_id,
      created_by)
    values (
      p_tenant_id, p_order_id, v_customer_id, v_one.id, v_one.kind, v_one.year, v_number,
      v_code, v_one.doc_date, v_one.received_at, v_one.currency, v_one.amount, v_content,
      1, (v_content -> 'corrects' ->> 'document_id')::uuid, p_by)
    returning id into v_id;
    v_made := v_made || jsonb_build_object(
      'document_id', v_id, 'code', v_code, 'kind', v_one.kind, 'payment_id', v_one.id);
  end loop;
  return v_made;
end;
$function$;

revoke all on function platform_private.papers_make(uuid, uuid, uuid[], uuid)
  from public, anon, authenticated, service_role;

-- THE TRIGGER, at the end of the payment's transaction: it runs last because
-- the lines come from the allocations, which are written after the payment.
-- It sees every writer of platform.payments.
--
-- The first row of a transaction makes the papers of every row the
-- transaction wrote on that order (a refund can be several rows), so that
-- all their counters are taken first and in order. The rows after it find
-- their paper made, and do nothing. A repeated call inserts no payment, so
-- it makes no second paper.
--
-- THE CHECK'S RULE: the inner block has this function's own 2-second lock
-- timeout (the ledger functions' 6 seconds do not reach the end of the
-- transaction). If it fails, for any reason, the block is undone, number
-- included, and the payment stays. The rows after it are not tried again
-- (the transaction-local platform.paper_failed names the order): a credit
-- note is never made beside an invoice that is missing.
create function platform_private.issue_payment_paper()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '2s'
as $function$
declare
  v_on timestamptz;
  v_ids uuid[];
begin
  -- Papers off: nothing. One read by the settings' key; no lock.
  select s.on_since into v_on from platform.document_settings s
  where s.tenant_id = new.tenant_id;
  if v_on is null or new.created_at < v_on then
    return null;
  end if;
  if new.kind not in ('payment', 'refund', 'deposit_in', 'deposit_out')
    or current_setting('platform.paper_failed', true) = new.order_id::text
    or exists (
      select 1 from platform.documents d
      where d.tenant_id = new.tenant_id and d.payment_id = new.id)
  then
    return null;
  end if;
  begin
    -- Every row this transaction wrote on the order that is due a paper and
    -- has none.
    select array_agg(p.id) into v_ids
    from platform.payments p
    where p.tenant_id = new.tenant_id and p.order_id = new.order_id
      and (p.id = new.id or p.created_at = new.created_at)
      and p.created_at >= v_on
      and p.kind in ('payment', 'refund', 'deposit_in', 'deposit_out')
      and not exists (
        select 1 from platform.documents d
        where d.tenant_id = p.tenant_id and d.payment_id = p.id)
      and platform_private.paper_due(p.tenant_id, p.id) = any (platform_private.paper_kinds());
    if v_ids is not null then
      perform platform_private.papers_make(new.tenant_id, new.order_id, v_ids, null);
    end if;
  exception
    -- "others" does not take a cancel, so it is named: a cancel that lands
    -- while the paper waits must not undo the payment either. (At a commit
    -- Postgres runs no statement timeout; the 2 seconds above are the clock.)
    when query_canceled or others then
      -- The payment stays. The paper is missing, which is worked out
      -- (papers_missing()), not written down here.
      perform set_config('platform.paper_failed', new.order_id::text, true);
  end;
  return null;
end;
$function$;

revoke all on function platform_private.issue_payment_paper()
  from public, anon, authenticated, service_role;

create constraint trigger payments_paper
after insert on platform.payments
deferrable initially deferred
for each row execute function platform_private.issue_payment_paper();

-- 9. Missing papers -----------------------------------------------------------------------------
-- "MISSING" IS WORKED OUT, NOT STORED: a row recorded since the switch that
-- is due a paper (paper_due()), has none, and was not undone. One order's,
-- or with no order the whole shop's.
create function platform_private.papers_missing(p_tenant_id uuid, p_order_id uuid)
returns table (payment_id uuid, order_id uuid, kind text)
language sql
stable
security definer
set search_path = ''
as $function$
  select p.id, p.order_id, x.due
  from platform.payments p
  join platform.document_settings s on s.tenant_id = p.tenant_id
  cross join lateral (select platform_private.paper_due(p.tenant_id, p.id) as due) x
  where p.tenant_id = p_tenant_id
    and (p_order_id is null or p.order_id = p_order_id)
    and p.created_at >= s.on_since
    and p.kind in ('payment', 'refund', 'deposit_in', 'deposit_out')
    and not exists (
      select 1 from platform.documents d
      where d.tenant_id = p.tenant_id and d.payment_id = p.id)
    and x.due = any (platform_private.paper_kinds());
$function$;

revoke all on function platform_private.papers_missing(uuid, uuid)
  from public, anon, authenticated, service_role;

-- "Make paper": owner, manager, and staff on the order (a customer at the
-- counter should not leave without a paper because no manager is there).
-- The paper gets the payment's date and the next number of that date's year.
-- If a payment and its refund both miss a paper, the payment's is made
-- first, whichever was pressed.
--
-- Answers { ok: true, documents: [{ document_id, code, kind, payment_id }] }
-- or { ok: false, reason }: not_allowed, not_found, not_missing, or
-- paper_failed with `why` (one of paper_content()'s words, or the error's
-- code: 55P03 when a lock was not had in time). Nothing is kept of a call
-- that fails.
--
-- Locks: the order's row first (FOR NO KEY UPDATE), then as papers_make().
create function platform.make_missing_paper(p_tenant_id uuid, p_payment_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_me uuid := (select platform_private.app_uid());
  v_role text := platform_private.read_role(p_tenant_id);
  v_order_id uuid;
  v_of uuid;
  v_ids uuid[];
  v_made jsonb;
  v_why text;
begin
  if p_tenant_id is null or p_payment_id is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_role is null or (v_role <> 'service_role'
    and v_role <> all (platform_private.paper_roles('make_missing')::text[]))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  select p.order_id, coalesce(p.refunds_payment_id, p.deposit_source_id)
  into v_order_id, v_of
  from platform.payments p
  where p.tenant_id = p_tenant_id and p.id = p_payment_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  perform 1 from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = v_order_id
  for no key update;

  -- Read under it: is it missing, and is the paper it names missing too?
  select array_agg(m.payment_id order by (m.payment_id = p_payment_id))
  into v_ids
  from platform_private.papers_missing(p_tenant_id, v_order_id) m
  where m.payment_id in (p_payment_id, v_of);
  if v_ids is null or p_payment_id <> all (v_ids) then
    return jsonb_build_object('ok', false, 'reason', 'not_missing');
  end if;

  begin
    v_made := platform_private.papers_make(p_tenant_id, v_order_id, v_ids, v_me);
  exception
    when others then
      v_why := case when sqlstate = 'P0001' then sqlerrm else sqlstate end;
      return jsonb_build_object('ok', false, 'reason', 'paper_failed', 'why', v_why);
  end;
  return jsonb_build_object('ok', true, 'documents', v_made);
end;
$function$;

revoke all on function platform.make_missing_paper(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.make_missing_paper(uuid, uuid)
  to authenticated, service_role;

-- 10. The reads ---------------------------------------------------------------------------------
-- Stable, no lock, nothing written. Each checks the caller inside; mechanics
-- and drivers get nothing.

-- An order's papers, and for each ledger row that could have one where it
-- stands: 'made', 'missing', or why there is none ('before_switch', 'none',
-- 'undone', 'marketplace', 'withholds_tax').
create function platform.order_documents(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_role text := platform_private.read_role(p_tenant_id);
  v_on timestamptz;
  v_channel text;
begin
  if v_role is null or (v_role <> 'service_role'
    and v_role <> all (platform_private.paper_roles('read')::text[]))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  select o.channel into v_channel from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  select s.on_since into v_on from platform.document_settings s
  where s.tenant_id = p_tenant_id;

  return jsonb_build_object(
    'ok', true,
    'on', v_on is not null,
    'on_since', v_on,
    -- Why the whole order gets no papers, if it gets none.
    'no_papers', case
      when v_on is null then null
      when v_channel = 'marketplace' then 'marketplace'
      when exists (
        select 1 from platform.order_buyers b
        where b.tenant_id = p_tenant_id and b.order_id = p_order_id and b.withholds_tax)
      then 'withholds_tax'
    end,
    -- Who the next paper would be made out to.
    'buyer', platform_private.paper_buyer(p_tenant_id, p_order_id),
    'documents', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'document_id', d.id, 'kind', d.kind, 'code', d.code, 'date', d.doc_date,
          'total', d.total, 'currency', d.currency, 'status', d.status,
          'payment_id', d.payment_id,
          'corrects_document_id', d.corrects_document_id,
          'replaces_document_id', d.replaces_document_id,
          'first_printed_at', d.first_printed_at,
          'look', coalesce((d.content ->> 'look')::boolean, false))
        order by d.created_at, (d.kind in ('CN', 'RF', 'DR')), d.kind, d.number)
      from platform.documents d
      where d.tenant_id = p_tenant_id and d.order_id = p_order_id), '[]'::jsonb),
    'payments', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'payment_id', p.id, 'payment_kind', p.kind, 'amount', p.amount,
          'received_at', p.received_at,
          'paper', case
            when x.due = 'undone' then 'undone'
            when d.id is not null then 'made'
            when x.due = any (platform_private.paper_kinds()) then 'missing'
            else x.due
          end,
          'kind', case
            when d.id is not null then d.kind
            when x.due = any (platform_private.paper_kinds()) then x.due
          end,
          'document_id', d.id, 'code', d.code)
        order by p.created_at, p.received_at, p.id)
      from platform.payments p
      cross join lateral (select platform_private.paper_due(p.tenant_id, p.id) as due) x
      left join lateral (
        select e.id, e.kind, e.code from platform.documents e
        where e.tenant_id = p.tenant_id and e.payment_id = p.id
        order by (e.status = 'issued') desc, e.created_at desc, e.id
        limit 1
      ) d on true
      where p.tenant_id = p_tenant_id and p.order_id = p_order_id
        and p.kind in ('payment', 'refund', 'deposit_in', 'deposit_out')), '[]'::jsonb));
end;
$function$;

revoke all on function platform.order_documents(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.order_documents(uuid, uuid) to authenticated, service_role;

-- One paper, whole, with its frozen content: what the PDF prints.
create function platform.document_view(p_tenant_id uuid, p_document_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_role text := platform_private.read_role(p_tenant_id);
  v_doc jsonb;
begin
  if v_role is null or (v_role <> 'service_role'
    and v_role <> all (platform_private.paper_roles('read')::text[]))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  select to_jsonb(d) || jsonb_build_object(
    'corrects_code', (
      select c.code from platform.documents c
      where c.tenant_id = p_tenant_id and c.id = d.corrects_document_id),
    'replaces_code', (
      select r.code from platform.documents r
      where r.tenant_id = p_tenant_id and r.id = d.replaces_document_id),
    'replaced_by_code', (
      select n.code from platform.documents n
      where n.tenant_id = p_tenant_id and n.replaces_document_id = d.id
      order by n.created_at desc limit 1))
  into v_doc
  from platform.documents d
  where d.tenant_id = p_tenant_id and d.id = p_document_id;
  if v_doc is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object('ok', true, 'document', v_doc);
end;
$function$;

revoke all on function platform.document_view(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.document_view(uuid, uuid) to authenticated, service_role;

-- The Papers page: owner and manager.
--
-- p_filters, all optional:
--   "kind"    one of the seven kinds
--   "status"  'issued' or 'canceled'
--   "from", "to"  the paper's date, as "2026-12-31", both ends included
--   "limit"   1 to 200; 50 when absent
--   "before"  the `next` of the page before: { "at", "id" }
-- Any other key, or a value of another shape, raises invalid_request.
--
-- Answers { ok, on, documents (newest first), next, missing, look }.
-- `missing`: every ledger row since the switch that is due a paper and has
-- none (papers_missing()), with "Make paper" beside each. `look`: refunds
-- whose VAT follows their payment's invoice (the end of the refund rule).
-- Neither is filtered or paged.
create function platform.papers_list(p_tenant_id uuid, p_filters jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_role text := platform_private.read_role(p_tenant_id);
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_key text;
  v_kind text;
  v_status text;
  v_from date;
  v_to date;
  v_limit integer;
  v_before_at timestamptz;
  v_before_id uuid;
  v_on timestamptz;
  v_rows jsonb;
  v_next jsonb;
begin
  if p_tenant_id is null or jsonb_typeof(v_filters) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_filters) loop
    if v_key not in ('kind', 'status', 'from', 'to', 'limit', 'before') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if (v_filters ? 'kind' and jsonb_typeof(v_filters -> 'kind') <> 'string')
    or (v_filters ? 'status' and jsonb_typeof(v_filters -> 'status') <> 'string')
    or (v_filters ? 'before' and jsonb_typeof(v_filters -> 'before') not in ('object', 'null'))
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_kind := v_filters ->> 'kind';
  v_status := v_filters ->> 'status';
  v_from := platform_private.json_day(v_filters, 'from', 'invalid_request');
  v_to := platform_private.json_day(v_filters, 'to', 'invalid_request');
  v_limit := case when v_filters ? 'limit' then coalesce(
    platform_private.json_int_between(v_filters, 'limit', 1, 200, 'invalid_request'), 50)
    else 50 end;
  if jsonb_typeof(v_filters -> 'before') = 'object' then
    v_before_at := platform_private.json_time(v_filters -> 'before', 'at', 'invalid_request');
    v_before_id := platform_private.json_uuid(v_filters -> 'before', 'id', 'invalid_request');
    if v_before_at is null or v_before_id is null then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  if v_kind <> all (platform_private.paper_kinds())
    or v_status not in ('issued', 'canceled')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  if v_role is null or (v_role <> 'service_role'
    and v_role <> all (platform_private.paper_roles('list')::text[]))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  select s.on_since into v_on from platform.document_settings s
  where s.tenant_id = p_tenant_id;

  select coalesce(jsonb_agg(r.row order by r.created_at desc, r.id desc), '[]'::jsonb)
  into v_rows
  from (
    select d.created_at, d.id,
      jsonb_build_object(
        'document_id', d.id, 'kind', d.kind, 'code', d.code, 'date', d.doc_date,
        'total', d.total, 'currency', d.currency, 'status', d.status,
        'vat', (d.content ->> 'vat')::bigint,
        'order_id', d.order_id, 'order_code', d.content -> 'order' ->> 'code',
        'payment_id', d.payment_id, 'buyer_name', d.content -> 'buyer' ->> 'name',
        'corrects_code', d.content -> 'corrects' ->> 'code',
        'first_printed_at', d.first_printed_at,
        'look', coalesce((d.content ->> 'look')::boolean, false),
        'created_at', d.created_at) as row
    from platform.documents d
    where d.tenant_id = p_tenant_id
      and (v_kind is null or d.kind = v_kind)
      and (v_status is null or d.status = v_status)
      and (v_from is null or d.doc_date >= v_from)
      and (v_to is null or d.doc_date <= v_to)
      and (v_before_at is null or (d.created_at, d.id) < (v_before_at, v_before_id))
    order by d.created_at desc, d.id desc
    limit v_limit + 1
  ) r;
  if jsonb_array_length(v_rows) > v_limit then
    v_rows := v_rows - v_limit;
    v_next := jsonb_build_object(
      'at', v_rows -> (v_limit - 1) -> 'created_at',
      'id', v_rows -> (v_limit - 1) -> 'document_id');
  end if;

  return jsonb_build_object(
    'ok', true,
    'on', v_on is not null,
    'on_since', v_on,
    'documents', v_rows,
    'next', v_next,
    'missing', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'payment_id', p.id, 'order_id', p.order_id, 'order_code', o.code, 'kind', m.kind,
          'payment_kind', p.kind, 'amount', p.amount, 'currency', p.currency,
          'received_at', p.received_at)
        order by p.created_at, p.id)
      from platform_private.papers_missing(p_tenant_id, null) m
      join platform.payments p on p.tenant_id = p_tenant_id and p.id = m.payment_id
      join platform.orders o on o.tenant_id = p_tenant_id and o.id = p.order_id),
      '[]'::jsonb),
    'look', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'payment_id', p.id, 'order_id', p.order_id, 'order_code', o.code,
          'amount', p.amount, 'currency', p.currency, 'received_at', p.received_at,
          'document_id', d.id, 'code', d.code)
        order by p.created_at desc, p.id)
      from platform.payments p
      join platform.orders o on o.tenant_id = p_tenant_id and o.id = p.order_id
      left join platform.documents d
        on d.tenant_id = p_tenant_id and d.payment_id = p.id and d.status = 'issued'
      where p.tenant_id = p_tenant_id and p.vat_from_invoice and p.created_at >= v_on),
      '[]'::jsonb));
end;
$function$;

revoke all on function platform.papers_list(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.papers_list(uuid, jsonb) to authenticated, service_role;

-- 11. The seller's details and the switch -------------------------------------------------------
-- Owners only. p_settings, every key optional; a key that is absent leaves
-- what is saved:
--   "legal_name", "address", "tax_id", "branch", "footer"   text, or null to empty it
--   "vat_registered"   true or false
--   "letters"          { "TI": "TI", ... }: some or all kinds
--   "first_numbers"    { "TI": 43, ... }: 1 to 999999999, or null to forget it
--   "switch_on"        true switches papers on. false is refused once they are on.
-- Any other key, or a value of another shape, raises invalid_request.
--
-- Answers { ok: true, on, on_since } or { ok: false, reason }:
--   not_allowed
--   unprintable            a detail in letters a paper can't print (`field`)
--   same_letters           two kinds with the same letters
--   series_started         letters or first number of a series that has begun (`kind`)
--   papers_on              switching off
-- and, when papers are on or are being switched on:
--   detail_missing         `details`: legal_name, address; tax_id and branch
--                          for a registered shop
--   tax_profile_unfit      the shop is not registered, and a tax profile that
--                          is not archived is above 0%
--   deposit_vat_unsettled  a registered shop with VAT on deposits when
--                          received (waits for part 2.5)
--   papers_not_open        the shop may not switch papers on yet
--                          (papers_switch_allowed())
-- A refusal keeps nothing of the call.
--
-- Locks: the shop's settings row alone (inserted, or FOR UPDATE). It reads
-- the tax profiles, the shop and the counters with no lock.
create function platform.save_document_settings(p_tenant_id uuid, p_settings jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_me uuid := (select platform_private.app_uid());
  v_key text;
  v_old platform.document_settings%rowtype;
  v_exists boolean;
  v_new platform.document_settings%rowtype;
  v_entry record;
  v_number bigint;
  v_missing text[] := array[]::text[];
  v_switch boolean;
  v_now timestamptz;
begin
  if p_tenant_id is null or p_settings is null or jsonb_typeof(p_settings) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_settings) loop
    if v_key not in (
      'legal_name', 'address', 'tax_id', 'branch', 'footer', 'vat_registered', 'letters',
      'first_numbers', 'switch_on')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  foreach v_key in array array['legal_name', 'address', 'tax_id', 'branch', 'footer'] loop
    if p_settings ? v_key and jsonb_typeof(p_settings -> v_key) not in ('string', 'null') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if (p_settings ? 'vat_registered' and jsonb_typeof(p_settings -> 'vat_registered') <> 'boolean')
    or (p_settings ? 'switch_on' and jsonb_typeof(p_settings -> 'switch_on') <> 'boolean')
    or (p_settings ? 'letters' and jsonb_typeof(p_settings -> 'letters') <> 'object')
    or (p_settings ? 'first_numbers' and jsonb_typeof(p_settings -> 'first_numbers') <> 'object')
    or char_length(p_settings ->> 'legal_name') > 200
    or char_length(p_settings ->> 'address') > 500
    or char_length(p_settings ->> 'tax_id') > 40
    or char_length(p_settings ->> 'branch') > 60
    or char_length(p_settings ->> 'footer') > 500
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_entry in
    select e.key, jsonb_typeof(e.value) as type, e.value
    from jsonb_each(coalesce(p_settings -> 'letters', '{}'::jsonb)) e
  loop
    if v_entry.key <> all (platform_private.paper_kinds()) or v_entry.type <> 'string'
      or (v_entry.value #>> '{}') !~ '^[A-Z0-9]{1,8}$'
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  for v_entry in
    select e.key, jsonb_typeof(e.value) as type
    from jsonb_each(coalesce(p_settings -> 'first_numbers', '{}'::jsonb)) e
  loop
    if v_entry.key <> all (platform_private.paper_kinds())
      or v_entry.type not in ('number', 'null')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_number := platform_private.json_whole(
      p_settings -> 'first_numbers', v_entry.key, 'invalid_request');
    if v_number < 1 or v_number > 999999999 then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;

  if v_me is null
    or not platform_private.has_role(p_tenant_id, platform_private.paper_roles('settings'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  -- The one lock: the settings row, when there is one.
  select * into v_old from platform.document_settings s
  where s.tenant_id = p_tenant_id
  for update;
  v_exists := found;
  v_now := clock_timestamp();

  v_new := v_old;
  v_new.tenant_id := p_tenant_id;
  if not v_exists then
    v_new.vat_registered := false;
    v_new.letters :=
      '{"TI": "TI", "RC": "RC", "CN": "CN", "RF": "RF", "DP": "DP", "DR": "DR", "INV": "INV"}'::jsonb;
    v_new.first_numbers := '{}'::jsonb;
  end if;
  if p_settings ? 'legal_name' then
    v_new.legal_name := nullif(btrim(p_settings ->> 'legal_name'), '');
  end if;
  if p_settings ? 'address' then
    v_new.address := nullif(btrim(p_settings ->> 'address'), '');
  end if;
  if p_settings ? 'tax_id' then
    v_new.tax_id := nullif(btrim(p_settings ->> 'tax_id'), '');
  end if;
  if p_settings ? 'branch' then
    v_new.branch := nullif(btrim(p_settings ->> 'branch'), '');
  end if;
  if p_settings ? 'footer' then
    v_new.footer := nullif(btrim(p_settings ->> 'footer'), '');
  end if;
  if p_settings ? 'vat_registered' then
    v_new.vat_registered := (p_settings ->> 'vat_registered')::boolean;
  end if;
  if p_settings ? 'letters' then
    v_new.letters := v_new.letters || (p_settings -> 'letters');
  end if;
  if p_settings ? 'first_numbers' then
    v_new.first_numbers := jsonb_strip_nulls(v_new.first_numbers || (p_settings -> 'first_numbers'));
  end if;

  foreach v_key in array array['legal_name', 'address', 'tax_id', 'branch', 'footer'] loop
    if not platform_private.paper_text_ok(to_jsonb(v_new) ->> v_key) then
      return jsonb_build_object('ok', false, 'reason', 'unprintable', 'field', v_key);
    end if;
  end loop;
  if not platform_private.document_letters_ok(v_new.letters) then
    return jsonb_build_object('ok', false, 'reason', 'same_letters');
  end if;
  -- A series that has begun keeps its letters and its first number.
  select c.kind into v_key
  from platform.document_counters c
  where c.tenant_id = p_tenant_id
    and (v_new.letters ->> c.kind is distinct from v_old.letters ->> c.kind
      or v_new.first_numbers -> c.kind is distinct from v_old.first_numbers -> c.kind)
  order by array_position(platform_private.paper_kinds(), c.kind)
  limit 1;
  if found then
    return jsonb_build_object('ok', false, 'reason', 'series_started', 'kind', v_key);
  end if;

  if v_old.on_since is not null and p_settings -> 'switch_on' = 'false'::jsonb then
    return jsonb_build_object('ok', false, 'reason', 'papers_on');
  end if;
  v_switch := v_old.on_since is null and p_settings -> 'switch_on' = 'true'::jsonb;

  if v_old.on_since is not null or v_switch then
    if v_new.legal_name is null then
      v_missing := v_missing || 'legal_name'::text;
    end if;
    if v_new.address is null then
      v_missing := v_missing || 'address'::text;
    end if;
    if v_new.vat_registered and v_new.tax_id is null then
      v_missing := v_missing || 'tax_id'::text;
    end if;
    if v_new.vat_registered and v_new.branch is null then
      v_missing := v_missing || 'branch'::text;
    end if;
    if cardinality(v_missing) > 0 then
      return jsonb_build_object(
        'ok', false, 'reason', 'detail_missing', 'details', to_jsonb(v_missing));
    end if;
    -- A shop that is not registered charges no VAT: any tax profile above
    -- 0%, not only the default one, refuses.
    if not v_new.vat_registered and exists (
      select 1 from platform.tax_profiles t
      where t.tenant_id = p_tenant_id and t.archived_at is null and t.rate_bp > 0
    ) then
      return jsonb_build_object('ok', false, 'reason', 'tax_profile_unfit');
    end if;
    -- VAT on deposits when received needs its own papers (section 13).
    if v_new.vat_registered and exists (
      select 1 from platform.tenants t
      where t.id = p_tenant_id and t.deposit_vat_mode <> 'none'
    ) then
      return jsonb_build_object('ok', false, 'reason', 'deposit_vat_unsettled');
    end if;
  end if;
  if v_switch and not platform_private.papers_switch_allowed(p_tenant_id) then
    return jsonb_build_object('ok', false, 'reason', 'papers_not_open');
  end if;

  if v_switch then
    v_new.on_since := v_now;
    v_new.on_by := v_me;
  end if;
  if v_exists then
    update platform.document_settings s
    set legal_name = v_new.legal_name, address = v_new.address, tax_id = v_new.tax_id,
      branch = v_new.branch, footer = v_new.footer, vat_registered = v_new.vat_registered,
      letters = v_new.letters, first_numbers = v_new.first_numbers,
      on_since = v_new.on_since, on_by = v_new.on_by, updated_by = v_me, updated_at = v_now
    where s.tenant_id = p_tenant_id;
  else
    insert into platform.document_settings (
      tenant_id, legal_name, address, tax_id, branch, footer, vat_registered, letters,
      first_numbers, on_since, on_by, updated_by)
    values (
      p_tenant_id, v_new.legal_name, v_new.address, v_new.tax_id, v_new.branch,
      v_new.footer, v_new.vat_registered, v_new.letters, v_new.first_numbers,
      v_new.on_since, v_new.on_by, v_me);
  end if;
  return jsonb_build_object(
    'ok', true, 'on', v_new.on_since is not null, 'on_since', v_new.on_since);
end;
$function$;

revoke all on function platform.save_document_settings(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.save_document_settings(uuid, jsonb) to authenticated;

-- 12. The end check -----------------------------------------------------------------------------
do $check$
declare
  v record;
  v_oid oid;
begin
  -- The tables: row security on, read-only for the API roles or closed.
  for v in
    select * from (values
      ('platform.document_settings', 1, array['authenticated SELECT', 'service_role SELECT']),
      ('platform.documents', 1, array['authenticated SELECT', 'service_role SELECT']),
      ('platform.order_buyers', 1, array['authenticated SELECT', 'service_role SELECT']),
      ('platform.document_counters', 1, array['service_role SELECT']),
      ('platform_private.papers_switch_open', 0, null::text[])
    ) as t(name, policies, grants)
  loop
    v_oid := v.name::regclass;
    if not (select c.relrowsecurity from pg_class c where c.oid = v_oid)
      or (select count(*) from pg_policy p where p.polrelid = v_oid) <> v.policies
    then
      raise exception '%: row security off, or not the policies expected', v.name;
    end if;
    if (
      select array_agg(a.grantee::regrole::text || ' ' || a.privilege_type
        order by a.grantee::regrole::text, a.privilege_type)
      from pg_class c, aclexplode(c.relacl) a
      where c.oid = v_oid and a.grantee <> c.relowner
    ) is distinct from v.grants
    then
      raise exception '%: grants are not the ones expected', v.name;
    end if;
  end loop;

  -- The guards, the audits and the trigger on the ledger.
  for v in
    select * from (values
      ('platform.document_settings', 'document_settings_guard'),
      ('platform.document_settings', 'document_settings_no_truncate'),
      ('platform.document_settings', 'document_settings_audit'),
      ('platform.documents', 'documents_guard'),
      ('platform.documents', 'documents_no_truncate'),
      ('platform.documents', 'documents_audit'),
      ('platform.order_buyers', 'order_buyers_audit'),
      ('platform.payments', 'payments_paper')
    ) as t(name, trigger_name)
  loop
    if not exists (
      select 1 from pg_trigger t
      where t.tgrelid = v.name::regclass and not t.tgisinternal and t.tgname = v.trigger_name
        and t.tgenabled = 'O'
    ) then
      raise exception '%: the trigger % is missing', v.name, v.trigger_name;
    end if;
  end loop;
  -- The papers' tables never use the shared audit, which copies whole rows.
  if exists (
    select 1 from pg_trigger t
    where t.tgrelid in ('platform.documents'::regclass, 'platform.order_buyers'::regclass)
      and t.tgfoid = 'platform_private.audit_row()'::regprocedure
  ) then
    raise exception 'documents or order_buyers is audited with whole rows';
  end if;
  -- The trigger is deferred to the end of the transaction.
  if not exists (
    select 1 from pg_trigger t
    where t.tgrelid = 'platform.payments'::regclass and t.tgname = 'payments_paper'
      and t.tgdeferrable and t.tginitdeferred
  ) then
    raise exception 'payments_paper is not deferred';
  end if;

  -- No table has both a deleting and a refusing key to one parent.
  if exists (
    select 1 from pg_constraint c
    where c.contype = 'f'
      and c.conrelid in ('platform.document_settings'::regclass,
        'platform.document_counters'::regclass, 'platform.documents'::regclass,
        'platform.order_buyers'::regclass)
    group by c.conrelid, c.confrelid
    having bool_or(c.confdeltype in ('c', 'n', 'd')) and bool_or(c.confdeltype in ('a', 'r'))
  ) then
    raise exception 'a papers table has a deleting and a refusing key to one parent';
  end if;

  if not exists (
    select 1 from pg_attribute a
    where a.attrelid = 'platform.payments'::regclass and a.attname = 'typed_wrong'
      and a.attnotnull and a.atthasdef and not a.attisdropped
  ) then
    raise exception 'platform.payments.typed_wrong is missing';
  end if;

  -- The functions: definer or not, volatility, pinned settings, and
  -- executable by exactly who they should be (grantees besides the owner).
  -- papers_make() has no lock timeout of its own: it runs under its
  -- caller's (2 seconds in the trigger, 6 in make_missing_paper()).
  for v in
    select * from (values
      ('platform_private.paper_roles(text)', array['search_path=""'], false, 'i',
        array['authenticated']),
      ('platform_private.papers_switch_allowed(uuid)', array['search_path=""'], true, 's',
        array[]::text[]),
      ('platform_private.paper_kinds()', array['search_path=""'], false, 'i', array[]::text[]),
      ('platform_private.document_letters_ok(jsonb)', array['search_path=""'], false, 'i',
        array[]::text[]),
      ('platform_private.paper_text_ok(text)', array['search_path=""'], false, 'i',
        array[]::text[]),
      ('platform_private.document_settings_guard()', array['search_path=""'], true, 'v',
        array[]::text[]),
      ('platform_private.documents_guard()', array['search_path=""'], true, 'v',
        array[]::text[]),
      ('platform_private.documents_audit()', array['search_path=""'], true, 'v',
        array[]::text[]),
      ('platform_private.order_buyers_audit()', array['search_path=""'], true, 'v',
        array[]::text[]),
      ('platform_private.paper_due(uuid,uuid)', array['search_path=""'], true, 's',
        array[]::text[]),
      ('platform_private.paper_buyer(uuid,uuid)', array['search_path=""'], true, 's',
        array[]::text[]),
      ('platform_private.paper_content(uuid,uuid,text)', array['search_path=""'], true, 's',
        array[]::text[]),
      ('platform_private.papers_make(uuid,uuid,uuid[],uuid)', array['search_path=""'], true,
        'v', array[]::text[]),
      ('platform_private.issue_payment_paper()',
        array['lock_timeout=2s', 'search_path=""'], true, 'v', array[]::text[]),
      ('platform_private.papers_missing(uuid,uuid)', array['search_path=""'], true, 's',
        array[]::text[]),
      ('platform.make_missing_paper(uuid,uuid)',
        array['lock_timeout=6s', 'search_path=""'], true, 'v',
        array['authenticated', 'service_role']),
      ('platform.order_documents(uuid,uuid)', array['search_path=""'], true, 's',
        array['authenticated', 'service_role']),
      ('platform.document_view(uuid,uuid)', array['search_path=""'], true, 's',
        array['authenticated', 'service_role']),
      ('platform.papers_list(uuid,jsonb)', array['search_path=""'], true, 's',
        array['authenticated', 'service_role']),
      ('platform.save_document_settings(uuid,jsonb)',
        array['lock_timeout=6s', 'search_path=""'], true, 'v', array['authenticated'])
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
end
$check$;
