/**
 * The re-check of PR 106 (3 Dec 2026): a database error is said in words
 * by its code, never by a message alone, and the swap refusal the deposit
 * follow-up adds (price_change_not_allowed) has its words already.
 */
import { describe, expect, it, vi } from "vitest";
import { refusalOfError } from "./order-calls";
import { isKnownRefusal, refusalWords } from "./order-refusals";
import en from "../messages/en.json";
import th from "../messages/th.json";

const fmt = { time: (iso: string) => iso, money: (m: number) => String(m) };

describe("refusalOfError(): by the error's code, then its reason", () => {
  it("a reason a function raised (P0001 or 22023) is that reason", () => {
    expect(refusalOfError({ code: "P0001", message: "customer_not_found" })).toEqual({
      ok: false,
      reason: "customer_not_found",
    });
    expect(refusalOfError({ code: "22023", message: "invalid_charge" })).toEqual({
      ok: false,
      reason: "invalid_charge",
    });
  });

  it("any other code is server_error, whatever its message says", () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const error of [
      { code: "XX000", message: "invalid_charge" },
      { code: "42501", message: "not_allowed" },
      { message: "invalid_request" },
      { code: "P0001", message: "something the screens don't know" },
    ])
      expect(refusalOfError(error), JSON.stringify(error)).toEqual({
        ok: false,
        reason: "server_error",
      });
    logged.mockRestore();
  });

  it("case 5's refusal is read by its own code (RSV05), whatever the message says", () => {
    for (const message of ["coupon_not_combinable_with_returning", "anything else"])
      expect(refusalOfError({ code: "RSV05", message })).toEqual({
        ok: false,
        reason: "coupon_not_combinable_with_returning",
      });
  });

  it("a lock not had in time is try_again", () => {
    for (const code of ["55P03", "57014", "40P01"])
      expect(refusalOfError({ code, message: "x" })).toEqual({ ok: false, reason: "try_again" });
  });
});

describe("price_change_not_allowed (swap_rental_unit, the deposit follow-up)", () => {
  it("is known and said in English and Thai", () => {
    expect(isKnownRefusal("price_change_not_allowed")).toBe(true);
    expect(refusalWords({ ok: false, reason: "price_change_not_allowed" }, fmt)).toEqual({
      key: "price_change_not_allowed",
      values: {},
    });
    expect(en.OrderActions.refusal.price_change_not_allowed).toMatch(/permission to change prices/);
    expect(th.OrderActions.refusal.price_change_not_allowed).toMatch(/สิทธิ์เปลี่ยนราคา/);
  });
});
