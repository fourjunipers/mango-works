import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The order page's changes take a time staff picked as it is (Mark, 3 Dec
 * 2026, re-check of PR 106): a shop that went from a 30-minute step to an
 * hour still extends, moves or corrects an order made on the half hour.
 * New order's own action keeps the step (new-order/actions.test.ts). The
 * session, the database and the builders are stand-ins: what is asked is
 * whether the time reaches the builder and the order function.
 */

const state = vi.hoisted(() => ({
  extension: vi.fn(),
  editReturn: vi.fn(),
  reprice: vi.fn(),
  call: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/session", () => ({
  requireMembership: async () => ({
    membership: { role: "staff", tenant: { id: "t1", slug: "bsr", currency: "THB" } },
  }),
}));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/order-data", () => ({ readProductOrders: async () => [] }));
vi.mock("@/lib/new-order-data", () => ({
  getPriceCheckProducts: async () => [],
  getPriceCheckReads: async () => null,
}));
vi.mock("@/lib/order-calls", async (original) => ({
  ...(await original<typeof import("@/lib/order-calls")>()),
  orderCall: state.call,
}));
vi.mock("@/lib/order-changes", () => ({
  // An order booked on the half hour; the shop's step is now an hour.
  changeContext: async () => ({
    db: {},
    tenantId: "t1",
    orderId: ORDER,
    timeZone: "Asia/Bangkok",
    now: new Date(),
    read: { settings: { time_step_minutes: 60 } },
    rentals: [
      {
        id: RENTAL,
        starts_at: "2026-12-05T02:30:00.000Z",
        ends_at: "2026-12-06T02:30:00.000Z",
        returned_at: null,
      },
    ],
  }),
  extensionFor: state.extension,
  editReturnFor: state.editReturn,
  repriceBooking: state.reprice,
}));

const ORDER = "00000000-0000-4000-8000-0000000000a1";
const RENTAL = "00000000-0000-4000-8000-0000000000b1";
// 10:30 Bangkok on the 7th: on the old 30-minute step, off the hour.
const HALF_PAST = "2026-12-07T03:30:00.000Z";

const actions = await import("./change-actions");

beforeEach(() => {
  state.extension.mockReset().mockResolvedValue({
    ok: true,
    preview: { total: 100 },
    request: { ends_at: HALF_PAST },
  });
  state.editReturn.mockReset().mockResolvedValue({
    ok: true,
    preview: { late: false },
    request: { returned_at: HALF_PAST },
  });
  state.reprice.mockReset().mockResolvedValue({
    ok: true,
    repriced: { replace: [], charges: [], total: 100, was: 90 },
  });
  state.call.mockReset().mockResolvedValue({ ok: true });
});

describe("the order page's changes after the shop changed its step (30 to 60 minutes)", () => {
  it("extend: previewed and sent to half past", async () => {
    expect(await actions.previewExtend("bsr", ORDER, RENTAL, HALF_PAST)).toMatchObject({ ok: true });
    expect(await actions.extendRental("bsr", ORDER, RENTAL, HALF_PAST)).toEqual({ ok: true });
    expect(state.extension).toHaveBeenLastCalledWith(expect.anything(), RENTAL, new Date(HALF_PAST));
    expect(state.call).toHaveBeenCalledWith(expect.anything(), "extend_rental", expect.anything());
  });

  it("change dates: previewed and sent to half past", async () => {
    const asked = [{ rentalId: RENTAL, startsAt: "2026-12-05T02:30:00.000Z", endsAt: HALF_PAST }];
    expect(await actions.previewChangeDates("bsr", ORDER, asked)).toMatchObject({ ok: true });
    expect(await actions.changeDates("bsr", ORDER, asked)).toEqual({ ok: true });
    expect(state.call).toHaveBeenCalledWith(expect.anything(), "change_rental_dates", expect.anything());
  });

  it("edit the return time: previewed and sent at half past", async () => {
    expect(
      await actions.previewEditReturn("bsr", ORDER, RENTAL, HALF_PAST, false),
    ).toMatchObject({ ok: true });
    expect(
      await actions.editReturnTime("bsr", ORDER, RENTAL, HALF_PAST, "Came back then", null),
    ).toEqual({ ok: true });
    expect(state.call).toHaveBeenCalledWith(expect.anything(), "edit_return_time", expect.anything());
  });
});
