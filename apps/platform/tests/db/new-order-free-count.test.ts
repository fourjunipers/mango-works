/**
 * The free count of New order and of a saved order (one-order-page.md, part
 * C), through the REAL actions and reads against the database: what the
 * screen says is what Reserve then does.
 *
 * - A draft that names its vehicle is refused by create_order() (the bug:
 *   "Save as draft" sent it); placeOrder() leaves it out, and saves.
 * - One vehicle, two lines: the second is short; Reserve is refused.
 * - Who has it, by number and until when; in repair; the vehicle chosen.
 * - Overbooking on: saved short, and the order says so until one is set.
 * - A draft refused at Reserve names the order in the way.
 * - Ten lines are counted in one call; the time is printed.
 *
 * Stand-ins as in new-order-place-shape.test.ts. Every case has a model of
 * its own and a week of its own from Monday 2 September 2030.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dataPathEnv } from "@mango/db/testing";
import type { DraftLine, NewOrderDraft } from "@/lib/new-order-draft";
import type { OrderViewRead } from "@/lib/order-view-read";
import {
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  NEW_STACK,
  sql,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { between, cancel, customer, order, pickUp, returnRental, vehicle } from "./order-status";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

const state = vi.hoisted(() => ({
  /** The staff member the stand-in session names, their own client and membership. */
  userId: null as string | null,
  ownClient: null as unknown,
  membership: null as unknown,
}));

// The sign-in helper's answer: the staff member, as getSessionUser() gives it.
vi.mock("@mango/db/auth/server", async () => {
  const { checkedTestSession: session } = await import("@mango/db/testing");
  return {
    getSessionUser: async () => (state.userId ? session(state.userId) : null),
  };
});
// Supabase only (switch off): the user's own client, as the request's
// cookies would give it. On the new stack the real factory runs.
vi.mock("@mango/db/platform-server", async (original) =>
  process.env.MW_DB_STACK === "new"
    ? await original()
    : { createClient: async () => state.ownClient },
);
// The membership the request's session would give (staff of this shop).
vi.mock("@/lib/session", async (original) => ({
  ...(await original<typeof import("@/lib/session")>()),
  requireMembership: async () => ({ membership: state.membership }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

let shop: TestTenant;
const DAY = 86_400_000;
const owner = () => shop.members.owner.db;

beforeAll(async () => {
  if (NEW_STACK) {
    for (const [k, v] of Object.entries(dataPathEnv())) vi.stubEnv(k, v);
  }
  shop = await createTenant("free-count", {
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
      id: shop.id,
      name: "Free count",
      slug: "free-count",
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      distanceUnit: "km",
      timezone: "Asia/Bangkok",
    },
  };
  const { error } = await owner().rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: { deposit_mode: "none", coupons_enabled: false } as never,
  });
  if (error) throw new Error(error.message);
}, 120_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await deleteTenant(shop);
});

/** 10:00 Bangkok on Monday 2 September 2030. */
const W0 = Date.parse("2030-09-02T03:00:00Z");
let weeks = 0;
const at = (n: number, d: number) => new Date(W0 + (7 * n + d) * DAY);

const newOrder = () => import("@/app/[tenant]/new-order/actions");
const SLUG = "free-count";

/** A model with `count` vehicles at ฿300 a day, and a week of its own. */
async function model(count: number, buffers: { before?: number; after?: number } = {}) {
  const made = await vehicle(shop, count, buffers);
  const priced = await owner().rpc("save_product_pricing", {
    p_product_id: made.id,
    p_settings: { pricing_method: "per_period", price_amount: 30_000, price_period: "day" } as never,
  });
  if (priced.error) throw new Error(priced.error.message);
  return { ...made, week: weeks++ };
}
type Model = { id: string; units: string[]; week: number };

const line = (m: Model, from = 0, to = 2, over: Partial<DraftLine> = {}): DraftLine => ({
  productId: m.id,
  pickupAt: at(m.week, from).toISOString(),
  returnAt: at(m.week, to).toISOString(),
  quantity: 1,
  unitId: null,
  parent: null,
  ...over,
});
const count = async (lines: DraftLine[]) => {
  const answer = await (await newOrder()).freeForLines(SLUG, shop.locationId, lines, lines[0]);
  if (!answer) throw new Error("not counted");
  return answer;
};
async function place(lines: DraftLine[], how: "hold" | "draft" | "reserve") {
  const draft: NewOrderDraft = {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: await customer(shop),
    notes: null,
    couponCode: null,
    lines,
  };
  const { priceDraft, placeOrder } = await newOrder();
  const shown = await priceDraft(SLUG, draft);
  if (!shown.ok) throw new Error(JSON.stringify(shown));
  return placeOrder(SLUG, draft, how, randomUUID(), shown.priced);
}
const booked = (m: Model, from: number, to: number, unit?: string) =>
  order(shop, [
    { product: m.id, from: at(m.week, from), to: at(m.week, to), ...(unit ? { unit } : {}) },
  ]);
const numberOf = (orderId: string) =>
  Number(sqlValue(`select number from platform.orders where id = '${orderId}';`));
const overbooking = (on: boolean) =>
  sql(`update platform.tenants set allow_overbooking = ${on} where id = '${shop.id}';`);
const placedId = (a: Awaited<ReturnType<typeof place>>) => {
  if (!a.ok) throw new Error(JSON.stringify(a));
  return a.orderId;
};
/** What the order page reads of a saved order. */
async function saved(orderId: string) {
  const { readOrderView } = await import("@/lib/order-data");
  const { readSavedCounts } = await import("@/lib/saved-counts-data");
  const read = (await readOrderView(shop.id, orderId)) as OrderViewRead;
  return readSavedCounts(shop.id, read);
}

describe("Save as draft with a vehicle chosen", () => {
  it("create_order() refuses a draft that names it: invalid_request (the bug, seen on the database)", async () => {
    const m = await model(1);
    await expect(
      order(shop, [{ product: m.id, from: at(m.week, 0), to: at(m.week, 2), unit: m.units[0] }], {
        action: "draft",
      }),
    ).rejects.toThrow("invalid_request");
  });
  it("placeOrder() leaves it out: saved, and it holds nothing", async () => {
    const m = await model(1);
    const id = placedId(await place([line(m, 0, 2, { unitId: m.units[0] })], "draft"));
    expect((await count([line(m)])).lines[0]).toMatchObject({ free: 1, short: 0 });
    expect(await saved(id)).toMatchObject([{ waiting: 0, name: null, line: { free: 1, short: 0 } }]);
  });
});

describe("what the lines say is what Reserve does", () => {
  it("one vehicle, two lines: the second is short, and Reserve is refused", async () => {
    const m = await model(1);
    const lines = [line(m), line(m)];
    expect(await count(lines)).toMatchObject({
      overbooking: false,
      lines: [
        { free: 1, short: 0 },
        { free: 0, short: 1, own: true },
      ],
      next: { [m.id]: 0 },
    });
    expect(await place(lines, "reserve")).toMatchObject({
      ok: false,
      refusal: { reason: "unavailable" },
    });
    placedId(await place(lines.slice(0, 1), "reserve"));
  });

  it("taken: the order that has it, by number, until its return; free again after it", async () => {
    const m = await model(1);
    const other = await booked(m, 0, 2);
    const c = await count([line(m, 1, 3), line(m, 4, 5)]);
    expect(c.lines).toMatchObject([
      {
        free: 0,
        short: 1,
        own: false,
        reasons: [{ kind: "order", number: numberOf(other.orderId), late: false, several: false }],
      },
      { free: 1, short: 0 },
    ]);
    expect(Date.parse(String(c.lines[0]!.reasons[0].until))).toBe(at(m.week, 2).getTime());
    expect(await place([line(m, 1, 3)], "reserve")).toMatchObject({
      ok: false,
      refusal: { reason: "unavailable" },
      overlap: { number: numberOf(other.orderId) },
    });
    placedId(await place([line(m, 4, 5)], "reserve"));
  });

  it("the vehicle chosen is taken, another is free: said at the line; chosen twice as well", async () => {
    const m = await model(2);
    const other = await booked(m, 0, 2, m.units[0]);
    const named = line(m, 0, 2, { unitId: m.units[0] });
    expect((await count([named])).lines[0]).toMatchObject({
      taken: true,
      reasons: [{ number: numberOf(other.orderId) }],
    });
    expect(await place([named], "reserve")).toMatchObject({
      ok: false,
      refusal: { reason: "unit_taken" },
    });
    const spare = line(m, 0, 2, { unitId: m.units[1] });
    expect((await count([spare, spare])).lines).toMatchObject([
      { taken: false, short: 0 },
      { taken: true, own: true },
    ]);
    placedId(await place([spare], "reserve"));
  });

  it("in repair: for good, and for some days", async () => {
    const m = await model(2);
    sql(`update platform.units set status = 'maintenance' where id = '${m.units[0]}';`);
    sql(`insert into platform.unit_blocks (tenant_id, unit_id, kind, period)
         values ('${shop.id}', '${m.units[1]}', 'downtime',
           tstzrange('${at(m.week, 0).toISOString()}', '${at(m.week, 1).toISOString()}', '[)'));`);
    const c = await count([line(m, 0, 2), line(m, 3, 4)]);
    expect(c.lines[0]).toMatchObject({ free: 0, short: 1, reasons: [{ kind: "repair", count: 2 }] });
    expect(Date.parse(String(c.lines[0]!.reasons[0].until))).toBe(at(m.week, 1).getTime());
    expect(c.lines[1]).toMatchObject({ free: 1, short: 0 });
  });
});

// The time between two rentals: today it binds staff; "MW Online Booking
// Rules" (20270101003410) takes it away for them. Each case holds on both:
// what the line says of the vehicle chosen is what Reserve then does.
describe("the vehicle chosen, and the time between rentals", () => {
  const agree = async (lines: DraftLine[], i = 0) => {
    const said = (await count(lines)).lines[i];
    const answer = await place(lines, "reserve");
    expect({ taken: said?.taken, answer }).toMatchObject({ taken: !answer.ok });
    return said;
  };
  const chosen = (m: Model, from: number, to: number) => line(m, from, to, { unitId: m.units[0] });

  it("back at 10:00 and kept a day: chosen from that evening", async () => {
    const m = await model(2, { after: 1440 });
    const other = await booked(m, 0, 2, m.units[0]);
    const said = await agree([chosen(m, 2.5, 3.5)]);
    if (said?.taken) {
      expect(said.reasons).toMatchObject([{ number: numberOf(other.orderId), between: "after" }]);
      expect(Date.parse(String(said.reasons[0].until))).toBe(at(m.week, 3).getTime());
    }
  });
  it("its next rental starts too soon after this one; and time before", async () => {
    const m = await model(2, { after: 1440 });
    await booked(m, 3, 4, m.units[0]);
    await agree([chosen(m, 1, 2.5)]);
    const n = await model(2, { before: 1440 });
    await booked(n, 0, 2, n.units[0]);
    await agree([chosen(n, 2.5, 3.5)]);
  });
  it("time enough: free", async () => {
    const m = await model(2, { after: 1440 });
    await booked(m, 0, 2, m.units[0]);
    expect(await agree([chosen(m, 3, 4)])).toMatchObject({ taken: false, short: 0 });
  });
  it("twice on one order with too little time between", async () => {
    const m = await model(2, { after: 1440 });
    await agree([chosen(m, 0, 2), chosen(m, 2.5, 3.5)], 1);
  });
  it("brought back early, its time after still running", async () => {
    const m = await model(2, { after: 1440 });
    const { start, end } = between(-2 * 1440, 1440);
    const other = await order(shop, [{ product: m.id, from: start, to: end, unit: m.units[0] }]);
    const db = shop.members.staff.db;
    expect(await pickUp(db, shop, other.orderId)).toMatchObject({ data: { ok: true } });
    expect(await returnRental(db, shop, other.orderId, other.rentalIds[0])).toMatchObject({ data: { ok: true } });
    const hour = 3_600_000;
    const from = (Math.floor(Date.now() / hour) + 2) * hour;
    await agree([
      {
        ...chosen(m, 0, 1),
        pickupAt: new Date(from).toISOString(),
        returnAt: new Date(from + 48 * hour).toISOString(),
      },
    ]);
  });
});

describe("a hold", () => {
  it("is named until it runs out, not until the return", async () => {
    const m = await model(1);
    const id = placedId(await place([line(m)], "hold"));
    const ends = Date.parse(
      String(sqlValue(`select to_char(hold_expires_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') from platform.reservations where booking_id = '${id}';`)),
    );
    const [reason] = (await count([line(m)])).lines[0]!.reasons;
    expect(reason).toMatchObject({ kind: "order", number: numberOf(id) });
    expect(Math.abs(Date.parse(String(reason.until)) - ends)).toBeLessThan(2);
    expect(reason).toHaveProperty("hold.asOf");
  });
});

describe("a saved order", () => {
  it("a draft: each line's count now; refused at Reserve, the order in the way is named", async () => {
    const m = await model(1);
    const id = placedId(await place([line(m)], "draft"));
    const other = await booked(m, 0, 2);
    expect(await saved(id)).toMatchObject([
      { waiting: 0, line: { free: 0, short: 1, reasons: [{ number: numberOf(other.orderId) }] } },
    ]);
    const { previewReserve, reserveOrHold } = await import(
      "@/app/[tenant]/orders/[id]/change-actions"
    );
    const shown = await previewReserve(SLUG, id);
    if (!shown.ok) throw new Error(JSON.stringify(shown));
    const { total, was, couponOff, seen } = shown;
    expect(
      await reserveOrHold(SLUG, id, "reserve", shown.pricedAs, { total, was, couponOff, seen }),
    ).toMatchObject({
      ok: false,
      refusal: { reason: "unavailable" },
      overlap: { orderId: other.orderId, number: numberOf(other.orderId) },
    });
  });

  it("overbooking on: saved short; the order says so until one is free, and then that one is", async () => {
    const m = await model(1);
    const other = await booked(m, 0, 2);
    overbooking(true);
    try {
      expect(await count([line(m)])).toMatchObject({ overbooking: true, lines: [{ short: 1 }] });
      const id = placedId(await place([line(m)], "reserve"));
      expect(await saved(id)).toMatchObject([
        { waiting: 1, line: { free: 0, short: 1, reasons: [{ number: numberOf(other.orderId) }] } },
      ]);
      // An order that is not short has nothing to say.
      expect(await saved(other.orderId)).toEqual([]);
      await cancel(shop.members.staff.db, shop, other.orderId, "shop", "shop_request");
      expect(await saved(id)).toMatchObject([{ waiting: 1, line: { free: 1, short: 0 } }]);
    } finally {
      overbooking(false);
    }
  });
});

describe("ten lines", () => {
  it("one count, its time printed", async () => {
    const week = weeks++;
    const models: Model[] = [];
    for (let i = 0; i < 10; i++) models.push({ ...(await vehicle(shop, 3)), week });
    const lines = models.map((m) => line(m));
    await count(lines);
    const timed = async (check: (c: Awaited<ReturnType<typeof count>>) => void) => {
      const times: number[] = [];
      for (let i = 0; i < 10; i++) {
        const start = performance.now();
        const c = await count(lines);
        times.push(performance.now() - start);
        check(c);
      }
      times.sort((a, b) => a - b);
      return `${times[5].toFixed(0)} ms (slowest ${times[9].toFixed(0)})`;
    };
    const free = await timed((c) =>
      expect(c.lines.map((l) => l?.free)).toEqual(lines.map(() => 3)),
    );
    // All ten short: what keeps them is read too.
    for (const m of models)
      await order(
        shop,
        m.units.map((unit) => ({ product: m.id, from: at(week, 0), to: at(week, 2), unit })),
      );
    const short = await timed((c) =>
      expect(c.lines.every((l) => l?.short === 1 && l.reasons.length === 1)).toBe(true),
    );
    console.log(`10 lines: free ${free}; all short, with who has them: ${short}`);
  });
});
