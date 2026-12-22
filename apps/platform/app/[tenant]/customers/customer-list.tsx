"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Search } from "lucide-react";
import { inputClass } from "@/components/form";
import { Chip } from "@/components/order/bits";
import { Button } from "@/components/ui/button";
import {
  appendRows,
  listShows,
  noQuery,
  type CustomerListPage,
  type CustomerListRow,
  type CustomerRefusal,
  type ListQuery,
} from "@/lib/customers";
import { answered } from "@/lib/no-answer";
import { cn } from "@/lib/utils";
import { listCustomers } from "./actions";

const lost: CustomerRefusal = { ok: false, reason: "no_answer" };

/**
 * What was last searched for in each shop, so that Back from a profile finds
 * the list as it was left. In this page's memory only: a name or a phone is
 * never put in an address or stored, and a reload or signing out clears it.
 */
const remembered = new Map<string, ListQuery>();

/** One customer in the list: a card on a phone, a row on a desktop. */
export function CustomerItem({ row, slug }: { row: CustomerListRow; slug: string }) {
  const t = useTranslations("Customers");
  return (
    <li data-testid="customer-row">
      <Link
        href={`/${slug}/customers/${row.id}`}
        className="grid gap-x-4 gap-y-1 px-4 py-3 hover:bg-muted/50 lg:grid-cols-[minmax(0,2fr)_minmax(0,2fr)_minmax(0,1fr)_minmax(0,2fr)] lg:items-center"
      >
        <span className="min-w-0 font-medium break-words">{row.full_name}</span>
        <span className="min-w-0 text-sm break-words text-muted-foreground">
          {row.phone ?? row.email ?? t("list.noContact")}
        </span>
        <span className="text-sm text-muted-foreground empty:hidden lg:empty:block">
          {row.country}
        </span>
        <span className="flex min-w-0 flex-wrap gap-1 empty:hidden">
          {row.do_not_rent && <Chip tone="bad">{t("doNotRent")}</Chip>}
          {row.archived && <Chip>{t("archived")}</Chip>}
          {row.tags.map((tag) => (
            <Chip key={tag} tone="info" className="max-w-full">
              <span className="truncate">{tag}</span>
            </Chip>
          ))}
        </span>
      </Link>
    </li>
  );
}

/**
 * The Customers list (customer profiles, plan 1.2): one search box, All / Do
 * not rent / Archived, a tag, 50 at a time with "Load more". The search goes
 * to the server in the request's body, so it is in no address, bookmark or
 * access log.
 */
export function CustomerList({ slug, first }: { slug: string; first: CustomerListPage }) {
  const t = useTranslations("Customers");
  const [query, setQuery] = useState<ListQuery>(() => remembered.get(slug) ?? noQuery);
  const [page, setPage] = useState<CustomerListPage>(first);
  const [failed, setFailed] = useState<CustomerRefusal | null>(null);
  const [busy, setBusy] = useState<"search" | "more" | null>(null);
  // Only the latest question's answer is shown.
  const asked = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const list = useRef<HTMLUListElement>(null);

  const run = async (next: ListQuery) => {
    const mine = ++asked.current;
    setBusy("search");
    const answer = await answered(() => listCustomers(slug, next, null), lost);
    if (mine !== asked.current) return;
    setBusy(null);
    setFailed(answer.ok ? null : answer);
    if (answer.ok) setPage(answer);
  };
  const ask = (change: Partial<ListQuery>, wait = 0) => {
    const next = { ...query, ...change };
    setQuery(next);
    remembered.set(slug, next);
    // An answer still on its way is for a question no longer asked.
    asked.current++;
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void run(next), wait);
  };
  // Coming back to a search: the page was drawn with no filter.
  const opened = useRef(query);
  useEffect(() => {
    if (opened.current !== noQuery) void run(opened.current);
    return () => clearTimeout(timer.current);
    // Once, as the list opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadMore = async () => {
    if (!page.next) return;
    const mine = ++asked.current;
    const before = page.rows.length;
    setBusy("more");
    const answer = await answered(() => listCustomers(slug, query, page.next), lost);
    if (mine !== asked.current) return;
    setBusy(null);
    setFailed(answer.ok ? null : answer);
    if (!answer.ok) return;
    setPage({ ok: true, rows: appendRows(page.rows, answer.rows), next: answer.next });
    // The button may be gone: the keyboard goes on at the first new customer.
    requestAnimationFrame(() =>
      list.current?.querySelectorAll<HTMLAnchorElement>("a")[before]?.focus(),
    );
  };

  const filtered = query.q.trim() !== "" || query.tag.trim() !== "" || query.show !== "all";
  const tags = [...new Set(page.rows.flatMap((row) => row.tags))].sort();
  const count = page.rows.length;
  return (
    <>
      <form
        role="search"
        onSubmit={(event) => {
          event.preventDefault();
          ask({});
        }}
        className="space-y-3"
      >
        <div>
          <label htmlFor="customer-list-search" className="mb-1.5 block text-sm font-medium">
            {t("list.search")}
          </label>
          <div className="flex gap-2">
            <input
              id="customer-list-search"
              type="search"
              value={query.q}
              maxLength={200}
              placeholder={t("list.searchHelp")}
              autoComplete="off"
              className={cn(inputClass, "flex-1")}
              onChange={(event) => ask({ q: event.target.value }, 300)}
            />
            <Button type="submit" className="h-11 px-4" aria-label={t("list.search")}>
              <Search aria-hidden />
            </Button>
          </div>
        </div>
        <div className="flex flex-wrap items-end gap-x-6 gap-y-3">
          <div role="group" aria-label={t("list.filters")} className="flex flex-wrap gap-2">
            {listShows.map((show) => (
              <button
                key={show}
                type="button"
                aria-pressed={query.show === show}
                className={cn(
                  "inline-flex h-11 items-center rounded-full border px-4 text-sm whitespace-nowrap hover:bg-muted sm:h-9",
                  query.show === show &&
                    "border-primary bg-primary text-primary-foreground hover:bg-primary/90",
                )}
                onClick={() => ask({ show })}
              >
                {t(`list.show.${show}`)}
              </button>
            ))}
          </div>
          <div className="w-full sm:w-56">
            <label htmlFor="customer-list-tag" className="mb-1.5 block text-sm font-medium">
              {t("list.tag")}
            </label>
            <input
              id="customer-list-tag"
              list="customer-list-tags"
              value={query.tag}
              maxLength={40}
              placeholder={t("list.tagHelp")}
              autoComplete="off"
              className={inputClass}
              onChange={(event) => ask({ tag: event.target.value }, 300)}
            />
            <datalist id="customer-list-tags">
              {tags.map((tag) => (
                <option key={tag} value={tag} />
              ))}
            </datalist>
          </div>
        </div>
      </form>

      <p role="status" data-testid="customer-count" className="mt-5 mb-2 text-sm text-muted-foreground">
        {busy === "search"
          ? t("list.searching")
          : failed
            ? ""
            : t(page.next ? "list.countMore" : "list.count", { count })}
      </p>
      {query.show === "do_not_rent" && (
        <p className="-mt-1 mb-2 text-sm text-muted-foreground">{t("list.archivedToo")}</p>
      )}
      {failed && (
        <div
          role="alert"
          data-testid="customers-failed"
          className="mb-3 space-y-2 rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
        >
          <p>
            {failed.reason === "not_allowed"
              ? t("notAllowed")
              : failed.reason === "not_available"
                ? t("notAvailable")
                : t(failed.reason === "no_answer" ? "readRefusal.no_answer" : "readRefusal.again")}
          </p>
          <Button
            type="button"
            variant="outline"
            className="h-11 text-foreground"
            onClick={() => void run(query)}
          >
            {t("tryAgain")}
          </Button>
        </div>
      )}
      {count === 0 && !failed && busy !== "search" && (
        <p className="rounded-lg border bg-card p-4 text-sm">
          {t(filtered ? "list.noMatch" : "list.noneYet")}
        </p>
      )}
      {count > 0 && (
        <ul
          ref={list}
          aria-busy={busy === "search"}
          className={cn(
            "divide-y rounded-lg border bg-card",
            (busy === "search" || failed) && "opacity-60",
          )}
          data-testid="customer-list"
        >
          {page.rows.map((row) => (
            <CustomerItem key={row.id} row={row} slug={slug} />
          ))}
        </ul>
      )}
      {page.next && !failed && (
        <Button
          type="button"
          variant="outline"
          className="mt-4 h-11 px-6"
          disabled={busy !== null}
          onClick={() => void loadMore()}
        >
          {t(busy === "more" ? "list.loading" : "list.more")}
        </Button>
      )}
    </>
  );
}
