-- The deposit rule (one-order-page plan, section 13; Mark, 25 Dec 2026):
-- what was taken or held once is never due again; the deposit of an added or
-- a dearer bike is.
--
--   To pay for the deposit = Asked, less the larger of Covered and In hand.
--   Never below 0.
--
--   Asked     what the order asks as a deposit now: 0 when the order's
--             deposit_mode is 'none'; otherwise, for every rental that is
--             neither canceled nor returned, rentals.deposit_asked if set,
--             else its lines' deposits; plus the order's own (a fixed amount
--             per order, a percentage). platform_private.deposits_required().
--   Covered   what was taken or held once, as far as it was asked for at
--             that moment: payments.deposit_covers on each deposit_in and
--             deposit_hold, written once by record_deposit() under the
--             order's row. What is still in hand of an entry counts in
--             full, money given back not at all. A hold that ended covers
--             only bikes that were on the order before IT ended and are
--             still there; a part that was kept, only bikes that were there
--             when its entry was written.
--   In hand   money and open card holds the shop has right now (as before).
--
-- 1. Three columns: orders.deposit_mode, rentals.deposit_asked,
--    payments.deposit_covers. Entries from before get their number here, in
--    time order: each covers what was still open of what its order asks.
-- 2. platform_private.deposits_required(), order_deposits(),
--    order_money_core(): asked, covered, due, the mode. order_view() passes
--    order_deposits() and order_money_core() on whole and is not touched.
-- 3. platform_private.record_deposit(): writes deposit_covers.
-- 4. platform.swap_rental_unit(): one more key, "deposit_more", the new
--    bike's deposit less the old one's as the swap window showed it, taken
--    only when it is the database's own number too (else total_changed), and
--    added to what the rental asked (never below 0).
-- 5. platform.set_order_deposit(): the pencil. New.
-- 6. platform.order_history(): the pencil's line.
-- 7. platform.take_order_money(): takes the two numbers the window showed
--    ("shown": rental_open, deposit_due) and stores nothing when one of them
--    is not the order's any more (figures_changed, with both new numbers).
--    Staff always send them. After the credit card (20270101003700).
--
-- Not touched, on purpose: store_charges(), replace_charges(), the order
-- lists, money_owed(), customer_order_money(), sales_moves(). No list and no
-- report reads a deposit as due.
--
-- Every re-created function starts from its newest body, which the guard
-- below compares. docs/platform/deposit-rule-functions.md lists what changed
-- in each. Owner, settings and rights stay as they were; the end check
-- compares them.
--
-- Locks: no re-created function takes a lock it did not take before.
-- set_order_deposit() takes the order's row (for no key update), then its
-- rentals (root CLAUDE.md, class 3.1 then 3.7), and no advisory lock. The
-- migration itself takes table locks on platform.orders, platform.rentals
-- and platform.payments for an instant each (a new column; the ledger's
-- append-only trigger off and on around the backfill), waited for at most 3
-- seconds: a wait that runs out fails with nothing kept (55P03) and the push
-- can be sent again. Written once for Supabase and Neon. Deploy order: the
-- migration first; the app reads what is new only when it is there.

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
    ('platform_private.deposits_required(uuid,uuid)', 'deacb793c3cdae0689d9d4a4a05aa096'),
    ('platform_private.order_deposits(uuid,uuid)', 'a2878ffe68973996d36a92b57336d9b7'),
    ('platform_private.order_money_core(uuid,uuid)', '0ecbc2877ddbd4efe769620715fe7cde'),
    ('platform_private.record_deposit(uuid,jsonb,boolean)', '19aa5a9f9d3d05f0d8121a45a9b650d4'),
    ('platform.swap_rental_unit(uuid,uuid,uuid,jsonb)', '7e216e79b393627b7a6d82397b59d335'),
    ('platform.order_history(uuid,uuid)', '27ba7713253e39d44bd107703d481a97'),
    ('platform.take_order_money(uuid,jsonb)', '083abc98ff25ecb9925d34b47168a33c'),
    -- Not re-created: it must still be the body that passes order_deposits()
    -- and order_money_core() on whole.
    ('platform.order_view(uuid,uuid)', 'ac35a62ca7bd3ac4cef8d46a661701eb')) f(name, body)
  loop
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.body then
      raise exception 'deposit-rule: % is not the newest body (md5 %)', v.name, v_md5;
    end if;
  end loop;
  if to_regprocedure('platform.set_order_deposit(uuid,uuid,jsonb)') is not null then
    raise exception 'deposit-rule: platform.set_order_deposit() is there already';
  end if;
end;
$guard$;

create temporary table deposit_rule_before on commit drop as
select p.oid, p.prosecdef, p.provolatile, p.proowner, p.proacl::text as acl, p.proconfig
from pg_proc p
where p.oid = any (array[
  to_regprocedure('platform_private.deposits_required(uuid,uuid)'),
  to_regprocedure('platform_private.order_deposits(uuid,uuid)'),
  to_regprocedure('platform_private.order_money_core(uuid,uuid)'),
  to_regprocedure('platform_private.record_deposit(uuid,jsonb,boolean)'),
  to_regprocedure('platform.swap_rental_unit(uuid,uuid,uuid,jsonb)'),
  to_regprocedure('platform.order_history(uuid,uuid)'),
  to_regprocedure('platform.take_order_money(uuid,jsonb)')]);

-- 1. The three columns --------------------------------------------------------------------------
-- Which of the pencil's three choices is on. 'none' is the only one the sum
-- reads; 'own' is only for the word on the page.
alter table platform.orders
  add column deposit_mode text not null default 'bikes'
  constraint orders_deposit_mode_check check (deposit_mode in ('bikes', 'own', 'none'));

-- What this rental asks after a bike change or after the pencil. Empty: as
-- its lines say.
alter table platform.rentals
  add column deposit_asked bigint
  constraint rentals_deposit_asked_check check (deposit_asked >= 0);

-- On a deposit_in and a deposit_hold: how much of what the order asked this
-- entry covered when it was written. On no other row.
alter table platform.payments add column deposit_covers bigint;

-- Entries from before: in time order, each covers what was still open of
-- what its order asks, by the rule as it stood (a canceled rental asks for
-- nothing; a returned one is counted, so that a return taken back finds its
-- deposit covered). An entry that was undone covers nothing; money given
-- back makes room for the next entry, as it does from now on. A hold that has
-- ended covers no more than what the bikes ask that were there before it ended
-- and are still on the order (and the order's own): a bike taken off since
-- leaves nothing of it to a later one, as in order_deposits(). Between the
-- two marks so that deposit-rule.test.ts can run exactly this again.
-- backfill:begin
alter table platform.payments disable trigger payments_append_only;

do $backfill$
declare
  o record;
  s record;
  v_asked bigint;
  v_order_own bigint;
  v_most bigint;
  v_counted bigint;
  v_covers bigint;
begin
  for o in
    select distinct p.tenant_id, p.order_id
    from platform.payments p
    where p.kind in ('deposit_in', 'deposit_hold') and p.deposit_covers is null
  loop
    with line_deposits as (
      select l.rental_id, l.deposit
      from platform.order_lines l
      join platform.order_charges c
        on c.id = l.charge_id and c.tenant_id = o.tenant_id and c.status <> 'void'
      where l.tenant_id = o.tenant_id and l.order_id = o.order_id
    )
    select coalesce((
        select sum(d.deposit)
        from line_deposits d
        join platform.rentals n
          on n.id = d.rental_id and n.tenant_id = o.tenant_id and n.status <> 'canceled'), 0),
      case
        when exists (
          select 1 from platform.rentals n
          where n.tenant_id = o.tenant_id and n.order_id = o.order_id)
        and not exists (
          select 1 from platform.rentals n
          where n.tenant_id = o.tenant_id and n.order_id = o.order_id and n.status <> 'canceled')
        then 0
        else greatest(
          coalesce((
            select sum(c.deposit) from platform.order_charges c
            where c.tenant_id = o.tenant_id and c.order_id = o.order_id and c.status <> 'void'), 0)
          - coalesce((
            select sum(d.deposit) from line_deposits d where d.rental_id is not null), 0),
          0)
      end
    into v_asked, v_order_own;
    v_asked := v_asked + v_order_own;

    v_counted := 0;
    for s in
      select d.id, d.kind, d.amount,
        exists (
          select 1 from platform.payments v
          where v.kind = 'reversal' and v.reverses_payment_id = d.id) as undone,
        coalesce((
          select sum(x.amount) from platform.payments x
          where x.deposit_source_id = d.id and x.kind = 'deposit_out'
            and not exists (
              select 1 from platform.payments v
              where v.kind = 'reversal' and v.reverses_payment_id = x.id)), 0) as given_back,
        -- A hold with nothing left open: its last release.
        case when d.kind = 'deposit_hold' and platform_private.deposit_left(d.id) = 0 then (
          select max(x.created_at) from platform.payments x
          where x.deposit_source_id = d.id and x.kind = 'deposit_release'
            and not exists (
              select 1 from platform.payments v
              where v.kind = 'reversal' and v.reverses_payment_id = x.id)) end as ended_at
      from platform.payments d
      where d.tenant_id = o.tenant_id and d.order_id = o.order_id
        and d.kind in ('deposit_in', 'deposit_hold')
      order by d.received_at, d.created_at, d.id
    loop
      if s.undone then
        v_covers := 0;
      else
        v_most := v_asked;
        if s.ended_at is not null then
          select v_order_own + coalesce(sum(l.deposit), 0) into v_most
          from platform.order_lines l
          join platform.order_charges c
            on c.id = l.charge_id and c.tenant_id = o.tenant_id and c.status <> 'void'
          join platform.rentals n
            on n.id = l.rental_id and n.tenant_id = o.tenant_id and n.status <> 'canceled'
          where l.tenant_id = o.tenant_id and l.order_id = o.order_id
            and n.created_at <= s.ended_at;
        end if;
        v_covers := least(s.amount, greatest(v_most - v_counted, 0));
        v_counted := v_counted + case
          when s.kind = 'deposit_in' then greatest(least(v_covers, s.amount - s.given_back), 0)
          else v_covers
        end;
      end if;
      update platform.payments p set deposit_covers = v_covers where p.id = s.id;
    end loop;
  end loop;
end;
$backfill$;

alter table platform.payments enable trigger payments_append_only;

-- Strict: every deposit_in and deposit_hold carries the number, from 0 to its
-- amount, and no other row does.
alter table platform.payments
  add constraint payments_deposit_covers_check check (
    case when kind in ('deposit_in', 'deposit_hold')
      then deposit_covers is not null and deposit_covers between 0 and amount
      else deposit_covers is null
    end);
-- backfill:end

-- 2. Asked, covered, due --------------------------------------------------------------------------
-- deposits_required(): as the deposit fixes left it (guard above), with:
--   mode            the order's deposit_mode, passed on to the page;
--   'none'          nothing is asked, by any bike or by the order;
--   deposit_asked   a rental's own number wins over its lines;
--   returned        a returned rental asks for nothing more (its money shows
--                   as "paid, still with the shop" until it is given back),
--                   and the order's own is 0 once no rental is left that is
--                   neither canceled nor returned.
create or replace function platform_private.deposits_required(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  with the_order as (
    select o.deposit_mode
    from platform.orders o
    where o.id = p_order_id and o.tenant_id = p_tenant_id
  ),
  line_deposits as (
    select l.rental_id, l.deposit
    from platform.order_lines l
    join platform.order_charges c
      on c.id = l.charge_id and c.tenant_id = p_tenant_id and c.status <> 'void'
    where l.tenant_id = p_tenant_id and l.order_id = p_order_id
  ),
  -- The rentals that still ask: neither canceled nor returned.
  live as (
    select n.id, n.deposit_asked
    from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id
      and n.status <> 'canceled' and n.returned_at is null
  ),
  rental_required as (
    select n.id as rental_id,
      coalesce(
        n.deposit_asked,
        (select sum(d.deposit) from line_deposits d where d.rental_id = n.id),
        0)::bigint as amount
    from live n
    where (select t.deposit_mode from the_order t) <> 'none'
  ),
  charge_required as (
    select case
      when (select t.deposit_mode from the_order t) = 'none' then 0
      -- Only an order whose rentals are all cancelled or back: an order with
      -- no rental at all (a sale, a charge added by hand) still asks for the
      -- deposit its charges carry.
      when exists (
        select 1 from platform.rentals n
        where n.tenant_id = p_tenant_id and n.order_id = p_order_id)
      and not exists (select 1 from live)
      then 0
      else greatest(
        coalesce((
          select sum(c.deposit) from platform.order_charges c
          where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status <> 'void'), 0)
        -- Only lines naming a rental are a rental's; a cancelled one's is
        -- taken off here too, so it is dropped, not moved to the order.
        - coalesce((
          select sum(d.deposit) from line_deposits d where d.rental_id is not null), 0),
        0)
    end::bigint as amount
  )
  select jsonb_build_object(
    'mode', (select t.deposit_mode from the_order t),
    'required', coalesce((
      select jsonb_agg(jsonb_build_object('rental_id', r.rental_id, 'amount', r.amount)
        order by n.position, n.id)
      from rental_required r
      join platform.rentals n on n.id = r.rental_id and n.tenant_id = p_tenant_id
      where r.amount <> 0), '[]'::jsonb),
    'order_required', (select c.amount from charge_required c),
    'required_total', (select c.amount from charge_required c)
      + coalesce((select sum(r.amount) from rental_required r), 0));
$function$;

-- order_deposits(): as the deposit fixes left it (guard above), with:
--   taken[].covers  the entry's deposit_covers;
--   coverage        what covers, in parts, so that a window can say what a
--                   change would leave to pay by this same rule
--                   (coveredBy() in apps/platform/lib/deposit-rule.ts):
--     firm            what is still in hand of the entries, each up to its
--                     covers: it covers any bike;
--     parts           what covers only some bikes, in time order: a hold's
--                     part that ended (let go, or run out), for the rentals
--                     put on the order no later than IT ended; and a part
--                     that was kept, money's or a hold's, for the rentals
--                     there when its entry was written (its own bike, and no
--                     later one, as if it had been given back). Each names
--                     those rentals that are still there, whether the
--                     order's own deposit counts for it (such a rental is
--                     there, or the order has none at all), and "less": for
--                     a kept part, the firm money taken for the same bikes,
--                     which covers them first (the ledger never says which
--                     bike a deposit was for);
--   covered         firm, plus the parts one after the other: each adds what
--                   it can until all of them so far come to what its bikes
--                   ask, less its "less". Never less than before it;
--   due             required_total less the larger of covered and what is
--                   in hand (held + holds_open), never below 0.
-- A hold's end is when its last release was written, an entry's and a
-- rental's start their created_at: all the database's clock.
create or replace function platform_private.order_deposits(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  with recursive undone as (
    select v.reverses_payment_id as id
    from platform.payments v
    where v.tenant_id = p_tenant_id and v.order_id = p_order_id and v.kind = 'reversal'
  ),
  sources as (
    select d.id, d.kind, d.amount, d.method, d.received_at, d.created_at,
      d.deposit_covers as covers,
      platform_private.deposit_left(d.id) as left_now
    from platform.payments d
    where d.tenant_id = p_tenant_id and d.order_id = p_order_id
      and d.kind in ('deposit_in', 'deposit_hold')
      and d.id not in (select u.id from undone u where u.id is not null)
  ),
  events as (
    select s.id as source_id,
      case s.kind when 'deposit_hold' then 'held' else 'charged' end as type,
      s.received_at as at, s.created_at, s.amount, s.id as row_id, null::text as kind
    from sources s
    union all
    select x.deposit_source_id,
      case x.kind
        when 'deposit_release' then case when x.source = 'system' then 'expired' else 'released' end
        when 'deposit_out' then 'refunded'
        when 'deposit_capture' then 'kept'
      end,
      x.received_at, x.created_at, x.amount, x.id, x.kind
    from platform.payments x
    join sources s on s.id = x.deposit_source_id
    where x.tenant_id = p_tenant_id and x.order_id = p_order_id
      and x.kind in ('deposit_release', 'deposit_out', 'deposit_capture')
      and x.id not in (select u.id from undone u where u.id is not null)
  ),
  asked as (
    select platform_private.deposits_required(p_tenant_id, p_order_id) as j
  ),
  -- Each entry's covers, split: still in hand; kept; and, of a hold, ended.
  -- Money given back is in none of them.
  split as (
    select s.id, s.kind, s.created_at, s.covers,
      least(s.covers, s.left_now) as firm,
      least(s.covers, s.left_now + coalesce((
        select sum(e.amount) from events e
        where e.source_id = s.id and e.kind = 'deposit_capture'), 0)) as firm_and_kept,
      (select max(e.created_at) from events e
        where e.source_id = s.id and e.kind = 'deposit_release') as ended_at
    from sources s
  ),
  limited as (
    select s.id, 'kept' as part, s.firm_and_kept - s.firm as amount, s.created_at as at,
      coalesce((
        select sum(f.firm) from split f
        where not exists (
          select 1 from platform.rentals n
          where n.tenant_id = p_tenant_id and n.order_id = p_order_id
            and n.created_at > s.created_at and n.created_at <= f.created_at)), 0) as less
    from split s
    union all
    select s.id, 'ended', s.covers - s.firm_and_kept, s.ended_at, 0
    from split s
    where s.kind = 'deposit_hold'
  ),
  parts as (
    select row_number() over (order by l.at, l.part, l.id) as i,
      l.amount::bigint as amount, l.less::bigint as less, b.rentals
    from limited l
    cross join lateral (
      select coalesce(array_agg(n.id order by n.position, n.id), '{}') as rentals
      from platform.rentals n
      where n.tenant_id = p_tenant_id and n.order_id = p_order_id
        and n.status <> 'canceled' and n.returned_at is null
        and n.created_at <= l.at) b
    where l.amount > 0
  ),
  capped as (
    select p.i, p.amount,
      coalesce((
        select sum((r.value ->> 'amount')::bigint)
        from jsonb_array_elements(a.j -> 'required') r
        where (r.value ->> 'rental_id')::uuid = any (p.rentals)), 0)
      -- The order's own (per order, a percentage) is no bike's: it counts as
      -- covered while any bike is out or reserved. Once none is, it asks 0.
      + (a.j ->> 'order_required')::bigint
      - p.less as most
    from parts p, asked a
  ),
  run as (
    select 0::bigint as i, 0::numeric as so_far
    union all
    select c.i, greatest(r.so_far, least(r.so_far + c.amount, c.most))
    from run r
    join capped c on c.i = r.i + 1
  ),
  sums as (
    select
      coalesce((
        select sum(s.left_now) from sources s where s.kind = 'deposit_in'), 0) as held,
      coalesce((
        select sum(s.left_now) from sources s where s.kind = 'deposit_hold'), 0) as holds_open,
      coalesce((select sum(s.firm) from split s), 0) as firm,
      (select max(r.so_far) from run r) as from_parts
  )
  select a.j
    || jsonb_build_object(
    'taken', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', s.id,
          'mode', case s.kind when 'deposit_hold' then 'hold' else 'charge' end,
          'method', s.method,
          'amount', s.amount,
          'left', s.left_now,
          'covers', s.covers,
          'events', (
            select jsonb_agg(jsonb_build_object('type', e.type, 'at', e.at, 'amount', e.amount)
              order by e.at, e.created_at, e.row_id)
            from events e where e.source_id = s.id))
        order by s.received_at, s.created_at, s.id)
      from sources s), '[]'::jsonb),
    'coverage', jsonb_build_object(
      'firm', t.firm,
      'parts', coalesce((
        select jsonb_agg(jsonb_build_object(
          'amount', p.amount, 'rentals', to_jsonb(p.rentals), 'less', p.less) order by p.i)
        from parts p), '[]'::jsonb)),
    'held', t.held,
    'holds_open', t.holds_open,
    'covered', t.firm + t.from_parts,
    'due', greatest(
      (a.j ->> 'required_total')::bigint
        - greatest(t.firm + t.from_parts, t.held + t.holds_open), 0))
  from asked a, sums t;
$function$;

-- order_money_core(): as the deposit fixes left it (guard above), with
-- deposit_due: order_deposits()'s due, so the page, "Take payment" and
-- take_order_money() read one number.
create or replace function platform_private.order_money_core(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  select jsonb_build_object(
    'ok', true,
    'order_id', p_order_id,
    'balance', platform_private.order_balance(p_tenant_id, p_order_id),
    'open', coalesce((
      select sum(m.open) from platform_private.order_charge_money(p_tenant_id, p_order_id) m
      where m.status <> 'void' and m.total > 0 and m.open > 0), 0),
    'credit', coalesce((
      select sum(-m.open) from platform_private.order_charge_money(p_tenant_id, p_order_id) m
      where m.status <> 'void' and m.total < 0 and m.open < 0), 0)
      + coalesce((
        select sum(m.free) from platform_private.payment_money(p_tenant_id, p_order_id) m
        where m.free > 0), 0),
    'paid', coalesce((
      select sum(m.amount - m.out_amount)
      from platform_private.payment_money(p_tenant_id, p_order_id) m), 0)
      - coalesce((
        select sum(p.amount) from platform.payments p
        where p.tenant_id = p_tenant_id and p.order_id = p_order_id
          and p.kind = 'credit_write_off' and p.refunds_payment_id is null
          and not exists (
            select 1 from platform.payments v
            where v.kind = 'reversal' and v.reverses_payment_id = p.id)), 0),
    'deposit_required',
      (platform_private.deposits_required(p_tenant_id, p_order_id) ->> 'required_total')::bigint,
    -- What is still to pay for the deposit (the deposit rule): asked, less
    -- the larger of what was covered once and what is in hand.
    'deposit_due',
      (platform_private.order_deposits(p_tenant_id, p_order_id) ->> 'due')::bigint,
    'deposit_held', coalesce((
      select sum(platform_private.deposit_left(d.id)) from platform.payments d
      where d.tenant_id = p_tenant_id and d.order_id = p_order_id and d.kind = 'deposit_in'), 0),
    'holds_open', coalesce((
      select sum(platform_private.deposit_left(d.id)) from platform.payments d
      where d.tenant_id = p_tenant_id and d.order_id = p_order_id and d.kind = 'deposit_hold'),
      0),
    'open_chargeback', exists (
      select 1 from platform.payments p
      where p.tenant_id = p_tenant_id and p.order_id = p_order_id and p.kind = 'chargeback'
        and not exists (
          select 1 from platform.payments v
          where v.kind = 'reversal' and v.reverses_payment_id = p.id)),
    'charges', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'charge_id', m.charge_id, 'kind', m.kind, 'status', m.status, 'total', m.total,
          'allocated', m.allocated,
          'open', case when m.status = 'void' then 0 else m.open end,
          'settled', m.status <> 'void' and m.open = 0,
          'due', m.due,
          'from_credit', coalesce((
            select sum(a.amount) from platform.payment_allocations a
            where a.charge_id = m.charge_id and a.reason in ('credit', 'transfer')), 0))
        order by m.due, m.created_at, m.kind_rank, m.charge_id)
      from platform_private.order_charge_money(p_tenant_id, p_order_id) m), '[]'::jsonb)
  );
$function$;

-- 3. record_deposit() writes what the entry covers ----------------------------------------------
-- As the credit card left it (guard above: no deposit by the bank's
-- terminal), with one change: a deposit_in and
-- a deposit_hold get deposit_covers, the smaller of the amount and what was
-- to pay for the deposit just before it, read under the order's row.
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
  -- The deposit rule: what this entry covers of what the order asks.
  v_covers bigint;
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

  -- The deposit rule: a deposit taken or held covers the smaller of its
  -- amount and what was to pay for the deposit just before it, read under
  -- the order's row. Written once; "Hold again" on a covered deposit covers
  -- 0, so nothing counts twice.
  if v_kind in ('deposit_in', 'deposit_hold') then
    v_covers := least(
      v_amount,
      (platform_private.order_deposits(p_tenant_id, v_order_id) ->> 'due')::bigint);
  end if;

  if v_after_hold then
    update platform.orders o set money_after_hold_at = clock_timestamp() where o.id = v_order_id;
  end if;

  insert into platform.payments (
    tenant_id, order_id, kind, method, amount, currency, deposit_source_id, provider,
    provider_ref, source, recorded_by, received_at, idempotency_key, receipt_ref, note,
    rate_groups, deposit_covers
  )
  values (
    p_tenant_id, v_order_id, v_kind, v_method, v_amount, v_currency, v_source_id,
    p_deposit ->> 'provider', p_deposit ->> 'provider_ref', v_source,
    case when p_staff then platform_private.app_uid() end, v_received,
    platform_private.json_uuid(p_deposit, 'idempotency_key', 'invalid_request'),
    p_deposit ->> 'receipt_ref', p_deposit ->> 'note', v_groups, v_covers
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

-- 4. swap_rental_unit() takes "deposit_more" ------------------------------------------------------
-- As the money fixes left it (guard above), with one change: the key
-- "deposit_more", a whole number that may be below 0 (a cheaper bike): the
-- new bike's deposit less the old one's, as the swap window showed it. It is
-- worked out again here, and another number is answered total_changed with
-- nothing written. It is added to what the rental asked (its deposit_asked, or its lines' deposits)
-- and the sum, never below 0, is written on the rental under the order's
-- row. Absent or null: the rental asks what it asked. The history's swap
-- event carries it.
create or replace function platform.swap_rental_unit(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_id uuid,
  p_request jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'work');
  v_key text;
  v_new_unit uuid;
  v_was_unit uuid;
  v_sent_at timestamptz;
  v_repair boolean;
  v_charge jsonb;
  v_line jsonb;
  v_option text;
  v_leftover text;
  v_rental record;
  v_old record;
  v_block record;
  v_unit record;
  v_period record;
  v_at timestamptz;
  v_now timestamptz;
  -- Issue 234 R-B: the time the app priced at (P).
  v_priced timestamptz;
  v_buffer interval;
  v_locked uuid[];
  v_status text;
  v_currency text;
  v_product uuid;
  v_new_res uuid;
  v_new_period tstzrange;
  v_end timestamptz;
  v_before uuid[];
  v_charge_id uuid;
  -- Issue 265: how many leading entries of "charges" are the pairs stored
  -- before the swap charge, and the two parts.
  v_pairs_first integer := 0;
  v_pairs jsonb;
  v_rest jsonb;
  v_closed uuid[];
  v_extras uuid[];
  v_periods integer := 0;
  v_total bigint;
  v_later uuid[];
  -- Issue 143: where the later months start, the rental and its extras, whether
  -- any later line of the rental is there, and the charges live before the
  -- writes.
  v_from timestamptz;
  v_own uuid[];
  v_has_later boolean := false;
  v_live uuid[];
  -- Issue 247: the rental's live later months (a period line of it from
  -- v_from on, still billed), and the rental's index on the order.
  v_months tstzrange[] := '{}';
  v_index integer;
  v_reason text;
  v_credit bigint;
  -- The credit line names the product the caller saw for the old bike, and
  -- a move_unit() has since taken the reservation to another (below).
  v_stale boolean := false;
  v_same boolean := false;
  -- "check_in" (the old bike) and "check_out" (the new one), check-out PR 3:
  -- null when the key is absent.
  v_in jsonb;
  v_out jsonb;
  v_row_unit uuid;
  v_busy text;
  v_current numeric;
  v_checks jsonb := '{}'::jsonb;
  -- The deposit rule: "deposit_more", the new bike's deposit less the old
  -- one's. Null when the key is absent. Then what the rental asks now, and
  -- the number this change has.
  v_deposit_more bigint;
  v_deposit_asks bigint;
  v_deposit_own bigint;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null or p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('unit_id', 'was_unit_id', 'at', 'repair', 'charge', 'charges', 'replace', 'same_price', 'priced_at',
        'pairs_first', 'check_in', 'check_out', 'deposit_more') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  -- The two readings, one object each, both of the one shape "check_in" has.
  if p_request ? 'check_in' then
    v_in := platform_private.check_request(p_request -> 'check_in', 'check_in') -> 0
      || jsonb_build_object('rental_id', p_rental_id);
  end if;
  if p_request ? 'check_out' then
    v_out := platform_private.check_request(p_request -> 'check_out', 'check_in') -> 0
      || jsonb_build_object('rental_id', p_rental_id);
  end if;
  -- Issue 265: "pairs_first", how many leading entries of "charges" are the
  -- same-priced months' pairs, stored before the swap charge. Absent or
  -- null: 0. Otherwise a JSON number that is a whole number from 0 to the
  -- length of "charges" (0 when "charges" is no array), read as text before
  -- it is cast; anything else is refused here, nothing written.
  if p_request ? 'pairs_first' and jsonb_typeof(p_request -> 'pairs_first') <> 'null' then
    if jsonb_typeof(p_request -> 'pairs_first') <> 'number'
      or (p_request ->> 'pairs_first') !~ '^[0-9]{1,6}$'
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_pairs_first := (p_request ->> 'pairs_first')::integer;
    if jsonb_typeof(p_request -> 'charges') is distinct from 'array' then
      if v_pairs_first > 0 then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    elsif v_pairs_first > jsonb_array_length(p_request -> 'charges') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  -- "deposit_more": absent, null, or a JSON whole number (below 0 for a
  -- cheaper bike).
  if p_request ? 'deposit_more' then
    if jsonb_typeof(p_request -> 'deposit_more') not in ('number', 'null') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_deposit_more := platform_private.json_int(p_request, 'deposit_more', 'invalid_request');
  end if;
  v_new_unit := platform_private.json_uuid(p_request, 'unit_id', 'invalid_request');
  v_was_unit := platform_private.json_uuid(p_request, 'was_unit_id', 'invalid_request');
  v_sent_at := platform_private.json_time(p_request, 'at', 'invalid_request');
  -- Issue 234 R-B: "priced_at", the time the app priced the change at
  -- (P), only beside the time recorded and equal to it: a change the app
  -- priced at P is recorded at P.
  if p_request ? 'priced_at' then
    v_priced := platform_private.json_time(p_request, 'priced_at', 'invalid_request');
    if v_priced is null or v_sent_at is null or v_priced <> v_sent_at then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  if p_request ? 'repair' and jsonb_typeof(p_request -> 'repair') not in ('boolean', 'null') then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_repair := coalesce((p_request ->> 'repair')::boolean, false);
  v_charge := p_request -> 'charge';
  -- A swap to a bike of the same price only changes the vehicle (Mark, 4
  -- Dec 2026, decision 3): "same_price": true, and no charge, no later
  -- periods, nothing replaced. Every charge stays exactly as it is. Whether
  -- the prices are the same is the caller's (the price-trust limit, §14).
  if p_request ? 'same_price' and p_request -> 'same_price' is distinct from 'true'::jsonb then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_same := p_request ? 'same_price';
  if v_new_unit is null or v_was_unit is null
    or (v_same and (p_request ? 'charge' or p_request ? 'charges' or p_request ? 'replace'))
    or (not v_same and jsonb_typeof(v_charge) is distinct from 'object')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_new_unit = v_was_unit then
    return jsonb_build_object('ok', false, 'reason', 'same_unit');
  end if;
  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
  if not v_same then
  -- The rental and its extras (issue 247): read before any lock, read again
  -- under the order's row. Their staff price changes in force, from every
  -- charge, are the rules the dry runs and the writes below all read
  -- (issue 247 item 2: a re-price beside a paid month has taken the change
  -- back on the paid charges and written it again on its difference).
  select coalesce(array_agg(n.id order by n.id), '{}') || p_rental_id into v_own
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.parent_rental_id = p_rental_id;
  perform platform_private.set_price_change_rules(
    p_tenant_id, p_order_id, v_own, null, '{}');
  perform platform_private.store_charges(
    p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_charge), null, 200, false,
    array['swap']);
  v_option := v_charge -> 'snapshot' -> 'rental_change' ->> 'option';
  v_leftover := v_charge -> 'snapshot' -> 'rental_change' ->> 'leftover';
  v_total := platform_private.json_int(v_charge, 'total', 'invalid_charge');
  -- What a cheaper bike leaves over (review of PR 102): "no charge" keeps it,
  -- so the charge is 0; a credit below 0 is kept as credit or refunded.
  if v_option is null
    or (v_option = 'manual' and length(btrim(coalesce(
      v_charge -> 'snapshot' -> 'rental_change' ->> 'manual_reason', ''))) not between 1 and 500)
    or (v_leftover = 'no_charge' and v_total <> 0)
    or (v_total < 0 and v_leftover is distinct from 'credit' and v_leftover is distinct from 'refund')
    or (v_leftover is not null and v_leftover not in ('credit', 'refund', 'no_charge'))
  then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;
  -- The later periods re-issued for the new bike (Mark, 1 Dec 2026): the
  -- list they replace in the shape replace_charges() takes; each new period
  -- charge due at its period's start. The charges themselves are checked by
  -- store_charges() with every lock held (below, beside the clock).
  perform platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', false);
  -- The later months' charges read as charges before anything reads into
  -- them (Fable review of PR 275): absent, null or an array of objects, and
  -- each period charge's lines an array of objects. Anything else is
  -- refused invalid_charge, nothing written; store_charges() checks the
  -- rest with every lock held. Each step is guarded by CASE, so nothing is
  -- extracted from a value of the wrong type, whatever order the planner
  -- takes; a line's period_start is read by json_time() below, which
  -- refuses one that is not a time invalid_charge.
  if (p_request ? 'charges'
      and jsonb_typeof(p_request -> 'charges') not in ('array', 'null'))
    or exists (
      select 1
      from jsonb_array_elements(case when jsonb_typeof(p_request -> 'charges') = 'array'
        then p_request -> 'charges' else '[]'::jsonb end) c
      where case
        when jsonb_typeof(c.value) <> 'object' then true
        when c.value ->> 'kind' is distinct from 'period' then false
        when jsonb_typeof(c.value -> 'lines') is distinct from 'array' then true
        else exists (
          select 1
          from jsonb_array_elements(case when jsonb_typeof(c.value -> 'lines') = 'array'
            then c.value -> 'lines' else '[]'::jsonb end) e
          where jsonb_typeof(e.value) <> 'object')
      end)
  then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_request -> 'charges', '[]'::jsonb)) c
    where c.value ->> 'kind' = 'period' and (
      platform_private.json_time(c.value, 'due_at', 'invalid_charge') is null
      or platform_private.json_time(c.value, 'due_at', 'invalid_charge') is distinct from (
        select min(platform_private.json_time(e.value, 'period_start', 'invalid_charge'))
        from jsonb_array_elements(c.value -> 'lines') e))
  ) then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;
  if not platform_private.rental_change_allowed(p_tenant_id, 'swap', v_option)
    or (v_leftover is not null
      and not platform_private.rental_change_allowed(p_tenant_id, 'leftover', v_leftover))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  -- A manual price is a price change (Mark, 3 Dec 2026, from the Fable
  -- review of PR 106; deposit follow-ups item 8): staff need
  -- staff_can_change_price, as staff_may() reads it (owners and managers
  -- always, as for every staff permission). The server has no role and may,
  -- as order_view()'s `may.change_price` says. Refused before any lock,
  -- nothing written. The shop's own options (remainder, prorated, no
  -- charge) are priced by @mango/core, not changed by hand: unaffected.
  if v_option = 'manual'
    and platform_private.app_role() is distinct from 'service_role'
    and not platform_private.staff_may(p_tenant_id, 'change_price')
  then
    return jsonb_build_object('ok', false, 'reason', 'price_change_not_allowed');
  end if;
  end if;

  -- 1. Unlocked: the rental, its one live reservation (out) and its block;
  -- the new bike.
  select n.id, n.status, n.product_type, n.ends_at, n.picked_up_at into v_rental
  from platform.rentals n
  where n.id = p_rental_id and n.tenant_id = p_tenant_id and n.order_id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  select r.id, r.state, r.product_id, r.location_id, r.ends_at, r.block_period, r.channel, r.mode
  into v_old
  from platform.reservations r
  where r.rental_id = p_rental_id and r.state in ('held', 'reserved', 'out')
  order by r.id
  limit 1;
  if v_rental.status <> 'booked' or v_rental.product_type <> 'vehicle' or v_old.id is null
    or v_old.state <> 'out'
    or (select count(*) from platform.reservations r
        where r.rental_id = p_rental_id and r.state in ('held', 'reserved', 'out')) <> 1
  then
    return jsonb_build_object('ok', false, 'reason', 'not_out');
  end if;
  select b.id, b.unit_id, b.period into v_block
  from platform.unit_blocks b where b.reservation_id = v_old.id;
  if v_block.unit_id is distinct from v_was_unit then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  v_now := clock_timestamp();
  v_at := coalesce(v_sent_at, v_now);
  if v_at > v_now then
    return jsonb_build_object('ok', false, 'reason', 'in_the_future');
  end if;
  -- Issue 234 R-B: a price worked out more than 30 minutes before now
  -- (the database's clock, every lock held) is not taken: stale_price,
  -- nothing written. The app checks the same by its own clock first.
  if v_priced is not null and v_now - v_priced > interval '30 minutes' then
    return jsonb_build_object('ok', false, 'reason', 'stale_price');
  end if;
  -- Overdue: return it first (§6.2). A swap time at or past the end is
  -- the same.
  if v_rental.ends_at <= v_now or v_at >= v_rental.ends_at then
    return jsonb_build_object('ok', false, 'reason', 'rental_overdue');
  end if;
  if v_at <= lower(v_block.period) or (v_rental.picked_up_at is not null and v_at <= v_rental.picked_up_at) then
    return jsonb_build_object('ok', false, 'reason', 'before_pickup');
  end if;
  select u.id, u.product_id, u.location_id into v_unit
  from platform.units u
  join platform.products p on p.id = u.product_id and p.type = 'vehicle'
  where u.id = v_new_unit and u.tenant_id = p_tenant_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'unit_not_found');
  end if;
  if v_unit.location_id <> v_old.location_id then
    return jsonb_build_object('ok', false, 'reason', 'wrong_location');
  end if;
  v_buffer := upper(v_old.block_period) - v_old.ends_at;
  v_new_period := tstzrange(v_at, v_old.ends_at + v_buffer, '[)');

  -- The billed period the swap falls in: the rental's period line whose
  -- period holds the swap time, on a charge that is not void, and not taken
  -- back by a later call's credit (issue 138: line_taken_back(), the rule
  -- the app's billedLines() applies; a re-price beside a paid charge leaves
  -- the paid charge's line open beside the line written in its place). The
  -- swap's new period line runs to its end; its credit line names the old
  -- bike.
  select l.id, l.period_end, l.product_id into v_period
  from platform.order_lines l
  join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
  where l.rental_id = p_rental_id and l.kind = 'period' and l.closed_at is null
    and l.period_start <= v_at and l.period_end > v_at
    and not platform_private.line_taken_back(l.id)
  order by l.period_start desc, l.id
  limit 1;
  if not v_same then
  for v_line in select e.value from jsonb_array_elements(v_charge -> 'lines') e loop
    if coalesce(platform_private.json_whole(v_line, 'rental', 'invalid_charge'), -1) <> 0
      or v_line ->> 'kind' not in ('period', 'credit')
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    if v_line ->> 'kind' = 'period' then
      v_periods := v_periods + 1;
      if platform_private.json_time(v_line, 'period_start', 'invalid_charge') is distinct from v_at
        or platform_private.json_time(v_line, 'period_end', 'invalid_charge')
          is distinct from coalesce(v_period.period_end, v_rental.ends_at)
      then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      if platform_private.json_uuid(v_line, 'product_id', 'invalid_charge') is distinct from v_unit.product_id
      then
        -- The new bike's period is priced for the product the caller read
        -- its unit on. A move_unit() of that unit that committed before
        -- this call read it has put it on another product (the other side
        -- of stage 6's race; deposit follow-ups item 5). Stale when the
        -- unit was on the named product at some moment since the charge
        -- was priced: an update of the unit audited since then (units_audit
        -- audits every unit update) whose before-image names that product.
        -- The unit is on another product now, so that update, or one after
        -- it, moved it off the named product inside the window, however
        -- many moves followed (M3: A to B to C, priced as A). (No "product
        -- changed" filter is needed: an update that left the product as it
        -- was is followed, inside the window, by the move off it.) A
        -- product the unit left before the window is the caller's mistake
        -- (M4), as is one it never held. The window starts two minutes
        -- before priced_at: a move that committed between the caller's read
        -- and its pricing is audited at its own transaction's start (now()),
        -- which may come a moment before priced_at; the app's clock and the
        -- database's agree well inside that. priced_at is the caller's: one
        -- sent far back only turns an invalid_charge into a try_again, with
        -- nothing written either way.
        if exists (
          select 1
          from platform.audit_events a
          where a.tenant_id = p_tenant_id and a.entity = 'units'
            and a.entity_id = v_new_unit::text and a.action = 'update'
            and a.at >= platform_private.json_time(v_charge, 'priced_at', 'invalid_charge')
              - interval '2 minutes'
            and (a.before ->> 'product_id')::uuid
              = platform_private.json_uuid(v_line, 'product_id', 'invalid_charge'))
        then
          v_stale := true;
        else
          raise exception 'invalid_charge' using errcode = '22023';
        end if;
      end if;
    elsif platform_private.json_uuid(v_line, 'product_id', 'invalid_charge') is distinct from v_old.product_id
    then
      -- The credit takes back part of the period it falls in, priced for
      -- the old bike as the caller read it: its live reservation's product.
      -- A move_unit() of the old bike that committed before this call read
      -- anything has taken the reservation to another product (stage 6's
      -- race, about 1 run in 3; deposit follow-ups item 5). The caller then
      -- names the product the credited period line was priced for, which
      -- the reservation no longer names: a stale view, answered try_again
      -- (nothing is locked or written yet), and priced again from what the
      -- order is now. Any other product is the caller's mistake.
      if platform_private.json_uuid(v_line, 'product_id', 'invalid_charge') = v_period.product_id
        and v_period.product_id is distinct from v_old.product_id
      then
        v_stale := true;
      else
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
    end if;
  end loop;
  if v_periods <> 1 then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;
  -- Every line checked first, so a charge wrong in some other way is still
  -- refused as one.
  if v_stale then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  end if;

  -- 2. Locks: the order's products and places with the new bike's, then
  -- both bikes.
  v_locked := platform_private.lock_order_stock(
    p_tenant_id, p_order_id, '{}', array[v_unit.product_id], array[v_unit.location_id]);
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  perform platform_private.lock_units(array[v_was_unit, v_new_unit]);

  -- 3. The order's row; settle a run-out hold (a booked order has none).
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());
  select o.status into v_status from platform.orders o where o.id = p_order_id;
  if v_status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_booked');
  end if;
  -- The change in force, read again under the order's row (review of PR
  -- 110, L1): a call that landed after the rules were read may have
  -- dropped or replaced it. Nothing is written yet.
  if not v_same and (
    platform_private.price_change_rules_moved(
      p_tenant_id, p_order_id, v_own, null, '{}')
    or v_own is distinct from (
      select coalesce(array_agg(n.id order by n.id), '{}') || p_rental_id
      from platform.rentals n
      where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.parent_rental_id = p_rental_id))
  then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;

  -- 4. Read again: everything chosen before the locks.
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) or (
    select count(*) from platform.reservations r
    where r.rental_id = p_rental_id and r.state in ('held', 'reserved', 'out')
  ) <> 1 or not exists (
    select 1 from platform.reservations r
    where r.id = v_old.id and r.state = 'out' and r.product_id = v_old.product_id
      and r.location_id = v_old.location_id and r.ends_at = v_old.ends_at
  ) or not exists (
    select 1 from platform.unit_blocks b
    where b.id = v_block.id and b.reservation_id = v_old.id and b.unit_id = v_block.unit_id
      and b.period = v_block.period
  ) or (select count(*) from platform.unit_blocks b where b.reservation_id = v_old.id) <> 1
    or (select n.ends_at from platform.rentals n where n.id = p_rental_id) <> v_rental.ends_at
    or (select n.status from platform.rentals n where n.id = p_rental_id) <> 'booked'
    -- Under the unit locks: both bikes are still the products and places
    -- read (a move_unit() needs the unit's lock).
    or not exists (
      select 1 from platform.units u
      where u.id = v_was_unit and u.product_id = v_old.product_id
        and u.location_id = v_old.location_id)
    or not exists (
      select 1 from platform.units u
      where u.id = v_new_unit and u.product_id = v_unit.product_id
        and u.location_id = v_unit.location_id)
    or (
      select l.id from platform.order_lines l
      join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
      where l.rental_id = p_rental_id and l.kind = 'period' and l.closed_at is null
        and l.period_start <= v_at and l.period_end > v_at
        and not platform_private.line_taken_back(l.id)
      order by l.period_start desc, l.id
      limit 1
    ) is distinct from v_period.id
  then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  -- The deposit rule: "deposit_more" is taken only when it is this change's
  -- own number, read under the order's row: where each bike has a deposit of
  -- its own ("Per vehicle"; its own, else the shop's amount), the new bike's
  -- less the old one's, and no more off than the rental asks; 0 under any
  -- other setting and under "No deposit". Another number: total_changed, as
  -- the app says of a figure that is not the one shown. Nothing is written
  -- yet.
  if v_deposit_more is not null then
    select case when o.deposit_mode = 'none' then 0 else coalesce(
        n.deposit_asked,
        (select sum(l.deposit)
         from platform.order_lines l
         join platform.order_charges c
           on c.id = l.charge_id and c.tenant_id = p_tenant_id and c.status <> 'void'
         where l.tenant_id = p_tenant_id and l.order_id = p_order_id and l.rental_id = n.id),
        0) end,
      case when o.deposit_mode <> 'none' and s.deposit_mode = 'per_product' then
        coalesce((select g.deposit from platform.product_pricing g
            where g.tenant_id = p_tenant_id and g.product_id = v_unit.product_id),
          s.deposit_amount, 0)
        - coalesce((select g.deposit from platform.product_pricing g
            where g.tenant_id = p_tenant_id and g.product_id = v_old.product_id),
          s.deposit_amount, 0)
      else 0 end
    into v_deposit_asks, v_deposit_own
    from platform.orders o
    join platform.rentals n on n.id = p_rental_id and n.order_id = o.id
    left join platform.pricing_settings s on s.tenant_id = p_tenant_id
    where o.id = p_order_id;
    v_deposit_own := greatest(v_deposit_own, -v_deposit_asks);
    if v_deposit_more <> v_deposit_own then
      return jsonb_build_object('ok', false, 'reason', 'total_changed');
    end if;
  end if;
  -- Overdue by now: the end has passed while the call waited.
  if v_rental.ends_at <= clock_timestamp() then
    return jsonb_build_object('ok', false, 'reason', 'rental_overdue');
  end if;
  if not v_same then
  -- A long rental's later months, not yet started, are re-issued for the
  -- new bike (Mark, 1 Dec 2026), by line, not by charge (issue 143; Mark,
  -- 15 Dec 2026, approach C). "replace" keeps its meaning for every edit:
  -- a charge there with no money is voided, one with money stays with a
  -- difference beside it. The call names, each as the caller saw it, every
  -- charge that is not void and holds a line of this rental (any kind,
  -- closed or not, taken back or not) starting at or after the end of the
  -- period the swap falls in: one with money; one with no money only when
  -- every line it has is a later line of the rental or its extras (it bills
  -- nothing else, so voiding it drops nothing else). A charge with no money
  -- that also bills the current month, another vehicle or another rental's
  -- extras (a re-price's merged difference) stays out of it and keeps its
  -- lines; the new charges ("charges") take back each later month's lines
  -- of the rental on every charge that stays and bill the new bike's
  -- (laterMonthsOf() in @mango/booking). Checked under the order's row:
  -- charges_changed when the order's charges are not what the caller priced
  -- from; and, once written, that each later month bills the new lines and
  -- nothing else (below).
  v_from := coalesce(v_period.period_end, v_rental.ends_at);
  -- The live later months (issue 247): the rental's period lines from v_from
  -- on that are still billed (open, on a charge that is not void, not taken
  -- back), the months the app reads from billedLines(). A later line of the
  -- rental or its extras in none of them is dead (dates shortened or moved
  -- earlier before pickup): left as it is, and it must come to 0 (below).
  select coalesce(array_agg(tstzrange(l.period_start, l.period_end, '[)') order by l.period_start, l.id), '{}')
  into v_months
  from platform.order_lines l
  join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
  where c.tenant_id = p_tenant_id and c.order_id = p_order_id
    and l.rental_id = p_rental_id and l.kind = 'period' and l.closed_at is null
    and l.period_start >= v_from
    and not platform_private.line_taken_back(l.id);
  v_has_later := cardinality(v_months) > 0;
  -- The set, by the lines of the rental and its extras in a live month:
  -- a charge with money; or with no money when every line it has is one.
  select coalesce(array_agg(distinct c.id order by c.id), '{}') into v_later
  from platform.order_charges c
  join platform.order_lines l on l.charge_id = c.id
  where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status <> 'void'
    and l.rental_id = any (v_own) and l.period_start <@ any (v_months)
    and (
      coalesce((
        select sum(a.amount) from platform.payment_allocations a where a.charge_id = c.id
      ), 0) <> 0
      or not exists (
        select 1 from platform.order_lines x
        where x.charge_id = c.id
          and not coalesce(x.rental_id = any (v_own) and x.period_start <@ any (v_months), false)
      )
    );
  if v_later is distinct from (
    select coalesce(array_agg(distinct (e.value ->> 'charge_id')::uuid order by (e.value ->> 'charge_id')::uuid), '{}')
    from jsonb_array_elements(coalesce(p_request -> 'replace', '[]'::jsonb)) e
  ) then
    return jsonb_build_object('ok', false, 'reason', 'charges_changed');
  end if;
  -- New charges come exactly when there are later lines to re-issue.
  if v_has_later
    and jsonb_array_length(coalesce(p_request -> 'charges', '[]'::jsonb)) = 0
  then
    return jsonb_build_object('ok', false, 'reason', 'later_periods_needed');
  end if;
  -- Nothing to re-issue, nothing to charge: "charges" come only with the
  -- later periods they replace (re-check of PR 102).
  if not v_has_later
    and jsonb_array_length(coalesce(p_request -> 'charges', '[]'::jsonb)) > 0
  then
    return jsonb_build_object('ok', false, 'reason', 'no_later_periods');
  end if;
  -- Every live month is billed for the new bike: a period line of the
  -- rental starting at its start (issue 247 item 3). Since issue 265 a month
  -- that prices the same sends one too, the new bike's period charge beside
  -- a difference taking back the old lines; a request that sends none for a
  -- month is answered later_periods_needed, nothing written. A line that
  -- does not read as a time or a whole number is refused invalid_charge
  -- here.
  v_index := array_position(platform_private.order_rental_ids(p_tenant_id, p_order_id), p_rental_id) - 1;
  if exists (
    select 1 from unnest(v_months) m(r)
    where not exists (
      select 1
      from jsonb_array_elements(coalesce(p_request -> 'charges', '[]'::jsonb)) c,
        jsonb_array_elements(c.value -> 'lines') e
      where e.value ->> 'kind' = 'period'
        and platform_private.json_whole(e.value, 'rental', 'invalid_charge') = v_index
        and platform_private.json_time(e.value, 'period_start', 'invalid_charge') = lower(m.r))
  ) then
    return jsonb_build_object('ok', false, 'reason', 'later_periods_needed');
  end if;
  -- p_partial: the set was checked above; a difference that also bills
  -- something else is left out of it on purpose.
  v_reason := platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', true,
    p_partial => true);
  if v_reason is not null then
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;

  end if;

  -- The unit rows, one pass in id order, each once: the old bike's for no
  -- key update without waiting when it goes into repair (§4.3; unit_busy),
  -- and so either bike's when it gets a reading (check-out PR 3;
  -- try_again); else key share.
  begin
    for v_row_unit in select u from unnest(array[v_was_unit, v_new_unit]) u order by u loop
      v_busy := 'unit_busy';
      if v_repair and v_row_unit = v_was_unit then
        perform 1 from platform.units u where u.id = v_row_unit for no key update nowait;
      elsif (case when v_row_unit = v_was_unit then v_in else v_out end) ? 'odometer_km' then
        v_busy := 'try_again';
        perform 1 from platform.units u where u.id = v_row_unit for no key update nowait;
      else
        perform 1 from platform.units u where u.id = v_row_unit for key share;
      end if;
    end loop;
  exception
    when lock_not_available then
      return jsonb_build_object('ok', false, 'reason', v_busy);
  end;
  -- The product rows, in id order, all at once at the strength each needs:
  -- the old one `for no key update` when its bike goes into repair (the
  -- counts trigger takes it so), else `for share`, as a booking does.
  for v_product in
    select distinct x.id from unnest(array[v_old.product_id, v_unit.product_id]) x(id) order by x.id
  loop
    if v_repair and v_product = v_old.product_id then
      perform 1 from platform.products p where p.id = v_product for no key update;
    else
      perform 1 from platform.products p where p.id = v_product for share;
    end if;
  end loop;

  -- Under those rows: the new bike in the fleet and active, free for its
  -- time (a hold that has run out aside), and not on the order at a time
  -- that overlaps or touches its new one.
  if not exists (select 1 from platform.units u where u.id = v_new_unit and u.status = 'active') then
    return jsonb_build_object('ok', false, 'reason', 'unit_not_active');
  end if;
  if platform_private.unit_on_order(
    p_order_id, v_new_unit, tstzrange(v_at, v_old.ends_at, '[]'), array[v_old.id])
  then
    return jsonb_build_object('ok', false, 'reason', 'unit_twice');
  end if;
  if not platform_private.unit_free_except(v_new_unit, v_new_period, '{}') then
    return jsonb_build_object('ok', false, 'reason', 'unit_taken');
  end if;

  -- The readings (check-out PR 3), after every refusal of the swap's own:
  -- the shop's distance unit changed under an open page; then a reading
  -- below its vehicle's, asked by the writer's own rule, the old bike's
  -- first. "check" says which of the two.
  if exists (
    select 1 from platform.tenants t
    where t.id = p_tenant_id
      and (v_in ->> 'odometer_unit' <> t.distance_unit
        or v_out ->> 'odometer_unit' <> t.distance_unit))
  then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  v_current := platform_private.lower_reading(v_was_unit, v_in, v_at);
  if v_current is not null then
    return jsonb_build_object(
      'ok', false, 'reason', 'lower_reading', 'check', 'check_in', 'rental_id', p_rental_id,
      'unit_id', v_was_unit, 'current', v_current);
  end if;
  v_current := platform_private.lower_reading(v_new_unit, v_out, v_at);
  if v_current is not null then
    return jsonb_build_object(
      'ok', false, 'reason', 'lower_reading', 'check', 'check_out', 'rental_id', p_rental_id,
      'unit_id', v_new_unit, 'current', v_current);
  end if;

  -- 5. Write: the rental, the reservations, the blocks, the old bike, then
  -- the charge and the closed period.
  begin
    perform 1 from platform.rentals n where n.id = p_rental_id for no key update;
    -- The deposit rule: what the rental asked plus the difference the window
    -- showed (both checked above, under the order's row). From now on the
    -- number is on the rental, so a later re-price leaves it alone.
    if v_deposit_more <> 0 then
      update platform.rentals n
      set deposit_asked = v_deposit_asks + v_deposit_more
      where n.id = p_rental_id;
    end if;
    select coalesce(array_agg(r.id order by r.id), '{}') into v_extras
    from platform.reservations r
    where r.parent_id = v_old.id and r.state in ('held', 'reserved', 'out');
    perform 1 from platform.reservations r
    where r.id = v_old.id or r.id = any (v_extras)
    order by r.id
    for update;
    -- Issue 253 (f): the clock read again with every lock held, nothing
    -- written yet. A call that waited for its locks may have passed the 30
    -- minutes since P, or the rental's end, meanwhile (the checks before the
    -- locks keep the refusals' order; these are the ones that hold).
    v_now := clock_timestamp();
    if v_priced is not null and v_now - v_priced > interval '30 minutes' then
      return jsonb_build_object('ok', false, 'reason', 'stale_price');
    end if;
    if v_rental.ends_at <= v_now then
      return jsonb_build_object('ok', false, 'reason', 'rental_overdue');
    end if;
    -- The later months' charges checked, nothing written, with every lock
    -- held (issue 247; the writers of order_charges take the order's row
    -- first). Under the rules set before the locks and read again under the
    -- order's row, which the writes read too: the swap charge re-prices the
    -- rental's current period, and its change (on its charges that are not
    -- void) is carried onto the new bike's period line, the same percentage
    -- off (Mark, 4 Dec 2026, decision 4); an extra's own change onto its
    -- lines. invalid_charge is raised; a refusal it raises as P0001 (say
    -- price_change_not_allowed) is answered by the handler below. Either
    -- way nothing is written.
    if not v_same then
      perform platform_private.store_charges(
        p_tenant_id, p_order_id, v_currency, p_request -> 'charges',
        platform_private.order_rental_ids(p_tenant_id, p_order_id), 200, false,
        array['period', 'difference']);
    end if;
    perform platform_private.expire_holds(
      p_tenant_id, array[v_unit.product_id], array[v_unit.location_id], now());

    v_end := platform_private.block_end_at(v_block.id, v_at, v_buffer);
    if upper_inf(v_block.period) or v_end <> upper(v_block.period) then
      update platform.unit_blocks b set period = tstzrange(lower(b.period), v_end, '[)')
      where b.id = v_block.id;
    end if;
    update platform.reservations r set state = 'returned', swapped_at = v_at
    where r.id = v_old.id;

    insert into platform.reservations (
      tenant_id, booking_id, rental_id, product_id, product_type, location_id, starts_at, ends_at,
      block_period, quantity, shortage, channel, mode, state, created_by
    )
    values (
      p_tenant_id, p_order_id, p_rental_id, v_unit.product_id, 'vehicle', v_old.location_id, v_at,
      v_old.ends_at, v_new_period, 1, 0, v_old.channel, v_old.mode, 'out',
      platform_private.app_uid()
    )
    returning id into v_new_res;
    update platform.reservations r set parent_id = v_new_res where r.id = any (v_extras);
    insert into platform.unit_blocks (tenant_id, unit_id, kind, period, reservation_id)
    values (p_tenant_id, v_new_unit, 'allocation', v_new_period, v_new_res);

    if v_repair then
      update platform.units u set status = 'maintenance'
      where u.id = v_was_unit and u.status = 'active';
    end if;

    -- What each vehicle showed (check-out PR 3): the old one coming back,
    -- the new one going out.
    v_in := platform_private.write_checks(
      p_tenant_id, p_order_id, array[v_old.id],
      case when v_in is not null then jsonb_build_array(v_in) end, 'in', 'swap', v_at);
    v_out := platform_private.write_checks(
      p_tenant_id, p_order_id, array[v_new_res],
      case when v_out is not null then jsonb_build_array(v_out) end, 'out', 'swap', v_at);
    if p_request ? 'check_in' then
      v_checks := v_checks || jsonb_build_object('check_in', v_in);
    end if;
    if p_request ? 'check_out' then
      v_checks := v_checks || jsonb_build_object('check_out', v_out);
    end if;

    if not v_same then
    -- The later periods with no money go first (re-check of PR 102): a
    -- charge's credit is applied as soon as it is stored, oldest due first,
    -- and must never land on a charge about to be replaced. Checked
    -- again as it writes; any refusal is raised, so the whole swap is undone.
    -- The charges live before any write (issue 143): what each later month
    -- billed, against which the new lines are checked below.
    select coalesce(array_agg(c.id), '{}') into v_live
    from platform.order_charges c
    where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status <> 'void';
    v_reason := platform_private.replace_charges(
      p_tenant_id, p_order_id, p_request -> 'replace', true, true, p_partial => true);
    if v_reason is not null then
      raise exception '%', v_reason using errcode = 'P0001';
    end if;
    -- The later months, in two parts (issue 265): the same-priced months'
    -- pairs ("pairs_first" of them, first in "charges") before the swap
    -- charge, every other charge after it. A pair's take-back is a credit,
    -- applied as it is stored to the oldest open charge: stored after the
    -- swap charge, it paid the swap charge (due at once) and left the
    -- month's period charge owed at the month's start; stored first, it
    -- pays its own month. Every other charge is stored after the swap
    -- charge, as before, so a cheaper month's credit pays the swap charge.
    -- With no pairs, "charges" is stored whole after the swap charge, as
    -- before.
    if v_pairs_first > 0 then
      select coalesce(jsonb_agg(c.value order by c.i), '[]'::jsonb) into v_pairs
      from jsonb_array_elements(p_request -> 'charges') with ordinality c(value, i)
      where c.i <= v_pairs_first;
      select coalesce(jsonb_agg(c.value order by c.i), '[]'::jsonb) into v_rest
      from jsonb_array_elements(p_request -> 'charges') with ordinality c(value, i)
      where c.i > v_pairs_first;
      perform platform_private.store_charges(
        p_tenant_id, p_order_id, v_currency, v_pairs,
        platform_private.order_rental_ids(p_tenant_id, p_order_id),
        cardinality(platform_private.order_rental_ids(p_tenant_id, p_order_id)), true,
        array['period', 'difference']);
    else
      v_rest := p_request -> 'charges';
    end if;
    -- The swap charge: the one charge new since v_before, looked up before
    -- the rest are stored.
    select coalesce(array_agg(c.id), '{}') into v_before
    from platform.order_charges c where c.tenant_id = p_tenant_id and c.order_id = p_order_id;
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_charge), array[p_rental_id], 1, true,
      array['swap']);
    select c.id into v_charge_id
    from platform.order_charges c
    where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.id <> all (v_before);
    update platform.order_lines l set closed_at = v_at
    where l.id = v_period.id
    returning array[l.id] into v_closed;
    -- The rest of the later months: the new bike's charges (and the
    -- differences beside what stays) stored after the swap charge, as
    -- before; the old bike's later lines on the charges that stay are closed
    -- at the swap (issue 143: a later line only, on any charge live before
    -- the call, so a line of an earlier month is left as it was).
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, v_rest,
      platform_private.order_rental_ids(p_tenant_id, p_order_id),
      cardinality(platform_private.order_rental_ids(p_tenant_id, p_order_id)), true,
      array['period', 'difference']);
    update platform.order_lines l set closed_at = v_at
    from platform.order_charges c
    where c.id = l.charge_id and c.status <> 'void' and c.id = any (v_live)
      and l.rental_id = p_rental_id and l.kind = 'period' and l.closed_at is null
      and l.period_start <@ any (v_months);
    -- Nothing billed twice, nothing dropped (issue 143; issue 247): every
    -- live later month has a new period line of the rental from this call;
    -- and for the rental and each of its extras, at each period start from
    -- v_from on, the lines on charges that are not void, less the lines this
    -- call bills (its new charges' period and extra lines), come to 0: each
    -- old line taken back exactly, and a dead month left at 0. Otherwise the
    -- caller priced from other charges (an app that leaves an extra's line
    -- out, say), and the whole swap is undone.
    if exists (
      select 1 from unnest(v_months) m(r)
      where not exists (
        select 1
        from platform.order_lines n
        join platform.order_charges d on d.id = n.charge_id and d.status <> 'void'
        where d.tenant_id = p_tenant_id and d.order_id = p_order_id and d.id <> all (v_live)
          and n.rental_id = p_rental_id and n.kind = 'period'
          and n.period_start = lower(m.r))
    ) or exists (
      select 1
      from platform.order_lines l
      join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id
        and l.rental_id = any (v_own) and l.period_start >= v_from
        and not (c.id <> all (v_live) and l.kind in ('period', 'extra'))
      group by l.rental_id, l.period_start
      having sum(l.amount) <> 0
    ) then
      raise exception 'charges_changed' using errcode = 'P0001';
    end if;

    end if;

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'swap', null,
      jsonb_build_object(
        'rental_id', p_rental_id, 'at', v_at, 'from_unit_id', v_was_unit, 'to_unit_id', v_new_unit,
        'from_reservation_id', v_old.id, 'to_reservation_id', v_new_res, 'repair', v_repair,
        'option', v_option, 'leftover', v_leftover, 'charge_id', v_charge_id,
        'total', (v_charge ->> 'total'), 'closed_line_ids', to_jsonb(coalesce(v_closed, '{}')),
        'same_price', v_same) || v_checks
        || case when v_deposit_more is not null
          then jsonb_build_object('deposit_more', v_deposit_more) else '{}'::jsonb end);
  exception
    when exclusion_violation then
      return jsonb_build_object('ok', false, 'reason', 'unit_taken');
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id),
    'rental_id', p_rental_id, 'reservation_id', v_new_res, 'unit_id', v_new_unit,
    'charge_id', v_charge_id, 'at', v_at,
    'clipped', v_end < v_at + v_buffer,
    'later_charge_ids', to_jsonb(v_later),
    -- As return_early() answers it: what is left to refund when the shop's
    -- choice was refund (review of PR 102).
    'refund_due', case when v_leftover = 'refund'
      then least(
        ((platform_private.order_money_core(p_tenant_id, p_order_id)) ->> 'credit')::bigint,
        greatest(-v_total, 0))
      else 0 end);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- 5. The pencil -----------------------------------------------------------------------------------
-- platform.set_order_deposit(p_tenant_id, p_order_id, p_request)
--   p_request  { "mode": "bikes" | "own" | "none",
--                "amounts": [{ "rental_id", "amount" }],   own: needed;
--                                                           bikes: optional;
--                                                           none: never
--                "key": uuid }                              optional
--   bikes  "As set for the bikes". With amounts: each bike's own deposit as
--          it is today, written on its rental. Without (a fixed amount per
--          order, a percentage): every rental asks what its lines say again.
--   own    "Own amount", for the bikes on the order now, shared as the
--          window showed it: each amount is written on its rental; an extra
--          on the order asks 0. A bike added later brings its own deposit.
--          Only where the order asks no deposit of its own (per vehicle):
--          not_per_vehicle otherwise.
--   none   "No deposit": nothing is asked on this order, also for bikes
--          added later. The rentals keep their numbers for the day the
--          pencil is used again.
-- "amounts" names exactly the vehicles on the order that are neither
-- canceled nor back: otherwise order_changed, nothing written (the window
-- reads the order again).
-- Who: whoever works on orders and may change a price (owners and managers
-- always; staff with staff_can_change_price). Members only: History names
-- the person.
-- "key": the same key sent again answers the first call's result
-- (repeat: true) and writes nothing; with another choice it is key_reused.
-- Answers { ok, mode, asked, due } or { ok: false, reason }: not_allowed,
-- not_found, price_change_not_allowed, order_archived, order_canceled,
-- order_changed, not_per_vehicle, try_again.
create function platform.set_order_deposit(p_tenant_id uuid, p_order_id uuid, p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'work');
  v_key text;
  v_mode text;
  v_request_key uuid;
  v_item jsonb;
  v_ids uuid[] := '{}';
  v_amounts bigint[] := '{}';
  v_id uuid;
  v_has_amounts boolean;
  v_status text;
  v_was text;
  v_seen jsonb;
  v_live uuid[];
  v_before jsonb;
  v_now jsonb;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if not platform_private.staff_may(p_tenant_id, 'change_price') then
    return jsonb_build_object('ok', false, 'reason', 'price_change_not_allowed');
  end if;
  if p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('mode', 'amounts', 'key') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_mode := p_request ->> 'mode';
  v_request_key := platform_private.json_uuid(p_request, 'key', 'invalid_request');
  v_has_amounts := p_request ? 'amounts' and jsonb_typeof(p_request -> 'amounts') <> 'null';
  if jsonb_typeof(p_request -> 'mode') is distinct from 'string'
    or v_mode not in ('bikes', 'own', 'none')
    or (v_mode = 'none' and p_request ? 'amounts')
    or (v_mode = 'own' and not v_has_amounts)
    or (v_has_amounts and (
      jsonb_typeof(p_request -> 'amounts') <> 'array'
      or jsonb_array_length(p_request -> 'amounts') not between 1 and 200))
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_has_amounts then
    for v_item in select e.value from jsonb_array_elements(p_request -> 'amounts') e loop
      if jsonb_typeof(v_item) <> 'object'
        or (select count(*) from jsonb_object_keys(v_item)) <> 2
        or jsonb_typeof(v_item -> 'amount') is distinct from 'number'
        or (v_item ->> 'amount') !~ '^[0-9]{1,15}$'
      then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      v_id := platform_private.json_uuid(v_item, 'rental_id', 'invalid_request');
      if v_id is null or v_id = any (v_ids) then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      v_ids := v_ids || v_id;
      v_amounts := v_amounts || (v_item ->> 'amount')::bigint;
    end loop;
  end if;

  select o.status, o.deposit_mode into v_status, v_was
  from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- A lost answer sent again: the first call's event carries the key.
  if v_request_key is not null then
    select a.after into v_seen
    from platform.audit_events a
    where a.tenant_id = p_tenant_id and a.entity = 'bookings'
      and a.entity_id = p_order_id::text and a.action = 'set_deposit'
      and a.after ->> 'key' = v_request_key::text
    limit 1;
    if found then
      if v_seen ->> 'mode' is distinct from v_mode
        or v_seen -> 'amounts' is distinct from
          (case when v_has_amounts then p_request -> 'amounts' end)
      then
        raise exception 'key_reused' using errcode = '22023';
      end if;
      v_now := platform_private.order_deposits(p_tenant_id, p_order_id);
      return jsonb_build_object(
        'ok', true, 'repeat', true, 'mode', v_now -> 'mode',
        'asked', v_now -> 'required_total', 'due', v_now -> 'due');
    end if;
  end if;

  if v_status = 'archived' then
    return jsonb_build_object('ok', false, 'reason', 'order_archived');
  end if;
  if v_status = 'canceled' then
    return jsonb_build_object('ok', false, 'reason', 'order_canceled');
  end if;

  -- The bikes on the order now, read under its row.
  select coalesce(array_agg(n.id order by n.id), '{}') into v_live
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id
    and n.status <> 'canceled' and n.returned_at is null and n.product_type = 'vehicle';
  if v_has_amounts
    and v_live is distinct from (select coalesce(array_agg(i order by i), '{}') from unnest(v_ids) i)
  then
    return jsonb_build_object('ok', false, 'reason', 'order_changed');
  end if;

  v_now := platform_private.deposits_required(p_tenant_id, p_order_id);
  v_before := jsonb_build_object('mode', v_was, 'amount', v_now -> 'required_total');

  begin
    update platform.orders o set deposit_mode = v_mode
    where o.id = p_order_id and o.deposit_mode <> v_mode;
    if v_mode = 'own'
      and (platform_private.deposits_required(p_tenant_id, p_order_id) ->> 'order_required')::bigint > 0
    then
      -- A fixed amount per order, or a percentage: "As set" and "No deposit"
      -- only. Raised, so the mode goes back.
      raise exception 'not_per_vehicle' using errcode = 'P0001';
    end if;
    if v_has_amounts then
      update platform.rentals n set deposit_asked = x.amount
      from unnest(v_ids, v_amounts) x(id, amount)
      where n.id = x.id and n.tenant_id = p_tenant_id and n.order_id = p_order_id;
    end if;
    if v_mode = 'own' then
      -- What is on the order beside the bikes: nothing under an own amount
      -- (the amount typed is the amount asked).
      update platform.rentals n set deposit_asked = 0
      where n.tenant_id = p_tenant_id and n.order_id = p_order_id
        and n.status <> 'canceled' and n.returned_at is null
        and n.id <> all (v_ids) and n.deposit_asked is distinct from 0;
    elsif v_was = 'own' then
      -- An own amount that is left goes: its lines' again, where no amount
      -- is named. Only then: a number a bike change wrote stays, under "As
      -- set for the bikes" and under "No deposit" and back.
      update platform.rentals n set deposit_asked = null
      where n.tenant_id = p_tenant_id and n.order_id = p_order_id
        and n.status <> 'canceled' and n.returned_at is null
        and n.id <> all (v_ids) and n.deposit_asked is not null;
    end if;

    v_now := platform_private.order_deposits(p_tenant_id, p_order_id);
    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'set_deposit', v_before,
      jsonb_strip_nulls(jsonb_build_object(
        'mode', v_mode, 'amount', v_now -> 'required_total',
        'amounts', case when v_has_amounts then p_request -> 'amounts' end,
        'key', v_request_key)));
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return jsonb_build_object(
    'ok', true, 'mode', v_mode, 'asked', v_now -> 'required_total', 'due', v_now -> 'due');
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.set_order_deposit(uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
-- Members' only: History names the person who set the deposit.
grant execute on function platform.set_order_deposit(uuid, uuid, jsonb) to authenticated;

-- 6. History: the pencil's line -------------------------------------------------------------------
-- order_history(): as the staff charges left it (guard above), with the
-- event "set_deposit": its detail carries deposit_mode and amount (what the
-- order asks after it).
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
          'amount', case when a.action in ('change_late_charge', 'add_staff_charge', 'void_staff_charge', 'set_deposit')
            then a.after -> 'amount' end,
          -- The deposit's pencil (the deposit rule): which choice, and above
          -- in "amount" what the order asks after it.
          'deposit_mode', case when a.action = 'set_deposit' then a.after ->> 'mode' end,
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
          'add_staff_charge', 'void_staff_charge', 'set_deposit',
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

-- 7. The numbers the payment window showed -------------------------------------------------------
-- take_order_money(): as 20270101003690 left it (guard above), with "shown"
-- in p_request: { "rental_open", "deposit_due" }, what the window showed as
-- still to pay. The first is what record_payment() calls "open" (the
-- balance, never below 0), the second order_deposits()'s "due". One more
-- answer, about the whole request and so without a "part":
--   { ok: false, reason: 'figures_changed', rental_open, deposit_due }
-- with both numbers as they are now and NOTHING stored. The order: a request
-- sent again is answered first (its keys), then the numbers, then the cores.
create or replace function platform.take_order_money(p_tenant_id uuid, p_request jsonb)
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
  -- The two numbers the window showed, and what they are now.
  v_shown jsonb;
  v_shown_open bigint;
  v_shown_due bigint;
  v_open bigint;
  v_due bigint;
begin
  if v_caller is null then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;

  -- The request as a whole. What the two parts share is checked by the
  -- cores' own checks; here only that nothing else is in it, so that no part
  -- and no caller can name a kind, an order or a provider of its own.
  if p_request is null or jsonb_typeof(p_request) <> 'object'
    or p_request - array['order_id', 'method', 'received_at', 'note', 'source',
      'rental', 'deposit', 'shown'] <> '{}'::jsonb
    or jsonb_typeof(p_request -> 'method') is distinct from 'string'
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_order_id := platform_private.json_uuid(p_request, 'order_id', 'invalid_request');
  v_shared := p_request - array['rental', 'deposit', 'shown'];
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

  -- What the window showed: both numbers, whole and not below 0, also when
  -- one part alone is paid. Staff always send them; the server may leave
  -- them out.
  v_shown := nullif(p_request -> 'shown', 'null'::jsonb);
  if v_shown is null then
    if v_caller = 'staff' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  else
    if jsonb_typeof(v_shown) <> 'object'
      or v_shown - array['rental_open', 'deposit_due'] <> '{}'::jsonb
      or jsonb_typeof(v_shown -> 'rental_open') is distinct from 'number'
      or jsonb_typeof(v_shown -> 'deposit_due') is distinct from 'number'
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_shown_open := platform_private.json_whole(v_shown, 'rental_open', 'invalid_request');
    v_shown_due := platform_private.json_whole(v_shown, 'deposit_due', 'invalid_request');
    if v_shown_open < 0 or v_shown_due < 0 then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;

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

    -- IS IT STILL WHAT THE WINDOW SHOWED? Somebody else may have taken this
    -- money meanwhile, on another tablet: a deposit has no upper limit, and
    -- a later month would take a payment made twice. Under the row, and only
    -- for a first call: a request sent again was answered by its keys. The
    -- same two numbers as record_payment()'s "open" and the order page's
    -- deposit; what is typed may be more or less than them.
    if v_shown is not null and v_known = 0 then
      v_open := greatest(platform_private.order_balance(p_tenant_id, v_order_id), 0);
      v_due := (platform_private.order_deposits(p_tenant_id, v_order_id) ->> 'due')::bigint;
      if v_open is distinct from v_shown_open or v_due is distinct from v_shown_due then
        return jsonb_build_object(
          'ok', false, 'reason', 'figures_changed', 'rental_open', v_open, 'deposit_due', v_due);
      end if;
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

-- 8. The end check --------------------------------------------------------------------------------
do $check$
begin
  -- The re-created functions: their bodies alone changed.
  if (
    select count(*) from pg_proc p
    join deposit_rule_before b on b.oid = p.oid
    where p.prosecdef = b.prosecdef and p.provolatile = b.provolatile
      and p.proowner = b.proowner and p.proacl::text is not distinct from b.acl
      and coalesce(array(select unnest(p.proconfig) order by 1), '{}')
        = coalesce(array(select unnest(b.proconfig) order by 1), '{}')
  ) <> 7 then
    raise exception 'deposit-rule: a re-created function is not what it was apart from its body';
  end if;
  if not exists (
    select 1 from pg_proc p
    where p.oid = to_regprocedure('platform.set_order_deposit(uuid,uuid,jsonb)')
      and p.prosecdef and p.provolatile = 'v'
      and array(select unnest(p.proconfig) order by 1) = array['lock_timeout=6s', 'search_path=""']
      and array(select a.grantee::regrole::text from aclexplode(p.proacl) a
        where a.grantee <> p.proowner) = array['authenticated'])
  then
    raise exception 'deposit-rule: set_order_deposit() is not a volatile definer, pinned, 6 seconds, the members'' alone';
  end if;
  if exists (
    select 1 from platform.payments p
    where p.kind in ('deposit_in', 'deposit_hold') and p.deposit_covers is null)
  then
    raise exception 'deposit-rule: a deposit entry has no deposit_covers';
  end if;
end;
$check$;
