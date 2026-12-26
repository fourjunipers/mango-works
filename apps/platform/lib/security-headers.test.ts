import { describe, expect, it } from "vitest";
import config from "../next.config";

/** What next.config.ts sends with every response. */
async function sent() {
  const rules = (await config.headers?.()) ?? [];
  const all = rules.find((rule) => rule.source === "/:path*");
  return new Map((all?.headers ?? []).map((h) => [h.key, h.value]));
}

describe("security headers on every response", () => {
  it("no other site can frame a page", async () => {
    const headers = await sent();
    expect(headers.get("X-Frame-Options")).toBe("DENY");
    expect(headers.get("Content-Security-Policy")).toBe(
      "frame-ancestors 'none'",
    );
  });

  it("no type sniffing, a short referrer, and https only", async () => {
    const headers = await sent();
    expect(headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(headers.get("Referrer-Policy")).toBe(
      "strict-origin-when-cross-origin",
    );
    expect(headers.get("Strict-Transport-Security")).toMatch(
      /^max-age=(\d+)$/,
    );
    expect(
      Number(headers.get("Strict-Transport-Security")!.split("=")[1]),
    ).toBeGreaterThanOrEqual(31536000);
  });

  it("the full policy is report-only, and the enforced one holds nothing else", async () => {
    const headers = await sent();
    const policy = headers.get("Content-Security-Policy-Report-Only") ?? "";
    for (const directive of [
      "default-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ])
      expect(policy).toContain(directive);
    // Next.js needs inline scripts while there are no nonces.
    expect(policy).toMatch(/script-src [^;]*'unsafe-inline'/);
    expect(policy).not.toContain("*;");
    expect(policy).not.toMatch(/(^|[ ;])\*( |;|$)/);
    expect(headers.get("Content-Security-Policy")).not.toContain("script-src");
  });
});

describe("the page an emailed sign-in link opens", () => {
  it("a payment link's address: the same, for the link and the way back", async () => {
    const rules = (await config.headers?.()) ?? [];
    const at = rules.findIndex((rule) => rule.source === "/pay/link/:path*");
    expect(at).toBeGreaterThan(rules.findIndex((rule) => rule.source === "/:path*"));
    expect(rules[at].headers).toEqual(rules.find((rule) => rule.source === "/auth/confirm")!.headers);
  });

  it("the link in its address goes to no other site and no search engine, and the page is never stored", async () => {
    const rules = (await config.headers?.()) ?? [];
    // Next.js: of two rules for one path, the later one's value holds.
    const at = rules.findIndex((rule) => rule.source === "/auth/confirm");
    expect(at).toBeGreaterThan(rules.findIndex((rule) => rule.source === "/:path*"));
    expect(rules[at].headers).toEqual([
      // Not no-referrer: the button's request would then name no origin, and be refused.
      { key: "Referrer-Policy", value: "same-origin" },
      { key: "X-Robots-Tag", value: "noindex, nofollow" },
      { key: "Cache-Control", value: "private, no-store" },
    ]);
  });
});
