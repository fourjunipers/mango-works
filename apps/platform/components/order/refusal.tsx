"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import {
  refusalMessageKey,
  refusalWords,
  type Overlap,
  type RefusalAnswer,
  type RefusalContext,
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
  quiet = false,
  action,
  online,
  status,
  closed,
  unread,
}: {
  refusal: RefusalAnswer;
  overlap?: Overlap | null;
  currency: string;
  timeZone: string;
  className?: string;
  /** A note while typing (the live price): neither scrolled to nor focused. */
  quiet?: boolean;
} & Omit<RefusalContext, "why">) {
  const t = useTranslations("OrderActions.refusal");
  // Where the member is looking: on a phone the form above can be taller
  // than the screen, so the refusal is brought into view and takes the
  // focus (a screen reader reads it; review of PR 106).
  const box = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el || quiet) return;
    el.scrollIntoView({ block: "center" });
    el.focus({ preventScroll: true });
  }, [refusal, quiet]);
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
        : words.key === "look_at_readings"
          ? t("look_at_readings")
          : t(refusalMessageKey(words.key, { action, online, status, closed, unread, why: refusal.why }), words.values);
  return (
    <p
      ref={box}
      tabIndex={-1}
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
