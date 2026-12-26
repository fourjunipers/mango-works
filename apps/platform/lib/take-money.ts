/**
 * The payment window (one-order-page plan, section 17): rental and deposit
 * taken in one press, platform.take_order_money(). Pure: what the window
 * fills in, what it sends, and what it shows after each answer. The database
 * decides the money; nothing here adds up a price.
 */
import { stillInDoubt } from "./lost-answer";
import { parseMoney } from "./money";
import type { RefusalAnswer } from "./order-refusals";
import type { OrderView } from "./order-view";

/** "terminal": Credit card, the bank's terminal; never for a deposit. */
export type TakeWay = "cash" | "transfer" | "terminal" | "other";

/** The order's money as the window shows it, in minor units. */
export type TakeSum = {
  /**
   * The two numbers sent with every press: the order's BALANCE, never below
   * 0 (not the ledger's "open", which money paid too much doesn't lower),
   * and what is to pay for the deposit. The database compares both.
   */
  shown: { rentalOpen: number; depositDue: number };
  rentalNow: number;
  rentalLater: number;
  /** Of `rentalLater`: the rest of the next sum to fall due, when a part of it is paid. */
  begun: number;
  /** Paid too much; it doesn't pay the deposit. */
  credit: number;
  /** What was paid for the rental. */
  paid: number;
  /** What is with the shop, or held on a card, when nothing is to pay. */
  deposit: { kind: "taken" | "held"; amount: number } | null;
};

type Due = Omit<OrderView["payments"]["dues"][number], "chargeId">;

type Order = {
  payments: Pick<OrderView["payments"], "balance" | "credit" | "paid"> & { dues: readonly Due[] };
  depositSum: { due: number; inHand: number; word: { key: string } } | null;
  rentals: readonly { stage: string; pickupAt: string }[];
};

/** A pickup this near is "now": the customer stands at the counter. */
const SOON_MS = 60 * 60_000;

const nextPickup = (order: Pick<Order, "rentals">) => {
  const times = order.rentals
    .filter((r) => r.stage === "reserved" || r.stage === "held" || r.stage === "draft")
    .map((r) => Date.parse(r.pickupAt));
  return times.length ? Math.min(...times) : null;
};

/** Is the vehicle handed over now? Then the window opens by itself after Reserve. */
export function pickupSoon(order: Pick<Order, "rentals">, now: Date): boolean {
  const next = nextPickup(order);
  return next !== null && next <= now.getTime() + SOON_MS;
}

/**
 * Each charge with its day (`at`) and whether that is now. The two sums of it
 * are takeSumOf()'s; the order page asks here which charge it is, and when.
 *
 * A rental is due at its own pickup (`pickupAt` of its charge): the database
 * calls a charge due when it is made, but a bike that waits for a later day
 * has not to be paid today. A customer who comes a little early, or whose
 * vehicle is being handed over (`handover`: the next one), pays it now. The
 * page's Payments card says the same two numbers.
 */
export function duesOf<D extends Due>(
  order: { payments: { dues: readonly D[] }; rentals: Order["rentals"] },
  now: Date,
  handover = false,
): (Omit<D, "at"> & { at: number; isNow: boolean })[] {
  const handed = (handover && nextPickup(order)) || 0;
  return order.payments.dues.map((d) => {
    const pickup = d.pickupAt === null ? null : Date.parse(d.pickupAt);
    const at = Math.max(Date.parse(d.at), pickup ?? 0);
    const here = pickup !== null && pickup <= Math.max(now.getTime() + SOON_MS, handed);
    return { ...d, at, isNow: at <= (here ? Math.max(now.getTime(), pickup) : now.getTime()) };
  });
}

/** The order's money, due now and later (duesOf()). */
export function takeSumOf(order: Order, now: Date, handover = false): TakeSum {
  const dues = duesOf(order, now, handover);
  const open = Math.max(order.payments.balance, 0);
  const isDue = dues.filter((d) => d.isNow).reduce((sum, d) => sum + d.open, 0);
  const rentalNow = Math.min(isDue, open);
  const rentalLater = open - rentalNow;
  // Two bikes with one pickup are one sum; two months are two.
  const waits = dues.filter((d) => !d.isNow);
  const first = Math.min(...waits.filter((d) => d.open > 0).map((d) => d.at));
  const next = waits.filter((d) => d.at === first);
  const begun = next.some((d) => d.open < d.total) ? next.reduce((sum, d) => sum + d.open, 0) : 0;
  const d = order.depositSum;
  return {
    shown: { rentalOpen: open, depositDue: d?.due ?? 0 },
    rentalNow,
    rentalLater,
    begun: Math.min(begun, rentalLater),
    credit: order.payments.credit,
    paid: order.payments.paid,
    deposit:
      d && d.due === 0 && d.inHand > 0
        ? { kind: d.word.key === "heldOnCard" ? "held" : "taken", amount: d.inHand }
        : null,
  };
}

/** What the fields start with; 0: no field. `later`: what of the money due later is filled in. */
export const fillOf = (sum: TakeSum, later: number) => ({
  rental: sum.rentalNow || later,
  deposit: sum.shown.depositDue,
});

/** What the page calls "to pay": the rental due now and the deposit. */
export const toPayNow = (sum: TakeSum) => sum.rentalNow + sum.shown.depositDue;

export const nothingLeft = (sum: TakeSum) => toPayNow(sum) === 0;

// ------------------------------------------------------------ what is typed

export type Typed = { rental: string; deposit: string; way: TakeWay | null; note: string };

export type Checked = {
  /** Minor units; 0: left out. */
  rental: number;
  deposit: number;
  total: number;
  way: TakeWay | null;
  note: string | null;
  /** The deposit's field holds something: Credit card can't be chosen. */
  noCard: boolean;
  /** More than everything open on the order. */
  tooMuch: boolean;
  /** How much the deposit is above what is asked. */
  depositOver: number;
  badRental: boolean;
  badDeposit: boolean;
  ready: boolean;
};

export function checkTake(typed: Typed, sum: TakeSum, currency: string): Checked {
  const amount = (text: string) => (text.trim() === "" ? 0 : parseMoney(text, currency));
  const rental = amount(typed.rental);
  const deposit = amount(typed.deposit);
  const noCard = deposit !== 0;
  const way = noCard && typed.way === "terminal" ? null : typed.way;
  const tooMuch = (rental ?? 0) > sum.shown.rentalOpen;
  const total = (rental ?? 0) + (deposit ?? 0);
  return {
    rental: rental ?? 0,
    deposit: deposit ?? 0,
    total,
    way,
    note: typed.note.trim() || null,
    noCard,
    tooMuch,
    depositOver: Math.max(0, (deposit ?? 0) - sum.shown.depositDue),
    badRental: rental === null,
    badDeposit: deposit === null,
    ready: rental !== null && deposit !== null && !tooMuch && total > 0 && way !== null,
  };
}

// ------------------------------------------------------------ one press

export type TakePart = { amount: number; key: string };

/** One press, exactly as it is sent, and sent again after a lost answer. */
export type TakePress = {
  way: TakeWay;
  note: string | null;
  rental: TakePart | null;
  deposit: TakePart | null;
  shown: TakeSum["shown"];
};

export const pressTotal = (p: TakePress) => (p.rental?.amount ?? 0) + (p.deposit?.amount ?? 0);

/**
 * The request for what is typed. The same press as the last one is that very
 * request; anything changed gets two new keys, and never one of the old: a
 * part taken out while the other keeps its key would be refused.
 */
export function pressOf(
  typed: Checked,
  sum: TakeSum,
  last: TakePress | null,
  newKey: () => string,
): TakePress | null {
  if (!typed.ready || !typed.way) return null;
  if (
    last &&
    (last.rental?.amount ?? 0) === typed.rental &&
    (last.deposit?.amount ?? 0) === typed.deposit &&
    last.way === typed.way &&
    last.note === typed.note &&
    last.shown.rentalOpen === sum.shown.rentalOpen &&
    last.shown.depositDue === sum.shown.depositDue
  )
    return last;
  return {
    way: typed.way,
    note: typed.note,
    rental: typed.rental > 0 ? { amount: typed.rental, key: newKey() } : null,
    deposit: typed.deposit > 0 ? { amount: typed.deposit, key: newKey() } : null,
    shown: sum.shown,
  };
}

// ------------------------------------------------------------ the window

export type TakeState = {
  open: boolean;
  /** One form's number: a new one starts empty of what was typed in the last. */
  round: number;
  phase: "idle" | "reading" | "form" | "sending" | "lost";
  /**
   * What is filled in of money due later. Staff opened the window with
   * nothing due now: all of it; then what is left of it (laterLeft()).
   */
  later: number;
  sum: TakeSum | null;
  /** The last request, until it is surely stored or surely changed. */
  press: TakePress | null;
  /** No sure answer has come for `press`. */
  doubt: boolean;
  /** Closed and opened again while `press` was on its way. */
  again: boolean;
  refusal: RefusalAnswer | null;
};

export const startTake: TakeState = {
  open: false,
  round: 0,
  phase: "idle",
  later: 0,
  sum: null,
  press: null,
  doubt: false,
  again: false,
  refusal: null,
};

export type TakeEvent =
  | { type: "open" }
  /** The order's numbers, read for this round; null: none came, `page` has older ones. */
  | { type: "read"; round: number; sum: TakeSum | null; page?: TakeSum }
  | { type: "send"; press: TakePress }
  /** `left`: the numbers read after it was stored. */
  | { type: "stored"; left: TakeSum | null }
  | { type: "refused"; refusal: RefusalAnswer; left?: TakeSum | null }
  | { type: "close" };

const over = (s: TakeState): TakeState => ({ ...startTake, round: s.round + 1 });

/** Somebody else took or changed something: nothing was stored, look again. */
export const orderChanged = (reason: string) =>
  reason === "figures_changed" || reason === "key_reused";

/**
 * What stays filled in of money due later, after a press or a change by
 * somebody else. Nothing was paid of it: the same. A part was: the rest of
 * that sum. A month paid in full: nothing, the next one is not offered.
 */
function laterLeft(s: TakeState, left: TakeSum): number {
  if (!s.sum || s.later === 0 || left.rentalNow > 0) return 0;
  if (left.paid !== s.sum.paid) return left.begun;
  return s.later === s.sum.rentalLater ? left.rentalLater : Math.min(s.later, left.rentalLater);
}

/** The two numbers of a figures_changed answer; what is due when, it doesn't say. */
function numbersOf(refusal: RefusalAnswer, sum: TakeSum | null): TakeSum | null {
  const { rental_open: open, deposit_due: due } = refusal;
  if (!sum || typeof open !== "number" || typeof due !== "number") return sum;
  return {
    ...sum,
    shown: { rentalOpen: open, depositDue: due },
    // Never filled in as due now: it may be next month's.
    rentalNow: 0,
    rentalLater: open,
    begun: 0,
    // Another sum is open: it isn't known what was paid.
    paid: open === sum.shown.rentalOpen ? sum.paid : Number.NaN,
    deposit: null,
  };
}

export function takeStep(s: TakeState, e: TakeEvent): TakeState {
  switch (e.type) {
    case "open":
      if (s.open) return s;
      if (s.phase === "sending") return { ...s, open: true, again: true };
      return {
        ...startTake,
        open: true,
        round: s.round + 1,
        phase: "reading",
        press: s.doubt ? s.press : null,
        doubt: s.doubt,
        refusal: s.doubt ? s.refusal : null,
      };
    case "read": {
      if (e.round !== s.round || s.phase !== "reading") return s;
      // The order says what is there. Were the lost request to arrive after
      // this, its two numbers would no longer be the order's.
      const later = (sum?: TakeSum) => (sum && sum.rentalNow === 0 ? sum.rentalLater : 0);
      if (e.sum)
        return {
          ...s,
          phase: "form",
          sum: e.sum,
          later: later(e.sum),
          press: null,
          doubt: false,
          refusal: null,
        };
      if (s.doubt) return { ...s, phase: "lost" };
      return { ...s, phase: "form", sum: e.page ?? null, later: later(e.page) };
    }
    case "send":
      return { ...s, phase: "sending", press: e.press, refusal: null };
    case "stored": {
      if (!s.open || !e.left) return over(s);
      const later = laterLeft(s, e.left);
      if (nothingLeft(e.left) && later === 0) return over(s);
      return { ...over(s), open: true, phase: "form", later, sum: e.left };
    }
    case "refused": {
      const { reason } = e.refusal;
      if (stillInDoubt(reason, s.doubt))
        return { ...s, phase: "lost", doubt: true, refusal: e.refusal };
      if (!s.open) return over(s);
      if (orderChanged(reason)) {
        const sum = e.left ?? numbersOf(e.refusal, s.sum);
        return {
          ...over(s),
          open: true,
          phase: "form",
          later: sum ? laterLeft(s, sum) : 0,
          sum,
          refusal: e.refusal,
        };
      }
      return { ...s, phase: "form", doubt: false, again: false, refusal: e.refusal };
    }
    case "close":
      if (s.phase === "sending") return { ...s, open: false };
      if (s.doubt) return { ...s, open: false, phase: "lost" };
      return over(s);
  }
}
