import { describe, expect, it } from "vitest";
import { amountShown } from "./use-suggested-amount";

describe("an amount field that starts with a sum", () => {
  it("follows the sum until somebody types", () => {
    expect(amountShown(null, 100_000, "THB")).toBe("1000.00");
    expect(amountShown(null, 60_000, "THB")).toBe("600.00");
    expect(amountShown(null, 600, "JPY")).toBe("600");
    expect(amountShown(null, 0, "THB")).toBe("");
  });
  it("never changes what was typed, an emptied field included", () => {
    expect(amountShown("250", 60_000, "THB")).toBe("250");
    expect(amountShown("", 60_000, "THB")).toBe("");
  });
});
