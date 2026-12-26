/**
 * Issue 152 (Mark, 8 and 10 Dec 2026): what an added or late day costs after
 * a swap. laterProductOf() walks the rental's swaps for the product later
 * days are priced by; laterDayOff() is the staff discount on such a day: the
 * last period's ratio carried, never above 100%, and after a manual swap
 * never below the lower of the no-swap price and the new bike's price.
 *
 * Amounts are THB minor units.
 */
import { describe, expect, it } from "vitest";
import {
  laterDayOff,
  laterProductOf,
  lastDaySwapChoices,
  lastDaySwapRatio,
  lastDayTwinOf,
  swapKindOf,
  swapNewCharged,
  type SwapStep,
} from "./order-change-rules";

const thb = (baht: number) => BigInt(baht * 100);
/** A day of a bike with no season: list and season price the same. */
const day = (baht: number) => ({ list: thb(baht), seasonPrice: thb(baht) });
/** A period line's ratio: `charged` of `before`. */
const ratio = (charged: number, before: number) => ({
  priceBeforeDiscount: thb(before),
  charged: thb(charged),
});
/** What the day comes to with the discount off. */
const after = (price: { seasonPrice: bigint }, off: bigint) => price.seasonPrice - off;

describe("laterDayOff: no manual swap (as before)", () => {
  it("carries the last period's ratio: 20% off a ฿300 day is ฿240", () => {
    expect(after(day(300), laterDayOff(day(300), ratio(480, 600)))).toBe(thb(240));
  });

  it("nothing to carry: the day at its price", () => {
    expect(laterDayOff(day(500), null)).toBe(BigInt(0));
  });

  it("a ratio above 100% is capped: never more than the day's price", () => {
    expect(laterDayOff(day(500), ratio(700, 500))).toBe(BigInt(0));
    expect(after(day(500), laterDayOff(day(500), ratio(700, 500)))).toBe(thb(500));
  });
});

describe("laterDayOff: after a manual swap, the floor (Mark, 10 Dec 2026)", () => {
  // Booked ฿300 a day at list (no discount); two days, ฿300 unused at the swap.
  const booked = { price: day(300), last: ratio(600, 600) };

  it("฿0 typed, ฿300 → ฿500: the swap's line carries 60% (฿300 of ฿500); the floor is ฿300: ฿300 a day", () => {
    expect(after(day(500), laterDayOff(day(500), ratio(300, 500), booked))).toBe(thb(300));
  });

  it("+฿100 typed: ฿400 of ฿500 carried, above the floor: ฿400 a day", () => {
    expect(after(day(500), laterDayOff(day(500), ratio(400, 500), booked))).toBe(thb(400));
  });

  it("+฿200 typed: the swap's line at list: ฿500 a day", () => {
    expect(after(day(500), laterDayOff(day(500), ratio(500, 500), booked))).toBe(thb(500));
  });

  it("a downgrade to ฿200 with −฿250 typed: ฿50 of ฿200 carried, the floor is the lower of ฿300 and ฿200: ฿200 a day", () => {
    expect(after(day(200), laterDayOff(day(200), ratio(50, 200), booked))).toBe(thb(200));
  });

  it("a ฿300 booking at 90% (฿270), ฿0 typed to ฿500: ฿270 of ฿500 carried, the floor ฿270: ฿270 a day", () => {
    const at90 = { price: day(300), last: ratio(540, 600) };
    expect(after(day(500), laterDayOff(day(500), ratio(270, 500), at90))).toBe(thb(270));
  });

  it("the floor never takes the day above the new bike's price, whatever the old one cost", () => {
    const dear = { price: day(900), last: ratio(900, 900) };
    expect(after(day(500), laterDayOff(day(500), ratio(100, 500), dear))).toBe(thb(500));
  });

  it("a swap's line at ฿0 (nothing carried): the new bike's price, ฿200", () => {
    expect(after(day(200), laterDayOff(day(200), null, booked))).toBe(thb(200));
  });

  it("seasons: the floor's (b) is the new bike's price after seasons", () => {
    // ฿500 list, +฿100 season: ฿600 a day. Carried 10% of the list: ฿50 off.
    const season = { list: thb(500), seasonPrice: thb(600) };
    const dear = { price: day(900), last: ratio(900, 900) };
    expect(after(season, laterDayOff(season, ratio(50, 500), dear))).toBe(thb(600));
  });
});

describe("laterProductOf: the product later days are priced by", () => {
  const step = (s: Partial<SwapStep>): SwapStep => ({
    from: "a",
    to: "b",
    option: "remainder",
    chargeId: "c1",
    ...s,
  });

  it("no swap: the booked product", () => {
    expect(laterProductOf("a", [])).toEqual({ productId: "a", skip: new Set(), manual: new Map() });
  });

  it("remainder and prorated: the new bike's", () => {
    expect(laterProductOf("a", [step({ option: "remainder" })]).productId).toBe("b");
    expect(laterProductOf("a", [step({ option: "prorated" })]).productId).toBe("b");
  });

  it("no charge: the old bike's, and the swap's line gives no ratio", () => {
    const got = laterProductOf("a", [step({ option: "no_charge" })]);
    expect(got.productId).toBe("a");
    expect([...got.skip]).toEqual(["c1"]);
  });

  it("manual: the new bike's, with the product before it kept for the floor", () => {
    const got = laterProductOf("a", [step({ option: "manual" })]);
    expect(got.productId).toBe("b");
    expect([...got.manual]).toEqual([["c1", "a"]]);
  });

  // Mark, after Fable's review of PR 173: a swap that wrote no charge never
  // changes the price of later days.
  it("a swap that wrote no charge (the same price): the product stays", () => {
    expect(laterProductOf("a", [step({ option: null, chargeId: null })]).productId).toBe("a");
  });

  it("in order: a charged swap, then a no-charge one: the first new bike's", () => {
    const got = laterProductOf("a", [
      step({ from: "a", to: "b", option: "remainder", chargeId: "c1" }),
      step({ from: "b", to: "c", option: "no_charge", chargeId: "c2" }),
    ]);
    expect(got.productId).toBe("b");
    expect([...got.skip]).toEqual(["c2"]);
  });

  it("in order: a no-charge swap, then one that wrote no charge: the booked product still", () => {
    const got = laterProductOf("a", [
      step({ from: "a", to: "b", option: "no_charge", chargeId: "c1" }),
      step({ from: "b", to: "c", option: null, chargeId: null }),
    ]);
    expect(got.productId).toBe("a");
  });

  it("a no-charge swap to b, then b swapped for another b unit (no charge written): a", () => {
    expect(
      laterProductOf("a", [
        { from: "a", to: "b", option: "no_charge", chargeId: "c1" },
        { from: "b", to: "b", option: null, chargeId: null },
      ]).productId,
    ).toBe("a");
  });

  it("a charged swap, then one that wrote no charge: the charged swap's bike", () => {
    const got = laterProductOf("a", [
      step({ from: "a", to: "b", option: "remainder", chargeId: "c1" }),
      step({ from: "b", to: "c", option: null, chargeId: null }),
    ]);
    expect(got.productId).toBe("b");
  });

  it("in order: a no-charge swap, then a manual one: the floor's product is the one before the manual swap (the booked one)", () => {
    const got = laterProductOf("a", [
      step({ from: "a", to: "b", option: "no_charge", chargeId: "c1" }),
      step({ from: "b", to: "c", option: "manual", chargeId: "c2" }),
    ]);
    expect(got.productId).toBe("c");
    expect([...got.manual]).toEqual([["c2", "a"]]);
  });
});

// Issue 174 (Mark, 11 and 13 Dec 2026, decision B): a swap on the last
// charged day (nothing left to charge) is no longer "same price": the usual
// options, Manual left out, ฿0 now under each.
// One-order-page plan, 14.9 (Mark: a typed price never moves to another model).
describe("swapKindOf: a price typed by staff on the rental", () => {
  const same = [{ old: thb(600), new: thb(600), oldList: thb(600), newList: thb(600) }];

  it("another model at the same list price is priced: the typed price ends with the old bike", () => {
    expect(swapKindOf({ periods: same, sameProduct: false, typedPrice: true })).toBe("priced");
  });

  it("another bike of the same model keeps it: only the vehicle changes", () => {
    expect(swapKindOf({ periods: same, sameProduct: true, typedPrice: true })).toBe("same_price");
  });

  it("nothing left to charge on another model: still the last charged day", () => {
    const none = [{ old: BigInt(0), new: BigInt(0), oldList: BigInt(0), newList: BigInt(0) }];
    expect(swapKindOf({ periods: none, sameProduct: false, typedPrice: true })).toBe("last_charged_day");
  });
});

describe("swapKindOf: same price, the last charged day, or priced", () => {
  // Since issue 288 (Mark, 17 Dec 2026): each billed period left, both bikes
  // priced after seasons at today's prices. Since issue 301 (Mark, 17 Dec
  // 2026, Q1 a) each period also carries both bikes' list prices: nothing
  // left to charge means no billed day left, judged on them.
  const one = (o: bigint, n: bigint, oldList: bigint = o, newList: bigint = n) => [{ old: o, new: n, oldList, newList }];

  it("another product, nothing left to charge on either bike: the last charged day", () => {
    expect(swapKindOf({ periods: one(BigInt(0), BigInt(0)), sameProduct: false })).toBe("last_charged_day");
  });

  it("another unit of the same product, nothing left to charge: same price, as before", () => {
    expect(swapKindOf({ periods: one(BigInt(0), BigInt(0)), sameProduct: true })).toBe("same_price");
  });

  it("the rest the same and above ฿0 (days left): same price, as before", () => {
    expect(swapKindOf({ periods: one(thb(600), thb(600)), sameProduct: false })).toBe("same_price");
  });

  it("the rest differs: priced, as before", () => {
    expect(swapKindOf({ periods: one(thb(300), thb(500)), sameProduct: false })).toBe("priced");
  });

  // Issue 288: the same list price, the new bike +20% over month 2 (฿360 a day).
  it("issue 288: the same list price, a season on a later month of the new bike: priced", () => {
    expect(
      swapKindOf({
        periods: [
          { old: thb(5_700), new: thb(5_700), oldList: thb(5_700), newList: thb(5_700) },
          { old: thb(9_000), new: thb(10_800), oldList: thb(9_000), newList: thb(9_000) },
          { old: thb(4_500), new: thb(4_500), oldList: thb(4_500), newList: thb(4_500) },
        ],
        sameProduct: false,
      }),
    ).toBe("priced");
  });

  it("issue 288: the same total over the rest, the seasons in different months (month 2 −฿600, month 3 +฿600): priced", () => {
    expect(
      swapKindOf({
        periods: [
          { old: thb(5_700), new: thb(5_700), oldList: thb(5_700), newList: thb(5_700) },
          { old: thb(9_600), new: thb(9_000), oldList: thb(9_000), newList: thb(9_000) },
          { old: thb(4_500), new: thb(5_100), oldList: thb(4_500), newList: thb(4_500) },
        ],
        sameProduct: false,
      }),
    ).toBe("priced");
  });

  it("issue 288, a pin: every period the same, seasons included (both bikes +20% over month 2): same price", () => {
    expect(
      swapKindOf({
        periods: [
          { old: thb(5_700), new: thb(5_700), oldList: thb(5_700), newList: thb(5_700) },
          { old: thb(10_800), new: thb(10_800), oldList: thb(9_000), newList: thb(9_000) },
          { old: thb(4_500), new: thb(4_500), oldList: thb(4_500), newList: thb(4_500) },
        ],
        sameProduct: false,
      }),
    ).toBe("same_price");
  });

  // Issue 301 (Mark, 17 Dec 2026, Q1 a): ฿300 -> ฿500 over 2 days left, both
  // bikes ฿0 after seasons on every day left (two -50% seasons each). The
  // same price in every period, and days are left (lists ฿600 and ฿1,000):
  // the same price, never the last charged day.
  it("issue 301: both bikes ฿0 after seasons on every day left, other list prices: same price (not the last charged day)", () => {
    expect(swapKindOf({ periods: one(BigInt(0), BigInt(0), thb(600), thb(1_000)), sameProduct: false })).toBe("same_price");
  });

  it("issue 301, a pin: no billed day left (both lists ฿0): the last charged day, as before PR 300", () => {
    expect(swapKindOf({ periods: one(BigInt(0), BigInt(0), BigInt(0), BigInt(0)), sameProduct: false })).toBe("last_charged_day");
  });
});

describe("lastDaySwapChoices: the options offered on the last charged day", () => {
  const all = ["remainder", "prorated", "no_charge", "manual"] as const;

  it("Manual left out; the shop's default pre-selected", () => {
    expect(lastDaySwapChoices(all, "remainder")).toEqual({
      options: ["remainder", "prorated", "no_charge"],
      option: "remainder",
    });
    expect(lastDaySwapChoices(all, "prorated")!.option).toBe("prorated");
    expect(lastDaySwapChoices(all, "no_charge")!.option).toBe("no_charge");
  });

  it("a shop whose default is Manual: Remainder pre-selected, by name", () => {
    expect(lastDaySwapChoices(["no_charge", "remainder", "manual"], "manual")).toEqual({
      options: ["no_charge", "remainder"],
      option: "remainder",
    });
  });

  it("Manual by default and Remainder not allowed: the first option left", () => {
    expect(lastDaySwapChoices(["no_charge", "prorated", "manual"], "manual")).toEqual({
      options: ["no_charge", "prorated"],
      option: "no_charge",
    });
  });

  it("nothing but Manual offered (a shop allowing only Manual, or a member without the price permission): no choice, so a same-price swap", () => {
    expect(lastDaySwapChoices(["manual"], "manual")).toBeNull();
    expect(lastDaySwapChoices([], "remainder")).toBeNull();
  });

  it("฿0 now under each option offered: nothing unused, nothing left to charge", () => {
    const nothing = {
      unusedCharged: BigInt(0),
      remainder: { keepDiscount: { newCharged: BigInt(0) }, fullPrice: { newCharged: BigInt(0) } },
      proratedDifference: { amount: BigInt(0) },
    } as Parameters<typeof swapNewCharged>[0];
    for (const option of lastDaySwapChoices(all, "remainder")!.options)
      for (const keep of [true, false]) expect(swapNewCharged(nothing, option, keep)).toBe(BigInt(0));
  });
});

// Issue 174, Mark, 13 Dec 2026: a last-day swap carries the customer's
// discount exactly as a swap one day earlier with the same option would. The
// amounts are that earlier swap's (swapAmounts()): a 3-day ฿300 booking at
// 10% off, swapped with one day left to the ฿500 bike: ฿270 unused, the new
// day ฿450 at the customer's discount or ฿500 at list, the prorated
// difference (฿1,500 − ฿900) × 1/3 = ฿200.
describe("lastDaySwapRatio: the ratio a last-day swap's ฿0 line carries", () => {
  const earlier = {
    unusedCharged: thb(270),
    remainder: { keepDiscount: { newCharged: thb(450) }, fullPrice: { newCharged: thb(500) } },
    proratedDifference: { amount: thb(200) },
  } as Parameters<typeof lastDaySwapRatio>[0];

  it("Remainder, the discount kept: ฿450 of ฿500 (a later ฿500 day is ฿450)", () => {
    expect(lastDaySwapRatio(earlier, "remainder", true, thb(500))).toEqual(ratio(450, 500));
  });

  it("Remainder, the discount not kept: ฿500 of ฿500 (a later day at list)", () => {
    expect(lastDaySwapRatio(earlier, "remainder", false, thb(500))).toEqual(ratio(500, 500));
  });

  it("Prorated: ฿270 + ฿200 = ฿470 of ฿500, whatever the keep setting", () => {
    expect(lastDaySwapRatio(earlier, "prorated", true, thb(500))).toEqual(ratio(470, 500));
    expect(lastDaySwapRatio(earlier, "prorated", false, thb(500))).toEqual(ratio(470, 500));
  });

  it("never above the new day's price; nothing for No charge or Manual, or a day priced ฿0", () => {
    expect(lastDaySwapRatio(earlier, "remainder", false, thb(400))).toEqual(ratio(400, 400));
    expect(lastDaySwapRatio(earlier, "no_charge", true, thb(500))).toBeNull();
    expect(lastDaySwapRatio(earlier, "manual", true, thb(500))).toBeNull();
    expect(lastDaySwapRatio(earlier, "remainder", true, BigInt(0))).toBeNull();
  });

  it("nothing when the option's figure is ฿0 (review of PR 195, Medium 2): a ฿0 line carries no ratio, as the day-earlier twin's", () => {
    const free = {
      unusedCharged: BigInt(0),
      remainder: { keepDiscount: { newCharged: BigInt(0) }, fullPrice: { newCharged: thb(500) } },
      proratedDifference: { amount: -thb(100) },
    } as Parameters<typeof lastDaySwapRatio>[0];
    // A 100%-off booking, Remainder with the discount kept: ฿0.
    expect(lastDaySwapRatio(free, "remainder", true, thb(500))).toBeNull();
    // Not kept: ฿500 of ฿500, as before.
    expect(lastDaySwapRatio(free, "remainder", false, thb(500))).toEqual(ratio(500, 500));
    // Prorated to a cheaper bike: ฿0 − ฿100 clamps to ฿0.
    expect(lastDaySwapRatio(free, "prorated", true, thb(200))).toBeNull();
  });
});

// Fable's review of PR 199 (a): the recorded twin's start is used only inside
// [the rental's start, the period's end). Before the pickup swapAmounts()
// would throw; at or after the period's end the twin's span is empty. Outside
// it the line is read as having no twin: the swap is priced as before #196.
describe("lastDayTwinOf: the recorded day-earlier twin, only inside the rental and the period", () => {
  const rentalStart = new Date("2027-03-01T03:00:00.000Z");
  const periodEnd = new Date("2027-03-04T03:00:00.000Z");
  const bounds = { rentalStart, periodEnd };
  const line = (start: string) => ({
    last_day_twin: { start, price_before_discount: "50000", charged: "45000" },
  });
  const twin = (start: string) => ({
    start: new Date(start),
    priceBeforeDiscount: thb(500),
    charged: thb(450),
  });

  it("inside: the twin as recorded", () => {
    expect(lastDayTwinOf(line("2027-03-02T03:00:00.000Z"), bounds)).toEqual(twin("2027-03-02T03:00:00.000Z"));
  });

  it("at the rental's start: inside (a 1-day rental's twin starts there)", () => {
    expect(lastDayTwinOf(line("2027-03-01T03:00:00.000Z"), bounds)).toEqual(twin("2027-03-01T03:00:00.000Z"));
  });

  it("a millisecond before the rental's start: null", () => {
    expect(lastDayTwinOf(line("2027-03-01T02:59:59.999Z"), bounds)).toBeNull();
  });

  it("at the period's end: null (an empty span)", () => {
    expect(lastDayTwinOf(line("2027-03-04T03:00:00.000Z"), bounds)).toBeNull();
  });

  it("after the period's end: null", () => {
    expect(lastDayTwinOf(line("2027-03-05T03:00:00.000Z"), bounds)).toBeNull();
  });

  it("a millisecond before the period's end: inside", () => {
    expect(lastDayTwinOf(line("2027-03-04T02:59:59.999Z"), bounds)).toEqual(twin("2027-03-04T02:59:59.999Z"));
  });

  it("anything else is null, as before: no twin, a bad amount, a charge above the price, a bad start", () => {
    expect(lastDayTwinOf(null, bounds)).toBeNull();
    expect(lastDayTwinOf({}, bounds)).toBeNull();
    expect(
      lastDayTwinOf({ last_day_twin: { start: "2027-03-02T03:00:00.000Z", price_before_discount: "500.5", charged: "1" } }, bounds),
    ).toBeNull();
    expect(
      lastDayTwinOf({ last_day_twin: { start: "2027-03-02T03:00:00.000Z", price_before_discount: "100", charged: "101" } }, bounds),
    ).toBeNull();
    expect(lastDayTwinOf({ last_day_twin: { start: "soon", price_before_discount: "100", charged: "1" } }, bounds)).toBeNull();
  });
});
