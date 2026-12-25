-- "Credit card": the bank's terminal on the counter, a way of its own. MONEY.
--
-- Staff note a payment taken on the terminal, and its refund, as `terminal`.
-- Not `card`, which stays a payment a provider has confirmed and which staff
-- can't record (ledger_staff_request(), unchanged). A payment by terminal is
-- no cash: cash_moves() counts `cash` alone, and every other way has its own
-- line in the cash close already, so no cash function changes.
--
-- Only the check of the ways changes, in each place it stands:
-- 1. platform.payments: payments_method_check takes `terminal`; a new check,
--    payments_terminal_check, refuses it on every deposit row.
-- 2. platform_private.ledger_request(): one more way.
-- 3. platform_private.record_refund(): a refund by terminal names one payment
--    (else invalid_request), and that one was taken by terminal (else
--    invalid_payment). For the server too.
-- 4. platform_private.record_deposit(): none by terminal (invalid_request).
-- 5. platform.sales_summary(), platform.sales_rows(): one more way to filter by.
--
-- Every re-created function starts from its newest body, which the guard below
-- compares; docs/platform/credit-card-functions.md lists what changed in each.
-- Owner, settings and rights stay as they were; the end check compares them.
--
-- Locks: no function takes a lock it did not take before (root CLAUDE.md).
-- The migration takes one table lock, on platform.payments, waited for at most
-- 3 seconds and held while the rows there are pass the two checks.
-- Written once for Supabase and Neon. Deploy order: the migration first, then
-- the app, whose screens offer the new way.

-- 0. lock_timeout, and what this migration expects to find --------------------------------------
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
    ('platform_private.ledger_request(jsonb,text[])', 'ddd41dd561f08830b0419f8d6b5b04dc'),
    ('platform_private.record_refund(uuid,jsonb,boolean)', '2b0facff90574325b2f25347e0e2fe80'),
    ('platform_private.record_deposit(uuid,jsonb,boolean)', '87f115e9dba380ae59f9f4e0d244e3f3'),
    ('platform.sales_summary(uuid,jsonb)', '4d7649258e97f4f041cbd4e73edd571c'),
    ('platform.sales_rows(uuid,jsonb,jsonb,integer)', 'd788e05f8a686e097b1fe9b28ba793d6')) f(name, body)
  loop
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.body then
      raise exception 'credit-card: % is not the newest body (md5 %)', v.name,
        coalesce(v_md5, 'none: it is missing');
    end if;
  end loop;
end;
$guard$;

create temporary table credit_card_before on commit drop as
select p.oid, p.prosecdef, p.provolatile, p.proowner, p.proacl::text as acl, p.proconfig
from pg_proc p
where p.oid = any (array[
  to_regprocedure('platform_private.ledger_request(jsonb,text[])'),
  to_regprocedure('platform_private.record_refund(uuid,jsonb,boolean)'),
  to_regprocedure('platform_private.record_deposit(uuid,jsonb,boolean)'),
  to_regprocedure('platform.sales_summary(uuid,jsonb)'),
  to_regprocedure('platform.sales_rows(uuid,jsonb,jsonb,integer)')]);

-- 1. The table ------------------------------------------------------------------------------------
alter table platform.payments
  drop constraint payments_method_check,
  add constraint payments_method_check
    check (method in ('cash', 'transfer', 'card', 'promptpay', 'terminal', 'deposit', 'other')),
  add constraint payments_terminal_check
    check (method is distinct from 'terminal' or kind not in (
      'deposit_in', 'deposit_out', 'deposit_hold', 'deposit_release', 'deposit_capture'));

-- 2. The request ----------------------------------------------------------------------------------
create or replace function platform_private.ledger_request(p_request jsonb, p_extra text[])
returns void
language plpgsql
immutable
set search_path = ''
as $function$
declare
  v_key text;
begin
  if p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in (
      'order_id', 'amount', 'method', 'received_at', 'source', 'provider', 'provider_ref',
      'idempotency_key', 'receipt_ref', 'note'
    ) and v_key <> all (p_extra) then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  for v_key in select unnest(array['method', 'source', 'provider', 'provider_ref',
    'receipt_ref', 'note'])
  loop
    if p_request ? v_key and jsonb_typeof(p_request -> v_key) not in ('string', 'null') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if (p_request ->> 'method') is not null
      and (p_request ->> 'method') not in ('cash', 'transfer', 'card', 'promptpay', 'terminal', 'other')
    or (p_request ->> 'source') is not null
      and (p_request ->> 'source') not in ('staff', 'provider', 'system')
    or ((p_request ->> 'provider') is null) <> ((p_request ->> 'provider_ref') is null)
    or length(p_request ->> 'provider') not between 1 and 60
    or length(p_request ->> 'provider_ref') not between 1 and 200
    or length(p_request ->> 'receipt_ref') not between 1 and 200
    or length(p_request ->> 'note') not between 1 and 2000
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
end;
$function$;

-- 3. A refund -------------------------------------------------------------------------------------
create or replace function platform_private.record_refund(p_tenant_id uuid, p_refund jsonb, p_staff boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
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
  v_status text;
  v_repeat uuid;
  v_pay record;
  -- The one payment of a named or picked refund; null when none is.
  v_pay_id uuid;
  v_picked boolean := false;
  v_split boolean := false;
  v_named boolean;
  v_single boolean;
  v_credit_charges bigint;
  v_left bigint;
  v_take bigint;
  v_need bigint;
  v_x bigint;
  v_owed bigint := 0;
  v_stuck bigint := 0;
  v_groups jsonb;
  v_fit jsonb;
  v_group record;
  v_payers uuid[];
  v_pass integer;
  -- Staff named a payment: each payment judged as if it were the one named.
  v_j integer;
  v_sim_inv jsonb;
  v_sim_left bigint;
  v_fits boolean;
  v_pays boolean;
  v_named_fits boolean := true;
  v_named_pays boolean := true;
  v_best uuid;
  v_best_pays boolean := false;
  v_vat_left jsonb;
  v_i integer;
  -- The order's payments, latest first: what a row may still take of each
  -- (v_room), its unplaced money not yet taken (v_free) and what its
  -- invoice has left, rate by rate (v_inv).
  v_pids uuid[] := '{}';
  v_room bigint[] := '{}';
  v_free bigint[] := '{}';
  v_inv jsonb[] := '{}';
  -- The payments whose allocations step 3 takes, by their place above.
  v_from integer[] := '{}';
  -- One element per refund row: { payment_id, amount, parts, plan, look }.
  v_rows jsonb := '[]'::jsonb;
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
    or (v_payment_id is null and v_method in ('card', 'promptpay', 'terminal'))
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_received := coalesce(v_received, clock_timestamp());

  select o.currency, o.status into v_currency, v_status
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
    -- An archived order is closed for staff; what the server reports is
    -- recorded, and the order is unarchived and flagged (below, once
    -- nothing refuses the refund any more).
    if v_status = 'archived' and p_staff then
      return jsonb_build_object('ok', false, 'reason', 'order_archived');
    end if;
    perform platform_private.apply_order_credit(p_tenant_id, v_order_id);

    -- The order's payments, latest first.
    for v_row in
      select m.payment_id, m.amount - m.out_amount as left_of, m.free
      from platform_private.payment_money(p_tenant_id, v_order_id) m
      where m.kind = 'payment'
      order by m.received_at desc, m.created_at desc, m.payment_id
    loop
      v_pids := array_append(v_pids, v_row.payment_id);
      v_room := array_append(v_room, greatest(v_row.left_of, 0));
      v_free := array_append(v_free, greatest(v_row.free, 0));
      v_inv := array_append(v_inv, platform_private.payment_invoice_left(v_row.payment_id));
    end loop;

    -- The payment: the one named, else one with that much unplaced (oldest
    -- first), else the latest with that much left.
    v_named := v_payment_id is not null;
    v_single := v_named or (p_refund ->> 'provider') is not null;
    if v_named then
      select m.payment_id, m.amount - m.out_amount as left_of, m.free into v_pay
      from platform_private.payment_money(p_tenant_id, v_order_id) m
      where m.payment_id = v_payment_id and m.kind = 'payment';
      if not found then
        return jsonb_build_object('ok', false, 'reason', 'invalid_payment');
      end if;
      -- The terminal gives back only what it took.
      if v_method = 'terminal' and not exists (
        select 1 from platform.payments p
        where p.id = v_payment_id and p.tenant_id = p_tenant_id and p.method = 'terminal'
      ) then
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
    if v_picked then
      v_pay_id := v_pay.payment_id;
    end if;
    if v_picked and not v_split and v_amount > v_pay.left_of then
      return jsonb_build_object(
        'ok', false, 'reason', 'refund_exceeds_payment', 'left', v_pay.left_of);
    end if;

    -- Staff named a payment (the header, 4). Each payment that has the
    -- whole amount left is judged as if it were the one named, the named
    -- one first: its unplaced money, then the credit charges, oldest first.
    -- It fits when its invoice has every rate of every credit charge it
    -- would take; it pays when it paid each of those charges that names
    -- what it credits. Refused only when another payment fits and the named
    -- one does not, or fits without having paid while the other paid.
    if p_staff and v_named then
      for v_j in
        select g.j from generate_subscripts(v_pids, 1) g(j)
        where v_pids[g.j] = v_pay_id or v_room[g.j] >= v_amount
        order by (v_pids[g.j] = v_pay_id) desc, g.j
      loop
        v_sim_inv := v_inv[v_j];
        v_sim_left := v_amount;
        v_fits := true;
        v_pays := true;
        v_take := least(v_sim_left, v_free[v_j], v_room[v_j]);
        if v_take > 0 then
          v_fit := platform_private.refund_fit(
            v_sim_inv, platform_private.take_free_parts(v_pids[v_j], v_take));
          v_sim_inv := v_fit -> 'left';
          v_sim_left := v_sim_left - v_take;
        end if;
        for v_row in
          select m.charge_id, -m.open as credit
          from platform_private.order_charge_money(p_tenant_id, v_order_id) m
          where m.status <> 'void' and m.total < 0 and m.open < 0
          order by m.created_at, m.charge_id
        loop
          exit when v_sim_left = 0;
          v_take := least(v_sim_left, v_row.credit);
          v_payers := array(
            select platform_private.refund_credit_payers(p_tenant_id, v_order_id, v_row.charge_id));
          if cardinality(v_payers) > 0 and v_pids[v_j] <> all (v_payers) then
            v_pays := false;
          end if;
          for v_group in
            select (e.value ->> 'rate_bp')::integer as rate_bp,
              -((e.value ->> 'gross')::bigint) as gross
            from jsonb_array_elements(platform_private.charge_split(v_row.charge_id, -v_take))
              with ordinality e(value, ord)
            order by e.ord
          loop
            if platform_private.refund_rate_left(v_sim_inv, v_group.rate_bp) < v_group.gross then
              v_fits := false;
            end if;
            v_sim_inv := platform_private.refund_fit(
              v_sim_inv,
              jsonb_build_array(jsonb_build_object(
                'rate_bp', v_group.rate_bp, 'gross', v_group.gross::text))) -> 'left';
          end loop;
          v_sim_left := v_sim_left - v_take;
        end loop;
        if v_pids[v_j] = v_pay_id then
          v_named_fits := v_fits;
          v_named_pays := v_pays;
          -- Nothing can be better than the one named.
          exit when v_fits and v_pays;
        elsif v_fits and (v_best is null or (v_pays and not v_best_pays)) then
          v_best := v_pids[v_j];
          v_best_pays := v_pays;
        end if;
      end loop;
      if v_best is not null
        and (not v_named_fits or (not v_named_pays and v_best_pays))
      then
        return jsonb_build_object(
          'ok', false, 'reason', 'refund_other_payment', 'payment_id', v_best);
      end if;
    end if;

    -- 1. Unplaced money: the payment's, or (split) every payment's, oldest
    --    first. Never more than is left of the payment it sits on.
    v_left := v_amount;
    if v_split then
      for v_row in
        select m.payment_id, m.free
        from platform_private.payment_money(p_tenant_id, v_order_id) m
        where m.kind = 'payment' and m.free > 0
        order by m.received_at, m.created_at, m.payment_id
      loop
        exit when v_left = 0;
        v_i := array_position(v_pids, v_row.payment_id);
        v_take := least(v_left, v_free[v_i], v_room[v_i]);
        continue when v_take < 1;
        v_fit := platform_private.refund_fit(
          v_inv[v_i], platform_private.take_free_parts(v_pids[v_i], v_take));
        v_inv[v_i] := v_fit -> 'left';
        v_room[v_i] := v_room[v_i] - v_take;
        v_free[v_i] := v_free[v_i] - v_take;
        v_rows := platform_private.refund_row_add(
          v_rows, v_pids[v_i], v_take, v_fit -> 'parts', '[]'::jsonb,
          (v_fit ->> 'look')::boolean);
        v_left := v_left - v_take;
      end loop;
    else
      v_i := array_position(v_pids, v_pay_id);
      v_take := least(v_left, v_free[v_i], v_room[v_i]);
      if v_take > 0 then
        v_fit := platform_private.refund_fit(
          v_inv[v_i], platform_private.take_free_parts(v_pids[v_i], v_take));
        v_inv[v_i] := v_fit -> 'left';
        v_room[v_i] := v_room[v_i] - v_take;
        v_free[v_i] := v_free[v_i] - v_take;
        v_rows := platform_private.refund_row_add(
          v_rows, v_pids[v_i], v_take, v_fit -> 'parts', '[]'::jsonb,
          (v_fit ->> 'look')::boolean);
        v_left := v_left - v_take;
      end if;
    end if;

    -- 2. The order's credit charges, oldest first: each rate group of the
    --    credit on the payments the rule gives it (the header).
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
        v_payers := array(
          select platform_private.refund_credit_payers(p_tenant_id, v_order_id, v_row.charge_id));
        for v_group in
          select (e.value ->> 'rate_bp')::integer as rate_bp,
            -((e.value ->> 'gross')::bigint) as gross
          from jsonb_array_elements(v_groups) with ordinality e(value, ord)
          order by e.ord
        loop
          v_need := v_group.gross;
          if v_single then
            -- One row, on the payment named (or, with a provider's
            -- reference, picked): where its invoice lacks the rate, by the
            -- end of the rule (refund_fit()), and marked.
            v_i := array_position(v_pids, v_pay_id);
            v_fit := platform_private.refund_fit(
              v_inv[v_i],
              jsonb_build_array(jsonb_build_object(
                'rate_bp', v_group.rate_bp, 'gross', v_need::text)));
            v_inv[v_i] := v_fit -> 'left';
            v_room[v_i] := v_room[v_i] - v_need;
            v_rows := platform_private.refund_row_add(
              v_rows, v_pids[v_i], v_need, v_fit -> 'parts',
              jsonb_build_array(jsonb_build_object(
                'charge_id', v_row.charge_id, 'amount', -v_need,
                'groups', jsonb_build_array(jsonb_build_object(
                  'rate_bp', v_group.rate_bp, 'gross', (-v_need)::text)))),
              (v_fit ->> 'look')::boolean);
            v_need := 0;
          else
            -- Pass 1: a payment that paid the credited charge and has the
            -- whole amount of the rate; 2: each of them for what it has;
            -- 3 and 4: the same over the other payments; 5: the end of the
            -- rule, whatever is left of a payment, its VAT its invoice's.
            for v_pass in 1..5 loop
              exit when v_need = 0;
              for v_i in
                select g.j from generate_subscripts(v_pids, 1) g(j)
                where case
                    when v_pass in (1, 2) then v_pids[g.j] = any (v_payers)
                    when v_pass in (3, 4) then v_pids[g.j] <> all (v_payers)
                    else true
                  end
                order by (v_pids[g.j] = any (v_payers)) desc, g.j
              loop
                exit when v_need = 0;
                v_x := least(
                  platform_private.refund_rate_left(v_inv[v_i], v_group.rate_bp), v_room[v_i]);
                v_x := case
                  when v_pass in (1, 3) then case when v_x >= v_need then v_need else 0 end
                  when v_pass in (2, 4) then least(v_need, greatest(v_x, 0))
                  else least(v_need, v_room[v_i])
                end;
                continue when v_x < 1;
                v_fit := platform_private.refund_fit(
                  v_inv[v_i],
                  jsonb_build_array(jsonb_build_object(
                    'rate_bp', v_group.rate_bp, 'gross', v_x::text)));
                v_inv[v_i] := v_fit -> 'left';
                v_room[v_i] := v_room[v_i] - v_x;
                v_rows := platform_private.refund_row_add(
                  v_rows, v_pids[v_i], v_x, v_fit -> 'parts',
                  jsonb_build_array(jsonb_build_object(
                    'charge_id', v_row.charge_id, 'amount', -v_x,
                    'groups', jsonb_build_array(jsonb_build_object(
                      'rate_bp', v_group.rate_bp, 'gross', (-v_x)::text)))),
                  (v_fit ->> 'look')::boolean);
                v_need := v_need - v_x;
              end loop;
            end loop;
            if v_need > 0 then
              -- Nothing is left of any payment.
              return jsonb_build_object('ok', false, 'reason', 'refund_exceeds_payment');
            end if;
          end if;
        end loop;
        v_left := v_left - v_take;
      end loop;
    end if;

    -- 3. One payment's own allocations: what the refund takes off paid
    --    charges (owed again).
    if v_left > 0 then
      -- Credit no row above took and a refund could take: on a withholding
      -- (no refund takes it), or unplaced on another payment that has
      -- something left.
      if exists (
        select 1 from platform_private.payment_money(p_tenant_id, v_order_id) m
        where m.kind <> 'payment' and m.free > 0
      ) or exists (
        select 1 from generate_subscripts(v_pids, 1) g(j)
        where v_free[g.j] > 0 and v_room[g.j] > 0
      ) then
        return jsonb_build_object('ok', false, 'reason', 'refund_credit_first');
      end if;
      -- Unplaced money that can't leave through its own payment (nothing
      -- is left of it): it pays what this step opens straight back.
      select coalesce(sum(f.free), 0)::bigint into v_stuck from unnest(v_free) f(free);
      -- The payment: the one named or picked; else the latest with that
      -- much left; else, for what the stuck money pays back, each payment,
      -- latest first.
      if v_pay_id is not null and v_room[array_position(v_pids, v_pay_id)] >= v_left then
        v_from := array[array_position(v_pids, v_pay_id)];
      else
        select g.j into v_i from generate_subscripts(v_pids, 1) g(j)
        where v_room[g.j] >= v_left
        order by g.j
        limit 1;
        if found then
          v_from := array[v_i];
        elsif v_left <= v_stuck then
          v_from := array(
            select g.j from generate_subscripts(v_pids, 1) g(j)
            where v_room[g.j] > 0 order by g.j);
        else
          return jsonb_build_object('ok', false, 'reason', 'refund_exceeds_payment');
        end if;
      end if;
      if v_charge_id is not null and cardinality(v_from) = 1 and not exists (
        select 1
        from platform.payment_allocations a
        join platform.payments f on f.id = a.payment_id
        where a.charge_id = v_charge_id and a.tenant_id = p_tenant_id and a.order_id = v_order_id
          and (f.id = v_pids[v_from[1]]
            or (f.kind in ('refund', 'credit_write_off') and f.refunds_payment_id = v_pids[v_from[1]])
            or (f.kind = 'chargeback' and f.reverses_payment_id = v_pids[v_from[1]]))
        having sum(a.amount) > 0
      ) then
        return jsonb_build_object('ok', false, 'reason', 'invalid_charge');
      end if;
      foreach v_i in array v_from loop
        exit when v_left = 0;
        v_need := least(v_left, v_room[v_i]);
        for v_row in
          select a.charge_id, sum(a.amount)::bigint as held
          from platform.payment_allocations a
          join platform.payments f on f.id = a.payment_id
          join platform.order_charges c on c.id = a.charge_id
          where a.tenant_id = p_tenant_id and a.order_id = v_order_id and c.total > 0
            and (f.id = v_pids[v_i]
              or (f.kind in ('refund', 'credit_write_off') and f.refunds_payment_id = v_pids[v_i])
              or (f.kind = 'chargeback' and f.reverses_payment_id = v_pids[v_i]))
          group by a.charge_id, c.due_at, c.created_at
          having sum(a.amount) > 0
          order by (a.charge_id = v_charge_id) desc nulls last,
            coalesce(c.due_at, c.created_at) desc, c.created_at desc, a.charge_id desc
        loop
          exit when v_need = 0;
          v_take := least(v_need, v_row.held);
          v_groups := platform_private.charge_split(v_row.charge_id, -v_take);
          v_fit := platform_private.refund_fit(
            v_inv[v_i], platform_private.negate_groups(v_groups));
          v_inv[v_i] := v_fit -> 'left';
          v_room[v_i] := v_room[v_i] - v_take;
          v_rows := platform_private.refund_row_add(
            v_rows, v_pids[v_i], v_take, v_fit -> 'parts',
            jsonb_build_array(jsonb_build_object(
              'charge_id', v_row.charge_id, 'amount', -v_take, 'groups', v_groups)),
            (v_fit ->> 'look')::boolean);
          v_need := v_need - v_take;
          v_left := v_left - v_take;
          v_owed := v_owed + v_take;
        end loop;
      end loop;
    end if;
    if v_left > 0 then
      -- Not reachable: what is left of a payment is its unplaced money plus
      -- what it holds on charges.
      raise exception 'refund_not_placed' using errcode = 'P0001';
    end if;

    -- Issue 130: no more off paid charges than staff agreed to. What the
    -- stuck money pays straight back is not owed again.
    v_owed := greatest(v_owed - v_stuck, 0);
    if v_owed_again is not null and v_owed > v_owed_again then
      return jsonb_build_object('ok', false, 'reason', 'credit_changed', 'owed', v_owed);
    end if;

    if v_status = 'archived' then
      perform platform_private.unarchive_for_ledger(v_order_id);
    end if;

    -- One refund row per payment, in the order above: the first with the
    -- request's key, row n with md5(key || ':' || n).
    for v_row in
      select e.value, e.ord::integer as n
      from jsonb_array_elements(v_rows) with ordinality e(value, ord)
      order by e.ord
    loop
      -- Each row is on another payment, so what a row's invoice has left is
      -- not changed by the rows before it.
      v_vat_left := platform_private.payment_vat_left((v_row.value ->> 'payment_id')::uuid);
      insert into platform.payments (
        tenant_id, order_id, kind, method, amount, currency, refunds_payment_id, provider,
        provider_ref, source, recorded_by, received_at, idempotency_key, receipt_ref, note,
        rate_groups, invoice_left, vat_from_invoice
      )
      values (
        p_tenant_id, v_order_id, 'refund', v_method, (v_row.value ->> 'amount')::bigint,
        v_currency, (v_row.value ->> 'payment_id')::uuid,
        p_refund ->> 'provider', p_refund ->> 'provider_ref', v_source,
        case when p_staff then platform_private.app_uid() end, v_received,
        case when v_row.n = 1 then v_key
          else md5(v_key::text || ':' || v_row.n::text)::uuid end,
        p_refund ->> 'receipt_ref', p_refund ->> 'note',
        platform_private.refund_vat(v_vat_left, v_row.value -> 'parts'), v_vat_left,
        coalesce((v_row.value ->> 'look')::boolean, false)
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

-- 4. A deposit ------------------------------------------------------------------------------------
create or replace function platform_private.record_deposit(p_tenant_id uuid, p_deposit jsonb, p_staff boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_order_id uuid;
  v_kind text;
  v_amount bigint;
  v_method text;
  v_received timestamptz;
  v_source text;
  v_source_id uuid;
  v_currency text;
  v_repeat uuid;
  v_from record;
  v_left bigint;
  v_balance bigint;
  v_groups jsonb;
  v_id uuid;
  v_answer jsonb;
  v_status text;
  v_hold_ends timestamptz;
  v_cancel_reason text;
  v_after_hold boolean := false;
begin
  perform platform_private.ledger_request(p_deposit, array['kind', 'deposit_source_id']);
  v_order_id := platform_private.json_uuid(p_deposit, 'order_id', 'invalid_request');
  v_kind := p_deposit ->> 'kind';
  v_amount := platform_private.json_whole(p_deposit, 'amount', 'invalid_request');
  v_method := p_deposit ->> 'method';
  v_received := platform_private.json_time(p_deposit, 'received_at', 'invalid_request');
  v_source := case when p_staff then 'staff' else p_deposit ->> 'source' end;
  v_source_id := platform_private.json_uuid(p_deposit, 'deposit_source_id', 'invalid_request');
  if v_order_id is null or v_amount is null or v_amount < 1
    or v_kind is null or v_kind not in (
      'deposit_in', 'deposit_out', 'deposit_hold', 'deposit_release', 'deposit_capture')
    or (v_kind in ('deposit_in', 'deposit_out', 'deposit_hold') and v_method is null)
    or (v_kind in ('deposit_release', 'deposit_capture') and v_method is not null)
    -- The bank's terminal never holds a deposit.
    or v_method = 'terminal'
    or (v_kind in ('deposit_in', 'deposit_hold')) <> (v_source_id is null)
    or v_source is null or (not p_staff and v_source = 'staff')
    or (v_received is null and not p_staff)
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_received := coalesce(v_received, clock_timestamp());

  select o.currency, o.status, o.hold_expires_at, o.cancel_reason
  into v_currency, v_status, v_hold_ends, v_cancel_reason
  from platform.orders o
  where o.id = v_order_id and o.tenant_id = p_tenant_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  v_repeat := platform_private.ledger_repeat(p_tenant_id, v_order_id, array[v_kind], p_deposit);
  if v_repeat is not null then
    v_answer := platform_private.ledger_answer(p_tenant_id, v_repeat, true);
    if v_kind = 'deposit_capture' then
      -- The answer is the payment the capture became.
      select platform_private.ledger_answer(p_tenant_id, p.id, true)
        || jsonb_build_object('capture_id', v_repeat)
      into v_answer
      from platform.payments p
      where p.capture_id = v_repeat;
    end if;
    return v_answer;
  end if;

  -- An archived order is closed for staff, whichever way the deposit moves;
  -- what the server reports is recorded, and the order is unarchived and
  -- flagged (below, once nothing refuses the deposit any more).
  if v_status = 'archived' and p_staff then
    return jsonb_build_object('ok', false, 'reason', 'order_archived');
  end if;

  -- A new deposit on a hold that has run out: the vehicle is free for the next
  -- customer. Staff are refused, with nothing written; the hold itself is
  -- settled by the next order function (it frees units, which needs the stock
  -- locks, and this function holds the order's row alone). What the server
  -- reports is money that has moved: recorded and flagged, also when the order
  -- was canceled as expired meanwhile.
  -- One given back, released or kept is money the shop has already: not asked.
  if v_kind in ('deposit_in', 'deposit_hold') then
    if v_status = 'new' and v_hold_ends <= clock_timestamp() then
      if p_staff then
        return jsonb_build_object('ok', false, 'reason', 'hold_expired');
      end if;
      v_after_hold := true;
    elsif v_status = 'canceled' and v_cancel_reason = 'expired' and not p_staff then
      v_after_hold := true;
    end if;
  end if;

  if v_source_id is not null then
    select d.id, d.kind into v_from
    from platform.payments d
    where d.id = v_source_id and d.tenant_id = p_tenant_id and d.order_id = v_order_id
      and d.kind in ('deposit_in', 'deposit_hold');
    -- Money is returned, a hold is released; either can be kept.
    if not found
      or (v_kind = 'deposit_out' and v_from.kind <> 'deposit_in')
      or (v_kind = 'deposit_release' and v_from.kind <> 'deposit_hold')
    then
      return jsonb_build_object('ok', false, 'reason', 'invalid_deposit');
    end if;
    v_left := platform_private.deposit_left(v_source_id);
    if v_amount > v_left then
      return jsonb_build_object('ok', false, 'reason', 'deposit_exceeded', 'left', v_left);
    end if;
  end if;

  if v_kind = 'deposit_capture' and p_staff then
    perform platform_private.apply_order_credit(p_tenant_id, v_order_id);
    v_balance := platform_private.order_balance(p_tenant_id, v_order_id);
    if v_amount > greatest(v_balance, 0) then
      return jsonb_build_object(
        'ok', false, 'reason', 'overpayment', 'open', greatest(v_balance, 0));
    end if;
  end if;

  if v_status = 'archived' then
    perform platform_private.unarchive_for_ledger(v_order_id);
  end if;

  -- VAT on a deposit is the shop's setting (decision 42): on receipt, at
  -- the default rate; or none.
  if platform_private.deposit_needs_tax_invoice(p_tenant_id, v_kind) then
    v_groups := platform_private.payment_vat(jsonb_build_array(jsonb_build_object(
      'rate_bp', platform_private.default_tax_rate(p_tenant_id), 'gross', v_amount::text)));
  end if;

  if v_after_hold then
    update platform.orders o set money_after_hold_at = clock_timestamp() where o.id = v_order_id;
  end if;

  insert into platform.payments (
    tenant_id, order_id, kind, method, amount, currency, deposit_source_id, provider,
    provider_ref, source, recorded_by, received_at, idempotency_key, receipt_ref, note,
    rate_groups
  )
  values (
    p_tenant_id, v_order_id, v_kind, v_method, v_amount, v_currency, v_source_id,
    p_deposit ->> 'provider', p_deposit ->> 'provider_ref', v_source,
    case when p_staff then platform_private.app_uid() end, v_received,
    platform_private.json_uuid(p_deposit, 'idempotency_key', 'invalid_request'),
    p_deposit ->> 'receipt_ref', p_deposit ->> 'note', v_groups
  )
  returning id into v_id;

  if v_kind <> 'deposit_capture' then
    return platform_private.ledger_answer(p_tenant_id, v_id, false)
      || case when v_after_hold then jsonb_build_object('after_hold', true) else '{}'::jsonb end;
  end if;

  -- The kept deposit's payment. Overpayment was judged above for staff; a
  -- provider's capture is recorded whatever is open.
  v_answer := platform_private.record_payment(
    p_tenant_id,
    jsonb_build_object(
      'order_id', v_order_id, 'amount', v_amount,
      'received_at', to_char(v_received at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
      || case when p_staff then '{}'::jsonb else jsonb_build_object('source', v_source) end
      || case when p_deposit ? 'note'
        then jsonb_build_object('note', p_deposit -> 'note') else '{}'::jsonb end,
    p_staff,
    v_id);
  if (v_answer ->> 'ok')::boolean is not true then
    -- The capture must not stand without its payment.
    raise exception 'capture_not_recorded: %', v_answer ->> 'reason' using errcode = 'P0001';
  end if;
  return v_answer || jsonb_build_object('capture_id', v_id);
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

-- 5. The sales reports ----------------------------------------------------------------------------
create or replace function platform.sales_summary(p_tenant_id uuid, p_filters jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_key text;
  v_text text;
  v_dates date[] := '{}';
  v_location_id uuid;
  v_recorded_by uuid;
  v_method text;
  v_currency text;
  v_answer jsonb;
begin
  if p_tenant_id is null or p_filters is null or jsonb_typeof(p_filters) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if not platform_private.has_role(p_tenant_id, platform_private.report_roles()) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  for v_key in select jsonb_object_keys(p_filters) loop
    if v_key not in ('from', 'to', 'compare_from', 'compare_to', 'location_id', 'method',
      'recorded_by')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  foreach v_key in array array['from', 'to', 'compare_from', 'compare_to'] loop
    v_text := p_filters ->> v_key;
    if jsonb_typeof(p_filters -> v_key) is distinct from 'string'
      or v_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    begin
      v_dates := v_dates || v_text::date;
    exception when datetime_field_overflow or invalid_datetime_format then
      raise exception 'invalid_request' using errcode = '22023';
    end;
  end loop;
  if v_dates[2] - v_dates[1] not between 0 and 365
    or v_dates[4] - v_dates[3] not between 0 and 365
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_location_id := platform_private.json_uuid(p_filters, 'location_id', 'invalid_request');
  v_recorded_by := platform_private.json_uuid(p_filters, 'recorded_by', 'invalid_request');
  v_method := p_filters ->> 'method';
  if coalesce(jsonb_typeof(p_filters -> 'method'), 'null') not in ('string', 'null')
    or v_method not in ('cash', 'transfer', 'card', 'promptpay', 'terminal', 'deposit',
      'other')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
  if v_location_id is not null and not exists (
    select 1 from platform.locations l where l.tenant_id = p_tenant_id and l.id = v_location_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  with moves as materialized (
    select p.period, m.order_id, m.day, m.line, m.method, m.sales, m.deposits, m.credit_kept,
      m.tax_withheld, m.vat
    from (values (1, v_dates[1], v_dates[2]), (2, v_dates[3], v_dates[4])) p(period, first, last)
    cross join lateral platform_private.sales_moves(
      p_tenant_id, p.first, p.last, v_location_id) m
    where (v_method is null or m.method = v_method)
      and (v_recorded_by is null or m.who = v_recorded_by)
  ),
  -- Few rows from here on: one per period, day, line and method.
  parts as materialized (
    select m.period, m.day, m.line, m.method, count(*) as n, sum(m.sales) as sales,
      sum(m.deposits) as deposits, sum(m.credit_kept) as credit_kept,
      sum(m.tax_withheld) as tax_withheld, sum(m.vat) as vat
    from moves m
    group by m.period, m.day, m.line, m.method
  ),
  paid as (
    select m.period, count(distinct m.order_id) as orders
    from moves m
    where m.line in ('payment', 'kept_from_deposit', 'kept_from_hold')
    group by m.period
  ),
  totals as (
    select w.period, coalesce(sum(p.sales), 0) as sales,
      jsonb_build_object(
        'from', v_dates[2 * w.period - 1], 'to', v_dates[2 * w.period],
        'rows', coalesce(sum(p.n), 0), 'sales', coalesce(sum(p.sales), 0),
        'vat', coalesce(sum(p.vat), 0),
        'before_vat', coalesce(sum(p.sales), 0) - coalesce(sum(p.vat), 0),
        'orders_paid', coalesce((select o.orders from paid o where o.period = w.period), 0),
        'deposits', coalesce(sum(p.deposits), 0),
        'credit_kept', coalesce(sum(p.credit_kept), 0),
        'tax_withheld', coalesce(sum(p.tax_withheld), 0)) as figures
    from (values (1), (2)) w(period)
    left join parts p on p.period = w.period
    group by w.period
  ),
  -- The period itself, by line and method.
  lines as (
    select p.line, p.method, sum(p.sales) as sales, sum(p.deposits) as deposits
    from parts p
    where p.period = 1
    group by p.line, p.method
  )
  select jsonb_build_object(
    'ok', true,
    'currency', v_currency,
    'filters', jsonb_build_object(
      'location_id', v_location_id, 'method', v_method, 'recorded_by', v_recorded_by),
    'filtered', num_nonnulls(v_location_id, v_method, v_recorded_by) > 0,
    'totals', (select t.figures from totals t where t.period = 1),
    'compare', (select t.figures from totals t where t.period = 2),
    'change', (select sum(case t.period when 1 then t.sales else -t.sales end) from totals t),
    'by_method', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'method', b.method, 'received', b.received, 'refunded', b.refunded, 'net', b.net)
          order by b.method), '[]')
      from (
        select l.method, coalesce(sum(l.sales) filter (where l.line = 'payment'), 0) as received,
          coalesce(-sum(l.sales) filter (where l.line = 'refund'), 0) as refunded,
          sum(l.sales) as net
        from lines l
        where l.line in ('payment', 'refund')
        group by l.method
      ) b),
    'kept', (
      select jsonb_build_object(
        'from_deposits', coalesce(sum(l.sales) filter (where l.line = 'kept_from_deposit'), 0),
        'from_holds', coalesce(sum(l.sales) filter (where l.line = 'kept_from_hold'), 0))
      from lines l),
    'bank', (
      select jsonb_build_object(
        'taken_back', coalesce(-sum(l.sales) filter (where l.line = 'chargeback'), 0),
        'returned', coalesce(sum(l.sales) filter (where l.line <> 'chargeback'), 0),
        'net', coalesce(sum(l.sales), 0))
      from lines l
      where l.line in ('chargeback', 'chargeback_returned', 'refund_returned')),
    'deposits', (
      select jsonb_build_object(
        'taken', coalesce(sum(l.deposits) filter (where l.line = 'deposit_taken'), 0),
        'given_back', coalesce(-sum(l.deposits) filter (where l.line = 'deposit_given_back'), 0),
        'returned', coalesce(sum(l.deposits) filter (where l.line = 'deposit_returned'), 0),
        'kept', coalesce(-sum(l.deposits) filter (where l.line = 'deposit_kept'), 0),
        'by_method', (
          select coalesce(jsonb_agg(jsonb_build_object(
              'method', b.method, 'taken', b.taken, 'given_back', b.given_back)
              order by b.method), '[]')
          from (
            select x.method,
              coalesce(sum(x.deposits) filter (where x.line = 'deposit_taken'), 0) as taken,
              coalesce(-sum(x.deposits) filter (where x.line = 'deposit_given_back'), 0)
                as given_back
            from lines x
            where x.line in ('deposit_taken', 'deposit_given_back')
            group by x.method
          ) b))
      from lines l),
    'by_day', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'day', b.day, 'rows', b.n, 'sales', b.sales, 'vat', b.vat) order by b.day), '[]')
      from (
        select p.day, sum(p.n) as n, sum(p.sales) as sales, sum(p.vat) as vat
        from parts p where p.period = 1 group by p.day
      ) b),
    'by_month', (
      select coalesce(jsonb_agg(jsonb_build_object(
          'month', b.month, 'rows', b.n, 'sales', b.sales, 'vat', b.vat) order by b.month), '[]')
      from (
        select to_char(p.day, 'YYYY-MM') as month, sum(p.n) as n, sum(p.sales) as sales,
          sum(p.vat) as vat
        from parts p where p.period = 1 group by 1
      ) b))
  into v_answer;
  return v_answer;
end;
$function$;

create or replace function platform.sales_rows(
  p_tenant_id uuid,
  p_filters jsonb,
  p_cursor jsonb default null,
  p_limit integer default 50
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_key text;
  v_text text;
  v_dates date[] := '{}';
  v_location_id uuid;
  v_recorded_by uuid;
  v_method text;
  v_at timestamptz;
  v_id uuid;
  v_first date;
  v_last date;
  v_newest timestamptz;
  v_days integer := 0;
  v_width integer := 4;
  v_page jsonb := '[]';
  v_found integer;
  v_answer jsonb;
begin
  if p_tenant_id is null or p_filters is null or jsonb_typeof(p_filters) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if not platform_private.has_role(p_tenant_id, platform_private.report_roles()) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  -- The filters, as sales_summary() checks them (sales-rows.test.ts sends
  -- both the same ones).
  for v_key in select jsonb_object_keys(p_filters) loop
    if v_key not in ('from', 'to', 'compare_from', 'compare_to', 'location_id', 'method',
      'recorded_by')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  foreach v_key in array array['from', 'to', 'compare_from', 'compare_to'] loop
    v_text := p_filters ->> v_key;
    if jsonb_typeof(p_filters -> v_key) is distinct from 'string'
      or v_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    begin
      v_dates := v_dates || v_text::date;
    exception when datetime_field_overflow or invalid_datetime_format then
      raise exception 'invalid_request' using errcode = '22023';
    end;
  end loop;
  if v_dates[2] - v_dates[1] not between 0 and 365
    or v_dates[4] - v_dates[3] not between 0 and 365
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_location_id := platform_private.json_uuid(p_filters, 'location_id', 'invalid_request');
  v_recorded_by := platform_private.json_uuid(p_filters, 'recorded_by', 'invalid_request');
  v_method := p_filters ->> 'method';
  if coalesce(jsonb_typeof(p_filters -> 'method'), 'null') not in ('string', 'null')
    or v_method not in ('cash', 'transfer', 'card', 'promptpay', 'terminal', 'deposit',
      'other')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  -- The page.
  if p_limit is null or p_limit not between 1 and 1000 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if p_cursor is not null and jsonb_typeof(p_cursor) <> 'null' then
    if jsonb_typeof(p_cursor) <> 'object' or p_cursor - array['at', 'id'] <> '{}'::jsonb then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_at := platform_private.json_time(p_cursor, 'at', 'invalid_request');
    v_id := platform_private.json_uuid(p_cursor, 'id', 'invalid_request');
    if v_at is null or v_id is null then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;

  if v_location_id is not null and not exists (
    select 1 from platform.locations l where l.tenant_id = p_tenant_id and l.id = v_location_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- No calendar date is more than a day past the date in UTC.
  v_last := least(v_dates[2], coalesce((v_at at time zone 'UTC')::date + 1, v_dates[2]));
  loop
    -- Where the next row can be at all. A row keeps its own method and
    -- person whatever it counts for; its day and place are not judged here.
    select max(p.received_at) into v_newest
    from platform.payments p
    where p.tenant_id = p_tenant_id
      and p.received_at >= (v_dates[1] - 2)::timestamp at time zone 'UTC'
      and p.received_at < (v_last + 3)::timestamp at time zone 'UTC'
      and (v_at is null or p.received_at <= v_at)
      and (v_method is null or p.method = v_method)
      and (v_recorded_by is null or p.recorded_by = v_recorded_by);
    exit when v_newest is null;
    v_last := least(v_last, (v_newest at time zone 'UTC')::date + 1);
    exit when v_last < v_dates[1];
    v_first := greatest(v_dates[1], v_last - v_width);
    -- Of these days, at most what a whole page can take.
    select v_page || coalesce(jsonb_agg(to_jsonb(x)), '[]') into v_page
    from (
      select m.*
      from platform_private.sales_moves(p_tenant_id, v_first, v_last, v_location_id) m
      where (v_method is null or m.method = v_method)
        and (v_recorded_by is null or m.who = v_recorded_by)
        and (v_at is null or (m.at, m.payment_id) < (v_at, v_id))
      order by m.at desc, m.payment_id desc
      limit p_limit + 1
    ) x;
    exit when v_first <= v_dates[1];
    -- An earlier day at a place far behind UTC can hold a later time than
    -- v_first's own at another place: only what is past all of those is
    -- sure to come next.
    select count(*) into v_found
    from jsonb_array_elements(v_page) e
    where (e.value ->> 'at')::timestamptz >= (v_first + 1)::timestamp at time zone 'UTC';
    exit when v_found > p_limit;
    -- As many days as the rows still wanted should take, and half as many
    -- again, going by the days read; all that are left when they had none.
    v_days := v_days + v_last - v_first + 1;
    v_found := jsonb_array_length(v_page);
    v_width := case when v_found = 0 then 366
      else least(366, 4 + (v_days::bigint * (p_limit + 1) * 3) / (v_found * 2)) end;
    v_last := v_first - 1;
  end loop;
  select coalesce(jsonb_agg(x.value order by x.at desc, x.id desc), '[]'), count(*)
    into v_page, v_found
  from (
    select e.value, (e.value ->> 'at')::timestamptz as at, (e.value ->> 'payment_id')::uuid as id
    from jsonb_array_elements(v_page) e
    order by 2 desc, 3 desc
    limit p_limit + 1
  ) x;

  select jsonb_build_object(
    'ok', true,
    'rows', coalesce(jsonb_agg(r.entry order by r.n) filter (where r.n <= p_limit), '[]'),
    'next', case when v_found > p_limit then
      (jsonb_agg(jsonb_build_object('at', r.entry -> 'at', 'id', r.entry -> 'payment_id'))
        filter (where r.n = p_limit)) -> 0 end)
    into v_answer
  from (
    select e.n, jsonb_build_object(
      'payment_id', m.payment_id,
      'order_id', m.order_id,
      'order_number', o.number,
      'customer_id', o.customer_id,
      'customer_name', c.full_name,
      'at', to_char(m.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'day', m.day,
      'location_id', m.location_id,
      'location_name', l.name,
      'timezone', l.timezone,
      'entered_at', to_char(m.entered_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'entered_day', platform_private.cash_business_date(m.entered_at, l.timezone),
      'line', m.line,
      'method', m.method,
      'is_sale', m.sales <> 0,
      'amount', m.sales + m.deposits + m.credit_kept + m.tax_withheld,
      'sales', m.sales,
      'deposits', m.deposits,
      'credit_kept', m.credit_kept,
      'tax_withheld', m.tax_withheld,
      'vat', m.vat,
      'before_vat', m.sales - m.vat,
      'recorded_by', m.who,
      'recorded_by_name', platform_private.person_name(m.who),
      -- What of this row's own money was placed on extra charges typed by
      -- staff (20270101002950), by reason: a name for the row, in no figure.
      'extra_charges', coalesce((
        select jsonb_agg(jsonb_build_object('reason', x.reason, 'amount', x.amount)
          order by x.reason)
        from (
          select s.reason, sum(a.amount) as amount
          from platform.payment_allocations a
          join platform.staff_charges s
            on s.tenant_id = p_tenant_id and s.charge_id = a.charge_id
          where a.payment_id = m.payment_id and a.tenant_id = p_tenant_id
          group by s.reason
          having sum(a.amount) <> 0
        ) x), '[]')) as entry
    from jsonb_array_elements(v_page) with ordinality e(value, n)
    cross join lateral jsonb_to_record(e.value) as m(
      payment_id uuid, order_id uuid, day date, location_id uuid, at timestamptz,
      entered_at timestamptz, line text, method text, sales bigint, deposits bigint,
      credit_kept bigint, tax_withheld bigint, vat bigint, who uuid)
    left join platform.orders o on o.tenant_id = p_tenant_id and o.id = m.order_id
    left join platform.customers c on c.tenant_id = p_tenant_id and c.id = o.customer_id
    left join platform.locations l on l.tenant_id = p_tenant_id and l.id = m.location_id
  ) r;
  return v_answer;
end;
$function$;

-- 6. The end check --------------------------------------------------------------------------------
do $check$
begin
  -- The re-created functions: their bodies alone changed.
  if (
    select count(*) from pg_proc p
    join credit_card_before b on b.oid = p.oid
    where p.prosecdef = b.prosecdef and p.provolatile = b.provolatile
      and p.proowner = b.proowner and p.proacl::text is not distinct from b.acl
      and array(select unnest(p.proconfig) order by 1)
        = array(select unnest(b.proconfig) order by 1)
  ) <> 5 then
    raise exception 'credit-card: a re-created function is not what it was apart from its body';
  end if;
  if (
    select count(*) from pg_constraint c
    where c.conrelid = 'platform.payments'::regclass and c.convalidated
      and c.conname in ('payments_method_check', 'payments_terminal_check')
  ) <> 2 then
    raise exception 'credit-card: a check of platform.payments is missing or not validated';
  end if;
end;
$check$;
