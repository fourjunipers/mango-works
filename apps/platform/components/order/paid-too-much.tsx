"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { useOrderFormat } from "./format";

/**
 * "Paid too much ฿750" with its two words beside it, each only for who may
 * do it; who may not refund is sent to a manager, and on an archived order
 * everybody is told to unarchive it first. Nothing when none is left.
 */
export function PaidTooMuch({
  amount,
  currency,
  timeZone,
  onRefund,
  onKeep,
  archived = false,
}: {
  amount: number;
  currency: string;
  timeZone: string;
  onRefund?: () => void;
  onKeep?: () => void;
  archived?: boolean;
}) {
  const t = useTranslations("OrderPage.paidTooMuch");
  const refusal = useTranslations("OrderActions.refusal");
  const f = useOrderFormat(currency, timeZone);
  if (amount <= 0) return null;
  return (
    <div data-testid="paid-too-much">
      <p className="flex justify-between gap-3 font-medium text-foreground">
        <span>{t("label")}</span>
        <span className="tabular-nums">{f.money(amount)}</span>
      </p>
      {(onRefund || onKeep) && (
        <div className="mt-2 flex flex-wrap gap-2">
          {onRefund && (
            <Button variant="outline" className="h-11 text-foreground sm:h-9" onClick={onRefund}>
              {t("refund")}
            </Button>
          )}
          {onKeep && (
            <Button variant="outline" className="h-11 text-foreground sm:h-9" onClick={onKeep}>
              {t("keep")}
            </Button>
          )}
        </div>
      )}
      {!onRefund && (
        <p className="text-sm text-muted-foreground">
          {archived ? refusal("order_archived") : t("askManager")}
        </p>
      )}
    </div>
  );
}
