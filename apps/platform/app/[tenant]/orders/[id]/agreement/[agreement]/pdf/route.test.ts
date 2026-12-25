/** /[tenant]/orders/[id]/agreement/[agreement]/pdf: who is asked for what, and how it is sent. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgreementPdfAnswer } from "@/lib/agreement/pdf";
import en from "@/messages/en.json";
import th from "@/messages/th.json";

const asked: unknown[][] = [];
let answer: AgreementPdfAnswer;

vi.mock("next-intl/server", () => ({
  getTranslations: async (space: string) => (key: string) => `${space}.${key}`,
}));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => "db",
}));
vi.mock("@/lib/session", () => ({
  requireMembership: async (slug: string) => {
    if (slug !== "mine") throw new Error("NOT_FOUND");
    return { membership: { role: "staff", tenant: { id: "t1" } } };
  },
}));
vi.mock("@/lib/agreement/pdf", () => ({
  agreementPdf: async (...args: unknown[]) => (
    asked.push(["signed", ...args]),
    answer
  ),
  agreementToSignPdf: async (...args: unknown[]) => (
    asked.push(["to-sign", ...args]),
    answer
  ),
}));
const route = await import("./route");

const ask = (
  which: string,
  { tenant = "mine", query = "", headers = {} as Record<string, string> } = {},
) =>
  route.GET(new Request(`http://localhost/x${query}`, { headers }), {
    params: Promise.resolve({ tenant, id: "o1", agreement: which }),
  });

beforeEach(() => {
  asked.length = 0;
  answer = {
    kind: "ready",
    pdf: new TextEncoder().encode("%PDF-1"),
    name: "agreement-1042",
  };
});

describe("/[tenant]/orders/[id]/agreement/[agreement]/pdf", () => {
  it("sends the signed one of the member's own shop, to look at, kept by nobody", async () => {
    const sent = await ask("a1");
    expect(sent.status).toBe(200);
    expect(sent.headers.get("content-type")).toBe("application/pdf");
    expect(sent.headers.get("cache-control")).toBe("private, no-store");
    expect(sent.headers.get("content-disposition")).toBe(
      'inline; filename="agreement-1042.pdf"',
    );
    expect(await sent.text()).toBe("%PDF-1");
    expect(asked).toEqual([["signed", "db", "t1", "o1", "a1"]]);
    expect(route.dynamic).toBe("force-dynamic");
  });
  it("to-sign is the paper to sign by hand, in a language we have or the database's choice", async () => {
    await ask("to-sign", { query: "?language=th" });
    await ask("to-sign", { query: "?language=xx" });
    await ask("to-sign");
    expect(asked).toEqual([
      ["to-sign", "db", "t1", "o1", "th"],
      ["to-sign", "db", "t1", "o1", undefined],
      ["to-sign", "db", "t1", "o1", undefined],
    ]);
  });
  it("a shop that isn't the member's is not found, and nothing is asked", async () => {
    await expect(ask("a1", { tenant: "theirs" })).rejects.toThrow("NOT_FOUND");
    await expect(ask("to-sign", { tenant: "theirs" })).rejects.toThrow(
      "NOT_FOUND",
    );
    expect(asked).toEqual([]);
  });
  it("HEAD is refused, a prefetch gets nothing", async () => {
    const head = route.HEAD();
    expect([head.status, head.headers.get("allow")]).toEqual([405, "GET"]);
    for (const early of [
      { "sec-purpose": "prefetch" },
      { "sec-purpose": "prefetch;prerender" },
      { purpose: "prefetch" },
      { "x-purpose": "preview" },
      { "x-moz": "prefetch" },
      { "next-router-prefetch": "1" },
    ] as Record<string, string>[]) {
      const sent = await ask("a1", { headers: early });
      expect([sent.status, await sent.text()], JSON.stringify(early)).toEqual([
        204,
        "",
      ]);
      expect(sent.headers.get("cache-control")).toContain("no-store");
    }
    expect(asked).toEqual([]);
  });
  it("says in words why there is none, in both languages; never cached either", async () => {
    for (const [given, status, key] of [
      [{ kind: "not_found" }, 404, "notFound"],
      [{ kind: "failed" }, 503, "failed"],
      [
        { kind: "refused", reason: "order_canceled" },
        409,
        "refused.order_canceled",
      ],
      [
        { kind: "refused", reason: "hold_expired" },
        409,
        "refused.hold_expired",
      ],
      [{ kind: "refused", reason: "no_customer" }, 409, "refused.no_customer"],
      [
        { kind: "refused", reason: "customer_deleted" },
        409,
        "refused.customer_deleted",
      ],
      [{ kind: "refused", reason: "no_terms" }, 409, "refused.no_terms"],
    ] as [AgreementPdfAnswer, number, string][]) {
      answer = given;
      const sent = await ask("a1");
      expect([sent.status, await sent.text()]).toEqual([
        status,
        `AgreementPdf.${key}`,
      ]);
      expect(sent.headers.get("cache-control")).toBe("private, no-store");
      expect(sent.headers.get("content-type")).toBe(
        "text/plain; charset=utf-8",
      );
      for (const messages of [en, th]) {
        const found = key
          .split(".")
          .reduce<unknown>(
            (m, k) => (m as Record<string, unknown>)?.[k],
            messages.AgreementPdf,
          );
        expect(found, key).toEqual(expect.any(String));
      }
    }
  });
});
