/**
 * Where an app's brand is kept until the instance is built (registry.ts).
 * Light on purpose: it imports nothing of Better Auth or pg, so an app's
 * proxy, instrumentation and route can register their brand with the switch
 * off and load nothing more. Kept on globalThis, because Next.js bundles the
 * proxy, the route handlers and the pages separately, and each bundle has
 * its own copy of this module.
 */
import { checkAppBrand, type AppSignInBrand } from "./brand";

type Registry = { brand?: AppSignInBrand; built?: boolean };

const global = globalThis as typeof globalThis & {
  __mwSignInBrand?: Registry;
};

const registry = (): Registry => (global.__mwSignInBrand ??= {});

/**
 * Whether two brands are the same brand by value (Neon step 5.2): a
 * production build gives the proxy, instrumentation and each route handler
 * its own copy of the app's sign-in module, so each registers a fresh object.
 * The whole object is compared, so a field added later is covered: the same
 * own keys at every level, plain values deeply equal (Object.is at the
 * leaves; arrays and plain objects walked by their own keys, so an
 * array's holes and extra keys count), and at a function key a function
 * on both sides. Every copy in one build comes from the same source, so a
 * different brand always shows in its plain fields; function source can't be
 * compared across separately minified bundles. Any other kind of object is
 * equal only to itself.
 */
function sameByValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a === "function" || typeof b === "function")
    return typeof a === "function" && typeof b === "function";
  if (typeof a !== "object" || typeof b !== "object" || a === null || b === null)
    return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    // Walked by own keys, below, not by every(): every() skips holes and
    // ignores an array's own keys beyond its indexes (Neon step 4.7, Fable's
    // fault A). Own keys hold each index that is present, length and any
    // extra key, string or symbol.
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
  } else {
    const plain = (o: object) => {
      const proto = Object.getPrototypeOf(o);
      return proto === Object.prototype || proto === null;
    };
    if (!plain(a) || !plain(b)) return false;
  }
  const keysA = Reflect.ownKeys(a);
  const keysB = Reflect.ownKeys(b);
  if (keysA.length !== keysB.length) return false;
  return keysA.every(
    (k) =>
      Object.prototype.hasOwnProperty.call(b, k) &&
      sameByValue((a as Record<PropertyKey, unknown>)[k], (b as Record<PropertyKey, unknown>)[k]),
  );
}

/**
 * Registers the app's brand. The same brand again, by value (sameByValue),
 * keeps the first object. Any other brand replaces it until the instance is
 * built, and is refused after.
 */
export function configureSignIn(brand: AppSignInBrand): void {
  const r = registry();
  if (r.brand === brand) return;
  if (r.brand && sameByValue(r.brand, brand)) return;
  if (r.built)
    throw new Error("configureSignIn: the instance is built already");
  r.brand = checkAppBrand(brand);
}

/** The registered brand; marks it as used (it may no longer change). */
export function takeBrand(): AppSignInBrand | undefined {
  const r = registry();
  if (r.brand) r.built = true;
  return r.brand;
}

/**
 * The registered brand, without marking it as used: the proxy reads its
 * cookie prefix (Neon step 5.8) and builds no instance, so the brand may
 * still be replaced as before.
 */
export function registeredBrand(): AppSignInBrand | undefined {
  return registry().brand;
}

/** Tests only. */
export function resetBrandForTests(): void {
  global.__mwSignInBrand = {};
}
