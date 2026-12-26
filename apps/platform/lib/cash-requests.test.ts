import { describe, expect, it } from "vitest";
import type { CloseRequest } from "./cash-close";
import { loadCard, outcomeOf, recordEntry, sendClose } from "./cash-requests";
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

describe("the figures moved while the form was open", () => {
  const sent = {
    location_id: "l",
    business_date: "2027-01-08",
    opening_float: 0,
    counted_cash: 0,
    cash_removed: 0,
    cash_removed_before: 0,
    seen: figures,
    note: "Counted twice",
    idempotency_key: "k",
  } satisfies CloseRequest;
  const moved = { ok: false, reason: "figures_changed", figures };
  const row = (bucket: string, amount: number, undone?: boolean) => ({
    source: "payment", id: `${bucket}${amount}`, bucket, amount, undone,
  });
  it("the refusal says how much of them was undone, read anew", async () => {
    const { db } = fake({
      close_cash: moved,
      cash_close_preview: {
        ...preview(false),
        rows: [
          row("cash_in", 500_000),
          row("cash_refunds", -500_000, true),
          row("cash_refunds", -30_000),
          row("deposit_cash_out", -200_000, true),
        ],
      },
    });
    expect(await sendClose(db, "t", sent)).toEqual({
      ...moved,
      undone: { cash_refunds: 500_000, deposit_cash_out: 200_000 },
    });
  });
  it("and without that answer it is the refusal as it came", async () => {
    const { db } = fake({ close_cash: moved });
    expect(await sendClose(db, "t", sent)).toEqual(moved);
  });
});

describe("closing with another float than the last close left", () => {
  const today = "2027-01-08";
  const drawer = (more: Record<string, unknown> = {}) => ({
    ...preview(false),
    float_carried: 190_000,
    last_close: { business_date: "2027-01-07" },
    ...more,
  });
  const request = (opening_float: number, note: string | null = null) =>
    ({
      location_id: "l",
      business_date: today,
      opening_float,
      counted_cash: opening_float,
      cash_removed: 0,
      cash_removed_before: 0,
      seen: figures,
      note,
      idempotency_key: "k",
    }) satisfies CloseRequest;
  const closed = { ok: true, close_id: "c" };
  const send = async (shown: unknown, sent: CloseRequest) => {
    const { db, calls } = fake({
      cash_close_preview: shown,
      close_cash: closed,
    });
    return {
      answer: await sendClose(db, "t", sent),
      written: calls.filter((c) => c.fn === "close_cash").map((c) => c.args),
    };
  };

  it.each([
    ["1,850, less", 185_000],
    ["1,950, more", 195_000],
  ])("%s, and no note: refused, nothing written", async (_, float) => {
    for (const note of [null, "", "   "])
      expect(await send(drawer(), request(float, note))).toEqual({
        answer: {
          ok: false,
          reason: "note_needed",
          float_carried: 190_000,
          float_from: "2027-01-07",
        },
        written: [],
      });
  });
  it("with a note, or with the float that was left: sent as it is", async () => {
    for (const sent of [
      request(185_000, "Coins to the van"),
      request(195_000, "Coins added"),
      request(190_000),
    ])
      expect(await send(drawer(), sent)).toEqual({
        answer: closed,
        written: [{ p_tenant_id: "t", p_close: sent }],
      });
  });
  it("a first close has nothing to compare with", async () => {
    const first = drawer({
      float_carried: null,
      last_close: null,
      reopened_float: null,
    });
    expect((await send(first, request(185_000))).answer).toEqual(closed);
  });
  it("after the only close was reopened: compared with that close's own float", async () => {
    const reopened = drawer({
      float_carried: null,
      last_close: null,
      reopened_float: 190_000,
    });
    for (const float of [140_000, 195_000]) {
      expect(await send(reopened, request(float))).toEqual({
        answer: { ok: false, reason: "note_needed", reopened_float: 190_000 },
        written: [],
      });
      expect(
        (await send(reopened, request(float, "Owner took it"))).answer,
      ).toEqual(closed);
    }
    expect((await send(reopened, request(190_000))).answer).toEqual(closed);
  });
  it("a resend of a close that was saved is not asked for a note", async () => {
    // Its answer was lost. The last close is now this very one: 5,000 left.
    const after = { float_carried: 500_000 };
    for (const shown of [
      drawer({ ...after, closed_today: true }),
      drawer({ ...after, today: "2027-01-09" }),
    ])
      expect((await send(shown, request(190_000))).answer).toEqual(closed);
  });
  it("when the drawer can't be read, nothing is written", async () => {
    for (const [code, reason] of [
      ["57014", "try_again"],
      ["40P01", "try_again"],
      ["", "try_again"],
      ["PGRST202", "unavailable"],
      ["XX000", "failed"],
    ]) {
      const asked: string[] = [];
      const db: CashDb = {
        rpc: async (fn) => {
          asked.push(fn);
          return { data: null, error: { code, message: "" } };
        },
      };
      expect(await sendClose(db, "t", request(190_000))).toEqual({
        ok: false,
        reason,
      });
      expect(asked).toEqual(["cash_close_preview"]);
    }
    expect(
      await send({ ok: false, reason: "not_allowed" }, request(190_000)),
    ).toEqual({ answer: { ok: false, reason: "not_allowed" }, written: [] });
  });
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

describe("an entry sent again after its answer was lost", () => {
  /** The database as the real functions answer: a known key only for the very same entry. */
  const ledger = () => {
    const rows = new Map<string, string>();
    const db: CashDb = {
      rpc: async (fn, args) => {
        if (!fn.startsWith("record_")) return { data: preview(false), error: null };
        const sent = (args.p_expense ?? args.p_collection) as { idempotency_key: string };
        const known = rows.get(sent.idempotency_key);
        const same = known === JSON.stringify(sent);
        if (known === undefined) rows.set(sent.idempotency_key, JSON.stringify(sent));
        return {
          data:
            known === undefined || same
              ? { ok: true, repeat: same, at: "x", expense_id: "e", collection_id: "c" }
              : { ok: false, reason: "key_reused" },
          error: null,
        };
      },
    };
    return { db, rows };
  };
  const expense = {
    kind: "expense" as const,
    request: {
      location_id: "l",
      amount: 100_000,
      category: "fuel",
      description: "Van fuel",
      paid_by: "o",
      idempotency_key: "k",
    },
  };
  const notVoided = async () => false;

  for (const entry of [expense, collection(true)])
    it(`${entry.kind}: the same one is a repeat and is there once; another amount typed over it is refused, never said to be saved`, async () => {
      const { db, rows } = ledger();
      // Stored, and its answer lost on the way.
      await recordEntry(db, "t", entry, notVoided);
      const typedOver = {
        ...entry,
        request: { ...entry.request, amount: 50_000 },
      } as typeof entry;
      expect(await recordEntry(db, "t", typedOver, notVoided)).toEqual({
        ok: false,
        reason: "key_reused",
      });
      expect(await recordEntry(db, "t", entry, notVoided)).toMatchObject({
        ok: true,
        repeat: true,
      });
      expect([...rows.values()]).toEqual([JSON.stringify(entry.request)]);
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
  it("only keeps the form open on 'please try again', and after a lost answer: the form has the key", () => {
    for (const reason of ["try_again", "no_answer"])
      expect(outcomeOf({ ok: false, reason })).toEqual({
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
