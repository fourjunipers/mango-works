import "server-only";

/**
 * An app's sign-in brand for its own Better Auth instance (neon-move-plan.md
 * C4 item 2): its name, address, cookie prefix, sender and email templates.
 * The app calls configureSignIn once, from a module its instrumentation,
 * proxy and Better Auth route all import. Nothing is built, and no variable
 * is read, until the switch is on and the helper is first used.
 */
export { configureSignIn } from "./better-auth/brand-registry";
export type { SignInBrand } from "./better-auth/brand";
export type { SignInMail } from "./better-auth/mail";
