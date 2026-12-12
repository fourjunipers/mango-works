/**
 * The brand registry (brand-registry.ts). Neon step 5.2 found that a
 * production build gives an app's proxy, instrumentation and route handlers
 * separate copies of the app's sign-in module (lib/auth/sign-in.ts), so each
 * registers a brand object of its own, built by the same code: equal by
 * value, never the same object. The first request's proxy builds the
 * instance; the route's registration then has to be accepted, or every
 * sign-in answers 500. A brand that differs in anything is still refused
 * once the instance is built.
 *
 * makeBrand() stands for one bundle's copy of lib/auth/sign-in.ts: each call
 * builds a fresh object with fresh functions from the same source.
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
  configureSignIn,
  resetBrandForTests,
  takeBrand,
} from "./brand-registry";
import type { AppSignInBrand } from "./brand";

const makeBrand = () => ({
  appName: "Registry test",
  cookiePrefix: "mw-registry-test",
  from: "Test <sign-in@example.test>",
  emails: {
    verifyAddress: ({ url }: { url: string }) => ({
      subject: "Verify",
      text: url,
      html: `<a href="${url}">Verify</a>`,
    }),
    signInLink: ({ url }: { url: string }) => ({
      subject: "Sign in",
      text: url,
      html: `<a href="${url}">Sign in</a>`,
    }),
  },
  adminRoleSync: {
    isListed: (email: string | null) => !!email?.endsWith("@admins.example.test"),
  },
});

const BUILT = "configureSignIn: the instance is built already";

beforeEach(() => resetBrandForTests());

describe("an equal brand by value (another bundle's copy)", () => {
  it("is a fresh object with fresh functions: not the same object", () => {
    const a = makeBrand();
    const b = makeBrand();
    expect(b).not.toBe(a);
    expect(b.emails.verifyAddress).not.toBe(a.emails.verifyAddress);
  });

  it("is accepted once the instance is built, and the first brand is kept", () => {
    const first = makeBrand();
    configureSignIn(first);
    expect(takeBrand()).toBe(first);
    expect(() => configureSignIn(makeBrand())).not.toThrow();
    expect(takeBrand()).toBe(first);
  });

  it("is accepted before the instance is built too, and the first brand is kept", () => {
    const first = makeBrand();
    configureSignIn(first);
    configureSignIn(makeBrand());
    expect(takeBrand()).toBe(first);
  });

  it("the very same object is accepted, as before", () => {
    const first = makeBrand();
    configureSignIn(first);
    takeBrand();
    expect(() => configureSignIn(first)).not.toThrow();
    expect(takeBrand()).toBe(first);
  });
});

describe("a brand that differs, once the instance is built: refused as before", () => {
  const refusedAfterBuild = (other: unknown) => {
    const first = makeBrand();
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
    refusedAfterBuild({ ...makeBrand(), ...change });
  });

  it("a plain field differs only in case", () => {
    refusedAfterBuild({ ...makeBrand(), cookiePrefix: "MW-registry-test" });
  });

  it("a plain field of another type (a number for a string)", () => {
    refusedAfterBuild({ ...makeBrand(), appName: 1 });
  });

  it("an email template function differs", () => {
    const b = makeBrand();
    refusedAfterBuild({
      ...b,
      emails: {
        ...b.emails,
        verifyAddress: ({ url }: { url: string }) => ({
          subject: "Verify your address",
          text: url,
          html: `<a href="${url}">Verify</a>`,
        }),
      },
    });
  });

  it("a nested function differs (the admin list rule)", () => {
    refusedAfterBuild({
      ...makeBrand(),
      adminRoleSync: { isListed: (email: string | null) => !!email },
    });
  });

  it("a function where the first has a plain value", () => {
    refusedAfterBuild({ ...makeBrand(), from: () => "Test <sign-in@example.test>" });
  });

  it("an extra field", () => {
    refusedAfterBuild({ ...makeBrand(), extra: "x" });
  });

  it("an extra nested field", () => {
    const b = makeBrand();
    refusedAfterBuild({ ...b, emails: { ...b.emails, extra: () => null } });
  });

  it("a field missing", () => {
    const rest: Partial<ReturnType<typeof makeBrand>> = makeBrand();
    delete rest.adminRoleSync;
    refusedAfterBuild(rest);
  });

  it("a nested field missing", () => {
    const b = makeBrand();
    refusedAfterBuild({ ...b, emails: { verifyAddress: b.emails.verifyAddress } });
  });

  it("a field present but undefined, where the first has none", () => {
    refusedAfterBuild({ ...makeBrand(), extra: undefined });
  });
});

describe("before the instance is built, a different brand replaces the first, as before", () => {
  it("the later brand is the one taken", () => {
    configureSignIn(makeBrand());
    const later = { ...makeBrand(), appName: "Later" };
    configureSignIn(later);
    expect(takeBrand()).toBe(later);
  });
});
