"use client";

import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  depositStatus,
  type DepositStatus,
  type DepositView,
} from "@/lib/order-view";
import { Chip, OrderCard, Plate, type Tone } from "./bits";
import { useOrderFormat, type OrderFormat } from "./format";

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
  onTake,
  onTakeTopUp,
  onSettle,
  papers,
}: {
  deposits: DepositView[];
  currency: string;
  timeZone: string;
  onTake?: (rentalId: string) => void;
  onTakeTopUp?: (rentalId: string) => void;
  /** A deposit taken as money: give it back or keep it (stage 9). */
  onSettle?: (rentalId: string) => void;
  /** The deposits' slips (components/papers). */
  papers?: ReactNode;
}) {
  const t = useTranslations("OrderPage.deposit");
  const f = useOrderFormat(currency, timeZone);
  return (
    <OrderCard title={t("title")}>
      {deposits.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("none")}</p>
      ) : (
        <>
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
                onTake={onTake}
                onTakeTopUp={onTakeTopUp}
                onSettle={onSettle}
              />
            ))}
          </ul>
          <p className="mt-2 text-xs text-muted-foreground">{t("apart")}</p>
        </>
      )}
      {papers}
    </OrderCard>
  );
}

function DepositRow({
  d,
  testId,
  f,
  onTake,
  onTakeTopUp,
  onSettle,
}: {
  d: DepositView;
  testId: string;
  f: OrderFormat;
  onTake?: (rentalId: string) => void;
  onTakeTopUp?: (rentalId: string) => void;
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
      {((s.key === "notTaken" && onTake) ||
        (d.topUp !== null && d.topUp > 0 && onTakeTopUp)) && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {s.key === "notTaken" && onTake && (
            <Button
              size="sm"
              variant="outline"
              className="h-9 sm:h-7"
              onClick={() => onTake(d.rentalId)}
            >
              {t("take")}
            </Button>
          )}
          {d.topUp !== null && d.topUp > 0 && onTakeTopUp && (
            <Button
              size="sm"
              variant="outline"
              className="h-9 sm:h-7"
              onClick={() => onTakeTopUp(d.rentalId)}
            >
              {t("takeTopUp", { amount: f.money(d.topUp) })}
            </Button>
          )}
        </div>
      )}
    </li>
  );
}
