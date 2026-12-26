import { describe, expect, it } from "vitest";
import { mailLine, mayPress } from "./order-mail";

const offer = (state: string, more = {}) =>
  ({ key: "paper:1", kind: "paper", refused: null, state, last: 7, at: "2035-03-25T10:00:00Z", ...more }) as never;

describe("where an email stands, and whether Send may be pressed", () => {
  it("nothing to press while one waits", () => {
    expect(mayPress(offer("waiting"))).toBe(false);
    for (const state of ["offer", "sent", "returned", "unclear", "not_sent", "no_email"])
      expect(mayPress(offer(state)), state).toBe(true);
  });
  it("one made for another customer, or still to check, can't be pressed", () => {
    expect(mayPress(offer("offer", { refused: "other_customer" }))).toBe(false);
    expect(mayPress(offer("offer", { refused: "to_check" }))).toBe(false);
  });
  it("asks first after one that went, came back or may have gone", () => {
    expect(["offer", "not_sent", "sent", "returned", "unclear"].map((s) => mailLine(offer(s)).again)).toEqual([
      false, false, true, true, true,
    ]);
  });
});
