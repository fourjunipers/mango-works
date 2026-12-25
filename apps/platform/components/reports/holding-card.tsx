import { Suspense } from "react";
import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { createClient } from "@mango/db/platform-server";
import { canReport } from "@/lib/report-permissions";
import type { Role } from "@/lib/roles";
import {
  asReportDb,
  canceledOrdersHolding,
  type CanceledHolding,
  type Read,
} from "@/lib/sales-data";
import { useReportText } from "./bits";
import { TryAgain } from "./try-again";

type Shop = { id: string; slug: string };
const HEADING = "holding-card";

/**
 * The Dashboard's canceled orders that still hold a deposit or credit, for
 * owners and managers. Nobody else gets the card, and nothing is read for
 * them. With no such order there is no card; it comes by itself, after the
 * Dashboard is there.
 */
export function HoldingCard({ tenant, role }: { tenant: Shop; role: Role }) {
  if (!canReport(role)) return null;
  return (
    <Suspense fallback={null}>
      <HoldingCardRead tenant={tenant} />
    </Suspense>
  );
}

export async function HoldingCardRead({ tenant }: { tenant: Shop }) {
  const read = await canceledOrdersHolding(
    asReportDb(await createClient()),
    tenant.id,
  );
  return <HoldingCardView slug={tenant.slug} read={read} />;
}

export function HoldingCardView({
  slug,
  read,
}: {
  slug: string;
  read: Read<CanceledHolding>;
}) {
  const t = useTranslations("Reports");
  const { money, count } = useReportText();
  // The app is ahead of its database: the card arrives with the update.
  if (read.kind === "unavailable") return null;
  if (read.kind === "ready" && read.data.count === 0) return null;
  return (
    <section
      aria-labelledby={HEADING}
      data-testid="holding-card"
      className="mb-5 rounded-lg border bg-card p-4"
    >
      <h2 id={HEADING} tabIndex={-1} className="font-semibold outline-none">
        {t("holding.title")}
        {read.kind === "ready" && ` · ${count(read.data.count)}`}
      </h2>
      {read.kind === "ready" ? (
        <>
          <ul className="mt-2 divide-y">
            {read.data.rows.map((row) => (
              <li key={row.order_id} data-testid="holding-row">
                <Link
                  href={`/${slug}/orders/${row.order_id}`}
                  className="flex min-h-11 items-center gap-3 rounded-md py-2 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block break-words">
                      {t("list.order", { number: String(row.order_number) })}
                      {row.customer_name && ` · ${row.customer_name}`}
                    </span>{" "}
                    <span className="block text-sm text-muted-foreground tabular-nums">
                      {[
                        row.deposits_held !== 0 &&
                          t("holding.deposit", {
                            amount: money(row.deposits_held, read.data.currency),
                          }),
                        row.credit !== 0 &&
                          t("holding.credit", {
                            amount: money(row.credit, read.data.currency),
                          }),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                  <ChevronRight
                    aria-hidden
                    className="size-5 shrink-0 text-muted-foreground"
                  />
                </Link>
              </li>
            ))}
          </ul>
          {read.data.count > read.data.rows.length && (
            <Link
              href={`/${slug}/reports/owed`}
              className="mt-2 inline-flex min-h-11 items-center text-sm underline underline-offset-4"
            >
              {t("tabs.owed")}
            </Link>
          )}
        </>
      ) : (
        <div className="mt-2 space-y-3">
          <p role="alert" className="text-sm text-destructive">
            {t("card.failed")}
          </p>
          <TryAgain heading={HEADING} />
        </div>
      )}
    </section>
  );
}
