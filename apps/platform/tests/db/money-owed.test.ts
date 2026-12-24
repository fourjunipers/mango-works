/**
 * platform.money_owed(): what customers owe the shop, now and later, and
 * what the shop owes them (migration 20270101003020_platform_money_owed; the
 * plan's section 4). Order by order it is order_money_core()'s open, credit
 * and deposit_held; sales-parity.test.ts holds the two together over a long
 * mixed run too.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  deleteTenant,
  serviceClient,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { addCharge, makeOrder, setChargeStatus } from "./ledger";
import { bookWithDeposit } from "./order-reads";
import { between, vehicle } from "./order-status";
import {
  addLocation,
  asServer,
  byHand,
  moneyOwed,
  noon,
  ownerDoes,
  rentalAt,
  report,
  salesShop,
  satang,
  type MoneyOwed,
} from "./sales";

let shop: TestTenant;
let other: TestTenant;
let patong: string;
let returned: string;
let months: string;
let credit: string;
let holding: string;

const JAN = "2040-01-01T00:00:00+07:00";
const FEB = "2040-02-01T00:00:00+07:00";

const setStatus = (order: string, status: string) =>
  byHand(
    `update platform.orders set status = '${status}'${status === "new" ? ", hold_expires_at = now() + interval '1 day'" : ""} where id = '${order}';`,
  );
const plain = (o: MoneyOwed) =>
  Object.fromEntries(
    o.rows.map((r) => [
      r.order_id,
      [r.due_now, r.due_later, r.credit, r.deposits_held].map((n) => n / 100),
    ]),
  );

beforeAll(async () => {
  [shop, other] = await Promise.all([
    salesShop("money-owed"),
    salesShop("money-owed-b"),
  ]);
  patong = addLocation(shop, "Patong", "Asia/Bangkok");
  const customer = await serviceClient()
    .from("customers")
    .insert({ tenant_id: shop.id, full_name: "Owe Orn" } as never)
    .select("id");
  // A returned rental of 2,000.00 with 1,430.00 paid.
  returned = await makeOrder(shop);
  await serviceClient()
    .from("orders")
    .update({ customer_id: customer.data![0].id })
    .eq("id", returned)
    .throwOnError();
  await addCharge(shop, returned, {
    total: satang(2000),
    due_at: noon("2026-05-01"),
  });
  await asServer.pay(shop, returned, satang(1430), noon("2026-05-01"));
  // Two months that start on 1 January and 1 February, at Patong.
  months = await makeOrder(shop);
  rentalAt(shop, months, patong);
  await addCharge(shop, months, {
    kind: "period",
    total: satang(5500),
    due_at: FEB,
  });
  await addCharge(shop, months, {
    kind: "period",
    total: satang(5500),
    due_at: JAN,
  });
  // 3,000.00 paid, shortened to 2,400.00.
  credit = await makeOrder(shop);
  await addCharge(shop, credit, { total: satang(3000) });
  await asServer.pay(shop, credit, satang(3000), noon("2026-05-02"));
  await addCharge(shop, credit, { kind: "early_return", total: -satang(600) });
  // A deposit of 3,000.00.
  holding = await makeOrder(shop);
  await asServer.deposit(
    shop,
    holding,
    "deposit_in",
    satang(3000),
    noon("2026-05-03"),
  );
  // Paid in full: on no list.
  const paid = await makeOrder(shop);
  await addCharge(shop, paid, { total: satang(900) });
  await asServer.pay(shop, paid, satang(900), noon("2026-05-04"));
}, 60_000);
afterAll(() => Promise.all([deleteTenant(shop), deleteTenant(other)]));

describe("the plan's example", () => {
  it("570.00 due now, 11,000.00 due later, credit 600.00, deposits held 3,000.00; the order that owes most now comes first", async () => {
    const owed = await moneyOwed(shop);
    expect(owed.totals).toEqual({
      due_now: satang(570),
      due_later: satang(11000),
      credit: satang(600),
      deposits_held: satang(3000),
    });
    expect(owed.orders).toEqual({
      due_now: 1,
      due_later: 1,
      credit: 1,
      deposits_held: 1,
    });
    expect(plain(owed)).toEqual({
      [returned]: [570, 0, 0, 0],
      [months]: [0, 11000, 0, 0],
      [credit]: [0, 0, 600, 0],
      [holding]: [0, 0, 0, 3000],
    });
    expect(owed.rows.map((r) => r.order_id)).toEqual([
      returned,
      months,
      credit,
      holding,
    ]);
    expect(owed).toMatchObject({
      total: 4,
      page: 1,
      page_size: 50,
      currency: "THB",
      filters: { location_id: null },
    });
    expect(owed.rows[0]).toMatchObject({
      order_number: Number(
        sqlValue(
          `select number from platform.orders where id = '${returned}';`,
        ),
      ),
      customer_name: "Owe Orn",
      status: "booked",
      location_id: shop.locationId,
      next_due: null,
    });
    expect(Date.parse(owed.rows[0].due_since!)).toBe(
      Date.parse(noon("2026-05-01")),
    );
    expect(owed.rows[1]).toMatchObject({
      location_id: patong,
      location_name: "Patong",
      due_since: null,
    });
    expect(Date.parse(owed.rows[1].next_due!)).toBe(Date.parse(JAN));
  });

  it("by location: each its own, and the two add up to the whole shop", async () => {
    const [all, here, there] = await Promise.all([
      moneyOwed(shop),
      moneyOwed(shop, { location_id: shop.locationId }),
      moneyOwed(shop, { location_id: patong }),
    ]);
    expect(plain(there)).toEqual({ [months]: [0, 11000, 0, 0] });
    expect(here.totals).toMatchObject({ due_now: satang(570), due_later: 0 });
    for (const k of [
      "due_now",
      "due_later",
      "credit",
      "deposits_held",
    ] as const)
      expect(here.totals[k] + there.totals[k]).toBe(all.totals[k]);
    expect(here.total + there.total).toBe(all.total);
  });

  it("two rows at a time: every order once, and the totals are the whole shop's on every page", async () => {
    const all = await moneyOwed(shop);
    const [one, two, three] = await Promise.all(
      [1, 2, 3].map((page) => moneyOwed(shop, { page, page_size: 2 })),
    );
    expect([...one.rows, ...two.rows].map((r) => r.order_id)).toEqual(
      all.rows.map((r) => r.order_id),
    );
    expect(three.rows).toEqual([]);
    for (const page of [one, two, three]) {
      expect(page.totals).toEqual(all.totals);
      expect(page.total).toBe(4);
    }
  });
});

describe("now and later", () => {
  it("a charge due exactly now is due now; one a microsecond later is due later", () => {
    const answer = sqlValue(`
      begin;
      set local session_replication_role = replica;
      update platform.order_charges set due_at = now()
        where order_id = '${months}' and due_at = '${JAN}';
      update platform.order_charges set due_at = now() + interval '1 microsecond'
        where order_id = '${months}' and due_at = '${FEB}';
      set local session_replication_role = origin;
      select set_config('request.jwt.claims', '{"sub":"${shop.members.owner.id}","role":"authenticated"}', true);
      select 'got ' || (o -> 'totals' ->> 'due_now') || ' ' || (o -> 'totals' ->> 'due_later')
      from platform.money_owed('${shop.id}', '{"location_id":"${patong}"}') o;
      rollback;`)
      .split("\n")
      .find((line) => line.startsWith("got "));
    expect(answer).toBe(`got ${satang(5500)} ${satang(5500)}`);
  });
});

describe("which orders", () => {
  it("a draft and an unanswered request owe nothing, and their credit and deposit stay; a hold and a canceled order's fee are owed", async () => {
    const place = await salesShop("money-owed-status");
    try {
      const made: Record<string, string> = {};
      for (const status of [
        "draft",
        "requested",
        "new",
        "booked",
        "archived",
        "canceled",
      ]) {
        const order = await makeOrder(place);
        made[status] = order;
        await addCharge(place, order, { total: satang(800) });
        await addCharge(place, order, { total: satang(50), due_at: JAN });
        await asServer.deposit(
          place,
          order,
          "deposit_in",
          satang(3000),
          noon("2026-05-05"),
        );
        // By hand: the ledger would place it on the open charge.
        byHand(`
          insert into platform.payments (tenant_id, order_id, kind, method, amount, currency, source, received_at)
          values ('${place.id}', '${order}', 'payment', 'cash', 2000, 'THB', 'system', now());`);
        setStatus(order, status);
      }
      const owed = await moneyOwed(place);
      expect(plain(owed)).toEqual({
        [made.draft]: [0, 0, 20, 3000],
        [made.requested]: [0, 0, 20, 3000],
        [made.new]: [800, 50, 20, 3000],
        [made.booked]: [800, 50, 20, 3000],
        [made.archived]: [800, 50, 20, 3000],
        [made.canceled]: [800, 50, 20, 3000],
      });
      const draft = owed.rows.find((r) => r.order_id === made.draft)!;
      expect(draft).toMatchObject({
        status: "draft",
        due_since: null,
        next_due: null,
      });
    } finally {
      await deleteTenant(place);
    }
  }, 60_000);

  it("the real calls: a booked order with a deposit of 3,000.00, put back to draft, then canceled: Deposits held stays 3,000.00", async () => {
    const place = await salesShop("money-owed-draft");
    try {
      const { id } = await vehicle(place, 1);
      const { start, end } = between(300 * 24 * 60, 302 * 24 * 60);
      const { orderId } = await bookWithDeposit(
        place,
        id,
        start,
        end,
        satang(1000),
        0,
      );
      await asServer.deposit(
        place,
        orderId,
        "deposit_in",
        satang(3000),
        noon("2026-05-05"),
      );
      expect(plain(await moneyOwed(place))).toEqual({
        [orderId]: [1000, 0, 0, 3000],
      });
      await ownerDoes(place, "unreserve_order", orderId);
      expect(plain(await moneyOwed(place))).toEqual({
        [orderId]: [0, 0, 0, 3000],
      });
      await ownerDoes(place, "reserve_order", orderId);
      expect(plain(await moneyOwed(place))).toEqual({
        [orderId]: [1000, 0, 0, 3000],
      });
      await ownerDoes(place, "cancel_order", orderId);
      expect(plain(await moneyOwed(place))).toEqual({
        [orderId]: [0, 0, 0, 3000],
      });
    } finally {
      await deleteTenant(place);
    }
  }, 60_000);

  it("a voided charge is owed by nobody; what is given back, kept or reversed of a deposit is not held; a card hold is not a deposit held", async () => {
    const place = await salesShop("money-owed-kinds");
    try {
      const order = await makeOrder(place);
      await setChargeStatus(
        await addCharge(place, order, { total: satang(700) }),
        "void",
      );
      const { payment_id: source } = await asServer.deposit(
        place,
        order,
        "deposit_in",
        satang(3000),
        noon("2026-05-05"),
      );
      const from = { deposit_source_id: source };
      const out = await asServer.deposit(
        place,
        order,
        "deposit_out",
        satang(1000),
        noon("2026-05-06"),
        from,
      );
      await asServer.deposit(
        place,
        order,
        "deposit_hold",
        satang(900),
        noon("2026-05-06"),
      );
      expect(plain(await moneyOwed(place))).toEqual({
        [order]: [0, 0, 0, 2000],
      });
      await asServer.reverse(place, order, out.payment_id, noon("2026-05-07"));
      expect(plain(await moneyOwed(place))).toEqual({
        [order]: [0, 0, 0, 3000],
      });
      await addCharge(place, order, { total: satang(1200) });
      await asServer.deposit(
        place,
        order,
        "deposit_capture",
        satang(1200),
        noon("2026-05-08"),
        from,
      );
      expect(plain(await moneyOwed(place))).toEqual({
        [order]: [0, 0, 0, 1800],
      });
      await asServer.deposit(
        place,
        order,
        "deposit_out",
        satang(1800),
        noon("2026-05-09"),
        from,
      );
      expect((await moneyOwed(place)).rows).toEqual([]);
    } finally {
      await deleteTenant(place);
    }
  }, 60_000);
});

describe("a refund that was reversed", () => {
  it("is as if never made: 300.00 back on a paid charge is due again, and reversed is not; credit refunded and reversed is credit again", async () => {
    const place = await salesShop("money-owed-reversed");
    try {
      const paid = await makeOrder(place);
      await addCharge(place, paid, { total: satang(1000) });
      await asServer.pay(place, paid, satang(1000), noon("2026-05-05"));
      const over = await makeOrder(place);
      await asServer.pay(place, over, satang(600), noon("2026-05-05"));
      const core = (order: string) =>
        JSON.parse(
          sqlValue(`
            select jsonb_build_array(m -> 'open', m -> 'credit', m -> 'deposit_held')
            from platform_private.order_money_core('${place.id}', '${order}') m;`),
        ).map((n: number) => n / 100);
      const both = async (want: Record<string, number[]>) => {
        expect(plain(await moneyOwed(place))).toEqual(want);
        for (const order of [paid, over]) {
          const [due, , credit, held] = want[order] ?? [0, 0, 0, 0];
          expect(core(order)).toEqual([due, credit, held]);
        }
      };
      await both({ [over]: [0, 0, 600, 0] });
      const one = await asServer.refund(
        place,
        paid,
        satang(300),
        noon("2026-05-06"),
      );
      const two = await asServer.refund(
        place,
        over,
        satang(600),
        noon("2026-05-06"),
      );
      await both({ [paid]: [300, 0, 0, 0] });
      await asServer.reverse(place, paid, one, noon("2026-05-07"));
      await asServer.reverse(place, over, two, noon("2026-05-07"));
      await both({ [over]: [0, 0, 600, 0] });
    } finally {
      await deleteTenant(place);
    }
  }, 60_000);
});

describe("who may ask, and what is refused", () => {
  const ask = (
    who: keyof TestTenant["members"],
    filters: unknown = {},
    from = shop,
  ) => report<MoneyOwed>(from.members[who].db, "money_owed", shop, filters);

  it.each(["owner", "manager"] as const)("the %s: yes", async (role) => {
    expect((await ask(role)).data).toMatchObject({ ok: true });
  });
  it.each(["staff", "mechanic", "driver"] as const)(
    "the %s: not_allowed",
    async (role) => {
      expect((await ask(role)).data).toEqual({
        ok: false,
        reason: "not_allowed",
      });
    },
  );
  it("another shop's owner: not_allowed; another shop's location: not_found; the server: no right to call it", async () => {
    expect((await ask("owner", {}, other)).data).toEqual({
      ok: false,
      reason: "not_allowed",
    });
    expect(
      (await ask("owner", { location_id: other.locationId })).data,
    ).toEqual({ ok: false, reason: "not_found" });
    expect(
      (await report(serviceClient(), "money_owed", shop, {})).error,
    ).toMatchObject({ code: "42501" });
  });
  it.each([
    ["no filters", null],
    ["a list", []],
    ["a filter nobody knows", { from: "2026-01-01" }],
    ["a place that is no id", { location_id: "Patong" }],
    ["page 0", { page: 0 }],
    ["1,001 rows", { page_size: 1001 }],
    ["no rows", { page_size: 0 }],
    ["half a page", { page: 1.5 }],
  ])("refused: %s", async (_name, filters) => {
    expect((await ask("owner", filters)).error).toMatchObject({
      code: "22023",
      message: "invalid_request",
    });
  });
});
