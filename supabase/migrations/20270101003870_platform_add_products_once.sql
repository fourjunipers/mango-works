-- ADD PRODUCTS, ONCE (Mark, 24 Dec 2026).
--
-- "Add products" sends a key with its lines, one for each press. The same key
-- again, with the same lines, by the same person, on the same order: the order
-- as it stands, with "repeat": true, and nothing is added. Anything else under
-- that key: key_reused. Only what was added keeps its key.
-- add_to_order() and save_order() with lines take "key"; without one they add
-- as they did.
--
-- Locks (root CLAUDE.md): the key's row comes first, before any advisory lock,
-- with nothing in hand; its keys take the shop's, the order's and the user's
-- rows for key share. The new table and two functions; no other table is touched.
-- Written once for Supabase and Neon. Deploy order: the migration first.

set local lock_timeout = '10s';

-- 0. What this migration expects to find ---------------------------------------------------------
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in select * from (values
    ('platform.add_to_order(uuid,uuid,jsonb)',
      'eba9c62537f962358c43908672f2dd7a'),
    ('platform.save_order(uuid,uuid,jsonb)',
      '6d69c0f402eff63a3c16469d841dc90e')) f(name, body)
  loop
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.body then
      raise exception 'add-keys: % is not the newest body (md5 %)', v.name, v_md5;
    end if;
  end loop;
end;
$guard$;

create temporary table add_keys_before on commit drop as
select p.oid, p.prosecdef, p.provolatile, p.proowner, p.proacl::text as acl, p.proconfig
from pg_proc p
where p.oid = any (array[
  to_regprocedure('platform.add_to_order(uuid,uuid,jsonb)'),
  to_regprocedure('platform.save_order(uuid,uuid,jsonb)')]);

-- The keys of "Add products" ---------------------------------------------------------------------
create table platform.order_add_keys (
  tenant_id uuid not null constraint order_add_keys_tenant_fkey
    references platform.tenants (id) on delete cascade,
  key uuid not null,
  order_id uuid not null,
  -- Who pressed; empty for the server.
  created_by uuid constraint order_add_keys_created_by_fkey
    references platform.users (id),
  created_at timestamptz not null default clock_timestamp(),
  -- What was added: products, places, times, quantities and vehicles, no price.
  lines_md5 text not null constraint order_add_keys_lines_check check (lines_md5 ~ '^[0-9a-f]{32}$'),
  constraint order_add_keys_pkey primary key (tenant_id, key),
  constraint order_add_keys_order_fkey foreign key (tenant_id, order_id)
    references platform.orders (tenant_id, id) on delete cascade
);
comment on table platform.order_add_keys is
  'One press of "Add products" that was saved: its key, the order, who pressed and a fingerprint of the lines. Written only by add_order_key(), for add_to_order() and save_order().';
create index order_add_keys_order on platform.order_add_keys (tenant_id, order_id);
create index order_add_keys_created_by on platform.order_add_keys (created_by);

alter table platform.order_add_keys enable row level security;
create policy "Who may add products reads the keys" on platform.order_add_keys
  for select to authenticated
  using (
    tenant_id = any ((
      select platform_private.my_tenant_ids(platform_private.booking_roles('reserve'))
    )::uuid[])
  );
revoke all on table platform.order_add_keys from public, anon, authenticated, service_role;
grant select on table platform.order_add_keys to authenticated, service_role;

-- Is this press new? Asked before anything else of the order is judged, with
-- no lock in hand: the key's insert takes the shop's, the order's and the
-- user's rows for key share, and waits only for another press of the same key,
-- until that one is finished. Answers
--   new         the key is ours now; the caller deletes it when nothing is added;
--   repeat      this very press was saved before: nothing more to do;
--   key_reused  the key was saved with other lines, by somebody else or on
--               another order;
--   none        whoever calls may not add, or there is no such order here:
--               the caller goes on and gives its own answer.
create function platform_private.add_order_key(
  p_tenant_id uuid,
  p_order_id uuid,
  p_key uuid,
  p_lines jsonb
)
returns text
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_user uuid := platform_private.app_uid();
  v_md5 text;
  v_row platform.order_add_keys;
begin
  if platform_private.app_role() is distinct from 'service_role'
    and not platform_private.has_role(p_tenant_id, platform_private.booking_roles('reserve'))
  then
    return 'none';
  end if;
  if not exists (
    select 1 from platform.orders o where o.id = p_order_id and o.tenant_id = p_tenant_id)
  then
    return 'none';
  end if;
  select md5(coalesce(string_agg(
    concat_ws('|', e.value ->> 'product_id', e.value ->> 'location_id', e.value ->> 'starts_at',
      e.value ->> 'ends_at', e.value ->> 'quantity', e.value ->> 'parent', e.value ->> 'unit_ids'),
    E'\n' order by e.ord), ''))
  into v_md5
  from jsonb_array_elements(case when jsonb_typeof(p_lines) = 'array' then p_lines else '[]' end)
    with ordinality e(value, ord);
  begin
    insert into platform.order_add_keys (tenant_id, key, order_id, created_by, lines_md5)
    values (p_tenant_id, p_key, p_order_id, v_user, v_md5)
    on conflict do nothing;
    if found then
      return 'new';
    end if;
  exception
    -- The order was deleted in the same instant.
    when foreign_key_violation then
      return 'none';
  end;
  -- In a new statement: the first press may have finished only now.
  select k.* into v_row
  from platform.order_add_keys k where k.tenant_id = p_tenant_id and k.key = p_key;
  if v_row.order_id = p_order_id and v_row.created_by is not distinct from v_user
    and v_row.lines_md5 = v_md5
  then
    return 'repeat';
  end if;
  return 'key_reused';
end;
$function$;
revoke all on function platform_private.add_order_key(uuid, uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;

-- add_to_order(): one press adds once -------------------------------------------------------------
create or replace function platform.add_to_order(p_tenant_id uuid, p_order_id uuid, p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_key text;
  v_status text;
  v_answer jsonb;
  -- One press of "Add products" (20270101003870).
  v_press uuid;
  v_asked text;
begin
  if p_order_id is null or p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('lines', 'charges', 'replace', 'key') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if jsonb_typeof(p_request -> 'charges') = 'array' and exists (
    select 1 from jsonb_array_elements(p_request -> 'charges') e
    where e.value ->> 'kind' is distinct from 'addition'
      and e.value ->> 'kind' is distinct from 'difference'
  ) then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;
  if p_request ? 'key' then
    v_press := platform_private.json_uuid(p_request, 'key', 'invalid_request');
    if v_press is null then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    -- Before the order's status: a press that was saved is answered so,
    -- whatever has become of the order since.
    v_asked := platform_private.add_order_key(
      p_tenant_id, p_order_id, v_press, p_request -> 'lines');
    if v_asked = 'repeat' then
      return jsonb_build_object('ok', true, 'order_id', p_order_id,
        'state', platform_private.order_state(p_tenant_id, p_order_id), 'repeat', true);
    elsif v_asked = 'key_reused' then
      return jsonb_build_object('ok', false, 'reason', 'key_reused', 'line', null);
    end if;
  end if;
  -- Read unlocked; reserve_core() reads it again under the order's row and
  -- answers try_again if it changed.
  select o.status into v_status
  from platform.orders o where o.id = p_order_id and o.tenant_id = p_tenant_id;
  if found and v_status <> 'booked' then
    if platform_private.app_role() is distinct from 'service_role'
      and not platform_private.has_role(p_tenant_id, platform_private.booking_roles('reserve'))
    then
      return jsonb_build_object('ok', false, 'reason', 'not_allowed', 'line', null);
    end if;
    v_answer := jsonb_build_object('ok', false, 'reason', 'not_booked', 'line', null);
  else
    v_answer := platform_private.reserve_core(
      p_tenant_id, jsonb_build_object('id', p_order_id), p_request -> 'lines',
      jsonb_build_object('action', 'add')
        || case when p_request ? 'charges'
          then jsonb_build_object('charges', p_request -> 'charges') else '{}'::jsonb end
        || case when p_request ? 'replace'
          then jsonb_build_object('replace', p_request -> 'replace') else '{}'::jsonb end);
  end if;
  if (v_answer ->> 'ok')::boolean then
    v_answer := v_answer
      || jsonb_build_object('state', platform_private.order_state(p_tenant_id, p_order_id));
  elsif v_asked = 'new' then
    -- Nothing was added, whoever refused it: the press may be sent again.
    delete from platform.order_add_keys k where k.tenant_id = p_tenant_id and k.key = v_press;
  end if;
  return v_answer;
end;
$function$;

-- save_order(): one press adds once ---------------------------------------------------------------
create or replace function platform.save_order(p_tenant_id uuid, p_order_id uuid, p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_caller text;
  v_key text;
  v_customer_id uuid;
  v_customer_sent boolean;
  v_notes text;
  v_notes_sent boolean;
  v_found record;
  v_locked uuid[];
  v_status text;
  v_redemption record;
  v_coupon record;
  v_uses record;
  v_reason text;
  v_currency text;
  v_answer jsonb;
  -- One press of "Add products" (20270101003870).
  v_press uuid;
  v_asked text;
begin
  if p_order_id is null or p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('lines', 'customer_id', 'notes', 'charges', 'replace', 'key') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;

  -- Lines added: reserve_core() does the rest.
  if p_request ? 'lines' and jsonb_typeof(p_request -> 'lines') <> 'null' then
    if p_request ? 'customer_id' or p_request ? 'notes' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    if p_request ? 'key' then
      v_press := platform_private.json_uuid(p_request, 'key', 'invalid_request');
      if v_press is null then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      -- Before the order's status: a press that was saved is answered so,
      -- whatever has become of the order since.
      v_asked := platform_private.add_order_key(
        p_tenant_id, p_order_id, v_press, p_request -> 'lines');
      if v_asked = 'repeat' then
        return jsonb_build_object('ok', true, 'order_id', p_order_id,
          'state', platform_private.order_state(p_tenant_id, p_order_id), 'repeat', true);
      elsif v_asked = 'key_reused' then
        return jsonb_build_object('ok', false, 'reason', 'key_reused', 'line', null);
      end if;
    end if;
    v_answer := platform_private.reserve_core(
      p_tenant_id, jsonb_build_object('id', p_order_id), p_request -> 'lines',
      jsonb_build_object('action', 'add')
        || case when p_request ? 'charges'
          then jsonb_build_object('charges', p_request -> 'charges') else '{}'::jsonb end
        || case when p_request ? 'replace'
          then jsonb_build_object('replace', p_request -> 'replace') else '{}'::jsonb end);
    if (v_answer ->> 'ok')::boolean then
      v_answer := v_answer
        || jsonb_build_object('state', platform_private.order_state(p_tenant_id, p_order_id));
    elsif v_asked = 'new' then
      -- Nothing was added, whoever refused it: the press may be sent again.
      delete from platform.order_add_keys k where k.tenant_id = p_tenant_id and k.key = v_press;
    end if;
    return v_answer;
  end if;
  -- Without lines nothing is added, and there is nothing to press twice.
  if p_request ? 'key' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  v_caller := platform_private.order_caller(p_tenant_id, p_order_id, 'reserve', 'channel');
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  v_customer_sent := p_request ? 'customer_id';
  v_customer_id := platform_private.json_uuid(p_request, 'customer_id', 'invalid_request');
  v_notes_sent := p_request ? 'notes';
  if v_notes_sent and jsonb_typeof(p_request -> 'notes') <> 'null' then
    v_notes := p_request ->> 'notes';
    if jsonb_typeof(p_request -> 'notes') <> 'string' or length(v_notes) not between 1 and 4000 then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  if not v_customer_sent and not v_notes_sent and not p_request ? 'charges' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  -- Not found, archived, or another shop's: the same answer.
  if v_customer_id is not null and not exists (
    select 1 from platform.customers c
    where c.id = v_customer_id and c.tenant_id = p_tenant_id and c.archived_at is null
  ) then
    return jsonb_build_object('ok', false, 'reason', 'customer_not_found');
  end if;
  perform platform_private.edit_charges(
    p_tenant_id, p_order_id, p_request, array['booking', 'period', 'addition', 'difference']);

  select o.status into v_found from platform.orders o where o.id = p_order_id;
  if v_found.status not in ('draft', 'new', 'booked') then
    return jsonb_build_object('ok', false, 'reason', 'not_editable');
  end if;

  -- Locks: the order's live reservations' products and places; no unit.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  if platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp()) then
    return jsonb_build_object('ok', false, 'reason', 'hold_expired');
  end if;
  select o.status, o.currency into v_status, v_currency from platform.orders o where o.id = p_order_id;
  if v_status is distinct from v_found.status or exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  v_reason := platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', true);
  if v_reason is not null then
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;

  -- The coupon's row, when a use the order holds moves to another customer.
  select x.id, x.coupon_id, x.customer_id into v_redemption
  from platform.coupon_redemptions x
  where x.tenant_id = p_tenant_id and x.booking_id = p_order_id and x.released_at is null
  order by x.id
  limit 1;
  if v_customer_sent and v_redemption.id is not null
    and v_redemption.customer_id is distinct from v_customer_id
  then
    select c.max_uses_per_customer into v_coupon
    from platform.coupons c where c.id = v_redemption.coupon_id
    for update;
    if v_coupon.max_uses_per_customer is not null then
      if v_customer_id is null then
        return jsonb_build_object('ok', false, 'reason', 'customer_needed');
      end if;
      select u.customer into v_uses
      from platform_private.coupon_uses(v_redemption.coupon_id, v_customer_id, p_order_id) u;
      if v_uses.customer >= v_coupon.max_uses_per_customer then
        return jsonb_build_object('ok', false, 'reason', 'coupon_used_up');
      end if;
    end if;
  end if;

  begin
    update platform.orders o
    set customer_id = case when v_customer_sent then v_customer_id else o.customer_id end,
      notes = case when v_notes_sent then v_notes else o.notes end
    where o.id = p_order_id;
    if v_customer_sent and v_redemption.id is not null then
      update platform.coupon_redemptions x set customer_id = v_customer_id
      where x.id = v_redemption.id;
    end if;
    perform platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', true, true);
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, p_request -> 'charges',
      platform_private.order_rental_ids(p_tenant_id, p_order_id),
      cardinality(platform_private.order_rental_ids(p_tenant_id, p_order_id)), true,
      array['booking', 'period', 'addition', 'difference']);
    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'save', null,
      jsonb_build_object(
        'customer_changed', v_customer_sent, 'notes_changed', v_notes_sent,
        'replaced', coalesce(p_request -> 'replace', '[]'::jsonb)));
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;
  return platform_private.edit_answer(p_tenant_id, p_order_id);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- The end check -----------------------------------------------------------------------------------
do $check$
declare
  v record;
begin
  for v in select * from (values
    ('platform.add_to_order(uuid,uuid,jsonb)',
      'ba55660646770fa6cf7a218cc0f50e9d'),
    ('platform.save_order(uuid,uuid,jsonb)',
      'eb71f7cd90e3466e5a9c27bf22afd904'),
    ('platform_private.add_order_key(uuid,uuid,uuid,jsonb)',
      '6ee7efd7d0da9bcf6869298ce1aa748d')) f(name, body)
  loop
    if not exists (
      select 1 from pg_proc p
      where p.oid = to_regprocedure(v.name) and md5(p.prosrc) = v.body)
    then
      raise exception 'add-keys: % is not as wanted', v.name;
    end if;
  end loop;
  -- The same owner, rights and settings as before, for every role.
  if (select count(*) from add_keys_before) <> 2 or exists (
    select 1 from add_keys_before b
    left join pg_proc p on p.oid = b.oid
    where (p.prosecdef, p.provolatile, p.proowner, p.proacl::text, p.proconfig)
      is distinct from (b.prosecdef, b.provolatile, b.proowner, b.acl, b.proconfig))
  then
    raise exception 'add-keys: the rights or settings of a function changed';
  end if;
  if exists (
    select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where p.oid = to_regprocedure('platform_private.add_order_key(uuid,uuid,uuid,jsonb)')
      and a.grantee <> p.proowner)
  then
    raise exception 'add-keys: add_order_key() is not closed';
  end if;
  if not (select c.relrowsecurity from pg_class c where c.oid = 'platform.order_add_keys'::regclass)
    or has_table_privilege('authenticated', 'platform.order_add_keys', 'insert, update, delete, truncate')
    or has_table_privilege('service_role', 'platform.order_add_keys', 'insert, update, delete, truncate')
    or has_table_privilege('anon', 'platform.order_add_keys', 'select')
  then
    raise exception 'add-keys: the rights of order_add_keys are not as wanted';
  end if;
end;
$check$;
