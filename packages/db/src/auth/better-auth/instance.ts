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
 *   - Accounts are made by email link, Google and LINE only. Email sign-up is
 *     off (disableSignUp), and no route sets a first password. Google only
 *     with an address it says is verified (providers.ts). Signing in with a
 *     password stays for the demo and test accounts, which get theirs from
 *     the seed (no password is copied from Supabase), and for a verified
 *     address only (requireEmailVerification).
 *   - When an address is proven, every password and session made before that
 *     proof ends: by the email link (Better Auth's own
 *     revokeUnprovenAccountAccess), by the verification link
 *     (endAccessBeforeProof, below) and by Google saying the address is
 *     verified (endUnprovenAccess, below, before the joining rule is asked).
 *     An account whose address was proven already keeps all it has.
 *   - The email link (the magic-link plugin), its token stored hashed. The
 *     link lands on the app's /auth/confirm, which the helper finishes
 *     (completeEmailLink), as on Supabase. A link may sign up a new
 *     address, as Supabase's signInWithOtp does today (the address is
 *     proven by following the link).
 *   - Change of email is off: there is no screen for it (the note at the
 *     setting says what a screen needs first). The rules for a
 *     change-of-email link stay (verifyLinkNeedsOwnSession), and a user
 *     update that changes the email without marking it verified is refused
 *     (the before-hook below), whatever route made it. Our users row and the
 *     profile get a new address from the link at the next session insert.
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
 *     same address. An existing user whose address was never proven is
 *     first proven by Google's word, as above, and then joined. A refused
 *     join is a refused sign-in
 *     (?error=account_not_linked on the app's /auth/callback); it never
 *     makes a second user, as the email is unique. Nothing of the
 *     provider's profile is copied onto the user it joins.
 *   - Placeholder addresses (step 4.5, Fable's note B; placeholder.ts): an
 *     address under .invalid is refused (400 placeholder_email) at email
 *     sign-up, the email link, password reset, a change of email and a
 *     resend of the verification email; and every mail goes through
 *     refusePlaceholderRecipients (mail.ts), so none is ever sent to one.
 *     Every LINE sign-in that makes an account makes one, whether or not LINE
 *     names an address.
 *   - Tries are limited per address and per email, counted in the database
 *     (tries.ts); Better Auth's own limiter stays beside it.
 *   - Google's and LINE's tokens are not stored (withoutTokens, below):
 *     nothing reads them after the sign-in.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { betterAuth, type AuthContext } from "better-auth";
import { APIError, createAuthMiddleware, getOAuthState } from "better-auth/api";
import { revokeUnprovenAccountAccess } from "better-auth/db";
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
import { takeTry } from "./tries";
import { CLIENT_ADDRESS_HEADER } from "@mango/core/client-address";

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

  const instance = betterAuth({
    ...schema,
    appName: brand.appName,
    baseURL: brand.baseURL,
    basePath: SIGN_IN_BASE_PATH,
    secret: deps.secret,
    trustedOrigins: [brand.baseURL],
    database: deps.pool,
    emailAndPassword: {
      ...schema.emailAndPassword,
      // Nobody makes a password account by themselves.
      disableSignUp: true,
      requireEmailVerification: true,
      password: passwordOptions,
    },
    emailVerification: {
      sendOnSignUp: true,
      autoSignInAfterVerification: false,
      async beforeEmailVerification(user) {
        await endAccessBeforeProof(await context, user.id);
      },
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
      // Off: no screen offers it. When a screen comes, a link to the OLD
      // address comes first (user.changeEmail.sendChangeEmailConfirmation),
      // so its owner hears of the change and agrees to it; only then the
      // link to the new one. Until then this stays off.
      changeEmail: { enabled: false },
    },
    socialProviders: socialProviders(deps.providers ?? {}, async (email) =>
      endUnprovenAccess(await context, email),
    ),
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
      before: beforeRoutes(brand.baseURL, deps.secret, deps.checkPool),
    },
    session: {
      cookieCache: { enabled: true, maxAge: COOKIE_CACHE_SECONDS },
    },
    advanced: {
      ...schema.advanced,
      cookiePrefix: brand.cookiePrefix,
      // Better Auth's own limiter (one server's memory, over seconds) counts
      // by the address Netlify saw, as our limits do (tries.ts).
      ipAddress: { ipAddressHeaders: [CLIENT_ADDRESS_HEADER] },
    },
    databaseHooks: {
      account: {
        create: { before: async () => ({ data: withoutTokens }) },
        update: { before: async () => ({ data: withoutTokens }) },
      },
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
  // The instance's own context, for the steps above that run inside it.
  const context: Promise<Inside> = instance.$context;
  return instance;
}

export type BetterAuthInstance = ReturnType<typeof createInstance>;

/** What the steps below use of the instance's context. */
type Inside = Pick<AuthContext, "internalAdapter">;

/** What a provider hands out at the sign-in and no account row keeps. */
const withoutTokens = {
  accessToken: null,
  refreshToken: null,
  idToken: null,
  accessTokenExpiresAt: null,
  refreshTokenExpiresAt: null,
};

/**
 * Runs when a verification link is followed, before the address is marked
 * verified: every session the user has ends. A user with a password may
 * follow the link signed out (rule 2 below), so the link proves the mailbox
 * and nothing else: every account ends too, the password first of all, as
 * with an email link. A user with none has followed it in their own session
 * and keeps the Google account they signed in with. A failure here leaves the
 * address unverified.
 */
async function endAccessBeforeProof(ctx: Inside, userId: string): Promise<void> {
  const accounts = await ctx.internalAdapter.findAccounts(userId);
  if (accounts.some((a) => a.providerId === "credential"))
    for (const account of accounts) await ctx.internalAdapter.deleteAccount(account.id);
  await ctx.internalAdapter.deleteUserSessions(userId);
}

/**
 * Google says this address is verified (providers.ts): a user who holds it
 * without having proven it loses every account and session made before, and
 * the address counts as proven, as when its owner follows an email link. The
 * joining rule then joins the Google sign-in to that user. Linking Google
 * while signed in is no sign-in: it ends nothing, for the person linking or
 * for anyone else (the state is the one Better Auth has just checked). A LINE account
 * keeps its LINE sign-in: its user is left as they are, and the join is
 * refused (none is made with an address, so this is only a guard).
 */
async function endUnprovenAccess(ctx: Inside, email: string): Promise<void> {
  if ((await getOAuthState())?.link) return;
  const found = await ctx.internalAdapter.findUserByEmail(email.toLowerCase(), {
    includeAccounts: true,
  });
  if (!found || found.user.emailVerified) return;
  if (found.accounts.some((a) => a.providerId === "line")) return;
  await revokeUnprovenAccountAccess(
    { context: ctx } as Parameters<typeof revokeUnprovenAccountAccess>[0],
    found.user.id,
  );
}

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
 *   sign-in with the address would join it. A user with a password may follow
 *   it signed out: the password and everything else made before end with it
 *   (endAccessBeforeProof).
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

/**
 * The instance's one before-hook: the checks, in this order. A try is counted
 * last (tries.ts): what is refused before it costs nobody a try.
 */
function beforeRoutes(baseURL: string, secret: string, checkPool: Pool) {
  const verifyLink = verifyLinkNeedsOwnSession(baseURL, secret);
  return createAuthMiddleware(async (ctx) => {
    refusePlaceholderAddresses(ctx);
    await verifyLink(ctx);
    await takeTry(checkPool, ctx);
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
