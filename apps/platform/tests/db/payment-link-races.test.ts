/**
 * The payment link when two things happen at once (migration 20270101004080):
 * two tablets make one, two people press one, and a press meets the counter.
 * Everything takes the order's row first, so they take turns there.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeStalePages, readLink } from "@/lib/payments/link";
import { lookAtPage } from "@/lib/payments/look";
import { closedGate, createTenant, deleteTenant, holding, sqlBackground, type TestTenant } from "./helpers";
import { asStaff, serverPays } from "./ledger";
import { deadlocks } from "./order-status";
import { booked, openAccount, redLines, sumsOf, withPaymentsSecret } from "./payment-books";
import { engineOn, newWorld, pagesOf, refOf, type TestEngine, type World } from "./payment-engine";
import { endsOf, link, makes, payable, press, visitor, withdraws } from "./payment-link";

const THAI = { country: "TH", currency: "THB", locale: "th-TH", timezone: "Asia/Bangkok" };
let shop: TestTenant;
let world: World;
let engine: TestEngine;
let crossed: number;

withPaymentsSecret();
beforeAll(async () => {
  shop = await createTenant("link-races", THAI);
  openAccount(shop);
  crossed = deadlocks();
});
afterAll(async () => {
  expect(deadlocks()).toBe(crossed);
  await deleteTenant(shop);
});
beforeEach(() => {
  world = newWorld();
  engine = engineOn(world);
});

describe("two tablets", () => {
  it("make the same link in one moment: one link, the same address", async () => {
    const orderId = await booked(shop, 300_000);
    const all = await Promise.all(Array.from({ length: 6 }, () => makes(shop, orderId)));
    for (const one of all) expect(one).toEqual(all[0]);
    expect(all[0].ok).toBe(true);
    expect(endsOf(orderId)).toEqual([null]);
  });

  it("make different ones: one lives, every other is over", async () => {
    const orderId = await booked(shop, 300_000);
    const all = await Promise.all([1, 2, 3, 4].map((n) => makes(shop, orderId, { part: "amount", amount: n * 10_000 })));
    const faces = await Promise.all(all.map((a) => readLink(engine, a.link!.secret, visitor())));
    expect(faces.map((f) => f?.state).sort()).toEqual(["over", "over", "over", "pay"]);
    expect(endsOf(orderId).filter((why) => why === null)).toHaveLength(1);
  });
});

describe("two people press", () => {
  it("the same link in the same moment: one page, paid once", async () => {
    const orderId = await booked(shop, 300_000);
    const { secret } = await link(shop, orderId);
    const presses = await Promise.all(Array.from({ length: 5 }, () => press(engine, secret)));
    for (const one of presses) expect(one).toEqual(presses[0]);
    expect(presses[0].ok).toBe(true);
    expect(pagesOf(orderId)).toHaveLength(1);
    const { id } = pagesOf(orderId)[0];
    world.customer.pays(refOf(id), { method: "promptpay" });
    await Promise.all([lookAtPage(engine, id), press(engine, secret), press(engine, secret)]);
    expect(pagesOf(orderId)).toHaveLength(1);
    expect(sumsOf(orderId)).toEqual([["payment", 300_000]]);
  });

  it("the old link and the new one in the same moment: one payable page, of the new one", async () => {
    const orderId = await booked(shop, 300_000);
    const old = await link(shop, orderId);
    const [, next] = await Promise.all([press(engine, old.secret), link(shop, orderId, { part: "amount", amount: 50_000 })]);
    await Promise.all([press(engine, old.secret), press(engine, next.secret)]);
    await press(engine, next.secret);
    expect(payable(orderId)).toEqual([50_000]);
  });
});

describe("the link against the counter", () => {
  it("a press waits for money that is being noted, and asks for what is left", async () => {
    const orderId = await booked(shop, 300_000);
    const { secret } = await link(shop, orderId);
    const gate = await closedGate();
    const counter = sqlBackground(`begin;
      select platform_private.record_payment('${shop.id}', jsonb_build_object('order_id', '${orderId}',
        'amount', 100000, 'method', 'transfer', 'source', 'provider', 'received_at', now()), false);
      ${gate.wait("link-counter")}
      commit;`);
    await holding("link-counter", counter);
    const pressed = press(engine, secret);
    await new Promise((done) => setTimeout(done, 400));
    expect(pagesOf(orderId)).toEqual([]);
    await gate.open();
    expect((await counter).failed).toBe("");
    expect((await pressed).ok).toBe(true);
    expect(payable(orderId)).toEqual([200_000]);
  });

  it("all of it taken in cash while people press: no page is left to pay on", async () => {
    for (let round = 0; round < 4; round += 1) {
      const orderId = await booked(shop, 300_000);
      const { secret } = await link(shop, orderId);
      const [cash] = await Promise.all([
        asStaff(shop.members.staff.db, "record_payment", shop, { order_id: orderId, amount: 300_000, method: "cash" }),
        press(engine, secret),
        press(engine, secret),
      ]);
      expect(cash.data, JSON.stringify(cash)).toMatchObject({ ok: true });
      await closeStalePages(engine, { tenantId: shop.id, orderId });
      expect(payable(orderId)).toEqual([]);
      expect((await readLink(engine, secret, visitor()))?.state).toBe("nothing");
      expect(sumsOf(orderId)).toEqual([["payment", 300_000]]);
    }
  });

  it("paid by link and in cash in the same moment: both are in the books, and a red line says so", async () => {
    const orderId = await booked(shop, 300_000);
    const { secret } = await link(shop, orderId);
    await press(engine, secret);
    const { id } = pagesOf(orderId)[0];
    world.customer.pays(refOf(id), { method: "card" });
    await Promise.all([serverPays(shop, orderId, 300_000), closeStalePages(engine, { tenantId: shop.id, orderId })]);
    await lookAtPage(engine, id);
    expect(sumsOf(orderId)).toEqual([["payment", 300_000], ["payment", 300_000]]);
    expect(redLines(orderId)).toEqual(["paid_twice"]);
  });

  it("withdrawn while it is pressed: no page is left to pay on", async () => {
    for (let round = 0; round < 4; round += 1) {
      const orderId = await booked(shop, 300_000);
      const { id, secret } = await link(shop, orderId);
      await Promise.all([press(engine, secret), withdraws(shop, id), press(engine, secret)]);
      await closeStalePages(engine, { tenantId: shop.id, orderId });
      expect(payable(orderId)).toEqual([]);
      expect(endsOf(orderId)).toEqual(["withdrawn"]);
    }
  });
});
