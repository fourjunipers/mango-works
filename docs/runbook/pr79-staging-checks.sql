-- PR 79 staging push (Phase 3, stage 2b: 20261125000100_platform_order_core).
-- Laid out as pr77-staging-checks.sql is. Run the WHOLE file before the push and
-- again after it, then compare the two outputs:
--
--   PGOPTIONS="-c default_transaction_read_only=on" psql -X -f pr79-staging-checks.sql            > before.txt
--   PGOPTIONS="-c default_transaction_read_only=on" psql -X -v post=1 -f pr79-staging-checks.sql  > after.txt
--
-- Everything here reads: the session is read-only (PGOPTIONS) and the one
-- transaction ends with rollback. Section 8 runs only with -v post=1: it reads
-- the functions and constraints the migration creates, which do not exist before.
--
-- No psql on the machine: it runs through the one in the Supabase Postgres image,
-- the file on standard input:
--   docker run --rm -i -e STAGING_DB_URL -e PGOPTIONS="-c default_transaction_read_only=on" \
--     --entrypoint sh <image> -c 'psql -X "$STAGING_DB_URL" -f -' < pr79-staging-checks.sql
--
-- THE MIGRATION CAN DELETE ROWS (its section 2): every reservation with no rental,
-- the unit blocks that name one (allocation and hold), and every coupon redemption
-- of a booking that is no order. Migration 2 (PR 77) cleared staging and the seed
-- was not re-run since, so the PRE run must show NONE of them: 0 reservations,
-- 0 redemptions, 0 allocation or hold blocks. Then the migration deletes nothing.
-- If the PRE run shows any, stop: do not push.

\pset pager off
\pset null '(null)'
begin transaction read only;

\echo
\echo ===== 1. Migrations applied (PRE: 71 rows, latest 20261124000100. POST: 72 rows, latest 20261125000100)
select count(*) as applied, max(version) as latest,
  count(*) filter (where version = '20261125000100') as has_20261125000100
from supabase_migrations.schema_migrations;

\echo
\echo ===== 2. The md5 guard (PRE: all five "ok", or the migration stops and changes nothing.
\echo =====    POST, expected: the four booking functions "GONE (dropped)"; currency_locked re-created, so "DIFFERENT")
with expected (fn, md5_main) as (values
  ('platform.reserve(uuid,jsonb)', 'e0ca7239cb2f8e2fabc9f3ae3dd717b7'),
  ('platform.confirm_hold(uuid,uuid)', 'fb5aa3c61e7d12ddf0e76f93feaf082b'),
  ('platform.cancel_reservation(uuid,uuid,uuid)', '858f50b095813dcacbce1694941dbd4f'),
  ('platform.assign_units(uuid,uuid,uuid[])', '8e3813d7e69d7500eeee281bcb149c96'),
  ('platform.currency_locked(uuid)', 'fe3d2da0bfa911d3e0fe25d71a2d60d6')
)
select e.fn, md5(p.prosrc) as md5_now,
  case
    when p.oid is null then 'GONE (dropped)'
    when md5(p.prosrc) = e.md5_main then 'ok (main''s body)'
    else 'DIFFERENT from main'
  end as check
from expected e left join pg_proc p on p.oid = to_regprocedure(e.fn)
order by 1;

\echo
\echo ===== 3. Nothing in the way (PRE: no rows in the first two; the third lists only this session)
\echo =====    The push locks reservations, unit_blocks and coupon_redemptions ACCESS EXCLUSIVE, waiting 10 s at most.
select l.pid, c.oid::regclass as tbl, l.mode, l.granted, a.usename, a.application_name, a.state,
  now() - a.xact_start as in_transaction_for
from pg_locks l
join pg_class c on c.oid = l.relation
left join pg_stat_activity a on a.pid = l.pid
where l.locktype = 'relation' and l.pid <> pg_backend_pid()
  and l.database = (select oid from pg_database where datname = current_database())
  and c.oid in ('platform.reservations'::regclass, 'platform.unit_blocks'::regclass,
    'platform.coupon_redemptions'::regclass, 'platform.orders'::regclass, 'platform.rentals'::regclass)
order by 1, 2;
select l.pid, l.classid, l.objid, l.mode, l.granted, a.usename, a.application_name
from pg_locks l left join pg_stat_activity a on a.pid = l.pid
where l.locktype = 'advisory' and l.pid <> pg_backend_pid()
order by 1, 2, 3;
select a.pid, a.usename, a.application_name, a.state, now() - a.xact_start as in_transaction_for,
  a.pid = pg_backend_pid() as me
from pg_stat_activity a
where a.datname = current_database() and a.backend_type = 'client backend'
  and (a.state <> 'idle' or a.xact_start is not null)
order by a.xact_start nulls last;

\echo
\echo ===== 4. Booking rows (PRE and POST the same: 0 reservations, 0 with no rental, 0 redemptions,
\echo =====    21 downtime blocks, 0 allocation or hold blocks, no block names a reservation)
select count(*) as reservations_total,
  count(*) filter (where rental_id is null) as with_no_rental
from platform.reservations;
\echo ----- Unit blocks by kind, and whether they name a reservation
select t.slug, b.kind, b.reservation_id is not null as names_a_reservation, count(*) as blocks
from platform.unit_blocks b join platform.tenants t on t.id = b.tenant_id
group by 1, 2, 3 order by 1, 2, 3;
select
  count(*) as blocks_total,
  count(*) filter (where kind = 'downtime') as downtime,
  count(*) filter (where kind = 'allocation') as allocation,
  count(*) filter (where kind = 'hold') as hold,
  count(*) filter (where kind = 'transfer') as transfer,
  count(*) filter (where reservation_id is not null) as name_a_reservation,
  count(*) filter (where reservation_id is null) as name_none
from platform.unit_blocks;
\echo ----- Coupon redemptions, and those of a booking that is no order
select count(*) as redemptions_total,
  count(*) filter (where not exists (
    select 1 from platform.orders o where o.tenant_id = x.tenant_id and o.id = x.booking_id
  )) as of_no_order
from platform.coupon_redemptions x;
\echo ----- What the clearing in the migration would delete (PRE: all 0, so it deletes nothing)
select
  (select count(*) from platform.reservations where rental_id is null) as reservations_to_delete,
  (select count(*) from platform.unit_blocks b where b.reservation_id in
     (select r.id from platform.reservations r where r.rental_id is null)) as blocks_to_delete,
  (select count(*) from platform.coupon_redemptions x where not exists (
     select 1 from platform.orders o where o.tenant_id = x.tenant_id and o.id = x.booking_id
   )) as redemptions_to_delete;

\echo
\echo ===== 5. What must NOT change (POST: every number as PRE, audit events included)
select t.slug,
  (select count(*) from platform.memberships m where m.tenant_id = t.id) as members,
  (select count(*) from platform.locations l where l.tenant_id = t.id) as locations,
  (select count(*) from platform.products p where p.tenant_id = t.id) as products,
  (select count(*) from platform.units u where u.tenant_id = t.id) as units,
  (select count(*) from platform.coupons c where c.tenant_id = t.id) as coupons,
  (select count(*) from platform.audit_events e where e.tenant_id = t.id) as audit_events
from platform.tenants t order by 1;
select
  (select count(*) from platform.tenants) as tenants,
  (select count(*) from platform.memberships) as members,
  (select count(*) from platform.locations) as locations,
  (select count(*) from platform.products) as products,
  (select count(*) from platform.units) as units,
  (select count(*) from platform.customers) as customers,
  (select count(*) from platform.orders) as orders,
  (select count(*) from platform.rentals) as rentals,
  (select count(*) from platform.order_charges) as order_charges,
  (select count(*) from platform.order_lines) as order_lines,
  (select count(*) from platform.order_counters) as order_counters,
  (select count(*) from platform.coupons) as coupons,
  (select count(*) from platform.coupon_products) as coupon_products,
  (select count(*) from platform.product_pricing) as product_pricing,
  (select count(*) from platform.price_templates) as price_templates;
select count(*) as audit_events, max(id) as highest_id, max(at) as newest from platform.audit_events;
\echo ----- Audit events by entity and action, newest first (POST: the same rows)
select entity, action, count(*) as events, max(at) as newest
from platform.audit_events group by 1, 2 order by newest desc limit 8;

\echo
\echo ===== 6. What the migration creates or drops
\echo ----- The six order functions and the private cores and helpers (PRE: all false. POST: all true)
select
  to_regprocedure('platform.create_order(uuid,jsonb)') is not null as create_order,
  to_regprocedure('platform.hold_order(uuid,uuid,jsonb)') is not null as hold_order,
  to_regprocedure('platform.reserve_order(uuid,uuid,jsonb)') is not null as reserve_order,
  to_regprocedure('platform.confirm_order(uuid,uuid)') is not null as confirm_order,
  to_regprocedure('platform.cancel_order(uuid,uuid,text,text)') is not null as cancel_order,
  to_regprocedure('platform.assign_order_units(uuid,uuid,uuid,uuid[])') is not null as assign_order_units;
select
  to_regprocedure('platform_private.reserve_core(uuid,jsonb,jsonb,jsonb)') is not null as reserve_core,
  to_regprocedure('platform_private.confirm_hold(uuid,uuid)') is not null as confirm_hold_core,
  to_regprocedure('platform_private.cancel_reservation(uuid,uuid,uuid,text,text)') is not null as cancel_core,
  to_regprocedure('platform_private.assign_units(uuid,uuid,uuid,uuid[])') is not null as assign_core,
  to_regprocedure('platform_private.settle_order_hold(uuid,uuid,timestamp with time zone)') is not null as settle_order_hold,
  to_regprocedure('platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean)') is not null as store_charges,
  to_regprocedure('platform_private.order_answer(uuid,uuid)') is not null as order_answer,
  to_regprocedure('platform_private.reserve_existing(uuid,uuid,text,jsonb)') is not null as reserve_existing,
  to_regprocedure('platform_private.order_caller(uuid,uuid,text,text)') is not null as order_caller,
  to_regprocedure('platform_private.order_code()') is not null as order_code,
  to_regprocedure('platform_private.json_int(jsonb,text,text)') is not null as json_int,
  to_regprocedure('platform_private.orders_require_number()') is not null as orders_require_number;
\echo ----- Phase 2 entry points (PRE: all true. POST: all false, gone; no function of those names is left in platform)
select
  to_regprocedure('platform.reserve(uuid,jsonb)') is not null as reserve,
  to_regprocedure('platform.confirm_hold(uuid,uuid)') is not null as confirm_hold,
  to_regprocedure('platform.cancel_reservation(uuid,uuid,uuid)') is not null as cancel_reservation,
  to_regprocedure('platform.assign_units(uuid,uuid,uuid[])') is not null as assign_units,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'platform'
      and p.proname in ('reserve', 'confirm_hold', 'cancel_reservation', 'assign_units')) as left_in_platform;
\echo ----- Columns (PRE: rental_id nullable YES, the three others false. POST: NO, and all true)
select
  (select is_nullable from information_schema.columns where table_schema = 'platform'
     and table_name = 'reservations' and column_name = 'rental_id') as reservations_rental_id_nullable,
  exists (select 1 from information_schema.columns where table_schema = 'platform'
     and table_name = 'orders' and column_name = 'coupon_id') as orders_coupon_id,
  exists (select 1 from information_schema.columns where table_schema = 'platform'
     and table_name = 'orders' and column_name = 'coupon_amount') as orders_coupon_amount,
  exists (select 1 from information_schema.columns where table_schema = 'platform'
     and table_name = 'rentals' and column_name = 'position') as rentals_position;
\echo ----- Constraints and the deferred trigger (PRE: all false. POST: all true)
select
  exists (select 1 from pg_constraint where conname = 'orders_coupon_check'
    and conrelid = 'platform.orders'::regclass) as orders_coupon_check,
  exists (select 1 from pg_constraint where conname = 'orders_coupon_fkey'
    and conrelid = 'platform.orders'::regclass) as orders_coupon_fkey,
  exists (select 1 from pg_constraint where conname = 'orders_coupon_amount_check'
    and conrelid = 'platform.orders'::regclass) as orders_coupon_amount_check,
  exists (select 1 from pg_constraint where conname = 'orders_cancelled_by_check'
    and conrelid = 'platform.orders'::regclass) as orders_cancelled_by_check,
  exists (select 1 from pg_constraint where conname = 'orders_cancel_reason_check'
    and conrelid = 'platform.orders'::regclass) as orders_cancel_reason_check,
  exists (select 1 from pg_constraint where conname = 'reservations_order_rental_fkey'
    and conrelid = 'platform.reservations'::regclass) as reservations_order_rental_fkey,
  exists (select 1 from pg_constraint where conname = 'coupon_redemptions_customer_fkey'
    and conrelid = 'platform.coupon_redemptions'::regclass) as coupon_redemptions_customer_fkey,
  exists (select 1 from pg_constraint where conname = 'rentals_position_check'
    and conrelid = 'platform.rentals'::regclass) as rentals_position_check,
  exists (select 1 from pg_trigger where tgname = 'orders_require_number'
    and tgrelid = 'platform.orders'::regclass) as orders_require_number_trigger;

\echo
\echo ===== 7. RLS is on for every table in platform (PRE and POST: without_rls 0, the same table count)
select count(*) as platform_tables,
  count(*) filter (where c.relrowsecurity) as with_rls,
  count(*) filter (where not c.relrowsecurity) as without_rls,
  coalesce(string_agg(c.relname, ', ' order by c.relname) filter (where not c.relrowsecurity), '(none)')
    as tables_without_rls
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'platform' and c.relkind = 'r';

-- 8. The new functions and constraints, in full. POST only: psql -v post=1.
\if :{?post}
\echo
\echo ===== 8. POST only
\echo ----- The six order functions: security definer, search_path empty, lock_timeout 6s; EXECUTE for
\echo -----   authenticated, never anon or PUBLIC; service_role on all but assign_order_units (for members only)
select p.oid::regprocedure as fn, p.prosecdef as security_definer, p.proconfig as settings,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
  has_function_privilege('service_role', p.oid, 'execute') as service_role,
  has_function_privilege('anon', p.oid, 'execute') as anon,
  exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'platform'
  and p.proname in ('create_order', 'hold_order', 'reserve_order', 'confirm_order', 'cancel_order',
    'assign_order_units')
order by 1;
\echo ----- currency_locked(), re-created: as it was (definer, search_path empty; authenticated and service_role; not anon, not PUBLIC)
select p.oid::regprocedure as fn, p.prosecdef as security_definer, p.proconfig as settings,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
  has_function_privilege('service_role', p.oid, 'execute') as service_role,
  has_function_privilege('anon', p.oid, 'execute') as anon,
  exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public
from pg_proc p
where p.oid = 'platform.currency_locked(uuid)'::regprocedure;
\echo ----- The private cores and helpers: search_path empty on every one; lock_timeout 6s on reserve_core,
\echo -----   confirm_hold, cancel_reservation and assign_units; nobody signed in may execute any
\echo -----   (authenticated, anon and PUBLIC all false)
select p.oid::regprocedure as fn, p.prosecdef as security_definer, p.proconfig as settings,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
  has_function_privilege('anon', p.oid, 'execute') as anon,
  exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public
from pg_proc p
where p.oid in (
  'platform_private.reserve_core(uuid,jsonb,jsonb,jsonb)'::regprocedure,
  'platform_private.confirm_hold(uuid,uuid)'::regprocedure,
  'platform_private.cancel_reservation(uuid,uuid,uuid,text,text)'::regprocedure,
  'platform_private.assign_units(uuid,uuid,uuid,uuid[])'::regprocedure,
  'platform_private.settle_order_hold(uuid,uuid,timestamp with time zone)'::regprocedure,
  'platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean)'::regprocedure,
  'platform_private.order_answer(uuid,uuid)'::regprocedure,
  'platform_private.reserve_existing(uuid,uuid,text,jsonb)'::regprocedure,
  'platform_private.order_caller(uuid,uuid,text,text)'::regprocedure,
  'platform_private.order_code()'::regprocedure,
  'platform_private.json_int(jsonb,text,text)'::regprocedure,
  'platform_private.orders_require_number()'::regprocedure)
order by 1;
\echo ----- No new function reads auth.uid() or auth.role() directly (expected: 0 rows)
select p.oid::regprocedure as fn
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('platform', 'platform_private')
  and p.proname in ('create_order', 'hold_order', 'reserve_order', 'confirm_order', 'cancel_order',
    'assign_order_units', 'reserve_core', 'confirm_hold', 'cancel_reservation', 'assign_units',
    'settle_order_hold', 'store_charges', 'order_answer', 'reserve_existing', 'order_caller',
    'order_code', 'json_int', 'orders_require_number', 'currency_locked')
  and p.prosrc ~ 'auth\.(uid|role)\(\)'
order by 1;
\echo ----- The constraints as the database has them. orders_coupon_fkey: no ON DELETE action (confdeltype a),
\echo -----   like the key from coupon_redemptions to coupons
select c.conrelid::regclass as tbl, c.conname, c.contype, c.confdeltype as on_delete, c.confupdtype as on_update,
  pg_get_constraintdef(c.oid) as definition
from pg_constraint c
where c.conname in ('orders_coupon_check', 'orders_coupon_fkey', 'orders_coupon_amount_check',
  'orders_cancelled_by_check', 'orders_cancel_reason_check', 'reservations_order_rental_fkey',
  'coupon_redemptions_customer_fkey', 'coupon_redemptions_tenant_id_coupon_id_fkey', 'rentals_position_check')
order by 1, 2;
\echo ----- The deferred check that every order has its number (deferrable true, initially deferred true)
select t.tgname, t.tgrelid::regclass as tbl, t.tgdeferrable as deferrable, t.tginitdeferred as initially_deferred,
  t.tgenabled as enabled
from pg_trigger t where t.tgname = 'orders_require_number';
\echo ----- The new columns
select table_name, column_name, data_type, is_nullable
from information_schema.columns
where table_schema = 'platform'
  and (table_name, column_name) in (('orders', 'coupon_id'), ('orders', 'coupon_amount'),
    ('rentals', 'position'), ('reservations', 'rental_id'))
order by 1, 2;
\echo ----- orders.request_status has no value list until 3M (expected: 0 rows)
select conname from pg_constraint
where conrelid = 'platform.orders'::regclass and pg_get_constraintdef(oid) ilike '%request_status%';
\endif

rollback;

-- EXPECTED DIFFERENCES between before and after, and no others:
--  1. 72 rows, latest 20261125000100, has_20261125000100 0 -> 1.
--  2. reserve, confirm_hold, cancel_reservation, assign_units: "ok (main's body)" -> "GONE (dropped)".
--     currency_locked: "ok (main's body)" -> "DIFFERENT from main" (re-created: it knows about orders).
--  4. Nothing: 0 reservations, 0 redemptions, 21 downtime blocks, no allocation or hold, before and after.
--     The migration's clearing deletes nothing, so it writes no audit event.
--  5. Nothing: every count as before, audit events and their highest id included.
--  6. Order functions, cores and helpers false -> true; Phase 2's four true -> false, left_in_platform 4 -> 0;
--     reservations.rental_id nullable YES -> NO; the three columns false -> true; constraints and trigger
--     false -> true.
--  7. Nothing: the same table count, without_rls 0.
--  8. POST only.
