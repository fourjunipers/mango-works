-- Moto Mangos (rights and sign-in, part 2 of 3): a record of every admin action,
-- and how long the texts of its tables may be.
--
-- An admin's action on Moto Mangos leaves two rows in public.admin_actions:
-- "started" before anything changes, then "done" or "failed", which names the
-- first (of_id). A "started" row without a second one: nobody knows how it
-- ended. The app writes them (apps/marketplace/lib/admin-record.ts) with the
-- service role; nobody changes or deletes a row, the table's owner included.
--
-- Locks: a new table, whose key to platform.users takes that table in share
-- row exclusive mode for a moment. The lengths take each of their seven tables
-- alone (access exclusive) while it is read through. The 3-second lock timeout
-- makes a wait fail with nothing kept (55P03); it can be run again.
set lock_timeout = '3s';

create table public.admin_actions (
  id bigint generated always as identity primary key,
  at timestamptz not null default clock_timestamp(),
  -- Who: the row in platform.users stays when a person is locked or wiped.
  actor_id uuid not null references platform.users (id) on delete restrict,
  action text not null check (length(action) between 1 and 60),
  state text not null check (state in ('started', 'done', 'failed')),
  -- The "started" row that this one ends.
  of_id bigint unique references public.admin_actions (id) on delete restrict,
  -- What it was about ("shop", "station", …), and its id where there is one.
  subject text not null check (length(subject) between 1 and 60),
  subject_id text check (length(subject_id) <= 100),
  -- The new values, never a customer's data.
  detail text check (length(detail) <= 4000),
  check ((state = 'started') = (of_id is null))
);
create index admin_actions_actor on public.admin_actions (actor_id);
create index admin_actions_started on public.admin_actions (id desc) where state = 'started';

comment on table public.admin_actions is
  'What an admin did on Moto Mangos: a "started" row before the change, a "done" or "failed" one after it. Added to and read with the service role; never changed.';

alter table public.admin_actions enable row level security;
revoke all on public.admin_actions from public, anon, authenticated, service_role;
grant select, insert on public.admin_actions to service_role;

create function public.admin_actions_keep()
returns trigger
language plpgsql
set search_path = ''
as $function$
begin
  raise exception 'admin_actions_are_kept' using errcode = '42501';
end;
$function$;
revoke all on function public.admin_actions_keep()
  from public, anon, authenticated, service_role;

create trigger admin_actions_keep_rows
before update or delete on public.admin_actions
for each row execute function public.admin_actions_keep();
create trigger admin_actions_keep_all
before truncate on public.admin_actions
for each statement execute function public.admin_actions_keep();

-- How long a text may be -----------------------------------------------------------------------
-- In characters, far over what the screens take. It counts first and stops
-- with the names of the columns, and nothing of what they hold.
do $sizes$
declare
  v_limits constant jsonb := '[
    ["shops", "name", 120], ["shops", "about", 4000], ["shops", "maps_url", 500],
    ["shops", "nearest_station", 200], ["shops", "review_notes", 4000],
    ["profiles", "name", 500], ["profiles", "email", 320], ["profiles", "whatsapp", 40],
    ["profiles", "line_user_id", 100],
    ["shop_contacts", "whatsapp", 100], ["shop_contacts", "line_id", 100],
    ["shop_closures", "note", 1000], ["reviews", "text", 4000],
    ["bookings", "cancel_reason", 1000], ["bookings", "delivery_address", 1000],
    ["bike_catalog", "review_notes", 4000]]';
  v_limit jsonb;
  v_rows bigint;
  v_long text[] := '{}';
begin
  for v_limit in select * from jsonb_array_elements(v_limits) loop
    execute format('select count(*) from public.%I where length(%I) > %s',
      v_limit ->> 0, v_limit ->> 1, v_limit ->> 2) into v_rows;
    if v_rows > 0 then
      v_long := v_long || format('%s.%s: %s', v_limit ->> 0, v_limit ->> 1, v_rows);
    end if;
  end loop;
  if v_long <> '{}' then
    raise exception 'too long already (column: rows): %', array_to_string(v_long, ', ');
  end if;
  for v_limit in select * from jsonb_array_elements(v_limits) loop
    execute format('alter table public.%I add constraint %I check (length(%I) <= %s)',
      v_limit ->> 0, format('%s_%s_length', v_limit ->> 0, v_limit ->> 1),
      v_limit ->> 1, v_limit ->> 2);
  end loop;
end;
$sizes$;

-- End check -----------------------------------------------------------------------------------
do $check$
begin
  if exists (
    select from pg_class c, aclexplode(c.relacl) a
    where c.oid = 'public.admin_actions'::regclass
      and a.grantee <> c.relowner
      and not (a.grantee = 'service_role'::regrole and a.privilege_type in ('SELECT', 'INSERT')))
  then
    raise exception 'admin_actions: somebody holds a right they should not';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.admin_actions'::regclass) then
    raise exception 'admin_actions: row security is off';
  end if;
end;
$check$;

reset lock_timeout;
