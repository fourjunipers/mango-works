-- Phase 3, stage 7: the reads (migration 8; docs/phase-3-plan.md §2.6, §3.9,
-- §3.10, §6.3, §6.4 "The deposit on an order" (decision 37), §8 row 7, §9,
-- §9.1, §9.2, §14).
--
-- Reads only. Nothing here writes a row, takes a row lock or an advisory
-- lock: every function is `stable`, so Postgres itself refuses a write from
-- inside one (and from anything it calls). Indexes are added for the reads;
-- no row changes.
--
-- Who may read what (plan §3.9). Each public read is security definer with
-- an empty search_path, reads the caller only through
-- platform_private.app_uid() and app_role() (decision 43; the caller pin
-- stays at 20), and checks the caller inside, through read_role():
--
--   read                  owner, manager, staff   mechanic, driver   server
--   order_view            yes                      no                 yes
--   order_list            yes                      no                 yes
--   order_deposits        yes                      no                 yes
--   order_history         yes                      no                 yes
--   product_orders        yes                      no                 yes
--   bookings_at_risk      yes                      units, dates only  yes
--   today_board           yes                      units, dates only  yes
--   timeline              yes                      units, dates only  yes
--
-- "Units, dates only": no customer (name, phone, email, LINE), no money
-- (totals, balance, payments, deposits), never in any key. A non-member, a
-- member of another shop and a signed-out visitor are answered not_allowed
-- before anything of the shop is read, so they cannot tell an order of
-- another shop from none. Every read is scoped by p_tenant_id in each
-- table it touches.
--
-- The staff permission settings (§3.10) govern writes, not reads: staff
-- see orders, rentals, customers, lines, charges and payments (§3.9). They
-- reach the reads as the `may` object of order_view(), so the order page
-- shows an action only when the database would take it. No setting hides
-- anything from a read (none of the six is about seeing; costs, the
-- per-vehicle finances, are in no read here).

-- 1. Indexes ----------------------------------------------------------------------------------------
-- Measured on 10,000 orders in one shop (apps/platform/tests/db/order-reads-speed.test.ts).
-- A payment's order needs none: payments_order_idx (tenant_id, order_id) is there.

-- The Today board and the at-risk read: live reservations by start, and
-- those out by end.
create index reservations_live_start_idx on platform.reservations (tenant_id, starts_at)
  where state in ('held', 'reserved');
create index reservations_out_end_idx on platform.reservations (tenant_id, ends_at)
  where state = 'out';
-- A product's other orders over dates (the hover card).
create index reservations_product_live_idx
  on platform.reservations (tenant_id, product_id, starts_at)
  where state in ('held', 'reserved', 'out');
-- The order list's default sort.
create index orders_created_idx on platform.orders (tenant_id, created_at desc, id);

-- 2. Who is reading -------------------------------------------------------------------------------

-- The caller's standing in a shop: 'service_role' for the server, else the
-- member's role ('owner', 'manager', 'staff', 'mechanic', 'driver'), else
-- null (nobody signed in, a non-member, a member of another shop). Read
-- through app_uid() and app_role() only.
create function platform_private.read_role(p_tenant_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $function$
  select case
    when platform_private.app_role() is not distinct from 'service_role' then 'service_role'
    when platform_private.app_uid() is null or p_tenant_id is null then null
    else (
      select m.role::text from platform.memberships m
      where m.tenant_id = p_tenant_id and m.user_id = platform_private.app_uid())
  end;
$function$;

revoke all on function platform_private.read_role(uuid) from public, anon, authenticated;

-- Whether that standing sees orders, customers and money (the server, an
-- owner, a manager, staff: booking_roles('orders')).
create function platform_private.reads_orders(p_role text)
returns boolean
language sql
immutable
set search_path = ''
as $function$
  select p_role is not null and (
    p_role = 'service_role'
    or p_role = any (platform_private.booking_roles('orders')::text[]));
$function$;

revoke all on function platform_private.reads_orders(text) from public, anon, authenticated;

-- Whether it sees units and dates (every member: booking_roles('read')).
create function platform_private.reads_units(p_role text)
returns boolean
language sql
immutable
set search_path = ''
as $function$
  select p_role is not null and (
    p_role = 'service_role'
    or p_role = any (platform_private.booking_roles('read')::text[]));
$function$;

revoke all on function platform_private.reads_units(text) from public, anon, authenticated;

-- A display name for a person who did something (an audit actor, who
-- recorded a payment, who made an order): their profile's name, null when
-- there is none (the server, a person since removed).
create function platform_private.person_name(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $function$
  select nullif(btrim(p.name), '') from public.profiles p where p.id = p_user_id;
$function$;

revoke all on function platform_private.person_name(uuid) from public, anon, authenticated;

-- 3. Derived facts ---------------------------------------------------------------------------------

-- Bookings at risk (plan §2.6, decisions 7, 9, 19; §5.3). A live
-- reservation that has not gone out yet (held or reserved, of a booked
-- rental of a new or booked order) is at risk, once per reason and unit:
--   repair            its unit is in repair (maintenance): staff reassign;
--   lost              its unit was marked lost: its future blocks are kept
--                     (stage 1) and shown here;
--   not_in_fleet      its unit is sold or retired (units_guard refuses
--                     that while blocks lie ahead; kept as a backstop);
--   overdue           its unit is still out on another rental whose end has
--                     passed (since: that rental's end; other_order_id);
--   turnaround_short  the unit's block before this one was clipped at this
--                     block's start by a late return or a swap (decision 7:
--                     the block's end is the return moment plus the
--                     after-buffer the rental was booked with, clipped at
--                     the next block): since = the return moment,
--                     short_by = how much of the buffer is missing;
--   extra_elsewhere   an extra whose vehicle's live reservation is at
--                     another place now (move_unit; §5.3, transfers are
--                     Phase 11).
-- A shortage (a reservation still waiting for units) is not a risk: it is
-- its own flag. p_now judges "overdue"; p_order_id, when given, narrows it
-- to that order's reservations. Writes nothing, locks nothing.
create function platform_private.at_risk(
  p_tenant_id uuid,
  p_now timestamptz,
  p_order_id uuid default null
)
returns table (
  reservation_id uuid,
  rental_id uuid,
  order_id uuid,
  unit_id uuid,
  reason text,
  since timestamptz,
  other_order_id uuid,
  short_by_minutes integer
)
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  return query
    with live as (
      select r.id, r.rental_id, r.booking_id, r.location_id
      from platform.reservations r
      join platform.rentals n
        on n.id = r.rental_id and n.tenant_id = p_tenant_id and n.status = 'booked'
      join platform.orders o
        on o.id = r.booking_id and o.tenant_id = p_tenant_id and o.status in ('new', 'booked')
      where r.tenant_id = p_tenant_id and r.state in ('held', 'reserved')
        -- A hold that has run out holds nothing, swept or not.
        and (r.state <> 'held' or r.hold_expires_at > p_now)
        and (p_order_id is null or r.booking_id = p_order_id)
    ),
    lb as (
      select l.id, l.rental_id, l.booking_id, b.id as block_id, b.unit_id, b.period
      from live l
      join platform.unit_blocks b on b.reservation_id = l.id and b.tenant_id = p_tenant_id
    )
    select lb.id, lb.rental_id, lb.booking_id, lb.unit_id,
      case u.status when 'maintenance' then 'repair' when 'lost' then 'lost' else 'not_in_fleet' end,
      null::timestamptz, null::uuid, null::integer
    from lb
    join platform.units u on u.id = lb.unit_id and u.tenant_id = p_tenant_id
    where u.status <> 'active'
    union all
    select lb.id, lb.rental_id, lb.booking_id, lb.unit_id, 'overdue', y.ends_at, y.booking_id,
      null::integer
    from lb
    join platform.unit_blocks x
      on x.tenant_id = p_tenant_id and x.unit_id = lb.unit_id and x.id <> lb.block_id
        and lower(x.period) < lower(lb.period)
    join platform.reservations y
      on y.id = x.reservation_id and y.tenant_id = p_tenant_id
        and y.state = 'out' and y.ends_at < p_now
    union all
    select lb.id, lb.rental_id, lb.booking_id, lb.unit_id, 'turnaround_short', m.moment,
      y.booking_id,
      ceil(extract(epoch from
        (m.moment + (upper(y.block_period) - y.ends_at)) - upper(x.period)) / 60)::integer
    from lb
    join platform.unit_blocks x
      on x.tenant_id = p_tenant_id and x.unit_id = lb.unit_id and x.id <> lb.block_id
        and upper(x.period) = lower(lb.period)
    join platform.reservations y
      on y.id = x.reservation_id and y.tenant_id = p_tenant_id and y.state = 'returned'
    join platform.rentals yn on yn.id = y.rental_id and yn.tenant_id = p_tenant_id
    cross join lateral (select coalesce(y.swapped_at, yn.returned_at) as moment) m
    where m.moment is not null
      and upper(x.period) < m.moment + (upper(y.block_period) - y.ends_at)
    union all
    select l.id, l.rental_id, l.booking_id, null::uuid, 'extra_elsewhere', null::timestamptz,
      null::uuid, null::integer
    from live l
    join platform.rentals n
      on n.id = l.rental_id and n.tenant_id = p_tenant_id and n.parent_rental_id is not null
    where exists (
        select 1 from platform.reservations p
        where p.tenant_id = p_tenant_id and p.rental_id = n.parent_rental_id
          and p.state in ('held', 'reserved', 'out'))
      and not exists (
        select 1 from platform.reservations p
        where p.tenant_id = p_tenant_id and p.rental_id = n.parent_rental_id
          and p.state in ('held', 'reserved', 'out') and p.location_id = l.location_id);
end;
$function$;

-- Planned for the order sent (or none), each call: a plan cached for an
-- unknown order took 85 ms over a shop of 10,000 orders where it takes 30.
alter function platform_private.at_risk(uuid, timestamptz, uuid)
  set plan_cache_mode = force_custom_plan;

revoke all on function platform_private.at_risk(uuid, timestamptz, uuid)
  from public, anon, authenticated;

-- order_state() (stage 4) for every order of a shop at once, for the list:
-- the same rule, set-based (a test holds the two equal on every order of
-- its shop). Also, for a booked order, how many of its top-level booked
-- rentals are out, reserved (held or reserved) and returned (0 for any
-- other order).
create function platform_private.order_states(p_tenant_id uuid)
returns table (order_id uuid, state text, n_out integer, n_reserved integer, n_returned integer)
language sql
stable
security definer
set search_path = ''
as $function$
  with rental_stage as (
    select n.order_id, n.parent_rental_id, case
        when bool_or(r.state = 'out') then 'out'
        when bool_or(r.state in ('held', 'reserved')) then 'reserved'
        when bool_or(r.state = 'returned') then 'returned'
      end as stage
    from platform.rentals n
    -- Only a booked order's state is derived; any other is its status.
    join platform.orders o
      on o.id = n.order_id and o.tenant_id = p_tenant_id and o.status = 'booked'
    join platform.reservations r on r.rental_id = n.id and r.tenant_id = p_tenant_id
    where n.tenant_id = p_tenant_id and n.status = 'booked'
    group by n.order_id, n.id, n.parent_rental_id
  ),
  sale_stage as (
    select l.order_id,
      case when coalesce(sum(m.quantity), 0) < 0 then 'handed' else 'reserved' end as stage
    from platform.order_lines l
    join platform.orders o
      on o.id = l.order_id and o.tenant_id = p_tenant_id and o.status = 'booked'
    join platform.order_charges c
      on c.id = l.charge_id and c.tenant_id = p_tenant_id and c.status <> 'void'
    left join platform.stock_movements m
      on m.order_line_id = l.id and m.kind in ('sold', 'returned')
    where l.tenant_id = p_tenant_id and l.kind = 'sale_item'
    group by l.order_id, l.id
  ),
  stages as (
    select s.order_id, s.stage from rental_stage s where s.stage is not null
    union all
    select s.order_id, s.stage from sale_stage s
  ),
  agg as (
    select s.order_id,
      count(*) filter (where s.stage <> 'handed') as n_other,
      count(distinct s.stage) filter (where s.stage <> 'handed') as n_kinds,
      bool_or(s.stage = 'reserved') as any_reserved,
      bool_or(s.stage = 'handed') as any_handed,
      bool_or(s.stage = 'out') as any_out
    from stages s
    group by s.order_id
  ),
  counts as (
    select s.order_id,
      count(*) filter (where s.stage = 'out')::integer as n_out,
      count(*) filter (where s.stage = 'reserved')::integer as n_reserved,
      count(*) filter (where s.stage = 'returned')::integer as n_returned
    from rental_stage s
    where s.parent_rental_id is null
    group by s.order_id
  )
  select o.id,
    case
      when o.status <> 'booked' then o.status
      when a.order_id is null then 'reserved'
      when a.n_other = 0 then 'returned'
      when a.n_kinds > 1 then 'mixed'
      when a.any_reserved then case when a.any_handed then 'mixed' else 'reserved' end
      when a.any_out then 'picked_up'
      else 'returned'
    end,
    coalesce(k.n_out, 0), coalesce(k.n_reserved, 0), coalesce(k.n_returned, 0)
  from platform.orders o
  left join agg a on a.order_id = o.id
  left join counts k on k.order_id = o.id
  where o.tenant_id = p_tenant_id;
$function$;

revoke all on function platform_private.order_states(uuid) from public, anon, authenticated;

-- What the status badge says (order-view.ts OrderStatus): the stored
-- intent, a booked order's derived state in its place, `new` as held.
-- With display_status() and payment_status() below, the one definition
-- order_list uses. Both are plain immutable SQL naming no table, with no
-- search_path of their own, so Postgres inlines them into the query (a
-- function with its own settings runs once per row: 2.8 s on 10,000 orders).
create function platform_private.display_status(p_state text)
returns text
language sql
immutable
as $function$
  select case p_state when 'new' then 'held' else p_state end;
$function$;

revoke all on function platform_private.display_status(text) from public, anon, authenticated;

-- order_balance() (the ledger's, as stage 6 left it) for every order of a
-- shop at once, for the list. Deposits are never in it (decision 37): no
-- deposit kind is counted. A test holds the two equal on every order of
-- its shop. charged: the non-void charges' total.
create function platform_private.order_balances(p_tenant_id uuid)
returns table (order_id uuid, charged bigint, balance bigint)
language sql
stable
security definer
set search_path = ''
as $function$
  with charged as (
    select c.order_id, sum(c.total) filter (where c.status <> 'void') as total
    from platform.order_charges c
    where c.tenant_id = p_tenant_id
    group by c.order_id
  ),
  moved as (
    select p.order_id, sum(case
        when p.kind in ('payment', 'withholding') then -p.amount
        when p.kind in ('refund', 'credit_write_off', 'chargeback') then p.amount
        when p.kind = 'reversal'
          and x.kind in ('refund', 'chargeback', 'credit_write_off') then -p.amount
        else 0
      end) as delta
    from platform.payments p
    left join platform.payments x on x.id = p.reverses_payment_id and x.tenant_id = p_tenant_id
    where p.tenant_id = p_tenant_id
    group by p.order_id
  )
  select o.id, coalesce(c.total, 0)::bigint, (coalesce(c.total, 0) + coalesce(m.delta, 0))::bigint
  from platform.orders o
  left join charged c on c.order_id = o.id
  left join moved m on m.order_id = o.id
  where o.tenant_id = p_tenant_id;
$function$;

revoke all on function platform_private.order_balances(uuid) from public, anon, authenticated;

-- Where an order's money stands, for the list's filter and badge:
--   none         nothing charged and nothing owed or held;
--   unpaid       owed, nothing of it paid;
--   partly_paid  owed, part paid;
--   paid         charged and nothing owed;
--   credit       the customer has credit (an order never has credit and an
--                open charge at once: §6.4 "Credit").
-- Never anything about a deposit (decision 37).
create function platform_private.payment_status(p_charged bigint, p_balance bigint)
returns text
language sql
immutable
as $function$
  select case
    when p_balance < 0 then 'credit'
    when p_balance > 0 and p_balance >= p_charged then 'unpaid'
    when p_balance > 0 then 'partly_paid'
    when p_charged > 0 then 'paid'
    else 'none'
  end;
$function$;

revoke all on function platform_private.payment_status(bigint, bigint)
  from public, anon, authenticated;

-- A customer's completed rentals (plan §3.1, S2): their orders, not
-- canceled, with at least one returned vehicle rental. Nothing stores it;
-- nothing locks the customer's row for it.
create function platform_private.completed_rentals(p_tenant_id uuid, p_customer_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $function$
  select count(*)::integer
  from platform.orders o
  where o.tenant_id = p_tenant_id and o.customer_id = p_customer_id
    and o.status <> 'canceled'
    and exists (
      select 1 from platform.rentals n
      where n.tenant_id = p_tenant_id and n.order_id = o.id and n.status = 'booked'
        and n.product_type = 'vehicle' and n.returned_at is not null);
$function$;

revoke all on function platform_private.completed_rentals(uuid, uuid)
  from public, anon, authenticated;

-- The deposit on an order (plan §6.4 "The deposit on an order", decision
-- 37), read from its rows; never from or into the balance.
--   required  per rental not cancelled (order_lines.deposit on its
--             non-void charges' lines; a cancelled rental's is dropped even
--             while a paid charge carrying it stays: Mark, 2 Dec 2026), and
--             the order's own (a charge's deposit that no line carries: the
--             per-order mode, asked once per order). required_total is the
--             two together. A long
--             rental's deposit is on its first charge only (planBookedCharges;
--             order_charges_deposit_kind_check), so it is asked once.
--   taken     one entry per deposit_in (charged) or deposit_hold (held), in
--             time order, each with its events in time order:
--               held      the deposit_hold (a card hold; not money);
--               released  a deposit_release recorded by staff or a provider;
--               expired   a deposit_release recorded by the system (a hold
--                         that ran out; Phase 7 writes these);
--               charged   the deposit_in (money held);
--               refunded  a deposit_out;
--               kept      a deposit_capture (it became a payment, method
--                         deposit, which is in the balance as a payment).
--             A row that a reversal undid is left out (as deposit_left()
--             leaves it out). `left`: what is still held of it.
-- The ledger's deposit rows name no rental, so `taken` is the order's;
-- with one rental asking for a deposit it is that rental's.
create function platform_private.order_deposits(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  with line_deposits as (
    select l.rental_id, l.deposit
    from platform.order_lines l
    join platform.order_charges c
      on c.id = l.charge_id and c.tenant_id = p_tenant_id and c.status <> 'void'
    where l.tenant_id = p_tenant_id and l.order_id = p_order_id
  ),
  -- A rental cancelled asks for nothing (Mark, 2 Dec 2026), even while
  -- the charge that carried its deposit stays (a paid charge is kept).
  rental_required as (
    select d.rental_id, sum(d.deposit)::bigint as amount
    from line_deposits d
    join platform.rentals n
      on n.id = d.rental_id and n.tenant_id = p_tenant_id and n.status <> 'canceled'
    group by d.rental_id
    having sum(d.deposit) <> 0
  ),
  -- The order's own deposit: what its charges carry that no line does.
  charge_required as (
    select greatest(
      coalesce((
        select sum(c.deposit) from platform.order_charges c
        where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status <> 'void'), 0)
      - coalesce((select sum(d.deposit) from line_deposits d), 0), 0)::bigint as amount
  ),
  undone as (
    select v.reverses_payment_id as id
    from platform.payments v
    where v.tenant_id = p_tenant_id and v.order_id = p_order_id and v.kind = 'reversal'
  ),
  sources as (
    select d.id, d.kind, d.amount, d.method, d.received_at, d.created_at
    from platform.payments d
    where d.tenant_id = p_tenant_id and d.order_id = p_order_id
      and d.kind in ('deposit_in', 'deposit_hold')
      and d.id not in (select u.id from undone u where u.id is not null)
  ),
  events as (
    select s.id as source_id,
      case s.kind when 'deposit_hold' then 'held' else 'charged' end as type,
      s.received_at as at, s.created_at, s.amount, s.id as row_id
    from sources s
    union all
    select x.deposit_source_id,
      case x.kind
        when 'deposit_release' then case when x.source = 'system' then 'expired' else 'released' end
        when 'deposit_out' then 'refunded'
        when 'deposit_capture' then 'kept'
      end,
      x.received_at, x.created_at, x.amount, x.id
    from platform.payments x
    join sources s on s.id = x.deposit_source_id
    where x.tenant_id = p_tenant_id and x.order_id = p_order_id
      and x.kind in ('deposit_release', 'deposit_out', 'deposit_capture')
      and x.id not in (select u.id from undone u where u.id is not null)
  )
  select jsonb_build_object(
    'required', coalesce((
      select jsonb_agg(jsonb_build_object('rental_id', r.rental_id, 'amount', r.amount)
        order by n.position, n.id)
      from rental_required r
      join platform.rentals n on n.id = r.rental_id and n.tenant_id = p_tenant_id), '[]'::jsonb),
    'order_required', (select c.amount from charge_required c),
    'required_total', (select c.amount from charge_required c)
      + coalesce((select sum(r.amount) from rental_required r), 0),
    'taken', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', s.id,
          'mode', case s.kind when 'deposit_hold' then 'hold' else 'charge' end,
          'method', s.method,
          'amount', s.amount,
          'left', platform_private.deposit_left(s.id),
          'events', (
            select jsonb_agg(jsonb_build_object('type', e.type, 'at', e.at, 'amount', e.amount)
              order by e.at, e.created_at, e.row_id)
            from events e where e.source_id = s.id))
        order by s.received_at, s.created_at, s.id)
      from sources s), '[]'::jsonb),
    'held', coalesce((
      select sum(platform_private.deposit_left(s.id)) from sources s
      where s.kind = 'deposit_in'), 0),
    'holds_open', coalesce((
      select sum(platform_private.deposit_left(s.id)) from sources s
      where s.kind = 'deposit_hold'), 0));
$function$;

revoke all on function platform_private.order_deposits(uuid, uuid)
  from public, anon, authenticated;

-- An order's time zone: its first rental's place's, else the shop's
-- default place's.
create function platform_private.order_time_zone(p_tenant_id uuid, p_order_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $function$
  select coalesce(
    (select l.timezone from platform.rentals n
     join platform.locations l on l.id = n.location_id and l.tenant_id = p_tenant_id
     where n.tenant_id = p_tenant_id and n.order_id = p_order_id
     order by n.position, n.id limit 1),
    (select l.timezone from platform.locations l
     where l.tenant_id = p_tenant_id and l.is_default limit 1));
$function$;

revoke all on function platform_private.order_time_zone(uuid, uuid)
  from public, anon, authenticated;

-- The units of a reservation: [{ unit_id, plate, label, status }], in a
-- stable order. A unit's plate is not a customer's data.
create function platform_private.reservation_units(p_tenant_id uuid, p_reservation_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  select coalesce(jsonb_agg(jsonb_build_object(
      'unit_id', u.id, 'plate', u.plate, 'label', u.label, 'status', u.status)
    order by u.plate, u.label, u.id), '[]'::jsonb)
  from platform.unit_blocks b
  join platform.units u on u.id = b.unit_id and u.tenant_id = p_tenant_id
  where b.tenant_id = p_tenant_id and b.reservation_id = p_reservation_id;
$function$;

revoke all on function platform_private.reservation_units(uuid, uuid)
  from public, anon, authenticated;

-- 4. bookings_at_risk ------------------------------------------------------------------------------
-- The at-risk read (§2.6): one item per reservation at risk, with its
-- reasons. p_order_id: only that order's. Every member: an owner, manager
-- or staff member also gets the customer's name; mechanics and drivers get
-- units and dates only.
create function platform.bookings_at_risk(p_tenant_id uuid, p_order_id uuid default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_role text := platform_private.read_role(p_tenant_id);
  v_full boolean;
  v_now timestamptz := now();
begin
  if not platform_private.reads_units(v_role) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  v_full := platform_private.reads_orders(v_role);
  return jsonb_build_object('ok', true, 'items', coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'reservation_id', r.id, 'rental_id', r.rental_id, 'order_id', r.booking_id,
        'number', o.number, 'product_id', r.product_id, 'product_name', p.name,
        'product_type', r.product_type, 'location_id', r.location_id,
        'starts_at', r.starts_at, 'ends_at', r.ends_at, 'state', r.state,
        'units', platform_private.reservation_units(p_tenant_id, r.id),
        'reasons', k.reasons)
      || case when v_full then jsonb_build_object('customer_name', c.full_name)
         else '{}'::jsonb end
      order by r.starts_at, r.id)
    from (
      select a.reservation_id, jsonb_agg(jsonb_build_object(
          'reason', a.reason, 'unit_id', a.unit_id, 'since', a.since,
          'other_order_id', a.other_order_id, 'short_by_minutes', a.short_by_minutes)
        order by a.reason, a.unit_id) as reasons
      from platform_private.at_risk(p_tenant_id, v_now, p_order_id) a
      group by a.reservation_id
    ) k
    join platform.reservations r on r.id = k.reservation_id and r.tenant_id = p_tenant_id
    join platform.orders o on o.id = r.booking_id and o.tenant_id = p_tenant_id
    join platform.products p on p.id = r.product_id and p.tenant_id = p_tenant_id
    left join platform.customers c on c.id = o.customer_id and c.tenant_id = p_tenant_id
  ), '[]'::jsonb));
end;
$function$;

revoke all on function platform.bookings_at_risk(uuid, uuid) from public, anon;
grant execute on function platform.bookings_at_risk(uuid, uuid) to authenticated, service_role;

-- 5. order_deposits -------------------------------------------------------------------------------
-- The order's deposit status read (decision 37): owners, managers, staff
-- and the server. Never the balance or the amount owed; see
-- platform_private.order_deposits().
create function platform.order_deposits(p_tenant_id uuid, p_order_id uuid)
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
  return jsonb_build_object('ok', true, 'order_id', p_order_id)
    || platform_private.order_deposits(p_tenant_id, p_order_id);
end;
$function$;

revoke all on function platform.order_deposits(uuid, uuid) from public, anon;
grant execute on function platform.order_deposits(uuid, uuid) to authenticated, service_role;

-- 6. order_list -----------------------------------------------------------------------------------
-- The Orders list (§9, §8 row 7): owners, managers, staff and the server.
-- p_filters (every key optional; any other key, or a value of the wrong
-- shape, is invalid_request):
--   statuses          [held, draft, requested, reserved, picked_up, returned,
--                     mixed, archived, canceled]: the badge's status
--   payment_statuses  [none, unpaid, partly_paid, paid, credit]
--   channels          [walk_in, phone, booking_page, marketplace, api]
--   shortage, at_risk, overdue   true or false
--   location_id       orders with a rental at that place
--   from, to          orders whose rentals overlap [from, to)
--   q                 "#" and an order number: that order only. Else any of
--                     the order's number, its code, the customer's name
--                     (contains), phone (when q is only digits, spaces, +,
--                     -, dots and brackets: its digits contain q's, 3 or
--                     more, a leading 0 matching without it), or a plate or
--                     gear label (contains)
--   sort              created_at (default), number, pickup, return
--   direction         desc (default) or asc
--   page              1 or more (default 1); page_size 1 to 100 (default 25)
-- Answers { ok, total, page, page_size, rows }, each row the order's badge
-- status, channel, customer's name, first pickup and last return, plates,
-- products, total, balance, payment status and flags. No phone, email or
-- LINE in a row (phone is only matched).
create function platform.order_list(p_tenant_id uuid, p_filters jsonb default '{}'::jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_filters jsonb := coalesce(p_filters, '{}'::jsonb);
  v_key text;
  v_statuses text[];
  v_payment text[];
  v_channels text[];
  v_shortage boolean;
  v_at_risk boolean;
  v_overdue boolean;
  v_location uuid;
  v_from timestamptz;
  v_to timestamptz;
  v_q text;
  v_like text;
  v_digits text;
  v_number bigint;
  v_only_number boolean := false;
  v_sort text;
  v_desc boolean;
  v_page integer;
  v_size integer;
  v_now timestamptz := now();
  v_status_ids uuid[];
  v_payment_ids uuid[];
  v_risk_ids uuid[];
  v_shortage_ids uuid[];
  v_overdue_ids uuid[];
  v_ids uuid[];
  v_page_risk uuid[];
  v_total bigint;
  v_answer jsonb;
begin
  if not platform_private.reads_orders(platform_private.read_role(p_tenant_id)) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if jsonb_typeof(v_filters) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_filters) loop
    if v_key not in (
      'statuses', 'payment_statuses', 'channels', 'shortage', 'at_risk', 'overdue',
      'location_id', 'from', 'to', 'q', 'sort', 'direction', 'page', 'page_size')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;

  begin
    v_statuses := case when v_filters ? 'statuses' then
      array(select jsonb_array_elements_text(v_filters -> 'statuses')) end;
    v_payment := case when v_filters ? 'payment_statuses' then
      array(select jsonb_array_elements_text(v_filters -> 'payment_statuses')) end;
    v_channels := case when v_filters ? 'channels' then
      array(select jsonb_array_elements_text(v_filters -> 'channels')) end;
    v_shortage := (v_filters ->> 'shortage')::boolean;
    v_at_risk := (v_filters ->> 'at_risk')::boolean;
    v_overdue := (v_filters ->> 'overdue')::boolean;
    v_location := (v_filters ->> 'location_id')::uuid;
    v_from := (v_filters ->> 'from')::timestamptz;
    v_to := (v_filters ->> 'to')::timestamptz;
    v_page := coalesce((v_filters ->> 'page')::integer, 1);
    v_size := coalesce((v_filters ->> 'page_size')::integer, 25);
  exception
    when others then
      raise exception 'invalid_request' using errcode = '22023';
  end;
  v_sort := coalesce(v_filters ->> 'sort', 'created_at');
  v_desc := coalesce(v_filters ->> 'direction', 'desc') = 'desc';
  if (v_statuses is not null and not v_statuses <@ array[
        'held', 'draft', 'requested', 'reserved', 'picked_up', 'returned', 'mixed',
        'archived', 'canceled'])
    or (v_payment is not null
      and not v_payment <@ array['none', 'unpaid', 'partly_paid', 'paid', 'credit'])
    or (v_channels is not null
      and not v_channels <@ array['walk_in', 'phone', 'booking_page', 'marketplace', 'api'])
    or v_sort not in ('created_at', 'number', 'pickup', 'return')
    or coalesce(v_filters ->> 'direction', 'desc') not in ('asc', 'desc')
    or v_page < 1 or v_size not between 1 and 100
    or (v_from is not null and v_to is not null and v_to <= v_from)
    or length(v_filters ->> 'q') > 200
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  v_q := nullif(btrim(v_filters ->> 'q'), '');
  if v_q is not null then
    v_like := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
    -- Phone digits only when the search looks like a phone: digits,
    -- spaces, +, -, dots and brackets ("Honda 125" is a model, not a
    -- phone). A leading 0 (a national trunk prefix) also matches the
    -- number stored without it ("081 234 5125" against "+66 81 234 5125").
    if v_q ~ '^[0-9 +().\-]+$' then
      v_digits := nullif(regexp_replace(v_q, '\D', '', 'g'), '');
      if length(v_digits) < 3 then
        v_digits := null;
      end if;
    end if;
    if v_q ~ '^#?[0-9]{1,18}$' then
      v_number := ltrim(v_q, '#')::bigint;
      v_only_number := left(v_q, 1) = '#';
    end if;
  end if;

  -- The page's orders, in order, and how many match. A filter on what is
  -- derived (status, payment status, shortage, at risk, overdue) needs
  -- that fact for every order of the shop, set-based, and only that one;
  -- the page is then cut from the stored columns, and the derived facts
  -- are worked out for its rows only (below).
  -- Each derived filter's orders, worked out only when it is asked for.
  if v_statuses is not null then
    v_status_ids := array(
      select st.order_id from platform_private.order_states(p_tenant_id) st
      where platform_private.display_status(st.state) = any (v_statuses));
  end if;
  if v_payment is not null then
    v_payment_ids := array(
      select m.order_id from platform_private.order_balances(p_tenant_id) m
      where platform_private.payment_status(m.charged, m.balance) = any (v_payment));
  end if;
  if v_at_risk is not null then
    v_risk_ids := array(
      select distinct a.order_id from platform_private.at_risk(p_tenant_id, v_now) a);
  end if;
  if v_shortage is not null then
    v_shortage_ids := array(
      select distinct r.booking_id from platform.reservations r
      where r.tenant_id = p_tenant_id and r.state in ('held', 'reserved', 'out')
        and r.shortage > 0);
  end if;
  if v_overdue is not null then
    v_overdue_ids := array(
      select distinct r.booking_id from platform.reservations r
      where r.tenant_id = p_tenant_id and r.state = 'out' and r.ends_at < v_now);
  end if;

  with rent as (
    -- The order's dates: its rentals that are not canceled (all of them
    -- when every one is).
    select n.order_id,
      coalesce(min(n.starts_at) filter (where n.status <> 'canceled'), min(n.starts_at))
        as first_pickup,
      coalesce(max(n.ends_at) filter (where n.status <> 'canceled'), max(n.ends_at))
        as last_return,
      bool_or(n.location_id = v_location) as at_location
    from platform.rentals n
    where n.tenant_id = p_tenant_id
    group by n.order_id
  ),
  candidates as (
    select o.id,
      case v_sort
        when 'created_at' then extract(epoch from o.created_at)
        when 'number' then o.number::numeric
        when 'pickup' then extract(epoch from rent.first_pickup)
        when 'return' then extract(epoch from rent.last_return)
      end as sort_key
    from platform.orders o
    left join rent on rent.order_id = o.id
    left join platform.customers c on c.id = o.customer_id and c.tenant_id = p_tenant_id
    where o.tenant_id = p_tenant_id
      and (v_channels is null or o.channel = any (v_channels))
      and (v_location is null or rent.at_location)
      and (v_from is null or rent.last_return > v_from)
      and (v_to is null or rent.first_pickup < v_to)
      and (v_q is null
        or o.number = v_number
        or (not v_only_number and o.code = upper(v_q))
        or (not v_only_number and c.full_name ilike v_like)
        or (not v_only_number and v_digits is not null
          and (regexp_replace(c.phone, '\D', '', 'g') like '%' || v_digits || '%'
            or (left(v_digits, 1) = '0' and length(v_digits) > 3
              and regexp_replace(c.phone, '\D', '', 'g') like '%' || substr(v_digits, 2) || '%')))
        or (not v_only_number and exists (
          select 1
          from platform.reservations r
          join platform.unit_blocks b on b.reservation_id = r.id and b.tenant_id = p_tenant_id
          join platform.units u on u.id = b.unit_id and u.tenant_id = p_tenant_id
          where r.tenant_id = p_tenant_id and r.booking_id = o.id
            and (u.plate ilike v_like or u.label ilike v_like))))
  ),
  filtered as (
    select k.id, k.sort_key
    from candidates k
    where (v_status_ids is null or k.id in (select unnest(v_status_ids)))
      and (v_payment_ids is null or k.id in (select unnest(v_payment_ids)))
      and (v_risk_ids is null or (k.id in (select unnest(v_risk_ids))) = v_at_risk)
      and (v_shortage_ids is null
        or (k.id in (select unnest(v_shortage_ids))) = v_shortage)
      and (v_overdue_ids is null or (k.id in (select unnest(v_overdue_ids))) = v_overdue)
  ),
  page as (
    select f.id, count(*) over () as total_count,
      row_number() over (
        order by case when v_desc then f.sort_key end desc nulls last,
          case when not v_desc then f.sort_key end asc nulls last, f.id) as rn
    from filtered f
    order by case when v_desc then f.sort_key end desc nulls last,
      case when not v_desc then f.sort_key end asc nulls last, f.id
    limit v_size offset (v_page - 1)::bigint * v_size
  )
  select coalesce(array_agg(pg.id order by pg.rn), '{}'),
    coalesce(max(pg.total_count), (select count(*) from filtered))
  into v_ids, v_total
  from page pg;

  -- The page's orders at risk, in one call (one at_risk() per row cost up
  -- to 7 ms each on a database with stale statistics).
  v_page_risk := coalesce(v_risk_ids, array(
    select distinct a.order_id from platform_private.at_risk(p_tenant_id, v_now) a));

  -- The page's rows, each with its derived facts, by the same rules as
  -- the set-based helpers above (order_state(), order_balance(), at_risk()).
  select jsonb_build_object(
    'ok', true, 'page', v_page, 'page_size', v_size, 'total', v_total,
    'rows', coalesce(jsonb_agg(x.row order by x.ord), '[]'::jsonb))
  into v_answer
  from (
    select i.ord, jsonb_build_object(
        'id', o.id, 'number', o.number, 'code', o.code,
        'status', platform_private.display_status(d.state),
        'channel', o.channel, 'currency', o.currency, 'created_at', o.created_at,
        'customer_name', c.full_name,
        'first_pickup_at', d.first_pickup, 'last_return_at', d.last_return,
        'products', (
          select coalesce(jsonb_agg(distinct p.name), '[]'::jsonb)
          from platform.rentals n
          join platform.products p on p.id = n.product_id and p.tenant_id = p_tenant_id
          where n.tenant_id = p_tenant_id and n.order_id = o.id and n.status <> 'canceled'
            and n.parent_rental_id is null),
        'plates', (
          select coalesce(jsonb_agg(distinct coalesce(u.plate, u.label)), '[]'::jsonb)
          from platform.reservations r
          join platform.unit_blocks b on b.reservation_id = r.id and b.tenant_id = p_tenant_id
          join platform.units u on u.id = b.unit_id and u.tenant_id = p_tenant_id
          where r.tenant_id = p_tenant_id and r.booking_id = o.id
            and r.state in ('held', 'reserved', 'out', 'returned')
            and r.product_type = 'vehicle'),
        'total', d.charged, 'balance', d.balance,
        'payment_status', platform_private.payment_status(d.charged, d.balance),
        'shortage', d.shortage, 'at_risk', d.at_risk, 'overdue', d.overdue) as row
    from unnest(v_ids) with ordinality i(id, ord)
    join platform.orders o on o.id = i.id and o.tenant_id = p_tenant_id
    left join platform.customers c on c.id = o.customer_id and c.tenant_id = p_tenant_id
    cross join lateral (
      select platform_private.order_state(p_tenant_id, o.id) as state,
        (select coalesce(sum(cc.total), 0)::bigint from platform.order_charges cc
         where cc.tenant_id = p_tenant_id and cc.order_id = o.id and cc.status <> 'void')
          as charged,
        platform_private.order_balance(p_tenant_id, o.id) as balance,
        exists (
          select 1 from platform.reservations r
          where r.tenant_id = p_tenant_id and r.booking_id = o.id
            and r.state in ('held', 'reserved', 'out') and r.shortage > 0) as shortage,
        exists (
          select 1 from platform.reservations r
          where r.tenant_id = p_tenant_id and r.booking_id = o.id
            and r.state = 'out' and r.ends_at < v_now) as overdue,
        o.id = any (v_page_risk) as at_risk,
        (select coalesce(min(n.starts_at) filter (where n.status <> 'canceled'), min(n.starts_at))
         from platform.rentals n where n.tenant_id = p_tenant_id and n.order_id = o.id)
          as first_pickup,
        (select coalesce(max(n.ends_at) filter (where n.status <> 'canceled'), max(n.ends_at))
         from platform.rentals n where n.tenant_id = p_tenant_id and n.order_id = o.id)
          as last_return
    ) d
  ) x;

  return v_answer;
end;
$function$;

-- A plan made for the filters sent, every time: after five calls a cached
-- generic plan (every filter unknown) took 2 seconds on 10,000 orders
-- where a plan for the call takes about 150 ms. On the function, not the
-- role (root CLAUDE.md, the Neon move).
alter function platform.order_list(uuid, jsonb) set plan_cache_mode = force_custom_plan;

revoke all on function platform.order_list(uuid, jsonb) from public, anon;
grant execute on function platform.order_list(uuid, jsonb) to authenticated, service_role;

-- 7. today_board ----------------------------------------------------------------------------------
-- The Dashboard's tabs (§9): for today in a place's time zone
-- (p_location_id, else the shop's default place). Every tab is judged
-- against now; another day's board is stage 10's to define if wanted
-- (review of PR 103: a board for another day put returns by that day and
-- lateness by now, which no screen asked for):
--   today      pickups (held or reserved, starting today) and returns (out,
--              ending today);
--   tomorrow   the same for the next day;
--   upcoming   the same for the 7 days after tomorrow;
--   late       returns overdue (out, end passed: §2.6) and pickups missed
--              (held or reserved, start passed before today);
--   at_risk    reservations at risk starting before the end of upcoming.
-- With counts. p_location_id also narrows the items to that place. Every
-- member: owners, managers and staff also get the customer's name and phone
-- and the order's balance; mechanics and drivers get units and dates only.
-- Writes nothing (a test holds it to that).
create function platform.today_board(
  p_tenant_id uuid,
  p_location_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_role text := platform_private.read_role(p_tenant_id);
  v_full boolean;
  v_tz text;
  v_on date;
  v_d0 timestamptz;
  v_d1 timestamptz;
  v_d2 timestamptz;
  v_d9 timestamptz;
  v_now timestamptz := now();
  v_items jsonb;
  v_risk jsonb;
begin
  if not platform_private.reads_units(v_role) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  v_full := platform_private.reads_orders(v_role);
  select l.timezone into v_tz
  from platform.locations l
  where l.tenant_id = p_tenant_id
    and (l.id = p_location_id or (p_location_id is null and l.is_default));
  if v_tz is null then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  v_on := (v_now at time zone v_tz)::date;
  v_d0 := v_on::timestamp at time zone v_tz;
  v_d1 := (v_on + 1)::timestamp at time zone v_tz;
  v_d2 := (v_on + 2)::timestamp at time zone v_tz;
  v_d9 := (v_on + 9)::timestamp at time zone v_tz;

  with risk as (
    select a.reservation_id, jsonb_agg(jsonb_build_object(
        'reason', a.reason, 'unit_id', a.unit_id, 'since', a.since,
        'other_order_id', a.other_order_id, 'short_by_minutes', a.short_by_minutes)
      order by a.reason, a.unit_id) as reasons
    from platform_private.at_risk(p_tenant_id, v_now) a
    group by a.reservation_id
  ),
  live as (
    select r.*
    from platform.reservations r
    join platform.rentals n
      on n.id = r.rental_id and n.tenant_id = p_tenant_id and n.status = 'booked'
    join platform.orders o
      on o.id = r.booking_id and o.tenant_id = p_tenant_id and o.status in ('new', 'booked')
    where r.tenant_id = p_tenant_id
      and (p_location_id is null or r.location_id = p_location_id)
      and ((r.state in ('held', 'reserved') and r.starts_at < v_d9
          and (r.state <> 'held' or r.hold_expires_at > v_now))
        or (r.state = 'out' and r.ends_at < v_d9))
  ),
  items as (
    select l.*, x.kind, x.tab
    from live l
    cross join lateral (
      select 'pickup' as kind,
        case
          when l.starts_at < v_d0 then 'late'
          when l.starts_at < v_d1 then 'today'
          when l.starts_at < v_d2 then 'tomorrow'
          else 'upcoming'
        end as tab
      where l.state in ('held', 'reserved')
      union all
      select 'return',
        case
          when l.ends_at < v_now then 'late'
          when l.ends_at < v_d1 then 'today'
          when l.ends_at < v_d2 then 'tomorrow'
          else 'upcoming'
        end
      where l.state = 'out'
    ) x
  )
  select coalesce(jsonb_agg(
      jsonb_build_object(
        'tab', i.tab, 'kind', i.kind, 'reservation_id', i.id, 'rental_id', i.rental_id,
        'order_id', i.booking_id, 'number', o.number, 'product_id', i.product_id,
        'product_name', p.name, 'product_type', i.product_type, 'quantity', i.quantity,
        'location_id', i.location_id, 'starts_at', i.starts_at, 'ends_at', i.ends_at,
        'state', i.state, 'shortage', i.shortage,
        'overdue', i.state = 'out' and i.ends_at < v_now,
        'units', platform_private.reservation_units(p_tenant_id, i.id),
        'at_risk', coalesce(k.reasons, '[]'::jsonb))
      || case when v_full then jsonb_build_object(
          'customer_name', c.full_name, 'customer_phone', c.phone,
          'balance', platform_private.order_balance(p_tenant_id, i.booking_id))
        else '{}'::jsonb end
      order by case i.kind when 'return' then i.ends_at else i.starts_at end, i.id),
    '[]'::jsonb)
  into v_items
  from items i
  join platform.orders o on o.id = i.booking_id and o.tenant_id = p_tenant_id
  join platform.products p on p.id = i.product_id and p.tenant_id = p_tenant_id
  left join platform.customers c on c.id = o.customer_id and c.tenant_id = p_tenant_id
  left join risk k on k.reservation_id = i.id;

  return jsonb_build_object(
    'ok', true, 'date', v_on, 'time_zone', v_tz,
    'counts', jsonb_build_object(
      'today', (select count(*) from jsonb_array_elements(v_items) e where e ->> 'tab' = 'today'),
      'tomorrow', (select count(*) from jsonb_array_elements(v_items) e
        where e ->> 'tab' = 'tomorrow'),
      'upcoming', (select count(*) from jsonb_array_elements(v_items) e
        where e ->> 'tab' = 'upcoming'),
      'late', (select count(*) from jsonb_array_elements(v_items) e where e ->> 'tab' = 'late'),
      'at_risk', (select count(*) from jsonb_array_elements(v_items) e
        where e -> 'at_risk' <> '[]'::jsonb and e ->> 'kind' = 'pickup')),
    'items', v_items);
end;
$function$;

revoke all on function platform.today_board(uuid, uuid) from public, anon;
grant execute on function platform.today_board(uuid, uuid) to authenticated, service_role;

-- 8. order_history --------------------------------------------------------------------------------
-- The order's History (S10, §3.9): its own events in plain words, for
-- owners, managers and staff (staff cannot read audit_events). Never a raw
-- audit row: each event is { at, event, by (a person's name, or null for
-- the server or the system), detail }, and `detail` holds only the keys
-- listed here, never a customer's contact (phone, email, LINE) or a row's
-- before/after.
--   From the order's own audit events (entity 'bookings'): draft, reserve,
--   add, confirm, save, change_dates, cancel, cancel_rental, unreserve,
--   restore, swap_coupon, assign, move, pick_up, revert_pickup, return,
--   revert_return, extend, swap, return_early, edit_return_time, archive,
--   unarchive, hold_expired, expire (each under its own name); a date
--   change with each rental's old and new dates, an extension with its old
--   and new end, a swap with its time and the old and new bike (plate and
--   product).
--   From the ledger: payment, refund, withholding, reversal, chargeback,
--   credit_write_off, credit_applied and the deposit rows, with amount and
--   method.
--   From the lines: price_changed (a line with an override reason): the
--   product, the list price, the amount and the reason.
create function platform.order_history(p_tenant_id uuid, p_order_id uuid)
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
          'with_money', a.after -> 'with_money',
          'customer_changed', a.after -> 'customer_changed',
          'notes_changed', a.after -> 'notes_changed',
          'coupon_amount', a.after -> 'coupon_amount',
          'channel', case when a.action in ('draft', 'reserve') then a.after ->> 'channel' end,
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
          'repair', case when a.action = 'swap' then a.after -> 'repair' end)) as detail
      from platform.audit_events a
      where a.tenant_id = p_tenant_id and a.entity = 'bookings'
        and a.entity_id = p_order_id::text
        and a.action in (
          'draft', 'reserve', 'add', 'confirm', 'save', 'change_dates', 'cancel',
          'cancel_rental', 'unreserve', 'restore', 'swap_coupon', 'assign', 'move',
          'pick_up', 'revert_pickup', 'return', 'revert_return', 'extend', 'swap',
          'return_early', 'edit_return_time', 'archive', 'unarchive', 'hold_expired',
          'expire')
      union all
      select p.created_at, 2, p.id::text, p.recorded_by, p.kind,
        jsonb_strip_nulls(jsonb_build_object(
          'amount', p.amount, 'currency', p.currency, 'method', p.method,
          'source', p.source, 'received_at', p.received_at))
      from platform.payments p
      where p.tenant_id = p_tenant_id and p.order_id = p_order_id
      union all
      select l.created_at, 3, l.id::text, l.override_by, 'price_changed',
        jsonb_strip_nulls(jsonb_build_object(
          'product_name', pr.name, 'list_price', l.list_price, 'amount', l.amount,
          'currency', l.currency, 'reason', l.override_reason))
      from platform.order_lines l
      left join platform.products pr on pr.id = l.product_id and pr.tenant_id = p_tenant_id
      where l.tenant_id = p_tenant_id and l.order_id = p_order_id
        and l.override_reason is not null
    ) e), '[]'::jsonb));
end;
$function$;

revoke all on function platform.order_history(uuid, uuid) from public, anon;
grant execute on function platform.order_history(uuid, uuid) to authenticated, service_role;

-- 9. product_orders -------------------------------------------------------------------------------
-- A product's other orders over given dates (the order page's hover card,
-- §9.1): its live reservations (held, reserved, out) whose block overlaps
-- [p_from, p_to), but p_exclude_order_id's, with the order's number, the
-- customer's name, the plates, the dates and the stage. Owners, managers,
-- staff and the server. At most 50, by start.
create function platform.product_orders(
  p_tenant_id uuid,
  p_product_id uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_exclude_order_id uuid default null
)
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
  if p_product_id is null or p_from is null or p_to is null or p_to <= p_from then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  return jsonb_build_object('ok', true, 'orders', coalesce((
    select jsonb_agg(jsonb_build_object(
        'order_id', x.booking_id, 'number', x.number, 'customer_name', x.full_name,
        'rental_id', x.rental_id, 'reservation_id', x.id,
        'units', platform_private.reservation_units(p_tenant_id, x.id),
        'quantity', x.quantity, 'shortage', x.shortage,
        'pickup_at', x.starts_at, 'return_at', x.ends_at,
        'stage', case when x.state = 'out' then 'out' when x.status = 'new' then 'held'
          else 'reserved' end)
      order by x.starts_at, x.id)
    from (
      select r.id, r.booking_id, r.rental_id, r.quantity, r.shortage, r.starts_at, r.ends_at,
        r.state, o.number, o.status, c.full_name
      from platform.reservations r
      join platform.orders o
        on o.id = r.booking_id and o.tenant_id = p_tenant_id and o.status in ('new', 'booked')
      left join platform.customers c on c.id = o.customer_id and c.tenant_id = p_tenant_id
      where r.tenant_id = p_tenant_id and r.product_id = p_product_id
        and r.state in ('held', 'reserved', 'out')
        and (r.state <> 'held' or r.hold_expires_at > now())
        and r.block_period && tstzrange(p_from, p_to, '[)')
        and r.booking_id is distinct from p_exclude_order_id
      order by r.starts_at, r.id
      limit 50
    ) x), '[]'::jsonb));
end;
$function$;

revoke all on function platform.product_orders(uuid, uuid, timestamptz, timestamptz, uuid)
  from public, anon;
grant execute on function platform.product_orders(uuid, uuid, timestamptz, timestamptz, uuid)
  to authenticated, service_role;

-- 10. timeline ------------------------------------------------------------------------------------
-- The unit timeline (§9; the Gantt is stage 11): every unit at the place
-- (or the shop) with its blocks over [p_from, p_to) (at most 93 days), and
-- the unassigned lane (live reservations still waiting for units). A block
-- of a booking says its order, rental, state, whether it is overdue (out,
-- end passed: drawn to now) and its at-risk reasons; owners, managers and
-- staff also get the customer's name. Downtime shows its note. Every member.
create function platform.timeline(
  p_tenant_id uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_location_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_role text := platform_private.read_role(p_tenant_id);
  v_full boolean;
  v_now timestamptz := now();
  v_range tstzrange;
  v_risk jsonb;
begin
  if not platform_private.reads_units(v_role) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '93 days' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_full := platform_private.reads_orders(v_role);
  v_range := tstzrange(p_from, p_to, '[)');
  -- The at-risk reasons, once: { reservation id: [{ reason, unit_id }] }.
  select coalesce(jsonb_object_agg(k.id, k.reasons), '{}'::jsonb) into v_risk
  from (
    select a.reservation_id::text as id,
      jsonb_agg(jsonb_build_object('reason', a.reason, 'unit_id', a.unit_id)) as reasons
    from platform_private.at_risk(p_tenant_id, v_now) a
    group by a.reservation_id
  ) k;
  return jsonb_build_object(
    'ok', true,
    'units', coalesce((
      select jsonb_agg(jsonb_build_object(
          'unit_id', u.id, 'product_id', u.product_id, 'product_name', p.name,
          'product_type', u.product_type, 'plate', u.plate, 'label', u.label,
          'status', u.status, 'location_id', u.location_id,
          'blocks', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'block_id', b.id, 'kind', b.kind, 'starts_at', lower(b.period),
                'ends_at', upper(b.period),
                'note', case when b.kind = 'downtime' then b.note end,
                'reservation_id', r.id, 'order_id', r.booking_id, 'number', o.number,
                'rental_id', r.rental_id, 'state', r.state,
                'overdue', r.state = 'out' and r.ends_at < v_now,
                'at_risk', coalesce((
                  select jsonb_agg(distinct e ->> 'reason')
                  from jsonb_array_elements(coalesce(v_risk -> (r.id::text), '[]'::jsonb)) e
                  where e ->> 'unit_id' is null or (e ->> 'unit_id')::uuid = u.id),
                  '[]'::jsonb))
              || case when v_full and r.id is not null
                then jsonb_build_object('customer_name', c.full_name) else '{}'::jsonb end
              order by lower(b.period), b.id)
            from platform.unit_blocks b
            left join platform.reservations r
              on r.id = b.reservation_id and r.tenant_id = p_tenant_id
            left join platform.orders o on o.id = r.booking_id and o.tenant_id = p_tenant_id
            left join platform.customers c on c.id = o.customer_id and c.tenant_id = p_tenant_id
            where b.tenant_id = p_tenant_id and b.unit_id = u.id and b.period && v_range),
            '[]'::jsonb))
        order by p.sort_position nulls last, p.name, u.plate, u.label, u.id)
      from platform.units u
      join platform.products p on p.id = u.product_id and p.tenant_id = p_tenant_id
      where u.tenant_id = p_tenant_id
        and (p_location_id is null or u.location_id = p_location_id)
        and u.status not in ('sold', 'retired')), '[]'::jsonb),
    'unassigned', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'reservation_id', r.id, 'order_id', r.booking_id, 'number', o.number,
          'rental_id', r.rental_id, 'product_id', r.product_id, 'product_name', p.name,
          'starts_at', r.starts_at, 'ends_at', r.ends_at, 'quantity', r.quantity,
          'shortage', r.shortage, 'state', r.state)
        || case when v_full then jsonb_build_object('customer_name', c.full_name)
          else '{}'::jsonb end
        order by r.starts_at, r.id)
      from platform.reservations r
      join platform.orders o on o.id = r.booking_id and o.tenant_id = p_tenant_id
      join platform.products p on p.id = r.product_id and p.tenant_id = p_tenant_id
      left join platform.customers c on c.id = o.customer_id and c.tenant_id = p_tenant_id
      where r.tenant_id = p_tenant_id and r.shortage > 0
        and r.state in ('held', 'reserved', 'out')
        and r.block_period && v_range
        and (p_location_id is null or r.location_id = p_location_id)), '[]'::jsonb));
end;
$function$;

revoke all on function platform.timeline(uuid, timestamptz, timestamptz, uuid) from public, anon;
grant execute on function platform.timeline(uuid, timestamptz, timestamptz, uuid)
  to authenticated, service_role;

-- 11. order_view ----------------------------------------------------------------------------------
-- Everything the order page shows (apps/platform/lib/order-view.ts's
-- OrderView; lib/order-view-read.ts maps this answer onto it). Owners,
-- managers, staff and the server. Raw facts only; the page's rules (the
-- deposit's status, the actions offered, the totals' layout) are worked
-- out in that mapper. Answers:
--   order      number, code, status (stored), state (order_state), display
--              status, channel, currency, time zone, place, who made it
--              (name), dates, hold expiry, notes, coupon amount, cancel facts
--   customer   name, phone, email, nationality, notes, completed rentals
--   rentals    each with product, unit(s), stage, flags (overdue, at risk
--              with reasons, shortage), dates, pickup and return times
--   lines      every line, with its charge's status
--   money      order_money_core(): balance, open, credit, paid, charges
--   charges    each with kind, due, total, rate groups, created_at
--   payments   the money rows (no deposit rows, no credit_applied), with
--              who recorded them (name) and their invoice VAT
--   deposits   order_deposits()
--   blockers   pickup_blockers() for the booked rentals
--   settings   grace minutes, time step
--   may        what the caller may do (staff_may and the roles), so the
--              page offers only what the database takes
create function platform.order_view(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_role text := platform_private.read_role(p_tenant_id);
  v_service boolean;
  v_order platform.orders;
  v_now timestamptz := now();
  v_tz text;
  v_risk jsonb;
begin
  if not platform_private.reads_orders(v_role) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  v_service := v_role = 'service_role';
  select * into v_order from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  v_tz := platform_private.order_time_zone(p_tenant_id, p_order_id);
  -- The order's at-risk reasons, once: { rental id: [...] }.
  select coalesce(jsonb_object_agg(k.id, k.reasons), '{}'::jsonb) into v_risk
  from (
    select a.rental_id::text as id, jsonb_agg(jsonb_build_object(
        'reason', a.reason, 'unit_id', a.unit_id, 'since', a.since,
        'other_order_id', a.other_order_id, 'short_by_minutes', a.short_by_minutes)
      order by a.reason, a.unit_id) as reasons
    from platform_private.at_risk(p_tenant_id, v_now, p_order_id) a
    group by a.rental_id
  ) k;

  return jsonb_build_object(
    'ok', true,
    'order', jsonb_build_object(
      'id', v_order.id, 'number', v_order.number, 'code', v_order.code,
      'status', v_order.status,
      'state', platform_private.order_state(p_tenant_id, p_order_id),
      'channel', v_order.channel, 'mode', v_order.mode, 'currency', v_order.currency,
      'time_zone', v_tz,
      'location_name', (
        select l.name from platform.rentals n
        join platform.locations l on l.id = n.location_id and l.tenant_id = p_tenant_id
        where n.tenant_id = p_tenant_id and n.order_id = p_order_id
        order by n.position, n.id limit 1),
      'created_at', v_order.created_at, 'created_by', v_order.created_by,
      'created_by_name', platform_private.person_name(v_order.created_by),
      'hold_expires_at', v_order.hold_expires_at, 'notes', v_order.notes,
      'coupon_id', v_order.coupon_id, 'coupon_amount', v_order.coupon_amount,
      'archived_at', v_order.archived_at, 'canceled_at', v_order.canceled_at,
      'cancelled_by', v_order.cancelled_by, 'cancel_reason', v_order.cancel_reason,
      'no_show', v_order.no_show,
      'cancel_recorded_by_name', (
        select platform_private.person_name(a.actor) from platform.audit_events a
        where a.tenant_id = p_tenant_id and a.entity = 'bookings'
          and a.entity_id = p_order_id::text and a.action = 'cancel'
          and a.after ? 'cancelled_by'
        order by a.at desc, a.id desc limit 1),
      'payment_after_archive_at', v_order.payment_after_archive_at),
    'customer', (
      select jsonb_build_object(
        'id', c.id, 'name', c.full_name, 'phone', c.phone, 'email', c.email,
        'line_id', c.line_id, 'nationality', c.nationality, 'language', c.language,
        'notes', c.notes,
        'completed_rentals', platform_private.completed_rentals(p_tenant_id, c.id))
      from platform.customers c
      where c.id = v_order.customer_id and c.tenant_id = p_tenant_id),
    'rentals', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', n.id, 'parent_rental_id', n.parent_rental_id, 'position', n.position,
          'product_id', n.product_id, 'product_name', p.name, 'product_type', n.product_type,
          'location_id', n.location_id, 'quantity', n.quantity, 'status', n.status,
          'stage', case
            when n.status <> 'booked' then case when n.status = 'draft' and v_order.status = 'new'
              then 'held' else n.status end
            else coalesce(s.stage, 'canceled') end,
          'starts_at', n.starts_at, 'ends_at', n.ends_at,
          'picked_up_at', n.picked_up_at, 'returned_at', n.returned_at,
          'canceled_at', n.canceled_at,
          'units', coalesce(uu.units, '[]'::jsonb),
          'shortage', coalesce(s.shortage, false),
          'overdue', coalesce(s.overdue, false),
          'at_risk', coalesce(v_risk -> (n.id::text), '[]'::jsonb))
        order by n.position, n.id)
      from platform.rentals n
      join platform.products p on p.id = n.product_id and p.tenant_id = p_tenant_id
      left join lateral (
        select
          case
            when bool_or(r.state = 'out') then 'out'
            when bool_or(r.state = 'held') then 'held'
            when bool_or(r.state = 'reserved') then 'reserved'
            when bool_or(r.state = 'returned') then 'returned'
          end as stage,
          bool_or(r.state in ('held', 'reserved', 'out')) as live,
          bool_or(r.state in ('held', 'reserved', 'out') and r.shortage > 0) as shortage,
          bool_or(r.state = 'out' and r.ends_at < v_now) as overdue
        from platform.reservations r
        where r.tenant_id = p_tenant_id and r.rental_id = n.id
      ) s on true
      -- The rental's units now: those of its live reservations; once none
      -- is live, those of the reservations it was returned from (a swap's
      -- old one left out).
      left join lateral (
        select jsonb_agg(e.value order by r.created_at, r.id, e.ord) as units
        from platform.reservations r
        cross join lateral jsonb_array_elements(
          platform_private.reservation_units(p_tenant_id, r.id)) with ordinality e(value, ord)
        where r.tenant_id = p_tenant_id and r.rental_id = n.id and r.swapped_at is null
          and case when coalesce(s.live, false) then r.state in ('held', 'reserved', 'out')
            else r.state = 'returned' end
      ) uu on true
      where n.tenant_id = p_tenant_id and n.order_id = p_order_id), '[]'::jsonb),
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', l.id, 'charge_id', l.charge_id, 'rental_id', l.rental_id, 'kind', l.kind,
          'product_id', l.product_id, 'product_name', p.name, 'product_type', l.product_type,
          'period_start', l.period_start, 'period_end', l.period_end, 'closed_at', l.closed_at,
          'quantity', l.quantity, 'list_price', l.list_price, 'amount', l.amount,
          'discount_total', l.discount_total, 'tax_rate_bp', l.tax_rate_bp,
          'tax_inclusive', l.tax_inclusive, 'tax_amount', l.tax_amount, 'deposit', l.deposit,
          'override_reason', l.override_reason, 'note', l.note, 'position', l.position,
          'periods', l.snapshot -> 'periods',
          'void', c.status = 'void')
        order by c.created_at, l.position, l.id)
      from platform.order_lines l
      join platform.order_charges c on c.id = l.charge_id and c.tenant_id = p_tenant_id
      left join platform.products p on p.id = l.product_id and p.tenant_id = p_tenant_id
      where l.tenant_id = p_tenant_id and l.order_id = p_order_id), '[]'::jsonb),
    'charges', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', c.id, 'kind', c.kind, 'status', c.status, 'due_at', c.due_at,
          'priced_at', c.priced_at, 'created_at', c.created_at, 'voided_at', c.voided_at,
          'total', c.total, 'tax_total', c.tax_total, 'deposit', c.deposit,
          'rate_groups', c.rate_groups,
          'swap_at', case when c.kind = 'swap' then c.priced_at end)
        order by coalesce(c.due_at, c.created_at), c.created_at, c.id)
      from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id), '[]'::jsonb),
    'money', platform_private.order_money_core(p_tenant_id, p_order_id),
    'payments', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', p.id, 'kind', p.kind, 'method', p.method, 'amount', p.amount,
          'received_at', p.received_at, 'source', p.source,
          'recorded_by_name', platform_private.person_name(p.recorded_by),
          'reversed', exists (
            select 1 from platform.payments v
            where v.tenant_id = p_tenant_id and v.kind = 'reversal'
              and v.reverses_payment_id = p.id),
          'vat', (
            select sum((g ->> 'vat')::bigint) from jsonb_array_elements(
              case when jsonb_typeof(p.rate_groups) = 'array' then p.rate_groups
              else '[]'::jsonb end) g))
        order by p.received_at, p.created_at, p.id)
      from platform.payments p
      where p.tenant_id = p_tenant_id and p.order_id = p_order_id
        and p.kind in (
          'payment', 'refund', 'withholding', 'reversal', 'chargeback', 'credit_write_off')),
      '[]'::jsonb),
    'deposits', platform_private.order_deposits(p_tenant_id, p_order_id),
    'blockers', platform_private.pickup_blockers(
      p_tenant_id, p_order_id,
      array(select n.id from platform.rentals n
        where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked')),
    'settings', (
      select jsonb_build_object(
        'late_return_grace_minutes', t.late_return_grace_minutes,
        'time_step_minutes', t.time_step_minutes)
      from platform.tenants t where t.id = p_tenant_id),
    'may', jsonb_build_object(
      'work', true,
      'change_price', v_service or platform_private.staff_may(p_tenant_id, 'change_price'),
      'waive_late_charge', not v_service
        and platform_private.staff_may(p_tenant_id, 'waive_late_charge'),
      'edit_return_time', not v_service
        and platform_private.staff_may(p_tenant_id, 'edit_return_time'),
      'revert', not v_service and platform_private.staff_may(p_tenant_id, 'revert'),
      'refund', v_service or platform_private.staff_may(p_tenant_id, 'refund'),
      'write_off_credit', v_service or platform_private.staff_may(p_tenant_id, 'write_off_credit'),
      'archive', v_service or v_role = any (platform_private.booking_roles('order_settings')::text[]))
  );
end;
$function$;

revoke all on function platform.order_view(uuid, uuid) from public, anon;
grant execute on function platform.order_view(uuid, uuid) to authenticated, service_role;
