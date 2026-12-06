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
    for (const kind of ["late_return", "extension", "swap"])
      expect(tookReturningDiscountAtBooking([charge(kind, v2(true))]), kind).toBe(false);
  });

  // Issue 122: a re-price of a draft holding a payment keeps the paid
  // charge (its old snapshot and flag) and writes a difference beside it.
  // repriceBooking() puts its decision on the difference itself
  // (`returning_discount_at_booking` at the top of the difference's
  // snapshot), and the newest open difference that says so decides.

  /** A difference charge as repriceBooking() writes it, with its flag. */
  const repriced = (took: boolean, created_at: string, quote: unknown = v2(took)) => ({
    kind: "difference",
    created_at,
    snapshot: {
      non_taxable: "0",
      totals: { total: "-4000", vat: "0" },
      difference_of: ["c1"],
      quote,
      returning_discount_at_booking: took,
    },
  });
  /** A difference written by another edit (a swap's later month, a late charge): no flag of its own. */
  const other = (quote: unknown, created_at: string) => ({
    kind: "difference",
    created_at,
    snapshot: { non_taxable: "0", totals: { total: "1000", vat: "0" }, difference_of: ["c1"], quote },
  });
  const at = (minute: number) => `2026-12-05T10:${String(minute).padStart(2, "0")}:00+00:00`;
  const paid = (took: boolean) => ({ ...charge("booking", v2(took)), created_at: at(0) });

  it("issue 122, flag stuck true: a paid booking took it, a draft re-price gave a coupon instead: false", () => {
    expect(tookReturningDiscountAtBooking([paid(true), repriced(false, at(5))])).toBe(false);
  });

  it("issue 122, flag stuck false: a paid booking took none, a draft re-price gave the returning discount: true", () => {
    expect(tookReturningDiscountAtBooking([paid(false), repriced(true, at(5))])).toBe(true);
  });

  it("the newest re-price's difference decides, whatever order the charges come in", () => {
    expect(
      tookReturningDiscountAtBooking([paid(false), repriced(true, at(5)), repriced(false, at(9))]),
    ).toBe(false);
    expect(
      tookReturningDiscountAtBooking([repriced(true, at(9)), paid(false), repriced(false, at(5))]),
    ).toBe(true);
  });

  it("a difference with no flag of its own (a swap's month, a late charge) says nothing, even when its quote has one", () => {
    expect(tookReturningDiscountAtBooking([paid(true), other(v2(false), at(5))])).toBe(true);
    expect(tookReturningDiscountAtBooking([paid(false), other(v2(true), at(5))])).toBe(false);
    expect(tookReturningDiscountAtBooking([paid(true), other(null, at(5))])).toBe(true);
    // ...and doesn't hide an older re-price's difference.
    expect(
      tookReturningDiscountAtBooking([paid(true), repriced(false, at(5)), other(v2(true), at(9))]),
    ).toBe(false);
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
