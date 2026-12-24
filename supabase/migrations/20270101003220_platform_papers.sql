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
-- A LATE PAPER (made with the button, after others) has the same amounts,
-- VAT, lines' amounts and date as one made in time: they are the payment's
-- row and the allocations written with it. It may say differently:
--   - on a credit note, "original", "right" and the earlier notes: they
--     follow the order the notes are made in, not the refunds';
--   - on a deposit's slip, what is held, kept and was given back already:
--     as the ledger stands when the slip is made (paper_content());
--   - the buyer, the seller, and a line's title and plate: as they are when
--     the paper is made;
--   - the reason of a refund that was on no price change or early return:
--     "booking canceled" once the order is canceled, else "other".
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

-- TEXT ON A PAPER, the database's half of the contract with the part that
-- draws (apps/platform/lib/papers/content.ts; textProblem() in thai.ts and
-- unprintable() in fonts.ts). apps/platform/tests/db/papers-drawn.test.ts
-- holds the two equal, letter by letter.
--
-- Answers what is wrong with a text, or null:
--   'too_long'     more than p_most letters
--   'unprintable'  a letter the papers' font (Sarabun) has no shape for:
--                  it would print as an empty box
--   'marks'        more than four marks on one letter
--   'empty'        nothing to see in it: blank, or only spaces, line ends,
--                  marks and signs that are not printed
-- The three lists are the font's own, read from it by fonts.ts: every code
-- point it can print; of those, the marks; of those, the ones that show
-- nothing by themselves. By code point, with no regular expression.
create function platform_private.paper_text_problem(p_text text, p_most integer)
returns text
language plpgsql
immutable
set search_path = ''
as $function$
declare
  v_printable constant int4multirange := '{[9,11),[13,14),[32,127),[160,383),[399,400),[402,403),'
    '[416,418),[431,433),[461,477),[486,488),[506,512),[536,540),'
    '[567,568),[593,594),[601,602),[699,701),[702,704),[710,717),'
    '[728,734),[768,773),[774,781),[795,796),[803,805),[806,809),'
    '[814,815),[817,818),[832,834),[836,837),[894,895),[903,904),'
    '[916,917),[937,938),[956,957),[960,961),[3585,3643),[3647,3676),'
    '[7692,7696),[7712,7714),[7716,7718),[7722,7724),[7734,7740),[7746,7754),'
    '[7770,7780),[7788,7792),[7808,7814),[7822,7824),[7826,7828),[7831,7832),'
    '[7838,7839),[7840,7930),[8175,8176),[8189,8190),[8192,8209),[8210,8214),'
    '[8216,8219),[8220,8223),[8224,8227),[8230,8231),[8232,8241),[8242,8244),'
    '[8249,8251),[8260,8261),[8287,8289),[8294,8298),[8304,8305),[8308,8314),'
    '[8317,8330),[8333,8335),[8353,8354),[8356,8357),[8358,8360),[8363,8365),'
    '[8369,8371),[8373,8374),[8377,8379),[8381,8382),[8458,8459),[8467,8468),'
    '[8471,8472),[8480,8481),[8482,8483),[8486,8487),[8490,8492),[8494,8495),'
    '[8531,8533),[8539,8543),[8592,8596),[8706,8707),[8710,8711),[8719,8720),'
    '[8721,8723),[8725,8726),[8729,8731),[8734,8735),[8747,8748),[8776,8777),'
    '[8800,8801),[8804,8806),[9632,9633),[9650,9652),[9654,9656),[9660,9662),'
    '[9664,9666),[9670,9671),[9674,9675),[12288,12289),[63743,63744),[64257,64259),'
    '[65279,65280)}'::int4multirange;
  v_marks constant int4multirange := '{[768,773),[774,781),[795,796),[803,805),[806,809),[814,815),'
    '[817,818),[832,834),[836,837),[3633,3634),[3636,3643),[3655,3663)}'::int4multirange;
  v_blank constant int4multirange := '{[9,11),[13,14),[32,33),[160,161),[173,174),[768,773),'
    '[774,781),[795,796),[803,805),[806,809),[814,815),[817,818),'
    '[832,834),[836,837),[3633,3634),[3636,3643),[3655,3663),[8192,8208),'
    '[8232,8240),[8287,8289),[8294,8298),[12288,12289),[65279,65280)}'::int4multirange;
  -- Signs the drawing takes out before it looks (soft hyphen, joiners,
  -- direction marks): they neither part a run of marks nor count as text.
  v_stripped constant int4multirange :=
    '{[173,174),[8204,8208),[8234,8239),[8288,8289),[8294,8298),[65279,65280)}'::int4multirange;
  v_letter text;
  v_code integer;
  v_run integer := 0;
  v_seen boolean := false;
begin
  if p_text is null then
    return null;
  end if;
  if char_length(p_text) > p_most then
    return 'too_long';
  end if;
  foreach v_letter in array string_to_array(normalize(p_text, NFC), null) loop
    v_code := ascii(v_letter);
    if not v_code <@ v_printable then
      return 'unprintable';
    end if;
    if v_code <@ v_stripped then
      continue;
    end if;
    if v_code <@ v_marks then
      v_run := v_run + 1;
      if v_run > 4 then
        return 'marks';
      end if;
    else
      v_run := 0;
    end if;
    if not v_code <@ v_blank then
      v_seen := true;
    end if;
  end loop;
  if not v_seen then
    return 'empty';
  end if;
  return null;
end;
$function$;

revoke all on function platform_private.paper_text_problem(text, integer)
  from public, anon, authenticated, service_role;

-- A text as a paper holds it. WHAT IS STORED, and nothing is shortened:
--   blank (see above)        null: "what isn't there is null"
--   too long, or unprintable  the paper is NOT made: the error named in
--                             p_error is raised, the payment stays, and the
--                             paper is missing until the text is put right
--   anything else             as it was typed, letter for letter
-- With p_error null a text that can't be printed is left out (null) instead:
-- for the shop's own catalogue (a product's name, a plate, a place's name),
-- which the customer can't put right at the counter.
create function platform_private.paper_text(p_text text, p_most integer, p_error text)
returns text
language plpgsql
immutable
set search_path = ''
as $function$
declare
  v_problem text := platform_private.paper_text_problem(p_text, p_most);
begin
  if v_problem is null then
    return p_text;
  end if;
  if v_problem = 'empty' or p_error is null then
    return null;
  end if;
  raise exception '%', case v_problem
    when 'too_long' then 'paper_text_too_long' else p_error end
    using errcode = 'P0001';
end;
$function$;

revoke all on function platform_private.paper_text(text, integer, text)
  from public, anon, authenticated, service_role;

-- How many decimals a currency's amounts have: THE PLATFORM'S OWN LIST
-- (currencyExponent() in @mango/core/currency; apps/platform/lib/papers/
-- decimals.ts writes it down for the papers). papers-drawn.test.ts holds
-- this one equal to both.
create function platform_private.currency_exponent(p_currency text)
returns integer
language sql
immutable
set search_path = ''
as $function$
  select case
    when p_currency = any (array[
      'AFN', 'ALL', 'BIF', 'CLP', 'COP', 'DJF', 'GNF', 'HUF', 'IDR', 'IQD', 'IRR', 'ISK',
      'JPY', 'KMF', 'KPW', 'KRW', 'LAK', 'LBP', 'MGA', 'MMK', 'PKR', 'PYG', 'RWF', 'SLL',
      'SOS', 'SYP', 'UGX', 'VND', 'VUV', 'XAF', 'XOF', 'XPF', 'YER']) then 0
    when p_currency = any (array['BHD', 'JOD', 'KWD', 'LYD', 'OMR', 'TND']) then 3
    else 2
  end;
$function$;

revoke all on function platform_private.currency_exponent(text)
  from public, anon, authenticated, service_role;

-- A branch as a paper holds it: head office, or the branch's number.
create function platform_private.paper_branch(p_branch text, p_error text)
returns jsonb
language sql
immutable
set search_path = ''
as $function$
  select case
    when platform_private.paper_text(p_branch, 60, p_error) is null then null
    when lower(btrim(p_branch)) = 'head_office' then jsonb_build_object('type', 'head_office')
    else jsonb_build_object('type', 'branch', 'number', btrim(p_branch))
  end;
$function$;

revoke all on function platform_private.paper_branch(text, text)
  from public, anon, authenticated, service_role;

-- The value before VAT of a paper: its rate groups' net.
create function platform_private.paper_net(p_content jsonb)
returns bigint
language sql
immutable
set search_path = ''
as $function$
  select coalesce(sum((g.value ->> 'net')::bigint), 0)::bigint
  from jsonb_array_elements(p_content -> 'rate_groups') g(value);
$function$;

revoke all on function platform_private.paper_net(jsonb)
  from public, anon, authenticated, service_role;

create function platform_private.paper_vat(p_content jsonb)
returns bigint
language sql
immutable
set search_path = ''
as $function$
  select coalesce(sum((g.value ->> 'vat')::bigint), 0)::bigint
  from jsonb_array_elements(p_content -> 'rate_groups') g(value);
$function$;

revoke all on function platform_private.paper_vat(jsonb)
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
  -- 'head_office', or the five digits of the branch. PRINTED ONLY: it picks
  -- no series.
  branch text constraint document_settings_branch_check check (
    branch = 'head_office' or branch ~ '^[0-9]{5}$'),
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
  -- Whether our server has measured this very footer with the code that
  -- draws it (shopTextProblems(), apps/platform/lib/papers/shop-texts.ts:
  -- three printed lines at most). The database can't measure letters, so A
  -- FOOTER THAT IS NOT MEASURED IS NEVER FROZEN INTO A PAPER: the paper is
  -- made without it. Only platform.mark_footer_measured() sets it, for the
  -- server alone; any change of the footer takes it away.
  footer_measured boolean not null default false
    constraint document_settings_footer_measured_check check (
      not footer_measured or footer is not null),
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
  -- The currency's own decimals, by the platform's list, when it was issued.
  currency_exponent integer not null constraint documents_currency_exponent_check check (
    currency_exponent = platform_private.currency_exponent(currency)),
  -- Minor units: the payment row's amount.
  total bigint not null constraint documents_total_check check (total > 0),
  -- Frozen, in the shape apps/platform/lib/papers/content.ts says
  -- (PaperContent, template version 1): seller, buyer, lines, VAT per rate,
  -- method, plates, dates, the figures of the paper a credit note names and
  -- where a deposit went. Personal details are fields of their own in it.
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
  -- Each text: not blank, and no longer than a paper may hold.
  name text constraint order_buyers_name_check check (
    char_length(name) between 1 and 200 and btrim(name) <> ''),
  address text constraint order_buyers_address_check check (
    char_length(address) between 1 and 500 and btrim(address) <> ''),
  tax_id text constraint order_buyers_tax_id_check check (
    char_length(tax_id) between 1 and 40 and btrim(tax_id) <> ''),
  branch text constraint order_buyers_branch_check check (
    char_length(branch) between 1 and 60 and btrim(branch) <> ''),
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
  -- A footer that changed has not been measured, whoever changed it and
  -- whatever the statement says (platform.mark_footer_measured()).
  if new.footer is distinct from old.footer then
    new.footer_measured := false;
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
-- 'undone', 'reversed' (a refund or a deposit return that the server
-- reversed: the money never left; one that has its paper already keeps it),
-- 'marketplace', 'withholds_tax'. It does not look whether the
-- paper exists.
--
-- The kind of paper follows the sale, not the shop: a payment with no VAT
-- rate above 0% in it gets a receipt, from a registered shop too. A refund
-- follows the paper it corrects (a receipt's refund stays a refund receipt
-- after the shop registers), with one exception: a refund on a tax invoice
-- with no VAT rate above 0% in it (the helmet without VAT that was on the
-- same invoice as the rental) corrects no VAT, so it is a refund receipt
-- that names the invoice, not a credit note with no VAT on it, which no tax
-- paper may be. A return slip follows the deposit's slip.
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
  if v_row.kind in ('refund', 'deposit_out') and exists (
    select 1 from platform.payments v
    where v.tenant_id = p_tenant_id and v.kind = 'reversal'
      and v.reverses_payment_id = v_row.id
  ) then
    return 'reversed';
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
    when v_row.kind = 'refund' and v_of = 'TI' then case
      when exists (
        select 1 from jsonb_array_elements(coalesce(v_row.rate_groups, '[]'::jsonb)) g(value)
        where (g.value ->> 'rate_bp')::integer > 0 and (g.value ->> 'gross')::bigint > 0)
      then 'CN' else 'RF' end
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
-- used, unless that customer was merged into the order's. As typed: the
-- paper checks each text itself (paper_content()). "source" says which of
-- the three it is, for the order's screen; a paper does not hold it.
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
  if v_own and coalesce(v_buyer.name, v_buyer.address, v_buyer.tax_id, v_buyer.branch)
    is not null
  then
    return jsonb_build_object(
      'source', 'order',
      'name', coalesce(
        case when platform_private.paper_text_problem(v_buyer.name, 300) = 'empty' then null
          else v_buyer.name end,
        v_customer_name),
      'address', v_buyer.address, 'tax_id', v_buyer.tax_id, 'branch', v_buyer.branch);
  end if;
  return jsonb_build_object(
    'source', case when v_customer_name is null then 'walk_in' else 'customer' end,
    'name', v_customer_name, 'address', null, 'tax_id', null, 'branch', null);
end;
$function$;

revoke all on function platform_private.paper_buyer(uuid, uuid)
  from public, anon, authenticated, service_role;

-- The live paper a credit note, a refund receipt or a deposit return slip
-- names: the tax invoice, receipt or deposit slip of the row it gives money
-- back on. Null when there is none (yet).
create function platform_private.paper_corrects(
  p_tenant_id uuid,
  p_payment_id uuid,
  p_kind text
)
returns uuid
language sql
stable
security definer
set search_path = ''
as $function$
  select d.id
  from platform.payments p
  join platform.documents d
    on d.tenant_id = p.tenant_id and d.status = 'issued'
    and d.payment_id = coalesce(p.refunds_payment_id, p.deposit_source_id)
    and case p_kind
      when 'CN' then d.kind = 'TI'
      -- A refund with no VAT in it may name a tax invoice (paper_due()).
      when 'RF' then d.kind in ('RC', 'TI')
      when 'DR' then d.kind = 'DP'
      else false end
  where p.tenant_id = p_tenant_id and p.id = p_payment_id;
$function$;

revoke all on function platform_private.paper_corrects(uuid, uuid, text)
  from public, anon, authenticated, service_role;

-- The deposit slip a deposit row belongs to: of a deposit taken, its own;
-- of a deposit given back or kept (deposit_out, deposit_capture), the slip
-- of the deposit it came out of. Null when there is none: a hold on a card,
-- a deposit from before papers were on, or a slip that is still missing.
create function platform_private.paper_deposit_slip(p_tenant_id uuid, p_payment_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $function$
  select d.id
  from platform.payments p
  join platform.documents d
    on d.tenant_id = p.tenant_id and d.kind = 'DP' and d.status = 'issued'
    and d.payment_id = case when p.kind = 'deposit_in' then p.id else p.deposit_source_id end
  where p.tenant_id = p_tenant_id and p.id = p_payment_id
    and p.kind in ('deposit_in', 'deposit_out', 'deposit_capture');
$function$;

revoke all on function platform_private.paper_deposit_slip(uuid, uuid)
  from public, anon, authenticated, service_role;

-- WHAT A CHARGE IS CALLED ON A PAPER: its sort, for the drawing's own words,
-- and its title. The ledger's kinds that have no sort of their own are
-- "other" with a title in our words (English, or Thai for a Thai paper; the
-- Thai is a draft for Korn), then the names of what the charge is about.
-- An extra charge typed by staff (kind staff_charge, 20270101002950) has the
-- sort of its reason: damage, a lost item, fuel, cleaning. "Other" has no
-- word of its own in the drawing, so its title says "Extra charge (Other)",
-- the words the app has for it. Its plate is that of the vehicle it was typed
-- for, also after a swap. THE NOTE STAFF TYPED IS NEVER ON A PAPER.
-- A charge of several things has no one plate or time: left out, not guessed.
-- A name the paper can't print or hold is left out the same way.
create function platform_private.paper_charge(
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
      (
        select case when count(distinct coalesce(u.plate, u.label)) = 1
          then min(coalesce(u.plate, u.label)) end
        from platform.order_lines l2
        join platform.reservations v
          on v.tenant_id = p_tenant_id and v.rental_id = l2.rental_id
        join platform.unit_blocks k on k.tenant_id = p_tenant_id and k.reservation_id = v.id
        join platform.units u on u.tenant_id = p_tenant_id and u.id = k.unit_id
        where l2.tenant_id = p_tenant_id and l2.charge_id = c.id
      ) as plate
    from platform.order_lines l
    left join platform.products pr on pr.tenant_id = p_tenant_id and pr.id = l.product_id
    where l.tenant_id = p_tenant_id and l.charge_id = c.id
  ) i
  where c.tenant_id = p_tenant_id and c.id = p_charge_id;
$function$;

revoke all on function platform_private.paper_charge(uuid, uuid, text, text)
  from public, anon, authenticated, service_role;

-- THE FROZEN CONTENT of the paper of one ledger row (MONEY), in the shape
-- apps/platform/lib/papers/content.ts says (PaperContent, version 1): every
-- key is there, what does not apply is null, no text is blank. Reads only.
-- Raises, and so leaves the paper missing, rather than freeze anything that
-- does not add up or can't be drawn:
--   paper_no_place          the order has no place, so the paper has no date
--   paper_sum_mismatch      the row's rate groups do not add up to its
--                           amount, or a credit note takes more than its
--                           invoice is worth
--   paper_vat_not_formula   a group's VAT is not the ledger's own sum for
--                           its rate (payment_vat(); on a refund, what
--                           refund_vat() says for what its invoice had
--                           left): the drawing refuses it
--   paper_vat_unregistered  a VAT rate on a receipt, or from a shop that is
--                           not registered
--   paper_lines_mismatch    its allocations are more than its amount
--   paper_invoice_missing   a credit note with no paper to name
--   paper_name_unprintable  the buyer's details in letters a paper can't print
--   paper_text_unprintable  the seller's details in such letters
--   paper_text_too_long     a text longer than a paper may hold
--   paper_too_long          more lines than a paper may hold
--
-- THE LINES, the second check's rule, word for word: "A payment's lines come
-- only from the allocations written with it (reason receipt, or refund for a
-- refund), never from later ones. What they don't cover is 'Paid in
-- advance'." Only record_payment() writes a 'receipt' row and only
-- record_refund() a 'refund' row, each with its payment. So a paper made at
-- once and one made after a cancel have the same lines. Money on no charge
-- has a line of its own: 'advance', or on a refund 'returned'. One line for
-- each charge: money is put on a charge, never on one of its items.
--
-- A DEPOSIT SLIP says what the shop still holds after it, and a return slip
-- where the whole deposit went: taken, less kept (one entry for each charge
-- the kept money paid), less given back already, less this slip. It counts
-- EVERY ROW THE LEDGER HOLDS when it is made, never by created_at: that is
-- when a row's transaction began, not when it got the order's row, so a
-- return that began first and waited for another would leave the other out
-- and say too much is held. The order's row is held from before a ledger row
-- is written until its slip is made, so a slip made at once sees the rows
-- before its own and none after; one made late says what is true that day.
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
  v_shop record;
  v_zone text;
  v_place text;
  v_slip boolean := p_kind in ('DP', 'DR');
  v_language text;
  v_slips jsonb;
  v_out boolean;
  v_buyer jsonb;
  v_groups jsonb;
  v_sums record;
  v_alloc jsonb;
  v_lines jsonb;
  v_placed bigint;
  v_rest jsonb;
  v_of platform.documents%rowtype;
  v_earlier_net bigint;
  v_earlier jsonb;
  v_corrects jsonb;
  v_reason text;
  v_taken bigint;
  v_kept jsonb;
  v_kept_sum bigint;
  v_back bigint;
  v_held bigint;
begin
  select * into strict v_row from platform.payments p
  where p.tenant_id = p_tenant_id and p.id = p_payment_id;
  select * into strict v_set from platform.document_settings s
  where s.tenant_id = p_tenant_id;
  select o.id, o.number, o.status into strict v_order from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = v_row.order_id;
  select t.name, t.locale,
    coalesce((
      select ps.tax_inclusive from platform.pricing_settings ps
      where ps.tenant_id = t.id), true) as inclusive
  into strict v_shop
  from platform.tenants t where t.id = p_tenant_id;
  v_out := v_row.kind in ('refund', 'deposit_out');
  -- Thai labels with English beside them, or English only: by the shop's
  -- own language.
  v_language := case when v_shop.locale like 'th%' then 'th' else 'en' end;

  -- The paper's date and times: when the money was received, at the order's
  -- place (the cash close's own place and day), written with no zone.
  select l.timezone, l.name into v_zone, v_place from platform.locations l
  where l.tenant_id = p_tenant_id
    and l.id = platform_private.cash_location(p_tenant_id, v_row.order_id);
  if v_zone is null then
    raise exception 'paper_no_place' using errcode = 'P0001';
  end if;

  -- VAT per rate: the row's own stored groups, "no VAT" last. A group of
  -- nothing is left out. A slip has none.
  if v_slip then
    v_groups := '[]'::jsonb;
  else
    select coalesce(jsonb_agg(
        jsonb_build_object('rate_bp', g.rate_bp, 'gross', g.gross, 'net', g.net, 'vat', g.vat)
        order by g.rate_bp nulls last), '[]'::jsonb) as groups,
      coalesce(sum(g.gross), 0) as gross,
      count(*) as groups_count,
      count(distinct coalesce(g.rate_bp, -1)) as rates_count,
      coalesce(bool_and(g.gross > 0 and g.net >= 0 and g.vat >= 0
        and g.net + g.vat = g.gross), false) as adds_up,
      coalesce(bool_or(g.rate_bp > 0), false) as taxed
    into v_sums
    from (
      select (e.value ->> 'rate_bp')::integer as rate_bp,
        (e.value ->> 'gross')::bigint as gross, (e.value ->> 'net')::bigint as net,
        (e.value ->> 'vat')::bigint as vat
      from jsonb_array_elements(coalesce(v_row.rate_groups, '[]'::jsonb)) e(value)
      where (e.value ->> 'gross')::bigint <> 0
    ) g;
    v_groups := v_sums.groups;
    if v_sums.groups_count = 0 or v_sums.groups_count > 20
      or v_sums.rates_count <> v_sums.groups_count
      or not v_sums.adds_up or v_sums.gross <> v_row.amount
    then
      raise exception 'paper_sum_mismatch' using errcode = 'P0001';
    end if;
    if v_sums.taxed and (p_kind in ('RC', 'RF') or not v_set.vat_registered) then
      raise exception 'paper_vat_unregistered' using errcode = 'P0001';
    end if;
    -- Each group's VAT is the ledger's own sum for its rate and gross, asked
    -- of the ledger's own function (payment_vat()): the drawing checks the
    -- same, to the unit (papers-drawn.test.ts holds the two together). A
    -- refund's is what the one place that decides it says (refund_vat(),
    -- part 1.R) for what the row itself says its invoice had left
    -- (invoice_left; none: the formula alone), and nothing else: the credit
    -- note carries those figures, and the drawing works the same rule out
    -- from them (papers-credit-notes.test.ts holds the two together).
    if v_groups is distinct from (
      select coalesce(jsonb_agg(
        jsonb_build_object(
          'rate_bp', f.value -> 'rate_bp', 'gross', (f.value ->> 'gross')::bigint,
          'net', (f.value ->> 'net')::bigint, 'vat', (f.value ->> 'vat')::bigint)
        order by (f.value ->> 'rate_bp')::integer nulls last), '[]'::jsonb)
      from jsonb_array_elements(case
        when v_row.kind = 'refund'
          then platform_private.refund_vat(v_row.invoice_left, v_groups)
        else platform_private.payment_vat(v_groups) end) f(value)
    ) then
      raise exception 'paper_vat_not_formula' using errcode = 'P0001';
    end if;
  end if;

  -- The lines.
  if v_slip then
    v_lines := jsonb_build_array(jsonb_build_object(
      'kind', 'deposit', 'charge', null, 'title', null, 'plate', null, 'starts', null,
      'ends', null, 'quantity', null, 'list_price', null, 'discount', null,
      'amount', v_row.amount, 'rates', jsonb_build_array(null)));
  else
    -- What this row put on each charge, and at which rates: the rates of the
    -- allocation's own groups; what they leave of the amount carries none.
    select coalesce(jsonb_agg(jsonb_build_object(
      'charge_id', w.charge_id, 'amount', w.amount, 'rates', (
        select coalesce(jsonb_agg(jsonb_build_object('rate_bp', r.rate_bp, 'gross', r.gross)),
          '[]'::jsonb)
        from (
          select t.rate_bp, sum(t.gross)::bigint as gross
          from (
            select (g.value ->> 'rate_bp')::integer as rate_bp,
              abs((g.value ->> 'gross')::bigint) as gross
            from platform.payment_allocations a2,
              jsonb_array_elements(coalesce(a2.rate_groups, '[]'::jsonb)) g(value)
            where a2.tenant_id = p_tenant_id and a2.payment_id = v_row.id
              and a2.charge_id = w.charge_id and a2.reason = w.reason
            union all
            select null::integer, w.amount - coalesce((
              select sum(abs((g.value ->> 'gross')::bigint))
              from platform.payment_allocations a3,
                jsonb_array_elements(coalesce(a3.rate_groups, '[]'::jsonb)) g(value)
              where a3.tenant_id = p_tenant_id and a3.payment_id = v_row.id
                and a3.charge_id = w.charge_id and a3.reason = w.reason), 0)
          ) t
          group by t.rate_bp
          having sum(t.gross) > 0
        ) r))), '[]'::jsonb),
      coalesce(sum(w.amount), 0)
    into v_alloc, v_placed
    from (
      select a.charge_id, a.reason,
        (case when v_out then -1 else 1 end * sum(a.amount))::bigint as amount
      from platform.payment_allocations a
      where a.tenant_id = p_tenant_id and a.payment_id = v_row.id
        and a.reason = case when v_out then 'refund' else 'receipt' end
      group by a.charge_id, a.reason
    ) w;
    if v_placed > v_row.amount or jsonb_array_length(v_alloc) > 499 or exists (
      select 1 from jsonb_array_elements(v_alloc) l(value)
      where (l.value ->> 'amount')::bigint <= 0
    ) then
      raise exception '%', case when jsonb_array_length(v_alloc) > 499
        then 'paper_too_long' else 'paper_lines_mismatch' end using errcode = 'P0001';
    end if;

    -- One line for each charge; what stands under it is copied now. A
    -- charge of several things has no one title, plate or time: they are
    -- left out rather than guessed.
    select coalesce(jsonb_agg(
      jsonb_build_object(
        'kind', 'charge',
        'charge', k.says -> 'charge',
        'title', k.says -> 'title',
        'plate', k.says -> 'plate',
        'starts', k.says -> 'starts',
        'ends', k.says -> 'ends',
        'quantity', k.says -> 'quantity',
        -- Not printed yet: see CHOICES (whether order_lines.list_price is
        -- the line's or one unit's is not said where a paper could rely on it).
        'list_price', null, 'discount', null,
        'amount', (a.value ->> 'amount')::bigint,
        'rates', coalesce((
          select jsonb_agg(g.value -> 'rate_bp' order by (g.value ->> 'rate_bp')::integer nulls last)
          from jsonb_array_elements(v_groups) g(value)
          where exists (
            select 1 from jsonb_array_elements(a.value -> 'rates') r(value)
            where r.value -> 'rate_bp' = g.value -> 'rate_bp')), (
          select jsonb_agg(g.value -> 'rate_bp' order by (g.value ->> 'rate_bp')::integer nulls last)
          from jsonb_array_elements(v_groups) g(value))))
      order by c.seq, c.id), '[]'::jsonb)
    into v_lines
    from jsonb_array_elements(v_alloc) a(value)
    join platform.order_charges c
      on c.tenant_id = p_tenant_id and c.id = (a.value ->> 'charge_id')::uuid
    cross join lateral (
      select platform_private.paper_charge(p_tenant_id, c.id, v_language, v_zone) as says
    ) k;

    if v_placed < v_row.amount then
      -- Money on no charge: at the rates the charges' lines left over.
      select jsonb_agg(g.value -> 'rate_bp' order by (g.value ->> 'rate_bp')::integer nulls last)
      into v_rest
      from jsonb_array_elements(v_groups) g(value)
      where (g.value ->> 'gross')::bigint > coalesce((
        select sum((r.value ->> 'gross')::bigint)
        from jsonb_array_elements(v_alloc) a(value),
          jsonb_array_elements(a.value -> 'rates') r(value)
        where r.value -> 'rate_bp' = g.value -> 'rate_bp'), 0);
      v_lines := v_lines || jsonb_build_array(jsonb_build_object(
        'kind', case when v_out then 'returned' else 'advance' end,
        'charge', null, 'title', null, 'plate', null, 'starts', null, 'ends', null,
        'quantity', null, 'list_price', null, 'discount', null,
        'amount', v_row.amount - v_placed,
        'rates', coalesce(v_rest, (
          select jsonb_agg(g.value -> 'rate_bp') from jsonb_array_elements(v_groups) g(value)))));
    end if;
  end if;

  -- The paper this one names, and its figures.
  if p_kind in ('CN', 'RF', 'DR') then
    select * into v_of from platform.documents d
    where d.tenant_id = p_tenant_id
      and d.id = platform_private.paper_corrects(p_tenant_id, p_payment_id, p_kind);
    if not found then
      raise exception 'paper_invoice_missing' using errcode = 'P0001';
    end if;
  end if;
  if p_kind in ('CN', 'RF') then
    -- A second note on one invoice starts from what the first one left
    -- (until Korn 17 is answered), and names the earlier notes. The note of
    -- a refund that the server has reversed never counts, whenever it was
    -- reversed: that money never left, and the ledger counts it back too. A
    -- note made late (header, A LATE PAPER) can stand behind a reversal and
    -- a note that both came after its own refund; counting the reversed one
    -- there would leave it missing for ever.
    select coalesce(sum(platform_private.paper_net(e.content)), 0),
      coalesce(jsonb_agg(e.code order by e.year, e.number), '[]'::jsonb)
    into v_earlier_net, v_earlier
    from platform.documents e
    where e.tenant_id = p_tenant_id and e.corrects_document_id = v_of.id
      and e.status = 'issued' and e.kind in ('CN', 'RF')
      and not exists (
        select 1 from platform.payments v
        where v.tenant_id = p_tenant_id and v.kind = 'reversal'
          and v.reverses_payment_id = e.payment_id);
    if jsonb_array_length(v_earlier) > 200
      or platform_private.paper_net(v_of.content) - v_earlier_net
        < v_row.amount - platform_private.paper_vat(jsonb_build_object('rate_groups', v_groups))
    then
      raise exception 'paper_sum_mismatch' using errcode = 'P0001';
    end if;
    v_corrects := jsonb_build_object(
      'number', v_of.code, 'date', v_of.doc_date,
      -- All before VAT: what the invoice was worth, what is right, the
      -- difference. A refund receipt has no such figures.
      'figures', case when p_kind = 'CN' then jsonb_build_object(
        'original', platform_private.paper_net(v_of.content) - v_earlier_net,
        'difference', platform_private.paper_net(jsonb_build_object('rate_groups', v_groups)),
        'right', platform_private.paper_net(v_of.content) - v_earlier_net
          - platform_private.paper_net(jsonb_build_object('rate_groups', v_groups))) end,
      'earlier', v_earlier,
      -- What the invoice had left of each rate before this note, as the
      -- refund's row says: what its VAT is checked against. Not printed.
      'invoice_left', case when p_kind = 'CN' and v_row.invoice_left is not null then (
        select coalesce(jsonb_agg(
          jsonb_build_object(
            'rate_bp', l.value -> 'rate_bp', 'net', (l.value ->> 'net')::bigint,
            'vat', (l.value ->> 'vat')::bigint)
          order by (l.value ->> 'rate_bp')::integer nulls last), '[]'::jsonb)
        from jsonb_array_elements(v_row.invoice_left) l(value)) end);
    -- Why, in words of ours: by what the money was given back on, and only
    -- then by the order's status, which is today's: a note made late may
    -- come after a cancel that had nothing to do with it. A refund because
    -- of a cancel is on no such charge: the cancel voids every charge, and
    -- no refund takes from a void one.
    v_reason := case
      when exists (
        select 1 from jsonb_array_elements(v_alloc) a(value)
        join platform.order_charges c
          on c.tenant_id = p_tenant_id and c.id = (a.value ->> 'charge_id')::uuid
        where c.kind = 'early_return') then 'shorter_rental'
      when exists (
        select 1 from jsonb_array_elements(v_alloc) a(value)
        join platform.order_charges c
          on c.tenant_id = p_tenant_id and c.id = (a.value ->> 'charge_id')::uuid
        where c.kind = 'difference') then 'price_changed'
      when v_order.status = 'canceled' then 'booking_canceled'
      else 'other'
    end;
  end if;

  -- Where the deposit stands: by all the ledger holds now (the header: never
  -- by created_at), and only of deposits that have a slip. A hold on a card, and a deposit taken
  -- before papers were on, have none: they are on no slip and in no sum of
  -- one (and giving such a deposit back makes no paper: paper_due()).
  if v_slip then
    select coalesce(jsonb_agg(
        jsonb_build_object('number', d.code, 'amount', d.total)
        order by p.created_at, d.year, d.number), '[]'::jsonb),
      coalesce(sum(d.total), 0)
    into v_slips, v_taken
    from platform.payments p
    join platform.documents d
      on d.tenant_id = p.tenant_id and d.payment_id = p.id and d.kind = 'DP'
      and d.status = 'issued'
    where p.tenant_id = p_tenant_id and p.order_id = v_row.order_id
      and p.kind = 'deposit_in';
    -- A deposit slip is being made: its own row counts, its paper is not
    -- there yet.
    if p_kind = 'DP' then
      v_taken := v_taken + v_row.amount;
    end if;
    select coalesce(sum(p.amount), 0) into v_back
    from platform.payments p
    where p.tenant_id = p_tenant_id and p.order_id = v_row.order_id
      and p.kind = 'deposit_out' and p.id <> v_row.id
      and platform_private.paper_deposit_slip(p_tenant_id, p.id) is not null
      -- A return the server has reversed is counted back: the shop holds
      -- that money again.
      and not exists (
        select 1 from platform.payments v
        where v.tenant_id = p_tenant_id and v.kind = 'reversal'
          and v.reverses_payment_id = p.id);
    -- What was kept: the payments made from such a deposit, by the charge
    -- each paid, as that charge stands on its receipt. A charge removed
    -- since has no name here (the money moved to the order's credit); kept
    -- money on no charge stands the same way.
    select coalesce(jsonb_agg(jsonb_build_object(
        'charge', k.sort, 'title', k.title, 'amount', k.amount)
        order by (k.sort is null), k.seq nulls last), '[]'::jsonb),
      coalesce(sum(k.amount), 0)
    into v_kept, v_kept_sum
    from (
      select case when not (c.says ->> 'void')::boolean then c.says -> 'charge' end as sort,
        case when not (c.says ->> 'void')::boolean then c.says -> 'title' end as title,
        c.seq, c.amount
      from (
        select platform_private.paper_charge(p_tenant_id, a.charge_id, v_language, v_zone)
            as says,
          min(oc.seq) as seq, sum(a.amount)::bigint as amount
        from platform.payments p
        join platform.payment_allocations a
          on a.tenant_id = p.tenant_id and a.payment_id = p.id and a.reason = 'receipt'
        join platform.order_charges oc on oc.tenant_id = a.tenant_id and oc.id = a.charge_id
        where p.tenant_id = p_tenant_id and p.order_id = v_row.order_id
          and p.kind = 'payment'
          and platform_private.paper_deposit_slip(p_tenant_id, p.capture_id) is not null
        group by a.charge_id
        having sum(a.amount) > 0
      ) c
      union all
      select null, null, null, r.rest
      from (
        select (coalesce(sum(p.amount), 0) - coalesce((
          select sum(a.amount)
          from platform.payments p2
          join platform.payment_allocations a
            on a.tenant_id = p2.tenant_id and a.payment_id = p2.id and a.reason = 'receipt'
          where p2.tenant_id = p_tenant_id and p2.order_id = v_row.order_id
            and p2.kind = 'payment'
            and platform_private.paper_deposit_slip(p_tenant_id, p2.capture_id)
              is not null), 0))::bigint as rest
        from platform.payments p
        where p.tenant_id = p_tenant_id and p.order_id = v_row.order_id
          and p.kind = 'payment'
          and platform_private.paper_deposit_slip(p_tenant_id, p.capture_id) is not null
      ) r
      where r.rest > 0
    ) k;
    v_held := v_taken - v_kept_sum - v_back
      - case when p_kind = 'DR' then v_row.amount else 0 end;
    if v_held < 0 or jsonb_array_length(v_slips) > 200 then
      raise exception 'paper_sum_mismatch' using errcode = 'P0001';
    end if;
  end if;

  v_buyer := platform_private.paper_buyer(p_tenant_id, v_row.order_id);
  if v_order.number is null or v_order.number < 1 then
    raise exception 'paper_sum_mismatch' using errcode = 'P0001';
  end if;

  return jsonb_build_object(
    'language', v_language,
    'seller', jsonb_build_object(
      'legal_name', platform_private.paper_text(v_set.legal_name, 300, 'paper_text_unprintable'),
      -- The shop's everyday name, when it differs.
      'trade_name', case when v_shop.name is distinct from v_set.legal_name
        then platform_private.paper_text(v_shop.name, 300, null) end,
      'address', platform_private.paper_text(v_set.address, 600, 'paper_text_unprintable'),
      'tax_id', platform_private.paper_text(v_set.tax_id, 60, 'paper_text_unprintable'),
      'branch', platform_private.paper_branch(v_set.branch, 'paper_text_unprintable'),
      'phone', null,
      'email', null,
      'how_to_pay', null,
      -- Only a footer our server has measured (document_settings).
      'footer', case when v_set.footer_measured
        then platform_private.paper_text(v_set.footer, 500, 'paper_text_unprintable') end),
    'buyer', jsonb_build_object(
      'name', platform_private.paper_text(v_buyer ->> 'name', 300, 'paper_name_unprintable'),
      'address', platform_private.paper_text(v_buyer ->> 'address', 600, 'paper_name_unprintable'),
      'tax_id', platform_private.paper_text(v_buyer ->> 'tax_id', 60, 'paper_name_unprintable'),
      'branch', platform_private.paper_branch(v_buyer ->> 'branch', 'paper_name_unprintable'),
      'nationality', null,
      'passport_encrypted', null),
    'order', jsonb_build_object(
      'number', v_order.number,
      'place', platform_private.paper_text(v_place, 300, null)),
    'lines', v_lines,
    'rate_groups', v_groups,
    'prices_include_vat', v_shop.inclusive,
    'payment', jsonb_build_object(
      'method', v_row.method,
      'at', to_char(v_row.received_at at time zone v_zone, 'YYYY-MM-DD"T"HH24:MI')),
    'corrects', v_corrects,
    'reason', v_reason,
    'reason_typed', null,
    'deposit_slip_numbers', case when p_kind = 'DR' then v_slips end,
    'deposit_held_after', v_held,
    'deposit_return', case when p_kind = 'DR' then jsonb_build_object(
      'taken', v_taken, 'kept', v_kept, 'returned_earlier', v_back) end,
    'bill', null,
    'agreement', null);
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
-- 'undone', 'reversed', 'marketplace', 'withholds_tax').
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
    'buyer', (
      select jsonb_strip_nulls(b.buyer) || jsonb_build_object('name', b.buyer -> 'name')
      from (select platform_private.paper_buyer(p_tenant_id, p_order_id) as buyer) b),
    'documents', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'document_id', d.id, 'kind', d.kind, 'code', d.code, 'date', d.doc_date,
          'total', d.total, 'currency', d.currency, 'status', d.status,
          'payment_id', d.payment_id,
          'corrects_document_id', d.corrects_document_id,
          'replaces_document_id', d.replaces_document_id,
          'first_printed_at', d.first_printed_at,
          'look', coalesce((
            select p.vat_from_invoice from platform.payments p
            where p.tenant_id = d.tenant_id and p.id = d.payment_id), false))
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

-- The kind's name as the part that draws knows it (content.ts, paperKinds).
create function platform_private.paper_kind_name(p_kind text)
returns text
language sql
immutable
set search_path = ''
as $function$
  select case p_kind
    when 'TI' then 'tax_invoice' when 'RC' then 'receipt' when 'CN' then 'credit_note'
    when 'RF' then 'refund_receipt' when 'DP' then 'deposit_slip'
    when 'DR' then 'deposit_return_slip' when 'INV' then 'invoice'
  end;
$function$;

revoke all on function platform_private.paper_kind_name(text)
  from public, anon, authenticated, service_role;

-- One paper, whole. `paper` is what the PDF is drawn from and nothing else:
-- the `Paper` of apps/platform/lib/papers/content.ts, as parsePaper() reads
-- it. `document` is the row, for the screen.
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
  return jsonb_build_object(
    'ok', true,
    'document', v_doc,
    'paper', jsonb_build_object(
      'kind', platform_private.paper_kind_name(v_doc ->> 'kind'),
      'template_version', v_doc -> 'template_version',
      'number', v_doc -> 'code',
      'date', v_doc -> 'doc_date',
      'currency', v_doc -> 'currency',
      'currency_exponent', v_doc -> 'currency_exponent',
      'total', v_doc -> 'total',
      'status', v_doc -> 'status',
      'replaces', v_doc -> 'replaces_code',
      'content', v_doc -> 'content'));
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
        'vat', platform_private.paper_vat(d.content),
        'order_id', d.order_id, 'order_code', o.code,
        'payment_id', d.payment_id, 'buyer_name', d.content -> 'buyer' ->> 'name',
        'corrects_code', coalesce(
          d.content -> 'corrects' ->> 'number', d.content ->> 'deposit_slip_number'),
        'first_printed_at', d.first_printed_at,
        'look', coalesce((
          select p.vat_from_invoice from platform.payments p
          where p.tenant_id = d.tenant_id and p.id = d.payment_id), false),
        'created_at', d.created_at) as row
    from platform.documents d
    join platform.orders o on o.tenant_id = d.tenant_id and o.id = d.order_id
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
--   branch_unfit           not 'head_office' and not five digits
-- THE FOOTER is saved as typed and is then "not measured": it stands on no
-- paper until our server has measured it and said so
-- (platform.mark_footer_measured()).
-- A text loses the spaces around it, and a blank one is saved as none.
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
  -- A text loses the spaces around it; a blank one is none (null).
  if p_settings ? 'legal_name' then
    v_new.legal_name := btrim(p_settings ->> 'legal_name');
  end if;
  if p_settings ? 'address' then
    v_new.address := btrim(p_settings ->> 'address');
  end if;
  if p_settings ? 'tax_id' then
    v_new.tax_id := btrim(p_settings ->> 'tax_id');
  end if;
  if p_settings ? 'branch' then
    v_new.branch := btrim(p_settings ->> 'branch');
  end if;
  if p_settings ? 'footer' then
    v_new.footer := btrim(p_settings ->> 'footer', ' ' || chr(9) || chr(10) || chr(13));
  end if;
  foreach v_key in array array['legal_name', 'address', 'tax_id', 'branch', 'footer'] loop
    if platform_private.paper_text_problem(to_jsonb(v_new) ->> v_key, 600) = 'empty' then
      v_new := jsonb_populate_record(v_new, jsonb_build_object(v_key, null));
    end if;
  end loop;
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
    if platform_private.paper_text_problem(to_jsonb(v_new) ->> v_key, 600) is not null then
      return jsonb_build_object('ok', false, 'reason', 'unprintable', 'field', v_key);
    end if;
  end loop;
  if v_new.branch is not null and v_new.branch <> 'head_office'
    and v_new.branch !~ '^[0-9]{5}$'
  then
    return jsonb_build_object('ok', false, 'reason', 'branch_unfit');
  end if;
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

-- OUR SERVER SAYS A FOOTER FITS. Settings, Documents measures the footer
-- with the code that draws it (shopTextProblems()) and then calls this with
-- the very text it measured. The mark is set only while the saved footer is
-- still that text, letter for letter; anything else answers
--   { ok: false, reason: 'footer_changed' }   and marks nothing.
-- For the server alone (42501 for anybody else). One lock: the settings row.
create function platform.mark_footer_measured(p_tenant_id uuid, p_footer text)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if platform_private.app_role() is distinct from 'service_role' then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  update platform.document_settings s
  set footer_measured = true
  where s.tenant_id = p_tenant_id and s.footer is not null and s.footer = p_footer;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'footer_changed');
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;

revoke all on function platform.mark_footer_measured(uuid, text) from public, anon;
revoke all on function platform.mark_footer_measured(uuid, text) from authenticated;
grant execute on function platform.mark_footer_measured(uuid, text) to service_role;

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
      ('platform_private.paper_text_problem(text,integer)', array['search_path=""'], false,
        'i', array[]::text[]),
      ('platform_private.paper_text(text,integer,text)', array['search_path=""'], false, 'i',
        array[]::text[]),
      ('platform_private.currency_exponent(text)', array['search_path=""'], false, 'i',
        array[]::text[]),
      ('platform_private.paper_branch(text,text)', array['search_path=""'], false, 'i',
        array[]::text[]),
      ('platform_private.paper_net(jsonb)', array['search_path=""'], false, 'i',
        array[]::text[]),
      ('platform_private.paper_vat(jsonb)', array['search_path=""'], false, 'i',
        array[]::text[]),
      ('platform_private.paper_kind_name(text)', array['search_path=""'], false, 'i',
        array[]::text[]),
      ('platform_private.paper_corrects(uuid,uuid,text)', array['search_path=""'], true, 's',
        array[]::text[]),
      ('platform_private.paper_deposit_slip(uuid,uuid)', array['search_path=""'], true, 's',
        array[]::text[]),
      ('platform_private.paper_charge(uuid,uuid,text,text)', array['search_path=""'], true,
        's', array[]::text[]),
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
        array['lock_timeout=6s', 'search_path=""'], true, 'v', array['authenticated']),
      ('platform.mark_footer_measured(uuid,text)',
        array['lock_timeout=6s', 'search_path=""'], true, 'v', array['service_role'])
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
