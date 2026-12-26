"use client";

import { useState } from "react";
import { CancelDialog } from "@/components/order/cancel-dialog";
import { OrderSheetView } from "@/components/order/sheet/order-sheet-view";
import { useSheetFormat } from "@/components/order/sheet/sheet-format";
import { DepositPapers, paperUnder } from "@/components/papers/order-papers";
import { holdUntil } from "@/lib/free-count";
import { sheetLines, type SheetInput } from "@/lib/order-sheet";
import { isPilotHidden } from "@/lib/pilot-hide";
import type { TabBarPosition } from "@/lib/preferences";
import { useOrderPage, type OrderPageProps } from "../use-order-page";
import { sheetHandlers } from "./sheet-handlers";
import { SheetSearch } from "./sheet-search";

/**
 * The new order page, working (one-order-page.md, piece J5): the sheet laid
 * out from the read, each press sent on to what useOrderPage() does with it,
 * as on today's page (order-page-client.tsx).
 */
export function OrderSheetClient({
  holdMinutes,
  tabBar,
  ...props
}: OrderPageProps & {
  /** The shop's hold time: a draft's "Hold until 15:40". */
  holdMinutes: number;
  /** Where the tab bar is on a phone: the button stands above it. */
  tabBar: TabBarPosition;
}) {
  const { slug, read, order, papers } = props;
  const page = useOrderPage(props, { depositOneWay: true });
  const [canceling, setCanceling] = useState(false);
  const f = useSheetFormat(order.currency, order.timeZone);
  const input: SheetInput = {
    order,
    // Whoever works with orders may keep a deposit, as record_deposit() has it.
    may: { ...read.may, keep_deposit: true },
    depositHeld: page.depositHeld,
    now: page.now,
    couponsHidden: isPilotHidden("coupons"),
  };
  const handlers = sheetHandlers({
    page,
    input,
    booked: read.order.status === "booked",
    chargeBikes: props.chargeBikes.length,
    cancelOrder: () => setCanceling(true),
  });
  const holdEnds = holdUntil(page.now, holdMinutes);
  return (
    <>
      <OrderSheetView
        input={input}
        handlers={handlers}
        holdEnds={
          f.date(holdEnds) === f.date(page.now.toISOString()) ? f.time(holdEnds) : f.when(holdEnds)
        }
        pending={page.pending}
        tabBar={tabBar}
        profile={props.customerProfile}
        search={
          sheetLines(input).search && (
            <SheetSearch
              slug={slug}
              order={order}
              onPick={(add) => page.openChange({ kind: "add_products", rentalId: null, initial: { add } })}
            />
          )
        }
        removal={page.removal}
        linesNote={page.linesNote}
        rentalBelow={page.rentalBelow}
        banner={page.banner}
        agreement={page.agreementCard}
        history={page.history}
        paperUnder={paperUnder(slug, papers)}
        depositPapers={<DepositPapers slug={slug} papers={papers} />}
      />
      <CancelDialog
        open={canceling}
        onClose={() => setCanceling(false)}
        number={order.number}
        freesBikes={order.rentals.some((r) => r.stage === "held" || r.stage === "reserved")}
        currency={order.currency}
        timeZone={order.timeZone}
        paid={order.payments.paid}
        deposit={page.depositHeld}
        holdOpen={order.deposits.some((d) => d.events.at(-1)?.type === "held")}
        mayRefund={handlers.onRefund !== undefined}
        mayKeep={handlers.onKeep !== undefined}
        pending={page.pending}
        onConfirm={(choice) => {
          if (page.cancel(choice)) setCanceling(false);
        }}
      />
      {page.windows}
    </>
  );
}
