/**
 * Cash collected: the owner takes cash from the drawer in the middle of the
 * day (migration *_platform_cash_collected). MONEY: every example of the
 * plan (A to G) and of its check, to the satang.
 *
 *  - It is a record of its own, counted by the next close like every other
 *    cash movement: it lowers expected cash, and is never cash paid out,
 *    takings or spending.
 *  - It is never in cash_removed_before: that holds only cash taken out AT a
 *    closing which was reopened.
 *  - drawer_now (the preview) is what should be in the drawer now. After a
 *    reopen it is less than expected cash by what was taken out at closing.
 *
 * The examples run on fixed days in January 2038 in one transaction that is
 * rolled back (cash-clock.ts): the float is closed at 2,000 on Thursday the
 * 7th, the day itself is Friday the 8th. The races are in
 * cash-close-races.test.ts, the table rules for a close and its items in
 * cash-close.test.ts, the random weeks in cash-close-money.test.ts.
 */
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  CLOCKED,
  closeRequest,
  FixedDay,
  jan,
  onFixedDay,
  swapClock,
  thb,
  type CloseAnswer,
  type Figures,
  type Preview,
} from "./cash-clock";
import {
  createTenant,
  deleteTenant,
  serviceClient,
  sql,
  sqlValue,
  type Db,
  type TestTenant,
} from "./helpers";
import { exactlyOne } from "@mango/db/rows";

let shop: TestTenant;
let other: TestTenant;
const service = serviceClient();

const BANGKOK = {
  country: "TH",
  currency: "THB",
  locale: "th-TH",
  timezone: "Asia/Bangkok",
};

beforeAll(async () => {
  [shop, other] = await Promise.all([
    createTenant("cash-collected", BANGKOK),
    createTenant("cash-collected-b", BANGKOK),
  ]);
}, 180_000);
afterAll(async () => {
  await Promise.all([shop, other].map(deleteTenant));
}, 180_000);

// ------------------------------------------------------------------ examples

/** Thursday 7 January: closed with 2,000 in the drawer. */
async function thursday(day: FixedDay) {
  await day.clock(jan(7, "20:00"));
  const { answer } = await day.close(thb(2000), { opening_float: thb(2000) });
  expect(answer.ok).toBe(true);
}

/** Friday's cash: 9,000 in, 8,000 collected at 13:00, 4,000 in; it is 20:00. */
async function friday(day: FixedDay) {
  await day.paid(thb(9000), jan(8, "10:00"));
  await day.clock(jan(8, "13:00"));
  const collected = await day.collected(thb(8000));
  await day.paid(thb(4000), jan(8, "15:00"));
  await day.clock(jan(8, "20:00"));
  return collected;
}

/** What a close stored, in baht. */
async function money(day: FixedDay, answer: CloseAnswer) {
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
  const row = await day.row(answer.close_id);
  return Object.fromEntries(
    Object.entries(row)
      .filter(([, v]) => typeof v === "number")
      .map(([k, v]) => [k, (v as number) / 100]),
  );
}

/** Example A closed; B is A with 5,000 taken out at closing. */
async function closedFriday(day: FixedDay, takenOut = 0) {
  await thursday(day);
  const collected = await friday(day);
  const closed = await day.close(thb(7000), { cash_removed: thb(takenOut) });
  return { ...closed, collected };
}

/** Example C: B reopened at 21:00, after 300 in late cash. */
async function reopenedFriday(day: FixedDay, late = 300) {
  const first = await closedFriday(day, 5000);
  expect(first.answer.ok).toBe(true);
  if (late) await day.paid(thb(late), jan(8, "20:30"));
  await day.clock(jan(8, "21:00"));
  expect((await day.reopen(first.answer.close_id)).ok).toBe(true);
  return first;
}

const onFriday = (test: (day: FixedDay) => Promise<void>) =>
  onFixedDay(shop, jan(7, "09:00"), test);

describe("the plan's examples", () => {
  it("A: 2,000 + 9,000 - 8,000 + 4,000 = 7,000 expected; 8,000 is its own figure, never cash paid out or a refund, takings stay 13,000, and no expense is written", async () => {
    await onFriday(async (day) => {
      const { shown, answer, collected } = await closedFriday(day);
      expect(shown.figures).toEqual({
        cash_in: thb(13000),
        cash_refunds: 0,
        cash_paid_out: 0,
        cash_collected: thb(8000),
        deposit_cash_in: 0,
        deposit_cash_out: 0,
        removed_before: 0,
      });
      expect(shown.drawer_now).toBe(thb(7000));
      expect(shown.other_takings).toEqual([]);
      expect(shown.rows.find((r) => r.id === collected)).toEqual({
        source: "collection",
        id: collected,
        business_date: "2038-01-08",
        bucket: "cash_collected",
        amount: -thb(8000),
        at: expect.any(String),
        order_id: null,
        order_number: null,
        who: shop.members.staff.id,
        collected_by: shop.members.staff.id,
        late: false,
      });
      expect(await money(day, answer)).toEqual({
        opening_float: 2000,
        float_carried: 2000,
        cash_in: 13000,
        cash_refunds: 0,
        cash_paid_out: 0,
        cash_collected: 8000,
        deposit_cash_in: 0,
        deposit_cash_out: 0,
        expected_cash: 7000,
        counted_cash: 7000,
        difference: 0,
        cash_removed: 0,
        cash_removed_before: 0,
      });
      expect(await day.items(answer.close_id)).toEqual([
        ["2038-01-08", "cash_collected", -thb(8000), false, true],
        ["2038-01-08", "cash_in", thb(4000), false, true],
        ["2038-01-08", "cash_in", thb(9000), false, true],
      ]);
      expect(
        await day.run(
          `select (select count(*) from platform.cash_expenses where tenant_id = '${shop.id}')
             || ' ' || (select count(*) from platform.cash_close_items where collection_id = '${collected}' and payment_id is null and expense_id is null);`,
        ),
      ).toBe("0 1");
    });
  });

  it("B: A, then 5,000 taken out at closing: counted 7,000, next float 2,000; the 5,000 is not a collection and the 8,000 is not cash taken out at closing", async () => {
    await onFriday(async (day) => {
      const { answer } = await closedFriday(day, 5000);
      expect(await money(day, answer)).toMatchObject({
        cash_collected: 8000,
        expected_cash: 7000,
        counted_cash: 7000,
        difference: 0,
        cash_removed: 5000,
        cash_removed_before: 0,
      });
      expect(await day.preview()).toMatchObject({
        float_carried: thb(2000),
        drawer_now: thb(2000),
        figures: { cash_collected: 0, removed_before: 0 },
        rows: [],
      });
    });
  });

  it("C: B reopened after 300 late: expected 7,300, but only 2,300 is in the drawer, and drawer_now says 2,300; already taken out is 5,000, never 13,000; closed again: difference 0, next float 2,300", async () => {
    await onFriday(async (day) => {
      await reopenedFriday(day);
      const { shown, answer } = await day.close(thb(2300));
      expect(shown).toMatchObject({
        float_carried: thb(2000),
        drawer_now: thb(2300),
        figures: {
          cash_in: thb(13300),
          cash_collected: thb(8000),
          removed_before: thb(5000),
        },
      });
      expect(await money(day, answer)).toMatchObject({
        expected_cash: 7300,
        counted_cash: 7300,
        difference: 0,
        cash_removed: 5000,
        cash_removed_before: 5000,
      });
      expect((await day.preview()).float_carried).toBe(thb(2300));
    });
  });

  it("D: C, with 1,000 more collected before closing again: expected 6,300, drawer 1,300, difference 0, next float 1,300", async () => {
    await onFriday(async (day) => {
      await reopenedFriday(day);
      await day.collected(thb(1000));
      const { shown, answer } = await day.close(thb(1300));
      expect(shown.drawer_now).toBe(thb(1300));
      expect(await money(day, answer)).toMatchObject({
        cash_collected: 9000,
        expected_cash: 6300,
        counted_cash: 6300,
        difference: 0,
        cash_removed_before: 5000,
      });
      expect((await day.preview()).float_carried).toBe(thb(1300));
    });
  });

  it.each([
    ["E: collected at 21:00, after Friday's close", 8, "21:00", true],
    ["F: collected at 08:00 the next morning", 9, "08:00", false],
  ])(
    "%s: Saturday expects 7,000 + 3,000 - 5,000 = 5,000; late or not by Friday's close, which is unchanged",
    async (_, date, time, late) => {
      await onFriday(async (day) => {
        const { answer: fri } = await closedFriday(day);
        const before = [
          await day.row(fri.close_id),
          await day.items(fri.close_id),
        ];
        await day.clock(jan(date, time));
        await day.collected(thb(5000));
        expect(await day.preview()).toMatchObject({
          drawer_now: thb(2000),
          rows: [{ amount: -thb(5000), late }],
        });
        await day.paid(thb(3000), jan(9, "10:00"));
        await day.clock(jan(9, "20:00"));
        const { answer } = await day.close(thb(5000));
        expect(await money(day, answer)).toMatchObject({
          cash_collected: 5000,
          expected_cash: 5000,
          difference: 0,
        });
        expect(await day.items(answer.close_id)).toContainEqual([
          `2038-01-0${date}`,
          "cash_collected",
          -thb(5000),
          late,
          true,
        ]);
        expect([
          await day.row(fri.close_id),
          await day.items(fri.close_id),
        ]).toEqual(before);
      });
    },
  );

  it("G: the 8,000 typed twice: -1,000 in the drawer; one voided counts for nothing: 7,000 again", async () => {
    await onFriday(async (day) => {
      await thursday(day);
      await friday(day);
      const twice = await day.collected(thb(8000));
      expect((await day.preview()).drawer_now).toBe(-thb(1000));
      expect((await day.voidCollection(twice)).ok).toBe(true);
      const { shown, answer } = await day.close(thb(7000));
      expect(shown.rows.map((r) => r.id)).not.toContain(twice);
      expect(await money(day, answer)).toMatchObject({
        cash_collected: 8000,
        expected_cash: 7000,
        difference: 0,
      });
    });
  });

  it("to the satang: 1,234.56 collected from 2,000 leaves 765.44", async () => {
    await onFriday(async (day) => {
      await thursday(day);
      await day.clock(jan(8, "13:00"));
      await day.collected(123456);
      expect((await day.preview()).drawer_now).toBe(76544);
      const { answer } = await day.close(76544);
      expect(await day.row(answer.close_id)).toMatchObject({
        cash_collected: 123456,
        expected_cash: 76544,
        difference: 0,
      });
    });
  });
});

describe("the check's other orders of steps", () => {
  it("B, then 1,000 collected, then reopened: expected 6,000 = 1,000 in the drawer + 5,000 already out", async () => {
    await onFriday(async (day) => {
      const { answer: first } = await closedFriday(day, 5000);
      await day.clock(jan(8, "20:30"));
      await day.collected(thb(1000));
      expect((await day.preview()).drawer_now).toBe(thb(1000));
      await day.reopen(first.close_id);
      const { shown, answer } = await day.close(thb(1000));
      expect(shown.drawer_now).toBe(thb(1000));
      expect(await money(day, answer)).toMatchObject({
        cash_collected: 9000,
        expected_cash: 6000,
        counted_cash: 6000,
        difference: 0,
      });
    });
  });

  it("two reopens, 5,000 then 6,000 out in total: 6,000 is carried once, not 11,000, and the 8,000 is counted once by each close", async () => {
    await onFriday(async (day) => {
      await reopenedFriday(day, 0);
      const second = await day.close(thb(2000), { cash_removed: thb(6000) });
      expect(second.answer.ok).toBe(true);
      await day.reopen(second.answer.close_id);
      const { shown, answer } = await day.close(thb(1000));
      expect(shown).toMatchObject({
        drawer_now: thb(1000),
        figures: { cash_collected: thb(8000), removed_before: thb(6000) },
      });
      expect(await money(day, answer)).toMatchObject({
        expected_cash: 7000,
        counted_cash: 7000,
        difference: 0,
        cash_removed: 6000,
      });
    });
  });

  it("B reopened, the 8,000 voided and put back: expected 15,000 = 10,000 + 5,000", async () => {
    await onFriday(async (day) => {
      const { collected } = await reopenedFriday(day, 0);
      expect((await day.voidCollection(collected)).ok).toBe(true);
      const { shown, answer } = await day.close(thb(10000));
      expect(shown.drawer_now).toBe(thb(10000));
      expect(await money(day, answer)).toMatchObject({
        cash_collected: 0,
        expected_cash: 15000,
        counted_cash: 15000,
        difference: 0,
      });
    });
  });

  it("20,000 collected from 11,000 is saved, not refused: expected -9,000, counted 0, a note is needed, next float 0", async () => {
    await onFriday(async (day) => {
      await thursday(day);
      await day.paid(thb(9000), jan(8, "10:00"));
      await day.clock(jan(8, "13:00"));
      await day.collected(thb(20000));
      expect((await day.preview()).drawer_now).toBe(-thb(9000));
      expect((await day.close(0)).answer).toMatchObject({
        ok: false,
        reason: "note_needed",
        expected_cash: -thb(9000),
      });
      const { answer } = await day.close(0, { note: "Typed 20,000" });
      expect(await money(day, answer)).toMatchObject({
        expected_cash: -9000,
        counted_cash: 0,
        difference: 9000,
      });
      expect((await day.preview()).float_carried).toBe(0);
    });
  });

  it("on the first day, before the first close: counted, with the morning's float: 2,000 + 9,000 - 8,000 = 3,000; one from the day before the first close is not", async () => {
    await onFixedDay(shop, jan(7, "15:00"), async (day) => {
      await day.collected(thb(700));
      await day.clock(jan(8, "13:00"));
      await day.paid(thb(9000), jan(8, "10:00"));
      await day.collected(thb(8000));
      const { shown, answer } = await day.close(thb(3000), {
        opening_float: thb(2000),
      });
      expect(shown.figures.cash_collected).toBe(thb(8000));
      expect(await money(day, answer)).toMatchObject({
        expected_cash: 3000,
        difference: 0,
      });
      expect((await day.preview()).figures.cash_collected).toBe(0);
    });
  });

  it("at a second location: counted only there", async () => {
    await onFriday(async (day) => {
      await thursday(day);
      const branch = randomUUID();
      await day.run(
        `insert into platform.locations (id, tenant_id, name, timezone) values ('${branch}', '${shop.id}', 'Branch', 'Asia/Bangkok');`,
      );
      await day.clock(jan(8, "13:00"));
      await day.collected(thb(500), "staff", { location_id: branch });
      const here = await day.preview();
      const there = await day.preview("staff", branch);
      expect([here.figures.cash_collected, here.drawer_now]).toEqual([
        0,
        thb(2000),
      ]);
      expect([there.figures.cash_collected, there.drawer_now]).toEqual([
        thb(500),
        null,
      ]);
    });
  });

  it("recorded too late: Friday is 8,000 short, Saturday 8,000 over, the two cancel and the next float is right; reopened the same evening instead, Friday's difference is 0", async () => {
    /** Friday's cash with the 8,000 taken but not recorded; closed. */
    const forgotten = async (day: FixedDay) => {
      await thursday(day);
      await day.paid(thb(13000), jan(8, "10:00"));
      await day.clock(jan(8, "20:00"));
      const { answer } = await day.close(thb(7000), { note: "Short 8,000" });
      expect(await money(day, answer)).toMatchObject({
        expected_cash: 15000,
        difference: -8000,
      });
      return answer.close_id;
    };
    await onFriday(async (day) => {
      const id = await forgotten(day);
      await day.clock(jan(9, "09:00"));
      expect(await day.reopen(id)).toEqual({ ok: false, reason: "not_today" });
      await day.collected(thb(8000));
      await day.paid(thb(3000), jan(9, "10:00"));
      await day.clock(jan(9, "20:00"));
      const { answer } = await day.close(thb(10000), { note: "Friday's" });
      expect(await money(day, answer)).toMatchObject({
        expected_cash: 2000,
        difference: 8000,
      });
      expect((await day.preview()).float_carried).toBe(thb(10000));
    });
    await onFriday(async (day) => {
      await day.reopen(await forgotten(day));
      await day.collected(thb(8000));
      const { answer } = await day.close(thb(7000));
      expect(await money(day, answer)).toMatchObject({
        expected_cash: 7000,
        difference: 0,
      });
    });
  });

  it("the same 5,000 entered as taken out at closing AND collected after a reopen: 5,000 over; voided, or 'already taken out' lowered to 0 with a note, it is 0", async () => {
    /** B reopened with nothing late, its 5,000 recorded as collected too. */
    const doubled = async (day: FixedDay) => {
      await reopenedFriday(day, 0);
      const twice = await day.collected(thb(5000));
      expect((await day.close(thb(2000))).answer).toMatchObject({
        ok: false,
        reason: "note_needed",
        expected_cash: thb(2000),
        difference: thb(5000),
      });
      return twice;
    };
    await onFriday(async (day) => {
      await day.voidCollection(await doubled(day));
      expect(
        await money(day, (await day.close(thb(2000))).answer),
      ).toMatchObject({ expected_cash: 7000, difference: 0 });
    });
    await onFriday(async (day) => {
      await doubled(day);
      const { answer } = await day.close(thb(2000), {
        cash_removed_before: 0,
        note: "Collected, not taken out at closing",
      });
      expect(await money(day, answer)).toMatchObject({
        expected_cash: 2000,
        counted_cash: 2000,
        difference: 0,
        cash_removed: 0,
      });
      expect((await day.preview()).float_carried).toBe(thb(2000));
    });
  });
});

describe("drawer_now: what should be in the drawer, for the warning", () => {
  it("is empty only when the location has no close at all; with every close reopened it starts from the float typed: 2,000 + 13,000 - 8,000 - 5,000 = 2,000", async () => {
    await onFixedDay(shop, jan(8, "09:00"), async (day) => {
      expect((await day.preview()).drawer_now).toBeNull();
      await friday(day);
      expect((await day.preview()).drawer_now).toBeNull();
      const { answer } = await day.close(thb(7000), {
        opening_float: thb(2000),
        cash_removed: thb(5000),
      });
      expect((await day.preview()).drawer_now).toBe(thb(2000));
      await day.reopen(answer.close_id);
      expect(await day.preview()).toMatchObject({
        float_carried: null,
        reopened_float: thb(2000),
        drawer_now: thb(2000),
      });
    });
  });

  it("counts every figure with its sign: 2,000 + 100 in - 10 refunded - 20 paid out - 30 collected + 400 deposit - 50 given back = 2,390; cash dated ahead is not in it", async () => {
    await onFriday(async (day) => {
      await thursday(day);
      await day.clock(jan(8, "13:00"));
      const paid = await day.paid(thb(100), jan(8, "10:00"));
      await day.refunded(paid, thb(10), jan(8, "11:00"));
      await day.spent(thb(20));
      await day.collected(thb(30));
      const deposit = await day.depositIn(thb(400), jan(8, "11:00"));
      await day.depositOut(deposit, thb(50), jan(8, "12:00"));
      await day.paid(thb(999), jan(9, "00:05"));
      const shown = await day.preview();
      expect(shown.dated_ahead).toHaveLength(1);
      expect(shown.drawer_now).toBe(thb(2390));
    });
  });

  it("is beside the figures, never one of them: sent back in seen it is invalid_request; seen without cash_collected is too", async () => {
    await onFriday(async (day) => {
      await thursday(day);
      await friday(day);
      const shown = await day.preview();
      expect(Object.keys(shown.figures).sort()).toEqual([
        "cash_collected",
        "cash_in",
        "cash_paid_out",
        "cash_refunds",
        "deposit_cash_in",
        "deposit_cash_out",
        "removed_before",
      ]);
      const send = (seen: Record<string, number | undefined>) =>
        day.send(
          "staff",
          closeRequest(
            { ...shown, figures: seen as Figures },
            day.locationId,
            thb(7000),
          ),
        );
      const refused = { code: "22023", message: "invalid_request" };
      expect(
        (await send({ ...shown.figures, drawer_now: thb(7000) })).raised,
      ).toEqual(refused);
      expect(
        (await send({ ...shown.figures, cash_collected: undefined })).raised,
      ).toEqual(refused);
      expect((await send(shown.figures)).answer).toMatchObject({ ok: true });
    });
  });
});

describe("one live close at most", () => {
  it("a collection a live close has counted is not shown again and can't be voided (collection_closed); reopened, it counts again, once, and can be", async () => {
    await onFriday(async (day) => {
      const { answer, collected } = await closedFriday(day);
      expect((await day.preview()).rows).toEqual([]);
      expect(await day.voidCollection(collected)).toEqual({
        ok: false,
        reason: "collection_closed",
      });
      await day.reopen(answer.close_id);
      const shown = await day.preview();
      expect(shown.rows.filter((r) => r.id === collected)).toHaveLength(1);
      const again = await day.close(thb(7000));
      expect(again.answer.ok).toBe(true);
      expect(
        await day.run(
          `select count(*) || ' ' || count(*) filter (where live) from platform.cash_close_items where collection_id = '${collected}';`,
        ),
      ).toBe("2 1");
      await day.reopen(again.answer.close_id);
      expect((await day.voidCollection(collected)).ok).toBe(true);
      expect((await day.preview()).figures.cash_collected).toBe(0);
    });
  });
});

describe("a collection's place in cash_moves()", () => {
  it("entered_at is when it was written or its own time, whichever is later, and p_since is a bound on that; written by hand, as the function dates every one now", async () => {
    await onFriday(async (day) => {
      const by = shop.members.owner.id;
      // Dated 1 January and written on the 8th; dated the 10th, written the 8th.
      const ids = (
        await day.run(
          `with made as (
             insert into platform.cash_collections (tenant_id, location_id, amount, currency,
               collected_by, recorded_by, at, created_at, idempotency_key)
             select '${shop.id}', '${shop.locationId}', 100, 'THB', '${by}', '${by}',
               t.at, '2038-01-08T05:00:00Z', gen_random_uuid()
             from (values ('2038-01-01T05:00:00Z'::timestamptz),
               ('2038-01-10T05:00:00Z')) t(at)
             returning id, at)
           select string_agg(id::text, ' ' order by at) from made;`,
        )
      ).split(" ");
      const since = (bound: string) =>
        day.run(
          `select coalesce(string_agg(to_char(m.entered_at at time zone 'UTC', 'DD'), ' '
             order by m.at), 'none')
           from platform_private.cash_moves('${shop.id}', '${shop.locationId}', false, ${bound}) m
           where m.id in ('${ids.join("', '")}');`,
        );
      expect(await since("null")).toBe("08 10");
      expect(await since("'2038-01-08T05:00:00Z'")).toBe("08 10");
      expect(await since("'2038-01-08T05:00:00.000001Z'")).toBe("10");
      expect(await since("'2038-01-10T05:00:00.000001Z'")).toBe("none");
    });
  });
});

// ------------------------------------------------------- the calls themselves

type Answer = {
  ok: boolean;
  reason?: string;
  repeat?: boolean;
  collection_id: string;
  at?: string;
};

/** record_cash_collection() through the API, on the real clock. */
async function record(
  db: Db,
  more: Record<string, unknown> = {},
  tenant = shop,
) {
  const { data, error } = await db.rpc("record_cash_collection", {
    p_tenant_id: tenant.id,
    p_collection: {
      location_id: tenant.locationId,
      amount: thb(8000),
      idempotency_key: randomUUID(),
      ...more,
    } as never,
  });
  return { answer: data as Answer | null, error };
}
async function recorded(db: Db, more: Record<string, unknown> = {}) {
  const { answer, error } = await record(db, more);
  expect(error).toBeNull();
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
  return answer!;
}
async function voided(
  db: Db,
  id: string,
  reason: string | null = "Typed twice",
  tenant = shop,
) {
  const { data, error } = await db.rpc("void_cash_collection", {
    p_tenant_id: tenant.id,
    p_collection_id: id,
    p_reason: reason as string,
  });
  return { answer: data as Answer | null, error };
}
const rowOf = async (id: string) => {
  const { data, error } = await exactlyOne(
    service.from("cash_collections").select("*").eq("id", id),
  );
  if (error) throw error;
  return data;
};
const count = () =>
  sqlValue(
    `select count(*) from platform.cash_collections where tenant_id = '${shop.id}';`,
  );
const auditOf = async (id: string) =>
  (
    await service
      .from("audit_events")
      .select("action, actor")
      .eq("entity", "cash_collections")
      .eq("entity_id", id)
      .order("id")
  ).data;

describe("record_cash_collection()", () => {
  it("staff record that the owner took it: dated now, in the shop's currency, in the audit; the movement's who is the staff member, and the preview names the owner beside it", async () => {
    const { staff, owner } = shop.members;
    const before = Date.now();
    const made = await recorded(staff.db, {
      collected_by: owner.id,
      note: "To the bank",
    });
    expect(made.repeat).toBe(false);
    const row = await rowOf(made.collection_id);
    expect(row).toMatchObject({
      tenant_id: shop.id,
      location_id: shop.locationId,
      amount: thb(8000),
      currency: "THB",
      collected_by: owner.id,
      recorded_by: staff.id,
      note: "To the bank",
      voided_at: null,
      voided_by: null,
      void_reason: null,
    });
    const at = new Date(row.at).getTime();
    expect(at).toBeGreaterThanOrEqual(before - 5_000);
    expect(at).toBeLessThanOrEqual(Date.now() + 5_000);
    expect(await auditOf(made.collection_id)).toEqual([
      { action: "insert", actor: staff.id },
    ]);
    // On a fixed day: with no close yet the preview starts at today, so a row
    // recorded just before midnight would be gone from it just after.
    await onFriday(async (day) => {
      await thursday(day);
      await day.clock(jan(8, "13:00"));
      const id = await day.collected(thb(8000), "staff", {
        collected_by: owner.id,
      });
      expect(
        (await day.preview()).rows.find((r) => r.id === id),
      ).toMatchObject({ who: staff.id, collected_by: owner.id });
    });
  });

  it("collected_by is empty on every row that is no collection", async () => {
    await onFriday(async (day) => {
      await thursday(day);
      await day.clock(jan(8, "13:00"));
      await day.paid(thb(100), jan(8, "10:00"));
      await day.spent(thb(20));
      expect(
        (await day.preview()).rows.map((r) => [r.source, r.collected_by]),
      ).toEqual([
        ["payment", null],
        ["expense", null],
      ]);
    });
  });

  it("taken by the caller unless said; by any member of the shop, a driver too; someone who is no member is invalid_collector; another shop's location is not_found; nothing is written", async () => {
    const { manager, driver } = shop.members;
    const own = await recorded(manager.db);
    expect(await rowOf(own.collection_id)).toMatchObject({
      collected_by: manager.id,
      recorded_by: manager.id,
      note: null,
    });
    const theirs = await recorded(manager.db, { collected_by: driver.id });
    expect((await rowOf(theirs.collection_id)).collected_by).toBe(driver.id);
    const before = count();
    expect(
      (await record(manager.db, { collected_by: other.members.owner.id }))
        .answer,
    ).toEqual({ ok: false, reason: "invalid_collector" });
    expect(
      (await record(manager.db, { location_id: other.locationId })).answer,
    ).toEqual({ ok: false, reason: "not_found" });
    expect(count()).toBe(before);
  });

  it("owner, manager and staff record one; a mechanic, a driver and another shop's owner are not_allowed; the server has no right to call either function", async () => {
    for (const role of ["owner", "manager", "staff"] as const)
      await recorded(shop.members[role].db);
    for (const db of [
      shop.members.mechanic.db,
      shop.members.driver.db,
      other.members.owner.db,
    ])
      expect((await record(db)).answer).toEqual({
        ok: false,
        reason: "not_allowed",
      });
    expect((await record(service)).error?.code).toBe("42501");
    expect((await voided(service, randomUUID())).error?.code).toBe("42501");
  });

  it("is read by its JSON types before anything else: each wrong shape is invalid_request (22023), nothing written", async () => {
    const { db } = shop.members.owner;
    const before = count();
    for (const more of [
      { amount: 0 },
      { amount: -5 },
      { amount: 1.5 },
      { amount: "abc" },
      { amount: true },
      { amount: null },
      { amount: [1] },
      { location_id: null },
      { location_id: 7 },
      { location_id: "not-a-uuid" },
      { collected_by: true },
      { collected_by: "the owner" },
      { note: "" },
      { note: "   " },
      { note: 5 },
      { note: {} },
      { note: "x".repeat(501) },
      { idempotency_key: 12 },
      { idempotency_key: "nope" },
      { at: "2027-01-01T00:00:00Z" },
      { recorded_by: shop.members.staff.id },
      { currency: "EUR" },
      { category: "other" },
    ]) {
      const { answer, error } = await record(db, more);
      expect(answer, JSON.stringify(more)).toBeNull();
      expect(error, JSON.stringify(more)).toMatchObject({
        code: "22023",
        message: "invalid_request",
      });
    }
    for (const notAnObject of [[], "x", 5, null]) {
      const { error } = await db.rpc("record_cash_collection", {
        p_tenant_id: shop.id,
        p_collection: notAnObject as never,
      });
      // The message too: reading the keys of a list is a 22023 of Postgres's.
      expect(error, JSON.stringify(notAnObject)).toMatchObject({
        code: "22023",
        message: "invalid_request",
      });
    }
    expect(count()).toBe(before);
    // The edges that are fine.
    await recorded(db, { amount: 1, note: "x".repeat(500) });
    await recorded(db, { note: null, collected_by: null });
  });

  it("no key is idempotency_key_required; the same request answers the first row; anything different, or another member, is key_reused; one row", async () => {
    const { staff, owner } = shop.members;
    expect((await record(staff.db, { idempotency_key: null })).answer).toEqual({
      ok: false,
      reason: "idempotency_key_required",
    });
    const request = { idempotency_key: randomUUID(), note: "Bank" };
    const first = await recorded(staff.db, request);
    // The caller, named or not, is one request.
    for (const same of [request, { ...request, collected_by: staff.id }])
      expect(await recorded(staff.db, same)).toEqual({
        ...first,
        repeat: true,
      });
    const reused = { ok: false, reason: "key_reused" };
    for (const different of [
      { amount: thb(80) },
      { note: "Bank run" },
      { note: null },
      { collected_by: owner.id },
      { location_id: other.locationId },
    ])
      expect(
        (await record(staff.db, { ...request, ...different })).answer,
        JSON.stringify(different),
      ).toEqual(reused);
    expect(
      (await record(owner.db, { ...request, collected_by: staff.id })).answer,
    ).toEqual(reused);
    expect(
      sqlValue(
        `select count(*) from platform.cash_collections where idempotency_key = '${request.idempotency_key}';`,
      ),
    ).toBe("1");
  });
});

describe("a request sent again", () => {
  it("after its collection was voided: the same row, still voided, and it counts for nothing: 2,000 in the drawer", async () => {
    await onFriday(async (day) => {
      await thursday(day);
      await day.clock(jan(8, "13:00"));
      const request = JSON.stringify({
        location_id: shop.locationId,
        amount: thb(8000),
        idempotency_key: randomUUID(),
      });
      const send = async () => {
        const { answer, raised } = await day.call<Answer>(
          "staff",
          `platform.record_cash_collection('${shop.id}', '${request}'::jsonb)`,
        );
        expect(raised).toBeNull();
        return answer!;
      };
      const first = await send();
      expect(first).toMatchObject({ ok: true, repeat: false });
      expect((await day.preview()).figures.cash_collected).toBe(thb(8000));
      expect((await day.voidCollection(first.collection_id)).ok).toBe(true);
      await day.clock(jan(8, "13:05"));
      expect(await send()).toEqual({ ...first, repeat: true });
      expect(
        await day.run(
          `select string_agg(id || ' ' || (voided_at is not null), ', ')
           from platform.cash_collections where tenant_id = '${shop.id}'
             and idempotency_key = '${JSON.parse(request).idempotency_key}';`,
        ),
      ).toBe(`${first.collection_id} true`);
      const shown = await day.preview();
      expect(shown).toMatchObject({ drawer_now: thb(2000), rows: [] });
      expect(shown.figures.cash_collected).toBe(0);
    });
  });

  it("a key belongs to its shop: the same key in two shops is two rows, one in each, and each shop's resend answers its own", async () => {
    const key = { idempotency_key: randomUUID() };
    const ids: string[] = [];
    for (const tenant of [shop, other]) {
      const send = () => record(tenant.members.owner.db, key, tenant);
      const { answer, error } = await send();
      expect(error).toBeNull();
      expect(answer).toMatchObject({ ok: true, repeat: false });
      expect((await send()).answer).toEqual({ ...answer, repeat: true });
      ids.push(answer!.collection_id);
    }
    const { data } = await service
      .from("cash_collections")
      .select("id, tenant_id")
      .eq("idempotency_key", key.idempotency_key);
    expect(data).toHaveLength(2);
    expect(data).toEqual(
      expect.arrayContaining([
        { id: ids[0], tenant_id: shop.id },
        { id: ids[1], tenant_id: other.id },
      ]),
    );
  });
});

describe("void_cash_collection()", () => {
  it("only the owner or a manager, once, with a reason; it is audited with who", async () => {
    const { staff, manager, owner, mechanic, driver } = shop.members;
    const { collection_id: id } = await recorded(staff.db);
    for (const db of [staff.db, mechanic.db, driver.db, other.members.owner.db])
      expect((await voided(db, id)).answer).toEqual({
        ok: false,
        reason: "not_allowed",
      });
    for (const reason of [null, "", "   "])
      expect((await voided(manager.db, id, reason)).answer).toEqual({
        ok: false,
        reason: "reason_needed",
      });
    expect((await voided(manager.db, id, "x".repeat(501))).error?.code).toBe(
      "22023",
    );
    expect((await voided(manager.db, null as never)).error).toMatchObject({
      code: "22023",
      message: "invalid_request",
    });
    const missing = { ok: false, reason: "not_found" };
    expect((await voided(manager.db, randomUUID())).answer).toEqual(missing);
    // Not through another shop either.
    expect(
      (await voided(other.members.owner.db, id, "x", other)).answer,
    ).toEqual(missing);
    expect((await rowOf(id)).voided_at).toBeNull();

    expect((await voided(manager.db, id, "Put back")).answer).toMatchObject({
      ok: true,
      collection_id: id,
    });
    const row = await rowOf(id);
    expect(row).toMatchObject({
      voided_by: manager.id,
      void_reason: "Put back",
      amount: thb(8000),
    });
    expect(row.voided_at).not.toBeNull();
    expect((await voided(owner.db, id)).answer).toEqual({
      ok: false,
      reason: "already_voided",
    });
    expect((await rowOf(id)).voided_by).toBe(manager.id);
    expect(await auditOf(id)).toEqual([
      { action: "insert", actor: staff.id },
      { action: "update", actor: manager.id },
    ]);
  });
});

describe("the table by itself", () => {
  it("is append-only but for the void, once and whole: no other change, no delete, no truncate; for the database's owner too", async () => {
    const { collection_id: id } = await recorded(shop.members.owner.db);
    const by = shop.members.owner.id;
    const run = (statement: string) => sql(statement).failed;
    const set = (columns: string) =>
      run(
        `update platform.cash_collections set ${columns} where id = '${id}';`,
      );
    const whole = `voided_at = now(), voided_by = '${by}', void_reason = 'x'`;
    for (const columns of [
      "amount = 1",
      // Not even an update that changes nothing.
      "amount = amount",
      `collected_by = '${shop.members.staff.id}'`,
      "note = 'Hijacked'",
      "at = now()",
      `${whole}, amount = 1`,
    ])
      expect(set(columns), columns).toContain("append_only");
    expect(
      run(`delete from platform.cash_collections where id = '${id}';`),
    ).toContain("append_only");
    // By its own trigger: the cascade reaches the items', which refuses too.
    expect(run("truncate platform.cash_collections cascade;")).toContain(
      "platform.cash_collections is append-only",
    );
    expect(set("voided_at = now()")).toContain(
      "cash_collections_void_together",
    );
    expect(set(whole)).toBe("");
    for (const columns of [
      "void_reason = 'Again'",
      "voided_at = null, voided_by = null, void_reason = null",
    ])
      expect(set(columns), columns).toContain("append_only");
  });

  it("no API role writes it: members and the server are refused an insert, an update and a delete (42501)", async () => {
    const { collection_id: id } = await recorded(shop.members.owner.db);
    for (const db of [shop.members.owner.db, service]) {
      const table = () => db.from("cash_collections");
      const refused = [
        await table().insert({ tenant_id: shop.id } as never),
        await table().update({ amount: 1 }).eq("id", id),
        await table().delete().eq("id", id),
      ];
      expect(refused.map((r) => r.error?.code)).toEqual(Array(3).fill("42501"));
    }
    expect((await rowOf(id)).amount).toBe(thb(8000));
  });

  it("holds its own rules: an amount above 0, a note and a void reason of 1 to 500 letters, the shop's own location and currency", () => {
    const insert = (values: Record<string, string>) => {
      const row: Record<string, string> = {
        tenant_id: `'${shop.id}'`,
        location_id: `'${shop.locationId}'`,
        amount: "1",
        currency: "'THB'",
        collected_by: `'${shop.members.owner.id}'`,
        recorded_by: `'${shop.members.owner.id}'`,
        at: "now()",
        idempotency_key: "gen_random_uuid()",
        ...values,
      };
      return sql(
        `begin; insert into platform.cash_collections (${Object.keys(row).join(", ")}) values (${Object.values(row).join(", ")}); rollback;`,
      ).failed;
    };
    expect(insert({})).toBe("");
    for (const [values, constraint] of [
      [{ amount: "0" }, "cash_collections_amount_check"],
      [{ note: "''" }, "cash_collections_note_check"],
      [{ note: "repeat('x', 501)" }, "cash_collections_note_check"],
      [
        {
          voided_at: "now()",
          voided_by: `'${shop.members.owner.id}'`,
          void_reason: "''",
        },
        "cash_collections_void_reason_check",
      ],
      [
        { location_id: `'${other.locationId}'` },
        "cash_collections_location_fkey",
      ],
      [{ currency: "'EUR'" }, "cash_collections_currency_fkey"],
    ] as [Record<string, string>, string][])
      expect(insert(values), constraint).toContain(constraint);
  });
});

// ------------------------------------------- closes from before the migration

/**
 * The migration itself, over closes made before it. One transaction, rolled
 * back: the cash tables are put back to their shape before it and the four
 * functions to the bodies their last migrations left; those make a reopened
 * close and a live one; then the whole migration file runs over them.
 */
describe("a close saved before the migration", () => {
  const FOLDER = join(__dirname, "../../../../supabase/migrations");
  const files = readdirSync(FOLDER).sort();
  const ours = files.findIndex((f) =>
    f.endsWith("_platform_cash_collected.sql"),
  );
  const text = (file: string) =>
    readFileSync(join(FOLDER, file), "utf8").replaceAll("\r\n", "\n");
  /** The last text of a function before the migration, as "or replace". */
  function earlier(name: string): string {
    const found = files
      .slice(0, ours)
      .map((f) =>
        new RegExp(
          `^create (?:or replace )?function ${name.replace(".", "\\.")}\\([\\s\\S]*?\\$function\\$;`,
          "m",
        ).exec(text(f)),
      )
      .filter((m) => m !== null)
      .at(-1);
    if (!found) throw new Error(`No earlier ${name}`);
    return found[0].replace(/^create (or replace )?/, "create or replace ");
  }
  const RECREATED = [
    "platform_private.cash_moves",
    "platform.cash_close_preview",
    "platform.close_cash",
    "platform.currency_locked",
  ];

  it("reads the same after it, with 0 collected; the live one can be reopened and closed again, with a collection", async () => {
    expect(ours).toBeGreaterThan(0);
    await onFriday(async (day) => {
      await day.run(`
        -- What a drop takes with it is a notice, which psql prints as an error.
        set local client_min_messages = warning;
        drop table platform.cash_collections cascade;
        drop function platform_private.cash_collections_guard();
        drop function platform.record_cash_collection(uuid, jsonb);
        drop function platform.void_cash_collection(uuid, uuid, text);
        alter table platform.cash_close_items
          drop constraint cash_close_items_one_source,
          drop constraint cash_close_items_bucket_check,
          drop constraint cash_close_items_bucket_source,
          drop column collection_id,
          add constraint cash_close_items_one_source check (
            (payment_id is null) <> (expense_id is null)),
          add constraint cash_close_items_bucket_check check (
            bucket in ('cash_in', 'cash_refunds', 'cash_paid_out', 'deposit_cash_in',
              'deposit_cash_out')),
          add constraint cash_close_items_bucket_source check (
            case
              when bucket in ('cash_in', 'deposit_cash_in') then payment_id is not null and amount > 0
              when bucket in ('cash_refunds', 'deposit_cash_out')
                then payment_id is not null and amount < 0
              else expense_id is not null and amount < 0
            end);
        alter table platform.cash_closes
          drop constraint cash_closes_expected_check,
          drop column cash_collected,
          add constraint cash_closes_expected_check check (
            expected_cash = opening_float + cash_in - cash_refunds - cash_paid_out
              + deposit_cash_in - deposit_cash_out);`);
      const old = RECREATED.map(earlier);
      const clocked = (sqlText: string) =>
        sqlText.includes("clock_timestamp()") ? swapClock(sqlText) : sqlText;
      await day.run(old.map(clocked).join("\n"));

      // Thursday, reopened once; Friday with 250 paid out, live.
      await thursday(day);
      const reopened = await day.run(
        `select id from platform.cash_closes where tenant_id = '${shop.id}';`,
      );
      await day.reopen(reopened);
      await day.clock(jan(7, "20:10"));
      expect((await day.close(thb(2000))).answer.ok).toBe(true);
      await day.paid(thb(1000), jan(8, "10:00"));
      await day.clock(jan(8, "11:00"));
      await day.spent(thb(250));
      await day.clock(jan(8, "20:00"));
      const live = await day.close(thb(2750), { cash_removed: thb(500) });
      expect(live.answer.ok).toBe(true);
      expect(live.shown.figures).not.toHaveProperty("cash_collected");
      const saved = async () =>
        JSON.parse(
          await day.run(
            `select jsonb_build_object(
               'closes', (select jsonb_agg(to_jsonb(c) order by c.at, c.id) from platform.cash_closes c where c.tenant_id = '${shop.id}'),
               'items', (select jsonb_agg(to_jsonb(i) order by i.id) from platform.cash_close_items i where i.tenant_id = '${shop.id}'));`,
          ),
        ) as Record<"closes" | "items", Record<string, unknown>[]>;
      const before = await saved();
      expect(before.closes.map((c) => c.status)).toEqual([
        "reopened",
        "closed",
        "closed",
      ]);
      expect(before.items).toHaveLength(2);
      const lastClose = (await day.preview()).last_close;

      // The functions as their migrations left them, then the migration.
      await day.run(old.join("\n"));
      await day.run(text(files[ours]));
      expect(await saved()).toEqual({
        closes: before.closes.map((c) => ({ ...c, cash_collected: 0 })),
        items: before.items.map((i) => ({ ...i, collection_id: null })),
      });
      const now = JSON.parse(
        await day.run(
          `select json_agg(pg_get_functiondef(n::regprocedure)) from unnest(array[${CLOCKED.map((n) => `'${n}'`).join(", ")}]) n;`,
        ),
      ) as string[];
      await day.run(
        now
          .map((t) => (t.includes("clock_timestamp()") ? swapClock(t) : t))
          .map((t) => `${t};`)
          .join("\n"),
      );
      expect(await day.preview()).toMatchObject({
        last_close: lastClose,
        float_carried: thb(2250),
        drawer_now: thb(2250),
      });
      await day.clock(jan(8, "21:00"));
      expect((await day.reopen(live.answer.close_id)).ok).toBe(true);
      await day.collected(thb(1000));
      const { answer } = await day.close(thb(1250));
      expect(await money(day, answer)).toMatchObject({
        cash_paid_out: 250,
        cash_collected: 1000,
        expected_cash: 1750,
        counted_cash: 1750,
        difference: 0,
        cash_removed_before: 500,
      });
    });
  });
});
