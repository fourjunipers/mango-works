/**
 * The CSV of the Sales page (sales plan, section 4 › CSV export): whole or
 * refused, never short without saying so, and with no cell that a
 * spreadsheet runs.
 */
import { describe, expect, it } from "vitest";
import { parseCsvRecords } from "./csv";
import { csvAmount, csvText, exportSales, salesCsv, type CsvWords } from "./sales-csv";
import type { ReportDb, SalesFilters, SalesRow } from "./sales-data";
import { listRow, summary } from "./sales-fixtures";

const filters: SalesFilters = {
  from: "2026-12-01",
  to: "2026-12-23",
  compare_from: "2026-11-01",
  compare_to: "2026-11-23",
};
const columns = ["sales", "deposits", "credit_kept", "tax_withheld", "vat", "before_vat"] as const;
const totalsOf = (rows: SalesRow[]) => ({
  rows: rows.length,
  ...Object.fromEntries(columns.map((c) => [c, rows.reduce((n, r) => n + r[c], 0)])),
});
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** 2,345 rows, a microsecond apart, every third a deposit. */
const many = Array.from({ length: 2345 }, (_, i) =>
  listRow({
    payment_id: uuid(i),
    at: `2026-12-23T05:00:00.${String(999999 - i).padStart(6, "0")}Z`,
    ...(i % 3 === 0
      ? { line: "deposit_taken" as const, is_sale: false, amount: 300000, sales: 0, deposits: 300000, vat: 0, before_vat: 0 }
      : { amount: 10700 + i, sales: 10700 + i, vat: 700, before_vat: 10000 + i }),
  }),
);

/** A shop whose list is `rows`; `lose` changes what one try is answered. */
function shop(rows: SalesRow[], lose: (rows: SalesRow[], attempt: number) => SalesRow[] = (r) => r) {
  const asked: { fn: string; cursor: unknown; limit: unknown }[] = [];
  let attempt = 0;
  const db: ReportDb = {
    rpc: async (fn, args) => {
      asked.push({ fn, cursor: args.p_cursor, limit: args.p_limit });
      if (fn === "sales_summary") {
        attempt++;
        const s = summary();
        return { data: { ...s, totals: { ...s.totals, ...totalsOf(rows) } }, error: null };
      }
      const list = lose(rows, attempt);
      const cursor = args.p_cursor as { at: string; id: string } | null;
      const start = cursor ? list.findIndex((r) => r.payment_id === cursor.id) + 1 : 0;
      const page = list.slice(start, start + Number(args.p_limit));
      const last = page[page.length - 1];
      const more = start + page.length < list.length;
      return {
        data: { ok: true, rows: page, next: more ? { at: last.at, id: last.payment_id } : null },
        error: null,
      };
    },
  };
  return { db, asked, attempts: () => attempt };
}

describe("exportSales", () => {
  it("reads 2,345 rows, 1,000 at a time, by the cursor as it came", async () => {
    const { db, asked, attempts } = shop(many);
    const file = await exportSales(db, "t", filters);
    expect(file.kind).toBe("ready");
    if (file.kind !== "ready") return;
    expect(file.rows.map((r) => r.payment_id)).toEqual(many.map((r) => r.payment_id));
    const pages = asked.filter((a) => a.fn === "sales_rows");
    expect(pages.map((p) => p.limit)).toEqual([1000, 1000, 1000]);
    expect(pages.map((p) => p.cursor)).toEqual([
      null,
      { at: many[999].at, id: many[999].payment_id },
      { at: many[1999].at, id: many[1999].payment_id },
    ]);
    expect(attempts()).toBe(1);
  });

  it("a longer period is read month by month, the newest first, within its own days", async () => {
    // The database goes through a whole period for each page of it: a year
    // of 35,000 rows took 8.4 s in one piece and 3.5 s by month.
    const days = ["2026-10-20", "2026-11-05", "2026-11-30", "2026-12-01", "2026-12-22"];
    const rows = days.map((day, i) => listRow({ payment_id: uuid(i + 1), day })).reverse();
    const asked: unknown[] = [];
    const file = await exportSales(
      {
        rpc: async (fn, args) => {
          if (fn === "sales_summary") {
            const s = summary();
            const month = (m: string) => ({ month: m, rows: 1, sales: 0, vat: 0 });
            return {
              data: { ...s, by_month: ["2026-10", "2026-11", "2026-12"].map(month), totals: { ...s.totals, ...totalsOf(rows) } },
              error: null,
            };
          }
          const { from, to, method } = args.p_filters as Record<string, string>;
          asked.push([from, to, method, args.p_cursor]);
          return { data: { ok: true, rows: rows.filter((r) => r.day >= from && r.day <= to), next: null }, error: null };
        },
      },
      "t",
      { ...filters, from: "2026-10-15", to: "2026-12-22", method: "cash" },
    );
    expect(asked).toEqual([
      ["2026-12-01", "2026-12-22", "cash", null],
      ["2026-11-01", "2026-11-30", "cash", null],
      ["2026-10-15", "2026-10-31", "cash", null],
    ]);
    if (file.kind !== "ready") throw new Error(file.kind);
    expect(file.rows.map((r) => r.day)).toEqual([...days].reverse());
  });

  it("an empty period is an empty file, not a failure", async () => {
    expect(await exportSales(shop([]).db, "t", filters)).toMatchObject({ kind: "ready", rows: [] });
  });

  it("a lost deposit, which leaves Sales equal: one more try, then refused", async () => {
    const { db, attempts } = shop(many, (rows) => rows.filter((_, i) => i !== 1200));
    expect(many[1200].line).toBe("deposit_taken");
    expect(await exportSales(db, "t", filters)).toEqual({ kind: "changed" });
    expect(attempts()).toBe(2);
  });

  it("a payment and a refund of 500.00 both lost: the sums hold, the count does not", async () => {
    const pair = [
      listRow({ payment_id: uuid(9001), amount: 50000, sales: 50000, vat: 0, before_vat: 50000 }),
      listRow({ payment_id: uuid(9002), line: "refund", amount: -50000, sales: -50000, vat: 0, before_vat: -50000 }),
    ];
    const { db } = shop([...many, ...pair], (rows) => rows.slice(0, -2));
    expect(await exportSales(db, "t", filters)).toEqual({ kind: "changed" });
  });

  it("a row read twice in place of another: refused by the sum", async () => {
    const { db } = shop(many, (rows) => [...rows.slice(0, 10), { ...rows[11], payment_id: uuid(8000) }, ...rows.slice(11)]);
    expect(await exportSales(db, "t", filters)).toEqual({ kind: "changed" });
  });

  it.each(columns)("a difference in %s alone is refused", async (column) => {
    const { db } = shop(many, (rows) => rows.map((r, i) => (i === 7 ? { ...r, [column]: r[column] + 1 } : r)));
    expect(await exportSales(db, "t", filters)).toEqual({ kind: "changed" });
  });

  it("a payment that came in while it read: the second try is whole", async () => {
    const { db, attempts } = shop(many, (rows, attempt) => (attempt === 1 ? rows.slice(1) : rows));
    expect(await exportSales(db, "t", filters)).toMatchObject({ kind: "ready" });
    expect(attempts()).toBe(2);
  });

  it("a list that never ends stops", async () => {
    const { db, asked } = shop(many.slice(0, 5));
    const endless: ReportDb = {
      rpc: async (fn, args) => {
        const answer = await db.rpc(fn, args);
        if (fn === "sales_rows") (answer.data as { next: unknown }).next = { at: many[0].at, id: many[0].payment_id };
        return answer;
      },
    };
    expect(await exportSales(endless, "t", filters)).toEqual({ kind: "changed" });
    expect(asked.length).toBeLessThan(10);
  });

  it("a read that fails, or refuses, is that and no file", async () => {
    const { db } = shop(many);
    for (const [answer, kind] of [
      [{ data: null, error: { code: "57014", message: "x" } }, "failed"],
      [{ data: { ok: false, reason: "not_allowed" }, error: null }, "not_allowed"],
      [{ data: { ok: false, reason: "not_found" }, error: null }, "not_found"],
    ] as const)
      for (const failing of ["sales_summary", "sales_rows"]) {
        const broken: ReportDb = {
          rpc: async (fn, args) => (fn === failing ? structuredClone(answer) : db.rpc(fn, args)),
        };
        expect(await exportSales(broken, "t", filters)).toEqual({ kind });
      }
  });
});

const words: CsvWords = {
  columns: ["Date", "Time", "Time zone", "Location", "Order", "What it was", "Method", "Sales", "Deposits", "Credit kept", "Tax withheld", "VAT", "Before VAT", "Currency", "Recorded by", "Entered on"],
  line: (line) => `line:${line}`,
  method: (method) => `method:${method}`,
};

describe("the file", () => {
  const read = (rows: SalesRow[], currency = "THB") => parseCsvRecords(salesCsv(rows, currency, words)).map((r) => r.fields);

  it("starts with the UTF-8 mark and ends every line as Excel does", () => {
    const text = salesCsv([listRow()], "THB", words);
    expect(text.startsWith("\uFEFFDate,")).toBe(true);
    expect(text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    expect(text.endsWith("\r\n")).toBe(true);
  });

  it("one line for one row, in the location's own time", () => {
    const [head, row] = read([
      listRow({
        at: "2026-12-22T17:30:05.000001Z",
        day: "2026-12-23",
        entered_day: "2026-12-24",
        order_number: 1042,
        line: "refund",
        amount: -30000,
        sales: -30000,
        vat: -1963,
        before_vat: -28037,
      }),
    ]);
    expect(head).toEqual(words.columns);
    expect(row).toEqual([
      "2026-12-23", "00:30:05", "Asia/Bangkok", "Patong", "1042", "line:refund", "method:cash",
      "-300.00", "0.00", "0.00", "0.00", "-19.63", "-280.37", "THB", "Nok", "2026-12-24",
    ]);
  });

  it("has no customer's name", () => {
    expect(salesCsv([listRow({ customer_name: "Anna Smith" })], "THB", words)).not.toContain("Anna");
  });

  it("yen have no decimals, dinars three", () => {
    expect(csvAmount(1200, "JPY")).toBe("1200");
    expect(csvAmount(-5, "KWD")).toBe("-0.005");
    expect(csvAmount(-5, "THB")).toBe("-0.05");
    expect(csvAmount(123456789, "THB")).toBe("1234567.89");
  });

  it("nobody recorded it, no method: empty cells", () => {
    const [, row] = read([listRow({ recorded_by: null, recorded_by_name: null, method: null })]);
    expect([row[6], row[14]]).toEqual(["", ""]);
  });

  it.each(["=1+1", "+66 81", "-Nok", "@SUM(A1)", "\t=1", "\r=1", " =1", "\u00a0=1", "\uFF1D1", "\uFF0B1", "\uFF0D1", "\uFF201", "\n=1"])(
    "%j is made harmless",
    (bad) => {
      expect(csvText(bad).replace(/^"/, "").startsWith("'")).toBe(true);
      const text = salesCsv([listRow({ recorded_by_name: bad, location_name: bad })], "THB", words);
      const fields = parseCsvRecords(text)[1].fields;
      expect([fields[3], fields[14]]).toEqual([`'${bad}`, `'${bad}`]);
    },
  );

  it("commas, quotes and line breaks stay inside their cell", () => {
    const name = 'Nok "N", Patong\nShop';
    const [, row] = read([listRow({ recorded_by_name: name })]);
    expect(row).toHaveLength(16);
    expect(row[14]).toBe(name);
    expect(csvText("Nok")).toBe("Nok");
    expect(csvText("ป่าตอง")).toBe("ป่าตอง");
  });
});
