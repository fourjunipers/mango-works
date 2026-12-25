-- Cover prices (online-booking.md, chapter 4, way a; part 1 of online
-- booking). A service may be priced from a price list, as vehicles and gear
-- are, so that one "damage cover" has a day, a week and a month price; and a
-- service can say that it is damage cover.
--
--  1. lock_timeout.
--  2. What this migration expects to find.
--  3. product_pricing_method_by_type_check: 'tiered' for a service.
--  4. platform.save_product_pricing(), re-created. ONE LINE differs from
--     20261120000200 (the same rule, said in words before the check says it):
--       - when 'service' then v_row.pricing_method in ('per_period', 'fixed', 'free')
--       + when 'service' then v_row.pricing_method in ('tiered', 'per_period', 'fixed', 'free')
--  5. platform.products.damage_cover, for a service only.
--  6. The end check.
--
-- No price changes: no row of product_pricing is written, and nothing that
-- works out a price is touched (it never asks what kind of product it is).
-- Locks: save_product_pricing() takes what it took. The two alters take
-- their tables for a moment, under the 5-second limit.

set local lock_timeout = '5s';

do $check$
begin
  if (select md5(prosrc) from pg_proc
      where oid = to_regprocedure('platform.save_product_pricing(uuid,jsonb)'))
    is distinct from '2e48043424ae349b50484d4ceff55aab'
  then
    raise exception 'cover-prices: platform.save_product_pricing(uuid,jsonb) is not the text this migration was written against';
  end if;
end;
$check$;

alter table platform.product_pricing
  drop constraint product_pricing_method_by_type_check;
alter table platform.product_pricing
  -- Which way of pricing each type of product may use (owner, 15 Nov 2026;
  -- a service on a price list: Mark, 24 Dec 2026).
  add constraint product_pricing_method_by_type_check check (
    pricing_method is null
    or case product_type
      when 'vehicle' then pricing_method in ('tiered', 'per_period')
      when 'gear' then pricing_method in ('tiered', 'per_period', 'fixed')
      when 'service' then pricing_method in ('tiered', 'per_period', 'fixed', 'free')
      when 'sale_item' then pricing_method = 'fixed'
      else false
    end
  );

create or replace function platform.save_product_pricing(p_product_id uuid, p_settings jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_product record;
  v_row platform.product_pricing;
  v_template platform.price_templates;
  v_exists boolean;
  v_key text;
  v_currency text;
  v_own uuid;
  v_shared uuid;
  v_hourly bigint;
  v_old_method text;
  v_profile uuid;
begin
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' then
    raise exception 'invalid_pricing' using errcode = '22023';
  end if;

  select p.id, p.tenant_id, p.type, p.name into v_product
  from platform.products p
  where p.id = p_product_id;
  -- Read without a lock: someone who is about to be refused must not be
  -- able to hold up the shop's own saves by asking.
  -- Not found, or not this person's shop, or not their role: the same answer.
  if v_product.id is null
    or not platform_private.has_role(v_product.tenant_id, platform_private.pricing_roles('write'))
  then
    raise exception 'only_owner_or_manager' using errcode = '42501';
  end if;
  -- The caller may: now the product's row. A product never changes shop
  -- (products_tenant_is_fixed), so what was checked above still holds; it
  -- may have been deleted meanwhile.
  select p.id, p.tenant_id, p.type, p.name into v_product
  from platform.products p
  where p.id = p_product_id
  for no key update;
  if v_product.id is null then
    raise exception 'only_owner_or_manager' using errcode = '42501';
  end if;

  for v_key in select jsonb_object_keys(p_settings) loop
    if v_key not in (
      'pricing_method', 'price_amount', 'price_period', 'price_template_id', 'own_list',
      'base_amount', 'long_stay_day', 'deposit', 'taxable', 'tax_profile_id', 'replacement_price'
    ) then
      raise exception 'invalid_pricing' using errcode = '22023';
    end if;
  end loop;
  if p_settings ? 'own_list' and p_settings ? 'price_template_id' then
    raise exception 'invalid_pricing' using errcode = '22023';
  end if;

  select currency into v_currency from platform.tenants where id = v_product.tenant_id;
  select id into v_own from platform.price_templates where product_id = p_product_id;

  -- The price list's row, before the pricing row.
  if p_settings ? 'own_list' then
    if jsonb_typeof(p_settings -> 'own_list') <> 'object' then
      raise exception 'invalid_pricing' using errcode = '22023';
    end if;
    perform platform_private.check_template_days(p_settings -> 'own_list' -> 'days');
    v_hourly := platform_private.json_whole(p_settings -> 'own_list', 'hourly', 'invalid_price_list');
    if v_hourly = 0 then
      raise exception 'invalid_price_list' using errcode = '22023';
    end if;
    if v_own is null then
      insert into platform.price_templates (tenant_id, name, currency, product_id, kind, hourly)
      values (v_product.tenant_id, v_product.name, v_currency, p_product_id, 'amounts', v_hourly)
      returning id into v_own;
    else
      perform 1 from platform.price_templates where id = v_own for update;
      update platform.price_templates set hourly = v_hourly where id = v_own;
    end if;
    perform platform_private.write_template_days(
      v_own, v_product.tenant_id, p_settings -> 'own_list' -> 'days'
    );
  elsif p_settings ? 'price_template_id' then
    v_shared := platform_private.json_uuid(p_settings, 'price_template_id', 'invalid_pricing');
    if v_shared is not null then
      select * into v_template from platform.price_templates
      where id = v_shared and tenant_id = v_product.tenant_id and product_id is null
      for key share;
      if not found then
        raise exception 'invalid_price_list' using errcode = '22023';
      end if;
    end if;
  end if;

  -- The tax profile's row, after the list's and before the pricing row: a
  -- profile named here can't be archived until this save is done
  -- (save_tax_profile takes it for update before it looks for products).
  if p_settings ? 'tax_profile_id' then
    v_profile := platform_private.json_uuid(p_settings, 'tax_profile_id', 'invalid_pricing');
    if v_profile is not null then
      perform 1 from platform.tax_profiles
      where id = v_profile and tenant_id = v_product.tenant_id and archived_at is null
      for share;
      if not found then
        raise exception 'invalid_tax_profile' using errcode = 'P0001';
      end if;
    end if;
  end if;

  select * into v_row from platform.product_pricing where product_id = p_product_id for update;
  v_exists := found;
  if not v_exists then
    v_row.product_id := p_product_id;
    v_row.tenant_id := v_product.tenant_id;
    v_row.product_type := v_product.type;
    v_row.currency := v_currency;
    v_row.taxable := true;
  end if;
  v_old_method := v_row.pricing_method;

  if p_settings ? 'pricing_method' then
    if jsonb_typeof(p_settings -> 'pricing_method') = 'null' then
      v_row.pricing_method := null;
    elsif jsonb_typeof(p_settings -> 'pricing_method') <> 'string'
      or (p_settings ->> 'pricing_method') not in ('tiered', 'per_period', 'fixed', 'free')
    then
      raise exception 'invalid_pricing' using errcode = '22023';
    else
      v_row.pricing_method := p_settings ->> 'pricing_method';
    end if;
  end if;
  -- Which way of pricing each type may use: said here in words, and held by
  -- product_pricing_method_by_type_check whoever writes.
  if v_row.pricing_method is not null and not (
    case v_product.type
      when 'vehicle' then v_row.pricing_method in ('tiered', 'per_period')
      when 'gear' then v_row.pricing_method in ('tiered', 'per_period', 'fixed')
      when 'service' then v_row.pricing_method in ('tiered', 'per_period', 'fixed', 'free')
      when 'sale_item' then v_row.pricing_method = 'fixed'
      else false
    end
  ) then
    raise exception 'pricing_method_not_allowed' using errcode = 'P0001';
  end if;

  if p_settings ? 'price_amount' then
    v_row.price_amount := platform_private.json_whole(p_settings, 'price_amount', 'invalid_pricing');
  end if;
  if p_settings ? 'price_period' then
    if jsonb_typeof(p_settings -> 'price_period') = 'null' then
      v_row.price_period := null;
    elsif jsonb_typeof(p_settings -> 'price_period') <> 'string'
      or (p_settings ->> 'price_period') not in ('hour', 'day', 'week', 'month')
    then
      raise exception 'invalid_pricing' using errcode = '22023';
    else
      v_row.price_period := p_settings ->> 'price_period';
    end if;
  end if;
  if p_settings ? 'base_amount' then
    v_row.base_amount := platform_private.json_whole(p_settings, 'base_amount', 'invalid_pricing');
  end if;
  if p_settings ? 'long_stay_day' then
    v_row.long_stay_day := platform_private.json_whole(p_settings, 'long_stay_day', 'invalid_pricing');
  end if;
  if p_settings ? 'deposit' then
    v_row.deposit := platform_private.json_whole(p_settings, 'deposit', 'invalid_pricing');
    if v_row.deposit is not null and v_product.type <> 'vehicle' then
      raise exception 'deposit_vehicles_only' using errcode = 'P0001';
    end if;
  end if;
  if p_settings ? 'replacement_price' then
    v_row.replacement_price :=
      platform_private.json_whole(p_settings, 'replacement_price', 'invalid_pricing');
    if v_row.replacement_price is not null and v_product.type <> 'gear' then
      raise exception 'replacement_gear_only' using errcode = 'P0001';
    end if;
  end if;
  -- A price of zero is refused: nothing is charged only by choosing "free".
  if v_row.price_amount = 0 or v_row.base_amount = 0 or v_row.long_stay_day = 0
    or v_row.replacement_price = 0
  then
    raise exception 'price_zero' using errcode = 'P0001';
  end if;
  if p_settings ? 'taxable' then
    if jsonb_typeof(p_settings -> 'taxable') <> 'boolean' then
      raise exception 'invalid_pricing' using errcode = '22023';
    end if;
    v_row.taxable := (p_settings ->> 'taxable')::boolean;
  end if;
  if p_settings ? 'tax_profile_id' then
    -- Checked and locked above.
    v_row.tax_profile_id := v_profile;
  end if;

  if p_settings ? 'own_list' then
    v_row.price_template_id := v_own;
    v_row.template_kind := 'amounts';
  elsif p_settings ? 'price_template_id' then
    v_row.price_template_id := v_shared;
    v_row.template_kind := v_template.kind;
  end if;

  -- Only the columns of the method in force are kept.
  if v_row.pricing_method is distinct from 'tiered' then
    v_row.price_template_id := null;
    v_row.template_kind := null;
    v_row.long_stay_day := null;
  end if;
  if v_row.pricing_method is distinct from 'per_period' then
    v_row.price_period := null;
  end if;
  if v_row.pricing_method is null or v_row.pricing_method not in ('per_period', 'fixed') then
    v_row.price_amount := null;
  end if;
  if v_row.template_kind is distinct from 'multipliers' then
    v_row.base_amount := null;
  end if;
  if not v_row.taxable then
    v_row.tax_profile_id := null;
  end if;
  -- What is missing for the method chosen, in words instead of a check's name.
  if v_row.pricing_method = 'tiered' and v_row.price_template_id is null then
    raise exception 'price_list_required' using errcode = 'P0001';
  end if;
  if v_row.pricing_method in ('per_period', 'fixed') and v_row.price_amount is null
    or v_row.pricing_method = 'per_period' and v_row.price_period is null
  then
    raise exception 'price_required' using errcode = 'P0001';
  end if;
  if v_row.template_kind = 'multipliers' and v_row.base_amount is null then
    raise exception 'base_price_required' using errcode = 'P0001';
  end if;

  if v_exists then
    update platform.product_pricing
    set pricing_method = v_row.pricing_method,
        price_amount = v_row.price_amount,
        price_period = v_row.price_period,
        price_template_id = v_row.price_template_id,
        template_kind = v_row.template_kind,
        base_amount = v_row.base_amount,
        long_stay_day = v_row.long_stay_day,
        deposit = v_row.deposit,
        taxable = v_row.taxable,
        tax_profile_id = v_row.tax_profile_id,
        replacement_price = v_row.replacement_price
    where product_id = p_product_id
    returning * into v_row;
  else
    insert into platform.product_pricing (
      product_id, tenant_id, product_type, currency, pricing_method, price_amount, price_period,
      price_template_id, template_kind, base_amount, long_stay_day, deposit, taxable,
      tax_profile_id, replacement_price
    )
    values (
      v_row.product_id, v_row.tenant_id, v_row.product_type, v_row.currency, v_row.pricing_method,
      v_row.price_amount, v_row.price_period, v_row.price_template_id, v_row.template_kind,
      v_row.base_amount, v_row.long_stay_day, v_row.deposit, v_row.taxable, v_row.tax_profile_id,
      v_row.replacement_price
    )
    returning * into v_row;
  end if;

  -- Its own list, no longer the one it is priced from: gone.
  if v_own is not null and v_row.price_template_id is distinct from v_own then
    delete from platform.price_templates where id = v_own;
  end if;

  -- How it is priced changing is an event of its own on the product.
  if v_row.pricing_method is distinct from v_old_method then
    perform platform_private.audit(
      v_row.tenant_id, 'products', p_product_id::text, 'pricing_change',
      jsonb_build_object('pricing_method', v_old_method),
      jsonb_build_object('pricing_method', v_row.pricing_method)
    );
  end if;
  return to_jsonb(v_row);
end;
$function$;

-- As they were (20261115000200).
revoke all on function platform.save_product_pricing(uuid, jsonb) from public, anon;
grant execute on function platform.save_product_pricing(uuid, jsonb) to authenticated;

-- "This is damage cover": nothing else tells a cover from a delivery. The
-- rental agreement reads it. Written under the products' own policies
-- (owners and managers), as every other column of a product is.
alter table platform.products
  add column damage_cover boolean not null default false,
  add constraint products_damage_cover_check
    check (type = 'service' or not damage_cover);

comment on column platform.products.damage_cover is
  'A service only: this extra is damage cover (the agreement states it and does not ask).';

do $check$
begin
  if not exists (
    select 1 from pg_proc p
    where p.oid = to_regprocedure('platform.save_product_pricing(uuid,jsonb)')
      and p.prosecdef and p.proconfig = array['search_path=""']
      and has_function_privilege('authenticated', p.oid, 'execute')
      and not has_function_privilege('anon', p.oid, 'execute'))
  then
    raise exception 'cover-prices: platform.save_product_pricing(uuid,jsonb) is not a definer the members alone may call';
  end if;
  if (select count(*) from pg_constraint
      where convalidated and conname in
        ('product_pricing_method_by_type_check', 'products_damage_cover_check')) <> 2
  then
    raise exception 'cover-prices: a check is missing or not validated';
  end if;
end;
$check$;
