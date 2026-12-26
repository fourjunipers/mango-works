/**
 * A call whose answer never came back (review of the extra charges, B3):
 * the database client then gives an error without a code, and nobody knows
 * whether it was saved. The screens say that ("no_answer"), never "Nothing
 * was changed" (server_error).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ rpc: vi.fn(), writer: vi.fn(), stale: vi.fn() }));
vi.mock("./payments/stale-soon", () => ({ closeStaleSoon: state.stale }));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => ({}) }));
vi.mock("@mango/db/price-writer", () => ({ createPriceWriter: state.writer }));

const { orderCall } = await import("./order-calls");
const db = { rpc: state.rpc } as unknown as Parameters<typeof orderCall>[0];
/** One through the member's own client, one through the price writer. */
const both = ["take_order_money", "add_staff_charge"] as const;

beforeEach(() => {
  state.rpc.mockReset();
  state.stale.mockReset();
  state.writer.mockReset().mockResolvedValue({ rpc: state.rpc });
});

describe("orderCall(): no answer came back", () => {
  it.each(both)("%s: an error without a code is no_answer, and what was typed is in no log", async (fn) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const code of ["", undefined]) {
      state.rpc.mockResolvedValue({
        data: null,
        error: { code, message: "TypeError: fetch failed (Left mirror)" },
      });
      expect(await orderCall(db, fn, {})).toEqual({ ok: false, reason: "no_answer" });
    }
    expect(JSON.stringify(log.mock.calls)).not.toContain("Left mirror");
    log.mockRestore();
  });

  it.each(both)("%s: an error the database gave stays what it was", async (fn) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    for (const [code, message, reason] of [
      ["XX000", "boom", "server_error"],
      ["PGRST202", "no such function", "server_error"],
      ["55P03", "x", "try_again"],
      ["22023", "invalid_request", "invalid_request"],
    ]) {
      state.rpc.mockResolvedValue({ data: null, error: { code, message } });
      expect(await orderCall(db, fn, {}), code).toEqual({ ok: false, reason });
    }
    log.mockRestore();
  });

  it.each(both)("%s: an error nobody expected is logged by its code and the function, never by its text", async (fn) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    state.rpc.mockResolvedValue({
      data: null,
      error: { code: "23514", message: 'violates check "x": Failing row contains (Somchai, 0812345678)' },
    });
    expect(await orderCall(db, fn, {})).toEqual({ ok: false, reason: "server_error" });
    expect(log.mock.calls).toEqual([["order function error", fn, "23514"]]);
    log.mockRestore();
  });

  it("the price writer couldn't be made: nothing was sent, so server_error stays", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    state.writer.mockRejectedValue(new Error("no setting"));
    expect(await orderCall(db, "add_staff_charge", {})).toEqual({ ok: false, reason: "server_error" });
    expect(state.rpc).not.toHaveBeenCalled();
    log.mockRestore();
  });
});

describe("orderCall(): what was done may change what the order's payment link asks for", () => {
  it.each([
    ["named by itself", { p_order_id: "o1" }, {}],
    ["named in the request", { p_request: { order_id: "o1" } }, {}],
    ["named in the answer", { p_rental_id: "r1" }, { order_id: "o1" }],
  ])("the order %s: its pages are looked at", async (_, args, answer) => {
    state.rpc.mockResolvedValue({ data: { ok: true, ...answer }, error: null });
    await orderCall(db, "take_order_money", { p_tenant_id: "t1", ...args });
    expect(state.stale.mock.calls).toEqual([["t1", "o1"]]);
  });
  it("refused, or no order known: nothing (the timer looks at all of them)", async () => {
    state.rpc.mockResolvedValue({ data: { ok: false, reason: "not_found" }, error: null });
    await orderCall(db, "take_order_money", { p_tenant_id: "t1", p_order_id: "o1" });
    state.rpc.mockResolvedValue({ data: { ok: true }, error: null });
    await orderCall(db, "take_order_money", { p_tenant_id: "t1" });
    expect(state.stale).not.toHaveBeenCalled();
  });
});
