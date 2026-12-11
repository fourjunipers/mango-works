/**
 * The email sign-in link's address (instance.ts, emailLinkAddress). Step
 * 4.4's carried fix b from 4.3: the link lands on the app's /auth/confirm
 * and nowhere else; before, any path on the app could receive the token.
 */
import { describe, expect, it } from "vitest";
import { emailLinkAddress } from "./instance";

const BASE = "https://moto.example.test";
const verify = (callbackURL: string | null) => {
  const url = new URL(`${BASE}/auth/api/magic-link/verify`);
  url.searchParams.set("token", "tok-123");
  if (callbackURL !== null) url.searchParams.set("callbackURL", callbackURL);
  return url.toString();
};

describe("emailLinkAddress (fix b)", () => {
  it("the app's /auth/confirm, its query kept and the token added", () => {
    const link = new URL(emailLinkAddress(BASE, verify(`${BASE}/auth/confirm?next=%2Faccount`)));
    expect(link.origin).toBe(BASE);
    expect(link.pathname).toBe("/auth/confirm");
    expect(link.searchParams.get("next")).toBe("/account");
    expect(link.searchParams.get("token")).toBe("tok-123");
  });

  it("a relative /auth/confirm is the app's", () => {
    expect(new URL(emailLinkAddress(BASE, verify("/auth/confirm"))).pathname).toBe("/auth/confirm");
  });

  it.each([
    ["another path on the app", `${BASE}/account`],
    ["the app's root", `${BASE}/`],
    ["no callbackURL at all", null],
    ["a longer path", `${BASE}/auth/confirm/more`],
    ["a path that only starts the same", `${BASE}/auth/confirmed`],
    ["a path that walks back out", `${BASE}/auth/confirm/../account`],
    ["Better Auth's own route", `${BASE}/auth/api/magic-link/verify`],
    ["another origin", "https://evil.example.test/auth/confirm"],
  ])("refused: %s", (_, callback) => {
    expect(() => emailLinkAddress(BASE, verify(callback))).toThrow();
  });

  it("refused with no token", () => {
    const url = new URL(verify(`${BASE}/auth/confirm`));
    url.searchParams.delete("token");
    expect(() => emailLinkAddress(BASE, url.toString())).toThrow();
  });
});
