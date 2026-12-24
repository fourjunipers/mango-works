/** /[tenant]/papers/[id]/pdf: who is asked for what, and how it is sent. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PdfAnswer } from "@/lib/papers-pdf";

const state = vi.hoisted(() => ({ role: "staff", asked: [] as unknown[][] }));
let answer: PdfAnswer;

vi.mock("next-intl/server", () => ({
  getTranslations: async (space: string) => (key: string) => `${space}.${key}`,
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => "db" }));
vi.mock("@/lib/session", () => ({
  requireMembership: async (slug: string) => {
    if (slug !== "mine") throw new Error("NOT_FOUND");
    return { membership: { role: state.role, tenant: { id: "t1" } } };
  },
}));
vi.mock("@/lib/papers-pdf", () => ({
  paperPdf: async (...args: unknown[]) => (state.asked.push(["paper", ...args]), answer),
  samplePdf: async (...args: unknown[]) => (state.asked.push(["sample", ...args]), answer),
}));
const { GET } = await import("./route");

const ask = (id: string, tenant = "mine", query = "") =>
  GET(new Request(`http://localhost/x${query}`), { params: Promise.resolve({ tenant, id }) });

beforeEach(() => {
  state.role = "staff";
  state.asked = [];
  answer = { kind: "ready", pdf: new TextEncoder().encode("%PDF-1"), name: "TI-2026-00042" };
});

describe("/[tenant]/papers/[id]/pdf", () => {
  it("sends the paper of the member's own shop, to look at, kept by nobody", async () => {
    const sent = await ask("p1");
    expect(sent.status).toBe(200);
    expect(sent.headers.get("content-type")).toBe("application/pdf");
    expect(sent.headers.get("cache-control")).toBe("private, no-store");
    expect(sent.headers.get("content-disposition")).toBe('inline; filename="TI-2026-00042.pdf"');
    expect(await sent.text()).toBe("%PDF-1");
    expect(state.asked).toEqual([["paper", "db", "t1", "p1", { print: false, originalAgain: false }]]);
    await ask("p1", "mine", "?print=1");
    expect(state.asked[1]).toEqual(["paper", "db", "t1", "p1", { print: true, originalAgain: false }]);
    // The original once more: not for staff.
    expect((await ask("p1", "mine", "?print=original")).status).toBe(404);
    expect(state.asked).toHaveLength(2);
    state.role = "manager";
    await ask("p1", "mine", "?print=original");
    expect(state.asked[2]).toEqual(["paper", "db", "t1", "p1", { print: true, originalAgain: true }]);
  });

  it("says in words that a paper isn't there, or can't be shown now; never cached either", async () => {
    for (const [kind, status, words] of [
      ["not_found", 404, "Papers.pdf.notFound"],
      ["failed", 503, "Papers.pdf.failed"],
    ] as const) {
      answer = { kind };
      const sent = await ask("p1");
      expect(sent.status).toBe(status);
      expect(await sent.text()).toBe(words);
      expect(sent.headers.get("cache-control")).toBe("private, no-store");
      expect(sent.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    }
  });

  it("a shop that isn't the member's is not found, and nothing is asked", async () => {
    await expect(ask("p1", "theirs")).rejects.toThrow("NOT_FOUND");
    expect(state.asked).toEqual([]);
  });

  it("the sample is the owner's alone", async () => {
    for (const role of ["manager", "staff", "mechanic", "driver"]) {
      state.role = role;
      expect((await ask("sample")).status, role).toBe(404);
    }
    expect(state.asked).toEqual([]);
    state.role = "owner";
    expect((await ask("sample")).status).toBe(200);
    expect(state.asked).toEqual([["sample", "db", "t1"]]);
    answer = { kind: "details_missing" };
    const sent = await ask("sample");
    expect([sent.status, await sent.text()]).toEqual([409, "Papers.pdf.detailsMissing"]);
  });
});
