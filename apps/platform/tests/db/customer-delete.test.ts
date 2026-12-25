/**
 * Customer profiles, PR 5 (migration 20270101002900_platform_customer_delete):
 * platform.anonymise_customer(). The owner deletes a customer: every detail
 * but the name and the nationality goes, from the row and from the change
 * history; every order and amount stays (Mark, 23 Dec 2026).
 *
 * The history's guard is in customer-delete-history.test.ts, the races are in
 * customer-delete-races.test.ts. Shops, people and numbers are made up.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  callDelete,
  cardHold,
  deleteCustomer,
  deleteRequest,
  deleteSql,
  details,
  ERASED_KEYS,
  giveBackDeposit,
  giveOrder,
  historyOf,
  marked,
  numberOf,
  orderRows,
  pickedUp,
  returned,
  takeDeposit,
} from "./customer-delete";
import { baht, type Fields, mergeInto, person, rowOf, THAILAND } from "./customer-merge";
import { anonClient, createTenant, type Db, deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";
import { makeOrder, serverPays } from "./ledger";
import { outUntil, queueDue } from "./order-jobs";
import { answer, cancel, minutes, order, returnRental, revertReturn, service, stateOf, unarchiveOrder, vehicle } from "./order-status";
import { sendDueMessages } from "@/lib/outbox/sender";
import { databaseOutboxStore } from "@/lib/outbox/store";
import { FakeTransport } from "@/lib/outbox/transport";

const NOBODY = "00000000-0000-4000-8000-000000000000";
let a: TestTenant;
let b: TestTenant;

beforeAll(async () => {
  a = await createTenant("delete-a", THAILAND);
  b = await createTenant("delete-b");
}, 120_000);

afterAll(async () => {
  await deleteTenant(a);
  await deleteTenant(b);
}, 120_000);

const read = async (db: Db, fn: string, args: Fields): Promise<Fields> => {
  const { data, error } = await db.rpc(fn as never, args as never);
  if (error) throw new Error((error as { message: string }).message);
  return data as unknown as Fields;
};
/** Refused with `want`, and neither the row nor the history was written. */
async function refused(shop: TestTenant, id: string, want: Fields, more: Fields = {}) {
  const before = [await rowOf(id), historyOf(id)];
  expect(await deleteCustomer(shop, id, more)).toEqual({ ok: false, ...want });
  expect([await rowOf(id), historyOf(id)]).toEqual(before);
}
const one = (entry: Fields) => ({ count: 1, orders: [entry] });

// ================================================================ who may

describe("who may delete, and what is asked", () => {
  it("the shop's owner only; managers, staff, mechanics, drivers and the other shop's owner are refused 42501 role_not_allowed; the server and a visitor can't call it", async () => {
    for (const [shop, other] of [[a, b], [b, a]]) {
      const id = await person(shop);
      const before = await rowOf(id);
      const request = await deleteRequest(id);
      for (const db of [
        shop.members.manager.db, shop.members.staff.db, shop.members.mechanic.db, shop.members.driver.db,
        other.members.owner.db,
      ])
        expect((await callDelete(db, shop, request)).error).toMatchObject({ code: "42501", message: "role_not_allowed" });
      for (const db of [service, anonClient()])
        expect((await callDelete(db, shop, request)).error?.code).toBe("42501");
      expect(await rowOf(id)).toEqual(before);
      expect(await deleteCustomer(shop, id)).toEqual({ ok: true, id, files_left: 0 });
      expect((await rowOf(id)).anonymised_by).toBe(shop.members.owner.id);
    }
  });

  it("the role comes before the request: a manager's bad request is role_not_allowed", async () => {
    expect((await callDelete(a.members.manager.db, a, { nonsense: 1 })).error?.message).toBe("role_not_allowed");
  });

  it("a request that can't be read: 22023 invalid_request", async () => {
    const good = await deleteRequest(await person(a));
    const without = (key: string) => Object.fromEntries(Object.entries(good).filter(([k]) => k !== key));
    for (const bad of [
      null, [], "x", 5, {},
      { ...good, reason: "asked" },
      without("customer_id"), without("expected_updated_at"),
      { ...good, customer_id: "x" }, { ...good, customer_id: 5 }, { ...good, customer_id: null },
      { ...good, expected_updated_at: "yesterday-ish" }, { ...good, expected_updated_at: 1 },
      { ...good, expected_updated_at: null },
      { ...good, acknowledge_money: "yes" }, { ...good, acknowledge_money: null }, { ...good, acknowledge_money: 1 },
    ])
      expect((await callDelete(a.members.owner.db, a, bad)).error, JSON.stringify(bad)).toMatchObject({
        code: "22023",
        message: "invalid_request",
      });
  });
});

// ============================================================ the refusals

describe("what is refused, in this order, with nothing written", () => {
  it("not_found: nobody, and the other shop's customer", async () => {
    const theirs = await person(b);
    const before = await rowOf(theirs);
    for (const id of [theirs, NOBODY])
      expect(
        (await callDelete(a.members.owner.db, a, { customer_id: id, expected_updated_at: before.updated_at })).data,
      ).toEqual({ ok: false, reason: "not_found" });
    expect(await rowOf(theirs)).toEqual(before);
  });

  it("merged (with who it became) and anonymised, each before stale", async () => {
    const [keep, gone, erased] = [await person(a), await person(a), await person(a)];
    expect((await mergeInto(a, keep, gone)).ok).toBe(true);
    expect((await deleteCustomer(a, erased)).ok).toBe(true);
    const old = { expected_updated_at: "2020-01-01T00:00:00Z" };
    await refused(a, gone, { reason: "merged", merged_into: keep }, old);
    await refused(a, erased, { reason: "anonymised" }, old);
  });

  it("stale, before the orders are asked about; then has_open_orders", async () => {
    const id = await person(a);
    const draft = await makeOrder(a, "draft");
    giveOrder(draft, id);
    await refused(a, id, { reason: "stale" }, { expected_updated_at: "2020-01-01T00:00:00Z" });
    await refused(a, id, {
      reason: "has_open_orders",
      ...one({ id: draft, number: numberOf(draft), state: "draft" }),
    });
  });

  it("has_open_orders: draft, held, requested, reserved, picked up and mixed are open; returned, archived and canceled are not; the money tick changes nothing", async () => {
    const bike = async () => {
      const now = Date.now();
      return [{ product: (await vehicle(a)).id, from: minutes(60, now), to: minutes(600, now) }];
    };
    const mixed = async (id: string) => {
      const out = await pickedUp(a, id, undefined, 2);
      await answer(returnRental(a.members.staff.db, a, out.orderId, out.rentalIds[0]));
      return out.orderId;
    };
    const open: Record<string, (id: string) => Promise<string>> = {
      draft: async (id) => (await order(a, await bike(), { customer: id, action: "draft" })).orderId,
      new: async (id) => (await order(a, await bike(), { customer: id, action: "hold" })).orderId,
      requested: async (id) => {
        const made = await makeOrder(a, "requested");
        giveOrder(made, id);
        return made;
      },
      reserved: async (id) => (await order(a, await bike(), { customer: id })).orderId,
      picked_up: async (id) => (await pickedUp(a, id)).orderId,
      mixed,
    };
    for (const [state, make] of Object.entries(open)) {
      const id = await person(a);
      const made = await make(id);
      expect(stateOf(a, made)).toBe(state);
      await refused(
        a, id,
        { reason: "has_open_orders", ...one({ id: made, number: numberOf(made), state }) },
        { acknowledge_money: true },
      );
    }
    const id = await person(a);
    const archived = await makeOrder(a, "archived");
    giveOrder(archived, id);
    const canceled = await order(a, await bike(), { customer: id });
    await answer(cancel(a.members.staff.db, a, canceled.orderId, "shop", "shop_request"));
    const back = await returned(a, id);
    expect([archived, canceled.orderId, back.orderId].map((o) => stateOf(a, o))).toEqual(["archived", "canceled", "returned"]);
    expect(await deleteCustomer(a, id)).toEqual({ ok: true, id, files_left: 0 });
  });

  it("a state nobody knows yet, and none at all, are open", async () => {
    const id = await person(a);
    const made = await makeOrder(a, "archived");
    giveOrder(made, id);
    const claims = JSON.stringify({ sub: a.members.owner.id, role: "authenticated" });
    for (const state of ["'on_the_moon'", "null"]) {
      const { out, failed } = sql(`begin;
        create or replace function platform_private.order_state(p_tenant_id uuid, p_order_id uuid) returns text
          language sql stable security definer set search_path = '' as $f$ select ${state}::text $f$;
        select set_config('request.jwt.claims', '${claims}', true);
        select ${deleteSql(a, await deleteRequest(id))} ->> 'reason';
        rollback;`);
      expect(failed).toBe("");
      expect(out.split("\n")).toContain("has_open_orders");
    }
    expect((await deleteCustomer(a, id)).ok).toBe(true);
  });

  it("the lists: by order number, at most 50, with the full count beside them", async () => {
    const id = await person(a);
    sqlValue(`insert into platform.orders (tenant_id, number, code, customer_id, status, channel, mode, currency)
      select '${a.id}', 700000000 + 61 - g, platform_private.order_code(), '${id}', 'draft', 'walk_in', 'staff', 'THB'
      from generate_series(1, 60) g;`);
    const got = (await deleteCustomer(a, id)) as unknown as Fields & { orders: { number: number }[] };
    expect([got.reason, got.count]).toEqual(["has_open_orders", 60]);
    expect(got.orders.map((o) => o.number)).toEqual(Array.from({ length: 50 }, (_, i) => 700000001 + i));
  });
});

describe("expected_updated_at is a moment, to the microsecond", () => {
  /** A customer whose updated_at doesn't end in a whole millisecond. */
  async function exact() {
    const id = await person(a);
    while (!/\.\d{3}(?!000)\d{3}\+00:00$/.test((await rowOf(id)).updated_at.replace(/\.(\d+)\+/, (_, f: string) => `.${f.padEnd(6, "0")}+`)))
      await service.from("customers").update({ notes: `x ${Math.random()}` } as never).eq("id", id);
    return { id, at: (await rowOf(id)).updated_at };
  }

  it("the same moment written in another offset is the same copy", async () => {
    const { id, at } = await exact();
    const bangkok = sqlValue(`select to_char(timestamptz '${at}' at time zone 'Asia/Bangkok', 'YYYY-MM-DD"T"HH24:MI:SS.US') || '+07:00';`);
    expect(bangkok).not.toBe(at);
    expect(await deleteCustomer(a, id, { expected_updated_at: bangkok })).toEqual({ ok: true, id, files_left: 0 });
  });

  it("cut to milliseconds, as a JavaScript Date cuts it: stale, nothing written", async () => {
    const { id, at } = await exact();
    await refused(a, id, { reason: "stale" }, { expected_updated_at: new Date(at).toISOString() });
    expect(await deleteCustomer(a, id, { expected_updated_at: at })).toEqual({ ok: true, id, files_left: 0 });
  });
});

// ================================================================ the money

describe("money", () => {
  it("฿500 owed on A and a ฿3,000 deposit on B: deposit_held, then, given back, money_open with ฿500, then ok with the tick; every order row is byte for byte the same", async () => {
    const id = await person(a);
    const owed = await returned(a, id, baht(500));
    const other = await returned(a, id);
    const source = await takeDeposit(a, other.orderId, baht(3000));
    const deposit = {
      reason: "deposit_held",
      ...one({ id: other.orderId, number: numberOf(other.orderId), currency: "THB", deposit_held: baht(3000), holds_open: 0 }),
    };
    await refused(a, id, deposit);
    // The tick is for money owed, never for a deposit.
    await refused(a, id, deposit, { acknowledge_money: true });
    await giveBackDeposit(a, other.orderId, source, baht(3000));
    const money = {
      reason: "money_open",
      ...one({ id: owed.orderId, number: numberOf(owed.orderId), currency: "THB", owed: baht(500), credit: 0 }),
    };
    await refused(a, id, money);
    await refused(a, id, money, { acknowledge_money: false });
    const before = orderRows(a);
    expect(await deleteCustomer(a, id, { acknowledge_money: true })).toEqual({ ok: true, id, files_left: 0 });
    expect(orderRows(a)).toBe(before);
  });

  it("the same with a credit", async () => {
    const id = await person(a);
    const paid = await returned(a, id, baht(500));
    await serverPays(a, paid.orderId, baht(800));
    await refused(a, id, {
      reason: "money_open",
      ...one({ id: paid.orderId, number: numberOf(paid.orderId), currency: "THB", owed: 0, credit: baht(300) }),
    });
    const before = orderRows(a);
    expect(await deleteCustomer(a, id, { acknowledge_money: true })).toEqual({ ok: true, id, files_left: 0 });
    expect(orderRows(a)).toBe(before);
  });

  it("the same with a card hold: deposit_held until it is released", async () => {
    const id = await person(a);
    const held = await returned(a, id);
    const source = await cardHold(a, held.orderId, baht(3000));
    await refused(
      a, id,
      {
        reason: "deposit_held",
        ...one({ id: held.orderId, number: numberOf(held.orderId), currency: "THB", deposit_held: 0, holds_open: baht(3000) }),
      },
      { acknowledge_money: true },
    );
    await cardHold(a, held.orderId, baht(3000), source);
    expect(await deleteCustomer(a, id)).toEqual({ ok: true, id, files_left: 0 });
  });

  it("an old archived order counts too", async () => {
    const id = await person(a);
    const old = await returned(a, id, baht(500));
    sqlValue(`update platform.orders set status = 'archived', archived_at = '2020-02-01', created_at = '2020-01-01' where id = '${old.orderId}';`);
    expect(await deleteCustomer(a, id)).toMatchObject({ reason: "money_open", count: 1 });
  });
});

// ============================================================ what is erased

describe("what goes and what stays", () => {
  it("exactly the erased fields are cleared; every other column is as it was, archived_at only when it was empty", async () => {
    for (const archived_at of [null, "2026-01-05T00:00:00+00:00"]) {
      const id = await person(a, {
        ...details("7771", a.members.mechanic.id),
        do_not_rent_by: a.members.manager.id,
        created_by: a.members.staff.id,
        archived_at,
      });
      const before = await rowOf(id);
      const started = Date.now();
      expect(await deleteCustomer(a, id)).toEqual({ ok: true, id, files_left: 0 });
      const after = await rowOf(id);
      expect(after).toEqual({
        ...before,
        phone: null, email: null, line_id: null, local_address: null, notes: null, tags: [], language: null,
        marketplace_account_id: null,
        do_not_rent: false, do_not_rent_reason: null, do_not_rent_at: null, do_not_rent_by: null,
        anonymised_at: expect.any(String), anonymised_by: a.members.owner.id,
        archived_at: archived_at ?? expect.any(String),
        updated_at: expect.any(String),
      });
      expect(after.full_name).toBe("Name 7771");
      expect(after.nationality).toBe("SE");
      expect(Math.abs(Date.parse(after.anonymised_at as string) - started)).toBeLessThan(60_000);
    }
  });

  it("the name and the nationality are still on the order's page and in the order list, and the order is found by the name; the other details are not", async () => {
    const id = await person(a, { ...details("8882", a.members.driver.id), full_name: "Astrid Findable" });
    const { orderId } = await returned(a, id);
    expect((await deleteCustomer(a, id)).ok).toBe(true);
    const staff = a.members.staff.db;
    const view = await read(staff, "order_view", { p_tenant_id: a.id, p_order_id: orderId });
    expect(view.customer).toEqual({
      id, name: "Astrid Findable", nationality: "SE",
      phone: null, email: null, line_id: null, language: null, notes: null, completed_rentals: 1,
    });
    const list = await read(staff, "order_list", { p_tenant_id: a.id, p_filters: { q: "astrid find" } });
    expect(list.rows).toEqual([expect.objectContaining({ id: orderId, customer_name: "Astrid Findable" })]);
  });

  it("a pin: the customer is gone from the list, the search, the hint, the profile and its orders, and can't be picked for an order", async () => {
    const id = await person(a, { full_name: "Gone Gunnar", phone: "+66819990001" });
    expect((await deleteCustomer(a, id)).ok).toBe(true);
    const db = a.members.owner.db;
    for (const archived of ["no", "yes", "all"]) {
      const list = await read(db, "customer_list", { p_tenant_id: a.id, p_filters: { q: "Gone Gunnar", archived } });
      expect(list.rows, archived).toEqual([]);
    }
    expect(
      (await read(db, "customer_duplicates", { p_tenant_id: a.id, p_customer: { full_name: "Gone Gunnar", phone: "+66819990001" } })).rows,
    ).toEqual([]);
    const gone = { ok: false, reason: "anonymised" };
    expect(await read(db, "customer_view", { p_tenant_id: a.id, p_customer_id: id })).toEqual(gone);
    expect(await read(db, "customer_orders", { p_tenant_id: a.id, p_customer_id: id })).toEqual(gone);
    const now = Date.now();
    await expect(
      order(a, [{ product: (await vehicle(a)).id, from: minutes(60, now), to: minutes(600, now) }], { customer: id }),
    ).rejects.toThrow("customer_not_found");
  });

  it("the history: one event for the row and one 'anonymise', which says only whether money was acknowledged and how many merged customers went with it", async () => {
    const id = await person(a, details("9993", a.members.staff.id));
    expect((await deleteCustomer(a, id)).ok).toBe(true);
    const { data } = await service
      .from("audit_events").select("action, actor, before, after")
      .eq("entity", "customers").eq("entity_id", id).order("id");
    const [made, row, event, ...rest] = data as unknown as (Fields & { before: Fields; after: Fields })[];
    expect(rest).toEqual([]);
    const erased = Object.fromEntries(ERASED_KEYS.map((k) => [k, "erased"]));
    expect(made).toMatchObject({ action: "insert", after: { ...erased, full_name: "Name 9993", nationality: "SE", do_not_rent: true } });
    expect(row).toMatchObject({ action: "update", actor: a.members.owner.id, before: { ...erased, do_not_rent: true } });
    expect(row.after).toMatchObject({ ...Object.fromEntries(ERASED_KEYS.map((k) => [k, null])), tags: [], do_not_rent: false, anonymised_by: a.members.owner.id });
    expect(Object.keys(row.before)).not.toContain("full_name");
    expect(event).toEqual({
      action: "anonymise", actor: a.members.owner.id, before: null,
      after: { money_acknowledged: false, merged_customers: 0 },
    });
  });

  it("a chain of three merged, then deleted: no detail of any of them is left in a customer row or a history row, and all three names are still in the history; another customer's history is untouched", async () => {
    const marks = ["51011", "52022", "53033"];
    const ids: string[] = [];
    for (const [i, mark] of marks.entries())
      ids.push(
        await person(a, {
          ...details(mark, a.members.driver.id),
          ...(i ? { marketplace_account_id: null } : {}),
        }),
      );
    const [x, y, z] = ids;
    const other = await person(a, details("54044", a.members.manager.id));
    const others = historyOf(other);
    // Each was saved once more, so that before and after both hold details.
    for (const [i, id] of ids.entries()) {
      const saved = await service.from("customers").update({ notes: `Again ${marks[i]}`, tags: [`new ${marks[i]}`] } as never).eq("id", id);
      expect(saved.error).toBeNull();
    }
    expect((await mergeInto(a, y, x)).ok).toBe(true);
    expect((await mergeInto(a, z, y)).ok).toBe(true);
    const all = () => ids.map(historyOf).join("\n");
    for (const mark of marks) expect(all()).toContain(`Again ${mark}`);
    expect(all()).toContain(a.members.driver.id);

    expect(await deleteCustomer(a, z)).toEqual({ ok: true, id: z, files_left: 0 });
    const rows = JSON.stringify(await Promise.all(ids.map(rowOf)));
    const history = all();
    for (const mark of marks) {
      expect(history).toContain(`Name ${mark}`);
      // The mark is in every detail: the name is the only place left.
      expect(history.replaceAll(`Name ${mark}`, "")).not.toMatch(marked(mark));
      expect(rows.replaceAll(`Name ${mark}`, "")).not.toMatch(marked(mark));
    }
    expect(history + rows).not.toContain(a.members.driver.id);
    for (const word of ['"vip"', '"sv"']) expect(history + rows).not.toContain(word);
    expect(history).toContain('"merged_customers": 2');
    expect(historyOf(other)).toBe(others);
  });

  it("a history row that holds a plain phone, written by hand and not by the trigger, is erased too", async () => {
    const id = await person(a);
    sqlValue(`insert into platform.audit_events (tenant_id, entity, entity_id, action, actor, before, after)
      values ('${a.id}', 'customers', '${id}', 'update', '${a.members.owner.id}',
        '{"phone": "+66 81 77077", "full_name": "By Hand"}', '{"phone": "+66 81 88088", "full_name": "By Hand"}');`);
    for (const mark of ["77077", "88088"]) expect(historyOf(id)).toMatch(marked(mark));
    expect((await deleteCustomer(a, id)).ok).toBe(true);
    for (const mark of ["77077", "88088"]) expect(historyOf(id)).not.toMatch(marked(mark));
    expect(historyOf(id)).toContain('update {"phone": "erased", "full_name": "By Hand"} {"phone": "erased", "full_name": "By Hand"}');
  });

  it("one update per row: the customer once, each history row once (a second would check every key again, created_by included); the marker is left at 'done'", async () => {
    const [x, y] = [await person(a, details("61", a.members.staff.id)), await person(a, { notes: "y" })];
    expect((await mergeInto(a, y, x)).ok).toBe(true);
    const claims = JSON.stringify({ sub: a.members.owner.id, role: "authenticated" });
    const out = sqlValue(`begin;
      select set_config('request.jwt.claims', '${claims}', true);
      select ${deleteSql(a, await deleteRequest(y))} ->> 'ok';
      select relname || ' ' || n_tup_upd from pg_stat_xact_user_tables
      where schemaname = 'platform' and n_tup_upd > 0 order by 1;
      select current_setting('platform.erasing_customer');
      select count(*) from platform.audit_events where entity = 'customers' and entity_id in ('${x}', '${y}')
        and (before::text like '%"erased"%' or after::text like '%"erased"%');
      commit;`).split("\n");
    const [ok, audit, customers, marker, rows] = out.slice(2);
    expect([ok, customers, marker]).toEqual(["true", "customers 1", "done"]);
    expect(audit).toBe(`audit_events ${rows}`);
  });
});

// ================================================================ the email

// Every message to a customer is about rentals that are out, and a deleted
// customer has none: the sender ends it as expired before it looks for an
// address. Only a return undone after the delete (a known limit) makes the
// message worth sending again: then there is no address.
it.each([
  ["the rental is back: expired", false],
  ["the return is undone after the delete: failed, no_address, with no retry", true],
])("a message that waits is never sent: %s", async (_, undone) => {
  const id = await person(a, { email: "waiting@example.test", language: "en" });
  const end = new Date(Date.now() + 5 * 60_000);
  const out = await outUntil(a, end, id);
  const later = new Date(end.getTime() + 60_000);
  expect((await queueDue(a, later)).ran).toBe(true);
  // Only this customer's message is looked at.
  sqlValue(`delete from platform.notification_outbox where tenant_id = '${a.id}' and customer_id is distinct from '${id}';`);
  expect((await answer(returnRental(a.members.staff.db, a, out.orderId, out.rentalIds[0]))).ok).toBe(true);
  const message = () =>
    sqlValue(`select string_agg(status || ' ' || attempts || ' ' || coalesce(last_error, '-'), ',') from platform.notification_outbox where customer_id = '${id}';`);
  expect(message()).toBe("queued 0 -");
  expect((await deleteCustomer(a, id, { acknowledge_money: true })).ok).toBe(true);
  expect(message()).toBe("queued 0 -");
  if (undone) {
    const reverted = await answer(revertReturn(a.members.manager.db, a, out.orderId, out.rentalIds[0]));
    expect(reverted.ok, JSON.stringify(reverted)).toBe(true);
  }
  const transport = new FakeTransport();
  const run = (now: Date) =>
    sendDueMessages({
      config: { enabled: true, from: "Mango Works <sender@example.test>", environment: "test" },
      store: databaseOutboxStore(), transport, now: () => now, tenantId: a.id,
    });
  expect(await run(new Date(later.getTime() + 60_000))).toMatchObject(
    undone ? { failed: 1, expired: 0, sent: 0, retried: 0 } : { failed: 0, expired: 1, sent: 0, retried: 0 },
  );
  const ended = message();
  expect(ended).toMatch(undone ? /^failed 1 no_address/ : /^expired 0 /);
  expect(await run(new Date(later.getTime() + 3_600_000))).toMatchObject({ failed: 0, expired: 0, sent: 0, retried: 0 });
  expect(message()).toBe(ended);
  expect(transport.attempts).toBe(0);
});

it("a pin, a known limit: an archived order of a deleted customer can be unarchived and take a deposit, long after; it can be given back there, and the customer stays deleted", async () => {
  const id = await person(a, details("7117", a.members.staff.id));
  const old = await returned(a, id);
  sqlValue(`update platform.orders set status = 'archived', archived_at = now() where id = '${old.orderId}';`);
  expect((await deleteCustomer(a, id)).ok).toBe(true);
  const row = await rowOf(id);
  const history = historyOf(id);
  expect(await answer(unarchiveOrder(a.members.manager.db, a, old.orderId))).toMatchObject({ ok: true, state: "returned" });
  const source = await takeDeposit(a, old.orderId, baht(3000));
  const held = () =>
    sqlValue(`select deposit_held from platform_private.customer_order_money('${a.id}', '${id}') where order_id = '${old.orderId}';`);
  expect(held()).toBe(String(baht(3000)));
  await giveBackDeposit(a, old.orderId, source, baht(3000));
  expect(held()).toBe("0");
  expect([await rowOf(id), historyOf(id)]).toEqual([row, history]);
});

it("a customer with 2,000 finished orders, each charged and paid, in under 6 seconds", async () => {
  const id = await person(a, { ...details("2000", a.members.manager.id), marketplace_account_id: null });
  sqlValue(`begin;
    create temp table o on commit drop as select gen_random_uuid() as id, gen_random_uuid() as charge, gen_random_uuid() as payment, g from generate_series(1, 2000) g;
    insert into platform.orders (id, tenant_id, number, code, customer_id, status, channel, mode, currency, archived_at)
      select id, '${a.id}', 800000000 + g,
        (select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', ((g / (32 ^ k)::int) % 32) + 1, 1), '' order by k desc) from generate_series(0, 5) k),
        '${id}', case when g % 2 = 0 then 'archived' else 'canceled' end, 'walk_in', 'staff', 'THB',
        case when g % 2 = 0 then now() end from o;
    set local session_replication_role = replica;
    insert into platform.order_charges (id, tenant_id, order_id, kind, currency, priced_at, total, tax_total, deposit, snapshot, status, batch)
      select charge, '${a.id}', id, 'booking', 'THB', now(), 1000, 0, 0, '{}', 'open', 1 from o;
    insert into platform.payments (id, tenant_id, order_id, kind, method, amount, currency, source, received_at)
      select payment, '${a.id}', id, 'payment', 'cash', 1000, 'THB', 'system', now() from o;
    insert into platform.payment_allocations (tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups)
      select '${a.id}', id, payment, charge, 1000, 'receipt', '[]' from o;
    commit;`);
  const request = await deleteRequest(id);
  const started = performance.now();
  const done = await callDelete(a.members.owner.db, a, request);
  const took = performance.now() - started;
  console.log(`delete of a customer with 2,000 orders: ${Math.round(took)} ms`);
  expect(done).toEqual({ error: null, data: { ok: true, id, files_left: 0 } });
  expect(took).toBeLessThan(6_000);
}, 60_000);
