-- PR 88 staging push (Phase 3, stage 3: 20261130000100_platform_payments_ledger).
-- Laid out as pr79-staging-checks.sql is. Run the WHOLE file before the push and
-- again after it, then compare the two outputs:
--
--   PGOPTIONS="-c default_transaction_read_only=on" psql -X -f pr88-staging-checks.sql            > before.txt
--   PGOPTIONS="-c default_transaction_read_only=on" psql -X -v post=1 -f pr88-staging-checks.sql  > after.txt
--
-- Everything here reads: the session is read-only (PGOPTIONS) and the one
-- transaction ends with rollback. Section 9 runs only with -v post=1: it reads
-- the tables, functions and triggers the migration creates, which do not exist before.
--
-- No psql on the machine: it runs through the one in the Supabase Postgres image,
-- the file on standard input:
--   docker run --rm -i -e STAGING_DB_URL -e PGOPTIONS="-c default_transaction_read_only=on" \
--     --entrypoint sh <image> -c 'psql -X "$STAGING_DB_URL" -f -' < pr88-staging-checks.sql
--
-- The migration says it re-creates no existing function and deletes no rows.
-- Section 2 proves the first: every function in platform and platform_private that
-- is not one of the migration's 36 new ones keeps its oid and its body (md5 of
-- prosrc), one by one and as one aggregate. Sections 4 and 5 prove the second:
-- every row count, audit events and their highest id included, is the same after.
-- The one check the migration adds to an existing table (order_charges_deposit_kind_check)
-- would fail, with nothing changed, on a deposit carried by a charge that is not a
-- booking or an addition: section 4 counts them (PRE: 0).

\pset pager off
\pset null '(null)'
begin transaction read only;

\echo
\echo ===== 1. Migrations applied (PRE: 72 rows, latest 20261125000100. POST: 73 rows, latest 20261130000100)
select count(*) as applied, max(version) as latest,
  count(*) filter (where version = '20261130000100') as has_20261130000100
from supabase_migrations.schema_migrations;

\echo
\echo ===== 2. Existing functions are not re-created (PRE is the baseline. POST: identical, row for row)
\echo ----- The 36 new function names (PRE: 0 taken. POST: 36, 29 in platform_private and 7 in platform)
with new_fns (nsp, fn) as (values
  ('platform_private', 'ledger_append_only'), ('platform_private', 'ledger_no_truncate'),
  ('platform_private', 'charge_parts'), ('platform_private', 'charge_split'),
  ('platform_private', 'payment_vat'), ('platform_private', 'negate_groups'),
  ('platform_private', 'default_tax_rate'), ('platform_private', 'deposit_needs_tax_invoice'),
  ('platform_private', 'order_charge_money'), ('platform_private', 'open_charges'),
  ('platform_private', 'payment_money'), ('platform_private', 'payment_free_parts'),
  ('platform_private', 'take_free_parts'), ('platform_private', 'order_balance'),
  ('platform_private', 'apply_order_credit'), ('platform_private', 'order_charges_apply_credit'),
  ('platform_private', 'unarchive_for_ledger'), ('platform_private', 'ledger_answer'),
  ('platform_private', 'ledger_request'), ('platform_private', 'ledger_repeat'),
  ('platform_private', 'record_payment'), ('platform_private', 'record_refund'),
  ('platform_private', 'record_chargeback'), ('platform_private', 'record_reversal'),
  ('platform_private', 'write_off_credit'), ('platform_private', 'deposit_left'),
  ('platform_private', 'record_deposit'), ('platform_private', 'ledger_caller'),
  ('platform_private', 'ledger_staff_request'),
  ('platform', 'record_payment'), ('platform', 'record_refund'), ('platform', 'record_deposit'),
  ('platform', 'write_off_credit'), ('platform', 'record_chargeback'), ('platform', 'record_reversal'),
  ('platform', 'order_money')
)
select count(*) as new_names_listed,
  count(p.oid) as functions_with_those_names,
  count(p.oid) filter (where n.nspname = 'platform_private') as in_platform_private,
  count(p.oid) filter (where n.nspname = 'platform') as in_platform
from new_fns f
left join pg_namespace n on n.nspname = f.nsp
left join pg_proc p on p.pronamespace = n.oid and p.proname = f.fn;
\echo ----- Every other function: count and one md5 over (oid, signature, md5 of body). POST: the same three values
with new_fns (nsp, fn) as (values
  ('platform_private', 'ledger_append_only'), ('platform_private', 'ledger_no_truncate'),
  ('platform_private', 'charge_parts'), ('platform_private', 'charge_split'),
  ('platform_private', 'payment_vat'), ('platform_private', 'negate_groups'),
  ('platform_private', 'default_tax_rate'), ('platform_private', 'deposit_needs_tax_invoice'),
  ('platform_private', 'order_charge_money'), ('platform_private', 'open_charges'),
  ('platform_private', 'payment_money'), ('platform_private', 'payment_free_parts'),
  ('platform_private', 'take_free_parts'), ('platform_private', 'order_balance'),
  ('platform_private', 'apply_order_credit'), ('platform_private', 'order_charges_apply_credit'),
  ('platform_private', 'unarchive_for_ledger'), ('platform_private', 'ledger_answer'),
  ('platform_private', 'ledger_request'), ('platform_private', 'ledger_repeat'),
  ('platform_private', 'record_payment'), ('platform_private', 'record_refund'),
  ('platform_private', 'record_chargeback'), ('platform_private', 'record_reversal'),
  ('platform_private', 'write_off_credit'), ('platform_private', 'deposit_left'),
  ('platform_private', 'record_deposit'), ('platform_private', 'ledger_caller'),
  ('platform_private', 'ledger_staff_request'),
  ('platform', 'record_payment'), ('platform', 'record_refund'), ('platform', 'record_deposit'),
  ('platform', 'write_off_credit'), ('platform', 'record_chargeback'), ('platform', 'record_reversal'),
  ('platform', 'order_money')
),
existing as (
  select p.oid, p.oid::regprocedure::text as fn, md5(p.prosrc) as body_md5
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname in ('platform', 'platform_private')
    and (n.nspname, p.proname) not in (select nsp, fn from new_fns)
)
select count(*) as functions,
  count(*) filter (where fn like 'platform.%') as in_platform,
  count(*) filter (where fn like 'platform_private.%') as in_platform_private,
  md5(string_agg(oid::text || ' ' || fn || ' ' || body_md5, ',' order by fn)) as all_of_them_md5
from existing;
\echo ----- One row per function in platform and platform_private (POST: the same rows, plus the 36 new ones only)
select n.nspname as schema, p.oid::regprocedure as fn, p.oid, md5(p.prosrc) as body_md5
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('platform', 'platform_private')
order by 2;

\echo
\echo ===== 3. Nothing in the way (PRE: no rows in the first two; the third lists only this session)
\echo =====    The push alters tenants, orders and order_charges (ACCESS EXCLUSIVE, briefly).
select l.pid, c.oid::regclass as tbl, l.mode, l.granted, a.usename, a.application_name, a.state,
  now() - a.xact_start as in_transaction_for
from pg_locks l
join pg_class c on c.oid = l.relation
left join pg_stat_activity a on a.pid = l.pid
where l.locktype = 'relation' and l.pid <> pg_backend_pid()
  and l.database = (select oid from pg_database where datname = current_database())
  and c.oid in ('platform.tenants'::regclass, 'platform.orders'::regclass,
    'platform.order_charges'::regclass, 'platform.audit_events'::regclass)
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
\echo ===== 4. Booking and order rows (PRE and POST the same: 0 reservations, 21 downtime blocks,
\echo =====    0 orders, 0 order charges, 0 order lines, 0 charges the new deposit check would refuse)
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
\echo ----- Charges carrying a deposit that are not a booking or an addition (PRE: 0, or the migration stops)
select count(*) as charges_the_deposit_check_refuses
from platform.order_charges where deposit <> 0 and kind not in ('booking', 'addition');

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
  (select count(*) from platform.unit_blocks) as unit_blocks,
  (select count(*) from platform.reservations) as reservations,
  (select count(*) from platform.coupons) as coupons,
  (select count(*) from platform.coupon_redemptions) as coupon_redemptions,
  (select count(*) from platform.customers) as customers,
  (select count(*) from platform.orders) as orders,
  (select count(*) from platform.rentals) as rentals,
  (select count(*) from platform.order_charges) as order_charges,
  (select count(*) from platform.order_lines) as order_lines,
  (select count(*) from platform.order_counters) as order_counters;
select count(*) as audit_events, max(id) as highest_id, max(at) as newest from platform.audit_events;
\echo ----- Audit events by entity and action, newest first (POST: the same rows)
select entity, action, count(*) as events, max(at) as newest
from platform.audit_events group by 1, 2 order by newest desc limit 8;

\echo
\echo ===== 6. What the migration adds (PRE: all false. POST: all true)
select
  to_regclass('platform.payments') is not null as payments,
  to_regclass('platform.payment_allocations') is not null as payment_allocations,
  exists (select 1 from information_schema.columns where table_schema = 'platform'
     and table_name = 'tenants' and column_name = 'deposit_vat_mode') as tenants_deposit_vat_mode,
  exists (select 1 from information_schema.columns where table_schema = 'platform'
     and table_name = 'orders' and column_name = 'payment_after_archive_at') as orders_payment_after_archive_at,
  exists (select 1 from pg_constraint where conname = 'order_charges_deposit_kind_check'
    and conrelid = 'platform.order_charges'::regclass) as order_charges_deposit_kind_check,
  exists (select 1 from pg_trigger where tgname = 'order_charges_credit_after_insert'
    and tgrelid = 'platform.order_charges'::regclass) as order_charges_credit_after_insert,
  exists (select 1 from pg_trigger where tgname = 'order_charges_credit_after_update'
    and tgrelid = 'platform.order_charges'::regclass) as order_charges_credit_after_update;
\echo ----- Triggers on order_charges (POST: the same as PRE plus the two statement triggers)
select t.tgname, t.tgenabled as enabled, pg_get_triggerdef(t.oid) as definition
from pg_trigger t where t.tgrelid = 'platform.order_charges'::regclass and not t.tgisinternal
order by 1;
\echo ----- Constraints on order_charges (POST: the same as PRE plus order_charges_deposit_kind_check)
select conname, contype from pg_constraint where conrelid = 'platform.order_charges'::regclass order by 1;

\echo
\echo ===== 7. RLS is on for every table in platform (PRE: 36 tables, without_rls 0. POST: 38, without_rls 0)
select count(*) as platform_tables,
  count(*) filter (where c.relrowsecurity) as with_rls,
  count(*) filter (where not c.relrowsecurity) as without_rls,
  coalesce(string_agg(c.relname, ', ' order by c.relname) filter (where not c.relrowsecurity), '(none)')
    as tables_without_rls
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'platform' and c.relkind = 'r';

\echo
\echo ===== 8. Grants on existing tables the migration touches (POST: as PRE)
select c.relname as tbl,
  has_table_privilege('authenticated', c.oid, 'select') as auth_select,
  has_table_privilege('authenticated', c.oid, 'update') as auth_update,
  has_table_privilege('anon', c.oid, 'select') as anon_select,
  has_table_privilege('service_role', c.oid, 'select') as svc_select
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'platform' and c.relname in ('tenants', 'orders', 'order_charges')
order by 1;

-- 9. The new tables, functions and triggers, in full. POST only: psql -v post=1.
\if :{?post}
\echo
\echo ===== 9. POST only
\echo ----- payments and payment_allocations: keys and checks
select c.conrelid::regclass as tbl, c.conname, c.contype, pg_get_constraintdef(c.oid) as definition
from pg_constraint c
where c.conrelid in ('platform.payments'::regclass, 'platform.payment_allocations'::regclass)
order by 1, 2;
\echo ----- Their indexes (payments_provider_key unique on (tenant_id, provider, provider_ref, kind) where provider is not null)
select tablename, indexname, indexdef from pg_indexes
where schemaname = 'platform' and tablename in ('payments', 'payment_allocations')
order by 1, 2;
\echo ----- Their triggers: append-only (row, before update or delete), no-truncate (statement, before truncate),
\echo -----   payments_audit (after insert); all enabled (O)
select t.tgrelid::regclass as tbl, t.tgname, t.tgenabled as enabled, pg_get_triggerdef(t.oid) as definition
from pg_trigger t
where t.tgrelid in ('platform.payments'::regclass, 'platform.payment_allocations'::regclass)
  and not t.tgisinternal
order by 1, 2;
\echo ----- Their policies (select, to authenticated, by my_tenant_ids of pricing_roles read)
select tablename, policyname, cmd, roles, qual from pg_policies
where schemaname = 'platform' and tablename in ('payments', 'payment_allocations')
order by 1, 2;
\echo ----- Table privileges: service_role and authenticated SELECT only; anon nothing; PUBLIC nothing
select c.relname as tbl, r.rolname as role,
  has_table_privilege(r.oid, c.oid, 'select') as sel,
  has_table_privilege(r.oid, c.oid, 'insert') as ins,
  has_table_privilege(r.oid, c.oid, 'update') as upd,
  has_table_privilege(r.oid, c.oid, 'delete') as del,
  has_table_privilege(r.oid, c.oid, 'truncate') as trunc,
  has_table_privilege(r.oid, c.oid, 'references') as refs,
  has_table_privilege(r.oid, c.oid, 'trigger') as trig
from pg_class c join pg_namespace n on n.oid = c.relnamespace
cross join pg_roles r
where n.nspname = 'platform' and c.relname in ('payments', 'payment_allocations')
  and r.rolname in ('service_role', 'authenticated', 'anon')
order by 1, 2;
select c.relname as tbl, a.privilege_type as granted_to_public
from pg_class c join pg_namespace n on n.oid = c.relnamespace,
  aclexplode(coalesce(c.relacl, acldefault('r', c.relowner))) a
where n.nspname = 'platform' and c.relname in ('payments', 'payment_allocations') and a.grantee = 0
order by 1, 2;
\echo ----- RLS on both
select relname, relrowsecurity as rls, relforcerowsecurity as forced from pg_class
where oid in ('platform.payments'::regclass, 'platform.payment_allocations'::regclass) order by 1;
\echo ----- The new columns and the deposit check
select table_name, column_name, data_type, is_nullable, column_default
from information_schema.columns
where table_schema = 'platform'
  and (table_name, column_name) in (('tenants', 'deposit_vat_mode'), ('orders', 'payment_after_archive_at'))
order by 1, 2;
select deposit_vat_mode, count(*) as shops from platform.tenants group by 1 order by 1;
select count(*) as orders, count(payment_after_archive_at) as with_payment_after_archive_at from platform.orders;
select conrelid::regclass as tbl, conname, pg_get_constraintdef(oid) as definition from pg_constraint
where conname in ('order_charges_deposit_kind_check', 'tenants_deposit_vat_mode_check') order by 1, 2;
\echo ----- The 7 functions in platform: security definer, search_path empty; lock_timeout 6s on all but order_money;
\echo -----   record_payment, record_refund, record_deposit, write_off_credit, order_money: authenticated and service_role;
\echo -----   record_chargeback, record_reversal: service_role only; never anon or PUBLIC
select p.oid::regprocedure as fn, p.prosecdef as security_definer, p.proconfig as settings,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
  has_function_privilege('service_role', p.oid, 'execute') as service_role,
  has_function_privilege('anon', p.oid, 'execute') as anon,
  exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'platform'
  and p.proname in ('record_payment', 'record_refund', 'record_deposit', 'write_off_credit',
    'record_chargeback', 'record_reversal', 'order_money')
order by 1;
\echo ----- The 29 in platform_private: search_path empty on every one; nobody signed in may execute any
\echo -----   (authenticated, anon and PUBLIC all false)
select p.oid::regprocedure as fn, p.prosecdef as security_definer, p.proconfig as settings,
  has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
  has_function_privilege('anon', p.oid, 'execute') as anon,
  exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where a.grantee = 0 and a.privilege_type = 'EXECUTE') as public
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'platform_private'
  and p.proname in ('ledger_append_only', 'ledger_no_truncate', 'charge_parts', 'charge_split',
    'payment_vat', 'negate_groups', 'default_tax_rate', 'deposit_needs_tax_invoice', 'order_charge_money',
    'open_charges', 'payment_money', 'payment_free_parts', 'take_free_parts', 'order_balance',
    'apply_order_credit', 'order_charges_apply_credit', 'unarchive_for_ledger', 'ledger_answer',
    'ledger_request', 'ledger_repeat', 'record_payment', 'record_refund', 'record_chargeback',
    'record_reversal', 'write_off_credit', 'deposit_left', 'record_deposit', 'ledger_caller',
    'ledger_staff_request')
order by 1;
\echo ----- Summary of the above (expected: platform 7, 7 definer, 7 empty search_path, 0 anon, 0 PUBLIC,
\echo -----   5 authenticated, 7 service_role; platform_private 29, 29 empty search_path, 0 authenticated, 0 anon, 0 PUBLIC)
select n.nspname as schema, count(*) as fns,
  count(*) filter (where p.prosecdef) as definer,
  count(*) filter (where 'search_path=""' = any (p.proconfig)) as empty_search_path,
  count(*) filter (where has_function_privilege('authenticated', p.oid, 'execute')) as authenticated,
  count(*) filter (where has_function_privilege('service_role', p.oid, 'execute')) as service_role,
  count(*) filter (where has_function_privilege('anon', p.oid, 'execute')) as anon,
  count(*) filter (where exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where a.grantee = 0 and a.privilege_type = 'EXECUTE')) as public
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where (n.nspname = 'platform' and p.proname in ('record_payment', 'record_refund', 'record_deposit',
    'write_off_credit', 'record_chargeback', 'record_reversal', 'order_money'))
  or (n.nspname = 'platform_private' and p.proname in ('ledger_append_only', 'ledger_no_truncate',
    'charge_parts', 'charge_split', 'payment_vat', 'negate_groups', 'default_tax_rate',
    'deposit_needs_tax_invoice', 'order_charge_money', 'open_charges', 'payment_money',
    'payment_free_parts', 'take_free_parts', 'order_balance', 'apply_order_credit',
    'order_charges_apply_credit', 'unarchive_for_ledger', 'ledger_answer', 'ledger_request',
    'ledger_repeat', 'record_payment', 'record_refund', 'record_chargeback', 'record_reversal',
    'write_off_credit', 'deposit_left', 'record_deposit', 'ledger_caller', 'ledger_staff_request'))
group by 1 order by 1;
\echo ----- No new function reads auth.uid() or auth.role() directly (expected: 0 rows)
select p.oid::regprocedure as fn
from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('platform', 'platform_private')
  and p.proname in ('record_payment', 'record_refund', 'record_deposit', 'write_off_credit',
    'record_chargeback', 'record_reversal', 'order_money', 'ledger_append_only', 'ledger_no_truncate',
    'charge_parts', 'charge_split', 'payment_vat', 'negate_groups', 'default_tax_rate',
    'deposit_needs_tax_invoice', 'order_charge_money', 'open_charges', 'payment_money',
    'payment_free_parts', 'take_free_parts', 'order_balance', 'apply_order_credit',
    'order_charges_apply_credit', 'unarchive_for_ledger', 'ledger_answer', 'ledger_request',
    'ledger_repeat', 'deposit_left', 'ledger_caller', 'ledger_staff_request')
  and p.prosrc ~ 'auth\.(uid|role)\(\)'
order by 1;
\echo ----- Both ledger tables empty
select (select count(*) from platform.payments) as payments,
  (select count(*) from platform.payment_allocations) as payment_allocations;
\endif

rollback;

-- EXPECTED DIFFERENCES between before and after, and no others:
--  1. 72 rows, latest 20261125000100, has_20261130000100 0 -> 1.
--  2. New names 0 -> 36 (29 platform_private, 7 platform). Every other function: the same count and
--     the same aggregate md5 (same oids, same bodies). The per-function list gains the 36 new rows only.
--  3. Locks: only whatever sessions happen to be connected; nothing of the migration's.
--  4. Nothing: 0 reservations, 21 downtime blocks, 0 order charges, 0 refused by the deposit check.
--  5. Nothing: every count as before, audit events and their highest id included.
--  6. Every flag false -> true; order_charges gains the two statement triggers and the deposit check.
--  7. 36 -> 38 tables, without_rls 0 both times.
--  8. Nothing.
--  9. POST only.
