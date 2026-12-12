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
  const refusedAfterBuild = (other: unknown) => {
    const first = firstCopy();
    configureSignIn(first);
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
