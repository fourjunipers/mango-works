/**
 * Phase 3, stage 7: who may read what (docs/phase-3-plan.md §3.9, §3.10;
 * migration 20261204000100). Two shops, A and B, each with an order that
 * has a customer with contacts, money, a deposit and a booking at risk.
 *
 *   - Each read, each caller: A's owner, manager, staff, mechanic and
 *     driver, B's owner, a signed-in stranger, a signed-out visitor and the
 *     server. Order reads: owner, manager, staff and the server only. Unit
 *     reads (at risk, today board, timeline): every member of A, and for
 *     mechanics and drivers no customer and no money, by key and by value.
 *   - Cross-tenant, per read: A's people never see B's rows, whichever id
 *     they send; B's owner asking about A is not_allowed.
 *   - Grants: nothing to anon or PUBLIC; the private helpers to nobody
 *     signed in.
 *   - The staff permission settings reach the page through order_view's
 *     `may`, and follow the setting.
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
import { asStaff, serverPays, taken } from "./ledger";
import { answer, minutes, order, pickUp, vehicle } from "./order-status";
import { bookWithDeposit, keysIn, read, setUnitStatus } from "./order-reads";

type Scene = {
  shop: TestTenant;
  orderId: string;
  riskOrderId: string;
  productId: string;
  customerName: string;
  phone: string;
};

let a: Scene;
let b: Scene;
let stranger: TestUser;

async function scene(label: string): Promise<Scene> {
  const shop = await createTenant(label);
  const bike = await vehicle(shop, 2);
  const s = await bookWithDeposit(
    shop,
    bike.id,
    minutes(-60),
    minutes(60 * 24),
    70_000,
    20_000,
  );
  await answer(pickUp(shop.members.staff.db, shop, s.orderId));
  await serverPays(shop, s.orderId, 30_000);
  taken(
    await asStaff(shop.members.staff.db, "record_deposit", shop, {
      order_id: s.orderId,
      kind: "deposit_in",
      amount: 20_000,
      method: "cash",
    }),
  );
  const customerName = `Contact ${label} Person`;
  const phone = label === "access-a" ? "+66 82 555 0101" : "+66 82 555 0202";
  sql(`update platform.customers set full_name = '${customerName}', phone = '${phone}', email = '${label}@example.test'
    where id = (select customer_id from platform.orders where id = '${s.orderId}');`);
  const risk = await order(shop, [
    {
      product: bike.id,
      from: minutes(60 * 48),
      to: minutes(60 * 50),
      unit: bike.units[1],
    },
  ]);
  setUnitStatus(bike.units[1], "maintenance");
  return {
    shop,
    orderId: s.orderId,
    riskOrderId: risk.orderId,
    productId: bike.id,
    customerName,
    phone,
  };
}

beforeAll(async () => {
  a = await scene("access-a");
  b = await scene("access-b");
  stranger = await createUser("access-stranger");
}, 120_000);

afterAll(async () => {
  await deleteTenant(a?.shop);
  await deleteTenant(b?.shop);
  await deleteUser(stranger);
});

const ORDER_READS = [
  "order_view",
  "order_list",
  "order_deposits",
  "order_history",
  "product_orders",
];
const UNIT_READS = ["bookings_at_risk", "today_board", "timeline"];

/** Each read's arguments for a shop (its own order and product). */
function argsFor(
  fn: string,
  s: Scene,
  tenantId = s.shop.id,
): Record<string, unknown> {
  switch (fn) {
    case "order_view":
    case "order_deposits":
    case "order_history":
      return { p_tenant_id: tenantId, p_order_id: s.orderId };
    case "order_list":
      return { p_tenant_id: tenantId, p_filters: {} };
    case "product_orders":
      return {
        p_tenant_id: tenantId,
        p_product_id: s.productId,
        p_from: minutes(-600).toISOString(),
        p_to: minutes(60 * 72).toISOString(),
      };
    case "bookings_at_risk":
    case "today_board":
      return { p_tenant_id: tenantId };
    case "timeline":
      return {
        p_tenant_id: tenantId,
        p_from: minutes(-600).toISOString(),
        p_to: minutes(60 * 72).toISOString(),
      };
  }
  throw new Error(fn);
}

const callers = (): [string, Db][] => [
  ["owner", a.shop.members.owner.db],
  ["manager", a.shop.members.manager.db],
  ["staff", a.shop.members.staff.db],
  ["mechanic", a.shop.members.mechanic.db],
  ["driver", a.shop.members.driver.db],
  ["B's owner", b.shop.members.owner.db],
  ["stranger", stranger.db],
  ["server", serviceClient()],
];

const MONEY_OR_CUSTOMER = [
  "customer_name",
  "customer_phone",
  "customer",
  "phone",
  "email",
  "balance",
  "total",
  "amount",
  "paid",
  "money",
  "payments",
  "deposits",
];

describe("each read, each caller", () => {
  for (const fn of ORDER_READS) {
    it(`${fn}: owner, manager, staff and the server; never a mechanic, a driver, another shop or a stranger`, async () => {
      for (const [who, client] of callers()) {
        const got = await read(client, fn, argsFor(fn, a));
        const allowed = ["owner", "manager", "staff", "server"].includes(who);
        if (allowed)
          expect(got.ok, `${fn} as ${who}: ${JSON.stringify(got)}`).toBe(true);
        else
          expect(got, `${fn} as ${who}`).toEqual({
            ok: false,
            reason: "not_allowed",
          });
      }
      const { error } = await anonClient().rpc(
        fn as never,
        argsFor(fn, a) as never,
      );
      expect(error?.code, `${fn} as anon`).toBe("42501");
    });
  }

  for (const fn of UNIT_READS) {
    it(`${fn}: every member of the shop and the server; mechanics and drivers get no customer and no money`, async () => {
      for (const [who, client] of callers()) {
        const got = await read(client, fn, argsFor(fn, a));
        if (who === "B's owner" || who === "stranger") {
          expect(got, `${fn} as ${who}`).toEqual({
            ok: false,
            reason: "not_allowed",
          });
          continue;
        }
        expect(got.ok, `${fn} as ${who}: ${JSON.stringify(got)}`).toBe(true);
        const text = JSON.stringify(got);
        if (who === "mechanic" || who === "driver") {
          const keys = keysIn(got);
          for (const key of MONEY_OR_CUSTOMER)
            expect(keys.has(key), `${fn} as ${who}: ${key}`).toBe(false);
          expect(text).not.toContain(a.customerName);
          expect(text).not.toContain("555 0101");
        } else {
          expect(keysIn(got).has("customer_name"), `${fn} as ${who}`).toBe(
            true,
          );
        }
      }
      const { error } = await anonClient().rpc(
        fn as never,
        argsFor(fn, a) as never,
      );
      expect(error?.code, `${fn} as anon`).toBe("42501");
    });
  }
});

describe("cross-tenant, per read: A's people never see B's rows", () => {
  const bIds = () => [b.orderId, b.riskOrderId, b.productId, b.customerName];
  const owner = () => a.shop.members.owner.db;

  it("order_view, order_deposits, order_history: B's order under A's id is not_found", async () => {
    for (const fn of ["order_view", "order_deposits", "order_history"]) {
      const got = await read(owner(), fn, {
        p_tenant_id: a.shop.id,
        p_order_id: b.orderId,
      });
      expect(got, fn).toEqual({ ok: false, reason: "not_found" });
    }
  });

  it("order_list, bookings_at_risk, today_board, timeline: nothing of B in A's answer", async () => {
    for (const fn of [
      "order_list",
      "bookings_at_risk",
      "today_board",
      "timeline",
    ]) {
      const got = await read(owner(), fn, argsFor(fn, a));
      expect(got.ok, fn).toBe(true);
      const text = JSON.stringify(got);
      for (const id of bIds()) expect(text, `${fn}: ${id}`).not.toContain(id);
    }
    // And A's own are there, only they, counted right.
    const list = await read<{
      ok: boolean;
      total: number;
      rows: { id: string }[];
    }>(owner(), "order_list", argsFor("order_list", a));
    expect(list.rows.map((r) => r.id).sort()).toEqual(
      [a.orderId, a.riskOrderId].sort(),
    );
    expect(list.total).toBe(2);
    const risk = JSON.stringify(
      await read(owner(), "bookings_at_risk", argsFor("bookings_at_risk", a)),
    );
    expect(risk).toContain(a.riskOrderId);
  });

  it("product_orders: B's product under A's id answers nothing", async () => {
    const got = await read<{ ok: boolean; orders: unknown[] }>(
      owner(),
      "product_orders",
      {
        ...argsFor("product_orders", a),
        p_product_id: b.productId,
      },
    );
    expect(got).toEqual({ ok: true, orders: [] });
  });

  it("today_board: B's place under A's id is not_found", async () => {
    const got = await read(owner(), "today_board", {
      p_tenant_id: a.shop.id,
      p_location_id: b.shop.locationId,
    });
    expect(got).toEqual({ ok: false, reason: "not_found" });
  });

  it("every read: B's owner sending A's ids is not_allowed, and the server sees each shop's own", async () => {
    for (const fn of [...ORDER_READS, ...UNIT_READS]) {
      expect(
        await read(b.shop.members.owner.db, fn, argsFor(fn, a)),
        fn,
      ).toEqual({
        ok: false,
        reason: "not_allowed",
      });
      const server = JSON.stringify(
        await read(serviceClient(), fn, argsFor(fn, b)),
      );
      expect(server, fn).not.toContain(a.orderId);
    }
  });
});

describe("grants", () => {
  it("each read: execute for authenticated and the server only; nothing for anon or PUBLIC", () => {
    const rows = sql(`
      select p.proname || ' ' || has_function_privilege('anon', p.oid, 'execute')
        || ' ' || has_function_privilege('authenticated', p.oid, 'execute')
        || ' ' || has_function_privilege('service_role', p.oid, 'execute')
        || ' ' || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), false)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'platform' and p.proname in (
        'order_view', 'order_list', 'order_deposits', 'order_history', 'product_orders',
        'bookings_at_risk', 'today_board', 'timeline')
      order by 1;`).out.split("\n");
    expect(rows).toHaveLength(8);
    for (const row of rows) expect(row, row).toMatch(/ false true true false$/);
  });

  it("the private helpers: nobody signed in, nobody signed out", () => {
    const rows = sql(`
      select p.proname || ' ' || has_function_privilege('anon', p.oid, 'execute')
        || ' ' || has_function_privilege('authenticated', p.oid, 'execute')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'platform_private' and p.proname in (
        'read_role', 'reads_orders', 'reads_units', 'person_name', 'at_risk', 'order_states',
        'display_status', 'order_balances', 'payment_status', 'completed_rentals',
        'order_deposits', 'order_time_zone', 'reservation_units')
      order by 1;`).out.split("\n");
    expect(rows).toHaveLength(13);
    for (const row of rows) expect(row, row).toMatch(/ false false$/);
  });
});

describe("the staff permission settings reach the page through order_view's `may`", () => {
  const mayOf = async (client: Db) =>
    (
      (await read(
        client,
        "order_view",
        argsFor("order_view", a),
      )) as unknown as {
        may: Record<string, boolean>;
      }
    ).may;
  const set = (setting: string, on: boolean) =>
    sql(
      `update platform.tenants set ${setting} = ${on} where id = '${a.shop.id}';`,
    );

  it("staff: the defaults (change price, waive, edit return time on; revert, refund, write off off), and each follows its setting", async () => {
    const staff = a.shop.members.staff.db;
    expect(await mayOf(staff)).toEqual({
      work: true,
      change_price: true,
      waive_late_charge: true,
      edit_return_time: true,
      revert: false,
      refund: false,
      write_off_credit: false,
      archive: false,
    });
    for (const [setting, key, on] of [
      ["staff_can_change_price", "change_price", false],
      ["staff_can_waive_late_charge", "waive_late_charge", false],
      ["staff_can_edit_return_time", "edit_return_time", false],
      ["staff_can_revert", "revert", true],
      ["staff_can_refund", "refund", true],
      ["staff_can_write_off_credit", "write_off_credit", true],
    ] as const) {
      set(setting, on);
      expect((await mayOf(staff))[key], setting).toBe(on);
      set(setting, !on);
    }
  });

  it("owners and managers may everything, whatever the settings", async () => {
    set("staff_can_refund", false);
    for (const client of [a.shop.members.owner.db, a.shop.members.manager.db]) {
      const may = await mayOf(client);
      expect(Object.values(may).every(Boolean), JSON.stringify(may)).toBe(true);
    }
  });
});
