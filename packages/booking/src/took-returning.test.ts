/**
 * Mark's rule (5 Dec 2026): the bigger discount wins at booking, and that
 * result is fixed for the life of the order. What the booking charge's
 * snapshot records is whether the booking took the returning-customer
 * discount, read from the booking's own decision.
 */
import { describe, expect, it } from "vitest";
import { decideDiscounts } from "@mango/core/discounts";
import { tookReturningDiscount } from "./coupons";

const decided = (returningCustomer: boolean) =>
  ({
    outcome: "decided",
    discounts: [],
    returningCustomer,
    coupon: null,
    coupons: {},
  }) as ReturnType<typeof decideDiscounts>;

describe("tookReturningDiscount()", () => {
  it("is the decision's own answer: in the discounts decided, or not", () => {
    expect(tookReturningDiscount(decided(true))).toBe(true);
    // Not returning, or a coupon that can't be combined with it took more.
    expect(tookReturningDiscount(decided(false))).toBe(false);
  });

  it("a refused code keeps what still applies", () => {
    for (const returningCustomer of [true, false])
      expect(
        tookReturningDiscount({
          outcome: "refused",
          reason: "unknown",
          discounts: [],
          returningCustomer,
        }),
      ).toBe(returningCustomer);
  });

  it("is false when a line can't be priced", () => {
    expect(
      tookReturningDiscount({
        outcome: "cant_price",
        unpriced: [{ lineId: "0", reason: "no_price" }],
      }),
    ).toBe(false);
  });
});
