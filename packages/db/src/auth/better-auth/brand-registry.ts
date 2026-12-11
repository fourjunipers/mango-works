/**
 * Where an app's brand is kept until the instance is built (registry.ts).
 * Light on purpose: it imports nothing of Better Auth or pg, so an app's
 * proxy, instrumentation and route can register their brand with the switch
 * off and load nothing more. Kept on globalThis, because Next.js bundles the
 * proxy, the route handlers and the pages separately, and each bundle has
 * its own copy of this module.
 */
import { checkBrand, type SignInBrand } from "./brand";

type Registry = { brand?: SignInBrand; built?: boolean };

const global = globalThis as typeof globalThis & {
  __mwSignInBrand?: Registry;
};

const registry = (): Registry => (global.__mwSignInBrand ??= {});

export function configureSignIn(brand: SignInBrand): void {
  const r = registry();
  if (r.brand === brand) return;
  if (r.built)
    throw new Error("configureSignIn: the instance is built already");
  r.brand = checkBrand(brand);
}

/** The registered brand; marks it as used (it may no longer change). */
export function takeBrand(): SignInBrand | undefined {
  const r = registry();
  if (r.brand) r.built = true;
  return r.brand;
}

/** Tests only. */
export function resetBrandForTests(): void {
  global.__mwSignInBrand = {};
}
