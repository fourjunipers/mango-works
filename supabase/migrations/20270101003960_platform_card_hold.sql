-- The deposit as a hold on a card, the database's side (card-hold-and-pay-
-- when-booking.md, part A): when a hold ends, and the one step that ends it
-- by our own wish: a part kept, or all of it let go.
--
--  1. platform_private.payment_pages: hold_ref and hold_ends_at.
--  2. platform_private.hold_steps: one row for each "keep" or "let go" that
--     staff asked for, written BEFORE the provider is called. Its id is the
--     key sent there, so the same step sent twice takes nothing twice.
--  3. platform.ask_hold_step(tenant, request): a member asks.
--  4. public.hold_step(secret, step), public.hold_step_done(secret, step,
--     code): our server reads what to do, and notes how it ended.
--  5. Three functions get a new body, copied from the newest one:
--       platform_private.level_hold()    writes hold_ref and hold_ends_at;
--       platform.order_payment_pages()   answers hold_ends_at and the open step;
--       platform.record_deposit()        staff can't keep a card hold by hand.
--
-- WHAT IS NOT HERE. No row of the ledger: what was taken or let go is written
-- by level_payment() alone, from the provider's own answer. A step is a wish
-- and a key, never money.
--
-- WHO. Everybody who may take money on an order may let a hold go. Keeping a
-- part is for whoever may refund. Never more than is open on the order.
--
-- LOCKS (root CLAUDE.md, Lock order). ask_hold_step() takes the order's row,
-- for no key update, then the page's, then inserts the step. hold_step_done()
-- takes the one step's row, by its update, with nothing else in hand.
-- hold_step() takes none. No provider is called while a lock is held.
--
-- This migration's own locks: ACCESS EXCLUSIVE on payment_pages for the two
-- columns (no default, nothing is rewritten), waited for at most 3 seconds.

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
    ('platform.order_payment_pages(uuid,uuid)', '9fdc46e5d5e282767ea16a09b0d56721'),
    ('platform.record_deposit(uuid,jsonb)', '8ce280830360295c712592717cca176b')) f(name, body)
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
  to_regprocedure('platform.record_deposit(uuid,jsonb)')]);

-- 1. When the hold ends -------------------------------------------------------------------------
alter table platform_private.payment_pages
  -- The hold's own number at the provider: the provider_ref of its
  -- deposit_hold row in the ledger.
  add column hold_ref text constraint payment_pages_hold_ref_check check (
    length(hold_ref) between 1 and 200),
  -- As the provider said it last. After that nothing can be taken from it.
  add column hold_ends_at timestamptz,
  add constraint payment_pages_hold_check check (
    (hold_ref is null) = (hold_ends_at is null) and (hold_ref is null or kind = 'hold'));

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
  'One row for each time staff asked to keep a part of a card hold or to let it go: written before the provider is called, its id the key sent there. No money: the ledger is written from the provider''s answer. Written only by platform.ask_hold_step() and public.hold_step_done(); no API role reads it.';

alter table platform_private.hold_steps enable row level security;
revoke all on table platform_private.hold_steps from public, anon, authenticated, service_role;

-- A provider forgets a key after a day. From then on a step is never sent
-- again: the provider is asked how the hold stands, and if it still stands
-- the step is given up.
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
--   step_old          that, and more than a day ago: with its step_id, for the
--                     server to look and give it up;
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
    if platform_private.hold_step_is_old(v_step.asked_at) then
      return jsonb_build_object('ok', false, 'reason', 'step_old', 'step_id', v_step.id);
    end if;
    if (v_step.what, v_step.amount) is distinct from (v_what, v_amount) then
      return jsonb_build_object('ok', false, 'reason', 'step_open', 'what', v_step.what,
        'amount', v_step.amount);
    end if;
  end if;

  if v_what = 'keep' then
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
-- What to do: { ok, step_id, what, amount, outcome, old, page } with page as
-- payment_look()'s. `old`: never send it any more, ask first.
create function public.hold_step(p_secret text, p_step_id uuid)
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
    select jsonb_build_object('ok', true, 'step_id', s.id, 'what', s.what, 'amount', s.amount,
      'outcome', s.outcome, 'old', platform_private.hold_step_is_old(s.asked_at),
      'page', public.payment_look(p_secret, s.page_id))
    from platform_private.hold_steps s
    where s.id = p_step_id), jsonb_build_object('ok', false, 'reason', 'not_found'));
end;
$function$;

revoke all on function public.hold_step(text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.hold_step(text, uuid) to anon;

-- How it ended. "No answer" is no end: then this isn't called, and the step
-- stays open. Held to what the books know by now, whatever the caller says:
--   done       the hold was taken (keep) or let go (let_go);
--   given_up   the step is old, and an answer asked for since says that the
--              hold still stands.
-- Else not_yet, and nothing is noted. A refusal is noted as it came. Once: a
-- step that has ended keeps its end.
create function public.hold_step_done(p_secret text, p_step_id uuid, p_code text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_step platform_private.hold_steps%rowtype;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_payments_secret(p_secret);
  if p_code is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  update platform_private.hold_steps s
  set outcome = p_code, ended_at = clock_timestamp()
  from platform_private.payment_pages g
  where s.id = p_step_id and s.ended_at is null and g.id = s.page_id
    and case p_code
      when 'done' then g.state = case s.what when 'keep' then 'taken' else 'let_go' end
      when 'given_up' then g.state = 'held' and platform_private.hold_step_is_old(s.asked_at)
        and g.asked_at >= s.asked_at + interval '1 day'
      else true end;
  select * into v_step from platform_private.hold_steps s where s.id = p_step_id;
  if v_step.id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_step.outcome is null then
    return jsonb_build_object('ok', false, 'reason', 'not_yet');
  end if;
  return jsonb_build_object('ok', true, 'outcome', v_step.outcome);
end;
$function$;

revoke all on function public.hold_step_done(text, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function public.hold_step_done(text, uuid, text) to anon;

-- 5. Three new bodies ---------------------------------------------------------------------------
-- Each is the newest body with one addition, marked "Card hold".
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
  -- Card hold: its own number, and when it ends, each time it is heard of.
  -- The state is only the hold's when this page is the one it was placed on.
  if (p_page).state in ('held', 'taken', 'let_go', 'ran_out') and p_hold ->> 'endsAt' is not null then
    update platform_private.payment_pages g
    set hold_ref = v_ref, hold_ends_at = (p_hold ->> 'endsAt')::timestamptz
    where g.id = (p_page).id and (g.hold_ref is null or g.hold_ref = v_ref);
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
    'pages', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', g.id, 'kind', g.kind, 'state', g.state, 'amount', g.amount,
        'currency', g.currency, 'closes_at', g.closes_at, 'hold_ends_at', g.hold_ends_at,
        -- What was asked of a hold that stands, and nobody has answered yet.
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
        and l.settled_at is null), '[]'::jsonb) else '[]'::jsonb end);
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

-- 6. End check ----------------------------------------------------------------------------------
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
  ) <> 3 then
    raise exception 'card-hold: a re-created function is not what it was apart from its body';
  end if;
  for v in
    select * from (values
      ('platform_private.hold_step_is_old(timestamptz)', false, false, array[]::text[]),
      ('platform.ask_hold_step(uuid,jsonb)', true, true, array['authenticated']),
      ('public.hold_step(text,uuid)', true, true, array['anon']),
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
