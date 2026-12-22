-- Cash close 1 (Free tier; docs/platform/SPEC.md › Sales history, "Cash paid
-- out" and "Daily close"; Mark's decisions of 22 Dec 2026): the tables, the
-- one definition of "a cash movement", and cash paid out.
--
-- The close is a count of a location's cash drawer. THE RULE: every cash
-- movement of a location that is on or after the location's start line is
-- counted in exactly one close. The start line is one fixed instant: the
-- start of the business date of the location's earliest close row (earliest
-- by `at`, any status), in the time zone STORED ON THAT ROW. A movement is on
-- or after it when the LATER of its own time and its `created_at` is.
-- "Counted" is judged by the movement's own id (`cash_close_items`), never
-- per location.
--
-- This migration brings:
--   platform.cash_expenses      cash paid out of the drawer. Append-only but
--                               for one change: voided, once.
--   platform.cash_closes        one row per close. Append-only but for one
--                               change: closed -> reopened.
--   platform.cash_close_items   the movements a close counted. Append-only
--                               but for one change: live true -> false (its
--                               close was reopened).
--   platform_private.cash_roles(action)          who may do what.
--   platform_private.cash_business_date(at, zone) the ONE place a movement
--                               gets its day. STABLE, never immutable (the
--                               time zone data changes). Nothing here works
--                               out a midnight instant: some zones have no
--                               midnight on a clock-change day.
--   platform_private.cash_location(tenant, order) where an order's cash
--                               belongs: its first rental's location, else
--                               the shop's default location.
--   platform_private.cash_moves(tenant, location, uncounted, since) the cash
--                               movements of a location, with their bucket:
--                               all of them, or only those no live close has
--                               counted, and only those entered at or after
--                               `since` when one is given.
--   platform.record_cash_expense(tenant, expense)   owner, manager, staff.
--   platform.void_cash_expense(tenant, id, reason)  owner, manager.
-- and re-creates one function:
--   platform.currency_locked(tenant)  as 20261125000100 left it, plus two
--                               lines: a cash expense or a close fixes the
--                               shop's currency. The two tables' own keys to
--                               the shop's currency refuse the change
--                               (23503), as an order's does; this read is
--                               what Settings shows before anyone tries. The
--                               trigger function tenants_lock_currency() is
--                               not changed. A guard stops the migration
--                               when the body is not the one expected.
--
-- The close itself (cash_close_preview(), close_cash(), reopen_cash_close())
-- comes with cash close 2 and is the only writer of cash_closes and
-- cash_close_items. Until then nothing writes them.
--
-- What counts (MONEY; platform_private.cash_moves):
--   payment      method cash   +amount   cash_in            (revenue)
--   refund       method cash   -amount   cash_refunds       (revenue)
--   deposit_in   method cash   +amount   deposit_cash_in    (never revenue)
--   deposit_out  method cash   -amount   deposit_cash_out   (never revenue)
--   a cash expense, not voided -amount   cash_paid_out
--   Everything else moves no cash: any other method; a payment with method
--   `deposit` (a kept deposit: the cash is in the drawer already); a
--   withholding, cash or not (a certificate, not money); deposit_hold,
--   deposit_release, deposit_capture, chargeback, credit_write_off,
--   credit_applied; and a REVERSAL, which is left out of every cash figure
--   until a staff path writes one (today only the server can).
--   apps/platform/tests/db/cash-close.test.ts pins payments_kind_check and
--   payments_method_check to the text this was written against, so a new
--   kind or method fails there until this list is reviewed.
--
-- Known limit: if a location's time zone is moved west after a close, the same date can come round again, and its second close is refused until the next date.
--
-- No ledger function is re-created and platform.payments is not touched.
--
-- Locks (root CLAUDE.md › Lock order, the cash close). void_cash_expense()
-- takes ONE lock that can wait: the location's row, `for no key update`,
-- with nothing else in hand, under the 6-second lock timeout. After it, it
-- updates the expense's own row. close_cash() and reopen_cash_close() will
-- take the same row first, so a void and a close of one location take turns
-- there. record_cash_expense() takes no lock of its own: its insert takes
-- the location's, the shop's and the two users' rows `for key share` (the
-- foreign keys), which a `for no key update` holder does not block.
-- No advisory lock, and no order, unit, product, listing, coupon or
-- customer row. A booking takes a location's row only `for key share`.
--
-- This migration's own locks: CREATE TABLE with its foreign keys takes SHARE
-- ROW EXCLUSIVE on platform.payments, locations, users and tenants. They are
-- taken up front in the opening block under the 3-second transaction-local
-- lock timeout, so a wait fails with nothing kept (55P03) and the push can
-- be sent again. No top-level LOCK TABLE.
--
-- Written once for Supabase and Neon: no auth.*, no extension, no role
-- setting. Who is calling is read through platform_private.app_uid() and
-- has_role().

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.payments in share row exclusive mode;
  lock table platform.locations in share row exclusive mode;
  lock table platform.users in share row exclusive mode;
  lock table platform.tenants in share row exclusive mode;
end
$$;

-- 0. The function re-created below is the one its latest migration left --------------------------
do $guard$
declare
  v_md5 text;
begin
  select md5(p.prosrc) into v_md5 from pg_proc p
  where p.oid = to_regprocedure('platform.currency_locked(uuid)');
  if v_md5 is distinct from '3ce89008d957779e367b59e69ac64bf9' then
    raise exception '% is not the body its latest migration left (md5 %, expected %)',
      'platform.currency_locked(uuid)', coalesce(v_md5, 'none: it is missing'),
      '3ce89008d957779e367b59e69ac64bf9';
  end if;
end;
$guard$;

-- 1. Who may do what ----------------------------------------------------------------------------
-- apps/platform/lib/cash-permissions.ts mirrors this (cash close 3).
create function platform_private.cash_roles(p_action text)
returns platform.platform_role[]
language sql
immutable
set search_path = ''
as $function$
  select case p_action
    when 'read' then '{owner,manager,staff}'::platform.platform_role[]
    when 'record' then '{owner,manager,staff}'::platform.platform_role[]
    when 'close' then '{owner,manager,staff}'::platform.platform_role[]
    when 'void' then '{owner,manager}'::platform.platform_role[]
    when 'reopen' then '{owner,manager}'::platform.platform_role[]
    -- An unknown action is nobody's. Never null: my_tenant_ids(null) means
    -- every role.
    else '{}'::platform.platform_role[]
  end;
$function$;

revoke all on function platform_private.cash_roles(text)
  from public, anon, authenticated, service_role;
-- The read policies below call it as the reader.
grant execute on function platform_private.cash_roles(text) to authenticated;

-- 2. Cash paid out ------------------------------------------------------------------------------
create table platform.cash_expenses (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references platform.tenants (id) on delete cascade,
  location_id uuid not null,
  business_date date not null,
  amount bigint not null constraint cash_expenses_amount_check check (amount > 0),
  currency text not null,
  category text not null constraint cash_expenses_category_check check (
    category in ('fuel', 'parts', 'supplies', 'repair', 'delivery', 'other')),
  description text not null constraint cash_expenses_description_check check (
    char_length(description) between 1 and 500),
  paid_by uuid not null constraint cash_expenses_paid_by_fkey
    references platform.users (id),
  recorded_by uuid not null constraint cash_expenses_recorded_by_fkey
    references platform.users (id),
  at timestamptz not null,
  idempotency_key uuid not null,
  voided_at timestamptz,
  voided_by uuid constraint cash_expenses_voided_by_fkey references platform.users (id),
  void_reason text constraint cash_expenses_void_reason_check check (
    char_length(void_reason) between 1 and 500),
  created_at timestamptz not null default now(),
  constraint cash_expenses_tenant_id_id_key unique (tenant_id, id),
  constraint cash_expenses_idempotency_key unique (tenant_id, idempotency_key),
  constraint cash_expenses_location_fkey foreign key (tenant_id, location_id)
    references platform.locations (tenant_id, id),
  constraint cash_expenses_currency_fkey foreign key (tenant_id, currency)
    references platform.tenants (id, currency) on delete cascade,
  -- Voided: when, by whom and why, all three or none.
  constraint cash_expenses_void_together check (
    (voided_at is null and voided_by is null and void_reason is null)
    or (voided_at is not null and voided_by is not null and void_reason is not null))
);

comment on table platform.cash_expenses is
  'Cash paid out of a location''s drawer. Written only by platform.record_cash_expense(); voided once by platform.void_cash_expense(), until a close has counted it.';
comment on column platform.cash_expenses.business_date is
  'The day at the location when it was recorded, as recorded. Never read for counting: a close dates an expense by its `at`, through platform_private.cash_business_date().';
comment on column platform.cash_expenses.amount is
  'Minor units of `currency`, above 0.';

create index cash_expenses_location on platform.cash_expenses (tenant_id, location_id, at);
create index cash_expenses_paid_by on platform.cash_expenses (paid_by);
create index cash_expenses_recorded_by on platform.cash_expenses (recorded_by);
create index cash_expenses_voided_by
  on platform.cash_expenses (voided_by) where voided_by is not null;

-- 3. The closes ---------------------------------------------------------------------------------
create table platform.cash_closes (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references platform.tenants (id) on delete cascade,
  location_id uuid not null,
  business_date date not null,
  -- The zone the business date was worked out in. The location's start line
  -- is judged in the zone stored on its earliest close, never today's.
  timezone text not null constraint cash_closes_timezone_check check (
    char_length(timezone) between 1 and 100),
  currency text not null,
  opening_float bigint not null constraint cash_closes_opening_float_check check (
    opening_float >= 0),
  -- The last live close's count less its cash taken out; empty whenever no
  -- live close exists.
  float_carried bigint constraint cash_closes_float_carried_check check (float_carried >= 0),
  cash_in bigint not null constraint cash_closes_cash_in_check check (cash_in >= 0),
  cash_refunds bigint not null constraint cash_closes_cash_refunds_check check (
    cash_refunds >= 0),
  cash_paid_out bigint not null constraint cash_closes_cash_paid_out_check check (
    cash_paid_out >= 0),
  deposit_cash_in bigint not null constraint cash_closes_deposit_cash_in_check check (
    deposit_cash_in >= 0),
  deposit_cash_out bigint not null constraint cash_closes_deposit_cash_out_check check (
    deposit_cash_out >= 0),
  -- May be below 0: a cash refund on a day with nothing in the drawer.
  expected_cash bigint not null,
  -- What staff counted in the drawer PLUS cash_removed_before.
  counted_cash bigint not null constraint cash_closes_counted_cash_check check (
    counted_cash >= 0),
  difference bigint not null,
  -- Cash taken out (to the bank, to the owner) since the location's last
  -- live close, in TOTAL: it includes cash_removed_before.
  cash_removed bigint not null default 0,
  -- Cash a reopened close had already taken out, as used in this close.
  cash_removed_before bigint not null default 0
    constraint cash_closes_cash_removed_before_check check (cash_removed_before >= 0),
  note text constraint cash_closes_note_check check (char_length(note) between 1 and 2000),
  closed_by uuid not null constraint cash_closes_closed_by_fkey
    references platform.users (id),
  at timestamptz not null,
  status text not null default 'closed' constraint cash_closes_status_check check (
    status in ('closed', 'reopened')),
  reopened_at timestamptz,
  reopened_by uuid constraint cash_closes_reopened_by_fkey references platform.users (id),
  reopen_reason text constraint cash_closes_reopen_reason_check check (
    char_length(reopen_reason) between 1 and 500),
  idempotency_key uuid not null,
  created_at timestamptz not null default now(),
  constraint cash_closes_tenant_id_id_key unique (tenant_id, id),
  constraint cash_closes_idempotency_key unique (tenant_id, idempotency_key),
  constraint cash_closes_location_fkey foreign key (tenant_id, location_id)
    references platform.locations (tenant_id, id),
  constraint cash_closes_currency_fkey foreign key (tenant_id, currency)
    references platform.tenants (id, currency) on delete cascade,
  constraint cash_closes_expected_check check (
    expected_cash = opening_float + cash_in - cash_refunds - cash_paid_out
      + deposit_cash_in - deposit_cash_out),
  constraint cash_closes_difference_check check (difference = counted_cash - expected_cash),
  constraint cash_closes_cash_removed_check check (
    cash_removed >= cash_removed_before and cash_removed <= counted_cash),
  constraint cash_closes_note_needed check (difference = 0 or note is not null),
  constraint cash_closes_reopen_together check (
    (status = 'closed' and reopened_at is null and reopened_by is null
      and reopen_reason is null)
    or (status = 'reopened' and reopened_at is not null and reopened_by is not null
      and reopen_reason is not null))
);

comment on table platform.cash_closes is
  'A location''s daily cash close. Written only by platform.close_cash(); reopened once by platform.reopen_cash_close() (cash close 2).';
comment on column platform.cash_closes.counted_cash is
  'What staff counted in the drawer plus cash_removed_before. Minor units of `currency`.';
comment on column platform.cash_closes.cash_removed is
  'Cash taken out since the location''s last live close, in total; it includes cash_removed_before. The next float is counted_cash - cash_removed.';
comment on column platform.cash_closes.cash_removed_before is
  'Cash that the latest reopened close since the location''s last live close had already taken out, as used in this close (staff may lower it when the money was put back).';

-- One live close per location and day.
create unique index cash_closes_one_live
  on platform.cash_closes (tenant_id, location_id, business_date) where status = 'closed';
-- A location's earliest close (its start line) and its latest.
create index cash_closes_location_at on platform.cash_closes (tenant_id, location_id, at);
create index cash_closes_closed_by on platform.cash_closes (closed_by);
create index cash_closes_reopened_by
  on platform.cash_closes (reopened_by) where reopened_by is not null;

-- 4. What a close counted -----------------------------------------------------------------------
create table platform.cash_close_items (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references platform.tenants (id) on delete cascade,
  close_id uuid not null,
  payment_id uuid,
  expense_id uuid,
  -- The movement's day as this close dated it: a later change of the
  -- location's zone rewrites nothing.
  business_date date not null,
  bucket text not null constraint cash_close_items_bucket_check check (
    bucket in ('cash_in', 'cash_refunds', 'cash_paid_out', 'deposit_cash_in',
      'deposit_cash_out')),
  -- Signed: what it did to the drawer.
  amount bigint not null,
  -- At close time another live close of the location had a date on or after
  -- this movement's date. Never judged by created_at.
  late boolean not null,
  live boolean not null default true,
  constraint cash_close_items_tenant_id_id_key unique (tenant_id, id),
  constraint cash_close_items_close_fkey foreign key (tenant_id, close_id)
    references platform.cash_closes (tenant_id, id),
  constraint cash_close_items_payment_fkey foreign key (tenant_id, payment_id)
    references platform.payments (tenant_id, id),
  constraint cash_close_items_expense_fkey foreign key (tenant_id, expense_id)
    references platform.cash_expenses (tenant_id, id),
  constraint cash_close_items_one_source check (
    (payment_id is null) <> (expense_id is null)),
  constraint cash_close_items_bucket_source check (
    case
      when bucket in ('cash_in', 'deposit_cash_in') then payment_id is not null and amount > 0
      when bucket in ('cash_refunds', 'deposit_cash_out')
        then payment_id is not null and amount < 0
      else expense_id is not null and amount < 0
    end)
);

comment on table platform.cash_close_items is
  'The cash movements a close counted, one row each. Written only by platform.close_cash(); `live` goes false when its close is reopened (cash close 2).';

-- A movement is in at most one live close, across every location.
create unique index cash_close_items_payment_live
  on platform.cash_close_items (payment_id) where live and payment_id is not null;
create unique index cash_close_items_expense_live
  on platform.cash_close_items (expense_id) where live and expense_id is not null;
create index cash_close_items_close on platform.cash_close_items (tenant_id, close_id);
create index cash_close_items_payment
  on platform.cash_close_items (tenant_id, payment_id) where payment_id is not null;
create index cash_close_items_expense
  on platform.cash_close_items (tenant_id, expense_id) where expense_id is not null;

-- 5. Row security and grants --------------------------------------------------------------------
alter table platform.cash_expenses enable row level security;
alter table platform.cash_closes enable row level security;
alter table platform.cash_close_items enable row level security;

-- Owners, managers and staff read. Mechanics and drivers: nothing. Nobody
-- writes directly, the server included.
create policy "Owners, managers and staff read cash expenses" on platform.cash_expenses
  for select to authenticated
  using (
    tenant_id = any ((
      select platform_private.my_tenant_ids(platform_private.cash_roles('read'))
    )::uuid[])
  );
create policy "Owners, managers and staff read cash closes" on platform.cash_closes
  for select to authenticated
  using (
    tenant_id = any ((
      select platform_private.my_tenant_ids(platform_private.cash_roles('read'))
    )::uuid[])
  );
create policy "Owners, managers and staff read cash close items" on platform.cash_close_items
  for select to authenticated
  using (
    tenant_id = any ((
      select platform_private.my_tenant_ids(platform_private.cash_roles('read'))
    )::uuid[])
  );

revoke all on table platform.cash_expenses from public, anon, authenticated, service_role;
revoke all on table platform.cash_closes from public, anon, authenticated, service_role;
revoke all on table platform.cash_close_items from public, anon, authenticated, service_role;
grant select on table platform.cash_expenses to authenticated, service_role;
grant select on table platform.cash_closes to authenticated, service_role;
grant select on table platform.cash_close_items to authenticated, service_role;

-- 6. The guards: append-only but for one change each -------------------------------------------
-- For every role, the service role and the database's owner. A row is
-- deleted only with its whole shop.
create function platform_private.cash_expenses_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_void constant text[] := array['voided_at', 'voided_by', 'void_reason'];
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from platform.tenants t where t.id = old.tenant_id) then
      return old;
    end if;
  elsif old.voided_at is null and new.voided_at is not null
    and (to_jsonb(new) - v_void) = (to_jsonb(old) - v_void)
  then
    return new;
  end if;
  raise exception 'append_only' using errcode = '42501',
    detail = format('platform.%I is append-only', tg_table_name);
end;
$function$;

create function platform_private.cash_closes_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_reopen constant text[] := array['status', 'reopened_at', 'reopened_by', 'reopen_reason'];
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from platform.tenants t where t.id = old.tenant_id) then
      return old;
    end if;
  elsif old.status = 'closed' and new.status = 'reopened'
    and (to_jsonb(new) - v_reopen) = (to_jsonb(old) - v_reopen)
  then
    return new;
  end if;
  raise exception 'append_only' using errcode = '42501',
    detail = format('platform.%I is append-only', tg_table_name);
end;
$function$;

create function platform_private.cash_close_items_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if tg_op = 'DELETE' then
    if not exists (select 1 from platform.tenants t where t.id = old.tenant_id) then
      return old;
    end if;
  elsif old.live and not new.live
    and (to_jsonb(new) - 'live') = (to_jsonb(old) - 'live')
  then
    return new;
  end if;
  raise exception 'append_only' using errcode = '42501',
    detail = format('platform.%I is append-only', tg_table_name);
end;
$function$;

revoke all on function platform_private.cash_expenses_guard()
  from public, anon, authenticated, service_role;
revoke all on function platform_private.cash_closes_guard()
  from public, anon, authenticated, service_role;
revoke all on function platform_private.cash_close_items_guard()
  from public, anon, authenticated, service_role;

create trigger cash_expenses_guard
before update or delete on platform.cash_expenses
for each row execute function platform_private.cash_expenses_guard();
create trigger cash_closes_guard
before update or delete on platform.cash_closes
for each row execute function platform_private.cash_closes_guard();
create trigger cash_close_items_guard
before update or delete on platform.cash_close_items
for each row execute function platform_private.cash_close_items_guard();

create trigger cash_expenses_no_truncate
before truncate on platform.cash_expenses
for each statement execute function platform_private.ledger_no_truncate();
create trigger cash_closes_no_truncate
before truncate on platform.cash_closes
for each statement execute function platform_private.ledger_no_truncate();
create trigger cash_close_items_no_truncate
before truncate on platform.cash_close_items
for each statement execute function platform_private.ledger_no_truncate();

-- The audit: the insert and the one change, with who.
create trigger cash_expenses_audit
after insert or update on platform.cash_expenses
for each row execute function platform_private.audit_row();
create trigger cash_closes_audit
after insert or update on platform.cash_closes
for each row execute function platform_private.audit_row();

-- 7. The day, the place, the movements (MONEY) -------------------------------------------------
create function platform_private.cash_business_date(p_at timestamp with time zone, p_zone text)
returns date
language sql
stable
set search_path = ''
as $function$
  select (p_at at time zone p_zone)::date;
$function$;

revoke all on function platform_private.cash_business_date(timestamp with time zone, text)
  from public, anon, authenticated, service_role;

create function platform_private.cash_location(p_tenant_id uuid, p_order_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
as $function$
  select coalesce(
    (select n.location_id from platform.rentals n
     where n.tenant_id = p_tenant_id and n.order_id = p_order_id
     order by n.position, n.id limit 1),
    (select l.id from platform.locations l
     where l.tenant_id = p_tenant_id and l.is_default limit 1));
$function$;

revoke all on function platform_private.cash_location(uuid, uuid)
  from public, anon, authenticated, service_role;

-- The cash movements of a location, each with its bucket and its day.
-- `entered_at` is the later of the movement's own time and its created_at:
-- what the start line is tested on (a time sent by the caller can lie in the
-- past; created_at cannot be sent).
--
-- Every argument is given by the caller; none has a default.
--   p_uncounted  true: only movements with no live row in cash_close_items,
--                in any location (counted is judged by the movement's id
--                alone). false: all of them. Anything but false reads as
--                true.
--   p_since      not null: only movements whose entered_at is at or after
--                it. A COARSE bound, there to save work: the close passes an
--                instant safely before the location's start line and still
--                tests the start line itself, on the date
--                (cash_business_date(entered_at, the first close's zone) >=
--                that close's date). null: no bound.
-- Both are applied BEFORE an order's location is looked up: the candidates
-- are materialized first, then the locations of their orders are looked up
-- in one step. Not one cash_location() call per order: a location that has
-- never closed leaves all its orders uncounted, and each would be a call
-- whenever another location is asked for. The rule is cash_location()'s and
-- the two must stay the same: cash-close-speed.test.ts compares them for
-- every order it makes.
create function platform_private.cash_moves(
  p_tenant_id uuid,
  p_location_id uuid,
  p_uncounted boolean,
  p_since timestamp with time zone
)
returns table (
  source text,
  id uuid,
  business_date date,
  bucket text,
  amount bigint,
  at timestamp with time zone,
  entered_at timestamp with time zone,
  order_id uuid,
  who uuid
)
language sql
stable
security definer
set search_path = ''
as $function$
  with place as materialized (
    select l.timezone
    from platform.locations l
    where l.tenant_id = p_tenant_id and l.id = p_location_id
  ),
  candidates as materialized (
    select p.id, p.kind, p.amount, p.received_at,
      greatest(p.received_at, p.created_at) as entered_at, p.order_id, p.recorded_by
    from platform.payments p
    -- At most one row: a payment is in one live close at most
    -- (cash_close_items_payment_live).
    left join platform.cash_close_items i
      on i.tenant_id = p_tenant_id and i.payment_id = p.id and i.live
    where p.tenant_id = p_tenant_id
      and p.method = 'cash'
      and p.kind in ('payment', 'refund', 'deposit_in', 'deposit_out')
      and exists (select 1 from place)
      and (p_since is null or greatest(p.received_at, p.created_at) >= p_since)
      and (p_uncounted is false or i.id is null)
  ),
  orders as materialized (
    select distinct c.order_id from candidates c
  ),
  -- Where each belongs, as cash_location() says it, for all of them at once:
  -- the first rental's location, else the shop's default.
  first_rentals as materialized (
    select distinct on (n.order_id) n.order_id, n.location_id
    from platform.rentals n
    where n.tenant_id = p_tenant_id
      and n.order_id in (select o.order_id from orders o)
    order by n.order_id, n.position, n.id
  ),
  here as materialized (
    select o.order_id
    from orders o
    left join first_rentals f on f.order_id = o.order_id
    where coalesce(f.location_id,
      (select l.id from platform.locations l
       where l.tenant_id = p_tenant_id and l.is_default limit 1)) = p_location_id
  )
  select 'payment'::text, c.id,
    platform_private.cash_business_date(c.received_at, z.timezone),
    case c.kind
      when 'payment' then 'cash_in'
      when 'refund' then 'cash_refunds'
      when 'deposit_in' then 'deposit_cash_in'
      else 'deposit_cash_out'
    end,
    case when c.kind in ('payment', 'deposit_in') then c.amount else -c.amount end,
    c.received_at, c.entered_at, c.order_id, c.recorded_by
  from candidates c
  join here h on h.order_id = c.order_id
  cross join place z
  union all
  select 'expense'::text, e.id,
    platform_private.cash_business_date(e.at, z.timezone),
    'cash_paid_out'::text, -e.amount,
    e.at, greatest(e.at, e.created_at), null::uuid, e.recorded_by
  from platform.cash_expenses e
  cross join place z
  left join platform.cash_close_items i
    on i.tenant_id = p_tenant_id and i.expense_id = e.id and i.live
  where e.tenant_id = p_tenant_id
    and e.location_id = p_location_id
    and e.voided_at is null
    and (p_since is null or greatest(e.at, e.created_at) >= p_since)
    and (p_uncounted is false or i.id is null);
$function$;

revoke all on function platform_private.cash_moves(uuid, uuid, boolean, timestamp with time zone)
  from public, anon, authenticated, service_role;

-- 8. Cash paid out: record (MONEY) --------------------------------------------------------------
create function platform.record_cash_expense(p_tenant_id uuid, p_expense jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_me uuid := (select platform_private.app_uid());
  v_key text;
  v_location_id uuid;
  v_amount bigint;
  v_category text;
  v_description text;
  v_paid_by uuid;
  v_idempotency uuid;
  v_zone text;
  v_currency text;
  v_at timestamptz;
  v_row platform.cash_expenses%rowtype;
begin
  -- The request, by its JSON types, before any cast or read.
  if p_tenant_id is null or p_expense is null or jsonb_typeof(p_expense) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_expense) loop
    if v_key not in (
      'location_id', 'amount', 'category', 'description', 'paid_by', 'idempotency_key')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if jsonb_typeof(p_expense -> 'category') is distinct from 'string'
    or jsonb_typeof(p_expense -> 'description') is distinct from 'string'
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_location_id := platform_private.json_uuid(p_expense, 'location_id', 'invalid_request');
  v_amount := platform_private.json_whole(p_expense, 'amount', 'invalid_request');
  v_paid_by := platform_private.json_uuid(p_expense, 'paid_by', 'invalid_request');
  v_idempotency := platform_private.json_uuid(p_expense, 'idempotency_key', 'invalid_request');
  v_category := p_expense ->> 'category';
  v_description := p_expense ->> 'description';
  if v_location_id is null or v_amount is null or v_amount < 1
    or v_category not in ('fuel', 'parts', 'supplies', 'repair', 'delivery', 'other')
    or char_length(v_description) not between 1 and 500
    or btrim(v_description) = ''
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  if v_me is null
    or not platform_private.has_role(p_tenant_id, platform_private.cash_roles('record'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if v_idempotency is null then
    return jsonb_build_object('ok', false, 'reason', 'idempotency_key_required');
  end if;
  v_paid_by := coalesce(v_paid_by, v_me);

  -- A key seen before: the same request is answered with its row; anything
  -- different is key_reused. Nothing is written either way.
  select * into v_row
  from platform.cash_expenses e
  where e.tenant_id = p_tenant_id and e.idempotency_key = v_idempotency;
  if found then
    if (v_row.location_id, v_row.amount, v_row.category, v_row.description,
        v_row.paid_by, v_row.recorded_by)
      is distinct from (v_location_id, v_amount, v_category, v_description, v_paid_by, v_me)
    then
      return jsonb_build_object('ok', false, 'reason', 'key_reused');
    end if;
    return jsonb_build_object(
      'ok', true, 'repeat', true, 'expense_id', v_row.id, 'at', v_row.at,
      'business_date', v_row.business_date);
  end if;

  select l.timezone, t.currency into v_zone, v_currency
  from platform.locations l
  join platform.tenants t on t.id = l.tenant_id
  where l.tenant_id = p_tenant_id and l.id = v_location_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if not exists (
    select 1 from platform.memberships m
    where m.tenant_id = p_tenant_id and m.user_id = v_paid_by
  ) then
    return jsonb_build_object('ok', false, 'reason', 'invalid_payer');
  end if;

  -- Dated now; it cannot be back-dated. No lock is waited for here.
  v_at := clock_timestamp();
  begin
    insert into platform.cash_expenses (
      tenant_id, location_id, business_date, amount, currency, category, description,
      paid_by, recorded_by, at, idempotency_key)
    values (
      p_tenant_id, v_location_id, platform_private.cash_business_date(v_at, v_zone),
      v_amount, v_currency, v_category, v_description, v_paid_by, v_me, v_at, v_idempotency)
    returning * into v_row;
  exception
    when unique_violation then
      -- The same key, sent twice at once: the other call's row is there now.
      select * into v_row
      from platform.cash_expenses e
      where e.tenant_id = p_tenant_id and e.idempotency_key = v_idempotency;
      if not found then
        raise;
      end if;
      if (v_row.location_id, v_row.amount, v_row.category, v_row.description,
          v_row.paid_by, v_row.recorded_by)
        is distinct from (v_location_id, v_amount, v_category, v_description, v_paid_by, v_me)
      then
        return jsonb_build_object('ok', false, 'reason', 'key_reused');
      end if;
      return jsonb_build_object(
        'ok', true, 'repeat', true, 'expense_id', v_row.id, 'at', v_row.at,
        'business_date', v_row.business_date);
  end;

  return jsonb_build_object(
    'ok', true, 'repeat', false, 'expense_id', v_row.id, 'at', v_row.at,
    'business_date', v_row.business_date);
end;
$function$;

revoke all on function platform.record_cash_expense(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.record_cash_expense(uuid, jsonb) to authenticated;

-- 9. Cash paid out: void (MONEY) ----------------------------------------------------------------
create function platform.void_cash_expense(p_tenant_id uuid, p_expense_id uuid, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_me uuid := (select platform_private.app_uid());
  v_location_id uuid;
  v_now timestamptz;
  v_row platform.cash_expenses%rowtype;
begin
  if p_tenant_id is null or p_expense_id is null or char_length(p_reason) > 500 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_me is null
    or not platform_private.has_role(p_tenant_id, platform_private.cash_roles('void'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_reason is null or btrim(p_reason) = '' then
    return jsonb_build_object('ok', false, 'reason', 'reason_needed');
  end if;

  -- Where it is, read with no lock (an expense never changes its location).
  select e.location_id into v_location_id
  from platform.cash_expenses e
  where e.tenant_id = p_tenant_id and e.id = p_expense_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- The one lock: the location's row, where a close of it takes its turn.
  perform 1 from platform.locations l
  where l.tenant_id = p_tenant_id and l.id = v_location_id
  for no key update;
  v_now := clock_timestamp();

  -- Read again under it.
  select * into v_row
  from platform.cash_expenses e
  where e.tenant_id = p_tenant_id and e.id = p_expense_id;
  if v_row.voided_at is not null then
    return jsonb_build_object('ok', false, 'reason', 'already_voided');
  end if;
  if exists (
    select 1 from platform.cash_close_items i
    where i.tenant_id = p_tenant_id and i.expense_id = p_expense_id and i.live
  ) then
    return jsonb_build_object('ok', false, 'reason', 'expense_closed');
  end if;

  update platform.cash_expenses e
  set voided_at = v_now, voided_by = v_me, void_reason = p_reason
  where e.id = p_expense_id;

  return jsonb_build_object('ok', true, 'expense_id', p_expense_id, 'voided_at', v_now);
end;
$function$;

revoke all on function platform.void_cash_expense(uuid, uuid, text)
  from public, anon, authenticated, service_role;
grant execute on function platform.void_cash_expense(uuid, uuid, text) to authenticated;

-- 10. The currency lock knows about cash -------------------------------------------------------
-- As it stood (20261125000100), plus the last two lines.

create or replace function platform.currency_locked(p_tenant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select platform_private.is_member(p_tenant_id) and (
    exists (select 1 from platform.product_pricing where tenant_id = p_tenant_id)
    or exists (select 1 from platform.price_templates where tenant_id = p_tenant_id)
    or exists (select 1 from platform.pricing_settings where tenant_id = p_tenant_id)
    or exists (select 1 from platform.unit_financials where tenant_id = p_tenant_id)
    or exists (select 1 from platform.unit_renewal_costs where tenant_id = p_tenant_id)
    or exists (
      select 1 from platform.coupons
      where tenant_id = p_tenant_id and (kind = 'fixed' or min_spend is not null)
    )
    or exists (select 1 from platform.coupon_redemptions where tenant_id = p_tenant_id)
    or exists (select 1 from platform.orders where tenant_id = p_tenant_id)
    or exists (select 1 from platform.cash_expenses where tenant_id = p_tenant_id)
    or exists (select 1 from platform.cash_closes where tenant_id = p_tenant_id)
  );
$function$;

revoke all on function platform.currency_locked(uuid) from public, anon;
grant execute on function platform.currency_locked(uuid) to authenticated, service_role;

-- 11. End check ---------------------------------------------------------------------------------
do $check$
declare
  v record;
  v_oid oid;
  v_table text;
begin
  -- The tables: row security on, one policy, read-only for the API roles.
  foreach v_table in array array['cash_expenses', 'cash_closes', 'cash_close_items'] loop
    v_oid := ('platform.' || v_table)::regclass;
    if not (select c.relrowsecurity from pg_class c where c.oid = v_oid)
      or (select count(*) from pg_policy p where p.polrelid = v_oid) <> 1
    then
      raise exception '%: row security off, or not exactly one policy', v_table;
    end if;
    if (
      select array_agg(a.grantee::regrole::text || ' ' || a.privilege_type
        order by a.grantee::regrole::text, a.privilege_type)
      from pg_class c, aclexplode(c.relacl) a
      where c.oid = v_oid and a.grantee <> c.relowner
    ) is distinct from array['authenticated SELECT', 'service_role SELECT']
    then
      raise exception '%: grants are not SELECT for authenticated and service_role alone',
        v_table;
    end if;
    -- The guard on update and delete, and the truncate guard.
    if (select count(*) from pg_trigger t
        where t.tgrelid = v_oid and not t.tgisinternal
          and t.tgname in (v_table || '_guard', v_table || '_no_truncate')) <> 2
    then
      raise exception '%: a guard is missing', v_table;
    end if;
  end loop;

  -- No table has both a deleting and a refusing key to one parent
  -- (currency-keys.test.ts): both keys to tenants delete.
  if exists (
    select 1 from pg_constraint c
    where c.contype = 'f'
      and c.conrelid in ('platform.cash_expenses'::regclass, 'platform.cash_closes'::regclass,
        'platform.cash_close_items'::regclass)
    group by c.conrelid, c.confrelid
    having bool_or(c.confdeltype in ('c', 'n', 'd')) and bool_or(c.confdeltype in ('a', 'r'))
  ) then
    raise exception 'a cash table has a deleting and a refusing key to one parent';
  end if;

  -- The functions: definer or not, volatility, pinned settings, and
  -- executable by exactly who they should be (grantees besides the owner).
  for v in
    select * from (values
      ('platform_private.cash_roles(text)', array['search_path=""'], false, 'i',
        array['authenticated']),
      ('platform_private.cash_business_date(timestamp with time zone,text)',
        array['search_path=""'], false, 's', array[]::text[]),
      ('platform_private.cash_location(uuid,uuid)', array['search_path=""'], true, 's',
        array[]::text[]),
      ('platform_private.cash_moves(uuid,uuid,boolean,timestamp with time zone)',
        array['search_path=""'], true, 's', array[]::text[]),
      ('platform.record_cash_expense(uuid,jsonb)',
        array['lock_timeout=6s', 'search_path=""'], true, 'v', array['authenticated']),
      ('platform.void_cash_expense(uuid,uuid,text)',
        array['lock_timeout=6s', 'search_path=""'], true, 'v', array['authenticated']),
      ('platform_private.cash_expenses_guard()', array['search_path=""'], true, 'v',
        array[]::text[]),
      ('platform_private.cash_closes_guard()', array['search_path=""'], true, 'v',
        array[]::text[]),
      ('platform_private.cash_close_items_guard()', array['search_path=""'], true, 'v',
        array[]::text[]),
      ('platform.currency_locked(uuid)', array['search_path=""'], true, 's',
        array['authenticated', 'service_role'])
    ) as t(name, config, definer, volatility, grantees)
  loop
    v_oid := to_regprocedure(v.name);
    if v_oid is null or not exists (
      select from pg_proc p
      where p.oid = v_oid
        and p.prosecdef = v.definer
        and p.provolatile::text = v.volatility
        and (select array_agg(c order by c) from unnest(p.proconfig) c) = v.config
        and p.proacl is not null
        and coalesce((
          select array_agg(distinct a.grantee::regrole::text order by a.grantee::regrole::text)
          from aclexplode(p.proacl) a
          where a.grantee <> p.proowner), array[]::text[]) = v.grantees
    ) then
      raise exception '%: missing, not pinned, or executable by someone it should not be',
        v.name;
    end if;
  end loop;
end
$check$;
