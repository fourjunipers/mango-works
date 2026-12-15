"use client";

import { useLocale, useTranslations } from "next-intl";

/**
 * The Return dialog's line under the late charge (issue 163, decision B):
 * "Includes the booking's discount (10% off), as on an extension", from the
 * percent the late-charge preview carries (LatePreview.discountBp). Words
 * only: the amount shown is the preview's. Nothing when there is no percent.
 */
export function LateDiscountWords({ percentBp }: { percentBp: number | undefined }) {
  const t = useTranslations("OrderChanges");
  const locale = useLocale();
  if (!percentBp) return null;
  // The message writes the % sign itself, so the number goes in bare, in the
  // viewer's own digits and separators.
  const percent = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(
    percentBp / 100,
  );
  return (
    <p className="text-xs text-muted-foreground" data-testid="late-discount">
      {t("return.discountKept", { percent })}
    </p>
  );
}
