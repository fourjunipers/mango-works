/**
 * Issue 333, points 3 and 6 (migration
 * <timestamp>_platform_order_display_names).
 *
 * Point 3: after a swap the order page named the booked model beside the
 * new bike's plate. order_view() now gives each rental its CURRENT product
 * (`current_product_id`, `current_product_name`) beside the booked one
 * (`product_id`, `product_name`, unchanged):
 *   1. the product of the rental's live reservation (held, reserved, out);
 *   2. with none live, the product of the reservation it was returned from
 *      (returned, not swapped away);
 *   3. with neither (a draft, a cancelled rental), the booked product.
 * The deposit asked stays the booking's.
 *
 * Point 6: order_history() passes a reserve event's `hold` as the audit row
 * records it (true for a hold, false for a reserve); a row without the key
 * has none, and no other event gets one.
 *
 * Two models of this file's own in a shop of its own, a unit of its own for
 * each case. A swap is only taken on a rental that is out now and not past
 * its end, so the out rentals run from a day ago to ten days ahead; the
 * others lie on days of their own ahead. No two cases share a unit, so no
 * two can overlap.
 *
 * Red before the migration: V1, V2, V3, V5, V7, H1, H2 (and G1, G2, which
 * read the migration and what it leaves in the catalog). Pins, green before
 * and after: V4, V6, V8, H3.
 *
 * The review round (PR 335): a rental of several units whose reservations
 * name more than one product keeps its booked name (V9, red before the
 * guard); once they all name one product, it reads that one (V10, a pin).
 * V7 also pins Mark's decision on the mark: the period line keeps the booked
 * product, so the page marks it as the other vehicle (a pin).
 */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, deleteTenant, sql, type TestTenant } from "./helpers";
import { cancelRental } from "./order-edits";
import {
  bookWithDeposit,
  orderDeposits,
  orderHistory,
  orderView,
} from "./order-reads";
import {
  answer,
  cancel,
  minutes,
  order,
  pickUp,
  returnRental,
  revertReturn,
  vehicle,
  type Booked,
} from "./order-status";
import { gear, swapCharge, swapUnit } from "./rental-changes";

const CLICK = "Click 160";
const PCX = "PCX 160";

type Model = { id: string; units: string[]; next: number };

let shop: TestTenant;
let click: Model;
let pcx: Model;

const staff = () => shop.members.staff.db;
const owner = () => shop.members.owner.db;
const iso = (d: Date) => d.toISOString();
/** The model's next unit: each case takes its own. */
const unitOf = (model: Model) => {
  const unit = model.units[model.next++];
  if (!unit) throw new Error("no unit left for this case");
  return unit;
};

function run(statement: string) {
  const done = sql(statement);
  if (done.failed) throw new Error(done.failed);
  return done.out;
}

beforeAll(async () => {
  shop = await createTenant("display333", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  click = { ...(await vehicle(shop, 16)), next: 0 };
  pcx = { ...(await vehicle(shop, 12)), next: 0 };
  run(`
    update platform.products set name = '${CLICK}' where id = '${click.id}';
    update platform.products set name = '${PCX}' where id = '${pcx.id}';`);
}, 180_000);
afterAll(async () => deleteTenant(shop));

type RentalRead = {
  id: string;
  product_id: string;
  product_name: string;
  current_product_id?: string;
  current_product_name?: string;
  stage: string;
  units: { unit_id: string }[];
};
type LineRead = {
  rental_id: string | null;
  kind: string;
  product_id: string | null;
  product_name: string | null;
};

async function viewOf(orderId: string) {
  const view = (await orderView(staff(), shop, orderId)) as unknown as {
    ok: boolean;
    rentals: RentalRead[];
    lines: LineRead[];
  };
  expect(view.ok, JSON.stringify(view)).toBe(true);
  return view;
}
const rentalOf = async (orderId: string) => (await viewOf(orderId)).rentals[0];

/** move_unit(): the unit, with its bookings ahead, to another product. */
async function moveUnit(unit: string, productId: string) {
  const { data, error } = await owner().rpc("move_unit", {
    p_tenant_id: shop.id,
    p_unit_id: unit,
    p_product_id: productId,
    p_location_id: shop.locationId,
    p_expected_bookings: 1,
  } as never);
  expect(error).toBeNull();
  expect(data, JSON.stringify(data)).toMatchObject({ ok: true });
}

/** What the page reads of a rental's product: booked, then current. */
const names = (r: RentalRead) => ({
  booked: [r.product_id, r.product_name],
  current: [r.current_product_id, r.current_product_name],
});

type Out = Booked & { endsAt: Date; unit: string };

/** A rental of `model` out since yesterday, booked to end in ten days. */
async function outRental(model: Model, charge = 3000): Promise<Out> {
  const unit = unitOf(model);
  const now = Date.now();
  const b = await order(
    shop,
    [
      {
        product: model.id,
        from: minutes(-24 * 60, now),
        to: minutes(10 * 24 * 60, now),
        unit,
      },
    ],
    { charge },
  );
  const picked = await answer(pickUp(staff(), shop, b.orderId));
  expect(picked.ok, JSON.stringify(picked)).toBe(true);
  // Picked up when the rental began, so any time since can be swapped at.
  const ends = run(`
    update platform.rentals set picked_up_at = starts_at where order_id = '${b.orderId}';
    select to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    from platform.rentals where id = '${b.rentalIds[0]}';`);
  return { ...b, endsAt: new Date(ends.split("\n").pop()!), unit };
}

/**
 * A swap to a unit of `to`, `agoMs` ago; `request` is its charge or
 * `same_price`. Minutes ago, never seconds: the database refuses a swap after
 * its own now, and a PC's clock may run ahead of it.
 */
async function swap(
  o: Out,
  from: { model: Model; unit: string },
  to: Model,
  agoMs: number,
  request: (at: Date, toUnit: string) => Record<string, unknown>,
) {
  const unit = unitOf(to);
  const at = new Date(Date.now() - agoMs);
  const done = await answer(
    swapUnit(staff(), shop, o.orderId, o.rentalIds[0], {
      unit_id: unit,
      was_unit_id: from.unit,
      at: iso(at),
      ...request(at, unit),
    }),
  );
  expect(done.ok, JSON.stringify(done)).toBe(true);
  return unit;
}

/** A priced swap: the new bike's period, the old bike's unused part credited. */
const priced =
  (o: Out, to: Model, from: Model, amount = 1800, credit = 1500) =>
  (at: Date) => ({
    charge: swapCharge(to.id, from.id, at, o.endsAt, amount, credit),
  });

// ------------------------------------------------------------------ point 3

describe("order_view(): each rental's current product (issue 333, point 3)", () => {
  it("V1: a Click 160 swapped to a PCX 160 reads PCX 160 as its current product; the booked one stays Click 160", async () => {
    const o = await outRental(click);
    const to = await swap(o, { model: click, unit: o.unit }, pcx, 120_000, priced(o, pcx, click));
    const r = await rentalOf(o.orderId);
    expect(names(r)).toEqual({
      booked: [click.id, CLICK],
      current: [pcx.id, PCX],
    });
    expect(r.units.map((u) => u.unit_id)).toEqual([to]);
  });

  it("V2: A to B and back to A reads A", async () => {
    const o = await outRental(click);
    const b = await swap(o, { model: click, unit: o.unit }, pcx, 240_000, priced(o, pcx, click));
    expect(names(await rentalOf(o.orderId)).current).toEqual([pcx.id, PCX]);
    const a = await swap(o, { model: pcx, unit: b }, click, 120_000, priced(o, click, pcx, 1500, 1800));
    const r = await rentalOf(o.orderId);
    expect(names(r)).toEqual({
      booked: [click.id, CLICK],
      current: [click.id, CLICK],
    });
    expect(r.units.map((u) => u.unit_id)).toEqual([a]);
  });

  it("V3: a swap with no charge reads the new model: by the 'No charge' option, and with no charge written at all (no line names the new model)", async () => {
    // "No charge": a swap charge of 0.
    const free = await outRental(click);
    await swap(free, { model: click, unit: free.unit }, pcx, 120_000, (at) => ({
      charge: swapCharge(pcx.id, click.id, at, free.endsAt, 1500, 1500, {
        option: "no_charge",
      }),
    }));
    expect(names(await rentalOf(free.orderId)).current).toEqual([pcx.id, PCX]);

    // The same price: only the vehicle changes, nothing is written to the
    // charges, so no line of the order names the PCX.
    const same = await outRental(click);
    await swap(same, { model: click, unit: same.unit }, pcx, 120_000, () => ({
      same_price: true,
    }));
    const view = await viewOf(same.orderId);
    expect(view.lines.length).toBeGreaterThan(0);
    expect(view.lines.filter((l) => l.product_id === pcx.id)).toEqual([]);
    expect(names(view.rentals[0])).toEqual({
      booked: [click.id, CLICK],
      current: [pcx.id, PCX],
    });
  });

  it("V4 (pin): a rental never swapped keeps its booked name: reserved, out and returned", async () => {
    const day = 20 * 24 * 60;
    const reserved = await order(shop, [
      {
        product: click.id,
        from: minutes(day),
        to: minutes(day + 24 * 60),
        unit: unitOf(click),
      },
    ]);
    const out = await outRental(click);
    const back = await outRental(pcx);
    const returned = await answer(
      returnRental(staff(), shop, back.orderId, back.rentalIds[0]),
    );
    expect(returned.ok, JSON.stringify(returned)).toBe(true);
    for (const [orderId, model, name, stage] of [
      [reserved.orderId, click, CLICK, "reserved"],
      [out.orderId, click, CLICK, "out"],
      [back.orderId, pcx, PCX, "returned"],
    ] as const) {
      const r = await rentalOf(orderId);
      expect(r.stage).toBe(stage);
      expect(r.product_id).toBe(model.id);
      expect(r.product_name).toBe(name);
      // Absent before the migration: the page then reads the booked name.
      expect(r.current_product_id ?? r.product_id, stage).toBe(model.id);
      expect(r.current_product_name ?? r.product_name, stage).toBe(name);
    }
  });

  it("V5: returned after a swap reads the new model, and still does once the return is undone", async () => {
    const o = await outRental(click);
    await swap(o, { model: click, unit: o.unit }, pcx, 120_000, priced(o, pcx, click));
    const returned = await answer(
      returnRental(staff(), shop, o.orderId, o.rentalIds[0]),
    );
    expect(returned.ok, JSON.stringify(returned)).toBe(true);
    const back = await rentalOf(o.orderId);
    expect(back.stage).toBe("returned");
    expect(names(back).current).toEqual([pcx.id, PCX]);

    const undone = await answer(
      revertReturn(owner(), shop, o.orderId, o.rentalIds[0]),
    );
    expect(undone.ok, JSON.stringify(undone)).toBe(true);
    const again = await rentalOf(o.orderId);
    expect(again.stage).toBe("out");
    expect(names(again)).toEqual({
      booked: [click.id, CLICK],
      current: [pcx.id, PCX],
    });
  });

  it("V6 (pin): a cancelled rental, a cancelled order and a draft read the booked name", async () => {
    const day = 30 * 24 * 60;
    const line = (model: Model, n: number, unit = true) => ({
      product: model.id,
      from: minutes(day + n * 2 * 24 * 60),
      to: minutes(day + (n * 2 + 1) * 24 * 60),
      ...(unit ? { unit: unitOf(model) } : {}),
    });
    // One rental of two cancelled; the other stays.
    const two = await order(shop, [line(click, 0), line(pcx, 0)]);
    const gone = await answer(
      cancelRental(staff(), shop, two.orderId, two.rentalIds[0], {
        priced_as: "booked",
      }),
    );
    expect(gone.ok, JSON.stringify(gone)).toBe(true);
    // A whole order cancelled.
    const whole = await order(shop, [line(pcx, 1)]);
    const cancelled = await answer(cancel(staff(), shop, whole.orderId));
    expect(cancelled.ok, JSON.stringify(cancelled)).toBe(true);
    // A draft: no reservation at all.
    const draft = await order(shop, [line(click, 2, false)], { action: "draft" });

    const rentals = [
      (await viewOf(two.orderId)).rentals.find((r) => r.id === two.rentalIds[0])!,
      await rentalOf(whole.orderId),
      await rentalOf(draft.orderId),
    ];
    expect(rentals.map((r) => r.stage)).toEqual(["canceled", "canceled", "draft"]);
    expect(
      rentals.map((r) => [
        r.product_name,
        r.current_product_id ?? r.product_id,
        r.current_product_name ?? r.product_name,
      ]),
    ).toEqual([
      [CLICK, click.id, CLICK],
      [PCX, pcx.id, PCX],
      [CLICK, click.id, CLICK],
    ]);
  });

  it("V7: a unit moved to another model before pickup takes its booking along: the rental reads the unit's new model", async () => {
    const day = 40 * 24 * 60;
    const unit = unitOf(click);
    const o = await order(
      shop,
      [{ product: click.id, from: minutes(day), to: minutes(day + 24 * 60), unit }],
      { charge: 3000 },
    );
    await moveUnit(unit, pcx.id);
    const view = await viewOf(o.orderId);
    const r = view.rentals[0];
    expect(r.stage).toBe("reserved");
    expect(names(r)).toEqual({
      booked: [click.id, CLICK],
      current: [pcx.id, PCX],
    });
    expect(r.units.map((u) => u.unit_id)).toEqual([unit]);
    // A pin (Mark's decision on the mark): the period line keeps the booked
    // product, so under the heading "PCX 160" the page marks it as the other
    // vehicle, "· Click 160" (the mapper's part: order-view-read.test.ts).
    expect(
      view.lines
        .filter((l) => l.kind === "period")
        .map((l) => [l.rental_id, l.product_id, l.product_name]),
    ).toEqual([[r.id, click.id, CLICK]]);
  });

  describe("a rental of several units (gear), moved unit by unit", () => {
    const day = 44 * 24 * 60;
    const nameOf = (id: string) =>
      run(`select name from platform.products where id = '${id}';`);
    /**
     * Two helmets on one rental, reserved; then `count` of them moved to
     * another product. Two products of its own for each case: gear units are
     * not chosen, so a shared one could hold both cases' bookings.
     */
    async function moved(n: number, count: 1 | 2) {
      const ids = [await gear(shop, 2), await gear(shop, 2)];
      const helmets = ids.map((id) => ({ id, name: nameOf(id) }));
      const o = await order(shop, [
        {
          product: helmets[0].id,
          type: "gear",
          quantity: 2,
          from: minutes(day + n * 2 * 24 * 60),
          to: minutes(day + (n * 2 + 1) * 24 * 60),
        },
      ]);
      const units = o.unitIds[0];
      expect(units).toHaveLength(2);
      for (const unit of units.slice(0, count)) await moveUnit(unit, helmets[1].id);
      const r = await rentalOf(o.orderId);
      expect(r.stage).toBe("reserved");
      expect(r.units.map((u) => u.unit_id).sort()).toEqual([...units].sort());
      // What the rental's live reservations name now.
      const products = run(`
        select string_agg(distinct p.name, ',' order by p.name)
        from platform.reservations r join platform.products p on p.id = r.product_id
        where r.rental_id = '${r.id}' and r.state = 'reserved';`);
      return { r, products, helmets };
    }

    it("V9: with ONE of two units moved to another product, its reservations name two products: the rental keeps its booked name", async () => {
      const { r, products, helmets } = await moved(0, 1);
      expect(products).toBe([helmets[0].name, helmets[1].name].sort().join(","));
      expect(names(r)).toEqual({
        booked: [helmets[0].id, helmets[0].name],
        current: [helmets[0].id, helmets[0].name],
      });
    });

    it("V10 (pin): with BOTH units moved, every reservation names the new product: the rental reads it", async () => {
      const { r, products, helmets } = await moved(1, 2);
      expect(products).toBe(helmets[1].name);
      expect(names(r)).toEqual({
        booked: [helmets[0].id, helmets[0].name],
        current: [helmets[1].id, helmets[1].name],
      });
    });
  });

  it("V8 (pin): the deposit asked stays the booking's after a swap to another model", async () => {
    const now = Date.now();
    const d = await bookWithDeposit(
      shop,
      click.id,
      minutes(-24 * 60, now),
      minutes(10 * 24 * 60, now),
      3000,
      5000,
    );
    const asked = async () => {
      const deposits = await orderDeposits(staff(), shop, d.orderId);
      expect(deposits.ok, JSON.stringify(deposits)).toBe(true);
      return [deposits.required, deposits.order_required, deposits.required_total];
    };
    const before = await asked();
    expect(before).toEqual([[{ rental_id: d.rentalId, amount: 5000 }], 0, 5000]);

    const picked = await answer(pickUp(staff(), shop, d.orderId));
    expect(picked.ok, JSON.stringify(picked)).toBe(true);
    const [ends, unit] = run(`
      update platform.rentals set picked_up_at = starts_at where order_id = '${d.orderId}';
      select to_char(n.ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || b.unit_id
      from platform.rentals n
      join platform.reservations r on r.rental_id = n.id and r.state = 'out'
      join platform.unit_blocks b on b.reservation_id = r.id
      where n.id = '${d.rentalId}';`)
      .split("\n")
      .pop()!
      .split("|");
    const o: Out = {
      orderId: d.orderId,
      rentalIds: [d.rentalId],
      reservationIds: [],
      unitIds: [[unit]],
      endsAt: new Date(ends),
      unit,
    };
    await swap(o, { model: click, unit }, pcx, 120_000, priced(o, pcx, click));
    expect(await asked()).toEqual(before);
  });
});

// ------------------------------------------------------------------ point 6

describe("order_history(): a hold is told from a reserve (issue 333, point 6)", () => {
  const day = 50 * 24 * 60;
  const line = (n: number) => ({
    product: click.id,
    from: minutes(day + n * 2 * 24 * 60),
    to: minutes(day + (n * 2 + 1) * 24 * 60),
  });
  const reserveEvents = async (orderId: string) => {
    const history = await orderHistory(staff(), shop, orderId);
    expect(history.ok, JSON.stringify(history)).toBe(true);
    return history.events.filter((e) => e.event === "reserve");
  };

  it("H1: a hold's reserve event has detail.hold true", async () => {
    const o = await order(shop, [line(0)], { action: "hold" });
    const events = await reserveEvents(o.orderId);
    expect(events).toHaveLength(1);
    expect(events[0].detail.hold).toBe(true);
  });

  it("H2: a reserve's event has detail.hold false, as its audit row records it", async () => {
    const o = await order(shop, [line(1)]);
    const events = await reserveEvents(o.orderId);
    expect(events).toHaveLength(1);
    expect(events[0].detail.hold).toBe(false);
    expect(
      run(`select after ->> 'hold' from platform.audit_events
        where entity = 'bookings' and entity_id = '${o.orderId}' and action = 'reserve';`),
    ).toBe("false");
  });

  it("H3 (pin): a reserve row without the key has no hold in its detail, and no other event gets one", async () => {
    // A draft's own event records hold false on its audit row: not passed on.
    const o = await order(shop, [line(2)], { action: "draft" });
    // A reserve row as written before the key existed.
    run(`insert into platform.audit_events (tenant_id, entity, entity_id, action, after)
      values ('${shop.id}', 'bookings', '${o.orderId}', 'reserve',
        '{"channel": "walk_in", "mode": "staff"}'::jsonb);`);
    const history = await orderHistory(staff(), shop, o.orderId);
    expect(history.ok, JSON.stringify(history)).toBe(true);
    expect(history.events.map((e) => e.event).sort()).toEqual(["draft", "reserve"]);
    for (const e of history.events)
      expect(e.detail, e.event).not.toHaveProperty("hold");
    expect(
      history.events.find((e) => e.event === "reserve")!.detail,
    ).toMatchObject({ channel: "walk_in" });
  });
});

// ------------------------------------------------------------------ the migration

describe("the migration that re-creates order_view() and order_history()", () => {
  const FOLDER = fileURLToPath(
    new URL("../../../../supabase/migrations/", import.meta.url),
  );
  const SUFFIX = "_platform_order_display_names.sql";

  it("G1: each function is checked by md5 against the body it replaces, and the later migrations that define either are 20270101002950_platform_staff_charges.sql, 20270101003740_platform_deposit_rule.sql, 20270101004020_platform_saved_prices.sql and 20270101004090_platform_undo_payment.sql (order_history()) and 20270101003660_platform_money_fixes.sql (order_view())", () => {
    const files = readdirSync(FOLDER)
      .filter((name) => name.endsWith(".sql"))
      .sort();
    const mine = files.filter((name) => name.endsWith(SUFFIX));
    expect(mine).toHaveLength(1);
    // A later migration may come; one that defines order_view() or
    // order_history() again must start from this one's bodies, and this
    // file's cases then belong with it.
    const later = files.slice(files.indexOf(mine[0]) + 1).filter((name) => {
      const sqlText = readFileSync(`${FOLDER}${name}`, "utf8").toLowerCase();
      return ["function platform.order_view(", "function platform.order_history("].some(
        (definition) => sqlText.includes(definition),
      );
    });
    expect(later).toEqual([
      "20270101002950_platform_staff_charges.sql",
      // Starts from this migration's order_view(): its guard names that md5.
      "20270101003660_platform_money_fixes.sql",
      // Starts from the staff charges' order_history(), by its md5 too.
      "20270101003740_platform_deposit_rule.sql",
      // order_history() again, from 3740's: a price typed on a saved order.
      "20270101004020_platform_saved_prices.sql",
      // And once more, from 4020's: an undone payment or deposit.
      "20270101004090_platform_undo_payment.sql",
    ]);
    const text = readFileSync(`${FOLDER}${mine[0]}`, "utf8");
    for (const [fn, md5] of [
      ["platform.order_view(uuid,uuid)", "05738ed1959c977fff5fcd7e11045d9f"],
      ["platform.order_history(uuid,uuid)", "ce1943827db0d44304301101646159d6"],
    ])
      expect(text, fn).toContain(`('${fn}', '${md5}')`);
  });

  it("G2: both stay definers and stable, with the search path and the 6-second lock timeout pinned, for authenticated and the server only", () => {
    const rows = run(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
        || coalesce(array_to_string(p.proconfig, ','), 'none') || ' | '
        || ((select array_agg(distinct a.grantee order by a.grantee) from aclexplode(p.proacl) a)
          = (select array_agg(r order by r) from unnest(array[p.proowner,
            'authenticated'::regrole::oid, 'service_role'::regrole::oid]) r))
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'platform' and p.proname in ('order_view', 'order_history')
      order by 1;`).split("\n");
    expect(rows).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | definer, volatility, config | exactly owner + the two
      'platform.order_history false true true false | true s search_path="",lock_timeout=6s | true',
      'platform.order_view false true true false | true s search_path="",lock_timeout=6s | true',
    ]);
  });
});
