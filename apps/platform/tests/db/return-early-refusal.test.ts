/**
 * Issue 259 item 2: Return early with "recalculate" on a rental whose live
 * period lines carry two tax rates. Its price can't be worked out yet
 * (item 1, Mark's rule decided 16 Dec 2026, not built): earlyReturnFor()
 * throws credit_exceeds_base (large-order-money.test.ts pins the throw).
 * The REAL server actions (app/[tenant]/orders/[id]/change-actions.ts)
 * answer it as a refusal instead, with nothing written: the preview carries
 * the rental's special price, so the dialog can still offer "keep the
 * special price", which prices.
 *
 * The rental, as in large-order-money.test.ts: prices include VAT, a bike
 * at ฿300 a day booked for 2 days with no VAT at a special ฿400, the
 * shop's tax profile becomes 7%, the rental is extended 2 days (฿400 at
 * 7%), and it comes back early after day 3. The ordinary Return on the
 * same rental is priced as usual (it sets no credit against a rate).
 *
 * Stand-ins, as in new-order-place-shape.test.ts: the session (the shop's
 * owner, and requireMembership()'s membership, since a test has no request)
 * and, on Supabase, the owner's own client. On the new stack the real
 * factory runs. One shop of its own; vehicles of their own on fixed days
 * from Monday 4 May 2043, a week apart.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dataPathEnv } from "@mango/db/testing";
import { changeContext, extensionFor } from "@/lib/order-changes";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import {
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  NEW_STACK,
  sql,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { customer, vehicle } from "./order-status";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

const state = vi.hoisted(() => ({
  userId: null as string | null,
  ownClient: null as unknown,
  membership: null as unknown,
}));

// The sign-in helper's answer: the shop's owner, as getSessionUser() gives it.
vi.mock("@mango/db/auth/server", async () => {
  const { checkedTestSession: session } = await import("@mango/db/testing");
  return {
    getSessionUser: async () => (state.userId ? session(state.userId) : null),
  };
});
// Supabase only (switch off): the owner's own client, as the request's
// cookies would give it. On the new stack the real factory runs.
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

const SLUG = "return-early-refusal";
const DAY = 86_400_000;
const thb = (baht: number) => baht * 100;
let shop: TestTenant;
let profile: string;
const owner = () => shop.members.owner.db;

function run(statements: string) {
  const { failed } = sql(statements);
  if (failed) throw new Error(`psql failed: ${failed.trim()}`);
}

async function rpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await owner().rpc(fn as never, args as never);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as unknown as { ok?: boolean } & Record<string, unknown>;
}
const settings = (values: Record<string, unknown>) =>
  rpc("save_pricing_settings", { p_tenant_id: shop.id, p_settings: values });

/** Everything Return early could write, for the order: its charges, lines, rentals and reservations. */
function written(orderId: string): string {
  return sqlValue(`
    select coalesce(string_agg(x, E'\\n' order by x), '') from (
      select 'charge ' || id || ' ' || kind || ' ' || status || ' ' || total from platform.order_charges
        where order_id = '${orderId}'
      union all
      select 'line ' || id || ' ' || amount || ' ' || coalesce(closed_at::text, '-') from platform.order_lines
        where order_id = '${orderId}'
      union all
      select 'rental ' || id || ' ' || status || ' ' || ends_at || ' ' || coalesce(returned_at::text, '-')
        from platform.rentals where order_id = '${orderId}'
      union all
      select 'reservation ' || id || ' ' || state || ' ' || ends_at from platform.reservations
        where booking_id = '${orderId}'
    ) w(x);`);
}

/** 10:00 in Bangkok on fixed days from Monday 4 May 2043, a week apart: no two overlap. */
const startOf = (k: number) => new Date(Date.parse("2043-05-04T03:00:00.000Z") + 7 * k * DAY);
let weeks = 0;

/**
 * Booked for 2 days with no VAT at ฿400 (the owner's price), extended 2
 * days at 7% while still booked, then out. The shop's profile is back to
 * none at the end, for the next rental.
 */
async function rentalWithTwoRates() {
  const bike = await vehicle(shop, 1);
  await rpc("save_product_pricing", {
    p_product_id: bike.id,
    p_settings: { pricing_method: "per_period", price_amount: thb(300), price_period: "day" },
  });
  await settings({ tax_inclusive: true, default_tax_profile_id: null });
  const start = startOf(weeks++);
  const booked = await bookAsStaff(owner() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: await customer(shop),
    lines: [{ productId: bike.id, start, end: new Date(start.getTime() + 2 * DAY), quantity: 1 }],
    priceChanges: [{ line: 0, amount: BigInt(thb(400)), reason: "" }],
    idempotencyKey: randomUUID(),
  });
  if (!booked.ok) throw new Error(`book: ${JSON.stringify(booked)}`);
  const orderId = booked.booking_id;
  const rentalId = booked.lines[0].rental_ids[0];
  await settings({ tax_inclusive: true, default_tax_profile_id: profile });
  const ctx = await changeContext(owner() as never, shop.id, orderId);
  if ("ok" in ctx) throw new Error(`context: ${JSON.stringify(ctx)}`);
  const ext = await extensionFor(ctx, rentalId, new Date(start.getTime() + 4 * DAY));
  if (!ext.ok) throw new Error(`extension: ${JSON.stringify(ext)}`);
  expect(
    await rpc("extend_rental", {
      p_tenant_id: shop.id,
      p_order_id: orderId,
      p_rental_id: rentalId,
      p_request: ext.request,
    }),
    "extend",
  ).toMatchObject({ ok: true });
  // Out, as pick_up() leaves it (its two updates): pick_up() refuses
  // before the booked time, and these days are fixed.
  run(`update platform.reservations set state = 'out' where rental_id = '${rentalId}';
       update platform.rentals set picked_up_at = starts_at, picked_up_by = '${shop.members.owner.id}'
        where id = '${rentalId}';`);
  // The two period lines, in time order: ฿400 with no VAT, then ฿400 at 7%.
  expect(
    sqlValue(
      `select string_agg(amount || ' ' || coalesce(tax_rate_bp, 0), ',' order by period_start)
         from platform.order_lines where rental_id = '${rentalId}' and kind = 'period';`,
    ),
  ).toBe(`${thb(400)} 0,${thb(400)} 700`);
  return { orderId, rentalId, start, returnedAt: new Date(start.getTime() + 3 * DAY).toISOString() };
}

beforeAll(async () => {
  if (NEW_STACK) {
    for (const [k, v] of Object.entries(dataPathEnv())) vi.stubEnv(k, v);
  }
  shop = await createTenant(SLUG, {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  state.userId = shop.members.owner.id;
  state.ownClient = shop.members.owner.db;
  state.membership = {
    id: randomUUID(),
    role: "owner",
    tenant: {
      id: shop.id,
      name: "Return early refusal",
      slug: SLUG,
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      distanceUnit: "km",
      timezone: "Asia/Bangkok",
    },
  };
  profile = String(
    await rpc("save_tax_profile", {
      p_tenant_id: shop.id,
      p_profile: { name: `VAT 7% ${randomUUID()}`, rate_bp: 700 },
    }),
  );
  await settings({ deposit_mode: "none", coupons_enabled: false });
}, 120_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await deleteTenant(shop);
});

describe("issue 259 item 2: Return early, recalculated, across two tax rates", () => {
  it("the preview answers credit_exceeds_base, with the special price, and writes nothing; keep the special price previews", async () => {
    const { previewReturnEarly } = await import("@/app/[tenant]/orders/[id]/change-actions");
    const r = await rentalWithTwoRates();
    const before = written(r.orderId);
    for (const choice of [undefined, null, "recalculate"] as const) {
      expect(
        await previewReturnEarly(SLUG, r.orderId, r.rentalId, r.returnedAt, "credit", choice),
        String(choice),
      ).toEqual({
        ok: false,
        refusal: {
          ok: false,
          reason: "credit_exceeds_base",
          // The rental's special price, as "keep" previews it: ฿800 for 4
          // days, a third off (฿1,200 at list).
          special: { rentalId: r.rentalId, amount: thb(800), days: 4, percentBp: 3333 },
        },
      });
    }
    expect(written(r.orderId)).toBe(before);
    // Kept: the special price stands for the days used; day 4's ฿200 of
    // the extension is credited, and nothing more is billed.
    const kept = await previewReturnEarly(SLUG, r.orderId, r.rentalId, r.returnedAt, "credit", "keep");
    expect(kept).toMatchObject({
      ok: true,
      preview: {
        credit: thb(200),
        difference: 0,
        special: { rentalId: r.rentalId, amount: thb(800), days: 4 },
      },
    });
    expect(written(r.orderId)).toBe(before);
  });

  // Item 3: the ordinary Return prices only a late charge, with no credit
  // (lateChargeFor()), so it never meets this throw: on the same rental
  // before its end it is on time, priced as usual.
  it("the ordinary Return's preview on the same rental: on time, priced as usual", async () => {
    const { previewReturn } = await import("@/app/[tenant]/orders/[id]/change-actions");
    const r = await rentalWithTwoRates();
    const before = written(r.orderId);
    expect(await previewReturn(SLUG, r.orderId, r.rentalId, r.returnedAt)).toMatchObject({
      ok: true,
      preview: { late: false, amount: null },
    });
    expect(written(r.orderId)).toBe(before);
  });

  it("Confirm, recalculated, answers credit_exceeds_base and sends nothing", async () => {
    const { returnEarly } = await import("@/app/[tenant]/orders/[id]/change-actions");
    const r = await rentalWithTwoRates();
    const before = written(r.orderId);
    expect(
      await returnEarly(SLUG, r.orderId, r.rentalId, r.returnedAt, "credit", "recalculate", new Date().toISOString(), {
        pricedAs: "booked",
        credit: thb(200),
        difference: thb(100),
      }),
    ).toMatchObject({ ok: false, refusal: { ok: false, reason: "credit_exceeds_base" } });
    expect(written(r.orderId)).toBe(before);
    expect(sqlValue(`select state from platform.reservations where rental_id = '${r.rentalId}';`)).toBe("out");
  });
});
