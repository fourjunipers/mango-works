-- The rental agreement by link: a shop's limit of 100 links counts the links
-- that still work, as agreement_link_state() says, and no others.
--
-- Created again, from 20270101003840 (checksum below), with that one line
-- more: platform.make_agreement_link(). Its owner, grants and settings stay.
--
-- LOCKS: as before (root CLAUDE.md, The agreement by link). The count reads
-- and locks nothing. This migration locks no table.
--
-- Written once for Supabase and Neon.

create temporary table agreement_link_count_before on commit drop as
select p.oid, md5(p.prosrc) as md5, p.proowner, p.proacl::text as acl, p.proconfig, p.prosecdef, p.provolatile
from pg_proc p where p.oid = to_regprocedure('platform.make_agreement_link(uuid,uuid)');

do $guard$
begin
  if (select b.md5 from agreement_link_count_before b) is distinct from '8a638c9d18c56809f6527b1519022ccc' then
    raise exception 'make_agreement_link(): not the body its latest migration left (md5 %)',
      coalesce((select b.md5 from agreement_link_count_before b), 'missing');
  end if;
end;
$guard$;

create or replace function platform.make_agreement_link(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_me uuid := (select platform_private.app_uid());
  v_customer_id uuid;
  v_offer jsonb;
  v_secret text;
  v_now timestamptz;
  v_link platform_private.agreement_links%rowtype;
begin
  if not platform_private.has_role(p_tenant_id, platform_private.booking_roles('orders')) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  select o.customer_id into v_customer_id
  from platform.orders o
  where o.tenant_id = p_tenant_id and o.id = p_order_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  v_offer := platform_private.agreement_offer_core(p_tenant_id, p_order_id);
  if not (v_offer -> 'ok')::boolean then
    return jsonb_build_object('ok', false, 'reason', v_offer ->> 'reason');
  end if;
  if (
    select count(*) from platform_private.agreement_links l
    where l.tenant_id = p_tenant_id and l.order_id <> p_order_id and l.ended is null
      and l.created_at > clock_timestamp() - interval '7 days'
      and platform_private.agreement_link_state(l) = 'open') >= 100
  then
    return jsonb_build_object('ok', false, 'reason', 'too_many_links');
  end if;

  -- 256 random bits.
  v_secret := encode(extensions.gen_random_bytes(32), 'hex');
  v_now := clock_timestamp();
  v_link.id := gen_random_uuid();
  v_link.tenant_id := p_tenant_id;
  v_link.order_id := p_order_id;
  v_link.created_at := v_now;
  if platform_private.agreement_link_until(v_link) <= v_now then
    return jsonb_build_object('ok', false, 'reason', 'pickup_passed');
  end if;

  update platform_private.agreement_links l
  set ended = 'replaced', ended_at = v_now, ended_by = v_me
  where l.tenant_id = p_tenant_id and l.order_id = p_order_id and l.ended is null;
  insert into platform_private.agreement_links (
    id, tenant_id, order_id, customer_id, secret_hash, created_by, created_at)
  values (
    v_link.id, p_tenant_id, p_order_id, v_customer_id,
    extensions.digest(v_secret, 'sha256'), v_me, v_now);
  perform platform_private.audit(
    p_tenant_id, 'agreement_links', v_link.id::text, 'made', null,
    jsonb_build_object('order_id', p_order_id, 'customer_id', v_customer_id));
  return jsonb_build_object('ok', true, 'id', v_link.id, 'secret', v_secret,
    'until', platform_private.agreement_link_until(v_link));
exception
  when lock_not_available or deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

do $check$
begin
  if not exists (
    select 1
    from agreement_link_count_before b
    join pg_proc p on p.oid = b.oid
    where p.proowner = b.proowner
      and p.proacl::text is not distinct from b.acl
      and p.proconfig is not distinct from b.proconfig
      and p.prosecdef = b.prosecdef
      and p.provolatile = b.provolatile
      and md5(p.prosrc) = '6c4e698551f599ea49e741cc8277978e')
  then
    raise exception 'make_agreement_link(): its owner, its grants or its settings changed, or not its body';
  end if;
end;
$check$;
