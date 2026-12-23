import { describe, expect, it } from "vitest";
import {
  afterAnswer,
  amountText,
  cashMoney,
  closeRequest,
  collectHints,
  collectedToday,
  expectedCash,
  floatFlag,
  openClose,
  previewFrom,
  readAmount,
  readClose,
  rowGroups,
  takenOutAsk,
  typeInto,
  yesterdayNotClosed,
  type CashPreview,
  type CashRow,
  type CloseState,
  type Figures,
} from "./cash-close";

const NONE: Figures = {
  cash_in: 0,
  cash_refunds: 0,
  cash_paid_out: 0,
  cash_collected: 0,
  deposit_cash_in: 0,
  deposit_cash_out: 0,
  removed_before: 0,
};
/** Baht to satang. */
const thb = (baht: number) => Math.round(baht * 100);
const figures = (baht: Partial<Figures>): Figures => ({
  ...NONE,
  ...Object.fromEntries(Object.entries(baht).map(([k, v]) => [k, thb(v)])),
});

const lastClose = {
  id: "00000000-0000-4000-8000-000000000001",
  business_date: "2027-01-07",
  at: "2027-01-07T13:02:00Z",
  closed_by: "nok",
  expected_cash: thb(2000),
  counted_cash: thb(2000),
  difference: 0,
  cash_removed: 0,
};
function preview(more: Partial<CashPreview> = {}): CashPreview {
  return {
    ok: true,
    today: "2027-01-08",
    timezone: "Asia/Bangkok",
    currency: "THB",
    start_date: "2027-01-04",
    last_close: lastClose,
    closed_today: false,
    float_carried: thb(2000),
    reopened_float: null,
    figures: NONE,
    drawer_now: thb(2000),
    rows: [],
    dated_ahead: [],
    other_takings: [],
    ...more,
  };
}
const row = (more: Partial<CashRow>): CashRow => ({
  source: "payment",
  id: "r",
  business_date: "2027-01-08",
  bucket: "cash_in",
  amount: thb(100),
  at: "2027-01-08T03:00:00Z",
  order_id: null,
  order_number: null,
  who: null,
  collected_by: null,
  late: false,
  ...more,
});

function typed(
  state: CloseState,
  fields: Partial<CloseState["typed"]>,
): CloseState {
  return Object.entries(fields).reduce(
    (s, [k, v]) => typeInto(s, k as keyof CloseState["typed"], v as string),
    state,
  );
}

describe("an amount typed", () => {
  it("is read by the platform's one number rule, in the currency's own decimals", () => {
    expect(readAmount("7,730", "THB")).toBe(773_000);
    expect(readAmount("300.50", "THB")).toBe(30_050);
    expect(readAmount("300.505", "THB")).toBe("invalid");
    expect(readAmount("7730", "JPY")).toBe(7730);
    expect(readAmount("7730.5", "JPY")).toBe("invalid");
    expect(readAmount("  ", "THB")).toBeNull();
    expect(readAmount("-5", "THB")).toBe("invalid");
    expect(readAmount("99999999999999999999", "THB")).toBe("invalid");
  });

  it("goes into a box without needless decimals, and comes back the same", () => {
    expect(amountText(200_000, "THB")).toBe("2000");
    expect(amountText(30_050, "THB")).toBe("300.50");
    expect(amountText(7730, "JPY")).toBe("7730");
    for (const [minor, currency] of [
      [200_000, "THB"],
      [30_050, "THB"],
      [5, "THB"],
      [7730, "JPY"],
    ] as const)
      expect(readAmount(amountText(minor, currency), currency)).toBe(minor);
  });

  it("is written with the short symbol, whole amounts without decimals, a minus in front", () => {
    expect(cashMoney(thb(7000), "THB", "en")).toBe("฿7,000");
    expect(cashMoney(-30_050, "THB", "en")).toBe("−฿300.50");
    expect(cashMoney(7000, "JPY", "en")).toBe("¥7,000");
    expect(cashMoney(0, "THB", "th")).toBe("฿0");
  });
});

describe("the sums a person needs while typing", () => {
  it("float 2,000, cash in 9,000, collected 8,000, cash in 4,000: expected 7,000", () => {
    expect(
      expectedCash(
        thb(2000),
        figures({ cash_in: 13_000, cash_collected: 8000 }),
      ),
    ).toBe(thb(7000));
  });

  it("every figure has its own sign, and what a reopened close took out is no movement", () => {
    expect(
      expectedCash(
        thb(7200),
        figures({ cash_in: 1200, cash_refunds: 400, cash_paid_out: 250 }),
      ),
    ).toBe(thb(7750));
    expect(
      expectedCash(
        thb(5100),
        figures({
          cash_in: 600,
          deposit_cash_in: 3000,
          deposit_cash_out: 1500,
        }),
      ),
    ).toBe(thb(7200));
    expect(expectedCash(thb(100), figures({ removed_before: 6000 }))).toBe(
      thb(100),
    );
  });

  it("E7: 7,730 counted against 7,750 is 20 short and needs a note; E10: 6,000 out leaves 1,730", () => {
    const open = openClose(
      preview({
        float_carried: thb(7200),
        figures: figures({
          cash_in: 1200,
          cash_refunds: 400,
          cash_paid_out: 250,
        }),
      }),
      "k",
    );
    const short = readClose(typed(open, { drawer: "7730", takenNow: "6000" }));
    expect(short).toMatchObject({
      expected: thb(7750),
      counted: thb(7730),
      difference: thb(-20),
      nextFloat: thb(1730),
      noteNeeded: true,
      problems: { note: "needed" },
    });
    const noted = readClose(
      typed(open, {
        drawer: "7730",
        takenNow: "6000",
        note: "Wrong change given",
      }),
    );
    expect(noted.problems).toEqual({});
    expect(readClose(typed(open, { drawer: "7750" }))).toMatchObject({
      difference: 0,
      noteNeeded: false,
      problems: {},
    });
  });

  it("E11: expected below 0, counted 0, is over 300.50", () => {
    const open = openClose(
      preview({
        last_close: null,
        float_carried: null,
        figures: figures({ cash_refunds: 300.5 }),
      }),
      "k",
    );
    expect(readClose(typed(open, { float: "0", drawer: "0" }))).toMatchObject({
      expected: -30_050,
      difference: 30_050,
    });
  });

  it("a currency without decimals: the same sums in whole yen", () => {
    const open = openClose(
      preview({
        currency: "JPY",
        float_carried: 2000,
        figures: { ...NONE, cash_in: 13_000, cash_collected: 8000 },
      }),
      "k",
    );
    expect(open.typed.float).toBe("2000");
    expect(
      readClose(typed(open, { drawer: "6980", takenNow: "5000", note: "x" })),
    ).toMatchObject({
      expected: 7000,
      difference: -20,
      nextFloat: 1980,
    });
  });

  it("E15: 2,030 in the drawer and 6,000 already taken out is 8,030 counted, 20 short, next float 2,030; 500 more out: 1,530", () => {
    const open = openClose(
      preview({
        float_carried: thb(7200),
        figures: figures({
          cash_in: 1500,
          cash_refunds: 400,
          cash_paid_out: 250,
          removed_before: 6000,
        }),
      }),
      "k",
    );
    expect(open.typed.before).toBe("6000");
    const again = typed(open, { drawer: "2030", note: "Recount" });
    expect(readClose(again)).toMatchObject({
      counted: thb(8030),
      difference: thb(-20),
      removed: thb(6000),
      nextFloat: thb(2030),
      problems: {},
    });
    expect(readClose(typed(again, { takenNow: "500" }))).toMatchObject({
      removed: thb(6500),
      nextFloat: thb(1530),
    });
    // Put back: lowered to 0 with a note; the count is the drawer alone.
    expect(
      readClose(typed(again, { before: "0", drawer: "8030" })),
    ).toMatchObject({
      counted: thb(8030),
      difference: thb(-20),
      nextFloat: thb(8030),
      noteNeeded: true,
    });
  });

  it("a lowered 'already taken out' needs a note even at a difference of 0; a higher one is refused", () => {
    const open = openClose(
      preview({ figures: figures({ removed_before: 6000 }) }),
      "k",
    );
    expect(
      readClose(typed(open, { before: "0", drawer: "2000" })),
    ).toMatchObject({
      difference: 0,
      noteNeeded: true,
      problems: { note: "needed" },
    });
    expect(
      readClose(typed(open, { before: "6001", drawer: "0" })).problems,
    ).toMatchObject({
      before: "tooMuch",
    });
  });

  it("no more can be taken out now than is in the drawer", () => {
    const open = openClose(preview(), "k");
    expect(
      readClose(typed(open, { drawer: "2000", takenNow: "2000" })).problems,
    ).toEqual({});
    expect(
      readClose(typed(open, { drawer: "2000", takenNow: "2000.01" })).problems,
    ).toEqual({ takenNow: "tooMuch" });
    // What a reopened close took out is not in the drawer either.
    const reopened = openClose(
      preview({ figures: figures({ removed_before: 6000 }) }),
      "k",
    );
    expect(
      readClose(typed(reopened, { drawer: "100", takenNow: "101", note: "x" }))
        .problems,
    ).toEqual({ takenNow: "tooMuch" });
  });

  it("says nothing it can't know yet: no count, no difference", () => {
    const open = openClose(preview(), "k");
    expect(readClose(open)).toMatchObject({
      expected: thb(2000),
      difference: null,
      nextFloat: null,
      problems: { drawer: "required" },
    });
    expect(readClose(typed(open, { drawer: "2,00" })).problems).toEqual({
      drawer: "invalid",
    });
  });
});

describe("the float", () => {
  it("is filled in from the last close; on a first close it is typed; after every close was reopened it is the reopened one's", () => {
    expect(openClose(preview(), "k").typed.float).toBe("2000");
    const first = openClose(
      preview({ last_close: null, float_carried: null }),
      "k",
    );
    expect(first.typed.float).toBe("");
    expect(readClose(first)).toMatchObject({
      expected: null,
      problems: { float: "required" },
    });
    expect(
      openClose(
        preview({
          last_close: null,
          float_carried: null,
          reopened_float: thb(3000),
        }),
        "k",
      ).typed.float,
    ).toBe("3000");
  });

  it("E10: 1,700 typed where 1,730 was left is flagged 30 less; the same is not flagged, nor a first float", () => {
    const open = openClose(preview({ float_carried: thb(1730) }), "k");
    expect(floatFlag(open)).toBeNull();
    expect(floatFlag(typed(open, { float: "1700" }))).toEqual({
      by: thb(-30),
      date: "2027-01-07",
    });
    expect(floatFlag(typed(open, { float: "1750" }))).toEqual({
      by: thb(20),
      date: "2027-01-07",
    });
    const first = openClose(
      preview({ last_close: null, float_carried: null }),
      "k",
    );
    expect(floatFlag(typed(first, { float: "1" }))).toBeNull();
  });

  it.each([
    ["THB", 100],
    ["JPY", 1],
  ])(
    "%s: 1,850 or 1,950 typed where 1,900 was left needs a note; 1,900, or a first float, does not",
    (currency, unit) => {
      const shown = (float_carried: number | null) =>
        openClose(
          preview({
            currency,
            float_carried,
            last_close: float_carried === null ? null : lastClose,
          }),
          "k",
        );
      // The count matches the float each time: there is no difference.
      const read = (float: string, left: number | null = 1900 * unit) =>
        typed(shown(left), { float, drawer: float });
      for (const float of ["1850", "1950"]) {
        const blank = read(float);
        expect(readClose(blank)).toMatchObject({
          difference: 0,
          noteNeeded: true,
          problems: { note: "needed" },
        });
        expect(closeRequest(blank, "p")).toBeNull();
        expect(
          closeRequest(typed(blank, { note: "Coins" }), "p"),
        ).toMatchObject({ opening_float: Number(float) * unit, note: "Coins" });
      }
      for (const same of [read("1900"), read("1850", null)]) {
        expect(readClose(same)).toMatchObject({
          noteNeeded: false,
          problems: {},
        });
        expect(closeRequest(same, "p")).toMatchObject({ note: null });
      }
      // A difference as well: the one note does for both.
      const both = typed(shown(1900 * unit), { float: "1850", drawer: "1800" });
      expect(readClose(both).problems).toEqual({ note: "needed" });
      expect(closeRequest(typed(both, { note: "x" }), "p")).not.toBeNull();
    },
  );
});

describe("the float after the only close was reopened", () => {
  it.each([
    ["THB", 100],
    ["JPY", 1],
  ])(
    "%s: 1,400 typed where that close had 1,900 needs a note, though nothing is off",
    (currency, unit) => {
      const open = openClose(
        preview({
          currency,
          last_close: null,
          float_carried: null,
          reopened_float: 1900 * unit,
        }),
        "k",
      );
      expect(open.typed.float).toBe("1900");
      expect(floatFlag(open)).toBeNull();
      const blank = typed(open, { float: "1400", drawer: "1400" });
      expect(floatFlag(blank)).toEqual({ by: -500 * unit, date: null });
      expect(readClose(blank)).toMatchObject({
        difference: 0,
        noteNeeded: true,
        problems: { note: "needed" },
      });
      expect(closeRequest(blank, "p")).toBeNull();
      expect(
        closeRequest(typed(blank, { note: "Owner took it" }), "p"),
      ).toMatchObject({ opening_float: 1400 * unit, note: "Owner took it" });
      expect(closeRequest(typed(open, { drawer: "1900" }), "p")).toMatchObject({
        note: null,
      });
    },
  );
});

describe("what is sent", () => {
  it("hands 'seen' back as the very object received, the date as shown, and drawer_now nowhere", () => {
    const seen = figures({ cash_in: 13_000, cash_collected: 8000 });
    const state = typed(
      openClose(preview({ figures: seen, drawer_now: thb(7000) }), "key-1"),
      {
        drawer: "7000",
        takenNow: "5000",
        note: "  ",
      },
    );
    const request = closeRequest(state, "place");
    expect(request?.seen).toBe(seen);
    expect(request).toEqual({
      location_id: "place",
      business_date: "2027-01-08",
      opening_float: thb(2000),
      counted_cash: thb(7000),
      cash_removed: thb(5000),
      cash_removed_before: 0,
      seen,
      note: null,
      idempotency_key: "key-1",
    });
    expect(JSON.stringify(request)).not.toContain("drawer_now");
  });

  it("is nothing while something typed is wrong", () => {
    expect(closeRequest(openClose(preview(), "k"), "place")).toBeNull();
  });
});

describe("a refused close keeps what was typed", () => {
  const start = typed(
    openClose(preview({ figures: figures({ cash_in: 900 }) }), "key-1"),
    { float: "1990", drawer: "2900", takenNow: "100", note: "Ten missing" },
  );

  it("figures_changed: the new figures beside the old, everything typed kept, the same key, and the new ones sent next", () => {
    const now = figures({ cash_in: 1200, cash_collected: 50 });
    const next = afterAnswer(start, {
      ok: false,
      reason: "figures_changed",
      figures: now,
    });
    expect(next.was).toBe(start.seen);
    expect(next.seen).toBe(now);
    expect(next.typed).toEqual(start.typed);
    expect(next.key).toBe("key-1");
    expect(next.problem).toBe("figures_changed");
    expect(closeRequest(next, "p")?.seen).toBe(now);
  });

  it("'already taken out' follows the new figure unless it was typed", () => {
    const now = figures({ removed_before: 500 });
    expect(
      afterAnswer(start, { ok: false, reason: "figures_changed", figures: now })
        .typed.before,
    ).toBe("500");
    const lowered = typed(
      openClose(preview({ figures: figures({ removed_before: 600 }) }), "k"),
      {
        before: "200",
      },
    );
    expect(
      afterAnswer(lowered, {
        ok: false,
        reason: "figures_changed",
        figures: now,
      }).typed.before,
    ).toBe("200");
    // Nothing is taken out any more: the box is gone and counts for nothing.
    const gone = afterAnswer(lowered, {
      ok: false,
      reason: "figures_changed",
      figures: NONE,
    });
    expect(readClose(gone).removed).toBe(0);
  });

  it("date_changed: the new day is taken, the rest kept", () => {
    const next = afterAnswer(start, {
      ok: false,
      reason: "date_changed",
      today: "2027-01-09",
    });
    expect(next.date).toBe("2027-01-09");
    expect(next.typed).toEqual(start.typed);
    expect(next.key).toBe(start.key);
  });

  it.each([
    "try_again",
    "no_answer",
    "failed",
    "note_needed",
    "already_closed",
  ])("%s: nothing is lost and the key stays", (reason) => {
    const next = afterAnswer(start, { ok: false, reason });
    expect(next).toEqual({ ...start, problem: reason });
  });

  it("another float was left meanwhile: the form learns it, says so and asks for the note", () => {
    const open = typed(openClose(preview(), "k"), { drawer: "2000" });
    expect(floatFlag(open)).toBeNull();
    const next = afterAnswer(open, {
      ok: false,
      reason: "note_needed",
      float_carried: thb(1950),
      float_from: "2027-01-08",
    });
    expect(next.typed).toEqual(open.typed);
    expect(next.key).toBe("k");
    expect(floatFlag(next)).toEqual({ by: thb(50), date: "2027-01-08" });
    expect(readClose(next).problems).toEqual({ note: "needed" });
  });

  it("the only close was reopened meanwhile: the form compares with that one's float", () => {
    const open = typed(openClose(preview(), "k"), { drawer: "2000" });
    const next = afterAnswer(open, {
      ok: false,
      reason: "note_needed",
      reopened_float: thb(1900),
    });
    expect(next.typed).toEqual(open.typed);
    expect(floatFlag(next)).toEqual({ by: thb(100), date: null });
    expect(readClose(next).problems).toEqual({ note: "needed" });
  });

  it("typing again clears the message, not the figures shown beside each other", () => {
    const next = afterAnswer(start, {
      ok: false,
      reason: "figures_changed",
      figures: NONE,
    });
    const after = typeInto(next, "drawer", "2901");
    expect(after.problem).toBeNull();
    expect(after.was).toBe(start.seen);
  });
});

describe("the hints before cash is collected", () => {
  it("above drawer_now it warns with that figure, and never by expected cash; at it or with no close there is no warning", () => {
    // C: after a reopen expected says 7,300 and the drawer holds 2,300.
    const c = preview({
      drawer_now: thb(2300),
      figures: figures({
        cash_in: 13_300,
        cash_collected: 8000,
        removed_before: 5000,
      }),
    });
    expect(collectHints(c, thb(3000), "staff").over).toBe(thb(2300));
    expect(collectHints(c, thb(2300), "staff").over).toBeNull();
    expect(collectHints(c, null, "staff").over).toBeNull();
    expect(
      collectHints(
        preview({ last_close: null, drawer_now: null }),
        thb(3000),
        "staff",
      ).over,
    ).toBeNull();
    expect(
      collectHints(preview({ drawer_now: thb(-5) }), 1, "staff").over,
    ).toBe(thb(-5));
  });

  it("after today's close it asks whether the money was entered; who can't reopen is told whom to ask", () => {
    const closed = preview({ closed_today: true });
    expect(collectHints(closed, null, "owner").closedToday).toBe("reopen");
    expect(collectHints(closed, null, "manager").closedToday).toBe("reopen");
    expect(collectHints(closed, null, "staff").closedToday).toBe("ask");
    expect(collectHints(closed, null, "staff").dayPassed).toBeNull();
  });

  it("once the day has passed it says to record it now and explain it", () => {
    expect(collectHints(preview(), null, "owner")).toMatchObject({
      closedToday: null,
      dayPassed: "2027-01-07",
    });
    expect(
      collectHints(preview({ last_close: null }), null, "owner").dayPassed,
    ).toBeNull();
  });

  it("lists today's collections no close has counted: not another day's, nor other rows", () => {
    const row = (id: string, more: Partial<CashRow>): CashRow => ({
      source: "collection",
      id,
      business_date: "2027-01-08",
      bucket: "cash_collected",
      amount: -thb(8000),
      at: "2027-01-08T05:00:00Z",
      order_id: null,
      order_number: null,
      who: "nok",
      collected_by: "mark",
      late: false,
      ...more,
    });
    const rows = [
      row("a", {}),
      row("b", { business_date: "2027-01-07" }),
      row("c", { source: "expense", bucket: "cash_paid_out" }),
      row("d", { amount: -thb(500) }),
    ];
    expect(
      collectedToday(preview({ today: "2027-01-08", rows })).map((r) => r.id),
    ).toEqual(["a", "d"]);
  });

  it("taken out now, with cash collected already recorded: asks whether it is the same money", () => {
    const open = openClose(
      preview({ figures: figures({ cash_in: 7000, cash_collected: 3000 }) }),
      "k",
    );
    expect(takenOutAsk(open)).toBeNull();
    expect(takenOutAsk(typed(open, { takenNow: "0" }))).toBeNull();
    expect(takenOutAsk(typed(open, { takenNow: "3000" }))).toBe(thb(3000));
    const none = openClose(preview(), "k");
    expect(takenOutAsk(typed(none, { takenNow: "3000" }))).toBeNull();
  });
});

describe("the days a close covers", () => {
  it("today, an earlier day nobody closed, and one recorded after its close, each under its own heading", () => {
    const rows = [
      row({ id: "thu", business_date: "2027-01-07" }),
      row({ id: "late", business_date: "2027-01-06", late: true }),
      row({ id: "a" }),
      row({ id: "b" }),
    ];
    expect(
      rowGroups(preview({ rows })).map((g) => [
        g.kind,
        g.date,
        g.rows.map((r) => r.id),
      ]),
    ).toEqual([
      ["today", "2027-01-08", ["a", "b"]],
      ["late", "2027-01-06", ["late"]],
      ["notClosed", "2027-01-07", ["thu"]],
    ]);
  });

  it("after today's close, today's rows are 'after the close'", () => {
    expect(
      rowGroups(preview({ closed_today: true, rows: [row({ late: true })] }))[0]
        .kind,
    ).toBe("afterClose");
  });

  it("yesterday was not closed: by calendar date, also over a month's end; never before the first close", () => {
    expect(yesterdayNotClosed(preview())).toBe(false);
    expect(
      yesterdayNotClosed(
        preview({ last_close: { ...lastClose, business_date: "2027-01-06" } }),
      ),
    ).toBe(true);
    expect(
      yesterdayNotClosed(
        preview({
          today: "2027-03-01",
          last_close: { ...lastClose, business_date: "2027-02-28" },
        }),
      ),
    ).toBe(false);
    const never = preview({ last_close: null, start_date: "2027-01-08" });
    expect(yesterdayNotClosed(never)).toBe(false);
    expect(yesterdayNotClosed({ ...never, start_date: "2027-01-07" })).toBe(
      true,
    );
    expect(yesterdayNotClosed(preview({ closed_today: true }))).toBe(false);
  });
});

describe("the preview as answered", () => {
  it("is passed on as it is", () => {
    const data = preview();
    expect(previewFrom(data)).toEqual({ kind: "ready", preview: data });
    expect(
      (previewFrom(data) as { preview: CashPreview }).preview.figures,
    ).toBe(data.figures);
  });
  it("an older one, without cash collected or drawer_now, is not available yet", () => {
    const { cash_collected: _, ...six } = NONE;
    void _;
    expect(previewFrom({ ...preview(), figures: six })).toEqual({
      kind: "unavailable",
    });
    const { drawer_now: __, ...old } = preview();
    void __;
    expect(previewFrom(old)).toEqual({ kind: "unavailable" });
  });
  it("a refusal is a refusal", () => {
    expect(previewFrom({ ok: false, reason: "not_allowed" })).toEqual({
      kind: "refused",
      reason: "not_allowed",
    });
  });
});
