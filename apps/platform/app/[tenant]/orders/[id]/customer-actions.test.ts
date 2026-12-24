import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * "Add customer" on the order page: what the server checks before
 * save_order() is called, and what it sends. The session, the database and
 * the order call are stand-ins; the real ones are in
 * tests/db/order-add-customer.test.ts.
 */
const ORDER = "00000000-0000-4000-8000-0000000000a1";
const ANN = "00000000-0000-4000-8000-0000000000c1";
const BEN = "00000000-0000-4000-8000-0000000000c2";

const state = vi.hoisted(() => ({
  role: "staff",
  order: null as null | Record<string, unknown>,
  customers: {} as Record<string, Record<string, unknown>>,
  fails: "",
  call: vi.fn(),
  revalidated: vi.fn(),
  asked: [] as [string, Record<string, string>][],
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: state.revalidated }));
vi.mock("@/lib/session", () => ({
  requireMembership: async () => ({
    membership: { role: state.role, tenant: { id: "t1", slug: "bsr", currency: "THB" } },
  }),
}));
function table(name: string) {
  const filters: Record<string, string> = {};
  const builder = {
    select: () => builder,
    eq: (column: string, value: string) => {
      filters[column] = value;
      return builder;
    },
    then: (resolve: (v: unknown) => unknown) => {
      state.asked.push([name, filters]);
      if (state.fails === name)
        return resolve({ data: null, error: { code: "XX000", message: "boom Ann" } });
      const row = name === "orders" ? state.order : state.customers[filters.id];
      return resolve({ data: row ? [row] : [], error: null });
    },
  };
  return builder;
}
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => ({ from: table }) }));
vi.mock("@/lib/order-calls", async (original) => ({
  ...(await original<typeof import("@/lib/order-calls")>()),
  orderCall: state.call,
}));

const { addOrderCustomer } = await import("./customer-actions");

const person = (id: string, more: object = {}) => ({
  id,
  full_name: "Ann",
  phone: null,
  email: null,
  do_not_rent: false,
  do_not_rent_reason: null,
  merged_into_id: null,
  anonymised_at: null,
  ...more,
});
const refusal = (reason: string) => ({ ok: false, refusal: { reason } });

beforeEach(() => {
  state.role = "staff";
  state.order = { customer_id: null, status: "new" };
  state.customers = { [ANN]: person(ANN), [BEN]: person(BEN, { full_name: "Ben" }) };
  state.fails = "";
  state.asked = [];
  state.call.mockReset().mockResolvedValue({ ok: true });
  state.revalidated.mockReset();
});

describe("addOrderCustomer()", () => {
  it.each(["new", "draft", "booked"])(
    "%s: sends save_order the customer alone, once, for this shop's order",
    async (status) => {
      state.order = { customer_id: null, status };
      expect(await addOrderCustomer("bsr", ORDER, ANN)).toEqual({ ok: true });
      expect(state.call.mock.calls.map(([, fn, args]) => [fn, args])).toEqual([
        ["save_order", { p_tenant_id: "t1", p_order_id: ORDER, p_request: { customer_id: ANN } }],
      ]);
      expect(state.asked[0]).toEqual(["orders", { tenant_id: "t1", id: ORDER }]);
      expect(state.revalidated).toHaveBeenCalledWith(`/bsr/orders/${ORDER}`);
    },
  );

  it("owner, manager and staff may, as in New order; mechanic and driver may not, and nothing is read", async () => {
    for (const role of ["owner", "manager", "staff"]) {
      state.role = role;
      expect(await addOrderCustomer("bsr", ORDER, ANN)).toEqual({ ok: true });
    }
    state.asked = [];
    state.call.mockClear();
    for (const role of ["mechanic", "driver"]) {
      state.role = role;
      expect(await addOrderCustomer("bsr", ORDER, ANN)).toMatchObject(refusal("not_allowed"));
    }
    expect(state.asked).toEqual([]);
    expect(state.call).not.toHaveBeenCalled();
  });

  it("another customer is there already: refused, never sent, the page read anew", async () => {
    state.order = { customer_id: BEN, status: "booked" };
    expect(await addOrderCustomer("bsr", ORDER, ANN)).toMatchObject(refusal("customer_there"));
    expect(state.call).not.toHaveBeenCalled();
    expect(state.revalidated).toHaveBeenCalledWith(`/bsr/orders/${ORDER}`);
  });

  it("the same customer is there already (a second press, a lost answer): done, not sent again", async () => {
    state.order = { customer_id: ANN, status: "booked" };
    expect(await addOrderCustomer("bsr", ORDER, ANN)).toEqual({ ok: true });
    expect(state.call).not.toHaveBeenCalled();
  });

  it.each(["canceled", "archived", "requested"])("%s: refused, never sent", async (status) => {
    state.order = { customer_id: null, status };
    expect(await addOrderCustomer("bsr", ORDER, ANN)).toMatchObject(refusal("order_closed"));
    expect(state.call).not.toHaveBeenCalled();
  });

  it("no such order, or not an id: not_found", async () => {
    state.order = null;
    expect(await addOrderCustomer("bsr", ORDER, ANN)).toMatchObject(refusal("not_found"));
    expect(await addOrderCustomer("bsr", "x", ANN)).toMatchObject(refusal("not_found"));
    expect(state.call).not.toHaveBeenCalled();
  });

  it("no customer, or null to take one off: refused", async () => {
    for (const bad of ["", "x", null, undefined, { id: ANN }])
      expect(await addOrderCustomer("bsr", ORDER, bad as string)).toMatchObject(
        refusal("invalid_request"),
      );
    expect(state.call).not.toHaveBeenCalled();
  });

  it("a merged customer names the one they became; a deleted one is refused", async () => {
    state.customers[ANN] = person(ANN, { merged_into_id: BEN });
    expect(await addOrderCustomer("bsr", ORDER, ANN)).toMatchObject({
      ok: false,
      refusal: { reason: "customer_merged", mergedInto: { id: BEN, name: "Ben" } },
    });
    state.customers[ANN] = person(ANN, { anonymised_at: "2026-12-01T00:00:00Z" });
    expect(await addOrderCustomer("bsr", ORDER, ANN)).toMatchObject(refusal("customer_anonymised"));
    delete state.customers[ANN];
    expect(await addOrderCustomer("bsr", ORDER, ANN)).toMatchObject(refusal("customer_not_found"));
    expect(state.call).not.toHaveBeenCalled();
  });

  it("merged between the check and the save: asked once more, and it names the other", async () => {
    state.call.mockImplementation(async () => {
      state.customers[ANN] = person(ANN, { merged_into_id: BEN });
      return { ok: false, reason: "customer_not_found" };
    });
    expect(await addOrderCustomer("bsr", ORDER, ANN)).toMatchObject({
      refusal: { reason: "customer_merged", mergedInto: { id: BEN } },
    });
  });

  it("'Do not rent' blocks nothing", async () => {
    state.customers[ANN] = person(ANN, { do_not_rent: true, do_not_rent_reason: "Crashed" });
    expect(await addOrderCustomer("bsr", ORDER, ANN)).toEqual({ ok: true });
  });

  it("the database's own refusals come back as they are", async () => {
    for (const reason of ["coupon_used_up", "hold_expired", "try_again", "not_allowed", "no_answer"]) {
      state.call.mockResolvedValue({ ok: false, reason });
      expect(await addOrderCustomer("bsr", ORDER, ANN)).toMatchObject(refusal(reason));
    }
  });

  it("the order or the customer can't be read: server_error, never sent", async () => {
    for (const name of ["orders", "customers"]) {
      state.fails = name;
      expect(await addOrderCustomer("bsr", ORDER, ANN)).toMatchObject(refusal("server_error"));
    }
    expect(state.call).not.toHaveBeenCalled();
  });
});
