/**
 * The reports' screens against the database (sales plan, merge 2): the two
 * lists of roles are one, the app has a word for every kind of row, each
 * read answers owners and managers and refuses everyone else by itself, and
 * the CSV of 2,345 rows is whole. What each figure is, is in the functions'
 * own tests (sales-*.test.ts, money-owed, cash-out).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import { reportRoles } from "../../lib/report-permissions";
import { salesMethods } from "../../lib/report-query";
import { exportSales, salesCsv } from "../../lib/sales-csv";
import {
  asReportDb,
  cashOutByKind,
  moneyOwed,
  salesCashCheck,
  salesLines,
  salesRows,
  salesSummary,
  type Read,
  type ReportDb,
} from "../../lib/sales-data";
import { type Db, deleteTenant, serviceClient, sqlValue, type TestTenant } from "./helpers";
import { byHand, salesShop } from "./sales";

const filters = {
  from: "2025-12-01",
  to: "2025-12-31",
  compare_from: "2025-11-01",
  compare_to: "2025-11-30",
};
const ROWS = 2_345;
let shop: TestTenant;
let other: TestTenant;

const reads: Record<string, (db: ReportDb, id: string, place: string) => Promise<Read<unknown>>> = {
  sales_summary: (db, id) => salesSummary(db, id, filters),
  sales_rows: (db, id) => salesRows(db, id, filters, null, 50),
  sales_cash_check: (db, id, place) => salesCashCheck(db, id, place, "2025-12-22"),
  money_owed: (db, id) => moneyOwed(db, id, { page: 1, page_size: 50 }),
  cash_out_by_kind: (db, id) => cashOutByKind(db, id, { from: filters.from, to: filters.to }),
};
const as = (db: Db) => asReportDb(db);

beforeAll(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  [shop, other] = [await salesShop("report-screens"), await salesShop("report-screens-2")];
  // 1,000 cash payments of 1,070.00, 645 refunds of 107.00 of them, 700
  // deposits of 3,000.00: many share a moment, so pages break inside one.
  const at = "timestamptz '2025-12-01T03:00:00Z' + (g / 40) * interval '5 hours'";
  byHand(`
    create temporary table o on commit drop as
      select g, gen_random_uuid() as id, gen_random_uuid() as payment from generate_series(1, 1000) g;
    insert into platform.orders (id, tenant_id, number, code, status, channel, mode, currency)
    select id, '${shop.id}', g,
      (select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + ((g >> (5 * k)) & 31), 1), '' order by k)
       from generate_series(0, 5) k), 'booked', 'walk_in', 'staff', 'THB' from o;
    insert into platform.payments (id, tenant_id, order_id, kind, method, amount, currency, source, received_at, rate_groups)
    select payment, '${shop.id}', id, 'payment', 'cash', 107000, 'THB', 'system', ${at},
      '[{"rate_bp": 700, "gross": "107000", "net": "100000", "vat": "7000"}]'::jsonb from o;
    insert into platform.payments (tenant_id, order_id, kind, method, amount, currency, source, refunds_payment_id, received_at, rate_groups)
    select '${shop.id}', id, 'refund', 'cash', 10700, 'THB', 'system', payment, ${at},
      '[{"rate_bp": 700, "gross": "10700", "net": "10000", "vat": "700"}]'::jsonb from o where g <= 645;
    insert into platform.payments (tenant_id, order_id, kind, method, amount, currency, source, received_at, deposit_covers)
    select '${shop.id}', id, 'deposit_in', 'cash', 300000, 'THB', 'system', ${at}, 300000 from o where g <= 700;`);
}, 120_000);
afterAll(async () => {
  await deleteTenant(shop);
  await deleteTenant(other);
});

describe("one list of roles", () => {
  it("the app's is report_roles()", () => {
    const roles = JSON.parse(
      sqlValue("select to_json(platform_private.report_roles());"),
    ) as string[];
    expect([...reportRoles].sort()).toEqual([...roles].sort());
  });
});

describe("the app's words", () => {
  const values = (text: string) => [...text.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
  it("every kind of row sales_moves() knows has one, and no other", () => {
    const source = sqlValue(
      `select replace(prosrc, E'\\n', ' ')
       from pg_proc where oid = to_regprocedure('platform_private.sales_moves(uuid,date,date,uuid)');`,
    );
    // The table of kinds: ('payment', 1, 0, 0, 0).
    const kinds = [...source.matchAll(/\('([a-z_]+)',\s*-?\d,\s*-?\d,\s*-?\d,\s*-?\d\)/g)].map((m) => m[1]);
    expect([...new Set(kinds)].sort()).toEqual([...salesLines].sort());
    expect(Object.keys(en.Reports.line).sort()).toEqual([...salesLines].sort());
  });
  it("every method the ledger takes, and no other", () => {
    const check = sqlValue(
      `select pg_get_constraintdef(oid) from pg_constraint
       where conrelid = 'platform.payments'::regclass and conname = 'payments_method_check';`,
    );
    expect(values(check).sort()).toEqual([...salesMethods].sort());
    expect(Object.keys(en.Reports.method).filter((m) => m !== "none").sort()).toEqual([...salesMethods].sort());
  });
  it("every kind of cash paid out", () => {
    const check = sqlValue(
      `select pg_get_constraintdef(oid) from pg_constraint where conname = 'cash_expenses_category_check';`,
    );
    expect(values(check).sort()).toEqual(
      Object.keys(en.Reports.cashOut.kind).filter((k) => k !== "unknown").sort(),
    );
  });
});

describe.each(Object.entries(reads))("%s, read as the screens read it", (_, read) => {
  it("owner and manager have an answer the app understands", async () => {
    for (const role of ["owner", "manager"] as const)
      expect((await read(as(shop.members[role].db), shop.id, shop.locationId)).kind, role).toBe("ready");
  });
  it("staff, mechanic, driver and another shop's owner have none", async () => {
    for (const role of ["staff", "mechanic", "driver"] as const)
      expect(await read(as(shop.members[role].db), shop.id, shop.locationId), role).toEqual({ kind: "not_allowed" });
    expect(await read(as(other.members.owner.db), shop.id, shop.locationId)).toEqual({ kind: "not_allowed" });
  });
});

describe("the CSV", () => {
  it("2,345 rows arrive whole", async () => {
    const file = await exportSales(as(shop.members.owner.db), shop.id, filters);
    if (file.kind !== "ready") throw new Error(file.kind);
    expect(new Set(file.rows.map((r) => `${r.payment_id} ${r.line}`)).size).toBe(ROWS);
    const lines = salesCsv(file.rows, file.currency, {
      columns: Object.values(en.Reports.csv.columns),
      line: (line) => en.Reports.line[line],
      method: (method) => en.Reports.method[method],
      extra: en.OrderPage.chargeName.staff_charge,
      reason: (reason) => en.StaffCharges.reason[reason],
      noName: en.Team.noName,
    }).trimEnd().split("\r\n");
    expect(lines).toHaveLength(ROWS + 1);
    // By hand: 1,000 x 1,070.00 - 645 x 107.00, and 700 x 3,000.00.
    const column = (i: number) =>
      lines.slice(1).reduce((n, line) => n + Math.round(Number(line.split(",")[i]) * 100), 0);
    expect(column(7)).toBe(100_098_500);
    expect(column(8)).toBe(210_000_000);
    expect(column(11)).toBe(6_548_500);
  });
  it("staff get no file", async () => {
    expect(await exportSales(as(shop.members.staff.db), shop.id, filters)).toEqual({ kind: "not_allowed" });
  });
  it("a payment that comes in between the sums and the rows, each time: no file", async () => {
    const real = as(shop.members.owner.db);
    let n = 0;
    const file = await exportSales(
      {
        rpc: async (fn, args) => {
          const answer = await real.rpc(fn, args);
          if (fn === "sales_summary")
            sqlValue(
              `insert into platform.payments (tenant_id, order_id, kind, method, amount, currency, source, received_at, deposit_covers)
               select tenant_id, id, 'deposit_in', 'cash', ${1000 + ++n}, 'THB', 'system', '2025-12-15T05:00:00Z', 0
               from platform.orders where tenant_id = '${shop.id}' and number = 1;`,
            );
          return answer;
        },
      },
      shop.id,
      filters,
    );
    expect(file).toEqual({ kind: "changed" });
    expect(n).toBe(2);
  });
});

describe("a member who was removed", () => {
  it("reads nothing any more", async () => {
    const { db, membershipId } = shop.members.manager;
    const { error } = await serviceClient().from("memberships").delete().eq("id", membershipId);
    expect(error).toBeNull();
    for (const [name, read] of Object.entries(reads))
      expect(await read(as(db), shop.id, shop.locationId), name).toEqual({ kind: "not_allowed" });
  });
});
