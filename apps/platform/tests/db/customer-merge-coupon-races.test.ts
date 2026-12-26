/**
 * Customer profiles, PR 4: platform.merge_customers() against what works on
 * the merged customer's orders, coupon uses and messages (migration
 * 20270101002700; the plan's races M7, M9 to M12 and M14). How each is
 * forced: see customer-merge-races.test.ts.
 *
 * Its own shop; people are made up.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  acceptCoupons,
  answered,
  baht,
  customerOf,
  type Fields,
  holdAfter,
  holdRow,
  json,
  mergeInto,
  mergeRequest,
  mergeSql,
  onceEach,
  ordersOf,
  person,
  rowOf,
  runs,
  THAILAND,
  usesOf,
  waits,
} from "./customer-merge";
import {
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  holdJobsOffForFile,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { money, serverPays } from "./ledger";
import { outbox, outUntil, queueAndPress as queueDue, ts } from "./order-jobs";
import {
  answer,
  deadlocks,
  minutes,
  order,
  pickUp,
  reservationStates,
  returnRental,
  runOut,
  service,
  statusOf,
  vehicle,
} from "./order-status";

vi.setConfig(GATE_TIMEOUTS);
holdJobsOffForFile();

let shop: TestTenant;
let owner: string;
let staff: string;
let before: number;

beforeAll(async () => {
  shop = await createTenant("merge-coupons", THAILAND);
  owner = shop.members.owner.id;
  staff = shop.members.staff.id;
  await acceptCoupons(shop);
  before = deadlocks();
}, 120_000);

afterAll(async () => {
  await deleteTenant(shop);
}, 120_000);

const TRY_AGAIN = { ok: false, reason: "try_again" };
const pair = async () => [await person(shop), await person(shop)] as const;
type Action = "draft" | "hold" | "reserve";
const request = (customer: string, product: string, action: Action, coupon?: string): Fields => {
  const now = Date.now();
  return {
    channel: "walk_in",
    mode: "staff",
    action,
    customer_id: customer,
    ...(coupon ? { coupon: { coupon_id: coupon, amount: baht(300) } } : {}),
    lines: [
      {
        product_id: product,
        location_id: shop.locationId,
        quantity: 1,
        starts_at: minutes(60, now).toISOString(),
        ends_at: minutes(600, now).toISOString(),
      },
    ],
  };
};
const createSql = (customer: string, product: string, action: Action, coupon?: string) =>
  `platform.create_order('${shop.id}', ${json(request(customer, product, action, coupon))})`;
async function made(customer: string, action: Action, coupon?: string, product?: string): Promise<string> {
  const bike = product ?? (await vehicle(shop)).id;
  const { data, error } = await shop.members.staff.db.rpc("create_order", {
    p_tenant_id: shop.id,
    p_order: request(customer, bike, action, coupon) as never,
  });
  const done = data as unknown as { ok: boolean; order_id: string };
  if (error || !done.ok) throw new Error(JSON.stringify(error ?? data));
  return done.order_id;
}
const merging = async (keep: string, merge: string) => mergeSql(shop, await mergeRequest(keep, merge));

describe("M7: Reserve of the merged customer's draft with a once-each coupon the kept customer has used", () => {
  const reserve = (id: string) => `platform.reserve_order('${shop.id}', '${id}')`;
  const ready = async () => {
    const [keep, merge] = await pair();
    const coupon = await onceEach(shop);
    return { keep, merge, used: await made(keep, "reserve", coupon), draft: await made(merge, "draft", coupon) };
  };

  it("the merge first: Reserve answers try_again, then coupon_used_up; no use names the merged customer", async () => {
    const { keep, merge, used, draft } = await ready();
    const first = await holdAfter(owner, await merging(keep, merge));
    const second = await waits(staff, reserve(draft));
    expect(answered(await first.finish())).toMatchObject({ ok: true, orders_moved: 1 });
    const ran = await second.run;
    // reserve_core() raises it (P0001), as it does a customer not found.
    if (ran.failed) expect(ran.failed).toContain("try_again");
    else expect(answered(ran)).toMatchObject(TRY_AGAIN);
    expect(answered(await runs(staff, reserve(draft)))).toMatchObject({ ok: false, reason: "coupon_used_up" });
    expect([usesOf(keep), usesOf(merge), statusOf(draft)]).toEqual([`${used} live`, "", "draft"]);
  });

  it("Reserve first: the merge waits at the order, then follows, and the kept customer has both uses", async () => {
    const { keep, merge, used, draft } = await ready();
    const first = await holdAfter(staff, reserve(draft));
    const second = await waits(owner, await merging(keep, merge));
    expect(answered(await first.finish()).ok).toBe(true);
    expect(answered(await second.run)).toMatchObject({ ok: true, orders_moved: 1 });
    expect(usesOf(keep).split(",").sort()).toEqual([`${used} live`, `${draft} live`].sort());
    expect([usesOf(merge), statusOf(draft)]).toEqual(["", "booked"]);
  });
});

describe("the kept customer gets a use of a once-each coupon while the merge brings another", () => {
  const useOf = async (customer: string) => {
    const coupon = await onceEach(shop);
    return { coupon, used: await made(customer, "reserve", coupon) };
  };

  it("Reserve of the kept customer's draft, the merge first: it waits at the coupon, then is answered coupon_used_up", async () => {
    const [keep, merge] = await pair();
    const { coupon, used } = await useOf(merge);
    const draft = await made(keep, "draft", coupon);
    const first = await holdAfter(owner, await merging(keep, merge));
    const second = await waits(staff, `platform.reserve_order('${shop.id}', '${draft}')`);
    expect(answered(await first.finish())).toMatchObject({ ok: true, orders_moved: 1 });
    expect(answered(await second.run)).toMatchObject({ ok: false, reason: "coupon_used_up" });
    expect([usesOf(keep), statusOf(draft)]).toEqual([`${used} live`, "draft"]);
  });

  it("Reserve of the kept customer's draft first: the merge waits at the coupon, then brings the second use", async () => {
    const [keep, merge] = await pair();
    const { coupon, used } = await useOf(merge);
    const draft = await made(keep, "draft", coupon);
    const first = await holdAfter(staff, `platform.reserve_order('${shop.id}', '${draft}')`);
    const second = await waits(owner, await merging(keep, merge));
    expect(answered(await first.finish()).ok).toBe(true);
    expect(answered(await second.run)).toMatchObject({ ok: true, orders_moved: 1 });
    expect(usesOf(keep).split(",").sort()).toEqual([`${used} live`, `${draft} live`].sort());
    expect(statusOf(draft)).toBe("booked");
  });

  const moveSql = (orderId: string, customer: string) =>
    `platform.save_order('${shop.id}', '${orderId}', ${json({ customer_id: customer })})`;

  it("save_order() moving a third customer's order onto the kept one, the merge first: it waits at the coupon, then is answered coupon_used_up, the order and its use as they were", async () => {
    const [keep, merge] = await pair();
    const third = await person(shop);
    const { coupon, used } = await useOf(merge);
    const id = await made(third, "reserve", coupon);
    const first = await holdAfter(owner, await merging(keep, merge));
    const second = await waits(staff, moveSql(id, keep));
    expect(answered(await first.finish())).toMatchObject({ ok: true, orders_moved: 1 });
    expect(answered(await second.run)).toMatchObject({ ok: false, reason: "coupon_used_up" });
    expect([customerOf(id), usesOf(third), usesOf(keep)]).toEqual([third, `${id} live`, `${used} live`]);
  });

  it("save_order() moving a third customer's order onto the kept one first: the merge waits at the coupon, then brings the second use", async () => {
    const [keep, merge] = await pair();
    const third = await person(shop);
    const { coupon, used } = await useOf(merge);
    const id = await made(third, "reserve", coupon);
    const first = await holdAfter(staff, moveSql(id, keep));
    const second = await waits(owner, await merging(keep, merge));
    expect(answered(await first.finish()).ok).toBe(true);
    expect(answered(await second.run)).toMatchObject({ ok: true, orders_moved: 1 });
    expect([customerOf(id), usesOf(third)]).toEqual([keep, ""]);
    expect(usesOf(keep).split(",").sort()).toEqual([`${used} live`, `${id} live`].sort());
  });
});

describe("an addition, a confirm and a cancel of the merged customer's order take turns with the merge at the order", () => {
  type Work = { id: string; sql: string; after: (keep: string) => void };
  const works: Record<string, (merge: string) => Promise<Work>> = {
    "add_to_order()": async (merge) => {
      const id = await made(merge, "reserve");
      const added = (await vehicle(shop)).id;
      const [line] = request(merge, added, "reserve").lines as Fields[];
      return {
        id,
        sql: `platform.add_to_order('${shop.id}', '${id}', ${json({ lines: [line] })})`,
        after: () => {
          expect(
            sqlValue(`select count(*) from platform.rentals where order_id = '${id}' and status = 'booked';`),
          ).toBe("2");
          expect(reservationStates(id)).toBe("reserved,reserved");
        },
      };
    },
    "confirm_hold(), through confirm_order(), with a coupon,": async (merge) => {
      const id = await made(merge, "hold", await onceEach(shop));
      return {
        id,
        sql: `platform.confirm_order('${shop.id}', '${id}')`,
        after: (keep) =>
          expect([statusOf(id), reservationStates(id), usesOf(keep)]).toEqual(["booked", "reserved", `${id} live`]),
      };
    },
    "cancel_order() giving the use back": async (merge) => {
      const id = await made(merge, "reserve", await onceEach(shop));
      return {
        id,
        sql: `platform.cancel_order('${shop.id}', '${id}', 'shop', 'shop_request')`,
        after: (keep) =>
          expect([statusOf(id), reservationStates(id), usesOf(keep)]).toEqual([
            "canceled",
            "cancelled",
            `${id} released`,
          ]),
      };
    },
  };
  for (const [what, make] of Object.entries(works)) {
    it(`${what} first: the merge waits, then moves the order as it became`, async () => {
      const [keep, merge] = await pair();
      const work = await make(merge);
      const first = await holdAfter(staff, work.sql);
      const second = await waits(owner, await merging(keep, merge));
      expect(answered(await first.finish()).ok).toBe(true);
      expect(answered(await second.run)).toMatchObject({ ok: true, orders_moved: 1 });
      expect([customerOf(work.id), usesOf(merge)]).toEqual([keep, ""]);
      work.after(keep);
    });

    it(`the merge first: ${what} waits, then is done on the kept customer's order`, async () => {
      const [keep, merge] = await pair();
      const work = await make(merge);
      const first = await holdAfter(owner, await merging(keep, merge));
      const second = await waits(staff, work.sql);
      expect(answered(await first.finish())).toMatchObject({ ok: true, orders_moved: 1 });
      expect(answered(await second.run).ok).toBe(true);
      expect([customerOf(work.id), usesOf(merge)]).toEqual([keep, ""]);
      work.after(keep);
    });
  }
});

describe("M9: a payment, a return and a coupon swap on one of its orders take turns with the merge", () => {
  const payment = async (merge: string) => {
    const bike = await vehicle(shop);
    const now = Date.now();
    const o = await order(shop, [{ product: bike.id, from: minutes(60, now), to: minutes(600, now) }], {
      customer: merge,
      charge: baht(900),
    });
    return {
      id: o.orderId,
      sql: `platform.record_payment('${shop.id}', ${json({
        order_id: o.orderId,
        amount: baht(300),
        method: "cash",
        idempotency_key: randomUUID(),
      })})`,
      after: async () => expect(await money(shop, o.orderId)).toMatchObject({ paid: baht(300), open: baht(600) }),
    };
  };
  const returned = async (merge: string) => {
    const bike = await vehicle(shop);
    const now = Date.now();
    const o = await order(shop, [{ product: bike.id, from: minutes(-30, now), to: minutes(600, now) }], {
      customer: merge,
      charge: baht(900),
    });
    await answer(pickUp(shop.members.staff.db, shop, o.orderId));
    await serverPays(shop, o.orderId, baht(900));
    return {
      id: o.orderId,
      sql: `platform.return_rental('${shop.id}', '${o.orderId}', '${o.rentalIds[0]}')`,
      after: async () => {
        expect(await money(shop, o.orderId)).toMatchObject({ paid: baht(900), open: 0 });
        expect(reservationStates(o.orderId)).toBe("returned");
      },
    };
  };
  const swapped = async (merge: string) => {
    const [old, next] = [await onceEach(shop), await onceEach(shop)];
    const id = await made(merge, "hold", old);
    return {
      id,
      sql: `platform.swap_order_coupon('${shop.id}', '${id}', ${json({
        coupon: { coupon_id: next, amount: baht(300) },
        priced_as: "booked",
      })})`,
      after: async (keep: string) => {
        expect(
          sqlValue(
            `select string_agg(coupon_id || ' ' || customer_id || ' ' || amount || ' ' || (released_at is null), ',' order by released_at nulls last) from platform.coupon_redemptions where booking_id = '${id}';`,
          ),
        ).toBe(`${old} ${keep} ${baht(300)} false,${next} ${keep} ${baht(300)} true`);
      },
    };
  };
  for (const [what, make] of Object.entries({ payment, return: returned, "coupon swap": swapped })) {
    it(`the ${what} first: the merge waits, then moves the order; the amounts are the ${what}'s`, async () => {
      const [keep, merge] = await pair();
      const work = await make(merge);
      const first = await holdAfter(staff, work.sql);
      const second = await waits(owner, await merging(keep, merge));
      expect(answered(await first.finish()).ok).toBe(true);
      expect(answered(await second.run)).toMatchObject({ ok: true, orders_moved: 1 });
      expect(customerOf(work.id)).toBe(keep);
      await work.after(keep);
    });
    it(`the merge first: the ${what} waits, then is done on the kept customer's order; the amounts are the same`, async () => {
      const [keep, merge] = await pair();
      const work = await make(merge);
      const first = await holdAfter(owner, await merging(keep, merge));
      const second = await waits(staff, work.sql);
      expect(answered(await first.finish())).toMatchObject({ ok: true, orders_moved: 1 });
      expect(answered(await second.run).ok).toBe(true);
      expect(customerOf(work.id)).toBe(keep);
      await work.after(keep);
    });
  }
});

describe("M10: the email queue, the sender and the archive job", () => {
  const dated = (id: string) => outbox(shop).filter((r) => r.payload.order_id === id && r.recipient === "customer");
  const overdue = async (customer: string) =>
    (await outUntil(shop, minutes(-5), customer)).orderId;
  // Send needs an address of the shop's for the answer.
  beforeAll(() => {
    sqlValue(`update platform.locations set email = 'shop@example.test' where tenant_id = '${shop.id}';`);
  });
  /** Send pressed for a late rental, with the address on the screen (20270101004070). */
  const press = (id: string, email: string) => {
    const key = sqlValue(`select key from platform_private.late_mails_core('${shop.id}', '${id}', now());`);
    return `platform.send_order_mail('${shop.id}', '${id}', '${JSON.stringify({ key, email, last: null })}'::jsonb)`;
  };

  it("Send first: the merge waits for its message's customer, then moves the message too", async () => {
    const keep = await person(shop);
    const merge = await person(shop, { email: "queue-first@example.test" });
    const id = await overdue(merge);
    const first = await holdAfter(owner, press(id, "queue-first@example.test"));
    const second = await waits(owner, await merging(keep, merge));
    expect(answered(await first.finish())).toMatchObject({ ok: true });
    expect(answered(await second.run)).toMatchObject({ ok: true, orders_moved: 1 });
    const rows = dated(id);
    expect(rows).toHaveLength(1);
    for (const row of rows) expect(row.customer_id).toBe(keep);
  });

  it("the merge first: Send waits, then finds the kept customer's address and not the one on the screen: nothing is written", async () => {
    const keep = await person(shop, { email: "kept@example.test" });
    const merge = await person(shop, { email: "merge-first@example.test" });
    const id = await overdue(merge);
    const send = press(id, "merge-first@example.test");
    const first = await holdAfter(owner, await merging(keep, merge));
    const second = await waits(owner, send);
    expect(answered(await first.finish())).toMatchObject({ ok: true, orders_moved: 1 });
    expect(answered(await second.run)).toEqual({ ok: false, reason: "email_changed" });
    expect(dated(id)).toEqual([]);
  });

  /** A message to the customer, queued and due. */
  const message = async (customer: string) => {
    const id = await overdue(customer);
    expect((await queueDue(shop, new Date())).ran).toBe(true);
    return String(dated(id)[0].id);
  };
  const claimSql = () => `platform.claim_outbox_messages(50, now(), 300, '${shop.id}')`;
  const claimed = (ran: { out: string; failed: string }) => {
    expect(ran.failed).toBe("");
    const line = ran.out.split("\n").find((l) => l.startsWith("{") && l.includes('"messages"'));
    return (JSON.parse(line!) as { messages: { id: number }[] }).messages.map((m) => String(m.id));
  };
  const named = (id: string) =>
    sqlValue(`select customer_id from platform.notification_outbox where id = ${id};`);

  it("the sender first: the merge waits for the message, then moves it", async () => {
    const keep = await person(shop);
    const merge = await person(shop, { email: "sender@example.test" });
    const id = await message(merge);
    const first = await holdAfter(null, claimSql());
    const second = await waits(owner, await merging(keep, merge));
    expect(claimed(await first.finish())).toContain(id);
    expect(answered(await second.run).ok).toBe(true);
    expect(named(id)).toBe(keep);
  });

  it("the merge first: the sender leaves the message for its next run, without waiting", async () => {
    const keep = await person(shop);
    const merge = await person(shop, { email: "sender@example.test" });
    const id = await message(merge);
    const first = await holdAfter(owner, await merging(keep, merge));
    expect(claimed(await runs(null, claimSql()))).not.toContain(id);
    expect(answered(await first.finish()).ok).toBe(true);
    expect(named(id)).toBe(keep);
    expect(claimed(await runs(null, claimSql()))).toContain(id);
  });

  const settled = async (customer: string) => {
    const out = await outUntil(shop, minutes(60), customer, baht(1));
    expect((await answer(returnRental(shop.members.staff.db, shop, out.orderId, out.rentalIds[0]))).ok).toBe(true);
    await serverPays(shop, out.orderId, baht(1));
    return out.orderId;
  };
  const archiveSql = () =>
    `platform_private.archive_settled_orders(${ts(minutes(60 * 24 * 60))}, 500, '${shop.id}')`;

  it("the archive job first: the merge waits for the order, then moves it", async () => {
    const [keep, merge] = await pair();
    const id = await settled(merge);
    const first = await holdAfter(null, archiveSql());
    const second = await waits(owner, await merging(keep, merge));
    expect((await first.finish()).failed).toBe("");
    expect(answered(await second.run)).toMatchObject({ ok: true, orders_moved: 1 });
    expect([customerOf(id), statusOf(id)]).toEqual([keep, "archived"]);
  });

  it("the merge first: the archive job skips the order, without waiting, and takes it on its next run", async () => {
    const [keep, merge] = await pair();
    const id = await settled(merge);
    const first = await holdAfter(owner, await merging(keep, merge));
    expect((await runs(null, archiveSql())).failed).toBe("");
    expect(answered(await first.finish()).ok).toBe(true);
    expect([customerOf(id), statusOf(id)]).toEqual([keep, "booked"]);
    expect((await runs(null, archiveSql())).failed).toBe("");
    expect(statusOf(id)).toBe("archived");
  });
});

/** Holds of the customer that have run out, each still with its coupon use. */
async function ranOut(customer: string, count: number) {
  const coupon = await onceEach(shop, { max_uses_per_customer: null });
  const holds: { id: string; product: string }[] = [];
  for (let i = 0; i < count; i++) {
    const product = (await vehicle(shop)).id;
    const id = await made(customer, "hold", coupon, product);
    runOut(id);
    holds.push({ id, product });
  }
  return holds;
}
const states = (ids: string[], state: string) => ids.map((id) => `${id} ${state}`).sort();

describe("M11: a new booking for the merged customer that settles their own run-out hold", () => {
  it("the booking first: the merge is answered try_again at the use, without waiting; sent again it moves both orders", async () => {
    const [keep, merge] = await pair();
    const [hold] = await ranOut(merge, 1);
    const first = await holdAfter(staff, createSql(merge, hold.product, "reserve"));
    expect(answered(await runs(owner, await merging(keep, merge)))).toEqual(TRY_AGAIN);
    expect(answered(await first.finish()).ok).toBe(true);
    expect((await rowOf(merge)).merged_into_id).toBeNull();
    expect(await mergeInto(shop, keep, merge)).toMatchObject({ ok: true, orders_moved: 2 });
    expect(usesOf(keep)).toBe(`${hold.id} released`);
  });

  it("the merge first: the booking waits at the use, then is refused customer_merged; the use is the kept customer's", async () => {
    const [keep, merge] = await pair();
    const [hold] = await ranOut(merge, 1);
    const first = await holdAfter(owner, await merging(keep, merge));
    const second = await waits(staff, createSql(merge, hold.product, "reserve"));
    expect(answered(await first.finish())).toMatchObject({ ok: true, orders_moved: 1 });
    expect((await second.run).failed).toContain("customer_merged");
    expect([ordersOf(keep), ordersOf(merge), usesOf(keep)]).toEqual([1, 0, `${hold.id} live`]);
  });
});

describe("M12: the sweep giving back two uses of the merged customer", () => {
  const sweepSql = () => `platform_private.release_expired_holds(now(), '${shop.id}')`;

  it("the sweep first: try_again, without waiting; sent again the merge moves both released uses", async () => {
    const [keep, merge] = await pair();
    const ids = (await ranOut(merge, 2)).map((h) => h.id);
    const first = await holdAfter(null, sweepSql());
    expect(answered(await runs(owner, await merging(keep, merge)))).toEqual(TRY_AGAIN);
    expect((await first.finish()).failed).toBe("");
    expect((await mergeInto(shop, keep, merge)).ok).toBe(true);
    expect(usesOf(keep).split(",").sort()).toEqual(states(ids, "released"));
  });

  it("the merge first: the sweep waits, then gives back both, now the kept customer's", async () => {
    const [keep, merge] = await pair();
    const ids = (await ranOut(merge, 2)).map((h) => h.id);
    const first = await holdAfter(owner, await merging(keep, merge));
    const second = await waits(null, sweepSql());
    expect(answered(await first.finish()).ok).toBe(true);
    expect((await second.run).failed).toBe("");
    expect([usesOf(keep).split(",").sort(), usesOf(merge)]).toEqual([states(ids, "released"), ""]);
  });
});

describe("M14: a new draft for the merged customer with a coupon they already have a live use of", () => {
  const ready = async (ids: string[] = [randomUUID(), randomUUID()]) => {
    const [keep, merge] = ids;
    await person(shop, { id: keep });
    await person(shop, { id: merge });
    const coupon = await onceEach(shop, { max_uses_per_customer: null });
    await made(merge, "reserve", coupon);
    return { keep, merge, coupon, product: (await vehicle(shop)).id };
  };

  it("the draft first: the merge waits at the customer, then answers try_again", async () => {
    const { keep, merge, coupon, product } = await ready();
    const first = await holdAfter(staff, createSql(merge, product, "draft", coupon));
    const second = await waits(owner, await merging(keep, merge));
    expect(answered(await first.finish()).ok).toBe(true);
    expect(answered(await second.run)).toEqual(TRY_AGAIN);
    expect((await mergeInto(shop, keep, merge)).orders_moved).toBe(2);
  });

  it("the merge first: the draft waits, then is refused customer_merged", async () => {
    const { keep, merge, coupon, product } = await ready();
    const first = await holdAfter(owner, await merging(keep, merge));
    const second = await waits(staff, createSql(merge, product, "draft", coupon));
    expect(answered(await first.finish())).toMatchObject({ ok: true, orders_moved: 1 });
    expect((await second.run).failed).toContain("customer_merged");
    expect(ordersOf(merge)).toBe(0);
  });

  it("in between: the merge holds the coupon and not yet the customer; the draft holds the customer and still gets the coupon's key (with the coupon taken for update, the two would wait for each other)", async () => {
    // The kept customer's id is the smaller, so the merge asks for it first;
    // a third session holds it, and the merge stands there, coupon in hand.
    const { keep, merge, coupon, product } = await ready([randomUUID(), randomUUID()].sort());
    const row = await holdRow(`select 1 from platform.customers where id = '${keep}' for update;`);
    const second = await waits(owner, await merging(keep, merge));
    // It does hold the coupon: nobody else can take it so now.
    expect(
      (await runs(null, `select 1 from platform.coupons where id = '${coupon}' for no key update nowait`)).failed,
    ).toContain("could not obtain lock");
    expect(answered(await runs(staff, createSql(merge, product, "draft", coupon))).ok).toBe(true);
    await row.release();
    expect(answered(await second.run)).toEqual(TRY_AGAIN);
    const names = await service.from("orders").select("id").eq("customer_id", merge);
    expect(names.data).toHaveLength(2);
  });
});

it("no deadlock in any of them", () => {
  expect(deadlocks()).toBe(before);
});
