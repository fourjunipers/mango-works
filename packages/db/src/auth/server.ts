import "server-only";
import { randomBytes } from "node:crypto";
import { headers } from "next/headers";
import type { EmailOtpType, User } from "@supabase/supabase-js";
import { supabaseUrl } from "../env";
import { createClient } from "../server";
import { checkedSession, type CheckedSession } from "./checked";
import { secureCookie } from "./secure-cookie";
import { errorCode, signOutNotConfirmed, type OwnCookies } from "./sign-out";
import { onBetterAuth } from "./switch";
import type { SignInOutcome, SignOutResult, SignedInUser } from "./types";

/**
 * Sign-in on the server (Server Components, Server Functions and Route
 * Handlers): who is signed in, finishing a provider or email-link sign-in,
 * and signing out. Uses the request's cookies; never the service role.
 *
 * The switch (./switch.ts) chooses the provider. Off (the default), every
 * function below is today's Supabase call, unchanged. On, each hands over
 * to ./better-auth/server-paths.ts, loaded only then.
 */
const betterAuth = () => import("./better-auth/server-paths");

export type {
  SessionUser,
  SignInOutcome,
  SignOutResult,
  SignedInUser,
} from "./types";
export type { CheckedSession } from "./checked";

/**
 * The signed-in user, from the session's access token, or null. getClaims()
 * checks the token's signature against the project's published signing keys
 * (cached), so with asymmetric keys (staging and live) this needs no call to
 * Supabase Auth. With a shared-secret key (some local set-ups) it falls back
 * to asking Auth. RLS checks the same token on every query either way.
 *
 * The user comes back as a checked session (frozen, marked by this package):
 * the one thing the signer's user functions accept (@mango/db/signer).
 */
export async function getSessionUser(): Promise<CheckedSession | null> {
  if (onBetterAuth()) return (await betterAuth()).getSessionUser();
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (!claims?.sub) return null;
  return checkedSession({
    id: claims.sub,
    email: typeof claims.email === "string" ? claims.email : null,
  });
}

/**
 * The signed-in user, asked of the sign-in provider itself, never a cached
 * or self-checked copy: for sensitive actions (a password or email change,
 * linking a provider, anything that changes who has access;
 * neon-move-plan.md §8b.5). Better Auth: the session read from the database,
 * skipping the cookie cache for this one call (getSession with
 * query.disableCookieCache, the way its own sensitive routes do). Supabase:
 * getUser(), which asks Supabase Auth.
 */
export async function getFreshSessionUser(): Promise<CheckedSession | null> {
  if (onBetterAuth()) return (await betterAuth()).getFreshSessionUser();
  return (await askSupabase()).user;
}

/** getUser()'s answer: the user, or none with the error that says why. */
async function askSupabase(): Promise<{
  user: CheckedSession | null;
  error: unknown;
}> {
  const supabase = await createClient();
  const { data, error } = await supabase.auth.getUser();
  if (error || !data?.user?.id) return { user: null, error };
  return {
    user: checkedSession({
      id: data.user.id,
      email: typeof data.user.email === "string" ? data.user.email : null,
    }),
    error: null,
  };
}

/**
 * Supabase Auth could not be reached, answered 5xx or 429 (too many
 * requests), or answered something that can't be read: that says nothing
 * about the session. supabase-js names the first, and the usual 5xx ones,
 * AuthRetryableFetchError, and the last AuthUnknownError.
 */
function isUnavailable(error: unknown): boolean {
  const e = error as { name?: unknown; status?: unknown } | null;
  return (
    e?.name === "AuthRetryableFetchError" ||
    e?.name === "AuthUnknownError" ||
    (typeof e?.status === "number" && (e.status >= 500 || e.status === 429))
  );
}

/** Thrown by requireFreshSession() when there is no fresh session. */
export class FreshSessionRequired extends Error {
  constructor() {
    super("A fresh session is required");
    this.name = "FreshSessionRequired";
  }
}

/** Thrown by requireFreshSession() when the sign-in provider can't be asked. */
export class SignInUnavailable extends Error {
  constructor() {
    super("The sign-in provider is unavailable");
    this.name = "SignInUnavailable";
  }
}

/**
 * A fresh session, or refuse: throws FreshSessionRequired when there is
 * none, SignInUnavailable when the provider can't say: Supabase Auth is down
 * or limiting requests, or Better Auth answers an APIError (its failed
 * database read arrives as one). Anything else is thrown as it is: a wrong
 * setting must not look like a short outage.
 */
export async function requireFreshSession(): Promise<CheckedSession> {
  if (onBetterAuth()) {
    let user: CheckedSession | null;
    try {
      user = await getFreshSessionUser();
    } catch (error) {
      if ((await betterAuth()).isApiError(error)) throw new SignInUnavailable();
      throw error;
    }
    if (!user) throw new FreshSessionRequired();
    return user;
  }
  const { user, error } = await askSupabase();
  if (user) return user;
  throw isUnavailable(error)
    ? new SignInUnavailable()
    : new FreshSessionRequired();
}

/** Thrown by requireRecentSignIn() when the sign-in is older than asked. */
export class RecentSignInRequired extends Error {
  constructor() {
    super("A recent sign-in is required");
    this.name = "RecentSignInRequired";
  }
}

/**
 * A fresh session whose sign-in is at most `minutes` old, or refuse: what
 * requireFreshSession() throws, and RecentSignInRequired when the person
 * signed in longer ago or no time can be read. The time is when the person
 * signed in, never when the session or its token was renewed. Better Auth:
 * the session's createdAt, read from the database. Supabase: the sign-in's
 * time in the checked token (`amr`).
 */
export async function requireRecentSignIn(minutes: number): Promise<CheckedSession> {
  const user = await requireFreshSession();
  const at = onBetterAuth()
    ? await (await betterAuth()).sessionBegan(user.id)
    : await supabaseSignInTime(user.id);
  const age = at === null ? NaN : Date.now() - at;
  // A little ahead is two clocks; more is no time to go by.
  if (age >= -CLOCKS_APART && age <= minutes * 60_000) return user;
  throw new RecentSignInRequired();
}

const CLOCKS_APART = 60_000;

/**
 * When this session's user last signed in, in ms, from the token's list of
 * sign-ins (`amr`: a method and its time in seconds each), or null. A
 * renewal is no sign-in.
 */
async function supabaseSignInTime(userId: string): Promise<number | null> {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (claims?.sub !== userId || !Array.isArray(claims.amr)) return null;
  const times = (claims.amr as unknown[]).flatMap((entry) => {
    const { method, timestamp } = (entry ?? {}) as { method?: unknown; timestamp?: unknown };
    return typeof method === "string" &&
      method !== "token_refresh" &&
      typeof timestamp === "number" &&
      Number.isFinite(timestamp)
      ? [timestamp * 1000]
      : [];
  });
  return times.length > 0 ? Math.max(...times) : null;
}

/** Google, LINE and Apple come back to /auth/callback with a PKCE `code`. */
export async function completeProviderSignIn(
  params: URLSearchParams,
): Promise<SignInOutcome> {
  if (onBetterAuth()) return (await betterAuth()).completeProviderSignIn(params);
  const code = params.get("code");
  if (!code) return failed;
  const supabase = await createClient();
  const { data, error } = await supabase.auth.exchangeCodeForSession(code);
  return outcome(error, data?.user);
}

/**
 * The one-time-code types an email link may carry: a sign-in link, under
 * either name Supabase gives it. Every other type (recovery, invite,
 * email_change, signup, the phone ones) is refused before Supabase is asked:
 * neither app offers those flows, so a link naming one was not made here.
 */
const LINK_TYPES = ["email", "magiclink"] as const satisfies EmailOtpType[];

function emailLinkType(value: string | null) {
  return LINK_TYPES.find((type) => type === value) ?? null;
}

/**
 * Email sign-in links land on /auth/confirm in one of two shapes:
 * - `token_hash` + `type`, from a custom email template. Verified on the
 *   server, so it works in any browser.
 * - `code`, from Supabase's default template. A PKCE code, so it only works
 *   in the browser that asked for it. Supabase confirms the address on its
 *   own side then, before this runs.
 *
 * The link that confirms an address for the first time also ends whatever
 * password the account had: the person who reads the mail is the owner, and
 * sets a password of their own later. Better Auth does the same in its own
 * hook (instance.ts).
 */
export async function completeEmailLink(
  params: URLSearchParams,
): Promise<SignInOutcome> {
  if (onBetterAuth()) return (await betterAuth()).completeEmailLink(params);
  const tokenHash = params.get("token_hash");
  const type = emailLinkType(params.get("type"));
  const code = params.get("code");

  if (tokenHash && type) {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.verifyOtp({
      type,
      token_hash: tokenHash,
    });
    return emailLinkOutcome(supabase, error, data?.user);
  }
  if (code) {
    const supabase = await createClient();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    return emailLinkOutcome(supabase, error, data?.user);
  }
  return failed;
}

type Supabase = Awaited<ReturnType<typeof createClient>>;

async function emailLinkOutcome(
  supabase: Supabase,
  error: unknown,
  user: Partial<User> | null | undefined,
): Promise<SignInOutcome> {
  if (error || !user?.id || !firstConfirmation(user)) return outcome(error, user);
  if (await endPassword(supabase)) return outcome(null, user);
  // Not without it: the person asks for a new link.
  await signOut({ thisDeviceOnly: true });
  return failed;
}

const SAME_MOMENT = 10_000;

/**
 * Was the address confirmed by this very sign-in: Supabase's two times, both
 * by its clock, at most 10 seconds apart. A time that can't be read counts as
 * a first confirmation.
 */
function firstConfirmation(user: Partial<User>): boolean {
  const apart = Math.abs(
    Date.parse(user.last_sign_in_at ?? "") -
      Date.parse(user.email_confirmed_at ?? ""),
  );
  return !(apart > SAME_MOMENT);
}

/** Sets a random password of 48 characters in the session just made; tried twice. */
async function endPassword(supabase: Supabase): Promise<boolean> {
  // The first four: one of each kind of character a project may ask for.
  const password = `aA1-${randomBytes(33).toString("base64url")}`;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const { error } = await supabase.auth.updateUser({ password });
      if (!error) return true;
    } catch {
      // Out of reach: once more, then no.
    }
  }
  return false;
}

/**
 * Supabase's codes for a session that had already ended. Matched by code,
 * never by message; any other code, an unknown one included, means the
 * session may still be alive. Two answers never get here, because
 * supabase-js itself takes them as ended: session_not_found, and a 401, 403
 * or 404 from its sign-out address.
 */
const ENDED = new Set(["session_expired", "refresh_token_not_found"]);

/**
 * Ends the session and clears its cookies. `ok` is true only when the
 * session is known to be over; when it isn't, this app's own session cookies
 * are cleared all the same, and the caller tells the person. A provider's
 * failure never throws.
 *
 * `thisDeviceOnly` leaves the person's sessions on other devices alone.
 * Supabase otherwise ends them all; Better Auth ends only this one anyway.
 */
export async function signOut({
  thisDeviceOnly = false,
}: { thisDeviceOnly?: boolean } = {}): Promise<SignOutResult> {
  if (onBetterAuth()) return (await betterAuth()).signOut();
  let code: string | null;
  try {
    const supabase = await createClient();
    const { error } = await (thisDeviceOnly
      ? supabase.auth.signOut({ scope: "local" })
      : supabase.auth.signOut());
    code = errorCode(error);
    if (!error || (code && ENDED.has(code))) return { ok: true };
  } catch (error) {
    code = errorCode(error);
  }
  return signOutNotConfirmed(code, await supabaseCookies());
}

/**
 * This project's session cookie as @supabase/ssr names it (sb-<first label
 * of the project's host>-auth-token, split into .0, .1, … when long) and
 * sets it. Null when the project's address isn't set.
 */
async function supabaseCookies(): Promise<OwnCookies | null> {
  let name: string;
  try {
    name = `sb-${new URL(supabaseUrl()).hostname.split(".")[0]}-auth-token`;
  } catch {
    return null;
  }
  const secure = secureCookie({ headers: await headers() });
  return {
    isOwn: (cookie) =>
      cookie === name ||
      (cookie.startsWith(`${name}.`) &&
        /^\d+$/.test(cookie.slice(name.length + 1))),
    options: () => ({ path: "/", sameSite: "lax", httpOnly: false, ...secure }),
  };
}

const failed: SignInOutcome = { ok: false, user: null };

function outcome(
  error: unknown,
  user: Partial<User> | null | undefined,
): SignInOutcome {
  if (error) return failed;
  return { ok: true, user: user?.id ? signedInUser(user) : null };
}

function signedInUser(user: Partial<User>): SignedInUser {
  return {
    id: user.id!,
    email: typeof user.email === "string" ? user.email : null,
    emailVerified: !!user.email_confirmed_at,
  };
}

/**
 * Moto Mangos' admin role for one user, with Better Auth (step 4.4): `listed`
 * is the app's ADMIN_EMAILS decision; platform_private.sync_admin_role()
 * grants admin only when it is true and Better Auth's user row is verified,
 * and otherwise takes admin away. requireAdmin() calls it to remove the role
 * from a delisted admin. With the switch off it is refused: Supabase keeps
 * the service client's path (apps/marketplace/lib/auth/sync-role.ts).
 */
export async function syncAdminRole(userId: string, listed: boolean): Promise<void> {
  if (!onBetterAuth())
    throw new Error("syncAdminRole is for Better Auth only (the sign-in switch is off)");
  return (await betterAuth()).syncAdminRole(userId, listed);
}
