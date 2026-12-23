"use client";

import { useLocale, useTranslations } from "next-intl";
import { FocusedAlert } from "@/components/focused-alert";
import type { CareRefusal } from "@/lib/care-save";
import { formatDistance, type DistanceUnit } from "@/lib/distance";

/** Why nothing (or perhaps something: "no_answer") was saved, in words. */
export function CareRefusalMessage({
  refusal,
  unit,
}: {
  refusal: CareRefusal;
  unit: DistanceUnit;
}) {
  const t = useTranslations("FleetCare.refusal");
  const locale = useLocale();
  return (
    <FocusedAlert
      answer={refusal}
      className="rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
    >
      {refusal.reason === "above_odometer"
        ? t("above_odometer", {
            current: formatDistance(refusal.currentKm ?? 0, unit, locale),
          })
        : t(refusal.reason)}
    </FocusedAlert>
  );
}
