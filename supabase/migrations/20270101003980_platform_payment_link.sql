-- The payment link (card-payments.md, part 6b): staff make a link for an order,
-- send it or show it as a QR code, and the customer pays on their own phone.
--
-- THE LINK is an address of ours with a random secret in it. It lives until it
-- has nothing more to ask for, at most 30 days, and ends at once when staff
-- withdraw it, when a new one is made for the order, or when the order is no
-- longer reserved (canceled, archived, a draft again): for good, also when it is
-- reserved again. What it asks for is worked out again with every look and press:
--   part 'open'             everything that is open at that moment;
--   part 'share', 'amount'  the amount fixed when it was made, less what was
--                           paid on the order since, never more than is open.
-- It never holds the deposit (order_money_core() keeps that out of "open").
--
-- A PAGE OPENED FROM IT IS CLOSED ONLY WHEN IT COULD TAKE TOO MUCH: more than
-- the link asks for now (money noted, a price lowered), or its link has ended.
-- When more is open than the page asks for, it stays, for the customer may be
-- paying on it at this moment: a right part payment, and the link then asks for
-- the rest (payment_link_page_fits()).
--
-- TRIES. Pay and opening an address are counted by take_try(), as a sign-in and
-- the rental agreement's link are; the numbers stand in payment_link_limits().
-- An internet address comes from our server as a keyed hash, never as it is.
--
--  1. platform_private.payment_links: one living link for each order.
--     platform_private.payment_link_pages: which pages of the provider were
--     opened from which link. A table of its own and no column of the page's
--     row: a press writes nothing on a page that is there already.
--  2. For staff, as the signed-in member: platform.payment_link() (a read),
--     platform.make_payment_link(), platform.withdraw_payment_link().
--  3. The doors for our server alone, with the payments secret:
--       public.payment_link_look(secret, link_secret, what, address)
--       public.payment_links_stale(secret, tenant, order, limit)
--  4. public.open_payment_page() is made again: it takes part 'link'. For the
--     parts it had, not a word of what it does is different. A link closes no
--     card page of a deposit that is open: it answers hold_page_open.
--  5. Two triggers end a link: payment_links_order_closed on platform.orders,
--     payment_links_paid on platform_private.payment_pages.
--
-- LOCKS (root CLAUDE.md, Lock order). Every writer of a link holds the order's
-- row: make_payment_link() and withdraw_payment_link() take it first, for no key
-- update, with nothing else in hand; the trigger on orders runs in an update of
-- that row; the trigger on pages runs in level_arrivals(), which holds it, and
-- the page's row. So: the order's row, the page's row, the link's row, and
-- nothing after a link's but the insert of its line in payment_link_pages, whose
-- keys take the page's and the link's rows for key share. make_payment_link()
-- takes no account's row: whether the shop has one is asked again by the press.
-- payment_links_stale() takes no lock. payment_link_look() takes its counters'
-- rows of platform_private.tries, the address's and then the link's, and a few
-- old ones skip locked: nothing else in hand, and nothing after them.
--
-- This migration's own locks: SHARE ROW EXCLUSIVE on orders, payment_pages,
-- payment_links and tenants for the triggers and the keys, waited for at most 3
-- seconds each.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

-- 0. Guard: written against the newest body, and its rights are kept ----------------------------
do $guard$
begin
  if (select md5(p.prosrc) from pg_proc p
      where p.oid = to_regprocedure('public.open_payment_page(text,uuid,uuid,jsonb)'))
    is distinct from 'd3cf9925514f0bf6448aa7ffa7a939aa'
  then
    raise exception 'payment-link: public.open_payment_page() is not the newest body';
  end if;
end;
$guard$;

create temporary table payment_link_before on commit drop as
select p.oid, p.prosecdef, p.provolatile, p.proowner, p.proacl::text as acl, p.proconfig
from pg_proc p
where p.oid = to_regprocedure('public.open_payment_page(text,uuid,uuid,jsonb)');

-- 1. The tables ---------------------------------------------------------------------------------
create table platform_private.payment_links (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references platform.tenants (id) on delete cascade,
  order_id uuid not null,
  -- Two random uuids, 244 random bits. Kept as it is: the shop's window shows
  -- the same link again.
  secret text not null default
      replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')
    constraint payment_links_secret_check check (secret ~ '^[0-9a-f]{64}$'),
  part text not null constraint payment_links_part_check check (part in ('open', 'share', 'amount')),
  share_bp integer constraint payment_links_share_check check (share_bp between 1 and 10000),
  -- What it asks for, fixed when it was made. With 'open' it is worked out.
  amount bigint constraint payment_links_amount_check check (amount > 0),
  currency text not null,
  -- What was paid on the order when the link was made: what came since is not
  -- asked for a second time.
  paid_before bigint not null,
  -- Who made it and who ended it: ids for a person to look up, no keys.
  made_by uuid,
  made_at timestamptz not null default clock_timestamp(),
  ends_at timestamptz not null,
  ended_at timestamptz,
  ended_why text constraint payment_links_why_check check (
    ended_why in ('paid', 'withdrawn', 'replaced', 'expired', 'order_closed')),
  ended_by uuid,
  constraint payment_links_secret_key unique (secret),
  constraint payment_links_parts_check check (
    (part = 'open') = (amount is null) and (part = 'share') = (share_bp is not null)),
  constraint payment_links_ended_check check ((ended_at is null) = (ended_why is null)),
  constraint payment_links_order_fkey foreign key (tenant_id, order_id)
    references platform.orders (tenant_id, id),
  constraint payment_links_currency_fkey foreign key (tenant_id, currency)
    references platform.tenants (id, currency) on delete cascade
);
create index payment_links_order_idx on platform_private.payment_links (tenant_id, order_id);
create unique index payment_links_one_living on platform_private.payment_links (order_id)
  where ended_at is null;
alter table platform_private.payment_links enable row level security;
revoke all on table platform_private.payment_links from public, anon, authenticated, service_role;

comment on table platform_private.payment_links is
  'An address of ours with a random secret: whoever has it sees the shop''s name, the amount and "Pay". Ended, never deleted.';

create table platform_private.payment_link_pages (
  page_id uuid not null references platform_private.payment_pages (id) on delete cascade,
  link_id uuid not null references platform_private.payment_links (id) on delete cascade,
  primary key (page_id, link_id)
);
create index payment_link_pages_link_idx on platform_private.payment_link_pages (link_id);
alter table platform_private.payment_link_pages enable row level security;
revoke all on table platform_private.payment_link_pages
  from public, anon, authenticated, service_role;

-- 2. What is true of a link now -----------------------------------------------------------------
create function platform_private.payment_link_lives(p platform_private.payment_links)
returns boolean
language sql
stable
set search_path = ''
as $function$
  select (p).ended_at is null and (p).ends_at > clock_timestamp();
$function$;
revoke all on function platform_private.payment_link_lives(platform_private.payment_links)
  from public, anon, authenticated, service_role;

create function platform_private.is_link_page(p_page_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (select from platform_private.payment_link_pages x where x.page_id = p_page_id);
$function$;
revoke all on function platform_private.is_link_page(uuid)
  from public, anon, authenticated, service_role;

-- How often a minute. The one place where these numbers stand.
create function platform_private.payment_link_limits()
returns jsonb
language sql
immutable
set search_path = ''
as $function$
  select jsonb_build_object(
    'pay_per_link', 10, 'pay_per_address', 30, 'open_per_address', 60);
$function$;
revoke all on function platform_private.payment_link_limits()
  from public, anon, authenticated, service_role;

-- What it asks for at this moment; 0: nothing. Only a booked order is paid by link.
create function platform_private.payment_link_amount(p platform_private.payment_links)
returns bigint
language sql
stable
security definer
set search_path = ''
as $function$
  select case
    when o.status <> 'booked' then 0
    when (p).part = 'open' then (m.money ->> 'open')::bigint
    else greatest(0, least((m.money ->> 'open')::bigint,
      (p).amount - greatest(0, (m.money ->> 'paid')::bigint - (p).paid_before)))
  end
  from platform.orders o
  cross join lateral (
    select platform_private.order_money_core(o.tenant_id, o.id) as money) m
  where o.id = (p).order_id and o.tenant_id = (p).tenant_id;
$function$;
revoke all on function platform_private.payment_link_amount(platform_private.payment_links)
  from public, anon, authenticated, service_role;

-- May this page stay open for this link? It asks for as much as the link does;
-- or for less and was opened from this very link: a part, and the rest later.
create function platform_private.payment_link_page_fits(
  p platform_private.payment_links,
  p_page platform_private.payment_pages
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select (p).order_id = (p_page).order_id and platform_private.payment_link_lives(p)
    and (p_page).kind = 'payment' and platform_private.is_link_page((p_page).id)
    and ((p_page).amount = m.asks
      or (p_page).amount < m.asks and exists (
        select from platform_private.payment_link_pages x
        where x.page_id = (p_page).id and x.link_id = (p).id))
  from (select platform_private.payment_link_amount(p) as asks) m;
$function$;
revoke all on function platform_private.payment_link_page_fits(
  platform_private.payment_links, platform_private.payment_pages)
  from public, anon, authenticated, service_role;

-- One word for the customer's page and for the shop's window alike.
--   paid      all it asked for was paid from it; or a page of it was paid after it had ended
--   checking  the bank is at it
--   nothing   nothing to pay
--   over      ask the shop for a new link
--   pay       it can be paid
create function platform_private.payment_link_state(p platform_private.payment_links)
returns text
language sql
stable
security definer
set search_path = ''
as $function$
  select case
    when (p).ended_why = 'paid' or exists (
      select from platform_private.payment_link_pages x
      join platform_private.payment_pages g on g.id = x.page_id
      where x.link_id = (p).id and g.paid_heard_at >= least((p).ended_at, (p).ends_at)) then 'paid'
    when exists (
      select from platform_private.payment_link_pages x
      join platform_private.payment_pages g on g.id = x.page_id
      where x.link_id = (p).id and g.state = 'processing') then 'checking'
    when (p).ended_why = 'order_closed' and exists (
      select from platform.orders o
      where o.id = (p).order_id and o.status in ('canceled', 'archived')) then 'nothing'
    when not platform_private.payment_link_lives(p) then 'over'
    when not exists (
      select from platform_private.payment_accounts a
      where a.tenant_id = (p).tenant_id and a.ended_at is null) then 'over'
    when platform_private.payment_link_amount(p) < 1 then 'nothing'
    else 'pay'
  end;
$function$;
revoke all on function platform_private.payment_link_state(platform_private.payment_links)
  from public, anon, authenticated, service_role;

-- 3. For staff ----------------------------------------------------------------------------------
create function platform_private.payment_link_shown(p platform_private.payment_links)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  select jsonb_build_object(
    'id', (p).id, 'secret', (p).secret, 'part', (p).part, 'share_bp', (p).share_bp,
    'state', platform_private.payment_link_state(p),
    'amount', platform_private.payment_link_amount(p), 'ends_at', (p).ends_at,
    -- A page of the provider's that was opened from it is open, and nobody is
    -- paying there as far as we know: withdrawn, it can be closed for a Keep.
    'page_open', exists (
      select from platform_private.payment_link_pages x
      join platform_private.payment_pages g on g.id = x.page_id
      where x.link_id = (p).id
        and (g.state = 'awaiting_customer' or platform_private.payment_page_is_lost(g))));
$function$;
revoke all on function platform_private.payment_link_shown(platform_private.payment_links)
  from public, anon, authenticated, service_role;

-- What the order page and the window show: the living link, or the one named.
create function platform.payment_link(p_tenant_id uuid, p_order_id uuid, p_link_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_order record;
  v_money jsonb;
begin
  if platform_private.reads_orders(platform_private.read_role(p_tenant_id)) is not true then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  select o.status, o.currency into v_order from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  v_money := platform_private.order_money_core(p_tenant_id, p_order_id);
  return jsonb_build_object('ok', true,
    'available', v_order.status = 'booked' and exists (
      select from platform_private.payment_accounts a
      where a.tenant_id = p_tenant_id and a.ended_at is null),
    'currency', v_order.currency,
    'open', v_money -> 'open',
    'paid', v_money -> 'paid',
    'total', (
      select coalesce(sum(m.total), 0)
      from platform_private.order_charge_money(p_tenant_id, p_order_id) m
      where m.status <> 'void'),
    'link', (
      select platform_private.payment_link_shown(l) from platform_private.payment_links l
      where l.tenant_id = p_tenant_id and l.order_id = p_order_id
        and case when p_link_id is null then platform_private.payment_link_lives(l)
          else l.id = p_link_id end));
end;
$function$;
revoke all on function platform.payment_link(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.payment_link(uuid, uuid, uuid) to authenticated;

-- { order_id, part, share_bp? , amount? }. The same wish gets the link there is;
-- another one ends it.
create function platform.make_payment_link(p_tenant_id uuid, p_request jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_part text := p_request ->> 'part';
  v_order_id uuid;
  v_share bigint;
  v_wanted bigint;
  v_order record;
  v_money jsonb;
  v_open bigint;
  v_unit numeric;
  v_amount bigint;
  v_link platform_private.payment_links%rowtype;
begin
  if platform_private.ledger_caller(p_tenant_id) is distinct from 'staff' then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  begin
    v_order_id := platform_private.json_uuid(p_request, 'order_id', 'invalid_request');
    v_share := platform_private.json_whole(p_request, 'share_bp', 'invalid_request');
    v_wanted := platform_private.json_whole(p_request, 'amount', 'invalid_request');
  exception when invalid_parameter_value then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end;
  if v_order_id is null
    or (p_request - 'order_id' - 'part' - 'share_bp' - 'amount') <> '{}'::jsonb
    or (v_part in ('open', 'share', 'amount')) is not true
    or (v_share is not null) <> (v_part = 'share')
    or (v_wanted is not null) <> (v_part = 'amount')
    or v_share not between 1 and 10000
    or v_wanted < 1
  then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;

  select o.status, o.currency into v_order
  from platform.orders o
  where o.id = v_order_id and o.tenant_id = p_tenant_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_order.status in ('canceled', 'archived') then
    return jsonb_build_object('ok', false, 'reason', 'order_closed');
  end if;
  if v_order.status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'reserve_first');
  end if;
  if not exists (
    select from platform_private.payment_accounts a
    where a.tenant_id = p_tenant_id and a.ended_at is null)
  then
    return jsonb_build_object('ok', false, 'reason', 'no_account');
  end if;

  v_money := platform_private.order_money_core(p_tenant_id, v_order_id);
  v_open := (v_money ->> 'open')::bigint;
  if v_part = 'share' then
    -- As open_payment_page() works a share out: of everything on the order, in
    -- whole units of its currency, less what is paid.
    v_unit := 10::numeric ^ platform_private.currency_exponent(v_order.currency);
    v_amount := least(v_open, (round((
        select coalesce(sum(m.total), 0)
        from platform_private.order_charge_money(p_tenant_id, v_order_id) m
        where m.status <> 'void') * v_share / 10000 / v_unit) * v_unit)::bigint
      - (v_money ->> 'paid')::bigint);
  else
    v_amount := coalesce(v_wanted, v_open);
  end if;
  if v_open < 1 or v_amount < 1 then
    return jsonb_build_object('ok', false, 'reason', 'nothing_to_pay');
  end if;
  if v_amount > v_open then
    return jsonb_build_object('ok', false, 'reason', 'overpayment', 'open', v_open);
  end if;

  select * into v_link from platform_private.payment_links l
  where l.order_id = v_order_id and l.ended_at is null;
  if found then
    if platform_private.payment_link_lives(v_link)
      and v_link.part = v_part and v_link.share_bp is not distinct from v_share::integer
      and platform_private.payment_link_amount(v_link) = v_amount
    then
      return jsonb_build_object('ok', true,
        'link', platform_private.payment_link_shown(v_link));
    end if;
    update platform_private.payment_links l
    set ended_at = clock_timestamp(),
      ended_why = case when platform_private.payment_link_lives(l) then 'replaced' else 'expired' end,
      ended_by = case when platform_private.payment_link_lives(l) then platform_private.app_uid() end
    where l.id = v_link.id;
  end if;

  insert into platform_private.payment_links (
    tenant_id, order_id, part, share_bp, amount, currency, paid_before, made_by, ends_at)
  values (p_tenant_id, v_order_id, v_part, v_share, case when v_part <> 'open' then v_amount end,
    v_order.currency, (v_money ->> 'paid')::bigint, platform_private.app_uid(),
    clock_timestamp() + interval '30 days')
  returning * into v_link;
  return jsonb_build_object('ok', true, 'link', platform_private.payment_link_shown(v_link));
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;
revoke all on function platform.make_payment_link(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.make_payment_link(uuid, jsonb) to authenticated;

-- Withdrawn twice, or over already: done, and the answer says how it stands.
create function platform.withdraw_payment_link(p_tenant_id uuid, p_link_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_order_id uuid;
  v_link platform_private.payment_links%rowtype;
begin
  if platform_private.ledger_caller(p_tenant_id) is distinct from 'staff' then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  -- A link never changes its order.
  select l.order_id into v_order_id from platform_private.payment_links l
  where l.id = p_link_id and l.tenant_id = p_tenant_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  perform from platform.orders o
  where o.id = v_order_id and o.tenant_id = p_tenant_id
  for no key update;
  update platform_private.payment_links l
  set ended_at = clock_timestamp(),
    ended_why = case when platform_private.payment_link_lives(l) then 'withdrawn' else 'expired' end,
    ended_by = case when platform_private.payment_link_lives(l) then platform_private.app_uid() end
  where l.id = p_link_id and l.ended_at is null;
  select * into v_link from platform_private.payment_links l where l.id = p_link_id;
  return jsonb_build_object('ok', true, 'order_id', v_order_id,
    'link', platform_private.payment_link_shown(v_link));
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;
revoke all on function platform.withdraw_payment_link(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.withdraw_payment_link(uuid, uuid) to authenticated;

-- 4. What ends a link by itself -----------------------------------------------------------------
create function platform_private.end_links_of_closed_order()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  update platform_private.payment_links l
  set ended_at = clock_timestamp(), ended_why = 'order_closed'
  where l.order_id = new.id and l.ended_at is null;
  return null;
end;
$function$;
revoke all on function platform_private.end_links_of_closed_order()
  from public, anon, authenticated, service_role;

create trigger payment_links_order_closed
  after update of status on platform.orders
  for each row
  when (old.status = 'booked' and new.status is distinct from old.status)
  execute function platform_private.end_links_of_closed_order();

create function platform_private.end_paid_links()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  -- The money is in the ledger already (level_arrivals()), so what the link
  -- asks for now is the rest; with a rest it lives on.
  update platform_private.payment_links l
  set ended_at = clock_timestamp(), ended_why = 'paid'
  where l.ended_at is null
    and platform_private.payment_link_amount(l) < 1
    and l.id in (
      select x.link_id from platform_private.payment_link_pages x where x.page_id = new.id);
  return null;
end;
$function$;
revoke all on function platform_private.end_paid_links()
  from public, anon, authenticated, service_role;

create trigger payment_links_paid
  after update of paid_ref on platform_private.payment_pages
  for each row
  when (old.paid_ref is null and new.paid_ref is not null)
  execute function platform_private.end_paid_links();

-- 5. The doors for our server --------------------------------------------------------------------
-- What whoever holds the link may see (shop, state, amount, currency), and the
-- ids our server needs for it, which it never passes on. p_what, and p_address,
-- a keyed hash of the internet address that asks:
--   open   somebody opens the link    counted by the address
--   pay    somebody presses Pay       counted by the address and by the link
--   again  our own next look for the same visit, or the shop's: p_address null
-- Over a limit: { ok: false, reason: wait }, whatever link it is.
create function public.payment_link_look(
  p_secret text,
  p_link_secret text,
  p_what text,
  p_address text
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_limits jsonb := platform_private.payment_link_limits();
  v_link platform_private.payment_links%rowtype;
  v_state text;
  v_wait constant jsonb := jsonb_build_object('ok', false, 'reason', 'wait');
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_payments_secret(p_secret);
  if (p_what in ('open', 'pay') and p_address ~ '^[0-9a-f]{64}$'
      or p_what = 'again' and p_address is null) is not true
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if p_what <> 'again' and not platform_private.take_try(
    'payment link ' || p_what || ' ' || p_address,
    (v_limits ->> (p_what || '_per_address'))::integer, 60)
  then
    return v_wait;
  end if;
  select * into v_link from platform_private.payment_links l where l.secret = p_link_secret;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if p_what = 'pay' and not platform_private.take_try('payment link ' || v_link.id,
    (v_limits ->> 'pay_per_link')::integer, 60)
  then
    return v_wait;
  end if;
  -- After its own counters: it skips what others hold, and waits for nobody.
  if p_what <> 'again' then
    perform platform_private.clear_old_tries();
  end if;
  v_state := platform_private.payment_link_state(v_link);
  return jsonb_build_object('ok', true,
    'link_id', v_link.id, 'tenant_id', v_link.tenant_id, 'order_id', v_link.order_id,
    'state', v_state,
    'shop', (select t.name from platform.tenants t where t.id = v_link.tenant_id),
    -- What a press would take now: an open page of it asks for a part.
    'amount', case when v_state = 'pay' then coalesce((
        select min(g.amount) from platform_private.payment_link_pages x
        join platform_private.payment_pages g on g.id = x.page_id
        where x.link_id = v_link.id and g.closes_at > clock_timestamp()
          and (g.state = 'awaiting_customer' or platform_private.payment_page_is_lost(g))
          and platform_private.payment_link_page_fits(v_link, g)),
      platform_private.payment_link_amount(v_link)) end,
    'part_paid', v_state = 'pay' and exists (
      select from platform_private.payment_link_pages x
      join platform_private.payment_pages g on g.id = x.page_id
      where x.link_id = v_link.id and g.paid_ref is not null),
    'currency', case when v_state <> 'over' then v_link.currency end,
    'pages', coalesce((
      select jsonb_agg(g.id order by g.created_at, g.id)
      from platform_private.payment_link_pages x
      join platform_private.payment_pages g on g.id = x.page_id
      where x.link_id = v_link.id
        and (g.state in ('awaiting_customer', 'processing')
          or platform_private.payment_page_is_lost(g))), '[]'::jsonb));
end;
$function$;
revoke all on function public.payment_link_look(text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.payment_link_look(text, text, text, text) to anon;

-- Pages opened from a link on which somebody could still pay more than a living
-- link asks for: for one order, or of every shop. One whose time is over is
-- closed by itself. In no order, so that one that can't be closed holds up no other.
create function public.payment_links_stale(
  p_secret text,
  p_tenant_id uuid default null,
  p_order_id uuid default null,
  p_limit integer default 20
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
  return jsonb_build_object('ok', true, 'pages', coalesce((
    select jsonb_agg(s.id) from (
      select g.id from platform_private.payment_pages g
      where (p_order_id is null or g.order_id = p_order_id and g.tenant_id = p_tenant_id)
        and (g.state = 'awaiting_customer' or platform_private.payment_page_is_lost(g))
        and g.closes_at > clock_timestamp()
        and platform_private.is_link_page(g.id)
        and not exists (
          select from platform_private.payment_links l
          where l.order_id = g.order_id and platform_private.payment_link_page_fits(l, g))
      order by random()
      limit least(greatest(coalesce(p_limit, 20), 1), 100)) s), '[]'::jsonb));
end;
$function$;
revoke all on function public.payment_links_stale(text, uuid, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.payment_links_stale(text, uuid, uuid, integer) to anon;

-- 6. Opening a page, now for a link too ----------------------------------------------------------
create or replace function public.open_payment_page(
  p_secret text,
  p_tenant_id uuid,
  p_order_id uuid,
  p_ask jsonb
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_kind text := p_ask ->> 'kind';
  v_part text := p_ask ->> 'part';
  v_sent jsonb := p_ask -> 'sent';
  v_share bigint;
  -- One whole baht, yen or euro in minor units.
  v_unit numeric;
  v_order record;
  v_account_id uuid;
  v_money jsonb;
  v_amount bigint;
  -- Of the page that is open: its id, its kind, and whether it does for this ask.
  v_live record;
  v_closes timestamptz;
  v_started jsonb;
  -- A payment link's page: its amount is the link's, worked out anew.
  v_link platform_private.payment_links%rowtype;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_payments_secret(p_secret);

  if p_ask is null or jsonb_typeof(p_ask) <> 'object'
    or (p_ask - 'kind' - 'part' - 'share_bp' - 'link_id' - 'sent') <> '{}'::jsonb
    or (v_kind = 'payment' and v_part in ('open', 'share', 'link')
      or v_kind = 'hold' and v_part = 'deposit') is not true
    or (p_ask ? 'share_bp') <> (v_part = 'share')
    or (p_ask ? 'link_id') <> (v_part = 'link')
    or jsonb_typeof(v_sent) is distinct from 'object'
    or (v_sent - 'methods' - 'title' - 'return_to' - 'back_to' - 'locale') <> '{}'::jsonb
    or not v_sent ?& array['methods', 'title', 'return_to', 'back_to', 'locale']
    or length(v_sent::text) > 8000
  then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;
  if v_part = 'share' then
    begin
      v_share := platform_private.json_whole(p_ask, 'share_bp', 'invalid_request');
    exception when invalid_parameter_value then
      v_share := null;
    end;
    if v_share is null or v_share not between 1 and 10000 then
      return jsonb_build_object('ok', false, 'reason', 'bad_input');
    end if;
  end if;
  if v_part = 'link' then
    begin
      v_link.id := platform_private.json_uuid(p_ask, 'link_id', 'invalid_request');
    exception when invalid_parameter_value then
      v_link.id := null;
    end;
    if v_link.id is null then
      return jsonb_build_object('ok', false, 'reason', 'bad_input');
    end if;
  end if;

  select o.status, o.currency, o.hold_expires_at into v_order
  from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_order.status in ('canceled', 'archived') then
    return jsonb_build_object('ok', false, 'reason', 'order_closed');
  end if;
  if v_part = 'link' then
    -- Read under the order's row, which whoever ends a link holds too.
    select * into v_link from platform_private.payment_links l
    where l.id = v_link.id and l.tenant_id = p_tenant_id and l.order_id = p_order_id;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'not_found');
    end if;
    if not platform_private.payment_link_lives(v_link) then
      return jsonb_build_object('ok', false, 'reason', 'link_over');
    end if;
  end if;
  -- For share: it is not ended while a page is being opened there.
  select a.id into v_account_id from platform_private.payment_accounts a
  where a.tenant_id = p_tenant_id and a.ended_at is null
  for share;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'no_account');
  end if;
  -- Card hold: a Keep without an answer may have taken the same money. No new
  -- one can come while the order's row is held.
  if v_kind = 'payment' and exists (
    select 1 from platform_private.hold_steps s
    where s.tenant_id = p_tenant_id and s.order_id = p_order_id
      and s.what = 'keep' and s.ended_at is null)
  then
    return jsonb_build_object('ok', false, 'reason', 'keep_open');
  end if;

  v_money := platform_private.order_money_core(p_tenant_id, p_order_id);
  v_unit := 10::numeric ^ platform_private.currency_exponent(v_order.currency);
  v_amount := case v_part
    when 'open' then (v_money ->> 'open')::bigint
    when 'deposit' then (v_money ->> 'deposit_due')::bigint
    when 'link' then platform_private.payment_link_amount(v_link)
    else least((v_money ->> 'open')::bigint, (round((
        select coalesce(sum(m.total), 0)
        from platform_private.order_charge_money(p_tenant_id, p_order_id) m
        where m.status <> 'void') * v_share / 10000 / v_unit) * v_unit)::bigint
      - (v_money ->> 'paid')::bigint)
  end;

  -- A link never closes the card page of a deposit: the customer may be typing
  -- there, at the counter.
  if v_part = 'link' and v_amount > 0 and exists (
    select from platform_private.payment_pages g
    where g.tenant_id = p_tenant_id and g.order_id = p_order_id and g.kind = 'hold'
      and (g.state in ('awaiting_customer', 'processing')
        or platform_private.payment_page_is_lost(g)))
  then
    return jsonb_build_object('ok', false, 'reason', 'hold_page_open');
  end if;

  -- The order's row is held, so no other call opens a page meanwhile. One that
  -- asks for something else comes first. For a link so does a page that was not
  -- opened from one: it has the order's number on it. One of its own that asks
  -- for less stays (payment_link_page_fits()).
  select g.id, g.kind, f.fits into v_live
  from platform_private.payment_pages g
  cross join lateral (
    select g.account_id = v_account_id and case when v_part = 'link'
      then platform_private.payment_link_page_fits(v_link, g)
      else g.kind = v_kind and g.amount = v_amount end as fits) f
  where g.tenant_id = p_tenant_id and g.order_id = p_order_id
    and (g.state in ('awaiting_customer', 'processing')
      or platform_private.payment_page_is_lost(g))
  order by f.fits, g.created_at, g.id
  limit 1;

  if v_live.id is not null and v_live.fits then
    if v_part = 'link' then
      insert into platform_private.payment_link_pages (page_id, link_id)
      values (v_live.id, v_link.id) on conflict do nothing;
    end if;
    return jsonb_build_object('ok', true, 'step', 'use',
      'page', public.payment_look(p_secret, v_live.id));
  end if;

  v_closes := clock_timestamp() + interval '31 minutes';
  if coalesce(v_amount, 0) < 1 then
    -- Nothing is owed any more, and a page still asks for it: close that.
    -- A link that asks for nothing closes only a page that came from a link.
    if v_live.id is null or v_live.kind <> v_kind
      or (v_part = 'link' and not platform_private.is_link_page(v_live.id))
    then
      return jsonb_build_object('ok', false, 'reason', 'nothing_to_pay');
    end if;
  elsif v_order.status = 'new'
    and v_order.hold_expires_at < v_closes + interval '10 minutes'
  then
    return jsonb_build_object('ok', false, 'reason', 'hold_too_short');
  end if;
  if v_live.id is not null then
    return jsonb_build_object('ok', true, 'step', 'close',
      'page', public.payment_look(p_secret, v_live.id));
  end if;

  v_started := public.start_payment_page(p_secret, p_tenant_id, jsonb_build_object(
    'order_id', p_order_id, 'kind', v_kind, 'amount', v_amount, 'currency', v_order.currency,
    'closes_at', to_char(v_closes at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')));
  if not (v_started ->> 'ok')::boolean then
    return v_started;
  end if;
  update platform_private.payment_pages g set sent = v_sent
  where g.id = (v_started ->> 'page_id')::uuid;
  if v_part = 'link' then
    insert into platform_private.payment_link_pages (page_id, link_id)
    values ((v_started ->> 'page_id')::uuid, v_link.id);
  end if;
  return jsonb_build_object('ok', true, 'step', 'new',
    'page', public.payment_look(p_secret, (v_started ->> 'page_id')::uuid));
end;
$function$;

-- 7. End check ----------------------------------------------------------------------------------
do $check$
declare
  v record;
begin
  if exists (
      select from payment_link_before b
      left join pg_proc p on p.oid = b.oid
      where (p.prosecdef, p.provolatile, p.proowner, p.proacl::text, p.proconfig)
        is distinct from (b.prosecdef, b.provolatile, b.proowner, b.acl, b.proconfig))
    or (select count(*) from payment_link_before) <> 1
    or (select count(*) from pg_proc p where p.pronamespace = 'public'::regnamespace
      and p.proname = 'open_payment_page') <> 1
  then
    raise exception 'payment-link: open_payment_page() is gone, doubled, or has other rights or settings';
  end if;
  for v in select unnest(array['payment_links', 'payment_link_pages']) as name loop
    if exists (
      select from pg_class c
      where c.oid = ('platform_private.' || v.name)::regclass
        and (not c.relrowsecurity or exists (
          select from aclexplode(c.relacl) a where a.grantee <> c.relowner)))
      or exists (
        select from pg_policy p where p.polrelid = ('platform_private.' || v.name)::regclass)
    then
      raise exception 'payment-link: platform_private.% can be read by someone it should not be', v.name;
    end if;
  end loop;
  for v in
    select * from (values
      ('platform_private.payment_link_lives(platform_private.payment_links)', false, 's', false,
        array[]::text[]),
      ('platform_private.is_link_page(uuid)', true, 's', false, array[]::text[]),
      ('platform_private.payment_link_limits()', false, 'i', false, array[]::text[]),
      ('platform_private.payment_link_amount(platform_private.payment_links)', true, 's', false,
        array[]::text[]),
      ('platform_private.payment_link_page_fits(platform_private.payment_links,'
        || 'platform_private.payment_pages)', true, 's', false, array[]::text[]),
      ('platform_private.payment_link_state(platform_private.payment_links)', true, 's', false,
        array[]::text[]),
      ('platform_private.payment_link_shown(platform_private.payment_links)', true, 's', false,
        array[]::text[]),
      ('platform.payment_link(uuid,uuid,uuid)', true, 's', false, array['authenticated']),
      ('platform.make_payment_link(uuid,jsonb)', true, 'v', true, array['authenticated']),
      ('platform.withdraw_payment_link(uuid,uuid)', true, 'v', true, array['authenticated']),
      ('platform_private.end_links_of_closed_order()', true, 'v', false, array[]::text[]),
      ('platform_private.end_paid_links()', true, 'v', false, array[]::text[]),
      ('public.payment_link_look(text,text,text,text)', true, 'v', true, array['anon']),
      ('public.payment_links_stale(text,uuid,uuid,integer)', true, 'v', true, array['anon']),
      ('public.open_payment_page(text,uuid,uuid,jsonb)', true, 'v', true, array['anon'])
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
end
$check$;
