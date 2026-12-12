/**
 * reserve_order() with a coupon through the REAL price writer
 * (@mango/db/price-writer; neon-move-plan.md, stage 5 build outline, row
 * 5.3; §8a point 7's trials): a lock that could not be had in time
 * (55P03), a statement the API ended (57014) and a deadlock Postgres broke
 * (40P01) are each answered try_again by the app's caller, with nothing
 * written. Runs on both stacks.
 *
 * - **New stack:** the switch is on for this file (dataPathEnv()): the
 *   writer signs `platform_server` for the staff member through the site's
 *   signer (the stack's key A) and the data path's fetch, through the
 *   proxy to PostgREST.
 * - **Supabase:** the switch is off: the writer is the user's own client.
 *   The one stand-in is that client itself (@mango/db/platform-server's
 *   createClient() reads the request's cookies, which a test has not got):
 *   it is the staff member's own client.
 *
 * Either way the session is a stand-in for the sign-in helper (no request
 * here), and the call goes through staffCaller(), as New order's does.
 *
 * 55P03 is real: the coupon's row is held past reserve_order()'s own 6
 * seconds. 57014 and 40P01 cannot be caused on demand inside the function,
 * so a test-only trigger (in a schema of its own, dropped afterwards; this
 * suite runs one file at a time) makes the database raise exactly that
 * code when the coupon's use is written, which the API passes on as it
 * would the real one.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { checkedTestSession, dataPathEnv } from "@mango/db/testing";
import {
  planStaffBooking,
  bookAsStaff,
  reserveDraft,
  staffCaller,
  type StaffBooking,
  type StaffDb,
} from "@/lib/staff-booking";
import {
  closedGate,
  createCustomer,
  createTenant,
  deleteTenant,
  holding,
  NEW_STACK,
  serviceClient,
  sql,
  sqlBackground,
  sqlValue,
  type TestTenant,
} from "./helpers";

const state = vi.hoisted(() => ({
  /** The staff member the stand-in session names, and their own client. */
  userId: null as string | null,
  ownClient: null as unknown,
}));

// The sign-in helper's answer: the staff member, as getSessionUser() gives it.
vi.mock("@mango/db/auth/server", async () => {
  const { checkedTestSession: session } = await import("@mango/db/testing");
  return {
    getSessionUser: async () => (state.userId ? session(state.userId) : null),
  };
});
// Supabase only (switch off): the user's own client, as the request's
// cookies would give it. On the new stack the writer never loads this.
vi.mock("@mango/db/platform-server", async (original) =>
  process.env.MW_DB_STACK === "new"
    ? await original()
    : { createClient: async () => state.ownClient },
);

let shop: TestTenant;
let bike: { id: string };
let customerId: string;
let couponId: string;
const tag = `${Date.now()}`;

const at = (days: number) => new Date(Date.UTC(2037, 4, 1 + days, 3));

/** Each draft its own days, so no case finds the bike taken by another. */
let week = 0;
const booking = (code: string | null, from: number): StaffBooking => ({
  channel: "walk_in",
  locationId: shop.locationId,
  lines: [{ productId: bike.id, start: at(from), end: at(from + 2), quantity: 1 }],
  couponCode: code,
  customerId,
});

/** Every row the call could write in this shop. */
const written = () =>
  sqlValue(`
    select string_agg(t || '=' || n, ' ' order by t) from (
      select 'orders' t, count(*) n from platform.orders where tenant_id = '${shop.id}' and status <> 'draft'
      union all select 'reservations', count(*) from platform.reservations where tenant_id = '${shop.id}'
      union all select 'unit_blocks', count(*) from platform.unit_blocks where tenant_id = '${shop.id}'
      union all select 'order_charges', count(*) from platform.order_charges where tenant_id = '${shop.id}'
      union all select 'redemptions', count(*) from platform.coupon_redemptions where tenant_id = '${shop.id}'
    ) x;`);

/** A draft order for the bike, and the coupon use reserve_order() is handed. */
async function draftWithCoupon() {
  const db = shop.members.staff.db as unknown as StaffDb;
  const from = 7 * ++week;
  const plan = await planStaffBooking(db, shop.id, booking(code, from));
  if (!plan.ok || !plan.couponUse) throw new Error(JSON.stringify(plan));
  const draft = await bookAsStaff(db, shop.id, { ...booking(null, from), draft: true });
  if (!draft.ok) throw new Error(JSON.stringify(draft));
  return { orderId: draft.booking_id, coupon: plan.couponUse };
}

/** reserve_order() as New order's path makes it: staffCaller() with the real writer. */
const reserveNow = (orderId: string, coupon: { couponId: string; amount: bigint }) =>
  reserveDraft(
    staffCaller(shop.members.staff.db as unknown as StaffDb),
    shop.id,
    orderId,
    { coupon },
  );

/** What the real writer itself hands back for the same call (the database's own answer). */
async function rawReserve(orderId: string, coupon: { couponId: string; amount: bigint }) {
  const { createPriceWriter } = await import("@mango/db/price-writer");
  return (await createPriceWriter()).rpc("reserve_order", {
    p_tenant_id: shop.id,
    p_order_id: orderId,
    p_request: { coupon: { coupon_id: coupon.couponId, amount: String(coupon.amount) } },
  });
}

let code: string;

beforeAll(async () => {
  if (NEW_STACK) for (const [k, v] of Object.entries(dataPathEnv())) vi.stubEnv(k, v);
  shop = await createTenant("price-writer-factory");
  state.userId = shop.members.staff.id;
  state.ownClient = shop.members.staff.db;
  const owner = shop.members.owner.db;
  const service = serviceClient();
  const { data: product } = await service
    .from("products")
    .insert({ tenant_id: shop.id, name: `PW ${tag}`, vehicle_type: "motorbike" })
    .select("id")
    .throwOnError();
  bike = { id: product![0].id };
  await service
    .from("units")
    .insert([1, 2].map((n) => ({
      tenant_id: shop.id,
      product_id: bike.id,
      location_id: shop.locationId,
      plate: `PW-${tag}-${n}`,
    })))
    .throwOnError();
  const priced = await owner.rpc("save_product_pricing", {
    p_product_id: bike.id,
    p_settings: { pricing_method: "per_period", price_amount: 30_000, price_period: "day" } as never,
  });
  if (priced.error) throw priced.error;
  const enabled = await owner.rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: { coupons_enabled: true } as never,
  });
  if (enabled.error) throw enabled.error;
  code = `PW${tag.slice(-8)}`;
  const saved = await owner.rpc("save_coupon", {
    p_tenant_id: shop.id,
    p_coupon: {
      code,
      kind: "percent",
      percent_bp: 1000,
      channels: ["staff", "booking_page", "marketplace"],
    } as never,
  });
  if (saved.error) throw saved.error;
  couponId = (saved.data as unknown as { id: string }).id;
  customerId = await createCustomer(shop.id);
}, 120_000);

afterAll(async () => {
  vi.unstubAllEnvs();
  sql(`drop schema if exists test_price_writer cascade;`);
  await deleteTenant(shop);
});

describe("reserve_order() with a coupon through the real price writer", () => {
  it("runs as the staff member: platform_server on the new stack, their own token on Supabase", async () => {
    const { createPriceWriter } = await import("@mango/db/price-writer");
    // request_settings() is not one of the 14: the writer refuses it, sending nothing.
    await expect(
      (await createPriceWriter()).rpc("request_settings" as never, {}),
    ).rejects.toThrow(/not one of the 14/);
    // What the database saw, from the audit of a real reserve: the order's
    // events name the staff member as the actor.
    const d = await draftWithCoupon();
    expect(await reserveNow(d.orderId, d.coupon)).toMatchObject({ ok: true });
    expect(
      sqlValue(`select actor from platform.audit_events
                where tenant_id = '${shop.id}' and entity_id = '${d.orderId}'
                order by id desc limit 1;`),
    ).toBe(shop.members.staff.id);
    expect(
      sqlValue(`select count(*) from platform.coupon_redemptions
                where coupon_id = '${couponId}' and booking_id = '${d.orderId}';`),
    ).toBe("1");
  }, 60_000);

  it("55P03: the coupon's row held past the function's own 6 seconds; the database says 55P03, the caller answers try_again, nothing written", async () => {
    const d = await draftWithCoupon();
    const marker = `pw-coupon-held-${tag}`;
    const gate = await closedGate();
    const holder = sqlBackground(`
      begin;
      select 1 from platform.coupons where id = '${couponId}' for update;
      ${gate.wait(marker)}
      commit;
    `);
    await holding(marker, holder);
    const before = written();
    try {
      const raw = await rawReserve(d.orderId, d.coupon);
      expect(raw.error?.code, JSON.stringify(raw)).toBe("55P03");
      expect(await reserveNow(d.orderId, d.coupon)).toEqual({
        ok: false,
        reason: "try_again",
      });
      expect(written()).toBe(before);
    } finally {
      await gate.open();
    }
    expect((await holder).failed).toBe("");
    // Sent again once the row is free, it goes through.
    expect(await reserveNow(d.orderId, d.coupon)).toMatchObject({ ok: true });
  }, 60_000);

  for (const errcode of ["57014", "40P01"] as const)
    it(`${errcode}: raised by the database as the coupon's use is written; the caller answers try_again, nothing written`, async () => {
      const d = await draftWithCoupon();
      sql(`
        create schema if not exists test_price_writer;
        revoke all on schema test_price_writer from public;
        create or replace function test_price_writer.raise_code() returns trigger
          language plpgsql as $f$
          begin
            raise exception 'test: %', tg_argv[0] using errcode = tg_argv[0];
          end $f$;
        revoke all on function test_price_writer.raise_code() from public;
        create trigger test_price_writer_raise
          before insert on platform.coupon_redemptions
          for each row when (new.coupon_id = '${couponId}')
          execute function test_price_writer.raise_code('${errcode}');
      `);
      const before = written();
      try {
        const raw = await rawReserve(d.orderId, d.coupon);
        // Raised (and passed on by its code), or caught by the function
        // itself and answered (the booking functions catch a deadlock).
        expect(
          raw.error?.code ?? (raw.data as { reason?: string } | null)?.reason,
          JSON.stringify(raw),
        ).toBe(errcode === "40P01" && !raw.error ? "try_again" : errcode);
        // 57014 is raised and the caller answers it; a deadlock the
        // function catches is its own answer, passed on as it is.
        const answer = await reserveNow(d.orderId, d.coupon);
        expect(answer).toMatchObject({ ok: false, reason: "try_again" });
        if (errcode === "57014") expect(answer).toEqual({ ok: false, reason: "try_again" });
        expect(written()).toBe(before);
      } finally {
        sql(`drop trigger if exists test_price_writer_raise on platform.coupon_redemptions;
             drop schema if exists test_price_writer cascade;`);
      }
      expect(await reserveNow(d.orderId, d.coupon)).toMatchObject({ ok: true });
    }, 60_000);
});
