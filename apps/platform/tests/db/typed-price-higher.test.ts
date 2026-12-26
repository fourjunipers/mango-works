/**
 * A price typed by staff may be higher than the list (one-order-page plan,
 * 14.5; Mark, 25 Dec 2026; migration 20270101004010): the change's fraction
 * has a sign, at most ten times the price is added, and with a higher price
 * "keep" stands first when the rental gets shorter.
 *
 * Rows 16 to 21 of the plan's 14.3, for a Click (฿250 a day) typed ฿220 and
 * typed ฿300; the percentage deposit of 14.8; a day's sales and cash with a
 * price over the list and one under it, worked out by hand; and what the
 * database refuses. Amounts are THB minor units.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  earlyReturnFor,
  repriceBooking,
  type PriceChoice,
} from "@/lib/order-changes";
import { createTenant, deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";
import { minutes, name } from "./order-status";
import { brokenInvariants } from "./ledger";
import { dates, rowsOf, salesShop, summed } from "./sales";
import { DAY, thb, typedPrices } from "./typed-prices";

vi.setConfig({ testTimeout: 60_000 });

let shop: TestTenant;
const {
  bikeAt,
  book,
  builtSwap,
  call,
  click,
  ctxOf,
  extend,
  lateDay,
  linesOf,
  out3,
  pickUp,
  swap,
  written,
} = typedPrices(() => shop);

async function settings(p_settings: Record<string, unknown>, tenant = shop) {
  const { error } = await tenant.members.owner.db.rpc("save_pricing_settings", {
    p_tenant_id: tenant.id,
    p_settings: p_settings as never,
  });
  if (error) throw new Error(error.message);
}

beforeAll(async () => {
  shop = await createTenant("typedhigher", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  await settings({ deposit_mode: "none" });
}, 120_000);
afterAll(async () => {
  expect(brokenInvariants(shop)).toEqual([]);
  await deleteTenant(shop);
});

/** A Click booked ahead for `days` at ฿`each` a day, typed. */
async function ahead(each: number, days: number) {
  const bike = await bikeAt(250);
  const start = new Date(Date.now() + 5 * DAY);
  const end = new Date(start.getTime() + days * DAY);
  const o = await book([{ product: bike.id, start, end }], { typed: [{ line: 0, baht: each * days }] });
  return { ...o, start, end, rental: o.rentalIds[0] };
}

async function pay(orderId: string, amount: number) {
  expect(
    await call("record_payment", {
      p_payment: { order_id: orderId, amount, method: "cash", kind: "payment", idempotency_key: randomUUID() },
    }),
  ).toMatchObject({ ok: true });
}

/** Change dates to `days`, stored; what the preview said. */
async function changeDays(o: { orderId: string; rental: string; start: Date }, days: number, choice?: PriceChoice) {
  const end = new Date(o.start.getTime() + days * DAY);
  const built = await repriceBooking(await ctxOf(o.orderId), {
    dates: new Map([[o.rental, { start: o.start, end }]]),
    ...(choice ? { priceChoice: new Map([[o.rental, choice]]) } : {}),
  });
  if (!built.ok) throw new Error(JSON.stringify(built));
  const { repriced } = built;
  const answer = await call("change_rental_dates", {
    p_order_id: o.orderId,
    p_request: {
      rentals: [{ rental_id: o.rental, starts_at: o.start.toISOString(), ends_at: end.toISOString() }],
      replace: repriced.replace,
      priced_as: repriced.pricedAs,
      charges: repriced.charges,
    },
  });
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
  return repriced;
}
const orderTotal = (orderId: string) =>
  Number(
    sqlValue(
      `select coalesce(sum(total), 0) from platform.order_charges where order_id = '${orderId}' and status <> 'void';`,
    ),
  );
async function history(orderId: string) {
  const { data, error } = await shop.members.staff.db.rpc("order_history", {
    p_tenant_id: shop.id,
    p_order_id: orderId,
  });
  if (error) throw new Error(error.message);
  return (data as unknown as { events: { event: string; detail: Record<string, unknown> }[] }).events;
}

describe("the plan's first test: a Click typed ฿300 a day on New order", () => {
  it("3 days are stored at ฿900, ฿50 of 250 over; Extend by 2 days is ฿600; History says 20% over", async () => {
    const o = await click(300);
    expect(linesOf(o.rental, "booking")).toEqual([
      { amount: thb(900), list: thb(750), num: thb(-150), by: shop.members.owner.id, carried: false },
    ]);
    expect(await extend(o.orderId, o.rental, o.end, 2)).toBe(thb(600));
    expect(linesOf(o.rental, "extension")).toEqual([
      { amount: thb(600), list: thb(500), num: thb(-150), by: shop.members.owner.id, carried: true },
    ]);
    const events = await history(o.orderId);
    expect(events.find((e) => e.event === "price_changed")?.detail).toMatchObject({
      list_price: thb(750),
      amount: thb(900),
      percent_bp: -2000,
    });
    expect(events.find((e) => e.event === "price_change_kept")?.detail).toMatchObject({ percent_bp: -2000 });
  });
});

// Rows 16 to 21 of 14.3: a price under the list and one over it.
describe.each([220, 300])("a Click (฿250) at ฿%i a day", (each) => {
  const over = each > 250;

  it(`row 16: Extend by 2 days ฿${each * 2}`, async () => {
    const o = await click(each);
    expect(await extend(o.orderId, o.rental, o.end, 2)).toBe(thb(each * 2));
  });

  it(`row 17: one day more before pickup ฿${each}`, async () => {
    const o = await ahead(each, 3);
    const shown = await changeDays(o, 4);
    expect(shown.special ?? []).toEqual([]);
    expect(orderTotal(o.orderId)).toBe(thb(each * 4));
  });

  it(`row 18: one day less asks: list ฿500, keep ฿${each * 2}, or a new price; ${over ? "keep" : "the list"} when nothing is chosen`, async () => {
    for (const [choice, comes] of [
      [undefined, over ? each * 2 : 500],
      ["recalculate", 500],
      ["keep", each * 2],
      [{ amount: thb(560), reason: "Agreed" }, 560],
      [{ amount: thb(400), reason: "" }, 400],
    ] as [PriceChoice | undefined, number][]) {
      const o = await ahead(each, 3);
      const shown = await changeDays(o, 2, choice);
      expect(shown.special).toMatchObject([
        { rentalId: o.rental, amount: thb(each * 3), days: 3, percentBp: over ? -2000 : 1200 },
      ]);
      expect([shown.total, orderTotal(o.orderId)], JSON.stringify(choice)).toEqual([thb(comes), thb(comes)]);
    }
  });

  it("row 19: another model, a CB500X: its list price, ฿1,100 a day, now and on an added day", async () => {
    const o = await click(each);
    const big = await bikeAt(1_100);
    const { preview } = await swap(o.orderId, o.rental, big.units[0]);
    expect(preview).toMatchObject({ unusedCredit: thb(each * 2), newCharged: thb(2_200) });
    expect(linesOf(o.rental, "swap")).toMatchObject([{ amount: thb(2_200), num: null, by: null }]);
    expect(await extend(o.orderId, o.rental, o.end, 1)).toBe(thb(1_100));
  });

  it("row 19 by the other ways: Prorated ฿1,100 a day, after No charge an added day ฿250", async () => {
    for (const [option, day] of [
      ["prorated", 1_100],
      ["no_charge", 250],
    ] as const) {
      const o = await click(each);
      const big = await bikeAt(1_100);
      await swap(o.orderId, o.rental, big.units[0], option);
      expect(await extend(o.orderId, o.rental, o.end, 1), option).toBe(thb(day));
    }
  });

  it(`row 19a: another Click keeps ฿${each}: nothing is charged, an added day is ฿${each}`, async () => {
    const o = await click(each, { units: 2 });
    const before = written(o.orderId);
    const other = sqlValue(
      `select u.id from platform.units u where u.product_id = '${o.bike.id}' and not exists (select 1 from platform.unit_blocks b where b.unit_id = u.id);`,
    );
    expect((await builtSwap(o.orderId, o.rental, other)).preview.samePrice).toBe(true);
    await swap(o.orderId, o.rental, other);
    expect(written(o.orderId)).toBe(before);
    expect(await extend(o.orderId, o.rental, o.end, 1)).toBe(thb(each));
  });

  it(`row 20: 5 days paid, back after 3: ${over ? "keep first, ฿900 used and ฿600 back" : "the list first, ฿750 used and ฿350 back; kept, ฿660 used and ฿440 back"}`, async () => {
    for (const [choice, used] of [
      [undefined, over ? 900 : 750],
      ["recalculate", 750],
      ["keep", each * 3],
      [{ amount: thb(800), reason: "Agreed" }, 800],
    ] as [PriceChoice | undefined, number][]) {
      const bike = await bikeAt(250);
      const start = minutes(-3 * 24 * 60 - 5);
      const o = await book([{ product: bike.id, start, end: new Date(start.getTime() + 5 * DAY) }], {
        typed: [{ line: 0, baht: each * 5 }],
      });
      await pay(o.orderId, thb(each * 5));
      await pickUp(o.orderId);
      const back = new Date(start.getTime() + 3 * DAY);
      const early = await earlyReturnFor(await ctxOf(o.orderId), o.rentalIds[0], back, "credit", choice);
      if (!early.ok) throw new Error(JSON.stringify(early));
      expect(early.preview.credit).toBe(thb(each * 2));
      const answer = await call("return_early", {
        p_order_id: o.orderId,
        p_rental_id: o.rentalIds[0],
        p_request: early.request,
      });
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(orderTotal(o.orderId), JSON.stringify(choice)).toBe(thb(used));
    }
  });

  it(`row 21: a day late ฿${each}`, async () => {
    const o = await click(each);
    expect(await lateDay(o.orderId, o.rental, o.end)).toBe(thb(each));
  });
});

describe("a percentage deposit (14.8)", () => {
  it("a rental of ฿10,000 at 20% asks ฿2,000 with ฿9,000 typed and with ฿12,000; a day more asks ฿2,200, whatever the shop asks by then", async () => {
    try {
      for (const typed of [9_000, 12_000]) {
        await settings({ deposit_mode: "percent_of_order", deposit_percent_bp: 2000 });
        const bike = await bikeAt(1_000);
        const start = new Date(Date.now() + 5 * DAY);
        const o = await book([{ product: bike.id, start, end: new Date(start.getTime() + 10 * DAY) }], {
          typed: [{ line: 0, baht: typed }],
        });
        const asked = () =>
          Number(
            sqlValue(
              `select coalesce(sum(deposit), 0) from platform.order_charges where order_id = '${o.orderId}' and status <> 'void';`,
            ),
          );
        expect([orderTotal(o.orderId), asked()], String(typed)).toEqual([thb(typed), thb(2_000)]);
        await settings({ deposit_mode: "percent_of_order", deposit_percent_bp: 5000 });
        await changeDays({ ...o, rental: o.rentalIds[0], start }, 11);
        expect([orderTotal(o.orderId), asked()], String(typed)).toEqual([thb((typed * 11) / 10), thb(2_200)]);
      }
    } finally {
      await settings({ deposit_mode: "none" });
    }
  });
});

describe("more than one month", () => {
  it("a 45-day rental, 20% over: both charges 20% over, together exactly the price typed", async () => {
    const o = await ahead(300, 45);
    const lines = JSON.parse(
      sqlValue(
        `select json_agg(json_build_object('amount', amount, 'list', list_price, 'num', price_change_num, 'den', price_change_den, 'off', discount_total)) from platform.order_lines where order_id = '${o.orderId}';`,
      ),
    ) as { amount: number; list: number; num: number; den: number; off: number }[];
    expect(lines).toHaveLength(2);
    for (const l of lines) {
      expect(l).toMatchObject({ amount: (l.list * 6) / 5, off: -l.list / 5 });
      expect(-l.num * 5).toBe(l.den);
    }
    expect(lines.reduce((sum, l) => sum + l.amount, 0)).toBe(thb(300 * 45));
  });
});

// ---------------------------------------------------------------- the books

describe("the sales report and the drawer of a day with one price over the list and one under it", () => {
  let books: TestTenant;
  beforeAll(async () => {
    books = await salesShop("typed-books");
    const { data: profile, error } = await books.members.owner.db.rpc("save_tax_profile" as never, {
      p_tenant_id: books.id,
      p_profile: { name: name("VAT 7"), rate_bp: 700 },
    } as never);
    if (error) throw new Error(error.message);
    await settings({ deposit_mode: "none", tax_inclusive: true, default_tax_profile_id: profile }, books);
  }, 60_000);
  afterAll(async () => {
    expect(brokenInvariants(books)).toEqual([]);
    await deleteTenant(books);
  });

  it("฿900 and ฿660 in cash: sales ฿1,560, VAT ฿102.06, the drawer ฿1,560", async () => {
    const t = typedPrices(() => books);
    const bike = await t.bikeAt(250, 2);
    const paid: string[] = [];
    for (const each of [300, 220]) {
      const o = await t.book([{ product: bike.id, ...out3() }], { typed: [{ line: 0, baht: each * 3 }] });
      const answer = await t.call("record_payment", {
        p_payment: {
          order_id: o.orderId,
          amount: thb(each * 3),
          method: "cash",
          kind: "payment",
          idempotency_key: randomUUID(),
        },
      });
      expect(answer).toMatchObject({ ok: true });
      paid.push(o.orderId);
    }
    const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Bangkok" }).format(new Date());
    const before = new Date(Date.parse(today) - DAY).toISOString().slice(0, 10);
    const filters = dates(today, today, before, before);
    const drawer = async () => {
      const { data, error } = await books.members.owner.db.rpc("cash_close_preview", {
        p_tenant_id: books.id,
        p_location_id: books.locationId,
      });
      if (error) throw new Error(error.message);
      return JSON.stringify(data);
    };
    // By hand, prices with VAT in them: 900 x 7 / 107 = 58.88 (58.878...) and
    // 660 x 7 / 107 = 43.18 (43.177...), together 102.06; 1,560 - 102.06 = 1,457.94.
    expect((await summed(books, filters)).totals).toMatchObject({
      rows: 2,
      sales: 156_000,
      vat: 10_206,
      before_vat: 145_794,
      orders_paid: 2,
      deposits: 0,
    });
    const { rows } = await rowsOf(books, filters);
    expect(rows.map((r) => [r.order_id, r.amount, r.vat]).sort()).toEqual(
      [
        [paid[0], 90_000, 5_888],
        [paid[1], 66_000, 4_318],
      ].sort(),
    );
    expect(await drawer()).toContain("156000");
    // The books of the orders themselves: nothing owed, nothing too much.
    for (const id of paid)
      expect(
        sqlValue(
          `select (m ->> 'balance') || ' ' || (m ->> 'credit') from platform_private.order_money_core('${books.id}', '${id}') m;`,
        ),
      ).toBe("0 0");
  });
});

// ------------------------------------------------------- what is refused

describe("what the database refuses", () => {
  const line = (sent: { charges: unknown[] }) =>
    (sent.charges as { lines: Record<string, unknown>[] }[])[0].lines.find((l) => l.kind === "period")!;
  async function longer(change: (l: Record<string, unknown>) => void) {
    const o = await ahead(300, 3);
    const end = new Date(o.start.getTime() + 4 * DAY);
    const built = await repriceBooking(await ctxOf(o.orderId), { dates: new Map([[o.rental, { start: o.start, end }]]) });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const { repriced } = built;
    change(line(repriced));
    const before = written(o.orderId);
    const sent = call("change_rental_dates", {
      p_order_id: o.orderId,
      p_request: {
        rentals: [{ rental_id: o.rental, starts_at: o.start.toISOString(), ends_at: end.toISOString() }],
        replace: repriced.replace,
        priced_as: repriced.pricedAs,
        charges: repriced.charges,
      },
    });
    return { sent, unchanged: () => expect(written(o.orderId)).toBe(before) };
  }

  it("a kept price above the list that is a satang off, up or down", async () => {
    for (const by of [1, -1]) {
      const { sent, unchanged } = await longer((l) => {
        l.price_change_off = String(Number(l.price_change_off) + by);
      });
      await expect(sent).rejects.toThrow("invalid_charge");
      unchanged();
    }
  });

  it("something \"taken off\" below 0 on a line without a change", async () => {
    const { sent, unchanged } = await longer((l) => {
      delete l.price_change_carried;
      delete l.price_change_off;
      l.price_change_dropped = true;
    });
    await expect(sent).rejects.toThrow("invalid_charge");
    unchanged();
  });

  it("a fraction of 0, above the whole price, or adding more than ten times it", async () => {
    for (const [num, ok] of [
      ["0", false],
      ["11", false],
      ["-101", false],
      ["-100", true],
    ] as const) {
      const { sent } = await longer((l) => {
        delete l.price_change_carried;
        delete l.price_change_off;
        Object.assign(l, { price_changed: true, price_change_num: num, price_change_den: "10" });
      });
      if (ok) expect(await sent).toMatchObject({ ok: true });
      else await expect(sent).rejects.toThrow("invalid_charge");
    }
  });

  it("the table holds the same bounds against a direct write", async () => {
    const o = await ahead(300, 3);
    for (const [num, ok] of [
      [0, false],
      [11, false],
      [-101, false],
      [-100, true],
      [10, true],
    ] as const) {
      const done = sql(
        `begin; set local session_replication_role = replica; update platform.order_lines set price_change_num = ${num}, price_change_den = 10 where order_id = '${o.orderId}'; rollback;`,
      );
      if (ok) expect(done.failed, String(num)).toBeFalsy();
      else expect(done.failed, String(num)).toContain("order_lines_price_change_check");
    }
  });
});

describe("the function", () => {
  const read = (file: string) =>
    readFileSync(fileURLToPath(new URL(`../../../../supabase/migrations/${file}`, import.meta.url)), "utf8").replace(
      /\r\n/g,
      "\n",
    );
  const body = (text: string) => {
    const from = text.search(/create or replace function platform_private\.store_charges\(/);
    const at = text.indexOf("as $function$", from) + "as $function$".length;
    return text.slice(at, text.indexOf("$function$;", at));
  };
  const was = body(read("20261215000100_platform_late_charge_change.sql"));
  const now = body(read("20270101004010_platform_typed_price_higher.sql"));

  it("in force is the migration's body; the guard names the one before", () => {
    const fn = "platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean,text[])";
    expect(sqlValue(`select md5(prosrc) from pg_proc where oid = '${fn}'::regprocedure;`)).toBe(
      createHash("md5").update(now).digest("hex"),
    );
    expect(read("20270101004010_platform_typed_price_higher.sql")).toContain(
      createHash("md5").update(was).digest("hex"),
    );
  });

  it("only the three places of the plan are other lines: 5 taken out, 14 put in", () => {
    const count = (text: string) => {
      const lines = new Map<string, number>();
      for (const l of text.split("\n")) lines.set(l, (lines.get(l) ?? 0) + 1);
      return lines;
    };
    const less = (a: Map<string, number>, b: Map<string, number>) =>
      [...a].flatMap(([l, n]) => Array.from({ length: Math.max(0, n - (b.get(l) ?? 0)) }, () => l.trim()));
    const gone = less(count(was), count(now));
    expect(gone).toHaveLength(5);
    for (const l of gone) expect(l).toMatch(/price_change_num|price_change_off|v_num < 1|discount_total/);
    expect(less(count(now), count(was))).toHaveLength(14);
  });
});
