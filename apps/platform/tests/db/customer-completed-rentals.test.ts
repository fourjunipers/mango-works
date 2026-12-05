/**
 * Phase 3 stage 12: platform.customer_completed_rentals(tenant, customer)
 * (migration 20261209000100, docs/phase-3-plan.md §5.1, §3.1). The one way
 * the app reads a customer's completed rentals, for the returning-customer
 * discount: a read-only wrapper of platform_private.completed_rentals().
 *
 *   - Who: owners, managers and staff of the shop and the server; never a
 *     mechanic, a driver, another shop's members, a signed-in stranger, a
 *     Moto Mangos customer or a signed-out visitor (no grant).
 *   - A customer of another shop answers exactly as one that doesn't
 *     exist (`not_found`), so the call can't be used to probe.
 *   - The count is order_view()'s for the same customer.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  anonClient,
  createTenant,
  createUser,
  type Db,
  deleteTenant,
  deleteUser,
  serviceClient,
  sql,
  type TestTenant,
  type TestUser,
} from "./helpers";
import {
  answer,
  customer,
  minutes,
  order,
  pickUp,
  returnRental,
  vehicle,
} from "./order-status";
import { orderView, read } from "./order-reads";

type Scene = {
  shop: TestTenant;
  customerId: string;
  orderId: string;
};

let a: Scene;
let b: Scene;
let stranger: TestUser;
/** A Moto Mangos customer: signed in, a renter's profile, no place in any shop. */
let renter: TestUser;

/** A shop whose customer has returned one rental and has one reserved. */
async function scene(label: string): Promise<Scene> {
  const shop = await createTenant(label);
  const bikes = await vehicle(shop, 2);
  const who = await customer(shop);
  const done = await order(
    shop,
    [{ product: bikes.id, from: minutes(-120), to: minutes(60), unit: bikes.units[0] }],
    { customer: who },
  );
  await answer(pickUp(shop.members.staff.db, shop, done.orderId));
  await answer(
    returnRental(shop.members.staff.db, shop, done.orderId, done.rentalIds[0]),
  );
  await order(
    shop,
    [
      {
        product: bikes.id,
        from: minutes(60 * 500),
        to: minutes(60 * 510),
        unit: bikes.units[1],
      },
    ],
    { customer: who },
  );
  return { shop, customerId: who, orderId: done.orderId };
}

beforeAll(async () => {
  [a, b, stranger, renter] = await Promise.all([
    scene("ccr-a"),
    scene("ccr-b"),
    createUser("ccr-stranger"),
    createUser("ccr-renter"),
  ]);
}, 180_000);

afterAll(async () => {
  await Promise.all([deleteTenant(a?.shop), deleteTenant(b?.shop)]);
  await Promise.all([deleteUser(stranger), deleteUser(renter)]);
}, 180_000);

const ask = (client: Db, tenantId: string, customerId: string | null) =>
  read<{ ok: boolean; completed_rentals?: number; reason?: string }>(
    client,
    "customer_completed_rentals",
    { p_tenant_id: tenantId, p_customer_id: customerId },
  );

describe("who may ask", () => {
  it("owners, managers and staff of the shop and the server get the count; every other caller of either shop is not_allowed", async () => {
    for (const s of [a, b]) {
      const other = s === a ? b : a;
      const callers: [string, Db, boolean][] = [
        ["owner", s.shop.members.owner.db, true],
        ["manager", s.shop.members.manager.db, true],
        ["staff", s.shop.members.staff.db, true],
        ["mechanic", s.shop.members.mechanic.db, false],
        ["driver", s.shop.members.driver.db, false],
        ["other shop's owner", other.shop.members.owner.db, false],
        ["other shop's manager", other.shop.members.manager.db, false],
        ["other shop's staff", other.shop.members.staff.db, false],
        ["other shop's mechanic", other.shop.members.mechanic.db, false],
        ["other shop's driver", other.shop.members.driver.db, false],
        ["stranger", stranger.db, false],
        ["Moto Mangos customer", renter.db, false],
        ["server", serviceClient(), true],
      ];
      for (const [who, client, allowed] of callers) {
        const got = await ask(client, s.shop.id, s.customerId);
        expect(got, `${s.shop.slug} as ${who}`).toEqual(
          allowed
            ? { ok: true, completed_rentals: 1 }
            : { ok: false, reason: "not_allowed" },
        );
      }
    }
  });

  it("a signed-out visitor can't call it at all", async () => {
    const { error } = await anonClient().rpc(
      "customer_completed_rentals" as never,
      { p_tenant_id: a.shop.id, p_customer_id: a.customerId } as never,
    );
    expect(error?.code).toBe("42501");
  });
});

describe("the customer must be the shop's", () => {
  it("another shop's customer answers exactly as one that doesn't exist, for members and the server", async () => {
    for (const client of [
      a.shop.members.owner.db,
      a.shop.members.staff.db,
      serviceClient(),
    ]) {
      const theirs = await ask(client, a.shop.id, b.customerId);
      const nobody = await ask(
        client,
        a.shop.id,
        "00000000-0000-4000-8000-000000000000",
      );
      const none = await ask(client, a.shop.id, null);
      expect(theirs).toEqual({ ok: false, reason: "not_found" });
      expect(nobody).toEqual(theirs);
      expect(none).toEqual(theirs);
    }
  });

  it("a shop that doesn't exist is not_allowed for a member and not_found for the server", async () => {
    const missing = "00000000-0000-4000-8000-000000000001";
    expect(await ask(a.shop.members.owner.db, missing, a.customerId)).toEqual({
      ok: false,
      reason: "not_allowed",
    });
    expect(await ask(serviceClient(), missing, a.customerId)).toEqual({
      ok: false,
      reason: "not_found",
    });
  });
});

describe("the count", () => {
  it("is order_view()'s for the same customer, and follows a second return", async () => {
    const view = async () =>
      (
        (await orderView(a.shop.members.staff.db, a.shop, a.orderId)) as unknown as {
          customer: { completed_rentals: number };
        }
      ).customer.completed_rentals;
    const count = async () =>
      (await ask(a.shop.members.staff.db, a.shop.id, a.customerId))
        .completed_rentals;
    expect(await count()).toBe(await view());
    expect(await count()).toBe(1);

    const bikes = await vehicle(a.shop, 1);
    const again = await order(
      a.shop,
      [{ product: bikes.id, from: minutes(-90), to: minutes(90), unit: bikes.units[0] }],
      { customer: a.customerId },
    );
    await answer(pickUp(a.shop.members.staff.db, a.shop, again.orderId));
    await answer(
      returnRental(a.shop.members.staff.db, a.shop, again.orderId, again.rentalIds[0]),
    );
    expect(await count()).toBe(2);
    expect(await count()).toBe(await view());
  });

  it("is a read: it is stable, takes no lock and writes nothing", () => {
    const { out } = sql(`
      select p.provolatile::text || ' ' || p.prosecdef || ' '
        || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p
      where p.oid = 'platform.customer_completed_rentals(uuid, uuid)'::regprocedure;
    `);
    expect(out.trim()).toBe('s true search_path=""');
  });
});
