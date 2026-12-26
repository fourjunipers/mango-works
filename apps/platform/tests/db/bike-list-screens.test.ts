/**
 * The bike list through the screens' own way (one-order-page.md, section
 * 20): the REAL server actions against the database. What the list calls
 * free is exactly what the press then takes, for every bike of a made-up
 * fleet; on an order (assignOptions(), then assignUnit()) and on New order
 * (bikesForLines(), then Reserve). And what the window says of the order's
 * own bike, of a colleague who was faster and of the same press sent twice.
 *
 * unit-choices.test.ts holds the function itself to the order functions; this
 * file would also catch the app adding a rule of its own in between.
 * Stand-ins as in new-order-free-count.test.ts.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dataPathEnv } from "@mango/db/testing";
import type { NewOrderDraft } from "@/lib/new-order-draft";
import {
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  NEW_STACK,
  sql,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { cancel, customer, minutes, order, pickUpEnded, runOut, vehicle } from "./order-status";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

const state = vi.hoisted(() => ({
  userId: null as string | null,
  ownClient: null as unknown,
  membership: null as unknown,
}));
vi.mock("@mango/db/auth/server", async () => {
  const { checkedTestSession: session } = await import("@mango/db/testing");
  return { getSessionUser: async () => (state.userId ? session(state.userId) : null) };
});
vi.mock("@mango/db/platform-server", async (original) =>
  process.env.MW_DB_STACK === "new"
    ? await original()
    : { createClient: async () => state.ownClient },
);
vi.mock("@/lib/session", async (original) => ({
  ...(await original<typeof import("@/lib/session")>()),
  requireMembership: async () => ({ membership: state.membership }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

const SLUG = "bike-list";
const DAY = 24 * 60;
let shop: TestTenant;
/** One reading of the clock for the whole file. */
const now = Date.now() - (Date.now() % (15 * 60_000));
const at = (n: number) => minutes(n, now);
const FROM = 10 * DAY;
const TO = 13 * DAY;

const onOrder = () => import("@/app/[tenant]/orders/[id]/change-actions");
const newOrder = () => import("@/app/[tenant]/new-order/actions");

beforeAll(async () => {
  if (NEW_STACK) for (const [k, v] of Object.entries(dataPathEnv())) vi.stubEnv(k, v);
  shop = await createTenant(SLUG, {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  state.userId = shop.members.staff.id;
  state.ownClient = shop.members.staff.db;
  state.membership = {
    id: randomUUID(),
    role: "staff",
    tenant: {
      id: shop.id, name: "Bike list", slug: SLUG, country: "TH", currency: "THB",
      locale: "th-TH", distanceUnit: "km", timezone: "Asia/Bangkok",
    },
  };
  const { error } = await shop.members.owner.db.rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: { deposit_mode: "none", coupons_enabled: false } as never,
  });
  if (error) throw new Error(error.message);
}, 180_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await deleteTenant(shop);
});

function run(statements: string) {
  const { failed } = sql(statements);
  if (failed) throw new Error(failed);
}
async function model(count: number) {
  const made = await vehicle(shop, count);
  const { error } = await shop.members.owner.db.rpc("save_product_pricing", {
    p_product_id: made.id,
    p_settings: { pricing_method: "per_period", price_amount: 30_000, price_period: "day" } as never,
  });
  if (error) throw new Error(error.message);
  return made;
}
const booked = (product: string, from: number, to: number, unit?: string) =>
  order(shop, [{ product, from: at(from), to: at(to), ...(unit ? { unit } : {}) }]);
const numberOf = (id: string) =>
  Number(sqlValue(`select number from platform.orders where id = '${id}';`));
const workshop = (unit: string, from: number, to: number) =>
  run(
    `insert into platform.unit_blocks (tenant_id, unit_id, kind, period) values ('${shop.id}', '${unit}', 'downtime', tstzrange('${at(from).toISOString()}', '${at(to).toISOString()}', '[)'));`,
  );
const status = (unit: string, to: string) =>
  run(`update platform.units set status = '${to}' where id = '${unit}';`);
const bikeOf = (rental: string) =>
  sqlValue(
    `select b.unit_id from platform.unit_blocks b join platform.reservations r on r.id = b.reservation_id
     where r.rental_id = '${rental}' and r.state in ('held', 'reserved', 'out');`,
  );

async function listOf(orderId: string, rentalId: string) {
  const list = await (await onOrder()).assignOptions(SLUG, orderId, rentalId);
  if (!list.ok) throw new Error(JSON.stringify(list));
  return list;
}
async function listFor(product: string, from = FROM, to = TO) {
  const answers = await (await newOrder()).bikesForLines(SLUG, shop.locationId, [
    { productId: product, pickupAt: at(from).toISOString(), returnAt: at(to).toISOString() },
  ]);
  const list = answers?.[0];
  if (!list?.ok) throw new Error(JSON.stringify(answers));
  return list.bikes;
}
async function reserve(product: string, unitId: string) {
  const draft: NewOrderDraft = {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: await customer(shop),
    notes: null,
    couponCode: null,
    lines: [
      {
        productId: product,
        pickupAt: at(FROM).toISOString(),
        returnAt: at(TO).toISOString(),
        quantity: 1,
        unitId,
        parent: null,
      },
    ],
  };
  const { priceDraft, placeOrder } = await newOrder();
  const shown = await priceDraft(SLUG, draft);
  if (!shown.ok) throw new Error(JSON.stringify(shown));
  return placeOrder(SLUG, draft, "reserve", randomUUID(), shown.priced);
}

/** The fleet of section 20.2: one bike for every row. */
async function fleet() {
  const m = await model(8);
  // The eighth is plainly free, like the first.
  const [free, other, late, repair, stay, ranOut, touching] = m.units;
  const kept = await booked(m.id, 11 * DAY, 12 * DAY, other);
  const out = await booked(m.id, -3 * DAY, -1 * DAY, late);
  expect((await pickUpEnded(shop.members.staff.db, shop, out.orderId)).data).toMatchObject({ ok: true });
  status(repair, "maintenance");
  workshop(stay, 9 * DAY, 11 * DAY);
  const hold = await order(shop, [{ product: m.id, from: at(FROM), to: at(TO), unit: ranOut }], {
    action: "hold",
  });
  runOut(hold.orderId);
  await booked(m.id, TO, TO + DAY, touching);
  return { m, free, other, late, repair, stay, ranOut, kept, out };
}

describe("free in the list is exactly what the press takes", () => {
  it("on an order: every bike of the fleet, through assignOptions() and assignUnit()", async () => {
    const f = await fleet();
    const mine = await booked(f.m.id, FROM, TO, f.free);
    const rental = mine.rentalIds[0];
    const list = await listOf(mine.orderId, rental);
    expect(list.bikes).toHaveLength(8);
    expect(list.bikes.filter((b) => !b.free)).toHaveLength(4);
    const { assignUnit } = await onOrder();
    for (const bike of list.bikes) {
      const answer = await assignUnit(SLUG, mine.orderId, rental, bike.unitId);
      expect(answer.ok, `${bike.name} ${JSON.stringify(bike.kept)}`).toBe(bike.free);
      if (!answer.ok) expect(answer.refusal.reason).toBe("unit_taken");
      else expect(bikeOf(rental)).toBe(bike.unitId);
      // The order's own bike again: each is tried from the same start.
      expect((await assignUnit(SLUG, mine.orderId, rental, f.free)).ok).toBe(true);
    }
  });

  it("New order: every bike of the fleet, through bikesForLines() and Reserve; each with its reason", async () => {
    const f = await fleet();
    const bikes = await listFor(f.m.id);
    expect(bikes).toHaveLength(8);
    const why = (unit: string) => bikes.find((b) => b.unitId === unit)!.kept;
    expect(why(f.other)).toMatchObject({ what: "order", orderId: f.kept.orderId, number: numberOf(f.kept.orderId) });
    expect(why(f.late)).toMatchObject({ what: "late", orderId: f.out.orderId, number: numberOf(f.out.orderId) });
    expect(why(f.repair)).toEqual({ what: "workshop", until: null });
    expect(Date.parse((why(f.stay) as { until: string }).until)).toBe(at(11 * DAY).getTime());
    for (const unit of [f.free, f.ranOut]) expect(why(unit)).toBeNull();
    for (const bike of bikes) {
      const answer = await reserve(f.m.id, bike.unitId);
      expect(answer.ok, `${bike.name} ${JSON.stringify(bike.kept)}`).toBe(bike.free);
      if (answer.ok) await cancel(shop.members.staff.db, shop, answer.orderId);
      else expect(answer.refusal.reason).toBe("unit_taken");
    }
  });
});

describe("the order's own bike", () => {
  it("in the workshop: it keeps its row, and the window says so; lost: no row, and its plate for the line on top", async () => {
    const m = await model(2);
    const mine = await booked(m.id, FROM, TO, m.units[0]);
    status(m.units[0], "maintenance");
    const inShop = await listOf(mine.orderId, mine.rentalIds[0]);
    expect(inShop).toMatchObject({ inWorkshop: true, gone: null, noBike: false });
    expect(inShop.bikes.find((b) => b.current)?.unitId).toBe(m.units[0]);
    status(m.units[0], "lost");
    const lost = await listOf(mine.orderId, mine.rentalIds[0]);
    expect(lost.gone).toBe(sqlValue(`select plate from platform.units where id = '${m.units[0]}';`));
    expect(lost.bikes.map((b) => b.unitId)).toEqual([m.units[1]]);
    expect((await (await onOrder()).assignUnit(SLUG, mine.orderId, mine.rentalIds[0], m.units[1])).ok).toBe(true);
    expect(await listOf(mine.orderId, mine.rentalIds[0])).toMatchObject({ gone: null });
  });
});

describe("two people at once, and a press sent twice", () => {
  it("somebody was faster: refused, and the list read again names the order that took it", async () => {
    const m = await model(2);
    const mine = await booked(m.id, FROM, TO, m.units[0]);
    const before = await listOf(mine.orderId, mine.rentalIds[0]);
    expect(before.bikes.every((b) => b.free)).toBe(true);
    const theirs = await booked(m.id, FROM, TO, m.units[1]);
    expect(await (await onOrder()).assignUnit(SLUG, mine.orderId, mine.rentalIds[0], m.units[1])).toMatchObject({
      ok: false,
      refusal: { reason: "unit_taken" },
    });
    const after = await listOf(mine.orderId, mine.rentalIds[0]);
    expect(after.bikes.find((b) => b.unitId === m.units[1])?.kept).toMatchObject({
      what: "order",
      number: numberOf(theirs.orderId),
    });
    expect(bikeOf(mine.rentalIds[0])).toBe(m.units[0]);
  });

  it("the same press again after a lost answer: taken, nothing changes, one line in the history", async () => {
    const m = await model(2);
    const mine = await booked(m.id, FROM, TO, m.units[0]);
    const { assignUnit } = await onOrder();
    const lines = () =>
      Number(
        sqlValue(
          `select count(*) from platform.audit_events where tenant_id = '${shop.id}' and entity_id = '${mine.orderId}' and action = 'assign';`,
        ),
      );
    const start = lines();
    for (let i = 0; i < 2; i++)
      expect((await assignUnit(SLUG, mine.orderId, mine.rentalIds[0], m.units[1])).ok).toBe(true);
    expect(bikeOf(mine.rentalIds[0])).toBe(m.units[1]);
    expect(lines() - start).toBe(1);
  });
});
