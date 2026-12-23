/**
 * The list, the cash comparison and money owed stay fast on the shop of
 * sales-speed.test.ts: 70,000 ledger rows on 35,000 orders (migrations
 * 20270101003010 and 20270101003020; the plan's section 5). Added to it:
 *  - 57,000 charges: one of 1,070.00 on each order, and a second one due in
 *    2040 on the 22,000 orders that paid only once;
 *  - each payment placed on its order's charges, and each refund off them:
 *    5,000 orders owe 1,070.00 now, 22,000 later;
 *  - a cash close at the default location for every day with cash, at 19:00:
 *    what came later is in the next day's.
 *
 * The limits: a page of the list and the cash comparison 150 ms (the
 * plan's); money_owed() 500 ms (the brief's). Do not raise them.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sqlValue, type TestTenant } from "./helpers";
import { addLocation, byHand, movesCall } from "./sales";
import {
  bigShop,
  dropBigShop,
  measuredIn,
  ORDERS,
  YEAR_LIMIT_MS,
  type Mode,
} from "./sales-speed-shop";

const PAGE_LIMIT_MS = 150;
const MODES = ["auto", "force_generic_plan"] as const;

let shop: TestTenant;
let small: string[] = [];
let empty: string;
let quiet: string;

beforeAll(async () => {
  const started = Date.now();
  ({ shop, small } = await bigShop("sales-speed-lists"));
  empty = addLocation(shop, "New", "Asia/Bangkok");
  // A hundred orders whose one payment was in January 2026, at a location of
  // their own: thirty thousand newer rows are at the others.
  quiet = addLocation(shop, "Quiet", "Asia/Bangkok");
  byHand(`
    update platform.rentals set location_id = '${quiet}'
    where tenant_id = '${shop.id}' and order_id in (
      select p.order_id from platform.payments p
      where p.tenant_id = '${shop.id}'
        and exists (select 1 from platform.rentals n where n.order_id = p.order_id)
      group by p.order_id
      having count(*) = 1 and min(p.received_at) >= '2026-01-02Z' and min(p.received_at) < '2026-02-01Z'
      order by p.order_id limit 100);`);
  const t = `'${shop.id}'::uuid`;
  byHand(`
    create temporary table pay on commit drop as
      select p.id, p.order_id, row_number() over (partition by p.order_id order by p.received_at, p.id) as n
      from platform.payments p
      where p.tenant_id = ${t} and p.kind = 'payment' and p.capture_id is null;
    create temporary table ch on commit drop as
      select gen_random_uuid() as id, o.id as order_id, k as n
      from platform.orders o cross join generate_series(1, 2) k
      where o.tenant_id = ${t};
    insert into platform.order_charges (id, tenant_id, order_id, kind, currency, priced_at, due_at,
      total, tax_total, snapshot, created_at, batch)
    select c.id, ${t}, c.order_id, 'booking', 'THB', '2025-01-01Z',
      case when c.n = 2 and not exists (
        select 1 from pay p where p.order_id = c.order_id and p.n = 2) then '2040-01-01Z'::timestamptz end,
      107000, 7000, '{}', '2025-01-01Z', 1
    from ch c;
    insert into platform.payment_allocations (tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups)
    select ${t}, p.order_id, p.id, c.id, 107000, 'receipt', '[]'
    from pay p join ch c on c.order_id = p.order_id and c.n = p.n;
    insert into platform.payment_allocations (tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups)
    select ${t}, r.order_id, r.id, c.id, -107000, 'refund', '[]'
    from platform.payments r join pay p on p.id = r.refunds_payment_id
      join ch c on c.order_id = p.order_id and c.n = p.n
    where r.tenant_id = ${t} and r.kind = 'refund';
    create temporary table m on commit drop as
      select m.id, m.business_date, m.bucket, m.amount,
        (p.received_at at time zone 'Asia/Bangkok' + interval '5 hours')::date as close_date
      from platform_private.cash_moves(${t}, '${shop.locationId}', false, '2024-01-01Z') m
      join platform.payments p on p.id = m.id;
    create temporary table k on commit drop as
      select gen_random_uuid() as id, m.close_date,
        coalesce(sum(m.amount) filter (where m.bucket = 'cash_in'), 0) as cash_in,
        coalesce(-sum(m.amount) filter (where m.bucket = 'cash_refunds'), 0) as refunds,
        coalesce(sum(m.amount) filter (where m.bucket = 'deposit_cash_in'), 0) as dep_in,
        coalesce(-sum(m.amount) filter (where m.bucket = 'deposit_cash_out'), 0) as dep_out
      from m group by m.close_date;
    insert into platform.cash_closes (id, tenant_id, location_id, business_date, timezone, currency,
      opening_float, cash_in, cash_refunds, cash_paid_out, deposit_cash_in, deposit_cash_out,
      expected_cash, counted_cash, difference, closed_by, at, idempotency_key)
    select k.id, ${t}, '${shop.locationId}', k.close_date, 'Asia/Bangkok', 'THB', 1000000000,
      k.cash_in, k.refunds, 0, k.dep_in, k.dep_out, x.expected, x.expected, 0,
      '${shop.members.owner.id}', (k.close_date + time '19:00') at time zone 'Asia/Bangkok', gen_random_uuid()
    from k cross join lateral (
      select 1000000000 + k.cash_in - k.refunds + k.dep_in - k.dep_out as expected) x;
    insert into platform.cash_close_items (tenant_id, close_id, payment_id, business_date, bucket, amount, late)
    select ${t}, k.id, m.id, m.business_date, m.bucket, m.amount, false
    from m join k on k.close_date = m.close_date;`);
  sqlValue(
    ["order_charges", "payment_allocations", "cash_closes", "cash_close_items"]
      .map((table) => `analyze platform.${table};`)
      .join("\n"),
  );
  console.log(
    `sales speed, lists: set-up ${((Date.now() - started) / 1000).toFixed(1)} s`,
  );
}, 600_000);
afterAll(() => dropBigShop(shop, small), 600_000);

const measured = (name: string, mode: Mode, query: string) =>
  measuredIn(shop, name, mode, query);

const filters = (more: Record<string, unknown> = {}) =>
  JSON.stringify({
    from: "2026-01-01",
    to: "2026-12-31",
    compare_from: "2025-01-01",
    compare_to: "2025-12-31",
    ...more,
  });
/** A page: how many rows, and whether there are more. */
const page = (more = {}, limit = 50, cursor = "null") => `
  select jsonb_array_length(r -> 'rows') || ' ' || (r -> 'next' <> 'null')
  from platform.sales_rows('${shop.id}', '${filters(more)}', ${cursor}, ${limit}) r`;

describe("sales_rows() over a year of 35,000 rows", () => {
  const from = (at: string) =>
    `'{"at":"${at}","id":"ffffffff-ffff-ffff-ffff-ffffffffffff"}'`;

  it.each(MODES)(
    `%s: a page under ${PAGE_LIMIT_MS} ms: the first, one in April, at one location, the last, and one that finds nothing`,
    (mode) => {
      const firstDays = sqlValue(
        `select count(*) from ${movesCall(shop.id, "2026-01-01", "2026-01-02")} m;`,
      );
      expect(Number(firstDays)).toBeGreaterThan(20);
      const cases: [string, string, string][] = [
        ["the first page", page(), "50 true"],
        [
          "the first page, a period that runs on for months",
          page({ from: "2026-06-01", to: "2027-05-31" }),
          "50 true",
        ],
        [
          "a page in April",
          page({}, 50, from("2026-04-15T05:00:00.000000Z")),
          "50 true",
        ],
        [
          "the first page, one location",
          page({ location_id: shop.locationId }),
          "50 true",
        ],
        [
          "a full page at a location, all newer rows elsewhere",
          page({ location_id: quiet }),
          "50 true",
        ],
        [
          "the last page",
          page({}, 1000, from("2026-01-03T00:00:00.000000Z")),
          `${firstDays} false`,
        ],
        [
          "a year with nothing by that method",
          page({ method: "other" }),
          "0 false",
        ],
      ];
      const got = cases.map(([name, query]) =>
        measured(`sales_rows(), ${name}`, mode, query),
      );
      measured("sales_rows(), 1,000 rows for the CSV", mode, page({}, 1000));
      expect(got.map((g) => g.answer)).toEqual(cases.map((c) => c[2]));
      for (const g of got) expect(g.median).toBeLessThan(PAGE_LIMIT_MS);
    },
    300_000,
  );

  // Twenty rows of one person, and none at a new location, among 35,000:
  // such a page has to look at the whole year, as the summary does, so its
  // limit is the summary's for a year.
  it.each(MODES)(
    `%s: a page that a year can't fill under ${YEAR_LIMIT_MS} ms`,
    (mode) => {
      const manager = shop.members.manager.id;
      byHand(`
        update platform.payments
          set recorded_by = '${manager}', source = 'staff', idempotency_key = gen_random_uuid()
        where id in (
          select id from (
            select id, row_number() over (order by received_at, id) as n
            from platform.payments
            where tenant_id = '${shop.id}' and received_at >= '2026-01-02Z') x
          where n % 1700 = 1);`);
      const few = measured(
        "sales_rows(), one person's few rows in a year",
        mode,
        page({ recorded_by: manager }),
      );
      const none = measured(
        "sales_rows(), a location with nothing",
        mode,
        page({ location_id: empty }),
      );
      expect(few.answer).toMatch(/^2\d false$/);
      expect(none.answer).toBe("0 false");
      expect(few.median).toBeLessThan(YEAR_LIMIT_MS);
      expect(none.median).toBeLessThan(YEAR_LIMIT_MS);
    },
    120_000,
  );
});

describe("sales_cash_check() with a close on every day", () => {
  it.each(MODES)(
    `%s: the busiest day under ${PAGE_LIMIT_MS} ms`,
    (mode) => {
      const day = sqlValue(`
        select i.business_date from platform.cash_close_items i
        where i.tenant_id = '${shop.id}' and i.business_date >= '2026-01-01' group by 1 order by count(*) desc, 1 limit 1;`);
      const got = measured(
        `sales_cash_check(), ${day}`,
        mode,
        `select jsonb_array_length(c -> 'sentences') || ' ' || (c -> 'close' <> 'null')
         from platform.sales_cash_check('${shop.id}', '${shop.locationId}', '${day}') c`,
      );
      expect(got.answer).toMatch(/^[1-9]\d* true$/);
      expect(got.median).toBeLessThan(PAGE_LIMIT_MS);
    },
    120_000,
  );
});

describe("money_owed() on 35,000 orders", () => {
  it.each(MODES)(
    `%s: under ${YEAR_LIMIT_MS} ms, whole and by location`,
    (mode) => {
      const call = (more = "{}") => `
        select (o -> 'totals' ->> 'due_now') || ' ' || (o -> 'totals' ->> 'due_later') || ' '
          || (o -> 'totals' ->> 'credit') || ' ' || (o -> 'totals' ->> 'deposits_held')
        from platform.money_owed('${shop.id}', '${more}') o`;
      const all = measured("money_owed()", mode, call());
      const here = measured(
        "money_owed(), one location",
        mode,
        call(`{"location_id":"${shop.locationId}"}`),
      );
      // The 2,000 kept deposits are on no charge: credit.
      expect(all.answer).toBe(
        [
          5_000 * 107_000,
          (ORDERS - 13_000) * 107_000,
          2_000 * 107_000,
          7_000 * 300_000 - 6_000 * 180_000 - 2_000 * 107_000,
        ].join(" "),
      );
      expect(all.median).toBeLessThan(YEAR_LIMIT_MS);
      expect(here.median).toBeLessThan(YEAR_LIMIT_MS);
    },
    120_000,
  );
});
