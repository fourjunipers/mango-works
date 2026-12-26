import { z } from "zod";
import { isNotThere } from "./cash-save";
import { salesMethods } from "./report-query";
import { staffChargeReasons } from "./staff-charges";

/**
 * The reports' reads (sales plan, section 5): platform.sales_summary(),
 * sales_rows(), sales_cash_check(), money_owed() and cash_out_by_kind(), as
 * the signed-in member. Every figure on the screens is one the database
 * answered. An answer with a figure missing is a read that failed: it is
 * never filled in, so no page shows 0.00 for something nobody knows.
 *
 * What fails is logged by its name and code alone. An error's text and
 * details can hold amounts (cash_check_remainder's do), and the filters say
 * who and where.
 */
export type ReportFunction =
  | "sales_summary"
  | "sales_rows"
  | "sales_cash_check"
  | "money_owed"
  | "canceled_orders_holding"
  | "cash_out_by_kind";

/** A signed-in member's client on the platform schema. */
export type ReportDb = {
  rpc(
    fn: ReportFunction,
    args: Record<string, unknown>,
  ): PromiseLike<{
    data: unknown;
    error: { code?: string; message: string } | null;
  }>;
};
export const asReportDb = (client: object) => client as ReportDb;

/**
 * Why there is nothing to show. `failed` may be tried again; `unavailable`:
 * the app is ahead of the database; `remainder`: the comparison with the
 * cash close found a difference no row explains, and gives no figure.
 */
export type ReadProblem =
  | "failed"
  | "unavailable"
  | "invalid"
  | "not_allowed"
  | "not_found"
  | "remainder";
export type Read<T> = { kind: "ready"; data: T } | { kind: ReadProblem };

// ------------------------------------------------------------ the answers

/** Satang, or a count: a whole number a JavaScript number holds exactly. */
const whole = z.int();
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const ok = z.literal(true);

/** What a row of the list is: sales_moves()'s lines (tests/db/report-screens.test.ts). */
export const salesLines = [
  "payment",
  "kept_from_deposit",
  "kept_from_hold",
  "refund",
  "payment_undone",
  "chargeback",
  "refund_returned",
  "chargeback_returned",
  "deposit_taken",
  "deposit_given_back",
  "deposit_undone",
  "deposit_returned",
  "deposit_kept",
  "credit_written_off",
  "write_off_reversed",
  "tax_withheld",
] as const;
export type SalesLine = (typeof salesLines)[number];

const period = z.object({
  from: day,
  to: day,
  rows: whole,
  sales: whole,
  vat: whole,
  before_vat: whole,
  orders_paid: whole,
  deposits: whole,
  credit_kept: whole,
  tax_withheld: whole,
});
const method = z.enum(salesMethods).nullable();

const summaryAnswer = z.object({
  ok,
  currency: z.string().length(3),
  filters: z.object({
    location_id: z.string().nullable(),
    method,
    recorded_by: z.string().nullable(),
  }),
  filtered: z.boolean(),
  totals: period,
  compare: period,
  change: whole,
  by_method: z.array(
    z.object({
      method,
      received: whole,
      refunded: whole,
      undone: whole,
      net: whole,
    }),
  ),
  kept: z.object({ from_deposits: whole, from_holds: whole }),
  bank: z.object({ taken_back: whole, returned: whole, net: whole }),
  deposits: z.object({
    taken: whole,
    given_back: whole,
    undone: whole,
    returned: whole,
    kept: whole,
    by_method: z.array(
      z.object({ method, taken: whole, given_back: whole, undone: whole }),
    ),
  }),
  by_day: z.array(z.object({ day, rows: whole, sales: whole, vat: whole })),
  by_month: z.array(
    z.object({
      month: z.string().regex(/^\d{4}-\d{2}$/),
      rows: whole,
      sales: whole,
      vat: whole,
    }),
  ),
});
export type SalesSummary = z.infer<typeof summaryAnswer>;

const row = z.object({
  payment_id: z.string(),
  order_id: z.string(),
  order_number: whole,
  customer_name: z.string().nullable(),
  /** Text, with its microseconds. */
  at: z.string(),
  day,
  location_id: z.string(),
  location_name: z.string(),
  timezone: z.string(),
  entered_day: day,
  line: z.enum(salesLines),
  method,
  is_sale: z.boolean(),
  amount: whole,
  sales: whole,
  deposits: whole,
  credit_kept: whole,
  tax_withheld: whole,
  vat: whole,
  before_vat: whole,
  recorded_by: z.string().nullable(),
  recorded_by_name: z.string().nullable(),
  /** What of it paid extra charges typed by staff: the row's name (sales-line.ts), in no figure. */
  extra_charges: z.array(
    z.object({ reason: z.enum(staffChargeReasons), amount: whole }),
  ),
});
export type SalesRow = z.infer<typeof row>;

/** The next page's start: goes back exactly as it came, never through a Date. */
const cursor = z.object({ at: z.string(), id: z.string() });
export type SalesCursor = z.infer<typeof cursor>;

const rowsAnswer = z.object({
  ok,
  rows: z.array(row),
  next: cursor.nullable(),
});
export type SalesPage = z.infer<typeof rowsAnswer>;

export const sentenceKinds = [
  "before_first_close",
  "not_counted_yet",
  "counted_in_other_close",
  "also_from_other_day",
  "also_from_other_place",
] as const;
const sides = z.object({ page: whole, close: whole, difference: whole });
const sentence = z.object({
  kind: z.enum(sentenceKinds),
  money: z.enum(["sales", "deposits"]),
  amount: whole,
  day: day.nullable(),
  location_id: z.string().nullable(),
  location_name: z.string().nullable(),
  close_id: z.string().nullable(),
  rows: z.array(
    z.object({
      payment_id: z.string(),
      order_id: z.string(),
      order_number: whole,
      amount: whole,
    }),
  ),
});
export type CashSentence = z.infer<typeof sentence>;

const cashAnswer = z.object({
  ok,
  currency: z.string().length(3),
  location_id: z.string(),
  day,
  timezone: z.string(),
  today: day,
  ever_closed: z.boolean(),
  close: z
    .object({ id: z.string(), business_date: day, at: z.string() })
    .nullable(),
  sales: sides,
  deposits: sides,
  sentences: z.array(sentence),
});
export type CashCheck = z.infer<typeof cashAnswer>;

const four = z.object({
  due_now: whole,
  due_later: whole,
  credit: whole,
  deposits_held: whole,
});
const owedAnswer = z.object({
  ok,
  currency: z.string().length(3),
  as_of: z.string(),
  totals: four,
  orders: four,
  page: whole,
  page_size: whole,
  total: whole,
  rows: z.array(
    four.extend({
      order_id: z.string(),
      order_number: whole,
      status: z.string(),
      customer_name: z.string().nullable(),
      location_name: z.string().nullable(),
      due_since: z.string().nullable(),
      next_due: z.string().nullable(),
    }),
  ),
});
export type MoneyOwed = z.infer<typeof owedAnswer>;
export type OwedRow = MoneyOwed["rows"][number];

const holdingAnswer = z.object({
  ok,
  currency: z.string().length(3),
  count: whole,
  totals: z.object({ credit: whole, deposits_held: whole }),
  rows: z.array(
    z.object({
      order_id: z.string(),
      order_number: whole,
      customer_name: z.string().nullable(),
      credit: whole,
      deposits_held: whole,
    }),
  ),
});
/** The canceled orders that still hold money: all counted, the newest 20 listed. */
export type CanceledHolding = z.infer<typeof holdingAnswer>;

const cashOutAnswer = z.object({
  ok,
  currency: z.string().length(3),
  total: whole,
  count: whole,
  by_kind: z.array(z.object({ kind: z.string(), amount: whole, count: whole })),
  by_day: z.array(z.object({ day, amount: whole, count: whole })),
});
export type CashOut = z.infer<typeof cashOutAnswer>;

// ------------------------------------------------------------ the calls

const refusal = z.object({
  ok: z.literal(false),
  reason: z.enum(["not_allowed", "not_found"]),
});

async function read<T>(
  db: ReportDb,
  fn: ReportFunction,
  args: Record<string, unknown>,
  answer: z.ZodType<T>,
): Promise<Read<T>> {
  let data: unknown;
  let error: { code?: string; message: string } | null;
  try {
    ({ data, error } = await db.rpc(fn, args));
  } catch {
    console.error("report read failed", fn, "no answer");
    return { kind: "failed" };
  }
  if (error) {
    if (isNotThere(error)) return { kind: "unavailable" };
    if (error.code === "22023") return { kind: "invalid" };
    console.error("report read failed", fn, error.code ?? "no code");
    return error.code === "P0001" && error.message === "cash_check_remainder"
      ? { kind: "remainder" }
      : { kind: "failed" };
  }
  const refused = refusal.safeParse(data);
  if (refused.success) return { kind: refused.data.reason };
  const read = answer.safeParse(data);
  if (read.success) return { kind: "ready", data: read.data };
  // Only that it was not the answer: zod's own words can quote a value.
  console.error("report read failed", fn, "unknown answer");
  return { kind: "failed" };
}

/** The four dates are always all sent; the three filters when they are set. */
export type SalesFilters = {
  from: string;
  to: string;
  compare_from: string;
  compare_to: string;
  location_id?: string;
  method?: string;
  recorded_by?: string;
};

export const salesSummary = (
  db: ReportDb,
  tenantId: string,
  filters: SalesFilters,
) =>
  read(
    db,
    "sales_summary",
    { p_tenant_id: tenantId, p_filters: filters },
    summaryAnswer,
  );

export const salesRows = (
  db: ReportDb,
  tenantId: string,
  filters: SalesFilters,
  after: SalesCursor | null,
  limit: number,
) =>
  read(
    db,
    "sales_rows",
    {
      p_tenant_id: tenantId,
      p_filters: filters,
      p_cursor: after,
      p_limit: limit,
    },
    rowsAnswer,
  );

export const salesCashCheck = (
  db: ReportDb,
  tenantId: string,
  locationId: string,
  onDay: string,
) =>
  read(
    db,
    "sales_cash_check",
    { p_tenant_id: tenantId, p_location_id: locationId, p_day: onDay },
    cashAnswer,
  );

export const moneyOwed = (
  db: ReportDb,
  tenantId: string,
  filters: { location_id?: string; page: number; page_size: number },
) =>
  read(
    db,
    "money_owed",
    { p_tenant_id: tenantId, p_filters: filters },
    owedAnswer,
  );

export const canceledOrdersHolding = (db: ReportDb, tenantId: string) =>
  read(db, "canceled_orders_holding", { p_tenant_id: tenantId }, holdingAnswer);

export const cashOutByKind = (
  db: ReportDb,
  tenantId: string,
  filters: { from: string; to: string; location_id?: string },
) =>
  read(
    db,
    "cash_out_by_kind",
    { p_tenant_id: tenantId, p_filters: filters },
    cashOutAnswer,
  );
