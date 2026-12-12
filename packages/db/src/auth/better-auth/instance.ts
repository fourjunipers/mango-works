/**
 * The Better Auth instance's configuration (neon-move-plan.md §8b.9 row
 * 4.3). One function builds an instance from an app's brand (brand.ts) and
 * the server's dependencies; every app's instance has the same rules, and
 * differs only in its brand (C4 item 2: its own cookies, emails and
 * addresses). Moto Mangos has its own instance from the same function (step
 * 4.4), with one addition, the admin role sync (role-sync.ts).
 *
 * What it decides, and why:
 *   - Better Auth's tables, as the migration made them: schemaOptions()
 *     (packages/db/better-auth/schema-options.mts; uuid ids, the user's id is
 *     ours and the token's sub). It reaches them by a direct pooled
 *     connection as better_auth_login, whose search path is better_auth;
 *     never through the Data API.
 *   - No JWT plugin and no token route (K2): Better Auth never holds the
 *     signing key. The Data API's tokens come from our signer, fed by the
 *     helper's getSessionUser().
 *   - Email and password, with requireEmailVerification: an email sign-up
 *     gets no session until the address is verified. Passwords copied from
 *     Supabase (bcrypt) still check (password.ts).
 *   - The email link (the magic-link plugin), its token stored hashed. The
 *     link lands on the app's /auth/confirm, which the helper finishes
 *     (completeEmailLink), as on Supabase. A link may sign up a new
 *     address, as Supabase's signInWithOtp does today (the address is
 *     proven by following the link).
 *   - A change of email takes effect only when the new address is verified:
 *     changeEmail is on, updateEmailWithoutVerification is not, and a
 *     user update that changes the email without marking it verified is
 *     refused (the before-hook below), whatever route made it. Our users
 *     row and the profile get the new address from the link at the next
 *     session insert.
 *   - No password reset and no deleteUser: neither is offered (disable and
 *     wipe are ours, platform_private.disable_user and wipe_user).
 *   - The link to our users row and the profile (D3) runs in the session
 *     insert's own transaction: the before-insert trigger on
 *     better_auth.session (migration 20261222000100), not here. The
 *     session-create before-hook (guard.ts) is a read-only check that
 *     gives a disabled user a clean 403; the trigger is the guard.
 *   - Moto Mangos only (the brand's adminRoleSync, step 4.4): the
 *     session-create after-hook sets the admin role through
 *     platform_private.sync_admin_role() once the session has committed, and
 *     never fails the sign-in (role-sync.ts).
 *   - The cookie cache, 5 minutes (K6). The helper's fresh-session
 *     functions skip it for one call (query.disableCookieCache, the way
 *     Better Auth's own sensitive routes do).
 *   - Google and LINE (step 4.5, providers.ts), each offered when the app's
 *     site has its secrets. Their callbacks are Better Auth's, under the
 *     app's /auth/api.
 *   - The joining rule (step 4.5): a provider sign-in whose email matches an
 *     existing user is joined to that user only when the provider says the
 *     email is verified (no provider is trusted by name; LINE never says
 *     so, providers.ts) AND the existing user's own email is verified
 *     (Fable's note A: requireLocalEmailVerified; 1.7.28's default is true
 *     already, set here so an upgrade can't change it), and only for the
 *     same address. A refused join is a refused sign-in
 *     (?error=account_not_linked on the app's /auth/callback); it never
 *     makes a second user, as the email is unique. Nothing of the
 *     provider's profile is copied onto the user it joins.
 *   - Placeholder addresses (step 4.5, Fable's note B; placeholder.ts): an
 *     address under .invalid is refused (400 placeholder_email) at email
 *     sign-up, the email link, password reset, a change of email and a
 *     resend of the verification email; and every mail goes through
 *     refusePlaceholderRecipients (mail.ts), so none is ever sent to one.
 *     Only a LINE sign-in with no email makes one.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { magicLink } from "better-auth/plugins/magic-link";
import type { Pool } from "pg";
import { schemaOptions } from "../../../better-auth/schema-options.mts";
import { SIGN_IN_BASE_PATH } from "../switch";
import { checkBrand, type SignInBrand } from "./brand";
import { sessionGuard } from "./guard";
import { refusePlaceholderRecipients, type MailTransport, type SignInMail } from "./mail";
import { passwordOptions } from "./password";
import { isPlaceholderEmail } from "./placeholder";
import { socialProviders, type ProviderSecrets } from "./providers";
import { adminRoleSyncHook } from "./role-sync";

/** The cookie cache's age, in seconds (K6). */
export const COOKIE_CACHE_SECONDS = 300;

export type InstanceDeps = {
  /** Better Auth's own pool (better_auth_login). */
  pool: Pool;
  /** A second small pool (also better_auth_login) for the hook's read-only check. */
  checkPool: Pool;
  /** Signs the session cookies: one per app. */
  secret: string;
  mail: MailTransport;
  /** Google's and LINE's secrets (providers.ts); a provider with none is not offered. */
  providers?: ProviderSecrets;
  /** Tests only: runs at the end of the session-create before-hook. */
  afterSessionCheck?: () => Promise<void>;
};

export function createInstance(brandIn: SignInBrand, deps: InstanceDeps) {
  const brand = checkBrand(brandIn);
  const schema = schemaOptions();

  const transport = refusePlaceholderRecipients(deps.mail);
  const send = async (to: string, mail: SignInMail, url: string) =>
    transport.send({ ...mail, from: brand.from, to }, url);

  return betterAuth({
    ...schema,
    appName: brand.appName,
    baseURL: brand.baseURL,
    basePath: SIGN_IN_BASE_PATH,
    secret: deps.secret,
    trustedOrigins: [brand.baseURL],
    database: deps.pool,
    emailAndPassword: {
      ...schema.emailAndPassword,
      requireEmailVerification: true,
      password: passwordOptions,
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: false,
      async sendVerificationEmail({ user, url }, request) {
        // A LINE user's placeholder: Better Auth asks to verify a new
        // OAuth user's address; there is nobody to send to.
        if (isPlaceholderEmail(user.email)) return;
        const mail = await brand.emails.verifyAddress({
          url,
          email: user.email,
          request,
        });
        await send(user.email, mail, url);
      },
    },
    user: {
      changeEmail: { enabled: true },
    },
    socialProviders: socialProviders(deps.providers ?? {}),
    account: {
      accountLinking: {
        enabled: true,
        trustedProviders: [],
        requireLocalEmailVerified: true,
        allowDifferentEmails: false,
        updateUserInfoOnLink: false,
      },
    },
    hooks: {
      before: beforeRoutes(brand.baseURL, deps.secret),
    },
    session: {
      cookieCache: { enabled: true, maxAge: COOKIE_CACHE_SECONDS },
    },
    advanced: {
      ...schema.advanced,
      cookiePrefix: brand.cookiePrefix,
    },
    databaseHooks: {
      session: {
        create: {
          before: sessionGuard(deps.checkPool, {
            afterCheck: deps.afterSessionCheck,
          }),
          // Moto Mangos only (the brand's adminRoleSync): the admin role,
          // once the session and its link have committed (role-sync.ts).
          ...(brand.adminRoleSync && {
            after: adminRoleSyncHook(deps.checkPool, brand.adminRoleSync.isListed),
          }),
        },
      },
      user: {
        update: {
          // An email changes only with the new address verified. Anything
          // else that would change it is refused, and a placeholder is
          // never written.
          //
          // The change-of-email link (/verify-email with a token of
          // requestType change-email-verification, mailed to the new
          // address) proves the new address, but Better Auth 1.7.28 writes
          // it with the user's OLD emailVerified (email-verification.mjs):
          // false for a user whose address was never verified, such as a
          // LINE user's placeholder. That one update is marked verified here,
          // after checking the token again ourselves (step 4.5: so a LINE
          // user can set a real email).
          async before(data, ctx) {
            if (typeof data.email !== "string") return;
            if (isPlaceholderEmail(data.email))
              throw new APIError("BAD_REQUEST", {
                code: "placeholder_email",
                message: "This address cannot be used.",
              });
            if (data.emailVerified === true) return;
            if (provenByChangeLink(ctx, deps.secret, data.email))
              return { data: { ...data, emailVerified: true } };
            throw new APIError("BAD_REQUEST", {
              code: "email_not_verified",
              message: "A new email takes effect only once it is verified.",
            });
          },
        },
      },
    },
    plugins: [
      magicLink({
        storeToken: "hashed",
        async sendMagicLink({ email, url }, ctx) {
          const link = emailLinkAddress(brand.baseURL, url);
          const mail = await brand.emails.signInLink({
            url: link,
            email,
            request: ctx?.request,
          });
          await send(email, mail, link);
        },
      }),
    ],
  });
}

export type BetterAuthInstance = ReturnType<typeof createInstance>;

/**
 * True when this update is Better Auth's /verify-email following a
 * change-of-email link for exactly `email`: the token, checked again here
 * (HS256 with the instance's secret, as Better Auth signs it, and not
 * expired), has requestType change-email-verification and updateTo the new
 * address. Such a link was mailed to that address, so following it proves
 * it.
 */
function provenByChangeLink(
  ctx: { path?: string; query?: unknown } | null | undefined,
  secret: string,
  email: string,
): boolean {
  if (ctx?.path !== "/verify-email") return false;
  const claims = verifiedLinkClaims((ctx.query as { token?: unknown } | undefined)?.token, secret);
  return (
    claims !== null &&
    claims.requestType === "change-email-verification" &&
    typeof claims.updateTo === "string" &&
    claims.updateTo.toLowerCase() === email.toLowerCase()
  );
}

type LinkClaims = { email?: unknown; requestType?: unknown; updateTo?: unknown; userId?: unknown };

/**
 * A /verify-email token's claims, once checked as Better Auth signs it
 * (HS256 with the instance's secret) and not expired; null otherwise.
 */
function verifiedLinkClaims(token: unknown, secret: string): LinkClaims | null {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]+$/.test(p))) return null;
  try {
    const header = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")) as {
      alg?: unknown;
    };
    if (header.alg !== "HS256") return null;
    const expected = createHmac("sha256", secret).update(`${parts[0]}.${parts[1]}`).digest();
    const given = Buffer.from(parts[2], "base64url");
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    const claims = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8")) as LinkClaims & {
      exp?: unknown;
    };
    if (typeof claims.exp !== "number" || claims.exp <= Date.now() / 1000) return null;
    return claims;
  } catch {
    return null;
  }
}

/** Where a refused /verify-email link sends the browser (rules 1 and 2, and a token that does not check). */
export const EMAIL_CHANGE_REFUSED_PATH = "/login?error=email-change";

type HookCtx = Parameters<Parameters<typeof createAuthMiddleware>[0]>[0];

/**
 * The signed-in user's id, read from the session cookie and the database
 * (never the cookie cache), or null. Sets no cookie: a refusal must leave
 * the browser exactly as it was.
 */
async function sessionUserId(ctx: HookCtx): Promise<string | null> {
  try {
    const token = await ctx.getSignedCookie(
      ctx.context.authCookies.sessionToken.name,
      ctx.context.secret,
    );
    if (!token) return null;
    const found = await ctx.context.internalAdapter.findSession(token);
    if (!found || new Date(found.session.expiresAt).getTime() <= Date.now()) return null;
    return found.user.id;
  } catch {
    return null;
  }
}

/**
 * Rules 1 and 2 (Mark, 12 Dec 2026), for /verify-email:
 *
 * - Rule 1 (Fable's 4.5 note B): a link that changes an address (its token
 *   names updateTo, whatever its requestType) is accepted only in a
 *   signed-in session of the user who asked for the change (the token's
 *   userId). Better Auth 1.7.28 refused another user's session but accepted
 *   none: the owner of the new address, following the mail signed out,
 *   would have made the requester's account that verified address.
 * - Rule 2: a verification link for a user with no password account (made
 *   by LINE or Google) is accepted only in that user's own signed-in
 *   session. Otherwise the owner of an address that a LINE or Google account
 *   claimed could verify it for that account, and a later verified Google
 *   sign-in with the address would join it. A user with a password proved
 *   the address at sign-up the usual way: unchanged.
 *
 * Refused means before Better Auth's route runs: nothing changes, no cookie
 * is set, and the browser goes to the app's login page, which says the link
 * may have run out or been changed, or works only on the device signed in
 * to that account, and to ask for a new one.
 *
 * A token this check can't verify is refused the same way, never handed on
 * (Fable's review of 93aeb59, Mark's fix, 12 Dec 2026): missing, not one
 * string (token=a&token=b gives a list), not three strict base64url parts,
 * not HS256, a bad signature, expired, or claims that don't parse. Better
 * Auth verifies with jose, which decodes through atob and so accepts a "="
 * after the signature or whitespace inside it: a link altered that way
 * failed this check and was handed on, and Better Auth accepted it, so
 * rules 1 and 2 could be stepped round. A token that checks but names no
 * user (or no email) is still left to Better Auth, which refuses it.
 */
function verifyLinkNeedsOwnSession(baseURL: string, secret: string) {
  return async (ctx: HookCtx) => {
    if (ctx.path !== "/verify-email") return;
    const claims = verifiedLinkClaims((ctx.query as { token?: unknown } | undefined)?.token, secret);
    if (!claims) return refuse(ctx, baseURL);
    let needed: string;
    if (claims.updateTo !== undefined) {
      if (typeof claims.userId !== "string") return refuse(ctx, baseURL);
      needed = claims.userId;
    } else {
      if (typeof claims.email !== "string") return;
      const found = await ctx.context.internalAdapter.findUserByEmail(claims.email, {
        includeAccounts: true,
      });
      if (!found) return;
      if (found.accounts.some((a) => a.providerId === "credential")) return;
      needed = found.user.id;
    }
    // Always read from the database (§8b.5): the cookie cache is skipped.
    if ((await sessionUserId(ctx)) === needed) return;
    return refuse(ctx, baseURL);
  };
}

function refuse(ctx: HookCtx, baseURL: string): never {
  throw ctx.redirect(new URL(EMAIL_CHANGE_REFUSED_PATH, baseURL).toString());
}

/**
 * The routes that take an address from a visitor, and the body field that
 * holds it. A placeholder there is refused before the route runs.
 */
const ADDRESS_FIELD: Record<string, "email" | "newEmail"> = {
  "/sign-up/email": "email",
  "/sign-in/email": "email",
  "/sign-in/magic-link": "email",
  "/request-password-reset": "email",
  "/send-verification-email": "email",
  "/change-email": "newEmail",
};

function refusePlaceholderAddresses(ctx: { path: string; body?: unknown }) {
  const field = ADDRESS_FIELD[ctx.path];
  if (!field) return;
  const value = (ctx.body as Record<string, unknown> | undefined)?.[field];
  if (typeof value === "string" && isPlaceholderEmail(value))
    throw new APIError("BAD_REQUEST", {
      code: "placeholder_email",
      message: "This address cannot be used.",
    });
}

/** The instance's one before-hook: both checks, in this order. */
function beforeRoutes(baseURL: string, secret: string) {
  const verifyLink = verifyLinkNeedsOwnSession(baseURL, secret);
  return createAuthMiddleware(async (ctx) => {
    refusePlaceholderAddresses(ctx);
    await verifyLink(ctx);
  });
}

/** Where an email sign-in link lands: the app's own route, which the helper finishes. */
export const EMAIL_LINK_PATH = "/auth/confirm";

/**
 * The address an email sign-in link carries: the sign-in call's callbackURL
 * (Better Auth has already checked it against the trusted origin) with the
 * token added, so the helper finishes the sign-in there (completeEmailLink).
 * It must be the app's /auth/confirm exactly, with any query (step 4.4,
 * carried fix b: before, any path on the app could receive the token).
 * Refused otherwise, and when there is no callbackURL.
 */
export function emailLinkAddress(baseURL: string, verifyUrl: string): string {
  const verify = new URL(verifyUrl);
  const token = verify.searchParams.get("token");
  const given = verify.searchParams.get("callbackURL");
  const callback = given ? new URL(given, baseURL) : null;
  if (
    !token ||
    !callback ||
    callback.origin !== new URL(baseURL).origin ||
    callback.pathname !== EMAIL_LINK_PATH
  )
    throw new APIError("BAD_REQUEST", { code: "bad_callback" });
  callback.searchParams.set("token", token);
  return callback.toString();
}
