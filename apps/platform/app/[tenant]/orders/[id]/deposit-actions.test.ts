/** setOrderDeposit(): what the pencil sends reaches set_order_deposit() as it was shown. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const call = vi.hoisted(() => vi.fn());
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/session", () => ({
  requireMembership: async () => ({ membership: { tenant: { id: "t" } } }),
}));
vi.mock("@/lib/order-changes", () => ({ changeContext: vi.fn(), depositPencilFor: vi.fn() }));
vi.mock("@/lib/order-calls", () => ({
  orderCall: call,
  refused: (refusal: unknown) => ({ ok: false, refusal }),
}));

import { setOrderDeposit } from "./deposit-actions";

const ORDER = "00000000-0000-4000-8000-000000000001";
const RENTAL = "00000000-0000-4000-8000-000000000002";
const key = "00000000-0000-4000-8000-000000000003";
const amounts = [{ rentalId: RENTAL, amount: 500000 }];
const sent = () => call.mock.calls.map((c) => c[2].p_request);

describe("setOrderDeposit()", () => {
  beforeEach(() => call.mockReset().mockResolvedValue({ ok: true }));

  it("as set for the bikes, with each bike's own deposit of today: let through", async () => {
    expect(await setOrderDeposit("bsr", ORDER, { mode: "bikes", amounts, key })).toEqual({ ok: true });
    expect(sent()).toEqual([
      { mode: "bikes", amounts: [{ rental_id: RENTAL, amount: 500000 }], key },
    ]);
  });
  it("as set where no bike has one, and no deposit: no amounts", async () => {
    expect(await setOrderDeposit("bsr", ORDER, { mode: "bikes", key })).toEqual({ ok: true });
    expect(await setOrderDeposit("bsr", ORDER, { mode: "none", key })).toEqual({ ok: true });
    expect(sent()).toEqual([{ mode: "bikes", key }, { mode: "none", key }]);
  });
  it("amounts under No deposit, an own amount without any, and a wrong amount: refused, nothing sent", async () => {
    for (const choice of [
      { mode: "none" as const, amounts, key },
      { mode: "own" as const, key },
      { mode: "bikes" as const, amounts: [{ rentalId: RENTAL, amount: -1 }], key },
      { mode: "bikes" as const, amounts: [], key },
    ])
      expect(await setOrderDeposit("bsr", ORDER, choice)).toMatchObject({
        ok: false,
        refusal: { reason: "invalid_request" },
      });
    expect(call).not.toHaveBeenCalled();
  });
});
