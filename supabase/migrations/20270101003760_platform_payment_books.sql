-- Payment books: payments at a provider, and the one routine that brings our
-- ledger level with what the provider says (card-payments.md, part 1;
-- payments-states.md; docs/platform/payments-design.md).
--
--  1. platform_private.server_secrets takes one more name, 'payments', and
--     platform_private.require_payments_secret() checks it.
--  2. platform_private.payment_accounts: a shop's account at a provider, and
--     whether money there is real. No key and no secret.
--     platform_private.payment_pages: our own row for each payment page.
--     platform.payment_red_lines: what a person has to look at.
--  3. The doors in schema public, for our server alone:
--       public.start_payment_page(secret, tenant, page)
--       public.payment_page(secret, page_id)
--       public.level_payment(secret, page_id, asked_at, standing)
--  4. platform_private.level_payment(), the routine, and its parts.
--  5. platform.settle_payment_red_line(): an owner or manager closes one.
--
-- No function that was there before is created again.
--
-- THE DOORS stand as file storage's (20270101003600): granted to anon alone,
-- refuse a read-only transaction first (25006: a GET can't carry a secret),
-- then check the secret, and answer every failure of it alike (42501,
-- payments_not_allowed). Our server calls them with the anon token.
--
-- WHO IS CALLING. confirm_hold(), the audit log and the guard on unit_blocks
-- take a member of the shop or the service role. The platform's site has no
-- service role key. So the routine, which only a door that has checked the
-- secret can reach, sets request.jwt.claims to the service role for as long
-- as it runs and puts it back. Nothing the caller sends chooses it.
--
-- WHAT IS WRITTEN. Money that has arrived is always written, as it arrived.
-- What isn't ours (another account, reference, site, kind or currency) is not
-- written at all. Whatever a person must look at is a red line. The rules are
-- those of compare() in packages/payments/src/standing.ts, and
-- apps/platform/tests/db/payment-books.test.ts holds the two to one answer.
--
-- LOCKS (root CLAUDE.md, Lock order). The order's row first, always. The one
-- thing before it is what confirm_hold() takes before it (the stock locks,
-- the unit locks), so a held online order is confirmed before anything else;
-- confirm_hold() ends holding the order's row. Under that row: the page's row
-- (for no key update), the ledger's rows, the red lines. settle_payment_red_
-- line() takes the one line's row and nothing else.
--
-- This migration's own locks: SHARE ROW EXCLUSIVE on platform.tenants and
-- platform.orders for the new keys, taken up front, waited for at most 3
-- seconds. Written once for Supabase and Neon.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.tenants in share row exclusive mode;
  lock table platform.orders in share row exclusive mode;
end
$$;

-- 1. The secret ---------------------------------------------------------------------------------
alter table platform_private.server_secrets drop constraint server_secrets_name_check;
alter table platform_private.server_secrets add constraint server_secrets_name_check
  check (name in ('files', 'payments'));

comment on table platform_private.server_secrets is
  'The SHA-256 of each secret the platform''s server proves itself with; the secret itself is only in the site''s environment. Two slots, for the days a secret is being changed. Written by hand (the runbook''s command), read only by platform_private.require_files_secret() and require_payments_secret(), each its own name.';

-- Nothing, or 42501 payments_not_allowed: always that, whatever was wrong.
create function platform_private.require_payments_secret(p_secret text)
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
      where s.name = 'payments'
        and s.secret_hash = extensions.digest(p_secret, 'sha256'))
  then
    return;
  end if;
  raise exception 'payments_not_allowed' using errcode = '42501';
end;
$function$;

revoke all on function platform_private.require_payments_secret(text)
  from public, anon, authenticated, service_role;

-- 2. The tables ---------------------------------------------------------------------------------
create table platform_private.payment_accounts (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null constraint payment_accounts_tenant_id_fkey
    references platform.tenants (id) on delete cascade,
  provider text not null constraint payment_accounts_provider_check check (
    provider in ('pretend', 'stripe')),
  account text not null constraint payment_accounts_account_check check (
    account ~ '^[A-Za-z0-9_:.-]{1,200}$'),
  -- Real money. Read from here, never from a setting of the site.
  live boolean not null,
  created_at timestamptz not null default now(),
  -- No new page once it is set. What was paid before is still levelled.
  ended_at timestamptz,
  constraint payment_accounts_tenant_id_id_key unique (tenant_id, id),
  constraint payment_accounts_pretend_check check (provider <> 'pretend' or not live),
  -- One account is one shop's.
  constraint payment_accounts_account_key unique (provider, account, live)
);
create unique index payment_accounts_one_in_use
  on platform_private.payment_accounts (tenant_id) where ended_at is null;

comment on table platform_private.payment_accounts is
  'A shop''s account at a payment provider: which provider, the account''s id there, and whether money is real. Holds no key and no secret. Written by platform_private.set_payment_account(), by hand; no API role reads it.';

create table platform_private.payment_pages (
  -- Also the reference and the key our server sends to the provider.
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null constraint payment_pages_tenant_id_fkey
    references platform.tenants (id) on delete cascade,
  account_id uuid not null,
  order_id uuid not null,
  kind text not null constraint payment_pages_kind_check check (kind in ('payment', 'hold')),
  -- What the page asks for, in minor units: never what the order costs later.
  amount bigint not null constraint payment_pages_amount_check check (amount > 0),
  currency text not null,
  -- Kept before the provider is called, and sent the same again.
  closes_at timestamptz not null,
  -- When the hold on the vehicle ended, as it stood when the page was opened.
  held_until timestamptz,
  -- By the clock, under the order's row, as paid_heard_at: so the two say
  -- whether a page was opened before we knew that another one was paid.
  created_at timestamptz not null default clock_timestamp(),
  -- The page's number at the provider, its state, and when that state was
  -- asked for. Null until the first answer.
  provider_ref text constraint payment_pages_provider_ref_check check (
    length(provider_ref) between 1 and 200),
  state text constraint payment_pages_state_check check (
    state in ('awaiting_customer', 'processing', 'paid', 'failed', 'canceled', 'expired',
      'held', 'taken', 'let_go', 'ran_out')),
  asked_at timestamptz,
  -- The provider's number of the first money this page brought, and when we
  -- wrote it.
  paid_ref text,
  paid_heard_at timestamptz,
  constraint payment_pages_paid_check check ((paid_ref is null) = (paid_heard_at is null)),
  constraint payment_pages_tenant_id_order_id_id_key unique (tenant_id, order_id, id),
  constraint payment_pages_account_fkey foreign key (tenant_id, account_id)
    references platform_private.payment_accounts (tenant_id, id),
  constraint payment_pages_order_fkey foreign key (tenant_id, order_id)
    references platform.orders (tenant_id, id),
  constraint payment_pages_currency_fkey foreign key (tenant_id, currency)
    references platform.tenants (id, currency) on delete cascade,
  constraint payment_pages_answer_check check (
    (state is null) = (asked_at is null) and (state is null) = (provider_ref is null)),
  constraint payment_pages_state_kind_check check (
    case kind
      when 'payment' then state not in ('held', 'taken', 'let_go', 'ran_out')
      else state <> 'paid'
    end)
);
create index payment_pages_order_idx on platform_private.payment_pages (tenant_id, order_id);
create index payment_pages_account_idx on platform_private.payment_pages (tenant_id, account_id);

comment on table platform_private.payment_pages is
  'One row for each payment page at a provider. No state is final: a page that expired can turn out paid. Written only by public.start_payment_page() and the routine; no API role reads it.';

create table platform.payment_red_lines (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null constraint payment_red_lines_tenant_id_fkey
    references platform.tenants (id) on delete cascade,
  order_id uuid not null,
  page_id uuid not null,
  what text not null constraint payment_red_lines_what_check check (what in (
    -- Not ours: nothing was written.
    'wrong_account', 'wrong_reference', 'wrong_site', 'wrong_kind', 'wrong_currency',
    -- Written, and a person must look.
    'wrong_amount', 'second_page', 'paid_twice', 'paid_too_late', 'heard_too_late',
    'order_canceled', 'heard_after_a_day', 'refund_failed', 'chargeback', 'chargeback_lost',
    -- Did not fit into the ledger, all or a part: the amount is what is missing.
    'refund_not_written', 'chargeback_not_written', 'return_not_written', 'hold_not_written',
    -- A hold that is not in the ledger at all. No money has moved yet.
    'hold_missing')),
  -- The provider's number of what it is about; '' for the page itself.
  ref text not null default '' constraint payment_red_lines_ref_check check (length(ref) <= 200),
  -- What it is about; for the page itself (ref ''), what our page asked for.
  amount bigint constraint payment_red_lines_amount_check check (amount >= 0),
  currency text not null,
  -- A chargeback: the last moment to answer.
  answer_by timestamptz,
  created_at timestamptz not null default now(),
  settled_at timestamptz,
  settled_by uuid,
  note text constraint payment_red_lines_note_check check (length(note) between 1 and 2000),
  constraint payment_red_lines_page_fkey foreign key (tenant_id, order_id, page_id)
    references platform_private.payment_pages (tenant_id, order_id, id),
  -- One line per matter, for good: a settled one does not come back when the
  -- same answer is heard again.
  constraint payment_red_lines_matter_key unique (page_id, what, ref),
  constraint payment_red_lines_settled_check check (
    (settled_at is null) = (settled_by is null) and (note is null or settled_at is not null))
);
create index payment_red_lines_open_idx
  on platform.payment_red_lines (tenant_id, created_at) where settled_at is null;
create index payment_red_lines_order_idx on platform.payment_red_lines (tenant_id, order_id);

comment on table platform.payment_red_lines is
  'What a person has to look at after the ledger was brought level with a provider: one line per matter, who settled it and when. Read by owners and managers.';

alter table platform_private.payment_accounts enable row level security;
alter table platform_private.payment_pages enable row level security;
alter table platform.payment_red_lines enable row level security;
revoke all on table platform_private.payment_accounts, platform_private.payment_pages,
  platform.payment_red_lines from public, anon, authenticated, service_role;
grant select on table platform.payment_red_lines to authenticated, service_role;

create policy "Owners and managers read payment red lines"
on platform.payment_red_lines for select to authenticated
using (
  tenant_id = any (
    (select platform_private.my_tenant_ids(
      array['owner', 'manager']::platform.platform_role[]))::uuid[])
);

-- The shop's account, by hand (the runbook): executable by nobody. The one in
-- use before is ended; the same account again changes nothing.
create function platform_private.set_payment_account(
  p_tenant_id uuid,
  p_provider text,
  p_account text,
  p_live boolean
)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_id uuid;
begin
  update platform_private.payment_accounts a set ended_at = clock_timestamp()
  where a.tenant_id = p_tenant_id and a.ended_at is null
    and (a.provider, a.account, a.live) is distinct from (p_provider, p_account, p_live);
  insert into platform_private.payment_accounts as a (tenant_id, provider, account, live)
  values (p_tenant_id, p_provider, p_account, p_live)
  on conflict (provider, account, live) do update set ended_at = null
    where a.tenant_id = excluded.tenant_id
  returning a.id into v_id;
  if v_id is null then
    raise exception 'account_of_another_shop' using errcode = '22023';
  end if;
  return v_id;
end;
$function$;

revoke all on function platform_private.set_payment_account(uuid, text, text, boolean)
  from public, anon, authenticated, service_role;

-- 3. Reading an answer --------------------------------------------------------------------------
-- A text of an answer that must be there. Raises invalid_request.
create function platform_private.standing_text(p jsonb, p_key text)
returns text
language plpgsql
immutable
set search_path = ''
as $function$
begin
  if jsonb_typeof(p -> p_key) is distinct from 'string'
    or length(p ->> p_key) not between 1 and 200
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  return p ->> p_key;
end;
$function$;

revoke all on function platform_private.standing_text(jsonb, text)
  from public, anon, authenticated, service_role;

-- { amount, at } under p_key, when it is there: whole, not below p_least, and
-- with its time. Raises invalid_request.
create function platform_private.standing_moved(p jsonb, p_key text, p_least bigint)
returns void
language plpgsql
immutable
set search_path = ''
as $function$
begin
  if jsonb_typeof(p -> p_key) is not distinct from 'null' then
    return;
  end if;
  if jsonb_typeof(p -> p_key) is distinct from 'object'
    or coalesce(platform_private.json_whole(p -> p_key, 'amount', 'invalid_request'), -1) < p_least
    or platform_private.json_time(p -> p_key, 'at', 'invalid_request') is null
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
end;
$function$;

revoke all on function platform_private.standing_moved(jsonb, text, bigint)
  from public, anon, authenticated, service_role;

-- A `Standing` of packages/payments/src/types.ts, whole where the books read
-- it. An answer with a hole, or one that contradicts itself, is no answer:
-- invalid_request, and nothing is written. What the books don't need (the
-- page's address, a refusal, what is open) is neither read nor kept.
create function platform_private.check_standing(p jsonb)
returns void
language plpgsql
immutable
set search_path = ''
as $function$
declare
  v_payment jsonb;
  v_row jsonb;
  v_hold jsonb;
  v_ok boolean;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  perform platform_private.standing_text(p, k)
  from unnest(array['ref', 'reference', 'account', 'kind', 'state']) k;
  v_hold := p -> 'hold';
  v_ok := jsonb_typeof(p -> 'live') = 'boolean'
    and jsonb_typeof(p -> 'asked') = 'object'
    and jsonb_typeof(p -> 'payments') = 'array'
    and jsonb_typeof(v_hold) in ('object', 'null')
    and (
      (p ->> 'kind' = 'payment' and jsonb_typeof(v_hold) = 'null' and p ->> 'state' in (
        'awaiting_customer', 'processing', 'failed', 'canceled', 'expired', 'paid'))
      or (p ->> 'kind' = 'hold' and p ->> 'state' in (
        'awaiting_customer', 'processing', 'failed', 'canceled', 'expired',
        'held', 'taken', 'let_go', 'ran_out')));
  if v_ok is not true then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  perform platform_private.standing_text(p -> 'asked', 'currency');
  if coalesce(platform_private.json_whole(p -> 'asked', 'amount', 'invalid_request'), 0) < 1 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  if jsonb_typeof(v_hold) = 'object' then
    perform platform_private.standing_text(v_hold, k) from unnest(array['ref', 'currency']) k;
    perform platform_private.standing_moved(v_hold, 'taken', 1);
    perform platform_private.standing_moved(v_hold, 'letGo', 0);
    if coalesce(platform_private.json_whole(v_hold, 'amount', 'invalid_request'), 0) < 1
      or platform_private.json_time(v_hold, 'placedAt', 'invalid_request') is null
      or (jsonb_typeof(v_hold -> 'letGo') = 'object'
        and coalesce(v_hold #>> '{letGo,why}', '') not in ('released', 'rest', 'ran_out'))
      or coalesce((v_hold #>> '{taken,amount}')::bigint, 0)
        + coalesce((v_hold #>> '{letGo,amount}')::bigint, 0) > (v_hold ->> 'amount')::bigint
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;

  for v_payment in select e.value from jsonb_array_elements(p -> 'payments') e(value) loop
    perform platform_private.standing_text(v_payment, k) from unnest(array['ref', 'currency']) k;
    v_ok := v_payment ->> 'method' in ('card', 'promptpay')
      and jsonb_typeof(v_payment -> 'fromHold') = 'boolean'
      and jsonb_typeof(v_payment -> 'refunds') = 'array'
      and jsonb_typeof(v_payment -> 'disputes') = 'array'
      and platform_private.json_whole(v_payment, 'amount', 'invalid_request') >= 1
      and platform_private.json_time(v_payment, 'paidAt', 'invalid_request') is not null;
    if v_ok is not true then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    for v_row in select e.value from jsonb_array_elements(v_payment -> 'refunds') e(value) loop
      perform platform_private.standing_text(v_row, k) from unnest(array['ref', 'currency']) k;
      perform platform_private.json_time(v_row, 'doneAt', 'invalid_request');
      v_ok := v_row ->> 'state' in ('pending', 'needs_customer', 'done', 'failed', 'canceled')
        and platform_private.json_whole(v_row, 'amount', 'invalid_request') >= 1;
      if v_ok is not true then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end loop;
    for v_row in select e.value from jsonb_array_elements(v_payment -> 'disputes') e(value) loop
      perform platform_private.standing_text(v_row, k) from unnest(array['ref', 'currency']) k;
      perform platform_private.standing_moved(v_row, k, 1)
      from unnest(array['withdrawn', 'returned']) k;
      perform platform_private.json_time(v_row, 'answerBy', 'invalid_request');
      v_ok := v_row ->> 'state' in ('warning', 'open', 'won', 'lost')
        and platform_private.json_whole(v_row, 'amount', 'invalid_request') >= 1;
      if v_ok is not true then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end loop;
  end loop;

  -- No number twice, and the money taken from a hold is one arrival, over
  -- the same amount.
  select count(*) = count(distinct e.value ->> 'ref')
    and count(*) filter (where (e.value ->> 'fromHold')::boolean)
      = case when jsonb_typeof(v_hold -> 'taken') = 'object' then 1 else 0 end
    and coalesce(bool_and((e.value ->> 'amount')::bigint = (v_hold #>> '{taken,amount}')::bigint)
      filter (where (e.value ->> 'fromHold')::boolean), true)
  into v_ok
  from jsonb_array_elements(p -> 'payments') e(value);
  if v_ok is not true then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
end;
$function$;

revoke all on function platform_private.check_standing(jsonb)
  from public, anon, authenticated, service_role;

-- What is wrong with an answer, beside our own row: compare() of
-- packages/payments/src/standing.ts, in its order. Only wrong_amount still
-- lets the answer be written.
create function platform_private.compare_standing(p_page_id uuid, p jsonb)
returns text[]
language sql
stable
security definer
set search_path = ''
as $function$
  select array_remove(array[
    case when p ->> 'account' <> a.account then 'wrong_account' end,
    case when p ->> 'reference' <> g.id::text then 'wrong_reference' end,
    case when (p ->> 'live')::boolean <> a.live then 'wrong_site' end,
    case when p ->> 'kind' <> g.kind then 'wrong_kind' end,
    case when p #>> '{asked,currency}' <> g.currency
      or p #>> '{hold,currency}' <> g.currency
      or exists (
        select 1 from jsonb_array_elements(p -> 'payments') e(value)
        where e.value ->> 'currency' <> g.currency) then 'wrong_currency' end,
    case when (p #>> '{asked,amount}')::bigint <> g.amount
      or (p #>> '{hold,amount}')::bigint <> g.amount
      or exists (
        select 1 from jsonb_array_elements(p -> 'payments') e(value)
        where not (e.value ->> 'fromHold')::boolean
          and (e.value ->> 'amount')::bigint <> g.amount) then 'wrong_amount' end
  ], null)
  from platform_private.payment_pages g
  join platform_private.payment_accounts a on a.id = g.account_id
  where g.id = p_page_id;
$function$;

revoke all on function platform_private.compare_standing(uuid, jsonb)
  from public, anon, authenticated, service_role;

-- 4. The routine's parts ------------------------------------------------------------------------
-- Each is called under the order's row, by the routine alone.

-- One line for one matter. Heard again, an open line follows the newest
-- answer; a settled one stays as it was settled.
create function platform_private.payment_red_line(
  p_page platform_private.payment_pages,
  p_what text,
  p_ref text,
  p_amount bigint,
  p_answer_by timestamptz default null
)
returns void
language sql
volatile
security definer
set search_path = ''
as $function$
  insert into platform.payment_red_lines as l (
    tenant_id, order_id, page_id, what, ref, amount, currency, answer_by)
  values ((p_page).tenant_id, (p_page).order_id, (p_page).id, p_what, p_ref, p_amount,
    (p_page).currency, p_answer_by)
  on conflict (page_id, what, ref) do update
    set amount = excluded.amount, answer_by = excluded.answer_by
    where l.settled_at is null
      and (l.amount, l.answer_by) is distinct from (excluded.amount, excluded.answer_by);
$function$;

revoke all on function platform_private.payment_red_line(
  platform_private.payment_pages, text, text, bigint, timestamptz)
  from public, anon, authenticated, service_role;

create function platform_private.has_payment_red_line(p_page_id uuid, p_what text, p_ref text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1 from platform.payment_red_lines l
    where l.page_id = p_page_id and l.what = p_what and l.ref = p_ref);
$function$;

revoke all on function platform_private.has_payment_red_line(uuid, text, text)
  from public, anon, authenticated, service_role;

-- Our own row with this number and kind, if it was written.
create function platform_private.provider_row(
  p_tenant_id uuid,
  p_provider text,
  p_ref text,
  p_kind text
)
returns uuid
language sql
stable
security definer
set search_path = ''
as $function$
  select p.id from platform.payments p
  where p.tenant_id = p_tenant_id and p.provider = p_provider and p.provider_ref = p_ref
    and p.kind = p_kind;
$function$;

revoke all on function platform_private.provider_row(uuid, text, text, text)
  from public, anon, authenticated, service_role;

create function platform_private.is_reversed(p_payment_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1 from platform.payments v
    where v.kind = 'reversal' and v.reverses_payment_id = p_payment_id);
$function$;

revoke all on function platform_private.is_reversed(uuid)
  from public, anon, authenticated, service_role;

-- What a ledger core answered. try_again undoes everything this call did,
-- the confirmed booking too (MWPB1, caught by the routine).
create function platform_private.ledger_took(p_answer jsonb)
returns boolean
language plpgsql
immutable
set search_path = ''
as $function$
begin
  if p_answer ->> 'reason' = 'try_again' then
    raise exception 'try_again' using errcode = 'MWPB1';
  end if;
  return coalesce((p_answer ->> 'ok')::boolean, false);
end;
$function$;

revoke all on function platform_private.ledger_took(jsonb)
  from public, anon, authenticated, service_role;

-- Money whose provider's time is more than a day ago: its month may have been
-- declared already. Only when it is first written.
create function platform_private.payment_heard_late(
  p_page platform_private.payment_pages,
  p_ref text,
  p_amount bigint,
  p_at timestamptz
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $function$
begin
  if p_at < clock_timestamp() - interval '1 day' then
    perform platform_private.payment_red_line(p_page, 'heard_after_a_day', p_ref, p_amount);
  end if;
end;
$function$;

revoke all on function platform_private.payment_heard_late(
  platform_private.payment_pages, text, bigint, timestamptz)
  from public, anon, authenticated, service_role;

-- Every arrival of money, oldest first, but the one taken from a hold.
--
-- PAID TWICE is a second arrival on one page, or on two pages of one order
-- that were both waiting for money: each was opened before we knew that the
-- other was paid. The line is about the later payment by the provider's time,
-- whichever is heard first. A page opened after the first one's money was
-- written asks for something else (the rest, a later day) and is no line.
create function platform_private.level_arrivals(
  p_page platform_private.payment_pages,
  p_provider text,
  p_standing jsonb
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_in record;
  v_answer jsonb;
  v_order record;
  v_heard timestamptz := clock_timestamp();
  v_twice record;
begin
  select o.status, o.cancel_reason into v_order
  from platform.orders o where o.id = (p_page).order_id;
  for v_in in
    select e.value ->> 'ref' as ref, (e.value ->> 'amount')::bigint as amount,
      e.value ->> 'method' as method, e.value ->> 'paidAt' as paid_at,
      row_number() over (
        order by (e.value ->> 'paidAt')::timestamptz, (e.value ->> 'ref') collate "C") as n
    from jsonb_array_elements(p_standing -> 'payments') e(value)
    where not (e.value ->> 'fromHold')::boolean
    order by n
  loop
    if v_in.n > 1 then
      perform platform_private.payment_red_line(p_page, 'paid_twice', v_in.ref, v_in.amount);
    end if;
    continue when platform_private.provider_row(
      (p_page).tenant_id, p_provider, v_in.ref, 'payment') is not null;

    v_answer := platform_private.record_payment((p_page).tenant_id, jsonb_build_object(
      'order_id', (p_page).order_id, 'amount', v_in.amount, 'method', v_in.method,
      'received_at', v_in.paid_at, 'source', 'provider', 'provider', p_provider,
      'provider_ref', v_in.ref), false);
    if not platform_private.ledger_took(v_answer) then
      -- Money that arrived is never left out quietly.
      raise exception 'payment_not_written: %', v_answer ->> 'reason' using errcode = 'P0001';
    end if;
    if v_order.status = 'canceled' then
      -- A hold that ended: was it paid while the hold stood? Then only the
      -- news was late, and the shop may want to book it again.
      perform platform_private.payment_red_line(p_page, case
        when v_order.cancel_reason is distinct from 'expired' then 'order_canceled'
        when v_in.paid_at::timestamptz < (p_page).held_until then 'heard_too_late'
        else 'paid_too_late' end, v_in.ref, v_in.amount);
    end if;
    perform platform_private.payment_heard_late(
      p_page, v_in.ref, v_in.amount, v_in.paid_at::timestamptz);
    if v_in.n = 1 then
      update platform_private.payment_pages g
      set paid_ref = v_in.ref, paid_heard_at = v_heard
      where g.id = (p_page).id and g.paid_ref is null;
    end if;
  end loop;

  -- The order's row is held, so no page of it is opened or paid meanwhile.
  for v_twice in
    select case when mine.later then g else o end as page,
      case when mine.later then p.provider_ref else q.provider_ref end as ref,
      case when mine.later then p.amount else q.amount end as amount
    from platform_private.payment_pages g
    join platform_private.payment_pages o
      on o.tenant_id = g.tenant_id and o.order_id = g.order_id and o.id <> g.id
        and o.created_at < g.paid_heard_at and g.created_at < o.paid_heard_at
    join platform_private.payment_accounts a on a.id = o.account_id
    join platform.payments p on p.tenant_id = g.tenant_id and p.kind = 'payment'
      and p.provider = p_provider and p.provider_ref = g.paid_ref
    join platform.payments q on q.tenant_id = o.tenant_id and q.kind = 'payment'
      and q.provider = a.provider and q.provider_ref = o.paid_ref
    cross join lateral (
      select (p.received_at, p.provider_ref collate "C")
        > (q.received_at, q.provider_ref collate "C") as later) mine
    where g.id = (p_page).id
    order by o.id
  loop
    perform platform_private.payment_red_line(
      v_twice.page, 'paid_twice', v_twice.ref, v_twice.amount);
  end loop;
end;
$function$;

revoke all on function platform_private.level_arrivals(
  platform_private.payment_pages, text, jsonb)
  from public, anon, authenticated, service_role;

-- 5. Our server says hello ----------------------------------------------------------------------
-- A page's row, before the provider is called: its id is the key and the
-- reference our server sends. p_page: { order_id, kind, amount, currency,
-- closes_at }. How much is asked, and whether another page is open, is the
-- caller's to decide.
--
-- Answers { ok, page_id, provider, account, live, kind, amount, currency,
-- closes_at, asked_at } or { ok: false, reason }: bad_input, no_account,
-- not_found, order_closed (canceled or archived), hold_too_short (the order is
-- held, and the hold ends less than ten minutes after the page closes: money
-- could arrive for a vehicle that is no longer held). asked_at is this moment
-- by the database's clock: what the first answer was asked at.
create function public.start_payment_page(p_secret text, p_tenant_id uuid, p_page jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_order record;
  v_order_id uuid;
  v_amount bigint;
  v_closes timestamptz;
  v_account platform_private.payment_accounts%rowtype;
  v_id uuid;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_payments_secret(p_secret);

  if p_page is null or jsonb_typeof(p_page) <> 'object'
    or (p_page - 'order_id' - 'kind' - 'amount' - 'currency' - 'closes_at') <> '{}'::jsonb
  then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;
  begin
    v_order_id := platform_private.json_uuid(p_page, 'order_id', 'invalid_request');
    v_amount := platform_private.json_whole(p_page, 'amount', 'invalid_request');
    v_closes := platform_private.json_time(p_page, 'closes_at', 'invalid_request');
  exception when invalid_parameter_value then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end;
  if v_order_id is null or v_amount is null or v_amount < 1
    or coalesce(p_page ->> 'kind', '') not in ('payment', 'hold')
    or v_closes is null or v_closes <= clock_timestamp()
    or v_closes > clock_timestamp() + interval '1 day'
  then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;

  select o.status, o.currency, o.hold_expires_at into v_order
  from platform.orders o
  where o.id = v_order_id and o.tenant_id = p_tenant_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_order.status in ('canceled', 'archived') then
    return jsonb_build_object('ok', false, 'reason', 'order_closed');
  end if;
  if p_page ->> 'currency' is distinct from v_order.currency then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;
  if v_order.status = 'new' and v_order.hold_expires_at < v_closes + interval '10 minutes' then
    return jsonb_build_object('ok', false, 'reason', 'hold_too_short');
  end if;
  select * into v_account from platform_private.payment_accounts a
  where a.tenant_id = p_tenant_id and a.ended_at is null;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'no_account');
  end if;

  insert into platform_private.payment_pages (
    tenant_id, account_id, order_id, kind, amount, currency, closes_at, held_until)
  values (p_tenant_id, v_account.id, v_order_id, p_page ->> 'kind', v_amount,
    v_order.currency, v_closes, case when v_order.status = 'new' then v_order.hold_expires_at end)
  returning id into v_id;
  return platform_private.payment_page_answer(v_id);
end;
$function$;

revoke all on function public.start_payment_page(text, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.start_payment_page(text, uuid, jsonb) to anon;

-- What our server needs to ask the provider about a page. asked_at is taken
-- here, BEFORE the provider is asked, and by one clock for all servers: it is
-- sent back with the answer, and an answer asked for earlier than the one
-- written is dropped.
create function platform_private.payment_page_answer(p_page_id uuid)
returns jsonb
language sql
volatile
security definer
set search_path = ''
as $function$
  select jsonb_build_object(
    'ok', true, 'page_id', g.id, 'tenant_id', g.tenant_id, 'order_id', g.order_id,
    'provider', a.provider, 'account', a.account, 'live', a.live, 'kind', g.kind,
    'amount', g.amount, 'currency', g.currency,
    'closes_at', to_char(g.closes_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'provider_ref', g.provider_ref, 'state', g.state,
    'asked_at', to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
  from platform_private.payment_pages g
  join platform_private.payment_accounts a on a.id = g.account_id
  where g.id = p_page_id;
$function$;

revoke all on function platform_private.payment_page_answer(uuid)
  from public, anon, authenticated, service_role;

create function public.payment_page(p_secret text, p_page_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_payments_secret(p_secret);
  return coalesce(platform_private.payment_page_answer(p_page_id),
    jsonb_build_object('ok', false, 'reason', 'not_found'));
end;
$function$;

revoke all on function public.payment_page(text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.payment_page(text, uuid) to anon;

-- 6. Refunds, chargebacks and holds -------------------------------------------------------------
-- How much of a payment's money a refund can take without the ledger
-- refusing it: what is left of it and, when the order has credit elsewhere,
-- no more than its own unplaced money and the credit charges
-- (record_refund(), refund_credit_first).
create function platform_private.level_refund(
  p_page platform_private.payment_pages,
  p_provider text,
  p_payment_id uuid,
  p_method text,
  p_refund jsonb
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_ref text := p_refund ->> 'ref';
  v_state text := p_refund ->> 'state';
  v_amount bigint := (p_refund ->> 'amount')::bigint;
  v_done timestamptz := (p_refund ->> 'doneAt')::timestamptz;
  v_row uuid := platform_private.provider_row(
    (p_page).tenant_id, p_provider, p_refund ->> 'ref', 'refund');
  v_left bigint;
  v_easy bigint;
  v_try bigint;
  v_written bigint := 0;
  v_answer jsonb;
begin
  if v_state = 'done' then
    -- Written, and not undone since: nothing to do. What once didn't fit is a
    -- person's: it is never tried again behind their back.
    if (v_row is not null and not platform_private.is_reversed(v_row))
      or platform_private.has_payment_red_line((p_page).id, 'refund_not_written', v_ref)
    then
      return;
    end if;
    -- (A row there is was undone: its number is used up.)
    if v_row is null and p_refund ->> 'currency' = (p_page).currency then
      select m.amount - m.out_amount, greatest(m.free, 0) + coalesce((
        select sum(-c.open)
        from platform_private.order_charge_money((p_page).tenant_id, (p_page).order_id) c
        where c.status <> 'void' and c.total < 0 and c.open < 0), 0)
      into v_left, v_easy
      from platform_private.payment_money((p_page).tenant_id, (p_page).order_id) m
      where m.payment_id = p_payment_id;
      foreach v_try in array array[least(v_amount, v_left), least(v_amount, v_left, v_easy)] loop
        continue when v_written > 0 or v_try is null or v_try < 1;
        begin
          v_answer := platform_private.record_refund((p_page).tenant_id, jsonb_build_object(
            'order_id', (p_page).order_id, 'payment_id', p_payment_id, 'amount', v_try,
            'method', p_method, 'source', 'provider', 'provider', p_provider,
            'provider_ref', v_ref,
            'received_at', to_char(coalesce(v_done, clock_timestamp()) at time zone 'UTC',
              'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')), false);
        exception
          -- A refusal the ledger raises is a refusal too: a red line, below.
          when raise_exception or invalid_parameter_value then
            v_answer := '{"ok": false}'::jsonb;
        end;
        if platform_private.ledger_took(v_answer) then
          v_written := v_try;
        end if;
      end loop;
      if v_written > 0 then
        -- Money moved on an order that was put away: back in sight.
        perform platform_private.unarchive_for_ledger((p_page).order_id);
        perform platform_private.payment_heard_late(p_page, v_ref, v_written, v_done);
      end if;
    end if;
    if v_written < v_amount then
      perform platform_private.payment_red_line(
        p_page, 'refund_not_written', v_ref, v_amount - v_written);
    end if;
    return;
  end if;

  if v_state in ('failed', 'canceled') then
    if v_state = 'failed' or v_row is not null then
      perform platform_private.payment_red_line(p_page, 'refund_failed', v_ref, v_amount);
    end if;
    -- The answer doesn't say whether it had been done. Our own row does.
    if v_row is not null and not platform_private.is_reversed(v_row) then
      perform platform_private.level_reversal(p_page, p_provider, v_row, v_ref, clock_timestamp());
    end if;
  end if;
end;
$function$;

revoke all on function platform_private.level_refund(
  platform_private.payment_pages, text, uuid, text, jsonb)
  from public, anon, authenticated, service_role;

-- Money that is back with us, by undoing the row it left by. If the ledger
-- refuses it: a red line, and never tried again behind a person's back. (A
-- line over less than the row is about a part that came back before.)
create function platform_private.level_reversal(
  p_page platform_private.payment_pages,
  p_provider text,
  p_row uuid,
  p_ref text,
  p_at timestamptz
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_amount bigint;
  v_answer jsonb;
begin
  select p.amount into v_amount from platform.payments p where p.id = p_row;
  if exists (
    select 1 from platform.payment_red_lines l
    where l.page_id = (p_page).id and l.what = 'return_not_written' and l.ref = p_ref
      and l.amount >= v_amount)
  then
    return;
  end if;
  begin
    v_answer := platform_private.record_reversal((p_page).tenant_id, jsonb_build_object(
      'order_id', (p_page).order_id, 'reverses_payment_id', p_row, 'source', 'provider',
      'provider', p_provider, 'provider_ref', p_ref,
      'received_at', to_char(p_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')));
  exception
    when raise_exception or invalid_parameter_value then
      v_answer := '{"ok": false}'::jsonb;
  end;
  if not platform_private.ledger_took(v_answer) then
    perform platform_private.payment_red_line(p_page, 'return_not_written', p_ref, v_amount);
  end if;
end;
$function$;

revoke all on function platform_private.level_reversal(
  platform_private.payment_pages, text, uuid, text, timestamptz)
  from public, anon, authenticated, service_role;

-- A chargeback: what counts is the money that went and the money that came
-- back, never the state. The ledger holds one chargeback for each payment and
-- undoes it whole; what that can't say is a red line.
create function platform_private.level_dispute(
  p_page platform_private.payment_pages,
  p_provider text,
  p_payment_id uuid,
  p_dispute jsonb
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_ref text := p_dispute ->> 'ref';
  v_out bigint := (p_dispute #>> '{withdrawn,amount}')::bigint;
  v_back bigint := (p_dispute #>> '{returned,amount}')::bigint;
  v_ours boolean := p_dispute ->> 'currency' = (p_page).currency;
  v_row uuid := platform_private.provider_row(
    (p_page).tenant_id, p_provider, p_dispute ->> 'ref', 'chargeback');
  v_written bigint := 0;
  v_try bigint;
  v_answer jsonb;
begin
  perform platform_private.payment_red_line(p_page, 'chargeback', v_ref,
    (p_dispute ->> 'amount')::bigint, (p_dispute ->> 'answerBy')::timestamptz);
  if p_dispute ->> 'state' = 'lost' then
    perform platform_private.payment_red_line(
      p_page, 'chargeback_lost', v_ref, (p_dispute ->> 'amount')::bigint);
  end if;

  if v_out is not null and v_row is null
    and not platform_private.has_payment_red_line((p_page).id, 'chargeback_not_written', v_ref)
  then
    select least(v_out, m.amount - m.out_amount) into v_try
    from platform_private.payment_money((p_page).tenant_id, (p_page).order_id) m
    where m.payment_id = p_payment_id;
    if v_ours and v_try >= 1 then
      begin
        v_answer := platform_private.record_chargeback((p_page).tenant_id, jsonb_build_object(
          'order_id', (p_page).order_id, 'payment_id', p_payment_id, 'amount', v_try,
          'source', 'provider', 'provider', p_provider, 'provider_ref', v_ref,
          'received_at', p_dispute #>> '{withdrawn,at}'));
      exception
        when raise_exception or invalid_parameter_value then
          v_answer := '{"ok": false}'::jsonb;
      end;
      if platform_private.ledger_took(v_answer) then
        v_row := (v_answer ->> 'payment_id')::uuid;
        v_written := v_try;
        perform platform_private.payment_heard_late(
          p_page, v_ref, v_written, (p_dispute #>> '{withdrawn,at}')::timestamptz);
      end if;
    end if;
    if v_written < v_out then
      perform platform_private.payment_red_line(
        p_page, 'chargeback_not_written', v_ref, v_out - v_written);
    end if;
  end if;

  if v_back is not null then
    select p.amount into v_written from platform.payments p where p.id = v_row;
    v_written := coalesce(v_written, 0);
    if v_row is not null and v_back >= v_written then
      if not platform_private.is_reversed(v_row) then
        perform platform_private.level_reversal(p_page, p_provider, v_row, v_ref,
          (p_dispute #>> '{returned,at}')::timestamptz);
      end if;
      -- (Refused: it has its red line, and nothing of it came in.)
      if platform_private.is_reversed(v_row) then
        v_back := v_back - v_written;
        v_out := coalesce(v_out, 0) - v_written;
      end if;
    end if;
    -- What didn't fit on the way out needs nothing on the way back.
    if v_back is distinct from coalesce(v_out, 0) then
      perform platform_private.payment_red_line(p_page, 'return_not_written', v_ref, v_back);
    end if;
  end if;
end;
$function$;

revoke all on function platform_private.level_dispute(
  platform_private.payment_pages, text, uuid, jsonb)
  from public, anon, authenticated, service_role;

-- A hold: placed, taken once (all or a part, the rest let go), let go, or run
-- out. No money moves but what is taken: that is a deposit_capture with its
-- payment. Capture, payment and release are written together or not at all: a
-- refusal of one is a red line for all of them, and the rest of the answer is
-- still written.
create function platform_private.level_hold(
  p_page platform_private.payment_pages,
  p_provider text,
  p_hold jsonb
)
returns void
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_ref text := p_hold ->> 'ref';
  v_taken bigint := (p_hold #>> '{taken,amount}')::bigint;
  v_go bigint := (p_hold #>> '{letGo,amount}')::bigint;
  v_row uuid := platform_private.provider_row(
    (p_page).tenant_id, p_provider, p_hold ->> 'ref', 'deposit_hold');
  v_left bigint;
  v_missing bigint;
  v_status text;
  v_from jsonb;
  v_answer jsonb;
begin
  select o.status into v_status from platform.orders o where o.id = (p_page).order_id;
  v_from := jsonb_build_object('order_id', (p_page).order_id, 'provider', p_provider,
    'provider_ref', v_ref);
  if v_row is null
    and not platform_private.has_payment_red_line((p_page).id, 'hold_missing', v_ref)
  then
    begin
      v_answer := platform_private.record_deposit((p_page).tenant_id, v_from || jsonb_build_object(
        'kind', 'deposit_hold', 'method', 'card', 'amount', (p_hold ->> 'amount')::bigint,
        'source', 'provider', 'received_at', p_hold ->> 'placedAt'), false);
    exception
      when raise_exception or invalid_parameter_value then
        v_answer := '{"ok": false}'::jsonb;
    end;
    if platform_private.ledger_took(v_answer) then
      v_row := (v_answer ->> 'payment_id')::uuid;
    else
      perform platform_private.payment_red_line(
        p_page, 'hold_missing', v_ref, (p_hold ->> 'amount')::bigint);
    end if;
    if v_status = 'canceled' then
      perform platform_private.payment_red_line(
        p_page, 'order_canceled', v_ref, (p_hold ->> 'amount')::bigint);
    end if;
  end if;
  if v_row is null then
    -- Nothing in the ledger to take it from: money that moved is a matter of
    -- its own.
    if v_taken is not null then
      perform platform_private.payment_red_line(p_page, 'hold_not_written', v_ref, v_taken);
    end if;
    return;
  end if;
  if platform_private.has_payment_red_line((p_page).id, 'hold_not_written', v_ref) then
    return;
  end if;
  v_from := v_from || jsonb_build_object('deposit_source_id', v_row);

  begin
    if v_taken is not null and platform_private.provider_row(
      (p_page).tenant_id, p_provider, v_ref, 'deposit_capture') is null
    then
      v_missing := v_taken;
      -- Somebody drew on this hold by hand: which of the two is right is a
      -- person's to say. None of the rows.
      if v_taken + coalesce(v_go, 0) > platform_private.deposit_left(v_row) then
        raise exception 'hold_not_written' using errcode = 'P0001';
      end if;
      v_answer := platform_private.record_deposit((p_page).tenant_id, v_from || jsonb_build_object(
        'kind', 'deposit_capture', 'amount', v_taken, 'source', 'provider',
        'received_at', p_hold #>> '{taken,at}'), false);
      if not platform_private.ledger_took(v_answer) then
        raise exception 'hold_not_written' using errcode = 'P0001';
      end if;
      if v_status = 'canceled' then
        perform platform_private.payment_red_line(p_page, 'order_canceled', v_ref, v_taken);
      end if;
      perform platform_private.payment_heard_late(
        p_page, v_ref, v_taken, (p_hold #>> '{taken,at}')::timestamptz);
    end if;

    if v_go > 0 and platform_private.provider_row(
      (p_page).tenant_id, p_provider, v_ref, 'deposit_release') is null
    then
      v_missing := coalesce(v_missing, v_go);
      v_left := least(v_go, platform_private.deposit_left(v_row));
      if v_left > 0 then
        v_answer := platform_private.record_deposit((p_page).tenant_id, v_from || jsonb_build_object(
          'kind', 'deposit_release', 'amount', v_left,
          -- The order page calls a release from the system "expired"
          -- (order_deposits()).
          'source', case p_hold #>> '{letGo,why}' when 'ran_out' then 'system' else 'provider' end,
          'received_at', p_hold #>> '{letGo,at}'), false);
        if not platform_private.ledger_took(v_answer) then
          raise exception 'hold_not_written' using errcode = 'P0001';
        end if;
      end if;
      if v_left < v_go then
        perform platform_private.payment_red_line(p_page, 'hold_not_written', v_ref, v_go - v_left);
      end if;
    end if;
  exception
    -- Capture, payment and release are undone together. try_again passes.
    when raise_exception or invalid_parameter_value then
      perform platform_private.payment_red_line(p_page, 'hold_not_written', v_ref, v_missing);
  end;
end;
$function$;

revoke all on function platform_private.level_hold(platform_private.payment_pages, text, jsonb)
  from public, anon, authenticated, service_role;

-- 7. The routine --------------------------------------------------------------------------------
-- "This is how payment X stands." Run once or ten times, in any order, the
-- ledger is the same.
--
-- Answers { ok, page_id, order_id, order_status, state, wrong } with
-- "dropped": true for an answer asked for earlier than the one written, and
-- "written": false when it isn't ours; or { ok: false, reason }: not_found,
-- try_again (nothing was written).
create function platform_private.level_payment(
  p_page_id uuid,
  p_asked_at timestamptz,
  p_standing jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_page platform_private.payment_pages%rowtype;
  v_provider text;
  v_wrong text[];
  v_what text;
  v_order record;
  v_paid boolean := jsonb_array_length(p_standing -> 'payments') > 0;
  v_claims text := current_setting('request.jwt.claims', true);
  v_confirmed boolean := false;
  v_payment jsonb;
  v_payment_id uuid;
  v_row jsonb;
begin
  select g.* into v_page from platform_private.payment_pages g where g.id = p_page_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  select a.provider into v_provider
  from platform_private.payment_accounts a where a.id = v_page.account_id;
  v_wrong := platform_private.compare_standing(p_page_id, p_standing);

  -- The header, WHO IS CALLING. Undone at the end, and by any error.
  perform set_config('request.jwt.claims', '{"role": "service_role"}', true);

  -- A held online order is confirmed first, and the payment written then: one
  -- transaction, both or neither. Before the order's row, because confirm_
  -- hold() takes the stock locks before it. A hold that has ended is settled
  -- by it, and that stays: the order is canceled and the payment is credit.
  select o.status, o.channel into v_order
  from platform.orders o where o.id = v_page.order_id;
  if v_paid and v_page.kind = 'payment' and v_wrong <@ array['wrong_amount']
    and p_asked_at >= coalesce(v_page.asked_at, p_asked_at)
    and v_order.status = 'new' and v_order.channel in ('booking_page', 'marketplace', 'api')
  then
    perform platform_private.ledger_took(
      platform_private.confirm_hold(v_page.tenant_id, v_page.order_id));
    v_confirmed := true;
  end if;

  select o.status, o.channel into v_order
  from platform.orders o where o.id = v_page.order_id
  for no key update;
  select g.* into v_page from platform_private.payment_pages g
  where g.id = p_page_id
  for no key update;

  -- With what OUR page asked for: always the same, whichever answer is heard
  -- last, and in the line's own currency.
  foreach v_what in array v_wrong loop
    perform platform_private.payment_red_line(v_page, v_what, '', v_page.amount);
  end loop;
  if not v_wrong <@ array['wrong_amount'] then
    perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
    return jsonb_build_object('ok', true, 'page_id', p_page_id, 'order_id', v_page.order_id,
      'order_status', v_order.status, 'state', v_page.state, 'wrong', to_jsonb(v_wrong),
      'written', false);
  end if;
  if p_asked_at < v_page.asked_at then
    -- A newer answer landed while this one waited, and this one has just
    -- confirmed the order without writing its payment: neither, then.
    if v_confirmed then
      perform platform_private.ledger_took('{"ok": false, "reason": "try_again"}'::jsonb);
    end if;
    perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
    return jsonb_build_object('ok', true, 'page_id', p_page_id, 'order_id', v_page.order_id,
      'order_status', v_order.status, 'state', v_page.state, 'wrong', to_jsonb(v_wrong),
      'dropped', true);
  end if;
  -- Held again between the two reads: from the start.
  if v_paid and v_page.kind = 'payment' and not v_confirmed and v_order.status = 'new'
    and v_order.channel in ('booking_page', 'marketplace', 'api')
  then
    perform platform_private.ledger_took('{"ok": false, "reason": "try_again"}'::jsonb);
  end if;

  if v_page.provider_ref is null or v_page.provider_ref = p_standing ->> 'ref' then
    update platform_private.payment_pages g
    set provider_ref = p_standing ->> 'ref', state = p_standing ->> 'state', asked_at = p_asked_at
    where g.id = p_page_id;
    v_page.state := p_standing ->> 'state';
  else
    -- The provider made two pages for one row (a key it had forgotten). The
    -- money is ours and is written; the row stays the first page's.
    perform platform_private.payment_red_line(v_page, 'second_page', '', v_page.amount);
  end if;

  if jsonb_typeof(p_standing -> 'hold') = 'object' then
    perform platform_private.level_hold(v_page, v_provider, p_standing -> 'hold');
  end if;
  perform platform_private.level_arrivals(v_page, v_provider, p_standing);

  -- Refunds and chargebacks, by the row of the money they are about.
  for v_payment in
    select e.value from jsonb_array_elements(p_standing -> 'payments') e(value)
    order by (e.value ->> 'paidAt')::timestamptz, (e.value ->> 'ref') collate "C"
  loop
    if (v_payment ->> 'fromHold')::boolean then
      select p.id into v_payment_id from platform.payments p
      where p.capture_id = platform_private.provider_row(
        v_page.tenant_id, v_provider, p_standing #>> '{hold,ref}', 'deposit_capture');
    else
      v_payment_id := platform_private.provider_row(
        v_page.tenant_id, v_provider, v_payment ->> 'ref', 'payment');
    end if;
    for v_row in
      select e.value from jsonb_array_elements(v_payment -> 'refunds') e(value)
      order by (e.value ->> 'doneAt')::timestamptz, (e.value ->> 'ref') collate "C"
    loop
      perform platform_private.level_refund(
        v_page, v_provider, v_payment_id, v_payment ->> 'method', v_row);
    end loop;
    for v_row in
      select e.value from jsonb_array_elements(v_payment -> 'disputes') e(value)
      order by (e.value #>> '{withdrawn,at}')::timestamptz, (e.value ->> 'ref') collate "C"
    loop
      perform platform_private.level_dispute(v_page, v_provider, v_payment_id, v_row);
    end loop;
  end loop;

  select o.status into v_order from platform.orders o where o.id = v_page.order_id;
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  return jsonb_build_object('ok', true, 'page_id', p_page_id, 'order_id', v_page.order_id,
    'order_status', v_order.status, 'state', v_page.state, 'wrong', to_jsonb(v_wrong));
exception
  -- Everything this call did is undone, the claims and a confirm with it.
  when sqlstate 'MWPB1' or deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform_private.level_payment(uuid, timestamptz, jsonb)
  from public, anon, authenticated, service_role;

-- The door. p_asked_at is payment_page()'s (or start_payment_page()'s)
-- asked_at, sent back as it was given. A moment still to come is refused: it
-- would silence every honest answer until then.
create function public.level_payment(
  p_secret text,
  p_page_id uuid,
  p_asked_at timestamptz,
  p_standing jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_payments_secret(p_secret);
  if p_page_id is null or p_asked_at is null or p_asked_at > clock_timestamp() then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  perform platform_private.check_standing(p_standing);
  return platform_private.level_payment(p_page_id, p_asked_at, p_standing);
end;
$function$;

revoke all on function public.level_payment(text, uuid, timestamptz, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.level_payment(text, uuid, timestamptz, jsonb) to anon;

-- 8. A person settles a red line ----------------------------------------------------------------
-- By an owner or manager, with a note if they like. Once: a line settled
-- already answers who did it first. It says that somebody has looked, and
-- changes no money. { ok, id, settled_at, settled_by } or not_allowed,
-- not_found, bad_input.
create function platform.settle_payment_red_line(
  p_tenant_id uuid,
  p_id uuid,
  p_note text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_line platform.payment_red_lines%rowtype;
begin
  if not platform_private.has_role(
    p_tenant_id, array['owner', 'manager']::platform.platform_role[])
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_note is not null and length(p_note) not between 1 and 2000 then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;
  update platform.payment_red_lines l
  set settled_at = clock_timestamp(), settled_by = platform_private.app_uid(), note = p_note
  where l.id = p_id and l.tenant_id = p_tenant_id and l.settled_at is null;
  select * into v_line from platform.payment_red_lines l
  where l.id = p_id and l.tenant_id = p_tenant_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object('ok', true, 'id', v_line.id, 'settled_at', v_line.settled_at,
    'settled_by', v_line.settled_by);
end;
$function$;

revoke all on function platform.settle_payment_red_line(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function platform.settle_payment_red_line(uuid, uuid, text) to authenticated;

-- 9. End check ----------------------------------------------------------------------------------
do $check$
declare
  v record;
  v_page constant text := 'platform_private.payment_pages';
begin
  for v in
    select * from (values
      ('platform_private.payment_accounts', 0, array[]::text[]),
      ('platform_private.payment_pages', 0, array[]::text[]),
      ('platform.payment_red_lines', 1,
        array['authenticated SELECT', 'service_role SELECT'])
    ) as t(name, policies, grants)
  loop
    if not (select c.relrowsecurity from pg_class c where c.oid = v.name::regclass)
      or (select count(*) from pg_policy p where p.polrelid = v.name::regclass) <> v.policies
      or coalesce((
        select array_agg(a.grantee::regrole::text || ' ' || a.privilege_type
          order by a.grantee::regrole::text, a.privilege_type)
        from pg_class c, aclexplode(c.relacl) a
        where c.oid = v.name::regclass and a.grantee <> c.relowner), array[]::text[]) <> v.grants
    then
      raise exception '%: row security off, the wrong number of policies, or a grant it should not have',
        v.name;
    end if;
  end loop;

  -- Each function: owner's rights or not, how it may change data, settings,
  -- and who may call it.
  for v in
    select * from (values
      ('platform_private.require_payments_secret(text)', true, 's', true, array[]::text[]),
      ('platform_private.set_payment_account(uuid,text,text,boolean)', true, 'v', true,
        array[]::text[]),
      ('platform_private.standing_text(jsonb,text)', false, 'i', false, array[]::text[]),
      ('platform_private.standing_moved(jsonb,text,bigint)', false, 'i', false, array[]::text[]),
      ('platform_private.check_standing(jsonb)', false, 'i', false, array[]::text[]),
      ('platform_private.compare_standing(uuid,jsonb)', true, 's', false, array[]::text[]),
      ('platform_private.payment_red_line(' || v_page || ',text,text,bigint,timestamptz)',
        true, 'v', false, array[]::text[]),
      ('platform_private.has_payment_red_line(uuid,text,text)', true, 's', false,
        array[]::text[]),
      ('platform_private.provider_row(uuid,text,text,text)', true, 's', false, array[]::text[]),
      ('platform_private.is_reversed(uuid)', true, 's', false, array[]::text[]),
      ('platform_private.ledger_took(jsonb)', false, 'i', false, array[]::text[]),
      ('platform_private.payment_heard_late(' || v_page || ',text,bigint,timestamptz)',
        true, 'v', false, array[]::text[]),
      ('platform_private.level_arrivals(' || v_page || ',text,jsonb)', true, 'v', true,
        array[]::text[]),
      ('platform_private.level_refund(' || v_page || ',text,uuid,text,jsonb)', true, 'v', true,
        array[]::text[]),
      ('platform_private.level_reversal(' || v_page || ',text,uuid,text,timestamptz)',
        true, 'v', true, array[]::text[]),
      ('platform_private.level_dispute(' || v_page || ',text,uuid,jsonb)', true, 'v', true,
        array[]::text[]),
      ('platform_private.level_hold(' || v_page || ',text,jsonb)', true, 'v', true,
        array[]::text[]),
      ('platform_private.level_payment(uuid,timestamptz,jsonb)', true, 'v', true,
        array[]::text[]),
      ('platform_private.payment_page_answer(uuid)', true, 'v', false, array[]::text[]),
      ('public.start_payment_page(text,uuid,jsonb)', true, 'v', true, array['anon']),
      ('public.payment_page(text,uuid)', true, 'v', true, array['anon']),
      ('public.level_payment(text,uuid,timestamptz,jsonb)', true, 'v', true, array['anon']),
      ('platform.settle_payment_red_line(uuid,uuid,text)', true, 'v', true,
        array['authenticated'])
    ) as t(name, definer, volatility, waits, grantees)
  loop
    if to_regprocedure(v.name) is null or not exists (
      select from pg_proc p
      where p.oid = to_regprocedure(v.name)
        and p.prosecdef = v.definer
        and p.provolatile::text = v.volatility
        and p.proowner = (select r.oid from pg_roles r where r.rolname = current_user)
        and (select array_agg(c order by c) from unnest(p.proconfig) c)
          = case when v.waits then array['lock_timeout=6s', 'search_path=""']
            else array['search_path=""'] end
        and p.proacl is not null
        and coalesce((
          select array_agg(distinct a.grantee::regrole::text order by a.grantee::regrole::text)
          from aclexplode(p.proacl) a
          where a.grantee <> p.proowner), array[]::text[]) = v.grantees
    ) then
      raise exception '%: missing, not pinned, or executable by someone it should not be', v.name;
    end if;
  end loop;

  if has_schema_privilege('anon', 'platform', 'usage')
    or has_schema_privilege('anon', 'platform_private', 'usage')
  then
    raise exception 'anon has a right on platform or platform_private';
  end if;
end
$check$;
