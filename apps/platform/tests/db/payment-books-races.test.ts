/**
 * Payment books: two at the same moment (migration 20270101003800; root
 * CLAUDE.md, Lock order). Never on a clock: one session does its work and
 * waits at a gate, locks and all; the other is seen waiting for a lock; the
 * gate opens. Each pair both ways round, and no deadlock.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mergeRequest, mergeSql } from "./customer-merge";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  holding,
  seenWaitingForLock,
  sqlBackground,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { brokenInvariants, deadlocks, money } from "./ledger";
import { customer } from "./order-status";
import {
  at,
  booked,
  givenBack,
  holdEnded,
  level,
  levelSql,
  linesOf,
  onlineHold,
  openAccount,
  paid,
  redLines,
  rowsOf,
  standing,
  startPage,
  statusOf,
  sumsOf,
  withPaymentsSecret,
} from "./payment-books";

vi.setConfig(GATE_TIMEOUTS);

const AMOUNT = 105000;
let shop: TestTenant;
let deadlocksBefore: number;

withPaymentsSecret();
beforeAll(async () => {
  shop = await createTenant("books-races", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  openAccount(shop);
});
beforeEach(() => {
  deadlocksBefore = deadlocks();
});
afterAll(async () => {
  expect(brokenInvariants(shop)).toEqual([]);
  await deleteTenant(shop);
});

const asMember = (id: string, statement: string) =>
  `select set_config('request.jwt.claims', '${JSON.stringify({ sub: id, role: "authenticated" })}', true); ${statement}`;
const asServer = (statement: string) =>
  `select set_config('request.jwt.claims', '{"role":"service_role"}', true); ${statement}`;

let count = 0;
/** `first` does its work and keeps its locks; `second` is seen waiting; then both end. */
async function oneThenTheOther(first: string, second: string) {
  const gate = await closedGate();
  const marker = `books race ${process.pid} ${++count}`;
  const a = sqlBackground(`begin; ${first} ${gate.wait(marker)} commit;`);
  await holding(marker, a);
  const waiter = `waiter ${process.pid} ${count}`;
  // The note stands in the statement itself: that is what is looked for.
  const last = second.trimEnd().slice(0, -1).lastIndexOf(";") + 1;
  const b = sqlBackground(
    `begin; ${second.slice(0, last)} ${second.slice(last).trim().replace("select ", `select /* ${waiter} */ `)} commit;`,
  );
  await seenWaitingForLock(waiter);
  await gate.open();
  const done = await Promise.all([a, b]);
  for (const { failed } of done) expect(failed).toBe("");
  expect(deadlocks()).toBe(deadlocksBefore);
  return done.map(({ out }) => out);
}

const bothWays = (
  title: string,
  run: (order: (routine: string, other: string) => [string, string], routineFirst: boolean) => Promise<void>,
) => {
  it(`${title}: the routine first`, () => run((r, o) => [r, o], true));
  it(`${title}: the routine second`, () => run((r, o) => [o, r], false));
};

describe("two routines on one order", () => {
  it("the same answer: one row", async () => {
    const page = await startPage(shop, await booked(shop));
    const said = levelSql(page, standing(page, { payments: [paid(AMOUNT)] }));
    const [, second] = await oneThenTheOther(said, said);
    expect(second).toContain(`"ok": true`);
    expect(sumsOf(page.order_id)).toEqual([["payment", AMOUNT]]);
  });

  it("the same answer about a held order: confirmed once, paid once", async () => {
    const { orderId } = await onlineHold(shop);
    const page = await startPage(shop, orderId);
    const said = levelSql(page, standing(page, { payments: [paid(AMOUNT)] }));
    await oneThenTheOther(said, said);
    expect(statusOf(orderId)).toBe("booked");
    expect(sumsOf(orderId)).toEqual([["payment", AMOUNT]]);
  });

  it("two pages of one held order, both paid", async () => {
    const { orderId } = await onlineHold(shop);
    const [one, two] = [await startPage(shop, orderId), await startPage(shop, orderId)];
    const [first, second] = [paid(AMOUNT, { paidAt: at(-9) }), paid(AMOUNT, { paidAt: at(-2) })];
    await oneThenTheOther(
      levelSql(one, standing(one, { payments: [first] })),
      levelSql(two, standing(two, { payments: [second] })),
    );
    expect(statusOf(orderId)).toBe("booked");
    expect(sumsOf(orderId)).toEqual([["payment", AMOUNT], ["payment", AMOUNT]]);
    expect(linesOf(orderId)).toEqual([
      { what: "paid_twice", ref: second.ref, amount: AMOUNT, settled: false },
    ]);
  });

  it("the same refund twice", async () => {
    const page = await startPage(shop, await booked(shop));
    const said = levelSql(page, standing(page, { payments: [paid(AMOUNT, { refunds: [givenBack(AMOUNT)] })] }));
    await oneThenTheOther(said, said);
    expect(sumsOf(page.order_id)).toEqual([["payment", AMOUNT], ["refund", AMOUNT]]);
  });

  it("a newer answer lands while an older one confirms: neither confirmed nor paid by the older", async () => {
    const { orderId } = await onlineHold(shop);
    const page = await startPage(shop, orderId);
    const [, second] = await oneThenTheOther(
      // Only the page's row, as the newest answer would leave it.
      `update platform_private.payment_pages set asked_at = clock_timestamp() + interval '1 minute',
         state = 'processing', provider_ref = 'x' where id = '${page.page_id}';`,
      levelSql(page, standing(page, { ref: "x", payments: [paid(AMOUNT)] })),
    );
    expect(second).toContain(`"try_again"`);
    expect(statusOf(orderId)).toBe("new");
    expect(rowsOf(orderId)).toEqual([]);
  });
});

describe("the routine beside others", () => {
  bothWays("a staff payment", async (order) => {
    const page = await startPage(shop, await booked(shop));
    await oneThenTheOther(
      ...order(
        levelSql(page, standing(page, { payments: [paid(AMOUNT)] })),
        asMember(
          shop.members.staff.id,
          `select platform.record_payment('${shop.id}', jsonb_build_object('order_id', '${page.order_id}',
           'amount', 945000, 'method', 'cash', 'idempotency_key', gen_random_uuid()));`,
        ),
      ),
    );
    expect(sumsOf(page.order_id)).toHaveLength(2);
    expect(await money(shop, page.order_id)).toMatchObject({ balance: 0, open: 0, credit: 0 });
  });

  bothWays("a cancel", async (order, routineFirst) => {
    const { orderId } = await onlineHold(shop);
    const page = await startPage(shop, orderId);
    await oneThenTheOther(
      ...order(
        levelSql(page, standing(page, { payments: [paid(AMOUNT)] })),
        asServer(`select platform.cancel_order('${shop.id}', '${orderId}', 'shop', null);`),
      ),
    );
    expect(statusOf(orderId)).toBe("canceled");
    expect(sumsOf(orderId)).toEqual([["payment", AMOUNT]]);
    expect(await money(shop, orderId)).toMatchObject({ credit: AMOUNT, open: 0 });
    expect(redLines(orderId)).toEqual(routineFirst ? [] : ["order_canceled"]);
  });

  bothWays("a merge of the customer", async (order) => {
    const [kept, merged] = [await customer(shop), await customer(shop)];
    const orderId = await booked(shop);
    sqlValue(`update platform.orders set customer_id = '${merged}' where id = '${orderId}';`);
    const page = await startPage(shop, orderId);
    const out = await oneThenTheOther(
      ...order(
        levelSql(page, standing(page, { payments: [paid(AMOUNT)] })),
        asMember(shop.members.owner.id, `select ${mergeSql(shop, await mergeRequest(kept, merged))};`),
      ),
    );
    for (const answer of out) expect(answer).toContain(`"ok": true`);
    expect(sumsOf(orderId)).toEqual([["payment", AMOUNT]]);
    expect(sqlValue(`select customer_id from platform.orders where id = '${orderId}';`)).toBe(kept);
  });

  bothWays("the hold sweep, on a hold that ended", async (order) => {
    const { orderId } = await onlineHold(shop);
    const page = await startPage(shop, orderId);
    holdEnded(orderId, 5);
    await oneThenTheOther(
      ...order(
        levelSql(page, standing(page, { payments: [paid(AMOUNT, { paidAt: at(-2) })] })),
        `select platform_private.expire_holds('${shop.id}',
           array(select product_id from platform.reservations where booking_id = '${orderId}'),
           array['${shop.locationId}'::uuid], now());`,
      ),
    );
    expect(statusOf(orderId)).toBe("canceled");
    expect(sumsOf(orderId)).toEqual([["payment", AMOUNT]]);
    expect(redLines(orderId)).toEqual(["paid_too_late"]);
  });

  it("the job that closes ended holds passes an order the routine has", async () => {
    const { orderId } = await onlineHold(shop);
    const page = await startPage(shop, orderId);
    holdEnded(orderId, 5);
    sqlValue(`select platform_private.release_expired_holds(now(), '${shop.id}');`);
    const gate = await closedGate();
    const marker = `books close ${orderId}`;
    const routine = sqlBackground(
      `begin; ${levelSql(page, standing(page, { payments: [paid(AMOUNT, { paidAt: at(-2) })] }))} ${gate.wait(marker)} commit;`,
    );
    await holding(marker, routine);
    sqlValue(`select platform_private.close_expired_holds_on_orders(500, '${shop.id}');`);
    await gate.open();
    expect((await routine).failed).toBe("");
    sqlValue(`select platform_private.close_expired_holds_on_orders(500, '${shop.id}');`);
    expect(statusOf(orderId)).toBe("canceled");
    expect(sumsOf(orderId)).toEqual([["payment", AMOUNT]]);
    expect(deadlocks()).toBe(deadlocksBefore);
  });

  it("everybody at once: eight routines and four staff payments", async () => {
    const page = await startPage(shop, await booked(shop));
    const [one, two] = [paid(AMOUNT, { paidAt: at(-9) }), paid(AMOUNT, { paidAt: at(-2) })];
    const gate = await closedGate();
    const calls = [
      ...Array.from({ length: 8 }, (_, i) =>
        levelSql(page, standing(page, { payments: i % 2 ? [one] : [one, two] })),
      ),
      ...Array.from(
        { length: 4 },
        () =>
          asMember(
            shop.members.staff.id,
            `select platform.record_payment('${shop.id}', jsonb_build_object('order_id', '${page.order_id}',
            'amount', 10000, 'method', 'cash', 'idempotency_key', gen_random_uuid()));`,
          ),
      ),
    ];
    const marker = `books all ${page.page_id}`;
    const sessions = calls.map((c) => sqlBackground(`begin; ${gate.wait(marker)} ${c} commit;`));
    await gate.open();
    for (const { failed } of await Promise.all(sessions)) expect(failed).toBe("");
    // The newest answer may be the one that knows of one payment only.
    await level(page, standing(page, { payments: [one, two] }));
    expect(sumsOf(page.order_id)).toHaveLength(6);
    expect(await money(shop, page.order_id)).toMatchObject({ paid: 2 * AMOUNT + 40000 });
    expect(deadlocks()).toBe(deadlocksBefore);
  });
});
