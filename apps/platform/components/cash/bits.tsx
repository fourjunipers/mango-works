import { useLocale, useTranslations } from "next-intl";
import { cashMoney } from "@/lib/cash-close";
import type { Person } from "@/lib/cash-view";
import { cn } from "@/lib/utils";

/** The cash screens' words for money, days and times, at the shop's place. */
export function useCashText(currency: string, timezone: string) {
  const locale = useLocale();
  const t = useTranslations("Cash");
  const calendar = (date: string, options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { timeZone: "UTC", ...options }).format(
      new Date(`${date}T00:00:00Z`),
    );
  const money = (minor: number) => cashMoney(minor, currency, locale);
  return {
    money,
    /** "Fri, Jan 8" */
    day: (date: string) =>
      calendar(date, { weekday: "short", day: "numeric", month: "short" }),
    /** With the year: a past close may be from another one. */
    fullDay: (date: string) =>
      calendar(date, {
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric",
      }),
    time: (at: string) =>
      new Intl.DateTimeFormat(locale, {
        timeZone: timezone,
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
      }).format(new Date(at)),
    /** "฿20 short", "฿50 over", "No difference". */
    difference: (minor: number) =>
      minor === 0
        ? t("difference.exact")
        : t(minor < 0 ? "difference.short" : "difference.over", {
            amount: money(Math.abs(minor)),
          }),
  };
}

export function useWho(people: Person[]) {
  const t = useTranslations("Cash");
  const names = new Map(people.map((p) => [p.id, p.name]));
  return (id: string) => names.get(id) ?? t("formerMember");
}

/** One figure: its name on the left, the amount on the right. */
export function Line({
  label,
  value,
  strong,
  className,
}: {
  label: React.ReactNode;
  value: React.ReactNode;
  strong?: boolean;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "flex min-h-11 items-center justify-between gap-3 py-2",
        strong && "text-lg font-semibold",
        className,
      )}
    >
      <span className="min-w-0">{label}</span>
      <span className="shrink-0 tabular-nums">{value}</span>
    </div>
  );
}

/** Something to read before going on: a question or a warning. */
export function Hint({ children }: { children: React.ReactNode }) {
  return (
    <div
      role="status"
      className="space-y-1 rounded-md border border-highlight-border bg-highlight p-3 text-sm text-highlight-foreground"
    >
      {children}
    </div>
  );
}

/** Why the last try was refused. */
export function Problem({ children }: { children: React.ReactNode }) {
  return (
    <p
      role="alert"
      className="rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
    >
      {children}
    </p>
  );
}

const reasons = [
  "try_again",
  "no_answer",
  "failed",
  "unavailable",
  "not_allowed",
  "invalid_request",
  "key_reused",
  "not_found",
  "invalid_payer",
  "invalid_collector",
  "reason_needed",
  "already_voided",
  "expense_closed",
  "collection_closed",
  "closed_since",
  "collected_since",
  "figures_changed",
  "note_needed",
  "date_changed",
  "already_closed",
  "earlier_than_last_close",
  "already_reopened",
  "not_today",
  "not_latest",
] as const;

/** A refusal in words; one this screen does not know is "went wrong". */
export function useRefusal() {
  const t = useTranslations("Cash.refusal");
  return (reason: string, day = "") => {
    const known = reasons.find((r) => r === reason) ?? "failed";
    return t(known, { day });
  };
}

/** Money is typed with a thumb: tall, large figures. */
export const bigInput =
  "block h-14 w-full rounded-md border border-input bg-card px-3 text-2xl tabular-nums outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring aria-invalid:border-destructive";
export const bigButton =
  // aria-disabled: while it saves a button keeps the focus (focusableWhenDisabled).
  "h-12 w-full text-base aria-disabled:pointer-events-none aria-disabled:opacity-50";
