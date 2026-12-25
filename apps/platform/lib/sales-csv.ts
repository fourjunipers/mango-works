import { minorDecimal } from "./money";
import {
  salesRows,
  salesSummary,
  type ReadProblem,
  type ReportDb,
  type SalesCursor,
  type SalesFilters,
  type SalesRow,
} from "./sales-data";
import type { SalesMethod } from "./report-query";
import { lineName, type LineWords } from "./sales-line";

/**
 * The CSV of the Sales page (sales plan, section 4 › CSV export): the list
 * of the chosen period and filters, whole or refused. The rows are read
 * 1,000 at a time and then held against the summary's own count and sums:
 * this file adds up only for that check, and what it adds is shown nowhere.
 */

/** The API cuts any answer at 1,000 rows; sales_rows() takes no more either. */
const PAGE = 1000;

const checked = [
  "sales",
  "deposits",
  "credit_kept",
  "tax_withheld",
  "vat",
  "before_vat",
] as const;

export type SalesFile =
  | { kind: "ready"; rows: SalesRow[]; currency: string }
  /** The rows and the summary differ, twice: no file. */
  | { kind: "changed" }
  | { kind: ReadProblem };

async function attempt(
  db: ReportDb,
  tenantId: string,
  filters: SalesFilters,
): Promise<SalesFile> {
  const summary = await salesSummary(db, tenantId, filters);
  if (summary.kind !== "ready") return summary;
  const { totals, currency } = summary.data;
  const rows: SalesRow[] = [];
  let after: SalesCursor | null = null;
  do {
    const page = await salesRows(db, tenantId, filters, after, PAGE);
    if (page.kind !== "ready") return page;
    rows.push(...page.data.rows);
    after = page.data.next;
    // More than the summary counted differs already, and a list that never
    // ends would never be compared.
  } while (after && rows.length <= totals.rows);
  if (after || rows.length !== totals.rows) return { kind: "changed" };
  for (const column of checked) {
    let sum = 0;
    for (const row of rows) sum += row[column];
    if (sum !== totals[column]) return { kind: "changed" };
  }
  return { kind: "ready", rows, currency };
}

/** Every row, or why there is no file. A difference is tried once more. */
export async function exportSales(
  db: ReportDb,
  tenantId: string,
  filters: SalesFilters,
): Promise<SalesFile> {
  const first = await attempt(db, tenantId, filters);
  return first.kind === "changed" ? attempt(db, tenantId, filters) : first;
}

/** A plain number with a point: "-300.00", and "1200" in yen. */
export function csvAmount(minor: number, currency: string): string {
  const text = minorDecimal(BigInt(Math.abs(minor)), currency);
  return minor < 0 ? `-${text}` : text;
}

/**
 * A text cell. A spreadsheet runs one that starts with =, +, - or @ (or
 * their full-width forms, or any of them behind a space, a tab or a line
 * break): an apostrophe in front makes it text again.
 */
export function csvText(text: string): string {
  const harmless = /^[\s\p{C}]*[=+\-@＝＋－＠]/u.test(text) ? `'${text}` : text;
  return /[",\r\n]/.test(harmless)
    ? `"${harmless.replaceAll('"', '""')}"`
    : harmless;
}

export type CsvWords = {
  /** The 16 headings, in the order below. */
  columns: string[];
  method: (method: SalesMethod) => string;
  /** Somebody with no name recorded it. */
  noName: string;
} & Omit<LineWords, "amount">;

/** The time of day at a row's own location: "14:05:09". */
function clocks() {
  // One for each zone: making one for every row is slow in a long file.
  const made = new Map<string, Intl.DateTimeFormat>();
  return ({ at, timezone }: SalesRow): string => {
    let format = made.get(timezone);
    if (!format) {
      format = new Intl.DateTimeFormat("en-GB", {
        timeZone: timezone,
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23",
      });
      made.set(timezone, format);
    }
    return format.format(new Date(at));
  };
}

/**
 * The file: UTF-8 with its mark, so Excel shows Thai. No customer's name,
 * phone or note; the order number leads there.
 */
export function salesCsv(
  rows: readonly SalesRow[],
  currency: string,
  words: CsvWords,
): string {
  const clock = clocks();
  const amount = (minor: number) => csvAmount(minor, currency);
  const who = ({ recorded_by, recorded_by_name: name }: SalesRow) =>
    name?.trim() ? name : recorded_by === null ? "" : words.noName;
  const lines = rows.map((row) =>
    [
      row.day,
      clock(row),
      csvText(row.timezone),
      csvText(row.location_name),
      String(row.order_number),
      csvText(lineName(row, { ...words, amount })),
      row.method ? csvText(words.method(row.method)) : "",
      amount(row.sales),
      amount(row.deposits),
      amount(row.credit_kept),
      amount(row.tax_withheld),
      amount(row.vat),
      amount(row.before_vat),
      currency,
      csvText(who(row)),
      row.entered_day,
    ].join(","),
  );
  return `\uFEFF${[words.columns.map(csvText).join(","), ...lines].join("\r\n")}\r\n`;
}
