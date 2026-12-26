/**
 * platform.undo_payment(), the day and the cash close (20270101003810).
 * MONEY. "Its own business day at its place" and "before the cash close", on
 * fixed days in one transaction that is rolled back (cash-clock.ts), with the
 * real close_cash(). The first test is one day of a shop worked out by hand.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  type CloseAnswer,
  type FixedDay,
  jan,
  onFixedDay,
  type Role,
  thb,
} from "./cash-clock";
import { deleteTenant, type TestTenant } from "./helpers";
import { salesShop, type Summary } from "./sales";

let shop: TestTenant;

beforeAll(async () => {
  shop = await salesShop("undo-day");
}, 60_000);
afterAll(() => deleteTenant(shop));

const undoOn = async (day: FixedDay, id: string, who: Role = "owner") => {
  const { answer, raised } = await day.call<CloseAnswer>(
    who,
    `platform.undo_payment('${shop.id}', '${JSON.stringify({
      payment_id: id,
      idempotency_key: randomUUID(),
    })}'::jsonb)`,
  );
  if (raised) throw new Error(`${raised.code} ${raised.message}`);
  return answer!;
};
const REFUSED = (reason: string) => ({ ok: false, reason });

/** Sales of the day and deposits of the day, as every report adds them up. */
const salesOn = async (day: FixedDay, date: string) =>
  JSON.parse(
    await day.run(`
      select jsonb_build_object('sales', coalesce(sum(m.sales), 0), 'deposits', coalesce(sum(m.deposits), 0))
      from platform_private.sales_moves('${shop.id}', '-infinity', 'infinity', null) m
      where m.day = '${date}';`),
  ) as { sales: number; deposits: number };

/** The 5th, compared with the whole of January. */
const FIFTH = {
  from: "2038-01-05",
  to: "2038-01-05",
  compare_from: "2038-01-01",
  compare_to: "2038-01-31",
};
/** The report itself, as the owner opens it. */
const report = async (day: FixedDay, filters: object = {}) => {
  const { answer, raised } = await day.call<Summary>(
    "owner",
    `platform.sales_summary('${shop.id}', '${JSON.stringify({
      ...FIFTH,
      ...filters,
    })}'::jsonb)`,
  );
  if (raised) throw new Error(`${raised.code} ${raised.message}`);
  return answer!;
};

describe("one day by hand", () => {
  it("cash 1,200; 5,000 typed for 500 and a deposit of 20,000 typed for 2,000; transfer 800: undone and typed right, the drawer and the sales are what the shop has", async () => {
    await onFixedDay(shop, jan(4, "20:00"), async (day) => {
      // The evening before: 1,000 left in the drawer.
      await day.close(thb(1000), { opening_float: thb(1000) });
      await day.clock(jan(5, "14:00"));
      await day.paid(thb(1200), jan(5, "09:10"));
      await day.paid(thb(800), jan(5, "10:00"), "transfer");
      const wrong = await day.paid(thb(5000), jan(5, "14:02"));
      const wrongDeposit = await day.depositIn(thb(20_000), jan(5, "14:02"));

      // Before: the drawer should hold 1,000 + 1,200 + 5,000 + 20,000.
      expect((await day.preview()).drawer_now).toBe(thb(27_200));
      expect(await salesOn(day, "2038-01-05")).toEqual({
        sales: thb(7000),
        deposits: thb(20_000),
      });

      await day.clock(jan(5, "14:05"));
      expect(await undoOn(day, wrong)).toMatchObject({
        ok: true,
        amount: thb(5000),
      });
      expect(await undoOn(day, wrongDeposit, "manager")).toMatchObject({
        ok: true,
        amount: thb(20_000),
      });
      // As if never typed: 1,000 + 1,200.
      expect((await day.preview()).drawer_now).toBe(thb(2200));
      expect(await salesOn(day, "2038-01-05")).toEqual({
        sales: thb(2000),
        deposits: 0,
      });

      await day.paid(thb(500), jan(5, "14:06"));
      await day.depositIn(thb(2000), jan(5, "14:06"));
      const shown = await day.preview();
      expect(shown.drawer_now).toBe(thb(4700));
      expect(shown.figures).toMatchObject({
        cash_in: thb(6700),
        cash_refunds: thb(5000),
        deposit_cash_in: thb(22_000),
        deposit_cash_out: thb(20_000),
      });
      expect(await salesOn(day, "2038-01-05")).toEqual({
        sales: thb(2500),
        deposits: thb(2000),
      });
      // Staff count 4,700 and the close finds no difference.
      await day.clock(jan(5, "20:00"));
      const { answer } = await day.close(thb(4700));
      expect(answer).toMatchObject({
        ok: true,
        expected_cash: thb(4700),
        difference: 0,
      });
    });
  });
});

describe("Orders that paid, in Sales", () => {
  it("an order whose only payment was undone is not counted, in either period, by any filter; with a good payment beside it, once; the money and the lines stay", async () => {
    await onFixedDay(shop, jan(5, "09:00"), async (day) => {
      const wrong = await day.paid(thb(5000), jan(5, "09:00"));
      expect((await report(day)).totals.orders_paid).toBe(1);
      await undoOn(day, wrong);

      const undone = await report(day);
      expect(undone.totals).toMatchObject({
        orders_paid: 0,
        sales: 0,
        vat: 0,
        rows: 2,
      });
      expect(undone.compare).toMatchObject({
        orders_paid: 0,
        sales: 0,
        rows: 2,
      });
      expect(undone.by_method).toEqual([
        {
          method: "cash",
          received: thb(5000),
          refunded: 0,
          undone: thb(5000),
          net: 0,
        },
      ]);
      expect((await report(day, { method: "cash" })).totals.orders_paid).toBe(
        0,
      );

      // The right one, on the same order.
      const order_id = await day.run(
        `select order_id from platform.payments where id = '${wrong}';`,
      );
      await day.paid(thb(500), jan(5, "09:10"), "cash", { order_id });
      const right = await report(day);
      expect(right.totals).toMatchObject({
        orders_paid: 1,
        sales: thb(500),
        rows: 3,
      });
      expect(right.compare).toMatchObject({ orders_paid: 1, sales: thb(500) });
    });
  });

  it("the other counts: an undone payment and an undone deposit leave no order in Money owed, and the list and its file have every row", async () => {
    await onFixedDay(shop, jan(5, "09:00"), async (day) => {
      const owed = async () => {
        const { answer, raised } = await day.call<{
          ok: boolean;
          counts: object;
        }>("owner", `platform.money_owed('${shop.id}', '{}'::jsonb)`);
        if (raised) throw new Error(`${raised.code} ${raised.message}`);
        return answer!;
      };
      const before = await owed();
      const wrong = await day.paid(thb(5000), jan(5, "09:00"));
      const deposit = await day.depositIn(thb(2000), jan(5, "09:00"));
      expect(await owed()).not.toEqual(before);
      await undoOn(day, wrong);
      await undoOn(day, deposit);
      expect(await owed()).toEqual(before);

      const { answer } = await day.call<{ rows: unknown[] }>(
        "owner",
        `platform.sales_rows('${shop.id}', '${JSON.stringify(FIFTH)}'::jsonb)`,
      );
      expect(answer!.rows).toHaveLength((await report(day)).totals.rows);
    });
  });

  it("a payment that was refunded, not undone, still counts: that order did pay", async () => {
    await onFixedDay(shop, jan(5, "09:00"), async (day) => {
      const paid = await day.paid(thb(5000), jan(5, "09:00"));
      await day.refunded(paid, thb(5000), jan(5, "09:05"));
      expect((await report(day)).totals).toMatchObject({
        orders_paid: 1,
        sales: 0,
      });
    });
  });
});

describe("an undo has a name of its own, and is its typist's", () => {
  type Row = { payment_id: string; line: string; amount: number };
  const rows = async (day: FixedDay, filters: object = {}) => {
    const { answer, raised } = await day.call<{ rows: Row[] }>(
      "owner",
      `platform.sales_rows('${shop.id}', '${JSON.stringify({ ...FIFTH, ...filters })}'::jsonb)`,
    );
    if (raised) throw new Error(`${raised.code} ${raised.message}`);
    return answer!.rows.map((r) => `${r.line} ${r.amount}`).sort();
  };

  it("staff typed 5,000 and a deposit of 2,000, the manager undid both: staff's sales are nothing, the manager has no row at all, and no line says refund", async () => {
    await onFixedDay(shop, jan(5, "09:00"), async (day) => {
      const staff = { recorded_by: shop.members.staff.id };
      const manager = { recorded_by: shop.members.manager.id };
      const wrong = await day.paid(thb(5000), jan(5, "09:00"));
      const deposit = await day.depositIn(thb(2000), jan(5, "09:00"));
      await undoOn(day, wrong, "manager");
      await undoOn(day, deposit, "manager");

      const all = [
        `deposit_taken ${thb(2000)}`,
        `deposit_undone ${-thb(2000)}`,
        `payment ${thb(5000)}`,
        `payment_undone ${-thb(5000)}`,
      ];
      expect(await rows(day)).toEqual(all);
      expect(await rows(day, staff)).toEqual(all);
      expect(await rows(day, manager)).toEqual([]);

      for (const who of [{}, staff]) {
        const read = await report(day, who);
        expect(read.totals).toMatchObject({
          rows: 4,
          sales: 0,
          vat: 0,
          deposits: 0,
          orders_paid: 0,
        });
        expect(read.by_method).toEqual([
          {
            method: "cash",
            received: thb(5000),
            refunded: 0,
            undone: thb(5000),
            net: 0,
          },
        ]);
        expect(read.deposits).toMatchObject({
          taken: thb(2000),
          given_back: 0,
          undone: thb(2000),
          by_method: [
            {
              method: "cash",
              taken: thb(2000),
              given_back: 0,
              undone: thb(2000),
            },
          ],
        });
      }
      expect((await report(day, manager)).totals).toMatchObject({
        rows: 0,
        sales: 0,
        deposits: 0,
      });
    });
  });

  it("a refund stays its own giver's, under its own name, beside an undo", async () => {
    await onFixedDay(shop, jan(5, "09:00"), async (day) => {
      const paid = await day.paid(thb(1000), jan(5, "08:00"));
      await day.refunded(paid, thb(300), jan(5, "08:30"));
      await undoOn(day, await day.paid(thb(5000), jan(5, "09:00")));
      expect((await report(day)).by_method).toEqual([
        {
          method: "cash",
          received: thb(6000),
          refunded: thb(300),
          undone: thb(5000),
          net: thb(700),
        },
      ]);
    });
  });

  it("on the Cash page and in the close: the row says it is an undo, the figures and what is stored stay; another way of paying has its own figure", async () => {
    await onFixedDay(shop, jan(4, "14:00"), async (day) => {
      const paid = await day.paid(thb(1000), jan(4, "08:00"));
      await day.refunded(paid, thb(300), jan(4, "08:30"));
      await undoOn(day, await day.paid(thb(5000), jan(4, "13:00")));
      await undoOn(day, await day.depositIn(thb(2000), jan(4, "13:00")));
      const card = await day.paid(thb(700), jan(4, "13:00"), "transfer");
      await undoOn(day, card);

      const shown = await day.preview();
      expect(shown.figures).toMatchObject({
        cash_in: thb(6000),
        cash_refunds: thb(5300),
        deposit_cash_in: thb(2000),
        deposit_cash_out: thb(2000),
      });
      expect(
        (shown.rows as { bucket: string; amount: number; undone?: boolean }[])
          .filter((r) => r.amount < 0)
          .map((r) => [r.bucket, r.amount, r.undone ?? false])
          .sort(),
      ).toEqual([
        ["cash_refunds", -thb(300), false],
        ["cash_refunds", -thb(5000), true],
        ["deposit_cash_out", -thb(2000), true],
      ]);
      expect(shown.other_takings).toEqual([
        {
          method: "transfer",
          received: thb(700),
          refunded: 0,
          undone: thb(700),
        },
      ]);

      // Sales beside the cash close: before it each row by its name, after
      // it no difference.
      const check = async () => {
        const { answer, raised } = await day.call<{
          sales: { difference: number };
          sentences: { rows: { line: string }[] }[];
        }>(
          "owner",
          `platform.sales_cash_check('${shop.id}', '${day.locationId}', '2038-01-04')`,
        );
        if (raised) throw new Error(`${raised.code} ${raised.message}`);
        return answer!;
      };
      const lines = (await check()).sentences.flatMap((s) =>
        s.rows.map((r) => r.line),
      );
      expect(lines.sort()).toEqual([
        "deposit_taken",
        "deposit_undone",
        "payment",
        "payment",
        "payment_undone",
        "refund",
      ]);
      await day.clock(jan(4, "20:00"));
      const { answer } = await day.close(thb(700), { opening_float: 0 });
      expect(answer).toMatchObject({ ok: true, expected_cash: thb(700) });
      expect(await day.row(String(answer.close_id))).toMatchObject({
        cash_refunds: thb(5300),
        deposit_cash_out: thb(2000),
      });
      expect(await check()).toMatchObject({
        sales: { difference: 0 },
        sentences: [],
      });
      // What the page of a stored close reads to name a line.
      expect(
        await day.run(`
          select string_agg(i.bucket || ' ' || i.amount || ' ' || p.typed_wrong, ', ' order by i.amount)
          from platform.cash_close_items i
          join platform.payments p on p.id = i.payment_id
          where i.close_id = '${String(answer.close_id)}' and i.amount < 0;`),
      ).toBe(
        `cash_refunds ${-thb(5000)} true, deposit_cash_out ${-thb(2000)} true, cash_refunds ${-thb(300)} false`,
      );
    });
  });
});

describe("its own business day, at its place", () => {
  it("up to the last second before midnight, and not one second after it", async () => {
    await onFixedDay(shop, jan(4, "23:59:59"), async (day) => {
      const first = await day.paid(thb(5000), jan(4, "23:50"));
      const second = await day.paid(thb(5000), jan(4, "23:51"));
      const deposit = await day.depositIn(thb(2000), jan(4, "00:00"));
      expect(await undoOn(day, first)).toMatchObject({ ok: true });
      await day.clock(jan(5, "00:00:00"));
      expect(await undoOn(day, second)).toEqual(REFUSED("undo_day_over"));
      expect(await undoOn(day, deposit)).toEqual(REFUSED("undo_day_over"));
    });
  });

  it("the day of the place, not the server's: 03:00 UTC on the 5th is still the 4th in Honolulu", async () => {
    await onFixedDay(shop, "2038-01-05T03:00:00Z", async (day) => {
      const wrong = await day.paid(thb(5000), "2038-01-04T22:00:00Z");
      const bangkok = await day.paid(thb(5000), "2038-01-04T16:00:00Z");
      // In Bangkok the second one was yesterday, 23:00.
      expect(await undoOn(day, bangkok)).toEqual(REFUSED("undo_day_over"));
      await day.zone("Pacific/Honolulu");
      expect(await undoOn(day, wrong)).toMatchObject({ ok: true });
    });
  });

  it("a payment dated the day before is of the day before", async () => {
    await onFixedDay(shop, jan(5, "09:00"), async (day) => {
      const late = await day.paid(thb(5000), jan(4, "18:00"), "cash", {
        created_at: jan(5, "08:59"),
      });
      expect(await undoOn(day, late)).toEqual(REFUSED("undo_day_over"));
    });
  });
});

describe("before the cash close", () => {
  it("cash counted by a close is refused, a deposit too; the close reopened, it can be undone", async () => {
    await onFixedDay(shop, jan(4, "18:00"), async (day) => {
      const wrong = await day.paid(thb(5000), jan(4, "14:00"));
      const deposit = await day.depositIn(thb(2000), jan(4, "14:00"));
      const { answer } = await day.close(thb(7000), { opening_float: 0 });
      expect(await undoOn(day, wrong)).toEqual(REFUSED("undo_cash_closed"));
      expect(await undoOn(day, deposit)).toEqual(REFUSED("undo_cash_closed"));
      await day.reopen(answer.close_id);
      expect(await undoOn(day, wrong)).toMatchObject({ ok: true });
      expect((await day.preview()).drawer_now).toBe(thb(2000));
    });
  });

  it("a transfer or a card is refused after the day's close as well; one typed after that close can be undone", async () => {
    await onFixedDay(shop, jan(4, "18:00"), async (day) => {
      const transfer = await day.paid(thb(5000), jan(4, "14:00"), "transfer");
      const card = await day.paid(thb(5000), jan(4, "14:00"), "terminal");
      await day.close(0, { opening_float: 0 });
      expect(await undoOn(day, transfer)).toEqual(REFUSED("undo_cash_closed"));
      expect(await undoOn(day, card)).toEqual(REFUSED("undo_cash_closed"));
      await day.clock(jan(4, "19:00"));
      const at = jan(4, "18:30");
      const later = await day.paid(thb(5000), at, "transfer", {
        created_at: at,
      });
      const cash = await day.paid(thb(300), at, "cash", { created_at: at });
      expect(await undoOn(day, later)).toMatchObject({ ok: true });
      // Cash typed after the close is counted by no close: the next one
      // finds both rows and nothing.
      expect(await undoOn(day, cash)).toMatchObject({ ok: true });
      expect((await day.preview()).drawer_now).toBe(0);
    });
  });

  it("the close of the day before does not matter", async () => {
    await onFixedDay(shop, jan(4, "18:00"), async (day) => {
      await day.close(0, { opening_float: 0 });
      await day.clock(jan(5, "10:00"));
      const wrong = await day.paid(thb(5000), jan(5, "09:00"));
      expect(await undoOn(day, wrong)).toMatchObject({ ok: true });
    });
  });
});
