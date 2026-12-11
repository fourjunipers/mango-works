/**
 * Each app registers its brand once (configureSignIn, from @mango/db/auth/
 * setup); the helper builds the app's instance from it on first use, only
 * when the switch is on. Kept on globalThis, because Next.js bundles the
 * proxy, the route handlers and the pages separately, and each bundle has
 * its own copy of this module.
 *
 * The server's variables (none has a NEXT_PUBLIC_ name; each site has its
 * own values):
 *   MW_BETTER_AUTH_SECRET        signs this app's session cookies (one per
 *                                app, so the two brands' cookies are
 *                                separate); at least 32 characters
 *   MW_BETTER_AUTH_DATABASE_URL  Better Auth's database address, as
 *                                better_auth_login (Neon: the pooled one)
 *   MW_SIGN_IN_EMAIL, RESEND_API_KEY   mail.ts
 */
import { Pool } from "pg";
import { checkBrand, type SignInBrand } from "./brand";
import { createInstance, type BetterAuthInstance } from "./instance";
import { chooseTransport } from "./mail";

type Registry = {
  brand?: SignInBrand;
  instance?: BetterAuthInstance;
};

const global = globalThis as typeof globalThis & {
  __mwSignIn?: Registry;
};

const registry = (): Registry => (global.__mwSignIn ??= {});

export function configureSignIn(brand: SignInBrand): void {
  const r = registry();
  if (r.brand === brand) return;
  if (r.instance)
    throw new Error("configureSignIn: the instance is built already");
  r.brand = checkBrand(brand);
}

/** The app's instance, built on first use. */
export function betterAuthInstance(
  env: NodeJS.ProcessEnv = process.env,
): BetterAuthInstance {
  const r = registry();
  if (r.instance) return r.instance;
  if (!r.brand)
    throw new Error(
      "Sign-in is set to Better Auth but this app has not called configureSignIn (@mango/db/auth/setup)",
    );
  const secret = env.MW_BETTER_AUTH_SECRET;
  if (!secret || secret.length < 32)
    throw new Error("MW_BETTER_AUTH_SECRET is missing or shorter than 32 characters");
  const url = env.MW_BETTER_AUTH_DATABASE_URL;
  if (!url) throw new Error("MW_BETTER_AUTH_DATABASE_URL is missing");
  r.instance = createInstance(r.brand, {
    pool: new Pool({ connectionString: url, max: 5 }),
    checkPool: new Pool({ connectionString: url, max: 2 }),
    secret,
    mail: chooseTransport(env).transport,
  });
  return r.instance;
}

/** Tests only: use an instance built by the test (createInstance). */
export function useInstanceForTests(instance: BetterAuthInstance): void {
  registry().instance = instance;
}

/** Tests only: forget the brand and the instance. */
export function resetSignInForTests(): void {
  global.__mwSignIn = {};
}
