-- PR 100 staging push (Phase 3, stage 5: 20261202000100_platform_order_edits).
-- Laid out as pr94-staging-checks.sql is. Run the WHOLE file before the push and
-- again after it, then compare the two outputs:
--
--   PGOPTIONS="-c default_transaction_read_only=on" psql -X -f pr100-staging-checks.sql            > before.txt
--   PGOPTIONS="-c default_transaction_read_only=on" psql -X -v post=1 -f pr100-staging-checks.sql  > after.txt
--
-- Everything here reads: the session is read-only (PGOPTIONS) and the one
-- transaction ends with rollback. Section 10 runs only with -v post=1: it reads
-- the columns, triggers and functions the migration creates, which do not
-- exist before.
--
-- No psql on the machine: it runs through the one in the Supabase Postgres image,
-- the file on standard input:
--   docker run --rm -i -e STAGING_DB_URL -e PGOPTIONS="-c default_transaction_read_only=on" \
--     --entrypoint sh <image> -c 'psql -X "$STAGING_DB_URL" [-v post=1] -f -' < pr100-staging-checks.sql
--
-- The migration re-creates five existing functions (create or replace, same
-- signatures, so the same oids), each behind the md5 guard in its section 1:
-- reserve_core, cancel_order, store_charges, settle_order_hold and
-- cancel_reservation. It adds two columns (rentals.canceled_at,
-- order_charges.voided_at), two triggers (rentals_canceled_at,
-- order_charges_guard), 15 new function names (8 in platform_private, 7 in
-- platform), and deletes no rows. Section 2 shows the five: PRE each must match
-- its guard ("ok"), or the push stops with nothing changed; POST each must
-- differ from the guard and match the body on main (md5 of the text between
-- the dollar quotes in the migration file, worked out from the file itself).
-- Section 4 proves nothing else is re-created: every other function in
-- platform and platform_private keeps its oid and its body, one by one and as
-- one aggregate. Sections 6 and 7 prove no row is deleted.

\pset pager off
\pset null '(null)'
begin transaction read only;

\echo
\echo ===== 1. Migrations applied (PRE: 74 rows, latest 20261201000100. POST: 75 rows, latest 20261202000100)
select count(*) as applied, max(version) as latest,
  count(*) filter (where version = '20261202000100') as has_20261202000100
from supabase_migrations.schema_migrations;

\echo
\echo ===== 2. The five guarded functions (PRE: all exist, guard "ok", main_body false.
\echo =====    POST: all exist, guard "differs", main_body true)
with guarded (fn, guard_md5, main_md5) as (values
  ('platform_private.reserve_core(uuid,jsonb,jsonb,jsonb)',
    'a37a2299609be7fa7e186b5f5a2a7ba2', 'cb2562c39d5104d6a1b38f5ad4205933'),
  ('platform.cancel_order(uuid,uuid,text,text)',
    '54680b77c7714ff22e9fce6cd399d9d1', '918acf280610e8a38b6c846b89965b2d'),
  ('platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean,text[])',
    '628b7309b9f957554451ecbc2d6514f3', '3a61f3f645cf1004a0bab85450baffdf'),
  ('platform_private.settle_order_hold(uuid,uuid,timestamptz)',
    '9e342a6a770b669be29c87b49121f1e0', 'f26ed4dc54191e4120c62a185805e27b'),
  ('platform_private.cancel_reservation(uuid,uuid,uuid,text,text)',
    '6da9aa9b8044065219fff8f1158e1dd1', 'a67486d5b12016e4c9b32e29211527eb')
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
where (n.nspname, p.proname) in (('platform_private', 'reserve_core'), ('platform', 'cancel_order'),
  ('platform_private', 'store_charges'), ('platform_private', 'settle_order_hold'),
  ('platform_private', 'cancel_reservation'))
order by 1;

\echo
\echo ===== 3. The 15 new function names (PRE: 0 taken. POST: 15, 8 in platform_private and 7 in platform)
with new_fns (nsp, fn) as (values
  ('platform_private', 'rentals_canceled_at'), ('platform_private', 'order_charges_guard'),
  ('platform_private', 'replace_charges'), ('platform_private', 'unit_free_except'),
  ('platform_private', 'unit_on_order'), ('platform_private', 'order_rental_ids'),
  ('platform_private', 'edit_answer'), ('platform_private', 'edit_charges'),
  ('platform', 'save_order'), ('platform', 'add_to_order'), ('platform', 'change_rental_dates'),
  ('platform', 'cancel_rental'), ('platform', 'unreserve_order'), ('platform', 'restore_order'),
  ('platform', 'swap_order_coupon')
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
\echo ----- Count and one md5 over (oid, signature, md5 of body, settings, ACL), leaving out the five
\echo -----   guarded names and the 15 new ones. POST: the same four values
with skip (nsp, fn) as (values
  ('platform_private', 'reserve_core'), ('platform', 'cancel_order'),
  ('platform_private', 'store_charges'), ('platform_private', 'settle_order_hold'),
  ('platform_private', 'cancel_reservation'),
  ('platform_private', 'rentals_canceled_at'), ('platform_private', 'order_charges_guard'),
  ('platform_private', 'replace_charges'), ('platform_private', 'unit_free_except'),
  ('platform_private', 'unit_on_order'), ('platform_private', 'order_rental_ids'),
  ('platform_private', 'edit_answer'), ('platform_private', 'edit_charges'),
  ('platform', 'save_order'), ('platform', 'add_to_order'), ('platform', 'change_rental_dates'),
  ('platform', 'cancel_rental'), ('platform', 'unreserve_order'), ('platform', 'restore_order'),
  ('platform', 'swap_order_coupon')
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
\echo -----   (POST: the same rows, but for the five guarded bodies and the 15 new rows)
select n.nspname as schema, p.oid::regprocedure as fn, p.oid, md5(p.prosrc) as body_md5,
  p.prosecdef as definer, p.proconfig as settings, p.proacl as acl
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('platform', 'platform_private')
order by 2;

\echo
\echo ===== 5. Nothing in the way (PRE: no rows in the first two; the third lists only this session)
\echo =====    The push alters rentals and order_charges (ACCESS EXCLUSIVE, briefly) and adds a
\echo =====    trigger to each.
select l.pid, c.oid::regclass as tbl, l.mode, l.granted, a.usename, a.application_name, a.state,
  now() - a.xact_start as in_transaction_for
from pg_locks l
join pg_class c on c.oid = l.relation
left join pg_stat_activity a on a.pid = l.pid
where l.locktype = 'relation' and l.pid <> pg_backend_pid()
  and l.database = (select oid from pg_database where datname = current_database())
  and c.oid in ('platform.rentals'::regclass, 'platform.order_charges'::regclass,
    'platform.orders'::regclass, 'platform.reservations'::regclass,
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
\echo ----- notification_outbox by kind and status. POST: the same, unless the daily renewal job
\echo -----   ran in between (its newest created_at says so)
select kind, status, count(*) as rows, max(id) as highest_id, max(created_at) as newest
from platform.notification_outbox group by 1, 2 order by 1, 2;
select count(*) as outbox_rows, max(id) as highest_id from platform.notification_outbox;

\echo
\echo ===== 8. What the migration adds (PRE: all false. POST: all true)
select
  exists (select 1 from information_schema.columns where table_schema = 'platform'
     and table_name = 'rentals' and column_name = 'canceled_at') as rentals_canceled_at,
  exists (select 1 from information_schema.columns where table_schema = 'platform'
     and table_name = 'order_charges' and column_name = 'voided_at') as order_charges_voided_at,
  exists (select 1 from pg_trigger where tgname = 'rentals_canceled_at'
    and tgrelid = 'platform.rentals'::regclass and not tgisinternal) as trigger_rentals_canceled_at,
  exists (select 1 from pg_trigger where tgname = 'order_charges_guard'
    and tgrelid = 'platform.order_charges'::regclass and not tgisinternal) as trigger_order_charges_guard;
\echo ----- Triggers on rentals and order_charges (POST: as PRE plus rentals_canceled_at and order_charges_guard)
select t.tgrelid::regclass as tbl, t.tgname, t.tgenabled as enabled, t.tgfoid::regprocedure as fn
from pg_trigger t
where t.tgrelid in ('platform.rentals'::regclass, 'platform.order_charges'::regclass)
  and not t.tgisinternal
order by 1, 2;
\echo ----- Constraints on rentals and order_charges (POST: as PRE; the migration adds none)
select conrelid::regclass as tbl, conname, contype from pg_constraint
where conrelid in ('platform.rentals'::regclass, 'platform.order_charges'::regclass)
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
\echo ----- Grants on the two tables the migration alters (POST: as PRE)
select c.relname as tbl,
  has_table_privilege('authenticated', c.oid, 'select') as auth_select,
  has_table_privilege('authenticated', c.oid, 'insert') as auth_insert,
  has_table_privilege('authenticated', c.oid, 'update') as auth_update,
  has_table_privilege('anon', c.oid, 'select') as anon_select,
  has_table_privilege('service_role', c.oid, 'select') as svc_select
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'platform' and c.relname in ('rentals', 'order_charges')
order by 1;

-- 10. The new columns, triggers and functions, in full. POST only: psql -v post=1.
\if :{?post}
\echo
\echo ===== 10. POST only
\echo ----- The new columns (both timestamptz, nullable, no default)
select table_name, column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'platform'
  and (table_name, column_name) in (('rentals', 'canceled_at'), ('order_charges', 'voided_at'))
order by 1, 2;
\echo ----- Nothing written to the new columns (expected: 0 and 0)
select (select count(*) from platform.rentals where canceled_at is not null) as rentals_with_canceled_at,
  (select count(*) from platform.order_charges where voided_at is not null) as charges_with_voided_at;
\echo ----- The two new triggers in full (rentals_canceled_at: before insert or update of status;
\echo -----   order_charges_guard: before update; both for each row)
select tgrelid::regclass as tbl, tgname, pg_get_triggerdef(oid) as definition from pg_trigger
where tgname in ('rentals_canceled_at', 'order_charges_guard') and not tgisinternal
order by 1, 2;
\echo ----- The 7 new functions in platform: security definer, search_path empty, lock_timeout 6s on all;
\echo -----   authenticated on all; service_role on all but unreserve_order; never anon or PUBLIC
select p.oid::regprocedure as fn, p.prosecdef as security_definer, p.proconfig as settings,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
  has_function_privilege('service_role', p.oid, 'execute') as service_role,
  has_function_privilege('anon', p.oid, 'execute') as anon,
  exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public,
  md5(p.prosrc) as body_md5
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'platform'
  and p.proname in ('save_order', 'add_to_order', 'change_rental_dates', 'cancel_rental',
    'unreserve_order', 'restore_order', 'swap_order_coupon')
order by 1;
\echo ----- The 8 new in platform_private: security definer and search_path empty on every one; no
\echo -----   lock_timeout; nobody signed in may execute any (authenticated, anon and PUBLIC all false)
select p.oid::regprocedure as fn, p.prosecdef as security_definer, p.proconfig as settings,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
  has_function_privilege('anon', p.oid, 'execute') as anon,
  exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public,
  md5(p.prosrc) as body_md5
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'platform_private'
  and p.proname in ('rentals_canceled_at', 'order_charges_guard', 'replace_charges',
    'unit_free_except', 'unit_on_order', 'order_rental_ids', 'edit_answer', 'edit_charges')
order by 1;
\echo ----- Summary (expected: platform 7, 7 definer, 7 empty search_path, 7 lock_timeout, 7 authenticated,
\echo -----   6 service_role, 0 anon, 0 PUBLIC; platform_private 8, 8 definer, 8 empty search_path,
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
where (n.nspname = 'platform' and p.proname in ('save_order', 'add_to_order', 'change_rental_dates',
    'cancel_rental', 'unreserve_order', 'restore_order', 'swap_order_coupon'))
  or (n.nspname = 'platform_private' and p.proname in ('rentals_canceled_at', 'order_charges_guard',
    'replace_charges', 'unit_free_except', 'unit_on_order', 'order_rental_ids', 'edit_answer',
    'edit_charges'))
group by 1 order by 1;
\echo ----- The bodies are on main (expected: 20 rows, every one true)
with main_bodies (fn, md5) as (values
  ('platform.add_to_order(uuid,uuid,jsonb)', 'eba9c62537f962358c43908672f2dd7a'),
  ('platform.cancel_order(uuid,uuid,text,text)', '918acf280610e8a38b6c846b89965b2d'),
  ('platform.cancel_rental(uuid,uuid,uuid,jsonb)', '348bbab4ca00a5c97682660b05b4581e'),
  ('platform.change_rental_dates(uuid,uuid,jsonb)', 'c11faf165000a4279c3177317b75d8fa'),
  ('platform.restore_order(uuid,uuid)', '6cdcf23785d725d7d4ebdeb9a7ebde4d'),
  ('platform.save_order(uuid,uuid,jsonb)', '6d69c0f402eff63a3c16469d841dc90e'),
  ('platform.swap_order_coupon(uuid,uuid,jsonb)', 'd18bec78c732d0a1a32281b6a32fc8e0'),
  ('platform.unreserve_order(uuid,uuid)', '4bb05cdc74759f588def972d1828c6ad'),
  ('platform_private.cancel_reservation(uuid,uuid,uuid,text,text)', 'a67486d5b12016e4c9b32e29211527eb'),
  ('platform_private.edit_answer(uuid,uuid)', 'c0c84f86fc01193fc94ecd45e43f0cb3'),
  ('platform_private.edit_charges(uuid,uuid,jsonb,text[])', 'd7f27138b12dfe2835bfcf695a7a6a83'),
  ('platform_private.order_charges_guard()', '78648e33f5c9a699a08285f607c6f387'),
  ('platform_private.order_rental_ids(uuid,uuid)', '14e8d9cf33e1b4bc9c3d06727f34e72d'),
  ('platform_private.rentals_canceled_at()', 'd105a82c7830fac783693d595d5fddcd'),
  ('platform_private.replace_charges(uuid,uuid,jsonb,boolean,boolean)', 'ffa29a06e5a6f29bbe890113e9994560'),
  ('platform_private.reserve_core(uuid,jsonb,jsonb,jsonb)', 'cb2562c39d5104d6a1b38f5ad4205933'),
  ('platform_private.settle_order_hold(uuid,uuid,timestamptz)', 'f26ed4dc54191e4120c62a185805e27b'),
  ('platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean,text[])',
    '3a61f3f645cf1004a0bab85450baffdf'),
  ('platform_private.unit_free_except(uuid,tstzrange,uuid[])', 'f189b3ee5147f543b524b265002ae21c'),
  ('platform_private.unit_on_order(uuid,uuid,tstzrange,uuid[])', '4c8d27cd99f44e6fb2a2632e6b76173d')
)
select m.fn, coalesce(md5(p.prosrc) = m.md5, false) as main_body
from main_bodies m left join pg_proc p on p.oid = to_regprocedure(m.fn)
order by 1;
\echo ----- No new or re-created function reads auth.uid() or auth.role() directly (expected: 0 rows)
select p.oid::regprocedure as fn
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where ((n.nspname = 'platform' and p.proname in ('save_order', 'add_to_order', 'change_rental_dates',
    'cancel_rental', 'unreserve_order', 'restore_order', 'swap_order_coupon', 'cancel_order'))
  or (n.nspname = 'platform_private' and p.proname in ('rentals_canceled_at', 'order_charges_guard',
    'replace_charges', 'unit_free_except', 'unit_on_order', 'order_rental_ids', 'edit_answer',
    'edit_charges', 'reserve_core', 'store_charges', 'settle_order_hold', 'cancel_reservation')))
  and p.prosrc ~ 'auth\.(uid|role)\(\)'
order by 1;
\endif

rollback;

-- EXPECTED DIFFERENCES between before and after, and no others:
--  1. 74 rows, latest 20261201000100, has_20261202000100 0 -> 75 rows, latest 20261202000100, 1.
--  2. The five guarded bodies: guard ok -> differs, main_body false -> true. Same oids, settings and
--     ACL (create or replace keeps the ACL; the migration sets lock_timeout again where it was).
--  3. New names 0 -> 15 (8 platform_private, 7 platform).
--  4. Every other function: the same count and the same aggregate md5s (same oids, bodies, settings,
--     ACL). The per-function list changes only in the five guarded body md5s and gains the 15 new rows.
--  5. Locks: only whatever sessions happen to be connected; nothing of the migration's.
--  6. Nothing: 0 reservations, 21 downtime blocks, no rentals, no charges.
--  7. Nothing: every count as before, audit events and their highest id included (the outbox only if
--     the daily renewal job ran in between).
--  8. Every flag false -> true; rentals and order_charges gain the two triggers; constraints as before.
--  9. 38 tables, without_rls 0 both times; grants as before.
-- 10. POST only.
