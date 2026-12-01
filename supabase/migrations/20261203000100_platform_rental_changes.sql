-- Phase 3, stage 6: rental changes and long rentals (docs/phase-3-plan.md
-- §6.1 to §6.4, §8 row 6, §9.2 ⚑ 1, docs/products-redesign.md §9.19, and the
-- §14 items given to stage 6).
--
-- Builds on 20261202000100_platform_order_edits. No earlier migration is
-- touched.
--
--  1. The functions replaced here are as stage 5 left them (guard).
--  2. Columns: the swap and early-return settings on pricing_settings
--     (§3.7, products-redesign §9.19; their writer comes with migration 9's
--     order settings, as late_return_grace_minutes); reservations.swapped_at
--     (a reservation a swap closed: never reverted with the rental's return,
--     §14); rentals.late_charged (what a return's late charges come to once
--     edit_return_time has moved money).
--  3. A written-off credit is kept by the shop when the order is cancelled
--     (Mark, 1 Dec 2026): the whole-order void moves each write-off of a
--     credit charge onto the payments whose money it kept, so the credit,
--     the refunds and "paid" all see it. order_balance, order_money_core,
--     order_charges_guard, settle_order_hold and cancel_reservation are
--     re-created around one helper, void_order_charges().
--  4. store_charges re-created: 'swap' and 'early_return' charges may be
--     below 0 (a credit charge) and carry 'credit' lines, so a charge's lines
--     add up to its total with the unused part inside it (re-check of PR 79).
--  5. extend_rental(): the same units, lengthened in place, with one
--     extension charge per month period of the added time (decision 17).
--  6. swap_rental_unit(): a rental that is out and not overdue moves to
--     another bike in one step; the old bike optionally into repair.
--  7. return_early(): a return before the booked end, crediting the unused
--     part (⚑ 1's rule, decided here for early returns too).
--  8. edit_return_time(): the recorded return time corrected, with its late
--     charge, never moving a paid one (§6.3).
--  9. revert_return re-created: leaves a swapped reservation as it is, and
--     undoes what an early return closed.
--
-- Who is calling: everything here reads the caller through
-- platform_private.app_uid() and app_role() (decision 43).
--
-- Lock order (plan §4.2, §4.3; root CLAUDE.md). The three stock functions
-- take
--   1. product-and-location advisory locks, sorted once, from the order's
--      live reservations (and, for a swap, the new bike's product and
--      place), then read them again (try_again when a row names another
--      product or place, or is new);
--   2. unit advisory locks of the blocks they move and, for a swap, of the
--      new bike, sorted;
--   3. rows: the order's row `for no key update` (a run-out hold settled,
--      kept); everything chosen before the locks read again under it; unit
--      rows `for key share` in id order (a swap's old bike `for no key
--      update nowait` when it goes into repair); a swap's product rows in id
--      order, all at once (`for share`, the old one `for no key update` when
--      its bike goes into repair: lock-strength.test.ts' reviewed
--      exception); rentals in id order; reservations in id order; blocks;
--      charges, lines; for a swap into repair, the old bike's own row
--      update last of its class (its row is held already).
-- edit_return_time takes no advisory lock: it moves no block (§4.3), only
-- the order's row, then the rentals, charges and lines.
--
-- Every function here that writes platform.order_charges holds the order's
-- row first: they are on the reviewed list of
-- apps/platform/tests/db/charge-writers.test.ts.

-- 1. The functions are as stage 5 left them ------------------------------------------------------

do $guard$
declare
  v_expected constant jsonb := jsonb_build_object(
    'platform_private.settle_order_hold(uuid,uuid,timestamptz)', 'f26ed4dc54191e4120c62a185805e27b',
    'platform_private.cancel_reservation(uuid,uuid,uuid,text,text)', 'a67486d5b12016e4c9b32e29211527eb',
    'platform_private.order_balance(uuid,uuid)', 'e3d455e850232b0291f88559c23ae6a5',
    'platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean,text[])',
      '3a61f3f645cf1004a0bab85450baffdf',
    'platform_private.order_money_core(uuid,uuid)', 'a051ca66fd6c38710dbaedbbfe3b0197',
    'platform.revert_return(uuid,uuid,uuid)', '77678f124c715cb8bcf513648843d015',
    'platform_private.order_charges_guard()', '78648e33f5c9a699a08285f607c6f387'
  );
  v_name text;
  v_md5 text;
begin
  for v_name in select jsonb_object_keys(v_expected) loop
    select md5(p.prosrc) into v_md5
    from pg_proc p
    where p.oid = v_name::regprocedure;
    if v_md5 is distinct from v_expected ->> v_name then
      raise exception '% is not the body stage 5 left (md5 %, expected %)',
        v_name, v_md5, v_expected ->> v_name;
    end if;
  end loop;
end;
$guard$;

-- 2. Columns -------------------------------------------------------------------------------------

-- The swap and early-return settings (products-redesign §9.19, plan §3.7):
-- which pricing options a swap offers and its default; "keep the customer's
-- discount" on by default; what may happen to an unused part left over (a
-- cheaper bike, an early return): kept as credit, refunded, or no charge.
-- Owners and managers set them in Settings › Orders (stage 10), through the
-- order settings' writer of migration 9; until then the defaults hold.
alter table platform.pricing_settings
  add column swap_options text[] not null
    default array['remainder', 'prorated', 'no_charge', 'manual'],
  add column swap_default text not null default 'remainder',
  add column swap_keep_discount boolean not null default true,
  add column leftover_options text[] not null default array['credit', 'refund', 'no_charge'],
  add column leftover_default text not null default 'credit',
  add constraint pricing_settings_swap_options_check check (
    cardinality(swap_options) between 1 and 4
    and swap_options <@ array['remainder', 'prorated', 'no_charge', 'manual']
    and swap_default = any (swap_options)),
  add constraint pricing_settings_leftover_options_check check (
    cardinality(leftover_options) between 1 and 3
    and leftover_options <@ array['credit', 'refund', 'no_charge']
    and leftover_default = any (leftover_options));

-- A reservation a swap closed (§6.2): returned at the swap time, the
-- rental going on on its new reservation. revert_return() never puts it
-- back out with the rental's own return (§14, stage 4).
alter table platform.reservations
  add column swapped_at timestamptz,
  add constraint reservations_swapped_at_check check (swapped_at is null or state = 'returned');

-- What a return's late charges come to once edit_return_time() has added a
-- difference beside a late charge with money on it (the late charge itself
-- is never changed). Empty: as the return's charge says.
alter table platform.rentals add column late_charged bigint;

-- 3. A written-off credit is kept with a cancelled order ----------------------------------------
-- (Mark, 1 Dec 2026; review of PR 100, recorded.) write_off_credit() writes
-- off a credit charge with a row that names no payment. When the order is
-- then cancelled, the shop keeps what it wrote off: paid 1000, a credit
-- charge of 300 written off, then cancelled: the customer's credit is 700.
--
-- How: the whole-order void (void_order_charges(), below) voids that credit
-- charge with the rest; the credit routine gives the write-off's allocation
-- back to it; then keep_written_off_credit() moves the write-off onto the
-- money it kept: one credit_write_off per payment with unplaced money,
-- oldest first, naming it (as any write-off of money does), and a reversal
-- of the old row (reverses_payment_id). Every sum then counts it where it
-- belongs: the payment's unplaced money (and so the credit and every
-- refund's cap) is less by it, the balance is unchanged by the move (the
-- reversal of a write-off counts against it, order_balance()), and "paid"
-- never goes below 0 (order_money_core()).

-- order_balance(): as the ledger wrote it, with the reversal of a credit
-- write-off counted against the balance, as the write-off counted for it.
create or replace function platform_private.order_balance(p_tenant_id uuid, p_order_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $function$
  select (
    coalesce((
      select sum(c.total) from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status <> 'void'
    ), 0)
    + coalesce((
      select sum(case
        when p.kind in ('payment', 'withholding') then -p.amount
        when p.kind in ('refund', 'credit_write_off', 'chargeback') then p.amount
        when p.kind = 'reversal' and exists (
          select 1 from platform.payments x
          where x.id = p.reverses_payment_id
            and x.kind in ('refund', 'chargeback', 'credit_write_off')
        ) then -p.amount
        else 0
      end)
      from platform.payments p
      where p.tenant_id = p_tenant_id and p.order_id = p_order_id
    ), 0)
  )::bigint;
$function$;

-- order_money_core(): as stage 4 left it (guard above), with "paid" leaving
-- out a write-off of a credit charge that a cancel moved onto the payments
-- (it is counted there, as each write-off naming a payment is).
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
    'deposit_required', coalesce((
      select sum(c.deposit) from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status <> 'void'), 0),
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

-- order_charges_guard(): as stage 5 left it (guard above); under the
-- whole-order marker a written-off credit charge goes too.
create or replace function platform_private.order_charges_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if (new.tenant_id, new.order_id, new.kind, new.currency, new.priced_at, new.due_at,
      new.total, new.tax_total, new.deposit, new.rate_groups, new.snapshot)
    is distinct from
     (old.tenant_id, old.order_id, old.kind, old.currency, old.priced_at, old.due_at,
      old.total, old.tax_total, old.deposit, old.rate_groups, old.snapshot)
  then
    raise exception 'charge_fixed' using errcode = 'P0001';
  end if;
  if new.status = 'void' and old.status <> 'void' then
    -- A refunded or written-off one: on its own, never; with the whole
    -- order's charges (a cancel, or a run-out online hold settled), yes: the
    -- marker void_order_charges() sets names the order (review of PR 100,
    -- fix 2; a written-off one since Mark's decision of 1 Dec 2026, its
    -- write-off then kept on the order's payments).
    if old.total < 0
      and exists (
        select 1 from platform.payment_allocations a
        where a.charge_id = old.id and a.reason in ('refund', 'write_off'))
      and coalesce(current_setting('platform.voiding_order', true), '') <> old.order_id::text
    then
      raise exception 'credit_refunded' using errcode = 'P0001';
    end if;
    new.voided_at := now();
  elsif new.status <> 'void' then
    new.voided_at := null;
  end if;
  return new;
end;
$function$;

-- The whole-order void (a cancel, and a run-out online hold): every open
-- charge of the order goes, a credit charge a refund settled with them
-- (review of PR 100, fix 2) and, since Mark's decision of 1 Dec 2026, one a
-- write-off settled too, whose write-off is then kept on the money it kept.
-- The one case left as stage 5 had it: write-offs larger than all the money
-- the order holds (credits above its charges, which no price gives), where
-- there is nothing to keep them on: those credit charges stay open, holding
-- nothing (their total and write-off cancel out). Called under the order's
-- row by its two callers.
create function platform_private.void_order_charges(p_tenant_id uuid, p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_written bigint;
  v_money bigint;
  v_keep boolean;
begin
  -- The order's row, which the caller holds already (no wait): every writer
  -- of order_charges takes it first (charge-writers.test.ts).
  perform 1 from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id
  for no key update;
  -- What the order's write-offs of credit charges kept, and the money they
  -- can be kept on (what is left of each payment, wherever it sits now).
  select coalesce(sum(p.amount), 0) into v_written
  from platform.payments p
  where p.tenant_id = p_tenant_id and p.order_id = p_order_id
    and p.kind = 'credit_write_off' and p.refunds_payment_id is null
    and not exists (
      select 1 from platform.payments v where v.kind = 'reversal' and v.reverses_payment_id = p.id)
    and exists (
      select 1
      from platform.payment_allocations a
      join platform.order_charges c on c.id = a.charge_id
      where a.payment_id = p.id and c.status = 'open');
  select coalesce(sum(m.amount - m.out_amount), 0) into v_money
  from platform_private.payment_money(p_tenant_id, p_order_id) m
  where m.kind = 'payment';
  v_keep := v_written <= v_money;

  perform set_config('platform.voiding_order', p_order_id::text, true);
  update platform.order_charges c set status = 'void'
  where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status = 'open'
    and (v_keep or not (c.total < 0 and exists (
      select 1 from platform.payment_allocations a
      where a.charge_id = c.id and a.reason = 'write_off')));
  perform set_config('platform.voiding_order', '', true);

  if v_keep and v_written > 0 then
    perform platform_private.keep_written_off_credit(p_tenant_id, p_order_id);
  end if;
end;
$function$;
revoke all on function platform_private.void_order_charges(uuid, uuid)
  from public, anon, authenticated;

-- Each write-off of a credit charge whose charge is now void (its allocation
-- given back by the credit routine): moved onto the payments with unplaced
-- money, oldest first, as write-offs naming them (their VAT from the
-- payment's unplaced parts, as write_off_credit() works it), then the old
-- row reversed. Rows only: the order's row, which the caller holds.
create function platform_private.keep_written_off_credit(p_tenant_id uuid, p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_currency text;
  v_written record;
  v_money record;
  v_left bigint;
  v_take bigint;
begin
  -- The order's row, held by the caller already (no wait): every ledger
  -- writer takes it before its first row (charge-writers.test.ts).
  select o.currency into v_currency
  from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id
  for no key update;
  for v_written in
    select p.id, p.amount, p.note
    from platform.payments p
    where p.tenant_id = p_tenant_id and p.order_id = p_order_id
      and p.kind = 'credit_write_off' and p.refunds_payment_id is null
      and not exists (
        select 1 from platform.payments v where v.kind = 'reversal' and v.reverses_payment_id = p.id)
      and exists (select 1 from platform.payment_allocations a where a.payment_id = p.id)
      and not exists (
        select 1
        from platform.payment_allocations a
        join platform.order_charges c on c.id = a.charge_id
        where a.payment_id = p.id and c.status <> 'void')
      and (select sum(a.amount) from platform.payment_allocations a where a.payment_id = p.id) = 0
    order by p.created_at, p.id
  loop
    v_left := v_written.amount;
    for v_money in
      select m.payment_id, m.free
      from platform_private.payment_money(p_tenant_id, p_order_id) m
      where m.kind = 'payment' and m.free > 0
      order by m.received_at, m.created_at, m.payment_id
    loop
      exit when v_left = 0;
      v_take := least(v_left, v_money.free);
      insert into platform.payments (
        tenant_id, order_id, kind, amount, currency, refunds_payment_id, source, received_at,
        note, rate_groups
      )
      values (
        p_tenant_id, p_order_id, 'credit_write_off', v_take, v_currency, v_money.payment_id,
        'system', clock_timestamp(), v_written.note,
        platform_private.payment_vat(platform_private.take_free_parts(v_money.payment_id, v_take))
      );
      v_left := v_left - v_take;
    end loop;
    if v_left > 0 then
      -- Not reachable: void_order_charges() moves write-offs only when the
      -- order's money covers them.
      raise exception 'write_off_not_kept' using errcode = 'P0001';
    end if;
    insert into platform.payments (
      tenant_id, order_id, kind, amount, currency, reverses_payment_id, source, received_at, note
    )
    values (
      p_tenant_id, p_order_id, 'reversal', v_written.amount, v_currency, v_written.id, 'system',
      clock_timestamp(), 'Kept on the payments of the cancelled order'
    );
  end loop;
end;
$function$;
revoke all on function platform_private.keep_written_off_credit(uuid, uuid)
  from public, anon, authenticated;

-- settle_order_hold() and cancel_reservation(): as stage 5 left them (guard
-- above), their one whole-order void now void_order_charges().
create or replace function platform_private.settle_order_hold(
  p_tenant_id uuid,
  p_order_id uuid,
  p_now timestamptz
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_order record;
  v_held uuid[];
  v_online boolean;
begin
  select o.status, o.hold_expires_at, o.channel into v_order
  from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id;
  if not found or v_order.status <> 'new' or v_order.hold_expires_at > p_now then
    return false;
  end if;

  perform 1 from platform.reservations r
  where r.tenant_id = p_tenant_id and r.booking_id = p_order_id and r.state = 'held'
  order by r.id
  for update;
  select coalesce(array_agg(r.id order by r.id), '{}') into v_held
  from platform.reservations r
  where r.tenant_id = p_tenant_id and r.booking_id = p_order_id and r.state = 'held';

  if cardinality(v_held) > 0 then
    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'expire', null,
      jsonb_build_object(
        'reservation_ids', to_jsonb(v_held),
        'lines', (
          select jsonb_agg(
            jsonb_build_object(
              'reservation_id', i.id,
              'unit_ids', coalesce((
                select jsonb_agg(b.unit_id order by hashtext(b.unit_id::text), b.unit_id)
                from platform.unit_blocks b
                where b.reservation_id = i.id
              ), '[]'::jsonb))
            order by i.id)
          from unnest(v_held) i(id)
        )));
    delete from platform.unit_blocks b where b.reservation_id = any (v_held);
    update platform.reservations r set state = 'expired' where r.id = any (v_held);
  end if;
  perform platform_private.release_coupon_use(p_tenant_id, p_order_id);

  v_online := v_order.channel in ('booking_page', 'marketplace', 'api');
  if v_online then
    update platform.rentals n set status = 'canceled'
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status <> 'canceled';
    -- The whole order's charges go, a refunded or written-off credit charge
    -- with them; a write-off is kept on the money it kept (Mark, 1 Dec 2026).
    perform platform_private.void_order_charges(p_tenant_id, p_order_id);
    update platform.orders o
    set status = 'canceled', hold_expires_at = null, cancelled_by = 'system',
      cancel_reason = 'expired', canceled_at = p_now
    where o.id = p_order_id;
  else
    update platform.rentals n set status = 'draft'
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked';
    update platform.orders o
    set status = 'draft', hold_expires_at = null
    where o.id = p_order_id;
  end if;

  perform platform_private.audit(
    p_tenant_id, 'bookings', p_order_id::text, 'hold_expired', null,
    jsonb_build_object(
      'status', case when v_online then 'canceled' else 'draft' end,
      'hold_expires_at', v_order.hold_expires_at));
  return true;
end;
$function$;
revoke all on function platform_private.settle_order_hold(uuid, uuid, timestamptz)
  from public, anon, authenticated;

create or replace function platform_private.cancel_reservation(
  p_tenant_id uuid,
  p_order_id uuid,
  p_reservation_id uuid,
  p_cancelled_by text,
  p_cancel_reason text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_whole boolean := p_reservation_id is null;
  v_status text;
  v_ids uuid[];
  v_product_ids uuid[];
  v_location_ids uuid[];
  v_cancelled uuid[];
  v_lines jsonb;
  v_lock_ids uuid[];
  v_lock_products uuid[];
  v_lock_locations uuid[];
begin
  if p_order_id is null
    or p_cancelled_by is null or p_cancelled_by not in ('customer', 'shop', 'system')
    or p_cancel_reason is null
    or p_cancel_reason not in ('expired', 'customer_request', 'shop_request', 'no_show', 'other')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  -- Not found, or another shop's: the same answer.
  if not exists (
    select 1 from platform.orders o where o.id = p_order_id and o.tenant_id = p_tenant_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  select coalesce(array_agg(r.id), '{}'), coalesce(array_agg(r.product_id), '{}'),
    coalesce(array_agg(r.location_id), '{}')
  into v_ids, v_product_ids, v_location_ids
  from platform.reservations r
  where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
    and (v_whole or r.id = p_reservation_id or r.parent_id = p_reservation_id);
  if not v_whole and cardinality(v_ids) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- Product locks, then unit locks, then rows. For one row too, the locks
  -- of every live reservation of the order: a hold that has run out is
  -- settled below for the whole order, each reservation under its own
  -- product's lock.
  if not v_whole then
    select v_ids || coalesce(array_agg(r.id), '{}'),
      v_product_ids || coalesce(array_agg(r.product_id), '{}'),
      v_location_ids || coalesce(array_agg(r.location_id), '{}')
    into v_lock_ids, v_lock_products, v_lock_locations
    from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_ids);
  else
    v_lock_ids := v_ids;
    v_lock_products := v_product_ids;
    v_lock_locations := v_location_ids;
  end if;
  perform platform_private.lock_products_stock(v_lock_products, v_lock_locations);
  -- The locks were chosen from what the rows named a moment ago. If a unit
  -- was moved meanwhile (move_unit) a row names another product or place
  -- now, or the order has a new row: these are not the right locks.
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and (v_whole or r.id = p_reservation_id or r.parent_id = p_reservation_id
        or r.state in ('held', 'reserved', 'out'))
      and not exists (
        select 1 from unnest(v_lock_ids, v_lock_products, v_lock_locations)
          t(id, product_id, location_id)
        where t.id = r.id and t.product_id = r.product_id and t.location_id = r.location_id
      )
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  perform platform_private.lock_units(array(
    select b.unit_id from platform.unit_blocks b where b.reservation_id = any (v_ids)
  ));

  -- The order's row, first of the rows.
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  -- The coupon's row, before the reservations: the use is given back
  -- under it.
  perform 1 from platform.coupons c
  where c.id in (
    select x.coupon_id from platform.coupon_redemptions x
    where x.tenant_id = p_tenant_id and x.booking_id = p_order_id
      and x.released_at is null
  )
  order by c.id
  for update;
  perform 1 from platform.reservations r
  where r.id = any (v_ids)
  order by r.id
  for update;

  -- A hold that has run out is settled first; the cancel carries on.
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());

  select o.status into v_status from platform.orders o where o.id = p_order_id;
  if v_status = 'archived' then
    return jsonb_build_object('ok', false, 'reason', 'not_cancellable');
  end if;
  if v_whole and v_status = 'canceled' then
    return jsonb_build_object('ok', true, 'order_id', p_order_id, 'reservation_ids', '[]'::jsonb);
  end if;
  -- Read again, under the order's row.
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and (v_whole or r.id = p_reservation_id or r.parent_id = p_reservation_id)
      and r.id <> all (v_ids)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if exists (
    select 1 from platform.reservations r
    where r.id = any (v_ids) and r.state in ('out', 'returned')
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_cancellable');
  end if;

  select coalesce(array_agg(r.id order by r.id), '{}') into v_cancelled
  from platform.reservations r
  where r.id = any (v_ids) and r.state in ('held', 'reserved');

  if cardinality(v_cancelled) > 0 then
    -- The units each row held, before its blocks go.
    select jsonb_agg(
      jsonb_build_object(
        'reservation_id', i.id,
        'unit_ids', coalesce((
          select jsonb_agg(b.unit_id order by hashtext(b.unit_id::text), b.unit_id)
          from platform.unit_blocks b
          where b.reservation_id = i.id
        ), '[]'::jsonb))
      order by i.id)
    into v_lines
    from unnest(v_cancelled) i(id);

    delete from platform.unit_blocks b
    where b.reservation_id = any (v_cancelled) and lower(b.period) >= now();
    update platform.unit_blocks b
    set period = tstzrange(lower(b.period), now(), '[)')
    where b.reservation_id = any (v_cancelled)
      and (upper_inf(b.period) or upper(b.period) > now());
    update platform.reservations r
    set state = 'cancelled', hold_expires_at = null
    where r.id = any (v_cancelled);
    -- The coupon's use is given back once nothing of the booking is left.
    perform platform_private.release_coupon_use(p_tenant_id, p_order_id);
  end if;

  if v_whole then
    update platform.rentals n set status = 'canceled'
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status <> 'canceled';
    -- The whole order's charges go, a refunded or written-off credit charge
    -- with them; a write-off is kept on the money it kept (Mark, 1 Dec 2026).
    perform platform_private.void_order_charges(p_tenant_id, p_order_id);
    update platform.orders o
    set status = 'canceled', hold_expires_at = null, cancelled_by = p_cancelled_by,
      cancel_reason = p_cancel_reason, no_show = (p_cancel_reason = 'no_show'),
      canceled_at = now()
    where o.id = p_order_id;
  else
    -- A rental with nothing live left.
    update platform.rentals n set status = 'canceled'
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id
      and n.id in (select r.rental_id from platform.reservations r where r.id = any (v_cancelled))
      and not exists (
        select 1 from platform.reservations r
        where r.rental_id = n.id and r.state in ('held', 'reserved', 'out')
      );
  end if;

  if v_whole or cardinality(v_cancelled) > 0 then
    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'cancel', null,
      jsonb_build_object('reservation_ids', to_jsonb(v_cancelled), 'lines', v_lines)
      || case when v_whole then jsonb_build_object(
        'cancelled_by', p_cancelled_by, 'cancel_reason', p_cancel_reason)
        else '{}'::jsonb end);
  end if;

  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id, 'reservation_ids', to_jsonb(v_cancelled));
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;
revoke all on function platform_private.cancel_reservation(uuid, uuid, uuid, text, text)
  from public, anon, authenticated;
alter function platform_private.cancel_reservation(uuid, uuid, uuid, text, text)
  set lock_timeout = '6s';

-- 4. store_charges -------------------------------------------------------------------------------
-- As stage 5 left it (guard above), with 'swap' and 'early_return' charges
-- signed like a difference (a total below 0 is a credit charge, its rate
-- groups negative) and carrying 'credit' lines, so the lines add up to the
-- total with the unused part inside the charge (re-check of PR 79). The
-- kinds a caller accepts are still its parameter.
create or replace function platform_private.store_charges(
  p_tenant_id uuid,
  p_order_id uuid,
  p_currency text,
  p_charges jsonb,
  p_rental_ids uuid[],
  p_line_count integer,
  p_store boolean,
  p_kinds text[] default array['booking', 'period']
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_charge jsonb;
  v_line jsonb;
  v_group jsonb;
  v_key text;
  v_snapshot jsonb;
  v_kind text;
  v_priced timestamptz;
  v_due timestamptz;
  v_total bigint;
  v_tax bigint;
  v_deposit bigint;
  v_non_taxable bigint;
  v_vat bigint;
  v_net bigint;
  v_gross bigint;
  v_sum_vat bigint;
  v_sum_gross bigint;
  v_sum_line_tax bigint;
  v_sum_line_gross bigint;
  v_sum_line_deposit bigint;
  v_charge_id uuid;
  v_position integer := 0;
  v_rental bigint;
  v_line_kind text;
  v_product_id uuid;
  v_product_type text;
  v_period_start timestamptz;
  v_period_end timestamptz;
  v_quantity bigint;
  v_amount bigint;
  v_line_tax bigint;
  v_line_deposit bigint;
  v_rate bigint;
  v_bookings integer := 0;
  -- A difference charge (stage 5): its total may be below 0 (a credit), and
  -- everything in it has the total's sign. A swap or an early return (stage
  -- 6) too: their credit lines carry the unused part inside the charge.
  v_difference boolean;
  v_signed boolean;
  v_sign integer;
  v_i integer;
  v_j integer;
begin
  if p_charges is null or jsonb_typeof(p_charges) = 'null' then
    return;
  end if;
  if jsonb_typeof(p_charges) <> 'array' or jsonb_array_length(p_charges) > 60 then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;

  for v_i in 0..jsonb_array_length(p_charges) - 1 loop
    v_charge := p_charges -> v_i;
    if jsonb_typeof(v_charge) <> 'object' then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    for v_key in select jsonb_object_keys(v_charge) loop
      if v_key not in (
        'kind', 'priced_at', 'due_at', 'total', 'tax_total', 'deposit', 'rate_groups',
        'snapshot', 'lines'
      ) then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
    end loop;

    v_kind := v_charge ->> 'kind';
    v_priced := platform_private.json_time(v_charge, 'priced_at', 'invalid_charge');
    v_due := platform_private.json_time(v_charge, 'due_at', 'invalid_charge');
    v_difference := v_charge ->> 'kind' = 'difference';
    v_signed := v_charge ->> 'kind' in ('difference', 'swap', 'early_return');
    if v_signed then
      v_total := platform_private.json_int(v_charge, 'total', 'invalid_charge');
      v_tax := platform_private.json_int(v_charge, 'tax_total', 'invalid_charge');
    else
      v_total := platform_private.json_whole(v_charge, 'total', 'invalid_charge');
      v_tax := platform_private.json_whole(v_charge, 'tax_total', 'invalid_charge');
    end if;
    v_deposit := coalesce(platform_private.json_whole(v_charge, 'deposit', 'invalid_charge'), 0);
    v_snapshot := v_charge -> 'snapshot';
    if jsonb_typeof(v_charge -> 'kind') is distinct from 'string'
      or not (v_kind = any (p_kinds))
      or v_priced is null or v_total is null or v_tax is null
      or jsonb_typeof(v_snapshot) is distinct from 'object'
      or jsonb_typeof(coalesce(v_charge -> 'rate_groups', '[]'::jsonb)) <> 'array'
      or jsonb_typeof(coalesce(v_charge -> 'lines', '[]'::jsonb)) <> 'array'
      or jsonb_array_length(coalesce(v_charge -> 'lines', '[]'::jsonb)) > 400
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    -- A difference is a change, never nothing; it, a swap and an early
    -- return carry no deposit (decision 37: the deposit is the first
    -- charge's), and their VAT has the total's sign. A swap or an early
    -- return may come to 0 ("no charge").
    if v_signed and ((v_difference and v_total = 0) or v_deposit <> 0
      or sign(v_tax) * sign(v_total) < 0)
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    v_sign := case when v_signed and v_total < 0 then -1 else 1 end;
    if v_kind = 'booking' then
      v_bookings := v_bookings + 1;
      if v_bookings > 1 then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
    end if;

    -- The rate groups add up to the totals.
    v_sum_vat := 0;
    v_sum_gross := 0;
    for v_group in select e.value from jsonb_array_elements(
      coalesce(v_charge -> 'rate_groups', '[]'::jsonb)) e
    loop
      if jsonb_typeof(v_group) <> 'object' then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      -- A credit's groups are negative (§14, stage 5): each part times the
      -- charge's sign is a whole number, so a group can't pull against it.
      v_vat := v_sign * platform_private.json_int(v_group, 'vat', 'invalid_charge');
      v_net := v_sign * platform_private.json_int(v_group, 'net', 'invalid_charge');
      v_gross := v_sign * platform_private.json_int(v_group, 'gross', 'invalid_charge');
      if v_vat is null or v_net is null or v_gross is null or v_gross <> v_net + v_vat
        or v_vat < 0 or v_net < 0 or v_gross < 0
      then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      v_vat := v_sign * v_vat;
      v_net := v_sign * v_net;
      v_gross := v_sign * v_gross;
      v_sum_vat := v_sum_vat + v_vat;
      v_sum_gross := v_sum_gross + v_gross;
    end loop;
    v_non_taxable := coalesce(
      platform_private.json_int(v_snapshot, 'non_taxable', 'invalid_charge'), 0);
    if v_sum_vat <> v_tax or v_sum_gross + v_non_taxable <> v_total
      or v_sign * v_non_taxable < 0
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    -- Where the snapshot says what the invoice came to, it is this.
    if jsonb_typeof(v_snapshot -> 'totals') = 'object' and (
      platform_private.json_int(v_snapshot -> 'totals', 'total', 'invalid_charge')
        is distinct from v_total
      or platform_private.json_int(v_snapshot -> 'totals', 'vat', 'invalid_charge')
        is distinct from v_tax
    ) then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    if jsonb_typeof(v_snapshot -> 'deposit') = 'object'
      and platform_private.json_whole(v_snapshot -> 'deposit', 'amount', 'invalid_charge')
        is distinct from v_deposit
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;

    if p_store then
      insert into platform.order_charges (
        tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total, deposit,
        rate_groups, snapshot
      )
      values (
        p_tenant_id, p_order_id, v_kind, p_currency, v_priced, v_due, v_total, v_tax, v_deposit,
        coalesce(v_charge -> 'rate_groups', '[]'::jsonb), v_snapshot
      )
      returning id into v_charge_id;
    end if;

    v_sum_line_tax := 0;
    v_sum_line_gross := 0;
    v_sum_line_deposit := 0;
    for v_j in 0..jsonb_array_length(coalesce(v_charge -> 'lines', '[]'::jsonb)) - 1 loop
      v_line := v_charge -> 'lines' -> v_j;
      if jsonb_typeof(v_line) <> 'object' then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      for v_key in select jsonb_object_keys(v_line) loop
        if v_key not in (
          'rental', 'kind', 'product_id', 'product_type', 'period_start', 'period_end',
          'quantity', 'included_quantity', 'charged_quantity', 'list_price', 'season_total',
          'discount_total', 'amount', 'tax_rate_bp', 'tax_profile_id', 'tax_profile_name',
          'tax_inclusive', 'tax_amount', 'deposit', 'snapshot', 'note'
        ) then
          raise exception 'invalid_charge' using errcode = '22023';
        end if;
      end loop;
      v_line_kind := v_line ->> 'kind';
      v_rental := platform_private.json_whole(v_line, 'rental', 'invalid_charge');
      v_product_id := platform_private.json_uuid(v_line, 'product_id', 'invalid_charge');
      v_product_type := v_line ->> 'product_type';
      v_period_start := platform_private.json_time(v_line, 'period_start', 'invalid_charge');
      v_period_end := platform_private.json_time(v_line, 'period_end', 'invalid_charge');
      v_quantity := coalesce(platform_private.json_whole(v_line, 'quantity', 'invalid_charge'), 1);
      -- A credit line (what a difference, a swap or an early return takes
      -- back of an earlier charge) is 0 or below, its VAT too; every other
      -- line 0 or above.
      if v_line ->> 'kind' = 'credit' then
        v_amount := platform_private.json_int(v_line, 'amount', 'invalid_charge');
        v_line_tax := coalesce(platform_private.json_int(v_line, 'tax_amount', 'invalid_charge'), 0);
        if not v_signed or v_amount > 0 or v_line_tax > 0 then
          raise exception 'invalid_charge' using errcode = '22023';
        end if;
      else
        v_amount := platform_private.json_whole(v_line, 'amount', 'invalid_charge');
        v_line_tax := coalesce(platform_private.json_whole(v_line, 'tax_amount', 'invalid_charge'), 0);
      end if;
      v_line_deposit := coalesce(platform_private.json_whole(v_line, 'deposit', 'invalid_charge'), 0);
      v_rate := platform_private.json_whole(v_line, 'tax_rate_bp', 'invalid_charge');
      if jsonb_typeof(v_line -> 'kind') is distinct from 'string'
        or v_line_kind not in ('period', 'extra', 'sale_item', 'fee', 'manual', 'credit')
        or v_amount is null
        or v_quantity not between 1 and 100000
        or (v_rental is not null and v_rental >= p_line_count)
        or (v_line_kind in ('period', 'extra') and v_rental is null)
        or (v_product_id is null) <> (v_product_type is null)
        or (v_product_type is not null
          and v_product_type not in ('vehicle', 'gear', 'service', 'sale_item'))
        or (v_period_start is not null and v_period_end is not null
          and v_period_end <= v_period_start)
        or (v_rate is not null and v_rate > 10000)
        or (v_line ? 'tax_inclusive'
          and jsonb_typeof(v_line -> 'tax_inclusive') not in ('boolean', 'null'))
        or (v_line ? 'snapshot' and jsonb_typeof(v_line -> 'snapshot') not in ('object', 'null'))
        or (v_line ? 'tax_profile_name'
          and jsonb_typeof(v_line -> 'tax_profile_name') not in ('string', 'null'))
        or (v_line ? 'note' and jsonb_typeof(v_line -> 'note') not in ('string', 'null'))
      then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      v_sum_line_tax := v_sum_line_tax + v_line_tax;
      -- What the line comes to in the total: its amount, and its VAT when
      -- the VAT is added on top (an inclusive amount holds its VAT already).
      v_sum_line_gross := v_sum_line_gross + v_amount
        + case when (v_line ->> 'tax_inclusive')::boolean is false then v_line_tax else 0 end;
      v_sum_line_deposit := v_sum_line_deposit + v_line_deposit;

      if p_store then
        insert into platform.order_lines (
          tenant_id, order_id, charge_id, rental_id, kind, product_id, product_type,
          period_start, period_end, quantity, included_quantity, charged_quantity,
          list_price, season_total, discount_total, amount, tax_rate_bp, tax_profile_id,
          tax_profile_name, tax_inclusive, tax_amount, deposit, currency, snapshot, note,
          position
        )
        values (
          p_tenant_id, p_order_id, v_charge_id,
          case when v_rental is not null then p_rental_ids[v_rental + 1] end,
          v_line_kind, v_product_id, v_product_type, v_period_start, v_period_end,
          v_quantity,
          platform_private.json_whole(v_line, 'included_quantity', 'invalid_charge'),
          platform_private.json_whole(v_line, 'charged_quantity', 'invalid_charge'),
          platform_private.json_whole(v_line, 'list_price', 'invalid_charge'),
          platform_private.json_int(v_line, 'season_total', 'invalid_charge'),
          platform_private.json_whole(v_line, 'discount_total', 'invalid_charge'),
          v_amount, v_rate,
          platform_private.json_uuid(v_line, 'tax_profile_id', 'invalid_charge'),
          v_line ->> 'tax_profile_name',
          (v_line ->> 'tax_inclusive')::boolean,
          v_line_tax, v_line_deposit, p_currency,
          case when jsonb_typeof(v_line -> 'snapshot') = 'object' then v_line -> 'snapshot' end,
          v_line ->> 'note',
          v_position
        );
      else
        -- The same reads, so a dry run refuses what storing would.
        perform platform_private.json_whole(v_line, 'included_quantity', 'invalid_charge'),
          platform_private.json_whole(v_line, 'charged_quantity', 'invalid_charge'),
          platform_private.json_whole(v_line, 'list_price', 'invalid_charge'),
          platform_private.json_int(v_line, 'season_total', 'invalid_charge'),
          platform_private.json_whole(v_line, 'discount_total', 'invalid_charge'),
          platform_private.json_uuid(v_line, 'tax_profile_id', 'invalid_charge');
      end if;
      v_position := v_position + 1;
    end loop;
    if v_sum_line_tax <> v_tax or v_sum_line_gross <> v_total
      or v_sum_line_deposit > v_deposit
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
  end loop;
end;
$function$;
revoke all on function platform_private.store_charges(uuid, uuid, text, jsonb, uuid[], integer, boolean, text[])
  from public, anon, authenticated;

-- 5. Helpers -------------------------------------------------------------------------------------

-- Where a block ends when its rental leaves it at p_at (a return, an early
-- return, a swap): p_at plus the after-buffer, clipped at the start of the
-- unit's next block (§2.6: the next booking is then at risk), and never
-- before the block's own start. As return_rental() works it.
create function platform_private.block_end_at(p_block_id uuid, p_at timestamptz, p_buffer interval)
returns timestamptz
language sql
stable
security definer
set search_path = ''
as $function$
  select least(
    greatest(p_at + p_buffer, lower(b.period) + interval '1 second'),
    coalesce((
      select min(lower(x.period)) from platform.unit_blocks x
      where x.unit_id = b.unit_id and x.id <> b.id and lower(x.period) > lower(b.period)
    ), 'infinity'::timestamptz))
  from platform.unit_blocks b
  where b.id = p_block_id;
$function$;
revoke all on function platform_private.block_end_at(uuid, timestamptz, interval)
  from public, anon, authenticated;

-- A charge's snapshot choice against the shop's settings: the swap option
-- (p_kind 'swap') or what happens to an unused part left over ('leftover').
create function platform_private.rental_change_allowed(
  p_tenant_id uuid,
  p_kind text,
  p_choice text
)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select coalesce((
    select case p_kind
      when 'swap' then p_choice = any (s.swap_options)
      when 'leftover' then p_choice = any (s.leftover_options)
    end
    from platform.pricing_settings s where s.tenant_id = p_tenant_id
  ), case p_kind
      when 'swap' then p_choice in ('remainder', 'prorated', 'no_charge', 'manual')
      when 'leftover' then p_choice in ('credit', 'refund', 'no_charge')
    end, false);
$function$;
revoke all on function platform_private.rental_change_allowed(uuid, text, text)
  from public, anon, authenticated;

-- 6. extend_rental -------------------------------------------------------------------------------
-- extend_rental(): a booked rental (reserved, or out, overdue or not) runs
-- longer on the same units (plan §6.1; products-redesign §9.19 "Extend
-- rental"). The extras that end with it go with it. Each block is
-- lengthened in place, and its reservation's booked block period with it
-- (§14, stage 4: revert_return() puts a block back to the booked end, so
-- the two stay in step). Refused unit_taken naming the booking in the way
-- (or downtime) when a unit is not free to the new end plus its buffer:
-- never another unit.
--
-- The money is @mango/core's (extensionPrice: the whole rental to the new
-- end less the rental so far, at today's prices, "keep the last period's
-- discount"): one 'extension' charge per month period of the added time
-- (decisions 3, 17: a long rental's periods telescope, each its own charge,
-- due when its period starts, §9.2 answer 2), no coupon (decision 13), no
-- deposit (decision 37). The charges follow one another from the old end
-- to the new; each line bills one of the rentals extended ("rental": 0 for
-- the one named, then its extras by position) for its charge's period.
-- p_request: { "ends_at", "was_ends_at" (the end the caller priced from),
--              "charges": [ extension charges ] }
-- Reasons: not_found, not_booked, not_extendable (not booked, or nothing of
-- it reserved or out), not_later, unit_taken (with "order_id" and
-- "order_number" of the booking in the way, or "downtime"), unit_not_in_fleet
-- (a unit sold, retired or lost), try_again.
create function platform.extend_rental(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_id uuid,
  p_request jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'work');
  v_key text;
  v_new_end timestamptz;
  v_was_end timestamptz;
  v_charges jsonb;
  v_charge jsonb;
  v_line jsonb;
  v_from timestamptz;
  v_to timestamptz;
  v_main_line boolean;
  v_index bigint;
  v_rentals uuid[];
  v_res uuid[];
  v_blocks uuid[];
  v_units uuid[];
  v_periods tstzrange[];
  v_new_periods tstzrange[];
  v_block_res uuid[];
  v_products uuid[];
  v_locations uuid[];
  v_locked uuid[];
  v_status text;
  v_currency text;
  v_in_way record;
  v_before uuid[];
  v_charge_ids uuid[];
  v_i integer;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null or p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('ends_at', 'was_ends_at', 'charges') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_new_end := platform_private.json_time(p_request, 'ends_at', 'invalid_request');
  v_was_end := platform_private.json_time(p_request, 'was_ends_at', 'invalid_request');
  v_charges := p_request -> 'charges';
  if v_new_end is null or v_was_end is null
    or jsonb_typeof(v_charges) is distinct from 'array'
    or jsonb_array_length(v_charges) not between 1 and 60
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_new_end <= v_was_end then
    return jsonb_build_object('ok', false, 'reason', 'not_later');
  end if;
  -- The charges' shape, as store_charges() would store them.
  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
  perform platform_private.store_charges(
    p_tenant_id, p_order_id, v_currency, v_charges, null, 200, false, array['extension']);
  -- One after another from the old end to the new, each due at its start,
  -- every line of a charge billing that charge's period, the rental named
  -- on each.
  v_from := v_was_end;
  for v_i in 0..jsonb_array_length(v_charges) - 1 loop
    v_charge := v_charges -> v_i;
    if jsonb_array_length(coalesce(v_charge -> 'lines', '[]'::jsonb)) = 0
      or platform_private.json_time(v_charge, 'due_at', 'invalid_charge') is distinct from v_from
      or coalesce(platform_private.json_whole(v_charge, 'deposit', 'invalid_charge'), 0) <> 0
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    v_to := platform_private.json_time(v_charge -> 'lines' -> 0, 'period_end', 'invalid_charge');
    v_main_line := false;
    for v_line in select e.value from jsonb_array_elements(v_charge -> 'lines') e loop
      if v_line ->> 'kind' not in ('period', 'extra')
        or platform_private.json_time(v_line, 'period_start', 'invalid_charge') is distinct from v_from
        or platform_private.json_time(v_line, 'period_end', 'invalid_charge') is distinct from v_to
      then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      if platform_private.json_whole(v_line, 'rental', 'invalid_charge') = 0
        and v_line ->> 'kind' = 'period'
      then
        v_main_line := true;
      end if;
    end loop;
    if v_to is null or v_to <= v_from or not v_main_line then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    v_from := v_to;
  end loop;
  if v_from is distinct from v_new_end then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;
  if not exists (
    select 1 from platform.rentals n
    where n.id = p_rental_id and n.tenant_id = p_tenant_id and n.order_id = p_order_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- 1. Unlocked: the rental and the extras that end with it (the named one
  -- first, then the extras by position: the charge lines' indexes), their
  -- live reservations and blocks, and each block's new period.
  select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
  into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
    and (n.id = p_rental_id or (n.parent_rental_id = p_rental_id and n.ends_at = v_was_end
      -- An extra still reserved or out: one returned on its own stays as it is
      -- (review of PR 102).
      and exists (
        select 1 from platform.reservations x
        where x.rental_id = n.id and x.state in ('reserved', 'out'))));
  if p_rental_id <> all (v_rentals) then
    return jsonb_build_object('ok', false, 'reason', 'not_extendable');
  end if;
  if exists (
    select 1 from platform.rentals n where n.id = any (v_rentals) and n.ends_at <> v_was_end
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if exists (
    select 1 from unnest(v_rentals) t(id)
    where not exists (
      select 1 from platform.reservations r
      where r.rental_id = t.id and r.state in ('reserved', 'out'))
  ) or exists (
    select 1 from platform.reservations r where r.rental_id = any (v_rentals) and r.state = 'held'
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_extendable');
  end if;
  if exists (
    select 1 from jsonb_array_elements(v_charges) c, jsonb_array_elements(c.value -> 'lines') e
    where (e.value ->> 'rental')::bigint >= cardinality(v_rentals)
  ) then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;
  select coalesce(array_agg(r.id order by r.id), '{}'),
    coalesce(array_agg(r.product_id order by r.id), '{}'),
    coalesce(array_agg(r.location_id order by r.id), '{}')
  into v_res, v_products, v_locations
  from platform.reservations r
  where r.rental_id = any (v_rentals) and r.state in ('reserved', 'out');
  select coalesce(array_agg(b.id order by b.id), '{}'),
    coalesce(array_agg(b.unit_id order by b.id), '{}'),
    coalesce(array_agg(b.period order by b.id), '{}'),
    coalesce(array_agg(tstzrange(lower(b.period), v_new_end + (upper(r.block_period) - r.ends_at), '[)')
      order by b.id), '{}'),
    coalesce(array_agg(b.reservation_id order by b.id), '{}')
  into v_blocks, v_units, v_periods, v_new_periods, v_block_res
  from platform.unit_blocks b
  join platform.reservations r on r.id = b.reservation_id
  where b.reservation_id = any (v_res);

  -- 2. Locks: products and places, then the units of the blocks it moves.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  perform platform_private.lock_units(v_units);

  -- 3. The order's row; settle a run-out hold (a booked order has none).
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());
  select o.status into v_status from platform.orders o where o.id = p_order_id;
  if v_status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_booked');
  end if;

  -- 4. Read again: everything chosen before the locks.
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) or v_rentals is distinct from (
    select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
    from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
      and (n.id = p_rental_id or (n.parent_rental_id = p_rental_id and n.ends_at = v_was_end
        and exists (
          select 1 from platform.reservations x
          where x.rental_id = n.id and x.state in ('reserved', 'out'))))
  ) or exists (
    select 1 from platform.rentals n where n.id = any (v_rentals) and n.ends_at <> v_was_end
  ) or v_res is distinct from (
    select coalesce(array_agg(r.id order by r.id), '{}') from platform.reservations r
    where r.rental_id = any (v_rentals) and r.state in ('reserved', 'out')
  ) or exists (
    select 1 from platform.reservations r where r.rental_id = any (v_rentals) and r.state = 'held'
  ) or (
    select count(*) from platform.unit_blocks b where b.reservation_id = any (v_res)
  ) <> cardinality(v_blocks) or exists (
    select 1
    from unnest(v_blocks, v_units, v_periods) t(id, u, p)
    left join platform.unit_blocks b on b.id = t.id
    where b.id is null or b.unit_id <> t.u or b.period <> t.p
  ) or exists (
    -- Under the unit locks: each unit is still the product and place its
    -- reservation names (a move_unit() needs the unit's lock).
    select 1
    from unnest(v_units, v_block_res) t(u, r)
    join platform.reservations x on x.id = t.r
    where not exists (
      select 1 from platform.units u
      where u.id = t.u and u.product_id = x.product_id and u.location_id = x.location_id)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;

  perform 1 from platform.units u where u.id = any (v_units) order by u.id for key share;

  -- 5. Write: rentals, reservations, blocks, then the charges.
  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_res) order by r.id for update;
    -- Holds that have run out on these products go first: their blocks would
    -- meet the longer ones at the constraint.
    perform platform_private.expire_holds(p_tenant_id, v_products, v_locations, now());
    -- The booking in the way, by name: not this rental's own blocks, not a
    -- hold that has run out.
    select r.booking_id, o.number, b.reservation_id is null as downtime into v_in_way
    from unnest(v_units, v_new_periods, v_blocks) t(u, p, id)
    join platform.unit_blocks b on b.unit_id = t.u and b.period && t.p and b.id <> all (v_blocks)
    left join platform.reservations r on r.id = b.reservation_id
    left join platform.orders o on o.id = r.booking_id
    where not (b.kind = 'hold' and r.state = 'held' and r.hold_expires_at <= now())
    order by lower(b.period), b.id
    limit 1;
    if found then
      return jsonb_build_object(
        'ok', false, 'reason', 'unit_taken', 'downtime', v_in_way.downtime,
        'order_id', v_in_way.booking_id, 'order_number', v_in_way.number);
    end if;

    update platform.rentals n set ends_at = v_new_end where n.id = any (v_rentals);
    update platform.reservations r
    set ends_at = v_new_end,
      block_period = tstzrange(lower(r.block_period), v_new_end + (upper(r.block_period) - r.ends_at), '[)')
    where r.id = any (v_res);
    update platform.unit_blocks b set period = t.p
    from unnest(v_blocks, v_new_periods) t(id, p)
    where b.id = t.id;

    select coalesce(array_agg(c.id), '{}') into v_before
    from platform.order_charges c where c.tenant_id = p_tenant_id and c.order_id = p_order_id;
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, v_charges, v_rentals, cardinality(v_rentals), true,
      array['extension']);
    select coalesce(array_agg(c.id order by c.due_at, c.id), '{}') into v_charge_ids
    from platform.order_charges c
    where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.id <> all (v_before);

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'extend', null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_res),
        'was_ends_at', v_was_end, 'ends_at', v_new_end, 'charge_ids', to_jsonb(v_charge_ids)));
  exception
    when exclusion_violation then
      return jsonb_build_object('ok', false, 'reason', 'unit_taken');
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id),
    'rental_ids', to_jsonb(v_rentals), 'ends_at', v_new_end, 'charge_ids', to_jsonb(v_charge_ids));
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.extend_rental(uuid, uuid, uuid, jsonb) from public, anon;
grant execute on function platform.extend_rental(uuid, uuid, uuid, jsonb)
  to authenticated, service_role;
alter function platform.extend_rental(uuid, uuid, uuid, jsonb) set lock_timeout = '6s';

-- 7. swap_rental_unit ----------------------------------------------------------------------------
-- swap_rental_unit(): a vehicle rental that is out and not overdue moves to
-- another bike, in one step (plan §6.2; products-redesign §9.19 "Swap
-- bike"). The old reservation is returned at the swap time (swapped_at),
-- its block ended there plus its after-buffer (clipped as §2.6); a new
-- reservation of the same rental, out on the new bike from the swap time
-- to the rental's end plus the same buffer; the extras' reservations follow
-- it (their parent). The billed period the swap falls in is closed there
-- (closed_at; its period_end stays). With "repair": true the old bike goes
-- into repair in the same transaction (a breakdown swap). The new bike must
-- be in the fleet, active, at the same place, free for its time, and not
-- on the order at a touching time; if any of that fails, nothing changes:
-- the customer keeps the old bike.
--
-- The money is @mango/core's (swapAmounts, settleSwap), in one 'swap'
-- charge: the new bike's period line from the swap time to the end of the
-- period it falls in (the same end, §9.19), and the old period's unused
-- part as a 'credit' line beside it, charged × unused share, credited
-- whether or not it was paid (⚑ 1). Its snapshot (the quote's) carries the
-- staff's choice under "rental_change", a key readers take off before
-- readSnapshot(), which knows a quote's keys only: "option" (remainder,
-- prorated, no_charge or manual, as the shop allows; "manual_reason" with a
-- manual amount) and, for a total below 0 (a cheaper bike), "leftover"
-- (credit, refund or no_charge, as the shop allows; a refund is then
-- recorded with record_refund(), by whoever may refund). The deposit is never moved
-- (decision 37): a difference between the bikes' deposits is shown, not
-- charged.
-- A long rental's later periods not yet started are re-priced for the new
-- bike (Mark, 1 Dec 2026): "replace" names every charge holding one of this
-- rental's period lines from the end of the swapped period on, as the
-- caller saw it (replace_charges(): one without money voided, one with money
-- kept with a difference beside it), and "charges" are the new bike's
-- period charges (each due at its start) and those differences. The old
-- bike's later lines kept (with money) are closed at the swap.
-- "No charge" as the leftover means a charge of 0; a charge below 0 is kept
-- as credit or refunded (review of PR 102); "refund_due" in the answer.
-- p_request: { "unit_id", "was_unit_id", "at" (optional, now), "repair"
--              (optional), "charge", "replace", "charges" }
-- Reasons: not_found, not_booked, not_out, rental_overdue (return it first),
-- in_the_future, before_pickup, same_unit, unit_not_found, wrong_location,
-- unit_not_active, unit_taken, unit_twice, not_allowed (an option or leftover
-- the shop does not allow), unit_busy (the old bike's row is busy),
-- charges_changed (the later periods are not what was priced),
-- later_periods_needed, no_later_periods (charges with nothing to replace),
-- try_again.
create function platform.swap_rental_unit(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_id uuid,
  p_request jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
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
  v_closed uuid[];
  v_extras uuid[];
  v_periods integer := 0;
  v_total bigint;
  v_later uuid[];
  v_reason text;
  v_credit bigint;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null or p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('unit_id', 'was_unit_id', 'at', 'repair', 'charge', 'charges', 'replace') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_new_unit := platform_private.json_uuid(p_request, 'unit_id', 'invalid_request');
  v_was_unit := platform_private.json_uuid(p_request, 'was_unit_id', 'invalid_request');
  v_sent_at := platform_private.json_time(p_request, 'at', 'invalid_request');
  if p_request ? 'repair' and jsonb_typeof(p_request -> 'repair') not in ('boolean', 'null') then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_repair := coalesce((p_request ->> 'repair')::boolean, false);
  v_charge := p_request -> 'charge';
  if v_new_unit is null or v_was_unit is null or jsonb_typeof(v_charge) is distinct from 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_new_unit = v_was_unit then
    return jsonb_build_object('ok', false, 'reason', 'same_unit');
  end if;
  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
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
  -- The later periods re-issued for the new bike (Mark, 1 Dec 2026): their
  -- shape as store_charges() and replace_charges() take them; each new
  -- period charge due at its period's start.
  perform platform_private.edit_charges(p_tenant_id, p_order_id, p_request, array['period', 'difference']);
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_request -> 'charges', '[]'::jsonb)) c
    where c.value ->> 'kind' = 'period' and (
      platform_private.json_time(c.value, 'due_at', 'invalid_charge') is null
      or platform_private.json_time(c.value, 'due_at', 'invalid_charge') is distinct from (
        select min((e.value ->> 'period_start')::timestamptz)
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
  -- period holds the swap time, on a charge that is not void. The swap's
  -- new period line runs to its end; its credit line names the old bike.
  select l.id, l.period_end into v_period
  from platform.order_lines l
  join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
  where l.rental_id = p_rental_id and l.kind = 'period' and l.closed_at is null
    and l.period_start <= v_at and l.period_end > v_at
  order by l.period_start desc, l.id
  limit 1;
  for v_line in select e.value from jsonb_array_elements(v_charge -> 'lines') e loop
    if coalesce(platform_private.json_whole(v_line, 'rental', 'invalid_charge'), -1) <> 0
      or v_line ->> 'kind' not in ('period', 'credit')
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    if v_line ->> 'kind' = 'period' then
      v_periods := v_periods + 1;
      if platform_private.json_uuid(v_line, 'product_id', 'invalid_charge') is distinct from v_unit.product_id
        or platform_private.json_time(v_line, 'period_start', 'invalid_charge') is distinct from v_at
        or platform_private.json_time(v_line, 'period_end', 'invalid_charge')
          is distinct from coalesce(v_period.period_end, v_rental.ends_at)
      then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
    elsif platform_private.json_uuid(v_line, 'product_id', 'invalid_charge') is distinct from v_old.product_id
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
  end loop;
  if v_periods <> 1 then
    raise exception 'invalid_charge' using errcode = '22023';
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
      order by l.period_start desc, l.id
      limit 1
    ) is distinct from v_period.id
  then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  -- Overdue by now: the end has passed while the call waited.
  if v_rental.ends_at <= clock_timestamp() then
    return jsonb_build_object('ok', false, 'reason', 'rental_overdue');
  end if;
  -- A long rental's later periods, not yet started, are re-priced for the
  -- new bike (Mark, 1 Dec 2026): the call names every charge that holds one
  -- of this rental's period lines starting at or after the end of the period
  -- the swap falls in, each as the caller saw it ("replace"; one with money
  -- stays beside a difference, one without is voided), and sends their new
  -- charges ("charges"). Checked under the order's row: charges_changed
  -- when the order's charges are not what the caller priced from.
  select coalesce(array_agg(distinct c.id order by c.id), '{}') into v_later
  from platform.order_charges c
  join platform.order_lines l on l.charge_id = c.id
  where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status <> 'void'
    and l.rental_id = p_rental_id and l.kind = 'period' and l.closed_at is null
    and l.period_start >= coalesce(v_period.period_end, v_rental.ends_at);
  if v_later is distinct from (
    select coalesce(array_agg(distinct (e.value ->> 'charge_id')::uuid order by (e.value ->> 'charge_id')::uuid), '{}')
    from jsonb_array_elements(coalesce(p_request -> 'replace', '[]'::jsonb)) e
  ) then
    return jsonb_build_object('ok', false, 'reason', 'charges_changed');
  end if;
  if cardinality(v_later) > 0
    and jsonb_array_length(coalesce(p_request -> 'charges', '[]'::jsonb)) = 0
  then
    return jsonb_build_object('ok', false, 'reason', 'later_periods_needed');
  end if;
  -- Nothing to re-issue, nothing to charge: "charges" come only with the
  -- later periods they replace (re-check of PR 102).
  if cardinality(v_later) = 0
    and jsonb_array_length(coalesce(p_request -> 'charges', '[]'::jsonb)) > 0
  then
    return jsonb_build_object('ok', false, 'reason', 'no_later_periods');
  end if;
  v_reason := platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', true);
  if v_reason is not null then
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;

  -- The unit rows, in id order: the old bike's for no key update without
  -- waiting when it goes into repair (§4.3), else key share.
  begin
    if v_repair then
      if v_was_unit < v_new_unit then
        perform 1 from platform.units u where u.id = v_was_unit for no key update nowait;
        perform 1 from platform.units u where u.id = v_new_unit for key share;
      else
        perform 1 from platform.units u where u.id = v_new_unit for key share;
        perform 1 from platform.units u where u.id = v_was_unit for no key update nowait;
      end if;
    else
      perform 1 from platform.units u
      where u.id in (v_was_unit, v_new_unit) order by u.id for key share;
    end if;
  exception
    when lock_not_available then
      return jsonb_build_object('ok', false, 'reason', 'unit_busy');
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

  -- 5. Write: the rental, the reservations, the blocks, the old bike, then
  -- the charge and the closed period.
  begin
    perform 1 from platform.rentals n where n.id = p_rental_id for no key update;
    select coalesce(array_agg(r.id order by r.id), '{}') into v_extras
    from platform.reservations r
    where r.parent_id = v_old.id and r.state in ('held', 'reserved', 'out');
    perform 1 from platform.reservations r
    where r.id = v_old.id or r.id = any (v_extras)
    order by r.id
    for update;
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

    -- The later periods with no money go first (re-check of PR 102): the
    -- swap charge's credit is applied as soon as it is stored, oldest due
    -- first, and must never land on a charge about to be replaced. Checked
    -- again as it writes; any refusal is raised, so the whole swap is undone.
    v_reason := platform_private.replace_charges(
      p_tenant_id, p_order_id, p_request -> 'replace', true, true);
    if v_reason is not null then
      raise exception '%', v_reason using errcode = 'P0001';
    end if;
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
    -- The later periods: the new bike's charges (and a difference beside
    -- each one with money) stored; the old bike's later lines that stay
    -- (with money) are closed at the swap.
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, p_request -> 'charges',
      platform_private.order_rental_ids(p_tenant_id, p_order_id),
      cardinality(platform_private.order_rental_ids(p_tenant_id, p_order_id)), true,
      array['period', 'difference']);
    update platform.order_lines l set closed_at = v_at
    from platform.order_charges c
    where c.id = l.charge_id and c.status <> 'void' and c.id = any (v_later)
      and l.rental_id = p_rental_id and l.kind = 'period' and l.closed_at is null;

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'swap', null,
      jsonb_build_object(
        'rental_id', p_rental_id, 'at', v_at, 'from_unit_id', v_was_unit, 'to_unit_id', v_new_unit,
        'from_reservation_id', v_old.id, 'to_reservation_id', v_new_res, 'repair', v_repair,
        'option', v_option, 'leftover', v_leftover, 'charge_id', v_charge_id,
        'total', (v_charge ->> 'total'), 'closed_line_ids', to_jsonb(coalesce(v_closed, '{}'))));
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

revoke all on function platform.swap_rental_unit(uuid, uuid, uuid, jsonb) from public, anon;
grant execute on function platform.swap_rental_unit(uuid, uuid, uuid, jsonb)
  to authenticated, service_role;
alter function platform.swap_rental_unit(uuid, uuid, uuid, jsonb) set lock_timeout = '6s';

-- 8. return_early --------------------------------------------------------------------------------
-- return_early(): a rental that is out comes back before its booked end,
-- with its extras that are out (plan §6.3; products-redesign §9.19 "Early
-- return", a swap to nothing). As return_rental() for the stock: each block
-- ends at the return time plus its after-buffer, clipped; the reservations
-- are returned and the rentals carry the recorded time, so revert_return()
-- undoes it. The billed periods it leaves unused are closed there
-- (closed_at): the one it falls in, and any that start after it.
--
-- The money (§6.3, stage 4 left it for here) is @mango/core's (earlyReturn),
-- in one 'early_return' charge of 'credit' lines (0 or below): the unused
-- part of each period it closes, **charged × unused share, credited whether
-- or not it was paid: ⚑ 1's rule for a swap, chosen for early returns too
-- (an early return is a swap to nothing, decision 26; with credit applied
-- automatically, ⚑ 4, an unpaid customer then owes only the time used, as a
-- paid one does)**. Its snapshot's "rental_change" says what happens to it
-- ("leftover": credit, refund or no_charge, as the shop allows) with the
-- inputs it was worked out from (§5.3: stored, never recomputed); under
-- no_charge the charge is 0. A credit pays the order's open charges first (§6.4); what is
-- left is the customer's credit, refunded with record_refund() by whoever
-- may refund (staff without staff_can_refund leave it for a manager, §3.10):
-- the answer's "refund_due" says how much, when the choice was refund.
-- p_request: { "returned_at" (optional, now), "charge" }
-- Reasons: not_found, not_booked, not_out, in_the_future, before_pickup,
-- not_early (the booked end has passed: return_rental()), not_allowed (a
-- leftover the shop does not allow), try_again.
create function platform.return_early(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_id uuid,
  p_request jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'work');
  v_key text;
  v_sent_at timestamptz;
  v_charge jsonb;
  v_line jsonb;
  v_leftover text;
  v_rentals uuid[];
  v_target uuid[];
  v_units uuid[];
  v_locked uuid[];
  v_status text;
  v_currency text;
  v_main record;
  v_now timestamptz;
  v_at timestamptz;
  v_index bigint;
  v_block record;
  v_end timestamptz;
  v_clipped uuid[] := '{}';
  v_before uuid[];
  v_charge_id uuid;
  v_return_id uuid := gen_random_uuid();
  v_closed uuid[];
  v_credit bigint;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null or p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('returned_at', 'charge') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_sent_at := platform_private.json_time(p_request, 'returned_at', 'invalid_request');
  v_charge := p_request -> 'charge';
  if jsonb_typeof(v_charge) is distinct from 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
  perform platform_private.store_charges(
    p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_charge), null, 200, false,
    array['early_return']);
  v_leftover := v_charge -> 'snapshot' -> 'rental_change' ->> 'leftover';
  if v_leftover is null
    or v_leftover not in ('credit', 'refund', 'no_charge')
    or platform_private.json_int(v_charge, 'total', 'invalid_charge') > 0
    -- "No charge": the shop keeps the unused part, so the charge is 0
    -- (review of PR 102).
    or (v_leftover = 'no_charge' and platform_private.json_int(v_charge, 'total', 'invalid_charge') <> 0)
    or exists (
      select 1 from jsonb_array_elements(coalesce(v_charge -> 'lines', '[]'::jsonb)) e
      where e.value ->> 'kind' <> 'credit')
  then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;
  if not platform_private.rental_change_allowed(p_tenant_id, 'leftover', v_leftover) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if not exists (
    select 1 from platform.rentals n
    where n.id = p_rental_id and n.tenant_id = p_tenant_id and n.order_id = p_order_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- 1. Unlocked: the rental and its extras that are out, the named one
  -- first, then the extras by position (the charge's line indexes).
  select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
  into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
    and (n.id = p_rental_id or n.parent_rental_id = p_rental_id)
    and exists (select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'out');

  -- 2. Locks: products and places, then the units of the blocks it ends.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select coalesce(array_agg(r.id order by r.id), '{}') into v_target
  from platform.reservations r
  where r.rental_id = any (v_rentals) and r.state = 'out';
  select coalesce(array_agg(distinct b.unit_id), '{}') into v_units
  from platform.unit_blocks b where b.reservation_id = any (v_target);
  perform platform_private.lock_units(v_units);

  -- 3. The order's row; settle a run-out hold.
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());

  -- 4. Read again.
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select o.status into v_status from platform.orders o where o.id = p_order_id;
  if v_status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_booked');
  end if;
  if v_rentals is distinct from (
    select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
    from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
      and (n.id = p_rental_id or n.parent_rental_id = p_rental_id)
      and exists (
        select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'out')
  ) or v_target is distinct from (
    select coalesce(array_agg(r.id order by r.id), '{}') from platform.reservations r
    where r.rental_id = any (v_rentals) and r.state = 'out'
  ) or v_units is distinct from (
    select coalesce(array_agg(distinct b.unit_id), '{}')
    from platform.unit_blocks b where b.reservation_id = any (v_target)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if p_rental_id <> all (v_rentals) then
    return jsonb_build_object('ok', false, 'reason', 'not_out');
  end if;

  select n.ends_at, n.picked_up_at into v_main from platform.rentals n where n.id = p_rental_id;
  v_now := clock_timestamp();
  v_at := coalesce(v_sent_at, v_now);
  if v_at > v_now then
    return jsonb_build_object('ok', false, 'reason', 'in_the_future');
  end if;
  if exists (
    select 1 from platform.rentals n
    where n.id = any (v_rentals) and n.picked_up_at is not null and n.picked_up_at > v_at
  ) then
    return jsonb_build_object('ok', false, 'reason', 'before_pickup');
  end if;
  if v_at >= v_main.ends_at then
    return jsonb_build_object('ok', false, 'reason', 'not_early');
  end if;
  -- Each credit line takes back part of a period of one of the rentals
  -- returned, from the return time on.
  for v_line in select e.value from jsonb_array_elements(coalesce(v_charge -> 'lines', '[]'::jsonb)) e loop
    v_index := platform_private.json_whole(v_line, 'rental', 'invalid_charge');
    if v_index is null or v_index >= cardinality(v_rentals)
      or platform_private.json_time(v_line, 'period_start', 'invalid_charge') < v_at
      or platform_private.json_time(v_line, 'period_end', 'invalid_charge') > (
        select n.ends_at from platform.rentals n where n.id = v_rentals[v_index + 1])
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
  end loop;

  perform 1 from platform.units u where u.id = any (v_units) order by u.id for key share;

  -- 5. Write: rentals, reservations, blocks, then the charge.
  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_target) order by r.id for update;

    for v_block in
      select b.id, b.unit_id, b.period, upper(r.block_period) - r.ends_at as buffer_after
      from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      where b.reservation_id = any (v_target)
      order by hashtext(b.unit_id::text), b.unit_id
    loop
      v_end := platform_private.block_end_at(v_block.id, v_at, v_block.buffer_after);
      if v_end < v_at + v_block.buffer_after then
        v_clipped := v_clipped || v_block.unit_id;
      end if;
      if upper_inf(v_block.period) or v_end <> upper(v_block.period) then
        update platform.unit_blocks b set period = tstzrange(lower(b.period), v_end, '[)')
        where b.id = v_block.id;
      end if;
    end loop;
    update platform.reservations r set state = 'returned' where r.id = any (v_target);

    select coalesce(array_agg(c.id), '{}') into v_before
    from platform.order_charges c where c.tenant_id = p_tenant_id and c.order_id = p_order_id;
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_charge), v_rentals,
      cardinality(v_rentals), true, array['early_return']);
    select c.id into v_charge_id
    from platform.order_charges c
    where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.id <> all (v_before);

    -- The billed periods left unused: closed at the return time
    -- (revert_return() opens them again by that time).
    with closed as (
      update platform.order_lines l set closed_at = v_at
      from platform.order_charges c
      where c.id = l.charge_id and c.status <> 'void' and l.rental_id = any (v_rentals)
        and l.kind in ('period', 'extra') and l.closed_at is null and l.period_end > v_at
      returning l.id
    )
    select coalesce(array_agg(closed.id order by closed.id), '{}') into v_closed from closed;

    update platform.rentals n
    set returned_at = v_at, returned_by = platform_private.app_uid(),
      return_id = v_return_id, return_charge_id = v_charge_id
    where n.id = any (v_rentals);

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'return_early', null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_target),
        'returned_at', v_at, 'charge_id', v_charge_id, 'leftover', v_leftover,
        'total', (v_charge ->> 'total'), 'closed_line_ids', to_jsonb(v_closed),
        'clipped_unit_ids', to_jsonb(v_clipped)));
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  v_credit := ((platform_private.order_money_core(p_tenant_id, p_order_id)) ->> 'credit')::bigint;
  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id),
    'rental_ids', to_jsonb(v_rentals), 'returned_at', v_at, 'charge_id', v_charge_id,
    'clipped_unit_ids', to_jsonb(v_clipped),
    'refund_due', case when v_leftover = 'refund'
      then least(v_credit, -platform_private.json_int(v_charge, 'total', 'invalid_charge'))
      else 0 end);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.return_early(uuid, uuid, uuid, jsonb) from public, anon;
grant execute on function platform.return_early(uuid, uuid, uuid, jsonb)
  to authenticated, service_role;
alter function platform.return_early(uuid, uuid, uuid, jsonb) set lock_timeout = '6s';

-- 9. edit_return_time ----------------------------------------------------------------------------
-- edit_return_time(): the recorded return time of a returned rental (and
-- the extras returned with it) corrected, with a reason (plan §6.3,
-- decision 7; staff_can_edit_return_time, §3.10). Until the order is
-- archived; never in the future, never before a pickup. A signed-in
-- person's only: a correction, as a revert is (never the server). It
-- recalculates the late charge and never moves a block (the time is in the
-- past, §6.3):
--   * the return's late charge holds no money: it is voided, and the new
--     one (or the waiver, or none when the new time is not late) takes its
--     place as the return's charge;
--   * it holds money (a payment, or credit applied to it: stage 4's trap,
--     §14): it stays, and the change is a 'difference' charge beside it,
--     below 0 when it is a credit (chargeDifference in @mango/core). The
--     return then counts what its late charges come to (rentals.
--     late_charged), so a second edit is a difference from that.
-- The late charge is priced by @mango/core with the new time, in
-- return_rental()'s shape and rules (each line from its rental's end to the
-- new time); a waiver needs staff_can_waive_late_charge.
-- An early return's time is not edited here (its credit is priced from the
-- time): revert it and return it again.
-- p_request: { "returned_at", "was_returned_at" (as the caller read it),
--              "reason", "late_charge", "waive_reason", "difference" }
-- Reasons: not_allowed, not_found, not_returned, not_booked (archived or
-- not booked), early_return, in_the_future, before_pickup, unchanged,
-- late_charge_needed (with "late_from"), not_late, difference_needed (with
-- "amount"), try_again.
create function platform.edit_return_time(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_id uuid,
  p_request jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_key text;
  v_at timestamptz;
  v_was timestamptz;
  v_reason text;
  v_charge jsonb;
  v_waive text;
  v_difference jsonb;
  v_main record;
  v_rentals uuid[];
  v_status text;
  v_currency text;
  v_grace integer;
  v_late boolean;
  v_line jsonb;
  v_index bigint;
  v_old record;
  v_old_amount bigint;
  v_new_amount bigint;
  v_money boolean;
  v_before uuid[];
  v_new_id uuid;
begin
  if platform_private.app_role() is not distinct from 'service_role'
    or not platform_private.has_role(p_tenant_id, platform_private.booking_roles('orders'))
    or not platform_private.staff_may(p_tenant_id, 'edit_return_time')
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_order_id is null or p_rental_id is null or p_request is null
    or jsonb_typeof(p_request) <> 'object'
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in (
      'returned_at', 'was_returned_at', 'reason', 'late_charge', 'waive_reason', 'difference')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_at := platform_private.json_time(p_request, 'returned_at', 'invalid_request');
  v_was := platform_private.json_time(p_request, 'was_returned_at', 'invalid_request');
  v_reason := btrim(p_request ->> 'reason');
  if v_at is null or v_was is null or jsonb_typeof(p_request -> 'reason') is distinct from 'string'
    or length(v_reason) not between 1 and 500
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if p_request ? 'late_charge' and jsonb_typeof(p_request -> 'late_charge') <> 'null' then
    v_charge := p_request -> 'late_charge';
  end if;
  if p_request ? 'waive_reason' and jsonb_typeof(p_request -> 'waive_reason') <> 'null' then
    v_waive := btrim(p_request ->> 'waive_reason');
    if jsonb_typeof(p_request -> 'waive_reason') <> 'string'
      or length(v_waive) not between 1 and 500 or v_charge is not null
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  if p_request ? 'difference' and jsonb_typeof(p_request -> 'difference') <> 'null' then
    v_difference := p_request -> 'difference';
  end if;
  select t.currency, t.late_return_grace_minutes into v_currency, v_grace
  from platform.tenants t where t.id = p_tenant_id;
  if v_charge is not null then
    if jsonb_typeof(v_charge) <> 'object' or v_charge ->> 'kind' is distinct from 'late_return'
      or coalesce(platform_private.json_whole(v_charge, 'total', 'invalid_charge'), 0) <= 0
      or coalesce(platform_private.json_whole(v_charge, 'deposit', 'invalid_charge'), 0) <> 0
      or jsonb_typeof(v_charge -> 'lines') is distinct from 'array'
      or jsonb_array_length(v_charge -> 'lines') = 0
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_charge), null, 200, false,
      array['late_return']);
  end if;
  if v_difference is not null then
    if jsonb_typeof(v_difference) <> 'object' or v_difference ->> 'kind' is distinct from 'difference' then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_difference), null, 200, false,
      array['difference']);
  end if;
  if not exists (
    select 1 from platform.orders o where o.id = p_order_id and o.tenant_id = p_tenant_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- The order's row: the only lock (§4.3). Everything is read under it.
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  select o.status into v_status from platform.orders o where o.id = p_order_id;
  select n.return_id, n.return_charge_id, n.returned_at, n.ends_at, n.status, n.late_charged
  into v_main
  from platform.rentals n
  where n.id = p_rental_id and n.tenant_id = p_tenant_id and n.order_id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_main.return_id is null or v_main.status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_returned');
  end if;
  if v_status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_booked');
  end if;
  if v_main.returned_at is distinct from v_was then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  -- The rentals that return wrote, as return_rental() ordered them: the one
  -- named first, then the extras by position (the late charge's indexes).
  select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
  into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.return_id = v_main.return_id;
  select c.id, c.kind, c.status, c.total,
    -- Money on it, as revert_return() counts it: a credit charge set against
    -- it (a credit_applied row) is not money (review of PR 102).
    coalesce((
      select sum(a.amount)
      from platform.payment_allocations a
      join platform.payments f on f.id = a.payment_id and f.kind <> 'credit_applied'
      where a.charge_id = c.id), 0) as held
  into v_old
  from platform.order_charges c where c.id = v_main.return_charge_id;
  if v_old.kind = 'early_return' then
    return jsonb_build_object('ok', false, 'reason', 'early_return');
  end if;
  if v_at > clock_timestamp() then
    return jsonb_build_object('ok', false, 'reason', 'in_the_future');
  end if;
  if exists (
    select 1 from platform.rentals n
    where n.id = any (v_rentals) and n.picked_up_at is not null and n.picked_up_at > v_at
  ) then
    return jsonb_build_object('ok', false, 'reason', 'before_pickup');
  end if;
  if v_at = v_main.returned_at then
    return jsonb_build_object('ok', false, 'reason', 'unchanged');
  end if;

  v_late := v_at > v_main.ends_at + make_interval(mins => v_grace);
  if not v_late and (v_charge is not null or v_waive is not null) then
    return jsonb_build_object('ok', false, 'reason', 'not_late');
  end if;
  if v_late and v_waive is not null and not platform_private.staff_may(p_tenant_id, 'waive_late_charge')
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if v_late and v_charge is null and v_waive is null then
    return jsonb_build_object(
      'ok', false, 'reason', 'late_charge_needed',
      'late_from', v_main.ends_at + make_interval(mins => v_grace), 'ends_at', v_main.ends_at);
  end if;
  if v_waive is not null then
    v_charge := jsonb_build_object(
      'kind', 'late_return',
      'priced_at', platform_private.json_time_text(v_at),
      'total', 0, 'tax_total', 0, 'rate_groups', '[]'::jsonb, 'lines', '[]'::jsonb,
      'snapshot', jsonb_build_object(
        'waived', true, 'reason', v_waive,
        'period_start', platform_private.json_time_text(v_main.ends_at),
        'period_end', platform_private.json_time_text(v_at)));
  elsif v_charge is not null then
    for v_line in select e.value from jsonb_array_elements(v_charge -> 'lines') e loop
      v_index := platform_private.json_whole(v_line, 'rental', 'invalid_charge');
      if v_line ->> 'kind' not in ('period', 'extra')
        or v_index is null or v_index >= cardinality(v_rentals)
        or platform_private.json_time(v_line, 'period_end', 'invalid_charge') is distinct from v_at
        or platform_private.json_time(v_line, 'period_start', 'invalid_charge') is distinct from (
          select n.ends_at from platform.rentals n where n.id = v_rentals[v_index + 1])
      then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
    end loop;
  end if;

  -- What the return's late charges come to now, and with the new time.
  -- Once a difference was stored beside the late charge (late_charged set),
  -- every later edit is a difference too, whatever the charge holds now: a
  -- refund off the late charge must not leave the difference behind when the
  -- charge is voided (review of PR 102).
  v_money := v_main.late_charged is not null
    or (v_old.id is not null and v_old.status <> 'void' and v_old.held <> 0);
  v_old_amount := coalesce(
    v_main.late_charged, case when v_old.id is not null and v_old.status <> 'void' then v_old.total end, 0);
  v_new_amount := coalesce(platform_private.json_int(v_charge, 'total', 'invalid_charge'), 0);
  if v_money then
    if v_new_amount = v_old_amount then
      if v_difference is not null then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
    elsif v_difference is null
      or platform_private.json_int(v_difference, 'total', 'invalid_charge')
        is distinct from v_new_amount - v_old_amount
    then
      return jsonb_build_object(
        'ok', false, 'reason', 'difference_needed', 'amount', v_new_amount - v_old_amount);
    end if;
  elsif v_difference is not null then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;

  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    select coalesce(array_agg(c.id), '{}') into v_before
    from platform.order_charges c where c.tenant_id = p_tenant_id and c.order_id = p_order_id;
    if v_money then
      if v_difference is not null then
        perform platform_private.store_charges(
          p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_difference), v_rentals,
          cardinality(v_rentals), true, array['difference']);
      end if;
      update platform.rentals n set returned_at = v_at, late_charged = v_new_amount
      where n.id = any (v_rentals);
    else
      update platform.order_charges c set status = 'void'
      where c.id = v_old.id and c.status = 'open';
      if v_charge is not null then
        perform platform_private.store_charges(
          p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_charge), v_rentals,
          cardinality(v_rentals), true, array['late_return']);
      end if;
      select c.id into v_new_id
      from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.id <> all (v_before);
      update platform.rentals n
      set returned_at = v_at, return_charge_id = v_new_id, late_charged = null
      where n.id = any (v_rentals);
    end if;
    if v_money and v_difference is not null then
      select c.id into v_new_id
      from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.id <> all (v_before);
    end if;

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'edit_return_time', null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'was_returned_at', v_main.returned_at,
        'returned_at', v_at, 'reason', v_reason, 'late', v_late,
        'waived', v_waive is not null, 'waive_reason', v_waive,
        'voided_charge_id', case when not v_money then v_old.id end,
        'charge_id', v_new_id, 'with_money', v_money));
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id),
    'rental_ids', to_jsonb(v_rentals), 'returned_at', v_at, 'late', v_late,
    'charge_id', v_new_id, 'with_money', v_money);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.edit_return_time(uuid, uuid, uuid, jsonb)
  from public, anon, service_role;
grant execute on function platform.edit_return_time(uuid, uuid, uuid, jsonb) to authenticated;
alter function platform.edit_return_time(uuid, uuid, uuid, jsonb) set lock_timeout = '6s';

-- 10. revert_return ------------------------------------------------------------------------------
-- As stage 4 left it (guard above), and four things more (§14, stage 4):
-- a reservation a swap closed is left returned (only the rental's own
-- return is undone); an early return's closed periods are opened again
-- with its credit charge voided (refused, as any return, when that charge
-- holds money: credit applied from it); a return whose time was edited with
-- money moved is refused charge_has_money; and a credit charge set
-- against the return's charge (a credit_applied row, not money) no longer
-- counts as money on it.
create or replace function platform.revert_return(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'revert');
  v_main record;
  v_rentals uuid[];
  v_target uuid[];
  v_locked uuid[];
  v_units uuid[];
  v_status text;
  v_block record;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  select n.return_id, n.return_charge_id, n.status, n.returned_at, n.late_charged into v_main
  from platform.rentals n
  where n.id = p_rental_id and n.tenant_id = p_tenant_id and n.order_id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_main.return_id is null or v_main.status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_returned');
  end if;

  -- 1. Unlocked: what that return wrote.
  select coalesce(array_agg(n.id order by n.id), '{}') into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.return_id = v_main.return_id;
  select coalesce(array_agg(r.id order by r.id), '{}') into v_target
  from platform.reservations r
  where r.rental_id = any (v_rentals) and r.state = 'returned' and r.swapped_at is null;

  -- 2. Locks: the order's live rows and the ones it makes live again.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, v_target, '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select coalesce(array_agg(distinct b.unit_id), '{}') into v_units
  from platform.unit_blocks b where b.reservation_id = any (v_target);
  perform platform_private.lock_units(v_units);

  -- 3. The order's row; settle a run-out hold.
  perform 1 from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id
  for no key update;
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());

  -- 4. Read again.
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select o.status into v_status from platform.orders o where o.id = p_order_id;
  if v_status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_booked');
  end if;
  -- The return as it stands under the order's row: another revert and
  -- return in between would have given it another id.
  if (select n.return_id from platform.rentals n where n.id = p_rental_id)
      is distinct from v_main.return_id
    or (select n.return_charge_id from platform.rentals n where n.id = p_rental_id)
      is distinct from v_main.return_charge_id
    -- Its status too: read before the locks (cancel_rental, stage 5, will
    -- cancel a rental under this same row; review of PR 94).
    or (select n.status from platform.rentals n where n.id = p_rental_id)
      is distinct from 'booked'
  then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if v_rentals is distinct from (
    select coalesce(array_agg(n.id order by n.id), '{}') from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.return_id = v_main.return_id
  ) or v_target is distinct from (
    select coalesce(array_agg(r.id order by r.id), '{}') from platform.reservations r
    where r.rental_id = any (v_rentals) and r.state = 'returned' and r.swapped_at is null
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if cardinality(v_target) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'not_returned');
  end if;
  -- Money on the return's charge: refused, nothing written. So is a return
  -- whose time was edited with money moved (a difference beside the charge,
  -- stage 6).
  if v_main.late_charged is not null then
    return jsonb_build_object('ok', false, 'reason', 'charge_has_money');
  end if;
  if v_main.return_charge_id is not null and exists (
    select 1 from platform.order_charges c
    where c.id = v_main.return_charge_id and c.status <> 'void'
  ) and coalesce((
    select sum(a.amount)
    from platform.payment_allocations a
    -- A credit charge set against it (credit_applied: not money, §6.4) is
    -- not money on it: the void undoes that row and the credit is back
    -- (stage 6; an early return's own credit, applied to an unpaid charge).
    join platform.payments f on f.id = a.payment_id and f.kind <> 'credit_applied'
    where a.charge_id = v_main.return_charge_id
  ), 0) <> 0 then
    return jsonb_build_object('ok', false, 'reason', 'charge_has_money');
  end if;

  perform 1 from platform.units u where u.id = any (v_units) order by u.id for key share;

  -- 5. Write: rentals, reservations, blocks, then the charge.
  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_target) order by r.id for update;

    -- Each block back to the booked end (the reservation's block_period,
    -- kept in step by extend_rental()). A reservation a swap closed is not
    -- among them: it stays returned (§14, stage 4).
    -- Longer than now: the guard refuses it on a unit no longer in the
    -- fleet, and the exclusion constraint if the time was booked since.
    for v_block in
      select b.id, upper(r.block_period) as booked_end, b.period
      from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      where b.reservation_id = any (v_target)
      order by hashtext(b.unit_id::text), b.unit_id
    loop
      if upper_inf(v_block.period) or upper(v_block.period) <> v_block.booked_end then
        update platform.unit_blocks b
        set period = tstzrange(lower(b.period), v_block.booked_end, '[)')
        where b.id = v_block.id;
      end if;
    end loop;

    update platform.reservations r set state = 'out' where r.id = any (v_target);
    -- An early return's closed periods open again (they were closed at its
    -- time, stage 6).
    if exists (
      select 1 from platform.order_charges c
      where c.id = v_main.return_charge_id and c.kind = 'early_return'
    ) then
      update platform.order_lines l set closed_at = null
      where l.rental_id = any (v_rentals) and l.closed_at = v_main.returned_at;
    end if;
    update platform.rentals n
    set returned_at = null, returned_by = null, return_id = null, return_charge_id = null,
      late_charged = null
    where n.id = any (v_rentals);
    -- The return's charge, voided (it holds no money: checked above). The
    -- credit trigger runs and finds nothing to release.
    update platform.order_charges c set status = 'void'
    where c.id = v_main.return_charge_id and c.status = 'open';

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'revert_return', null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_target),
        'voided_charge_id', v_main.return_charge_id));
  exception
    when exclusion_violation then
      return jsonb_build_object('ok', false, 'reason', 'unit_taken');
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id),
    'rental_ids', to_jsonb(v_rentals), 'voided_charge_id', v_main.return_charge_id);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;
alter function platform.revert_return(uuid, uuid, uuid) set lock_timeout = '6s';
