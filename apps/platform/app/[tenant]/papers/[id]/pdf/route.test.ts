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
const { GET, HEAD } = await import("./route");

/** As a press on one of our own pages, unless `from` says otherwise. */
const OURS = { "sec-fetch-site": "same-origin", "sec-fetch-dest": "document" };
const ask = (id: string, tenant = "mine", query = "", from: Record<string, string> = OURS) =>
  GET(new Request(`http://localhost/x${query}`, { headers: from }), {
    params: Promise.resolve({ tenant, id }),
  });
const AS_SHOW = ["paper", "db", "t1", "p1", { print: false, originalAgain: false }];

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

  it("an original is used up only by a press: HEAD is refused, a prefetch gets nothing", async () => {
    const head = HEAD();
    expect([head.status, head.headers.get("allow")]).toEqual([405, "GET"]);
    for (const early of [
      { "sec-purpose": "prefetch" },
      { "sec-purpose": "prefetch;prerender" },
      { purpose: "prefetch" },
      { "x-purpose": "preview" },
      { "x-moz": "prefetch" },
      { "next-router-prefetch": "1" },
    ] as Record<string, string>[])
      for (const id of ["p1", "sample"]) {
        const sent = await ask(id, "mine", "?print=1", { ...OURS, ...early });
        expect([sent.status, await sent.text()], JSON.stringify(early)).toEqual([204, ""]);
        expect(sent.headers.get("cache-control")).toContain("no-store");
      }
    expect(state.asked).toEqual([]);
  });

  it("a link from elsewhere, or an address typed by hand, is shown and never counted", async () => {
    state.role = "manager";
    for (const site of ["cross-site", "same-site", "none", null])
      for (const query of ["?print=1", "?print=original"]) {
        state.asked = [];
        const sent = await ask("p1", "mine", query, site === null ? {} : { ...OURS, "sec-fetch-site": site });
        expect(sent.status, `${site} ${query}`).toBe(200);
        expect(state.asked, `${site} ${query}`).toEqual([AS_SHOW]);
      }
  });

  it("the save button of Chrome's viewer asks again: that is no press, so it isn't counted", async () => {
    state.role = "manager";
    for (const query of ["?print=1", "?print=original"]) {
      state.asked = [];
      await ask("p1", "mine", query, { ...OURS, "sec-fetch-dest": "empty" });
      expect(state.asked, query).toEqual([AS_SHOW]);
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
    expect(state.asked).toEqual([["sample", "db", "t1", { version: undefined }]]);
    // "Switch papers on" asks for exactly the saved details it stands under.
    await ask("sample", "mine", "?version=v%2B1");
    expect(state.asked[1]).toEqual(["sample", "db", "t1", { version: "v+1" }]);
    for (const [kind, words] of [["tax_id_missing", "taxIdMissing"], ["changed", "changed"]] as const) {
      answer = { kind };
      const no = await ask("sample");
      expect([no.status, await no.text()]).toEqual([409, `Papers.pdf.${words}`]);
    }
    answer = { kind: "details_missing" };
    const sent = await ask("sample");
    expect([sent.status, await sent.text()]).toEqual([409, "Papers.pdf.detailsMissing"]);
  });
});
