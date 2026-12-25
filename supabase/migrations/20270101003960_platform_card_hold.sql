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
