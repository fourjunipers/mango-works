/**
 * Stage 12, Mark's rule (5 Dec 2026): a re-price and an addition give the
 * returning-customer discount only when the booking took it, as the booking
 * charge's snapshot records it (tookReturningDiscountAtBooking(); the
 * database side, cases 1 to 4, in tests/db/order-changes).
 */
import { describe, expect, it } from "vitest";
import { couponChangeRefusal, tookReturningDiscountAtBooking } from "./order-changes";

const line = (version: number) => ({ version, id: "0" });
/** A version 2 snapshot: whether the booking took the discount. */
const v2 = (took: boolean) => ({
  version: 2,
  returning_discount_at_booking: took,
  lines: [line(2)],
  discounts: [],
});
/** A version 1 snapshot, with the discount entries it was stored with. */
const v1 = (...sources: string[]) => ({
  version: 1,
  lines: [line(1)],
  discounts: sources.map((source) => ({ source, total: "0" })),
});
const charge = (kind: string, snapshot: unknown) => ({ kind, snapshot });

describe("tookReturningDiscountAtBooking()", () => {
  it("reads the flag a version 2 booking or month charge was written with", () => {
    expect(tookReturningDiscountAtBooking([charge("booking", v2(true))])).toBe(true);
    expect(tookReturningDiscountAtBooking([charge("booking", v2(false))])).toBe(false);
    expect(
      tookReturningDiscountAtBooking([charge("booking", v2(false)), charge("period", v2(true))]),
    ).toBe(true);
  });

  it("a version 1 snapshot: true when it holds a returning-customer discount entry, false otherwise", () => {
    expect(tookReturningDiscountAtBooking([charge("booking", v1("returning_customer"))])).toBe(true);
    expect(tookReturningDiscountAtBooking([charge("booking", v1("staff", "returning_customer"))])).toBe(
      true,
    );
    expect(tookReturningDiscountAtBooking([charge("booking", v1("coupon"))])).toBe(false);
    expect(tookReturningDiscountAtBooking([charge("booking", v1())])).toBe(false);
  });

  it("the booking, its months and its additions count (an addition carries the flag: re-check finding 2)", () => {
    expect(tookReturningDiscountAtBooking([charge("addition", v2(true))])).toBe(true);
    expect(tookReturningDiscountAtBooking([charge("addition", v2(false))])).toBe(false);
    for (const kind of ["difference", "late_return", "extension"])
      expect(tookReturningDiscountAtBooking([charge(kind, v2(true))]), kind).toBe(false);
  });

  it("a charge with no quote snapshot says nothing", () => {
    expect(
      tookReturningDiscountAtBooking([
        charge("booking", null),
        charge("booking", { version: 2, non_taxable: "500" }),
        charge("booking", "text"),
      ]),
    ).toBe(false);
    expect(tookReturningDiscountAtBooking([])).toBe(false);
  });
});

describe("couponChangeRefusal() (re-check of PR 116, finding 3)", () => {
  const held = { couponGiven: true, draft: false, returning: true };

  it("a coupon its own rules refuse (switched off, expired) no longer applies, before case 5's check", () => {
    expect(couponChangeRefusal({ ...held, refused: true, combinable: false })).toBe("coupon_not_valid");
  });

  it("a good coupon that can't be combined, on a booking that took the returning discount: case 5", () => {
    expect(couponChangeRefusal({ ...held, refused: false, combinable: false })).toBe(
      "coupon_not_combinable_with_returning",
    );
  });

  it("no refusal: a coupon that combines, a booking that took no returning discount, a draft, a removal", () => {
    expect(couponChangeRefusal({ ...held, refused: false, combinable: true })).toBeNull();
    expect(couponChangeRefusal({ ...held, returning: false, refused: false, combinable: false })).toBeNull();
    expect(couponChangeRefusal({ ...held, draft: true, refused: false, combinable: false })).toBeNull();
    expect(couponChangeRefusal({ ...held, couponGiven: false, refused: false, combinable: null })).toBeNull();
  });

  it("a draft or a booking without the returning discount: its own rules still refuse it", () => {
    expect(couponChangeRefusal({ ...held, draft: true, refused: true, combinable: false })).toBe("coupon_not_valid");
    expect(couponChangeRefusal({ ...held, returning: false, refused: true, combinable: null })).toBe(
      "coupon_not_valid",
    );
  });
});
