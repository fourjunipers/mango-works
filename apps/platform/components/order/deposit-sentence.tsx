"use client";

import { useTranslations } from "next-intl";
import type { DepositAfter } from "@/lib/deposit-rule";
import type { OrderFormat } from "./format";

/**
 * What a window says about the deposit before a change is stored (the
 * deposit rule, plan section 13.5): "Deposit ฿5,000, ฿2,000 taken: ฿3,000
 * more to pay", or "No deposit on this order". The numbers are the ones the
 * change then stores: price shown = price stored. Nothing when no deposit is
 * asked after the change.
 */
export function DepositSentence({
  after,
  f,
  testId,
}: {
  after: DepositAfter | null;
  f: OrderFormat;
  testId: string;
}) {
  const t = useTranslations("OrderPage.depositRule.sentence");
  if (!after) return null;
  if (!after.none && after.asked === 0) return null;
  const words = after.none
    ? t("none")
    : after.taken === 0
      ? t("first", { asked: f.money(after.asked) })
      : after.toPay > 0
        ? t("more", {
            asked: f.money(after.asked),
            taken: f.money(after.taken),
            toPay: f.money(after.toPay),
          })
        : t("covered", {
            asked: f.money(after.asked),
            taken: f.money(after.taken),
          });
  return (
    <p
      className="text-xs text-muted-foreground"
      data-testid={testId}
      data-to-pay={after.toPay}
    >
      {words}
    </p>
  );
}
