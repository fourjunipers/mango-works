/**
 * What the payment link, Restore and Undo do together (20270101004040, 4080
 * and 4090). Each has its own tests alone; here one follows another on the
 * same order. MONEY.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { backFromLink, closeStalePages, readLink } from "@/lib/payments/link";
import { createTenant, deleteTenant, sqlValue, type TestTenant } from "./helpers";
import { asStaff, brokenInvariants, money, payments, taken } from "./ledger";
import { restoreOrder } from "./order-edits";
import { orderDeposits, serverDeposit } from "./order-reads";
import { answer, cancel, minutes, statusOf, vehicle } from "./order-status";
import { openAccount, redLines, withPaymentsSecret } from "./payment-books";
import { engineOn, newWorld, pagesOf, refOf, type TestEngine, type World } from "./payment-engine";
import { endsOf, link, makes, payable, press, seen, visitor } from "./payment-link";
import { online } from "./restore-online";
import { byHand, ownerDoes, satang, THB } from "./sales";
import { undo, undoable } from "./undo-payment";

let shop: TestTenant;
let world: World;
let engine: TestEngine;
const NOW = Date.now();
const day = (n: number) => minutes(n * 1440, NOW);
const staff = () => shop.members.staff.db;
const owner = () => shop.members.owner.db;
const B = satang(1);

withPaymentsSecret();
beforeAll(async () => {
  shop = await createTenant("money-together", THB);
  openAccount(shop);
}, 60_000);
afterAll(async () => {
  expect(brokenInvariants(shop)).toEqual([]);
  await deleteTenant(shop);
});
beforeEach(() => {
  world = newWorld();
  engine = engineOn(world);
});

/** A booking of the shop's own page, reserved, that owes `total` and asks `deposit`. */
async function booking(total: number, deposit = 0) {
  const bike = await vehicle(shop);
  const o = await online(shop, [{ product: bike.id, from: day(5), to: day(7) }], { charge: total });
  if (deposit)
    byHand(`update platform.order_charges set deposit = ${deposit} where order_id = '${o.orderId}';`);
  return o;
}
/** So much paid on a page that a link opened. */
async function paysByLink(orderId: string, amount: number) {
  const { secret } = await link(shop, orderId, { part: "amount", amount });
  await press(engine, secret);
  world.customer.pays(refOf(pagesOf(orderId).at(-1)!.id), { method: "promptpay" });
  await backFromLink(engine, secret, visitor());
  return (await payments(orderId)).filter((p) => p.kind === "payment").at(-1)!;
}
const cancels = async (id: string) =>
  expect(await answer(cancel(staff(), shop, id))).toMatchObject({ ok: true });
const restores = async (id: string) =>
  expect(await answer(restoreOrder(staff(), shop, id))).toMatchObject({ ok: true });
const typesDeposit = async (orderId: string, amount: number) =>
  taken(
    await asStaff(staff(), "record_deposit", shop, {
      order_id: orderId, kind: "deposit_in", amount, method: "cash",
    }),
  ).payment_id;
const deposits = (id: string) => orderDeposits(staff(), shop, id);
/** Every message of the order, however it stands. */
const messages = (id: string) =>
  sqlValue(`select coalesce(jsonb_agg(jsonb_build_array(x.id, x.kind, x.status) order by x.id), '[]')
    from platform.notification_outbox x where x.payload ->> 'order_id' = '${id}';`);

describe("a payment that came by a link", () => {
  it("is undone by nobody, and isn't offered; what staff typed on the same order is", async () => {
    const o = await booking(3000 * B);
    const paid = await paysByLink(o.orderId, 1000 * B);
    expect(paid).toMatchObject({ amount: 1000 * B });
    const typed = taken(
      await asStaff(staff(), "record_payment", shop, {
        order_id: o.orderId, kind: "payment", amount: 500 * B, method: "cash",
      }),
    ).payment_id;
    const before = await money(shop, o.orderId);
    for (const who of ["owner", "manager"] as const) {
      expect(await answer(undo(shop.members[who].db, shop, paid.id) as never), who).toMatchObject({
        ok: false, reason: "undo_provider",
      });
      expect((await undoable(shop.members[who].db, shop, o.orderId)).payments!.map((p) => p.payment_id), who).toEqual([typed]);
    }
    expect(await money(shop, o.orderId)).toEqual(before);
    taken(await undo(owner(), shop, typed));
    expect(await money(shop, o.orderId)).toMatchObject({ paid: 1000 * B, open: 2000 * B });
    expect(redLines(o.orderId)).toEqual([]);
  });

  it("a payment typed wrong and undone while the link's page is open: the page stays, and the link asks for the rest again", async () => {
    const o = await booking(3000 * B);
    const typed = taken(
      await asStaff(staff(), "record_payment", shop, {
        order_id: o.orderId, kind: "payment", amount: 1000 * B, method: "cash",
      }),
    ).payment_id;
    const { secret } = await link(shop, o.orderId);
    await press(engine, secret);
    expect(payable(o.orderId)).toEqual([2000 * B]);
    taken(await undo(owner(), shop, typed));
    expect(await closeStalePages(engine, { tenantId: shop.id, orderId: o.orderId })).toBe(0);
    world.customer.pays(refOf(pagesOf(o.orderId)[0].id), { method: "promptpay" });
    expect(await backFromLink(engine, secret, visitor())).toMatchObject({ state: "pay", amount: 1000 * B });
  });
});

describe("canceled with an open link and the money kept, then restored", () => {
  it("the money counts again, the old link stays ended, and no email goes out by itself", async () => {
    const o = await booking(3000 * B);
    await paysByLink(o.orderId, 1000 * B);
    const open = await link(shop, o.orderId);
    await press(engine, open.secret);
    expect(payable(o.orderId)).toEqual([2000 * B]);
    const told = messages(o.orderId);

    await cancels(o.orderId);
    await closeStalePages(engine, { tenantId: shop.id, orderId: o.orderId });
    await ownerDoes(shop, "write_off_credit", o.orderId);
    expect(await money(shop, o.orderId)).toMatchObject({ paid: 0, credit: 0 });
    const ended = endsOf(o.orderId);
    expect(ended.at(-1)).toBe("order_closed");
    expect(ended).not.toContain(null);

    await restores(o.orderId);
    expect(statusOf(o.orderId)).toBe("booked");
    expect(await money(shop, o.orderId)).toMatchObject({ paid: 1000 * B, open: 2000 * B, credit: 0 });
    expect(endsOf(o.orderId)).toEqual(ended);
    expect(payable(o.orderId)).toEqual([]);
    expect(await readLink(engine, open.secret, visitor())).not.toMatchObject({ state: "pay" });
    expect((await press(engine, open.secret)).ok).toBe(false);
    expect((await seen(shop, o.orderId)).link ?? null).toBeNull();
    // Nothing written since the booking itself: not at the cancel, not now.
    expect(messages(o.orderId)).toBe(told);
    // A new one asks for what is open now.
    expect(await makes(shop, o.orderId)).toMatchObject({ ok: true, link: { state: "pay", amount: 2000 * B } });
    expect(redLines(o.orderId)).toEqual([]);
  });
});

describe("the deposit: undone, and restored", () => {
  it("typed wrong and undone, then canceled and restored: it covers nothing, and the deposit is asked for whole", async () => {
    const o = await booking(1000 * B, 3000 * B);
    const wrong = await typesDeposit(o.orderId, 5000 * B);
    expect(await deposits(o.orderId)).toMatchObject({ due: 0, held: 5000 * B });
    taken(await undo(owner(), shop, wrong));
    const undone = await deposits(o.orderId);
    expect(undone).toMatchObject({ required_total: 3000 * B, covered: 0, held: 0, due: 3000 * B });

    await cancels(o.orderId);
    await restores(o.orderId);
    expect(await deposits(o.orderId)).toEqual(undone);
    expect(await money(shop, o.orderId)).toMatchObject({ deposit_held: 0 });

    await typesDeposit(o.orderId, 3000 * B);
    expect(await deposits(o.orderId)).toMatchObject({ covered: 3000 * B, held: 3000 * B, due: 0 });
  });

  it("the right one typed after the wrong one was undone stays through the cancel and the restore", async () => {
    const o = await booking(1000 * B, 3000 * B);
    taken(await undo(owner(), shop, await typesDeposit(o.orderId, 5000 * B)));
    await typesDeposit(o.orderId, 3000 * B);
    const before = await deposits(o.orderId);
    expect(before).toMatchObject({ covered: 3000 * B, held: 3000 * B, due: 0 });
    await cancels(o.orderId);
    await restores(o.orderId);
    expect(await deposits(o.orderId)).toEqual(before);
  });

  it("a card hold let go at the cancel, restored, then a new deposit undone: asked for whole both times", async () => {
    const o = await booking(1000 * B, 3000 * B);
    const hold = await serverDeposit(shop, o.orderId, "deposit_hold", 3000 * B);
    expect(await deposits(o.orderId)).toMatchObject({ covered: 3000 * B, due: 0 });
    await cancels(o.orderId);
    await serverDeposit(shop, o.orderId, "deposit_release", 3000 * B, {
      deposit_source_id: hold,
      received_at: new Date().toISOString(),
    });
    await restores(o.orderId);
    const back = await deposits(o.orderId);
    expect(back).toMatchObject({ required_total: 3000 * B, covered: 0, due: 3000 * B });

    const fresh = await typesDeposit(o.orderId, 3000 * B);
    expect(await deposits(o.orderId)).toMatchObject({ covered: 3000 * B, held: 3000 * B, due: 0 });
    taken(await undo(owner(), shop, fresh));
    expect(await deposits(o.orderId)).toEqual(back);
  });
});
