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
  dues?: { at: string; open: number; total?: number; pickupAt?: string | null }[];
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
    // A charge of a bike that waits is that bike's; the page's data says so (lib/order-view-read.ts).
    dues: (more.dues ?? []).map((d) => ({
      total: d.open,
      pickupAt: ["reserved", "held", "draft"].includes(more.stage ?? "reserved") ? (more.pickupAt ?? null) : null,
      ...d,
    })),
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
/** What a window opened by hand starts with. */
const filled = (sum: TakeSum) => {
  const s = opened(sum);
  return fillOf(s.sum!, s.later);
};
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
    expect(filled(both)).toEqual({ rental: 75_000, deposit: 200_000 });
  });
  it("row 4: the rental paid online: the deposit alone", () => {
    const sum = takeSumOf(order({ paid: 75_000, due: 200_000 }), NOW);
    expect(filled(sum)).toEqual({ rental: 0, deposit: 200_000 });
  });
  it("row 6: a card hold covers the deposit", () => {
    const sum = takeSumOf(
      order({ dues: [{ at: at(-5), open: 75_000 }], inHand: 500_000, heldOnCard: true }),
      NOW,
    );
    expect(filled(sum)).toEqual({ rental: 75_000, deposit: 0 });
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
    expect(filled(sum)).toEqual({ rental: 75_000, deposit: 200_000 });
    expect(fillOf(sum, 0)).toEqual({ rental: 0, deposit: 200_000 });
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
  it("one vehicle out, another added for next week: its rental is due at its own pickup", () => {
    const some = order({
      dues: [
        { at: at(-5), open: 60_000 },
        { at: at(-1), open: 75_000, pickupAt: at(10_080) },
      ],
      stage: "out",
    });
    const mixed = { ...some, rentals: [...some.rentals, { stage: "reserved", pickupAt: at(10_080) }] };
    expect(takeSumOf(mixed, NOW)).toMatchObject({ rentalNow: 60_000, rentalLater: 75_000 });
    // Its pickup is near, or under way: now.
    expect(takeSumOf(mixed, new Date(NOW.getTime() + 10_050 * 60_000)).rentalNow).toBe(135_000);
    expect(takeSumOf(mixed, NOW, true).rentalNow).toBe(135_000);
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
      expect(after).toMatchObject({ open: true, phase: "form", later: 0, sum: left, press: null });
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
  describe("opened by hand with money due later filled in", () => {
    const jan = (open: number, more: { paid?: number; due?: number; inHand?: number } = {}) =>
      takeSumOf(
        order({ dues: [{ at: at(-5), open, total: 275_000 }], pickupAt: at(10_080), paid: 275_000 - open, ...more }),
        NOW,
      );
    const all = jan(275_000, { due: 200_000 });
    const months = (open: number[], paid: number, due = 0) =>
      takeSumOf(
        order({
          dues: open.map((o, i) => ({ at: at(43_200 * (i + 1)), open: o, total: 600_000 })),
          stage: "out",
          paid,
          due,
        }),
        NOW,
      );
    const stored = (sum: TakeSum, t: Typed, left: TakeSum) => takeStep(sent(sum, t), { type: "stored", left });
    const changed = (sum: TakeSum, t: Typed, left: TakeSum | null, more = {}) =>
      takeStep(sent(sum, t), { type: "refused", refusal: { ok: false, reason: "figures_changed", ...more }, left });
    const shows = (s: TakeState) => s.open && fillOf(s.sum!, s.later);

    it("1,000 of 2,750 paid: it stays with 1,750 and the deposit of 2,000, press after press", () => {
      const one = stored(all, typed("1000", ""), jan(175_000, { due: 200_000 }));
      expect(shows(one)).toEqual({ rental: 175_000, deposit: 200_000 });
      expect(one.press).toBeNull();
      const send = (s: TakeState, t: Typed) => takeStep(s, { type: "send", press: press(s.sum!, t, s.press)! });
      const two = takeStep(send(one, typed("750", "")), { type: "stored", left: jan(100_000, { due: 200_000 }) });
      expect(shows(two)).toEqual({ rental: 100_000, deposit: 200_000 });
      const three = takeStep(send(two, typed("", "2000")), { type: "stored", left: jan(100_000, { inHand: 200_000 }) });
      expect(shows(three)).toEqual({ rental: 100_000, deposit: 0 });
      expect(takeStep(send(three, typed("1000", "")), { type: "stored", left: jan(0, { inHand: 200_000 }) }).open).toBe(false);
    });
    it("the deposit alone paid: the rental stays filled in", () => {
      expect(shows(stored(all, typed("", "2000"), jan(275_000, { inHand: 200_000 })))).toEqual({ rental: 275_000, deposit: 0 });
    });
    it("the same after somebody else changed the order", () => {
      expect(shows(changed(all, typed("2750", ""), jan(175_000, { due: 200_000 })))).toEqual({ rental: 175_000, deposit: 200_000 });
      expect(shows(changed(all, typed("", "2000"), jan(275_000, { inHand: 200_000 })))).toEqual({ rental: 275_000, deposit: 0 });
      // The order couldn't be read: only the answer's two numbers.
      expect(shows(changed(all, typed("", "2000"), null, { rental_open: 275_000, deposit_due: 0 }))).toEqual({ rental: 275_000, deposit: 0 });
    });
    it("a month paid in full closes it, or leaves the deposit alone, and the next one is not offered", () => {
      const three = months([600_000, 600_000, 600_000], 0);
      expect(stored(three, typed("6000", ""), months([0, 600_000, 600_000], 600_000)).open).toBe(false);
      expect(shows(stored(months([600_000, 600_000], 0, 200_000), typed("6000", ""), months([0, 600_000], 600_000, 200_000)))).toEqual({ rental: 0, deposit: 200_000 });
      expect(shows(changed(three, typed("6000", ""), months([0, 600_000, 600_000], 600_000)))).toEqual({ rental: 0, deposit: 0 });
      // A part of it: the rest of that month, never the next.
      expect(shows(stored(three, typed("5000", ""), months([100_000, 600_000, 600_000], 500_000)))).toEqual({ rental: 100_000, deposit: 0 });
    });
    it("two bikes with one pickup, one of them paid exactly: the other's rental stays", () => {
      const two = (a: number, paid: number) =>
        takeSumOf(
          order({
            dues: [
              { at: at(-5), open: a, total: 100_000 },
              { at: at(-4), open: 175_000, total: 175_000 },
            ],
            pickupAt: at(10_080),
            paid,
            due: 200_000,
          }),
          NOW,
        );
      expect(shows(stored(two(100_000, 0), typed("1000", ""), two(0, 100_000)))).toEqual({ rental: 175_000, deposit: 200_000 });
    });
    it("this month was filled in and paid: the next one, a part of it paid long ago, is not offered", () => {
      const now = { at: at(-5), open: 600_000, total: 600_000 };
      const next = { at: at(43_200), open: 400_000, total: 600_000 };
      const before = takeSumOf(order({ dues: [now, next], stage: "out", paid: 200_000 }), NOW);
      const after = takeSumOf(order({ dues: [{ ...now, open: 0 }, next], stage: "out", paid: 800_000 }), NOW);
      expect(stored(before, typed("6000", ""), after).open).toBe(false);
    });
  });
  it("row 9a: money due later that was not filled in doesn't keep it open", () => {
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
      expect(s).toMatchObject({ open: true, phase: "form", later: 0, sum: rentalLeft, press: null });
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
    expect(fillOf(s.sum!, s.later)).toEqual({ rental: 0, deposit: 0 });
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
