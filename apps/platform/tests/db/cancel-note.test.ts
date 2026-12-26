/**
 * "Reason, if you want to give one": orders.cancel_note, written by
 * cancel_order() with the cancel, emptied by restore_order()
 * (migration platform_cancel_note).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";
import { makeOrder } from "./ledger";
import { salesShop } from "./sales";

let shop: TestTenant;
let other: TestTenant;
beforeAll(async () => {
  shop = await salesShop("cancel-note");
  other = await salesShop("cancel-note-2");
}, 60_000);
afterAll(async () => {
  await deleteTenant(shop);
  await deleteTenant(other);
});

type Role = keyof TestTenant["members"];
const call = async (fn: "cancel_order" | "restore_order", order: string, more = {}, role: Role = "staff") =>
  shop.members[role].db.rpc(fn as never, { p_tenant_id: shop.id, p_order_id: order, ...more } as never) as unknown as
    Promise<{ data: { ok: boolean; reason?: string } | null; error: { code: string } | null }>;
const cancel = async (order: string, note?: string | null) => {
  const { data, error } = await call("cancel_order", order, note === undefined ? {} : { p_cancel_note: note });
  expect(error).toBeNull();
  return data;
};
const stored = (order: string) =>
  JSON.parse(
    sqlValue(
      `select jsonb_build_object('status', status, 'by', cancelled_by, 'reason', cancel_reason, 'note', cancel_note)
       from platform.orders where id = '${order}';`,
    ),
  );
const canceled = (note: string | null) => ({ status: "canceled", by: "shop", reason: "shop_request", note });

describe("the reason of a cancel, in the shop's own words", () => {
  it("is stored with the cancel as typed, without the spaces around it; Thai and lines too", async () => {
    const order = await makeOrder(shop);
    expect(await cancel(order, "  Flight moved\nย้ายเที่ยวบิน \n")).toMatchObject({ ok: true });
    expect(stored(order)).toEqual(canceled("Flight moved\nย้ายเที่ยวบิน"));
  });

  it("is never required: left out, null and blank are none", async () => {
    for (const note of [undefined, null, "", " \n "]) {
      const order = await makeOrder(shop);
      expect(await cancel(order, note)).toMatchObject({ ok: true });
      expect(stored(order)).toEqual(canceled(null));
    }
  });

  it("the app of before still cancels, with its four parameters", async () => {
    const order = await makeOrder(shop);
    const { data } = await call("cancel_order", order, { p_cancelled_by: "customer", p_cancel_reason: "no_show" });
    expect(data).toMatchObject({ ok: true });
    expect(stored(order)).toEqual({ status: "canceled", by: "customer", reason: "no_show", note: null });
  });

  it("500 characters fit; 501 are refused and nothing is canceled", async () => {
    const order = await makeOrder(shop);
    const { error } = await call("cancel_order", order, { p_cancel_note: "ก".repeat(501) });
    expect(error?.code).toBe("22023");
    expect(stored(order)).toMatchObject({ note: null });
    expect(stored(order).status).not.toBe("canceled");
    expect(await cancel(order, "ก".repeat(500))).toMatchObject({ ok: true });
    expect(stored(order).note).toHaveLength(500);
    expect(
      sql(`update platform.orders set cancel_note = repeat('x', 501) where id = '${order}';`).failed,
    ).toContain("orders_cancel_note_check");
  });

  it("a press sent again keeps the first reason", async () => {
    const order = await makeOrder(shop);
    await cancel(order, "Flight moved");
    expect(await cancel(order, "Something else")).toMatchObject({ ok: true });
    expect(stored(order)).toEqual(canceled("Flight moved"));
  });

  it("Restore empties it, and the next cancel starts without one", async () => {
    const order = await makeOrder(shop);
    await cancel(order, "Flight moved");
    expect((await call("restore_order", order)).data).toMatchObject({ ok: true });
    expect(stored(order)).toEqual({ status: "draft", by: null, reason: null, note: null });
    await cancel(order);
    expect(stored(order)).toEqual(canceled(null));
  });

  it("is read by whoever reads the order: owner, manager, staff; not a mechanic, a driver or another shop", async () => {
    const order = await makeOrder(shop);
    await cancel(order, "Flight moved");
    const read = async (db: TestTenant["members"]["owner"]["db"]) => {
      const { data, error } = await db.from("orders").select("cancel_note").eq("id", order);
      expect(error).toBeNull();
      return data;
    };
    for (const role of ["owner", "manager", "staff"] as const)
      expect(await read(shop.members[role].db), role).toEqual([{ cancel_note: "Flight moved" }]);
    for (const role of ["mechanic", "driver"] as const)
      expect(await read(shop.members[role].db), role).toEqual([]);
    expect(await read(other.members.owner.db)).toEqual([]);
    // A mechanic cancels nothing either.
    const kept = await makeOrder(shop);
    expect((await call("cancel_order", kept, { p_cancel_note: "x" }, "mechanic")).data).toMatchObject({ ok: false, reason: "not_allowed" });
  });

  it("there is one cancel_order, and no function hands the note out", () => {
    expect(
      sqlValue(`select string_agg(p.oid::regprocedure::text, ',') from pg_proc p
        where p.pronamespace = 'platform'::regnamespace and p.proname = 'cancel_order';`),
    ).toBe("platform.cancel_order(uuid,uuid,text,text,text)");
    expect(
      sqlValue(`select string_agg(p.proname, ',' order by p.proname) from pg_proc p
        join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('platform', 'platform_private', 'public') and p.prosrc like '%cancel_note%';`),
    // reserve_core() empties it when it restores a booking (20270101004030).
    ).toBe("cancel_order,reserve_core,restore_order");
  });
});
