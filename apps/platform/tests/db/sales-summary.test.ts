/**
 * platform.sales_summary(): the figures of the Sales page in one call
 * (migration 20270101003000_platform_sales_moves; the plan's sections 3, 5
 * and 6).
 *
 * It adds up sales_moves() and decides no sign (sales-one-place.test.ts). It
 * never works out the earlier period: the four dates are the caller's.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  anonClient,
  deleteTenant,
  serviceClient,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { addCharge, asStaff, defaultTaxRate, makeOrder, taken } from "./ledger";
import {
  addLocation,
  asServer,
  dated,
  dates,
  moves,
  noon,
  ownerDoes,
  rentalAt,
  salesShop,
  satang,
  type Summary,
  summary,
  summed,
} from "./sales";

/** 22 to 31 Dec 2025, beside 12 to 21 Dec. */
const PERIOD = dates("2025-12-22", "2025-12-31", "2025-12-12", "2025-12-21");
const TAXED = (baht: number) => ({
  total: satang(baht),
  groups: [[700, satang(baht)] as [number, number]],
});

/**
 * One shop with one of everything, all on 22 to 26 December but one payment
 * of the period before and one after. The figures are worked out by hand.
 */
let shop: TestTenant;
let york: string;

beforeAll(async () => {
  shop = await salesShop("sales-summary");
  york = addLocation(shop, "New York", "America/New_York");
  await defaultTaxRate(shop, 700);
  // A: 1,070.00 in cash, 300.00 of it given back by transfer.
  const a = await makeOrder(shop);
  await addCharge(shop, a, TAXED(1070));
  await asServer.pay(shop, a, 107000, noon("2025-12-22"));
  await asServer.refund(shop, a, 30000, noon("2025-12-24"), {
    method: "transfer",
  });
  // B: 3,000.00 of deposit in cash, 1,800.00 given back, 1,200.00 kept.
  const b = await makeOrder(shop);
  const { payment_id: deposit } = await asServer.deposit(
    shop,
    b,
    "deposit_in",
    300000,
    noon("2025-12-22"),
  );
  await asServer.deposit(shop, b, "deposit_out", 180000, noon("2025-12-26"), {
    deposit_source_id: deposit,
  });
  await addCharge(shop, b, { ...TAXED(1200), kind: "addition" });
  await asServer.deposit(
    shop,
    b,
    "deposit_capture",
    120000,
    noon("2025-12-26"),
    { deposit_source_id: deposit },
  );
  // C, in New York: 2,140.00 by card, taken back; 500.00 of a card hold kept.
  const c = await makeOrder(shop);
  rentalAt(shop, c, york);
  await addCharge(shop, c, TAXED(2140));
  const card = await asServer.pay(shop, c, 214000, noon("2025-12-23"), {
    method: "card",
  });
  await asServer.chargeback(shop, c, card, noon("2025-12-24"));
  const { payment_id: hold } = await asServer.deposit(
    shop,
    c,
    "deposit_hold",
    500000,
    noon("2025-12-23"),
  );
  await asServer.deposit(
    shop,
    c,
    "deposit_capture",
    50000,
    noon("2025-12-25"),
    { deposit_source_id: hold },
  );
  // D: 1,000.00 by transfer, 300.00 of credit kept, 100.00 withheld.
  const d = await makeOrder(shop);
  await addCharge(shop, d, TAXED(1100));
  await asServer.pay(shop, d, 100000, noon("2025-12-22"), {
    method: "transfer",
  });
  await asServer.pay(shop, d, 10000, noon("2025-12-22"), {
    method: null,
    kind: "withholding",
  });
  await addCharge(shop, d, { ...TAXED(-300), kind: "difference" });
  await dated(d, noon("2025-12-26"), () =>
    ownerDoes(shop, "write_off_credit", d),
  );
  // E: 400.00 in the period before, 900.00 after the period.
  const e = await makeOrder(shop);
  await addCharge(shop, e, TAXED(1300));
  await asServer.pay(shop, e, 40000, noon("2025-12-15"));
  await asServer.pay(shop, e, 90000, noon("2026-01-02"));
}, 120_000);
afterAll(() => deleteTenant(shop));

describe("the figures", () => {
  it("everything of the period, and what it is compared with", async () => {
    const got = await summed(shop, PERIOD);
    expect(got).toEqual({
      ok: true,
      currency: "THB",
      filters: { location_id: null, method: null, recorded_by: null },
      filtered: false,
      totals: {
        from: "2025-12-22",
        to: "2025-12-31",
        // A 2, B 4, C 3 (its hold and that capture count nowhere), D 3.
        rows: 12,
        // 1,070 - 300 + 1,200 + 2,140 - 2,140 + 500 + 1,000
        sales: 347000,
        // 70.00 - 19.63 + 78.50 + 140.00 - 140.00 + 32.71 + 65.42
        vat: 22700,
        before_vat: 324300,
        orders_paid: 4,
        deposits: 0,
        credit_kept: 30000,
        tax_withheld: 10000,
      },
      compare: {
        from: "2025-12-12",
        to: "2025-12-21",
        rows: 1,
        sales: 40000,
        vat: 2617,
        before_vat: 37383,
        orders_paid: 1,
        deposits: 0,
        credit_kept: 0,
        tax_withheld: 0,
      },
      change: 307000,
      by_method: [
        { method: "card", received: 214000, refunded: 0, undone: 0, net: 214000 },
        { method: "cash", received: 107000, refunded: 0, undone: 0, net: 107000 },
        { method: "transfer", received: 100000, refunded: 30000, undone: 0, net: 70000 },
      ],
      kept: { from_deposits: 120000, from_holds: 50000 },
      bank: { taken_back: 214000, returned: 0, net: -214000 },
      deposits: {
        taken: 300000,
        given_back: 180000,
        undone: 0,
        returned: 0,
        kept: 120000,
        by_method: [{ method: "cash", taken: 300000, given_back: 180000, undone: 0 }],
      },
      by_day: [
        { day: "2025-12-22", rows: 4, sales: 207000, vat: 13542 },
        { day: "2025-12-23", rows: 1, sales: 214000, vat: 14000 },
        { day: "2025-12-24", rows: 2, sales: -244000, vat: -15963 },
        { day: "2025-12-25", rows: 1, sales: 50000, vat: 3271 },
        { day: "2025-12-26", rows: 4, sales: 120000, vat: 7850 },
      ],
      by_month: [{ month: "2025-12", rows: 12, sales: 347000, vat: 22700 }],
    } satisfies Summary);
  });

  it("the lines, the days and the months each add up to the total, and a day read alone is that day's line", async () => {
    const got = await summed(
      shop,
      dates("2025-12-01", "2026-01-31", "2025-10-01", "2025-11-30"),
    );
    const total = (rows: { sales: number }[]) =>
      rows.reduce((sum, r) => sum + r.sales, 0);
    expect(got.totals.sales).toBe(347000 + 40000 + 90000);
    expect(
      got.by_method.reduce((sum, m) => sum + m.net, 0) +
        got.kept.from_deposits +
        got.kept.from_holds +
        got.bank.net,
    ).toBe(got.totals.sales);
    expect(total(got.by_day)).toBe(got.totals.sales);
    expect(got.by_month.map((m) => [m.month, m.sales])).toEqual([
      ["2025-12", 387000],
      ["2026-01", 90000],
    ]);
    for (const line of got.by_day) {
      const one = await summed(
        shop,
        dates(line.day, line.day, "2025-10-01", "2025-10-01"),
      );
      expect([one.totals.sales, one.totals.rows], line.day).toEqual([
        line.sales,
        line.rows,
      ]);
    }
  });

  it("the rows counted are sales_moves()'s own, those that are not a sale with them", async () => {
    const got = await summed(shop, PERIOD);
    const rows = moves(shop, PERIOD.from, PERIOD.to);
    expect(got.totals.rows).toBe(rows.length);
    expect(rows.filter((r) => r.sales === 0)).toHaveLength(5);
  });

  it("a period with nothing in it is zeros, never empty figures", async () => {
    const got = await summed(
      shop,
      dates("2024-01-01", "2024-01-31", "2023-12-01", "2023-12-31"),
    );
    expect(got.totals).toEqual({
      from: "2024-01-01",
      to: "2024-01-31",
      rows: 0,
      sales: 0,
      vat: 0,
      before_vat: 0,
      orders_paid: 0,
      deposits: 0,
      credit_kept: 0,
      tax_withheld: 0,
    });
    expect([got.change, got.by_method, got.by_day, got.by_month]).toEqual([
      0,
      [],
      [],
      [],
    ]);
    expect(got.kept).toEqual({ from_deposits: 0, from_holds: 0 });
    expect(got.bank).toEqual({ taken_back: 0, returned: 0, net: 0 });
    expect(got.deposits).toEqual({
      taken: 0,
      given_back: 0,
      undone: 0,
      returned: 0,
      kept: 0,
      by_method: [],
    });
  });
});

describe("the four dates are the caller's", () => {
  let one: TestTenant;
  beforeAll(async () => {
    one = await salesShop("sales-dates");
    const order = await makeOrder(one);
    await addCharge(one, order, { total: 100000 });
    await asServer.pay(one, order, 100000, noon("2026-01-30"));
  }, 60_000);
  afterAll(() => deleteTenant(one));

  it("1,000.00 paid on 30 Jan 2026: 1 to 31 March beside 1 to 28 Feb is 0.00, beside 29 Jan to 28 Feb is 1,000.00", async () => {
    const compared = async (from: string, to: string) => {
      const got = await summed(
        one,
        dates("2026-03-01", "2026-03-31", from, to),
      );
      expect(got.totals.sales).toBe(0);
      expect(got.compare).toMatchObject({ from, to });
      return [got.compare.sales, got.change];
    };
    expect(await compared("2026-02-01", "2026-02-28")).toEqual([0, 0]);
    expect(await compared("2026-01-29", "2026-02-28")).toEqual([
      100000, -100000,
    ]);
  });

  it("366 days are taken, in either period; 367 are refused", async () => {
    // 2024 has 366 days.
    const leap = ["2024-01-01", "2024-12-31"] as const;
    const longer = ["2024-01-01", "2025-01-01"] as const;
    await summed(one, dates(...leap, ...leap));
    for (const filters of [
      dates(...longer, ...leap),
      dates(...leap, ...longer),
    ])
      expect((await summary(one, filters)).error).toMatchObject({
        code: "22023",
        message: "invalid_request",
      });
  });

  const good = dates("2026-03-01", "2026-03-31", "2026-02-01", "2026-02-28");
  // Undefined is not sent.
  const three = { ...good, compare_to: undefined };
  it.each([
    ["one of the four is missing", three],
    ["one is null", { ...good, compare_from: null }],
    ["the period ends before it starts", { ...good, to: "2026-02-27" }],
    [
      "the earlier period ends before it starts",
      { ...good, compare_to: "2026-01-31" },
    ],
    ["a day that does not exist", { ...good, compare_to: "2026-02-29" }],
    ["a time, not a date", { ...good, from: "2026-03-01T00:00:00Z" }],
    ["a word", { ...good, from: "today" }],
    ["no end", { ...good, to: "infinity" }],
    ["a number", { ...good, from: 20260301 }],
    ["a key nobody knows", { ...good, locatoin_id: null }],
    ["a method nobody knows", { ...good, method: "bitcoin" }],
    ["a place that is no id", { ...good, location_id: "Patong" }],
    ["a person who is no id", { ...good, recorded_by: "Somchai" }],
  ])("refused: %s", async (_name, filters) => {
    expect((await summary(one, filters)).error).toMatchObject({
      code: "22023",
      message: "invalid_request",
    });
  });
});

describe("the filters", () => {
  it('"cash", with 3,000.00 of deposit taken in cash, 1,800.00 given back in cash and 1,200.00 kept: only rows with that method, and it says so', async () => {
    const got = await summed(shop, { ...PERIOD, method: "cash" });
    expect(got.filtered).toBe(true);
    expect(got.filters.method).toBe("cash");
    // The capture has no method and its payment has "deposit": neither is here.
    expect(got.deposits).toEqual({
      taken: 300000,
      given_back: 180000,
      undone: 0,
      returned: 0,
      kept: 0,
      by_method: [{ method: "cash", taken: 300000, given_back: 180000, undone: 0 }],
    });
    expect(got.kept).toEqual({ from_deposits: 0, from_holds: 0 });
    expect(got.totals).toMatchObject({
      rows: 3,
      sales: 107000,
      deposits: 120000,
      credit_kept: 0,
      tax_withheld: 0,
    });
    expect(got.compare.sales).toBe(40000);
  });

  it('a cash refund of 300.00 that failed and came back: under "cash" the 300.00 is off, and its return, which has no method, is not shown', async () => {
    const order = await makeOrder(shop);
    const [day, period] = [
      "2024-02-05",
      dates("2024-02-01", "2024-02-29", "2024-01-01", "2024-01-31"),
    ];
    await asServer.pay(shop, order, satang(1000), noon(day));
    const back = await asServer.refund(shop, order, satang(300), noon(day));
    await asServer.reverse(shop, order, back, noon("2024-02-06"));
    const all = await summed(shop, period);
    expect(all.totals).toMatchObject({ rows: 3, sales: satang(1000) });
    expect(all.bank).toEqual({
      taken_back: 0,
      returned: satang(300),
      net: satang(300),
    });
    const cash = await summed(shop, { ...period, method: "cash" });
    expect(cash.filtered).toBe(true);
    expect(cash.totals).toMatchObject({ rows: 2, sales: satang(700) });
    expect(cash.by_method).toEqual([
      {
        method: "cash",
        received: satang(1000),
        refunded: satang(300),
        undone: 0,
        net: satang(700),
      },
    ]);
    expect(cash.bank).toEqual({ taken_back: 0, returned: 0, net: 0 });
  });

  it('"card" leaves out the chargeback, which has no method; "deposit" shows what was kept', async () => {
    const card = await summed(shop, { ...PERIOD, method: "card" });
    expect(card.totals).toMatchObject({ rows: 1, sales: 214000 });
    expect(card.bank).toEqual({ taken_back: 0, returned: 0, net: 0 });
    const kept = await summed(shop, { ...PERIOD, method: "deposit" });
    expect(kept.kept).toEqual({ from_deposits: 120000, from_holds: 50000 });
    expect(kept.totals).toMatchObject({ rows: 2, sales: 170000, deposits: 0 });
    // Money that came in some way: never the way a deposit was kept.
    expect(kept.by_method).toEqual([]);
  });

  it("a location: its orders' money only; the two together are the whole", async () => {
    const [here, there, all] = [
      await summed(shop, { ...PERIOD, location_id: shop.locationId }),
      await summed(shop, { ...PERIOD, location_id: york }),
      await summed(shop, PERIOD),
    ];
    expect(there.totals).toMatchObject({ rows: 3, sales: 50000 });
    expect(there.filtered).toBe(true);
    for (const key of [
      "rows",
      "sales",
      "vat",
      "deposits",
      "credit_kept",
      "tax_withheld",
    ] as const)
      expect(here.totals[key] + there.totals[key], key).toBe(all.totals[key]);
  });

  it("another shop's location, or none there is: not_found, with no figure", async () => {
    const other = await salesShop("sales-other");
    try {
      for (const location_id of [other.locationId, randomUUID()])
        expect((await summary(shop, { ...PERIOD, location_id })).data).toEqual({
          ok: false,
          reason: "not_found",
        });
    } finally {
      await deleteTenant(other);
    }
  });

  it("who recorded it: that person's rows; another shop's person gives none, whatever they recorded there", async () => {
    const other = await salesShop("sales-people");
    try {
      const today = sqlValue(
        `select (now() at time zone 'Asia/Bangkok')::date;`,
      );
      // Around midnight the payments may fall on the next day.
      const now = {
        from: today,
        to: sqlValue(`select date '${today}' + 1;`),
        compare_from: "2024-01-01",
        compare_to: "2024-01-01",
      };
      for (const [tenant, who, amount] of [
        [other, "staff", 10000],
        [other, "manager", 20000],
        [shop, "staff", 55500],
      ] as const) {
        const order = await makeOrder(tenant);
        await addCharge(tenant, order, { total: amount });
        taken(
          await asStaff(tenant.members[who].db, "record_payment", tenant, {
            order_id: order,
            amount,
            method: "cash",
          }),
        );
      }
      const sales = async (id: string) => {
        const got = await summed(other, { ...now, recorded_by: id });
        expect(got.filtered).toBe(true);
        return [got.totals.rows, got.totals.sales];
      };
      expect(await sales(other.members.staff.id)).toEqual([1, 10000]);
      expect(await sales(other.members.manager.id)).toEqual([1, 20000]);
      expect(await sales(shop.members.staff.id)).toEqual([0, 0]);
      expect((await summed(other, now)).totals.sales).toBe(30000);
    } finally {
      await deleteTenant(other);
    }
  });
});

describe("who may read it", () => {
  it("owners and managers; staff, mechanics and drivers are answered not_allowed", async () => {
    for (const [role, member] of Object.entries(shop.members)) {
      const { data, error } = await summary(shop, PERIOD, member.db);
      expect(error, role).toBeNull();
      if (role === "owner" || role === "manager")
        expect(data.totals.sales, role).toBe(347000);
      else expect(data, role).toEqual({ ok: false, reason: "not_allowed" });
    }
  });

  it("another shop's owner is answered not_allowed, for a shop there is and for none; the role is asked before the location", async () => {
    const other = await salesShop("sales-stranger");
    try {
      const { owner } = other.members;
      for (const tenant of [shop, { ...shop, id: randomUUID() }])
        for (const filters of [
          PERIOD,
          { ...PERIOD, location_id: randomUUID() },
        ])
          expect((await summary(tenant, filters, owner.db)).data).toEqual({
            ok: false,
            reason: "not_allowed",
          });
    } finally {
      await deleteTenant(other);
    }
  });

  it("signed-out visitors and the server have no right to call it", async () => {
    for (const client of [anonClient(), serviceClient()])
      expect((await summary(shop, PERIOD, client)).error).toMatchObject({
        code: "42501",
      });
  });
});

describe("an invoice refunded whole, in parts", () => {
  it("300.00 at 7% given back as 100.00 and 200.00: 0.00 sales and 0.00 VAT, to the satang (papers 1.R: the second refund takes the VAT that is left, 13.09, not the 13.08 its own sum gives)", async () => {
    const own = await salesShop("sales-refund-parts");
    try {
      const order = await makeOrder(own);
      await addCharge(own, order, TAXED(300));
      await asServer.pay(own, order, 30000, noon("2025-12-22"));
      await addCharge(own, order, {
        kind: "difference",
        total: -30000,
        groups: [[700, -30000]],
      });
      await asServer.refund(own, order, 10000, noon("2025-12-23"), { method: "transfer" });
      await asServer.refund(own, order, 20000, noon("2025-12-24"), { method: "transfer" });
      expect(moves(own).map((m) => [m.day, m.sales, m.vat])).toEqual([
        ["2025-12-22", 30000, 1963],
        ["2025-12-23", -10000, -654],
        ["2025-12-24", -20000, -1309],
      ]);
      expect((await summed(own, PERIOD)).totals).toMatchObject({
        rows: 3,
        sales: 0,
        vat: 0,
        before_vat: 0,
      });
    } finally {
      await deleteTenant(own);
    }
  });
});
