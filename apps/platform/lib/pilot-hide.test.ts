/**
 * The pilot switch (lib/pilot-hide.ts): NEXT_PUBLIC_PILOT_HIDE, a
 * comma-separated list of "coupons", "booking-rules" and "moto-mangos".
 * Unset or empty hides nothing.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));

import {
  isPilotHidden,
  parsePilotHide,
  pilotNotFound,
  withoutHiddenMore,
} from "./pilot-hide";

afterEach(() => vi.unstubAllEnvs());

describe("parsePilotHide", () => {
  it("unset, empty and blank hide nothing", () => {
    expect(parsePilotHide(undefined)).toEqual([]);
    expect(parsePilotHide("")).toEqual([]);
    expect(parsePilotHide("  , ,")).toEqual([]);
  });

  it("reads the three words in any order, trimmed and case-insensitive", () => {
    expect(parsePilotHide("coupons,booking-rules,moto-mangos")).toEqual([
      "coupons",
      "booking-rules",
      "moto-mangos",
    ]);
    expect(parsePilotHide(" Moto-Mangos , COUPONS ")).toEqual([
      "moto-mangos",
      "coupons",
    ]);
  });

  it("ignores unknown words and repeats", () => {
    expect(parsePilotHide("coupons,pricing,coupons,bookingRules,")).toEqual([
      "coupons",
    ]);
  });
});

describe("isPilotHidden", () => {
  it("reads NEXT_PUBLIC_PILOT_HIDE when no value is given", () => {
    vi.stubEnv("NEXT_PUBLIC_PILOT_HIDE", "coupons");
    expect(isPilotHidden("coupons")).toBe(true);
    expect(isPilotHidden("booking-rules")).toBe(false);
    expect(isPilotHidden("moto-mangos")).toBe(false);
  });

  it("hides nothing when the variable is unset or empty", () => {
    vi.stubEnv("NEXT_PUBLIC_PILOT_HIDE", "");
    expect(isPilotHidden("coupons")).toBe(false);
    vi.unstubAllEnvs();
    delete process.env.NEXT_PUBLIC_PILOT_HIDE;
    expect(isPilotHidden("moto-mangos")).toBe(false);
  });
});

describe("pilotNotFound", () => {
  it("answers not found only for a listed word", () => {
    vi.stubEnv("NEXT_PUBLIC_PILOT_HIDE", "booking-rules");
    expect(() => pilotNotFound("booking-rules")).toThrow("NEXT_NOT_FOUND");
    expect(() => pilotNotFound("coupons")).not.toThrow();
  });

  it("does nothing with the switch off", () => {
    vi.stubEnv("NEXT_PUBLIC_PILOT_HIDE", "");
    expect(() => pilotNotFound("booking-rules")).not.toThrow();
  });
});

describe("withoutHiddenMore", () => {
  const more = [
    { action: "take_payment" },
    { action: "add_products" },
    { action: "coupon" },
    { action: "unreserve" },
  ];

  it("drops the coupon action when coupons are hidden", () => {
    vi.stubEnv("NEXT_PUBLIC_PILOT_HIDE", "coupons");
    expect(withoutHiddenMore(more).map((m) => m.action)).toEqual([
      "take_payment",
      "add_products",
      "unreserve",
    ]);
  });

  it("keeps every action with the switch off or another word listed", () => {
    expect(withoutHiddenMore(more)).toEqual(more);
    vi.stubEnv("NEXT_PUBLIC_PILOT_HIDE", "moto-mangos,booking-rules");
    expect(withoutHiddenMore(more)).toEqual(more);
  });
});
