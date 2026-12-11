-- Neon step 4.4 (docs/platform/neon-move-plan.md §8b.9 row 4.4; C4 item 4,
-- L5; Mark, 12 Dec 2026): Moto Mangos' admin role at sign-in, with Better
-- Auth. Both stacks.
--
-- platform_private.sync_admin_role(p_user_id, p_listed) is what
-- syncRoleAfterSignIn() did through the service client on Supabase, for the
-- new stack: Moto Mangos' Better Auth instance calls it from its
-- session-create after-hook, which Better Auth runs once the session insert
-- has committed (so the profile made by link_session() is there), as
-- better_auth_login (granted in the Neon-only step 20261223000200; on
-- Supabase nobody but the owner may call it). requireAdmin() calls it too,
-- with the switch on, to take the role from a delisted admin.
--
-- The decision "is this email in ADMIN_EMAILS" is the app's (isAdminEmail(),
-- in JavaScript, the one place the listing rule lives) and comes in as
-- p_listed. The function:
--   - grants admin only when p_listed is true and Better Auth's own
--     better_auth."user" row for the id has "emailVerified" true (never a
--     flag from the caller);
--   - takes admin away when p_listed is false or the row is unverified (or
--     missing): vendor_staff when the user is in a shop (public.shop_members),
--     customer when not, as removeAdminRole() does;
--   - writes only when the role changes;
--   - leaves a disabled user alone and writes nothing (the guard
--     refuse_disabled_user() would refuse the update anyway).
-- A failure never fails a sign-in: the hook logs the error's code and goes
-- on (losing a grant is acceptable, L5; a delisted admin who keeps the role
-- is refused by requireAdmin(), which reads ADMIN_EMAILS on every request).
--
-- Locks: our users row, Better Auth's user and shop_members are read with no
-- lock; the one profile row is taken `for no key update` (so the role is
-- read and changed under it), then updated only when the role changes. One
-- row, so no order to keep: link_user(), disable_user() and wipe_user() take
-- the users row and then this profile's, and a holder of the profile's row
-- here waits for nothing else. lock-takers.test.ts has its line. Root
-- CLAUDE.md's lock order is unchanged.
--
-- No table is locked by this file (it makes a function only); the 3-second
-- lock timeout covers the catalog rows.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

create function platform_private.sync_admin_role(p_user_id uuid, p_listed boolean)
returns void
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_verified boolean;
  v_role public.user_role;
  v_new public.user_role;
begin
  if p_user_id is null or p_listed is null then
    raise exception 'null_argument' using errcode = '22004',
      detail = 'sync_admin_role needs a user id and a listed flag (not null).';
  end if;

  -- A disabled user: nothing to do, and nothing written.
  if exists (select from platform.users u
             where u.id = p_user_id and u.disabled_at is not null) then
    return;
  end if;

  -- Better Auth's own word on the address; no row is unverified.
  select u."emailVerified" into v_verified
  from better_auth."user" u
  where u.id = p_user_id;
  v_verified := coalesce(v_verified, false);

  select p.role into v_role
  from public.profiles p
  where p.id = p_user_id
  for no key update;
  if not found then
    raise exception 'profile_not_found' using errcode = 'P0002',
      detail = 'sync_admin_role found no profile for the user.';
  end if;

  if p_listed and v_verified then
    v_new := 'admin';
  elsif v_role = 'admin' then
    v_new := case
      when exists (select from public.shop_members m where m.user_id = p_user_id)
        then 'vendor_staff'::public.user_role
      else 'customer'::public.user_role
    end;
  else
    return;
  end if;

  if v_new is distinct from v_role then
    update public.profiles set role = v_new where id = p_user_id;
  end if;
end;
$function$;

comment on function platform_private.sync_admin_role(uuid, boolean) is
  'Moto Mangos'' admin role at sign-in on the new stack (Neon step 4.4): admin only when listed '
  '(the app''s ADMIN_EMAILS decision) and Better Auth''s user row is verified; otherwise '
  'not admin (vendor_staff in a shop, else customer). Writes only on a change; skips a disabled user.';

revoke all on function platform_private.sync_admin_role(uuid, boolean)
  from public, anon, authenticated, service_role;

-- End check: nobody but the owner may execute it here (the Neon-only step
-- grants better_auth_login next); it runs as its owner with the search path
-- and the lock timeout pinned.
do $check$
begin
  if exists (
    select from pg_proc p, aclexplode(p.proacl) a
    where p.oid = 'platform_private.sync_admin_role(uuid, boolean)'::regprocedure
      and a.grantee <> p.proowner
  ) or exists (
    select from pg_proc p
    where p.oid = 'platform_private.sync_admin_role(uuid, boolean)'::regprocedure
      and (p.proacl is null
        or not p.prosecdef
        or p.proconfig is null
        or not ('search_path=""' = any (p.proconfig))
        or not ('lock_timeout=6s' = any (p.proconfig)))
  ) then
    raise exception 'sync_admin_role: executable by someone other than its owner, or not pinned';
  end if;
end
$check$;
