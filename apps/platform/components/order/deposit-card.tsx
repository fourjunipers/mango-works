"use client";

import { useId, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  depositStatus,
  type DepositStatus,
  type DepositView,
} from "@/lib/order-view";
import type { Undoable } from "@/lib/undo-payment";
import { Chip, OrderCard, Plate, type Tone } from "./bits";
import { useOrderFormat, type OrderFormat } from "./format";
import { UndoButton } from "./undo-payment";

const statusTone: Record<DepositStatus["key"], Tone> = {
  notNeeded: "neutral",
  requiredAtPickup: "info",
  notTaken: "bad",
  held: "highlight",
  released: "ok",
  expired: "neutral",
  charged: "highlight",
  refunded: "ok",
  kept: "neutral",
  keptPart: "neutral",
};

/**
 * The Security deposit card (§6.4 › The deposit on an order, decision 37):
 * each rental's deposit with its own status and dates: held, then released
 * or expired; or charged, then refunded or kept (in part: "kept ฿x,
 * refunded ฿y"). Apart from the balance and the amount due: a released or
 * expired hold never shows as owed, and the only thing shown as required is
 * a deposit not yet taken before pickup. A long rental's deposit is listed
 * once, never per month. More held than is asked now shows as "… to hand
 * back" on the entry that holds it; an order with no rental shows its own
 * deposit as the order's.
 */
export function DepositCard({
  deposits,
  currency,
  timeZone,
  onSettle,
  undoable = [],
  onUndo,
  papers,
}: {
  deposits: DepositView[];
  currency: string;
  timeZone: string;
  /** A deposit taken as money: give it back or keep it (stage 9). */
  onSettle?: (rentalId: string) => void;
  /** The order's payments and deposits that can be undone now: a row for each deposit. */
  undoable?: Undoable[];
  onUndo?: (deposit: Undoable) => void;
  /** The deposits' slips (components/papers). */
  papers?: ReactNode;
}) {
  const t = useTranslations("OrderPage.deposit");
  const tWay = useTranslations("OrderPage.payments.method");
  const f = useOrderFormat(currency, timeZone);
  const rowId = useId();
  const taken = onUndo ? undoable.filter((u) => u.kind === "deposit_in") : [];
  return (
    <OrderCard title={t("title")}>
      {deposits.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("none")}</p>
      ) : (
        <ul>
          {deposits.map((d, i) => (
            <DepositRow
              // The order's own deposit is listed with its first rental,
              // which may ask for its own too: the id alone may repeat,
              // so a repeat gets its place in the list (review of PR 110).
              key={`${d.rentalId}-${i}`}
              testId={
                deposits.findIndex((x) => x.rentalId === d.rentalId) === i
                  ? `deposit-${d.rentalId}`
                  : `deposit-${d.rentalId}-${i}`
              }
              d={d}
              f={f}
              onSettle={onSettle}
            />
          ))}
        </ul>
      )}
      {taken.length > 0 && (
        <ul className="mt-2 border-t pt-2 text-sm" data-testid="deposits-undoable">
          {taken.map((d) => (
            <li key={d.id}>
              <div id={`${rowId}-${d.id}`} className="flex justify-between gap-2">
                <span>
                  {tWay(d.method)}
                  <span className="block text-xs text-muted-foreground">{f.when(d.receivedAt)}</span>
                </span>
                <span className="tabular-nums">{f.money(d.amount)}</span>
              </div>
              <UndoButton rowId={`${rowId}-${d.id}`} onClick={() => onUndo?.(d)} />
            </li>
          ))}
        </ul>
      )}
      {papers}
    </OrderCard>
  );
}

function DepositRow({
  d,
  testId,
  f,
  onSettle,
}: {
  d: DepositView;
  testId: string;
  f: OrderFormat;
  /** A deposit taken as money: give it back or keep it (stage 9). */
  onSettle?: (rentalId: string) => void;
}) {
  const t = useTranslations("OrderPage.deposit");
  const s = depositStatus(d);
  const label =
    s.key === "keptPart"
      ? t("status.keptPart", {
          kept: f.money(s.kept),
          refunded: f.money(s.refunded),
        })
      : "at" in s
        ? t(`status.${s.key}`, { date: f.date(s.at) })
        : t(`status.${s.key}`);
  const steps = d.events.map((e) => {
    const event = t(`event.${e.type}`, { date: f.date(e.at) });
    return e.amount !== d.amount
      ? t("withAmount", { event, amount: f.money(e.amount) })
      : event;
  });

  return (
    <li
      className="border-t py-2 first:border-t-0 first:pt-0"
      data-testid={testId}
      data-status={s.key}
      data-owed={s.owed}
    >
      <div className="flex justify-between gap-2 text-sm">
        <span className="flex min-w-0 flex-wrap items-center gap-1.5">
          {d.productName ?? t("orderOwn")}
          {d.plate && <Plate>{d.plate}</Plate>}
        </span>
        <span className="tabular-nums">{f.money(d.amount)}</span>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-1.5">
        <Chip tone={statusTone[s.key]}>{label}</Chip>
        {d.mode && (
          <span className="text-xs text-muted-foreground">
            {t(d.mode === "hold" ? "hold" : "charge")}
          </span>
        )}
      </div>
      {steps.length > 1 && (
        <p className="mt-1 text-xs text-muted-foreground">
          {steps.join(" → ")}
        </p>
      )}
      {d.toHandBack > 0 && (
        <p
          className="mt-1 text-xs text-highlight-foreground"
          data-testid="deposit-to-hand-back"
        >
          {t("toHandBack", { amount: f.money(d.toHandBack) })}
        </p>
      )}
      {d.longRental && d.events.length > 0 && (
        <p className="mt-1 text-xs text-muted-foreground">{t("takenOnce")}</p>
      )}
      {d.topUp !== null && d.topUp > 0 && (
        <p className="mt-1 text-xs text-highlight-foreground">
          {t("topUp", { amount: f.money(d.topUp) })}
        </p>
      )}
      {s.key === "charged" && onSettle && (
        <div className="mt-2">
          <Button
            size="sm"
            variant="outline"
            className="h-9 sm:h-7"
            onClick={() => onSettle(d.rentalId)}
          >
            {t("settle")}
          </Button>
        </div>
      )}
    </li>
  );
}
