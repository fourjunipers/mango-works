-- The payment engine's side of the database (card-payments.md, part 3;
-- payments-books.md section 1): what our server needs to open a page once,
-- to look at it again, and to find what no message told us of.
--
--  1. platform_private.payment_pages gets what was sent to the provider with a
--     page (the same key must be sent the same again) and when it was looked
--     at; platform_private.payment_accounts how far its changes are heard.
--  2. The doors in schema public, for our server alone, with the payments
--     secret, as 20270101003800's:
--       public.open_payment_page(secret, tenant, order, ask)
--       public.payment_look(secret, page)
--       public.payment_looked(secret, page, asked_at, never_opened)
--       public.payment_pages_to_look_at(secret, limit)
--       public.payment_accounts_to_ask(secret)
--       public.payment_changes_heard(secret, account, refs, then, until)
--       public.payment_not_understood(secret, page, asked_at, provider, account, ref)
--       public.payment_open_pages(secret, tenant, order)
--  3. platform.order_payment_pages(): what the order page shows.
--  4. Two triggers: a shop's account is not ended or changed while something is
--     open there (payment_accounts_in_use), and money noted at the counter and
--     a page that both paid are a red line (payment_pages_counter_paid_too).
--
-- No function that was there before is created again, and no function of the
-- ledger is changed: the ledger is written by level_payment() alone.
--
-- LOCKS (root CLAUDE.md, Lock order). open_payment_page() takes the order's
-- row, for no key update, and under it calls start_payment_page(), which takes
-- the same row again and inserts the page's. So two calls for one order take
-- turns, and the second finds the first one's page. payment_looked() takes the
-- one page's row. payment_pages_to_look_at() takes page rows skip locked and
-- never waits. payment_changes_heard() takes the account's page rows in id
-- order, then the account's row. payment_not_understood() takes the order's
-- row for key share, as its red line's key does, then the page's. Whoever holds a page's row waits for no other
-- page's. payment_accounts_to_ask() takes account rows skip locked, with nothing
-- else in hand, and never waits. None of them takes an order's row after a page's.
-- open_payment_page() takes the account's row for share after the order's and
-- before it inserts the page's: so an account is ended before a page is opened
-- there or not at all, and whoever ends one holds that row and waits for no
-- other. payment_open_pages() and the two triggers take no lock of their own
-- (the red line's keys, under the order's row, apart).
--
-- This migration's own locks: ACCESS EXCLUSIVE on the two tables for the new
-- columns (no default, so nothing is rewritten) and on the red lines for their
-- list of codes (read once), waited for at most 3 seconds each.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

-- 1. The columns --------------------------------------------------------------------------------
alter table platform_private.payment_pages
  -- { methods, title, return_to, back_to, locale }: with the row's id, kind,
  -- amount and closes_at all that was sent to the provider.
  add column sent jsonb constraint payment_pages_sent_check check (
    jsonb_typeof(sent) = 'object' and length(sent::text) <= 8000),
  -- The provider said for certain that it has no such page.
  add column never_opened_at timestamptz,
  -- A change was heard of: look again.
  add column moved_at timestamptz,
  -- Asked for at this moment and nothing written, because it isn't ours.
  add column looked_at timestamptz,
  -- Asked for at this moment, and the answer couldn't be read.
  add column not_understood_at timestamptz,
  -- When the timer last took it up.
  add column tried_at timestamptz;

comment on column platform_private.payment_pages.sent is
  'What was sent to the provider beside the row''s own amount and time: sent the same again under the same key. Holds no personal detail and no secret.';

alter table platform_private.payment_accounts
  -- When a timer asks the account next what changed there; null: at once.
  add column changes_next_at timestamptz,
  -- Since when its changes can't be heard to the end.
  add column changes_stuck_at timestamptz,
  -- The provider's own time up to which its changes were heard.
  add column changes_until timestamptz,
  -- That time, when it was further back than a provider remembers and somebody
  -- was told: one error mail for each gap.
  add column changes_gap_from timestamptz;

-- One more thing for a person to look at: the provider answered, and its answer
-- can't be read. Nothing was written.
alter table platform.payment_red_lines
  drop constraint payment_red_lines_what_check;
alter table platform.payment_red_lines
  add constraint payment_red_lines_what_check check (what in (
    'wrong_account', 'wrong_reference', 'wrong_site', 'wrong_kind', 'wrong_currency',
    'wrong_amount', 'second_page', 'paid_twice', 'paid_too_late', 'heard_too_late',
    'order_canceled', 'heard_after_a_day', 'refund_failed', 'chargeback', 'chargeback_lost',
    'refund_not_written', 'chargeback_not_written', 'return_not_written', 'hold_not_written',
    'hold_missing', 'not_understood'));

-- 2. Reading ------------------------------------------------------------------------------------
-- Opened, as far as we know, and its answer never came: within a day the same
-- key opens the same page. After that a key may be forgotten: never blindly.
create function platform_private.payment_page_is_lost(p platform_private.payment_pages)
returns boolean
language sql
stable
set search_path = ''
as $function$
  select (p).state is null and (p).never_opened_at is null
    and (p).created_at > clock_timestamp() - interval '1 day';
$function$;

revoke all on function platform_private.payment_page_is_lost(platform_private.payment_pages)
  from public, anon, authenticated, service_role;

-- The last answer about it couldn't be read, and none since could.
create function platform_private.payment_page_is_unread(p platform_private.payment_pages)
returns boolean
language sql
stable
set search_path = ''
as $function$
  select coalesce((p).not_understood_at
    > greatest((p).asked_at, (p).looked_at, '-infinity'::timestamptz), false);
$function$;

revoke all on function platform_private.payment_page_is_unread(platform_private.payment_pages)
  from public, anon, authenticated, service_role;

-- payment_page()'s answer with what was sent, and whether it may be sent
-- again. asked_at is this moment: take it BEFORE asking the provider.
create function public.payment_look(p_secret text, p_page_id uuid)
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
  return coalesce((
    select platform_private.payment_page_answer(g.id) || jsonb_build_object(
      'sent', g.sent, 'lost', g.sent is not null and platform_private.payment_page_is_lost(g))
    from platform_private.payment_pages g
    where g.id = p_page_id), jsonb_build_object('ok', false, 'reason', 'not_found'));
end;
$function$;

revoke all on function public.payment_look(text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.payment_look(text, uuid) to anon;

-- 3. Open a page, once --------------------------------------------------------------------------
-- p_ask: { kind: payment|hold, part, share_bp?, sent }. How much is worked out
-- here, under the order's row, from the ledger's own figures:
--   part 'open'     payment: everything still open on the order;
--   part 'share'    payment: share_bp (1 to 10000) of everything on the order,
--                   with delivery, cover and extras, without the deposit,
--                   rounded to whole units of the currency (half a unit up),
--                   less what is paid already, never more than is open;
--   part 'deposit'  hold: the deposit asked for, less what is held or charged.
--
-- OPEN, FOR THE JOIN with deposit-4 (20270101003745): 'deposit' must then read
-- the deposit rule's own number, deposit_due of order_money_core(). As it is
-- worked out here, a hold that the bank let go after 7 days is asked for again.
--
-- Answers { ok, step, page } with page as payment_look()'s:
--   'new'    our row is written: now open it at the provider;
--   'use'    the same page is there already: ask how it stands;
--   'close'  another amount or kind is open: close that one, then ask again;
-- or { ok: false, reason }: start_payment_page()'s, and nothing_to_pay.
--
-- hold_too_short comes before 'close': a page that works is not closed when no
-- other can be opened.
create function public.open_payment_page(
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
  v_live platform_private.payment_pages%rowtype;
  v_closes timestamptz;
  v_started jsonb;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_payments_secret(p_secret);

  if p_ask is null or jsonb_typeof(p_ask) <> 'object'
    or (p_ask - 'kind' - 'part' - 'share_bp' - 'sent') <> '{}'::jsonb
    or (v_kind = 'payment' and v_part in ('open', 'share')
      or v_kind = 'hold' and v_part = 'deposit') is not true
    or (p_ask ? 'share_bp') <> (v_part = 'share')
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
  -- For share: it is not ended while a page is being opened there.
  select a.id into v_account_id from platform_private.payment_accounts a
  where a.tenant_id = p_tenant_id and a.ended_at is null
  for share;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'no_account');
  end if;

  v_money := platform_private.order_money_core(p_tenant_id, p_order_id);
  v_unit := 10::numeric ^ platform_private.currency_exponent(v_order.currency);
  v_amount := case v_part
    when 'open' then (v_money ->> 'open')::bigint
    -- At the join: (v_money ->> 'deposit_due')::bigint (see above).
    when 'deposit' then coalesce((v_money ->> 'deposit_required')::bigint, 0)
      - (v_money ->> 'deposit_held')::bigint - (v_money ->> 'holds_open')::bigint
    else least((v_money ->> 'open')::bigint, (round((
        select coalesce(sum(m.total), 0)
        from platform_private.order_charge_money(p_tenant_id, p_order_id) m
        where m.status <> 'void') * v_share / 10000 / v_unit) * v_unit)::bigint
      - (v_money ->> 'paid')::bigint)
  end;

  -- The order's row is held, so no other call opens a page meanwhile. One that
  -- asks for something else comes first.
  select g.* into v_live from platform_private.payment_pages g
  where g.tenant_id = p_tenant_id and g.order_id = p_order_id
    and (g.state in ('awaiting_customer', 'processing')
      or platform_private.payment_page_is_lost(g))
  order by (g.kind = v_kind and g.amount = v_amount and g.account_id = v_account_id),
    g.created_at, g.id
  limit 1;

  if v_live.id is not null and v_live.kind = v_kind and v_live.amount = v_amount
    and v_live.account_id = v_account_id
  then
    return jsonb_build_object('ok', true, 'step', 'use',
      'page', public.payment_look(p_secret, v_live.id));
  end if;

  v_closes := clock_timestamp() + interval '31 minutes';
  if coalesce(v_amount, 0) < 1 then
    -- Nothing is owed any more, and a page still asks for it: close that.
    if v_live.id is null or v_live.kind <> v_kind then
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
  return jsonb_build_object('ok', true, 'step', 'new',
    'page', public.payment_look(p_secret, (v_started ->> 'page_id')::uuid));
end;
$function$;

revoke all on function public.open_payment_page(text, uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.open_payment_page(text, uuid, uuid, jsonb) to anon;

-- The pages of an order a customer can still pay on, or whose answer was lost:
-- as payment_look() gives each, for our server to close. A hold that is held is
-- not one of them. { ok, pages }; an order that isn't the shop's has none.
create function public.payment_open_pages(p_secret text, p_tenant_id uuid, p_order_id uuid)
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
    select jsonb_agg(public.payment_look(p_secret, g.id) order by g.created_at, g.id)
    from platform_private.payment_pages g
    where g.tenant_id = p_tenant_id and g.order_id = p_order_id
      and (g.state in ('awaiting_customer', 'processing')
        or platform_private.payment_page_is_lost(g))), '[]'::jsonb));
end;
$function$;

revoke all on function public.payment_open_pages(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.payment_open_pages(text, uuid, uuid) to anon;

-- The shop's account stays while a page is open there or an amount is held on a
-- card: another account can't close the one or take the other. Whoever writes:
-- set_payment_account() too, which ends the account in use. (A delete is refused
-- by the pages' own key.) The account's row is held here, and open_payment_
-- page() takes it before it opens one.
create function platform_private.payment_account_in_use()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
  v_open bigint;
  v_held bigint;
begin
  select count(*) filter (where g.state is distinct from 'held'),
    count(*) filter (where g.state = 'held')
  into v_open, v_held
  from platform_private.payment_pages g
  where g.account_id = old.id
    and (g.state in ('awaiting_customer', 'processing', 'held')
      or platform_private.payment_page_is_lost(g));
  if v_open + v_held > 0 then
    raise exception 'payment_account_in_use' using errcode = '55006',
      detail = format('Pages still open: %s. Holds on a card: %s.', v_open, v_held),
      hint = 'Close the pages and let the holds go or take them, then try again.';
  end if;
  return new;
end;
$function$;

revoke all on function platform_private.payment_account_in_use()
  from public, anon, authenticated, service_role;

create trigger payment_accounts_in_use
  before update on platform_private.payment_accounts
  for each row
  when ((old.ended_at is null and new.ended_at is not null)
    or (old.tenant_id, old.provider, old.account, old.live)
      is distinct from (new.tenant_id, new.provider, new.account, new.live))
  execute function platform_private.payment_account_in_use();

-- PAID TWICE, AT THE COUNTER AND ONLINE. A page asks for what was open when it
-- was opened. Money noted at the counter since then may have paid the same. It
-- is asked once, when the page's first money is written (level_arrivals(), under
-- the order's row), and is a red line
--   - when that money doesn't all fit into the order any more: for so much of it
--     as the counter took meanwhile;
--   - when the counter took just as much, though more is still open (a share).
-- What was given back at the counter by then doesn't count. Between two pages it
-- is level_arrivals()'s own line, and the same one when both are true.
create function platform_private.payment_counter_paid_too()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
  v_amount bigint;
  v_free bigint;
  v_counter bigint;
  v_same boolean;
  v_twice bigint;
begin
  select m.amount, greatest(m.free, 0) into v_amount, v_free
  from platform_private.payment_money(new.tenant_id, new.order_id) m
  join platform.payments p on p.id = m.payment_id
  join platform_private.payment_accounts a on a.id = new.account_id
  where p.provider = a.provider and p.provider_ref = new.paid_ref;
  -- A payment's created_at is when its call began, and it may have waited for
  -- the order's row (6 seconds at most) while the page was opened. Such a one
  -- counts only where there is too much money, never for the same amount alone.
  select coalesce(sum(m.amount - m.out_amount), 0),
    coalesce(bool_or(m.amount - m.out_amount = v_amount) filter (
      where p.created_at >= new.created_at), false)
      or sum(m.amount - m.out_amount) filter (where p.created_at >= new.created_at) = v_amount
  into v_counter, v_same
  from platform_private.payment_money(new.tenant_id, new.order_id) m
  join platform.payments p on p.id = m.payment_id
  where p.source <> 'provider' and p.capture_id is null
    and p.created_at >= new.created_at - interval '8 seconds';
  v_twice := case when v_same then v_amount else least(v_free, v_counter) end;
  if v_twice > 0 then
    perform platform_private.payment_red_line(new, 'paid_twice', new.paid_ref, v_twice);
  end if;
  return null;
end;
$function$;

revoke all on function platform_private.payment_counter_paid_too()
  from public, anon, authenticated, service_role;

create trigger payment_pages_counter_paid_too
  after update of paid_ref on platform_private.payment_pages
  for each row
  when (old.paid_ref is null and new.paid_ref is not null and new.kind = 'payment')
  execute function platform_private.payment_counter_paid_too();

-- 4. Looked, and nothing to write ---------------------------------------------------------------
-- What level_payment() doesn't note itself: an answer that isn't ours was
-- heard (p_asked_at), or the provider has no such page and never had
-- (p_never_opened: only while no answer about it was ever written).
create function public.payment_looked(
  p_secret text,
  p_page_id uuid,
  p_asked_at timestamptz,
  p_never_opened boolean default false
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
  if p_asked_at is null or p_asked_at > clock_timestamp() then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  update platform_private.payment_pages g
  set looked_at = greatest(g.looked_at, p_asked_at),
    never_opened_at = case when p_never_opened and g.state is null
      then coalesce(g.never_opened_at, clock_timestamp()) else g.never_opened_at end
  where g.id = p_page_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;

revoke all on function public.payment_looked(text, uuid, timestamptz, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.payment_looked(text, uuid, timestamptz, boolean) to anon;

-- 5. Pages to look at ---------------------------------------------------------------------------
-- For the timer, the one looked at longest ago first. Due is a page
--   - on which a change was heard and not yet looked at;
--   - whose answer was lost (after its first minute: it may be on its way);
--   - that waits for the customer or the bank, or holds an amount.
-- A page handed out rests: two runs at once never take the same one, and one
-- that hangs comes again after the others. Four minutes for a timer of five;
-- an hour for a page older than a day; six hours for a hold, which stands for
-- days: what happens to it meanwhile is among the changes asked for every hour.
-- A page whose answer can't be read comes up once an hour and no oftener,
-- whatever its state, until an answer can be read again.
create function public.payment_pages_to_look_at(p_secret text, p_limit integer default 1)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_pages jsonb;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_payments_secret(p_secret);
  if p_limit is null or p_limit not between 1 and 100 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  with due as (
    select g.id
    from platform_private.payment_pages g
    where case when platform_private.payment_page_is_unread(g) then
        (g.provider_ref is not null or platform_private.payment_page_is_lost(g))
        and (g.tried_at is null or g.tried_at < v_now - interval '1 hour')
      else (
        g.moved_at > greatest(g.asked_at, g.looked_at, '-infinity')
        and (g.tried_at is null or g.tried_at < g.moved_at
          or g.tried_at < v_now - interval '4 minutes'))
      or (
        (g.state in ('awaiting_customer', 'processing', 'held')
          or (platform_private.payment_page_is_lost(g)
            and g.created_at < v_now - interval '1 minute'))
        and (g.tried_at is null or g.tried_at < v_now - case
          when g.state = 'held' then interval '5 hours 57 minutes 30 seconds'
          when g.created_at < v_now - interval '1 day' then interval '1 hour'
          else interval '4 minutes' end))
      end
    order by greatest(g.asked_at, g.looked_at, g.tried_at) nulls first, g.id
    limit p_limit
    for no key update skip locked
  ), taken as (
    update platform_private.payment_pages g set tried_at = v_now
    from due where g.id = due.id
    returning g.id
  )
  select coalesce(jsonb_agg(t.id), '[]'::jsonb) into v_pages from taken t;
  return jsonb_build_object('ok', true, 'pages', v_pages);
end;
$function$;

revoke all on function public.payment_pages_to_look_at(text, integer)
  from public, anon, authenticated, service_role;
grant execute on function public.payment_pages_to_look_at(text, integer) to anon;

create index payment_pages_open_idx on platform_private.payment_pages (tried_at)
  where state is null or state in ('awaiting_customer', 'processing', 'held');
create index payment_pages_moved_idx on platform_private.payment_pages (moved_at)
  where moved_at is not null;
create index payment_pages_unread_idx on platform_private.payment_pages (not_understood_at)
  where not_understood_at is not null;
create index payment_pages_ref_idx on platform_private.payment_pages (account_id, provider_ref)
  where provider_ref is not null;

-- 6. What changed at the provider ---------------------------------------------------------------
-- A paid page has nothing open, so a refund made in the Dashboard is found
-- only by asking "what changed since": from ten minutes before the last time,
-- never further back than a provider remembers. An account that was ended is
-- asked for half a year more.
--
-- Once an hour for each account, and by one timer of two: a provider counts
-- what we read (Stripe allows a quiet account 10,000 reads in 30 days), and the
-- pages somebody waits for are looked at every five minutes anyway. An account
-- that didn't answer is asked again an hour later, from the same moment on; one
-- that has more to tell, in a few minutes (payment_changes_heard()).
-- `since` is three minutes before the last "until": less than the five minutes a
-- provider's answer covers at least, or a slow run would never get on.
-- `gap_from` is the day up to which the changes were heard, when that is more
-- than 29 days ago: what changed between that day and `since` nobody can be
-- asked for any more. Answered once for each gap, for the error mail; else null.
-- Answers { ok, total, accounts }: how many there are, and those due now.
create function public.payment_accounts_to_ask(p_secret text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_total bigint;
  v_due jsonb;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_payments_secret(p_secret);
  select count(*) into v_total from platform_private.payment_accounts a
  where a.ended_at is null or a.ended_at > v_now - interval '180 days';
  with due as (
    select a.id, case when coalesce(a.changes_until, a.created_at) < v_now - interval '29 days'
        and coalesce(a.changes_until, a.created_at) is distinct from a.changes_gap_from
      then coalesce(a.changes_until, a.created_at) end as gap_from
    from platform_private.payment_accounts a
    where (a.ended_at is null or a.ended_at > v_now - interval '180 days')
      and (a.changes_next_at is null or a.changes_next_at <= v_now)
    order by a.id
    for no key update skip locked
  ), taken as (
    -- Half a timer's step short of the hour, so that it is never 65 minutes.
    update platform_private.payment_accounts a
    set changes_next_at = v_now + interval '57 minutes 30 seconds',
      changes_gap_from = coalesce(due.gap_from, a.changes_gap_from)
    from due where a.id = due.id
    returning a.*, due.gap_from
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', a.id, 'provider', a.provider, 'account', a.account, 'live', a.live,
      'stuck_since', a.changes_stuck_at,
      'gap_from', to_char(a.gap_from at time zone 'UTC', 'YYYY-MM-DD'), 'since', to_char(greatest(
        coalesce(a.changes_until, a.created_at) - interval '3 minutes',
        v_now - interval '29 days') at time zone 'UTC',
        'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')) order by a.changes_until nulls first, a.id),
    '[]'::jsonb) into v_due
  from taken a;
  return jsonb_build_object('ok', true, 'total', v_total, 'accounts', v_due);
end;
$function$;

revoke all on function public.payment_accounts_to_ask(text)
  from public, anon, authenticated, service_role;
grant execute on function public.payment_accounts_to_ask(text) to anon;

-- Notes that something moved on these pages, and answers the numbers we have
-- no page for. p_then: what comes after the question.
--   null     nothing yet: these numbers are noted, no more;
--   'more'   heard up to p_until, and there is more: again in a few minutes;
--   'done'   heard up to p_until, which is now: again in an hour;
--   'soon'   a number isn't clear: the same again in a few minutes;
--   'later'  the answer can't be read: the same again in an hour.
create function public.payment_changes_heard(
  p_secret text,
  p_account_id uuid,
  p_refs text[],
  p_then text default null,
  p_until timestamptz default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_now timestamptz := clock_timestamp();
  v_unknown jsonb;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_payments_secret(p_secret);
  -- A time still to come would skip everything until then.
  if p_refs is null or p_until > v_now + interval '5 minutes'
    or p_then not in ('more', 'done', 'soon', 'later')
    or (p_until is not null) <> (coalesce(p_then, '') in ('more', 'done'))
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  perform 1 from platform_private.payment_pages g
  where g.account_id = p_account_id and g.provider_ref = any (p_refs)
  order by g.id
  for no key update;
  update platform_private.payment_pages g set moved_at = clock_timestamp()
  where g.account_id = p_account_id and g.provider_ref = any (p_refs);
  select coalesce(jsonb_agg(r.ref order by r.ref collate "C"), '[]'::jsonb) into v_unknown
  from (select distinct unnest(p_refs) as ref) r
  where r.ref is not null and not exists (
    select 1 from platform_private.payment_pages g
    where g.account_id = p_account_id and g.provider_ref = r.ref);
  if p_then is not null then
    update platform_private.payment_accounts a
    set changes_until = greatest(a.changes_until, p_until),
      changes_stuck_at = case when p_until is null then coalesce(a.changes_stuck_at, v_now) end,
      changes_next_at = v_now + case when p_then in ('more', 'soon')
        then interval '4 minutes' else interval '57 minutes 30 seconds' end
    where a.id = p_account_id;
  end if;
  return jsonb_build_object('ok', true, 'unknown', v_unknown);
end;
$function$;

revoke all on function public.payment_changes_heard(text, uuid, text[], text, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function public.payment_changes_heard(text, uuid, text[], text, timestamptz)
  to anon;

-- The provider answered about this page, and its answer can't be read: one red
-- line, at once, and the page rests for an hour. The page is named by its id,
-- with asked_at as payment_look() gave it, or by the provider's number for it.
-- Answers { ok, first }: first is true once for each page, for the error mail.
create function public.payment_not_understood(
  p_secret text,
  p_page_id uuid default null,
  p_asked_at timestamptz default null,
  p_provider text default null,
  p_account text default null,
  p_ref text default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_id uuid := p_page_id;
  v_asked timestamptz := coalesce(p_asked_at, clock_timestamp());
  v_page platform_private.payment_pages%rowtype;
  v_first boolean;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_payments_secret(p_secret);
  if v_asked > clock_timestamp() then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_id is null then
    select g.id into v_id
    from platform_private.payment_pages g
    join platform_private.payment_accounts a on a.id = g.account_id
    where a.provider = p_provider and a.account = p_account and g.provider_ref = p_ref
    order by g.created_at desc, g.id
    limit 1;
  end if;
  perform 1 from platform.orders o
  where o.id = (select g.order_id from platform_private.payment_pages g where g.id = v_id)
  for key share;
  select g.* into v_page from platform_private.payment_pages g
  where g.id = v_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  -- An answer asked for later could be read.
  if v_asked <= greatest(v_page.asked_at, v_page.looked_at) then
    return jsonb_build_object('ok', true, 'first', false);
  end if;
  v_first := not platform_private.has_payment_red_line(v_page.id, 'not_understood', '');
  perform platform_private.payment_red_line(v_page, 'not_understood', '', v_page.amount);
  update platform_private.payment_pages g
  set not_understood_at = greatest(g.not_understood_at, v_asked), tried_at = clock_timestamp()
  where g.id = v_page.id;
  return jsonb_build_object('ok', true, 'first', v_first);
end;
$function$;

revoke all on function public.payment_not_understood(text, uuid, timestamptz, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.payment_not_understood(text, uuid, timestamptz, text, text, text)
  to anon;

-- 7. What the order page shows ------------------------------------------------------------------
-- For whoever sees orders: the order's payment pages, newest first; for owner
-- and manager also the red lines nobody has settled, and for everybody else
-- whether there is one (ask_manager). No provider's number and no account.
-- { ok, pages, red_lines, ask_manager } or not_allowed, not_found.
--
-- A page's state is the provider's, but where that would mislead:
--   unread        the last answer about it can't be read;
--   charged_back  it was paid, and the customer's bank took money back;
--   refunded      it was paid, and all of it was given back,
-- written in the ledger or, where it didn't fit there, as a red line.
create function platform_private.payment_page_shown(p platform_private.payment_pages)
returns text
language sql
stable
security definer
set search_path = ''
as $function$
  select case
    when platform_private.payment_page_is_unread(p) then 'unread'
    when (p).state is distinct from 'paid' then (p).state
    when exists (
        select 1 from platform.payments c
        where c.kind = 'chargeback' and c.reverses_payment_id = m.id
          and not platform_private.is_reversed(c.id))
      or exists (
        select 1 from platform.payment_red_lines l
        where l.page_id = (p).id and l.what = 'chargeback_not_written') then 'charged_back'
    when m.amount <= coalesce((
        select sum(r.amount) from platform.payments r
        where r.kind = 'refund' and r.refunds_payment_id = m.id
          and not platform_private.is_reversed(r.id)), 0)
      + coalesce((
        select sum(l.amount) from platform.payment_red_lines l
        where l.page_id = (p).id and l.what = 'refund_not_written'
          and not platform_private.has_payment_red_line((p).id, 'refund_failed', l.ref)), 0)
      then 'refunded'
    else 'paid' end
  from (select 1) one
  left join (platform.payments m
    join platform_private.payment_accounts a on a.provider = m.provider)
    on a.id = (p).account_id and m.tenant_id = (p).tenant_id and m.kind = 'payment'
      and m.provider_ref = (p).paid_ref;
$function$;

revoke all on function platform_private.payment_page_shown(platform_private.payment_pages)
  from public, anon, authenticated, service_role;

create function platform.order_payment_pages(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_role text := platform_private.read_role(p_tenant_id);
begin
  if platform_private.reads_orders(v_role) is not true then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if not exists (
    select 1 from platform.orders o where o.id = p_order_id and o.tenant_id = p_tenant_id)
  then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object('ok', true,
    'pages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', g.id, 'kind', g.kind, 'state', platform_private.payment_page_shown(g),
        'amount', g.amount,
        'currency', g.currency, 'closes_at', g.closes_at)
        order by g.created_at desc, g.id)
      from platform_private.payment_pages g
      where g.tenant_id = p_tenant_id and g.order_id = p_order_id
        and (g.state is not null or platform_private.payment_page_is_lost(g))), '[]'::jsonb),
    'red_lines', case when v_role in ('owner', 'manager') then coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', l.id, 'what', l.what, 'amount', l.amount, 'currency', l.currency,
        'answer_by', l.answer_by, 'created_at', l.created_at)
        order by l.created_at, l.what collate "C", l.id)
      from platform.payment_red_lines l
      where l.tenant_id = p_tenant_id and l.order_id = p_order_id
        and l.settled_at is null), '[]'::jsonb) else '[]'::jsonb end,
    'ask_manager', v_role not in ('owner', 'manager') and exists (
      select 1 from platform.payment_red_lines l
      where l.tenant_id = p_tenant_id and l.order_id = p_order_id
        and l.settled_at is null));
end;
$function$;

revoke all on function platform.order_payment_pages(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.order_payment_pages(uuid, uuid) to authenticated, service_role;

-- 8. End check ----------------------------------------------------------------------------------
do $check$
declare
  v record;
begin
  for v in
    select * from (values
      ('platform_private.payment_page_is_lost(platform_private.payment_pages)', false, 's', false,
        array[]::text[]),
      ('platform_private.payment_page_is_unread(platform_private.payment_pages)', false, 's', false,
        array[]::text[]),
      ('public.payment_look(text,uuid)', true, 'v', true, array['anon']),
      ('public.open_payment_page(text,uuid,uuid,jsonb)', true, 'v', true, array['anon']),
      ('public.payment_looked(text,uuid,timestamptz,boolean)', true, 'v', true, array['anon']),
      ('public.payment_pages_to_look_at(text,integer)', true, 'v', true, array['anon']),
      ('public.payment_accounts_to_ask(text)', true, 'v', true, array['anon']),
      ('public.payment_changes_heard(text,uuid,text[],text,timestamptz)', true, 'v', true,
        array['anon']),
      ('public.payment_not_understood(text,uuid,timestamptz,text,text,text)', true, 'v', true,
        array['anon']),
      ('public.payment_open_pages(text,uuid,uuid)', true, 'v', true, array['anon']),
      ('platform_private.payment_account_in_use()', true, 'v', false, array[]::text[]),
      ('platform_private.payment_counter_paid_too()', true, 'v', false, array[]::text[]),
      ('platform_private.payment_page_shown(platform_private.payment_pages)', true, 's', false,
        array[]::text[]),
      ('platform.order_payment_pages(uuid,uuid)', true, 's', false,
        array['authenticated', 'service_role'])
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
