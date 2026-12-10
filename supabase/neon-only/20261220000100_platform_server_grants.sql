-- Point 7's Neon-only step (neon-move-plan.md §8a point 7, decided D5,
-- 7 Dec 2026; PR 2f). The new stack only, local and Neon: the runner applies
-- it after the baseline and the migrations before it; the Supabase CLI never
-- reads supabase/neon-only, so Supabase keeps authenticated's EXECUTE on the
-- 14 until the cutover. Until PR 2f this was the test setup's grants file
-- (packages/db/testing/test-setup/platform-server-grants.sql), moved here as
-- it stood; the test setup no longer runs it.
--
-- Locks: no table's. GRANT and REVOKE update the catalog rows of schema
-- platform and of the 14 functions, which a concurrent `create or replace`
-- of one of them would also update; the 3-second lock timeout below makes
-- such a wait fail with nothing kept (55P03), and the run can be sent again.
-- No function is created or replaced, so there is no body to check by md5
-- and no EXECUTE to revoke from PUBLIC by name.
--
-- The 14 price-writing functions are callable by `platform_server` (with the
-- staff member's id as the token's `sub`) and `service_role`, and no longer
-- by `authenticated`. `platform_server` gets USAGE on schema platform and
-- EXECUTE on the 14, nothing more: no table, no sequence, no other function,
-- nothing in platform_private (the functions are security definer and reach
-- platform_private as their owner).
--
-- It may run again: each grant and revoke is a no-op the second time.

set local lock_timeout = '3s';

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
-- "No other grant", as price-writers.test.ts checks it: no right on any
-- table, view or sequence in public, platform or platform_private; no USAGE
-- on platform_private; and, beyond what PUBLIC may execute (which everyone
-- may), EXECUTE on these 14 and nothing else in the three schemas.
do $check$
declare
  v_names text[] := array[
    'create_order', 'hold_order', 'reserve_order', 'save_order',
    'add_to_order', 'change_rental_dates', 'cancel_rental', 'return_rental',
    'extend_rental', 'swap_rental_unit', 'return_early', 'edit_return_time',
    'change_late_charge', 'swap_order_coupon'];
  v_count int;
  v_other text;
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

  select string_agg(n.nspname || '.' || c.relname, ', ' order by n.nspname, c.relname) into v_other
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('public', 'platform', 'platform_private')
    and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
    and (case when c.relkind = 'S'
           then has_sequence_privilege('platform_server', c.oid, 'usage, select, update')
           else has_table_privilege('platform_server', c.oid,
                  'select, insert, update, delete, truncate, references, trigger')
             -- A right on one column is no table right (Fable's L2 on PR 168).
             or has_any_column_privilege('platform_server', c.oid,
                  'select, insert, update, references')
         end);
  if v_other is not null then
    raise exception 'platform-server-grants: platform_server holds a right on %', v_other;
  end if;

  if has_schema_privilege('platform_server', 'platform_private', 'usage') then
    raise exception 'platform-server-grants: platform_server has USAGE on platform_private';
  end if;

  select string_agg(n.nspname || '.' || p.proname, ', ' order by n.nspname, p.proname) into v_other
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'platform', 'platform_private')
    and has_function_privilege('platform_server', p.oid, 'execute')
    and has_schema_privilege('platform_server', n.oid, 'usage')
    and not coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
    and not (n.nspname = 'platform' and p.proname = any (v_names));
  if v_other is not null then
    raise exception 'platform-server-grants: platform_server may execute %', v_other;
  end if;
end
$check$;
