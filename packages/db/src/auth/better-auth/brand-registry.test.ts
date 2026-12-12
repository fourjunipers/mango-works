/**
 * The brand registry (brand-registry.ts). Neon step 5.2 found that a
 * production build gives an app's proxy, instrumentation and route handlers
 * separate copies of the app's sign-in module (lib/auth/sign-in.ts), so each
 * registers a brand object of its own: equal in its plain fields, never the
 * same object, and with functions minified separately in each bundle (the
 * same email template compiles to a different source text in each). The
 * first request's proxy builds the instance; the route's registration then
 * has to be accepted, or every sign-in answers 500.
 *
 * The rule: the same keys at every level, every plain value deeply equal,
 * and at a function key a function on both sides (source not compared).
 * Every copy in one build comes from the same source, so a different brand
 * always shows in its plain fields; function source can't be compared across
 * separately minified bundles.
 *
 * bundleCopy() stands for one bundle's copy of lib/auth/sign-in.ts: a fresh
 * object, its functions written as separate arrow functions with different
 * bodies (as separate minification makes them).
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  configureSignIn,
  resetBrandForTests,
  takeBrand,
} from "./brand-registry";
import type { AppSignInBrand } from "./brand";

const plain = {
  appName: "Registry test",
  cookiePrefix: "mw-registry-test",
  from: "Test <sign-in@example.test>",
};

/** The first bundle's copy. */
const firstCopy = () => ({
  ...plain,
  emails: {
    verifyAddress: ({ url }: { url: string }) => sM("verifyAddress", url),
    signInLink: ({ url }: { url: string }) => sM("signInLink", url),
  },
  adminRoleSync: { isListed: (email: string | null) => sL(email) },
});

/** Another bundle's copy: the same brand, minified differently. */
const bundleCopy = () => ({
  ...plain,
  emails: {
    verifyAddress: ({ url: e }: { url: string }) => ea("verifyAddress", e),
    signInLink: ({ url: e }: { url: string }) => ea("signInLink", e),
  },
  adminRoleSync: { isListed: (e: string | null) => u(e) },
});

function sM(kind: string, url: string) {
  return { subject: kind, text: url, html: url };
}
const ea = sM;
function sL(email: string | null) {
  return !!email?.endsWith("@admins.example.test");
}
const u = sL;

const BUILT = "configureSignIn: the instance is built already";

beforeEach(() => resetBrandForTests());

describe("the same brand from another bundle", () => {
  it("is another object, whose functions have another source text", () => {
    const a = firstCopy();
    const b = bundleCopy();
    expect(b).not.toBe(a);
    expect(String(b.emails.verifyAddress)).not.toBe(String(a.emails.verifyAddress));
    expect(String(b.adminRoleSync.isListed)).not.toBe(String(a.adminRoleSync.isListed));
  });

  it("is accepted once the instance is built, and the first brand is kept", () => {
    const first = firstCopy();
    configureSignIn(first);
    expect(takeBrand()).toBe(first);
    expect(() => configureSignIn(bundleCopy())).not.toThrow();
    expect(takeBrand()).toBe(first);
  });

  it("is accepted before the instance is built too, and the first brand is kept", () => {
    const first = firstCopy();
    configureSignIn(first);
    configureSignIn(bundleCopy());
    expect(takeBrand()).toBe(first);
  });

  it("the very same object is accepted, as before", () => {
    const first = firstCopy();
    configureSignIn(first);
    takeBrand();
    expect(() => configureSignIn(first)).not.toThrow();
    expect(takeBrand()).toBe(first);
  });
});

describe("a different brand, once the instance is built: refused as before", () => {
  const refusedAfterBuild = (other: unknown, first: unknown = firstCopy()) => {
    configureSignIn(first as AppSignInBrand);
    takeBrand();
    expect(() => configureSignIn(other as AppSignInBrand)).toThrow(BUILT);
    expect(takeBrand()).toBe(first);
  };

  it.each([
    ["appName", { appName: "Another app" }],
    ["cookiePrefix", { cookiePrefix: "mw-other" }],
    ["from", { from: "Test <other@example.test>" }],
  ])("one plain field differs: %s", (_, change) => {
    refusedAfterBuild({ ...bundleCopy(), ...change });
  });

  it("a plain field differs only in case", () => {
    refusedAfterBuild({ ...bundleCopy(), cookiePrefix: "MW-registry-test" });
  });

  it("a plain field of another type (a number for a string)", () => {
    refusedAfterBuild({ ...bundleCopy(), appName: 1 });
  });

  it("a function replaced by a non-function (an email template)", () => {
    const b = bundleCopy();
    refusedAfterBuild({ ...b, emails: { ...b.emails, verifyAddress: "Verify" } });
  });

  it("a nested function replaced by a non-function (the admin list rule)", () => {
    refusedAfterBuild({ ...bundleCopy(), adminRoleSync: { isListed: true } });
  });

  it("a plain value replaced by a function", () => {
    refusedAfterBuild({ ...bundleCopy(), from: () => plain.from });
  });

  it("an extra key", () => {
    refusedAfterBuild({ ...bundleCopy(), extra: "x" });
  });

  it("an extra nested key", () => {
    const b = bundleCopy();
    refusedAfterBuild({ ...b, emails: { ...b.emails, extra: () => null } });
  });

  it("a key missing", () => {
    const rest: Partial<ReturnType<typeof bundleCopy>> = bundleCopy();
    delete rest.adminRoleSync;
    refusedAfterBuild(rest);
  });

  it("a nested key missing", () => {
    const b = bundleCopy();
    refusedAfterBuild({ ...b, emails: { verifyAddress: b.emails.verifyAddress } });
  });

  it("a key present but undefined, where the first has none", () => {
    refusedAfterBuild({ ...bundleCopy(), extra: undefined });
  });
});

describe("before the instance is built, a different brand replaces the first, as before", () => {
  it("the later brand is the one taken", () => {
    configureSignIn(firstCopy());
    const later = { ...bundleCopy(), appName: "Later" };
    configureSignIn(later);
    expect(takeBrand()).toBe(later);
  });
});

/**
 * Neon step 4.7, Fable 5.2 faults A and B: refusals not pinned before, each
 * with the first brand chosen by the test (refusedAfterBuild's second
 * argument), so either side may hold the odd value.
 */
describe("4.7: arrays, symbols, undefined and other objects, once built", () => {
  const refusedAfterBuild = (first: unknown, other: unknown) => {
    configureSignIn(first as AppSignInBrand);
    takeBrand();
    expect(() => configureSignIn(other as AppSignInBrand)).toThrow(BUILT);
    expect(takeBrand()).toBe(first);
  };
  const acceptedAfterBuild = (first: unknown, other: unknown) => {
    configureSignIn(first as AppSignInBrand);
    takeBrand();
    expect(() => configureSignIn(other as AppSignInBrand)).not.toThrow();
    expect(takeBrand()).toBe(first);
  };
  const withExtra = <T extends object>(o: T, key: PropertyKey, value: unknown): T =>
    Object.assign(o, { [key]: value });

  // Fault A: Array.prototype.every skips holes.
  it("an array hole in the first, a value in the other", () => {
    // eslint-disable-next-line no-sparse-arrays
    refusedAfterBuild({ ...bundleCopy(), list: [1, , 3] }, { ...bundleCopy(), list: [1, "x", 3] });
  });

  it("a value in the first, an array hole in the other", () => {
    // eslint-disable-next-line no-sparse-arrays
    refusedAfterBuild({ ...bundleCopy(), list: [1, "x", 3] }, { ...bundleCopy(), list: [1, , 3] });
  });

  it("an array hole against undefined at the same index", () => {
    // eslint-disable-next-line no-sparse-arrays
    refusedAfterBuild({ ...bundleCopy(), list: [1, , 3] }, { ...bundleCopy(), list: [1, undefined, 3] });
  });

  // Fault A: every() ignores an array's own keys beyond its indexes.
  it("an array with an extra own key, in the other", () => {
    refusedAfterBuild(
      { ...bundleCopy(), list: [1, 2] },
      { ...bundleCopy(), list: withExtra([1, 2], "extra", "x") },
    );
  });

  it("an array with an extra own key, in the first", () => {
    refusedAfterBuild(
      { ...bundleCopy(), list: withExtra([1, 2], "extra", "x") },
      { ...bundleCopy(), list: [1, 2] },
    );
  });

  it("arrays whose extra own keys differ in value", () => {
    refusedAfterBuild(
      { ...bundleCopy(), list: withExtra([1, 2], "extra", "x") },
      { ...bundleCopy(), list: withExtra([1, 2], "extra", "y") },
    );
  });

  it("an array with an extra symbol key", () => {
    refusedAfterBuild(
      { ...bundleCopy(), list: [1, 2] },
      { ...bundleCopy(), list: withExtra([1, 2], Symbol.for("mw-extra"), 1) },
    );
  });

  // Fault B: the refusals not yet pinned.
  it("a nested plain value that differs", () => {
    refusedAfterBuild(
      { ...bundleCopy(), nested: { deep: { value: 1, list: ["a"] } } },
      { ...bundleCopy(), nested: { deep: { value: 1, list: ["b"] } } },
    );
  });

  it("a symbol key whose value differs", () => {
    const k = Symbol.for("mw-brand-key");
    refusedAfterBuild({ ...bundleCopy(), [k]: 1 }, { ...bundleCopy(), [k]: 2 });
  });

  it("a symbol key in place of a string key (equal key counts)", () => {
    refusedAfterBuild({ ...bundleCopy(), extra: 1 }, { ...bundleCopy(), [Symbol.for("extra")]: 1 });
  });

  it("undefined at one key against a missing key, with equal key counts", () => {
    refusedAfterBuild(
      { ...bundleCopy(), x: undefined },
      { ...bundleCopy(), y: undefined },
    );
  });

  it("a Date against an equal Date (only the same object is equal)", () => {
    refusedAfterBuild({ ...bundleCopy(), when: new Date(0) }, { ...bundleCopy(), when: new Date(0) });
  });

  it("a Map against an equal Map", () => {
    refusedAfterBuild(
      { ...bundleCopy(), map: new Map([["a", 1]]) },
      { ...bundleCopy(), map: new Map([["a", 1]]) },
    );
  });

  it("a class instance against an equal one", () => {
    class Box {
      constructor(readonly v: number) {}
    }
    refusedAfterBuild({ ...bundleCopy(), box: new Box(1) }, { ...bundleCopy(), box: new Box(1) });
  });

  it("a class instance against a plain object with the same fields", () => {
    class Box {
      constructor(readonly v: number) {}
    }
    refusedAfterBuild({ ...bundleCopy(), box: new Box(1) }, { ...bundleCopy(), box: { v: 1 } });
  });

  it("an array against a plain object with the same keys", () => {
    refusedAfterBuild({ ...bundleCopy(), list: ["a"] }, { ...bundleCopy(), list: { 0: "a", length: 1 } });
  });

  it("arrays of different lengths", () => {
    refusedAfterBuild({ ...bundleCopy(), list: [1] }, { ...bundleCopy(), list: [1, 2] });
  });

  // What stays accepted.
  it("equal arrays and nested plain values from another bundle: accepted", () => {
    acceptedAfterBuild(
      { ...firstCopy(), list: [1, { a: [2] }], nested: { deep: { value: 1 } } },
      { ...bundleCopy(), list: [1, { a: [2] }], nested: { deep: { value: 1 } } },
    );
  });

  it("the same Date object on both sides: accepted", () => {
    const when = new Date(0);
    acceptedAfterBuild({ ...firstCopy(), when }, { ...bundleCopy(), when });
  });
});
