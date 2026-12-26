-- Messages on the order say that an agreement which was sent by email was
-- withdrawn since, as they say it of a paper that was canceled.
--
-- MADE AGAIN, its body alone, behind a guard:
--   platform.order_mails()  `canceled` is true for an agreement too, once it
--                           went, or may have, and is withdrawn. `instead`
--                           stays null: what is signed anew is offered itself.
-- Nothing else is written, and no message that waits is touched: outbox_facts()
-- leaves out a withdrawn agreement already (20270101004070).
--
-- LOCKS. None: it only reads.

-- 0. lock_timeout, and what this migration expects to find --------------------------------------
do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

do $guard$
declare
  v_md5 text;
begin
  select md5(p.prosrc) into v_md5 from pg_proc p
  where p.oid = to_regprocedure('platform.order_mails(uuid,uuid,timestamptz)');
  if v_md5 is distinct from 'e3878a3adfae9a38bf883a5976352a65' then
    raise exception 'withdrawn-mails: order_mails() is not the newest body (md5 %)', v_md5;
  end if;
end;
$guard$;

create temporary table withdrawn_mails_before on commit drop as
select p.oid, p.prosecdef, p.provolatile, p.proowner, p.proacl::text as acl, p.proconfig
from pg_proc p
where p.oid = to_regprocedure('platform.order_mails(uuid,uuid,timestamptz)');

-- 1. The emails of an order ------------------------------------------------------------------------
create or replace function platform.order_mails(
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
          'canceled', x.first_tried_at is not null and (p.status is not distinct from 'canceled'
            -- 004100, the one change to this body: a signed agreement, withdrawn.
            or exists (
              select 1 from platform.agreements a
              where a.tenant_id = o.tenant_id and a.order_id = o.id and a.withdrawn_at is not null
                and a.id = (x.payload ->> 'agreement_id')::uuid)),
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

-- 2. The end check ---------------------------------------------------------------------------------
do $check$
begin
  -- The same owner, rights and settings as before, for every role.
  if not exists (
    select 1 from withdrawn_mails_before b
    join pg_proc p on p.oid = b.oid
    where md5(p.prosrc) = 'f4fe00d5a9331850d45031a9e399cfdd'
      and (p.prosecdef, p.provolatile, p.proowner, p.proacl::text, p.proconfig)
        is not distinct from (b.prosecdef, b.provolatile, b.proowner, b.acl, b.proconfig))
  then
    raise exception 'withdrawn-mails: order_mails() is not as wanted';
  end if;
end;
$check$;
