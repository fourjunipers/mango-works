import { useTranslations } from "next-intl";
import { FocusedAlert } from "@/components/focused-alert";
import { Field, inputClass } from "@/components/form";
import { buttonVariants } from "@/components/ui/button";
import {
  reportHref,
  type Report,
  type ReportQuery,
} from "@/lib/report-query";
import {
  periodChoices,
  type PeriodProblem,
  type SalesPeriod,
} from "@/lib/sales-period";
import { cn } from "@/lib/utils";
import { ChoiceLink, useReportText } from "./bits";
import { OwnDatesForm } from "./own-dates-form";

/** "Dec 1, 2026 to Dec 23, 2026"; one day alone has its weekday. */
export function useRange() {
  const t = useTranslations("Reports");
  const { fullDay, date } = useReportText();
  return (from: string, to: string) =>
    from === to
      ? fullDay(from)
      : t("period.range", { from: date(from), to: date(to) });
}

/** The dates the figures are for, and whether they are finished. */
export function PeriodLine({ period }: { period: SalesPeriod }) {
  const t = useTranslations("Reports.period");
  const range = useRange()(period.from, period.to);
  return (
    <p className="font-medium" data-testid="report-period">
      {period.unfinished
        ? t("withNote", { range, note: t(`unfinished.${period.unfinished}`) })
        : range}
    </p>
  );
}

/**
 * The periods as links, and own dates in a small form. The form works
 * without JavaScript, and it carries the filters along.
 */
export function PeriodBar({
  slug,
  report,
  query,
  period,
  today,
}: {
  slug: string;
  report: Report;
  query: ReportQuery;
  period: SalesPeriod | { problem: PeriodProblem };
  today: string;
}) {
  const t = useTranslations("Reports.period");
  const own = query.period === "own";
  const problem = "problem" in period ? period.problem : null;
  // What was typed stays; else the dates now shown are there to start from.
  const from = own ? query.from : "from" in period ? period.from : today;
  const to = own ? query.to : "to" in period ? period.to : today;
  const kept = { place: query.place, method: query.method, who: query.who, drawer: query.drawer };
  const error = problem ? "period-problem" : undefined;
  return (
    <div className="space-y-3 print:hidden">
      <div className="flex flex-wrap items-start gap-2">
        <nav aria-label={t("label")} className="contents">
          {periodChoices
            .filter((choice) => choice !== "own")
            .map((choice) => (
              <ChoiceLink
                key={choice}
                href={reportHref(slug, report, query, {
                  period: choice,
                  page: 1,
                })}
                current={query.period === choice}
              >
                {t(choice)}
              </ChoiceLink>
            ))}
        </nav>
        {/* Other dates shown are another form: the boxes start from them. */}
        <details
          key={`${query.period} ${from} ${to}`}
          open={own}
          className="open:w-full"
        >
          <summary
            className={cn(
              "inline-flex min-h-11 cursor-pointer list-none items-center rounded-md border bg-card px-3 text-sm hover:bg-muted [&::-webkit-details-marker]:hidden",
              own && "border-primary bg-highlight font-medium",
            )}
          >
            {t("own")}
          </summary>
          <OwnDatesForm
            action={`/${slug}/reports/${report}`}
            className="mt-3 grid max-w-xl gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end"
          >
            <input type="hidden" name="period" value="own" />
            {Object.entries(kept).map(
              ([name, value]) =>
                value && (
                  <input key={name} type="hidden" name={name} value={value} />
                ),
            )}
            <Field id="period-from" label={t("from")}>
              <input
                id="period-from"
                type="date"
                name="from"
                defaultValue={from}
                aria-describedby={error}
                aria-invalid={problem ? true : undefined}
                className={inputClass}
              />
            </Field>
            <Field id="period-to" label={t("to")}>
              <input
                id="period-to"
                type="date"
                name="to"
                defaultValue={to}
                aria-describedby={error}
                aria-invalid={problem ? true : undefined}
                className={inputClass}
              />
            </Field>
            <button
              type="submit"
              className={cn(buttonVariants(), "h-11 px-5")}
            >
              {t("show")}
            </button>
          </OwnDatesForm>
          {problem && (
            <FocusedAlert
              answer={`${problem} ${query.from} ${query.to}`}
              id="period-problem"
              className="mt-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive"
            >
              {t(`problem.${problem}`)}
            </FocusedAlert>
          )}
        </details>
      </div>
    </div>
  );
}
