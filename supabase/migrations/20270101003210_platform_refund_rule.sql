-- Papers, part 1.R: the refund rule, and the limit on a payment's date
-- (documents-and-emails.md, section 6 and its part of section 15; Mark's
-- decision e, 23 Dec 2026: a small part of its own, reviewed alone).
--
--  1. lock_timeout.
--  2. What this migration expects to find.
--  3. platform.payments.vat_from_invoice: "listed for a look".
--  4. The helpers: what is left of an invoice rate by rate, who paid the
--     charge a credit credits, the two pure ones the planner uses, and the
--     one place that decides a refund's VAT (refund_vat()).
--  5. platform_private.record_refund(), re-created.
--  6. platform_private.ledger_staff_request(), re-created: 24 hours.
--  7. The end check.
--
-- THE FAULT. Monday ฿1,500.00 is paid for the rental, VAT 98.13. Tuesday
-- ฿500.00 is paid for something without VAT. The bike comes back early:
-- ฿500.00 credit at 7%. Staff refund "Any payment". record_refund() took
-- the latest payment with enough left, Tuesday's, and the VAT from the
-- credit, 32.71: a credit note naming an invoice that has no VAT.
--
-- THE RULE, word for word:
--   "A refund of a credit charge names the payment that paid the charge
--    being credited. It never takes more of a VAT rate than is left on that
--    invoice; otherwise it is split."
-- AND ITS END:
--   "If no payment has enough of that rate left, the refund is still
--    recorded. Its VAT follows the invoice of the payment it names, and it
--    goes on the Papers page for a look."
--
-- "What is left on an invoice", rate by rate: the payment's own rate_groups
-- less the rate_groups of every refund, write-off and chargeback that names
-- it, a reversed one counted back (payment_invoice_left()). The rates add
-- up to what is left of the payment (payment_money(): amount − out).
--
-- HOW a credit charge's part of a refund finds its payments, one rate group
-- of the credit at a time (charge_split() says how much of each rate):
--   1. The payments that paid the credited charge (refund_credit_payers():
--      snapshot.difference_of, else the rental the credit's lines or
--      rentals.return_charge_id name; docs/phase-1b-plan.md, appendix): the
--      latest that has the whole amount of that rate left; else each of
--      them, latest first, for what it has.
--   2. Then every other payment the same way: the latest with enough of
--      that rate, else each, latest first.
--   3. What no invoice has of that rate (the end of the rule) is still
--      refunded: from the payments that have anything left, those that paid
--      the credited charge first, latest first. That row's VAT follows its
--      own payment's invoice (the rates it has left, largest first), and
--      the row is marked vat_from_invoice.
--   4. Staff named a payment (payment_id): the whole refund is one row on
--      that payment, as before. It is refused, with another one offered
--      ({ ok: false, reason: 'refund_other_payment', payment_id }), only
--      when ONE other payment fits the WHOLE of what the refund takes from
--      credit charges, every rate and every credit charge together, and the
--      named one does not (or the named one fits but did not pay the
--      credited charges, and the other did). "Fits" is judged for each
--      payment as if it were the one named: its own unplaced money first,
--      then the credit charges, each rate held to what its invoice has left.
--      Among those that fit, one that paid the credited charges comes first,
--      then the latest. When no single payment fits, the refund is recorded
--      on the named one, by 3, and marked. So the payment that is offered is
--      never refused with refund_other_payment itself.
--      THE FAULT THIS CURES: a credit of 500.00 holds 300.00 at 7% and
--      200.00 without VAT. Payment A's invoice has only 7%, payment B's only
--      "no VAT". Judged rate by rate, naming A answered B and naming B
--      answered A, and neither could ever be refunded by name.
--   5. The server's call that names a payment, and any call with a
--      provider's reference, is recorded on that payment whatever it names
--      (one row, never split, never refused for this): by 3 where the
--      invoice lacks the rate.
-- Every row, whatever it takes (unplaced money, a credit charge, the
-- payment's own allocations), is held to its invoice the same way
-- (refund_fit()): so no refund this function writes takes a rate below zero
-- on an invoice that was not below zero already.
--
-- A REFUND'S VAT (refund_vat(), the one place that decides it). 300.00 is
-- paid with 7% inside: net 280.37, VAT 19.63. Refunded are 100.00 (net
-- 93.46, VAT 6.54) and later 200.00: by the formula net 186.92, VAT 13.08,
-- and the two nets are 280.38, one satang more than the invoice has. So:
--   all refunds of an invoice together never take more net or more VAT of a
--   rate than the invoice has, and the one that empties the rate takes
--   exactly what is left.
-- For each rate of a refund row, with net_left and vat_left of the invoice
-- for that rate after every earlier refund, write-off and chargeback that
-- names it, a reversed one counted back (payment_vat_left()):
--   VAT = the formula's (payment_vat()), but at least gross less net_left
--         and at most vat_left; net = gross less VAT.
-- The second refund gets VAT 13.09 and net 186.91. The row keeps what its
-- invoice had left when it was written (platform.payments.invoice_left), so
-- that its credit note can be checked against the same rule at any later
-- time, whatever was recorded or reversed since.
-- ROWS OF BEFORE THIS RULE may have taken a satang too much already, and a
-- row by the end of the rule may take more of a rate than is left. No refund
-- fails because of that: where the refund's gross is more than the invoice
-- has left of the rate (net_left + vat_left), or nothing is known of the
-- rate, the VAT is the formula's, as before; and in every case the VAT is
-- at least 0 and at most the gross (a net_left below 0 gives VAT = gross, a
-- vat_left below 0 gives VAT 0), so what is wrong already is never made
-- worse. Write-offs and chargebacks keep the formula: they count against
-- what is left, and the next refund takes what they left.
-- The money is the same as before; only the split of a refund's amount
-- into net and VAT can move, by a satang as a rule.
--
-- EXAMPLE FOR THE END. ฿1,500.00 with VAT is paid. The booking becomes
-- ฿500.00 cheaper and a ฿500.00 helmet without VAT is added. The order is
-- canceled and restored: ฿500.00 of the payment now sits on the helmet.
-- Refunding the helmet asks for ฿500.00 without VAT, but the only invoice
-- has none. The refund is recorded with VAT 32.71, as on the invoice, and
-- marked.
--
-- TWO THINGS THE PLAN DID NOT SAY, found in the code, both so that money
-- the shop holds can always be given back:
--   a. With no payment named, a refund of a credit charge needed ONE
--      payment with the whole amount left, before it looked at the credit:
--      ฿600.00 paid as ฿300.00 + ฿300.00, then ฿500.00 credit, answered
--      refund_exceeds_payment. It is split now (step 1 and 2 above).
--   b. A credit refund that names a payment which holds less on charges
--      than the credit (it has the rate, another payment paid the charge)
--      leaves that payment, once its own charges are voided, with more
--      unplaced money than is left of it: ฿1,500.00 unplaced on a payment
--      with ฿1,000.00 left. The old split wrote a ฿1,500.00 refund on it
--      (฿2,000.00 out of a ฿1,500.00 payment). From here no row exceeds
--      what is left of its payment; the rest comes off the other payments'
--      charges, which the first one's unplaced money pays straight back
--      (apply_order_credit() at the end). That part is not owed again, so
--      it does not count against owed_again, and it may be spread over
--      several payments. Unplaced money that can't leave through its own
--      payment no longer answers refund_credit_first.
--
-- NOT CHANGED: payment_money(), order_balance(), the cash close, the order
-- of the money taken (unplaced money, credit charges, the payment's own
-- allocations), the repeat protection and its keys, owed_again for
-- everything owed again, the answer's keys. platform.record_refund() (the
-- entry point) is not touched. A reason is added: refund_other_payment.
--
-- THE DATE. The screens never send received_at, but the database accepted
-- any past date from staff. From here a staff call's date is at most 24
-- hours back (and, as before, not in the future): invalid_request, 22023.
-- A provider's or the system's rows are not limited: they never pass
-- ledger_staff_request().
--
-- Locks: unchanged. The order's row first (`for no key update`), then the
-- ledger's rows (root CLAUDE.md, the payments ledger). The new reads are
-- plain selects. The one table statement here adds a column with a constant
-- default to platform.payments: a catalog change under an ACCESS EXCLUSIVE
-- lock held for an instant, waited for at most 3 seconds (the opening
-- block); no row is rewritten and no trigger fires. The same for
-- invoice_left, which has no default; its check is added not valid (an
-- instant) and validated afterwards under a lock that blocks no payment.
--
-- Who may call: unchanged. record_refund() and ledger_staff_request() keep
-- their owner, settings and ACL (`create or replace`); the new functions
-- are their owner's alone. Written once for Supabase and Neon. Deploy
-- order: the migration first; the app on release never sends an old date
-- and reads only "ok" and "reason" of a refund (an unknown reason shows the
-- general refusal until the app with the new dialog is out).

-- 1. lock_timeout -----------------------------------------------------------------------------
do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

-- 2. What this migration expects to find ------------------------------------------------------
do $guard$
declare
  v_md5 text;
begin
  select md5(p.prosrc) into v_md5 from pg_proc p
  where p.oid = to_regprocedure('platform_private.record_refund(uuid,jsonb,boolean)');
  if v_md5 is distinct from '626e9e4e4035a527bce6a3f3f8e252c0' then
    raise exception 'refund-rule: record_refund() is not the body 20261231000100 left (md5 %)', v_md5;
  end if;
  select md5(p.prosrc) into v_md5 from pg_proc p
  where p.oid = to_regprocedure('platform_private.ledger_staff_request(jsonb)');
  if v_md5 is distinct from '1cbcf2eb7698290c482e19236f92fb72' then
    raise exception 'refund-rule: ledger_staff_request() is not the body 20261130000100 left (md5 %)', v_md5;
  end if;
  if exists (
    select 1 from information_schema.columns c
    where c.table_schema = 'platform' and c.table_name = 'payments'
      and c.column_name = 'vat_from_invoice')
  then
    raise exception 'refund-rule: platform.payments.vat_from_invoice is there already';
  end if;
  if exists (
    select 1 from information_schema.columns c
    where c.table_schema = 'platform' and c.table_name = 'payments'
      and c.column_name = 'invoice_left')
  then
    raise exception 'refund-rule: platform.payments.invoice_left is there already';
  end if;
end;
$guard$;

create temporary table refund_rule_before on commit drop as
select p.oid, p.prosecdef, p.provolatile, p.proowner, p.proacl::text as acl, p.proconfig
from pg_proc p
where p.oid in (
  to_regprocedure('platform_private.record_refund(uuid,jsonb,boolean)'),
  to_regprocedure('platform_private.ledger_staff_request(jsonb)'));

-- 3. Listed for a look ------------------------------------------------------------------------
-- True on a refund whose VAT could not follow what it gave back and follows
-- its payment's tax invoice instead (the end of the rule). Written by
-- record_refund() alone, never changed (the table is append-only). The
-- Papers page lists these rows for owner and manager (part 1.2).
alter table platform.payments
  add column vat_from_invoice boolean not null default false;

-- What the invoice of the payment a refund names had left when the refund
-- was written, rate by rate, before this refund: [{ rate_bp, net, vat }]
-- (payment_vat_left()). Written by record_refund() alone, never changed.
-- Null on every other row and on refunds of before this rule.
alter table platform.payments add column invoice_left jsonb;
alter table platform.payments
  add constraint payments_invoice_left_check check (
    invoice_left is null or (kind = 'refund' and jsonb_typeof(invoice_left) = 'array'))
  not valid;
alter table platform.payments validate constraint payments_invoice_left_check;

-- 4. The helpers ------------------------------------------------------------------------------

-- What is left on a payment's invoice, rate by rate: its rate_groups (a row
-- without any counts as one group that is not taxable, as in
-- payment_free_parts()), less the rate_groups of every refund and write-off
-- that names it and of a chargeback on it, a reversed one counted back.
-- [{ rate_bp, gross }], which add up to what is left of the payment.
create function platform_private.payment_invoice_left(p_payment_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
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
  net as (
    select u.rate_bp, sum(u.gross)::bigint as gross
    from (select * from invoice union all select * from gone) u
    group by u.rate_bp
  )
  select coalesce(jsonb_agg(
    jsonb_build_object('rate_bp', n.rate_bp, 'gross', n.gross::text)
    order by n.rate_bp nulls last), '[]'::jsonb)
  from net n
  where n.gross <> 0;
$function$;

revoke all on function platform_private.payment_invoice_left(uuid)
  from public, anon, authenticated, service_role;

-- The payments that paid the charge a credit charge credits: each payment
-- (a refund's, a write-off's or a chargeback's rows count as their
-- payment's) that holds money on a charge the credit names. The charges it
-- names: those in snapshot.difference_of that are other charges of the same
-- order; if there are none, the order's other charges with a period or
-- extra line of a rental the credit names (by its own lines, or as that
-- rental's return charge). Nothing for a credit with neither link.
create function platform_private.refund_credit_payers(
  p_tenant_id uuid,
  p_order_id uuid,
  p_charge_id uuid
)
returns setof uuid
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  with named as (
    select x.id
    from platform.order_charges c
    cross join lateral jsonb_array_elements(
      case when jsonb_typeof(c.snapshot -> 'difference_of') = 'array'
        then c.snapshot -> 'difference_of' else '[]'::jsonb end) e(value)
    join platform.order_charges x
      on x.tenant_id = c.tenant_id and x.order_id = c.order_id
      and x.id::text = e.value #>> '{}' and x.id <> c.id
    where c.id = p_charge_id and c.tenant_id = p_tenant_id and c.order_id = p_order_id
  ),
  rented as (
    select l.charge_id as id
    from (
      select l0.rental_id
      from platform.order_lines l0
      where l0.tenant_id = p_tenant_id and l0.order_id = p_order_id
        and l0.charge_id = p_charge_id and l0.rental_id is not null
      union
      select n.id
      from platform.rentals n
      where n.tenant_id = p_tenant_id and n.order_id = p_order_id
        and n.return_charge_id = p_charge_id
    ) r
    join platform.order_lines l
      on l.tenant_id = p_tenant_id and l.order_id = p_order_id
      and l.rental_id = r.rental_id and l.kind in ('period', 'extra')
      and l.charge_id <> p_charge_id
    where not exists (select 1 from named)
  ),
  credited as (
    select n.id from named n
    union
    select r.id from rented r
  )
  select o.owner_id
  from (
    select
      case
        when f.kind in ('refund', 'credit_write_off') and f.refunds_payment_id is not null
          then f.refunds_payment_id
        when f.kind = 'chargeback' then f.reverses_payment_id
        else f.id
      end as owner_id,
      a.amount
    from platform.payment_allocations a
    join credited k on k.id = a.charge_id
    join platform.order_charges x on x.id = a.charge_id and x.total > 0
    join platform.payments f on f.id = a.payment_id and f.kind <> 'credit_applied'
    where a.tenant_id = p_tenant_id and a.order_id = p_order_id
  ) o
  join platform.payments p on p.id = o.owner_id and p.kind = 'payment'
  group by o.owner_id
  having sum(o.amount) > 0;
$function$;

revoke all on function platform_private.refund_credit_payers(uuid, uuid, uuid)
  from public, anon, authenticated, service_role;

-- What an invoice ([{ rate_bp, gross }], as payment_invoice_left() gives
-- it) has left of one rate.
create function platform_private.refund_rate_left(p_left jsonb, p_rate_bp integer)
returns bigint
language sql
immutable
set search_path = ''
set lock_timeout = '6s'
as $function$
  select coalesce(sum((e.value ->> 'gross')::bigint), 0)::bigint
  from jsonb_array_elements(coalesce(p_left, '[]'::jsonb)) e(value)
  where (e.value ->> 'rate_bp')::integer is not distinct from p_rate_bp;
$function$;

revoke all on function platform_private.refund_rate_left(jsonb, integer)
  from public, anon, authenticated, service_role;

-- A refund row's rate groups, held to its payment's invoice. p_left: what
-- the invoice has left ([{ rate_bp, gross }]); p_parts: the rates of what
-- the row gives back ([{ rate_bp, gross }], each above 0). Each rate is
-- taken as far as the invoice has it. What it lacks follows the invoice:
-- from the rates it has left, largest first (then the lower rate, "not
-- taxable" last), and "look" is true. An invoice with nothing left at all
-- (rows from before this rule) takes the rest on the rate it has most of.
-- Answers { parts, left, look }: parts add up to p_parts, left is p_left
-- less parts.
create function platform_private.refund_fit(p_left jsonb, p_parts jsonb)
returns jsonb
language plpgsql
immutable
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_rates integer[] := '{}';
  v_left bigint[] := '{}';
  v_out bigint[] := '{}';
  v_row record;
  v_i integer;
  v_take bigint;
  v_excess bigint := 0;
  v_look boolean := false;
begin
  for v_row in
    select u.rate_bp, sum(u.left_of)::bigint as left_of, sum(u.need)::bigint as need
    from (
      select (e.value ->> 'rate_bp')::integer as rate_bp,
        (e.value ->> 'gross')::bigint as left_of, 0::bigint as need
      from jsonb_array_elements(coalesce(p_left, '[]'::jsonb)) e(value)
      union all
      select (e.value ->> 'rate_bp')::integer, 0::bigint, (e.value ->> 'gross')::bigint
      from jsonb_array_elements(coalesce(p_parts, '[]'::jsonb)) e(value)
    ) u
    group by u.rate_bp
    order by u.rate_bp nulls last
  loop
    if v_row.need < 0 then
      raise exception 'invalid_refund_parts' using errcode = '22023';
    end if;
    v_take := least(v_row.need, greatest(v_row.left_of, 0));
    v_rates := array_append(v_rates, v_row.rate_bp);
    v_left := array_append(v_left, v_row.left_of - v_take);
    v_out := array_append(v_out, v_take);
    v_excess := v_excess + v_row.need - v_take;
  end loop;

  if v_excess > 0 then
    v_look := true;
    for v_i in
      select g.i from generate_subscripts(v_left, 1) g(i)
      where v_left[g.i] > 0
      order by v_left[g.i] desc, v_rates[g.i] nulls last
    loop
      exit when v_excess = 0;
      v_take := least(v_excess, v_left[v_i]);
      v_out[v_i] := v_out[v_i] + v_take;
      v_left[v_i] := v_left[v_i] - v_take;
      v_excess := v_excess - v_take;
    end loop;
    if v_excess > 0 then
      select g.i into v_i from generate_subscripts(v_left, 1) g(i)
      order by v_left[g.i] desc, v_rates[g.i] nulls last
      limit 1;
      v_out[v_i] := v_out[v_i] + v_excess;
      v_left[v_i] := v_left[v_i] - v_excess;
    end if;
  end if;

  return jsonb_build_object(
    'parts', (
      select coalesce(jsonb_agg(
        jsonb_build_object('rate_bp', v_rates[g.i], 'gross', v_out[g.i]::text) order by g.i),
        '[]'::jsonb)
      from generate_subscripts(v_out, 1) g(i)
      where v_out[g.i] <> 0),
    'left', (
      select coalesce(jsonb_agg(
        jsonb_build_object('rate_bp', v_rates[g.i], 'gross', v_left[g.i]::text) order by g.i),
        '[]'::jsonb)
      from generate_subscripts(v_left, 1) g(i)
      where v_left[g.i] <> 0),
    'look', v_look);
end;
$function$;

revoke all on function platform_private.refund_fit(jsonb, jsonb)
  from public, anon, authenticated, service_role;

-- What is left on a payment's invoice in net and in VAT, rate by rate: its
-- rate_groups' own net and VAT (a row without any counts as one group that
-- is not taxable), less the net and VAT of every refund and write-off that
-- names it and of a chargeback on it, a reversed one counted back.
-- [{ rate_bp, net, vat }]; a rate with nothing left of either is left out.
create function platform_private.payment_vat_left(p_payment_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  with p as (
    select y.id, y.tenant_id, y.order_id, y.amount, y.rate_groups
    from platform.payments y where y.id = p_payment_id
  ),
  parts as (
    select (e.value ->> 'rate_bp')::integer as rate_bp,
      coalesce((e.value ->> 'net')::bigint,
        (e.value ->> 'gross')::bigint - coalesce((e.value ->> 'vat')::bigint, 0)) as net,
      coalesce((e.value ->> 'vat')::bigint, 0) as vat
    from p, jsonb_array_elements(
      coalesce(p.rate_groups,
        jsonb_build_array(jsonb_build_object('rate_bp', null, 'gross', p.amount::text)))) e(value)
    union all
    select (e.value ->> 'rate_bp')::integer,
      -coalesce((e.value ->> 'net')::bigint,
        (e.value ->> 'gross')::bigint - coalesce((e.value ->> 'vat')::bigint, 0)),
      -coalesce((e.value ->> 'vat')::bigint, 0)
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
  net as (
    select u.rate_bp, sum(u.net)::bigint as net, sum(u.vat)::bigint as vat
    from parts u
    group by u.rate_bp
  )
  select coalesce(jsonb_agg(
    jsonb_build_object('rate_bp', n.rate_bp, 'net', n.net::text, 'vat', n.vat::text)
    order by n.rate_bp nulls last), '[]'::jsonb)
  from net n
  where n.net <> 0 or n.vat <> 0;
$function$;

revoke all on function platform_private.payment_vat_left(uuid)
  from public, anon, authenticated, service_role;

-- A REFUND'S VAT: the one place that decides it (the header). p_left: what
-- the invoice has left in net and VAT ([{ rate_bp, net, vat }], as
-- payment_vat_left() gives it, or null: nothing is known); p_parts: what the
-- row gives back ([{ rate_bp, gross }]). Answers rate groups as
-- payment_vat() does. For each rate above 0 of which the invoice has at
-- least the gross left: VAT = the formula's, but at least gross less the net
-- left and at most the VAT left, and never below 0 or above the gross. Any
-- other rate: the formula's. apps/platform/lib/papers/templates/v1/check.ts
-- refundVat() is its copy, and papers-credit-notes.test.ts holds the two to
-- the same answer.
create function platform_private.refund_vat(p_left jsonb, p_parts jsonb)
returns jsonb
language sql
immutable
set search_path = ''
set lock_timeout = '6s'
as $function$
  select coalesce(jsonb_agg(
    jsonb_build_object(
      'rate_bp', v.rate_bp, 'gross', v.gross::text, 'net', (v.gross - v.vat)::text,
      'vat', v.vat::text)
    order by v.rate_bp nulls last), '[]'::jsonb)
  from (
    select f.rate_bp, f.gross,
      case
        when f.rate_bp is null or f.rate_bp = 0 or f.gross < 1
          or l.net is null or f.gross > l.net + l.vat
        then f.vat
        else greatest(0, least(f.gross, greatest(f.gross - l.net, least(f.vat, l.vat))))
      end as vat
    from (
      select (e.value ->> 'rate_bp')::integer as rate_bp,
        (e.value ->> 'gross')::bigint as gross, (e.value ->> 'vat')::bigint as vat
      from jsonb_array_elements(platform_private.payment_vat(p_parts)) e(value)
    ) f
    left join (
      select (e.value ->> 'rate_bp')::integer as rate_bp,
        sum((e.value ->> 'net')::bigint)::bigint as net,
        sum((e.value ->> 'vat')::bigint)::bigint as vat
      from jsonb_array_elements(
        case when jsonb_typeof(p_left) = 'array' then p_left else '[]'::jsonb end) e(value)
      group by (e.value ->> 'rate_bp')::integer
    ) l on l.rate_bp = f.rate_bp
  ) v;
$function$;

revoke all on function platform_private.refund_vat(jsonb, jsonb)
  from public, anon, authenticated, service_role;

-- The refund rows a call has planned so far, with one more part: on the
-- payment's row when it has one, else a new row after them. One element per
-- row: { payment_id, amount, parts, plan, look }.
create function platform_private.refund_row_add(
  p_rows jsonb,
  p_payment_id uuid,
  p_amount bigint,
  p_parts jsonb,
  p_plan jsonb,
  p_look boolean
)
returns jsonb
language sql
immutable
set search_path = ''
set lock_timeout = '6s'
as $function$
  select case
    when exists (
      select 1 from jsonb_array_elements(p_rows) e(value)
      where e.value ->> 'payment_id' = p_payment_id::text)
    then (
      select jsonb_agg(
        case when e.value ->> 'payment_id' = p_payment_id::text
          then jsonb_build_object(
            'payment_id', p_payment_id,
            'amount', (e.value ->> 'amount')::bigint + p_amount,
            'parts', (e.value -> 'parts') || p_parts,
            'plan', (e.value -> 'plan') || p_plan,
            'look', (e.value ->> 'look')::boolean or coalesce(p_look, false))
          else e.value
        end
        order by e.ord)
      from jsonb_array_elements(p_rows) with ordinality e(value, ord))
    else p_rows || jsonb_build_array(jsonb_build_object(
      'payment_id', p_payment_id, 'amount', p_amount, 'parts', p_parts, 'plan', p_plan,
      'look', coalesce(p_look, false)))
  end;
$function$;

revoke all on function platform_private.refund_row_add(jsonb, uuid, bigint, jsonb, jsonb, boolean)
  from public, anon, authenticated, service_role;

-- 5. record_refund() --------------------------------------------------------------------------
-- record_refund(): money going back. Each row names the payment it refunds
-- (decision 34) and never exceeds what is left of it, in all and rate by
-- rate (the header). It takes, in order: unplaced money (the payment's, or
-- with no payment named every payment's, oldest first); then the order's
-- credit charges (settling them), each rate group on the payments the rule
-- gives it; then one payment's allocations, the charge named first, else
-- the latest due first, with a negative allocation each, so a refunded
-- charge no longer reads as settled.
--
-- p_refund: the shared fields, plus "payment_id" (required for card and
-- PromptPay; for cash the payments are found when none is named),
-- "charge_id" and "owed_again" (issue 130).
--
-- Answers { ok, payment_id, payment_ids, order_id, kind, amount, placed,
-- balance } (with repeat for a repeat), or { ok: false, reason }:
--   not_found; try_again; invalid_payment (not a payment of this order);
--   refund_exceeds_payment  more than is left of the payment (or, with none
--                           named, of the payments that can give it back);
--   refund_other_payment    staff named a payment that does not fit the
--                           whole of what the refund takes from credit
--                           charges, while one other payment does, with
--                           "payment_id": that one (the header, 4);
--   refund_credit_first     it would reopen a charge while the order has
--                           credit elsewhere that a refund can take, which
--                           would pay the charge straight back;
--   invalid_charge          the charge named holds none of that payment;
--   credit_changed          it would take more off paid charges than
--                           owed_again, with "owed".
create or replace function platform_private.record_refund(p_tenant_id uuid, p_refund jsonb, p_staff boolean)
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
  v_owed_again bigint;
  v_key uuid;
  v_currency text;
  v_repeat uuid;
  v_pay record;
  -- The one payment of a named or picked refund; null when none is.
  v_pay_id uuid;
  v_picked boolean := false;
  v_split boolean := false;
  v_named boolean;
  v_single boolean;
  v_credit_charges bigint;
  v_left bigint;
  v_take bigint;
  v_need bigint;
  v_x bigint;
  v_owed bigint := 0;
  v_stuck bigint := 0;
  v_groups jsonb;
  v_fit jsonb;
  v_group record;
  v_payers uuid[];
  v_pass integer;
  -- Staff named a payment: each payment judged as if it were the one named.
  v_j integer;
  v_sim_inv jsonb;
  v_sim_left bigint;
  v_fits boolean;
  v_pays boolean;
  v_named_fits boolean := true;
  v_named_pays boolean := true;
  v_best uuid;
  v_best_pays boolean := false;
  v_vat_left jsonb;
  v_i integer;
  -- The order's payments, latest first: what a row may still take of each
  -- (v_room), its unplaced money not yet taken (v_free) and what its
  -- invoice has left, rate by rate (v_inv).
  v_pids uuid[] := '{}';
  v_room bigint[] := '{}';
  v_free bigint[] := '{}';
  v_inv jsonb[] := '{}';
  -- The payments whose allocations step 3 takes, by their place above.
  v_from integer[] := '{}';
  -- One element per refund row: { payment_id, amount, parts, plan, look }.
  v_rows jsonb := '[]'::jsonb;
  v_row record;
  v_id uuid;
  v_ids uuid[] := '{}';
begin
  perform platform_private.ledger_request(p_refund, array['payment_id', 'charge_id', 'owed_again']);
  v_order_id := platform_private.json_uuid(p_refund, 'order_id', 'invalid_request');
  v_amount := platform_private.json_whole(p_refund, 'amount', 'invalid_request');
  v_method := p_refund ->> 'method';
  v_received := platform_private.json_time(p_refund, 'received_at', 'invalid_request');
  v_source := case when p_staff then 'staff' else p_refund ->> 'source' end;
  v_payment_id := platform_private.json_uuid(p_refund, 'payment_id', 'invalid_request');
  v_charge_id := platform_private.json_uuid(p_refund, 'charge_id', 'invalid_request');
  v_owed_again := platform_private.json_whole(p_refund, 'owed_again', 'invalid_request');
  v_key := platform_private.json_uuid(p_refund, 'idempotency_key', 'invalid_request');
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
    -- The first call's other rows, by the keys it gave them.
    v_ids := array[v_repeat];
    if v_key is not null then
      v_ids := v_ids || array(
        select p.id
        from generate_series(2, 1 + (
          select count(*)::integer from platform.payments x
          where x.tenant_id = p_tenant_id and x.order_id = v_order_id and x.kind = 'payment'
        )) g(n)
        join platform.payments p
          on p.tenant_id = p_tenant_id
          and p.idempotency_key = md5(v_key::text || ':' || g.n::text)::uuid
          and p.order_id = v_order_id and p.kind = 'refund'
        order by g.n);
    end if;
  else
    perform platform_private.apply_order_credit(p_tenant_id, v_order_id);

    -- The order's payments, latest first.
    for v_row in
      select m.payment_id, m.amount - m.out_amount as left_of, m.free
      from platform_private.payment_money(p_tenant_id, v_order_id) m
      where m.kind = 'payment'
      order by m.received_at desc, m.created_at desc, m.payment_id
    loop
      v_pids := array_append(v_pids, v_row.payment_id);
      v_room := array_append(v_room, greatest(v_row.left_of, 0));
      v_free := array_append(v_free, greatest(v_row.free, 0));
      v_inv := array_append(v_inv, platform_private.payment_invoice_left(v_row.payment_id));
    end loop;

    -- The payment: the one named, else one with that much unplaced (oldest
    -- first), else the latest with that much left.
    v_named := v_payment_id is not null;
    v_single := v_named or (p_refund ->> 'provider') is not null;
    if v_named then
      select m.payment_id, m.amount - m.out_amount as left_of, m.free into v_pay
      from platform_private.payment_money(p_tenant_id, v_order_id) m
      where m.payment_id = v_payment_id and m.kind = 'payment';
      if not found then
        return jsonb_build_object('ok', false, 'reason', 'invalid_payment');
      end if;
      v_picked := true;
    else
      select m.payment_id, m.amount - m.out_amount as left_of, m.free into v_pay
      from platform_private.payment_money(p_tenant_id, v_order_id) m
      where m.kind = 'payment' and m.amount - m.out_amount >= v_amount
      order by (m.free >= v_amount) desc,
        case when m.free >= v_amount then m.received_at end,
        m.received_at desc, m.created_at desc, m.payment_id
      limit 1;
      v_picked := found;
      -- Split (issue 131): no provider reference, and either no payment
      -- has that much left or the pick's plan would reach its allocations
      -- while another payment holds credit.
      if (p_refund ->> 'provider') is null then
        if not v_picked then
          v_split := true;
        else
          select coalesce(sum(-m.open), 0)::bigint into v_credit_charges
          from platform_private.order_charge_money(p_tenant_id, v_order_id) m
          where m.status <> 'void' and m.total < 0 and m.open < 0;
          v_split := v_amount - least(v_amount, greatest(v_pay.free, 0)) - v_credit_charges > 0
            and exists (
              select 1 from platform_private.payment_money(p_tenant_id, v_order_id) m
              where m.payment_id <> v_pay.payment_id and m.free > 0
            );
        end if;
      end if;
      if not v_picked and not v_split then
        return jsonb_build_object('ok', false, 'reason', 'refund_exceeds_payment');
      end if;
    end if;
    if v_picked then
      v_pay_id := v_pay.payment_id;
    end if;
    if v_picked and not v_split and v_amount > v_pay.left_of then
      return jsonb_build_object(
        'ok', false, 'reason', 'refund_exceeds_payment', 'left', v_pay.left_of);
    end if;

    -- Staff named a payment (the header, 4). Each payment that has the
    -- whole amount left is judged as if it were the one named, the named
    -- one first: its unplaced money, then the credit charges, oldest first.
    -- It fits when its invoice has every rate of every credit charge it
    -- would take; it pays when it paid each of those charges that names
    -- what it credits. Refused only when another payment fits and the named
    -- one does not, or fits without having paid while the other paid.
    if p_staff and v_named then
      for v_j in
        select g.j from generate_subscripts(v_pids, 1) g(j)
        where v_pids[g.j] = v_pay_id or v_room[g.j] >= v_amount
        order by (v_pids[g.j] = v_pay_id) desc, g.j
      loop
        v_sim_inv := v_inv[v_j];
        v_sim_left := v_amount;
        v_fits := true;
        v_pays := true;
        v_take := least(v_sim_left, v_free[v_j], v_room[v_j]);
        if v_take > 0 then
          v_fit := platform_private.refund_fit(
            v_sim_inv, platform_private.take_free_parts(v_pids[v_j], v_take));
          v_sim_inv := v_fit -> 'left';
          v_sim_left := v_sim_left - v_take;
        end if;
        for v_row in
          select m.charge_id, -m.open as credit
          from platform_private.order_charge_money(p_tenant_id, v_order_id) m
          where m.status <> 'void' and m.total < 0 and m.open < 0
          order by m.created_at, m.charge_id
        loop
          exit when v_sim_left = 0;
          v_take := least(v_sim_left, v_row.credit);
          v_payers := array(
            select platform_private.refund_credit_payers(p_tenant_id, v_order_id, v_row.charge_id));
          if cardinality(v_payers) > 0 and v_pids[v_j] <> all (v_payers) then
            v_pays := false;
          end if;
          for v_group in
            select (e.value ->> 'rate_bp')::integer as rate_bp,
              -((e.value ->> 'gross')::bigint) as gross
            from jsonb_array_elements(platform_private.charge_split(v_row.charge_id, -v_take))
              with ordinality e(value, ord)
            order by e.ord
          loop
            if platform_private.refund_rate_left(v_sim_inv, v_group.rate_bp) < v_group.gross then
              v_fits := false;
            end if;
            v_sim_inv := platform_private.refund_fit(
              v_sim_inv,
              jsonb_build_array(jsonb_build_object(
                'rate_bp', v_group.rate_bp, 'gross', v_group.gross::text))) -> 'left';
          end loop;
          v_sim_left := v_sim_left - v_take;
        end loop;
        if v_pids[v_j] = v_pay_id then
          v_named_fits := v_fits;
          v_named_pays := v_pays;
          -- Nothing can be better than the one named.
          exit when v_fits and v_pays;
        elsif v_fits and (v_best is null or (v_pays and not v_best_pays)) then
          v_best := v_pids[v_j];
          v_best_pays := v_pays;
        end if;
      end loop;
      if v_best is not null
        and (not v_named_fits or (not v_named_pays and v_best_pays))
      then
        return jsonb_build_object(
          'ok', false, 'reason', 'refund_other_payment', 'payment_id', v_best);
      end if;
    end if;

    -- 1. Unplaced money: the payment's, or (split) every payment's, oldest
    --    first. Never more than is left of the payment it sits on.
    v_left := v_amount;
    if v_split then
      for v_row in
        select m.payment_id, m.free
        from platform_private.payment_money(p_tenant_id, v_order_id) m
        where m.kind = 'payment' and m.free > 0
        order by m.received_at, m.created_at, m.payment_id
      loop
        exit when v_left = 0;
        v_i := array_position(v_pids, v_row.payment_id);
        v_take := least(v_left, v_free[v_i], v_room[v_i]);
        continue when v_take < 1;
        v_fit := platform_private.refund_fit(
          v_inv[v_i], platform_private.take_free_parts(v_pids[v_i], v_take));
        v_inv[v_i] := v_fit -> 'left';
        v_room[v_i] := v_room[v_i] - v_take;
        v_free[v_i] := v_free[v_i] - v_take;
        v_rows := platform_private.refund_row_add(
          v_rows, v_pids[v_i], v_take, v_fit -> 'parts', '[]'::jsonb,
          (v_fit ->> 'look')::boolean);
        v_left := v_left - v_take;
      end loop;
    else
      v_i := array_position(v_pids, v_pay_id);
      v_take := least(v_left, v_free[v_i], v_room[v_i]);
      if v_take > 0 then
        v_fit := platform_private.refund_fit(
          v_inv[v_i], platform_private.take_free_parts(v_pids[v_i], v_take));
        v_inv[v_i] := v_fit -> 'left';
        v_room[v_i] := v_room[v_i] - v_take;
        v_free[v_i] := v_free[v_i] - v_take;
        v_rows := platform_private.refund_row_add(
          v_rows, v_pids[v_i], v_take, v_fit -> 'parts', '[]'::jsonb,
          (v_fit ->> 'look')::boolean);
        v_left := v_left - v_take;
      end if;
    end if;

    -- 2. The order's credit charges, oldest first: each rate group of the
    --    credit on the payments the rule gives it (the header).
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
        v_payers := array(
          select platform_private.refund_credit_payers(p_tenant_id, v_order_id, v_row.charge_id));
        for v_group in
          select (e.value ->> 'rate_bp')::integer as rate_bp,
            -((e.value ->> 'gross')::bigint) as gross
          from jsonb_array_elements(v_groups) with ordinality e(value, ord)
          order by e.ord
        loop
          v_need := v_group.gross;
          if v_single then
            -- One row, on the payment named (or, with a provider's
            -- reference, picked): where its invoice lacks the rate, by the
            -- end of the rule (refund_fit()), and marked.
            v_i := array_position(v_pids, v_pay_id);
            v_fit := platform_private.refund_fit(
              v_inv[v_i],
              jsonb_build_array(jsonb_build_object(
                'rate_bp', v_group.rate_bp, 'gross', v_need::text)));
            v_inv[v_i] := v_fit -> 'left';
            v_room[v_i] := v_room[v_i] - v_need;
            v_rows := platform_private.refund_row_add(
              v_rows, v_pids[v_i], v_need, v_fit -> 'parts',
              jsonb_build_array(jsonb_build_object(
                'charge_id', v_row.charge_id, 'amount', -v_need,
                'groups', jsonb_build_array(jsonb_build_object(
                  'rate_bp', v_group.rate_bp, 'gross', (-v_need)::text)))),
              (v_fit ->> 'look')::boolean);
            v_need := 0;
          else
            -- Pass 1: a payment that paid the credited charge and has the
            -- whole amount of the rate; 2: each of them for what it has;
            -- 3 and 4: the same over the other payments; 5: the end of the
            -- rule, whatever is left of a payment, its VAT its invoice's.
            for v_pass in 1..5 loop
              exit when v_need = 0;
              for v_i in
                select g.j from generate_subscripts(v_pids, 1) g(j)
                where case
                    when v_pass in (1, 2) then v_pids[g.j] = any (v_payers)
                    when v_pass in (3, 4) then v_pids[g.j] <> all (v_payers)
                    else true
                  end
                order by (v_pids[g.j] = any (v_payers)) desc, g.j
              loop
                exit when v_need = 0;
                v_x := least(
                  platform_private.refund_rate_left(v_inv[v_i], v_group.rate_bp), v_room[v_i]);
                v_x := case
                  when v_pass in (1, 3) then case when v_x >= v_need then v_need else 0 end
                  when v_pass in (2, 4) then least(v_need, greatest(v_x, 0))
                  else least(v_need, v_room[v_i])
                end;
                continue when v_x < 1;
                v_fit := platform_private.refund_fit(
                  v_inv[v_i],
                  jsonb_build_array(jsonb_build_object(
                    'rate_bp', v_group.rate_bp, 'gross', v_x::text)));
                v_inv[v_i] := v_fit -> 'left';
                v_room[v_i] := v_room[v_i] - v_x;
                v_rows := platform_private.refund_row_add(
                  v_rows, v_pids[v_i], v_x, v_fit -> 'parts',
                  jsonb_build_array(jsonb_build_object(
                    'charge_id', v_row.charge_id, 'amount', -v_x,
                    'groups', jsonb_build_array(jsonb_build_object(
                      'rate_bp', v_group.rate_bp, 'gross', (-v_x)::text)))),
                  (v_fit ->> 'look')::boolean);
                v_need := v_need - v_x;
              end loop;
            end loop;
            if v_need > 0 then
              -- Nothing is left of any payment.
              return jsonb_build_object('ok', false, 'reason', 'refund_exceeds_payment');
            end if;
          end if;
        end loop;
        v_left := v_left - v_take;
      end loop;
    end if;

    -- 3. One payment's own allocations: what the refund takes off paid
    --    charges (owed again).
    if v_left > 0 then
      -- Credit no row above took and a refund could take: on a withholding
      -- (no refund takes it), or unplaced on another payment that has
      -- something left.
      if exists (
        select 1 from platform_private.payment_money(p_tenant_id, v_order_id) m
        where m.kind <> 'payment' and m.free > 0
      ) or exists (
        select 1 from generate_subscripts(v_pids, 1) g(j)
        where v_free[g.j] > 0 and v_room[g.j] > 0
      ) then
        return jsonb_build_object('ok', false, 'reason', 'refund_credit_first');
      end if;
      -- Unplaced money that can't leave through its own payment (nothing
      -- is left of it): it pays what this step opens straight back.
      select coalesce(sum(f.free), 0)::bigint into v_stuck from unnest(v_free) f(free);
      -- The payment: the one named or picked; else the latest with that
      -- much left; else, for what the stuck money pays back, each payment,
      -- latest first.
      if v_pay_id is not null and v_room[array_position(v_pids, v_pay_id)] >= v_left then
        v_from := array[array_position(v_pids, v_pay_id)];
      else
        select g.j into v_i from generate_subscripts(v_pids, 1) g(j)
        where v_room[g.j] >= v_left
        order by g.j
        limit 1;
        if found then
          v_from := array[v_i];
        elsif v_left <= v_stuck then
          v_from := array(
            select g.j from generate_subscripts(v_pids, 1) g(j)
            where v_room[g.j] > 0 order by g.j);
        else
          return jsonb_build_object('ok', false, 'reason', 'refund_exceeds_payment');
        end if;
      end if;
      if v_charge_id is not null and cardinality(v_from) = 1 and not exists (
        select 1
        from platform.payment_allocations a
        join platform.payments f on f.id = a.payment_id
        where a.charge_id = v_charge_id and a.tenant_id = p_tenant_id and a.order_id = v_order_id
          and (f.id = v_pids[v_from[1]]
            or (f.kind in ('refund', 'credit_write_off') and f.refunds_payment_id = v_pids[v_from[1]])
            or (f.kind = 'chargeback' and f.reverses_payment_id = v_pids[v_from[1]]))
        having sum(a.amount) > 0
      ) then
        return jsonb_build_object('ok', false, 'reason', 'invalid_charge');
      end if;
      foreach v_i in array v_from loop
        exit when v_left = 0;
        v_need := least(v_left, v_room[v_i]);
        for v_row in
          select a.charge_id, sum(a.amount)::bigint as held
          from platform.payment_allocations a
          join platform.payments f on f.id = a.payment_id
          join platform.order_charges c on c.id = a.charge_id
          where a.tenant_id = p_tenant_id and a.order_id = v_order_id and c.total > 0
            and (f.id = v_pids[v_i]
              or (f.kind in ('refund', 'credit_write_off') and f.refunds_payment_id = v_pids[v_i])
              or (f.kind = 'chargeback' and f.reverses_payment_id = v_pids[v_i]))
          group by a.charge_id, c.due_at, c.created_at
          having sum(a.amount) > 0
          order by (a.charge_id = v_charge_id) desc nulls last,
            coalesce(c.due_at, c.created_at) desc, c.created_at desc, a.charge_id desc
        loop
          exit when v_need = 0;
          v_take := least(v_need, v_row.held);
          v_groups := platform_private.charge_split(v_row.charge_id, -v_take);
          v_fit := platform_private.refund_fit(
            v_inv[v_i], platform_private.negate_groups(v_groups));
          v_inv[v_i] := v_fit -> 'left';
          v_room[v_i] := v_room[v_i] - v_take;
          v_rows := platform_private.refund_row_add(
            v_rows, v_pids[v_i], v_take, v_fit -> 'parts',
            jsonb_build_array(jsonb_build_object(
              'charge_id', v_row.charge_id, 'amount', -v_take, 'groups', v_groups)),
            (v_fit ->> 'look')::boolean);
          v_need := v_need - v_take;
          v_left := v_left - v_take;
          v_owed := v_owed + v_take;
        end loop;
      end loop;
    end if;
    if v_left > 0 then
      -- Not reachable: what is left of a payment is its unplaced money plus
      -- what it holds on charges.
      raise exception 'refund_not_placed' using errcode = 'P0001';
    end if;

    -- Issue 130: no more off paid charges than staff agreed to. What the
    -- stuck money pays straight back is not owed again.
    v_owed := greatest(v_owed - v_stuck, 0);
    if v_owed_again is not null and v_owed > v_owed_again then
      return jsonb_build_object('ok', false, 'reason', 'credit_changed', 'owed', v_owed);
    end if;

    -- One refund row per payment, in the order above: the first with the
    -- request's key, row n with md5(key || ':' || n).
    for v_row in
      select e.value, e.ord::integer as n
      from jsonb_array_elements(v_rows) with ordinality e(value, ord)
      order by e.ord
    loop
      -- Each row is on another payment, so what a row's invoice has left is
      -- not changed by the rows before it.
      v_vat_left := platform_private.payment_vat_left((v_row.value ->> 'payment_id')::uuid);
      insert into platform.payments (
        tenant_id, order_id, kind, method, amount, currency, refunds_payment_id, provider,
        provider_ref, source, recorded_by, received_at, idempotency_key, receipt_ref, note,
        rate_groups, invoice_left, vat_from_invoice
      )
      values (
        p_tenant_id, v_order_id, 'refund', v_method, (v_row.value ->> 'amount')::bigint,
        v_currency, (v_row.value ->> 'payment_id')::uuid,
        p_refund ->> 'provider', p_refund ->> 'provider_ref', v_source,
        case when p_staff then platform_private.app_uid() end, v_received,
        case when v_row.n = 1 then v_key
          else md5(v_key::text || ':' || v_row.n::text)::uuid end,
        p_refund ->> 'receipt_ref', p_refund ->> 'note',
        platform_private.refund_vat(v_vat_left, v_row.value -> 'parts'), v_vat_left,
        coalesce((v_row.value ->> 'look')::boolean, false)
      )
      returning id into v_id;
      v_ids := v_ids || v_id;

      insert into platform.payment_allocations (
        tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups
      )
      select p_tenant_id, v_order_id, v_id, (e.value ->> 'charge_id')::uuid,
        (e.value ->> 'amount')::bigint, 'refund', e.value -> 'groups'
      from jsonb_array_elements(v_row.value -> 'plan') with ordinality e(value, ord)
      order by e.ord;
    end loop;

    perform platform_private.apply_order_credit(p_tenant_id, v_order_id);
  end if;

  -- The answer, over every row of this refund (ledger_answer()'s keys, and
  -- payment_ids).
  return (
    select jsonb_build_object(
      'ok', true,
      'payment_id', v_ids[1],
      'payment_ids', to_jsonb(v_ids),
      'order_id', v_order_id,
      'kind', 'refund',
      'amount', sum(p.amount)::bigint,
      'placed', coalesce((
        select sum(a.amount) from platform.payment_allocations a where a.payment_id = any (v_ids)
      ), 0),
      'balance', platform_private.order_balance(p_tenant_id, v_order_id)
    ) || case when v_repeat is not null then jsonb_build_object('repeat', true) else '{}'::jsonb end
    from platform.payments p
    where p.id = any (v_ids) and p.tenant_id = p_tenant_id
  );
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

-- 6. ledger_staff_request() -------------------------------------------------------------------
-- A staff request: nothing in it may say it came from a provider, and the
-- time, when given, is not in the future (five minutes of clock drift) and
-- at most 24 hours back: a paper's date and number follow it.
create or replace function platform_private.ledger_staff_request(p_request jsonb)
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
  if v_received > clock_timestamp() + interval '5 minutes'
    or v_received < clock_timestamp() - interval '24 hours'
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
end;
$function$;

revoke all on function platform_private.ledger_staff_request(jsonb)
  from public, anon, authenticated;

-- 7. The end check ----------------------------------------------------------------------------
do $check$
declare
  v_name text;
begin
  -- The two re-created functions: their bodies alone changed.
  if (
    select count(*) from pg_proc p
    join refund_rule_before b on b.oid = p.oid
    where p.prosecdef = b.prosecdef and p.provolatile = b.provolatile
      and p.proowner = b.proowner and p.proacl::text is not distinct from b.acl
      and array(select unnest(p.proconfig) order by 1)
        = array(select unnest(b.proconfig) order by 1)
  ) <> 2 then
    raise exception 'refund-rule: record_refund() or ledger_staff_request() is not what it was apart from its body';
  end if;
  if not exists (
    select 1 from pg_proc p
    where p.oid = 'platform_private.record_refund(uuid,jsonb,boolean)'::regprocedure
      and p.prosecdef and p.provolatile = 'v'
      and array(select unnest(p.proconfig) order by 1)
        = array['lock_timeout=6s', 'search_path=""']
      and not exists (
        select 1 from aclexplode(p.proacl) a where a.grantee <> p.proowner))
  then
    raise exception 'refund-rule: record_refund() is not a volatile definer, pinned, its owner''s alone';
  end if;

  -- The new functions: pinned, their owner's alone, and what they should be.
  foreach v_name in array array[
    'platform_private.payment_invoice_left(uuid)',
    'platform_private.refund_credit_payers(uuid,uuid,uuid)',
    'platform_private.refund_rate_left(jsonb,integer)',
    'platform_private.refund_fit(jsonb,jsonb)',
    'platform_private.refund_vat(jsonb,jsonb)',
    'platform_private.payment_vat_left(uuid)',
    'platform_private.refund_row_add(jsonb,uuid,bigint,jsonb,jsonb,boolean)']
  loop
    if not exists (
      select 1 from pg_proc p
      where p.oid = to_regprocedure(v_name)
        and array(select unnest(p.proconfig) order by 1)
          = array['lock_timeout=6s', 'search_path=""']
        and p.proacl is not null
        and not exists (
          select 1 from aclexplode(p.proacl) a where a.grantee <> p.proowner)
        -- The three that read tables are stable definers; the four pure
        -- ones are immutable and read nothing.
        and case
          when v_name in (
            'platform_private.payment_invoice_left(uuid)',
            'platform_private.payment_vat_left(uuid)',
            'platform_private.refund_credit_payers(uuid,uuid,uuid)')
          then p.prosecdef and p.provolatile = 's'
          else not p.prosecdef and p.provolatile = 'i' end)
    then
      raise exception 'refund-rule: % is not pinned, not its owner''s alone, or not what it should be', v_name;
    end if;
  end loop;

  if not exists (
    select 1 from pg_attribute a
    where a.attrelid = 'platform.payments'::regclass and a.attname = 'vat_from_invoice'
      and a.atttypid = 'boolean'::regtype and a.attnotnull and a.atthasdef)
  then
    raise exception 'refund-rule: platform.payments.vat_from_invoice is not a boolean, not null, with a default';
  end if;
  if not exists (
    select 1 from pg_attribute a
    join pg_constraint c on c.conrelid = a.attrelid
      and c.conname = 'payments_invoice_left_check' and c.convalidated
    where a.attrelid = 'platform.payments'::regclass and a.attname = 'invoice_left'
      and a.atttypid = 'jsonb'::regtype and not a.attnotnull and not a.atthasdef)
  then
    raise exception 'refund-rule: platform.payments.invoice_left is not a jsonb with its check';
  end if;
end;
$check$;
