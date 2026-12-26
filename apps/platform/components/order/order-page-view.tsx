"use client";

import type { SavedPencil } from "@/lib/line-price-words";
import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { usePersonName } from "@/components/person-name";
import { Button } from "@/components/ui/button";
import type {
  ChargeView,
  MainAction,
  MoreActionKey,
  OrderView,
  RentalView,
  OtherOrderView,
  RentalActionKey,
} from "@/lib/order-view";
import { isOnlineHold } from "@/lib/order-refusals";
import { takeSumOf } from "@/lib/take-money";
import type { Undoable } from "@/lib/undo-payment";
import { OrderCard } from "./bits";
import { CancelDialog, type CancelChoice } from "./cancel-dialog";
import { CustomerCard, type CustomerCardProfile } from "./customer-card";
import { DepositCard } from "./deposit-card";
import { DepositSum } from "./deposit-sum";
import { useOrderFormat } from "./format";
import type { LineRemoval } from "./line-remove";
import { OrderHeader } from "./order-header";
import { OrderLines, type LineDateEdit } from "./order-lines";
import { OtherOrdersHoverCard } from "./other-orders";
import { PaidTooMuch } from "./paid-too-much";
import { ChargesCard, PaymentsCard } from "./payments-card";
import { TotalsCard } from "./totals-card";

/**
 * Under the header of a canceled order: when and by whom, and the customer's
 * money that is still with the shop, with what to do about it. "Shop request"
 * is what the database writes when staff say nothing: no reason, so it isn't
 * shown as one.
 */
function CanceledNotice({
  cancel,
  currency,
  timeZone,
  depositHeld,
  onRefund,
  onKeep,
  onGiveBack,
}: {
  cancel: NonNullable<OrderView["cancel"]>;
  currency: string;
  timeZone: string;
  depositHeld: number;
  onRefund?: () => void;
  onKeep?: () => void;
  onGiveBack?: () => void;
}) {
  const t = useTranslations("OrderPage.canceled");
  const recordedBy = usePersonName()(cancel.recordedBy);
  const f = useOrderFormat(currency, timeZone);
  return (
    <div className="mb-4 flex flex-col gap-3 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm">
      <p role="status" className="text-destructive">
        {cancel.by === "shop" && cancel.reason === "shop_request"
          ? t("plain", { time: f.when(cancel.at) })
          : t("banner", {
              time: f.when(cancel.at),
              who: t(`who.${cancel.by}`),
              reason: t(`reason.${cancel.reason}`),
            })}
        {recordedBy && ` ${t("recordedBy", { name: recordedBy })}`}
      </p>
      {cancel.note && (
        <p data-testid="cancel-note" className="break-words whitespace-pre-line">
          {t("note", { note: cancel.note })}
        </p>
      )}
      <PaidTooMuch
        amount={cancel.credit}
        currency={currency}
        timeZone={timeZone}
        onRefund={onRefund}
        onKeep={onKeep}
      />
      {depositHeld > 0 && (
        <div data-testid="canceled-deposit">
          <p>{t("deposit", { amount: f.money(depositHeld) })}</p>
          {onGiveBack && (
            <Button variant="outline" className="mt-2 h-11 sm:h-9" onClick={onGiveBack}>
              {t("giveBack")}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export type OrderPageHandlers = {
  onMainAction?: (main: MainAction) => void;
  onMoreAction?: (action: Exclude<MoreActionKey, "cancel_order">) => void;
  onRentalAction?: (
    rentalId: string,
    action: RentalActionKey,
  ) => void;
  /** Cancel order. False: not sent (another call is on its way); the dialog stays. */
  onCancel?: (choice: CancelChoice) => boolean;
  onTakePayment?: () => void;
  onRefund?: () => void;
  /** Keep what was paid too much. */
  onKeep?: () => void;
  onSettleDeposit?: (rentalId: string) => void;
  /** "Undo" on a payment's or a deposit's own row. */
  onUndoPayment?: (payment: Undoable) => void;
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
 * from `order`; the only state kept here is whether Cancel order is open.
 */
export function OrderPageView({
  order,
  now,
  timeStepMinutes,
  dateEdit,
  otherOrders,
  orderHref,
  customerProfile,
  depositHeld = 0,
  undoable,
  handlers = {},
  pending = false,
  banner,
  asideEnd,
  agreement,
  rentalBelow,
  paperUnder,
  depositPapers,
  paymentLink,
  mailNotice,
  removal,
  linePrice,
  linesNote,
}: {
  order: OrderView;
  /** The shop's clock. */
  now: Date;
  timeStepMinutes?: number;
  dateEdit?: Omit<LineDateEdit, "stepMinutes">;
  /** Each rental's product's other orders over its dates; undefined while being read. */
  otherOrders?: Record<string, OtherOrderView[] | undefined>;
  orderHref?: (orderId: string) => string;
  /** The customer's profile: its address and "Do not rent"; none before it can be read. */
  customerProfile?: CustomerCardProfile | null;
  /** Deposit money still with the shop. */
  depositHeld?: number;
  /** What can be undone now; empty for those who may not. */
  undoable?: Undoable[];
  handlers?: OrderPageHandlers;
  /** A call is on its way: the cancel dialog's button waits. */
  pending?: boolean;
  /** Under the header: a refusal, the hold running out. */
  banner?: ReactNode;
  /** The sidebar's last sections (History). */
  asideEnd?: ReactNode;
  /** Under the customer: the Agreement card. */
  agreement?: ReactNode;
  /** Under each rental's lines: the Check-out / Check-in block. */
  rentalBelow?: (rental: RentalView) => ReactNode;
  /** The papers (components/papers): under each payment, and the deposit slips. */
  paperUnder?: (paymentId: string) => ReactNode;
  depositPapers?: ReactNode;
  /** <OrderPaymentLink>, under "Take payment". */
  paymentLink?: ReactNode;
  /** Of an online booking: how its mail to the customer stands. */
  mailNotice?: ReactNode;
  /** The X at the end of the lines; none without it. */
  removal?: LineRemoval;
  /** The price of a line with a pencil. */
  linePrice?: (pencil: SavedPencil) => ReactNode;
  /** Under the lines: what was just removed. */
  linesNote?: ReactNode;
}) {
  const t = useTranslations("OrderPage");
  const [canceling, setCanceling] = useState(false);
  const heldHere = order.deposits.some((d) => d.events.at(-1)?.type === "held");

  return (
    <div className="@container">
      <OrderHeader
        order={order}
        now={now}
        pending={pending}
        onMainAction={handlers.onMainAction}
        onMoreAction={(a) =>
          a === "cancel_order"
            ? setCanceling(true)
            : handlers.onMoreAction?.(a)
        }
      />
      {banner}
      {isOnlineHold(order) && (
        <p
          data-testid="online-hold"
          className="mb-3 rounded-lg bg-highlight px-3 py-2.5 text-sm text-highlight-foreground"
        >
          {t("onlineHold")}
        </p>
      )}
      {order.cancel && (
        <CanceledNotice
          cancel={order.cancel}
          currency={order.currency}
          timeZone={order.timeZone}
          depositHeld={depositHeld}
          onRefund={handlers.onRefund}
          onKeep={handlers.onKeep}
          onGiveBack={
            handlers.onSettleDeposit && (() => handlers.onSettleDeposit?.(""))
          }
        />
      )}
      {mailNotice}
      <div className="grid grid-cols-1 gap-3 @4xl:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_19rem] @4xl:gap-4">
        {/* Takes the focus once a customer was added: the button is gone then. */}
        <div id="order-customer" tabIndex={-1} className="scroll-mt-20 @4xl:col-span-2">
          <CustomerCard
            customer={order.customer}
            profile={customerProfile}
            onAdd={handlers.onAddCustomer}
          />
          {agreement && <div className="mt-3 empty:hidden">{agreement}</div>}
        </div>
        <div className="@4xl:col-span-2 @4xl:row-start-2">
          <OrderLines
            order={order}
            rentalBelow={rentalBelow}
            removal={removal}
            linePrice={linePrice}
            note={linesNote}
            dateEdit={
              dateEdit
                ? { ...dateEdit, stepMinutes: timeStepMinutes }
                : undefined
            }
            onRentalAction={(id, a) => handlers.onRentalAction?.(id, a)}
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
            sum={takeSumOf(order, now)}
            currency={order.currency}
            timeZone={order.timeZone}
            onTakePayment={handlers.onTakePayment}
            paymentLink={paymentLink}
            onRefund={handlers.onRefund}
            paperUnder={paperUnder}
            undoable={undoable}
            onUndo={handlers.onUndoPayment}
            onKeep={handlers.onKeep}
            tooMuchAbove={order.cancel !== null}
            archived={order.status === "archived"}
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
              onTake={handlers.onTakePayment}
            />
          )}
          <DepositCard
            deposits={order.deposits}
            currency={order.currency}
            timeZone={order.timeZone}
            onSettle={handlers.onSettleDeposit}
            undoable={undoable}
            onUndo={handlers.onUndoPayment}
            papers={depositPapers}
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
        open={canceling}
        onClose={() => setCanceling(false)}
        number={order.number}
        freesBikes={order.rentals.some((r) => r.stage === "held" || r.stage === "reserved")}
        currency={order.currency}
        timeZone={order.timeZone}
        paid={order.payments.paid}
        deposit={depositHeld}
        holdOpen={heldHere}
        mayRefund={handlers.onRefund !== undefined}
        mayKeep={handlers.onKeep !== undefined}
        pending={pending}
        onConfirm={(choice) => {
          if (handlers.onCancel?.(choice) === false) return;
          setCanceling(false);
        }}
      />
    </div>
  );
}
