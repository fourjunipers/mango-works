import { describe, expect, it } from "vitest";
import { loadCard, outcomeOf, recordEntry } from "./cash-requests";
import type { CashDb, CashFunction } from "./cash-save";
import { roles } from "./roles";

const figures = {
  cash_in: 0,
  cash_refunds: 0,
  cash_paid_out: 0,
  cash_collected: 0,
  deposit_cash_in: 0,
  deposit_cash_out: 0,
  removed_before: 0,
};
function fake(answers: Partial<Record<CashFunction, unknown>>) {
  const calls: { fn: CashFunction; args: Record<string, unknown> }[] = [];
  const db: CashDb = {
    rpc: async (fn, args) => {
      calls.push({ fn, args });
      return answers[fn] === undefined
        ? { data: null, error: { code: "PGRST202", message: "" } }
        : { data: answers[fn], error: null };
    },
  };
  return { db, calls };
}
const preview = (closed_today: boolean, collected: string[] = []) => ({
  ok: true,
  closed_today,
  today: "2027-01-08",
  rows: collected.map((id) => ({
    id,
    source: "collection",
    business_date: "2027-01-08",
  })),
  figures,
  drawer_now: 0,
});
const never = async () => {
  throw new Error("not asked");
};
const collection = (asked: boolean, shown: string[] = []) => ({
  kind: "collection" as const,
  asked,
  shown,
  request: {
    location_id: "l",
    amount: 500_000,
    collected_by: "o",
    note: null,
    idempotency_key: "k",
  },
});

describe("recording cash collected", () => {
  it("writes nothing while the day was closed under the open form", async () => {
    const { db, calls } = fake({ cash_close_preview: preview(true) });
    expect(await recordEntry(db, "t", collection(false), never)).toEqual({
      ok: false,
      reason: "closed_since",
    });
    expect(calls.map((c) => c.fn)).toEqual(["cash_close_preview"]);
  });

  it("records it after the question was shown, and before any close", async () => {
    for (const [asked, closed] of [
      [true, true],
      [false, false],
    ] as const) {
      const { db, calls } = fake({
        cash_close_preview: preview(closed),
        record_cash_collection: { ok: true, repeat: false, at: "x" },
      });
      expect(
        await recordEntry(db, "t", collection(asked), never),
      ).toMatchObject({ ok: true, repeat: false, voided: false });
      expect(calls.at(-1)).toEqual({
        fn: "record_cash_collection",
        args: { p_tenant_id: "t", p_collection: collection(asked).request },
      });
    }
  });

  it("writes nothing while a collection the form has not shown is there, closed or not", async () => {
    for (const closed of [false, true]) {
      const { db, calls } = fake({
        cash_close_preview: preview(closed, ["a", "b"]),
        record_cash_collection: { ok: true, repeat: false, at: "x" },
      });
      expect(
        await recordEntry(db, "t", collection(closed, ["a"]), never),
      ).toEqual({ ok: false, reason: "collected_since" });
      expect(calls.map((c) => c.fn)).toEqual(["cash_close_preview"]);
      // Seen now, "b" too: it is another collection, and is recorded.
      expect(
        await recordEntry(db, "t", collection(closed, ["a", "b"]), never),
      ).toMatchObject({ ok: true });
    }
  });

  it("one voided since it was shown is no reason to stop", async () => {
    const { db } = fake({
      cash_close_preview: preview(false, []),
      record_cash_collection: { ok: true, repeat: false, at: "x" },
    });
    expect(
      await recordEntry(db, "t", collection(false, ["a"]), never),
    ).toMatchObject({ ok: true });
  });

  it("says a repeated entry was voided since", async () => {
    const { db } = fake({
      record_cash_collection: {
        ok: true,
        repeat: true,
        at: "x",
        collection_id: "c",
      },
    });
    const asked: string[][] = [];
    const answer = await recordEntry(
      db,
      "t",
      collection(true),
      async (kind, id) => {
        asked.push([kind, id]);
        return true;
      },
    );
    expect(answer).toMatchObject({ ok: true, repeat: true, voided: true });
    expect(asked).toEqual([["collection", "c"]]);
  });
});

describe("what the page does with an answer", () => {
  it("reads the list again whenever something may be on it already", () => {
    expect(
      outcomeOf({ ok: true, repeat: false, at: "x", voided: false }),
    ).toEqual({
      close: true,
      refresh: true,
      notice: "recorded",
    });
    expect(
      outcomeOf({ ok: true, repeat: true, at: "x", voided: false }),
    ).toEqual({
      close: true,
      refresh: true,
      notice: "repeat",
    });
    expect(
      outcomeOf({ ok: true, repeat: true, at: "x", voided: true }),
    ).toEqual({
      close: true,
      refresh: true,
      notice: "repeatVoided",
    });
    for (const reason of [
      "no_answer",
      "key_reused",
      "closed_since",
      "collected_since",
    ])
      expect(outcomeOf({ ok: false, reason })).toEqual({
        close: false,
        refresh: true,
        notice: null,
      });
  });
  it("only keeps the form open on 'please try again'", () => {
    expect(outcomeOf({ ok: false, reason: "try_again" })).toEqual({
      close: false,
      refresh: false,
      notice: null,
    });
  });
});

describe("the Dashboard's card", () => {
  it("is asked for by owners, managers and staff only", async () => {
    for (const role of roles) {
      const { db, calls } = fake({ cash_close_preview: preview(false) });
      const card = await loadCard(db, role, "t", { id: "l" });
      const reads = role === "owner" || role === "manager" || role === "staff";
      expect(card?.kind ?? null, role).toBe(reads ? "ready" : null);
      expect(calls.length, role).toBe(reads ? 1 : 0);
    }
  });
  it("is not there before the migrations, nor for a shop with no location", async () => {
    expect(await loadCard(fake({}).db, "owner", "t", { id: "l" })).toBeNull();
    const { db, calls } = fake({});
    expect(await loadCard(db, "owner", "t", undefined)).toBeNull();
    expect(calls).toEqual([]);
  });
  it("says so when the figures can't be read, and never throws", async () => {
    const db: CashDb = {
      rpc: async () => {
        throw new Error("down");
      },
    };
    expect(await loadCard(db, "owner", "t", { id: "l" })).toEqual({
      kind: "failed",
    });
  });
});
