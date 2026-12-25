/**
 * Pure rules of the order page's own dialogs (Phase 3 stage 9), kept apart
 * from the components so they can be tested: which deposit row a return or
 * a keep draws on, what "undo the last step" undoes, whether a hold has run
 * out on the shop's clock. Amounts are typed through lib/money.ts
 * (parseMoney).
 * Nothing here decides money: the ledger checks every amount it is sent.
 */
import type { OrderView, PaymentMethod, RentalView } from "./order-view";

/** The ledger rows the page reads (platform.payments). */
export type LedgerRow = {
  id: string;
  kind: string;
  method: PaymentMethod | null;
  amount: number;
  deposit_source_id: string | null;
  refunds_payment_id: string | null;
  received_at: string;
};

/** A deposit taken as money, with what is left of it to give back or keep. */
export type DepositSource = { id: string; amount: number; left: number; at: string };

/**
 * Each deposit_in with what returns (deposit_out) and keeps
 * (deposit_capture) have not drawn yet, oldest first; one fully drawn is
 * left out.
 */
export function depositSourcesOf(rows: readonly LedgerRow[]): DepositSource[] {
  return rows
    .filter((r) => r.kind === "deposit_in")
    .map((r) => {
      const drawn = rows
        .filter(
          (x) =>
            x.deposit_source_id === r.id &&
            (x.kind === "deposit_out" || x.kind === "deposit_capture"),
        )
        .reduce((sum, x) => sum + x.amount, 0);
      return { id: r.id, amount: r.amount, left: r.amount - drawn, at: r.received_at };
    })
    .filter((s) => s.left > 0)
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

/** What "Undo the last step" can undo on each rental: a pickup or a return. */
export type RevertChoice = {
  rentalId: string;
  productName: string;
  plate: string | null;
  step: "pickup" | "return";
};

export function revertChoices(rentals: readonly RentalView[]): RevertChoice[] {
  return rentals.flatMap((r): RevertChoice[] =>
    r.stage === "out" || r.stage === "returned"
      ? [
          {
            rentalId: r.id,
            productName: r.productName,
            plate: r.plate,
            step: r.stage === "out" ? "pickup" : "return",
          },
        ]
      : [],
  );
}

/**
 * Money came in after the hold ran out, and no vehicle is reserved again:
 * somebody looks whether it is still free. Said until the order is booked.
 */
export function moneyAfterHold(order: Pick<OrderView, "status" | "moneyAfterHoldAt">) {
  return (
    order.moneyAfterHoldAt !== null && ["held", "draft", "canceled"].includes(order.status)
  );
}

/**
 * Money taken for a draft pays for no vehicle yet: said above the amount,
 * and nothing is refused.
 */
export function nothingReserved(
  order: Pick<OrderView, "status">,
  kind: "payment" | "refund" | "deposit_in",
) {
  return order.status === "draft" && kind !== "refund";
}

/** A held order whose hold has run out by `now` (the server settles it on the next call). */
export function holdRanOut(order: Pick<OrderView, "status" | "holdExpiresAt">, now: Date) {
  return (
    order.status === "held" &&
    order.holdExpiresAt !== null &&
    Date.parse(order.holdExpiresAt) <= now.getTime()
  );
}
