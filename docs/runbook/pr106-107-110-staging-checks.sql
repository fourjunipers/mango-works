-- PRs 106 (follow-up), 107 and 110 staging push: 20261206000100_platform_deposit_fixes,
-- 20261207000100_platform_return_time_rule and 20261208000100_platform_order_follow_ups,
-- pushed together. Laid out as pr103-105-staging-checks.sql is. Run the WHOLE file before
-- the push and again after it, then compare the two outputs:
--
--   PGOPTIONS="-c default_transaction_read_only=on" psql -X -f pr106-107-110-staging-checks.sql > before.txt
--   PGOPTIONS="-c default_transaction_read_only=on" psql -X -v post=1 -f pr106-107-110-staging-checks.sql > after.txt
--
-- Everything here reads: the session is read-only (PGOPTIONS) and the one transaction ends
-- with rollback. Section 12 runs only with -v post=1: it reads what the migrations create.
--
-- No psql on the machine: it runs through the one in the Supabase Postgres image, the file
-- on standard input:
--   docker run --rm -i -e STAGING_DB_URL -e PGOPTIONS="-c default_transaction_read_only=on" \
--     --entrypoint sh <image> -c 'psql -X "$STAGING_DB_URL" [-v post=1] -f -' < pr106-107-110-staging-checks.sql
--
-- What the three migrations do (read from the files at 65eb536):
--  * 20261206000100 re-creates 5 functions behind its md5 guard (deposit_left, order_deposits
--    and order_money_core in platform_private, platform.swap_rental_unit, rentals_past_end)
--    and creates 1 (platform_private.deposits_required). No table change, no row written.
--  * 20261207000100 re-creates 1 function behind its guard (platform.return_rental: a
--    back-dated return needs staff_can_edit_return_time and a reason; "no_late_charge").
--  * 20261208000100 re-creates 9 functions behind its guard (store_charges, edit_return_time,
--    swap_rental_unit again, order_history, order_view, edit_charges, extend_rental,
--    return_early, revert_return) and creates 3 (price_change_rules_for,
--    set_price_change_rules, price_change_rules_moved, in platform_private). On
--    platform.order_lines it replaces order_lines_override_check (a reason now needs only
--    who gave it), adds price_change_num, price_change_den (bigint) and price_change_carried
--    (boolean not null default false) and the check order_lines_price_change_check. It
--    re-states edit_return_time's and revert_return's grants: authenticated only.
--  Fifteen function names are re-created (swap_rental_unit twice, so 14 distinct); four are
--  new. Section 2: PRE every guard "ok" (swap_rental_unit against 20261206000100's guard),
--  or the push stops with nothing changed; POST every body as on main. Section 4 proves no
--  other function is re-created; sections 6 and 7 that no row changes; section 8 that the
--  order_lines constraints can be added.

\pset pager off
\pset null '(null)'
begin transaction read only;

\echo
\echo ===== 1. Migrations applied (PRE: 78 rows, latest 20261205000100. POST: 81 rows, latest 20261208000100)
select count(*) as applied, max(version) as latest,
  count(*) filter (where version = '20261206000100') as has_20261206000100,
  count(*) filter (where version = '20261207000100') as has_20261207000100,
  count(*) filter (where version = '20261208000100') as has_20261208000100
from supabase_migrations.schema_migrations;

\echo
\echo ===== 2. The 14 guarded functions (PRE: every one exists, guard "ok", main_body false.
\echo =====    POST: every one exists, guard "differs", main_body true)
-- guard_md5: what the first migration that re-creates it expects (swap_rental_unit:
-- 20261206000100's). main_md5: md5 of the text between the dollar quotes of its last
-- definition in the three files at 65eb536.
\set guarded '(values (''20261206000100'', ''platform_private.deposit_left(uuid)'', ''9f27952485edb5e2e70554ee43619a2c'', ''157904273097cc40ffd4df7618d780cc''), (''20261206000100'', ''platform_private.order_deposits(uuid,uuid)'', ''e4973f154c066396c7a7ffa6ac799bf4'', ''a2878ffe68973996d36a92b57336d9b7''), (''20261206000100'', ''platform_private.order_money_core(uuid,uuid)'', ''b1eaab9bfb3bce8672cb61a46f03c663'', ''0ecbc2877ddbd4efe769620715fe7cde''), (''20261206000100'', ''platform.swap_rental_unit(uuid,uuid,uuid,jsonb)'', ''d3df0f5faa81bf27f2c129d24d96363e'', ''d7e077a06ebbbd2ef62723d5371ce1f6''), (''20261206000100'', ''platform_private.rentals_past_end(timestamp with time zone,uuid)'', ''48485d6db74a9a2e6b38ac84bd4c8175'', ''2137b7736cfcf856623004ed6cc0b29f''), (''20261207000100'', ''platform.return_rental(uuid,uuid,uuid,jsonb)'', ''05e0ebea6695fd838aa4dfac5d44b82b'', ''634873c0d1a27586c0d5fd6b88bbba41''), (''20261208000100'', ''platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean,text[])'', ''a6b2d415823f31ff3b96da25c040fd55'', ''079ad4426047658f1acab669a180fe47''), (''20261208000100'', ''platform.edit_return_time(uuid,uuid,uuid,jsonb)'', ''953807ca56bb7e1fe78bb7843fa9f033'', ''ce0d9083900cfa2d0bba681138fbf9cb''), (''20261208000100'', ''platform.order_history(uuid,uuid)'', ''1882b01d97a6f922fd7a77ebb4818243'', ''637cd4fb0af36c71a45cb1aab68dbb5b''), (''20261208000100'', ''platform.order_view(uuid,uuid)'', ''c8ec31b3d0b81e8a8187edd1bd8c1c85'', ''ac1cb84af7b5a55ea6859c8ae29d30b5''), (''20261208000100'', ''platform_private.edit_charges(uuid,uuid,jsonb,text[])'', ''d7f27138b12dfe2835bfcf695a7a6a83'', ''a5b7f65495ad2cd1840e6f2042b09f00''), (''20261208000100'', ''platform.extend_rental(uuid,uuid,uuid,jsonb)'', ''0f049ab80e1a716cdb9a8ffa5e1f600d'', ''1277504170aed2a424400ff3b92f8e6e''), (''20261208000100'', ''platform.return_early(uuid,uuid,uuid,jsonb)'', ''3cc905b6ad880432313fe67b4cc6f039'', ''1c211def7dda1432e6231b8c85e689f0''), (''20261208000100'', ''platform.revert_return(uuid,uuid,uuid)'', ''7d2346898412b6d538454bac05edf4a4'', ''187dfac0f1ea0710c7e1a531ad1394e1''))'
select g.mig, g.fn, p.oid is not null as exists, md5(p.prosrc) as body_md5,
  case when p.oid is null then '(none)'
    when md5(p.prosrc) = g.guard_md5 then 'ok' else 'differs' end as guard,
  coalesce(md5(p.prosrc) = g.main_md5, false) as main_body
from :guarded as g (mig, fn, guard_md5, main_md5)
left join pg_proc p on p.oid = to_regprocedure(g.fn)
order by g.mig, g.fn;
\echo ----- Summary (PRE: 14, 14 ok, 0 on main. POST: 14, 0 ok, 14 on main)
select count(*) as listed, count(p.oid) as present,
  count(*) filter (where md5(p.prosrc) = g.guard_md5) as guard_ok,
  count(*) filter (where md5(p.prosrc) = g.main_md5) as on_main
from :guarded as g (mig, fn, guard_md5, main_md5)
left join pg_proc p on p.oid = to_regprocedure(g.fn);
\echo ----- Their oid, settings and ACL (POST: the same oid and settings; ACL as PRE but for
\echo -----   edit_return_time and revert_return, whose grants the migration states: authenticated only)
select p.oid::regprocedure as fn, p.oid, p.prosecdef as definer, p.proconfig as settings, p.proacl as acl
from :guarded as g (mig, fn, guard_md5, main_md5)
join pg_proc p on p.oid = to_regprocedure(g.fn)
order by 1;

\echo
\echo ===== 3. The 4 new function names (PRE: 0 taken. POST: 4, all in platform_private;
\echo =====    1 from 20261206000100, 3 from 20261208000100)
\set new_fns '(values (''20261206000100'', ''platform_private'', ''deposits_required''), (''20261208000100'', ''platform_private'', ''price_change_rules_for''), (''20261208000100'', ''platform_private'', ''set_price_change_rules''), (''20261208000100'', ''platform_private'', ''price_change_rules_moved''))'
select f.mig, count(*) as new_names_listed, count(p.oid) as functions_with_those_names
from :new_fns as f (mig, nsp, fn)
left join pg_namespace n on n.nspname = f.nsp
left join pg_proc p on p.pronamespace = n.oid and p.proname = f.fn
group by rollup (f.mig) order by f.mig nulls last;

\echo
\echo ===== 4. Every other function is not re-created (PRE is the baseline. POST: identical)
\echo ----- Count and one md5 over (oid, signature, md5 of body), one over (oid, settings, ACL),
\echo -----   leaving out the 14 guarded names and the 4 new ones. POST: the same five values
with existing as (
  select p.oid, p.oid::regprocedure::text as fn, md5(p.prosrc) as body_md5,
    coalesce(p.proconfig::text, '') as settings, coalesce(p.proacl::text, '') as acl
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('platform', 'platform_private')
    and p.oid not in (select to_regprocedure(g.fn) from :guarded as g (mig, fn, guard_md5, main_md5)
      where to_regprocedure(g.fn) is not null)
    and (n.nspname, p.proname) not in (select nsp, fn from :new_fns as f (mig, nsp, fn))
)
select count(*) as functions,
  count(*) filter (where fn like 'platform.%') as in_platform,
  count(*) filter (where fn like 'platform_private.%') as in_platform_private,
  md5(string_agg(oid::text || ' ' || fn || ' ' || body_md5, ',' order by fn)) as all_of_them_md5,
  md5(string_agg(oid::text || ' ' || settings || ' ' || acl, ',' order by fn)) as settings_acl_md5
from existing;
\echo ----- Functions in platform and platform_private in all (POST: PRE + 4)
select count(*) as functions,
  count(*) filter (where n.nspname = 'platform') as in_platform,
  count(*) filter (where n.nspname = 'platform_private') as in_platform_private
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('platform', 'platform_private');
\echo ----- Overloads of the re-created names (PRE and POST: exactly one function per name)
select n.nspname || '.' || p.proname as name, count(*) as functions
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('platform', 'platform_private')
  and p.proname in ('deposit_left', 'order_deposits', 'order_money_core', 'swap_rental_unit',
    'rentals_past_end', 'return_rental', 'store_charges', 'edit_return_time', 'order_history',
    'order_view', 'edit_charges', 'extend_rental', 'return_early', 'revert_return')
group by 1 order by 1;

\echo
\echo ===== 5. Nothing in the way (PRE: no rows in the first two; the third lists only this session)
\echo =====    The push alters order_lines (ACCESS EXCLUSIVE, briefly; the two checks scan it once).
select l.pid, c.oid::regclass as tbl, l.mode, l.granted, a.usename, a.application_name, a.state,
  now() - a.xact_start as in_transaction_for
from pg_locks l
join pg_class c on c.oid = l.relation
left join pg_stat_activity a on a.pid = l.pid
where l.locktype = 'relation' and l.pid <> pg_backend_pid()
  and l.database = (select oid from pg_database where datname = current_database())
  and c.oid in ('platform.order_lines'::regclass, 'platform.order_charges'::regclass,
    'platform.orders'::regclass, 'platform.rentals'::regclass, 'platform.reservations'::regclass,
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
\echo ===== 6. Booking and order rows (PRE and POST the same, unless a job settled or archived an order)
select status, count(*) as orders from platform.orders group by 1 order by 1;
select state, count(*) as reservations from platform.reservations group by 1 order by 1;
select status, count(*) as rentals from platform.rentals group by 1 order by 1;
select status, count(*) as order_charges from platform.order_charges group by 1 order by 1;
select
  count(*) as blocks_total,
  count(*) filter (where kind = 'downtime') as downtime,
  count(*) filter (where kind = 'allocation') as allocation,
  count(*) filter (where kind = 'hold') as hold,
  count(*) filter (where kind = 'transfer') as transfer
from platform.unit_blocks;
\echo ----- Units by status
select status, count(*) as units from platform.units group by 1 order by 1;

\echo
\echo ===== 7. What must NOT change (POST: every number as PRE)
select
  (select count(*) from platform.tenants) as tenants,
  (select count(*) from platform.memberships) as members,
  (select count(*) from platform.pricing_settings) as pricing_settings,
  (select count(*) from platform.locations) as locations,
  (select count(*) from platform.products) as products,
  (select count(*) from platform.units) as units,
  (select count(*) from platform.unit_blocks) as unit_blocks,
  (select count(*) from platform.unit_renewals) as unit_renewals,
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
select count(*) as outbox_rows, max(id) as highest_id from platform.notification_outbox;

\echo
\echo ===== 8. order_lines: what 20261208000100 meets
\echo ----- Would fail the push (PRE: both 0, or the new checks refuse and the push stops with
\echo -----   nothing changed): a line with override_by (the new check asks a ratio of it) or
\echo -----   with override_reason
select count(*) as lines,
  count(*) filter (where override_by is not null) as with_override_by,
  count(*) filter (where override_reason is not null) as with_override_reason
from platform.order_lines;
\echo ----- The three new columns (PRE: 0. POST: 3)
select count(*) as new_columns_present from information_schema.columns
where table_schema = 'platform' and table_name = 'order_lines'
  and column_name in ('price_change_num', 'price_change_den', 'price_change_carried');
\echo ----- Columns of order_lines (POST: +3)
select count(*) as columns from information_schema.columns
where table_schema = 'platform' and table_name = 'order_lines';
\echo ----- Constraints on order_lines (PRE: order_lines_override_check there, asking a reason of
\echo -----   every override_by; no order_lines_price_change_check. POST: the override check with
\echo -----   the new rule, plus order_lines_price_change_check; every other as PRE)
select conname, contype,
  case when conname in ('order_lines_override_check', 'order_lines_price_change_check')
    then pg_get_constraintdef(oid) end as definition
from pg_constraint where conrelid = 'platform.order_lines'::regclass
order by 1;
\echo ----- Triggers and indexes on order_lines (POST: as PRE)
select tgname, tgenabled as enabled, tgfoid::regprocedure as fn
from pg_trigger where tgrelid = 'platform.order_lines'::regclass and not tgisinternal order by 1;
select indexname from pg_indexes where schemaname = 'platform' and tablename = 'order_lines' order by 1;

\echo
\echo ===== 9. RLS is on for every table in platform (PRE and POST: without_rls 0, the same count)
select count(*) as platform_tables,
  count(*) filter (where c.relrowsecurity) as with_rls,
  count(*) filter (where not c.relrowsecurity) as without_rls,
  coalesce(string_agg(c.relname, ', ' order by c.relname) filter (where not c.relrowsecurity), '(none)')
    as tables_without_rls
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'platform' and c.relkind = 'r';
\echo ----- Grants on order_lines (POST: as PRE)
select c.relname as tbl,
  has_table_privilege('authenticated', c.oid, 'select') as auth_select,
  has_table_privilege('authenticated', c.oid, 'insert') as auth_insert,
  has_table_privilege('authenticated', c.oid, 'update') as auth_update,
  has_table_privilege('authenticated', c.oid, 'delete') as auth_delete,
  has_table_privilege('anon', c.oid, 'select') as anon_select,
  has_table_privilege('service_role', c.oid, 'select') as svc_select
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'platform' and c.relname = 'order_lines';

\echo
\echo ===== 10. pg_cron (PRE and POST: the same five jobs, the same md5; none of the three
\echo =====     migrations schedules or changes a job)
select to_regclass('cron.job') is not null as has_cron_job \gset
\if :has_cron_job
select jobid, jobname, schedule, active, username from cron.job order by jobid;
select count(*) as jobs, md5(string_agg(jobid || ' ' || coalesce(jobname, '') || ' ' || schedule || ' '
  || command || ' ' || active::text || ' ' || username, ',' order by jobid)) as jobs_md5
from cron.job;
\else
\echo (no cron.job table: pg_cron is not installed)
\endif

\echo
\echo ===== 11. The five other functions the guards name stay put (PRE and POST: unchanged here; the
\echo =====     edits re-created by 20261208000100 call them, they are not re-created)
select p.oid::regprocedure as fn, md5(p.prosrc) as body_md5
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'platform_private'
  and p.proname in ('replace_charges', 'staff_may', 'status_caller', 'app_uid', 'app_role')
order by 1;

-- 12. What the migrations created, in full. POST only: psql -v post=1.
\if :{?post}
\echo
\echo ===== 12. POST only
\echo ----- Signatures of the 18 new or re-created functions (expected: as listed in section 2 and
\echo -----   the four new: deposits_required(uuid,uuid); price_change_rules_for,
\echo -----   set_price_change_rules and price_change_rules_moved (uuid,uuid,uuid[],uuid[],uuid[]))
select n.nspname || '.' || p.proname as name, pg_get_function_identity_arguments(p.oid) as args,
  pg_get_function_result(p.oid) as returns, p.prosecdef as definer, p.provolatile as volatility,
  p.proconfig as settings
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where (n.nspname, p.proname) in (select nsp, fn from :new_fns as f (mig, nsp, fn))
   or p.oid in (select to_regprocedure(g.fn) from :guarded as g (mig, fn, guard_md5, main_md5))
order by 1;
\echo ----- The four new bodies are on main (expected: 4 listed, 4 on main)
with main_bodies (nsp, fn, md5) as (values
  ('platform_private', 'deposits_required', 'deacb793c3cdae0689d9d4a4a05aa096'),
  ('platform_private', 'price_change_rules_for', '0cb9730310480006c25799b6362a22d7'),
  ('platform_private', 'set_price_change_rules', 'f748ac507836e0d5a4c35efc63dfe925'),
  ('platform_private', 'price_change_rules_moved', 'eb63756a23b28e1c41596acd96875bee')
)
select count(*) as listed,
  count(*) filter (where exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = m.nsp and p.proname = m.fn and md5(p.prosrc) = m.md5)) as on_main
from main_bodies m;
\echo ----- What the new bodies say (expected: every column true)
select
  (select prosrc ~ 'no_late_charge' from pg_proc
     where oid = 'platform.edit_return_time(uuid,uuid,uuid,jsonb)'::regprocedure) as edit_return_time_no_late_charge,
  (select prosrc ~ 'no_late_charge' and prosrc ~ 'back_dated_not_allowed' and prosrc ~ 'reason_needed'
     from pg_proc where oid = 'platform.return_rental(uuid,uuid,uuid,jsonb)'::regprocedure) as return_rental_rule,
  (select prosrc ~ 'price_changed' and prosrc ~ 'override_reason' and prosrc ~ 'price_change_not_allowed'
     and prosrc ~ 'price_change_carried' and prosrc ~ 'price_change_dropped'
     from pg_proc where oid = 'platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean,text[])'::regprocedure)
     as store_charges_price_change,
  (select prosrc ~ 'price_change_not_allowed' from pg_proc
     where oid = 'platform.swap_rental_unit(uuid,uuid,uuid,jsonb)'::regprocedure) as swap_needs_permission,
  (select prosrc ~ 'deposits_required' from pg_proc
     where oid = 'platform_private.order_money_core(uuid,uuid)'::regprocedure) as money_core_reads_required;
\echo ----- Who may execute (expected: every row true)
with want (fn, role, may) as (values
  ('platform_private.deposit_left(uuid)', 'authenticated', false),
  ('platform_private.deposits_required(uuid,uuid)', 'authenticated', false),
  ('platform_private.order_deposits(uuid,uuid)', 'authenticated', false),
  ('platform_private.order_money_core(uuid,uuid)', 'authenticated', false),
  ('platform_private.rentals_past_end(timestamptz,uuid)', 'authenticated', false),
  ('platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean,text[])', 'authenticated', false),
  ('platform_private.price_change_rules_for(uuid,uuid,uuid[],uuid[],uuid[])', 'authenticated', false),
  ('platform_private.set_price_change_rules(uuid,uuid,uuid[],uuid[],uuid[])', 'authenticated', false),
  ('platform_private.price_change_rules_moved(uuid,uuid,uuid[],uuid[],uuid[])', 'authenticated', false),
  ('platform_private.edit_charges(uuid,uuid,jsonb,text[])', 'authenticated', false),
  ('platform.swap_rental_unit(uuid,uuid,uuid,jsonb)', 'authenticated', true),
  ('platform.swap_rental_unit(uuid,uuid,uuid,jsonb)', 'service_role', true),
  ('platform.return_rental(uuid,uuid,uuid,jsonb)', 'authenticated', true),
  ('platform.return_rental(uuid,uuid,uuid,jsonb)', 'service_role', true),
  ('platform.extend_rental(uuid,uuid,uuid,jsonb)', 'authenticated', true),
  ('platform.extend_rental(uuid,uuid,uuid,jsonb)', 'service_role', true),
  ('platform.return_early(uuid,uuid,uuid,jsonb)', 'authenticated', true),
  ('platform.return_early(uuid,uuid,uuid,jsonb)', 'service_role', true),
  ('platform.order_history(uuid,uuid)', 'authenticated', true),
  ('platform.order_history(uuid,uuid)', 'service_role', true),
  ('platform.order_view(uuid,uuid)', 'authenticated', true),
  ('platform.order_view(uuid,uuid)', 'service_role', true),
  ('platform.edit_return_time(uuid,uuid,uuid,jsonb)', 'authenticated', true),
  ('platform.edit_return_time(uuid,uuid,uuid,jsonb)', 'service_role', false),
  ('platform.revert_return(uuid,uuid,uuid)', 'authenticated', true),
  ('platform.revert_return(uuid,uuid,uuid)', 'service_role', false)
)
select w.fn, w.role, w.may as expected,
  coalesce(has_function_privilege(w.role, to_regprocedure(w.fn), 'execute') = w.may, false) as as_expected
from want w order by 1, 2;
\echo ----- anon and PUBLIC on all 18 (expected: 0, 0); empty search_path and 6-second lock timeouts
select count(*) as fns,
  count(*) filter (where has_function_privilege('anon', p.oid, 'execute')) as anon,
  count(*) filter (where exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where a.grantee = 0 and a.privilege_type = 'EXECUTE')) as public,
  count(*) filter (where 'search_path=""' = any (p.proconfig)) as empty_search_path,
  count(*) filter (where 'lock_timeout=6s' = any (p.proconfig)) as lock_timeout_6s
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where (n.nspname, p.proname) in (select nsp, fn from :new_fns as f (mig, nsp, fn))
   or p.oid in (select to_regprocedure(g.fn) from :guarded as g (mig, fn, guard_md5, main_md5));
\echo ----- The 6-second lock timeout on the six order functions (expected: 6 rows, every one true)
select p.oid::regprocedure as fn, 'lock_timeout=6s' = any (p.proconfig) as lock_timeout_6s
from pg_proc p
where p.oid in ('platform.swap_rental_unit(uuid,uuid,uuid,jsonb)'::regprocedure,
  'platform.return_rental(uuid,uuid,uuid,jsonb)'::regprocedure,
  'platform.edit_return_time(uuid,uuid,uuid,jsonb)'::regprocedure,
  'platform.extend_rental(uuid,uuid,uuid,jsonb)'::regprocedure,
  'platform.return_early(uuid,uuid,uuid,jsonb)'::regprocedure,
  'platform.revert_return(uuid,uuid,uuid)'::regprocedure)
order by 1;
\echo ----- No new or re-created function reads auth.uid() or auth.role() directly (expected: 0 rows)
select p.oid::regprocedure as fn
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where ((n.nspname, p.proname) in (select nsp, fn from :new_fns as f (mig, nsp, fn))
    or p.oid in (select to_regprocedure(g.fn) from :guarded as g (mig, fn, guard_md5, main_md5)))
  and p.prosrc ~ 'auth\.(uid|role)\(\)'
order by 1;
\echo ----- The three new order_lines columns (expected: price_change_num and price_change_den bigint,
\echo -----   nullable, no default; price_change_carried boolean, not null, default false)
select column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'platform' and table_name = 'order_lines'
  and column_name in ('price_change_num', 'price_change_den', 'price_change_carried')
order by 1;
\echo ----- Every existing line at the defaults (expected: lines = at_defaults)
select count(*) as lines,
  count(*) filter (where price_change_num is null and price_change_den is null
    and not price_change_carried) as at_defaults
from platform.order_lines;
\endif

rollback;

-- EXPECTED DIFFERENCES between before and after, and no others:
--  1. 78 rows, latest 20261205000100 -> 81 rows, latest 20261208000100, the three flags 0 -> 1.
--  2. The 14 guarded functions: guard ok -> differs, main_body false -> true; summary 14/14/0 ->
--     14/0/14. Same oid and settings. ACL as before except edit_return_time and revert_return,
--     where the migration revokes from service_role (no change if it had none).
--  3. New names 0 -> 4.
--  4. Every other function: the same count and the same two aggregate md5s; in all +4; still one
--     function per re-created name.
--  5. Locks: only whatever sessions happen to be connected; nothing of the migrations'.
--  6, 7. Nothing (unless a job settled or archived an order; staging's orders say whether any could).
--  8. order_lines: the three columns 0 -> 3; columns +3; order_lines_override_check with the new
--     rule, order_lines_price_change_check added; triggers and indexes as before.
--  9. The same table count, without_rls 0 both times; grants on order_lines as before.
-- 10. The same jobs and md5.
-- 11. The same five bodies.
-- 12. POST only.
