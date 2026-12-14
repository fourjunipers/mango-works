/**
 * Issue 205 (Mark, 13 and 14 Dec 2026): a line priced through laterDayOff()
 * (an Extend, a Remainder swap with the customer's discount kept) records
 * the ratio it carried, and its floor after a manual swap, in its snapshot
 * (`later_day_ratio`, laterDayRecord()). A later read takes that record
 * (laterDayRatioOf()) instead of the line's charged ÷ (list + season), which
 * is not the ratio carried once a season and a discount meet on the line:
 * ฿300 a day, +20% season, 10% off: the booking ฿324 a day, then Extend ฿330,
 * ฿330, ฿330, never ฿335.
 *
 * Amounts are THB minor units.
 */
import { describe, expect, it } from "vitest";
import { laterDayOff, laterDayRatioOf, laterDayRecord } from "./order-change-rules";

const thb = (baht: number) => BigInt(Math.round(baht * 100));
/** A day of a bike: its list price and its season adjustment (signed). */
const day = (list: number, season = 0) => ({ list: thb(list), seasonPrice: thb(list + season) });
/** A ratio: `charged` of `before`. */
const ratio = (charged: number, before: number) => ({ priceBeforeDiscount: thb(before), charged: thb(charged) });
const FLOOR_PRODUCT = "6f0e9a52-3c1d-4b7e-9a10-2d5c8e4f7b31";

/** What the day comes to with laterDayOff()'s discount off. */
const priced = (
  d: { list: bigint; seasonPrice: bigint },
  read: { last: ReturnType<typeof ratio> | null; floor: { price: ReturnType<typeof day>; last: ReturnType<typeof ratio> | null } | null },
) => d.seasonPrice - laterDayOff(d, read.last, read.floor);

/** The next read of a line that recorded what it carried. */
function readBack(record: ReturnType<typeof laterDayRecord>) {
  const read = laterDayRatioOf({ id: "0", version: 3, later_day_ratio: record });
  if (!read) throw new Error("the record did not read back");
  return read;
}

describe("laterDayRecord: what the line records", () => {
  it("the ratio carried, as integer strings of minor units", () => {
    expect(laterDayRecord(ratio(972, 1080), null)).toEqual({
      price_before_discount: "108000",
      charged: "97200",
    });
  });

  it("after a manual swap, the floor too: its product and the ratio it was priced at", () => {
    expect(laterDayRecord(ratio(0, 600), { productId: FLOOR_PRODUCT, last: ratio(810, 900) })).toEqual({
      price_before_discount: "60000",
      charged: "0",
      floor: { product_id: FLOOR_PRODUCT, price_before_discount: "90000", charged: "81000" },
    });
  });

  it("a floor with no ratio of its own (the product it was swapped from at full price): the product alone", () => {
    expect(laterDayRecord(ratio(0, 600), { productId: FLOOR_PRODUCT, last: null })).toEqual({
      price_before_discount: "60000",
      charged: "0",
      floor: { product_id: FLOOR_PRODUCT },
    });
  });
});

describe("laterDayRatioOf: the same ratio again, never a drifted one", () => {
  it("issue 205: ฿300 with a +20% season, the booking at 10% off (฿972 of ฿1,080): Extend ฿330, then ฿330, ฿330 (not ฿335, ฿339.17)", () => {
    const d = day(300, 60);
    const booking = ratio(972, 1080);
    const first = priced(d, { last: booking, floor: null });
    expect(first).toBe(thb(330));
    let read = readBack(laterDayRecord(booking, null));
    const second = priced(d, { last: read.last, floor: null });
    expect(second).toBe(thb(330));
    read = readBack(laterDayRecord(read.last!, null));
    expect(priced(d, { last: read.last, floor: null })).toBe(thb(330));
    // What reading the line itself gives (charged ÷ (list + season)): the drift.
    expect(priced(d, { last: ratio(330, 360), floor: null })).toBe(thb(335));
  });

  it("a −20% season: ฿210, then ฿210 (not ฿202.50)", () => {
    const d = day(300, -60);
    const booking = ratio(648, 720);
    expect(priced(d, { last: booking, floor: null })).toBe(thb(210));
    const read = readBack(laterDayRecord(booking, null));
    expect(priced(d, { last: read.last, floor: null })).toBe(thb(210));
    expect(priced(d, { last: ratio(210, 240), floor: null })).toBe(thb(202.5));
  });

  it("the floor after a manual swap read back: the +20% ฿500 bike after −฿300 typed (line ฿0), the ฿300 bike at 90% below it: ฿270, then ฿270 (not ฿325)", () => {
    const d = day(500, 100);
    const floor = { price: day(300), last: ratio(810, 900) };
    const swapLine = ratio(0, 600);
    expect(priced(d, { last: swapLine, floor })).toBe(thb(270));
    const read = readBack(laterDayRecord(swapLine, { productId: FLOOR_PRODUCT, last: floor.last }));
    expect(read.floor).toEqual({ productId: FLOOR_PRODUCT, last: floor.last });
    expect(priced(d, { last: read.last, floor: { price: day(300), last: read.floor!.last } })).toBe(thb(270));
    // The line read as it is (฿270 of ฿600) with no floor: the drift.
    expect(priced(d, { last: ratio(270, 600), floor: null })).toBe(thb(325));
  });

  it("a floor recorded with no ratio of its own reads back with none", () => {
    const read = readBack(laterDayRecord(ratio(0, 600), { productId: FLOOR_PRODUCT, last: null }));
    expect(read).toEqual({ last: ratio(0, 600), floor: { productId: FLOOR_PRODUCT, last: null } });
  });

  it("decision 1 (Mark, 14 Dec 2026): a recorded 0% with no floor carries nothing, as a ฿0 booking line does: the day at full price", () => {
    const read = readBack(laterDayRecord(ratio(0, 1080), null));
    expect(read).toEqual({ last: null, floor: null });
    expect(priced(day(500, 100), { last: read.last, floor: null })).toBe(thb(600));
    expect(priced(day(500, -100), { last: read.last, floor: null })).toBe(thb(400));
  });

  it("Fable's fault 2 (Mark, 14 Dec 2026): inside the booked period a recorded 0% is 0% again, the day priced at its season only", () => {
    const read = laterDayRatioOf({ later_day_ratio: laterDayRecord(ratio(0, 900), null) }, { inPeriod: true });
    expect(read).toEqual({ last: ratio(0, 900), floor: null });
    expect(priced(day(200, 40), { last: read!.last, floor: null })).toBe(thb(40));
    expect(priced(day(200), { last: read!.last, floor: null })).toBe(BigInt(0));
  });

  it("Fable's fault 3 (decision 1, Mark, 14 Dec 2026): a floor recorded at 0%: inPeriod keeps 0%, after the booked period it carries nothing", () => {
    const snapshot = { later_day_ratio: laterDayRecord(ratio(0, 400), { productId: FLOOR_PRODUCT, last: ratio(0, 500) }) };
    expect(laterDayRatioOf(snapshot, { inPeriod: true })).toEqual({
      last: ratio(0, 400),
      floor: { productId: FLOOR_PRODUCT, last: ratio(0, 500) },
    });
    expect(laterDayRatioOf(snapshot)).toEqual({ last: ratio(0, 400), floor: { productId: FLOOR_PRODUCT, last: null } });
  });

  it("inside the booked period any other record reads as after it", () => {
    const record = laterDayRecord(ratio(972, 1080), { productId: FLOOR_PRODUCT, last: null });
    expect(laterDayRatioOf({ later_day_ratio: record }, { inPeriod: true })).toEqual(laterDayRatioOf({ later_day_ratio: record }));
    expect(laterDayRatioOf({ later_day_ratio: { charged: "1" } }, { inPeriod: true })).toBeNull();
  });

  it("a recorded 0% with a floor stays 0% (a manual swap's ฿0 line, whose floor applies: issue 152)", () => {
    const read = readBack(laterDayRecord(ratio(0, 600), { productId: FLOOR_PRODUCT, last: ratio(810, 900) }));
    expect(read.last).toEqual(ratio(0, 600));
  });

  it("a ratio of 100% reads back as 100%", () => {
    expect(readBack(laterDayRecord(ratio(360, 360), null))).toEqual({ last: ratio(360, 360), floor: null });
  });
});

describe("laterDayRatioOf: a line with no record, or a record it can't read, reads as before (null)", () => {
  it("old lines: no snapshot, an empty one, one with other keys, a last-day swap's last_day_ratio alone", () => {
    expect(laterDayRatioOf(null)).toBeNull();
    expect(laterDayRatioOf(undefined)).toBeNull();
    expect(laterDayRatioOf({})).toBeNull();
    expect(laterDayRatioOf({ id: "0", version: 3, periods: [] })).toBeNull();
    expect(laterDayRatioOf({ last_day_ratio: { price_before_discount: "60000", charged: "55000" } })).toBeNull();
  });

  const malformed: [string, unknown][] = [
    ["not an object", "60000/55000"],
    ["an array", ["60000", "55000"]],
    ["amounts as numbers", { price_before_discount: 60000, charged: 55000 }],
    ["a negative amount", { price_before_discount: "60000", charged: "-1" }],
    ["a fraction", { price_before_discount: "60000", charged: "550.5" }],
    ["an amount missing", { price_before_discount: "60000" }],
    ["a price of 0", { price_before_discount: "0", charged: "0" }],
    ["charged above the price", { price_before_discount: "60000", charged: "60001" }],
    ["a floor that is not an object", { price_before_discount: "60000", charged: "0", floor: "x" }],
    ["a floor with no product", { price_before_discount: "60000", charged: "0", floor: { price_before_discount: "90000", charged: "81000" } }],
    ["a floor whose product is not an id", { price_before_discount: "60000", charged: "0", floor: { product_id: "bike" } }],
    ["a floor with one amount", { price_before_discount: "60000", charged: "0", floor: { product_id: FLOOR_PRODUCT, charged: "81000" } }],
    ["a floor charged above its price", { price_before_discount: "60000", charged: "0", floor: { product_id: FLOOR_PRODUCT, price_before_discount: "90000", charged: "90001" } }],
    ["a floor priced 0", { price_before_discount: "60000", charged: "0", floor: { product_id: FLOOR_PRODUCT, price_before_discount: "0", charged: "0" } }],
  ];
  for (const [what, record] of malformed) {
    it(`ignored, never a made-up ratio: ${what}`, () => {
      expect(laterDayRatioOf({ later_day_ratio: record })).toBeNull();
    });
  }
});
