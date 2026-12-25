"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { usePersonName } from "@/components/person-name";
import type {
  CancelView,
  ChargeView,
  MainAction,
  MoreActionKey,
  OrderView,
  RentalView,
  OtherOrderView,
  RentalActionKey,
} from "@/lib/order-view";
import { OrderCard } from "./bits";
import {
  CancelDialog,
  type CancelChoice,
  type CancelTarget,
} from "./cancel-dialog";
import { CustomerCard, type CustomerCardProfile } from "./customer-card";
import { DepositCard } from "./deposit-card";
import { DepositSum } from "./deposit-sum";
import { useOrderFormat } from "./format";
import { OrderHeader } from "./order-header";
import { OrderLines, type LineDateEdit } from "./order-lines";
import { OtherOrdersHoverCard } from "./other-orders";
import { ChargesCard, PaymentsCard } from "./payments-card";
import { TotalsCard } from "./totals-card";

/** The line under the header on a canceled order: who, when, why, and the credit left. */
export function CanceledNotice({
  cancel,
  currency,
  timeZone,
}: {
  cancel: CancelView;
  currency: string;
  timeZone: string;
}) {
  const t = useTranslations("OrderPage.canceled");
  const recordedBy = usePersonName()(cancel.recordedBy);
  const f = useOrderFormat(currency, timeZone);
  return (
    <p
      role="status"
      className="mb-4 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
    >
      {t("banner", {
        time: f.when(cancel.at),
        who: t(`who.${cancel.by}`),
        reason: t(`reason.${cancel.reason}`),
      })}
      {cancel.note && ` (${cancel.note})`}
      {recordedBy && ` ${t("recordedBy", { name: recordedBy })}`}
      {cancel.credit > 0 &&
        ` ${t("credit", { amount: f.money(cancel.credit) })}`}
    </p>
  );
}

export type OrderPageHandlers = {
  onMainAction?: (main: MainAction) => void;
  onMoreAction?: (action: Exclude<MoreActionKey, "cancel_order">) => void;
  onRentalAction?: (
    rentalId: string,
    action: Exclude<RentalActionKey, "cancel_rental">,
  ) => void;
  onCancel?: (
    target: { rentalId: string | null },
    choice: CancelChoice | null,
    /** False: not sent (another call is on its way); the dialog stays. */
  ) => boolean;
  onTakePayment?: () => void;
  onRefund?: () => void;
  onTakeDeposit?: (rentalId: string) => void;
  onTakeDepositTopUp?: (rentalId: string) => void;
  onSettleDeposit?: (rentalId: string) => void;
  /** The deposit's pencil; given only to those who may change a price. */
  onEditDeposit?: () => void;
  onOtherOrdersOpen?: (rentalId: string) => void;
  /** Extra charges typed by staff: a new one, one taken off, one kept from the deposit. */
  onAddCharge?: () => void;
  onRemoveCharge?: (chargeId: string) => void;
  onKeepFromDeposit?: (charge: ChargeView) => void;
  /** An order without a customer gets one; left out when it can't. */
  onAddCustomer?: () => void;
};

/**
 * The order page laid out (§9.1, §9.2 › Layout): header, then customer and
 * lines with the totals under them, and the sidebar (Payments, Charges,
 * Security deposit, Notes) on the right; one column below 56 rem of the
 * page's width, stacking in the §9.1 order. Presentational: everything comes
 * from `order`; the only state kept here is which cancel dialog is open.
 */
export function OrderPageView({
  order,
  now,
  timeStepMinutes,
  dateEdit,
  otherOrders,
  orderHref,
  customerProfile,
  paidByRental,
  handlers = {},
  pending = false,
  banner,
  asideEnd,
  rentalBelow,
}: {
  order: OrderView;
  /** The shop's clock, for the Moto Mangos no-show rule. */
  now: Date;
  timeStepMinutes?: number;
  dateEdit?: Omit<LineDateEdit, "stepMinutes">;
  /** Each rental's product's other orders over its dates; undefined while being read. */
  otherOrders?: Record<string, OtherOrderView[] | undefined>;
  orderHref?: (orderId: string) => string;
  /** The customer's profile: its address and "Do not rent"; none before it can be read. */
  customerProfile?: CustomerCardProfile | null;
  /** What has been paid toward each rental, for "stays as credit" when one is canceled. */
  paidByRental?: Record<string, number>;
  handlers?: OrderPageHandlers;
  /** A call is on its way: the cancel dialog's button waits. */
  pending?: boolean;
  /** Under the header: a refusal, the hold running out. */
  banner?: ReactNode;
  /** The sidebar's last sections (History). */
  asideEnd?: ReactNode;
  /** Under each rental's lines: the Check-out / Check-in block. */
  rentalBelow?: (rental: RentalView) => ReactNode;
}) {
  const t = useTranslations("OrderPage");
  const [cancelFor, setCancelFor] = useState<{
    rentalId: string | null;
  } | null>(null);
  const cancelRental = cancelFor?.rentalId
    ? order.rentals.find((r) => r.id === cancelFor.rentalId)
    : undefined;
  const cancelTarget: CancelTarget = cancelRental
    ? { kind: "rental", name: cancelRental.productName }
    : { kind: "order", number: order.number };
  const heldHere = order.deposits.some(
    (d) =>
      (!cancelRental || d.rentalId === cancelRental.id) &&
      d.events.at(-1)?.type === "held",
  );

  return (
    <div className="@container">
      <OrderHeader
        order={order}
        onMainAction={handlers.onMainAction}
        onMoreAction={(a) =>
          a === "cancel_order"
            ? setCancelFor({ rentalId: null })
            : handlers.onMoreAction?.(a)
        }
      />
      {banner}
      {order.cancel && (
        <CanceledNotice
          cancel={order.cancel}
          currency={order.currency}
          timeZone={order.timeZone}
        />
      )}
      <div className="grid grid-cols-1 gap-3 @4xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_19rem] @4xl:gap-4">
        {/* Takes the focus once a customer was added: the button is gone then. */}
        <div id="order-customer" tabIndex={-1} className="scroll-mt-20 @4xl:col-span-2">
          <CustomerCard
            customer={order.customer}
            profile={customerProfile}
            onAdd={handlers.onAddCustomer}
          />
        </div>
        <div className="@4xl:col-span-2 @4xl:row-start-2">
          <OrderLines
            order={order}
            rentalBelow={rentalBelow}
            dateEdit={
              dateEdit
                ? { ...dateEdit, stepMinutes: timeStepMinutes }
                : undefined
            }
            onRentalAction={(id, a) =>
              a === "cancel_rental"
                ? setCancelFor({ rentalId: id })
                : handlers.onRentalAction?.(id, a)
            }
            productAside={
              otherOrders
                ? (r) => (
                    <OtherOrdersHoverCard
                      productName={r.productName}
                      orders={otherOrders[r.id]}
                      currency={order.currency}
                      timeZone={order.timeZone}
                      orderHref={orderHref}
                      onOpen={() => handlers.onOtherOrdersOpen?.(r.id)}
                    />
                  )
                : undefined
            }
          />
        </div>
        <div className="@4xl:col-start-2 @4xl:row-start-3">
          <TotalsCard
            totals={order.totals}
            currency={order.currency}
            timeZone={order.timeZone}
          />
          {/* The rules the order was made with (orders.charge_rules), never
              the shop's of today: every later pricing of it uses them
              (charge-rules-plan §7.1, CR4). */}
          <p
            data-testid="charge-rules-line"
            className="mt-2 px-1 text-xs text-muted-foreground"
          >
            {t("chargeRules.line", {
              rule: t(`chargeRules.${order.chargeRules.dayCounting}`),
              grace: order.chargeRules.graceMinutes,
              hourly: order.chargeRules.lateHourly ? "true" : "false",
            })}
          </p>
        </div>
        <aside className="flex flex-col gap-3 @4xl:col-start-3 @4xl:row-span-3 @4xl:row-start-1 @4xl:gap-4">
          <PaymentsCard
            payments={order.payments}
            currency={order.currency}
            timeZone={order.timeZone}
            onTakePayment={handlers.onTakePayment}
            onRefund={handlers.onRefund}
          />
          <ChargesCard
            charges={order.charges}
            currency={order.currency}
            timeZone={order.timeZone}
            onAdd={handlers.onAddCharge}
            onRemove={handlers.onRemoveCharge}
            onKeepFromDeposit={handlers.onKeepFromDeposit}
          />
          {/* The deposit rule (plan 13.5): the sum, from the database's numbers. */}
          {order.depositSum && (
            <DepositSum
              sum={order.depositSum}
              currency={order.currency}
              timeZone={order.timeZone}
              onEdit={handlers.onEditDeposit}
            />
          )}
          <DepositCard
            deposits={order.deposits}
            currency={order.currency}
            timeZone={order.timeZone}
            onTake={handlers.onTakeDeposit}
            onTakeTopUp={handlers.onTakeDepositTopUp}
            onSettle={handlers.onSettleDeposit}
          />
          {order.notes && (
            <OrderCard title={t("notes.title")}>
              <p className="text-sm whitespace-pre-line">{order.notes}</p>
            </OrderCard>
          )}
          {asideEnd}
        </aside>
      </div>
      <CancelDialog
        open={cancelFor !== null}
        onClose={() => setCancelFor(null)}
        target={cancelTarget}
        channel={order.channel}
        pickupAt={cancelRental?.pickupAt ?? order.firstPickupAt}
        noShowWaitMinutes={order.noShowWaitMinutes}
        now={now}
        currency={order.currency}
        timeZone={order.timeZone}
        paidStaysAsCredit={
          cancelRental
            ? (paidByRental?.[cancelRental.id] ?? 0)
            : order.payments.paid
        }
        releasesHold={heldHere}
        pending={pending}
        onConfirm={(choice) => {
          if (cancelFor && handlers.onCancel?.(cancelFor, choice) === false) return;
          setCancelFor(null);
        }}
      />
    </div>
  );
}
