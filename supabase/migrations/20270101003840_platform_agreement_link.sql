-- The rental agreement by link, part E1 (the plan customer-page.md, revision
-- 7, chapter 8): the customer reads and signs on his own phone, by a link
-- that staff share. Nobody is signed in there.
--
-- WHAT IT BRINGS
--   platform_private.agreement_links   one row per link: the secret's
--     SHA-256, never the secret; whose order; who made it; how it ended.
--   For staff (owner, manager, staff; each checks the role):
--     platform.make_agreement_link(tenant, order)       makes one, in place
--       of an open one, and answers the secret this once.
--     platform.withdraw_agreement_link(tenant, link)    ends an open one.
--   For owners and managers:
--     platform.withdraw_agreement(tenant, agreement)    "Withdraw and
--       erase": an agreement signed BY LINK counts no more, and every typed
--       detail goes, the name included. It can't be undone.
--   For our server alone, nobody signed in:
--     public.show_agreement_link(secret, link, address)
--     public.sign_agreement_link(secret, link, address, request)
--   platform_private.server_secrets takes one more name, 'agreement', and
--     platform_private.require_agreement_secret() checks it.
--
-- Created again, from 20270101003720 (checksums below), each with one thing
-- more: agreements_guard() and agreements_audit() know "withdrawn";
-- agreement_view_core() doesn't show a withdrawn one; order_agreements() says
-- which are withdrawn, the name on the order, and how the last link stands.
-- agreement_offer_core() and sign_agreement_core() are NOT changed: the link
-- is a second door to the one way of signing.
--
-- THE DOORS stand as file storage's (20270101003600) and the payment books'
-- (20270101003760): granted to anon alone, refuse a read-only transaction
-- first (25006: a GET can't carry a secret), then check our server's secret,
-- and answer every failure of it alike (42501, agreement_not_allowed).
--
-- WHAT GETS OUT. The offer without the shop's record of the customer: no
-- name, phone, email, address. An unknown link and one that is over have the
-- same answer, and it says nothing of the shop. A signature is answered with
-- "ok" alone.
--
-- HOW LONG A LINK IS GOOD is asked of ONE function, agreement_link_state(),
-- by what the customer sees, by what is signed and by what staff see.
--
-- LIMITS. 10 refused signatures and the link is over; 100 open links a shop
-- (counted without a lock: two made at the same moment can pass it by one,
-- and it is there against load only); 30 unknown links an hour from one
-- network address, which our server sends as a keyed hash, counted by
-- take_try(). Somebody with a real link is never held up by that last one.
--
-- LOCKS (root CLAUDE.md, Lock order). No advisory lock. Everything takes the
-- order's row `for no key update` first, then the link's row the same way,
-- then what sign_agreement_core() takes (the order's row again, the
-- customer's `for key share`, the agreement's insert), or the one agreement's
-- row by its update. The links' rows stand straight after the order's row,
-- and nothing else takes one. An unknown link takes the row of its counter
-- alone. 6-second lock timeout; each answers `try_again` itself for 55P03
-- and 40P01, a caller adds 57014.
--
-- This migration's own locks: ACCESS EXCLUSIVE on platform.agreements,
-- platform.tenants and server_secrets, SHARE ROW EXCLUSIVE on users and
-- orders, waited for at most 3 seconds (55P03, nothing kept, send it again).
--
-- Written once for Supabase and Neon.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.tenants in access exclusive mode;
  lock table platform.users in share row exclusive mode;
  lock table platform.orders in share row exclusive mode;
  lock table platform.agreements in access exclusive mode;
  lock table platform_private.server_secrets in access exclusive mode;
end
$$;

-- 1. What this migration expects to find ------------------------------------------------------
create temporary table agreement_link_before on commit drop as
select e.name, e.md5 as expected, p.oid, md5(p.prosrc) as md5, p.proowner,
  p.proacl::text as acl, p.proconfig, p.prosecdef, p.provolatile
from (values
  ('platform_private.agreements_guard()', '21d582ea049a4ed07123c8f8ffe9c7f9'),
  ('platform_private.agreements_audit()', 'c0c0a862550c90fd5a269f8de22c4dfd'),
  ('platform_private.agreement_view_core(uuid,uuid)', '19c331450f46051008e64466bb2eb18f'),
  ('platform.order_agreements(uuid,uuid)', 'cff45a2ad337466dc603673a1149b9f8')
) as e(name, md5)
left join pg_proc p on p.oid = to_regprocedure(e.name);

do $guard$
declare
  v_bad text;
begin
  select string_agg(b.name || ' (md5 ' || coalesce(b.md5, 'missing') || ')', ', ') into v_bad
  from agreement_link_before b where b.md5 is distinct from b.expected;
  if v_bad is not null then
    raise exception 'not the body its latest migration left: %', v_bad;
  end if;
end;
$guard$;

-- 2. The server's secret --------------------------------------------------------------------------
-- One name more beside those there are: read from the check itself, so that a
-- name another migration added is never dropped.
do $secrets$
declare
  v_names text[];
begin
  select array_agg(distinct m[1]) into v_names
  from pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([a-z]+)''', 'g') m
  where c.conrelid = 'platform_private.server_secrets'::regclass
    and c.conname = 'server_secrets_name_check';
  if not coalesce(v_names @> array['files', 'payments'], false) then
    raise exception 'server_secrets_name_check is not as expected: %', v_names;
  end if;
  alter table platform_private.server_secrets drop constraint server_secrets_name_check;
  execute format(
    'alter table platform_private.server_secrets add constraint server_secrets_name_check check (name in (%s))',
    (select string_agg(quote_literal(n), ', ' order by n) from unnest(v_names || 'agreement'::text) n));
end;
$secrets$;

comment on table platform_private.server_secrets is
  'The SHA-256 of each secret the platform''s server proves itself with; the secret itself is only in the site''s environment. Two slots, for the days a secret is being changed. Written by hand (the runbook''s command), read only by the platform_private.require_..._secret() functions, each its own name.';

-- Nothing, or 42501 agreement_not_allowed: always that, whatever was wrong.
create function platform_private.require_agreement_secret(p_secret text)
returns void
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if p_secret is not null
    and p_secret ~ '^[0-9a-f]{64}$'
    and exists (
      select 1
      from platform_private.server_secrets s
      where s.name = 'agreement'
        and s.secret_hash = extensions.digest(p_secret, 'sha256'))
  then
    return;
  end if;
  raise exception 'agreement_not_allowed' using errcode = '42501';
end;
$function$;

-- 3. "agreement" is no shop's address: the customer's page stands there -----------------------------
alter table platform.tenants
  add constraint tenants_slug_not_agreement_check check (slug <> 'agreement');

-- 4. The links ----------------------------------------------------------------------------------------
create table platform_private.agreement_links (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null constraint agreement_links_tenant_id_fkey
    references platform.tenants (id) on delete cascade,
  order_id uuid not null,
  -- Whom it was made for: a plain id, as in platform.agreements. An order
  -- that goes to another person ends the link; a merge doesn't.
  customer_id uuid not null,
  secret_hash bytea not null constraint agreement_links_secret_hash_check check (
    octet_length(secret_hash) = 32),
  -- "Given by" of what is signed with it.
  created_by uuid not null constraint agreement_links_created_by_fkey references platform.users (id),
  created_at timestamptz not null,
  -- Signatures the database refused.
  refused integer not null default 0 constraint agreement_links_refused_check check (refused >= 0),
  -- What somebody did to it. What time or the order did is worked out.
  ended text constraint agreement_links_ended_check check (
    ended in ('signed', 'withdrawn', 'replaced')),
  ended_at timestamptz,
  -- The member; null when the customer signed.
  ended_by uuid constraint agreement_links_ended_by_fkey references platform.users (id),
  -- What was signed with it. Stays when that is withdrawn.
  agreement_id uuid,
  constraint agreement_links_secret_hash_key unique (secret_hash),
  constraint agreement_links_order_fkey
    foreign key (tenant_id, order_id) references platform.orders (tenant_id, id),
  constraint agreement_links_agreement_fkey
    foreign key (tenant_id, agreement_id) references platform.agreements (tenant_id, id),
  constraint agreement_links_end_check check (
    (ended is null) = (ended_at is null)
    and case ended when 'signed' then agreement_id is not null and ended_by is null
      when 'withdrawn' then ended_by is not null
      when 'replaced' then ended_by is not null and agreement_id is null
      else ended_by is null and agreement_id is null end)
);
create unique index agreement_links_one_open
  on platform_private.agreement_links (tenant_id, order_id) where ended is null;
create index agreement_links_order
  on platform_private.agreement_links (tenant_id, order_id, created_at desc);
create index agreement_links_agreement
  on platform_private.agreement_links (tenant_id, agreement_id) where agreement_id is not null;
create index agreement_links_created_by on platform_private.agreement_links (created_by);
create index agreement_links_ended_by
  on platform_private.agreement_links (ended_by) where ended_by is not null;

comment on table platform_private.agreement_links is
  'Links by which a customer reads and signs the rental agreement on his own phone. Holds the SHA-256 of each secret, never the secret, and no personal detail. Written only by make_agreement_link(), withdraw_agreement_link(), withdraw_agreement() and sign_agreement_link().';

alter table platform_private.agreement_links enable row level security;
revoke all on table platform_private.agreement_links from public, anon, authenticated, service_role;

-- 5. A withdrawn agreement -----------------------------------------------------------------------------
alter table platform.agreements drop constraint agreements_way_check;
alter table platform.agreements add constraint agreements_way_check check (way in ('device', 'link'));
alter table platform.agreements
  add column withdrawn_at timestamptz,
  add column withdrawn_by uuid constraint agreements_withdrawn_by_fkey references platform.users (id),
  alter column name drop not null,
  alter column nationality drop not null,
  -- Only one signed by link, and then the name is gone too, with all else.
  add constraint agreements_withdrawn_check check (
    (withdrawn_at is null) = (withdrawn_by is null)
    and case when withdrawn_at is null then num_nulls(name, nationality) = 0
      else way = 'link' and erased_at is not null and num_nonnulls(name, nationality) = 0 end);
create index agreements_withdrawn_by
  on platform.agreements (withdrawn_by) where withdrawn_by is not null;

comment on table platform.agreements is
  'Signed rental agreements. A row exists only once it is signed, by sign_agreement() or by link; it never changes, but for "checked", what "Delete customer" erases, and "Withdraw and erase" of one signed by link. Nobody reads it directly.';

-- The guard, as 20270101003720 wrote it, with one change more that goes
-- through: "withdrawn", once, of one signed by link, every typed detail to
-- empty (agreements_withdrawn_check and agreements_erased_check see to that),
-- only while withdraw_agreement() is at this very one (its transaction-local
-- marker, platform.withdrawing_agreement).
create or replace function platform_private.agreements_guard()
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
  c_withdrawn constant text[] := c_erased || array[
    'name', 'nationality', 'withdrawn_at', 'withdrawn_by'];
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
  elsif old.withdrawn_at is null and new.withdrawn_at is not null and old.way = 'link'
    and current_setting('platform.withdrawing_agreement', true) is not distinct from old.id::text
    and (old.erased_at is null or new.erased_at is not distinct from old.erased_at)
    and to_jsonb(new) - c_withdrawn = to_jsonb(old) - c_withdrawn
  then
    return new;
  end if;
  raise exception 'append_only' using errcode = '42501',
    detail = 'a signed agreement never changes';
end;
$function$;

-- As 20270101003720 wrote it, with "withdrawn": the names of the fields that
-- went, never what they held.
create or replace function platform_private.agreements_audit()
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
  elsif new.withdrawn_at is distinct from old.withdrawn_at then
    v_what := 'withdrawn';
    v_after := jsonb_build_object(
      'order_id', new.order_id, 'customer_id', new.customer_id,
      'withdrawn_by', new.withdrawn_by, 'withdrawn_at', new.withdrawn_at,
      'fields', to_jsonb(array_remove(array[
        'name', 'nationality',
        case when old.phone is not null then 'phone' end,
        case when old.email is not null then 'email' end,
        case when old.address is not null then 'address' end,
        case when old.strokes is not null then 'signature' end], null)));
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

-- As 20270101003720 wrote it; a withdrawn one is not shown, not drawn and not
-- copied.
create or replace function platform_private.agreement_view_core(p_tenant_id uuid, p_agreement_id uuid)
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
  where a.tenant_id = p_tenant_id and a.id = p_agreement_id and a.withdrawn_at is null;
$function$;

-- 6. How long a link is good -----------------------------------------------------------------------------
-- Until the pickup, as the order has it now, and at most 7 days.
create function platform_private.agreement_link_until(p_link platform_private.agreement_links)
returns timestamptz
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select least(p_link.created_at + interval '7 days', (
    select min(least(n.starts_at, n.picked_up_at)) from platform.rentals n
    where n.tenant_id = p_link.tenant_id and n.order_id = p_link.order_id
      and n.status <> 'canceled'));
$function$;

-- `open`, or why not: signed, withdrawn, replaced (what somebody did);
-- refused (10 signatures refused); expired (7 days); pickup (the time of the
-- pickup has come, or a bike is out); order (canceled, or its hold ran out);
-- customer (the order is another person's now); newer (signed since, another
-- way); maker (whoever made it can't give agreements any more). The one place
-- that says so.
create function platform_private.agreement_link_state(p_link platform_private.agreement_links)
returns text
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select case
    when p_link.ended is not null then p_link.ended
    when p_link.refused >= 10 then 'refused'
    when o.id is null or o.status = 'canceled'
      or (o.status = 'new' and o.hold_expires_at <= clock_timestamp()) then 'order'
    when o.customer_id is null
      or not platform_private.customer_became(p_link.tenant_id, p_link.customer_id, o.customer_id)
      then 'customer'
    when exists (
      select 1 from platform.agreements a
      where a.tenant_id = p_link.tenant_id and a.order_id = p_link.order_id
        and a.signed_at >= p_link.created_at and a.withdrawn_at is null) then 'newer'
    when p_link.created_at + interval '7 days' <= clock_timestamp() then 'expired'
    when platform_private.agreement_link_until(p_link) <= clock_timestamp() then 'pickup'
    when not exists (
      select 1 from platform.memberships m
      join platform.users u on u.id = m.user_id and u.disabled_at is null
      where m.tenant_id = p_link.tenant_id and m.user_id = p_link.created_by
        and m.role = any (platform_private.booking_roles('orders'))) then 'maker'
    else 'open' end
  from (select 1) x
  left join platform.orders o on o.tenant_id = p_link.tenant_id and o.id = p_link.order_id;
$function$;

-- The link behind a secret, or null. Anything that isn't one of ours is just
-- unknown.
create function platform_private.agreement_link_of(p_link text)
returns platform_private.agreement_links
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select l from platform_private.agreement_links l
  where p_link ~ '^[0-9a-f]{64}$' and l.secret_hash = extensions.digest(p_link, 'sha256');
$function$;

-- The answer to an unknown link: `over`, as for one that is, or `try_later`
-- after 30 in an hour from one address. The last thing its transaction does.
create function platform_private.agreement_link_unknown(p_address text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_ok boolean;
begin
  if p_address is null or p_address !~ '^[0-9a-f]{64}$' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_ok := platform_private.take_try('agreement link ' || p_address, 30, 3600);
  perform platform_private.clear_old_tries();
  return jsonb_build_object('ok', false, 'reason', case when v_ok then 'over' else 'try_later' end);
end;
$function$;

-- 7. For staff ---------------------------------------------------------------------------------------------
-- {ok: true, id, secret, until}; or {ok: false, reason}: not_allowed,
-- not_found, the offer's own (order_canceled, hold_expired, no_customer,
-- customer_deleted, no_terms), pickup_passed, too_many_links, try_again. The
-- secret is in this one answer and nowhere else.
create function platform.make_agreement_link(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_me uuid := (select platform_private.app_uid());
  v_customer_id uuid;
  v_offer jsonb;
  v_secret text;
  v_now timestamptz;
  v_link platform_private.agreement_links%rowtype;
begin
  if not platform_private.has_role(p_tenant_id, platform_private.booking_roles('orders')) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  select o.customer_id into v_customer_id
  from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = p_order_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  v_offer := platform_private.agreement_offer_core(p_tenant_id, p_order_id);
  if not (v_offer -> 'ok')::boolean then
    return jsonb_build_object('ok', false, 'reason', v_offer ->> 'reason');
  end if;
  if (
    select count(*) from platform_private.agreement_links l
    where l.tenant_id = p_tenant_id and l.order_id <> p_order_id and l.ended is null
      and l.created_at > clock_timestamp() - interval '7 days') >= 100
  then
    return jsonb_build_object('ok', false, 'reason', 'too_many_links');
  end if;

  -- 256 random bits.
  v_secret := encode(extensions.gen_random_bytes(32), 'hex');
  v_now := clock_timestamp();
  v_link.id := gen_random_uuid();
  v_link.tenant_id := p_tenant_id;
  v_link.order_id := p_order_id;
  v_link.created_at := v_now;
  if platform_private.agreement_link_until(v_link) <= v_now then
    return jsonb_build_object('ok', false, 'reason', 'pickup_passed');
  end if;

  update platform_private.agreement_links l
  set ended = 'replaced', ended_at = v_now, ended_by = v_me
  where l.tenant_id = p_tenant_id and l.order_id = p_order_id and l.ended is null;
  insert into platform_private.agreement_links (
    id, tenant_id, order_id, customer_id, secret_hash, created_by, created_at)
  values (
    v_link.id, p_tenant_id, p_order_id, v_customer_id,
    extensions.digest(v_secret, 'sha256'), v_me, v_now);
  perform platform_private.audit(
    p_tenant_id, 'agreement_links', v_link.id::text, 'made', null,
    jsonb_build_object('order_id', p_order_id, 'customer_id', v_customer_id));
  return jsonb_build_object('ok', true, 'id', v_link.id, 'secret', v_secret,
    'until', platform_private.agreement_link_until(v_link));
exception
  when lock_not_available or deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- {ok: true}, also when it was withdrawn or replaced already; or not_allowed,
-- not_found, signed (then it is the agreement that has to be withdrawn),
-- try_again.
create function platform.withdraw_agreement_link(p_tenant_id uuid, p_link_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_order_id uuid;
  v_ended text;
begin
  if not platform_private.has_role(p_tenant_id, platform_private.booking_roles('orders')) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  -- A link never changes its order.
  select l.order_id into v_order_id from platform_private.agreement_links l
  where l.tenant_id = p_tenant_id and l.id = p_link_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  perform 1 from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = v_order_id
  for no key update;
  select l.ended into v_ended from platform_private.agreement_links l
  where l.tenant_id = p_tenant_id and l.id = p_link_id
  for no key update;
  if v_ended = 'signed' then
    return jsonb_build_object('ok', false, 'reason', 'signed');
  elsif v_ended is null then
    update platform_private.agreement_links l
    set ended = 'withdrawn', ended_at = clock_timestamp(),
      ended_by = (select platform_private.app_uid())
    where l.tenant_id = p_tenant_id and l.id = p_link_id;
    perform platform_private.audit(
      p_tenant_id, 'agreement_links', p_link_id::text, 'withdrawn', null,
      jsonb_build_object('order_id', v_order_id));
  end if;
  return jsonb_build_object('ok', true);
exception
  when lock_not_available or deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- "Withdraw and erase", for an agreement signed by link: owners and managers,
-- because it can't be undone. It counts no more, and name, nationality,
-- phone, email, address and signature are gone; when, what was on the page and
-- the hashes stay. {ok: true}, also a second time; or not_allowed, not_found,
-- not_by_link, try_again.
create function platform.withdraw_agreement(p_tenant_id uuid, p_agreement_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_me uuid := (select platform_private.app_uid());
  v_row record;
  v_now timestamptz;
begin
  if not platform_private.has_role(
    p_tenant_id, array['owner', 'manager']::platform.platform_role[])
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  select a.order_id, a.way into v_row from platform.agreements a
  where a.tenant_id = p_tenant_id and a.id = p_agreement_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_row.way <> 'link' then
    return jsonb_build_object('ok', false, 'reason', 'not_by_link');
  end if;
  perform 1 from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = v_row.order_id
  for no key update;
  v_now := clock_timestamp();
  update platform_private.agreement_links l
  set ended = 'withdrawn', ended_at = v_now, ended_by = v_me
  where l.tenant_id = p_tenant_id and l.agreement_id = p_agreement_id and l.ended = 'signed';
  perform set_config('platform.withdrawing_agreement', p_agreement_id::text, true);
  update platform.agreements a
  set withdrawn_at = v_now, withdrawn_by = v_me, erased_at = coalesce(a.erased_at, v_now),
    name = null, nationality = null, phone = null, email = null, address = null,
    strokes = null, random = null
  where a.tenant_id = p_tenant_id and a.id = p_agreement_id and a.withdrawn_at is null;
  perform set_config('platform.withdrawing_agreement', 'done', true);
  return jsonb_build_object('ok', true);
exception
  when lock_not_available or deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- The order's agreements, as 20270101003720 wrote it, the withdrawn ones too:
-- those have no name. And the name on the order now, and how its last link
-- stands (null: none was made).
create or replace function platform.order_agreements(p_tenant_id uuid, p_order_id uuid)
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
        'erased', a.erased_at is not null,
        'withdrawn_at', a.withdrawn_at,
        'withdrawn_by_name', platform_private.person_name(a.withdrawn_by))
      order by a.signed_at desc, a.id desc)
    from platform.agreements a
    -- One form of time, so the letters sort as the times do.
    left join lateral (
      select min(e.value ->> 'starts_at' collate "C") as starts_at,
        max(e.value ->> 'ends_at' collate "C") as ends_at
      from jsonb_array_elements(
        (a.content #> '{order,bikes}') || (a.content #> '{order,others}')) e(value)
    ) d on true
    where a.tenant_id = p_tenant_id and a.order_id = p_order_id), '[]'::jsonb),
    'name_on_order', (
      select c.full_name
      from platform.orders o
      join platform.customers c on c.tenant_id = o.tenant_id and c.id = o.customer_id
      where o.tenant_id = p_tenant_id and o.id = p_order_id),
    'link', (
      select jsonb_build_object(
        'id', l.id, 'state', platform_private.agreement_link_state(l),
        'until', platform_private.agreement_link_until(l),
        'made_at', l.created_at, 'made_by_name', platform_private.person_name(l.created_by))
      from platform_private.agreement_links l
      where l.tenant_id = p_tenant_id and l.order_id = p_order_id
      order by l.created_at desc, l.id desc
      limit 1));
end;
$function$;

-- 8. The two doors ------------------------------------------------------------------------------------------
-- What stands behind a link. {ok: true, state: "open", order, order_hash,
-- terms}, the offer without the shop's record of the customer; {ok: true,
-- state: "signed"}; or {ok: false, reason}: over, try_later. Looking changes
-- nothing and ends nothing.
create function public.show_agreement_link(p_secret text, p_link text, p_address text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_link platform_private.agreement_links%rowtype;
  v_state text;
  v_offer jsonb;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_agreement_secret(p_secret);
  v_link := platform_private.agreement_link_of(p_link);
  if v_link.id is null then
    return platform_private.agreement_link_unknown(p_address);
  end if;
  v_state := platform_private.agreement_link_state(v_link);
  if v_state = 'signed' then
    return jsonb_build_object('ok', true, 'state', 'signed');
  end if;
  if v_state = 'open' then
    v_offer := platform_private.agreement_offer_core(v_link.tenant_id, v_link.order_id);
    if (v_offer -> 'ok')::boolean then
      return jsonb_build_object('ok', true, 'state', 'open', 'order', v_offer -> 'order',
        'order_hash', v_offer -> 'order_hash', 'terms', v_offer -> 'terms');
    end if;
  end if;
  return jsonb_build_object('ok', false, 'reason', 'over');
end;
$function$;

-- Signs. p_request is sign_agreement()'s without order_id: the link says
-- which order. {ok: true}, also for the same page sent again; or {ok: false,
-- reason}: over, try_later, key_used (something else was signed with this
-- link), order_changed, terms_changed (with the new offer, without the record
-- of the customer), invalid (with field and why), try_again. Another shape:
-- 22023, and nothing is repeated.
create function public.sign_agreement_link(
  p_secret text,
  p_link text,
  p_address text,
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
  c_over constant jsonb := '{"ok": false, "reason": "over"}'::jsonb;
  v_link platform_private.agreement_links%rowtype;
  v_state text;
  v_answer jsonb;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_agreement_secret(p_secret);
  if jsonb_typeof(p_request) is distinct from 'object' or p_request ? 'order_id' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_link := platform_private.agreement_link_of(p_link);
  if v_link.id is null then
    return platform_private.agreement_link_unknown(p_address);
  end if;

  -- The order's row, then the link's, then everything is read again.
  perform 1 from platform.orders o
  where o.tenant_id = v_link.tenant_id and o.id = v_link.order_id
  for no key update;
  select * into v_link from platform_private.agreement_links l
  where l.id = v_link.id
  for no key update;
  if v_link.id is null then
    return c_over;
  end if;
  v_state := platform_private.agreement_link_state(v_link);
  if v_state = 'signed' then
    -- Only the page that signed it hears "signed" again: the core compares.
    if not exists (
      select 1 from platform.agreements a
      where a.tenant_id = v_link.tenant_id and a.id = v_link.agreement_id
        and a.page_key::text = lower(p_request ->> 'key'))
    then
      return jsonb_build_object('ok', false, 'reason', 'key_used');
    end if;
  elsif v_state <> 'open' then
    return c_over;
  end if;

  begin
    v_answer := platform_private.sign_agreement_core(v_link.tenant_id, 'link', v_link.created_by,
      p_request || jsonb_build_object('order_id', v_link.order_id));
  exception
    -- Not a request of our page: counted below, as every refusal.
    when invalid_parameter_value then
      v_answer := '{"ok": false, "reason": "bad_input"}'::jsonb;
  end;

  if (v_answer -> 'ok')::boolean then
    -- An open link has signed nothing: the key is another page's of this
    -- order, one that was withdrawn since.
    if v_state = 'open' and v_answer ? 'repeat' then
      return jsonb_build_object('ok', false, 'reason', 'key_used');
    end if;
    if v_state = 'open' then
      update platform_private.agreement_links l
      set ended = 'signed', ended_at = clock_timestamp(),
        agreement_id = (v_answer ->> 'id')::uuid
      where l.id = v_link.id;
    end if;
    return jsonb_build_object('ok', true);
  end if;
  if v_answer ->> 'reason' in ('invalid', 'bad_input') then
    update platform_private.agreement_links l set refused = l.refused + 1 where l.id = v_link.id;
    return v_answer;
  end if;
  return case v_answer ->> 'reason'
    when 'terms_changed' then v_answer #- '{offer,customer}'
    when 'order_changed' then
      -- Without an offer the order's hold ran out: nothing can be signed.
      case when v_answer ? 'offer' then '{"ok": false, "reason": "order_changed"}'::jsonb
        else c_over end
    when 'key_used' then v_answer
    else c_over end;
exception
  when lock_not_available or deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- 9. Who may call what ---------------------------------------------------------------------------------------
revoke all on function
  platform_private.require_agreement_secret(text),
  platform_private.agreement_link_until(platform_private.agreement_links),
  platform_private.agreement_link_state(platform_private.agreement_links),
  platform_private.agreement_link_of(text),
  platform_private.agreement_link_unknown(text)
from public, anon, authenticated, service_role;

revoke all on function
  platform.make_agreement_link(uuid, uuid),
  platform.withdraw_agreement_link(uuid, uuid),
  platform.withdraw_agreement(uuid, uuid)
from public, anon, authenticated, service_role;
grant execute on function
  platform.make_agreement_link(uuid, uuid),
  platform.withdraw_agreement_link(uuid, uuid),
  platform.withdraw_agreement(uuid, uuid)
to authenticated;

revoke all on function
  public.show_agreement_link(text, text, text),
  public.sign_agreement_link(text, text, text, jsonb)
from public, anon, authenticated, service_role;
grant execute on function
  public.show_agreement_link(text, text, text),
  public.sign_agreement_link(text, text, text, jsonb)
to anon;

-- 10. End check ------------------------------------------------------------------------------------------------
do $check$
declare
  v record;
  v_links oid := 'platform_private.agreement_links'::regclass;
  v_signed oid := 'platform.agreements'::regclass;
begin
  -- The four created again are what they were, apart from their bodies.
  if (select count(*) from agreement_link_before) <> 4 or exists (
    select 1
    from agreement_link_before b
    join pg_proc p on p.oid = b.oid
    where p.proowner <> b.proowner
      or p.proacl::text is distinct from b.acl
      or p.proconfig is distinct from b.proconfig
      or p.prosecdef <> b.prosecdef
      or p.provolatile <> b.provolatile
      or md5(p.prosrc) = b.md5)
  then
    raise exception 'a function created again changed its owner, its grants or its settings, or not its body';
  end if;

  if not (select c.relrowsecurity from pg_class c where c.oid = v_links)
    or exists (select 1 from pg_policy p where p.polrelid = v_links)
    or exists (
      select 1 from pg_class c, aclexplode(c.relacl) a
      where c.oid in (v_links, v_signed) and a.grantee <> c.relowner)
    or exists (
      select 1 from pg_attribute t where t.attrelid in (v_links, v_signed) and t.attacl is not null)
  then
    raise exception 'agreement_links or agreements: row security is off, or somebody has a right on it';
  end if;

  for v in
    select * from (values
      ('platform_private.require_agreement_secret(text)', 's', array[]::text[]),
      ('platform_private.agreement_link_until(platform_private.agreement_links)', 's', array[]::text[]),
      ('platform_private.agreement_link_state(platform_private.agreement_links)', 's', array[]::text[]),
      ('platform_private.agreement_link_of(text)', 's', array[]::text[]),
      ('platform_private.agreement_link_unknown(text)', 'v', array[]::text[]),
      ('platform.make_agreement_link(uuid,uuid)', 'v', array['authenticated']),
      ('platform.withdraw_agreement_link(uuid,uuid)', 'v', array['authenticated']),
      ('platform.withdraw_agreement(uuid,uuid)', 'v', array['authenticated']),
      ('public.show_agreement_link(text,text,text)', 'v', array['anon']),
      ('public.sign_agreement_link(text,text,text,jsonb)', 'v', array['anon'])
    ) as t(name, volatility, grantees)
  loop
    if not exists (
      select from pg_proc p
      where p.oid = to_regprocedure(v.name)
        and p.prosecdef and p.provolatile::text = v.volatility
        and p.proowner = (select r.oid from pg_roles r where r.rolname = current_user)
        and (select array_agg(c order by c) from unnest(p.proconfig) c)
          = array['lock_timeout=6s', 'search_path=""']
        and p.proacl is not null
        and coalesce((
          select array_agg(distinct a.grantee::regrole::text order by a.grantee::regrole::text)
          from aclexplode(p.proacl) a
          where a.grantee <> p.proowner), array[]::text[]) = v.grantees)
    then
      raise exception '%: missing, not pinned, or executable by someone it should not be', v.name;
    end if;
  end loop;

  if pg_get_constraintdef((
    select c.oid from pg_constraint c
    where c.conrelid = 'platform_private.server_secrets'::regclass
      and c.conname = 'server_secrets_name_check')) !~ '''agreement''.*''files''.*''payments'''
  then
    raise exception 'server_secrets: a name is missing';
  end if;
end
$check$;
