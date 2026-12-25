/**
 * The delete page against the database (customer profiles PR 7): its read,
 * what it says will go, and its answers, with the app's own code
 * (lib/customer-delete.ts, lib/customer-delete-data.ts) and the members' own
 * clients. anonymise_customer() itself is customer-delete.test.ts.
 *
 * Shops, people, phone numbers and addresses are made up.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { moneyKey, type DeleteCustomer } from "@/lib/customer-delete";
import { readDeleteCustomer, sendDelete, wasDeleted } from "@/lib/customer-delete-data";
import { cardHold, details, giveBackDeposit, historyOf, marked, numberOf, pickedUp, returned, takeDeposit } from "./customer-delete";
import { baht, holdRow, mergeInto, person, rowOf, THAILAND } from "./customer-merge";
import { createTenant, createUser, type Db, deleteTenant, deleteUser, serviceClient, sqlValue, type TestTenant, type TestUser } from "./helpers";
import { serverPays } from "./ledger";
import { minutes, order, vehicle } from "./order-status";

let a: TestTenant;
let b: TestTenant;
let both: TestUser | undefined;
beforeAll(async () => {
  a = await createTenant("delete-screen-a", THAILAND);
  b = await createTenant("delete-screen-b");
}, 120_000);
afterAll(async () => {
  await deleteTenant(a);
  await deleteTenant(b);
  await deleteUser(both);
}, 120_000);

type Client = Parameters<typeof readDeleteCustomer>[0];
const as = (db: Db) => db as unknown as Client;
const read = (shop: TestTenant, id: string, db: Db = shop.members.owner.db) => readDeleteCustomer(as(db), shop.id, id);
async function shown(shop: TestTenant, id: string): Promise<DeleteCustomer> {
  const page = await read(shop, id);
  if (!page.ok) throw new Error(page.reason);
  return page.customer;
}
const send = (shop: TestTenant, page: DeleteCustomer, accepted: string | null = null, db: Db = shop.members.owner.db) =>
  sendDelete(as(db), shop.id, { customerId: page.id, expectedUpdatedAt: page.updatedAt, accepted });
const deletes = (id: string) =>
  sqlValue(`select count(*) from platform.audit_events where entity_id = '${id}' and action = 'anonymise';`);
async function draft(shop: TestTenant, customer: string) {
  const now = Date.now();
  return order(shop, [{ product: (await vehicle(shop)).id, from: minutes(60, now), to: minutes(600, now) }], { action: "draft", customer });
}

describe("the page's read", () => {
  it("the customer with updated_at to the microsecond, and every order that names them, a draft too", async () => {
    const id = await person(a, { full_name: "Ann Demo", ...{ do_not_rent: true, do_not_rent_reason: "x", do_not_rent_at: "2026-12-01T00:00:00Z" } });
    await draft(a, id);
    await returned(a, id);
    while (!/\.\d{4,6}[+Z]/.test((await rowOf(id)).updated_at))
      await serviceClient().from("customers").update({ notes: `x ${Math.random()}` }).eq("id", id);
    expect(await shown(a, id)).toEqual({
      id, name: "Ann Demo", updatedAt: (await rowOf(id)).updated_at, doNotRent: true, archived: false, orders: 2,
    });
  });

  it("another shop's customer is not found from either shop", async () => {
    const theirs = await person(b);
    expect(await read(a, theirs)).toEqual({ ok: false, reason: "not_found" });
    expect(await readDeleteCustomer(as(a.members.owner.db), b.id, theirs)).toEqual({ ok: false, reason: "not_found" });
  });

  it("the owner of two shops: a customer of the one is not found at the other's address, not deleted from there, and not said to be", async () => {
    both = await createUser("delete-both");
    const { error } = await serviceClient()
      .from("memberships")
      .insert([a, b].map((shop) => ({ tenant_id: shop.id, user_id: both!.id, role: "owner" as const })))
      .select("id");
    expect(error).toBeNull();
    const theirs = await person(b);
    expect(await read(a, theirs, both.db)).toEqual({ ok: false, reason: "not_found" });
    const page = await read(b, theirs, both.db);
    if (!page.ok) throw new Error(page.reason);
    expect(await send(a, page.customer, null, both.db)).toEqual({ ok: false, reason: "not_found" });
    expect(await send(b, page.customer, null, both.db)).toEqual({ ok: true });
    expect(await wasDeleted(as(both.db), a.id, theirs)).toBe(false);
    expect(await wasDeleted(as(both.db), b.id, theirs)).toBe(true);
  });
});

it("the page's own read and call delete a customer with a chain of two merged ones: what it says went is gone, what it says stays is there", async () => {
  const marks = ["61011", "62022", "63033"];
  const ids: string[] = [];
  for (const [i, mark] of marks.entries())
    ids.push(await person(a, { ...details(mark, a.members.driver.id), ...(i ? { marketplace_account_id: null } : {}) }));
  const [first, second, last] = ids;
  // Saved once more each, so that both sides of a history row hold details.
  for (const [i, id] of ids.entries())
    await serviceClient().from("customers").update({ notes: `Again ${marks[i]}`, tags: [`new ${marks[i]}`] }).eq("id", id);
  const paid = await returned(a, first, baht(500));
  await serverPays(a, paid.orderId, baht(500));
  expect((await mergeInto(a, second, first)).ok).toBe(true);
  expect((await mergeInto(a, last, second)).ok).toBe(true);
  // The two that went lead to the one there is.
  expect(await read(a, second)).toEqual({ ok: false, reason: "merged", mergedInto: last });
  expect(await read(a, first)).toEqual({ ok: false, reason: "merged", mergedInto: second });
  const money = () => sqlValue(`select md5(string_agg(p::text, '' order by p.id)) from platform.payments p where order_id = '${paid.orderId}';`);
  const before = money();

  const page = await shown(a, last);
  expect(page).toMatchObject({ orders: 1, doNotRent: true });
  expect(await send(a, page)).toEqual({ ok: true });

  const row = await rowOf(last);
  for (const field of ["phone", "email", "line_id", "local_address", "notes", "language", "marketplace_account_id", "do_not_rent_reason"])
    expect(row[field], field).toBeNull();
  expect(row).toMatchObject({ full_name: "Name 63033", nationality: "SE", tags: [], do_not_rent: false });
  const left = ids.map(historyOf).join("\n") + JSON.stringify(await Promise.all(ids.map(rowOf)));
  for (const mark of marks) {
    expect(left).toContain(`Name ${mark}`);
    // The mark is in every detail: the name is the only place left.
    expect(left.replaceAll(`Name ${mark}`, "")).not.toMatch(marked(mark));
  }
  expect(left).not.toContain(a.members.driver.id);
  // That the mark was once set stays in the history, as the page says.
  expect(historyOf(last)).toContain('"do_not_rent": true');
  expect(sqlValue(`select customer_id from platform.orders where id = '${paid.orderId}';`)).toBe(last);
  expect(money()).toBe(before);

  expect(await read(a, last)).toEqual({ ok: false, reason: "anonymised" });
  for (const who of ["owner", "manager", "staff"] as const) expect(await wasDeleted(as(a.members[who].db), a.id, last)).toBe(true);
  expect(await wasDeleted(as(b.members.owner.db), b.id, last)).toBe(false);
  expect(await wasDeleted(as(a.members.owner.db), a.id, first)).toBe(false);
}, 60_000);

describe("refusals, nothing written", () => {
  it("a manager, staff, a mechanic, a driver, and the other shop's owner can't", async () => {
    const id = await person(a);
    const page = await shown(a, id);
    const before = await rowOf(id);
    const { manager, staff, mechanic, driver } = a.members;
    for (const who of [manager, staff, mechanic, driver, b.members.owner])
      expect(await send(a, page, null, who.db)).toEqual({ ok: false, reason: "not_allowed" });
    expect(await send(b, page)).toEqual({ ok: false, reason: "not_found" });
    expect(await rowOf(id)).toEqual(before);
  });

  it("changed since: stale; read again, it goes; merged meanwhile: into whom", async () => {
    const [id, other] = [await person(a), await person(a)];
    const page = await shown(a, id);
    await serviceClient().from("customers").update({ notes: "new" }).eq("id", id);
    expect(await send(a, page)).toEqual({ ok: false, reason: "stale" });
    const two = await shown(a, other);
    expect((await mergeInto(a, id, other)).ok).toBe(true);
    expect(await send(a, two)).toEqual({ ok: false, reason: "merged", mergedInto: id });
    expect(await send(a, await shown(a, id))).toEqual({ ok: true });
  });

  it("open orders, each with its state; then a deposit, then a card hold; the money tick opens no way round them", async () => {
    const id = await person(a);
    const [one, two] = [await draft(a, id), await pickedUp(a, id)];
    const page = await shown(a, id);
    expect(await send(a, page, "[]")).toEqual({
      ok: false, reason: "has_open_orders",
      open: { count: 2, orders: [
        { id: one.orderId, number: numberOf(one.orderId), status: "draft" },
        { id: two.orderId, number: numberOf(two.orderId), status: "picked_up" },
      ] },
    });
    const next = await person(a);
    const back = await returned(a, next);
    const source = await takeDeposit(a, back.orderId, baht(3000));
    const line = { id: back.orderId, number: numberOf(back.orderId), currency: "THB" };
    const held = (deposit: number, hold: number) => ({ ok: false, reason: "deposit_held", deposits: { count: 1, orders: [{ ...line, deposit, hold }] } });
    const at = await shown(a, next);
    expect(await send(a, at, "[]")).toEqual(held(baht(3000), 0));
    await giveBackDeposit(a, back.orderId, source, baht(3000));
    const card = await cardHold(a, back.orderId, baht(2000));
    expect(await send(a, at)).toEqual(held(0, baht(2000)));
    await cardHold(a, back.orderId, baht(2000), card);
    // The same page, still open, goes on once the order is settled.
    expect(await send(a, at)).toEqual({ ok: true });
  }, 60_000);

  it("money: shown, ticked and unchanged goes; an amount or an order that changed between is shown again", async () => {
    const id = await person(a);
    const due = await returned(a, id, baht(500));
    const page = await shown(a, id);
    const first = await send(a, page);
    if (first.ok || !first.money) throw new Error("no money asked about");
    const line = { id: due.orderId, number: numberOf(due.orderId), currency: "THB", owed: baht(500), credit: 0 };
    expect(first.money).toEqual({ count: 1, orders: [line] });
    // Paid in part while the page was open.
    await serverPays(a, due.orderId, baht(200));
    const second = await send(a, page, moneyKey(first.money));
    expect(second).toEqual({ ok: false, reason: "money_open", money: { count: 1, orders: [{ ...line, owed: baht(300) }] } });
    if (second.ok) return;
    // Another order with a credit.
    const more = await returned(a, id, baht(100));
    await serverPays(a, more.orderId, baht(150));
    const third = await send(a, page, moneyKey(second.money!));
    if (third.ok) throw new Error("deleted without asking");
    expect(third.money).toEqual({ count: 2, orders: [
      { ...line, owed: baht(300) },
      { id: more.orderId, number: numberOf(more.orderId), currency: "THB", owed: 0, credit: baht(50) },
    ] });
    expect((await rowOf(id)).anonymised_at).toBeNull();
    expect(await send(a, page, moneyKey(third.money!))).toEqual({ ok: true });
    expect(historyOf(id)).toContain('"money_acknowledged": true');
  }, 60_000);

  it("a pin, a known limit: of 51 orders with money 50 are named, so a change of the 51st alone isn't seen; one more order is", async () => {
    const id = await person(a);
    sqlValue(`begin;
      create temp table o on commit drop as select gen_random_uuid() as id, g from generate_series(1, 51) g;
      insert into platform.orders (id, tenant_id, number, code, customer_id, status, channel, mode, currency, archived_at)
        select id, '${a.id}', 700000000 + g, 'MNY' || translate(lpad(g::text, 3, '0'), '01', 'XY'),
          '${id}', 'archived', 'walk_in', 'staff', 'THB', now() from o;
      insert into platform.payments (tenant_id, order_id, kind, method, amount, currency, source, received_at)
        select '${a.id}', id, 'payment', 'cash', 1000, 'THB', 'system', now() from o;
      commit;`);
    const pay = (number: number) =>
      sqlValue(`insert into platform.payments (tenant_id, order_id, kind, method, amount, currency, source, received_at)
        select tenant_id, id, 'payment', 'cash', 500, 'THB', 'system', now() from platform.orders where tenant_id = '${a.id}' and number = ${number};`);
    const page = await shown(a, id);
    const first = await send(a, page);
    if (first.ok || !first.money) throw new Error("no money asked about");
    expect([first.money.count, first.money.orders.length, first.money.orders.at(-1)!.number]).toEqual([51, 50, 700000050]);
    // One of the fifty: seen, and asked about again.
    pay(700000050);
    const second = await send(a, page, moneyKey(first.money));
    if (second.ok || !second.money) throw new Error("deleted without asking");
    // The 51st: neither named nor counted differently.
    pay(700000051);
    expect(await send(a, page, moneyKey(second.money))).toEqual({ ok: true });
  });

  it("somebody is working on the customer: try again, and it goes afterwards", async () => {
    const id = await person(a);
    const page = await shown(a, id);
    const held = await holdRow(`select 1 from platform.customers where id = '${id}' for update;`);
    expect(await send(a, page)).toEqual({ ok: false, reason: "try_again" });
    await held.release();
    expect(await send(a, page)).toEqual({ ok: true });
  }, 40_000);
});

describe("pressed twice, or again after a lost answer", () => {
  it("one deletes, the other is told deleted; it was done once", async () => {
    const page = await shown(a, await person(a));
    const answers = await Promise.all([send(a, page), send(a, page)]);
    expect(answers).toContainEqual({ ok: true });
    expect(answers).toContainEqual({ ok: false, reason: "anonymised" });
    expect(deletes(page.id)).toBe("1");
  });

  it("answered by the database and lost on the way back: no answer, never that nothing was deleted; then deleted already", async () => {
    const page = await shown(a, await person(a));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const real = as(a.members.owner.db);
    const lossy = {
      rpc: async (...args: Parameters<Client["rpc"]>) => {
        await real.rpc(...args);
        return { data: null, error: { code: "", message: "TypeError: fetch failed" } };
      },
    } as unknown as Client;
    expect(await sendDelete(lossy, a.id, { customerId: page.id, expectedUpdatedAt: page.updatedAt, accepted: null })).toEqual({ ok: false, reason: "no_answer" });
    log.mockRestore();
    expect((await rowOf(page.id)).anonymised_at).not.toBeNull();
    expect(await send(a, page)).toEqual({ ok: false, reason: "anonymised" });
    expect(deletes(page.id)).toBe("1");
  });
});
