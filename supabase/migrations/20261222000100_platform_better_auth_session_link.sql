-- The Neon move, step 4.3: the link runs in the session insert's own
-- transaction (docs/platform/neon-move-plan.md §8b.9 row 4.3; D3; Fable's
-- N2 on PR 178; Mark, 11 Dec 2026). Written once for both stacks: on
-- Supabase the trigger exists but nothing inserts a Better Auth session
-- until the cutover.
--
-- What this does:
--   1. platform_private.link_session(): a trigger function. For the session
--      being inserted it reads the user's email and name from
--      better_auth."user" (refused if there is none) and calls
--      platform_private.link_user(user, email, name) (a name that is empty
--      or only spaces passed as null: an email-link sign-up's is ''), the link of step 4.2:
--      our users row and the profile, the email carried, a disabled user
--      refused (42501 user_disabled). Any error propagates, so the insert
--      fails and no session row is left.
--   2. A before insert trigger on better_auth."session", for each row.
--   3. platform_private.user_disabled(id): true when the user's
--      platform.users row is disabled. The session-create hook calls it
--      (read-only) so a disabled user gets a clean 403; the trigger stays
--      the real guard.
--
-- Why a trigger, not the hook (step 4.3's first design). disable_user()
-- deletes a user's Better Auth sessions under the user's row lock, and
-- link_user() refuses a disabled user. That closes the door only if the link
-- and the session insert are one transaction on one connection: otherwise a
-- disable that commits after the link and before the insert leaves a live
-- session until it expires (days, not the cookie cache's 5 minutes).
-- Better Auth 1.7.28 inserts most sessions outside any transaction
-- (createSession, better-auth/dist/db/internal-adapter.mjs:317: password
-- sign-in, the email link) and hands no transaction to a hook (the adapter
-- in @better-auth/core/dist/context/transaction.mjs wraps Kysely's and
-- exposes no way to run our own SQL). A trigger runs in the insert's
-- transaction whatever Better Auth does, for every way a session is made.
-- At sign-up it also sees the new user's uncommitted row (the same
-- transaction).
--
-- No deadlock:
--   * with disable_user(): both take the user's platform.users row first
--     (`for no key update`). If the disable holds it, the insert's link waits,
--     then reads disabled_at and is refused. If the insert holds it, the
--     disable waits until the insert commits; its delete of the user's
--     sessions then sees the new row (read committed: a new snapshot per
--     statement) and removes it. The disable's delete never waits on an
--     uncommitted insert: an uncommitted row is invisible to it, and the
--     insert's transaction already holds the row lock the disable needed
--     first.
--   * with wipe_user(): it takes the user's platform.users row, then the
--     profile's, ..., then deletes better_auth."user" (which needs that row
--     exclusively). The before-insert trigger takes the platform.users row
--     (in link_user) before anything of Better Auth's user: the insert's
--     foreign-key check (`for key share` on better_auth."user") comes after
--     the before-row trigger, and link_session() takes that same key share
--     itself only after link_user. So both take platform.users first, and
--     the second waits for the first to commit: a wipe first refuses the
--     insert (the user is disabled, and gone); an insert first is wiped with
--     the user (its session goes by cascade).
--   * with an order function or anything else: none of them takes a
--     platform.users row or a better_auth row.
--
-- One known crossing: a change of password with revokeOtherSessions: true.
-- Better Auth 1.7.28 runs it in one transaction (api/routes/update-user.mjs,
-- runWithTransaction at line 173): it deletes the user's sessions, updates
-- the account, then inserts a new session, whose trigger takes the user's
-- platform.users row in link_user. So it takes Better Auth's rows first and
-- platform.users second, the reverse of disable_user() and wipe_user(),
-- which take platform.users first and then delete the user's sessions (and
-- for the wipe, the Better Auth user, whose delete cascades to its account
-- and sessions). A disable or wipe that lands between the password change's
-- delete and its insert deadlocks with it, and Postgres ends that with 40P01
-- on one side. Either way no session is left for a disabled or wiped user:
-- if the password change loses, it rolls back and the disable or wipe
-- removes every session; if the disable or wipe loses, nothing of it is
-- kept and it can be sent again (its callers answer "try again" for 40P01).
--
-- Locks: no existing table is altered or written. CREATE TRIGGER takes a
-- SHARE ROW EXCLUSIVE lock on better_auth."session", taken first, up front
-- (in a do block, the house pattern), under the 3-second transaction-local
-- lock_timeout set before anything else, so a wait fails with nothing
-- kept (55P03) and the push can be sent again. The function bodies name
-- platform.users, public.profiles and better_auth."user"; CREATE FUNCTION
-- takes no lock on them.
--
-- Lock order (root CLAUDE.md, the `platform.users` line): a session insert
-- takes the user's platform.users row `for no key update`, then the
-- profile's (both inside link_user), then the Better Auth user's row
-- `for key share`. No advisory lock, no unit, product, listing, coupon or
-- order row. link_session() has the 6-second lock timeout.
--
-- Who is calling is read nowhere here (no app_uid(), no app_role()):
-- the trigger fires for Better Auth's login role or the owner, never through
-- the API. No existing function is re-created. EXECUTE on both new
-- functions is revoked from PUBLIC and the API roles by name; no grant is
-- needed for the trigger (a trigger fires without EXECUTE on its function).
-- user_disabled() is granted to better_auth_login in the Neon-only step
-- 20261222000200 (the role does not exist on Supabase).

-- The lock, before anything else, in a do block: the Supabase CLI does not
-- run a migration file as one transaction, so a top-level LOCK TABLE is
-- refused there (25P01) and a top-level SET LOCAL does nothing.
do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table better_auth."session" in share row exclusive mode;
end
$$;

-- 1. The trigger function ---------------------------------------------------------------------------

create function platform_private.link_session()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_email text;
  v_name text;
begin
  select u.email, u.name into v_email, v_name
  from better_auth."user" u
  where u.id = new."userId";
  if not found then
    raise exception 'user_not_found' using errcode = 'P0002',
      detail = 'A Better Auth session names no Better Auth user.';
  end if;

  -- An email-link sign-up makes a Better Auth user named '' (its name is
  -- required); the profile gets no name, as Supabase leaves it.
  perform platform_private.link_user(new."userId", v_email, nullif(pg_catalog.btrim(v_name), ''));

  -- The key share the insert's foreign key takes next anyway, taken here
  -- after the platform.users row, so the order is written down (and a user
  -- deleted meanwhile is refused here, by name).
  perform 1 from better_auth."user" u where u.id = new."userId" for key share;
  if not found then
    raise exception 'user_not_found' using errcode = 'P0002',
      detail = 'The Better Auth user was deleted before its session.';
  end if;

  return new;
end;
$function$;

comment on function platform_private.link_session() is
  'Before insert on better_auth.session: the link (link_user) in the insert''s own transaction '
  '(Neon step 4.3, D3). A disabled user gets no session row.';

revoke all on function platform_private.link_session()
  from public, anon, authenticated, service_role;

-- 2. The trigger ------------------------------------------------------------------------------------

create trigger session_link
  before insert on better_auth."session"
  for each row
  execute function platform_private.link_session();

-- 3. The hook's read-only check ---------------------------------------------------------------------
--
-- False for an id that is not in platform.users: a brand-new sign-up has no
-- row of ours yet (the trigger's link_user makes it, in the same
-- transaction as the session), and must not be refused for that.
create function platform_private.user_disabled(p_user_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select coalesce(
    (select u.disabled_at is not null from platform.users u where u.id = p_user_id),
    false);
$function$;

comment on function platform_private.user_disabled(uuid) is
  'True when the user''s platform.users row is disabled; false for no row (a new sign-up). '
  'The session-create hook''s read-only check (Neon step 4.3); the trigger is the guard.';

revoke all on function platform_private.user_disabled(uuid)
  from public, anon, authenticated, service_role;

-- 4. End check --------------------------------------------------------------------------------------

do $check$
declare
  v_bad text;
begin
  if (select count(*) from pg_trigger t
      where t.tgrelid = 'better_auth."session"'::regclass and not t.tgisinternal) <> 1
    or not exists (select from pg_trigger t
      where t.tgrelid = 'better_auth."session"'::regclass
        and t.tgname = 'session_link'
        and t.tgfoid = 'platform_private.link_session()'::regprocedure
        and (t.tgtype & 2) <> 0   -- before
        and (t.tgtype & 4) <> 0   -- insert
        and (t.tgtype & 1) <> 0)  -- for each row
  then
    raise exception 'better_auth.session must carry exactly the trigger session_link';
  end if;

  select string_agg(p.proname, ', ') into v_bad
  from pg_proc p
  where p.oid in ('platform_private.link_session()'::regprocedure,
                  'platform_private.user_disabled(uuid)'::regprocedure)
    and (coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
      or has_function_privilege('anon', p.oid, 'execute')
      or has_function_privilege('authenticated', p.oid, 'execute')
      or has_function_privilege('service_role', p.oid, 'execute')
      or not p.prosecdef
      or p.proconfig is null
      or not ('search_path=""' = any (p.proconfig)));
  if v_bad is not null then
    raise exception 'executable by PUBLIC or an API role, or not pinned: %', v_bad;
  end if;
end
$check$;
