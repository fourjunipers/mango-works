-- The deposit as a hold on a card, the database's side (card-hold-and-pay-
-- when-booking.md, part A): when a hold ends, and the one step that ends it
-- by our own wish: a part kept, or all of it let go.
--
--  1. platform_private.payment_pages: hold_ref, hold_ends_at and hold_taken.
--  2. platform_private.hold_steps: one row for each "keep" or "let go" that
--     staff asked for, written BEFORE the provider is called. Its id is the
--     key sent there, so the same step sent twice takes nothing twice.
--  3. platform.ask_hold_step(tenant, request): a member asks.
--  4. public.hold_step(secret, step, send), public.hold_step_done(secret, step,
--     code): our server reads what to do, and notes the provider's refusal.
--  5. Four functions get a new body, copied from the newest one:
--       platform_private.level_hold()    writes those three, and settles the
--                                        step (settle_hold_step());
--       platform.order_payment_pages()   answers when the hold ends, the open
--                                        step, what was taken, and the order's
--                                        status;
--       platform.record_deposit()        staff can't keep a card hold by hand;
--       public.open_payment_page()       no payment page while a Keep has no
--                                        answer.
--  6. "pay" is no shop's address, as "book" is none (20270101003900): the card
--     page sends its customers back to /pay/back.
--
-- WHAT IS NOT HERE. No row of the ledger: what was taken or let go is written
-- by level_payment() alone, from the provider's own answer. A step is a wish
-- and a key, never money.
--
-- WHO. Everybody who may take money on an order may let a hold go. Keeping a
-- part is for whoever may refund. Never more than is open on the order.
--
-- LOCKS (root CLAUDE.md, Lock order). ask_hold_step() takes the order's row,
-- for no key update, then the page's, then inserts the step.
-- settle_hold_step() runs inside level_payment(), under the order's row and
-- the page's, and takes the step's row last. hold_step() and hold_step_done()
-- take the one step's row, by their update, with nothing else in hand. No
-- provider is called while a lock is held.
--
-- KEEP AND A PAYMENT PAGE exclude each other, or the same 2,900 would be taken
-- twice: ask_hold_step() and open_payment_page() both hold the order's row when
-- they look for the other's.
--
-- This migration's own locks: ACCESS EXCLUSIVE on payment_pages for the three
-- columns (no default, nothing is rewritten) and on tenants for its check,
-- waited for at most 3 seconds.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in select * from (values
    ('platform_private.level_hold(platform_private.payment_pages,text,jsonb)',
      'a2840e22a367c4e9cb7d7af9409b4fd0'),
    ('platform.order_payment_pages(uuid,uuid)', 'c84a08c8ed78b933b0a79dd31e1842a9'),
    ('platform.record_deposit(uuid,jsonb)', '8ce280830360295c712592717cca176b'),
    ('public.open_payment_page(text,uuid,uuid,jsonb)', '0328357b73c99508ef45140bf2cd475a')) f(name, body)
  loop
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.body then
      raise exception 'card-hold: % is not the newest body (md5 %)', v.name, v_md5;
    end if;
  end loop;
end;
$guard$;

create temporary table card_hold_before on commit drop as
select p.oid, p.prosecdef, p.provolatile, p.proowner, p.proacl::text as acl, p.proconfig
from pg_proc p
where p.oid = any (array[
  to_regprocedure('platform_private.level_hold(platform_private.payment_pages,text,jsonb)'),
  to_regprocedure('platform.order_payment_pages(uuid,uuid)'),
  to_regprocedure('platform.record_deposit(uuid,jsonb)'),
  to_regprocedure('public.open_payment_page(text,uuid,uuid,jsonb)')]);

-- 1. When the hold ends -------------------------------------------------------------------------
alter table platform_private.payment_pages
  -- The hold's own number at the provider: the provider_ref of its
  -- deposit_hold row in the ledger.
  add column hold_ref text constraint payment_pages_hold_ref_check check (
    length(hold_ref) between 1 and 200),
  -- As the provider said it last. After that nothing can be taken from it.
  add column hold_ends_at timestamptz,
  -- What was taken from it, as the provider says: also when the ledger refused
  -- the row.
  add column hold_taken bigint constraint payment_pages_hold_taken_check check (hold_taken > 0),
  add constraint payment_pages_hold_check check (
    (hold_ref is null) = (hold_ends_at is null) and (hold_ref is null or kind = 'hold')
    and (hold_taken is null or hold_ref is not null));

comment on column platform_private.payment_pages.hold_ends_at is
  'When the hold on the card ends, as the provider said it last. Not held_until, which is the hold on the vehicle.';

-- 2. The steps ----------------------------------------------------------------------------------
create table platform_private.hold_steps (
  -- Also the key our server sends to the provider.
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null constraint hold_steps_tenant_id_fkey
    references platform.tenants (id) on delete cascade,
  order_id uuid not null,
  page_id uuid not null,
  what text not null constraint hold_steps_what_check check (what in ('keep', 'let_go')),
  -- Minor units of the page's currency: what is kept, or all that is let go.
  amount bigint not null constraint hold_steps_amount_check check (amount > 0),
  asked_by uuid not null,
  asked_at timestamptz not null default clock_timestamp(),
  -- When our server sent it to the provider last: written just before.
  sent_at timestamptz,
  -- How it ended: 'done', 'given_up', or the provider's refusal. Null while we
  -- don't know: then it can only be sent again as it is.
  outcome text constraint hold_steps_outcome_check check (outcome in (
    'done', 'given_up',
    'nothing_held', 'already_taken', 'already_let_go', 'hold_ended', 'too_much',
    'not_supported', 'invalid_request', 'not_allowed', 'not_found', 'not_ours',
    'key_reused', 'dispute_open')),
  ended_at timestamptz,
  constraint hold_steps_ended_check check ((outcome is null) = (ended_at is null)),
  constraint hold_steps_page_fkey foreign key (tenant_id, order_id, page_id)
    references platform_private.payment_pages (tenant_id, order_id, id)
);
-- One unanswered step for each hold.
create unique index hold_steps_one_open
  on platform_private.hold_steps (page_id) where ended_at is null;
create index hold_steps_page_idx on platform_private.hold_steps (tenant_id, order_id, page_id);

comment on table platform_private.hold_steps is
  'One row for each time staff asked to keep a part of a card hold or to let it go: written before the provider is called, its id the key sent there. No money: the ledger is written from the provider''s answer. Written only by platform.ask_hold_step(), platform_private.settle_hold_step(), public.hold_step() and public.hold_step_done(); no API role reads it.';

alter table platform_private.hold_steps enable row level security;
revoke all on table platform_private.hold_steps from public, anon, authenticated, service_role;

-- A provider forgets a key after a day: from then on a step is never sent again.
create function platform_private.hold_step_is_old(p_asked_at timestamptz)
returns boolean
language sql
volatile
set search_path = ''
as $function$
  select p_asked_at < clock_timestamp() - interval '1 day';
$function$;

revoke all on function platform_private.hold_step_is_old(timestamptz)
  from public, anon, authenticated, service_role;

-- How a step ended, read from how the hold stands: from level_hold(), so with
-- every answer of the provider's, whoever asked (the step itself, "Check now",
-- a message, the timer). The caller holds the order's row and the page's, and
-- the page is written already.
--   taken      done when it is what was to be kept, else already_taken;
--   let_go     done when that was asked, else already_let_go;
--   ran_out    hold_ended;
--   held       given_up, when the provider was asked at least 5 minutes after
--              the step was sent last: it never got there. asked_at is taken
--              before the provider is asked, so a step sent again since then
--              stays open.
create function platform_private.settle_hold_step(p_page_id uuid)
returns void
language sql
volatile
set search_path = ''
as $function$
  update platform_private.hold_steps s
  set ended_at = clock_timestamp(),
    outcome = case g.state
      when 'taken' then case when s.what = 'keep' and s.amount = g.hold_taken
        then 'done' else 'already_taken' end
      when 'let_go' then case s.what when 'let_go' then 'done' else 'already_let_go' end
      when 'ran_out' then 'hold_ended'
      else 'given_up' end
  from platform_private.payment_pages g
  where g.id = p_page_id and s.page_id = g.id and s.ended_at is null
    and (g.state in ('taken', 'let_go', 'ran_out')
      or (g.state = 'held'
        and g.asked_at >= coalesce(s.sent_at, s.asked_at) + interval '5 minutes'));
$function$;

revoke all on function platform_private.settle_hold_step(uuid)
  from public, anon, authenticated, service_role;

-- What was taken from the hold of this page, and whether its row is in the
-- ledger: { amount, in_books }. Null while nothing was.
create function platform_private.hold_taken(p_page platform_private.payment_pages)
returns jsonb
language sql
stable
set search_path = ''
as $function$
  select case when (p_page).hold_taken is not null then jsonb_build_object(
    'amount', (p_page).hold_taken,
    'in_books', platform_private.provider_row((p_page).tenant_id, a.provider,
      (p_page).hold_ref, 'deposit_capture') is not null) end
  from platform_private.payment_accounts a
  where a.id = (p_page).account_id;
$function$;

revoke all on function platform_private.hold_taken(platform_private.payment_pages)
  from public, anon, authenticated, service_role;

-- 3. A member asks ------------------------------------------------------------------------------
-- p_request: { order_id, page_id, what: 'let_go' }, or
--            { order_id, page_id, what: 'keep', amount, shown: { held, open } }
-- with `shown` the two numbers the window showed. Under the order's row, then
-- the page's.
--
-- Answers { ok, step_id, what, amount }: the same step again while the same
-- was asked for and nobody knows yet how it ended. Or { ok: false, reason }:
--   not_allowed, bad_input, not_found;
--   not_held          the hold doesn't stand (any more), with the page's state;
--   not_in_books      the hold isn't in the ledger: what was kept couldn't be
--                     written, so nothing is kept (letting go is still fine);
--   step_open         something else was asked for and is unanswered, with
--                     what and amount;
--   step_old          that, sent at least 5 minutes ago (or the same, asked for
--                     more than a day ago): with its step_id too, for the
--                     server to look how the hold stands;
--   page_open         keep: a payment page of this order is open, or nobody
--                     knows yet how it ended. It asks for the same money;
--   order_changed     the window showed other numbers, with held and open;
--   deposit_exceeded  more than is held, with left;
--   overpayment       more than is open on the order, with open.
create function platform.ask_hold_step(p_tenant_id uuid, p_request jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_what text := p_request ->> 'what';
  v_order_id uuid;
  v_page_id uuid;
  v_amount bigint;
  v_shown_held bigint;
  v_shown_open bigint;
  v_page platform_private.payment_pages%rowtype;
  v_provider text;
  v_step platform_private.hold_steps%rowtype;
  v_held bigint;
  v_open bigint;
begin
  if platform_private.ledger_caller(p_tenant_id) is distinct from 'staff' then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_request is null or jsonb_typeof(p_request) <> 'object'
    or (v_what = 'let_go'
        and (p_request - 'order_id' - 'page_id' - 'what') = '{}'::jsonb
      or v_what = 'keep'
        and (p_request - 'order_id' - 'page_id' - 'what' - 'amount' - 'shown') = '{}'::jsonb
        and jsonb_typeof(p_request -> 'shown') = 'object'
        and ((p_request -> 'shown') - 'held' - 'open') = '{}'::jsonb) is not true
  then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;
  begin
    v_order_id := platform_private.json_uuid(p_request, 'order_id', 'invalid_request');
    v_page_id := platform_private.json_uuid(p_request, 'page_id', 'invalid_request');
    v_amount := platform_private.json_whole(p_request, 'amount', 'invalid_request');
    v_shown_held := platform_private.json_whole(p_request -> 'shown', 'held', 'invalid_request');
    v_shown_open := platform_private.json_whole(p_request -> 'shown', 'open', 'invalid_request');
  exception when invalid_parameter_value then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end;
  if v_order_id is null or v_page_id is null
    or (v_what = 'keep' and (coalesce(v_amount, 0) < 1 or v_shown_held is null
      or v_shown_open is null))
  then
    return jsonb_build_object('ok', false, 'reason', 'bad_input');
  end if;
  if v_what = 'keep' and not platform_private.staff_may(p_tenant_id, 'refund') then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  perform 1 from platform.orders o
  where o.id = v_order_id and o.tenant_id = p_tenant_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  select g.* into v_page from platform_private.payment_pages g
  where g.id = v_page_id and g.tenant_id = p_tenant_id and g.order_id = v_order_id
    and g.kind = 'hold'
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_page.state is distinct from 'held' then
    return jsonb_build_object('ok', false, 'reason', 'not_held', 'state', v_page.state);
  end if;
  if v_what = 'let_go' then
    v_amount := v_page.amount;
  end if;

  select s.* into v_step from platform_private.hold_steps s
  where s.page_id = v_page_id and s.ended_at is null;
  if v_step.id is not null then
    if platform_private.hold_step_is_old(v_step.asked_at)
      or (v_step.what, v_step.amount) is distinct from (v_what, v_amount)
    then
      return jsonb_build_object('ok', false, 'reason', case
          when coalesce(v_step.sent_at, v_step.asked_at)
            <= clock_timestamp() - interval '5 minutes' then 'step_old' else 'step_open' end,
        'what', v_step.what, 'amount', v_step.amount)
        || case when coalesce(v_step.sent_at, v_step.asked_at)
            <= clock_timestamp() - interval '5 minutes'
          then jsonb_build_object('step_id', v_step.id) else '{}'::jsonb end;
    end if;
  end if;

  if v_what = 'keep' then
    -- As open_payment_page() finds a page that is open. No new one can come
    -- while the order's row is held, and none after it while this step is open.
    if exists (
      select 1 from platform_private.payment_pages g
      where g.tenant_id = p_tenant_id and g.order_id = v_order_id and g.kind = 'payment'
        and (g.state in ('awaiting_customer', 'processing')
          or platform_private.payment_page_is_lost(g)))
    then
      return jsonb_build_object('ok', false, 'reason', 'page_open');
    end if;
    -- What the ledger has left of this hold, and what the order still owes
    -- once its credit is applied: read under the order's row. The same step
    -- sent again is held to them too: what was paid in cash meanwhile is not
    -- taken from the card as well.
    select a.provider into v_provider
    from platform_private.payment_accounts a where a.id = v_page.account_id;
    v_held := platform_private.deposit_left(platform_private.provider_row(
      p_tenant_id, v_provider, v_page.hold_ref, 'deposit_hold'));
    if v_held is null then
      return jsonb_build_object('ok', false, 'reason', 'not_in_books');
    end if;
    perform platform_private.apply_order_credit(p_tenant_id, v_order_id);
    v_open := greatest(platform_private.order_balance(p_tenant_id, v_order_id), 0);
    if (v_shown_held, v_shown_open) is distinct from (v_held, v_open) then
      return jsonb_build_object('ok', false, 'reason', 'order_changed', 'held', v_held,
        'open', v_open);
    end if;
    if v_amount > v_held then
      return jsonb_build_object('ok', false, 'reason', 'deposit_exceeded', 'left', v_held);
    end if;
    if v_amount > v_open then
      return jsonb_build_object('ok', false, 'reason', 'overpayment', 'open', v_open);
    end if;
  end if;

  if v_step.id is null then
    insert into platform_private.hold_steps (
      tenant_id, order_id, page_id, what, amount, asked_by)
    values (p_tenant_id, v_order_id, v_page_id, v_what, v_amount, platform_private.app_uid())
    returning * into v_step;
  end if;
  return jsonb_build_object('ok', true, 'step_id', v_step.id, 'what', v_step.what,
    'amount', v_step.amount);
end;
$function$;

revoke all on function platform.ask_hold_step(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.ask_hold_step(uuid, jsonb) to authenticated;

-- 4. Our server's two doors ---------------------------------------------------------------------
-- What to do: { ok, step_id, what, amount, outcome, send, taken, page } with
-- page as payment_look()'s and taken as hold_taken()'s. With p_send our server
-- is about to send it: `send` says whether it may (not ended, and asked for
-- within a day), and then the moment is noted, before the provider is called.
create function public.hold_step(p_secret text, p_step_id uuid, p_send boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_send boolean := false;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_payments_secret(p_secret);
  if p_send then
    update platform_private.hold_steps s set sent_at = clock_timestamp()
    where s.id = p_step_id and s.ended_at is null
      and not platform_private.hold_step_is_old(s.asked_at);
    v_send := found;
  end if;
  return coalesce((
    select jsonb_build_object('ok', true, 'step_id', s.id, 'what', s.what, 'amount', s.amount,
      'outcome', s.outcome, 'send', v_send, 'taken', platform_private.hold_taken(g),
      'page', public.payment_look(p_secret, s.page_id))
    from platform_private.hold_steps s
    join platform_private.payment_pages g on g.id = s.page_id
    where s.id = p_step_id), jsonb_build_object('ok', false, 'reason', 'not_found'));
end;
$function$;

revoke all on function public.hold_step(text, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function public.hold_step(text, uuid, boolean) to anon;

-- The provider's refusal, while the hold still stands. "No answer" is no end:
-- then this isn't called, and the step stays open. That a step is done or given
-- up is never the caller's to say: settle_hold_step() reads it from the hold.
-- Once: a step that has ended keeps its end, and that one is answered.
create function public.hold_step_done(p_secret text, p_step_id uuid, p_code text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_outcome text;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_payments_secret(p_secret);
  if p_code is null or p_code in ('done', 'given_up') then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  update platform_private.hold_steps s
  set outcome = p_code, ended_at = clock_timestamp()
  where s.id = p_step_id and s.ended_at is null;
  select s.outcome into v_outcome from platform_private.hold_steps s where s.id = p_step_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object('ok', true, 'outcome', v_outcome);
end;
$function$;

revoke all on function public.hold_step_done(text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.hold_step_done(text, uuid, text) to anon;

-- 5. Four new bodies ----------------------------------------------------------------------------
-- Each is the newest body with what is marked "Card hold" added.
create or replace function platform_private.level_hold(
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
  -- Card hold: its own number, when it ends and what was taken, each time it is
  -- heard of; and the step that was asked of it ends when the hold has said so.
  -- The state is only the hold's when this page is the one it was placed on.
  if (p_page).state in ('held', 'taken', 'let_go', 'ran_out') and p_hold ->> 'endsAt' is not null then
    update platform_private.payment_pages g
    set hold_ref = v_ref, hold_ends_at = (p_hold ->> 'endsAt')::timestamptz,
      hold_taken = coalesce(v_taken, g.hold_taken)
    where g.id = (p_page).id and (g.hold_ref is null or g.hold_ref = v_ref);
    if found then
      perform platform_private.settle_hold_step((p_page).id);
    end if;
  end if;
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

create or replace function platform.order_payment_pages(p_tenant_id uuid, p_order_id uuid)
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
    -- Card hold: a canceled order whose hold still stands says so.
    'order_status', (
      select o.status from platform.orders o
      where o.id = p_order_id and o.tenant_id = p_tenant_id),
    'pages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', g.id, 'kind', g.kind, 'state', platform_private.payment_page_shown(g),
        'amount', g.amount,
        'currency', g.currency, 'closes_at', g.closes_at,
        -- Card hold: when it ends, what was taken, and what was asked of a hold
        -- that stands and nobody has answered yet.
        'hold_ends_at', g.hold_ends_at, 'taken', platform_private.hold_taken(g),
        'step', case when g.state = 'held' then (
          select jsonb_build_object('what', s.what, 'amount', s.amount)
          from platform_private.hold_steps s
          where s.page_id = g.id and s.ended_at is null) end)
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

create or replace function platform.record_deposit(p_tenant_id uuid, p_deposit jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_caller text := platform_private.ledger_caller(p_tenant_id);
begin
  if v_caller is null then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if v_caller = 'server' then
    return platform_private.record_deposit(p_tenant_id, p_deposit, false);
  end if;
  perform platform_private.ledger_staff_request(p_deposit);
  -- A staff call carries an idempotency key (S6): a double click or a
  -- retry after a lost answer must never take the money twice.
  if platform_private.json_uuid(p_deposit, 'idempotency_key', 'invalid_request') is null then
    return jsonb_build_object('ok', false, 'reason', 'idempotency_key_required');
  end if;
  if (p_deposit ->> 'kind') in ('deposit_hold', 'deposit_release') then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  -- Card hold: a part of it is kept at the provider (ask_hold_step()), and the
  -- ledger hears it from there. Written by hand, no money would have moved.
  if p_deposit ->> 'kind' = 'deposit_capture' and exists (
    select 1 from platform.payments d
    where d.tenant_id = p_tenant_id and d.kind = 'deposit_hold'
      and d.id = platform_private.json_uuid(p_deposit, 'deposit_source_id', 'invalid_request'))
  then
    return jsonb_build_object('ok', false, 'reason', 'card_hold');
  end if;
  return platform_private.record_deposit(p_tenant_id, p_deposit, true);
end;
$function$;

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

-- 6. "pay" is no shop's address either ----------------------------------------------------------
do $$
begin
  if exists (select 1 from platform.tenants t where t.slug = 'pay') then
    raise exception 'card-hold: a shop has the address "pay"; it needs another one first';
  end if;
end
$$;
alter table platform.tenants
  drop constraint tenants_slug_reserved_check,
  add constraint tenants_slug_reserved_check check (slug not in ('book', 'pay'));

-- 7. End check ----------------------------------------------------------------------------------
do $check$
declare
  v record;
begin
  if (
    select count(*) from pg_proc p
    join card_hold_before b on b.oid = p.oid
    where p.prosecdef = b.prosecdef and p.provolatile = b.provolatile
      and p.proowner = b.proowner and p.proacl::text is not distinct from b.acl
      and coalesce(array(select unnest(p.proconfig) order by 1), '{}')
        = coalesce(array(select unnest(b.proconfig) order by 1), '{}')
  ) <> 4 then
    raise exception 'card-hold: a re-created function is not what it was apart from its body';
  end if;
  for v in
    select * from (values
      ('platform_private.hold_step_is_old(timestamptz)', false, false, array[]::text[]),
      ('platform_private.settle_hold_step(uuid)', false, false, array[]::text[]),
      ('platform.ask_hold_step(uuid,jsonb)', true, true, array['authenticated']),
      ('public.hold_step(text,uuid,boolean)', true, true, array['anon']),
      ('public.hold_step_done(text,uuid,text)', true, true, array['anon'])
    ) as t(name, definer, waits, grantees)
  loop
    if to_regprocedure(v.name) is null or not exists (
      select from pg_proc p
      where p.oid = to_regprocedure(v.name)
        and p.prosecdef = v.definer
        and p.provolatile = 'v'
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
  if not (select c.relrowsecurity from pg_class c
      where c.oid = 'platform_private.hold_steps'::regclass)
    or exists (
      select 1 from pg_class c, aclexplode(c.relacl) a
      where c.oid = 'platform_private.hold_steps'::regclass and a.grantee <> c.relowner)
  then
    raise exception 'platform_private.hold_steps: open to someone it should not be';
  end if;
end
$check$;
