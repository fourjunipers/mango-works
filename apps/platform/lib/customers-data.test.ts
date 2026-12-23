import { beforeEach, expect, it, vi } from "vitest";

/** The order page's one extra select, and the profile's reads, with a stand-in client. */
const state = vi.hoisted(() => ({ answer: {} as unknown, asked: [] as string[] }));
vi.mock("server-only", () => ({}));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({
    from: (table: string) => {
      state.asked.push(table);
      const builder = {
        select: () => builder,
        eq: () => builder,
        order: () => builder,
        range: () => builder,
        then: (resolve: (v: unknown) => unknown) => resolve(state.answer),
      };
      return builder;
    },
    rpc: async () => state.answer,
  }),
}));
const { customerCardProfile, customersReady, readCustomer, readCustomerAudit, readCustomerWarning } = await import("./customers-data");

beforeEach(() => {
  state.asked = [];
});

it("the order page's flag: read in one select; none when the customer is not found", async () => {
  state.answer = { data: [{ do_not_rent: true, do_not_rent_reason: "x" }], error: null };
  expect(await readCustomerWarning("t1", "c1")).toEqual({ doNotRent: true, reason: "x" });
  expect(state.asked).toEqual(["customers"]);
  state.answer = { data: [], error: null };
  expect(await readCustomerWarning("t1", "c1")).toBeNull();
});

it("the order page's card: a flag that couldn't be read is not known, never false", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const href = "/bsr/customers/c1";
  state.answer = { data: [{ do_not_rent: false, do_not_rent_reason: null }], error: null };
  expect(await customerCardProfile("bsr", "t1", "c1")).toEqual({ href, doNotRent: false, reason: null });
  for (const answer of [
    { data: null, error: { code: "57014", message: "timeout" } },
    { data: [], error: null },
  ]) {
    state.answer = answer;
    expect(await customerCardProfile("bsr", "t1", "c1")).toEqual({ href, doNotRent: null, reason: null });
  }
  log.mockRestore();
});

it("before PR 1's migration the order page has no flag and still opens; the customer pages say not available", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  state.answer = { data: null, error: { code: "42703", message: "column do_not_rent does not exist" } };
  expect(await readCustomerWarning("t1", "c1")).toBeNull();
  state.answer = { data: null, error: { code: "PGRST202", message: "no function" } };
  expect(await customersReady("t1")).toEqual({ ok: false, reason: "not_available" });
  expect(await readCustomer("t1", "c1")).toEqual({ ok: false, reason: "not_available" });
  expect(log).not.toHaveBeenCalled();
  log.mockRestore();
});

it("changes that can't be read are null, never thrown, and only the fact is logged", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  state.answer = { data: null, error: { message: "row Somchai" }, count: null };
  expect(await readCustomerAudit("t1", "c1")).toBeNull();
  expect(JSON.stringify(log.mock.calls)).not.toContain("Somchai");
  log.mockRestore();
});
