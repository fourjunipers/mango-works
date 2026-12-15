/**
 * Issue 252: every charge a rental change sends carries the order's charge
 * rules at the top of its snapshot (store_charges() compares them with
 * orders.charge_rules and reads a missing value as the default rules, so an
 * order with other rules was refused charge_rules_changed).
 *
 * U1: earlyReturnChargeOf() writes the rules it is given, in both branches
 * (credit lines; "no charge", ฿0 with no lines).
 * U2: swapChargeOf() copies its quote's rules to the top, in both branches
 * (a dearer bike, no rest; a cheaper bike, the rest kept as credit), and
 * refuses a quote with none.
 * U3: storedRules() is rulesFromStored() the other way round.
 */
import { type QuoteInput } from "@mango/core/quote";
import { snapshotQuote, type StoredSnapshot } from "@mango/core/quote-snapshot";
import { DEFAULT_RULES, type FullChargeRules } from "@mango/core/rental-days";
import { describe, expect, it } from "vitest";
import * as chargeRules from "./charge-rules";
import { earlyReturnChargeOf, swapChargeOf } from "./rental-changes";

const BANGKOK = "Asia/Bangkok";
const thb = (baht: number) => BigInt(baht * 100);
const at = (iso: string) => new Date(iso);

const CALENDAR = {
  version: 1,
  day_counting: "calendar_days",
  grace_minutes: 30,
  late_hourly: true,
} as const;
const HOURLY = {
  version: 1,
  day_counting: "periods_24h",
  grace_minutes: 0,
  late_hourly: true,
} as const;

const from = {
  rental: 0,
  product_id: "a",
  product_type: "vehicle",
  period_start: "2027-01-03T03:00:00.000Z",
  period_end: "2027-01-05T03:00:00.000Z",
};

const perDay = (baht: number) => ({
  method: "per_period" as const,
  amount: thb(baht),
  period: "day" as const,
});

/** The new bike's quote for the two days left, priced by `rules`, the old bike's unused part a credit. */
function swapQuote(baht: number, credit: bigint, rules: FullChargeRules): StoredSnapshot {
  const input: QuoteInput = {
    taxInclusive: true,
    couponsEnabled: false,
    deposit: { shop: { mode: "none" } },
    lines: [
      {
        id: "b",
        productId: "b",
        pricing: perDay(baht),
        quantity: 1,
        taxRateBp: null,
        vehicle: true,
        rentalStart: at("2027-01-01T03:00:00.000Z"),
        span: {
          start: at("2027-01-03T02:30:00.000Z"),
          end: at("2027-01-05T03:00:00.000Z"),
          timeZone: BANGKOK,
          rules,
        },
      },
    ],
    credits: [{ id: "from-a", amount: credit, taxRateBp: null }],
  };
  return snapshotQuote(input, {
    currency: "THB",
    exponent: 2,
    pricedAt: at("2027-01-03T02:30:00.000Z"),
    lines: { b: { productName: "b", productType: "vehicle" as const, taxProfile: null } },
  }) as StoredSnapshot;
}

const rulesOf = (snapshot: unknown) => (snapshot as { charge_rules?: unknown }).charge_rules;

describe("U1: earlyReturnChargeOf() carries the order's rules (issue 252)", () => {
  const credits = [{ ...from, amount: thb(600), taxRateBp: null }];
  for (const leftover of ["credit", "refund", "no_charge"] as const)
    it(`${leftover}: the rules it is given, at the top of the snapshot`, () => {
      const charge = earlyReturnChargeOf({
        pricedAt: "2027-01-03T02:30:00.000Z",
        taxInclusive: true,
        leftover,
        credits,
        chargeRules: HOURLY,
      } as Parameters<typeof earlyReturnChargeOf>[0]);
      expect(rulesOf(charge.snapshot)).toEqual(HOURLY);
      expect(charge.total).toBe(leftover === "no_charge" ? "0" : (-thb(600)).toString());
    });
});

describe("U2: swapChargeOf() copies its quote's rules to the top (issue 252)", () => {
  it("a dearer bike (฿300 → ฿500, 2 days left: ฿1,000 less ฿600 = ฿400): the quote's calendar rules", () => {
    const snapshot = swapQuote(500, thb(600), {
      dayCounting: "calendar_days",
      graceMinutes: 30,
      lateHourly: true,
    });
    expect(snapshot.charge_rules).toEqual(CALENDAR);
    const charge = swapChargeOf(snapshot, () => 0, from, { option: "remainder" });
    expect(charge.total).toBe(thb(400).toString());
    expect(rulesOf(charge.snapshot)).toEqual(CALENDAR);
  });

  it("a cheaper bike (฿300 → ฿200: ฿400 new, ฿200 kept): the quote's hourly rules", () => {
    const snapshot = swapQuote(200, thb(400), { ...DEFAULT_RULES, lateHourly: true });
    const charge = swapChargeOf(
      snapshot,
      () => 0,
      from,
      { option: "remainder", leftover: "credit" },
      { amount: thb(200), taxRateBp: null },
    );
    expect(charge.total).toBe((-thb(200)).toString());
    expect(rulesOf(charge.snapshot)).toEqual(HOURLY);
  });

  it("a quote with no rules is refused (RangeError), never sent as the defaults", () => {
    const snapshot = swapQuote(500, thb(600), DEFAULT_RULES);
    const bare = { ...snapshot } as Record<string, unknown>;
    delete bare.charge_rules;
    expect(() =>
      swapChargeOf(bare as StoredSnapshot, () => 0, from, { option: "remainder" }),
    ).toThrow(RangeError);
  });
});

describe("U3: storedRules() is rulesFromStored() the other way round", () => {
  for (const stored of [CALENDAR, HOURLY, { version: 1, day_counting: "periods_24h", grace_minutes: 0, late_hourly: false }] as const)
    it(JSON.stringify(stored), () => {
      const storedRules = (chargeRules as Record<string, unknown>).storedRules as
        | ((rules: FullChargeRules) => unknown)
        | undefined;
      expect(typeof storedRules).toBe("function");
      expect(storedRules!(chargeRules.rulesFromStored(stored))).toEqual(stored);
    });
});
