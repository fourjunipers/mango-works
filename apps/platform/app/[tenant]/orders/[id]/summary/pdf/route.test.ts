/** /[tenant]/orders/[id]/summary/pdf: who is asked for what, and how it is sent. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PdfAnswer } from "@/lib/papers-pdf";

const state = vi.hoisted(() => ({ asked: [] as unknown[][] }));
let answer: PdfAnswer;

vi.mock("next-intl/server", () => ({
  getTranslations: async (space: string) => (key: string) => `${space}.${key}`,
}));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => "db" }));
vi.mock("@/lib/session", () => ({
  requireMembership: async (slug: string) => {
    if (slug !== "mine") throw new Error("NOT_FOUND");
    return { membership: { tenant: { id: "t1" } } };
  },
}));
vi.mock("@/lib/papers-pdf", () => ({
  summaryPdf: async (...args: unknown[]) => (state.asked.push(args), answer),
}));
const { GET } = await import("./route");
const ask = (tenant = "mine") =>
  GET(new Request("http://localhost/x"), { params: Promise.resolve({ tenant, id: "o1" }) });

beforeEach(() => {
  state.asked = [];
  answer = { kind: "ready", pdf: new TextEncoder().encode("%PDF-1"), name: "order-12" };
});

describe("/[tenant]/orders/[id]/summary/pdf", () => {
  it("sends the order's summary of the member's own shop, kept by nobody", async () => {
    const sent = await ask();
    expect(sent.status).toBe(200);
    expect(sent.headers.get("content-type")).toBe("application/pdf");
    expect(sent.headers.get("cache-control")).toBe("private, no-store");
    expect(sent.headers.get("content-disposition")).toBe('inline; filename="order-12.pdf"');
    expect(state.asked).toEqual([["db", "t1", "o1"]]);
    await expect(ask("another")).rejects.toThrow("NOT_FOUND");
    expect(state.asked).toHaveLength(1);
  });
  it("one that isn't there is not found; one that can't be drawn now says so", async () => {
    answer = { kind: "not_found" };
    expect((await ask()).status).toBe(404);
    answer = { kind: "failed" };
    const sent = await ask();
    expect(sent.status).toBe(503);
    expect(await sent.text()).toBe("Papers.pdf.failed");
    expect(sent.headers.get("cache-control")).toBe("private, no-store");
  });
});
