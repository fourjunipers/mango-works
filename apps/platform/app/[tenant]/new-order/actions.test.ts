import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NewOrderDraft, PricedDraft } from "@/lib/new-order-draft";

/**
 * New order's server actions (after the Fable review of PR 106): what the
 * server checks whatever the browser sent. The session, the database
 * client and the booking calls are stand-ins; what is asked is whether a
 * draft reaches bookAsStaff() at all, and what comes back when it does not.
 */

const state = vi.hoisted(() => ({
  role: "staff" as string,
  timeZone: "Asia/Bangkok",
  step: 15,
  staffCanChangePrice: true,
  customers: ["00000000-0000-4000-8000-0000000000c1"],
  /** Customer rows with more than an id (merged, anonymised, flagged). */
  rows: {} as Record<string, Record<string, unknown>>,
  /** The database is on main's columns: 42703 for a column of 20270101001600. */
  oldColumns: false,
  /** The read of the flags fails. */
  flagsFail: false,
  rpc: vi.fn(),
  booked: vi.fn(),
  planned: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/session", () => ({
  requireMembership: async () => ({
    membership: { role: state.role, tenant: { id: "t1", slug: "bsr", currency: "THB" } },
  }),
}));
vi.mock("@/lib/order-data", () => ({
  readProductOrders: async () => [],
  readShopOrderSettings: async () => ({
    timeStepMinutes: state.step,
    holdMinutes: 60,
    staffCanChangePrice: state.staffCanChangePrice,
  }),
}));
vi.mock("@/lib/new-order-data", () => ({
  getPriceCheckProducts: async () => [],
  getPriceCheckReads: async () => null,
}));
/** A query builder that answers the table's rows, filtered by the id asked. */
function table(name: string) {
  const filters: Record<string, string> = {};
  let columns = "";
  let ids: string[] | null = null;
  const builder = {
    select: (asked = "") => {
      columns = asked;
      return builder;
    },
    is: () => builder,
    in: (column: string, values: string[]) => {
      ids = values;
      return builder;
    },
    or: () => builder,
    order: () => builder,
    limit: () => builder,
    eq: (column: string, value: string) => {
      filters[column] = value;
      return builder;
    },
    then: (resolve: (v: unknown) => unknown) => {
      if (name === "locations")
        return resolve({ data: [{ timezone: state.timeZone }], error: null });
      if (name === "customers" && state.oldColumns && /merged|anonymised|do_not_rent/.test(columns))
        return resolve({ data: null, error: { code: "42703", message: "no such column" } });
      if (name === "customers" && ids)
        return resolve(
          state.flagsFail
            ? { data: null, error: { code: "57014", message: "timeout Ann" } }
            : { data: ids.flatMap((id) => state.rows[id] ?? []), error: null },
        );
      if (name === "customers" && !filters.id)
        return resolve({
          data: [{ id: "old", full_name: "Old Search", phone: null, email: null }],
          error: null,
        });
      if (name === "customers" && state.rows[filters.id])
        return resolve({ data: [state.rows[filters.id]], error: null });
      if (name === "customers")
        return resolve({
          data: state.customers.includes(filters.id) ? [{ id: filters.id }] : [],
          error: null,
        });
      return resolve({ data: [], error: null });
    },
  };
  return builder;
}
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({ from: table, rpc: state.rpc }),
}));
vi.mock("@/lib/staff-booking", () => ({
  bookAsStaff: state.booked,
  planStaffBooking: state.planned,
  // Marks the client it wraps: create_order goes through the price writer.
  staffCaller: (db: object) => ({ staffCallerOf: db }),
}));

const { addCustomer, findCustomers, findExisting, placeOrder, priceDraft } = await import("./actions");

const KEY = "00000000-0000-4000-8000-0000000000aa";
/**
 * What New order showed for draft() (issue 153): its PricedDraft, sent
 * back with Save. bookAsStaff() is a stand-in here; it compares
 * (lib/coupons.test.ts, tests/db/new-order-shown-total.test.ts).
 */
const SHOWN: PricedDraft = {
  lines: [{ amount: 30000, listPrice: 30000, discount: 0 }],
  total: 30000,
  net: 30000,
  vat: [],
  taxInclusive: true,
  deposit: 0,
  charges: [{ kind: "booking", dueAt: "2026-12-05T03:00:00.000Z", total: 30000, line: null, month: null }],
  coupon: null,
  returning: 0,
};
const draft = (more: Partial<NewOrderDraft> = {}): NewOrderDraft => ({
  channel: "walk_in",
  locationId: "00000000-0000-4000-8000-000000000009",
  customerId: state.customers[0],
  notes: null,
  couponCode: null,
  lines: [
    {
      productId: "00000000-0000-4000-8000-000000000001",
      // 10:00 to 10:00 Bangkok: on any step.
      pickupAt: "2026-12-05T03:00:00.000Z",
      returnAt: "2026-12-06T03:00:00.000Z",
      quantity: 1,
      unitId: null,
      parent: null,
    },
  ],
  ...more,
});

beforeEach(() => {
  state.role = "staff";
  state.step = 15;
  state.staffCanChangePrice = true;
  state.rows = {};
  state.oldColumns = false;
  state.flagsFail = false;
  state.rpc.mockReset();
  state.booked.mockReset();
  state.planned.mockReset();
  state.booked.mockResolvedValue({ ok: true, booking_id: "o1", number: 7, lines: [] });
});

describe("placeOrder()", () => {
  it("books a counter order for owners, managers and staff", async () => {
    for (const role of ["owner", "manager", "staff"]) {
      state.role = role;
      expect(await placeOrder("bsr", draft(), "reserve", KEY, SHOWN)).toEqual({
        ok: true,
        orderId: "o1",
        number: 7,
      });
    }
  });

  it("books through staffCaller(): create_order by the price writer (neon-move-plan.md row 5.3)", async () => {
    await placeOrder("bsr", draft(), "reserve", KEY, SHOWN);
    expect(state.booked).toHaveBeenCalledTimes(1);
    expect(state.booked.mock.calls[0][0]).toEqual({
      staffCallerOf: expect.objectContaining({ from: expect.any(Function) }),
    });
  });

  it("refuses a mechanic or a driver before anything is read or booked", async () => {
    for (const role of ["mechanic", "driver"]) {
      state.role = role;
      expect(await placeOrder("bsr", draft(), "hold", KEY, SHOWN)).toMatchObject({
        ok: false,
        refusal: { reason: "not_allowed" },
      });
    }
    expect(state.booked).not.toHaveBeenCalled();
  });

  it("refuses to reserve without a customer (a hold or a draft needs none)", async () => {
    expect(await placeOrder("bsr", draft({ customerId: null }), "reserve", KEY, SHOWN)).toMatchObject({
      refusal: { reason: "customer_needed" },
    });
    expect(state.booked).not.toHaveBeenCalled();
    expect(await placeOrder("bsr", draft({ customerId: null }), "hold", KEY, SHOWN)).toMatchObject({
      ok: true,
    });
  });

  it("refuses any channel but the counter (a tampered phone order)", async () => {
    const answer = await placeOrder("bsr", draft({ channel: "phone" } as never), "reserve", KEY, SHOWN);
    expect(answer).toMatchObject({ refusal: { reason: "invalid_request" } });
    expect(state.booked).not.toHaveBeenCalled();
  });

  it("refuses another shop's customer in words, never booking", async () => {
    const answer = await placeOrder(
      "bsr",
      draft({ customerId: "00000000-0000-4000-8000-0000000000ff" }),
      "reserve",
      KEY,
      SHOWN,
    );
    expect(answer).toMatchObject({ refusal: { reason: "customer_not_found" } });
    expect(state.booked).not.toHaveBeenCalled();
  });

  it("refuses a time off the shop's step", async () => {
    state.step = 60;
    const off = draft();
    off.lines[0].pickupAt = "2026-12-05T03:15:00.000Z";
    expect(await placeOrder("bsr", off, "reserve", KEY, SHOWN)).toMatchObject({
      refusal: { reason: "off_step" },
    });
  });

  it("answers an error the database raised in words, its own reason when it has one", async () => {
    state.booked.mockRejectedValueOnce(Object.assign(new Error("invalid_charge"), { code: "22023" }));
    expect(await placeOrder("bsr", draft(), "reserve", KEY, SHOWN)).toMatchObject({
      refusal: { reason: "invalid_charge" },
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    state.booked.mockRejectedValueOnce(Object.assign(new Error("boom"), { code: "XX000" }));
    expect(await placeOrder("bsr", draft(), "reserve", KEY, SHOWN)).toMatchObject({
      refusal: { reason: "server_error" },
    });
    logged.mockRestore();
  });
});

// Issue 153: Save sends the figures New order showed. Required: left out,
// or not a PricedDraft for this draft, invalid_request with nothing priced
// or booked; given, bookAsStaff() compares them before create_order().
describe("placeOrder(): the figures shown (issue 153)", () => {
  it("are handed to bookAsStaff() as they were sent", async () => {
    await placeOrder("bsr", draft(), "draft", KEY, SHOWN);
    expect(state.booked.mock.calls[0][2].shown).toEqual(SHOWN);
  });

  it("total_changed from bookAsStaff() is answered in words, nothing booked", async () => {
    state.booked.mockResolvedValueOnce({ ok: false, reason: "total_changed" });
    expect(await placeOrder("bsr", draft(), "hold", KEY, SHOWN)).toMatchObject({
      ok: false,
      refusal: { reason: "total_changed" },
    });
  });

  it("left out or not that shape: invalid_request, never booked", async () => {
    const line = SHOWN.lines[0];
    const charge = SHOWN.charges[0];
    for (const shown of [
      undefined,
      null,
      {},
      { ...SHOWN, total: 300.5 },
      { ...SHOWN, total: -1 },
      { ...SHOWN, net: "30000" },
      { ...SHOWN, deposit: undefined },
      { ...SHOWN, returning: -1 },
      { ...SHOWN, taxInclusive: "yes" },
      // A line for every draft line, no more, no fewer.
      { ...SHOWN, lines: [] },
      { ...SHOWN, lines: [line, line] },
      { ...SHOWN, lines: [{ ...line, discount: 0.5 }] },
      { ...SHOWN, vat: [{ rateBp: 700 }] },
      { ...SHOWN, charges: [] },
      { ...SHOWN, charges: [{ ...charge, kind: "late" }] },
      { ...SHOWN, charges: [{ ...charge, dueAt: "soon" }] },
      { ...SHOWN, charges: [{ ...charge, month: 1.5 }] },
      { ...SHOWN, coupon: { applied: true } },
      { ...SHOWN, coupon: { applied: "yes", amount: 0 } },
    ]) {
      expect(
        await placeOrder("bsr", draft(), "reserve", KEY, shown as never),
        JSON.stringify(shown),
      ).toMatchObject({ ok: false, refusal: { reason: "invalid_request" } });
    }
    expect(state.booked).not.toHaveBeenCalled();
  });

  it("฿0 everywhere, a coupon and a schedule of months are figures", async () => {
    for (const shown of [
      {
        ...SHOWN,
        lines: [{ amount: 0, listPrice: 30000, discount: 30000 }],
        total: 0,
        net: 0,
        charges: [{ ...SHOWN.charges[0], total: 0 }],
      },
      {
        ...SHOWN,
        vat: [{ rateBp: 700, amount: 1963 }],
        coupon: { applied: false, amount: 0 },
        charges: [
          SHOWN.charges[0],
          { kind: "period", dueAt: "2027-01-05T03:00:00.000Z", total: 600000, line: 0, month: 2 },
        ],
      },
    ] as PricedDraft[]) {
      expect(await placeOrder("bsr", draft(), "draft", KEY, shown), JSON.stringify(shown)).toMatchObject({ ok: true });
    }
  });
});

describe("priceDraft()", () => {
  it("prices nothing for a mechanic or a driver", async () => {
    state.role = "driver";
    expect(await priceDraft("bsr", draft())).toEqual({ ok: false, reason: "not_allowed" });
    expect(state.planned).not.toHaveBeenCalled();
  });
});

// A staff price change on New order (§9.2 answer 8; migration
// 20261208000100): checked here before anything is priced or booked, and by
// the database again (store_charges(), price_change_not_allowed).
describe("a staff price change", () => {
  const changed = (price: unknown) => {
    const d = draft();
    d.lines[0].price = price as never;
    return d;
  };

  it("is sent with its reason, trimmed, as the line's price change", async () => {
    expect(
      await placeOrder("bsr", changed({ amount: 80000, reason: "  Long stay " }), "reserve", KEY, SHOWN),
    ).toMatchObject({ ok: true });
    expect(state.booked.mock.calls[0][2].priceChanges).toEqual([
      { line: 0, amount: BigInt(80000), reason: "Long stay" },
    ]);
    // None asked: none sent.
    await placeOrder("bsr", draft(), "reserve", KEY, SHOWN);
    expect(state.booked.mock.calls[1][2]).not.toHaveProperty("priceChanges");
  });

  it("staff with staff_can_change_price off: refused, never priced or booked; owners and managers may", async () => {
    state.staffCanChangePrice = false;
    const asked = changed({ amount: 80000, reason: "Price match" });
    expect(await placeOrder("bsr", asked, "reserve", KEY, SHOWN)).toMatchObject({
      refusal: { reason: "price_change_not_allowed" },
    });
    expect(await priceDraft("bsr", asked)).toEqual({
      ok: false,
      reason: "price_change_not_allowed",
    });
    expect(state.booked).not.toHaveBeenCalled();
    expect(state.planned).not.toHaveBeenCalled();
    for (const role of ["owner", "manager"]) {
      state.role = role;
      expect(await placeOrder("bsr", asked, "reserve", KEY, SHOWN), role).toMatchObject({ ok: true });
    }
  });

  it("the reason is optional (Mark, 4 Dec 2026): none or blank is sent as none", async () => {
    for (const reason of ["", "   "]) {
      state.booked.mockClear();
      expect(
        await placeOrder("bsr", changed({ amount: 80000, reason }), "reserve", KEY, SHOWN),
        JSON.stringify(reason),
      ).toMatchObject({ ok: true });
      expect(state.booked.mock.calls[0][2].priceChanges).toEqual([
        { line: 0, amount: BigInt(80000), reason: "" },
      ]);
    }
  });

  it("refuses a reason over 500 characters or not text, and a price that is not a whole, positive number of minor units", async () => {
    for (const [price, reason] of [
      [{ amount: 80000, reason: "x".repeat(501) }, "invalid_request"],
      [{ amount: 800.5, reason: "Long stay" }, "invalid_request"],
      [{ amount: -1, reason: "Long stay" }, "invalid_request"],
      [{ amount: 80000, reason: 42 }, "invalid_request"],
    ] as const) {
      expect(await placeOrder("bsr", changed(price), "reserve", KEY, SHOWN), JSON.stringify(price)).toMatchObject({
        refusal: { reason },
      });
    }
    expect(state.booked).not.toHaveBeenCalled();
  });
});

describe("customer profiles: the customer on New order", () => {
  const A = "00000000-0000-4000-8000-0000000000a1";
  const B = "00000000-0000-4000-8000-0000000000b1";
  const C = "00000000-0000-4000-8000-0000000000c2";
  const row = (id: string, more: Record<string, unknown> = {}) => ({
    id,
    full_name: "John Smith Demo",
    phone: "+66812345678",
    email: null,
    do_not_rent: false,
    do_not_rent_reason: null,
    merged_into_id: null,
    anonymised_at: null,
    ...more,
  });
  const kept = {
    id: A,
    name: "John Smith Demo",
    phone: "+66812345678",
    email: null,
    doNotRent: true,
    reason: "Unpaid damage",
  };

  it("a customer merged since the page was opened: customer_merged, with the one it became (through a chain), and nothing is priced or booked", async () => {
    state.rows = {
      [C]: row(C, { merged_into_id: B }),
      [B]: row(B, { merged_into_id: A }),
      [A]: row(A, { do_not_rent: true, do_not_rent_reason: "Unpaid damage" }),
    };
    expect(await priceDraft("bsr", draft({ customerId: C }))).toEqual({
      ok: false,
      reason: "customer_merged",
      mergedInto: kept,
    });
    expect(await placeOrder("bsr", draft({ customerId: C }), "reserve", KEY, SHOWN)).toEqual({
      ok: false,
      refusal: { ok: false, reason: "customer_merged", mergedInto: kept },
    });
    expect(state.planned).not.toHaveBeenCalled();
    expect(state.booked).not.toHaveBeenCalled();
  });

  it("a deleted customer: customer_anonymised, also at the end of a merge", async () => {
    state.rows = {
      [B]: row(B, { merged_into_id: A }),
      [A]: row(A, { anonymised_at: "2026-12-22T00:00:00Z" }),
    };
    for (const customerId of [A, B])
      expect(await placeOrder("bsr", draft({ customerId }), "reserve", KEY, SHOWN)).toMatchObject({
        refusal: { reason: "customer_anonymised" },
      });
    expect(state.booked).not.toHaveBeenCalled();
  });

  it("Do not rent warns and never blocks: every way of placing the order is booked", async () => {
    state.rows = { [A]: row(A, { do_not_rent: true, do_not_rent_reason: "x" }) };
    for (const how of ["hold", "draft", "reserve"] as const)
      expect(await placeOrder("bsr", draft({ customerId: A }), how, KEY, SHOWN)).toMatchObject({ ok: true });
    expect(state.booked).toHaveBeenCalledTimes(3);
  });

  it("the search is customer_list()'s, with the flag and its reason on each customer", async () => {
    state.rpc.mockResolvedValue({
      data: { ok: true, rows: [{ ...row(A), do_not_rent: true, do_not_rent_reason: "Unpaid damage" }], next: null },
      error: null,
    });
    expect(await findCustomers("bsr", " 081 234 5678 ")).toEqual([kept]);
    expect(state.rpc).toHaveBeenCalledWith("customer_list", {
      p_tenant_id: "t1",
      p_filters: { q: "081 234 5678", archived: "no", page_size: 8 },
    });
  });

  it("before PR 1's migration: the old search, and an order is priced and booked as today", async () => {
    state.oldColumns = true;
    state.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "no function" } });
    expect(await findCustomers("bsr", "old")).toEqual([
      { id: "old", name: "Old Search", phone: null, email: null, doNotRent: false, reason: null },
    ]);
    expect(await placeOrder("bsr", draft(), "reserve", KEY, SHOWN)).toMatchObject({ ok: true });
    expect(
      await placeOrder("bsr", draft({ customerId: A }), "reserve", KEY, SHOWN),
    ).toMatchObject({ refusal: { reason: "customer_not_found" } });
  });

  const twin = (id: string, more: Record<string, unknown> = {}) => ({
    id,
    full_name: "John Smith Demo",
    phone: "+66812345678",
    email: null,
    archived: false,
    matches: ["phone"],
    ...more,
  });

  it("quick add: possible duplicates come with their flag and reason, in the database's order", async () => {
    state.rows = {
      [A]: row(A, { do_not_rent: true, do_not_rent_reason: "Unpaid damage" }),
      [B]: row(B),
    };
    state.rpc.mockResolvedValue({
      data: { ok: true, rows: [twin(B, { archived: true, matches: ["name"] }), twin(A)] },
      error: null,
    });
    expect(
      await findExisting("bsr", { name: "John", phone: "081 234 5678", email: "" }),
    ).toEqual([
      { ...kept, id: B, doNotRent: false, reason: null, archived: true, matches: ["name"] },
      { ...kept, archived: false, matches: ["phone"] },
    ]);
    expect(state.rpc).toHaveBeenCalledExactlyOnceWith("customer_duplicates", {
      p_tenant_id: "t1",
      p_customer: { full_name: "John", phone: "081 234 5678", email: "" },
    });
  });

  it("quick add: nothing typed, a mechanic or driver, or a database without the function: no hint", async () => {
    expect(await findExisting("bsr", { name: " ", phone: "", email: "" })).toEqual([]);
    for (const role of ["mechanic", "driver"]) {
      state.role = role;
      expect(await findExisting("bsr", { name: "John", phone: "", email: "" })).toEqual([]);
    }
    expect(state.rpc).not.toHaveBeenCalled();
    state.role = "staff";
    state.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "none" } });
    expect(await findExisting("bsr", { name: "John", phone: "", email: "" })).toEqual([]);
  });

  it("quick add: a customer whose flag can't be read is not offered, so no warning is lost", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    state.rpc.mockResolvedValue({ data: { ok: true, rows: [twin(A)] }, error: null });
    state.flagsFail = true;
    expect(await findExisting("bsr", { name: "John", phone: "", email: "" })).toEqual([]);
    expect(JSON.stringify(log.mock.calls)).not.toContain("Ann");
    // Read, but this one is gone from the answer: left out too.
    state.flagsFail = false;
    expect(await findExisting("bsr", { name: "John", phone: "", email: "" })).toEqual([]);
    log.mockRestore();
  });

  it("adding a customer sends what it sent before, and a failure is an answer, never thrown with what was typed", async () => {
    state.rpc.mockResolvedValue({ data: { ok: true, id: A }, error: null });
    expect(await addCustomer("bsr", { name: " Ann ", phone: "", email: "" })).toMatchObject({
      ok: true,
      customer: { id: A, name: "Ann", doNotRent: false },
    });
    expect(state.rpc).toHaveBeenCalledWith("save_customer", {
      p_tenant_id: "t1",
      p_customer: { full_name: "Ann" },
    });
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    state.rpc.mockResolvedValue({
      data: null,
      error: { code: "23514", message: "bad Ann", details: "Failing row (Ann)" },
    });
    expect(await addCustomer("bsr", { name: "Ann", phone: "", email: "" })).toMatchObject({
      ok: false,
      refusal: { reason: "server_error" },
    });
    expect(JSON.stringify(log.mock.calls)).not.toContain("Ann");
    log.mockRestore();
  });
});
