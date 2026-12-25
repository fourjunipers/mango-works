/**
 * The app's callers of the 14 price-writing functions (neon-move-plan.md,
 * stage 5 build outline, row 5.3; §8a point 7), with the switch on: each
 * of the 14 leaves the app signed `platform_server` with `sub` the staff
 * member, through @mango/db/price-writer; every other order call (the
 * ledger, save_customer, the status functions, the reads) keeps the user's
 * own token. Two callers only: lib/order-calls.ts (the order page) and
 * lib/staff-booking.ts (New order, through staffCaller()).
 *
 * The real factories run (@mango/db/platform-server and
 * @mango/db/price-writer, their Neon side); the session and the signer are
 * stand-ins, so the tokens below are unsigned and only their claims are
 * read. A fake fetch records what is sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PRICE_WRITERS, isPriceWriter } from "@mango/db/price-writers";
import type { OrderFunction } from "./order-calls";
import type { StaffDb } from "./staff-booking";

// Its own limit: the first test here loads the module and all it imports.
vi.setConfig({ testTimeout: 30_000 });

const DATA_API = "https://ep-test.apirest.example.test/app/rest/v1";
const STAFF = "3a7c0f2e-7d21-4d5e-9b1a-0c7e6f9d2b41";
const TENANT = "8f0e5b8c-2f6a-4d0b-8b8e-6a3e1c9d7f20";
const ORDER = "1b2c3d4e-5f60-4718-8293-a4b5c6d7e8f9";

const state = vi.hoisted(() => ({
  session: null as null | { id: string; email: null },
  /** What happened, in order: a session read, a token signed, a request sent. */
  log: [] as string[],
}));

vi.mock("@mango/db/auth/server", () => ({
  getSessionUser: async () => {
    state.log.push("session");
    return state.session;
  },
}));

/** An unsigned stand-in token: only its claims are read here. */
const fake = (claims: object) =>
  `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x`;
vi.mock("@mango/db/signer", () => ({
  userToken: (s: { id: string }) => {
    state.log.push("sign:authenticated");
    return fake({ role: "authenticated", sub: s.id });
  },
  platformServerToken: (s: { id: string }) => {
    state.log.push("sign:platform_server");
    return fake({ role: "platform_server", sub: s.id });
  },
  serviceRoleToken: () => {
    throw new Error("no service_role token on a staff call");
  },
  anonToken: () => {
    throw new Error("no anon token on a staff call");
  },
  freshAnonToken: () => {
    throw new Error("no anon token on a staff call");
  },
}));
vi.mock("@mango/db/env", async (original) => ({
  ...(await original<typeof import("@mango/db/env")>()),
  dataApiUrl: () => DATA_API,
}));
vi.mock("next/headers", () => ({
  cookies: async () => {
    throw new Error("the Neon side reads no cookies");
  },
}));

type Sent = { fn: string; method: string; role: unknown; sub: unknown };
let sent: Sent[];
/** What the fake Data API answers each call (default: done). */
let answer: (fn: string) => { status: number; body: unknown };

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "better-auth");
  state.session = { id: STAFF, email: null };
  state.log = [];
  sent = [];
  answer = () => ({ status: 200, body: { ok: true, order_id: ORDER, lines: [] } });
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const fn = url.pathname.replace(/^.*\/rpc\//, "");
    const token = new Headers(init?.headers).get("authorization")!.replace(/^Bearer /, "");
    const claims = JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString());
    sent.push({ fn, method: (init?.method ?? "GET").toUpperCase(), role: claims.role, sub: claims.sub });
    state.log.push(`send:${fn}:${claims.role}`);
    const a = answer(fn);
    return new Response(JSON.stringify(a.body), {
      status: a.status,
      headers: { "content-type": "application/json" },
    });
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

/** Every function orderCall() is typed for; the compiler keeps it complete. */
const ORDER_FUNCTIONS = Object.keys({
  hold_order: 1,
  reserve_order: 1,
  confirm_order: 1,
  cancel_order: 1,
  assign_order_units: 1,
  pick_up: 1,
  revert_pickup: 1,
  return_rental: 1,
  revert_return: 1,
  correct_check: 1,
  archive_order: 1,
  unarchive_order: 1,
  save_order: 1,
  change_rental_dates: 1,
  add_to_order: 1,
  unreserve_order: 1,
  cancel_rental: 1,
  restore_order: 1,
  swap_order_coupon: 1,
  add_staff_charge: 1,
  add_unit_charge: 1,
  void_staff_charge: 1,
  unit_charge_target: 1,
  extend_rental: 1,
  swap_rental_unit: 1,
  set_order_deposit: 1,
  return_early: 1,
  edit_return_time: 1,
  change_late_charge: 1,
  take_order_money: 1,
  record_refund: 1,
  record_deposit: 1,
  write_off_credit: 1,
  save_customer: 1,
} satisfies Record<OrderFunction, 1>) as OrderFunction[];

const platformClient = async () =>
  (await import("@mango/db/platform-server")).createClient();

describe("lib/order-calls.ts: orderCall()", () => {
  it("is typed for every one of the 14 but create_order (New order's, through staff-booking)", () => {
    expect(PRICE_WRITERS.filter((f) => !ORDER_FUNCTIONS.includes(f as OrderFunction))).toEqual([
      "create_order",
    ]);
  });

  it.each(ORDER_FUNCTIONS.filter(isPriceWriter))(
    "%s: sent once as platform_server, sub = the staff member",
    async (fn) => {
      const { orderCall } = await import("./order-calls");
      const db = await platformClient();
      const got = await orderCall(db, fn, { p_tenant_id: TENANT, p_order_id: ORDER });
      expect(got).toMatchObject({ ok: true });
      expect(sent).toEqual([{ fn, method: "POST", role: "platform_server", sub: STAFF }]);
    },
  );

  it.each(ORDER_FUNCTIONS.filter((f) => !isPriceWriter(f)))(
    "%s: the user's own token (authenticated, sub = the staff member)",
    async (fn) => {
      const { orderCall } = await import("./order-calls");
      const db = await platformClient();
      await orderCall(db, fn, { p_tenant_id: TENANT, p_order_id: ORDER });
      expect(sent).toEqual([{ fn, method: "POST", role: "authenticated", sub: STAFF }]);
      expect(state.log).not.toContain("sign:platform_server");
    },
  );

  it("no session when the price writer is asked: refused not_allowed, no token signed, nothing sent", async () => {
    const { orderCall } = await import("./order-calls");
    const db = await platformClient();
    state.session = null;
    expect(await orderCall(db, "save_order", { p_tenant_id: TENANT })).toEqual({
      ok: false,
      reason: "not_allowed",
    });
    expect(sent).toEqual([]);
    expect(state.log.filter((l) => l.startsWith("sign:"))).toEqual([]);
  });

  it("a lock not had in time (55P03 by the price writer): try_again", async () => {
    const { orderCall } = await import("./order-calls");
    answer = () => ({ status: 400, body: { code: "55P03", message: "x" } });
    expect(
      await orderCall(await platformClient(), "swap_order_coupon", { p_tenant_id: TENANT }),
    ).toEqual({ ok: false, reason: "try_again" });
    expect(sent).toHaveLength(1);
  });
});

describe("lib/staff-booking.ts through staffCaller()", () => {
  const staff = async () => {
    const { staffCaller } = await import("./staff-booking");
    // As New order's action hands it over (actions.ts: `m.db as unknown as StaffDb`).
    return staffCaller((await platformClient()) as unknown as StaffDb);
  };

  it("create_order (reserveAsStaff): platform_server, sub = the staff member", async () => {
    const { reserveAsStaff } = await import("./staff-booking");
    await reserveAsStaff(await staff(), TENANT, { channel: "walk_in", lines: [] });
    expect(sent).toEqual([{ fn: "create_order", method: "POST", role: "platform_server", sub: STAFF }]);
  });

  it.each([
    [true, "hold_order"],
    [false, "reserve_order"],
  ] as const)("reserveDraft (hold %s): %s as platform_server", async (hold, fn) => {
    const { reserveDraft } = await import("./staff-booking");
    await reserveDraft(await staff(), TENANT, ORDER, { hold });
    expect(sent).toEqual([{ fn, method: "POST", role: "platform_server", sub: STAFF }]);
  });

  it("everything else on staffCaller() keeps the user's own token: reads, confirm, cancel, units, move", async () => {
    const s = await import("./staff-booking");
    const db = await staff();
    for (const fn of ["pricing_inputs", "booking_inputs", "coupon_inputs", "customer_completed_rentals"] as const)
      await db.rpc(fn, {});
    await s.confirmHold(db, TENANT, ORDER);
    await s.cancelReservation(db, TENANT, { bookingId: ORDER });
    await s.assignUnits(db, TENANT, { bookingId: ORDER, rentalId: ORDER }, []);
    await s.moveUnit(db, TENANT, { unitId: ORDER, productId: ORDER, locationId: ORDER });
    expect(sent.map((x) => [x.fn, x.role, x.sub])).toEqual([
      ["pricing_inputs", "authenticated", STAFF],
      ["booking_inputs", "authenticated", STAFF],
      ["coupon_inputs", "authenticated", STAFF],
      ["customer_completed_rentals", "authenticated", STAFF],
      ["confirm_order", "authenticated", STAFF],
      ["cancel_order", "authenticated", STAFF],
      ["assign_order_units", "authenticated", STAFF],
      ["move_unit", "authenticated", STAFF],
    ]);
  });

  it("the platform_server token is asked for only when the price writer is called, after the session is read and the reads are done", async () => {
    const db = await staff();
    const { reserveAsStaff } = await import("./staff-booking");
    await db.rpc("pricing_inputs", {});
    expect(state.log).not.toContain("sign:platform_server");
    await reserveAsStaff(db, TENANT, { channel: "walk_in", lines: [] });
    const i = state.log.indexOf("sign:platform_server");
    expect(i).toBeGreaterThan(state.log.indexOf("send:pricing_inputs:authenticated"));
    // The writer reads the session itself, just before it signs.
    expect(state.log.slice(i - 1, i + 2)).toEqual([
      "session",
      "sign:platform_server",
      "send:create_order:platform_server",
    ]);
  });

  it("no session when the price writer is asked: it throws, and nothing is sent as platform_server", async () => {
    const { reserveAsStaff } = await import("./staff-booking");
    const db = await staff();
    state.session = null;
    await expect(
      reserveAsStaff(db, TENANT, { channel: "walk_in", lines: [] }),
    ).rejects.toThrow(/no session/);
    expect(sent).toEqual([]);
    expect(state.log.filter((l) => l.startsWith("sign:"))).toEqual([]);
  });
});
