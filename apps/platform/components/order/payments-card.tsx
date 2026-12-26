"use client";

import { useId, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { usePersonName } from "@/components/person-name";
import { Button } from "@/components/ui/button";
import type {
  ChargeView,
  PaymentKind,
  PaymentsView,
  StaffChargeView,
} from "@/lib/order-view";
import type { TakeSum } from "@/lib/take-money";
import type { Undoable } from "@/lib/undo-payment";
import { cn } from "@/lib/utils";
import { Chip, OrderCard, Plate } from "./bits";
import { useChargeWords } from "./charge-words";
import { useOrderFormat, type OrderFormat } from "./format";
import { PaidTooMuch } from "./paid-too-much";
import { UndoButton } from "./undo-payment";

/** Kinds that take money back off the order: shown with a minus. */
const outgoing: PaymentKind[] = ["refund", "chargeback", "credit_write_off"];

/**
 * Payments (§9.1 › Sidebar, §9.2 › Layout): due now, due later and paid,
 * shown once on the page and only here; what was paid too much, with its two
 * words (a canceled order says it at the top instead); then every
 * payment: what, how, when and how much. Who took it is in History, its VAT
 * on its paper (Mark, 25 Dec 2026; before, both stood here, answer 6). A
 * button appears only when the page passes its handler (stage 9 decides
 * from the role and the shop's settings).
 */
export function PaymentsCard({
  payments,
  sum,
  currency,
  timeZone,
  onTakePayment,
  onRefund,
  paymentLink,
  paperUnder,
  undoable = [],
  onUndo,
  onKeep,
  tooMuchAbove = false,
  archived = false,
}: {
  payments: PaymentsView;
  /** The payment window's own numbers (lib/take-money.ts): the two never say different things. */
  sum: TakeSum;
  currency: string;
  timeZone: string;
  onTakePayment?: () => void;
  onRefund?: () => void;
  /** <OrderPaymentLink>: "Payment link", drawn by the server. */
  paymentLink?: ReactNode;
  /** One line under a payment: its paper (components/papers). */
  paperUnder?: (paymentId: string) => ReactNode;
  /** Those that can be undone now: "Undo" stands on their own rows. */
  undoable?: Undoable[];
  onUndo?: (payment: Undoable) => void;
  /** Keep the money that was paid too much. */
  onKeep?: () => void;
  /** "Paid too much" stands at the top of the page already. */
  tooMuchAbove?: boolean;
  /** Nothing can be given back before the order is unarchived. */
  archived?: boolean;
}) {
  const t = useTranslations("OrderPage.payments");
  const rowId = useId();
  const f = useOrderFormat(currency, timeZone);
  const open = sum.rentalNow + sum.rentalLater + sum.shown.depositDue > 0;
  return (
    <OrderCard title={t("title")}>
      <dl
        className="mb-3 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 tabular-nums"
        data-testid="payments-summary"
      >
        <dt>{t("dueNow")}</dt>
        <dd className="text-right text-xl font-bold" data-testid="due-now">
          {f.money(sum.rentalNow)}
        </dd>
        {sum.rentalLater > 0 && (
          <>
            <dt className="text-muted-foreground">{t("dueLater")}</dt>
            <dd className="text-right text-muted-foreground">
              {f.money(sum.rentalLater)}
            </dd>
          </>
        )}
        <dt className="text-muted-foreground">{t("paid")}</dt>
        <dd className="text-right text-muted-foreground">
          {f.money(payments.paid)}
        </dd>
      </dl>
      {!tooMuchAbove && payments.credit > 0 && (
        <div className="mb-3 border-t pt-3">
          <PaidTooMuch
            amount={payments.credit}
            currency={currency}
            timeZone={timeZone}
            onRefund={onRefund}
            onKeep={onKeep}
            archived={archived}
          />
        </div>
      )}
      {onTakePayment && (
        <Button
          className="mb-2 h-11 w-full sm:h-9"
          disabled={!open}
          onClick={onTakePayment}
        >
          {t("take")}
        </Button>
      )}
      {paymentLink}
      {payments.entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("none")}</p>
      ) : (
        <ul>
          {[...payments.entries].reverse().map((p) => {
            const minus = outgoing.includes(p.kind);
            const mayUndo = undoable.find((u) => u.id === p.id);
            return (
              <li key={p.id} className="border-t py-2 text-sm first:border-t-0">
                <div
                  id={`${rowId}-${p.id}`}
                  className={cn("flex justify-between gap-2", p.undone && "text-muted-foreground")}
                >
                  <span className="min-w-0">
                    {/* The one reversal by a person is a restore's: money kept
                        at the cancel, paid again (restore_money()). */}
                    <b className="font-semibold">
                      {t(p.kind === "reversal" && p.recordedBy !== null
                        ? "keptBack"
                        : `kind.${p.kind}`)}
                    </b>
                    {p.kind !== "credit_write_off" &&
                      !(p.kind === "reversal" && p.recordedBy !== null) &&
                      ` · ${t(`method.${p.method}`)}`}
                    <span className="block text-xs text-muted-foreground">
                      {f.when(p.receivedAt)}
                      {p.undone && ` · ${t("undone")}`}
                    </span>
                  </span>
                  <span
                    className={cn(
                      "whitespace-nowrap tabular-nums",
                      minus && "text-destructive",
                      p.undone && "line-through",
                    )}
                  >
                    {minus ? "−" : ""}
                    {f.money(p.amount)}
                  </span>
                </div>
                {paperUnder?.(p.id)}
                {mayUndo && onUndo && (
                  <UndoButton rowId={`${rowId}-${p.id}`} onClick={() => onUndo(mayUndo)} />
                )}
              </li>
            );
          })}
        </ul>
      )}
    </OrderCard>
  );
}

/** Charges (sidebar): each charge's name, status and total; no deposit in any of them. */
export function ChargesCard({
  charges,
  currency,
  timeZone,
  onAdd,
  onRemove,
  onKeepFromDeposit,
}: {
  charges: ChargeView[];
  currency: string;
  timeZone: string;
  /** "Add a charge": while a vehicle of the order is out or came back. */
  onAdd?: () => void;
  onRemove?: (chargeId: string) => void;
  /** A deposit is held: to today's way of keeping it, with what is still open on this charge. */
  onKeepFromDeposit?: (charge: ChargeView) => void;
}) {
  const t = useTranslations("OrderPage.charges");
  const tStaff = useTranslations("StaffCharges");
  const f = useOrderFormat(currency, timeZone);
  const words = useChargeWords(f);
  return (
    <OrderCard
      title={t("title")}
      action={
        onAdd && (
          <Button variant="outline" className="h-11 sm:h-9" onClick={onAdd}>
            {tStaff("add")}
          </Button>
        )
      }
    >
      <ul>
        {charges.map((c) => {
          const s = words.status(c);
          return (
            <li
              key={c.id}
              id={`charge-${c.id}`}
              // Takes the focus once it is removed: its button is gone then.
              tabIndex={c.staff ? -1 : undefined}
              className="border-t py-2 text-sm first:border-t-0"
              data-testid={`charge-${c.id}`}
            >
              <div className="flex justify-between gap-2">
                <span className="flex min-w-0 flex-col items-start gap-1">
                  {words.name(c)}
                  <Chip tone={s.tone}>{s.text}</Chip>
                </span>
                <span
                  className={cn(
                    "tabular-nums",
                    c.status.kind === "void" &&
                      "text-muted-foreground line-through",
                  )}
                >
                  {f.money(c.total)}
                </span>
              </div>
              {c.staff && (
                <StaffCharge
                  charge={c}
                  staff={c.staff}
                  f={f}
                  onRemove={onRemove}
                  onKeepFromDeposit={onKeepFromDeposit}
                />
              )}
            </li>
          );
        })}
      </ul>
    </OrderCard>
  );
}

/**
 * An extra charge typed by staff: which vehicle, the note, who and when;
 * what can be done with it; and, once removed, who removed it and why.
 */
function StaffCharge({
  charge: c,
  staff,
  f,
  onRemove,
  onKeepFromDeposit,
}: {
  charge: ChargeView;
  staff: StaffChargeView;
  f: OrderFormat;
  onRemove?: (chargeId: string) => void;
  onKeepFromDeposit?: (charge: ChargeView) => void;
}) {
  const t = useTranslations("StaffCharges");
  const personName = usePersonName();
  const due = c.status.kind === "due" ? c.status : null;
  // Money on it, all or part: removing it waits until that is given back.
  // What the order's own credit paid is freed by the removal.
  const { hasMoney } = staff;
  const mayRemove = onRemove && c.status.kind !== "void" && !hasMoney;
  return (
    <div className="mt-1.5 flex flex-col items-start gap-1 text-xs text-muted-foreground">
      {staff.plate && <Plate>{staff.plate}</Plate>}
      {staff.note && (
        <p className="max-w-full text-sm break-words whitespace-pre-line text-foreground">
          {staff.note}
        </p>
      )}
      <p>{t("addedBy", { name: personName(staff.by) ?? "", time: f.short(staff.at) })}</p>
      {staff.removed && (
        <div data-testid="charge-removed" className="max-w-full">
          <p>
            {t("removedBy", {
              name: personName(staff.removed.by) ?? "",
              time: f.short(staff.removed.at),
            })}
          </p>
          <p className="text-sm break-words whitespace-pre-line text-foreground">
            {staff.removed.why}
          </p>
        </div>
      )}
      {((due && onKeepFromDeposit) || mayRemove) && (
        <div className="flex flex-wrap gap-2">
          {due && onKeepFromDeposit && (
            <Button
              variant="outline"
              className="h-11 sm:h-8"
              onClick={() => onKeepFromDeposit(c)}
            >
              {t("keepFromDeposit")}
            </Button>
          )}
          {mayRemove && (
            <Button
              variant="ghost"
              className="h-11 text-destructive sm:h-8"
              onClick={() => onRemove(c.id)}
            >
              {t("remove")}
            </Button>
          )}
        </div>
      )}
      {hasMoney && c.status.kind !== "void" && onRemove && <p>{t("hasMoney")}</p>}
    </div>
  );
}
