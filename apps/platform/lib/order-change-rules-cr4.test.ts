/**
 * Charge rules CR4: the Return, Edit return time and Change late charge
 * dialogs keep Confirm disabled while the "with VAT" line is being priced
 * (Fable's N9): staff must see what the typed amount comes to with VAT
 * before they can save it.
 */
import { describe, expect, it } from "vitest";
import { offersPlainPriceAgain, offersTaxPriceAgain, waitsForTax } from "./order-change-rules";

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

describe("a with-VAT line that got no answer offers Price again (issue 270 item 2)", () => {
  const waiting = { taxAdded: true, typed: 20000, priced: false } as const;
  it("offers it while Confirm waits and the line's answer was lost, or said nothing", () => {
    for (const reason of ["no_answer", "server_error", "try_again"])
      expect(offersTaxPriceAgain({ ...waiting, refusal: reason })).toBe(true);
  });
  it("not while the line is still being priced (no answer yet, nothing refused)", () => {
    expect(offersTaxPriceAgain({ ...waiting, refusal: null })).toBe(false);
  });
  it("not for a refusal about the amount typed: staff change the amount", () => {
    expect(offersTaxPriceAgain({ ...waiting, refusal: "price_too_high" })).toBe(false);
  });
  it("not once Confirm has nothing to wait for", () => {
    expect(offersTaxPriceAgain({ ...waiting, priced: true, refusal: "no_answer" })).toBe(false);
    expect(offersTaxPriceAgain({ ...waiting, taxAdded: false, refusal: "no_answer" })).toBe(false);
    expect(offersTaxPriceAgain({ ...waiting, typed: null, refusal: "no_answer" })).toBe(false);
  });
});

describe("a plain preview that got no answer offers Price again (issue 270)", () => {
  it("offers it for an answer that was lost, or said nothing", () => {
    for (const reason of ["no_answer", "server_error", "try_again"])
      expect(offersPlainPriceAgain(reason)).toBe(true);
  });
  it("not while the preview is still being priced (nothing refused yet)", () => {
    expect(offersPlainPriceAgain(null)).toBe(false);
  });
  it("not for a refusal that says something: Confirm's own Price again, or staff's change", () => {
    for (const reason of ["stale_price", "total_changed", "price_too_high", "status_changed"])
      expect(offersPlainPriceAgain(reason)).toBe(false);
  });
});
