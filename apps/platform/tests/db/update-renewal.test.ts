/**
 * Fleet care 5a: platform.update_renewal(), correcting a renewal and its cost
 * (migration 20270101002100_platform_job_costs; issue 337).
 *
 *  - Owner, manager, staff and mechanic; the cost is the owner's and the
 *    manager's. The role is judged before the shape.
 *  - Every refusal is tried with everything else valid, and writes nothing.
 *  - The last save wins; the first recorder stays on the row.
 *
 * What a correction does to the reminder queue is in
 * renewal-queue.test.ts. Three shops: baht, dollars and dong.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  anonClient,
  closedGate,
  createTenant,
  createUser,
  deleteTenant,
  deleteUser,
  GATE_TIMEOUTS,
  holding,
  seenWaitingForLock,
  sql,
  sqlBackground,
  sqlValue,
  type Db,
  type TestTenant,
  type TestUser,
} from "./helpers";
import {
  addModel,
  addUnit,
  BANGKOK_SHOP,
  NO_SUCH,
  service,
  tag,
  tried,
} from "./fleet-care";

vi.setConfig(GATE_TIMEOUTS);

let shop: TestTenant;
let newYork: TestTenant;
let saigon: TestTenant;
let stranger: TestUser;
const unitOf = new Map<string, string>();

const VALID = {
  kind: "road_tax",
  provider: "DLT",
  reference_no: "R-1",
  starts_at: "2026-01-10",
  expires_at: "2027-01-10",
};

/** A renewal as recorded by staff, with a cost the owner added if given. */
async function record(tenant: TestTenant, cost?: string): Promise<string> {
  const { data, error } = await tenant.members[cost ? "owner" : "staff"].db.rpc(
    "record_renewal",
    {
      p_tenant_id: tenant.id,
      p_renewal: {
        ...VALID,
        unit_id: unitOf.get(tenant.id)!,
        ...(cost ? { cost } : {}),
      },
    },
  );
  if (error) throw error;
  return (data as { id: string }).id;
}

const update = async (db: Db, tenantId: string | null, renewal: unknown) => {
  const { data, error } = await db.rpc("update_renewal", {
    p_tenant_id: tenantId as string,
    p_renewal: renewal as never,
  });
  return error ? `${error.code} ${error.message}` : data;
};

/** The renewal and its cost whole, updated_at included. */
const rowOf = (id: string) =>
  sqlValue(
    `select coalesce((select to_jsonb(r)::text from platform.unit_renewals r where r.id = '${id}'), 'gone')
      || ' ' || coalesce((select to_jsonb(c)::text from platform.unit_renewal_costs c where c.renewal_id = '${id}'), 'no cost');`,
  );
const costOf = (id: string) =>
  sqlValue(
    `select coalesce((select cost || ' ' || currency from platform.unit_renewal_costs where renewal_id = '${id}'), 'none');`,
  );

const deadlocks = () =>
  Number(
    sql(
      `select pg_stat_force_next_flush(); select deadlocks from pg_stat_database where datname = current_database();`,
    )
      .out.split("\n")
      .pop(),
  );
async function deadlocksReported() {
  await new Promise((r) => setTimeout(r, 1200));
  return deadlocks();
}

beforeAll(async () => {
  [shop, newYork, saigon, stranger] = await Promise.all([
    createTenant("upd-renewal", BANGKOK_SHOP),
    createTenant("upd-renewal-us", {
      country: "US",
      currency: "USD",
      locale: "en-US",
      timezone: "America/New_York",
    }),
    createTenant("upd-renewal-vn", {
      country: "VN",
      currency: "VND",
      locale: "vi-VN",
      timezone: "Asia/Ho_Chi_Minh",
    }),
    createUser("upd-renewal-stranger"),
  ]);
  for (const t of [shop, newYork, saigon])
    unitOf.set(t.id, await addUnit(t, await addModel(t)));
}, 120_000);

afterAll(async () => {
  await Promise.all([
    deleteTenant(shop),
    deleteTenant(newYork),
    deleteTenant(saigon),
    deleteUser(stranger),
  ]);
});

describe("who may", () => {
  it.each(["owner", "manager", "staff", "mechanic"] as const)(
    "a %s corrects every field; the vehicle and who recorded it stay, and the audit log has who corrected it",
    async (role) => {
      const id = await record(shop);
      const changed = {
        id,
        kind: "inspection",
        provider: "Garage",
        reference_no: "I-9",
        starts_at: "2026-02-01",
        expires_at: "2028-02-01",
      };
      expect(await update(shop.members[role].db, shop.id, changed)).toEqual({
        id,
      });
      expect(
        JSON.parse(rowOf(id).replace(/ no cost$/, "")) as object,
      ).toMatchObject({
        ...changed,
        unit_id: unitOf.get(shop.id),
        recorded_by: shop.members.staff.id,
      });
      expect(
        sqlValue(
          `select actor || ' ' || (after ->> 'expires_at') from platform.audit_events where entity = 'unit_renewals' and entity_id = '${id}' and action = 'update';`,
        ),
      ).toBe(`${shop.members[role].id} 2028-02-01`);
    },
  );

  it("a driver, a stranger, another shop's owner: not_allowed, and the role is judged before the shape; signed out and the server have no call", async () => {
    const id = await record(shop);
    const before = rowOf(id);
    for (const db of [
      shop.members.driver.db,
      stranger.db,
      newYork.members.owner.db,
    ])
      for (const renewal of [{ ...VALID, id }, null, { nonsense: 1 }])
        expect(await update(db, shop.id, renewal)).toBe("42501 not_allowed");
    expect(await update(shop.members.owner.db, null, { ...VALID, id })).toBe(
      "42501 not_allowed",
    );
    for (const db of [anonClient(), service])
      expect(await update(db, shop.id, { ...VALID, id })).toMatch(
        /^42501 permission denied/,
      );
    expect(rowOf(id)).toBe(before);
  });
});

describe("the shape", () => {
  it("each wrong shape is invalid_renewal and writes nothing", async () => {
    const id = await record(shop, "64500");
    const before = rowOf(id);
    const good: Record<string, unknown> = { ...VALID, id, provider: "New" };
    const without = (key: string) =>
      Object.fromEntries(Object.entries(good).filter(([k]) => k !== key));
    const wrong: [string, unknown][] = [
      ["null", null],
      ["an array", [good]],
      ["a string", "x"],
      ["the vehicle", { ...good, unit_id: unitOf.get(shop.id) }],
      ["an unknown key", { ...good, colour: "red" }],
      ...Object.keys(good).map(
        (key) => [`no ${key}`, without(key)] as [string, unknown],
      ),
      ["id null", { ...good, id: null }],
      ["id no uuid", { ...good, id: "12" }],
      ["kind null", { ...good, kind: null }],
      ["kind a number", { ...good, kind: 1 }],
      ["a kind there is not", { ...good, kind: "tolls" }],
      ["provider a number", { ...good, provider: 5 }],
      ["provider too long", { ...good, provider: "x".repeat(201) }],
      ["reference too long", { ...good, reference_no: "x".repeat(101) }],
      ["reference a list", { ...good, reference_no: [] }],
      ["start not a date", { ...good, starts_at: "10/01/2026" }],
      ["start a day there is not", { ...good, starts_at: "2026-02-30" }],
      ["expiry null", { ...good, expires_at: null }],
      ["expiry not a date", { ...good, expires_at: "infinity" }],
      ["expiry a day there is not", { ...good, expires_at: "2027-13-01" }],
      ["expiry before start", { ...good, expires_at: "2026-01-09" }],
      ["cost a number", { ...good, cost: 5 }],
      ["cost below 0", { ...good, cost: "-1" }],
      ["cost with decimals", { ...good, cost: "1.5" }],
      ["cost empty", { ...good, cost: "" }],
      ["cost of 19 digits", { ...good, cost: "1".repeat(19) }],
    ];
    for (const [what, renewal] of wrong)
      expect
        .soft(await update(shop.members.owner.db, shop.id, renewal), what)
        .toBe("22023 invalid_renewal");
    expect(rowOf(id)).toBe(before);
    // The expiry on the start day itself passes, so the last date refusal
    // above is the order of the two.
    expect(
      await update(shop.members.owner.db, shop.id, {
        ...good,
        expires_at: "2026-01-10",
      }),
    ).toEqual({ id });
  });

  it("provider, reference and start may be null, and an empty text is kept as none", async () => {
    const id = await record(shop);
    expect(
      await update(shop.members.staff.db, shop.id, {
        ...VALID,
        id,
        provider: "",
        reference_no: null,
        starts_at: null,
      }),
    ).toEqual({ id });
    expect(JSON.parse(rowOf(id).replace(/ no cost$/, ""))).toMatchObject({
      provider: null,
      reference_no: null,
      starts_at: null,
      expires_at: VALID.expires_at,
    });
  });

  it("a renewal there is not and another shop's get the same answer, and the other shop's stays", async () => {
    const theirs = await record(newYork);
    const before = rowOf(theirs);
    for (const id of [NO_SUCH, theirs])
      expect(
        await update(shop.members.owner.db, shop.id, { ...VALID, id }),
      ).toBe("P0001 renewal_not_found");
    expect(rowOf(theirs)).toBe(before);
    // Also for someone who is an owner of both, asking through the wrong one.
    const both = shop.members.owner;
    sql(
      `insert into platform.memberships (tenant_id, user_id, role) values ('${newYork.id}', '${both.id}', 'manager');`,
    );
    try {
      expect(
        (await both.db.from("unit_renewals").select("id").eq("id", theirs))
          .data,
      ).toHaveLength(1);
      expect(await update(both.db, shop.id, { ...VALID, id: theirs })).toBe(
        "P0001 renewal_not_found",
      );
    } finally {
      sql(
        `delete from platform.memberships where tenant_id = '${newYork.id}' and user_id = '${both.id}';`,
      );
    }
    expect(rowOf(theirs)).toBe(before);
  });
});

describe("the cost", () => {
  it("left out it stays; a string of digits sets it, first or again, in the shop's currency; null removes it", async () => {
    for (const [tenant, first, second] of [
      [shop, "65000", "0"],
      [newYork, "4599", "4600"],
      [saigon, "120000", "999999999999999999"],
    ] as const) {
      const id = await record(tenant);
      const save = (extra: object) =>
        update(tenant.members.manager.db, tenant.id, {
          ...VALID,
          id,
          ...extra,
        });
      expect(await save({})).toEqual({ id });
      expect(costOf(id)).toBe("none");
      expect(await save({ cost: first })).toEqual({ id });
      expect(costOf(id)).toBe(`${first} ${tenant.currency}`);
      expect(await save({ cost: second })).toEqual({ id });
      expect(costOf(id)).toBe(`${second} ${tenant.currency}`);
      expect(await save({ provider: "Other" })).toEqual({ id });
      expect(costOf(id)).toBe(`${second} ${tenant.currency}`);
      expect(await save({ cost: null })).toEqual({ id });
      expect(costOf(id)).toBe("none");
      expect(await save({ cost: null })).toEqual({ id });
    }
  });

  it("staff and a mechanic may neither set nor remove it: only_owner_or_manager, and the dates in the same call are not saved", async () => {
    const id = await record(shop, "64500");
    const before = rowOf(id);
    for (const role of ["staff", "mechanic"] as const)
      for (const cost of ["1", null])
        expect(
          await update(shop.members[role].db, shop.id, {
            ...VALID,
            id,
            expires_at: "2029-01-10",
            cost,
          }),
          `${role} ${cost}`,
        ).toBe("42501 only_owner_or_manager");
    expect(rowOf(id)).toBe(before);
    // Without a cost they correct it, and the cost they can't see stays.
    expect(
      await update(shop.members.staff.db, shop.id, {
        ...VALID,
        id,
        expires_at: "2029-01-10",
      }),
    ).toEqual({ id });
    expect(costOf(id)).toBe("64500 THB");
  });
});

describe("two at once (each order forced)", () => {
  let markers = 0;
  /** Runs `statement` as that member and waits at a gate, its transaction open. */
  async function heldAs(userId: string, statement: string) {
    const gate = await closedGate();
    const marker = `upd-renewal-${tag}-${++markers}`;
    const session = sqlBackground(
      [
        "begin;",
        `select set_config('request.jwt.claims', '{"sub":"${userId}","role":"authenticated"}', true);`,
        "set local role authenticated;",
        statement,
        "reset role;",
        gate.wait(marker),
        "commit;",
      ].join("\n"),
    );
    await holding(marker, session);
    return async () => {
      await gate.open();
      expect((await session).failed).toBe("");
    };
  }
  const call = (id: string, extra: object) =>
    `select platform.update_renewal('${shop.id}', '${JSON.stringify({ ...VALID, id, ...extra })}'::jsonb);`;

  it("two corrections, each with a first cost: the second waits at the renewal's row and wins, date and cost", async () => {
    const id = await record(shop);
    const before = deadlocks();
    const release = await heldAs(
      shop.members.owner.id,
      call(id, { expires_at: "2028-01-10", cost: "100" }),
    );
    const second = update(shop.members.manager.db, shop.id, {
      ...VALID,
      id,
      expires_at: "2028-01-11",
      cost: "200",
    });
    await seenWaitingForLock("update_renewal");
    await release();
    expect(await second).toEqual({ id });
    expect(rowOf(id)).toContain('"expires_at": "2028-01-11"');
    expect(costOf(id)).toBe("200 THB");
    expect(await deadlocksReported()).toBe(before);
  });

  it("a delete first: the correction waits, then answers renewal_not_found and leaves no cost", async () => {
    const id = await record(shop);
    const before = deadlocks();
    const release = await heldAs(
      shop.members.owner.id,
      `delete from platform.unit_renewals where id = '${id}';`,
    );
    const second = update(shop.members.owner.db, shop.id, {
      ...VALID,
      id,
      cost: "200",
    });
    await seenWaitingForLock("update_renewal");
    await release();
    expect(await second).toBe("P0001 renewal_not_found");
    expect(rowOf(id)).toBe("gone no cost");
    expect(await deadlocksReported()).toBe(before);
  });

  it("the correction first: the delete waits, then takes the renewal and its new cost", async () => {
    const id = await record(shop);
    const before = deadlocks();
    const release = await heldAs(
      shop.members.owner.id,
      call(id, { cost: "300" }),
    );
    const second = Promise.resolve(
      shop.members.owner.db
        .from("unit_renewals")
        .delete()
        .eq("id", id)
        .select("id"),
    );
    await seenWaitingForLock("unit_renewals");
    await release();
    expect((await second).data).toEqual([{ id }]);
    expect(rowOf(id)).toBe("gone no cost");
    expect(await deadlocksReported()).toBe(before);
  });

  it("a correction that waits longer than 6 seconds gives up with nothing written (55P03)", async () => {
    const id = await record(shop);
    const release = await heldAs(
      shop.members.owner.id,
      call(id, { provider: "First" }),
    );
    expect(
      await update(shop.members.manager.db, shop.id, {
        ...VALID,
        id,
        provider: "Second",
      }),
    ).toMatch(/^55P03 /);
    await release();
    expect(rowOf(id)).toContain('"provider": "First"');
  });
});

describe("a correction with a cost, and the shop being deleted (each order forced)", () => {
  let markers = 0;
  /** A session as the database's owner that runs `statements` and waits at a gate, its transaction open. */
  async function held(statements: string, then = "") {
    const gate = await closedGate();
    const marker = `upd-renewal-shop-${tag}-${++markers}`;
    const session = sqlBackground(
      ["begin;", statements, gate.wait(marker), then, "commit;"].join("\n"),
    );
    await holding(marker, session);
    return async () => {
      await gate.open();
      expect((await session).failed).toBe("");
    };
  }
  const holdRenewal = (id: string) =>
    held(
      `select id from platform.unit_renewals where id = '${id}' for no key update;`,
    );
  /** The shop's row, as its delete takes it first. */
  const takeShop = (id: string) =>
    `select /* shop delete ${id} */ id from platform.tenants where id = '${id}' for update;`;
  /** Then the rest, as deleteTenant() does it: the audit rows, then the shop. */
  const deleteShop = (id: string) => `
    set local session_replication_role = replica;
    delete from platform.audit_events where tenant_id = '${id}';
    set local session_replication_role = origin;
    delete /* shop delete ${id} */ from platform.tenants where id = '${id}';`;
  /** Whether another session could lock the shop's row in that strength now. */
  const shopRow = (id: string, strength: string) =>
    tried(
      `perform 1 from platform.tenants where id = '${id}' for ${strength} nowait`,
    );
  const shopsLeft = (id: string) =>
    sqlValue(`select count(*) from platform.tenants where id = '${id}';`);

  /** A shop of the test's own, which the test deletes. */
  async function leavingShop() {
    const leaving = await createTenant("upd-renewal-gone", BANGKOK_SHOP);
    unitOf.set(leaving.id, await addUnit(leaving, await addModel(leaving)));
    return leaving;
  }

  it.each(["owner", "manager"] as const)(
    "a %s's call with a cost holds the shop's row, for key share, before it has the renewal's",
    async (role) => {
      const id = await record(shop);
      const release = await holdRenewal(id);
      expect(shopRow(shop.id, "update")).toBe("passed");
      const call = update(shop.members[role].db, shop.id, {
        ...VALID,
        id,
        cost: "300",
      });
      await seenWaitingForLock("update_renewal");
      expect(shopRow(shop.id, "update")).toMatch(/^55P03 /);
      expect(shopRow(shop.id, "no key update")).toBe("passed");
      await release();
      expect(await call).toEqual({ id });
      expect(costOf(id)).toBe("300 THB");
    },
  );

  it("a call with no cost, or one that removes it, takes no lock on the shop's row before the renewal's", async () => {
    const id = await record(shop, "100");
    for (const [role, extra] of [
      ["staff", {}],
      ["owner", {}],
      ["manager", { cost: null }],
    ] as const) {
      const release = await holdRenewal(id);
      const call = update(shop.members[role].db, shop.id, {
        ...VALID,
        id,
        ...extra,
      });
      await seenWaitingForLock("update_renewal");
      expect(shopRow(shop.id, "update"), role).toBe("passed");
      await release();
      expect(await call, role).toEqual({ id });
    }
  });

  it.each(["owner", "manager"] as const)(
    "the delete first: a %s's correction waits for it, then answers renewal_not_found, nothing written, no deadlock",
    async (role) => {
      const leaving = await leavingShop();
      const id = await record(leaving);
      const before = deadlocks();
      const release = await held(takeShop(leaving.id), deleteShop(leaving.id));
      const call = update(leaving.members[role].db, leaving.id, {
        ...VALID,
        id,
        cost: "300",
      });
      await seenWaitingForLock("update_renewal");
      await release();
      expect(await call).toBe("P0001 renewal_not_found");
      expect(rowOf(id)).toBe("gone no cost");
      expect(shopsLeft(leaving.id)).toBe("0");
      expect(await deadlocksReported()).toBe(before);
      await deleteTenant(leaving);
    },
  );

  it.each(["owner", "manager"] as const)(
    "a %s's correction first: it saves, the delete waits for it and then goes through, no deadlock",
    async (role) => {
      const leaving = await leavingShop();
      const id = await record(leaving);
      const before = deadlocks();
      // The correction is stopped at the renewal's row, so the delete comes
      // while it is under way.
      const release = await holdRenewal(id);
      const call = update(leaving.members[role].db, leaving.id, {
        ...VALID,
        id,
        cost: "300",
      });
      await seenWaitingForLock("update_renewal");
      const deleting = sqlBackground(
        `begin; ${takeShop(leaving.id)} ${deleteShop(leaving.id)} commit;`,
      );
      await seenWaitingForLock(`shop delete ${leaving.id}`);
      await release();
      expect(await call).toEqual({ id });
      expect((await deleting).failed).toBe("");
      expect(rowOf(id)).toBe("gone no cost");
      expect(shopsLeft(leaving.id)).toBe("0");
      expect(await deadlocksReported()).toBe(before);
      await deleteTenant(leaving);
    },
  );
});
