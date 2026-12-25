"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { useOrderFormat } from "@/components/order/format";
import {
  AmountField,
  Footer,
  MethodField,
  type Money,
} from "@/components/order/dialog-bits";
import {
  HandoverCheckFields,
  type HandoverChecks,
} from "@/components/order/handover-check-fields";
import { checksReady, checksToSend, type SentCheck } from "@/lib/handover-checks";
import { parseMoney } from "@/lib/money";
import { useSuggestedAmount } from "./use-suggested-amount";
import {
  depositStatus,
  type OrderView,
  type RentalView,
} from "@/lib/order-view";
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
  onClose: () => void;
  onConfirm: (
    rentalIds: string[] | null,
    deposit: Money | null,
    checks: SentCheck[] | null,
  ) => void;
}) {
  const t = useTranslations("OrderActions.pickUp");
  const tM = useTranslations("OrderActions.money");
  const f = useOrderFormat(order.currency, order.timeZone);
  const reserved = order.rentals.filter(
    (r) => r.stage === "reserved" && (!rentalId || r.id === rentalId),
  );
  // Those it opened with stay: after a lost answer the order read again may
  // say they are out, and what was typed (the deposit too) is kept.
  const [first] = useState(() => reserved.map((r) => r.id));
  const rentals = order.rentals.filter((r) => reserved.includes(r) || first.includes(r.id));
  const owed = order.deposits.filter((d) => {
    if (!rentals.some((r) => r.id === d.rentalId)) return false;
    const status = depositStatus(d);
    return status.owed || (status.key === "notTaken" && first.includes(d.rentalId));
  });
  const depositTotal = owed.reduce((s, d) => s + d.amount, 0);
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
  const [take, setTake] = useState(true);
  const [amount, setAmount] = useSuggestedAmount(depositTotal, order.currency);
  const [method, setMethod] = useState<Money["method"]>("cash");
  const [key] = useState(() => crypto.randomUUID());
  const minor = parseMoney(amount, order.currency);
  const invalid = take && depositTotal > 0 && (minor === null || minor <= 0);
  const ready = checksReady(checks.state);
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        if (invalid || !ready) return;
        onConfirm(
          rentalId ? [rentalId] : null,
          take && depositTotal > 0 && minor
            ? { amount: minor, method, note: null, idempotencyKey: key }
            : null,
          checksToSend(checks.state),
        );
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
      {depositTotal > 0 ? (
        <div className="mt-4 rounded-lg border p-3">
          <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
            <input
              type="checkbox"
              checked={take}
              onChange={(e) => setTake(e.target.checked)}
            />
            {t("takeDeposit", { amount: f.money(depositTotal) })}
          </label>
          {take && (
            <div className="mt-2">
              <AmountField
                id="pickup-deposit"
                label={tM("amount")}
                value={amount}
                onChange={setAmount}
                invalid={invalid}
              />
              <MethodField value={method} onChange={setMethod} />
            </div>
          )}
          <p className="mt-2 text-xs text-muted-foreground">{t("depositApart")}</p>
        </div>
      ) : (
        <p className="mt-3 text-sm text-muted-foreground">{t("noDeposit")}</p>
      )}
      <Footer pending={pending} onClose={onClose} confirm={t("confirm")} disabled={invalid || !ready} />
    </form>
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
