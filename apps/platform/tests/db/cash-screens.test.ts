/**
 * The cash screens against the database (docs/phase-1b-plan.md §11, §12).
 *
 *  - lib/cash-permissions.ts is platform_private.cash_roles(), action by
 *    action.
 *  - MONEY: for every example of the plan (E1 to E15, A to G), what the
 *    close form works out while somebody types (expected, counted, the
 *    difference, taken out in all, the next float) is what close_cash()
 *    stores and what the next preview carries; and the lines of the Cash
 *    page add up to drawer_now. In baht, and in yen, which has no decimals.
 *
 * The form is driven as a person drives it: text typed into its boxes, on
 * the preview the database answered, and its own request sent. The examples
 * run on fixed days in a transaction that is rolled back (cash-clock.ts).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  afterAnswer,
  amountText,
  closeRequest,
  collectHints,
  collectedToday,
  expectedCash,
  floatFlag,
  openClose,
  previewFrom,
  readClose,
  takenOutAsk,
  typeInto,
  type CashPreview,
  type CloseField,
  type CloseRequest,
  type CloseState,
} from "@/lib/cash-close";
import { cashActions, cashRoles } from "@/lib/cash-permissions";
import { sendClose } from "@/lib/cash-requests";
import type { CashDb } from "@/lib/cash-save";
import { FixedDay, jan, onFixedDay, type CloseAnswer } from "./cash-clock";
import {
  createTenant,
  deleteTenant,
  sqlValue,
  type TestTenant,
} from "./helpers";

let baht: TestTenant;
let yen: TestTenant;

beforeAll(async () => {
  const shop = { country: "TH", locale: "th-TH", timezone: "Asia/Bangkok" };
  [baht, yen] = await Promise.all([
    createTenant("cash-screens", { ...shop, currency: "THB" }),
    createTenant("cash-screens-yen", { ...shop, currency: "JPY" }),
  ]);
}, 180_000);
afterAll(async () => {
  await Promise.all([baht, yen].map(deleteTenant));
}, 180_000);

describe("who may do what", () => {
  it("is cash_roles(), action by action", () => {
    for (const action of cashActions)
      expect(
        JSON.parse(
          sqlValue(
            `select to_json(platform_private.cash_roles('${action}')::text[]);`,
          ),
        ).sort(),
        action,
      ).toEqual([...cashRoles(action)].sort());
  });
});

// ------------------------------------------------------- the form, as typed

type Typed = Partial<Record<CloseField, string>>;

/** The page as the database answers it; its lines add up to drawer_now. */
async function look(day: FixedDay): Promise<CashPreview> {
  const read = previewFrom(await day.preview());
  if (read.kind !== "ready") throw new Error(read.kind);
  const { preview } = read;
  const float = preview.float_carried ?? preview.reopened_float;
  if (preview.drawer_now !== null)
    expect(
      expectedCash(float ?? 0, preview.figures) -
        preview.figures.removed_before,
      "the lines on the page add up to drawer_now",
    ).toBe(preview.drawer_now);
  return preview;
}

function fill(state: CloseState, typed: Typed): CloseState {
  return Object.entries(typed).reduce(
    (s, [field, text]) => typeInto(s, field as CloseField, text),
    state,
  );
}

/** The page's own action, as staff: what it asks is asked of this day. */
const send = (day: FixedDay, request: CloseRequest) => {
  const db: CashDb = {
    rpc: async (fn, args) => {
      if (fn === "cash_close_preview")
        return { data: await day.preview(), error: null };
      if (fn !== "close_cash") throw new Error(fn);
      const { answer, raised } = await day.send("staff", args.p_close);
      return { data: answer, error: raised };
    },
  };
  return sendClose(db, day.shop.id, request);
};

/** Opens the form, types, sends its request; holds screen and row together. */
async function close(day: FixedDay, typed: Typed) {
  const preview = await look(day);
  const state = fill(openClose(preview, randomUUID()), typed);
  const read = readClose(state);
  const request = closeRequest(state, day.locationId);
  if (!request)
    throw new Error(`the form refused: ${JSON.stringify(read.problems)}`);
  const answer = await send(day, request);
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
  const row = await day.row(String(answer.close_id));
  expect(
    {
      expected: read.expected,
      counted: read.counted,
      difference: read.difference,
      removed: read.removed,
      removedBefore: read.removedBefore,
      carried: state.carried,
    },
    "the screen's figures are the stored ones",
  ).toEqual({
    expected: row.expected_cash,
    counted: row.counted_cash,
    difference: row.difference,
    removed: row.cash_removed,
    removedBefore: row.cash_removed_before,
    carried: row.float_carried,
  });
  expect((await day.preview()).float_carried, "the next float").toBe(
    read.nextFloat,
  );
  const unit = day.shop.currency === "JPY" ? 1 : 100;
  return {
    state,
    answer: answer as unknown as CloseAnswer,
    /** [expected, counted, difference, next float], in whole money. */
    money: [read.expected, read.counted, read.difference, read.nextFloat].map(
      (v) => v! / unit,
    ),
  };
}

/** Runs an example in baht and again in yen: the same figures. */
function example(
  name: string,
  start: string,
  test: (day: FixedDay, m: (whole: number) => number) => Promise<void>,
) {
  it.each([
    ["baht", 100],
    ["yen", 1],
  ] as const)(`${name}, in %s`, async (currency, unit) => {
    await onFixedDay(currency === "baht" ? baht : yen, start, (day) =>
      test(day, (whole) => Math.round(whole * unit)),
    );
  });
}

type M = (whole: number) => number;
const NOTE = "Wrong change given";

async function monday(day: FixedDay, m: M) {
  const order98 = await day.depositIn(m(2000), jan(2, "15:00"));
  const p101 = await day.paid(m(900), jan(4, "10:00"));
  const p102 = await day.paid(m(1500), jan(4, "11:00"));
  await day.paid(m(2000), jan(4, "12:00"), "transfer");
  await day.refunded(p101, m(300), jan(4, "13:00"));
  await day.clock(jan(4, "20:00"));
  expect((await look(day)).drawer_now).toBeNull();
  const closed = await close(day, { float: "3000", drawer: "5100" });
  return { ...closed, order98, p102 };
}
async function tuesday(day: FixedDay, m: M, order98: string) {
  await day.paid(m(600), jan(5, "10:00"));
  await day.depositIn(m(3000), jan(5, "11:00"));
  await day.depositOut(order98, m(1500), jan(5, "12:00"));
  await day.depositKept(order98, m(500), jan(5, "12:00"));
  await day.clock(jan(5, "20:00"));
}
async function toFriday(day: FixedDay, m: M) {
  const mon = await monday(day, m);
  await tuesday(day, m, mon.order98);
  await close(day, { drawer: "7200" });
  await day.clock(jan(6, "20:00"));
  await close(day, { drawer: "7200" });
  await day.paid(m(500), jan(7, "23:59"));
  await day.paid(m(700), jan(8, "00:01"));
  await day.refunded(mon.p102, m(400), jan(8, "11:00"));
  await day.clock(jan(8, "15:00"));
  await day.spent(m(250));
  await day.clock(jan(8, "20:02"));
}
/** E10's Friday, 6,000 taken out; 300 late; reopened at 21:00. */
async function reopenedFriday(day: FixedDay, m: M) {
  await toFriday(day, m);
  const friday = await close(day, {
    drawer: "7730",
    takenNow: "6000",
    note: NOTE,
  });
  await day.paid(m(300), jan(8, "20:30"));
  await day.clock(jan(8, "21:00"));
  expect((await day.reopen(friday.answer.close_id)).ok).toBe(true);
}

describe("the plan's week", () => {
  example("E1 to E3", jan(4, "09:00"), async (day, m) => {
    const mon = await monday(day, m);
    expect(mon.money).toEqual([5100, 5100, 0, 5100]);
    await tuesday(day, m, mon.order98);
    expect((await look(day)).figures).toMatchObject({
      cash_in: m(600),
      deposit_cash_in: m(3000),
      deposit_cash_out: m(1500),
    });
    expect((await close(day, { drawer: "7200" })).money).toEqual([
      7200, 7200, 0, 7200,
    ]);
    await day.clock(jan(6, "20:00"));
    expect((await close(day, { drawer: "7200" })).money).toEqual([
      7200, 7200, 0, 7200,
    ]);
  });
  example("E4 to E9", jan(4, "09:00"), async (day, m) => {
    await toFriday(day, m);
    // The form asks for the note, and so does the database.
    const blank = fill(openClose(await look(day), randomUUID()), {
      drawer: "7730",
    });
    expect(readClose(blank).problems).toEqual({ note: "needed" });
    expect(closeRequest(blank, day.locationId)).toBeNull();
    const refused = await day.send("staff", {
      ...closeRequest(fill(blank, { note: "x" }), day.locationId)!,
      note: null,
    });
    expect(refused.answer).toMatchObject({
      reason: "note_needed",
      expected_cash: readClose(blank).expected,
      difference: readClose(blank).difference,
    });
    const friday = await close(day, { drawer: "7730", note: NOTE });
    expect(friday.money).toEqual([7750, 7730, -20, 7730]);
    // E8: another form is told who closed it, and keeps its count.
    const again = await day.send("manager", {
      ...closeRequest(friday.state, day.locationId)!,
      idempotency_key: randomUUID(),
    });
    expect(
      afterAnswer(friday.state, {
        ...again.answer!,
        ok: false,
        reason: again.answer!.reason!,
      }),
    ).toMatchObject({
      problem: "already_closed",
      closed: { by: day.shop.members.staff.id },
      typed: friday.state.typed,
    });
    // E9a: 300 late, reopened, closed again.
    await day.paid(m(300), jan(8, "20:30"));
    expect((await look(day)).drawer_now).toBe(m(8030));
    await day.clock(jan(8, "21:00"));
    await day.reopen(friday.answer.close_id);
    expect((await close(day, { drawer: "8030", note: NOTE })).money).toEqual([
      8050, 8030, -20, 8030,
    ]);
  });
  example("E9b, late cash with no reopen", jan(4, "09:00"), async (day, m) => {
    await toFriday(day, m);
    await close(day, { drawer: "7730", note: NOTE });
    await day.paid(m(300), jan(8, "20:30"));
    await day.clock(jan(9, "20:00"));
    expect((await close(day, { drawer: "8030" })).money).toEqual([
      8030, 8030, 0, 8030,
    ]);
  });
  example("E10, the float flag", jan(4, "09:00"), async (day, m) => {
    await toFriday(day, m);
    expect(
      (await close(day, { drawer: "7730", takenNow: "6000", note: NOTE }))
        .money,
    ).toEqual([7750, 7730, -20, 1730]);
    await day.paid(m(300), jan(8, "20:30"));
    await day.clock(jan(9, "20:00"));
    const carried = openClose(await look(day), randomUUID());
    expect(carried.typed.float).toBe("1730");
    expect(floatFlag(carried)).toBeNull();
    const typed = await close(day, {
      float: "1700",
      drawer: "2000",
      note: NOTE,
    });
    expect(typed.money).toEqual([2000, 2000, 0, 2000]);
    expect(floatFlag(typed.state)).toEqual({ by: -m(30), date: "2038-01-08" });
  });
  example(
    "1,900 left: another float needs a note, the same one and a first one don't",
    jan(7, "09:00"),
    async (day, m) => {
      await day.clock(jan(7, "20:00"));
      // A first close: nothing to compare with, no note.
      const first = await close(day, { float: "1900", drawer: "1900" });
      expect((await day.row(first.answer.close_id)).note).toBeNull();
      await day.clock(jan(8, "20:00"));
      const closes = async () =>
        Number(
          await day.run(
            `select count(*) from platform.cash_closes where tenant_id = '${day.shop.id}';`,
          ),
        );
      const open = openClose(await look(day), randomUUID());
      for (const float of ["1850", "1950"]) {
        const before = await closes();
        const blank = fill(open, { float, drawer: float });
        // The form asks...
        expect(readClose(blank)).toMatchObject({
          difference: 0,
          problems: { note: "needed" },
        });
        expect(closeRequest(blank, day.locationId)).toBeNull();
        // ...and so does the action, whatever the page sent.
        const forced = {
          ...closeRequest(fill(blank, { note: "x" }), day.locationId)!,
          note: null,
        };
        expect(await send(day, forced)).toEqual({
          ok: false,
          reason: "note_needed",
          float_carried: m(1900),
          float_from: "2038-01-07",
        });
        expect(await closes()).toBe(before);
        // With a note it is closed, and the note is on the close.
        const noted = await close(day, { float, drawer: float, note: NOTE });
        expect(await day.row(noted.answer.close_id)).toMatchObject({
          opening_float: m(Number(float)),
          float_carried: m(1900),
          difference: 0,
          note: NOTE,
        });
        await day.reopen(noted.answer.close_id);
      }
      // The same float: no note, and a resend gets its first answer.
      const same = await close(day, { drawer: "1900", takenNow: "400" });
      expect((await day.row(same.answer.close_id)).note).toBeNull();
      expect(
        await send(day, closeRequest(same.state, day.locationId)!),
      ).toMatchObject({
        ok: true,
        repeat: true,
        close_id: same.answer.close_id,
      });
    },
  );
  example(
    "day one reopened: 1,400 typed where that close had 1,900 needs a note",
    jan(7, "09:00"),
    async (day, m) => {
      await day.clock(jan(7, "20:00"));
      const first = await close(day, { float: "1900", drawer: "1900" });
      await day.clock(jan(7, "20:30"));
      await day.reopen(first.answer.close_id);
      const live = async () =>
        Number(
          await day.run(
            `select count(*) from platform.cash_closes
             where tenant_id = '${day.shop.id}' and status = 'closed';`,
          ),
        );
      const blank = fill(openClose(await look(day), randomUUID()), {
        float: "1400",
        drawer: "1400",
      });
      expect(readClose(blank)).toMatchObject({
        difference: 0,
        problems: { note: "needed" },
      });
      const forced = {
        ...closeRequest(fill(blank, { note: "x" }), day.locationId)!,
        note: null,
      };
      expect(await send(day, forced)).toEqual({
        ok: false,
        reason: "note_needed",
        reopened_float: m(1900),
      });
      expect(await live()).toBe(0);
      const noted = await close(day, {
        float: "1400",
        drawer: "1400",
        note: NOTE,
      });
      expect(await day.row(noted.answer.close_id)).toMatchObject({
        opening_float: m(1400),
        difference: 0,
        note: NOTE,
      });
    },
  );
  example("E11, below nothing", jan(4, "09:00"), async (day, m) => {
    const paid = await day.paid(m(1000), jan(2), "transfer");
    await day.refunded(paid, m(300), jan(4, "12:00"));
    await day.clock(jan(4, "20:00"));
    expect(
      (await close(day, { float: "0", drawer: "0", note: "Owner paid" })).money,
    ).toEqual([-300, 0, 300, 0]);
  });
  it("E11 to the satang: 300.50", async () => {
    await onFixedDay(baht, jan(4, "09:00"), async (day) => {
      const paid = await day.paid(100_000, jan(2), "transfer");
      await day.refunded(paid, 30_050, jan(4, "12:00"));
      await day.clock(jan(4, "20:00"));
      expect(
        (await close(day, { float: "0", drawer: "0", note: "Owner paid" }))
          .money,
      ).toEqual([-300.5, 0, 300.5, 0]);
    });
  });
  example("E12, the first close reopened", jan(4, "09:00"), async (day, m) => {
    const { answer } = await monday(day, m);
    await day.clock(jan(4, "21:00"));
    await day.reopen(answer.close_id);
    await day.paid(m(600), jan(5, "10:00"));
    await day.clock(jan(7, "20:00"));
    // The float typed on Monday is offered again.
    expect((await close(day, { drawer: "5700" })).money).toEqual([
      5700, 5700, 0, 5700,
    ]);
  });
  example("E13, the zone corrected", jan(4, "09:00"), async (day, m) => {
    await day.paid(m(500), jan(3, "23:30"));
    const { order98 } = await monday(day, m);
    await day.zone("Asia/Tokyo");
    await tuesday(day, m, order98);
    expect((await close(day, { drawer: "7200" })).money).toEqual([
      7200, 7200, 0, 7200,
    ]);
  });
  example("E14, dated before the start", jan(4, "09:00"), async (day, m) => {
    const { order98 } = await monday(day, m);
    await day.paid(m(500), jan(3, "12:00"), "cash", {
      created_at: jan(5, "15:00"),
    });
    await tuesday(day, m, order98);
    expect((await close(day, { drawer: "7700" })).money).toEqual([
      7700, 7700, 0, 7700,
    ]);
  });
  example("E15 and its twins", jan(4, "09:00"), async (day, m) => {
    await reopenedFriday(day, m);
    const state = openClose(await look(day), randomUUID());
    expect(state.typed.before).toBe("6000");
    // Never raised; lowered only with a note.
    expect(readClose(fill(state, { before: "6001" })).problems.before).toBe(
      "tooMuch",
    );
    expect(
      readClose(fill(state, { drawer: "8050", before: "0" })),
    ).toMatchObject({ difference: 0, noteNeeded: true });
    const again = await close(day, { drawer: "2030", note: NOTE });
    expect(again.money).toEqual([8050, 8030, -20, 2030]);
    await day.clock(jan(8, "21:30"));
    await day.reopen(again.answer.close_id);
    // Twin 1: 500 more. Twin 4: 6,000 is carried once.
    const more = await close(day, {
      drawer: "2030",
      takenNow: "500",
      note: NOTE,
    });
    expect(more.money).toEqual([8050, 8030, -20, 1530]);
    await day.reopen(more.answer.close_id);
    // Twin 3: all 6,500 put back.
    expect(
      (await close(day, { drawer: "8030", before: "0", note: "Put back" }))
        .money,
    ).toEqual([8050, 8030, -20, 8030]);
  });
  example("E15 twin 2, closed on Saturday", jan(4, "09:00"), async (day, m) => {
    await reopenedFriday(day, m);
    await day.clock(jan(9, "20:00"));
    expect((await close(day, { drawer: "2030", note: NOTE })).money).toEqual([
      8050, 8030, -20, 2030,
    ]);
  });
});

/** Thursday closed at 2,000; Friday 9,000 in, 8,000 collected, 4,000 in. */
async function collectedFriday(day: FixedDay, m: M) {
  await day.clock(jan(7, "20:00"));
  await close(day, { float: "2000", drawer: "2000" });
  await day.paid(m(9000), jan(8, "10:00"));
  await day.clock(jan(8, "13:00"));
  const collected = await day.collected(m(8000));
  await day.paid(m(4000), jan(8, "15:00"));
  await day.clock(jan(8, "20:00"));
  return collected;
}
describe("cash collected", () => {
  example("A: 7,000", jan(7, "09:00"), async (day, m) => {
    await collectedFriday(day, m);
    const preview = await look(day);
    expect(preview.drawer_now).toBe(m(7000));
    // At the drawer's own amount nothing is said; one more is said.
    expect(collectHints(preview, m(7000), "staff").over).toBeNull();
    expect(collectHints(preview, m(7000) + 1, "staff").over).toBe(m(7000));
    expect((await close(day, { drawer: "7000" })).money).toEqual([
      7000, 7000, 0, 7000,
    ]);
  });
  example(
    "B, C and D: taken out, reopened, collected again",
    jan(7, "09:00"),
    async (day, m) => {
      await collectedFriday(day, m);
      const b = await close(day, { drawer: "7000", takenNow: "5000" });
      expect(b.money).toEqual([7000, 7000, 0, 2000]);
      expect(takenOutAsk(b.state)).toBe(m(8000));
      await day.paid(m(300), jan(8, "20:30"));
      await day.clock(jan(8, "21:00"));
      await day.reopen(b.answer.close_id);
      expect((await look(day)).drawer_now).toBe(m(2300));
      const c = await close(day, { drawer: "2300" });
      expect(c.money).toEqual([7300, 7300, 0, 2300]);
      await day.clock(jan(8, "21:30"));
      await day.reopen(c.answer.close_id);
      await day.collected(m(1000));
      expect((await look(day)).drawer_now).toBe(m(1300));
      expect((await close(day, { drawer: "1300" })).money).toEqual([
        6300, 6300, 0, 1300,
      ]);
    },
  );
  example(
    "E and F: collected after the close, counted next time",
    jan(7, "09:00"),
    async (day, m) => {
      await collectedFriday(day, m);
      await close(day, { drawer: "7000" });
      await day.clock(jan(8, "20:30"));
      await day.collected(m(2000));
      const after = await look(day);
      expect(after.drawer_now).toBe(m(5000));
      expect(collectHints(after, m(100), "staff").closedToday).toBe("ask");
      expect(collectHints(after, m(100), "owner").closedToday).toBe("reopen");
      await day.clock(jan(9, "20:00"));
      expect(collectHints(await look(day), m(100), "staff")).toEqual({
        over: null,
        closedToday: null,
        dayPassed: "2038-01-08",
      });
      expect((await close(day, { drawer: "5000" })).money).toEqual([
        5000, 5000, 0, 5000,
      ]);
    },
  );
  example("G: typed twice, one voided", jan(7, "09:00"), async (day, m) => {
    await collectedFriday(day, m);
    const twice = await day.collected(m(8000));
    expect((await look(day)).drawer_now).toBe(-m(1000));
    await day.voidCollection(twice);
    expect((await close(day, { drawer: "7000" })).money).toEqual([
      7000, 7000, 0, 7000,
    ]);
  });
  example(
    "Collect cash lists what no close has counted: gone once voided or closed",
    jan(7, "09:00"),
    async (day, m) => {
      const listed = async () =>
        collectedToday(await look(day)).map((r) => [
          -r.amount,
          r.collected_by,
          r.who,
        ]);
      await collectedFriday(day, m);
      const { owner, staff } = day.shop.members;
      expect(await listed()).toEqual([[m(8000), staff.id, staff.id]]);
      const twice = await day.collected(m(500), "staff", {
        collected_by: owner.id,
      });
      // Who took it and who recorded it are two people.
      expect(await listed()).toEqual([
        [m(8000), staff.id, staff.id],
        [m(500), owner.id, staff.id],
      ]);
      await day.voidCollection(twice);
      expect(await listed()).toHaveLength(1);
      await close(day, { drawer: "7000" });
      expect(await listed()).toEqual([]);
      await day.clock(jan(8, "20:30"));
      await day.collected(m(2000));
      expect((await listed()).map(([amount]) => amount)).toEqual([m(2000)]);
      // The next day's form no longer lists it: "today's collections".
      await day.clock(jan(9, "10:00"));
      expect(await listed()).toEqual([]);
    },
  );
  example(
    "500 for fuel entered as both: 500 over; entered once: right",
    jan(7, "09:00"),
    async (day, m) => {
      await collectedFriday(day, m);
      await day.spent(m(500));
      const twice = await day.collected(m(500));
      // 500 left the drawer: 6,500 is there.
      const both = fill(openClose(await look(day), randomUUID()), {
        drawer: "6500",
      });
      expect(readClose(both)).toMatchObject({
        expected: m(6000),
        difference: m(500),
      });
      await day.voidCollection(twice);
      expect((await close(day, { drawer: "6500" })).money).toEqual([
        6500, 6500, 0, 6500,
      ]);
    },
  );
  example(
    "the figures move while the form is open",
    jan(7, "09:00"),
    async (day, m) => {
      await collectedFriday(day, m);
      const open = fill(openClose(await look(day), randomUUID()), {
        drawer: "7000",
      });
      await day.collected(m(500));
      const { answer } = await day.send(
        "staff",
        closeRequest(open, day.locationId),
      );
      const next = afterAnswer(open, {
        ...answer!,
        ok: false,
        reason: answer!.reason!,
      });
      expect(next).toMatchObject({
        problem: "figures_changed",
        key: open.key,
        typed: { drawer: "7000" },
        was: { cash_collected: m(8000) },
        seen: { cash_collected: m(8500) },
      });
      expect(readClose(next)).toMatchObject({
        expected: m(6500),
        difference: m(500),
      });
      // The new figures go through as they were received.
      const sent = await day.send(
        "staff",
        closeRequest(fill(next, { drawer: "6500" }), day.locationId),
      );
      expect(sent.answer).toMatchObject({ ok: true, repeat: false });
    },
  );
  it("yen are typed whole", () => {
    expect(amountText(7000, "JPY")).toBe("7000");
    const state = openClose(
      {
        currency: "JPY",
        today: "2038-01-08",
        float_carried: 7000,
        reopened_float: null,
        last_close: null,
        figures: {
          cash_in: 0,
          cash_refunds: 0,
          cash_paid_out: 0,
          cash_collected: 0,
          deposit_cash_in: 0,
          deposit_cash_out: 0,
          removed_before: 0,
        },
        rows: [],
      } as unknown as CashPreview,
      "k",
    );
    expect(readClose(fill(state, { drawer: "6999.5" })).problems.drawer).toBe(
      "invalid",
    );
  });
});
