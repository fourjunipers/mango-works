/**
 * The pure rules changed after the Fable review of PR 106: New order shows
 * what will be stored (the planned charges added up), a paid re-price is
 * compared against those charges (no stray difference), an addition's
 * deposit per mode, the Return dialog's request, and New order's checks.
 */
import { planBookedCharges } from "@mango/core/booked-charges";
import type { CouponSettings, DiscountRequest } from "@mango/core/discounts";
import { quote, type QuoteInput, type QuoteLineInput } from "@mango/core/quote";
import { snapshotQuote, type SnapshotContext } from "@mango/core/quote-snapshot";
import { bookingChargeOf, type ChargeLineRequest } from "@mango/booking/charges";
import { editCharges, type StoredCharge } from "@mango/booking/order-edits";
import { periodChargeOf } from "@mango/booking/rental-changes";
import { describe, expect, it } from "vitest";
import { draftProblem, pricedDraftOf, type NewOrderDraft } from "./new-order-draft";
import {
  addedDeposit,
  mergedCharge,
  BACK_DATED_AFTER_MS,
  lastBookedFirst,
  NOW_MARGIN_MS,
  nowSent,
  returnRequest,
} from "./order-change-rules";

/** The order's charge rules the differences carry: the default rules (issue 252). */
const ORDER_RULES = {
  version: 1,
  day_counting: "periods_24h",
  grace_minutes: 0,
  late_hourly: false,
} as const;

const BANGKOK = "Asia/Bangkok";
const thb = (baht: number) => BigInt(Math.round(baht * 100));
const start = new Date("2027-11-01T03:00:00Z");

function bikeLine(id: string, perDay: number, days: number): QuoteLineInput {
  return {
    id,
    productId: `p${id}`,
    pricing: { method: "per_period", amount: thb(perDay), period: "day" },
    quantity: 1,
    span: { start, end: new Date(start.getTime() + days * 86_400_000), timeZone: BANGKOK },
    taxRateBp: 700,
    vehicle: true,
  };
}

const coupon = (more: Partial<CouponSettings>): CouponSettings => ({
  id: "c1",
  code: "SAVE",
  currency: "THB",
  kind: "fixed",
  percentBp: null,
  amount: thb(500),
  allProducts: true,
  productIds: [],
  validFrom: null,
  validTo: null,
  pickupFrom: null,
  pickupTo: null,
  minDays: null,
  minSpend: null,
  maxUses: null,
  maxUsesPerCustomer: null,
  channels: ["staff", "booking_page", "marketplace"],
  withReturningDiscount: false,
  withSeasonDiscount: true,
  active: true,
  archived: false,
  ...more,
});

function request(days: number, taxInclusive: boolean, c: CouponSettings | null): DiscountRequest {
  const lines = [bikeLine("0", 351.11, days), bikeLine("1", 299.99, days - 7)];
  const q: QuoteInput = {
    taxInclusive,
    couponsEnabled: true,
    lines,
    deposit: { shop: { mode: "none" } },
  };
  return {
    quote: q,
    productTypes: { "0": "vehicle", "1": "vehicle" },
    currency: "THB",
    now: new Date("2027-10-20T03:00:00Z"),
    timeZone: BANGKOK,
    channel: "walk_in",
    coupon: c ? { code: c.code, found: { settings: c, uses: { total: 0, customer: 0 } } } : null,
    returningCustomer: null,
    completedRentals: 0,
  };
}

function plan(r: DiscountRequest) {
  const p = planBookedCharges(r);
  if (p.outcome !== "planned") throw new Error(JSON.stringify(p));
  const priced = p.charges.map((c) => {
    const q = quote(c.quote);
    if (!q.ok) throw new Error("unpriced");
    return { ...c, priced: q };
  });
  return { p, priced };
}

const context = (r: DiscountRequest, coupons: SnapshotContext["coupons"]): SnapshotContext => ({
  currency: "THB",
  exponent: 2,
  pricedAt: new Date("2027-10-20T03:00:00Z"),
  lines: Object.fromEntries(
    r.quote.lines.map((l) => [
      l.id,
      { productName: l.id, productType: "vehicle" as const, taxProfile: { id: "vat", name: "VAT 7%" } },
    ]),
  ),
  coupons,
});

const cases: [string, boolean, CouponSettings | null][] = [
  ["VAT included, 7.5% coupon", true, coupon({ kind: "percent", percentBp: 750, amount: null })],
  ["VAT on top, no coupon", false, null],
  ["VAT on top, 7.5% coupon", false, coupon({ kind: "percent", percentBp: 750, amount: null })],
  ["VAT on top, fixed coupon", false, coupon({ amount: thb(333.33) })],
];

describe("New order shows what will be stored (review: 12 cases)", () => {
  let differs = 0;
  for (const [label, inclusive, c] of cases)
    for (const days of [45, 75, 100])
      it(`${label}, ${days} days: the total and VAT shown are the charges' own`, () => {
        const r = request(days, inclusive, c);
        const { p, priced } = plan(r);
        const whole = quote({ ...r.quote, discounts: p.decision.discounts });
        if (!whole.ok) throw new Error("unpriced");
        const shown = pricedDraftOf(
          {
            quote: whole,
            priced: priced.map((x) => ({
              kind: x.kind,
              dueAt: x.dueAt,
              quote: x.priced,
              rentalLineId: x.rentalLineId,
            })),
            coupon: null,
            couponUse: null,
            taxInclusive: inclusive,
          },
          { lines: [{}, {}] as never },
        );
        const stored = priced.reduce((s, x) => s + x.priced.totals.total, BigInt(0));
        const vat = priced.reduce((s, x) => s + x.priced.totals.vat, BigInt(0));
        expect(shown.total).toBe(Number(stored));
        expect(shown.vat.reduce((s, g) => s + g.amount, 0)).toBe(Number(vat));
        expect(shown.lines[0].amount + shown.lines[1].amount + (inclusive ? 0 : Number(vat))).toBe(
          Number(stored),
        );
        if (whole.totals.total !== stored) differs++;
      });
  it("at least one case rounds differently as one quote (what the review saw)", () => {
    expect(differs).toBeGreaterThan(0);
  });
});

describe("a paid re-price is compared against the charges as stored", () => {
  let strays = 0;
  for (const [label, inclusive, c] of cases)
    it(`${label}, 100 days, all paid: nothing changed, no difference charge`, () => {
      const r = request(100, inclusive, c);
      const { p } = plan(r);
      const ctx = context(r, p.decision.coupons);
      const planned = p.charges.map((x) => {
        const snapshot = snapshotQuote(x.quote, ctx);
        return x.kind === "booking"
          ? bookingChargeOf(snapshot, (id) => Number(id))
          : periodChargeOf(snapshot, (id) => Number(id), x.dueAt.toISOString());
      });
      // The charges as stored, every one paid.
      const stored: StoredCharge[] = planned.map((x, i) => ({
        id: `c${i}`,
        total: x.total,
        tax_total: x.tax_total,
        rate_groups: x.rate_groups as StoredCharge["rate_groups"],
        allocated: x.total,
        lines: (x.lines as ChargeLineRequest[]).map((l) => ({
          rental_id: `r${l.rental}`,
          kind: l.kind,
          product_id: l.product_id,
          product_type: l.product_type,
          period_start: l.period_start,
          period_end: l.period_end,
          quantity: l.quantity,
          amount: l.amount,
          tax_rate_bp: l.tax_rate_bp,
          tax_profile_id: l.tax_profile_id,
          tax_profile_name: l.tax_profile_name,
          tax_inclusive: l.tax_inclusive,
          tax_amount: l.tax_amount,
        })),
      }));
      const edit = editCharges(stored, mergedCharge(planned), (id) => Number(id.slice(1)), "2027-10-21T03:00:00Z", ORDER_RULES);
      expect(edit.charges).toEqual([]);
      // What the code did before: one quote of the whole booking.
      const whole = bookingChargeOf(
        snapshotQuote({ ...r.quote, discounts: p.decision.discounts }, ctx),
        (id) => Number(id),
      );
      const before = editCharges(stored, whole as never, (id) => Number(id.slice(1)), "2027-10-21T03:00:00Z", ORDER_RULES);
      if (before.charges.length > 0) strays++;
    });
  it("one quote of the whole booking left a stray difference in at least one case (the review's 0.01)", () => {
    expect(strays).toBeGreaterThan(0);
  });
});

describe("the deposit an addition asks (Mark, 3 Dec 2026)", () => {
  const vehicles = [{ amount: thb(600), taxRateBp: 700 }];
  it("none, or a fixed amount per order: nothing", () => {
    expect(addedDeposit({ mode: "none" }, vehicles, true)).toEqual({ mode: "none" });
    expect(addedDeposit({ mode: "fixed_per_order", amount: thb(3000) }, vehicles, true)).toEqual({
      mode: "none",
    });
  });
  it("per vehicle: the setting as it is (each vehicle's own)", () => {
    const per = { mode: "per_product" as const, amount: thb(2000) };
    expect(addedDeposit(per, vehicles, true)).toBe(per);
  });
  it("a percentage: of the added vehicles' price only, VAT included; nothing for gear", () => {
    const tenPct = { mode: "percent_of_order" as const, percentBp: 1000 };
    expect(addedDeposit(tenPct, vehicles, true)).toEqual({ mode: "fixed_per_order", amount: thb(60) });
    // VAT added on top: 10% of ฿642.
    expect(addedDeposit(tenPct, vehicles, false)).toEqual({
      mode: "fixed_per_order",
      amount: thb(64.2),
    });
    expect(addedDeposit(tenPct, [], true)).toEqual({ mode: "none" });
  });
});

describe("the Return dialog's request", () => {
  const now = new Date("2026-12-03T10:00:00Z");
  const at = new Date(now.getTime() - NOW_MARGIN_MS);
  const base = {
    asNow: true,
    at,
    now,
    late: false,
    charge: null,
    waiveReason: null,
    reason: null,
  };
  // R-B (issue 234, Mark 15 Dec 2026): a "now" return is priced at the
  // preview's time P and recorded at P, so the time is always sent, with
  // priced_at naming it (approved by name, 15 Dec 2026).
  it("now and on time: no time sent, the database records its own", () => {
    expect(returnRequest({ ...base, lateFrom: new Date(now.getTime() + 3_600_000) })).toEqual({
      returned_at: at.toISOString(),
      priced_at: at.toISOString(),
    });
  });
  it("now, in the margin before late: the time priced is sent, so both judge the same moment", () => {
    expect(returnRequest({ ...base, lateFrom: new Date(now.getTime() + 20_000) })).toEqual({
      returned_at: at.toISOString(),
      priced_at: at.toISOString(),
    });
    // A minute before late: the same, recorded at P (R-B, approved by name).
    expect(returnRequest({ ...base, lateFrom: new Date(now.getTime() + 60_000) })).toEqual({
      returned_at: at.toISOString(),
      priced_at: at.toISOString(),
    });
  });
  it("'now' is sent 30 seconds back, well inside the database's two minutes (re-check of PR 106)", () => {
    expect(NOW_MARGIN_MS).toBe(30_000);
    expect(BACK_DATED_AFTER_MS).toBe(120_000);
    expect(nowSent(now).toISOString()).toBe("2026-12-03T09:59:30.000Z");
  });
  it("late: the time priced and the charge, or the waiver", () => {
    const late = { ...base, late: true, lateFrom: new Date(now.getTime() - 3_600_000) };
    expect(returnRequest({ ...late, charge: { kind: "late_return" } })).toEqual({
      returned_at: at.toISOString(),
      priced_at: at.toISOString(),
      late_charge: { kind: "late_return" },
    });
    expect(returnRequest({ ...late, charge: { kind: "late_return" }, waiveReason: " Regular " })).toEqual({
      returned_at: at.toISOString(),
      priced_at: at.toISOString(),
      waive_reason: "Regular",
    });
  });
  it("late, priced at ฿0: no_late_charge with the time, never a ฿0 charge or a waiver (Mark, 3 Dec 2026)", () => {
    const late = { ...base, late: true, lateFrom: new Date(now.getTime() - 3_600_000), amount: 0 };
    expect(returnRequest({ ...late, charge: { kind: "late_return", total: "0" } })).toEqual({
      returned_at: at.toISOString(),
      priced_at: at.toISOString(),
      no_late_charge: true,
    });
    expect(
      returnRequest({ ...late, charge: { kind: "late_return", total: "0" }, waiveReason: "Regular" }),
    ).toEqual({ returned_at: at.toISOString(), priced_at: at.toISOString(), no_late_charge: true });
  });
  it("a time staff picked carries their reason; now never does", () => {
    const picked = new Date("2026-12-03T07:00:00Z");
    expect(
      returnRequest({ ...base, asNow: false, at: picked, lateFrom: new Date(now.getTime() + 3_600_000), reason: " Entered late " }),
    ).toEqual({ returned_at: picked.toISOString(), reason: "Entered late" });
    expect(returnRequest({ ...base, lateFrom: new Date(now.getTime() + 3_600_000), reason: "x" })).toEqual({
      returned_at: at.toISOString(),
      priced_at: at.toISOString(),
    });
  });
});

describe("New order's checks", () => {
  const draft = (more: Partial<NewOrderDraft> = {}): NewOrderDraft => ({
    channel: "walk_in",
    locationId: "00000000-0000-4000-8000-000000000009",
    customerId: null,
    notes: null,
    couponCode: null,
    lines: [
      {
        productId: "00000000-0000-4000-8000-000000000001",
        pickupAt: "2026-12-05T03:00:00.000Z",
        returnAt: "2026-12-06T03:00:00.000Z",
        quantity: 1,
        unitId: null,
        parent: null,
      },
    ],
    ...more,
  });
  it("books at the counter only: a phone (or anything else) sent is refused", () => {
    expect(draftProblem(draft())).toBeNull();
    for (const channel of ["phone", "booking_page", "marketplace", "api"])
      expect(draftProblem(draft({ channel } as never)), channel).toBe("invalid_request");
  });
});

describe("lastBookedFirst(): the last period of a rental, in a fixed order (review of PR 150, S1)", () => {
  // A ฿600 booking from Mon 10:00 to Wed 10:00, swapped to another bike on
  // Tue 10:00: the booked line is closed, the swap's line runs from the swap
  // to the same end. The swap's line is the last period, whichever order the
  // rows come in.
  const booked = {
    id: "b0000000-0000-4000-8000-000000000002",
    period_start: "2027-03-01T03:00:00.000Z",
    period_end: "2027-03-03T03:00:00.000Z",
    created_at: "2027-03-01T03:00:00.000Z",
  };
  const swapped = {
    id: "a0000000-0000-4000-8000-000000000001",
    period_start: "2027-03-02T03:00:00.000Z",
    period_end: "2027-03-03T03:00:00.000Z",
    created_at: "2027-03-02T03:00:01.000Z",
  };

  it("the same end: the later start wins, in either order", () => {
    expect([booked, swapped].sort(lastBookedFirst)[0]).toBe(swapped);
    expect([swapped, booked].sort(lastBookedFirst)[0]).toBe(swapped);
  });

  it("a swap at the period's start (the same start and end): the line written later wins, in either order", () => {
    const atStart = { ...swapped, period_start: booked.period_start };
    expect([booked, atStart].sort(lastBookedFirst)[0]).toBe(atStart);
    expect([atStart, booked].sort(lastBookedFirst)[0]).toBe(atStart);
  });

  it("written in the same moment: the greater id, in either order", () => {
    const twin = { ...booked, id: "c0000000-0000-4000-8000-000000000003" };
    expect([booked, twin].sort(lastBookedFirst)[0]).toBe(twin);
    expect([twin, booked].sort(lastBookedFirst)[0]).toBe(twin);
  });

  it("a later end always wins", () => {
    const longer = { ...booked, period_end: "2027-03-04T03:00:00.000Z" };
    expect([swapped, longer].sort(lastBookedFirst)[0]).toBe(longer);
  });
});
