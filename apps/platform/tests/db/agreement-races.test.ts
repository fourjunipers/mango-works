/**
 * Signing against what else happens at the same moment (migration
 * 20270101003700): the same key twice, "Delete customer" and a merge, in
 * both orders, a bike moved to another product, and an order changed between
 * two of the offer's reads.
 *
 * Forced, never left to chance: the first session is held at a gate with its
 * transaction open, the second is seen waiting for a lock, then the gate is
 * opened and each answer is asserted. No deadlock at the end.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { deleteCustomer, deleteRequest, deleteSql } from "./customer-delete";
import { answered, holdAfter, inSession, json, mergeRequest, mergeSql, person, waits, type Fields } from "./customer-merge";
import {
  closedGate, deleteTenant, GATE_TIMEOUTS, holding, seenWaitingForLock, sqlBackground, sqlValue, stillHolding, type TestTenant,
} from "./helpers";
import { answer, cancel, deadlocks, vehicle } from "./order-status";
import {
  booked, countOf, type Offer, offerOf, RECORD, request, shopWithTerms, sign, stored,
} from "./signed-agreements";
import { must } from "./staff-charges";

vi.setConfig(GATE_TIMEOUTS);

let shop: TestTenant;
let owner: string;
let staff: string;
let before: number;

beforeAll(async () => {
  shop = await shopWithTerms("agreement-races");
  owner = shop.members.owner.id;
  staff = shop.members.staff.id;
  before = deadlocks();
}, 120_000);
afterAll(async () => deleteTenant(shop), 120_000);

const signSql = (sent: Fields) => `platform.sign_agreement('${shop.id}', ${json(sent)})`;
const idOf = (orderId: string) => sqlValue(`select id from platform.agreements where order_id = '${orderId}';`);
const NOTHING_LEFT = { phone: null, email: null, address: null, strokes: null, random: null };

/** An order whose customer can be deleted: nothing owed, and over once canceled. */
async function scene() {
  const o = await booked(shop, { charge: 0 });
  return { ...o, customer: o.customer!, sent: request(o.orderId, await offerOf(shop, o.orderId)) };
}
/**
 * The delete refuses a customer with a running order, and a canceled order
 * can't be signed. So the race is on an order that was given back: over for
 * the delete, not canceled for the signature.
 */
async function over() {
  const s = await scene();
  sqlValue(`begin; set local session_replication_role = replica;
    update platform.reservations set state = 'returned' where booking_id = '${s.orderId}';
    update platform.rentals set picked_up_at = starts_at, returned_at = now() where order_id = '${s.orderId}'; commit;`);
  return { ...s, sent: request(s.orderId, await offerOf(shop, s.orderId)) };
}

describe("the same key at the same moment", () => {
  it("one agreement: the second waits for the order's row and finds the first", async () => {
    const s = await scene();
    const first = await holdAfter(staff, signSql(s.sent));
    const second = await waits(owner, signSql(s.sent));
    const a = answered(await first.finish());
    const b = answered(await second.run);
    expect(a).toMatchObject({ ok: true });
    expect(b).toEqual({ ...a, repeat: true });
    expect(countOf(s.orderId)).toBe(1);
  });
});

describe("Sign and Delete customer", () => {
  it("Sign first: the delete waits for it, then erases it", async () => {
    const s = await over();
    const signing = await holdAfter(staff, signSql(s.sent));
    const deleting = await waits(owner, deleteSql(shop, await deleteRequest(s.customer)));
    expect(answered(await signing.finish())).toMatchObject({ ok: true });
    expect(answered(await deleting.run)).toMatchObject({ ok: true });
    expect(stored(idOf(s.orderId))).toMatchObject(NOTHING_LEFT);
    expect(stored(idOf(s.orderId)).erased_at).not.toBeNull();
  });
  it("the delete first: Sign waits for the customer's row, reads it again and is refused", async () => {
    const s = await over();
    const deleting = await holdAfter(owner, deleteSql(shop, await deleteRequest(s.customer)));
    const signing = await waits(staff, signSql(s.sent));
    expect(answered(await deleting.finish())).toMatchObject({ ok: true });
    expect(answered(await signing.run)).toEqual({ ok: false, reason: "customer_deleted" });
    expect(countOf(s.orderId)).toBe(0);
  });
});

describe("Sign and a merge", () => {
  const ending = async (orderId: string) => must(await answer(cancel(shop.members.staff.db, shop, orderId)));

  it("Sign first: stored under the merged one, and the later delete of the kept one reaches it", async () => {
    const s = await scene();
    const keep = await person(shop, RECORD);
    const signing = await holdAfter(staff, signSql(s.sent));
    const merging = await waits(owner, mergeSql(shop, await mergeRequest(keep, s.customer)));
    expect(answered(await signing.finish())).toMatchObject({ ok: true });
    expect(answered(await merging.run)).toMatchObject({ ok: true });
    expect(stored(idOf(s.orderId))).toMatchObject({ customer_id: s.customer, phone: "+66812345678" });
    await ending(s.orderId);
    must(await deleteCustomer(shop, keep));
    expect(stored(idOf(s.orderId))).toMatchObject({ customer_id: s.customer, ...NOTHING_LEFT });
  });
  it("the merge first: Sign waits, and stores it under the kept one, whose delete reaches it", async () => {
    const s = await scene();
    const keep = await person(shop, RECORD);
    const merging = await holdAfter(owner, mergeSql(shop, await mergeRequest(keep, s.customer)));
    const signing = await waits(staff, signSql(s.sent));
    expect(answered(await merging.finish())).toMatchObject({ ok: true });
    expect(answered(await signing.run)).toMatchObject({ ok: true });
    expect(stored(idOf(s.orderId))).toMatchObject({ customer_id: keep });
    await ending(s.orderId);
    must(await deleteCustomer(shop, keep));
    expect(stored(idOf(s.orderId))).toMatchObject(NOTHING_LEFT);
  });
});

/**
 * Holds the table the offer reads LAST but one (order_lines) until the
 * reader, which has read the order and its bikes, is seen waiting for it;
 * then `change` is made and committed, and the reader goes on.
 */
async function between<T>(change: string, reader: (marker: string) => Promise<T>, userId: string | null = null): Promise<T> {
  const mark = `offer-look-${Math.random().toString(36).slice(2, 10)}`;
  const gate = await closedGate();
  const claims = JSON.stringify({ sub: userId, role: "authenticated" });
  const holder = sqlBackground([
    "begin;", userId ? `select set_config('request.jwt.claims', '${claims}', true);` : "",
    "lock table platform.order_lines in access exclusive mode;", gate.wait(`${mark}-gate`), change, "commit;",
  ].join("\n"));
  await holding(`${mark}-gate`, holder);
  const reading = reader(`${mark}-reader`);
  await seenWaitingForLock(`${mark}-reader`);
  await stillHolding(`${mark}-gate`);
  await gate.open();
  const { failed } = await holder;
  if (failed) throw new Error(failed);
  return reading;
}

describe("one look", () => {
  it("an order changed between two of the offer's reads: all of it from before, never a mix", async () => {
    const o = await booked(shop);
    const old = await offerOf(shop, o.orderId);
    const ran = await between(
      `set local session_replication_role = replica;
       update platform.products set name = 'After' where id = '${o.products[0]}';
       update platform.units set plate = 'AFTER-1' where id = '${o.unitIds[0][0]}';
       update platform.order_lines set amount = 777 where order_id = '${o.orderId}';
       update platform.order_charges set total = 777 where order_id = '${o.orderId}';
       update platform.locations set name = name || ' after' where id = '${shop.locationId}';`,
      (marker) => inSession(staff, `platform.agreement_offer('${shop.id}', '${o.orderId}')`, marker),
    );
    expect(answered(ran) as unknown as Offer).toEqual(old);
    const now = await offerOf(shop, o.orderId);
    expect(now.order).toMatchObject({ total: 777, bikes: [{ name: "After", units: [{ plate: "AFTER-1" }] }] });
  });

  it("a bike moved to another product while Sign reads: signed as it was compared, name, plate and place together", async () => {
    const s = await scene();
    const old = await offerOf(shop, s.orderId);
    const other = await vehicle(shop);
    const ran = await between(
      `select platform.move_unit('${shop.id}', '${s.unitIds[0][0]}', '${other.id}', '${shop.locationId}', 1);`,
      (marker) => inSession(staff, signSql(s.sent), marker),
      owner,
    );
    expect(answered(ran)).toMatchObject({ ok: true });
    expect(stored(idOf(s.orderId)).content.order).toEqual(old.order);
    // It did move, and the next signature is stopped.
    const now = await offerOf(shop, s.orderId);
    expect(now.order.bikes[0].name).not.toBe(old.order.bikes[0].name);
    expect(await sign(shop, request(s.orderId, old))).toMatchObject({ ok: false, reason: "order_changed", offer: now });
  });
});

describe("a busy lock", () => {
  it("answers try_again, with nothing stored; and the database counted no deadlock", async () => {
    const s = await scene();
    const gate = await closedGate();
    const holder = sqlBackground(
      `begin; select 1 from platform.orders where id = '${s.orderId}' for update; ${gate.wait("agreement-busy")} commit;`,
    );
    await holding("agreement-busy", holder);
    expect(await sign(shop, s.sent)).toEqual({ ok: false, reason: "try_again" });
    await stillHolding("agreement-busy");
    await gate.open();
    await holder;
    expect(countOf(s.orderId)).toBe(0);
    expect((await sign(shop, s.sent)).ok).toBe(true);
    expect(deadlocks()).toBe(before);
  });
});
