import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { createClient } from "@mango/db/platform-server";
import { inputClass } from "@/components/form";
import { Chip } from "@/components/order/bits";
import { PageHeader } from "@/components/page";
import { MakePaper } from "@/components/papers/make-paper";
import { PaperLinks } from "@/components/papers/paper-links";
import { CsvButton } from "@/components/reports/csv-button";
import { Button } from "@/components/ui/button";
import { papersPage } from "@/lib/papers-data";
import { isMoneyOut, moneyPaperKinds } from "@/lib/papers-kinds";
import { canPapers } from "@/lib/papers-permissions";
import { papersQuery, parsePapersQuery } from "@/lib/papers-query";
import { dayText, momentText, reportMoney } from "@/lib/report-format";
import { requireMembership } from "@/lib/session";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Papers");
  return { title: t("title") };
}

const orderLink =
  "inline-flex min-h-11 items-center rounded-md px-2 text-sm font-medium underline underline-offset-4 hover:bg-muted";

/**
 * Papers (documents-and-emails.md §9; part 2.1): every paper of the shop,
 * the missing ones first with their button, then the refunds somebody should
 * look at, and the bookkeeper's CSV.
 * Owners and managers; anyone else is told the page does not exist.
 */
export default async function PapersPage({
  params,
  searchParams,
}: PageProps<"/[tenant]/papers">) {
  const { tenant: slug } = await params;
  const { membership } = await requireMembership(slug);
  const { role, tenant } = membership;
  if (!canPapers(role, "list")) notFound();
  const filters = parsePapersQuery(await searchParams);
  const [t, locale, read] = await Promise.all([
    getTranslations("Papers"),
    getLocale(),
    papersPage(await createClient(), tenant.id, filters),
  ]);
  const header = <PageHeader title={t("title")} intro={t("intro")} />;
  if (read.kind !== "ready")
    return (
      <>
        {header}
        <p role="alert" className="max-w-3xl rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm text-destructive">
          {t(`problem.${read.kind}`)}
        </p>
      </>
    );
  const { on, papers, missing, look, next } = read.data;
  if (!on)
    return (
      <>
        {header}
        <div data-testid="papers-off" className="max-w-3xl space-y-2 rounded-lg border bg-card p-4">
          <p>{t("off")}</p>
          {canPapers(role, "settings") ? (
            <Link href={`/${slug}/settings/papers`} className="inline-flex min-h-11 items-center font-medium underline underline-offset-4">
              {t("toSettings")}
            </Link>
          ) : (
            <p className="text-sm text-muted-foreground">{t("offOwner")}</p>
          )}
        </div>
      </>
    );

  const money = (minor: number, currency: string) => reportMoney(minor, currency, locale);
  const day = (date: string) =>
    dayText(date, locale, { day: "numeric", month: "short", year: "numeric" });
  const { before, ...chosen } = filters;
  const some = Object.keys(chosen).length > 0;
  return (
    <>
      {header}
      <div className="max-w-4xl space-y-6">
        {missing.length > 0 && (
          <section
            aria-labelledby="papers-missing"
            data-testid="papers-missing"
            className="rounded-lg border border-destructive/40 bg-card p-4"
          >
            <h2 id="papers-missing" className="font-semibold text-destructive">
              {t("missingList.title", { count: missing.length })}
            </h2>
            <p className="text-sm text-muted-foreground">{t("missingList.help")}</p>
            <ul className="mt-2 divide-y">
              {missing.map((m) => (
                <li key={m.paymentId} data-testid="missing-paper" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
                  <div className="min-w-0">
                    <p className="text-sm">
                      <span className="font-medium">{t(`kind.${m.kind}`)}</span>{" "}
                      <span className="tabular-nums">{money(m.amount, m.currency)}</span>
                    </p>
                    <p className="flex flex-wrap items-center text-sm text-muted-foreground">
                      {momentText(m.at, tenant.timezone, locale)}{" "}
                      <Link href={`/${slug}/orders/${m.orderId}`} className={orderLink}>
                        {t("list.order", { number: String(m.orderNumber) })}
                      </Link>
                    </p>
                  </div>
                  <MakePaper slug={slug} paymentId={m.paymentId} />
                </li>
              ))}
            </ul>
          </section>
        )}

        {look.length > 0 && (
          <section aria-labelledby="papers-look" data-testid="papers-look" className="rounded-lg border border-highlight-border bg-card p-4">
            <h2 id="papers-look" className="font-semibold">
              {t("lookList.title", { count: look.length })}
            </h2>
            <p className="text-sm text-muted-foreground">{t("lookList.help")}</p>
            <ul className="mt-2 divide-y">
              {look.map((l) => (
                <li key={l.paymentId} data-testid="look-refund" className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2">
                  <div className="min-w-0">
                    <p className="text-sm">
                      <span className="font-medium tabular-nums">{l.paper?.code ?? t("missing")}</span>{" "}
                      <span className="tabular-nums">{money(-l.amount, l.currency)}</span>
                    </p>
                    <p className="flex flex-wrap items-center text-sm text-muted-foreground">
                      {momentText(l.at, tenant.timezone, locale)}{" "}
                      <Link href={`/${slug}/orders/${l.orderId}`} className={orderLink}>
                        {t("list.order", { number: String(l.orderNumber) })}
                      </Link>
                    </p>
                  </div>
                  {l.paper && <PaperLinks slug={slug} id={l.paper.id} code={l.paper.code} />}
                </li>
              ))}
            </ul>
          </section>
        )}

        <form method="get" className="grid grid-cols-2 items-end gap-3 sm:grid-cols-4 print:hidden">
          <label className="col-span-2 space-y-1.5 text-sm font-medium sm:col-span-1">
            <span className="block">{t("filter.kind")}</span>
            <select name="kind" defaultValue={filters.kind ?? ""} className={inputClass}>
              <option value="">{t("filter.all")}</option>
              {moneyPaperKinds.map((kind) => (
                <option key={kind} value={kind}>
                  {t(`kind.${kind}`)}
                </option>
              ))}
            </select>
          </label>
          <label className="min-w-0 space-y-1.5 text-sm font-medium">
            <span className="block">{t("filter.from")}</span>
            <input type="date" name="from" defaultValue={filters.from} className={inputClass} />
          </label>
          <label className="min-w-0 space-y-1.5 text-sm font-medium">
            <span className="block">{t("filter.to")}</span>
            <input type="date" name="to" defaultValue={filters.to} className={inputClass} />
          </label>
          <div className="col-span-2 flex gap-2 sm:col-span-1">
            <Button type="submit" variant="outline" className="h-11 px-4">
              {t("filter.apply")}
            </Button>
            {some && (
              <Link href={`/${slug}/papers`} className={orderLink}>
                {t("filter.clear")}
              </Link>
            )}
          </div>
        </form>

        <CsvButton key={papersQuery(chosen)} href={`/${slug}/papers/export${papersQuery(chosen)}`} />

        <section aria-labelledby="papers-list" className="rounded-lg border bg-card p-4">
          <h2 id="papers-list" className="font-semibold">
            {t("list.title")}
          </h2>
          {papers.length === 0 ? (
            <p className="mt-2 text-sm">{t("list.none")}</p>
          ) : (
            <ul className="mt-2 divide-y">
              {papers.map((p) => (
                <li key={p.id} data-testid="paper-row" className="flex flex-wrap items-center justify-between gap-x-3 py-2">
                  <div className="min-w-0 flex-1 basis-64">
                    <p className="flex items-baseline justify-between gap-3">
                      <span className="font-medium tabular-nums">{p.code}</span>{" "}
                      <span className="tabular-nums" data-testid="paper-total">
                        {money(isMoneyOut(p.kind) ? -p.total : p.total, p.currency)}
                      </span>
                    </p>{" "}
                    <p className="text-sm break-words">{p.buyer ?? t("list.walkIn")}</p>{" "}
                    <p className="text-sm text-muted-foreground">
                      {[
                        day(p.date),
                        t(`kind.${p.kind}`),
                        p.corrects && t("list.corrects", { code: p.corrects }),
                      ]
                        .filter(Boolean)
                        .join(" · ")}{" "}
                      {p.canceled && <Chip tone="bad">{t("list.canceled")}</Chip>}
                    </p>
                  </div>
                  <div className="-ml-2 flex flex-wrap items-center">
                    <PaperLinks slug={slug} id={p.id} code={p.code} />
                    <Link href={`/${slug}/orders/${p.orderId}`} className={orderLink}>
                      {t("list.order", { number: String(p.orderNumber) })}
                    </Link>
                  </div>
                </li>
              ))}
            </ul>
          )}
          <div className="mt-2 flex flex-wrap gap-2 empty:hidden">
            {next && (
              <Link href={`/${slug}/papers${papersQuery({ ...chosen, before: next })}`} className={orderLink}>
                {t("list.older")}
              </Link>
            )}
            {before && (
              <Link href={`/${slug}/papers${papersQuery(chosen)}`} className={orderLink}>
                {t("list.newest")}
              </Link>
            )}
          </div>
        </section>
      </div>
    </>
  );
}
