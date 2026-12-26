/** Staff's three presses around the agreement's link: what they ask the database, and what comes back. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ calls: [] as [string, unknown][], answer: {} as { data: unknown; error: unknown }, fresh: [] as string[],
  asked: [] as [string, Record<string, string>][], door: {} as { data: unknown; error: unknown },
  read: [] as unknown[], out: {} as { data: unknown; error: unknown },
}));
vi.mock("next/cache", () => ({ revalidatePath: (path: string) => void world.fresh.push(path) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/session", () => ({ requireMembership: async () => ({ membership: { tenant: { id: "t1" }, role: "staff" } }) }));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({
    rpc: async (fn: string, args: unknown) => {
      world.calls.push([fn, args]);
      return world.answer;
    },
    // The bikes of the order that are out now.
    from: (table: string) => {
      const steps: unknown[] = [table];
      world.read.push(steps);
      const query: unknown = new Proxy({}, {
        get: (_, name) =>
          name === "then"
            ? (done: (value: unknown) => void) => done(world.out)
            : (...args: unknown[]) => (steps.push([name, ...args]), query),
      });
      return query;
    },
  }),
}));
vi.mock("@mango/db/public", () => ({
  createPublicClient: () => ({
    schema: () => ({
      rpc: async (fn: string, args: Record<string, string>) => {
        world.asked.push([fn, args]);
        return world.door;
      },
    }),
  }),
}));
const { eraseSigned, makeAgreementLink, withdrawAgreementLink } = await import("./agreement-link-actions");

const id = "11111111-1111-4111-8111-111111111111";
const secret = "a1".repeat(32);
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries({ slug: "shop", order: id, ...fields })) data.set(key, value);
  return data;
};
beforeEach(() => {
  Object.assign(world, {
    calls: [], fresh: [], asked: [], read: [], answer: { data: { ok: true }, error: null },
    door: { data: { ok: false, reason: "over" }, error: null }, out: { data: [], error: null },
  });
  vi.stubEnv("AGREEMENT_DB_SECRET", "b2".repeat(32));
  vi.stubEnv("MW_SITE_URL", "https://site.test");
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("Send to the customer's phone", () => {
  it("answers the link, its secret after the #, this once", async () => {
    world.answer = { data: { ok: true, id: "l1", secret, until: "2026-12-26T03:00:00Z" }, error: null };
    expect(await makeAgreementLink(form({}))).toEqual({ made: { id: "l1", link: `https://site.test/agreement#${secret}`, until: "2026-12-26T03:00:00Z" } });
    expect(world.calls).toEqual([["make_agreement_link", { p_tenant_id: "t1", p_order_id: id }]]);
    expect(world.fresh).toEqual([`/shop/orders/${id}`]);
  });
  it("without the server's setting the database isn't asked: none is made that nobody can open", async () => {
    vi.stubEnv("AGREEMENT_DB_SECRET", "");
    expect(await makeAgreementLink(form({}))).toEqual({ problem: "other" });
    expect(world.calls).toEqual([]);
  });
  it("the database is asked first, once, whether it knows our secret: with no link in the question", async () => {
    await makeAgreementLink(form({}));
    expect(world.asked).toEqual([
      ["show_agreement_link", { p_secret: "b2".repeat(32), p_link: "", p_address: expect.stringMatching(/^[0-9a-f]{64}$/) }],
    ]);
    // Asked too often in an hour, it still knew the secret.
    world.door = { data: { ok: false, reason: "try_later" }, error: null };
    world.answer = { data: { ok: true, id: "l1", secret, until: "2026-12-26T03:00:00Z" }, error: null };
    expect(await makeAgreementLink(form({}))).toHaveProperty("made");
  });
  it("another secret there than here: no link, not set up yet, and the log says why without the secret", async () => {
    world.door = { data: null, error: { code: "42501", message: "agreement_not_allowed" } };
    expect(await makeAgreementLink(form({}))).toEqual({ problem: "not_set_up" });
    expect(world.calls).toEqual([]);
    const log = JSON.stringify(vi.mocked(console.error).mock.calls);
    expect(log).toMatch(/AGREEMENT_DB_SECRET.*server_secrets/);
    expect(log).not.toContain("b2b2");
  });
  it("no answer to that question: no link either, and not called a wrong set-up", async () => {
    world.door = { data: null, error: { code: "57014" } };
    expect(await makeAgreementLink(form({}))).toEqual({ problem: "try_again" });
    world.door = { data: null, error: { code: "PGRST000" } };
    expect(await makeAgreementLink(form({}))).toEqual({ problem: "other" });
    expect(world.calls).toEqual([]);
  });
  it.each([
    [{ ok: false, reason: "pickup_passed" }, "pickup_passed"], [{ ok: false, reason: "too_many_links" }, "too_many_links"],
    [{ ok: false, reason: "try_again" }, "try_again"], [{ ok: false, reason: "not_allowed" }, "not_allowed"],
    [{ ok: false, reason: "no_customer" }, "other"], [{ ok: true, id: "l1", secret: "short", until: "x" }, "other"], [null, "other"],
  ])("%j is %s", async (data, problem) => {
    world.answer = { data, error: null };
    expect(await makeAgreementLink(form({}))).toEqual({ problem });
  });
  it("a busy database is try again; an odd form asks nothing", async () => {
    world.answer = { data: null, error: { code: "57014" } };
    expect(await makeAgreementLink(form({}))).toEqual({ problem: "try_again" });
    world.calls = [];
    expect(await makeAgreementLink(form({ order: "x" }))).toEqual({ problem: "other" });
    expect(world.calls).toEqual([]);
  });
});

describe("Withdraw, and Withdraw and erase", () => {
  it("each names the one thing it is about", async () => {
    expect(await withdrawAgreementLink(form({ link: id }))).toEqual({ ok: true });
    expect(await eraseSigned(form({ agreement: id }))).toEqual({ ok: true });
    expect(world.calls).toEqual([
      ["withdraw_agreement_link", { p_tenant_id: "t1", p_link_id: id }], ["withdraw_agreement", { p_tenant_id: "t1", p_agreement_id: id }],
    ]);
  });
  it("a bike of the order is out: asked a second time, and erased only after that", async () => {
    world.out = { data: [{ id: "r1" }], error: null };
    expect(await eraseSigned(form({ agreement: id }))).toEqual({ bikeOut: true });
    expect(world.calls).toEqual([]);
    // Bikes of this order of this shop, handed over and not back.
    expect(JSON.stringify(world.read)).toBe(JSON.stringify([[
      "rentals", ["select", "id"], ["eq", "tenant_id", "t1"], ["eq", "order_id", id], ["eq", "product_type", "vehicle"],
      ["not", "picked_up_at", "is", null], ["is", "returned_at", null], ["limit", 1],
    ]]));
    expect(await eraseSigned(form({ agreement: id, out: "yes" }))).toEqual({ ok: true });
    expect(world.calls).toHaveLength(1);
  });
  it("whether one is out couldn't be read: nothing is erased", async () => {
    world.out = { data: null, error: { code: "57014" } };
    expect(await eraseSigned(form({ agreement: id }))).toEqual({ problem: "try_again" });
    expect(world.calls).toEqual([]);
  });
  it("signed meanwhile: said, and the order is read again", async () => {
    world.answer = { data: { ok: false, reason: "signed" }, error: null };
    expect(await withdrawAgreementLink(form({ link: id }))).toEqual({ problem: "signed" });
    expect(world.fresh).toHaveLength(1);
  });
});
