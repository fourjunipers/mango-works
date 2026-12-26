/**
 * No figure in two places (the sales plan's section 5, points 1 to 5):
 * platform_private.sales_moves() works out the ledger's rules and the cash
 * close's a second time, so here it is held to the functions that had them
 * first, on one shop with every kind of row and a long mixed run.
 *
 *  1. Each order: sales = paid + credit kept - tax withheld, and deposits =
 *     deposit_held, against order_money_core().
 *  2. Each row's VAT: what order_view() shows for the payment, and what
 *     paymentVat() in @mango/core makes of its rate groups.
 *  3. Cash: cash_moves() row by row for each location; every other method:
 *     the "other takings" of cash_close_preview().
 *  4. Place and day: cash_location() for every order and
 *     cash_business_date() for every payment, on every half hour around both
 *     of New York's clock changes too. (sales-speed.test.ts does the same on
 *     70,000 rows.) The migration writes the date's expression in instead of
 *     calling cash_business_date(), so this is what holds the two together.
 *  5. Each customer: customer_order_money().
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { paymentVat } from "@mango/core/payment-vat";
import { middayZone } from "./cash-clock";
import {
  deleteTenant,
  serviceClient,
  sqlValue,
  type TestTenant,
} from "./helpers";
import {
  addCharge,
  brokenInvariants,
  defaultTaxRate,
  ledger,
  makeOrder,
  setChargeStatus,
} from "./ledger";
import { bookWithDeposit, orderView } from "./order-reads";
import { between, vehicle } from "./order-status";
import {
  addLocation,
  asServer,
  byHand,
  dated,
  type MoneyOwed,
  type Move,
  moves,
  movesCall,
  ownerDoes,
  rentalAt,
  salesShop,
  satang,
  sums,
} from "./sales";

const ORDERS = 18;
const STEPS = 26;
const service = serviceClient();

let shop: TestTenant;
/** The default place, a second in the same zone, and one in New York. */
let places: string[];
let bike: string;
let customers: string[];
const orders: string[] = [];
/** How often each act was taken: a run of refusals proves nothing. */
const took: Record<string, number> = {};
let all: Move[];

/** The same numbers every run (mulberry32): a failure can be run again. */
function numbers(seed: number) {
  let a = seed;
  return (below: number) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

/** A booked order of a real vehicle, which can go back to draft and be booked again; its own charge is void. */
async function bookedOrder(): Promise<string> {
  const { start, end } = between(300 * 24 * 60, 302 * 24 * 60);
  const { orderId, chargeId } = await bookWithDeposit(
    shop,
    bike,
    start,
    end,
    1_000,
    0,
  );
  await setChargeStatus(chargeId, "void");
  return orderId;
}

/** One order's run: ledger calls and order calls, in an order the seed picks. */
async function run(n: number): Promise<void> {
  const pick = numbers(3000 + n);
  // A third have no rental, so they belong to the default location.
  const id = n % 3 === 0 ? await makeOrder(shop) : await bookedOrder();
  orders[n] = id;
  await service
    .from("orders")
    .update({ customer_id: customers[n % customers.length] })
    .eq("id", id)
    .throwOnError();

  const charges: string[] = [];
  const paid: string[] = [];
  const gone: string[] = [];
  const held: string[] = [];
  const cards: string[] = [];
  const one = (xs: string[]) => xs[pick(xs.length)];
  /** Any minute of 90 days, so rows fall on both sides of every midnight. */
  const at = () =>
    new Date(Date.UTC(2026, 0, 1) + pick(90 * 24 * 60) * 60_000).toISOString();
  const METHODS = ["cash", "cash", "transfer", "card", "promptpay", "other"];
  const count = (act: string, ok: boolean | undefined) => {
    if (ok) took[act] = (took[act] ?? 0) + 1;
    return ok;
  };
  const send = async (
    act: string,
    fn: Parameters<typeof ledger>[1],
    request: Record<string, unknown>,
  ) => {
    const { data, error } = await ledger(service, fn, shop, {
      order_id: id,
      source: "system",
      received_at: at(),
      ...request,
    });
    if (error) throw new Error(`${act}: ${error.message}`);
    return count(act, data?.ok) ? data!.payment_id : undefined;
  };
  const keep = (xs: string[], made: string | undefined) => {
    if (made) xs.push(made);
  };
  const orderCall = async (fn: string) => {
    const { data, error } = await dated(id, at(), async () =>
      shop.members.owner.db.rpc(
        fn as never,
        { p_tenant_id: shop.id, p_order_id: id } as never,
      ),
    );
    if (error) throw new Error(`${fn}: ${error.message}`);
    count(fn, (data as unknown as { ok: boolean }).ok);
  };
  const charge = async (total: number, kind = "booking") =>
    charges.push(
      await addCharge(shop, id, {
        kind,
        total,
        groups: pick(4) === 0 ? [] : [[pick(3) === 0 ? 1000 : 700, total]],
      }),
    );

  for (let step = 0; step < STEPS; step++) {
    // Odd satang, so that rounding shows.
    const amount = 1 + pick(200_000);
    const act = step < 2 ? step : pick(18);
    if (act === 0) await charge(amount);
    else if (act <= 3)
      keep(
        paid,
        await send("payment", "record_payment", {
          amount,
          method: one(METHODS),
        }),
      );
    else if (act === 4) await charge(-amount, "difference");
    else if (act === 5 && paid.length)
      keep(
        gone,
        await send("refund", "record_refund", {
          amount: 1 + pick(40_000),
          method: one(METHODS),
          payment_id: one(paid),
        }),
      );
    else if (act === 6 && paid.length)
      keep(
        gone,
        await send("chargeback", "record_chargeback", {
          payment_id: one(paid),
        }),
      );
    else if (act <= 8 && gone.length)
      await send("reversal", "record_reversal", {
        reverses_payment_id: one(gone),
      });
    else if (act === 9)
      await setChargeStatus(one(charges), pick(3) === 0 ? "open" : "void");
    else if (act === 10)
      keep(
        held,
        await send("deposit_in", "record_deposit", {
          kind: "deposit_in",
          amount,
          method: one(METHODS),
        }),
      );
    else if (act === 11 && held.length)
      keep(
        gone,
        await send("deposit_out", "record_deposit", {
          kind: "deposit_out",
          amount: 1 + pick(30_000),
          method: one(METHODS),
          deposit_source_id: one(held),
        }),
      );
    else if (act === 12)
      keep(
        cards,
        await send("deposit_hold", "record_deposit", {
          kind: "deposit_hold",
          amount,
          method: "card",
        }),
      );
    else if (act === 13 && held.length + cards.length) {
      await charge(5_000, "addition");
      await send("deposit_capture", "record_deposit", {
        kind: "deposit_capture",
        amount: 1 + pick(5_000),
        deposit_source_id: one([...held, ...cards]),
      });
    } else if (act === 14 && cards.length)
      await send("deposit_release", "record_deposit", {
        kind: "deposit_release",
        amount: 1 + pick(9_000),
        deposit_source_id: one(cards),
      });
    else if (act === 15) await orderCall("write_off_credit");
    else if (act === 16)
      await orderCall(pick(2) ? "cancel_order" : "restore_order");
    else await orderCall(pick(2) ? "unreserve_order" : "reserve_order");
  }
}

/** A row no function writes yet: tax the customer kept back. */
const withheld = (order: string, amount: number, at: string) =>
  byHand(`
    insert into platform.payments (tenant_id, order_id, kind, amount, currency, source, received_at)
    values ('${shop.id}', '${order}', 'withholding', ${amount}, 'THB', 'system', '${at}');`);

/** Written off, cancelled, restored, booked, back to draft, booked, written off again. */
let long: string;
async function longRun(): Promise<void> {
  long = await bookedOrder();
  orders.push(long);
  await service
    .from("orders")
    .update({ customer_id: customers[0] })
    .eq("id", long)
    .throwOnError();
  const day = (n: number) =>
    `2026-02-${String(n).padStart(2, "0")}T12:00:00+07:00`;
  const does = (fn: Parameters<typeof ownerDoes>[1], n: number) =>
    dated(long, day(n), () => ownerDoes(shop, fn, long));
  await addCharge(shop, long, {
    total: satang(1000),
    groups: [[700, satang(1000)]],
  });
  await asServer.pay(shop, long, satang(1000), day(1));
  // ฿300 off: the shop owes it, and keeps it.
  await addCharge(shop, long, {
    kind: "difference",
    total: -satang(300),
    groups: [[700, -satang(300)]],
  });
  await does("write_off_credit", 2);
  await does("cancel_order", 3);
  await does("restore_order", 4);
  await does("reserve_order", 5);
  await does("unreserve_order", 6);
  await does("reserve_order", 7);
  // ฿100 more off, and the shop keeps that too.
  await addCharge(shop, long, {
    kind: "difference",
    total: -satang(100),
    groups: [[700, -satang(100)]],
  });
  await does("write_off_credit", 8);
}

/** Cash paid out and collected: in cash_moves(), and never in sales. */
async function drawer(): Promise<void> {
  for (const [fn, name, more] of [
    [
      "record_cash_expense",
      "p_expense",
      { category: "fuel", description: "Petrol" },
    ],
    ["record_cash_collection", "p_collection", {}],
  ] as const) {
    const { error } = await shop.members.owner.db.rpc(
      fn as never,
      {
        p_tenant_id: shop.id,
        [name]: {
          location_id: places[0],
          amount: 12_300,
          idempotency_key: crypto.randomUUID(),
          ...more,
        },
      } as never,
    );
    if (error) throw new Error(`${fn}: ${error.message}`);
  }
}

beforeAll(async () => {
  shop = await salesShop("sales-parity");
  await defaultTaxRate(shop, 700);
  places = [
    shop.locationId,
    addLocation(shop, "Second", "Asia/Bangkok"),
    addLocation(shop, "New York", "America/New_York"),
  ];
  bike = (await vehicle(shop, ORDERS + 1)).id;
  const made = await service
    .from("customers")
    .insert(
      ["Parity Pim", "Parity Pong", "Parity Ploy"].map((full_name) => ({
        tenant_id: shop.id,
        full_name,
      })) as never,
    )
    .select("id");
  if (made.error) throw new Error(made.error.message);
  customers = made.data.map((c) => c.id);
  // All of them to their end, then the first fault: a shop removed while a
  // run still writes to it would wait for that run, and the run for it.
  const runs = await Promise.allSettled(
    Array.from({ length: ORDERS }, (_, n) => run(n)),
  );
  for (const r of runs) if (r.status === "rejected") throw r.reason;
  await longRun();
  // Moved to their places after the run: a booking looks at its own place's stock.
  byHand(
    orders
      .map(
        (order, n) =>
          `update platform.rentals set location_id = '${places[n % 3]}' where order_id = '${order}';`,
      )
      .join("\n"),
  );
  for (const [n, order] of orders.slice(0, 4).entries())
    withheld(order, 3_001 + n, "2026-02-10T05:00:00Z");
  all = moves(shop);
}, 300_000);

afterAll(async () => {
  await deleteTenant(shop);
}, 120_000);

const json = <T>(query: string) => JSON.parse(sqlValue(query)) as T;

describe("the run itself", () => {
  it("took every act it has, more than once, and left every line of sales_moves() and no broken ledger", () => {
    for (const act of [
      "payment",
      "refund",
      "chargeback",
      "reversal",
      "deposit_in",
      "deposit_out",
      "deposit_hold",
      "deposit_capture",
      "deposit_release",
      "write_off_credit",
      "cancel_order",
      "restore_order",
      "unreserve_order",
      "reserve_order",
    ])
      expect(took[act] ?? 0, act).toBeGreaterThan(1);
    expect([...new Set(all.map((m) => m.line))].sort()).toEqual([
      "chargeback",
      "chargeback_returned",
      "credit_written_off",
      "deposit_given_back",
      "deposit_kept",
      "deposit_returned",
      "deposit_taken",
      "kept_from_deposit",
      "kept_from_hold",
      "payment",
      "refund",
      "refund_returned",
      "tax_withheld",
      "write_off_reversed",
    ]);
    expect(new Set(all.map((m) => m.location_id)).size).toBe(3);
    // The tax rows are written by hand, so on no charge: not looked at here.
    expect(
      brokenInvariants(shop).filter(
        (line) => !line.startsWith("credit beside"),
      ),
    ).toEqual([]);
  });
});

describe("1. each order, against order_money_core()", () => {
  it("sales = paid + credit kept - tax withheld, and deposits = deposit_held, for every order of the run", () => {
    const core = json<Record<string, { paid: number; deposit_held: number }>>(`
      select jsonb_object_agg(o.id, platform_private.order_money_core(o.tenant_id, o.id))
      from platform.orders o where o.tenant_id = '${shop.id}';`);
    expect(Object.keys(core)).toHaveLength(ORDERS + 1);
    const mine = (order: string) =>
      sums(all.filter((m) => m.order_id === order));
    expect(
      Object.fromEntries(
        orders.map((o) => {
          const s = mine(o);
          return [
            o,
            {
              paid: s.sales - s.credit_kept + s.tax_withheld,
              deposit_held: s.deposits,
            },
          ];
        }),
      ),
    ).toEqual(
      Object.fromEntries(
        orders.map((o) => [
          o,
          { paid: core[o].paid, deposit_held: core[o].deposit_held },
        ]),
      ),
    );
  });

  it("written off, cancelled, restored, booked, back to draft, booked, written off again: Sales 1,000.00, Credit kept 400.00", () => {
    const s = sums(all.filter((m) => m.order_id === long));
    expect(s).toEqual({
      sales: satang(1000),
      deposits: 0,
      credit_kept: satang(400),
      tax_withheld: 0,
      vat: 6542,
    });
  });
});

describe("1b. what is owed on each order, against order_money_core()", () => {
  type Row = [due: number, credit: number, held: number];
  /** Both answers for every order, with its drafts left as they are or booked. */
  const both = (drafts: "draft" | "booked") => {
    const line = sqlValue(`
      begin;
      set local session_replication_role = replica;
      update platform.orders set status = '${drafts}'
        where tenant_id = '${shop.id}' and status = 'draft';
      set local session_replication_role = origin;
      select set_config('request.jwt.claims', '{"sub":"${shop.members.owner.id}","role":"authenticated"}', true);
      select 'got ' || (jsonb_build_object(
        'owed', platform.money_owed('${shop.id}', '{"page_size":1000}'),
        'core', (
          select jsonb_object_agg(o.id, jsonb_build_array(
            case when o.status = 'draft' then 0 else (m.money ->> 'open')::bigint end,
            m.money -> 'credit', m.money -> 'deposit_held'))
          from platform.orders o
          cross join lateral (
            select platform_private.order_money_core(o.tenant_id, o.id) as money) m
          where o.tenant_id = '${shop.id}')))::text;
      rollback;`)
      .split("\n")
      .find((l) => l.startsWith("got "))!;
    const { owed, core } = JSON.parse(line.slice(4)) as {
      owed: MoneyOwed;
      core: Record<string, Row>;
    };
    expect(owed.ok).toBe(true);
    expect(Object.keys(core)).toHaveLength(ORDERS + 1);
    const theirs = Object.fromEntries(
      Object.entries(core).filter(([, row]) => row.some((n) => n !== 0)),
    );
    const mine = Object.fromEntries(
      owed.rows.map((r) => [
        r.order_id,
        [r.due_now + r.due_later, r.credit, r.deposits_held],
      ]),
    );
    return { mine, theirs, rows: Object.values(theirs) };
  };

  it("money_owed() is open (never a draft's), credit and deposit_held, for every order of the run", () => {
    const { mine, theirs, rows } = both("draft");
    expect(mine).toEqual(theirs);
    for (const at of [1, 2])
      expect(rows.filter((r) => r[at] > 0).length).toBeGreaterThan(5);
  });

  it("and with the run's drafts booked, what is open on them is owed", () => {
    const { mine, theirs, rows } = both("booked");
    expect(mine).toEqual(theirs);
    expect(rows.filter((r) => r[0] > 0).length).toBeGreaterThan(1);
  });
});

describe("2. the VAT of each row", () => {
  it("is the VAT order_view() shows for that payment, with the sign of its sales; and each order's rows add up to the same", async () => {
    const wrong: string[] = [];
    let seen = 0;
    for (const order of orders) {
      const view = (await orderView(
        shop.members.owner.db,
        shop,
        order,
      )) as unknown as {
        payments: { id: string; vat: number | null }[];
      };
      const shown = new Map(view.payments.map((p) => [p.id, p.vat ?? 0]));
      let expected = 0;
      const mine = all.filter((m) => m.order_id === order && m.sales !== 0);
      for (const m of mine) {
        seen++;
        if (!shown.has(m.payment_id))
          wrong.push(`${m.payment_id} is not shown`);
        const vat = Math.sign(m.sales) * (shown.get(m.payment_id) ?? 0);
        expected += vat;
        if (m.vat !== vat)
          wrong.push(`${m.line} ${m.payment_id}: ${m.vat}, shown ${vat}`);
      }
      expect(sums(mine).vat).toBe(expected);
    }
    expect(wrong).toEqual([]);
    expect(seen).toBeGreaterThan(100);
    expect(all.some((m) => m.vat < 0)).toBe(true);
  }, 60_000);

  it("is what paymentVat() of @mango/core makes of the row's rate groups; and 0 on a row that is no sale", () => {
    type Stored = {
      id: string;
      amount: number;
      groups: { rate_bp: number | null; gross: string }[];
    };
    const stored = new Map(
      json<Stored[]>(`
        select jsonb_agg(jsonb_build_object('id', p.id, 'amount', p.amount,
          'groups', coalesce(p.rate_groups, '[]')))
        from platform.payments p where p.tenant_id = '${shop.id}';`).map(
        (p) => [p.id, p],
      ),
    );
    const wrong: string[] = [];
    for (const m of all) {
      const row = stored.get(m.payment_id)!;
      const vat =
        m.sales === 0
          ? 0
          : Number(
              paymentVat({
                amount: BigInt(row.amount),
                allocations: [
                  {
                    rateGroups: row.groups.map((g) => ({
                      rateBp: g.rate_bp,
                      gross: BigInt(g.gross),
                    })),
                  },
                ],
              }).reduce((sum, g) => sum + g.vat, BigInt(0)),
            ) * Math.sign(m.sales);
      if (m.vat !== vat)
        wrong.push(`${m.line} ${m.payment_id}: ${m.vat}, core ${vat}`);
    }
    expect(wrong).toEqual([]);
    // A write-off that names a payment stores VAT: it is never taken off.
    expect(
      all.some(
        (m) =>
          m.line === "credit_written_off" &&
          stored.get(m.payment_id)!.groups.length > 0,
      ),
    ).toBe(true);
  });
});

describe("3. the cash close", () => {
  it("cash: the same rows, on the same day and place, with the same amount as cash_moves(), at each location", async () => {
    await drawer();
    const bucket: Record<string, string> = {
      payment: "cash_in",
      refund: "cash_refunds",
      deposit_taken: "deposit_cash_in",
      deposit_given_back: "deposit_cash_out",
      payment_undone: "cash_refunds",
      deposit_undone: "deposit_cash_out",
    };
    for (const place of places) {
      const theirs = json<string[]>(`
        select coalesce(jsonb_agg(m.id || ' ' || m.business_date || ' ' || m.bucket || ' ' || m.amount order by m.id), '[]')
        from platform_private.cash_moves('${shop.id}', '${place}', false, null) m
        where m.source = 'payment';`);
      const mine = moves(shop, undefined, undefined, place)
        .filter((m) => m.method === "cash")
        .map(
          (m) =>
            `${m.payment_id} ${m.day} ${bucket[m.line] ?? m.line} ${m.sales + m.deposits}`,
        )
        .sort();
      expect(mine).toEqual([...theirs].sort());
      expect(mine.length).toBeGreaterThan(5);
    }
    // The other two sources are in the drawer and in no sale.
    expect(
      json<string[]>(`
        select jsonb_agg(distinct m.source order by m.source)
        from platform_private.cash_moves('${shop.id}', '${places[0]}', false, null) m;`),
    ).toEqual(["collection", "expense", "payment"]);
  });

  it("every other method: the preview's other takings today, at each location", async () => {
    // Its own shop, in a zone where it is about midday now.
    const today = await salesShop("sales-parity-today");
    try {
      const zone = middayZone();
      byHand(
        `update platform.locations set timezone = '${zone}' where tenant_id = '${today.id}';`,
      );
      const second = addLocation(today, "Second", zone);
      const here = await makeOrder(today);
      const there = await makeOrder(today);
      rentalAt(today, there, second);
      const moment = Date.now();
      const now = new Date(moment).toISOString();
      const yesterday = new Date(moment - 24 * 3600_000).toISOString();
      for (const [n, order] of [here, there].entries()) {
        await addCharge(today, order, { total: satang(5000) });
        for (const [k, method] of [
          "transfer",
          "card",
          "promptpay",
          "other",
        ].entries()) {
          const id = await asServer.pay(
            today,
            order,
            10_007 * (n + 1) + k,
            now,
            { method },
          );
          await asServer.refund(today, order, 303 + n, now, {
            method,
            payment_id: id,
          });
          await asServer.pay(today, order, 55, yesterday, { method });
        }
        // Cash and a deposit are not other takings; a kept deposit is.
        await asServer.pay(today, order, 999, now);
        const { payment_id: source } = await asServer.deposit(
          today,
          order,
          "deposit_in",
          9_000,
          now,
          { method: "card" },
        );
        await asServer.deposit(
          today,
          order,
          "deposit_capture",
          4_321 + n,
          now,
          { deposit_source_id: source },
        );
        const back = await asServer.pay(today, order, 777, now, {
          method: "card",
        });
        await asServer.chargeback(today, order, back, now);
      }
      for (const place of [today.locationId, second]) {
        const { data, error } = await today.members.owner.db.rpc(
          "cash_close_preview" as never,
          { p_tenant_id: today.id, p_location_id: place } as never,
        );
        if (error) throw new Error(error.message);
        const preview = data as unknown as {
          today: string;
          other_takings: {
            method: string;
            received: number;
            refunded: number;
            undone: number;
          }[];
        };
        const mine = new Map<
          string,
          {
            method: string;
            received: number;
            refunded: number;
            undone: number;
          }
        >();
        for (const m of moves(today, preview.today, preview.today, place)) {
          if (m.sales === 0 || m.method === null || m.method === "cash")
            continue;
          const at = mine.get(m.method) ?? {
            method: m.method,
            received: 0,
            refunded: 0,
            undone: 0,
          };
          if (m.sales > 0) at.received += m.sales;
          else if (m.line === "payment_undone") at.undone -= m.sales;
          else at.refunded -= m.sales;
          mine.set(m.method, at);
        }
        expect(preview.other_takings).toHaveLength(5);
        expect(
          [...mine.values()].sort((a, b) => (a.method < b.method ? -1 : 1)),
        ).toEqual(preview.other_takings);
      }
    } finally {
      await deleteTenant(today);
    }
  }, 60_000);
});

describe("4. the place and the day", () => {
  /** Rows whose place or day is not the cash close's own; and how many were read. */
  const differing = (tenant: TestTenant) =>
    sqlValue(`
      select count(*) || ' ' || count(*) filter (where
        m.location_id is distinct from platform_private.cash_location('${tenant.id}', m.order_id)
        or m.day is distinct from platform_private.cash_business_date(m.at, l.timezone))
      from ${movesCall(tenant.id)} m
      left join platform.locations l
        on l.id = platform_private.cash_location('${tenant.id}', m.order_id);`);

  it("are cash_location()'s and cash_business_date()'s, for every row of the run", () => {
    expect(differing(shop)).toBe(`${all.length} 0`);
  });

  it("on every half hour of the three days around each of New York's clock changes of 2026", async () => {
    const york = await salesShop("sales-parity-york");
    try {
      byHand(
        `update platform.locations set timezone = 'America/New_York' where tenant_id = '${york.id}';`,
      );
      const order = await makeOrder(york);
      byHand(`
        insert into platform.payments (tenant_id, order_id, kind, method, amount, currency, source, received_at)
        select '${york.id}', '${order}', 'payment', 'cash', 100, 'THB', 'system', t
        from (values ('2026-03-07 00:00'::timestamp), ('2026-10-31 00:00')) d(first),
          generate_series(d.first at time zone 'America/New_York',
            (d.first + interval '3 days') at time zone 'America/New_York' - interval '1 second',
            interval '30 minutes') t;`);
      // 71 hours in March and 73 in November, two rows an hour.
      expect(differing(york)).toBe("288 0");
      const perDay: Record<string, number> = {};
      for (const m of moves(york)) perDay[m.day] = (perDay[m.day] ?? 0) + 1;
      expect(perDay).toEqual({
        "2026-03-07": 48,
        "2026-03-08": 46,
        "2026-03-09": 48,
        "2026-10-31": 48,
        "2026-11-01": 50,
        "2026-11-02": 48,
      });
    } finally {
      await deleteTenant(york);
    }
  });
});

describe("5. each customer, against customer_order_money()", () => {
  it("the customer's orders added up: paid and deposits held", () => {
    for (const customer of customers) {
      const theirs = json<
        { order_id: string; paid: number; deposit_held: number }[]
      >(`
        select jsonb_agg(jsonb_build_object('order_id', m.order_id, 'paid', m.paid, 'deposit_held', m.deposit_held))
        from platform_private.customer_order_money('${shop.id}', '${customer}') m;`);
      expect(theirs.length).toBeGreaterThanOrEqual(ORDERS / 3);
      const own = new Set(theirs.map((o) => o.order_id));
      const s = sums(all.filter((m) => own.has(m.order_id)));
      expect({
        paid: s.sales - s.credit_kept + s.tax_withheld,
        deposit_held: s.deposits,
      }).toEqual({
        paid: theirs.reduce((sum, o) => sum + o.paid, 0),
        deposit_held: theirs.reduce((sum, o) => sum + o.deposit_held, 0),
      });
    }
  });
});
