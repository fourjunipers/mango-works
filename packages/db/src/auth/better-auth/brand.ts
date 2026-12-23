/**
 * What an app passes in for its own Better Auth instance (C4 item 2: each app
 * has its own instance, cookies, emails and addresses; the configuration
 * itself lives in packages/db, instance.ts). The app registers it without the
 * address (AppSignInBrand); registry.ts adds MW_SITE_URL's when it builds the
 * instance.
 */
import type { SignInMail } from "./mail";
import type { IsListed } from "./role-sync";

// MW_SITE_URL, read and checked in one place (src/site-address.ts).
export { siteAddress } from "../../site-address";

export type SignInBrand = {
  /** The product's name, as emails show it. */
  appName: string;
  /**
   * The app's own address (origin), e.g. https://platform.example.com.
   * Links in emails point here, and it is the one trusted origin.
   */
  baseURL: string;
  /** Prefix of the app's session cookies: one per app, [a-z0-9-]. */
  cookiePrefix: string;
  /** The sender, e.g. "Mango Works <sign-in@example.com>". */
  from: string;
  emails: {
    /**
     * Confirms an address: after sign-up, and for a change of email (sent to
     * the new address, which takes effect only when the link is followed).
     */
    verifyAddress(input: {
      url: string;
      email: string;
      request?: Request;
    }): SignInMail | Promise<SignInMail>;
    /** The email sign-in link. */
    signInLink(input: {
      url: string;
      email: string;
      request?: Request;
    }): SignInMail | Promise<SignInMail>;
  };
  /**
   * Moto Mangos only (step 4.4): set the user's admin role at every session
   * create, from the app's own rule (ADMIN_EMAILS). Absent: no role sync
   * (the platform's instance).
   */
  adminRoleSync?: { isListed: IsListed };
};

/**
 * What an app registers (configureSignIn): its brand without the address,
 * which the instance reads from MW_SITE_URL when it is built, with the
 * switch on (siteAddress below), so a bad value can't break a page while the
 * switch is off.
 */
export type AppSignInBrand = Omit<SignInBrand, "baseURL">;

/**
 * Checks what an app registers: the cookie prefix, a constant in the app's
 * code. Not the sender: an app reads it from EMAIL_FROM when its brand
 * module loads, which its proxy and instrumentation do with the switch off,
 * so it is checked only when the instance is built (checkBrand; step 4.5,
 * carried from Fable's review of 4.4).
 */
export function checkAppBrand<T extends AppSignInBrand>(brand: T): T {
  if (!/^[a-z0-9-]{1,40}$/.test(brand.cookiePrefix))
    throw new Error("SignInBrand.cookiePrefix must match [a-z0-9-]{1,40}");
  return brand;
}

/** Checks the whole brand when the instance is built (the switch on). */
export function checkBrand(brand: SignInBrand): SignInBrand {
  checkAppBrand(brand);
  if (typeof brand.from !== "string" || !brand.from.includes("@"))
    throw new Error("SignInBrand.from must hold an address");
  let origin: string;
  try {
    origin = new URL(brand.baseURL).origin;
  } catch {
    throw new Error("SignInBrand.baseURL is not an address");
  }
  if (origin !== brand.baseURL.replace(/\/$/, ""))
    throw new Error("SignInBrand.baseURL must be an origin, with no path");
  return brand;
}
