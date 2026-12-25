import { periodChoices, type PeriodChoice } from "./sales-period";

/**
 * What the address of a report asks for (sales plan, section 3). A filter
 * that can't be read is a `problem` the page says: leaving it out would show
 * more than was asked for, and look right.
 */
export const salesMethods = [
  "cash",
  "transfer",
  "card",
  "promptpay",
  "terminal",
  "deposit",
  "other",
] as const;
export type SalesMethod = (typeof salesMethods)[number];

export const reports = ["sales", "owed", "cash-out"] as const;
export type Report = (typeof reports)[number];

export type ReportQuery = {
  period: PeriodChoice;
  /** The own dates as typed; used only with "own", and judged there. */
  from: string;
  to: string;
  place: string | null;
  method: SalesMethod | null;
  who: string | null;
  /** The location of the cash comparison, when every location is shown. */
  drawer: string | null;
  /** Money owed is paged by number. */
  page: number;
  problem: boolean;
};

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const isId = (value: unknown): value is string =>
  typeof value === "string" && UUID.test(value);

export function parseReportQuery(
  params: Record<string, string | string[] | undefined>,
): ReportQuery {
  let problem = false;
  /** One value, checked; "" and none are `none`, anything else a problem. */
  function read<T, N>(name: string, check: (v: string) => T | undefined, none: N) {
    const value = params[name];
    if (value === undefined || value === "") return none;
    const found = typeof value === "string" ? check(value) : undefined;
    if (found === undefined) problem = true;
    return found ?? none;
  }
  const id = (v: string) => (isId(v) ? v : undefined);
  const query = {
    period: read("period", (v) => periodChoices.find((p) => p === v), "today" as const),
    from: read("from", (v) => v, ""),
    to: read("to", (v) => v, ""),
    place: read("place", id, null),
    method: read("method", (v) => salesMethods.find((m) => m === v), null),
    who: read("who", id, null),
    drawer: read("drawer", id, null),
    page: read("page", (v) => (/^[1-9]\d{0,5}$/.test(v) ? Number(v) : undefined), 1),
  };
  return { ...query, problem };
}

/** An address's query as a page gets it: a name given twice is a list. */
export const queryParams = (search: URLSearchParams) =>
  Object.fromEntries(
    [...new Set(search.keys())].map((name) => {
      const all = search.getAll(name);
      return [name, all.length > 1 ? all : all[0]];
    }),
  );

/** The address of a report, with some of the query changed. */
export function reportHref(
  slug: string,
  report: Report | "sales/export",
  query: ReportQuery,
  change: Partial<ReportQuery> = {},
): string {
  const next = { ...query, ...change };
  const s = new URLSearchParams();
  if (next.period !== "today") s.set("period", next.period);
  if (next.period === "own") {
    if (next.from) s.set("from", next.from);
    if (next.to) s.set("to", next.to);
  }
  if (next.place) s.set("place", next.place);
  if (next.method) s.set("method", next.method);
  if (next.who) s.set("who", next.who);
  if (next.drawer) s.set("drawer", next.drawer);
  if (next.page > 1) s.set("page", String(next.page));
  const text = s.toString();
  return `/${slug}/reports/${report}${text ? `?${text}` : ""}`;
}

/** Money owed's pages: how many there are, and the ones beside this one. */
export function owedPages(page: number, size: number, orders: number) {
  const pages = Math.max(1, Math.ceil(orders / size));
  return {
    pages,
    beyond: page > pages,
    before: page > 1 && page <= pages ? page - 1 : null,
    after: page < pages ? page + 1 : null,
  };
}
