import { afterEach, describe, expect, it, vi } from "vitest";
import { cashCall, readPreview, type CashDb } from "./cash-save";

function db(
  result: { data?: unknown; error?: { code?: string; message: string } | null },
  calls: unknown[] = [],
): CashDb {
  return {
    rpc: async (fn, args) => {
      calls.push([fn, args]);
      return { data: result.data ?? null, error: result.error ?? null };
    },
  };
}
const err = (code: string, message = "x") => ({ error: { code, message } });

afterEach(() => vi.restoreAllMocks());

describe("cashCall", () => {
  it.each(["55P03", "57014", "40P01"])(
    "%s is try_again: nothing was written",
    async (code) => {
      expect(await cashCall(db(err(code)), "close_cash", {})).toEqual({
        ok: false,
        reason: "try_again",
      });
    },
  );
  it.each(["PGRST202", "42883"])(
    "%s, a database without the function, is unavailable",
    async (code) => {
      expect(await cashCall(db(err(code)), "close_cash", {})).toEqual({
        ok: false,
        reason: "unavailable",
      });
    },
  );
  it("22023 is invalid_request; anything else failed, whatever its message says", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await cashCall(db(err("22023")), "close_cash", {})).toEqual({
      ok: false,
      reason: "invalid_request",
    });
    expect(
      await cashCall(db(err("P0001", "try_again")), "close_cash", {}),
    ).toEqual({
      ok: false,
      reason: "failed",
    });
    expect(log).toHaveBeenCalledOnce();
  });
  it("passes the arguments and the database's own answers on, untouched", async () => {
    const calls: unknown[] = [];
    const answer = {
      ok: false,
      reason: "figures_changed",
      figures: { cash_in: 1 },
    };
    const args = { p_tenant_id: "t", p_close: { seen: { cash_in: 0 } } };
    expect(
      await cashCall(db({ data: answer }, calls), "close_cash", args),
    ).toBe(answer);
    expect(calls).toEqual([["close_cash", args]]);
    expect(await cashCall(db({ data: null }), "close_cash", {})).toEqual({
      ok: false,
      reason: "failed",
    });
  });
});

describe("readPreview", () => {
  it("before the migrations the page is told it is not available; another error is a failed read", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await readPreview(db(err("PGRST202")), "t", "l")).toEqual({
      kind: "unavailable",
    });
    expect(await readPreview(db(err("42883")), "t", "l")).toEqual({
      kind: "unavailable",
    });
    expect(await readPreview(db(err("XX000")), "t", "l")).toEqual({
      kind: "failed",
    });
    expect(log).toHaveBeenCalledOnce();
  });
});

describe("a call that never came back", () => {
  it("is 'no answer', never 'nothing was saved'", async () => {
    const db = {
      rpc: async () => ({ data: null, error: { code: "", message: "fetch" } }),
    };
    expect(await cashCall(db, "record_cash_expense", {})).toEqual({
      ok: false,
      reason: "no_answer",
    });
  });
});
