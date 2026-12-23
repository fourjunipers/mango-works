/**
 * Security fixes 1 (20270101001300_platform_security_fixes_1.sql): the
 * platform's share of M2, L4, L5, L7, L16 and L17, from a private review.
 * Each test marked RED failed on the schema as it stood before that
 * migration; the others are controls, which passed before and after.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  createUser,
  deleteTenant,
  deleteUser,
  GATE_TIMEOUTS,
  holding,
  hours,
  period,
  PRICE_WRITER_MEMBER,
  seenWaitingForLock,
  sql,
  sqlBackground,
  sqlValue,
  stillHolding,
  type TestTenant,
} from "./helpers";
import { addToOrder, changeDates, chargesOf, plainCharge, periodLine } from "./order-edits";
import {
  answer,
  minutes,
  name,
  order,
  pickUp,
  returnRental,
  service,
  vehicle,
} from "./order-status";
import { swapCharge, swapUnit } from "./rental-changes";

// Gate tests: sized for a busy machine (helpers.ts, GATE_TIMEOUTS).
vi.setConfig(GATE_TIMEOUTS);

const FEEDER = { via: "feeder" } as const;
const tag = randomUUID().slice(0, 8);
// One reading of the clock for the file: an exact number of days stays exact.
const began = Date.now();
const day = (n: number) => minutes(n * 24 * 60, began);
/** An id no row has. */
const unknown = () => randomUUID();

let shop: TestTenant;
let other: TestTenant;
/** The other shop's: a vehicle with three units, and one unit of it sold. */
let theirs: { id: string; units: string[] };
let theirSold: string;
let mine: { id: string; units: string[] };

type ApiError = { code: string; message: string; details: string | null } | null;
/** An error as the API gave it, without the hint. */
const seen = (error: ApiError) =>
  error && { code: error.code, message: error.message, details: error.details };

/** What the guard answers for a unit that is not in the block's own shop. */
const NOT_THIS_SHOPS_UNIT = {
  code: "23503",
  message:
    'insert or update on table "unit_blocks" violates foreign key constraint "unit_blocks_tenant_id_unit_id_fkey"',
  details: null,
};

/** A second session that holds a unit's lock until its gate opens. */
async function unitLockHeld(unitId: string, marker: string) {
  const gate = await closedGate();
  const holder = sqlBackground(`
    begin;
    select pg_advisory_xact_lock(x'1a01'::int, hashtext('${unitId}'));
    ${gate.wait(marker)}
    commit;`);
  await holding(marker, holder);
  return {
    release: async () => {
      await gate.open();
      await holder;
    },
  };
}

/** A second session that holds a product's row until its gate opens. */
async function productRowHeld(productId: string, strength: string, marker: string) {
  const gate = await closedGate();
  const holder = sqlBackground(`
    begin;
    select 1 from platform.products where id = '${productId}' ${strength};
    ${gate.wait(marker)}
    commit;`);
  await holding(marker, holder);
  return {
    release: async () => {
      await gate.open();
      await holder;
    },
  };
}

const block = (unitId: string, from: number, tenant: TestTenant = shop) => ({
  tenant_id: tenant.id,
  unit_id: unitId,
  kind: "downtime",
  period: period(hours(from), hours(from + 1)),
});

beforeAll(async () => {
  [shop, other] = await Promise.all([
    createTenant("sec1-shop"),
    createTenant("sec1-other"),
  ]);
  [theirs, mine] = await Promise.all([vehicle(other, 3), vehicle(shop, 3)]);
  theirSold = theirs.units[2];
  const sold = await service
    .from("units")
    .update({ status: "sold" })
    .eq("id", theirSold)
    .select("id");
  if (sold.error || sold.data.length !== 1)
    throw new Error(`The sold unit: ${sold.error?.message}`);
}, 120_000);

afterAll(async () => {
  await deleteTenant(shop);
  await deleteTenant(other);
}, 120_000);

describe("M2: a block's unit is looked up in the block's own shop only", () => {
  it("RED another shop's unit and an id nobody has get one and the same answer, the guard's own", async () => {
    const theirUnit = await service
      .from("unit_blocks")
      .insert(block(theirs.units[0], 1000));
    const nobodys = await service.from("unit_blocks").insert(block(unknown(), 1000));
    expect(seen(theirUnit.error)).toEqual(NOT_THIS_SHOPS_UNIT);
    expect(seen(nobodys.error)).toEqual(NOT_THIS_SHOPS_UNIT);
  });

  it("RED the same for another shop's unit that is sold", async () => {
    const sold = await service.from("unit_blocks").insert(block(theirSold, 1010));
    expect(seen(sold.error)).toEqual(NOT_THIS_SHOPS_UNIT);
  });

  it("RED the same for another shop's unit that has a block at that time", async () => {
    const taken = await service
      .from("unit_blocks")
      .insert(block(theirs.units[1], 1020, other));
    expect(taken.error).toBeNull();
    const overlapping = await service
      .from("unit_blocks")
      .insert(block(theirs.units[1], 1020));
    expect(seen(overlapping.error)).toEqual(NOT_THIS_SHOPS_UNIT);
  });

  /** A block insert whose refusal is read field by field (psql, a DO block). */
  const refusalRead = (unitId: string, marker: string) => `
      do $$ /* ${marker} */
      declare
        v_constraint text;
        v_table text;
        v_schema text;
        v_detail text;
      begin
        begin
          insert into platform.unit_blocks (tenant_id, unit_id, kind, period)
          values ('${shop.id}', '${unitId}', 'downtime',
            tstzrange(now() + interval '50 days', now() + interval '51 days'));
        exception when foreign_key_violation then
          get stacked diagnostics v_constraint = constraint_name,
            v_table = table_name, v_schema = schema_name,
            v_detail = pg_exception_detail;
        end;
        perform set_config('sec1.read',
          concat_ws('|', v_schema, v_table, v_constraint, '[' || v_detail || ']'), false);
      end $$;
      select current_setting('sec1.read');`;
  const GUARDS_OWN = "platform|unit_blocks|unit_blocks_tenant_id_unit_id_fkey|[]";

  it("RED the answer names the key to the unit in its CONSTRAINT field, also for a unit deleted while the insert waited for its lock", async () => {
    // The booking cores read "unit taken, pick again" from that field alone.
    const read = sqlValue(refusalRead(theirSold, `sec1 m2 read ${tag}`));
    expect(read.split("\n").at(-1)).toBe(GUARDS_OWN);

    // The shop's own unit, there when the insert looks it up and gone when
    // it has the unit's lock: the guard's own answer again, with no detail.
    const leaving = await vehicle(shop, 1);
    const gate = await closedGate();
    const marker = `sec1 m2 leaving ${tag}`;
    const holder = sqlBackground(`
      begin;
      select pg_advisory_xact_lock(x'1a01'::int, hashtext('${leaving.units[0]}'));
      delete from platform.units where id = '${leaving.units[0]}';
      ${gate.wait(marker)}
      commit;`);
    await holding(marker, holder);
    const waiting = `sec1 m2 gone ${tag}`;
    const insert = sqlBackground(refusalRead(leaving.units[0], waiting));
    try {
      await seenWaitingForLock(waiting);
    } finally {
      await gate.open();
      expect((await holder).failed).toBe("");
    }
    const answered = await insert;
    expect(answered.failed).toBe("");
    expect(answered.out.split("\n").at(-1)).toBe(GUARDS_OWN);
  });

  it("RED it answers at once while another session holds that unit's lock", async () => {
    const marker = `sec1 m2 lock ${tag}`;
    const held = await unitLockHeld(theirs.units[0], marker);
    try {
      const { error } = await service
        .from("unit_blocks")
        .insert(block(theirs.units[0], 1030));
      expect(seen(error)).toEqual(NOT_THIS_SHOPS_UNIT);
      await stillHolding(marker);
    } finally {
      await held.release();
    }
  });

  it("the shop's own sold unit is still unit_not_in_fleet, and a block for its own unit still waits for the unit's lock", async () => {
    const own = await service
      .from("units")
      .update({ status: "sold" })
      .eq("id", mine.units[2])
      .select("id");
    expect(own.error).toBeNull();
    const sold = await service.from("unit_blocks").insert(block(mine.units[2], 1040));
    expect(sold.error?.message).toBe("unit_not_in_fleet");

    const marker = `sec1 m2 own ${tag}`;
    const held = await unitLockHeld(mine.units[0], marker);
    const waiting = `sec1 m2 waiter ${tag}`;
    const insert = sqlBackground(`
      insert into platform.unit_blocks (tenant_id, unit_id, kind, period) /* ${waiting} */
      values ('${shop.id}', '${mine.units[0]}', 'downtime',
        tstzrange(now() + interval '60 days', now() + interval '61 days'));`);
    try {
      await seenWaitingForLock(waiting);
      await stillHolding(marker);
    } finally {
      await held.release();
    }
    expect((await insert).failed).toBe("");
  });

  it("RED a block moved to another shop's unit: the same answer as for an id nobody has, with no wait", async () => {
    const own = await service
      .from("unit_blocks")
      .insert(block(mine.units[1], 1020))
      .select("id");
    expect(own.error).toBeNull();
    const id = own.data![0].id;
    // The other shop's unit has a block at that time (the test above), and
    // its lock is held.
    const marker = `sec1 m2 move ${tag}`;
    const held = await unitLockHeld(theirs.units[1], marker);
    try {
      const moved = await service
        .from("unit_blocks")
        .update({ unit_id: theirs.units[1] })
        .eq("id", id);
      expect(seen(moved.error)).toEqual(NOT_THIS_SHOPS_UNIT);
      await stillHolding(marker);
    } finally {
      await held.release();
    }
    const nobodys = await service
      .from("unit_blocks")
      .update({ unit_id: unknown() })
      .eq("id", id);
    expect(seen(nobodys.error)).toEqual(NOT_THIS_SHOPS_UNIT);
  });
});

describe("M2: a unit's product is looked up in the unit's own shop only", () => {
  const unit = (productId: string, more: Record<string, unknown> = {}) => ({
    tenant_id: shop.id,
    product_id: productId,
    location_id: shop.locationId,
    plate: name("SEC1"),
    ...more,
  });
  /** The answer without the ids the caller sent. */
  const shape = (error: ApiError) =>
    error && {
      code: error.code,
      message: error.message,
      details: error.details?.replace(/[0-9a-f-]{36}/g, "<id>") ?? null,
    };
  let theirRetired: string;
  let theirTracked: string;

  beforeAll(async () => {
    const retired = await vehicle(other, 0);
    theirRetired = retired.id;
    const done = await service
      .from("products")
      .update({ retired_at: new Date().toISOString() })
      .eq("id", theirRetired)
      .select("id");
    if (done.error || done.data.length !== 1)
      throw new Error(`The retired product: ${done.error?.message}`);
    const tracked = await other.members.owner.db.rpc("create_general_product", {
      p_tenant_id: other.id,
      p_type: "gear",
      p_name: name("Camera"),
      p_track_units: true,
      p_quantities: [{ location_id: other.locationId, quantity: 1 }],
    });
    if (tracked.error) throw new Error(tracked.error.message);
    theirTracked = tracked.data;
  });

  it("RED another shop's retired product and an id nobody has get the same answer", async () => {
    const retired = await service.from("units").insert(unit(theirRetired));
    const nobodys = await service.from("units").insert(unit(unknown()));
    expect(nobodys.error?.code).toBe("23503");
    expect(shape(retired.error)).toEqual(shape(nobodys.error));
  });

  it("RED it answers at once while another session holds that product's row", async () => {
    const marker = `sec1 m2 product ${tag}`;
    const held = await productRowHeld(theirs.id, "for update", marker);
    try {
      const { error } = await service.from("units").insert(unit(theirs.id));
      expect(error?.code).toBe("23503");
      await stillHolding(marker);
    } finally {
      await held.release();
    }
  });

  it("the shop's own retired product is still model_retired, and its own product's row is still taken for share", async () => {
    const retired = await vehicle(shop, 0);
    const done = await service
      .from("products")
      .update({ retired_at: new Date().toISOString() })
      .eq("id", retired.id);
    expect(done.error).toBeNull();
    const refused = await service.from("units").insert(unit(retired.id));
    expect(refused.error?.message).toBe("model_retired");

    // FOR NO KEY UPDATE holds off the guard's FOR SHARE and not the key's
    // own FOR KEY SHARE: a wait here is the guard's.
    const marker = `sec1 m2 own product ${tag}`;
    const held = await productRowHeld(mine.id, "for no key update", marker);
    const waiting = `sec1 m2 unit waiter ${tag}`;
    const insert = sqlBackground(`
      insert into platform.units (tenant_id, product_id, location_id, plate) /* ${waiting} */
      values ('${shop.id}', '${mine.id}', '${shop.locationId}', 'SEC1-${tag}-W');`);
    try {
      await seenWaitingForLock(waiting);
      await stillHolding(marker);
    } finally {
      await held.release();
    }
    expect((await insert).failed).toBe("");
  });

  it("RED a label on a unit that names another shop's product: the same answer as for an id nobody has", async () => {
    const gear = { product_type: "gear", plate: null, label: "Mine" };
    const tracked = await service.from("units").insert(unit(theirTracked, gear));
    const nobodys = await service.from("units").insert(unit(unknown(), gear));
    expect(nobodys.error?.message).toBe("label_needs_tracking");
    expect(shape(tracked.error)).toEqual(shape(nobodys.error));
  });

  it("the shop's own tracked gear takes a label, and its counted gear still does not", async () => {
    const make = async (track: boolean) => {
      const { data, error } = await shop.members.owner.db.rpc("create_general_product", {
        p_tenant_id: shop.id,
        p_type: "gear",
        p_name: name("Gear"),
        p_track_units: track,
        p_quantities: [{ location_id: shop.locationId, quantity: 1 }],
      });
      if (error) throw new Error(error.message);
      return data;
    };
    const gear = { product_type: "gear", plate: null, label: "Mine" };
    const tracked = await service.from("units").insert(unit(await make(true), gear));
    expect(tracked.error).toBeNull();
    const counted = await service.from("units").insert(unit(await make(false), gear));
    expect(counted.error?.message).toBe("label_needs_tracking");
  });
});

describe("M2: the caller comes first, the server or a member of the row's own shop", () => {
  /** The row policy's own answer, which the guards give a caller of another shop. */
  const notYours = (table: string) => ({
    code: "42501",
    message: `new row violates row-level security policy for table "${table}"`,
    details: null,
  });
  /** The shop's own people, sending the other shop's id. */
  const mechanic = () => shop.members.mechanic.db;
  const owner = () => shop.members.owner.db;
  const unit = (productId: string, more: Record<string, unknown> = {}) => ({
    tenant_id: other.id,
    product_id: productId,
    location_id: other.locationId,
    plate: name("SEC1"),
    ...more,
  });
  let theirRetired: string;
  let theirTracked: string;

  beforeAll(async () => {
    const retired = await vehicle(other, 0);
    theirRetired = retired.id;
    const done = await service
      .from("products")
      .update({ retired_at: new Date().toISOString() })
      .eq("id", theirRetired)
      .select("id");
    if (done.error || done.data.length !== 1)
      throw new Error(`The retired product: ${done.error?.message}`);
    const tracked = await other.members.owner.db.rpc("create_general_product", {
      p_tenant_id: other.id,
      p_type: "gear",
      p_name: name("Camera"),
      p_track_units: true,
      p_quantities: [{ location_id: other.locationId, quantity: 1 }],
    });
    if (tracked.error) throw new Error(tracked.error.message);
    theirTracked = tracked.data;
  });

  it("RED a block sent with another shop's id gets one answer, whatever its unit: an id nobody has, the caller's own unit, that shop's unit in the fleet, its sold unit", async () => {
    for (const [what, unitId] of [
      ["an id nobody has", unknown()],
      ["the caller's own unit", mine.units[0]],
      ["that shop's unit in the fleet", theirs.units[0]],
      ["that shop's sold unit", theirSold],
    ] as const) {
      const { error } = await mechanic()
        .from("unit_blocks")
        .insert(block(unitId, 2000, other));
      expect(seen(error), what).toEqual(notYours("unit_blocks"));
    }
  });

  it("RED and the same at once while another session holds that shop's unit's lock", async () => {
    const marker = `sec1 caller lock ${tag}`;
    const held = await unitLockHeld(theirs.units[0], marker);
    try {
      const { error } = await mechanic()
        .from("unit_blocks")
        .insert(block(theirs.units[0], 2010, other));
      expect(seen(error)).toEqual(notYours("unit_blocks"));
      await stillHolding(marker);
    } finally {
      await held.release();
    }
  });

  it("RED a unit sent with another shop's id gets one answer, whatever its product: an id nobody has (with a label too), that shop's live product, its retired product, its tracked product with a label", async () => {
    for (const [what, row] of [
      ["an id nobody has", unit(unknown())],
      ["an id nobody has, with a label", unit(unknown(), { label: "A-1" })],
      ["that shop's live product", unit(theirs.id)],
      ["that shop's retired product", unit(theirRetired)],
      ["that shop's tracked product, with a label", unit(theirTracked, { label: "A-2", plate: null })],
    ] as const) {
      const { error } = await owner().from("units").insert(row);
      expect(seen(error), what).toEqual(notYours("units"));
    }
  });

  it("RED and the same at once while another session holds that shop's retired product's row", async () => {
    const marker = `sec1 caller product ${tag}`;
    const held = await productRowHeld(theirRetired, "for update", marker);
    try {
      const { error } = await owner().from("units").insert(unit(theirRetired));
      expect(seen(error)).toEqual(notYours("units"));
      await stillHolding(marker);
    } finally {
      await held.release();
    }
  });

  it("RED the product guard's own check, with the label guard out of the way (a temporary table that only it guards)", () => {
    // On platform.units the label guard runs first and answers; this reads
    // units_product_not_retired() alone, as a member of the one shop sending
    // the other's id and its retired product.
    const claims = JSON.stringify({ sub: shop.members.owner.id, role: "authenticated" });
    const read = sqlValue(`
      begin;
      create temp table sec1_units_${tag}
        (like platform.units including defaults including generated) on commit drop;
      create trigger only_this before insert on sec1_units_${tag}
        for each row execute function platform_private.units_product_not_retired();
      select set_config('request.jwt.claims', '${claims}', true);
      do $$
      declare
        v_read text := 'inserted';
      begin
        begin
          insert into sec1_units_${tag} (tenant_id, product_id, location_id)
          values ('${other.id}', '${theirRetired}', '${other.locationId}');
        exception when others then
          v_read := sqlstate || '|' || sqlerrm;
        end;
        perform set_config('sec1.read', v_read, false);
      end $$;
      commit;
      select current_setting('sec1.read');`);
    expect(read.split("\n").at(-1)).toBe(
      '42501|new row violates row-level security policy for table "units"',
    );
  });

  it("the shop's mechanic still adds downtime; the server, and the database's owner with no claims, still write a block", async () => {
    const byMechanic = await mechanic().from("unit_blocks").insert(block(mine.units[0], 2100));
    expect(byMechanic.error).toBeNull();
    const byServer = await service.from("unit_blocks").insert(block(mine.units[0], 2110));
    expect(byServer.error).toBeNull();
    // A job inside the database carries no claims at all.
    const byJob = sql(`
      insert into platform.unit_blocks (tenant_id, unit_id, kind, period)
      values ('${shop.id}', '${mine.units[0]}', 'downtime',
        tstzrange(now() + interval '90 days', now() + interval '91 days'));`);
    expect(byJob.failed).toBe("");
  });

  it("staff still reserve, swap and return", async () => {
    const [a, b] = await Promise.all([vehicle(shop), vehicle(shop)]);
    const staff = shop.members.staff.db;
    const booked = await order(
      shop,
      [{ product: a.id, from: minutes(-60), to: day(3), unit: a.units[0] }],
      { charge: 3000 },
    );
    const picked = await answer(pickUp(staff, shop, booked.orderId));
    expect(picked.ok, JSON.stringify(picked)).toBe(true);
    // Picked up when the rental began, so any time since can be used.
    const ends = sqlValue(`
      update platform.rentals set picked_up_at = starts_at where order_id = '${booked.orderId}';
      select to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      from platform.rentals where id = '${booked.rentalIds[0]}';`);
    const at = new Date(Date.now() - 1000);
    const swapped = await answer(
      swapUnit(staff, shop, booked.orderId, booked.rentalIds[0], {
        unit_id: b.units[0],
        was_unit_id: a.units[0],
        at: at.toISOString(),
        charge: swapCharge(b.id, a.id, at, new Date(ends.split("\n").pop()!), 1800, 1500),
      }),
    );
    expect(swapped, JSON.stringify(swapped)).toMatchObject({ ok: true, unit_id: b.units[0] });
    const back = await answer(returnRental(staff, shop, booked.orderId, booked.rentalIds[0]));
    expect(back.ok, JSON.stringify(back)).toBe(true);
  });

  it("import_fleet and set_stock_quantity still add the shop's own units", async () => {
    const imported = await shop.members.manager.db.rpc("import_fleet", {
      p_tenant_id: shop.id,
      p_models: [],
      p_units: [{ product_id: mine.id, location_id: shop.locationId, plate: name("IMP") }],
    });
    expect(imported.error).toBeNull();
    expect(imported.data).toEqual({ products: 0, units: 1 });

    const gear = await owner().rpc("create_general_product", {
      p_tenant_id: shop.id,
      p_type: "gear",
      p_name: name("Helmet"),
      p_track_units: false,
      p_quantities: [{ location_id: shop.locationId, quantity: 2 }],
    });
    expect(gear.error).toBeNull();
    const more = await owner().rpc("set_stock_quantity", {
      p_product_id: gear.data!,
      p_location_id: shop.locationId,
      p_quantity: 5,
    });
    expect(more.error).toBeNull();
    const { count } = await service
      .from("units")
      .select("*", { count: "exact", head: true })
      .eq("product_id", gear.data!);
    expect(count).toBe(5);
  });
});

describe("L4: save_listing checks the caller's role before anything else", () => {
  const save = (tenant: TestTenant, role: "owner" | "driver", settings: object = {}) =>
    tenant.members[role].db.rpc("save_listing", {
      p_product_id: mine.id,
      p_settings: settings as never,
    });

  it("RED a driver who sends no key at all is refused", async () => {
    const { data, error } = await save(shop, "driver");
    expect(data).toBeNull();
    expect(seen(error)).toMatchObject({ code: "42501", message: "only_owner_or_manager" });
  });

  it("RED and is refused at once while another session holds the product's row", async () => {
    const marker = `sec1 l4 ${tag}`;
    const held = await productRowHeld(mine.id, "for update", marker);
    try {
      const { error } = await save(shop, "driver");
      expect(seen(error)).toMatchObject({ code: "42501", message: "only_owner_or_manager" });
      await stillHolding(marker);
    } finally {
      await held.release();
    }
  });

  it("the owner's save with no key still answers the listing, and another shop's owner is refused as before", async () => {
    const own = await save(shop, "owner");
    expect(own.error).toBeNull();
    expect(own.data).toMatchObject({ enabled: false });
    const stranger = await save(other, "owner");
    expect(seen(stranger.error)).toMatchObject({ code: "42501", message: "only_owner_or_manager" });
  });
});

describe("L5: create_order takes hold, reserve and draft", () => {
  const orders = () =>
    sqlValue(`select count(*) from platform.orders where tenant_id = '${shop.id}';`);

  it("RED the action add is refused, and nothing is written", async () => {
    const before = orders();
    const { data, error } = await shop.members.staff.db.rpc("create_order", {
      p_tenant_id: shop.id,
      p_order: {
        channel: "walk_in",
        mode: "staff",
        action: "add",
        lines: [
          {
            product_id: mine.id,
            location_id: shop.locationId,
            starts_at: day(20).toISOString(),
            ends_at: day(21).toISOString(),
            quantity: 1,
          },
        ],
      } as never,
    });
    expect(data).toBeNull();
    expect(seen(error)).toMatchObject({ code: "22023", message: "invalid_request" });
    expect(orders()).toBe(before);
  });

  it("add_to_order still adds", async () => {
    const booked = await order(shop, [{ product: mine.id, from: day(30), to: day(31) }]);
    const added = await answer(
      addToOrder(shop.members.staff.db, shop, booked.orderId, {
        lines: [
          {
            product_id: mine.id,
            location_id: shop.locationId,
            starts_at: day(30).toISOString(),
            ends_at: day(31).toISOString(),
            quantity: 1,
          },
        ],
      }),
    );
    expect(added).toMatchObject({ ok: true });
  });
});

describe("L7: a disabled user's profile is a customer's", () => {
  const roleOf = (id: string) =>
    sqlValue(`select role from public.profiles where id = '${id}';`);
  const disabledAt = (id: string) =>
    sqlValue(`select disabled_at from platform.users where id = '${id}';`);
  const disable = (id: string) =>
    sql(`select platform_private.disable_user('${id}');`).failed;
  const setRole = (id: string, role: string) =>
    sqlValue(`update public.profiles set role = '${role}' where id = '${id}' returning role;`).split("\n")[0];
  /** public.is_admin(), asked as that user. */
  const isAdmin = (id: string) =>
    sqlValue(`
      begin;
      select set_config('request.jwt.claims', '{"sub":"${id}","role":"authenticated"}', true);
      select public.is_admin();
      commit;`)
      .split("\n")
      .at(-2);

  it("RED disabling an admin takes the role away", async () => {
    const user = await createUser("sec1-admin", FEEDER);
    try {
      expect(setRole(user.id, "admin")).toBe("admin");
      expect(isAdmin(user.id)).toBe("t");
      expect(disable(user.id)).toBe("");
      expect(roleOf(user.id)).toBe("customer");
      expect(isAdmin(user.id)).toBe("f");
    } finally {
      await deleteUser(user);
    }
  });

  it("RED the same for a vendor's staff; a second disable changes nothing and keeps the first time", async () => {
    const user = await createUser("sec1-staff", FEEDER);
    try {
      expect(setRole(user.id, "vendor_staff")).toBe("vendor_staff");
      expect(disable(user.id)).toBe("");
      expect(roleOf(user.id)).toBe("customer");
      const first = disabledAt(user.id);
      expect(first).not.toBe("");
      expect(disable(user.id)).toBe("");
      expect(roleOf(user.id)).toBe("customer");
      expect(disabledAt(user.id)).toBe(first);
    } finally {
      await deleteUser(user);
    }
  });

  it("RED a user disabled before, still an admin: the role goes, the time stays", async () => {
    const user = await createUser("sec1-before", FEEDER);
    try {
      expect(setRole(user.id, "admin")).toBe("admin");
      const first = sqlValue(`
        update platform.users set disabled_at = now() - interval '3 days'
        where id = '${user.id}' returning disabled_at;`).split("\n")[0];
      expect(disable(user.id)).toBe("");
      expect(roleOf(user.id)).toBe("customer");
      expect(disabledAt(user.id)).toBe(first);
    } finally {
      await deleteUser(user);
    }
  });
});

describe("L16: a malformed value is refused by name, never by a cast", () => {
  const owner = () => shop.members.owner.db;

  it("RED a charge id that is no uuid, in an order edit's replace list", async () => {
    const booked = await order(shop, [{ product: mine.id, from: day(40), to: day(41) }], {
      charge: 1000,
    });
    const { error } = await changeDates(shop.members.staff.db, shop, booked.orderId, {
      priced_as: "booked",
      rentals: [
        {
          rental_id: booked.rentalIds[0],
          starts_at: day(40).toISOString(),
          ends_at: day(42).toISOString(),
        },
      ],
      replace: [{ charge_id: "-".repeat(36), allocated: 0 }],
      charges: [plainCharge("booking", [periodLine(0, mine.id, day(40), day(42), 1800)])],
    });
    expect(seen(error)).toMatchObject({ code: "22023", message: "invalid_request" });
    expect(chargesOf(booked.orderId).map((c) => c.status)).toEqual(["open"]);
  });

  it("RED a rental's time that is no time, in edit_charges itself, whatever its rental id", async () => {
    // change_rental_dates() checks the times before it calls: the function's
    // own check is reached only by a direct call, made here as its owner
    // and rolled back.
    const booked = await order(shop, [{ product: mine.id, from: day(44), to: day(45) }]);
    const call = (rentalId: string) =>
      sql(`
        begin;
        select platform_private.edit_charges('${shop.id}', '${booked.orderId}',
          '${JSON.stringify({
            rentals: [
              {
                rental_id: rentalId,
                starts_at: "2027-13-45T00:00:00Z",
                ends_at: "2027-01-02T00:00:00Z",
              },
            ],
          })}'::jsonb, array['difference']);
        rollback;`).failed;
    expect(call(booked.rentalIds[0])).toMatch(/ERROR: +invalid_request/);
    expect(call(unknown())).toMatch(/ERROR: +invalid_request/);
  });

  const season = (more: Record<string, unknown>) =>
    owner().rpc("save_price_rule", {
      p_tenant_id: shop.id,
      p_rule: {
        name: name("Season"),
        starts_on: "2027-03-01",
        ends_on: "2027-03-31",
        adjust_bp: 1000,
        all_products: true,
        ...more,
      } as never,
    });

  it("RED a season's date that is no date", async () => {
    const impossible = await season({ starts_on: "2027-13-45" });
    expect(seen(impossible.error)).toMatchObject({ code: "22023", message: "invalid_season" });
    const number = await season({ ends_on: 20270331 });
    expect(seen(number.error)).toMatchObject({ code: "22023", message: "invalid_season" });
  });

  it("RED a null date keeps the date on a change, and is refused on a new season", async () => {
    const made = await season({});
    expect(made.error).toBeNull();
    const kept = await season({ id: made.data, starts_on: null, ends_on: "2027-04-15" });
    expect(kept.error).toBeNull();
    expect(
      sqlValue(
        `select starts_on || ' ' || ends_on from platform.price_rules where id = '${made.data}';`,
      ),
    ).toBe("2027-03-01 2027-04-15");
    const fresh = await season({ starts_on: null });
    expect(seen(fresh.error)).toMatchObject({ code: "22023", message: "invalid_season" });
  });

  const details = (value: Record<string, unknown>) =>
    owner().rpc("move_unit", {
      p_tenant_id: shop.id,
      p_unit_id: mine.units[0],
      p_product_id: mine.id,
      p_location_id: shop.locationId,
      p_details: value as never,
    });
  const unitRow = () =>
    sqlValue(`
      select coalesce(plate, '<null>') || '|' || plate_pending || '|' || coalesce(model_year::text, '<null>')
        || '|' || coalesce(notes, '<null>')
      from platform.units where id = '${mine.units[0]}';`);

  it("RED a vehicle's plate-pending flag and model year by their JSON type", async () => {
    const before = unitRow();
    for (const value of [
      { plate_pending: "maybe" },
      { plate_pending: null },
      { plate_pending: "true" },
      { model_year: 2020.5 },
      { model_year: "x" },
      { model_year: "2020" },
      { model_year: -1 },
    ]) {
      const { error } = await details(value);
      expect(seen(error), JSON.stringify(value)).toMatchObject({
        code: "22023",
        message: "invalid_request",
      });
    }
    expect(unitRow()).toBe(before);
  });

  it("RED a vehicle's text details as text or null only", async () => {
    const before = unitRow();
    for (const key of ["plate", "frame_number", "engine_number", "colour", "notes"]) {
      for (const value of [123, true, ["x"], { a: 1 }]) {
        const { error } = await details({ [key]: value });
        expect(seen(error), `${key}: ${JSON.stringify(value)}`).toMatchObject({
          code: "22023",
          message: "invalid_request",
        });
      }
    }
    expect(unitRow()).toBe(before);
  });

  it("a season and a vehicle's details in their right shapes still save", async () => {
    const made = await season({ repeats_yearly: true });
    expect(made.error).toBeNull();
    const plate = `SEC1-${tag}-OK`;
    const saved = await details({
      plate,
      plate_pending: false,
      model_year: 2021,
      notes: "Fine",
      colour: null,
    });
    expect(saved.error).toBeNull();
    expect(saved.data).toMatchObject({ ok: true });
    expect(unitRow()).toBe(`${plate}|false|2021|Fine`);
    const cleared = await details({ model_year: null, notes: null });
    expect(cleared.error).toBeNull();
    expect(unitRow()).toBe(`${plate}|false|<null>|<null>`);
  });
});

describe("L17 and the functions' own settings", () => {
  it("RED a signed-in user holds no MAINTAIN on tenants or memberships", () => {
    expect(
      sqlValue(`
        select count(*)
        from pg_class c, aclexplode(c.relacl) a
        where c.oid in ('platform.tenants'::regclass, 'platform.memberships'::regclass)
          and a.grantee = 'authenticated'::regrole
          and a.privilege_type = 'MAINTAIN';`),
    ).toBe("0");
  });

  it("the thirteen functions are definers with their settings, executable by who they were", () => {
    const rows = sqlValue(`
      select p.pronamespace::regnamespace || '.' || p.proname || ' ' || p.prosecdef || ' '
        || p.provolatile::text || ' ' || array_to_string(p.proconfig, ',') || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || exists (select from aclexplode(p.proacl) a where a.grantee = 0)
      from pg_proc p
      where p.pronamespace::regnamespace::text in ('public', 'platform', 'platform_private')
        and p.proname in (
          'unit_blocks_guard', 'units_product_not_retired', 'units_label_guard',
          'units_in_repair', 'shop_open_at', 'model_offer', 'search_offers', 'save_listing',
          'create_order', 'disable_user', 'edit_charges', 'save_price_rule', 'move_unit')
      order by 1;`).split("\n");
    expect(rows).toEqual([
      // name, definer, volatility, settings, anon, authenticated, PUBLIC
      `platform.create_order true v search_path="",lock_timeout=6s false ${PRICE_WRITER_MEMBER} false`,
      'platform.move_unit true v search_path="",lock_timeout=6s false true false',
      'platform.save_listing true v search_path="" false true false',
      'platform.save_price_rule true v search_path="" false true false',
      'platform_private.disable_user true v search_path="",lock_timeout=6s false false false',
      'platform_private.edit_charges true v search_path="" false false false',
      'platform_private.unit_blocks_guard true v search_path="" false false false',
      'platform_private.units_label_guard true v search_path="" false false false',
      'platform_private.units_product_not_retired true v search_path="" false false false',
      'public.model_offer true s search_path="" true true true',
      'public.search_offers true s search_path="" true true true',
      'public.shop_open_at true s search_path="" true true true',
      'public.units_in_repair true s search_path="" false true false',
    ]);
  });
});
