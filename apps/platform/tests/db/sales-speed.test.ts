/**
 * The sales reports stay fast on two full years of one shop
 * (migration 20270101003000_platform_sales_moves; the plan's section 5).
 *
 * The shop (sales-speed-shop.ts), written by hand as the database's owner
 * with the triggers off:
 *  - 50,000 payments from 1 Jan 2025 to 31 Dec 2026, 25,000 a year, November
 *    to March twice as many a month as the others (about 2,940 : 1,470);
 *    2,000 of them are deposits kept;
 *  - 5,000 refunds and 15,000 deposit rows (7,000 taken, 6,000 given back,
 *    2,000 captures), spread the same way: 70,000 rows on 35,000 orders;
 *  - three locations in two time zones: the default (orders with no rental),
 *    one more in Bangkok and one in Tokyo (orders with a rental there);
 *  - 60 small shops beside it, so a plan made for the average shop is wrong
 *    for this one.
 * "This year" is 2026 read as on 31 December, so it and the year before are
 * all 70,000 rows. Ten calls on the one connection before the timed ones,
 * then the median of five, as Postgres chooses its plans and with the
 * general plan forced.
 *
 * The limits are the plan's: do not raise them; a miss is reported with the
 * figures, and the plan names what comes next.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sqlValue, type TestTenant } from "./helpers";
import { movesCall } from "./sales";
import {
  bigShop,
  dropBigShop,
  measuredIn,
  MONTH_LIMIT_MS,
  ROWS,
  YEAR_LIMIT_MS,
  type Mode,
} from "./sales-speed-shop";

let shop: TestTenant;
let small: string[] = [];
let setUpSeconds = 0;
let indexMs = 0;

beforeAll(async () => {
  const started = Date.now();
  ({ shop, small } = await bigShop("sales-speed"));
  // What the migration's lock costs on a ledger of this size: the build.
  indexMs = Number(
    sqlValue(`
      begin;
      drop index platform.payments_received_idx;
      select clock_timestamp() as t0 \\gset
      create index payments_received_idx on platform.payments (tenant_id, received_at, id);
      select round(extract(epoch from (clock_timestamp() - :'t0'::timestamptz)) * 1000);
      rollback;`)
      .split("\n")
      .find((line) => /^\d+$/.test(line)),
  );
  setUpSeconds = (Date.now() - started) / 1000;
}, 600_000);

afterAll(() => dropBigShop(shop, small), 600_000);

const measured = (name: string, mode: Mode, query: string) =>
  measuredIn(shop, name, mode, query);

const YEAR = ["2026-01-01", "2026-12-31", "2025-01-01", "2025-12-31"] as const;
const MONTH = ["2026-12-01", "2026-12-31", "2026-11-01", "2026-11-30"] as const;
type Dates = readonly [string, string, string, string];

describe("sales_moves() on 70,000 ledger rows of one shop, among 60 small ones", () => {
  /** Both periods, added up by day as a summary would. */
  const both = ([from, to, before, until]: Dates) => `
    select sum(n) || ' ' || sum(s) || ' ' || sum(v) from (
      select count(*) as n, sum(m.sales) as s, sum(m.vat) as v from ${movesCall(shop.id, from, to)} m group by m.day
      union all
      select count(*), sum(m.sales), sum(m.vat) from ${movesCall(shop.id, before, until)} m group by m.day) x`;

  it.each(["auto", "force_generic_plan"] as const)(
    `%s: a year and the year before under ${YEAR_LIMIT_MS} ms, a month and the month before under ${MONTH_LIMIT_MS} ms`,
    (mode) => {
      const year = measured(
        "sales_moves(), a year and the year before",
        mode,
        both(YEAR),
      );
      const month = measured(
        "sales_moves(), a month and the month before",
        mode,
        both(MONTH),
      );
      console.log(
        `sales speed: set-up ${setUpSeconds.toFixed(1)} s; the index built in ${indexMs} ms`,
      );
      // 50,000 payments less 5,000 refunds, of 1,070.00 with 70.00 of VAT.
      expect(year.answer).toBe(`${ROWS} ${45_000 * 107_000} ${45_000 * 7_000}`);
      expect(year.median).toBeLessThan(YEAR_LIMIT_MS);
      expect(month.median).toBeLessThan(MONTH_LIMIT_MS);
    },
    120_000,
  );
});

describe("the place and the day on that shop", () => {
  // The migration writes the date's expression in instead of calling
  // cash_business_date() once a row: the plan asks for this when it does.
  it("all 70,000 rows have cash_location()'s place and cash_business_date()'s day", () => {
    expect(
      sqlValue(`
        with places as materialized (
          select o.id, platform_private.cash_location(o.tenant_id, o.id) as place
          from platform.orders o where o.tenant_id = '${shop.id}'
        )
        select count(*) || ' ' || count(distinct m.location_id) || ' ' || count(*) filter (where
          m.location_id is distinct from p.place
          or m.day is distinct from platform_private.cash_business_date(m.at, l.timezone))
        from ${movesCall(shop.id)} m
        left join places p on p.id = m.order_id
        left join platform.locations l on l.id = p.place;`),
    ).toBe(`${ROWS} 3 0`);
  }, 120_000);
});

describe("sales_summary() on that shop", () => {
  const call = ([from, to, before, until]: Dates, more = "") => `
    select (s -> 'totals' ->> 'rows')::int + (s -> 'compare' ->> 'rows')::int || ' '
      || (s -> 'totals' ->> 'sales')::bigint + (s -> 'compare' ->> 'sales')::bigint || ' '
      || (s -> 'totals' ->> 'vat')::bigint + (s -> 'compare' ->> 'vat')::bigint
    from platform.sales_summary('${shop.id}', '{"from":"${from}","to":"${to}","compare_from":"${before}","compare_to":"${until}"${more}}') s`;

  it.each(["auto", "force_generic_plan"] as const)(
    `%s: a year and the year before under ${YEAR_LIMIT_MS} ms, a month and the month before under ${MONTH_LIMIT_MS} ms, whole and by location`,
    (mode) => {
      const place = `,"location_id":"${shop.locationId}"`;
      const year = measured("sales_summary(), a year", mode, call(YEAR));
      const yearHere = measured(
        "sales_summary(), a year, one location",
        mode,
        call(YEAR, place),
      );
      const month = measured("sales_summary(), a month", mode, call(MONTH));
      expect(year.answer).toBe(`${ROWS} ${45_000 * 107_000} ${45_000 * 7_000}`);
      expect(year.median).toBeLessThan(YEAR_LIMIT_MS);
      expect(yearHere.median).toBeLessThan(YEAR_LIMIT_MS);
      expect(month.median).toBeLessThan(MONTH_LIMIT_MS);
    },
    120_000,
  );
});
