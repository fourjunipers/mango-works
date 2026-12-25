-- A REFUND ON A PAID ORDER, IN ONE STEP: platform.refund_order(). MONEY.
-- (one-order-page.md, section 16, part R; Mark, 25 Dec 2026.)
--
-- An order of 750.00 is paid, staff give 200.00 back. Until now the 200.00
-- was owed again: record_refund() takes the money off the paid charge, which
-- "no longer reads as settled". From here, in one call and one transaction:
-- the refund is recorded by record_refund() as it is, a credit line of the
-- same 200.00 is stored on the order, and the credit closes the very charge
-- the refund opened. The order costs 550.00, 550.00 is paid, nothing is owed.
--
-- It adds two functions and changes none. It calls
-- platform_private.record_refund(), store_charges() and apply_order_credit()
-- and copies none of their rules.
--
-- WHAT IS LOWERED. What is paid too much (unplaced money and open credit
-- charges) goes first, by record_refund()'s own order; only what the refund
-- takes off paid charges lowers the order: the amount less the credit, never
-- below 0. The window sends what it showed ("lowers"); if the database works
-- out another number, nothing is stored (credit_changed, with the number).
--
-- AN OLD SCREEN. The window also sends what the order costs as it showed it
-- ("total"). It is compared under the order's row, after the look for a
-- request sent again: 200.00 refunded on one tablet and pressed again on
-- another, whose window still shows 750.00, is refused (credit_changed, with
-- the new numbers), at the same moment too. (Mark, 25 Dec 2026.)
-- It sends what is paid too much as well ("credit"), compared with it: of
-- 500.00 paid too much, 200.00 given back moves neither "lowers" nor "total".
--
-- THE CREDIT CHARGE. kind 'difference', below 0, one credit line for each
-- charge and VAT rate the refund rows came off, the amounts turned round. Its
-- lines name no bike and no period, so no later change of the order re-prices
-- it. Its VAT is the refund rows' own: a row that only lowers gives its VAT
-- rate by rate exactly; a row that also gave back money paid too much gives
-- the share of its VAT that the lowered part is of its gross, half up; where
-- a row's VAT follows its invoice (vat_from_invoice, the rate is not on the
-- row), the formula's. snapshot.refund holds the key, the refund rows, the
-- lines and what each bike's part is (in proportion to the bike's lines on
-- the charge, for the profit per vehicle).
--
-- THE VERY CHARGE. apply_order_credit() sets a credit against the OLDEST
-- open charge. Month 2 is paid, a helmet of 300.00 on month 1 is open, 200.00
-- comes off month 2: the credit would close 200.00 of the helmet and leave
-- month 2 open. The same with one charge that holds two VAT rates, partly
-- paid: the credit would fill the rates in another proportion than the refund
-- emptied them. So after the charge is stored, what is open is compared with
-- what was open before the call, charge by charge and rate by rate. Where it
-- differs, what the trigger did with the new credit is undone in rows (a
-- credit_applied row that names the one it undoes, as apply_order_credit()
-- itself undoes one) and the credit is set against each charge it came off,
-- with the refund's own rates. If what is open is still not what it was,
-- everything is undone (open_changed).
--
-- THE PAYMENTS. One call of record_refund() when one payment can give the
-- whole amount back. Otherwise: one call for what is paid too much, then one
-- call for each payment, the one the request names first, then the newest,
-- each with a key made from the request's (md5(key || ':call:' || n)), so a
-- repeat finds them all. A KEPT DEPOSIT (a payment made from a deposit) is
-- never chosen by the function to lower the order: that takes its money only
-- when the request names that payment. What was paid too much is another
-- matter: it goes back wherever it sits, a kept deposit included, as
-- record_refund() gives it back today.
--
-- BY CREDIT CARD, the bank's terminal (method 'terminal', 20270101003740).
-- record_refund()'s rule: the request names the payment, that payment came by
-- the terminal, and it gives back no more than it has left. One call for that
-- one payment, never spread. Money paid too much is under the same rule: when
-- it sits on another payment, or belongs to one, nothing is stored
-- (terminal_credit_elsewhere): it is given back first, by its own way.
--
-- Locks (root CLAUDE.md, the payments ledger): the order's row, `for no key
-- update`, first and once; the functions it calls ask for it again and have
-- it. Then ledger rows and the charge (class 3.9). No advisory lock and no
-- other row. Papers: the refund rows are rows of platform.payments, so
-- payments_paper makes a credit note or a refund receipt for each at the end
-- of the transaction, and a paper that fails never fails the refund. Nothing
-- about papers is here; the answer names the paper each row is due.
--
-- Who may call: a signed-in member who may refund (staff_may('refund')). Not
-- the server: a card refund is the payment chats' part. It takes no price
-- from the caller (the credit is worked out here from the refund's own rows),
-- so it is not one of the price-writing functions.
--
-- p_request:
--   { "order_id", "amount", "method" (cash, transfer, terminal, other),
--     "lowers", "total", "credit", "idempotency_key", "note"?, "payment_id"? (needed by
--     terminal), "received_at"? }
--
-- Answers { ok: true, order_id, amount, lowered, credit_refunded, charge_id
-- (the credit charge, or null), payment_id, payment_ids, refunds: [{
-- payment_id, refunds_payment_id, amount, method, vat, paper_due, paper }],
-- total, paid, open, credit, balance }, with "repeat": true for the same
-- request sent again. "paper" is null in a first answer: papers are made when
-- the transaction ends.
--
-- Or { ok: false, reason }, with NOTHING stored:
--   not_allowed, idempotency_key_required, not_found, try_again;
--   key_reused              the key is in the ledger with another amount or
--                           way, or on another order or kind of row;
--   order_archived;
--   invalid_payment         payment_id is no payment of this order, or the
--                           way is terminal and it did not come by it;
--   refund_exceeds_payment  more than can be given back, with "left";
--   credit_changed          the order does not cost what the window showed, or
--                           another sum is paid too much, or the lowering is
--                           another, with "lowers", "credit"
--                           and "total" as they are now;
--   terminal_credit_elsewhere  by terminal, and what is paid too much does
--                           not belong to the payment named, with "credit";
--   open_changed            what is open could not be kept as it was
--                           (record_refund()'s own credit_changed too: it
--                           carries other figures than the one above);
--   whatever record_refund() refuses with, its other fields included
--   (refund_other_payment, refund_credit_first, ...), and a refusal that
--   store_charges() raises (charge_rules_changed).
-- Raised: invalid_request (22023), for a request that could not have come
-- from our own code.

-- 0. What this migration expects to find ---------------------------------------------------------
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in select * from (values
    ('platform_private.record_refund(uuid,jsonb,boolean)', 'af7c99710b7daeee84ee7fadde85d5ff'),
    ('platform_private.apply_order_credit(uuid,uuid)', '61ab839f5badaffe78f7dbbef3bab0d2'),
    ('platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean,text[])',
      '35bc2d651c585a10eccae4666dc07b83')) f(name, body)
  loop
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.body then
      raise exception 'refund-order: % is not the body this was written against (md5 %)',
        v.name, v_md5;
    end if;
  end loop;
end;
$guard$;

-- 1. What is open, charge by charge and rate by rate ---------------------------------------------
-- Every charge of the order that is owed (not void, above 0) with what each
-- of its rate groups still has open: [{ charge_id, rate_bp, open }], settled
-- groups left out, in a fixed order, so two readings are equal exactly when
-- nothing moved. A read: no lock.
create function platform_private.order_open_parts(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  select coalesce(jsonb_agg(
    jsonb_build_object('charge_id', c.id, 'rate_bp', p.rate_bp, 'open', p.gross - p.placed)
    order by c.id, p.rate_bp nulls last), '[]'::jsonb)
  from platform.order_charges c
  cross join lateral platform_private.charge_parts(c.id) p
  where c.tenant_id = p_tenant_id and c.order_id = p_order_id
    and c.status <> 'void' and c.total > 0 and p.gross - p.placed <> 0;
$function$;

revoke all on function platform_private.order_open_parts(uuid, uuid)
  from public, anon, authenticated, service_role;

-- 2. refund_order() ------------------------------------------------------------------------------
create function platform.refund_order(p_tenant_id uuid, p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_order_id uuid;
  v_amount bigint;
  v_lowers bigint;
  v_shown bigint;
  v_shown_credit bigint;
  v_total bigint;
  v_method text;
  v_key uuid;
  v_named uuid;
  v_currency text;
  v_status text;
  v_rules jsonb;
  v_first record;
  v_payments integer;
  v_ids uuid[] := '{}';
  v_repeat boolean := false;
  v_before jsonb;
  v_credit bigint;
  v_lowering bigint;
  v_avail bigint;
  v_shared jsonb;
  v_answer jsonb;
  v_refusal jsonb;
  v_calls integer := 0;
  v_steer boolean;
  v_chunk boolean := false;
  v_cand record;
  v_left bigint;
  v_x bigint;
  v_lines jsonb;
  v_lowered bigint := 0;
  v_vat bigint;
  v_charge_id uuid;
  v_row record;
  v_id uuid;
  v_money jsonb;
begin
  -- 1. Who, and what is asked.
  if platform_private.ledger_caller(p_tenant_id) is distinct from 'staff'
    or not platform_private.staff_may(p_tenant_id, 'refund')
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_request is null or jsonb_typeof(p_request) <> 'object'
    or p_request - array['order_id', 'amount', 'method', 'lowers', 'idempotency_key', 'note',
      'payment_id', 'received_at', 'total', 'credit'] <> '{}'::jsonb
    or jsonb_typeof(p_request -> 'method') is distinct from 'string'
    or (p_request ->> 'method') not in ('cash', 'transfer', 'terminal', 'other')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  perform platform_private.ledger_staff_request(p_request - array['lowers', 'total', 'credit']);
  perform platform_private.ledger_request(p_request - array['lowers', 'total', 'credit'], array['payment_id']);
  v_order_id := platform_private.json_uuid(p_request, 'order_id', 'invalid_request');
  v_amount := platform_private.json_whole(p_request, 'amount', 'invalid_request');
  v_lowers := platform_private.json_whole(p_request, 'lowers', 'invalid_request');
  v_shown := platform_private.json_whole(p_request, 'total', 'invalid_request');
  v_shown_credit := platform_private.json_whole(p_request, 'credit', 'invalid_request');
  v_method := p_request ->> 'method';
  v_named := platform_private.json_uuid(p_request, 'payment_id', 'invalid_request');
  v_key := platform_private.json_uuid(p_request, 'idempotency_key', 'invalid_request');
  if v_order_id is null or v_amount is null or v_amount < 1 or v_lowers is null
    or v_shown is null or v_shown_credit is null
    or (v_method = 'terminal' and v_named is null)
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  -- A double click, or a retry after a lost answer, must never give the
  -- money back twice.
  if v_key is null then
    return jsonb_build_object('ok', false, 'reason', 'idempotency_key_required');
  end if;

  -- 2. The order's row, first and once.
  select o.currency, o.status,
    coalesce(o.charge_rules, platform_private.shop_charge_rules(p_tenant_id))
  into v_currency, v_status, v_rules
  from platform.orders o
  where o.id = v_order_id and o.tenant_id = p_tenant_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- SENT AGAIN? Under the row, so a second call has waited for the first and
  -- finds it: every row the first call wrote, by the keys it gave them (call
  -- n: the key, then md5(key || ':call:' || n); inside a call
  -- record_refund()'s own md5(call key || ':' || n)).
  select p.id, p.order_id, p.kind into v_first
  from platform.payments p
  where p.tenant_id = p_tenant_id and p.idempotency_key = v_key;
  if found then
    if v_first.order_id <> v_order_id or v_first.kind <> 'refund' then
      return jsonb_build_object('ok', false, 'reason', 'key_reused');
    end if;
    select count(*)::integer into v_payments
    from platform.payments x
    where x.tenant_id = p_tenant_id and x.order_id = v_order_id and x.kind = 'payment';
    select coalesce(array_agg(p.id order by c.j, n.n), '{}') into v_ids
    from generate_series(1, v_payments + 1) c(j)
    cross join lateral (
      select case when c.j = 1 then v_key
        else md5(v_key::text || ':call:' || c.j::text)::uuid end as call_key
    ) k
    cross join generate_series(1, v_payments + 1) n(n)
    join platform.payments p
      on p.tenant_id = p_tenant_id and p.order_id = v_order_id and p.kind = 'refund'
      and p.idempotency_key = case when n.n = 1 then k.call_key
        else md5(k.call_key::text || ':' || n.n::text)::uuid end;
    -- The same key with other money is no repeat.
    if (select sum(p.amount) from platform.payments p where p.id = any (v_ids))
        is distinct from v_amount
      or exists (
        select 1 from platform.payments p
        where p.id = any (v_ids) and p.method is distinct from v_method)
    then
      return jsonb_build_object('ok', false, 'reason', 'key_reused');
    end if;
    v_repeat := true;
    select c.id, -c.total into v_charge_id, v_lowered
    from platform.order_charges c
    where c.tenant_id = p_tenant_id and c.order_id = v_order_id and c.kind = 'difference'
      and c.snapshot -> 'refund' ->> 'key' = v_key::text;
    v_lowered := coalesce(v_lowered, 0);
  else
    if v_status = 'archived' then
      return jsonb_build_object('ok', false, 'reason', 'order_archived');
    end if;
    if v_named is not null and not exists (
      select 1 from platform.payments p
      where p.id = v_named and p.tenant_id = p_tenant_id and p.order_id = v_order_id
        and p.kind = 'payment' and (v_method <> 'terminal' or p.method = 'terminal'))
    then
      return jsonb_build_object('ok', false, 'reason', 'invalid_payment');
    end if;

    -- 3. What is open is noted, once any credit there is has been applied
    -- (every ledger function starts so). The lowering: the amount, less what
    -- is paid too much, never below 0.
    perform platform_private.apply_order_credit(p_tenant_id, v_order_id);
    v_before := platform_private.order_open_parts(p_tenant_id, v_order_id);
    v_credit := (platform_private.order_money_core(p_tenant_id, v_order_id) ->> 'credit')::bigint;
    v_lowering := greatest(v_amount - v_credit, 0);
    -- An old screen: the order does not cost what the window showed, or not
    -- the same is paid too much. Another
    -- refund, or a change of the order, was stored since; the same press must
    -- not give the money back a second time. (A request sent again is
    -- answered above and never comes here.)
    select coalesce(sum(c.total), 0)::bigint into v_total
    from platform.order_charges c
    where c.tenant_id = p_tenant_id and c.order_id = v_order_id and c.status <> 'void';
    if v_total <> v_shown or v_credit <> v_shown_credit then
      return jsonb_build_object('ok', false, 'reason', 'credit_changed',
        'lowers', v_lowering, 'credit', v_credit, 'total', v_total);
    end if;
    -- What can be given back: what is left of every payment; of the kept
    -- deposits that are not named, only what is paid too much, be it money on
    -- no charge or an open credit charge. By terminal: what is left of the
    -- one payment named.
    select coalesce(sum(r.room) filter (where r.chosen), 0)::bigint
      + case when v_method = 'terminal' then 0 else least(
        coalesce(sum(r.room) filter (where not r.chosen), 0),
        coalesce(sum(least(r.free, r.room)) filter (where not r.chosen), 0) + (
          select coalesce(sum(-c.open), 0)
          from platform_private.order_charge_money(p_tenant_id, v_order_id) c
          where c.status <> 'void' and c.total < 0 and c.open < 0))::bigint end
    into v_avail
    from (
      select greatest(m.amount - m.out_amount, 0) as room, greatest(m.free, 0) as free,
        case when v_method = 'terminal' then p.id = v_named
          else p.capture_id is null or p.id is not distinct from v_named end as chosen
      from platform_private.payment_money(p_tenant_id, v_order_id) m
      join platform.payments p on p.id = m.payment_id
      where m.kind = 'payment'
    ) r;
    if v_amount > v_avail then
      return jsonb_build_object(
        'ok', false, 'reason', 'refund_exceeds_payment', 'left', v_avail);
    end if;
    if v_lowering <> v_lowers then
      return jsonb_build_object(
        'ok', false, 'reason', 'credit_changed', 'lowers', v_lowering, 'credit', v_credit,
        'total', v_total);
    end if;

    -- One time for every row, read once: midnight never falls between them.
    v_shared := p_request - array['lowers', 'total', 'credit', 'amount', 'payment_id', 'idempotency_key'];
    if (v_shared ->> 'received_at') is null then
      v_shared := v_shared || jsonb_build_object('received_at',
        to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
    end if;

    -- ALL OR NOTHING: a refusal is raised, so this block undoes whatever was
    -- written before it.
    begin
      -- 4. The refund, by the function of today. The function steers the
      -- payment only when it must: a payment is named, or a kept deposit has
      -- money left that record_refund() would pick by itself.
      -- By terminal there is nothing to steer: the one payment, or nothing.
      v_steer := v_method <> 'terminal' and v_lowering > 0 and (v_named is not null or exists (
        select 1
        from platform_private.payment_money(p_tenant_id, v_order_id) m
        join platform.payments p on p.id = m.payment_id
        where m.kind = 'payment' and p.capture_id is not null and m.amount - m.out_amount > 0));
      if not v_steer then
        v_answer := platform_private.record_refund(
          p_tenant_id,
          v_shared || jsonb_strip_nulls(jsonb_build_object(
            'amount', v_amount, 'payment_id', v_named, 'owed_again', v_lowering,
            'idempotency_key', v_key)),
          true);
        if (v_answer ->> 'ok')::boolean is true then
          v_calls := 1;
          v_ids := array(select jsonb_array_elements_text(v_answer -> 'payment_ids')::uuid);
        elsif v_method = 'terminal' then
          -- Never spread. What is paid too much sits on another payment, or
          -- another payment paid what it is credited for.
          v_refusal := case
            when v_answer ->> 'reason' in ('refund_credit_first', 'refund_other_payment')
              then jsonb_build_object(
                'ok', false, 'reason', 'terminal_credit_elsewhere', 'credit', v_credit)
            else v_answer end;
          raise exception 'refused' using errcode = 'RFO01';
        elsif v_lowering > 0 and v_answer ->> 'reason' = 'refund_exceeds_payment' then
          -- No one payment has that much left: one call for each.
          v_chunk := true;
        else
          v_refusal := v_answer;
          raise exception 'refused' using errcode = 'RFO01';
        end if;
      else
        select m.payment_id, m.amount - m.out_amount as room into v_cand
        from platform_private.payment_money(p_tenant_id, v_order_id) m
        join platform.payments p on p.id = m.payment_id
        where m.kind = 'payment' and m.amount - m.out_amount > 0
          and (p.capture_id is null or p.id = v_named)
        order by (p.id = v_named) desc nulls last,
          m.received_at desc, m.created_at desc, m.payment_id
        limit 1;
        if found and v_cand.room >= v_amount then
          v_answer := platform_private.record_refund(
            p_tenant_id,
            v_shared || jsonb_build_object(
              'amount', v_amount, 'payment_id', v_cand.payment_id, 'owed_again', v_lowering,
              'idempotency_key', v_key),
            true);
          if (v_answer ->> 'ok')::boolean is true then
            v_calls := 1;
            v_ids := array(select jsonb_array_elements_text(v_answer -> 'payment_ids')::uuid);
          elsif v_answer ->> 'reason' in ('refund_credit_first', 'refund_exceeds_payment')
            or (v_answer ->> 'reason' = 'refund_other_payment' and v_named is null)
          then
            v_chunk := true;
          else
            v_refusal := v_answer;
            raise exception 'refused' using errcode = 'RFO01';
          end if;
        else
          v_chunk := true;
        end if;
      end if;

      if v_chunk then
        -- What is paid too much first, as record_refund() finds it.
        if v_amount - v_lowering > 0 then
          v_answer := platform_private.record_refund(
            p_tenant_id,
            v_shared || jsonb_build_object(
              'amount', v_amount - v_lowering, 'owed_again', 0, 'idempotency_key', v_key),
            true);
          if (v_answer ->> 'ok')::boolean is not true then
            v_refusal := v_answer;
            raise exception 'refused' using errcode = 'RFO01';
          end if;
          v_calls := 1;
          v_ids := array(select jsonb_array_elements_text(v_answer -> 'payment_ids')::uuid);
        end if;
        -- Then the lowering: the payment named first, then the newest; a
        -- kept deposit only when it is the one named.
        v_left := v_lowering;
        for v_cand in
          select m.payment_id
          from platform_private.payment_money(p_tenant_id, v_order_id) m
          join platform.payments p on p.id = m.payment_id
          where m.kind = 'payment' and (p.capture_id is null or p.id = v_named)
          order by (p.id = v_named) desc nulls last,
            m.received_at desc, m.created_at desc, m.payment_id
        loop
          exit when v_left = 0;
          -- What is left of it now, after the calls before.
          select least(v_left, m.amount - m.out_amount) into v_x
          from platform_private.payment_money(p_tenant_id, v_order_id) m
          where m.payment_id = v_cand.payment_id;
          continue when v_x is null or v_x < 1;
          v_answer := platform_private.record_refund(
            p_tenant_id,
            v_shared || jsonb_build_object(
              'amount', v_x, 'payment_id', v_cand.payment_id, 'owed_again', v_x,
              'idempotency_key', case when v_calls = 0 then v_key
                else md5(v_key::text || ':call:' || (v_calls + 1)::text)::uuid end),
            true);
          if (v_answer ->> 'ok')::boolean is not true then
            v_refusal := v_answer;
            raise exception 'refused' using errcode = 'RFO01';
          end if;
          v_calls := v_calls + 1;
          v_ids := v_ids
            || array(select jsonb_array_elements_text(v_answer -> 'payment_ids')::uuid);
          v_left := v_left - v_x;
        end loop;
        if v_left > 0 then
          v_refusal := jsonb_build_object(
            'ok', false, 'reason', 'refund_exceeds_payment', 'left', v_amount - v_left);
          raise exception 'refused' using errcode = 'RFO01';
        end if;
      end if;

      -- 5. The credit lines: what the refund rows took off paid charges, by
      -- charge and rate, with the rows' own VAT (the header).
      with al as (
        select a.payment_id as row_id, a.charge_id, (e.value ->> 'rate_bp')::integer as rate_bp,
          (-sum((e.value ->> 'gross')::bigint))::bigint as gross
        from platform.payment_allocations a
        join platform.order_charges c on c.id = a.charge_id and c.total > 0
        cross join lateral jsonb_array_elements(a.rate_groups) e(value)
        where a.tenant_id = p_tenant_id and a.order_id = v_order_id
          and a.payment_id = any (v_ids) and a.reason = 'refund'
        group by a.payment_id, a.charge_id, (e.value ->> 'rate_bp')::integer
        having sum((e.value ->> 'gross')::bigint) <> 0
      ),
      row_rate as (
        select al.row_id, al.rate_bp, sum(al.gross)::bigint as gross
        from al group by al.row_id, al.rate_bp
      ),
      row_vat as (
        select r.row_id, r.rate_bp, r.gross,
          case
            when r.rate_bp is null or r.rate_bp = 0 then 0::bigint
            when g.gross = r.gross then g.vat
            when g.gross > r.gross then round(g.vat::numeric * r.gross / g.gross)::bigint
            else (
              select (e.value ->> 'vat')::bigint
              from jsonb_array_elements(platform_private.payment_vat(jsonb_build_array(
                jsonb_build_object('rate_bp', r.rate_bp, 'gross', r.gross::text)))) e(value))
          end as vat
        from row_rate r
        left join lateral (
          select sum((e.value ->> 'gross')::bigint)::bigint as gross,
            sum((e.value ->> 'vat')::bigint)::bigint as vat
          from platform.payments p
          cross join lateral jsonb_array_elements(coalesce(p.rate_groups, '[]'::jsonb)) e(value)
          where p.id = r.row_id
            and (e.value ->> 'rate_bp')::integer is not distinct from r.rate_bp
        ) g on true
      ),
      shared as (
        select al.row_id, al.charge_id, al.rate_bp, al.gross, v.vat as row_vat,
          floor(v.vat::numeric * al.gross / v.gross)::bigint as share,
          row_number() over (
            partition by al.row_id, al.rate_bp order by al.gross desc, al.charge_id) as rank
        from al
        join row_vat v on v.row_id = al.row_id and v.rate_bp is not distinct from al.rate_bp
      ),
      part as (
        select s.charge_id, s.rate_bp, s.gross,
          s.share + case when s.rank = 1
            then s.row_vat - sum(s.share) over (partition by s.row_id, s.rate_bp)
            else 0 end as vat
        from shared s
      ),
      line as (
        select p.charge_id, p.rate_bp, sum(p.gross)::bigint as gross, sum(p.vat)::bigint as vat
        from part p group by p.charge_id, p.rate_bp
      )
      select coalesce(jsonb_agg(
        jsonb_build_object('charge_id', l.charge_id, 'rate_bp', l.rate_bp,
          'gross', l.gross, 'vat', l.vat)
        order by coalesce(c.due_at, c.created_at), c.created_at, c.id, l.rate_bp nulls last),
        '[]'::jsonb)
      into v_lines
      from line l
      join platform.order_charges c on c.id = l.charge_id;

      select coalesce(sum((e.value ->> 'gross')::bigint), 0)::bigint,
        coalesce(sum((e.value ->> 'vat')::bigint), 0)::bigint
      into v_lowered, v_vat
      from jsonb_array_elements(v_lines) e(value);

      -- What the rows took off paid charges is exactly what is open now and
      -- was not before, charge by charge and rate by rate, and no more than
      -- the window showed. (Money that could not leave through its own
      -- payment and paid a charge straight back would make it differ.)
      if v_lowered > v_lowering or exists (
        select 1
        from (
          select (e.value ->> 'charge_id')::uuid as charge_id,
            (e.value ->> 'rate_bp')::integer as rate_bp, (e.value ->> 'open')::bigint as open
          from jsonb_array_elements(
            platform_private.order_open_parts(p_tenant_id, v_order_id)) e(value)
          union all
          select (e.value ->> 'charge_id')::uuid, (e.value ->> 'rate_bp')::integer,
            -((e.value ->> 'open')::bigint)
          from jsonb_array_elements(v_before) e(value)
          union all
          select (e.value ->> 'charge_id')::uuid, (e.value ->> 'rate_bp')::integer,
            -((e.value ->> 'gross')::bigint)
          from jsonb_array_elements(v_lines) e(value)
        ) u
        group by u.charge_id, u.rate_bp
        having sum(u.open) <> 0)
      then
        v_refusal := jsonb_build_object('ok', false, 'reason', 'open_changed');
        raise exception 'refused' using errcode = 'RFO01';
      end if;

      if v_lowered > 0 then
        perform platform_private.store_charges(
          p_tenant_id, v_order_id, v_currency,
          jsonb_build_array(jsonb_build_object(
            'kind', 'difference',
            'priced_at', v_shared ->> 'received_at',
            'total', -v_lowered,
            'tax_total', -v_vat,
            'rate_groups', (
              select coalesce(jsonb_agg(
                jsonb_build_object('rate_bp', g.rate_bp, 'gross', -g.gross,
                  'net', -(g.gross - g.vat), 'vat', -g.vat)
                order by g.rate_bp), '[]'::jsonb)
              from (
                select (e.value ->> 'rate_bp')::integer as rate_bp,
                  sum((e.value ->> 'gross')::bigint)::bigint as gross,
                  sum((e.value ->> 'vat')::bigint)::bigint as vat
                from jsonb_array_elements(v_lines) e(value)
                where (e.value ->> 'rate_bp') is not null
                group by (e.value ->> 'rate_bp')::integer
              ) g),
            'snapshot', jsonb_build_object(
              'charge_rules', v_rules,
              'refund', jsonb_build_object(
                'key', v_key,
                'payment_ids', to_jsonb(v_ids),
                'amount', v_amount,
                'lowered', v_lowered,
                'lines', v_lines,
                -- Each bike's part: in proportion to its lines on the charge,
                -- rounded down, the units left over to the largest remainders.
                'rentals', (
                  with lowered as (
                    select (e.value ->> 'charge_id')::uuid as charge_id,
                      sum((e.value ->> 'gross')::bigint)::numeric as amount
                    from jsonb_array_elements(v_lines) e(value)
                    group by (e.value ->> 'charge_id')::uuid
                  ),
                  w as (
                    select l.charge_id, l.rental_id,
                      greatest(sum(l.amount + case when l.tax_inclusive is false
                        then l.tax_amount else 0 end), 0)::numeric as weight
                    from platform.order_lines l
                    join lowered d on d.charge_id = l.charge_id
                    group by l.charge_id, l.rental_id
                  ),
                  t as (
                    select w.charge_id, w.rental_id, w.weight, d.amount,
                      sum(w.weight) over (partition by w.charge_id) as total
                    from w join lowered d on d.charge_id = w.charge_id
                  ),
                  s as (
                    select t.charge_id, t.rental_id, t.amount,
                      div(t.amount * t.weight, t.total) as share,
                      mod(t.amount * t.weight, t.total) as remainder
                    from t where t.total > 0 and t.weight > 0
                  ),
                  r as (
                    select s.charge_id, s.rental_id, s.share,
                      row_number() over (
                        partition by s.charge_id order by s.remainder desc, s.rental_id) as rank,
                      s.amount - sum(s.share) over (partition by s.charge_id) as left_over
                    from s
                  )
                  select coalesce(jsonb_agg(
                    jsonb_build_object('charge_id', r.charge_id, 'rental_id', r.rental_id,
                      'amount', (r.share + case when r.rank <= r.left_over then 1 else 0 end)::bigint)
                    order by r.charge_id, r.rental_id), '[]'::jsonb)
                  from r)))
              || coalesce((
                select jsonb_build_object('non_taxable', -sum((e.value ->> 'gross')::bigint))
                from jsonb_array_elements(v_lines) e(value)
                where (e.value ->> 'rate_bp') is null
                having sum((e.value ->> 'gross')::bigint) <> 0), '{}'::jsonb),
            'lines', (
              select jsonb_agg(
                jsonb_strip_nulls(jsonb_build_object(
                  'kind', 'credit',
                  'amount', -((e.value ->> 'gross')::bigint),
                  'tax_amount', -((e.value ->> 'vat')::bigint),
                  'tax_rate_bp', (e.value ->> 'rate_bp')::integer,
                  'tax_inclusive', true,
                  'snapshot', jsonb_build_object('refund_of_charge', e.value ->> 'charge_id')))
                order by e.ord)
              from jsonb_array_elements(v_lines) with ordinality e(value, ord)))),
          null::uuid[], 0, true, array['difference']);
        select c.id into strict v_charge_id
        from platform.order_charges c
        where c.tenant_id = p_tenant_id and c.order_id = v_order_id and c.kind = 'difference'
          and c.snapshot -> 'refund' ->> 'key' = v_key::text;

        -- 6 and 7. The ledger's trigger has set the credit against the oldest
        -- open charge. Where that leaves anything open that was not, or
        -- closed that was open: undone in rows, and set against the very
        -- charges the refund came off, with the refund's own rates.
        if platform_private.order_open_parts(p_tenant_id, v_order_id) is distinct from v_before
          or exists (
            select 1 from platform_private.order_charge_money(p_tenant_id, v_order_id) m
            where m.charge_id = v_charge_id and m.open <> 0)
        then
          for v_row in
            select p.id, p.amount
            from platform.payments p
            where p.tenant_id = p_tenant_id and p.order_id = v_order_id
              and p.kind = 'credit_applied' and p.reverses_payment_id is null
              and not exists (
                select 1 from platform.payments r where r.reverses_payment_id = p.id)
              and exists (
                select 1 from platform.payment_allocations a
                where a.payment_id = p.id and a.charge_id = v_charge_id)
            order by p.created_at, p.id
          loop
            insert into platform.payments (
              tenant_id, order_id, kind, amount, currency, reverses_payment_id, source, received_at
            )
            values (
              p_tenant_id, v_order_id, 'credit_applied', v_row.amount, v_currency, v_row.id,
              'system', clock_timestamp()
            )
            returning id into v_id;
            insert into platform.payment_allocations (
              tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups
            )
            select p_tenant_id, v_order_id, v_id, a.charge_id, -a.amount, 'transfer',
              platform_private.negate_groups(a.rate_groups)
            from platform.payment_allocations a
            where a.payment_id = v_row.id;
          end loop;
          for v_row in
            select (e.value ->> 'charge_id')::uuid as charge_id,
              sum((e.value ->> 'gross')::bigint)::bigint as amount,
              jsonb_agg(jsonb_build_object('rate_bp', e.value -> 'rate_bp',
                'gross', e.value ->> 'gross') order by e.ord) as groups
            from jsonb_array_elements(v_lines) with ordinality e(value, ord)
            group by (e.value ->> 'charge_id')::uuid
            order by min(e.ord)
          loop
            insert into platform.payments (
              tenant_id, order_id, kind, amount, currency, source, received_at
            )
            values (
              p_tenant_id, v_order_id, 'credit_applied', v_row.amount, v_currency, 'system',
              clock_timestamp()
            )
            returning id into v_id;
            insert into platform.payment_allocations (
              tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups
            )
            values
              (p_tenant_id, v_order_id, v_id, v_charge_id, -v_row.amount, 'transfer',
                platform_private.negate_groups(v_row.groups)),
              (p_tenant_id, v_order_id, v_id, v_row.charge_id, v_row.amount, 'transfer',
                v_row.groups);
          end loop;
        end if;
      end if;

      -- BEFORE THE STEP ENDS: what is open on the order is what it was, and
      -- the credit is used up. If not, nothing is stored.
      if platform_private.order_open_parts(p_tenant_id, v_order_id) is distinct from v_before
        or exists (
          select 1 from platform_private.order_charge_money(p_tenant_id, v_order_id) m
          where m.charge_id = v_charge_id and m.open <> 0)
      then
        v_refusal := jsonb_build_object('ok', false, 'reason', 'open_changed');
        raise exception 'refused' using errcode = 'RFO01';
      end if;
    exception
      when sqlstate 'RFO01' then
        -- record_refund()'s own credit_changed carries "owed", not the
        -- figures the window reads under that name.
        if v_refusal ->> 'reason' = 'credit_changed' then
          return jsonb_build_object('ok', false, 'reason', 'open_changed');
        end if;
        return v_refusal;
      -- What store_charges() refuses by raising (charge_rules_changed).
      when sqlstate 'P0001' then
        return jsonb_build_object('ok', false, 'reason', sqlerrm);
    end;
  end if;

  -- 8. The answer, the same for a first call and a repeat: read from what is
  -- stored.
  v_money := platform_private.order_money_core(p_tenant_id, v_order_id);
  return jsonb_build_object(
      'ok', true,
      'order_id', v_order_id,
      'amount', (select sum(p.amount)::bigint from platform.payments p where p.id = any (v_ids)),
      'lowered', v_lowered,
      'credit_refunded',
        (select sum(p.amount)::bigint from platform.payments p where p.id = any (v_ids))
          - v_lowered,
      'charge_id', v_charge_id,
      'payment_id', v_ids[1],
      'payment_ids', to_jsonb(v_ids),
      'refunds', (
        select jsonb_agg(
          jsonb_build_object(
            'payment_id', p.id,
            'refunds_payment_id', p.refunds_payment_id,
            'amount', p.amount,
            'method', p.method,
            'vat', coalesce((
              select sum((e.value ->> 'vat')::bigint)
              from jsonb_array_elements(coalesce(p.rate_groups, '[]'::jsonb)) e(value)), 0),
            'paper_due', platform_private.paper_due(p_tenant_id, p.id),
            'paper', (
              select jsonb_build_object('id', d.id, 'kind', d.kind, 'code', d.code)
              from platform.documents d
              where d.tenant_id = p_tenant_id and d.payment_id = p.id and d.status = 'issued'
              order by d.created_at desc, d.id
              limit 1))
          order by array_position(v_ids, p.id))
        from platform.payments p
        where p.id = any (v_ids)),
      'total', coalesce((
        select sum(c.total) from platform.order_charges c
        where c.tenant_id = p_tenant_id and c.order_id = v_order_id and c.status <> 'void'), 0),
      'paid', v_money -> 'paid',
      'open', v_money -> 'open',
      'credit', v_money -> 'credit',
      'balance', v_money -> 'balance')
    || case when v_repeat then jsonb_build_object('repeat', true) else '{}'::jsonb end;
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.refund_order(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.refund_order(uuid, jsonb) to authenticated;

-- 3. The end check -------------------------------------------------------------------------------
-- Who owns the two and runs them, their settings and who may call them, and
-- that the functions refund_order() calls are still nobody's to call but
-- their owner's.
do $check$
declare
  v_name text;
begin
  if not exists (
    select from pg_proc p
    where p.oid = to_regprocedure('platform.refund_order(uuid,jsonb)')
      and p.prosecdef and p.provolatile = 'v'
      -- Its owner is the ledger's own: it runs with the cores' rights.
      and p.proowner = (
        select c.proowner from pg_proc c
        where c.oid = to_regprocedure('platform_private.record_refund(uuid,jsonb,boolean)'))
      and array(select unnest(p.proconfig) order by 1)
        = array['lock_timeout=6s', 'search_path=""']
      and p.proacl is not null
      and array(
        select a.grantee::regrole::text || ' ' || a.privilege_type || ' ' || a.is_grantable
        from aclexplode(p.proacl) a
        where a.grantee <> p.proowner
        order by 1)
        = array['authenticated EXECUTE false']
  ) then
    raise exception 'refund_order(): missing, not pinned, or executable by someone it should not be';
  end if;
  if not exists (
    select from pg_proc p
    where p.oid = to_regprocedure('platform_private.order_open_parts(uuid,uuid)')
      and p.prosecdef and p.provolatile = 's' and p.proconfig = array['search_path=""']
      and p.proowner = (
        select c.proowner from pg_proc c
        where c.oid = to_regprocedure('platform_private.record_refund(uuid,jsonb,boolean)'))
      and p.proacl is not null
      and not exists (select from aclexplode(p.proacl) a where a.grantee <> p.proowner)
  ) then
    raise exception 'order_open_parts(): missing, not a pinned stable definer, or not its owner''s alone';
  end if;
  foreach v_name in array array[
    'platform_private.record_refund(uuid,jsonb,boolean)',
    'platform_private.apply_order_credit(uuid,uuid)',
    'platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean,text[])']
  loop
    if not exists (
      select from pg_proc p
      where p.oid = to_regprocedure(v_name) and p.prosecdef and p.proacl is not null
        and not exists (
          select from aclexplode(p.proacl) a where a.grantee <> p.proowner)
    ) then
      raise exception '%: missing, or not its owner''s alone', v_name;
    end if;
  end loop;
end
$check$;
