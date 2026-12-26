/**
 * What the money actions of the order page send for "Credit card", the
 * bank's terminal, and what they never send. The session and the database
 * are stand-ins; the rules themselves are in tests/db/credit-card.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/session", () => ({
  requireMembership: async () => ({
    membership: { role: "staff", tenant: { id: "t1", slug: "bsr", currency: "THB" } },
  }),
}));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/order-data", () => ({ readOrderView: async () => ({ ok: false }) }));
vi.mock("@/lib/order-calls", async (original) => ({
  ...(await original<typeof import("@/lib/order-calls")>()),
  orderCall: state.call,
}));

const { recordDeposit, takeOrderMoney, refundOrder } = await import("./actions");

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const base = { slug: "bsr", orderId: id(1) };
const money = { amount: 50_000, method: "terminal" as const, idempotencyKey: id(2) };
const invalid = { ok: false, refusal: { ok: false, reason: "invalid_request" } };

beforeEach(() => {
  state.call.mockReset().mockResolvedValue({ ok: true });
});

describe("Credit card in the money actions", () => {
  it("a payment is sent as terminal", async () => {
    const press = {
      way: "terminal" as const,
      note: null,
      rental: { amount: 50_000, key: id(2) },
      deposit: null,
      shown: { rentalOpen: 50_000, depositDue: 0 },
    };
    await takeOrderMoney(base, press, false);
    expect(state.call.mock.calls[0][1]).toBe("take_order_money");
    expect(JSON.stringify(state.call.mock.calls[0][2])).toContain('"method":"terminal"');
  });
  const refund = { ...money, note: null, lowers: 40_000, total: 75_000, credit: 10_000 };
  it("a refund is sent with its payment; without one nothing is sent", async () => {
    expect(await refundOrder(base, { ...refund, paymentId: null })).toEqual(invalid);
    expect(await refundOrder(base, { ...refund, paymentId: "x" })).toEqual(invalid);
    expect(state.call).not.toHaveBeenCalled();
    await refundOrder(base, { ...refund, paymentId: id(3) });
    expect(state.call.mock.calls[0][1]).toBe("refund_order");
    expect(JSON.stringify(state.call.mock.calls[0][2])).toContain(`"payment_id":"${id(3)}"`);
  });
  it("a refund goes with the three numbers the window showed, and nothing else", async () => {
    await refundOrder(base, { ...refund, method: "cash", paymentId: null });
    expect(state.call.mock.calls[0][2]).toEqual({
      p_tenant_id: "t1",
      p_request: {
        order_id: id(1),
        amount: 50_000,
        method: "cash",
        idempotency_key: id(2),
        lowers: 40_000,
        total: 75_000,
        credit: 10_000,
      },
    });
    state.call.mockClear();
    for (const wrong of [{ lowers: -1 }, { total: 1.5 }, { credit: undefined }])
      expect(await refundOrder(base, { ...refund, method: "cash", paymentId: null, ...wrong } as never)).toEqual(invalid);
    expect(state.call).not.toHaveBeenCalled();
  });
  it("a deposit is never sent, taken, given back or kept", async () => {
    for (const kind of ["deposit_in", "deposit_out", "deposit_capture"] as const)
      expect(await recordDeposit(base, { ...money, kind, sourceId: id(4) } as never)).toEqual(invalid);
    expect(state.call).not.toHaveBeenCalled();
    const deposit = { amount: 200_000, key: id(3) };
    expect(
      await takeOrderMoney(
        base,
        { way: "terminal", note: null, rental: null, deposit, shown: { rentalOpen: 0, depositDue: 200_000 } },
        false,
      ),
    ).toEqual(invalid);
    expect(state.call).not.toHaveBeenCalled();
  });
});
