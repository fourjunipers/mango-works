"use client";

import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { inputClass } from "@/components/form";
import { isPilotHidden } from "@/lib/pilot-hide";
import { cn } from "@/lib/utils";

/**
 * The coupon code in the Price check (code, Apply, Remove); the pilot
 * switch ("coupons") hides it.
 */
export function PriceCheckCoupon({
  code,
  onCode,
  onApply,
  looking,
  applied,
  onRemove,
}: {
  code: string;
  onCode: (code: string) => void;
  onApply: () => void;
  looking: boolean;
  /** A code is applied: Remove shows. */
  applied: boolean;
  onRemove: () => void;
}) {
  const t = useTranslations("Pricing");
  if (isPilotHidden("coupons")) return null;
  return (
    <div className="space-y-1.5">
      <label htmlFor="check-coupon" className="block text-sm font-medium">
        {t("check.coupon")}
      </label>
      <div className="flex gap-2">
        <input
          id="check-coupon"
          className={cn(inputClass, "min-w-0 flex-1 uppercase")}
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          maxLength={60}
          value={code}
          onChange={(e) => onCode(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              onApply();
            }
          }}
        />
        <Button
          type="button"
          variant="outline"
          className="h-11 px-4"
          onClick={onApply}
          disabled={looking}
        >
          {looking ? t("check.couponChecking") : t("check.couponApply")}
        </Button>
      </div>
      {applied && (
        <Button
          type="button"
          variant="link"
          className="h-11 px-0"
          onClick={onRemove}
        >
          {t("check.couponRemove")}
        </Button>
      )}
    </div>
  );
}
