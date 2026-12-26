/**
 * The new order page's logic (one-order-page plan, sections 2, 13 and 15,
 * piece J1): the one main button, what the dots hold, the sum and which lines
 * show. No screen and no words here; the parts in components/order/sheet say
 * them. Pure, so every row of the plan's table is a test.
 *
 * Money: what is due now and what later is worked out in one place, takeSumOf()
 * and duesOf() (lib/take-money.ts): a rental is due at its own bike's pickup.
 * The deposit's "to pay" is the database's `due` (order_deposits(), passed on
 * by order_money_core() as `deposit_due`). "To pay" is the two, toPayNow().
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
import { duesOf, takeSumOf, toPayNow } from "./take-money";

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
  /** `notPaid`: what is due at this bike's pickup and the deposit still open, however long before it. */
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

/** What is due now and later, worked out in one place (lib/take-money.ts). */
const sumNow = ({ order, now }: SheetInput) => takeSumOf(order, now);

const ends = (order: OrderView) => order.status === "returned" || order.status === "canceled";

/**
 * The first charge with money open, a later day's too: the one the ledger pays
 * next (`dues` stand in its order).
 */
const oldestOpen = (order: OrderView) => order.payments.dues.find((d) => d.open > 0) ?? null;

/**
 * Deposit money that can go back now: never more than the shop has, or than is
 * no longer asked. Once the rental is over: only when no charge is open.
 */
const toGiveBack = ({ order, depositHeld }: SheetInput) =>
  !order.depositSum || (ends(order) && oldestOpen(order)) ? 0 : Math.min(depositHeld, order.depositSum.toGiveBack);

/** With several bikes a step names the one it is about. */
function named(order: OrderView, r: RentalView) {
  return { rentalId: r.id, productName: live(order).length > 1 ? r.productName : null };
}

export function sheetMain(input: SheetInput): SheetMain | null {
  const { order, may } = input;
  if (order.status === "archived" || order.status === "requested") return null;
  if (order.status === "draft") return { action: "reserve" };
  // A customer's unpaid online hold: the payment confirms it, not the team.
  if (order.status === "held") return isOnlineChannel(order.channel) ? null : { action: "confirm" };

  const refund: SheetMain | null =
    order.payments.credit > 0 && may.refund ? { action: "refund", amount: order.payments.credit } : null;
  const back = toGiveBack(input);
  const giveBack: SheetMain | null = back > 0 ? { action: "give_back", amount: back } : null;
  const sum = sumNow(input);
  if (ends(order)) {
    const charge = oldestOpen(order);
    if (charge && input.depositHeld > 0 && may.keep_deposit)
      return {
        action: "keep_deposit", amount: Math.min(charge.open, input.depositHeld), chargeId: charge.chargeId,
      };
    const owed = toPayNow(sum) || sum.rentalLater;
    if (owed > 0) return { action: "take_payment", amount: owed };
    return order.status === "canceled" ? (refund ?? giveBack) : (giveBack ?? refund);
  }

  const open = toPayNow(sum);
  const pay: SheetMain | null = open > 0 ? { action: "take_payment", amount: open } : null;

  // The bike due back first; then money; then the next hand-over.
  const out = live(order)
    .filter((r) => r.stage === "out")
    .sort((a, b) => Date.parse(a.returnAt) - Date.parse(b.returnAt))[0];
  // The next pickup, the one takeSumOf() counts for a hand-over.
  const reserved = live(order)
    .filter((r) => r.stage === "reserved")
    .sort((a, b) => Date.parse(a.pickupAt) - Date.parse(b.pickupAt))[0];
  if (out && dueBack(out, input)) return { action: "return", ...named(order, out) };
  if (out && pay) return pay;
  if (reserved)
    return { action: "pick_up", ...named(order, reserved), notPaid: toPayNow(takeSumOf(order, input.now, true)) };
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
  const items: SheetMenuItem[] = [];

  if (order.status === "draft") items.push({ action: "hold" });
  if ((order.status === "draft" || (order.status === "held" && !isOnlineChannel(order.channel))) && !input.couponsHidden)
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
    if (out && !takesPayment(input)) items.push({ action: "take_payment" });
  }
  // Nothing is open and a refund comes first: the button is that.
  const back = toGiveBack(input);
  if (ends(order) && back > 0 && main?.action !== "give_back")
    items.push({ action: "give_back", amount: back });
  if (order.status === "returned" && may.archive && nothingLeft(input)) items.push({ action: "archive" });
  if (order.status === "archived" && may.archive) items.push({ action: "unarchive" });
  // restore_order() takes no online order, and none whose hold ran out.
  if (order.status === "canceled" && !isOnlineChannel(order.channel) && order.cancel?.reason !== "expired") items.push({ action: "restore" });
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
function nothingLeft(input: SheetInput) {
  const { order, depositHeld } = input;
  const p = order.payments;
  return (
    p.credit === 0 && sumNow(input).shown.rentalOpen === 0 &&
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
  /** Null: no rental money on the order (a canceled one). Paid: neither `open` nor `later`. */
  rental: {
    /** What is open now; nothing now: what is due later; nothing at all: the whole price. */
    amount: number;
    /** Due now: counts in "To pay". */
    open: boolean;
    /** What was really paid of a rental that is still open; null: nothing. */
    paid: number | null;
    /** Nothing is due now: the next sum with its day; `more`: others follow. */
    later: { amount: number; at: string; more: boolean } | null;
    /** The one open charge, when it is a month or a change of its own. */
    name: ChargeName | null;
    /** A month whose day is past: since when. */
    since: string | null;
  } | null;
  /** What staff typed (damage, fuel): each a row. `dueAt`: open, but only then. */
  charges: { charge: ChargeView; amount: number; open: boolean; dueAt: string | null }[];
  /** Rental due on a later day, beside some that is due now: not in "To pay". */
  later: { amount: number; at: string } | null;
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
const takesPayment = (input: SheetInput) =>
  (!closed(input.order) || input.order.status === "canceled") &&
  !isOnlineHold(input.order) &&
  (toPayNow(sumNow(input)) > 0 || sumNow(input).rentalLater > 0);

const iso = (ms: number) => new Date(ms).toISOString();

export function sheetSum(input: SheetInput): SheetSum {
  const { order, may, now } = input;
  const p = order.payments;
  const sum = sumNow(input);
  const dues = duesOf(order, now);
  const staff = order.charges.filter((c) => c.kind === "staff_charge" && c.status.kind !== "void");
  const charges = staff.map((charge) => {
    const due = dues.find((d) => d.chargeId === charge.id && d.open > 0);
    return {
      charge,
      amount: due?.open ?? charge.total,
      open: due?.isNow ?? false,
      dueAt: due && !due.isNow ? iso(due.at) : null,
    };
  });

  // Rental: the order's sums, less what stands in a row of its own.
  const added = (list: { amount: number }[]) => list.reduce((all, c) => all + c.amount, 0);
  const typed = new Set(staff.map((c) => c.id));
  const own = dues.filter((d) => !typed.has(d.chargeId));
  const rentalNow = Math.max(0, sum.rentalNow - added(charges.filter((c) => c.open)));
  const rentalLater = Math.max(0, sum.rentalLater - added(charges.filter((c) => c.dueAt)));
  const whole = order.totals.total - staff.reduce((all, c) => all + c.total, 0);

  // Money that came in, less what it settled of the rows above; never what a credit covered.
  const settled = (list: { open: number; total: number }[]) => list.reduce((all, d) => all + d.total - d.open, 0);
  const paid = Math.min(settled(own), sum.paid - settled(dues.filter((d) => typed.has(d.chargeId))));

  const nameOf = (d: { chargeId: string }) => order.charges.find((c) => c.id === d.chargeId)?.name ?? null;
  const openNow = own.filter((d) => d.isNow && d.open > 0);
  const name = openNow.length === 1 ? nameOf(openNow[0]) : null;
  const late = openNow
    .filter((d) => nameOf(d)?.kind === "month" && dayIn(iso(d.at), order.timeZone) < dayIn(now, order.timeZone))
    .map((d) => d.at);
  const waits = own.filter((d) => !d.isNow && d.open > 0);
  const nextAt = Math.min(...waits.map((d) => d.at));
  const next =
    rentalLater > 0 && waits.length > 0
      ? {
          amount: Math.min(rentalLater, waits.reduce((all, d) => all + (d.at === nextAt ? d.open : 0), 0)),
          at: iso(nextAt),
          more: waits.some((d) => d.at !== nextAt),
        }
      : null;

  const giveBack = toGiveBack(input);
  const tooMuch =
    p.credit > 0
      ? {
          amount: p.credit,
          refund: may.refund && order.status !== "archived",
          keep: may.write_off_credit && order.status !== "archived",
        }
      : null;
  const open = toPayNow(sum);
  return {
    rental:
      rentalNow > 0 || next
        ? {
            amount: rentalNow || rentalLater,
            open: rentalNow > 0,
            paid: paid > 0 ? paid : null,
            later: rentalNow > 0 ? null : next,
            name: rentalNow > 0 && name?.kind !== "booking" ? name : null,
            since: late.length > 0 ? iso(Math.min(...late)) : null,
          }
        : whole !== 0
          ? { amount: whole, open: false, paid: null, later: null, name: null, since: null }
          : null,
    charges,
    later: rentalNow > 0 && next ? { amount: rentalLater, at: next.at } : null,
    deposit: depositRow(input, giveBack),
    tooMuch,
    total:
      open > 0
        ? { kind: "to_pay", amount: open }
        : tooMuch
          ? { kind: "too_much", amount: tooMuch.amount }
          : ends(order) && giveBack > 0
            ? { kind: "to_give_back", amount: giveBack }
            : { kind: "to_pay", amount: 0 },
    takePayment: takesPayment(input),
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
  const later = new Set(
    duesOf(order, input.now).filter((d) => !d.isNow && d.open === d.total).map((d) => d.chargeId),
  );
  return {
    bikes: rentals.map((rental) => ({
      rental,
      ownDates:
        Date.parse(rental.pickupAt) !== Date.parse(order.firstPickupAt) ||
        Date.parse(rental.returnAt) !== Date.parse(order.lastReturnAt),
      rows: rowsOf(rental.lines.filter(shown), order, later),
      words: wordsOf(rental, input, main, rentals.length > 1),
      assign: rental.actions.some((a) => a.action === "assign_unit"),
    })),
    loose: order.looseLines.filter(shown),
    search:
      !closed(order) && order.status !== "returned" && !isOnlineHold(order),
  };
}

function rowsOf(lines: LineView[], order: OrderView, later: ReadonlySet<string>): SheetRow[] {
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
          : later.has(c.id)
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
