"use client";

import { useLocale, useTranslations } from "next-intl";
import { nextPickupTime } from "@/lib/next-pickup";

/**
 * "Next pickup of this bike: Tuesday 09:00." One line, no question: staff
 * are not bound by the time between online bookings (Mark, 24 Dec 2026).
 */
export function NextPickup({ at, timeZone }: { at: string | null | undefined; timeZone: string }) {
  const t = useTranslations("NextPickup");
  const locale = useLocale();
  if (!at) return null;
  return (
    <p role="status" data-testid="next-pickup" className="text-sm text-muted-foreground">
      {t("line", { when: nextPickupTime(at, locale, timeZone) })}
    </p>
  );
}
