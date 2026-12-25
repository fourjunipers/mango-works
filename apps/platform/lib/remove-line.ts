import type { CancelFigures, ShownCancel } from "./cancel-figures";
import { depositToGiveBack } from "./deposit-rule";
import type { ActionResult } from "./order-calls";
import type { OrderViewRead } from "./order-view-read";

/** What decides whether the X at the end of a line may take it off without a window. */
export type RemovalFacts = {
  figures: CancelFigures;
  /** Money is on the order or was: a payment, a deposit, a card hold, credit. */
  hadMoney: boolean;
  /** Staff typed an extra charge for the line, which stays when it goes. */
  staffCharge: boolean;
  /** The deposit the line itself asks for, its extras' included. */
  ownDeposit: number;
  /** What the charges priced again hold on no bike. */
  loose: { before: number; after: number };
};

/**
 * The one rule (one-order-page.md, 19.2; Mark, 25 Dec 2026): the line goes at
 * once when no money is on the order and nothing changes for what stays. The
 * deposit asked may fall by the line's own and by no more. In doubt: false,
 * and the window says what happens.
 */
export function goesAtOnce({ figures: f, hadMoney, staffCharge, ownDeposit, loose }: RemovalFacts): boolean {
  return (
    !hadMoney &&
    !staffCharge &&
    f.balance === f.total &&
    f.total <= f.before &&
    f.changed.length === 0 &&
    f.couponOff === null &&
    !f.taxChanged &&
    f.deposit.before - f.deposit.after === ownDeposit &&
    loose.before === loose.after
  );
}

/** Money of any kind, given back since or not. */
export function hadMoney(read: Pick<OrderViewRead, "money" | "payments" | "deposits">): boolean {
  return (
    read.payments.length > 0 ||
    read.deposits.taken.length > 0 ||
    Number(read.money.paid) !== 0 ||
    Number(read.money.credit) !== 0 ||
    read.money.charges.some((c) => c.status !== "void" && Number(c.allocated) !== 0)
  );
}

/** What the removal leaves to do, in the window's words. */
export type LeftBehind = {
  /** Charges typed by staff for the line: they stay. `removable`: no money is on them. */
  staffCharge: { count: number; amount: number; removable: boolean } | null;
  /** What goes back, as money: in hand beyond what is asked afterwards (depositToGiveBack()), never more than the money. */
  depositBack: number;
};

/** `gone`: the line and its extras; `asked`: the deposit asked once they are off. */
export function leftBehind(
  read: Pick<OrderViewRead, "charges" | "lines" | "money" | "deposits">,
  gone: readonly string[],
  asked: number,
): LeftBehind {
  const typed = new Set(read.charges.filter((c) => c.kind === "staff_charge").map((c) => c.id));
  const own = read.lines.filter((l) => !l.void && typed.has(l.charge_id) && l.rental_id && gone.includes(l.rental_id));
  // As Charges has it: what only the order's credit paid is freed by the removal.
  const paid = read.money.charges.some(
    (c) => own.some((l) => l.charge_id === c.charge_id) && Number(c.allocated) !== Number(c.from_credit),
  );
  const left = (mode: "charge" | "hold") =>
    read.deposits.taken.reduce((sum, t) => sum + (t.mode === mode ? Number(t.left) : 0), 0);
  const held = left("charge");
  return {
    staffCharge: own.length
      ? { count: own.length, amount: own.reduce((sum, l) => sum + Number(l.amount), 0), removable: !paid }
      : null,
    depositBack: Math.min(held, depositToGiveBack({ asked, inHand: held + left("hold") })),
  };
}

/** What the server answers before a line goes. */
export type RemovalPreview = { shown: ShownCancel; extras: string[]; atOnce: boolean } & LeftBehind;

/** New figures can't help: said on the page, not in the window. */
const NO_WINDOW = ["not_cancellable", "last_rental", "not_found", "not_allowed", "no_answer"];
/** Money came or the price moved between the two: the window has the new figures. */
const MOVED = ["total_changed", "charges_changed", "status_changed"];

/**
 * The X: priced first, and sent only when there is nothing to ask. `ask`:
 * nothing was sent, the window has to say what changes. A line that is
 * canceled already (pressed again after a lost answer) is gone, which is
 * what was wanted: no error.
 */
export async function removeAtOnce(
  preview: () => Promise<ActionResult<RemovalPreview>>,
  remove: (shown: ShownCancel) => Promise<ActionResult>,
): Promise<ActionResult<{ ask?: true }>> {
  const now = await preview();
  if (!now.ok) {
    const { reason } = now.refusal;
    if (reason === "rental_canceled") return { ok: true };
    return NO_WINDOW.includes(reason) ? now : { ok: true, ask: true };
  }
  if (!now.atOnce) return { ok: true, ask: true };
  const answer = await remove(now.shown);
  if (answer.ok || answer.refusal.reason === "rental_canceled") return { ok: true };
  return MOVED.includes(answer.refusal.reason) ? { ok: true, ask: true } : answer;
}
