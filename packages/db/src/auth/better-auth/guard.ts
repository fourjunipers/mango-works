/**
 * The session-create before-hook: a read-only check that refuses a disabled
 * user with a clean 403 (APIError FORBIDDEN, code user_disabled).
 *
 * It is not the guard. The link (D3) and the refusal that counts run in the
 * session insert's own transaction, in the before-insert trigger on
 * better_auth.session (platform_private.link_session(), migration
 * 20261222000100): Better Auth 1.7.28 inserts most sessions outside any
 * transaction and hands no transaction to a hook, so a link made here could
 * not stop a disable that lands between the hook and the insert (Fable's N2
 * on PR 178). Without this check a disabled user would still get no session
 * (the trigger raises 42501), but Better Auth would answer 500.
 *
 * platform_private.user_disabled(id) is false for an id with no row of ours
 * (a brand-new sign-up: the trigger's link makes the row), so the hook needs
 * no read of the user through Better Auth's adapter.
 */
import { APIError } from "better-auth/api";
import type { Pool } from "pg";

export const userDisabledError = () =>
  new APIError("FORBIDDEN", {
    code: "user_disabled",
    message: "This account is disabled.",
  });

export function sessionGuard(
  pool: Pool,
  options: { afterCheck?: () => Promise<void> } = {},
) {
  return async (session: { userId: string }) => {
    let disabled: boolean;
    try {
      const { rows } = await pool.query<{ disabled: boolean }>(
        "select platform_private.user_disabled($1) as disabled",
        [session.userId],
      );
      disabled = rows[0]?.disabled === true;
    } catch {
      throw new APIError("INTERNAL_SERVER_ERROR", { code: "session_check_failed" });
    }
    if (disabled) throw userDisabledError();
    await options.afterCheck?.();
  };
}
