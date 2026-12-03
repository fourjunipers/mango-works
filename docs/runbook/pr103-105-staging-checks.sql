-- PRs 103 and 105 staging push (Phase 3, stages 7 and 8: 20261204000100_platform_order_reads
-- and 20261205000100_platform_order_jobs, pushed together). Laid out as
-- pr102-staging-checks.sql is. Run the WHOLE file before the push and again after it, then
-- compare the two outputs:
--
--   PGOPTIONS="-c default_transaction_read_only=on" psql -X -f pr103-105-staging-checks.sql > before.txt
--   PGOPTIONS="-c default_transaction_read_only=on" psql -X -v post=1 -v outbox_max=<PRE highest id> \
--     -f pr103-105-staging-checks.sql > after.txt
--
-- outbox_max is the notification outbox's highest id in the PRE output (section 8): the
-- back-fill checks in section 13 judge the rows that were there before the push, not rows
-- a job queued after it. Section 14 (cron runs) needs -v runs=1 as well, run at least six
-- minutes after the push.
-- On staging (3 Dec 2026, about 16 hours after the push) section 14 took about half an hour:
-- it scans cron.job_run_details, which the every-minute sweep fills, more than once.
--
-- Everything here reads: the session is read-only (PGOPTIONS) and the one transaction
-- ends with rollback. Sections 13 and 14 run only with -v post=1 (and -v runs=1): they read
-- what the migrations create, which does not exist before.
--
-- No psql on the machine: it runs through the one in the Supabase Postgres image,
-- the file on standard input:
--   docker run --rm -i -e STAGING_DB_URL -e PGOPTIONS="-c default_transaction_read_only=on" \
--     --entrypoint sh <image> -c 'psql -X "$STAGING_DB_URL" [-v post=1 ...] -f -' < pr103-105-staging-checks.sql
--
-- What the two migrations do (read from both files, e34ef00):
--  * 20261204000100 (stage 7) creates 21 functions (13 in platform_private, 8 in platform)
--    and 4 indexes (3 on reservations, 1 on orders). It re-creates no function, alters
--    no table's columns and writes no row.
--  * 20261205000100 (stage 8) re-creates ONE existing function, behind its md5 guard:
--    platform_private.queue_renewal_notifications(timestamptz). It creates 28 functions
--    (21 in platform_private, 7 in platform); adds 4 columns with 3 checks to tenants;
--    replaces the kind and status checks on notification_outbox, adds 12 columns and
--    7 constraints there and back-fills every existing row (due_at = created_at,
--    held_reason 'sending_off' while queued, stale_after in the default place's zone);
--    adds 2 outbox indexes; adds orders.unarchived_at and the trigger orders_unarchived_at;
--    and, where pg_cron is available, `create extension if not exists pg_cron` and three
--    cron.schedule() jobs. It deletes no row.
--  Section 2 shows the one guarded function: PRE it must match its guard ("ok"), or the
--  push stops with nothing changed; POST it must differ from the guard and match the body
--  on main (md5 of the text between the dollar quotes in the migration file). Section 4
--  proves nothing else is re-created. Sections 6 to 8 prove no row is deleted; section 7
--  that the outbox back-fill cannot fail; section 9 that the tenants checks hold.

\pset pager off
\pset null '(null)'
begin transaction read only;

\echo
\echo ===== 1. Migrations applied (PRE: 76 rows, latest 20261203000100. POST: 78 rows, latest 20261205000100)
select count(*) as applied, max(version) as latest,
  count(*) filter (where version = '20261204000100') as has_20261204000100,
  count(*) filter (where version = '20261205000100') as has_20261205000100
from supabase_migrations.schema_migrations;

\echo
\echo ===== 2. The one guarded function (PRE: exists, guard "ok", main_body false.
\echo =====    POST: exists, guard "differs", main_body true)
with guarded (fn, guard_md5, main_md5) as (values
  ('platform_private.queue_renewal_notifications(timestamptz)',
    '301c7de41ef6253f087c831062295b40', 'f39e58800a41281d6859ba034b862c96')
)
select g.fn, p.oid is not null as exists, md5(p.prosrc) as body_md5,
  case when p.oid is null then '(none)'
    when md5(p.prosrc) = g.guard_md5 then 'ok' else 'differs' end as guard,
  coalesce(md5(p.prosrc) = g.main_md5, false) as main_body
from guarded g
left join pg_proc p on p.oid = to_regprocedure(g.fn)
order by g.fn;
\echo ----- Its oid, settings and ACL (POST: the same oid, settings and ACL; only the body changes)
select p.oid::regprocedure as fn, p.oid, p.prosecdef as definer, p.proconfig as settings, p.proacl as acl
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'platform_private' and p.proname = 'queue_renewal_notifications'
order by 1;

\echo
\echo ===== 3. The 49 new function names (PRE: 0 taken. POST: 49, 34 in platform_private and 15 in platform;
\echo =====    by migration 21 from 20261204000100 and 28 from 20261205000100)
-- The 49 new names, one psql variable (a read-only transaction may not create a temporary view):
-- 21 from 20261204000100_platform_order_reads, then 28 from 20261205000100_platform_order_jobs.
\set new_fns '(values (''20261204000100'', ''platform_private'', ''read_role''), (''20261204000100'', ''platform_private'', ''reads_orders''), (''20261204000100'', ''platform_private'', ''reads_units''), (''20261204000100'', ''platform_private'', ''person_name''), (''20261204000100'', ''platform_private'', ''at_risk''), (''20261204000100'', ''platform_private'', ''order_states''), (''20261204000100'', ''platform_private'', ''display_status''), (''20261204000100'', ''platform_private'', ''order_balances''), (''20261204000100'', ''platform_private'', ''payment_status''), (''20261204000100'', ''platform_private'', ''completed_rentals''), (''20261204000100'', ''platform_private'', ''order_deposits''), (''20261204000100'', ''platform_private'', ''order_time_zone''), (''20261204000100'', ''platform_private'', ''reservation_units''), (''20261204000100'', ''platform'', ''bookings_at_risk''), (''20261204000100'', ''platform'', ''order_deposits''), (''20261204000100'', ''platform'', ''order_list''), (''20261204000100'', ''platform'', ''today_board''), (''20261204000100'', ''platform'', ''order_history''), (''20261204000100'', ''platform'', ''product_orders''), (''20261204000100'', ''platform'', ''timeline''), (''20261204000100'', ''platform'', ''order_view''), (''20261205000100'', ''platform_private'', ''valid_day_list''), (''20261205000100'', ''platform_private'', ''json_whole_between''), (''20261205000100'', ''platform_private'', ''json_day_list''), (''20261205000100'', ''platform_private'', ''json_choice_list''), (''20261205000100'', ''platform_private'', ''order_settings''), (''20261205000100'', ''platform_private'', ''plus_local_days''), (''20261205000100'', ''platform_private'', ''days_reached''), (''20261205000100'', ''platform_private'', ''latest_alert_day''), (''20261205000100'', ''platform_private'', ''rentals_past_end''), (''20261205000100'', ''platform_private'', ''order_message_facts''), (''20261205000100'', ''platform_private'', ''rental_fact''), (''20261205000100'', ''platform_private'', ''queue_due_messages''), (''20261205000100'', ''platform_private'', ''close_expired_holds_on_orders''), (''20261205000100'', ''platform_private'', ''orders_unarchived_at''), (''20261205000100'', ''platform_private'', ''order_returned_at''), (''20261205000100'', ''platform_private'', ''archive_due''), (''20261205000100'', ''platform_private'', ''archive_settled''), (''20261205000100'', ''platform_private'', ''archive_settled_orders''), (''20261205000100'', ''platform_private'', ''outbox_stale''), (''20261205000100'', ''platform_private'', ''order_job_schedules''), (''20261205000100'', ''platform_private'', ''schedule_order_jobs''), (''20261205000100'', ''platform'', ''save_order_settings''), (''20261205000100'', ''platform'', ''queue_due_messages''), (''20261205000100'', ''platform'', ''close_expired_holds_on_orders''), (''20261205000100'', ''platform'', ''archive_settled_orders''), (''20261205000100'', ''platform'', ''overdue_alerts''), (''20261205000100'', ''platform'', ''claim_outbox_messages''), (''20261205000100'', ''platform'', ''finish_outbox_message''))'
select f.mig, count(*) as new_names_listed,
  count(p.oid) as functions_with_those_names,
  count(p.oid) filter (where f.nsp = 'platform_private') as in_platform_private,
  count(p.oid) filter (where f.nsp = 'platform') as in_platform
from :new_fns as f (mig, nsp, fn)
left join pg_namespace n on n.nspname = f.nsp
left join pg_proc p on p.pronamespace = n.oid and p.proname = f.fn
group by rollup (f.mig) order by f.mig nulls last;

\echo
\echo ===== 4. Every other function is not re-created (PRE is the baseline. POST: identical, row for row)
\echo ----- Count and one md5 over (oid, signature, md5 of body, settings, ACL), leaving out the
\echo -----   guarded name and the 49 new ones. POST: the same five values
with existing as (
  select p.oid, p.oid::regprocedure::text as fn, md5(p.prosrc) as body_md5,
    coalesce(p.proconfig::text, '') as settings, coalesce(p.proacl::text, '') as acl
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('platform', 'platform_private')
    and not (n.nspname = 'platform_private' and p.proname = 'queue_renewal_notifications')
    and (n.nspname, p.proname) not in (select nsp, fn from :new_fns as f (mig, nsp, fn))
)
select count(*) as functions,
  count(*) filter (where fn like 'platform.%') as in_platform,
  count(*) filter (where fn like 'platform_private.%') as in_platform_private,
  md5(string_agg(oid::text || ' ' || fn || ' ' || body_md5, ',' order by fn)) as all_of_them_md5,
  md5(string_agg(oid::text || ' ' || settings || ' ' || acl, ',' order by fn)) as settings_acl_md5
from existing;
\echo ----- Every function in platform and platform_private, with its settings and ACL
\echo -----   (POST: the same rows, but for the one guarded body and the 49 new rows)
select n.nspname as schema, p.oid::regprocedure as fn, p.oid, md5(p.prosrc) as body_md5,
  p.prosecdef as definer, p.proconfig as settings, p.proacl as acl
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('platform', 'platform_private')
order by 2;

\echo
\echo ===== 5. Nothing in the way (PRE: no rows in the first two; the third lists only this session)
\echo =====    The push alters tenants, notification_outbox and orders (ACCESS EXCLUSIVE, briefly; the
\echo =====    checks scan each table once, the back-fill rewrites the outbox) and indexes reservations.
select l.pid, c.oid::regclass as tbl, l.mode, l.granted, a.usename, a.application_name, a.state,
  now() - a.xact_start as in_transaction_for
from pg_locks l
join pg_class c on c.oid = l.relation
left join pg_stat_activity a on a.pid = l.pid
where l.locktype = 'relation' and l.pid <> pg_backend_pid()
  and l.database = (select oid from pg_database where datname = current_database())
  and c.oid in ('platform.tenants'::regclass, 'platform.notification_outbox'::regclass,
    'platform.orders'::regclass, 'platform.reservations'::regclass, 'platform.locations'::regclass,
    'platform.customers'::regclass, 'platform.pricing_settings'::regclass)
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
\echo ===== 7. What must NOT change (POST: every number as PRE; the outbox only gains rows)
select t.slug,
  (select count(*) from platform.memberships m where m.tenant_id = t.id) as members,
  (select count(*) from platform.locations l where l.tenant_id = t.id) as locations,
  (select count(*) from platform.locations l where l.tenant_id = t.id and l.is_default) as default_locations,
  (select count(*) from platform.products p where p.tenant_id = t.id) as products,
  (select count(*) from platform.units u where u.tenant_id = t.id) as units,
  (select count(*) from platform.coupons c where c.tenant_id = t.id) as coupons,
  (select count(*) from platform.pricing_settings s where s.tenant_id = t.id) as pricing_settings,
  (select count(*) from platform.notification_outbox o where o.tenant_id = t.id) as outbox,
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
\echo ----- Audit events by entity and action, newest first (POST: the same rows)
select entity, action, count(*) as events, max(at) as newest
from platform.audit_events group by 1, 2 order by newest desc limit 8;

\echo
\echo ===== 8. The notification outbox: what the back-fill and the new checks meet
\echo ----- By kind and status. POST: the same rows; more only if a job queued some after the push
select kind, status, count(*) as rows, max(id) as highest_id, min(created_at) as oldest,
  max(created_at) as newest
from platform.notification_outbox group by 1, 2 order by 1, 2;
select count(*) as outbox_rows, max(id) as highest_id from platform.notification_outbox;
\echo ----- Would fail the push (PRE: every column 0, or stop with nothing changed):
\echo -----   a kind or status outside the new checks; a renewal row whose expires_at or digest
\echo -----   whose month the back-fill cannot read; a default place whose time zone Postgres
\echo -----   does not know; the two checks it drops missing
select
  count(*) filter (where o.kind not in ('renewal_reminder', 'renewal_expired', 'renewal_digest',
    'end_of_rental', 'overdue_staff', 'overdue_customer')) as bad_kind,
  count(*) filter (where o.status not in ('queued', 'sent', 'failed', 'cancelled', 'expired')) as bad_status,
  count(*) filter (where l.id is not null and o.kind in ('renewal_reminder', 'renewal_expired')
    and coalesce(o.payload ->> 'expires_at', '') !~ '^\d{4}-\d{2}-\d{2}$') as bad_expires_at,
  count(*) filter (where l.id is not null and o.kind = 'renewal_digest'
    and coalesce(o.payload ->> 'month', '') !~ '^\d{4}-(0[1-9]|1[0-2])$') as bad_digest_month,
  count(*) filter (where l.id is not null
    and not exists (select 1 from pg_timezone_names z where z.name = l.timezone)) as unknown_zone
from platform.notification_outbox o
left join platform.locations l on l.tenant_id = o.tenant_id and l.is_default;
select
  (select count(*) from pg_constraint where conrelid = 'platform.notification_outbox'::regclass
    and conname in ('notification_outbox_kind_check', 'notification_outbox_status_check')) as checks_it_drops_present;
\echo ----- The edge of the back-fill (counted PRE): shops with outbox rows and no default place
\echo -----   (their rows keep stale_after empty, never stale)
select count(distinct o.tenant_id) as shops_without_default_place, count(*) as their_outbox_rows
from platform.notification_outbox o
where not exists (select 1 from platform.locations l where l.tenant_id = o.tenant_id and l.is_default);
\echo ----- Shops with more than one default place (expected: 0; the back-fill would pick one)
select count(*) as shops_with_two_defaults from (
  select tenant_id from platform.locations where is_default group by 1 having count(*) > 1) x;

\echo
\echo ===== 9. Tenants (PRE: none of the four columns there; the defaults pass the new checks, so every
\echo =====    existing row will. POST: the four columns, every row at the defaults)
select count(*) as tenants,
  (select count(*) from information_schema.columns where table_schema = 'platform' and table_name = 'tenants'
    and column_name in ('overdue_alert_days', 'overdue_customer_days', 'end_of_rental_email',
      'archive_after_days')) as new_columns_present
from platform.tenants;
\echo ----- The defaults against the rule of the checks, written out here (expected: true, true)
with d (days) as (values ('{1,3,15,30}'::integer[]), ('{}'::integer[]))
select bool_and(days is not null and cardinality(days) <= 10 and array_position(days, null) is null
    and coalesce(0 < all (days) and 366 > all (days), true)
    and days = array(select distinct x from unnest(days) x order by x)) as day_list_defaults_valid,
  7 between 1 and 365 as archive_default_valid
from d;

\echo
\echo ===== 10. What the migrations add (PRE: all false. POST: all true)
select
  (select count(*) from information_schema.columns where table_schema = 'platform'
     and table_name = 'notification_outbox' and column_name in ('channel', 'recipient', 'customer_id',
       'due_at', 'stale_after', 'held_reason', 'attempts', 'next_attempt_at', 'claimed_until',
       'last_error', 'failed_at', 'expired_at')) = 12 as outbox_12_columns,
  (select count(*) from information_schema.columns where table_schema = 'platform'
     and table_name = 'tenants' and column_name in ('overdue_alert_days', 'overdue_customer_days',
       'end_of_rental_email', 'archive_after_days')) = 4 as tenants_4_columns,
  exists (select 1 from information_schema.columns where table_schema = 'platform'
     and table_name = 'orders' and column_name = 'unarchived_at') as orders_unarchived_at,
  exists (select 1 from pg_trigger where tgrelid = 'platform.orders'::regclass
     and tgname = 'orders_unarchived_at') as orders_trigger,
  (select count(*) from pg_constraint where conrelid = 'platform.tenants'::regclass
     and conname in ('tenants_overdue_alert_days_check', 'tenants_overdue_customer_days_check',
       'tenants_archive_after_days_check')) = 3 as tenants_3_checks,
  (select count(*) from pg_constraint where conrelid = 'platform.notification_outbox'::regclass
     and conname in ('notification_outbox_channel_check', 'notification_outbox_recipient_check',
       'notification_outbox_held_reason_check', 'notification_outbox_attempts_check',
       'notification_outbox_customer_fkey', 'notification_outbox_recipient_customer_check',
       'notification_outbox_held_check')) = 7 as outbox_7_constraints,
  (select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace
     where n.nspname = 'platform' and c.relkind = 'i' and c.relname in ('reservations_live_start_idx',
       'reservations_out_end_idx', 'reservations_product_live_idx', 'orders_created_idx',
       'notification_outbox_due_idx', 'notification_outbox_order_idx')) = 6 as six_indexes;
\echo ----- Columns of the three altered tables (POST: tenants +4, notification_outbox +12, orders +1)
select table_name, count(*) as columns from information_schema.columns
where table_schema = 'platform' and table_name in ('tenants', 'notification_outbox', 'orders')
group by 1 order by 1;
\echo ----- Triggers on the three (POST: as PRE plus orders_unarchived_at)
select t.tgrelid::regclass as tbl, t.tgname, t.tgenabled as enabled, t.tgfoid::regprocedure as fn
from pg_trigger t
where t.tgrelid in ('platform.tenants'::regclass, 'platform.notification_outbox'::regclass,
    'platform.orders'::regclass)
  and not t.tgisinternal
order by 1, 2;
\echo ----- Constraints on the three (POST: as PRE plus 3 on tenants and 7 on the outbox; the outbox
\echo -----   kind and status checks keep their names with the new lists)
select conrelid::regclass as tbl, conname, contype,
  case when conname in ('notification_outbox_kind_check', 'notification_outbox_status_check')
    then pg_get_constraintdef(oid) end as definition
from pg_constraint
where conrelid in ('platform.tenants'::regclass, 'platform.notification_outbox'::regclass,
  'platform.orders'::regclass)
order by 1, 2;
\echo ----- Indexes on the four tables (POST: as PRE plus the six)
select tablename, count(*) as indexes from pg_indexes
where schemaname = 'platform' and tablename in ('tenants', 'notification_outbox', 'orders', 'reservations')
group by 1 order by 1;

\echo
\echo ===== 11. pg_cron (PRE: available; installed or not; any jobs there. POST: installed; the jobs
\echo =====     there before unchanged, plus exactly the three order jobs)
select name, default_version, installed_version from pg_available_extensions where name = 'pg_cron';
select e.extname, e.extversion, n.nspname as schema from pg_extension e
join pg_namespace n on n.oid = e.extnamespace where e.extname = 'pg_cron';
select to_regclass('cron.job') is not null as has_cron_job \gset
\if :has_cron_job
select jobid, jobname, schedule, command, active, username, database, nodename
from cron.job order by jobid;
select count(*) as jobs, md5(string_agg(jobid || ' ' || coalesce(jobname, '') || ' ' || schedule || ' '
  || command || ' ' || active::text || ' ' || username, ',' order by jobid)
  filter (where coalesce(jobname, '') not in ('platform-queue-due-messages',
    'platform-close-expired-holds-on-orders', 'platform-archive-settled-orders'))) as jobs_before_md5
from cron.job;
\else
\echo (no cron.job table: pg_cron is not installed)
\endif

\echo
\echo ===== 12. RLS is on for every table in platform (PRE and POST: without_rls 0, the same count)
select count(*) as platform_tables,
  count(*) filter (where c.relrowsecurity) as with_rls,
  count(*) filter (where not c.relrowsecurity) as without_rls,
  coalesce(string_agg(c.relname, ', ' order by c.relname) filter (where not c.relrowsecurity), '(none)')
    as tables_without_rls
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'platform' and c.relkind = 'r';
\echo ----- Grants on the three altered tables (POST: as PRE)
select c.relname as tbl,
  has_table_privilege('authenticated', c.oid, 'select') as auth_select,
  has_table_privilege('authenticated', c.oid, 'insert') as auth_insert,
  has_table_privilege('authenticated', c.oid, 'update') as auth_update,
  has_table_privilege('authenticated', c.oid, 'delete') as auth_delete,
  has_table_privilege('anon', c.oid, 'select') as anon_select,
  has_table_privilege('service_role', c.oid, 'select') as svc_select
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'platform' and c.relname in ('tenants', 'notification_outbox', 'orders')
order by 1;

-- 13. What the migrations created, in full. POST only: psql -v post=1 -v outbox_max=<PRE highest id>.
\if :{?post}
\echo
\echo ===== 13. POST only
\echo ----- The outbox back-fill, over the rows there before the push (id <= :outbox_max):
\echo -----   due_at = created_at on every one; held_reason sending_off on every queued one and
\echo -----   null on the rest; stale_after set wherever the shop has a default place (expected:
\echo -----   rows = due_at_is_created_at = held_right, due_at_null 0, stale_missing 0)
select count(*) as rows,
  count(*) filter (where o.due_at = o.created_at) as due_at_is_created_at,
  count(*) filter (where case when o.status = 'queued' then o.held_reason = 'sending_off'
    else o.held_reason is null end) as held_right,
  count(*) filter (where o.due_at is null) as due_at_null,
  count(*) filter (where o.stale_after is null and exists (select 1 from platform.locations l
    where l.tenant_id = o.tenant_id and l.is_default)) as stale_missing,
  count(*) filter (where o.stale_after is null) as stale_after_null,
  count(*) filter (where o.channel = 'email' and o.recipient = 'shop' and o.customer_id is null
    and o.attempts = 0) as defaults_kept
from platform.notification_outbox o where o.id <= :outbox_max;
\echo ----- New outbox columns: due_at not null (default now()), held_reason default sending_off
select column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'platform' and table_name = 'notification_outbox'
  and column_name in ('channel', 'recipient', 'customer_id', 'due_at', 'stale_after', 'held_reason',
    'attempts', 'next_attempt_at', 'claimed_until', 'last_error', 'failed_at', 'expired_at')
order by 1;
\echo ----- Rows queued after the push (by kind, status and held reason; counts only)
select kind, status, held_reason, recipient, count(*) as rows
from platform.notification_outbox where id > :outbox_max group by 1, 2, 3, 4 order by 1, 2, 3, 4;
\echo ----- Tenants: every row at the defaults (expected: rows = at_defaults)
select count(*) as rows,
  count(*) filter (where overdue_alert_days = '{1,3,15,30}' and overdue_customer_days = '{}'
    and end_of_rental_email and archive_after_days = 7) as at_defaults
from platform.tenants;
select table_name, column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'platform' and ((table_name = 'tenants' and column_name in ('overdue_alert_days',
    'overdue_customer_days', 'end_of_rental_email', 'archive_after_days'))
  or (table_name = 'orders' and column_name = 'unarchived_at'))
order by 1, 2;
\echo ----- The new checks and the two replaced ones in full
select conrelid::regclass as tbl, conname, pg_get_constraintdef(oid) as definition from pg_constraint
where conrelid in ('platform.tenants'::regclass, 'platform.notification_outbox'::regclass)
  and conname in ('tenants_overdue_alert_days_check', 'tenants_overdue_customer_days_check',
    'tenants_archive_after_days_check', 'notification_outbox_kind_check', 'notification_outbox_status_check',
    'notification_outbox_channel_check', 'notification_outbox_recipient_check',
    'notification_outbox_held_reason_check', 'notification_outbox_attempts_check',
    'notification_outbox_customer_fkey', 'notification_outbox_recipient_customer_check',
    'notification_outbox_held_check')
order by 1, 2;
\echo ----- orders.unarchived_at: nothing written yet (expected: 0); the trigger
select count(*) filter (where unarchived_at is not null) as orders_unarchived from platform.orders;
select tgname, tgenabled as enabled, tgtype, tgfoid::regprocedure as fn, pg_get_triggerdef(oid) as definition
from pg_trigger where tgrelid = 'platform.orders'::regclass and tgname = 'orders_unarchived_at';
\echo ----- The six indexes in full
select indexname, indexdef from pg_indexes
where schemaname = 'platform' and indexname in ('reservations_live_start_idx', 'reservations_out_end_idx',
  'reservations_product_live_idx', 'orders_created_idx', 'notification_outbox_due_idx',
  'notification_outbox_order_idx')
order by 1;
\echo ----- Every new function: definer, settings, who may execute (expected: anon and PUBLIC false on all 49)
select f.mig, p.oid::regprocedure as fn, p.prosecdef as definer, p.provolatile as volatility,
  p.proconfig as settings,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
  has_function_privilege('service_role', p.oid, 'execute') as service_role,
  has_function_privilege('anon', p.oid, 'execute') as anon,
  exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public
from :new_fns as f (mig, nsp, fn)
join pg_namespace n on n.nspname = f.nsp
join pg_proc p on p.pronamespace = n.oid and p.proname = f.fn
order by 1, 2;
\echo ----- Summary by migration and schema (expected: anon 0, PUBLIC 0)
select f.mig, f.nsp as schema, count(*) as fns,
  count(*) filter (where p.prosecdef) as definer,
  count(*) filter (where 'search_path=""' = any (p.proconfig)) as empty_search_path,
  count(*) filter (where 'lock_timeout=6s' = any (p.proconfig)) as lock_timeout_6s,
  count(*) filter (where has_function_privilege('authenticated', p.oid, 'execute')) as authenticated,
  count(*) filter (where has_function_privilege('service_role', p.oid, 'execute')) as service_role,
  count(*) filter (where has_function_privilege('anon', p.oid, 'execute')) as anon,
  count(*) filter (where exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where a.grantee = 0 and a.privilege_type = 'EXECUTE')) as public
from :new_fns as f (mig, nsp, fn)
join pg_namespace n on n.nspname = f.nsp
join pg_proc p on p.pronamespace = n.oid and p.proname = f.fn
group by 1, 2 order by 1, 2;
\echo ----- The grants the migrations spell out (expected: every row true)
with want (fn, role, may) as (values
  ('platform_private.valid_day_list(integer[])', 'authenticated', true),
  ('platform_private.valid_day_list(integer[])', 'service_role', true),
  ('platform_private.valid_day_list(integer[])', 'anon', false),
  ('platform.save_order_settings(uuid,jsonb)', 'authenticated', true),
  ('platform.save_order_settings(uuid,jsonb)', 'service_role', false),
  ('platform.save_order_settings(uuid,jsonb)', 'anon', false),
  ('platform.queue_due_messages(timestamptz,uuid)', 'service_role', true),
  ('platform.queue_due_messages(timestamptz,uuid)', 'authenticated', false),
  ('platform.close_expired_holds_on_orders(uuid)', 'service_role', true),
  ('platform.close_expired_holds_on_orders(uuid)', 'authenticated', false),
  ('platform.archive_settled_orders(timestamptz,uuid)', 'service_role', true),
  ('platform.archive_settled_orders(timestamptz,uuid)', 'authenticated', false),
  ('platform.overdue_alerts(uuid,timestamptz)', 'authenticated', true),
  ('platform.overdue_alerts(uuid,timestamptz)', 'service_role', true),
  ('platform.claim_outbox_messages(integer,timestamptz,integer,uuid)', 'service_role', true),
  ('platform.claim_outbox_messages(integer,timestamptz,integer,uuid)', 'authenticated', false),
  ('platform.finish_outbox_message(bigint,integer,text,timestamptz,text)', 'service_role', true),
  ('platform.finish_outbox_message(bigint,integer,text,timestamptz,text)', 'authenticated', false),
  ('platform_private.order_job_schedules()', 'service_role', false),
  ('platform_private.order_job_schedules()', 'authenticated', false),
  ('platform_private.schedule_order_jobs()', 'service_role', false),
  ('platform_private.schedule_order_jobs()', 'authenticated', false),
  ('platform.order_view(uuid,uuid)', 'authenticated', true),
  ('platform.order_view(uuid,uuid)', 'service_role', true),
  ('platform.order_list(uuid,jsonb)', 'authenticated', true),
  ('platform.today_board(uuid,uuid)', 'authenticated', true),
  ('platform.timeline(uuid,timestamptz,timestamptz,uuid)', 'authenticated', true),
  ('platform.bookings_at_risk(uuid,uuid)', 'authenticated', true),
  ('platform.order_deposits(uuid,uuid)', 'authenticated', true),
  ('platform.order_history(uuid,uuid)', 'authenticated', true),
  ('platform.product_orders(uuid,uuid,timestamptz,timestamptz,uuid)', 'authenticated', true),
  ('platform_private.read_role(uuid)', 'authenticated', false),
  ('platform_private.at_risk(uuid,timestamptz,uuid)', 'authenticated', false)
)
select w.fn, w.role, w.may as expected,
  coalesce(has_function_privilege(w.role, to_regprocedure(w.fn), 'execute') = w.may, false) as as_expected
from want w order by 1, 2;
\echo ----- The bodies are on main (expected: 50 rows, every one true; md5 of the text between the
\echo -----   dollar quotes in the two migration files at e34ef00)
with main_bodies (nsp, fn, md5) as (values
  ('platform_private', 'read_role', 'd613192d8ebc9a26d0fa597081531648'),
  ('platform_private', 'reads_orders', 'baee7e41394d8d54893fcf93d44c0b47'),
  ('platform_private', 'reads_units', '1cbc852d74d72ab5ce2cde88fdb7a602'),
  ('platform_private', 'person_name', '29197c39bf756cfc5b55dc60e501d9c0'),
  ('platform_private', 'at_risk', 'acf0c3a1144e37e50ffb0c622799164d'),
  ('platform_private', 'order_states', '247ed90b059c218305b506fc14b16e96'),
  ('platform_private', 'display_status', '5b875697d6d1897f8ad00ffaa4299c05'),
  ('platform_private', 'order_balances', 'e4d500b94bd05e7372e7bf35bd606911'),
  ('platform_private', 'payment_status', '0b3fc3589284b5536c965db5fcff2e1d'),
  ('platform_private', 'completed_rentals', '16b9a6479000e6312e852454c3fd031e'),
  ('platform_private', 'order_deposits', 'e4973f154c066396c7a7ffa6ac799bf4'),
  ('platform_private', 'order_time_zone', '802795435f639faef774771dbc916d0c'),
  ('platform_private', 'reservation_units', 'cb7ccb7be3565611bbe9c59e2c2d9756'),
  ('platform', 'bookings_at_risk', '1e676853a781b0652139158b60e135fb'),
  ('platform', 'order_deposits', 'fa7fe67ffd2375728d606d6ef6ec1aed'),
  ('platform', 'order_list', '240a903e2b6aa2fe7749e9008872d3ba'),
  ('platform', 'today_board', '6d9453eae7cea87e4d8ac4d8434e9033'),
  ('platform', 'order_history', '1882b01d97a6f922fd7a77ebb4818243'),
  ('platform', 'product_orders', 'a932d429e331323b3319fd82da8494e6'),
  ('platform', 'timeline', '4461eacab99c162e803b20307d02a309'),
  ('platform', 'order_view', 'c8ec31b3d0b81e8a8187edd1bd8c1c85'),
  ('platform_private', 'valid_day_list', 'c6af03b830706049c52389b50ad11ab8'),
  ('platform_private', 'queue_renewal_notifications', 'f39e58800a41281d6859ba034b862c96'),
  ('platform_private', 'json_whole_between', '6e09001842942cba72163b6f27623e00'),
  ('platform_private', 'json_day_list', '30ed2bdccdbe719ab70d06653e40c919'),
  ('platform_private', 'json_choice_list', 'ca82bc86f511047681cb754b36b5485c'),
  ('platform', 'save_order_settings', '29b219999447f1fb0f259762a1259940'),
  ('platform_private', 'order_settings', '4e42c03d21675140603a2c035d0847d7'),
  ('platform_private', 'plus_local_days', '42b763bfd7cbad029f030357a9dc7965'),
  ('platform_private', 'days_reached', '5a7a3bc02eeb5b679494c83244335577'),
  ('platform_private', 'latest_alert_day', '5e97b8728dc55600340214c56373b45c'),
  ('platform_private', 'rentals_past_end', '48485d6db74a9a2e6b38ac84bd4c8175'),
  ('platform_private', 'order_message_facts', '63ac441f1bfd7690bd6567a9008f84d7'),
  ('platform_private', 'rental_fact', '2fcf91cbb04387bde145a3fbbfacf76a'),
  ('platform_private', 'queue_due_messages', '5b3c831b4a03e17e71ac2e89492ac0e4'),
  ('platform_private', 'close_expired_holds_on_orders', '238878fc13ab04d0c9e82fad1face0cd'),
  ('platform_private', 'orders_unarchived_at', '52c8cbaa3c0cf0651d81a88605599c32'),
  ('platform_private', 'order_returned_at', '85ab328dd8feba331f4db26136072022'),
  ('platform_private', 'archive_due', '1d703226f8151bae31055e1b573daef3'),
  ('platform_private', 'archive_settled', 'f6bb44c8090d5ae111b9e897019eb882'),
  ('platform_private', 'archive_settled_orders', '38667ea5a44b72342b3096021045ae7e'),
  ('platform', 'queue_due_messages', 'd8a662ca56b6971d7b356e73f933d9e9'),
  ('platform', 'close_expired_holds_on_orders', '110ac47ca526054d089d5319224b8bbd'),
  ('platform', 'archive_settled_orders', '540f2b2dc40e99595e3d2d03630952ad'),
  ('platform', 'overdue_alerts', 'bf0f2121b811478ed0db5ea2a1b63d1a'),
  ('platform_private', 'outbox_stale', '8fe9b2ec3050f90c57a9abd32700bb58'),
  ('platform', 'claim_outbox_messages', '25f5bc80426be3a0e007e3624db75d9d'),
  ('platform', 'finish_outbox_message', 'a3c939db3f108afbb796cd669b511dfb'),
  ('platform_private', 'order_job_schedules', 'a9c99c4ec7e42c2965d4dbe565a8580b'),
  ('platform_private', 'schedule_order_jobs', 'c9db922035ba748ef421064eb6535996')
)
select count(*) as listed,
  count(*) filter (where exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = m.nsp and p.proname = m.fn and md5(p.prosrc) = m.md5)) as on_main,
  coalesce(string_agg(m.nsp || '.' || m.fn, ', ') filter (where not exists (select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = m.nsp and p.proname = m.fn and md5(p.prosrc) = m.md5)), '(none)') as not_on_main
from main_bodies m;
\echo ----- No new or re-created function reads auth.uid() or auth.role() directly (expected: 0 rows)
select p.oid::regprocedure as fn
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where ((n.nspname, p.proname) in (select nsp, fn from :new_fns as f (mig, nsp, fn))
    or (n.nspname = 'platform_private' and p.proname = 'queue_renewal_notifications'))
  and p.prosrc ~ 'auth\.(uid|role)\(\)'
order by 1;
\echo ----- The three order jobs as the migration schedules them (expected: 3 rows, each matching)
\if :has_cron_job
select s.jobname, s.schedule as want_schedule, s.command as want_command,
  j.jobid, j.schedule = s.schedule and j.command = s.command and j.active as matches
from platform_private.order_job_schedules() s
left join cron.job j on j.jobname = s.jobname
order by 1;
\endif
\endif

-- 14. The jobs' first runs. POST only, at least six minutes after the push: -v post=1 -v runs=1.
\if :{?runs}
\echo
\echo ===== 14. The runs of the order jobs since they were scheduled (expected: every run succeeded)
select j.jobname, d.status, count(*) as runs, min(d.start_time) as first_run, max(d.start_time) as last_run,
  string_agg(distinct d.return_message, ' | ') as return_messages
from cron.job j join cron.job_run_details d on d.jobid = j.jobid
where j.jobname in ('platform-queue-due-messages', 'platform-close-expired-holds-on-orders',
  'platform-archive-settled-orders')
group by 1, 2 order by 1, 2;
\echo ----- Runs of every other job in the same window (expected: succeeded)
select j.jobname, d.status, count(*) as runs
from cron.job j join cron.job_run_details d on d.jobid = j.jobid
where j.jobname not in ('platform-queue-due-messages', 'platform-close-expired-holds-on-orders',
    'platform-archive-settled-orders')
  and d.start_time >= (select min(d2.start_time) from cron.job_run_details d2 join cron.job j2
    on j2.jobid = d2.jobid where j2.jobname = 'platform-queue-due-messages')
group by 1, 2 order by 1, 2;
\echo ----- What the first runs did, as counts: outbox rows queued after the push (by kind and held
\echo -----   reason), orders closed or archived by the jobs (audit events since the first run)
select kind, held_reason, count(*) as queued_after_push
from platform.notification_outbox where id > :outbox_max group by 1, 2 order by 1, 2;
select entity, action, count(*) as events
from platform.audit_events
where at >= (select min(d2.start_time) from cron.job_run_details d2 join cron.job j2
    on j2.jobid = d2.jobid where j2.jobname = 'platform-queue-due-messages')
group by 1, 2 order by 1, 2;
select status, count(*) as orders,
  count(*) filter (where cancelled_by = 'system') as cancelled_by_system
from platform.orders group by 1 order by 1;
\endif

rollback;

-- EXPECTED DIFFERENCES between before and after, and no others:
--  1. 76 rows, latest 20261203000100 -> 78 rows, latest 20261205000100, both flags 0 -> 1.
--  2. queue_renewal_notifications: guard ok -> differs, main_body false -> true. Same oid, settings
--     and ACL (create or replace keeps the ACL).
--  3. New names 0 -> 49 (21 from 20261204000100, 28 from 20261205000100; 34 platform_private,
--     15 platform).
--  4. Every other function: the same count and the same two aggregate md5s. The per-function list
--     changes only in the one guarded body and gains the 49 new rows.
--  5. Locks: only whatever sessions happen to be connected; nothing of the migrations'.
--  6. Nothing, unless a job settled or archived an order (staging's orders say whether any could).
--  7. Nothing: every count as before, audit events and their highest id included.
--  8. The outbox: the same rows by kind and status; more only if a job queued some after the push.
--  9. Tenants: the four columns 0 -> 4.
-- 10. Every flag false -> true; tenants +4 columns, notification_outbox +12, orders +1; triggers as
--     before plus orders_unarchived_at; constraints as before plus 3 + 7 (the outbox's kind and
--     status checks with the new lists); indexes as before plus the six.
-- 11. pg_cron installed; the jobs there before unchanged (same jobs_before_md5) plus the three.
-- 12. The same table count, without_rls 0 both times; grants as before.
-- 13. POST only. 14. POST only, after six minutes.
