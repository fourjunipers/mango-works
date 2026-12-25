/**
 * The deposit rule on the page (one-order-page plan, section 13): what was
 * taken or held once is never due again; the deposit of an added or a dearer
 * bike is.
 *
 *   To pay for the deposit = Asked, less the larger of Covered and In hand.
 *
 * The database works the numbers out (order_deposits(): required_total,
 * covered, held, holds_open, due, mode; migration 20270101003730). Nothing
 * here works "to pay" out a second time for the order as it is: these are
 * the page's word for the numbers, the sentence a window says before a
 * change is stored, and the pencil's shares. Pure, so they can be tested.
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

/**
 * The deposit after a change that makes the order ask `more` (below 0: less).
 * The same rule as the database's, on its numbers: what the window shows is
 * what the order page shows once the change is stored.
 */
export function depositAfter(now: DepositNumbers, more: number): DepositAfter {
  if (now.mode === "none")
    return { none: true, asked: 0, taken: 0, toPay: 0 };
  const asked = Math.max(0, now.asked + more);
  const taken = Math.max(now.covered, now.inHand);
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
