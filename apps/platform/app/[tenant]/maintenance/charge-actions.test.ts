/**
 * What the extra-charge actions send, and what they give back: the
 * mechanic's two here, the order page's two from its own file. The session
 * and the database are stand-ins; the functions themselves are tested in
 * tests/db/staff-charges.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/session", () => ({
  requireMembership: async () => ({
    membership: { role: "mechanic", tenant: { id: "t1", slug: "bsr", currency: "THB" } },
  }),
}));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/order-data", () => ({}));
vi.mock("@/lib/order-calls", async (original) => ({
  ...(await original<typeof import("@/lib/order-calls")>()),
  orderCall: state.call,
}));

const { addUnitCharge, readUnitChargeTarget } = await import("./charge-actions");
const { addStaffCharge, recordDeposit, voidStaffCharge } = await import("../orders/[id]/actions");

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const typed = {
  unitId: id(1),
  reason: "damage" as const,
  amount: 80_000,
  note: "Left mirror",
  idempotencyKey: id(2),
};
const sent = {
  unit_id: id(1),
  reason: "damage",
  amount: 80_000,
  note: "Left mirror",
  idempotency_key: id(2),
};
const base = { slug: "bsr", orderId: id(3) };
const invalid = { ok: false, refusal: { ok: false, reason: "invalid_request" } };

beforeEach(() => {
  state.call.mockReset().mockResolvedValue({ ok: true });
});

describe("the mechanic's", () => {
  it("adds with the hand-over shown, and answers saved and nothing else", async () => {
    state.call.mockResolvedValue({ ok: true, order_id: id(3), amount: 80_000 });
    expect(await addUnitCharge("bsr", typed, id(4))).toEqual({ ok: true });
    expect(state.call.mock.calls.map((c) => c.slice(1))).toEqual([
      ["add_unit_charge", { p_tenant_id: "t1", p_request: { ...sent, handover_id: id(4) } }],
    ]);
  });

  it("no hand-over, or a request that isn't one: nothing is sent", async () => {
    expect(await addUnitCharge("bsr", typed, "")).toEqual(invalid);
    expect(await addUnitCharge("bsr", { ...typed, amount: 0 }, id(4))).toEqual(invalid);
    expect(state.call).not.toHaveBeenCalled();
  });

  it("reads the hand-over: its four fields and no other, or the refusal", async () => {
    const target = { ok: true, state: "out", since: "2026-12-21T03:05:00Z", handover_id: id(4) };
    state.call.mockResolvedValue({ ...target, order_id: id(3) });
    expect(await readUnitChargeTarget("bsr", id(1))).toEqual(target);
    expect(state.call.mock.calls[0].slice(1)).toEqual([
      "unit_charge_target",
      { p_tenant_id: "t1", p_unit_id: id(1) },
    ]);
    state.call.mockResolvedValue({ ok: false, reason: "not_rented" });
    expect(await readUnitChargeTarget("bsr", id(1))).toEqual({ ok: false, reason: "not_rented" });
    expect(await readUnitChargeTarget("bsr", "x")).toEqual({ ok: false, reason: "not_found" });
    expect(state.call).toHaveBeenCalledTimes(2);
  });
});

describe("the order page's", () => {
  it("adds on this order, with no hand-over", async () => {
    expect(await addStaffCharge(base, typed)).toEqual({ ok: true });
    expect(state.call.mock.calls.map((c) => c.slice(1))).toEqual([
      ["add_staff_charge", { p_tenant_id: "t1", p_request: { ...sent, order_id: id(3) } }],
    ]);
  });

  it("removes with the reason typed; money on it comes back as the database said it", async () => {
    state.call.mockResolvedValue({ ok: false, reason: "has_payments" });
    expect(await voidStaffCharge(base, id(5), "Typed twice")).toEqual({
      ok: false,
      refusal: { ok: false, reason: "has_payments" },
    });
    expect(state.call.mock.calls[0].slice(1)).toEqual([
      "void_staff_charge",
      { p_tenant_id: "t1", p_request: { charge_id: id(5), reason: "Typed twice" } },
    ]);
    expect(await voidStaffCharge(base, "x", "Typed twice")).toEqual(invalid);
    expect(await voidStaffCharge(base, id(5), "x".repeat(501))).toEqual(invalid);
    expect(state.call).toHaveBeenCalledTimes(1);
  });
});

describe("a deposit: the method goes with money that changes hands, and with no other", () => {
  const money = { amount: 80_000, method: "cash" as const, note: null, idempotencyKey: id(2) };
  const deposit = {
    order_id: id(3),
    amount: 80_000,
    idempotency_key: id(2),
  };
  it.each([
    ["deposit_in", undefined, { ...deposit, kind: "deposit_in", method: "cash" }],
    [
      "deposit_out",
      id(6),
      { ...deposit, kind: "deposit_out", method: "cash", deposit_source_id: id(6) },
    ],
    ["deposit_capture", id(6), { ...deposit, kind: "deposit_capture", deposit_source_id: id(6) }],
  ] as const)("%s", async (kind, sourceId, p_deposit) => {
    expect(await recordDeposit(base, { ...money, kind, sourceId })).toEqual({ ok: true });
    expect(state.call.mock.calls.map((c) => c.slice(1))).toEqual([
      ["record_deposit", { p_tenant_id: "t1", p_deposit }],
    ]);
  });
});
