/**
 * What the payment window's action sends to platform.take_order_money(), and
 * what it answers. The session and the database are stand-ins; the rules
 * themselves are in tests/db/take-order-money*.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TakePress } from "@/lib/take-money";

const state = vi.hoisted(() => ({ call: vi.fn(), read: vi.fn(), view: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));
vi.mock("@/lib/session", () => ({
  requireMembership: async () => ({
    membership: { role: "staff", tenant: { id: "t1", slug: "bsr", currency: "THB" } },
  }),
}));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => ({}) }));
vi.mock("@/lib/order-data", () => ({ readOrderView: state.read }));
vi.mock("@/lib/order-view-read", () => ({ orderViewFrom: state.view }));
vi.mock("@/lib/order-calls", async (original) => ({
  ...(await original<typeof import("@/lib/order-calls")>()),
  orderCall: state.call,
}));

const { readTakeSum, takeOrderMoney } = await import("./actions");

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const base = { slug: "bsr", orderId: id(1) };
const press: TakePress = {
  way: "cash",
  note: "Front desk",
  rental: { amount: 75_000, key: id(2) },
  deposit: { amount: 200_000, key: id(3) },
  shown: { rentalOpen: 75_000, depositDue: 200_000 },
};
/** 250 paid too much, deposit 2,000 taken: the ledger's "open" is not the balance. */
const tooMuch = {
  payments: { balance: -25_000, dues: [], credit: 25_000, paid: 100_000 },
  depositSum: { due: 0, inHand: 200_000, word: { key: "paid" } },
  rentals: [],
};
const sentNow = () => state.call.mock.calls[0][2].p_request;

beforeEach(() => {
  state.call.mockReset().mockResolvedValue({ ok: true, balance: 0 });
  state.read.mockReset().mockResolvedValue({ ok: true });
  state.view.mockReset().mockReturnValue(tooMuch);
});

describe("takeOrderMoney()", () => {
  it("row 1: one call with both parts, their keys, one way, one note and what was shown", async () => {
    await takeOrderMoney(base, press, false);
    expect(state.call).toHaveBeenCalledTimes(1);
    expect(state.call.mock.calls[0][1]).toBe("take_order_money");
    expect(sentNow()).toEqual({
      order_id: id(1),
      method: "cash",
      note: "Front desk",
      rental: { amount: 75_000, idempotency_key: id(2) },
      deposit: { amount: 200_000, idempotency_key: id(3) },
      shown: { rental_open: 75_000, deposit_due: 200_000 },
    });
  });
  it("rows 2 and 4: a part left out is not sent, and both numbers still are", async () => {
    await takeOrderMoney(base, { ...press, deposit: null, note: null }, false);
    expect(sentNow()).toEqual({
      order_id: id(1),
      method: "cash",
      rental: { amount: 75_000, idempotency_key: id(2) },
      shown: { rental_open: 75_000, deposit_due: 200_000 },
    });
  });
  it("the order is read after the press was stored, never before: an old screen stays an old screen", async () => {
    state.read.mockImplementation(async () => {
      expect(state.call).toHaveBeenCalled();
      return { ok: true };
    });
    expect(await takeOrderMoney(base, press, false)).toMatchObject({
      ok: true,
      left: { shown: { rentalOpen: 0, depositDue: 0 }, credit: 25_000 },
    });
  });
  it.each(["figures_changed", "key_reused"])("%s comes back with the order's numbers now", async (reason) => {
    state.call.mockResolvedValue({ ok: false, reason });
    expect(await takeOrderMoney(base, press, false)).toMatchObject({
      ok: false,
      refusal: { reason },
      left: { shown: { rentalOpen: 0, depositDue: 0 } },
    });
    expect(state.call).toHaveBeenCalledTimes(1);
  });
  it("stored, and the order can't be read: still stored", async () => {
    state.read.mockRejectedValue(new Error("gone"));
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await takeOrderMoney(base, press, false)).toEqual({ ok: true, left: null });
  });
  it("a deposit where none was to pay is refused here: no old or made-up screen takes one", async () => {
    for (const rental of [press.rental, null])
      expect(
        await takeOrderMoney(base, { ...press, rental, shown: { rentalOpen: 75_000, depositDue: 0 } }, false),
      ).toMatchObject({ ok: false, refusal: { reason: "invalid_request" } });
    expect(state.call).not.toHaveBeenCalled();
    // More than is asked still goes, while something is.
    await takeOrderMoney(base, { ...press, shown: { rentalOpen: 75_000, depositDue: 1 } }, false);
    expect(state.call).toHaveBeenCalledTimes(1);
  });
  it("sends nothing that isn't whole", async () => {
    for (const wrong of [
      { ...press, rental: null, deposit: null },
      { ...press, rental: { amount: 0, key: id(2) } },
      { ...press, rental: { amount: 1.5, key: id(2) } },
      { ...press, rental: { amount: 1, key: "x" } },
      { ...press, shown: { rentalOpen: -1, depositDue: 0 } },
      { ...press, shown: undefined as never },
      { ...press, way: "card" as never },
    ])
      expect(await takeOrderMoney(base, wrong, false)).toMatchObject({
        ok: false,
        refusal: { reason: "invalid_request" },
      });
    expect(state.call).not.toHaveBeenCalled();
  });
});

describe("readTakeSum()", () => {
  it("250 paid too much, deposit 2,000 taken: 0 and 0 are what the window shows and sends", async () => {
    expect(await readTakeSum(base, false)).toMatchObject({
      shown: { rentalOpen: 0, depositDue: 0 },
      deposit: { kind: "taken", amount: 200_000 },
    });
  });
});
