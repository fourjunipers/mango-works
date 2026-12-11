/**
 * The Better Auth instance's configuration (neon-move-plan.md §8b.9 row
 * 4.3). One function builds an instance from an app's brand (brand.ts) and
 * the server's dependencies; every app's instance has the same rules, and
 * differs only in its brand (C4 item 2: its own cookies, emails and
 * addresses). Moto Mangos gets its own instance from the same function in
 * step 4.4.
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
 *   - The cookie cache, 5 minutes (K6). The helper's fresh-session
 *     functions skip it for one call (query.disableCookieCache, the way
 *     Better Auth's own sensitive routes do).
 */
import { betterAuth } from "better-auth";
import { APIError } from "better-auth/api";
import { magicLink } from "better-auth/plugins/magic-link";
import type { Pool } from "pg";
import { schemaOptions } from "../../../better-auth/schema-options.mts";
import { SIGN_IN_BASE_PATH } from "../switch";
import { checkBrand, type SignInBrand } from "./brand";
import { sessionGuard } from "./guard";
import type { MailTransport, SignInMail } from "./mail";
import { passwordOptions } from "./password";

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
  /** Tests only: runs at the end of the session-create before-hook. */
  afterSessionCheck?: () => Promise<void>;
};

export function createInstance(brandIn: SignInBrand, deps: InstanceDeps) {
  const brand = checkBrand(brandIn);
  const schema = schemaOptions();

  const send = async (to: string, mail: SignInMail, url: string) =>
    deps.mail.send({ ...mail, from: brand.from, to }, url);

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
        },
      },
      user: {
        update: {
          // An email changes only with the new address verified (the
          // change-of-email link sets emailVerified with it). Anything else
          // that would change it is refused.
          async before(data) {
            if (
              typeof data.email === "string" &&
              data.emailVerified !== true
            )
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
 * The address an email sign-in link carries: the sign-in call's callbackURL
 * (the app's /auth/confirm, which Better Auth has already checked against
 * the trusted origin) with the token added, so the helper finishes the
 * sign-in there (completeEmailLink). Refused if it is not on the app.
 */
export function emailLinkAddress(baseURL: string, verifyUrl: string): string {
  const verify = new URL(verifyUrl);
  const token = verify.searchParams.get("token");
  const callback = new URL(verify.searchParams.get("callbackURL") ?? "/", baseURL);
  if (!token || callback.origin !== new URL(baseURL).origin)
    throw new APIError("BAD_REQUEST", { code: "bad_callback" });
  callback.searchParams.set("token", token);
  return callback.toString();
}
