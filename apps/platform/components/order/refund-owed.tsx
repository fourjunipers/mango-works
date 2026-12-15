"use client";

import { useTranslations } from "next-intl";
import { useOrderFormat } from "@/components/order/format";
import { cn } from "@/lib/utils";

/**
 * The refund dialog's warning (issue 130; Mark, 15 Dec 2026: warn and
 * allow): a refund above the order's credit makes the rest owed again. Said
 * as the amount is typed, and as a warning at the second, explicit step.
 * Nothing when nothing becomes owed.
 */
export function RefundOwedWarning({
  owed,
  confirming,
  currency,
  timeZone,
}: {
  /** Minor units, from refundOwedAgain(). */
  owed: number;
  /** The second step: the next press records the refund. */
  confirming: boolean;
  currency: string;
  timeZone: string;
}) {
  const t = useTranslations("OrderActions.money");
  const f = useOrderFormat(currency, timeZone);
  if (owed <= 0) return null;
  return (
    <p
      role="status"
      data-testid="refund-owed-warning"
      className={cn(
        "mt-2 rounded-lg px-3 py-2 text-sm",
        confirming
          ? "bg-destructive/10 font-medium text-destructive"
          : "bg-amber-500/10 text-amber-800 dark:text-amber-300",
      )}
    >
      {t("refundOwedWarning", { amount: f.money(owed) })}
    </p>
  );
}
