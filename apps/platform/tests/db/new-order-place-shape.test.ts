/**
 * Issue 245 item 5: New order's Save through the REAL placeOrder()
 * (app/[tenant]/new-order/actions.ts), against the database: its shape
 * check (pricedDraftShapeOf()) and the compare behind it (bookAsStaff()'s
 * samePricedDraft()), with what was shown priced by the real priceDraft(),
 * as the screen prices it. The New order database tests before this one
 * (new-order-shown-total) call bookAsStaff() directly; placeOrder()'s
 * shape check was covered only by unit tests with stand-ins.
 *
 * - The figures shown, sent back as they were: booked, at that total.
 * - Not that shape (left out, not whole numbers, a line more or fewer than
 *   the draft has, no charges): invalid_request, nothing written.
 * - One figure off: total_changed, nothing written.
 * - Issue 245 item 4 (Mark: E3): one entry more in vat or charges than it
 *   prices is total_changed, a line more is invalid_request; never booked.
 *
 * Stand-ins, as in price-writer-factory.test.ts: the session (the sign-in
 * helper's answer: the staff member, and requireMembership()'s membership,
 * since a test has no request) and, on Supabase, the user's own client
 * (createClient() reads the request's cookies). On the new stack the
 * writer signs platform_server for the member (dataPathEnv()). Every case
 * has a vehicle and a customer of its own and a week of its own from
 * Monday 3 June 2030 (no random days).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dataPathEnv } from "@mango/db/testing";
import type { NewOrderDraft, PricedDraft } from "@/lib/new-order-draft";
import {
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  NEW_STACK,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { customer, vehicle } from "./order-status";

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
const thb = (baht: number) => baht * 100;
const owner = () => shop.members.owner.db;

beforeAll(async () => {
  if (NEW_STACK) {
    for (const [k, v] of Object.entries(dataPathEnv())) vi.stubEnv(k, v);
  }
  shop = await createTenant("place-order-shape", {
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
      name: "Place order shape",
      slug: "place-order-shape",
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      distanceUnit: "km",
      timezone: "Asia/Bangkok",
    },
  };
  const { error } = await owner().rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: { deposit_mode: "none", coupons_enabled: true } as never,
  });
  if (error) throw new Error(error.message);
}, 120_000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await deleteTenant(shop);
});

/** 10:00 Bangkok on Monday 3 June 2030. */
const W0 = Date.parse("2030-06-03T03:00:00Z");
let weeks = 0;
const day = (n: number, d: number) => new Date(W0 + (7 * n + d) * DAY).toISOString();

type Case = { draft: NewOrderDraft; who: string };

/** Two days on a bike of its own at ฿300 a day, for a customer of its own, as New order holds it. */
async function newCase(): Promise<Case> {
  const n = weeks++;
  const bike = await vehicle(shop, 1);
  const priced = await owner().rpc("save_product_pricing", {
    p_product_id: bike.id,
    p_settings: { pricing_method: "per_period", price_amount: thb(300), price_period: "day" } as never,
  });
  if (priced.error) throw new Error(priced.error.message);
  const who = await customer(shop);
  return {
    who,
    draft: {
      channel: "walk_in",
      locationId: shop.locationId,
      customerId: who,
      notes: null,
      couponCode: null,
      lines: [
        {
          productId: bike.id,
          pickupAt: day(n, 0),
          returnAt: day(n, 2),
          quantity: 1,
          unitId: null,
          parent: null,
        },
      ],
    },
  };
}

const actions = () => import("@/app/[tenant]/new-order/actions");

/** What New order shows: the real priceDraft(). */
async function shownFor(c: Case): Promise<PricedDraft> {
  const answer = await (await actions()).priceDraft("place-order-shape", c.draft);
  if (!answer.ok) throw new Error(JSON.stringify(answer));
  return answer.priced;
}

const place = async (c: Case, how: "hold" | "draft" | "reserve", shown: unknown) =>
  (await actions()).placeOrder("place-order-shape", c.draft, how, randomUUID(), shown as PricedDraft);

/** Every order of the customer (drafts included) and what their open charges come to. */
const ordersOf = (who: string) =>
  Number(sqlValue(`select count(*) from platform.orders where customer_id = '${who}';`));
const totalOf = (orderId: string) =>
  Number(
    sqlValue(
      `select coalesce(sum(total), 0) from platform.order_charges where order_id = '${orderId}' and status = 'open';`,
    ),
  );

describe("placeOrder() against the database: the figures shown (issue 245 item 5)", () => {
  for (const how of ["reserve", "draft"] as const) {
    it(`S0 (${how}): the figures priceDraft() showed (2 days, ฿600), sent back as they were: booked at ฿600`, async () => {
      const c = await newCase();
      const shown = await shownFor(c);
      expect(shown.total).toBe(thb(600));
      const answer = await place(c, how, shown);
      if (!answer.ok) throw new Error(JSON.stringify(answer));
      expect(ordersOf(c.who)).toBe(1);
      expect(totalOf(answer.orderId)).toBe(thb(600));
    });
  }

  it("S1: not that shape (left out, not whole numbers, below 0, a line more or fewer, no charges): invalid_request, nothing written", async () => {
    const c = await newCase();
    const shown = await shownFor(c);
    const line = shown.lines[0];
    for (const bad of [
      undefined,
      null,
      {},
      { ...shown, total: shown.total + 0.5 },
      { ...shown, deposit: -1 },
      { ...shown, taxInclusive: "yes" },
      { ...shown, lines: [] },
      { ...shown, lines: [line, line] },
      { ...shown, vat: [{ rateBp: 700 }] },
      { ...shown, charges: [] },
      { ...shown, charges: [{ ...shown.charges[0], dueAt: "soon" }] },
      { ...shown, coupon: { applied: true } },
    ]) {
      expect(await place(c, "reserve", bad), JSON.stringify(bad)).toMatchObject({
        ok: false,
        refusal: { reason: "invalid_request" },
      });
    }
    expect(ordersOf(c.who)).toBe(0);
  });

  it("S2: one figure off (the total, a line's amount, the deposit, a charge's due date): total_changed, nothing written", async () => {
    const c = await newCase();
    const shown = await shownFor(c);
    for (const off of [
      { ...shown, total: shown.total + 1 },
      { ...shown, lines: [{ ...shown.lines[0], amount: shown.lines[0].amount + 1 }] },
      { ...shown, deposit: shown.deposit + 1 },
      { ...shown, charges: [{ ...shown.charges[0], dueAt: new Date(Date.parse(shown.charges[0].dueAt) + DAY).toISOString() }] },
    ]) {
      expect(await place(c, "reserve", off), JSON.stringify(off)).toMatchObject({
        ok: false,
        refusal: { reason: "total_changed" },
      });
    }
    expect(ordersOf(c.who)).toBe(0);
  });

  it("S3 (issue 245 item 4): one entry more in vat or charges (a copy, or a ฿0 one) is total_changed, a line more is invalid_request: never booked", async () => {
    const c = await newCase();
    const shown = await shownFor(c);
    const vatCopy = shown.vat.length ? shown.vat[0] : { rateBp: 0, amount: 0 };
    for (const [longer, reason] of [
      [{ ...shown, vat: [...shown.vat, { rateBp: 700, amount: 0 }] }, "total_changed"],
      [{ ...shown, vat: [...shown.vat, vatCopy] }, "total_changed"],
      [{ ...shown, charges: [...shown.charges, shown.charges[0]] }, "total_changed"],
      [{ ...shown, charges: [...shown.charges, { ...shown.charges[0], total: 0 }] }, "total_changed"],
      [{ ...shown, lines: [...shown.lines, shown.lines[0]] }, "invalid_request"],
      [{ ...shown, lines: [...shown.lines, { amount: 0, listPrice: 0, discount: 0 }] }, "invalid_request"],
    ] as const) {
      expect(await place(c, "reserve", longer), JSON.stringify(longer)).toMatchObject({
        ok: false,
        refusal: { reason },
      });
    }
    expect(ordersOf(c.who)).toBe(0);
    // And the figures shown still book: the refusals left nothing in the way.
    const answer = await place(c, "reserve", shown);
    if (!answer.ok) throw new Error(JSON.stringify(answer));
    expect(ordersOf(c.who)).toBe(1);
  });
});
