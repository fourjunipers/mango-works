-- Extra charges typed by staff, the Neon-only step (20270101002950). The new
-- stack only, local and Neon; the Supabase CLI never reads this folder.
--
-- platform.add_staff_charge() and platform.add_unit_charge() take an amount
-- from the caller, so they join the price-writing functions (neon-move-plan.md
-- §8a point 7): callable by `platform_server` (with the staff member's id as
-- the token's `sub`), no longer by `authenticated`. They were granted to
-- authenticated only, never to service_role: a charge typed by a person has
-- that person's name. platform.void_staff_charge() takes no amount and stays
-- on the member's own token.
--
-- 20261220000100_platform_server_grants.sql is applied and stays as it is;
-- its end check ran when platform_server held the first 14. The end check
-- here restates it for the 16.
--
-- Locks: no table's. GRANT and REVOKE update the two functions' catalog rows;
-- the 3-second lock timeout makes a wait fail with nothing kept (55P03). It
-- may run again: each grant and revoke is a no-op the second time.

set local lock_timeout = '3s';

revoke execute on function
  platform.add_staff_charge(uuid, jsonb),
  platform.add_unit_charge(uuid, jsonb)
from authenticated;

grant execute on function
  platform.add_staff_charge(uuid, jsonb),
  platform.add_unit_charge(uuid, jsonb)
to platform_server;

-- End check: platform_server can call exactly these 16 functions in platform,
-- holds no other grant, and authenticated can call none of them; and the two
-- new ones are nobody else's.
do $check$
declare
  v_names text[] := array[
    'create_order', 'hold_order', 'reserve_order', 'save_order',
    'add_to_order', 'change_rental_dates', 'cancel_rental', 'return_rental',
    'extend_rental', 'swap_rental_unit', 'return_early', 'edit_return_time',
    'change_late_charge', 'swap_order_coupon', 'add_staff_charge', 'add_unit_charge'];
  v_count int;
  v_other text;
begin
  select count(*) into v_count
  from pg_proc p
  where p.pronamespace = 'platform'::regnamespace
    and p.proname = any (v_names)
    and has_function_privilege('platform_server', p.oid, 'execute')
    and not has_function_privilege('authenticated', p.oid, 'execute');
  if v_count <> 16 then
    raise exception 'staff-charge-grants: % of the 16 set as wanted', v_count;
  end if;

  select string_agg(p.proname || ' to ' || a.grantee::regrole::text, ', ') into v_other
  from pg_proc p cross join lateral aclexplode(p.proacl) a
  where p.pronamespace = 'platform'::regnamespace
    and p.proname in ('add_staff_charge', 'add_unit_charge')
    and a.grantee <> p.proowner and a.grantee <> 'platform_server'::regrole;
  if v_other is not null then
    raise exception 'staff-charge-grants: also granted %', v_other;
  end if;

  select string_agg(n.nspname || '.' || c.relname, ', ' order by n.nspname, c.relname) into v_other
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname in ('public', 'platform', 'platform_private')
    and c.relkind in ('r', 'p', 'v', 'm', 'S', 'f')
    and (case when c.relkind = 'S'
           then has_sequence_privilege('platform_server', c.oid, 'usage, select, update')
           else has_table_privilege('platform_server', c.oid,
                  'select, insert, update, delete, truncate, references, trigger')
             or has_any_column_privilege('platform_server', c.oid,
                  'select, insert, update, references')
         end);
  if v_other is not null then
    raise exception 'staff-charge-grants: platform_server holds a right on %', v_other;
  end if;

  if has_schema_privilege('platform_server', 'platform_private', 'usage') then
    raise exception 'staff-charge-grants: platform_server has USAGE on platform_private';
  end if;

  select string_agg(n.nspname || '.' || p.proname, ', ' order by n.nspname, p.proname) into v_other
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('public', 'platform', 'platform_private')
    and has_function_privilege('platform_server', p.oid, 'execute')
    and has_schema_privilege('platform_server', n.oid, 'usage')
    and not coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
    and not (n.nspname = 'platform' and p.proname = any (v_names));
  if v_other is not null then
    raise exception 'staff-charge-grants: platform_server may execute %', v_other;
  end if;
end
$check$;
