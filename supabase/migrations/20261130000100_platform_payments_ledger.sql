-- Phase 3, stage 3: the payments ledger (docs/phase-3-plan.md §6.4, §8 row
-- 3; decisions 14 as changed by ⚑ 4, 18, 25, 27, 33 to 42; S6, M7).
--
-- Builds on 20261125000100_platform_order_core. No earlier migration is
-- touched and no existing function is re-created.
--
--  1. Columns elsewhere: tenants.deposit_vat_mode (no screen, no writer),
--     orders.payment_after_archive_at, and "only a booking or an addition
--     charge carries a deposit".
--  2. platform.payments and platform.payment_allocations: append-only for
--     every role, read like prices, written by nobody but the functions
--     below.
--  3. The sums: a charge's rate groups and what they have received
--     (charge_parts), how an amount is spread over them (charge_split), a
--     payment's VAT (payment_vat), what is open on each charge
--     (order_charge_money), what each payment has left (payment_money), the
--     balance (order_balance).
--  4. platform_private.apply_order_credit(): credit on an order is applied
--     to its open charges, oldest due first, without staff action (⚑ 4). It
--     runs at the end of every ledger function and from two statement
--     triggers on platform.order_charges.
--  5. The cores: record_payment, record_refund, record_chargeback,
--     record_reversal, write_off_credit, record_deposit.
--  6. The entry points in platform: the staff wrappers (role, setting,
--     overpayment) and the server's way to the cores.
--  7. The read: platform.order_money().
--
-- Who is calling: everything here reads the caller through
-- platform_private.app_uid() and app_role() (decision 43).
--
-- Lock order (plan §4.2, §4.3; root CLAUDE.md). Every function here takes
-- one lock that can wait: the order's row, `for no key update` (class 3.1).
-- Then it writes payments and allocations (class 3.9). No advisory lock, no
-- other row. apply_order_credit() takes the same row: every caller holds it
-- already, so it waits for nothing; a writer of platform.order_charges that
-- did not take it first (none does) would wait here, under the 6-second
-- lock timeout, holding only a key-share lock on the order's row, which a
-- `for no key update` does not wait for: it can time out, never deadlock.
--
-- The sums are done in SQL, not in @mango/core before the transaction,
-- because credit is applied inside the database (a void, a restore or a new
-- charge fires it with no app code in between). The caller sends an amount,
-- never a split or a VAT figure. packages/core/src/payment-vat.ts is the
-- same arithmetic, and apps/platform/tests/db/payments-parity.test.ts holds
-- the two equal.

-- 1. Columns elsewhere ---------------------------------------------------------------------------

-- VAT on deposits (decision 42): 'on_receipt' (a deposit_in gets a tax
-- invoice, a deposit_out a credit note) or 'none'. Default 'none', pending
-- Korn's answer to K3. Not shown to shops: no screen and no function
-- writes it, and no signed-in person can (platform.tenants gives members
-- no update of it). A member can read it with the rest of the shop's row.
alter table platform.tenants
  add column deposit_vat_mode text not null default 'none'
    constraint tenants_deposit_vat_mode_check check (deposit_vat_mode in ('none', 'on_receipt'));

-- An archived order that a provider payment arrived for is unarchived and
-- flagged (decision 33): when that happened.
alter table platform.orders
  add column payment_after_archive_at timestamptz;

-- A deposit is required once per rental, never per month period (decision
-- 37): only the charge that books a rental can carry one.
alter table platform.order_charges
  add constraint order_charges_deposit_kind_check
  check (deposit = 0 or kind in ('booking', 'addition'));

-- 2. The ledger ----------------------------------------------------------------------------------

create table platform.payments (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references platform.tenants (id) on delete cascade,
  order_id uuid not null,
  -- credit_applied is not money: a credit charge set against an open charge
  -- (two allocations that add up to 0). It is in no sum.
  kind text not null
    constraint payments_kind_check
    check (kind in (
      'payment', 'refund', 'withholding', 'reversal', 'chargeback', 'credit_write_off',
      'credit_applied',
      'deposit_in', 'deposit_out', 'deposit_hold', 'deposit_release', 'deposit_capture')),
  -- card and promptpay are accepted now and written from Phase 7 (decision 41).
  method text
    constraint payments_method_check
    check (method in ('cash', 'transfer', 'card', 'promptpay', 'deposit', 'other')),
  -- Minor units.
  amount bigint not null
    constraint payments_amount_check check (amount > 0),
  -- The shop's currency. No cascade (S8).
  currency text not null,
  -- A refund: the payment it refunds (decision 34). A credit_write_off of
  -- money: the payment whose unplaced money it writes off.
  refunds_payment_id uuid,
  -- A reversal: the refund, deposit return or chargeback it undoes. A
  -- chargeback: the payment it takes back. A credit_applied that undoes
  -- another (one of its two charges was voided): that one. Unique.
  reverses_payment_id uuid,
  -- A deposit_capture, deposit_release or deposit_out: the deposit_in or
  -- deposit_hold it draws on (decision 36).
  deposit_source_id uuid,
  -- A payment with method deposit: its deposit_capture row.
  capture_id uuid,
  provider text
    constraint payments_provider_check check (length(provider) between 1 and 60),
  provider_ref text
    constraint payments_provider_ref_check check (length(provider_ref) between 1 and 200),
  source text not null
    constraint payments_source_check check (source in ('staff', 'provider', 'system')),
  -- Who recorded it: a plain id. Set for staff entry, empty otherwise.
  recorded_by uuid,
  -- Passed in by the caller. For a provider row, the provider's time of
  -- payment: it dates the tax invoice.
  received_at timestamptz not null,
  idempotency_key uuid,
  receipt_ref text
    constraint payments_receipt_ref_check check (length(receipt_ref) between 1 and 200),
  note text
    constraint payments_note_check check (length(note) between 1 and 2000),
  -- Per rate group: rate, gross, net, VAT, worked out once on this row's
  -- total when it is written (decision 27), and never again.
  rate_groups jsonb
    constraint payments_rate_groups_check check (jsonb_typeof(rate_groups) = 'array'),
  created_at timestamptz not null default now(),
  constraint payments_tenant_id_id_key unique (tenant_id, id),
  -- For the keys below and of allocations: a row points at rows of its own
  -- order only.
  constraint payments_tenant_id_order_id_id_key unique (tenant_id, order_id, id),
  constraint payments_order_fkey
    foreign key (tenant_id, order_id) references platform.orders (tenant_id, id),
  constraint payments_currency_fkey
    foreign key (tenant_id, currency) references platform.tenants (id, currency),
  constraint payments_refunds_fkey
    foreign key (tenant_id, order_id, refunds_payment_id)
    references platform.payments (tenant_id, order_id, id),
  constraint payments_reverses_fkey
    foreign key (tenant_id, order_id, reverses_payment_id)
    references platform.payments (tenant_id, order_id, id),
  constraint payments_deposit_source_fkey
    foreign key (tenant_id, order_id, deposit_source_id)
    references platform.payments (tenant_id, order_id, id),
  constraint payments_capture_fkey
    foreign key (tenant_id, order_id, capture_id)
    references platform.payments (tenant_id, order_id, id),
  constraint payments_provider_pair_check check ((provider is null) = (provider_ref is null)),
  constraint payments_recorded_by_check check ((source = 'staff') = (recorded_by is not null)),
  constraint payments_method_kind_check check (
    case
      when kind in ('payment', 'refund', 'deposit_in', 'deposit_out', 'deposit_hold')
        then method is not null
      when kind = 'credit_applied' then method is null
      else true
    end),
  constraint payments_deposit_method_check check (
    (method = 'deposit') = (kind = 'payment' and capture_id is not null)),
  constraint payments_refunds_kind_check check (
    case
      when kind = 'refund' then refunds_payment_id is not null
      when kind = 'credit_write_off' then true
      else refunds_payment_id is null
    end),
  constraint payments_reverses_kind_check check (
    case
      when kind in ('reversal', 'chargeback') then reverses_payment_id is not null
      when kind = 'credit_applied' then true
      else reverses_payment_id is null
    end),
  constraint payments_deposit_source_kind_check check (
    (kind in ('deposit_out', 'deposit_release', 'deposit_capture'))
      = (deposit_source_id is not null)),
  constraint payments_capture_kind_check check (capture_id is null or kind = 'payment')
);

create index payments_order_idx on platform.payments (tenant_id, order_id);
create unique index payments_idempotency_key
  on platform.payments (tenant_id, idempotency_key) where idempotency_key is not null;
-- A webhook, the page's return call and the reconciliation job can each try
-- to record one provider row: there is one (decision 39). Per shop: two
-- shops with accounts of their own at one provider may each see the same
-- reference, and each records its row.
create unique index payments_provider_key
  on platform.payments (tenant_id, provider, provider_ref, kind) where provider is not null;
-- One reversal of a row; one chargeback of a payment.
create unique index payments_reverses_key
  on platform.payments (reverses_payment_id) where reverses_payment_id is not null;
create index payments_refunds_idx
  on platform.payments (refunds_payment_id) where refunds_payment_id is not null;
create index payments_deposit_source_idx
  on platform.payments (deposit_source_id) where deposit_source_id is not null;
create unique index payments_capture_key
  on platform.payments (capture_id) where capture_id is not null;

create table platform.payment_allocations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null references platform.tenants (id) on delete cascade,
  order_id uuid not null,
  payment_id uuid not null,
  charge_id uuid not null,
  -- Above 0: the charge received it. Below 0: it gave it back (a refund, a
  -- chargeback, a void), or, on a credit charge, the credit was used.
  amount bigint not null
    constraint payment_allocations_amount_check check (amount <> 0),
  -- Why the row was written. 'credit': unplaced money applied to the charge
  -- after the payment was received ("Paid from credit").
  reason text not null
    constraint payment_allocations_reason_check
    check (reason in (
      'receipt', 'credit', 'void', 'refund', 'chargeback', 'write_off', 'transfer')),
  -- Per rate group: the gross this charge received (or gave back).
  rate_groups jsonb not null
    constraint payment_allocations_rate_groups_check check (jsonb_typeof(rate_groups) = 'array'),
  created_at timestamptz not null default now(),
  -- A row joins a payment and a charge of ONE order: credit is never
  -- applied across orders, whoever writes the row.
  constraint payment_allocations_payment_fkey
    foreign key (tenant_id, order_id, payment_id)
    references platform.payments (tenant_id, order_id, id),
  constraint payment_allocations_charge_fkey
    foreign key (tenant_id, order_id, charge_id)
    references platform.order_charges (tenant_id, order_id, id)
);

create index payment_allocations_order_idx on platform.payment_allocations (tenant_id, order_id);
create index payment_allocations_charge_idx on platform.payment_allocations (charge_id);
create index payment_allocations_payment_idx on platform.payment_allocations (payment_id);

-- Append-only, for every role: the service role and the tables' owner too
-- (they bypass RLS, not triggers). The one way a row goes is with its whole
-- shop: by then the shop's row is already gone.
create function platform_private.ledger_append_only()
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
  end if;
  raise exception 'append_only' using errcode = '42501',
    detail = format('platform.%I is append-only', tg_table_name);
end;
$function$;

revoke all on function platform_private.ledger_append_only() from public, anon, authenticated;

create function platform_private.ledger_no_truncate()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  raise exception 'append_only' using errcode = '42501',
    detail = format('platform.%I is append-only', tg_table_name);
end;
$function$;

revoke all on function platform_private.ledger_no_truncate() from public, anon, authenticated;

create trigger payments_append_only
before update or delete on platform.payments
for each row execute function platform_private.ledger_append_only();
create trigger payments_no_truncate
before truncate on platform.payments
for each statement execute function platform_private.ledger_no_truncate();
create trigger payment_allocations_append_only
before update or delete on platform.payment_allocations
for each row execute function platform_private.ledger_append_only();
create trigger payment_allocations_no_truncate
before truncate on platform.payment_allocations
for each statement execute function platform_private.ledger_no_truncate();

-- Every ledger row is recorded with who wrote it.
create trigger payments_audit
after insert on platform.payments
for each row execute function platform_private.audit_row();

alter table platform.payments enable row level security;
alter table platform.payment_allocations enable row level security;

-- Read like prices (plan §3.9), by owners, managers and staff. Written by
-- nobody directly, the service role included: only the functions below
-- (security definer) insert, and nothing updates or deletes. The schema's
-- default grants hand the service role every privilege on a new table, so
-- they are taken back first.
revoke all on platform.payments, platform.payment_allocations
  from public, anon, authenticated, service_role;
grant select on platform.payments to authenticated, service_role;
grant select on platform.payment_allocations to authenticated, service_role;

create policy "Owners, managers and staff read payments"
on platform.payments for select to authenticated
using (
  tenant_id = any (
    (select platform_private.my_tenant_ids(platform_private.pricing_roles('read')))::uuid[]
  )
);

create policy "Owners, managers and staff read payment allocations"
on platform.payment_allocations for select to authenticated
using (
  tenant_id = any (
    (select platform_private.my_tenant_ids(platform_private.pricing_roles('read')))::uuid[]
  )
);

-- 3. The sums ------------------------------------------------------------------------------------

-- A charge's rate groups, in the charge's own order, with what is not
-- taxable last (rate_bp null: the total less the groups), and what each has
-- received so far from its allocations.
create function platform_private.charge_parts(p_charge_id uuid)
returns table (pos integer, rate_bp integer, gross bigint, placed bigint)
language sql
stable
security definer
set search_path = ''
as $function$
  with c as (
    select o.total, o.rate_groups from platform.order_charges o where o.id = p_charge_id
  ),
  g as (
    select min(e.ord)::integer as pos, (e.value ->> 'rate_bp')::integer as rate_bp,
      sum((e.value ->> 'gross')::bigint)::bigint as gross
    from c, jsonb_array_elements(c.rate_groups) with ordinality e(value, ord)
    group by (e.value ->> 'rate_bp')::integer
  ),
  parts as (
    select g.pos, g.rate_bp, g.gross from g
    union all
    select 2147483647, null::integer, (c.total - coalesce((select sum(g.gross) from g), 0))::bigint
    from c
  ),
  merged as (
    select min(p.pos) as pos, p.rate_bp, sum(p.gross)::bigint as gross
    from parts p
    group by p.rate_bp
  ),
  received as (
    select (e.value ->> 'rate_bp')::integer as rate_bp,
      sum((e.value ->> 'gross')::bigint)::bigint as placed
    from platform.payment_allocations a, jsonb_array_elements(a.rate_groups) e(value)
    where a.charge_id = p_charge_id
    group by (e.value ->> 'rate_bp')::integer
  )
  select m.pos, m.rate_bp, m.gross, coalesce(r.placed, 0)::bigint
  from merged m
  left join received r on r.rate_bp is not distinct from m.rate_bp
  where m.gross <> 0 or coalesce(r.placed, 0) <> 0
  order by m.pos;
$function$;

revoke all on function platform_private.charge_parts(uuid) from public, anon, authenticated;

-- The rate groups of an allocation of p_amount on a charge. Towards the
-- charge's total (a payment on a charge; credit used on a credit charge):
-- in proportion to what each group still has open. Away from it (a refund,
-- a chargeback, a void): in proportion to what each group holds. Whole
-- minor units that add up to the amount: each share rounded down, the units
-- left over to the largest remainders, earlier groups first on a tie. An
-- amount equal to everything open takes each group's rest exactly, so a
-- settled charge's allocations add up to its total group by group.
-- packages/core/src/payment-vat.ts splitOverGroups() is its copy.
create function platform_private.charge_split(p_charge_id uuid, p_amount bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_total bigint;
  v_open bigint;
  v_sign integer := sign(p_amount);
  v_side integer;
  v_fill boolean;
  v_abs numeric := abs(p_amount);
  v_weight numeric;
  v_out jsonb;
begin
  select c.total into v_total from platform.order_charges c where c.id = p_charge_id;
  if not found or p_amount is null or p_amount = 0 or v_total = 0 then
    raise exception 'invalid_allocation' using errcode = '22023';
  end if;
  select coalesce(sum(p.gross - p.placed), 0) into v_open
  from platform_private.charge_parts(p_charge_id) p;
  if p_amount = v_open then
    select coalesce(jsonb_agg(
      jsonb_build_object('rate_bp', p.rate_bp, 'gross', (p.gross - p.placed)::text)
      order by p.pos), '[]'::jsonb)
    into v_out
    from platform_private.charge_parts(p_charge_id) p
    where p.gross - p.placed <> 0;
    return v_out;
  end if;

  v_side := sign(v_total);
  v_fill := v_sign = v_side;
  select sum(greatest(
    case when v_fill then v_side * (p.gross - p.placed) else v_side * p.placed end, 0))
  into v_weight
  from platform_private.charge_parts(p_charge_id) p;
  if v_weight is null or v_weight = 0 or v_abs > v_weight then
    raise exception 'allocation_exceeds_charge' using errcode = '22023';
  end if;

  with w as (
    select p.pos, p.rate_bp,
      greatest(
        case when v_fill then v_side * (p.gross - p.placed) else v_side * p.placed end,
        0)::numeric as weight
    from platform_private.charge_parts(p_charge_id) p
  ),
  b as (
    select w.pos, w.rate_bp, div(v_abs * w.weight, v_weight) as share,
      mod(v_abs * w.weight, v_weight) as remainder
    from w
  ),
  r as (
    select b.pos, b.rate_bp, b.share,
      row_number() over (order by b.remainder desc, b.pos) as rank,
      v_abs - sum(b.share) over () as left_over
    from b
  ),
  s as (
    select r.pos, r.rate_bp,
      ((r.share + case when r.rank <= r.left_over then 1 else 0 end) * v_sign)::bigint as gross
    from r
  )
  select coalesce(jsonb_agg(
    jsonb_build_object('rate_bp', s.rate_bp, 'gross', s.gross::text) order by s.pos),
    '[]'::jsonb)
  into v_out
  from s
  where s.gross <> 0;
  return v_out;
end;
$function$;

revoke all on function platform_private.charge_split(uuid, bigint) from public, anon, authenticated;

-- A payment's VAT (decision 27): the gross it put into each rate, added up
-- over p_parts ([{ rate_bp, gross }, ...]), then VAT once per rate, half up
-- to the smallest unit: VAT = gross × rate ÷ (10000 + rate). A payment is a
-- gross amount, so this is the formula for both tax styles. A negative
-- gross is rounded on its size. Rates in order, "not taxable" (null) last.
-- packages/core/src/payment-vat.ts paymentVat() is its copy.
create function platform_private.payment_vat(p_parts jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $function$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'rate_bp', v.rate_bp, 'gross', v.gross::text, 'net', (v.gross - v.vat)::text,
      'vat', v.vat::text)
    order by v.rate_bp nulls last), '[]'::jsonb)
  from (
    select s.rate_bp, s.gross,
      case
        when s.rate_bp is null or s.rate_bp = 0 then 0::bigint
        else (sign(s.gross::numeric) * div(
          2 * abs(s.gross)::numeric * s.rate_bp + (10000 + s.rate_bp),
          (2 * (10000 + s.rate_bp))::numeric))::bigint
      end as vat
    from (
      select (e.value ->> 'rate_bp')::integer as rate_bp,
        sum((e.value ->> 'gross')::bigint)::bigint as gross
      from jsonb_array_elements(coalesce(p_parts, '[]'::jsonb)) e(value)
      group by (e.value ->> 'rate_bp')::integer
    ) s
    where s.gross <> 0
  ) v;
$function$;

revoke all on function platform_private.payment_vat(jsonb) from public, anon, authenticated;

-- Rate groups with every gross turned round: what a row gave back.
create function platform_private.negate_groups(p_groups jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $function$
  select coalesce(jsonb_agg(
    jsonb_build_object('rate_bp', e.value -> 'rate_bp',
      'gross', (-((e.value ->> 'gross')::bigint))::text)
    order by e.ord), '[]'::jsonb)
  from jsonb_array_elements(coalesce(p_groups, '[]'::jsonb)) with ordinality e(value, ord);
$function$;

revoke all on function platform_private.negate_groups(jsonb) from public, anon, authenticated;

-- The rate of the shop's default tax profile, or null: the rate of money
-- received before its charge exists (a provider payment larger than what
-- was open) and of a deposit taxed on receipt. For Korn (K11).
create function platform_private.default_tax_rate(p_tenant_id uuid)
returns integer
language sql
stable
security definer
set search_path = ''
as $function$
  select p.rate_bp
  from platform.pricing_settings s
  join platform.tax_profiles p on p.tenant_id = s.tenant_id and p.id = s.default_tax_profile_id
  where s.tenant_id = p_tenant_id;
$function$;

revoke all on function platform_private.default_tax_rate(uuid) from public, anon, authenticated;

-- Whether a deposit row needs a tax invoice (a deposit_in) or a credit note
-- (a deposit_out): the one place that is decided (decision 42). Every
-- writer and Phase 6 ask it.
create function platform_private.deposit_needs_tax_invoice(p_tenant_id uuid, p_kind text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select p_kind in ('deposit_in', 'deposit_out') and coalesce((
    select t.deposit_vat_mode = 'on_receipt' from platform.tenants t where t.id = p_tenant_id
  ), false);
$function$;

revoke all on function platform_private.deposit_needs_tax_invoice(uuid, text)
  from public, anon, authenticated;

-- Each charge of an order with what its allocations come to. open is the
-- total less the allocations: above 0 on a charge still owed, below 0 on a
-- credit charge not used up, 0 when settled. due is due_at, or when the
-- charge was made. kind_rank is the tie-break of "oldest due first".
create function platform_private.order_charge_money(p_tenant_id uuid, p_order_id uuid)
returns table (
  charge_id uuid, kind text, status text, total bigint, allocated bigint, open bigint,
  due timestamptz, created_at timestamptz, kind_rank integer
)
language sql
stable
security definer
set search_path = ''
as $function$
  select c.id, c.kind, c.status, c.total, coalesce(a.allocated, 0)::bigint,
    (c.total - coalesce(a.allocated, 0))::bigint, coalesce(c.due_at, c.created_at),
    c.created_at,
    case c.kind
      when 'booking' then 1 when 'period' then 2 when 'extension' then 3
      when 'addition' then 4 else 5
    end
  from platform.order_charges c
  left join lateral (
    select sum(x.amount) as allocated
    from platform.payment_allocations x
    where x.charge_id = c.id
  ) a on true
  where c.tenant_id = p_tenant_id and c.order_id = p_order_id;
$function$;

revoke all on function platform_private.order_charge_money(uuid, uuid)
  from public, anon, authenticated;

-- The order's open charges in the order they are paid: oldest due first
-- (due_at, or when the charge was made), then created_at, then the kind
-- (booking, period, extension, addition, the rest), then id. Due or not
-- yet due. **The one place this order is written**: a new payment's
-- placement (record_payment) and credit (apply_order_credit) both read it,
-- by pos.
create function platform_private.open_charges(p_tenant_id uuid, p_order_id uuid)
returns table (pos bigint, charge_id uuid, open bigint)
language sql
stable
security definer
set search_path = ''
as $function$
  select row_number() over (order by m.due, m.created_at, m.kind_rank, m.charge_id),
    m.charge_id, m.open
  from platform_private.order_charge_money(p_tenant_id, p_order_id) m
  where m.status <> 'void' and m.total > 0 and m.open > 0;
$function$;

revoke all on function platform_private.open_charges(uuid, uuid) from public, anon, authenticated;

-- Each payment (and withholding) of an order with what has left it (out:
-- refunds and write-offs that name it and chargebacks on it, less the ones
-- reversed), what its money sits on (placed: its own allocations and those
-- of the rows that name it), and what is on no charge (free = amount − out
-- − placed): the order's unplaced money.
create function platform_private.payment_money(p_tenant_id uuid, p_order_id uuid)
returns table (
  payment_id uuid, kind text, amount bigint, out_amount bigint, placed bigint, free bigint,
  received_at timestamptz, created_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $function$
  select p.id, p.kind, p.amount, o.out_amount, a.placed,
    (p.amount - o.out_amount - a.placed)::bigint, p.received_at, p.created_at
  from platform.payments p
  cross join lateral (
    select coalesce(sum(x.amount), 0)::bigint as out_amount
    from platform.payments x
    where x.tenant_id = p.tenant_id and x.order_id = p.order_id
      and ((x.kind in ('refund', 'credit_write_off') and x.refunds_payment_id = p.id)
        or (x.kind = 'chargeback' and x.reverses_payment_id = p.id))
      and not exists (
        select 1 from platform.payments v
        where v.kind = 'reversal' and v.reverses_payment_id = x.id
      )
  ) o
  cross join lateral (
    select coalesce(sum(x.amount), 0)::bigint as placed
    from platform.payment_allocations x
    join platform.payments f on f.id = x.payment_id
    where x.tenant_id = p.tenant_id and x.order_id = p.order_id
      and (f.id = p.id
        or (f.kind in ('refund', 'credit_write_off') and f.refunds_payment_id = p.id)
        or (f.kind = 'chargeback' and f.reverses_payment_id = p.id))
  ) a
  where p.tenant_id = p_tenant_id and p.order_id = p_order_id
    and p.kind in ('payment', 'withholding');
$function$;

revoke all on function platform_private.payment_money(uuid, uuid) from public, anon, authenticated;

-- The rate groups a payment's unplaced money sits in: per rate, what its
-- tax invoice shows (rate_groups), less what has left it, less what its
-- charges now hold. [{ rate_bp, gross }], which add up to its free amount.
create function platform_private.payment_free_parts(p_payment_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  with p as (
    select y.id, y.tenant_id, y.order_id, y.amount, y.rate_groups
    from platform.payments y where y.id = p_payment_id
  ),
  invoice as (
    select (e.value ->> 'rate_bp')::integer as rate_bp, (e.value ->> 'gross')::bigint as gross
    from p, jsonb_array_elements(
      coalesce(p.rate_groups,
        jsonb_build_array(jsonb_build_object('rate_bp', null, 'gross', p.amount::text)))) e(value)
  ),
  gone as (
    select (e.value ->> 'rate_bp')::integer as rate_bp, -((e.value ->> 'gross')::bigint) as gross
    from p
    join platform.payments x on x.tenant_id = p.tenant_id and x.order_id = p.order_id
      and ((x.kind in ('refund', 'credit_write_off') and x.refunds_payment_id = p.id)
        or (x.kind = 'chargeback' and x.reverses_payment_id = p.id))
      and not exists (
        select 1 from platform.payments v
        where v.kind = 'reversal' and v.reverses_payment_id = x.id
      ),
    jsonb_array_elements(coalesce(x.rate_groups, '[]'::jsonb)) e(value)
  ),
  held as (
    select (e.value ->> 'rate_bp')::integer as rate_bp, -((e.value ->> 'gross')::bigint) as gross
    from p
    join platform.payment_allocations a on a.tenant_id = p.tenant_id and a.order_id = p.order_id
    join platform.payments f on f.id = a.payment_id
      and (f.id = p.id
        or (f.kind in ('refund', 'credit_write_off') and f.refunds_payment_id = p.id)
        or (f.kind = 'chargeback' and f.reverses_payment_id = p.id)),
    jsonb_array_elements(a.rate_groups) e(value)
  ),
  net as (
    select u.rate_bp, sum(u.gross)::bigint as gross
    from (select * from invoice union all select * from gone union all select * from held) u
    group by u.rate_bp
  )
  select coalesce(jsonb_agg(
    jsonb_build_object('rate_bp', n.rate_bp, 'gross', n.gross::text)
    order by n.rate_bp nulls last), '[]'::jsonb)
  from net n
  where n.gross <> 0;
$function$;

revoke all on function platform_private.payment_free_parts(uuid) from public, anon, authenticated;

-- p_amount of a payment's unplaced money, as rate groups: from the groups
-- where its invoice shows more than its charges now hold, largest first.
-- Anything beyond those (money taxed at one rate and since applied to a
-- charge at another: K12) is put on the largest group of the invoice.
create function platform_private.take_free_parts(p_payment_id uuid, p_amount bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_left bigint := p_amount;
  v_take bigint;
  v_part record;
  v_out jsonb := '[]'::jsonb;
  v_rate integer;
begin
  if p_amount is null or p_amount <= 0 then
    return v_out;
  end if;
  for v_part in
    select (e.value ->> 'rate_bp')::integer as rate_bp, (e.value ->> 'gross')::bigint as gross
    from jsonb_array_elements(platform_private.payment_free_parts(p_payment_id)) e(value)
    where (e.value ->> 'gross')::bigint > 0
    order by (e.value ->> 'gross')::bigint desc, (e.value ->> 'rate_bp')::integer nulls last
  loop
    exit when v_left = 0;
    v_take := least(v_left, v_part.gross);
    v_out := v_out || jsonb_build_object('rate_bp', v_part.rate_bp, 'gross', v_take::text);
    v_left := v_left - v_take;
  end loop;
  if v_left > 0 then
    select (e.value ->> 'rate_bp')::integer into v_rate
    from platform.payments p,
      jsonb_array_elements(coalesce(p.rate_groups, '[]'::jsonb)) e(value)
    where p.id = p_payment_id
    order by (e.value ->> 'gross')::bigint desc, (e.value ->> 'rate_bp')::integer nulls last
    limit 1;
    v_out := v_out || jsonb_build_object('rate_bp', v_rate, 'gross', v_left::text);
  end if;
  return v_out;
end;
$function$;

revoke all on function platform_private.take_free_parts(uuid, bigint)
  from public, anon, authenticated;

-- The balance (plan §6.4): the total of the charges that are not void, less
-- payments and withholdings, plus refunds, credit write-offs and
-- chargebacks, less the reversals of refunds and chargebacks. Whatever the
-- allocation. No deposit row of any kind is in it (decision 37), and no
-- credit_applied row (not money). Above 0: owed. Below 0: credit.
create function platform_private.order_balance(p_tenant_id uuid, p_order_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $function$
  select (
    coalesce((
      select sum(c.total) from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status <> 'void'
    ), 0)
    + coalesce((
      select sum(case
        when p.kind in ('payment', 'withholding') then -p.amount
        when p.kind in ('refund', 'credit_write_off', 'chargeback') then p.amount
        when p.kind = 'reversal' and exists (
          select 1 from platform.payments x
          where x.id = p.reverses_payment_id and x.kind in ('refund', 'chargeback')
        ) then -p.amount
        else 0
      end)
      from platform.payments p
      where p.tenant_id = p_tenant_id and p.order_id = p_order_id
    ), 0)
  )::bigint;
$function$;

revoke all on function platform_private.order_balance(uuid, uuid) from public, anon, authenticated;

-- 4. Credit, applied automatically (⚑ 4) ---------------------------------------------------------
-- Credit on an order is applied to its open charges, oldest due first,
-- without staff action. Credit is two things, both on one order only:
--   * unplaced money: the part of a payment that sits on no charge;
--   * a credit charge: a charge that is not void and has a negative total.
-- After this has run, the order has no credit left or no charge open.
--
--  1. A void charge gives back what it holds, in rows: a credit_applied row
--     that touches it is undone by another, and every other payment's money
--     on it is released with a negative allocation ('void'). So a void
--     charge's allocations add up to 0, and an un-voided charge starts
--     from 0.
--  2. Credit charges, oldest first, are set against open charges through a
--     credit_applied row with two allocations that add up to 0.
--  3. Unplaced money, oldest payment first, is allocated from the payment
--     it came from ('credit'). No new payment row, no VAT, no document.
-- Open charges are taken in the order of platform_private.open_charges():
-- by due time (due_at, or when the charge was made), then created_at, kind
-- (booking, period, extension, addition, the rest), id. Due or not yet due.
--
-- It takes the order's row first (see the header). Called by every ledger
-- core below and by the two statement triggers on platform.order_charges.
create function platform_private.apply_order_credit(p_tenant_id uuid, p_order_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_currency text;
  v_row record;
  v_sink record;
  v_credit record;
  v_money record;
  v_amount bigint;
  v_id uuid;
begin
  select o.currency into v_currency
  from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id
  for no key update;
  if not found then
    return;
  end if;
  -- Nothing to apply and nothing to release.
  if not exists (
    select 1 from platform.payments p
    where p.tenant_id = p_tenant_id and p.order_id = p_order_id
  ) and not exists (
    select 1 from platform.order_charges c
    where c.tenant_id = p_tenant_id and c.order_id = p_order_id
      and c.status <> 'void' and c.total < 0
  ) then
    return;
  end if;

  -- 1a. A credit_applied row with a void charge on either side is undone.
  for v_row in
    select p.id, p.amount
    from platform.payments p
    where p.tenant_id = p_tenant_id and p.order_id = p_order_id
      and p.kind = 'credit_applied' and p.reverses_payment_id is null
      and not exists (
        select 1 from platform.payments r where r.reverses_payment_id = p.id
      )
      and exists (
        select 1
        from platform.payment_allocations a
        join platform.order_charges c on c.id = a.charge_id
        where a.payment_id = p.id and c.status = 'void'
      )
    order by p.created_at, p.id
  loop
    insert into platform.payments (
      tenant_id, order_id, kind, amount, currency, reverses_payment_id, source, received_at
    )
    values (
      p_tenant_id, p_order_id, 'credit_applied', v_row.amount, v_currency, v_row.id, 'system',
      clock_timestamp()
    )
    returning id into v_id;
    insert into platform.payment_allocations (
      tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups
    )
    select p_tenant_id, p_order_id, v_id, a.charge_id, -a.amount, 'void',
      platform_private.negate_groups(a.rate_groups)
    from platform.payment_allocations a
    where a.payment_id = v_row.id;
  end loop;

  -- 1b. Whatever else a void charge holds goes back to the payment it came
  -- from (a refund's or a chargeback's rows count as their payment's).
  for v_row in
    select a.charge_id,
      case
        when f.kind in ('refund', 'credit_write_off') and f.refunds_payment_id is not null
          then f.refunds_payment_id
        when f.kind = 'chargeback' then f.reverses_payment_id
        else f.id
      end as owner_id,
      sum(a.amount)::bigint as net
    from platform.payment_allocations a
    join platform.order_charges c on c.id = a.charge_id and c.status = 'void'
    join platform.payments f on f.id = a.payment_id and f.kind <> 'credit_applied'
    where a.tenant_id = p_tenant_id and a.order_id = p_order_id
    group by 1, 2
    having sum(a.amount) <> 0
    order by 1, 2
  loop
    insert into platform.payment_allocations (
      tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups
    )
    select p_tenant_id, p_order_id, v_row.owner_id, v_row.charge_id, -v_row.net, 'void',
      coalesce((
        select jsonb_agg(
          jsonb_build_object('rate_bp', g.rate_bp, 'gross', (-g.gross)::text)
          order by g.rate_bp nulls last)
        from (
          select (e.value ->> 'rate_bp')::integer as rate_bp,
            sum((e.value ->> 'gross')::bigint)::bigint as gross
          from platform.payment_allocations x
          join platform.payments f on f.id = x.payment_id and f.kind <> 'credit_applied'
            and case
              when f.kind in ('refund', 'credit_write_off') and f.refunds_payment_id is not null
                then f.refunds_payment_id
              when f.kind = 'chargeback' then f.reverses_payment_id
              else f.id
            end = v_row.owner_id,
          jsonb_array_elements(x.rate_groups) e(value)
          where x.charge_id = v_row.charge_id
          group by (e.value ->> 'rate_bp')::integer
          having sum((e.value ->> 'gross')::bigint) <> 0
        ) g
      ), '[]'::jsonb);
  end loop;

  -- 2 and 3. Credit against open charges, oldest due first.
  loop
    select c.charge_id, c.open into v_sink
    from platform_private.open_charges(p_tenant_id, p_order_id) c
    order by c.pos
    limit 1;
    exit when not found;

    -- A credit charge first, oldest first.
    select m.charge_id, -m.open as credit into v_credit
    from platform_private.order_charge_money(p_tenant_id, p_order_id) m
    where m.status <> 'void' and m.total < 0 and m.open < 0
    order by m.created_at, m.charge_id
    limit 1;
    if found then
      v_amount := least(v_credit.credit, v_sink.open);
      insert into platform.payments (
        tenant_id, order_id, kind, amount, currency, source, received_at
      )
      values (
        p_tenant_id, p_order_id, 'credit_applied', v_amount, v_currency, 'system',
        clock_timestamp()
      )
      returning id into v_id;
      insert into platform.payment_allocations (
        tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups
      )
      values (
        p_tenant_id, p_order_id, v_id, v_credit.charge_id, -v_amount, 'transfer',
        platform_private.charge_split(v_credit.charge_id, -v_amount)
      );
      insert into platform.payment_allocations (
        tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups
      )
      values (
        p_tenant_id, p_order_id, v_id, v_sink.charge_id, v_amount, 'transfer',
        platform_private.charge_split(v_sink.charge_id, v_amount)
      );
      continue;
    end if;

    -- Then unplaced money, oldest payment first.
    select m.payment_id, m.free into v_money
    from platform_private.payment_money(p_tenant_id, p_order_id) m
    where m.free > 0
    order by m.received_at, m.created_at, m.payment_id
    limit 1;
    exit when not found;
    v_amount := least(v_money.free, v_sink.open);
    insert into platform.payment_allocations (
      tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups
    )
    values (
      p_tenant_id, p_order_id, v_money.payment_id, v_sink.charge_id, v_amount, 'credit',
      platform_private.charge_split(v_sink.charge_id, v_amount)
    );
  end loop;
end;
$function$;

revoke all on function platform_private.apply_order_credit(uuid, uuid)
  from public, anon, authenticated;
alter function platform_private.apply_order_credit(uuid, uuid) set lock_timeout = '6s';

-- The two statement triggers: a charge added, and a charge voided or
-- un-voided. One call per order the statement touched, in order id order
-- (the order rows' own lock order), however many of its charges changed.
-- Each order is applied alone: nothing here can move money between two.
create function platform_private.order_charges_apply_credit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_order record;
begin
  if tg_op = 'INSERT' then
    for v_order in
      select distinct n.tenant_id, n.order_id from new_rows n order by n.order_id
    loop
      perform platform_private.apply_order_credit(v_order.tenant_id, v_order.order_id);
    end loop;
  else
    for v_order in
      select distinct n.tenant_id, n.order_id
      from new_rows n
      join old_rows o on o.id = n.id
      where o.status is distinct from n.status
      order by n.order_id
    loop
      perform platform_private.apply_order_credit(v_order.tenant_id, v_order.order_id);
    end loop;
  end if;
  return null;
end;
$function$;

revoke all on function platform_private.order_charges_apply_credit()
  from public, anon, authenticated;

create trigger order_charges_credit_after_insert
after insert on platform.order_charges
referencing new table as new_rows
for each statement execute function platform_private.order_charges_apply_credit();

create trigger order_charges_credit_after_update
after update on platform.order_charges
referencing old table as old_rows new table as new_rows
for each statement execute function platform_private.order_charges_apply_credit();

-- An archived order that a provider's or the system's row arrives for is
-- unarchived and flagged (decision 33; §6.4: neither credit nor an open
-- chargeback may stay archived). Called under the order's row.
create function platform_private.unarchive_for_ledger(p_order_id uuid)
returns void
language sql
security definer
set search_path = ''
as $function$
  update platform.orders o
  set status = 'booked', archived_at = null, payment_after_archive_at = clock_timestamp()
  where o.id = p_order_id and o.status = 'archived';
$function$;

revoke all on function platform_private.unarchive_for_ledger(uuid)
  from public, anon, authenticated;

-- 5. The cores -----------------------------------------------------------------------------------
-- Each records a row and its allocations for the server or for a staff
-- wrapper (decision 40). p_staff says which: a staff call is checked for
-- overpayment (decision 33) and stamped with who made it; a provider or
-- system call never is. No core checks a role or a setting: that is the
-- entry point's (section 6).
--
-- Every core: the order's row first; a repeat answered with the first row
-- (the idempotency key, S6; the provider's reference, decision 39), after
-- the row lock, so a second call waits there and then finds the first.
-- Answers are returned, never raised, except for a request that could not
-- have come from our own code (invalid_request, 22023).

-- What a ledger call answers.
create function platform_private.ledger_answer(
  p_tenant_id uuid,
  p_payment_id uuid,
  p_repeat boolean
)
returns jsonb
language sql
stable
security definer
set search_path = ''
as $function$
  select jsonb_build_object(
    'ok', true,
    'payment_id', p.id,
    'order_id', p.order_id,
    'kind', p.kind,
    'amount', p.amount,
    'placed', coalesce((
      select sum(a.amount) from platform.payment_allocations a where a.payment_id = p.id
    ), 0),
    'balance', platform_private.order_balance(p.tenant_id, p.order_id)
  ) || case when p_repeat then jsonb_build_object('repeat', true) else '{}'::jsonb end
  from platform.payments p
  where p.id = p_payment_id and p.tenant_id = p_tenant_id;
$function$;

revoke all on function platform_private.ledger_answer(uuid, uuid, boolean)
  from public, anon, authenticated;

-- The fields every ledger request shares, checked and read once.
--   { "order_id", "amount", "method", "received_at", "source", "provider",
--     "provider_ref", "idempotency_key", "receipt_ref", "note" }
-- plus p_extra, the keys of the one function. Raises invalid_request.
create function platform_private.ledger_request(p_request jsonb, p_extra text[])
returns void
language plpgsql
immutable
set search_path = ''
as $function$
declare
  v_key text;
begin
  if p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in (
      'order_id', 'amount', 'method', 'received_at', 'source', 'provider', 'provider_ref',
      'idempotency_key', 'receipt_ref', 'note'
    ) and v_key <> all (p_extra) then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  for v_key in select unnest(array['method', 'source', 'provider', 'provider_ref',
    'receipt_ref', 'note'])
  loop
    if p_request ? v_key and jsonb_typeof(p_request -> v_key) not in ('string', 'null') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if (p_request ->> 'method') is not null
      and (p_request ->> 'method') not in ('cash', 'transfer', 'card', 'promptpay', 'other')
    or (p_request ->> 'source') is not null
      and (p_request ->> 'source') not in ('staff', 'provider', 'system')
    or ((p_request ->> 'provider') is null) <> ((p_request ->> 'provider_ref') is null)
    or length(p_request ->> 'provider') not between 1 and 60
    or length(p_request ->> 'provider_ref') not between 1 and 200
    or length(p_request ->> 'receipt_ref') not between 1 and 200
    or length(p_request ->> 'note') not between 1 and 2000
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
end;
$function$;

revoke all on function platform_private.ledger_request(jsonb, text[])
  from public, anon, authenticated;

-- The row a repeat of this call already wrote, if any: by its idempotency
-- key, or by the provider's reference and kind. Null for a first call.
-- 'key_reused' is raised for a key that belongs to another kind of row or
-- another order.
create function platform_private.ledger_repeat(
  p_tenant_id uuid,
  p_order_id uuid,
  p_kinds text[],
  p_request jsonb
)
returns uuid
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_key uuid := platform_private.json_uuid(p_request, 'idempotency_key', 'invalid_request');
  v_row record;
begin
  if v_key is not null then
    select p.id, p.order_id, p.kind into v_row
    from platform.payments p
    where p.tenant_id = p_tenant_id and p.idempotency_key = v_key;
    if found then
      if v_row.order_id <> p_order_id or v_row.kind <> all (p_kinds) then
        raise exception 'key_reused' using errcode = '22023';
      end if;
      return v_row.id;
    end if;
  end if;
  if (p_request ->> 'provider') is not null then
    select p.id into v_row
    from platform.payments p
    where p.provider = p_request ->> 'provider'
      and p.provider_ref = p_request ->> 'provider_ref'
      and p.kind = p_kinds[1]
      and p.tenant_id = p_tenant_id;
    if found then
      return v_row.id;
    end if;
  end if;
  return null;
end;
$function$;

revoke all on function platform_private.ledger_repeat(uuid, uuid, text[], jsonb)
  from public, anon, authenticated;

-- record_payment(): money received (or a withholding certificate), placed
-- on the order's open charges, oldest due first. What no open charge needs
-- stays unplaced on the payment: the customer's credit.
--
-- p_payment: the shared fields, plus "kind": "payment" | "withholding".
-- p_capture_id: for a kept deposit (record_deposit()), its deposit_capture.
--
-- Answers { ok, payment_id, order_id, kind, amount, placed, balance } (with
-- repeat for a repeat) or { ok: false, reason }:
--   not_found; try_again;
--   overpayment      a staff call for more than is open on the order, with
--                    "open" (staff give change in cash);
--   order_archived   a staff call on an archived order.
-- A provider or system payment is always recorded: an archived order is
-- unarchived and flagged; a canceled one keeps its status and has credit.
create function platform_private.record_payment(
  p_tenant_id uuid,
  p_payment jsonb,
  p_staff boolean,
  p_capture_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_order_id uuid;
  v_kind text;
  v_amount bigint;
  v_method text;
  v_received timestamptz;
  v_source text;
  v_status text;
  v_currency text;
  v_repeat uuid;
  v_balance bigint;
  v_left bigint;
  v_take bigint;
  v_groups jsonb;
  v_parts jsonb := '[]'::jsonb;
  v_plan jsonb := '[]'::jsonb;
  v_charge record;
  v_id uuid;
begin
  perform platform_private.ledger_request(p_payment, array['kind']);
  v_order_id := platform_private.json_uuid(p_payment, 'order_id', 'invalid_request');
  v_kind := coalesce(p_payment ->> 'kind', 'payment');
  v_amount := platform_private.json_whole(p_payment, 'amount', 'invalid_request');
  v_method := case when p_capture_id is not null then 'deposit' else p_payment ->> 'method' end;
  v_received := platform_private.json_time(p_payment, 'received_at', 'invalid_request');
  v_source := case when p_staff then 'staff' else p_payment ->> 'source' end;
  if v_order_id is null or v_amount is null or v_amount < 1
    or v_kind not in ('payment', 'withholding')
    or (v_kind = 'payment' and v_method is null)
    or v_source is null or (not p_staff and v_source = 'staff')
    -- A provider's or the system's row is dated by its caller, never now.
    or (v_received is null and not p_staff)
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_received := coalesce(v_received, clock_timestamp());

  select o.status, o.currency into v_status, v_currency
  from platform.orders o
  where o.id = v_order_id and o.tenant_id = p_tenant_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  v_repeat := platform_private.ledger_repeat(p_tenant_id, v_order_id, array[v_kind], p_payment);
  if v_repeat is not null then
    return platform_private.ledger_answer(p_tenant_id, v_repeat, true);
  end if;

  if v_status = 'archived' then
    if p_staff then
      return jsonb_build_object('ok', false, 'reason', 'order_archived');
    end if;
    perform platform_private.unarchive_for_ledger(v_order_id);
  end if;

  -- Credit the order already has goes first; then this payment.
  perform platform_private.apply_order_credit(p_tenant_id, v_order_id);

  if p_staff then
    v_balance := platform_private.order_balance(p_tenant_id, v_order_id);
    if v_amount > greatest(v_balance, 0) then
      return jsonb_build_object(
        'ok', false, 'reason', 'overpayment', 'open', greatest(v_balance, 0));
    end if;
  end if;

  v_left := v_amount;
  for v_charge in
    select c.charge_id, c.open
    from platform_private.open_charges(p_tenant_id, v_order_id) c
    order by c.pos
  loop
    exit when v_left = 0;
    v_take := least(v_left, v_charge.open);
    v_groups := platform_private.charge_split(v_charge.charge_id, v_take);
    v_plan := v_plan || jsonb_build_object(
      'charge_id', v_charge.charge_id, 'amount', v_take, 'groups', v_groups);
    v_parts := v_parts || v_groups;
    v_left := v_left - v_take;
  end loop;
  -- Money on no charge: taxed at the shop's default rate (K11).
  if v_left > 0 then
    v_parts := v_parts || jsonb_build_object(
      'rate_bp', platform_private.default_tax_rate(p_tenant_id), 'gross', v_left::text);
  end if;

  insert into platform.payments (
    tenant_id, order_id, kind, method, amount, currency, capture_id, provider, provider_ref,
    source, recorded_by, received_at, idempotency_key, receipt_ref, note, rate_groups
  )
  values (
    p_tenant_id, v_order_id, v_kind, v_method, v_amount, v_currency, p_capture_id,
    p_payment ->> 'provider', p_payment ->> 'provider_ref', v_source,
    case when p_staff then platform_private.app_uid() end, v_received,
    platform_private.json_uuid(p_payment, 'idempotency_key', 'invalid_request'),
    p_payment ->> 'receipt_ref', p_payment ->> 'note',
    -- A withholding is a certificate, not money: no tax invoice of its own.
    case when v_kind = 'payment' then platform_private.payment_vat(v_parts) end
  )
  returning id into v_id;

  insert into platform.payment_allocations (
    tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups
  )
  select p_tenant_id, v_order_id, v_id, (e.value ->> 'charge_id')::uuid,
    (e.value ->> 'amount')::bigint, 'receipt', e.value -> 'groups'
  from jsonb_array_elements(v_plan) with ordinality e(value, ord)
  order by e.ord;

  return platform_private.ledger_answer(p_tenant_id, v_id, false);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  -- A row with the same provider reference, or the same idempotency key,
  -- written at this instant for another order: everything this call did
  -- is undone, and the next call finds that row.
  when unique_violation then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform_private.record_payment(uuid, jsonb, boolean, uuid)
  from public, anon, authenticated;
alter function platform_private.record_payment(uuid, jsonb, boolean, uuid)
  set lock_timeout = '6s';

-- record_refund(): money going back. It names the payment it refunds
-- (decision 34) and never exceeds what is left of it. It takes, in order:
-- that payment's unplaced money; then the order's credit charges (settling
-- them); then that payment's allocations, the charge named first, else the
-- latest due first, with a negative allocation each, so a refunded charge
-- no longer reads as settled.
--
-- p_refund: the shared fields, plus "payment_id" (required for card and
-- PromptPay; for cash the payment is found when it is not named) and
-- "charge_id".
--
-- Its rate groups are the VAT of what it reverses, once on its total per
-- rate (the credit note of Phase 6 cites the payment's tax invoice).
--
-- Answers as record_payment(), or { ok: false, reason }:
--   not_found; try_again; invalid_payment (not a payment of this order);
--   refund_exceeds_payment  more than is left of the payment (or, with none
--                           named, of any one payment);
--   refund_credit_first     it would reopen a charge while the order has
--                           credit elsewhere, which would pay the charge
--                           straight back: refund the credit first;
--   invalid_charge          the charge named holds none of that payment.
create function platform_private.record_refund(p_tenant_id uuid, p_refund jsonb, p_staff boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_order_id uuid;
  v_amount bigint;
  v_method text;
  v_received timestamptz;
  v_source text;
  v_payment_id uuid;
  v_charge_id uuid;
  v_currency text;
  v_repeat uuid;
  v_pay record;
  v_left bigint;
  v_take bigint;
  v_groups jsonb;
  v_parts jsonb := '[]'::jsonb;
  v_plan jsonb := '[]'::jsonb;
  v_row record;
  v_id uuid;
begin
  perform platform_private.ledger_request(p_refund, array['payment_id', 'charge_id']);
  v_order_id := platform_private.json_uuid(p_refund, 'order_id', 'invalid_request');
  v_amount := platform_private.json_whole(p_refund, 'amount', 'invalid_request');
  v_method := p_refund ->> 'method';
  v_received := platform_private.json_time(p_refund, 'received_at', 'invalid_request');
  v_source := case when p_staff then 'staff' else p_refund ->> 'source' end;
  v_payment_id := platform_private.json_uuid(p_refund, 'payment_id', 'invalid_request');
  v_charge_id := platform_private.json_uuid(p_refund, 'charge_id', 'invalid_request');
  if v_order_id is null or v_amount is null or v_amount < 1 or v_method is null
    or v_source is null or (not p_staff and v_source = 'staff')
    or (v_received is null and not p_staff)
    or (v_payment_id is null and v_method in ('card', 'promptpay'))
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_received := coalesce(v_received, clock_timestamp());

  select o.currency into v_currency
  from platform.orders o
  where o.id = v_order_id and o.tenant_id = p_tenant_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  v_repeat := platform_private.ledger_repeat(p_tenant_id, v_order_id, array['refund'], p_refund);
  if v_repeat is not null then
    return platform_private.ledger_answer(p_tenant_id, v_repeat, true);
  end if;

  perform platform_private.apply_order_credit(p_tenant_id, v_order_id);

  -- The payment: the one named, else one with that much unplaced (oldest
  -- first), else the latest with that much left.
  if v_payment_id is not null then
    select m.payment_id, m.amount - m.out_amount as left_of, m.free into v_pay
    from platform_private.payment_money(p_tenant_id, v_order_id) m
    where m.payment_id = v_payment_id and m.kind = 'payment';
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'invalid_payment');
    end if;
  else
    select m.payment_id, m.amount - m.out_amount as left_of, m.free into v_pay
    from platform_private.payment_money(p_tenant_id, v_order_id) m
    where m.kind = 'payment' and m.amount - m.out_amount >= v_amount
    order by (m.free >= v_amount) desc,
      case when m.free >= v_amount then m.received_at end,
      m.received_at desc, m.created_at desc, m.payment_id
    limit 1;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'refund_exceeds_payment');
    end if;
  end if;
  if v_amount > v_pay.left_of then
    return jsonb_build_object(
      'ok', false, 'reason', 'refund_exceeds_payment', 'left', v_pay.left_of);
  end if;

  -- 1. The payment's unplaced money.
  v_left := v_amount;
  v_take := least(v_left, greatest(v_pay.free, 0));
  if v_take > 0 then
    v_parts := v_parts || platform_private.take_free_parts(v_pay.payment_id, v_take);
    v_left := v_left - v_take;
  end if;

  -- 2. The order's credit charges, oldest first.
  if v_left > 0 then
    for v_row in
      select m.charge_id, -m.open as credit
      from platform_private.order_charge_money(p_tenant_id, v_order_id) m
      where m.status <> 'void' and m.total < 0 and m.open < 0
      order by m.created_at, m.charge_id
    loop
      exit when v_left = 0;
      v_take := least(v_left, v_row.credit);
      v_groups := platform_private.charge_split(v_row.charge_id, -v_take);
      v_plan := v_plan || jsonb_build_object(
        'charge_id', v_row.charge_id, 'amount', -v_take, 'groups', v_groups);
      v_parts := v_parts || platform_private.negate_groups(v_groups);
      v_left := v_left - v_take;
    end loop;
  end if;

  -- 3. The payment's own allocations.
  if v_left > 0 then
    if exists (
      select 1 from platform_private.payment_money(p_tenant_id, v_order_id) m
      where m.payment_id <> v_pay.payment_id and m.free > 0
    ) then
      return jsonb_build_object('ok', false, 'reason', 'refund_credit_first');
    end if;
    if v_charge_id is not null and not exists (
      select 1
      from platform.payment_allocations a
      join platform.payments f on f.id = a.payment_id
      where a.charge_id = v_charge_id and a.tenant_id = p_tenant_id and a.order_id = v_order_id
        and (f.id = v_pay.payment_id
          or (f.kind in ('refund', 'credit_write_off') and f.refunds_payment_id = v_pay.payment_id)
          or (f.kind = 'chargeback' and f.reverses_payment_id = v_pay.payment_id))
      having sum(a.amount) > 0
    ) then
      return jsonb_build_object('ok', false, 'reason', 'invalid_charge');
    end if;
    for v_row in
      select a.charge_id, sum(a.amount)::bigint as held
      from platform.payment_allocations a
      join platform.payments f on f.id = a.payment_id
      join platform.order_charges c on c.id = a.charge_id
      where a.tenant_id = p_tenant_id and a.order_id = v_order_id and c.total > 0
        and (f.id = v_pay.payment_id
          or (f.kind in ('refund', 'credit_write_off') and f.refunds_payment_id = v_pay.payment_id)
          or (f.kind = 'chargeback' and f.reverses_payment_id = v_pay.payment_id))
      group by a.charge_id, c.due_at, c.created_at
      having sum(a.amount) > 0
      order by (a.charge_id = v_charge_id) desc nulls last,
        coalesce(c.due_at, c.created_at) desc, c.created_at desc, a.charge_id desc
    loop
      exit when v_left = 0;
      v_take := least(v_left, v_row.held);
      v_groups := platform_private.charge_split(v_row.charge_id, -v_take);
      v_plan := v_plan || jsonb_build_object(
        'charge_id', v_row.charge_id, 'amount', -v_take, 'groups', v_groups);
      v_parts := v_parts || platform_private.negate_groups(v_groups);
      v_left := v_left - v_take;
    end loop;
  end if;
  if v_left > 0 then
    -- Not reachable: what is left of a payment is its unplaced money plus
    -- what it holds on charges.
    raise exception 'refund_not_placed' using errcode = 'P0001';
  end if;

  insert into platform.payments (
    tenant_id, order_id, kind, method, amount, currency, refunds_payment_id, provider,
    provider_ref, source, recorded_by, received_at, idempotency_key, receipt_ref, note,
    rate_groups
  )
  values (
    p_tenant_id, v_order_id, 'refund', v_method, v_amount, v_currency, v_pay.payment_id,
    p_refund ->> 'provider', p_refund ->> 'provider_ref', v_source,
    case when p_staff then platform_private.app_uid() end, v_received,
    platform_private.json_uuid(p_refund, 'idempotency_key', 'invalid_request'),
    p_refund ->> 'receipt_ref', p_refund ->> 'note', platform_private.payment_vat(v_parts)
  )
  returning id into v_id;

  insert into platform.payment_allocations (
    tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups
  )
  select p_tenant_id, v_order_id, v_id, (e.value ->> 'charge_id')::uuid,
    (e.value ->> 'amount')::bigint, 'refund', e.value -> 'groups'
  from jsonb_array_elements(v_plan) with ordinality e(value, ord)
  order by e.ord;

  perform platform_private.apply_order_credit(p_tenant_id, v_order_id);
  return platform_private.ledger_answer(p_tenant_id, v_id, false);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  -- A row with the same provider reference, or the same idempotency key,
  -- written at this instant for another order: everything this call did
  -- is undone, and the next call finds that row.
  when unique_violation then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform_private.record_refund(uuid, jsonb, boolean)
  from public, anon, authenticated;
alter function platform_private.record_refund(uuid, jsonb, boolean) set lock_timeout = '6s';

-- record_chargeback(): a payment taken back in a dispute (decision 35). It
-- points at the payment, takes its unplaced money and reverses its
-- allocations wherever they now are (latest due first), also on a charge
-- that credit from this payment paid: those charges are open again and the
-- balance rises. One chargeback per payment.
--
-- p_chargeback: the shared fields (no method), plus "payment_id"; "amount"
-- may be left out for the whole of what is left of the payment.
--
-- An archived order is unarchived and flagged, as for a provider payment.
--
-- Answers as record_payment(), or not_found, try_again, invalid_payment,
-- already_charged_back, chargeback_exceeds_payment.
create function platform_private.record_chargeback(p_tenant_id uuid, p_chargeback jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_order_id uuid;
  v_amount bigint;
  v_received timestamptz;
  v_source text;
  v_payment_id uuid;
  v_currency text;
  v_repeat uuid;
  v_pay record;
  v_left bigint;
  v_take bigint;
  v_groups jsonb;
  v_parts jsonb := '[]'::jsonb;
  v_plan jsonb := '[]'::jsonb;
  v_row record;
  v_id uuid;
begin
  perform platform_private.ledger_request(p_chargeback, array['payment_id']);
  v_order_id := platform_private.json_uuid(p_chargeback, 'order_id', 'invalid_request');
  v_amount := platform_private.json_whole(p_chargeback, 'amount', 'invalid_request');
  v_received := platform_private.json_time(p_chargeback, 'received_at', 'invalid_request');
  v_source := p_chargeback ->> 'source';
  v_payment_id := platform_private.json_uuid(p_chargeback, 'payment_id', 'invalid_request');
  if v_order_id is null or v_payment_id is null or v_received is null
    or v_source is null or v_source = 'staff' or v_amount < 1
    or (p_chargeback ->> 'method') is not null
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  select o.currency into v_currency
  from platform.orders o
  where o.id = v_order_id and o.tenant_id = p_tenant_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  v_repeat := platform_private.ledger_repeat(
    p_tenant_id, v_order_id, array['chargeback'], p_chargeback);
  if v_repeat is not null then
    return platform_private.ledger_answer(p_tenant_id, v_repeat, true);
  end if;

  perform platform_private.apply_order_credit(p_tenant_id, v_order_id);

  select m.payment_id, m.amount - m.out_amount as left_of, m.free into v_pay
  from platform_private.payment_money(p_tenant_id, v_order_id) m
  where m.payment_id = v_payment_id and m.kind = 'payment';
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invalid_payment');
  end if;
  if exists (
    select 1 from platform.payments x
    where x.kind = 'chargeback' and x.reverses_payment_id = v_payment_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'already_charged_back');
  end if;
  v_amount := coalesce(v_amount, v_pay.left_of);
  if v_amount < 1 or v_amount > v_pay.left_of then
    return jsonb_build_object(
      'ok', false, 'reason', 'chargeback_exceeds_payment', 'left', v_pay.left_of);
  end if;
  -- An archived order with an open chargeback is unarchived and flagged.
  perform platform_private.unarchive_for_ledger(v_order_id);

  v_left := v_amount;
  v_take := least(v_left, greatest(v_pay.free, 0));
  if v_take > 0 then
    v_parts := v_parts || platform_private.take_free_parts(v_pay.payment_id, v_take);
    v_left := v_left - v_take;
  end if;
  if v_left > 0 then
    for v_row in
      select a.charge_id, sum(a.amount)::bigint as held
      from platform.payment_allocations a
      join platform.payments f on f.id = a.payment_id
      join platform.order_charges c on c.id = a.charge_id
      where a.tenant_id = p_tenant_id and a.order_id = v_order_id and c.total > 0
        and (f.id = v_pay.payment_id
          or (f.kind in ('refund', 'credit_write_off') and f.refunds_payment_id = v_pay.payment_id))
      group by a.charge_id, c.due_at, c.created_at
      having sum(a.amount) > 0
      order by coalesce(c.due_at, c.created_at) desc, c.created_at desc, a.charge_id desc
    loop
      exit when v_left = 0;
      v_take := least(v_left, v_row.held);
      v_groups := platform_private.charge_split(v_row.charge_id, -v_take);
      v_plan := v_plan || jsonb_build_object(
        'charge_id', v_row.charge_id, 'amount', -v_take, 'groups', v_groups);
      v_parts := v_parts || platform_private.negate_groups(v_groups);
      v_left := v_left - v_take;
    end loop;
  end if;
  if v_left > 0 then
    -- What is left of the payment sits on a credit charge it refunded: the
    -- rest of the chargeback has no charge to reopen and only raises the
    -- balance. Its groups are the invoice's.
    v_parts := v_parts || platform_private.take_free_parts(v_pay.payment_id, v_left);
  end if;

  insert into platform.payments (
    tenant_id, order_id, kind, amount, currency, reverses_payment_id, provider, provider_ref,
    source, received_at, idempotency_key, receipt_ref, note, rate_groups
  )
  values (
    p_tenant_id, v_order_id, 'chargeback', v_amount, v_currency, v_pay.payment_id,
    p_chargeback ->> 'provider', p_chargeback ->> 'provider_ref', v_source, v_received,
    platform_private.json_uuid(p_chargeback, 'idempotency_key', 'invalid_request'),
    p_chargeback ->> 'receipt_ref', p_chargeback ->> 'note',
    platform_private.payment_vat(v_parts)
  )
  returning id into v_id;

  insert into platform.payment_allocations (
    tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups
  )
  select p_tenant_id, v_order_id, v_id, (e.value ->> 'charge_id')::uuid,
    (e.value ->> 'amount')::bigint, 'chargeback', e.value -> 'groups'
  from jsonb_array_elements(v_plan) with ordinality e(value, ord)
  order by e.ord;

  -- Other money on the order pays what this reopened.
  perform platform_private.apply_order_credit(p_tenant_id, v_order_id);
  return platform_private.ledger_answer(p_tenant_id, v_id, false);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  -- A row with the same provider reference, or the same idempotency key,
  -- written at this instant for another order: everything this call did
  -- is undone, and the next call finds that row.
  when unique_violation then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform_private.record_chargeback(uuid, jsonb)
  from public, anon, authenticated;
alter function platform_private.record_chargeback(uuid, jsonb) set lock_timeout = '6s';

-- record_reversal(): undoes a refund or a deposit return the bank later
-- failed, or a chargeback the shop won (decision 35). One per row. The
-- money goes back to its payment unplaced and is applied again, oldest due
-- first (⚑ 4): the charge it sat on may have been paid by other money
-- meanwhile, and no charge may hold more than its total. A reversal of a
-- deposit return changes the deposit held, not the balance.
--
-- p_reversal: the shared fields (no amount, no method), plus
-- "reverses_payment_id".
--
-- An archived order is unarchived and flagged, as for a provider payment.
--
-- Answers as record_payment(), or not_found, try_again, invalid_payment
-- (not a refund, chargeback or deposit return of this order),
-- already_reversed.
create function platform_private.record_reversal(p_tenant_id uuid, p_reversal jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_order_id uuid;
  v_received timestamptz;
  v_source text;
  v_target_id uuid;
  v_currency text;
  v_repeat uuid;
  v_target record;
  v_id uuid;
begin
  perform platform_private.ledger_request(p_reversal, array['reverses_payment_id']);
  v_order_id := platform_private.json_uuid(p_reversal, 'order_id', 'invalid_request');
  v_received := platform_private.json_time(p_reversal, 'received_at', 'invalid_request');
  v_source := p_reversal ->> 'source';
  v_target_id := platform_private.json_uuid(p_reversal, 'reverses_payment_id', 'invalid_request');
  if v_order_id is null or v_target_id is null or v_received is null
    or v_source is null or v_source = 'staff'
    or p_reversal ? 'amount' or (p_reversal ->> 'method') is not null
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  select o.currency into v_currency
  from platform.orders o
  where o.id = v_order_id and o.tenant_id = p_tenant_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  v_repeat := platform_private.ledger_repeat(
    p_tenant_id, v_order_id, array['reversal'], p_reversal);
  if v_repeat is not null then
    return platform_private.ledger_answer(p_tenant_id, v_repeat, true);
  end if;

  select p.id, p.kind, p.amount, p.rate_groups into v_target
  from platform.payments p
  where p.id = v_target_id and p.tenant_id = p_tenant_id and p.order_id = v_order_id
    and p.kind in ('refund', 'chargeback', 'deposit_out');
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'invalid_payment');
  end if;
  if exists (
    select 1 from platform.payments x where x.reverses_payment_id = v_target_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'already_reversed');
  end if;
  -- The money (or the deposit) is back: an archived order is unarchived
  -- and flagged.
  perform platform_private.unarchive_for_ledger(v_order_id);

  insert into platform.payments (
    tenant_id, order_id, kind, amount, currency, reverses_payment_id, provider, provider_ref,
    source, received_at, idempotency_key, receipt_ref, note, rate_groups
  )
  values (
    p_tenant_id, v_order_id, 'reversal', v_target.amount, v_currency, v_target.id,
    p_reversal ->> 'provider', p_reversal ->> 'provider_ref', v_source, v_received,
    platform_private.json_uuid(p_reversal, 'idempotency_key', 'invalid_request'),
    p_reversal ->> 'receipt_ref', p_reversal ->> 'note', v_target.rate_groups
  )
  returning id into v_id;

  if v_target.kind <> 'deposit_out' then
    perform platform_private.apply_order_credit(p_tenant_id, v_order_id);
  end if;
  return platform_private.ledger_answer(p_tenant_id, v_id, false);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  -- A row with the same provider reference, or the same idempotency key,
  -- written at this instant for another order: everything this call did
  -- is undone, and the next call finds that row.
  when unique_violation then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform_private.record_reversal(uuid, jsonb)
  from public, anon, authenticated;
alter function platform_private.record_reversal(uuid, jsonb) set lock_timeout = '6s';

-- write_off_credit(): the credit an order has left is written off, so the
-- balance returns to 0 and the order can be archived. Only credit that is
-- left: with a charge open there is none (it was applied). One
-- credit_write_off row per payment with unplaced money, naming it, and one
-- per credit charge, settling it.
--
-- Answers { ok, order_id, amount, payment_ids, balance } or not_found,
-- try_again, no_credit.
create function platform_private.write_off_credit(
  p_tenant_id uuid,
  p_order_id uuid,
  p_note text,
  p_staff boolean
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_currency text;
  v_row record;
  v_id uuid;
  v_ids uuid[] := '{}';
  v_total bigint := 0;
begin
  if p_order_id is null or length(p_note) not between 1 and 2000 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  select o.currency into v_currency
  from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  perform platform_private.apply_order_credit(p_tenant_id, p_order_id);

  for v_row in
    select m.payment_id, m.free
    from platform_private.payment_money(p_tenant_id, p_order_id) m
    where m.free > 0
    order by m.received_at, m.created_at, m.payment_id
  loop
    insert into platform.payments (
      tenant_id, order_id, kind, amount, currency, refunds_payment_id, source, recorded_by,
      received_at, note, rate_groups
    )
    values (
      p_tenant_id, p_order_id, 'credit_write_off', v_row.free, v_currency, v_row.payment_id,
      case when p_staff then 'staff' else 'system' end,
      case when p_staff then platform_private.app_uid() end, clock_timestamp(), p_note,
      platform_private.payment_vat(
        platform_private.take_free_parts(v_row.payment_id, v_row.free))
    )
    returning id into v_id;
    v_ids := v_ids || v_id;
    v_total := v_total + v_row.free;
  end loop;

  for v_row in
    select m.charge_id, m.open
    from platform_private.order_charge_money(p_tenant_id, p_order_id) m
    where m.status <> 'void' and m.total < 0 and m.open < 0
    order by m.created_at, m.charge_id
  loop
    insert into platform.payments (
      tenant_id, order_id, kind, amount, currency, source, recorded_by, received_at, note
    )
    values (
      p_tenant_id, p_order_id, 'credit_write_off', -v_row.open, v_currency,
      case when p_staff then 'staff' else 'system' end,
      case when p_staff then platform_private.app_uid() end, clock_timestamp(), p_note
    )
    returning id into v_id;
    insert into platform.payment_allocations (
      tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups
    )
    values (
      p_tenant_id, p_order_id, v_id, v_row.charge_id, v_row.open, 'write_off',
      platform_private.charge_split(v_row.charge_id, v_row.open)
    );
    v_ids := v_ids || v_id;
    v_total := v_total - v_row.open;
  end loop;

  if cardinality(v_ids) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'no_credit');
  end if;
  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id, 'amount', v_total, 'payment_ids', to_jsonb(v_ids),
    'balance', platform_private.order_balance(p_tenant_id, p_order_id));
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  -- A row with the same provider reference, or the same idempotency key,
  -- written at this instant for another order: everything this call did
  -- is undone, and the next call finds that row.
  when unique_violation then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform_private.write_off_credit(uuid, uuid, text, boolean)
  from public, anon, authenticated;
alter function platform_private.write_off_credit(uuid, uuid, text, boolean)
  set lock_timeout = '6s';

-- What is left of a deposit_in (money) or a deposit_hold (a card hold) to
-- return, release or keep: its amount less the rows that draw on it, a
-- reversed return counted back.
create function platform_private.deposit_left(p_deposit_id uuid)
returns bigint
language sql
stable
security definer
set search_path = ''
as $function$
  select (d.amount - coalesce((
    select sum(x.amount)
    from platform.payments x
    where x.deposit_source_id = d.id
      and not exists (
        select 1 from platform.payments v
        where v.kind = 'reversal' and v.reverses_payment_id = x.id
      )
  ), 0))::bigint
  from platform.payments d
  where d.id = p_deposit_id;
$function$;

revoke all on function platform_private.deposit_left(uuid) from public, anon, authenticated;

-- record_deposit(): a deposit taken (deposit_in), returned (deposit_out) or
-- kept (deposit_capture); a card hold placed (deposit_hold) or let go
-- (deposit_release). No deposit row is ever in the balance or is credit
-- (decision 37), and this never applies credit. A hold is not money
-- (decision 36): captures and releases of a hold never exceed it.
--
-- A kept deposit becomes a payment: the deposit_capture row, plus a payment
-- with method deposit that points at it and is placed on the order's open
-- charges like any payment, with its own VAT.
--
-- p_deposit: the shared fields, plus "kind" and "deposit_source_id" (for an
-- out, a release or a capture: the deposit_in or deposit_hold drawn on).
--
-- Answers as record_payment() (for a capture, with "capture_id" and the
-- payment's row as payment_id), or not_found, try_again,
--   invalid_deposit    the source is not a deposit of this order, or not
--                      of the kind this row draws on;
--   deposit_exceeded   more than is left of the source, with "left";
--   overpayment        a staff capture for more than is open on the order.
create function platform_private.record_deposit(p_tenant_id uuid, p_deposit jsonb, p_staff boolean)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_order_id uuid;
  v_kind text;
  v_amount bigint;
  v_method text;
  v_received timestamptz;
  v_source text;
  v_source_id uuid;
  v_currency text;
  v_repeat uuid;
  v_from record;
  v_left bigint;
  v_balance bigint;
  v_groups jsonb;
  v_id uuid;
  v_answer jsonb;
  v_status text;
begin
  perform platform_private.ledger_request(p_deposit, array['kind', 'deposit_source_id']);
  v_order_id := platform_private.json_uuid(p_deposit, 'order_id', 'invalid_request');
  v_kind := p_deposit ->> 'kind';
  v_amount := platform_private.json_whole(p_deposit, 'amount', 'invalid_request');
  v_method := p_deposit ->> 'method';
  v_received := platform_private.json_time(p_deposit, 'received_at', 'invalid_request');
  v_source := case when p_staff then 'staff' else p_deposit ->> 'source' end;
  v_source_id := platform_private.json_uuid(p_deposit, 'deposit_source_id', 'invalid_request');
  if v_order_id is null or v_amount is null or v_amount < 1
    or v_kind is null or v_kind not in (
      'deposit_in', 'deposit_out', 'deposit_hold', 'deposit_release', 'deposit_capture')
    or (v_kind in ('deposit_in', 'deposit_out', 'deposit_hold') and v_method is null)
    or (v_kind in ('deposit_release', 'deposit_capture') and v_method is not null)
    or (v_kind in ('deposit_in', 'deposit_hold')) <> (v_source_id is null)
    or v_source is null or (not p_staff and v_source = 'staff')
    or (v_received is null and not p_staff)
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_received := coalesce(v_received, clock_timestamp());

  select o.currency, o.status into v_currency, v_status
  from platform.orders o
  where o.id = v_order_id and o.tenant_id = p_tenant_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  v_repeat := platform_private.ledger_repeat(p_tenant_id, v_order_id, array[v_kind], p_deposit);
  if v_repeat is not null then
    v_answer := platform_private.ledger_answer(p_tenant_id, v_repeat, true);
    if v_kind = 'deposit_capture' then
      -- The answer is the payment the capture became.
      select platform_private.ledger_answer(p_tenant_id, p.id, true)
        || jsonb_build_object('capture_id', v_repeat)
      into v_answer
      from platform.payments p
      where p.capture_id = v_repeat;
    end if;
    return v_answer;
  end if;

  if v_source_id is not null then
    select d.id, d.kind into v_from
    from platform.payments d
    where d.id = v_source_id and d.tenant_id = p_tenant_id and d.order_id = v_order_id
      and d.kind in ('deposit_in', 'deposit_hold');
    -- Money is returned, a hold is released; either can be kept.
    if not found
      or (v_kind = 'deposit_out' and v_from.kind <> 'deposit_in')
      or (v_kind = 'deposit_release' and v_from.kind <> 'deposit_hold')
    then
      return jsonb_build_object('ok', false, 'reason', 'invalid_deposit');
    end if;
    v_left := platform_private.deposit_left(v_source_id);
    if v_amount > v_left then
      return jsonb_build_object('ok', false, 'reason', 'deposit_exceeded', 'left', v_left);
    end if;
  end if;

  if v_kind = 'deposit_capture' and p_staff then
    if v_status = 'archived' then
      return jsonb_build_object('ok', false, 'reason', 'order_archived');
    end if;
    perform platform_private.apply_order_credit(p_tenant_id, v_order_id);
    v_balance := platform_private.order_balance(p_tenant_id, v_order_id);
    if v_amount > greatest(v_balance, 0) then
      return jsonb_build_object(
        'ok', false, 'reason', 'overpayment', 'open', greatest(v_balance, 0));
    end if;
  end if;

  -- VAT on a deposit is the shop's setting (decision 42): on receipt, at
  -- the default rate; or none.
  if platform_private.deposit_needs_tax_invoice(p_tenant_id, v_kind) then
    v_groups := platform_private.payment_vat(jsonb_build_array(jsonb_build_object(
      'rate_bp', platform_private.default_tax_rate(p_tenant_id), 'gross', v_amount::text)));
  end if;

  insert into platform.payments (
    tenant_id, order_id, kind, method, amount, currency, deposit_source_id, provider,
    provider_ref, source, recorded_by, received_at, idempotency_key, receipt_ref, note,
    rate_groups
  )
  values (
    p_tenant_id, v_order_id, v_kind, v_method, v_amount, v_currency, v_source_id,
    p_deposit ->> 'provider', p_deposit ->> 'provider_ref', v_source,
    case when p_staff then platform_private.app_uid() end, v_received,
    platform_private.json_uuid(p_deposit, 'idempotency_key', 'invalid_request'),
    p_deposit ->> 'receipt_ref', p_deposit ->> 'note', v_groups
  )
  returning id into v_id;

  if v_kind <> 'deposit_capture' then
    return platform_private.ledger_answer(p_tenant_id, v_id, false);
  end if;

  -- The kept deposit's payment. Overpayment was judged above for staff; a
  -- provider's capture is recorded whatever is open.
  v_answer := platform_private.record_payment(
    p_tenant_id,
    jsonb_build_object(
      'order_id', v_order_id, 'amount', v_amount,
      'received_at', to_char(v_received at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))
      || case when p_staff then '{}'::jsonb else jsonb_build_object('source', v_source) end
      || case when p_deposit ? 'note'
        then jsonb_build_object('note', p_deposit -> 'note') else '{}'::jsonb end,
    p_staff,
    v_id);
  if (v_answer ->> 'ok')::boolean is not true then
    -- The capture must not stand without its payment.
    raise exception 'capture_not_recorded: %', v_answer ->> 'reason' using errcode = 'P0001';
  end if;
  return v_answer || jsonb_build_object('capture_id', v_id);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  -- A row with the same provider reference, or the same idempotency key,
  -- written at this instant for another order: everything this call did
  -- is undone, and the next call finds that row.
  when unique_violation then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform_private.record_deposit(uuid, jsonb, boolean)
  from public, anon, authenticated;
alter function platform_private.record_deposit(uuid, jsonb, boolean) set lock_timeout = '6s';

-- 6. The entry points ----------------------------------------------------------------------------
-- Who may call what (plan §3.9, decision 40). Each function in `platform`
-- is the one way in for both callers:
--   * the server (service role): straight to the core. No role, no setting,
--     no overpayment refusal: money a provider has taken is always
--     recorded. It says where the row is from ("source": provider or
--     system) and when ("received_at").
--   * a signed-in owner, manager or staff member: the staff rules. Cash,
--     transfer or other only (card and PromptPay rows are the provider's,
--     Phase 7); no provider reference; never more than is open on the
--     order; a refund needs staff_can_refund, a write-off
--     staff_can_write_off_credit (owners and managers always may). A
--     payment, a refund and a deposit each need an idempotency key
--     (idempotency_key_required without one); a write-off needs none
--     (a second call finds no credit).
-- Anyone else is answered not_allowed. Each has the 6-second lock timeout;
-- its caller answers try_again for 55P03, 57014 and 40P01.

-- Which caller this is: 'server', 'staff' or null (not allowed).
create function platform_private.ledger_caller(p_tenant_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $function$
  select case
    when platform_private.has_role(p_tenant_id, platform_private.booking_roles('orders'))
      then 'staff'
    when platform_private.app_role() is not distinct from 'service_role' then 'server'
  end;
$function$;

revoke all on function platform_private.ledger_caller(uuid) from public, anon, authenticated;

-- A staff request: nothing in it may say it came from a provider, and the
-- time, when given, is not in the future (five minutes of clock drift).
create function platform_private.ledger_staff_request(p_request jsonb)
returns void
language plpgsql
set search_path = ''
as $function$
declare
  v_received timestamptz;
begin
  if p_request is null or jsonb_typeof(p_request) <> 'object'
    or p_request ? 'source' or p_request ? 'provider' or p_request ? 'provider_ref'
    or (p_request ->> 'method') in ('card', 'promptpay')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_received := platform_private.json_time(p_request, 'received_at', 'invalid_request');
  if v_received > clock_timestamp() + interval '5 minutes' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
end;
$function$;

revoke all on function platform_private.ledger_staff_request(jsonb)
  from public, anon, authenticated;

create function platform.record_payment(p_tenant_id uuid, p_payment jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.ledger_caller(p_tenant_id);
begin
  if v_caller is null then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if v_caller = 'server' then
    return platform_private.record_payment(p_tenant_id, p_payment, false);
  end if;
  perform platform_private.ledger_staff_request(p_payment);
  -- A staff call carries an idempotency key (S6): a double click or a
  -- retry after a lost answer must never take the money twice.
  if platform_private.json_uuid(p_payment, 'idempotency_key', 'invalid_request') is null then
    return jsonb_build_object('ok', false, 'reason', 'idempotency_key_required');
  end if;
  -- A withholding has no screen yet (K10): the server's only.
  if p_payment ? 'kind' and (p_payment ->> 'kind') is distinct from 'payment' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  return platform_private.record_payment(p_tenant_id, p_payment, true);
end;
$function$;

revoke all on function platform.record_payment(uuid, jsonb) from public, anon;
grant execute on function platform.record_payment(uuid, jsonb) to authenticated, service_role;
alter function platform.record_payment(uuid, jsonb) set lock_timeout = '6s';

create function platform.record_refund(p_tenant_id uuid, p_refund jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.ledger_caller(p_tenant_id);
begin
  if v_caller is null then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if v_caller = 'server' then
    return platform_private.record_refund(p_tenant_id, p_refund, false);
  end if;
  if not platform_private.staff_may(p_tenant_id, 'refund') then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  perform platform_private.ledger_staff_request(p_refund);
  -- A staff call carries an idempotency key (S6): a double click or a
  -- retry after a lost answer must never take the money twice.
  if platform_private.json_uuid(p_refund, 'idempotency_key', 'invalid_request') is null then
    return jsonb_build_object('ok', false, 'reason', 'idempotency_key_required');
  end if;
  return platform_private.record_refund(p_tenant_id, p_refund, true);
end;
$function$;

revoke all on function platform.record_refund(uuid, jsonb) from public, anon;
grant execute on function platform.record_refund(uuid, jsonb) to authenticated, service_role;
alter function platform.record_refund(uuid, jsonb) set lock_timeout = '6s';

-- A deposit taken, returned or kept by staff; holds and releases are the
-- provider's (a card hold), so the server's only.
create function platform.record_deposit(p_tenant_id uuid, p_deposit jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.ledger_caller(p_tenant_id);
begin
  if v_caller is null then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if v_caller = 'server' then
    return platform_private.record_deposit(p_tenant_id, p_deposit, false);
  end if;
  perform platform_private.ledger_staff_request(p_deposit);
  -- A staff call carries an idempotency key (S6): a double click or a
  -- retry after a lost answer must never take the money twice.
  if platform_private.json_uuid(p_deposit, 'idempotency_key', 'invalid_request') is null then
    return jsonb_build_object('ok', false, 'reason', 'idempotency_key_required');
  end if;
  if (p_deposit ->> 'kind') in ('deposit_hold', 'deposit_release') then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  return platform_private.record_deposit(p_tenant_id, p_deposit, true);
end;
$function$;

revoke all on function platform.record_deposit(uuid, jsonb) from public, anon;
grant execute on function platform.record_deposit(uuid, jsonb) to authenticated, service_role;
alter function platform.record_deposit(uuid, jsonb) set lock_timeout = '6s';

create function platform.write_off_credit(
  p_tenant_id uuid,
  p_order_id uuid,
  p_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.ledger_caller(p_tenant_id);
begin
  if v_caller is null then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if v_caller = 'server' then
    return platform_private.write_off_credit(p_tenant_id, p_order_id, p_note, false);
  end if;
  if not platform_private.staff_may(p_tenant_id, 'write_off_credit') then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  return platform_private.write_off_credit(p_tenant_id, p_order_id, p_note, true);
end;
$function$;

revoke all on function platform.write_off_credit(uuid, uuid, text) from public, anon;
grant execute on function platform.write_off_credit(uuid, uuid, text)
  to authenticated, service_role;
alter function platform.write_off_credit(uuid, uuid, text) set lock_timeout = '6s';

-- Chargebacks and reversals are facts a provider reports (Phase 7): the
-- server's only, by grant and by the check inside.
create function platform.record_chargeback(p_tenant_id uuid, p_chargeback jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if platform_private.app_role() is distinct from 'service_role' then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  return platform_private.record_chargeback(p_tenant_id, p_chargeback);
end;
$function$;

revoke all on function platform.record_chargeback(uuid, jsonb) from public, anon, authenticated;
grant execute on function platform.record_chargeback(uuid, jsonb) to service_role;
alter function platform.record_chargeback(uuid, jsonb) set lock_timeout = '6s';

create function platform.record_reversal(p_tenant_id uuid, p_reversal jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if platform_private.app_role() is distinct from 'service_role' then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  return platform_private.record_reversal(p_tenant_id, p_reversal);
end;
$function$;

revoke all on function platform.record_reversal(uuid, jsonb) from public, anon, authenticated;
grant execute on function platform.record_reversal(uuid, jsonb) to service_role;
alter function platform.record_reversal(uuid, jsonb) set lock_timeout = '6s';

-- 7. The read ------------------------------------------------------------------------------------
-- What an order's money comes to, from its rows (no cached balance). It
-- writes nothing and takes no lock. For owners, managers and staff (as
-- prices are read) and the server.
--
--   balance          above 0 owed, below 0 credit (§6.4); deposits never in it
--   open             what its open charges still need
--   credit           unplaced money plus credit charges not used up
--                    (balance = open − credit; never both above 0 once the
--                    order's last write has finished)
--   paid             payments and withholdings, less refunds, write-offs
--                    and chargebacks, plus the reversals of those
--   deposit_required the deposits of its charges that are not void
--   deposit_held     money: deposit_in − deposit_out − captures drawn on a
--                    deposit_in (a reversed return counted back)
--   holds_open       card holds less their captures and releases: beside
--                    the deposit held, never inside it (decision 36)
--   open_chargeback  a chargeback not reversed: the order can't be
--                    archived (stage 4 asks)
--   charges          each charge: total, allocated, open, settled, due,
--                    from_credit (what credit paid of it)
create function platform.order_money(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_answer jsonb;
begin
  if platform_private.app_role() is distinct from 'service_role'
    and not platform_private.has_role(p_tenant_id, platform_private.pricing_roles('read'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if not exists (
    select 1 from platform.orders o where o.id = p_order_id and o.tenant_id = p_tenant_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  select jsonb_build_object(
    'ok', true,
    'order_id', p_order_id,
    'balance', platform_private.order_balance(p_tenant_id, p_order_id),
    'open', coalesce((
      select sum(m.open) from platform_private.order_charge_money(p_tenant_id, p_order_id) m
      where m.status <> 'void' and m.total > 0 and m.open > 0), 0),
    'credit', coalesce((
      select sum(-m.open) from platform_private.order_charge_money(p_tenant_id, p_order_id) m
      where m.status <> 'void' and m.total < 0 and m.open < 0), 0)
      + coalesce((
        select sum(m.free) from platform_private.payment_money(p_tenant_id, p_order_id) m
        where m.free > 0), 0),
    'paid', coalesce((
      select sum(m.amount - m.out_amount)
      from platform_private.payment_money(p_tenant_id, p_order_id) m), 0)
      - coalesce((
        select sum(p.amount) from platform.payments p
        where p.tenant_id = p_tenant_id and p.order_id = p_order_id
          and p.kind = 'credit_write_off' and p.refunds_payment_id is null), 0),
    'deposit_required', coalesce((
      select sum(c.deposit) from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status <> 'void'), 0),
    'deposit_held', coalesce((
      select sum(platform_private.deposit_left(d.id)) from platform.payments d
      where d.tenant_id = p_tenant_id and d.order_id = p_order_id and d.kind = 'deposit_in'), 0),
    'holds_open', coalesce((
      select sum(platform_private.deposit_left(d.id)) from platform.payments d
      where d.tenant_id = p_tenant_id and d.order_id = p_order_id and d.kind = 'deposit_hold'),
      0),
    'open_chargeback', exists (
      select 1 from platform.payments p
      where p.tenant_id = p_tenant_id and p.order_id = p_order_id and p.kind = 'chargeback'
        and not exists (
          select 1 from platform.payments v
          where v.kind = 'reversal' and v.reverses_payment_id = p.id)),
    'charges', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'charge_id', m.charge_id, 'kind', m.kind, 'status', m.status, 'total', m.total,
          'allocated', m.allocated,
          'open', case when m.status = 'void' then 0 else m.open end,
          'settled', m.status <> 'void' and m.open = 0,
          'due', m.due,
          'from_credit', coalesce((
            select sum(a.amount) from platform.payment_allocations a
            where a.charge_id = m.charge_id and a.reason in ('credit', 'transfer')), 0))
        order by m.due, m.created_at, m.kind_rank, m.charge_id)
      from platform_private.order_charge_money(p_tenant_id, p_order_id) m), '[]'::jsonb)
  )
  into v_answer;
  return v_answer;
end;
$function$;

revoke all on function platform.order_money(uuid, uuid) from public, anon;
grant execute on function platform.order_money(uuid, uuid) to authenticated, service_role;
