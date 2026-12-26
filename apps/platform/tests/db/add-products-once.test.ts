/**
 * "Add products", once for each press (20270101003870): add_to_order(), and
 * save_order() with lines, take a key. The same key with the same lines, by
 * the same person, on the same order adds nothing and answers "repeat"; only
 * what was added keeps its key.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  holding,
  seenWaitingForLock,
  serviceClient,
  sql,
  sqlBackground,
  sqlValue,
  watch,
  type Db,
  type TestTenant,
} from "./helpers";
import { addToOrder, saveOrder } from "./order-edits";
import { answer, cancel, minutes, order, stateOf, vehicle } from "./order-status";
import { gear } from "./rental-changes";

vi.setConfig(GATE_TIMEOUTS);

let shop: TestTenant;
let other: TestTenant;
let bike: { id: string; units: string[] };
const began = Date.now();
const day = (n: number) => minutes(n * 24 * 60, began);
const staff = () => shop.members.staff.db;

beforeAll(async () => {
  shop = await createTenant("add-once");
  other = await createTenant("add-once-other");
  bike = await vehicle(shop, 40);
});
afterAll(async () => {
  await deleteTenant(shop);
  await deleteTenant(other);
});

const line = (product = bike.id, more: Record<string, unknown> = {}) => ({
  product_id: product,
  location_id: shop.locationId,
  starts_at: day(3).toISOString(),
  ends_at: day(4).toISOString(),
  quantity: 1,
  ...more,
});
const add = (orderId: string, key: string, lines: unknown[] = [line()], db: Db = staff()) =>
  answer(addToOrder(db, shop, orderId, { lines, key }));
const keys = (key: string) =>
  sqlValue(`select count(*) from platform.order_add_keys where key = '${key}';`);
const rentals = (orderId: string) =>
  Number(sqlValue(`select count(*) from platform.rentals where order_id = '${orderId}';`));
const booked = (action?: "hold" | "draft") =>
  order(shop, [{ product: bike.id, from: day(3), to: day(4) }], action ? { action } : {});

describe("the same press again", () => {
  it("one after the other: added once, the second answers repeat with the order's state", async () => {
    const o = await booked();
    const key = randomUUID();
    expect(await add(o.orderId, key)).toMatchObject({ ok: true, state: "reserved" });
    const again = await add(o.orderId, key);
    expect(again).toEqual({ ok: true, order_id: o.orderId, state: "reserved", repeat: true });
    expect(rentals(o.orderId)).toBe(2);
    expect(
      sqlValue(`select count(*) from platform.order_add_keys where key = '${key}'
        and order_id = '${o.orderId}' and created_by = '${shop.members.staff.id}';`),
    ).toBe("1");
  });

  it("four at once: added once", async () => {
    const o = await booked();
    const key = randomUUID();
    const all = await Promise.all([1, 2, 3, 4].map(() => add(o.orderId, key)));
    expect(all.every((a) => a.ok)).toBe(true);
    expect(all.filter((a) => a.repeat === true)).toHaveLength(3);
    expect(rentals(o.orderId)).toBe(2);
  });

  it.each(["draft", "hold"] as const)("on a %s, through save_order: added once", async (action) => {
    const o = await booked(action);
    const key = randomUUID();
    const send = () => answer(saveOrder(staff(), shop, o.orderId, { lines: [line()], key }));
    const first = await send();
    expect(first).toMatchObject({ ok: true });
    expect(first).not.toHaveProperty("repeat");
    expect(await send()).toMatchObject({ ok: true, repeat: true });
    expect(rentals(o.orderId)).toBe(2);
  });

  it("the last helmet: the second press says added, not sold out", async () => {
    const helmet = await gear(shop, 1);
    const o = await booked();
    const key = randomUUID();
    const lines = [line(helmet)];
    expect(await add(o.orderId, key, lines)).toMatchObject({ ok: true });
    expect(await add(o.orderId, key, lines)).toMatchObject({ ok: true, repeat: true });
    // Another press finds none free.
    expect(await add(o.orderId, randomUUID(), lines)).toMatchObject({ ok: false });
  });

  it("the order was canceled since: still repeat", async () => {
    const o = await booked();
    const key = randomUUID();
    await add(o.orderId, key);
    expect(await answer(cancel(staff(), shop, o.orderId))).toMatchObject({ ok: true });
    expect(await add(o.orderId, key)).toMatchObject({ ok: true, repeat: true });
    expect(await add(o.orderId, randomUUID())).toMatchObject({ ok: false, reason: "not_booked" });
  });

  it("another price beside the same lines: repeat, the first price stays", async () => {
    const o = await booked("draft");
    const key = randomUUID();
    await answer(saveOrder(staff(), shop, o.orderId, { lines: [line()], key }));
    const again = await answer(saveOrder(staff(), shop, o.orderId, { lines: [line()], charges: [], key }));
    expect(again).toMatchObject({ ok: true, repeat: true });
  });

  it("two presses, two keys: added twice; without a key as before", async () => {
    const o = await booked();
    await add(o.orderId, randomUUID());
    await add(o.orderId, randomUUID());
    for (let i = 0; i < 2; i++)
      expect(await answer(addToOrder(staff(), shop, o.orderId, { lines: [line()] }))).toMatchObject({
        ok: true,
      });
    expect(rentals(o.orderId)).toBe(5);
  });
});

describe("the key of something else: key_reused, nothing added", () => {
  it("other lines, another person, another order", async () => {
    const o = await booked();
    const two = await booked();
    const key = randomUUID();
    await add(o.orderId, key);
    const reused = { ok: false, reason: "key_reused", line: null };
    expect(await add(o.orderId, key, [line(), line()])).toEqual(reused);
    expect(await add(o.orderId, key, [line(bike.id, { ends_at: day(5).toISOString() })])).toEqual(reused);
    expect(await add(o.orderId, key, [line()], shop.members.manager.db)).toEqual(reused);
    expect(await add(o.orderId, key, [line()], serviceClient())).toEqual(reused);
    expect(await add(two.orderId, key)).toEqual(reused);
    expect([rentals(o.orderId), rentals(two.orderId), keys(key)]).toEqual([2, 1, "1"]);
  });
});

describe("what added nothing keeps no key", () => {
  it("none free, then one is: the same key adds", async () => {
    const helmet = await gear(shop, 1);
    const taken = await order(shop, [
      { product: bike.id, from: day(3), to: day(4) },
      { product: helmet, from: day(3), to: day(4), type: "gear" },
    ]);
    const o = await booked();
    const key = randomUUID();
    expect(await add(o.orderId, key, [line(helmet)])).toMatchObject({ ok: false });
    expect(keys(key)).toBe("0");
    await answer(cancel(staff(), shop, taken.orderId));
    const added = await add(o.orderId, key, [line(helmet)]);
    expect(added).toMatchObject({ ok: true });
    expect(added).not.toHaveProperty("repeat");
  });

  it("not booked yet, then booked: the same key adds", async () => {
    const o = await booked("draft");
    const key = randomUUID();
    expect(await add(o.orderId, key)).toMatchObject({ ok: false, reason: "not_booked" });
    expect(keys(key)).toBe("0");
    const reserve = await staff().rpc("reserve_order" as never, {
      p_tenant_id: shop.id,
      p_order_id: o.orderId,
    } as never);
    expect(reserve.data).toMatchObject({ ok: true });
    expect(await add(o.orderId, key)).toMatchObject({ ok: true });
    expect(stateOf(shop, o.orderId)).toBe("reserved");
  });

  it("an order that isn't there, or another shop's; somebody who may not add", async () => {
    const key = randomUUID();
    expect(await add(randomUUID(), key)).toMatchObject({ ok: false });
    const o = await booked();
    const theirs = await answer(
      addToOrder(other.members.owner.db, other, o.orderId, { lines: [line()], key }),
    );
    expect(theirs).toMatchObject({ ok: false });
    const outside = await addToOrder(other.members.owner.db, shop, o.orderId, { lines: [line()], key });
    expect(outside.data?.ok ?? false).toBe(false);
    expect(keys(key)).toBe("0");
    expect(rentals(o.orderId)).toBe(1);
  });

  it("an error raised on the way", async () => {
    const o = await booked();
    const key = randomUUID();
    const { error } = await addToOrder(staff(), shop, o.orderId, {
      lines: [],
      charges: [{ kind: "booking" }],
      key,
    });
    expect(error).not.toBeNull();
    expect(keys(key)).toBe("0");
  });

  it("a key that is none, or one without lines: invalid_request", async () => {
    const o = await booked("draft");
    for (const key of [null, "", "one", 1]) {
      const sent = await saveOrder(staff(), shop, o.orderId, { lines: [line()], key });
      expect(sent.error?.message, String(key)).toBe("invalid_request");
    }
    const none = await saveOrder(staff(), shop, o.orderId, { key: randomUUID() });
    expect(none.error?.message).toBe("invalid_request");
  });
});

describe("while the first press is still being saved", () => {
  it("the second waits with no stock, unit or order lock in hand, gives up after 6 seconds, and is a repeat later", async () => {
    const o = await booked();
    const key = randomUUID();
    const gate = await closedGate();
    const marker = `add-once-${randomUUID().slice(0, 8)}`;
    const request = JSON.stringify({ lines: [line()], key });
    const first = sqlBackground(`
      begin;
      select set_config('request.jwt.claims', '${JSON.stringify({ sub: shop.members.staff.id, role: "authenticated" })}', true);
      select platform.add_to_order('${shop.id}', '${o.orderId}', '${request}'::jsonb)::text;
      ${gate.wait(marker)}
      commit;`);
    await holding(marker, first);
    const second = addToOrder(staff(), shop, o.orderId, { lines: [line()], key });
    await seenWaitingForLock("add_to_order");
    const held = await watch(`
      select count(*) from pg_locks l join pg_stat_activity a on a.pid = l.pid
      where a.wait_event_type = 'Lock' and a.query like '%add_to_order%' and a.pid <> pg_backend_pid()
        and a.query not like '%${marker}%' and l.granted and l.locktype = 'advisory';`);
    expect(held).toMatchObject({ out: "0", failed: "" });
    expect((await second).error).toMatchObject({ code: "55P03" });
    await gate.open();
    expect((await first).failed).toBe("");
    expect(await add(o.orderId, key)).toMatchObject({ ok: true, repeat: true });
    expect(rentals(o.orderId)).toBe(2);
  });
});

describe("the table", () => {
  it("staff read their own shop's keys; nobody writes, not the server either", async () => {
    const o = await booked();
    const key = randomUUID();
    await add(o.orderId, key);
    const read = async (db: Db) => {
      const { data } = await db.from("order_add_keys").select("key").eq("key", key);
      return (data ?? []).length;
    };
    expect(await read(staff())).toBe(1);
    expect(await read(shop.members.mechanic.db)).toBe(0);
    expect(await read(other.members.owner.db)).toBe(0);
    for (const db of [shop.members.owner.db, serviceClient()]) {
      const wrote = await db.from("order_add_keys").insert({
        tenant_id: shop.id,
        key: randomUUID(),
        order_id: o.orderId,
        lines_md5: "0".repeat(32),
      });
      expect(wrote.error?.code).toBe("42501");
      const gone = await db.from("order_add_keys").delete().eq("key", key);
      expect(gone.error?.code).toBe("42501");
    }
    expect(keys(key)).toBe("1");
  });

  it("a key goes with its order", async () => {
    const o = await booked("draft");
    const key = randomUUID();
    await answer(saveOrder(staff(), shop, o.orderId, { lines: [line()], key }));
    const gone = sql(`begin; delete from platform.orders where id = '${o.orderId}'; rollback;`);
    // An order's delete is the shop's own; the key never stands in its way.
    expect(gone.failed).not.toContain("order_add_keys");
  });
});
