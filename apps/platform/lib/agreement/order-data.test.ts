/** What the order page is told: nothing for a shop without terms, and "not read" only for one that has them. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ versions: {} as object, rpc: {} as Record<string, object> }));
vi.mock("server-only", () => ({}));
vi.mock("react", async (real) => ({ ...(await real<object>()), cache: (fn: unknown) => fn }));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({
    from: () => ({ select: () => ({ eq: () => ({ limit: async () => world.versions }) }) }),
    rpc: async (fn: string) => world.rpc[fn],
  }),
}));
import { offerFixture } from "./fixtures";
import { readOrderAgreements } from "./order-data";

const read = () => readOrderAgreements("t1", "11111111-1111-4111-8111-111111111111");
const failed = { data: null, error: { code: "57014" } };
beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  world.versions = { data: [{ version: 1 }], error: null };
  world.rpc = {
    agreement_offer: { data: { ok: false, reason: "no_customer" }, error: null },
    order_agreements: { data: { ok: true, agreements: [] }, error: null },
  };
});

describe("readOrderAgreements", () => {
  it("terms saved: the agreements, and why none can be given", async () => {
    expect(await read()).toEqual({ read: true, agreements: [], refused: "no_customer", noPlate: [], languages: [] });
  });
  it("which languages the terms have goes along", async () => {
    world.rpc.agreement_offer = { data: { ok: true, ...offerFixture(), customer: {} }, error: null };
    expect(await read()).toMatchObject({ refused: null, languages: ["en", "th"] });
  });
  it("no terms: nothing, also when another read fails", async () => {
    world.versions = { data: [], error: null };
    world.rpc.order_agreements = failed;
    expect(await read()).toBeNull();
  });
  it("the agreements, or whether there are terms, not read: said", async () => {
    world.rpc.order_agreements = failed;
    expect(await read()).toEqual({ read: false });
    world.versions = failed;
    expect(await read()).toEqual({ read: false });
  });
});
