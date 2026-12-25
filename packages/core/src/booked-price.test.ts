import { describe, expect, it } from "vitest";
import { planBookedCharges } from "./booked-charges";
import { lengthenBooked } from "./booked-price";
import { quote, type BookedPart, type QuoteLineInput } from "./quote";
import { readSnapshot, snapshotQuote } from "./quote-snapshot";
import type { Pricing } from "./rental-price";

const b = (n: number) => BigInt(n);
const day = (n: number) => new Date(Date.UTC(2029, 3, 1 + n, 3));
const perDay = (amount: number): Pricing => ({ method: "per_period", amount: b(amount), period: "day" });
const perMonth = (amount: number): Pricing => ({ method: "per_period", amount: b(amount), period: "month" });
const line = (pricing: Pricing, days: number, more: Partial<QuoteLineInput> = {}): QuoteLineInput => ({
  id: "0", productId: "bike", pricing, quantity: 1, vehicle: true, taxRateBp: null,
  span: { start: day(0), end: day(days), timeZone: "Asia/Bangkok" }, ...more,
});
const input = (lines: QuoteLineInput[]) => ({ taxInclusive: true, couponsEnabled: true, lines, deposit: { shop: { mode: "none" as const } } });
/** What a line was booked at, as its own copy holds it. */
const bookedAt = (l: QuoteLineInput): BookedPart[] => {
  const q = quote(input([l]));
  if (!q.ok) throw new Error("no price");
  return [{ start: l.span.start, end: l.span.end, unit: q.lines[0].unit, listPrice: q.lines[0].listPrice, seasons: [] }];
};
const plan = (l: QuoteLineInput) => {
  const p = planBookedCharges({
    quote: input([l]), productTypes: { "0": "vehicle" }, currency: "THB", now: day(-5), timeZone: "Asia/Bangkok", channel: "walk_in", completedRentals: 0,
  });
  if (p.outcome !== "planned") throw new Error(p.outcome);
  return p.charges.map((c) => {
    const q = quote(c.quote);
    return [c.kind, q.ok ? Number(q.totals.total) : null];
  });
};

describe("a line at its booked price", () => {
  it("costs what was booked, whatever the list says now, and discounts come off it", () => {
    const booked = bookedAt(line(perDay(300), 10));
    const now = line(perDay(350), 10, { booked });
    const q = quote({ ...input([now]), discounts: [{ id: "c", source: "coupon", lines: "all", percentBp: 1000 }] });
    expect(q.ok && [q.totals.listPrice, q.totals.total]).toEqual([b(3000), b(2700)]);
  });

  it("keeps a season that has ended since, by its own copy", () => {
    const booked = bookedAt(line(perDay(300), 3)).map((p) => ({ ...p, seasons: [{ ruleId: "s", name: "High", adjustBp: 2000, periodsInside: 3, amount: b(180) }] }));
    const now = input([line(perDay(300), 3, { booked })]);
    const stored = snapshotQuote(now, { currency: "THB", exponent: 2, pricedAt: day(-1), lines: { "0": { productName: "Bike", productType: "vehicle" } } });
    const read = readSnapshot(stored).lines[0];
    expect([read.amount, read.seasonTotal, read.seasons[0].name]).toEqual([b(1080), b(180), "High"]);
  });

  it("parts that leave a gap, or are cut in two, are refused", () => {
    const booked = bookedAt(line(perDay(300), 3));
    expect(() => quote(input([line(perDay(300), 4, { booked })]))).toThrow(/do not fill/);
  });
});

describe("a booked rental made longer", () => {
  const longer = (was: Pricing, now: Pricing, from: number, to: number) =>
    lengthenBooked(line(now, from), bookedAt(line(was, from)), day(to), 1, []);

  it("10 days at 300, now 350, made 11: 3,350, one part, and readable again", () => {
    const parts = longer(perDay(300), perDay(350), 10, 11);
    expect(parts.map((p) => Number(p.listPrice))).toEqual([3350]);
    const stored = snapshotQuote(input([line(perDay(350), 11, { booked: parts })]), { currency: "THB", exponent: 2, pricedAt: day(0), lines: { "0": { productName: "Bike", productType: "vehicle" } } });
    expect(readSnapshot(stored).lines[0]).toMatchObject({ listPrice: b(3350), periods: { unit: "day", count: 11 } });
    // Longer once more: 12 days.
    expect(lengthenBooked(line(perDay(400), 11), parts, day(12), 1, []).map((p) => Number(p.listPrice))).toEqual([3750]);
  });

  it("the list fell: the booked part stays, the added day at the new price", () => {
    expect(longer(perDay(300), perDay(250), 10, 11).map((p) => Number(p.listPrice))).toEqual([3250]);
  });

  it("over 30 days: months from its own pickup, each on its own charge, the whole price what is booked and added", () => {
    // 20 days become 70: 1 April to 1 May, to 1 June, to 10 June.
    const parts = longer(perDay(300), perDay(350), 20, 70);
    expect(parts.map((p) => [p.start, p.end])).toEqual([[day(0), day(30)], [day(30), day(61)], [day(61), day(70)]]);
    expect(plan(line(perDay(350), 70, { booked: parts }))).toEqual([["booking", 6000 + 3500], ["period", 31 * 350], ["period", 9 * 350]]);
  });

  it("two months at 9,000, now 9,500, made three: 27,500, the months booked as they were", () => {
    const m = (n: number) => bookedAt(line(perMonth(9000), 30)).map((p) => ({ ...p, start: day(n ? 30 : 0), end: day(n ? 61 : 30) }))[0];
    const parts = lengthenBooked(line(perMonth(9500), 61), [m(0), m(1)], day(91), 1, []);
    expect(parts.map((p) => Number(p.listPrice))).toEqual([9000, 9000, 9500]);
  });

  it("a booking of 30 days over a 28-day month: its one part stays whole, the next goes to the month's end", () => {
    const feb = (n: number) => new Date(Date.UTC(2029, 1, 1 + n, 3));
    const at = (pricing: Pricing, n: number): QuoteLineInput => ({ ...line(pricing, 1), span: { start: feb(0), end: feb(n), timeZone: "Asia/Bangkok" } });
    const parts = lengthenBooked(at(perDay(350), 30), bookedAt(at(perDay(300), 30)), feb(40), 1, []);
    expect(parts.map((p) => [p.end, Number(p.listPrice)])).toEqual([[feb(30), 9000], [feb(40), 3500]]);
  });

  it("a flat price stays the price", () => {
    expect(longer({ method: "fixed", amount: b(500) }, { method: "fixed", amount: b(700) }, 3, 5).map((p) => Number(p.listPrice))).toEqual([500]);
  });
});
