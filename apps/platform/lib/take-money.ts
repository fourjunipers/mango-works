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
  /** Paid too much; it doesn't pay the deposit. */
  credit: number;
  /** Something was paid for the rental. */
  paid: boolean;
  /** What is with the shop, or held on a card, when nothing is to pay. */
  deposit: { kind: "taken" | "held"; amount: number } | null;
};

type Order = {
  payments: Pick<OrderView["payments"], "balance" | "dues" | "credit" | "paid">;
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
 * A rental is due at its pickup: the database calls a booking due when the
 * order is made, but before the first pickup nothing has to be paid today. A
 * customer who comes a little early, or whose vehicle is being handed over
 * (`handover`), pays it now.
 */
export function takeSumOf(order: Order, now: Date, handover = false): TakeSum {
  const next = nextPickup(order);
  const atCounter = next !== null && (handover || pickupSoon(order, now));
  const started = order.rentals.some((r) => r.stage === "out" || r.stage === "returned");
  const waiting = next !== null && !atCounter && !started;
  const until = atCounter ? Math.max(now.getTime(), next) : now.getTime();
  const open = Math.max(order.payments.balance, 0);
  const now_ = order.payments.dues
    .filter((d) => Date.parse(d.at) <= until)
    .reduce((sum, d) => sum + d.open, 0);
  const rentalNow = waiting ? 0 : Math.min(now_, open);
  const d = order.depositSum;
  return {
    shown: { rentalOpen: open, depositDue: d?.due ?? 0 },
    rentalNow,
    rentalLater: open - rentalNow,
    credit: order.payments.credit,
    paid: order.payments.paid > 0,
    deposit:
      d && d.due === 0 && d.inHand > 0
        ? { kind: d.word.key === "heldOnCard" ? "held" : "taken", amount: d.inHand }
        : null,
  };
}

/** What the fields start with; 0: no field. Money due later only in a window opened by hand. */
export const fillOf = (sum: TakeSum, byHand: boolean) => ({
  rental: sum.rentalNow || (byHand ? sum.rentalLater : 0),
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
  /** Opened by staff, and nothing stored since: money due later is filled in. */
  byHand: boolean;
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
  byHand: true,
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
    case "read":
      if (e.round !== s.round || s.phase !== "reading") return s;
      // The order says what is there. Were the lost request to arrive after
      // this, its two numbers would no longer be the order's.
      if (e.sum)
        return { ...s, phase: "form", sum: e.sum, press: null, doubt: false, refusal: null };
      if (s.doubt) return { ...s, phase: "lost" };
      return { ...s, phase: "form", sum: e.page ?? null };
    case "send":
      return { ...s, phase: "sending", press: e.press, refusal: null };
    case "stored":
      if (!s.open || !e.left || nothingLeft(e.left)) return over(s);
      return { ...over(s), open: true, phase: "form", byHand: false, sum: e.left };
    case "refused": {
      const { reason } = e.refusal;
      if (stillInDoubt(reason, s.doubt))
        return { ...s, phase: "lost", doubt: true, refusal: e.refusal };
      if (!s.open) return over(s);
      if (orderChanged(reason))
        return {
          ...over(s),
          open: true,
          phase: "form",
          byHand: false,
          sum: e.left ?? numbersOf(e.refusal, s.sum),
          refusal: e.refusal,
        };
      return { ...s, phase: "form", doubt: false, again: false, refusal: e.refusal };
    }
    case "close":
      if (s.phase === "sending") return { ...s, open: false };
      if (s.doubt) return { ...s, open: false, phase: "lost" };
      return over(s);
  }
}
