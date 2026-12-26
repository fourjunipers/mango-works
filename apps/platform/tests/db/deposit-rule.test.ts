/**
 * The deposit rule (one-order-page plan, section 13; migration
 * 20270101003740_platform_deposit_rule): what was taken or held once is
 * never due again; the deposit of an added or a dearer bike is.
 *
 *   To pay for the deposit = Asked, less the larger of Covered and In hand.
 *
 * The table of 13.4 is data here: every row is one test, and each checks all
 * four numbers (asked, covered, in hand, to pay) as order_deposits() gives
 * them, that order_money()'s deposit_due and order_view()'s agree, and that
 * the orders list and Money owed count no deposit (red-first 3).
 *
 * Amounts are baht in the table and satang in the database. The Honda
 * Click's deposit is ฿2,000, the CB500X's ฿5,000.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTenant,
  deleteTenant,
  sql,
  type TestTenant,
} from "./helpers";
import { asStaff, brokenInvariants, money, taken } from "./ledger";
import {
  addToOrder,
  cancelRental,
  changeDates,
  restoreOrder,
} from "./order-edits";
import {
  answer,
  between,
  cancel,
  customer,
  pickUp,
  returnRental,
  setStaff,
  vehicle,
} from "./order-status";
import {
  orderDeposits,
  orderHistory,
  orderList,
  orderView,
  serverDeposit,
} from "./order-reads";
import { swapUnit } from "./rental-changes";
import { depositAfter, depositStateOf, type DepositRead } from "@/lib/deposit-rule";

const B = 100;
const CLICK = 2000;
const CB = 5000;
/** Each bike's rental, in baht: more than any deposit part kept in a test. */
const RENT = 6000;

let shop: TestTenant;
let other: TestTenant;
beforeAll(async () => {
  [shop, other] = await Promise.all([
    createTenant("deposit-rule", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    }),
    createTenant("deposit-rule-b", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    }),
  ]);
}, 120_000);
beforeAll(() => shopAsks("per_product"));
afterAll(async () => {
  if (shop) expect(brokenInvariants(shop)).toEqual([]);
  await deleteTenant(shop);
  await deleteTenant(other);
});

/** The shop's deposit setting: a bike change's own number is read from it. */
function shopAsks(mode: "per_product" | "fixed_per_order" | "percent_of_order") {
  const done = sql(`
    insert into platform.pricing_settings (tenant_id, currency, deposit_mode, deposit_amount, deposit_percent_bp)
    values ('${shop.id}', 'THB', '${mode}', ${mode === "fixed_per_order" ? 3000 * B : "null"}, ${mode === "percent_of_order" ? 2000 : "null"})
    on conflict (tenant_id) do update set deposit_mode = excluded.deposit_mode,
      deposit_amount = excluded.deposit_amount, deposit_percent_bp = excluded.deposit_percent_bp;`);
  if (done.failed) throw new Error(done.failed);
}

const manager = () => shop.members.manager.db;
const staff = () => shop.members.staff.db;

// ------------------------------------------------------------------ the order

type Bike = { product: string; unit: string; deposit: number };
type Order = {
  id: string;
  /** In the order's own order: a rental and the unit it has now. */
  rentals: { id: string; unit: string; product: string }[];
  start: Date;
  end: Date;
  /** Deposit entries by a name the steps give them. */
  entries: Record<string, string>;
  /** Spare units, by product. */
  spare: Record<string, string[]>;
};

/** Two products, with `n` units each: the Click and the CB500X. */
async function fleet(n = 4) {
  const [click, cb] = await Promise.all([vehicle(shop, n), vehicle(shop, n)]);
  const done = sql(`
    insert into platform.product_pricing (tenant_id, product_id, product_type, currency, deposit)
    values ('${shop.id}', '${click.id}', 'vehicle', 'THB', ${CLICK * B}), ('${shop.id}', '${cb.id}', 'vehicle', 'THB', ${CB * B})
    on conflict (product_id) do update set deposit = excluded.deposit;`);
  if (done.failed) throw new Error(done.failed);
  return { click, cb };
}
type Fleet = Awaited<ReturnType<typeof fleet>>;

const periodLine = (
  rental: number,
  bike: Bike,
  o: { start: Date; end: Date },
  perBike: boolean,
) => ({
  rental,
  kind: "period",
  product_id: bike.product,
  product_type: "vehicle",
  period_start: o.start.toISOString(),
  period_end: o.end.toISOString(),
  amount: RENT * B,
  ...(perBike ? { deposit: bike.deposit * B } : {}),
});

/**
 * A reserved counter order of these bikes, each with its own deposit on its
 * line ("Per vehicle"). `orderDeposit`: the other two settings, one amount on
 * the charge and none on a line.
 */
async function book(
  f: Fleet,
  bikes: Bike[],
  orderDeposit: number | null = null,
): Promise<Order> {
  const { start, end } = between(-10, 60 * 72);
  const who = await customer(shop);
  const total = RENT * B * bikes.length;
  const perBike = orderDeposit === null;
  const { data, error } = await staff().rpc("create_order", {
    p_tenant_id: shop.id,
    p_order: {
      channel: "walk_in",
      mode: "staff",
      action: "reserve",
      customer_id: who,
      lines: bikes.map((b) => ({
        product_id: b.product,
        location_id: shop.locationId,
        starts_at: start.toISOString(),
        ends_at: end.toISOString(),
        quantity: 1,
        unit_ids: [b.unit],
      })),
      charges: [
        {
          kind: "booking",
          priced_at: new Date().toISOString(),
          total,
          tax_total: 0,
          deposit: perBike
            ? bikes.reduce((s, b) => s + b.deposit * B, 0)
            : orderDeposit * B,
          rate_groups: [],
          snapshot: { non_taxable: total },
          lines: bikes.map((b, i) => periodLine(i, b, { start, end }, perBike)),
        },
      ],
    } as never,
  });
  if (error) throw new Error(error.message);
  const made = data as unknown as {
    ok: boolean;
    order_id: string;
    lines: { rental_id: string }[];
  };
  if (!made.ok) throw new Error(JSON.stringify(made));
  const used = new Set(bikes.map((b) => b.unit));
  return {
    id: made.order_id,
    rentals: made.lines.map((l, i) => ({
      id: l.rental_id,
      unit: bikes[i].unit,
      product: bikes[i].product,
    })),
    start,
    end,
    entries: {},
    spare: {
      [f.click.id]: f.click.units.filter((u) => !used.has(u)),
      [f.cb.id]: f.cb.units.filter((u) => !used.has(u)),
    },
  };
}

const click = (f: Fleet, n = 0): Bike => ({
  product: f.click.id,
  unit: f.click.units[n],
  deposit: CLICK,
});
const cb = (f: Fleet, n = 0): Bike => ({
  product: f.cb.id,
  unit: f.cb.units[n],
  deposit: CB,
});

const ok = async (
  called: Promise<{
    data: Record<string, unknown> | null;
    error: { message: string } | null;
  }>,
) => {
  const a = await answer(called as never);
  expect(a.ok, JSON.stringify(a)).toBe(true);
  return a;
};

// ------------------------------------------------------------------ the steps

const staffDeposit = async (
  o: Order,
  request: Record<string, unknown>,
): Promise<string> =>
  taken(
    await asStaff(staff(), "record_deposit", shop, {
      order_id: o.id,
      ...request,
    }),
  ).payment_id;

const cash = async (o: Order, baht: number, name = "cash") => {
  o.entries[name] = await staffDeposit(o, {
    kind: "deposit_in",
    amount: baht * B,
    method: "cash",
  });
};
const hold = async (o: Order, baht: number, name = "hold") => {
  o.entries[name] = await serverDeposit(shop, o.id, "deposit_hold", baht * B);
};
/** The hold runs out: the system's release. */
const runsOut = (o: Order, baht: number, name = "hold") =>
  serverDeposit(shop, o.id, "deposit_release", baht * B, {
    deposit_source_id: o.entries[name],
    source: "system",
  });
/** The bank lets it go. */
const bankReleases = (o: Order, baht: number, name = "hold") =>
  serverDeposit(shop, o.id, "deposit_release", baht * B, {
    deposit_source_id: o.entries[name],
  });
/**
 * Staff let the hold go: at the card provider, whose release the server
 * reports. platform.record_deposit() takes no release from a member (holds
 * and releases are the server's, 20261130000100).
 */
const staffLetGo = bankReleases;
const giveBack = (o: Order, baht: number, name = "cash") =>
  staffDeposit(o, {
    kind: "deposit_out",
    amount: baht * B,
    method: "cash",
    deposit_source_id: o.entries[name],
  });
const keep = (o: Order, baht: number, name = "cash") =>
  staffDeposit(o, {
    kind: "deposit_capture",
    amount: baht * B,
    deposit_source_id: o.entries[name],
  });
/**
 * "Undone": the ledger has no reversal of a deposit taken (record_reversal()
 * takes a refund, a chargeback and a deposit given back only), so a deposit
 * entered on the wrong order is undone the one way staff have: all of it is
 * given back.
 */
const undo = (o: Order, baht: number, name = "cash") => giveBack(o, baht, name);

const goesOut = (o: Order) => ok(pickUp(staff(), shop, o.id));
const comesBack = (o: Order, rental: number) =>
  ok(returnRental(staff(), shop, o.id, o.rentals[rental].id));

const readDeposits = async (o: Order) =>
  (await orderDeposits(staff(), shop, o.id)) as unknown as DepositRead;
/** What a window says before a change is what the page says after it. */
const saysTheSame = async (o: Order, said: { asked: number; toPay: number }) => {
  const now = await readDeposits(o);
  expect({ asked: now.required_total, toPay: now.due }, "the window's sentence").toEqual({
    asked: said.asked,
    toPay: said.toPay,
  });
};

/** A bike change with no price change, sending the deposit's difference. */
async function changeBike(
  o: Order,
  rental: number,
  toProduct: string,
  moreBaht: number | undefined,
) {
  const r = o.rentals[rental];
  const unit = o.spare[toProduct].shift()!;
  const state = depositStateOf(await readDeposits(o))!;
  const said = depositAfter(state, {
    asks: { ...state.asks, [r.id]: (state.asks[r.id] ?? 0) + (moreBaht ?? 0) * B },
  });
  await ok(
    swapUnit(staff(), shop, o.id, r.id, {
      unit_id: unit,
      was_unit_id: r.unit,
      same_price: true,
      ...(moreBaht === undefined ? {} : { deposit_more: moreBaht * B }),
    }),
  );
  r.unit = unit;
  r.product = toProduct;
  await saysTheSame(o, said);
}

/** A bike added. `chargeDeposit`: a deposit on the charge and on no line. */
async function addBike(
  o: Order,
  product: string,
  deposit: number,
  chargeDeposit: number | null = null,
) {
  const unit = o.spare[product].shift()!;
  const bike = { product, unit, deposit };
  const perBike = chargeDeposit === null;
  const said = depositAfter(
    depositStateOf(await readDeposits(o))!,
    perBike ? { added: deposit * B } : { orderOwnMore: chargeDeposit * B },
  );
  const added = await ok(
    addToOrder(staff(), shop, o.id, {
      lines: [
        {
          product_id: product,
          location_id: shop.locationId,
          starts_at: o.start.toISOString(),
          ends_at: o.end.toISOString(),
          quantity: 1,
          unit_ids: [unit],
        },
      ],
      charges: [
        {
          kind: "addition",
          priced_at: new Date().toISOString(),
          total: RENT * B,
          tax_total: 0,
          deposit: (perBike ? deposit : chargeDeposit) * B,
          rate_groups: [],
          snapshot: { non_taxable: RENT * B },
          lines: [periodLine(o.rentals.length, bike, o, perBike)],
        },
      ],
    }),
  );
  const lines = added.lines as { rental_id: string }[];
  o.rentals.push({ id: lines.at(-1)!.rental_id, unit, product });
  await saysTheSame(o, said);
}

const removeBike = (o: Order, rental: number) =>
  ok(
    cancelRental(staff(), shop, o.id, o.rentals[rental].id, {
      priced_as: "booked",
    }),
  );

type Pencil = {
  mode: "bikes" | "own" | "none";
  amounts?: { rental_id: string; amount: number }[];
  key?: string;
};
const pencilCall = (
  client: TestTenant["members"]["staff"]["db"],
  tenant: TestTenant,
  orderId: string,
  request: Record<string, unknown>,
) =>
  client.rpc(
    "set_order_deposit" as never,
    {
      p_tenant_id: tenant.id,
      p_order_id: orderId,
      p_request: request,
    } as never,
  ) as unknown as Promise<{
    data: Record<string, unknown> | null;
    error: { message: string; code?: string } | null;
  }>;
const pencil = (o: Order, request: Pencil) =>
  ok(pencilCall(manager(), shop, o.id, { key: randomUUID(), ...request }));
const own = (o: Order, baht: number[]): Pencil => ({
  mode: "own",
  amounts: baht.map((amount, i) => ({
    rental_id: o.rentals[i].id,
    amount: amount * B,
  })),
});

// ------------------------------------------------------------------ the four numbers

type Row = [asked: number, covered: number, inHand: number, toPay: number];
type Deposits = {
  ok: boolean;
  required_total: number;
  covered: number;
  held: number;
  holds_open: number;
  due: number;
  mode: string;
};

async function numbers(o: Order): Promise<Row> {
  const d = (await orderDeposits(staff(), shop, o.id)) as unknown as Deposits;
  expect(d.ok, JSON.stringify(d)).toBe(true);
  const m = (await money(shop, o.id)) as unknown as {
    deposit_due: number;
    deposit_required: number;
    open: number;
    balance: number;
  };
  // The windows work covered out by the page's own rule, on the same parts.
  const state = depositStateOf(d as unknown as DepositRead)!;
  expect(depositAfter(state, {}), "the windows' rule").toMatchObject({
    asked: d.required_total,
    // Under "No deposit" a window says only that.
    taken: d.mode === "none" ? 0 : Math.max(d.covered, d.held + d.holds_open),
    toPay: d.due,
  });
  // One number, three readers.
  expect(m.deposit_due, "order_money().deposit_due").toBe(d.due);
  expect(m.deposit_required).toBe(d.required_total);
  const view = (await orderView(staff(), shop, o.id)) as unknown as {
    deposits: Deposits;
    money: { deposit_due: number };
  };
  expect(view.deposits.due, "order_view().deposits.due").toBe(d.due);
  expect(view.money.deposit_due).toBe(d.due);

  // Red-first 3: the orders list and Money owed count no deposit.
  const list = await orderList(staff(), shop, { page_size: 100 });
  const row = list.rows.find((r) => r.id === o.id);
  if (row) expect(row.balance, "the orders list").toBe(m.balance);
  const owed = (await shop.members.owner.db.rpc(
    "money_owed" as never,
    { p_tenant_id: shop.id, p_filters: {} } as never,
  )) as unknown as {
    data: {
      ok: boolean;
      rows: { order_id: string; due_now: number; due_later: number }[];
    };
  };
  expect(owed.data.ok, JSON.stringify(owed.data)).toBe(true);
  // An order that Money owed lists (a draft is not on it) is there with
  // what is open on its charges, never with a deposit.
  const mine = owed.data.rows.find((r) => r.order_id === o.id);
  // (A draft's charges are not owed yet: it is there with 0, or not at all.)
  expect([0, m.open], "Money owed").toContain(
    (mine?.due_now ?? 0) + (mine?.due_later ?? 0),
  );

  return [d.required_total, d.covered, d.held + d.holds_open, d.due].map(
    (n) => n / B,
  ) as Row;
}

// ------------------------------------------------------------------ 13.4

type Step = {
  /** The table's words. */
  row: string;
  do: (c: { o: Order; f: Fleet }) => Promise<unknown>;
  /** Null: a step the table does not list, done on the way. */
  want: Row | null;
};
type Case = { name: string; steps: Step[] };

/** Books first: the step that starts every case. */
const reserved =
  (pick: (f: Fleet) => Bike[], orderDeposit: number | null = null) =>
  async (c: { o: Order; f: Fleet }) => {
    c.o = await book(c.f, pick(c.f), orderDeposit);
  };

const CASES: Case[] = [
  {
    name: "1",
    steps: [
      { row: "Click reserved", do: reserved((f) => [click(f)]), want: [2000, 0, 0, 2000] },
      { row: "Card hold ฿2,000", do: ({ o }) => hold(o, 2000), want: [2000, 2000, 2000, 0] },
      { row: "Hold runs out after 7 days", do: ({ o }) => runsOut(o, 2000), want: [2000, 2000, 0, 0] },
      {
        row: "Changed to the CB500X",
        do: async ({ o, f }) => {
          await goesOut(o);
          await changeBike(o, 0, f.cb.id, 3000);
        },
        want: [5000, 2000, 0, 3000],
      },
      { row: "฿3,000 in cash", do: ({ o }) => cash(o, 3000), want: [5000, 5000, 3000, 0] },
    ],
  },
  {
    name: "2",
    steps: [
      {
        row: "Click, ฿2,000 held",
        do: async (c) => {
          await reserved((f) => [click(f)])(c);
          await hold(c.o, 2000);
        },
        want: [2000, 2000, 2000, 0],
      },
      { row: "A CB500X is added", do: ({ o, f }) => addBike(o, f.cb.id, CB), want: [7000, 2000, 2000, 5000] },
    ],
  },
  {
    name: "3a",
    steps: [
      {
        row: "CB500X, ฿5,000 in cash",
        do: async (c) => {
          await reserved((f) => [cb(f)])(c);
          await cash(c.o, 5000);
        },
        want: [5000, 5000, 5000, 0],
      },
      {
        row: "Changed to a Click",
        do: async ({ o, f }) => {
          await goesOut(o);
          await changeBike(o, 0, f.click.id, -3000);
        },
        want: [2000, 5000, 5000, 0],
      },
      {
        row: "a) nothing given back, changed back to the CB500X",
        do: ({ o, f }) => changeBike(o, 0, f.cb.id, 3000),
        want: [5000, 5000, 5000, 0],
      },
    ],
  },
  {
    name: "3b",
    steps: [
      {
        row: "CB500X, ฿5,000 in cash, changed to a Click",
        do: async (c) => {
          await reserved((f) => [cb(f)])(c);
          await cash(c.o, 5000);
          await goesOut(c.o);
          await changeBike(c.o, 0, c.f.click.id, -3000);
        },
        want: [2000, 5000, 5000, 0],
      },
      {
        row: "b) ฿3,000 given back, then changed back",
        do: async ({ o, f }) => {
          await giveBack(o, 3000);
          await changeBike(o, 0, f.cb.id, 3000);
        },
        want: [5000, 2000, 2000, 3000],
      },
    ],
  },
  {
    name: "4",
    steps: [
      {
        row: "CB500X, the customer has only ฿2,000 on him",
        do: async (c) => {
          await reserved((f) => [cb(f)])(c);
          await cash(c.o, 2000);
        },
        want: [5000, 2000, 2000, 3000],
      },
      { row: "฿3,000 the next day", do: ({ o }) => cash(o, 3000, "next"), want: [5000, 5000, 5000, 0] },
    ],
  },
  {
    name: "5",
    steps: [
      {
        row: "Two Clicks, ฿4,000 in cash",
        do: async (c) => {
          await reserved((f) => [click(f, 0), click(f, 1)])(c);
          await cash(c.o, 4000);
        },
        want: [4000, 4000, 4000, 0],
      },
      {
        row: "One comes back, its ฿2,000 given back",
        do: async ({ o }) => {
          await goesOut(o);
          await comesBack(o, 1);
          await giveBack(o, 2000);
        },
        want: [2000, 2000, 2000, 0],
      },
      { row: "A third Click is added", do: ({ o, f }) => addBike(o, f.click.id, CLICK), want: [4000, 2000, 2000, 2000] },
    ],
  },
  {
    name: "5, the ฿2,000 not given back",
    steps: [
      {
        row: "Two Clicks, ฿4,000 in cash; one comes back",
        do: async (c) => {
          await reserved((f) => [click(f, 0), click(f, 1)])(c);
          await cash(c.o, 4000);
          await goesOut(c.o);
          await comesBack(c.o, 1);
        },
        want: [2000, 4000, 4000, 0],
      },
      {
        row: "(the same, but the ฿2,000 was not given back)",
        do: ({ o, f }) => addBike(o, f.click.id, CLICK),
        want: [4000, 4000, 4000, 0],
      },
    ],
  },
  {
    name: "6",
    steps: [
      {
        row: "Click and CB500X reserved, nothing taken",
        do: reserved((f) => [click(f), cb(f)]),
        want: [7000, 0, 0, 7000],
      },
      { row: "The CB500X is removed with its X", do: ({ o }) => removeBike(o, 1), want: [2000, 0, 0, 2000] },
    ],
  },
  {
    name: "6, ฿7,000 taken first",
    steps: [
      {
        row: "Click and CB500X reserved, ฿7,000 taken",
        do: async (c) => {
          await reserved((f) => [click(f), cb(f)])(c);
          await cash(c.o, 7000);
        },
        want: [7000, 7000, 7000, 0],
      },
      {
        row: "(the same, but ฿7,000 was taken first: the word \"Give back ฿5,000\")",
        do: ({ o }) => removeBike(o, 1),
        want: [2000, 7000, 7000, 0],
      },
    ],
  },
  {
    name: "7",
    steps: [
      {
        row: "Click, pencil: Own amount ฿1,000, taken",
        do: async (c) => {
          await reserved((f) => [click(f)])(c);
          await pencil(c.o, own(c.o, [1000]));
          await cash(c.o, 1000);
        },
        want: [1000, 1000, 1000, 0],
      },
      {
        row: "A CB500X is added: it brings its own ฿5,000",
        do: ({ o, f }) => addBike(o, f.cb.id, CB),
        want: [6000, 1000, 1000, 5000],
      },
      {
        row: "฿5,000 taken; the Click comes back, its ฿1,000 given back",
        do: async ({ o }) => {
          await cash(o, 5000, "second");
          await goesOut(o);
          await comesBack(o, 0);
          await giveBack(o, 1000);
        },
        want: [5000, 5000, 5000, 0],
      },
    ],
  },
  {
    name: "7b",
    steps: [
      {
        row: "Click, own amount ฿1,000 taken, changed to the CB500X: ฿3,000 more",
        do: async (c) => {
          await reserved((f) => [click(f)])(c);
          await pencil(c.o, own(c.o, [1000]));
          await cash(c.o, 1000);
          await goesOut(c.o);
          await changeBike(c.o, 0, c.f.cb.id, 3000);
        },
        want: [4000, 1000, 1000, 3000],
      },
    ],
  },
  {
    name: "7c",
    steps: [
      {
        row: "Click and CB500X reserved, pencil: Own amount ฿3,500 (shared ฿1,000 and ฿2,500)",
        do: async (c) => {
          await reserved((f) => [click(f), cb(f)])(c);
          await pencil(c.o, own(c.o, [1000, 2500]));
        },
        want: [3500, 0, 0, 3500],
      },
      { row: "The CB500X is removed with its X", do: ({ o }) => removeBike(o, 1), want: [1000, 0, 0, 1000] },
    ],
  },
  {
    name: "8",
    steps: [
      {
        row: "Click, pencil: No deposit",
        do: async (c) => {
          await reserved((f) => [click(f)])(c);
          await pencil(c.o, { mode: "none" });
        },
        want: [0, 0, 0, 0],
      },
      { row: "A CB500X is added", do: ({ o, f }) => addBike(o, f.cb.id, CB), want: [0, 0, 0, 0] },
      {
        row: "or the Click is changed for it. \"No deposit on this order\"",
        do: async ({ o, f }) => {
          await goesOut(o);
          await changeBike(o, 0, f.cb.id, 0);
        },
        want: [0, 0, 0, 0],
      },
    ],
  },
  {
    name: "9",
    steps: [
      {
        row: "CB500X out, ฿5,000 in cash",
        do: async (c) => {
          await reserved((f) => [cb(f)])(c);
          await cash(c.o, 5000);
          await goesOut(c.o);
        },
        want: [5000, 5000, 5000, 0],
      },
      {
        row: "฿1,000 of it kept for a broken mirror, the rental runs on",
        do: ({ o }) => keep(o, 1000),
        want: [5000, 5000, 4000, 0],
      },
    ],
  },
  {
    name: "10b",
    steps: [
      {
        row: "Setting \"A fixed amount per order\", ฿3,000, taken",
        do: async (c) => {
          await reserved((f) => [click(f)], 3000)(c);
          await cash(c.o, 3000);
        },
        want: [3000, 3000, 3000, 0],
      },
      { row: "A second bike", do: ({ o, f }) => addBike(o, f.click.id, 0, 0), want: [3000, 3000, 3000, 0] },
      {
        row: "or a dearer bike",
        do: async ({ o, f }) => {
          await goesOut(o);
          shopAsks("fixed_per_order");
          try {
            await changeBike(o, 0, f.cb.id, 0);
          } finally {
            shopAsks("per_product");
          }
        },
        want: [3000, 3000, 3000, 0],
      },
    ],
  },
  {
    name: "10c",
    steps: [
      {
        row: "Setting \"A percentage\", 20%. Rental ฿10,000, ฿2,000 taken",
        do: async (c) => {
          await reserved((f) => [click(f)], 2000)(c);
          await cash(c.o, 2000);
        },
        want: [2000, 2000, 2000, 0],
      },
      {
        row: "A second bike for ฿5,000 is added: 20% of it",
        do: ({ o, f }) => addBike(o, f.click.id, 0, 1000),
        want: [3000, 2000, 2000, 1000],
      },
      {
        row: "The ฿1,000 is paid. Then a dearer bike",
        do: async ({ o, f }) => {
          await cash(o, 1000, "second");
          await goesOut(o);
          shopAsks("percent_of_order");
          try {
            await changeBike(o, 0, f.cb.id, 0);
          } finally {
            shopAsks("per_product");
          }
        },
        want: [3000, 3000, 3000, 0],
      },
    ],
  },
  {
    name: "11",
    steps: [
      {
        row: "Click, ฿2,000 in cash, entered on the wrong order and undone",
        do: async (c) => {
          await reserved((f) => [click(f)])(c);
          await cash(c.o, 2000);
          await undo(c.o, 2000);
        },
        want: [2000, 0, 0, 2000],
      },
    ],
  },
  {
    name: "12",
    steps: [
      {
        row: "Click, ฿2,000 in cash. Order canceled, the ฿2,000 given back",
        do: async (c) => {
          await reserved((f) => [click(f)])(c);
          await cash(c.o, 2000);
          await ok(cancel(staff(), shop, c.o.id, "customer", "customer_request"));
          await giveBack(c.o, 2000);
        },
        want: [0, 0, 0, 0],
      },
      { row: "Restored", do: ({ o }) => ok(restoreOrder(staff(), shop, o.id)), want: [2000, 0, 0, 2000] },
    ],
  },
  {
    name: "12, the money still in the till",
    steps: [
      {
        row: "(canceled and restored with the money still in the till)",
        do: async (c) => {
          await reserved((f) => [click(f)])(c);
          await cash(c.o, 2000);
          await ok(cancel(staff(), shop, c.o.id, "customer", "customer_request"));
          await ok(restoreOrder(staff(), shop, c.o.id));
        },
        want: [2000, 2000, 2000, 0],
      },
    ],
  },
  {
    name: "13 (picture 12)",
    steps: [
      {
        row: "Hold ฿5,000 on day 1, released on day 8, month 2 due",
        do: async (c) => {
          await reserved((f) => [cb(f)])(c);
          await hold(c.o, 5000);
          await goesOut(c.o);
          await bankReleases(c.o, 5000);
        },
        want: [5000, 5000, 0, 0],
      },
      { row: "\"Hold again\" ฿5,000 (covers 0)", do: ({ o }) => hold(o, 5000, "again"), want: [5000, 5000, 5000, 0] },
      { row: "A second bike with ฿5,000", do: ({ o, f }) => addBike(o, f.cb.id, CB), want: [10000, 5000, 5000, 5000] },
    ],
  },
  {
    name: "14",
    steps: [
      {
        row: "Click, hold ฿2,000. The hold runs out while the bike is out",
        do: async (c) => {
          await reserved((f) => [click(f)])(c);
          await hold(c.o, 2000);
          await goesOut(c.o);
          await runsOut(c.o, 2000);
        },
        want: [2000, 2000, 0, 0],
      },
    ],
  },
  {
    name: "15",
    steps: [
      {
        row: "Click, hold ฿2,000. Staff let the hold go while the bike is out",
        do: async (c) => {
          await reserved((f) => [click(f)])(c);
          await hold(c.o, 2000);
          await goesOut(c.o);
          await staffLetGo(c.o, 2000);
        },
        want: [2000, 2000, 0, 0],
      },
    ],
  },
  {
    name: "16",
    steps: [
      {
        row: "Click, hold ฿2,000. The Click comes back, staff let the hold go",
        do: async (c) => {
          await reserved((f) => [click(f)])(c);
          await hold(c.o, 2000);
          await goesOut(c.o);
          await comesBack(c.o, 0);
          await staffLetGo(c.o, 2000);
        },
        want: [0, 0, 0, 0],
      },
      { row: "Another Click is added", do: ({ o, f }) => addBike(o, f.click.id, CLICK), want: [2000, 0, 0, 2000] },
    ],
  },
  {
    name: "17",
    steps: [
      {
        row: "Two Clicks on one hold of ฿4,000. The hold runs out",
        do: async (c) => {
          await reserved((f) => [click(f, 0), click(f, 1)])(c);
          await hold(c.o, 4000);
          await goesOut(c.o);
          await runsOut(c.o, 4000);
        },
        want: [4000, 4000, 0, 0],
      },
      { row: "One Click comes back", do: ({ o }) => comesBack(o, 1), want: [2000, 2000, 0, 0] },
      { row: "A third Click is added", do: ({ o, f }) => addBike(o, f.click.id, CLICK), want: [4000, 2000, 0, 2000] },
    ],
  },
  {
    name: "17, the third added while the hold was open",
    steps: [
      {
        row: "Two Clicks on one hold of ฿4,000; a third added; the hold runs out",
        do: async (c) => {
          await reserved((f) => [click(f, 0), click(f, 1)])(c);
          await hold(c.o, 4000);
          await goesOut(c.o);
          await addBike(c.o, c.f.click.id, CLICK);
          await runsOut(c.o, 4000);
        },
        want: [6000, 4000, 0, 2000],
      },
      {
        row: "(the same, but the third was added while the hold was still open, and the hold ran out after)",
        do: ({ o }) => comesBack(o, 1),
        want: [4000, 4000, 0, 0],
      },
    ],
  },
  {
    name: "18, a kept deposit covers its own bike and no later one",
    steps: [
      {
        row: "Two Clicks, ฿4,000 in cash; one comes back damaged, ฿2,000 kept for it",
        do: async (c) => {
          await reserved((f) => [click(f, 0), click(f, 1)])(c);
          await cash(c.o, 4000);
          await goesOut(c.o);
          await comesBack(c.o, 1);
          await keep(c.o, 2000);
        },
        want: [2000, 2000, 2000, 0],
      },
      { row: "A third Click is added", do: ({ o, f }) => addBike(o, f.click.id, CLICK), want: [4000, 2000, 2000, 2000] },
    ],
  },
  {
    name: "18, the damaged one still out",
    steps: [
      {
        row: "Two Clicks out, ฿4,000 in cash, ฿2,000 kept for the damaged one",
        do: async (c) => {
          await reserved((f) => [click(f, 0), click(f, 1)])(c);
          await cash(c.o, 4000);
          await goesOut(c.o);
          await keep(c.o, 2000);
        },
        want: [4000, 4000, 2000, 0],
      },
      { row: "A third Click is added", do: ({ o, f }) => addBike(o, f.click.id, CLICK), want: [6000, 4000, 2000, 2000] },
      { row: "The damaged one comes back", do: ({ o }) => comesBack(o, 1), want: [4000, 2000, 2000, 2000] },
    ],
  },
  {
    name: "18, each Click's ฿2,000 paid by itself",
    steps: [
      {
        row: "Two Clicks, ฿2,000 and ฿2,000; one comes back, its ฿2,000 kept",
        do: async (c) => {
          await reserved((f) => [click(f, 0), click(f, 1)])(c);
          await cash(c.o, 2000, "first");
          await cash(c.o, 2000, "second");
          await goesOut(c.o);
          await comesBack(c.o, 0);
          await keep(c.o, 2000, "first");
        },
        want: [2000, 2000, 2000, 0],
      },
      { row: "A third Click is added", do: ({ o, f }) => addBike(o, f.click.id, CLICK), want: [4000, 2000, 2000, 2000] },
    ],
  },
  {
    name: "18, the kept one was there before the second bike",
    steps: [
      {
        row: "Click out, ฿2,000 in cash, all of it kept, the rental runs on",
        do: async (c) => {
          await reserved((f) => [click(f)])(c);
          await cash(c.o, 2000);
          await goesOut(c.o);
          await keep(c.o, 2000);
        },
        want: [2000, 2000, 0, 0],
      },
      { row: "A second Click is added", do: ({ o, f }) => addBike(o, f.click.id, CLICK), want: [4000, 2000, 0, 2000] },
      { row: "Its ฿2,000 in cash", do: ({ o }) => cash(o, 2000, "second"), want: [4000, 4000, 2000, 0] },
      { row: "The first comes back", do: ({ o }) => comesBack(o, 0), want: [2000, 2000, 2000, 0] },
    ],
  },
  {
    name: "18, on a card hold",
    steps: [
      {
        row: "Two Clicks on one hold of ฿4,000; one comes back, ฿2,000 kept, the rest let go",
        do: async (c) => {
          await reserved((f) => [click(f, 0), click(f, 1)])(c);
          await hold(c.o, 4000);
          await goesOut(c.o);
          await comesBack(c.o, 1);
          await serverDeposit(shop, c.o.id, "deposit_capture", 2000 * B, {
            deposit_source_id: c.o.entries.hold,
          });
          await bankReleases(c.o, 2000);
        },
        want: [2000, 2000, 0, 0],
      },
      { row: "A third Click is added", do: ({ o, f }) => addBike(o, f.click.id, CLICK), want: [4000, 2000, 0, 2000] },
    ],
  },
  {
    name: "19, ended holds, each against the bikes there before it ended",
    steps: [
      {
        row: "Click A, hold ฿2,000, let go; A comes back; B is added and never paid",
        do: async (c) => {
          await reserved((f) => [click(f)])(c);
          await hold(c.o, 2000, "a");
          await goesOut(c.o);
          await bankReleases(c.o, 2000, "a");
          await addBike(c.o, c.f.click.id, CLICK);
          await comesBack(c.o, 0);
        },
        want: [2000, 0, 0, 2000],
      },
      {
        row: "C is added; a hold of ฿2,000",
        do: async ({ o, f }) => {
          await addBike(o, f.click.id, CLICK);
          await hold(o, 2000, "c");
        },
        want: [4000, 2000, 2000, 2000],
      },
      { row: "C's hold runs out", do: ({ o }) => runsOut(o, 2000, "c"), want: [4000, 2000, 0, 2000] },
    ],
  },
  {
    name: "21, \"A fixed amount per order\": covered while any bike is out or reserved",
    steps: [
      {
        row: "฿3,000 per order; the hold runs out while A is out; B is added",
        do: async (c) => {
          await reserved((f) => [click(f)], 3000)(c);
          await hold(c.o, 3000);
          await goesOut(c.o);
          await runsOut(c.o, 3000);
          await addBike(c.o, c.f.click.id, 0, 0);
        },
        want: [3000, 3000, 0, 0],
      },
      { row: "A comes back", do: ({ o }) => comesBack(o, 0), want: [3000, 3000, 0, 0] },
      {
        row: "B goes out and comes back: nothing is asked",
        do: async ({ o }) => {
          await goesOut(o);
          await comesBack(o, 1);
        },
        want: [0, 0, 0, 0],
      },
    ],
  },
  {
    name: "21, per order, A removed instead",
    steps: [
      {
        row: "The hold runs out, B is added, A is taken off the order",
        do: async (c) => {
          await reserved((f) => [click(f)], 3000)(c);
          await hold(c.o, 3000);
          await runsOut(c.o, 3000);
          await addBike(c.o, c.f.click.id, 0, 0);
          await removeBike(c.o, 0);
        },
        want: [3000, 3000, 0, 0],
      },
    ],
  },
  {
    name: "21, per order, kept",
    steps: [
      {
        row: "฿3,000 in cash, kept while A is out; B is added; A comes back",
        do: async (c) => {
          await reserved((f) => [click(f)], 3000)(c);
          await cash(c.o, 3000);
          await goesOut(c.o);
          await keep(c.o, 3000);
          await addBike(c.o, c.f.click.id, 0, 0);
          await comesBack(c.o, 0);
        },
        want: [3000, 3000, 0, 0],
      },
    ],
  },
  {
    name: "21, \"A percentage\"",
    steps: [
      {
        row: "฿2,000 of ฿10,000; the hold runs out; B brings ฿1,000 more",
        do: async (c) => {
          await reserved((f) => [click(f)], 2000)(c);
          await hold(c.o, 2000);
          await goesOut(c.o);
          await runsOut(c.o, 2000);
          await addBike(c.o, c.f.click.id, 0, 1000);
        },
        want: [3000, 2000, 0, 1000],
      },
      { row: "A comes back: still only B's ฿1,000", do: ({ o }) => comesBack(o, 0), want: [3000, 2000, 0, 1000] },
      { row: "The ฿1,000 is paid", do: ({ o }) => cash(o, 1000), want: [3000, 3000, 1000, 0] },
    ],
  },
  {
    name: "20, a hold that ran out, the bike changed down and up again",
    steps: [
      {
        row: "CB500X, hold ฿5,000, it runs out; changed to a Click",
        do: async (c) => {
          await reserved((f) => [cb(f)])(c);
          await hold(c.o, 5000);
          await goesOut(c.o);
          await runsOut(c.o, 5000);
          await changeBike(c.o, 0, c.f.click.id, -3000);
        },
        want: [2000, 2000, 0, 0],
      },
      { row: "changed back up", do: ({ o, f }) => changeBike(o, 0, f.cb.id, 3000), want: [5000, 5000, 0, 0] },
    ],
  },
];

describe("13.4: the cases, step by step (10a: the setting \"Per vehicle\", unless a row says otherwise)", () => {
  for (const one of CASES) {
    describe(`case ${one.name}`, () => {
      const c = {} as { o: Order; f: Fleet };
      beforeAll(async () => {
        c.f = await fleet();
      }, 60_000);
      for (const step of one.steps) {
        it(
          `${step.row}: ${step.want ? step.want.join(" · ") : "(on the way)"}`,
          async () => {
            await step.do(c);
            if (step.want) expect(await numbers(c.o)).toEqual(step.want);
          },
          60_000,
        );
      }
    });
  }
});

// ------------------------------------------------------------------ red-first 4

describe("dates changed after the deposit was taken", () => {
  it("asked stays ฿2,000, and nothing is due", async () => {
    const f = await fleet(1);
    const o = await book(f, [click(f)]);
    await cash(o, 2000);
    const later = new Date(o.end.getTime() + 86_400_000);
    await ok(
      changeDates(staff(), shop, o.id, {
        priced_as: "booked",
        rentals: [
          {
            rental_id: o.rentals[0].id,
            starts_at: o.start.toISOString(),
            ends_at: later.toISOString(),
          },
        ],
      }),
    );
    expect(await numbers(o)).toEqual([2000, 2000, 2000, 0]);
  }, 60_000);
});

// ------------------------------------------------------------------ what an entry covers

// 20270101003830: what ended, or was kept, before the order's last restore
// covers its bikes no more. Beside each, the same on an order that was never
// canceled: nothing is asked twice there.
describe.each([
  { how: "per bike", own: null },
  { how: "per order", own: 2000 },
])("canceled and restored, the deposit $how", ({ own }) => {
  const D = 2000;
  const make = async () => {
    const f = await fleet(2);
    return book(f, [click(f)], own);
  };
  const again = async (o: Order) => {
    await ok(cancel(staff(), shop, o.id));
    return () => ok(restoreOrder(staff(), shop, o.id));
  };
  const says = async (o: Order, covered: number, due: number) => {
    const d = await readDeposits(o);
    expect({ asked: d.required_total, covered: d.covered, due: d.due }).toEqual({
      asked: D * B,
      covered: covered * B,
      due: due * B,
    });
    // The windows' own sum, on the parts the database lists.
    expect(depositAfter(depositStateOf(d)!, {}).toPay).toBe(due * B);
  };

  it("a card hold: let go at the cancel it is asked again; run out on an order never canceled it is not", async () => {
    const o = await make();
    await hold(o, D);
    const restore = await again(o);
    await staffLetGo(o, D);
    await restore();
    await says(o, 0, D);

    const never = await make();
    await hold(never, D);
    await runsOut(never, D);
    await says(never, D, 0);
  });

  it("a new hold after the restore that runs out is not asked a second time", async () => {
    const o = await make();
    await hold(o, D);
    const restore = await again(o);
    await staffLetGo(o, D);
    await restore();
    await hold(o, D, "second");
    await runsOut(o, D, "second");
    await says(o, D, 0);
  });

  it("a hold still open at the restore covers; it runs out later and is not asked again", async () => {
    const o = await make();
    await hold(o, D);
    await (await again(o))();
    await says(o, D, 0);
    await runsOut(o, D);
    await says(o, D, 0);
  });

  it("a part let go before and the rest after the restore: only the first part is asked", async () => {
    const o = await make();
    await hold(o, D);
    const restore = await again(o);
    await staffLetGo(o, 500);
    await restore();
    await staffLetGo(o, 1500);
    await says(o, 1500, 500);
  });

  it("cash: given back at the cancel, asked once; still in the shop, not asked", async () => {
    const o = await make();
    await cash(o, D);
    const restore = await again(o);
    await giveBack(o, D);
    await restore();
    await says(o, 0, D);
    await cash(o, D, "second");
    await says(o, D, 0);

    const stays = await make();
    await cash(stays, D);
    await (await again(stays))();
    await says(stays, D, 0);
  });

  it("cash kept at the cancel is asked again; kept on an order never canceled it is not", async () => {
    const o = await make();
    await cash(o, D);
    const restore = await again(o);
    // Staff keep nothing of a deposit on a canceled order: nothing is owed there.
    await serverDeposit(shop, o.id, "deposit_capture", D * B, {
      deposit_source_id: o.entries.cash,
    });
    await restore();
    await says(o, 0, D);

    const never = await make();
    await cash(never, D);
    await keep(never, D);
    await says(never, D, 0);
  });
});

describe("what an entry covers is written once, by record_deposit()", () => {
  const covers = (id: string) =>
    Number(
      sql(`select deposit_covers from platform.payments where id = '${id}';`)
        .out,
    ) / B;

  it("the smaller of its amount and what was to pay just before it; more than asked stays in hand", async () => {
    const f = await fleet(2);
    const o = await book(f, [click(f)]);
    // Staff typed ฿3,000 for a ฿2,000 deposit.
    await cash(o, 3000);
    expect(covers(o.entries.cash)).toBe(2000);
    expect(await numbers(o)).toEqual([2000, 2000, 3000, 0]);
    // A second Click: the shop is not asked again for the ฿1,000 it has.
    await addBike(o, f.click.id, CLICK);
    expect(await numbers(o)).toEqual([4000, 2000, 3000, 1000]);
    await cash(o, 1000, "rest");
    expect(covers(o.entries.rest)).toBe(1000);
    expect(await numbers(o)).toEqual([4000, 3000, 4000, 0]);
  }, 60_000);

  it("a release, a return and a kept part carry no number; a repeat writes nothing new", async () => {
    const f = await fleet(1);
    const o = await book(f, [click(f)]);
    const key = randomUUID();
    const first = taken(
      await asStaff(staff(), "record_deposit", shop, {
        order_id: o.id,
        kind: "deposit_in",
        amount: 2000 * B,
        method: "cash",
        idempotency_key: key,
      }),
    );
    const again = await asStaff(staff(), "record_deposit", shop, {
      order_id: o.id,
      kind: "deposit_in",
      amount: 2000 * B,
      method: "cash",
      idempotency_key: key,
    });
    expect(again.data).toMatchObject({ repeat: true, payment_id: first.payment_id });
    o.entries.cash = first.payment_id;
    await giveBack(o, 500);
    expect(
      sql(
        `select kind || ' ' || coalesce(deposit_covers::text, '-') from platform.payments where order_id = '${o.id}' order by created_at, kind;`,
      ).out.split("\n"),
    ).toEqual(["deposit_in 200000", "deposit_out -"]);
    // A number on a row that is no deposit entry is refused by the table.
    expect(
      sql(
        `alter table platform.payments disable trigger payments_append_only;
         update platform.payments set deposit_covers = 1 where order_id = '${o.id}' and kind = 'deposit_out';`,
      ).failed,
    ).toContain("payments_deposit_covers_check");
    // And a deposit entry without one.
    expect(
      sql(
        `alter table platform.payments disable trigger payments_append_only;
         update platform.payments set deposit_covers = null where order_id = '${o.id}' and kind = 'deposit_in';`,
      ).failed,
    ).toContain("payments_deposit_covers_check");
    sql(`alter table platform.payments enable trigger payments_append_only;`);
  }, 60_000);

  it("both parts of record_deposit() together: the terminal is refused and nothing written; cash then covers", async () => {
    const f = await fleet(1);
    const o = await book(f, [click(f)]);
    const byTerminal = await asStaff(staff(), "record_deposit", shop, {
      order_id: o.id,
      kind: "deposit_in",
      amount: 2000 * B,
      method: "terminal",
    });
    expect(byTerminal.error?.message).toContain("invalid_request");
    expect(await numbers(o)).toEqual([2000, 0, 0, 2000]);
    await cash(o, 2000);
    expect(covers(o.entries.cash)).toBe(2000);
    expect(await numbers(o)).toEqual([2000, 2000, 2000, 0]);
  }, 60_000);
});

// ------------------------------------------------------------------ the pencil

describe("set_order_deposit(): the pencil", () => {
  let f: Fleet;
  beforeAll(async () => {
    f = await fleet(6);
  }, 60_000);

  it("who may: owners and managers always, staff only with \"may change a price\"; nobody of another shop", async () => {
    const o = await book(f, [click(f, 0)]);
    const request = own(o, [1000]);
    setStaff(shop, "staff_can_change_price", false);
    expect((await pencilCall(staff(), shop, o.id, request)).data).toMatchObject({
      ok: false,
      reason: "price_change_not_allowed",
    });
    expect(
      (await pencilCall(shop.members.mechanic.db, shop, o.id, request)).data,
    ).toMatchObject({ ok: false, reason: "not_allowed" });
    expect(
      (await pencilCall(other.members.owner.db, shop, o.id, request)).data,
    ).toMatchObject({ ok: false, reason: "not_allowed" });
    expect((await numbers(o))[0]).toBe(2000);
    setStaff(shop, "staff_can_change_price", true);
    expect((await pencilCall(staff(), shop, o.id, request)).data).toMatchObject({
      ok: true,
      mode: "own",
      asked: 1000 * B,
      due: 1000 * B,
    });
    setStaff(shop, "staff_can_change_price", false);
    expect(
      (await pencilCall(shop.members.owner.db, shop, o.id, { mode: "none" }))
        .data,
    ).toMatchObject({ ok: true, mode: "none", asked: 0, due: 0 });
  }, 60_000);

  it("History names who and how much; a lost answer sent again writes nothing twice", async () => {
    const o = await book(f, [click(f, 1)]);
    const key = randomUUID();
    const first = await pencil(o, { ...own(o, [1000]), key });
    expect(first.repeat).toBeUndefined();
    const again = await pencil(o, { ...own(o, [1000]), key });
    expect(again).toMatchObject({ ok: true, repeat: true, asked: 1000 * B });
    await pencil(o, { mode: "none" });
    await pencil(o, { mode: "bikes", amounts: own(o, [2000]).amounts });
    const history = await orderHistory(staff(), shop, o.id);
    const mine = (
      history as unknown as {
        events: { event: string; by: string | null; detail: Record<string, unknown> }[];
      }
    ).events.filter((e) => e.event === "set_deposit");
    expect(mine.map((e) => [e.detail.deposit_mode, e.detail.amount])).toEqual([
      ["own", 1000 * B],
      ["none", 0],
      ["bikes", 2000 * B],
    ]);
    expect(mine.every((e) => e.by !== null)).toBe(true);
    expect(await numbers(o)).toEqual([2000, 0, 0, 2000]);
    // The same key with another choice is no repeat.
    const reused = await pencilCall(manager(), shop, o.id, { mode: "none", key });
    expect(reused.error?.message).toContain("key_reused");
  }, 60_000);

  it("\"As set for the bikes\" with no amounts: each bike asks what its lines say again", async () => {
    const o = await book(f, [click(f, 2), cb(f, 0)]);
    await pencil(o, own(o, [500, 500]));
    expect((await numbers(o))[0]).toBe(1000);
    await pencil(o, { mode: "bikes" });
    expect(await numbers(o)).toEqual([7000, 0, 0, 7000]);
    expect(
      sql(
        `select count(*) from platform.rentals where order_id = '${o.id}' and deposit_asked is not null;`,
      ).out,
    ).toBe("0");
  }, 60_000);

  /** "As set" as the window sends it: each bike's own deposit of today. */
  const asSet = (o: Order, f: Fleet): Pencil => ({
    mode: "bikes",
    amounts: o.rentals.map((r) => ({
      rental_id: r.id,
      amount: (r.product === f.cb.id ? CB : CLICK) * B,
    })),
  });
  for (const [how, set] of [
    ["the window's amounts", asSet],
    ["no amounts", (): Pencil => ({ mode: "bikes" })],
  ] as const) {
    it(`keeps a bike change, "As set" and "No deposit" and back (${how})`, async () => {
      const g = await fleet(4);
      const up = await book(g, [click(g)]);
      await cash(up, 2000);
      await goesOut(up);
      await changeBike(up, 0, g.cb.id, 3000);
      await pencil(up, set(up, g));
      expect(await numbers(up)).toEqual([5000, 2000, 2000, 3000]);
      await pencil(up, { mode: "none" });
      expect(await numbers(up)).toEqual([0, 2000, 2000, 0]);
      await pencil(up, set(up, g));
      expect(await numbers(up)).toEqual([5000, 2000, 2000, 3000]);

      const down = await book(g, [cb(g, 1)]);
      await cash(down, 5000);
      await goesOut(down);
      await changeBike(down, 0, g.click.id, -3000);
      await giveBack(down, 3000);
      await pencil(down, set(down, g));
      expect(await numbers(down)).toEqual([2000, 2000, 2000, 0]);
    }, 120_000);
  }

  it("an own amount, then \"No deposit\", then \"As set\" with no amounts: the lines' again, not the own amount", async () => {
    const o = await book(f, [click(f, 5)]);
    await pencil(o, own(o, [500]));
    await pencil(o, { mode: "none" });
    await pencil(o, { mode: "bikes" });
    expect(await numbers(o)).toEqual([2000, 0, 0, 2000]);
  }, 60_000);

  it("refuses: amounts that do not name the bikes on the order now, an own amount under a deposit per order, a canceled or archived order, a wrong request", async () => {
    const o = await book(f, [click(f, 3), cb(f, 1)]);
    // One bike left out: the order changed since the window was opened.
    expect(
      (await pencilCall(manager(), shop, o.id, { mode: "own", amounts: own(o, [1000]).amounts })).data,
    ).toMatchObject({ ok: false, reason: "order_changed" });
    await removeBike(o, 1);
    expect(
      (await pencilCall(manager(), shop, o.id, own(o, [1000, 2500]) as never)).data,
    ).toMatchObject({ ok: false, reason: "order_changed" });
    for (const bad of [
      { mode: "own" },
      { mode: "sometimes" },
      { mode: "none", amounts: [] },
      { mode: "own", amounts: [{ rental_id: o.rentals[0].id, amount: -1 }] },
      { mode: "own", amounts: [{ rental_id: o.rentals[0].id, amount: 1.5 }] },
      { mode: "own", amounts: [{ rental_id: o.rentals[0].id, amount: 1 }], more: 1 },
      {},
    ]) {
      const answered = await pencilCall(manager(), shop, o.id, bad);
      expect(answered.error?.message, JSON.stringify(bad)).toContain("invalid_request");
    }
    expect(await numbers(o)).toEqual([2000, 0, 0, 2000]);

    const perOrder = await book(f, [click(f, 4)], 3000);
    expect(
      (await pencilCall(manager(), shop, perOrder.id, own(perOrder, [1000]) as never)).data,
    ).toMatchObject({ ok: false, reason: "not_per_vehicle" });
    expect((await pencilCall(manager(), shop, perOrder.id, { mode: "none" })).data).toMatchObject({
      ok: true,
      asked: 0,
    });

    await ok(cancel(staff(), shop, o.id, "customer", "customer_request"));
    expect((await pencilCall(manager(), shop, o.id, { mode: "none" })).data).toMatchObject({
      ok: false,
      reason: "order_canceled",
    });
    expect(
      (await pencilCall(manager(), shop, randomUUID(), { mode: "none" })).data,
    ).toMatchObject({ ok: false, reason: "not_found" });
  }, 60_000);
});

// ------------------------------------------------------------------ the swap's key

describe("swap_rental_unit(): \"deposit_more\"", () => {
  it("only its own number: any other is refused total_changed and nothing is stored", async () => {
    const f = await fleet(3);
    const o = await book(f, [click(f)]);
    await goesOut(o);
    const send = (more: number, unit = o.spare[f.cb.id][0]) =>
      swapUnit(staff(), shop, o.id, o.rentals[0].id, {
        unit_id: unit,
        was_unit_id: o.rentals[0].unit,
        same_price: true,
        deposit_more: more * B,
      });
    for (const wrong of [0, -2000, 2999, 9000])
      expect((await send(wrong)).data, String(wrong)).toMatchObject({ ok: false, reason: "total_changed" });
    // The same bike again asks no more: ฿3,000 for it is not its number.
    expect((await send(3000, o.spare[f.click.id][0])).data).toMatchObject({ ok: false, reason: "total_changed" });
    expect(
      sql(`select coalesce(n.deposit_asked::text, '-') || ' ' || b.unit_id
        from platform.rentals n join platform.reservations r on r.rental_id = n.id and r.state = 'out'
        join platform.unit_blocks b on b.reservation_id = r.id where n.id = '${o.rentals[0].id}';`).out,
    ).toBe(`- ${o.rentals[0].unit}`);
    expect(await numbers(o)).toEqual([2000, 0, 0, 2000]);
    // "No deposit" and a deposit per order: 0 is the one number.
    await pencil(o, { mode: "none" });
    expect((await send(3000)).data).toMatchObject({ ok: false, reason: "total_changed" });
    await pencil(o, { mode: "bikes" });
    shopAsks("fixed_per_order");
    try {
      expect((await send(3000)).data).toMatchObject({ ok: false, reason: "total_changed" });
    } finally {
      shopAsks("per_product");
    }
    await changeBike(o, 0, f.cb.id, 3000);
    expect(await numbers(o)).toEqual([5000, 0, 0, 5000]);
  }, 60_000);

  it("absent: what the rental asks stays; not a whole number: refused; never below 0", async () => {
    const f = await fleet(4);
    const o = await book(f, [click(f)]);
    await goesOut(o);
    await changeBike(o, 0, f.cb.id, undefined);
    expect((await numbers(o))[0]).toBe(2000);
    expect(
      sql(`select deposit_asked is null from platform.rentals where id = '${o.rentals[0].id}';`).out,
    ).toBe("t");
    const bad = await swapUnit(staff(), shop, o.id, o.rentals[0].id, {
      unit_id: o.spare[f.click.id][0],
      was_unit_id: o.rentals[0].unit,
      same_price: true,
      deposit_more: "3000",
    });
    expect(bad.error?.message).toContain("invalid_request");
    // A cheaper bike can take off no more than was asked: ฿2,000, not ฿3,000.
    await changeBike(o, 0, f.click.id, -2000);
    expect(await numbers(o)).toEqual([0, 0, 0, 0]);
    await changeBike(o, 0, f.cb.id, 3000);
    expect(await numbers(o)).toEqual([3000, 0, 0, 3000]);
  }, 60_000);
});

// ------------------------------------------------------------------ orders from before

describe("orders from before the migration get their numbers in it", () => {
  /** The migration's own backfill, run again on rows made to look old. */
  const backfill = () => {
    const file = readFileSync(
      fileURLToPath(
        new URL(
          "../../../../supabase/migrations/20270101003740_platform_deposit_rule.sql",
          import.meta.url,
        ),
      ),
      "utf8",
    );
    const block = file.slice(
      file.indexOf("-- backfill:begin"),
      file.indexOf("-- backfill:end"),
    );
    expect(block.length).toBeGreaterThan(100);
    return block;
  };
  const forget = (orderIds: string[]) => {
    const done = sql(`
      alter table platform.payments drop constraint payments_deposit_covers_check;
      alter table platform.payments disable trigger payments_append_only;
      update platform.payments set deposit_covers = null
        where order_id in (${orderIds.map((id) => `'${id}'`).join(", ")});
      alter table platform.payments enable trigger payments_append_only;`);
    if (done.failed) throw new Error(done.failed);
  };
  const remember = () => {
    const done = sql(`begin; ${backfill()} commit;`);
    if (done.failed) throw new Error(done.failed);
  };
  const coversOf = (o: Order) =>
    sql(
      `select string_agg((deposit_covers / ${B})::text, ' ' order by received_at, created_at, id)
       from platform.payments where order_id = '${o.id}' and kind in ('deposit_in', 'deposit_hold');`,
    ).out;

  it("in time order, each covers what was still open of what the order asks", async () => {
    const f = await fleet(6);
    // 1. A hold that was released while the bike is out, then held again.
    const held = await book(f, [cb(f, 0)]);
    await hold(held, 5000);
    await goesOut(held);
    await bankReleases(held, 5000);
    await hold(held, 5000, "again");
    // 2. ฿2,000 taken, given back, taken again.
    const twice = await book(f, [click(f, 0)]);
    await cash(twice, 2000);
    await giveBack(twice, 2000);
    await cash(twice, 2000, "second");
    // 3. Two parts: ฿2,000, then ฿3,000.
    const parts = await book(f, [cb(f, 1)]);
    await cash(parts, 2000);
    await cash(parts, 3000, "next");
    // 5. A bike that came back, its deposit still with the shop.
    const back = await book(f, [click(f, 2)]);
    await cash(back, 2000);
    await goesOut(back);
    await comesBack(back, 0);
    // 6. More than was asked.
    const more = await book(f, [click(f, 3)]);
    await cash(more, 3000);

    const all = [held, twice, parts, back, more];
    const before = await Promise.all(all.map((o) => numbers(o)));
    forget(all.map((o) => o.id));
    remember();

    expect(coversOf(held)).toBe("5000 0");
    expect(coversOf(twice)).toBe("2000 2000");
    expect(coversOf(parts)).toBe("2000 3000");
    expect(coversOf(back)).toBe("2000");
    expect(coversOf(more)).toBe("2000");
    // Nothing is due that was not due before, and nothing less.
    expect(await Promise.all(all.map((o) => numbers(o)))).toEqual(before);
    expect(before).toEqual([
      [5000, 5000, 5000, 0],
      [2000, 2000, 2000, 0],
      [5000, 5000, 5000, 0],
      [0, 2000, 2000, 0],
      [2000, 2000, 3000, 0],
    ]);
  }, 120_000);

  it("a hold that has ended counts only for bikes that are still on the order", async () => {
    // Bikes of its own for each order, so none takes another one's spare.
    const [f1, f2, f3, f4] = await Promise.all([fleet(), fleet(), fleet(), fleet()]);
    // 1. A's hold ended, A taken off; B's hold ended as well: B was covered.
    const replaced = await book(f1, [click(f1)]);
    await hold(replaced, 2000, "a");
    await bankReleases(replaced, 2000, "a");
    await addBike(replaced, f1.click.id, CLICK);
    await removeBike(replaced, 0);
    await hold(replaced, 2000, "b");
    await bankReleases(replaced, 2000, "b");
    // 2. One hold for A and B, ended; B taken off, C added and paid in cash,
    // which was kept: A by the hold, C by its own.
    const mixed = await book(f2, [click(f2, 0), click(f2, 1)]);
    await hold(mixed, 4000, "ab");
    await bankReleases(mixed, 4000, "ab");
    await addBike(mixed, f2.click.id, CLICK);
    await removeBike(mixed, 1);
    await cash(mixed, 2000, "c");
    await keep(mixed, 2000, "c");
    // 3. B is there but came after the hold's end, and never paid.
    const later = await book(f3, [click(f3)]);
    await hold(later, 2000, "a");
    await bankReleases(later, 2000, "a");
    await addBike(later, f3.click.id, CLICK);
    // 4. Per order: any bike will do.
    const perOrder = await book(f4, [click(f4)], 3000);
    await hold(perOrder, 3000, "a");
    await bankReleases(perOrder, 3000, "a");
    await addBike(perOrder, f4.click.id, 0, 0);
    await removeBike(perOrder, 0);

    const all = [replaced, mixed, later, perOrder];
    const before = await Promise.all(all.map((o) => numbers(o)));
    expect(before).toEqual([
      [2000, 2000, 0, 0],
      [4000, 4000, 0, 0],
      [4000, 2000, 0, 2000],
      [3000, 3000, 0, 0],
    ]);
    forget(all.map((o) => o.id));
    remember();
    expect(all.map(coversOf)).toEqual(["0 2000", "2000 2000", "2000", "3000"]);
    expect(await Promise.all(all.map((o) => numbers(o)))).toEqual(before);
  }, 120_000);
});
