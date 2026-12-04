import { describe, expect, it } from "vitest";
import { swapChoicesFor } from "./order-change-rules";

const all = ["remainder", "prorated", "no_charge", "manual"] as const;

describe("swapChoicesFor (review of PR 109)", () => {
  it("leaves 'manual' out for a member who may not change a price", () => {
    expect(swapChoicesFor(all, "remainder", { change_price: false })).toEqual({
      options: ["remainder", "prorated", "no_charge"],
      option: "remainder",
    });
  });
  it("keeps every option the shop allows for a member who may", () => {
    expect(swapChoicesFor(all, "manual", { change_price: true })).toEqual({
      options: [...all],
      option: "manual",
    });
  });
  it("a default of 'manual' moves to the first option left", () => {
    expect(
      swapChoicesFor(["manual", "prorated"], "manual", { change_price: false }),
    ).toEqual({ options: ["prorated"], option: "prorated" });
  });
  it("a shop that allows only 'manual' offers such a member nothing new", () => {
    expect(
      swapChoicesFor(["manual"], "manual", { change_price: false }),
    ).toEqual({ options: [], option: "manual" });
  });
});
