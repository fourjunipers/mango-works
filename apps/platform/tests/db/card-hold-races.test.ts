/**
 * Two tablets and one card hold (migration 20270101003960; root CLAUDE.md,
 * Lock order: the order's row, then the page's). Never on a clock: one
 * session does its work and waits at a gate, locks and all; the other is seen
 * waiting for a lock; the gate opens. No deadlock, either way round.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { type Held, HELD, heldOrder, keep, letGo, mayRefund, OPEN, stepsOf, THAI } from "./card-hold";
import { closedGate, createTenant, deleteTenant, GATE_TIMEOUTS, holding, seenWaitingForLock, sqlBackground, type TestTenant } from "./helpers";
import { brokenInvariants, deadlocks } from "./ledger";
import { levelSql, openAccount, pageOf, SECRET, sumsOf, withPaymentsSecret } from "./payment-books";
import { engineOn, newWorld, standingOf, type TestEngine, type World } from "./payment-engine";

vi.setConfig(GATE_TIMEOUTS);

let shop: TestTenant;
let account: string;
let world: World;
let engine: TestEngine;
let before: number;
let count = 0;

withPaymentsSecret();
beforeAll(async () => {
  shop = await createTenant("card-hold-races", THAI);
  account = openAccount(shop);
  mayRefund(shop, true);
  world = newWorld();
  engine = engineOn(world);
});
beforeEach(() => {
  before = deadlocks();
});
afterAll(async () => {
  expect(brokenInvariants(shop)).toEqual([]);
  await deleteTenant(shop);
});

const asks = (request: object) =>
  `select set_config('request.jwt.claims', '${JSON.stringify({ sub: shop.members.staff.id, role: "authenticated" })}', true);
   select platform.ask_hold_step('${shop.id}', '${JSON.stringify(request)}'::jsonb);`;
const pays = (orderId: string, amount: number) =>
  `select set_config('request.jwt.claims', '${JSON.stringify({ sub: shop.members.staff.id, role: "authenticated" })}', true);
   select platform.record_payment('${shop.id}', jsonb_build_object('order_id', '${orderId}', 'amount', ${amount},
     'method', 'cash', 'idempotency_key', gen_random_uuid()));`;

/** `first` keeps its locks until `second` is seen waiting. Answers what each said. */
async function oneThenTheOther(first: string, second: string) {
  const gate = await closedGate();
  const marker = `card hold race ${process.pid} ${++count}`;
  const a = sqlBackground(`begin; ${first} ${gate.wait(marker)} commit;`);
  await holding(marker, a);
  const waiter = `card hold waiter ${process.pid} ${count}`;
  const last = second.lastIndexOf("select ");
  const b = sqlBackground(`begin; ${second.slice(0, last)} ${second.slice(last).replace("select ", `select /* ${waiter} */ `)} commit;`);
  await seenWaitingForLock(waiter);
  await gate.open();
  const done = await Promise.all([a, b]);
  for (const { failed } of done) expect(failed).toBe("");
  expect(deadlocks()).toBe(before);
  return done.map(({ out }) => out);
}

const held = () => heldOrder(engine, world, shop);
/** The provider's answer once the hold was let go in its Dashboard. */
async function goneSql(hold: Held) {
  world.dashboard.letGoHold(hold.ref);
  return levelSql(await pageOf(hold.pageId), await standingOf(engine, account, hold.ref));
}

describe("two tablets at the same moment", () => {
  it.each([["keep first", 0], ["let go first", 1]])("Keep 2,900.00 and Let go, %s: one step, the other is told", async (_, turn) => {
    const hold = await held();
    const both = [asks(keep(hold)), asks(letGo(hold))];
    const [first, second] = await oneThenTheOther(both[turn], both[1 - turn]);
    expect(first).toContain('"ok": true');
    expect(second).toContain('"step_open"');
    expect(stepsOf(hold.orderId)).toEqual([turn === 0 ? ["keep", OPEN, null] : ["let_go", HELD, null]]);
  });

  it("the same Keep twice: one step", async () => {
    const hold = await held();
    const said = await oneThenTheOther(asks(keep(hold)), asks(keep(hold)));
    const ids = said.map((out) => /"step_id": "([0-9a-f-]+)"/.exec(out)?.[1]);
    expect(ids[0]).toBeTruthy();
    expect(ids[1]).toBe(ids[0]);
    expect(stepsOf(hold.orderId)).toHaveLength(1);
  });
});

describe("beside others", () => {
  it("cash is taken first: Keep sees the new sum and asks for nothing", async () => {
    const hold = await held();
    const [, said] = await oneThenTheOther(pays(hold.orderId, 80_000), asks(keep(hold)));
    expect(said).toContain('"order_changed"');
    expect(stepsOf(hold.orderId)).toEqual([]);
  });

  it("the provider's answer first: the hold is gone, and nothing is asked of it", async () => {
    const hold = await held();
    const [, said] = await oneThenTheOther(await goneSql(hold), asks(keep(hold)));
    expect(said).toContain('"not_held"');
    expect(stepsOf(hold.orderId)).toEqual([]);
    expect(sumsOf(hold.orderId)).toEqual([["deposit_hold", HELD], ["deposit_release", HELD]]);
  });

  it("the provider's answer second: it waits, and is written", async () => {
    const hold = await held();
    const [said, answer] = await oneThenTheOther(asks(letGo(hold)), await goneSql(hold));
    expect(said).toContain('"ok": true');
    expect(answer).toContain('"let_go"');
    expect(sumsOf(hold.orderId)).toEqual([["deposit_hold", HELD], ["deposit_release", HELD]]);
  });

  const opens = (orderId: string) =>
    `select public.open_payment_page('${SECRET}', '${shop.id}', '${orderId}', '${JSON.stringify({
      kind: "payment", part: "open",
      sent: { methods: ["promptpay"], title: "Order", return_to: "http://localhost/a", back_to: "http://localhost/b", locale: "en" },
    })}'::jsonb);`;
  it.each([["the page first", 0], ["Keep first", 1]])("a payment page and Keep, %s: only one of them", async (_, turn) => {
    const hold = await held();
    const both = [opens(hold.orderId), asks(keep(hold))];
    const [first, second] = await oneThenTheOther(both[turn], both[1 - turn]);
    expect(first).toContain('"ok": true');
    expect(second).toContain(turn === 0 ? '"page_open"' : '"keep_open"');
    expect(stepsOf(hold.orderId)).toHaveLength(turn);
  });
});
