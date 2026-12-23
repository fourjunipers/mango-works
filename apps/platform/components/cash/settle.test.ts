/**
 * The half second after a cash form's button came to mean something else.
 * That the forms ask for it, by tap and by Enter: e2e-built/cash.spec.ts.
 */
import { describe, expect, it } from "vitest";
import {
  afterAnswer,
  closeMeaning,
  collectMeaning,
  openClose,
  typeInto,
  type CashPreview,
  type CashRow,
} from "@/lib/cash-close";
import { SETTLE_MS, settler } from "./settle";

const figures = {
  cash_in: 900000,
  cash_refunds: 0,
  cash_paid_out: 0,
  cash_collected: 0,
  deposit_cash_in: 0,
  deposit_cash_out: 0,
  removed_before: 0,
};
const preview = {
  today: "2027-01-08",
  currency: "THB",
  closed_today: false,
  float_carried: 200000,
  reopened_float: null,
  drawer_now: 1100000,
  last_close: null,
  figures,
  rows: [],
} as unknown as CashPreview;
const taken = {
  source: "collection",
  id: "c1",
  business_date: "2027-01-08",
} as CashRow;

/** Presses right after the change, just before the pause ends, and after it. */
function presses(before: string, after: string) {
  let time = 0;
  const pause = settler(() => time);
  let sent = 0;
  const press = (at: number) => {
    time = at;
    if (!pause.settling()) sent++;
  };
  pause.show(before);
  press(10);
  const first = sent;
  time = 1000;
  pause.show(after);
  press(1000);
  press(1000 + SETTLE_MS - 1);
  const during = sent - first;
  press(1000 + SETTLE_MS);
  return { first, during, after: sent - first - during };
}
const once = { first: 1, during: 0, after: 1 };

describe("a late second press sends nothing, one after the pause sends once", () => {
  it("Collect cash: the day was closed meanwhile", () => {
    expect(
      presses(
        collectMeaning(preview),
        collectMeaning({ ...preview, closed_today: true }),
      ),
    ).toEqual(once);
  });

  it("Collect cash: a colleague's collection was just listed", () => {
    expect(
      presses(
        collectMeaning(preview),
        collectMeaning({ ...preview, rows: [taken] }),
      ),
    ).toEqual(once);
  });

  it("the close: the figures changed, a note typed", () => {
    const state = typeInto(openClose(preview, "key"), "note", "Change");
    const next = afterAnswer(state, {
      ok: false,
      reason: "figures_changed",
      figures: { ...figures, cash_in: 930000 },
    });
    expect(presses(closeMeaning(state), closeMeaning(next))).toEqual(once);
  });

  it("the close: past midnight it is another day's", () => {
    const state = openClose(preview, "key");
    const next = afterAnswer(state, {
      ok: false,
      reason: "date_changed",
      today: "2027-01-09",
    });
    expect(presses(closeMeaning(state), closeMeaning(next))).toEqual(once);
  });
});

describe("no pause", () => {
  it("when the form opens, and when the same is read or drawn again", () => {
    const same = collectMeaning({ ...preview, rows: [] });
    expect(presses(collectMeaning(preview), same).during).toBe(2);
  });

  it("for typing, or a refusal that changes no figure", () => {
    const state = openClose(preview, "key");
    const typed = typeInto(
      typeInto(state, "drawer", "11000"),
      "takenNow",
      "500",
    );
    expect(closeMeaning(typed)).toBe(closeMeaning(state));
    for (const reason of ["try_again", "no_answer", "figures_changed"])
      expect(
        closeMeaning(
          afterAnswer(state, { ok: false, reason, figures: { ...figures } }),
        ),
      ).toBe(closeMeaning(state));
  });
});
