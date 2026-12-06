-- Fable's review of PR 136 (issue 128): a line is taken back only by a
-- credit line on a charge written AFTER the line's own charge.
--
-- A rental's change in force (price_change_rules_for()) leaves out a line
-- that a credit line "took back whole": the same rental, the same period,
-- minus the same amount. Nothing checked that the credit came later. When a
-- price comes back to an earlier value (A, then B, then A again: dates
-- changed and changed back, a coupon put on and taken off, each step beside
-- a paid charge), the credit that took back the first A line has the same
-- period and amount as the newest A line, so every line counted as taken
-- back and the rental had no change in force. The app reads the same rule
-- (apps/platform/lib/price-change-carry.ts: isTakenBack(), changesToCarry()),
-- so it dropped a staff special price with no permission check, Return
-- early credited 0 and a swap found no current period. On main that state
-- could not be reached; PR 136's re-price of a kept credit difference makes
-- it reachable.
--
-- 1. order_charges.seq: the order the charges were written in. created_at
--    can't say it: it is now(), the transaction's start, so every charge one
--    call writes ties (a re-price can write two differences), and a call
--    that started first but waited for the order's row writes charges dated
--    before those of the call it waited for. seq comes from one identity
--    sequence, taken at each insert. Every writer of an order's charges
--    holds the order's row first (lock order, root CLAUDE.md; the
--    charge-writers test), so within an order seq follows the order the
--    charges were written in and never ties. Generated always: no caller
--    sets it. Existing rows are numbered by (created_at, id); the only ties
--    there are one transaction's charges, which never take back each
--    other's lines (a difference takes back lines of charges kept from
--    earlier calls). Phase 3 is not on live; on staging only test orders.
--    The table's grants are unchanged (authenticated reads every column).
-- 2. price_change_rules_for(), re-created from 20261208000100 (its only
--    definition) with one change: the credit's charge has a greater seq
--    than the line's charge. Nothing else in it changes.
--
-- Checked and left alone: no other function matches a credit line against
-- a period line. revert_return() mirrors one charge's lines by charge id;
-- return_early(), swap_rental_unit() and the refund paths read no taken-back
-- rule (swap_rental_unit() picks its billed period with none at all: noted
-- in the PR, separate).

-- 1. order_charges.seq ---------------------------------------------------------------------------
alter table platform.order_charges add column seq bigint;

-- One statement with the table's own triggers off: numbering a row is not a
-- change to the charge (no audit row, no updated_at, no credit run, and
-- order_charges_guard is not asked).
alter table platform.order_charges disable trigger user;
update platform.order_charges c
set seq = n.seq
from (
  select o.id, row_number() over (order by o.created_at, o.id) as seq
  from platform.order_charges o
) n
where n.id = c.id;
alter table platform.order_charges enable trigger user;

alter table platform.order_charges alter column seq set not null;
alter table platform.order_charges alter column seq add generated always as identity;
select setval(
  pg_get_serial_sequence('platform.order_charges', 'seq'),
  coalesce((select max(c.seq) from platform.order_charges c), 0) + 1,
  false);
alter table platform.order_charges add constraint order_charges_seq_key unique (seq);

comment on column platform.order_charges.seq is
  'The order the charges were written in (never ties; within an order, the order of writes under the order''s row). A line is taken back only by a credit on a charge with a greater seq.';

-- 2. price_change_rules_for ----------------------------------------------------------------------
-- As 20261208000100, with the credit's charge written after the line's
-- (tc.seq > c.seq). The comment there stands otherwise: a rental's change
-- in force is read from its most recently written period (or extra) line
-- on a live charge (among p_from_charges when given), leaving out a line a
-- later credit line took back whole.
create or replace function platform_private.price_change_rules_for(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rentals uuid[],
  p_from_charges uuid[],
  p_shorter uuid[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_rules jsonb := '{}'::jsonb;
  v_rental uuid;
  v_source record;
begin
  foreach v_rental in array coalesce(p_rentals, '{}') loop
    select l.override_by, l.override_reason, l.price_change_num, l.price_change_den
    into v_source
    from platform.order_lines l
    join platform.order_charges c on c.id = l.charge_id
    where l.tenant_id = p_tenant_id and l.order_id = p_order_id and l.rental_id = v_rental
      and l.kind in ('period', 'extra')
      and c.status <> 'void'
      and (p_from_charges is null or c.id = any (p_from_charges))
      and not exists (
        select 1 from platform.order_lines t
        join platform.order_charges tc on tc.id = t.charge_id and tc.status <> 'void'
        where t.tenant_id = p_tenant_id and t.order_id = p_order_id
          and t.rental_id = l.rental_id and t.kind = 'credit'
          and t.period_start is not distinct from l.period_start
          and t.period_end is not distinct from l.period_end
          and t.amount = -l.amount
          -- Taken back only by a credit written after the line (Fable's
          -- review of PR 136): a price back where it was (A, B, A) leaves
          -- earlier credits that match the newest line too.
          and tc.seq > c.seq)
    -- The latest written is the one in force (two changes on one rental:
    -- the later; a change dropped later: none).
    order by l.created_at desc, l.id desc
    limit 1;
    if found and v_source.override_by is not null then
      v_rules := v_rules || jsonb_build_object(v_rental::text, jsonb_build_object(
        'num', v_source.price_change_num, 'den', v_source.price_change_den,
        'by', v_source.override_by, 'reason', v_source.override_reason,
        'shorter', v_rental = any (coalesce(p_shorter, '{}'))));
    end if;
  end loop;
  return v_rules;
end;
$function$;
revoke all on function platform_private.price_change_rules_for(uuid, uuid, uuid[], uuid[], uuid[])
  from public, anon, authenticated;
