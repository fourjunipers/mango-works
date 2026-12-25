import { describe, expect, it } from "vitest";
import { snapshotQuote } from "@mango/core/quote-snapshot";
import { quote } from "@mango/core/quote";
import { bookedLineOf, daysOf, linesInForce, nameProducts, unchangedCharges, usableBooked, withBooked, type PricedLine } from "./booked-lines";

const b = (n: number) => BigInt(n);
const day = (n: number) => new Date(Date.UTC(2029, 3, 1 + n, 3));
/** A line as it is stored for one bike of `bikes`, with its own copy of how it was priced. */
function stored(from: number, to: number, more: Partial<PricedLine> = {}, bikes = 1, season = 0): PricedLine {
  const copy = snapshotQuote(
    {
      taxInclusive: true,
      couponsEnabled: true,
      seasonRules: season ? [{ id: "s", startsOn: "2029-01-01", endsOn: "2029-12-31", repeatsYearly: false, adjustBp: season, products: "all" } as never] : [],
      lines: [{ id: "0", productId: "bike", pricing: { method: "per_period", amount: b(300), period: "day" }, quantity: bikes, vehicle: true, taxRateBp: null, span: { start: day(from), end: day(to), timeZone: "Asia/Bangkok" } }],
      deposit: { shop: { mode: "none" } },
    },
    { currency: "THB", exponent: 2, pricedAt: day(-1), lines: { "0": { productName: "Bike", productType: "vehicle" } }, seasons: { s: { name: "High" } } },
  ).lines as unknown as Record<string, unknown>[];
  const list = 300 * (to - from);
  return {
    rental_id: "a", kind: "period", product_id: "bike", product_type: "vehicle",
    period_start: day(from).toISOString(), period_end: day(to).toISOString(),
    quantity: 1, included_quantity: 0, list_price: list, season_total: (list * season) / 10_000, amount: list + (list * season) / 10_000,
    tax_rate_bp: null, tax_profile_id: null, tax_profile_name: null, tax_inclusive: true, deposit: 0,
    snapshot: copy[0], ...more,
  };
}

describe("a rental as it was booked", () => {
  it("reads the bike's own share of a line booked for two bikes, its season with it", () => {
    const own = bookedLineOf([stored(0, 3, {}, 2, 2000)], 1)!;
    expect(own.parts.map((p) => [p.listPrice, p.seasons[0].amount, p.seasons[0].name])).toEqual([[b(900), b(180), "High"]]);
    const input = {
      taxInclusive: false, couponsEnabled: true, deposit: { shop: { mode: "none" as const } },
      lines: [{ id: "0", productId: "bike", pricing: null, quantity: 1, vehicle: true, taxRateBp: 700, span: { start: day(0), end: day(3), timeZone: "Asia/Bangkok" } }],
    };
    const lines = [{ id: "0" }];
    const q = quote(withBooked(input, usableBooked(lines, new Map([["0", own]]), false)));
    expect(q.ok && [q.totals.total, q.totals.vat]).toEqual([b(1080), b(0)]);
  });

  it("no full copy, days left out, days twice, or another quantity: no booked price, and still its own days", () => {
    expect(bookedLineOf([stored(0, 3, { snapshot: {} })], 1)).toBeNull();
    expect(bookedLineOf([stored(0, 3), stored(4, 5)], 1)).toBeNull();
    expect(bookedLineOf([stored(0, 3), stored(2, 5)], 1)).toBeNull();
    expect(bookedLineOf([stored(0, 3)], 2)).toBeNull();
    expect(bookedLineOf([], 1)).toBeNull();
    expect(daysOf([stored(0, 3, { snapshot: {} })])).toEqual({ start: day(0), end: day(3) });
  });

  it("a line taken back by a later call is out of force, the one written in its place is in", () => {
    const old = stored(0, 3);
    const now = stored(0, 3, { amount: 1050 });
    const back = stored(0, 3, { kind: "credit", amount: -900 });
    const charges = [{ id: "booking", lines: [old] }, { id: "difference", lines: [now, back] }];
    expect(linesInForce(charges, (id) => (id === "booking" ? 1 : 2), "a")).toEqual([now]);
  });

  it("a line booked with VAT in the price beside one priced today with VAT added falls back to today's list", () => {
    const own = bookedLineOf([stored(0, 3)], 1)!;
    expect(usableBooked([{ id: "0" }, { id: "1" }], new Map([["0", own]]), false).booked.size).toBe(0);
    expect(usableBooked([{ id: "0" }, { id: "1" }], new Map([["0", own]]), true).booked.size).toBe(1);
  });

  it("an extra whose parts are not cut where its vehicle's months are is priced by today's list", () => {
    const bike = bookedLineOf([stored(0, 30), stored(30, 60)], 1)!;
    const whole = bookedLineOf([stored(0, 60)], 1)!;
    const lines = [{ id: "0" }, { id: "1", extraOf: "0" }];
    expect([...usableBooked(lines, new Map([["0", bike], ["1", whole]]), true).booked.keys()]).toEqual(["0"]);
    expect([...usableBooked(lines, new Map([["0", bike], ["1", bike]]), true).booked.keys()]).toEqual(["0", "1"]);
  });

  it("a later month of a swapped rental names the bike it was swapped to", () => {
    const own = bookedLineOf([stored(0, 30), stored(30, 60, { product_id: "dear" })], 1)!;
    const lines = [30, 0].map((from) => ({ kind: "period", product_id: "bike", product_type: "vehicle", period_start: day(from).toISOString(), snapshot: { id: "0", product_id: "bike" } }));
    nameProducts(lines, new Map([["0", own]]));
    expect(lines.map((l) => [l.product_id, l.snapshot.product_id])).toEqual([["dear", "dear"], ["bike", "bike"]]);
  });

  it("a later month with no money that comes out the same is left as it is; one with money, or another price, is not", () => {
    const line = { ...stored(30, 60), tax_amount: 0 };
    const charge = { id: "p", kind: "period", total: 9000, allocated: 0, lines: [line] };
    const plan = (amount: string) => ({ kind: "period", total: "9000", lines: [{ rental: 0, kind: "period", product_id: "bike", period_start: line.period_start, period_end: day(60).toISOString(), amount, tax_rate_bp: null, tax_amount: "0" }] });
    const same = plan("9000");
    expect([...unchangedCharges([charge], [same], () => 0).stored]).toEqual(["p"]);
    expect(unchangedCharges([{ ...charge, allocated: 1 }], [same], () => 0).stored.size).toBe(0);
    expect(unchangedCharges([charge], [plan("8999")], () => 0).stored.size).toBe(0);
    expect(unchangedCharges([charge, { ...charge, id: "q" }], [same], () => 0).stored.size).toBe(1);
  });
});
