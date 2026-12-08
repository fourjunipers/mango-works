/**
 * Charge rules CR4: the Return, Edit return time and Change late charge
 * dialogs keep Confirm disabled while the "with VAT" line is being priced
 * (Fable's N9): staff must see what the typed amount comes to with VAT
 * before they can save it.
 */
import { describe, expect, it } from "vitest";
import { waitsForTax } from "./order-change-rules";

describe("Confirm waits for the with-VAT line (N9)", () => {
  it("waits while an amount typed before VAT is not priced yet", () => {
    expect(waitsForTax({ taxAdded: true, typed: 20000, priced: false })).toBe(true);
  });
  it("goes once it is priced", () => {
    expect(waitsForTax({ taxAdded: true, typed: 20000, priced: true })).toBe(false);
  });
  it("never waits where VAT is in the price, or nothing is typed", () => {
    expect(waitsForTax({ taxAdded: false, typed: 20000, priced: false })).toBe(false);
    expect(waitsForTax({ taxAdded: undefined, typed: 20000, priced: false })).toBe(false);
    expect(waitsForTax({ taxAdded: true, typed: null, priced: false })).toBe(false);
  });
});
