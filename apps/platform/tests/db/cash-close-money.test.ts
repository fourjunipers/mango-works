/**
 * Cash close 2: the close itself (platform.cash_close_preview(),
 * close_cash(), reopen_cash_close()). MONEY: every worked example of the
 * plan, to the satang, with its twins.
 *
 * Each example runs on fixed days in January 2038 (4 January is a Monday,
 * as in the plan's 2027) in one transaction that is rolled back; see
 * cash-clock.ts for how, and why no function has a switch for it. The last
 * describe runs a whole day on the real clock with the functions as they
 * are. The races are in cash-close-races.test.ts.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  closeRequest,
  FixedDay,
  jan,
  middayZone,
  onFixedDay,
  thb,
  type CloseAnswer,
  type Figures,
  type Preview,
} from "./cash-clock";
import {
  createTenant,
  deleteTenant,
  serviceClient,
  type Db,
  type TestTenant,
} from "./helpers";
import { addCharge, asStaff, makeOrder, taken } from "./ledger";

let shop: TestTenant;
let other: TestTenant;
let real: TestTenant;

const BANGKOK = {
  country: "TH",
  currency: "THB",
  locale: "th-TH",
  timezone: "Asia/Bangkok",
};

beforeAll(async () => {
  [shop, other, real] = await Promise.all([
    createTenant("cash-money", BANGKOK),
    createTenant("cash-money-b", BANGKOK),
    createTenant("cash-real", { ...BANGKOK, timezone: middayZone() }),
  ]);
}, 180_000);
afterAll(async () => {
  await Promise.all([shop, other, real].map(deleteTenant));
}, 180_000);

const NONE: Figures = {
  cash_in: 0,
  cash_refunds: 0,
  cash_paid_out: 0,
  cash_collected: 0,
  deposit_cash_in: 0,
  deposit_cash_out: 0,
  removed_before: 0,
};
const figures = (baht: Partial<Figures>): Figures => ({
  ...NONE,
  ...Object.fromEntries(Object.entries(baht).map(([k, v]) => [k, thb(v)])),
});

/** What a close stored, in baht, the columns that matter to a drawer. */
async function stored(day: FixedDay, answer: CloseAnswer) {
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
  const row = await day.row(answer.close_id);
  const money = Object.fromEntries(
    [
      "opening_float",
      "float_carried",
      "cash_in",
      "cash_refunds",
      "cash_paid_out",
      "cash_collected",
      "deposit_cash_in",
      "deposit_cash_out",
      "expected_cash",
      "counted_cash",
      "difference",
      "cash_removed",
      "cash_removed_before",
    ].map((k) => [k, row[k] === null ? null : (row[k] as number) / 100]),
  );
  return money;
}

// ------------------------------------------------- the plan's week, day by day

/** E1, Mon 4 Jan: the first close, float typed 3,000. */
async function monday(
  day: FixedDay,
  more: Record<string, unknown> = {},
  drawer = 5100,
) {
  const order98 = await day.depositIn(thb(2000), jan(2, "15:00"));
  const p101 = await day.paid(thb(900), jan(4, "10:00"));
  const p102 = await day.paid(thb(1500), jan(4, "11:00"));
  const p103 = await day.paid(thb(2000), jan(4, "12:00"), "transfer");
  await day.refunded(p101, thb(300), jan(4, "13:00"));
  await day.clock(jan(4, "20:00"));
  const closed = await day.close(thb(drawer), {
    opening_float: thb(3000),
    ...more,
  });
  return { ...closed, order98, p101, p102, p103 };
}

/** E2, Tue 5 Jan. */
async function tuesday(day: FixedDay, order98: string, drawer = 7200) {
  await day.paid(thb(600), jan(5, "10:00"));
  await day.depositIn(thb(3000), jan(5, "11:00"));
  await day.depositOut(order98, thb(1500), jan(5, "12:00"));
  await day.depositKept(order98, thb(500), jan(5, "12:00"));
  await day.clock(jan(5, "20:00"));
  return day.close(thb(drawer));
}

/** E1 to E3: closed to Wed 6 Jan, 7,200 in the drawer. */
async function toWednesday(day: FixedDay) {
  const mon = await monday(day);
  await tuesday(day, mon.order98);
  await day.clock(jan(6, "20:00"));
  const wed = await day.close(thb(7200));
  expect(wed.answer.ok).toBe(true);
  return { ...mon, wed };
}

/** E4 to E6, before Friday's close: Thursday not closed, 7,750 expected. */
async function toFriday(day: FixedDay) {
  const week = await toWednesday(day);
  const thursday = await day.paid(thb(500), jan(7, "23:59"));
  const midnight = await day.paid(thb(700), jan(8, "00:01"));
  await day.refunded(week.p102, thb(400), jan(8, "11:00"));
  await day.clock(jan(8, "15:00"));
  const fuel = await day.spent(thb(250));
  await day.clock(jan(8, "20:02"));
  return { ...week, thursday, midnight, fuel };
}
const FRIDAY = { cash_in: 1200, cash_refunds: 400, cash_paid_out: 250 };
const NOTE = "Wrong change given";

describe("a normal week (E1 to E7)", () => {
  it("E1, a first close: float typed 3,000, cash in 2,400, refunds 300: expected 5,100, difference 0. The transfer is not in the drawer (else 7,100) and the deposit of 2 January is before the start (else 7,100 too)", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      const { shown, answer } = await monday(day);
      expect(shown).toMatchObject({
        today: "2038-01-04",
        start_date: "2038-01-04",
        timezone: "Asia/Bangkok",
        currency: "THB",
        last_close: null,
        closed_today: false,
        float_carried: null,
        reopened_float: null,
        figures: figures({ cash_in: 2400, cash_refunds: 300 }),
        dated_ahead: [],
        other_takings: [
          { method: "transfer", received: thb(2000), refunded: 0, undone: 0 },
        ],
      });
      expect(await stored(day, answer)).toEqual({
        opening_float: 3000,
        float_carried: null,
        cash_in: 2400,
        cash_refunds: 300,
        cash_paid_out: 0,
        cash_collected: 0,
        deposit_cash_in: 0,
        deposit_cash_out: 0,
        expected_cash: 5100,
        counted_cash: 5100,
        difference: 0,
        cash_removed: 0,
        cash_removed_before: 0,
      });
      expect(await day.items(answer.close_id)).toEqual([
        ["2038-01-04", "cash_in", thb(900), false, true],
        ["2038-01-04", "cash_in", thb(1500), false, true],
        ["2038-01-04", "cash_refunds", -thb(300), false, true],
      ]);
      expect(await day.row(answer.close_id)).toMatchObject({
        business_date: "2038-01-04",
        timezone: "Asia/Bangkok",
        currency: "THB",
        closed_by: shop.members.staff.id,
        status: "closed",
        note: null,
      });
      const after = await day.preview();
      expect(after).toMatchObject({
        closed_today: true,
        float_carried: thb(5100),
        figures: NONE,
        rows: [],
        last_close: { id: answer.close_id, closed_by: shop.members.staff.id },
      });
    });
  });

  it("E2, deposits on their own two lines: 5,100 + 600 + 3,000 - 1,500 = 7,200, takings 600 (not 3,600); the kept 500 moves no cash and is its own line of the other takings; the second close does not sweep in the 2 January deposit either (else 9,200)", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      const { order98 } = await monday(day);
      const { shown, answer } = await tuesday(day, order98);
      expect(shown.figures).toEqual(
        figures({
          cash_in: 600,
          deposit_cash_in: 3000,
          deposit_cash_out: 1500,
        }),
      );
      expect(shown.other_takings).toEqual([
        { method: "deposit", received: thb(500), refunded: 0, undone: 0 },
      ]);
      expect(await stored(day, answer)).toMatchObject({
        opening_float: 5100,
        float_carried: 5100,
        expected_cash: 7200,
        difference: 0,
      });
    });
  });

  it("E3, a day when nothing moved closes with six zeros and no items", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      const { wed } = await toWednesday(day);
      expect(wed.shown.figures).toEqual(NONE);
      expect(await stored(day, wed.answer)).toMatchObject({
        opening_float: 7200,
        cash_in: 0,
        cash_refunds: 0,
        cash_paid_out: 0,
        cash_collected: 0,
        deposit_cash_in: 0,
        deposit_cash_out: 0,
        expected_cash: 7200,
        difference: 0,
      });
      expect(await day.items(wed.answer.close_id)).toEqual([]);
    });
  });

  it("E4 to E7: Friday covers Thursday, which nobody closed, each row on its own day; Monday's order refunded on Friday is Friday's; fuel 250; expected 7,750, counted 7,730: -20 with a note; Monday's close still reads 2,400", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      const week = await toFriday(day);
      const { shown, answer } = await day.close(thb(7730), { note: NOTE });
      expect(shown.figures).toEqual(figures(FRIDAY));
      expect(shown.rows.map((r) => [r.id, r.business_date, r.late])).toEqual(
        expect.arrayContaining([
          [week.thursday, "2038-01-07", false],
          [week.midnight, "2038-01-08", false],
          [week.fuel, "2038-01-08", false],
        ]),
      );
      expect(await stored(day, answer)).toEqual({
        opening_float: 7200,
        float_carried: 7200,
        cash_in: 1200,
        cash_refunds: 400,
        cash_paid_out: 250,
        cash_collected: 0,
        deposit_cash_in: 0,
        deposit_cash_out: 0,
        expected_cash: 7750,
        counted_cash: 7730,
        difference: -20,
        cash_removed: 0,
        cash_removed_before: 0,
      });
      expect(await day.items(answer.close_id)).toEqual([
        ["2038-01-07", "cash_in", thb(500), false, true],
        ["2038-01-08", "cash_in", thb(700), false, true],
        ["2038-01-08", "cash_paid_out", -thb(250), false, true],
        ["2038-01-08", "cash_refunds", -thb(400), false, true],
      ]);
      expect(await stored(day, week.answer)).toMatchObject({ cash_in: 2400 });
    });
  });

  it("the day turns at midnight at the shop, to the microsecond: 23:59:59.999999 is Thursday's, 00:00 is Friday's", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      await toWednesday(day);
      await day.paid(thb(1), "2038-01-07T16:59:59.999999Z");
      await day.paid(thb(2), "2038-01-07T17:00:00Z");
      await day.clock(jan(8, "20:00"));
      const { answer } = await day.close(thb(7203));
      expect(await day.items(answer.close_id)).toEqual([
        ["2038-01-07", "cash_in", thb(1), false, true],
        ["2038-01-08", "cash_in", thb(2), false, true],
      ]);
    });
  });

  it("which refunds count: a cash refund of a transfer payment does, a transfer refund of a cash payment does not", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      const cash = await day.paid(thb(1000), jan(4, "10:00"));
      const transfer = await day.paid(thb(1000), jan(4, "10:00"), "transfer");
      await day.refunded(cash, thb(100), jan(4, "11:00"), "transfer");
      await day.refunded(transfer, thb(200), jan(4, "11:00"));
      await day.clock(jan(4, "20:00"));
      const shown = await day.preview();
      expect(shown.figures).toEqual(
        figures({ cash_in: 1000, cash_refunds: 200 }),
      );
    });
  });
});

describe("counting: the difference, the note, cash below 0 (E7, E11)", () => {
  it("E7 with no note is note_needed and nothing is written; a blank note is invalid_request; a difference of 0 needs none", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      await toFriday(day);
      const before = await day.written();
      const { answer } = await day.close(thb(7730));
      expect(answer).toMatchObject({
        ok: false,
        reason: "note_needed",
        difference: -thb(20),
      });
      const shown = await day.preview();
      expect(
        (
          await day.send(
            "staff",
            closeRequest(shown, day.locationId, thb(7730), { note: "  " }),
          )
        ).raised,
      ).toEqual({ code: "22023", message: "invalid_request" });
      expect(await day.written()).toBe(before);
      expect((await day.close(thb(7750))).answer.ok).toBe(true);
    });
  });

  it("E11, satang: a refund of 300.50 from an empty drawer: expected -300.50, counted 0, over 300.50 with a note", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      const paid = await day.paid(thb(1000), jan(2), "transfer");
      await day.refunded(paid, 30050, jan(4, "12:00"));
      await day.clock(jan(4, "20:00"));
      const { answer } = await day.close(0, {
        opening_float: 0,
        note: "Paid from the owner's pocket",
      });
      expect(await day.row(answer.close_id)).toMatchObject({
        cash_refunds: 30050,
        expected_cash: -30050,
        counted_cash: 0,
        difference: 30050,
      });
    });
  });
});

describe("one close a day, and one key (E8, D2)", () => {
  it("E8: a second close the same day is already_closed, with who and when; nothing is written", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      await toFriday(day);
      await day.close(thb(7730), { note: NOTE }, "manager");
      const before = await day.written();
      await day.clock(jan(8, "20:05"));
      const { answer } = await day.close(thb(7730), {}, "staff");
      expect(answer).toMatchObject({
        ok: false,
        reason: "already_closed",
        closed_by: shop.members.manager.id,
      });
      expect(new Date(answer.at as string).toISOString()).toBe(
        "2038-01-08T13:02:00.000Z",
      );
      expect(await day.written()).toBe(before);
    });
  });

  it("a true resend is answered with the first close: with the same body, with other figures in seen (they moved since), and just after midnight", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      await toFriday(day);
      await day.clock(jan(8, "23:59"));
      const { request, answer } = await day.close(thb(7730), { note: NOTE });
      expect(answer).toMatchObject({ ok: true, repeat: false });
      const before = await day.written();
      const again = { ...answer, repeat: true };
      expect((await day.send("staff", request)).answer).toEqual(again);
      await day.paid(thb(300), jan(8, "23:59"));
      expect(
        (
          await day.send("staff", {
            ...request,
            seen: (await day.preview()).figures,
          })
        ).answer,
      ).toEqual(again);
      await day.clock(jan(9, "00:01"));
      expect((await day.send("staff", request)).answer).toEqual(again);
      expect(await day.written()).toBe(before);
    });
  });

  it("the same key with anything typed otherwise, or from another member, is key_reused: a recount of 7,750 is never answered as the 7,730 that is stored", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      await toFriday(day);
      const { request, answer } = await day.close(thb(7730), {
        note: NOTE,
        cash_removed: thb(100),
      });
      expect(answer.ok).toBe(true);
      const before = await day.written();
      for (const typed of [
        { counted_cash: thb(7750) },
        { opening_float: thb(7180) },
        { cash_removed: 0 },
        { note: "Another note" },
        { note: null },
        { business_date: "2038-01-09" },
        {
          cash_removed_before: thb(50),
          seen: { ...(request.seen as Figures), removed_before: thb(50) },
        },
        { location_id: other.locationId },
      ]) {
        const sent = await day.send("staff", { ...request, ...typed });
        // Another shop's location is not found before its key is looked at.
        expect(sent.answer, JSON.stringify(typed)).toEqual({
          ok: false,
          reason: "location_id" in typed ? "not_found" : "key_reused",
        });
      }
      expect((await day.send("manager", request)).answer).toEqual({
        ok: false,
        reason: "key_reused",
      });
      expect(await day.written()).toBe(before);
    });
  });

  it("the same key at another location of the shop is key_reused", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      const { request } = await monday(day);
      const branch = randomUUID();
      await day.run(
        `insert into platform.locations (id, tenant_id, name, timezone) values ('${branch}', '${shop.id}', 'Branch', 'Asia/Bangkok');`,
      );
      expect(
        (await day.send("staff", { ...request, location_id: branch })).answer,
      ).toEqual({ ok: false, reason: "key_reused" });
    });
  });

  it("a resend after the day was reopened is key_reused, not 'closed': the day is open", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      const { request, answer } = await monday(day);
      await day.reopen(answer.close_id);
      expect((await day.send("staff", request)).answer).toEqual({
        ok: false,
        reason: "key_reused",
      });
      expect((await day.preview()).closed_today).toBe(false);
    });
  });
});

describe("late cash and a reopen (E9, E12)", () => {
  it("E9a: 300 at 20:30, reopened at 21:00 and closed again: 8,050 expected, 8,030 counted, -20; the first close is kept, reopened, its items no longer live; the same rows are the new one's", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      await toFriday(day);
      const first = await day.close(thb(7730), { note: NOTE });
      const late = await day.paid(thb(300), jan(8, "20:30"));
      expect(await day.preview()).toMatchObject({
        closed_today: true,
        figures: figures({ cash_in: 300 }),
        rows: [{ id: late, business_date: "2038-01-08", late: true }],
      });
      await day.clock(jan(8, "21:00"));
      expect(await day.reopen(first.answer.close_id, "recount")).toMatchObject({
        ok: true,
        close_id: first.answer.close_id,
      });
      expect(await day.row(first.answer.close_id)).toMatchObject({
        status: "reopened",
        reopened_by: shop.members.owner.id,
        reopen_reason: "recount",
        counted_cash: thb(7730),
      });
      expect((await day.items(first.answer.close_id)).map((i) => i[4])).toEqual(
        [false, false, false, false],
      );
      const again = await day.close(thb(8030), { note: NOTE });
      expect(again.shown).toMatchObject({
        closed_today: false,
        float_carried: thb(7200),
        reopened_float: null,
      });
      expect(await stored(day, again.answer)).toMatchObject({
        opening_float: 7200,
        cash_in: 1500,
        expected_cash: 8050,
        difference: -20,
      });
      // Nobody has closed Friday, so none of them is late.
      expect(await day.items(again.answer.close_id)).toEqual([
        ["2038-01-07", "cash_in", thb(500), false, true],
        ["2038-01-08", "cash_in", thb(300), false, true],
        ["2038-01-08", "cash_in", thb(700), false, true],
        ["2038-01-08", "cash_paid_out", -thb(250), false, true],
        ["2038-01-08", "cash_refunds", -thb(400), false, true],
      ]);
    });
  });

  it("E9b: no reopen. On Saturday a reopen of Friday is not_today; Saturday counts the 300 as late from Friday: 8,030; it is in one live close", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      await toFriday(day);
      const friday = await day.close(thb(7730), { note: NOTE });
      await day.paid(thb(300), jan(8, "20:30"));
      await day.clock(jan(9, "20:00"));
      expect(await day.reopen(friday.answer.close_id)).toEqual({
        ok: false,
        reason: "not_today",
      });
      const { shown, answer } = await day.close(thb(8030));
      expect(shown.float_carried).toBe(thb(7730));
      expect(await stored(day, answer)).toMatchObject({
        expected_cash: 8030,
        difference: 0,
      });
      expect(await day.items(answer.close_id)).toEqual([
        ["2038-01-08", "cash_in", thb(300), true, true],
      ]);
    });
  });

  it("late is judged by the closes, not by when the row was written: a row written before Friday's close but saved after it is late too", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      await toFriday(day);
      await day.close(thb(7730), { note: NOTE });
      await day.paid(thb(300), jan(8, "20:01"), "cash", {
        created_at: jan(8, "20:01"),
      });
      await day.clock(jan(9, "20:00"));
      const { shown, answer } = await day.close(thb(8030));
      expect(shown.rows.map((r) => r.late)).toEqual([true]);
      expect(await day.items(answer.close_id)).toEqual([
        ["2038-01-08", "cash_in", thb(300), true, true],
      ]);
    });
  });

  it("E12: the first close reopened and nobody closes until Thursday: Monday's and Tuesday's cash is counted then: 3,000 + 2,400 - 300 + 600 = 5,700 (3,000 if the start had moved)", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      const { answer } = await monday(day);
      await day.clock(jan(4, "21:00"));
      await day.reopen(answer.close_id);
      await day.paid(thb(600), jan(5, "10:00"));
      await day.clock(jan(7, "20:00"));
      const thursday = await day.close(thb(5700), { opening_float: thb(3000) });
      expect(thursday.shown).toMatchObject({
        start_date: "2038-01-04",
        figures: figures({ cash_in: 3000, cash_refunds: 300 }),
      });
      expect(await stored(day, thursday.answer)).toMatchObject({
        float_carried: null,
        expected_cash: 5700,
        difference: 0,
      });
    });
  });

  it("a reopen's refusals: staff are not_allowed; no reason is reason_needed; an unknown or another shop's close is not_found; twice is already_reopened; a reason over 500 letters is invalid_request", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      const { answer } = await monday(day);
      const id = answer.close_id;
      expect(await day.reopen(id, "Recount", "staff")).toEqual({
        ok: false,
        reason: "not_allowed",
      });
      for (const reason of [null, "", "  "])
        expect(await day.reopen(id, reason)).toEqual({
          ok: false,
          reason: "reason_needed",
        });
      expect(await day.reopen(randomUUID())).toEqual({
        ok: false,
        reason: "not_found",
      });
      expect(
        (
          await day.call(
            "owner",
            `platform.reopen_cash_close('${shop.id}', '${id}', '${"x".repeat(501)}')`,
          )
        ).raised,
      ).toEqual({ code: "22023", message: "invalid_request" });
      expect((await day.row(id)).status).toBe("closed");
      expect((await day.reopen(id, "Recount", "manager")).ok).toBe(true);
      expect(await day.reopen(id)).toEqual({
        ok: false,
        reason: "already_reopened",
      });
    });
  });
});

describe("cash taken out (E10, E15)", () => {
  it("E10: 6,000 to the bank leaves 1,730, Saturday's float; with the late 300 expected is 2,030. A float typed 1,700, with its note, gives 2,000, and 1,730 is stored beside it", async () => {
    for (const [typed, expected] of [
      [1730, 2030],
      [1700, 2000],
    ]) {
      await onFixedDay(shop, jan(4, "09:00"), async (day) => {
        await toFriday(day);
        const friday = await day.close(thb(7730), {
          note: NOTE,
          cash_removed: thb(6000),
        });
        expect(await stored(day, friday.answer)).toMatchObject({
          cash_removed: 6000,
          cash_removed_before: 0,
        });
        await day.paid(thb(300), jan(8, "20:30"));
        await day.clock(jan(9, "20:00"));
        const { shown, answer } = await day.close(thb(expected), {
          opening_float: thb(typed),
          // Less than was left: a note says why.
          note: typed < 1730 ? NOTE : null,
        });
        expect(shown.float_carried).toBe(thb(1730));
        expect(shown.figures.removed_before).toBe(0);
        expect(await stored(day, answer)).toMatchObject({
          opening_float: typed,
          float_carried: 1730,
          expected_cash: expected,
          difference: 0,
        });
      });
    }
  });

  /** Friday closed with 6,000 taken out, 300 late, reopened at 21:00. */
  async function fridayReopened(day: FixedDay) {
    await toFriday(day);
    const { answer } = await day.close(thb(7730), {
      note: NOTE,
      cash_removed: thb(6000),
    });
    await day.paid(thb(300), jan(8, "20:30"));
    await day.clock(jan(8, "21:00"));
    await day.reopen(answer.close_id);
  }
  const nextFloat = async (day: FixedDay) =>
    (await day.preview()).float_carried;

  it("E15: closed again, 2,030 in the drawer and 6,000 already taken out: 8,030 counted, -20 (not -6,020), next float 2,030; from then on nothing is 'already taken out'", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      await fridayReopened(day);
      const { shown, answer } = await day.close(thb(2030), { note: NOTE });
      expect(shown.figures).toEqual(
        figures({ ...FRIDAY, cash_in: 1500, removed_before: 6000 }),
      );
      expect(await stored(day, answer)).toMatchObject({
        expected_cash: 8050,
        counted_cash: 8030,
        difference: -20,
        cash_removed: 6000,
        cash_removed_before: 6000,
      });
      expect(await nextFloat(day)).toBe(thb(2030));
      expect((await day.preview()).figures.removed_before).toBe(0);
    });
  });

  it("E15, twin 1: 500 more taken out at the second close: 6,500 in total, next float 1,530", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      await fridayReopened(day);
      const { answer } = await day.close(thb(2030), {
        note: NOTE,
        cash_removed: thb(6500),
      });
      expect(await stored(day, answer)).toMatchObject({
        difference: -20,
        cash_removed: 6500,
        cash_removed_before: 6000,
      });
      expect(await nextFloat(day)).toBe(thb(1530));
    });
  });

  it("E15, twin 2: nobody closes again on Friday; Saturday, with no cash, reads -20, not -6,020", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      await fridayReopened(day);
      await day.clock(jan(9, "20:00"));
      const { shown, answer } = await day.close(thb(2030), { note: NOTE });
      expect(shown).toMatchObject({
        float_carried: thb(7200),
        figures: { removed_before: thb(6000) },
      });
      expect(await stored(day, answer)).toMatchObject({
        expected_cash: 8050,
        counted_cash: 8030,
        difference: -20,
      });
      expect(await nextFloat(day)).toBe(thb(2030));
    });
  });

  it("E15, twin 3: the 6,000 was put back: lowered to 0 with a note it goes through at -20, next float 8,030; without a note it is note_needed, at a difference of 0 too; reopened again, the 6,000 does not come back", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      await fridayReopened(day);
      const before = await day.written();
      expect(
        (await day.close(thb(8050), { cash_removed_before: 0 })).answer,
      ).toMatchObject({ ok: false, reason: "note_needed", difference: 0 });
      expect(await day.written()).toBe(before);
      const { shown, answer } = await day.close(thb(8030), {
        cash_removed_before: 0,
        note: "Put back",
      });
      expect(shown.figures.removed_before).toBe(thb(6000));
      expect(await stored(day, answer)).toMatchObject({
        counted_cash: 8030,
        difference: -20,
        cash_removed: 0,
        cash_removed_before: 0,
      });
      expect(await nextFloat(day)).toBe(thb(8030));
      await day.reopen(answer.close_id);
      expect((await day.preview()).figures.removed_before).toBe(0);
    });
  });

  it("E15, twin 4: closed and reopened twice, the 6,000 is carried once, not 12,000", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      await fridayReopened(day);
      const second = await day.close(thb(2030), { note: NOTE });
      await day.clock(jan(8, "21:30"));
      await day.reopen(second.answer.close_id);
      const { shown, answer } = await day.close(thb(2030), { note: NOTE });
      expect(shown.figures.removed_before).toBe(thb(6000));
      expect(await stored(day, answer)).toMatchObject({
        counted_cash: 8030,
        difference: -20,
      });
    });
  });

  it("'already taken out' is one of the figures seen: another figure than the server's is figures_changed; more than was shown is invalid_request", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      await fridayReopened(day);
      const before = await day.written();
      const shown = await day.preview();
      const stale = closeRequest(
        { ...shown, figures: { ...shown.figures, removed_before: 0 } },
        day.locationId,
        thb(8050),
      );
      expect((await day.send("staff", stale)).answer).toEqual({
        ok: false,
        reason: "figures_changed",
        figures: shown.figures,
      });
      const more = closeRequest(shown, day.locationId, thb(2030), {
        cash_removed_before: thb(6001),
        note: NOTE,
      });
      expect((await day.send("staff", more)).raised).toEqual({
        code: "22023",
        message: "invalid_request",
      });
      expect(await day.written()).toBe(before);
    });
  });

  it("cash_removed_before is never more than the reopened close took out: 7,000 claimed as shown and as already taken out, where it took 6,000, is figures_changed, with a note too; nothing is written; at 6,000 it goes through", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      await fridayReopened(day);
      const before = await day.written();
      const shown = await day.preview();
      expect(shown.figures.removed_before).toBe(thb(6000));
      const claimed = closeRequest(
        { ...shown, figures: { ...shown.figures, removed_before: thb(7000) } },
        day.locationId,
        thb(2030),
        { note: NOTE },
      );
      expect(claimed.cash_removed_before).toBe(thb(7000));
      expect((await day.send("staff", claimed)).answer).toEqual({
        ok: false,
        reason: "figures_changed",
        figures: shown.figures,
      });
      expect(await day.written()).toBe(before);
      const { answer } = await day.close(thb(2030), { note: NOTE });
      expect(await stored(day, answer)).toMatchObject({
        cash_removed_before: 6000,
      });
    });
  });

  it("a first close reopened after 4,000 was taken out: the preview gives back its float, 3,000 (not the 1,100 in the drawer: 'over 1,900'); 1,100 + 4,000 = 5,100, difference 0; reopened twice, still 3,000 and 4,000", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      const first = await monday(day, { cash_removed: thb(4000) });
      expect(first.answer.ok).toBe(true);
      // While it is live there is a float to carry, and none to give back.
      expect(await day.preview()).toMatchObject({
        float_carried: thb(1100),
        reopened_float: null,
      });
      let last = first.answer.close_id;
      for (const time of ["20:10", "20:20"]) {
        await day.clock(jan(4, time));
        await day.reopen(last);
        const { shown, answer } = await day.close(thb(1100));
        expect(shown).toMatchObject({
          float_carried: null,
          reopened_float: thb(3000),
          figures: { removed_before: thb(4000) },
        });
        expect(await stored(day, answer)).toMatchObject({
          opening_float: 3000,
          float_carried: null,
          expected_cash: 5100,
          counted_cash: 5100,
          difference: 0,
          cash_removed: 4000,
        });
        last = answer.close_id;
      }
    });
  });
});

describe("an opening float that is not what the last close left", () => {
  it("less, without a note: note_needed with what was left and from which day, nothing written, at a difference of 0; with a note it closes", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      await toWednesday(day);
      await day.clock(jan(7, "20:00"));
      const less = { opening_float: thb(7000) };
      const { answer } = await day.close(thb(7000), less);
      expect(answer).toEqual({
        ok: false,
        reason: "note_needed",
        expected_cash: thb(7000),
        difference: 0,
        float_carried: thb(7200),
        float_from: "2038-01-06",
      });
      expect((await day.preview()).closed_today).toBe(false);
      const noted = await day.close(thb(7000), { ...less, note: NOTE });
      expect(await stored(day, noted.answer)).toMatchObject({
        opening_float: 7000,
        float_carried: 7200,
        difference: 0,
      });
    });
  });

  it("more, without a note: the database closes it", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      await toWednesday(day);
      await day.clock(jan(7, "20:00"));
      const { answer } = await day.close(thb(7500), { opening_float: thb(7500) });
      expect(await stored(day, answer)).toMatchObject({ opening_float: 7500, float_carried: 7200 });
    });
  });

  it("the only close was reopened: less than that close's own float needs a note, and the answer says its float; the same float does not", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      const first = await monday(day);
      await day.clock(jan(4, "20:10"));
      await day.reopen(first.answer.close_id);
      const { answer } = await day.close(thb(4900), { opening_float: thb(2800) });
      expect(answer).toEqual({
        ok: false,
        reason: "note_needed",
        expected_cash: thb(4900),
        difference: 0,
        reopened_float: thb(3000),
      });
      expect((await day.close(thb(5100))).answer).toMatchObject({ ok: true });
    });
  });

  it("the first close ever asks nothing, whatever float is typed", async () => {
    await onFixedDay(shop, jan(4, "20:00"), async (day) => {
      expect((await day.close(0, { opening_float: 0 })).answer).toMatchObject({ ok: true });
    });
  });
});

describe("the start line (E13, E14, P13, P19)", () => {
  it("E13: the zone corrected to Tokyo on Tuesday moves Sunday's 23:30 cash to 4 January there, but not over the start line: Tuesday's expected stays 7,200, not 7,700; Monday's close keeps its zone and dates", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      const sunday = await day.paid(thb(500), jan(3, "23:30"));
      const { order98, answer: mon } = await monday(day);
      await day.zone("Asia/Tokyo");
      const { shown, answer } = await tuesday(day, order98);
      expect(shown.timezone).toBe("Asia/Tokyo");
      expect(shown.rows.map((r) => r.id)).not.toContain(sunday);
      expect(await stored(day, answer)).toMatchObject({
        expected_cash: 7200,
        difference: 0,
      });
      expect(await day.row(mon.close_id)).toMatchObject({
        timezone: "Asia/Bangkok",
        business_date: "2038-01-04",
      });
      expect((await day.row(answer.close_id)).timezone).toBe("Asia/Tokyo");
    });
  });

  it("the line is the first instant of the first day at the shop: 23:59:59.999999 on Sunday is before it, 00:00 on Monday is on it, wherever the coarse bound lies", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      await monday(day);
      await day.paid(thb(1), "2038-01-03T16:59:59.999999Z");
      await day.paid(thb(2), "2038-01-03T17:00:00Z");
      await day.paid(thb(4), jan(4, "03:00"));
      await day.clock(jan(5, "20:00"));
      expect((await day.preview()).figures.cash_in).toBe(thb(6));
      const { answer } = await day.close(thb(5106));
      expect(await day.items(answer.close_id)).toEqual([
        ["2038-01-04", "cash_in", thb(2), true, true],
        ["2038-01-04", "cash_in", thb(4), true, true],
      ]);
    });
  });

  it("E14: cash taken on Tuesday and recorded with Sunday's date is on or after the line by when it was written: a late row, expected 7,700, not 7,200", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      const { order98 } = await monday(day);
      await day.paid(thb(500), jan(3, "12:00"), "cash", {
        created_at: jan(5, "15:00"),
      });
      const { answer } = await tuesday(day, order98, 7700);
      expect(await stored(day, answer)).toMatchObject({
        expected_cash: 7700,
        difference: 0,
      });
      expect(await day.items(answer.close_id)).toContainEqual([
        "2038-01-03",
        "cash_in",
        thb(500),
        true,
        true,
      ]);
    });
  });

  it("a row sent five minutes ahead at 23:58 is tomorrow's: shown as dated ahead today, not counted today, counted tomorrow; a row back-dated into a closed day is late in the next close", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      await toWednesday(day);
      await day.clock(jan(7, "23:58"));
      const ahead = await day.paid(thb(300), jan(8, "00:03"));
      const thursday = await day.close(thb(7200));
      expect(thursday.shown.figures).toEqual(NONE);
      expect(thursday.shown.rows).toEqual([]);
      expect(thursday.shown.dated_ahead).toMatchObject([
        { id: ahead, business_date: "2038-01-08", amount: thb(300) },
      ]);
      expect(await day.items(thursday.answer.close_id)).toEqual([]);
      await day.paid(thb(50), jan(6, "12:00"), "cash", {
        created_at: jan(8, "10:00"),
      });
      await day.clock(jan(8, "20:00"));
      const { shown, answer } = await day.close(thb(7550));
      expect(shown.dated_ahead).toEqual([]);
      expect(await day.items(answer.close_id)).toEqual([
        ["2038-01-06", "cash_in", thb(50), true, true],
        ["2038-01-08", "cash_in", thb(300), false, true],
      ]);
    });
  });
});

describe("the date and the zone (P22, D3)", () => {
  it("the date sent must be today: after midnight a form of yesterday is date_changed, with today's date, and nothing is written; tomorrow's too", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      await toFriday(day);
      const shown = await day.preview();
      const before = await day.written();
      await day.clock(jan(9, "00:01"));
      for (const business_date of ["2038-01-08", "2038-01-10"])
        expect(
          (
            await day.send(
              "staff",
              closeRequest(shown, day.locationId, thb(7750), { business_date }),
            )
          ).answer,
        ).toEqual({ ok: false, reason: "date_changed", today: "2038-01-09" });
      expect(await day.written()).toBe(before);
    });
  });

  it("earlier_than_last_close: Saturday closed in Tokyo's zone at 22:30 on Friday, the zone put back: Friday can't be closed after it", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      await toFriday(day);
      await day.zone("Asia/Tokyo");
      await day.clock(jan(8, "22:30"));
      const saturday = await day.close(thb(7750));
      expect(await day.row(saturday.answer.close_id)).toMatchObject({
        business_date: "2038-01-09",
      });
      await day.zone("Asia/Bangkok");
      const before = await day.written();
      expect((await day.close(thb(7750))).answer).toMatchObject({
        ok: false,
        reason: "earlier_than_last_close",
        business_date: "2038-01-09",
      });
      expect(await day.written()).toBe(before);
    });
  });

  it("not_latest: Friday closed in Bangkok at 7,730, Saturday closed in Tokyo's zone, the zone put back: Friday can't be reopened, so Sunday expects 7,730 (8,280 with Friday's 550 counted twice: 'short 550')", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      await toFriday(day);
      const friday = await day.close(thb(7730), { note: NOTE });
      await day.zone("Asia/Tokyo");
      await day.clock(jan(8, "22:30"));
      expect((await day.close(thb(7730))).answer.ok).toBe(true);
      await day.zone("Asia/Bangkok");
      expect(await day.reopen(friday.answer.close_id)).toEqual({
        ok: false,
        reason: "not_latest",
      });
      expect((await day.row(friday.answer.close_id)).status).toBe("closed");
      await day.clock(jan(10, "20:00"));
      const { answer } = await day.close(thb(7730));
      expect(await stored(day, answer)).toMatchObject({
        expected_cash: 7730,
        difference: 0,
      });
    });
  });
});

describe("the figures the caller saw (P11)", () => {
  it("each of the six moved alone is figures_changed, with the new seven, and so is a pair that leaves expected the same; nothing is written; then the new figures go through", async () => {
    const moved: [
      string,
      (day: FixedDay, deposit: string) => Promise<unknown>,
      Partial<Figures>,
    ][] = [
      [
        "cash_in",
        (day) => day.paid(thb(500), jan(5, "19:00")),
        { cash_in: 500 },
      ],
      [
        "cash_refunds",
        async (day) =>
          day.refunded(
            await day.paid(thb(10), jan(3), "transfer"),
            thb(10),
            jan(5, "19:00"),
          ),
        { cash_refunds: 10 },
      ],
      ["cash_paid_out", (day) => day.spent(thb(20)), { cash_paid_out: 20 }],
      [
        "cash_collected",
        (day) => day.collected(thb(25)),
        { cash_collected: 25 },
      ],
      [
        "20 collected, not paid out: the same drawer, another figure",
        async (day) => {
          await day.paid(thb(20), jan(5, "19:00"));
          await day.collected(thb(20));
        },
        { cash_in: 20, cash_collected: 20 },
      ],
      [
        "deposit_cash_in",
        (day) => day.depositIn(thb(30), jan(5, "19:00")),
        { deposit_cash_in: 30 },
      ],
      [
        "deposit_cash_out",
        (day, deposit) => day.depositOut(deposit, thb(40), jan(5, "19:00")),
        { deposit_cash_out: 40 },
      ],
      [
        "+500 cash and 500 of a deposit given back",
        async (day, deposit) => {
          await day.paid(thb(500), jan(5, "19:00"));
          await day.depositOut(deposit, thb(500), jan(5, "19:00"));
        },
        { cash_in: 500, deposit_cash_out: 500 },
      ],
    ];
    for (const [what, move, now] of moved) {
      await onFixedDay(shop, jan(4, "09:00"), async (day) => {
        const { order98 } = await monday(day);
        await day.clock(jan(5, "20:00"));
        const shown = await day.preview();
        expect(shown.figures).toEqual(NONE);
        await move(day, order98);
        const before = await day.written();
        const request = closeRequest(shown, day.locationId, thb(5100));
        expect((await day.send("staff", request)).answer, what).toEqual({
          ok: false,
          reason: "figures_changed",
          figures: figures(now),
        });
        expect(await day.written(), what).toBe(before);
        expect(
          (
            await day.send("staff", {
              ...request,
              seen: figures(now),
              note: "Seen",
            })
          ).answer,
          what,
        ).toMatchObject({ ok: true, repeat: false });
      });
    }
  });
});

describe("what else moves, and what does not (P16, P20, D5)", () => {
  it("a server-written reversal of a cash refund and of a deposit given back moves no figure, that day or later, and the later day still closes", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      const paid = await day.paid(thb(1000), jan(4, "10:00"));
      const refund = await day.refunded(paid, thb(400), jan(4, "11:00"));
      const deposit = await day.depositIn(thb(2000), jan(4, "12:00"));
      const back = await day.depositOut(deposit, thb(2000), jan(4, "13:00"));
      await day.clock(jan(4, "20:00"));
      const before = (await day.preview()).figures;
      const reverse = async (id: string, at: string) =>
        day.ledgerRow("reversal", null, thb(400), at, {
          order_id: await day.run(
            `select order_id from platform.payments where id = '${id}';`,
          ),
          reverses_payment_id: id,
          source: "system",
          recorded_by: null,
        });
      await reverse(refund, jan(4, "14:00"));
      expect((await day.preview()).figures).toEqual(before);
      expect((await day.close(thb(600), { opening_float: 0 })).answer.ok).toBe(
        true,
      );
      await reverse(back, jan(5, "10:00"));
      await day.clock(jan(5, "20:00"));
      const { shown, answer } = await day.close(thb(600));
      expect(shown.figures).toEqual(NONE);
      expect(answer.ok).toBe(true);
    });
  });

  it("another location's cash is its own: the branch and the default location each count their rows once, and other takings too", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      const [branch, product, order] = [
        randomUUID(),
        randomUUID(),
        await day.order(),
      ];
      await day.run(`
        insert into platform.locations (id, tenant_id, name, timezone) values ('${branch}', '${shop.id}', 'Branch', 'Asia/Bangkok');
        insert into platform.products (id, tenant_id, name, vehicle_type) values ('${product}', '${shop.id}', 'Cash money', 'motorbike');
        insert into platform.rentals (tenant_id, order_id, product_id, product_type, location_id, quantity, starts_at, ends_at, status, position)
        values ('${shop.id}', '${order}', '${product}', 'vehicle', '${branch}', 1, '${jan(5)}', '${jan(6)}', 'booked', 0);`);
      await day.paid(thb(700), jan(4, "10:00"), "cash", { order_id: order });
      await day.paid(thb(80), jan(4, "10:00"), "transfer", { order_id: order });
      await day.paid(thb(900), jan(4, "10:00"), "cash", {
        order_id: await day.order("canceled"),
      });
      const here = await day.preview();
      const there = await day.preview("staff", branch);
      expect([here.figures.cash_in, there.figures.cash_in]).toEqual([
        thb(900),
        thb(700),
      ]);
      expect(here.other_takings).toEqual([]);
      expect(there.other_takings).toEqual([
        { method: "transfer", received: thb(80), refunded: 0, undone: 0 },
      ]);
    });
  });

  it("takings by other methods: today's only, per method, received and refunded as two figures, never netted; a kept deposit is its own line; deposits taken or returned by transfer, a withholding and cash are left out", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      const t = await day.paid(thb(2000), jan(5, "00:00"), "transfer");
      await day.refunded(t, thb(300), jan(5, "11:00"), "transfer");
      await day.paid(thb(70), jan(5, "11:00"), "other");
      await day.paid(thb(1), jan(4, "23:59"), "transfer");
      await day.paid(thb(1), jan(6, "00:00"), "transfer");
      await day.paid(thb(900), jan(5, "11:00"));
      const deposit = await day.depositIn(
        thb(1000),
        jan(5, "11:00"),
        "transfer",
      );
      await day.depositKept(deposit, thb(500), jan(5, "12:00"));
      await day.depositOut(deposit, thb(500), jan(5, "12:00"), "transfer");
      await day.ledgerRow("withholding", "transfer", thb(30), jan(5, "12:00"));
      await day.clock(jan(5, "20:00"));
      expect((await day.preview()).other_takings).toEqual([
        { method: "deposit", received: thb(500), refunded: 0, undone: 0 },
        { method: "other", received: thb(70), refunded: 0, undone: 0 },
        { method: "transfer", received: thb(2000), refunded: thb(300), undone: 0 },
      ]);
    });
  });
});

describe("the request (P21)", () => {
  it("is read by its JSON types before anything else: each wrong shape is invalid_request (22023), nothing written", async () => {
    await onFixedDay(shop, jan(4, "20:00"), async (day) => {
      const shown = await day.preview();
      const good = closeRequest(shown, day.locationId, thb(100), {
        opening_float: thb(100),
      });
      const without = (key: string) =>
        Object.fromEntries(Object.entries(good).filter(([k]) => k !== key));
      const seen = good.seen as Record<string, unknown>;
      const wrong: unknown[] = [
        [],
        "x",
        5,
        null,
        { ...good, at: "2038-01-04" },
        ...[
          "location_id",
          "business_date",
          "opening_float",
          "counted_cash",
          "cash_removed",
          "cash_removed_before",
          "seen",
        ].map(without),
        { ...good, location_id: 7 },
        { ...good, business_date: "2038-02-30" },
        { ...good, business_date: 20380104 },
        { ...good, opening_float: -1 },
        { ...good, opening_float: 1.5 },
        { ...good, counted_cash: true },
        { ...good, counted_cash: "abc" },
        { ...good, cash_removed: [] },
        // More taken out than was counted; less than was already taken out.
        { ...good, cash_removed: thb(100) + 1 },
        {
          ...good,
          cash_removed_before: 2,
          cash_removed: 1,
          seen: { ...seen, removed_before: 2 },
        },
        { ...good, note: "" },
        { ...good, note: "x".repeat(2001) },
        { ...good, note: 5 },
        { ...good, idempotency_key: "nope" },
        { ...good, seen: [] },
        { ...good, seen: { ...seen, tips: 0 } },
        ...Object.keys(seen).flatMap((k) => [
          {
            ...good,
            seen: Object.fromEntries(
              Object.entries(seen).filter(([s]) => s !== k),
            ),
          },
          { ...good, seen: { ...seen, [k]: null } },
          { ...good, seen: { ...seen, [k]: -1 } },
        ]),
      ];
      for (const request of wrong) {
        const { answer, raised } = await day.send("staff", request);
        expect(answer, JSON.stringify(request)).toBeNull();
        expect(raised, JSON.stringify(request)).toEqual({
          code: "22023",
          message: "invalid_request",
        });
      }
      for (const key of [
        without("idempotency_key"),
        { ...good, idempotency_key: null },
      ])
        expect((await day.send("staff", key)).answer).toEqual({
          ok: false,
          reason: "idempotency_key_required",
        });
      expect(await day.written()).toBe("0 0");
      expect((await day.send("staff", good)).answer).toMatchObject({
        ok: true,
      });
    });
  });
});

describe("who (P12)", () => {
  it("a mechanic, a driver and another shop's owner are not_allowed in all three, whatever they send; owner, manager and staff close; a location of another shop is not_found", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      const { answer, request } = await monday(day);
      const no = { ok: false, reason: "not_allowed" };
      for (const who of [
        "mechanic",
        "driver",
        { id: other.members.owner.id },
      ] as const) {
        const calls = [
          `platform.cash_close_preview('${shop.id}', '${shop.locationId}')`,
          `platform.close_cash('${shop.id}', '${JSON.stringify(request)}'::jsonb)`,
          `platform.reopen_cash_close('${shop.id}', '${answer.close_id}', 'x')`,
        ];
        for (const call of calls)
          expect((await day.call(who, call)).answer, call).toEqual(no);
      }
      for (const [n, who] of (
        ["owner", "manager", "staff"] as const
      ).entries()) {
        await day.clock(jan(5 + n, "20:00"));
        expect((await day.close(thb(5100), {}, who)).answer, who).toMatchObject(
          {
            ok: true,
          },
        );
      }
      const missing = { ok: false, reason: "not_found" };
      expect(await day.preview("staff", other.locationId)).toEqual(missing);
      expect(
        (
          await day.send("staff", {
            ...request,
            idempotency_key: randomUUID(),
            location_id: other.locationId,
          })
        ).answer,
      ).toEqual(missing);
      // The other shop's owner can't reach this close through their own shop.
      expect(
        (
          await day.call(
            { id: other.members.owner.id },
            `platform.reopen_cash_close('${other.id}', '${answer.close_id}', 'x')`,
          )
        ).answer,
      ).toEqual(missing);
    });
  });
});

describe("every row once (P10)", () => {
  /** A small generator with a fixed seed: the same week on every run. */
  const seeded = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  it.each([11, 22, 33])(
    "ten days of payments, refunds, deposits, expenses and collections with closes, skipped days, late rows and reopens (seed %i): bucket by bucket, live items plus uncounted rows are every movement since the start, each close's six figures are its items', the preview's are the uncounted rows'; after a last close each is in exactly one",
    async (seed) => {
      const random = seeded(seed);
      const upTo = (n: number) => 1 + Math.floor(random() * n);
      await onFixedDay(shop, jan(4, "09:00"), async (day) => {
        const payments: string[] = [];
        const deposits: string[] = [];
        /** Closes with the drawer as expected; answers the close. */
        const closeDay = async () => {
          const shown = await day.preview();
          const f = shown.figures;
          const float =
            shown.float_carried ?? shown.reopened_float ?? thb(3000);
          const expected =
            float +
            f.cash_in -
            f.cash_refunds -
            f.cash_paid_out -
            f.cash_collected +
            f.deposit_cash_in -
            f.deposit_cash_out;
          // With a float known, the preview says what the drawer holds.
          expect(shown.drawer_now).toBe(
            (shown.float_carried ?? shown.reopened_float) === null
              ? null
              : expected - f.removed_before,
          );
          const drawer = Math.max(0, expected - f.removed_before);
          const { answer } = await day.close(drawer, {
            opening_float: float,
            note: "Week",
            cash_removed: f.removed_before + Math.floor(drawer / 2),
          });
          expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
          return answer.close_id;
        };
        const sums = async () =>
          JSON.parse(
            await day.run(`
              with moves as (
                select * from platform_private.cash_moves('${shop.id}', '${shop.locationId}', false, null)
                where platform_private.cash_business_date(entered_at, 'Asia/Bangkok') >= '2038-01-04'),
              live as (select i.* from platform.cash_close_items i where i.tenant_id = '${shop.id}' and i.live)
              select jsonb_build_object(
                'all', (select jsonb_object_agg(bucket, s) from (select bucket, sum(amount) s from moves group by 1) x),
                'split', (select jsonb_object_agg(bucket, s) from (
                  select bucket, sum(amount) s from (
                    select bucket, amount from live
                    union all
                    select m.bucket, m.amount from moves m where not exists (
                      select 1 from live i where m.id in (i.payment_id, i.expense_id, i.collection_id))) y group by 1) x),
                'uncounted', (select count(*) from moves m where not exists (
                  select 1 from live i where m.id in (i.payment_id, i.expense_id, i.collection_id))),
                -- What the drawer figures of the uncounted rows must be.
                'left', (select jsonb_build_object(
                    'cash_in', coalesce(sum(m.amount) filter (where m.bucket = 'cash_in'), 0),
                    'cash_refunds', coalesce(-sum(m.amount) filter (where m.bucket = 'cash_refunds'), 0),
                    'cash_paid_out', coalesce(-sum(m.amount) filter (where m.bucket = 'cash_paid_out'), 0),
                    'cash_collected', coalesce(-sum(m.amount) filter (where m.bucket = 'cash_collected'), 0),
                    'deposit_cash_in', coalesce(sum(m.amount) filter (where m.bucket = 'deposit_cash_in'), 0),
                    'deposit_cash_out', coalesce(-sum(m.amount) filter (where m.bucket = 'deposit_cash_out'), 0))
                  from moves m where not exists (
                    select 1 from live i where m.id in (i.payment_id, i.expense_id, i.collection_id))),
                -- Closes, reopened ones too, whose six figures are not their items'.
                'unlike', (select count(*) from platform.cash_closes c
                  where c.tenant_id = '${shop.id}' and c.location_id = '${shop.locationId}'
                    and array[c.cash_in, -c.cash_refunds, -c.cash_paid_out, -c.cash_collected, c.deposit_cash_in, -c.deposit_cash_out]
                      is distinct from (
                        select array[coalesce(sum(i.amount) filter (where i.bucket = 'cash_in'), 0)::bigint,
                          coalesce(sum(i.amount) filter (where i.bucket = 'cash_refunds'), 0)::bigint,
                          coalesce(sum(i.amount) filter (where i.bucket = 'cash_paid_out'), 0)::bigint,
                          coalesce(sum(i.amount) filter (where i.bucket = 'cash_collected'), 0)::bigint,
                          coalesce(sum(i.amount) filter (where i.bucket = 'deposit_cash_in'), 0)::bigint,
                          coalesce(sum(i.amount) filter (where i.bucket = 'deposit_cash_out'), 0)::bigint]
                        from platform.cash_close_items i where i.close_id = c.id)),
                'twice', (select count(*) from (select 1 from live group by coalesce(payment_id, expense_id, collection_id) having count(*) > 1) x));`),
          ) as {
            all: Record<string, number>;
            split: unknown;
            uncounted: number;
            left: Record<string, number>;
            unlike: number;
            twice: number;
          };
        for (let d = 4; d <= 13; d++) {
          for (let n = 0; n < 4; n++) {
            const at = jan(d, `${10 + n}:00`);
            const what = random();
            await day.clock(at);
            if (what < 0.08) await day.collected(upTo(30000));
            else if (what < 0.45)
              payments.push(await day.paid(100 * upTo(900) + 50, at));
            else if (what < 0.6 && payments.length)
              await day.refunded(
                payments[upTo(payments.length) - 1],
                upTo(4000),
                at,
              );
            else if (what < 0.75)
              deposits.push(await day.depositIn(upTo(300000), at));
            else if (what < 0.85 && deposits.length)
              await day.depositOut(
                deposits[upTo(deposits.length) - 1],
                upTo(4000),
                at,
              );
            else await day.spent(upTo(30000));
          }
          await day.clock(jan(d, "20:00"));
          // The first day is closed; after it, about one day in three is not.
          if (d === 4 || random() < 0.7) {
            const id = await closeDay();
            payments.push(await day.paid(upTo(9000), jan(d, "20:30")));
            if (random() < 0.4) {
              await day.clock(jan(d, "21:00"));
              await day.reopen(id);
              if (random() < 0.5) await closeDay();
            }
          }
          const now = await sums();
          expect(now.split, `day ${d}`).toEqual(now.all);
          expect(now.twice).toBe(0);
          expect(now.unlike, `day ${d}`).toBe(0);
          expect((await day.preview()).figures, `day ${d}`).toEqual({
            ...now.left,
            removed_before: expect.any(Number),
          });
        }
        await day.clock(jan(14, "20:00"));
        await closeDay();
        const last = await sums();
        expect(last.all.cash_collected).toBeLessThan(0);
        expect(last).toMatchObject({
          uncounted: 0,
          unlike: 0,
          twice: 0,
        });
      });
    },
    60_000,
  );
});

// ----------------------------- the notes for cash close 2 (phase-1b-plan §11)

describe("what close_cash() alone holds (docs/phase-1b-plan.md, section 11)", () => {
  it("a past close is what its items say: its order's first rental at the branch moves the cash there for cash_moves(), but the close, its items and last_close still read 700, and the branch does not count it again", async () => {
    await onFixedDay(shop, jan(4, "09:00"), async (day) => {
      const [branch, product, order] = [
        randomUUID(),
        randomUUID(),
        await day.order(),
      ];
      const payment = await day.paid(thb(700), jan(4, "10:00"), "cash", {
        order_id: order,
      });
      await day.clock(jan(4, "20:00"));
      const { answer } = await day.close(thb(700), { opening_float: 0 });
      const row = await day.row(answer.close_id);
      const last = (await day.preview()).last_close;
      const items = [["2038-01-04", "cash_in", thb(700), false, true]];
      expect(await day.items(answer.close_id)).toEqual(items);
      await day.run(`
        insert into platform.locations (id, tenant_id, name, timezone) values ('${branch}', '${shop.id}', 'Branch', 'Asia/Bangkok');
        insert into platform.products (id, tenant_id, name, vehicle_type) values ('${product}', '${shop.id}', 'Cash notes', 'motorbike');
        insert into platform.rentals (tenant_id, order_id, product_id, product_type, location_id, quantity, starts_at, ends_at, status, position)
        values ('${shop.id}', '${order}', '${product}', 'vehicle', '${branch}', 1, '${jan(5)}', '${jan(6)}', 'booked', 0);`);
      const today = (location: string) =>
        day.run(
          `select count(*) from platform_private.cash_moves('${shop.id}', '${location}', false, null) where id = '${payment}';`,
        );
      // Asked now, the ledger says another thing than the close counted.
      expect([await today(day.locationId), await today(branch)]).toEqual([
        "0",
        "1",
      ]);
      expect(await day.row(answer.close_id)).toEqual(row);
      expect(await day.items(answer.close_id)).toEqual(items);
      expect((await day.preview()).last_close).toEqual(last);
      expect(last).toMatchObject({ expected_cash: thb(700) });
      expect(await day.preview("staff", branch)).toMatchObject({
        figures: NONE,
        rows: [],
      });
    });
  });

  it.each([
    // 17:30 the day before in UTC.
    ["Asia/Bangkok", "2038-01-05T00:30:00+07:00", "2038-01-05"],
    // 04:30 the day after in UTC, and 11:30 that day in Bangkok.
    ["America/New_York", "2038-01-04T23:30:00-05:00", "2038-01-04"],
  ])(
    "business_date is the date of `at` in the zone stored on the close, and that zone is the location's: %s at %s is %s",
    async (zone, at, date) => {
      await onFixedDay(shop, at, async (day) => {
        await day.zone(zone);
        const { answer } = await day.close(0, { opening_float: 0 });
        expect(answer).toMatchObject({ ok: true, business_date: date });
        const row = await day.row(answer.close_id);
        expect(row).toMatchObject({ timezone: zone, business_date: date });
        expect(new Date(row.at as string)).toEqual(new Date(at));
        expect(
          await day.run(
            `select business_date = (at at time zone timezone)::date from platform.cash_closes where id = '${answer.close_id}';`,
          ),
        ).toBe("t");
      });
    },
  );

  it("the zone's name is a known one: it is the location's, which refuses an unknown name; the request can't name one; and no date can be worked out in an unknown zone, so no close could be written with one", async () => {
    await onFixedDay(shop, jan(4, "20:00"), async (day) => {
      await expect(day.zone("Mars/Olympus")).rejects.toThrow(
        /22023: Unknown time zone: Mars\/Olympus/,
      );
      await expect(
        day.run(
          "select platform_private.cash_business_date('2038-01-04T13:00:00Z', 'Mars/Olympus');",
        ),
      ).rejects.toThrow(/22023/);
      const request = closeRequest(await day.preview(), day.locationId, 0, {
        opening_float: 0,
      });
      expect(
        (await day.send("staff", { ...request, timezone: "Asia/Tokyo" }))
          .raised,
      ).toEqual({ code: "22023", message: "invalid_request" });
      expect(await day.written()).toBe("0 0");
      const { answer } = await day.send("staff", request);
      expect(
        await day.run(
          `select count(*) from platform.cash_closes c
           join pg_catalog.pg_timezone_names z on z.name = c.timezone
           where c.id = '${answer!.close_id}';`,
        ),
      ).toBe("1");
    });
  });
});

// ------------------------------------------------------------- the real clock

describe("a whole day on the real clock, the functions as they are", () => {
  it("preview, close, late cash, reopen, close again, through the API: the database's own today, one live close, the late cash counted once, each step in the audit with who", async () => {
    const service = serviceClient();
    const staff = real.members.staff;
    const owner = real.members.owner;
    const rpc = async <T>(
      db: Db,
      fn: string,
      args: Record<string, unknown>,
    ) => {
      const { data, error } = await db.rpc(
        fn as never,
        {
          p_tenant_id: real.id,
          ...args,
        } as never,
      );
      expect(error).toBeNull();
      return data as T;
    };
    const preview = () =>
      rpc<Preview>(staff.db, "cash_close_preview", {
        p_location_id: real.locationId,
      });
    const close = (request: unknown) =>
      rpc<CloseAnswer>(staff.db, "close_cash", { p_close: request });
    const order = await makeOrder(real);
    await addCharge(real, order, { total: thb(5000) });
    const pay = async (amount: number) =>
      taken(
        await asStaff(staff.db, "record_payment", real, {
          order_id: order,
          amount,
          method: "cash",
        }),
      );

    await pay(thb(900));
    const shown = await preview();
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: shown.timezone,
    }).format(new Date());
    expect(shown).toMatchObject({
      ok: true,
      today,
      start_date: today,
      closed_today: false,
      figures: figures({ cash_in: 900 }),
      rows: [{ order_id: order, who: staff.id, late: false }],
    });
    expect(shown.rows[0].order_number).toEqual(expect.any(Number));
    const first = await close(
      closeRequest(shown, real.locationId, thb(1900), {
        opening_float: thb(1000),
        cash_removed: thb(1500),
      }),
    );
    expect(first).toMatchObject({
      ok: true,
      repeat: false,
      business_date: today,
    });

    await pay(thb(300));
    expect(await preview()).toMatchObject({
      closed_today: true,
      float_carried: thb(400),
      figures: figures({ cash_in: 300 }),
      rows: [{ late: true }],
    });
    expect(
      await rpc(owner.db, "reopen_cash_close", {
        p_close_id: first.close_id,
        p_reason: "Late cash",
      }),
    ).toMatchObject({ ok: true });

    const again = await preview();
    expect(again).toMatchObject({
      closed_today: false,
      float_carried: null,
      reopened_float: thb(1000),
      figures: figures({ cash_in: 1200, removed_before: 1500 }),
    });
    const second = await close(closeRequest(again, real.locationId, thb(700)));
    expect(second).toMatchObject({ ok: true, repeat: false });

    const closes = await service
      .from("cash_closes")
      .select(
        "id, status, expected_cash, counted_cash, difference, cash_removed, closed_by, reopened_by",
      )
      .eq("tenant_id", real.id)
      .order("at");
    expect(closes.data).toEqual([
      {
        id: first.close_id,
        status: "reopened",
        expected_cash: thb(1900),
        counted_cash: thb(1900),
        difference: 0,
        cash_removed: thb(1500),
        closed_by: staff.id,
        reopened_by: owner.id,
      },
      {
        id: second.close_id,
        status: "closed",
        expected_cash: thb(2200),
        counted_cash: thb(2200),
        difference: 0,
        cash_removed: thb(1500),
        closed_by: staff.id,
        reopened_by: null,
      },
    ]);
    const items = await service
      .from("cash_close_items")
      .select("close_id, amount, live")
      .eq("tenant_id", real.id);
    expect(
      items
        .data!.filter((i) => i.live)
        .map((i) => [i.close_id, i.amount])
        .sort(),
    ).toEqual(
      [
        [second.close_id, thb(300)],
        [second.close_id, thb(900)],
      ].sort(),
    );
    const audit = await service
      .from("audit_events")
      .select("action, actor, entity_id")
      .eq("tenant_id", real.id)
      .eq("entity", "cash_closes")
      .order("id");
    expect(audit.data).toEqual([
      { action: "insert", actor: staff.id, entity_id: first.close_id },
      { action: "update", actor: owner.id, entity_id: first.close_id },
      { action: "insert", actor: staff.id, entity_id: second.close_id },
    ]);
  });
});
