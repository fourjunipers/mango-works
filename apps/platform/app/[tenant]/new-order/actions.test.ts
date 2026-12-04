import { beforeEach, describe, expect, it, vi } from "vitest";
import type { NewOrderDraft } from "@/lib/new-order-draft";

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
  customers: ["00000000-0000-4000-8000-0000000000c1"],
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
    lateReturnGraceMinutes: 60,
  }),
}));
vi.mock("@/lib/new-order-data", () => ({
  getPriceCheckProducts: async () => [],
  getPriceCheckReads: async () => null,
}));
/** A query builder that answers the table's rows, filtered by the id asked. */
function table(name: string) {
  const filters: Record<string, string> = {};
  const builder = {
    select: () => builder,
    eq: (column: string, value: string) => {
      filters[column] = value;
      return builder;
    },
    then: (resolve: (v: unknown) => unknown) => {
      if (name === "locations")
        return resolve({ data: [{ timezone: state.timeZone }], error: null });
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
  createClient: async () => ({ from: table }),
}));
vi.mock("@/lib/staff-booking", () => ({
  bookAsStaff: state.booked,
  planStaffBooking: state.planned,
}));

const { placeOrder, priceDraft } = await import("./actions");

const KEY = "00000000-0000-4000-8000-0000000000aa";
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
  state.booked.mockReset();
  state.planned.mockReset();
  state.booked.mockResolvedValue({ ok: true, booking_id: "o1", number: 7, lines: [] });
});

describe("placeOrder()", () => {
  it("books a counter order for owners, managers and staff", async () => {
    for (const role of ["owner", "manager", "staff"]) {
      state.role = role;
      expect(await placeOrder("bsr", draft(), "reserve", KEY)).toEqual({
        ok: true,
        orderId: "o1",
        number: 7,
      });
    }
  });

  it("refuses a mechanic or a driver before anything is read or booked", async () => {
    for (const role of ["mechanic", "driver"]) {
      state.role = role;
      expect(await placeOrder("bsr", draft(), "hold", KEY)).toMatchObject({
        ok: false,
        refusal: { reason: "not_allowed" },
      });
    }
    expect(state.booked).not.toHaveBeenCalled();
  });

  it("refuses to reserve without a customer (a hold or a draft needs none)", async () => {
    expect(await placeOrder("bsr", draft({ customerId: null }), "reserve", KEY)).toMatchObject({
      refusal: { reason: "customer_needed" },
    });
    expect(state.booked).not.toHaveBeenCalled();
    expect(await placeOrder("bsr", draft({ customerId: null }), "hold", KEY)).toMatchObject({
      ok: true,
    });
  });

  it("refuses any channel but the counter (a tampered phone order)", async () => {
    const answer = await placeOrder("bsr", draft({ channel: "phone" } as never), "reserve", KEY);
    expect(answer).toMatchObject({ refusal: { reason: "invalid_request" } });
    expect(state.booked).not.toHaveBeenCalled();
  });

  it("refuses another shop's customer in words, never booking", async () => {
    const answer = await placeOrder(
      "bsr",
      draft({ customerId: "00000000-0000-4000-8000-0000000000ff" }),
      "reserve",
      KEY,
    );
    expect(answer).toMatchObject({ refusal: { reason: "customer_not_found" } });
    expect(state.booked).not.toHaveBeenCalled();
  });

  it("refuses a time off the shop's step", async () => {
    state.step = 60;
    const off = draft();
    off.lines[0].pickupAt = "2026-12-05T03:15:00.000Z";
    expect(await placeOrder("bsr", off, "reserve", KEY)).toMatchObject({
      refusal: { reason: "off_step" },
    });
  });

  it("answers an error the database raised in words, its own reason when it has one", async () => {
    state.booked.mockRejectedValueOnce(Object.assign(new Error("invalid_charge"), { code: "22023" }));
    expect(await placeOrder("bsr", draft(), "reserve", KEY)).toMatchObject({
      refusal: { reason: "invalid_charge" },
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    state.booked.mockRejectedValueOnce(Object.assign(new Error("boom"), { code: "XX000" }));
    expect(await placeOrder("bsr", draft(), "reserve", KEY)).toMatchObject({
      refusal: { reason: "server_error" },
    });
    logged.mockRestore();
  });
});

describe("priceDraft()", () => {
  it("prices nothing for a mechanic or a driver", async () => {
    state.role = "driver";
    expect(await priceDraft("bsr", draft())).toEqual({ ok: false, reason: "not_allowed" });
    expect(state.planned).not.toHaveBeenCalled();
  });
});
