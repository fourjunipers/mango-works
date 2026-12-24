/**
 * "Add customer" on the order page, through the REAL action
 * (addOrderCustomer()), against the database: an order saved without a
 * customer gets one and can be picked up; one with a customer is never
 * changed; and what the customer changes about the price (nothing) and the
 * coupon (its use moves to them, counted under the coupon's limit).
 *
 * Stand-ins as in new-order-place-shape.test.ts: the session and, on
 * Supabase, the member's own client.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dataPathEnv } from "@mango/db/testing";
import { changeContext, repriceBooking } from "@/lib/order-changes";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { deleteCustomer } from "./customer-delete";
import { mergeInto, person } from "./customer-merge";
import {
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  NEW_STACK,
  sql,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { customer, minutes, vehicle } from "./order-status";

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

let shop: TestTenant;
const thb = (baht: number) => baht * 100;
const SLUG = "add-customer";
type Who = keyof TestTenant["members"];

function signedInAs(role: Who) {
  state.userId = shop.members[role].id;
  state.ownClient = shop.members[role].db;
  state.membership = {
    id: randomUUID(),
    role,
    tenant: {
      id: shop.id,
      name: "Add customer",
      slug: SLUG,
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      distanceUnit: "km",
      timezone: "Asia/Bangkok",
    },
  };
}

beforeAll(async () => {
  if (NEW_STACK) for (const [k, v] of Object.entries(dataPathEnv())) vi.stubEnv(k, v);
  shop = await createTenant(SLUG, {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  signedInAs("staff");
  // Customers with a completed rental get 10% off.
  const { error } = await shop.members.owner.db.rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: {
      deposit_mode: "none",
      coupons_enabled: true,
      returning_enabled: true,
      returning_percent_bp: 1000,
      returning_rentals_needed: 1,
    } as never,
  });
  if (error) throw new Error(error.message);
}, 120_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await deleteTenant(shop);
});

type Answer = { ok: boolean; reason?: string } & Record<string, unknown>;
async function call(fn: string, args: Record<string, unknown>, who: Who = "staff"): Promise<Answer> {
  const { data, error } = await shop.members[who].db.rpc(
    fn as never,
    { p_tenant_id: shop.id, ...args } as never,
  );
  if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
  return data as unknown as Answer;
}
const add = async (orderId: string, customerId: string) => {
  const { addOrderCustomer } = await import("@/app/[tenant]/orders/[id]/customer-actions");
  return addOrderCustomer(SLUG, orderId, customerId);
};
const refusal = (reason: string) => ({ ok: false, refusal: { reason } });

/** A bike of its own at ฿300 a day. */
async function bike() {
  const own = await vehicle(shop, 1);
  const { error } = await shop.members.owner.db.rpc("save_product_pricing", {
    p_product_id: own.id,
    p_settings: { pricing_method: "per_period", price_amount: thb(300), price_period: "day" } as never,
  });
  if (error) throw new Error(error.message);
  return own.id;
}

/** Two days on a bike of its own (฿600), from an hour ago: ready to be picked up. */
async function made(
  how: "hold" | "draft" | "reserve",
  o: { who?: string | null; coupon?: string } = {},
) {
  const start = minutes(-60);
  const saved = await bookAsStaff(shop.members.staff.db as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: o.who ?? null,
    ...(o.coupon ? { couponCode: o.coupon } : {}),
    ...(how === "hold" ? { hold: true } : how === "draft" ? { draft: true } : {}),
    lines: [
      { productId: await bike(), quantity: 1, start, end: new Date(start.getTime() + 2 * 86_400_000) },
    ],
    idempotencyKey: randomUUID(),
  });
  if (!saved.ok) throw new Error(JSON.stringify(saved));
  return saved.booking_id;
}

async function coupon(perCustomer: number | null, id?: string, code?: string) {
  const own = code ?? `ADD${Math.random().toString(36).slice(2, 9)}`.toUpperCase();
  const { data, error } = await shop.members.owner.db.rpc("save_coupon", {
    p_tenant_id: shop.id,
    p_coupon: {
      ...(id ? { id } : {}),
      code: own,
      kind: "fixed",
      amount: String(thb(50)),
      channels: ["staff"],
      with_returning_discount: false,
      max_uses_per_customer: perCustomer,
    },
  } as never);
  if (error) throw new Error(error.message);
  return { code: own, id: id ?? (data as unknown as { id: string }).id };
}

/** A customer who picked up and returned a bike once: a returning customer. */
async function returning() {
  const who = await customer(shop);
  const past = await made("reserve", { who });
  expect(await call("pick_up", { p_order_id: past })).toMatchObject({ ok: true });
  sql(`update platform.rentals set picked_up_at = starts_at where order_id = '${past}';`);
  const rental = sqlValue(`select id from platform.rentals where order_id = '${past}';`);
  expect(
    await call("return_rental", { p_order_id: past, p_rental_id: rental, p_request: {} }),
  ).toMatchObject({ ok: true });
  return who;
}

const customerOf = (id: string) =>
  sqlValue(`select coalesce(customer_id::text, 'none') from platform.orders where id = '${id}';`);
const statusOf = (id: string) => sqlValue(`select status from platform.orders where id = '${id}';`);
const totalOf = (id: string) =>
  Number(
    sqlValue(
      `select coalesce(sum(total), 0) from platform.order_charges where order_id = '${id}' and status = 'open';`,
    ),
  );
/** The charges and lines as stored: none added, voided or priced again. */
const moneyRows = (id: string) =>
  sqlValue(`select (select json_agg(c order by c.id) from platform.order_charges c where c.order_id = '${id}')::text
    || (select json_agg(l order by l.id) from platform.order_lines l where l.order_id = '${id}')::text;`);
const saves = (id: string) =>
  Number(
    sqlValue(
      `select count(*) from platform.audit_events where entity = 'bookings' and entity_id = '${id}' and action = 'save';`,
    ),
  );
const useOf = (id: string) =>
  sqlValue(
    `select coalesce(max(coalesce(customer_id::text, 'nobody')), 'no use') from platform.coupon_redemptions where booking_id = '${id}' and released_at is null;`,
  );

async function reserveDraft(orderId: string) {
  const context = async () => {
    const ctx = await changeContext(shop.members.staff.db as never, shop.id, orderId);
    if (!("db" in ctx)) throw new Error(JSON.stringify(ctx));
    return ctx;
  };
  const built = await repriceBooking(await context(), { reserve: true });
  if (!built.ok) return built;
  const { confirmReserve } = await import("@/lib/order-edit-confirm");
  const { pricedAs, total, was, couponOff } = built.repriced;
  const confirmed = await confirmReserve(
    await context(),
    "reserve",
    { pricedAs, total, was, couponOff: couponOff ?? false },
    async (fn, args) => (await call(fn, args)) as never,
  );
  return confirmed.answer;
}

describe("from no customer to picked up", () => {
  it("a hold: confirmed without a customer, refused at pickup, a customer added, picked up", async () => {
    const id = await made("hold");
    expect(await call("confirm_order", { p_order_id: id })).toMatchObject({ ok: true });
    expect(await call("pick_up", { p_order_id: id })).toMatchObject({
      ok: false,
      reason: "blocked",
      blockers: [{ reason: "no_customer" }],
    });
    const who = await customer(shop);
    expect(await add(id, who)).toEqual({ ok: true });
    expect(customerOf(id)).toBe(who);
    expect(await call("pick_up", { p_order_id: id })).toMatchObject({ ok: true });
  });

  it("a hold: the customer added first, then confirmed and picked up", async () => {
    const id = await made("hold");
    const who = await customer(shop);
    expect(await add(id, who)).toEqual({ ok: true });
    expect([customerOf(id), statusOf(id)]).toEqual([who, "new"]);
    expect(await call("confirm_order", { p_order_id: id })).toMatchObject({ ok: true });
    expect(await call("pick_up", { p_order_id: id })).toMatchObject({ ok: true });
  });

  it("a draft: the customer added, reserved, picked up", async () => {
    const id = await made("draft");
    const who = await customer(shop);
    expect(await add(id, who)).toEqual({ ok: true });
    expect(statusOf(id)).toBe("draft");
    expect(await reserveDraft(id)).toMatchObject({ ok: true });
    expect(await call("pick_up", { p_order_id: id })).toMatchObject({ ok: true });
    expect(customerOf(id)).toBe(who);
  });

  it("a hold that ran out: not saved, the order is a draft; pressed again, it is", async () => {
    const id = await made("hold");
    sql(`update platform.reservations set hold_expires_at = now() - interval '1 minute' where booking_id = '${id}';
      update platform.orders set hold_expires_at = now() - interval '1 minute' where id = '${id}';`);
    const who = await customer(shop);
    expect(await add(id, who)).toMatchObject(refusal("hold_expired"));
    expect([customerOf(id), statusOf(id)]).toEqual(["none", "draft"]);
    expect(await add(id, who)).toEqual({ ok: true });
    expect(customerOf(id)).toBe(who);
  });
});

describe("a customer who is there stays", () => {
  it("a colleague added one meanwhile: refused, theirs stays; the same one again is done, written once", async () => {
    const id = await made("reserve");
    const [first, second] = [await customer(shop), await customer(shop)];
    signedInAs("manager");
    expect(await add(id, first)).toEqual({ ok: true });
    signedInAs("staff");
    expect(await add(id, second)).toMatchObject(refusal("customer_there"));
    expect(await add(id, first)).toEqual({ ok: true });
    expect([customerOf(id), saves(id)]).toEqual([first, 1]);
  });

  it("a picked-up order has a customer, who can't be changed", async () => {
    const who = await customer(shop);
    const id = await made("reserve", { who });
    expect(await call("pick_up", { p_order_id: id })).toMatchObject({ ok: true });
    expect(await add(id, await customer(shop))).toMatchObject(refusal("customer_there"));
    expect(customerOf(id)).toBe(who);
  });
});

describe("refused, with nothing written", () => {
  it("a canceled and an archived order without a customer", async () => {
    const id = await made("reserve");
    const who = await customer(shop);
    expect(
      await call("cancel_order", {
        p_order_id: id,
        p_cancelled_by: "shop",
        p_cancel_reason: "shop_request",
      }),
    ).toMatchObject({ ok: true });
    expect(await add(id, who)).toMatchObject(refusal("order_closed"));
    const other = await made("reserve");
    sql(`update platform.orders set status = 'archived' where id = '${other}';`);
    expect(await add(other, who)).toMatchObject(refusal("order_closed"));
    expect([customerOf(id), customerOf(other)]).toEqual(["none", "none"]);
  });

  it("a merged customer (with the one they became), a deleted and an archived one", async () => {
    const id = await made("reserve");
    const [keep, gone] = [await person(shop, { full_name: "Kept Kim" }), await person(shop)];
    await mergeInto(shop, keep, gone);
    expect(await add(id, gone)).toMatchObject({
      refusal: { reason: "customer_merged", mergedInto: { id: keep, name: "Kept Kim" } },
    });
    const deleted = await person(shop);
    expect(await deleteCustomer(shop, deleted)).toMatchObject({ ok: true });
    expect(await add(id, deleted)).toMatchObject(refusal("customer_anonymised"));
    const archived = await person(shop, { archived_at: new Date().toISOString() });
    expect(await add(id, archived)).toMatchObject(refusal("customer_not_found"));
    expect(customerOf(id)).toBe("none");
  });

  it("mechanic and driver", async () => {
    const id = await made("reserve");
    const who = await customer(shop);
    for (const role of ["mechanic", "driver"] as const) {
      signedInAs(role);
      expect(await add(id, who), role).toMatchObject(refusal("not_allowed"));
    }
    signedInAs("staff");
    expect(customerOf(id)).toBe("none");
  });
});

it("'Do not rent' warns on the screen and blocks nothing", async () => {
  const id = await made("reserve");
  const who = await person(shop);
  const flagged = await call(
    "set_customer_flag",
    { p_request: { customer_id: who, do_not_rent: true, reason: "Crashed twice" } },
    "owner",
  );
  expect(flagged).toMatchObject({ ok: true, do_not_rent: true });
  expect(await add(id, who)).toEqual({ ok: true });
  expect(customerOf(id)).toBe(who);
});

it("the history says who saved and that the customer was in it, and names no customer", async () => {
  const id = await made("reserve");
  const who = await customer(shop);
  await add(id, who);
  const history = await call("order_history", { p_order_id: id });
  const save = (history.events as { event: string; by: string | null; detail: object }[]).find(
    (e) => e.event === "save",
  );
  expect(save).toMatchObject({ event: "save", detail: { customer_changed: true, notes_changed: false } });
  expect(JSON.stringify(history)).not.toContain(who);
  expect(
    sqlValue(
      `select actor from platform.audit_events where entity = 'bookings' and entity_id = '${id}' and action = 'save';`,
    ),
  ).toBe(shop.members.staff.id);
});

describe("what a returning customer (10% off) changes: ฿600", () => {
  it.each(["hold", "reserve"] as const)("%s: stays ฿600, not one charge or line touched", async (how) => {
    const who = await returning();
    const id = await made(how);
    const before = moneyRows(id);
    expect(await add(id, who)).toEqual({ ok: true });
    expect(moneyRows(id)).toBe(before);
    expect(totalOf(id)).toBe(thb(600));
    if (how === "hold") {
      expect(await call("confirm_order", { p_order_id: id })).toMatchObject({ ok: true });
      expect(totalOf(id)).toBe(thb(600));
    }
  });

  it("a draft: ฿600 after adding; Reserve prices it again, as always: ฿540", async () => {
    const who = await returning();
    const id = await made("draft");
    const before = moneyRows(id);
    expect(await add(id, who)).toEqual({ ok: true });
    expect(moneyRows(id)).toBe(before);
    expect(await reserveDraft(id)).toMatchObject({ ok: true });
    expect(totalOf(id)).toBe(thb(540));
  });

  it("New order with the same customer picked first: ฿540", async () => {
    expect(totalOf(await made("reserve", { who: await returning() }))).toBe(thb(540));
  });
});

describe("a coupon (฿50 off: ฿550)", () => {
  it("no limit per customer: the use becomes theirs, the price stays ฿550", async () => {
    const c = await coupon(null);
    const id = await made("reserve", { coupon: c.code });
    expect([useOf(id), totalOf(id)]).toEqual(["nobody", thb(550)]);
    const who = await customer(shop);
    expect(await add(id, who)).toEqual({ ok: true });
    expect([useOf(id), totalOf(id)]).toEqual([who, thb(550)]);
  });

  it("once per customer: one who used it already is refused, another is taken", async () => {
    // The limit is set after the order was made: with it, an order without
    // a customer can't take the coupon at all.
    const c = await coupon(null);
    const id = await made("reserve", { coupon: c.code });
    const used = await customer(shop);
    await made("reserve", { coupon: c.code, who: used });
    await coupon(1, c.id, c.code);
    expect(await add(id, used)).toMatchObject(refusal("coupon_used_up"));
    expect([customerOf(id), useOf(id), totalOf(id)]).toEqual(["none", "nobody", thb(550)]);
    const fresh = await customer(shop);
    expect(await add(id, fresh)).toEqual({ ok: true });
    expect([customerOf(id), useOf(id), totalOf(id)]).toEqual([fresh, fresh, thb(550)]);
  });

  it("a draft holds no use: one who used it already is taken, and Reserve refuses the coupon", async () => {
    const c = await coupon(null);
    const id = await made("draft", { coupon: c.code });
    const used = await customer(shop);
    await made("reserve", { coupon: c.code, who: used });
    await coupon(1, c.id, c.code);
    expect(await add(id, used)).toEqual({ ok: true });
    expect(await reserveDraft(id)).toMatchObject({ ok: false, reason: "coupon_not_valid" });
    expect([statusOf(id), totalOf(id)]).toEqual(["draft", thb(550)]);
  });
});
