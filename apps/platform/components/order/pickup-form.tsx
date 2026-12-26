"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { useOrderFormat } from "@/components/order/format";
import { Footer } from "@/components/order/dialog-bits";
import { Button } from "@/components/ui/button";
import {
  HandoverCheckFields,
  type HandoverChecks,
} from "@/components/order/handover-check-fields";
import { checksReady, checksToSend, type SentCheck } from "@/lib/handover-checks";
import type { OrderView, RentalView } from "@/lib/order-view";
import { handoverWarnings, type HandoverWarning, type Renewal } from "@/lib/renewals";

/** Drawn only while the sheet is open, so it starts fresh each time. */
export function PickUpForm({
  rentalId,
  order,
  renewals,
  now,
  pending,
  checks,
  agreement,
  toPay,
  onTakePayment,
  onClose,
  onConfirm,
}: {
  rentalId: string | null;
  order: OrderView;
  /** The tax and insurance records of the order's vehicles. */
  renewals: Renewal[];
  now: Date;
  pending: boolean;
  /** Each vehicle's odometer and fuel; Confirm waits for them. */
  checks: HandoverChecks;
  /** Whether an agreement is signed, first of all: a warning, never a block. */
  agreement?: ReactNode;
  /** The rental due now and the deposit, in minor units: said, never a reason to refuse. */
  toPay: number;
  /** Opens the payment window over this form. */
  onTakePayment?: () => void;
  onClose: () => void;
  onConfirm: (rentalIds: string[] | null, checks: SentCheck[] | null) => void;
}) {
  const t = useTranslations("OrderActions.pickUp");
  const f = useOrderFormat(order.currency, order.timeZone);
  const reserved = order.rentals.filter(
    (r) => r.stage === "reserved" && (!rentalId || r.id === rentalId),
  );
  // Those it opened with stay: after a lost answer the order read again may
  // say they are out, and what was typed is kept.
  const [first] = useState(() => reserved.map((r) => r.id));
  const rentals = order.rentals.filter((r) => reserved.includes(r) || first.includes(r.id));
  // A warning only: nothing in it disables Confirm or changes what it sends.
  const warned = rentals
    .map((r) => ({
      rental: r,
      warnings: handoverWarnings(
        {
          unitId: r.unitId ?? null,
          unitStatus: r.unitStatus ?? null,
          returnAt: r.returnAt,
        },
        renewals,
        now,
        order.timeZone,
      ),
    }))
    .filter((w) => w.warnings.length > 0);
  const ready = checksReady(checks.state);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (!ready) return;
        onConfirm(rentalId ? [rentalId] : null, checksToSend(checks.state));
      }}
    >
      {agreement}
      <ul className="flex flex-col gap-1 text-sm">
        {rentals.map((r) => (
          <li key={r.id}>
            <span className="font-medium">{r.productName}</span>
            {r.plate && <span className="ml-1.5 font-mono text-xs">{r.plate}</span>}
            <span className="block text-xs text-muted-foreground">
              {t("booked", { from: f.when(r.pickupAt), to: f.when(r.returnAt) })}
            </span>
          </li>
        ))}
      </ul>
      <HandoverCheckFields kind="out" checks={checks} />
      {warned.length > 0 && <HandoverWarnings warned={warned} />}
      {toPay > 0 && (
        <p
          data-testid="pickup-to-pay"
          className="mt-4 flex flex-wrap items-center gap-x-1.5 rounded-lg bg-highlight px-3 text-sm text-highlight-foreground"
        >
          <span className="py-2.5">{t("toPay", { amount: f.money(toPay) })}</span>
          {onTakePayment && (
            <>
              <span aria-hidden>·</span>
              <Button
                type="button"
                variant="link"
                className="h-11 px-0 font-semibold"
                onClick={onTakePayment}
              >
                {t("takePayment")}
              </Button>
            </>
          )}
        </p>
      )}
      <Footer pending={pending} onClose={onClose} confirm={toPay > 0 ? t("confirmUnpaid", { amount: f.money(toPay) }) : t("confirm")} disabled={!ready} />
    </form>
  );
}

/**
 * More than an hour before the start, asked once in place of the form. The
 * price and the booked dates stay; Change dates is for a shop that wants to
 * charge the hours before.
 */
export function EarlyPickUp({
  startsAt,
  order,
  now,
  pending,
  onChangeDates,
  onConfirm,
}: {
  startsAt: string;
  order: Pick<OrderView, "currency" | "timeZone">;
  now: Date;
  pending: boolean;
  onChangeDates?: () => void;
  onConfirm: () => void;
}) {
  const t = useTranslations("OrderActions.pickUp");
  const f = useOrderFormat(order.currency, order.timeZone);
  const question = useRef<HTMLParagraphElement>(null);
  useEffect(() => question.current?.focus(), []);
  const today = f.date(startsAt) === f.date(now.toISOString());
  return (
    <div data-testid="pickup-early">
      <p ref={question} tabIndex={-1} role="alert" className="text-base outline-none">
        {t("early", { time: today ? f.time(startsAt) : f.when(startsAt) })}
      </p>
      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        {onChangeDates && (
          <Button
            type="button"
            variant="outline"
            className="h-11 sm:h-9"
            disabled={pending}
            onClick={onChangeDates}
          >
            {t("changeDates")}
          </Button>
        )}
        <Button type="button" className="h-11 sm:h-9" disabled={pending} onClick={onConfirm}>
          {t("confirm")}
        </Button>
      </div>
    </div>
  );
}

/**
 * The booked time is over: Change dates, in place of the form. Whoever may edit
 * return times has a tick beside each rental for a press that was forgotten:
 * the pickup is then recorded at the booked start. One tick is about one
 * rental, so Pick up waits for all of them.
 */
export function OverPickUp({
  rentalIds,
  order,
  mayTick,
  pending,
  onChangeDates,
  onConfirm,
}: {
  rentalIds: readonly string[];
  order: Pick<OrderView, "rentals">;
  mayTick: boolean;
  pending: boolean;
  onChangeDates: (rentalId: string) => void;
  onConfirm: (ticked: string[]) => void;
}) {
  const t = useTranslations("OrderActions.pickUp");
  const tRefusal = useTranslations("OrderActions.refusal");
  const [ticked, setTicked] = useState<string[]>([]);
  const sentence = useRef<HTMLParagraphElement>(null);
  useEffect(() => sentence.current?.focus(), []);
  const left = rentalIds.filter((id) => !ticked.includes(id));
  return (
    <div data-testid="pickup-over">
      <p ref={sentence} tabIndex={-1} role="alert" className="text-base outline-none">
        {tRefusal("rental_over")}
      </p>
      {mayTick && (
        <ul className="mt-3 flex flex-col">
          {rentalIds.map((id) => {
            const rental = order.rentals.find((r) => r.id === id);
            return (
              <li key={id}>
                <label className="flex min-h-11 items-center gap-3 py-1.5 text-sm">
                  <input
                    type="checkbox"
                    className="size-5 shrink-0 accent-primary"
                    checked={ticked.includes(id)}
                    disabled={pending}
                    onChange={(e) =>
                      setTicked((now) =>
                        e.target.checked ? [...now, id] : now.filter((x) => x !== id),
                      )
                    }
                  />
                  <span>
                    {t("alreadyOut")}
                    {rental && (
                      <span className="block text-xs text-muted-foreground">
                        {rental.productName}
                        {rental.plate && <span className="ml-1.5 font-mono">{rental.plate}</span>}
                      </span>
                    )}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      <div className="mt-5 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <Button
          type="button"
          variant={mayTick ? "outline" : "default"}
          className="h-11 sm:h-9"
          disabled={pending || left.length === 0}
          onClick={() => onChangeDates(left[0])}
        >
          {t("changeDates")}
        </Button>
        {mayTick && (
          <Button
            type="button"
            className="h-11 sm:h-9"
            disabled={pending || left.length > 0}
            onClick={() => onConfirm(ticked)}
          >
            {t("confirm")}
          </Button>
        )}
      </div>
    </div>
  );
}

/** "Before handing over": each vehicle's renewals that ran out or will during the rental. */
function HandoverWarnings({
  warned,
}: {
  warned: { rental: RentalView; warnings: HandoverWarning[] }[];
}) {
  const t = useTranslations("OrderActions.pickUp.warnings");
  const tR = useTranslations("Fleet.renewals");
  return (
    <section
      data-testid="handover-warnings"
      aria-label={t("title")}
      className="mt-4 rounded-lg border border-highlight-border bg-highlight p-3 text-sm text-highlight-foreground"
    >
      <h3 className="font-medium">{t("title")}</h3>
      <ul className="mt-1 flex flex-col gap-2">
        {warned.map(({ rental, warnings }) => (
          <li key={rental.id}>
            <span className="font-medium">{rental.productName}</span>
            {rental.plate && (
              <span className="ml-1.5 font-mono text-xs">{rental.plate}</span>
            )}
            <ul className="mt-0.5">
              {warnings.map((w) => (
                <li key={w.id} data-state={w.state}>
                  {w.state === "expired" ? (
                    <>
                      <span className="font-medium">{tR(`kind.${w.kind}`)}</span>
                      {" · "}
                      {tR("expiredAgo", { days: w.days })}
                    </>
                  ) : (
                    <>
                      {t("renewalDuring", { kind: tR(`kind.${w.kind}`) })}
                      <span className="block text-xs opacity-80">
                        {tR("dueIn", { days: w.days })}
                      </span>
                    </>
                  )}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}
