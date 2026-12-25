/** How the signed page writes amounts, dates and lines: in the terms' language and the shop's time zone. */
import { describe, expect, it } from "vitest";
import { offerFixture, SHOP_NOW } from "./fixtures";
import type { OfferLine } from "./offer";
import { amount, day, inDateOrder, lineName, moment, vehicles } from "./show";

describe("the signed page's figures", () => {
  it("the shop's day, not the device's: 17:30 UTC is tomorrow in Bangkok", () => {
    expect(day(SHOP_NOW, "Asia/Bangkok", "en")).toBe("25 December 2026");
    expect(day(SHOP_NOW, "America/New_York", "en")).toBe("24 December 2026");
    expect(day(SHOP_NOW, "Asia/Bangkok", "th")).toBe("25 ธันวาคม 2569");
    expect(moment(SHOP_NOW, "Asia/Bangkok", "en")).toBe("25 December 2026, 00:30");
  });
  it("amounts with the decimals the order names", () => {
    expect(amount(123456, { currency: "THB", decimals: 2 }, "en")).toMatch(/1,234\.56/);
    expect(amount(1200000, { currency: "VND", decimals: 0 }, "en")).toMatch(/1,200,000$/);
    expect(amount(-90000, { currency: "THB", decimals: 2 }, "th")).toMatch(/-.*900\.00/);
  });
  it("a line's kind in our words, only where the order has no name for it", () => {
    const line = (change: Partial<OfferLine>) => ({ ...offerFixture().order.lines[0]!, ...change });
    expect(lineName(line({}), "en")).toBe("Honda Click");
    expect(lineName(line({ quantity: 2, name: "Helmet" }), "en")).toBe("2 × Helmet");
    expect(lineName(line({ kind: "credit" }), "en")).toBe("Credit, Honda Click");
    expect(lineName(line({ kind: "credit", name: null }), "th")).toBe("เครดิต");
    for (const kind of ["fee", "manual", "extra"]) expect(lineName(line({ kind, name: null }), "en")).toBe("Extra charge");
    expect(lineName(line({ kind: "marketplace_fee", name: null }), "en")).toBe("Booking fee");
  });
  it("a long rental's months by their date, each bike's in its own place; the rest stays, and the offer is untouched", () => {
    const line = offerFixture().order.lines[0]!;
    const month = (rental_id: string, from: string) => ({ ...line, kind: "period", rental_id, from });
    const fee = { ...line, kind: "fee", rental_id: null, name: null, from: null, to: null };
    const [a1, a2, a3] = ["2026-12-25", "2027-01-25", "2027-02-25"].map((day) => month("a", `${day}T03:00:00.000Z`));
    const b1 = month("b", "2026-12-01T03:00:00.000Z");
    const lines = [a3!, a1!, fee, b1, a2!];
    expect(inDateOrder(lines)).toEqual([a1, a2, fee, b1, a3]);
    expect(lines[0]).toBe(a3);
  });
  it("a helmet is no vehicle; two of one bike are two", () => {
    const { order } = offerFixture();
    expect(vehicles(order)).toBe(1);
    expect(vehicles({ ...order, bikes: [{ ...order.bikes[0]!, units: [{ plate: "1" }, { plate: "2" }] }] })).toBe(2);
    expect(vehicles({ ...order, bikes: [...order.bikes, { ...order.bikes[0]!, units: [] }] })).toBe(2);
  });
});
