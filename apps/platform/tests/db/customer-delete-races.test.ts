/**
 * Customer profiles, PR 5: platform.anonymise_customer() against everything
 * that names, saves, merges, pays for or deletes around the same customer
 * (migration 20270101002900; the plan's races N1 to N8, S1 and T1).
 *
 * How each is forced: the first session runs its call and is held at a gate
 * with its transaction open, the second is seen waiting for a lock (or must
 * end by itself while the first still holds), then the gate is opened and
 * each answer is asserted. The database's count of deadlocks is the same at
 * the end.
 *
 * Its own shops; people are made up.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { callDelete, deleteCustomer, deleteRequest, deleteSql, historyOf, marked, returned } from "./customer-delete";
import {
  answered,
  baht,
  type Fields,
  holdAfter,
  holdRow,
  json,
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
import { money } from "./ledger";
import { deadlocks, minutes, order, service, statusOf, vehicle } from "./order-status";

vi.setConfig(GATE_TIMEOUTS);

let shop: TestTenant;
let owner: string;
let staff: string;
let before: number;
const users: TestUser[] = [];

beforeAll(async () => {
  shop = await createTenant("delete-races", THAILAND);
  owner = shop.members.owner.id;
  staff = shop.members.staff.id;
  before = deadlocks();
}, 120_000);

afterAll(async () => {
  await deleteTenant(shop);
  for (const user of users) await deleteUser(user);
}, 120_000);

const PERSONAL: Fields = { phone: "+66 81 40404", notes: "Note 40404", tags: ["tag 40404"], local_address: "Room 40404" };
const someone = (fields: Fields = {}) => person(shop, { ...PERSONAL, ...fields });
const deleting = async (id: string, more: Fields = {}) => deleteSql(shop, await deleteRequest(id, more));
const erased = async (id: string) => {
  expect((await rowOf(id)).anonymised_at).not.toBeNull();
  expect(JSON.stringify(await rowOf(id)) + historyOf(id)).not.toMatch(marked("40404"));
};
const untouched = async (id: string) =>
  expect(await rowOf(id)).toMatchObject({ ...PERSONAL, anonymised_at: null, merged_into_id: null });
const line = async () => {
  const now = Date.now();
  return {
    product_id: (await vehicle(shop)).id,
    location_id: shop.locationId,
    quantity: 1,
    starts_at: minutes(60, now).toISOString(),
    ends_at: minutes(600, now).toISOString(),
  };
};
/** Lets a first session go after a test that failed half way: a trigger can't be put back while it holds its table. */
const letGo = (first: Awaited<ReturnType<typeof holdAfter>> | undefined) => first?.finish().catch(() => undefined);
const draftSql = async (customer: string) =>
  `platform.create_order('${shop.id}', ${json({
    channel: "walk_in", mode: "staff", action: "draft", customer_id: customer, lines: [await line()],
  })})`;

describe("N1: a new order for the customer", () => {
  it("the order first: the delete waits, then answers has_open_orders", async () => {
    const id = await someone();
    const first = await holdAfter(staff, await draftSql(id));
    const second = await waits(owner, await deleting(id));
    expect(answered(await first.finish()).ok).toBe(true);
    expect(answered(await second.run)).toMatchObject({ ok: false, reason: "has_open_orders", count: 1 });
    await untouched(id);
  });

  it("the delete first: the order waits, then is refused customer_anonymised, and is not there", async () => {
    const id = await someone();
    const first = await holdAfter(owner, await deleting(id));
    const second = await waits(staff, await draftSql(id));
    expect(answered(await first.finish()).ok).toBe(true);
    expect((await second.run).failed).toContain("customer_anonymised");
    expect(ordersOf(id)).toBe(0);
    await erased(id);
  });

  it("the proof: with the guards cut out, the same race lets both through", async () => {
    const guards = [["orders", "orders_customer_guard"], ["rentals", "rentals_customer_guard"]];
    const all = (what: "disable" | "enable") =>
      sqlValue(guards.map(([t, g]) => `alter table platform.${t} ${what} trigger ${g};`).join("\n"));
    const id = await someone();
    const draft = await draftSql(id);
    let first: Awaited<ReturnType<typeof holdAfter>> | undefined;
    all("disable");
    try {
      first = await holdAfter(owner, await deleting(id));
      const second = await waits(staff, draft);
      expect(answered(await first.finish()).ok).toBe(true);
      expect(answered(await second.run).ok).toBe(true);
      expect(ordersOf(id)).toBe(1);
    } finally {
      await letGo(first);
      all("enable");
    }
    expect(
      sqlValue(`select string_agg(tgenabled::text, '') from pg_trigger where tgname in (${guards.map(([, g]) => `'${g}'`).join(", ")});`),
    ).toBe("OO");
  });
});

describe("N2: Reserve of the customer's draft", () => {
  const draft = async (customer: string) => {
    const l = await line();
    const rental = { product: l.product_id, from: new Date(l.starts_at), to: new Date(l.ends_at) };
    return (await order(shop, [rental], { customer, action: "draft" })).orderId;
  };
  const reserve = (id: string) => `platform.reserve_order('${shop.id}', '${id}')`;

  it("Reserve first: the delete waits, then answers has_open_orders with the order as reserved", async () => {
    const id = await someone();
    const o = await draft(id);
    const first = await holdAfter(staff, reserve(o));
    const second = await waits(owner, await deleting(id));
    expect(answered(await first.finish()).ok).toBe(true);
    expect(answered(await second.run)).toMatchObject({
      reason: "has_open_orders",
      orders: [{ id: o, state: "reserved" }],
    });
    await untouched(id);
  });

  it("the delete first: a draft is open, so it is refused; Reserve waits for it, then goes through", async () => {
    const id = await someone();
    const o = await draft(id);
    const first = await holdAfter(owner, await deleting(id));
    const second = await waits(staff, reserve(o));
    expect(answered(await first.finish())).toMatchObject({ reason: "has_open_orders", orders: [{ id: o, state: "draft" }] });
    expect(answered(await second.run).ok).toBe(true);
    expect(statusOf(o)).toBe("booked");
    await untouched(id);
  });
});

describe("N3: a merge into the customer, and a merge of them", () => {
  const merging = async (keep: string, merge: string) => mergeSql(shop, await mergeRequest(keep, merge));

  it("into, the merge first: the delete is stale; sent again it erases both", async () => {
    const [id, other] = [await someone(), await someone()];
    const old = await deleting(id);
    const first = await holdAfter(owner, await merging(id, other));
    const second = await waits(owner, old);
    expect(answered(await first.finish()).ok).toBe(true);
    expect(answered(await second.run)).toEqual({ ok: false, reason: "stale" });
    expect((await deleteCustomer(shop, id)).ok).toBe(true);
    await erased(id);
    expect(historyOf(other)).not.toMatch(marked("40404"));
  });

  it("into, the delete first: the merge is answered anonymised, and the other customer is as they were", async () => {
    const [id, other] = [await someone(), await someone()];
    const second = merging(id, other);
    const sql = await second;
    const first = await holdAfter(owner, await deleting(id));
    const merge = await waits(owner, sql);
    expect(answered(await first.finish()).ok).toBe(true);
    expect(answered(await merge.run)).toEqual({ ok: false, reason: "anonymised", customer_id: id });
    await erased(id);
    await untouched(other);
  });

  it("of, the merge first: the delete is answered merged, with who to delete; deleting them erases both", async () => {
    const [id, other] = [await someone(), await someone()];
    const old = await deleting(id);
    const first = await holdAfter(owner, await merging(other, id));
    const second = await waits(owner, old);
    expect(answered(await first.finish()).ok).toBe(true);
    expect(answered(await second.run)).toEqual({ ok: false, reason: "merged", merged_into: other });
    expect((await deleteCustomer(shop, other)).ok).toBe(true);
    await erased(other);
    expect(JSON.stringify(await rowOf(id)) + historyOf(id)).not.toMatch(marked("40404"));
  });

  it("of, the delete first: the merge is answered anonymised, and nothing of the customer reaches the other", async () => {
    const id = await someone();
    const other = await person(shop);
    const sql = await merging(other, id);
    const first = await holdAfter(owner, await deleting(id));
    const second = await waits(owner, sql);
    expect(answered(await first.finish()).ok).toBe(true);
    expect(answered(await second.run)).toEqual({ ok: false, reason: "anonymised", customer_id: id });
    await erased(id);
    expect(JSON.stringify(await rowOf(other))).not.toMatch(marked("40404"));
  });
});

describe("N4: a scooter added to the customer's returned order", () => {
  const adding = async (orderId: string) =>
    `platform.add_to_order('${shop.id}', '${orderId}', ${json({ lines: [await line()] })})`;

  it("the scooter first: the delete waits, then answers has_open_orders", async () => {
    const id = await someone();
    const { orderId } = await returned(shop, id);
    const first = await holdAfter(staff, await adding(orderId));
    const second = await waits(owner, await deleting(id));
    expect(answered(await first.finish()).ok).toBe(true);
    expect(answered(await second.run)).toMatchObject({ reason: "has_open_orders", orders: [{ id: orderId, state: "mixed" }] });
    await untouched(id);
  });

  it("the delete first: the scooter waits, then is refused customer_anonymised, and is not on the order", async () => {
    const id = await someone();
    const { orderId } = await returned(shop, id);
    const first = await holdAfter(owner, await deleting(id));
    const second = await waits(staff, await adding(orderId));
    expect(answered(await first.finish()).ok).toBe(true);
    const ran = await second.run;
    expect(ran.failed || JSON.stringify(answered(ran))).toContain("customer_anonymised");
    expect(sqlValue(`select count(*) from platform.rentals where order_id = '${orderId}';`)).toBe("1");
    await erased(id);
  });
});

describe("N5: a payment on an order with ฿500 owed: neither waits", () => {
  const owing = async () => {
    const id = await someone();
    const { orderId } = await returned(shop, id, baht(500));
    const pay = `platform.record_payment('${shop.id}', ${json({
      order_id: orderId, amount: baht(500), method: "cash", idempotency_key: randomUUID(),
    })})`;
    return { id, orderId, pay, remove: await deleting(id, { acknowledge_money: true }) };
  };

  it("the delete first", async () => {
    const { id, orderId, pay, remove } = await owing();
    const first = await holdAfter(owner, remove);
    expect(answered(await runs(staff, pay)).ok).toBe(true);
    expect(answered(await first.finish()).ok).toBe(true);
    expect(await money(shop, orderId)).toMatchObject({ paid: baht(500), open: 0 });
    await erased(id);
  });

  it("the payment first", async () => {
    const { id, orderId, pay, remove } = await owing();
    const first = await holdAfter(staff, pay);
    expect(answered(await runs(owner, remove)).ok).toBe(true);
    expect(answered(await first.finish()).ok).toBe(true);
    expect(await money(shop, orderId)).toMatchObject({ paid: baht(500), open: 0 });
    await erased(id);
  });
});

it("N6: two deletes of one customer: the second waits, then answers anonymised", async () => {
  const id = await someone();
  const sql = await deleting(id);
  const first = await holdAfter(owner, sql);
  const second = await waits(owner, sql);
  expect(answered(await first.finish()).ok).toBe(true);
  expect(answered(await second.run)).toEqual({ ok: false, reason: "anonymised" });
  await erased(id);
});

describe("N7: the delete of the caller's own user, who also added the customer", () => {
  const removed = (id: string) => `delete from ${AUTH_USERS} where id = '${id}'`;
  // The user is wiped and disabled, never removed: the customer names them.
  const wiped = (id: string) => sqlValue(`select disabled_at is not null from platform.users where id = '${id}';`);
  const second = async (named = true) => {
    const user = await createUser("delete-owner", { via: "feeder" });
    users.push(user);
    const { error } = await service
      .from("memberships").insert({ tenant_id: shop.id, user_id: user.id, role: "owner" }).select("id");
    if (error) throw new Error(error.message);
    return { user: user.id, id: named ? await someone({ created_by: user.id }) : "" };
  };

  it("the customer's delete first: the user's waits at the user's row, then wipes the user; both are done", async () => {
    const { user, id } = await second();
    const first = await holdAfter(user, await deleting(id));
    const other = await waits(null, removed(user));
    expect(answered(await first.finish()).ok).toBe(true);
    expect((await other.run).failed).toBe("");
    expect(wiped(user)).toBe("t");
    await erased(id);
    expect((await rowOf(id)).anonymised_by).toBe(user);
  });

  it("the user's delete first, a user nothing names: the customer's waits, the user is gone: role_not_allowed, nothing written", async () => {
    const { user } = await second(false);
    const id = await someone();
    const sql = await deleting(id);
    const first = await holdAfter(null, removed(user));
    const other = await waits(user, sql);
    expect((await first.finish()).failed).toBe("");
    expect(sqlValue(`select count(*) from platform.users where id = '${user}';`)).toBe("0");
    expect((await other.run).failed).toContain("role_not_allowed");
    await untouched(id);
  });

  // The wipe changes no key of the user's row, so the customer's delete, which
  // takes that row for key share, doesn't wait for one that is under way.
  it("the user's delete first, wiped but not committed: the customer's doesn't wait, and both are done", async () => {
    const { user, id } = await second();
    const sql = await deleting(id);
    const first = await holdAfter(null, removed(user));
    expect(answered(await runs(user, sql)).ok).toBe(true);
    expect((await first.finish()).failed).toBe("");
    expect(wiped(user)).toBe("t");
    await erased(id);
  });

  it("the user's delete first, committed while the customer's is at the history: its audit event is refused, and nothing is written", async () => {
    const { user, id } = await second();
    const sql = await deleting(id);
    const event = sqlValue(`select min(id) from platform.audit_events where entity_id = '${id}';`);
    const first = await holdAfter(null, removed(user));
    const row = await holdRow(`select 1 from platform.audit_events where id = ${event} for update;`);
    const other = await waits(user, sql);
    expect((await first.finish()).failed).toBe("");
    await row.release();
    expect((await other.run).failed).toContain("audit_not_allowed");
    expect(wiped(user)).toBe("t");
    await untouched(id);
  });

  it("the user's delete first, stopped with the user's row in hand: the customer's waits for it; then one of the outcomes above, whole, and no deadlock", async () => {
    const { user, id } = await second();
    const sql = await deleting(id);
    // A third session holds the customer the user's delete reads for its key.
    const row = await holdRow(`select 1 from platform.customers where id = '${id}' for update;`);
    const first = await waits(null, removed(user));
    const other = await waits(user, sql);
    await until(`select 'yes' from pg_stat_activity m, pg_stat_activity d
      where m.query like '%${other.marker}%' and d.query like '%${first.marker}%'
        and m.pid <> pg_backend_pid() and d.pid <> pg_backend_pid()
        and d.pid = any (pg_blocking_pids(m.pid));`);
    await row.release();
    expect((await first.run).failed).toBe("");
    const done = await other.run;
    expect(wiped(user)).toBe("t");
    if (done.failed) {
      expect(done.failed).toMatch(/role_not_allowed|audit_not_allowed/);
      await untouched(id);
    } else {
      expect(answered(done).ok).toBe(true);
      await erased(id);
    }
  });

  it("the user's delete in the middle of the customer's: it waits at the user's row, holding nothing the other still needs", async () => {
    const { user, id } = await second();
    const event = sqlValue(`select min(id) from platform.audit_events where entity_id = '${id}';`);
    // The customer's delete stands at a history row, the customer in hand.
    const row = await holdRow(`select 1 from platform.audit_events where id = ${event} for update;`);
    const first = await waits(user, await deleting(id));
    const other = await waits(null, removed(user));
    await row.release();
    expect(answered(await first.run).ok).toBe(true);
    expect((await other.run).failed).toBe("");
    expect(wiped(user)).toBe("t");
    await erased(id);
  });
});

describe("N7b: the delete of a user who isn't the caller, but who added the customer and wrote their history", () => {
  const removed = (id: string) => `delete from ${AUTH_USERS} where id = '${id}'`;
  const wiped = (id: string) => sqlValue(`select disabled_at is not null from platform.users where id = '${id}';`);
  const actors = (id: string, user: string) =>
    Number(sqlValue(`select count(*) from platform.audit_events where entity_id = '${id}' and actor = '${user}';`));
  /** A member who added the customer, and saved them `saves` times, details and all. */
  const author = async (saves = 2) => {
    const user = await createUser("delete-author", { via: "feeder" });
    users.push(user);
    const { error } = await service
      .from("memberships").insert({ tenant_id: shop.id, user_id: user.id, role: "staff" }).select("id");
    if (error) throw new Error(error.message);
    const id = await someone({ created_by: user.id });
    for (const notes of ["Saved 40404", "Again 40404"].slice(0, saves)) {
      const saved = answered(await runs(user.id, `platform.save_customer('${shop.id}', ${json({ id, notes, phone: `${notes} 1` })})`));
      expect(saved.ok).toBe(true);
    }
    expect(actors(id, user.id)).toBe(saves);
    return { user: user.id, id };
  };
  const whole = async (user: string, id: string, saves = 2) => {
    expect(wiped(user)).toBe("t");
    await erased(id);
    expect(await rowOf(id)).toMatchObject({ created_by: user, anonymised_by: owner });
    // Who did what stays: the wiped user's row is still there to name.
    expect(actors(id, user)).toBe(saves);
    expect(historyOf(id)).toContain("anonymise");
  };

  // A history row that names the user is reason enough to wipe and not to
  // remove, so the user's delete never comes to ask for the customer.
  it("in the middle of the customer's: the user's doesn't wait, and wipes the user; both whole", async () => {
    const { user, id } = await author();
    const event = sqlValue(`select max(id) from platform.audit_events where entity_id = '${id}';`);
    // The customer's delete stands at a history row the user wrote. "for no
    // key update" still stops that update. "for update" would also stop the
    // user's delete, awaited below while the row is held: its key check takes
    // whichever row naming the user it finds first "for key share".
    const row = await holdRow(`select 1 from platform.audit_events where id = ${event} for no key update;`);
    const first = await waits(owner, await deleting(id));
    expect((await runs(null, removed(user))).failed).toBe("");
    expect(wiped(user)).toBe("t");
    await row.release();
    expect(answered(await first.run).ok).toBe(true);
    await whole(user, id);
  });

  it("a user who only added the customer, in the middle of the customer's: the user's waits at the customer, then wipes the user; both whole", async () => {
    const { user, id } = await author(0);
    const first = await holdAfter(owner, await deleting(id));
    const other = await waits(null, removed(user));
    expect(answered(await first.finish()).ok).toBe(true);
    expect((await other.run).failed).toBe("");
    await whole(user, id, 0);
  });

  it("the user's first, wiped but not committed: the customer's doesn't wait for it; both whole", async () => {
    const { user, id } = await author();
    const sql = await deleting(id);
    const first = await holdAfter(null, removed(user));
    expect(answered(await runs(owner, sql)).ok).toBe(true);
    expect((await first.finish()).failed).toBe("");
    await whole(user, id);
  });

  it("a user who only added the customer, the user's first, waiting at the customer with the user's row in hand: both go through, whole", async () => {
    const { user, id } = await author(0);
    const sql = await deleting(id);
    const row = await holdRow(`select 1 from platform.customers where id = '${id}' for update;`);
    const first = await waits(null, removed(user));
    const other = await waits(owner, sql);
    await row.release();
    expect((await first.run).failed).toBe("");
    expect(answered(await other.run).ok).toBe(true);
    await whole(user, id, 0);
  });
});

describe("N8: save_customer() and set_customer_flag()", () => {
  const work: Record<string, (id: string, at?: string) => string> = {
    "save_customer()": (id, at) =>
      `platform.save_customer('${shop.id}', ${json({ id, notes: "Saved 40404", ...(at ? { expected_updated_at: at } : {}) })})`,
    "set_customer_flag()": (id, at) =>
      `platform.set_customer_flag('${shop.id}', ${json({
        customer_id: id, do_not_rent: true, reason: "Flag 40404", ...(at ? { expected_updated_at: at } : {}),
      })})`,
  };
  for (const [what, make] of Object.entries(work)) {
    it(`${what} first: the delete is stale; sent again it erases what was saved`, async () => {
      const id = await someone();
      const old = await deleting(id);
      const first = await holdAfter(owner, make(id));
      const second = await waits(owner, old);
      expect(answered(await first.finish()).ok).toBe(true);
      expect(answered(await second.run)).toEqual({ ok: false, reason: "stale" });
      expect((await deleteCustomer(shop, id)).ok).toBe(true);
      await erased(id);
    });

    it(`the delete first: ${what} is answered anonymised, and writes nothing`, async () => {
      const id = await someone();
      const first = await holdAfter(owner, await deleting(id));
      const second = await waits(owner, make(id));
      expect(answered(await first.finish()).ok).toBe(true);
      expect(answered(await second.run)).toMatchObject({ ok: false, reason: "anonymised" });
      await erased(id);
    });
  }
});

describe("S1: the shop's own delete", () => {
  const keepAudit = (what: "disable" | "enable") =>
    sqlValue(`alter table platform.audit_events ${what} trigger user;`);
  // The shop's row, its audit rows (their key has no cascade), then the shop.
  const removeShop = (id: string) =>
    [
      `select 1 from platform.tenants where id = '${id}' for update`,
      `delete from platform.audit_events where tenant_id = '${id}'; delete from platform.tenants where id = '${id}';`,
    ] as const;
  const gone = (id: string) => sqlValue(`select count(*) from platform.tenants where id = '${id}';`);
  const doomed = async () => {
    const other = await createTenant("delete-doomed");
    return { other, call: deleteSql(other, await deleteRequest(await person(other, PERSONAL))) };
  };

  for (const customerFirst of [true, false])
    it(`${customerFirst ? "the customer's first: the shop's waits at the shop's row, then deletes it" : "the shop's first: the customer's waits at the shop's row, then finds no customer"}`, async () => {
      const { other, call } = await doomed();
      let first: Awaited<ReturnType<typeof holdAfter>> | undefined;
      keepAudit("disable");
      try {
        if (customerFirst) {
          first = await holdAfter(other.members.owner.id, call);
          const second = await waits(null, ...removeShop(other.id));
          expect(answered(await first.finish()).ok).toBe(true);
          expect((await second.run).failed).toBe("");
        } else {
          first = await holdAfter(null, ...removeShop(other.id));
          const second = await waits(other.members.owner.id, call);
          expect((await first.finish()).failed).toBe("");
          expect(answered(await second.run)).toEqual({ ok: false, reason: "not_found" });
        }
        expect(gone(other.id)).toBe("0");
      } finally {
        await letGo(first);
        keepAudit("enable");
        await deleteTenant(other);
      }
    });
});

it("T1: the customer's row held for longer than 6 seconds: 55P03, which the app answers as try again; nothing is written", async () => {
  const id = await someone();
  const old = [await rowOf(id), historyOf(id)];
  const row = await holdRow(`select 1 from platform.customers where id = '${id}' for key share;`);
  const called = await callDelete(shop.members.owner.db, shop, await deleteRequest(id));
  expect(called.error?.code).toBe("55P03");
  await row.release();
  expect([await rowOf(id), historyOf(id)]).toEqual(old);
});

it("no deadlock in any of them", () => {
  expect(deadlocks()).toBe(before);
});
