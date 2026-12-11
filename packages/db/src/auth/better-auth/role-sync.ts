/**
 * Moto Mangos' admin role at sign-in on the new stack (neon-move-plan.md
 * §8b.9 row 4.4; C4 item 4, L5). On Supabase, syncRoleAfterSignIn() ran in
 * /auth/callback and /auth/confirm through the service client; with Better
 * Auth it runs here, in the instance's session-create after-hook, for every
 * session however it was made (a route skipped, a direct call to Better
 * Auth's own route).
 *
 * Better Auth 1.7.28 runs a create.after hook once the session insert has
 * committed (queueAfterTransactionHook: at once when there is no
 * transaction, after the commit when there is one; @better-auth/core
 * context/transaction.mjs), so the profile that the insert's trigger
 * (link_session()) made is there for another connection to read. A
 * rolled-back sign-in queues nothing.
 *
 * The app decides "listed" (ADMIN_EMAILS, isAdminEmail(), the one place the
 * rule lives); platform_private.sync_admin_role(id, listed) decides with
 * Better Auth's own verified flag: admin only when listed and verified,
 * otherwise not admin (vendor_staff in a shop, else customer); it writes only
 * on a change and leaves a disabled user alone.
 *
 * The hook never fails a sign-in. A failure is logged with the error's code
 * only (never the email or the message, which may hold it):
 *   - a grant that did not happen: the admin signs in without admin until
 *     the next sign-in (L5: skipping may only lose a grant);
 *   - a removal that did not happen: the profile keeps role admin, and
 *     requireAdmin() still answers 404 on every admin request, because it
 *     reads ADMIN_EMAILS itself and does not trust the role alone; nothing
 *     else on the new stack trusts it (public.is_admin() is read only by
 *     Storage policies, which the new stack does not have).
 */
import type { Pool } from "pg";

type Queryable = Pick<Pool, "query">;

/** The app's rule: is this email listed as an admin? */
export type IsListed = (email: string | null) => boolean;

const codeOf = (error: unknown): string => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && /^[A-Za-z0-9_]{1,40}$/.test(code) ? code : "unknown";
};

/** sync_admin_role(id, listed), as better_auth_login. Throws what the database throws. */
export async function syncAdminRoleNow(
  pool: Queryable,
  userId: string,
  listed: boolean,
): Promise<void> {
  await pool.query("select platform_private.sync_admin_role($1, $2)", [userId, listed]);
}

/** The session-create after-hook (databaseHooks.session.create.after). */
export function adminRoleSyncHook(pool: Queryable, isListed: IsListed) {
  return async (session: { userId: string }): Promise<void> => {
    try {
      const { rows } = await pool.query<{ email: string | null }>(
        'select u.email from better_auth."user" u where u.id = $1',
        [session.userId],
      );
      const listed = isListed(rows[0]?.email ?? null) === true;
      await syncAdminRoleNow(pool, session.userId, listed);
    } catch (error) {
      console.error(`sign-in: admin role sync failed (${codeOf(error)})`);
    }
  };
}
