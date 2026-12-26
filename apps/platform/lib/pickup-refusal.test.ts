/** Where a pickup's refusal is shown (lib/pickup-refusal.ts). */
import { describe, expect, it } from "vitest";
import { pickupStays } from "./pickup-refusal";

describe("pickupStays()", () => {
  it("in its dialog, with what was typed, when the next press can go through", () => {
    for (const reason of ["no_answer", "try_again", "lower_reading", "check_missing"])
      expect(pickupStays(reason, true), reason).toBe(true);
  });
  it("on the page when the vehicle can't go out, or is out already", () => {
    for (const reason of ["blocked", "nothing_to_pick_up"])
      expect(pickupStays(reason, true), reason).toBe(false);
  });
  it("on the page once the dialog was closed", () => {
    for (const reason of ["no_answer", "try_again", "lower_reading", "blocked"])
      expect(pickupStays(reason, false), reason).toBe(false);
  });
});
