-- The mails of a booking on the shop's page (online-booking.md, revision 2,
-- part 5), through the outbox there is (20261205000100, 20270101003200).
--
--  1. What this migration expects to find; lock_timeout.
--  2. notification_outbox: three kinds more, and where an order's are found.
--       booking_confirmed  to the customer, "Booked", by itself
--       booking_new        to the shop, "New online booking", by itself
--       booking_canceled   to the customer, only when staff press Send
--  3. What such a mail says, read when it is sent: booking_mail_true(),
--     booking_mail_facts(). outbox_facts() and outbox_stale(), re-created:
--     one branch more each, nothing else.
--  4. The trigger on orders that queues the first two.
--  5. "Send" beside a canceled online booking: platform.send_booking_canceled()
--     and the read behind it, platform.booking_canceled_mail().
--  6. What a customer's delete erases of these mails.
--  7. The end check.
--
-- A MAIL NEVER STOPS A BOOKING. The trigger writes two small rows in the
-- booking's own transaction, in a block of its own: whatever goes wrong there
-- is undone alone, a warning names its code, and the booking stands. Nothing
-- is worked out there: a row holds the order's id and the language booked in.
--
-- WHAT IS TRUE THEN. Everything else is read just before the send, by the
-- order's id: a booking canceled, moved, repriced or merged meanwhile is told
-- as it is, or not at all. A retry follows 20270101003200's rule: the same
-- words to the same address, or nothing.
--
-- ONE CONFIRMATION. The key is booking_confirmed:<order>, whatever queues it:
-- a confirmation for orders made at the counter (not built yet) uses the same
-- kind and key, so that no order ever gets two.
--
-- WHAT WAS TYPED ON THE PAGE. The customer's name, phone and hotel are in the
-- facts of the shop's mail alone. The mail to the customer never has them:
-- anybody can type anybody's address there.
--
-- Locks (root CLAUDE.md, the booking mails): the trigger inserts new rows,
-- class 3.9. send_booking_canceled() takes the order's row, then inserts.
-- customers_erase_messages() holds the customer's row (the delete's), then
-- takes outbox rows in id order.

-- 1. ------------------------------------------------------------------------------------------
do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in
    select * from (values
      ('platform_private.outbox_facts(platform.notification_outbox,timestamptz)',
        '04743d91ee5c77ec5f6876bcda73c248'),
      ('platform_private.outbox_stale(platform.notification_outbox,timestamptz)',
        '55e665ee6578c5543c5c3e565ce029d4')
    ) as t(name, md5)
  loop
    if to_regprocedure(v.name) is null then
      raise exception '% is missing', v.name;
    end if;
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.md5 then
      raise exception '% is not the body its latest migration left (md5 %, expected %)',
        v.name, v_md5, v.md5;
    end if;
  end loop;
end;
$guard$;

create temporary table booking_mails_before on commit drop as
select p.oid, p.proowner, p.proacl::text as acl, p.proconfig, p.prosecdef, p.provolatile
from pg_proc p
where p.oid in (
  'platform_private.outbox_facts(platform.notification_outbox,timestamptz)'::regprocedure,
  'platform_private.outbox_stale(platform.notification_outbox,timestamptz)'::regprocedure);

-- 2. The outbox -------------------------------------------------------------------------------
alter table platform.notification_outbox
  drop constraint notification_outbox_kind_check,
  add constraint notification_outbox_kind_check check (kind in (
    'renewal_reminder', 'renewal_expired', 'renewal_digest',
    'end_of_rental', 'overdue_staff', 'overdue_customer',
    'booking_confirmed', 'booking_new', 'booking_canceled'));

create index notification_outbox_booking_idx
  on platform.notification_outbox (tenant_id, (payload ->> 'order_id'))
  where kind in ('booking_confirmed', 'booking_new', 'booking_canceled');
-- Whose details a shop's mail was tried with: their delete finds it by this.
create index notification_outbox_booking_customer_idx
  on platform.notification_outbox (tenant_id, (tried_payload #>> '{customer,id}'))
  where kind = 'booking_new';

-- 3. What it says, as it is now ---------------------------------------------------------------

-- Whether such a mail is still true, and still of use.
--   confirmed, new: the order is booked, and its pickup is ahead (or the mail
--     is not an hour old: a booking for right now).
--   canceled: the order is canceled, by the cancel the mail was sent for.
-- Never for a deleted customer.
create function platform_private.booking_mail_true(
  p_row platform.notification_outbox, p_now timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select exists (
    select 1 from platform.orders o
    where o.tenant_id = p_row.tenant_id and o.id = (p_row.payload ->> 'order_id')::uuid
      and case when p_row.kind = 'booking_canceled'
        then o.status = 'canceled'
          and o.canceled_at = (p_row.payload ->> 'canceled_at')::timestamptz
        else o.status = 'booked' and exists (
          select 1 from platform.rentals n
          where n.tenant_id = o.tenant_id and n.order_id = o.id
            and n.status = 'booked' and n.parent_rental_id is null
            and greatest(n.starts_at, p_row.due_at + interval '1 hour') > p_now) end
      and not exists (
        select 1 from platform.customers c
        where c.tenant_id = o.tenant_id and c.anonymised_at is not null
          and c.id = platform_private.merged_customer(o.tenant_id, o.customer_id)));
$function$;

revoke all on function platform_private.booking_mail_true(platform.notification_outbox, timestamptz)
  from public, anon, authenticated, service_role;

-- The booking, as it is now: apps/platform/lib/outbox/booking-mail.ts words
-- it. A canceled order's lines are those its cancel took, as restore_order()
-- finds them. Amounts are text, in minor units.
create function platform_private.booking_mail_facts(p_row platform.notification_outbox)
returns jsonb
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  with the_order as (
    select o.* from platform.orders o
    where o.tenant_id = p_row.tenant_id and o.id = (p_row.payload ->> 'order_id')::uuid
  ),
  lines as (
    select n.*, p.name
    from the_order o
    join platform.rentals n on n.tenant_id = o.tenant_id and n.order_id = o.id
      and case when o.status = 'canceled'
        then n.status = 'canceled' and n.canceled_at = o.canceled_at
        else n.status = 'booked' end
    join platform.products p on p.tenant_id = n.tenant_id and p.id = n.product_id
  ),
  place as (
    select l.* from platform.locations l
    where l.tenant_id = p_row.tenant_id
      and l.id = (select n.location_id from lines n order by n.position, n.id limit 1)
  ),
  money as (
    select platform_private.order_money_core(o.tenant_id, o.id) as m from the_order o
  )
  select jsonb_build_object(
      'code', o.code,
      'timezone', l.timezone,
      'currency', o.currency,
      'bikes', (
        select jsonb_agg(jsonb_build_object('name', b.name, 'quantity', b.quantity,
          'starts_at', platform_private.json_time_text(b.starts_at),
          'ends_at', platform_private.json_time_text(b.ends_at)) order by b.first, b.name)
        from (
          select n.name, n.starts_at, n.ends_at, sum(n.quantity) as quantity,
            min(n.position) as first
          from lines n where n.parent_rental_id is null
          group by n.name, n.starts_at, n.ends_at) b),
      'extras', coalesce((
        select jsonb_agg(jsonb_build_object('name', e.name, 'quantity', e.quantity)
          order by e.first, e.name)
        from (
          select n.name, sum(n.quantity) as quantity, min(n.position) as first
          from lines n where n.parent_rental_id is not null group by n.name) e), '[]'::jsonb),
      'place', jsonb_build_object('address', l.address, 'maps_url', l.maps_url,
        'phone', l.phone, 'whatsapp', l.whatsapp))
    -- The shop's has only what it prints: a retry whose facts have changed
    -- isn't sent, and a payment is no change to it.
    - case when p_row.kind = 'booking_new' then 'place' else '' end
    -- Nothing of money in a canceled booking's: it is another matter.
    || case when p_row.kind = 'booking_canceled' then '{}'::jsonb else jsonb_build_object(
      'total', (
        select coalesce(sum((c.value ->> 'total')::bigint), 0)::text
        from jsonb_array_elements(m.m -> 'charges') c(value)
        where c.value ->> 'status' <> 'void')) end
    || case when p_row.kind <> 'booking_confirmed' then '{}'::jsonb else jsonb_build_object(
      'paid', greatest((m.m ->> 'paid')::bigint, 0)::text,
      'rental_open', greatest((m.m ->> 'balance')::bigint, 0)::text,
      -- Still to pay for the deposit: the deposit rule's one number
      -- (20270101003740), never what was asked less what is held.
      'deposit', m.m ->> 'deposit_due',
      'due', (greatest((m.m ->> 'balance')::bigint, 0)
        + (m.m ->> 'deposit_due')::bigint)::text,
      'cancel_text', (
        select s.cancel_text from platform.online_booking_settings s
        where s.tenant_id = o.tenant_id)) end
    || case when p_row.kind <> 'booking_new' then '{}'::jsonb else jsonb_build_object(
      'order_number', o.number,
      'slug', t.slug,
      'customer', (
        -- The id isn't printed: this customer's delete erases by it.
        select jsonb_build_object('id', c.id, 'name', c.full_name, 'phone', c.phone,
          'hotel', c.local_address)
        from platform.customers c
        where c.tenant_id = o.tenant_id
          and c.id = platform_private.merged_customer(o.tenant_id, o.customer_id))) end
  from the_order o
  join platform.tenants t on t.id = o.tenant_id
  cross join place l
  cross join money m;
$function$;

revoke all on function platform_private.booking_mail_facts(platform.notification_outbox)
  from public, anon, authenticated, service_role;

-- As 20270101003200 left them, with one branch more each.
create or replace function platform_private.outbox_facts(
  p_row platform.notification_outbox, p_now timestamptz)
returns jsonb
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select case
    when p_row.kind in ('end_of_rental', 'overdue_staff', 'overdue_customer') then (
      select p_row.payload || jsonb_build_object('rentals', jsonb_agg(
          platform_private.rental_fact(d.rental_id, d.product_name, d.plate, d.ends_at)
          order by d.product_name, d.plate, d.rental_id))
      from platform_private.rentals_past_end(p_now, p_row.tenant_id) d
      where d.order_id = (p_row.payload ->> 'order_id')::uuid
        and d.location_id = (p_row.payload ->> 'location_id')::uuid
        and d.ends_at = (p_row.payload ->> 'ends_at')::timestamptz
      having count(*) > 0)
    when p_row.kind in ('renewal_reminder', 'renewal_expired') then (
      select p_row.payload || jsonb_build_object('plate', u.plate)
      from platform.unit_renewals r
      join platform.units u on u.id = r.unit_id and u.tenant_id = r.tenant_id
      where r.tenant_id = p_row.tenant_id
        and r.id = (p_row.payload ->> 'renewal_id')::uuid
        and r.unit_id = (p_row.payload ->> 'unit_id')::uuid
        and r.kind = p_row.payload ->> 'renewal_kind'
        and r.expires_at = (p_row.payload ->> 'expires_at')::date
        and platform_private.renewal_current(r.tenant_id, r.id))
    when p_row.kind = 'renewal_digest' then (
      select p_row.payload || jsonb_build_object('items', jsonb_agg(
          jsonb_build_object('renewal_id', r.id, 'unit_id', r.unit_id,
            'plate', u.plate, 'renewal_kind', r.kind, 'expires_at', r.expires_at)
          order by r.expires_at, u.plate, r.id))
      from platform.unit_renewals r
      join platform.units u on u.id = r.unit_id and u.tenant_id = r.tenant_id
      where r.tenant_id = p_row.tenant_id
        and date_trunc('month', r.expires_at::timestamp)
          = to_date(p_row.payload ->> 'month', 'YYYY-MM')::timestamp
        and platform_private.renewal_current(r.tenant_id, r.id)
      having count(*) > 0)
    when p_row.kind in ('booking_confirmed', 'booking_new', 'booking_canceled')
      and platform_private.booking_mail_true(p_row, p_now)
      then p_row.payload || platform_private.booking_mail_facts(p_row)
  end;
$function$;

create or replace function platform_private.outbox_stale(
  p_row platform.notification_outbox, p_now timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select (p_row.stale_after is not null and p_row.stale_after <= p_now)
    or case
      when p_row.kind in ('end_of_rental', 'overdue_staff', 'overdue_customer') then
        not exists (
          select 1
          from platform.orders o
          join platform.rentals n on n.tenant_id = o.tenant_id and n.order_id = o.id
          join platform.reservations r
            on r.tenant_id = n.tenant_id and r.rental_id = n.id and r.state = 'out'
          where o.tenant_id = p_row.tenant_id
            and o.id = (p_row.payload ->> 'order_id')::uuid
            and o.status = 'booked' and n.status = 'booked' and n.parent_rental_id is null
            -- The place as booked, as rentals_past_end() has it; a bike swapped in
            -- elsewhere has its reservation there.
            and n.location_id = (p_row.payload ->> 'location_id')::uuid
            and n.ends_at = (p_row.payload ->> 'ends_at')::timestamptz)
      when p_row.kind in ('renewal_reminder', 'renewal_expired') then
        not exists (
          select 1 from platform.unit_renewals r
          where r.tenant_id = p_row.tenant_id
            and r.id = (p_row.payload ->> 'renewal_id')::uuid
            and r.unit_id = (p_row.payload ->> 'unit_id')::uuid
            and r.kind = p_row.payload ->> 'renewal_kind'
            and r.expires_at = (p_row.payload ->> 'expires_at')::date
            and platform_private.renewal_current(r.tenant_id, r.id))
      when p_row.kind = 'renewal_digest' then
        platform_private.outbox_facts(p_row, p_now) is null
      when p_row.kind in ('booking_confirmed', 'booking_new', 'booking_canceled') then
        not platform_private.booking_mail_true(p_row, p_now)
      else false
    end;
$function$;

-- 4. Booked: two messages, or none ------------------------------------------------------------
-- On an order of the shop's page that becomes `booked`: at once when nothing
-- is paid, or when its payment confirms the hold. An order put back to booked
-- (restored, unarchived, reserved again) has its keys already.
create function platform_private.orders_booking_mails()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_payload jsonb;
begin
  if tg_op = 'UPDATE' and old.status not in ('new', 'requested', 'draft') then
    return null;
  end if;
  begin
    v_payload := jsonb_build_object('order_id', new.id, 'language', (
      select c.language from platform.customers c
      where c.tenant_id = new.tenant_id and c.id = new.customer_id));
    insert into platform.notification_outbox
      (tenant_id, kind, dedupe_key, payload, recipient, customer_id, due_at, stale_after)
    select new.tenant_id, k.kind, k.kind || ':' || new.id, v_payload, k.recipient,
      k.customer_id, now(), now() + interval '24 hours'
    from (values
      ('booking_confirmed', 'customer', new.customer_id),
      ('booking_new', 'shop', null)) as k(kind, recipient, customer_id)
    where k.recipient = 'shop' or k.customer_id is not null
    on conflict (tenant_id, dedupe_key) do nothing;
  exception when others then
    -- The code and no more: a message could name what was written.
    raise warning 'orders_booking_mails: no mail queued (%)', sqlstate;
  end;
  return null;
end;
$function$;

revoke all on function platform_private.orders_booking_mails()
  from public, anon, authenticated, service_role;

create trigger orders_booking_mails
after insert or update of status on platform.orders
for each row
when (new.channel = 'booking_page' and new.status = 'booked')
execute function platform_private.orders_booking_mails();

-- 5. Canceled: only when staff press Send -----------------------------------------------------

-- Where the mail about an online booking's cancel stands. Null: there is none
-- to speak of (another kind of order, not canceled, a hold that ran out, an
-- order that was only held and never booked, its time is over, the customer
-- deleted). Else { state, at }:
--   offer      nobody has pressed Send since this cancel
--   no_email   and there is no address to send to
--   waiting    in the outbox; `at` when Send was pressed
--   sent       `at` when it left
--   not_sent   it ended without reaching anybody: Send can be pressed again
--   unclear    tried, and nobody knows whether it arrived
create function platform_private.booking_canceled_state(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select case
    when x.id is null and c.email is null then jsonb_build_object('state', 'no_email')
    when x.id is null then jsonb_build_object('state', 'offer')
    when x.status = 'queued' then jsonb_build_object('state', 'waiting', 'at', x.created_at)
    when x.status = 'sent' then jsonb_build_object('state', 'sent', 'at', x.sent_at)
    when x.first_tried_at is not null
      then jsonb_build_object('state', 'unclear', 'at', x.first_tried_at)
    when c.email is null then jsonb_build_object('state', 'no_email')
    else jsonb_build_object('state', 'not_sent', 'at', x.created_at) end
  from platform.orders o
  join platform.customers c on c.tenant_id = o.tenant_id and c.anonymised_at is null
    and c.id = platform_private.merged_customer(o.tenant_id, o.customer_id)
  left join lateral (
    select m.* from platform.notification_outbox m
    where m.tenant_id = o.tenant_id and m.kind = 'booking_canceled'
      and m.payload ->> 'order_id' = o.id::text
      and (m.payload ->> 'canceled_at')::timestamptz = o.canceled_at
    order by m.id desc limit 1) x on true
  where o.tenant_id = p_tenant_id and o.id = p_order_id
    and o.channel = 'booking_page' and o.status = 'canceled'
    and o.cancelled_by is distinct from 'system'
    -- Booked once: nobody is told that a booking is canceled which they never
    -- had. The history has every change of an order's status.
    and exists (
      select 1 from platform.audit_events a
      where a.tenant_id = o.tenant_id and a.entity = 'orders' and a.entity_id = o.id::text
        and a.after ->> 'status' = 'booked')
    and exists (
      select 1 from platform.rentals n
      where n.tenant_id = o.tenant_id and n.order_id = o.id
        and n.canceled_at = o.canceled_at and n.ends_at > now());
$function$;

revoke all on function platform_private.booking_canceled_state(uuid, uuid)
  from public, anon, authenticated, service_role;

-- The same for the order's page: for who may cancel the order, null for
-- anybody else.
create function platform.booking_canceled_mail(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select case when platform_private.order_caller(p_tenant_id, p_order_id, 'cancel', 'cancel') = 'ok'
    then platform_private.booking_canceled_state(p_tenant_id, p_order_id) end;
$function$;

revoke all on function platform.booking_canceled_mail(uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.booking_canceled_mail(uuid, uuid) to authenticated;

-- Send: puts the mail into the outbox, once per cancel. Pressed twice, or by
-- two people, it answers where the first one stands. One that may have
-- arrived is sent again only with p_again: whoever asks has read that.
-- Answers { ok: true, state, at } or { ok: false, reason }: not_allowed,
-- not_found, nothing_to_send, no_email, may_have_been_sent.
-- Locks: the order's row, first; then the insert (class 3.9).
create function platform.send_booking_canceled(
  p_tenant_id uuid, p_order_id uuid, p_again boolean default false)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_caller text := platform_private.order_caller(p_tenant_id, p_order_id, 'cancel', 'cancel');
  v_state text;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  perform 1 from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = p_order_id
  for no key update;
  v_state := platform_private.booking_canceled_state(p_tenant_id, p_order_id) ->> 'state';
  if v_state is null then
    return jsonb_build_object('ok', false, 'reason', 'nothing_to_send');
  elsif v_state = 'no_email' then
    return jsonb_build_object('ok', false, 'reason', 'no_email');
  elsif v_state = 'unclear' and p_again is not true then
    return jsonb_build_object('ok', false, 'reason', 'may_have_been_sent');
  elsif v_state in ('offer', 'not_sent', 'unclear') then
    insert into platform.notification_outbox
      (tenant_id, kind, dedupe_key, payload, recipient, customer_id, due_at, stale_after)
    select o.tenant_id, 'booking_canceled',
      'booking_canceled:' || o.id || ':' || (
        select count(*) + 1 from platform.notification_outbox x
        where x.tenant_id = o.tenant_id and x.kind = 'booking_canceled'
          and x.payload ->> 'order_id' = o.id::text),
      jsonb_build_object('order_id', o.id, 'canceled_at', o.canceled_at,
        -- The language booked in, as the confirmation has it.
        'language', coalesce((
          select b.payload ->> 'language' from platform.notification_outbox b
          where b.tenant_id = o.tenant_id and b.dedupe_key = 'booking_confirmed:' || o.id),
          c.language)),
      'customer', c.id, now(), now() + interval '24 hours'
    from platform.orders o
    join platform.customers c on c.tenant_id = o.tenant_id
      and c.id = platform_private.merged_customer(o.tenant_id, o.customer_id)
    where o.tenant_id = p_tenant_id and o.id = p_order_id;
  end if;
  return jsonb_build_object('ok', true)
    || platform_private.booking_canceled_state(p_tenant_id, p_order_id);
end;
$function$;

revoke all on function platform.send_booking_canceled(uuid, uuid, boolean)
  from public, anon, authenticated, service_role;
grant execute on function platform.send_booking_canceled(uuid, uuid, boolean) to authenticated;

-- "Booked" that never reached the customer, for good: given up after its
-- tries, or tried in vain and then too old, or changed since the first try (a
-- retry is the first try's words or nothing), or never tried in its 24 hours.
-- The last one only for a booking made since p_since, when sending was
-- switched on: before that nothing was meant to go. For who may cancel the
-- order, and only while its pickup is still ahead: afterwards nobody needs it.
create function platform.booking_mail_failed(
  p_tenant_id uuid, p_order_id uuid, p_since timestamptz default null)
returns boolean
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select platform_private.order_caller(p_tenant_id, p_order_id, 'cancel', 'cancel') = 'ok'
    and exists (
      select 1 from platform.notification_outbox m
      join platform.orders o on o.tenant_id = m.tenant_id and o.id = p_order_id
      where m.tenant_id = p_tenant_id and m.kind = 'booking_confirmed'
        and m.payload ->> 'order_id' = p_order_id::text
        and o.status = 'booked'
        and (m.status = 'failed'
          or m.status = 'cancelled' and m.last_error = 'facts_changed'
            and m.first_tried_at is not null
          -- Too old; still `queued` when no run has come by since.
          or (m.status = 'expired' or m.status = 'queued' and m.stale_after <= now())
            and (m.first_tried_at is not null or m.created_at >= p_since))
        and exists (
          select 1 from platform.reservations r
          where r.tenant_id = o.tenant_id and r.booking_id = o.id and r.state = 'reserved'));
$function$;

revoke all on function platform.booking_mail_failed(uuid, uuid, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function platform.booking_mail_failed(uuid, uuid, timestamptz) to authenticated;

-- 6. A deleted customer -----------------------------------------------------------------------
-- In the delete's own transaction, which holds the customer's row FOR UPDATE
-- (as customers_erase_papers()). Of the mails about that customer's bookings:
-- a waiting one ends, and from the shop's the name, the phone and the hotel
-- go, with the words it was sent in. The customer's own mails never had them.
-- A shop's mail is found by the customer it was tried with as well: the order
-- may be on somebody else since, and the one it names merged into this one.
-- One update per row, in id order.
create function platform_private.customers_erase_messages()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_id bigint;
begin
  for v_id in
    select x.id
    from platform.notification_outbox x
    where x.id in (
      select b.id
      from platform.orders o
      join platform.notification_outbox b on b.tenant_id = o.tenant_id
        and b.kind in ('booking_confirmed', 'booking_new', 'booking_canceled')
        and b.payload ->> 'order_id' = o.id::text
      where o.tenant_id = new.tenant_id and o.customer_id = new.id
        and (b.status = 'queued' or b.kind = 'booking_new')
      union
      select b.id
      from (
        with recursive same (id) as (
          select new.id
          union
          select c.id from same s
          join platform.customers c on c.tenant_id = new.tenant_id and c.merged_into_id = s.id)
        select s.id from same s) s
      join platform.notification_outbox b on b.tenant_id = new.tenant_id
        and b.kind = 'booking_new' and b.tried_payload #>> '{customer,id}' = s.id::text)
    order by x.id
    for update of x
  loop
    update platform.notification_outbox x
    set status = case when x.status = 'queued' then 'cancelled' else x.status end,
      last_error = case when x.status = 'queued' then 'customer_deleted' else x.last_error end,
      held_reason = null,
      claimed_until = null,
      payload = x.payload - 'customer',
      tried_payload = x.tried_payload - 'customer',
      words = case when x.kind = 'booking_new' and x.words is not null
        then '{"erased": true}'::jsonb else x.words end
    where x.id = v_id;
  end loop;
  return null;
end;
$function$;

revoke all on function platform_private.customers_erase_messages()
  from public, anon, authenticated, service_role;

create trigger customers_erase_messages
after update of anonymised_at on platform.customers
for each row
when (old.anonymised_at is null and new.anonymised_at is not null)
execute function platform_private.customers_erase_messages();

-- 7. The end check ----------------------------------------------------------------------------
do $check$
declare
  v record;
begin
  for v in
    select * from (values
      ('platform_private.booking_mail_true(platform.notification_outbox,timestamptz)', 's', true, array[]::text[]),
      ('platform_private.booking_mail_facts(platform.notification_outbox)', 's', true, array[]::text[]),
      ('platform_private.booking_canceled_state(uuid,uuid)', 's', true, array[]::text[]),
      ('platform_private.orders_booking_mails()', 'v', false, array[]::text[]),
      ('platform_private.customers_erase_messages()', 'v', false, array[]::text[]),
      ('platform.booking_canceled_mail(uuid,uuid)', 's', true, array['authenticated']),
      ('platform.booking_mail_failed(uuid,uuid,timestamptz)', 's', true, array['authenticated']),
      ('platform.send_booking_canceled(uuid,uuid,boolean)', 'v', true, array['authenticated'])
    ) as t(name, volatility, waits, grantees)
  loop
    if not exists (
      select 1 from pg_proc p
      where p.oid = to_regprocedure(v.name)
        and p.prosecdef and p.provolatile::text = v.volatility
        and array(select unnest(p.proconfig) order by 1) = case when v.waits
          then array['lock_timeout=6s', 'search_path=""'] else array['search_path=""'] end
        and p.proacl is not null
        and array(
          select case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end
          from aclexplode(p.proacl) a
          where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner
          order by 1) = v.grantees)
    then
      raise exception 'booking-mails: % is not a pinned definer for exactly who may call it', v.name;
    end if;
  end loop;
  if (select count(*) from pg_proc p join booking_mails_before b on b.oid = p.oid
      where p.proowner = b.proowner and p.proacl::text is not distinct from b.acl
        and p.proconfig is not distinct from b.proconfig
        and p.prosecdef = b.prosecdef and p.provolatile = b.provolatile) <> 2
  then
    raise exception 'booking-mails: a re-created function is not what it was apart from its body';
  end if;
end;
$check$;
