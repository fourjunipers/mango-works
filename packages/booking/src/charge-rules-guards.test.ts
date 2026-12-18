/**
 * Issue 264 item 1: differencesOf() puts the order's charge rules (given by
 * the caller) at the top of every difference, and store_charges() reads
 * only that top level. So the database cannot see how the quote inside
 * (`next`) was priced, and differencesOf() must prove it: a quote beside a
 * kept charge carries the order's rules. Before this, only a quote that
 * carried OTHER rules was refused; one that carried none (or whose snapshot
 * is not an object) went through and was stamped with the order's rules.
 *
 * Mark, 17 Dec 2026: refused (RangeError) whenever `next` is not null and
 * its snapshot is not an object or has no `charge_rules`, checked before any
 * pricing, the ฿0 case included. `next` null (nothing left to bill, or a
 * same-priced month's take-back) carries no quote and is not checked.
 *
 * G1-G8 were red before the fix (each sent its difference); P1-P4 are pins.
 * The order here is on hourly late charges (not the default rules), so a
 * bare quote cannot pass as "the default". No VAT. Amounts in THB minor
 * units.
 */
import { describe, expect, it } from "vitest";
import {
  editCharges,
  type SentCharge,
  type StoredCharge,
  type StoredLine,
} from "./order-edits";
import { lateDifferenceOf, laterMonthsOf, type RentalChargeRequest } from "./rental-changes";

const ORDER = { version: 1, day_counting: "periods_24h", grace_minutes: 0, late_hourly: true } as const;
const CALENDAR = { version: 1, day_counting: "calendar_days", grace_minutes: 0, late_hourly: false } as const;

const thb = (baht: number) => baht * 100;
const AT = "2031-03-10T03:00:00.000Z";
const M1 = "2031-03-01T03:00:00.000Z";
const M2 = "2031-03-31T03:00:00.000Z";
const END = "2031-04-15T03:00:00.000Z";
const MISSING = /carries no charge rules/;

const line = (kind: string, amount: number, start = M1, end = M2): StoredLine => ({
  rental_id: "a",
  kind,
  product_id: "bike",
  product_type: "vehicle",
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

const stored = (id: string, allocated: number, lines: StoredLine[]): StoredCharge => ({
  id,
  total: lines.reduce((s, l) => s + Number(l.amount), 0),
  tax_total: 0,
  rate_groups: [],
  allocated,
  lines,
});

/** A quote of `total` as the server sends it; `snapshot` as given (bare: {}). */
const sent = (kind: string, total: number, snapshot: SentCharge["snapshot"], start = M1, end = M2): SentCharge => ({
  kind,
  priced_at: AT,
  total: String(total),
  tax_total: "0",
  deposit: "0",
  rate_groups: [],
  snapshot,
  lines: [
    {
      rental: 0,
      kind: "period",
      product_id: "bike",
      product_type: "vehicle",
      period_start: start,
      period_end: end,
      quantity: 1,
      amount: String(total),
      tax_rate_bp: null,
      tax_inclusive: true,
      tax_amount: "0",
    },
  ],
});
const withRules = (rules: typeof ORDER | typeof CALENDAR) => ({ version: 3, charge_rules: { ...rules } });
const booking = (total: number, snapshot: SentCharge["snapshot"]) => sent("booking", total, snapshot);

// ฿300 × 3 days, paid in full.
const paid = () => [stored("c1", thb(900), [line("period", thb(900))])];
const edit = (next: SentCharge | null) => editCharges(paid(), next, () => 0, AT, ORDER);

// A late charge of ฿300 (paid), lowered to ฿200 by a difference (issue 128).
const lateCharges = () => [
  stored("late-1", thb(300), [line("period", thb(300), END, END)]),
  stored("difference-1", 0, [line("period", thb(200), END, END), line("credit", -thb(300), END, END)]),
];
const late = (total: number, snapshot: SentCharge["snapshot"]) =>
  lateDifferenceOf(
    lateCharges(),
    { ...sent("late_return", total, snapshot, END, END) } as unknown as RentalChargeRequest,
    () => 0,
    AT,
    ORDER,
  );

// A rental billed by the month: month 2 (P2, ฿4,500) paid; the new bike's month 2.
const months = (total: number, snapshot: SentCharge["snapshot"]) =>
  laterMonthsOf({
    charges: [stored("P2", thb(4_500), [line("period", thb(4_500), M2, END)])],
    own: ["a"],
    from: M2,
    months: [
      {
        start: M2,
        end: END,
        next: { ...sent("period", total, snapshot, M2, END), due_at: M2 } as unknown as RentalChargeRequest,
      },
    ],
    rentalIndex: () => 0,
    pricedAt: AT,
    chargeRules: ORDER,
  });

const top = (c: SentCharge) => (c.snapshot as { charge_rules?: unknown; quote?: unknown });

describe("issue 264 item 1: a quote with no charge rules is never sent beside a kept charge (red before the fix)", () => {
  it("G1: ฿900 paid, re-priced to 4 days (฿1,200), a bare quote: refused (was a +฿300 difference)", () => {
    expect(() => edit(booking(thb(1_200), {}))).toThrow(MISSING);
  });

  it("G2: the day-earlier twin, re-priced to 2 days (฿600), a bare quote: refused (was −฿300)", () => {
    expect(() => edit(booking(thb(600), {}))).toThrow(MISSING);
  });

  it("G3: ฿0, re-priced to the same ฿900, a bare quote: refused before any pricing (was nothing sent)", () => {
    expect(() => edit(booking(thb(900), {}))).toThrow(MISSING);
  });

  it("G4: after the booked period, late ฿300 lowered to ฿200, changed to ฿250 by a bare quote: refused (was +฿50)", () => {
    expect(() => late(thb(250), {})).toThrow(MISSING);
  });

  it("G5: the hour-earlier twin, changed to ฿150 by a bare quote: refused (was −฿50)", () => {
    expect(() => late(thb(150), {})).toThrow(MISSING);
  });

  it("G6: billed by the month, month 2 paid ฿4,500, the new bike's month 2 (฿7,500) a bare quote: refused (was +฿3,000)", () => {
    expect(() => months(thb(7_500), {})).toThrow(MISSING);
  });

  it("G7: the cheaper twin, month 2 at ฿3,000 by a bare quote: refused (was −฿1,500)", () => {
    expect(() => months(thb(3_000), {})).toThrow(MISSING);
  });

  it("G8: a quote whose snapshot is not an object (null) beside ฿900 paid: refused (was sent)", () => {
    expect(() => edit(booking(thb(1_200), null))).toThrow(MISSING);
  });
});

describe("issue 308 (d): the whole message for a snapshot that is not an object or has a null charge_rules", () => {
  const WHOLE = "The quote carries no charge rules: it cannot be sent beside the order's";

  it("an array snapshot beside ฿900 paid: refused with the whole message (a pin: green before and after)", () => {
    expect(() => edit(booking(thb(1_200), [] as never))).toThrow(new RangeError(WHOLE));
  });

  it("charge_rules: null beside ฿900 paid: the same message, not 'other charge rules' (red before issue 308 c)", () => {
    expect(() => edit(booking(thb(1_200), { charge_rules: null } as never))).toThrow(new RangeError(WHOLE));
  });
});

describe("issue 264 item 1 pins (green before and after the fix)", () => {
  it("P1: nothing left to bill (next null), ฿900 paid: a −฿900 credit with the order's rules, no quote", () => {
    const [credit, ...more] = edit(null).charges;
    expect(more).toEqual([]);
    expect(credit.total).toBe(String(-thb(900)));
    expect(top(credit).charge_rules).toEqual(ORDER);
    expect(top(credit).quote).toBeNull();
  });

  it("P2: a quote with the order's rules: +฿300 for 4 days, −฿300 for the day-earlier twin, each with the order's rules", () => {
    const more = edit(booking(thb(1_200), withRules(ORDER))).charges;
    const less = edit(booking(thb(600), withRules(ORDER))).charges;
    expect(more.map((c) => c.total)).toEqual([String(thb(300))]);
    expect(less.map((c) => c.total)).toEqual([String(-thb(300))]);
    for (const c of [...more, ...less]) expect(top(c).charge_rules).toEqual(ORDER);
  });

  it("P3: a quote priced by other rules (calendar days on an hourly order): refused, as before", () => {
    expect(() => edit(booking(thb(1_200), withRules(CALENDAR)))).toThrow(
      "The quote was priced by other charge rules than the order's",
    );
  });

  it("P4: a month that prices the same (฿4,500): its quote, then a −฿4,500 take-back with no quote beside it", () => {
    const built = months(thb(4_500), withRules(ORDER));
    expect(built.pairsFirst).toBe(2);
    expect(built.charges.map((c) => [c.kind, c.total])).toEqual([
      ["period", String(thb(4_500))],
      ["difference", String(-thb(4_500))],
    ]);
    expect(top(built.charges[1]).charge_rules).toEqual(ORDER);
    expect(top(built.charges[1]).quote).toBeNull();
  });
});
