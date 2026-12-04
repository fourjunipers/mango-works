/**
 * The Orders list (Phase 3 stage 10; plan §9, SPEC › Staff app 2): one search
 * box, quick filters and the full filters, all kept in the address (so they
 * work with the keyboard, Back and bookmarks), turned into stage 7's
 * platform.order_list() filters. Nothing here reads or writes.
 *
 * The search goes to the read as typed: "#12" is that order only; else an
 * order number, its code, the customer's name, a phone (only when what is
 * typed looks like one: digits, spaces, +, -, dots and brackets, 3 digits
 * or more, a leading national 0 matching without it), or a plate or gear
 * label.
 */
import {
  addCalendarDays,
  dateInZone,
  fromLocalInput,
  type CalendarDate,
} from "./shop-time";

export const quickFilters = [
  "all",
  "today",
  "upcoming",
  "outNow",
  "overdue",
  "unpaid",
] as const;
export type QuickFilter = (typeof quickFilters)[number];

/** The order badge's statuses (order_list's `statuses`). */
export const listStatuses = [
  "held",
  "draft",
  "requested",
  "reserved",
  "picked_up",
  "mixed",
  "returned",
  "archived",
  "canceled",
] as const;
export type ListStatus = (typeof listStatuses)[number];

export const paymentStatuses = [
  "none",
  "unpaid",
  "partly_paid",
  "paid",
  "credit",
] as const;
export type PaymentStatus = (typeof paymentStatuses)[number];

export const channels = [
  "walk_in",
  "phone",
  "booking_page",
  "marketplace",
  "api",
] as const;
export type Channel = (typeof channels)[number];

export const sorts = ["created_at", "number", "pickup", "return"] as const;
export type Sort = (typeof sorts)[number];

export const pageSize = 25;
/** order_list() refuses a longer search. */
export const maxSearch = 200;

/** What the address asks for. Every field is checked: anything else is left out. */
export type ListQuery = {
  q: string;
  filter: QuickFilter;
  statuses: ListStatus[];
  payment: PaymentStatus[];
  channels: Channel[];
  atRisk: boolean;
  shortage: boolean;
  overdue: boolean;
  place: string | null;
  /** Calendar dates "YYYY-MM-DD" in the shop's zone: rentals overlapping [from, to]. */
  from: string | null;
  to: string | null;
  sort: Sort | null;
  dir: "asc" | "desc" | null;
  page: number;
};

type Params = Record<string, string | string[] | undefined>;

const many = (v: string | string[] | undefined): string[] =>
  v === undefined ? [] : Array.isArray(v) ? v : [v];
const one = (v: string | string[] | undefined): string =>
  (Array.isArray(v) ? v[0] : v) ?? "";
const pick = <T extends string>(all: readonly T[], v: string[]): T[] =>
  all.filter((x) => v.includes(x));
const isDay = (v: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
const isUuid = (v: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

export function parseListQuery(params: Params): ListQuery {
  const filter = one(params.filter) as QuickFilter;
  const sort = one(params.sort) as Sort;
  const dir = one(params.dir);
  const page = Number(one(params.page));
  const from = one(params.from);
  const to = one(params.to);
  const place = one(params.place);
  return {
    q: one(params.q).trim().slice(0, maxSearch),
    filter: quickFilters.includes(filter) ? filter : "all",
    statuses: pick(listStatuses, many(params.status)),
    payment: pick(paymentStatuses, many(params.pay)),
    channels: pick(channels, many(params.channel)),
    atRisk: one(params.atRisk) === "1",
    shortage: one(params.shortage) === "1",
    overdue: one(params.overdue) === "1",
    place: isUuid(place) ? place : null,
    from: isDay(from) ? from : null,
    to: isDay(to) ? to : null,
    sort: sorts.includes(sort) ? sort : null,
    dir: dir === "asc" || dir === "desc" ? dir : null,
    page: Number.isInteger(page) && page >= 1 && page <= 100_000 ? page : 1,
  };
}

/** How many of the full filters are in use (the "More filters" button says so). */
export function fullFilterCount(q: ListQuery): number {
  return (
    (q.statuses.length > 0 ? 1 : 0) +
    (q.payment.length > 0 ? 1 : 0) +
    (q.channels.length > 0 ? 1 : 0) +
    (q.atRisk ? 1 : 0) +
    (q.shortage ? 1 : 0) +
    (q.overdue ? 1 : 0) +
    (q.place ? 1 : 0) +
    (q.from || q.to ? 1 : 0)
  );
}

/** The statuses of an order that is still on: neither canceled nor archived. */
const live: ListStatus[] = [
  "held",
  "draft",
  "requested",
  "reserved",
  "picked_up",
  "mixed",
  "returned",
];

const startOf = (day: CalendarDate, timeZone: string): string => {
  const pad = (n: number) => String(n).padStart(2, "0");
  const local = `${day.year}-${pad(day.month)}-${pad(day.day)}T00:00`;
  return fromLocalInput(local, timeZone)!.toISOString();
};
const dayOf = (text: string): CalendarDate => {
  const [year, month, day] = text.split("-").map(Number);
  return { year, month, day };
};

/** order_list()'s filters (p_filters) for the address, judged at `now` in the shop's zone. */
export function listFilters(
  q: ListQuery,
  now: Date,
  timeZone: string,
): Record<string, unknown> {
  const f: Record<string, unknown> = {};
  const today = dateInZone(now, timeZone);
  switch (q.filter) {
    case "today":
      // Orders with a rental on the go today (overlapping the shop's day).
      f.statuses = live;
      f.from = startOf(today, timeZone);
      f.to = startOf(addCalendarDays(today, 1), timeZone);
      f.sort = "pickup";
      f.direction = "asc";
      break;
    case "upcoming":
      f.statuses = ["held", "requested", "reserved"];
      f.from = now.toISOString();
      f.sort = "pickup";
      f.direction = "asc";
      break;
    case "outNow":
      // An order is out while a rental of it is: picked up, or mixed.
      f.statuses = ["picked_up", "mixed"];
      f.sort = "return";
      f.direction = "asc";
      break;
    case "overdue":
      f.overdue = true;
      f.sort = "return";
      f.direction = "asc";
      break;
    case "unpaid":
      f.payment_statuses = ["unpaid", "partly_paid"];
      break;
  }
  // The full filters, on top of the quick one (a status chosen replaces its statuses).
  if (q.statuses.length > 0) f.statuses = q.statuses;
  if (q.payment.length > 0) f.payment_statuses = q.payment;
  if (q.channels.length > 0) f.channels = q.channels;
  if (q.atRisk) f.at_risk = true;
  if (q.shortage) f.shortage = true;
  if (q.overdue) f.overdue = true;
  if (q.place) f.location_id = q.place;
  if (q.from) f.from = startOf(dayOf(q.from), timeZone);
  if (q.to) f.to = startOf(addCalendarDays(dayOf(q.to), 1), timeZone);
  // A "to" before "from" would be refused: the two are swapped.
  if (
    typeof f.from === "string" &&
    typeof f.to === "string" &&
    f.to <= f.from
  ) {
    if (q.from && q.to) {
      f.from = startOf(dayOf(q.to), timeZone);
      f.to = startOf(addCalendarDays(dayOf(q.from), 1), timeZone);
    } else delete f.from;
  }
  if (q.sort) f.sort = q.sort;
  if (q.dir) f.direction = q.dir;
  if (q.q) f.q = q.q;
  f.page = q.page;
  f.page_size = pageSize;
  return f;
}

/** The address for the list with some of the query changed (page back to 1 unless given). */
export function listHref(
  slug: string,
  q: ListQuery,
  change: Partial<ListQuery> = {},
): string {
  const next = { ...q, page: 1, ...change };
  const s = new URLSearchParams();
  if (next.q) s.set("q", next.q);
  if (next.filter !== "all") s.set("filter", next.filter);
  for (const v of next.statuses) s.append("status", v);
  for (const v of next.payment) s.append("pay", v);
  for (const v of next.channels) s.append("channel", v);
  if (next.atRisk) s.set("atRisk", "1");
  if (next.shortage) s.set("shortage", "1");
  if (next.overdue) s.set("overdue", "1");
  if (next.place) s.set("place", next.place);
  if (next.from) s.set("from", next.from);
  if (next.to) s.set("to", next.to);
  if (next.sort) s.set("sort", next.sort);
  if (next.dir) s.set("dir", next.dir);
  if (next.page > 1) s.set("page", String(next.page));
  const text = s.toString();
  return `/${slug}/orders${text ? `?${text}` : ""}`;
}

/** One row of order_list(). */
export type OrderListRow = {
  id: string;
  number: number;
  code: string;
  status: ListStatus;
  channel: Channel;
  currency: string;
  created_at: string;
  customer_name: string | null;
  first_pickup_at: string | null;
  last_return_at: string | null;
  products: string[];
  plates: string[];
  total: number;
  balance: number;
  payment_status: PaymentStatus;
  shortage: boolean;
  at_risk: boolean;
  overdue: boolean;
};

export type OrderListAnswer = {
  ok: true;
  total: number;
  page: number;
  page_size: number;
  rows: OrderListRow[];
};

/** Whether an instant falls in the same calendar year as `now`, in a time zone. */
export function sameYear(iso: string, now: Date, timeZone: string): boolean {
  return (
    dateInZone(new Date(iso), timeZone).year === dateInZone(now, timeZone).year
  );
}

/**
 * An order list date as the page shows it: day, month and time in the
 * shop's zone, with the year only when it is not this year there (review
 * of PR 109).
 */
export function listWhen(
  iso: string,
  now: Date,
  timeZone: string,
  locale: string,
): string {
  return new Intl.DateTimeFormat(locale, {
    timeZone,
    day: "numeric",
    month: "short",
    ...(sameYear(iso, now, timeZone) ? {} : { year: "numeric" }),
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(iso));
}

/** How many pages, at least one. */
export function pageCount(a: Pick<OrderListAnswer, "total" | "page_size">) {
  // `total` is how many orders matched, not money.
  const found = a.total;
  return Math.max(1, Math.ceil(found / a.page_size));
}
