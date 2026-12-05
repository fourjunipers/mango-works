-- Issue 122 (Fable's re-check of PR 116): the returning-customer discount's
-- flag on a draft that holds a payment (docs/phase-3-plan.md §5.1).
--
-- While an order is a draft, every re-price decides the bigger discount
-- again and stores returning_discount_at_booking from that decision
-- (20261209000100). On a draft that holds a payment the paid charge stays,
-- with its old snapshot and old flag, and a difference charge is written
-- beside it, so the new decision was kept only in the difference charge,
-- which no reader read. After Reserve the flag could stay true (a coupon
-- that won on the draft) or false (a customer who became returning).
--
-- From this change repriceBooking() (apps/platform/lib/order-changes.ts)
-- writes the flag at the top of every difference charge's snapshot
-- (snapshot -> 'returning_discount_at_booking', a boolean). The newest
-- open difference that has it decides; without one, the rule of
-- 20261209000100 stands (an open booking, month or addition charge that
-- took it). A difference without the flag (a swap's later month, a late
-- charge) says nothing: its quote's flag is that edit's, not the
-- booking's. tookReturningDiscountAtBooking() in the app reads the same.
--
-- No backfill. A difference written before this change has no flag of its
-- own, and its quote can't be told apart from a swap's later month by its
-- shape; a charge's snapshot can't be changed after insert
-- (order_charges_guard). A wrong flag can only exist where the PR 116 app
-- re-priced a draft holding a payment and changed the decision, on a
-- database with 20261209000100: never live (it doesn't have it and runs the
-- release branch), and on staging only test orders since that push. The
-- PR says how to look for one.
--
-- Reads only, as before: stable, no lock, granted to nobody (case 5's
-- swap_order_coupon() calls it as its definer).

create or replace function platform_private.took_returning_discount(p_tenant_id uuid, p_order_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select coalesce(
    -- The newest booking re-price's difference decides (issue 122). Two
    -- written by one re-price carry the same flag.
    (
      select (d.snapshot -> 'returning_discount_at_booking') = 'true'::jsonb
      from platform.order_charges d
      where d.tenant_id = p_tenant_id and d.order_id = p_order_id
        and d.status = 'open' and d.kind = 'difference'
        and jsonb_typeof(d.snapshot) = 'object'
        and jsonb_typeof(d.snapshot -> 'returning_discount_at_booking') = 'boolean'
      order by d.created_at desc, d.id desc
      limit 1
    ),
    exists (
      select 1 from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id
        and c.status = 'open' and c.kind in ('booking', 'period', 'addition')
        and jsonb_typeof(c.snapshot) = 'object'
        and (
          (c.snapshot -> 'returning_discount_at_booking') = 'true'::jsonb
          or (
            c.snapshot -> 'version' = '1'::jsonb
            and jsonb_typeof(c.snapshot -> 'discounts') = 'array'
            and exists (
              select 1 from jsonb_array_elements(c.snapshot -> 'discounts') d
              where d.value ->> 'source' = 'returning_customer'
            )
          )
        )
    )
  );
$function$;

revoke all on function platform_private.took_returning_discount(uuid, uuid)
  from public, anon, authenticated;
