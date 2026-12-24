import type { ReactNode } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { dayText, reportMoney } from "@/lib/report-format";
import {
  reportHref,
  reports,
  type Report,
  type ReportQuery,
} from "@/lib/report-query";
import type { ReadProblem } from "@/lib/sales-data";
import { cn } from "@/lib/utils";
import { TryAgain } from "./try-again";

/** The reports' words for days, amounts and counts, in the viewer's language. */
export function useReportText() {
  const locale = useLocale();
  return {
    locale,
    money: (minor: number, currency: string) =>
      reportMoney(minor, currency, locale),
    count: (n: number) => new Intl.NumberFormat(locale).format(n),
    /** "Dec 22" */
    day: (day: string) => dayText(day, locale),
    /** "Tue, Dec 22, 2026" */
    fullDay: (day: string) =>
      dayText(day, locale, {
        weekday: "short",
        day: "numeric",
        month: "short",
        year: "numeric",
      }),
    /** "Dec 22, 2026" */
    date: (day: string) =>
      dayText(day, locale, { day: "numeric", month: "short", year: "numeric" }),
    /** "December 2026" */
    month: (month: string) =>
      dayText(`${month}-01`, locale, { month: "long", year: "numeric" }),
  };
}

/** A choice among links: 44 px tall, and the one shown is marked. */
export function ChoiceLink({
  href,
  current,
  children,
}: {
  href: string;
  current: boolean;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      aria-current={current ? "true" : undefined}
      className={cn(
        "inline-flex min-h-11 items-center rounded-md border bg-card px-3 text-sm hover:bg-muted",
        current && "border-primary bg-highlight font-medium hover:bg-highlight",
      )}
    >
      {children}
    </Link>
  );
}

/** Sales, Money owed, Cash paid out. The period and the location go along. */
export function ReportTabs({
  slug,
  active,
  query,
}: {
  slug: string;
  active: Report;
  query: ReportQuery;
}) {
  const t = useTranslations("Reports");
  return (
    <nav
      aria-label={t("title")}
      className="mb-5 flex flex-wrap gap-x-1 border-b print:hidden"
    >
      {reports.map((report) => (
        <Link
          key={report}
          href={reportHref(slug, report, query, {
            method: null,
            who: null,
            drawer: null,
            page: 1,
          })}
          aria-current={report === active ? "page" : undefined}
          className={cn(
            "-mb-px inline-flex min-h-11 items-center border-b-2 border-transparent px-3 text-sm text-muted-foreground hover:text-foreground",
            report === active && "border-primary font-medium text-foreground",
          )}
        >
          {t(`tabs.${report}`)}
        </Link>
      ))}
    </nav>
  );
}

/** Which location a report is about, as links; nothing with one location. */
export function PlaceLinks({
  label,
  all,
  places,
  current,
  href,
}: {
  label: string;
  /** The words for every location, where that is a choice. */
  all?: string;
  places: { id: string; name: string }[];
  current: string | null;
  href: (place: string | null) => string;
}) {
  if (places.length < 2) return null;
  return (
    <nav aria-label={label} className="flex flex-wrap gap-2">
      {all && (
        <ChoiceLink href={href(null)} current={current === null}>
          {all}
        </ChoiceLink>
      )}
      {places.map((p) => (
        <ChoiceLink key={p.id} href={href(p.id)} current={p.id === current}>
          <span className="break-words">{p.name}</span>
        </ChoiceLink>
      ))}
    </nav>
  );
}

/**
 * A part of a report, with its heading. The heading can take the focus: it
 * goes there when a read that failed is tried again and answers.
 */
export function ReportSection({
  id,
  title,
  action,
  className,
  children,
}: {
  id: string;
  title: string;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className={cn("min-w-0 rounded-lg border bg-card p-4", className)}
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h2 id={id} tabIndex={-1} className="font-semibold outline-none">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/** One figure: its name on the left, the amount on the right, on one line. */
export function Figure({
  label,
  value,
  sub,
  strong,
  muted,
}: {
  label: ReactNode;
  value: ReactNode;
  sub?: ReactNode;
  strong?: boolean;
  muted?: boolean;
}) {
  return (
    <div
      className={cn(
        "py-2",
        strong && "font-semibold",
        muted && "text-muted-foreground",
      )}
    >
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0">{label}</span>{" "}
        <span className="shrink-0 tabular-nums">{value}</span>
      </div>{" "}
      {sub && (
        <div className="text-sm font-normal text-muted-foreground tabular-nums">
          {sub}
        </div>
      )}
    </div>
  );
}

/** Which failed reads may go well the next time. */
const again: ReadProblem[] = ["failed", "remainder"];

/**
 * Why there is nothing to show. It stands in the place of the figures, so a
 * read that failed never leaves a 0.00 behind. `heading`: where the focus
 * goes when trying again works.
 */
export function ReadFailed({
  kind,
  heading,
}: {
  kind: ReadProblem;
  heading: string;
}) {
  const t = useTranslations("Reports.problem");
  return (
    <div
      role="alert"
      data-testid="report-problem"
      className="space-y-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
    >
      <p>{t(kind)}</p>
      {again.includes(kind) && <TryAgain heading={heading} />}
    </div>
  );
}

/** An address with a filter nobody can read: said, with the way out. */
export function FilterProblem({
  slug,
  report,
}: {
  slug: string;
  report: Report;
}) {
  const t = useTranslations("Reports.problem");
  return (
    <div
      role="alert"
      data-testid="report-problem"
      className="space-y-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
    >
      <p>{t("filter")}</p>
      <Link
        href={`/${slug}/reports/${report}`}
        className="inline-flex min-h-11 items-center rounded-md border bg-card px-3 font-medium text-foreground hover:bg-muted"
      >
        {t(report === "owed" ? "clearOwed" : "clear")}
      </Link>
    </div>
  );
}
