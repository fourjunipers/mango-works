-- The signed rental agreement, part A2 (the plan customer-page.md, revision
-- 7, chapters 5, 7, 9 and 14). The customer reads the shop's terms on the
-- shop's device, fills in the details and signs; this is the database's half.
-- The page itself is part B1: nothing calls these functions yet.
--
-- WHAT IT BRINGS
--   platform.agreements              one row per signed agreement. A row is
--     there only once it is signed, and never before. Never changed, never
--     deleted but with the shop; only "checked", and what "Delete customer"
--     erases, may be written later (agreements_guard()).
--   Doors, for owners, managers and staff (each checks the role):
--     platform.agreement_offer(tenant, order, language)   what is signed.
--     platform.sign_agreement(tenant, request)            signs it.
--     platform.agreement_view(tenant, agreement)          one, in full.
--     platform.order_agreements(tenant, order)            the order's list.
--     platform.mark_agreement_checked(tenant, agreement)
--   Inside (platform_private), callable by nobody from outside, no role
--   check: agreement_offer_core(), sign_agreement_core(),
--     agreement_view_core() (the link, the PDF and the copy in Drive will
--     use them), agreement_details(), agreement_details_differ(),
--     agreement_strokes_problem(), order_has_cover(), agreement_hash().
--   platform.anonymise_customer(), re-created from its latest body
--     (20270101003620, checksum below) with ONE new statement: it erases the
--     signature, the phone, the email and the address on the agreements of
--     the customer and of everybody whose merges lead to them.
--
-- WHAT IS SIGNED. `content`: the order's half as agreement_offer_core() put
-- it together (shop, bikes, other things, every money line, total, deposit),
-- which version of the terms in which language, the ticked sentences, and
-- the cover question with the answer, word for word. Beside it, apart: name,
-- nationality, phone, email, address, strokes. Both have a SHA-256 that can
-- be worked out again from the row alone:
--   content_hash    content::text, in UTF-8
--   personal_hash   {name, nationality, phone, email, address, strokes,
--                   random}::text (jsonb, nulls kept), in UTF-8
-- The random value goes with the personal part, so that a hash left behind
-- can't be guessed back to an address.
--
-- ONE LOOK. agreement_offer_core() is `stable` and is called in ONE
-- statement, by the signing after its locks: all its reads see the database
-- as it was when that statement began. It has a read of its own beside
-- order_view(), which asks for a signed-in person's role;
-- tests/db/agreement-offer.test.ts holds the two to the same answer. WHOEVER
-- CHANGES ONE CHANGES THE OTHER.
--
-- COVER. order_has_cover() says no for every order until the platform knows
-- which product is damage cover. Only the inside of that one function
-- changes then.
--
-- THE HISTORY has a trigger of its own, agreements_audit(): ids, version,
-- way, who, when, and the NAMES of erased fields. Never a typed word, a name
-- or a stroke. The shared audit trigger writes whole rows and must not be
-- put on this table: the delete doesn't reach that history.
-- No refusal and no error repeats a typed word either: every value is
-- checked before the insert, so no constraint of the table ever fails and
-- prints the row.
--
-- LOCKS (root CLAUDE.md, Lock order). No advisory lock. Signing takes the
-- order's row `for no key update` (class 3.1), then its customer's row `for
-- key share` (class 3.6), then inserts its row, after all of today's
-- classes; the insert's keys take the shop's, the order's, the version's and
-- the user's rows `for key share`. "Delete customer" takes the customer and
-- then that customer's agreements: the same direction.
-- mark_agreement_checked() takes the one agreement's row, by its update.
-- 6-second lock timeout everywhere; signing answers `try_again` itself for
-- 55P03 and 40P01, a caller adds 57014.
--
-- This migration's own locks: SHARE ROW EXCLUSIVE on the four tables the new
-- keys point at, under the 3-second transaction-local lock timeout: a wait
-- fails with nothing kept (55P03) and the push can be sent again.
--
-- Written once for Supabase and Neon: no auth.*, no extension, no role
-- setting, no POSIX class in a pattern.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.tenants in share row exclusive mode;
  lock table platform.users in share row exclusive mode;
  lock table platform.orders in share row exclusive mode;
  lock table platform.agreement_versions in share row exclusive mode;
end
$$;

-- 1. What this migration expects to find ------------------------------------------------------
-- The function it re-creates, as 20270101003620 left it.
do $guard$
declare
  v_md5 text;
begin
  select md5(p.prosrc) into v_md5 from pg_proc p
  where p.oid = to_regprocedure('platform.anonymise_customer(uuid,jsonb)');
  if v_md5 is distinct from 'b5d7fab071f1a2a772922285a2c756bf' then
    raise exception 'platform.anonymise_customer(uuid,jsonb) is not the body its latest migration left (md5 %)',
      v_md5;
  end if;
end;
$guard$;

create temporary table agreements_functions_before on commit drop as
select p.oid, p.proowner, p.proacl::text as acl, p.proconfig, p.prosecdef, p.provolatile
from pg_proc p
where p.oid = 'platform.anonymise_customer(uuid,jsonb)'::regprocedure;

-- 2. The table ----------------------------------------------------------------------------------
create table platform.agreements (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null constraint agreements_tenant_id_fkey
    references platform.tenants (id) on delete cascade,
  order_id uuid not null,
  -- The order's customer when it was signed: a plain id. A merge gives the
  -- order to the kept customer and leaves this one as it is; the delete
  -- follows the merges.
  customer_id uuid not null,
  version_id uuid not null,
  language text not null constraint agreements_language_check check (language in ('en', 'th')),
  -- The link and paper bring their own.
  way text not null constraint agreements_way_check check (way in ('device')),
  -- Which drawing, and which words of ours, the page and the PDF use for it.
  drawing smallint not null constraint agreements_drawing_check check (drawing = 2),
  content jsonb not null constraint agreements_content_check check (
    jsonb_typeof(content) = 'object'),
  content_hash bytea not null constraint agreements_content_hash_check check (
    octet_length(content_hash) = 32),
  answer text not null constraint agreements_answer_check check (
    answer in ('yes', 'no', 'not_asked', 'on_order')),
  name text not null,
  nationality text not null,
  phone text,
  email text,
  address text,
  strokes jsonb,
  random text,
  personal_hash bytea not null constraint agreements_personal_hash_check check (
    octet_length(personal_hash) = 32),
  -- Random, one per page that was given: a second try finds the first.
  page_key uuid not null,
  given_by uuid not null constraint agreements_given_by_fkey references platform.users (id),
  signed_at timestamptz not null,
  -- The names of the details that differed from the customer's record when it
  -- was signed. Empty: nothing to check.
  differs text[] not null,
  checked_at timestamptz,
  checked_by uuid constraint agreements_checked_by_fkey references platform.users (id),
  erased_at timestamptz,
  constraint agreements_tenant_id_id_key unique (tenant_id, id),
  constraint agreements_page_key unique (tenant_id, order_id, page_key),
  constraint agreements_order_fkey
    foreign key (tenant_id, order_id) references platform.orders (tenant_id, id),
  -- An ordinary key, not `on delete restrict`: the shop can still be deleted.
  constraint agreements_version_fkey
    foreign key (tenant_id, version_id) references platform.agreement_versions (tenant_id, id),
  constraint agreements_checked_check check ((checked_at is null) = (checked_by is null)),
  -- The personal part is whole, or erased as a whole.
  constraint agreements_erased_check check (
    case when erased_at is null then num_nulls(phone, strokes, random) = 0
    else num_nonnulls(phone, email, address, strokes, random) = 0 end)
);

comment on table platform.agreements is
  'Signed rental agreements. A row exists only once it is signed, by sign_agreement(); it never changes, but for "checked" and what "Delete customer" erases. Nobody reads it directly.';
comment on column platform.agreements.content_hash is 'SHA-256 of content::text, in UTF-8.';
comment on column platform.agreements.personal_hash is
  'SHA-256 of jsonb_build_object(name, nationality, phone, email, address, strokes, random)::text, in UTF-8, as signed.';

create index agreements_order on platform.agreements (tenant_id, order_id, signed_at desc);
create index agreements_customer on platform.agreements (tenant_id, customer_id);
create index agreements_version on platform.agreements (tenant_id, version_id);
create index agreements_given_by on platform.agreements (given_by);
create index agreements_checked_by on platform.agreements (checked_by) where checked_by is not null;

-- 3. The guard ------------------------------------------------------------------------------------
-- Two changes go through, each once and with nothing else in it:
--   checked  checked_at and checked_by, from empty to filled in;
--   erased   phone, email, address, strokes and the random value, all to
--            empty, only while anonymise_customer() is erasing this very
--            customer (its transaction-local marker, platform.erasing_customer).
-- A delete only as the cascade of the shop's.
create function platform_private.agreements_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  c_checked constant text[] := array['checked_at', 'checked_by'];
  c_erased constant text[] := array[
    'phone', 'email', 'address', 'strokes', 'random', 'erased_at'];
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from platform.tenants t where t.id = old.tenant_id) then
      return old;
    end if;
  elsif old.checked_at is null and new.checked_at is not null
    and to_jsonb(new) - c_checked = to_jsonb(old) - c_checked
  then
    return new;
  elsif old.erased_at is null and new.erased_at is not null
    and current_setting('platform.erasing_customer', true) is not distinct from old.customer_id::text
    and to_jsonb(new) - c_erased = to_jsonb(old) - c_erased
  then
    return new;
  end if;
  raise exception 'append_only' using errcode = '42501',
    detail = 'a signed agreement never changes';
end;
$function$;

create trigger agreements_guard
before update or delete on platform.agreements
for each row execute function platform_private.agreements_guard();

create trigger agreements_no_truncate
before truncate on platform.agreements
for each statement execute function platform_private.ledger_no_truncate();

-- 4. Row security and grants --------------------------------------------------------------------
-- Nobody reads it directly, the server neither: through the functions only.
alter table platform.agreements enable row level security;
create policy "Nobody reads signed agreements directly" on platform.agreements
  for select to authenticated using (false);
revoke all on table platform.agreements from public, anon, authenticated, service_role;

-- 5. The typed details ----------------------------------------------------------------------------
-- The one list of lengths and forms. The cleaning is save_customer()'s
-- (20270101003620), written once more: it can't be called alone there.
-- agreement-details.test.ts sends one list of values through both.
-- Answers {"details": {name, nationality, phone, email, address}} as they
-- are stored, or {"field", "why"} for the first that can't be signed:
--   missing    name, nationality or phone is empty
--   too_long   200 (name), 40 (phone), 320 (email), 500 (address)
--   form       not a country's two letters, not an email address
--   letters    a tab or a line break (they pass in the address only), a sign
--              that turns the writing direction, another invisible one, or a
--              letter the papers' font can't print
-- It takes nothing out: our server does that before it calls. Never a word
-- of what was typed, in the answer or in an error.
create function platform_private.agreement_details(p_details jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  c_fields constant text[] := array['name', 'nationality', 'phone', 'email', 'address'];
  -- As in save_customer().
  c_spaces constant text := E'\u0009-\u000d\u001c-\u001f\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000';
  c_breaks constant text := E'[\u0009\u000a\u000d]';
  -- The other control signs, the line and paragraph separators, and what
  -- Unicode calls ignorable: joiners, direction signs, fillers, selectors,
  -- tags. paper_text_problem() lets many of them through, because the
  -- papers' drawing leaves them out.
  c_unseen constant text := E'[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u00ad\u034f\u061c'
    '\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u2028-\u202e\u2060-\u206f\u3164'
    '\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufff8\U0001bca0-\U0001bca3\U0001d173-\U0001d17a'
    '\U000e0000-\U000e0fff]';
  v_field text;
  v_raw text;
  v_value text;
  v_squeezed text;
  v_most integer;
  v_problem text;
  v_done jsonb := '{}'::jsonb;
begin
  if jsonb_typeof(p_details) is distinct from 'object'
    or p_details - c_fields <> '{}'::jsonb
    or exists (
      select 1 from jsonb_each(p_details) d(key, value)
      where jsonb_typeof(d.value) not in ('string', 'null'))
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  foreach v_field in array c_fields loop
    v_raw := p_details ->> v_field;
    if v_raw ~ c_unseen or (v_field <> 'address' and v_raw ~ c_breaks) then
      return jsonb_build_object('field', v_field, 'why', 'letters');
    end if;
    v_value := nullif(btrim(v_raw), '');
    if v_value is null then
      if v_field in ('name', 'nationality', 'phone') then
        return jsonb_build_object('field', v_field, 'why', 'missing');
      end if;
      v_done := v_done || jsonb_build_object(v_field, null);
      continue;
    end if;

    v_most := case v_field
      when 'name' then 200 when 'nationality' then 2 when 'phone' then 40
      when 'email' then 320 else 500 end;
    if v_field = 'phone' then
      v_squeezed := regexp_replace(
        v_value, '^((\+|00)[' || c_spaces || ']*[1-9][0-9]{0,2})[' || c_spaces || ']*\(0\)', '\1');
      v_squeezed := regexp_replace(v_squeezed, '[' || c_spaces || '().-]', '', 'g');
      if v_squeezed ~ '^00[1-9][0-9]{6,14}$' then
        v_squeezed := '+' || substr(v_squeezed, 3);
      end if;
      if v_squeezed ~ '^\+[1-9][0-9]{6,14}$' then
        v_value := v_squeezed;
      end if;
    elsif v_field = 'nationality' then
      v_value := upper(v_value);
      if v_value !~ '^[A-Z]{2}$' then
        return jsonb_build_object('field', v_field, 'why', 'form');
      end if;
    end if;
    if length(v_value) > v_most then
      return jsonb_build_object('field', v_field, 'why', 'too_long');
    end if;
    if v_field = 'email' and v_value !~ (
      '^[^@' || c_spaces || ']+@[^@' || c_spaces || ']+\.[^@' || c_spaces || ']+$')
    then
      return jsonb_build_object('field', v_field, 'why', 'form');
    end if;
    v_problem := platform_private.paper_text_problem(v_value, v_most);
    if v_problem is not null then
      return jsonb_build_object('field', v_field, 'why', 'letters');
    end if;
    v_done := v_done || jsonb_build_object(v_field, v_value);
  end loop;
  return jsonb_build_object('details', v_done);
end;
$function$;

-- Which of the signed details differ from the customer's record: names of
-- fields only. For the comparison alone, two phone numbers are one without
-- spaces, brackets, dots and hyphens, and "0" with a rest is "+", one to
-- three digits and the same rest. Capitals don't count in an email, nor the
-- kind of line end in an address.
create function platform_private.agreement_details_differ(p_details jsonb, p_customer platform.customers)
returns text[]
language plpgsql
immutable
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  c_spaces constant text := E'\u0009-\u000d\u001c-\u001f\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000';
  v_signed text := regexp_replace(p_details ->> 'phone', '[' || c_spaces || '().-]', '', 'g');
  v_known text := regexp_replace(p_customer.phone, '[' || c_spaces || '().-]', '', 'g');
  v_differs text[] := '{}';
begin
  if p_details ->> 'name' is distinct from p_customer.full_name then
    v_differs := v_differs || 'name'::text;
  end if;
  if p_details ->> 'nationality' is distinct from p_customer.nationality then
    v_differs := v_differs || 'nationality'::text;
  end if;
  if v_signed is distinct from v_known
    and not exists (
      select 1 from (values (v_signed, v_known), (v_known, v_signed)) p(home, abroad)
      where p.home ~ '^0[0-9]{6,14}$' and p.abroad ~ '^\+[1-9][0-9]+$'
        and length(p.abroad) - length(p.home) between 1 and 3
        and right(p.abroad, length(p.home) - 1) = substr(p.home, 2))
  then
    v_differs := v_differs || 'phone'::text;
  end if;
  if lower(p_details ->> 'email') is distinct from lower(p_customer.email::text) then
    v_differs := v_differs || 'email'::text;
  end if;
  if regexp_replace(p_details ->> 'address', E'\r\n?', E'\n', 'g')
    is distinct from regexp_replace(p_customer.local_address, E'\r\n?', E'\n', 'g')
  then
    v_differs := v_differs || 'address'::text;
  end if;
  return v_differs;
end;
$function$;

-- The signature: a list of strokes, each a flat list of its points, "x, y,
-- x, y, …", whole numbers from 0 to 9999, as JSON. Null when it is one, else
-- why not: `missing`, `form`, `too_large` (over 200 strokes or 10,000 points,
-- which keeps it under 100 KB) or `too_small` (under 5 points, or under 30
-- both wide and high).
-- A number is only written out once it is known to be small.
create function platform_private.agreement_strokes_problem(p_strokes jsonb)
returns text
language plpgsql
immutable
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_numbers bigint;
  v_wide numeric;
  v_high numeric;
begin
  if coalesce(jsonb_typeof(p_strokes), 'null') = 'null' or p_strokes = '[]'::jsonb then
    return 'missing';
  end if;
  if jsonb_typeof(p_strokes) <> 'array' then
    return 'form';
  end if;
  if jsonb_array_length(p_strokes) > 200 then
    return 'too_large';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_strokes) s(stroke)
    where jsonb_typeof(s.stroke) <> 'array')
  then
    return 'form';
  end if;
  select sum(jsonb_array_length(s.stroke)) into v_numbers
  from jsonb_array_elements(p_strokes) s(stroke);
  if v_numbers > 20000 then
    return 'too_large';
  end if;
  if exists (
      select 1 from jsonb_array_elements(p_strokes) s(stroke)
      where jsonb_array_length(s.stroke) = 0 or jsonb_array_length(s.stroke) % 2 <> 0)
    or exists (
      select 1
      from jsonb_array_elements(p_strokes) s(stroke)
      cross join lateral jsonb_array_elements(s.stroke) n(value)
      where case when jsonb_typeof(n.value) = 'number'
        then (n.value)::numeric not between 0 and 9999 or scale((n.value)::numeric) <> 0
        else true end)
  then
    return 'form';
  end if;
  select max(n.value::numeric) filter (where n.place % 2 = 1)
      - min(n.value::numeric) filter (where n.place % 2 = 1),
    max(n.value::numeric) filter (where n.place % 2 = 0)
      - min(n.value::numeric) filter (where n.place % 2 = 0)
  into v_wide, v_high
  from jsonb_array_elements(p_strokes) s(stroke)
  cross join lateral jsonb_array_elements(s.stroke) with ordinality n(value, place);
  if v_numbers < 10 or greatest(v_wide, v_high) < 30 then
    return 'too_small';
  end if;
  return null;
end;
$function$;

-- 6. Hashes, and cover ------------------------------------------------------------------------------
create function platform_private.agreement_hash(p_value jsonb)
returns bytea
language sql
immutable
set search_path = ''
set lock_timeout = '6s'
as $function$
  select sha256(convert_to(p_value::text, 'UTF8'));
$function$;

-- "Has this order cover?", of cover that isn't canceled; with a line named:
-- "is this line of the order cover?" (the mark in the signed content, on a
-- canceled one too). No, for every order, until the platform knows which
-- product is damage cover: then the inside of this one function changes. It
-- must stay `stable`: the offer is one look.
create function platform_private.order_has_cover(
  p_tenant_id uuid,
  p_order_id uuid,
  p_line_id uuid default null
)
returns boolean
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select false;
$function$;

-- 7. The offer --------------------------------------------------------------------------------------
-- What the customer is shown, and signs. No role check: callable by nobody
-- from outside. {ok: true, order, order_hash, terms, customer}, or {ok:
-- false, reason}: not_found, order_canceled, hold_expired (its hold
-- has run out: settle_order_hold() cancels an online order and makes a
-- shop's own a draft), no_customer, customer_deleted, no_terms.
--   order     the order's half, signed as it is: hashed for the comparison
--             at Sign. Left out on purpose: what was paid, picked up or
--             returned, and every note. Times are UTC. Only a vehicle has
--             `units`, each with its plate or, without one, its frame number.
--   terms     the newest version, all its languages, and `language`: the
--             one asked for if the version has it, else English, else the
--             one there is.
--   customer  what the shop knows, to fill the page in. Never hashed.
create function platform_private.agreement_offer_core(
  p_tenant_id uuid,
  p_order_id uuid,
  p_language text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  c_time constant text := 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
  v_order platform.orders%rowtype;
  v_customer platform.customers%rowtype;
  v_version platform.agreement_versions%rowtype;
  v_shop record;
  v_place record;
  v_rentals jsonb;
  v_lines jsonb;
  v_vat_on_top bigint;
  v_total bigint;
  v_half jsonb;
begin
  select * into v_order from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_order.status = 'canceled' then
    return jsonb_build_object('ok', false, 'reason', 'order_canceled');
  end if;
  -- Whoever made it: its bikes are free for others now. Nothing is changed
  -- here; the next order function settles it.
  if v_order.status = 'new' and v_order.hold_expires_at <= clock_timestamp() then
    return jsonb_build_object('ok', false, 'reason', 'hold_expired');
  end if;
  if v_order.customer_id is null then
    return jsonb_build_object('ok', false, 'reason', 'no_customer');
  end if;
  select * into v_customer from platform.customers c
  where c.tenant_id = p_tenant_id and c.id = v_order.customer_id;
  if v_customer.anonymised_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'customer_deleted');
  end if;
  select * into v_version from platform.agreement_versions a
  where a.tenant_id = p_tenant_id
  order by a.version desc
  limit 1;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'no_terms');
  end if;

  -- What is rented and not canceled, in order_view()'s order, with
  -- order_view()'s two rules: the units of the live reservations, or once
  -- none is live of the returned ones (a swap's old one left out); and the
  -- product those name now, when they agree.
  select coalesce(jsonb_agg(
      jsonb_build_object(
        'rental_id', n.id, 'name', coalesce(cp.name, p.name),
        'starts_at', to_char(n.starts_at at time zone 'UTC', c_time),
        'ends_at', to_char(n.ends_at at time zone 'UTC', c_time),
        'place', l.name)
      || case when n.product_type = 'vehicle' then jsonb_build_object('units', uu.units)
        else jsonb_build_object('quantity', n.quantity) end
      order by n.position, n.id), '[]'::jsonb)
  into v_rentals
  from platform.rentals n
  join platform.products p on p.tenant_id = p_tenant_id and p.id = n.product_id
  join platform.locations l on l.tenant_id = p_tenant_id and l.id = n.location_id
  left join lateral (
    select bool_or(r.state in ('held', 'reserved', 'out')) as live
    from platform.reservations r
    where r.tenant_id = p_tenant_id and r.rental_id = n.id
  ) s on true
  left join lateral (
    select coalesce(jsonb_agg(
        case when u.plate is null then jsonb_build_object('frame_number', u.frame_number)
          else jsonb_build_object('plate', u.plate) end
        order by r.created_at, r.id, e.place), '[]'::jsonb) as units
    from platform.reservations r
    cross join lateral jsonb_array_elements(
      platform_private.reservation_units(p_tenant_id, r.id)) with ordinality e(value, place)
    join platform.units u
      on u.tenant_id = p_tenant_id and u.id = (e.value ->> 'unit_id')::uuid
    where n.product_type = 'vehicle'
      and r.tenant_id = p_tenant_id and r.rental_id = n.id and r.swapped_at is null
      and case when coalesce(s.live, false) then r.state in ('held', 'reserved', 'out')
        else r.state = 'returned' end
  ) uu on true
  left join lateral (
    select case when count(distinct r.product_id) = 1
      then (array_agg(r.product_id))[1] end as product_id
    from platform.reservations r
    where r.tenant_id = p_tenant_id and r.rental_id = n.id and r.swapped_at is null
      and case when coalesce(s.live, false) then r.state in ('held', 'reserved', 'out')
        else r.state = 'returned' end
  ) cr on true
  left join platform.products cp on cp.tenant_id = p_tenant_id and cp.id = cr.product_id
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status <> 'canceled';

  -- Every line of every charge that isn't void, a canceled bike's too: only
  -- whole charges add up. Its kind, never our word for it and never its note.
  select coalesce(jsonb_agg(jsonb_build_object(
        'rental_id', l.rental_id, 'kind', l.kind, 'name', p.name,
        'from', to_char(l.period_start at time zone 'UTC', c_time),
        'to', to_char(l.period_end at time zone 'UTC', c_time),
        'quantity', l.quantity, 'amount', l.amount, 'vat_rate_bp', l.tax_rate_bp,
        'vat', l.tax_amount, 'vat_included', l.tax_inclusive,
        'cover', platform_private.order_has_cover(p_tenant_id, p_order_id, l.id))
      order by c.created_at, l.position, l.id), '[]'::jsonb),
    coalesce(sum(l.tax_amount) filter (where l.tax_inclusive is false), 0)::bigint
  into v_lines, v_vat_on_top
  from platform.order_lines l
  join platform.order_charges c on c.tenant_id = p_tenant_id and c.id = l.charge_id
  left join platform.products p on p.tenant_id = p_tenant_id and p.id = l.product_id
  where l.tenant_id = p_tenant_id and l.order_id = p_order_id and c.status <> 'void'
    and not platform_private.is_flag_only_charge(c.kind, c.total);
  select coalesce(sum(c.total), 0)::bigint into v_total
  from platform.order_charges c
  where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status <> 'void';

  -- The shop as it is today. Without an address in its papers' settings: the
  -- place where the first bike is picked up, with its address if it has one.
  -- Nothing is invented.
  select t.name, nullif(btrim(d.legal_name), '') as legal_name,
    nullif(btrim(d.address), '') as address
  into v_shop
  from platform.tenants t
  left join platform.document_settings d on d.tenant_id = t.id
  where t.id = p_tenant_id;
  select l.name, nullif(btrim(l.address), '') as address into v_place
  from platform.locations l
  left join lateral (
    select n.product_type, n.position, n.id
    from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status <> 'canceled'
      and n.location_id = l.id
    order by n.product_type = 'vehicle' desc, n.position, n.id
    limit 1
  ) f on true
  where l.tenant_id = p_tenant_id and (f.id is not null or l.is_default)
  order by f.id is null, f.product_type = 'vehicle' desc, f.position, f.id, l.id
  limit 1;

  v_half := jsonb_build_object(
    'number', v_order.number,
    'shop', jsonb_build_object(
      'name', v_shop.name, 'legal_name', v_shop.legal_name,
      'address', coalesce(v_shop.address, v_place.address),
      'place', case when v_shop.address is null then v_place.name end),
    'time_zone', platform_private.order_time_zone(p_tenant_id, p_order_id),
    'bikes', (
      select coalesce(jsonb_agg(e.value order by e.place), '[]'::jsonb)
      from jsonb_array_elements(v_rentals) with ordinality e(value, place)
      where e.value ? 'units'),
    'others', (
      select coalesce(jsonb_agg(e.value order by e.place), '[]'::jsonb)
      from jsonb_array_elements(v_rentals) with ordinality e(value, place)
      where not e.value ? 'units'),
    'lines', v_lines,
    'vat_on_top', v_vat_on_top,
    'total', v_total,
    'deposit', platform_private.deposits_required(p_tenant_id, p_order_id) -> 'required_total',
    'currency', v_order.currency,
    'decimals', platform_private.currency_exponent(v_order.currency),
    'cover', platform_private.order_has_cover(p_tenant_id, p_order_id));

  return jsonb_build_object(
    'ok', true,
    'order', v_half,
    'order_hash', encode(platform_private.agreement_hash(v_half), 'hex'),
    'terms', jsonb_build_object(
      'version', v_version.version, 'format', v_version.format,
      'hash', encode(v_version.hash, 'hex'),
      'language', case when v_version.texts ? p_language then p_language
        when v_version.texts ? 'en' then 'en' else 'th' end,
      'texts', v_version.texts),
    'customer', jsonb_build_object(
      'name', v_customer.full_name, 'nationality', v_customer.nationality,
      'phone', v_customer.phone, 'email', v_customer.email,
      'address', v_customer.local_address));
end;
$function$;

create function platform.agreement_offer(
  p_tenant_id uuid,
  p_order_id uuid,
  p_language text default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if not platform_private.has_role(p_tenant_id, platform_private.booking_roles('orders')) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  return platform_private.agreement_offer_core(p_tenant_id, p_order_id, p_language);
end;
$function$;

-- 8. Signing ------------------------------------------------------------------------------------------
-- p_request, every key there, no other: order_id; key (a random uuid, one
-- per page that was given); version, language (the terms that were read);
-- order_hash (as the offer had it); cover ("yes", "no" or null); ticks (one
-- `true` per sentence); details {name, nationality, phone, email, address};
-- strokes. Another shape raises invalid_request (22023) and repeats nothing.
-- It names no customer: that is the order's.
-- {ok: true, id, signed_at, differs}, with repeat: true for a known key; or
-- {ok: false, reason}, with nothing written:
--   key_used        this key signed something else on this order
--   not_found, order_canceled, no_customer, customer_deleted, no_terms
--   order_changed   with the new offer (none if its hold ran out)
--   terms_changed   with the new offer; only when the order did not change
--   invalid         with `field` (and `why` for a detail or the strokes)
-- `way` and "given by" come from the door.
create function platform_private.sign_agreement_core(
  p_tenant_id uuid,
  p_way text,
  p_given_by uuid,
  p_request jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  c_keys constant text[] := array['order_id', 'key', 'version', 'language', 'order_hash',
    'cover', 'ticks', 'details', 'strokes'];
  c_drawing constant smallint := 2;
  v_order_id uuid;
  v_key uuid;
  v_number bigint;
  v_language text;
  v_order_hash text;
  v_cover text;
  v_ticks jsonb;
  v_ticked integer;
  v_strokes jsonb;
  v_customer_id uuid;
  v_customer platform.customers%rowtype;
  v_row platform.agreements%rowtype;
  v_read jsonb;
  v_details jsonb;
  v_offer jsonb;
  v_version platform.agreement_versions%rowtype;
  v_text jsonb;
  v_answer text;
  v_content jsonb;
  v_random text;
  v_why text;
begin
  -- The shape, before any lock.
  if jsonb_typeof(p_request) is distinct from 'object' or not p_request ?& c_keys
    or p_request - c_keys <> '{}'::jsonb
    or jsonb_typeof(p_request -> 'version') <> 'number'
    or jsonb_typeof(p_request -> 'language') <> 'string'
    or jsonb_typeof(p_request -> 'order_hash') <> 'string'
    or jsonb_typeof(p_request -> 'cover') not in ('string', 'null')
    or jsonb_typeof(p_request -> 'ticks') <> 'array'
    or jsonb_typeof(p_request -> 'details') <> 'object'
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_order_id := platform_private.json_uuid(p_request, 'order_id', 'invalid_request');
  v_key := platform_private.json_uuid(p_request, 'key', 'invalid_request');
  v_number := platform_private.json_int(p_request, 'version', 'invalid_request');
  v_language := p_request ->> 'language';
  v_order_hash := p_request ->> 'order_hash';
  v_cover := p_request ->> 'cover';
  v_ticks := p_request -> 'ticks';
  v_strokes := p_request -> 'strokes';
  if v_order_id is null or v_key is null or v_cover not in ('yes', 'no') then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  -- How many are ticked; -1 for anything that isn't a tick.
  select case when bool_and(t.tick = 'true'::jsonb) is false then -1 else count(*)::integer end
  into v_ticked
  from jsonb_array_elements(v_ticks) t(tick);
  v_read := platform_private.agreement_details(p_request -> 'details');
  v_details := v_read -> 'details';

  -- The order's row, first of all locks.
  select o.customer_id into v_customer_id
  from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = v_order_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- The same key again, before every other question: the first one, whatever
  -- became of the order, the terms or the customer since. Erased meanwhile:
  -- there is nothing left to compare, and the key belongs to that one page.
  select * into v_row
  from platform.agreements a
  where a.tenant_id = p_tenant_id and a.order_id = v_order_id and a.page_key = v_key;
  if found then
    if v_row.erased_at is null and (
        (v_row.content #>> '{terms,version}')::bigint, v_row.language,
        encode(platform_private.agreement_hash(v_row.content -> 'order'), 'hex'),
        case when v_row.answer in ('yes', 'no') then v_row.answer end,
        jsonb_array_length(v_row.content -> 'ticks'),
        jsonb_build_object('name', v_row.name, 'nationality', v_row.nationality,
          'phone', v_row.phone, 'email', v_row.email, 'address', v_row.address),
        v_row.strokes)
      is distinct from (
        v_number, v_language, v_order_hash, v_cover, v_ticked, v_details, v_strokes)
    then
      return jsonb_build_object('ok', false, 'reason', 'key_used');
    end if;
    return jsonb_build_object('ok', true, 'id', v_row.id, 'signed_at', v_row.signed_at,
      'differs', case when v_row.checked_at is null and v_row.erased_at is null
        then to_jsonb(v_row.differs) else '[]'::jsonb end,
      'repeat', true);
  end if;

  -- The order's customer now, and read again after the wait: a merge has
  -- finished before (it takes the order's row), a delete is seen here.
  perform 1 from platform.customers c
  where c.tenant_id = p_tenant_id and c.id = v_customer_id
  for key share;
  select * into v_customer from platform.customers c
  where c.tenant_id = p_tenant_id and c.id = v_customer_id;

  -- What is signed: ONE statement, after the locks. It refuses a canceled
  -- order, one without a customer and a deleted customer itself.
  select platform_private.agreement_offer_core(p_tenant_id, v_order_id, v_language) into v_offer;
  if not (v_offer -> 'ok')::boolean then
    return jsonb_build_object('ok', false, 'reason', case v_offer ->> 'reason'
      when 'hold_expired' then 'order_changed' else v_offer ->> 'reason' end);
  end if;

  -- The order before the terms: other dates or prices are the staff's to
  -- hear of, never shown quietly below new terms.
  if v_offer ->> 'order_hash' <> v_order_hash then
    return jsonb_build_object('ok', false, 'reason', 'order_changed', 'offer', v_offer);
  end if;
  -- The version that was read (it never changes, so this look may be later).
  select * into v_version from platform.agreement_versions a
  where a.tenant_id = p_tenant_id and a.version = v_number;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invalid', 'field', 'version');
  end if;
  if not v_version.texts ? v_language then
    return jsonb_build_object('ok', false, 'reason', 'invalid', 'field', 'language');
  end if;
  if (v_offer #>> '{terms,version}')::bigint <> v_number then
    return jsonb_build_object('ok', false, 'reason', 'terms_changed', 'offer', v_offer);
  end if;

  -- Nothing is missing, and nothing is too much.
  v_text := v_offer #> array['terms', 'texts', v_language];
  if v_details is null then
    return jsonb_build_object('ok', false, 'reason', 'invalid') || v_read;
  end if;
  if v_ticked <> jsonb_array_length(v_text -> 'ticks') then
    return jsonb_build_object('ok', false, 'reason', 'invalid', 'field', 'ticks');
  end if;
  v_answer := case
    when jsonb_typeof(v_text -> 'question') = 'null' then 'not_asked'
    when (v_offer #> '{order,cover}')::boolean then 'on_order'
    else v_cover end;
  if v_answer is null or (v_answer in ('not_asked', 'on_order') and v_cover is not null) then
    return jsonb_build_object('ok', false, 'reason', 'invalid', 'field', 'cover');
  end if;
  v_why := platform_private.agreement_strokes_problem(v_strokes);
  if v_why is not null then
    return jsonb_build_object(
      'ok', false, 'reason', 'invalid', 'field', 'strokes', 'why', v_why);
  end if;

  -- The very offer that was compared, never read a second time.
  v_content := jsonb_build_object(
    'order', v_offer -> 'order',
    'terms', (v_offer -> 'terms') - 'texts',
    'ticks', v_text -> 'ticks',
    'cover', jsonb_build_object(
      'answer', v_answer,
      'question', case when v_answer in ('yes', 'no') then v_text #> '{question,ask}' end,
      'chosen', case when v_answer in ('yes', 'no')
        then v_text #> array['question', v_answer] end));
  v_random := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  insert into platform.agreements (
    tenant_id, order_id, customer_id, version_id, language, way, drawing,
    content, content_hash, answer,
    name, nationality, phone, email, address, strokes, random, personal_hash,
    page_key, given_by, signed_at, differs)
  values (
    p_tenant_id, v_order_id, v_customer_id, v_version.id, v_language, p_way, c_drawing,
    v_content, platform_private.agreement_hash(v_content), v_answer,
    v_details ->> 'name', v_details ->> 'nationality', v_details ->> 'phone',
    v_details ->> 'email', v_details ->> 'address', v_strokes, v_random,
    platform_private.agreement_hash(
      v_details || jsonb_build_object('strokes', v_strokes, 'random', v_random)),
    v_key, p_given_by, clock_timestamp(),
    platform_private.agreement_details_differ(v_details, v_customer))
  returning * into v_row;
  return jsonb_build_object(
    'ok', true, 'id', v_row.id, 'signed_at', v_row.signed_at, 'differs', to_jsonb(v_row.differs));
end;
$function$;

create function platform.sign_agreement(p_tenant_id uuid, p_request jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if not platform_private.has_role(p_tenant_id, platform_private.booking_roles('orders')) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  return platform_private.sign_agreement_core(
    p_tenant_id, 'device', (select platform_private.app_uid()), p_request);
exception
  when lock_not_available or deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- 9. Afterwards ---------------------------------------------------------------------------------------
-- One agreement in full, as it was signed: the only function that returns
-- the strokes. Null when there is none. `texts` is the version's text in the
-- signed language.
create function platform_private.agreement_view_core(p_tenant_id uuid, p_agreement_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select jsonb_build_object(
    'id', a.id, 'order_id', a.order_id, 'customer_id', a.customer_id,
    'way', a.way, 'drawing', a.drawing, 'language', a.language,
    'signed_at', a.signed_at, 'given_by_name', platform_private.person_name(a.given_by),
    'content', a.content, 'content_hash', encode(a.content_hash, 'hex'),
    'answer', a.answer, 'texts', v.texts -> a.language,
    'details', jsonb_build_object('name', a.name, 'nationality', a.nationality,
      'phone', a.phone, 'email', a.email, 'address', a.address),
    'strokes', a.strokes, 'personal_hash', encode(a.personal_hash, 'hex'),
    'differs', to_jsonb(a.differs),
    'to_check', a.differs <> '{}' and a.checked_at is null and a.erased_at is null,
    'checked_at', a.checked_at, 'checked_by_name', platform_private.person_name(a.checked_by),
    'erased_at', a.erased_at)
  from platform.agreements a
  join platform.agreement_versions v on v.tenant_id = a.tenant_id and v.id = a.version_id
  where a.tenant_id = p_tenant_id and a.id = p_agreement_id;
$function$;

create function platform.agreement_view(p_tenant_id uuid, p_agreement_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_agreement jsonb;
begin
  if not platform_private.has_role(p_tenant_id, platform_private.booking_roles('orders')) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  v_agreement := platform_private.agreement_view_core(p_tenant_id, p_agreement_id);
  if v_agreement is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object('ok', true, 'agreement', v_agreement);
end;
$function$;

-- The order's agreements, the newest first: that one counts. Of what was
-- typed only the name ("Signed by …"); never the strokes.
create function platform.order_agreements(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if not platform_private.has_role(p_tenant_id, platform_private.booking_roles('orders')) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if not exists (
    select 1 from platform.orders o where o.tenant_id = p_tenant_id and o.id = p_order_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object('ok', true, 'agreements', coalesce((
    select jsonb_agg(jsonb_build_object(
        'id', a.id, 'signed_at', a.signed_at, 'way', a.way, 'language', a.language,
        'version', a.content #> '{terms,version}',
        'signed_by', a.name, 'given_by_name', platform_private.person_name(a.given_by),
        'answer', a.answer,
        'starts_at', d.starts_at, 'ends_at', d.ends_at,
        'total', a.content #> '{order,total}', 'currency', a.content #> '{order,currency}',
        'decimals', a.content #> '{order,decimals}',
        'differs', to_jsonb(a.differs),
        'to_check', a.differs <> '{}' and a.checked_at is null and a.erased_at is null,
        'checked_at', a.checked_at,
        'checked_by_name', platform_private.person_name(a.checked_by),
        'erased', a.erased_at is not null)
      order by a.signed_at desc, a.id desc)
    from platform.agreements a
    -- One form of time, so the letters sort as the times do.
    left join lateral (
      select min(e.value ->> 'starts_at' collate "C") as starts_at,
        max(e.value ->> 'ends_at' collate "C") as ends_at
      from jsonb_array_elements(
        (a.content #> '{order,bikes}') || (a.content #> '{order,others}')) e(value)
    ) d on true
    where a.tenant_id = p_tenant_id and a.order_id = p_order_id), '[]'::jsonb));
end;
$function$;

-- Staff looked at what differed. Pressed twice, or with nothing to check:
-- the same answer, and the first one stays.
create function platform.mark_agreement_checked(p_tenant_id uuid, p_agreement_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if not platform_private.has_role(p_tenant_id, platform_private.booking_roles('orders')) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  update platform.agreements a
  set checked_at = clock_timestamp(), checked_by = (select platform_private.app_uid())
  where a.tenant_id = p_tenant_id and a.id = p_agreement_id
    and a.checked_at is null and a.erased_at is null and a.differs <> '{}';
  if not found and not exists (
    select 1 from platform.agreements a
    where a.tenant_id = p_tenant_id and a.id = p_agreement_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object('ok', true);
exception
  when lock_not_available or deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- 10. The history ---------------------------------------------------------------------------------------
-- "signed", "checked" or "erased": ids, version, way, who and when, and the
-- names of the fields that held something and were erased. It writes the row
-- itself: the shared helper audit() refuses whoever isn't a member, and a
-- customer with a link won't be one.
create function platform_private.agreements_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_what text;
  v_after jsonb;
begin
  if tg_op = 'INSERT' then
    v_what := 'signed';
    v_after := jsonb_build_object(
      'order_id', new.order_id, 'customer_id', new.customer_id,
      'version', new.content #> '{terms,version}', 'way', new.way,
      'given_by', new.given_by, 'signed_at', new.signed_at);
  elsif new.erased_at is distinct from old.erased_at then
    v_what := 'erased';
    v_after := jsonb_build_object(
      'order_id', new.order_id, 'customer_id', new.customer_id, 'erased_at', new.erased_at,
      'fields', to_jsonb(array_remove(array[
        case when old.phone is not null then 'phone' end,
        case when old.email is not null then 'email' end,
        case when old.address is not null then 'address' end,
        case when old.strokes is not null then 'signature' end], null)));
  else
    v_what := 'checked';
    v_after := jsonb_build_object(
      'order_id', new.order_id, 'customer_id', new.customer_id,
      'checked_by', new.checked_by, 'checked_at', new.checked_at);
  end if;
  insert into platform.audit_events (tenant_id, entity, entity_id, action, actor, before, after)
  values (new.tenant_id, 'agreements', new.id::text, v_what,
    (select platform_private.app_uid()), null, v_after);
  return null;
end;
$function$;

create trigger agreements_audit
after insert or update on platform.agreements
for each row execute function platform_private.agreements_audit();

-- 11. "Delete customer" ---------------------------------------------------------------------------------
-- As 20270101003620 wrote it (checksum above), with one statement more, 6b:
-- its loop goes over the customer and everybody whose merges lead to them.
create or replace function platform.anonymise_customer(p_tenant_id uuid, p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  c_uuid constant text :=
    '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  -- The keys audit_events_keep() lets become "erased".
  c_erased constant text[] := array[
    'phone', 'email', 'line_id', 'local_address', 'notes', 'tags', 'language',
    'do_not_rent_reason', 'marketplace_account_id'];
  c_listed constant integer := 50;
  v_caller uuid;
  v_key text;
  v_id uuid;
  v_expected timestamptz;
  v_acknowledged boolean;
  v_row platform.customers%rowtype;
  v_count integer;
  v_orders jsonb;
  v_chain uuid[];
  v_each uuid;
  v_now timestamptz;
  v_file_ids uuid[];
  v_left integer;
begin
  -- 1. The caller, then the request. No lock yet.
  if not platform_private.has_role(p_tenant_id, '{owner}'::platform.platform_role[]) then
    raise exception 'role_not_allowed' using errcode = '42501';
  end if;
  v_caller := platform_private.app_uid();
  if p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('customer_id', 'expected_updated_at', 'acknowledge_money')
      or jsonb_typeof(p_request -> v_key)
        <> (case when v_key = 'acknowledge_money' then 'boolean' else 'string' end)
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if not p_request ?& array['customer_id', 'expected_updated_at']
    or p_request ->> 'customer_id' !~ c_uuid
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_id := (p_request ->> 'customer_id')::uuid;
  v_acknowledged := coalesce((p_request -> 'acknowledge_money')::boolean, false);
  begin
    v_expected := (p_request ->> 'expected_updated_at')::timestamptz;
  exception
    when data_exception then
      raise exception 'invalid_request' using errcode = '22023';
  end;

  -- 2. The shop (one that is being deleted is waited for, and then has no
  -- customers: not_found, below), the caller, the customer.
  perform 1 from platform.tenants t where t.id = p_tenant_id for key share;
  perform 1 from platform.users u where u.id = v_caller for key share;
  -- Deleted while this waited: gone, or wiped and disabled.
  if not exists (
    select 1 from platform.users u where u.id = v_caller and u.disabled_at is null)
  then
    raise exception 'role_not_allowed' using errcode = '42501';
  end if;
  perform 1 from platform.customers c
  where c.tenant_id = p_tenant_id and c.id = v_id
  for update;

  -- 2b. The customer's files, after the customer's row, in id order and
  -- without waiting (file storage part 4, 20270101003620; the plan's
  -- section 9). None can be added now: a send's start needs the customer's
  -- row.
  begin
    select coalesce(array_agg(l.id), '{}') into v_file_ids
    from (
      select f.id
      from platform.files f
      where f.tenant_id = p_tenant_id and f.record_kind = 'customer' and f.record_id = v_id
      order by f.id
      for no key update nowait
    ) l;
  exception
    when lock_not_available then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
  end;

  -- 3. Read again, with every lock held. Each statement sees what committed
  -- while the last one waited; nothing new can name this customer now.
  select * into v_row from platform.customers c
  where c.tenant_id = p_tenant_id and c.id = v_id;
  if v_row.id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_row.merged_into_id is not null then
    return jsonb_build_object(
      'ok', false, 'reason', 'merged', 'merged_into', v_row.merged_into_id);
  end if;
  if v_row.anonymised_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'anonymised');
  end if;
  if v_row.updated_at <> v_expected then
    return jsonb_build_object('ok', false, 'reason', 'stale');
  end if;

  -- Open is whatever isn't known to be finished, so a state added later
  -- refuses until somebody has thought about it here.
  select count(*), jsonb_agg(
      jsonb_build_object('id', x.id, 'number', x.number, 'state', x.state)
      order by x.place) filter (where x.place <= c_listed)
  into v_count, v_orders
  from (
    select s.id, s.number, s.state, row_number() over (order by s.number, s.id) as place
    from (
      select o.id, o.number, platform_private.order_state(p_tenant_id, o.id) as state
      from platform.orders o
      where o.tenant_id = p_tenant_id and o.customer_id = v_id
      offset 0
    ) s
    where (s.state in ('returned', 'archived', 'canceled')) is not true
  ) x;
  if v_count > 0 then
    return jsonb_build_object(
      'ok', false, 'reason', 'has_open_orders', 'count', v_count, 'orders', v_orders);
  end if;

  select count(*), jsonb_agg(
      jsonb_build_object('id', x.id, 'number', x.number, 'currency', x.currency,
        'deposit_held', x.deposit_held, 'holds_open', x.holds_open)
      order by x.place) filter (where x.place <= c_listed)
  into v_count, v_orders
  from (
    select o.id, o.number, m.currency, m.deposit_held, m.holds_open,
      row_number() over (order by o.number, o.id) as place
    from platform_private.customer_order_money(p_tenant_id, v_id) m
    join platform.orders o on o.id = m.order_id
    where m.deposit_held <> 0 or m.holds_open <> 0
  ) x;
  if v_count > 0 then
    return jsonb_build_object(
      'ok', false, 'reason', 'deposit_held', 'count', v_count, 'orders', v_orders);
  end if;

  if not v_acknowledged then
    select count(*), jsonb_agg(
        jsonb_build_object('id', x.id, 'number', x.number, 'currency', x.currency,
          'owed', x.open, 'credit', x.credit)
        order by x.place) filter (where x.place <= c_listed)
    into v_count, v_orders
    from (
      select o.id, o.number, m.currency, m.open, m.credit,
        row_number() over (order by o.number, o.id) as place
      from platform_private.customer_order_money(p_tenant_id, v_id) m
      join platform.orders o on o.id = m.order_id
      where m.open <> 0 or m.credit <> 0
    ) x;
    if v_count > 0 then
      return jsonb_build_object(
        'ok', false, 'reason', 'money_open', 'count', v_count, 'orders', v_orders);
    end if;
  end if;

  -- 4. Everybody whose merges lead here. A merge into this customer needs
  -- their row, and one into a merged customer is refused: it can't grow.
  with recursive chain (id) as (
    select c.id from platform.customers c
    where c.tenant_id = p_tenant_id and c.merged_into_id = v_id
    union
    select c.id from chain k
    join platform.customers c on c.tenant_id = p_tenant_id and c.merged_into_id = k.id
  )
  select coalesce(array_agg(k.id order by k.id), '{}') into v_chain from chain k;

  -- 5. The row, in the one update customers_guard lets through.
  v_now := clock_timestamp();
  update platform.customers c
  set phone = null, email = null, line_id = null, local_address = null, notes = null,
    tags = '{}', language = null, marketplace_account_id = null, passport_number = null,
    do_not_rent = false, do_not_rent_reason = null, do_not_rent_at = null, do_not_rent_by = null,
    archived_at = coalesce(c.archived_at, v_now),
    anonymised_at = v_now, anonymised_by = v_caller
  where c.id = v_id;

  -- 5b. Every file of theirs is marked, unfinished ones too, each row once.
  -- One that never had an id in Drive is closed at once: nothing can be
  -- there, and it can get no id any more. The others wait for Drive: a send
  -- still on its way is told to remove its file when it arrives, and "gone"
  -- closes a row only 5 minutes after its last send (finish_delete()).
  with marked as (
    update platform.files f
    set state = case when f.drive_file_id is null then 'deleted' else 'to_delete' end,
      delete_reason = 'customer_deleted',
      deleted_by = v_caller,
      deleted_at = v_now,
      gone_at = case when f.drive_file_id is null then v_now end,
      problem = null,
      original_fingerprint = null
    where f.id = any (v_file_ids) and f.state in ('uploading', 'ready')
    returning f.id
  )
  insert into platform.file_access_log (tenant_id, file_id, user_id, action)
  select p_tenant_id, m.id, v_caller, 'deleted' from marked m order by m.id;
  select count(*) into v_left
  from platform.files f
  where f.id = any (v_file_ids) and f.state = 'to_delete';

  -- 6. The history, one customer at a time, the update's own row included:
  -- it holds the old notes, tags and reason. Only rows that hold a detail
  -- are written. An empty list of tags stays one.
  foreach v_each in array v_chain || v_id loop
    perform set_config('platform.erasing_customer', v_each::text, true);
    update platform.audit_events e
    set before = s.before, after = s.after
    from (
      select h.id,
        case when jsonb_typeof(h.before) = 'object' then (
          select coalesce(jsonb_object_agg(k.key, case
              when k.key = any (c_erased) and k.value not in ('null'::jsonb, '[]'::jsonb)
              then '"erased"'::jsonb else k.value end), '{}'::jsonb)
          from jsonb_each(h.before) k)
        else h.before end as before,
        case when jsonb_typeof(h.after) = 'object' then (
          select coalesce(jsonb_object_agg(k.key, case
              when k.key = any (c_erased) and k.value not in ('null'::jsonb, '[]'::jsonb)
              then '"erased"'::jsonb else k.value end), '{}'::jsonb)
          from jsonb_each(h.after) k)
        else h.after end as after
      from platform.audit_events h
      where h.tenant_id = p_tenant_id and h.entity = 'customers' and h.entity_id = v_each::text
    ) s
    where e.id = s.id
      and (e.before is distinct from s.before or e.after is distinct from s.after);

    -- 6b. What they signed (20270101003720): the signature, the phone, the
    -- email and the address go from every agreement of theirs, under the
    -- same marker, each row once. The figures, the name and the hashes stay.
    update platform.agreements a
    set phone = null, email = null, address = null, strokes = null, random = null,
      erased_at = v_now
    where a.tenant_id = p_tenant_id and a.customer_id = v_each and a.erased_at is null;
  end loop;
  perform set_config('platform.erasing_customer', 'done', true);

  -- 7. What was done. No detail.
  perform platform_private.audit(
    p_tenant_id, 'customers', v_id::text, 'anonymise', null,
    jsonb_build_object(
      'money_acknowledged', v_acknowledged, 'merged_customers', cardinality(v_chain)));

  return jsonb_build_object('ok', true, 'id', v_id, 'files_left', v_left);
end;
$function$;

-- 12. Who may call what ---------------------------------------------------------------------------------
revoke all on function
  platform_private.agreements_guard(),
  platform_private.agreements_audit(),
  platform_private.agreement_details(jsonb),
  platform_private.agreement_details_differ(jsonb, platform.customers),
  platform_private.agreement_strokes_problem(jsonb),
  platform_private.agreement_hash(jsonb),
  platform_private.order_has_cover(uuid, uuid, uuid),
  platform_private.agreement_offer_core(uuid, uuid, text),
  platform_private.sign_agreement_core(uuid, text, uuid, jsonb),
  platform_private.agreement_view_core(uuid, uuid)
from public, anon, authenticated, service_role;

-- Members' only: an agreement names the person who gave it.
revoke all on function
  platform.agreement_offer(uuid, uuid, text),
  platform.sign_agreement(uuid, jsonb),
  platform.agreement_view(uuid, uuid),
  platform.order_agreements(uuid, uuid),
  platform.mark_agreement_checked(uuid, uuid)
from public, anon, authenticated, service_role;
grant execute on function
  platform.agreement_offer(uuid, uuid, text),
  platform.sign_agreement(uuid, jsonb),
  platform.agreement_view(uuid, uuid),
  platform.order_agreements(uuid, uuid),
  platform.mark_agreement_checked(uuid, uuid)
to authenticated;

-- 13. End check -----------------------------------------------------------------------------------------
do $check$
declare
  v record;
  v_oid oid := 'platform.agreements'::regclass;
begin
  -- The re-created delete is what it was, apart from its body.
  if (select count(*) from agreements_functions_before) <> 1 or exists (
    select 1
    from agreements_functions_before b
    join pg_proc p on p.oid = b.oid
    where p.proowner <> b.proowner
      or p.proacl::text is distinct from b.acl
      or p.proconfig is distinct from b.proconfig
      or p.prosecdef <> b.prosecdef
      or p.provolatile <> b.provolatile)
  then
    raise exception 'anonymise_customer() changed its owner, its grants or its settings';
  end if;

  if not (select c.relrowsecurity from pg_class c where c.oid = v_oid)
    or (select count(*) from pg_policy p where p.polrelid = v_oid) <> 1
  then
    raise exception 'agreements: row security, or its one policy, is missing';
  end if;
  if exists (
    select 1 from pg_class c, aclexplode(c.relacl) a
    where c.oid = v_oid and a.grantee <> c.relowner)
    or exists (
      select 1 from pg_attribute t
      where t.attrelid = v_oid and t.attacl is not null)
  then
    raise exception 'agreements: somebody has a right on it';
  end if;
  if (select string_agg(t.tgname || ' ' || t.tgfoid::regproc::text, ', ' order by t.tgname)
      from pg_trigger t
      where t.tgrelid = v_oid and not t.tgisinternal and t.tgenabled = 'O')
    <> 'agreements_audit platform_private.agreements_audit, '
      'agreements_guard platform_private.agreements_guard, '
      'agreements_no_truncate platform_private.ledger_no_truncate'
  then
    raise exception 'agreements: a trigger is missing, or there is one too many';
  end if;

  for v in
    select * from (values
      ('platform_private.agreements_guard()', true, 'v', array[]::text[]),
      ('platform_private.agreements_audit()', true, 'v', array[]::text[]),
      ('platform_private.agreement_details(jsonb)', false, 'i', array[]::text[]),
      ('platform_private.agreement_details_differ(jsonb,platform.customers)', false, 'i',
        array[]::text[]),
      ('platform_private.agreement_strokes_problem(jsonb)', false, 'i', array[]::text[]),
      ('platform_private.agreement_hash(jsonb)', false, 'i', array[]::text[]),
      ('platform_private.order_has_cover(uuid,uuid,uuid)', true, 's', array[]::text[]),
      ('platform_private.agreement_offer_core(uuid,uuid,text)', true, 's', array[]::text[]),
      ('platform_private.sign_agreement_core(uuid,text,uuid,jsonb)', true, 'v', array[]::text[]),
      ('platform_private.agreement_view_core(uuid,uuid)', true, 's', array[]::text[]),
      ('platform.agreement_offer(uuid,uuid,text)', true, 's', array['authenticated']),
      ('platform.sign_agreement(uuid,jsonb)', true, 'v', array['authenticated']),
      ('platform.agreement_view(uuid,uuid)', true, 's', array['authenticated']),
      ('platform.order_agreements(uuid,uuid)', true, 's', array['authenticated']),
      ('platform.mark_agreement_checked(uuid,uuid)', true, 'v', array['authenticated'])
    ) as t(name, definer, volatility, grantees)
  loop
    if to_regprocedure(v.name) is null or not exists (
      select from pg_proc p
      where p.oid = to_regprocedure(v.name)
        and p.proowner = (select c.relowner from pg_class c where c.oid = v_oid)
        and p.prosecdef = v.definer
        and p.provolatile::text = v.volatility
        and (select array_agg(c order by c) from unnest(p.proconfig) c)
          = array['lock_timeout=6s', 'search_path=""']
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
