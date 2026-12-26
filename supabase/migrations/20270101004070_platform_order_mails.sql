-- Papers by email, late rentals on Send, the messages of an order, and what
-- the provider reports back (documents-and-emails.md, section 11, part 3.2),
-- through the outbox there is (20261205000100, 20270101003200, 20270101003910).
--
--  1. What this migration expects to find; lock_timeout.
--  2. notification_outbox: two kinds more; the address that was shown when
--     Send was pressed; what came back or arrived. returned_addresses, new.
--  3. Small ones: address_print(), goes_by_itself(), send_limits(),
--     too_many_today(), one_press_at_a_time(), reply_address(),
--     mail_standing().
--  4. What can be sent for an order: late_mails_core(), paper_mail_true(),
--     order_mail_offers(), mail_state().
--  5. outbox_facts(), outbox_stale(), start_outbox_send(),
--     keep_outbox_words(), re-created.
--  6. queue_due_messages(), re-created: to the shop alone. What it had put in
--     the outbox for customers is skipped.
--  7. The doors: order_mails(), late_mails(), send_order_mail(),
--     agreement_for_mail(), mail_came_back(), mail_arrived(),
--     shop_mail_returned(); send_booking_canceled(), re-created.
--  8. customers_erase_messages(), re-created.
--  9. The end check.
--
-- WHOM A PAPER GOES TO. Its order's customer of now, at the address staff saw
-- large before they pressed. A paper or an agreement made for one customer is
-- never offered for another one (a merge is no other one). Between the press
-- and the first try the address may change: then nothing goes, and staff
-- press again. A retry follows 20270101003200's rule.
--
-- ONCE FOR EACH PRESS. The screen says which message it knows as the last one
-- (`last`). When there is a newer one, somebody pressed already: no second,
-- and the answer says where that one stands.
--
-- THE PDF is made by the sender just before the send and kept nowhere. The
-- first try keeps its name and its SHA-256 beside its words, so that a retry
-- can tell that it is the very same file, or sends nothing.
--
-- NO ADDRESS IS STORED here either: fingerprints alone. An address that sent
-- one of a shop's emails back for good, or complained, gets none of that
-- shop's any more by itself. The fingerprint is the address's, so another
-- address on the customer ends it. Only a customer's address: the shop's own
-- is never blocked; the Dashboard says that it sent an email back. "Delete
-- customer" clears the fingerprints of that customer's addresses.
--
-- AT MOST SO MANY A DAY BY HAND: send_limits() has the numbers.
--
-- Locks (root CLAUDE.md, the order's mails): send_order_mail() and
-- send_booking_canceled() take the shop's lock for presses (1a05, before
-- class 1, with nothing in hand), then the order's row, then insert.
-- mail_came_back() and mail_arrived() take the one outbox row; the first then
-- inserts. The reads take none.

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
        'b8aa0e67d100c0acc51962f18beea23f'),
      ('platform_private.outbox_stale(platform.notification_outbox,timestamptz)',
        '445780d2967b462c24b7378c608800c6'),
      ('platform.start_outbox_send(bigint,integer,timestamptz)',
        'ea4f9db2fca58d36b3b3bb3c6a065544'),
      ('platform.keep_outbox_words(bigint,integer,jsonb,timestamptz)',
        'e5dbfe564f59896626c7471764ba0056'),
      ('platform_private.queue_due_messages(timestamptz,uuid)',
        '5b3c831b4a03e17e71ac2e89492ac0e4'),
      ('platform_private.customers_erase_messages()',
        '25ab44fd15cd6081100415da4bfb147e'),
      ('platform_private.outbox_customer(platform.notification_outbox)',
        'b8a7d9655c71809f6794358c67aacc54'),
      ('platform_private.outbox_addresses(uuid,text,uuid)',
        'e87be02de0bc59e6ca96cbd8364a7da8'),
      ('platform_private.outbox_ending(platform.notification_outbox,timestamptz)',
        '6f742bda367e74eaf2814cbe0b49ccde'),
      ('platform_private.merged_customer(uuid,uuid)',
        '22284e6695034fdc93cdf8be2f5322fc'),
      ('platform_private.rentals_past_end(timestamptz,uuid)',
        'a27d8c53f5d2fe0c9edae1437a83ced6'),
      ('platform_private.queue_renewal_notifications(timestamptz)',
        '09a2951c849578f5b615efe3300c9295'),
      ('platform.finish_outbox_message(bigint,integer,text,timestamptz,text)',
        'a3c939db3f108afbb796cd669b511dfb'),
      ('platform.send_booking_canceled(uuid,uuid,boolean)',
        '925e076aada00a43817bc565776fd2bb')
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

-- What the re-created ones are apart from their bodies, to compare at the end.
create temporary table order_mails_before on commit drop as
select p.oid, p.proowner, p.proacl::text as acl, p.proconfig, p.prosecdef, p.provolatile
from pg_proc p
where p.oid in (
  'platform_private.outbox_facts(platform.notification_outbox,timestamptz)'::regprocedure,
  'platform_private.outbox_stale(platform.notification_outbox,timestamptz)'::regprocedure,
  'platform.start_outbox_send(bigint,integer,timestamptz)'::regprocedure,
  'platform.keep_outbox_words(bigint,integer,jsonb,timestamptz)'::regprocedure,
  'platform_private.queue_due_messages(timestamptz,uuid)'::regprocedure,
  'platform_private.customers_erase_messages()'::regprocedure,
  'platform.send_booking_canceled(uuid,uuid,boolean)'::regprocedure);

-- 2. The outbox -------------------------------------------------------------------------------
alter table platform.notification_outbox
  drop constraint notification_outbox_kind_check,
  add constraint notification_outbox_kind_check check (kind in (
    'renewal_reminder', 'renewal_expired', 'renewal_digest',
    'end_of_rental', 'overdue_staff', 'overdue_customer',
    'booking_confirmed', 'booking_new', 'booking_canceled',
    'paper', 'agreement')),
  -- The fingerprint (address_print()) of the address that was on the screen
  -- when Send was pressed. The first try goes there or nowhere. Null: the
  -- message goes by itself, or was pressed where no address was shown.
  add column shown_address text,
  -- The provider's report: it came back, or the reader called it spam.
  add column returned_at timestamptz,
  add column returned_why text
    constraint notification_outbox_returned_why_check
    check (returned_why in ('returned', 'complained')),
  add constraint notification_outbox_returned_check
    check ((returned_at is null) = (returned_why is null)
      and (returned_at is null or first_tried_at is not null)),
  -- The provider's report that an email to the shop itself arrived.
  add column delivered_at timestamptz;

-- Every message of an order, whatever its kind.
create index notification_outbox_messages_idx
  on platform.notification_outbox (tenant_id, (payload ->> 'order_id'))
  where payload ->> 'order_id' is not null;

-- What a shop sent in a day; what came back from its own address, and what
-- arrived there; a deleted customer's messages.
create index notification_outbox_created_idx
  on platform.notification_outbox (tenant_id, created_at);
create index notification_outbox_shop_reports_idx
  on platform.notification_outbox (tenant_id, first_tried_at)
  where recipient = 'shop' and (returned_at is not null or delivered_at is not null);
create index notification_outbox_customer_idx
  on platform.notification_outbox (tenant_id, customer_id) where customer_id is not null;

create table platform_private.returned_addresses (
  tenant_id uuid not null constraint returned_addresses_tenant_id_fkey
    references platform.tenants (id) on delete cascade,
  -- address_print(): never the address.
  address text not null constraint returned_addresses_address_check
    check (address ~ '^[0-9a-f]{64}$'),
  why text not null constraint returned_addresses_why_check
    check (why in ('returned', 'complained')),
  reported_at timestamptz not null,
  -- Whose address it was: a PLAIN id, no key, so that a report takes no
  -- customer's row. Their delete finds an earlier address by it.
  customer_id uuid,
  constraint returned_addresses_pkey primary key (tenant_id, address)
);
comment on table platform_private.returned_addresses is
  'Fingerprints of the customers'' addresses that sent one of a shop''s emails back for good or complained: they get none of that shop''s any more by themselves. Written by platform.mail_came_back() alone, cleared with their customer.';
alter table platform_private.returned_addresses enable row level security;
revoke all on table platform_private.returned_addresses
  from public, anon, authenticated, service_role;

-- 3. Small ones -------------------------------------------------------------------------------

-- An address's fingerprint within one shop, small and capital letters alike.
create function platform_private.address_print(p_tenant_id uuid, p_address text)
returns text
language sql
immutable
security definer
set search_path = ''
as $function$
  select encode(sha256(convert_to(p_tenant_id || ' ' || lower(btrim(p_address)), 'UTF8')), 'hex');
$function$;

-- Whether a message goes without anybody pressing Send.
create function platform_private.goes_by_itself(p_kind text)
returns boolean
language sql
immutable
security definer
set search_path = ''
as $function$
  select p_kind not in ('booking_canceled', 'end_of_rental', 'overdue_customer', 'paper', 'agreement');
$function$;

-- How many emails go by hand, at most: the one place for the numbers.
--   per_paper  of one paper, agreement, late rental or canceled booking
--   per_shop   of all of them together
create function platform_private.send_limits(
  out per_paper integer, out per_shop integer, out within interval)
language sql
immutable
security definer
set search_path = ''
as $function$
  select 5, 50, interval '24 hours';
$function$;

-- Whether one more press of Send is one too many. Counted: what somebody
-- pressed Send for and what went, may have gone, or waits. What goes by itself
-- (goes_by_itself()) neither counts nor asks this. p_key: the message's key
-- without the number of the press.
create function platform_private.too_many_today(p_tenant_id uuid, p_key text)
returns boolean
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select count(*) >= (select l.per_shop from platform_private.send_limits() l)
    or count(*) filter (where x.dedupe_key = p_key or starts_with(x.dedupe_key, p_key || ':'))
      >= (select l.per_paper from platform_private.send_limits() l)
  from platform.notification_outbox x
  where x.tenant_id = p_tenant_id
    and x.created_at > now() - (select l.within from platform_private.send_limits() l)
    and not platform_private.goes_by_itself(x.kind)
    and (x.status in ('queued', 'sent') or x.first_tried_at is not null);
$function$;

-- The presses of Send in one shop take turns, so that the limits are counted
-- right: an advisory lock of its own (1a05, one per shop), taken first of all,
-- with nothing in hand.
create function platform_private.one_press_at_a_time(p_tenant_id uuid)
returns void
language sql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select pg_advisory_xact_lock(x'1a05'::integer, hashtext(p_tenant_id::text));
$function$;

-- Where a customer's answer goes: the order's place, else the default place.
create function platform_private.reply_address(p_tenant_id uuid, p_order_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select coalesce(
    (select l.email::text
     from platform.rentals n
     join platform.locations l on l.tenant_id = n.tenant_id and l.id = n.location_id
     where n.tenant_id = p_tenant_id and n.order_id = p_order_id
     order by (n.status = 'booked') desc, n.position, n.id limit 1),
    (select l.email::text from platform.locations l
     where l.tenant_id = p_tenant_id and l.is_default));
$function$;

-- How a message stands, for a person:
--   waiting   in the outbox, and it can still go
--   sent      the provider took it
--   returned  it came back, or was reported as spam (`returned_why`)
--   unclear   tried, and nobody knows whether it arrived
--   not_sent  it ended, or is over, without reaching anybody
create function platform_private.mail_standing(p_row platform.notification_outbox)
returns text
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select case
    when p_row.returned_at is not null then 'returned'
    when p_row.status = 'sent' then 'sent'
    when p_row.status = 'queued' and (p_row.stale_after is null or p_row.stale_after > now())
      then 'waiting'
    when p_row.first_tried_at is not null then 'unclear'
    else 'not_sent' end;
$function$;

-- 4. What can be sent for an order ------------------------------------------------------------

-- The rentals past their booked end that a customer may be told of, live: one
-- row per order, place and booked end, as queue_due_messages() queued them
-- until now, under the same keys. Overdue from the first day of the shop's
-- list (Settings › Orders) on, naming the days it is late now; before that
-- "your rental has ended", for a day, when the shop wants it. An extended or
-- a returned rental is on no row, or on one with another key.
create function platform_private.late_mails_core(
  p_tenant_id uuid, p_order_id uuid, p_now timestamptz)
returns table (
  key text, kind text, order_id uuid, order_number bigint, ends_at timestamptz,
  days integer, payload jsonb, stale_after timestamptz)
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  with late as (
    select d.*, r.days as days_late,
      platform_private.latest_alert_day(t.overdue_customer_days, r.days) as day,
      t.end_of_rental_email and d.ends_at + interval '1 day' > p_now as ended
    from platform_private.rentals_past_end(p_now, p_tenant_id) d
    join platform.tenants t on t.id = d.tenant_id
    cross join lateral (
      select platform_private.days_reached(d.overdue_at, p_now, d.timezone) as days) r
    where p_order_id is null or d.order_id = p_order_id
  )
  select
    case when l.day is not null then 'overdue_customer' else 'end_of_rental' end
      || ':' || l.order_id || ':' || l.location_id || ':'
      || platform_private.json_time_text(l.ends_at) || coalesce(':' || l.day, ''),
    case when l.day is not null then 'overdue_customer' else 'end_of_rental' end,
    l.order_id, l.order_number, l.ends_at,
    case when l.day is not null then l.days_late end,
    platform_private.order_message_facts(l.order_id, l.order_number, l.location_id, l.ends_at,
      case when l.day is not null then l.overdue_at end, l.timezone,
      case when l.day is not null then l.days_late end,
      jsonb_agg(platform_private.rental_fact(l.rental_id, l.product_name, l.plate, l.ends_at)
        order by l.product_name, l.plate, l.rental_id)),
    -- The words say how many days: true until the next day is reached.
    case when l.day is not null
      then platform_private.plus_local_days(l.overdue_at, l.days_late + 1, l.timezone)
      else l.ends_at + interval '1 day' end
  from late l
  where l.day is not null or l.ended
  group by l.order_id, l.order_number, l.location_id, l.ends_at, l.overdue_at, l.timezone,
    l.days_late, l.day;
$function$;

-- Whether a paper, or a signed agreement, may go to its order's customer of
-- now: it is there, not canceled and not erased, and it was made for that
-- customer (merges followed) or for nobody. One made before the order had a
-- customer, but with a buyer's details on it, goes only while those are still
-- the order's: they are cleared when the order goes to somebody else.
create function platform_private.paper_mail_true(
  p_tenant_id uuid, p_order_id uuid, p_document_id uuid, p_agreement_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select exists (
    select 1
    from platform.orders o
    cross join lateral (
      select d.customer_id,
        coalesce(d.content #>> '{buyer,name}', d.content #>> '{buyer,address}',
          d.content #>> '{buyer,tax_id}') is null
        or exists (
          select 1 from platform.order_buyers b
          where b.tenant_id = o.tenant_id and b.order_id = o.id
            and b.name is not distinct from d.content #>> '{buyer,name}'
            and b.tax_id is not distinct from d.content #>> '{buyer,tax_id}') as anybodys
      from platform.documents d
      where d.tenant_id = o.tenant_id and d.order_id = o.id and d.id = p_document_id
        and d.status = 'issued' and d.erased_at is null
      union all
      select a.customer_id, true from platform.agreements a
      where a.tenant_id = o.tenant_id and a.order_id = o.id and a.id = p_agreement_id
        and a.erased_at is null) made
    where o.tenant_id = p_tenant_id and o.id = p_order_id
      and (made.customer_id is null and made.anybodys
        or platform_private.merged_customer(o.tenant_id, made.customer_id)
          = platform_private.merged_customer(o.tenant_id, o.customer_id)));
$function$;

-- Everything Send can be pressed for on an order, each with its key.
-- `refused`: why not now.
--   other_customer  it was made for another customer than the order has now
--   to_check        a signed agreement whose details nobody has checked yet
create function platform_private.order_mail_offers(
  p_tenant_id uuid, p_order_id uuid, p_now timestamptz)
returns table (key text, kind text, payload jsonb, stale_after timestamptz, refused text)
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select l.key, l.kind, l.payload, l.stale_after, null::text
  from platform_private.late_mails_core(p_tenant_id, p_order_id, p_now) l
  union all
  select 'paper:' || d.id, 'paper',
    jsonb_build_object('order_id', d.order_id, 'document_id', d.id),
    p_now + interval '24 hours',
    case when not platform_private.paper_mail_true(p_tenant_id, p_order_id, d.id, null)
      then 'other_customer' end
  from platform.documents d
  where d.tenant_id = p_tenant_id and d.order_id = p_order_id
    and d.status = 'issued' and d.erased_at is null
  union all
  select 'agreement:' || a.id, 'agreement',
    jsonb_build_object('order_id', a.order_id, 'agreement_id', a.id),
    p_now + interval '24 hours',
    case
      when not platform_private.paper_mail_true(p_tenant_id, p_order_id, null, a.id)
        then 'other_customer'
      when a.differs <> '{}' and a.checked_at is null then 'to_check' end
  from platform.agreements a
  where a.tenant_id = p_tenant_id and a.order_id = p_order_id and a.erased_at is null;
$function$;

-- Where the newest message under a key stands: { state, at, last }. Without
-- one: { state: 'offer' }, or 'no_email' when there is no address to send to.
-- `at`: when it was sent, came back, was tried or was pressed. `last`: its
-- number, which the next press sends back. A second press's key is the first
-- one's with ":2" and so on after it. A skipped one is none.
create function platform_private.mail_state(
  p_tenant_id uuid, p_order_id uuid, p_key text, p_has_email boolean)
returns jsonb
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select coalesce((
    select jsonb_build_object(
      'state', case when s.state = 'not_sent' and not p_has_email then 'no_email' else s.state end,
      'at', case s.state when 'sent' then x.sent_at when 'returned' then x.returned_at
        when 'unclear' then x.first_tried_at else x.created_at end,
      'last', x.id)
    from platform.notification_outbox x
    cross join lateral (select platform_private.mail_standing(x) as state) s
    where x.tenant_id = p_tenant_id and x.payload ->> 'order_id' = p_order_id::text
      and (x.dedupe_key = p_key or starts_with(x.dedupe_key, p_key || ':'))
      and x.status <> 'skipped'
    order by x.id desc limit 1),
    jsonb_build_object('state', case when p_has_email then 'offer' else 'no_email' end));
$function$;

revoke all on function
  platform_private.address_print(uuid, text),
  platform_private.goes_by_itself(text),
  platform_private.send_limits(),
  platform_private.too_many_today(uuid, text),
  platform_private.one_press_at_a_time(uuid),
  platform_private.reply_address(uuid, uuid),
  platform_private.mail_standing(platform.notification_outbox),
  platform_private.late_mails_core(uuid, uuid, timestamptz),
  platform_private.paper_mail_true(uuid, uuid, uuid, uuid),
  platform_private.order_mail_offers(uuid, uuid, timestamptz),
  platform_private.mail_state(uuid, uuid, text, boolean)
  from public, anon, authenticated, service_role;

-- 5. The sender's functions, with what is new in them -----------------------------------------
-- As 20270101003910 left the first two, with one branch more each.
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
    when p_row.kind = 'paper' then (
      select p_row.payload || jsonb_build_object('order_number', o.number, 'paper', d.kind,
        'code', d.code, 'date', d.doc_date, 'total', d.total::text, 'currency', d.currency)
      from platform.documents d
      join platform.orders o on o.tenant_id = d.tenant_id and o.id = d.order_id
      where d.tenant_id = p_row.tenant_id and d.id = (p_row.payload ->> 'document_id')::uuid
        and platform_private.paper_mail_true(d.tenant_id, (p_row.payload ->> 'order_id')::uuid, d.id, null))
    when p_row.kind = 'agreement' then (
      select p_row.payload || jsonb_build_object('order_number', o.number)
      from platform.orders o
      where o.tenant_id = p_row.tenant_id and o.id = (p_row.payload ->> 'order_id')::uuid
        and platform_private.paper_mail_true(
          o.tenant_id, o.id, null, (p_row.payload ->> 'agreement_id')::uuid))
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
      when p_row.kind in ('paper', 'agreement') then
        not platform_private.paper_mail_true(p_row.tenant_id, (p_row.payload ->> 'order_id')::uuid,
          (p_row.payload ->> 'document_id')::uuid, (p_row.payload ->> 'agreement_id')::uuid)
      else false
    end;
$function$;

-- As 20270101003200 left it. New: a customer's address that sent an email
-- back gets nothing by itself (the shop's own always does); a message that Send was pressed for goes to the address
-- that was shown, or nowhere; the answer goes to the order's own place. Two
-- reasons more for an end: address_returned, and returned (failed).
create or replace function platform.start_outbox_send(
  p_id bigint, p_attempt integer, p_now timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_row platform.notification_outbox%rowtype;
  v_customer uuid;
  v_to jsonb;
  v_all jsonb;
  v_address text;
  v_facts jsonb;
  v_status text;
  v_why text;
begin
  if p_id is null or p_attempt is null or p_now is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  -- 1. Read without a lock: whose is it, and is a customer's row needed?
  select * into v_row from platform.notification_outbox x where x.id = p_id;
  if (v_row.status = 'queued' and v_row.attempts = p_attempt and v_row.claimed_until > p_now)
    is not true
  then
    return jsonb_build_object('ok', false, 'reason', 'stale_claim');
  end if;
  v_customer := platform_private.outbox_customer(v_row);
  if v_row.words is null and v_customer is not null and v_customer <> v_row.customer_id then
    -- The row's own key takes this lock when it is given that customer. Taken
    -- first and without waiting, because a merge takes customers first.
    perform 1 from platform.customers c
    where c.tenant_id = v_row.tenant_id and c.id = v_customer
    for key share skip locked;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'busy');
    end if;
  end if;

  -- 2. The message's row, and everything read again under it.
  select * into v_row from platform.notification_outbox x where x.id = p_id
  for update skip locked;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'busy');
  end if;
  if (v_row.status = 'queued' and v_row.attempts = p_attempt and v_row.claimed_until > p_now)
    is not true
  then
    return jsonb_build_object('ok', false, 'reason', 'stale_claim');
  end if;
  if platform_private.outbox_customer(v_row) is distinct from v_customer then
    return jsonb_build_object('ok', false, 'reason', 'busy');
  end if;

  -- 3. Is it still true, and still for the same person?
  v_all := platform_private.outbox_addresses(v_row.tenant_id, v_row.recipient, v_customer);
  -- What goes to a customer by itself leaves out an address that sent an email back.
  v_to := case when v_row.recipient = 'customer'
      and platform_private.goes_by_itself(v_row.kind) then coalesce((
      select jsonb_agg(a.value order by a.nr)
      from jsonb_array_elements(v_all) with ordinality a(value, nr)
      where not exists (
        select 1 from platform_private.returned_addresses r
        where r.tenant_id = v_row.tenant_id
          and r.address = platform_private.address_print(v_row.tenant_id, a.value #>> '{}'))),
      '[]'::jsonb)
    else v_all end;
  v_address := encode(sha256(convert_to(v_row.id || ' ' || v_to::text, 'UTF8')), 'hex');
  v_facts := platform_private.outbox_facts(v_row, p_now);
  select e.status, e.why into v_status, v_why
  from platform_private.outbox_ending(v_row, p_now) e;
  if v_row.returned_at is not null then
    -- Tried, and the provider reported it before that try was written down.
    v_status := 'failed';
    v_why := 'returned';
  elsif v_status is null then
    v_why := case
      when v_facts is null then 'no_longer_true'
      when v_row.recipient = 'customer' and v_customer is null then 'no_customer'
      when v_to = '[]'::jsonb and v_all <> '[]'::jsonb then 'address_returned'
      -- Send was pressed for the address on the screen, and no other.
      when v_row.words is null and v_row.shown_address is not null
        and v_row.shown_address is distinct from
          platform_private.address_print(v_row.tenant_id, v_to ->> 0) then 'address_changed'
      when v_row.words is null then null
      when v_row.recipient = 'customer'
        and platform_private.merged_customer(v_row.tenant_id, v_row.tried_customer_id)
          is distinct from v_customer then 'customer_changed'
      when v_row.tried_address is distinct from v_address then 'address_changed'
      -- Everything that was said is still so; a list may have grown.
      -- Not v_row.payload: the renewal job may have queued this again, with
      -- today's facts in it.
      when (v_facts @> v_row.tried_payload) is not true then 'facts_changed'
    end;
    if v_why is not null then
      v_status := 'cancelled';
    end if;
  end if;
  if v_status is not null then
    update platform.notification_outbox x
    set status = v_status, held_reason = null, claimed_until = null,
      last_error = coalesce(v_why, x.last_error),
      expired_at = case when v_status = 'expired' then p_now else x.expired_at end,
      failed_at = case when v_status = 'failed' then p_now else x.failed_at end
    where x.id = v_row.id;
    return jsonb_build_object('ok', false, 'reason', 'ended', 'status', v_status, 'why', v_why);
  end if;

  -- 4. Yes. A first try writes down what it is about to say, and to whom, and
  -- counts once its words are kept; a retry counts now, and changes nothing
  -- of what was said.
  update platform.notification_outbox x
  set tries = case when x.words is null then x.tries else x.tries + 1 end,
    payload = case when x.words is null then v_facts else x.payload end,
    tried_payload = case when x.words is null then v_facts else x.tried_payload end,
    customer_id = case when x.words is null then v_customer else x.customer_id end,
    tried_customer_id = case when x.words is null then v_customer else x.tried_customer_id end,
    tried_address = v_address
  where x.id = v_row.id
  returning * into v_row;

  return (
    select jsonb_build_object('ok', true, 'message', jsonb_build_object(
      'id', v_row.id, 'tenant_id', v_row.tenant_id, 'kind', v_row.kind,
      'channel', v_row.channel, 'recipient', v_row.recipient, 'attempt', v_row.attempts,
      'try', case when v_row.words is null then v_row.tries + 1 else v_row.tries end,
      'due_at', v_row.due_at, 'payload', v_row.payload,
      'shop_name', t.name,
      'language', coalesce(
        (select c.language from platform.customers c
         where c.tenant_id = v_row.tenant_id and c.id = v_customer), t.locale),
      'to', v_to,
      'reply_to', case when v_row.recipient = 'customer' then
        platform_private.reply_address(
          v_row.tenant_id, (v_row.payload ->> 'order_id')::uuid) end,
      'words', v_row.words))
    from platform.tenants t where t.id = v_row.tenant_id);
end;
$function$;

-- As 20270101003200 left it. New: p_words may name the file that goes along,
-- "attachment": { "name", "sha256" }.
create or replace function platform.keep_outbox_words(
  p_id bigint, p_attempt integer, p_words jsonb, p_now timestamptz default now())
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if p_id is null or p_attempt is null or p_now is null
    or jsonb_typeof(p_words) is distinct from 'object'
    or (select array_agg(k order by k) from jsonb_object_keys(p_words - 'attachment') k)
      is distinct from array['from', 'html', 'reply_to', 'subject', 'text']
    or exists (
      select 1 from jsonb_each(p_words - 'attachment') w
      where jsonb_typeof(w.value) <> 'string'
        and not (w.key = 'reply_to' and jsonb_typeof(w.value) = 'null'))
    -- The file's name and fingerprint, never the file.
    or (p_words ? 'attachment' and (
      jsonb_typeof(p_words -> 'attachment') <> 'object'
      or (p_words -> 'attachment') - array['name', 'sha256'] <> '{}'::jsonb
      or (p_words #>> '{attachment,name}' ~ '^[A-Za-z0-9_-]{1,80}[.]pdf$') is not true
      or (p_words #>> '{attachment,sha256}' ~ '^[0-9a-f]{64}$') is not true))
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  update platform.notification_outbox x
  set words = p_words, first_tried_at = p_now, tries = x.tries + 1
  where x.id = p_id and x.status = 'queued' and x.attempts = p_attempt
    and x.claimed_until > p_now and x.words is null and x.tried_address is not null;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'stale_claim');
  end if;
  return jsonb_build_object('ok', true);
end;
$function$;

-- 6. Late rentals: to the shop by itself, to the customer on Send --------------------------------
-- As 20261205000100 left it, without its two messages to the customer: they
-- are late_mails_core()'s now. Answers { ran, overdue_staff }.
create or replace function platform_private.queue_due_messages(
  p_now timestamptz default now(),
  p_tenant_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_staff int;
begin
  -- One runner: the job's own lock (class 1a10), asked for without waiting.
  -- A second run answers at once and writes nothing.
  if not pg_try_advisory_xact_lock(x'1a10'::int, 1) then
    return jsonb_build_object('ran', false, 'reason', 'running');
  end if;

  -- Every rental out past its booked end, with the latest day of the shop's
  -- alert list that it has reached, and when.
  create temporary table due_rentals on commit drop as
  select d.*, s.day as staff_day,
    platform_private.plus_local_days(d.overdue_at, s.day, d.timezone) as staff_reached
  from platform_private.rentals_past_end(p_now, p_tenant_id) d
  join platform.tenants t on t.id = d.tenant_id
  cross join lateral (
    select platform_private.days_reached(d.overdue_at, p_now, d.timezone) as days
  ) r
  cross join lateral (
    select platform_private.latest_alert_day(t.overdue_alert_days, r.days) as day
  ) s;

  -- Overdue, to the shop: one per order, place, booked end and alert day.
  insert into platform.notification_outbox (
    tenant_id, kind, channel, recipient, dedupe_key, payload, due_at, stale_after)
  select d.tenant_id, 'overdue_staff', 'email', 'shop',
    'overdue_staff:' || d.order_id || ':' || d.location_id || ':'
      || platform_private.json_time_text(d.ends_at) || ':' || d.staff_day,
    platform_private.order_message_facts(d.order_id, d.order_number, d.location_id, d.ends_at,
      d.overdue_at, d.timezone, d.staff_day,
      jsonb_agg(platform_private.rental_fact(d.rental_id, d.product_name, d.plate, d.ends_at)
        order by d.product_name, d.plate, d.rental_id)),
    d.staff_reached, d.staff_reached + interval '1 day'
  from due_rentals d
  where d.staff_day is not null
  group by d.tenant_id, d.order_id, d.order_number, d.location_id, d.timezone, d.ends_at,
    d.overdue_at, d.staff_day, d.staff_reached
  order by d.tenant_id, d.order_id, d.location_id, d.ends_at, d.staff_day
  on conflict (tenant_id, dedupe_key) do nothing;
  get diagnostics v_staff = row_count;

  drop table due_rentals;
  return jsonb_build_object('ran', true, 'overdue_staff', v_staff);
end;
$function$;

-- Nobody pressed Send for what it had queued for customers: none of it goes.
update platform.notification_outbox x
set status = 'skipped', held_reason = null, claimed_until = null
where x.status = 'queued' and x.kind in ('end_of_rental', 'overdue_customer');

-- 7. The doors --------------------------------------------------------------------------------

-- An order's emails, for owner, manager and staff; null for anybody else:
--   email     the address of the order's customer of now, or null
--   returned  that address sent an email of this shop back, or complained:
--             'returned', 'complained' or null
--   reply     whether the shop has an address for the customer's answer
--   offers    what Send can be pressed for: { key, kind, refused, state, at, last }
--   messages  what was sent and what waits, newest first, 50 at most:
--             { id, kind, recipient, name, to, code, paper, canceled, instead, state,
--               returned_why, why, at, sent_at, subject, text }
-- `canceled`: a paper that went, or may have, and was canceled since.
-- `instead`: the paper in its place, { key, kind, code }: the one it was made
-- again as, else the newest one of its kind made after it was canceled; or null.
-- `to` is said while the customer still has the address it went to; it isn't
-- stored. One that ended untried is listed when somebody pressed Send for it,
-- or when it is from after p_since, the moment sending was switched on.
create function platform.order_mails(
  p_tenant_id uuid, p_order_id uuid, p_since timestamptz default null)
returns jsonb
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select jsonb_build_object(
    'email', c.email::text,
    'returned', (
      select r.why from platform_private.returned_addresses r
      where r.tenant_id = o.tenant_id
        and r.address = platform_private.address_print(o.tenant_id, c.email::text)),
    'reply', platform_private.reply_address(o.tenant_id, o.id) is not null,
    'offers', coalesce((
      select jsonb_agg(jsonb_build_object('key', f.key, 'kind', f.kind, 'refused', f.refused)
        || platform_private.mail_state(o.tenant_id, o.id, f.key, c.email is not null)
        order by f.key)
      from platform_private.order_mail_offers(o.tenant_id, o.id, now()) f), '[]'::jsonb),
    'messages', coalesce((
      select jsonb_agg(m.message order by m.id desc)
      from (
        select x.id, jsonb_build_object(
          'id', x.id, 'kind', x.kind, 'recipient', x.recipient,
          'name', w.full_name, 'to', w.email,
          'code', p.code, 'paper', p.kind,
          'canceled', x.first_tried_at is not null and p.status is not distinct from 'canceled',
          'instead', case when x.first_tried_at is not null and p.status = 'canceled' then (
            with recursive made (id, kind, code, status) as (
              select d.id, d.kind, d.code, d.status from platform.documents d
              where d.tenant_id = o.tenant_id and d.replaces_document_id = p.id
              union
              select d.id, d.kind, d.code, d.status from made m
              join platform.documents d on d.tenant_id = o.tenant_id and d.replaces_document_id = m.id)
            select jsonb_build_object('key', 'paper:' || i.id, 'kind', i.kind, 'code', i.code)
            from (
              select 1 as nr, m.id, m.kind, m.code, null::timestamptz as issued_at
              from made m where m.status = 'issued'
              union all
              select 2, d.id, d.kind, d.code, d.issued_at from platform.documents d
              where d.tenant_id = o.tenant_id and d.order_id = o.id and d.kind = p.kind
                and d.status = 'issued' and d.erased_at is null and d.issued_at >= p.canceled_at) i
            order by i.nr, i.issued_at desc, i.id limit 1) end,
          'state', platform_private.mail_standing(x), 'returned_why', x.returned_why,
          'why', x.last_error, 'at', x.created_at, 'sent_at', x.sent_at,
          'subject', x.words ->> 'subject', 'text', x.words ->> 'text') as message
        from platform.notification_outbox x
        left join platform.documents p on p.tenant_id = x.tenant_id
          and p.id = (x.payload ->> 'document_id')::uuid
        -- Whom it was for: gone when they were deleted.
        left join lateral (
          select k.full_name, case
            when x.tried_address is not null then case
              when x.tried_address = encode(sha256(convert_to(
                x.id || ' ' || jsonb_build_array(k.email::text)::text, 'UTF8')), 'hex')
              then k.email::text end
            when x.shown_address = platform_private.address_print(x.tenant_id, k.email::text)
              then k.email::text end as email
          from platform.customers k
          where x.recipient = 'customer' and k.tenant_id = x.tenant_id and k.anonymised_at is null
            and k.id = platform_private.merged_customer(x.tenant_id,
              coalesce(x.tried_customer_id, x.customer_id))) w on true
        where x.tenant_id = o.tenant_id and x.payload ->> 'order_id' = o.id::text
          and x.status <> 'skipped'
          and (x.first_tried_at is not null or x.shown_address is not null
            or x.kind = 'booking_canceled' or x.created_at >= p_since)
        order by x.id desc limit 50) m), '[]'::jsonb))
  from platform.orders o
  left join platform.customers c on c.tenant_id = o.tenant_id and c.anonymised_at is null
    and c.id = platform_private.merged_customer(o.tenant_id, o.customer_id)
  where o.tenant_id = p_tenant_id and o.id = p_order_id
    and platform_private.has_role(p_tenant_id, platform_private.booking_roles('orders'));
$function$;

-- The whole shop's late rentals that a customer may be told of, for the
-- Dashboard: the longest late first. Null for who may not open orders.
create function platform.late_mails(p_tenant_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select case when platform_private.has_role(p_tenant_id, platform_private.booking_roles('orders'))
  then coalesce((
    select jsonb_agg(jsonb_build_object(
        'key', l.key, 'kind', l.kind, 'order_id', l.order_id, 'order_number', l.order_number,
        'ends_at', l.ends_at, 'days', l.days, 'timezone', l.payload -> 'timezone',
        'rentals', l.payload -> 'rentals', 'name', c.full_name, 'email', c.email::text,
        'returned', (
          select r.why from platform_private.returned_addresses r
          where r.tenant_id = o.tenant_id
            and r.address = platform_private.address_print(o.tenant_id, c.email::text)),
        'reply', platform_private.reply_address(o.tenant_id, o.id) is not null)
      || platform_private.mail_state(o.tenant_id, o.id, l.key, c.email is not null)
      order by l.ends_at, l.order_number, l.key)
    from (
      select x.* from platform_private.late_mails_core(p_tenant_id, null, now()) x
      order by x.ends_at, x.order_number, x.key limit 200) l
    join platform.orders o on o.tenant_id = p_tenant_id and o.id = l.order_id
    left join platform.customers c on c.tenant_id = o.tenant_id and c.anonymised_at is null
      and c.id = platform_private.merged_customer(o.tenant_id, o.customer_id)), '[]'::jsonb) end;
$function$;

-- Send. p_request: {
--   "key":   what: an offer's key, from order_mails() or late_mails()
--   "email": the address the screen showed, large
--   "last":  the number of the last message the screen knows for it, or null
--   "again": true: the person has read that one went, or may have, already }
-- Answers { ok: true, state, at, last }: it is in the outbox; or somebody had
-- pressed since the screen was read, and that one's state. Or { ok: false,
-- reason }, with nothing written: not_allowed, not_found, no_email,
-- email_changed (the customer has another address than was shown),
-- nothing_to_send (that paper is canceled, that rental is back or extended),
-- other_customer, to_check, no_reply_address, already_sent,
-- may_have_been_sent, too_many_today (send_limits()).
-- Locks: the shop's lock for presses, with nothing in hand; the order's row;
-- then the insert (class 3.9).
create function platform.send_order_mail(p_tenant_id uuid, p_order_id uuid, p_request jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_key text := p_request ->> 'key';
  v_customer uuid;
  v_email text;
  v_offer record;
  v_state jsonb;
begin
  if p_tenant_id is null or p_order_id is null
    or jsonb_typeof(p_request) is distinct from 'object'
    or p_request - array['key', 'email', 'last', 'again'] <> '{}'::jsonb
    or jsonb_typeof(p_request -> 'key') is distinct from 'string'
    or jsonb_typeof(p_request -> 'email') is distinct from 'string'
    or coalesce(jsonb_typeof(p_request -> 'last'), 'null') not in ('null', 'number')
    or coalesce(jsonb_typeof(p_request -> 'again'), 'null') not in ('null', 'boolean')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if not platform_private.has_role(p_tenant_id, platform_private.booking_roles('orders')) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  perform platform_private.one_press_at_a_time(p_tenant_id);
  perform 1 from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = p_order_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- In statements of their own, after the lock.
  select c.id, c.email::text into v_customer, v_email
  from platform.orders o
  join platform.customers c on c.tenant_id = o.tenant_id and c.anonymised_at is null
    and c.id = platform_private.merged_customer(o.tenant_id, o.customer_id)
  where o.tenant_id = p_tenant_id and o.id = p_order_id;
  select * into v_offer
  from platform_private.order_mail_offers(p_tenant_id, p_order_id, now()) f
  where f.key = v_key;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'nothing_to_send');
  elsif v_offer.refused is not null then
    return jsonb_build_object('ok', false, 'reason', v_offer.refused);
  elsif v_email is null then
    return jsonb_build_object('ok', false, 'reason', 'no_email');
  elsif platform_private.address_print(p_tenant_id, v_email)
    <> platform_private.address_print(p_tenant_id, p_request ->> 'email')
  then
    return jsonb_build_object('ok', false, 'reason', 'email_changed');
  elsif platform_private.reply_address(p_tenant_id, p_order_id) is null then
    return jsonb_build_object('ok', false, 'reason', 'no_reply_address');
  end if;

  v_state := platform_private.mail_state(p_tenant_id, p_order_id, v_key, true);
  if v_state ->> 'last' is distinct from p_request ->> 'last' or v_state ->> 'state' = 'waiting' then
    return jsonb_build_object('ok', true) || v_state;
  elsif (p_request -> 'again') is distinct from 'true'::jsonb
    and v_state ->> 'state' in ('sent', 'returned', 'unclear')
  then
    return jsonb_build_object('ok', false, 'reason', case v_state ->> 'state'
      when 'unclear' then 'may_have_been_sent' else 'already_sent' end);
  elsif platform_private.too_many_today(p_tenant_id, v_key) then
    return jsonb_build_object('ok', false, 'reason', 'too_many_today');
  end if;

  insert into platform.notification_outbox
    (tenant_id, kind, dedupe_key, payload, recipient, customer_id, due_at, stale_after,
      shown_address)
  select p_tenant_id, v_offer.kind,
    -- The first has the key as it is; the next ones a number after it.
    v_key || case when count(x.id) = 0 then '' else ':' || count(x.id) + 1 end,
    v_offer.payload, 'customer', v_customer, now(), v_offer.stale_after,
    platform_private.address_print(p_tenant_id, v_email)
  from (select 1) one
  left join platform.notification_outbox x
    on x.tenant_id = p_tenant_id and x.payload ->> 'order_id' = p_order_id::text
    and (x.dedupe_key = v_key or starts_with(x.dedupe_key, v_key || ':'));
  return jsonb_build_object('ok', true)
    || platform_private.mail_state(p_tenant_id, p_order_id, v_key, true);
end;
$function$;

-- "Canceled" for an online booking, on Send: as 20270101003910 left it. New:
-- it counts among the day's emails by hand and is refused after them
-- (too_many_today); the lock for presses comes first.
create or replace function platform.send_booking_canceled(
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
  perform platform_private.one_press_at_a_time(p_tenant_id);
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
  elsif v_state in ('offer', 'not_sent', 'unclear')
    and platform_private.too_many_today(p_tenant_id, 'booking_canceled:' || p_order_id)
  then
    return jsonb_build_object('ok', false, 'reason', 'too_many_today');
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

-- A signed agreement for the sender alone, which draws it. Only what is drawn,
-- by name: never a passport number (Mark, 26 Dec 2026), also when the app's
-- agreement_view() shows one some day.
create function platform.agreement_for_mail(p_tenant_id uuid, p_agreement_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select case when a.agreement is null
    then jsonb_build_object('ok', false, 'reason', 'not_found')
    else jsonb_build_object('ok', true, 'agreement', jsonb_build_object(
      'way', a.agreement -> 'way', 'drawing', a.agreement -> 'drawing',
      'language', a.agreement -> 'language', 'signed_at', a.agreement -> 'signed_at',
      'content', a.agreement -> 'content', 'answer', a.agreement -> 'answer',
      'texts', a.agreement -> 'texts', 'strokes', a.agreement -> 'strokes',
      'erased_at', a.agreement -> 'erased_at',
      'details', jsonb_build_object(
        'name', a.agreement #> '{details,name}',
        'nationality', a.agreement #> '{details,nationality}',
        'phone', a.agreement #> '{details,phone}',
        'email', a.agreement #> '{details,email}',
        'address', a.agreement #> '{details,address}'))) end
  from (select platform_private.agreement_view_core(p_tenant_id, p_agreement_id) as agreement) a;
$function$;

-- The provider's report of one message, from our server, which has checked
-- the signature: it came back ('returned'), or its reader called it spam
-- ('complained'). p_to: the addresses the report names. The first report of a
-- message counts, a repeat changes nothing. p_lasting: false for a passing
-- reason (a full mailbox): that email came back, and nothing else follows.
-- A lasting one: a CUSTOMER's address gets no more emails by themselves when
-- it is surely the one, the only one the message went to. The shop's own is
-- never blocked: shop_mail_returned() tells the shop.
-- Answers { ok: true, known }: false for a message that was never tried.
-- Locks: the one outbox row; then the insert.
create function platform.mail_came_back(
  p_id bigint, p_to jsonb, p_why text, p_lasting boolean)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_row platform.notification_outbox%rowtype;
  v_to jsonb;
begin
  if p_id is null or p_lasting is null
    or p_why is null or p_why not in ('returned', 'complained')
    or jsonb_typeof(p_to) is distinct from 'array'
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  update platform.notification_outbox x
  set returned_at = coalesce(x.returned_at, clock_timestamp()),
    returned_why = coalesce(x.returned_why, p_why)
  where x.id = p_id and x.first_tried_at is not null
  returning * into v_row;
  if not found then
    return jsonb_build_object('ok', true, 'known', false);
  elsif not p_lasting or v_row.recipient <> 'customer' then
    return jsonb_build_object('ok', true, 'known', true);
  end if;
  -- As the message has it; the provider may write it in small letters.
  select t.list into v_to
  from (values (p_to), (platform_private.outbox_addresses(
    v_row.tenant_id, v_row.recipient, platform_private.outbox_customer(v_row)))) t(list)
  where jsonb_array_length(t.list) = 1
    and v_row.tried_address = encode(sha256(convert_to(v_row.id || ' ' || t.list::text, 'UTF8')), 'hex')
  limit 1;
  if v_to is not null then
    insert into platform_private.returned_addresses
      (tenant_id, address, why, reported_at, customer_id)
    values (v_row.tenant_id, platform_private.address_print(v_row.tenant_id, v_to ->> 0),
      p_why, clock_timestamp(), coalesce(v_row.tried_customer_id, v_row.customer_id))
    on conflict (tenant_id, address) do nothing;
  end if;
  return jsonb_build_object('ok', true, 'known', true);
end;
$function$;

-- The provider's report that an email arrived, from our server, which has
-- checked the signature. Kept only for one to the shop itself, whose Dashboard
-- waits for it. Locks: the one outbox row.
create function platform.mail_arrived(p_id bigint)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  update platform.notification_outbox x
  set delivered_at = clock_timestamp()
  where x.id = p_id and x.recipient = 'shop'
    and x.first_tried_at is not null and x.delivered_at is null;
  return jsonb_build_object('ok', true);
end;
$function$;

-- For owner and manager: the shop's own address sent an email back, or
-- complained: { to: [addresses], why }. Null: it didn't, a later email arrived
-- there, it was changed since, or somebody else asks.
create function platform.shop_mail_returned(p_tenant_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select jsonb_build_object('to', a.list, 'why', x.returned_why)
  from (select platform_private.outbox_addresses(p_tenant_id, 'shop', null) as list) a
  join platform.notification_outbox x on x.tenant_id = p_tenant_id
    and x.recipient = 'shop' and x.returned_at is not null
    -- To the address, or the list of them, that the shop has now.
    and x.tried_address
      = encode(sha256(convert_to(x.id || ' ' || a.list::text, 'UTF8')), 'hex')
  where platform_private.has_role(p_tenant_id, array['owner', 'manager']::platform.platform_role[])
    and not exists (
      select 1 from platform.notification_outbox l
      where l.tenant_id = p_tenant_id and l.recipient = 'shop'
        and l.delivered_at is not null and l.returned_at is null
        and l.first_tried_at > x.first_tried_at
        and l.tried_address
          = encode(sha256(convert_to(l.id || ' ' || a.list::text, 'UTF8')), 'hex'))
  order by x.first_tried_at desc, x.id desc
  limit 1;
$function$;

revoke all on function
  platform.shop_mail_returned(uuid),
  platform.mail_arrived(bigint),
  platform.order_mails(uuid, uuid, timestamptz),
  platform.late_mails(uuid),
  platform.send_order_mail(uuid, uuid, jsonb),
  platform.agreement_for_mail(uuid, uuid),
  platform.mail_came_back(bigint, jsonb, text, boolean)
  from public, anon, authenticated, service_role;
grant execute on function
  platform.shop_mail_returned(uuid),
  platform.order_mails(uuid, uuid, timestamptz),
  platform.late_mails(uuid),
  platform.send_order_mail(uuid, uuid, jsonb)
  to authenticated;
grant execute on function
  platform.agreement_for_mail(uuid, uuid),
  platform.mail_arrived(bigint),
  platform.mail_came_back(bigint, jsonb, text, boolean)
  to service_role;

-- 8. A deleted customer -----------------------------------------------------------------------
-- As 20270101003910 left it; of the kinds that staff send, a waiting one ends
-- too. None of them ever holds a name, a phone or an address. New as well: the
-- fingerprints of that customer's addresses go, on their messages and in
-- returned_addresses, those of everybody merged into them included; the
-- address they had last keeps its own while another customer of the shop has it.
create or replace function platform_private.customers_erase_messages()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_id bigint;
  v_same uuid[];
  -- The address another customer still has, as a message's list has it.
  v_kept text[];
begin
  with recursive same (id) as (
    select new.id
    union
    select c.id from same s
    join platform.customers c on c.tenant_id = new.tenant_id and c.merged_into_id = s.id)
  select array_agg(s.id) into v_same from same s;
  select array_agg(distinct c.email::text) into v_kept
  from platform.customers c
  where c.tenant_id = new.tenant_id and c.id <> all (v_same)
    and c.merged_into_id is null and c.anonymised_at is null
    and lower(btrim(c.email::text)) = lower(btrim(old.email::text));

  for v_id in
    select x.id
    from platform.notification_outbox x
    where x.id in (
      select b.id
      from platform.orders o
      join platform.notification_outbox b on b.tenant_id = o.tenant_id
        and b.kind in ('booking_confirmed', 'booking_new', 'booking_canceled',
          'end_of_rental', 'overdue_customer', 'paper', 'agreement')
        and b.payload ->> 'order_id' = o.id::text
      where o.tenant_id = new.tenant_id and o.customer_id = new.id
        and (b.status = 'queued' or b.kind = 'booking_new')
      union
      select b.id
      from unnest(v_same) s(id)
      join platform.notification_outbox b on b.tenant_id = new.tenant_id
        and b.kind = 'booking_new' and b.tried_payload #>> '{customer,id}' = s.id::text
      union
      select b.id
      from platform.notification_outbox b
      where b.tenant_id = new.tenant_id and b.customer_id = any (v_same)
        and (b.shown_address is not null or b.tried_address is not null))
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
      shown_address = case when x.customer_id = any (v_same) and not exists (
          select 1 from unnest(v_kept) k(email)
          where x.shown_address = platform_private.address_print(x.tenant_id, k.email))
        then null else x.shown_address end,
      tried_address = case when x.customer_id = any (v_same) and not exists (
          select 1 from unnest(v_kept || old.email::text) k(email)
          where v_kept is not null and x.tried_address = encode(sha256(convert_to(
            x.id || ' ' || jsonb_build_array(k.email)::text, 'UTF8')), 'hex'))
        then null else x.tried_address end,
      words = case when x.kind = 'booking_new' and x.words is not null
        then '{"erased": true}'::jsonb else x.words end
    where x.id = v_id;
  end loop;

  -- After the messages: a report that held one of them has put its address in.
  delete from platform_private.returned_addresses r
  where r.tenant_id = new.tenant_id
    and (r.customer_id = any (v_same)
      or r.address = platform_private.address_print(new.tenant_id, old.email::text))
    and not exists (
      select 1 from platform.customers c
      where c.tenant_id = new.tenant_id and c.id <> all (v_same)
        and c.merged_into_id is null and c.anonymised_at is null
        and platform_private.address_print(c.tenant_id, c.email::text) = r.address);
  return null;
end;
$function$;

-- 9. The end check ----------------------------------------------------------------------------
do $check$
declare
  v record;
begin
  for v in
    select * from (values
      ('platform_private.address_print(uuid,text)', 'i', false, array[]::text[]),
      ('platform_private.goes_by_itself(text)', 'i', false, array[]::text[]),
      ('platform_private.send_limits()', 'i', false, array[]::text[]),
      ('platform_private.too_many_today(uuid,text)', 's', true, array[]::text[]),
      ('platform_private.one_press_at_a_time(uuid)', 'v', true, array[]::text[]),
      ('platform_private.reply_address(uuid,uuid)', 's', true, array[]::text[]),
      ('platform_private.mail_standing(platform.notification_outbox)', 's', true, array[]::text[]),
      ('platform_private.late_mails_core(uuid,uuid,timestamptz)', 's', true, array[]::text[]),
      ('platform_private.paper_mail_true(uuid,uuid,uuid,uuid)', 's', true, array[]::text[]),
      ('platform_private.order_mail_offers(uuid,uuid,timestamptz)', 's', true, array[]::text[]),
      ('platform_private.mail_state(uuid,uuid,text,boolean)', 's', true, array[]::text[]),
      ('platform.order_mails(uuid,uuid,timestamptz)', 's', true, array['authenticated']),
      ('platform.late_mails(uuid)', 's', true, array['authenticated']),
      ('platform.send_order_mail(uuid,uuid,jsonb)', 'v', true, array['authenticated']),
      ('platform.agreement_for_mail(uuid,uuid)', 's', true, array['service_role']),
      ('platform.shop_mail_returned(uuid)', 's', true, array['authenticated']),
      ('platform.mail_arrived(bigint)', 'v', true, array['service_role']),
      ('platform.mail_came_back(bigint,jsonb,text,boolean)', 'v', true, array['service_role'])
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
      raise exception 'order-mails: % is not a pinned definer for exactly who may call it', v.name;
    end if;
  end loop;
  if (select count(*) from pg_proc p join order_mails_before b on b.oid = p.oid
      where p.proowner = b.proowner and p.proacl::text is not distinct from b.acl
        and p.proconfig is not distinct from b.proconfig
        and p.prosecdef = b.prosecdef and p.provolatile = b.provolatile) <> 7
  then
    raise exception 'order-mails: a re-created function is not what it was apart from its body';
  end if;
  if exists (
    select 1 from platform.notification_outbox x
    where x.status = 'queued' and x.kind in ('end_of_rental', 'overdue_customer'))
  then
    raise exception 'order-mails: a message to a customer still waits that nobody has sent';
  end if;
end;
$check$;
