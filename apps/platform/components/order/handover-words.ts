import { useLocale, useTranslations } from "next-intl";
import { formatReading, type CheckRecord, type Driven } from "@/lib/handover-checks";

/** A hand-over's figures in words, for the dialogs and the order page. */
export function useHandoverWords() {
  const t = useTranslations("HandoverChecks");
  const locale = useLocale();
  return {
    /** "Empty", "1/8" … "7/8", "Full". */
    fuel: (eighths: number) =>
      eighths === 0
        ? t("empty")
        : eighths === 8
          ? t("full")
          : t("eighths", { count: eighths }),
    /** "12,000 km", "No reading: odometer broken", or plain "No reading". */
    reading: (r: CheckRecord | null) =>
      r && r.typed !== null && r.unit !== null
        ? formatReading(r.typed, r.unit, locale)
        : r?.reason
          ? t("noReadingBecause", { reason: r.reason })
          : t("noReading"),
    driven: (d: Driven | null) =>
      d ? formatReading(d.value, d.unit, locale) : t("cantWorkOut"),
  };
}
