/**
 * The helper's server functions with the switch on (server.ts loads this
 * only then). Each uses the request's headers and cookies, as the Supabase
 * paths do; none is ever the service role.
 */
import { APIError } from "better-auth/api";
import { cookies, headers } from "next/headers";
import { checkedSession, type CheckedSession } from "../checked";
import type { SignInOutcome, SignedInUser } from "../types";
import { applySetCookies } from "./cookies";
import { isPlaceholderEmail } from "./placeholder";
import { betterAuthInstance, signInPools } from "./registry";
import { syncAdminRoleNow } from "./role-sync";

type BaUser = { id: string; email: string; emailVerified: boolean };

/**
 * A placeholder address (a LINE user with no email, step 4.5) ends in
 * `.invalid`: the helper's user has none, as link_user stores null.
 */
const emailOf = (email: string | null | undefined) =>
  !email || isPlaceholderEmail(email) ? null : email;

async function setCookies(response: Headers | null | undefined) {
  const jar = await cookies();
  applySetCookies(response, (name, value, options) =>
    jar.set(name, value, options),
  );
}

/**
 * The one thrown error that means "signed out". better-auth 1.7.28 (pinned
 * exactly in @mango/db's package.json), dist/api/routes/session.mjs:200-210:
 * on the daily refresh (updateAge) getSession reads the session row
 * (findSession), then updates it; a row deleted in between (a sign-out
 * elsewhere, disable_user(), wipe_user()) makes the update find nothing, and
 * it throws UNAUTHORIZED FAILED_TO_GET_SESSION instead of answering null.
 * Matched by status and code, never by message. Every other error, another
 * UNAUTHORIZED code or a failed database read (INTERNAL_SERVER_ERROR
 * FAILED_TO_GET_SESSION) included, is thrown on: a caller must never mistake
 * an outage for "signed out". Check this again when better-auth moves.
 */
function isDeletedDuringRefresh(error: unknown): boolean {
  return (
    error instanceof APIError &&
    error.status === "UNAUTHORIZED" &&
    (error.body as { code?: unknown } | undefined)?.code === "FAILED_TO_GET_SESSION"
  );
}

async function readSession(fresh: boolean): Promise<CheckedSession | null> {
  const auth = betterAuthInstance();
  let result;
  try {
    result = await auth.api.getSession({
      headers: await headers(),
      query: fresh ? { disableCookieCache: true } : {},
      returnHeaders: true,
    });
  } catch (error) {
    if (isDeletedDuringRefresh(error)) return null;
    throw error;
  }
  await setCookies(result.headers);
  const user = result.response?.user;
  if (!user?.id) return null;
  return checkedSession({ id: user.id, email: emailOf(user.email) });
}

/** The session from the cookie cache (5 minutes), or the database once it has run out. */
export const getSessionUser = () => readSession(false);

/** The session read from the database, whatever the cache says. */
export const getFreshSessionUser = () => readSession(true);

const failed: SignInOutcome = { ok: false, user: null };

function signedIn(user: BaUser): SignInOutcome {
  const result: SignedInUser = {
    id: user.id,
    email: emailOf(user.email),
    emailVerified: user.emailVerified,
  };
  return { ok: true, user: result };
}

/**
 * Better Auth has finished the provider's exchange on its own route and set
 * the cookie before sending the browser to /auth/callback; this only reads
 * the session it made, fresh. An `error` in the query is a refusal.
 */
export async function completeProviderSignIn(
  params: URLSearchParams,
): Promise<SignInOutcome> {
  if (params.get("error")) return failed;
  const auth = betterAuthInstance();
  const result = await auth.api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true },
    returnHeaders: true,
  });
  await setCookies(result.headers);
  const user = result.response?.user;
  return user?.id ? signedIn(user) : failed;
}

/** An email sign-in link: /auth/confirm?token=… (instance.ts, emailLinkAddress). */
export async function completeEmailLink(
  params: URLSearchParams,
): Promise<SignInOutcome> {
  const token = params.get("token");
  if (!token) return failed;
  const auth = betterAuthInstance();
  try {
    const result = await auth.api.magicLinkVerify({
      query: { token },
      headers: await headers(),
      returnHeaders: true,
    });
    await setCookies(result.headers);
    const user = (result.response as { user?: BaUser } | null)?.user;
    return user?.id ? signedIn(user) : failed;
  } catch {
    return failed;
  }
}

export async function signOut(): Promise<void> {
  const auth = betterAuthInstance();
  try {
    const result = await auth.api.signOut({
      headers: await headers(),
      returnHeaders: true,
    });
    await setCookies(result.headers);
  } catch {
    // No session to end.
  }
}

/**
 * Moto Mangos' admin role for one user (step 4.4): requireAdmin()'s removal
 * of a delisted admin, through platform_private.sync_admin_role() as
 * better_auth_login (the service client has no Neon side until stage 5).
 * Throws what the database throws; the caller decides.
 */
export async function syncAdminRole(userId: string, listed: boolean): Promise<void> {
  betterAuthInstance();
  const pools = signInPools();
  if (!pools) throw new Error("Better Auth's pools are not open");
  await syncAdminRoleNow(pools.checkPool, userId, listed);
}
