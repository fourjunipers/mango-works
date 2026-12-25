/**
 * platform_private.sales_moves(): what each ledger row counts for
 * (migration 20270101003000_platform_sales_moves; the plan's section 1).
 *
 * Every example of the plan, to the satang, with the figures written out by
 * hand. VAT is 7% inside the price. Then the days and places, and what the
 * function refuses to guess.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";
import { addCharge, defaultTaxRate, makeOrder } from "./ledger";
import {
  addLocation,
  asServer,
  byDay,
  byHand,
  dated,
  type Figures,
  moves,
  movesCall,
  noon,
  ownerDoes,
  rentalAt,
  salesShop,
  satang,
  sums,
} from "./sales";

let shop: TestTenant;

beforeAll(async () => {
  shop = await salesShop("sales-moves");
  await defaultTaxRate(shop, 700);
}, 60_000);
afterAll(() => deleteTenant(shop));

/** A charge whose whole total is taxed at 7%. */
const charge = (order: string, baht: number, kind = "booking") =>
  addCharge(shop, order, {
    kind,
    total: satang(baht),
    groups: [[700, satang(baht)]],
  });
const of = (order: string) => moves(shop).filter((m) => m.order_id === order);
const lines = (order: string) => of(order).map((m) => m.line);

type Case = {
  name: string;
  make: (order: string) => Promise<unknown>;
  /** Each day with a row, and its figures that are not 0. */
  expected: Record<string, Partial<Figures>>;
};

const pay = (o: string, baht: number, day: string, more = {}) =>
  asServer.pay(shop, o, satang(baht), noon(day), more);
const refund = (o: string, baht: number, day: string, more = {}) =>
  asServer.refund(shop, o, satang(baht), noon(day), more);
const deposit = (
  o: string,
  kind: string,
  baht: number,
  day: string,
  more = {},
) => asServer.deposit(shop, o, kind, satang(baht), noon(day), more);

const CASES: Case[] = [
  {
    name: "payment: 1,070.00 in cash",
    make: async (o) => {
      await charge(o, 1070);
      await pay(o, 1070, "2025-12-22");
    },
    expected: { "2025-12-22": { sales: 107000, vat: 7000 } },
  },
  {
    name: "part payment: 500.00 of 1,070.00, the other 570.00 later",
    make: async (o) => {
      await charge(o, 1070);
      await pay(o, 500, "2025-12-22");
      await pay(o, 570, "2025-12-24");
    },
    expected: {
      "2025-12-22": { sales: 50000, vat: 3271 },
      "2025-12-24": { sales: 57000, vat: 3729 },
    },
  },
  {
    name: "refund: 300.00 of 1,070.00 given back the next month",
    make: async (o) => {
      await charge(o, 1070);
      await pay(o, 1070, "2025-12-28");
      await refund(o, 300, "2026-01-03");
    },
    expected: {
      "2025-12-28": { sales: 107000, vat: 7000 },
      "2026-01-03": { sales: -30000, vat: -1963 },
    },
  },
  {
    name: "deposit: 3,000.00 taken, 1,800.00 given back, 1,200.00 kept for damage",
    make: async (o) => {
      const { payment_id: source } = await deposit(
        o,
        "deposit_in",
        3000,
        "2025-12-22",
      );
      const from = { deposit_source_id: source };
      await deposit(o, "deposit_out", 1800, "2025-12-25", from);
      await charge(o, 1200, "addition");
      await deposit(o, "deposit_capture", 1200, "2025-12-26", from);
    },
    expected: {
      "2025-12-22": { deposits: 300000 },
      "2025-12-25": { deposits: -180000 },
      "2025-12-26": { sales: 120000, deposits: -120000, vat: 7850 },
    },
  },
  {
    name: "deposit kept, then handed back in cash: sales over both days 0.00",
    make: async (o) => {
      const { payment_id: source } = await deposit(
        o,
        "deposit_in",
        3000,
        "2025-12-22",
      );
      await charge(o, 1200, "addition");
      const kept = await deposit(o, "deposit_capture", 1200, "2025-12-26", {
        deposit_source_id: source,
      });
      await refund(o, 1200, "2025-12-28", { payment_id: kept.payment_id });
    },
    expected: {
      "2025-12-22": { deposits: 300000 },
      "2025-12-26": { sales: 120000, deposits: -120000, vat: 7850 },
      "2025-12-28": { sales: -120000, vat: -7850 },
    },
  },
  {
    name: "card hold: 5,000.00 held, 1,500.00 captured, 3,500.00 released",
    make: async (o) => {
      const { payment_id: hold } = await deposit(
        o,
        "deposit_hold",
        5000,
        "2025-12-22",
      );
      const from = { deposit_source_id: hold };
      await charge(o, 1500, "addition");
      await deposit(o, "deposit_capture", 1500, "2025-12-26", from);
      await deposit(o, "deposit_release", 3500, "2025-12-27", from);
    },
    expected: { "2025-12-26": { sales: 150000, vat: 9813 } },
  },
  {
    name: "credit: 3,000.00 paid, shortened to 2,400.00, the 600.00 pays an extension",
    make: async (o) => {
      await charge(o, 3000);
      await pay(o, 3000, "2025-12-22");
      await charge(o, -600, "difference");
      await charge(o, 600, "extension");
    },
    expected: { "2025-12-22": { sales: 300000, vat: 19626 } },
  },
  {
    name: "credit: the 600.00 is refunded",
    make: async (o) => {
      await charge(o, 3000);
      await pay(o, 3000, "2025-12-22");
      await charge(o, -600, "difference");
      await refund(o, 600, "2025-12-29");
    },
    expected: {
      "2025-12-22": { sales: 300000, vat: 19626 },
      "2025-12-29": { sales: -60000, vat: -3925 },
    },
  },
  {
    name: "write-off: the 600.00 is kept",
    make: async (o) => {
      await charge(o, 3000);
      await pay(o, 3000, "2025-12-22");
      await charge(o, -600, "difference");
      await dated(o, noon("2025-12-29"), () =>
        ownerDoes(shop, "write_off_credit", o),
      );
    },
    expected: {
      "2025-12-22": { sales: 300000, vat: 19626 },
      "2025-12-29": { credit_kept: 60000 },
    },
  },
  {
    name: "chargeback on 20 Dec, won on 15 Jan: December 0.00, January 2,140.00",
    make: async (o) => {
      await charge(o, 2140);
      const paid = await pay(o, 2140, "2025-12-05", { method: "card" });
      const back = await asServer.chargeback(shop, o, paid, noon("2025-12-20"));
      await asServer.reverse(shop, o, back, noon("2026-01-15"));
    },
    expected: {
      "2025-12-05": { sales: 214000, vat: 14000 },
      "2025-12-20": { sales: -214000, vat: -14000 },
      "2026-01-15": { sales: 214000, vat: 14000 },
    },
  },
  {
    name: "a refund the bank failed: back in sales on the day it came back",
    make: async (o) => {
      await charge(o, 1070);
      await pay(o, 1070, "2025-12-05", { method: "transfer" });
      const back = await refund(o, 300, "2025-12-06", { method: "transfer" });
      await asServer.reverse(shop, o, back, noon("2025-12-09"));
    },
    expected: {
      "2025-12-05": { sales: 107000, vat: 7000 },
      "2025-12-06": { sales: -30000, vat: -1963 },
      "2025-12-09": { sales: 30000, vat: 1963 },
    },
  },
  {
    name: "a deposit's return the bank failed: a deposit again, never a sale",
    make: async (o) => {
      const { payment_id: source } = await deposit(
        o,
        "deposit_in",
        3000,
        "2025-12-05",
      );
      const { payment_id: out } = await deposit(
        o,
        "deposit_out",
        1800,
        "2025-12-06",
        {
          deposit_source_id: source,
          method: "transfer",
        },
      );
      await asServer.reverse(shop, o, out, noon("2025-12-09"));
    },
    expected: {
      "2025-12-05": { deposits: 300000 },
      "2025-12-06": { deposits: -180000 },
      "2025-12-09": { deposits: 180000 },
    },
  },
  {
    name: "archived order, late payment: 850.00 on the day it arrives",
    make: async (o) => {
      await charge(o, 850);
      byHand(
        `update platform.orders set status = 'archived', archived_at = '${noon("2025-12-20")}' where id = '${o}';`,
      );
      await pay(o, 850, "2026-01-10", { method: "promptpay" });
    },
    expected: { "2026-01-10": { sales: 85000, vat: 5561 } },
  },
  {
    name: "tax withheld: bill 10,700.00, 500.00 withheld, 10,200.00 paid",
    make: async (o) => {
      await charge(o, 10700);
      await pay(o, 10200, "2025-12-22", { method: "transfer" });
      await pay(o, 500, "2025-12-22", { kind: "withholding", method: null });
    },
    expected: {
      "2025-12-22": { sales: 1020000, vat: 66729, tax_withheld: 50000 },
    },
  },
  {
    name: "three parts of 1,070.00 carry 69.99 of VAT, not 70.00",
    make: async (o) => {
      await charge(o, 1070);
      for (const part of [356.67, 356.67, 356.66])
        await pay(o, part, "2025-12-22");
    },
    expected: { "2025-12-22": { sales: 107000, vat: 6999 } },
  },
];

describe("the plan's examples, to the satang", () => {
  it.each(CASES)("$name", async ({ make, expected }) => {
    const order = await makeOrder(shop);
    await make(order);
    expect(byDay(of(order))).toEqual(expected);
  });

  it("a cancel after a write-off changes nothing: Sales 1,000.00, VAT 65.42, Credit kept 300.00, January 0.00 in every column; nor does its restore", async () => {
    const order = await makeOrder(shop);
    await charge(order, 1000);
    await pay(order, 1000, "2025-12-28");
    await charge(order, -300, "difference");
    await dated(order, noon("2025-12-29"), () =>
      ownerDoes(shop, "write_off_credit", order),
    );
    const kept = {
      sales: 100000,
      vat: 6542,
      credit_kept: 30000,
      deposits: 0,
      tax_withheld: 0,
    };
    const december = {
      "2025-12-28": { sales: 100000, vat: 6542 },
      "2025-12-29": { credit_kept: 30000 },
    };
    expect(byDay(of(order))).toEqual(december);

    await dated(order, noon("2026-01-03"), () =>
      ownerDoes(shop, "cancel_order", order),
    );
    expect(lines(order).sort()).toEqual([
      "credit_written_off",
      "credit_written_off",
      "payment",
      "write_off_reversed",
    ]);
    expect(byDay(of(order))).toEqual({ ...december, "2026-01-03": {} });
    expect(sums(of(order))).toEqual(kept);

    await dated(order, noon("2026-01-04"), () =>
      ownerDoes(shop, "restore_order", order),
    );
    expect(byDay(of(order))).toEqual({ ...december, "2026-01-03": {} });
    expect(sums(of(order))).toEqual(kept);
  });
});

describe("the line each row stands on", () => {
  it("a deposit kept from money and one kept from a card hold are told apart, through the capture", async () => {
    const order = await makeOrder(shop);
    const from = async (kind: string) =>
      (await deposit(order, kind, 3000, "2025-12-22")).payment_id;
    const [cash, hold] = [await from("deposit_in"), await from("deposit_hold")];
    for (const source of [cash, hold]) {
      await charge(order, 1000, "addition");
      await deposit(order, "deposit_capture", 1000, "2025-12-26", {
        deposit_source_id: source,
      });
    }
    expect(
      of(order)
        .map((m) => [m.line, m.method, m.sales, m.deposits])
        .sort(),
    ).toEqual([
      ["deposit_kept", null, 0, -100000],
      ["deposit_taken", "cash", 0, 300000],
      ["kept_from_deposit", "deposit", 100000, 0],
      ["kept_from_hold", "deposit", 100000, 0],
    ]);
  });

  it("who recorded it, and when it was entered, come with the row", async () => {
    const order = await makeOrder(shop);
    await charge(order, 100);
    await pay(order, 100, "2025-12-22");
    const [row] = of(order);
    expect(row.who).toBeNull();
    expect(row.day).toBe("2025-12-22");
    // Entered now, long after it was received.
    expect(Date.parse(row.entered_at)).toBeGreaterThan(
      Date.parse("2026-01-01T00:00:00Z"),
    );
  });
});

describe("the day and the place", () => {
  let two: TestTenant;
  let york: string;
  beforeAll(async () => {
    two = await salesShop("sales-places");
    york = addLocation(two, "New York", "America/New_York");
  }, 60_000);
  afterAll(() => deleteTenant(two));

  /** An order with a payment of 100.00 at each time, at `place`. */
  async function paidAt(
    place: string | null,
    ...times: string[]
  ): Promise<string> {
    const order = await makeOrder(two);
    if (place) rentalAt(two, order, place);
    await addCharge(two, order, { total: 10000 * times.length });
    for (const at of times) await asServer.pay(two, order, 10000, at);
    return order;
  }
  const days = (order: string, from?: string, to?: string, place?: string) =>
    moves(two, from, to, place)
      .filter((m) => m.order_id === order)
      .map((m) => [m.day, m.sales]);

  it("23:59:30 and 00:00:30 are two days, and each day's read holds its own", async () => {
    const order = await paidAt(
      null,
      "2025-12-22T23:59:30+07:00",
      "2025-12-23T00:00:30+07:00",
    );
    expect(days(order)).toEqual([
      ["2025-12-22", 10000],
      ["2025-12-23", 10000],
    ]);
    expect(days(order, "2025-12-22", "2025-12-22")).toEqual([
      ["2025-12-22", 10000],
    ]);
    expect(days(order, "2025-12-23", "2025-12-23")).toEqual([
      ["2025-12-23", 10000],
    ]);
  });

  it("one moment is a different day at each of two locations, and counts once with both", async () => {
    const at = "2025-12-23T01:00:00+07:00";
    const [here, there] = [
      await paidAt(two.locationId, at),
      await paidAt(york, at),
    ];
    expect(days(here)).toEqual([["2025-12-23", 10000]]);
    expect(days(there)).toEqual([["2025-12-22", 10000]]);
    expect(days(there, "2025-12-22", "2025-12-22", york)).toEqual([
      ["2025-12-22", 10000],
    ]);
    expect(days(there, "2025-12-22", "2025-12-22", two.locationId)).toEqual([]);
  });

  it("New York, 1 November 2026: 01:30 comes twice, and both payments are that day's", async () => {
    const order = await paidAt(
      york,
      "2026-11-01T01:30:00-04:00",
      "2026-11-01T01:30:00-05:00",
    );
    expect(days(order, "2026-11-01", "2026-11-01")).toEqual([
      ["2026-11-01", 10000],
      ["2026-11-01", 10000],
    ]);
  });

  it("New York, 8 March 2026, a day of 23 hours: its first and last half hour are that day's, the next midnight is not", async () => {
    const order = await paidAt(
      york,
      "2026-03-08T00:10:00-05:00",
      "2026-03-08T23:50:00-04:00",
      "2026-03-09T00:10:00-04:00",
    );
    expect(days(order, "2026-03-08", "2026-03-08")).toEqual([
      ["2026-03-08", 10000],
      ["2026-03-08", 10000],
    ]);
  });

  it("an order's place is its first rental's, by position; with no rental, the default location's", async () => {
    const order = await makeOrder(two);
    rentalAt(two, order, two.locationId, 1);
    rentalAt(two, order, york, 0);
    await addCharge(two, order, { total: 10000 });
    await asServer.pay(two, order, 10000, noon("2025-12-22"));
    const none = await paidAt(null, noon("2025-12-22"));
    const place = (id: string) =>
      moves(two).find((m) => m.order_id === id)?.location_id;
    expect(place(order)).toBe(york);
    expect(place(none)).toBe(two.locationId);
  });

  it("another shop's id and location give no rows", () => {
    expect(moves(shop, undefined, undefined, york)).toEqual([]);
    expect(
      moves({ ...two, id: "00000000-0000-4000-8000-000000000000" }),
    ).toEqual([]);
  });
});

describe("the far ends of the clock", () => {
  it("+14 and -12 hours: a day's first and last second are its own, the second before and after are not", async () => {
    const far = await salesShop("sales-moves-far");
    try {
      const places = [
        [addLocation(far, "Kiritimati", "Pacific/Kiritimati"), "+14:00"],
        [addLocation(far, "Baker", "Pacific/Niue"), "-12:00"],
      ];
      // No place where people live is at -12, and the app takes no such name.
      byHand(
        `update platform.locations set timezone = 'Etc/GMT+12' where id = '${places[1][0]}';`,
      );
      for (const [place, offset] of places) {
        const order = await makeOrder(far);
        rentalAt(far, order, place);
        for (const [n, at] of [
          "2026-06-14T23:59:59",
          "2026-06-15T00:00:00",
          "2026-06-15T23:59:59",
          "2026-06-16T00:00:00",
        ].entries())
          await asServer.pay(far, order, 10 ** n, `${at}${offset}`);
        const on = (from: string, to = from) =>
          sums(moves(far, from, to, place)).sales;
        expect(on("2026-06-15")).toBe(110);
        expect(on("2026-06-14")).toBe(1);
        expect(on("2026-06-16")).toBe(1000);
      }
      // With both, each payment is once on its own place's date.
      expect(sums(moves(far, "2026-06-15", "2026-06-15")).sales).toBe(220);
    } finally {
      await deleteTenant(far);
    }
  });
});

describe("VAT that is stored and not always counted", () => {
  it("a shop that has VAT on deposits when it takes them: the deposit's rows carry VAT and count 0; the kept part counts once", async () => {
    const taxed = await salesShop("sales-moves-dep-vat");
    try {
      await defaultTaxRate(taxed, 700);
      byHand(
        `update platform.tenants set deposit_vat_mode = 'on_receipt' where id = '${taxed.id}';`,
      );
      const order = await makeOrder(taxed);
      const at = noon("2025-12-22");
      const { payment_id: source } = await asServer.deposit(
        taxed,
        order,
        "deposit_in",
        satang(3000),
        at,
      );
      const from = { deposit_source_id: source };
      await asServer.deposit(
        taxed,
        order,
        "deposit_out",
        satang(1800),
        at,
        from,
      );
      await addCharge(taxed, order, {
        kind: "addition",
        total: satang(1200),
        groups: [[700, satang(1200)]],
      });
      await asServer.deposit(
        taxed,
        order,
        "deposit_capture",
        satang(1200),
        at,
        from,
      );
      // The two rows do carry it: 196.26 and 117.76.
      expect(
        sqlValue(`
          select string_agg(p.kind || ' ' || (p.rate_groups -> 0 ->> 'vat'), ', ' order by p.kind)
          from platform.payments p
          where p.order_id = '${order}' and p.kind in ('deposit_in', 'deposit_out');`),
      ).toBe("deposit_in 19626, deposit_out 11776");
      expect(byDay(moves(taxed))).toEqual({
        "2025-12-22": { sales: 120000, vat: 7850 },
      });
    } finally {
      await deleteTenant(taxed);
    }
  });

  /** 1,200.00 at 7% with 200.00 off at 10%, paid in full: VAT 78.50 less 18.18. */
  const twoRates = async () => {
    const order = await makeOrder(shop);
    await addCharge(shop, order, {
      total: satang(1000),
      groups: [
        [700, satang(1200)],
        [1000, -satang(200)],
      ],
    });
    await pay(order, 1000, "2025-12-22");
    return order;
  };

  it("a refund over two VAT rates, one group of it negative: its VAT is 78.50 less 18.18", async () => {
    const order = await twoRates();
    // By hand: the ledger's own refund never holds a negative group (next test).
    byHand(`
      insert into platform.payments (tenant_id, order_id, kind, method, amount, currency, source,
        refunds_payment_id, received_at, rate_groups)
      select p.tenant_id, p.order_id, 'refund', 'cash', p.amount, p.currency, 'system', p.id,
        '${noon("2025-12-23")}', p.rate_groups
      from platform.payments p where p.order_id = '${order}';`);
    expect(byDay(of(order))).toEqual({
      "2025-12-22": { sales: 100000, vat: 6032 },
      "2025-12-23": { sales: -100000, vat: -6032 },
    });
  });

  // One rate is read where it stands, anything else is added up: the same
  // answer whatever the list holds.
  it.each([
    ["one rate", `[{"rate_bp": 700, "vat": "7000"}]`, 7000],
    [
      "one rate, a refund's sign in it",
      `[{"rate_bp": 700, "vat": "-7000"}]`,
      -7000,
    ],
    ["one rate that says no VAT", `[{"rate_bp": 0}]`, 0],
    ["one rate whose VAT is null", `[{"rate_bp": 0, "vat": null}]`, 0],
    ["two rates", `[{"vat": "7000"}, {"vat": "-1818"}]`, 5182],
    [
      "two rates, one of them without VAT",
      `[{"vat": "7000"}, {"rate_bp": 0}]`,
      7000,
    ],
    ["an empty list", "[]", 0],
    ["no list", null, 0],
  ])("a stored VAT of %s", async (_, groups, vat) => {
    const order = await makeOrder(shop);
    byHand(`
      insert into platform.payments (tenant_id, order_id, kind, method, amount, currency, source,
        received_at, rate_groups)
      values ('${shop.id}', '${order}', 'payment', 'cash', 107000, 'THB', 'system',
        '${noon("2025-12-22")}', ${groups === null ? "null" : `'${groups}'`});`);
    expect(sums(of(order))).toMatchObject({ sales: 107000, vat });
  });

  it("the ledger's own refund of such a payment takes the 7% group alone, and the report adds up what the ledger stored", async () => {
    const order = await twoRates();
    await refund(order, 250, "2025-12-23");
    await refund(order, 750, "2025-12-24");
    expect(byDay(of(order))).toEqual({
      "2025-12-22": { sales: 100000, vat: 6032 },
      "2025-12-23": { sales: -25000, vat: -1636 },
      "2025-12-24": { sales: -75000, vat: -4907 },
    });
  });
});

describe("what is not in the rule raises an error, never a 0", () => {
  /** sales_moves() over a shop with one odd row, in a transaction rolled back. */
  const odd = (statements: string) =>
    sql(`
      \\set VERBOSITY verbose
      begin;
      set local session_replication_role = replica;
      alter table platform.payments drop constraint payments_kind_check;
      ${statements}
      select count(*) from ${movesCall(shop.id)};
      rollback;`).failed;
  const row = (id: string, kind: string, more: Record<string, string> = {}) => `
    insert into platform.payments (id, tenant_id, order_id, kind, amount, currency, source,
      received_at${Object.keys(more)
        .map((k) => `, ${k}`)
        .join("")})
    select '${id}', '${shop.id}', o.id, '${kind}', 100, 'THB', 'system', now()${Object.values(
      more,
    )
      .map((v) => `, '${v}'`)
      .join("")}
    from platform.orders o where o.tenant_id = '${shop.id}' limit 1;`;
  const [A, B] = [
    "00000000-0000-4000-8000-0000000000a1",
    "00000000-0000-4000-8000-0000000000a2",
  ];

  it("a new kind of row", () => {
    expect(odd(row(A, "tip"))).toMatch(/sales_move_unknown[\s\S]*tip/);
  });

  it.each([
    "payment",
    "withholding",
    "deposit_in",
    "deposit_hold",
    "deposit_release",
    "credit_applied",
  ])("a reversal of a %s", (kind) => {
    expect(
      odd(
        row(A, kind, {
          ...(kind === "payment" ||
          kind === "deposit_in" ||
          kind === "deposit_hold"
            ? { method: "cash" }
            : {}),
          ...(kind === "deposit_in" || kind === "deposit_hold" ? { deposit_covers: "100" } : {}),
          ...(kind === "deposit_release" ? { deposit_source_id: B } : {}),
        }) + row(B, "reversal", { reverses_payment_id: A }),
      ),
    ).toMatch(new RegExp(`sales_move_unknown[\\s\\S]*reversal of ${kind}`));
  });

  // Which plan Postgres picks must not decide whether the page answers.
  it.each([
    ["as Postgres plans it", ""],
    ["no hash join", "set local enable_hashjoin = off;"],
    ["no nested loop", "set local enable_nestloop = off;"],
    [
      "only nested loops",
      "set local enable_hashjoin = off; set local enable_mergejoin = off;",
    ],
    ["joins as written", "set local join_collapse_limit = 1;"],
    [
      "joins as written, only nested loops",
      "set local join_collapse_limit = 1; set local enable_hashjoin = off; set local enable_mergejoin = off;",
    ],
    ["the general plan", "set local plan_cache_mode = force_generic_plan;"],
  ])(
    "%s: a row that no rule names stops the day and the place it is on, and no other",
    (_, plan) => {
      const place = "00000000-0000-4000-8000-0000000000a3";
      const asked = (from: string, to: string, where: string | null) =>
        sql(`
          \\set VERBOSITY verbose
          begin;
          set local session_replication_role = replica;
          alter table platform.payments drop constraint payments_kind_check;
          insert into platform.locations (id, tenant_id, name, timezone)
          values ('${place}', '${shop.id}', 'Elsewhere', 'Asia/Bangkok');
          ${row(A, "tip")}
          update platform.payments set received_at = '2024-05-10T12:00:00+07:00' where id = '${A}';
          ${plan}
          select count(*) from ${movesCall(shop.id, from, to, where)};
          rollback;`).failed;
      // The day itself, everywhere and at its own place.
      expect(asked("2024-05-10", "2024-05-10", null)).toMatch(/tip/);
      expect(asked("2024-05-10", "2024-05-10", shop.locationId)).toMatch(/tip/);
      // The day before and the day after, and the day itself elsewhere.
      expect(asked("2024-05-09", "2024-05-09", null)).toBe("");
      expect(asked("2024-05-11", "2024-05-11", null)).toBe("");
      expect(asked("2024-05-10", "2024-05-10", place)).toBe("");
    },
    20_000,
  );

  it("an order that has no place, so no day: a shop always has a default location, and none is guessed", () => {
    expect(
      odd(`delete from platform.locations where tenant_id = '${shop.id}';`),
    ).toMatch(/sales_move_unknown[\s\S]*no location/);
    // Without the triggers off, the database keeps the default location.
    expect(
      sql(`delete from platform.locations where tenant_id = '${shop.id}';`)
        .failed,
    ).toMatch(/keeps its default location/);
    expect(
      sqlValue(
        `select count(*) from platform.locations where tenant_id = '${shop.id}';`,
      ),
    ).toBe("1");
  });
});
