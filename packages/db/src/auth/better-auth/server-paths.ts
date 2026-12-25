/**
 * The helper's server functions with the switch on (server.ts loads this
 * only then). Each uses the request's headers and cookies, as the Supabase
 * paths do; none is ever the service role.
 */
import { APIError } from "better-auth/api";
import { cookies, headers } from "next/headers";
import { checkedSession, type CheckedSession } from "../checked";
import { errorCode, signOutNotConfirmed, type OwnCookies } from "../sign-out";
import type { SignInOutcome, SignOutResult, SignedInUser } from "../types";
import { registeredBrand } from "./brand-registry";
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

/** Better Auth's own error, as against a wrong setting or any other failure. */
export const isApiError = (error: unknown) => error instanceof APIError;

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

/**
 * When this request's session began, in ms, read from the database, or null
 * when it is not `userId`'s or says no time. A renewal leaves createdAt as
 * it is; every sign-in makes a new session.
 */
export async function sessionBegan(userId: string): Promise<number | null> {
  const found = await betterAuthInstance().api.getSession({
    headers: await headers(),
    query: { disableCookieCache: true, disableRefresh: true },
    returnHeaders: true,
  });
  if (found.response?.user?.id !== userId) return null;
  const at = new Date(found.response.session?.createdAt ?? NaN).getTime();
  return Number.isNaN(at) ? null : at;
}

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

/**
 * Better Auth's sign-out answers success even when it could not delete the
 * session (better-auth 1.7.28, dist/api/routes/sign-out.mjs), so its word is
 * not enough: the session is read back with the cookies the request came
 * with, from the database and never the cookie cache. Gone: ok. Still there,
 * or the read fails: not confirmed. The read-back renews nothing and its
 * cookies are not passed on.
 */
export async function signOut(): Promise<SignOutResult> {
  let code: string | null;
  try {
    const auth = betterAuthInstance();
    const asked = new Headers(await headers());
    const result = await auth.api.signOut({
      headers: asked,
      returnHeaders: true,
    });
    await setCookies(result.headers);
    const left = await auth.api.getSession({
      headers: asked,
      query: { disableCookieCache: true, disableRefresh: true },
    });
    if (!left) return { ok: true };
    code = "session_still_there";
  } catch (error) {
    code = errorCode(error);
  }
  return signOutNotConfirmed(code, ownCookies());
}

/**
 * This app's Better Auth session cookies: its prefix, with or without
 * __Secure- (an https site), split ones (.0, .1, …) too, and the attributes
 * the library sets them with. Null when no brand is registered.
 */
function ownCookies(): OwnCookies | null {
  const prefix = registeredBrand()?.cookiePrefix;
  if (!prefix) return null;
  const secure = (name: string) => name.startsWith("__Secure-");
  return {
    isOwn: (name) => {
      const plain = secure(name) ? name.slice("__Secure-".length) : name;
      return (
        plain.startsWith(`${prefix}.`) &&
        /^(session_token|dont_remember|(session_data|account_data)(\.\d+)?)$/.test(
          plain.slice(prefix.length + 1),
        )
      );
    },
    options: (name) => ({
      path: "/",
      sameSite: "lax",
      httpOnly: true,
      secure: secure(name),
    }),
  };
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
