"use client";

import { useTranslations } from "next-intl";
import { inputClass } from "@/components/form";
import { OrderCard } from "@/components/order/bits";
import { isPilotHidden } from "@/lib/pilot-hide";
import { cn } from "@/lib/utils";

/** New order's Coupon card; the pilot switch ("coupons") hides it. */
export function NewOrderCouponCard({
  value,
  onChange,
  outcome,
}: {
  value: string;
  onChange: (value: string) => void;
  /** What the last price said of the code, if it was asked about one. */
  outcome: { applied: boolean; amountText: string } | null;
}) {
  const t = useTranslations("NewOrderForm");
  if (isPilotHidden("coupons")) return null;
  return (
    <OrderCard title={t("couponTitle")}>
      <label htmlFor="new-coupon" className="sr-only">
        {t("coupon")}
      </label>
      <input
        id="new-coupon"
        className={cn(inputClass, "w-full")}
        value={value}
        placeholder={t("coupon")}
        autoComplete="off"
        onChange={(e) => onChange(e.target.value)}
      />
      {outcome && (
        <p className="mt-1 text-xs text-muted-foreground">
          {outcome.applied
            ? t("couponApplied", { amount: outcome.amountText })
            : t("couponNotApplied")}
        </p>
      )}
    </OrderCard>
  );
}
