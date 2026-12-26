/** Where a pickup's refusal is shown (lib/pickup-refusal.ts). */
import { describe, expect, it } from "vitest";
import { earlyStart, overRentals, pickupStays, withoutTheirs } from "./pickup-refusal";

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

describe("overRentals(): the booked time is over", () => {
  it("every rental it is about, for a tick beside each", () => {
    expect(overRentals({ ok: false, reason: "rental_over", rental_id: "r1", rental_ids: ["r1", "r2"] })).toEqual(["r1", "r2"]);
  });
  it("null for anything else, or with no rental named", () => {
    expect(overRentals({ ok: false, reason: "blocked", rental_ids: ["r1"] })).toBeNull();
    for (const rental_ids of [undefined, [], "r1"])
      expect(overRentals({ ok: false, reason: "rental_over", rental_ids })).toBeNull();
  });
});

describe("withoutTheirs()", () => {
  const sent = [{ rentalId: "r1" }, { rentalId: "r2" }];
  it("leaves out the fields of a vehicle the customer already had; none left is null", () => {
    expect(withoutTheirs(sent, ["r1"])).toEqual([{ rentalId: "r2" }]);
    expect(withoutTheirs(sent, [])).toEqual(sent);
    expect(withoutTheirs(sent, ["r1", "r2"])).toBeNull();
    expect(withoutTheirs(null, ["r1"])).toBeNull();
  });
});
