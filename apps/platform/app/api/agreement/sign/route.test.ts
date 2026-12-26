/**
 * Sign's route: its checks in their order, the body never read before the
 * first three, the cleaning, and what it makes of the database's answers.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { annaDetails, offerFixture, ORDER_ID, PAGE_KEY, signature } from "@/lib/agreement/fixtures";

const world = vi.hoisted(() => ({
  origin: "https://shop.example" as string | null,
  user: { id: "u1", email: undefined } as { id: string; email: string | undefined } | null,
  slugs: ["island-bikes"],
  calls: [] as { fn: string; args: Record<string, unknown> }[],
  result: { data: null as unknown, error: null as { code?: string; message: string } | null },
  throws: false,
  copied: [] as string[][],
}));
vi.mock("@/lib/qr", () => ({ siteOrigin: async () => world.origin }));
vi.mock("@/lib/session", () => ({
  getUser: async () => world.user,
  getMemberships: async () => world.slugs.map((slug) => ({ role: "mechanic", tenant: { id: `tenant-of-${slug}`, slug } })),
}));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      world.calls.push({ fn, args });
      if (world.throws) throw new TypeError("fetch failed");
      return world.result;
    },
  }),
}));
vi.mock("@/lib/files/agreement-copy-soon", () => ({
  copyAgreementSoon: (...ids: string[]) => void world.copied.push(ids),
}));
const { POST } = await import("./route");

const good = () => ({
  shop: "island-bikes", order_id: ORDER_ID, key: PAGE_KEY, version: 3, language: "en", order_hash: "a".repeat(64),
  cover: "no", ticks: [true, true], details: { ...annaDetails } as Record<string, unknown>, strokes: signature as unknown,
});
function request(body: unknown = good(), headers: Record<string, string | null> = {}) {
  const text = typeof body === "string" ? body : JSON.stringify(body);
  const sent = new Headers({ origin: "https://shop.example", "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) });
  for (const [name, value] of Object.entries(headers))
    if (value === null) sent.delete(name);
    else sent.set(name, value);
  const read = vi.fn(async () => text);
  return { headers: sent, text: read, json: read, read } as unknown as Request & { read: typeof read };
}
async function refused(asked: ReturnType<typeof request>, status: number, reason: string) {
  const answer = await POST(asked);
  expect([answer.status, await answer.json()]).toEqual([status, { ok: false, reason }]);
  expect(answer.headers.get("cache-control")).toBe("no-store");
  expect(world.calls).toEqual([]);
}
const signed = { ok: true, id: ORDER_ID, signed_at: "2026-12-25T03:00:00Z", differs: ["email"] };
const lastRequest = () => world.calls.at(-1)!.args.p_request as Record<string, unknown> & { details: Record<string, unknown> };

beforeEach(() => {
  Object.assign(world, {
    origin: "https://shop.example", user: { id: "u1", email: undefined }, slugs: ["island-bikes"], calls: [],
    result: { data: signed, error: null }, throws: false, copied: [],
  });
});

describe("the checks, in their order", () => {
  it("another address, none, or no address set for the site: refused, body not read, even signed out", async () => {
    world.user = null;
    for (const origin of ["https://evil.example", "null", "https://shop.example.evil", null]) {
      const asked = request(good(), { origin });
      await refused(asked, 403, "wrong_address");
      expect(asked.read).not.toHaveBeenCalled();
    }
    world.origin = null;
    for (const origin of ["https://shop.example", "null", null]) {
      const asked = request(good(), { origin });
      await refused(asked, 403, "wrong_address");
      expect(asked.read).not.toHaveBeenCalled();
    }
  });
  it("signed out: 401 before the size is looked at, body not read", async () => {
    world.user = null;
    const asked = request(good(), { "content-length": "999999999" });
    await refused(asked, 401, "signed_out");
    expect(asked.read).not.toHaveBeenCalled();
  });
  it("no length 400, over 128 KB 413, body not read", async () => {
    for (const [length, status, reason] of [
      [null, 400, "bad_input"], ["x", 400, "bad_input"], ["0", 400, "bad_input"], ["-5", 400, "bad_input"], ["131073", 413, "too_big"],
    ] as const) {
      const asked = request(good(), { "content-length": length });
      await refused(asked, status, reason);
      expect(asked.read).not.toHaveBeenCalled();
    }
    expect((await POST(request(good(), { "content-length": "131072" }))).status).toBe(200);
  });
  it("not JSON, or not our page's request: 400", async () => {
    await refused(request("{"), 400, "bad_input");
    await refused(request(good(), { "content-type": "text/plain" }), 400, "bad_input");
    for (const wrong of [
      null, [], "x", { ...good(), customer_id: ORDER_ID }, { ...good(), key: "x" }, { ...good(), order_id: 5 }, { ...good(), shop: "../x" },
      { ...good(), version: "3" }, { ...good(), version: 1.5 }, { ...good(), language: "de" }, { ...good(), order_hash: "\u0000" },
      { ...good(), cover: "maybe" }, { ...good(), ticks: "x" }, { ...good(), ticks: ["\u0000"] }, { ...good(), strokes: {} },
      { ...good(), strokes: [["\u0000"]] }, { ...good(), details: [] }, { ...good(), details: { ...annaDetails, passport: "1" } },
      { ...good(), details: { ...annaDetails, name: 5 } }, Object.fromEntries(Object.entries(good()).filter(([key]) => key !== "cover")),
    ])
      await refused(request(wrong), 400, "bad_input");
  });
  it("a shop the person isn't in: 403; the role is the database's to judge", async () => {
    world.slugs = ["another"];
    await refused(request(), 403, "not_allowed");
    world.slugs = ["island-bikes"];
    world.result = { data: { ok: false, reason: "not_allowed" }, error: null };
    const answer = await POST(request());
    expect([answer.status, await answer.json()]).toEqual([403, { ok: false, reason: "not_allowed" }]);
  });
});

describe("what is sent on", () => {
  it("the page's request without the shop, as the signed-in person", async () => {
    const answer = await POST(request());
    expect([answer.status, await answer.json()]).toEqual([200, { ok: true, id: ORDER_ID, differs: ["email"] }]);
    const rest = Object.fromEntries(Object.entries(good()).filter(([key]) => key !== "shop"));
    expect(world.calls).toEqual([{ fn: "sign_agreement", args: { p_tenant_id: "tenant-of-island-bikes", p_request: rest } }]);
  });
  it("cleaned: NUL, direction signs, the hyphen that never breaks, tabs and line breaks", async () => {
    await POST(request({
      ...good(),
      details: { name: "Anna\u0000\tBerg\u202e", nationality: "SE", phone: "081\u2011234\u20115678", email: " ", address: "Beach\u200b Hotel\r\nRoom 12\u20113" },
    }));
    expect(lastRequest().details).toEqual({ name: "Anna Berg", nationality: "SE", phone: "081-234-5678", email: " ", address: "Beach Hotel\nRoom 12-3" });
    expect(JSON.stringify(lastRequest())).not.toContain("\\u0000");
  });
  it("a letter that can't be printed: field and letters, and the database isn't asked", async () => {
    const answer = await POST(request({ ...good(), details: { ...annaDetails, name: "Жanna" } }));
    expect([answer.status, await answer.json()]).toEqual([200, { ok: false, reason: "invalid", field: "name", why: "letters", letters: ["Ж"] }]);
    expect(world.calls).toEqual([]);
  });
});

describe("the database's answers", () => {
  const answered = async (data: unknown, error: typeof world.result.error = null) => {
    world.result = { data, error };
    const answer = await POST(request());
    return [answer.status, await answer.json()];
  };
  it("refusals go on; new terms bring the offer, without the shop's record of the customer", async () => {
    const offer = { ok: true, ...offerFixture(), customer: annaDetails };
    expect(await answered({ ok: false, reason: "terms_changed", offer })).toEqual([200, { ok: false, reason: "terms_changed", offer: offerFixture() }]);
    expect(await answered({ ok: false, reason: "order_changed", offer })).toEqual([200, { ok: false, reason: "order_changed" }]);
    // Without an offer it means one thing: the order's hold ran out.
    expect(await answered({ ok: false, reason: "order_changed" })).toEqual([200, { ok: false, reason: "hold_expired" }]);
    expect(await answered({ ok: false, reason: "invalid", field: "email", why: "form" })).toEqual([200, { ok: false, reason: "invalid", field: "email", why: "form" }]);
    for (const reason of ["key_used", "order_canceled", "try_again"]) expect(await answered({ ok: false, reason })).toEqual([200, { ok: false, reason }]);
  });
  it("errors that surely wrote nothing", async () => {
    for (const code of ["55P03", "57014", "40P01"]) expect(await answered(null, { code, message: "m" }), code).toEqual([200, { ok: false, reason: "try_again" }]);
    for (const code of ["22023", "22P05"]) expect(await answered(null, { code, message: "m" }), code).toEqual([400, { ok: false, reason: "bad_input" }]);
    expect(await answered(null, { code: "42501", message: "m" })).toEqual([401, { ok: false, reason: "signed_out" }]);
  });
  it("any other error, or none at all: 503, not known; no typed word in our log", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await answered(null, { code: "XX000", message: "Anna Berg" })).toEqual([503, { ok: false, reason: "not_known" }]);
    expect(await answered("??")).toEqual([503, { ok: false, reason: "not_known" }]);
    world.throws = true;
    expect(await answered(null)).toEqual([503, { ok: false, reason: "not_known" }]);
    expect(JSON.stringify(log.mock.calls)).not.toContain("Anna");
    log.mockRestore();
  });
});

describe("the copy for the shop's own Drive", () => {
  it("a signed one is handed over, by its shop and id; anything else is not", async () => {
    expect((await POST(request())).status).toBe(200);
    expect(world.copied).toEqual([["tenant-of-island-bikes", ORDER_ID]]);
    for (const result of [
      { data: { ok: false, reason: "changed" }, error: null },
      { data: null, error: { code: "57014", message: "m" } },
    ]) {
      world.result = result;
      await POST(request());
    }
    expect(world.copied).toHaveLength(1);
  });
});
