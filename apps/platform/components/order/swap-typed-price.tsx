"use client";

import { useTranslations } from "next-intl";
import type { TypedPriceDropped } from "@/lib/order-changes";

/**
 * The swap window's line about a price staff typed for the old vehicle
 * (one-order-page plan, 14.9): a swap to another model takes the new
 * vehicle's list price, and this says what is not carried. A price that
 * can't be told for a day (month...) is left out of the sentence. Nothing
 * when no price was typed.
 */
export function SwapTypedPrice({
  dropped,
  money,
}: {
  dropped: TypedPriceDropped | undefined;
  money: (minor: number) => string;
}) {
  const t = useTranslations("OrderChanges.swap.typedPrice");
  const each = useTranslations("NewOrderForm.price.each");
  if (!dropped) return null;
  const { from, to } = dropped;
  const priceOf = (side: typeof from) => side.price && each(side.price.per, { price: money(side.price.each) });
  const was = priceOf(from);
  const now = priceOf(to);
  return (
    <p className="text-sm break-words" data-testid="swap-typed-price">
      {was ? t("notCarried", { name: from.name, price: was }) : t("notCarriedPlain", { name: from.name })}{" "}
      {now ? t("newPrice", { name: to.name, price: now }) : t("newPricePlain", { name: to.name })}
    </p>
  );
}
