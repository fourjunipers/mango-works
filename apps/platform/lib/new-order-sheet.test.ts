/** New order on the sheet (one-order-page.md, K1): its dates, its sum and why Reserve is grey. */
import { describe, expect, it } from "vitest";
import type { DraftLine, PricedDraft } from "./new-order-draft";
import { hasOwnDates, movedDates, unsavedSum, whyGrey } from "./new-order-sheet";

const at = (day: number) => `2026-12-${day}T03:00:00.000Z`;
const line = (from: number, to: number): DraftLine => ({
  productId: "p", pickupAt: at(from), returnAt: at(to), quantity: 1, unitId: null, parent: null,
});
const priced = (over: Partial<PricedDraft> = {}): PricedDraft => ({
  lines: [{ amount: 75_000, listPrice: 75_000, discount: 0 }],
  total: 75_000, net: 70_093, vat: [{ rateBp: 700, amount: 4_907 }], taxInclusive: true, deposit: 200_000,
  charges: [{ kind: "booking", dueAt: at(20), total: 75_000, line: null, month: null }],
  coupon: null, returning: 0, ...over,
});

describe("the order's dates", () => {
  const was = { pickupAt: at(20), returnAt: at(21) };
  const now = { pickupAt: at(20), returnAt: at(23) };
  it("go to every line that has them; a line with its own keeps them", () => {
    const moved = movedDates([line(20, 21), line(22, 24)], was, now);
    expect(moved.map((l) => l.returnAt)).toEqual([at(23), at(24)]);
  });
  it("a line's own dates are the ones that differ, by the moment and not by its spelling", () => {
    expect(hasOwnDates(line(20, 21), was)).toBe(false);
    expect(hasOwnDates({ ...line(20, 21), pickupAt: "2026-12-20T10:00:00+07:00" }, was)).toBe(false);
    expect(hasOwnDates(line(20, 22), was)).toBe(true);
  });
});

describe("the sum", () => {
  it("rental and deposit are to pay", () => {
    expect(unsavedSum(priced())).toEqual({ rental: 75_000, later: null, toPay: 275_000 });
  });
  it("later months are not to pay now: their sum and the next day", () => {
    const month = (day: number, n: number) =>
      ({ kind: "period", dueAt: at(day), total: 600_000, line: 0, month: n }) as const;
    const sum = unsavedSum(
      priced({
        total: 1_800_000,
        charges: [{ kind: "booking", dueAt: at(10), total: 600_000, line: null, month: null }, month(28, 3), month(20, 2)],
      }),
    );
    expect(sum).toEqual({ rental: 600_000, later: { amount: 1_200_000, at: at(20) }, toPay: 800_000 });
  });
});

describe("why Reserve is grey", () => {
  const form = { waitsFor: null, customer: true, reading: false } as const;
  it("nothing in the way: nothing is said", () => expect(whyGrey(form)).toBeNull());
  it("both are missing: one sentence for both", () => {
    expect(whyGrey({ ...form, waitsFor: "product", customer: false })).toBe("customerAndProduct");
    expect(whyGrey({ ...form, waitsFor: "product" })).toBe("product");
    expect(whyGrey({ ...form, waitsFor: "customer", customer: false })).toBe("customer");
  });
  it("too few free; the price on its way, or refused", () => {
    expect(whyGrey({ ...form, waitsFor: "free" })).toBe("free");
    expect(whyGrey({ ...form, waitsFor: "price", reading: true })).toBe("reading");
    expect(whyGrey({ ...form, waitsFor: "price" })).toBe("price");
  });
});
