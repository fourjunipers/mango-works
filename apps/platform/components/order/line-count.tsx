"use client";

import { useTranslations } from "next-intl";
import type { LineFree, Reason } from "@/lib/free-count";
import { cn } from "@/lib/utils";
import { useOrderFormat } from "./format";

/**
 * The free count in words (one-order-page.md, part C): how many are free for
 * a line's own dates, and when there are too few, what keeps them. A help
 * while booking: the database decides at Reserve.
 */
export function LineCount({
  count,
  timeZone,
  old = false,
}: {
  /** Null: not counted; nothing is said. */
  count: LineFree | null;
  timeZone: string;
  /** The next count is being read: the last one stays, dimmed. */
  old?: boolean;
}) {
  const t = useTranslations("FreeCount");
  const reason = useReasonWords(timeZone);
  if (!count || (count.free === null && !count.taken)) return null;
  const short = count.short > 0 || count.taken;
  const words = !short
    ? [t("free", { count: count.free ?? 0 })]
    : count.taken
      ? [t(count.own ? "twice" : "taken")]
      : [
          count.free ? t("only", { count: count.free }) : t("none"),
          ...(count.own ? [t(count.free ? "ownRest" : "ownLast")] : []),
        ];
  return (
    <p
      aria-live="polite"
      data-testid="line-free"
      data-short={short}
      className={cn(
        "text-sm break-words",
        short ? "text-destructive" : "font-medium text-leaf",
        old && "opacity-60",
      )}
    >
      {[...words, ...(short ? count.reasons.map(reason) : [])].join(" ")}
    </p>
  );
}

/** What keeps a vehicle, in one sentence. */
function useReasonWords(timeZone: string) {
  const t = useTranslations("FreeCount");
  // Only times are written here: the currency is never used.
  const f = useOrderFormat("USD", timeZone);
  return (r: Reason): string => {
    if (r.kind === "repair") {
      if (r.count > 1) return t("repairMany", { count: r.count });
      const who = r.plate ?? t("one");
      return r.until === null
        ? t("repair", { who })
        : t("repairUntil", { who, time: f.when(r.until) });
    }
    const who = typeof r.number === "number" ? `#${r.number}` : t("another");
    if (r.waiting) return t("waiting", { who });
    if (r.hold) {
      // Today by the time alone, as on the Hold button.
      const time = f.date(r.hold.until) === f.date(r.hold.asOf) ? f.time(r.hold.until) : f.when(r.hold.until);
      return t(r.several ? "holdsFirst" : "holds", { who, time });
    }
    const time = f.when(r.until);
    if (r.between) return t(r.between === "after" ? "keptAfter" : "neededBefore", { who, time });
    if (r.late) return t("late", { who, time });
    return r.several ? t("first", { who, time }) : t("has", { who, time });
  };
}

/** The count beside a product in the search. Undefined: not read yet; null: a service. */
export function FreeNumber({ count }: { count: number | null | undefined }) {
  const t = useTranslations("NewOrderForm");
  if (count === undefined) return null;
  return (
    <span
      className={cn(
        "shrink-0 text-sm tabular-nums",
        count === null
          ? "text-muted-foreground"
          : count > 0
            ? "font-semibold text-leaf"
            : "font-semibold text-destructive",
      )}
    >
      {count === null ? t("noCount") : t("free", { count })}
    </span>
  );
}
