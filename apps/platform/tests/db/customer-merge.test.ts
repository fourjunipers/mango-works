/**
 * Customer profiles, PR 4 (migration 20270101002700_platform_customer_merge):
 * platform.merge_customers(), and the three guards that refuse a merged or
 * deleted customer on a new order, a new rental and a new coupon use.
 *
 * Nothing sets anonymised_at before PR 5, so "customer_anonymised" is proven
 * on rows the server writes by hand. The races are in
 * customer-merge-races.test.ts and customer-merge-coupon-races.test.ts.
 *
 * Shops, people, phone numbers and addresses are made up.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  acceptCoupons,
  baht,
  callMerge,
  customerOf,
  type Fields,
  mergeInto,
  mergeRequest,
  mergeSql,
  moneyRows,
  onceEach,
  ordersOf,
  person,
  rowOf,
  THAILAND,
  usesOf,
} from "./customer-merge";
import {
  anonClient,
  createTenant,
  deleteTenant,
  serviceClient,
  sql,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { asStaff, makeOrder, money, serverPays, taken } from "./ledger";
import { addToOrder, saveOrder } from "./order-edits";
import {
  answer,
  cancel,
  minutes,
  order,
  pickUp,
  returnRental,
  statusOf,
  unarchiveOrder,
  vehicle,
} from "./order-status";

const service = serviceClient();
const NOBODY = "00000000-0000-4000-8000-000000000000";
let a: TestTenant;
let b: TestTenant;

beforeAll(async () => {
  a = await createTenant("merge-a", THAILAND);
  b = await createTenant("merge-b");
  await acceptCoupons(a);
}, 120_000);

afterAll(async () => {
  await deleteTenant(a);
  await deleteTenant(b);
}, 120_000);

type Event = { action: string; actor: string | null; before: Fields | null; after: Fields | null };
async function eventsOf(customerId: string): Promise<Event[]> {
  const { data, error } = await service
    .from("audit_events")
    .select("action, actor, before, after")
    .eq("entity", "customers")
    .eq("entity_id", customerId)
    .order("id");
  if (error) throw new Error(error.message);
  return data as unknown as Event[];
}

/** Anonymised by hand, as PR 5's function will leave a row. */
const anonymise = (id: string) =>
  sqlValue(
    `update platform.customers set full_name = 'Deleted customer', anonymised_at = now(), archived_at = coalesce(archived_at, now()) where id = '${id}';`,
  );

const oneBike = async (shop: TestTenant, customer: string | null, action: "draft" | "hold" | "reserve") => {
  const bike = await vehicle(shop);
  const now = Date.now();
  return order(shop, [{ product: bike.id, from: minutes(60, now), to: minutes(600, now) }], { action, customer });
};

/** A direct write by the server: its error's code and message, or "written". */
const direct = async (write: PromiseLike<{ error: { code?: string; message?: string } | null }>) => {
  const { error } = await write;
  return error ? `${error.code} ${error.message}` : "written";
};

// ================================================================ who may

describe("who may merge", () => {
  it("owners and managers of the shop; staff, mechanics and drivers, and the owner of another shop, are refused 42501 with nothing written; the server and a visitor can't call it", async () => {
    for (const role of ["owner", "manager"] as const) {
      for (const shop of [a, b]) {
        const [keep, merge] = [await person(shop), await person(shop)];
        expect(await mergeInto(shop, keep, merge, {}, shop.members[role].db)).toMatchObject({
          ok: true,
          id: keep,
          orders_moved: 0,
        });
        expect((await rowOf(merge)).merged_by).toBe(shop.members[role].id);
      }
    }
    const [keep, merge] = [await person(a), await person(a)];
    const request = await mergeRequest(keep, merge);
    const before = [await rowOf(keep), await rowOf(merge)];
    for (const db of [
      a.members.staff.db,
      a.members.mechanic.db,
      a.members.driver.db,
      b.members.owner.db,
      b.members.manager.db,
    ]) {
      expect((await callMerge(db, a, request)).error).toMatchObject({
        code: "42501",
        message: "role_not_allowed",
      });
    }
    for (const db of [service, anonClient()])
      expect((await callMerge(db, a, request)).error?.code).toBe("42501");
    expect([await rowOf(keep), await rowOf(merge)]).toEqual(before);
  });

  it("another shop's customer, on either side, is not_found, as one that was never there; nothing is written", async () => {
    const mine = await person(a);
    const theirs = await person(b);
    const before = [await rowOf(mine), await rowOf(theirs)];
    expect(await mergeInto(a, mine, theirs)).toEqual({ ok: false, reason: "not_found", customer_id: theirs });
    expect(await mergeInto(a, theirs, mine)).toEqual({ ok: false, reason: "not_found", customer_id: theirs });
    const at = (await rowOf(mine)).updated_at;
    const made = { keep_id: mine, merge_id: NOBODY, keep_updated_at: at, merge_updated_at: at };
    expect((await callMerge(a.members.owner.db, a, made)).data).toEqual({
      ok: false,
      reason: "not_found",
      customer_id: NOBODY,
    });
    expect([await rowOf(mine), await rowOf(theirs)]).toEqual(before);
  });
});

// ============================================================ the answers

describe("what is refused, in this order, with nothing written", () => {
  it("a request that can't be read is raised: 22023 invalid_request", async () => {
    const good = await mergeRequest(await person(a), await person(a));
    const without = (key: string) => Object.fromEntries(Object.entries(good).filter(([k]) => k !== key));
    for (const bad of [
      null,
      [],
      "x",
      { ...good, shoe_size: 42 },
      without("keep_id"),
      without("merge_id"),
      without("keep_updated_at"),
      without("merge_updated_at"),
      { ...good, keep_id: "x" },
      { ...good, merge_id: 5 },
      { ...good, merge_id: null },
      { ...good, keep_updated_at: "yesterday-ish" },
      { ...good, merge_updated_at: 1 },
      { ...good, accept_lost: "yes" },
      { ...good, accept_lost: null },
    ])
      expect((await callMerge(a.members.owner.db, a, bad)).error, JSON.stringify(bad)).toMatchObject({
        code: "22023",
        message: "invalid_request",
      });
  });

  it("same_customer", async () => {
    const one = await person(a);
    expect(await mergeInto(a, one, one)).toEqual({ ok: false, reason: "same_customer" });
    // However the id is written.
    expect(await mergeInto(a, one, one, { keep_id: one.toUpperCase() })).toEqual({
      ok: false,
      reason: "same_customer",
    });
  });

  it("merged (with who it became), before anonymised, before stale; each names the customer", async () => {
    const [keep, gone, other, erased] = [await person(a), await person(a), await person(a), await person(a)];
    expect((await mergeInto(a, keep, gone)).ok).toBe(true);
    anonymise(erased);
    const old = { keep_updated_at: "2020-01-01T00:00:00Z", merge_updated_at: "2020-01-01T00:00:00Z" };
    const merged = { ok: false, reason: "merged", customer_id: gone, merged_into: keep };
    expect(await mergeInto(a, other, gone, old)).toEqual(merged);
    expect(await mergeInto(a, gone, other, old)).toEqual(merged);
    expect(await mergeInto(a, erased, gone, old)).toEqual(merged);
    const anonymised = { ok: false, reason: "anonymised", customer_id: erased };
    expect(await mergeInto(a, other, erased, old)).toEqual(anonymised);
    expect(await mergeInto(a, erased, other, old)).toEqual(anonymised);
    expect(await mergeInto(a, other, keep, { keep_updated_at: old.keep_updated_at })).toEqual({
      ok: false,
      reason: "stale",
      customer_id: other,
    });
    expect(await mergeInto(a, other, keep, { merge_updated_at: old.merge_updated_at })).toEqual({
      ok: false,
      reason: "stale",
      customer_id: keep,
    });
  });

  it("two_accounts, notes_too_long, reason_too_long, too_many_tags, details_lost: each first of those after it, and its limit is exact", async () => {
    const tags = (from: number, n: number) => Array.from({ length: n }, (_, i) => `tag ${from + i}`);
    const flag = (reason: string) => ({
      do_not_rent: true,
      do_not_rent_reason: reason,
      do_not_rent_at: "2026-01-01T00:00:00Z",
    });
    // Everything wrong at once; then one thing after the other put right.
    // Notes are joined by an empty line (2 characters), reasons by " / " (3).
    const keepFields: Fields = {
      marketplace_account_id: a.members.staff.id,
      notes: "k".repeat(2000),
      ...flag("k".repeat(250)),
      tags: tags(0, 11),
    };
    const mergeFields: Fields = {
      marketplace_account_id: a.members.driver.id,
      notes: "m".repeat(1999),
      ...flag("m".repeat(248)),
      tags: tags(10, 11),
    };
    const keep = await person(a, keepFields);
    const merge = await person(a, mergeFields);
    const put = async (fields: Fields) => {
      const { error } = await service.from("customers").update(fields as never).eq("id", merge);
      if (error) throw new Error(error.message);
    };
    const refused = async (reason: string, more: Fields = {}) => {
      const before = [await rowOf(keep), await rowOf(merge)];
      expect(await mergeInto(a, keep, merge, { accept_lost: false })).toEqual({ ok: false, reason, ...more });
      expect([await rowOf(keep), await rowOf(merge)]).toEqual(before);
    };
    await refused("two_accounts");
    await put({ marketplace_account_id: null });
    await refused("notes_too_long");
    await put({ notes: "m".repeat(1998) });
    await refused("reason_too_long");
    await put({ do_not_rent_reason: "m".repeat(247) });
    // 11 and 11 with one in common are 21.
    await refused("too_many_tags");
    await put({ tags: tags(9, 11) });
    await refused("details_lost", { fields: ["full_name"] });
    expect((await mergeInto(a, keep, merge)).ok).toBe(true);
    expect(await rowOf(keep)).toMatchObject({
      notes: `${"k".repeat(2000)}\n\n${"m".repeat(1998)}`,
      do_not_rent_reason: `${"k".repeat(250)} / ${"m".repeat(247)}`,
      tags: tags(0, 20),
      marketplace_account_id: a.members.staff.id,
    });
  });

  it("details_lost names all seven that differ, never a value; one the kept customer lacks, or both have alike, is not lost", async () => {
    const seven: Fields = {
      full_name: "Jon Smith",
      phone: "089 111 2222",
      email: "jon@example.test",
      line_id: "jon.line",
      nationality: "SE",
      language: "sv",
      local_address: "Sea View Hotel, room 9",
    };
    const keep = await person(a, {
      full_name: "John Smith",
      phone: "081 000 0000",
      email: "john@example.test",
      line_id: "john.line",
      nationality: "GB",
      language: "en",
      local_address: "Hill House",
    });
    const all = await mergeInto(a, keep, await person(a, seven), { accept_lost: false });
    expect(all).toEqual({ ok: false, reason: "details_lost", fields: Object.keys(seven) });
    // Left out, accept_lost is "no".
    const request = await mergeRequest(keep, await person(a, seven));
    delete request.accept_lost;
    expect((await callMerge(a.members.owner.db, a, request)).data?.reason).toBe("details_lost");

    const bare = await person(a, { full_name: "Jon Smith", email: "JON@example.test" });
    expect((await mergeInto(a, bare, await person(a, seven), { accept_lost: false })).ok).toBe(true);
    expect(await rowOf(bare)).toMatchObject({ ...seven, email: "JON@example.test" });
  });
});

// ============================================================ the two rows

describe("what the two customers become", () => {
  it("the kept one's own details stay and its empty ones are filled; the other is emptied, archived, and names who kept it, when and by whom", async () => {
    const keep = await person(a, { full_name: "Anna Berg", phone: "081 1", tags: ["vip", "long stay"], notes: "Kept note" });
    const merge = await person(a, {
      full_name: "A. Berg",
      phone: "089 2",
      email: "anna@example.test",
      line_id: "anna",
      nationality: "SE",
      language: "sv",
      local_address: "Room 9",
      tags: ["long stay", "surfer"],
      notes: "Other note",
      marketplace_account_id: a.members.mechanic.id,
    });
    const created = await rowOf(merge);
    const started = Date.now();
    const done = await mergeInto(a, keep, merge, {}, a.members.manager.db);
    const kept = await rowOf(keep);
    expect(done).toEqual({ ok: true, id: keep, orders_moved: 0, updated_at: kept.updated_at });
    expect(kept).toMatchObject({
      full_name: "Anna Berg",
      phone: "081 1",
      email: "anna@example.test",
      line_id: "anna",
      nationality: "SE",
      language: "sv",
      local_address: "Room 9",
      tags: ["vip", "long stay", "surfer"],
      notes: "Kept note\n\nOther note",
      marketplace_account_id: a.members.mechanic.id,
      archived_at: null,
      merged_into_id: null,
      do_not_rent: false,
    });
    const gone = await rowOf(merge);
    expect(gone).toEqual({
      ...created,
      full_name: "Merged customer",
      phone: null,
      email: null,
      line_id: null,
      nationality: null,
      language: null,
      local_address: null,
      tags: [],
      notes: null,
      marketplace_account_id: null,
      archived_at: expect.any(String),
      merged_into_id: keep,
      merged_at: expect.any(String),
      merged_by: a.members.manager.id,
      updated_at: expect.any(String),
    });
    expect(Math.abs(Date.parse(gone.merged_at as string) - started)).toBeLessThan(60_000);
  });

  it("one merge event on the kept customer: the other's id and the number of orders; no contact in any event", async () => {
    const keep = await person(a, { full_name: "Event Eve" });
    const merge = await person(a, { full_name: "Eve E.", phone: "089 777 6655", email: "eve@example.test", local_address: "Bay 4" });
    await oneBike(a, merge, "reserve");
    expect((await mergeInto(a, keep, merge)).orders_moved).toBe(1);
    const events = await eventsOf(keep);
    expect(events.filter((e) => e.action === "merge")).toEqual([
      { action: "merge", actor: a.members.owner.id, before: null, after: { merged_id: merge, orders: 1 } },
    ]);
    expect((await eventsOf(merge)).filter((e) => e.action === "merge")).toEqual([]);
    const all = JSON.stringify([...events, ...(await eventsOf(merge))]);
    for (const contact of ["089 777 6655", "eve@example.test", "Bay 4"]) expect(all).not.toContain(contact);
  });

  it("Do not rent: on if either had it; the one that had it gives its reason, time and person; both: the kept one's time and person, the reasons joined, the same reason once", async () => {
    const at = { keep: "2026-01-01T00:00:00+00:00", merge: "2026-02-02T00:00:00+00:00" };
    const on = (which: "keep" | "merge", reason: string) => ({
      do_not_rent: true,
      do_not_rent_reason: reason,
      do_not_rent_at: at[which],
      do_not_rent_by: which === "keep" ? a.members.owner.id : a.members.manager.id,
    });
    const off = { do_not_rent: false, do_not_rent_reason: null, do_not_rent_at: null, do_not_rent_by: null };
    const cases: [Fields, Fields, Fields][] = [
      [off, off, off],
      [on("keep", "Late"), off, on("keep", "Late")],
      [off, on("merge", "Bent fork"), on("merge", "Bent fork")],
      [on("keep", "Late"), on("merge", "Bent fork"), on("keep", "Late / Bent fork")],
      [on("keep", "Late"), on("merge", "Late"), on("keep", "Late")],
      // The same reason fills 500 characters by itself: kept once, it fits.
      [on("keep", "x".repeat(500)), on("merge", "x".repeat(500)), on("keep", "x".repeat(500))],
    ];
    for (const [k, m, want] of cases) {
      const [keep, merge] = [await person(a, k), await person(a, m)];
      expect((await mergeInto(a, keep, merge)).ok).toBe(true);
      expect(await rowOf(keep)).toMatchObject(want);
      expect(await rowOf(merge)).toMatchObject(off);
    }
  });

  it("archived: the kept customer is active if either was", async () => {
    const then = "2026-01-05T00:00:00+00:00";
    for (const [k, m, want] of [
      [null, null, null],
      [then, null, null],
      [null, then, null],
      [then, then, then],
    ]) {
      const [keep, merge] = [await person(a, { archived_at: k }), await person(a, { archived_at: m })];
      expect((await mergeInto(a, keep, merge)).ok).toBe(true);
      expect((await rowOf(keep)).archived_at).toBe(want);
      expect((await rowOf(merge)).archived_at).not.toBeNull();
    }
  });
});

// ================================================================ what moves

describe("what moves", () => {
  it("every order whatever its status, a bike out included; every coupon use, a released one too, so a once-each coupon has two; every message; and nothing of anybody else's", async () => {
    const coupon = await onceEach(a);
    const [keep, merge, other] = [await person(a), await person(a), await person(a)];
    const use = { coupon_id: coupon, amount: baht(300) };
    const booked = async (who: string, action = "reserve") => {
      const bike = await vehicle(a);
      const now = Date.now();
      const { data, error } = await a.members.staff.db.rpc("create_order", {
        p_tenant_id: a.id,
        p_order: {
          channel: "walk_in", mode: "staff", action, customer_id: who, coupon: use,
          lines: [{ product_id: bike.id, location_id: a.locationId, quantity: 1,
            starts_at: minutes(-30, now).toISOString(), ends_at: minutes(600, now).toISOString() }],
        } as never,
      });
      if (error || !(data as { ok: boolean }).ok) throw new Error(JSON.stringify(error ?? data));
      return (data as unknown as { order_id: string }).order_id;
    };
    const canceled = await booked(merge);
    await answer(cancel(a.members.staff.db, a, canceled, "shop", "shop_request"));
    const out = await booked(merge);
    await answer(pickUp(a.members.staff.db, a, out));
    const keeps = await booked(keep);
    const others = await booked(other);
    const rest = [
      await oneBike(a, merge, "draft"),
      await oneBike(a, merge, "hold"),
      await oneBike(a, merge, "reserve"),
    ].map((o) => o.orderId);
    const archived = await makeOrder(a, "archived");
    const requested = await makeOrder(a, "requested");
    sqlValue(`update platform.orders set customer_id = '${merge}' where id in ('${archived}', '${requested}');
      insert into platform.notification_outbox
        (tenant_id, kind, recipient, customer_id, dedupe_key, payload, status, held_reason)
      select '${a.id}', 'end_of_rental', 'customer', c, 'merge-test:' || c || ':' || s, '{}', s, null
      from unnest(array['${merge}', '${other}']::uuid[]) c, unnest(array['queued', 'sent', 'failed']) s;`);
    const moved = [canceled, out, ...rest, archived, requested];
    const states = moved.map(statusOf);

    expect((await mergeInto(a, keep, merge)).orders_moved).toBe(7);
    for (const id of moved) expect(customerOf(id)).toBe(keep);
    expect(moved.map(statusOf)).toEqual(states);
    expect(customerOf(others)).toBe(other);
    expect(usesOf(merge)).toBe("");
    expect(usesOf(keep).split(",").sort()).toEqual(
      [`${canceled} released`, `${out} live`, `${keeps} live`].sort(),
    );
    expect(usesOf(other)).toBe(`${others} live`);
    expect(
      sqlValue(`select customer_id || ' ' || string_agg(status, ',' order by status) from platform.notification_outbox where dedupe_key like 'merge-test:%' group by customer_id order by customer_id;`).split("\n").sort(),
    ).toEqual([`${keep} failed,queued,sent`, `${other} failed,queued,sent`].sort());
    sqlValue(`delete from platform.notification_outbox where dedupe_key like 'merge-test:%';`);
  });

  it("the worked example, to the baht: A (฿1,800 paid, ฿900 owed) and B (฿2,700 paid, bike out, ฿3,000 deposit): only the name changes; payments, allocations, charges and lines are byte for byte the same", async () => {
    const [anna, ben] = [await person(a, { full_name: "Example Anna" }), await person(a, { full_name: "Example Ben" })];
    const rented = async (who: string, amount: number, back: boolean) => {
      const bike = await vehicle(a);
      const now = Date.now();
      const o = await order(
        a,
        [{ product: bike.id, from: minutes(-30, now), to: minutes(600, now) }],
        { customer: who, charge: baht(amount) },
      );
      await answer(pickUp(a.members.staff.db, a, o.orderId));
      if (back) expect((await answer(returnRental(a.members.staff.db, a, o.orderId, o.rentalIds[0]))).ok).toBe(true);
      return o.orderId;
    };
    const n1001 = await rented(anna, 1800, true);
    const n1007 = await rented(anna, 900, true);
    const n1010 = await rented(ben, 2700, false);
    await serverPays(a, n1001, baht(1800));
    await serverPays(a, n1010, baht(2700));
    taken(
      await asStaff(a.members.staff.db, "record_deposit", a, {
        order_id: n1010, kind: "deposit_in", amount: baht(3000), method: "cash",
      }),
    );
    const view = async (id: string) => {
      const { data, error } = await a.members.owner.db.rpc("customer_view" as never, {
        p_tenant_id: a.id, p_customer_id: id,
      } as never);
      if (error) throw new Error((error as { message: string }).message);
      return data as unknown as Fields;
    };
    const total = (orders: number, charged: number, paid: number, owed: number) => [
      expect.objectContaining({
        currency: "THB", orders, charged: baht(charged), paid: baht(paid), owed: baht(owed), credit: 0,
      }),
    ];
    expect(await view(anna)).toMatchObject({ totals: total(2, 2700, 1800, 900), completed_rentals: 2 });
    expect(await view(ben)).toMatchObject({ totals: total(1, 2700, 2700, 0), completed_rentals: 0 });
    const rows = moneyRows(a);
    const orders = await Promise.all([n1001, n1007, n1010].map((id) => money(a, id)));

    expect((await mergeInto(a, anna, ben)).orders_moved).toBe(1);
    expect(await view(anna)).toMatchObject({ totals: total(3, 5400, 4500, 900), completed_rentals: 2 });
    expect(await view(ben)).toMatchObject({ merged_into: anna });
    expect(moneyRows(a)).toBe(rows);
    expect(await Promise.all([n1001, n1007, n1010].map((id) => money(a, id)))).toEqual(orders);
    expect(await money(a, n1010)).toMatchObject({ paid: baht(2700), deposit_held: baht(3000), open: 0 });
  });

  it("a chain: A into B, then B into C. A still names B, B names C, every order is C's, and neither can be merged or kept again", async () => {
    const [x, y, z] = [await person(a), await person(a), await person(a)];
    const first = await oneBike(a, x, "reserve");
    const second = await oneBike(a, y, "reserve");
    expect((await mergeInto(a, y, x)).orders_moved).toBe(1);
    expect((await mergeInto(a, z, y)).orders_moved).toBe(2);
    expect((await rowOf(x)).merged_into_id).toBe(y);
    expect((await rowOf(y)).merged_into_id).toBe(z);
    expect([customerOf(first.orderId), customerOf(second.orderId)]).toEqual([z, z]);
    // A ring can't form.
    expect(await mergeInto(a, x, z)).toMatchObject({ reason: "merged", merged_into: y });
    expect(await mergeInto(a, y, z)).toMatchObject({ reason: "merged", merged_into: z });
  });

  it("one update per row: two customers, each order, use and message once in the transaction (a second would check every key again, created_by included)", async () => {
    const coupon = await onceEach(a, { max_uses_per_customer: null });
    const [keep, merge] = [await person(a), await person(a, { phone: "1", do_not_rent: true, do_not_rent_reason: "x", do_not_rent_at: "2026-01-01T00:00:00Z", marketplace_account_id: a.members.manager.id })];
    for (let i = 0; i < 3; i++) {
      const o = await oneBike(a, merge, "reserve");
      sqlValue(`insert into platform.coupon_redemptions (tenant_id, coupon_id, booking_id, customer_id, amount) values ('${a.id}', '${coupon}', '${o.orderId}', '${merge}', 100);
        insert into platform.notification_outbox (tenant_id, kind, recipient, customer_id, dedupe_key, payload) values ('${a.id}', 'end_of_rental', 'customer', '${merge}', 'once:${o.orderId}', '{}');`);
    }
    const claims = JSON.stringify({ sub: a.members.owner.id, role: "authenticated" });
    const counted = sqlValue(`begin;
      select set_config('request.jwt.claims', '${claims}', true);
      select ${mergeSql(a, await mergeRequest(keep, merge))} ->> 'ok';
      select relname || ' ' || n_tup_upd from pg_stat_xact_user_tables
      where schemaname = 'platform' and n_tup_upd > 0 order by 1;
      commit;`);
    expect(counted.split("\n").slice(2, -1)).toEqual([
      "true", "coupon_redemptions 3", "customers 2", "notification_outbox 3", "orders 3",
    ]);
  });

  it("2,000 orders, each with a use and a message, in under 6 seconds", async () => {
    const coupon = await onceEach(a, { max_uses_per_customer: null });
    const [keep, merge] = [await person(a), await person(a)];
    sqlValue(`begin;
      create temp table o on commit drop as select gen_random_uuid() as id, g from generate_series(1, 2000) g;
      insert into platform.orders (id, tenant_id, number, code, customer_id, status, channel, mode, currency, archived_at)
        select id, '${a.id}', 500000000 + g,
          (select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', ((g / (32 ^ k)::int) % 32) + 1, 1), '' order by k desc) from generate_series(0, 5) k),
          '${merge}', 'archived', 'walk_in', 'staff', 'THB', now() from o;
      insert into platform.coupon_redemptions (tenant_id, coupon_id, booking_id, customer_id, amount) select '${a.id}', '${coupon}', id, '${merge}', 100 from o;
      insert into platform.notification_outbox (tenant_id, kind, recipient, customer_id, dedupe_key, payload) select '${a.id}', 'end_of_rental', 'customer', '${merge}', 'big:' || id, '{}' from o;
      commit;`);
    const request = await mergeRequest(keep, merge);
    const started = performance.now();
    const done = await callMerge(a.members.owner.db, a, request);
    const took = performance.now() - started;
    console.log(`merge of 2,000 orders: ${Math.round(took)} ms`);
    expect(done).toMatchObject({ error: null, data: { ok: true, orders_moved: 2000 } });
    expect(took).toBeLessThan(6_000);
    expect(ordersOf(keep)).toBe(2000);
  }, 60_000);
});

// ================================================================ the guards

describe("the three guards: a merged or deleted customer is named by nothing new", () => {
  const both = ["customer_merged", "customer_anonymised"] as const;
  /** A customer with a draft, a held and an archived order, then gone. */
  async function gone(how: (typeof both)[number]) {
    const who = await person(a);
    if (how === "customer_merged") await mergeInto(a, await person(a), who);
    const make = async () => {
      if (how === "customer_merged") return null;
      const draft = await oneBike(a, who, "draft");
      const held = await oneBike(a, who, "hold");
      const booked = await oneBike(a, who, "reserve");
      const archived = await makeOrder(a, "archived");
      sqlValue(`update platform.orders set customer_id = '${who}' where id = '${archived}';`);
      return { draft, held, booked, archived };
    };
    const orders = await make();
    if (how === "customer_anonymised") anonymise(who);
    return { who, orders };
  }
  const newOrder = (customer: string | null, status = "draft"): Fields => ({
    tenant_id: a.id, code: sqlValue("select platform_private.order_code();"), number: 900_000_000 + Math.floor(Math.random() * 90_000_000),
    status, channel: "walk_in", mode: "staff", currency: "THB", customer_id: customer,
  });

  it("orders: a new one, and one moved onto the customer, are refused P0001 for the server too; the order functions answer customer_not_found; with no customer, or an active one, all is as before", async () => {
    const free = await makeOrder(a, "draft");
    for (const how of both) {
      const { who } = await gone(how);
      expect(await direct(service.from("orders").insert(newOrder(who) as never))).toBe(`P0001 ${how}`);
      expect(await direct(service.from("orders").update({ customer_id: who }).eq("id", free))).toBe(`P0001 ${how}`);
      await expect(oneBike(a, who, "reserve")).rejects.toThrow("customer_not_found");
      expect(await answer(saveOrder(a.members.staff.db, a, free, { customer_id: who }))).toMatchObject({
        reason: "customer_not_found",
      });
    }
    expect(customerOf(free)).toBe("");
    expect(await direct(service.from("orders").insert(newOrder(null) as never))).toBe("written");
    const active = await person(a);
    expect(await direct(service.from("orders").insert(newOrder(active) as never))).toBe("written");
    expect(await answer(saveOrder(a.members.staff.db, a, free, { customer_id: active }))).toMatchObject({ ok: true });
    expect(await answer(saveOrder(a.members.staff.db, a, free, { customer_id: null }))).toMatchObject({ ok: true });
    // Nobody at all: the foreign key's own refusal, as before.
    expect(await direct(service.from("orders").insert(newOrder(NOBODY) as never))).toMatch(/^23503 /);
    // Another shop's customer: the same, whatever became of them there.
    expect(await direct(service.from("orders").insert(newOrder(await person(b)) as never))).toMatch(/^23503 /);
  });

  it("orders: a deleted customer's draft can't be held or booked, nor their held order confirmed; notes can still be saved, and an archived order comes back for a late payment", async () => {
    const { orders } = await gone("customer_anonymised");
    const { draft, held, booked, archived } = orders!;
    for (const status of ["new", "booked"])
      expect(
        await direct(service.from("orders").update({ status, hold_expires_at: minutes(60).toISOString() }).eq("id", draft.orderId)),
      ).toBe("P0001 customer_anonymised");
    for (const fn of ["reserve_order", "hold_order"] as const)
      expect(
        (await a.members.staff.db.rpc(fn, { p_tenant_id: a.id, p_order_id: draft.orderId } as never)).error,
      ).toMatchObject({ code: "P0001", message: "customer_anonymised" });
    expect(
      (await a.members.staff.db.rpc("confirm_order", { p_tenant_id: a.id, p_order_id: held.orderId } as never)).error,
    ).toMatchObject({ code: "P0001", message: "customer_anonymised" });
    expect([statusOf(draft.orderId), statusOf(held.orderId)]).toEqual(["draft", "new"]);
    expect(await answer(saveOrder(a.members.staff.db, a, booked.orderId, { notes: "Still writable" }))).toMatchObject({ ok: true });
    expect(await answer(unarchiveOrder(a.members.owner.db, a, archived))).toMatchObject({ ok: true });
    expect(statusOf(archived)).toBe("booked");
  });

  it("rentals: nothing is added to a deleted customer's order; an active customer's, and one with no customer, take it", async () => {
    const { orders } = await gone("customer_anonymised");
    const bike = await vehicle(a, 3);
    const now = Date.now();
    const line = {
      product_id: bike.id, location_id: a.locationId, quantity: 1,
      starts_at: minutes(60, now).toISOString(), ends_at: minutes(600, now).toISOString(),
    };
    const rental = (orderId: string) =>
      direct(service.from("rentals").insert({ ...line, tenant_id: a.id, order_id: orderId, product_type: "vehicle", status: "draft", position: 9 } as never));
    expect(await rental(orders!.booked.orderId)).toBe("P0001 customer_anonymised");
    const added = await addToOrder(a.members.staff.db, a, orders!.booked.orderId, { lines: [line] });
    expect(added.error ?? added.data).toMatchObject({ message: "customer_anonymised" });
    expect(await rental((await oneBike(a, await person(a), "draft")).orderId)).toBe("written");
    expect(await rental((await oneBike(a, null, "draft")).orderId)).toBe("written");
  });

  it("coupon uses: a live use must be its order's own customer's, else try_again (P0001), before merged or deleted is asked; giving a use back never fires it; an order that isn't there is left to the keys", async () => {
    const coupon = await onceEach(a, { max_uses_per_customer: null });
    const { who: erased, orders } = await gone("customer_anonymised");
    const { who: merged } = await gone("customer_merged");
    const active = await person(a);
    const theirs = await oneBike(a, active, "reserve");
    const id = randomUUID();
    const use = (booking: string, customer: string | null, more: Fields = {}) =>
      direct(service.from("coupon_redemptions").insert({ tenant_id: a.id, coupon_id: coupon, booking_id: booking, customer_id: customer, amount: 100, ...more } as never));
    expect(await use(theirs.orderId, merged)).toBe("P0001 try_again");
    expect(await use(theirs.orderId, null)).toBe("P0001 try_again");
    expect(await use(theirs.orderId, await person(a))).toBe("P0001 try_again");
    expect(await use(orders!.booked.orderId, erased)).toBe("P0001 customer_anonymised");
    expect(await use(randomUUID(), merged)).toBe("P0001 customer_merged");
    // A released use isn't compared with its order.
    expect(await use(theirs.orderId, await person(a), { released_at: new Date().toISOString() })).toBe("written");
    expect(await use(randomUUID(), active)).toBe("written");
    expect(await use(theirs.orderId, active, { id })).toBe("written");
    const change = (fields: Fields) => direct(service.from("coupon_redemptions").update(fields as never).eq("id", id));
    expect(await change({ customer_id: await person(a) })).toBe("P0001 try_again");
    expect(await change({ amount: 200 })).toBe("written");
    anonymise(active);
    expect(await change({ released_at: new Date().toISOString() })).toBe("written");
  });

  it("the migration stops on a live use that names another customer than its order, and passes a released one", async () => {
    // The migration's own statement, read from its file.
    const file = readFileSync(
      new URL("../../../../supabase/migrations/20270101002700_platform_customer_merge.sql", import.meta.url),
      "utf8",
    ).replaceAll("\r\n", "\n");
    const check = /\n {2}if exists \(\n {4}select 1\n {4}from platform\.coupon_redemptions x[\s\S]*?\n {2}end if;\n/.exec(file)?.[0];
    expect(check).toContain("a live coupon use names another customer than its order");
    const coupon = await onceEach(a);
    const { orderId } = await oneBike(a, await person(a), "reserve");
    const other = await person(a);
    // Written past the guard, which is newer than such a row; then undone.
    const run = (released: string) =>
      sql(`begin;
        set local session_replication_role = replica;
        insert into platform.coupon_redemptions (tenant_id, coupon_id, booking_id, customer_id, amount, released_at)
        values ('${a.id}', '${coupon}', '${orderId}', '${other}', 100, ${released});
        do $check$ begin ${check} end $check$;
        rollback;`).failed;
    expect(run("null")).toContain("customer-merge: a live coupon use names another customer than its order");
    expect(run("now()")).toBe("");
    expect(usesOf(other)).toBe("");
  });

  it("the guards are the three tables' own, before each row, and nobody can call them", () => {
    const { out, failed } = sql(`
      select c.relname || ' ' || t.tgname || ' ' || pg_get_triggerdef(t.oid)
      from pg_trigger t join pg_class c on c.oid = t.tgrelid
      where t.tgname in ('orders_customer_guard', 'rentals_customer_guard', 'coupon_redemptions_customer_guard') order by 1;`);
    expect(failed).toBe("");
    const lines = out.split("\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain("BEFORE INSERT OR UPDATE OF customer_id ON platform.coupon_redemptions FOR EACH ROW");
    expect(lines[1]).toContain("BEFORE INSERT OR UPDATE OF customer_id, status ON platform.orders FOR EACH ROW");
    expect(lines[2]).toContain("BEFORE INSERT ON platform.rentals FOR EACH ROW");
  });
});
