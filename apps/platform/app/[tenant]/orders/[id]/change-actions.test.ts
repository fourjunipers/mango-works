import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ShownCancel } from "@/lib/cancel-figures";
import { noLateChange, returnLateOverride, returnWaiver } from "@/lib/order-change-rules";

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
  addedBefore: vi.fn(),
  reprice: vi.fn(),
  swap: vi.fn(),
  late: vi.fn(),
  early: vi.fn(),
  call: vi.fn(),
  /** How the order is priced now, read fresh after a refused re-price (issue 299, item 2). */
  pricedAsNow: null as "draft" | "booked" | null,
  /** The order's status as order_view() read it (R-B: how the three clock changes priced). */
  orderStatus: "booked",
  /** The rental's pickup, as the database recorded it. */
  pickedUp: null as string | null,
  /** Its live reservation's state. */
  reservation: "out",
  /** The product its live reservation names (a move_unit() takes it along). */
  reservationProduct: "00000000-0000-4000-8000-0000000000d2",
  /** What product_orders() answers (the booking in the way). */
  productOrders: [] as unknown[],
  productOrdersAsked: [] as unknown[][],
  /** The order as it is read once more after a cancel is priced (its charges, lines and money). */
  view: {} as Record<string, unknown>,
  rentalStatus: "booked",
  /** The second bike's rental: a cancel needs one that stays. */
  other: null as Record<string, unknown> | null,
  /** What unit_choices() answers, and what it was asked. */
  choices: { data: null, error: null } as { data: unknown; error: { code?: string; message: string } | null },
  choicesAsked: [] as unknown[],
  /** The rental's bikes as order_view() reads them. */
  units: [] as { unit_id: string; plate: string | null; label: string | null; status: string }[],
  /** What revalidatePath() was asked for. */
  revalidated: [] as string[],
}));

vi.mock("next/cache", () => ({ revalidatePath: (path: string) => void state.revalidated.push(path) }));
vi.mock("@/lib/session", () => ({
  requireMembership: async () => ({
    membership: { role: "staff", tenant: { id: "t1", slug: "bsr", currency: "THB" } },
  }),
}));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({
    rpc: async (fn: string, args: unknown) => {
      state.choicesAsked.push([fn, args]);
      return state.choices;
    },
  }),
}));
vi.mock("@/lib/order-data", () => ({
  readProductOrders: async (...args: unknown[]) => {
    state.productOrdersAsked.push(args);
    return state.productOrders;
  },
  readOrderView: async () => state.view,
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
    read: {
      settings: { time_step_minutes: 60 },
      order: { status: state.orderStatus },
      rentals: state.units.length > 0 ? [{ id: RENTAL, units: state.units }] : [],
      lines: [],
      charges: [],
    },
    rentals: [
      {
        id: RENTAL,
        parent_rental_id: null,
        product_id: "00000000-0000-4000-8000-0000000000d1",
        product_type: "vehicle",
        status: state.rentalStatus,
        starts_at: "2026-12-05T02:30:00.000Z",
        ends_at: "2026-12-06T02:30:00.000Z",
        picked_up_at: state.pickedUp,
        returned_at: null,
      },
      ...(state.other ? [state.other] : []),
    ],
    // The bike was moved to another product after booking: the reservation
    // names the product it is on now (move_unit() takes it along).
    reservations: [
      {
        id: "res-1",
        rental_id: RENTAL,
        state: state.reservation,
        product_id: state.reservationProduct,
        location_id: "00000000-0000-4000-8000-0000000000f1",
      },
    ],
  }),
  swapFor: state.swap,
  lateChargeFor: state.late,
  earlyReturnFor: state.early,
  readChangeSettings: async () => ({
    swapOptions: ["remainder"],
    swapDefault: "remainder",
    leftoverOptions: ["credit", "refund", "no_charge"],
    leftoverDefault: "credit",
  }),
  extensionFor: state.extension,
  editReturnFor: state.editReturn,
  changeLateFor: state.changeLate,
  additionFor: state.addition,
  addedBefore: state.addedBefore,
  repriceBooking: state.reprice,
  pricedAsNow: async () => state.pricedAsNow,
  chargeBatches: async () => () => 1,
}));

const ORDER = "00000000-0000-4000-8000-0000000000a1";
/** One press of Add products. */
const KEY = "0b8f2f0e-6f0e-4d5a-9a55-0f2f5a1c7e01";
const RENTAL = "00000000-0000-4000-8000-0000000000b1";
// 10:30 Bangkok on the 7th: on the old 30-minute step, off the hour.
const HALF_PAST = "2026-12-07T03:30:00.000Z";
// What the dialogs showed (issue 230): the default re-price's figures.
const SHOWN = { total: 100, was: 90, couponOff: false };
const SHOWN_COUPON = { total: 100, was: 90, applied: false };
// What the other dialogs showed (issue 234), as the stand-in builders price.
const SHOWN_EXTEND = { periods: [100], total: 100 };
const SHOWN_RETURN = { amount: null, difference: null };
const SHOWN_LATE = { current: 30000, amount: 15000, difference: null };
// What Swap, Return and Return early showed (issue 234 part 2, R-B), as
// the stand-in builders price, and the swap preview they price it from.
const SWAP_PREVIEW = {
  options: ["remainder"],
  option: "remainder",
  leftoverOptions: ["credit"],
  leftover: "credit",
  unusedCredit: 60000,
  newCharged: 100000,
  total: 40000,
  laterMonths: 0,
  laterTotal: 0,
  depositDifference: 0,
};
const SHOWN_SWAP = { pricedAs: "booked", newCharged: 100000, unusedCredit: 60000, total: 40000, laterMonths: 0, laterTotal: 0 } as const;
const SHOWN_EARLY = { pricedAs: "booked", credit: 180000, difference: null } as const;
const SHOWN_BACK = { pricedAs: "booked", late: false, amount: null, freeBooking: false } as const;


// Cancel rental: two bikes at ฿900 on one unpaid charge; the other stays at ฿900.
const OTHER = "00000000-0000-4000-8000-0000000000b2";
const CHARGE = "00000000-0000-4000-8000-0000000000c9";
const stays = (over: Record<string, unknown> = {}) => ({
  id: OTHER, parent_rental_id: null, product_id: "00000000-0000-4000-8000-0000000000d1",
  product_type: "vehicle", status: "booked",
  starts_at: "2026-12-05T02:30:00.000Z", ends_at: "2026-12-08T02:30:00.000Z",
  picked_up_at: null, returned_at: null, ...over,
});
const viewLine = (rental_id: string, amount: number) => ({
  id: `line-${rental_id}`, charge_id: CHARGE, rental_id, kind: "period",
  period_start: "2026-12-05T02:30:00.000Z", period_end: "2026-12-08T02:30:00.000Z",
  amount, discount_total: 0, deposit: 0, tax_rate_bp: 0, void: false,
});
/** The order as read: what is paid of its ฿1,800. */
const viewOf = (paid = 0) => ({
  ok: true,
  rentals: [],
  lines: [viewLine(RENTAL, 90000), viewLine(OTHER, 90000)],
  charges: [{ id: CHARGE, status: "open", total: 180000, deposit: 0 }],
  payments: paid ? [{ id: "pay-1" }] : [],
  deposits: { required: [] as object[], taken: [] as object[] },
  money: { open: 180000 - paid, credit: 0, paid, charges: [{ charge_id: CHARGE, status: "open", total: 180000, allocated: paid }] },
});
/** The cancel priced: the ฿1,800 replaced by one charge of this much. */
const cancelPriced = (total: number, over: Record<string, unknown> = {}) => ({
  ok: true,
  repriced: {
    replace: [{ charge_id: CHARGE, allocated: "0" }],
    charges: [{ total: String(total), lines: [{ rental: 1, kind: "period", amount: String(total), discount_total: "0", deposit: "0", tax_rate_bp: 0, period_start: "2026-12-05T02:30:00.000Z", period_end: "2026-12-08T02:30:00.000Z" }] }],
    total, was: 180000, pricedAs: "booked", ...over,
  },
});
/** What the Cancel rental dialog showed for that. */
const SHOWN_CANCEL: ShownCancel = {
  pricedAs: "booked", before: 180000, total: 90000, balance: 90000,
  changed: [], couponOff: null, taxChanged: false, deposit: { before: 0, after: 0 },
};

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
  state.addedBefore.mockReset().mockResolvedValue(null);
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
  state.swap.mockReset().mockImplementation(async (_ctx, _rental, at: Date) => ({
    ok: true,
    preview: { ...SWAP_PREVIEW },
    request: { at: at.toISOString() },
  }));
  state.early.mockReset().mockImplementation(async (_ctx, _rental, at: Date) => ({
    ok: true,
    preview: { credit: 180000, leftover: "credit" },
    request: { returned_at: at.toISOString(), charge: { kind: "early_return" } },
  }));
  // On time until the rental's end (06:30Z on the 6th), a day's ฿300 late after it.
  state.late.mockReset().mockImplementation(async (_ctx, _rental, at: Date) => {
    const late = at.getTime() > Date.parse("2026-12-06T02:30:00.000Z");
    return {
      ok: true,
      preview: { late, lateFrom: "2026-12-06T02:30:00.000Z", amount: late ? 30000 : null },
      charge: late ? { kind: "late_return", total: "30000" } : null,
      waive: null,
    };
  });
  state.orderStatus = "booked";
  state.pricedAsNow = null;
  state.view = viewOf();
  state.other = null;
  state.rentalStatus = "booked";
  state.revalidated = [];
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

  // R-B (issue 234, Mark 15 Dec 2026; approved by name): the preview
  // priced at P, this server's clock less the margin; Confirm prices at the
  // P sent, not at its own clock, and the request carries priced_at.
  it("is this server's clock less the margin, and the same time reaches swap_rental_unit", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    try {
      state.pickedUp = "2026-12-05T02:30:00.000Z";
      const shown = await actions.previewSwap("bsr", ORDER, RENTAL, choice);
      expect(shown).toMatchObject({ ok: true, pricedAt: new Date(NOW - 30_000).toISOString() });
      const P = (shown as { pricedAt: string }).pricedAt;
      // Confirm five minutes later: still priced at P.
      vi.setSystemTime(NOW + 5 * 60_000);
      state.swap.mockReset().mockResolvedValue({
        ok: true,
        preview: { ...SWAP_PREVIEW },
        request: { at: "as built" },
      });
      expect(await actions.swapRental("bsr", ORDER, RENTAL, choice, P, SHOWN_SWAP)).toEqual({
        ok: true,
        refundDue: 0,
      });
      expect(state.swap).toHaveBeenCalledWith(
        expect.objectContaining({ now: new Date(P) }),
        RENTAL,
        new Date(P),
        expect.objectContaining({ unitId: UNIT }),
      );
      expect(state.call).toHaveBeenCalledWith(
        expect.anything(),
        "swap_rental_unit",
        expect.objectContaining({ p_request: { at: "as built", priced_at: P } }),
      );
    } finally {
      vi.useRealTimers();
      state.pickedUp = null;
    }
  });

  // R-B (approved by name): the preview's P is clamped; Confirm uses the P sent.
  it("is never before the pickup: picked up ten seconds ago, the next millisecond after it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(NOW);
    try {
      state.pickedUp = new Date(NOW - 10_000).toISOString();
      const shown = await actions.previewSwap("bsr", ORDER, RENTAL, choice);
      expect(state.swap.mock.calls[0][2]).toEqual(new Date(NOW - 10_000 + 1));
      expect(shown).toMatchObject({ ok: true, pricedAt: new Date(NOW - 10_000 + 1).toISOString() });
      vi.setSystemTime(NOW + 60_000);
      await actions.swapRental("bsr", ORDER, RENTAL, choice, (shown as { pricedAt: string }).pricedAt, SHOWN_SWAP);
      expect(state.swap.mock.calls[1][2]).toEqual(new Date(NOW - 10_000 + 1));
    } finally {
      vi.useRealTimers();
      state.pickedUp = null;
    }
  });

  // The deposit rule (plan 13.6): the swap sends the extra its window
  // showed, and what is shown is what is stored.
  describe("the deposit's extra (deposit_more)", () => {
    const DEPOSIT = { none: false, asked: 500000, taken: 200000, toPay: 300000, more: 300000 };
    const built = (more: number) =>
      state.swap.mockReset().mockResolvedValue({
        ok: true,
        preview: { ...SWAP_PREVIEW, deposit: { ...DEPOSIT, more } },
        request: { at: "as built", deposit_more: more },
      });
    const P = async () => {
      const shown = await actions.previewSwap("bsr", ORDER, RENTAL, choice);
      return (shown as { pricedAt: string }).pricedAt;
    };

    it("the window showed ฿3,000 more and Confirm builds the same: sent with deposit_more", async () => {
      built(300000);
      const at = await P();
      expect(
        await actions.swapRental("bsr", ORDER, RENTAL, choice, at, { ...SHOWN_SWAP, depositMore: 300000 }),
      ).toMatchObject({ ok: true });
      expect(state.call).toHaveBeenCalledWith(
        expect.anything(),
        "swap_rental_unit",
        expect.objectContaining({ p_request: { at: "as built", deposit_more: 300000, priced_at: at } }),
      );
    });

    it("the window showed ฿3,000 more, Confirm builds ฿2,000 (a deposit changed meanwhile): total_changed, nothing sent", async () => {
      built(300000);
      const at = await P();
      built(200000);
      state.call.mockClear();
      expect(
        await actions.swapRental("bsr", ORDER, RENTAL, choice, at, { ...SHOWN_SWAP, depositMore: 300000 }),
      ).toMatchObject({ ok: false, refusal: { reason: "total_changed" } });
      expect(state.call).not.toHaveBeenCalled();
    });

    it("the window showed no extra (null) and Confirm builds one: total_changed, nothing sent", async () => {
      built(300000);
      const at = await P();
      state.call.mockClear();
      expect(
        await actions.swapRental("bsr", ORDER, RENTAL, choice, at, { ...SHOWN_SWAP, depositMore: null }),
      ).toMatchObject({ ok: false, refusal: { reason: "total_changed" } });
      expect(state.call).not.toHaveBeenCalled();
    });

    it("a window from before the rule showed no such number: not shown, not stored", async () => {
      built(300000);
      const at = await P();
      expect(await actions.swapRental("bsr", ORDER, RENTAL, choice, at, SHOWN_SWAP)).toMatchObject({ ok: true });
      expect(state.call).toHaveBeenCalledWith(
        expect.anything(),
        "swap_rental_unit",
        expect.objectContaining({ p_request: { at: "as built", priced_at: at } }),
      );
    });

    it("a number that is no whole amount is refused before anything is priced", async () => {
      built(300000);
      const at = await P();
      state.call.mockClear();
      expect(
        await actions.swapRental("bsr", ORDER, RENTAL, choice, at, {
          ...SHOWN_SWAP,
          depositMore: 1.5,
        }),
      ).toMatchObject({ ok: false });
      expect(state.call).not.toHaveBeenCalled();
    });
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

// The list to choose from: the database's (unit_choices()), with what the
// order itself knows of its own bike.
describe("the list of bikes for a rental", () => {
  const OWN = "00000000-0000-4000-8000-0000000000e1";
  const OTHER = "00000000-0000-4000-8000-0000000000e2";
  const own = { unit_id: OWN, plate: "1AB-123", label: null, current: true, free: true };
  const kept = (kept_by: Record<string, unknown>) => ({
    unit_id: OTHER, plate: null, label: "Box 2", current: false, free: false, kept_by,
  });
  const ask = async (units: unknown[], status: string | null = "active") => {
    state.choices = { data: { ok: true, units }, error: null };
    state.units = status ? [{ unit_id: OWN, plate: "1AB-123", label: null, status }] : [];
    return actions.assignOptions("bsr", ORDER, RENTAL);
  };

  it("asks for the rental alone, and passes each bike on with its reason", async () => {
    const until = "2026-12-24T03:00:00+00:00";
    expect(await ask([own, kept({ what: "order", order_id: "o38", number: 1038, until })])).toEqual({
      ok: true,
      bikes: [
        { unitId: OWN, name: "1AB-123", current: true, free: true, kept: null },
        {
          unitId: OTHER, name: "Box 2", current: false, free: false,
          kept: { what: "order", orderId: "o38", number: 1038, until },
        },
      ],
      gone: null,
      inWorkshop: false,
      noBike: false,
    });
    expect(state.choicesAsked.at(-1)).toEqual([
      "unit_choices",
      { p_tenant_id: "t1", p_request: { rental_id: RENTAL } },
    ]);
  });
  it("late, the workshop with no end, this order, and a word not known: none is without a reason", async () => {
    const of = async (k: Record<string, unknown>) => {
      const answer = await ask([kept(k)]);
      return answer.ok ? answer.bikes[0].kept : answer;
    };
    expect(await of({ what: "late", order_id: "o31", number: 1031, due: "d" })).toEqual({
      what: "late", orderId: "o31", number: 1031, due: "d",
    });
    expect(await of({ what: "workshop" })).toEqual({ what: "workshop", until: null });
    expect(await of({ what: "this_order" })).toEqual({ what: "this_order" });
    expect(await of({ what: "transfer", until: "x" })).toEqual({ what: "transfer" });
    expect(await of({ what: "something new" })).toEqual({ what: "transfer" });
  });
  it("its own bike in the workshop, lost, sold; and none yet", async () => {
    expect(await ask([own], "maintenance")).toMatchObject({ inWorkshop: true, gone: null, noBike: false });
    for (const status of ["lost", "sold", "retired"])
      expect(await ask([], status), status).toMatchObject({ gone: "1AB-123", inWorkshop: false, noBike: false });
    expect(await ask([], null)).toMatchObject({ gone: null, noBike: true });
  });
  it("no list: the database's word; an error: in the app's words; a rental that isn't this order's: never asked", async () => {
    state.choices = { data: { ok: false, reason: "hold_expired" }, error: null };
    expect(await actions.assignOptions("bsr", ORDER, RENTAL)).toMatchObject({ refusal: { reason: "hold_expired" } });
    state.choices = { data: null, error: { code: "57014", message: "canceling statement" } };
    expect(await actions.assignOptions("bsr", ORDER, RENTAL)).toMatchObject({ refusal: { reason: "try_again" } });
    state.choices = { data: null, error: { message: "fetch failed" } };
    expect(await actions.assignOptions("bsr", ORDER, RENTAL)).toMatchObject({ refusal: { reason: "no_answer" } });
    const asked = state.choicesAsked.length;
    expect(await actions.assignOptions("bsr", ORDER, OTHER)).toMatchObject({ refusal: { reason: "not_found" } });
    expect(state.choicesAsked).toHaveLength(asked);
  });
});

// A refused Change dates names the booking in the way on the product the
// bike is on now, as assignUnit() does: after move_unit() before pickup the
// reservation's product is not the rental's as booked.
describe("change dates refused: whose booking is named", () => {
  const BOOKED = "00000000-0000-4000-8000-0000000000d1";
  const MOVED = "00000000-0000-4000-8000-0000000000d2";
  const asked = [{ rentalId: RENTAL, startsAt: "2026-12-05T02:30:00.000Z", endsAt: HALF_PAST }];
  const askedProduct = async (reason: string) => {
    state.call.mockResolvedValue({ ok: false, reason, rental_id: RENTAL });
    state.productOrdersAsked.length = 0;
    await actions.changeDates("bsr", ORDER, asked, undefined, "draft", SHOWN);
    return state.productOrdersAsked.at(-1)?.[1];
  };

  for (const reason of ["unit_taken", "unavailable"])
    it(`${reason}: a live reservation on another product: that product is asked`, async () => {
      state.reservation = "reserved";
      try {
        expect(await askedProduct(reason)).toBe(MOVED);
        state.reservation = "held";
        expect(await askedProduct(reason)).toBe(MOVED);
      } finally {
        state.reservation = "out";
      }
    });

  it("a live reservation on the booked product: the booked product is asked", async () => {
    state.reservation = "reserved";
    state.reservationProduct = BOOKED;
    try {
      expect(await askedProduct("unit_taken")).toBe(BOOKED);
    } finally {
      state.reservation = "out";
      state.reservationProduct = MOVED;
    }
  });

  it("no live reservation (out here): the booked product is asked", async () => {
    expect(await askedProduct("unit_taken")).toBe(BOOKED);
    expect(await askedProduct("unavailable")).toBe(BOOKED);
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
    state.other = stays();
    state.reprice.mockResolvedValue(cancelPriced(90000));
    expect(await actions.cancelRental("bsr", ORDER, RENTAL, SHOWN_CANCEL)).toEqual({ ok: true });
    expect(state.call.mock.lastCall?.[1]).toBe("cancel_rental");
    expect(sent().p_request).toMatchObject({ priced_as: "booked" });

    state.reprice.mockResolvedValue({
      ok: true,
      repriced: { replace: [], charges: [], total: 100, was: 90, pricedAs: "booked" },
    });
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
    state.other = stays();
    state.reprice.mockResolvedValue(cancelPriced(90000));
    expect(await actions.cancelRental("bsr", ORDER, RENTAL, SHOWN_CANCEL)).toMatchObject({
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
      await actions.changeDates("bsr", ORDER, asked, undefined, "draft", { total: 0, was: 0, couponOff: false }),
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

  it("cancel a rental: other figures than those shown are total_changed, nothing sent", async () => {
    state.other = stays();
    state.reprice.mockResolvedValue(cancelPriced(12345));
    expect(await actions.cancelRental("bsr", ORDER, RENTAL, SHOWN_CANCEL)).toMatchObject(refusedWith("total_changed"));
    expect(state.call).not.toHaveBeenCalled();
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

  it("issue 245 item 4: extend shown with one period more than priced (the same total, or one more period's money) is refused, nothing sent", async () => {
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
      { periods: [600000, 600000, 0], total: 1200000 },
      { periods: [600000, 600000, 600000], total: 1200000 },
      { periods: [600000, 600000, 600000], total: 1800000 },
    ]) {
      const answer = await actions.extendRental("bsr", ORDER, RENTAL, HALF_PAST, shown);
      expect(answer, JSON.stringify(shown)).toMatchObject({ ok: false });
      expect(["invalid_request", "total_changed"], JSON.stringify(shown)).toContain(
        (answer as { refusal: { reason: string } }).refusal.reason,
      );
    }
    expect(state.call).not.toHaveBeenCalled();
  });

  it("add products: the total and the deposit shown are sent; either other than shown is total_changed, nothing sent", async () => {
    for (const shown of [
      { total: 70000, deposit: 100000 },
      { total: 60000, deposit: 150000 },
    ]) {
      expect(await actions.addProducts("bsr", ORDER, ADDED, shown, KEY), JSON.stringify(shown)).toMatchObject(notSent);
    }
    expect(state.call).not.toHaveBeenCalled();
    expect(await actions.addProducts("bsr", ORDER, ADDED, { total: 60000, deposit: 100000 }, KEY)).toEqual({ ok: true });
    expect(state.call).toHaveBeenCalledWith(
      expect.anything(),
      "add_to_order",
      expect.objectContaining({ p_request: expect.objectContaining({ key: KEY }) }),
    );
  });

  it("add products, pressed again after a lost answer: a key that is stored goes straight to the database, whatever the price is by now", async () => {
    state.addedBefore.mockResolvedValueOnce([{ product_id: "helmet" }]);
    expect(await actions.addProducts("bsr", ORDER, ADDED, { total: 1, deposit: 1 }, KEY)).toEqual({ ok: true });
    expect(state.addition).not.toHaveBeenCalled();
    expect(state.call.mock.calls[0][2]).toMatchObject({ p_request: { lines: [{ product_id: "helmet" }], key: KEY } });
    expect(state.call.mock.calls[0][2]).not.toHaveProperty("p_request.charges");
  });

  it("add products without a key: invalid_request, nothing priced or sent", async () => {
    for (const key of [undefined, "", "one"])
      expect(
        await actions.addProducts("bsr", ORDER, ADDED, { total: 60000, deposit: 100000 }, key as never),
      ).toMatchObject({ ok: false, refusal: { reason: "invalid_request" } });
    expect(state.addition).not.toHaveBeenCalled();
    expect(state.call).not.toHaveBeenCalled();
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
    expect(await actions.addProducts("bsr", ORDER, ADDED, { total: 0, deposit: 0 }, KEY)).toEqual({ ok: true });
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
      expect(await actions.addProducts("bsr", ORDER, ADDED, shown as never, KEY), JSON.stringify(shown)).toMatchObject({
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

// Issue 234 part 2, rule R-B (Mark, 15 Dec 2026): Swap, Return and Return
// early are priced at the clock. The preview prices at a time P (this
// server's clock less the margin, never before the pickup) and says it;
// Confirm sends P with the figures shown, and the action prices again AT P
// (never at its own clock), compares (status first, then the figures:
// total_changed) and sends with priced_at = P, the time recorded. P more
// than 30 minutes old or more than 60 seconds ahead of this server's clock
// is stale_price, nothing priced or sent; the dialog offers Price again.
describe("issue 234, R-B: Swap, Return and Return early confirm what they showed, priced at P", () => {
  // 09:00 Bangkok on the 6th: the rental (to 09:30) is still out.
  const NOW = Date.parse("2026-12-06T02:00:00.000Z");
  const UNIT = "00000000-0000-4000-8000-0000000000c1";
  const choice = { unitId: UNIT, option: "remainder" as const, leftover: "credit" as const, repair: false };
  const MIN = 60_000;
  const at = (ms: number) => new Date(ms).toISOString();
  const sent = () => state.call.mock.lastCall?.[2] as { p_request: Record<string, unknown> };
  const refusedWith = (reason: string) => ({ ok: false, refusal: { reason } });
  const clock = (ms: number) => vi.setSystemTime(ms);
  const withClock = async (run: () => Promise<void>) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    clock(NOW);
    try {
      await run();
    } finally {
      vi.useRealTimers();
      state.pickedUp = null;
    }
  };
  const confirmReturn = (P: string, shown: unknown = SHOWN_BACK, asked = "now", reason: string | null = null) =>
    actions.returnRental("bsr", ORDER, RENTAL, asked, null, reason, null, P, shown as never);
  const confirmEarly = (P: string, shown: unknown = SHOWN_EARLY, asked = "now") =>
    actions.returnEarly("bsr", ORDER, RENTAL, asked, "credit", "recalculate", P, shown as never);
  const confirmSwap = (P: string, shown: unknown = SHOWN_SWAP) =>
    actions.swapRental("bsr", ORDER, RENTAL, choice, P, shown as never);

  it("the previews say the time they priced at (P) and how (pricedAs)", () =>
    withClock(async () => {
      const P = at(NOW - 30_000);
      expect(await actions.previewReturn("bsr", ORDER, RENTAL, "now")).toMatchObject({ ok: true, pricedAt: P, pricedAs: "booked" });
      expect(state.late.mock.lastCall?.[2]).toEqual(new Date(P));
      expect(
        await actions.previewReturnEarly("bsr", ORDER, RENTAL, "now", null, "recalculate"),
      ).toMatchObject({ ok: true, pricedAt: P, pricedAs: "booked" });
      expect(state.early.mock.lastCall?.[2]).toEqual(new Date(P));
      expect(await actions.previewSwap("bsr", ORDER, RENTAL, choice)).toMatchObject({ ok: true, pricedAt: P, pricedAs: "booked" });
      // A time staff picked is priced at that time; P is still the preview's own.
      const picked = at(NOW - 3 * 60 * MIN);
      expect(await actions.previewReturn("bsr", ORDER, RENTAL, picked)).toMatchObject({ ok: true, pricedAt: P });
      expect(state.late.mock.lastCall?.[2]).toEqual(new Date(picked));
      expect(state.call).not.toHaveBeenCalled();
    }));

  it("Confirm ten minutes after the preview prices at P, not at its own clock, and every call sends priced_at = P (Q4)", () =>
    withClock(async () => {
      const P = at(NOW - 10 * MIN);
      expect(await confirmReturn(P)).toEqual({ ok: true });
      expect(state.late.mock.lastCall?.[0]).toMatchObject({ now: new Date(P) });
      expect(state.late.mock.lastCall?.[2]).toEqual(new Date(P));
      expect(state.call.mock.lastCall?.[1]).toBe("return_rental");
      expect(sent().p_request).toEqual({ returned_at: P, priced_at: P });

      expect(await confirmEarly(P)).toEqual({ ok: true, refundDue: 0 });
      expect(state.early.mock.lastCall?.[0]).toMatchObject({ now: new Date(P) });
      expect(state.early.mock.lastCall?.[2]).toEqual(new Date(P));
      expect(state.call.mock.lastCall?.[1]).toBe("return_early");
      expect(sent().p_request).toMatchObject({ returned_at: P, priced_at: P });

      expect(await confirmSwap(P)).toEqual({ ok: true, refundDue: 0 });
      expect(state.swap.mock.lastCall?.[0]).toMatchObject({ now: new Date(P) });
      expect(state.swap.mock.lastCall?.[2]).toEqual(new Date(P));
      expect(state.call.mock.lastCall?.[1]).toBe("swap_rental_unit");
      expect(sent().p_request).toEqual({ at: P, priced_at: P });
    }));

  it("Return: shown on time at P (09:20), Confirm after the end (09:35): on time, nothing charged, recorded at P", () =>
    withClock(async () => {
      clock(Date.parse("2026-12-06T02:35:00.000Z"));
      const P = "2026-12-06T02:20:00.000Z";
      expect(await confirmReturn(P)).toEqual({ ok: true });
      expect(sent().p_request).toEqual({ returned_at: P, priced_at: P });
    }));

  it("the swap's resend after charges_changed goes through the window and the compare again, and sends priced_at again", () =>
    withClock(async () => {
      const P = at(NOW - 10 * MIN);
      state.call.mockResolvedValueOnce({ ok: false, reason: "charges_changed" }).mockResolvedValueOnce({ ok: true });
      expect(await confirmSwap(P)).toEqual({ ok: true, refundDue: 0 });
      expect(state.swap).toHaveBeenCalledTimes(2);
      expect(state.swap.mock.calls.map((c) => c[2])).toEqual([new Date(P), new Date(P)]);
      expect(state.call.mock.calls.map((c) => c[2].p_request)).toEqual([
        { at: P, priced_at: P },
        { at: P, priced_at: P },
      ]);
    }));

  it("a resend whose figures moved (the payment changed them) is refused total_changed: nothing sent the second time", () =>
    withClock(async () => {
      const P = at(NOW - 10 * MIN);
      state.call.mockResolvedValueOnce({ ok: false, reason: "charges_changed" });
      state.swap
        .mockImplementationOnce(async (_c, _r, t: Date) => ({ ok: true, preview: { ...SWAP_PREVIEW }, request: { at: t.toISOString() } }))
        .mockImplementationOnce(async (_c, _r, t: Date) => ({
          ok: true,
          preview: { ...SWAP_PREVIEW, total: 40100 },
          request: { at: t.toISOString() },
        }));
      expect(await confirmSwap(P)).toMatchObject(refusedWith("total_changed"));
      expect(state.call).toHaveBeenCalledTimes(1);
    }));

  it("a resend after its P went stale is refused stale_price: nothing sent the second time", () =>
    withClock(async () => {
      const P = at(NOW - 30 * MIN);
      state.call.mockImplementationOnce(async () => {
        clock(NOW + 1);
        return { ok: false, reason: "charges_changed" };
      });
      expect(await confirmSwap(P)).toMatchObject(refusedWith("stale_price"));
      expect(state.call).toHaveBeenCalledTimes(1);
    }));

  it("the window, by this server's clock: P 29:59 and 30:00 old is sent, 30:01 is stale_price; 59 s and 60 s ahead are sent, 61 s ahead is stale_price; nothing priced or sent when stale", () =>
    withClock(async () => {
      for (const [age, ok] of [
        [29 * MIN + 59_000, true],
        [30 * MIN, true],
        [30 * MIN + 1_000, false],
        [-59_000, true],
        [-60_000, true],
        [-61_000, false],
      ] as const) {
        const P = at(NOW - age);
        for (const [name, confirm, builder] of [
          ["return", () => confirmReturn(P), state.late],
          ["return early", () => confirmEarly(P), state.early],
          ["swap", () => confirmSwap(P), state.swap],
        ] as const) {
          state.call.mockClear();
          builder.mockClear();
          const answer = await confirm();
          if (ok) {
            expect(answer, `${name} at ${age}`).toMatchObject({ ok: true });
            expect(sent().p_request, `${name} at ${age}`).toMatchObject({ priced_at: P });
          } else {
            expect(answer, `${name} at ${age}`).toMatchObject(refusedWith("stale_price"));
            expect(builder, `${name} at ${age}`).not.toHaveBeenCalled();
            expect(state.call, `${name} at ${age}`).not.toHaveBeenCalled();
          }
        }
      }
    }));

  // Check-out PR 3: the odometer and fuel beside the price, never in it.
  it("Swap sends the old vehicle's reading as check_in and the new one's as check_out, on the resend too; Return early sends check_in", () =>
    withClock(async () => {
      const P = at(NOW - 10 * MIN);
      const read = (odometer: number | null, more = {}) => ({
        rentalId: RENTAL,
        odometer,
        unit: "km" as const,
        fuel: null,
        confirmLower: false,
        reason: odometer === null ? "broken" : null,
        ...more,
      });
      const swap = (checks: never) =>
        actions.swapRental("bsr", ORDER, RENTAL, choice, P, SHOWN_SWAP as never, checks);
      state.call.mockResolvedValueOnce({ ok: false, reason: "charges_changed" });
      expect(
        await swap({ in: read(12_100, { fuel: 6 }), out: read(500, { confirmLower: true }) } as never),
      ).toEqual({ ok: true, refundDue: 0 });
      const both = {
        at: P,
        priced_at: P,
        check_in: { odometer_km: 12_100, odometer_typed: 12_100, odometer_unit: "km", fuel: 6 },
        check_out: { odometer_km: 500, odometer_typed: 500, odometer_unit: "km", confirm_lower: true },
      };
      expect(state.call.mock.calls.map((c) => c[2].p_request)).toEqual([both, both]);
      // One only: the other key isn't there at all.
      await swap({ in: null, out: read(null) } as never);
      expect(sent().p_request).toEqual({ at: P, priced_at: P, check_out: { no_reading_reason: "broken" } });

      const early = (check: never) =>
        actions.returnEarly("bsr", ORDER, RENTAL, "now", "credit", "recalculate", P, SHOWN_EARLY as never, check);
      expect(await early(read(12_100) as never)).toEqual({ ok: true, refundDue: 0 });
      expect(sent().p_request).toMatchObject({
        returned_at: P,
        priced_at: P,
        check_in: { odometer_km: 12_100, odometer_typed: 12_100, odometer_unit: "km" },
      });
      await early(null as never);
      expect(sent().p_request).not.toHaveProperty("check_in");
      // The builders never see a reading: no price can depend on one.
      expect(JSON.stringify([state.swap.mock.calls, state.early.mock.calls])).not.toMatch(/odometer|fuel/);

      // Malformed: refused before anything is priced or sent.
      state.call.mockClear();
      state.swap.mockClear();
      state.early.mockClear();
      for (const bad of [read(-1), read(1, { fuel: 9 }), read(1, { unit: "m" })]) {
        expect(await swap({ in: bad, out: null } as never)).toMatchObject(refusedWith("invalid_request"));
        expect(await swap({ in: null, out: bad } as never)).toMatchObject(refusedWith("invalid_request"));
        expect(await early(bad as never)).toMatchObject(refusedWith("invalid_request"));
      }
      expect(state.call).not.toHaveBeenCalled();
      expect(state.swap).not.toHaveBeenCalled();
      expect(state.early).not.toHaveBeenCalled();
    }));

  it("a yes is about the reading its question named: Swap's two vehicles each their own, and Return early's; at another one it asks again", () =>
    withClock(async () => {
      const P = at(NOW - 10 * MIN);
      const yes = (odometer: number, confirmedKm: number) => ({
        rentalId: RENTAL, odometer, unit: "km" as const, fuel: null,
        confirmLower: true, confirmedKm, reason: null,
      });
      const lower = (current: number, check?: string) => ({
        ok: false, reason: "lower_reading", rental_id: RENTAL, unit_id: "u", current,
        ...(check ? { check } : null),
      });
      const confirmed = () =>
        state.call.mock.calls.map(({ 2: { p_request: r } }) =>
          [r.check_in, r.check_out].map((c) => c?.confirm_lower ?? false),
        );
      // Both vehicles happen to show 12,000: only "check" tells them apart.
      const swap = () =>
        actions.swapRental("bsr", ORDER, RENTAL, choice, P, SHOWN_SWAP as never, {
          in: yes(11_900, 12_000),
          out: yes(500, 12_000),
        });
      state.call
        .mockResolvedValueOnce(lower(12_000, "check_in"))
        .mockResolvedValueOnce(lower(12_000, "check_out"));
      expect(await swap()).toMatchObject({ ok: true });
      expect(confirmed()).toEqual([[false, false], [true, false], [true, true]]);

      state.call.mockClear();
      state.call
        .mockResolvedValueOnce(lower(12_000, "check_in"))
        .mockResolvedValueOnce(lower(13_000, "check_out"));
      expect(await swap()).toEqual({ ok: false, refusal: lower(13_000, "check_out") });
      expect(confirmed()).toEqual([[false, false], [true, false]]);

      state.call.mockClear();
      state.call.mockResolvedValueOnce(lower(12_050, "check_in"));
      expect(await swap()).toEqual({ ok: false, refusal: lower(12_050, "check_in") });
      expect(confirmed()).toEqual([[false, false]]);

      const early = () =>
        actions.returnEarly("bsr", ORDER, RENTAL, "now", "credit", "recalculate", P, SHOWN_EARLY as never, yes(11_900, 12_000));
      state.call.mockClear();
      state.call.mockResolvedValueOnce(lower(12_000));
      expect(await early()).toMatchObject({ ok: true });
      expect(confirmed()).toEqual([[false, false], [true, false]]);
      state.call.mockClear();
      state.call.mockResolvedValueOnce(lower(12_050));
      expect(await early()).toEqual({ ok: false, refusal: lower(12_050) });
      expect(confirmed()).toEqual([[false, false]]);
    }));

  it("62.1 mi on a vehicle at 100.0 km (it shows 62.1): Swap, for either vehicle, and Return early ask nothing", () =>
    withClock(async () => {
      const P = at(NOW - 10 * MIN);
      const miles = {
        rentalId: RENTAL, odometer: 62.1, unit: "mi" as const, fuel: null, confirmLower: false, reason: null,
      };
      const lower = (check?: string) => ({
        ok: false, reason: "lower_reading", rental_id: RENTAL, unit_id: "u", current: 100,
        ...(check ? { check } : null),
      });
      state.call.mockClear();
      state.call.mockResolvedValueOnce(lower("check_in")).mockResolvedValueOnce(lower("check_out"));
      expect(
        await actions.swapRental("bsr", ORDER, RENTAL, choice, P, SHOWN_SWAP as never, { in: miles, out: miles }),
      ).toMatchObject({ ok: true });
      expect(state.call).toHaveBeenCalledTimes(3);
      state.call.mockClear();
      state.call.mockResolvedValueOnce(lower());
      expect(
        await actions.returnEarly("bsr", ORDER, RENTAL, "now", "credit", "recalculate", P, SHOWN_EARLY as never, miles),
      ).toMatchObject({ ok: true });
      expect(state.call).toHaveBeenCalledTimes(2);
    }));

  it("P left out or not a time: invalid_request, nothing priced or sent", () =>
    withClock(async () => {
      for (const P of [undefined, null, "", "yesterday", 1765000000000]) {
        for (const answer of [
          await confirmReturn(P as never),
          await confirmEarly(P as never),
          await confirmSwap(P as never),
        ])
          expect(answer, JSON.stringify(P)).toMatchObject(refusedWith("invalid_request"));
      }
      expect(state.late).not.toHaveBeenCalled();
      expect(state.early).not.toHaveBeenCalled();
      expect(state.swap).not.toHaveBeenCalled();
      expect(state.call).not.toHaveBeenCalled();
    }));

  it("figures left out or malformed: invalid_request, nothing priced or sent", () =>
    withClock(async () => {
      const P = at(NOW - MIN);
      // Sent straight to the actions: the helpers' defaults would fill a figure left out.
      for (const shown of [undefined, null, {}, { ...SHOWN_BACK, amount: -1 }, { ...SHOWN_BACK, late: "no" }, { ...SHOWN_BACK, pricedAs: "held" }])
        expect(
          await actions.returnRental("bsr", ORDER, RENTAL, "now", null, null, null, P, shown as never),
          JSON.stringify(shown),
        ).toMatchObject(refusedWith("invalid_request"));
      for (const shown of [undefined, null, { ...SHOWN_EARLY, credit: 1.5 }, { ...SHOWN_EARLY, credit: -1 }, { pricedAs: "booked", credit: 0 }])
        expect(
          await actions.returnEarly("bsr", ORDER, RENTAL, "now", "credit", "recalculate", P, shown as never),
          JSON.stringify(shown),
        ).toMatchObject(refusedWith("invalid_request"));
      for (const shown of [undefined, null, { ...SHOWN_SWAP, total: 1.5 }, { ...SHOWN_SWAP, laterMonths: -1 }, { ...SHOWN_SWAP, newCharged: undefined }, { ...SHOWN_SWAP, laterTotal: 1.5 }, { ...SHOWN_SWAP, laterTotal: undefined }])
        expect(
          await actions.swapRental("bsr", ORDER, RENTAL, choice, P, shown as never),
          JSON.stringify(shown),
        ).toMatchObject(refusedWith("invalid_request"));
      expect(state.late).not.toHaveBeenCalled();
      expect(state.early).not.toHaveBeenCalled();
      expect(state.swap).not.toHaveBeenCalled();
      expect(state.call).not.toHaveBeenCalled();
    }));

  it("status_changed is checked first (a stand-in: priced as a draft now, shown as booked, and the figures off too): nothing sent", () =>
    withClock(async () => {
      const P = at(NOW - MIN);
      state.orderStatus = "draft";
      expect(await confirmReturn(P, { ...SHOWN_BACK, amount: 100, late: true })).toMatchObject(refusedWith("status_changed"));
      expect(await confirmEarly(P, { ...SHOWN_EARLY, credit: 1 })).toMatchObject(refusedWith("status_changed"));
      expect(await confirmSwap(P, { ...SHOWN_SWAP, total: 1 })).toMatchObject(refusedWith("status_changed"));
      expect(state.call).not.toHaveBeenCalled();
    }));

  it("a figure other than shown (another edit, a payment, a setting, a price between the preview and Confirm): total_changed, nothing sent", () =>
    withClock(async () => {
      const P = at(NOW - MIN);
      for (const shown of [
        { ...SHOWN_BACK, late: true },
        { ...SHOWN_BACK, amount: 0 },
        { ...SHOWN_BACK, freeBooking: true },
      ])
        expect(await confirmReturn(P, shown), JSON.stringify(shown)).toMatchObject(refusedWith("total_changed"));
      for (const shown of [{ ...SHOWN_EARLY, credit: 150000 }, { ...SHOWN_EARLY, difference: 0 }])
        expect(await confirmEarly(P, shown), JSON.stringify(shown)).toMatchObject(refusedWith("total_changed"));
      for (const shown of [
        { ...SHOWN_SWAP, total: 20000 },
        { ...SHOWN_SWAP, newCharged: 50000 },
        { ...SHOWN_SWAP, unusedCredit: 30000 },
        { ...SHOWN_SWAP, laterMonths: 1 },
        { ...SHOWN_SWAP, laterTotal: 1 },
      ])
        expect(await confirmSwap(P, shown), JSON.stringify(shown)).toMatchObject(refusedWith("total_changed"));
      expect(state.call).not.toHaveBeenCalled();
    }));

  it("a time staff picked: priced and recorded at that time, P only for the window; priced_at is not sent", () =>
    withClock(async () => {
      const P = at(NOW - MIN);
      const picked = at(NOW - 3 * 60 * MIN);
      expect(await confirmReturn(P, SHOWN_BACK, picked, "Came back then")).toEqual({ ok: true });
      expect(state.late.mock.lastCall?.[2]).toEqual(new Date(picked));
      expect(sent().p_request).toEqual({ returned_at: picked, reason: "Came back then" });
      expect(await confirmEarly(P, SHOWN_EARLY, picked)).toEqual({ ok: true, refundDue: 0 });
      expect(state.early.mock.lastCall?.[2]).toEqual(new Date(picked));
      expect(sent().p_request).not.toHaveProperty("priced_at");
      expect(sent().p_request).toMatchObject({ returned_at: picked });
      // A picked time with a stale P: stale_price still.
      state.call.mockClear();
      expect(await confirmReturn(at(NOW - 31 * MIN), SHOWN_BACK, picked, "Came back then")).toMatchObject(refusedWith("stale_price"));
      expect(await confirmEarly(at(NOW - 31 * MIN), SHOWN_EARLY, picked)).toMatchObject(refusedWith("stale_price"));
      expect(state.call).not.toHaveBeenCalled();
    }));

  it("a calendar-day shop across midnight in Bangkok (Mark's example): shown ฿1,800 at 23:57:30, Confirm at 00:00:30 sends ฿1,800 priced at 23:57:30", () =>
    withClock(async () => {
      // A stand-in priced as the real one is for a ฿300 day, ten days
      // booked on calendar days from the 1st to the 10th: the credit is
      // the days after the return's date (day 4: six days, ฿1,800).
      const credit = (t: Date) => {
        const day = new Date(t.getTime() + 7 * 60 * MIN).getUTCDate();
        return (10 - day) * 30000;
      };
      state.early.mockImplementation(async (_c, _r, t: Date) => ({
        ok: true,
        preview: { credit: credit(t), leftover: "credit" },
        request: { returned_at: t.toISOString(), charge: { total: String(-credit(t)) } },
      }));
      const P = "2026-12-04T16:57:30.000Z"; // 23:57:30 on the 4th, Bangkok
      clock(Date.parse("2026-12-04T17:00:30.000Z")); // 00:00:30 on the 5th
      expect(credit(new Date(P))).toBe(180000);
      expect(credit(new Date())).toBe(150000);
      expect(await confirmEarly(P, { ...SHOWN_EARLY, credit: 180000 })).toEqual({ ok: true, refundDue: 0 });
      expect(sent().p_request).toEqual({ returned_at: P, priced_at: P, charge: { total: "-180000" } });
    }));

  // Review of PR 249 (Fable, 15 Dec 2026): Return with "Change the late
  // charge". The dialog shows the late charge computed (the "was", ฿50)
  // and the amount typed; Confirm sends both, and the action prices each
  // again at P: without staff's amount and with it. Refused total_changed
  // only when one of them moved (as PR 244's D1).
  describe("Return with staff's own late charge", () => {
    // 10:00 Bangkok on the 6th: half an hour after the rental's end (09:30).
    const LATE_NOW = Date.parse("2026-12-06T03:00:00.000Z");
    const P = at(LATE_NOW - 30_000);
    /** The late charge computed at ฿50 (or `computed`), staff's amount when typed, ฿0 a waiver. */
    const lateWith = (computed = 5000) =>
      state.late.mockImplementation(
        async (_ctx, _rental, _at: Date, override: { amount: number; reason: string } | null = null) => {
          if (override?.amount === 0)
            return { ok: true, preview: { late: true, lateFrom: "2026-12-06T02:30:00.000Z", amount: 0 }, charge: null, waive: override.reason };
          const amount = override ? override.amount : computed;
          return {
            ok: true,
            preview: { late: true, lateFrom: "2026-12-06T02:30:00.000Z", amount },
            charge: { kind: "late_return", total: String(amount) },
            waive: null,
          };
        },
      );
    const shownLate = (typed: number | null) =>
      ({ pricedAs: "booked", late: true, amount: 5000, freeBooking: false, typed }) as const;
    const confirmTyped = (amount: number, shown: unknown = shownLate(amount), waiveReason: string | null = null) =>
      actions.returnRental("bsr", ORDER, RENTAL, "now", waiveReason, null, { amount, reason: "Regular" }, P, shown as never);
    const lateClock = (run: () => Promise<void>) =>
      withClock(async () => {
        clock(LATE_NOW);
        await run();
      });

    it("฿50 late, ฿30 typed with a reason: sent once with ฿30, priced and recorded at P", () =>
      lateClock(async () => {
        lateWith();
        expect(await confirmTyped(3000)).toEqual({ ok: true });
        expect(state.call).toHaveBeenCalledTimes(1);
        expect(sent().p_request).toEqual({
          returned_at: P,
          priced_at: P,
          late_charge: { kind: "late_return", total: "3000" },
        });
        for (const c of state.late.mock.calls) expect(c[0]).toMatchObject({ now: new Date(P) });
      }));

    it("฿0 typed with a reason: sent once as a waiver with that reason", () =>
      lateClock(async () => {
        lateWith();
        expect(await confirmTyped(0)).toEqual({ ok: true });
        expect(state.call).toHaveBeenCalledTimes(1);
        expect(sent().p_request).toEqual({ returned_at: P, priced_at: P, waive_reason: "Regular" });
      }));

    it("the computed late charge moved between the preview and Confirm (฿50 shown, ฿100 now): total_changed, nothing sent", () =>
      lateClock(async () => {
        lateWith(10000);
        expect(await confirmTyped(3000)).toMatchObject(refusedWith("total_changed"));
        expect(state.call).not.toHaveBeenCalled();
      }));

    it("the amount typed is not the one shown: total_changed, nothing sent", () =>
      lateClock(async () => {
        lateWith();
        expect(await confirmTyped(3000, shownLate(2500))).toMatchObject(refusedWith("total_changed"));
        expect(state.call).not.toHaveBeenCalled();
      }));

    it("staff's amount without the figure it came to: invalid_request, nothing priced or sent", () =>
      lateClock(async () => {
        lateWith();
        expect(await confirmTyped(3000, { ...shownLate(null), typed: undefined })).toMatchObject(refusedWith("invalid_request"));
        expect(state.call).not.toHaveBeenCalled();
      }));

    it("the waive checkbox is as before: the computed ฿50 shown, the waiver sent with its reason", () =>
      lateClock(async () => {
        lateWith();
        expect(
          await actions.returnRental("bsr", ORDER, RENTAL, "now", "Regular", null, null, P, {
            pricedAs: "booked",
            late: true,
            amount: 5000,
            freeBooking: false,
          } as never),
        ).toEqual({ ok: true });
        expect(state.call).toHaveBeenCalledTimes(1);
        expect(sent().p_request).toEqual({ returned_at: P, priced_at: P, waive_reason: "Regular" });
      }));

    // Issue 253 (c), a regression from PR 249: late, "Change the late
    // charge" ticked and ฿30 typed, then a return time picked before the
    // booked end. The preview is no longer late, so the dialog sends no
    // override (Mark, 15 Dec 2026): the on-time return is saved as it is
    // without the box. The ฿30 stays in the form, and back at a late time
    // it is sent again. What the dialog sends is returnLateOverride()'s.
    describe("the return time moved off and back on late with ฿30 typed (issue 253 c)", () => {
      const END = Date.parse("2026-12-06T02:30:00.000Z"); // 09:30 Bangkok, the booked end
      const LATE_FROM = "2026-12-06T02:30:00.000Z";
      // As lateChargeFor(): not late before the end (no amount, no
      // charge, whatever is typed); late after it at ฿50, or staff's amount.
      const lateFromEnd = () =>
        state.late.mockImplementation(
          async (_ctx, _rental, t: Date, override: { amount: number; reason: string } | null = null) => {
            if (t.getTime() < END)
              return { ok: true, preview: { late: false, lateFrom: LATE_FROM, amount: null }, charge: null, waive: null };
            const amount = override ? override.amount : 5000;
            return {
              ok: true,
              preview: { late: true, lateFrom: LATE_FROM, amount },
              charge: { kind: "late_return", total: String(amount) },
              waive: null,
            };
          },
        );
      const typed30 = { on: true, amount: "30", reason: "Regular" };
      // 09:00 Bangkok: before the booked end, an hour back, so with a reason.
      const picked = at(END - 30 * MIN);
      /** The dialog's Confirm for a preview: the override it sends and the figures it shows. */
      const confirmAs = (
        asked: string,
        reason: string | null,
        preview: { late: boolean; amount: number | null },
        change: { on: boolean; amount: string; reason: string },
      ) => {
        const override = returnLateOverride({ late: preview, waiving: false, change, currency: "THB" });
        return actions.returnRental("bsr", ORDER, RENTAL, asked, null, reason, override === "bad" ? null : override, P, {
          pricedAs: "booked",
          late: preview.late,
          amount: preview.amount,
          freeBooking: false,
          typed: override === null || override === "bad" ? null : override.amount,
        } as never);
      };

      it("late, ฿30 typed, then a time before the end: saved on time with no override, as with the box off; back to late: ฿30 saved", () =>
        lateClock(async () => {
          lateFromEnd();
          const onTime = { late: false, amount: null };
          // The same return with the box never ticked: what an on-time return saves.
          expect(await confirmAs(picked, "Came back then", onTime, noLateChange)).toEqual({ ok: true });
          const untouched = sent().p_request;
          expect(untouched).toEqual({ returned_at: picked, reason: "Came back then" });
          state.call.mockClear();
          // Ticked, ฿30 typed while late, then the earlier time: no override, no total_changed.
          expect(await confirmAs(picked, "Came back then", onTime, typed30)).toEqual({ ok: true });
          expect(returnLateOverride({ late: onTime, waiving: false, change: typed30, currency: "THB" })).toBeNull();
          expect(state.call).toHaveBeenCalledTimes(1);
          expect(sent().p_request).toEqual(untouched);
          // Every pricing at the picked time was without staff's amount.
          for (const c of state.late.mock.calls) expect(c[3] ?? null).toBeNull();
          state.call.mockClear();
          state.late.mockClear();
          // Back to now (late, ฿50 computed) with ฿30 still typed: ฿30 saved (PR 249's example).
          expect(await confirmAs("now", null, { late: true, amount: 5000 }, typed30)).toEqual({ ok: true });
          expect(state.call).toHaveBeenCalledTimes(1);
          expect(sent().p_request).toEqual({
            returned_at: P,
            priced_at: P,
            late_charge: { kind: "late_return", total: "3000" },
          });
        }));

      it("an amount that can't be read left in the box blocks Confirm only while the preview is late", () => {
        const bad = { on: true, amount: "3x", reason: "Regular" };
        const late = { late: true, amount: 5000 };
        const onTime = { late: false, amount: null };
        expect(returnLateOverride({ late, waiving: false, change: bad, currency: "THB" })).toBe("bad");
        expect(returnLateOverride({ late: onTime, waiving: false, change: bad, currency: "THB" })).toBeNull();
        // Not priced yet: nothing sent either.
        expect(returnLateOverride({ late: undefined, waiving: false, change: typed30, currency: "THB" })).toBeNull();
        // Late: staff's amount is sent; waiving or nothing to pay sends none, as today.
        expect(returnLateOverride({ late, waiving: false, change: typed30, currency: "THB" })).toEqual({ amount: 3000, reason: "Regular" });
        expect(returnLateOverride({ late, waiving: true, change: typed30, currency: "THB" })).toBeNull();
        expect(returnLateOverride({ late: { late: true, amount: 0 }, waiving: false, change: typed30, currency: "THB" })).toBeNull();
      });

      // The waive box (Mark, 15 Dec 2026): ticked with no reason while
      // late, then a time before the end. The box is gone, so the waiver
      // counts only while the preview is late with something to pay: the
      // tick and reason stay in the form, and back at a late time apply again.
      it("late, Waive ticked with no reason, then a time before the end: Confirm open, saved as with Waive never ticked", () =>
        lateClock(async () => {
          lateFromEnd();
          const onTime = { late: false, amount: null };
          const waiver = returnWaiver({ late: onTime, waive: true, why: "" });
          expect(waiver).toEqual({ waiving: false, reason: null, needsReason: false });
          const never = returnWaiver({ late: onTime, waive: false, why: "" });
          expect(await confirmAs(picked, "Came back then", onTime, noLateChange)).toEqual({ ok: true });
          const untouched = sent().p_request;
          state.call.mockClear();
          expect(
            await actions.returnRental("bsr", ORDER, RENTAL, picked, waiver.reason, "Came back then", null, P, {
              pricedAs: "booked",
              late: false,
              amount: null,
              freeBooking: false,
              typed: null,
            } as never),
          ).toEqual({ ok: true });
          expect(waiver.reason).toBe(never.reason);
          expect(state.call).toHaveBeenCalledTimes(1);
          expect(sent().p_request).toEqual(untouched);
          expect(sent().p_request).not.toHaveProperty("waive_reason");
        }));

      // Issue 258 item 2: the request above can't tell, because the server
      // drops a waive reason on a return that isn't late. What tells is the
      // reason the dialog gives returnRental(), with a real one typed: a
      // waiver that applied on an on-time time would send "Regular" here
      // (and e2e/late-dialog.spec.ts reads it from the dialog's own request).
      it("late, Waive ticked with a reason typed, then a time before the end: no waive reason given to returnRental; back late, it is", () => {
        const onTime = { late: false, amount: null };
        const late = { late: true, amount: 5000 };
        expect(returnWaiver({ late: onTime, waive: true, why: "Regular" })).toEqual({
          waiving: false,
          reason: null,
          needsReason: false,
        });
        expect(returnWaiver({ late, waive: true, why: "Regular" })).toEqual({
          waiving: true,
          reason: "Regular",
          needsReason: false,
        });
      });

      it("back to a late time with Waive still ticked: Confirm waits for the reason again; with one, the waiver is sent", () =>
        lateClock(async () => {
          lateFromEnd();
          const late = { late: true, amount: 5000 };
          expect(returnWaiver({ late, waive: true, why: "" })).toEqual({
            waiving: true,
            reason: "",
            needsReason: true,
          });
          const waiver = returnWaiver({ late, waive: true, why: "Regular" });
          expect(waiver).toEqual({ waiving: true, reason: "Regular", needsReason: false });
          expect(
            await actions.returnRental("bsr", ORDER, RENTAL, "now", waiver.reason, null, null, P, {
              pricedAs: "booked",
              late: true,
              amount: 5000,
              freeBooking: false,
              typed: null,
            } as never),
          ).toEqual({ ok: true });
          expect(state.call).toHaveBeenCalledTimes(1);
          expect(sent().p_request).toEqual({ returned_at: P, priced_at: P, waive_reason: "Regular" });
          // Nothing to pay: nothing to waive, so no reason is waited for.
          expect(returnWaiver({ late: { late: true, amount: 0 }, waive: true, why: "" })).toEqual({
            waiving: false,
            reason: null,
            needsReason: false,
          });
        }));
    });

    // Issue 253 (d): the two pins PR 249 left out. Each is refused
    // invalid_request with nothing priced or sent.
    it("a typed figure sent without staff's amount: invalid_request, nothing priced or sent", () =>
      lateClock(async () => {
        lateWith();
        expect(
          await actions.returnRental("bsr", ORDER, RENTAL, "now", null, null, null, P, shownLate(3000) as never),
        ).toMatchObject(refusedWith("invalid_request"));
        expect(state.late).not.toHaveBeenCalled();
        expect(state.call).not.toHaveBeenCalled();
      }));

    it("a typed figure that is not a whole number of minor units at or above 0: invalid_request, nothing priced or sent", () =>
      lateClock(async () => {
        lateWith();
        for (const typed of ["3000", -3000, 30.5, Number.NaN, true]) {
          expect(await confirmTyped(3000, { ...shownLate(null), typed }), String(typed)).toMatchObject(
            refusedWith("invalid_request"),
          );
        }
        expect(state.late).not.toHaveBeenCalled();
        expect(state.call).not.toHaveBeenCalled();
      }));
  });
});

// Issue 259 item 2: Return early, recalculated, on a rental whose period
// lines carry two tax rates can't be priced yet (item 1, decided, not
// built): earlyReturnFor() throws credit_exceeds_base. The actions answer
// it as a refusal, matched by the error's code, never its words; the
// preview carries the rental's special price, as "keep" previews it, so
// the dialog still offers that choice. Any other throw is not theirs to
// answer.
describe("issue 259 item 2: Return early's credit_exceeds_base is a refusal", () => {
  const SPECIAL = { rentalId: RENTAL, amount: 80000, days: 4, percentBp: 3333 };
  const exceeds = async () => {
    const { QuoteError } = await import("@mango/core/quote");
    return new QuoteError("credit_exceeds_base", "words that may change");
  };
  /** Recalculated or a new price throws `error`; kept, it prices with the special price. */
  const throwsUnlessKept = (error: Error) =>
    state.early.mockImplementation(async (_ctx, _rental, at: Date, leftover, choice) => {
      if (choice !== "keep") throw error;
      return {
        ok: true,
        preview: { credit: 20000, leftover, special: SPECIAL, difference: 0 },
        request: { returned_at: at.toISOString(), charge: { kind: "early_return" }, price_change: "keep" },
      };
    });

  it("the preview, recalculated or at a new price: refused credit_exceeds_base with the special price", async () => {
    throwsUnlessKept(await exceeds());
    for (const choice of [undefined, "recalculate", { amount: 50000, reason: "Regular" }] as const) {
      expect(
        await actions.previewReturnEarly("bsr", ORDER, RENTAL, HALF_PAST, "credit", choice),
        JSON.stringify(choice),
      ).toEqual({ ok: false, refusal: { ok: false, reason: "credit_exceeds_base", special: SPECIAL } });
      expect(state.early.mock.lastCall?.[4]).toBe("keep");
    }
    expect(state.call).not.toHaveBeenCalled();
  });

  it("the preview, kept: priced as usual", async () => {
    throwsUnlessKept(await exceeds());
    expect(await actions.previewReturnEarly("bsr", ORDER, RENTAL, HALF_PAST, "credit", "keep")).toMatchObject({
      ok: true,
      preview: { credit: 20000, difference: 0, special: SPECIAL },
    });
  });

  it("Confirm, recalculated: refused credit_exceeds_base, nothing sent; kept: sent", async () => {
    throwsUnlessKept(await exceeds());
    const P = new Date().toISOString();
    expect(
      await actions.returnEarly("bsr", ORDER, RENTAL, HALF_PAST, "credit", "recalculate", P, SHOWN_EARLY),
    ).toMatchObject({ ok: false, refusal: { ok: false, reason: "credit_exceeds_base" } });
    expect(state.call).not.toHaveBeenCalled();
    expect(
      await actions.returnEarly("bsr", ORDER, RENTAL, HALF_PAST, "credit", "keep", P, {
        pricedAs: "booked",
        credit: 20000,
        difference: 0,
      }),
    ).toEqual({ ok: true, refundDue: 0 });
    expect(state.call).toHaveBeenCalledWith(expect.anything(), "return_early", expect.anything());
  });

  it("kept throws too: refused credit_exceeds_base without a special price", async () => {
    state.early.mockImplementation(async () => {
      throw await exceeds();
    });
    expect(await actions.previewReturnEarly("bsr", ORDER, RENTAL, HALF_PAST, "credit", "recalculate")).toEqual({
      ok: false,
      refusal: { ok: false, reason: "credit_exceeds_base" },
    });
  });

  it("another code, or an error whose words say credit_exceeds_base: thrown as before", async () => {
    const { QuoteError } = await import("@mango/core/quote");
    for (const error of [new QuoteError("bad_input", "credit_exceeds_base"), new Error("credit_exceeds_base")]) {
      throwsUnlessKept(error);
      await expect(
        actions.previewReturnEarly("bsr", ORDER, RENTAL, HALF_PAST, "credit", "recalculate"),
      ).rejects.toBe(error);
      await expect(
        actions.returnEarly("bsr", ORDER, RENTAL, HALF_PAST, "credit", "recalculate", new Date().toISOString(), SHOWN_EARLY),
      ).rejects.toBe(error);
    }
    expect(state.call).not.toHaveBeenCalled();
  });
});

// Issue 119: Reserve and Hold of a draft price it again and show it, even
// unchanged; Confirm sends the figures shown, and the action prices again
// and refuses status_changed (first), then total_changed, sending nothing.
// What it sends: the charges, the charges they replace, "priced_as":
// "draft", and the coupon kept or "coupon_off", on every Reserve and Hold.
describe("issue 119: Reserve and Hold of a draft", () => {
  const sent = () => state.call.mock.lastCall?.[2] as { p_request: Record<string, unknown> };
  const repriced = (over: Record<string, unknown>) =>
    state.reprice.mockResolvedValue({
      ok: true,
      repriced: { replace: [], charges: [], total: 100, was: 90, pricedAs: "draft", coupon: null, ...over },
    });
  // The page always sends the deposit and the lines it showed; the draft here has none.
  const SHOWN = { total: 100, was: 90, couponOff: false, seen: { deposit: 0, lines: [] } };
  const refusedWith = (reason: string) => ({ ok: false, refusal: { reason } });

  it("the preview prices the draft again with `reserve` and says what it shows", async () => {
    repriced({ couponOff: true });
    expect(await actions.previewReserve("bsr", ORDER)).toEqual({
      ok: true,
      total: 100,
      was: 90,
      couponOff: true,
      pricedAs: "draft",
      seenWas: { deposit: 0, lines: [] },
      seen: { deposit: 0, lines: [] },
    });
    expect(state.reprice).toHaveBeenLastCalledWith(expect.anything(), { reserve: true });
    expect(state.call).not.toHaveBeenCalled();
  });

  it("the preview of an order that is not a draft: not_draft", async () => {
    repriced({ pricedAs: "booked" });
    expect(await actions.previewReserve("bsr", ORDER)).toMatchObject(refusedWith("not_draft"));
  });

  for (const how of ["reserve", "hold"] as const) {
    it(`${how}: shown as priced: ${how}_order with the charges, the replaced, priced_as and no coupon key on an order with none`, async () => {
      repriced({ charges: [{ kind: "booking", lines: [] }], replace: [{ charge_id: "c0", allocated: "0" }] });
      expect(await actions.reserveOrHold("bsr", ORDER, how, "draft", SHOWN)).toEqual({ ok: true });
      expect(state.call.mock.lastCall?.[1]).toBe(`${how}_order`);
      expect(sent()).toEqual({
        p_tenant_id: "t1",
        p_order_id: ORDER,
        p_request: {
          charges: [{ kind: "booking", lines: [] }],
          replace: [{ charge_id: "c0", allocated: "0" }],
          priced_as: "draft",
        },
      });
    });

    it(`${how}: the coupon kept is sent with what it takes now`, async () => {
      repriced({ coupon: { coupon_id: "c1", amount: "5000" } });
      expect(await actions.reserveOrHold("bsr", ORDER, how, "draft", SHOWN)).toEqual({ ok: true });
      expect(sent().p_request).toEqual({
        charges: [],
        replace: [],
        priced_as: "draft",
        coupon: { coupon_id: "c1", amount: "5000" },
      });
    });

    it(`${how}: the coupon off is sent as coupon_off, with no coupon`, async () => {
      repriced({ couponOff: true });
      expect(await actions.reserveOrHold("bsr", ORDER, how, "draft", { ...SHOWN, couponOff: true })).toEqual({
        ok: true,
      });
      expect(sent().p_request).toEqual({ charges: [], replace: [], priced_as: "draft", coupon_off: true });
    });

    it(`${how}: priced as booked at Confirm (reserved meanwhile), the total off too: status_changed, nothing sent`, async () => {
      repriced({ pricedAs: "booked", total: 150 });
      expect(await actions.reserveOrHold("bsr", ORDER, how, "draft", SHOWN)).toMatchObject(
        refusedWith("status_changed"),
      );
      expect(state.call).not.toHaveBeenCalled();
    });

    it(`${how}: the total, the was, or whether the coupon comes off differs from what was shown: total_changed, nothing sent`, async () => {
      for (const over of [{ total: 101 }, { was: 89 }, { couponOff: true }]) {
        repriced(over);
        expect(await actions.reserveOrHold("bsr", ORDER, how, "draft", SHOWN), JSON.stringify(over)).toMatchObject(
          refusedWith("total_changed"),
        );
      }
      expect(state.call).not.toHaveBeenCalled();
    });

    it(`${how}: the same total, but the deposit is another than was shown: total_changed, nothing sent`, async () => {
      repriced({ charges: [{ kind: "booking", total: "100", deposit: "300000", lines: [] }] });
      expect(await actions.reserveOrHold("bsr", ORDER, how, "draft", SHOWN)).toMatchObject(
        refusedWith("total_changed"),
      );
      expect(state.call).not.toHaveBeenCalled();
    });

    it(`${how}: the re-price's own refusal (coupon_not_valid) comes back, nothing sent`, async () => {
      state.reprice.mockResolvedValue({ ok: false, reason: "coupon_not_valid" });
      expect(await actions.reserveOrHold("bsr", ORDER, how, "draft", SHOWN)).toMatchObject(
        refusedWith("coupon_not_valid"),
      );
      expect(state.call).not.toHaveBeenCalled();
    });
  }

  for (const how of ["reserve", "hold"] as const)
    it(`${how}: refused as taken: the order in the way of that line is named, a canceled rental not counted among the lines`, async () => {
      repriced({});
      const second = "00000000-0000-4000-8000-0000000000d7";
      state.other = {
        id: "00000000-0000-4000-8000-0000000000a7",
        parent_rental_id: null,
        product_id: second,
        product_type: "vehicle",
        status: "draft",
        starts_at: "2026-12-07T02:30:00.000Z",
        ends_at: "2026-12-08T02:30:00.000Z",
        picked_up_at: null,
        returned_at: null,
      };
      state.productOrders = [
        {
          order_id: "o-other",
          number: 1038,
          pickup_at: "2026-12-06T03:00:00.000Z",
          return_at: "2026-12-09T03:00:00.000Z",
          units: [{ unit_id: "00000000-0000-4000-8000-0000000000e2" }],
        },
      ];
      try {
        for (const [status, line] of [
          ["draft", 1],
          ["canceled", 0],
        ] as const) {
          state.rentalStatus = status;
          for (const reason of ["unavailable", "unit_taken"]) {
            state.call.mockResolvedValue({ ok: false, reason, line });
            expect(await actions.reserveOrHold("bsr", ORDER, how, "draft", SHOWN)).toMatchObject({
              ok: false,
              refusal: { reason },
              overlap: { orderId: "o-other", number: 1038 },
            });
            expect(state.productOrdersAsked.at(-1)).toEqual([
              "t1",
              second,
              "2026-12-07T02:30:00.000Z",
              "2026-12-08T02:30:00.000Z",
              ORDER,
            ]);
          }
        }
        // Another refusal asks nothing.
        state.productOrdersAsked.length = 0;
        state.call.mockResolvedValue({ ok: false, reason: "customer_needed" });
        await actions.reserveOrHold("bsr", ORDER, how, "draft", SHOWN);
        expect(state.productOrdersAsked).toEqual([]);
      } finally {
        state.other = null;
        state.rentalStatus = "booked";
        state.productOrders = [];
      }
    });

  it("how, the status shown and the figures shown are required: anything else is invalid_request before anything is priced or sent", async () => {
    const reserveOrHold = actions.reserveOrHold as (...args: unknown[]) => ReturnType<typeof actions.reserveOrHold>;
    const bad = refusedWith("invalid_request");
    for (const args of [
      ["confirm", "draft", SHOWN],
      [undefined, "draft", SHOWN],
      ["reserve", "held", SHOWN],
      ["reserve", "draft"],
      ["reserve", "draft", { total: 100, was: 90 }],
      ["reserve", "draft", { ...SHOWN, couponOff: "no" }],
      ["reserve", "draft", { ...SHOWN, total: -1 }],
      ["reserve", "draft", { ...SHOWN, seen: undefined }],
      ["reserve", "draft", { ...SHOWN, seen: { deposit: 0, lines: [{ amount: "1" }] } }],
    ])
      expect(await reserveOrHold("bsr", ORDER, ...args), JSON.stringify(args)).toMatchObject(bad);
    expect(state.reprice).not.toHaveBeenCalled();
    expect(state.call).not.toHaveBeenCalled();
  });
});

// Issue 299 (Mark, 17 Dec 2026, Q5: B + C): on a held or booked order's
// change of dates, a coupon the shop changed is kept as booked
// (coupon_kept_as_booked, sent only when such a change was set aside) and
// one the new dates break comes off (coupon_dropped, shown in the preview).
// Item 2: a Confirm whose re-price refuses answers status_changed first.
describe("issue 299: a booked order's coupon kept or dropped; status_changed first", () => {
  const asked = [{ rentalId: RENTAL, startsAt: "2026-12-05T02:30:00.000Z", endsAt: HALF_PAST }];
  const sent = () => state.call.mock.lastCall?.[2] as { p_request: Record<string, unknown> };
  const repriced = (over: Record<string, unknown>) =>
    state.reprice.mockResolvedValue({
      ok: true,
      repriced: { replace: [], charges: [], total: 100, was: 90, pricedAs: "booked", couponAmount: "9000", ...over },
    });
  const refusedWith = (reason: string) => ({ ok: false, refusal: { reason } });

  it("the preview says when the coupon comes off", async () => {
    repriced({ couponAmount: null, couponDropped: true });
    expect(await actions.previewChangeDates("bsr", ORDER, asked)).toMatchObject({
      ok: true,
      couponDropped: true,
      couponOff: false,
    });
    repriced({});
    expect(await actions.previewChangeDates("bsr", ORDER, asked)).toMatchObject({ ok: true, couponDropped: false });
  });

  it("kept as booked: coupon_kept_as_booked beside the amount; no key when nothing was set aside", async () => {
    repriced({ couponKeptAsBooked: true });
    expect(await actions.changeDates("bsr", ORDER, asked, undefined, "booked", SHOWN)).toEqual({ ok: true });
    expect(sent().p_request).toMatchObject({ coupon_amount: "9000", coupon_kept_as_booked: true, priced_as: "booked" });
    expect(sent().p_request).not.toHaveProperty("coupon_dropped");
    repriced({});
    expect(await actions.changeDates("bsr", ORDER, asked, undefined, "booked", SHOWN)).toEqual({ ok: true });
    expect(sent().p_request).not.toHaveProperty("coupon_kept_as_booked");
  });

  it("comes off: coupon_dropped beside a null amount, when the preview said so", async () => {
    repriced({ couponAmount: null, couponDropped: true });
    expect(
      await actions.changeDates("bsr", ORDER, asked, undefined, "booked", { ...SHOWN, couponDropped: true }),
    ).toEqual({ ok: true });
    expect(sent().p_request).toMatchObject({ coupon_amount: null, coupon_dropped: true, priced_as: "booked" });
    expect(sent().p_request).not.toHaveProperty("coupon_off");
  });

  it("comes off at Confirm but the preview did not say so (or the other way round): total_changed, nothing sent", async () => {
    repriced({ couponAmount: null, couponDropped: true });
    expect(await actions.changeDates("bsr", ORDER, asked, undefined, "booked", SHOWN)).toMatchObject(
      refusedWith("total_changed"),
    );
    repriced({});
    expect(
      await actions.changeDates("bsr", ORDER, asked, undefined, "booked", { ...SHOWN, couponDropped: true }),
    ).toMatchObject(refusedWith("total_changed"));
    expect(state.call).not.toHaveBeenCalled();
  });

  it("couponDropped shown as anything but true or false: invalid_request, nothing priced or sent", async () => {
    const changeDates = actions.changeDates as (...args: unknown[]) => ReturnType<typeof actions.changeDates>;
    expect(
      await changeDates("bsr", ORDER, asked, undefined, "booked", { ...SHOWN, couponDropped: "yes" }),
    ).toMatchObject(refusedWith("invalid_request"));
    expect(state.reprice).not.toHaveBeenCalled();
    expect(state.call).not.toHaveBeenCalled();
  });

  it("item 2: a refused re-price on an order whose status changed since the preview: status_changed first, nothing sent", async () => {
    state.reprice.mockResolvedValue({ ok: false, reason: "coupon_not_valid" });
    state.pricedAsNow = "draft";
    expect(await actions.changeDates("bsr", ORDER, asked, undefined, "booked", SHOWN)).toMatchObject(
      refusedWith("status_changed"),
    );
    state.pricedAsNow = "booked";
    expect(await actions.swapCoupon("bsr", ORDER, "TEN", "draft", SHOWN_COUPON)).toMatchObject(
      refusedWith("status_changed"),
    );
    expect(await actions.reserveOrHold("bsr", ORDER, "reserve", "draft", { ...SHOWN, seen: { deposit: 0, lines: [] } })).toMatchObject(
      refusedWith("status_changed"),
    );
    expect(state.call).not.toHaveBeenCalled();
  });

  it("item 2: the status unchanged, the re-price's own refusal comes back", async () => {
    state.reprice.mockResolvedValue({ ok: false, reason: "coupon_not_valid" });
    state.pricedAsNow = "booked";
    expect(await actions.changeDates("bsr", ORDER, asked, undefined, "booked", SHOWN)).toMatchObject(
      refusedWith("coupon_not_valid"),
    );
    state.pricedAsNow = "draft";
    expect(await actions.swapCoupon("bsr", ORDER, "TEN", "draft", SHOWN_COUPON)).toMatchObject(
      refusedWith("coupon_not_valid"),
    );
    expect(await actions.reserveOrHold("bsr", ORDER, "reserve", "draft", { ...SHOWN, seen: { deposit: 0, lines: [] } })).toMatchObject(
      refusedWith("coupon_not_valid"),
    );
    expect(state.call).not.toHaveBeenCalled();
  });
});

// Issue 303 (Mark, 18 Dec 2026, Q1 A): an added rental never touches the
// order's coupon. A re-price of an addition alone says so (couponUntouched,
// no amount): Change dates sends "coupon_untouched": true and no amount;
// Cancel sends no coupon key.
describe("issue 303: an added rental's change leaves the order's coupon untouched", () => {
  const asked = [{ rentalId: RENTAL, startsAt: "2026-12-05T02:30:00.000Z", endsAt: HALF_PAST }];
  const sent = () => state.call.mock.lastCall?.[2] as { p_request: Record<string, unknown> };
  const untouched = () =>
    state.reprice.mockResolvedValue({
      ok: true,
      repriced: { replace: [], charges: [], total: 100, was: 90, pricedAs: "booked", couponUntouched: true },
    });

  it("Change dates: coupon_untouched sent, with no coupon amount and no other coupon key", async () => {
    untouched();
    expect(await actions.changeDates("bsr", ORDER, asked, undefined, "booked", SHOWN)).toEqual({ ok: true });
    expect(state.call.mock.lastCall?.[1]).toBe("change_rental_dates");
    expect(sent().p_request).toMatchObject({ coupon_untouched: true, priced_as: "booked" });
    for (const key of ["coupon_amount", "coupon_off", "coupon_kept_as_booked", "coupon_dropped"])
      expect(sent().p_request).not.toHaveProperty(key);
  });

  it("Cancel: no coupon key sent at all", async () => {
    state.other = stays();
    state.reprice.mockResolvedValue(cancelPriced(90000));
    expect(await actions.cancelRental("bsr", ORDER, RENTAL, SHOWN_CANCEL)).toEqual({ ok: true });
    expect(state.call.mock.lastCall?.[1]).toBe("cancel_rental");
    expect(Object.keys(sent().p_request).filter((k) => k.startsWith("coupon"))).toEqual([]);
  });
});

// Cancel rental shows the whole order's new total first (24 Dec 2026); its
// figures go back with Confirm, which prices again and compares every one.
describe("Cancel rental: shown first, and compared on Confirm", () => {
  const refusedWith = (reason: string) => ({ ok: false, refusal: { reason } });
  const cancel = (shown: unknown = SHOWN_CANCEL) =>
    actions.cancelRental("bsr", ORDER, RENTAL, shown as ShownCancel);

  beforeEach(() => {
    state.other = stays();
    state.reprice.mockResolvedValue(cancelPriced(90000));
  });

  it("the preview: the figures, and nothing is sent; Confirm with them is sent", async () => {
    const got = await actions.previewCancelRental("bsr", ORDER, RENTAL);
    expect(got).toEqual({ ok: true, shown: SHOWN_CANCEL, extras: [], staffCharge: null, depositBack: 0, atOnce: true });
    expect(state.call).not.toHaveBeenCalled();
    expect(await cancel()).toEqual({ ok: true });
    expect(state.call.mock.lastCall?.[1]).toBe("cancel_rental");
    expect(state.call.mock.lastCall?.[2]).toEqual({
      p_tenant_id: "t1",
      p_order_id: ORDER,
      p_rental_id: RENTAL,
      p_request: {
        replace: [{ charge_id: CHARGE, allocated: "0" }],
        charges: cancelPriced(90000).repriced.charges,
        priced_as: "booked",
      },
    });
  });

  it("trap 2: ฿500 paid after the figures were shown: total_changed, nothing sent; the new preview says ฿400 is owed", async () => {
    state.view = viewOf(50000);
    state.reprice.mockResolvedValue(
      cancelPriced(90000, { replace: [{ charge_id: CHARGE, allocated: "50000" }], charges: [{ total: "-90000", lines: [] }] }),
    );
    expect(await cancel()).toMatchObject(refusedWith("total_changed"));
    expect(state.call).not.toHaveBeenCalled();
    expect(await actions.previewCancelRental("bsr", ORDER, RENTAL)).toMatchObject({
      ok: true,
      shown: { before: 180000, total: 90000, balance: 40000 },
    });
  });

  it("trap 2: a payment that lands while Confirm is pricing: total_changed, nothing sent", async () => {
    // Priced with nothing paid; the read just after it has ฿500.
    state.view = viewOf(50000);
    expect(await cancel()).toMatchObject(refusedWith("total_changed"));
    expect(state.call).not.toHaveBeenCalled();
  });

  it("the X, with no window: sent while nothing is to be said; a deposit taken since, which no figure shows: refused", async () => {
    const unasked = () => actions.cancelRental("bsr", ORDER, RENTAL, SHOWN_CANCEL, true);
    expect(await unasked()).toEqual({ ok: true });
    expect(state.call).toHaveBeenCalledTimes(1);
    state.view = { ...viewOf(), deposits: { required: [], taken: [{ mode: "charge", left: 200000, events: [] }] } };
    expect(await actions.previewCancelRental("bsr", ORDER, RENTAL)).toMatchObject({
      ok: true,
      atOnce: false,
      depositBack: 200000,
    });
    expect(await unasked()).toMatchObject(refusedWith("total_changed"));
    expect(state.call).toHaveBeenCalledTimes(1);
    // From the window it goes: staff read what it says.
    expect(await cancel()).toEqual({ ok: true });
  });

  it("an extra charge typed by staff for the bike that goes: never at once, and the window says it stays", async () => {
    const was = viewOf();
    state.view = {
      ...was,
      lines: [...was.lines, { ...viewLine(RENTAL, 50000), id: "typed", charge_id: "staff", kind: "manual" }],
      charges: [...was.charges, { id: "staff", kind: "staff_charge", status: "open", total: 50000, deposit: 0 }],
      money: {
        ...was.money,
        open: 230000,
        charges: [...was.money.charges, { charge_id: "staff", status: "open", total: 50000, allocated: 0, from_credit: 0 }],
      },
    };
    const got = await actions.previewCancelRental("bsr", ORDER, RENTAL);
    expect(got).toMatchObject({
      ok: true,
      atOnce: false,
      staffCharge: { count: 1, amount: 50000, removable: true },
      shown: { before: 230000, total: 140000, balance: 140000 },
    });
    if (!got.ok) return;
    expect(await actions.cancelRental("bsr", ORDER, RENTAL, got.shown, true)).toMatchObject(refusedWith("total_changed"));
    expect(state.call).not.toHaveBeenCalled();
    expect(await cancel(got.shown)).toEqual({ ok: true });
  });

  it("trap 3: a second press after a lost answer: canceled already, nothing priced or sent, and the page is read again", async () => {
    state.other = stays();
    state.rentalStatus = "canceled";
    expect(await cancel()).toMatchObject(refusedWith("rental_canceled"));
    expect(await actions.previewCancelRental("bsr", ORDER, RENTAL)).toMatchObject(refusedWith("rental_canceled"));
    expect(state.reprice).not.toHaveBeenCalled();
    expect(state.call).not.toHaveBeenCalled();
    expect(state.revalidated).toContain(`/bsr/orders/${ORDER}`);
  });

  it("the last bike of the order: last_rental, also when the other one was canceled; nothing priced", async () => {
    for (const other of [null, stays({ status: "canceled" }), stays({ parent_rental_id: RENTAL })]) {
      state.other = other;
      expect(await actions.previewCancelRental("bsr", ORDER, RENTAL)).toMatchObject(refusedWith("last_rental"));
      expect(await cancel()).toMatchObject(refusedWith("last_rental"));
    }
    expect(state.reprice).not.toHaveBeenCalled();
    expect(state.call).not.toHaveBeenCalled();
  });

  it("a bike that is out: not_cancellable, nothing priced", async () => {
    state.pickedUp = "2026-12-05T02:31:00.000Z";
    try {
      expect(await actions.previewCancelRental("bsr", ORDER, RENTAL)).toMatchObject(refusedWith("not_cancellable"));
    } finally {
      state.pickedUp = null;
    }
    expect(state.reprice).not.toHaveBeenCalled();
  });

  it("the order reserved, or put back to a draft, since it was shown: status_changed before total_changed", async () => {
    state.reprice.mockResolvedValue(cancelPriced(12345, { pricedAs: "draft" }));
    expect(await cancel()).toMatchObject(refusedWith("status_changed"));
    state.reprice.mockResolvedValue({ ok: false, reason: "cant_be_priced" });
    state.pricedAsNow = "draft";
    expect(await cancel()).toMatchObject(refusedWith("status_changed"));
    state.pricedAsNow = "booked";
    expect(await cancel()).toMatchObject(refusedWith("cant_be_priced"));
    expect(state.call).not.toHaveBeenCalled();
  });

  it("no price for what stays: the preview answers it, with no figures", async () => {
    state.reprice.mockResolvedValue({ ok: false, reason: "cant_be_priced" });
    expect(await actions.previewCancelRental("bsr", ORDER, RENTAL)).toMatchObject(refusedWith("cant_be_priced"));
  });

  it("the coupon: its new amount is sent; one that comes off is said and sent as null", async () => {
    state.reprice.mockResolvedValue(cancelPriced(90000, { couponAmount: "20000" }));
    expect(await cancel()).toEqual({ ok: true });
    expect(state.call.mock.lastCall?.[2]).toMatchObject({ p_request: { coupon_amount: "20000" } });
    state.reprice.mockResolvedValue(cancelPriced(90000, { couponAmount: null }));
    expect(await cancel()).toMatchObject(refusedWith("total_changed"));
    expect(await cancel({ ...SHOWN_CANCEL, couponOff: "off" })).toEqual({ ok: true });
    expect(state.call.mock.lastCall?.[2]).toMatchObject({ p_request: { coupon_amount: null } });
    state.reprice.mockResolvedValue(cancelPriced(90000, { couponAmount: null, couponBeaten: true }));
    expect(await cancel({ ...SHOWN_CANCEL, couponOff: "returning" })).toEqual({ ok: true });
  });

  it("without the figures, or not in that shape: invalid_request before anything is priced", async () => {
    for (const shown of [
      undefined,
      null,
      {},
      { ...SHOWN_CANCEL, pricedAs: "new" },
      { ...SHOWN_CANCEL, before: null },
      { ...SHOWN_CANCEL, total: 0.5 },
      { ...SHOWN_CANCEL, balance: "90000" },
      { ...SHOWN_CANCEL, changed: null },
      { ...SHOWN_CANCEL, changed: [{ rentalId: OTHER, before: 1 }] },
      { ...SHOWN_CANCEL, couponOff: true },
      { ...SHOWN_CANCEL, deposit: { before: 0 } },
    ])
      expect(await actions.cancelRental("bsr", ORDER, RENTAL, shown as never), JSON.stringify(shown)).toMatchObject(
        refusedWith("invalid_request"),
      );
    expect(state.reprice).not.toHaveBeenCalled();
    expect(state.call).not.toHaveBeenCalled();
  });
});
