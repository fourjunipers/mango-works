/**
 * The deposit rule on the page (one-order-page plan, section 13): what was
 * taken or held once is never due again; the deposit of an added or a dearer
 * bike is.
 *
 *   To pay for the deposit = Asked, less the larger of Covered and In hand.
 *
 * The database works the numbers out (order_deposits(): required_total,
 * covered, held, holds_open, due, mode; migration 20270101003740). Nothing
 * here works "to pay" out a second time for the order as it is: these are
 * the page's word for the numbers, the sentence a window says before a
 * change is stored, and the pencil's shares. That sentence needs the rule on
 * other figures than the order's: depositAfter() runs it on the parts the
 * database lists ("coverage"), and tests/db/deposit-rule.test.ts holds the
 * two to one answer on every row of 13.4. Pure, so they can be tested.
 */

/** The pencil's three choices (orders.deposit_mode). */
export type DepositMode = "bikes" | "own" | "none";

/** The four numbers of 13.1, in minor units, and the pencil's choice. */
export type DepositNumbers = {
  mode: DepositMode;
  asked: number;
  covered: number;
  inHand: number;
  /** To pay for the deposit, as the database says it. */
  due: number;
};

/** The deposit's state as a word (13.5). */
export type DepositWord =
  | { key: "noDeposit" }
  | { key: "notNeeded" }
  | { key: "notYetReceived" }
  /** Something was taken once; this much more is asked now. */
  | { key: "more"; amount: number; productName: string | null }
  | { key: "paid" }
  | { key: "heldOnCard" }
  | { key: "holdReleased" }
  | { key: "paidWithShop" }
  | { key: "refunded" }
  | { key: "keptPart"; kept: number; refunded: number }
  | { key: "kept" };

export type DepositWordInput = DepositNumbers & {
  /** Money the shop holds (deposit_in, what is left of it). */
  held: number;
  /** Card holds still open. */
  holdsOpen: number;
  /** Whether any deposit entry was ever written (and not undone). */
  taken: boolean;
  /** All that was kept of the deposits (deposit_capture). */
  kept: number;
  /** All that was given back as money (deposit_out). */
  refunded: number;
  /** The bike the extra is for, when the page can tell. */
  moreFor: string | null;
};

/**
 * One word for the deposit. What is still to pay comes first: a released or
 * run-out hold is never "to pay" (its `covered` stays), and after pickup an
 * unpaid deposit still is.
 */
export function depositWord(d: DepositWordInput): DepositWord {
  if (d.due > 0) {
    return d.covered > 0 || d.inHand > 0
      ? { key: "more", amount: d.due, productName: d.moreFor }
      : { key: "notYetReceived" };
  }
  if (d.asked > 0) {
    if (d.holdsOpen > 0 && d.held === 0) return { key: "heldOnCard" };
    if (d.inHand > 0) return { key: "paid" };
    // Nothing in hand and nothing to pay: a hold that ended while the bike
    // is out. Held once, never due again.
    return { key: "holdReleased" };
  }
  // Nothing is asked.
  if (d.inHand > 0)
    return d.holdsOpen > 0 && d.held === 0
      ? { key: "heldOnCard" }
      : { key: "paidWithShop" };
  if (d.taken) {
    if (d.kept > 0 && d.refunded > 0)
      return { key: "keptPart", kept: d.kept, refunded: d.refunded };
    if (d.kept > 0) return { key: "kept" };
    if (d.refunded > 0) return { key: "refunded" };
    return { key: "holdReleased" };
  }
  return d.mode === "none" ? { key: "noDeposit" } : { key: "notNeeded" };
}

/** What the page offers to give back: in hand beyond what is asked. Never a debt on any list. */
export const depositToGiveBack = (d: Pick<DepositNumbers, "asked" | "inHand">) =>
  Math.max(0, d.inHand - d.asked);

/** What a window says before a change is stored: "Deposit ฿5,000, ฿2,000 taken: ฿3,000 more to pay". */
export type DepositAfter = {
  /** "No deposit on this order": nothing else is said. */
  none: boolean;
  asked: number;
  /** The larger of covered and in hand. */
  taken: number;
  toPay: number;
};

/** order_deposits()'s "coverage": what covers any bike, and what only some. */
export type DepositCoverage = {
  /** Still in hand of what was asked for once: covers any bike. */
  firm: number;
  /** Ended holds and kept parts, in time order, each for the rentals named. */
  parts: {
    amount: number;
    rentals: string[];
    /** Money still in hand that was taken for the same bikes. */
    less: number;
  }[];
};

/** The order's numbers with what they are made of, for a change's sentence. */
export type DepositState = DepositNumbers & {
  /** What each rental asks now, by its id; one that asks nothing is left out. */
  asks: Record<string, number>;
  /** What the order asks itself (a fixed amount per order, a percentage). */
  orderOwn: number;
  /** Null on a read without it: then `covered` is taken as it stands. */
  coverage: DepositCoverage | null;
};

/** The part of order_deposits() this file reads (order_view() passes it on whole). */
export type DepositRead = {
  mode?: DepositMode;
  required: { rental_id: string; amount: number }[];
  order_required: number;
  required_total: number;
  covered?: number;
  due?: number;
  held?: number;
  holds_open?: number;
  coverage?: DepositCoverage;
};

/** Null on a database from before the rule: no window says a deposit sentence there. */
export function depositStateOf(d: DepositRead): DepositState | null {
  if (d.due === undefined || d.covered === undefined) return null;
  return {
    mode: d.mode ?? "bikes",
    asked: d.required_total,
    covered: d.covered,
    inHand: (d.held ?? 0) + (d.holds_open ?? 0),
    due: d.due,
    asks: Object.fromEntries(d.required.map((r) => [r.rental_id, r.amount])),
    orderOwn: d.order_required,
    coverage: d.coverage ?? null,
  };
}

/**
 * order_deposits()'s "covered", for what the bikes and the order would ask.
 * The order's own deposit (per order, a percentage) is no bike's: every part
 * covers it, also once its own bikes are back or taken off, while any bike is
 * out or reserved (once none is, the order asks 0 itself).
 */
export function coveredBy(
  coverage: DepositCoverage,
  asks: Record<string, number>,
  orderOwn: number,
): number {
  let fromParts = 0;
  for (const p of coverage.parts) {
    const most =
      p.rentals.reduce((sum, id) => sum + (asks[id] ?? 0), 0) + orderOwn - p.less;
    fromParts = Math.max(fromParts, Math.min(fromParts + p.amount, most));
  }
  return coverage.firm + fromParts;
}

/** What a change makes the order ask; what is left out stays as it is. */
export type DepositChange = {
  /** The pencil's choice after it. */
  mode?: DepositMode;
  /** What each rental on the order now asks after it, all of them. */
  asks?: Record<string, number>;
  /** What bikes that are added bring. */
  added?: number;
  /** What the order's own deposit grows by. */
  orderOwnMore?: number;
};

/**
 * The deposit after a change, by the database's own rule: what the window
 * shows is what the order page shows once the change is stored. An ended
 * hold covers a bike changed for a dearer one again up to all it ever
 * covered, not only up to what is asked now.
 */
export function depositAfter(now: DepositState, change: DepositChange): DepositAfter {
  if ((change.mode ?? now.mode) === "none")
    return { none: true, asked: 0, taken: 0, toPay: 0 };
  const asks = change.asks ?? now.asks;
  const orderOwn = now.orderOwn + (change.orderOwnMore ?? 0);
  const asked =
    Object.values(asks).reduce((a, b) => a + b, 0) + orderOwn + (change.added ?? 0);
  const covered = now.coverage ? coveredBy(now.coverage, asks, orderOwn) : now.covered;
  const taken = Math.max(covered, now.inHand);
  return { none: false, asked, taken, toPay: Math.max(0, asked - taken) };
}

/**
 * A bike change's "deposit_more", the number swap_rental_unit() adds to what
 * the rental asked: the new bike's deposit less the old one's, where each
 * bike has a deposit of its own ("Per vehicle"). Nothing under "No deposit",
 * under a fixed amount per order and under a percentage (case 10 of 13.4).
 * A cheaper bike takes off no more than the rental asks.
 */
export function swapDepositMore(input: {
  mode: DepositMode;
  /** The shop's setting is "Per vehicle". */
  perVehicle: boolean;
  /** The new bike's deposit less the old one's. */
  difference: number;
  /** What the rental asks now. */
  rentalAsks: number;
}): number {
  if (input.mode === "none" || !input.perVehicle) return 0;
  return Math.max(input.difference, -input.rentalAsks);
}

/**
 * The pencil's own amount shared over the bikes on the order, in proportion
 * to what each asks (`weights`; all 0: in equal parts). Whole minor units
 * that add up to `total` exactly: the parts are rounded down and what is
 * left goes, one unit each, to the bikes with the largest remainders (the
 * first of equals).
 */
export function shareDeposit(total: number, weights: readonly number[]): number[] {
  if (weights.length === 0) return [];
  if (!Number.isSafeInteger(total) || total < 0)
    throw new RangeError("shareDeposit(): a whole amount, 0 or more");
  const w = weights.some((x) => x > 0) ? weights.map((x) => Math.max(0, x)) : weights.map(() => 1);
  const sum = w.reduce((a, b) => a + b, 0);
  const T = BigInt(total);
  const S = BigInt(sum);
  const parts = w.map((x) => (T * BigInt(x)) / S);
  const rest = w.map((x, i) => ({ i, r: (T * BigInt(x)) % S }));
  let left = Number(T - parts.reduce((a, b) => a + b, BigInt(0)));
  rest.sort((a, b) => (a.r === b.r ? a.i - b.i : a.r > b.r ? -1 : 1));
  for (const { i } of rest) {
    if (left === 0) break;
    parts[i] += BigInt(1);
    left--;
  }
  return parts.map(Number);
}
