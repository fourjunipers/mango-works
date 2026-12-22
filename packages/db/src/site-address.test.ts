/**
 * @mango/db/site-address: the site's own address (MW_SITE_URL), for sign-in
 * and for anything an app prints. The same function sign-in uses; the module
 * imports nothing, so reading an address loads nothing of sign-in.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { siteAddress as signIns } from "./auth/better-auth/brand";
import { siteAddress } from "./site-address";

const at = (MW_SITE_URL?: string) =>
  siteAddress({ MW_SITE_URL } as unknown as NodeJS.ProcessEnv);

describe("siteAddress()", () => {
  it("is the one sign-in reads, and its module imports nothing", () => {
    expect(siteAddress).toBe(signIns);
    const source = readFileSync(new URL("./site-address.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/^\s*import\s/m);
  });

  it("an http or https origin, a trailing slash allowed", () => {
    expect(at("https://a.example.test")).toBe("https://a.example.test");
    expect(at(" https://a.example.test/ ")).toBe("https://a.example.test");
    expect(at("http://localhost:3200")).toBe("http://localhost:3200");
  });

  it.each([undefined, "", "a.example.test", "https://a.example.test/x", "https://a.example.test?x", "https://u:p@a.example.test", "ftp://a.example.test"])(
    "anything else (%s) is refused",
    (value) => {
      expect(() => at(value)).toThrow(/MW_SITE_URL/);
    },
  );
});
