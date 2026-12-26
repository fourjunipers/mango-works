"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@mango/db/platform-server";
import {
  orderCall,
  refused,
  type ActionResult,
  type Answer,
  type Db,
  type OrderFunction,
} from "@/lib/order-calls";
import {
  otherOrdersOf,
  readOrderView,
  readProductOrders,
} from "@/lib/order-data";
import type { OtherOrderView } from "@/lib/order-view";
import { orderViewFrom } from "@/lib/order-view-read";
import { checkRequest, withYes, type SentCheck } from "@/lib/handover-checks";
import { keepTheMoney } from "@/lib/keep-the-money";
import { requireMembership } from "@/lib/session";
import { chargeRequest, STAFF_TEXT_MAX, type TypedCharge } from "@/lib/staff-charges";
import { orderChanged, takeSumOf, type TakePress, type TakeSum } from "@/lib/take-money";

/**
 * The order page's actions that need no new price (Phase 3 stage 9):
 * confirm, pick up, revert, archive, unarchive, back to draft, restore,
 * cancel the order, and the ledger (money taken, refund, deposit, write-off).
 * Reserve and Hold of a draft price it again (issue 119), so they are in
 * ./change-actions.ts (previewReserve(), reserveOrHold()). Each runs as the signed-in member through the order
 * functions, which check the role and the staff permissions themselves;
 * the page offers only what order_view's `may` allows, and when a call is
 * refused anyway the refusal comes back as it was given. Priced changes
 * (return with a late charge, extend, swap, …) are in ./change-actions.ts.
 *
 * Nothing the browser sends is a price: an amount is what a member typed
 * for a payment, refund or deposit, which the ledger checks (overpayment,
 * refund_exceeds_payment, deposit_exceeded).
 */

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

type Base = { slug: string; orderId: string };

async function run(
  { slug, orderId }: Base,
  fn: OrderFunction,
  args: Record<string, unknown>,
  /** How the call is sent, where it may take more than one (withYes()). */
  sent: (
    call: (more?: Record<string, unknown>) => Promise<Answer>,
    db: Db,
    tenantId: string,
  ) => Promise<Answer> = (call) => call(),
): Promise<ActionResult> {
  if (!UUID.test(orderId)) return refused({ ok: false, reason: "not_found" });
  const { membership } = await requireMembership(slug);
  const db = await createClient();
  const answer = await sent(
    (more) => orderCall(db, fn, { p_tenant_id: membership.tenant.id, ...args, ...more }),
    db,
    membership.tenant.id,
  );
  revalidatePath(`/${slug}/orders/${orderId}`);
  if (!answer.ok) return refused(answer);
  return { ok: true };
}

const ids = (values: readonly string[] | null | undefined) =>
  values && values.every((v) => UUID.test(v)) ? [...values] : null;

/**
 * "Canceled" by email to a customer who booked on the shop's page, into the
 * outbox. `again`: the page said that the last one may have arrived.
 */
export async function sendCanceledMail(base: Base, again: boolean) {
  return run(base, "send_booking_canceled", {
    p_order_id: base.orderId,
    p_again: again === true,
  });
}

export async function confirmOrder(base: Base) {
  return run(base, "confirm_order", { p_order_id: base.orderId });
}

/**
 * `checks`: each vehicle's odometer and fuel (check-out PR 2); null: no vehicle to read.
 * `early`: staff said yes to handing over more than an hour before the start.
 */
export async function pickUp(
  base: Base,
  rentalIds: string[] | null,
  checks: SentCheck[] | null,
  early = false,
) {
  const asked = ids(rentalIds);
  const built =
    checks === null ? [] : Array.isArray(checks) ? checks.map((c) => checkRequest(c, true)) : [null];
  if ((checks !== null && built.length === 0) || built.includes(null))
    return refused({ ok: false, reason: "invalid_request" });
  const rentals =
    asked || early === true
      ? { ...(asked && { rental_ids: asked }), ...(early === true && { early: true }) }
      : null;
  if (!checks)
    return run(base, "pick_up", { p_order_id: base.orderId, p_request: rentals });
  return run(base, "pick_up", { p_order_id: base.orderId }, (call) =>
    withYes(checks, built as Record<string, unknown>[], (entries) =>
      call({ p_request: { ...rentals, checks: entries } }),
    ),
  );
}

export async function revertPickup(base: Base, rentalIds: string[] | null) {
  return run(base, "revert_pickup", {
    p_order_id: base.orderId,
    p_rental_ids: ids(rentalIds),
  });
}

export async function revertReturn(base: Base, rentalId: string) {
  if (!UUID.test(rentalId)) return refused({ ok: false, reason: "not_found" });
  return run(base, "revert_return", {
    p_order_id: base.orderId,
    p_rental_id: rentalId,
  });
}

/**
 * Correct reading (check-out PR 3): one record of a hand-over replaced, its
 * reading through the odometer's one writer. Owners and managers: the
 * database decides.
 */
export async function correctReading(base: Base, inspectionId: string, check: SentCheck) {
  const request = checkRequest(check, false);
  if (!UUID.test(inspectionId) || !request)
    return refused({ ok: false, reason: "invalid_request" });
  return run(
    base,
    "correct_check",
    { p_order_id: base.orderId, p_inspection_id: inspectionId },
    (call) => withYes([check], [request], ([p_request]) => call({ p_request })),
  );
}

/**
 * An extra charge a member typed (20270101002950): the amount is what they
 * typed, there is no price list. The database checks who may, the vehicle
 * and the amount; the note is in no log and no error.
 */
export async function addStaffCharge(base: Base, typed: TypedCharge) {
  const request = chargeRequest(typed);
  if (!request) return refused({ ok: false, reason: "invalid_request" });
  return run(base, "add_staff_charge", {
    p_request: { ...request, order_id: base.orderId },
  });
}

/** Takes an extra charge off again, with a reason, while no money is on it. */
export async function voidStaffCharge(base: Base, chargeId: string, why: string) {
  if (!UUID.test(chargeId) || typeof why !== "string" || [...why].length > STAFF_TEXT_MAX)
    return refused({ ok: false, reason: "invalid_request" });
  return run(base, "void_staff_charge", {
    p_request: { charge_id: chargeId, reason: why },
  });
}

export async function archiveOrder(base: Base) {
  return run(base, "archive_order", { p_order_id: base.orderId });
}

export async function unarchiveOrder(base: Base) {
  return run(base, "unarchive_order", { p_order_id: base.orderId });
}

export async function unreserveOrder(base: Base) {
  return run(base, "unreserve_order", { p_order_id: base.orderId });
}

export async function restoreOrder(base: Base) {
  return run(base, "restore_order", { p_order_id: base.orderId });
}

/**
 * No fixed "who" and "why" is asked: cancel_order() fills in its own. The
 * reason in the shop's own words goes along only when there is one.
 */
export async function cancelOrder(base: Base, note: string | null) {
  return run(base, "cancel_order", {
    p_order_id: base.orderId,
    ...(note ? { p_cancel_note: note } : {}),
  });
}

// ------------------------------------------------------------ the ledger

type Money = {
  /** Minor units, as the member typed them (parsed on the page). */
  amount: number;
  /** "terminal" is "Credit card", the bank's terminal: a payment or its refund. */
  method: "cash" | "transfer" | "terminal" | "other";
  note?: string | null;
  /** Made once per dialog: a double click or a retry is answered with the first. */
  idempotencyKey: string;
};

function moneyRequest(orderId: string, money: Money) {
  if (
    !Number.isSafeInteger(money.amount) ||
    money.amount <= 0 ||
    !["cash", "transfer", "terminal", "other"].includes(money.method) ||
    !UUID.test(money.idempotencyKey)
  )
    return null;
  const note = money.note?.trim();
  return {
    order_id: orderId,
    amount: money.amount,
    method: money.method,
    idempotency_key: money.idempotencyKey,
    ...(note ? { note: note.slice(0, 2000) } : {}),
  };
}

/**
 * The order's money for the payment window, read now. `handover`: opened
 * from the Pick up form, so the rental is due. Null: not to be read, or no
 * answer; it never throws, because it also follows money just stored.
 */
export async function readTakeSum(base: Base, handover: boolean): Promise<TakeSum | null> {
  if (!UUID.test(base.orderId)) return null;
  const { membership } = await requireMembership(base.slug);
  try {
    const read = await readOrderView(membership.tenant.id, base.orderId);
    if (!read.ok) return null;
    const now = new Date();
    return takeSumOf(orderViewFrom(read, now), now, handover === true);
  } catch {
    console.error("the payment window's numbers could not be read");
    return null;
  }
}

/** One part as take_order_money() takes it; undefined: not one. */
function takePart(part: TakePress["rental"]) {
  if (part === null) return null;
  if (!part || !Number.isSafeInteger(part.amount) || part.amount <= 0 || !UUID.test(part.key))
    return undefined;
  return { amount: part.amount, idempotency_key: part.key };
}

/**
 * The payment window's press: rental, deposit or both, stored whole or not
 * at all (platform.take_order_money(), 20270101003740). `shown` are the two
 * numbers staff saw, passed on as they are and never read again here: that
 * is how the database refuses a press from an old screen. `left` is the
 * order's money after it, or after a change by somebody else.
 */
export async function takeOrderMoney(
  base: Base,
  press: TakePress,
  handover: boolean,
): Promise<ActionResult<{ left: TakeSum | null }> & { left?: TakeSum | null }> {
  const rental = takePart(press.rental);
  const deposit = takePart(press.deposit);
  const { rentalOpen, depositDue } = press.shown ?? {};
  const whole = (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 0;
  if (
    rental === undefined ||
    deposit === undefined ||
    (!rental && !deposit) ||
    !["cash", "transfer", "terminal", "other"].includes(press.way) ||
    // The bank's terminal never holds a deposit.
    (deposit && press.way === "terminal") ||
    // None was to pay on the screen: it had no field for one.
    (deposit && depositDue === 0) ||
    !whole(rentalOpen) ||
    !whole(depositDue)
  )
    return refused({ ok: false, reason: "invalid_request" });
  const note = press.note?.trim();
  const answer = await run(base, "take_order_money", {
    p_request: {
      order_id: base.orderId,
      method: press.way,
      ...(note ? { note: note.slice(0, 2000) } : {}),
      ...(rental ? { rental } : {}),
      ...(deposit ? { deposit } : {}),
      shown: { rental_open: rentalOpen, deposit_due: depositDue },
    },
  });
  if (answer.ok) return { ok: true, left: await readTakeSum(base, handover) };
  return orderChanged(answer.refusal.reason)
    ? { ...answer, left: await readTakeSum(base, handover) }
    : answer;
}

/**
 * A refund of credit. `owedAgain` is what the dialog warned would become
 * owed again (issue 130: the amount above the order's credit, 0 when it
 * warned of nothing), always sent: record_refund() answers credit_changed,
 * with nothing written, when the refund would take more off paid charges.
 */
export async function refundCredit(
  base: Base,
  money: Money & { paymentId?: string | null; owedAgain?: number },
) {
  const request = moneyRequest(base.orderId, money);
  const owedAgain = money.owedAgain ?? 0;
  if (
    !request ||
    !Number.isSafeInteger(owedAgain) ||
    owedAgain < 0 ||
    // The terminal gives back a payment it took, and that one is named.
    (money.method === "terminal" && !(money.paymentId && UUID.test(money.paymentId)))
  )
    return refused({ ok: false, reason: "invalid_request" });
  return run(base, "record_refund", {
    p_refund: {
      ...request,
      ...(money.paymentId && UUID.test(money.paymentId)
        ? { payment_id: money.paymentId }
        : {}),
      owed_again: owedAgain,
    },
  });
}

/** Keep the money: what was paid too much, `shown` on the screen (lib/keep-the-money.ts). */
export async function writeOffCredit(base: Base, shown: number, note: string | null) {
  const text = note?.trim();
  return run(
    base,
    "write_off_credit",
    {
      p_order_id: base.orderId,
      ...(text ? { p_note: text.slice(0, 2000) } : {}),
    },
    (call, db, tenantId) =>
      keepTheMoney(
        shown,
        async () => {
          const { data } = await db.rpc("order_money", {
            p_tenant_id: tenantId,
            p_order_id: base.orderId,
          });
          const money = data as { ok?: boolean; credit?: number } | null;
          return money?.ok ? Number(money.credit) : null;
        },
        call,
      ),
  );
}

/** Takes a payment or a deposit back that was typed wrong; the database judges whether it still may be. */
export async function undoPayment(base: Base, paymentId: string, idempotencyKey: string) {
  if (!UUID.test(paymentId) || !UUID.test(idempotencyKey))
    return refused({ ok: false, reason: "invalid_request" });
  return run(base, "undo_payment", {
    p_request: { payment_id: paymentId, idempotency_key: idempotencyKey },
  });
}

/**
 * A deposit given back (deposit_out) or kept (deposit_capture, which becomes
 * a payment on the order's open charges). One is taken by takeOrderMoney();
 * a card hold is the provider's (Phase 7).
 */
export async function recordDeposit(
  base: Base,
  money: Money & {
    kind: "deposit_out" | "deposit_capture";
    sourceId?: string | null;
  },
) {
  const request = moneyRequest(base.orderId, money);
  if (!request) return refused({ ok: false, reason: "invalid_request" });
  if (
    !["deposit_out", "deposit_capture"].includes(money.kind) ||
    // The bank's terminal never holds a deposit.
    money.method === "terminal"
  )
    return refused({ ok: false, reason: "invalid_request" });
  if (!(money.sourceId && UUID.test(money.sourceId)))
    return refused({ ok: false, reason: "invalid_deposit" });
  const { method, ...rest } = request;
  return run(base, "record_deposit", {
    p_deposit: {
      ...rest,
      // Kept money changes no hands: record_deposit() refuses a method on it.
      ...(money.kind !== "deposit_capture" ? { method } : {}),
      kind: money.kind,
      deposit_source_id: money.sourceId,
    },
  });
}

// ------------------------------------------------------------ reads

/** The hover card: the rental's product's other orders over its dates. */
export async function otherOrders(
  base: Base,
  rentalId: string,
): Promise<OtherOrderView[]> {
  if (!UUID.test(base.orderId) || !UUID.test(rentalId)) return [];
  const { membership } = await requireMembership(base.slug);
  const read = await readOrderView(membership.tenant.id, base.orderId);
  if (!read.ok) return [];
  const rental = read.rentals.find((r) => r.id === rentalId);
  if (!rental) return [];
  return otherOrdersOf(
    await readProductOrders(
      membership.tenant.id,
      // The model the card's title names: the rental's current one (issue
      // 333, Q2), the booked one on a read without it.
      rental.current_product_id ?? rental.product_id,
      rental.starts_at,
      rental.ends_at,
      base.orderId,
    ),
  );
}
