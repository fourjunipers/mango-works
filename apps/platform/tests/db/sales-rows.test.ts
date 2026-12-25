/**
 * platform.sales_rows(): the list and the CSV (migration
 * 20270101003010_platform_sales_rows; the plan's sections 3 and 5).
 *
 *  - every row of the period once, newest first, whatever the page's size,
 *    with times a microsecond apart and equal times across a page's edge;
 *  - the number of rows and the sum of every column are sales_summary()'s,
 *    under every filter, "not a sale" rows included;
 *  - what each row says; who may ask.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  deleteTenant,
  serviceClient,
  sqlValue,
  type Db,
  type TestTenant,
} from "./helpers";
import { addCharge, asStaff, defaultTaxRate, makeOrder, taken } from "./ledger";
import {
  addLocation,
  asServer,
  byHand,
  dates,
  moves,
  noon,
  rentalAt,
  rowsOf,
  salesRows,
  salesShop,
  satang,
  summed,
  type Cursor,
  type SalesRow,
} from "./sales";

const ALL = dates("2026-01-01", "2026-12-31", "2025-01-01", "2025-12-31");
const PAGED = 2_345;

let shop: TestTenant;
let other: TestTenant;
let york: string;

beforeAll(async () => {
  [shop, other] = await Promise.all([
    salesShop("sales-rows"),
    salesShop("sales-rows-b"),
  ]);
  await defaultTaxRate(shop, 700);
  york = addLocation(shop, "New York", "America/New_York");
}, 60_000);
afterAll(() => Promise.all([deleteTenant(shop), deleteTenant(other)]));

const COLUMNS = [
  "sales",
  "deposits",
  "credit_kept",
  "tax_withheld",
  "vat",
] as const;
const added = (rows: SalesRow[]) => ({
  rows: rows.length,
  ...Object.fromEntries(
    COLUMNS.map((c) => [c, rows.reduce((sum, r) => sum + r[c], 0)]),
  ),
});

describe("2,345 rows, paged", () => {
  let big: TestTenant;
  let expected: string[];

  beforeAll(async () => {
    big = await salesShop("sales-rows-big");
    const order = await makeOrder(big);
    const far = await makeOrder(big);
    rentalAt(big, far, addLocation(big, "Kiritimati", "Pacific/Kiritimati"));
    // Groups of 7 with one time, a microsecond from the next group; every
    // 500 rows some days on, so the read crosses days, months and places.
    byHand(`
      insert into platform.payments (tenant_id, order_id, kind, method, amount, currency, source, received_at, deposit_covers)
      select '${big.id}', case when g % 3 = 0 then '${far}'::uuid else '${order}'::uuid end,
        case when g % 5 = 0 then 'deposit_in' else 'payment' end, 'cash', g + 1, 'THB', 'system',
        '2026-03-01T16:59:59.999000Z'::timestamptz + (g / 7) * interval '1 microsecond'
          + (g / 500) * interval '23 days',
        case when g % 5 = 0 then g + 1 end
      from generate_series(0, ${PAGED - 1}) g;`);
    expected = sqlValue(
      `select id from platform.payments where tenant_id = '${big.id}' order by received_at desc, id desc;`,
    ).split("\n");
  }, 60_000);
  afterAll(() => deleteTenant(big));

  it.each([50, 333, 1000])(
    "none lost, none doubled, newest first, %s at a time",
    async (size) => {
      const { rows, pages } = await rowsOf(big, ALL, size);
      expect(rows.map((r) => r.payment_id)).toEqual(expected);
      expect(pages).toBe(Math.ceil(PAGED / size));
    },
    60_000,
  );

  it("the time goes out and comes back as text with its microseconds; a page ends inside a group of equal times", async () => {
    const first = await salesRows(big, ALL, null, 50);
    expect(first.rows).toHaveLength(50);
    const last = first.rows[49];
    expect(first.next).toEqual({ at: last.at, id: last.payment_id });
    expect(last.at).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/);
    const second = await salesRows(big, ALL, first.next, 50);
    expect(second.rows[0].at).toBe(last.at);
    expect(second.rows[0].payment_id).toBe(expected[50]);
  });

  it("the last page says there is no next, also when it is just full; an empty period is an empty page", async () => {
    const day = dates("2026-03-01", "2026-03-02", "2026-02-01", "2026-02-02");
    const { rows } = await rowsOf(big, day, 1000);
    const exact = await salesRows(big, day, null, rows.length);
    expect(exact.rows).toHaveLength(rows.length);
    expect(exact.next).toBeNull();
    const none = await salesRows(
      big,
      dates("2024-01-01", "2024-12-31", "2023-01-01", "2023-12-31"),
    );
    expect(none).toMatchObject({ ok: true, rows: [], next: null });
  });

  it("the rows and every sum are the summary's", async () => {
    const { rows } = await rowsOf(big, ALL, 1000);
    const { totals } = await summed(big, ALL);
    expect(added(rows)).toEqual({
      rows: PAGED,
      ...Object.fromEntries(COLUMNS.map((c) => [c, totals[c]])),
    });
  });
});

describe("every kind of row, under every filter", () => {
  let staffId: string;

  beforeAll(async () => {
    staffId = shop.members.staff.id;
    const customers = await serviceClient()
      .from("customers")
      .insert({ tenant_id: shop.id, full_name: "Row Rin" } as never)
      .select("id");
    for (const [n, place] of [null, york].entries()) {
      const order = await makeOrder(shop);
      await serviceClient()
        .from("orders")
        .update({ customer_id: customers.data![0].id })
        .eq("id", order)
        .throwOnError();
      if (place) rentalAt(shop, order, place);
      const on = (day: number) =>
        noon(`2026-05-${String(day + n).padStart(2, "0")}`);
      await addCharge(shop, order, {
        total: satang(5000),
        groups: [[700, satang(5000)]],
      });
      const card = await asServer.pay(shop, order, satang(1070), on(1), {
        method: "card",
      });
      await asServer.pay(shop, order, satang(500), on(2));
      const back = await asServer.refund(shop, order, satang(300), on(3));
      await asServer.reverse(shop, order, back, on(4));
      const taken_back = await asServer.chargeback(shop, order, card, on(5));
      await asServer.reverse(shop, order, taken_back, on(6));
      const { payment_id: source } = await asServer.deposit(
        shop,
        order,
        "deposit_in",
        satang(3000),
        on(7),
      );
      const from = { deposit_source_id: source };
      const out = await asServer.deposit(
        shop,
        order,
        "deposit_out",
        satang(1000),
        on(8),
        from,
      );
      await asServer.reverse(shop, order, out.payment_id, on(9));
      await asServer.deposit(
        shop,
        order,
        "deposit_capture",
        satang(1200),
        on(10),
        from,
      );
      const { payment_id: hold } = await asServer.deposit(
        shop,
        order,
        "deposit_hold",
        satang(900),
        on(11),
      );
      await asServer.deposit(
        shop,
        order,
        "deposit_capture",
        satang(400),
        on(12),
        { deposit_source_id: hold },
      );
      taken(
        await asStaff(shop.members.staff.db, "record_payment", shop, {
          order_id: order,
          amount: satang(200),
          method: "transfer",
        }),
      );
      byHand(`
        update platform.payments set received_at = '${on(13)}', created_at = '${on(13)}'
          where order_id = '${order}' and source = 'staff';
        insert into platform.payments (tenant_id, order_id, kind, amount, currency, source, received_at)
        values ('${shop.id}', '${order}', 'withholding', 50000, 'THB', 'system', '${on(14)}'),
          ('${shop.id}', '${order}', 'credit_write_off', 60000, 'THB', 'system', '${on(15)}');`);
    }
  }, 120_000);

  const filters: [string, () => Record<string, unknown>][] = [
    ["none", () => ({})],
    ["the default location", () => ({ location_id: shop.locationId })],
    ["New York", () => ({ location_id: york })],
    ...["cash", "transfer", "card", "promptpay", "terminal", "deposit", "other"].map(
      (method): [string, () => Record<string, unknown>] => [
        method,
        () => ({ method }),
      ],
    ),
    ["one person", () => ({ recorded_by: staffId })],
    [
      "all three",
      () => ({ recorded_by: staffId, method: "transfer", location_id: york }),
    ],
    ["another shop's person", () => ({ recorded_by: other.members.staff.id })],
  ];

  it.each(filters)(
    "the rows and the sum of every column are the summary's: %s",
    async (name, more) => {
      const asked = { ...ALL, ...more() };
      const { rows } = await rowsOf(shop, asked, 7);
      const { totals } = await summed(shop, asked);
      expect(added(rows)).toEqual({
        rows: totals.rows,
        ...Object.fromEntries(COLUMNS.map((c) => [c, totals[c]])),
      });
      expect(rows.reduce((sum, r) => sum + r.before_vat, 0)).toBe(
        totals.before_vat,
      );
      if (name === "none") {
        expect(new Set(rows.map((r) => r.line)).size).toBe(13);
        expect(rows.filter((r) => !r.is_sale).length).toBeGreaterThan(6);
        // Row by row, sales_moves()'s own.
        expect(
          rows
            .map((r) => [
              r.payment_id,
              r.day,
              r.location_id,
              r.line,
              r.method,
              r.sales,
              r.vat,
            ])
            .sort(),
        ).toEqual(
          moves(shop, "2026-01-01", "2026-12-31")
            .map((m) => [
              m.payment_id,
              m.day,
              m.location_id,
              m.line,
              m.method,
              m.sales,
              m.vat,
            ])
            .sort(),
        );
      }
      if (name === "another shop's person") expect(rows).toEqual([]);
    },
  );

  it("only what counts in Sales is a sale: 1,070.00 paid and 3,000.00 of deposit are 1,070.00 and 3,000.00, never 4,070.00", async () => {
    const { rows } = await rowsOf(
      shop,
      { ...ALL, location_id: shop.locationId },
      50,
    );
    const [paid, deposit] = ["payment", "deposit_taken"].map((line) =>
      rows.find(
        (r) => r.line === line && r.method !== "transfer" && r.amount > 100_000,
      )!,
    );
    expect(paid).toMatchObject({
      is_sale: true,
      amount: 107000,
      sales: 107000,
      deposits: 0,
      vat: 7000,
      before_vat: 100000,
    });
    expect(deposit).toMatchObject({
      is_sale: false,
      amount: 300000,
      sales: 0,
      deposits: 300000,
      vat: 0,
    });
    for (const r of rows) {
      expect(r.is_sale).toBe(r.sales !== 0);
      expect(r.amount).toBe(
        r.sales + r.deposits + r.credit_kept + r.tax_withheld,
      );
    }
  });

  it("the amount is the ledger row's own, whichever column it counts in", async () => {
    const { rows } = await rowsOf(shop, ALL, 1000);
    const own = new Map(
      sqlValue(
        `select id || ' ' || amount from platform.payments where tenant_id = '${shop.id}';`,
      )
        .split("\n")
        .map((l) => l.split(" ") as [string, string]),
    );
    expect(rows.map((r) => Math.abs(r.amount))).toEqual(
      rows.map((r) => Number(own.get(r.payment_id))),
    );
  });

  // East's 10 July begins at 10:00 UTC on the 9th. West's 9 July still runs
  // then, in New York till 04:00 UTC on the 10th and at -12 till 12:00: b is
  // West's of the 9th, and later than a and c, East's of the 10th.
  it.each([
    [
      "New York",
      "America/New_York",
      ["2026-07-09T11:00:00Z", "2026-07-09T20:00:00Z", "2026-07-09T10:30:00Z"],
    ],
    [
      "-12 hours",
      "Etc/GMT+12",
      ["2026-07-10T09:30:00Z", "2026-07-10T11:30:00Z", "2026-07-10T09:00:00Z"],
    ],
  ])(
    "a place at +14 hours and one at %s, a day apart at the same hour: the order holds wherever a step of the read begins",
    async (_name, zone, [atA, atB, atC]) => {
      const place = await salesShop("sales-rows-edge");
      try {
        const east = await makeOrder(place);
        const west = await makeOrder(place);
        rentalAt(place, east, addLocation(place, "East", "Pacific/Kiritimati"));
        const far = addLocation(place, "West", "America/New_York");
        // The table refuses a zone's name with a digit: written by hand.
        byHand(
          `update platform.locations set timezone = '${zone}' where id = '${far}';`,
        );
        rentalAt(place, west, far);
        const c = await asServer.pay(place, east, 100, atC);
        const a = await asServer.pay(place, east, 200, atA);
        const b = await asServer.pay(place, west, 300, atB);
        const z = await asServer.pay(place, west, 400, "2026-07-31T12:00:00Z");
        expect(
          Object.fromEntries(
            moves(place, "2026-07-01", "2026-07-30").map((m) => [
              m.payment_id,
              m.day,
            ]),
          ),
        ).toEqual({ [a]: "2026-07-10", [b]: "2026-07-09", [c]: "2026-07-10" });
        const read = async (from: string, to: string, limit: number) =>
          (
            await rowsOf(
              place,
              dates(from, to, "2025-07-01", "2025-07-31"),
              limit,
            )
          ).rows.map((r) => r.payment_id);
        // The first step of a page goes back a few days from the newest row:
        // on one of these its first day is the 10th, between the two places.
        for (let day = 10; day <= 31; day++) {
          byHand(
            `update platform.payments set received_at = '2026-07-${day}T12:00:00Z' where id = '${z}';`,
          );
          for (const limit of [1, 2, 3])
            expect(
              await read("2026-07-01", "2026-07-31", limit),
              `${day} July, ${limit} at a time`,
            ).toEqual([z, b, a, c]);
        }
        // From the 10th on, only East's rows, which begin on the 9th in UTC.
        expect(await read("2026-07-10", "2026-07-30", 50)).toEqual([a, c]);
      } finally {
        await deleteTenant(place);
      }
    },
    60_000,
  );

  it("a row says its order, its customer, its place and zone, and who recorded it", async () => {
    const { rows } = await rowsOf(
      shop,
      { ...ALL, recorded_by: staffId, location_id: york },
      50,
    );
    expect(rows).toHaveLength(1);
    const number = Number(
      sqlValue(
        `select number from platform.orders where id = '${rows[0].order_id}';`,
      ),
    );
    const name = sqlValue(
      `select coalesce(platform_private.person_name('${staffId}'), 'null');`,
    );
    expect(rows[0]).toEqual({
      payment_id: expect.any(String),
      order_id: expect.any(String),
      order_number: number,
      customer_id: expect.any(String),
      customer_name: "Row Rin",
      at: "2026-05-14T05:00:00.000000Z",
      day: "2026-05-14",
      location_id: york,
      location_name: "New York",
      timezone: "America/New_York",
      entered_at: "2026-05-14T05:00:00.000000Z",
      entered_day: "2026-05-14",
      line: "payment",
      method: "transfer",
      is_sale: true,
      amount: satang(200),
      sales: satang(200),
      deposits: 0,
      credit_kept: 0,
      tax_withheld: 0,
      vat: 1308,
      before_vat: 18692,
      recorded_by: staffId,
      recorded_by_name: name === "null" ? null : name,
      // sales-staff-charges.test.ts has the rows with one.
      extra_charges: [],
    });
  });

  it("taken on 21 December and typed on the 22nd: it counts on the 21st, and says it was entered on the 22nd", async () => {
    const order = await makeOrder(shop);
    const id = await asServer.pay(shop, order, satang(100), noon("2025-12-21"));
    byHand(
      `update platform.payments set created_at = '2025-12-21T17:00:01Z' where id = '${id}';`,
    );
    const { rows } = await rowsOf(
      shop,
      dates("2025-12-21", "2025-12-21", "2025-12-20", "2025-12-20"),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      day: "2025-12-21",
      entered_day: "2025-12-22",
    });
  });
});

describe("tax the customer kept back, stored with method cash", () => {
  it("under the filter cash it is in the summary and in the list, not a sale, 30.00 of tax withheld", async () => {
    const place = await salesShop("sales-rows-withheld");
    try {
      const order = await makeOrder(place);
      await asServer.pay(place, order, satang(970), noon("2026-05-01"));
      byHand(`
        update platform.payments set method = 'cash' where order_id = '${order}';
        insert into platform.payments (tenant_id, order_id, kind, method, amount, currency, source, received_at)
        values ('${place.id}', '${order}', 'withholding', 'cash', 3000, 'THB', 'system', '${noon("2026-05-02")}');`);
      const asked = { ...ALL, method: "cash" };
      const { rows } = await rowsOf(place, asked, 50);
      expect(rows.map((r) => [r.line, r.is_sale, r.amount, r.sales])).toEqual([
        ["tax_withheld", false, satang(30), 0],
        ["payment", true, satang(970), satang(970)],
      ]);
      const answer = await summed(place, asked);
      expect(answer.totals).toMatchObject({
        rows: 2,
        sales: satang(970),
        deposits: 0,
        credit_kept: 0,
        tax_withheld: satang(30),
      });
      expect(added(rows)).toEqual({
        rows: 2,
        ...Object.fromEntries(COLUMNS.map((c) => [c, answer.totals[c]])),
      });
    } finally {
      await deleteTenant(place);
    }
  }, 60_000);
});

describe("pages while the shop goes on", () => {
  /** A shop with `n` cash payments of 1, 2, 3... satang, a day apart from 1 March. */
  async function days(label: string, n: number) {
    const place = await salesShop(label);
    const order = await makeOrder(place);
    byHand(`
      insert into platform.payments (tenant_id, order_id, kind, method, amount, currency, source, received_at)
      select '${place.id}', '${order}', 'payment', 'cash', g, 'THB', 'system',
        '${noon("2026-03-01")}'::timestamptz + (g - 1) * interval '1 day'
      from generate_series(1, ${n}) g;`);
    return { place, order };
  }

  it("a location whose rows are all older than thousands at another: full pages, none lost", async () => {
    const { place } = await days("sales-rows-quiet", 120);
    try {
      const busy = await makeOrder(place);
      rentalAt(place, busy, addLocation(place, "Busy", "Asia/Bangkok"));
      byHand(`
        insert into platform.payments (tenant_id, order_id, kind, method, amount, currency, source, received_at)
        select '${place.id}', '${busy}', 'payment', 'cash', 1, 'THB', 'system',
          '${noon("2026-08-01")}'::timestamptz + g * interval '1 hour'
        from generate_series(1, 3000) g;`);
      const asked = { ...ALL, location_id: place.locationId };
      const sizes: number[] = [];
      const seen: number[] = [];
      let next: Cursor | null = null;
      do {
        const page = await salesRows(place, asked, next, 50);
        sizes.push(page.rows.length);
        seen.push(...page.rows.map((r) => r.amount));
        next = page.next;
      } while (next);
      expect(sizes).toEqual([50, 50, 20]);
      expect(seen).toEqual(Array.from({ length: 120 }, (_, n) => 120 - n));
    } finally {
      await deleteTenant(place);
    }
  }, 60_000);

  it.each([
    // Page one held 10 to 6 March; the 8th is behind the reader, the 3rd ahead.
    ["behind the reader: the list misses it, the summary has it", 8, 10, 0],
    [
      "ahead of the reader: the list has it, the summary before didn't",
      3,
      11,
      1,
    ],
  ])(
    "a row typed with an older date between two pages is never doubled, and the count and sums show it: %s",
    async (_name, day, listed, more) => {
      const { place, order } = await days("sales-rows-typed", 10);
      try {
        const before = (await summed(place, ALL)).totals;
        const one = await salesRows(place, ALL, null, 5);
        expect(one.rows.map((r) => r.amount)).toEqual([10, 9, 8, 7, 6]);
        await asServer.pay(
          place,
          order,
          1000,
          `2026-03-0${day}T09:00:00+07:00`,
        );
        const rows = [...one.rows];
        let next = one.next;
        while (next) {
          const page: Awaited<ReturnType<typeof salesRows>> = await salesRows(
            place,
            ALL,
            next,
            5,
          );
          rows.push(...page.rows);
          next = page.next;
        }
        expect(new Set(rows.map((r) => r.payment_id)).size).toBe(rows.length);
        const after = (await summed(place, ALL)).totals;
        const list = added(rows) as { rows: number; sales: number };
        expect(list.rows).toBe(listed);
        expect(list.sales).toBe(55 + more * 1000);
        expect([before.rows, before.sales]).toEqual([10, 55]);
        expect([after.rows, after.sales]).toEqual([11, 1055]);
        // So a reader that asks for the summary on both sides always sees it.
        expect([before.rows, after.rows].some((n) => n !== list.rows)).toBe(
          true,
        );
      } finally {
        await deleteTenant(place);
      }
    },
    60_000,
  );

  it("a cursor made by hand is only a place in time: later than everything, earlier than the period, another shop's row", async () => {
    const { place } = await days("sales-rows-hand", 10);
    try {
      const amounts = async (cursor: Cursor | null) => {
        const page = await salesRows(place, ALL, cursor, 50);
        expect(page.next).toBeNull();
        return page.rows.map((r) => r.amount);
      };
      const all = [10, 9, 8, 7, 6, 5, 4, 3, 2, 1];
      const id = "ffffffff-ffff-ffff-ffff-ffffffffffff";
      expect(await amounts(null)).toEqual(all);
      expect(await amounts({ at: "2027-06-01T00:00:00Z", id })).toEqual(all);
      expect(await amounts({ at: "9999-12-31T23:59:59Z", id })).toEqual(all);
      expect(await amounts({ at: "2025-06-01T00:00:00Z", id })).toEqual([]);
      expect(await amounts({ at: "0001-01-01T00:00:00Z", id })).toEqual([]);
      const theirs = await asServer.pay(
        other,
        await makeOrder(other),
        777,
        "2026-03-05T09:00:00+07:00",
      );
      // Theirs lies between the 4th and the 5th at noon: own rows, from there.
      expect(
        await amounts({ at: "2026-03-05T02:00:00.000000Z", id: theirs }),
      ).toEqual([4, 3, 2, 1]);
    } finally {
      await deleteTenant(place);
    }
  }, 60_000);
});

describe("who may ask, and what is refused", () => {
  const ask = (db: Db, args: Record<string, unknown> = {}) =>
    db.rpc(
      "sales_rows" as never,
      { p_tenant_id: shop.id, p_filters: ALL, ...args } as never,
    ) as unknown as Promise<{
      data: { ok: boolean; reason?: string } | null;
      error: { code: string; message: string } | null;
    }>;

  it.each(["owner", "manager"] as const)("the %s: yes", async (role) => {
    expect((await ask(shop.members[role].db)).data).toMatchObject({ ok: true });
  });
  it.each(["staff", "mechanic", "driver"] as const)(
    "the %s: not_allowed, whatever the filters say",
    async (role) => {
      expect((await ask(shop.members[role].db)).data).toEqual({
        ok: false,
        reason: "not_allowed",
      });
      expect(
        (await ask(shop.members[role].db, { p_filters: { from: "x" } })).data,
      ).toEqual({ ok: false, reason: "not_allowed" });
    },
  );
  it("another shop's owner: not_allowed; the server: no right to call it", async () => {
    expect((await ask(other.members.owner.db)).data).toEqual({
      ok: false,
      reason: "not_allowed",
    });
    expect((await ask(serviceClient())).error).toMatchObject({ code: "42501" });
  });
  it("another shop's location: not_found", async () => {
    expect(
      (
        await ask(shop.members.owner.db, {
          p_filters: { ...ALL, location_id: other.locationId },
        })
      ).data,
    ).toEqual({
      ok: false,
      reason: "not_found",
    });
  });

  const three = { ...ALL, compare_to: undefined };
  it.each([
    ["no filters", null],
    ["one of the four dates missing", three],
    ["a period that ends before it starts", { ...ALL, to: "2025-12-31" }],
    ["367 days", { ...ALL, to: "2027-01-02" }],
    ["367 days to compare with", { ...ALL, compare_to: "2026-01-02" }],
    ["30 February", { ...ALL, from: "2026-02-30" }],
    ["a filter nobody knows", { ...ALL, colour: "red" }],
    ["a method nobody knows", { ...ALL, method: "bitcoin" }],
    ["a place that is no id", { ...ALL, location_id: "Patong" }],
  ])("refused, as sales_summary() refuses it: %s", async (_name, p_filters) => {
    expect(
      (await ask(shop.members.owner.db, { p_filters })).error,
    ).toMatchObject({ code: "22023", message: "invalid_request" });
    const same = (await shop.members.owner.db.rpc(
      "sales_summary" as never,
      { p_tenant_id: shop.id, p_filters } as never,
    )) as unknown as { error: unknown };
    expect(same.error).toMatchObject({
      code: "22023",
      message: "invalid_request",
    });
  });

  const at = "2026-05-14T05:00:00.000000Z";
  it.each([
    ["a cursor with no id", { p_cursor: { at } }],
    ["a cursor with no time", { p_cursor: { id: randomUUID() } }],
    ["a cursor with more", { p_cursor: { at, id: randomUUID(), page: 2 } }],
    ["a cursor that is a list", { p_cursor: [at] }],
    [
      "a cursor with half a time",
      { p_cursor: { at: "2026-05-14", id: randomUUID() } },
    ],
    ["no rows at a time", { p_limit: 0 }],
    ["1,001 rows at a time", { p_limit: 1001 }],
  ])("refused: %s", async (_name, args) => {
    expect((await ask(shop.members.owner.db, args)).error).toMatchObject({
      code: "22023",
      message: "invalid_request",
    });
  });
});
