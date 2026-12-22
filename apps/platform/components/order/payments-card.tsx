"use client";

import { useTranslations } from "next-intl";
import { usePersonName } from "@/components/person-name";
import { Button } from "@/components/ui/button";
import type { ChargeView, PaymentKind, PaymentsView } from "@/lib/order-view";
import { cn } from "@/lib/utils";
import { Chip, OrderCard } from "./bits";
import { useChargeWords } from "./charge-words";
import { useOrderFormat } from "./format";

/** Kinds that take money back off the order: shown with a minus. */
const outgoing: PaymentKind[] = ["refund", "chargeback", "credit_write_off"];

/**
 * Payments (§9.1 › Sidebar, §9.2 › Layout): due now, due later, credit and
 * paid, shown once on the page and only here; then the actions and every
 * payment with its method, who recorded it and its own VAT (answer 6). A
 * button appears only when the page passes its handler (stage 9 decides
 * from the role and the shop's settings).
 */
export function PaymentsCard({
  payments,
  currency,
  timeZone,
  onTakePayment,
  onRefund,
}: {
  payments: PaymentsView;
  currency: string;
  timeZone: string;
  onTakePayment?: () => void;
  onRefund?: () => void;
}) {
  const t = useTranslations("OrderPage.payments");
  const personName = usePersonName();
  const f = useOrderFormat(currency, timeZone);
  const open = payments.dueNow + payments.dueLater > 0;
  return (
    <OrderCard title={t("title")}>
      <dl
        className="mb-3 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1 tabular-nums"
        data-testid="payments-summary"
      >
        <dt>{t("dueNow")}</dt>
        <dd className="text-right text-xl font-bold" data-testid="due-now">
          {f.money(payments.dueNow)}
        </dd>
        {payments.dueLater > 0 && (
          <>
            <dt className="text-muted-foreground">{t("dueLater")}</dt>
            <dd className="text-right text-muted-foreground">
              {f.money(payments.dueLater)}
            </dd>
          </>
        )}
        {payments.credit > 0 && (
          <>
            <dt className="text-leaf">{t("credit")}</dt>
            <dd className="text-right text-leaf">{f.money(payments.credit)}</dd>
          </>
        )}
        <dt className="text-muted-foreground">{t("paid")}</dt>
        <dd className="text-right text-muted-foreground">
          {f.money(payments.paid)}
        </dd>
      </dl>
      {(onTakePayment || (onRefund && payments.credit > 0)) && (
        <div className="mb-2 flex flex-wrap gap-2">
          {onTakePayment && (
            <Button
              className="h-11 flex-1 sm:h-9"
              disabled={!open}
              onClick={onTakePayment}
            >
              {t("take")}
            </Button>
          )}
          {onRefund && payments.credit > 0 && (
            <Button
              variant="outline"
              className="h-11 sm:h-9"
              onClick={onRefund}
            >
              {t("refund")}
            </Button>
          )}
        </div>
      )}
      {payments.entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("none")}</p>
      ) : (
        <ul>
          {[...payments.entries].reverse().map((p) => {
            const minus = outgoing.includes(p.kind);
            return (
              <li
                key={p.id}
                className="flex justify-between gap-2 border-t py-2 text-sm first:border-t-0"
              >
                <span className="min-w-0">
                  <b className="font-semibold">{t(`kind.${p.kind}`)}</b> ·{" "}
                  {t(`method.${p.method}`)}
                  <span className="block text-xs text-muted-foreground">
                    {[
                      f.when(p.receivedAt),
                      personName(p.recordedBy),
                      p.vat !== null
                        ? t("vat", { amount: f.money(p.vat) })
                        : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </span>
                <span
                  className={cn(
                    "whitespace-nowrap tabular-nums",
                    minus && "text-destructive",
                  )}
                >
                  {minus ? "−" : ""}
                  {f.money(p.amount)}
                </span>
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
}: {
  charges: ChargeView[];
  currency: string;
  timeZone: string;
}) {
  const t = useTranslations("OrderPage.charges");
  const f = useOrderFormat(currency, timeZone);
  const words = useChargeWords(f);
  return (
    <OrderCard title={t("title")}>
      <ul>
        {charges.map((c) => {
          const s = words.status(c);
          return (
            <li
              key={c.id}
              className="flex justify-between gap-2 border-t py-2 text-sm first:border-t-0"
              data-testid={`charge-${c.id}`}
            >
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
            </li>
          );
        })}
      </ul>
    </OrderCard>
  );
}
