/**
 * The session-create before-hook (D3): the link to our users row, and the
 * refusal of a disabled user, before Better Auth inserts a session.
 *
 * This is the hook-only design of row 4.3 as first written: the hook reads
 * the new user through Better Auth's own adapter (T6) and calls
 * platform_private.link_user() on a connection of its own.
 */
import { APIError } from "better-auth/api";
import type { Pool } from "pg";

type HookContext = {
  context: {
    internalAdapter: {
      findUserById(id: string): Promise<{
        id: string;
        email: string;
        name: string;
      } | null>;
    };
  };
} | null;

export const userDisabled = () =>
  new APIError("FORBIDDEN", {
    code: "user_disabled",
    message: "This account is disabled.",
  });

export function sessionGuard(
  pool: Pool,
  options: { afterCheck?: () => Promise<void> } = {},
) {
  return async (session: { userId: string }, ctx: HookContext) => {
    if (!ctx)
      throw new APIError("INTERNAL_SERVER_ERROR", { code: "link_failed" });
    const user = await ctx.context.internalAdapter.findUserById(
      session.userId,
    );
    if (!user) throw new APIError("FORBIDDEN", { code: "link_failed" });
    try {
      await pool.query("select platform_private.link_user($1, $2, $3)", [
        user.id,
        user.email,
        user.name,
      ]);
    } catch (error) {
      if ((error as { code?: string }).code === "42501") throw userDisabled();
      throw new APIError("INTERNAL_SERVER_ERROR", { code: "link_failed" });
    }
    await options.afterCheck?.();
  };
}
