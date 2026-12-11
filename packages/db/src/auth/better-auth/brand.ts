/**
 * What an app passes in for its own Better Auth instance (C4 item 2: each app
 * has its own instance, cookies, emails and addresses; the configuration
 * itself lives in packages/db, instance.ts).
 */
import type { SignInMail } from "./mail";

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
};

export function checkBrand(brand: SignInBrand): SignInBrand {
  if (!/^[a-z0-9-]{1,40}$/.test(brand.cookiePrefix))
    throw new Error("SignInBrand.cookiePrefix must match [a-z0-9-]{1,40}");
  let origin: string;
  try {
    origin = new URL(brand.baseURL).origin;
  } catch {
    throw new Error("SignInBrand.baseURL is not an address");
  }
  if (origin !== brand.baseURL.replace(/\/$/, ""))
    throw new Error("SignInBrand.baseURL must be an origin, with no path");
  if (!brand.from.includes("@"))
    throw new Error("SignInBrand.from must hold an address");
  return brand;
}
