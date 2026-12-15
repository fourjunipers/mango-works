-- Issues 130 and 131: a refund with "Any payment", and what a refund makes
-- owed again (https://github.com/fourjunipers/mango-works/issues/130 and
-- /131; Mark, 15 Dec 2026).
--
-- 131. With no payment named ("Any payment with credit left"), record_refund()
-- picked one payment and answered refund_credit_first when the order's
-- credit was spread over two: the pick's own unplaced money was not enough,
-- and another payment still held some. From here, with no payment named and
-- no provider reference:
--   * the pick is as before (the oldest payment whose unplaced money covers
--     the amount, else the latest with that much left), and when its plan
--     would be taken (no other payment holds credit it would need), the
--     refund is as before: one row;
--   * otherwise (the plan would answer refund_credit_first, or no payment has
--     that much left) the refund is split. The unplaced money of every
--     payment (kind 'payment'), oldest first (received_at, created_at, id:
--     write_off_credit()'s order), one refund row each, until the amount is
--     reached. What is left beyond that (beyond the credit) comes off one
--     payment as before: the order's credit charges, then that payment's
--     allocations, the charge named first, else the latest due first. That
--     payment is the pick (it always has enough left: it had the whole
--     amount left, less only its own unplaced money taken above), or, when
--     there was none, the latest payment with that much left after the rows
--     above; none: refund_exceeds_payment. Its part is added to its row
--     above, or is a row of its own after them. Credit left on a withholding
--     (no refund takes it) still answers refund_credit_first.
-- Each row names its payment and never exceeds what is left of it (decision
-- 34); its rate groups are its own payment's (its unplaced money's groups,
-- and the VAT of what it takes off charges), so each credit note cites its
-- own payment's tax invoice.
--
-- A request with a provider reference is never split (Mark, decision 3): it
-- answers as before. Card and PromptPay refunds name their payment anyway;
-- payments_provider_key holds one row per reference.
--
-- The repeat protection (Mark, decision 2): payments_idempotency_key holds
-- one row per key, so the first row carries the key and row n (from 2)
-- carries md5(key || ':' || n)::uuid. A repeat is found by ledger_repeat()
-- as before (the first row, or key_reused), then its other rows by those
-- keys, up to the order's number of payments: one call wrote all of them in
-- one transaction, so a repeat finds all or none. A repeat is answered with
-- the rows the first call wrote, whatever the repeat asks (another amount
-- too), as ledger_repeat() answers a repeat today.
--
-- The answer: as before (ledger_answer()'s keys), with "payment_ids", every
-- row in the order written, the first being "payment_id"; "amount" and
-- "placed" are over all of them. A one-row refund answers as before, plus
-- payment_ids. The app reads only "ok".
--
-- 130. "owed_again" (optional, whole minor units, 0 or more): what staff
-- agreed the refund may take off paid charges, making that much owed again
-- (the refund dialog warns when the amount is above the order's credit and
-- asks a second time; it always sends the key, 0 when it warned of
-- nothing). What the refund would take off paid charges is the same figure
-- on every path: what step 3 (the payment's allocations) takes, named
-- payment or not, split or not. When it is more than owed_again, the call
-- answers { ok: false, reason: 'credit_changed', owed } with nothing
-- written: the credit the page showed has gone down since. A refund staff
-- confirmed is never refused for being above the credit (Mark, option A).
-- Without the key, as before (the server's calls, and the app on release).
-- Reasons added: credit_changed.
--
-- The required request is unchanged (a new optional key only): the app on
-- release, which never sends owed_again, keeps working against this
-- function. An app that sends owed_again to the old function gets
-- invalid_request (ledger_request() refuses an unknown key), so the app's
-- deploys answer that on refunds until this migration reaches their
-- database (staging, until Gate A).
--
-- Re-created from its only definition, 20261130000100, md5-checked below.
-- Nothing else in it changes: the checks, the order of the money taken on
-- one payment, the rate groups, the inserts and apply_order_credit() at
-- both ends are as they were. Its one caller is platform.record_refund()
-- (unchanged), checked in every migration, supabase/neon-only and pg_proc.
--
-- Locks: unchanged, the order's row only (`for no key update`, first), then
-- the ledger's rows (root CLAUDE.md, the payments ledger). The new reads are
-- plain selects; no lock is added or moved. This migration locks no table:
-- `create or replace function`, `revoke` and `alter function` take catalog
-- row locks only, so the opening block only sets the 3-second lock timeout.
-- The function sets lock_timeout 6s again, as before.
--
-- Who may call: unchanged. `create or replace` keeps the owner and the ACL,
-- and nothing is granted here: its owner only, on both stacks (read from
-- proacl: {postgres=X/postgres}). EXECUTE is revoked from PUBLIC, anon and
-- authenticated by name again (a no-op); the end check pins exactly that.
-- Who is calling is read through platform_private.app_uid(), as before.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

-- 0. The function is as 20261130000100 left it ---------------------------------------------------
do $guard$
declare
  v_oid oid := to_regprocedure('platform_private.record_refund(uuid,jsonb,boolean)');
  v_md5 text;
begin
  if v_oid is null then
    raise exception 'platform_private.record_refund(uuid,jsonb,boolean) is missing';
  end if;
  select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = v_oid;
  if v_md5 is distinct from '347962720ddd2f1393f4ee86923f5a56' then
    raise exception 'record_refund() is not the body 20261130000100 left (md5 %)', v_md5;
  end if;
end;
$guard$;

-- 1. record_refund() -----------------------------------------------------------------------------
-- record_refund(): money going back. Each row names the payment it refunds
-- (decision 34) and never exceeds what is left of it. On one payment it
-- takes, in order: that payment's unplaced money; then the order's credit
-- charges (settling them); then that payment's allocations, the charge
-- named first, else the latest due first, with a negative allocation each,
-- so a refunded charge no longer reads as settled. With no payment named,
-- credit spread over several payments is refunded from each (issue 131,
-- above).
--
-- p_refund: the shared fields, plus "payment_id" (required for card and
-- PromptPay; for cash the payment is found when it is not named),
-- "charge_id" and "owed_again" (issue 130).
--
-- Its rate groups are the VAT of what it reverses, once on its total per
-- rate (the credit note of Phase 6 cites the payment's tax invoice).
--
-- Answers { ok, payment_id, payment_ids, order_id, kind, amount, placed,
-- balance } (with repeat for a repeat), or { ok: false, reason }:
--   not_found; try_again; invalid_payment (not a payment of this order);
--   refund_exceeds_payment  more than is left of the payment (or, with none
--                           named, of the payments that hold credit and
--                           any one payment beyond it);
--   refund_credit_first     it would reopen a charge while the order has
--                           credit elsewhere, which would pay the charge
--                           straight back: refund the credit first;
--   invalid_charge          the charge named holds none of that payment;
--   credit_changed          it would take more off paid charges than
--                           owed_again, with "owed".
create or replace function platform_private.record_refund(p_tenant_id uuid, p_refund jsonb, p_staff boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_order_id uuid;
  v_amount bigint;
  v_method text;
  v_received timestamptz;
  v_source text;
  v_payment_id uuid;
  v_charge_id uuid;
  v_owed_again bigint;
  v_key uuid;
  v_currency text;
  v_repeat uuid;
  v_pay record;
  v_picked boolean := false;
  v_split boolean := false;
  v_credit_charges bigint;
  v_left bigint;
  v_take bigint;
  v_owed bigint := 0;
  v_groups jsonb;
  v_parts jsonb := '[]'::jsonb;
  v_plan jsonb := '[]'::jsonb;
  -- One element per refund row: { payment_id, amount, parts, plan }.
  v_rows jsonb := '[]'::jsonb;
  v_at integer;
  v_row record;
  v_id uuid;
  v_ids uuid[] := '{}';
begin
  perform platform_private.ledger_request(p_refund, array['payment_id', 'charge_id', 'owed_again']);
  v_order_id := platform_private.json_uuid(p_refund, 'order_id', 'invalid_request');
  v_amount := platform_private.json_whole(p_refund, 'amount', 'invalid_request');
  v_method := p_refund ->> 'method';
  v_received := platform_private.json_time(p_refund, 'received_at', 'invalid_request');
  v_source := case when p_staff then 'staff' else p_refund ->> 'source' end;
  v_payment_id := platform_private.json_uuid(p_refund, 'payment_id', 'invalid_request');
  v_charge_id := platform_private.json_uuid(p_refund, 'charge_id', 'invalid_request');
  v_owed_again := platform_private.json_whole(p_refund, 'owed_again', 'invalid_request');
  v_key := platform_private.json_uuid(p_refund, 'idempotency_key', 'invalid_request');
  if v_order_id is null or v_amount is null or v_amount < 1 or v_method is null
    or v_source is null or (not p_staff and v_source = 'staff')
    or (v_received is null and not p_staff)
    or (v_payment_id is null and v_method in ('card', 'promptpay'))
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_received := coalesce(v_received, clock_timestamp());

  select o.currency into v_currency
  from platform.orders o
  where o.id = v_order_id and o.tenant_id = p_tenant_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  v_repeat := platform_private.ledger_repeat(p_tenant_id, v_order_id, array['refund'], p_refund);
  if v_repeat is not null then
    -- The first call's other rows, by the keys it gave them.
    v_ids := array[v_repeat];
    if v_key is not null then
      v_ids := v_ids || array(
        select p.id
        from generate_series(2, 1 + (
          select count(*)::integer from platform.payments x
          where x.tenant_id = p_tenant_id and x.order_id = v_order_id and x.kind = 'payment'
        )) g(n)
        join platform.payments p
          on p.tenant_id = p_tenant_id
          and p.idempotency_key = md5(v_key::text || ':' || g.n::text)::uuid
          and p.order_id = v_order_id and p.kind = 'refund'
        order by g.n);
    end if;
  else
    perform platform_private.apply_order_credit(p_tenant_id, v_order_id);

    -- The payment: the one named, else one with that much unplaced (oldest
    -- first), else the latest with that much left.
    if v_payment_id is not null then
      select m.payment_id, m.amount - m.out_amount as left_of, m.free into v_pay
      from platform_private.payment_money(p_tenant_id, v_order_id) m
      where m.payment_id = v_payment_id and m.kind = 'payment';
      if not found then
        return jsonb_build_object('ok', false, 'reason', 'invalid_payment');
      end if;
      v_picked := true;
    else
      select m.payment_id, m.amount - m.out_amount as left_of, m.free into v_pay
      from platform_private.payment_money(p_tenant_id, v_order_id) m
      where m.kind = 'payment' and m.amount - m.out_amount >= v_amount
      order by (m.free >= v_amount) desc,
        case when m.free >= v_amount then m.received_at end,
        m.received_at desc, m.created_at desc, m.payment_id
      limit 1;
      v_picked := found;
      -- Split (issue 131): no provider reference, and either no payment
      -- has that much left or the pick's plan would reach its allocations
      -- while another payment holds credit.
      if (p_refund ->> 'provider') is null then
        if not v_picked then
          v_split := true;
        else
          select coalesce(sum(-m.open), 0)::bigint into v_credit_charges
          from platform_private.order_charge_money(p_tenant_id, v_order_id) m
          where m.status <> 'void' and m.total < 0 and m.open < 0;
          v_split := v_amount - least(v_amount, greatest(v_pay.free, 0)) - v_credit_charges > 0
            and exists (
              select 1 from platform_private.payment_money(p_tenant_id, v_order_id) m
              where m.payment_id <> v_pay.payment_id and m.free > 0
            );
        end if;
      end if;
      if not v_picked and not v_split then
        return jsonb_build_object('ok', false, 'reason', 'refund_exceeds_payment');
      end if;
    end if;
    if v_picked and not v_split and v_amount > v_pay.left_of then
      return jsonb_build_object(
        'ok', false, 'reason', 'refund_exceeds_payment', 'left', v_pay.left_of);
    end if;

    -- 1. Unplaced money: the payment's, or (split) every payment's, oldest
    --    first.
    v_left := v_amount;
    if v_split then
      for v_row in
        select m.payment_id, m.free
        from platform_private.payment_money(p_tenant_id, v_order_id) m
        where m.kind = 'payment' and m.free > 0
        order by m.received_at, m.created_at, m.payment_id
      loop
        exit when v_left = 0;
        v_take := least(v_left, v_row.free);
        v_rows := v_rows || jsonb_build_object(
          'payment_id', v_row.payment_id, 'amount', v_take,
          'parts', platform_private.take_free_parts(v_row.payment_id, v_take),
          'plan', '[]'::jsonb);
        v_left := v_left - v_take;
      end loop;
      -- The rest comes off one payment: the pick, else the latest with that
      -- much left after the rows above.
      if v_left > 0 and not v_picked then
        select m.payment_id, m.amount - m.out_amount as left_of, m.free into v_pay
        from platform_private.payment_money(p_tenant_id, v_order_id) m
        where m.kind = 'payment'
          and m.amount - m.out_amount - coalesce((
            select sum((e.value ->> 'amount')::bigint)
            from jsonb_array_elements(v_rows) e(value)
            where e.value ->> 'payment_id' = m.payment_id::text), 0) >= v_left
        order by m.received_at desc, m.created_at desc, m.payment_id
        limit 1;
        if not found then
          return jsonb_build_object('ok', false, 'reason', 'refund_exceeds_payment');
        end if;
      end if;
    else
      v_take := least(v_left, greatest(v_pay.free, 0));
      if v_take > 0 then
        v_parts := v_parts || platform_private.take_free_parts(v_pay.payment_id, v_take);
        v_left := v_left - v_take;
      end if;
    end if;

    -- 2. The order's credit charges, oldest first.
    if v_left > 0 then
      for v_row in
        select m.charge_id, -m.open as credit
        from platform_private.order_charge_money(p_tenant_id, v_order_id) m
        where m.status <> 'void' and m.total < 0 and m.open < 0
        order by m.created_at, m.charge_id
      loop
        exit when v_left = 0;
        v_take := least(v_left, v_row.credit);
        v_groups := platform_private.charge_split(v_row.charge_id, -v_take);
        v_plan := v_plan || jsonb_build_object(
          'charge_id', v_row.charge_id, 'amount', -v_take, 'groups', v_groups);
        v_parts := v_parts || platform_private.negate_groups(v_groups);
        v_left := v_left - v_take;
      end loop;
    end if;

    -- 3. The payment's own allocations: what the refund takes off paid
    --    charges (owed again).
    if v_left > 0 then
      -- Credit no row above took (on another payment, or a withholding).
      if exists (
        select 1 from platform_private.payment_money(p_tenant_id, v_order_id) m
        where m.payment_id <> v_pay.payment_id
          and m.free - coalesce((
            select sum((e.value ->> 'amount')::bigint)
            from jsonb_array_elements(v_rows) e(value)
            where e.value ->> 'payment_id' = m.payment_id::text), 0) > 0
      ) then
        return jsonb_build_object('ok', false, 'reason', 'refund_credit_first');
      end if;
      if v_charge_id is not null and not exists (
        select 1
        from platform.payment_allocations a
        join platform.payments f on f.id = a.payment_id
        where a.charge_id = v_charge_id and a.tenant_id = p_tenant_id and a.order_id = v_order_id
          and (f.id = v_pay.payment_id
            or (f.kind in ('refund', 'credit_write_off') and f.refunds_payment_id = v_pay.payment_id)
            or (f.kind = 'chargeback' and f.reverses_payment_id = v_pay.payment_id))
        having sum(a.amount) > 0
      ) then
        return jsonb_build_object('ok', false, 'reason', 'invalid_charge');
      end if;
      for v_row in
        select a.charge_id, sum(a.amount)::bigint as held
        from platform.payment_allocations a
        join platform.payments f on f.id = a.payment_id
        join platform.order_charges c on c.id = a.charge_id
        where a.tenant_id = p_tenant_id and a.order_id = v_order_id and c.total > 0
          and (f.id = v_pay.payment_id
            or (f.kind in ('refund', 'credit_write_off') and f.refunds_payment_id = v_pay.payment_id)
            or (f.kind = 'chargeback' and f.reverses_payment_id = v_pay.payment_id))
        group by a.charge_id, c.due_at, c.created_at
        having sum(a.amount) > 0
        order by (a.charge_id = v_charge_id) desc nulls last,
          coalesce(c.due_at, c.created_at) desc, c.created_at desc, a.charge_id desc
      loop
        exit when v_left = 0;
        v_take := least(v_left, v_row.held);
        v_groups := platform_private.charge_split(v_row.charge_id, -v_take);
        v_plan := v_plan || jsonb_build_object(
          'charge_id', v_row.charge_id, 'amount', -v_take, 'groups', v_groups);
        v_parts := v_parts || platform_private.negate_groups(v_groups);
        v_left := v_left - v_take;
        v_owed := v_owed + v_take;
      end loop;
    end if;
    if v_left > 0 then
      -- Not reachable: what is left of a payment is its unplaced money plus
      -- what it holds on charges.
      raise exception 'refund_not_placed' using errcode = 'P0001';
    end if;

    -- Issue 130: no more off paid charges than staff agreed to.
    if v_owed_again is not null and v_owed > v_owed_again then
      return jsonb_build_object('ok', false, 'reason', 'credit_changed', 'owed', v_owed);
    end if;

    -- The one payment's part (steps 1 to 3, or 2 and 3 after a split): on
    -- its row above, or a row of its own after them.
    if v_picked or v_split then
      if v_amount - coalesce((
        select sum((e.value ->> 'amount')::bigint) from jsonb_array_elements(v_rows) e(value)
      ), 0) > 0 then
        select e.ord::integer - 1 into v_at
        from jsonb_array_elements(v_rows) with ordinality e(value, ord)
        where e.value ->> 'payment_id' = v_pay.payment_id::text;
        if v_at is null then
          v_rows := v_rows || jsonb_build_object(
            'payment_id', v_pay.payment_id,
            'amount', v_amount - coalesce((
              select sum((e.value ->> 'amount')::bigint)
              from jsonb_array_elements(v_rows) e(value)), 0),
            'parts', v_parts, 'plan', v_plan);
        else
          v_rows := jsonb_set(v_rows, array[v_at::text], jsonb_build_object(
            'payment_id', v_pay.payment_id,
            'amount', (v_rows -> v_at ->> 'amount')::bigint + v_amount - coalesce((
              select sum((e.value ->> 'amount')::bigint)
              from jsonb_array_elements(v_rows) e(value)), 0),
            'parts', (v_rows -> v_at -> 'parts') || v_parts,
            'plan', (v_rows -> v_at -> 'plan') || v_plan));
        end if;
      end if;
    end if;

    -- One refund row per payment, in the order above: the first with the
    -- request's key, row n with md5(key || ':' || n).
    for v_row in
      select e.value, e.ord::integer as n
      from jsonb_array_elements(v_rows) with ordinality e(value, ord)
      order by e.ord
    loop
      insert into platform.payments (
        tenant_id, order_id, kind, method, amount, currency, refunds_payment_id, provider,
        provider_ref, source, recorded_by, received_at, idempotency_key, receipt_ref, note,
        rate_groups
      )
      values (
        p_tenant_id, v_order_id, 'refund', v_method, (v_row.value ->> 'amount')::bigint,
        v_currency, (v_row.value ->> 'payment_id')::uuid,
        p_refund ->> 'provider', p_refund ->> 'provider_ref', v_source,
        case when p_staff then platform_private.app_uid() end, v_received,
        case when v_row.n = 1 then v_key
          else md5(v_key::text || ':' || v_row.n::text)::uuid end,
        p_refund ->> 'receipt_ref', p_refund ->> 'note',
        platform_private.payment_vat(v_row.value -> 'parts')
      )
      returning id into v_id;
      v_ids := v_ids || v_id;

      insert into platform.payment_allocations (
        tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups
      )
      select p_tenant_id, v_order_id, v_id, (e.value ->> 'charge_id')::uuid,
        (e.value ->> 'amount')::bigint, 'refund', e.value -> 'groups'
      from jsonb_array_elements(v_row.value -> 'plan') with ordinality e(value, ord)
      order by e.ord;
    end loop;

    perform platform_private.apply_order_credit(p_tenant_id, v_order_id);
  end if;

  -- The answer, over every row of this refund (ledger_answer()'s keys, and
  -- payment_ids).
  return (
    select jsonb_build_object(
      'ok', true,
      'payment_id', v_ids[1],
      'payment_ids', to_jsonb(v_ids),
      'order_id', v_order_id,
      'kind', 'refund',
      'amount', sum(p.amount)::bigint,
      'placed', coalesce((
        select sum(a.amount) from platform.payment_allocations a where a.payment_id = any (v_ids)
      ), 0),
      'balance', platform_private.order_balance(p_tenant_id, v_order_id)
    ) || case when v_repeat is not null then jsonb_build_object('repeat', true) else '{}'::jsonb end
    from platform.payments p
    where p.id = any (v_ids) and p.tenant_id = p_tenant_id
  );
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  -- A row with the same provider reference, or the same idempotency key,
  -- written at this instant for another order: everything this call did
  -- is undone, and the next call finds that row.
  when unique_violation then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform_private.record_refund(uuid, jsonb, boolean)
  from public, anon, authenticated;
alter function platform_private.record_refund(uuid, jsonb, boolean) set lock_timeout = '6s';

-- 2. The end check -------------------------------------------------------------------------------
-- A volatile security definer, its settings exactly search_path and the
-- 6-second lock timeout, and EXECUTE for its owner only: no PUBLIC, no anon,
-- no authenticated, no service_role, nobody else (on both stacks).
do $check$
declare
  v_oid oid := to_regprocedure('platform_private.record_refund(uuid,jsonb,boolean)');
begin
  if v_oid is null or not exists (
    select from pg_proc p
    where p.oid = v_oid
      and p.prosecdef
      and p.provolatile = 'v'
      and p.proconfig is not null
      and (select array_agg(c order by c) from unnest(p.proconfig) c)
        = array['lock_timeout=6s', 'search_path=""']
      and p.proacl is not null
      and not exists (
        select from aclexplode(p.proacl) a where a.privilege_type <> 'EXECUTE'
      )
      and (select array_agg(distinct
             case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end)
           from aclexplode(p.proacl) a)
        = array[pg_get_userbyid(p.proowner)]
  ) then
    raise exception 'platform_private.record_refund: not a volatile definer, not pinned, or its grantees changed';
  end if;
end
$check$;
