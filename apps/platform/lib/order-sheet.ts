/**
 * The new order page's logic (one-order-page plan, sections 2, 13 and 15,
 * piece J1): the one main button, what the dots hold, the sum and which lines
 * show. No screen and no words here; the parts in components/order/sheet say
 * them. Pure, so every row of the plan's table is a test.
 *
 * Money: every number is one the page's read already has. The rental's open
 * part is order_money's; the deposit's "to pay" is the database's `due`
 * (order_deposits(), passed on by order_money_core() as `deposit_due`).
 * Neither is worked out a second time; "To pay" is the two added up.
 *
 * What can be used: an item is in the menu only while the database would take
 * it. So a held order is never offered "Back to draft" (unreserve_order()
 * takes a reserved one only), a reserved one no "Add a discount"
 * (swap_order_coupon() takes a draft or a hold), and no online order goes back
 * to a draft.
 */
import { isOnlineChannel, isOnlineHold } from "./order-refusals";
import type {
  ChargeName,
  ChargeView,
  DepositSumView,
  LineView,
  OrderView,
  RentalActionKey,
  RentalView,
} from "./order-view";
import { datesEditable } from "./order-view";

/** What this member may do (order_view()'s `may`; `keep_deposit`: whoever works with orders, as record_deposit() asks). */
export type SheetMay = {
  refund: boolean;
  revert: boolean;
  archive: boolean;
  change_price: boolean;
  write_off_credit: boolean;
  keep_deposit: boolean;
};

export type SheetInput = {
  order: OrderView;
  may: SheetMay;
  /** Deposit money the shop still has (depositSourcesOf()); a card hold is none. */
  depositHeld: number;
  now: Date;
  /** The pilot switch's "coupons". */
  couponsHidden?: boolean;
};

// ------------------------------------------------------------ the main button

export type SheetMain =
  /** A draft; `confirm` is the same word on a hold, another function behind it. */
  | { action: "reserve" }
  | { action: "confirm" }
  /** `notPaid`: rental and deposit still open, said on the button. */
  | { action: "pick_up"; rentalId: string; productName: string | null; notPaid: number }
  | { action: "return"; rentalId: string; productName: string | null }
  | { action: "take_payment"; amount: number }
  /** Today's window, opened from this charge: what is open on it, at most what is in hand. */
  | { action: "keep_deposit"; amount: number; chargeId: string }
  | { action: "give_back"; amount: number }
  | { action: "refund"; amount: number };

/** YYYY-MM-DD in the shop's time zone. */
function dayIn(at: string | Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(typeof at === "string" ? new Date(at) : at);
}

const live = (order: OrderView) => order.rentals.filter((r) => r.stage !== "canceled");
const closed = (order: OrderView) => ["canceled", "archived", "requested"].includes(order.status);
const dueBack = (r: RentalView, { order, now }: SheetInput) =>
  dayIn(r.returnAt, order.timeZone) <= dayIn(now, order.timeZone);

/** Rental open now and the deposit's "to pay": the page's largest number. */
export const toPay = (order: OrderView) => order.payments.dueNow + (order.depositSum?.due ?? 0);

/** Deposit money that can go back now: never more than the shop has, or than is no longer asked. */
const toGiveBack = ({ order, depositHeld }: SheetInput) =>
  order.depositSum ? Math.min(depositHeld, order.depositSum.toGiveBack) : 0;

/**
 * The oldest charge with money open, a later day's too: a deposit isn't given
 * back over one. Oldest by the day it is due, as the ledger pays them.
 */
const oldestOpen = (order: OrderView): ChargeView | null =>
  order.charges
    .filter((c) => leftOf(c) > 0)
    .sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt))[0] ?? null;

/** With several bikes a step names the one it is about. */
function named(order: OrderView, r: RentalView) {
  return { rentalId: r.id, productName: live(order).length > 1 ? r.productName : null };
}

export function sheetMain(input: SheetInput): SheetMain | null {
  const { order, may } = input;
  if (order.status === "archived" || order.status === "requested") return null;
  if (order.status === "draft") return { action: "reserve" };
  // A customer's own unpaid hold: the payment confirms it, not the team.
  if (order.status === "held") return isOnlineHold(order) ? null : { action: "confirm" };

  const refund: SheetMain | null =
    order.payments.credit > 0 && may.refund ? { action: "refund", amount: order.payments.credit } : null;
  const back = toGiveBack(input);
  const giveBack: SheetMain | null = back > 0 ? { action: "give_back", amount: back } : null;
  if (order.status === "canceled" || order.status === "returned") {
    const charge = oldestOpen(order);
    if (charge && input.depositHeld > 0 && may.keep_deposit)
      return {
        action: "keep_deposit", amount: Math.min(leftOf(charge), input.depositHeld), chargeId: charge.id,
      };
    const owed = toPay(order) || (back > 0 ? order.payments.dueLater : 0);
    if (owed > 0) return { action: "take_payment", amount: owed };
    return order.status === "canceled" ? (refund ?? giveBack) : (giveBack ?? refund);
  }

  const open = toPay(order);
  const pay: SheetMain | null = open > 0 ? { action: "take_payment", amount: open } : null;

  // The bike due back first; then money; then the next hand-over.
  const out = live(order)
    .filter((r) => r.stage === "out")
    .sort((a, b) => Date.parse(a.returnAt) - Date.parse(b.returnAt))[0];
  const reserved = live(order).find((r) => r.stage === "reserved");
  if (out && dueBack(out, input)) return { action: "return", ...named(order, out) };
  if (out && pay) return pay;
  if (reserved) return { action: "pick_up", ...named(order, reserved), notPaid: open };
  return out ? { action: "return", ...named(order, out) } : pay;
}

// ------------------------------------------------------------ the dots

export type SheetMenuItem =
  | {
      action:
        | "hold" | "save_draft" | "coupon" | "unreserve" | "take_payment" | "refund"
        | "restore" | "archive" | "unarchive" | "cancel_order";
    }
  | { action: "return" | "return_early"; rentalId: string }
  | { action: "give_back"; amount: number }
  | { action: "revert"; step: "pickup" | "return" | "both" };

export function sheetMenu(input: SheetInput): SheetMenuItem[] {
  const { order, may } = input;
  const main = sheetMain(input);
  const rentals = live(order);
  const online = isOnlineHold(order);
  const items: SheetMenuItem[] = [];

  if (order.status === "draft") items.push({ action: "hold" });
  if ((order.status === "draft" || (order.status === "held" && !online)) && !input.couponsHidden)
    items.push({ action: "coupon" });
  if (order.status === "reserved" && !isOnlineChannel(order.channel)) items.push({ action: "unreserve" });

  if (!closed(order)) {
    // One bike: its steps are here. Several: words on each one's line.
    const only = rentals.length === 1 && rentals[0].stage === "out" ? rentals[0] : null;
    if (only && main?.action !== "return") items.push({ action: "return", rentalId: only.id });
    if (only && canReturnEarly(only, input)) items.push({ action: "return_early", rentalId: only.id });
    const out = rentals.some((r) => r.stage === "out");
    const back = rentals.some((r) => r.stage === "returned");
    if (may.revert && (out || back))
      items.push({ action: "revert", step: out && back ? "both" : out ? "pickup" : "return" });
    // Nothing is open, so the sum doesn't offer it: a deposit by hand, or a hold again.
    if (out && !takesPayment(order)) items.push({ action: "take_payment" });
  }
  // Without keeping any of it first: the button says Keep or Take payment.
  const back = toGiveBack(input);
  if ((order.status === "returned" || order.status === "canceled") && back > 0 && main?.action !== "give_back")
    items.push({ action: "give_back", amount: back });
  if (order.status === "returned" && may.archive && nothingLeft(input)) items.push({ action: "archive" });
  if (order.status === "archived" && may.archive) items.push({ action: "unarchive" });
  if (order.status === "canceled" && !isOnlineChannel(order.channel)) items.push({ action: "restore" });
  if (order.payments.paid > 0 && may.refund && order.status !== "archived" && main?.action !== "refund")
    items.push({ action: "refund" });
  if (!closed(order) && order.status !== "returned" && !rentals.some((r) => r.stage === "out"))
    items.push({ action: "cancel_order" });
  return items;
}

/** return_early() answers not_early from the planned end on; on the day itself Return does it. */
const canReturnEarly = (r: RentalView, input: SheetInput) =>
  r.actions.some((a) => a.action === "return_early" && !a.disabledReason) && !dueBack(r, input);

/** archive_core(): no credit, nothing open, no deposit in hand and no card hold. */
function nothingLeft({ order, depositHeld }: SheetInput) {
  const p = order.payments;
  return (
    p.credit === 0 && p.dueNow === 0 && p.dueLater === 0 &&
    depositHeld === 0 && (order.depositSum?.inHand ?? 0) === 0
  );
}

// ------------------------------------------------------------ not saved yet

export type UnsavedInput = {
  customer: boolean;
  products: number;
  /** The price shown is this order's, and nothing is being sent. */
  priced: boolean;
  /** What the free count lets through (saveState()). */
  can: boolean;
  short: number;
  couponsHidden: boolean;
};

export type UnsavedMain = {
  action: "reserve";
  /** How many are short where the shop overbooks: "Reserve, 1 short". */
  short: number;
  /** Why it is grey; null: it can be pressed. */
  waitsFor: "product" | "customer" | "free" | "price" | null;
};

export function unsavedSheet(form: UnsavedInput): { main: UnsavedMain; menu: SheetMenuItem[] } {
  const some = form.products > 0;
  const waitsFor = !some
    ? "product"
    : !form.customer
      ? "customer"
      : !form.can
        ? "free"
        : !form.priced
          ? "price"
          : null;
  const menu: SheetMenuItem[] = [];
  // A draft holds no bike, so it can be saved with too few free.
  if (some && form.priced && form.can) menu.push({ action: "hold" });
  if (some && form.priced) menu.push({ action: "save_draft" });
  if (some && !form.couponsHidden) menu.push({ action: "coupon" });
  return { main: { action: "reserve", short: form.can ? form.short : 0, waitsFor }, menu };
}

// ------------------------------------------------------------ the sum

export type SheetSum = {
  /** Null: no rental money on the order (a canceled one). */
  rental: {
    /** What is open now; nothing open: the rental's whole price, shown grey. */
    amount: number;
    open: boolean;
    /** Paid already of what is open; null: nothing. */
    paid: number | null;
    /** The one open charge, when it is a month or a change of its own. */
    name: ChargeName | null;
    /** A month whose day is past: since when. */
    since: string | null;
  } | null;
  /** What staff typed (damage, fuel): each a row, open or paid. */
  charges: { charge: ChargeView; amount: number; open: boolean }[];
  /** Due on a later day: not in "To pay". */
  later: { amount: number; at: string | null } | null;
  deposit: SheetDeposit | null;
  tooMuch: { amount: number; refund: boolean; keep: boolean } | null;
  /** The largest number on the page. */
  total: { kind: "to_pay" | "too_much" | "to_give_back"; amount: number };
  takePayment: boolean;
};

export type SheetDeposit = {
  /** To pay; nothing to pay: what the shop has, or what was asked, shown grey. */
  amount: number;
  open: boolean;
  word: DepositSumView["word"];
  /** The pencil's "Own amount". */
  own: boolean;
  /** "Asked ฿5,000 · ฿2,000 taken 20 Dec": only when the two differ and something is asked. */
  asked: { asked: number; taken: number; at: string | null } | null;
  /** Offered as a word, never a debt. */
  giveBack: number;
  edit: boolean;
};

/** Money the team can take: open now or on a later day. */
const takesPayment = (order: OrderView) =>
  (!closed(order) || order.status === "canceled") &&
  !isOnlineHold(order) &&
  (toPay(order) > 0 || order.payments.dueLater > 0);

const leftOf = (c: ChargeView) => (c.status.kind === "due" ? (c.status.left ?? c.total) : 0);

export function sheetSum(input: SheetInput): SheetSum {
  const { order, may, now } = input;
  const p = order.payments;
  const staff = order.charges.filter((c) => c.kind === "staff_charge" && c.status.kind !== "void");
  const charges = staff.map((charge) => {
    const open = leftOf(charge);
    return { charge, amount: open || charge.total, open: open > 0 };
  });

  // Rental: what is open now, less what staff typed (it is due when typed).
  const sumOf = (list: { amount: number; open: boolean }[]) =>
    list.reduce((sum, c) => sum + (c.open ? c.amount : 0), 0);
  const rentalOpen = Math.max(0, p.dueNow - sumOf(charges));
  const whole = order.totals.total - staff.reduce((sum, c) => sum + c.total, 0);
  const openNow = order.charges.filter(
    (c) => c.kind !== "staff_charge" && c.status.kind === "due" && Date.parse(c.dueAt) <= now.getTime(),
  );
  const one = openNow.length === 1 ? openNow[0] : null;
  const paid = openNow.reduce((sum, c) => sum + c.total - leftOf(c), 0);
  const late = openNow
    .filter((c) => c.name.kind === "month" && c.status.kind === "due" && c.status.when === "past")
    .map((c) => c.dueAt)
    .sort()[0];
  const next = order.charges
    .filter((c) => c.status.kind === "due" && Date.parse(c.dueAt) > now.getTime())
    .map((c) => c.dueAt)
    .sort()[0];

  const giveBack = toGiveBack(input);
  const tooMuch =
    p.credit > 0
      ? {
          amount: p.credit,
          refund: may.refund && order.status !== "archived",
          keep: may.write_off_credit && order.status !== "archived",
        }
      : null;
  const open = toPay(order);
  const ends = order.status === "returned" || order.status === "canceled";
  return {
    rental:
      rentalOpen > 0
        ? {
            amount: rentalOpen,
            open: true,
            paid: paid > 0 ? paid : null,
            name: one && one.name.kind !== "booking" ? one.name : null,
            since: late ?? null,
          }
        : whole !== 0
          ? { amount: whole, open: false, paid: null, name: null, since: null }
          : null,
    charges,
    later: p.dueLater > 0 ? { amount: p.dueLater, at: next ?? null } : null,
    deposit: depositRow(input, giveBack),
    tooMuch,
    total:
      open > 0
        ? { kind: "to_pay", amount: open }
        : tooMuch
          ? { kind: "too_much", amount: tooMuch.amount }
          : ends && giveBack > 0 && p.dueLater === 0
            ? { kind: "to_give_back", amount: giveBack }
            : { kind: "to_pay", amount: 0 },
    takePayment: takesPayment(order),
  };
}

function depositRow({ order, may }: SheetInput, giveBack: number): SheetDeposit | null {
  const d = order.depositSum;
  // Null: a database from before the deposit rule. Nothing is made up for it.
  if (!d || (closed(order) && d.word.key === "notNeeded")) return null;
  const taken = Math.max(d.covered, d.inHand);
  return {
    amount: d.due || d.inHand || d.asked,
    open: d.due > 0,
    word: d.word,
    own: d.mode === "own",
    asked: taken > 0 && d.asked > 0 && taken !== d.asked ? { asked: d.asked, taken, at: d.takenAt } : null,
    giveBack,
    edit: may.change_price && !closed(order),
  };
}

// ------------------------------------------------------------ the lines

export type SheetRow =
  | { kind: "line"; line: LineView }
  /** Months that are paid, or not due yet, in one line each. */
  | { kind: "months"; state: "paid" | "later"; months: number[]; amount: number };

export type SheetBike = {
  rental: RentalView;
  /** Its dates aren't the order's: said on the line. */
  ownDates: boolean;
  rows: SheetRow[];
  /** Words on the line: what is this bike's own and not said elsewhere. */
  words: RentalActionKey[];
  /** The plate opens the bike list. */
  assign: boolean;
};

export type SheetLines = {
  bikes: SheetBike[];
  loose: LineView[];
  /** Products can still be added. */
  search: boolean;
};

export function sheetLines(input: SheetInput): SheetLines {
  const { order } = input;
  const canceled = order.status === "canceled";
  // What staff typed is a row in the sum.
  const typed = new Set(order.charges.filter((c) => c.kind === "staff_charge").map((c) => c.id));
  const shown = (l: LineView) => (canceled || !l.void) && !typed.has(l.chargeId);
  const rentals = canceled ? order.rentals : live(order);
  const main = sheetMain(input);
  return {
    bikes: rentals.map((rental) => ({
      rental,
      ownDates:
        Date.parse(rental.pickupAt) !== Date.parse(order.firstPickupAt) ||
        Date.parse(rental.returnAt) !== Date.parse(order.lastReturnAt),
      rows: rowsOf(rental.lines.filter(shown), order, input.now),
      words: wordsOf(rental, input, main, rentals.length > 1),
      assign: rental.actions.some((a) => a.action === "assign_unit"),
    })),
    loose: order.looseLines.filter(shown),
    search:
      !closed(order) && order.status !== "returned" && !isOnlineHold(order),
  };
}

function rowsOf(lines: LineView[], order: OrderView, now: Date): SheetRow[] {
  const charge = new Map(order.charges.map((c) => [c.id, c]));
  const months = { paid: new Map<number, number>(), later: new Map<number, number>() };
  const rows: SheetRow[] = [];
  for (const line of lines) {
    const c = charge.get(line.chargeId);
    const state =
      c?.name.kind !== "month"
        ? null
        : c.status.kind === "paid"
          ? "paid"
          : c.status.kind === "due" && c.status.left === null && Date.parse(c.dueAt) > now.getTime()
            ? "later"
            : null;
    // A line that can be taken off keeps its own row, with its X.
    if (state === null || line.remove || line.void || c?.name.kind !== "month") {
      rows.push({ kind: "line", line });
      continue;
    }
    months[state].set(c.name.n, (months[state].get(c.name.n) ?? 0) + line.amount);
  }
  const fold = (state: "paid" | "later"): SheetRow[] =>
    months[state].size === 0
      ? []
      : [{
          kind: "months",
          state,
          months: [...months[state].keys()].sort((a, b) => a - b),
          amount: [...months[state].values()].reduce((a, b) => a + b, 0),
        }];
  return [...fold("paid"), ...rows, ...fold("later")];
}

/** Steps the head, the menu and the dates already offer for an order's only bike. */
const saidElsewhere: RentalActionKey[] = ["pick_up", "return", "return_early", "extend", "change_dates"];

function wordsOf(r: RentalView, input: SheetInput, main: SheetMain | null, several: boolean): RentalActionKey[] {
  return r.actions
    .filter((a) => !a.disabledReason && a.action !== "assign_unit")
    .filter((a) => a.action !== "return_early" || canReturnEarly(r, input))
    .filter((a) =>
      several
        ? !(main && "rentalId" in main && main.rentalId === r.id && main.action === a.action)
        : !saidElsewhere.includes(a.action),
    )
    .map((a) => a.action);
}

// ------------------------------------------------------------ the dates

/** The order's own dates, for its only bike; with several, each line has the words. */
export function sheetDates({ order }: SheetInput): { change: string | null; extend: string | null } {
  const rentals = live(order);
  const r = rentals.length === 1 ? rentals[0] : null;
  const has = (action: RentalActionKey) => r?.actions.some((a) => a.action === action && !a.disabledReason);
  return {
    change: r && datesEditable(r.stage) && has("change_dates") ? r.id : null,
    extend: r && has("extend") ? r.id : null,
  };
}
