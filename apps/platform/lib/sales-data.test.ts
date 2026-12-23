/**
 * The reports' reads (lib/sales-data.ts): what the database answered, or that
 * it could not be read. Never a 0 for something that is not there, and no
 * amount, name or filter in a log.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cashOutByKind,
  moneyOwed,
  salesCashCheck,
  salesRows,
  salesSummary,
  type ReportDb,
} from "./sales-data";
import { cashCheck, cashOut, listRow, owed, summary } from "./sales-fixtures";

const filters = {
  from: "2026-12-23",
  to: "2026-12-23",
  compare_from: "2026-12-22",
  compare_to: "2026-12-22",
};
type Reply = { data?: unknown; error?: { code?: string; message: string; details?: string } };
const db = (reply: Reply) => {
  const calls: [string, Record<string, unknown>][] = [];
  const client: ReportDb = {
    rpc: async (fn, args) => {
      calls.push([fn, args]);
      return { data: reply.data ?? null, error: reply.error ?? null };
    },
  };
  return { client, calls };
};

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

const reads = {
  salesSummary: [(c: ReportDb) => salesSummary(c, "t", filters), summary()],
  salesRows: [
    (c: ReportDb) => salesRows(c, "t", filters, null, 50),
    { ok: true, rows: [listRow()], next: null },
  ],
  salesCashCheck: [(c: ReportDb) => salesCashCheck(c, "t", "l", "2026-12-23"), cashCheck()],
  moneyOwed: [(c: ReportDb) => moneyOwed(c, "t", { page: 1, page_size: 50 }), owed()],
  cashOutByKind: [
    (c: ReportDb) => cashOutByKind(c, "t", { from: "2026-12-23", to: "2026-12-23" }),
    cashOut(),
  ],
} as const;

/** Every path to a number in an answer. */
function numbers(value: unknown, path: (string | number)[] = []): (string | number)[][] {
  if (typeof value === "number") return [path];
  if (value && typeof value === "object")
    return Object.entries(value).flatMap(([k, v]) =>
      numbers(v, [...path, Array.isArray(value) ? Number(k) : k]),
    );
  return [];
}
function without(value: unknown, path: (string | number)[], put?: unknown) {
  const copy = structuredClone(value) as Record<string | number, never>;
  let at = copy;
  for (const key of path.slice(0, -1)) at = at[key];
  const last = path[path.length - 1];
  if (put === undefined) delete at[last];
  else at[last] = put as never;
  return copy;
}

describe.each(Object.entries(reads))("%s", (name, [read, answer]) => {
  const ask = (reply: Reply) => read(db(reply).client);

  it("gives the answer as the database gave it", async () => {
    expect(await ask({ data: answer })).toEqual({ kind: "ready", data: answer });
  });

  it("any figure missing, null, a text or a fraction: it could not be read", async () => {
    const paths = numbers(answer);
    expect(paths.length).toBeGreaterThan(0);
    for (const path of paths)
      for (const put of [undefined, null, "100", 1.5])
        expect(
          await ask({ data: without(answer, path, put === undefined ? undefined : put) }),
          `${path.join(".")} = ${String(put)}`,
        ).toEqual({ kind: "failed" });
  });

  it("nothing answered is not a report of nothing", async () => {
    for (const data of [null, {}, [], { ok: true }, "ok"])
      expect(await ask({ data })).toEqual({ kind: "failed" });
  });

  it("the database's refusals are told apart", async () => {
    for (const reason of ["not_allowed", "not_found"])
      expect(await ask({ data: { ok: false, reason } })).toEqual({ kind: reason });
    expect(await ask({ data: { ok: false, reason: "else" } })).toEqual({ kind: "failed" });
    expect(await ask({ error: { code: "22023", message: "invalid_request" } })).toEqual({ kind: "invalid" });
    expect(await ask({ error: { code: "PGRST202", message: "x" } })).toEqual({ kind: "unavailable" });
    for (const code of ["57014", "55P03", "42501", "XX000", undefined])
      expect(await ask({ error: { code, message: "x" } })).toEqual({ kind: "failed" });
  });

  it("logs its name and the code, and nothing that was asked or answered", async () => {
    await ask({
      error: { code: "P0001", message: "secret 123456", details: "day 2026-12-23: sales 5000" },
    });
    await ask({ data: { ok: true, sales: 987654 } });
    expect(logged).toHaveBeenCalledTimes(2);
    const said = JSON.stringify(logged.mock.calls);
    expect(said).toContain("P0001");
    expect(said).not.toMatch(/secret|123456|5000|987654|2026-12-23/);
    void name;
  });

  it("a call that throws is a failed read", async () => {
    const broken: ReportDb = {
      rpc: async () => {
        throw new Error("fetch failed 123456");
      },
    };
    expect(await read(broken)).toEqual({ kind: "failed" });
    expect(JSON.stringify(logged.mock.calls)).not.toContain("123456");
  });
});

describe("the cash comparison", () => {
  it("cash_check_remainder: it could not be made, under its own code only", async () => {
    const ask = (code: string) =>
      reads.salesCashCheck[0](
        db({ error: { code, message: "cash_check_remainder", details: "sales 500" } }).client,
      );
    expect(await ask("P0001")).toEqual({ kind: "remainder" });
    expect(await ask("XX000")).toEqual({ kind: "failed" });
  });
});

describe("the list", () => {
  it("sends the cursor back exactly as it came", async () => {
    const cursor = { at: "2026-12-23T05:00:00.123456Z", id: "0b7b2c52-5d0e-4a39-9a52-0a3a5f3a9a01" };
    const { client, calls } = db({ data: { ok: true, rows: [], next: cursor } });
    const page = await salesRows(client, "t", filters, cursor, 1000);
    expect(calls).toEqual([
      ["sales_rows", { p_tenant_id: "t", p_filters: filters, p_cursor: cursor, p_limit: 1000 }],
    ]);
    expect(page).toEqual({ kind: "ready", data: { ok: true, rows: [], next: cursor } });
  });
  it("a kind of row the app has no word for is not shown as something else", async () => {
    const rows = [listRow({ line: "gift" as never })];
    expect(await salesRows(db({ data: { ok: true, rows, next: null } }).client, "t", filters, null, 50)).toEqual({ kind: "failed" });
  });
});
