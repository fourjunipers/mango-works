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
  LaterMonthsRefused,
  laterMonthsChange,
  laterMonthsOf,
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
    // The order's rules, as every quote snapshotQuote() makes carries them (issue 264).
    snapshot: { quote: "next", charge_rules: ORDER_RULES },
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

/** A line of the new bike's month as a difference sends it (the quote's, no deposit). */
const billed = (rental: string, product: string, amount: number, start = M2, end = END) => ({
  rental: rentalIndex(rental),
  kind: "period",
  product_id: product,
  product_type: product === "helmet" ? "extra" : "vehicle",
  period_start: start,
  period_end: end,
  quantity: 1,
  amount: String(amount),
  tax_rate_bp: null,
  tax_inclusive: true,
  tax_amount: "0",
  deposit: "0",
});
/** An old line taken back by a difference: negated, naming its charge. */
const takenBack = (rental: string, product: string, amount: number, from: string, start = M2, end = END) => ({
  rental: rentalIndex(rental),
  kind: "credit",
  product_id: product,
  product_type: product === "helmet" ? "extra" : "vehicle",
  period_start: start,
  period_end: end,
  quantity: 1,
  amount: String(-amount),
  tax_rate_bp: null,
  tax_profile_id: null,
  tax_profile_name: null,
  tax_inclusive: true,
  tax_amount: "0",
  deposit: "0",
  note: `Taken back from charge ${from}`,
});
/** A difference with no VAT, as differencesOf() sends it beside `of`, its quote `next`. */
const difference = (total: number, of: string, next: RentalChargeRequest, lines: object[]) => ({
  kind: "difference",
  priced_at: PRICED,
  total: String(total),
  tax_total: "0",
  deposit: "0",
  rate_groups: [],
  snapshot: {
    non_taxable: String(total),
    totals: { total: String(total), vat: "0" },
    difference_of: [of],
    charge_rules: ORDER_RULES,
    quote: next.snapshot,
  },
  lines,
});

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
  it("month 2 unpaid: P2 voided, the new month issued", () => {
    const next = month([{ rental: "a", amount: thb(7_500) }]);
    const built = build([P2(0)], [{ start: M2, end: END, next }]);
    expect(built).toEqual({ replace: [{ charge_id: "P2", allocated: "0" }], charges: [next], pairsFirst: 0 });
    expect(built.replace).toEqual([{ charge_id: "P2", allocated: "0" }]);
    expect(built.charges).toEqual([next]);
  });

  it("month 2 paid: P2 kept with a ฿3,000 difference", () => {
    const next = month([{ rental: "a", amount: thb(7_500) }]);
    const built = build([P2(thb(4_500))], [{ start: M2, end: END, next }]);
    expect(built).toEqual({
      replace: [{ charge_id: "P2", allocated: String(thb(4_500)) }],
      charges: [
        difference(thb(3_000), "P2", next, [
          billed("a", "scooter", thb(7_500)),
          takenBack("a", "bike", thb(4_500), "P2"),
        ]),
      ],
      pairsFirst: 0,
    });
    expect(built.charges.map((c) => c.total)).toEqual([String(thb(3_000))]);
  });

  it("month 2 paid, with its helmet: both taken back and both re-issued", () => {
    const old = charge("P2", thb(4_800), [
      line("a", "period", thb(4_500)),
      line("helmet", "period", thb(300)),
    ]);
    const next = month([
      { rental: "a", amount: thb(7_500) },
      { rental: "helmet", amount: thb(300) },
    ]);
    expect(build([old], [{ start: M2, end: END, next }])).toEqual({
      replace: [{ charge_id: "P2", allocated: String(thb(4_800)) }],
      charges: [
        difference(thb(3_000), "P2", next, [
          billed("a", "scooter", thb(7_500)),
          billed("helmet", "helmet", thb(300)),
          takenBack("a", "bike", thb(4_500), "P2"),
          takenBack("helmet", "helmet", thb(300), "P2"),
        ]),
      ],
      pairsFirst: 0,
    });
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
  it("laterMonthsOf() sends the new bike's month as its period charge, due at its start, and a difference taking back the old line (issue 265)", () => {
    const next = month([{ rental: "a", amount: thb(4_500) }]);
    const built = build([P2(thb(4_500))], [{ start: M2, end: END, next }]);
    expect(built.replace).toEqual([{ charge_id: "P2", allocated: String(thb(4_500)) }]);
    expect(built.charges.map((c) => [c.kind, c.total, (c as { due_at?: string }).due_at ?? null])).toEqual([
      ["period", String(thb(4_500)), M2],
      ["difference", String(-thb(4_500)), null],
    ]);
    expect(built.charges[0]).toEqual(next);
    expect(amounts(built.charges[1])).toEqual([[0, "credit", String(-thb(4_500))]]);
    expect(built.pairsFirst).toBe(2);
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

// ---------------------------------------------------------------------------
// Issue 247 (Mark, 16 Dec 2026). A later month is a live one: a period line of
// the rental from `from` on, open, on a charge that is not void, not taken
// back (the months swapFor() reads from billedLines()). A later line of the
// rental or its extras in no such month is dead: left alone, and it must
// already come to ฿0 for each rental and period start.

const D20 = "2031-01-21T03:00:00.000Z"; // M1 + 20 days
const D40 = "2031-02-10T03:00:00.000Z"; // M2 + 10 days
const M3B = "2031-03-02T03:00:00.000Z"; // M2 + 30 days
const END75 = "2031-03-17T03:00:00.000Z"; // M3B + 15 days

const buildFrom = (
  from: string,
  charges: StoredCharge[],
  months: { start: string; end: string; next: RentalChargeRequest }[],
  own: string[] = ["a", "helmet"],
) => laterMonthsOf({ charges, own, from, months, rentalIndex, pricedAt: PRICED, chargeRules: ORDER_RULES });

describe("laterMonthsOf: issue 247, dates shortened or moved earlier before pickup", () => {
  // 45 days at ฿300, paid (B ฿9,000, P2 ฿4,500), shortened to 20 days before
  // pickup: the re-price keeps both (money) and writes D, no money: −฿9,000,
  // −฿4,500 and ฿6,000 for days 0–20. The swap's billed period is D's line,
  // so the later months start at day 20, and there are none.
  const B = charge("B", thb(9_000), [line("a", "period", thb(9_000), M1, M2)]);
  const shortened = charge("D", 0, [
    line("a", "credit", -thb(9_000), M1, M2),
    line("a", "credit", -thb(4_500)),
    line("a", "period", thb(6_000), M1, D20),
  ]);

  it("shortened 45 to 20 days, paid: month 2 is taken back already, so nothing is replaced and nothing re-issued (was a RangeError)", () => {
    expect(buildFrom(D20, [P2(thb(4_500)), shortened], [])).toEqual({ replace: [], charges: [], pairsFirst: 0 });
  });

  it("the same with B passed too (it holds no later line): still nothing", () => {
    expect(buildFrom(D20, [B, P2(thb(4_500)), shortened], [])).toEqual({ replace: [], charges: [], pairsFirst: 0 });
  });

  it("75 days paid, shortened to 40: D keeps month 3's take-back (dead), so it is not voided; P3 (money, only month 3) is not replaced; month 2 bills the new ฿5,000 once (difference ฿2,000)", () => {
    const P2b = charge("P2b", thb(9_000), [line("a", "period", thb(9_000), M2, M3B)]);
    const P3 = charge("P3", thb(4_500), [line("a", "period", thb(4_500), M3B, END75)]);
    const D = charge("D", 0, [
      line("a", "credit", -thb(9_000), M2, M3B),
      line("a", "period", thb(3_000), M2, D40),
      line("a", "credit", -thb(4_500), M3B, END75),
    ]);
    const next = month([{ rental: "a", amount: thb(5_000) }], M2, D40);
    const built = buildFrom(M2, [P2b, P3, D], [{ start: M2, end: D40, next }]);
    expect(built.replace).toEqual([{ charge_id: "P2b", allocated: String(thb(9_000)) }]);
    expect(built.charges.map((c) => c.total)).toEqual([String(thb(2_000))]);
    // Month 3's lines are left as they are: 4,500 − 4,500.
    expect(built.charges.flatMap((c) => c.lines).some((l) => l.period_start === M3B)).toBe(false);
  });

  it("moved earlier: an old month-2 line that starts inside the new month 2 is taken back with it (a pin)", () => {
    const M2late = "2031-02-02T03:00:00.000Z";
    const old = charge("P2", thb(4_500), [line("a", "period", thb(4_500), M2late, "2031-02-17T03:00:00.000Z")]);
    // D moved month 1 too (its lines start before M2: D bills more than the later months).
    const D = charge("D", 0, [
      line("a", "credit", -thb(9_000), "2031-01-03T03:00:00.000Z", M2late),
      line("a", "period", thb(9_000), M1, M2),
      line("a", "credit", -thb(4_500), M2late, "2031-02-17T03:00:00.000Z"),
      line("a", "period", thb(4_500), M2, END),
    ]);
    const built = buildFrom(M2, [old, D], month2());
    expect(built.replace).toEqual([{ charge_id: "P2", allocated: String(thb(4_500)) }]);
    expect(built.charges.map((c) => c.total)).toEqual([String(thb(3_000))]);
  });

  it("dead lines that do not come to ฿0 are refused by name (charges_changed), not thrown as a bare RangeError", () => {
    let caught: unknown;
    try {
      buildFrom(D20, [P2(thb(4_500))], []);
    } catch (e) {
      caught = e;
    }
    expect(caught).toBeInstanceOf(LaterMonthsRefused);
    expect((caught as LaterMonthsRefused).reason).toBe("charges_changed");
  });

  it("no charge with money is ever voided: a charge with money and only dead lines is not even replaced", () => {
    const built = buildFrom(D20, [P2(thb(4_500)), shortened], []);
    expect(built.replace).toEqual([]);
  });
});

describe("laterMonthsOf: issue 247, the rental's extras", () => {
  it("a helmet returned early (E, its −฿750 for month 2): E stays, its month-2 credit is taken back with the helmet's line, so the helmet's month 2 comes to ฿0", () => {
    const P2h = charge("P2", thb(5_250), [line("a", "period", thb(4_500)), line("helmet", "period", thb(750))]);
    const E = charge("E", 0, [
      line("helmet", "credit", -thb(500), M1, M2),
      line("helmet", "credit", -thb(750)),
    ]);
    const built = build([P2h, E], month2());
    expect(built.replace).toEqual([{ charge_id: "P2", allocated: String(thb(5_250)) }]);
    const helmet = built.charges.flatMap((c) => c.lines).filter((l) => l.rental === rentalIndex("helmet"));
    expect(helmet.reduce((s, l) => s + Number(l.amount), 0)).toBe(0);
    // 7,500 − 4,500 − 750 + 750.
    expect(built.charges.map((c) => c.total)).toEqual([String(thb(3_000))]);
  });

  it("a helmet added after booking, its month 2 on a charge of its own with money: replaced (kept) and taken back, billed once at ฿750", () => {
    const A2 = charge("A2", thb(750), [line("helmet", "period", thb(750))]);
    const next = month([
      { rental: "a", amount: thb(7_500) },
      { rental: "helmet", amount: thb(750) },
    ]);
    const built = build([P2(thb(4_500)), A2], [{ start: M2, end: END, next }]);
    expect(built.replace.map((r) => r.charge_id)).toEqual(["P2", "A2"]);
    expect(built.charges.map((c) => c.total)).toEqual([String(thb(3_000))]);
  });
});

// ---------------------------------------------------------------------------
// Issue 265 (Mark, 16 Dec 2026, option iii). A later month that prices the
// same on the new bike as on the old is sent as two charges: the new bike's
// month (its quote, a period charge due at its start) and a difference
// taking back the old lines (no quote beside it). Each such pair goes first,
// the period charge straight before its take-back, and every other charge
// after, in month order: store_charges() stores them in that order and the
// ledger applies credit after each one, oldest due first, so the take-back's
// credit pays its own month and a money difference of an earlier month stays
// owed at once (the swap), never moved onto the same-priced month.

describe("laterMonthsOf: issue 265, a later month that prices the same", () => {
  const M3 = END;
  const P2m = (allocated: number) => charge("P2", allocated, [line("a", "period", thb(9_000), M2, M3)]);
  const P3m = (allocated: number) => charge("P3", allocated, [line("a", "period", thb(4_500), M3, M3END)]);
  const m2 = (baht: number) => ({ start: M2, end: M3, next: month([{ rental: "a", amount: thb(baht) }], M2, M3) });
  const m3 = (baht: number) => ({ start: M3, end: M3END, next: month([{ rental: "a", amount: thb(baht) }], M3, M3END) });
  const shape = (c: { kind: string; total: string }) => [c.kind, c.total, (c as { due_at?: string }).due_at ?? null];
  const differenceOf = (c: { snapshot: unknown }) => (c.snapshot as { difference_of: string[] }).difference_of;

  it("the example: month 2 dearer (+฿1,800), month 3 the same: [month 3's period, its take-back, month 2's difference]", () => {
    const months = [m2(10_800), m3(4_500)];
    const built = build([P2m(thb(9_000)), P3m(thb(4_500))], months);
    expect(built.replace).toEqual([
      { charge_id: "P2", allocated: String(thb(9_000)) },
      { charge_id: "P3", allocated: String(thb(4_500)) },
    ]);
    expect(built.charges.map(shape)).toEqual([
      ["period", String(thb(4_500)), M3],
      ["difference", String(-thb(4_500)), null],
      ["difference", String(thb(1_800)), null],
    ]);
    expect(built.charges[0]).toEqual(months[1].next);
    const back = built.charges[1];
    expect(amounts(back)).toEqual([[0, "credit", String(-thb(4_500))]]);
    expect(back.lines[0]).toMatchObject({ product_id: "bike", period_start: M3, note: "Taken back from charge P3" });
    expect(differenceOf(back)).toEqual(["P3"]);
    expect((back.snapshot as { quote: unknown }).quote).toBeNull();
    expect(amounts(built.charges[2])).toEqual([
      [0, "period", String(thb(10_800))],
      [0, "credit", String(-thb(9_000))],
    ]);
    // The pair's two charges lead; swap_rental_unit() stores them before the
    // swap charge, and month 2's difference after it.
    expect(built.pairsFirst).toBe(2);
  });

  it("every later month the same: a pair for each, in month order", () => {
    const months = [m2(9_000), m3(4_500)];
    const built = build([P2m(thb(9_000)), P3m(thb(4_500))], months);
    expect(built.charges.map(shape)).toEqual([
      ["period", String(thb(9_000)), M2],
      ["difference", String(-thb(9_000)), null],
      ["period", String(thb(4_500)), M3],
      ["difference", String(-thb(4_500)), null],
    ]);
    expect(built.charges.map((c) => (c.kind === "difference" ? differenceOf(c) : null))).toEqual([
      null,
      ["P2"],
      null,
      ["P3"],
    ]);
    expect(built.pairsFirst).toBe(4);
  });

  it("a cheaper month 2 (−฿1,800) beside a same-priced month 3: the pair first, then month 2's credit", () => {
    const built = build([P2m(thb(9_000)), P3m(thb(4_500))], [m2(7_200), m3(4_500)]);
    expect(built.charges.map(shape)).toEqual([
      ["period", String(thb(4_500)), M3],
      ["difference", String(-thb(4_500)), null],
      ["difference", String(-thb(1_800)), null],
    ]);
    expect(built.pairsFirst).toBe(2);
  });

  it("a month re-issued plain (month 2 unpaid, voided) goes after the pair", () => {
    const months = [m2(10_800), m3(4_500)];
    const built = build([P2m(0), P3m(thb(4_500))], months);
    expect(built.replace).toEqual([
      { charge_id: "P2", allocated: "0" },
      { charge_id: "P3", allocated: String(thb(4_500)) },
    ]);
    expect(built.charges.map(shape)).toEqual([
      ["period", String(thb(4_500)), M3],
      ["difference", String(-thb(4_500)), null],
      ["period", String(thb(10_800)), M2],
    ]);
    expect(built.charges[2]).toEqual(months[0].next);
    expect(built.pairsFirst).toBe(2);
  });

  it("a ฿0 month on a charge that stays: the new bike's ฿0 month alone (a take-back of ฿0 is nothing)", () => {
    // D (no money) bills month 1 too, so it stays; its month-3 line is ฿0.
    const D = charge("D", 0, [line("a", "period", thb(9_000), M1, M2), line("a", "period", 0, M3, M3END)]);
    const months = [m3(0)];
    const built = build([D], months);
    expect(built.replace).toEqual([]);
    expect(built.charges).toEqual([months[0].next]);
    expect(built.pairsFirst).toBe(1);
  });

  it("taken back from two charges (P3 paid, a re-price's D): one take-back naming both, D's credit charged again", () => {
    const D = charge("D", 0, [
      line("a", "credit", -thb(9_000), M1, M2),
      line("a", "period", thb(8_100), M1, M2),
      line("a", "credit", -thb(4_500), M3, M3END),
      line("a", "period", thb(4_050), M3, M3END),
    ]);
    // 4,500 − 4,500 + 4,050: month 3 bills ฿4,050, and so does the new bike.
    const built = build([P3m(thb(4_500)), D], [m3(4_050)]);
    expect(built.replace).toEqual([{ charge_id: "P3", allocated: String(thb(4_500)) }]);
    expect(built.charges.map(shape)).toEqual([
      ["period", String(thb(4_050)), M3],
      ["difference", String(-thb(4_050)), null],
    ]);
    expect(amounts(built.charges[1])).toEqual([
      [0, "credit", String(-thb(4_500))],
      [0, "manual", String(thb(4_500))],
      [0, "credit", String(-thb(4_050))],
    ]);
    expect(differenceOf(built.charges[1])).toEqual(["P3", "D"]);
  });

  it("with VAT (7%, included): the take-back carries the old line's VAT and a negative rate group", () => {
    const vat = 29_439; // 450,000 × 7 / 107, rounded
    const taxed: StoredLine = { ...line("a", "period", thb(4_500), M3, M3END), tax_rate_bp: 700, tax_amount: vat };
    const P3t = { ...charge("P3", thb(4_500), [taxed]), tax_total: vat, rate_groups: [{ rate_bp: 700, gross: thb(4_500), net: thb(4_500) - vat, vat }] };
    const base = m3(4_500).next;
    const next = {
      ...base,
      tax_total: String(vat),
      rate_groups: [{ rate_bp: 700, gross: String(thb(4_500)), net: String(thb(4_500) - vat), vat: String(vat) }],
      lines: base.lines.map((l) => ({ ...l, tax_rate_bp: 700, tax_amount: String(vat) })),
    } as unknown as RentalChargeRequest;
    const built = build([P3t], [{ start: M3, end: M3END, next }]);
    expect(built.charges.map(shape)).toEqual([
      ["period", String(thb(4_500)), M3],
      ["difference", String(-thb(4_500)), null],
    ]);
    const back = built.charges[1];
    expect(back.tax_total).toBe(String(-vat));
    expect(back.rate_groups).toEqual([
      { rate_bp: 700, gross: String(-thb(4_500)), net: String(-(thb(4_500) - vat)), vat: String(-vat) },
    ]);
    expect(back.lines[0]).toMatchObject({ kind: "credit", amount: String(-thb(4_500)), tax_amount: String(-vat), tax_rate_bp: 700 });
  });

  it("control (a pin): every later month dearer sends its differences in month order", () => {
    const months = [m2(10_800), m3(5_000)];
    const built = build([P2m(thb(9_000)), P3m(thb(4_500))], months);
    expect(built.charges.map(shape)).toEqual([
      ["difference", String(thb(1_800)), null],
      ["difference", String(thb(500)), null],
    ]);
    expect(built).toEqual({
      replace: [
        { charge_id: "P2", allocated: String(thb(9_000)) },
        { charge_id: "P3", allocated: String(thb(4_500)) },
      ],
      charges: [
        difference(thb(1_800), "P2", months[0].next, [
          billed("a", "scooter", thb(10_800), M2, M3),
          takenBack("a", "bike", thb(9_000), "P2", M2, M3),
        ]),
        difference(thb(500), "P3", months[1].next, [
          billed("a", "scooter", thb(5_000), M3, M3END),
          takenBack("a", "bike", thb(4_500), "P3", M3, M3END),
        ]),
      ],
      pairsFirst: 0,
    });
  });
});

/**
 * Issue 301 (Mark, 17 Dec 2026, Q2): the Swap dialog shows what the later
 * months add or take off, signed: what laterMonthsOf() sends, less what the
 * charges it voids billed (a charge with money is kept, its difference
 * sent beside it). The figures as issue 265's: month 2 ฿9,000 (P2), month 3
 * ฿4,500 (P3).
 */
describe("laterMonthsChange: what a swap's later months add, signed", () => {
  const M3 = END;
  const P2m = (allocated: number) => charge("P2", allocated, [line("a", "period", thb(9_000), M2, M3)]);
  const P3m = (allocated: number) => charge("P3", allocated, [line("a", "period", thb(4_500), M3, M3END)]);
  const m2 = (baht: number) => ({ start: M2, end: M3, next: month([{ rental: "a", amount: thb(baht) }], M2, M3) });
  const m3 = (baht: number) => ({ start: M3, end: M3END, next: month([{ rental: "a", amount: thb(baht) }], M3, M3END) });

  it("both months paid, month 2 dearer (+฿1,800), month 3 the same (a pair): +฿1,800", () => {
    const stored = [P2m(thb(9_000)), P3m(thb(4_500))];
    const built = build(stored, [m2(10_800), m3(4_500)]);
    expect(laterMonthsChange(stored, built)).toBe(BigInt(thb(1_800)));
  });

  it("month 2 unpaid (voided, issued again at ฿10,800), month 3 cheaper (−฿900): ฿10,800 − ฿9,000 − ฿900 = +฿900", () => {
    const stored = [P2m(0), P3m(thb(4_500))];
    const built = build(stored, [m2(10_800), m3(3_600)]);
    expect(built.replace).toEqual([
      { charge_id: "P2", allocated: "0" },
      { charge_id: "P3", allocated: String(thb(4_500)) },
    ]);
    expect(laterMonthsChange(stored, built)).toBe(BigInt(thb(900)));
  });
});
