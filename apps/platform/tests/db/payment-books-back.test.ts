/**
 * Payment books, money that goes back and holds (migration 20270101003760;
 * card-payments.md §4 and §7, payments-states.md §3). Amounts in satang.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Hold, Payment, Standing } from "@mango/payments/types";
import { answerOf, call } from "./files";
import { createTenant, deleteTenant, serviceClient, sqlValue, type TestTenant } from "./helpers";
import { addCharge, asStaff, defaultTaxRate, ledger, money, serverPays, taken } from "./ledger";
import {
  at,
  booked,
  dispute,
  givenBack,
  held,
  level,
  linesOf,
  openAccount,
  orders,
  type Page,
  pageOf,
  paid,
  picture,
  pretend,
  redLines,
  refusing,
  rowsOf,
  standing,
  startPage,
  statusOf,
  sumsOf,
  withPaymentsSecret,
} from "./payment-books";

const THAI = { country: "TH", currency: "THB", locale: "th-TH", timezone: "Asia/Bangkok" };
let shop: TestTenant;

withPaymentsSecret();
beforeAll(async () => {
  shop = await createTenant("books-back", THAI);
  openAccount(shop);
});
afterAll(async () => {
  await deleteTenant(shop);
});

const AMOUNT = 105000;
const pageFor = async (total = AMOUNT) => startPage(shop, await booked(shop, total));
const say = (page: Page, payment: Payment, more: object = {}) =>
  level(page, standing(page, { payments: [{ ...payment, ...more }] }));
const rowId = (orderId: string, kind = "payment") =>
  sqlValue(`select id from platform.payments where order_id = '${orderId}' and kind = '${kind}';`);

/** Every order of `answers` (each said twice, asked for in the order given) ends alike. */
async function sameInEveryOrder(
  makePage: () => Promise<Page>,
  answers: (page: Page) => Standing[],
) {
  const count = answers(await makePage()).length;
  const pictures = [];
  for (const order of orders(Array.from({ length: count }, (_, i) => i))) {
    const page = await makePage();
    const said = answers(page);
    const asked: string[] = [];
    for (let i = 0; i < count; i++) asked.push((await pageOf(page.page_id)).asked_at);
    for (const i of order) for (let twice = 0; twice < 2; twice++) await level(page, said[i], asked[i]);
    pictures.push(
      JSON.parse(JSON.stringify(await picture(shop, page.order_id)).replaceAll(page.page_id, "")),
    );
  }
  for (const seen of pictures) expect(seen).toEqual(pictures[0]);
  expect(pictures[0].broken).toEqual([]);
  return pictures[0] as Awaited<ReturnType<typeof picture>>;
}

describe("a refund made at the provider", () => {
  it("nothing until it is done; then 1,050.00 back, at the provider's time", async () => {
    const page = await pageFor();
    const payment = paid(AMOUNT, { method: "promptpay", paidAt: at(-60) });
    const refund = givenBack(AMOUNT, { doneAt: at(-3) });
    for (const state of ["pending", "needs_customer"] as const)
      await say(page, payment, { refunds: [{ ...refund, state, doneAt: null }] });
    expect(sumsOf(page.order_id)).toEqual([["payment", AMOUNT]]);
    for (let i = 0; i < 10; i++) await say(page, payment, { refunds: [refund] });
    expect(rowsOf(page.order_id)).toEqual([
      ["payment", AMOUNT, payment.ref, "promptpay", "provider"],
      ["refund", AMOUNT, refund.ref, "promptpay", "provider"],
    ]);
    const when = sqlValue(
      `select to_json(received_at) #>> '{}' from platform.payments where id = '${rowId(page.order_id, "refund")}';`,
    );
    expect(Date.parse(when)).toBe(Date.parse(refund.doneAt!));
    expect(redLines(page.order_id)).toEqual([]);
    expect(await money(shop, page.order_id)).toMatchObject({ balance: AMOUNT, credit: 0 });
  });

  it("done with no time: the moment we heard it", async () => {
    const page = await pageFor();
    const before = Date.now();
    await say(page, paid(AMOUNT), { refunds: [givenBack(40000, { doneAt: null })] });
    const when = sqlValue(
      `select to_json(received_at) #>> '{}' from platform.payments where id = '${rowId(page.order_id, "refund")}';`,
    );
    expect(Math.abs(Date.parse(when) - before)).toBeLessThan(10_000);
  });

  it("two parts, every order of the answers", async () => {
    const seen = await sameInEveryOrder(pageFor, (page) => {
      const id = page.page_id;
      const payment = paid(AMOUNT, { ref: `p${id}`, paidAt: "2026-12-24T01:00:00Z" });
      const one = givenBack(30000, { ref: `r1${id}`, doneAt: "2026-12-24T02:00:00Z" });
      const two = givenBack(20000, { ref: `r2${id}`, doneAt: "2026-12-24T03:00:00Z" });
      return [[], [one], [one, two]].map((refunds) =>
        standing(page, { payments: [{ ...payment, refunds }] }),
      );
    });
    expect(seen.rows.map(([kind, amount]) => [kind, amount])).toEqual([
      ["payment", AMOUNT],
      ["refund", 30000],
      ["refund", 20000],
    ]);
    expect(seen.money).toMatchObject({ balance: 50000, paid: 55000 });
  }, 60_000);

  it("cash back as well: nothing fits, 1,050.00 is a red line that stays", async () => {
    const page = await pageFor();
    const payment = paid(AMOUNT);
    await say(page, payment);
    taken(
      await asStaff(shop.members.owner.db, "record_refund", shop, {
        order_id: page.order_id,
        payment_id: rowId(page.order_id),
        amount: AMOUNT,
        method: "cash",
      }),
    );
    const refund = givenBack(AMOUNT);
    for (let i = 0; i < 3; i++)
      expect((await say(page, payment, { refunds: [refund] })).ok).toBe(true);
    expect(sumsOf(page.order_id)).toEqual([["payment", AMOUNT], ["refund", AMOUNT]]);
    expect(linesOf(page.order_id)).toEqual([
      { what: "refund_not_written", ref: refund.ref, amount: AMOUNT, settled: false },
    ]);
  });

  it("600.00 back in cash, 1,050.00 at the provider: 450.00 is written, 600.00 a red line; settled, it doesn't come back", async () => {
    const page = await pageFor();
    const payment = paid(AMOUNT);
    await say(page, payment);
    taken(
      await asStaff(shop.members.owner.db, "record_refund", shop, {
        order_id: page.order_id,
        payment_id: rowId(page.order_id),
        amount: 60000,
        method: "cash",
      }),
    );
    const refund = givenBack(AMOUNT);
    await say(page, payment, { refunds: [refund] });
    expect(rowsOf(page.order_id)).toContainEqual(["refund", 45000, refund.ref, "card", "provider"]);
    const line = { what: "refund_not_written", ref: refund.ref, amount: 60000 };
    expect(linesOf(page.order_id)).toEqual([{ ...line, settled: false }]);
    const id = sqlValue(`select id from platform.payment_red_lines where order_id = '${page.order_id}';`);
    answerOf(await call(shop.members.owner.db, "settle_payment_red_line", { p_tenant_id: shop.id, p_id: id }));
    const before = rowsOf(page.order_id);
    await say(page, payment, { refunds: [refund] });
    expect(rowsOf(page.order_id)).toEqual(before);
    expect(linesOf(page.order_id)).toEqual([{ ...line, settled: true }]);
  });

  it("the credit was written off already: a red line, never refused", async () => {
    const page = await startPage(shop, await booked(shop, 0));
    const payment = paid(AMOUNT);
    await say(page, payment);
    const { data, error } = await shop.members.owner.db.rpc("write_off_credit", {
      p_tenant_id: shop.id,
      p_order_id: page.order_id,
      p_note: "Kept",
    } as never);
    expect(error).toBeNull();
    expect(data).toMatchObject({ ok: true });
    const refund = givenBack(AMOUNT);
    expect((await say(page, payment, { refunds: [refund] })).ok).toBe(true);
    expect(linesOf(page.order_id)).toMatchObject([
      { what: "refund_not_written", ref: refund.ref, amount: AMOUNT },
    ]);
  });

  it("paid twice, the second given back: all of it written, nothing open", async () => {
    const page = await pageFor();
    const [one, two] = [paid(AMOUNT, { paidAt: at(-9) }), paid(AMOUNT, { paidAt: at(-2) })];
    await level(
      page,
      standing(page, { payments: [one, { ...two, refunds: [givenBack(AMOUNT)] }] }),
    );
    expect(sumsOf(page.order_id)).toEqual([["payment", AMOUNT], ["payment", AMOUNT], ["refund", AMOUNT]]);
    expect(redLines(page.order_id)).toEqual(["paid_twice"]);
    expect(await money(shop, page.order_id)).toMatchObject({ balance: 0, credit: 0, open: 0 });
  });

  it("paid twice, the FIRST given back: the ledger refuses it today, a red line", async () => {
    const page = await pageFor();
    const [one, two] = [paid(AMOUNT, { paidAt: at(-9) }), paid(AMOUNT, { paidAt: at(-2) })];
    const refund = givenBack(AMOUNT);
    await level(page, standing(page, { payments: [{ ...one, refunds: [refund] }, two] }));
    expect(sumsOf(page.order_id)).toEqual([["payment", AMOUNT], ["payment", AMOUNT]]);
    expect(linesOf(page.order_id)).toMatchObject([
      { what: "paid_twice" },
      { what: "refund_not_written", ref: refund.ref, amount: AMOUNT },
    ]);
  });

  it("what didn't fit is a person's: it isn't written behind their back when room appears later", async () => {
    const page = await pageFor();
    const [one, two] = [paid(AMOUNT, { paidAt: at(-9) }), paid(AMOUNT, { paidAt: at(-2) })];
    const answer = standing(page, { payments: [{ ...one, refunds: [givenBack(AMOUNT)] }, two] });
    await level(page, answer);
    const lines = linesOf(page.order_id);
    // The credit is used up, so the ledger would take the refund now.
    await addCharge(shop, page.order_id, { total: AMOUNT });
    await level(page, answer);
    expect(sumsOf(page.order_id)).toEqual([["payment", AMOUNT], ["payment", AMOUNT]]);
    expect(linesOf(page.order_id)).toEqual(lines);
  });

  it("on an archived order: written, and the order is in sight again", async () => {
    const page = await pageFor();
    const payment = paid(AMOUNT);
    await say(page, payment);
    sqlValue(`update platform.orders set status = 'archived', archived_at = now() where id = '${page.order_id}';`);
    await say(page, payment);
    expect(statusOf(page.order_id)).toBe("archived");
    await say(page, payment, { refunds: [givenBack(AMOUNT)] });
    expect(statusOf(page.order_id)).toBe("booked");
    expect(sumsOf(page.order_id)).toEqual([["payment", AMOUNT], ["refund", AMOUNT]]);
  });

  it("fails after it was written: 1,050.00 is back, by a reversal, and a red line", async () => {
    const page = await pageFor();
    const payment = paid(AMOUNT);
    const refund = givenBack(AMOUNT);
    await say(page, payment, { refunds: [refund] });
    const failed = { ...refund, state: "failed" as const, doneAt: null, why: "bank_refused" as const };
    for (let i = 0; i < 3; i++) await say(page, payment, { refunds: [failed] });
    expect(sumsOf(page.order_id)).toEqual([["payment", AMOUNT], ["refund", AMOUNT], ["reversal", AMOUNT]]);
    expect(await money(shop, page.order_id)).toMatchObject({ balance: 0, paid: AMOUNT });
    expect(linesOf(page.order_id)).toMatchObject([{ what: "refund_failed", ref: refund.ref, amount: AMOUNT }]);
  });

  it("fails after it was written, and the ledger refuses the reversal: a red line, the rest is written", async () => {
    const page = await pageFor();
    const payment = paid(AMOUNT, { paidAt: at(-9) });
    const refund = givenBack(40000);
    await say(page, payment, { refunds: [refund] });
    const failed = { ...refund, state: "failed" as const, doneAt: null };
    const other = givenBack(30000);
    const lines = [
      { what: "refund_failed", ref: refund.ref, amount: 40000, settled: false },
      { what: "return_not_written", ref: refund.ref, amount: 40000, settled: false },
    ];
    await refusing(page.order_id, "reversal", async () => {
      for (let i = 0; i < 2; i++)
        expect((await say(page, payment, { refunds: [failed, other] })).ok).toBe(true);
    });
    expect(linesOf(page.order_id)).toEqual(lines);
    await say(page, payment, { refunds: [failed, other] });
    expect(rowsOf(page.order_id).filter(([kind]) => kind === "reversal")).toEqual([]);
    expect(rowsOf(page.order_id)).toContainEqual(["refund", 30000, other.ref, "card", "provider"]);
    expect(linesOf(page.order_id)).toEqual(lines);
  });

  it("fails without ever having been done: no row, a red line; stopped: neither", async () => {
    const page = await pageFor();
    await say(page, paid(AMOUNT), { refunds: [givenBack(AMOUNT, { state: "failed", doneAt: null })] });
    expect(sumsOf(page.order_id)).toEqual([["payment", AMOUNT]]);
    expect(redLines(page.order_id)).toEqual(["refund_failed"]);
    const other = await pageFor();
    await say(other, paid(AMOUNT), { refunds: [givenBack(AMOUNT, { state: "canceled", doneAt: null })] });
    expect(sumsOf(other.order_id)).toEqual([["payment", AMOUNT]]);
    expect(redLines(other.order_id)).toEqual([]);
  });

  it("done and then failed, heard the other way round: the same money, though not the same rows", async () => {
    const answers = (page: Page) => {
      const payment = paid(AMOUNT);
      const refund = givenBack(AMOUNT);
      return [refund, { ...refund, state: "failed" as const, doneAt: null }].map((r) =>
        standing(page, { payments: [{ ...payment, refunds: [r] }] }),
      );
    };
    const page = await pageFor();
    const [done, failed] = answers(page);
    const early = (await pageOf(page.page_id)).asked_at;
    await level(page, failed);
    expect((await level(page, done, early)).dropped).toBe(true);
    expect(sumsOf(page.order_id)).toEqual([["payment", AMOUNT]]);
    expect(await money(shop, page.order_id)).toMatchObject({ balance: 0, paid: AMOUNT });
    expect(redLines(page.order_id)).toEqual(["refund_failed"]);
  });
});

describe("a chargeback", () => {
  it("1,050.00 goes: written, the order owes it again, a red line with the last day to answer", async () => {
    const page = await pageFor();
    const d = dispute(AMOUNT);
    await say(page, paid(AMOUNT), { disputes: [d] });
    expect(sumsOf(page.order_id)).toEqual([["chargeback", AMOUNT], ["payment", AMOUNT]]);
    expect(await money(shop, page.order_id)).toMatchObject({ balance: AMOUNT });
    expect(linesOf(page.order_id)).toMatchObject([{ what: "chargeback", ref: d.ref, amount: AMOUNT }]);
    const until = sqlValue(
      `select to_json(answer_by) #>> '{}' from platform.payment_red_lines where order_id = '${page.order_id}';`,
    );
    expect(Date.parse(until)).toBe(Date.parse(d.answerBy!));
  });

  it("the line follows the newest answer while it is open, and stays as it was once settled", async () => {
    const page = await pageFor();
    const payment = paid(AMOUNT);
    const d = dispute(AMOUNT);
    const until = () =>
      sqlValue(`select coalesce(answer_by::text, 'none') from platform.payment_red_lines where order_id = '${page.order_id}';`);
    await say(page, payment, { disputes: [d] });
    expect(until()).not.toBe("none");
    await say(page, payment, { disputes: [{ ...d, answerBy: null }] });
    expect(until()).toBe("none");
    const id = sqlValue(`select id from platform.payment_red_lines where order_id = '${page.order_id}';`);
    answerOf(await call(shop.members.manager.db, "settle_payment_red_line", { p_tenant_id: shop.id, p_id: id }));
    await say(page, payment, { disputes: [d] });
    expect(until()).toBe("none");
  });

  it("a warning moves no money", async () => {
    const page = await pageFor();
    await say(page, paid(AMOUNT), { disputes: [dispute(AMOUNT, { state: "warning", withdrawn: null })] });
    expect(sumsOf(page.order_id)).toEqual([["payment", AMOUNT]]);
    expect(redLines(page.order_id)).toEqual(["chargeback"]);
  });

  it.each([
    ["all", AMOUNT],
    ["a part", 40000],
  ])("won, over %s: every order of the answers", async (_, amount) => {
    const seen = await sameInEveryOrder(pageFor, (page) => {
      const id = page.page_id;
      const payment = paid(AMOUNT, { ref: `p${id}`, paidAt: "2026-12-24T01:00:00Z" });
      const open = dispute(amount, {
        ref: `d${id}`,
        withdrawn: { amount, at: "2026-12-24T02:00:00Z" },
        answerBy: null,
      });
      const won = { ...open, state: "won" as const, returned: { amount, at: "2026-12-24T03:00:00Z" } };
      return [[], [open], [won]].map((disputes) => standing(page, { payments: [{ ...payment, disputes }] }));
    });
    expect(seen.rows.map(([kind, sum]) => [kind, sum])).toEqual([
      ["chargeback", amount],
      ["payment", AMOUNT],
      ["reversal", amount],
    ]);
    expect(seen.money).toMatchObject({ balance: 0 });
  }, 60_000);

  it.each([
    ["all", AMOUNT],
    ["a part", 40000],
  ])("lost, over %s: the money stays gone, a second red line", async (_, amount) => {
    const page = await pageFor();
    const d = dispute(amount);
    const payment = paid(AMOUNT);
    await say(page, payment, { disputes: [d] });
    for (let i = 0; i < 2; i++) await say(page, payment, { disputes: [{ ...d, state: "lost", answerBy: null }] });
    expect(sumsOf(page.order_id)).toEqual([["chargeback", amount], ["payment", AMOUNT]]);
    expect(await money(shop, page.order_id)).toMatchObject({ balance: amount });
    expect(redLines(page.order_id)).toEqual(["chargeback", "chargeback_lost"]);
  });

  it("600.00 was given back before: 450.00 fits, 600.00 is a red line; all won back: nothing more", async () => {
    const page = await pageFor();
    const payment = paid(AMOUNT, { refunds: [givenBack(60000)] });
    const d = dispute(AMOUNT);
    await say(page, payment, { disputes: [d] });
    expect(sumsOf(page.order_id)).toEqual([["chargeback", 45000], ["payment", AMOUNT], ["refund", 60000]]);
    expect(linesOf(page.order_id)).toMatchObject([
      { what: "chargeback" },
      { what: "chargeback_not_written", amount: 60000 },
    ]);
    const won = { ...d, state: "won" as const, returned: { amount: AMOUNT, at: at(0) } };
    for (let i = 0; i < 2; i++) await say(page, payment, { disputes: [won] });
    expect(sumsOf(page.order_id)).toContainEqual(["reversal", 45000]);
    expect(redLines(page.order_id)).toEqual(["chargeback", "chargeback_not_written"]);
  });

  it("the ledger refuses the money that goes, or that comes back: a red line, later answers get through", async () => {
    const d = dispute(AMOUNT, { answerBy: null });
    const won = { ...d, state: "won" as const, returned: { amount: AMOUNT, at: at(0) } };
    const page = await pageFor();
    const [payment, payment2] = [paid(AMOUNT), paid(AMOUNT)];
    await refusing(page.order_id, "chargeback", async () => {
      expect((await say(page, payment, { disputes: [d] })).ok).toBe(true);
    });
    expect(linesOf(page.order_id)).toMatchObject([
      { what: "chargeback" },
      { what: "chargeback_not_written", amount: AMOUNT },
    ]);
    const other = await pageFor();
    await refusing(other.order_id, "reversal", async () => {
      for (let i = 0; i < 2; i++) expect((await say(other, payment2, { disputes: [won] })).ok).toBe(true);
    });
    await say(other, payment2, { disputes: [won] });
    expect(sumsOf(other.order_id)).toEqual([["chargeback", AMOUNT], ["payment", AMOUNT]]);
    expect(linesOf(other.order_id)).toMatchObject([
      { what: "chargeback" },
      { what: "return_not_written", ref: d.ref, amount: AMOUNT },
    ]);
  });

  it("a part comes back, and then all of it: undone after all", async () => {
    const page = await pageFor();
    const payment = paid(AMOUNT);
    const d = dispute(AMOUNT, { state: "won", returned: { amount: 50000, at: at(0) } });
    await say(page, payment, { disputes: [d] });
    await say(page, payment, { disputes: [{ ...d, returned: { amount: AMOUNT, at: at(0) } }] });
    expect(sumsOf(page.order_id)).toContainEqual(["reversal", AMOUNT]);
  });

  it("only a part comes back: the ledger can't say that, a red line", async () => {
    const page = await pageFor();
    const d = dispute(AMOUNT, { state: "won", returned: { amount: 50000, at: at(0) } });
    await say(page, paid(AMOUNT), { disputes: [d] });
    expect(sumsOf(page.order_id)).toEqual([["chargeback", AMOUNT], ["payment", AMOUNT]]);
    expect(linesOf(page.order_id)).toMatchObject([
      { what: "chargeback" },
      { what: "return_not_written", amount: 50000 },
    ]);
  });
});

describe("a hold on the card", () => {
  const HELD = 500000;
  const holdPage = async (total = 0) =>
    startPage(shop, await booked(shop, total), { kind: "hold", amount: HELD });
  const sayHold = (page: Page, hold: Hold, payments: Payment[] = []) =>
    level(page, standing(page, { hold, payments }));
  const take = (hold: Hold, amount: number, rest = HELD - amount): [Hold, Payment[]] => [
    {
      ...hold,
      taken: { amount, at: at(-1) },
      letGo: rest > 0 ? { amount: rest, at: at(-1), why: "rest" } : null,
    },
    [paid(amount, { ref: hold.ref, fromHold: true })],
  ];

  it("placed: no money has moved", async () => {
    const page = await holdPage();
    const hold = held(HELD);
    for (let i = 0; i < 2; i++) await sayHold(page, hold);
    expect(rowsOf(page.order_id)).toEqual([["deposit_hold", HELD, hold.ref, "card", "provider"]]);
    expect(await money(shop, page.order_id)).toMatchObject({ holds_open: HELD, balance: 0, paid: 0 });
  });

  it("2,900.00 taken of 5,000.00, the rest let go: every order of the answers", async () => {
    const seen = await sameInEveryOrder(
      () => holdPage(290000),
      (page) => {
        const hold = held(HELD, { ref: `h${page.page_id}`, placedAt: "2026-12-24T01:00:00Z" });
        const [after, payments] = take(hold, 290000);
        return [
          standing(page),
          standing(page, { hold }),
          standing(page, { hold: after, payments }),
        ];
      },
    );
    expect(seen.rows.map(([kind, sum]) => [kind, sum])).toEqual([
      ["deposit_capture", 290000],
      ["deposit_hold", HELD],
      ["deposit_release", 210000],
      ["payment", 290000],
    ]);
    expect(seen.money).toMatchObject({ balance: 0, open: 0, holds_open: 0, paid: 290000 });
    expect(seen.lines).toEqual([]);
  }, 60_000);

  it("taken whole: nothing to let go", async () => {
    const page = await holdPage(HELD);
    await sayHold(page, ...take(held(HELD), HELD));
    expect(sumsOf(page.order_id)).toEqual([["deposit_capture", HELD], ["deposit_hold", HELD], ["payment", HELD]]);
  });

  it.each([
    ["released", "provider"],
    ["ran_out", "system"],
  ] as const)("let go, %s: 5,000.00 released", async (why, source) => {
    const page = await holdPage();
    const hold = held(HELD, { letGo: { amount: HELD, at: at(-1), why } });
    for (let i = 0; i < 2; i++) await sayHold(page, hold);
    expect(sumsOf(page.order_id)).toEqual([["deposit_hold", HELD], ["deposit_release", HELD]]);
    expect(rowsOf(page.order_id)[1][4]).toBe(source);
    expect(await money(shop, page.order_id)).toMatchObject({ holds_open: 0, balance: 0 });
    const { data } = await serviceClient().rpc("order_deposits", {
      p_tenant_id: shop.id,
      p_order_id: page.order_id,
    } as never);
    expect(JSON.stringify(data)).toContain(why === "ran_out" ? "expired" : "released");
  });

  it.each(["deposit_capture", "deposit_release"])(
    "the ledger refuses the %s: none of the rows, 2,900.00 is a red line, and later answers get through",
    async (kind) => {
      const page = await holdPage(290000);
      const hold = held(HELD);
      const [after, [payment]] = take(hold, 290000);
      const back = givenBack(100000);
      await sayHold(page, hold);
      const lines = [
        { what: "hold_not_written", ref: hold.ref, amount: 290000, settled: false },
        { what: "refund_not_written", ref: back.ref, amount: 100000, settled: false },
      ];
      await refusing(page.order_id, kind, async () => {
        for (let i = 0; i < 2; i++)
          expect(await sayHold(page, after, [{ ...payment, refunds: [back] }])).toMatchObject({ ok: true, state: "taken" });
      });
      expect(sumsOf(page.order_id)).toEqual([["deposit_hold", HELD]]);
      expect(linesOf(page.order_id)).toEqual(lines);
      // A person's now: not written behind their back.
      expect((await sayHold(page, after, [{ ...payment, refunds: [back] }])).ok).toBe(true);
      expect(sumsOf(page.order_id)).toEqual([["deposit_hold", HELD]]);
      expect(linesOf(page.order_id)).toEqual(lines);
    },
  );

  it("the ledger refuses to let go: 5,000.00 is a red line", async () => {
    const page = await holdPage();
    const hold = held(HELD);
    await sayHold(page, hold);
    await refusing(page.order_id, "deposit_release", async () => {
      const gone = { ...hold, letGo: { amount: HELD, at: at(-1), why: "released" as const } };
      expect(await sayHold(page, gone)).toMatchObject({ ok: true, state: "let_go" });
    });
    expect(linesOf(page.order_id)).toEqual([
      { what: "hold_not_written", ref: hold.ref, amount: HELD, settled: false },
    ]);
  });

  it("the ledger refuses the hold itself: a red line; money taken from it later is one of its own", async () => {
    const page = await holdPage(290000);
    const hold = held(HELD);
    await refusing(page.order_id, "deposit_hold", async () => {
      for (let i = 0; i < 2; i++) expect(await sayHold(page, hold)).toMatchObject({ ok: true, state: "held" });
    });
    const missing = { what: "hold_missing", ref: hold.ref, amount: HELD, settled: false };
    expect(linesOf(page.order_id)).toEqual([missing]);
    for (let i = 0; i < 2; i++) expect((await sayHold(page, ...take(hold, 290000))).ok).toBe(true);
    expect(rowsOf(page.order_id)).toEqual([]);
    expect(linesOf(page.order_id)).toEqual([
      missing,
      { what: "hold_not_written", ref: hold.ref, amount: 290000, settled: false },
    ]);
  });

  it("somebody noted 2,900.00 from it by hand as well: none of the rows, a red line", async () => {
    const page = await holdPage(290000);
    const hold = held(HELD);
    await sayHold(page, hold);
    taken(
      await ledger(serviceClient(), "record_deposit", shop, {
        order_id: page.order_id,
        kind: "deposit_capture",
        amount: 290000,
        deposit_source_id: rowId(page.order_id, "deposit_hold"),
        source: "system",
        received_at: at(-1),
      }),
    );
    const before = rowsOf(page.order_id);
    for (let i = 0; i < 2; i++) await sayHold(page, ...take(hold, 290000));
    expect(rowsOf(page.order_id)).toEqual(before);
    expect(linesOf(page.order_id)).toMatchObject([{ what: "hold_not_written", ref: hold.ref, amount: 290000 }]);
  });

  it("the money taken is given back, and charged back: by the payment it made", async () => {
    const page = await holdPage(290000);
    const [hold, [payment]] = take(held(HELD), 290000);
    const back = givenBack(100000);
    await sayHold(page, hold, [{ ...payment, refunds: [back], disputes: [dispute(190000)] }]);
    expect(sumsOf(page.order_id)).toEqual([
      ["chargeback", 190000],
      ["deposit_capture", 290000],
      ["deposit_hold", HELD],
      ["deposit_release", 210000],
      ["payment", 290000],
      ["refund", 100000],
    ]);
    expect(redLines(page.order_id)).toEqual(["chargeback"]);
  });

  it("on a canceled order: written, a red line", async () => {
    const page = await holdPage();
    sqlValue(`update platform.orders set status = 'canceled', canceled_at = now() where id = '${page.order_id}';`);
    await sayHold(page, held(HELD));
    expect(sumsOf(page.order_id)).toEqual([["deposit_hold", HELD]]);
    expect(redLines(page.order_id)).toEqual(["order_canceled"]);
  });

  it("money said to come from a hold that wasn't taken: no answer at all", async () => {
    const page = await holdPage();
    await expect(sayHold(page, held(HELD), [paid(1000, { fromHold: true })])).rejects.toThrow("invalid_request");
    expect(rowsOf(page.order_id)).toEqual([]);
  });
});

describe("the touring booking, row by row (card-payments.md §4)", () => {
  it("income 13,400.00, VAT 824.29, open 0.00, deposit held 0.00", async () => {
    const touring = await createTenant("books-touring", THAI);
    try {
      await defaultTaxRate(touring, 700);
      const { world, payments, good, open, ask } = pretend(openAccount(touring));
      const orderId = await booked(touring, 0);
      await addCharge(touring, orderId, { total: 1_050_000, groups: [[700, 1_050_000]] });
      const vat = () =>
        Number(
          sqlValue(`select coalesce(sum((e.value ->> 'vat')::bigint), 0) from platform.payments p,
            jsonb_array_elements(p.rate_groups) e(value) where p.order_id = '${orderId}' and p.kind = 'payment';`),
        );
      const now = () => new Promise((done) => setTimeout(done, 20));

      // Booking: 10% online.
      const page = await startPage(touring, orderId, { amount: 105000 });
      const opened = await open(page);
      world.customer.pays(opened.ref, { method: "card" });
      await now();
      await level(page, await ask(opened.ref));
      expect(vat()).toBe(6869);

      // Pickup: the rest on the bank's terminal, and the hold.
      await serverPays(touring, orderId, 945_000, { received_at: at(-1) });
      expect(vat()).toBe(6869 + 61822);
      const holdPage = await startPage(touring, orderId, { kind: "hold", amount: 500_000 });
      const placed = await open(holdPage);
      world.customer.pays(placed.ref, { method: "card" });
      await now();
      await level(holdPage, await ask(placed.ref));
      expect(await money(touring, orderId)).toMatchObject({ balance: 0, holds_open: 500_000 });

      // Return: a late day and a scratch, taken from the hold, the rest let go.
      await addCharge(touring, orderId, { total: 210_000, groups: [[700, 210_000]] });
      await addCharge(touring, orderId, { total: 80_000 });
      good(await payments.takeFromHold({ key: "take", ref: placed.ref, amount: 290_000 } as never));
      await now();
      for (let i = 0; i < 2; i++) await level(holdPage, await ask(placed.ref));

      expect(sumsOf(orderId)).toEqual([
        ["deposit_capture", 290_000],
        ["deposit_hold", 500_000],
        ["deposit_release", 210_000],
        ["payment", 105_000],
        ["payment", 290_000],
        ["payment", 945_000],
      ]);
      expect(vat()).toBe(82_429);
      expect(await money(touring, orderId)).toMatchObject({
        paid: 1_340_000,
        open: 0,
        balance: 0,
        credit: 0,
        deposit_held: 0,
        holds_open: 0,
      });
      expect(redLines(orderId)).toEqual([]);
    } finally {
      await deleteTenant(touring);
    }
  });
});
