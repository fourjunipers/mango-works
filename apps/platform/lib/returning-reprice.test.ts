/**
 * Stage 12: a re-price keeps the returning-customer discount only when the
 * order's stored booking or month charges took it (lib/order-changes.ts,
 * hadReturningDiscount(); the database side in tests/db/order-changes).
 */
import { describe, expect, it } from "vitest";
import { hadReturningDiscount } from "./order-changes";

const charge = (kind: string, discounts: unknown[] | null) => ({
  kind,
  snapshot: discounts === null ? null : { version: 1, discounts },
});
const taken = (source: string, total: string) => ({
  discount_id: source === "returning_customer" ? "returning_customer" : "x",
  source,
  total,
});

describe("hadReturningDiscount()", () => {
  it("true when a booking or month charge took it", () => {
    expect(hadReturningDiscount([charge("booking", [taken("returning_customer", "6000")])])).toBe(true);
    expect(
      hadReturningDiscount([
        charge("booking", []),
        charge("period", [taken("returning_customer", "100")]),
      ]),
    ).toBe(true);
  });

  it("false when it took nothing, when only another discount did, or on another kind of charge", () => {
    expect(hadReturningDiscount([charge("booking", [taken("returning_customer", "0")])])).toBe(false);
    expect(hadReturningDiscount([charge("booking", [taken("coupon", "500")])])).toBe(false);
    expect(hadReturningDiscount([charge("difference", [taken("returning_customer", "500")])])).toBe(false);
    expect(hadReturningDiscount([charge("booking", null), charge("booking", [])])).toBe(false);
    expect(hadReturningDiscount([])).toBe(false);
  });
});
