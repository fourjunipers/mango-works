/**
 * The payment window's rules (lib/take-money.ts): what it fills in, what it
 * sends, and what it shows after each answer. The rows are those of the
 * one-order-page plan, 17.3. Amounts in satang.
 */
import { describe, expect, it } from "vitest";
import {
  checkTake,
  fillOf,
  nothingLeft,
  pickupSoon,
  pressOf,
  startTake,
  takeStep,
  takeSumOf,
  type TakeState,
  type TakeSum,
  type Typed,
} from "./take-money";

const NOW = new Date("2026-12-25T03:00:00Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000).toISOString();

type Order = Parameters<typeof takeSumOf>[0];
const order = (more: {
  balance?: number;
  dues?: { at: string; open: number }[];
  credit?: number;
  paid?: number;
  due?: number;
  inHand?: number;
  heldOnCard?: boolean;
  pickupAt?: string | null;
  stage?: string;
}): Order => ({
  payments: {
    balance: more.balance ?? (more.dues ?? []).reduce((s, d) => s + d.open, 0),
    dues: more.dues ?? [],
    credit: more.credit ?? 0,
    paid: more.paid ?? 0,
  },
  depositSum: {
    due: more.due ?? 0,
    inHand: more.inHand ?? 0,
    word: { key: more.heldOnCard ? "heldOnCard" : "paid" },
  },
  rentals: more.pickupAt === null ? [] : [{ stage: more.stage ?? "reserved", pickupAt: more.pickupAt ?? at(-5) }],
});

const both = takeSumOf(order({ dues: [{ at: at(-5), open: 75_000 }], due: 200_000 }), NOW);
let made = 0;
const newKey = () => `key-${++made}`;
const typed = (rental: string, deposit: string, way: Typed["way"] = "cash", note = ""): Typed => ({
  rental,
  deposit,
  way,
  note,
});
const press = (sum: TakeSum, t: Typed, last: TakeState["press"] = null) => {
  const checked = checkTake(t, sum, "THB");
  return pressOf(checked, sum, last, newKey);
};
/** A window opened by hand that has read the order. */
const opened = (sum: TakeSum) => {
  const s = takeStep(startTake, { type: "open" });
  return takeStep(s, { type: "read", round: s.round, sum });
};

describe("what the window showed, as it is sent", () => {
  it("is the order's balance and the deposit to pay, both, always", () => {
    expect(both.shown).toEqual({ rentalOpen: 75_000, depositDue: 200_000 });
  });
  it("250 paid too much, deposit 2,000 taken: the balance is below 0, so 0 is sent, whatever is called open", () => {
    const sum = takeSumOf(
      order({ balance: -25_000, credit: 25_000, paid: 100_000, inHand: 200_000 }),
      NOW,
    );
    expect(sum.shown).toEqual({ rentalOpen: 0, depositDue: 0 });
  });
  it("counts all that is open, now and later, less credit", () => {
    const sum = takeSumOf(
      order({
        balance: 1_100_000,
        dues: [
          { at: at(-60), open: 600_000 },
          { at: at(43_200), open: 600_000 },
        ],
        credit: 100_000,
      }),
      NOW,
    );
    expect(sum.shown.rentalOpen).toBe(1_100_000);
    expect(sum.rentalNow + sum.rentalLater).toBe(1_100_000);
  });
});

describe("what is filled in", () => {
  it("row 1: the rental due now and the deposit", () => {
    expect(fillOf(both, true)).toEqual({ rental: 75_000, deposit: 200_000 });
  });
  it("row 4: the rental paid online: the deposit alone", () => {
    const sum = takeSumOf(order({ paid: 75_000, due: 200_000 }), NOW);
    expect(fillOf(sum, true)).toEqual({ rental: 0, deposit: 200_000 });
  });
  it("row 6: a card hold covers the deposit", () => {
    const sum = takeSumOf(
      order({ dues: [{ at: at(-5), open: 75_000 }], inHand: 500_000, heldOnCard: true }),
      NOW,
    );
    expect(fillOf(sum, true)).toEqual({ rental: 75_000, deposit: 0 });
    expect(sum.deposit).toEqual({ kind: "held", amount: 500_000 });
  });
  it("row 9: a hold released long ago: no deposit, and nothing said of one", () => {
    const sum = takeSumOf(order({ dues: [{ at: at(-5), open: 600_000 }] }), NOW);
    expect(sum.deposit).toBeNull();
  });
  // The database calls a booking due when the order is made (phase-3-plan §9.1).
  it("row 9b: next week's rental is filled in only when the window was opened by hand", () => {
    const sum = takeSumOf(
      order({ dues: [{ at: at(-5), open: 75_000 }], due: 200_000, pickupAt: at(10_080) }),
      NOW,
    );
    expect(sum).toMatchObject({ rentalNow: 0, rentalLater: 75_000 });
    expect(fillOf(sum, true)).toEqual({ rental: 75_000, deposit: 200_000 });
    expect(fillOf(sum, false)).toEqual({ rental: 0, deposit: 200_000 });
  });
  it("a customer ten minutes early, or a pickup under way: its rental is due now", () => {
    const early = order({ dues: [{ at: at(10), open: 75_000 }], pickupAt: at(10) });
    expect(takeSumOf(early, NOW).rentalNow).toBe(75_000);
    expect(pickupSoon(early, NOW)).toBe(true);
    const threeHours = order({ dues: [{ at: at(-5), open: 75_000 }], pickupAt: at(180) });
    expect(takeSumOf(threeHours, NOW).rentalNow).toBe(0);
    expect(takeSumOf(threeHours, NOW, true).rentalNow).toBe(75_000);
    expect(pickupSoon(threeHours, NOW)).toBe(false);
  });
  it("a draft or a hold for now counts as a pickup now: Reserve reads the order as it was before", () => {
    for (const stage of ["draft", "held"]) expect(pickupSoon(order({ stage }), NOW), stage).toBe(true);
    for (const stage of ["out", "returned", "canceled"]) expect(pickupSoon(order({ stage }), NOW), stage).toBe(false);
  });
  it("one vehicle out, another next week: what the database calls due is due", () => {
    const some = order({ dues: [{ at: at(-5), open: 75_000 }], stage: "out" });
    const mixed = { ...some, rentals: [...some.rentals, { stage: "reserved", pickupAt: at(10_080) }] };
    expect(takeSumOf(mixed, NOW).rentalNow).toBe(75_000);
  });
});

describe("what is typed", () => {
  const go = (t: Typed, sum = both) => checkTake(t, sum, "THB");
  it("rows 1 and 2: the sum of both, and an emptied field left out", () => {
    expect(go(typed("750", "2000"))).toMatchObject({ rental: 75_000, deposit: 200_000, total: 275_000, ready: true });
    expect(go(typed("750", ""))).toMatchObject({ rental: 75_000, deposit: 0, total: 75_000, ready: true });
    expect(go(typed("750", "0")).deposit).toBe(0);
  });
  it("row 5f: both empty, or no way chosen: not ready", () => {
    expect(go(typed("", "")).ready).toBe(false);
    expect(go(typed("750", "2000", null)).ready).toBe(false);
  });
  it("row 5: Credit card while the deposit holds an amount: not to be chosen, and no way is", () => {
    expect(go(typed("750", "2000", "terminal"))).toMatchObject({ noCard: true, way: null, ready: false });
    // Something typed there that is no amount yet holds it too.
    expect(go(typed("750", "x", "terminal")).noCard).toBe(true);
    expect(go(typed("750", "", "terminal"))).toMatchObject({ noCard: false, way: "terminal", ready: true });
  });
  it("row 10: more than everything open", () => {
    expect(go(typed("800", ""))).toMatchObject({ tooMuch: true, ready: false });
    const months = takeSumOf(
      order({ dues: [{ at: at(-5), open: 600_000 }, { at: at(43_200), open: 600_000 }] }),
      NOW,
    );
    expect(go(typed("12000", ""), months)).toMatchObject({ tooMuch: false, ready: true });
  });
  it("a deposit above what is asked goes, with how much more", () => {
    expect(go(typed("", "2500"))).toMatchObject({ depositOver: 50_000, ready: true });
  });
  it("no amount: said at its field", () => {
    expect(go(typed("7x", ""))).toMatchObject({ badRental: true, ready: false });
    expect(go(typed("750", "1.234"))).toMatchObject({ badDeposit: true, ready: false });
  });
});

describe("the request and its keys", () => {
  it("has two different keys, both numbers shown, and one note", () => {
    const p = press(both, typed("750", "2000", "cash", " Front desk "))!;
    expect(p).toMatchObject({
      way: "cash",
      note: "Front desk",
      rental: { amount: 75_000 },
      deposit: { amount: 200_000 },
      shown: { rentalOpen: 75_000, depositDue: 200_000 },
    });
    expect(p.rental!.key).not.toBe(p.deposit!.key);
  });
  it("leaves an emptied part out, and still says both numbers", () => {
    const p = press(both, typed("750", ""))!;
    expect(p.deposit).toBeNull();
    expect(p.shown).toEqual({ rentalOpen: 75_000, depositDue: 200_000 });
  });
  it("the same press again is the very same request; anything changed has new keys", () => {
    const first = press(both, typed("750", "2000"))!;
    expect(press(both, typed("750", "2000"), first)).toBe(first);
    for (const other of [
      typed("750", ""),
      typed("700", "2000"),
      typed("750", "2000", "transfer"),
      typed("750", "2000", "cash", "x"),
    ]) {
      const next = press(both, other, first)!;
      const keys = [next.rental?.key, next.deposit?.key];
      expect(keys).not.toContain(first.rental!.key);
      expect(keys).not.toContain(first.deposit!.key);
    }
    expect(press({ ...both, shown: { ...both.shown, depositDue: 1 } }, typed("750", "2000"), first)).not.toBe(first);
  });
  it("not ready: no request", () => {
    expect(press(both, typed("", ""))).toBeNull();
  });
});

describe("the window after each answer", () => {
  const sent = (sum: TakeSum, t: Typed) => {
    const s = opened(sum);
    return takeStep(s, { type: "send", press: press(sum, t, s.press)! });
  };
  const depositLeft = takeSumOf(order({ paid: 75_000, due: 200_000 }), NOW);
  const rentalLeft = takeSumOf(order({ dues: [{ at: at(-5), open: 75_000 }], inHand: 200_000 }), NOW);
  const done = takeSumOf(order({ paid: 75_000, inHand: 200_000 }), NOW);

  it("rows 5 and 5a: stays with what is left, a new form, no way and no key of the first", () => {
    for (const left of [depositLeft, rentalLeft]) {
      const before = sent(both, typed("750", ""));
      const after = takeStep(before, { type: "stored", left });
      expect(after).toMatchObject({ open: true, phase: "form", byHand: false, sum: left, press: null });
      expect(after.round).not.toBe(before.round);
    }
  });
  it("rows 1 and 5c: closes when nothing is left", () => {
    expect(nothingLeft(done)).toBe(true);
    expect(takeStep(sent(both, typed("750", "2000")), { type: "stored", left: done })).toMatchObject({
      open: false,
      phase: "idle",
    });
  });
  it("rows 9a and 9b: money due later doesn't keep it open", () => {
    const later = takeSumOf(
      order({ dues: [{ at: at(43_200), open: 600_000 }], pickupAt: null }),
      NOW,
    );
    expect(takeStep(sent(both, typed("750", "2000")), { type: "stored", left: later }).open).toBe(false);
  });
  it("stored, but the order couldn't be read: closes, and nothing is asked twice", () => {
    expect(takeStep(sent(both, typed("750", "")), { type: "stored", left: null }).open).toBe(false);
  });
  it("row 11: a lost answer keeps the very request, and sent again it is the same", () => {
    const before = sent(both, typed("750", "2000"));
    const lost = takeStep(before, { type: "refused", refusal: { ok: false, reason: "no_answer" } });
    expect(lost).toMatchObject({ open: true, phase: "lost" });
    expect(lost.press).toBe(before.press);
    const again = takeStep(lost, { type: "send", press: lost.press! });
    expect(again.press).toBe(before.press);
    // Busy the second time: the first may still be stored.
    expect(
      takeStep(again, { type: "refused", refusal: { ok: false, reason: "try_again" } }).phase,
    ).toBe("lost");
  });
  it("a lost answer on the second press keeps the second request, never the first", () => {
    const first = sent(both, typed("750", ""));
    const stays = takeStep(first, { type: "stored", left: depositLeft });
    const second = press(depositLeft, typed("", "2000"), stays.press)!;
    expect([second.rental?.key, second.deposit?.key]).not.toContain(first.press!.rental!.key);
    const lost = takeStep(takeStep(stays, { type: "send", press: second }), {
      type: "refused",
      refusal: { ok: false, reason: "no_answer" },
    });
    expect(lost.press).toBe(second);
  });
  it("rows 12 and 12a: closed and opened again, it reads the order and forgets the request", () => {
    const lost = takeStep(sent(both, typed("750", "2000")), {
      type: "refused",
      refusal: { ok: false, reason: "no_answer" },
    });
    const closed = takeStep(lost, { type: "close" });
    expect(closed).toMatchObject({ open: false, phase: "lost" });
    const again = takeStep(closed, { type: "open" });
    expect(again.phase).toBe("reading");
    expect(takeStep(again, { type: "read", round: again.round, sum: done })).toMatchObject({
      phase: "form",
      sum: done,
      press: null,
    });
    // No connection still: the same request again, never a new one.
    expect(takeStep(again, { type: "read", round: again.round, sum: null })).toMatchObject({
      phase: "lost",
      press: lost.press,
    });
  });
  it.each(["figures_changed", "key_reused"])(
    "rows 14 and 14b: %s: the new numbers, new keys, nothing sent by itself",
    (reason) => {
      const s = takeStep(sent(both, typed("750", "2000")), {
        type: "refused",
        refusal: { ok: false, reason },
        left: rentalLeft,
      });
      expect(s).toMatchObject({ open: true, phase: "form", byHand: false, sum: rentalLeft, press: null });
      expect(s.refusal?.reason).toBe(reason);
    },
  );
  it("row 14a: month 4 is not filled in after month 3 was taken elsewhere, also when only the answer's numbers are there", () => {
    const month3 = takeSumOf(
      order({ dues: [{ at: at(-5), open: 600_000 }, { at: at(43_200), open: 600_000 }] }),
      NOW,
    );
    const s = takeStep(sent(month3, typed("6000", "")), {
      type: "refused",
      refusal: { ok: false, reason: "figures_changed", rental_open: 600_000, deposit_due: 0 },
      left: null,
    });
    expect(s.sum).toMatchObject({ rentalNow: 0, rentalLater: 600_000 });
    expect(fillOf(s.sum!, s.byHand)).toEqual({ rental: 0, deposit: 0 });
    expect(s.open).toBe(true);
  });
  it.each(["try_again", "hold_expired"])("%s (row 15) keeps the form as typed, and the request for the same press", (reason) => {
    const before = sent(both, typed("750", "2000"));
    const s = takeStep(before, { type: "refused", refusal: { ok: false, reason } });
    expect(s).toMatchObject({ phase: "form", round: before.round });
    expect(s.press).toBe(before.press);
  });
  it("closed while it was sending: it stays the one on its way, and its answer opens nothing", () => {
    const closed = takeStep(sent(both, typed("750", "")), { type: "close" });
    expect(closed).toMatchObject({ open: false, phase: "sending" });
    expect(takeStep(closed, { type: "stored", left: depositLeft })).toMatchObject({ open: false, phase: "idle" });
    expect(takeStep(closed, { type: "open" }).phase).toBe("sending");
  });
  it("an old reading is dropped; the page's numbers stand in when none comes", () => {
    const s = takeStep(startTake, { type: "open" });
    expect(takeStep(s, { type: "read", round: s.round - 1, sum: done })).toBe(s);
    expect(takeStep(s, { type: "read", round: s.round, sum: null, page: both })).toMatchObject({
      phase: "form",
      sum: both,
    });
  });
});
