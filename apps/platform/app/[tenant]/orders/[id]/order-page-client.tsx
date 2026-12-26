"use client";

import type { ChangeKind } from "@/components/order/change-dialogs";
import { OrderPageView } from "@/components/order/order-page-view";
import { DepositPapers, paperUnder } from "@/components/papers/order-papers";
import { isPilotHidden } from "@/lib/pilot-hide";
import { useOrderPage, type OrderPageProps } from "./use-order-page";

const changeKinds: Record<string, ChangeKind> = {
  return: "return",
  extend: "extend",
  swap: "swap",
  change_dates: "change_dates",
  edit_return_time: "edit_return_time",
  change_late_charge: "change_late_charge",
  return_early: "return_early",
  assign_unit: "assign_unit",
};

/**
 * The order page (Phase 3 stage 9): OrderPageView laid out from the read,
 * each press sent on to what useOrderPage() does with it. Priced changes open
 * ChangeDialogs (components/order/change-dialogs.tsx).
 */
export function OrderPageClient(props: OrderPageProps) {
  const { slug, read, order, chargeBikes, customerProfile, depositSources, papers } = props;
  const page = useOrderPage(props);
  return (
    <>
      <OrderPageView
        order={order}
        now={page.now}
        timeStepMinutes={page.timeStep}
        pending={page.pending}
        otherOrders={page.others}
        orderHref={(id) => `/${slug}/orders/${id}`}
        customerProfile={customerProfile}
        paperUnder={paperUnder(slug, papers)}
        depositPapers={<DepositPapers slug={slug} papers={papers} />}
        depositHeld={page.depositHeld}
        agreement={page.agreementCard}
        removal={page.removal}
        linesNote={page.linesNote}
        banner={page.banner}
        rentalBelow={page.rentalBelow}
        asideEnd={page.history}
        handlers={{
          onMainAction: (main) => {
            switch (main.action) {
              case "confirm":
                return page.confirm();
              case "reserve":
                return page.reserve();
              case "pick_up":
                return page.openPickUp(main.rentalId);
              case "return": {
                const out = order.rentals.find(
                  (r) => r.stage === "out" && (!main.rentalId || r.id === main.rentalId),
                );
                return page.openChange({ kind: "return", rentalId: out?.id ?? null });
              }
              case "archive":
                return page.openDialog({ kind: "confirm", step: "archive" });
              case "restore":
                return page.openDialog({ kind: "confirm", step: "restore" });
            }
          },
          onMoreAction: (action) => {
            switch (action) {
              case "take_payment":
                return page.openTake?.();
              case "refund":
                return page.openDialog({ kind: "refund" });
              case "add_products":
                return page.openChange({ kind: "add_products", rentalId: null });
              case "coupon":
                if (isPilotHidden("coupons")) return;
                return page.openChange({ kind: "coupon", rentalId: null });
              case "unreserve":
              case "archive":
              case "unarchive":
                return page.openDialog({ kind: "confirm", step: action });
              case "revert":
                return page.openDialog({ kind: "revert" });
            }
          },
          onRentalAction: (rentalId, action) => {
            if (action === "pick_up")
              return page.openPickUp(rentalId);
            const kind = changeKinds[action];
            if (kind) page.openChange({ kind, rentalId });
          },
          onCancel: page.cancel,
          onTakePayment: page.openTake,
          // An archived order takes no refund and no deposit: unarchive it first.
          onRefund:
            read.may.refund && order.status !== "archived"
              ? () => page.openDialog({ kind: "refund" })
              : undefined,
          onKeep: read.may.write_off_credit
            ? () => page.openDialog({ kind: "write_off" })
            : undefined,
          onSettleDeposit:
            depositSources.length > 0 && order.status !== "archived"
              ? (rentalId) => page.openDialog({ kind: "deposit_settle", rentalId })
              : undefined,
          // The pencil: for those who may change a price, on an order that is
          // neither canceled nor archived (the database refuses the rest).
          onEditDeposit:
            read.may.change_price &&
            order.status !== "archived" &&
            order.status !== "canceled"
              ? () => page.openDialog({ kind: "deposit_pencil" })
              : undefined,
          onAddCharge:
            chargeBikes.length > 0 ? () => page.openDialog({ kind: "add_charge" }) : undefined,
          onRemoveCharge:
            read.order.status === "booked"
              ? (chargeId) => page.openDialog({ kind: "remove_charge", chargeId })
              : undefined,
          onKeepFromDeposit:
            depositSources.length > 0 && order.status !== "archived"
              ? (keep) => page.openDialog({ kind: "deposit_settle", rentalId: "", keep })
              : undefined,
          onAddCustomer: page.openAddCustomer,
          onOtherOrdersOpen: page.readOthers,
        }}
      />
      {page.windows}
    </>
  );
}
