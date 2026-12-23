-- Customer profiles, PR 5: the owner deletes a customer
-- (docs/platform/SPEC.md, the data model's customers row;
-- docs/phase-1b-plan.md, section 12).
--
--  1. lock_timeout.
--  2. What this migration expects to find.
--  3. platform_private.audit_events_keep(), re-created: the change history's
--     one exception.
--  4. platform.anonymise_customer().
--  5. The end check.
--
-- What Mark decided (23 Dec 2026): the customer's details are erased, from
-- the row and from the change history. THE NAME AND THE NATIONALITY STAY, on
-- the row and so on past orders, and in the history. Every order, charge,
-- payment, deposit line and date stays. Refused while an order is open or a
-- deposit or a card hold is held; money owed or in credit needs the owner's
-- tick. There is no way back.
--
-- The three guards of 20270101002700 keep a deleted customer off every new
-- order, rental and coupon use, and customers_guard keeps the row as it is.
-- The reads leave out a row with anonymised_at already (20270101001600).
--
-- No table is locked or changed. Written once for Supabase and Neon. Deploy
-- order: none, no app code calls the new function yet.

-- 1. lock_timeout -----------------------------------------------------------------------------
do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

-- 2. What this migration expects to find ------------------------------------------------------
-- audit_events_keep() is re-created below. The others are what the delete
-- relies on: the one update customers_guard lets through, what
-- customers_audit() writes about it, and what is open or owed.
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in
    select * from (values
      ('platform_private.audit_events_keep()', '4eab65242fc150f4d737d641e6e2e526'),
      ('platform_private.customers_guard()', 'c42ed280e375581d66cb75a8eb43f727'),
      ('platform_private.customers_audit()', '1fa3bdc12b9f641fec019b76e18744b8'),
      ('platform_private.customer_order_money(uuid,uuid)', 'a522ca6a2575aa481022ce40acba93b6'),
      ('platform_private.order_state(uuid,uuid)', 'ee35a58be5e5dea618bdcac37ec0ec82')
    ) as t(name, md5)
  loop
    if to_regprocedure(v.name) is null then
      raise exception '% is missing', v.name;
    end if;
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.md5 then
      raise exception '% is not the body its latest migration left (md5 %, expected %)',
        v.name, v_md5, v.md5;
    end if;
  end loop;
end;
$guard$;

-- What audit_events_keep() is apart from its body, to compare at the end.
create temporary table audit_events_keep_before on commit drop as
select p.proowner, p.proacl::text as acl, p.proconfig, p.prosecdef, p.provolatile
from pg_proc p
where p.oid = 'platform_private.audit_events_keep()'::regprocedure;

-- 3. The history's one exception --------------------------------------------------------------
-- As 20261120000200 wrote it (guard above), with one more update allowed: a
-- detail of a customer who was deleted, or merged into one, becomes "erased".
-- Only when all of these hold:
--   * the row is a customer's, and the transaction-local marker
--     platform.erasing_customer is that customer's id, letter for letter;
--   * that customer, in the row's own shop, is deleted or merged now;
--   * no column but before and after changes, and something does;
--   * each of the two that changes is an object before and after it, with the
--     same keys;
--   * every value that changes is one of the nine details below, was not
--     null, and becomes exactly "erased".
-- So a name, a nationality, a time, a "by" id, "Do not rent" itself and a
-- merge event can never change. A value is compared as text, so that not
-- even 1 can become 1.0. Whatever isn't understood is refused.
--
-- NOT A DEFINER, as before: it runs as whoever updates the row. Nobody but
-- the table's owner may update one (no role has the grant), and the owner,
-- as which anonymise_customer() runs, reads platform.customers past its row
-- policies. A role that could update a row but not read the customer would
-- be refused by that read or find nobody: refused either way. A definer
-- would only widen who gets through.
create or replace function platform_private.audit_events_keep()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  c_erased constant text[] := array[
    'phone', 'email', 'line_id', 'local_address', 'notes', 'tags', 'language',
    'do_not_rent_reason', 'marketplace_account_id'];
  v_allowed boolean := false;
  v_side record;
begin
  if tg_op = 'UPDATE' then
    -- An account was deleted: the row keeps everything but who.
    if old.actor is not null and new.actor is null
      and (to_jsonb(new) - 'actor') = (to_jsonb(old) - 'actor')
    then
      return new;
    end if;

    -- A customer was deleted: their details become "erased".
    if old.entity = 'customers'
      and old.entity_id = current_setting('platform.erasing_customer', true)
      and (to_jsonb(new) - '{before,after}'::text[]) = (to_jsonb(old) - '{before,after}'::text[])
    then
      -- An entity_id that is no uuid matches nobody.
      v_allowed := exists (
        select 1 from platform.customers c
        where c.tenant_id = old.tenant_id
          and c.id = case
            when old.entity_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            then old.entity_id::uuid end
          and (c.anonymised_at is not null or c.merged_into_id is not null))
        and (new.before::text is distinct from old.before::text
          or new.after::text is distinct from old.after::text);
      for v_side in
        select s.was, s.now
        from (values (old.before, new.before), (old.after, new.after)) s(was, now)
        where s.was::text is distinct from s.now::text
      loop
        if jsonb_typeof(v_side.was) is distinct from 'object'
          or jsonb_typeof(v_side.now) is distinct from 'object'
        then
          v_allowed := false;
        elsif exists (
          -- A key on one side only has no value on the other: refused.
          select 1
          from jsonb_each(v_side.was) w
          full join jsonb_each(v_side.now) n on n.key = w.key
          where w.value::text is distinct from n.value::text
            and (w.key = any (c_erased)
              and jsonb_typeof(w.value) <> 'null'
              and n.value = '"erased"'::jsonb) is not true)
        then
          v_allowed := false;
        end if;
      end loop;
      if v_allowed then
        return new;
      end if;
    end if;
  end if;
  raise exception 'audit_events_are_kept' using errcode = '42501';
end;
$$;

-- 4. anonymise_customer -----------------------------------------------------------------------
-- The owner deletes a customer. There is no way back.
--
-- p_request:
--   customer_id
--   expected_updated_at    what the screen showed
--   acknowledge_money      true: go on although money is owed or in credit
--                          (optional; false when left out)
--
-- What becomes of the customer:
--   * phone, email, LINE, local address, notes, tags, language, the Moto
--     Mangos link and "Do not rent" with its reason, time and person are
--     cleared on the row;
--   * the same nine details (not the flag itself, its time or its person)
--     become "erased" in the change history, of this customer and of every
--     customer whose merges lead here;
--   * the name and the nationality stay in both. The row is archived.
-- No order, charge, payment, deposit, coupon use or message is touched. A
-- message that waits is about rentals that were out, and none is any more:
-- the sender ends it as expired. Should a return be undone after this, it
-- reads the customer's email, finds none, and ends it as failed, no_address.
--
-- Answers { ok: true, id }, or { ok: false, reason }, with nothing written:
--   not_found         (another shop's is the same)
--   merged            merged_into: who the customer became
--   anonymised        deleted already
--   stale             changed since the screen was opened
--   has_open_orders   count, orders: [{ id, number, state }]
--   deposit_held      count, orders: [{ id, number, currency, deposit_held,
--                     holds_open }]: a deposit or a card hold
--   money_open        count, orders: [{ id, number, currency, owed, credit }];
--                     not with acknowledge_money
-- The lists are by order number, the first 50; count is all of them.
-- Raises role_not_allowed (42501) and invalid_request (22023). A wait that
-- runs out raises 55P03: the caller answers "try again" for it, for 57014
-- and for 40P01, with nothing written.
--
-- Locks, in this order (root CLAUDE.md, Lock order; no advisory lock):
--   the shop's row, for key share;
--   the caller's platform.users row, for key share: before the customer,
--     because a delete of a user holds the user's row and then reads the
--     customers who name them;
--   the ONE customer row, for update: a new order, rental or coupon use, a
--     merge, a save and another delete all wait here;
--   the history rows of the customer and of the chain (their UPDATE).
-- Never an order's row, a coupon, a use or a message: a payment never waits.
--
-- ONE UPDATE PER ROW, as in merge_customers(): Postgres checks every key of
-- a row again when the same transaction updates it a second time, created_by
-- included, and that user's row is not locked. The history row this writes
-- itself is updated once by the scrub; its two keys are the shop and the
-- caller, both held.
create function platform.anonymise_customer(p_tenant_id uuid, p_request jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  c_uuid constant text :=
    '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  -- The keys audit_events_keep() lets become "erased".
  c_erased constant text[] := array[
    'phone', 'email', 'line_id', 'local_address', 'notes', 'tags', 'language',
    'do_not_rent_reason', 'marketplace_account_id'];
  c_listed constant integer := 50;
  v_caller uuid;
  v_key text;
  v_id uuid;
  v_expected timestamptz;
  v_acknowledged boolean;
  v_row platform.customers%rowtype;
  v_count integer;
  v_orders jsonb;
  v_chain uuid[];
  v_each uuid;
  v_now timestamptz;
begin
  -- 1. The caller, then the request. No lock yet.
  if not platform_private.has_role(p_tenant_id, '{owner}'::platform.platform_role[]) then
    raise exception 'role_not_allowed' using errcode = '42501';
  end if;
  v_caller := platform_private.app_uid();
  if p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('customer_id', 'expected_updated_at', 'acknowledge_money')
      or jsonb_typeof(p_request -> v_key)
        <> (case when v_key = 'acknowledge_money' then 'boolean' else 'string' end)
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if not p_request ?& array['customer_id', 'expected_updated_at']
    or p_request ->> 'customer_id' !~ c_uuid
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_id := (p_request ->> 'customer_id')::uuid;
  v_acknowledged := coalesce((p_request -> 'acknowledge_money')::boolean, false);
  begin
    v_expected := (p_request ->> 'expected_updated_at')::timestamptz;
  exception
    when data_exception then
      raise exception 'invalid_request' using errcode = '22023';
  end;

  -- 2. The shop (one that is being deleted is waited for, and then has no
  -- customers: not_found, below), the caller, the customer.
  perform 1 from platform.tenants t where t.id = p_tenant_id for key share;
  perform 1 from platform.users u where u.id = v_caller for key share;
  -- Deleted while this waited: gone, or wiped and disabled.
  if not exists (
    select 1 from platform.users u where u.id = v_caller and u.disabled_at is null)
  then
    raise exception 'role_not_allowed' using errcode = '42501';
  end if;
  perform 1 from platform.customers c
  where c.tenant_id = p_tenant_id and c.id = v_id
  for update;

  -- 3. Read again, with every lock held. Each statement sees what committed
  -- while the last one waited; nothing new can name this customer now.
  select * into v_row from platform.customers c
  where c.tenant_id = p_tenant_id and c.id = v_id;
  if v_row.id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_row.merged_into_id is not null then
    return jsonb_build_object(
      'ok', false, 'reason', 'merged', 'merged_into', v_row.merged_into_id);
  end if;
  if v_row.anonymised_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'anonymised');
  end if;
  if v_row.updated_at <> v_expected then
    return jsonb_build_object('ok', false, 'reason', 'stale');
  end if;

  -- Open is whatever isn't known to be finished, so a state added later
  -- refuses until somebody has thought about it here.
  select count(*), jsonb_agg(
      jsonb_build_object('id', x.id, 'number', x.number, 'state', x.state)
      order by x.place) filter (where x.place <= c_listed)
  into v_count, v_orders
  from (
    select s.id, s.number, s.state, row_number() over (order by s.number, s.id) as place
    from (
      select o.id, o.number, platform_private.order_state(p_tenant_id, o.id) as state
      from platform.orders o
      where o.tenant_id = p_tenant_id and o.customer_id = v_id
      offset 0
    ) s
    where (s.state in ('returned', 'archived', 'canceled')) is not true
  ) x;
  if v_count > 0 then
    return jsonb_build_object(
      'ok', false, 'reason', 'has_open_orders', 'count', v_count, 'orders', v_orders);
  end if;

  select count(*), jsonb_agg(
      jsonb_build_object('id', x.id, 'number', x.number, 'currency', x.currency,
        'deposit_held', x.deposit_held, 'holds_open', x.holds_open)
      order by x.place) filter (where x.place <= c_listed)
  into v_count, v_orders
  from (
    select o.id, o.number, m.currency, m.deposit_held, m.holds_open,
      row_number() over (order by o.number, o.id) as place
    from platform_private.customer_order_money(p_tenant_id, v_id) m
    join platform.orders o on o.id = m.order_id
    where m.deposit_held <> 0 or m.holds_open <> 0
  ) x;
  if v_count > 0 then
    return jsonb_build_object(
      'ok', false, 'reason', 'deposit_held', 'count', v_count, 'orders', v_orders);
  end if;

  if not v_acknowledged then
    select count(*), jsonb_agg(
        jsonb_build_object('id', x.id, 'number', x.number, 'currency', x.currency,
          'owed', x.open, 'credit', x.credit)
        order by x.place) filter (where x.place <= c_listed)
    into v_count, v_orders
    from (
      select o.id, o.number, m.currency, m.open, m.credit,
        row_number() over (order by o.number, o.id) as place
      from platform_private.customer_order_money(p_tenant_id, v_id) m
      join platform.orders o on o.id = m.order_id
      where m.open <> 0 or m.credit <> 0
    ) x;
    if v_count > 0 then
      return jsonb_build_object(
        'ok', false, 'reason', 'money_open', 'count', v_count, 'orders', v_orders);
    end if;
  end if;

  -- 4. Everybody whose merges lead here. A merge into this customer needs
  -- their row, and one into a merged customer is refused: it can't grow.
  with recursive chain (id) as (
    select c.id from platform.customers c
    where c.tenant_id = p_tenant_id and c.merged_into_id = v_id
    union
    select c.id from chain k
    join platform.customers c on c.tenant_id = p_tenant_id and c.merged_into_id = k.id
  )
  select coalesce(array_agg(k.id order by k.id), '{}') into v_chain from chain k;

  -- 5. The row, in the one update customers_guard lets through.
  v_now := clock_timestamp();
  update platform.customers c
  set phone = null, email = null, line_id = null, local_address = null, notes = null,
    tags = '{}', language = null, marketplace_account_id = null,
    do_not_rent = false, do_not_rent_reason = null, do_not_rent_at = null, do_not_rent_by = null,
    archived_at = coalesce(c.archived_at, v_now),
    anonymised_at = v_now, anonymised_by = v_caller
  where c.id = v_id;

  -- 6. The history, one customer at a time, the update's own row included:
  -- it holds the old notes, tags and reason. Only rows that hold a detail
  -- are written. An empty list of tags stays one.
  foreach v_each in array v_chain || v_id loop
    perform set_config('platform.erasing_customer', v_each::text, true);
    update platform.audit_events e
    set before = s.before, after = s.after
    from (
      select h.id,
        case when jsonb_typeof(h.before) = 'object' then (
          select coalesce(jsonb_object_agg(k.key, case
              when k.key = any (c_erased) and k.value not in ('null'::jsonb, '[]'::jsonb)
              then '"erased"'::jsonb else k.value end), '{}'::jsonb)
          from jsonb_each(h.before) k)
        else h.before end as before,
        case when jsonb_typeof(h.after) = 'object' then (
          select coalesce(jsonb_object_agg(k.key, case
              when k.key = any (c_erased) and k.value not in ('null'::jsonb, '[]'::jsonb)
              then '"erased"'::jsonb else k.value end), '{}'::jsonb)
          from jsonb_each(h.after) k)
        else h.after end as after
      from platform.audit_events h
      where h.tenant_id = p_tenant_id and h.entity = 'customers' and h.entity_id = v_each::text
    ) s
    where e.id = s.id
      and (e.before is distinct from s.before or e.after is distinct from s.after);
  end loop;
  perform set_config('platform.erasing_customer', 'done', true);

  -- 7. What was done. No detail.
  perform platform_private.audit(
    p_tenant_id, 'customers', v_id::text, 'anonymise', null,
    jsonb_build_object(
      'money_acknowledged', v_acknowledged, 'merged_customers', cardinality(v_chain)));

  return jsonb_build_object('ok', true, 'id', v_id);
end;
$function$;

revoke all on function platform.anonymise_customer(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.anonymise_customer(uuid, jsonb) to authenticated;

-- 5. The end check ----------------------------------------------------------------------------
do $check$
begin
  if not exists (
    select 1 from pg_proc p
    where p.oid = to_regprocedure('platform.anonymise_customer(uuid,jsonb)')
      -- Volatile matters: it reads again after it waited.
      and p.prosecdef and p.provolatile = 'v'
      and array(select unnest(p.proconfig) order by 1)
        = array['lock_timeout=6s', 'search_path=""']
      and array(
        select case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end
        from aclexplode(p.proacl) a
        where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner
        order by 1) = array['authenticated'])
  then
    raise exception 'customer-delete: anonymise_customer() is not a volatile definer, pinned, for authenticated alone';
  end if;

  -- audit_events_keep(): its body alone changed, and it is still on the table.
  if not exists (
    select 1 from pg_proc p, audit_events_keep_before b
    where p.oid = 'platform_private.audit_events_keep()'::regprocedure
      and not p.prosecdef and p.prosecdef = b.prosecdef and p.provolatile = b.provolatile
      and p.proowner = b.proowner and p.proacl::text is not distinct from b.acl
      and p.proconfig is not distinct from b.proconfig)
  then
    raise exception 'customer-delete: audit_events_keep() is not what it was apart from its body';
  end if;
  if (select count(*) from pg_trigger t
      where t.tgrelid = 'platform.audit_events'::regclass and t.tgenabled = 'O'
        and t.tgfoid = 'platform_private.audit_events_keep()'::regprocedure
        and (t.tgname, t.tgtype) in (('audit_events_keep_rows', 27), ('audit_events_keep_all', 34))) <> 2
  then
    raise exception 'customer-delete: the history''s guard is not on platform.audit_events as written';
  end if;
end;
$check$;
