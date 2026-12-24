-- Rights and sign-in: who a shop's data answers, and how a person is locked.
--
--  1. lock_timeout.
--  2. What this migration expects to find.
--  3. A disabled person is on no team: the membership helpers.
--  4. Their invitations, their part in the last-owner rule, the shop's mail.
--  5. platform_private.disable_user(): the lock.
--  6. platform_private.enable_user(): the way back.
--  7. platform.tenant_members(): names for everybody, addresses for the desk.
--  8. Moto Mangos: a visitor writes nothing; a customer's contacts.
--  9. Tries: how many, counted for every server at once.
--  10. The end check.
--
-- THE LOCK ALWAYS HOLDS. disable_user() first sets disabled_at, puts the
-- profile's role back to customer and ends the sessions; then it removes the
-- memberships, each in a block of its own. A shop keeps its last owner's
-- membership (the last-owner rule), and a shop whose row somebody holds at
-- that moment keeps it too: the lock stands all the same, and the answer
-- names the shops.
--
-- A KEPT MEMBERSHIP OPENS NOTHING. Every helper that says who is on a team
-- (is_member(), has_role(), my_role(), my_tenant_ids(), read_role(),
-- job_cost_tenant_ids()) and create_team_invitation() leave a disabled
-- person out. A new reader of "my membership" does the same, or goes through
-- one of them. Each looks into platform.users once per call, and a row rule
-- asks my_tenant_ids() once per statement
-- (apps/platform/tests/db/locked-member.test.ts counts it).
--
-- Moto Mangos' shop_members has no such reader: is_shop_member() is asked
-- for every row, and a second lookup there would be paid by every list. A
-- locked person's row there always goes, the only owner's too
-- (protect_last_owner()), and the answer names the shop (market_shops) so
-- that the person can be put back by hand.
--
-- Locks (root CLAUDE.md, lock order: the platform.users line). disable_user():
-- the user's row, the profile's row, then without waiting each membership's
-- row and, by its trigger, the shop's. enable_user(): the shops' rows by id,
-- the open invitations by id, the user's row, the profile's: the order of
-- the team functions, then link_user()'s. disable_user() never waits for a
-- shop, so the two take turns at the user's row. A caller answers "try
-- again" for 55P03, 57014 and 40P01; nothing was written then.
--
-- Written once for Supabase and Neon: no auth.*, no extension, no role
-- setting. On the new stack disable_user() is made again, so the grant it had
-- is gone; supabase/neon-only/20270101003340 is that stack's part.

-- 1. lock_timeout -----------------------------------------------------------------------------
do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

-- 2. What this migration expects to find ------------------------------------------------------
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in
    select * from (values
      ('platform_private.disable_user(uuid)',
        'c40f5c05da43cdbc266e8c01a0d95e38'),
      ('platform_private.is_member(uuid)',
        '83c7fb13a2499b93745b2a3133091fe8'),
      ('platform_private.has_role(uuid,platform.platform_role[])',
        'f3eb4bf4474fa6d59142fa31e23182d9'),
      ('platform_private.my_role(uuid)',
        '1268db8e0d491581100a0bb7768ac11c'),
      ('platform_private.my_tenant_ids(platform.platform_role[])',
        '18ba8c44cf6a59ae2a9a43e512242641'),
      ('platform_private.read_role(uuid)',
        'd613192d8ebc9a26d0fa597081531648'),
      ('platform_private.job_cost_tenant_ids()',
        '2637b91e2cc3b8697a1ae89b33af432d'),
      ('platform.create_team_invitation(uuid,platform.platform_role,text,uuid)',
        'ac2a86ca23c7a00128754a9643f491c9'),
      ('platform_private.team_invitation_state(platform.team_invitations,uuid,timestamptz)',
        'b345544c871c44f3d2dce8264890d007'),
      ('platform_private.assert_can_change(platform.memberships,platform.platform_role)',
        '55dd3a1487d203ccd231f3b1acbe0644'),
      ('platform_private.memberships_keep_an_owner()',
        'db419a30091b88f5fe7f9fec9a7bb8be'),
      ('platform_private.outbox_addresses(uuid,text,uuid)',
        '2518a4005f48a4ac80c7921e65e2eef1'),
      ('public.protect_last_owner()',
        'a01b8be38621f7c3de0b3676709f089a'),
      ('platform.tenant_members(uuid)',
        '9f26726376b88b1f7da720eb29aa9d67'),
      ('platform_private.user_disabled(uuid)',
        '1fc8171d2ae7cc080c3d1e4df776c452'),
      ('platform_private.wipe_user(uuid)',
        'bfe3dc4d33c277fa62b48f0451b9c53e'),
      ('platform.accept_team_invitation(text,uuid,uuid)',
        'f3fd127a9a5f037623bfeb06c5116851')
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
create temporary table rights_before on commit drop as
select p.oid, p.proowner, p.proacl::text as acl, p.proconfig, p.prosecdef, p.provolatile
from pg_proc p
where p.oid in (
  'platform_private.is_member(uuid)'::regprocedure,
  'platform_private.has_role(uuid,platform.platform_role[])'::regprocedure,
  'platform_private.my_role(uuid)'::regprocedure,
  'platform_private.my_tenant_ids(platform.platform_role[])'::regprocedure,
  'platform_private.read_role(uuid)'::regprocedure,
  'platform_private.job_cost_tenant_ids()'::regprocedure,
  'platform.create_team_invitation(uuid,platform.platform_role,text,uuid)'::regprocedure,
  'platform_private.team_invitation_state(platform.team_invitations,uuid,timestamptz)'::regprocedure,
  'platform_private.assert_can_change(platform.memberships,platform.platform_role)'::regprocedure,
  'platform_private.memberships_keep_an_owner()'::regprocedure,
  'platform_private.outbox_addresses(uuid,text,uuid)'::regprocedure,
  'platform.tenant_members(uuid)'::regprocedure,
  'public.protect_last_owner()'::regprocedure);

-- 3. A disabled person is on no team ----------------------------------------------------------
-- Each as its latest migration left it, and the caller's own row in
-- platform.users is asked, by its key, whether it is disabled.
create or replace function platform_private.is_member(p_tenant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1 from platform.memberships
    where tenant_id = p_tenant_id and user_id = (select platform_private.app_uid())
  ) and exists (
    select 1 from platform.users u
    where u.id = (select platform_private.app_uid()) and u.disabled_at is null);
$function$;

create or replace function platform_private.has_role(p_tenant_id uuid, p_roles platform.platform_role[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1 from platform.memberships
    where tenant_id = p_tenant_id
      and user_id = (select platform_private.app_uid())
      and role = any (p_roles)
  ) and exists (
    select 1 from platform.users u
    where u.id = (select platform_private.app_uid()) and u.disabled_at is null);
$function$;

create or replace function platform_private.my_role(p_tenant_id uuid)
returns platform.platform_role
language sql
stable
security definer
set search_path = ''
as $function$
  select role from platform.memberships
  where tenant_id = p_tenant_id and user_id = (select platform_private.app_uid())
    and exists (
      select 1 from platform.users u
      where u.id = (select platform_private.app_uid()) and u.disabled_at is null);
$function$;

create or replace function platform_private.my_tenant_ids(p_roles platform.platform_role[] DEFAULT NULL::platform.platform_role[])
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $function$
  select coalesce(array_agg(tenant_id), '{}')
  from platform.memberships
  where user_id = (select platform_private.app_uid())
    and (p_roles is null or role = any (p_roles))
    and exists (
      select 1 from platform.users u
      where u.id = (select platform_private.app_uid()) and u.disabled_at is null);
$function$;

create or replace function platform_private.read_role(p_tenant_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $function$
  select case
    when platform_private.app_role() is not distinct from 'service_role' then 'service_role'
    when platform_private.app_uid() is null or p_tenant_id is null then null
    else (
      select m.role::text from platform.memberships m
      where m.tenant_id = p_tenant_id and m.user_id = platform_private.app_uid()
        and exists (
          select 1 from platform.users u
          where u.id = platform_private.app_uid() and u.disabled_at is null))
  end;
$function$;

create or replace function platform_private.job_cost_tenant_ids()
returns uuid[]
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select coalesce(array_agg(t.id), '{}')
  from platform.memberships m
  join platform.tenants t on t.id = m.tenant_id
  where m.user_id = (select platform_private.app_uid())
    and exists (
      select 1 from platform.users u
      where u.id = (select platform_private.app_uid()) and u.disabled_at is null)
    and t.track_maintenance_costs
    and (
      m.role = any (platform_private.care_roles('cost'))
      or (m.role = 'staff' and t.staff_can_see_job_costs)
    );
$function$;

-- 4. Invitations, the last owner, the shop's mail ---------------------------------------------
-- Making a link asks the caller's own membership (it needs the row): before
-- the shop's lock and again under it.
create or replace function platform.create_team_invitation(
  p_tenant_id uuid,
  p_role platform.platform_role,
  p_note text default null,
  p_replaces uuid default null
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  c_open_links constant integer := 20;
  v_me uuid := (select platform_private.app_uid());
  v_note text := nullif(btrim(p_note), '');
  v_member platform.memberships%rowtype;
  v_old platform.team_invitations%rowtype;
  v_state text;
  v_now timestamptz;
  v_zone text;
  v_day date;
  v_expires timestamptz;
  v_open integer;
  v_token text;
  v_id uuid;
begin
  -- The caller first, before any lock.
  select * into v_member
  from platform.memberships m
  where m.tenant_id = p_tenant_id and m.user_id = v_me
    and not platform_private.user_disabled(v_me);
  if v_member.role is null or v_member.role not in ('owner', 'manager') then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if not platform_private.can_give_role(v_member.role, p_role) then
    return jsonb_build_object('ok', false, 'reason', 'role_not_allowed');
  end if;
  if char_length(v_note) > 80 then
    return jsonb_build_object('ok', false, 'reason', 'note_too_long');
  end if;

  -- One team change per shop at a time; then the caller's role again.
  perform 1 from platform.tenants t where t.id = p_tenant_id for no key update;
  select * into v_member
  from platform.memberships m
  where m.tenant_id = p_tenant_id and m.user_id = v_me
    and not platform_private.user_disabled(v_me);
  if v_member.role is null or v_member.role not in ('owner', 'manager') then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if not platform_private.can_give_role(v_member.role, p_role) then
    return jsonb_build_object('ok', false, 'reason', 'role_not_allowed');
  end if;

  if p_replaces is not null then
    -- Another shop's link gets the answer of one that is not there.
    select * into v_old
    from platform.team_invitations i
    where i.tenant_id = p_tenant_id and i.id = p_replaces
    for no key update;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'replaced_not_found');
    end if;
    if not platform_private.can_give_role(v_member.role, v_old.role) then
      return jsonb_build_object('ok', false, 'reason', 'replaced_role_not_allowed');
    end if;
  end if;

  -- One reading of the clock, with every lock held.
  v_now := clock_timestamp();

  if p_replaces is not null then
    v_state := platform_private.team_invitation_state(v_old, null, v_now);
    if v_state <> 'open' then
      return jsonb_build_object('ok', false, 'reason', 'replaced_not_open', 'state', v_state);
    end if;
  end if;

  select l.timezone into v_zone
  from platform.locations l
  where l.tenant_id = p_tenant_id and l.is_default;
  if v_zone is null then
    return jsonb_build_object('ok', false, 'reason', 'no_default_location');
  end if;
  select e.last_day, e.expires_at into v_day, v_expires
  from platform_private.team_invitation_expiry(v_now, v_zone) e;

  -- Counted under the shop's row, without the one being replaced.
  select count(*) into v_open
  from platform.team_invitations i
  where i.tenant_id = p_tenant_id
    and i.accepted_at is null
    and i.withdrawn_at is null
    and i.expires_at > v_now
    and i.id is distinct from p_replaces
    and platform_private.team_invitation_state(i, null, v_now) = 'open';
  if v_open >= c_open_links then
    return jsonb_build_object('ok', false, 'reason', 'limit_reached');
  end if;

  if p_replaces is not null then
    update platform.team_invitations i
    set withdrawn_at = v_now, withdrawn_by = v_me, note = null
    where i.id = p_replaces;
    perform platform_private.audit(
      p_tenant_id, 'team_invitations', p_replaces::text, 'withdrawn', null,
      jsonb_build_object('role', v_old.role));
  end if;

  v_token := encode(extensions.gen_random_bytes(32), 'hex');
  insert into platform.team_invitations (
    tenant_id, role, note, token_hash, created_by, created_membership_id,
    created_at, last_day, expires_at)
  values (
    p_tenant_id, p_role, v_note, extensions.digest(v_token, 'sha256'), v_me, v_member.id,
    v_now, v_day, v_expires)
  returning id into v_id;
  perform platform_private.audit(
    p_tenant_id, 'team_invitations', v_id::text, 'created', null,
    jsonb_build_object('role', p_role));

  return jsonb_build_object(
    'ok', true, 'invitation_id', v_id, 'role', p_role, 'last_day', v_day,
    'expires_at', v_expires, 'token', v_token);
end;
$function$;

create or replace function platform_private.team_invitation_state(
  p_invitation platform.team_invitations,
  p_user_id uuid,
  p_now timestamp with time zone
)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_made bigint;
  v_giver platform.platform_role;
begin
  if p_invitation.accepted_at is not null then
    return 'used';
  end if;
  if p_invitation.withdrawn_at is not null then
    return 'withdrawn';
  end if;
  if (p_now < p_invitation.expires_at) is not true then
    return 'expired';
  end if;

  -- When it was made, as an audit id. "Since" below is a higher id.
  select min(a.id) into v_made
  from platform.audit_events a
  where a.tenant_id = p_invitation.tenant_id
    and a.entity = 'team_invitations'
    and a.entity_id = p_invitation.id::text
    and a.action = 'created';
  if v_made is null then
    return 'dead';
  end if;

  -- The inviter is still on the team, by that very membership, is not
  -- disabled, and may still give this role...
  select m.role into v_giver
  from platform.memberships m
  where m.tenant_id = p_invitation.tenant_id
    and m.id = p_invitation.created_membership_id
    and not platform_private.user_disabled(m.user_id);
  if not platform_private.can_give_role(v_giver, p_invitation.role) then
    return 'dead';
  end if;
  -- ...and has been able to all along: a demotion ends the link, and a
  -- promotion after it does not bring it back.
  if exists (
    select 1
    from platform.audit_events a
    where a.tenant_id = p_invitation.tenant_id
      and a.entity = 'memberships'
      and a.entity_id = p_invitation.created_membership_id::text
      and a.action = 'update'
      and a.id > v_made
      and a.after ->> 'role' is not null
      and not platform_private.can_give_role(
        (a.after ->> 'role')::platform.platform_role, p_invitation.role)
  ) then
    return 'dead';
  end if;

  -- Somebody removed from the team since can't come back by it.
  if p_user_id is not null then
    if exists (
      select 1
      from platform.audit_events a
      where a.tenant_id = p_invitation.tenant_id
        and a.entity = 'memberships'
        and a.action = 'delete'
        and a.id > v_made
        and a.before ->> 'user_id' = p_user_id::text
    ) then
      return 'dead';
    end if;
  end if;
  return 'open';
end;
$function$;

comment on function platform_private.team_invitation_state(
  platform.team_invitations, uuid, timestamp with time zone) is
  'Whether a team invitation works: open, used, withdrawn, expired or dead. A disabled inviter''s links are dead while they are disabled, whether or not their membership was kept (disable_user()); enable_user() withdraws them before the person is back.';

-- A disabled owner does not count as a shop's other owner.
create or replace function platform_private.assert_can_change(p_membership platform.memberships, p_new_role platform.platform_role)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
  caller_role platform.platform_role;
begin
  select role into caller_role
  from platform.memberships
  where tenant_id = p_membership.tenant_id and user_id = (select platform_private.app_uid())
    and not platform_private.user_disabled(user_id);

  if caller_role is null or caller_role not in ('owner', 'manager') then
    raise exception 'Only owners and managers can change the team'
      using errcode = '42501';
  end if;

  if caller_role = 'manager' and (
    p_membership.role in ('owner', 'manager')
    or p_new_role in ('owner', 'manager')
  ) then
    raise exception 'Managers can only change staff, mechanics and drivers'
      using errcode = '42501';
  end if;

  if p_membership.role = 'owner'
    and (p_new_role is null or p_new_role <> 'owner')
    and not exists (
      select 1 from platform.memberships
      where tenant_id = p_membership.tenant_id
        and role = 'owner'
        and id <> p_membership.id
        and not platform_private.user_disabled(user_id)
    )
  then
    raise exception 'A shop needs at least one owner'
      using errcode = 'P0001';
  end if;
end;
$function$;

create or replace function platform_private.memberships_keep_an_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.role <> 'owner' or (tg_op = 'UPDATE' and new.role = 'owner') then
    return case when tg_op = 'DELETE' then old else new end;
  end if;
  perform 1 from platform.tenants where id = old.tenant_id for no key update nowait;
  if found and not exists (
    select 1 from platform.memberships
    where tenant_id = old.tenant_id and role = 'owner' and id <> old.id
      and not platform_private.user_disabled(user_id)
  ) then
    raise exception 'A shop needs at least one owner' using errcode = 'P0001';
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;

-- The shop's own messages go to nobody who is disabled.
create or replace function platform_private.outbox_addresses(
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
       join platform.users u on u.id = m.user_id and u.disabled_at is null
       where m.tenant_id = p_tenant_id and m.role in ('owner', 'manager')
         and pr.email is not null)) end, '[]'::jsonb);
$function$;

-- Moto Mangos' last-owner rule holds for people who can sign in.
create or replace function public.protect_last_owner()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.role <> 'owner' or platform_private.user_disabled(old.user_id) then
    return old;
  end if;
  perform 1 from public.shops where id = old.shop_id for no key update;
  if found
    and not exists (
      select 1 from public.shop_members
      where shop_id = old.shop_id and role = 'owner' and user_id <> old.user_id
    )
  then
    raise exception 'a shop must keep at least one owner' using errcode = '23514';
  end if;
  return old;
end;
$$;

-- 5. The lock ---------------------------------------------------------------------------------
-- {ok: true, last_owner, kept, market_shops}, each a list of ids:
--   last_owner    shops that keep this person's membership because they have
--                 no other owner who can sign in;
--   kept          shops that keep it because somebody held the shop's or the
--                 membership's row: call it again and it goes;
--   market_shops  Moto Mangos shops left without an owner.
-- Called again it keeps the first disabled_at and tries the memberships again.
drop function platform_private.disable_user(uuid);

create function platform_private.disable_user(p_user_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_disabled timestamptz;
  v_member record;
  v_last_owner uuid[] := '{}';
  v_kept uuid[] := '{}';
  v_market uuid[];
begin
  select u.disabled_at into v_disabled
  from platform.users u
  where u.id = p_user_id
  for no key update;
  if not found then
    raise exception 'user_not_found' using errcode = 'P0002';
  end if;
  perform 1 from public.profiles where id = p_user_id for update;

  -- The profile's guard refuses any update of a disabled user's profile, so
  -- for one disabled before, disabled_at is cleared for that one update and
  -- put back to what it was.
  if exists (
    select 1 from public.profiles p
    where p.id = p_user_id and p.role <> 'customer'
  ) then
    if v_disabled is not null then
      update platform.users set disabled_at = null where id = p_user_id;
    end if;
    update public.profiles set role = 'customer' where id = p_user_id;
  end if;
  update platform.users
  set disabled_at = coalesce(v_disabled, now())
  where id = p_user_id and disabled_at is null;

  delete from better_auth."session" where "userId" = p_user_id;
  delete from platform.platform_admins where user_id = p_user_id;
  with gone as (
    delete from public.shop_members m where m.user_id = p_user_id
    returning m.shop_id, m.role
  )
  select coalesce(array_agg(g.shop_id order by g.shop_id), '{}') into v_market
  from gone g
  where g.role = 'owner'
    and not exists (
      select 1 from public.shop_members o
      where o.shop_id = g.shop_id and o.role = 'owner' and o.user_id <> p_user_id);

  -- From here on nothing can undo the lock.
  for v_member in
    select m.id, m.tenant_id from platform.memberships m
    where m.user_id = p_user_id
    order by m.tenant_id
  loop
    begin
      perform 1 from platform.memberships m where m.id = v_member.id for update nowait;
      delete from platform.memberships m where m.id = v_member.id;
    exception
      when raise_exception then
        v_last_owner := v_last_owner || v_member.tenant_id;
      when lock_not_available then
        v_kept := v_kept || v_member.tenant_id;
    end;
  end loop;

  return jsonb_build_object(
    'ok', true, 'last_owner', to_jsonb(v_last_owner), 'kept', to_jsonb(v_kept),
    'market_shops', to_jsonb(v_market));
end;
$function$;

comment on function platform_private.disable_user(uuid) is
  'Locks a person: disabled_at, no session, no admin right, no membership. A membership a shop must keep is named in the answer and opens nothing. The way back: enable_user().';

revoke all on function platform_private.disable_user(uuid)
  from public, anon, authenticated, service_role;

-- 6. The way back -----------------------------------------------------------------------------
-- {ok: true, withdrawn}: the ids of the invitations taken back. Every link
-- of theirs that is not settled is withdrawn first, so none works again with
-- its maker. withdrawn_by is the person's own id (the table asks for one, and
-- in the SQL editor nobody is signed in); the audit line has no actor and
-- says by: unlock. A membership that went with the lock does not come back.
-- Before it: change the password, end the sessions, wait an hour (a Supabase
-- token given before lives that long).
create function platform_private.enable_user(p_user_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_disabled timestamptz;
  v_now timestamptz;
  v_link record;
  v_withdrawn uuid[] := '{}';
begin
  perform 1 from platform.tenants t
  where t.id in (
    select i.tenant_id from platform.team_invitations i
    where i.created_by = p_user_id and i.accepted_at is null and i.withdrawn_at is null)
  order by t.id
  for no key update;
  perform 1 from platform.team_invitations i
  where i.created_by = p_user_id and i.accepted_at is null and i.withdrawn_at is null
  order by i.id
  for no key update;
  select u.disabled_at into v_disabled
  from platform.users u
  where u.id = p_user_id
  for no key update;
  if not found then
    raise exception 'user_not_found' using errcode = 'P0002';
  end if;
  if v_disabled is null then
    return jsonb_build_object('ok', true, 'withdrawn', '[]'::jsonb);
  end if;
  perform 1 from public.profiles where id = p_user_id for no key update;

  v_now := clock_timestamp();
  for v_link in
    select i.id, i.tenant_id, i.role from platform.team_invitations i
    where i.created_by = p_user_id and i.accepted_at is null and i.withdrawn_at is null
      and i.expires_at > v_now
    order by i.id
  loop
    update platform.team_invitations i
    set withdrawn_at = v_now, withdrawn_by = p_user_id, note = null
    where i.id = v_link.id;
    insert into platform.audit_events (tenant_id, entity, entity_id, action, actor, after)
    values (
      v_link.tenant_id, 'team_invitations', v_link.id::text, 'withdrawn', null,
      jsonb_build_object('role', v_link.role, 'by', 'unlock'));
    v_withdrawn := v_withdrawn || v_link.id;
  end loop;

  update platform.users set disabled_at = null where id = p_user_id;
  return jsonb_build_object('ok', true, 'withdrawn', to_jsonb(v_withdrawn));
end;
$function$;

comment on function platform_private.enable_user(uuid) is
  'Unlocks a person disable_user() locked. Withdraws every open team invitation they made first. Run by hand as the database''s owner; granted to nobody.';

revoke all on function platform_private.enable_user(uuid)
  from public, anon, authenticated, service_role;

-- 7. The team list ----------------------------------------------------------------------------
-- As 20261217000100 left it, but a mechanic or a driver gets no address:
-- email is null for them, and people with no name are ordered by the
-- membership's id, never by the address. Owners, managers and staff as before.
create or replace function platform.tenant_members(p_tenant_id uuid)
returns table (
  membership_id uuid,
  user_id uuid,
  role platform.platform_role,
  name text,
  email text,
  created_at timestamptz
)
language sql
stable
security definer
set search_path = ''
as $$
  select m.id, m.user_id, m.role, p.name,
    case when me.sees_email then coalesce(p.email, u.email) end, m.created_at
  from (
    select platform_private.my_role(p_tenant_id) in ('owner', 'manager', 'staff') as sees_email
  ) me
  join platform.memberships m on m.tenant_id = p_tenant_id
  join platform.users u on u.id = m.user_id
  left join public.profiles p on p.id = m.user_id
  where platform_private.is_member(p_tenant_id)
  order by m.role, coalesce(p.name, case when me.sees_email then u.email end), m.id;
$$;

-- 8. Moto Mangos ------------------------------------------------------------------------------
-- Every form a signed-out person can send goes through the server.
revoke insert, update, delete, truncate, references, trigger
  on all tables in schema public from anon;

-- A shop's member reads a customer's profile while the vehicle is out
-- (picked_up, overdue too), and for 14 days after the booked end of a booking
-- the shop had agreed to: lost things, a deposit to give back. Never for a
-- request, a declined, an expired or a canceled booking, or a no-show. The
-- booking's own row stays readable as before.
alter policy "Members read profiles of their shop's customers" on public.profiles
using (
  exists (
    select 1 from public.bookings b
    where b.customer_id = profiles.id
      and public.is_shop_member(b.shop_id)
      and (b.status = 'picked_up'
        or (b.status in ('confirmed_unpaid', 'paid', 'returned')
          and b.end_at > now() - interval '14 days'))
  )
);

-- 9. Tries ------------------------------------------------------------------------------------
-- One row per thing counted, in windows that begin with the first try. A key
-- is a SHA-256: no address and no email can be read here. Counting is one
-- statement on one row, so two servers can't both take the last try.
create table platform_private.tries (
  key text primary key,
  began_at timestamptz not null,
  count integer not null
);
create index tries_began_at on platform_private.tries (began_at);
comment on table platform_private.tries is
  'Tries counted by take_try(), by a hashed key. Read and written by the functions here alone; clear_old_tries() takes a row older than two days away.';
alter table platform_private.tries enable row level security;
revoke all on table platform_private.tries from public, anon, authenticated, service_role;

-- True when this try is within p_limit for the window of p_seconds. Takes the
-- key's own row, and may wait for it.
create function platform_private.take_try(p_key text, p_limit integer, p_seconds integer)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_key text := encode(sha256(convert_to(p_key, 'UTF8')), 'hex');
  v_now timestamptz := clock_timestamp();
  v_count integer;
begin
  -- The longest window is a day (Moto Mangos' reviews).
  if p_limit is null or p_limit < 1 or p_seconds is null or p_seconds not between 1 and 86400 then
    raise exception 'take_try: a limit of at least 1, within a day' using errcode = '22023';
  end if;
  insert into platform_private.tries as t (key, began_at, count)
  values (v_key, v_now, 1)
  on conflict (key) do update set
    count = case when t.began_at <= v_now - make_interval(secs => p_seconds)
      then 1 else least(t.count, p_limit) + 1 end,
    began_at = case when t.began_at <= v_now - make_interval(secs => p_seconds)
      then v_now else t.began_at end
  returning t.count into v_count;
  return v_count <= p_limit;
end;
$function$;

-- Clears up to 20 old rows that nobody is using. The last thing a transaction
-- does here: whoever holds a cleared row must not wait for another key.
create function platform_private.clear_old_tries()
returns void
language sql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  delete from platform_private.tries t
  where t.key in (
    select o.key from platform_private.tries o
    where o.began_at < clock_timestamp() - interval '2 days'
    order by o.began_at
    limit 20
    for update skip locked);
$function$;

-- One try to sign in: per address first, then per email, so a try refused for
-- its address uses up nobody's email. The caller is Better Auth's login role,
-- on the new stack (supabase/neon-only/20270101003340); on Supabase nobody
-- calls it, and Supabase Auth's own limits hold.
create function platform_private.take_sign_in_try(p_kind text, p_address text, p_email text)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  c_five_minutes constant integer := 300;
  c_quarter_hour constant integer := 900;
  v_per_address integer;
  v_per_email integer;
  v_email text := nullif(lower(btrim(p_email)), '');
  v_ok boolean;
begin
  case p_kind
    when 'password' then v_per_address := 30; v_per_email := 10;
    -- A sign-in link, or a verification mail sent again.
    when 'link' then v_per_address := 20; v_per_email := 5;
    when 'reset' then v_per_address := 20; v_per_email := 5;
    else raise exception 'take_sign_in_try: no such kind' using errcode = '22023';
  end case;
  v_ok := platform_private.take_try(
    'sign-in ' || p_kind || ' address ' || coalesce(nullif(lower(btrim(p_address)), ''), 'unknown'),
    v_per_address, c_five_minutes);
  if v_ok and v_email is not null then
    v_ok := platform_private.take_try(
      'sign-in ' || p_kind || ' email ' || v_email, v_per_email, c_quarter_hour);
  end if;
  perform platform_private.clear_old_tries();
  return v_ok;
end;
$function$;

-- One try of a public page's limit (Moto Mangos' Google reviews), for the
-- server alone, which names the key and the limit.
create function platform.take_public_try(p_key text, p_limit integer, p_seconds integer)
returns boolean
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_ok boolean;
begin
  v_ok := platform_private.take_try('public ' || p_key, p_limit, p_seconds);
  perform platform_private.clear_old_tries();
  return v_ok;
end;
$function$;
revoke all on function platform.take_public_try(text, integer, integer)
  from public, anon, authenticated, service_role;
grant execute on function platform.take_public_try(text, integer, integer) to service_role;

revoke all on function platform_private.take_try(text, integer, integer)
  from public, anon, authenticated, service_role;
revoke all on function platform_private.clear_old_tries()
  from public, anon, authenticated, service_role;
revoke all on function platform_private.take_sign_in_try(text, text, text)
  from public, anon, authenticated, service_role;

-- 10. What jobs and renewals cost: not tracked --------------------------------------------------
-- No screen has this switch. What is saved stays saved.
alter table platform.tenants alter column track_maintenance_costs set default false;
update platform.tenants set track_maintenance_costs = false where track_maintenance_costs;

-- 11. End check -------------------------------------------------------------------------------
do $check$
declare
  v_bad text;
begin
  select string_agg(p.oid::regprocedure::text, ', ') into v_bad
  from rights_before b join pg_proc p on p.oid = b.oid
  where (p.proowner, p.proacl::text, p.proconfig, p.prosecdef, p.provolatile)
    is distinct from (b.proowner, b.acl, b.proconfig, b.prosecdef, b.provolatile);
  if v_bad is not null or (select count(*) from rights_before) <> 13 then
    raise exception 'changed in more than its body: %', v_bad;
  end if;
  select string_agg(p.oid::regprocedure::text, ', ') into v_bad
  from pg_proc p
  where p.oid in (
      'platform_private.disable_user(uuid)'::regprocedure,
      'platform_private.enable_user(uuid)'::regprocedure,
      'platform_private.take_try(text,integer,integer)'::regprocedure,
      'platform_private.clear_old_tries()'::regprocedure,
      'platform_private.take_sign_in_try(text,text,text)'::regprocedure)
    and (not p.prosecdef
      or p.proconfig is distinct from array['search_path=""', 'lock_timeout=6s']
      or exists (select from aclexplode(p.proacl) a where a.grantee <> p.proowner)
      or p.proacl is null);
  if v_bad is not null then
    raise exception 'granted to somebody, or not as it should be: %', v_bad;
  end if;
  select string_agg(c.relname || ' ' || r.privilege, ', ') into v_bad
  from pg_class c,
       unnest(array['insert', 'update', 'delete', 'truncate', 'references', 'trigger']) as r(privilege)
  where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p', 'v', 'm', 'f')
    and (has_table_privilege('anon', c.oid, r.privilege)
      or (r.privilege in ('insert', 'update', 'references')
          and has_any_column_privilege('anon', c.oid, r.privilege)))
    -- An extension's own (spatial_ref_sys) are not ours to change.
    and not exists (select from pg_depend d
      where d.classid = 'pg_class'::regclass and d.objid = c.oid and d.deptype = 'e');
  if v_bad is not null then
    raise exception 'a visitor may still write in public: %', v_bad;
  end if;
  if exists (select from platform.tenants where track_maintenance_costs) then
    raise exception 'a shop still tracks costs';
  end if;
end;
$check$;
