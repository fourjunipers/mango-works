/**
 * Check-out PR 3 (migration 20270101002600): the readings of a swap and of
 * an early return never touch money.
 *
 * Each case is priced by the app as its dialog prices it (swapFor(),
 * earlyReturnFor()), then asked three times of the same order in the same
 * state, inside one transaction that is undone after each:
 *
 *   1. the function of before this migration, its body read from the
 *      migration that wrote it and checked by md5, under a test-only name;
 *   2. the function in force, the same request;
 *   3. the function in force, the same request with the readings.
 *
 * What is compared is everything: the whole answer; every row of the order's
 * charges, lines, payments, allocations, coupon use, rentals and
 * reservations, the vehicles' blocks and status, the order itself, its money
 * as order_money_core() adds it up, and its audit events. 1 and 2 are equal;
 * 3 differs from 2 by the audit event's readings alone. Refusals and raised
 * errors are compared the same way. Ids made by the call are numbered in the
 * order they appear, and a time read from the clock during the call is one
 * word: nothing else is left out but the record of the hand-over, which is
 * what is new.
 *
 * Amounts are THB minor units, each case's own figure worked out by hand:
 * 20 days, 10 of them gone, so the change falls on day 11 and 9 whole days
 * are left.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  changeContext,
  earlyReturnFor,
  type SwapChoice,
  swapFor,
} from "@/lib/order-changes";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { BANGKOK, km } from "./checkout";
import {
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  sql,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { customer, vehicle } from "./order-status";
import { gear, setRentalSettings } from "./rental-changes";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

const DAY = 86_400_000;
const thb = (baht: number) => baht * 100;
let shop: TestTenant;
const owner = () => shop.members.owner.db;

beforeAll(async () => {
  shop = await createTenant("checkout-money", BANGKOK);
  const { error } = await owner().rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: { deposit_mode: "none", coupons_enabled: true } as never,
  });
  if (error) throw new Error(error.message);
  setRentalSettings(shop, {
    swapOptions: ["remainder", "prorated", "no_charge", "manual"],
    leftoverOptions: ["credit", "refund", "no_charge"],
  });
}, 180_000);
afterAll(async () => deleteTenant(shop));

// ------------------------------------------------------ the functions of before

const MIGRATIONS = join(__dirname, "../../../../supabase/migrations");
const BEFORE = {
  return_early: {
    file: "20261231000300_platform_clock_confirm.sql",
    md5: "74cccb1a0c946d14cb8c3f097aa8304e",
  },
  swap_rental_unit: {
    file: "20270101000400_platform_swap_later_first.sql",
    md5: "758bc5e0bc2f0b5547ddd72e28c228f0",
  },
} as const;
type Fn = keyof typeof BEFORE;

/** The definition of before under a test-only name, its comments left out (the tests' SQL caller reads them as calls). */
function definitionBefore(fn: Fn): string {
  const text = readFileSync(join(MIGRATIONS, BEFORE[fn].file), "utf8").replace(/\r\n/g, "\n");
  const create = `create or replace function platform.${fn}(`;
  const start = text.indexOf(create);
  const end = text.indexOf("\n$function$;", start) + "\n$function$;".length;
  const statement = text.slice(start, end);
  const body = statement.slice(
    statement.indexOf("as $function$") + "as $function$".length,
    statement.lastIndexOf("$function$"),
  );
  expect(createHash("md5").update(body).digest("hex"), fn).toBe(BEFORE[fn].md5);
  return statement
    .replace(/--[^\n]*/g, "")
    .replace(create, `create function platform.${fn}_before_checkout(`);
}

// ------------------------------------------------------------- the comparison

type Case = {
  fn: Fn;
  orderId: string;
  rentalId: string;
  units: string[];
  request: Record<string, unknown>;
};
/** What one call left behind, its new ids numbered and its clock times one word. */
type Left = {
  answer: Record<string, unknown>;
  /** The order's audit events, without the readings of the call's own. */
  audit: Record<string, unknown>[];
  /** Those readings, by their key. */
  read: Record<string, unknown[]>;
  rest: string;
};
/** The keys the readings have in each function's audit event. */
const READ: Record<string, string[]> = { swap: ["check_in", "check_out"], return_early: ["checks"] };

const rows = (table: string, where: string) =>
  `(select coalesce(jsonb_agg(to_jsonb(x)), '[]') from platform.${table} x where ${where})`;

function leftBy(c: Case): string {
  const order = `'${c.orderId}'`;
  const units = c.units.map((u) => `'${u}'`).join(", ");
  return `jsonb_build_object(
    'orders', ${rows("orders", `id = ${order}`)},
    'charges', ${rows("order_charges", `order_id = ${order}`)},
    'lines', ${rows("order_lines", `order_id = ${order}`)},
    'payments', ${rows("payments", `order_id = ${order}`)},
    'allocations', ${rows("payment_allocations", `order_id = ${order}`)},
    'coupons', ${rows("coupon_redemptions", `booking_id = ${order}`)},
    'rentals', ${rows("rentals", `order_id = ${order}`)},
    'reservations', ${rows("reservations", `booking_id = ${order}`)},
    'blocks', ${rows("unit_blocks", `unit_id in (${units})`)},
    'units', (select jsonb_agg(jsonb_build_object('id', u.id, 'status', u.status, 'location', u.location_id)) from platform.units u where u.id in (${units})),
    'money', to_jsonb(platform_private.order_money_core('${shop.id}', ${order})),
    'state', to_jsonb(platform_private.order_state('${shop.id}', ${order})))`;
}

/** The three calls, each on the order as it is, all undone. */
function compared(c: Case, readings: Record<string, unknown>): [Left, Left, Left] {
  const claims = JSON.stringify({ sub: shop.members.owner.id, role: "authenticated" });
  const call = (fn: string, request: unknown) => [
    "savepoint before_call;",
    `select 'ANSWER ' || pg_temp.asked('${fn}', '${c.orderId}', '${c.rentalId}', $req$${JSON.stringify(request)}$req$::jsonb)::text;`,
    `select 'AUDIT ' || coalesce(jsonb_agg(jsonb_build_object('action', e.action, 'before', e.before, 'after', e.after, 'actor', e.actor) order by e.id), '[]')::text from platform.audit_events e where e.entity_id = '${c.orderId}';`,
    `select 'REST ' || (${leftBy(c)})::text;`,
    "rollback to savepoint before_call;",
  ];
  const done = sql(
    [
      "begin;",
      definitionBefore(c.fn),
      // Its answer or its raised error, whichever it is; the two versions by
      // name, both as the database's owner with the member's claims, which
      // are all the functions read (who may call them at all is
      // price-writers.test.ts's).
      `create function pg_temp.asked(p_fn text, p_order uuid, p_rental uuid, p_request jsonb)
       returns jsonb language plpgsql as $asked$
       declare v jsonb;
       begin
         execute format('select platform.%I($1, $2, $3, $4)', p_fn)
           using '${shop.id}'::uuid, p_order, p_rental, p_request into v;
         return v;
       exception when others then
         return jsonb_build_object('raised', sqlstate || ' ' || sqlerrm);
       end $asked$;`,
      `select 'NOW ' || (extract(epoch from now()) * 1000)::bigint;`,
      `select 'IDS ' || (${leftBy(c)})::text;`,
      `select set_config('request.jwt.claims', '${claims}', true);`,
      ...call(`${c.fn}_before_checkout`, c.request),
      ...call(c.fn, c.request),
      ...call(c.fn, { ...c.request, ...readings }),
      "rollback;",
    ].join("\n"),
  );
  if (done.failed) throw new Error(done.failed);
  const found = (label: string) =>
    done.out
      .split("\n")
      .filter((l) => l.startsWith(`${label} `))
      .map((l) => l.slice(label.length + 1));
  const began = Number(found("NOW")[0]);
  const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
  const known = new Set(`${found("IDS")[0]} ${JSON.stringify(c.request)} ${claims}`.match(uuid));
  const time = /\d{4}-\d\d-\d\d[T ]\d\d:\d\d:\d\d(?:\.\d+)?(?:\+00(?::00)?|Z)/g;
  const clock = (text: string) =>
    text.replace(time, (t) => {
      const at = Date.parse(t.replace(" ", "T").replace(/\+00$/, "Z"));
      return at >= began && at < began + 60_000 ? "<during the call>" : t;
    });
  const blank = (text: string) => text.replace(uuid, (id) => (known.has(id) ? id : "<new>"));

  const [answers, audits, rests] = ["ANSWER", "AUDIT", "REST"].map(found) as [string[], string[], string[]];
  expect([answers.length, audits.length, rests.length]).toEqual([3, 3, 3]);
  return [0, 1, 2].map((i) => {
    // Rows in an order that does not hang on an id the call made.
    // An allocation's "batch" is a counter that runs on over an undone call:
    // numbered from 1 here, so which rows share one is still compared.
    const batches = [...new Set([...rests[i]!.matchAll(/"batch": (\d+)/g)].map((m) => Number(m[1])))].sort((x, y) => x - y);
    const text = rests[i]!.replace(/"batch": (\d+)/g, (_, n) => `"batch": ${batches.indexOf(Number(n)) + 1}`);
    const rest = JSON.parse(clock(text)) as Record<string, unknown>;
    // order_money_core() lists the charges by due time, then created_at, then
    // id: two made by one call tie on both times, and their ids are random.
    const money = rest.money as { charges: unknown[] };
    const plain = (x: unknown) => blank(JSON.stringify(x));
    money.charges.sort((x, y) => (plain(x) < plain(y) ? -1 : 1));
    const sorted = Object.entries(rest).map(([table, list]) => {
      if (!Array.isArray(list)) return [table, list];
      const texts = list.map((r) => JSON.stringify(r));
      // "seq" counts calls that were undone too.
      const even = texts.map((t) => t.replace(/"seq":\d+/, '"seq":0'));
      return [table, even.sort((x, y) => (blank(x) < blank(y) ? -1 : 1)).map((t) => JSON.parse(t))];
    });
    const numbered = new Map<string, string>();
    const number = (text: string) =>
      text.replace(uuid, (id) => {
        if (known.has(id)) return id;
        if (!numbered.has(id)) numbered.set(id, `<new ${numbered.size + 1}>`);
        return numbered.get(id)!;
      });
    // The readings' ids are new too: taken out before anything is numbered.
    const read: Left["read"] = {};
    const events = JSON.parse(clock(audits[i]!)) as { action: string; after: Record<string, unknown> | null }[];
    for (const e of events)
      for (const key of READ[e.action] ?? [])
        if (e.after && key in e.after) {
          read[key] = e.after[key] as unknown[];
          delete e.after[key];
        }
    return {
      answer: JSON.parse(number(clock(answers[i]!))),
      audit: JSON.parse(number(JSON.stringify(events))),
      read,
      rest: number(JSON.stringify(sorted, null, 1)),
    };
  }) as [Left, Left, Left];
}

/** The three are the same; answers the answer. */
function same(c: Case) {
  const readings =
    c.fn === "swap_rental_unit"
      ? { check_in: km(12_345, { fuel: 3 }), check_out: km(8_765, { fuel: 8 }) }
      : { check_in: km(12_345, { fuel: 3 }) };
  const [before, now, withReadings] = compared(c, readings);
  expect(now.answer).toEqual(before.answer);
  expect(now.audit).toEqual(before.audit);
  expect(now.rest).toBe(before.rest);

  expect(withReadings.answer).toEqual(before.answer);
  expect(withReadings.rest).toBe(before.rest);
  expect(withReadings.audit).toEqual(before.audit);
  // The readings are written when the call goes through, and only when sent.
  expect([before.read, now.read]).toEqual([{}, {}]);
  if (before.answer.ok === true)
    expect(Object.fromEntries(Object.entries(withReadings.read).map(([k, v]) => [k, v.length]))).toEqual(
      c.fn === "swap_rental_unit" ? { check_in: 1, check_out: 1 } : { checks: 1 },
    );
  else expect(withReadings.read).toEqual({});
  return before;
}

/** What the call billed: the total of the charges it wrote of `kind`. */
const billed = (left: Left, kind: string) => {
  const charges = (JSON.parse(left.rest) as [string, Record<string, unknown>[]][]).find(([t]) => t === "charges")![1];
  return charges
    .filter((x) => x.kind === kind && String(x.id).startsWith("<new"))
    .reduce((sum, x) => sum + Number(x.total), 0);
};

// --------------------------------------------------------------------- orders

type Price = Record<string, unknown>;
const perDay = (baht: number): Price => ({
  pricing_method: "per_period",
  price_amount: thb(baht),
  price_period: "day",
});
const perMonth = (baht: number): Price => ({ ...perDay(baht), price_period: "month" });

async function priced(productId: string, settings: Price) {
  const { error } = await owner().rpc("save_product_pricing", {
    p_product_id: productId,
    p_settings: settings as never,
  });
  if (error) throw new Error(error.message);
}
async function bikeAt(settings: Price) {
  const own = await vehicle(shop, 1);
  await priced(own.id, settings);
  return { product: own.id, unit: own.units[0]! };
}
async function coupon(percent: number) {
  const code = `CK${Math.random().toString(36).slice(2, 9)}`.toUpperCase();
  const { error } = await owner().rpc("save_coupon", {
    p_tenant_id: shop.id,
    p_coupon: { code, kind: "percent", percent_bp: percent * 100, channels: ["staff"], with_returning_discount: false },
  } as never);
  if (error) throw new Error(error.message);
  return code;
}

type Order = { orderId: string; rentalId: string; unit: string };

/** Out for 10 of its `days` days. */
async function rented(
  opts: {
    price?: Price;
    days?: number;
    coupon?: number;
    /** Staff's own price for the rental (baht). */
    ownPrice?: number;
    helmet?: boolean;
    paid?: boolean;
  } = {},
): Promise<Order> {
  const own = await bikeAt(opts.price ?? perDay(300));
  const start = new Date(Date.now() - 10 * DAY - 3_600_000);
  const end = new Date(start.getTime() + (opts.days ?? 20) * DAY);
  const lines: { productId: string; start: Date; end: Date; quantity: number; parent?: number }[] = [
    { productId: own.product, start, end, quantity: 1 },
  ];
  if (opts.helmet) {
    const hat = await gear(shop);
    await priced(hat, perDay(50));
    lines.push({ productId: hat, start, end, quantity: 1, parent: 0 });
  }
  const made = await bookAsStaff(owner() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: await customer(shop),
    lines,
    ...(opts.coupon ? { couponCode: await coupon(opts.coupon) } : {}),
    ...(opts.ownPrice
      ? { priceChanges: [{ line: 0, amount: BigInt(thb(opts.ownPrice)), reason: "Regular" }] }
      : {}),
    idempotencyKey: randomUUID(),
  });
  if (!made.ok) throw new Error(`book: ${JSON.stringify(made)}`);
  const orderId = made.booking_id;
  if (opts.paid) {
    const owed = Number(
      sqlValue(
        `select sum(total) from platform.order_charges where order_id = '${orderId}' and status <> 'void' and (due_at is null or due_at <= now());`,
      ),
    );
    const { data, error } = await owner().rpc("record_payment", {
      p_tenant_id: shop.id,
      p_payment: { order_id: orderId, amount: owed, method: "cash", kind: "payment", idempotency_key: randomUUID() },
    } as never);
    expect(error).toBeNull();
    expect(data).toMatchObject({ ok: true });
  }
  const picked = await owner().rpc("pick_up", { p_tenant_id: shop.id, p_order_id: orderId } as never);
  expect(picked.data, JSON.stringify(picked)).toMatchObject({ ok: true });
  const moved = sql(`update platform.rentals set picked_up_at = starts_at where order_id = '${orderId}';`);
  if (moved.failed) throw new Error(moved.failed);
  return { orderId, rentalId: made.lines[0]!.rental_ids[0]!, unit: own.unit };
}

async function ctxOf(orderId: string) {
  const ctx = await changeContext(owner() as never, shop.id, orderId);
  if (!("db" in ctx)) throw new Error(`context: ${JSON.stringify(ctx)}`);
  return ctx;
}
const nowByDb = () =>
  new Date(Number(sqlValue("select floor(extract(epoch from clock_timestamp()) * 1000)::bigint;")));

async function swapOf(o: Order, to: Price, choice: Partial<SwapChoice> = {}): Promise<Case> {
  const next = await bikeAt(to);
  const at = nowByDb();
  const built = await swapFor({ ...(await ctxOf(o.orderId)), now: at }, o.rentalId, at, {
    unitId: next.unit,
    option: "remainder",
    leftover: "credit",
    repair: false,
    ...choice,
  });
  if (!built.ok) throw new Error(`swapFor: ${JSON.stringify(built)}`);
  return {
    fn: "swap_rental_unit",
    orderId: o.orderId,
    rentalId: o.rentalId,
    units: [o.unit, next.unit],
    request: { ...built.request, priced_at: at.toISOString() },
  };
}
async function earlyOf(
  o: Order,
  leftover: "credit" | "refund" | "no_charge" = "credit",
  choice?: "keep" | "recalculate",
): Promise<Case> {
  const at = nowByDb();
  const built = await earlyReturnFor(
    { ...(await ctxOf(o.orderId)), now: at },
    o.rentalId,
    at,
    leftover,
    ...((choice ? [choice] : []) as []),
  );
  if (!built.ok) throw new Error(`earlyReturnFor: ${JSON.stringify(built)}`);
  return {
    fn: "return_early",
    orderId: o.orderId,
    rentalId: o.rentalId,
    units: [o.unit],
    request: { ...built.request, priced_at: at.toISOString() },
  };
}

// ---------------------------------------------------------------------- cases

const ok = (left: Left) => expect(left.answer, JSON.stringify(left.answer)).toMatchObject({ ok: true });

describe("a swap: the same money by the function of before, the one in force, and the one in force with both readings", () => {
  it.each<[string, Parameters<typeof rented>[0], number, Partial<SwapChoice>, number]>([
    ["dearer, ฿300 to ฿500 (9 × ฿200)", {}, 500, {}, 1_800],
    ["dearer, paid", { paid: true }, 500, {}, 1_800],
    ["cheaper, ฿300 to ฿200, the rest a credit (9 × −฿100), paid", { paid: true }, 200, {}, -900],
    ["cheaper, the rest refunded", { paid: true }, 200, { leftover: "refund" }, -900],
    ["no extra charge", { paid: true }, 500, { option: "no_charge" }, 0],
    ["staff's own amount, ฿123", {}, 500, { option: "manual", manualExtra: thb(123), manualReason: "Agreed" }, 123],
    ["the old bike into repair", { paid: true }, 500, { repair: true }, 1_800],
  ])("%s", async (_what, opts, to, choice, extra) => {
    const left = same(await swapOf(await rented(opts), perDay(to), choice));
    ok(left);
    expect(billed(left, "swap")).toBe(thb(extra));
  });

  // Not here: a price of staff's own. Since 20270101004000 it ends with the old
  // bike on a swap to another model, so the function of before refuses the
  // app's request (typed-price-swap.test.ts has it).
  it("a coupon of 10%, a helmet beside the bike, and a part of the price by the day", async () => {
    for (const [opts, choice] of [
      [{ coupon: 10 }, {}],
      [{ coupon: 10, paid: true }, { leftover: "refund" }],
      [{ helmet: true, paid: true }, {}],
      [{}, { option: "prorated" }],
    ] as [Parameters<typeof rented>[0], Partial<SwapChoice>][]) {
      const left = same(await swapOf(await rented(opts), perDay(500), choice));
      ok(left);
      expect(billed(left, "swap"), JSON.stringify([opts, choice])).toBeGreaterThan(0);
    }
  });

  it("the same price: nothing billed, as before", async () => {
    const left = same(await swapOf(await rented({ paid: true }), perDay(300)));
    ok(left);
    expect(billed(left, "swap")).toBe(0);
  });

  it("a long rental billed by the month: the later months replaced, dearer and cheaper", async () => {
    for (const to of [9_000, 3_000]) {
      const c = await swapOf(await rented({ price: perMonth(6_000), days: 75, paid: true }), perMonth(to));
      expect((c.request.replace as unknown[]).length).toBeGreaterThan(0);
      const left = same(c);
      ok(left);
      expect(billed(left, "period")).toBeGreaterThan(0);
    }
  });
});

describe("an early return: the same money, three ways", () => {
  it.each<[string, Parameters<typeof rented>[0], "credit" | "refund" | "no_charge", number]>([
    ["the 9 days left a credit (9 × ฿300)", {}, "credit", -2_700],
    ["the same, paid", { paid: true }, "credit", -2_700],
    ["refunded", { paid: true }, "refund", -2_700],
    ["the shop keeps it", { paid: true }, "no_charge", 0],
    ["a coupon of 10%", { coupon: 10, paid: true }, "credit", -2_430],
    ["a helmet beside it (9 × ฿350)", { helmet: true, paid: true }, "refund", -3_150],
  ])("%s", async (_what, opts, leftover, credit) => {
    const left = same(await earlyOf(await rented(opts), leftover));
    ok(left);
    expect(billed(left, "early_return")).toBe(thb(credit));
  });

  it("a price of staff's own, kept and worked out again; a long rental billed by the month", async () => {
    for (const choice of ["keep", "recalculate"] as const)
      ok(same(await earlyOf(await rented({ ownPrice: 5_000, paid: true }), "credit", choice)));
    ok(same(await earlyOf(await rented({ price: perMonth(6_000), days: 75, paid: true }))));
  });
});

describe("a call that is refused or raised is so in the same words, three ways", () => {
  it("a swap: stale, in the future, the same bike, a bike of no shop, not on the order, a wrong charge, an unknown key", async () => {
    const c = await swapOf(await rented(), perDay(500));
    const again = (more: Record<string, unknown>, rentalId = c.rentalId) =>
      same({ ...c, rentalId, request: { ...c.request, ...more } }).answer;
    const old = new Date(Date.now() - 31 * 60_000).toISOString();
    const ahead = new Date(Date.now() + 10 * 60_000).toISOString();
    expect(again({ at: ahead, priced_at: ahead })).toEqual({ ok: false, reason: "in_the_future" });
    expect(again({ at: old, priced_at: old })).toEqual({ ok: false, reason: "stale_price" });
    expect(again({ unit_id: c.units[0] })).toMatchObject({ ok: false });
    expect(again({ unit_id: randomUUID() })).toMatchObject({ ok: false });
    expect(again({}, randomUUID())).toEqual({ ok: false, reason: "not_found" });
    expect(again({ charge: { ...(c.request.charge as object), total: 1 } })).toMatchObject({ raised: expect.stringMatching(/^22023 /) });
    expect(again({ nonsense: 1 })).toEqual({ raised: "22023 invalid_request" });
    expect(again({ charge: null })).toHaveProperty("raised");
  });

  it("an early return: stale, in the future, not on the order, a wrong charge, a choice nobody asked for, an unknown key", async () => {
    const c = await earlyOf(await rented());
    const again = (more: Record<string, unknown>, rentalId = c.rentalId) =>
      same({ ...c, rentalId, request: { ...c.request, ...more } }).answer;
    const old = new Date(Date.now() - 31 * 60_000).toISOString();
    const ahead = new Date(Date.now() + 10 * 60_000).toISOString();
    expect(again({ returned_at: ahead, priced_at: ahead })).toEqual({ ok: false, reason: "in_the_future" });
    expect(again({ returned_at: old, priced_at: old })).toEqual({ ok: false, reason: "stale_price" });
    expect(again({}, randomUUID())).toEqual({ ok: false, reason: "not_found" });
    expect(again({ charge: { ...(c.request.charge as object), total: 1 } })).toMatchObject({ raised: expect.stringMatching(/^22023 /) });
    expect(again({ price_change: "keep" })).toEqual({ raised: "22023 invalid_request" });
    expect(again({ nonsense: 1 })).toEqual({ raised: "22023 invalid_request" });
  });
});

/**
 * The staff test site can run a new app on old functions until "push to
 * staging": every call that sends a reading is then refused, nothing written.
 */
it("the reverse mix: the functions of before refuse the new keys, invalid_request, with nothing written", async () => {
  for (const [c, readings] of [
    [await swapOf(await rented(), perDay(500)), { check_in: km(1) }],
    [await swapOf(await rented(), perDay(500)), { check_out: km(1) }],
    [await earlyOf(await rented()), { check_in: km(1) }],
  ] as const) {
    const [before] = compared({ ...c, request: { ...c.request, ...readings } }, {});
    expect(before.answer).toEqual({ raised: "22023 invalid_request" });
    expect(before.audit.map((e) => e.action)).not.toContain("swap");
    expect(before.audit.map((e) => e.action)).not.toContain("return_early");
  }
});
