-- PR 102 staging push (Phase 3, stage 6: 20261203000100_platform_rental_changes).
-- Laid out as pr100-staging-checks.sql is. Run the WHOLE file before the push and
-- again after it, then compare the two outputs:
--
--   PGOPTIONS="-c default_transaction_read_only=on" psql -X -f pr102-staging-checks.sql            > before.txt
--   PGOPTIONS="-c default_transaction_read_only=on" psql -X -v post=1 -f pr102-staging-checks.sql  > after.txt
--
-- Everything here reads: the session is read-only (PGOPTIONS) and the one
-- transaction ends with rollback. Section 10 runs only with -v post=1: it reads
-- the columns, constraints and functions the migration creates, which do not
-- exist before.
--
-- No psql on the machine: it runs through the one in the Supabase Postgres image,
-- the file on standard input:
--   docker run --rm -i -e STAGING_DB_URL -e PGOPTIONS="-c default_transaction_read_only=on" \
--     --entrypoint sh <image> -c 'psql -X "$STAGING_DB_URL" [-v post=1] -f -' < pr102-staging-checks.sql
--
-- The migration re-creates seven existing functions (create or replace, same
-- signatures, so the same oids), each behind the md5 guard in its section 1:
-- settle_order_hold, cancel_reservation, order_balance, store_charges,
-- order_money_core, order_charges_guard (platform_private) and revert_return
-- (platform). It adds five columns to pricing_settings (with two checks),
-- reservations.swapped_at (with a check), rentals.late_charged, 8 new function
-- names (4 in platform_private, 4 in platform), no trigger and no table, and
-- deletes no rows. Section 2 shows the seven: PRE each must match its guard
-- ("ok"), or the push stops with nothing changed; POST each must differ from
-- the guard and match the body on main (md5 of the text between the dollar
-- quotes in the migration file, worked out from the file itself). Section 4
-- proves nothing else is re-created: every other function in platform and
-- platform_private keeps its oid and its body, one by one and as one
-- aggregate. Sections 6 and 7 prove no row is deleted.

\pset pager off
\pset null '(null)'
begin transaction read only;

\echo
\echo ===== 1. Migrations applied (PRE: 75 rows, latest 20261202000100. POST: 76 rows, latest 20261203000100)
select count(*) as applied, max(version) as latest,
  count(*) filter (where version = '20261203000100') as has_20261203000100
from supabase_migrations.schema_migrations;

\echo
\echo ===== 2. The seven guarded functions (PRE: all exist, guard "ok", main_body false.
\echo =====    POST: all exist, guard "differs", main_body true)
with guarded (fn, guard_md5, main_md5) as (values
  ('platform_private.settle_order_hold(uuid,uuid,timestamptz)',
    'f26ed4dc54191e4120c62a185805e27b', '12cb3cce747087b401f2d440b36b6663'),
  ('platform_private.cancel_reservation(uuid,uuid,uuid,text,text)',
    'a67486d5b12016e4c9b32e29211527eb', '708b6eb578717cd06f8a37fc87fb143c'),
  ('platform_private.order_balance(uuid,uuid)',
    'e3d455e850232b0291f88559c23ae6a5', '526c0506129d889af33524bbeb05d52c'),
  ('platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean,text[])',
    '3a61f3f645cf1004a0bab85450baffdf', 'a6b2d415823f31ff3b96da25c040fd55'),
  ('platform_private.order_money_core(uuid,uuid)',
    'a051ca66fd6c38710dbaedbbfe3b0197', 'b1eaab9bfb3bce8672cb61a46f03c663'),
  ('platform.revert_return(uuid,uuid,uuid)',
    '77678f124c715cb8bcf513648843d015', '7d2346898412b6d538454bac05edf4a4'),
  ('platform_private.order_charges_guard()',
    '78648e33f5c9a699a08285f607c6f387', 'e6c01b768ae5454e700a56ab50785316')
)
select g.fn, p.oid is not null as exists, md5(p.prosrc) as body_md5,
  case when p.oid is null then '(none)'
    when md5(p.prosrc) = g.guard_md5 then 'ok' else 'differs' end as guard,
  coalesce(md5(p.prosrc) = g.main_md5, false) as main_body
from guarded g
left join pg_proc p on p.oid = to_regprocedure(g.fn)
order by g.fn;
\echo ----- Their oids, settings and ACL (POST: the same oids, settings and ACL; only the bodies change)
select p.oid::regprocedure as fn, p.oid, p.prosecdef as definer, p.proconfig as settings, p.proacl as acl
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where (n.nspname, p.proname) in (('platform_private', 'settle_order_hold'),
  ('platform_private', 'cancel_reservation'), ('platform_private', 'order_balance'),
  ('platform_private', 'store_charges'), ('platform_private', 'order_money_core'),
  ('platform', 'revert_return'), ('platform_private', 'order_charges_guard'))
order by 1;

\echo
\echo ===== 3. The 8 new function names (PRE: 0 taken. POST: 8, 4 in platform_private and 4 in platform)
with new_fns (nsp, fn) as (values
  ('platform_private', 'void_order_charges'), ('platform_private', 'keep_written_off_credit'),
  ('platform_private', 'block_end_at'), ('platform_private', 'rental_change_allowed'),
  ('platform', 'extend_rental'), ('platform', 'swap_rental_unit'),
  ('platform', 'return_early'), ('platform', 'edit_return_time')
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
\echo ----- Count and one md5 over (oid, signature, md5 of body, settings, ACL), leaving out the seven
\echo -----   guarded names and the 8 new ones. POST: the same five values
with skip (nsp, fn) as (values
  ('platform_private', 'settle_order_hold'), ('platform_private', 'cancel_reservation'),
  ('platform_private', 'order_balance'), ('platform_private', 'store_charges'),
  ('platform_private', 'order_money_core'), ('platform', 'revert_return'),
  ('platform_private', 'order_charges_guard'),
  ('platform_private', 'void_order_charges'), ('platform_private', 'keep_written_off_credit'),
  ('platform_private', 'block_end_at'), ('platform_private', 'rental_change_allowed'),
  ('platform', 'extend_rental'), ('platform', 'swap_rental_unit'),
  ('platform', 'return_early'), ('platform', 'edit_return_time')
),
existing as (
  select p.oid, p.oid::regprocedure::text as fn, md5(p.prosrc) as body_md5,
    coalesce(p.proconfig::text, '') as settings, coalesce(p.proacl::text, '') as acl
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('platform', 'platform_private')
    and (n.nspname, p.proname) not in (select nsp, fn from skip)
)
select count(*) as functions,
  count(*) filter (where fn like 'platform.%') as in_platform,
  count(*) filter (where fn like 'platform_private.%') as in_platform_private,
  md5(string_agg(oid::text || ' ' || fn || ' ' || body_md5, ',' order by fn)) as all_of_them_md5,
  md5(string_agg(oid::text || ' ' || settings || ' ' || acl, ',' order by fn)) as settings_acl_md5
from existing;
\echo ----- Every function in platform and platform_private, with its settings and ACL
\echo -----   (POST: the same rows, but for the seven guarded bodies and the 8 new rows)
select n.nspname as schema, p.oid::regprocedure as fn, p.oid, md5(p.prosrc) as body_md5,
  p.prosecdef as definer, p.proconfig as settings, p.proacl as acl
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('platform', 'platform_private')
order by 2;

\echo
\echo ===== 5. Nothing in the way (PRE: no rows in the first two; the third lists only this session)
\echo =====    The push alters pricing_settings, reservations and rentals (ACCESS EXCLUSIVE, briefly;
\echo =====    the new checks scan each table once).
select l.pid, c.oid::regclass as tbl, l.mode, l.granted, a.usename, a.application_name, a.state,
  now() - a.xact_start as in_transaction_for
from pg_locks l
join pg_class c on c.oid = l.relation
left join pg_stat_activity a on a.pid = l.pid
where l.locktype = 'relation' and l.pid <> pg_backend_pid()
  and l.database = (select oid from pg_database where datname = current_database())
  and c.oid in ('platform.pricing_settings'::regclass, 'platform.reservations'::regclass,
    'platform.rentals'::regclass, 'platform.order_charges'::regclass,
    'platform.orders'::regclass, 'platform.units'::regclass, 'platform.unit_blocks'::regclass)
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
\echo =====    0 orders, 0 rentals, 0 order charges, 0 order lines, 0 payments)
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
\echo ----- Rentals by status and order charges by status (PRE and POST: no rows)
select status, count(*) as rentals from platform.rentals group by 1 order by 1;
select status, count(*) as order_charges from platform.order_charges group by 1 order by 1;
\echo ----- Units by status
select status, count(*) as units from platform.units group by 1 order by 1;
\echo ----- Stock movements by kind
select kind, count(*) as movements, sum(quantity) as quantity from platform.stock_movements group by 1 order by 1;

\echo
\echo ===== 7. What must NOT change (POST: every number as PRE, audit events and outbox included)
select t.slug,
  (select count(*) from platform.memberships m where m.tenant_id = t.id) as members,
  (select count(*) from platform.locations l where l.tenant_id = t.id) as locations,
  (select count(*) from platform.products p where p.tenant_id = t.id) as products,
  (select count(*) from platform.units u where u.tenant_id = t.id) as units,
  (select count(*) from platform.coupons c where c.tenant_id = t.id) as coupons,
  (select count(*) from platform.pricing_settings s where s.tenant_id = t.id) as pricing_settings,
  (select count(*) from platform.audit_events e where e.tenant_id = t.id) as audit_events
from platform.tenants t order by 1;
select
  (select count(*) from platform.tenants) as tenants,
  (select count(*) from platform.memberships) as members,
  (select count(*) from platform.pricing_settings) as pricing_settings,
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
\echo ----- notification_outbox by kind and status. POST: the same, unless the daily renewal job
\echo -----   ran in between (its newest created_at says so)
select kind, status, count(*) as rows, max(id) as highest_id, max(created_at) as newest
from platform.notification_outbox group by 1, 2 order by 1, 2;
select count(*) as outbox_rows, max(id) as highest_id from platform.notification_outbox;

\echo
\echo ===== 8. What the migration adds (PRE: all false. POST: all true)
select
  (select count(*) from information_schema.columns where table_schema = 'platform'
     and table_name = 'pricing_settings' and column_name in ('swap_options', 'swap_default',
       'swap_keep_discount', 'leftover_options', 'leftover_default')) = 5 as pricing_settings_5_columns,
  exists (select 1 from information_schema.columns where table_schema = 'platform'
     and table_name = 'reservations' and column_name = 'swapped_at') as reservations_swapped_at,
  exists (select 1 from information_schema.columns where table_schema = 'platform'
     and table_name = 'rentals' and column_name = 'late_charged') as rentals_late_charged,
  exists (select 1 from pg_constraint where conrelid = 'platform.pricing_settings'::regclass
    and conname = 'pricing_settings_swap_options_check') as check_swap_options,
  exists (select 1 from pg_constraint where conrelid = 'platform.pricing_settings'::regclass
    and conname = 'pricing_settings_leftover_options_check') as check_leftover_options,
  exists (select 1 from pg_constraint where conrelid = 'platform.reservations'::regclass
    and conname = 'reservations_swapped_at_check') as check_swapped_at;
\echo ----- Columns of the three tables (POST: as PRE plus the seven new columns)
select table_name, count(*) as columns from information_schema.columns
where table_schema = 'platform' and table_name in ('pricing_settings', 'reservations', 'rentals')
group by 1 order by 1;
\echo ----- Triggers on the three tables (POST: as PRE; the migration adds none)
select t.tgrelid::regclass as tbl, t.tgname, t.tgenabled as enabled, t.tgfoid::regprocedure as fn
from pg_trigger t
where t.tgrelid in ('platform.pricing_settings'::regclass, 'platform.reservations'::regclass,
    'platform.rentals'::regclass)
  and not t.tgisinternal
order by 1, 2;
\echo ----- Constraints on the three tables (POST: as PRE plus the three new checks)
select conrelid::regclass as tbl, conname, contype from pg_constraint
where conrelid in ('platform.pricing_settings'::regclass, 'platform.reservations'::regclass,
  'platform.rentals'::regclass)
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
\echo ----- Grants on the three tables the migration alters (POST: as PRE)
select c.relname as tbl,
  has_table_privilege('authenticated', c.oid, 'select') as auth_select,
  has_table_privilege('authenticated', c.oid, 'insert') as auth_insert,
  has_table_privilege('authenticated', c.oid, 'update') as auth_update,
  has_table_privilege('authenticated', c.oid, 'delete') as auth_delete,
  has_table_privilege('anon', c.oid, 'select') as anon_select,
  has_table_privilege('service_role', c.oid, 'select') as svc_select
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'platform' and c.relname in ('pricing_settings', 'reservations', 'rentals')
order by 1;

-- 10. The new columns, constraints and functions, in full. POST only: psql -v post=1.
\if :{?post}
\echo
\echo ===== 10. POST only
\echo ----- The new columns (pricing_settings: five, not null, with defaults; reservations.swapped_at
\echo -----   timestamptz and rentals.late_charged bigint, nullable, no default)
select table_name, column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'platform'
  and (table_name, column_name) in (('pricing_settings', 'swap_options'),
    ('pricing_settings', 'swap_default'), ('pricing_settings', 'swap_keep_discount'),
    ('pricing_settings', 'leftover_options'), ('pricing_settings', 'leftover_default'),
    ('reservations', 'swapped_at'), ('rentals', 'late_charged'))
order by 1, 2;
\echo ----- Every pricing_settings row at the defaults (expected: rows = at_defaults)
select count(*) as rows,
  count(*) filter (where swap_options = array['remainder', 'prorated', 'no_charge', 'manual']
    and swap_default = 'remainder' and swap_keep_discount
    and leftover_options = array['credit', 'refund', 'no_charge']
    and leftover_default = 'credit') as at_defaults
from platform.pricing_settings;
\echo ----- Nothing written to the two nullable columns (expected: 0 and 0)
select (select count(*) from platform.reservations where swapped_at is not null) as reservations_swapped,
  (select count(*) from platform.rentals where late_charged is not null) as rentals_late_charged;
\echo ----- The three new checks in full
select conrelid::regclass as tbl, conname, pg_get_constraintdef(oid) as definition from pg_constraint
where conname in ('pricing_settings_swap_options_check', 'pricing_settings_leftover_options_check',
  'reservations_swapped_at_check')
order by 1, 2;
\echo ----- Who may write the new columns: authenticated may read them and write none; anon nothing
select c.attname as col,
  has_column_privilege('authenticated', 'platform.' || t.relname, c.attname, 'select') as auth_select,
  has_column_privilege('authenticated', 'platform.' || t.relname, c.attname, 'insert') as auth_insert,
  has_column_privilege('authenticated', 'platform.' || t.relname, c.attname, 'update') as auth_update,
  has_column_privilege('anon', 'platform.' || t.relname, c.attname, 'select') as anon_select,
  has_column_privilege('anon', 'platform.' || t.relname, c.attname, 'update') as anon_update
from pg_attribute c join pg_class t on t.oid = c.attrelid
where t.oid = 'platform.pricing_settings'::regclass
  and c.attname in ('swap_options', 'swap_default', 'swap_keep_discount', 'leftover_options',
    'leftover_default')
order by 1;
\echo ----- The 4 new functions in platform: security definer, search_path empty, lock_timeout 6s on all;
\echo -----   authenticated on all; service_role on all but edit_return_time; never anon or PUBLIC
select p.oid::regprocedure as fn, p.prosecdef as security_definer, p.proconfig as settings,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
  has_function_privilege('service_role', p.oid, 'execute') as service_role,
  has_function_privilege('anon', p.oid, 'execute') as anon,
  exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public,
  md5(p.prosrc) as body_md5
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'platform'
  and p.proname in ('extend_rental', 'swap_rental_unit', 'return_early', 'edit_return_time')
order by 1;
\echo ----- The 4 new in platform_private: security definer and search_path empty on every one; no
\echo -----   lock_timeout; nobody signed in may execute any (authenticated, anon and PUBLIC all false)
select p.oid::regprocedure as fn, p.prosecdef as security_definer, p.proconfig as settings,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
  has_function_privilege('anon', p.oid, 'execute') as anon,
  exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public,
  md5(p.prosrc) as body_md5
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'platform_private'
  and p.proname in ('void_order_charges', 'keep_written_off_credit', 'block_end_at',
    'rental_change_allowed')
order by 1;
\echo ----- Summary (expected: platform 4, 4 definer, 4 empty search_path, 4 lock_timeout, 4 authenticated,
\echo -----   3 service_role, 0 anon, 0 PUBLIC; platform_private 4, 4 definer, 4 empty search_path,
\echo -----   0 lock_timeout, 0 authenticated, 0 anon, 0 PUBLIC)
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
where (n.nspname = 'platform' and p.proname in ('extend_rental', 'swap_rental_unit', 'return_early',
    'edit_return_time'))
  or (n.nspname = 'platform_private' and p.proname in ('void_order_charges', 'keep_written_off_credit',
    'block_end_at', 'rental_change_allowed'))
group by 1 order by 1;
\echo ----- The bodies are on main (expected: 15 rows, every one true)
with main_bodies (fn, md5) as (values
  ('platform.edit_return_time(uuid,uuid,uuid,jsonb)', '953807ca56bb7e1fe78bb7843fa9f033'),
  ('platform.extend_rental(uuid,uuid,uuid,jsonb)', '0f049ab80e1a716cdb9a8ffa5e1f600d'),
  ('platform.return_early(uuid,uuid,uuid,jsonb)', '3cc905b6ad880432313fe67b4cc6f039'),
  ('platform.revert_return(uuid,uuid,uuid)', '7d2346898412b6d538454bac05edf4a4'),
  ('platform.swap_rental_unit(uuid,uuid,uuid,jsonb)', 'd3df0f5faa81bf27f2c129d24d96363e'),
  ('platform_private.block_end_at(uuid,timestamptz,interval)', '8de54a0894fccae6848ccd26bcc2a9b7'),
  ('platform_private.cancel_reservation(uuid,uuid,uuid,text,text)', '708b6eb578717cd06f8a37fc87fb143c'),
  ('platform_private.keep_written_off_credit(uuid,uuid)', '4e29def432e9e73c4f3ab6a4f9937574'),
  ('platform_private.order_balance(uuid,uuid)', '526c0506129d889af33524bbeb05d52c'),
  ('platform_private.order_charges_guard()', 'e6c01b768ae5454e700a56ab50785316'),
  ('platform_private.order_money_core(uuid,uuid)', 'b1eaab9bfb3bce8672cb61a46f03c663'),
  ('platform_private.rental_change_allowed(uuid,text,text)', '1240a96c0120903f08d1271849542c20'),
  ('platform_private.settle_order_hold(uuid,uuid,timestamptz)', '12cb3cce747087b401f2d440b36b6663'),
  ('platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean,text[])',
    'a6b2d415823f31ff3b96da25c040fd55'),
  ('platform_private.void_order_charges(uuid,uuid)', '293493d5262d6d062424e3b3dc8375a9')
)
select m.fn, coalesce(md5(p.prosrc) = m.md5, false) as main_body
from main_bodies m left join pg_proc p on p.oid = to_regprocedure(m.fn)
order by 1;
\echo ----- No new or re-created function reads auth.uid() or auth.role() directly (expected: 0 rows)
select p.oid::regprocedure as fn
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where ((n.nspname = 'platform' and p.proname in ('extend_rental', 'swap_rental_unit', 'return_early',
    'edit_return_time', 'revert_return'))
  or (n.nspname = 'platform_private' and p.proname in ('void_order_charges', 'keep_written_off_credit',
    'block_end_at', 'rental_change_allowed', 'settle_order_hold', 'cancel_reservation',
    'order_balance', 'store_charges', 'order_money_core', 'order_charges_guard')))
  and p.prosrc ~ 'auth\.(uid|role)\(\)'
order by 1;
\endif

rollback;

-- EXPECTED DIFFERENCES between before and after, and no others:
--  1. 75 rows, latest 20261202000100, has_20261203000100 0 -> 76 rows, latest 20261203000100, 1.
--  2. The seven guarded bodies: guard ok -> differs, main_body false -> true. Same oids, settings and
--     ACL (create or replace keeps the ACL; the migration sets lock_timeout again where it was).
--  3. New names 0 -> 8 (4 platform_private, 4 platform).
--  4. Every other function: the same count and the same aggregate md5s (same oids, bodies, settings,
--     ACL). The per-function list changes only in the seven guarded body md5s and gains the 8 new rows.
--  5. Locks: only whatever sessions happen to be connected; nothing of the migration's.
--  6. Nothing: 0 reservations, 21 downtime blocks, no rentals, no charges.
--  7. Nothing: every count as before, pricing_settings, audit events and their highest id included
--     (the outbox only if the daily renewal job ran in between).
--  8. Every flag false -> true; pricing_settings +5 columns, reservations +1, rentals +1; triggers as
--     before; constraints as before plus the three new checks.
--  9. 38 tables, without_rls 0 both times; grants as before.
-- 10. POST only.
