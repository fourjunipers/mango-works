/** Staff's three presses around the agreement's link: what they ask the database, and what comes back. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ calls: [] as [string, unknown][], answer: {} as { data: unknown; error: unknown }, fresh: [] as string[] }));
vi.mock("next/cache", () => ({ revalidatePath: (path: string) => void world.fresh.push(path) }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock("@/lib/session", () => ({ requireMembership: async () => ({ membership: { tenant: { id: "t1" }, role: "staff" } }) }));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({
    rpc: async (fn: string, args: unknown) => {
      world.calls.push([fn, args]);
      return world.answer;
    },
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
  Object.assign(world, { calls: [], fresh: [], answer: { data: { ok: true }, error: null } });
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
  it("signed meanwhile: said, and the order is read again", async () => {
    world.answer = { data: { ok: false, reason: "signed" }, error: null };
    expect(await withdrawAgreementLink(form({ link: id }))).toEqual({ problem: "signed" });
    expect(world.fresh).toHaveLength(1);
  });
});
