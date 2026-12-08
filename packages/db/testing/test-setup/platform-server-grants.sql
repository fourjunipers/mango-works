-- The new stack's TEST setup (PR 2e), never a migration and never the
-- bootstrap: neon-move-plan.md §8a point 7. Kept in this one file so that
-- PR 2f can turn it, as it stands, into the Neon-only step
-- (supabase/neon-only/), after which the test setup stops running it.
--
-- The 14 price-writing functions are callable by `platform_server` (with the
-- staff member's id as the token's `sub`) and `service_role`, and no longer
-- by `authenticated`. `platform_server` gets USAGE on schema platform and
-- EXECUTE on the 14, nothing more: no table, no sequence, no other function,
-- nothing in platform_private (the functions are security definer and reach
-- platform_private as their owner).
--
-- It may run again: each grant and revoke is a no-op the second time.

grant usage on schema platform to platform_server;

revoke execute on function
  platform.create_order(uuid, jsonb),
  platform.hold_order(uuid, uuid, jsonb),
  platform.reserve_order(uuid, uuid, jsonb),
  platform.save_order(uuid, uuid, jsonb),
  platform.add_to_order(uuid, uuid, jsonb),
  platform.change_rental_dates(uuid, uuid, jsonb),
  platform.cancel_rental(uuid, uuid, uuid, jsonb),
  platform.return_rental(uuid, uuid, uuid, jsonb),
  platform.extend_rental(uuid, uuid, uuid, jsonb),
  platform.swap_rental_unit(uuid, uuid, uuid, jsonb),
  platform.return_early(uuid, uuid, uuid, jsonb),
  platform.edit_return_time(uuid, uuid, uuid, jsonb),
  platform.change_late_charge(uuid, uuid, uuid, jsonb),
  platform.swap_order_coupon(uuid, uuid, jsonb)
from authenticated;

grant execute on function
  platform.create_order(uuid, jsonb),
  platform.hold_order(uuid, uuid, jsonb),
  platform.reserve_order(uuid, uuid, jsonb),
  platform.save_order(uuid, uuid, jsonb),
  platform.add_to_order(uuid, uuid, jsonb),
  platform.change_rental_dates(uuid, uuid, jsonb),
  platform.cancel_rental(uuid, uuid, uuid, jsonb),
  platform.return_rental(uuid, uuid, uuid, jsonb),
  platform.extend_rental(uuid, uuid, uuid, jsonb),
  platform.swap_rental_unit(uuid, uuid, uuid, jsonb),
  platform.return_early(uuid, uuid, uuid, jsonb),
  platform.edit_return_time(uuid, uuid, uuid, jsonb),
  platform.change_late_charge(uuid, uuid, uuid, jsonb),
  platform.swap_order_coupon(uuid, uuid, jsonb)
to platform_server;

-- End check: platform_server can call exactly these 14 functions in
-- platform, holds no other grant, and authenticated can call none of them.
do $check$
declare
  v_names text[] := array[
    'create_order', 'hold_order', 'reserve_order', 'save_order',
    'add_to_order', 'change_rental_dates', 'cancel_rental', 'return_rental',
    'extend_rental', 'swap_rental_unit', 'return_early', 'edit_return_time',
    'change_late_charge', 'swap_order_coupon'];
  v_count int;
begin
  select count(*) into v_count
  from pg_proc p
  where p.pronamespace = 'platform'::regnamespace
    and p.proname = any (v_names)
    and has_function_privilege('platform_server', p.oid, 'execute')
    and not has_function_privilege('authenticated', p.oid, 'execute');
  if v_count <> 14 then
    raise exception 'platform-server-grants: % of the 14 set as wanted', v_count;
  end if;
end
$check$;
