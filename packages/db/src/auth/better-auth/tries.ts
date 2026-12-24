/**
 * The limits on sign-in tries, per address and per email, counted in the
 * database (platform_private.take_sign_in_try(), 20270101003320), so every
 * server counts the same tries. Better Auth's own limiter stays: it counts in
 * one server's memory, over seconds.
 *
 * This works from the day of the move to the new stack: on Supabase the
 * browser asks Supabase Auth itself, whose own limits hold there.
 *
 * Over a limit the answer is 429 `too_many_tries`, the same for an account
 * that exists and one that doesn't. When the count can't be asked, the try is
 * refused (503): the sign-in needs the same database anyway.
 */
import { APIError } from "better-auth/api";
import { clientAddressKey } from "@mango/core/client-address";
import type { Pool } from "pg";

/** The routes that are a try, and which count each adds to. */
const KIND: Record<string, "password" | "link" | "reset"> = {
  "/sign-in/email": "password",
  "/sign-in/magic-link": "link",
  "/send-verification-email": "link",
  "/request-password-reset": "reset",
};

export async function takeTry(
  pool: Pool,
  ctx: { path: string; body?: unknown; headers?: Headers },
): Promise<void> {
  const kind = KIND[ctx.path];
  if (!kind) return;
  const email = (ctx.body as { email?: unknown } | undefined)?.email;
  let taken: boolean;
  try {
    const { rows } = await pool.query<{ taken: boolean }>(
      "select platform_private.take_sign_in_try($1, $2, $3) as taken",
      [
        kind,
        clientAddressKey(ctx.headers ?? new Headers()),
        typeof email === "string" ? email : null,
      ],
    );
    taken = rows[0]?.taken === true;
  } catch {
    throw new APIError("SERVICE_UNAVAILABLE", { code: "try_count_failed" });
  }
  if (!taken)
    throw new APIError("TOO_MANY_REQUESTS", {
      code: "too_many_tries",
      message: "Too many tries. Please wait.",
    });
}
