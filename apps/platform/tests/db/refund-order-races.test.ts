/**
 * platform.refund_order() (20270101003750) under true concurrency. MONEY. On
 * gates, never on a clock: another session holds the order's row, both calls
 * are seen waiting for it, then the row is let go.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  holding,
  sqlBackground,
  type TestTenant,
  until,
} from "./helpers";
import { brokenInvariants, deadlocks, makeOrder, money, payments } from "./ledger";
import { BANGKOK, brokenChecks, papers, switchOn } from "./papers";
import {
  charge,
  noted,
  pays,
  type RefundAnswer,
  refundCharges,
  refunded,
  refundOrder,
  request,
  threeChecks,
  totalOf,
} from "./refund-order";

vi.setConfig(GATE_TIMEOUTS);

let shop: TestTenant;
let before: number;
const thb = (baht: number) => Math.round(baht * 100);

beforeAll(async () => {
  shop = await createTenant("refund-race", BANGKOK);
  await switchOn(shop);
  before = deadlocks();
}, 120_000);

afterAll(async () => {
  try {
    expect(brokenInvariants(shop)).toEqual([]);
    expect(brokenChecks(shop)).toEqual([]);
    expect(deadlocks()).toBe(before);
  } finally {
    await deleteTenant(shop);
  }
}, 120_000);

/** The Click: 750.00 at 7%, paid. */
async function click() {
  const id = await makeOrder(shop);
  await charge(shop, id, { total: thb(750), groups: [[700, thb(750)]] });
  await pays(shop, id, thb(750));
  return id;
}

type Who = "owner" | "manager" | "staff";
/** One call as a signed-in member, in a session of its own. */
const call = (who: Who, fn: string, body: unknown) => `
  begin;
  select set_config('request.jwt.claims',
    '{"sub":"${shop.members[who].id}","role":"authenticated"}', true);
  set local role authenticated;
  select platform.${fn}('${shop.id}', '${JSON.stringify(body)}'::jsonb)::text;
  commit;`;

/**
 * The calls, all waiting behind a session that holds `orderId`'s row, seen
 * waiting, then let go. Their answers, in the order given.
 */
async function behindTheRow(
  orderId: string,
  calls: string[],
): Promise<RefundAnswer[]> {
  const gate = await closedGate();
  const marker = `row-${randomUUID().slice(0, 8)}`;
  const holder = sqlBackground(`
    begin;
    select 1 from platform.orders where id = '${orderId}' for no key update;
    ${gate.wait(marker)}
    commit;`);
  await holding(marker, holder);
  const running = calls.map((c) => sqlBackground(c));
  await until(
    `select 'all' where (
       select count(*) from pg_stat_activity a
       where a.wait_event_type = 'Lock' and a.query like '%${orderId}%'
         and a.query like '%platform.%' and a.pid <> pg_backend_pid()
     ) = ${calls.length};`,
  );
  await gate.open();
  expect((await holder).failed).toBe("");
  return Promise.all(
    running.map(async (r) => {
      const { out, failed } = await r;
      expect(failed).toBe("");
      return JSON.parse(
        out.split("\n").find((l) => l.startsWith('{"') && l.includes('"ok"'))!,
      ) as RefundAnswer;
    }),
  );
}

const refundRows = async (orderId: string) =>
  (await payments(orderId)).filter((p) => p.kind === "refund");

describe("two refunds at the same moment", () => {
  it("one window, sent twice: stored once, one of the two answers a repeat; one credit note", async () => {
    const id = await click();
    const noteBefore = noted(shop, id);
    const body = request(id, thb(200), thb(200));
    const answers = await behindTheRow(id, [
      call("manager", "refund_order", body),
      call("manager", "refund_order", body),
    ]);
    expect(answers.map((a) => a.ok)).toEqual([true, true]);
    expect(answers.filter((a) => a.repeat)).toHaveLength(1);
    expect(new Set(answers.map((a) => a.payment_id)).size).toBe(1);
    expect(await refundRows(id)).toHaveLength(1);
    expect(await refundCharges(id)).toHaveLength(1);
    expect((await papers(id)).map((p) => p.kind)).toEqual(["TI", "CN"]);
    threeChecks(shop, id, noteBefore, thb(200), thb(200));
  });

  it("two people give 500 back on 750 at once: one after the other, the second refused; never more than was paid", async () => {
    const id = await click();
    const noteBefore = noted(shop, id);
    const answers = await behindTheRow(id, [
      call("owner", "refund_order", request(id, thb(500), thb(500))),
      call("manager", "refund_order", request(id, thb(500), thb(500))),
    ]);
    expect(answers.filter((a) => a.ok)).toHaveLength(1);
    // The order costs 250 by then, not the 750 the second window shows.
    expect(answers.find((a) => !a.ok)).toEqual({
      ok: false,
      reason: "credit_changed",
      lowers: thb(500),
      credit: 0,
      total: thb(250),
    });
    expect((await refundRows(id)).map((r) => r.amount)).toEqual([thb(500)]);
    const m = await money(shop, id);
    expect([totalOf(id), m.paid, m.open, m.credit]).toEqual([
      thb(250),
      thb(250),
      0,
      0,
    ]);
    threeChecks(shop, id, noteBefore, thb(500), thb(500));
  });

  it("two tablets press the same 200 on 750 at once: 200 is given back, not 400", async () => {
    const id = await click();
    const noteBefore = noted(shop, id);
    const answers = await behindTheRow(id, [
      call("owner", "refund_order", request(id, thb(200), thb(200))),
      call("manager", "refund_order", request(id, thb(200), thb(200))),
    ]);
    expect(answers.filter((a) => a.ok)).toHaveLength(1);
    expect(answers.find((a) => !a.ok)).toEqual({
      ok: false,
      reason: "credit_changed",
      lowers: thb(200),
      credit: 0,
      total: thb(550),
    });
    expect((await refundRows(id)).map((r) => r.amount)).toEqual([thb(200)]);
    expect(await refundCharges(id)).toHaveLength(1);
    threeChecks(shop, id, noteBefore, thb(200), thb(200));
  });

  it("500 paid too much, two tablets press 200 at once: 200 goes out, not 400", async () => {
    const id = await click();
    await pays(shop, id, thb(500));
    const noteBefore = noted(shop, id);
    const answers = await behindTheRow(id, [
      call("owner", "refund_order", request(id, thb(200), 0)),
      call("manager", "refund_order", request(id, thb(200), 0)),
    ]);
    expect(answers.filter((a) => a.ok)).toHaveLength(1);
    expect(answers.find((a) => !a.ok)).toEqual({
      ok: false,
      reason: "credit_changed",
      lowers: 0,
      credit: thb(300),
      total: thb(750),
    });
    expect((await refundRows(id)).map((r) => r.amount)).toEqual([thb(200)]);
    expect(await refundCharges(id)).toEqual([]);
    threeChecks(shop, id, noteBefore, thb(200), 0);
  });

  it("two people, 300 and 400 on 750: the first is stored, the second is told the order costs less now; asked again with that, it is stored too", async () => {
    const id = await click();
    const noteBefore = noted(shop, id);
    const asked = [
      request(id, thb(300), thb(300)),
      request(id, thb(400), thb(400)),
    ];
    const answers = await behindTheRow(id, [
      call("owner", "refund_order", asked[0]),
      call("manager", "refund_order", asked[1]),
    ]);
    const second = answers.findIndex((a) => !a.ok);
    expect(answers.filter((a) => a.ok)).toHaveLength(1);
    expect(answers[second]).toEqual({
      ok: false,
      reason: "credit_changed",
      lowers: asked[second].amount,
      credit: 0,
      total: thb(750) - asked[1 - second].amount,
    });
    // The window shows the new total; the person presses again.
    refunded(
      await refundOrder(shop.members.manager.db, shop, {
        ...asked[second],
        total: answers[second].total,
      }),
    );
    expect(
      (await refundRows(id)).map((r) => r.amount).sort((a, b) => a - b),
    ).toEqual([thb(300), thb(400)]);
    expect(await refundCharges(id)).toHaveLength(2);
    threeChecks(shop, id, noteBefore, thb(700), thb(700));
  });

  it("beside today's refund of the same money: never more than was paid, and no half", async () => {
    const id = await click();
    const [mine, today] = await behindTheRow(id, [
      call("owner", "refund_order", request(id, thb(500), thb(500))),
      call("manager", "record_refund", {
        order_id: id,
        amount: thb(500),
        method: "cash",
        owed_again: thb(500),
        idempotency_key: randomUUID(),
      }),
    ]);
    expect([mine.ok, today.ok].sort()).toEqual([false, true]);
    expect((await refundRows(id)).map((r) => r.amount)).toEqual([thb(500)]);
    expect(await refundCharges(id)).toHaveLength(mine.ok ? 1 : 0);
    expect((await money(shop, id)).paid).toBe(thb(250));
  });

  it("the row is not to be had: it gives up after 6 seconds with 55P03, nothing stored", async () => {
    const id = await click();
    const gate = await closedGate();
    const marker = `long-${randomUUID().slice(0, 8)}`;
    const holder = sqlBackground(`
      begin;
      select 1 from platform.orders where id = '${id}' for no key update;
      ${gate.wait(marker)}
      commit;`);
    await holding(marker, holder);
    const { failed } = await sqlBackground(
      `\\set VERBOSITY verbose\n${call("owner", "refund_order", request(id, thb(200), thb(200)))}`,
    );
    expect(failed).toContain("55P03");
    await gate.open();
    await holder;
    expect(await refundRows(id)).toEqual([]);
    expect(await refundCharges(id)).toEqual([]);
  });
});
