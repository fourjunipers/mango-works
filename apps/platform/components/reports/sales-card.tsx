import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { createClient } from "@mango/db/platform-server";
import { getReportPlaces } from "@/lib/report-access";
import { canReport } from "@/lib/report-permissions";
import type { Role } from "@/lib/roles";
import {
  cardHref,
  cardPeriods,
  cardSales,
  type CardPeriod,
  type CardSales,
} from "@/lib/sales-card";
import { asReportDb } from "@/lib/sales-data";
import { useReportText } from "./bits";
import { TryAgain } from "./try-again";

type Shop = { id: string; slug: string; timezone: string };
const HEADING = "sales-card";

/**
 * The Dashboard's sales, today and this month, for owners and managers.
 * Nobody else gets the card, and nothing is read for them. It comes by
 * itself: the Dashboard is there before its figures are.
 */
export function SalesCard({ tenant, role }: { tenant: Shop; role: Role }) {
  if (!canReport(role)) return null;
  return (
    <Suspense fallback={<CardWaiting slug={tenant.slug} />}>
      <SalesCardFigures tenant={tenant} />
    </Suspense>
  );
}

export async function SalesCardFigures({ tenant }: { tenant: Shop }) {
  const [db, places] = await Promise.all([
    createClient(),
    getReportPlaces(tenant.id),
  ]);
  const sales = await cardSales(
    asReportDb(db),
    tenant.id,
    tenant.timezone,
    places,
    new Date(),
  );
  return <CardView slug={tenant.slug} sales={sales} />;
}

function CardView({ slug, sales }: { slug: string; sales: CardSales[] }) {
  const { fullDay, month } = useReportText();
  return (
    <CardFrame
      foot={
        sales.some(({ read }) => read.kind === "failed") && (
          <div className="mt-3">
            <TryAgain heading={HEADING} />
          </div>
        )
      }
    >
      {sales.map(({ period, today, read }) => (
        <CardLink
          key={period}
          slug={slug}
          period={period}
          when={period === "today" ? fullDay(today) : month(today.slice(0, 7))}
        >
          <CardAmount read={read} />
        </CardLink>
      ))}
    </CardFrame>
  );
}

/** The figure the database answered, or why there is none: never 0.00 for it. */
function CardAmount({ read }: Pick<CardSales, "read">) {
  const t = useTranslations("Reports");
  const { money } = useReportText();
  if (read.kind !== "ready")
    return (
      <span role="alert" className="min-w-0 text-sm text-destructive">
        {read.kind === "failed" ? t("card.failed") : t(`problem.${read.kind}`)}
      </span>
    );
  return (
    <span
      data-testid="sales-card-amount"
      className="text-lg font-semibold tabular-nums"
    >
      {money(read.data.totals.sales, read.data.currency)}
    </span>
  );
}

function CardWaiting({ slug }: { slug: string }) {
  const t = useTranslations("Common");
  return (
    <CardFrame>
      {cardPeriods.map((period) => (
        <CardLink key={period} slug={slug} period={period} when="&nbsp;">
          <span className="text-sm text-muted-foreground">{t("loading")}</span>
        </CardLink>
      ))}
    </CardFrame>
  );
}

function CardFrame({
  children,
  foot,
}: {
  children: ReactNode;
  foot?: ReactNode;
}) {
  const t = useTranslations("Reports");
  return (
    <section
      aria-labelledby={HEADING}
      data-testid="sales-card"
      className="mb-5 rounded-lg border bg-card p-4"
    >
      <h2 id={HEADING} tabIndex={-1} className="font-semibold outline-none">
        {t("tabs.sales")}
      </h2>
      <div className="mt-2 grid gap-2 sm:grid-cols-2">{children}</div>
      {foot}
    </section>
  );
}

/** A period, and what was sold in it: the way to the page with that period. */
function CardLink({
  slug,
  period,
  when,
  children,
}: {
  slug: string;
  period: CardPeriod;
  when: string;
  children: ReactNode;
}) {
  const t = useTranslations("Reports.period");
  return (
    <Link
      href={cardHref(slug, period)}
      className="flex min-h-16 items-center justify-between gap-3 rounded-md border px-3 py-2 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
    >
      <span className="min-w-0">
        <span className="block">{t(period)}</span>{" "}
        <span className="block text-sm text-muted-foreground">{when}</span>
      </span>{" "}
      {children}
    </Link>
  );
}
