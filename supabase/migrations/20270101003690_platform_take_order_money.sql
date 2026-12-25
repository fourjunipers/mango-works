-- THE RENTAL AND ITS DEPOSIT IN ONE CALL: platform.take_order_money(). MONEY.
--
-- Staff take a rental and its deposit in one window. With two calls
-- (record_payment(), record_deposit()), a second answer that is lost leaves
-- half of it stored. This function stores both or neither.
--
-- It adds one function and changes none. It calls the ledger's two cores,
-- platform_private.record_payment() and platform_private.record_deposit(),
-- and copies none of their rules: a change there is a change here.
--
-- Locks (root CLAUDE.md, the payments ledger): the order's row, `for no key
-- update`, first and once; the cores ask for it again and have it. No
-- advisory lock and no other row. It is taken outside the inner block that
-- undoes a refused call, so it is never given back half-way.
--
-- Papers: two rows of platform.payments, so payments_paper makes one each at
-- the end of the transaction, both counters in their order
-- (issue_payment_paper(), 20270101003220). Nothing about papers is here.

-- p_request:
--   { "order_id", "method", "received_at"?, "note"?, "source"? (the server's),
--     "rental":  { "amount", "idempotency_key" }?,
--     "deposit": { "amount", "idempotency_key" }? }
-- One part or both; a part that is null is not sent. "note", "received_at"
-- and "source" go on each row.
--
-- Answers { ok: true, order_id, balance, rental?, deposit? }, each part as
-- its core answered it (payment_id, amount, ...), and "repeat": true when the
-- same request was stored before.
--
-- Or { ok: false, reason }, with NOTHING stored:
--   not_allowed, not_found, try_again   about the call;
-- and, naming the "part" it is about:
--   idempotency_key_required;
--   key_reused   the part's key is in the ledger, and this is not the whole
--                request sent again. "stored": true when the row is exactly
--                this part (so the OTHER part is the one not stored), false
--                when it is something else (another amount, way, order or
--                kind of row);
--   invalid_request   an amount that is none, or a way the part doesn't take;
--   whatever else the part's core refuses with, its other fields included
--   (overpayment with "open", order_archived, ...).
-- Raised, as the two functions do: invalid_request (22023) for a request that
-- could not have come from our own code.
create function platform.take_order_money(p_tenant_id uuid, p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_caller text := platform_private.ledger_caller(p_tenant_id);
  v_order_id uuid;
  v_shared jsonb;
  v_part text;
  v_parts text[] := '{}';
  v_key uuid;
  v_keys uuid[] := '{}';
  v_amount bigint;
  v_row record;
  v_known integer := 0;
  v_reused jsonb;
  v_answer jsonb;
  v_refusal jsonb;
  v_done jsonb := '{}'::jsonb;
begin
  if v_caller is null then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  -- The request as a whole. What the two parts share is checked by the
  -- cores' own checks; here only that nothing else is in it, so that no part
  -- and no caller can name a kind, an order or a provider of its own.
  if p_request is null or jsonb_typeof(p_request) <> 'object'
    or p_request - array['order_id', 'method', 'received_at', 'note', 'source',
      'rental', 'deposit'] <> '{}'::jsonb
    or jsonb_typeof(p_request -> 'method') is distinct from 'string'
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_order_id := platform_private.json_uuid(p_request, 'order_id', 'invalid_request');
  v_shared := p_request - array['rental', 'deposit'];
  if v_caller = 'staff' then
    perform platform_private.ledger_staff_request(v_shared);
  end if;
  foreach v_part in array array['rental', 'deposit'] loop
    continue when coalesce(jsonb_typeof(p_request -> v_part), 'null') = 'null';
    if jsonb_typeof(p_request -> v_part) <> 'object'
      or (p_request -> v_part) - array['amount', 'idempotency_key'] <> '{}'::jsonb
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_parts := v_parts || v_part;
  end loop;
  if v_order_id is null or cardinality(v_parts) = 0 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_part := null;

  -- A key each: a double click, or a retry after a lost answer, must never
  -- take the money twice.
  foreach v_part in array v_parts loop
    v_key := platform_private.json_uuid(
      p_request -> v_part, 'idempotency_key', 'invalid_request');
    if v_key is null then
      return jsonb_build_object(
        'ok', false, 'reason', 'idempotency_key_required', 'part', v_part);
    end if;
    if v_key = any (v_keys) then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_keys := v_keys || v_key;
  end loop;

  -- A DEPOSIT IS TAKEN IN CASH, BY TRANSFER OR "OTHER", and in no other way,
  -- whatever a rental may be paid with: the bank's card terminal never holds
  -- a deposit, and a card hold is a provider's. Named here, not left to the
  -- check both share, which lets a way through as soon as a rental takes it.
  if 'deposit' = any (v_parts)
    and (p_request ->> 'method') not in ('cash', 'transfer', 'other')
  then
    return jsonb_build_object('ok', false, 'reason', 'invalid_request', 'part', 'deposit');
  end if;

  perform 1 from platform.orders o
  where o.id = v_order_id and o.tenant_id = p_tenant_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- One time for both rows, read once: midnight never falls between them.
  -- The server says its own (its cores refuse it without one).
  if v_caller = 'staff' and (p_request ->> 'received_at') is null then
    v_shared := v_shared || jsonb_build_object('received_at',
      to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'));
  end if;

  begin
    -- SENT AGAIN? Under the row, so a second call has waited for the first
    -- and finds it. Every key known, each on exactly its part: the first
    -- answer. No key known: a first call. Anything between is refused.
    foreach v_part in array v_parts loop
      v_amount := platform_private.json_whole(
        p_request -> v_part, 'amount', 'invalid_request');
      select p.order_id, p.kind, p.method, p.amount into v_row
      from platform.payments p
      where p.tenant_id = p_tenant_id
        and p.idempotency_key = v_keys[array_position(v_parts, v_part)];
      continue when not found;
      v_known := v_known + 1;
      v_answer := jsonb_build_object('ok', false, 'reason', 'key_reused', 'part', v_part,
        'stored', v_row.order_id = v_order_id
          and v_row.kind = case v_part when 'rental' then 'payment' else 'deposit_in' end
          and v_row.method is not distinct from p_request ->> 'method'
          and v_row.amount is not distinct from v_amount);
      -- One that is something else is said before one that is stored.
      if v_reused is null
        or (v_reused ->> 'stored')::boolean and not (v_answer ->> 'stored')::boolean
      then
        v_reused := v_answer;
      end if;
    end loop;
    if v_known > 0
      and (v_known < cardinality(v_parts) or not (v_reused ->> 'stored')::boolean)
    then
      return v_reused;
    end if;

    -- BOTH OR NEITHER: a refused part is raised, so this block undoes
    -- whatever the other one wrote.
    foreach v_part in array v_parts loop
      v_answer := case v_part
        when 'rental' then platform_private.record_payment(
          p_tenant_id, v_shared || (p_request -> v_part), v_caller = 'staff')
        else platform_private.record_deposit(
          p_tenant_id,
          v_shared || (p_request -> v_part) || jsonb_build_object('kind', 'deposit_in'),
          v_caller = 'staff')
      end;
      if (v_answer ->> 'ok')::boolean is not true then
        v_refusal := v_answer;
        raise exception 'part_refused' using errcode = 'TOM01';
      end if;
      v_done := v_done || jsonb_build_object(v_part, v_answer);
    end loop;
  exception
    when sqlstate 'TOM01' then
      return v_refusal || jsonb_build_object('part', v_part);
    -- A core raises these two words; the answer adds the part.
    when invalid_parameter_value then
      if sqlerrm not in ('invalid_request', 'key_reused') then
        raise;
      end if;
      return jsonb_build_object('ok', false, 'reason', sqlerrm, 'part', v_part);
  end;

  return jsonb_build_object(
      'ok', true, 'order_id', v_order_id, 'balance', v_answer -> 'balance')
    || v_done
    || case when v_known > 0 then jsonb_build_object('repeat', true) else '{}'::jsonb end;
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.take_order_money(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.take_order_money(uuid, jsonb)
  to authenticated, service_role;

-- The end check: who owns it and runs it, its settings, and that the two
-- cores it calls are still nobody's to call but their owner's.
do $check$
declare
  v_name text;
begin
  if not exists (
    select from pg_proc p
    where p.oid = to_regprocedure('platform.take_order_money(uuid,jsonb)')
      and p.prosecdef and p.provolatile = 'v'
      -- Its owner is the ledger's own: it runs with the cores' rights.
      and p.proowner = (
        select c.proowner from pg_proc c
        where c.oid = to_regprocedure('platform_private.record_payment(uuid,jsonb,boolean,uuid)'))
      and array(select unnest(p.proconfig) order by 1)
        = array['lock_timeout=6s', 'search_path=""']
      and p.proacl is not null
      and array(
        select a.grantee::regrole::text || ' ' || a.privilege_type || ' ' || a.is_grantable
        from aclexplode(p.proacl) a
        where a.grantee <> p.proowner
        order by 1)
        = array['authenticated EXECUTE false', 'service_role EXECUTE false']
  ) then
    raise exception 'take_order_money(): missing, not pinned, or executable by someone it should not be';
  end if;
  foreach v_name in array array[
    'platform_private.record_payment(uuid,jsonb,boolean,uuid)',
    'platform_private.record_deposit(uuid,jsonb,boolean)']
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
