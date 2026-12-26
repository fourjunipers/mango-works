/**
 * Check-out PR 2: what the pickup and Return actions send for the readings.
 * The session and the database are stand-ins; the request itself is checked
 * against the database in tests/db/handover-checks.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  call: vi.fn(),
  late: vi.fn(),
  setup: vi.fn(),
  unitSetup: vi.fn(),
  recordSetup: vi.fn(),
  unit: "km" as "km" | "mi",
  role: "staff",
}));

vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/session", () => ({
  requireMembership: async () => ({
    membership: {
      role: state.role,
      tenant: { id: "t1", slug: "bsr", currency: "THB", distanceUnit: state.unit },
    },
  }),
}));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/order-data", () => ({}));
vi.mock("@/lib/new-order-data", () => ({}));
vi.mock("@/lib/handover-checks-data", () => ({
  readHandoverSetup: state.setup,
  readUnitSetup: state.unitSetup,
  readRecordSetup: state.recordSetup,
}));
vi.mock("@/lib/order-calls", async (original) => ({
  ...(await original<typeof import("@/lib/order-calls")>()),
  orderCall: state.call,
}));
vi.mock("@/lib/order-changes", async (original) => ({
  ...(await original<typeof import("@/lib/order-changes")>()),
  changeContext: async () => ({
    tenantId: "t1",
    orderId: ORDER,
    read: { order: { status: "booked" } },
    rentals: [],
    reservations: [],
    now: new Date(),
  }),
  lateChargeFor: state.late,
}));

const ORDER = "00000000-0000-4000-8000-0000000000a1";
const RENTAL = "00000000-0000-4000-8000-0000000000b1";
const base = { slug: "bsr", orderId: ORDER };
const { correctReading, pickUp } = await import("./actions");
const { returnRental } = await import("./change-actions");
const { correctSetup, handoverSetup, swapOutSetup } = await import("./handover-actions");

const reading = {
  rentalId: RENTAL,
  odometer: 12_100,
  unit: "km" as const,
  fuel: null,
  confirmLower: false,
  reason: null,
};
const IN_KM = { odometer_km: 12_100, odometer_typed: 12_100, odometer_unit: "km" };

beforeEach(() => {
  state.unit = "km";
  state.call.mockReset().mockResolvedValue({ ok: true });
  state.setup.mockReset().mockResolvedValue({ unit: "km", vehicles: [] });
  state.late.mockReset().mockResolvedValue({
    ok: true,
    preview: { late: true, lateFrom: "2026-12-06T02:30:00.000Z", amount: 30_000 },
    charge: { kind: "late_return", total: "30000" },
    waive: null,
  });
});

describe("pickUp()", () => {
  const request = () => state.call.mock.lastCall?.[2].p_request;

  it("sends one entry per vehicle under 'checks'", async () => {
    expect(await pickUp(base, [RENTAL], [reading])).toEqual({ ok: true });
    expect(request()).toEqual({
      rental_ids: [RENTAL],
      checks: [{ rental_id: RENTAL, ...IN_KM }],
    });
    await pickUp(base, null, [{ ...reading, confirmLower: true }]);
    expect(request()).toEqual({ checks: [{ rental_id: RENTAL, ...IN_KM, confirm_lower: true }] });
  });

  it("a yes is about the reading its question named: passed on only when the database asks about that one", async () => {
    const lower = (current: number) => ({
      ok: false, reason: "lower_reading", rental_id: RENTAL, unit_id: "u", current,
    });
    const yes = { ...reading, confirmLower: true, confirmedKm: 13_000 };
    const checks = () => state.call.mock.calls.map((c) => c[2].p_request.checks[0]);
    state.call.mockResolvedValueOnce(lower(13_000));
    expect(await pickUp(base, null, [yes])).toEqual({ ok: true });
    expect(checks()).toEqual([
      { rental_id: RENTAL, ...IN_KM },
      { rental_id: RENTAL, ...IN_KM, confirm_lower: true },
    ]);
    // It rose to 14,000 meanwhile: asked again, and nothing was confirmed.
    state.call.mockReset().mockResolvedValueOnce(lower(14_000));
    expect(await pickUp(base, null, [yes])).toEqual({ ok: false, refusal: lower(14_000) });
    expect(checks()).toEqual([{ rental_id: RENTAL, ...IN_KM }]);
  });

  const two = "00000000-0000-4000-8000-0000000000b2";
  const asks = (rental_id: string, current: number) => ({
    ok: false, reason: "lower_reading", rental_id, unit_id: "u", current,
  });
  const confirmed = () =>
    state.call.mock.calls.map((c) =>
      c[2].p_request.checks.map((e: Record<string, unknown>) => e.confirm_lower ?? false),
    );

  it("two vehicles, a yes for each: both are passed on, one after the other, and the pickup is saved", async () => {
    const yes = { ...reading, confirmLower: true, confirmedKm: 13_000 };
    state.call.mockResolvedValueOnce(asks(RENTAL, 13_000)).mockResolvedValueOnce(asks(two, 14_000));
    expect(
      await pickUp(base, null, [yes, { ...yes, rentalId: two, confirmedKm: 14_000 }]),
    ).toEqual({ ok: true });
    expect(confirmed()).toEqual([[false, false], [true, false], [true, true]]);
  });

  it("a yes for one, and the other vehicle is lower only now: asked about that one, and nothing is confirmed for it", async () => {
    const yes = { ...reading, confirmLower: true, confirmedKm: 13_000 };
    state.call.mockResolvedValueOnce(asks(RENTAL, 13_000)).mockResolvedValueOnce(asks(two, 14_000));
    expect(await pickUp(base, null, [yes, { ...reading, rentalId: two }])).toEqual({
      ok: false,
      refusal: asks(two, 14_000),
    });
    expect(confirmed()).toEqual([[false, false], [true, false]]);
  });

  // 100.0 km shows as 62.1 mi, and 62.1 mi is 99.9 km.
  it("62.1 mi on a vehicle at 100.0 km: a pickup, a return and Correct reading ask nothing", async () => {
    const miles = { ...reading, unit: "mi" as const, odometer: 62.1 };
    const P = new Date(Date.now() - 60_000).toISOString();
    const shown = { pricedAs: "booked", late: true, amount: 30_000, freeBooking: false };
    for (const save of [
      () => pickUp(base, null, [miles]),
      () => returnRental("bsr", ORDER, RENTAL, "now", null, null, null, P, shown as never, miles),
      () => correctReading(base, two, miles),
    ]) {
      state.call.mockReset().mockResolvedValue({ ok: true }).mockResolvedValueOnce(asks(RENTAL, 100));
      expect(await save()).toEqual({ ok: true });
      expect(state.call).toHaveBeenCalledTimes(2);
      state.call.mockReset().mockResolvedValueOnce(asks(RENTAL, 100.1));
      expect(await save()).toEqual({ ok: false, refusal: asks(RENTAL, 100.1) });
    }
  });

  it("with no vehicle to read sends no key at all, as before", async () => {
    await pickUp(base, null, null);
    expect(request()).toBeNull();
    await pickUp(base, [RENTAL], null);
    expect(request()).toEqual({ rental_ids: [RENTAL] });
  });

  it("before the start: the yes goes along, and only then", async () => {
    await pickUp(base, [RENTAL], [reading], true);
    expect(request()).toEqual({
      rental_ids: [RENTAL],
      early: true,
      checks: [{ rental_id: RENTAL, ...IN_KM }],
    });
    await pickUp(base, null, null, true);
    expect(request()).toEqual({ early: true });
    // Only a true yes: whatever else a caller sends is none.
    await pickUp(base, [RENTAL], null, "yes" as never);
    expect(request()).toEqual({ rental_ids: [RENTAL] });
  });

  it("a wrong shape is refused and nothing is sent", async () => {
    for (const bad of [[], [{ ...reading, fuel: 9 }], "x"])
      expect(await pickUp(base, null, bad as never)).toMatchObject({
        ok: false,
        refusal: { reason: "invalid_request" },
      });
    expect(state.call).not.toHaveBeenCalled();
  });
});

describe("returnRental() with a check-in (point 5)", () => {
  const shown = { pricedAs: "booked", late: true, amount: 30_000, freeBooking: false } as const;
  const back = (P: string, check: unknown, figures: object = shown) =>
    returnRental("bsr", ORDER, RENTAL, "now", null, null, null, P, figures as never, check as never);
  const requests = () => state.call.mock.calls.map((c) => c[2].p_request);

  it("confirmed as lower, it sends the same returned_at, priced_at and late_charge again", async () => {
    const P = new Date(Date.now() - 60_000).toISOString();
    const lower = { ok: false, reason: "lower_reading", rental_id: RENTAL, unit_id: "u", current: 13_000 };
    state.call.mockResolvedValueOnce(lower);
    expect(await back(P, reading)).toEqual({ ok: false, refusal: lower });
    expect(await back(P, { ...reading, confirmLower: true })).toEqual({ ok: true });
    const [first, second] = requests();
    expect(first).toEqual({
      returned_at: P,
      priced_at: P,
      late_charge: { kind: "late_return", total: "30000" },
      check_in: IN_KM,
    });
    expect(second).toEqual({ ...first, check_in: { ...IN_KM, confirm_lower: true } });
  });

  it("a yes about 13,000 when the vehicle shows 14,000 by now: asked again; about 13,000 still: passed on", async () => {
    const P = new Date(Date.now() - 60_000).toISOString();
    const lower = (current: number) => ({
      ok: false, reason: "lower_reading", rental_id: RENTAL, unit_id: "u", current,
    });
    const yes = { ...reading, confirmLower: true, confirmedKm: 13_000 };
    state.call.mockResolvedValueOnce(lower(14_000));
    expect(await back(P, yes)).toEqual({ ok: false, refusal: lower(14_000) });
    expect(requests().map((r) => r.check_in)).toEqual([IN_KM]);
    state.call.mockReset().mockResolvedValueOnce(lower(13_000)).mockResolvedValueOnce({ ok: true });
    expect(await back(P, yes)).toEqual({ ok: true });
    const [first, second] = requests();
    expect(second).toEqual({ ...first, check_in: { ...IN_KM, confirm_lower: true } });
  });

  it("more than 30 minutes after it was priced: stale_price, nothing sent, the yes to the reading does not carry the old figure through", async () => {
    const P = new Date(Date.now() - 31 * 60_000).toISOString();
    expect(await back(P, { ...reading, confirmLower: true })).toMatchObject({
      ok: false,
      refusal: { reason: "stale_price" },
    });
    expect(state.call).not.toHaveBeenCalled();
  });

  it("the late charge is another figure now: total_changed, nothing sent", async () => {
    const P = new Date(Date.now() - 60_000).toISOString();
    expect(
      await back(P, { ...reading, confirmLower: true }, { ...shown, amount: 20_000 }),
    ).toMatchObject({ ok: false, refusal: { reason: "total_changed" } });
    expect(state.call).not.toHaveBeenCalled();
  });

  it("no vehicle to read: no check_in key; a wrong shape is refused", async () => {
    const P = new Date(Date.now() - 60_000).toISOString();
    await back(P, null);
    expect(requests()[0]).not.toHaveProperty("check_in");
    state.call.mockClear();
    expect(await back(P, { ...reading, odometer: "12" })).toMatchObject({
      ok: false,
      refusal: { reason: "invalid_request" },
    });
    expect(state.call).not.toHaveBeenCalled();
  });
});

describe("handoverSetup() (point 6: a retry loads the shop's unit first)", () => {
  it("reads the unit from the shop at every call", async () => {
    await handoverSetup(base, "reserved", [RENTAL]);
    state.unit = "mi";
    await handoverSetup(base, "reserved", [RENTAL]);
    expect(state.setup.mock.calls.map((c) => c[1])).toEqual(["km", "mi"]);
  });

  it("a driver gets the answer of an order that isn't there, and nothing is read", async () => {
    state.unit = "km";
    state.role = "driver";
    state.setup.mockClear();
    try {
      for (const stage of ["reserved", "out"] as const)
        expect(await handoverSetup(base, stage, [RENTAL])).toEqual({ unit: "km", vehicles: [] });
      expect(state.setup).not.toHaveBeenCalled();
    } finally {
      state.role = "staff";
    }
  });
});

describe("Swap's 'Going out' and Correct reading (check-out PR 3)", () => {
  const UNIT = "00000000-0000-4000-8000-0000000000c1";
  const RECORD = "00000000-0000-4000-8000-0000000000d1";
  const none = { unit: "km", vehicles: [] };
  const as = async (role: string, run: () => Promise<void>) => {
    state.role = role;
    state.unitSetup.mockReset().mockResolvedValue("read");
    state.recordSetup.mockReset().mockResolvedValue("read");
    try {
      await run();
    } finally {
      state.role = "staff";
    }
  };

  it("the vehicle chosen is read for whoever may swap, in the shop's unit now; nothing for a driver or a malformed id", async () => {
    await as("staff", async () => {
      expect(await swapOutSetup("bsr", RENTAL, UNIT)).toBe("read");
      expect(state.unitSetup).toHaveBeenCalledWith("t1", "km", RENTAL, UNIT);
      expect(await swapOutSetup("bsr", RENTAL, "x")).toBeNull();
    });
    await as("driver", async () => {
      expect(await swapOutSetup("bsr", RENTAL, UNIT)).toEqual(none);
      expect(state.unitSetup).not.toHaveBeenCalled();
    });
  });

  it("a record is read for an owner or a manager only", async () => {
    for (const role of ["owner", "manager"])
      await as(role, async () => {
        expect(await correctSetup(base, RECORD)).toBe("read");
        expect(state.recordSetup).toHaveBeenCalledWith("t1", "km", ORDER, RECORD);
      });
    for (const role of ["staff", "mechanic", "driver"])
      await as(role, async () => {
        expect(await correctSetup(base, RECORD)).toEqual(none);
        expect(state.recordSetup).not.toHaveBeenCalled();
      });
  });

  it("a correction is sent as one record's reading, with no rental and no price; a wrong shape is refused", async () => {
    expect(await correctReading(base, RECORD, { ...reading, confirmLower: true })).toEqual({ ok: true });
    expect(state.call).toHaveBeenCalledWith(expect.anything(), "correct_check", {
      p_tenant_id: "t1",
      p_order_id: ORDER,
      p_inspection_id: RECORD,
      p_request: { ...IN_KM, confirm_lower: true },
    });
    // A yes is about the reading its question named (withYes()).
    const lower = (current: number) => ({
      ok: false, reason: "lower_reading", rental_id: RENTAL, unit_id: "u", current,
    });
    const yes = { ...reading, confirmLower: true, confirmedKm: 13_000 };
    const requests = () => state.call.mock.calls.map((c) => c[2].p_request);
    state.call.mockReset().mockResolvedValueOnce(lower(14_000));
    expect(await correctReading(base, RECORD, yes)).toEqual({ ok: false, refusal: lower(14_000) });
    expect(requests()).toEqual([IN_KM]);
    state.call.mockReset().mockResolvedValueOnce(lower(13_000)).mockResolvedValueOnce({ ok: true });
    expect(await correctReading(base, RECORD, yes)).toEqual({ ok: true });
    expect(requests()).toEqual([IN_KM, { ...IN_KM, confirm_lower: true }]);
    state.call.mockReset();
    for (const [id, check] of [["x", reading], [RECORD, { ...reading, fuel: 9 }], [RECORD, null]])
      expect(await correctReading(base, id as string, check as never)).toMatchObject({
        ok: false,
        refusal: { reason: "invalid_request" },
      });
    expect(state.call).not.toHaveBeenCalled();
  });
});
