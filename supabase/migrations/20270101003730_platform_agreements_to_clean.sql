-- The rental agreement, part C1 (docs of the plan: customer-page.md, chapter
-- 9): what the cleaning 24 months after a rental WOULD do. It only says so.
--
-- NOTHING IS ERASED, NOTHING IS SCHEDULED and nobody may call it from outside.
-- The 24 months are a proposal until the lawyer has answered, and erasing
-- can't be undone. The part that erases is a migration of its own, once Mark
-- says so. It then needs what this one leaves alone: agreements_guard(),
-- which refuses every such change, and columns that may be empty.
--
-- A read: `stable`, no lock, in no class of the lock order.

create function platform_private.agreements_to_clean(p_at timestamptz default now())
returns table (
  tenant_id uuid,
  agreement_id uuid,
  order_id uuid,
  -- When the rental was over, and 24 months later.
  over_at timestamptz,
  due_at timestamptz,
  -- Null: it would be cleaned. Else why it has to wait: 'order_not_finished',
  -- 'money_open' (owed by the customer, or theirs), 'deposit_held'.
  held_by text,
  -- The columns that would be emptied: those with something in them.
  erases text[],
  keeps text[]
)
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  with over as (
    select a.id, a.tenant_id, a.order_id, o.status, o.customer_id,
      -- The last of: signed, each rental's end, each rental's return.
      greatest(a.signed_at, r.ends_at, r.returned_at) as over_at,
      coalesce(r.waiting, false) as waiting,
      to_jsonb(a) as row
    from platform.agreements a
    join platform.orders o on o.tenant_id = a.tenant_id and o.id = a.order_id
    left join lateral (
      select max(n.ends_at) as ends_at, max(n.returned_at) as returned_at,
        bool_or(n.returned_at is null) as waiting
      from platform.rentals n
      where n.tenant_id = a.tenant_id and n.order_id = a.order_id and n.status <> 'canceled'
    ) r on true
  ), due as (
    -- In UTC, so that the caller's time zone can't move the day.
    select v.*, ((v.over_at at time zone 'UTC') + interval '24 months') at time zone 'UTC' as due_at
    from over v
  )
  select d.tenant_id, d.id, d.order_id, d.over_at, d.due_at,
    case
      when d.status not in ('archived', 'canceled') and (d.status <> 'booked' or d.waiting)
        then 'order_not_finished'
      -- No row at all: its money can't be told, so it waits.
      when m.order_id is null or m.open <> 0 or m.credit <> 0 then 'money_open'
      when m.deposit_held <> 0 or m.holds_open <> 0 then 'deposit_held'
    end,
    array(
      select c.name
      from unnest(array['content', 'answer', 'language', 'phone', 'email', 'address',
        'strokes', 'random']) with ordinality c(name, n)
      where d.row -> c.name <> 'null'::jsonb
      order by c.n),
    -- The proof that one was signed, by whom, when and how; and which text.
    array['content_hash', 'personal_hash', 'signed_at', 'way', 'name', 'nationality', 'version_id']
  from due d
  left join lateral (
    select x.*
    from platform_private.customer_order_money(d.tenant_id, d.customer_id) x
    where x.order_id = d.order_id
  ) m on true
  where d.due_at <= p_at
  order by d.due_at, d.id;
$function$;

comment on function platform_private.agreements_to_clean(timestamptz) is
  'Which signed agreements the cleaning after 24 months would empty at that moment, and of what. Only says so: nothing is erased, nothing calls it.';

revoke all on function platform_private.agreements_to_clean(timestamptz)
  from public, anon, authenticated, service_role;

do $check$
begin
  if not exists (
    select from pg_proc p
    where p.oid = 'platform_private.agreements_to_clean(timestamptz)'::regprocedure
      and p.prosecdef and p.provolatile = 's' and p.proacl is not null
      and not exists (select from aclexplode(p.proacl) a where a.grantee <> p.proowner))
  then
    raise exception 'agreements_to_clean(): not a read, or somebody may call it';
  end if;
end;
$check$;
