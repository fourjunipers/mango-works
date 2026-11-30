-- PR 94 staging push (Phase 3, stage 4: 20261201000100_platform_order_status).
-- Laid out as pr88-staging-checks.sql is. Run the WHOLE file before the push and
-- again after it, then compare the two outputs:
--
--   PGOPTIONS="-c default_transaction_read_only=on" psql -X -f pr94-staging-checks.sql            > before.txt
--   PGOPTIONS="-c default_transaction_read_only=on" psql -X -v post=1 -f pr94-staging-checks.sql  > after.txt
--
-- Everything here reads: the session is read-only (PGOPTIONS) and the one
-- transaction ends with rollback. Section 10 runs only with -v post=1: it reads
-- the columns, constraints and functions the migration creates, which do not
-- exist before.
--
-- No psql on the machine: it runs through the one in the Supabase Postgres image,
-- the file on standard input:
--   docker run --rm -i -e STAGING_DB_URL -e PGOPTIONS="-c default_transaction_read_only=on" \
--     --entrypoint sh <image> -c 'psql -X "$STAGING_DB_URL" -f -' < pr94-staging-checks.sql
--
-- The migration re-creates six existing functions, each behind an md5 guard
-- (four in its section 1, queue_renewal_notifications and units_guard in
-- sections 9 and 10), adds 14 new function names, and deletes no rows.
-- Section 2 shows the six: PRE each must match its guard ("ok"), or the push
-- stops with nothing changed; POST each must differ from the guard and match
-- the body on main (md5 of the text between the dollar quotes in the migration
-- file, worked out from the file itself). Section 4 proves nothing else is
-- re-created: every other function in platform and platform_private keeps its
-- oid and its body, one by one and as one aggregate. Sections 5 and 6 prove no
-- row is deleted. The two checks the migration adds to orders would fail, with
-- nothing changed, on a canceled order whose cancelled_by and cancel_reason or
-- no_show disagree: section 5 counts them (PRE: 0).

\pset pager off
\pset null '(null)'
begin transaction read only;

\echo
\echo ===== 1. Migrations applied (PRE: 73 rows, latest 20261130000100. POST: 74 rows, latest 20261201000100)
select count(*) as applied, max(version) as latest,
  count(*) filter (where version = '20261201000100') as has_20261201000100
from supabase_migrations.schema_migrations;

\echo
\echo ===== 2. The six guarded functions (PRE: all exist, guard "ok", main_body false.
\echo =====    POST: the old store_charges signature gone (exists false); the other five and the new
\echo =====    store_charges guard "differs" and main_body true)
with guarded (fn, guard_md5, main_md5) as (values
  ('platform.cancel_order(uuid,uuid,text,text)',
    '2fd5e246fec2bfdd4b5ae75a4e5663e2', '54680b77c7714ff22e9fce6cd399d9d1'),
  ('platform_private.unit_blocks_guard()',
    '14ad2e0876bf0e91b734680f27b2899e', '1f85bd587c3466110980bf6a2f42fa34'),
  ('platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean)',
    'dde72fb6652a4a044fc8bd8e85774143', null),
  ('platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean,text[])',
    'dde72fb6652a4a044fc8bd8e85774143', '628b7309b9f957554451ecbc2d6514f3'),
  ('platform.order_money(uuid,uuid)',
    'ab5abfbb4c7088fea7009a99e7a7d0af', '455f38f4cb5a592d0136f3756b10cee4'),
  ('platform_private.queue_renewal_notifications(timestamptz)',
    'c0dbdfe39eded35da1c385b1321c6e5d', '301c7de41ef6253f087c831062295b40'),
  ('platform_private.units_guard()',
    '414c054d2fff79d4900e1ce0f986a5c7', '154d4fa99e5f45e6d584366097c892a8')
)
select g.fn, p.oid is not null as exists, md5(p.prosrc) as body_md5,
  case when p.oid is null then '(none)'
    when md5(p.prosrc) = g.guard_md5 then 'ok' else 'differs' end as guard,
  coalesce(md5(p.prosrc) = g.main_md5, false) as main_body
from guarded g
left join pg_proc p on p.oid = to_regprocedure(g.fn)
order by g.fn;
\echo ----- Their oids (POST: the same oid for the five replaced in place; store_charges a new oid)
select p.oid::regprocedure as fn, p.oid
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where (n.nspname, p.proname) in (('platform', 'cancel_order'), ('platform', 'order_money'),
  ('platform_private', 'unit_blocks_guard'), ('platform_private', 'store_charges'),
  ('platform_private', 'queue_renewal_notifications'), ('platform_private', 'units_guard'))
order by 1;

\echo
\echo ===== 3. The 14 new function names (PRE: 0 taken. POST: 14, 7 in platform_private and 7 in platform)
with new_fns (nsp, fn) as (values
  ('platform_private', 'order_state'), ('platform_private', 'pickup_blockers'),
  ('platform_private', 'order_money_core'), ('platform_private', 'status_caller'),
  ('platform_private', 'lock_order_stock'), ('platform_private', 'json_time_text'),
  ('platform_private', 'archive_core'),
  ('platform', 'pickup_blockers'), ('platform', 'pick_up'), ('platform', 'revert_pickup'),
  ('platform', 'return_rental'), ('platform', 'revert_return'), ('platform', 'archive_order'),
  ('platform', 'unarchive_order')
)
select count(*) as new_names_listed,
  count(p.oid) as functions_with_those_names,
  count(p.oid) filter (where n.nspname = 'platform_private') as in_platform_private,
  count(p.oid) filter (where n.nspname = 'platform') as in_platform
from new_fns f
left join pg_namespace n on n.nspname = f.nsp
left join pg_proc p on p.pronamespace = n.oid and p.proname = f.fn;

\echo
\echo ===== 4. Every other function is not re-created (PRE is the baseline. POST: identical, row for row)
\echo ----- Count and one md5 over (oid, signature, md5 of body), leaving out the six guarded names
\echo -----   and the 14 new ones. POST: the same three values
with skip (nsp, fn) as (values
  ('platform', 'cancel_order'), ('platform', 'order_money'),
  ('platform_private', 'unit_blocks_guard'), ('platform_private', 'store_charges'),
  ('platform_private', 'queue_renewal_notifications'), ('platform_private', 'units_guard'),
  ('platform_private', 'order_state'), ('platform_private', 'pickup_blockers'),
  ('platform_private', 'order_money_core'), ('platform_private', 'status_caller'),
  ('platform_private', 'lock_order_stock'), ('platform_private', 'json_time_text'),
  ('platform_private', 'archive_core'),
  ('platform', 'pickup_blockers'), ('platform', 'pick_up'), ('platform', 'revert_pickup'),
  ('platform', 'return_rental'), ('platform', 'revert_return'), ('platform', 'archive_order'),
  ('platform', 'unarchive_order')
),
existing as (
  select p.oid, p.oid::regprocedure::text as fn, md5(p.prosrc) as body_md5
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('platform', 'platform_private')
    and (n.nspname, p.proname) not in (select nsp, fn from skip)
)
select count(*) as functions,
  count(*) filter (where fn like 'platform.%') as in_platform,
  count(*) filter (where fn like 'platform_private.%') as in_platform_private,
  md5(string_agg(oid::text || ' ' || fn || ' ' || body_md5, ',' order by fn)) as all_of_them_md5
from existing;
\echo ----- Every function in platform and platform_private, with its settings and ACL
\echo -----   (POST: the same rows, but for the six guarded bodies and the new rows)
select n.nspname as schema, p.oid::regprocedure as fn, p.oid, md5(p.prosrc) as body_md5,
  p.prosecdef as definer, p.proconfig as settings, p.proacl as acl
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('platform', 'platform_private')
order by 2;

\echo
\echo ===== 5. Nothing in the way (PRE: no rows in the first two; the third lists only this session)
\echo =====    The push alters tenants, rentals, stock_movements and orders (ACCESS EXCLUSIVE, briefly).
select l.pid, c.oid::regclass as tbl, l.mode, l.granted, a.usename, a.application_name, a.state,
  now() - a.xact_start as in_transaction_for
from pg_locks l
join pg_class c on c.oid = l.relation
left join pg_stat_activity a on a.pid = l.pid
where l.locktype = 'relation' and l.pid <> pg_backend_pid()
  and l.database = (select oid from pg_database where datname = current_database())
  and c.oid in ('platform.tenants'::regclass, 'platform.rentals'::regclass,
    'platform.stock_movements'::regclass, 'platform.orders'::regclass,
    'platform.units'::regclass, 'platform.unit_blocks'::regclass)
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
\echo ===== 6. Booking and order rows (PRE and POST the same: 0 reservations, 21 downtime blocks,
\echo =====    0 orders, 0 rentals, 0 order charges, 0 order lines, 0 payments,
\echo =====    0 orders the two new checks would refuse)
select count(*) as reservations from platform.reservations;
\echo ----- Unit blocks by kind
select t.slug, b.kind, count(*) as blocks
from platform.unit_blocks b join platform.tenants t on t.id = b.tenant_id
group by 1, 2 order by 1, 2;
select
  count(*) as blocks_total,
  count(*) filter (where kind = 'downtime') as downtime,
  count(*) filter (where kind = 'allocation') as allocation,
  count(*) filter (where kind = 'hold') as hold,
  count(*) filter (where kind = 'transfer') as transfer
from platform.unit_blocks;
\echo ----- Orders the new checks would refuse (PRE: 0 and 0, or the migration stops)
select
  count(*) filter (where (cancelled_by = 'system') is distinct from (cancel_reason = 'expired'))
    as refused_by_orders_cancel_system_check,
  count(*) filter (where no_show is distinct from (cancel_reason is not distinct from 'no_show'))
    as refused_by_orders_no_show_check
from platform.orders;
\echo ----- Units by status
select status, count(*) as units from platform.units group by 1 order by 1;
\echo ----- Stock movements by kind (the order_line_id column does not exist before: totals only)
select kind, count(*) as movements, sum(quantity) as quantity from platform.stock_movements group by 1 order by 1;
select count(*) as stock_movements from platform.stock_movements;

\echo
\echo ===== 7. What must NOT change (POST: every number as PRE, audit events and outbox included)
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
  (select count(*) from platform.unit_blocks) as unit_blocks,
  (select count(*) from platform.reservations) as reservations,
  (select count(*) from platform.coupons) as coupons,
  (select count(*) from platform.coupon_redemptions) as coupon_redemptions,
  (select count(*) from platform.customers) as customers,
  (select count(*) from platform.orders) as orders,
  (select count(*) from platform.rentals) as rentals,
  (select count(*) from platform.order_charges) as order_charges,
  (select count(*) from platform.order_lines) as order_lines,
  (select count(*) from platform.order_counters) as order_counters,
  (select count(*) from platform.payments) as payments,
  (select count(*) from platform.payment_allocations) as payment_allocations,
  (select count(*) from platform.stock_movements) as stock_movements;
select count(*) as audit_events, max(id) as highest_id, max(at) as newest from platform.audit_events;
\echo ----- Audit events by entity and action, newest first (POST: the same rows)
select entity, action, count(*) as events, max(at) as newest
from platform.audit_events group by 1, 2 order by newest desc limit 8;
\echo ----- What the renewal job writes (notification_outbox) by kind and status. POST: the same, unless
\echo -----   the daily job ran in between (its newest created_at says so)
select kind, status, count(*) as rows, max(id) as highest_id, max(created_at) as newest
from platform.notification_outbox group by 1, 2 order by 1, 2;
select count(*) as outbox_rows, max(id) as highest_id from platform.notification_outbox;

\echo
\echo ===== 8. What the migration adds (PRE: all false. POST: all true)
select
  exists (select 1 from information_schema.columns where table_schema = 'platform'
     and table_name = 'tenants' and column_name = 'late_return_grace_minutes') as tenants_late_return_grace,
  exists (select 1 from information_schema.columns where table_schema = 'platform'
     and table_name = 'rentals' and column_name = 'return_id') as rentals_return_id,
  exists (select 1 from information_schema.columns where table_schema = 'platform'
     and table_name = 'rentals' and column_name = 'return_charge_id') as rentals_return_charge_id,
  exists (select 1 from information_schema.columns where table_schema = 'platform'
     and table_name = 'stock_movements' and column_name = 'order_line_id') as stock_movements_order_line_id,
  exists (select 1 from pg_constraint where conname = 'stock_movements_order_line_kind_check'
    and conrelid = 'platform.stock_movements'::regclass) as stock_movements_order_line_kind_check,
  exists (select 1 from pg_constraint where conname = 'orders_cancel_system_check'
    and conrelid = 'platform.orders'::regclass) as orders_cancel_system_check,
  exists (select 1 from pg_constraint where conname = 'orders_no_show_check'
    and conrelid = 'platform.orders'::regclass) as orders_no_show_check,
  exists (select 1 from pg_policies where schemaname = 'platform' and tablename = 'stock_movements'
    and policyname = 'Owners and managers record stock'
    and with_check like '%order_line_id IS NULL%') as stock_policy_names_no_line;
\echo ----- Constraints on the four altered tables (POST: as PRE plus tenants_late_return_grace_minutes_check,
\echo -----   rentals_return_charge_fkey, rentals_return_check, stock_movements_order_line_fkey,
\echo -----   stock_movements_order_line_kind_check, orders_cancel_system_check, orders_no_show_check)
select conrelid::regclass as tbl, conname, contype from pg_constraint
where conrelid in ('platform.tenants'::regclass, 'platform.rentals'::regclass,
  'platform.stock_movements'::regclass, 'platform.orders'::regclass)
order by 1, 2;
\echo ----- Policies on stock_movements (POST: the check of the insert policy gains order_line_id IS NULL)
select policyname, cmd, roles, qual, with_check from pg_policies
where schemaname = 'platform' and tablename = 'stock_movements' order by 1;
\echo ----- Triggers on units, unit_blocks and the altered tables (POST: as PRE; the trigger functions
\echo -----   are replaced in place, the triggers are not touched)
select t.tgrelid::regclass as tbl, t.tgname, t.tgenabled as enabled, t.tgfoid::regprocedure as fn
from pg_trigger t
where t.tgrelid in ('platform.units'::regclass, 'platform.unit_blocks'::regclass,
  'platform.tenants'::regclass, 'platform.rentals'::regclass,
  'platform.stock_movements'::regclass, 'platform.orders'::regclass)
  and not t.tgisinternal
order by 1, 2;

\echo
\echo ===== 9. RLS is on for every table in platform (PRE: 38 tables, without_rls 0. POST: 38, without_rls 0)
select count(*) as platform_tables,
  count(*) filter (where c.relrowsecurity) as with_rls,
  count(*) filter (where not c.relrowsecurity) as without_rls,
  coalesce(string_agg(c.relname, ', ' order by c.relname) filter (where not c.relrowsecurity), '(none)')
    as tables_without_rls
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'platform' and c.relkind = 'r';
\echo ----- Grants on the existing tables the migration alters (POST: as PRE)
select c.relname as tbl,
  has_table_privilege('authenticated', c.oid, 'select') as auth_select,
  has_table_privilege('authenticated', c.oid, 'insert') as auth_insert,
  has_table_privilege('authenticated', c.oid, 'update') as auth_update,
  has_table_privilege('anon', c.oid, 'select') as anon_select,
  has_table_privilege('service_role', c.oid, 'select') as svc_select
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'platform' and c.relname in ('tenants', 'rentals', 'stock_movements', 'orders')
order by 1;

-- 10. The new columns, checks and functions, in full. POST only: psql -v post=1.
\if :{?post}
\echo
\echo ===== 10. POST only
\echo ----- The new columns (late_return_grace_minutes integer NOT NULL default 60; the other three uuid, nullable)
select table_name, column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'platform'
  and (table_name, column_name) in (('tenants', 'late_return_grace_minutes'),
    ('rentals', 'return_id'), ('rentals', 'return_charge_id'), ('stock_movements', 'order_line_id'))
order by 1, 2;
\echo ----- Every shop at 60
select late_return_grace_minutes, count(*) as shops from platform.tenants group by 1 order by 1;
\echo ----- Nothing written to the new columns
select (select count(*) from platform.rentals where return_id is not null or return_charge_id is not null)
    as rentals_with_a_return,
  (select count(*) from platform.stock_movements where order_line_id is not null) as movements_naming_a_line;
\echo ----- The new constraints in full
select conrelid::regclass as tbl, conname, pg_get_constraintdef(oid) as definition from pg_constraint
where conname in ('tenants_late_return_grace_minutes_check', 'rentals_return_charge_fkey',
  'rentals_return_check', 'stock_movements_order_line_fkey', 'stock_movements_order_line_kind_check',
  'orders_cancel_system_check', 'orders_no_show_check')
order by 1, 2;
\echo ----- The two new indexes
select tablename, indexname, indexdef from pg_indexes
where schemaname = 'platform' and indexname in ('rentals_return_charge_idx', 'stock_movements_order_line_idx')
order by 1, 2;
\echo ----- The 7 new functions in platform: security definer, search_path empty; lock_timeout 6s on all
\echo -----   but pickup_blockers; authenticated on all; service_role on all but revert_pickup and
\echo -----   revert_return; never anon or PUBLIC
select p.oid::regprocedure as fn, p.prosecdef as security_definer, p.proconfig as settings,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
  has_function_privilege('service_role', p.oid, 'execute') as service_role,
  has_function_privilege('anon', p.oid, 'execute') as anon,
  exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public,
  md5(p.prosrc) as body_md5
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'platform'
  and p.proname in ('pickup_blockers', 'pick_up', 'revert_pickup', 'return_rental', 'revert_return',
    'archive_order', 'unarchive_order')
order by 1;
\echo ----- The 8 in platform_private (the 7 new names and the new store_charges): search_path empty on
\echo -----   every one; security definer on all but json_time_text; lock_timeout 6s on lock_order_stock and
\echo -----   archive_core; nobody signed in may execute any (authenticated, anon and PUBLIC all false)
select p.oid::regprocedure as fn, p.prosecdef as security_definer, p.proconfig as settings,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
  has_function_privilege('anon', p.oid, 'execute') as anon,
  exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public,
  md5(p.prosrc) as body_md5
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'platform_private'
  and p.proname in ('order_state', 'pickup_blockers', 'order_money_core', 'status_caller',
    'lock_order_stock', 'json_time_text', 'archive_core', 'store_charges')
order by 1;
\echo ----- Summary (expected: platform 7, 7 definer, 7 empty search_path, 6 lock_timeout, 7 authenticated,
\echo -----   5 service_role, 0 anon, 0 PUBLIC; platform_private 8, 7 definer, 8 empty search_path,
\echo -----   2 lock_timeout, 0 authenticated, 0 anon, 0 PUBLIC)
select n.nspname as schema, count(*) as fns,
  count(*) filter (where p.prosecdef) as definer,
  count(*) filter (where 'search_path=""' = any (p.proconfig)) as empty_search_path,
  count(*) filter (where 'lock_timeout=6s' = any (p.proconfig)) as lock_timeout_6s,
  count(*) filter (where has_function_privilege('authenticated', p.oid, 'execute')) as authenticated,
  count(*) filter (where has_function_privilege('service_role', p.oid, 'execute')) as service_role,
  count(*) filter (where has_function_privilege('anon', p.oid, 'execute')) as anon,
  count(*) filter (where exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where a.grantee = 0 and a.privilege_type = 'EXECUTE')) as public
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where (n.nspname = 'platform' and p.proname in ('pickup_blockers', 'pick_up', 'revert_pickup',
    'return_rental', 'revert_return', 'archive_order', 'unarchive_order'))
  or (n.nspname = 'platform_private' and p.proname in ('order_state', 'pickup_blockers',
    'order_money_core', 'status_caller', 'lock_order_stock', 'json_time_text', 'archive_core',
    'store_charges'))
group by 1 order by 1;
\echo ----- The bodies are on main (expected: 20 rows, every one true)
with main_bodies (fn, md5) as (values
  ('platform.archive_order(uuid,uuid)', '3ff45c2b6596ef61580bfa427e47c366'),
  ('platform.cancel_order(uuid,uuid,text,text)', '54680b77c7714ff22e9fce6cd399d9d1'),
  ('platform.order_money(uuid,uuid)', '455f38f4cb5a592d0136f3756b10cee4'),
  ('platform.pick_up(uuid,uuid,jsonb)', '95f4e991528d19bdcfbf4bf00d439853'),
  ('platform.pickup_blockers(uuid,uuid,uuid[])', '2ce2bb0a41e18bff35033c136bcf3b82'),
  ('platform.return_rental(uuid,uuid,uuid,jsonb)', '05e0ebea6695fd838aa4dfac5d44b82b'),
  ('platform.revert_pickup(uuid,uuid,uuid[])', 'c4009f5376e3ddc841421e8d8e13869c'),
  ('platform.revert_return(uuid,uuid,uuid)', '77678f124c715cb8bcf513648843d015'),
  ('platform.unarchive_order(uuid,uuid)', 'ff4acb7c15e31ce0c3099cff9fd9c8a0'),
  ('platform_private.archive_core(uuid,uuid)', '4af8be93ceea53995fd8d7e16063fd34'),
  ('platform_private.json_time_text(timestamptz)', 'a14eb974289b662952d5072802ef2950'),
  ('platform_private.lock_order_stock(uuid,uuid,uuid[],uuid[],uuid[])', '028088c7c5aff9d0748122ca86dc8e83'),
  ('platform_private.order_money_core(uuid,uuid)', 'a051ca66fd6c38710dbaedbbfe3b0197'),
  ('platform_private.order_state(uuid,uuid)', 'ee35a58be5e5dea618bdcac37ec0ec82'),
  ('platform_private.pickup_blockers(uuid,uuid,uuid[])', '6335d2d0c6c522dc9e7ef2515fe4fdc5'),
  ('platform_private.queue_renewal_notifications(timestamptz)', '301c7de41ef6253f087c831062295b40'),
  ('platform_private.status_caller(uuid,uuid,text)', '928a672407a5e33bd302cf9bf3e312c0'),
  ('platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean,text[])',
    '628b7309b9f957554451ecbc2d6514f3'),
  ('platform_private.unit_blocks_guard()', '1f85bd587c3466110980bf6a2f42fa34'),
  ('platform_private.units_guard()', '154d4fa99e5f45e6d584366097c892a8')
)
select m.fn, coalesce(md5(p.prosrc) = m.md5, false) as main_body
from main_bodies m left join pg_proc p on p.oid = to_regprocedure(m.fn)
order by 1;
\echo ----- No new or re-created function reads auth.uid() or auth.role() directly (expected: 0 rows)
select p.oid::regprocedure as fn
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where ((n.nspname = 'platform' and p.proname in ('pickup_blockers', 'pick_up', 'revert_pickup',
    'return_rental', 'revert_return', 'archive_order', 'unarchive_order', 'cancel_order', 'order_money'))
  or (n.nspname = 'platform_private' and p.proname in ('order_state', 'pickup_blockers',
    'order_money_core', 'status_caller', 'lock_order_stock', 'json_time_text', 'archive_core',
    'store_charges', 'unit_blocks_guard', 'queue_renewal_notifications', 'units_guard')))
  and p.prosrc ~ 'auth\.(uid|role)\(\)'
order by 1;
\endif

rollback;

-- EXPECTED DIFFERENCES between before and after, and no others:
--  1. 73 rows, latest 20261130000100, has_20261201000100 0 -> 1.
--  2. The six guarded bodies: guard ok -> differs, main_body false -> true; the old store_charges
--     signature gone (exists true -> false) and the new one there (false -> true). The five replaced
--     in place keep their oids; store_charges has a new oid.
--  3. New names 0 -> 14 (7 platform_private, 7 platform).
--  4. Every other function: the same count and the same aggregate md5 (same oids, same bodies). The
--     per-function list changes only in the six guarded rows (body md5; store_charges' signature,
--     oid and ACL) and gains the 14 new rows.
--  5. Locks: only whatever sessions happen to be connected; nothing of the migration's.
--  6. Nothing: 0 reservations, 21 downtime blocks, 0 orders refused by the new checks.
--  7. Nothing: every count as before, audit events, their highest id and the outbox included (the
--     outbox only if the daily renewal job ran in between).
--  8. Every flag false -> true; the four tables gain the seven constraints listed; the stock insert
--     policy's check gains "order_line_id IS NULL"; triggers as before.
--  9. 38 tables, without_rls 0 both times; grants as before.
-- 10. POST only.
