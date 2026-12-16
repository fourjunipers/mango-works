/**
 * A swap's later months (issue 143; Mark, 15 Dec 2026, approach C):
 * laterMonthsOf() re-issues each later month for the new bike by line, not
 * by charge. `replace` keeps the meaning it has for every edit (voided with
 * no money, kept with a difference with money); a charge with no money that
 * bills anything else stays out of it, and each month's difference takes
 * back that month's lines of the rental (and its extras) on every charge
 * that stays.
 *
 * The figures: the old bike ฿300 a day, the new ฿500; 45 days, month 1 of
 * 30 days (the booking charge, ฿9,000) and month 2 of 15 (P2, ฿4,500).
 * Re-priced at ฿270 after paying: D takes back ฿9,000 and ฿4,500 and bills
 * ฿8,100 and ฿4,050 (−฿1,350). Month 2 for the new bike: ฿7,500.
 */
import { describe, expect, it } from "vitest";
import type { StoredCharge, StoredLine } from "./order-edits";
import {
  laterMonthsOf,
  laterPeriodsOf,
  type RentalChargeRequest,
} from "./rental-changes";

/** The order's charge rules the differences carry: the default rules (issue 252). */
const ORDER_RULES = {
  version: 1,
  day_counting: "periods_24h",
  grace_minutes: 0,
  late_hourly: false,
} as const;

const thb = (baht: number) => baht * 100;
const M1 = "2031-01-01T03:00:00.000Z";
const M2 = "2031-01-31T03:00:00.000Z";
const END = "2031-02-15T03:00:00.000Z";
const M3END = "2031-03-02T03:00:00.000Z";
const PRICED = "2031-01-11T03:00:00.000Z";

const index: Record<string, number> = { a: 0, helmet: 1, b: 2, "b-helmet": 3 };
const rentalIndex = (id: string) => index[id];

const line = (
  rental: string,
  kind: string,
  amount: number,
  start = M2,
  end = END,
  product = rental === "a" ? "bike" : rental === "b" ? "car" : "helmet",
): StoredLine => ({
  rental_id: rental,
  kind,
  product_id: product,
  product_type: product === "helmet" ? "extra" : "vehicle",
  period_start: start,
  period_end: end,
  quantity: 1,
  amount,
  tax_rate_bp: null,
  tax_profile_id: null,
  tax_profile_name: null,
  tax_inclusive: true,
  tax_amount: 0,
});

const charge = (id: string, allocated: number, lines: StoredLine[]): StoredCharge => ({
  id,
  total: lines.reduce((s, l) => s + Number(l.amount), 0),
  tax_total: 0,
  rate_groups: [],
  allocated,
  lines,
});

/** The new bike's month (its quote, as periodChargeOf() builds it). */
const month = (
  amounts: { rental: string; amount: number; product?: string }[],
  start = M2,
  end = END,
): RentalChargeRequest =>
  ({
    kind: "period",
    priced_at: PRICED,
    due_at: start,
    total: String(amounts.reduce((s, a) => s + a.amount, 0)),
    tax_total: "0",
    deposit: "0",
    rate_groups: [],
    snapshot: { quote: "next" },
    lines: amounts.map((a) => ({
      rental: rentalIndex(a.rental),
      kind: "period",
      product_id: a.product ?? (a.rental === "a" ? "scooter" : "helmet"),
      product_type: a.rental === "a" ? "vehicle" : "extra",
      period_start: start,
      period_end: end,
      quantity: 1,
      amount: String(a.amount),
      tax_rate_bp: null,
      tax_inclusive: true,
      tax_amount: "0",
      deposit: "0",
    })),
  }) as unknown as RentalChargeRequest;

const build = (
  charges: StoredCharge[],
  months: { start: string; end: string; next: RentalChargeRequest }[],
  own: string[] = ["a", "helmet"],
) =>
  laterMonthsOf({ charges, own, from: M2, months, rentalIndex, pricedAt: PRICED, chargeRules: ORDER_RULES });

const amounts = (c: { lines: Record<string, unknown>[] }) =>
  c.lines.map((l) => [l.rental, l.kind, l.amount]);

// The re-price's merged difference: both months of rental "a".
const merged = (allocated: number) =>
  charge("D", allocated, [
    line("a", "credit", -thb(9_000), M1, M2),
    line("a", "credit", -thb(4_500)),
    line("a", "period", thb(8_100), M1, M2),
    line("a", "period", thb(4_050)),
  ]);
const P2 = (allocated: number) => charge("P2", allocated, [line("a", "period", thb(4_500))]);
const month2 = () => [{ start: M2, end: END, next: month([{ rental: "a", amount: thb(7_500) }]) }];

describe("laterMonthsOf: ordinary swaps keep their exact request (pins)", () => {
  it("month 2 unpaid: P2 voided, the new month issued, exactly as laterPeriodsOf()", () => {
    const next = month([{ rental: "a", amount: thb(7_500) }]);
    const built = build([P2(0)], [{ start: M2, end: END, next }]);
    expect(built).toEqual(laterPeriodsOf([{ old: P2(0), next }], rentalIndex, PRICED, ORDER_RULES));
    expect(built.replace).toEqual([{ charge_id: "P2", allocated: "0" }]);
    expect(built.charges).toEqual([next]);
  });

  it("month 2 paid: P2 kept with a ฿3,000 difference, exactly as laterPeriodsOf()", () => {
    const next = month([{ rental: "a", amount: thb(7_500) }]);
    const built = build([P2(thb(4_500))], [{ start: M2, end: END, next }]);
    expect(built).toEqual(
      laterPeriodsOf([{ old: P2(thb(4_500)), next }], rentalIndex, PRICED, ORDER_RULES),
    );
    expect(built.charges.map((c) => c.total)).toEqual([String(thb(3_000))]);
  });

  it("month 2 paid, with its helmet: both taken back and both re-issued, exactly as laterPeriodsOf()", () => {
    const old = charge("P2", thb(4_800), [
      line("a", "period", thb(4_500)),
      line("helmet", "period", thb(300)),
    ]);
    const next = month([
      { rental: "a", amount: thb(7_500) },
      { rental: "helmet", amount: thb(300) },
    ]);
    expect(build([old], [{ start: M2, end: END, next }])).toEqual(
      laterPeriodsOf([{ old, next }], rentalIndex, PRICED, ORDER_RULES),
    );
  });
});

describe("laterMonthsOf: issue 143, a re-price beside a paid month 2", () => {
  it("D with no money bills month 1 too: it stays out of replace, and month 2's lines on P2 and D are taken back (฿3,450)", () => {
    const built = build([P2(thb(4_500)), merged(0)], month2());
    expect(built.replace).toEqual([{ charge_id: "P2", allocated: String(thb(4_500)) }]);
    expect(built.charges).toHaveLength(1);
    const d = built.charges[0];
    expect(d.kind).toBe("difference");
    // 7,500 − 4,500 + 4,500 − 4,050: month 2 then bills ฿7,500 in all.
    expect(d.total).toBe(String(thb(3_450)));
    expect(amounts(d)).toEqual([
      [0, "period", String(thb(7_500))],
      [0, "credit", String(-thb(4_500))],
      [0, "manual", String(thb(4_500))],
      [0, "credit", String(-thb(4_050))],
    ]);
    // Month 1 is untouched: no line of it is taken back.
    expect(d.lines.some((l) => l.period_start === M1)).toBe(false);
  });

  it("D with money: replaced (kept) beside P2, the same ฿3,450", () => {
    const built = build([P2(thb(4_500)), merged(-thb(1_350))], month2());
    expect(built.replace).toEqual([
      { charge_id: "P2", allocated: String(thb(4_500)) },
      { charge_id: "D", allocated: String(-thb(1_350)) },
    ]);
    expect(built.charges.map((c) => c.total)).toEqual([String(thb(3_450))]);
  });

  it("P2 paid and refunded (no money, only month 2): voided; D's month-2 credit and line taken back (฿7,950)", () => {
    const built = build([P2(0), merged(-thb(1_350))], month2());
    expect(built.replace).toEqual([
      { charge_id: "P2", allocated: "0" },
      { charge_id: "D", allocated: String(-thb(1_350)) },
    ]);
    // D's −4,500 and 4,050 stay live: 7,500 + 4,500 − 4,050 brings month 2 to ฿7,500.
    expect(built.charges.map((c) => c.total)).toEqual([String(thb(7_950))]);
  });

  it("a 3-month rental swapped in month 1: one difference per later month, each its own lines", () => {
    const M3 = END;
    const d = charge("D", 0, [
      line("a", "credit", -thb(9_000), M1, M2),
      line("a", "credit", -thb(4_500), M2, M3),
      line("a", "credit", -thb(4_500), M3, M3END),
      line("a", "period", thb(8_100), M1, M2),
      line("a", "period", thb(4_050), M2, M3),
      line("a", "period", thb(4_050), M3, M3END),
    ]);
    const p3 = charge("P3", thb(4_500), [line("a", "period", thb(4_500), M3, M3END)]);
    const built = build(
      [P2(thb(4_500)), p3, d],
      [
        { start: M2, end: M3, next: month([{ rental: "a", amount: thb(7_500) }], M2, M3) },
        { start: M3, end: M3END, next: month([{ rental: "a", amount: thb(7_500) }], M3, M3END) },
      ],
    );
    expect(built.replace.map((r) => r.charge_id)).toEqual(["P2", "P3"]);
    expect(built.charges.map((c) => c.total)).toEqual([String(thb(3_450)), String(thb(3_450))]);
    expect(built.charges.map((c) => new Set(c.lines.map((l) => l.period_start)))).toEqual([
      new Set([M2]),
      new Set([M3]),
    ]);
  });
});

describe("laterMonthsOf: a second swap after a paid month 2 (issue 143's reader)", () => {
  it("the first swap's difference (no money, only month 2) is voided, and P2's line is taken back: month 2 bills ฿6,000 once", () => {
    // The first swap kept P2 (paid) and wrote −฿4,500 and ฿7,500 beside it.
    const first = charge("S1", 0, [
      line("a", "period", thb(7_500), M2, END, "scooter"),
      line("a", "credit", -thb(4_500)),
    ]);
    const built = build(
      [P2(thb(4_500)), first],
      [{ start: M2, end: END, next: month([{ rental: "a", amount: thb(6_000), product: "van" }]) }],
    );
    expect(built.replace).toEqual([
      { charge_id: "P2", allocated: String(thb(4_500)) },
      { charge_id: "S1", allocated: "0" },
    ]);
    // P2 4,500 + (6,000 − 4,500) = 6,000.
    expect(built.charges.map((c) => c.total)).toEqual([String(thb(1_500))]);
  });
});

describe("laterMonthsOf: another vehicle and another rental's extras on the same difference", () => {
  // The re-price of a two-vehicle order: one difference for both.
  const both = (allocated: number) =>
    charge("D", allocated, [
      line("a", "credit", -thb(4_500)),
      line("a", "period", thb(4_050)),
      line("b", "credit", -thb(6_000)),
      line("b", "period", thb(5_400)),
      line("b-helmet", "credit", -thb(300)),
      line("b-helmet", "period", thb(270)),
    ]);

  it("D with no money stays out of replace; only rental a's month-2 lines are taken back", () => {
    const built = build([P2(thb(4_500)), both(0)], month2());
    expect(built.replace.map((r) => r.charge_id)).toEqual(["P2"]);
    const rentals = new Set(built.charges.flatMap((c) => c.lines.map((l) => l.rental)));
    expect(rentals).toEqual(new Set([0]));
    expect(built.charges.map((c) => c.total)).toEqual([String(thb(3_450))]);
  });

  it("D with money is kept, and still only rental a's lines are taken back", () => {
    const built = build([P2(thb(4_500)), both(thb(100))], month2());
    expect(built.replace.map((r) => r.charge_id)).toEqual(["P2", "D"]);
    const rentals = new Set(built.charges.flatMap((c) => c.lines.map((l) => l.rental)));
    expect(rentals).toEqual(new Set([0]));
  });

  it("a charge with only rental a's later lines and another rental's extra is not whole: kept, not voided", () => {
    const old = charge("P2", 0, [
      line("a", "period", thb(4_500)),
      line("b-helmet", "period", thb(300)),
    ]);
    const built = build([old], month2());
    expect(built.replace).toEqual([]);
    expect(built.charges.map((c) => c.total)).toEqual([String(thb(3_000))]);
  });
});

describe("laterMonthsOf: a later month that prices the same", () => {
  it("today laterPeriodsOf() sends no charge for it (the database then answers later_periods_needed)", () => {
    const next = month([{ rental: "a", amount: thb(4_500) }]);
    expect(
      laterPeriodsOf([{ old: P2(thb(4_500)), next }], rentalIndex, PRICED, ORDER_RULES).charges,
    ).toEqual([]);
  });

  it("laterMonthsOf() sends none either (store_charges() takes no ฿0 difference with lines): the same request as today", () => {
    const next = month([{ rental: "a", amount: thb(4_500) }]);
    const built = build([P2(thb(4_500))], [{ start: M2, end: END, next }]);
    expect(built).toEqual(laterPeriodsOf([{ old: P2(thb(4_500)), next }], rentalIndex, PRICED, ORDER_RULES));
    expect(built.charges).toEqual([]);
  });
});

describe("laterMonthsOf: refusals", () => {
  it("a later line of the rental in no month given is refused", () => {
    expect(() => build([P2(thb(4_500))], [])).toThrow(RangeError);
  });

  it("a month's quote that is not a period charge due at its start is refused", () => {
    const next = { ...month([{ rental: "a", amount: thb(7_500) }]), due_at: M1 };
    expect(() => build([P2(0)], [{ start: M2, end: END, next }])).toThrow(RangeError);
  });
});
