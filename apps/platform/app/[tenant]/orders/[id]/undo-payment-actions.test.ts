/**
 * What "Undo" sends: the payment and the press's key, nothing else. The
 * rules are in tests/db/undo-payment.test.ts.
 */
import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/session", () => ({
  requireMembership: async () => ({
    membership: { role: "owner", tenant: { id: "t1", slug: "bsr", currency: "THB" } },
  }),
}));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/order-data", () => ({ readOrderView: async () => ({ ok: false }) }));
vi.mock("@/lib/order-calls", async (original) => ({
  ...(await original<typeof import("@/lib/order-calls")>()),
  orderCall: state.call,
}));

const { undoPayment } = await import("./actions");
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const base = { slug: "bsr", orderId: id(1) };

beforeEach(() => {
  state.call.mockReset().mockResolvedValue({ ok: true });
});

it("sends the payment and the key, and no amount", async () => {
  expect(await undoPayment(base, id(2), id(3))).toEqual({ ok: true });
  expect(state.call.mock.calls[0].slice(1)).toEqual([
    "undo_payment",
    { p_tenant_id: "t1", p_request: { payment_id: id(2), idempotency_key: id(3) } },
  ]);
});

it("sends nothing without a payment or a key", async () => {
  for (const [payment, key] of [["x", id(3)], [id(2), "x"]])
    expect(await undoPayment(base, payment, key)).toMatchObject({ ok: false, refusal: { reason: "invalid_request" } });
  expect(state.call).not.toHaveBeenCalled();
});
