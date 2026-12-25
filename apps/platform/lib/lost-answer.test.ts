/** Money sent from the order page, until a sure answer comes (lib/lost-answer.ts). */
import { describe, expect, it } from "vitest";
import {
  isLost,
  refusedWith,
  sending,
  settled,
  shownIn,
  stillInDoubt,
  type Unanswered,
} from "./lost-answer";

type Sent = { kind: "refund" | "refund" | "deposit_settle"; money: { idempotencyKey: string; amount: number } };
type Dialog = { kind: Sent["kind"] };
const pay = (key: string, amount = 100_000, kind: Sent["kind"] = "refund"): Sent => ({
  kind,
  money: { idempotencyKey: key, amount },
});
const none: Unanswered<Sent, Dialog>[] = [];

/** The ledger's own rule: a known key is answered ok with nothing written, whatever the amount. */
function ledger() {
  const rows = new Map<string, number>();
  return {
    rows,
    record: ({ money }: Sent) => {
      if (!rows.has(money.idempotencyKey)) rows.set(money.idempotencyKey, money.amount);
      return { ok: true };
    },
  };
}

describe("money whose answer is lost", () => {
  it("the next press sends the very same request, and the books have it once", () => {
    const books = ledger();
    const dialog: Dialog = { kind: "refund" };
    let all = sending(none, pay("k1"), dialog);
    books.record(all[0].sent); // stored; the answer never comes
    all = refusedWith(all, "k1", "no_answer");
    const again = shownIn(all, dialog)!;
    expect(again.lost).toBe(true);
    expect(again.sent).toBe(all[0].sent);
    all = sending(all, again.sent, dialog);
    expect(all).toHaveLength(1);
    books.record(again.sent);
    expect([...books.rows]).toEqual([["k1", 100_000]]);
    expect(settled(all, "k1")).toEqual([]);
  });

  it("closed and opened again: the lost one first, marked as opened again, also while it is still on its way", () => {
    const first: Dialog = { kind: "refund" };
    const second: Dialog = { kind: "refund" };
    const all = sending(none, pay("k1"), first);
    expect(shownIn(all, first)).toMatchObject({ lost: false, reopened: false });
    expect(shownIn(all, second)).toMatchObject({ lost: false, reopened: true });
    const lost = refusedWith(all, "k1", "no_answer");
    expect(shownIn(lost, first)).toMatchObject({ lost: true, reopened: false });
    expect(shownIn(lost, second)).toMatchObject({ lost: true, reopened: true });
    // Sent again from the second, lost again: still "opened again".
    const twice = refusedWith(sending(lost, pay("k1"), second), "k1", "no_answer");
    expect(shownIn(twice, second)).toMatchObject({ lost: true, reopened: true });
  });

  it("another kind of dialog, and an order with nothing lost, start as they always did", () => {
    const all = refusedWith(sending(none, pay("k1"), { kind: "refund" }), "k1", "no_answer");
    expect(shownIn(all, { kind: "deposit_settle" })).toBeNull();
    expect(shownIn(all, null)).toBeNull();
    expect(shownIn(none, { kind: "refund" })).toBeNull();
  });

  it("two lost ones of a kind: neither takes the other's place", () => {
    const one: Dialog = { kind: "deposit_settle" };
    const two: Dialog = { kind: "deposit_settle" };
    let all = refusedWith(sending(none, pay("k1", 300_000, "deposit_settle"), one), "k1", "no_answer");
    all = refusedWith(sending(all, pay("k2", 200_000, "deposit_settle"), two), "k2", "no_answer");
    expect(shownIn(all, two)?.sent.money.amount).toBe(200_000);
    expect(shownIn(all, { kind: "deposit_settle" })?.sent.money.amount).toBe(300_000);
    expect(shownIn(settled(all, "k1"), { kind: "deposit_settle" })?.sent.money.amount).toBe(200_000);
  });
});

describe("what a refusal says of it", () => {
  it("the first press: only no answer leaves it in doubt", () => {
    expect(stillInDoubt("no_answer", false)).toBe(true);
    for (const reason of ["overpayment", "try_again", "server_error", "not_allowed", "credit_changed"])
      expect(stillInDoubt(reason, false), reason).toBe(false);
  });

  it("after a lost answer: a refusal given before the ledger looked for the key says nothing of the first press", () => {
    for (const reason of ["no_answer", "try_again", "server_error", "not_allowed"])
      expect(stillInDoubt(reason, true), reason).toBe(true);
    for (const reason of ["overpayment", "order_archived", "deposit_exceeded", "credit_changed", "key_reused"])
      expect(stillInDoubt(reason, true), reason).toBe(false);
  });

  it("a sure refusal forgets it; one in doubt keeps it, with its reason", () => {
    const all = sending(none, pay("k1"), { kind: "refund" });
    expect(refusedWith(all, "k1", "overpayment")).toEqual([]);
    const lost = refusedWith(all, "k1", "no_answer");
    expect(isLost(lost, "k1")).toBe(true);
    expect(refusedWith(lost, "k1", "not_allowed")).toMatchObject([{ lost: true, reason: "not_allowed" }]);
    expect(refusedWith(lost, "k1", "overpayment")).toEqual([]);
  });
});
