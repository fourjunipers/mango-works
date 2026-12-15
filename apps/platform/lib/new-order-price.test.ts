import { describe, expect, it, vi } from "vitest";
import type { PricedDraft } from "./new-order-draft";
import {
  priceKey,
  saveWith,
  shownForSave,
  showsPriceAgain,
  type PriceShown,
} from "./new-order-price";

/**
 * New order's Save (Mark, 15 Dec 2026, issue 153, D5): Reserve, Hold and
 * Save as draft send the figures shown for THIS draft, and nothing when
 * there are none: while its price has not arrived, or when it was refused
 * or got no answer. Every refused price, no answer included, offers
 * "Price again" (Mark, 15 Dec 2026, issue 245 item 1), which prices the
 * same draft again and never saves; Save waits for that price and then
 * sends its figures.
 */
const priced = (total: number): PricedDraft => ({
  lines: [{ amount: total, listPrice: total, discount: 0 }],
  total,
  net: total,
  vat: [],
  taxInclusive: true,
  deposit: 0,
  charges: [{ kind: "booking", dueAt: "2026-12-05T03:00:00.000Z", total, line: null, month: null }],
  coupon: null,
  returning: 0,
});

const draft = { lines: [{ productId: "p", quantity: 1 }], couponCode: null };
const KEY = priceKey(draft, 0);

describe("New order's Save waits for the price of the draft as it stands", () => {
  it("the key is the draft and the round: another draft or another round is another key", () => {
    expect(priceKey(draft, 0)).toBe(priceKey({ ...draft }, 0));
    expect(priceKey({ ...draft, couponCode: "SAVE" }, 0)).not.toBe(KEY);
    expect(priceKey(draft, 1)).not.toBe(KEY);
  });

  it("no price yet, or the price of the draft before an edit: nothing to send, and Save sends nothing", async () => {
    const send = vi.fn();
    const before: PriceShown = { key: priceKey({ ...draft, couponCode: "OLD" }, 0), answer: { ok: true, priced: priced(60000) } };
    for (const state of [null, before]) {
      expect(shownForSave(state, KEY)).toBeNull();
      expect(await saveWith(state, KEY, send)).toBe(false);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("the price of this draft: Save sends exactly those figures", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const state: PriceShown = { key: KEY, answer: { ok: true, priced: priced(60000) } };
    expect(shownForSave(state, KEY)).toEqual(priced(60000));
    expect(await saveWith(state, KEY, send)).toBe(true);
    expect(send).toHaveBeenCalledExactlyOnceWith(priced(60000));
  });

  it("a refused price (coupon_refused, cant_be_priced, off_step): no figures, and Price again is offered (issue 245 item 1: after every refusal; it only prices again)", async () => {
    const send = vi.fn();
    for (const reason of ["coupon_refused", "cant_be_priced", "off_step"]) {
      const state: PriceShown = { key: KEY, answer: { ok: false, reason } };
      expect(shownForSave(state, KEY), reason).toBeNull();
      expect(showsPriceAgain(state, KEY), reason).toBe(true);
      expect(await saveWith(state, KEY, send), reason).toBe(false);
    }
    expect(send).not.toHaveBeenCalled();
  });

  it("issue 245 item 1: a price refused try_again (a pricing read that timed out) offers Price again; a price shown, or one for another draft or round, does not", async () => {
    const send = vi.fn();
    const busy: PriceShown = { key: KEY, answer: { ok: false, reason: "try_again" } };
    expect(shownForSave(busy, KEY)).toBeNull();
    expect(showsPriceAgain(busy, KEY)).toBe(true);
    expect(await saveWith(busy, KEY, send)).toBe(false);
    // Price again is the next round: the refusal held is the old round's.
    expect(showsPriceAgain(busy, priceKey(draft, 1))).toBe(false);
    expect(showsPriceAgain(busy, priceKey({ ...draft, couponCode: "SAVE" }, 0))).toBe(false);
    expect(showsPriceAgain({ key: KEY, answer: { ok: true, priced: priced(60000) } }, KEY)).toBe(false);
    expect(showsPriceAgain(null, KEY)).toBe(false);
    expect(send).not.toHaveBeenCalled();
  });

  it("no answer (no_answer, server_error): Save is off and Price again is offered; once it answers for the next round, Save sends that price's figures", async () => {
    for (const reason of ["no_answer", "server_error"]) {
      const send = vi.fn().mockResolvedValue(undefined);
      const lost: PriceShown = { key: KEY, answer: { ok: false, reason } };
      expect(shownForSave(lost, KEY), reason).toBeNull();
      expect(showsPriceAgain(lost, KEY), reason).toBe(true);
      expect(await saveWith(lost, KEY, send), reason).toBe(false);
      // "Price again": the same draft, the next round. Until it answers,
      // the answer held is the old round's: still nothing to send.
      const again = priceKey(draft, 1);
      expect(shownForSave(lost, again), reason).toBeNull();
      expect(showsPriceAgain(lost, again), reason).toBe(false);
      expect(await saveWith(lost, again, send), reason).toBe(false);
      expect(send, reason).not.toHaveBeenCalled();
      const answered: PriceShown = { key: again, answer: { ok: true, priced: priced(70000) } };
      expect(await saveWith(answered, again, send), reason).toBe(true);
      expect(send, reason).toHaveBeenCalledExactlyOnceWith(priced(70000));
    }
  });
});
