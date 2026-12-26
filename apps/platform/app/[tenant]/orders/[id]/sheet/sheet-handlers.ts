import type { SheetHandlers } from "@/components/order/sheet/order-sheet-view";
import type { SheetInput } from "@/lib/order-sheet";
import type { useOrderPage } from "../use-order-page";

/** What of the page's behaviour a press needs (use-order-page.tsx). */
export type SheetPage = Pick<
  ReturnType<typeof useOrderPage>,
  | "confirm"
  | "reserve"
  | "openPickUp"
  | "openTake"
  | "openChange"
  | "openDialog"
  | "openAddCustomer"
>;

/**
 * The new order page's buttons, dots and words, each to today's window or
 * action. What is offered is decided by lib/order-sheet.ts; who may do it, as
 * on today's page (order-page-client.tsx).
 */
export function sheetHandlers({
  page,
  input,
  booked,
  chargeBikes,
  cancelOrder,
}: {
  page: SheetPage;
  input: SheetInput;
  /** The order is a booking: its extra charges can be taken off. */
  booked: boolean;
  /** How many vehicles an extra charge can be about. */
  chargeBikes: number;
  cancelOrder: () => void;
}): SheetHandlers {
  const { order, may, depositHeld } = input;
  const refund = () => page.openDialog({ kind: "refund" });
  const giveBack = (amount: number) =>
    page.openDialog({ kind: "deposit_settle", rentalId: "", giveBack: amount });
  const archived = order.status === "archived";
  const inHand = depositHeld > 0 && !archived;
  // The deposit stays until the last bike is back (Mark, 26 Dec 2026):
  // damage before that is charged and paid like any other money.
  const over = order.status === "returned" || order.status === "canceled";
  return {
    onMain: (main) => {
      switch (main.action) {
        case "reserve":
          return page.reserve();
        case "confirm":
          return page.confirm();
        case "pick_up":
          return page.openPickUp(main.rentalId);
        case "return":
          return page.openChange({ kind: "return", rentalId: main.rentalId });
        case "take_payment":
          return page.openTake?.();
        case "keep_deposit":
          return page.openDialog({
            kind: "deposit_settle",
            rentalId: "",
            keep: order.charges.find((c) => c.id === main.chargeId),
          });
        case "give_back":
          return giveBack(main.amount);
        case "refund":
          return refund();
      }
    },
    onMenu: (item) => {
      switch (item.action) {
        case "hold":
        case "coupon":
          return page.openChange({ kind: item.action, rentalId: null });
        case "return":
        case "return_early":
          return page.openChange({ kind: item.action, rentalId: item.rentalId });
        case "unreserve":
        case "restore":
        case "archive":
        case "unarchive":
          return page.openDialog({ kind: "confirm", step: item.action });
        case "revert":
          return page.openDialog({ kind: "revert" });
        case "take_payment":
          return page.openTake?.();
        case "refund":
          return refund();
        case "give_back":
          return giveBack(item.amount);
        case "cancel_order":
          return cancelOrder();
        // Only of an order that isn't saved yet: never in a saved one's dots.
        case "save_draft":
          return;
      }
    },
    onRentalAction: (rentalId, action) =>
      action === "pick_up"
        ? page.openPickUp(rentalId)
        : page.openChange({ kind: action, rentalId }),
    onAddCustomer: page.openAddCustomer,
    onTakePayment: page.openTake,
    onRefund: may.refund && !archived ? refund : undefined,
    onKeep: may.write_off_credit ? () => page.openDialog({ kind: "write_off" }) : undefined,
    onGiveBack: inHand ? () => giveBack(order.depositSum?.toGiveBack ?? 0) : undefined,
    onEditDeposit:
      may.change_price && !archived && order.status !== "canceled"
        ? () => page.openDialog({ kind: "deposit_pencil" })
        : undefined,
    onAddCharge: chargeBikes > 0 ? () => page.openDialog({ kind: "add_charge" }) : undefined,
    onRemoveCharge: booked
      ? (chargeId) => page.openDialog({ kind: "remove_charge", chargeId })
      : undefined,
    onKeepFromDeposit:
      inHand && over
        ? (keep) => page.openDialog({ kind: "deposit_settle", rentalId: "", keep })
        : undefined,
  };
}
