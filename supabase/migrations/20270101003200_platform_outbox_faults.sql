-- The email faults, cured before sending is ever switched on (the plan
-- documents-and-emails.md, section 11, part 3.1).
--
--  1. lock_timeout.
--  2. What this migration expects to find.
--  3. notification_outbox: the state `skipped`; what a first try froze.
--  4. What a message says, as it is now: its rentals, its renewal, the
--     month's list; to whom; at which address.
--  5. outbox_stale(), re-created, and outbox_ending().
--  6. claim_outbox_messages(), re-created.
--  7. start_outbox_send() and keep_outbox_words(), new.
--  8. The end check.
--
-- The faults: an email with yesterday's facts (the booked end moved; the
-- vehicle was sold, retired, lost or renewed), an email to the wrong person
-- (the order got another customer, or the customer was merged), one email
-- sent twice (a lease ran out).
--
-- The one cure: just before each send the sender asks
-- start_outbox_send(id, attempt), and only a yes sends. It reads everything
-- again. A FIRST try goes to the order's customer of now, with the facts of
-- now; keep_outbox_words() then keeps its words. A RETRY sends exactly those,
-- to that customer at that address, or nothing: whatever changed, it is
-- canceled, never re-addressed. What the words were made from is kept apart
-- (tried_payload): queue_renewal_notifications() writes today's facts into
-- the payload of a canceled message it queues again. 23 hours after the first try a message is
-- never sent again: the provider knows our key for 24.
--
-- NO ADDRESS IS STORED, as before: a try keeps a fingerprint of it
-- (SHA-256, with the message's id), enough to see that it changed.
--
-- `skipped` is for the day sending is switched on (a later part): a message
-- that was waiting then, which no job queues again. queue_renewal_notifications()
-- queues a cancelled row again, and an expired one, and no other; the other
-- writers never touch a row that is there. Nothing here writes it.
--
-- Unchanged: queue_due_messages(), queue_renewal_notifications(),
-- finish_outbox_message(), merge_customers(), unit_renewals_cancel_messages().
--
-- Locks: root CLAUDE.md, the outbox's sender. claim_outbox_messages() takes
-- outbox rows only, `skip locked`. start_outbox_send() never waits either: a
-- first try to another customer than the row names takes that customer's row
-- `for key share skip locked`, THEN the one outbox row `for update skip
-- locked`. keep_outbox_words() takes its one outbox row (its UPDATE).
--
-- Written once for Supabase and Neon. Deploy order: this before the app. Until
-- the app follows, its sender finds no address in a claim and sends nothing;
-- sending is off everywhere.

-- 1. lock_timeout -----------------------------------------------------------------------------
do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

-- 2. What this migration expects to find ------------------------------------------------------
-- The two re-created below, and what they and the new ones rely on: who
-- queues a cancelled row again, which rentals are late, what a merge does to
-- a message, what a correction does to one, and how a fact is written.
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in
    select * from (values
      ('platform_private.outbox_stale(platform.notification_outbox,timestamptz)',
        '8fe9b2ec3050f90c57a9abd32700bb58'),
      ('platform.claim_outbox_messages(integer,timestamptz,integer,uuid)',
        '25f5bc80426be3a0e007e3624db75d9d'),
      ('platform.finish_outbox_message(bigint,integer,text,timestamptz,text)',
        'a3c939db3f108afbb796cd669b511dfb'),
      ('platform_private.queue_due_messages(timestamptz,uuid)',
        '5b3c831b4a03e17e71ac2e89492ac0e4'),
      ('platform_private.queue_renewal_notifications(timestamptz)',
        '09a2951c849578f5b615efe3300c9295'),
      ('platform_private.unit_renewals_cancel_messages()', 'af3e6b06a827eebdd8a0abbb48a42ee4'),
      ('platform_private.rentals_past_end(timestamptz,uuid)', 'a27d8c53f5d2fe0c9edae1437a83ced6'),
      ('platform.merge_customers(uuid,jsonb)', 'a76fd503c54adce0a13765dfb26acb9d')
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

-- What the two are apart from their bodies, to compare at the end.
create temporary table outbox_before on commit drop as
select p.oid, p.proowner, p.proacl::text as acl, p.proconfig, p.prosecdef, p.provolatile
from pg_proc p
where p.oid in (
  'platform_private.outbox_stale(platform.notification_outbox,timestamptz)'::regprocedure,
  'platform.claim_outbox_messages(integer,timestamptz,integer,uuid)'::regprocedure);

-- 3. The outbox -------------------------------------------------------------------------------
alter table platform.notification_outbox
  drop constraint notification_outbox_status_check,
  add constraint notification_outbox_status_check
    check (status in ('queued', 'sent', 'failed', 'cancelled', 'expired', 'skipped')),
  -- How often it was tried: a first try from the moment its words are kept, a
  -- retry from its yes. `attempts` counts claims, and is what tells one run's
  -- claim from the next: a run that ends early has claimed messages it never
  -- tried, and those keep all their tries. So does a first try that had its yes
  -- but no time left before its words were kept; a retry's yes counts at once.
  add column tries integer not null default 0
    constraint notification_outbox_tries_check check (tries >= 0),
  -- Whom the last start was for, as a plain id (a merge moves customer_id),
  -- and the fingerprint of the addresses.
  add column tried_customer_id uuid,
  add column tried_address text,
  -- The facts of the last first try: what `words` were made from. A retry is
  -- compared with these, never with `payload`, which a job may write anew.
  add column tried_payload jsonb,
  -- The first try's email word for word, but not to whom: {from, reply_to,
  -- subject, text, html}. Kept just before the provider gets it.
  add column words jsonb,
  -- From this moment the provider may have it. So a row with a moment here
  -- that ended as anything but `sent` may have been sent.
  add column first_tried_at timestamptz,
  add constraint notification_outbox_words_check
    check ((words is null) = (first_tried_at is null)
      and (words is null or jsonb_typeof(words) = 'object'
        and tried_payload is not null and jsonb_typeof(tried_payload) = 'object'));

-- 4. What a message says, as it is now --------------------------------------------------------

-- The customer that one became through merges: itself, when never merged.
create function platform_private.merged_customer(p_tenant_id uuid, p_customer_id uuid)
returns uuid
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  with recursive chain (id, next) as (
    select c.id, c.merged_into_id from platform.customers c
    where c.tenant_id = p_tenant_id and c.id = p_customer_id
    union
    select c.id, c.merged_into_id from chain k
    join platform.customers c on c.tenant_id = p_tenant_id and c.id = k.next
  )
  select k.id from chain k where k.next is null;
$function$;

revoke all on function platform_private.merged_customer(uuid, uuid)
  from public, anon, authenticated, service_role;

-- Whom a message to a customer is for now: its order's customer. Null for a
-- message to the shop, and when the order has nobody.
create function platform_private.outbox_customer(p_row platform.notification_outbox)
returns uuid
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select platform_private.merged_customer(o.tenant_id, o.customer_id)
  from platform.orders o
  where p_row.recipient = 'customer' and o.tenant_id = p_row.tenant_id
    and o.id = (p_row.payload ->> 'order_id')::uuid;
$function$;

revoke all on function platform_private.outbox_customer(platform.notification_outbox)
  from public, anon, authenticated, service_role;

-- The addresses, as a list: the customer's; for the shop its default place's,
-- and only without one its owners' and managers'. Empty: nobody to send to.
create function platform_private.outbox_addresses(
  p_tenant_id uuid, p_recipient text, p_customer_id uuid)
returns jsonb
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select coalesce(case when p_recipient = 'customer' then (
      select jsonb_build_array(c.email::text) from platform.customers c
      where c.tenant_id = p_tenant_id and c.id = p_customer_id and c.email is not null)
    else coalesce(
      (select jsonb_build_array(l.email) from platform.locations l
       where l.tenant_id = p_tenant_id and l.is_default and l.email is not null),
      (select jsonb_agg(distinct pr.email order by pr.email)
       from platform.memberships m
       join public.profiles pr on pr.id = m.user_id
       where m.tenant_id = p_tenant_id and m.role in ('owner', 'manager')
         and pr.email is not null)) end, '[]'::jsonb);
$function$;

revoke all on function platform_private.outbox_addresses(uuid, text, uuid)
  from public, anon, authenticated, service_role;

-- Whether a message may still speak of a renewal: its vehicle is not sold,
-- retired or lost, and no later renewal of the same kind replaced it. The
-- rule of queue_renewal_notifications(). Asked by the renewal's key: a claim
-- asks it for every waiting reminder.
create function platform_private.renewal_current(p_tenant_id uuid, p_renewal_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select exists (
    select 1
    from platform.unit_renewals r
    join platform.units u on u.id = r.unit_id and u.tenant_id = r.tenant_id
    where r.tenant_id = p_tenant_id and r.id = p_renewal_id
      and u.status not in ('sold', 'retired', 'lost')
      and not exists (
        select 1 from platform.unit_renewals later
        where later.tenant_id = r.tenant_id and later.unit_id = r.unit_id
          and later.kind = r.kind and later.expires_at > r.expires_at));
$function$;

revoke all on function platform_private.renewal_current(uuid, uuid)
  from public, anon, authenticated, service_role;

-- A message's facts with what can change read again; null when nothing of it
-- is true any more.
--   An order's message: the rentals of its order that are out now, booked at
--     its place, with ITS booked end. One extended or given back is left out.
--   A renewal's: the vehicle's plate.
--   The month's list: made again, as the job makes it.
create function platform_private.outbox_facts(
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
  end;
$function$;

revoke all on function platform_private.outbox_facts(platform.notification_outbox, timestamptz)
  from public, anon, authenticated, service_role;

-- 5. outbox_stale() and outbox_ending() -------------------------------------------------------
-- Whether a queued message is no longer worth sending at p_now. As before:
-- past its stale moment, or none of its rentals still out. New: none of the
-- order's rentals out there still has THE BOOKED END THE MESSAGE NAMES; its
-- renewal's vehicle is sold, retired or lost, or the renewal was renewed; the
-- month's list is empty. Asked for every waiting message at each claim, so an
-- order's and a renewal's are looked up by their keys here, not through
-- outbox_facts().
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
      else false
    end;
$function$;

-- How a waiting message ends without being sent, and why; both null while it
-- may still go.
--   failed     may_have_been_sent: first tried 23 hours ago, and nobody knows
--              what became of it
--   expired    its time is over, or its rentals are back
--   cancelled  no_longer_true: what it says has changed
-- plpgsql, so that outbox_stale() is asked once, with its plan kept: a claim
-- asks this for every waiting message.
create function platform_private.outbox_ending(
  p_row platform.notification_outbox, p_now timestamptz, out status text, out why text)
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if p_row.first_tried_at <= p_now - interval '23 hours' then
    status := 'failed';
    why := 'may_have_been_sent';
  elsif not platform_private.outbox_stale(p_row, p_now) then
    return;
  elsif p_row.stale_after <= p_now
    or (p_row.kind in ('end_of_rental', 'overdue_staff', 'overdue_customer')
      and not exists (
        select 1
        from jsonb_array_elements(coalesce(p_row.payload -> 'rentals', '[]'::jsonb)) x
        join platform.reservations r
          on r.tenant_id = p_row.tenant_id
          and r.rental_id = (x ->> 'rental_id')::uuid
          and r.state = 'out'))
  then
    status := 'expired';
  else
    status := 'cancelled';
    why := 'no_longer_true';
  end if;
end;
$function$;

revoke all on function platform_private.outbox_ending(platform.notification_outbox, timestamptz)
  from public, anon, authenticated, service_role;

-- 6. claim_outbox_messages() ------------------------------------------------------------------
-- claim_outbox_messages(limit, now, lease): first ends every waiting message
-- that must not go any more (outbox_ending()), then claims up to p_limit that
-- are due (and due again, for a retry), oldest first, for p_lease_seconds:
-- each claim adds an attempt and clears the held reason. A message another
-- run holds the lease on, or whose row is locked, is left alone.
-- Answers { expired, cancelled, failed, messages: [{ id, tenant_id, kind,
-- channel, recipient, attempt, due_at }] }: WHICH messages, and no more. The
-- facts, the language and the address are start_outbox_send()'s, read just
-- before the send, never the claim's, which may be a minute old by then.
-- p_tenant_id limits a run to one shop (the tests; a by-hand run).
-- Locks: outbox rows only, `for update skip locked` (never waits): the ended
-- ones in id order, the due ones oldest first (due_at, id).
create or replace function platform.claim_outbox_messages(
  p_limit integer default 20,
  p_now timestamptz default now(),
  p_lease_seconds integer default 300,
  p_tenant_id uuid default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_ended jsonb;
  v_claimed jsonb;
begin
  if p_limit is null or p_limit < 1 or p_limit > 500 or p_now is null
    or p_lease_seconds is null or p_lease_seconds < 30 or p_lease_seconds > 3600
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  with ending as (
    select x.id, e.status, e.why
    from platform.notification_outbox x
    cross join lateral platform_private.outbox_ending(x, p_now) e
    where x.status = 'queued' and (x.claimed_until is null or x.claimed_until <= p_now)
      and (p_tenant_id is null or x.tenant_id = p_tenant_id)
      and e.status is not null
    order by x.id
    for update of x skip locked
  ),
  ended as (
    update platform.notification_outbox x
    set status = ending.status, held_reason = null, claimed_until = null,
      last_error = coalesce(ending.why, x.last_error),
      expired_at = case when ending.status = 'expired' then p_now else x.expired_at end,
      failed_at = case when ending.status = 'failed' then p_now else x.failed_at end
    from ending
    where x.id = ending.id
    returning x.status
  )
  select jsonb_build_object(
    'expired', count(*) filter (where ended.status = 'expired'),
    'cancelled', count(*) filter (where ended.status = 'cancelled'),
    'failed', count(*) filter (where ended.status = 'failed'))
  into v_ended
  from ended;

  with picked as (
    select x.id from platform.notification_outbox x
    where x.status = 'queued'
      and coalesce(x.next_attempt_at, x.due_at) <= p_now
      and (x.claimed_until is null or x.claimed_until <= p_now)
      and (p_tenant_id is null or x.tenant_id = p_tenant_id)
    order by x.due_at, x.id
    limit p_limit
    for update skip locked
  ),
  claimed as (
    update platform.notification_outbox x
    set claimed_until = p_now + make_interval(secs => p_lease_seconds),
        attempts = x.attempts + 1,
        held_reason = null
    from picked
    where x.id = picked.id
    returning x.*
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id, 'tenant_id', c.tenant_id, 'kind', c.kind, 'channel', c.channel,
      'recipient', c.recipient, 'attempt', c.attempts, 'due_at', c.due_at)
    order by c.due_at, c.id), '[]'::jsonb)
  into v_claimed
  from claimed c;

  return v_ended || jsonb_build_object('messages', v_claimed);
end;
$function$;

-- 7. Just before a send -----------------------------------------------------------------------
-- start_outbox_send(id, attempt): may this claimed message go now, and what
-- exactly? Only a yes sends.
--
-- Answers one of:
--   { ok: true, message: { ..., try, payload, shop_name, language, to,
--       reply_to, words } }
--     words null: a first try. The sender words the facts and keeps the words
--       (keep_outbox_words()) before the provider gets them.
--     words set: a retry. They go out as they are, to `to`, or not at all.
--     try: the number of the try that is about to happen, 1 for a first. A
--       first try is counted by keep_outbox_words(), a retry here.
--     to empty: nobody to send to; the sender ends it as failed.
--   { ok: false, reason: 'stale_claim' }  not this run's any more: the
--       attempt or the lease is another's, or it is not waiting. Nothing is
--       written.
--   { ok: false, reason: 'busy' }  its row, or its new customer's, is locked:
--       left for the next run. Nothing is written.
--   { ok: false, reason: 'ended', status, why }  ended here and now:
--       outbox_ending()'s; or cancelled with why
--         no_customer       the order has nobody
--         customer_changed  a retry: the order has another customer than the
--                           one tried (one merged into is the same)
--         address_changed   a retry: that customer, or the shop, has another
--                           address
--         facts_changed     a retry: something the kept words say
--                           (tried_payload) is no longer true
--
-- A try whose words were never kept reached nobody: the next is a first try.
--
-- p_now: the sender's clock, the same that the claim was dated with.
-- Never waits (`skip locked`), so it can stand in no deadlock. Customers
-- before outbox rows, as merge_customers(). The order, the renewal and the
-- vehicle are read without a lock.
create function platform.start_outbox_send(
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
  v_to := platform_private.outbox_addresses(v_row.tenant_id, v_row.recipient, v_customer);
  v_address := encode(sha256(convert_to(v_row.id || ' ' || v_to::text, 'UTF8')), 'hex');
  v_facts := platform_private.outbox_facts(v_row, p_now);
  select e.status, e.why into v_status, v_why
  from platform_private.outbox_ending(v_row, p_now) e;
  if v_status is null then
    v_why := case
      when v_facts is null then 'no_longer_true'
      when v_row.recipient = 'customer' and v_customer is null then 'no_customer'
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
        (select l.email from platform.locations l
         where l.tenant_id = v_row.tenant_id and l.is_default) end,
      'words', v_row.words))
    from platform.tenants t where t.id = v_row.tenant_id);
end;
$function$;

revoke all on function platform.start_outbox_send(bigint, integer, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function platform.start_outbox_send(bigint, integer, timestamptz)
  to service_role;

-- keep_outbox_words(id, attempt, words): the first try's email word for word,
-- kept after start_outbox_send()'s yes and before the provider gets it, and
-- the try counted. Only { ok: true } sends. { ok: false, reason: 'stale_claim' }: the message is
-- another run's by now, or has words already; nothing is written.
-- p_words: { from, reply_to, subject, text, html }, all text; reply_to may be
-- null. Lock: the one outbox row.
create function platform.keep_outbox_words(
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
    or (select array_agg(k order by k) from jsonb_object_keys(p_words) k)
      is distinct from array['from', 'html', 'reply_to', 'subject', 'text']
    or exists (
      select 1 from jsonb_each(p_words) w
      where jsonb_typeof(w.value) <> 'string'
        and not (w.key = 'reply_to' and jsonb_typeof(w.value) = 'null'))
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

revoke all on function platform.keep_outbox_words(bigint, integer, jsonb, timestamptz)
  from public, anon, authenticated, service_role;
grant execute on function platform.keep_outbox_words(bigint, integer, jsonb, timestamptz)
  to service_role;

-- 8. The end check ----------------------------------------------------------------------------
do $check$
declare
  v record;
begin
  -- The new functions: definers, pinned, for exactly whom they are.
  for v in
    select * from (values
      ('platform_private.merged_customer(uuid,uuid)', 's', array[]::text[]),
      ('platform_private.outbox_customer(platform.notification_outbox)', 's', array[]::text[]),
      ('platform_private.outbox_addresses(uuid,text,uuid)', 's', array[]::text[]),
      ('platform_private.renewal_current(uuid,uuid)', 's', array[]::text[]),
      ('platform_private.outbox_facts(platform.notification_outbox,timestamptz)', 's',
        array[]::text[]),
      ('platform_private.outbox_ending(platform.notification_outbox,timestamptz)', 's',
        array[]::text[]),
      -- Volatile matters: it reads again once it has the row.
      ('platform.start_outbox_send(bigint,integer,timestamptz)', 'v', array['service_role']),
      ('platform.keep_outbox_words(bigint,integer,jsonb,timestamptz)', 'v', array['service_role'])
    ) as t(name, volatility, grantees)
  loop
    if not exists (
      select 1 from pg_proc p
      where p.oid = to_regprocedure(v.name)
        and p.prosecdef and p.provolatile::text = v.volatility
        and array(select unnest(p.proconfig) order by 1)
          = array['lock_timeout=6s', 'search_path=""']
        and p.proacl is not null
        and array(
          select case a.grantee when 0 then 'PUBLIC' else a.grantee::regrole::text end
          from aclexplode(p.proacl) a
          where a.privilege_type = 'EXECUTE' and a.grantee <> p.proowner
          order by 1) = v.grantees)
    then
      raise exception 'outbox-faults: % is not a pinned definer for exactly who may call it', v.name;
    end if;
  end loop;

  -- The two re-created ones: their bodies alone changed.
  if (select count(*) from pg_proc p join outbox_before b on b.oid = p.oid
      where p.proowner = b.proowner and p.proacl::text is not distinct from b.acl
        and p.proconfig is not distinct from b.proconfig
        and p.prosecdef = b.prosecdef and p.provolatile = b.provolatile) <> 2
  then
    raise exception 'outbox-faults: a re-created function is not what it was apart from its body';
  end if;

  -- No job may queue a skipped message again: the one writer that puts a row
  -- back to queued names the states it takes, and skipped is not among them
  -- (its body is the guard's above).
  if not exists (
    select 1 from pg_constraint c
    where c.conrelid = 'platform.notification_outbox'::regclass
      and c.conname = 'notification_outbox_status_check' and c.convalidated
      and pg_get_constraintdef(c.oid) like '%skipped%')
  then
    raise exception 'outbox-faults: the state skipped is missing';
  end if;
end;
$check$;
