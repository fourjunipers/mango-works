"use client";

import { useTranslations } from "next-intl";
import type { SavedCount } from "@/lib/saved-counts-data";
import { LineCount } from "./line-count";

/** On a draft: it holds nothing (one-order-page.md, part C). */
export function DraftNote() {
  const t = useTranslations("FreeCount");
  return (
    <p
      data-testid="draft-holds-nothing"
      className="mb-4 rounded-lg bg-highlight px-3 py-2.5 text-sm text-highlight-foreground"
    >
      {t("draft")}
    </p>
  );
}

/**
 * Under a rental of a saved order: how many are free now for a draft's
 * lines; for one saved short, the red line that stays until it has its
 * vehicle.
 */
export function RentalCounts({
  counts,
  rentalId,
  timeZone,
}: {
  counts: readonly SavedCount[];
  rentalId: string;
  timeZone: string;
}) {
  const t = useTranslations("FreeCount");
  const here = counts.filter(
    (c) =>
      c.under === rentalId &&
      (c.waiting > 0 || (c.line !== null && c.line.free !== null)),
  );
  if (here.length === 0) return null;
  return (
    <ul className="flex flex-col gap-1 px-1 pb-2" data-testid={`rental-count-${rentalId}`}>
      {here.map((c) => {
        const free = c.waiting > 0 && c.line?.short === 0 ? c.line.free : null;
        return (
          <li key={c.rentalId} className="flex flex-wrap gap-x-1 text-sm">
            {c.name && <span>{c.name}:</span>}
            {c.waiting > 0 && (
              <span className="text-destructive" data-testid="still-short">
                {t("still", { count: c.waiting })}
              </span>
            )}
            {free ? (
              <span className="text-destructive">
                {t(c.vehicle ? "freeNowSet" : "freeNow", { count: free })}
              </span>
            ) : (
              <LineCount count={c.line} timeZone={timeZone} />
            )}
          </li>
        );
      })}
    </ul>
  );
}
