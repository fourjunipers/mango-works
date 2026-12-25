import type { Metadata } from "next";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ChevronLeft, ChevronRight, Plus, Search } from "lucide-react";
import { inputClass } from "@/components/form";
import { PageHeader } from "@/components/page";
import { OrderRow } from "@/components/order/order-row";
import { Button, buttonVariants } from "@/components/ui/button";
import { requireTab } from "@/lib/access";
import { canBooking } from "@/lib/booking-permissions";
import {
  channels,
  fullFilterCount,
  listFilters,
  listHref,
  listStatuses,
  pageCount,
  parseListQuery,
  paymentStatuses,
  quickFilters,
  sorts,
  type OrderListRow,
} from "@/lib/order-list";
import { getBookingPageFull, getOrderList, getPlaces } from "@/lib/order-list-data";
import { cn } from "@/lib/utils";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Nav");
  return { title: t("orders") };
}

/**
 * Orders tab (SPEC › Staff app 2; Phase 3 stage 10): one search box (order
 * number, name, phone, plate), quick filters (today, upcoming, out now,
 * overdue, unpaid) and the full filters (status, payment, channel, at risk,
 * shortage, overdue, place, dates), paged, through stage 7's order_list().
 * Everything is in the address, so a filter works with the keyboard, Back
 * and a bookmark. Owners, managers and staff; a driver opening the tab is
 * told the list is not theirs (the read refuses them too).
 */
export default async function OrdersPage({
  params,
  searchParams,
}: PageProps<"/[tenant]/orders">) {
  const [{ tenant: slug }, raw] = await Promise.all([params, searchParams]);
  const { membership } = await requireTab(slug, "orders");
  const { tenant } = membership;
  const [t, tOrder] = await Promise.all([
    getTranslations("Orders"),
    getTranslations("OrderPage"),
  ]);
  const q = parseListQuery(raw);
  const mayList = canBooking(membership.role, "orders");
  const [answer, places, pageFull] = mayList
    ? await Promise.all([
        getOrderList(tenant.id, listFilters(q, new Date(), tenant.timezone)),
        getPlaces(tenant.id),
        getBookingPageFull(tenant.id),
      ])
    : [{ ok: false as const, reason: "not_allowed" }, [], null];

  const statusWord = (s: OrderListRow["status"]) =>
    s === "mixed" ? t("mixed") : tOrder(`status.${s}`);
  const now = new Date();
  const more = fullFilterCount(q);
  // Hidden fields that keep the rest of the query when one form is sent.
  // `omit` names the address's own parameters (listHref's).
  const keep = (omit: string[]) => {
    const search = new URLSearchParams(listHref(slug, q).split("?")[1] ?? "");
    for (const name of omit) search.delete(name);
    return [...search.entries()].map(([name, value], i) => (
      <input key={`${name}-${i}`} type="hidden" name={name} value={value} />
    ));
  };

  return (
    <>
      <PageHeader
        title={t("title")}
        actions={
          mayList && (
            <Link
              href={`/${slug}/new-order`}
              className={buttonVariants({ className: "h-11 px-4" })}
            >
              <Plus aria-hidden />
              {t("newOrder")}
            </Link>
          )
        }
      />
      {pageFull !== null && (
        <p role="note" className="mb-4 rounded-md border border-highlight-border bg-highlight p-3 text-sm text-highlight-foreground">
          {t("bookingPageFull", { count: pageFull })}
        </p>
      )}
      {!mayList || !answer.ok ? (
        <p
          className="rounded-lg border bg-card p-4 text-sm"
          data-testid="orders-not-allowed"
        >
          {answer.ok === false && answer.reason === "invalid_request"
            ? t("invalid")
            : t("notAllowed")}
        </p>
      ) : (
        <>
          <form role="search" className="flex gap-2" action={`/${slug}/orders`}>
            <label htmlFor="order-search" className="sr-only">
              {t("searchLabel")}
            </label>
            <input
              id="order-search"
              name="q"
              type="search"
              defaultValue={q.q}
              maxLength={200}
              placeholder={t("searchPlaceholder")}
              className={cn(inputClass, "flex-1")}
              autoComplete="off"
            />
            {keep(["q", "page"])}
            <Button type="submit" className="h-11 px-4">
              <Search aria-hidden />
              <span className="max-sm:sr-only">{t("searchLabel")}</span>
            </Button>
          </form>
          <nav
            aria-label={t("filters")}
            className="-mx-4 mt-4 overflow-x-auto px-4"
          >
            <ul className="flex gap-2">
              {quickFilters.map((f) => (
                <li key={f}>
                  <Link
                    href={listHref(slug, q, {
                      filter: f,
                      sort: null,
                      dir: null,
                    })}
                    aria-current={f === q.filter ? "page" : undefined}
                    className={cn(
                      "inline-flex h-9 items-center rounded-full border px-4 text-sm whitespace-nowrap hover:bg-muted",
                      f === q.filter &&
                        "border-primary bg-primary text-primary-foreground hover:bg-primary/90",
                    )}
                  >
                    {t(f)}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>

          <details
            className="mt-3 rounded-lg border bg-card"
            open={more > 0 || undefined}
          >
            <summary className="flex min-h-11 cursor-pointer items-center px-4 text-sm font-medium">
              {more > 0
                ? t("moreFiltersCount", { count: more })
                : t("moreFilters")}
            </summary>
            <form
              action={`/${slug}/orders`}
              className="space-y-4 border-t p-4"
              data-testid="full-filters"
            >
              {keep([
                "status",
                "pay",
                "channel",
                "atRisk",
                "shortage",
                "overdue",
                "place",
                "from",
                "to",
                "sort",
                "dir",
                "page",
              ])}
              <CheckList
                legend={t("full.status")}
                name="status"
                options={listStatuses.map((s) => ({
                  value: s,
                  label: statusWord(s),
                  checked: q.statuses.includes(s),
                }))}
              />
              <CheckList
                legend={t("full.payment")}
                name="pay"
                options={paymentStatuses.map((s) => ({
                  value: s,
                  label: t(`payment.${s}`),
                  checked: q.payment.includes(s),
                }))}
              />
              <CheckList
                legend={t("full.channel")}
                name="channel"
                options={channels.map((c) => ({
                  value: c,
                  label: tOrder(`channel.${c}`),
                  checked: q.channels.includes(c),
                }))}
              />
              <fieldset>
                <legend className="text-sm font-medium">
                  {t("full.flags")}
                </legend>
                <div className="mt-1 flex flex-wrap gap-x-5">
                  {(["atRisk", "shortage", "overdue"] as const).map((flag) => (
                    <label
                      key={flag}
                      className="flex min-h-11 items-center gap-2 text-sm"
                    >
                      <input
                        type="checkbox"
                        name={flag}
                        value="1"
                        defaultChecked={q[flag]}
                        className="size-5 accent-primary"
                      />
                      {t(`flags.${flag}`)}
                    </label>
                  ))}
                </div>
              </fieldset>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {places.length > 1 && (
                  <label className="space-y-1 text-sm font-medium">
                    <span className="block">{t("full.place")}</span>
                    <select
                      name="place"
                      defaultValue={q.place ?? ""}
                      className={inputClass}
                    >
                      <option value="">{t("full.anyPlace")}</option>
                      {places.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <label className="space-y-1 text-sm font-medium">
                  <span className="block">{t("full.from")}</span>
                  <input
                    type="date"
                    name="from"
                    defaultValue={q.from ?? ""}
                    className={inputClass}
                  />
                </label>
                <label className="space-y-1 text-sm font-medium">
                  <span className="block">{t("full.to")}</span>
                  <input
                    type="date"
                    name="to"
                    defaultValue={q.to ?? ""}
                    className={inputClass}
                  />
                </label>
                <label className="space-y-1 text-sm font-medium">
                  <span className="block">{t("full.sort")}</span>
                  <select
                    name="sort"
                    defaultValue={q.sort ?? ""}
                    className={inputClass}
                  >
                    <option value="">{t("sort.default")}</option>
                    {sorts.map((s) => (
                      <option key={s} value={s}>
                        {t(`sort.${s}`)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1 text-sm font-medium">
                  <span className="block">{t("full.direction")}</span>
                  <select
                    name="dir"
                    defaultValue={q.dir ?? ""}
                    className={inputClass}
                  >
                    <option value="">{t("sort.default")}</option>
                    <option value="asc">{t("sort.asc")}</option>
                    <option value="desc">{t("sort.desc")}</option>
                  </select>
                </label>
              </div>
              <p className="text-xs text-muted-foreground">
                {t("full.datesHelp")}
              </p>
              <div className="flex flex-wrap items-center gap-3">
                <Button type="submit" className="h-11 px-4">
                  {t("full.apply")}
                </Button>
                {more > 0 && (
                  <Link
                    href={listHref(slug, {
                      ...q,
                      statuses: [],
                      payment: [],
                      channels: [],
                      atRisk: false,
                      shortage: false,
                      overdue: false,
                      place: null,
                      from: null,
                      to: null,
                      sort: null,
                      dir: null,
                    })}
                    className="inline-flex min-h-11 items-center text-sm underline"
                  >
                    {t("full.clear")}
                  </Link>
                )}
              </div>
            </form>
          </details>

          <section aria-labelledby="order-results" className="mt-6">
            {/* A line, not a heading: the page's one heading stays "Orders". */}
            <p
              id="order-results"
              role="status"
              data-testid="order-count"
              className="mb-2 text-sm text-muted-foreground"
            >
              {q.q
                ? t("countFor", { count: answer.total, query: q.q })
                : t("count", { count: answer.total })}
            </p>
            {answer.rows.length === 0 ? (
              <p className="rounded-lg border bg-card p-4 text-sm">
                {t("noMatch")}
              </p>
            ) : (
              <ul
                className="divide-y rounded-lg border bg-card"
                data-testid="order-list"
              >
                <li
                  aria-hidden
                  className="hidden gap-4 px-4 py-2 text-xs font-semibold tracking-wider text-muted-foreground uppercase lg:grid lg:grid-cols-[8rem_minmax(0,1fr)_minmax(0,13rem)_minmax(0,1fr)_13rem]"
                >
                  <span>{t("col.order")}</span>
                  <span>{t("col.customer")}</span>
                  <span>{t("col.dates")}</span>
                  <span>{t("col.vehicles")}</span>
                  <span className="text-right">{t("col.money")}</span>
                </li>
                {answer.rows.map((row) => (
                  <OrderRow
                    key={row.id}
                    row={row}
                    slug={slug}
                    now={now}
                    timeZone={tenant.timezone}
                  />
                ))}
              </ul>
            )}
            {answer.total > answer.page_size && (
              <nav
                aria-label={t("pages")}
                className="mt-4 flex items-center justify-between gap-3"
              >
                {answer.page > 1 ? (
                  <Link
                    href={listHref(slug, q, { page: answer.page - 1 })}
                    className="inline-flex min-h-11 items-center gap-1 rounded-md border bg-card px-3 text-sm hover:bg-muted"
                    rel="prev"
                  >
                    <ChevronLeft aria-hidden className="size-4" />
                    {t("previous")}
                  </Link>
                ) : (
                  <span />
                )}
                <span className="text-sm text-muted-foreground">
                  {t("pageOf", { page: answer.page, pages: pageCount(answer) })}
                </span>
                {answer.page < pageCount(answer) ? (
                  <Link
                    href={listHref(slug, q, { page: answer.page + 1 })}
                    className="inline-flex min-h-11 items-center gap-1 rounded-md border bg-card px-3 text-sm hover:bg-muted"
                    rel="next"
                  >
                    {t("next")}
                    <ChevronRight aria-hidden className="size-4" />
                  </Link>
                ) : (
                  <span />
                )}
              </nav>
            )}
          </section>
        </>
      )}
    </>
  );
}

function CheckList({
  legend,
  name,
  options,
}: {
  legend: string;
  name: string;
  options: { value: string; label: string; checked: boolean }[];
}) {
  return (
    <fieldset>
      <legend className="text-sm font-medium">{legend}</legend>
      <div className="mt-1 flex flex-wrap gap-x-5">
        {options.map((o) => (
          <label
            key={o.value}
            className="flex min-h-11 items-center gap-2 text-sm"
          >
            <input
              type="checkbox"
              name={name}
              value={o.value}
              defaultChecked={o.checked}
              className="size-5 accent-primary"
            />
            {o.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
