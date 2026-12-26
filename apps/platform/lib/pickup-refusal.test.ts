/** Where a pickup's refusal is shown (lib/pickup-refusal.ts). */
import { describe, expect, it } from "vitest";
import { earlyStart, pickupStays } from "./pickup-refusal";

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

describe("earlyStart()", () => {
  const early = { ok: false as const, reason: "before_pickup_time" };
  it("too early is a question, with the start and the rental to change", () => {
    expect(earlyStart({ ...early, starts_at: "2026-11-28T07:00:00Z", rental_id: "r1" })).toEqual({
      startsAt: "2026-11-28T07:00:00Z",
      rentalId: "r1",
    });
  });
  it("nothing else is asked about: a refusal stays a refusal", () => {
    // Before this migration the answer had no start to name.
    expect(earlyStart(early)).toBeNull();
    for (const reason of ["blocked", "busy_before_start", "try_again"])
      expect(earlyStart({ ok: false, reason, starts_at: "2026-11-28T07:00:00Z" }), reason).toBeNull();
  });
});
