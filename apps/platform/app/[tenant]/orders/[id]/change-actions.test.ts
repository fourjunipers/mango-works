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
  changeLate: vi.fn(),
  addition: vi.fn(),
  reprice: vi.fn(),
  swap: vi.fn(),
  call: vi.fn(),
  /** The rental's pickup, as the database recorded it. */
  pickedUp: null as string | null,
  /** Its live reservation's state. */
  reservation: "out",
  /** What product_orders() answers (the booking in the way). */
  productOrders: [] as unknown[],
  productOrdersAsked: [] as unknown[][],
}));

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/session", () => ({
  requireMembership: async () => ({
    membership: { role: "staff", tenant: { id: "t1", slug: "bsr", currency: "THB" } },
  }),
}));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/order-data", () => ({
  readProductOrders: async (...args: unknown[]) => {
    state.productOrdersAsked.push(args);
    return state.productOrders;
  },
}));
vi.mock("@/lib/new-order-data", () => ({
  getPriceCheckProducts: async () => [],
  getPriceCheckReads: async () => null,
}));
vi.mock("@/lib/order-calls", async (original) => ({
  ...(await original<typeof import("@/lib/order-calls")>()),
  orderCall: state.call,
}));
vi.mock("@/lib/order-changes", async (original) => ({
  // The real "now" of a change (nowFor()): what the swap test checks.
  nowFor: (await original<typeof import("@/lib/order-changes")>()).nowFor,
  // An order booked on the half hour; the shop's step is now an hour.
  changeContext: async () => ({
    db: {},
    tenantId: "t1",
    orderId: ORDER,
    timeZone: "Asia/Bangkok",
    now: new Date(),
    read: { settings: { time_step_minutes: 60 }, order: { status: "booked" } },
    rentals: [
      {
        id: RENTAL,
        parent_rental_id: null,
        product_id: "00000000-0000-4000-8000-0000000000d1",
        product_type: "vehicle",
        status: "booked",
        starts_at: "2026-12-05T02:30:00.000Z",
        ends_at: "2026-12-06T02:30:00.000Z",
        picked_up_at: state.pickedUp,
        returned_at: null,
      },
    ],
    // The bike was moved to another product after booking: the reservation
    // names the product it is on now (move_unit() takes it along).
    reservations: [
      {
        id: "res-1",
        rental_id: RENTAL,
        state: state.reservation,
        product_id: "00000000-0000-4000-8000-0000000000d2",
        location_id: "00000000-0000-4000-8000-0000000000f1",
      },
    ],
  }),
  swapFor: state.swap,
  extensionFor: state.extension,
  editReturnFor: state.editReturn,
  changeLateFor: state.changeLate,
  additionFor: state.addition,
  repriceBooking: state.reprice,
}));

const ORDER = "00000000-0000-4000-8000-0000000000a1";
const RENTAL = "00000000-0000-4000-8000-0000000000b1";
// 10:30 Bangkok on the 7th: on the old 30-minute step, off the hour.
const HALF_PAST = "2026-12-07T03:30:00.000Z";
// What the dialogs showed (issue 230): the default re-price's figures.
const SHOWN = { total: 100, was: 90 };
const SHOWN_COUPON = { total: 100, was: 90, applied: false };
// What the other dialogs showed (issue 234), as the stand-in builders price.
const SHOWN_EXTEND = { periods: [100], total: 100 };
const SHOWN_RETURN = { amount: null, difference: null };
const SHOWN_LATE = { current: 30000, amount: 15000, difference: null };

const actions = await import("./change-actions");

beforeEach(() => {
  state.extension.mockReset().mockResolvedValue({
    ok: true,
    preview: { periods: [{ start: HALF_PAST, end: HALF_PAST, total: 100 }], total: 100 },
    request: { ends_at: HALF_PAST },
  });
  state.editReturn.mockReset().mockResolvedValue({
    ok: true,
    preview: { late: false, amount: null, difference: null },
    request: { returned_at: HALF_PAST },
  });
  state.changeLate.mockReset().mockImplementation(async (_ctx, _rental, change) => ({
    ok: true,
    preview: { current: 30000, max: 30000, amount: change ? change.amount : null, difference: null },
    request: change ? { was_amount: 30000, late_charge: {} } : null,
  }));
  state.addition.mockReset().mockResolvedValue({
    ok: true,
    lines: [],
    charge: { kind: "addition" },
    total: 60000,
    deposit: 100000,
  });
  state.reprice.mockReset().mockResolvedValue({
    ok: true,
    repriced: { replace: [], charges: [], total: 100, was: 90, pricedAs: "draft" },
  });
  state.call.mockReset().mockResolvedValue({ ok: true });
});

describe("the order page's changes after the shop changed its step (30 to 60 minutes)", () => {
  it("extend: previewed and sent to half past", async () => {
    expect(await actions.previewExtend("bsr", ORDER, RENTAL, HALF_PAST)).toMatchObject({ ok: true });
    expect(await actions.extendRental("bsr", ORDER, RENTAL, HALF_PAST, SHOWN_EXTEND)).toEqual({ ok: true });
    expect(state.extension).toHaveBeenLastCalledWith(expect.anything(), RENTAL, new Date(HALF_PAST));
    expect(state.call).toHaveBeenCalledWith(expect.anything(), "extend_rental", expect.anything());
  });

  it("change dates: previewed and sent to half past", async () => {
    const asked = [{ rentalId: RENTAL, startsAt: "2026-12-05T02:30:00.000Z", endsAt: HALF_PAST }];
    expect(await actions.previewChangeDates("bsr", ORDER, asked)).toMatchObject({ ok: true });
    expect(await actions.changeDates("bsr", ORDER, asked, undefined, "draft", SHOWN)).toEqual({ ok: true });
    expect(state.call).toHaveBeenCalledWith(expect.anything(), "change_rental_dates", expect.anything());
  });

  it("edit the return time: previewed and sent at half past", async () => {
    expect(
      await actions.previewEditReturn("bsr", ORDER, RENTAL, HALF_PAST, false),
    ).toMatchObject({ ok: true });
    expect(
      await actions.editReturnTime("bsr", ORDER, RENTAL, HALF_PAST, "Came back then", null, SHOWN_RETURN),
    ).toEqual({ ok: true });
    expect(state.call).toHaveBeenCalledWith(expect.anything(), "edit_return_time", expect.anything());
  });
});

// CR3b (issue 151): the late charge's price, at the same return time.
describe("Change late charge", () => {
  it("previewed with nothing typed and with an amount; saved through change_late_charge()", async () => {
    expect(await actions.previewChangeLate("bsr", ORDER, RENTAL, null)).toMatchObject({
      ok: true,
      preview: { current: 30000, max: 30000, amount: null },
    });
    expect(state.changeLate).toHaveBeenLastCalledWith(expect.anything(), RENTAL, null);
    expect(await actions.previewChangeLate("bsr", ORDER, RENTAL, 15000)).toMatchObject({
      ok: true,
      preview: { amount: 15000 },
    });
    expect(state.call).not.toHaveBeenCalled();
    expect(await actions.changeLateCharge("bsr", ORDER, RENTAL, 15000, "  Agreed  ", SHOWN_LATE)).toEqual({ ok: true });
    expect(state.changeLate).toHaveBeenLastCalledWith(expect.anything(), RENTAL, {
      amount: 15000,
      reason: "Agreed",
    });
    expect(state.call).toHaveBeenCalledWith(
      expect.anything(),
      "change_late_charge",
      expect.objectContaining({ p_rental_id: RENTAL, p_request: { was_amount: 30000, late_charge: {} } }),
    );
  });

  it("an amount that is no whole number of minor units, or below 0, is refused before anything is read", async () => {
    for (const amount of [-1, 1.5, Number.NaN])
      expect(await actions.changeLateCharge("bsr", ORDER, RENTAL, amount, "", SHOWN_LATE)).toMatchObject({ ok: false });
    expect(await actions.previewChangeLate("bsr", ORDER, RENTAL, -1)).toMatchObject({ ok: false });
    expect(state.changeLate).not.toHaveBeenCalled();
    expect(state.call).not.toHaveBeenCalled();
  });

  it("the builder's refusal is answered in words and nothing is sent", async () => {
    state.changeLate.mockResolvedValue({ ok: false, reason: "price_too_high" });
    expect(await actions.changeLateCharge("bsr", ORDER, RENTAL, 99900, "", SHOWN_LATE)).toMatchObject({
      ok: false,
      refusal: { reason: "price_too_high" },
    });
    expect(state.call).not.toHaveBeenCalled();
  });
});

// Review of PR 106 (recorded for this follow-up): the swap is priced and
// sent at this server's clock less the 30-second margin (nowSent()), never
// before the rental's pickup (nowFor()); swap_rental_unit() checks that the
// new period starts at the time it records, and refuses a time in its own
// future. Asked at the action, so a swap action that priced at the bare
// clock (or any other time) is caught.
describe("a swap's time", () => {
  const NOW = Date.parse("2026-12-05T08:00:00.000Z");
  const UNIT = "00000000-0000-4000-8000-0000000000c1";
  const choice = {
    unitId: UNIT,
    option: "remainder" as const,
    leftover: "credit" as const,
    repair: false,
  };

  it("is this server's clock less the margin, and the same time reaches swap_rental_unit", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    try {
      state.pickedUp = "2026-12-05T02:30:00.000Z";
      state.swap.mockReset().mockResolvedValue({
        ok: true,
        preview: {},
        request: { at: "as built" },
      });
      expect(await actions.swapRental("bsr", ORDER, RENTAL, choice)).toEqual({
        ok: true,
        refundDue: 0,
      });
      expect(state.swap).toHaveBeenCalledWith(
        expect.anything(),
        RENTAL,
        new Date(NOW - 30_000),
        expect.objectContaining({ unitId: UNIT }),
      );
      expect(state.call).toHaveBeenCalledWith(
        expect.anything(),
        "swap_rental_unit",
        expect.objectContaining({ p_request: { at: "as built" } }),
      );
    } finally {
      vi.useRealTimers();
      state.pickedUp = null;
    }
  });

  it("is never before the pickup: picked up ten seconds ago, the next millisecond after it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    try {
      state.pickedUp = new Date(NOW - 10_000).toISOString();
      state.swap.mockReset().mockResolvedValue({ ok: true, preview: {}, request: {} });
      await actions.swapRental("bsr", ORDER, RENTAL, choice);
      expect(state.swap.mock.calls[0][2]).toEqual(new Date(NOW - 10_000 + 1));
    } finally {
      vi.useRealTimers();
      state.pickedUp = null;
    }
  });
});

// Change bike before pickup (assign_order_units()): a bike another booking
// holds is refused with that booking in words, as New order says it.
describe("assigning a bike", () => {
  const BIKE = "00000000-0000-4000-8000-0000000000e1";

  it("sends the bike named, or null to fill a shortage; a taken one is said with the booking in the way", async () => {
    state.reservation = "reserved";
    try {
      expect(await actions.assignUnit("bsr", ORDER, RENTAL, BIKE)).toEqual({ ok: true });
      expect(state.call).toHaveBeenLastCalledWith(expect.anything(), "assign_order_units", {
        p_tenant_id: "t1",
        p_order_id: ORDER,
        p_rental_id: RENTAL,
        p_unit_ids: [BIKE],
      });
      await actions.assignUnit("bsr", ORDER, RENTAL, null);
      expect(state.call.mock.lastCall?.[2]).toMatchObject({ p_unit_ids: null });
      state.call.mockResolvedValue({ ok: false, reason: "unit_taken" });
      state.productOrders = [
        {
          order_id: "o-other",
          number: 12,
          pickup_at: "2026-12-05T03:00:00.000Z",
          return_at: "2026-12-08T03:00:00.000Z",
          units: [{ unit_id: BIKE }],
        },
        {
          order_id: "o-earlier",
          number: 11,
          pickup_at: "2026-12-04T03:00:00.000Z",
          return_at: "2026-12-05T03:00:00.000Z",
          units: [{ unit_id: "00000000-0000-4000-8000-0000000000e2" }],
        },
      ];
      expect(await actions.assignUnit("bsr", ORDER, RENTAL, BIKE)).toMatchObject({
        ok: false,
        refusal: { reason: "unit_taken" },
        // The booking holding that bike, not the first by pickup.
        overlap: { orderId: "o-other", number: 12 },
      });
      // Looked up on the reservation's product, not the rental's as booked
      // (review of PR 110).
      expect(state.productOrdersAsked.at(-1)?.[1]).toBe("00000000-0000-4000-8000-0000000000d2");
    } finally {
      state.reservation = "out";
      state.productOrders = [];
    }
  });

  it("out with its bike (a swap's job) or a bad id: refused before the database is asked", async () => {
    expect(await actions.assignUnit("bsr", ORDER, RENTAL, "00000000-0000-4000-8000-0000000000e1")).toMatchObject({
      refusal: { reason: "not_assignable" },
    });
    state.reservation = "reserved";
    try {
      expect(await actions.assignUnit("bsr", ORDER, RENTAL, "not-a-uuid")).toMatchObject({
        refusal: { reason: "invalid_request" },
      });
    } finally {
      state.reservation = "out";
    }
    expect(state.call).not.toHaveBeenCalled();
  });
});

// Issue 133: each booking edit names the status it was priced under. The
// preview says it; the dialog sends it back on Confirm; the action prices
// again and refuses status_changed, sending nothing, when its own price was
// worked out under another status (window (a): between the preview and
// Confirm). It sends its own (window (b): the database checks it).
describe("issue 133: the status an edit was priced under", () => {
  const asked = [{ rentalId: RENTAL, startsAt: "2026-12-05T02:30:00.000Z", endsAt: HALF_PAST }];
  const sent = () => state.call.mock.lastCall?.[2] as { p_request: Record<string, unknown> };

  it("the previews say how they priced", async () => {
    expect(await actions.previewChangeDates("bsr", ORDER, asked)).toMatchObject({ ok: true, pricedAs: "draft" });
    state.reprice.mockResolvedValue({
      ok: true,
      repriced: { replace: [], charges: [], total: 100, was: 90, pricedAs: "booked" },
    });
    expect(await actions.previewCoupon("bsr", ORDER, "TEN")).toMatchObject({ ok: true, pricedAs: "booked" });
    expect(state.call).not.toHaveBeenCalled();
  });

  it("change dates, cancel a rental and the coupon send priced_as as the action priced it", async () => {
    expect(await actions.changeDates("bsr", ORDER, asked, undefined, "draft", SHOWN)).toEqual({ ok: true });
    expect(state.call.mock.lastCall?.[1]).toBe("change_rental_dates");
    expect(sent().p_request).toMatchObject({ priced_as: "draft" });

    state.reprice.mockResolvedValue({
      ok: true,
      repriced: { replace: [], charges: [], total: 100, was: 90, pricedAs: "booked" },
    });
    expect(await actions.cancelRental("bsr", ORDER, RENTAL)).toEqual({ ok: true });
    expect(state.call.mock.lastCall?.[1]).toBe("cancel_rental");
    expect(sent().p_request).toMatchObject({ priced_as: "booked" });

    expect(await actions.swapCoupon("bsr", ORDER, "TEN", "booked", SHOWN_COUPON)).toEqual({ ok: true });
    expect(state.call.mock.lastCall?.[1]).toBe("swap_order_coupon");
    expect(sent().p_request).toMatchObject({ priced_as: "booked" });
  });

  it("the order was reserved (or held, or put back to a draft) after the preview: status_changed, nothing sent", async () => {
    // Shown as a draft; priced again at Confirm as booked.
    state.reprice.mockResolvedValue({
      ok: true,
      repriced: { replace: [], charges: [], total: 100, was: 90, pricedAs: "booked" },
    });
    expect(await actions.changeDates("bsr", ORDER, asked, undefined, "draft", SHOWN)).toMatchObject({
      ok: false,
      refusal: { reason: "status_changed" },
    });
    expect(await actions.swapCoupon("bsr", ORDER, "TEN", "draft", SHOWN_COUPON)).toMatchObject({
      ok: false,
      refusal: { reason: "status_changed" },
    });
    // And the mirror: shown as booked, a draft at Confirm.
    state.reprice.mockResolvedValue({
      ok: true,
      repriced: { replace: [], charges: [], total: 100, was: 90, pricedAs: "draft" },
    });
    expect(await actions.changeDates("bsr", ORDER, asked, undefined, "booked", SHOWN)).toMatchObject({
      ok: false,
      refusal: { reason: "status_changed" },
    });
    expect(state.call).not.toHaveBeenCalled();
  });

  it("the database's own status_changed comes back as it was given", async () => {
    state.call.mockResolvedValue({ ok: false, reason: "status_changed" });
    expect(await actions.cancelRental("bsr", ORDER, RENTAL)).toMatchObject({
      ok: false,
      refusal: { reason: "status_changed" },
    });
  });
});

// Issue 230: Confirm compares the figures the dialog showed with what it
// prices again, to the satang, and refuses total_changed with nothing sent
// when they differ (prices, season rules, coupons or settings changed
// between the preview and Confirm). Change dates: total and was. The
// coupon: total, was and whether the coupon applied. Checked after the
// status (issue 133).
describe("issue 230: the figures an edit was shown with", () => {
  const asked = [{ rentalId: RENTAL, startsAt: "2026-12-05T02:30:00.000Z", endsAt: HALF_PAST }];
  const sent = () => state.call.mock.lastCall?.[2] as { p_request: Record<string, unknown> };
  const repriced = (over: Record<string, unknown>) =>
    state.reprice.mockResolvedValue({
      ok: true,
      repriced: { replace: [], charges: [], total: 100, was: 90, pricedAs: "draft", ...over },
    });
  const refusedWith = (reason: string) => ({ ok: false, refusal: { reason } });

  it("change dates shown as priced: sent, the request as before", async () => {
    expect(await actions.changeDates("bsr", ORDER, asked, undefined, "draft", SHOWN)).toEqual({ ok: true });
    expect(state.call.mock.lastCall?.[1]).toBe("change_rental_dates");
    expect(Object.keys(sent().p_request).sort()).toEqual(["charges", "priced_as", "rentals", "replace"]);
  });

  it("change dates: the total one satang off what Confirm prices: total_changed, nothing sent", async () => {
    repriced({ total: 101 });
    expect(await actions.changeDates("bsr", ORDER, asked, undefined, "draft", SHOWN)).toMatchObject(
      refusedWith("total_changed"),
    );
    expect(state.call).not.toHaveBeenCalled();
  });

  it("change dates: the same total, the charges it replaces came to another figure (was): total_changed, nothing sent", async () => {
    repriced({ was: 89 });
    expect(await actions.changeDates("bsr", ORDER, asked, undefined, "draft", SHOWN)).toMatchObject(
      refusedWith("total_changed"),
    );
    expect(state.call).not.toHaveBeenCalled();
  });

  it("the coupon: the total off: total_changed, nothing sent", async () => {
    repriced({ total: 99, pricedAs: "booked" });
    expect(await actions.swapCoupon("bsr", ORDER, "TEN", "booked", SHOWN_COUPON)).toMatchObject(
      refusedWith("total_changed"),
    );
    expect(state.call).not.toHaveBeenCalled();
  });

  it("the coupon: the same total, shown applied and not applied at Confirm (C2): total_changed, nothing sent", async () => {
    repriced({ pricedAs: "booked", coupon: null });
    expect(
      await actions.swapCoupon("bsr", ORDER, "TEN", "booked", { ...SHOWN_COUPON, applied: true }),
    ).toMatchObject(refusedWith("total_changed"));
    // And the mirror: shown not applied, applied at Confirm.
    repriced({ pricedAs: "booked", coupon: { coupon_id: "c1", amount: "1000" } });
    expect(await actions.swapCoupon("bsr", ORDER, "TEN", "booked", SHOWN_COUPON)).toMatchObject(
      refusedWith("total_changed"),
    );
    expect(state.call).not.toHaveBeenCalled();
  });

  it("the coupon shown as priced: sent", async () => {
    repriced({ pricedAs: "booked", coupon: { coupon_id: "c1", amount: "1000" } });
    expect(
      await actions.swapCoupon("bsr", ORDER, "TEN", "booked", { ...SHOWN_COUPON, applied: true }),
    ).toEqual({ ok: true });
    expect(state.call.mock.lastCall?.[1]).toBe("swap_order_coupon");
    expect(sent().p_request).toMatchObject({ coupon: { coupon_id: "c1", amount: "1000" } });
  });

  it("a ฿0 total is a figure: shown ฿0, priced ฿0, sent", async () => {
    repriced({ total: 0, was: 0 });
    expect(
      await actions.changeDates("bsr", ORDER, asked, undefined, "draft", { total: 0, was: 0 }),
    ).toEqual({ ok: true });
    repriced({ total: 0, was: 0, pricedAs: "booked" });
    expect(
      await actions.swapCoupon("bsr", ORDER, "", "booked", { total: 0, was: 0, applied: false }),
    ).toEqual({ ok: true });
    expect(state.call).toHaveBeenCalledTimes(2);
  });

  it("the status and the total both changed: status_changed (checked first)", async () => {
    repriced({ total: 150, pricedAs: "booked" });
    expect(await actions.changeDates("bsr", ORDER, asked, undefined, "draft", SHOWN)).toMatchObject(
      refusedWith("status_changed"),
    );
    expect(await actions.swapCoupon("bsr", ORDER, "TEN", "draft", SHOWN_COUPON)).toMatchObject(
      refusedWith("status_changed"),
    );
    expect(state.call).not.toHaveBeenCalled();
  });

  it("the shown figures are required: left out, not whole numbers or below 0, invalid_request before anything is priced or sent", async () => {
    const changeDates = actions.changeDates as (...args: unknown[]) => ReturnType<typeof actions.changeDates>;
    const swapCoupon = actions.swapCoupon as (...args: unknown[]) => ReturnType<typeof actions.swapCoupon>;
    const bad = refusedWith("invalid_request");
    expect(await changeDates("bsr", ORDER, asked, undefined, "draft")).toMatchObject(bad);
    expect(await swapCoupon("bsr", ORDER, "TEN", "draft")).toMatchObject(bad);
    for (const shown of [
      null,
      {},
      { total: 100 },
      { was: 90 },
      { total: "100", was: 90 },
      { total: 100.5, was: 90 },
      { total: -1, was: 90 },
      { total: 100, was: -1 },
      { total: Number.NaN, was: 90 },
      { total: Number.POSITIVE_INFINITY, was: 90 },
    ]) {
      expect(await changeDates("bsr", ORDER, asked, undefined, "draft", shown), JSON.stringify(shown)).toMatchObject(bad);
      expect(
        await swapCoupon("bsr", ORDER, "TEN", "draft", shown && { ...shown, applied: false }),
        JSON.stringify(shown),
      ).toMatchObject(bad);
    }
    // The coupon's applied is part of what it showed.
    expect(await swapCoupon("bsr", ORDER, "TEN", "draft", SHOWN)).toMatchObject(bad);
    expect(await swapCoupon("bsr", ORDER, "TEN", "draft", { ...SHOWN, applied: "yes" })).toMatchObject(bad);
    expect(state.reprice).not.toHaveBeenCalled();
    expect(state.call).not.toHaveBeenCalled();
  });

  it("the database's own answers come back as given (try_again, coupon_not_valid)", async () => {
    state.call.mockResolvedValueOnce({ ok: false, reason: "try_again" });
    expect(await actions.changeDates("bsr", ORDER, asked, undefined, "draft", SHOWN)).toMatchObject(
      refusedWith("try_again"),
    );
    state.call.mockResolvedValueOnce({ ok: false, reason: "coupon_not_valid" });
    expect(await actions.swapCoupon("bsr", ORDER, "TEN", "draft", SHOWN_COUPON)).toMatchObject(
      refusedWith("coupon_not_valid"),
    );
  });

  it("cancel a rental shows nothing first: sent as before, whatever it prices", async () => {
    repriced({ total: 12345, pricedAs: "booked" });
    expect(await actions.cancelRental("bsr", ORDER, RENTAL)).toEqual({ ok: true });
    expect(state.call.mock.lastCall?.[1]).toBe("cancel_rental");
  });
});

// Issue 234: Extend, Add products, Edit return time and Change late charge
// send back the figures their preview showed, as Change dates and the
// coupon do (issue 230). Confirm prices again and refuses total_changed,
// with nothing sent, when any of them differs to the minor unit; left out
// or not that shape, invalid_request with nothing priced or sent.
describe("issue 234: the figures the other edits were shown with", () => {
  const ADDED = [{ productId: "00000000-0000-4000-8000-0000000000d1", quantity: 1, startsAt: "2026-12-07T03:00:00.000Z", endsAt: "2026-12-08T03:00:00.000Z" }];
  const notSent = { ok: false, refusal: { reason: "total_changed" } };

  it("extend: the figures shown are sent; a total or any period other than shown is total_changed, nothing sent", async () => {
    state.extension.mockResolvedValue({
      ok: true,
      preview: {
        periods: [
          { start: HALF_PAST, end: HALF_PAST, total: 600000 },
          { start: HALF_PAST, end: HALF_PAST, total: 600000 },
        ],
        total: 1200000,
      },
      request: { ends_at: HALF_PAST, was_ends_at: HALF_PAST },
    });
    for (const shown of [
      { periods: [600000, 600000], total: 1320000 },
      // The same total split another way.
      { periods: [500000, 700000], total: 1200000 },
      // One period shown, two priced.
      { periods: [1200000], total: 1200000 },
    ]) {
      expect(await actions.extendRental("bsr", ORDER, RENTAL, HALF_PAST, shown), JSON.stringify(shown)).toMatchObject(notSent);
    }
    expect(state.call).not.toHaveBeenCalled();
    expect(
      await actions.extendRental("bsr", ORDER, RENTAL, HALF_PAST, { periods: [600000, 600000], total: 1200000 }),
    ).toEqual({ ok: true });
    expect(state.call).toHaveBeenCalledWith(expect.anything(), "extend_rental", expect.anything());
  });

  it("add products: the total and the deposit shown are sent; either other than shown is total_changed, nothing sent", async () => {
    for (const shown of [
      { total: 70000, deposit: 100000 },
      { total: 60000, deposit: 150000 },
    ]) {
      expect(await actions.addProducts("bsr", ORDER, ADDED, shown), JSON.stringify(shown)).toMatchObject(notSent);
    }
    expect(state.call).not.toHaveBeenCalled();
    expect(await actions.addProducts("bsr", ORDER, ADDED, { total: 60000, deposit: 100000 })).toEqual({ ok: true });
    expect(state.call).toHaveBeenCalledWith(expect.anything(), "add_to_order", expect.anything());
  });

  it("edit the return time: the late charge and the difference shown (a credit below 0, none as null) are sent; either other is total_changed, nothing sent", async () => {
    state.editReturn.mockResolvedValue({
      ok: true,
      preview: { late: true, amount: 20000, difference: -10000 },
      request: { returned_at: HALF_PAST },
    });
    for (const shown of [
      { amount: 30000, difference: -10000 },
      { amount: 20000, difference: 0 },
      { amount: 20000, difference: null },
      { amount: null, difference: -10000 },
    ]) {
      expect(
        await actions.editReturnTime("bsr", ORDER, RENTAL, HALF_PAST, "Came back then", null, shown),
        JSON.stringify(shown),
      ).toMatchObject(notSent);
    }
    expect(state.call).not.toHaveBeenCalled();
    expect(
      await actions.editReturnTime("bsr", ORDER, RENTAL, HALF_PAST, "Came back then", null, {
        amount: 20000,
        difference: -10000,
      }),
    ).toEqual({ ok: true });
    expect(state.call).toHaveBeenCalledWith(expect.anything(), "edit_return_time", expect.anything());
  });

  it("change the late charge: the current amount, the new amount and the difference shown are sent; any other is total_changed, nothing sent", async () => {
    state.changeLate.mockResolvedValue({
      ok: true,
      preview: { current: 30000, max: 30000, amount: 20000, difference: -10000 },
      request: { was_amount: 30000, late_charge: {} },
    });
    for (const shown of [
      // Another member changed it meanwhile: it is no longer ฿300.
      { current: 25000, amount: 20000, difference: -10000 },
      { current: 30000, amount: 21400, difference: -10000 },
      { current: 30000, amount: 20000, difference: -5000 },
      { current: 30000, amount: 20000, difference: null },
    ]) {
      expect(
        await actions.changeLateCharge("bsr", ORDER, RENTAL, 20000, "", shown),
        JSON.stringify(shown),
      ).toMatchObject(notSent);
    }
    expect(state.call).not.toHaveBeenCalled();
    expect(
      await actions.changeLateCharge("bsr", ORDER, RENTAL, 20000, "", {
        current: 30000,
        amount: 20000,
        difference: -10000,
      }),
    ).toEqual({ ok: true });
    expect(state.call).toHaveBeenCalledWith(expect.anything(), "change_late_charge", expect.anything());
  });

  it("฿0 shown is a figure: an extension, an addition and a waiver at ฿0 are sent", async () => {
    state.extension.mockResolvedValue({
      ok: true,
      preview: { periods: [{ start: HALF_PAST, end: HALF_PAST, total: 0 }], total: 0 },
      request: { ends_at: HALF_PAST },
    });
    state.addition.mockResolvedValue({ ok: true, lines: [], charge: {}, total: 0, deposit: 0 });
    state.changeLate.mockResolvedValue({
      ok: true,
      preview: { current: 30000, max: 30000, amount: 0, difference: null },
      request: { was_amount: 30000, waive_reason: "Regular" },
    });
    expect(await actions.extendRental("bsr", ORDER, RENTAL, HALF_PAST, { periods: [0], total: 0 })).toEqual({ ok: true });
    expect(await actions.addProducts("bsr", ORDER, ADDED, { total: 0, deposit: 0 })).toEqual({ ok: true });
    expect(
      await actions.changeLateCharge("bsr", ORDER, RENTAL, 0, "Regular", { current: 30000, amount: 0, difference: null }),
    ).toEqual({ ok: true });
    expect(state.call).toHaveBeenCalledTimes(3);
  });

  it("figures left out, not whole numbers, or below 0 where they can't be: invalid_request, nothing priced or sent", async () => {
    for (const shown of [undefined, null, {}, { periods: [100] }, { periods: [100.5], total: 100 }, { periods: [-1], total: 100 }, { periods: 100, total: 100 }]) {
      expect(await actions.extendRental("bsr", ORDER, RENTAL, HALF_PAST, shown as never), JSON.stringify(shown)).toMatchObject({
        ok: false,
        refusal: { reason: "invalid_request" },
      });
    }
    for (const shown of [undefined, { total: 60000 }, { total: 60000, deposit: -1 }, { total: "600", deposit: 0 }]) {
      expect(await actions.addProducts("bsr", ORDER, ADDED, shown as never), JSON.stringify(shown)).toMatchObject({
        ok: false,
        refusal: { reason: "invalid_request" },
      });
    }
    for (const shown of [undefined, {}, { amount: -1, difference: null }, { amount: 100, difference: 1.5 }, { amount: null }]) {
      expect(
        await actions.editReturnTime("bsr", ORDER, RENTAL, HALF_PAST, "Came back then", null, shown as never),
        JSON.stringify(shown),
      ).toMatchObject({ ok: false, refusal: { reason: "invalid_request" } });
    }
    for (const shown of [undefined, { current: 30000, amount: 15000 }, { current: -1, amount: 15000, difference: null }, { current: 30000, amount: null, difference: null }]) {
      expect(
        await actions.changeLateCharge("bsr", ORDER, RENTAL, 15000, "", shown as never),
        JSON.stringify(shown),
      ).toMatchObject({ ok: false, refusal: { reason: "invalid_request" } });
    }
    expect(state.extension).not.toHaveBeenCalled();
    expect(state.addition).not.toHaveBeenCalled();
    expect(state.editReturn).not.toHaveBeenCalled();
    expect(state.changeLate).not.toHaveBeenCalled();
    expect(state.call).not.toHaveBeenCalled();
  });

  it("a builder's refusal comes first, as before: nothing compared or sent", async () => {
    state.extension.mockResolvedValue({ ok: false, reason: "not_later" });
    expect(await actions.extendRental("bsr", ORDER, RENTAL, HALF_PAST, SHOWN_EXTEND)).toMatchObject({
      ok: false,
      refusal: { reason: "not_later" },
    });
    expect(state.call).not.toHaveBeenCalled();
  });
});
