-- Phase 3 stage 12: a customer's completed rentals, for the app
-- (docs/phase-3-plan.md §5.1, §3.1; Mark, 5 Dec 2026).
--
-- The returning-customer discount reads completed_rentals() (§5.1). That
-- count lives in platform_private, which nobody signed in and not the server
-- may call; until now it reached the app only inside order_view(), which
-- needs an order. New order, a re-price and bookOnline() need it for a
-- customer before (or apart from) any order, so this is the one way to ask.
--
-- platform.customer_completed_rentals(tenant, customer) -> jsonb
--   { ok: true,  completed_rentals: n }
--   { ok: false, reason: 'not_allowed' }  not an owner, manager or staff of
--                                         the shop, and not the server
--   { ok: false, reason: 'not_found' }    no such customer in this shop: one
--                                         that doesn't exist, one of another
--                                         shop and a null id answer alike, so
--                                         the call can't be used to probe
--
-- Read-only: stable, takes no lock (no `for ...` clause, no advisory lock),
-- writes nothing. Who is calling comes from read_role() (app_uid() and
-- app_role(), decision 43), as the stage 7 reads do.

create function platform.customer_completed_rentals(p_tenant_id uuid, p_customer_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  if not platform_private.reads_orders(platform_private.read_role(p_tenant_id)) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_customer_id is null or not exists (
    select 1 from platform.customers c
    where c.tenant_id = p_tenant_id and c.id = p_customer_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object(
    'ok', true,
    'completed_rentals', platform_private.completed_rentals(p_tenant_id, p_customer_id));
end;
$function$;

revoke all on function platform.customer_completed_rentals(uuid, uuid) from public, anon;
grant execute on function platform.customer_completed_rentals(uuid, uuid)
  to authenticated, service_role;
