-- Customer profiles, PR 4: merging two customers, and three guards that keep a
-- merged or deleted customer off everything new (docs/platform/SPEC.md, the
-- data model's customers row; the plan is "MW Customer Profiles", PR 4).
--
--  1. lock_timeout and the table locks.
--  2. What this migration expects to find.
--  3. The guards' functions and triggers: orders, rentals, coupon_redemptions.
--  4. platform.merge_customers().
--  5. The end check.
--
-- No function there is already is changed: the guards are triggers, so every
-- writer of those three tables passes them, the server and the database's
-- owner included. No column, index or grant on a table changes.
--
-- Nothing sets anonymised_at yet (PR 5): the guards know it already.
--
-- Locks of this migration: lock_timeout is 3 seconds, transaction-local, set
-- first. The three tables that get a trigger are taken in share row exclusive
-- mode, all at the top, so the migration either has them soon or fails with
-- nothing changed. On a database in use it can fail with 55P03 (the 3 seconds
-- ran out) or with 40P01 (a deadlock with a booking that holds one of the
-- three and wants another, which Postgres broke): nothing is kept, send it
-- again.

-- 1. lock_timeout and the locks ---------------------------------------------------------------
do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.orders, platform.rentals, platform.coupon_redemptions
    in share row exclusive mode;
end
$$;

-- 2. What this migration expects to find ------------------------------------------------------
-- customers_guard and customers_audit as customer profiles PR 1 left them: the
-- merge empties its row in the one update customers_guard lets through, and
-- customers_audit writes a contact as "changed", never as itself.
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in
    select * from (values
      ('platform_private.customers_guard()', 'c42ed280e375581d66cb75a8eb43f727'),
      ('platform_private.customers_audit()', '1fa3bdc12b9f641fec019b76e18744b8')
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

  -- A live coupon use names its order's own customer. The use guard holds
  -- every new one to that, and the merge moves both.
  if exists (
    select 1
    from platform.coupon_redemptions x
    join platform.orders o on o.tenant_id = x.tenant_id and o.id = x.booking_id
    where x.released_at is null and o.customer_id is distinct from x.customer_id)
  then
    raise exception 'customer-merge: a live coupon use names another customer than its order';
  end if;
end;
$guard$;

-- 3. The guards -------------------------------------------------------------------------------
-- Each takes the customer's row for key share, as the foreign key of the same
-- row is about to, and then reads it in a new statement: a merge that held
-- the row has committed by then, and is seen. They are `before` triggers, so
-- this comes before the foreign key's own check. Each must be volatile: a
-- stable function reads by the calling statement's snapshot, from before the
-- wait.
--
-- A row with no customer passes. A customer that is not there (or is another
-- shop's) passes to the foreign key, whose refusal is the one it always was.
--
-- customer_merged, customer_anonymised and try_again are raised with P0001,
-- as customers_guard raises its two and reserve_core() its reasons: the order
-- functions hand such a reason on, and the app reads it by that code.

-- An order: a new one; one moved to another customer; one being held or
-- booked. Not an archived order going back to booked with the same customer:
-- it is reopened for its money (a late payment, a refund), and nothing new is
-- booked for anybody.
create function platform_private.orders_customer_guard()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
  v_customer record;
begin
  if new.customer_id is null then
    return new;
  end if;
  if tg_op = 'UPDATE' and new.customer_id is not distinct from old.customer_id then
    if new.status is not distinct from old.status
      or new.status not in ('new', 'booked')
      or (old.status = 'archived' and new.status = 'booked')
    then
      return new;
    end if;
  end if;

  perform 1 from platform.customers c
  where c.tenant_id = new.tenant_id and c.id = new.customer_id
  for key share;
  select c.merged_into_id, c.anonymised_at into v_customer
  from platform.customers c
  where c.tenant_id = new.tenant_id and c.id = new.customer_id;
  if v_customer.merged_into_id is not null then
    raise exception 'customer_merged' using errcode = 'P0001';
  end if;
  if v_customer.anonymised_at is not null then
    raise exception 'customer_anonymised' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;

-- A new rental: its order's customer, read with no lock on the order (every
-- writer of a rental holds the order's row, or has just inserted it).
create function platform_private.rentals_customer_guard()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
  v_customer_id uuid;
  v_customer record;
begin
  select o.customer_id into v_customer_id
  from platform.orders o
  where o.tenant_id = new.tenant_id and o.id = new.order_id;
  if v_customer_id is null then
    return new;
  end if;

  perform 1 from platform.customers c
  where c.tenant_id = new.tenant_id and c.id = v_customer_id
  for key share;
  select c.merged_into_id, c.anonymised_at into v_customer
  from platform.customers c
  where c.tenant_id = new.tenant_id and c.id = v_customer_id;
  if v_customer.merged_into_id is not null then
    raise exception 'customer_merged' using errcode = 'P0001';
  end if;
  if v_customer.anonymised_at is not null then
    raise exception 'customer_anonymised' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;

-- A coupon use: a new one, or one given to another customer. Giving a use
-- back changes no customer and never comes here.
--
-- A live use is its order's own customer's. reserve_core() reads the order's
-- customer before it waits for the order's row, so a merge in between would
-- leave it writing a use for the customer who is no more: try_again, and the
-- next try counts the kept customer's uses. An order that is not there is
-- left to the keys there are.
create function platform_private.coupon_redemptions_customer_guard()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
  v_order record;
  v_customer record;
begin
  if tg_op = 'UPDATE' and new.customer_id is not distinct from old.customer_id then
    return new;
  end if;
  if new.released_at is null then
    select o.customer_id into v_order
    from platform.orders o
    where o.tenant_id = new.tenant_id and o.id = new.booking_id;
    if found and v_order.customer_id is distinct from new.customer_id then
      raise exception 'try_again' using errcode = 'P0001';
    end if;
  end if;
  if new.customer_id is null then
    return new;
  end if;

  perform 1 from platform.customers c
  where c.tenant_id = new.tenant_id and c.id = new.customer_id
  for key share;
  select c.merged_into_id, c.anonymised_at into v_customer
  from platform.customers c
  where c.tenant_id = new.tenant_id and c.id = new.customer_id;
  if v_customer.merged_into_id is not null then
    raise exception 'customer_merged' using errcode = 'P0001';
  end if;
  if v_customer.anonymised_at is not null then
    raise exception 'customer_anonymised' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;

revoke all on function platform_private.orders_customer_guard()
  from public, anon, authenticated, service_role;
revoke all on function platform_private.rentals_customer_guard()
  from public, anon, authenticated, service_role;
revoke all on function platform_private.coupon_redemptions_customer_guard()
  from public, anon, authenticated, service_role;

create trigger orders_customer_guard
  before insert or update of customer_id, status on platform.orders
  for each row execute function platform_private.orders_customer_guard();
create trigger rentals_customer_guard
  before insert on platform.rentals
  for each row execute function platform_private.rentals_customer_guard();
create trigger coupon_redemptions_customer_guard
  before insert or update of customer_id on platform.coupon_redemptions
  for each row execute function platform_private.coupon_redemptions_customer_guard();

-- 4. merge_customers --------------------------------------------------------------------------
-- Two customers who are one person: `merge_id` becomes `keep_id`. Owners and
-- managers. There is no way back.
--
-- p_request:
--   keep_id, merge_id                    the two customers;
--   keep_updated_at, merge_updated_at    what the screen showed of each;
--   accept_lost                          true: go on although a detail of the
--                                        merged customer is given up
--                                        (optional; false when left out).
--
-- What becomes of them:
--   * Every order moves, whatever its status, and with it every coupon use,
--     live or given back, and every message. No payment, charge, deposit or
--     allocation is touched: they are the orders' own. A once-each coupon
--     both had used now has two uses; none is taken back.
--   * Name, phone, email, LINE, nationality, language, local address: the
--     kept customer's own stays, an empty one is filled from the other.
--   * Notes are joined (the kept customer's first, an empty line between),
--     tags too, none twice.
--   * "Do not rent" is on if either had it. The one that had it gives its
--     reason, time and person; if both had, the kept customer's time and
--     person stay and the reasons are joined with " / " (one, if the same).
--   * The kept customer is active if either was.
--   * The Moto Mangos account moves if only one of the two has one.
--   * The merged row stays, emptied and archived, and names who it became.
--     A customer merged into one that is later merged keeps that name:
--     whoever follows it goes on from there.
--
-- Answers { ok: true, id, orders_moved, updated_at } (the kept customer's),
-- or { ok: false, reason }, with nothing written:
--   same_customer
--   not_found        customer_id: which (another shop's is the same)
--   merged           customer_id, merged_into: who it became. The same
--                    request sent twice is answered so the second time, with
--                    merged_into the request's own keep_id
--   anonymised       customer_id
--   stale            customer_id: changed since the screen was opened
--   try_again        an order, a coupon use or a user came or went meanwhile
--   two_accounts     each has a Moto Mangos account of its own: final, no
--                    screen unlinks one. Not "try again"
--   notes_too_long   over 4,000 characters once joined, the empty line
--                    between them (2) counted
--   reason_too_long  over 500 characters once joined with " / " (3)
--   too_many_tags    together over 20
--   details_lost     fields: the names of the details both have and that
--                    differ, never what they say. Sent again with
--                    accept_lost, the kept customer's stay
-- Raises role_not_allowed (42501) and invalid_request (22023). A wait that
-- runs out raises 55P03: the caller answers "try again" for it, for 57014
-- and for 40P01, with nothing written.
--
-- ONE UPDATE PER ROW. No customer, order, use or message is updated twice in
-- this transaction. Postgres checks a row's foreign keys again, changed or
-- not, when the row was already written by the same transaction; for a
-- customer that would ask for the row of the user who made it (created_by),
-- which is not locked here: a new wait, out of order.
--
-- Locks, in this order (root CLAUDE.md, Lock order; no advisory lock):
--   the shop's row, for key share (what each audit row's key takes; a delete
--     of the shop takes it first too);
--   the rows of the users this will write, for key share, in id order. Before
--     any customer: a delete of a user holds the user's row and then reads
--     the customers who name them;
--   the merged customer's orders, for no key update, in id order. This is the
--     one function that waits for several orders' rows;
--   the coupons of their live uses, FOR NO KEY UPDATE, in id order. Never for
--     update: a draft with a coupon takes the coupon's row for key share (its
--     key) with the customer's row in hand (the guard), and for update would
--     refuse it that;
--   all their uses, for update, in id order, WITHOUT WAITING. The hold sweep
--     (expire_holds()) gives a use back holding neither its order nor its
--     coupon, so this can't wait its turn: a busy one is try_again;
--   both customers, in id order: the kept one for no key update (new orders
--     of theirs go on), the merged one for update (nothing new can name it).
-- Then everything is read again.
create function platform.merge_customers(p_tenant_id uuid, p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  c_uuid constant text :=
    '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_caller uuid;
  v_key text;
  v_keep_id uuid;
  v_merge_id uuid;
  v_keep_expected timestamptz;
  v_merge_expected timestamptz;
  v_accept_lost boolean;
  v_id uuid;
  v_keep platform.customers%rowtype;
  v_merge platform.customers%rowtype;
  -- What is locked; whatever isn't in here by then is a try_again.
  v_user_ids uuid[];
  v_order_ids uuid[];
  v_coupon_ids uuid[];
  v_use_ids uuid[];
  v_message_ids bigint[];
  -- What the kept customer becomes.
  v_notes text;
  v_tags text[];
  v_reason text;
  v_lost text[];
  v_moved integer;
  v_now timestamptz;
begin
  -- 1. The caller, then the request. No lock yet.
  if not platform_private.has_role(p_tenant_id, '{owner,manager}'::platform.platform_role[]) then
    raise exception 'role_not_allowed' using errcode = '42501';
  end if;
  v_caller := platform_private.app_uid();
  if p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('keep_id', 'merge_id', 'keep_updated_at', 'merge_updated_at', 'accept_lost')
      or jsonb_typeof(p_request -> v_key)
        <> (case when v_key = 'accept_lost' then 'boolean' else 'string' end)
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if not p_request ?& array['keep_id', 'merge_id', 'keep_updated_at', 'merge_updated_at']
    or p_request ->> 'keep_id' !~ c_uuid
    or p_request ->> 'merge_id' !~ c_uuid
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_keep_id := (p_request ->> 'keep_id')::uuid;
  v_merge_id := (p_request ->> 'merge_id')::uuid;
  v_accept_lost := coalesce((p_request -> 'accept_lost')::boolean, false);
  begin
    v_keep_expected := (p_request ->> 'keep_updated_at')::timestamptz;
    v_merge_expected := (p_request ->> 'merge_updated_at')::timestamptz;
  exception
    when data_exception then
      raise exception 'invalid_request' using errcode = '22023';
  end;
  if v_keep_id = v_merge_id then
    return jsonb_build_object('ok', false, 'reason', 'same_customer');
  end if;

  -- 2. The shop. One that is being deleted is waited for, and then has no
  -- customers: not_found, below.
  perform 1 from platform.tenants t where t.id = p_tenant_id for key share;

  -- 3. The users this will write: the caller (merged_by, and the audit's),
  -- both Moto Mangos accounts, both who set "Do not rent".
  select array_agg(distinct x.user_id) into v_user_ids
  from (
    select v_caller as user_id
    union all
    select u.user_id
    from platform.customers c
    cross join lateral (values (c.marketplace_account_id), (c.do_not_rent_by)) u(user_id)
    where c.tenant_id = p_tenant_id and c.id in (v_keep_id, v_merge_id)
  ) x
  where x.user_id is not null;
  perform 1 from platform.users u
  where u.id = any (v_user_ids)
  order by u.id
  for key share;
  select coalesce(array_agg(u.id), '{}') into v_user_ids
  from platform.users u
  where u.id = any (v_user_ids);
  -- Deleted while this waited.
  if v_caller <> all (v_user_ids) then
    raise exception 'role_not_allowed' using errcode = '42501';
  end if;

  -- 4. The merged customer's orders.
  select coalesce(array_agg(o.id), '{}') into v_order_ids
  from platform.orders o
  where o.tenant_id = p_tenant_id and o.customer_id = v_merge_id;
  perform 1 from platform.orders o
  where o.id = any (v_order_ids)
  order by o.id
  for no key update;

  -- 5. The coupons of their live uses: a use is only ever added, or counted
  -- to add one, under its coupon's row.
  select coalesce(array_agg(distinct x.coupon_id), '{}') into v_coupon_ids
  from platform.coupon_redemptions x
  where x.tenant_id = p_tenant_id and x.customer_id = v_merge_id and x.released_at is null;
  perform 1 from platform.coupons k
  where k.id = any (v_coupon_ids)
  order by k.id
  for no key update;

  -- 6. Their uses, given back or not, without waiting.
  begin
    select coalesce(array_agg(l.id), '{}') into v_use_ids
    from (
      select x.id
      from platform.coupon_redemptions x
      where x.tenant_id = p_tenant_id and x.customer_id = v_merge_id
      order by x.id
      for update nowait
    ) l;
  exception
    when lock_not_available then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
  end;

  -- 7. Both customers.
  foreach v_id in array
    array[least(v_keep_id, v_merge_id), greatest(v_keep_id, v_merge_id)]
  loop
    if v_id = v_keep_id then
      perform 1 from platform.customers c
      where c.tenant_id = p_tenant_id and c.id = v_id
      for no key update;
    else
      perform 1 from platform.customers c
      where c.tenant_id = p_tenant_id and c.id = v_id
      for update;
    end if;
  end loop;

  -- 8. Read again, with every lock held.
  select * into v_keep from platform.customers c
  where c.tenant_id = p_tenant_id and c.id = v_keep_id;
  select * into v_merge from platform.customers c
  where c.tenant_id = p_tenant_id and c.id = v_merge_id;
  if v_keep.id is null or v_merge.id is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found',
      'customer_id', case when v_keep.id is null then v_keep_id else v_merge_id end);
  end if;
  if v_keep.merged_into_id is not null or v_merge.merged_into_id is not null then
    return jsonb_build_object('ok', false, 'reason', 'merged',
      'customer_id', case when v_keep.merged_into_id is not null then v_keep_id else v_merge_id end,
      'merged_into', coalesce(v_keep.merged_into_id, v_merge.merged_into_id));
  end if;
  if v_keep.anonymised_at is not null or v_merge.anonymised_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'anonymised',
      'customer_id', case when v_keep.anonymised_at is not null then v_keep_id else v_merge_id end);
  end if;
  if v_keep.updated_at <> v_keep_expected or v_merge.updated_at <> v_merge_expected then
    return jsonb_build_object('ok', false, 'reason', 'stale',
      'customer_id',
      case when v_keep.updated_at <> v_keep_expected then v_keep_id else v_merge_id end);
  end if;
  -- An order or a use that came meanwhile, a live use of a coupon that isn't
  -- locked, or a user who isn't: nothing is written about what isn't held.
  if exists (
      select 1 from platform.orders o
      where o.tenant_id = p_tenant_id and o.customer_id = v_merge_id
        and o.id <> all (v_order_ids))
    or exists (
      select 1 from platform.coupon_redemptions x
      where x.tenant_id = p_tenant_id and x.customer_id = v_merge_id
        and (x.id <> all (v_use_ids)
          or (x.released_at is null and x.coupon_id <> all (v_coupon_ids))))
    or exists (
      select 1
      from unnest(array[
        v_keep.marketplace_account_id, v_merge.marketplace_account_id,
        v_keep.do_not_rent_by, v_merge.do_not_rent_by]) u(user_id)
      where u.user_id is not null and u.user_id <> all (v_user_ids))
  then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;

  -- 9. What the two can't be merged into.
  if v_keep.marketplace_account_id <> v_merge.marketplace_account_id then
    return jsonb_build_object('ok', false, 'reason', 'two_accounts');
  end if;
  v_notes := nullif(concat_ws(E'\n\n', v_keep.notes, v_merge.notes), '');
  if length(v_notes) > 4000 then
    return jsonb_build_object('ok', false, 'reason', 'notes_too_long');
  end if;
  v_reason := case
    when v_keep.do_not_rent_reason = v_merge.do_not_rent_reason then v_keep.do_not_rent_reason
    else nullif(concat_ws(' / ', v_keep.do_not_rent_reason, v_merge.do_not_rent_reason), '')
  end;
  if length(v_reason) > 500 then
    return jsonb_build_object('ok', false, 'reason', 'reason_too_long');
  end if;
  -- The kept customer's tags in their order, then the other's new ones.
  select v_keep.tags || coalesce(array_agg(t.tag order by t.place), '{}') into v_tags
  from unnest(v_merge.tags) with ordinality t(tag, place)
  where t.tag <> all (v_keep.tags);
  if cardinality(v_tags) > 20 then
    return jsonb_build_object('ok', false, 'reason', 'too_many_tags');
  end if;
  -- An email is compared as it is stored, any case: as text here, because
  -- citext's own comparison isn't found with an empty search path.
  if not v_accept_lost then
    select array_agg(d.field order by d.place) into v_lost
    from (values
      (1, 'full_name', v_keep.full_name, v_merge.full_name),
      (2, 'phone', v_keep.phone, v_merge.phone),
      (3, 'email', lower(v_keep.email::text), lower(v_merge.email::text)),
      (4, 'line_id', v_keep.line_id, v_merge.line_id),
      (5, 'nationality', v_keep.nationality, v_merge.nationality),
      (6, 'language', v_keep.language, v_merge.language),
      (7, 'local_address', v_keep.local_address, v_merge.local_address)
    ) d(place, field, kept, other)
    where d.kept <> d.other;
    if v_lost is not null then
      return jsonb_build_object(
        'ok', false, 'reason', 'details_lost', 'fields', to_jsonb(v_lost));
    end if;
  end if;

  -- 10. The orders, then the uses (a live use is its order's customer's),
  -- then the messages, whose rows are taken in id order. Nothing new can name
  -- the merged customer: their row is held for update.
  update platform.orders o
  set customer_id = v_keep_id
  where o.id = any (v_order_ids) and o.customer_id = v_merge_id;
  get diagnostics v_moved = row_count;
  update platform.coupon_redemptions x
  set customer_id = v_keep_id
  where x.id = any (v_use_ids) and x.customer_id = v_merge_id;
  select coalesce(array_agg(l.id), '{}') into v_message_ids
  from (
    select m.id
    from platform.notification_outbox m
    where m.tenant_id = p_tenant_id and m.customer_id = v_merge_id
    order by m.id
    for no key update
  ) l;
  update platform.notification_outbox m
  set customer_id = v_keep_id
  where m.id = any (v_message_ids);

  -- 11. The merged row, emptied in the one update customers_guard lets
  -- through. Before the kept one: a Moto Mangos account is one customer's.
  v_now := clock_timestamp();
  update platform.customers c
  set full_name = 'Merged customer',
    phone = null, email = null, line_id = null, nationality = null, language = null,
    local_address = null, notes = null, tags = '{}', marketplace_account_id = null,
    do_not_rent = false, do_not_rent_reason = null, do_not_rent_at = null, do_not_rent_by = null,
    archived_at = coalesce(c.archived_at, v_now),
    merged_into_id = v_keep_id, merged_at = v_now, merged_by = v_caller
  where c.id = v_merge_id;

  -- 12. The kept row, last.
  update platform.customers c
  set phone = coalesce(v_keep.phone, v_merge.phone),
    email = coalesce(v_keep.email, v_merge.email),
    line_id = coalesce(v_keep.line_id, v_merge.line_id),
    nationality = coalesce(v_keep.nationality, v_merge.nationality),
    language = coalesce(v_keep.language, v_merge.language),
    local_address = coalesce(v_keep.local_address, v_merge.local_address),
    notes = v_notes,
    tags = v_tags,
    marketplace_account_id =
      coalesce(v_keep.marketplace_account_id, v_merge.marketplace_account_id),
    do_not_rent = v_keep.do_not_rent or v_merge.do_not_rent,
    do_not_rent_reason = v_reason,
    do_not_rent_at =
      case when v_keep.do_not_rent then v_keep.do_not_rent_at else v_merge.do_not_rent_at end,
    do_not_rent_by =
      case when v_keep.do_not_rent then v_keep.do_not_rent_by else v_merge.do_not_rent_by end,
    archived_at = case when v_merge.archived_at is null then null else v_keep.archived_at end
  where c.id = v_keep_id
  returning c.updated_at into v_keep.updated_at;

  -- 13. What was done, on the kept customer. No contact.
  perform platform_private.audit(
    p_tenant_id, 'customers', v_keep_id::text, 'merge', null,
    jsonb_build_object('merged_id', v_merge_id, 'orders', v_moved));

  return jsonb_build_object(
    'ok', true, 'id', v_keep_id, 'orders_moved', v_moved, 'updated_at', v_keep.updated_at);
end;
$function$;

revoke all on function platform.merge_customers(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.merge_customers(uuid, jsonb) to authenticated;

-- 5. The end check ----------------------------------------------------------------------------
do $check$
declare
  v record;
  v_config text[];
  v_grantees text[];
begin
  for v in
    select * from (values
      ('platform.merge_customers(uuid,jsonb)',
        array['lock_timeout=6s', 'search_path=""'], array['authenticated']),
      ('platform_private.orders_customer_guard()', array['search_path=""'], array[]::text[]),
      ('platform_private.rentals_customer_guard()', array['search_path=""'], array[]::text[]),
      ('platform_private.coupon_redemptions_customer_guard()',
        array['search_path=""'], array[]::text[])
    ) as t(name, config, grantees)
  loop
    if to_regprocedure(v.name) is null then
      raise exception 'customer-merge: % is missing', v.name;
    end if;
    select array(select unnest(p.proconfig) order by 1),
      array(
        select a.grantee::regrole::text
        from aclexplode(p.proacl) a
        where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner
        order by 1)
    into v_config, v_grantees
    from pg_proc p where p.oid = to_regprocedure(v.name);
    -- Volatile matters: each reads again after it waited.
    if exists (
      select 1 from pg_proc p
      where p.oid = to_regprocedure(v.name) and not (p.prosecdef and p.provolatile = 'v'))
    then
      raise exception 'customer-merge: % is not a volatile function run as its owner', v.name;
    end if;
    if v_config is distinct from v.config then
      raise exception 'customer-merge: % has settings %, expected %', v.name, v_config, v.config;
    end if;
    if v_grantees is distinct from v.grantees then
      raise exception 'customer-merge: % may be called by %, expected %',
        v.name, v_grantees, v.grantees;
    end if;
  end loop;

  -- Each guard is on its table, on, before each row: insert (4) and, but for
  -- the rentals, update (16) of exactly the columns it reads.
  for v in
    select * from (values
      ('orders', 'orders_customer_guard', 23, array['customer_id', 'status']),
      ('rentals', 'rentals_customer_guard', 7, array[]::text[]),
      ('coupon_redemptions', 'coupon_redemptions_customer_guard', 23, array['customer_id'])
    ) as t(tab, name, type, cols)
  loop
    if not exists (
      select 1 from pg_trigger t
      where t.tgrelid = ('platform.' || v.tab)::regclass and t.tgname = v.name
        and not t.tgisinternal and t.tgenabled = 'O' and t.tgtype = v.type
        and t.tgfoid = to_regprocedure('platform_private.' || v.name || '()')
        and array(
          select a.attname::text from pg_attribute a
          where a.attrelid = t.tgrelid and a.attnum = any (t.tgattr::smallint[])
          order by 1) = v.cols)
    then
      raise exception 'customer-merge: % is not on platform.% as written', v.name, v.tab;
    end if;
  end loop;
end;
$check$;
