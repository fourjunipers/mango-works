/**
 * Check-out PR 2, after its check: where a pickup's refusal is shown, and
 * when staff are told that the ticked deposit is not recorded.
 */
import { describe, expect, it } from "vitest";
import { depositsTaken, pickupRefused } from "./pickup-refusal";

const press = { open: true, depositTicked: false, depositLost: false };

describe("pickupRefused()", () => {
  it("no answer: the dialog stays open, with or without a deposit", () => {
    expect(pickupRefused("no_answer", press)).toEqual({ stays: true, depositNotRecorded: false });
    expect(pickupRefused("no_answer", { ...press, depositTicked: true })).toEqual({
      stays: true,
      depositNotRecorded: true,
    });
  });

  it("the second press refused, the vehicle being out already: still said, still in the dialog", () => {
    for (const depositTicked of [true, false])
      expect(
        pickupRefused("nothing_to_pick_up", { ...press, depositTicked, depositLost: true }),
      ).toEqual({ stays: true, depositNotRecorded: true });
  });

  it("no answer without a deposit, then refused: closed as before, nothing said of a deposit", () => {
    expect(pickupRefused("nothing_to_pick_up", press)).toEqual({
      stays: false,
      depositNotRecorded: false,
    });
  });

  it("a plain refusal says nothing of the deposit, and closes the dialog as before", () => {
    expect(pickupRefused("blocked", { ...press, depositTicked: true })).toEqual({
      stays: false,
      depositNotRecorded: false,
    });
    expect(pickupRefused("try_again", { ...press, depositTicked: true })).toEqual({
      stays: true,
      depositNotRecorded: false,
    });
  });

  it("the dialog closed meanwhile: every refusal goes to the page, the deposit's line with it", () => {
    for (const reason of ["try_again", "lower_reading", "blocked", "no_answer"])
      expect(pickupRefused(reason, { ...press, open: false }).stays, reason).toBe(false);
    expect(pickupRefused("no_answer", { ...press, open: false, depositTicked: true })).toEqual({
      stays: false,
      depositNotRecorded: true,
    });
  });
});

describe("depositsTaken()", () => {
  const event = (type: "charged" | "held" | "refunded") => ({ type, at: "2026-12-23T03:00:00Z", amount: 3_000 });
  it("counts what was taken, as money or a hold, never what was given back", () => {
    expect(depositsTaken([])).toBe(0);
    expect(depositsTaken([{ events: [] }])).toBe(0);
    expect(depositsTaken([{ events: [event("charged"), event("refunded")] }])).toBe(1);
    expect(depositsTaken([{ events: [event("charged")] }, { events: [event("held")] }])).toBe(2);
  });
});
