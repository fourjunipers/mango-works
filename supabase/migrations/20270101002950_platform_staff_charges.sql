-- Extra charges typed by staff (Mark, 23 Dec 2026): damage, a lost item,
-- fuel, cleaning, or something else, on a bike that is out or came back.
-- Until now no screen could write a charge by hand, so a deposit could not
-- be kept on an order that was fully paid.
--
-- This migration brings:
--   order_charges.kind 'staff_charge'   a kind of its own, that no edit of
--                                       the order re-prices or replaces.
--   platform.staff_charges              one row beside each: the order, the
--                                       rental and the BIKE (a rental can
--                                       have had two after a swap), why, a
--                                       note, who, when, and the void.
--   platform.add_staff_charge(tenant, request)   owner, manager, staff: the
--                                       order and the bike.
--   platform.add_unit_charge(tenant, request)    the same three and the
--                                       mechanic: the bike and the hand-over
--                                       he was shown. It answers "saved" or
--                                       a reason, nothing of the order.
--   platform.unit_charge_target(tenant, unit)    the same four: whether the
--                                       bike is out or came back, since when,
--                                       and the id of that hand-over. A read.
--   platform.void_staff_charge(tenant, request)  owner, manager, staff.
--   platform.staff_charges_with_money(tenant, order)  who reads the order:
--                                       which of its staff charges the void
--                                       would refuse for the money on them.
--                                       A read.
--   platform_private: staff_charge_roles(), staff_charge_limit(),
--     staff_charge_vat(), unit_handover(), add_staff_charge_core(),
--     staff_charge_has_money(), staff_charges_guard(), staff_charges_audit()
-- and re-creates two functions, each behind a guard on the body its latest
-- migration left:
--   platform_private.replace_charges()  a request that names a staff charge
--                                       is answered charges_changed.
--   platform.order_history()            the two new actions.
--
-- MONEY.
--   * The amount is always typed: more than 0, whole minor units of the
--     order's currency, at most staff_charge_limit() (1,000,000,000 minor
--     units: 10,000,000.00 in a currency with cents).
--   * The charge is written by store_charges(), unchanged, as every other:
--     it takes the kind from its caller and checks that the parts add up.
--     One 'fee' line on the rental. It is due at once (due_at is null, as an
--     addition's), so what was due before it is paid first.
--   * No VAT (Mark: until the accountant has answered). staff_charge_vat()
--     is the one place that says so. Charges already written keep what they
--     were written with.
--   * Free credit on the order pays it by itself (apply_order_credit()).
--   * A void needs a charge with no payment on it. What a credit charge of
--     the order paid by itself is no payment (it can't be refunded from
--     here): the void frees it again. The same rule as revert_return().
--   * A canceled order voids it with the others and a restore opens it
--     again; staff_charges.voided_at says only what void_staff_charge() did,
--     so whether a charge counts is read from order_charges.status.
--
-- THE TYPED TEXT (the note, the void's reason) is in platform.staff_charges
-- and nowhere else: the audit says only that there is one. The functions
-- check it before they write, so no constraint's message repeats it.
--
-- Locks (root CLAUDE.md, Lock order): the order's row `for no key update`
-- first, with nothing in hand; then the bike's row `for key share` (3.2);
-- then the charge and its row (3.9). No advisory lock: no block moves.
-- add_unit_charge() finds the order of the hand-over it was sent with no lock
-- (a reservation never changes its order), and asks under that order's row
-- whether it is still the bike's hand-over (handover_changed when it is not:
-- the next customer is never charged unseen). 6-second lock timeout.
-- unit_charge_target() and staff_charges_with_money() are reads: stable, no
-- lock.
--
-- This migration's own locks: SHARE ROW EXCLUSIVE on the tables the new keys
-- point at, then ACCESS EXCLUSIVE on order_charges for its kind check, under
-- the 3-second transaction-local lock timeout: a wait fails with nothing
-- kept (55P03) and the push can be sent again.
--
-- Written once for Supabase and Neon: no auth.*, no extension, no role
-- setting. The two functions that take an amount are price writers: on Neon
-- supabase/neon-only/20270101002960_platform_staff_charge_grants.sql moves
-- them from authenticated to platform_server.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.tenants in share row exclusive mode;
  lock table platform.users in share row exclusive mode;
  lock table platform.orders in share row exclusive mode;
  lock table platform.units in share row exclusive mode;
  lock table platform.rentals in share row exclusive mode;
  lock table platform.order_charges in access exclusive mode;
end
$$;

-- 0. The functions re-created below, and those this rests on, are as their latest migrations left
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in
    select * from (values
      -- Re-created.
      ('platform_private.replace_charges(uuid,uuid,jsonb,boolean,boolean)',
        'ffa29a06e5a6f29bbe890113e9994560'),
      ('platform.order_history(uuid,uuid)', '1475c224d7116175a84be0e6f2ce0947'),
      -- Relied on.
      ('platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean,text[])',
        '35bc2d651c585a10eccae4666dc07b83'),
      ('platform_private.apply_order_credit(uuid,uuid)', '61ab839f5badaffe78f7dbbef3bab0d2'),
      ('platform_private.order_charge_money(uuid,uuid)', '8226ea26e769f8edaf72020a1ac72277'),
      ('platform_private.order_balance(uuid,uuid)', '526c0506129d889af33524bbeb05d52c'),
      ('platform_private.order_charges_guard()', '876c7fc14cff5e3b464b1cd043dcc400'),
      ('platform_private.void_order_charges(uuid,uuid)', '293493d5262d6d062424e3b3dc8375a9'),
      ('platform.restore_order(uuid,uuid)', '6cdcf23785d725d7d4ebdeb9a7ebde4d')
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

-- 1. The kind -----------------------------------------------------------------------------------
alter table platform.order_charges
  drop constraint order_charges_kind_check,
  add constraint order_charges_kind_check check (
    kind in ('booking', 'period', 'extension', 'addition', 'swap', 'early_return', 'late_return',
      'difference', 'cancellation_fee', 'staff_charge'));

-- 2. What the table and the functions share ------------------------------------------------------
create function platform_private.staff_charge_roles(p_action text)
returns platform.platform_role[]
language sql
immutable
set search_path = ''
as $function$
  select case p_action
    when 'read' then '{owner,manager,staff}'::platform.platform_role[]
    when 'add' then '{owner,manager,staff}'::platform.platform_role[]
    when 'void' then '{owner,manager,staff}'::platform.platform_role[]
    -- By the bike alone: the mechanic sees no order, customer or money.
    when 'add_by_unit' then '{owner,manager,staff,mechanic}'::platform.platform_role[]
    -- An unknown action is nobody's. Never null: my_tenant_ids(null) means
    -- every role.
    else '{}'::platform.platform_role[]
  end;
$function$;

create function platform_private.staff_charge_limit()
returns bigint
language sql
immutable
set search_path = ''
as $function$
  select 1000000000::bigint;
$function$;

-- The VAT on a staff charge: THE one place (Mark, 23 Dec 2026: none on any
-- reason until the accountant has answered). To change it, re-create this
-- function: it gets the shop, the reason and the typed amount, and gives the
-- charge's total, tax_total, rate_groups and non_taxable, and the line's own
-- tax keys, in store_charges()'s shape, which checks that they add up.
create function platform_private.staff_charge_vat(
  p_tenant_id uuid,
  p_reason text,
  p_amount bigint
)
returns jsonb
language sql
stable
set search_path = ''
as $function$
  select jsonb_build_object(
    'total', p_amount,
    'tax_total', 0,
    'rate_groups', '[]'::jsonb,
    'non_taxable', p_amount,
    'line', '{}'::jsonb);
$function$;

revoke all on function
  platform_private.staff_charge_roles(text),
  platform_private.staff_charge_limit(),
  platform_private.staff_charge_vat(uuid, text, bigint)
from public, anon, authenticated, service_role;
-- The row policy asks it as the reader (as it does cash_roles()).
grant execute on function platform_private.staff_charge_roles(text) to authenticated;

-- 3. The table ----------------------------------------------------------------------------------
create table platform.staff_charges (
  charge_id uuid primary key,
  tenant_id uuid not null references platform.tenants (id) on delete cascade,
  order_id uuid not null,
  rental_id uuid not null,
  unit_id uuid not null,
  reason text not null constraint staff_charges_reason_check check (
    reason in ('damage', 'lost_item', 'fuel', 'cleaning', 'other')),
  note text constraint staff_charges_note_check check (char_length(note) between 1 and 500),
  created_by uuid not null constraint staff_charges_created_by_fkey references platform.users (id),
  created_at timestamptz not null,
  idempotency_key uuid not null,
  voided_at timestamptz,
  voided_by uuid constraint staff_charges_voided_by_fkey references platform.users (id),
  void_reason text constraint staff_charges_void_reason_check check (
    char_length(void_reason) between 1 and 500),
  constraint staff_charges_idempotency_key unique (tenant_id, idempotency_key),
  constraint staff_charges_charge_fkey foreign key (tenant_id, order_id, charge_id)
    references platform.order_charges (tenant_id, order_id, id),
  constraint staff_charges_rental_fkey foreign key (tenant_id, order_id, rental_id)
    references platform.rentals (tenant_id, order_id, id),
  constraint staff_charges_unit_fkey foreign key (tenant_id, unit_id)
    references platform.units (tenant_id, id),
  constraint staff_charges_other_needs_note check (reason <> 'other' or note is not null),
  -- Voided: when, by whom and why, all three or none.
  constraint staff_charges_void_together check (
    (voided_at is null and voided_by is null and void_reason is null)
    or (voided_at is not null and voided_by is not null and void_reason is not null))
);

comment on table platform.staff_charges is
  'What staff typed beside each order_charges row of kind staff_charge: the bike, why, a note, who. Written only by add_staff_charge() and add_unit_charge(); voided once by void_staff_charge(). Whether the charge counts is order_charges.status: a canceled order voids it there alone.';
comment on column platform.staff_charges.unit_id is
  'The bike it is about. Not always the rental''s bike now: a rental can have had two after a swap.';
comment on column platform.staff_charges.note is
  'Typed by a person: never copied to the audit, a log or an error.';

create index staff_charges_order on platform.staff_charges (tenant_id, order_id);
create index staff_charges_unit on platform.staff_charges (tenant_id, unit_id, created_at);
create index staff_charges_rental on platform.staff_charges (tenant_id, rental_id);
create index staff_charges_created_by on platform.staff_charges (created_by);
create index staff_charges_voided_by
  on platform.staff_charges (voided_by) where voided_by is not null;

alter table platform.staff_charges enable row level security;

create policy "Owners, managers and staff read staff charges" on platform.staff_charges
  for select to authenticated
  using (
    tenant_id = any ((
      select platform_private.my_tenant_ids(platform_private.staff_charge_roles('read'))
    )::uuid[])
  );

revoke all on table platform.staff_charges from public, anon, authenticated, service_role;
grant select on table platform.staff_charges to authenticated, service_role;

-- Append-only but for the void, for every role, the service role and the
-- database's owner. A row is deleted only with its whole shop.
create function platform_private.staff_charges_guard()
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

-- The audit, as audit_row() writes it, but the typed text (the note and the
-- void's reason) is written as "changed": that there is one, never what.
create function platform_private.staff_charges_audit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_old jsonb := case when tg_op = 'UPDATE' then to_jsonb(old) end;
  v_new jsonb := to_jsonb(new);
  v_before jsonb;
  v_after jsonb := v_new;
  v_key text;
begin
  if tg_op = 'UPDATE' then
    select jsonb_object_agg(n.key, n.value), jsonb_object_agg(n.key, v_old -> n.key)
    into v_after, v_before
    from jsonb_each(v_new) n
    where n.value is distinct from v_old -> n.key;
    if v_after is null then
      return null;
    end if;
  end if;
  foreach v_key in array array['note', 'void_reason'] loop
    if jsonb_typeof(v_before -> v_key) <> 'null' then
      v_before := jsonb_set(v_before, array[v_key], '"changed"'::jsonb);
    end if;
    if jsonb_typeof(v_after -> v_key) <> 'null' then
      v_after := jsonb_set(v_after, array[v_key], '"changed"'::jsonb);
    end if;
  end loop;
  insert into platform.audit_events (tenant_id, entity, entity_id, action, actor, before, after)
  values (new.tenant_id, tg_table_name, new.charge_id::text, lower(tg_op),
    (select platform_private.app_uid()), v_before, v_after);
  return null;
end;
$function$;

revoke all on function
  platform_private.staff_charges_guard(),
  platform_private.staff_charges_audit()
from public, anon, authenticated, service_role;

create trigger staff_charges_guard
before update or delete on platform.staff_charges
for each row execute function platform_private.staff_charges_guard();
create trigger staff_charges_no_truncate
before truncate on platform.staff_charges
for each statement execute function platform_private.ledger_no_truncate();
create trigger staff_charges_audit
after insert or update on platform.staff_charges
for each row execute function platform_private.staff_charges_audit();

-- 4. The hand-over of a bike ----------------------------------------------------------------------
-- The bike's hand-over that is out now, else the last that went out; on one
-- order when it is named. The last by when it went out: the rental's pickup,
-- or the start of its block when that is later (a bike swapped in went out at
-- the swap). Never by its booked start alone, which a customer who comes late
-- leaves long behind. Never by the time it came back either: staff can change
-- that one (revert_return(), edit_return_time()). Nothing moves the start of
-- a block once its rental was picked up.
-- A bike that was swapped away counts by its swap instead. Only pick_up()
-- writes picked_up_at, with the time of the press, but revert_pickup() clears
-- it for the whole rental: the bike swapped away earlier stays "returned",
-- and the next pickup would give it a time long after it left the customer.
-- swapped_at is written once, by swap_rental_unit(), and never changed.
-- Two rentals of one order picked up in one press have one instant: then the
-- lower id, as on the order page (chargeBikes(), lib/staff-charges.ts).
-- No row: the bike never left (on that order). since: when it went out (the
-- later of the rental's last swap and its pickup), or came back. A read: no
-- lock.
create function platform_private.unit_handover(
  p_tenant_id uuid,
  p_unit_id uuid,
  p_order_id uuid default null
)
returns table (
  order_id uuid,
  rental_id uuid,
  reservation_id uuid,
  is_out boolean,
  since timestamptz
)
language sql
stable
security definer
set search_path = ''
as $function$
  select r.booking_id, r.rental_id, r.id, r.state = 'out',
    case when r.state = 'out' then greatest((
      select max(x.swapped_at) from platform.reservations x
      where x.tenant_id = r.tenant_id and x.rental_id = r.rental_id), n.picked_up_at)
    else coalesce(r.swapped_at, n.returned_at) end
  from platform.unit_blocks b
  join platform.reservations r on r.tenant_id = b.tenant_id and r.id = b.reservation_id
  join platform.rentals n on n.tenant_id = r.tenant_id and n.id = r.rental_id
  where b.tenant_id = p_tenant_id and b.unit_id = p_unit_id
    and r.product_type = 'vehicle' and r.state in ('out', 'returned')
    and (p_order_id is null or r.booking_id = p_order_id)
  order by (r.state = 'out') desc,
    coalesce(r.swapped_at, greatest(lower(b.period), n.picked_up_at)) desc, r.id
  limit 1;
$function$;

revoke all on function platform_private.unit_handover(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

-- 5. Adding one -----------------------------------------------------------------------------------
-- What both ways in share. The caller has checked the role. p_order_id null:
-- by the bike and the hand-over the screen showed ("handover_id").
-- p_request: the keys its caller let through, and nothing else.
create function platform_private.add_staff_charge_core(
  p_tenant_id uuid,
  p_order_id uuid,
  p_request jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_me uuid := (select platform_private.app_uid());
  v_unit_id uuid;
  v_handover_id uuid;
  v_now_id uuid;
  v_reason text;
  v_note text;
  v_amount bigint;
  v_key uuid;
  v_order_id uuid := p_order_id;
  v_order record;
  v_row platform.staff_charges%rowtype;
  v_repeat boolean := false;
  v_charge_id uuid;
  v_rental_id uuid;
  v_vat jsonb;
  v_constraint text;
begin
  -- The shape, before any read. No message repeats what was sent.
  v_unit_id := platform_private.json_uuid(p_request, 'unit_id', 'invalid_request');
  v_amount := platform_private.json_int(p_request, 'amount', 'invalid_request');
  v_key := platform_private.json_uuid(p_request, 'idempotency_key', 'invalid_request');
  v_handover_id := platform_private.json_uuid(p_request, 'handover_id', 'invalid_request');
  v_reason := p_request ->> 'reason';
  if v_unit_id is null or v_amount is null
    or (v_handover_id is null) <> (p_order_id is not null)
    or jsonb_typeof(p_request -> 'reason') is distinct from 'string'
    or v_reason not in ('damage', 'lost_item', 'fuel', 'cleaning', 'other')
    or coalesce(jsonb_typeof(p_request -> 'note'), 'null') not in ('string', 'null')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_note := nullif(btrim(p_request ->> 'note', E' \t\r\n'), '');
  if char_length(v_note) > 500 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_key is null then
    return jsonb_build_object('ok', false, 'reason', 'idempotency_key_required');
  end if;
  if v_reason = 'other' and v_note is null then
    return jsonb_build_object('ok', false, 'reason', 'note_needed');
  end if;

  -- By the bike: which order. A press seen before keeps its own, whoever has
  -- the bike now; a new one goes to the order of the hand-over it was sent
  -- with. Read with no lock: neither ever changes its order.
  if p_order_id is null then
    if not exists (
      select 1 from platform.units u
      join platform.products p on p.tenant_id = u.tenant_id and p.id = u.product_id
      where u.tenant_id = p_tenant_id and u.id = v_unit_id and p.type = 'vehicle'
    ) then
      return jsonb_build_object('ok', false, 'reason', 'not_found');
    end if;
    select s.order_id into v_order_id
    from platform.staff_charges s
    where s.tenant_id = p_tenant_id and s.idempotency_key = v_key;
    if not found then
      select r.booking_id into v_order_id
      from platform.reservations r
      where r.tenant_id = p_tenant_id and r.id = v_handover_id;
      if not found then
        return jsonb_build_object('ok', false, 'reason', 'handover_changed');
      end if;
    end if;
  end if;

  -- The order's row, first of all locks, with nothing in hand.
  select o.id, o.status, o.currency, o.charge_rules into v_order
  from platform.orders o
  where o.id = v_order_id and o.tenant_id = p_tenant_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- The same press again: the first one's answer, whatever became of the
  -- order since. Anything different under one key is refused.
  select * into v_row
  from platform.staff_charges s
  where s.tenant_id = p_tenant_id and s.idempotency_key = v_key;
  if found then
    if (p_order_id is not null and v_row.order_id <> p_order_id)
      or (v_row.unit_id, v_row.reason, v_row.note, v_row.created_by)
        is distinct from (v_unit_id, v_reason, v_note, v_me)
      or not exists (
        select 1 from platform.order_charges c, platform.order_lines l
        where c.id = v_row.charge_id and l.charge_id = c.id and l.amount = v_amount)
    then
      return jsonb_build_object('ok', false, 'reason', 'key_reused');
    end if;
    v_repeat := true;
    v_charge_id := v_row.charge_id;
  else
    -- By the bike: the hand-over the screen showed is still the bike's. A
    -- bike that went out to the next customer meanwhile is not charged to
    -- anybody until the screen has shown that.
    if p_order_id is null then
      select h.reservation_id into v_now_id
      from platform_private.unit_handover(p_tenant_id, v_unit_id) h;
      if v_now_id is distinct from v_handover_id then
        return jsonb_build_object('ok', false, 'reason', 'handover_changed');
      end if;
    end if;
    -- The order's state.
    if v_order.status = 'canceled' then
      return jsonb_build_object('ok', false, 'reason', 'order_canceled');
    end if;
    if v_order.status = 'archived' then
      return jsonb_build_object('ok', false, 'reason', 'order_archived');
    end if;
    if not exists (
      select 1 from platform.reservations r
      where r.tenant_id = p_tenant_id and r.booking_id = v_order_id
        and r.state in ('out', 'returned')
    ) then
      return jsonb_build_object('ok', false, 'reason', 'not_picked_up');
    end if;
    -- The bike: it was out on this order.
    select h.rental_id into v_rental_id
    from platform_private.unit_handover(p_tenant_id, v_unit_id, v_order_id) h;
    if not found then
      return jsonb_build_object('ok', false, 'reason', case when exists (
        select 1 from platform.unit_blocks b
        join platform.reservations r on r.tenant_id = b.tenant_id and r.id = b.reservation_id
        where b.tenant_id = p_tenant_id and b.unit_id = v_unit_id
          and r.booking_id = v_order_id and r.product_type = 'vehicle'
          and r.state in ('held', 'reserved')
      ) then 'not_picked_up' else 'unit_not_on_order' end);
    end if;
    -- The amount.
    if v_amount not between 1 and platform_private.staff_charge_limit() then
      return jsonb_build_object('ok', false, 'reason', 'invalid_amount',
        'max', platform_private.staff_charge_limit());
    end if;

    -- The bike's row (class 3.2), before the charge whose row names it.
    perform 1 from platform.units u
    where u.tenant_id = p_tenant_id and u.id = v_unit_id
    for key share;

    v_vat := platform_private.staff_charge_vat(p_tenant_id, v_reason, v_amount);
    perform platform_private.store_charges(
      p_tenant_id, v_order_id, v_order.currency,
      jsonb_build_array(jsonb_build_object(
        'kind', 'staff_charge',
        'priced_at', to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
        'total', v_vat -> 'total',
        'tax_total', v_vat -> 'tax_total',
        'rate_groups', v_vat -> 'rate_groups',
        'snapshot', jsonb_build_object(
          'non_taxable', v_vat -> 'non_taxable', 'charge_rules', v_order.charge_rules),
        'lines', jsonb_build_array(
          jsonb_build_object('rental', 0, 'kind', 'fee', 'amount', v_amount)
          || (v_vat -> 'line')))),
      array[v_rental_id], 1, true, array['staff_charge']);
    -- The one just written: every writer of the order's charges holds its
    -- row, so it is the order's latest.
    select c.id into v_charge_id
    from platform.order_charges c
    where c.tenant_id = p_tenant_id and c.order_id = v_order_id and c.kind = 'staff_charge'
    order by c.seq desc
    limit 1;
    insert into platform.staff_charges (
      charge_id, tenant_id, order_id, rental_id, unit_id, reason, note, created_by, created_at,
      idempotency_key
    )
    values (
      v_charge_id, p_tenant_id, v_order_id, v_rental_id, v_unit_id, v_reason, v_note, v_me,
      clock_timestamp(), v_key
    );
    -- The order's History: the reason's code and what the charge comes to
    -- (its total, as the void's entry says it), never the note.
    perform platform_private.audit(
      p_tenant_id, 'bookings', v_order_id::text, 'add_staff_charge', null,
      jsonb_build_object(
        'charge_id', v_charge_id, 'rental_id', v_rental_id, 'unit_id', v_unit_id,
        'reason', v_reason, 'amount', v_vat -> 'total'));
  end if;

  return (
    select jsonb_build_object(
      'ok', true, 'order_id', v_order_id, 'charge_id', v_charge_id, 'amount', m.total,
      'open', case when m.status = 'void' then 0 else m.open end,
      'balance', platform_private.order_balance(p_tenant_id, v_order_id))
      || case when v_repeat then jsonb_build_object('repeat', true) else '{}'::jsonb end
    from platform_private.order_charge_money(p_tenant_id, v_order_id) m
    where m.charge_id = v_charge_id);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  when unique_violation then
    -- The same key written at this instant on another order: everything this
    -- call did is undone, and the next press finds that row.
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'staff_charges_idempotency_key' then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
    end if;
    raise;
end;
$function$;

create function platform.add_staff_charge(p_tenant_id uuid, p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_key text;
  v_order_id uuid;
begin
  -- A person's: the server has no role here.
  if not platform_private.has_role(p_tenant_id, platform_private.staff_charge_roles('add')) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('order_id', 'unit_id', 'reason', 'note', 'amount', 'idempotency_key') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_order_id := platform_private.json_uuid(p_request, 'order_id', 'invalid_request');
  if v_order_id is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  return platform_private.add_staff_charge_core(p_tenant_id, v_order_id, p_request);
end;
$function$;

create function platform.add_unit_charge(p_tenant_id uuid, p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_key text;
  v_answer jsonb;
begin
  if not platform_private.has_role(
    p_tenant_id, platform_private.staff_charge_roles('add_by_unit'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('unit_id', 'handover_id', 'reason', 'note', 'amount', 'idempotency_key')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_answer := platform_private.add_staff_charge_core(p_tenant_id, null, p_request);
  -- Saved, or why not. Nothing of the order, its customer or its money: the
  -- keys are named one by one, so a new one in the core stays in.
  if (v_answer ->> 'ok')::boolean then
    return jsonb_build_object('ok', true);
  end if;
  return jsonb_strip_nulls(jsonb_build_object(
    'ok', false,
    'reason', case
      when v_answer ->> 'reason' in ('order_archived', 'order_canceled')
        then 'ask_owner_or_manager'
      else v_answer ->> 'reason' end,
    'max', v_answer -> 'max'));
end;
$function$;

-- What the mechanic's screen shows before he types: whether the bike is out
-- or came back, since when, and the hand-over's id, which add_unit_charge()
-- takes. No order, no number, no customer, no money.
create function platform.unit_charge_target(p_tenant_id uuid, p_unit_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_now record;
begin
  if not platform_private.has_role(
    p_tenant_id, platform_private.staff_charge_roles('add_by_unit'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if not exists (
    select 1 from platform.units u
    join platform.products p on p.tenant_id = u.tenant_id and p.id = u.product_id
    where u.tenant_id = p_tenant_id and u.id = p_unit_id and p.type = 'vehicle'
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  select h.reservation_id, h.is_out, h.since, o.status into v_now
  from platform_private.unit_handover(p_tenant_id, p_unit_id) h
  join platform.orders o on o.tenant_id = p_tenant_id and o.id = h.order_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_rented');
  end if;
  if v_now.status in ('archived', 'canceled') then
    return jsonb_build_object('ok', false, 'reason', 'ask_owner_or_manager');
  end if;
  return jsonb_build_object(
    'ok', true,
    'state', case when v_now.is_out then 'out' else 'returned' end,
    'since', v_now.since,
    'handover_id', v_now.reservation_id);
end;
$function$;

-- 6. Voiding one -----------------------------------------------------------------------------------
-- Money on it: a payment's (one that was free on the order and paid it by
-- itself too), a kept deposit's. Not what a credit charge of the order paid
-- by itself (revert_return()'s rule): the void frees that. The one place that
-- says so, for the void and for the order page's Remove.
create function platform_private.staff_charge_has_money(p_charge_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $function$
  select coalesce((
    select sum(a.amount)
    from platform.payment_allocations a
    join platform.payments f on f.id = a.payment_id and f.kind <> 'credit_applied'
    where a.charge_id = p_charge_id
  ), 0) <> 0;
$function$;

revoke all on function platform_private.staff_charge_has_money(uuid)
  from public, anon, authenticated, service_role;

-- The order page offers Remove for the others. The void asks again under the
-- order's row.
create function platform.staff_charges_with_money(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  if not platform_private.reads_orders(platform_private.read_role(p_tenant_id)) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if not exists (
    select 1 from platform.orders o where o.id = p_order_id and o.tenant_id = p_tenant_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object('ok', true, 'charge_ids', coalesce((
    select jsonb_agg(s.charge_id order by s.charge_id)
    from platform.staff_charges s
    where s.tenant_id = p_tenant_id and s.order_id = p_order_id
      and platform_private.staff_charge_has_money(s.charge_id)), '[]'::jsonb));
end;
$function$;

create function platform.void_staff_charge(p_tenant_id uuid, p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_key text;
  v_charge_id uuid;
  v_why text;
  v_order_id uuid;
  v_status text;
  v_row platform.staff_charges%rowtype;
  v_charge record;
begin
  if not platform_private.has_role(p_tenant_id, platform_private.staff_charge_roles('void')) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('charge_id', 'reason') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_charge_id := platform_private.json_uuid(p_request, 'charge_id', 'invalid_request');
  if v_charge_id is null
    or coalesce(jsonb_typeof(p_request -> 'reason'), 'null') not in ('string', 'null')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_why := nullif(btrim(p_request ->> 'reason', E' \t\r\n'), '');
  if char_length(v_why) > 500 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_why is null then
    return jsonb_build_object('ok', false, 'reason', 'reason_needed');
  end if;

  -- Its order, read with no lock (a charge never changes its order). Only a
  -- staff charge has a row here.
  select s.order_id into v_order_id
  from platform.staff_charges s
  where s.tenant_id = p_tenant_id and s.charge_id = v_charge_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  select o.status into v_status
  from platform.orders o
  where o.id = v_order_id and o.tenant_id = p_tenant_id
  for no key update;

  -- Read again under it.
  select * into v_row
  from platform.staff_charges s
  where s.tenant_id = p_tenant_id and s.charge_id = v_charge_id;
  if v_row.voided_at is not null then
    return jsonb_build_object('ok', true, 'charge_id', v_charge_id, 'repeat', true);
  end if;
  if v_status = 'archived' then
    return jsonb_build_object('ok', false, 'reason', 'order_archived');
  end if;
  select c.status, c.total into v_charge
  from platform.order_charges c
  where c.tenant_id = p_tenant_id and c.id = v_charge_id;
  if v_status = 'canceled' or v_charge.status = 'void' then
    return jsonb_build_object('ok', false, 'reason', 'order_canceled');
  end if;
  if platform_private.staff_charge_has_money(v_charge_id) then
    return jsonb_build_object('ok', false, 'reason', 'has_payments');
  end if;

  update platform.order_charges c set status = 'void' where c.id = v_charge_id;
  update platform.staff_charges s
  set voided_at = clock_timestamp(), voided_by = (select platform_private.app_uid()),
    void_reason = v_why
  where s.charge_id = v_charge_id;
  perform platform_private.audit(
    p_tenant_id, 'bookings', v_order_id::text, 'void_staff_charge', null,
    jsonb_build_object(
      'charge_id', v_charge_id, 'rental_id', v_row.rental_id, 'unit_id', v_row.unit_id,
      'reason', v_row.reason, 'amount', v_charge.total));

  return jsonb_build_object(
    'ok', true, 'charge_id', v_charge_id,
    'balance', platform_private.order_balance(p_tenant_id, v_order_id));
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform_private.add_staff_charge_core(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function
  platform.add_staff_charge(uuid, jsonb),
  platform.add_unit_charge(uuid, jsonb),
  platform.unit_charge_target(uuid, uuid),
  platform.void_staff_charge(uuid, jsonb),
  platform.staff_charges_with_money(uuid, uuid)
from public, anon, authenticated, service_role;
-- Members' only: a charge typed by a person has that person's name.
grant execute on function
  platform.add_staff_charge(uuid, jsonb),
  platform.add_unit_charge(uuid, jsonb),
  platform.unit_charge_target(uuid, uuid),
  platform.void_staff_charge(uuid, jsonb),
  platform.staff_charges_with_money(uuid, uuid)
to authenticated;

-- 7. No edit of the order replaces one --------------------------------------------------------------
-- As it stood, plus the one condition on the kind.
create or replace function platform_private.replace_charges(p_tenant_id uuid, p_order_id uuid, p_replace jsonb, p_under_row boolean, p_write boolean DEFAULT false)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_item jsonb;
  v_key text;
  v_ids uuid[] := '{}';
  v_seen bigint[] := '{}';
  v_id uuid;
  v_allocated bigint;
  v_i integer;
begin
  if p_replace is null or jsonb_typeof(p_replace) = 'null' then
    return null;
  end if;
  if jsonb_typeof(p_replace) <> 'array' or jsonb_array_length(p_replace) > 60 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_item in select e.value from jsonb_array_elements(p_replace) e loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    for v_key in select jsonb_object_keys(v_item) loop
      if v_key not in ('charge_id', 'allocated') then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end loop;
    v_id := platform_private.json_uuid(v_item, 'charge_id', 'invalid_request');
    v_allocated := platform_private.json_int(v_item, 'allocated', 'invalid_request');
    if v_id is null or v_allocated is null or v_id = any (v_ids) then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_ids := v_ids || v_id;
    v_seen := v_seen || v_allocated;
  end loop;
  if not p_under_row then
    return null;
  end if;

  for v_i in 1..cardinality(v_ids) loop
    if not exists (
      select 1 from platform.order_charges c
      where c.id = v_ids[v_i] and c.tenant_id = p_tenant_id and c.order_id = p_order_id
        and c.status <> 'void'
        -- What staff typed themselves is no price of the booking: no edit
        -- replaces it (20270101002950). Only void_staff_charge(), or the
        -- cancel of the whole order, takes one off.
        and c.kind <> 'staff_charge'
    ) or coalesce((
      select sum(a.amount) from platform.payment_allocations a where a.charge_id = v_ids[v_i]
    ), 0) <> v_seen[v_i] then
      return 'charges_changed';
    end if;
  end loop;

  if p_write then
    -- One rule with editCharges(): a charge whose allocations add up to 0
    -- (never paid, or paid and refunded in full) holds no money and is
    -- voided; the caller sent its whole new price (review of PR 100, fix 3).
    update platform.order_charges c set status = 'void'
    where c.id = any (v_ids)
      and coalesce((
        select sum(a.amount) from platform.payment_allocations a where a.charge_id = c.id
      ), 0) = 0;
  end if;
  return null;
end;
$function$;

-- 8. The History --------------------------------------------------------------------------------------
-- As it stood, plus the two actions, their amount and their charge.
create or replace function platform.order_history(p_tenant_id uuid, p_order_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '6s'
AS $function$
begin
  if not platform_private.reads_orders(platform_private.read_role(p_tenant_id)) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if not exists (
    select 1 from platform.orders o where o.id = p_order_id and o.tenant_id = p_tenant_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object('ok', true, 'events', coalesce((
    select jsonb_agg(jsonb_build_object(
        'at', e.at, 'event', e.event, 'by', platform_private.person_name(e.actor),
        'detail', e.detail)
      order by e.at, e.k, e.id)
    from (
      select a.at, 1 as k, a.id::text as id, a.actor, a.action as event,
        jsonb_strip_nulls(jsonb_build_object(
          'status', a.after ->> 'status',
          'cancelled_by', a.after ->> 'cancelled_by',
          'cancel_reason', a.after ->> 'cancel_reason',
          'was_returned_at', a.after -> 'was_returned_at',
          'returned_at', a.after -> 'returned_at',
          'reason', a.after ->> 'reason',
          'late', a.after -> 'late',
          'waived', a.after -> 'waived',
          'waive_reason', a.after ->> 'waive_reason',
          -- A late return with no late charge because the booking was free
          -- (charge rules decision H, issue 163): return_rental() and
          -- edit_return_time() record it; the History card says so.
          'free_booking', a.after -> 'free_booking',
          'with_money', a.after -> 'with_money',
          -- change_late_charge (CR3b): what the late charges came to, and come to.
          'was_amount', case when a.action = 'change_late_charge' then a.after -> 'was_amount' end,
          -- An extra charge typed by staff (20270101002950): its amount and
          -- which charge; "reason" above is its code, never the typed note.
          'amount', case when a.action in ('change_late_charge', 'add_staff_charge', 'void_staff_charge')
            then a.after -> 'amount' end,
          'charge_id', case when a.action in ('add_staff_charge', 'void_staff_charge')
            then a.after -> 'charge_id' end,
          'customer_changed', a.after -> 'customer_changed',
          'notes_changed', a.after -> 'notes_changed',
          'coupon_amount', a.after -> 'coupon_amount',
          'channel', case when a.action in ('draft', 'reserve') then a.after ->> 'channel' end,
          -- A hold and a reserve both record the action "reserve" (issue
          -- 333, point 6): the row's "hold" as recorded, true for a hold
          -- and false for a reserve; absent on a row written before the key
          -- and on every other event (jsonb_strip_nulls leaves it out).
          'hold', case when a.action = 'reserve' then a.after -> 'hold' end,
          'rental_ids', a.after -> 'rental_ids',
          'rental_id', a.after -> 'rental_id',
          -- change_dates: each rental's old and new dates.
          'rentals', case when a.action = 'change_dates' then (
            select jsonb_agg(jsonb_build_object(
                'rental_id', x.value -> 'rental_id',
                'starts_at', x.value -> 'starts_at', 'ends_at', x.value -> 'ends_at',
                'was_starts_at', x.value -> 'was_starts_at',
                'was_ends_at', x.value -> 'was_ends_at'))
            from jsonb_array_elements(a.after -> 'rentals') x) end,
          -- extend: the old and the new end.
          'was_ends_at', case when a.action = 'extend' then a.after -> 'was_ends_at' end,
          'ends_at', case when a.action = 'extend' then a.after -> 'ends_at' end,
          -- swap: when, and the old and new bike by plate and product.
          'at', case when a.action = 'swap' then a.after -> 'at' end,
          'from_plate', case when a.action = 'swap' then (
            select u.plate from platform.units u
            where u.tenant_id = p_tenant_id and u.id::text = a.after ->> 'from_unit_id') end,
          'to_plate', case when a.action = 'swap' then (
            select u.plate from platform.units u
            where u.tenant_id = p_tenant_id and u.id::text = a.after ->> 'to_unit_id') end,
          'from_product', case when a.action = 'swap' then (
            select p.name from platform.units u
            join platform.products p on p.id = u.product_id and p.tenant_id = p_tenant_id
            where u.tenant_id = p_tenant_id and u.id::text = a.after ->> 'from_unit_id') end,
          'to_product', case when a.action = 'swap' then (
            select p.name from platform.units u
            join platform.products p on p.id = u.product_id and p.tenant_id = p_tenant_id
            where u.tenant_id = p_tenant_id and u.id::text = a.after ->> 'to_unit_id') end,
          'repair', case when a.action = 'swap' then a.after -> 'repair' end,
          -- What became of a staff price change, by whoever made the call
          -- (Mark, 4 Dec 2026): kept at its percentage, or dropped.
          'percent_bp', case when a.action = 'price_change_kept' then a.after -> 'percent_bp' end,
          'price_change', case when a.action = 'return_early' then a.after ->> 'price_change' end))
          as detail
      from platform.audit_events a
      where a.tenant_id = p_tenant_id and a.entity = 'bookings'
        and a.entity_id = p_order_id::text
        and a.action in (
          'draft', 'reserve', 'add', 'confirm', 'save', 'change_dates', 'cancel',
          'cancel_rental', 'unreserve', 'restore', 'swap_coupon', 'assign', 'move',
          'pick_up', 'revert_pickup', 'return', 'revert_return', 'extend', 'swap',
          'return_early', 'edit_return_time', 'change_late_charge', 'archive', 'unarchive',
          'hold_expired',
          'add_staff_charge', 'void_staff_charge',
          'expire', 'price_change_kept', 'price_change_dropped', 'price_change_restored')
      union all
      select p.created_at, 2, p.id::text, p.recorded_by, p.kind,
        jsonb_strip_nulls(jsonb_build_object(
          'amount', p.amount, 'currency', p.currency, 'method', p.method,
          'source', p.source, 'received_at', p.received_at))
      from platform.payments p
      where p.tenant_id = p_tenant_id and p.order_id = p_order_id
      union all
      -- A new staff price change: one entry for each rental's change,
      -- however many month lines it is spread over (Mark, 4 Dec 2026,
      -- decision 1: one line for the whole rental), with its reason when
      -- there is one (jsonb_strip_nulls). A kept change is said by the
      -- audit ("price_change_kept", above), once per call.
      select min(l.created_at), 3, min(l.id::text), l.override_by, 'price_changed',
        jsonb_strip_nulls(jsonb_build_object(
          'product_name', min(pr.name), 'list_price', sum(l.list_price),
          'amount', sum(l.amount), 'currency', min(l.currency),
          'reason', min(l.override_reason),
          'percent_bp', round(min(l.price_change_num) * 10000.0 / min(l.price_change_den))::integer))
      from platform.order_lines l
      left join platform.products pr on pr.id = l.product_id and pr.tenant_id = p_tenant_id
      where l.tenant_id = p_tenant_id and l.order_id = p_order_id
        and l.override_by is not null and not l.price_change_carried
      group by l.rental_id, l.created_at, l.override_by
    ) e), '[]'::jsonb));
end;
$function$;

-- 9. End check -----------------------------------------------------------------------------------------
do $check$
declare
  v record;
  v_oid oid := 'platform.staff_charges'::regclass;
begin
  if (select pg_get_constraintdef(c.oid) from pg_constraint c
      where c.conrelid = 'platform.order_charges'::regclass
        and c.conname = 'order_charges_kind_check') not like '%staff_charge%'
  then
    raise exception 'order_charges: the kind staff_charge is missing';
  end if;

  if not (select c.relrowsecurity from pg_class c where c.oid = v_oid)
    or (select count(*) from pg_policy p where p.polrelid = v_oid) <> 1
  then
    raise exception 'staff_charges: row security, or its one policy, is missing';
  end if;
  if exists (
    select 1
    from (values ('anon'), ('authenticated'), ('service_role')) r(name)
    cross join unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references',
      'trigger']) x(priv)
    where has_table_privilege(r.name, v_oid, x.priv)
      <> (x.priv = 'select' and r.name <> 'anon')
  ) then
    raise exception 'staff_charges: a grant is not as wanted';
  end if;
  if (select count(*) from pg_trigger t
      where t.tgrelid = v_oid and not t.tgisinternal and t.tgenabled = 'O'
        and t.tgname in ('staff_charges_guard', 'staff_charges_no_truncate',
          'staff_charges_audit')) <> 3
  then
    raise exception 'staff_charges: a guard or the audit is missing';
  end if;

  -- The functions, new and re-created: definer or not, volatility, pinned
  -- settings, and executable by exactly who they should be.
  for v in
    select * from (values
      ('platform_private.staff_charge_roles(text)', false, array['search_path=""'], 'i',
        array['authenticated']),
      ('platform_private.staff_charge_limit()', false, array['search_path=""'], 'i',
        array[]::text[]),
      ('platform_private.staff_charge_vat(uuid,text,bigint)', false, array['search_path=""'], 's',
        array[]::text[]),
      ('platform_private.staff_charges_guard()', true, array['search_path=""'], 'v',
        array[]::text[]),
      ('platform_private.staff_charges_audit()', true, array['search_path=""'], 'v',
        array[]::text[]),
      ('platform_private.unit_handover(uuid,uuid,uuid)', true, array['search_path=""'], 's',
        array[]::text[]),
      ('platform_private.add_staff_charge_core(uuid,uuid,jsonb)', true,
        array['lock_timeout=6s', 'search_path=""'], 'v', array[]::text[]),
      ('platform.add_staff_charge(uuid,jsonb)', true,
        array['lock_timeout=6s', 'search_path=""'], 'v', array['authenticated']),
      ('platform.add_unit_charge(uuid,jsonb)', true,
        array['lock_timeout=6s', 'search_path=""'], 'v', array['authenticated']),
      ('platform.unit_charge_target(uuid,uuid)', true, array['search_path=""'], 's',
        array['authenticated']),
      ('platform.void_staff_charge(uuid,jsonb)', true,
        array['lock_timeout=6s', 'search_path=""'], 'v', array['authenticated']),
      ('platform_private.staff_charge_has_money(uuid)', false, array['search_path=""'], 's',
        array[]::text[]),
      ('platform.staff_charges_with_money(uuid,uuid)', true, array['search_path=""'], 's',
        array['authenticated']),
      ('platform_private.replace_charges(uuid,uuid,jsonb,boolean,boolean)', true,
        array['search_path=""'], 'v', array[]::text[]),
      ('platform.order_history(uuid,uuid)', true,
        array['lock_timeout=6s', 'search_path=""'], 's', array['authenticated', 'service_role'])
    ) as t(name, definer, config, volatility, grantees)
  loop
    if to_regprocedure(v.name) is null or not exists (
      select from pg_proc p
      where p.oid = to_regprocedure(v.name)
        and p.prosecdef = v.definer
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
