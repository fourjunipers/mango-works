/**
 * Customer profiles, PR 4: platform.merge_customers() against everything that
 * names, saves, flags or deletes one of its two customers (migration
 * 20270101002700; the plan's races M1 to M6, M8, M13, S1 and T1). The coupon,
 * order, email and hold races are in customer-merge-coupon-races.test.ts.
 *
 * Nothing is left to chance: the first session runs its call and is held at a
 * gate with its transaction open, the second is started and seen waiting for
 * a lock (or must end by itself while the first still holds), then the gate
 * is opened and each answer is asserted. The database's count of deadlocks is
 * the same at the end.
 *
 * Its own shops; people are made up.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  answered,
  callMerge,
  customerOf,
  type Fields,
  holdAfter,
  holdRow,
  json,
  mergeInto,
  mergeRequest,
  mergeSql,
  ordersOf,
  person,
  rowOf,
  runs,
  THAILAND,
  waits,
} from "./customer-merge";
import {
  AUTH_USERS,
  createTenant,
  createUser,
  deleteTenant,
  deleteUser,
  GATE_TIMEOUTS,
  sqlValue,
  type TestTenant,
  type TestUser,
  until,
} from "./helpers";
import { makeOrder } from "./ledger";
import { deadlocks, minutes, order, vehicle } from "./order-status";

vi.setConfig(GATE_TIMEOUTS);

let shop: TestTenant;
let owner: string;
let staff: string;
let before: number;
const users: TestUser[] = [];

beforeAll(async () => {
  shop = await createTenant("merge-races", THAILAND);
  owner = shop.members.owner.id;
  staff = shop.members.staff.id;
  before = deadlocks();
}, 120_000);

afterAll(async () => {
  await deleteTenant(shop);
  for (const user of users) await deleteUser(user);
}, 120_000);

const bikes = () => vehicle(shop);
const draftSql = (customer: string, product: string) => {
  const now = Date.now();
  return `platform.create_order('${shop.id}', ${json({
    channel: "walk_in",
    mode: "staff",
    action: "draft",
    customer_id: customer,
    lines: [
      {
        product_id: product,
        location_id: shop.locationId,
        quantity: 1,
        starts_at: minutes(60, now).toISOString(),
        ends_at: minutes(600, now).toISOString(),
      },
    ],
  })})`;
};
const booked = async (customer: string) => {
  const bike = await bikes();
  const now = Date.now();
  return (
    await order(shop, [{ product: bike.id, from: minutes(60, now), to: minutes(600, now) }], { customer })
  ).orderId;
};
const saveSql = (id: string, fields: Fields) =>
  `platform.save_customer('${shop.id}', ${json({ id, ...fields })})`;
const flagSql = (id: string) =>
  `platform.set_customer_flag('${shop.id}', ${json({ customer_id: id, do_not_rent: true, reason: "Rode off" })})`;
const pair = async () => [await person(shop), await person(shop)] as const;
/** The merged row was never touched, and still has its own orders. */
const untouched = async (id: string) => expect((await rowOf(id)).merged_into_id).toBeNull();

describe("M1: a new order for the merged customer", () => {
  it("the order first: the merge waits at the customer, then answers try_again with nothing written; sent again it moves the new order", async () => {
    const [keep, merge] = await pair();
    const first = await holdAfter(staff, draftSql(merge, (await bikes()).id));
    const second = await waits(owner, mergeSql(shop, await mergeRequest(keep, merge)));
    expect(answered(await first.finish()).ok).toBe(true);
    expect(answered(await second.run)).toEqual({ ok: false, reason: "try_again" });
    await untouched(merge);
    expect(await mergeInto(shop, keep, merge)).toMatchObject({ ok: true, orders_moved: 1 });
  });

  it("the merge first: the order waits, then is refused customer_merged, and is not there", async () => {
    const [keep, merge] = await pair();
    const first = await holdAfter(owner, mergeSql(shop, await mergeRequest(keep, merge)));
    const second = await waits(staff, draftSql(merge, (await bikes()).id));
    expect(answered(await first.finish()).ok).toBe(true);
    expect((await second.run).failed).toContain("customer_merged");
    expect([ordersOf(keep), ordersOf(merge)]).toEqual([0, 0]);
  });

  it("the proof: with the guards cut out, the same race leaves a new order naming the merged customer", async () => {
    const guards: [string, string][] = [
      ["orders", "orders_customer_guard"],
      ["rentals", "rentals_customer_guard"],
      ["coupon_redemptions", "coupon_redemptions_customer_guard"],
    ];
    const all = (what: "disable" | "enable") =>
      sqlValue(guards.map(([t, g]) => `alter table platform.${t} ${what} trigger ${g};`).join("\n"));
    const [keep, merge] = await pair();
    const product = (await bikes()).id;
    all("disable");
    try {
      const first = await holdAfter(owner, mergeSql(shop, await mergeRequest(keep, merge)));
      const second = await waits(staff, draftSql(merge, product));
      expect(answered(await first.finish()).ok).toBe(true);
      expect(answered(await second.run).ok).toBe(true);
      expect(ordersOf(merge)).toBe(1);
    } finally {
      all("enable");
    }
    expect(
      sqlValue(
        `select string_agg(tgenabled::text, '') from pg_trigger where tgname in (${guards.map(([, g]) => `'${g}'`).join(", ")});`,
      ),
    ).toBe("OOO");
  });
});

describe("M2: a new order for the kept customer: neither waits", () => {
  it("the merge first", async () => {
    const [keep, merge] = await pair();
    await booked(merge);
    const first = await holdAfter(owner, mergeSql(shop, await mergeRequest(keep, merge)));
    expect(answered(await runs(staff, draftSql(keep, (await bikes()).id))).ok).toBe(true);
    expect(answered(await first.finish())).toMatchObject({ ok: true, orders_moved: 1 });
    expect(ordersOf(keep)).toBe(2);
  });

  it("the order first", async () => {
    const [keep, merge] = await pair();
    await booked(merge);
    const first = await holdAfter(staff, draftSql(keep, (await bikes()).id));
    expect(answered(await runs(owner, mergeSql(shop, await mergeRequest(keep, merge))))).toMatchObject({
      ok: true,
      orders_moved: 1,
    });
    expect(answered(await first.finish()).ok).toBe(true);
    expect(ordersOf(keep)).toBe(2);
  });
});

describe("M3: A into B against B into A, each with an order", () => {
  for (const smallerFirst of [true, false])
    it(`the first to hold wins, the other is answered merged (the kept one's id is the ${smallerFirst ? "smaller" : "larger"})`, async () => {
      const ids = [randomUUID(), randomUUID()].sort();
      if (!smallerFirst) ids.reverse();
      const [x, y] = ids;
      await person(shop, { id: x });
      await person(shop, { id: y });
      await booked(x);
      await booked(y);
      const back = await mergeRequest(y, x);
      const first = await holdAfter(owner, mergeSql(shop, await mergeRequest(x, y)));
      const second = await waits(shop.members.manager.id, mergeSql(shop, back));
      expect(answered(await first.finish())).toMatchObject({ ok: true, orders_moved: 1 });
      expect(answered(await second.run)).toEqual({
        ok: false,
        reason: "merged",
        customer_id: y,
        merged_into: x,
      });
      expect([ordersOf(x), ordersOf(y)]).toEqual([2, 0]);
      await untouched(x);
    });
});

describe("the same request sent twice", () => {
  it("the second waits, then is answered merged into the request's own keep_id: the first press went through, once", async () => {
    const [keep, merge] = await pair();
    await booked(merge);
    const request = await mergeRequest(keep, merge);
    const first = await holdAfter(owner, mergeSql(shop, request));
    const second = await waits(owner, mergeSql(shop, request));
    expect(answered(await first.finish())).toMatchObject({ ok: true, orders_moved: 1 });
    const merged = { ok: false, reason: "merged", customer_id: merge, merged_into: keep };
    expect(answered(await second.run)).toEqual(merged);
    // And long after.
    expect((await callMerge(shop.members.owner.db, shop, request)).data).toEqual(merged);
    expect(ordersOf(keep)).toBe(1);
    expect(
      sqlValue(`select count(*) from platform.audit_events where entity_id = '${keep}' and action = 'merge';`),
    ).toBe("1");
  });
});

describe("M4: A into B against B into C", () => {
  it("A into B first: B into C is stale", async () => {
    const [x, y] = await pair();
    const z = await person(shop);
    const next = await mergeRequest(z, y);
    const first = await holdAfter(owner, mergeSql(shop, await mergeRequest(y, x)));
    const second = await waits(owner, mergeSql(shop, next));
    expect(answered(await first.finish()).ok).toBe(true);
    expect(answered(await second.run)).toEqual({ ok: false, reason: "stale", customer_id: y });
    await untouched(y);
  });

  it("B into C first: A into B is answered merged, with C", async () => {
    const [x, y] = await pair();
    const z = await person(shop);
    const next = await mergeRequest(y, x);
    const first = await holdAfter(owner, mergeSql(shop, await mergeRequest(z, y)));
    const second = await waits(owner, mergeSql(shop, next));
    expect(answered(await first.finish()).ok).toBe(true);
    expect(answered(await second.run)).toEqual({
      ok: false,
      reason: "merged",
      customer_id: y,
      merged_into: z,
    });
    await untouched(x);
  });
});

describe("M5: Do not rent set on the merged customer is never lost", () => {
  it("the flag first: the merge is stale, and sent again it carries the flag over", async () => {
    const [keep, merge] = await pair();
    const old = await mergeRequest(keep, merge);
    const first = await holdAfter(owner, flagSql(merge));
    const second = await waits(owner, mergeSql(shop, old));
    expect(answered(await first.finish()).ok).toBe(true);
    expect(answered(await second.run)).toEqual({ ok: false, reason: "stale", customer_id: merge });
    expect((await mergeInto(shop, keep, merge)).ok).toBe(true);
    expect(await rowOf(keep)).toMatchObject({ do_not_rent: true, do_not_rent_reason: "Rode off" });
  });

  it("the merge first: the flag is answered merged, with the kept customer to set it on", async () => {
    const [keep, merge] = await pair();
    const first = await holdAfter(owner, mergeSql(shop, await mergeRequest(keep, merge)));
    const second = await waits(owner, flagSql(merge));
    expect(answered(await first.finish()).ok).toBe(true);
    expect(answered(await second.run)).toMatchObject({ ok: false, reason: "merged", merged_into: keep });
    expect((await rowOf(merge)).do_not_rent).toBe(false);
  });
});

describe("M6: save_customer() on either of the two", () => {
  for (const which of ["kept", "merged"] as const) {
    it(`a save of the ${which} one first: the merge is stale`, async () => {
      const [keep, merge] = await pair();
      const target = which === "kept" ? keep : merge;
      const old = await mergeRequest(keep, merge);
      const first = await holdAfter(staff, saveSql(target, { notes: "Saved first" }));
      const second = await waits(owner, mergeSql(shop, old));
      expect(answered(await first.finish()).ok).toBe(true);
      expect(answered(await second.run)).toEqual({ ok: false, reason: "stale", customer_id: target });
      expect((await rowOf(target)).notes).toBe("Saved first");
      await untouched(merge);
    });

    it(`the merge first: a save of the ${which} one is ${which === "kept" ? "stale" : "merged"}`, async () => {
      const [keep, merge] = await pair();
      const target = which === "kept" ? keep : merge;
      const at = (await rowOf(target)).updated_at;
      const first = await holdAfter(owner, mergeSql(shop, await mergeRequest(keep, merge)));
      const second = await waits(staff, saveSql(target, { notes: "Too late", expected_updated_at: at }));
      expect(answered(await first.finish()).ok).toBe(true);
      expect(answered(await second.run)).toMatchObject({
        ok: false,
        reason: which === "kept" ? "stale" : "merged",
      });
      expect((await rowOf(target)).notes).toBeNull();
    });
  }
});

describe("M8: save_order() moving an order onto the merged customer", () => {
  const moveSql = (orderId: string, customer: string) =>
    `platform.save_order('${shop.id}', '${orderId}', ${json({ customer_id: customer })})`;

  it("the save first: the merge answers try_again, and sent again the order is the kept customer's", async () => {
    const [keep, merge] = await pair();
    const id = await makeOrder(shop, "draft");
    const first = await holdAfter(staff, moveSql(id, merge));
    const second = await waits(owner, mergeSql(shop, await mergeRequest(keep, merge)));
    expect(answered(await first.finish()).ok).toBe(true);
    expect(answered(await second.run)).toEqual({ ok: false, reason: "try_again" });
    expect(customerOf(id)).toBe(merge);
    expect((await mergeInto(shop, keep, merge)).orders_moved).toBe(1);
    expect(customerOf(id)).toBe(keep);
  });

  it("the merge first: the save is answered customer_merged, and the order is as it was", async () => {
    const [keep, merge] = await pair();
    const id = await makeOrder(shop, "draft");
    const first = await holdAfter(owner, mergeSql(shop, await mergeRequest(keep, merge)));
    const second = await waits(staff, moveSql(id, merge));
    expect(answered(await first.finish()).ok).toBe(true);
    expect(answered(await second.run)).toMatchObject({ ok: false, reason: "customer_merged" });
    expect(customerOf(id)).toBe("");
  });
});

describe("M13: the delete of a user the merge writes about", () => {
  const cases = {
    "the merged customer's Moto Mangos account": (user: string): Fields => ({ marketplace_account_id: user }),
    "the person who set its Do not rent": (user: string): Fields => ({
      do_not_rent: true,
      do_not_rent_reason: "Rode off",
      do_not_rent_at: "2026-01-01T00:00:00Z",
      do_not_rent_by: user,
    }),
  };
  const removed = (id: string) => `delete from ${AUTH_USERS} where id = '${id}'`;
  // The user is wiped and disabled, never removed: the kept customer names them.
  const wiped = (id: string) =>
    sqlValue(`select disabled_at is not null from platform.users where id = '${id}';`);

  for (const [what, fields] of Object.entries(cases)) {
    it(`${what}, the merge first: the delete waits at the user's row, then wipes a user the kept customer names`, async () => {
      const user = await createUser("merge-user", { via: "feeder" });
      users.push(user);
      const keep = await person(shop);
      const merge = await person(shop, fields(user.id));
      const first = await holdAfter(owner, mergeSql(shop, await mergeRequest(keep, merge)));
      const second = await waits(null, removed(user.id));
      expect(answered(await first.finish()).ok).toBe(true);
      expect((await second.run).failed).toBe("");
      expect(wiped(user.id)).toBe("t");
      expect(await rowOf(keep)).toMatchObject(
        Object.fromEntries(Object.entries(fields(user.id)).filter(([k]) => k !== "do_not_rent_at")),
      );
    });

    it(`${what}, the delete first, stopped with the user's row in hand: the merge waits for it, and both finish`, async () => {
      const user = await createUser("merge-user", { via: "feeder" });
      users.push(user);
      const keep = await person(shop);
      const merge = await person(shop, fields(user.id));
      const request = await mergeRequest(keep, merge);
      // A third session holds the customer the delete's key check reads.
      const row = await holdRow(`select 1 from platform.customers where id = '${merge}' for update;`);
      const first = await waits(null, removed(user.id));
      const second = await waits(owner, mergeSql(shop, request));
      // The merge waits for the delete, who has the user's row.
      await until(`select 'yes' from pg_stat_activity m, pg_stat_activity d
        where m.query like '%${second.marker}%' and d.query like '%${first.marker}%'
          and m.pid <> pg_backend_pid() and d.pid <> pg_backend_pid()
          and d.pid = any (pg_blocking_pids(m.pid));`);
      await row.release();
      expect((await first.run).failed).toBe("");
      expect(answered(await second.run).ok).toBe(true);
      expect(wiped(user.id)).toBe("t");
    });

    it(`${what}, the delete in the middle of the merge: it waits at the user's row, holding nothing the merge still needs (with the user not taken before the customers, the two would wait for each other)`, async () => {
      const user = await createUser("merge-user", { via: "feeder" });
      users.push(user);
      const keep = await person(shop);
      const merge = await person(shop, fields(user.id));
      const id = sqlValue(`insert into platform.notification_outbox (tenant_id, kind, recipient, customer_id, dedupe_key, payload)
        values ('${shop.id}', 'end_of_rental', 'customer', '${merge}', 'm13:${user.id}', '{}') returning id;`).split("\n")[0];
      // The merge stands at a message, both customers in hand and the kept
      // one, who will name the user, not yet written.
      const row = await holdRow(`select 1 from platform.notification_outbox where id = ${id} for update;`);
      const first = await waits(owner, mergeSql(shop, await mergeRequest(keep, merge)));
      const second = await waits(null, removed(user.id));
      await row.release();
      expect(answered(await first.run).ok).toBe(true);
      expect((await second.run).failed).toBe("");
      expect(wiped(user.id)).toBe("t");
      expect((await rowOf(merge)).merged_into_id).toBe(keep);
    });
  }
});

describe("S1: the shop's own delete", () => {
  // No audit row may be deleted: the clean-up helpers switch those triggers
  // off for their one statement, this test for its two races.
  const keepAudit = (what: "disable" | "enable") =>
    sqlValue(`alter table platform.audit_events ${what} trigger user;`);
  const doomed = async () => {
    const other = await createTenant("merge-doomed");
    const [keep, merge] = [await person(other), await person(other)];
    return { other, request: await mergeRequest(keep, merge) };
  };
  // The shop's row, its audit rows (their key has no cascade), then the shop.
  const removeShop = (id: string) =>
    [
      `select 1 from platform.tenants where id = '${id}' for update`,
      `delete from platform.audit_events where tenant_id = '${id}'; delete from platform.tenants where id = '${id}';`,
    ] as const;
  const gone = (id: string) => sqlValue(`select count(*) from platform.tenants where id = '${id}';`);

  it("the merge first: the delete waits at the shop's row, then deletes the shop with both customers", async () => {
    const { other, request } = await doomed();
    keepAudit("disable");
    try {
      const first = await holdAfter(other.members.owner.id, mergeSql(other, request));
      const second = await waits(null, ...removeShop(other.id));
      expect(answered(await first.finish()).ok).toBe(true);
      expect((await second.run).failed).toBe("");
      expect(gone(other.id)).toBe("0");
    } finally {
      keepAudit("enable");
      await deleteTenant(other);
    }
  });

  it("the delete first: the merge waits at the shop's row, then finds no customer", async () => {
    const { other, request } = await doomed();
    keepAudit("disable");
    try {
      const first = await holdAfter(null, ...removeShop(other.id));
      const second = await waits(other.members.owner.id, mergeSql(other, request));
      expect((await first.finish()).failed).toBe("");
      expect(answered(await second.run)).toMatchObject({ ok: false, reason: "not_found" });
      expect(gone(other.id)).toBe("0");
    } finally {
      keepAudit("enable");
      await deleteTenant(other);
    }
  });
});

describe("T1: a wait that runs out", () => {
  it("an order's row held for longer than 6 seconds: 55P03, which the app answers as try_again; nothing is written", async () => {
    const [keep, merge] = await pair();
    const id = await booked(merge);
    const old = [await rowOf(keep), await rowOf(merge)];
    const row = await holdRow(`select 1 from platform.orders where id = '${id}' for no key update;`);
    const called = await callMerge(shop.members.owner.db, shop, await mergeRequest(keep, merge));
    expect(called.error?.code).toBe("55P03");
    await row.release();
    expect([await rowOf(keep), await rowOf(merge)]).toEqual(old);
    expect(customerOf(id)).toBe(merge);
  });
});

it("no deadlock in any of them", () => {
  expect(deadlocks()).toBe(before);
});
