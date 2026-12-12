import "server-only";

/**
 * An app's sign-in brand for its own Better Auth instance (neon-move-plan.md
 * C4 item 2): its name, cookie prefix, sender and email templates, and for
 * Moto Mangos the admin role sync (step 4.4). The address is not part of it:
 * the instance reads MW_SITE_URL when it is built, with the switch on.
 * The app calls configureSignIn once, from a module its instrumentation,
 * proxy and Better Auth route all import. Nothing is built, and no variable
 * is read, until the switch is on and the helper is first used.
 */
export { configureSignIn } from "./better-auth/brand-registry";
export type { AppSignInBrand as SignInBrand } from "./better-auth/brand";
export type { SignInMail } from "./better-auth/mail";
