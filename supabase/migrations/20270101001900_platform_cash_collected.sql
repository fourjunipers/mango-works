-- Cash collected (Free tier; docs/platform/SPEC.md › Sales history, "Daily
-- close"; Mark, 22 Dec 2026): the owner takes cash from the drawer in the
-- middle of the day. Its own record, counted by the next close like every
-- other cash movement, and NEVER cash paid out or spending. On the tables of
-- cash close 1 (20270101001500) and the close of cash close 2
-- (20270101001700).
--
-- This migration brings:
--   platform.cash_collections   cash taken from a location's drawer between
--                               closes: how much, who took it, who recorded
--                               it. Append-only but for one change: voided,
--                               once.
--   platform.record_cash_collection(tenant, collection)  owner, manager, staff.
--   platform.void_cash_collection(tenant, id, reason)    owner, manager.
--   platform_private.cash_collections_guard()
-- and changes:
--   platform.cash_closes        a seventh figure, cash_collected; 0 on every
--                               close there is, which is true of them.
--   platform.cash_close_items   a third source, collection_id, and its bucket
--                               cash_collected. An item has exactly ONE
--                               source, and each bucket names its own.
-- and re-creates four functions, each behind a guard on the body its latest
-- migration left:
--   platform_private.cash_moves()    a third part: the collections. What it
--                                    returns is unchanged: `who` is who
--                                    recorded the movement.
--   platform.cash_close_preview()    the figure; collected_by on each row (who
--                                    took it; empty on every other row); and
--                                    drawer_now, beside "figures" and never in
--                                    it.
--   platform.close_cash()            the figure, in "seen" too.
--   platform.currency_locked()       one line.
-- reopen_cash_close(), cash_roles() and the two tables' guards are not
-- changed: a reopen frees items by their close, and the guards compare the
-- whole row, so they cover the new columns.
--
-- MONEY.
--   expected = float + cash in - cash refunds - cash paid out
--              - cash collected + deposits taken - deposits given back
--   Cash taken out AT closing (cash_removed) is another thing: it is entered
--   with the count and never a collection. So cash_removed_before never holds
--   a collection: a reopen makes the collection uncounted, the next close
--   counts it again, and expected cash falls by it there.
--   drawer_now = the carried float (or, when every close was reopened, the
--   float to type again) + the uncounted movements up to today - what a
--   reopened close had already taken out. After a reopen expected cash still
--   holds what was taken out at closing and the drawer does not, so a warning
--   "more than is in the drawer" needs this figure.
--
-- Locks (root CLAUDE.md › Lock order, the cash close): no new class.
-- void_cash_collection() takes ONE lock that can wait, the location's row
-- `for no key update`, with nothing in hand, under the 6-second lock timeout,
-- and then updates the collection's own row. record_cash_collection() takes
-- no lock of its own, as record_cash_expense(): it never waits for a close.
--
-- This migration's own locks, each taken once, at the strongest mode it
-- needs, the parents before the cash tables (deleting a shop or a location
-- holds the parent and then needs its cash rows): SHARE ROW EXCLUSIVE on
-- locations, users and tenants for the new table's keys, then ACCESS
-- EXCLUSIVE on cash_closes and cash_close_items. Under the 3-second
-- transaction-local lock timeout, so a wait fails with nothing kept (55P03)
-- and the push can be sent again. platform.payments is not touched.
--
-- Written once for Supabase and Neon: no auth.*, no extension, no role
-- setting.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.locations in share row exclusive mode;
  lock table platform.users in share row exclusive mode;
  lock table platform.tenants in share row exclusive mode;
  lock table platform.cash_closes in access exclusive mode;
  lock table platform.cash_close_items in access exclusive mode;
end
$$;

-- 0. The functions re-created below are the ones their latest migrations left -------------------
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in
    select * from (values
      ('platform_private.cash_moves(uuid,uuid,boolean,timestamp with time zone)',
        '5637247c865a39e7b4e4c045192f8a39'),
      ('platform.cash_close_preview(uuid,uuid)', 'ab1037d4fdea91f65c4362fbcb9b1f7d'),
      ('platform.close_cash(uuid,jsonb)', '06309a9c2dd551bf1bcb7f7c09645aaf'),
      ('platform.currency_locked(uuid)', '86ce93caef2cd2fade654ff540eacea0')
    ) as t(name, md5)
  loop
    v_md5 := null;
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.md5 then
      raise exception '% is not the body its latest migration left (md5 %, expected %)',
        v.name, coalesce(v_md5, 'none: it is missing'), v.md5;
    end if;
  end loop;
end;
$guard$;

-- 1. Cash collected -----------------------------------------------------------------------------
create table platform.cash_collections (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references platform.tenants (id) on delete cascade,
  location_id uuid not null,
  amount bigint not null constraint cash_collections_amount_check check (amount > 0),
  currency text not null,
  collected_by uuid not null constraint cash_collections_collected_by_fkey
    references platform.users (id),
  recorded_by uuid not null constraint cash_collections_recorded_by_fkey
    references platform.users (id),
  at timestamptz not null,
  note text constraint cash_collections_note_check check (char_length(note) between 1 and 500),
  idempotency_key uuid not null,
  voided_at timestamptz,
  voided_by uuid constraint cash_collections_voided_by_fkey references platform.users (id),
  void_reason text constraint cash_collections_void_reason_check check (
    char_length(void_reason) between 1 and 500),
  created_at timestamptz not null default now(),
  constraint cash_collections_tenant_id_id_key unique (tenant_id, id),
  constraint cash_collections_idempotency_key unique (tenant_id, idempotency_key),
  constraint cash_collections_location_fkey foreign key (tenant_id, location_id)
    references platform.locations (tenant_id, id),
  constraint cash_collections_currency_fkey foreign key (tenant_id, currency)
    references platform.tenants (id, currency) on delete cascade,
  -- Voided: when, by whom and why, all three or none.
  constraint cash_collections_void_together check (
    (voided_at is null and voided_by is null and void_reason is null)
    or (voided_at is not null and voided_by is not null and void_reason is not null))
);

comment on table platform.cash_collections is
  'Cash taken from a location''s drawer between closes (the owner collecting it); never cash paid out. Written only by platform.record_cash_collection(); voided once by platform.void_cash_collection(), until a close has counted it.';
comment on column platform.cash_collections.amount is
  'Minor units of `currency`, above 0.';
comment on column platform.cash_collections.collected_by is
  'Who took the cash: a member of the shop when it was recorded. Anyone else is named in the note.';

create index cash_collections_location
  on platform.cash_collections (tenant_id, location_id, at);
create index cash_collections_collected_by on platform.cash_collections (collected_by);
create index cash_collections_recorded_by on platform.cash_collections (recorded_by);
create index cash_collections_voided_by
  on platform.cash_collections (voided_by) where voided_by is not null;

alter table platform.cash_collections enable row level security;

create policy "Owners, managers and staff read cash collections" on platform.cash_collections
  for select to authenticated
  using (
    tenant_id = any ((
      select platform_private.my_tenant_ids(platform_private.cash_roles('read'))
    )::uuid[])
  );

revoke all on table platform.cash_collections from public, anon, authenticated, service_role;
grant select on table platform.cash_collections to authenticated, service_role;

-- Append-only but for the void, for every role, the service role and the
-- database's owner. A row is deleted only with its whole shop.
create function platform_private.cash_collections_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_void constant text[] := array['voided_at', 'voided_by', 'void_reason'];
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from platform.tenants t where t.id = old.tenant_id) then
      return old;
    end if;
  elsif old.voided_at is null and new.voided_at is not null
    and (to_jsonb(new) - v_void) = (to_jsonb(old) - v_void)
  then
    return new;
  end if;
  raise exception 'append_only' using errcode = '42501',
    detail = format('platform.%I is append-only', tg_table_name);
end;
$function$;

revoke all on function platform_private.cash_collections_guard()
  from public, anon, authenticated, service_role;

create trigger cash_collections_guard
before update or delete on platform.cash_collections
for each row execute function platform_private.cash_collections_guard();
create trigger cash_collections_no_truncate
before truncate on platform.cash_collections
for each statement execute function platform_private.ledger_no_truncate();
create trigger cash_collections_audit
after insert or update on platform.cash_collections
for each row execute function platform_private.audit_row();

-- 2. The close's seventh figure, and an item's third source --------------------------------------
-- No collection could be recorded before this, so 0 is what every close there
-- is collected, and the new sum holds for each of them.
alter table platform.cash_closes
  add column cash_collected bigint not null default 0
    constraint cash_closes_cash_collected_check check (cash_collected >= 0),
  drop constraint cash_closes_expected_check,
  add constraint cash_closes_expected_check check (
    expected_cash = opening_float + cash_in - cash_refunds - cash_paid_out - cash_collected
      + deposit_cash_in - deposit_cash_out);

comment on column platform.cash_closes.cash_collected is
  'Cash collected from the drawer between closes (platform.cash_collections), counted by this close. Never in cash_paid_out, cash_removed or cash_removed_before.';

alter table platform.cash_close_items
  add column collection_id uuid,
  add constraint cash_close_items_collection_fkey foreign key (tenant_id, collection_id)
    references platform.cash_collections (tenant_id, id),
  drop constraint cash_close_items_one_source,
  add constraint cash_close_items_one_source check (
    num_nonnulls(payment_id, expense_id, collection_id) = 1),
  drop constraint cash_close_items_bucket_check,
  add constraint cash_close_items_bucket_check check (
    bucket in ('cash_in', 'cash_refunds', 'cash_paid_out', 'cash_collected', 'deposit_cash_in',
      'deposit_cash_out')),
  drop constraint cash_close_items_bucket_source,
  -- Each bucket by name; one that is not named here is refused.
  add constraint cash_close_items_bucket_source check (
    case
      when bucket in ('cash_in', 'deposit_cash_in') then payment_id is not null and amount > 0
      when bucket in ('cash_refunds', 'deposit_cash_out')
        then payment_id is not null and amount < 0
      when bucket = 'cash_paid_out' then expense_id is not null and amount < 0
      when bucket = 'cash_collected' then collection_id is not null and amount < 0
      else false
    end);

-- A collection is in at most one live close.
create unique index cash_close_items_collection_live
  on platform.cash_close_items (collection_id) where live and collection_id is not null;
create index cash_close_items_collection
  on platform.cash_close_items (tenant_id, collection_id) where collection_id is not null;

-- 3. The movements (MONEY) ----------------------------------------------------------------------
-- As it stood (20270101001500), plus the collections.
create or replace function platform_private.cash_moves(
  p_tenant_id uuid,
  p_location_id uuid,
  p_uncounted boolean,
  p_since timestamp with time zone
)
returns table (
  source text,
  id uuid,
  business_date date,
  bucket text,
  amount bigint,
  at timestamp with time zone,
  entered_at timestamp with time zone,
  order_id uuid,
  who uuid
)
language sql
stable
security definer
set search_path = ''
as $function$
  with place as materialized (
    select l.timezone
    from platform.locations l
    where l.tenant_id = p_tenant_id and l.id = p_location_id
  ),
  candidates as materialized (
    select p.id, p.kind, p.amount, p.received_at,
      greatest(p.received_at, p.created_at) as entered_at, p.order_id, p.recorded_by
    from platform.payments p
    -- At most one row: a payment is in one live close at most
    -- (cash_close_items_payment_live).
    left join platform.cash_close_items i
      on i.tenant_id = p_tenant_id and i.payment_id = p.id and i.live
    where p.tenant_id = p_tenant_id
      and p.method = 'cash'
      and p.kind in ('payment', 'refund', 'deposit_in', 'deposit_out')
      and exists (select 1 from place)
      and (p_since is null or greatest(p.received_at, p.created_at) >= p_since)
      and (p_uncounted is false or i.id is null)
  ),
  orders as materialized (
    select distinct c.order_id from candidates c
  ),
  -- Where each belongs, as cash_location() says it, for all of them at once:
  -- the first rental's location, else the shop's default.
  first_rentals as materialized (
    select distinct on (n.order_id) n.order_id, n.location_id
    from platform.rentals n
    where n.tenant_id = p_tenant_id
      and n.order_id in (select o.order_id from orders o)
    order by n.order_id, n.position, n.id
  ),
  here as materialized (
    select o.order_id
    from orders o
    left join first_rentals f on f.order_id = o.order_id
    where coalesce(f.location_id,
      (select l.id from platform.locations l
       where l.tenant_id = p_tenant_id and l.is_default limit 1)) = p_location_id
  )
  select 'payment'::text, c.id,
    platform_private.cash_business_date(c.received_at, z.timezone),
    case c.kind
      when 'payment' then 'cash_in'
      when 'refund' then 'cash_refunds'
      when 'deposit_in' then 'deposit_cash_in'
      else 'deposit_cash_out'
    end,
    case when c.kind in ('payment', 'deposit_in') then c.amount else -c.amount end,
    c.received_at, c.entered_at, c.order_id, c.recorded_by
  from candidates c
  join here h on h.order_id = c.order_id
  cross join place z
  union all
  select 'expense'::text, e.id,
    platform_private.cash_business_date(e.at, z.timezone),
    'cash_paid_out'::text, -e.amount,
    e.at, greatest(e.at, e.created_at), null::uuid, e.recorded_by
  from platform.cash_expenses e
  cross join place z
  left join platform.cash_close_items i
    on i.tenant_id = p_tenant_id and i.expense_id = e.id and i.live
  where e.tenant_id = p_tenant_id
    and e.location_id = p_location_id
    and e.voided_at is null
    and (p_since is null or greatest(e.at, e.created_at) >= p_since)
    and (p_uncounted is false or i.id is null)
  union all
  -- `who` is who recorded it, as for an expense. Who took it is on the row.
  select 'collection'::text, k.id,
    platform_private.cash_business_date(k.at, z.timezone),
    'cash_collected'::text, -k.amount,
    k.at, greatest(k.at, k.created_at), null::uuid, k.recorded_by
  from platform.cash_collections k
  cross join place z
  left join platform.cash_close_items i
    on i.tenant_id = p_tenant_id and i.collection_id = k.id and i.live
  where k.tenant_id = p_tenant_id
    and k.location_id = p_location_id
    and k.voided_at is null
    and (p_since is null or greatest(k.at, k.created_at) >= p_since)
    and (p_uncounted is false or i.id is null);
$function$;

revoke all on function platform_private.cash_moves(uuid, uuid, boolean, timestamp with time zone)
  from public, anon, authenticated, service_role;

-- 4. Record (MONEY) -----------------------------------------------------------------------------
--   p_collection: { "location_id", "amount",
--     "collected_by"  who took it, a member of the shop; the caller when not
--                     given,
--     "note"          optional, 1 to 500 letters,
--     "idempotency_key" }
--   Answers { ok, reason, ... }: not_allowed, idempotency_key_required,
--   key_reused, not_found, invalid_collector; nothing is written by any of
--   them. An amount above what the drawer should hold is saved: the screen
--   warns (cash_close_preview(), drawer_now), the database never refuses it.
create function platform.record_cash_collection(p_tenant_id uuid, p_collection jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_me uuid := (select platform_private.app_uid());
  v_key text;
  v_location_id uuid;
  v_amount bigint;
  v_collected_by uuid;
  v_note text;
  v_idempotency uuid;
  v_currency text;
  v_at timestamptz;
  v_row platform.cash_collections%rowtype;
begin
  -- The request, by its JSON types, before any cast or read.
  if p_tenant_id is null or p_collection is null or jsonb_typeof(p_collection) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_collection) loop
    if v_key not in ('location_id', 'amount', 'collected_by', 'note', 'idempotency_key') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if coalesce(jsonb_typeof(p_collection -> 'note'), 'null') not in ('string', 'null') then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_location_id := platform_private.json_uuid(p_collection, 'location_id', 'invalid_request');
  v_amount := platform_private.json_whole(p_collection, 'amount', 'invalid_request');
  v_collected_by := platform_private.json_uuid(p_collection, 'collected_by', 'invalid_request');
  v_idempotency := platform_private.json_uuid(p_collection, 'idempotency_key', 'invalid_request');
  v_note := p_collection ->> 'note';
  if v_location_id is null or v_amount is null or v_amount < 1
    or char_length(v_note) > 500
    or btrim(v_note) = ''
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  if v_me is null
    or not platform_private.has_role(p_tenant_id, platform_private.cash_roles('record'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if v_idempotency is null then
    return jsonb_build_object('ok', false, 'reason', 'idempotency_key_required');
  end if;
  v_collected_by := coalesce(v_collected_by, v_me);

  -- A key seen before: the same request is answered with its row; anything
  -- different is key_reused. Nothing is written either way.
  select * into v_row
  from platform.cash_collections k
  where k.tenant_id = p_tenant_id and k.idempotency_key = v_idempotency;
  if found then
    if (v_row.location_id, v_row.amount, v_row.collected_by, v_row.note, v_row.recorded_by)
      is distinct from (v_location_id, v_amount, v_collected_by, v_note, v_me)
    then
      return jsonb_build_object('ok', false, 'reason', 'key_reused');
    end if;
    return jsonb_build_object(
      'ok', true, 'repeat', true, 'collection_id', v_row.id, 'at', v_row.at);
  end if;

  select t.currency into v_currency
  from platform.locations l
  join platform.tenants t on t.id = l.tenant_id
  where l.tenant_id = p_tenant_id and l.id = v_location_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if not exists (
    select 1 from platform.memberships m
    where m.tenant_id = p_tenant_id and m.user_id = v_collected_by
  ) then
    return jsonb_build_object('ok', false, 'reason', 'invalid_collector');
  end if;

  -- Dated now; it cannot be back-dated. No lock is waited for here.
  v_at := clock_timestamp();
  begin
    insert into platform.cash_collections (
      tenant_id, location_id, amount, currency, collected_by, recorded_by, at, note,
      idempotency_key)
    values (
      p_tenant_id, v_location_id, v_amount, v_currency, v_collected_by, v_me, v_at, v_note,
      v_idempotency)
    returning * into v_row;
  exception
    when unique_violation then
      -- The same key, sent twice at once: the other call's row is there now.
      select * into v_row
      from platform.cash_collections k
      where k.tenant_id = p_tenant_id and k.idempotency_key = v_idempotency;
      if not found then
        raise;
      end if;
      if (v_row.location_id, v_row.amount, v_row.collected_by, v_row.note, v_row.recorded_by)
        is distinct from (v_location_id, v_amount, v_collected_by, v_note, v_me)
      then
        return jsonb_build_object('ok', false, 'reason', 'key_reused');
      end if;
      return jsonb_build_object(
        'ok', true, 'repeat', true, 'collection_id', v_row.id, 'at', v_row.at);
  end;

  return jsonb_build_object(
    'ok', true, 'repeat', false, 'collection_id', v_row.id, 'at', v_row.at);
end;
$function$;

revoke all on function platform.record_cash_collection(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.record_cash_collection(uuid, jsonb) to authenticated;

comment on function platform.record_cash_collection(uuid, jsonb) is
  'Records cash collected from a location''s drawer, dated now: who took it and who recorded it. Counted by the next close; never cash paid out.';

-- 5. Void (MONEY) -------------------------------------------------------------------------------
create function platform.void_cash_collection(
  p_tenant_id uuid,
  p_collection_id uuid,
  p_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_me uuid := (select platform_private.app_uid());
  v_location_id uuid;
  v_now timestamptz;
  v_row platform.cash_collections%rowtype;
begin
  if p_tenant_id is null or p_collection_id is null or char_length(p_reason) > 500 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_me is null
    or not platform_private.has_role(p_tenant_id, platform_private.cash_roles('void'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    return jsonb_build_object('ok', false, 'reason', 'reason_needed');
  end if;

  -- Where it is, read with no lock (a collection never changes its location).
  select k.location_id into v_location_id
  from platform.cash_collections k
  where k.tenant_id = p_tenant_id and k.id = p_collection_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- The one lock: the location's row, where a close of it takes its turn.
  perform 1 from platform.locations l
  where l.tenant_id = p_tenant_id and l.id = v_location_id
  for no key update;
  v_now := clock_timestamp();

  -- Read again under it.
  select * into v_row
  from platform.cash_collections k
  where k.tenant_id = p_tenant_id and k.id = p_collection_id;
  if v_row.voided_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'already_voided');
  end if;
  if exists (
    select 1 from platform.cash_close_items i
    where i.tenant_id = p_tenant_id and i.collection_id = p_collection_id and i.live
  ) then
    return jsonb_build_object('ok', false, 'reason', 'collection_closed');
  end if;

  update platform.cash_collections k
  set voided_at = v_now, voided_by = v_me, void_reason = p_reason
  where k.id = p_collection_id;

  return jsonb_build_object('ok', true, 'collection_id', p_collection_id, 'voided_at', v_now);
end;
$function$;

revoke all on function platform.void_cash_collection(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function platform.void_cash_collection(uuid, uuid, text) to authenticated;

comment on function platform.void_cash_collection(uuid, uuid, text) is
  'Voids a cash collection, once, with a reason, while no live close has counted it.';

-- 6. The preview (MONEY) ------------------------------------------------------------------------
-- As it stood (20270101001700), plus the figure, who took each collection and
-- drawer_now.
create or replace function platform.cash_close_preview(p_tenant_id uuid, p_location_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_me uuid := (select platform_private.app_uid());
  v_zone text;
  v_currency text;
  v_today date;
  v_start_date date;
  v_start_zone text;
  v_last platform.cash_closes%rowtype;
  v_before bigint;
  v_reopened_float bigint;
  v_moved bigint;
  v_figures jsonb;
  v_rows jsonb;
  v_ahead jsonb;
  v_takings jsonb;
begin
  if p_tenant_id is null or p_location_id is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_me is null
    or not platform_private.has_role(p_tenant_id, platform_private.cash_roles('read'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  select l.timezone, t.currency into v_zone, v_currency
  from platform.locations l
  join platform.tenants t on t.id = l.tenant_id
  where l.tenant_id = p_tenant_id and l.id = p_location_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  v_today := platform_private.cash_business_date(clock_timestamp(), v_zone);

  -- The start line.
  select c.business_date, c.timezone into v_start_date, v_start_zone
  from platform.cash_closes c
  where c.tenant_id = p_tenant_id and c.location_id = p_location_id
  order by c.at, c.id limit 1;
  if not found then
    v_start_date := v_today;
    v_start_zone := v_zone;
  end if;

  -- The last live close, and the latest reopened one since.
  select * into v_last
  from platform.cash_closes c
  where c.tenant_id = p_tenant_id and c.location_id = p_location_id and c.status = 'closed'
  order by c.at desc, c.id desc limit 1;
  select c.cash_removed, case when v_last.id is null then c.opening_float end
    into v_before, v_reopened_float
  from platform.cash_closes c
  where c.tenant_id = p_tenant_id and c.location_id = p_location_id and c.status = 'reopened'
    and (v_last.id is null or c.at > v_last.at)
  order by c.at desc, c.id desc limit 1;
  v_before := coalesce(v_before, 0);

  -- The uncounted movements: up to today, and those dated ahead.
  with moves as materialized (
    select m.*, m.business_date > v_today as ahead,
      exists (
        select 1 from platform.cash_closes c
        where c.tenant_id = p_tenant_id and c.location_id = p_location_id
          and c.status = 'closed' and c.business_date >= m.business_date) as late,
      o.number as order_number, k.collected_by
    from platform_private.cash_moves(
      p_tenant_id, p_location_id, true,
      (v_start_date - 3)::timestamp at time zone 'UTC') m
    left join platform.orders o on o.tenant_id = p_tenant_id and o.id = m.order_id
    left join platform.cash_collections k
      on m.source = 'collection' and k.tenant_id = p_tenant_id and k.id = m.id
    where platform_private.cash_business_date(m.entered_at, v_start_zone) >= v_start_date
  ),
  shown as (
    select m.ahead, m.at, m.id, jsonb_build_object(
      'source', m.source, 'id', m.id, 'business_date', m.business_date, 'bucket', m.bucket,
      'amount', m.amount, 'at', m.at, 'order_id', m.order_id, 'order_number', m.order_number,
      'who', m.who, 'collected_by', m.collected_by, 'late', m.late) as entry
    from moves m
  )
  select
    (select jsonb_build_object(
      'cash_in', coalesce(sum(m.amount) filter (where m.bucket = 'cash_in'), 0),
      'cash_refunds', coalesce(-sum(m.amount) filter (where m.bucket = 'cash_refunds'), 0),
      'cash_paid_out', coalesce(-sum(m.amount) filter (where m.bucket = 'cash_paid_out'), 0),
      'cash_collected', coalesce(-sum(m.amount) filter (where m.bucket = 'cash_collected'), 0),
      'deposit_cash_in',
        coalesce(sum(m.amount) filter (where m.bucket = 'deposit_cash_in'), 0),
      'deposit_cash_out',
        coalesce(-sum(m.amount) filter (where m.bucket = 'deposit_cash_out'), 0),
      'removed_before', v_before)
     from moves m where not m.ahead),
    (select coalesce(sum(m.amount), 0) from moves m where not m.ahead),
    (select coalesce(jsonb_agg(s.entry order by s.at, s.id), '[]') from shown s where not s.ahead),
    (select coalesce(jsonb_agg(s.entry order by s.at, s.id), '[]') from shown s where s.ahead)
    into v_figures, v_moved, v_rows, v_ahead;

  -- For information, never in the drawer: today's payments and refunds by
  -- every other method, each as its own figure. A kept deposit is a payment
  -- with method deposit. The day comes first (a coarse range on the time,
  -- then the date itself); an order's location is looked up only for the
  -- day's orders.
  with day as materialized (
    select p.order_id, p.kind, p.method, p.amount
    from platform.payments p
    where p.tenant_id = p_tenant_id
      and p.kind in ('payment', 'refund') and p.method <> 'cash'
      and p.received_at >= (v_today - 2)::timestamp at time zone 'UTC'
      and p.received_at < (v_today + 3)::timestamp at time zone 'UTC'
      and platform_private.cash_business_date(p.received_at, v_zone) = v_today
  ),
  here as materialized (
    select o.order_id
    from (select distinct d.order_id from day d) o
    where platform_private.cash_location(p_tenant_id, o.order_id) = p_location_id
  ),
  by_method as (
    select d.method,
      coalesce(sum(d.amount) filter (where d.kind = 'payment'), 0) as received,
      coalesce(sum(d.amount) filter (where d.kind = 'refund'), 0) as refunded
    from day d
    join here h on h.order_id = d.order_id
    group by d.method
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'method', b.method, 'received', b.received, 'refunded', b.refunded)
      order by b.method), '[]')
    into v_takings
  from by_method b;

  return jsonb_build_object(
    'ok', true,
    'today', v_today,
    'timezone', v_zone,
    'currency', v_currency,
    'start_date', v_start_date,
    'last_close', case when v_last.id is not null then jsonb_build_object(
      'id', v_last.id, 'business_date', v_last.business_date, 'at', v_last.at,
      'closed_by', v_last.closed_by, 'expected_cash', v_last.expected_cash,
      'counted_cash', v_last.counted_cash, 'difference', v_last.difference,
      'cash_removed', v_last.cash_removed) end,
    'closed_today', exists (
      select 1 from platform.cash_closes c
      where c.tenant_id = p_tenant_id and c.location_id = p_location_id
        and c.status = 'closed' and c.business_date = v_today),
    'float_carried', v_last.counted_cash - v_last.cash_removed,
    -- The float to type again when every close so far was reopened: their
    -- movements count again, so what is in the drawer now is not it.
    'reopened_float', v_reopened_float,
    -- Handed back whole as close_cash()'s "seen".
    'figures', v_figures,
    -- What should be in the drawer now: expected cash less what a reopened
    -- close had already taken out. For a warning alone. Never in "figures":
    -- close_cash() refuses a "seen" with any other key. Empty only when the
    -- location has no close at all, so no float is known.
    'drawer_now',
      coalesce(v_last.counted_cash - v_last.cash_removed, v_reopened_float)
        + v_moved - v_before,
    'rows', v_rows,
    'dated_ahead', v_ahead,
    'other_takings', v_takings);
end;
$function$;

revoke all on function platform.cash_close_preview(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.cash_close_preview(uuid, uuid) to authenticated;

comment on function platform.cash_close_preview(uuid, uuid) is
  'What a location''s cash close would count now: the seven figures close_cash() must be sent back as seen, their rows, the float to carry, what should be in the drawer now, and today''s takings by other methods. Reads only.';

-- 7. Close (MONEY) ------------------------------------------------------------------------------
-- As it stood (20270101001700), plus the figure. "seen" has seven keys, all
-- required: "cash_in", "cash_refunds", "cash_paid_out", "cash_collected",
-- "deposit_cash_in", "deposit_cash_out", "removed_before".
create or replace function platform.close_cash(p_tenant_id uuid, p_close jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_me uuid := (select platform_private.app_uid());
  v_key text;
  v_seen jsonb;
  v_location_id uuid;
  v_date date;
  v_float bigint;
  v_counted bigint;
  v_removed bigint;
  v_removed_before bigint;
  v_note text;
  v_idempotency uuid;
  v_seen_in bigint;
  v_seen_refunds bigint;
  v_seen_paid_out bigint;
  v_seen_collected bigint;
  v_seen_deposit_in bigint;
  v_seen_deposit_out bigint;
  v_seen_before bigint;
  v_zone text;
  v_now timestamptz;
  v_today date;
  v_start_date date;
  v_start_zone text;
  v_last platform.cash_closes%rowtype;
  v_row platform.cash_closes%rowtype;
  v_moves jsonb;
  v_in bigint;
  v_refunds bigint;
  v_paid_out bigint;
  v_collected bigint;
  v_deposit_in bigint;
  v_deposit_out bigint;
  v_before bigint;
  v_expected bigint;
  v_constraint text;
begin
  -- 1. The request, by its JSON types, before any cast, read or lock.
  if p_tenant_id is null or p_close is null or jsonb_typeof(p_close) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_close) loop
    if v_key not in (
      'location_id', 'business_date', 'opening_float', 'counted_cash', 'cash_removed',
      'cash_removed_before', 'seen', 'note', 'idempotency_key')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_seen := p_close -> 'seen';
  if jsonb_typeof(v_seen) is distinct from 'object'
    or coalesce(jsonb_typeof(p_close -> 'note'), 'null') not in ('string', 'null')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_seen) loop
    if v_key not in (
      'cash_in', 'cash_refunds', 'cash_paid_out', 'cash_collected', 'deposit_cash_in',
      'deposit_cash_out', 'removed_before')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_location_id := platform_private.json_uuid(p_close, 'location_id', 'invalid_request');
  v_date := platform_private.json_day(p_close, 'business_date', 'invalid_request');
  v_float := platform_private.json_whole(p_close, 'opening_float', 'invalid_request');
  v_counted := platform_private.json_whole(p_close, 'counted_cash', 'invalid_request');
  v_removed := platform_private.json_whole(p_close, 'cash_removed', 'invalid_request');
  v_removed_before :=
    platform_private.json_whole(p_close, 'cash_removed_before', 'invalid_request');
  v_note := p_close ->> 'note';
  v_idempotency := platform_private.json_uuid(p_close, 'idempotency_key', 'invalid_request');
  v_seen_in := platform_private.json_whole(v_seen, 'cash_in', 'invalid_request');
  v_seen_refunds := platform_private.json_whole(v_seen, 'cash_refunds', 'invalid_request');
  v_seen_paid_out := platform_private.json_whole(v_seen, 'cash_paid_out', 'invalid_request');
  v_seen_collected := platform_private.json_whole(v_seen, 'cash_collected', 'invalid_request');
  v_seen_deposit_in := platform_private.json_whole(v_seen, 'deposit_cash_in', 'invalid_request');
  v_seen_deposit_out :=
    platform_private.json_whole(v_seen, 'deposit_cash_out', 'invalid_request');
  v_seen_before := platform_private.json_whole(v_seen, 'removed_before', 'invalid_request');
  if v_location_id is null or v_date is null or v_float is null or v_counted is null
    or v_removed is null or v_removed_before is null
    or v_seen_in is null or v_seen_refunds is null or v_seen_paid_out is null
    or v_seen_collected is null
    or v_seen_deposit_in is null or v_seen_deposit_out is null or v_seen_before is null
    or v_removed_before > v_removed
    or v_removed > v_counted
    -- Never more than was shown: more cash taken out now goes in cash_removed.
    or v_removed_before > v_seen_before
    or char_length(v_note) > 2000
    or btrim(v_note) = ''
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  -- 2. Who.
  if v_me is null
    or not platform_private.has_role(p_tenant_id, platform_private.cash_roles('close'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if v_idempotency is null then
    return jsonb_build_object('ok', false, 'reason', 'idempotency_key_required');
  end if;

  -- 3. The one lock: the location's row, where another close, a reopen and
  -- a void of it take their turns.
  select l.timezone into v_zone
  from platform.locations l
  where l.tenant_id = p_tenant_id and l.id = v_location_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- 4. Now, read once with the lock in hand.
  v_now := clock_timestamp();
  v_today := platform_private.cash_business_date(v_now, v_zone);

  -- 5. A key seen before. Only a true resend is answered with its close: the
  -- same caller, everything typed the same, and that close still live.
  -- "seen" is not compared (the figures may have moved since). Before the
  -- date is looked at: a resend just after midnight gets its first answer.
  select * into v_row
  from platform.cash_closes c
  where c.tenant_id = p_tenant_id and c.idempotency_key = v_idempotency;
  if found then
    if v_row.status <> 'closed'
      or (v_row.closed_by, v_row.location_id, v_row.business_date, v_row.opening_float,
          v_row.counted_cash, v_row.cash_removed, v_row.cash_removed_before, v_row.note)
        is distinct from (v_me, v_location_id, v_date, v_float,
          v_counted, v_removed, v_removed_before, v_note)
    then
      return jsonb_build_object('ok', false, 'reason', 'key_reused');
    end if;
    return jsonb_build_object(
      'ok', true, 'repeat', true, 'close_id', v_row.id, 'at', v_row.at,
      'business_date', v_row.business_date, 'expected_cash', v_row.expected_cash,
      'counted_cash', v_row.counted_cash, 'difference', v_row.difference,
      'cash_removed', v_row.cash_removed);
  end if;

  -- 6. The day.
  if v_date <> v_today then
    return jsonb_build_object('ok', false, 'reason', 'date_changed', 'today', v_today);
  end if;
  select * into v_row
  from platform.cash_closes c
  where c.tenant_id = p_tenant_id and c.location_id = v_location_id and c.status = 'closed'
    and c.business_date >= v_today
  order by c.business_date limit 1;
  if found then
    -- A live close dated later: only after the location's zone was moved back.
    return jsonb_build_object(
      'ok', false,
      'reason', case when v_row.business_date = v_today
        then 'already_closed' else 'earlier_than_last_close' end,
      'close_id', v_row.id, 'business_date', v_row.business_date,
      'closed_by', v_row.closed_by, 'at', v_row.at);
  end if;

  -- 7. The start line, the last live close, and what a reopened close since
  -- had already taken out. The lock keeps the location's closes still.
  select c.business_date, c.timezone into v_start_date, v_start_zone
  from platform.cash_closes c
  where c.tenant_id = p_tenant_id and c.location_id = v_location_id
  order by c.at, c.id limit 1;
  if not found then
    v_start_date := v_today;
    v_start_zone := v_zone;
  end if;
  select * into v_last
  from platform.cash_closes c
  where c.tenant_id = p_tenant_id and c.location_id = v_location_id and c.status = 'closed'
  order by c.at desc, c.id desc limit 1;
  select c.cash_removed into v_before
  from platform.cash_closes c
  where c.tenant_id = p_tenant_id and c.location_id = v_location_id and c.status = 'reopened'
    and (v_last.id is null or c.at > v_last.at)
  order by c.at desc, c.id desc limit 1;
  v_before := coalesce(v_before, 0);

  -- 8. ONE read of the movements. The figures and the items both come from
  -- it; the ledger is not read again.
  select
    coalesce(jsonb_agg(jsonb_build_object(
      'source', m.source, 'id', m.id, 'business_date', m.business_date,
      'bucket', m.bucket, 'amount', m.amount)), '[]'),
    coalesce(sum(m.amount) filter (where m.bucket = 'cash_in'), 0),
    coalesce(-sum(m.amount) filter (where m.bucket = 'cash_refunds'), 0),
    coalesce(-sum(m.amount) filter (where m.bucket = 'cash_paid_out'), 0),
    coalesce(-sum(m.amount) filter (where m.bucket = 'cash_collected'), 0),
    coalesce(sum(m.amount) filter (where m.bucket = 'deposit_cash_in'), 0),
    coalesce(-sum(m.amount) filter (where m.bucket = 'deposit_cash_out'), 0)
    into v_moves, v_in, v_refunds, v_paid_out, v_collected, v_deposit_in, v_deposit_out
  from platform_private.cash_moves(
    p_tenant_id, v_location_id, true,
    (v_start_date - 3)::timestamp at time zone 'UTC') m
  where platform_private.cash_business_date(m.entered_at, v_start_zone) >= v_start_date
    and m.business_date <= v_today;

  -- 9. What the caller saw, then the note.
  if v_in <> v_seen_in
    or v_refunds <> v_seen_refunds
    or v_paid_out <> v_seen_paid_out
    or v_collected <> v_seen_collected
    or v_deposit_in <> v_seen_deposit_in
    or v_deposit_out <> v_seen_deposit_out
    or v_before <> v_seen_before
  then
    return jsonb_build_object('ok', false, 'reason', 'figures_changed',
      'figures', jsonb_build_object(
        'cash_in', v_in, 'cash_refunds', v_refunds, 'cash_paid_out', v_paid_out,
        'cash_collected', v_collected, 'deposit_cash_in', v_deposit_in,
        'deposit_cash_out', v_deposit_out,
        'removed_before', v_before));
  end if;
  v_expected := v_float + v_in - v_refunds - v_paid_out - v_collected
    + v_deposit_in - v_deposit_out;
  if v_note is null and (v_counted <> v_expected or v_removed_before < v_before) then
    return jsonb_build_object('ok', false, 'reason', 'note_needed',
      'expected_cash', v_expected, 'difference', v_counted - v_expected);
  end if;

  -- 10. ONE write: the close and its items, from the same variable.
  begin
    with made as (
      insert into platform.cash_closes (
        tenant_id, location_id, business_date, timezone, currency, opening_float,
        float_carried, cash_in, cash_refunds, cash_paid_out, cash_collected, deposit_cash_in,
        deposit_cash_out, expected_cash, counted_cash, difference, cash_removed,
        cash_removed_before, note, closed_by, at, idempotency_key)
      select p_tenant_id, v_location_id, v_today, v_zone, t.currency, v_float,
        v_last.counted_cash - v_last.cash_removed, v_in, v_refunds, v_paid_out,
        v_collected, v_deposit_in, v_deposit_out, v_expected, v_counted, v_counted - v_expected,
        v_removed,
        v_removed_before, v_note, v_me, v_now, v_idempotency
      from platform.tenants t
      where t.id = p_tenant_id
      returning *
    ),
    items as (
      insert into platform.cash_close_items (
        tenant_id, close_id, payment_id, expense_id, collection_id, business_date, bucket,
        amount, late)
      select p_tenant_id, made.id,
        case when m.source = 'payment' then m.id end,
        case when m.source = 'expense' then m.id end,
        case when m.source = 'collection' then m.id end,
        m.business_date, m.bucket, m.amount,
        -- This statement does not see the close it makes: another live
        -- close of the location, dated on or after the movement.
        exists (
          select 1 from platform.cash_closes c
          where c.tenant_id = p_tenant_id and c.location_id = v_location_id
            and c.status = 'closed' and c.business_date >= m.business_date)
      from made
      cross join jsonb_to_recordset(v_moves) as m(
        source text, id uuid, business_date date, bucket text, amount bigint)
    )
    select * into v_row from made;
  exception
    when unique_violation then
      get stacked diagnostics v_constraint = constraint_name;
      -- The key, used at another location at the same moment.
      if v_constraint = 'cash_closes_idempotency_key' then
        return jsonb_build_object('ok', false, 'reason', 'key_reused');
      end if;
      -- A movement that another location's close counted at the same moment
      -- (its order got its first rental there in between).
      if v_constraint in ('cash_close_items_payment_live', 'cash_close_items_expense_live',
        'cash_close_items_collection_live')
      then
        return jsonb_build_object('ok', false, 'reason', 'try_again');
      end if;
      raise;
  end;

  return jsonb_build_object(
    'ok', true, 'repeat', false, 'close_id', v_row.id, 'at', v_row.at,
    'business_date', v_row.business_date, 'expected_cash', v_row.expected_cash,
    'counted_cash', v_row.counted_cash, 'difference', v_row.difference,
    'cash_removed', v_row.cash_removed);
end;
$function$;

revoke all on function platform.close_cash(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.close_cash(uuid, jsonb) to authenticated;

-- 8. The currency lock knows about collections --------------------------------------------------
-- As it stood (20270101001500), plus the last line.
create or replace function platform.currency_locked(p_tenant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select platform_private.is_member(p_tenant_id) and (
    exists (select 1 from platform.product_pricing where tenant_id = p_tenant_id)
    or exists (select 1 from platform.price_templates where tenant_id = p_tenant_id)
    or exists (select 1 from platform.pricing_settings where tenant_id = p_tenant_id)
    or exists (select 1 from platform.unit_financials where tenant_id = p_tenant_id)
    or exists (select 1 from platform.unit_renewal_costs where tenant_id = p_tenant_id)
    or exists (
      select 1 from platform.coupons
      where tenant_id = p_tenant_id and (kind = 'fixed' or min_spend is not null)
    )
    or exists (select 1 from platform.coupon_redemptions where tenant_id = p_tenant_id)
    or exists (select 1 from platform.orders where tenant_id = p_tenant_id)
    or exists (select 1 from platform.cash_expenses where tenant_id = p_tenant_id)
    or exists (select 1 from platform.cash_closes where tenant_id = p_tenant_id)
    or exists (select 1 from platform.cash_collections where tenant_id = p_tenant_id)
  );
$function$;

revoke all on function platform.currency_locked(uuid) from public, anon;
grant execute on function platform.currency_locked(uuid) to authenticated, service_role;

-- 9. End check ----------------------------------------------------------------------------------
do $check$
declare
  v record;
  v_oid oid := 'platform.cash_collections'::regclass;
begin
  -- The table: row security on, one policy, read-only for the API roles.
  if not (select c.relrowsecurity from pg_class c where c.oid = v_oid)
    or (select count(*) from pg_policy p where p.polrelid = v_oid) <> 1
  then
    raise exception 'cash_collections: row security off, or not exactly one policy';
  end if;
  if (
    select array_agg(a.grantee::regrole::text || ' ' || a.privilege_type
      order by a.grantee::regrole::text, a.privilege_type)
    from pg_class c, aclexplode(c.relacl) a
    where c.oid = v_oid and a.grantee <> c.relowner
  ) is distinct from array['authenticated SELECT', 'service_role SELECT']
  then
    raise exception 'cash_collections: grants are not SELECT for authenticated and service_role alone';
  end if;
  -- The guard on update and delete, the truncate guard and the audit.
  if (select count(*) from pg_trigger t
      where t.tgrelid = v_oid and not t.tgisinternal
        and t.tgname in ('cash_collections_guard', 'cash_collections_no_truncate',
          'cash_collections_audit')) <> 3
  then
    raise exception 'cash_collections: a guard or the audit is missing';
  end if;

  -- No table has both a deleting and a refusing key to one parent
  -- (currency-keys.test.ts): both keys to tenants delete.
  if exists (
    select 1 from pg_constraint c
    where c.contype = 'f'
      and c.conrelid in (v_oid, 'platform.cash_close_items'::regclass)
    group by c.conrelid, c.confrelid
    having bool_or(c.confdeltype in ('c', 'n', 'd')) and bool_or(c.confdeltype in ('a', 'r'))
  ) then
    raise exception 'a cash table has a deleting and a refusing key to one parent';
  end if;

  -- The functions, new and re-created: definer, volatility, pinned settings,
  -- and executable by exactly who they should be (grantees besides the owner).
  for v in
    select * from (values
      ('platform_private.cash_collections_guard()', array['search_path=""'], 'v',
        array[]::text[]),
      ('platform.record_cash_collection(uuid,jsonb)',
        array['lock_timeout=6s', 'search_path=""'], 'v', array['authenticated']),
      ('platform.void_cash_collection(uuid,uuid,text)',
        array['lock_timeout=6s', 'search_path=""'], 'v', array['authenticated']),
      ('platform_private.cash_moves(uuid,uuid,boolean,timestamp with time zone)',
        array['search_path=""'], 's', array[]::text[]),
      ('platform.cash_close_preview(uuid,uuid)', array['search_path=""'], 's',
        array['authenticated']),
      ('platform.close_cash(uuid,jsonb)', array['lock_timeout=6s', 'search_path=""'], 'v',
        array['authenticated']),
      ('platform.currency_locked(uuid)', array['search_path=""'], 's',
        array['authenticated', 'service_role'])
    ) as t(name, config, volatility, grantees)
  loop
    if to_regprocedure(v.name) is null or not exists (
      select from pg_proc p
      where p.oid = to_regprocedure(v.name)
        and p.prosecdef
        and p.provolatile::text = v.volatility
        and (select array_agg(c order by c) from unnest(p.proconfig) c) = v.config
        and p.proacl is not null
        and coalesce((
          select array_agg(distinct a.grantee::regrole::text order by a.grantee::regrole::text)
          from aclexplode(p.proacl) a
          where a.grantee <> p.proowner), array[]::text[]) = v.grantees
    ) then
      raise exception '%: missing, not pinned, or executable by someone it should not be',
        v.name;
    end if;
  end loop;
end
$check$;
