/** One order, one key: New order's Reserve, Hold and Save as draft, on the form and on the sheet. */
import { describe, expect, it } from "vitest";
import type { NewOrderDraft } from "./new-order-draft";
import { afterAnswer, keyFor, opensPayment, type SentOrder } from "./new-order-key";

const draft = (over: Partial<NewOrderDraft> = {}): NewOrderDraft => ({
  channel: "walk_in", locationId: "old", customerId: "anna", notes: null, couponCode: null,
  lines: [{ productId: "click", pickupAt: "2026-12-26T03:15:00.000Z", returnAt: "2026-12-29T03:15:00.000Z", quantity: 1, unitId: null, parent: null }],
  ...over,
});
let n = 0;
const newKey = () => `key-${++n}`;
/** Pressed, and no answer came back. */
const lost = (): SentOrder => afterAnswer(keyFor(null, draft(), "reserve", newKey), "no_answer");

describe("after no answer came back", () => {
  it.each(["reserve", "hold", "draft"] as const)("%s has the same key: the first order answers, if it was made", (how) => {
    const first = lost();
    expect(keyFor(first, draft(), how, newKey).key).toBe(first.key);
  });
  it("a note or a coupon doesn't change it", () => {
    const first = lost();
    expect(keyFor(first, draft({ notes: "Hotel Sea View" }), "hold", newKey).key).toBe(first.key);
    expect(keyFor(first, draft({ couponCode: "WELCOME" }), "reserve", newKey).key).toBe(first.key);
  });
  it("a line, the customer, a date or the place does", () => {
    const first = lost();
    const [line] = draft().lines;
    for (const other of [
      draft({ lines: [line, line] }),
      draft({ lines: [{ ...line, quantity: 2 }] }),
      draft({ lines: [{ ...line, returnAt: "2026-12-30T03:15:00.000Z" }] }),
      draft({ customerId: "bob" }),
      draft({ locationId: "airport" }),
    ])
      expect(keyFor(first, other, "reserve", newKey).key).not.toBe(first.key);
  });
  it("it stays through every later press, whatever that one was answered", () => {
    const first = lost();
    const refused = afterAnswer(keyFor(first, draft({ notes: "x" }), "hold", newKey), "total_changed");
    expect(keyFor(refused, draft(), "draft", newKey).key).toBe(first.key);
  });
  it("an error on the way back leaves it open too", () => {
    const first = afterAnswer(keyFor(null, draft(), "reserve", newKey), "server_error");
    expect(keyFor(first, draft(), "hold", newKey).key).toBe(first.key);
  });
});

describe("with an answer", () => {
  it("the same press again has the same key; another button or a note is a new order", () => {
    const refused = afterAnswer(keyFor(null, draft(), "reserve", newKey), "unavailable");
    expect(keyFor(refused, draft(), "reserve", newKey).key).toBe(refused.key);
    expect(keyFor(refused, draft(), "hold", newKey).key).not.toBe(refused.key);
    expect(keyFor(refused, draft({ notes: "x" }), "reserve", newKey).key).not.toBe(refused.key);
  });
});

describe("the payment window after Reserve", () => {
  it("opens for an order reserved now or before, not for the hold or the draft that was found", () => {
    expect(opensPayment("reserve", undefined)).toBe(true);
    expect(opensPayment("reserve", "booked")).toBe(true);
    expect(opensPayment("reserve", "new")).toBe(false);
    expect(opensPayment("reserve", "draft")).toBe(false);
    expect(opensPayment("hold", undefined)).toBe(false);
  });
});
