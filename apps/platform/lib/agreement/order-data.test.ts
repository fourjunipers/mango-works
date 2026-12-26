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

const read = (role: "owner" | "manager" | "staff" = "staff") => readOrderAgreements("t1", "11111111-1111-4111-8111-111111111111", role);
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
    expect(await read()).toEqual({
      read: true, agreements: [], refused: "no_customer", noPlate: [], languages: [], nameOnOrder: null, link: null, sends: false, mayErase: false,
    });
  });
  it("the name on the order and the last link go along; a link can be sent only with the server's setting; owners and managers may erase", async () => {
    const link = { id: "l1", state: "open", until: "2026-12-26T03:00:00Z", made_at: "2026-12-25T03:00:00Z", made_by_name: null };
    world.rpc.order_agreements = { data: { ok: true, agreements: [], name_on_order: "Anna Example", link }, error: null };
    expect(await read()).toMatchObject({ nameOnOrder: "Anna Example", link, sends: false });
    vi.stubEnv("AGREEMENT_DB_SECRET", "a1".repeat(32));
    vi.stubEnv("MW_SITE_URL", "https://site.test");
    expect(await read("manager")).toMatchObject({ sends: true, mayErase: true });
    expect(await read("owner")).toMatchObject({ mayErase: true });
    vi.unstubAllEnvs();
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
