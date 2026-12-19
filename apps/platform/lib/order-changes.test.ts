/**
 * The pure rules behind the order page's priced changes
 * (lib/order-change-rules.ts; lib/order-changes.ts builds the requests
 * with them): late or not, an extension's month periods, which charges an
 * edit re-prices, and a swap option's charge for the new bike.
 */
import { describe, expect, it } from "vitest";
import {
  discountTo,
  extensionPeriods,
  isLate,
  lateFrom,
  repricedParts,
  repricedSet,
  swapNewCharged,
} from "./order-change-rules";

const big = (n: number) => BigInt(n);

describe("late or not (the order's grace)", () => {
  const end = new Date("2027-01-10T10:00:00Z");
  it("is late only after the end plus the grace", () => {
    expect(isLate(end, new Date("2027-01-10T10:59:00Z"), 60)).toBe(false);
    expect(isLate(end, new Date("2027-01-10T11:00:00Z"), 60)).toBe(false);
    expect(isLate(end, new Date("2027-01-10T11:00:01Z"), 60)).toBe(true);
    expect(isLate(end, new Date("2027-01-10T10:00:01Z"), 0)).toBe(true);
  });
  it("says when it becomes late", () => {
    expect(lateFrom(end, 90).toISOString()).toBe("2027-01-10T11:30:00.000Z");
  });
});

describe("extensionPeriods(): one charge per month period added", () => {
  it("a rental that stays at 30 days or less is one period", () => {
    expect(
      extensionPeriods({
        rentalStart: new Date("2027-01-01T03:00:00Z"),
        wasEnd: new Date("2027-01-05T03:00:00Z"),
        newEnd: new Date("2027-01-12T03:00:00Z"),
        timeZone: "Asia/Bangkok",
      }),
    ).toEqual([
      {
        start: new Date("2027-01-05T03:00:00Z"),
        end: new Date("2027-01-12T03:00:00Z"),
      },
    ]);
  });

  it("the order's rules (CR3): on calendar days the months run from 00:00 on the pickup date", () => {
    const rules = { dayCounting: "calendar_days" } as const;
    // Picked up 18:00 on 11 Jan in Bangkok: month one ends at 00:00 on 11 Feb
    // (10 Feb 17:00 UTC), not at 18:00 on 11 Feb.
    const periods = extensionPeriods({
      rentalStart: new Date("2027-01-11T11:00:00Z"),
      wasEnd: new Date("2027-02-05T11:00:00Z"),
      newEnd: new Date("2027-03-01T03:00:00Z"),
      timeZone: "Asia/Bangkok",
      rules,
    });
    expect(periods.map((p) => p.end.toISOString())).toEqual([
      "2027-02-10T17:00:00.000Z",
      "2027-03-01T03:00:00.000Z",
    ]);
    // The same on 24-hour periods: cut at 18:00 on 11 Feb.
    expect(
      extensionPeriods({
        rentalStart: new Date("2027-01-11T11:00:00Z"),
        wasEnd: new Date("2027-02-05T11:00:00Z"),
        newEnd: new Date("2027-03-01T03:00:00Z"),
        timeZone: "Asia/Bangkok",
      }).map((p) => p.end.toISOString()),
    ).toEqual(["2027-02-11T11:00:00.000Z", "2027-03-01T03:00:00.000Z"]);
  });

  it("a long rental is cut at each month from its own pickup", () => {
    const periods = extensionPeriods({
      rentalStart: new Date("2027-01-11T03:00:00Z"),
      wasEnd: new Date("2027-02-11T03:00:00Z"),
      newEnd: new Date("2027-04-01T03:00:00Z"),
      timeZone: "Asia/Bangkok",
    });
    expect(periods.map((p) => [p.start.toISOString(), p.end.toISOString()])).toEqual([
      ["2027-02-11T03:00:00.000Z", "2027-03-11T03:00:00.000Z"],
      ["2027-03-11T03:00:00.000Z", "2027-04-01T03:00:00.000Z"],
    ]);
  });

  it("follows the wall clock across daylight saving (New York)", () => {
    const periods = extensionPeriods({
      // 9:00 on 10 Feb, before the clocks go forward on 14 Mar 2027.
      rentalStart: new Date("2027-02-10T14:00:00Z"),
      wasEnd: new Date("2027-03-05T14:00:00Z"),
      newEnd: new Date("2027-04-20T13:00:00Z"),
      timeZone: "America/New_York",
    });
    expect(periods.map((p) => p.end.toISOString())).toEqual([
      "2027-03-10T14:00:00.000Z",
      "2027-04-10T13:00:00.000Z",
      "2027-04-20T13:00:00.000Z",
    ]);
  });

  it("an extension that ends at a month boundary has no empty period", () => {
    const periods = extensionPeriods({
      rentalStart: new Date("2027-01-11T03:00:00Z"),
      wasEnd: new Date("2027-02-11T03:00:00Z"),
      newEnd: new Date("2027-03-11T03:00:00Z"),
      timeZone: "Asia/Bangkok",
    });
    expect(periods).toHaveLength(1);
  });

  it("refuses an end that is not later", () => {
    expect(() =>
      extensionPeriods({
        rentalStart: new Date("2027-01-01T00:00:00Z"),
        wasEnd: new Date("2027-01-05T00:00:00Z"),
        newEnd: new Date("2027-01-05T00:00:00Z"),
        timeZone: "UTC",
      }),
    ).toThrow(RangeError);
  });
});

describe("repricedSet(): which charges an edit re-prices", () => {
  const charges = [
    { id: "booking", kind: "booking", rentalIds: ["a", "b"] },
    { id: "month2", kind: "period", rentalIds: ["a"] },
    { id: "added", kind: "addition", rentalIds: ["c"] },
    { id: "diff", kind: "difference", rentalIds: ["b", null] },
    { id: "late", kind: "late_return", rentalIds: ["a"] },
    { id: "ext", kind: "extension", rentalIds: ["b"] },
  ];

  it("takes every charge billing the rental changed, and every rental those bill", () => {
    expect(repricedSet(charges, ["b"])).toEqual({
      chargeIds: ["booking", "month2", "diff"],
      rentalIds: ["b", "a"],
    });
  });

  it("leaves another booking's addition alone", () => {
    expect(repricedSet(charges, ["c"])).toEqual({
      chargeIds: ["added"],
      rentalIds: ["c"],
    });
  });

  it("never re-prices a late, extension, swap or early-return charge", () => {
    const set = repricedSet(charges, ["a", "b", "c"]);
    expect(set.chargeIds).not.toContain("late");
    expect(set.chargeIds).not.toContain("ext");
  });

  it("a rental with no billing charge is priced alone", () => {
    expect(repricedSet(charges, ["z"])).toEqual({ chargeIds: [], rentalIds: ["z"] });
  });
});

describe("repricedParts(): the booked part and the added part of a re-price (issue 315)", () => {
  const charges = [
    { id: "booking", kind: "booking", rentalIds: ["a", "helmet"] },
    { id: "month2", kind: "period", rentalIds: ["a"] },
    { id: "added", kind: "addition", rentalIds: ["b"] },
    { id: "addedMonth2", kind: "period", rentalIds: ["b"] },
    { id: "added2", kind: "addition", rentalIds: ["c"] },
    { id: "late", kind: "late_return", rentalIds: ["a"] },
  ];

  it("the booked and an added rental changed together are two parts, each with its own later months", () => {
    expect(repricedParts(charges, ["a", "b"])).toEqual({
      booked: { chargeIds: ["booking", "month2"], rentalIds: ["a", "helmet"] },
      added: { chargeIds: ["added", "addedMonth2"], rentalIds: ["b"] },
    });
  });

  it("the booked rental alone, or an added rental alone, is one part", () => {
    expect(repricedParts(charges, ["a"])).toEqual({
      booked: { chargeIds: ["booking", "month2"], rentalIds: ["a", "helmet"] },
      added: { chargeIds: [], rentalIds: [] },
    });
    expect(repricedParts(charges, ["b"])).toEqual({
      booked: { chargeIds: [], rentalIds: [] },
      added: { chargeIds: ["added", "addedMonth2"], rentalIds: ["b"] },
    });
  });

  it("two added rentals changed together are one added part", () => {
    expect(repricedParts(charges, ["c", "b"])).toEqual({
      booked: { chargeIds: [], rentalIds: [] },
      added: { chargeIds: ["added", "addedMonth2", "added2"], rentalIds: ["b", "c"] },
    });
  });

  it("a difference that bills the booked and the added rental joins the addition to the booked part, whole", () => {
    const joined = [...charges, { id: "diff", kind: "difference", rentalIds: ["a", "b", null] }];
    for (const changed of [["a", "b"], ["a"], ["b"]])
      expect(repricedParts(joined, changed)).toEqual({
        booked: {
          chargeIds: ["booking", "month2", "added", "addedMonth2", "diff"],
          rentalIds: expect.arrayContaining(["a", "helmet", "b"]),
        },
        added: { chargeIds: [], rentalIds: [] },
      });
    // Another added rental, which that difference does not bill, stays apart.
    expect(repricedParts(joined, ["a", "c"]).added).toEqual({ chargeIds: ["added2"], rentalIds: ["c"] });
  });

  it("a difference that bills the added rental alone stays in the added part", () => {
    const own = [...charges, { id: "diffB", kind: "difference", rentalIds: ["b"] }];
    expect(repricedParts(own, ["a", "b"])).toEqual({
      booked: { chargeIds: ["booking", "month2"], rentalIds: ["a", "helmet"] },
      added: { chargeIds: ["added", "addedMonth2", "diffB"], rentalIds: ["b"] },
    });
  });

  it("an order with two booking charges (an addition stored as a booking charge before issue 303) keeps both in the booked part", () => {
    const old = [
      { id: "booking", kind: "booking", rentalIds: ["a"] },
      { id: "second", kind: "booking", rentalIds: ["b"] },
    ];
    expect(repricedParts(old, ["a", "b"])).toEqual({
      booked: { chargeIds: ["booking", "second"], rentalIds: ["a", "b"] },
      added: { chargeIds: [], rentalIds: [] },
    });
  });

  it("a rental no charge bills goes with the booked part, or with the added part when no booking charge is re-priced", () => {
    expect(repricedParts(charges, ["a", "b", "z"])).toMatchObject({
      booked: { rentalIds: ["a", "helmet", "z"] },
      added: { rentalIds: ["b"] },
    });
    expect(repricedParts(charges, ["b", "z"])).toMatchObject({
      booked: { chargeIds: [], rentalIds: [] },
      added: { rentalIds: ["b", "z"] },
    });
    expect(repricedParts(charges, ["z"])).toEqual({
      booked: { chargeIds: [], rentalIds: ["z"] },
      added: { chargeIds: [], rentalIds: [] },
    });
  });

  it("never takes a late, extension, swap or early-return charge", () => {
    const parts = repricedParts(charges, ["a", "b", "c"]);
    expect([...parts.booked.chargeIds, ...parts.added.chargeIds]).not.toContain("late");
  });
});

describe("swapNewCharged(): the new bike's period by the option chosen", () => {
  const amounts = {
    unusedCharged: big(1500),
    remainder: {
      keepDiscount: { newCharged: big(2500), extra: big(1000) },
      fullPrice: { newCharged: big(3000), extra: big(1500) },
    },
    proratedDifference: { amount: big(400), remainingDays: 15, periodDays: 30 },
  };

  it("remainder: at the customer's discount when the shop keeps it", () => {
    expect(swapNewCharged(amounts, "remainder", true)).toBe(big(2500));
    expect(swapNewCharged(amounts, "remainder", false)).toBe(big(3000));
  });

  it("prorated: the unused part plus the prorated difference", () => {
    expect(swapNewCharged(amounts, "prorated", true)).toBe(big(1900));
  });

  it("no charge: just the unused part (nothing more to pay)", () => {
    expect(swapNewCharged(amounts, "no_charge", true)).toBe(big(1500));
  });

  it("manual: the unused part plus the staff's figure, never below 0", () => {
    expect(swapNewCharged(amounts, "manual", true, big(200))).toBe(big(1700));
    expect(swapNewCharged(amounts, "manual", true, big(-5000))).toBe(big(0));
  });

  it("a cheaper bike's prorated difference below the unused part stays at 0 or above", () => {
    expect(
      swapNewCharged(
        { ...amounts, proratedDifference: { amount: big(-2000), remainingDays: 15, periodDays: 30 } },
        "prorated",
        true,
      ),
    ).toBe(big(0));
  });
});

describe("discountTo()", () => {
  it("brings a list price down to a target, never up", () => {
    expect(discountTo(big(3000), big(2500))).toBe(big(500));
    expect(discountTo(big(3000), big(3000))).toBe(big(0));
    expect(discountTo(big(3000), big(3500))).toBe(big(0));
  });
});
