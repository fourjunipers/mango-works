/**
 * Stripe's words into ours. The lists on the left are all that Stripe's
 * pages name (read 25 December 2026); a word that isn't here is no answer.
 */
import { describe, expect, it } from "vitest";
import { disputeState, holdEnd, pageWord, refundState } from "./states";

const PAGES = ["open", "complete", "expired"];
/** docs.stripe.com/api/payment_intents/object#payment_intent_object-status */
const INTENTS = [
  null,
  "requires_payment_method",
  "requires_confirmation",
  "requires_action",
  "processing",
  "requires_capture",
  "canceled",
  "succeeded",
];

it("every pair of a page's and a payment's state", () => {
  const table = Object.fromEntries(
    PAGES.map((page) => [
      page,
      INTENTS.map((intent) => {
        try {
          return pageWord(page, intent);
        } catch {
          return "no answer";
        }
      }),
    ]),
  );
  const waiting = "awaiting_customer";
  expect(table).toEqual({
    open: [
      ...[waiting, waiting, waiting, waiting],
      "processing",
      "held",
      "no answer",
      "money",
    ],
    complete: [
      "no answer",
      "failed",
      "no answer",
      "no answer",
      "processing",
      "held",
      "canceled",
      "money",
    ],
    expired: [
      ...["closed", "closed", "closed", "closed"],
      "processing",
      "held",
      "closed",
      "money",
    ],
  });
});

it.each([
  ["pending", "pending"],
  ["requires_action", "needs_customer"],
  ["succeeded", "done"],
  ["failed", "failed"],
  ["canceled", "canceled"],
])("a refund that is %s: %s", (theirs, ours) => {
  expect(refundState(theirs)).toBe(ours);
});

it.each([
  ["warning_needs_response", "warning", true],
  ["warning_under_review", "warning", false],
  ["warning_closed", "won", false],
  ["needs_response", "open", true],
  ["under_review", "open", false],
  ["appeal_needs_response", "open", true],
  ["appeal_under_review", "open", false],
  ["prevented", "won", false],
  ["won", "won", false],
  ["lost", "lost", false],
])("a dispute that is %s: %s, to answer: %s", (theirs, state, toAnswer) => {
  expect(disputeState(theirs)).toEqual({ state, toAnswer });
});

it.each([
  ["requested_by_customer", "released"],
  ["abandoned", "released"],
  ["duplicate", "released"],
  ["fraudulent", "released"],
  // Stripe's own cancels always carry a reason; a person's need not.
  [null, "released"],
  ["expired", "ran_out"],
  ["automatic", "ran_out"],
])("a hold ended for %s: %s", (theirs, ours) => {
  expect(holdEnd(theirs)).toBe(ours);
});

describe("a word nobody told us of is no answer, never a guess", () => {
  it.each(["brand_new", "", null, undefined, "toString", "constructor"])(
    "%s",
    (word) => {
      expect(() => pageWord(word as string, null)).toThrow(TypeError);
      expect(() => pageWord("open", word || "brand_new")).toThrow(TypeError);
      expect(() => refundState(word as string)).toThrow(TypeError);
      expect(() => disputeState(word as string)).toThrow(TypeError);
      if (word) expect(() => holdEnd(word)).toThrow(TypeError);
    },
  );
  it("a hold ended for a reason of an invoice's", () => {
    expect(() => holdEnd("failed_invoice")).toThrow(TypeError);
    expect(() => holdEnd("void_invoice")).toThrow(TypeError);
  });
});
