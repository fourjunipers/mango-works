/**
 * POST /api/files/[id]/delete: "deleted" only when THIS file went (the review
 * of files-11, 24 Dec 2026, point 3). The file work may hand out other files
 * of the same record; it says which ones it closed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const THIS = "0b0e8f0e-5a57-4b62-9d2e-0a8a3f0c1d11";
const OTHER = "0b0e8f0e-5a57-4b62-9d2e-0a8a3f0c1d12";
const work = vi.hoisted(() => ({ closes: [] as string[], stopped: false }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/files/config", () => ({ filesConfig: () => ({ siteUrl: "https://site.test" }) }));
vi.mock("@/lib/files/requests", () => ({
  answer: (body: unknown, status = 200) => Response.json(body, { status }),
  notHere: () => new Response(null, { status: 404 }),
  fromOurSite: () => true,
  isUuid: () => true,
  shopOf: async () => "shop",
  memberOf: async () => ({ tenantId: "t" }),
  memberDb: async () => ({}),
  serverDb: () => ({}),
  statusOf: () => 503,
}));
vi.mock("@/lib/files/delete", () => ({
  deleteFileByHand: async () => ({ ok: true, changed: true, state: "to_delete", recordKind: "customer", recordId: "c" }),
}));
vi.mock("@/lib/files/work", () => ({
  runFileWork: async (_c: unknown, _f: unknown, _d: unknown, { closed }: { closed?: Set<string> }) => {
    for (const id of work.closes) closed?.add(id);
    const deleted = work.closes.length;
    return { tried: deleted, finished: 0, failed: 0, deleted, stillToDelete: 0, leftAlone: 0, stopped: work.stopped };
  },
}));
const { POST } = await import("../app/api/files/[id]/delete/route");
const press = async () =>
  (await POST(new Request("https://site.test/x", { method: "POST" }), { params: Promise.resolve({ id: THIS }) })).json();

beforeEach(() => Object.assign(work, { closes: [], stopped: false }));

describe("what the delete answers", () => {
  it("only another file of the record went: 'to delete', not 'deleted'", async () => {
    work.closes = [OTHER];
    expect(await press()).toEqual({ ok: true, state: "to_delete" });
  });
  it("this one went: 'deleted', also when the run stopped after it", async () => {
    work.closes = [OTHER, THIS];
    expect(await press()).toEqual({ ok: true, state: "deleted" });
    work.stopped = true;
    expect(await press()).toEqual({ ok: true, state: "deleted" });
  });
  it("nothing went: 'to delete'", async () => {
    expect(await press()).toEqual({ ok: true, state: "to_delete" });
  });
});
