/**
 * platform.sales_cash_check(): one day's cash at one location beside that
 * day's cash close, and every baht between the two in a sentence (migration
 * 20270101003010_platform_sales_rows; the plan's section 2.1).
 *
 * Each example runs on fixed days in January 2038 in one transaction that is
 * rolled back (cash-clock.ts), with the real close_cash() and
 * reopen_cash_close(). The plan's December days are the same days here.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type FixedDay, jan, onFixedDay, thb } from "./cash-clock";
import {
  deleteTenant,
  serviceClient,
  type Db,
  type TestTenant,
} from "./helpers";
import { addLocation, salesShop } from "./sales";

let shop: TestTenant;
let other: TestTenant;

beforeAll(async () => {
  [shop, other] = await Promise.all([
    salesShop("cash-check"),
    salesShop("cash-check-b"),
  ]);
}, 60_000);
afterAll(() => Promise.all([deleteTenant(shop), deleteTenant(other)]));

type Sentence = {
  kind: string;
  money: "sales" | "deposits";
  amount: number;
  day: string | null;
  location_id: string;
  location_name: string;
  close_id: string | null;
  rows: {
    payment_id: string;
    order_id: string;
    order_number: number;
    line: string;
    amount: number;
    at: string;
    day: string;
  }[];
};
type Check = {
  ok: boolean;
  reason?: string;
  currency: string;
  day: string;
  location_id: string;
  timezone: string;
  today: string;
  ever_closed: boolean;
  close: {
    id: string;
    business_date: string;
    at: string;
    closed_by: string;
  } | null;
  sales: { page: number; close: number; difference: number };
  deposits: { page: number; close: number; difference: number };
  sentences: Sentence[];
};

const D = (n: number) => `2038-01-${String(n).padStart(2, "0")}`;

async function check(
  day: FixedDay,
  n: number,
  place = day.locationId,
): Promise<Check> {
  const { answer, raised } = await day.call<Check>(
    "owner",
    `platform.sales_cash_check('${day.shop.id}', '${place}', '${D(n)}')`,
  );
  if (raised) throw new Error(`${raised.code} ${raised.message}`);
  const got = answer!;
  expect(got.ok, JSON.stringify(got)).toBe(true);
  // The proof, in the test's own words: no remainder, ever.
  for (const money of ["sales", "deposits"] as const) {
    const of = (kinds: string[]) =>
      got.sentences
        .filter((s) => s.money === money && kinds.includes(s.kind))
        .reduce((sum, s) => sum + s.amount, 0);
    expect(got[money].difference).toBe(got[money].page - got[money].close);
    expect(got[money].difference).toBe(
      of(["before_first_close", "not_counted_yet", "counted_in_other_close"]) -
        of(["also_from_other_day", "also_from_other_place"]),
    );
  }
  for (const s of got.sentences) {
    expect(s.rows.length).toBeGreaterThan(0);
    expect(s.rows.reduce((sum, r) => sum + r.amount, 0)).toBe(s.amount);
  }
  return got;
}
/** A sentence, short: what it is, the baht, the day. */
const said = (c: Check) =>
  c.sentences.map((s) => [s.kind, s.money, s.amount / 100, s.day]);
const cash = (c: Check) => [
  c.sales.page / 100,
  c.sales.close / 100,
  c.sales.difference / 100,
];
const deposits = (c: Check) => [
  c.deposits.page / 100,
  c.deposits.close / 100,
  c.deposits.difference / 100,
];
const FLOAT = { opening_float: 0 };

/** The plan's example: a close on the 20th, none on the 21st, the 22nd at 19:00, then the 23rd. */
async function twoDays(day: FixedDay) {
  await day.clock(jan(20, "20:00"));
  await day.close(0, FLOAT);
  await day.paid(thb(900), jan(21));
  const first = await day.paid(thb(1070), jan(22, "10:00"));
  await day.paid(thb(500), jan(22, "11:00"));
  await day.refunded(first, thb(300), jan(22, "12:00"));
  await day.clock(jan(22, "19:00"));
  const close = await day.close(thb(2170));
  await day.paid(thb(700), jan(22, "20:00"));
  await day.clock(jan(23, "19:00"));
  const next = await day.close(thb(2870));
  return { close: close.answer.close_id, next: next.answer.close_id };
}

describe("the plan's example, 22 and 23 December, with a close on the 20th", () => {
  it("22nd: 1,970.00 on the page, 2,170.00 in the close, -200.00: 700.00 counted on the 23rd, 900.00 of the 21st; 23rd: 0.00, 700.00, -700.00", async () => {
    await onFixedDay(shop, jan(20), async (day) => {
      const { close, next } = await twoDays(day);
      const on22 = await check(day, 22);
      expect(cash(on22)).toEqual([1970, 2170, -200]);
      expect(said(on22)).toEqual([
        ["counted_in_other_close", "sales", 700, D(23)],
        ["also_from_other_day", "sales", 900, D(21)],
      ]);
      expect(on22.close).toMatchObject({ id: close, business_date: D(22) });
      expect(on22.sentences[0]).toMatchObject({
        close_id: next,
        location_id: shop.locationId,
      });
      const on23 = await check(day, 23);
      expect(cash(on23)).toEqual([0, 700, -700]);
      expect(said(on23)).toEqual([
        ["also_from_other_day", "sales", 700, D(22)],
      ]);
      expect(deposits(on22)).toEqual([0, 0, 0]);
      // The day without a close shows its cash, and which close counted it.
      const on21 = await check(day, 21);
      expect(on21.close).toBeNull();
      expect(cash(on21)).toEqual([900, 0, 900]);
      expect(said(on21)).toEqual([
        ["counted_in_other_close", "sales", 900, D(22)],
      ]);
    });
  }, 60_000);

  it("without the close on the 20th, the 900.00 typed on the 21st is from before the first close", async () => {
    await onFixedDay(shop, jan(21), async (day) => {
      await day.paid(thb(900), jan(21));
      await day.paid(thb(1070), jan(22, "10:00"));
      await day.clock(jan(22, "19:00"));
      await day.close(thb(1070), FLOAT);
      const on21 = await check(day, 21);
      expect(said(on21)).toEqual([["before_first_close", "sales", 900, null]]);
      expect(cash(await check(day, 22))).toEqual([1070, 1070, 0]);
      expect((await check(day, 22)).sentences).toEqual([]);
    });
  }, 60_000);
});

describe("one sentence at a time", () => {
  it("not counted yet: 250.00 after today's close, and the next close does count it", async () => {
    await onFixedDay(shop, jan(4), async (day) => {
      await day.paid(thb(100), jan(4, "10:00"));
      await day.clock(jan(4, "19:00"));
      await day.close(thb(100), FLOAT);
      await day.paid(thb(250), jan(4, "20:00"));
      expect(said(await check(day, 4))).toEqual([
        ["not_counted_yet", "sales", 250, null],
      ]);
      await day.clock(jan(5, "19:00"));
      await day.close(thb(350));
      expect(said(await check(day, 4))).toEqual([
        ["counted_in_other_close", "sales", 250, D(5)],
      ]);
    });
  }, 60_000);

  it("before the first close comes first, beside what is not counted yet, and is judged by when the row was entered", async () => {
    await onFixedDay(shop, jan(4), async (day) => {
      // Entered on the 3rd, before the first close on the 4th.
      await day.paid(thb(900), jan(3));
      // Of the 3rd too, and typed on the 5th: the next close counts it.
      await day.paid(thb(40), jan(3, "15:00"), "cash", {
        created_at: jan(5, "09:00"),
      });
      await day.clock(jan(4, "19:00"));
      await day.close(0, FLOAT);
      await day.clock(jan(5, "10:00"));
      expect(said(await check(day, 3))).toEqual([
        ["before_first_close", "sales", 900, null],
        ["not_counted_yet", "sales", 40, null],
      ]);
      await day.clock(jan(5, "19:00"));
      const shown = await day.preview();
      expect(shown.figures.cash_in).toBe(thb(40));
      await day.close(thb(40));
      expect(said(await check(day, 3))).toEqual([
        ["before_first_close", "sales", 900, null],
        ["counted_in_other_close", "sales", 40, D(5)],
      ]);
    });
  }, 60_000);

  it("a location that never closed: entered before today is before the first close, entered today is not counted yet, as the preview says", async () => {
    await onFixedDay(shop, jan(8), async (day) => {
      await day.paid(thb(900), jan(7));
      await day.paid(thb(60), jan(7, "13:00"), "cash", {
        created_at: jan(8, "09:00"),
      });
      await day.paid(thb(500), jan(8, "10:00"));
      expect(said(await check(day, 7))).toEqual([
        ["before_first_close", "sales", 900, null],
        ["not_counted_yet", "sales", 60, null],
      ]);
      expect(said(await check(day, 8))).toEqual([
        ["not_counted_yet", "sales", 500, null],
      ]);
      expect((await day.preview()).figures.cash_in).toBe(thb(560));
    });
  }, 60_000);

  it("an order that gets its first rental elsewhere: the close here counted 800.00 that now belongs there", async () => {
    const patong = addLocation(shop, "Patong", "Asia/Bangkok");
    await onFixedDay(shop, jan(4), async (day) => {
      const order = await day.order();
      await day.paid(thb(800), jan(4, "10:00"), "cash", { order_id: order });
      await day.paid(thb(50), jan(4, "11:00"));
      await day.clock(jan(4, "19:00"));
      const closed = await day.close(thb(850), FLOAT);
      await day.run(`
        set local session_replication_role = replica;
        insert into platform.rentals (tenant_id, order_id, product_id, product_type, location_id,
          quantity, starts_at, ends_at, status, position)
        values ('${shop.id}', '${order}', gen_random_uuid(), 'vehicle', '${patong}', 1,
          '${jan(5)}', '${jan(6)}', 'booked', 0);
        set local session_replication_role = origin;`);
      const here = await check(day, 4);
      expect(cash(here)).toEqual([50, 850, -800]);
      expect(said(here)).toEqual([
        ["also_from_other_place", "sales", 800, null],
      ]);
      expect(here.sentences[0]).toMatchObject({
        location_id: patong,
        location_name: "Patong",
      });
      const there = await check(day, 4, patong);
      expect(cash(there)).toEqual([800, 0, 800]);
      expect(said(there)).toEqual([
        ["counted_in_other_close", "sales", 800, D(4)],
      ]);
      expect(there.sentences[0]).toMatchObject({
        close_id: closed.answer.close_id,
        location_id: shop.locationId,
      });
    });
  }, 60_000);
});

describe("which words are true: ever_closed, today, and a day ahead", () => {
  const when = (c: Check) => [c.ever_closed, c.today];

  it("a location that never closed: 500.00 typed today is not counted yet; with its first close tomorrow no close ever counts it, and both days say so", async () => {
    await onFixedDay(shop, jan(4), async (day) => {
      await day.paid(thb(500), jan(4, "10:00"));
      const today = await check(day, 4);
      expect(when(today)).toEqual([false, D(4)]);
      expect(cash(today)).toEqual([500, 0, 500]);
      expect(said(today)).toEqual([["not_counted_yet", "sales", 500, null]]);
      // The next day, before any close: already too late for it.
      await day.clock(jan(5, "10:00"));
      const late = await check(day, 4);
      expect(when(late)).toEqual([false, D(5)]);
      expect(said(late)).toEqual([["before_first_close", "sales", 500, null]]);
      await day.paid(thb(70), jan(5, "11:00"));
      await day.clock(jan(5, "19:00"));
      expect((await day.preview()).figures.cash_in).toBe(thb(70));
      await day.close(thb(70), FLOAT);
      const after = await check(day, 4);
      expect(when(after)).toEqual([true, D(5)]);
      expect(said(after)).toEqual([["before_first_close", "sales", 500, null]]);
      const on5 = await check(day, 5);
      expect(cash(on5)).toEqual([70, 70, 0]);
      expect(on5.sentences).toEqual([]);
      // Nor does any later close.
      await day.clock(jan(6, "19:00"));
      await day.close(thb(70));
      expect(said(await check(day, 4))).toEqual([
        ["before_first_close", "sales", 500, null],
      ]);
    });
  }, 60_000);

  it("a reopened close is a close: ever_closed stays true", async () => {
    await onFixedDay(shop, jan(4), async (day) => {
      await day.clock(jan(4, "19:00"));
      const one = await day.close(0, FLOAT);
      expect(when(await check(day, 4))).toEqual([true, D(4)]);
      await day.reopen(one.answer.close_id);
      const open = await check(day, 4);
      expect(open.close).toBeNull();
      expect(when(open)).toEqual([true, D(4)]);
    });
  }, 60_000);

  it("a row dated ahead waits for a close on or after its day: not the next one, on the 5th, but the one on the 6th", async () => {
    await onFixedDay(shop, jan(4), async (day) => {
      await day.clock(jan(4, "19:00"));
      await day.close(0, FLOAT);
      await day.paid(thb(350), jan(6, "10:00"), "cash", {
        created_at: jan(4, "20:00"),
      });
      const ahead = await check(day, 6);
      expect(when(ahead)).toEqual([true, D(4)]);
      expect(cash(ahead)).toEqual([350, 0, 350]);
      expect(said(ahead)).toEqual([["not_counted_yet", "sales", 350, null]]);
      await day.clock(jan(5, "19:00"));
      await day.close(0);
      expect(said(await check(day, 6))).toEqual([
        ["not_counted_yet", "sales", 350, null],
      ]);
      await day.clock(jan(6, "19:00"));
      await day.close(thb(350));
      const counted = await check(day, 6);
      expect(cash(counted)).toEqual([350, 350, 0]);
      expect(counted.sentences).toEqual([]);
    });
  }, 60_000);

  it("a row dated ahead at a location that never closed: counted if the first close is made by its day, never if later", async () => {
    for (const first of [5, 7])
      await onFixedDay(shop, jan(4), async (day) => {
        await day.paid(thb(350), jan(6, "10:00"), "cash", {
          created_at: jan(4, "11:00"),
        });
        const ahead = await check(day, 6);
        expect(when(ahead)).toEqual([false, D(4)]);
        expect(said(ahead)).toEqual([["not_counted_yet", "sales", 350, null]]);
        await day.clock(jan(first, "19:00"));
        await day.close(0, FLOAT);
        await day.clock(jan(8, "19:00"));
        await day.close(first === 5 ? thb(350) : 0);
        expect(said(await check(day, 6))).toEqual([
          first === 5
            ? ["counted_in_other_close", "sales", 350, D(8)]
            : ["before_first_close", "sales", 350, null],
        ]);
      });
  }, 60_000);

  it("a day in the future with nothing on it: zeros, no close and no sentence", async () => {
    await onFixedDay(shop, jan(4), async (day) => {
      const ahead = await check(day, 20);
      expect(ahead).toMatchObject({
        day: D(20),
        today: D(4),
        ever_closed: false,
        close: null,
        sentences: [],
      });
      expect(cash(ahead)).toEqual([0, 0, 0]);
      expect(deposits(ahead)).toEqual([0, 0, 0]);
    });
  }, 60_000);

  it("today is the location's own date, not the shop's: 4 January 23:00 in Bangkok is the 5th in Kiritimati", async () => {
    const east = addLocation(shop, "Kiritimati", "Pacific/Kiritimati");
    await onFixedDay(shop, jan(4, "23:00"), async (day) => {
      expect((await check(day, 4)).today).toBe(D(4));
      expect((await check(day, 4, east)).today).toBe(D(5));
    });
  }, 60_000);
});

describe("the close that is there", () => {
  it("a reopened close counts nothing: its cash is not counted yet; closed again the same day, all of it is counted, once", async () => {
    await onFixedDay(shop, jan(4), async (day) => {
      await day.paid(thb(400), jan(4, "10:00"));
      await day.clock(jan(4, "19:00"));
      const one = await day.close(thb(400), FLOAT);
      await day.reopen(one.answer.close_id);
      const open = await check(day, 4);
      expect(open.close).toBeNull();
      expect(cash(open)).toEqual([400, 0, 400]);
      expect(said(open)).toEqual([["not_counted_yet", "sales", 400, null]]);
      await day.paid(thb(30), jan(4, "19:30"));
      await day.clock(jan(4, "20:00"));
      const two = await day.close(thb(430));
      const again = await check(day, 4);
      expect(again.close?.id).toBe(two.answer.close_id);
      expect(cash(again)).toEqual([430, 430, 0]);
      expect(again.sentences).toEqual([]);
    });
  }, 60_000);

  it("the start line is the first close ever made, a reopened one too", async () => {
    await onFixedDay(shop, jan(4), async (day) => {
      await day.paid(thb(400), jan(3));
      await day.clock(jan(4, "19:00"));
      const one = await day.close(0, FLOAT);
      await day.reopen(one.answer.close_id);
      await day.paid(thb(70), jan(4, "20:00"));
      await day.clock(jan(6, "10:00"));
      expect(said(await check(day, 3))).toEqual([
        ["before_first_close", "sales", 400, null],
      ]);
      expect(said(await check(day, 4))).toEqual([
        ["not_counted_yet", "sales", 70, null],
      ]);
    });
  }, 60_000);

  it("the location's zone changed after the close: the 300.00 of 00:30 on the 5th is on the 4th now, and the close of the 5th says so", async () => {
    await onFixedDay(shop, jan(4), async (day) => {
      await day.clock(jan(4, "19:00"));
      await day.close(0, FLOAT);
      await day.paid(thb(300), jan(5, "00:30"));
      await day.clock(jan(5, "19:00"));
      await day.close(thb(300));
      expect(cash(await check(day, 5))).toEqual([300, 300, 0]);
      await day.zone("Asia/Dubai");
      const on5 = await check(day, 5);
      expect(cash(on5)).toEqual([0, 300, -300]);
      expect(said(on5)).toEqual([["also_from_other_day", "sales", 300, D(4)]]);
      expect(said(await check(day, 4))).toEqual([
        ["counted_in_other_close", "sales", 300, D(5)],
      ]);
    });
  }, 60_000);

  it("a day of 25 hours, New York, 1 November 2037: both payments at 01:30 are that day's, and in its close", async () => {
    await onFixedDay(shop, "2037-10-31T20:00:00-04:00", async (day) => {
      await day.zone("America/New_York");
      await day.close(0, FLOAT);
      await day.paid(thb(100), "2037-11-01T01:30:00-04:00");
      await day.paid(thb(100), "2037-11-01T01:30:00-05:00");
      await day.clock("2037-11-01T23:30:00-05:00");
      await day.close(thb(200));
      const { answer } = await day.call<Check>(
        "owner",
        `platform.sales_cash_check('${shop.id}', '${shop.locationId}', '2037-11-01')`,
      );
      expect(answer!.sales).toEqual({
        page: thb(200),
        close: thb(200),
        difference: 0,
      });
      expect(answer!.sentences).toEqual([]);
    });
  }, 60_000);
});

describe("what moves cash, and what does not", () => {
  it("cash deposits stand on lines of their own, with sentences of their own", async () => {
    await onFixedDay(shop, jan(4), async (day) => {
      const kept = await day.depositIn(thb(3000), jan(4, "10:00"));
      await day.paid(thb(1070), jan(4, "11:00"));
      await day.clock(jan(4, "19:00"));
      await day.close(thb(4070), FLOAT);
      await day.depositOut(kept, thb(1800), jan(4, "20:00"));
      const on4 = await check(day, 4);
      expect(cash(on4)).toEqual([1070, 1070, 0]);
      expect(deposits(on4)).toEqual([1200, 3000, -1800]);
      expect(said(on4)).toEqual([["not_counted_yet", "deposits", -1800, null]]);
    });
  }, 60_000);

  it("a kept cash deposit is a sale and moves no cash; a cash refund that came back is a sale again and moves no cash either", async () => {
    await onFixedDay(shop, jan(4), async (day) => {
      const deposit = await day.depositIn(thb(3000), jan(4, "10:00"));
      await day.depositKept(deposit, thb(1200), jan(4, "11:00"));
      const paid = await day.paid(thb(1000), jan(4, "12:00"));
      const back = await day.refunded(paid, thb(300), jan(4, "13:00"));
      const order = (
        await day.run(
          `select order_id from platform.payments where id = '${paid}';`,
        )
      ).trim();
      await day.ledgerRow("reversal", null, thb(300), jan(4, "14:00"), {
        order_id: order,
        reverses_payment_id: back,
        source: "system",
        recorded_by: null,
      });
      await day.paid(thb(77), jan(4, "15:00"), "transfer");
      // Paid out and collected: in the close's drawer, never in the comparison.
      await day.clock(jan(4, "18:00"));
      await day.spent(thb(20));
      await day.collected(thb(100));
      await day.clock(jan(4, "19:00"));
      await day.close(thb(3580), FLOAT);
      const on4 = await check(day, 4);
      expect(cash(on4)).toEqual([700, 700, 0]);
      expect(deposits(on4)).toEqual([3000, 3000, 0]);
      expect(on4.sentences).toEqual([]);
    });
  }, 60_000);

  it("a withholding stored with method cash moves none: no sentence of 0.00, closed or not", async () => {
    await onFixedDay(shop, jan(4), async (day) => {
      await day.paid(thb(970), jan(4, "10:00"));
      await day.ledgerRow("withholding", "cash", thb(30), jan(4, "10:00"), {
        source: "system",
        recorded_by: null,
      });
      expect(said(await check(day, 4))).toEqual([
        ["not_counted_yet", "sales", 970, null],
      ]);
      await day.clock(jan(4, "19:00"));
      await day.close(thb(970), FLOAT);
      const on4 = await check(day, 4);
      expect(cash(on4)).toEqual([970, 970, 0]);
      expect(on4.sentences).toEqual([]);
    });
  }, 60_000);

  it("a close whose stored figure is not its rows' sum: an error, never a remainder", async () => {
    await onFixedDay(shop, jan(4), async (day) => {
      await day.paid(thb(400), jan(4, "10:00"));
      await day.clock(jan(4, "19:00"));
      const { answer } = await day.close(thb(400), FLOAT);
      await day.run(`
        set local session_replication_role = replica;
        update platform.cash_closes set cash_in = cash_in + 1, expected_cash = expected_cash + 1,
          difference = difference - 1, note = 'x' where id = '${answer.close_id}';
        set local session_replication_role = origin;`);
      const { raised } = await day.call(
        "owner",
        `platform.sales_cash_check('${shop.id}', '${shop.locationId}', '${D(4)}')`,
      );
      expect(raised).toEqual({
        code: "P0001",
        message: "cash_check_remainder",
      });
    });
  }, 60_000);
});

describe("who may ask, and what is refused", () => {
  const ask = (db: Db, args: Record<string, unknown> = {}) =>
    db.rpc(
      "sales_cash_check" as never,
      {
        p_tenant_id: shop.id,
        p_location_id: shop.locationId,
        p_day: "2026-01-04",
        ...args,
      } as never,
    ) as unknown as Promise<{
      data: Check | null;
      error: { code: string; message: string } | null;
    }>;

  it.each(["owner", "manager"] as const)("the %s: yes", async (role) => {
    expect((await ask(shop.members[role].db)).data).toMatchObject({
      ok: true,
      sentences: [],
      close: null,
    });
  });
  it.each(["staff", "mechanic", "driver"] as const)(
    "the %s: not_allowed",
    async (role) => {
      expect((await ask(shop.members[role].db)).data).toEqual({
        ok: false,
        reason: "not_allowed",
      });
    },
  );
  it("another shop's owner: not_allowed; another shop's location: not_found; the server: no right to call it", async () => {
    expect((await ask(other.members.owner.db)).data).toEqual({
      ok: false,
      reason: "not_allowed",
    });
    expect(
      (await ask(shop.members.owner.db, { p_location_id: other.locationId }))
        .data,
    ).toEqual({ ok: false, reason: "not_found" });
    expect((await ask(serviceClient())).error).toMatchObject({ code: "42501" });
  });
  it("no location, no day, or a day without end: invalid_request", async () => {
    for (const args of [
      { p_location_id: null },
      { p_day: null },
      { p_day: "infinity" },
    ])
      expect((await ask(shop.members.owner.db, args)).error).toMatchObject({
        code: "22023",
        message: "invalid_request",
      });
  });
});
