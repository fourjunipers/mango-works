-- Team invites 1 (Before Gate A; docs/platform/SPEC.md): the database part of
-- inviting someone to a shop's team with a one-time link. The /join page, the
-- Team page's panel and every text come with later PRs; nothing calls these
-- functions yet.
--
-- The rules (Mark):
--   * No link makes an owner. Owners and managers invite; a manager invites
--     staff, mechanics and drivers only.
--   * A link works until the end of the third day after the day it was made,
--     in the time zone of the shop's default location, and once.
--   * At most 20 open links a shop.
--   * People who joined count towards the shop's user limit, open links do
--     not. There is no limit yet: its place is marked in
--     accept_team_invitation().
--
-- This migration brings:
--   platform.team_invitations     one row per link, settled and never deleted.
--   platform_private.can_give_role(giver, role)       the one role rule.
--   platform_private.team_invitation_expiry(now, zone)  the one expiry rule.
--   platform_private.team_person_label(user)          a person's name, else
--                                 their email; nothing once they are disabled.
--   platform_private.team_invitation_state(invitation, user, now)  the ONLY
--                                 place that decides whether a link works.
--   platform.create_team_invitation(tenant, role, note, replaces)
--   platform.withdraw_team_invitation(invitation)
--   platform.list_team_invitations(tenant)
--   platform.check_team_invitation(token)
--   platform.accept_team_invitation(token, invitation, user)
--   platform_private.clear_team_invitation_notes(now)  the nightly job.
--
-- THE SECRET. A link's token is 32 random bytes, given out once as 64 hex
-- characters by create_team_invitation(). Only its SHA-256 is stored. Neither
-- is ever in the audit log, an answer (the token's one time apart) or an
-- error: every value is checked before it is written, so no constraint's
-- "Failing row contains" can show one.
--
-- For the /join page and whatever else carries a token: it NEVER stands in a
-- path or a query, where servers, proxies and the browser's history keep it.
-- In a link it comes after the # (which a browser sends to nobody), and from
-- there it goes in a request's body, by POST. check_team_invitation() refuses
-- to be asked by GET.
--
-- WHO WAS REMOVED OR DEMOTED SINCE is judged by audit ids, never by times:
-- audit_events.at is when a transaction began, so a removal that waited for a
-- create carries the earlier time. The ids are in the order things happened
-- only because every team change holds the shop's row first: so whatever
-- removes a membership or changes its role goes through
-- platform.remove_member() or platform.set_member_role() (root CLAUDE.md ›
-- Lock order, team invitations). disable_user(), wipe_user() and the
-- deleted-user feeder are safe without it: their person can join nothing
-- again, and their own links die with their membership.
--
-- Locks (root CLAUDE.md › Lock order). No advisory lock. In this order: the
-- shop's row `for no key update` (what set_member_role(), remove_member()
-- and the last-owner rule take), the invitation's row `for no key update`,
-- then what the membership's insert takes (the user's row, then the
-- profile's, `for key share`: refuse_disabled_user()), then the audit. The
-- invitation's row is never asked for `for update`: a delete of a
-- platform.users row reads it `for key share` through the foreign keys. The
-- job takes invitation rows alone, `skip locked`, and waits for nothing.
-- Every function has the 6-second lock timeout; callers answer "try again"
-- for 55P03, 57014 and 40P01.
--
-- This migration's own locks: CREATE TABLE with its foreign keys takes SHARE
-- ROW EXCLUSIVE on platform.tenants and platform.users. They are taken up
-- front in the opening block under the 3-second transaction-local lock
-- timeout, so a wait fails with nothing kept (55P03) and the push can be sent
-- again. No top-level LOCK TABLE.
--
-- Written once for Supabase and Neon: no auth.*, no new extension, no role
-- setting. Who is calling is read through platform_private.app_uid() and the
-- membership helpers. The job is scheduled only where pg_cron is installed
-- already; it is never installed here.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.tenants in share row exclusive mode;
  lock table platform.users in share row exclusive mode;
end
$$;

-- 1. The table ----------------------------------------------------------------------------------
create table platform.team_invitations (
  id uuid primary key default gen_random_uuid(),
  tenant_id uuid not null constraint team_invitations_tenant_id_fkey
    references platform.tenants (id) on delete cascade,
  role platform.platform_role not null constraint team_invitations_role_check check (
    role <> 'owner'),
  note text constraint team_invitations_note_check check (
    char_length(note) between 1 and 80),
  token_hash bytea not null constraint team_invitations_token_hash_check check (
    octet_length(token_hash) = 32),
  created_by uuid not null constraint team_invitations_created_by_fkey
    references platform.users (id),
  -- The inviter's membership. Plain, with no foreign key: a key's action
  -- would write here from a removal that does not hold the shop's row.
  created_membership_id uuid not null,
  created_at timestamptz not null,
  last_day date not null,
  expires_at timestamptz not null,
  accepted_at timestamptz,
  accepted_by uuid constraint team_invitations_accepted_by_fkey references platform.users (id),
  withdrawn_at timestamptz,
  withdrawn_by uuid constraint team_invitations_withdrawn_by_fkey references platform.users (id),
  constraint team_invitations_tenant_id_id_key unique (tenant_id, id),
  constraint team_invitations_token_hash_key unique (token_hash),
  constraint team_invitations_accepted_together check (
    (accepted_at is null) = (accepted_by is null)),
  constraint team_invitations_withdrawn_together check (
    (withdrawn_at is null) = (withdrawn_by is null)),
  constraint team_invitations_settled_once check (
    accepted_at is null or withdrawn_at is null),
  -- Four days and a clock change at most.
  constraint team_invitations_expires_check check (
    expires_at > created_at and expires_at <= created_at + interval '98 hours')
);

comment on table platform.team_invitations is
  'One-time links that bring a person into a shop''s team. Written only by the team invitation functions; a row is settled (used, withdrawn or run out), never deleted. Whether a link works: platform_private.team_invitation_state(), nothing else.';
comment on column platform.team_invitations.token_hash is
  'SHA-256 of the link''s token. The token itself is stored nowhere.';
comment on column platform.team_invitations.note is
  'Who the link is for, in the inviter''s words. About a person who has no account: cleared when the link is withdrawn, and by the nightly job once it has run out or was used over 7 days ago.';
comment on column platform.team_invitations.last_day is
  'The last day the link works, in the default location''s time zone when it was made.';

-- The links that may be open, and those used lately.
create index team_invitations_unsettled on platform.team_invitations (tenant_id, expires_at)
  where accepted_at is null and withdrawn_at is null;
create index team_invitations_used on platform.team_invitations (tenant_id, accepted_at)
  where accepted_at is not null;
create index team_invitations_noted on platform.team_invitations (expires_at)
  where note is not null;
create index team_invitations_created_by on platform.team_invitations (created_by);
create index team_invitations_accepted_by
  on platform.team_invitations (accepted_by) where accepted_by is not null;
create index team_invitations_withdrawn_by
  on platform.team_invitations (withdrawn_by) where withdrawn_by is not null;

-- 2. Row security and grants --------------------------------------------------------------------
alter table platform.team_invitations enable row level security;

create policy "No signed-in user reads team invitations" on platform.team_invitations
  for select to authenticated using (false);

revoke all on table platform.team_invitations from public, anon, authenticated, service_role;
grant select on table platform.team_invitations to service_role;

-- 3. The rules ----------------------------------------------------------------------------------
-- Who may give which role by a link. Never null, and never an owner.
create function platform_private.can_give_role(
  p_giver platform.platform_role,
  p_role platform.platform_role
)
returns boolean
language sql
immutable
set search_path = ''
as $function$
  select coalesce(case p_giver
    when 'owner' then p_role in ('manager', 'staff', 'mechanic', 'driver')
    when 'manager' then p_role in ('staff', 'mechanic', 'driver')
    else false
  end, false);
$function$;

-- The end of the third day after the day p_now falls on, in p_zone: the
-- midnight that begins the day after it. Where that midnight is skipped, the
-- first instant there is; where it comes twice, the clocks going back over it
-- (America/Havana), the second one, an hour into the day.
create function platform_private.team_invitation_expiry(
  p_now timestamp with time zone,
  p_zone text,
  out last_day date,
  out expires_at timestamp with time zone
)
language sql
stable
set search_path = ''
as $function$
  select d.day, (d.day + 1)::timestamp at time zone p_zone
  from (select (p_now at time zone p_zone)::date + 3 as day) d;
$function$;

-- A disabled person has none: a wipe clears both, a disable keeps them.
create function platform_private.team_person_label(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $function$
  select coalesce(platform_private.person_name(u.id), u.email)
  from platform.users u
  where u.id = p_user_id and u.disabled_at is null;
$function$;

-- Whether a link works, at p_now, for p_user_id (null: for anyone, as the
-- list, the count and a replacement ask). The first that applies wins.
-- Volatile callers that hold the shop's row read what is committed then.
create function platform_private.team_invitation_state(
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

  -- The inviter is still on the team, by that very membership, and may
  -- still give this role...
  select m.role into v_giver
  from platform.memberships m
  where m.tenant_id = p_invitation.tenant_id
    and m.id = p_invitation.created_membership_id;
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

revoke all on function platform_private.can_give_role(
  platform.platform_role, platform.platform_role)
  from public, anon, authenticated, service_role;
revoke all on function platform_private.team_invitation_expiry(timestamp with time zone, text)
  from public, anon, authenticated, service_role;
revoke all on function platform_private.team_person_label(uuid)
  from public, anon, authenticated, service_role;
revoke all on function platform_private.team_invitation_state(
  platform.team_invitations, uuid, timestamp with time zone)
  from public, anon, authenticated, service_role;

-- 4. Make a link --------------------------------------------------------------------------------
-- {ok, invitation_id, role, last_day, expires_at, token}: the one time the
-- token is given. Or {ok: false, reason}: not_allowed, role_not_allowed,
-- note_too_long, no_default_location, limit_reached; and for p_replaces
-- replaced_not_found, replaced_role_not_allowed, replaced_not_open (with its
-- state). A refusal makes nothing and withdraws nothing.
create function platform.create_team_invitation(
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
  where m.tenant_id = p_tenant_id and m.user_id = v_me;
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
  where m.tenant_id = p_tenant_id and m.user_id = v_me;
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

revoke all on function platform.create_team_invitation(
  uuid, platform.platform_role, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.create_team_invitation(
  uuid, platform.platform_role, text, uuid) to authenticated;

-- 5. Take a link back ---------------------------------------------------------------------------
-- {ok: true} (also for one withdrawn already), or {ok: false, reason}:
-- not_found (also another shop's, or to somebody who may invite nobody),
-- role_not_allowed (a manager and a manager's link), used (with who joined).
create function platform.withdraw_team_invitation(p_invitation_id uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_me uuid := (select platform_private.app_uid());
  v_role platform.platform_role;
  v_row platform.team_invitations%rowtype;
begin
  -- Only among the shops the caller is an owner or a manager of.
  select * into v_row
  from platform.team_invitations i
  where i.id = p_invitation_id
    and i.tenant_id = any (platform_private.my_tenant_ids('{owner,manager}'));
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if not platform_private.can_give_role(
    platform_private.my_role(v_row.tenant_id), v_row.role)
  then
    return jsonb_build_object('ok', false, 'reason', 'role_not_allowed');
  end if;

  perform 1 from platform.tenants t where t.id = v_row.tenant_id for no key update;
  v_role := platform_private.my_role(v_row.tenant_id);
  if v_role is null or v_role not in ('owner', 'manager') then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if not platform_private.can_give_role(v_role, v_row.role) then
    return jsonb_build_object('ok', false, 'reason', 'role_not_allowed');
  end if;
  select * into v_row
  from platform.team_invitations i
  where i.id = p_invitation_id
  for no key update;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  if v_row.accepted_at is not null then
    return jsonb_build_object(
      'ok', false, 'reason', 'used',
      'used_by', platform_private.team_person_label(v_row.accepted_by));
  end if;
  if v_row.withdrawn_at is not null then
    return jsonb_build_object('ok', true);
  end if;
  update platform.team_invitations i
  set withdrawn_at = clock_timestamp(), withdrawn_by = v_me, note = null
  where i.id = p_invitation_id;
  perform platform_private.audit(
    v_row.tenant_id, 'team_invitations', p_invitation_id::text, 'withdrawn', null,
    jsonb_build_object('role', v_row.role));
  return jsonb_build_object('ok', true);
end;
$function$;

revoke all on function platform.withdraw_team_invitation(uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.withdraw_team_invitation(uuid) to authenticated;

-- 6. The shop's links ---------------------------------------------------------------------------
-- {ok, open: [...], used: [...]}, newest first: the links that work now, and
-- those used in the last 7 days. Or {ok: false, reason: not_allowed}. Never
-- the hash. What the reminder on removing someone reads.
create function platform.list_team_invitations(p_tenant_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_role platform.platform_role := platform_private.my_role(p_tenant_id);
  v_now timestamptz := clock_timestamp();
begin
  if v_role is null or v_role not in ('owner', 'manager') then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  return jsonb_build_object(
    'ok', true,
    'open', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', i.id, 'role', i.role, 'note', i.note, 'created_at', i.created_at,
        'created_by', platform_private.team_person_label(i.created_by),
        'last_day', i.last_day, 'expires_at', i.expires_at,
        'can_withdraw', platform_private.can_give_role(v_role, i.role))
        order by i.created_at desc, i.id)
      from platform.team_invitations i
      where i.tenant_id = p_tenant_id
        and i.accepted_at is null
        and i.withdrawn_at is null
        and i.expires_at > v_now
        and platform_private.team_invitation_state(i, null, v_now) = 'open'
    ), '[]'::jsonb),
    'used', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', i.id, 'role', i.role, 'note', i.note, 'used_at', i.accepted_at,
        'used_by', platform_private.team_person_label(i.accepted_by))
        order by i.accepted_at desc, i.id)
      from platform.team_invitations i
      where i.tenant_id = p_tenant_id
        and i.accepted_at > v_now - interval '7 days'
    ), '[]'::jsonb));
end;
$function$;

revoke all on function platform.list_team_invitations(uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.list_team_invitations(uuid) to authenticated;

-- 7. What a link is, to the person holding it ---------------------------------------------------
-- {state, user_id, you}: `you` is the caller's own name or email, so that
-- they see which account would join. The shop, the role, the last day and
-- the id only for a link that is open for them; the shop alone when they are
-- on its team already (already_member). Otherwise not_found, used, withdrawn,
-- expired, dead. The link is found by its hash in any shop: the caller is by
-- definition on no team of it yet, and the token is what lets them ask.
--
-- It writes nothing, and is volatile all the same. The Data API runs a GET in
-- a read-only transaction, whatever the function, and a POST of a stable one
-- too: only of a volatile function does "read only" mean "by GET", where the
-- token would stand in the address. That is refused (25006, which the API
-- answers with 405).
create function platform.check_team_invitation(p_token text)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_me uuid := (select platform_private.app_uid());
  v_you jsonb;
  v_row platform.team_invitations%rowtype;
  v_shop platform.tenants%rowtype;
  v_state text;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  if v_me is null then
    return jsonb_build_object('state', 'not_allowed');
  end if;
  v_you := jsonb_build_object(
    'user_id', v_me, 'you', platform_private.team_person_label(v_me));
  select * into v_row
  from platform.team_invitations i
  where i.token_hash = extensions.digest(p_token, 'sha256');
  if not found then
    return v_you || jsonb_build_object('state', 'not_found');
  end if;
  select * into v_shop from platform.tenants t where t.id = v_row.tenant_id;
  if platform_private.is_member(v_row.tenant_id) then
    return v_you || jsonb_build_object(
      'state', 'already_member', 'shop', v_shop.name, 'slug', v_shop.slug);
  end if;
  v_state := platform_private.team_invitation_state(v_row, v_me, clock_timestamp());
  if v_state <> 'open' then
    return v_you || jsonb_build_object('state', v_state);
  end if;
  return v_you || jsonb_build_object(
    'state', 'open', 'invitation_id', v_row.id, 'shop', v_shop.name,
    'role', v_row.role, 'last_day', v_row.last_day);
end;
$function$;

revoke all on function platform.check_team_invitation(text)
  from public, anon, authenticated, service_role;
grant execute on function platform.check_team_invitation(text) to authenticated;

-- 8. Join ---------------------------------------------------------------------------------------
-- p_invitation_id and p_user_id are what check_team_invitation() answered
-- and the person was shown: another account signed in since, or another link,
-- answers `changed` and joins nothing. {state}: joined or already_member
-- (with the shop and its slug), else not_allowed, not_found, changed, used,
-- withdrawn, expired, dead. A disabled person is refused by the membership's
-- own guard (42501 user_disabled) and the link stays open.
create function platform.accept_team_invitation(
  p_token text,
  p_invitation_id uuid,
  p_user_id uuid
)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_me uuid := (select platform_private.app_uid());
  v_row platform.team_invitations%rowtype;
  v_shop platform.tenants%rowtype;
  v_now timestamptz;
  v_state text;
begin
  if v_me is null then
    return jsonb_build_object('state', 'not_allowed');
  end if;
  -- By the hash, with no lock. An invitation's hash, id and shop never change.
  select * into v_row
  from platform.team_invitations i
  where i.token_hash = extensions.digest(p_token, 'sha256');
  if not found then
    return jsonb_build_object('state', 'not_found');
  end if;
  if p_user_id is distinct from v_me or p_invitation_id is distinct from v_row.id then
    return jsonb_build_object('state', 'changed');
  end if;

  -- The shop's row, then the link's, read again under it.
  select * into v_shop
  from platform.tenants t where t.id = v_row.tenant_id
  for no key update;
  if not found then
    return jsonb_build_object('state', 'not_found');
  end if;
  select * into v_row
  from platform.team_invitations i
  where i.id = p_invitation_id
  for no key update;
  if not found then
    return jsonb_build_object('state', 'not_found');
  end if;
  v_now := clock_timestamp();

  -- On the team already: nothing changes, and the link is not spent.
  if platform_private.is_member(v_row.tenant_id) then
    return jsonb_build_object(
      'state', 'already_member', 'shop', v_shop.name, 'slug', v_shop.slug);
  end if;
  v_state := platform_private.team_invitation_state(v_row, v_me, v_now);
  if v_state <> 'open' then
    return jsonb_build_object('state', v_state);
  end if;

  -- The shop's user limit, once there is one, is checked here: under the
  -- shop's row, just before the insert.
  insert into platform.memberships (tenant_id, user_id, role)
  values (v_row.tenant_id, v_me, v_row.role)
  on conflict (tenant_id, user_id) do nothing;
  if not found then
    -- Added meanwhile by something that does not hold the shop's row.
    return jsonb_build_object(
      'state', 'already_member', 'shop', v_shop.name, 'slug', v_shop.slug);
  end if;
  update platform.team_invitations i
  set accepted_at = v_now, accepted_by = v_me
  where i.id = v_row.id;
  -- After the insert: audit() asks for a member of the shop.
  perform platform_private.audit(
    v_row.tenant_id, 'team_invitations', v_row.id::text, 'accepted', null,
    jsonb_build_object('role', v_row.role));
  return jsonb_build_object(
    'state', 'joined', 'shop', v_shop.name, 'slug', v_shop.slug, 'role', v_row.role);
end;
$function$;

revoke all on function platform.accept_team_invitation(text, uuid, uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.accept_team_invitation(text, uuid, uuid) to authenticated;

-- 9. The notes' short life ----------------------------------------------------------------------
-- Clears the notes of links that ran out, were withdrawn, or were used over
-- 7 days ago, and answers how many. A row somebody holds is left for the
-- next night. Safe when it does not run: the list shows no such link.
create function platform_private.clear_team_invitation_notes(p_now timestamp with time zone)
returns integer
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_count integer;
begin
  with due as (
    select i.id
    from platform.team_invitations i
    where i.note is not null
      and (
        i.withdrawn_at is not null
        or (i.accepted_at is null and i.expires_at <= p_now)
        or i.accepted_at <= p_now - interval '7 days'
      )
    order by i.id
    for no key update skip locked
  )
  update platform.team_invitations i
  set note = null
  from due
  where i.id = due.id;
  get diagnostics v_count = row_count;
  return v_count;
end;
$function$;

revoke all on function platform_private.clear_team_invitation_notes(timestamp with time zone)
  from public, anon, authenticated, service_role;

do $$
begin
  -- Only where pg_cron is installed already: Supabase. On Neon the jobs are
  -- scheduled on live alone (neon-move-plan.md, stage 7).
  if exists (select 1 from pg_catalog.pg_extension e where e.extname = 'pg_cron') then
    perform cron.schedule(
      'platform-clear-invitation-notes', '23 3 * * *',
      'select platform_private.clear_team_invitation_notes(clock_timestamp())');
  else
    raise notice 'pg_cron is not installed: platform-clear-invitation-notes is not scheduled (safe when it does not run)';
  end if;
end;
$$;

-- 10. End check ---------------------------------------------------------------------------------
do $check$
declare
  v record;
  v_oid oid := 'platform.team_invitations'::regclass;
begin
  if not (select c.relrowsecurity from pg_class c where c.oid = v_oid)
    or (select count(*) from pg_policy p where p.polrelid = v_oid) <> 1
  then
    raise exception 'team_invitations: row security off, or not exactly one policy';
  end if;
  if (
    select array_agg(a.grantee::regrole::text || ' ' || a.privilege_type
      order by a.grantee::regrole::text, a.privilege_type)
    from pg_class c, aclexplode(c.relacl) a
    where c.oid = v_oid and a.grantee <> c.relowner
  ) is distinct from array['service_role SELECT']
  then
    raise exception 'team_invitations: grants are not SELECT for service_role alone';
  end if;

  for v in
    select * from (values
      ('platform_private.can_give_role(platform.platform_role,platform.platform_role)',
        array['search_path=""'], false, 'i', array[]::text[]),
      ('platform_private.team_invitation_expiry(timestamp with time zone,text)',
        array['search_path=""'], false, 's', array[]::text[]),
      ('platform_private.team_person_label(uuid)',
        array['search_path=""'], true, 's', array[]::text[]),
      ('platform_private.team_invitation_state(platform.team_invitations,uuid,timestamp with time zone)',
        array['search_path=""'], true, 's', array[]::text[]),
      ('platform_private.clear_team_invitation_notes(timestamp with time zone)',
        array['lock_timeout=6s', 'search_path=""'], true, 'v', array[]::text[]),
      ('platform.create_team_invitation(uuid,platform.platform_role,text,uuid)',
        array['lock_timeout=6s', 'search_path=""'], true, 'v', array['authenticated']),
      ('platform.withdraw_team_invitation(uuid)',
        array['lock_timeout=6s', 'search_path=""'], true, 'v', array['authenticated']),
      ('platform.list_team_invitations(uuid)',
        array['lock_timeout=6s', 'search_path=""'], true, 's', array['authenticated']),
      ('platform.check_team_invitation(text)',
        array['lock_timeout=6s', 'search_path=""'], true, 'v', array['authenticated']),
      ('platform.accept_team_invitation(text,uuid,uuid)',
        array['lock_timeout=6s', 'search_path=""'], true, 'v', array['authenticated'])
    ) as t(name, config, definer, volatility, grantees)
  loop
    if to_regprocedure(v.name) is null or not exists (
      select from pg_proc p
      where p.oid = to_regprocedure(v.name)
        and p.prosecdef = v.definer
        and p.provolatile::text = v.volatility
        and (select array_agg(c order by c) from unnest(p.proconfig) c) = v.config
        and p.proacl is not null
        and coalesce((
          select array_agg(distinct a.grantee::regrole::text order by a.grantee::regrole::text)
          from aclexplode(p.proacl) a
          where a.grantee <> p.proowner), array[]::text[]) = v.grantees
    ) then
      raise exception '%: missing, not pinned, or executable by someone it should not be',
        v.name;
    end if;
  end loop;
end
$check$;
