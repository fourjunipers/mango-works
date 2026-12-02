"use client";

import { useTranslations } from "next-intl";
import {
  refusalWords,
  type Overlap,
  type RefusalAnswer,
} from "@/lib/order-refusals";
import { useOrderFormat } from "./format";

/**
 * A database refusal in words (Phase 3 stage 9): whatever an order, ledger
 * or rental-change function answered, shown as it said it. An overlap
 * names the booking in the way: "This vehicle is booked from … to …
 * (order #…)".
 */
export function RefusalMessage({
  refusal,
  overlap,
  currency,
  timeZone,
  className,
}: {
  refusal: RefusalAnswer;
  overlap?: Overlap | null;
  currency: string;
  timeZone: string;
  className?: string;
}) {
  const t = useTranslations("OrderActions.refusal");
  const f = useOrderFormat(currency, timeZone);
  const words = refusalWords(refusal, { time: f.when, money: f.money });
  const text =
    overlap &&
    (refusal.reason === "unit_taken" || refusal.reason === "unavailable")
      ? overlap.number === null
        ? t("overlapHeld", {
            from: f.when(overlap.startsAt),
            to: f.when(overlap.endsAt),
          })
        : t("overlap", {
            from: f.when(overlap.startsAt),
            to: f.when(overlap.endsAt),
            number: overlap.number,
          })
      : words.key === "unknown"
        ? t("unknown", words.values)
        : t(words.key, words.values);
  return (
    <p
      role="alert"
      data-testid="refusal"
      data-reason={refusal.reason}
      className={
        className ??
        "rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
      }
    >
      {text}
    </p>
  );
}
