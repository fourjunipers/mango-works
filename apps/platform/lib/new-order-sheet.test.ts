/** New order on the sheet (one-order-page.md, K1): its dates, its sum and why Reserve is grey. */
import { describe, expect, it } from "vitest";
import type { PricedDraft } from "./new-order-draft";
import { datesShown, movedDates, unsavedSum, whyGrey, type SheetLine } from "./new-order-sheet";
import { toPayNow, takeSumOf } from "./take-money";

const at = (day: number) => `2026-12-${day}T03:00:00.000Z`;
const line = (from: number, to: number): SheetLine => ({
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
  const own = (from: number, to: number): SheetLine => ({ ...line(from, to), ownDates: true });
  it("go to every line without dates of its own", () => {
    const moved = movedDates([line(20, 21), own(22, 24)], now);
    expect(moved.map((l) => l.returnAt)).toEqual([at(23), at(24)]);
  });
  it("a line given dates of its own keeps them, also after the order's were the same for a while", () => {
    const helmet = own(20, 23);
    const same = movedDates([helmet], now);
    expect(movedDates(same, { ...now, returnAt: at(24) })).toEqual([helmet]);
  });
  it("follow the clock while nobody touched them and there is no line", () => {
    const form = { touched: null, held: null, clock: was, lines: 0 };
    expect(datesShown(form)).toBe(was);
    expect(datesShown({ ...form, clock: now })).toBe(now);
    // The first line keeps the ones it was given; without it they follow again.
    expect(datesShown({ ...form, held: was, clock: now, lines: 1 })).toBe(was);
    expect(datesShown({ ...form, held: was, clock: now })).toBe(now);
    // Typed: theirs, whatever the clock says.
    expect(datesShown({ ...form, touched: was, held: now, clock: now, lines: 1 })).toBe(was);
  });
});

describe("the sum", () => {
  it("rental and deposit are to pay", () => {
    expect(unsavedSum(priced(), [line(20, 23)], new Date(at(20)))).toEqual({
      rental: { amount: 75_000, open: true, later: null }, later: null, toPay: 275_000,
    });
  });
  const early = (minutes: number) => new Date(Date.parse(at(20)) - minutes * 60_000);
  it("a booking for a later day: the rental waits for its pickup, the deposit is to pay now", () => {
    expect(unsavedSum(priced(), [line(20, 23)], early(61))).toEqual({
      rental: { amount: 75_000, open: false, later: { amount: 75_000, at: at(20), more: false } },
      later: null,
      toPay: 200_000,
    });
  });
  it("from an hour before the pickup it is now", () => {
    expect(unsavedSum(priced(), [line(20, 23)], early(60)).toPay).toBe(275_000);
  });
  it("the first bike's pickup counts, an extra's never", () => {
    const helmet = { ...line(18, 23), parent: 0 };
    expect(unsavedSum(priced(), [line(22, 23), helmet, line(20, 23)], early(61)).rental.later?.at).toBe(at(20));
  });
  it.each([0, 59, 61, 3000])("is the payment window's own number, %i minutes before the pickup", (minutes) => {
    const now = early(minutes);
    const saved = takeSumOf(
      {
        // As the saved order is read: due when it was made, waiting for its bike.
        payments: { balance: 75_000, credit: 0, paid: 0, dues: [{ at: now.toISOString(), open: 75_000, total: 75_000, pickupAt: at(20) }] },
        depositSum: { due: 200_000, inHand: 0, word: { key: "notTaken" } },
        rentals: [{ stage: "reserved", pickupAt: at(20) }],
      },
      now,
    );
    expect(unsavedSum(priced(), [line(20, 23)], now).toPay).toBe(toPayNow(saved));
  });
  it("later months are not to pay now: their sum and the next day", () => {
    const month = (day: number, n: number) =>
      ({ kind: "period", dueAt: at(day), total: 600_000, line: 0, month: n }) as const;
    const sum = unsavedSum(
      priced({
        total: 1_800_000,
        charges: [{ kind: "booking", dueAt: at(10), total: 600_000, line: null, month: null }, month(28, 3), month(20, 2)],
      }),
      [line(10, 30)],
      new Date(at(10)),
    );
    expect(sum).toEqual({
      rental: { amount: 600_000, open: true, later: null }, later: { amount: 1_200_000, at: at(20) }, toPay: 800_000,
    });
  });
  it("a long rental for a later day: nothing of it now, the first sum with its day", () => {
    const sum = unsavedSum(
      priced({
        total: 1_200_000,
        charges: [
          { kind: "booking", dueAt: at(20), total: 600_000, line: null, month: null },
          { kind: "period", dueAt: at(29), total: 600_000, line: 0, month: 2 },
        ],
      }),
      [line(20, 30)],
      new Date(at(10)),
    );
    expect(sum).toEqual({
      rental: { amount: 1_200_000, open: false, later: { amount: 600_000, at: at(20), more: true } }, later: null, toPay: 200_000,
    });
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
