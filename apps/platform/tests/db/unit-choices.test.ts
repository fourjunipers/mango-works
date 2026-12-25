/**
 * The bike list: platform.unit_choices() (migration 20270101003710;
 * one-order-page.md §20.3).
 *
 * For a rental on an order, or a line of New order not stored yet: every bike
 * of the model at the place, which are free, and what keeps each of the
 * others. "Free" is the database's one rule, so the heart of this file holds
 * the read to what the order functions then do: for every bike of a made-up
 * fleet, `free` is true exactly when assign_order_units() takes it, each bike
 * tried in a transaction that is undone.
 */
import { exactlyOne } from "@mango/db/rows";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  holdJobsOffForFile,
  anonClient,
  createTenant,
  createUser,
  deleteTenant,
  deleteUser,
  sql,
  sqlValue,
  type Db,
  type TestTenant,
  type TestUser,
} from "./helpers";
import {
  answer as answered,
  asBookedBefore,
  minutes,
  name,
  order,
  pickUp,
  returnRental,
  runOut,
  service,
  vehicle,
} from "./order-status";

// A test here needs a hold that has run out and is not swept yet: the stack's
// own minute job is held off for this file, so it can't sweep it first.
holdJobsOffForFile();

vi.setConfig({ testTimeout: 60_000 });

const HOUR = 60;
const DAY = 24 * HOUR;

type KeptBy = {
  what: "order" | "late" | "this_order" | "workshop" | "transfer";
  order_id?: string;
  number?: number;
  until?: string;
  due?: string;
};
type Choice = {
  unit_id: string;
  plate: string | null;
  label: string | null;
  current: boolean;
  free: boolean;
  kept_by?: KeptBy;
};
type Choices = { ok: boolean; reason?: string; units?: Choice[] };

let shop: TestTenant;
let other: TestTenant;
let outsider: TestUser;
/** One reading of the clock for the whole file. */
const now = Date.now();
const at = (n: number) => minutes(n, now);
/** The time asked in every example: 10 to 13 days from now. */
const FROM = 10 * DAY;
const TO = 13 * DAY;
const staff = () => shop.members.staff.db;

beforeAll(async () => {
  const bangkok = { country: "TH", currency: "THB", locale: "th-TH", timezone: "Asia/Bangkok" };
  shop = await createTenant("unitchoices", bangkok);
  other = await createTenant("unitchoicesb", bangkok);
  outsider = await createUser("unitchoices-outsider");
}, 180_000);
afterAll(async () => {
  await deleteTenant(shop);
  await deleteTenant(other);
  await deleteUser(outsider);
});

function run(statements: string) {
  const { failed } = sql(statements);
  if (failed) throw new Error(failed);
}

const raw = (client: Db, request: unknown, tenantId = shop.id) =>
  client.rpc("unit_choices", { p_tenant_id: tenantId, p_request: request as never }) as unknown as Promise<{
    data: Choices | null;
    error: { code: string; message: string } | null;
  }>;

async function choices(client: Db, request: unknown, tenantId?: string): Promise<Choices> {
  const { data, error } = await raw(client, request, tenantId);
  if (error) throw new Error(`${error.code} ${error.message}`);
  return data!;
}
async function units(request: unknown, client: Db = staff()): Promise<Choice[]> {
  const read = await choices(client, request);
  expect(read, JSON.stringify(read)).toMatchObject({ ok: true });
  return read.units!;
}

/** A line of New order. */
const line = (product: string, from = FROM, to = TO, more: Record<string, unknown> = {}) => ({
  product_id: product,
  location_id: shop.locationId,
  starts_at: at(from).toISOString(),
  ends_at: at(to).toISOString(),
  ...more,
});

const blocked = (unit: string, from: number, to: number | null) =>
  run(
    `insert into platform.unit_blocks (tenant_id, unit_id, kind, period) values ('${shop.id}', '${unit}', 'downtime', tstzrange('${at(from).toISOString()}', ${to === null ? "null" : `'${at(to).toISOString()}'`}, '[)'));`,
  );
const numberOf = (orderId: string) =>
  Number(sqlValue(`select number from platform.orders where id = '${orderId}';`));
const time = (text: string | undefined) => (text === undefined ? undefined : new Date(text).getTime());

/**
 * What a call answers for each bike, each tried alone as the staff member and
 * undone: "ok", or the reason it was refused for.
 */
function tried(bikes: string[], call: (unit: string) => string): Record<string, string> {
  const claims = JSON.stringify({ sub: shop.members.staff.id, role: "authenticated" });
  const out = sqlValue(
    bikes
      .map((unit) =>
        [
          "begin;",
          `select set_config('request.jwt.claims', '${claims}', true);`,
          "set local role authenticated;",
          call(unit),
          "rollback;",
        ].join("\n"),
      )
      .join("\n"),
  );
  const answers = out
    .split("\n")
    .filter((row) => row.startsWith("{") && row.includes('"ok"'))
    .map((row) => JSON.parse(row) as { ok: boolean; reason?: string });
  expect(answers).toHaveLength(bikes.length);
  return Object.fromEntries(
    bikes.map((unit, i) => [unit, answers[i].ok ? "ok" : String(answers[i].reason)]),
  );
}
const assigned = (made: { orderId: string; rentalIds: string[] }, bikes: string[]) =>
  tried(
    bikes,
    (unit) =>
      `select platform.assign_order_units('${shop.id}', '${made.orderId}', '${made.rentalIds[0]}', array['${unit}']::uuid[]);`,
  );
const reserved = (product: string, bikes: string[], from = FROM, to = TO) =>
  tried(bikes, (unit) => {
    const request = JSON.stringify({
      channel: "walk_in",
      mode: "staff",
      action: "reserve",
      lines: [{ ...line(product, from, to), quantity: 1, unit_ids: [unit] }],
    });
    return `select platform.create_order('${shop.id}', '${request}'::jsonb);`;
  });

/** What refuses a bike, from what the list says keeps it. */
const refusal = (choice: Choice) =>
  choice.free ? "ok" : choice.kept_by!.what === "this_order" ? "unit_twice" : "unit_taken";

type Fleet = {
  product: string;
  bikes: Record<string, string>;
  orders: Record<string, string>;
  /** The saved order of the examples: its first rental is the one asked about. */
  saved: { orderId: string; rentalIds: string[] };
};

/** One bike for every way to be free or kept, seen from FROM to TO. */
async function makeFleet(): Promise<Fleet> {
  // 24 hours between online bookings: staff are not bound by it.
  const made = await vehicle(shop, 1, { after: DAY });
  const product = made.id;
  const bikes: Record<string, string> = { nextToOnline: made.units[0] };
  const orders: Record<string, string> = {};
  // The only bike yet, so the online booking takes it: back 2 hours before.
  const online = await service.rpc("create_order", {
    p_tenant_id: shop.id,
    p_order: {
      channel: "booking_page",
      mode: "instant",
      action: "reserve",
      lines: [{ ...line(product, FROM - 3 * DAY, FROM - 2 * HOUR), quantity: 1 }],
    } as never,
  });
  expect(online.data, JSON.stringify(online)).toMatchObject({ ok: true });

  const names = [
    "own", "plain", "holdRanOut", "held", "reserved", "touching", "longBlock", "late", "outNow",
    "outUntilThen", "sameOrder", "workshopUntil", "workshopOpen", "workshopOver", "maintenance",
    "maintenanceUntil", "returned", "retired", "elsewhere",
  ];
  const place = await exactlyOne(
    service
      .from("locations")
      .insert({ tenant_id: shop.id, name: name("Beach"), timezone: "Asia/Bangkok" })
      .select("id")
      .throwOnError(),
  );
  const rows = await service
    .from("units")
    .insert(
      names.map((bike) => ({
        tenant_id: shop.id,
        product_id: product,
        location_id: bike === "elsewhere" ? place.data!.id : shop.locationId,
        plate: name(bike),
      })),
    )
    .select("id, plate")
    .throwOnError();
  for (const row of rows.data!) bikes[row.plate!.split(" ")[0]] = row.id;

  const book = async (
    bike: string,
    from: number,
    to: number,
    options: { action?: "hold" | "reserve" } = {},
  ) => {
    const booked = await order(
      shop,
      [{ product, from: at(from), to: at(to), unit: bikes[bike] }],
      options,
    );
    orders[bike] = booked.orderId;
    return booked;
  };
  await book("holdRanOut", FROM, TO, { action: "hold" });
  runOut(orders.holdRanOut);
  await book("held", FROM - DAY, FROM + HOUR, { action: "hold" });
  await book("reserved", FROM + DAY, FROM + 2 * DAY);
  await book("touching", FROM - 2 * DAY, FROM);
  await book("longBlock", FROM - 2 * DAY, FROM - 2 * HOUR);
  asBookedBefore(orders.longBlock, { after: DAY });
  for (const [bike, to] of [["late", -HOUR], ["outNow", 2 * DAY], ["outUntilThen", FROM + DAY]] as const) {
    await book(bike, -3 * DAY, to);
    expect(await answered(pickUp(staff(), shop, orders[bike]))).toMatchObject({ ok: true });
  }
  const back = await book("returned", -3 * DAY, -HOUR);
  expect(await answered(pickUp(staff(), shop, back.orderId))).toMatchObject({ ok: true });
  expect(
    await answered(
      returnRental(staff(), shop, back.orderId, back.rentalIds[0], { waive_reason: "Test" }),
    ),
  ).toMatchObject({ ok: true });

  blocked(bikes.workshopUntil, 9 * DAY, 11 * DAY);
  blocked(bikes.workshopOpen, 0, null);
  blocked(bikes.workshopOver, 0, FROM);
  blocked(bikes.maintenanceUntil, 0, 12 * DAY);
  run(`
    update platform.units set status = 'maintenance' where id in ('${bikes.maintenance}', '${bikes.maintenanceUntil}');
    update platform.units set status = 'retired' where id = '${bikes.retired}';`);

  // The order of the examples: its own bike, and another from the very
  // moment the first rental ends (touching: a bike is on an order once).
  const saved = await order(shop, [
    { product, from: at(FROM), to: at(TO), unit: bikes.own },
    { product, from: at(TO), to: at(TO + DAY), unit: bikes.sameOrder },
  ]);
  return { product, bikes, orders, saved };
}

describe("a made-up fleet, one bike for every case", () => {
  let fleet: Fleet;
  let listed: string[];
  const named = (rows: Choice[]) =>
    Object.fromEntries(
      Object.entries(fleet.bikes).map(([bike, id]) => [bike, rows.find((row) => row.unit_id === id)]),
    ) as Record<string, Choice>;

  beforeAll(async () => {
    fleet = await makeFleet();
    listed = Object.entries(fleet.bikes)
      .filter(([bike]) => bike !== "retired" && bike !== "elsewhere")
      .map(([, id]) => id);
  }, 180_000);

  it("a saved order: free is true exactly when assign_order_units() then takes the bike, for every bike", async () => {
    const rows = await units({ rental_id: fleet.saved.rentalIds[0] });
    expect(rows.map((r) => r.unit_id).sort()).toEqual([...listed].sort());
    expect(Object.fromEntries(rows.map((r) => [r.unit_id, refusal(r)]))).toEqual(
      assigned(fleet.saved, rows.map((r) => r.unit_id)),
    );
    // Both answers are in the fleet, so neither side is trivially equal.
    expect(rows.filter((r) => r.free).length).toBeGreaterThan(4);
    expect(rows.filter((r) => !r.free).length).toBeGreaterThan(8);
  });

  it("New order: free is true exactly when Reserve takes the bike, and when assign_order_units() takes it for that line once saved", async () => {
    const rows = await units(line(fleet.product));
    expect(rows.map((r) => r.unit_id).sort()).toEqual([...listed].sort());
    const said = Object.fromEntries(rows.map((r) => [r.unit_id, refusal(r)]));
    expect(said).toEqual(reserved(fleet.product, rows.map((r) => r.unit_id)));

    // The same line, saved on a bike of its own: that bike apart, assigning
    // each of the others answers what the list said before.
    const extra = await exactlyOne(
      service
        .from("units")
        .insert({
          tenant_id: shop.id,
          product_id: fleet.product,
          location_id: shop.locationId,
          plate: name("extra"),
        })
        .select("id")
        .throwOnError(),
    );
    const made = await order(shop, [
      { product: fleet.product, from: at(FROM), to: at(TO), unit: extra.data!.id },
    ]);
    try {
      expect(said).toEqual(assigned(made, rows.map((r) => r.unit_id)));
    } finally {
      await service.rpc("cancel_order", { p_tenant_id: shop.id, p_order_id: made.orderId } as never);
      run(`update platform.units set status = 'retired' where id = '${extra.data!.id}';`);
    }
  });

  it("each reason, once: another order, late, this order, the workshop with and without an end", async () => {
    const rows = named(await units({ rental_id: fleet.saved.rentalIds[0] }));
    const kept = (bike: string) => {
      const { until, due, ...rest } = rows[bike].kept_by!;
      return {
        ...rest,
        ...(until === undefined ? {} : { until: time(until) }),
        ...(due === undefined ? {} : { due: time(due) }),
      };
    };
    const on = (bike: string, until: number) => ({
      what: "order",
      order_id: fleet.orders[bike],
      number: numberOf(fleet.orders[bike]),
      until: at(until).getTime(),
    });
    expect(kept("held")).toEqual(on("held", FROM + HOUR));
    expect(kept("reserved")).toEqual(on("reserved", FROM + 2 * DAY));
    expect(kept("outUntilThen")).toEqual(on("outUntilThen", FROM + DAY));
    // Booked before 20270101003640: kept as long as its block says.
    expect(kept("longBlock")).toEqual(on("longBlock", FROM - 2 * HOUR + DAY));
    expect(kept("late")).toEqual({
      what: "late",
      order_id: fleet.orders.late,
      number: numberOf(fleet.orders.late),
      due: at(-HOUR).getTime(),
    });
    expect(kept("sameOrder")).toEqual({ what: "this_order" });
    expect(kept("workshopUntil")).toEqual({ what: "workshop", until: at(11 * DAY).getTime() });
    expect(kept("workshopOpen")).toEqual({ what: "workshop" });
    expect(kept("maintenance")).toEqual({ what: "workshop" });
    expect(kept("maintenanceUntil")).toEqual({ what: "workshop", until: at(12 * DAY).getTime() });
  });

  it("free, with nothing said: a hold that ran out, a rental that touches, one that is back in time, a workshop stay that is over, a bike returned", async () => {
    const rows = named(await units({ rental_id: fleet.saved.rentalIds[0] }));
    for (const bike of ["plain", "holdRanOut", "touching", "outNow", "workshopOver", "returned"])
      expect(rows[bike], bike).toEqual({
        unit_id: fleet.bikes[bike],
        plate: expect.stringContaining(bike),
        label: null,
        current: false,
        free: true,
      });
  });

  it("the order's own bike is current and free; for New order it is on that order, and nothing is current", async () => {
    const saved = await units({ rental_id: fleet.saved.rentalIds[0] });
    expect(saved.filter((r) => r.current).map((r) => r.unit_id)).toEqual([fleet.bikes.own]);
    expect(named(saved).own).toMatchObject({ current: true, free: true });
    expect(named(saved).own).not.toHaveProperty("kept_by");
    const fresh = await units(line(fleet.product));
    expect(fresh.filter((r) => r.current)).toEqual([]);
    expect(named(fresh).own.kept_by).toMatchObject({ what: "order", order_id: fleet.saved.orderId });
  });

  it("staff inside an online booking's time between: free for both requests, while an online customer is offered nothing sooner", async () => {
    expect(named(await units({ rental_id: fleet.saved.rentalIds[0] })).nextToOnline.free).toBe(true);
    expect(named(await units(line(fleet.product))).nextToOnline.free).toBe(true);
    // The same bike, asked for online: within the 24 hours.
    expect(
      sqlValue(
        `select platform_private.unit_free_except('${fleet.bikes.nextToOnline}', platform_private.online_window('${fleet.product}', '${at(FROM).toISOString()}', '${at(TO).toISOString()}'), '{}');`,
      ),
    ).toBe("f");
  });

  it("a bike out late is kept for dates a month ahead too, and once more only by that", async () => {
    const rows = named(await units(line(fleet.product, 40 * DAY, 42 * DAY)));
    expect(rows.late).toMatchObject({ free: false, kept_by: { what: "late" } });
    for (const bike of ["held", "reserved", "longBlock", "outUntilThen", "workshopUntil"])
      expect(rows[bike].free, bike).toBe(true);
    expect(rows.workshopOpen.kept_by).toEqual({ what: "workshop" });
    // Set to maintenance: kept for every date, with no end the block no longer gives.
    expect(rows.maintenanceUntil.kept_by).toEqual({ what: "workshop" });
  });

  it("New order with the order it is added to: that order's bikes are \"this order\" at an overlapping or touching time, and free at another", async () => {
    const more = { order_id: fleet.saved.orderId };
    const overlapping = named(await units(line(fleet.product, FROM, TO, more)));
    expect(overlapping.own.kept_by).toEqual({ what: "this_order" });
    expect(overlapping.sameOrder.kept_by).toEqual({ what: "this_order" });
    const apart = named(await units(line(fleet.product, TO + 3 * DAY, TO + 4 * DAY, more)));
    expect(apart.own.free).toBe(true);
    expect(apart.sameOrder.free).toBe(true);
    // Without it, a bike whose rental only touches is free.
    expect(named(await units(line(fleet.product))).sameOrder.free).toBe(true);
  });

  it("free bikes first, then the others, by plate inside each", async () => {
    const rows = await units({ rental_id: fleet.saved.rentalIds[0] });
    const free = rows.filter((r) => r.free);
    expect(rows.slice(0, free.length)).toEqual(free);
    const sorted = sqlValue(
      `select string_agg(id::text, ',' order by plate, id) from platform.units where product_id = '${fleet.product}';`,
    ).split(",");
    for (const part of [free, rows.filter((r) => !r.free)])
      expect(part.map((r) => r.unit_id)).toEqual(
        sorted.filter((id) => part.some((r) => r.unit_id === id)),
      );
  });

  it("names no customer: a bike's entry holds these keys and no other", async () => {
    const rows = await units({ rental_id: fleet.saved.rentalIds[0] });
    const keys = new Set(rows.flatMap((r) => [...Object.keys(r), ...Object.keys(r.kept_by ?? {})]));
    expect([...keys].sort()).toEqual(
      ["current", "due", "free", "kept_by", "label", "number", "order_id", "plate", "unit_id", "until", "what"],
    );
    const people = sqlValue(
      `select string_agg(id::text || ',' || full_name, ',') from platform.customers where tenant_id = '${shop.id}';`,
    ).split(",");
    expect(people.length).toBeGreaterThan(10);
    for (const person of people) expect(JSON.stringify(rows)).not.toContain(person);
  });
});

describe("one reason a bike: the first thing in the way", () => {
  it("two orders in the way: the one that begins first; late comes before both", async () => {
    const bike = await vehicle(shop, 1);
    const late = await order(shop, [{ product: bike.id, from: at(-2 * DAY), to: at(-HOUR) }]);
    const second = await order(shop, [{ product: bike.id, from: at(FROM + 2 * DAY), to: at(TO) }]);
    const first = await order(shop, [{ product: bike.id, from: at(FROM), to: at(FROM + DAY) }]);
    const reason = async () => (await units(line(bike.id)))[0].kept_by;
    expect(await reason()).toMatchObject({ what: "order", order_id: first.orderId });
    expect(second.orderId).not.toBe(first.orderId);
    expect(await answered(pickUp(staff(), shop, late.orderId))).toMatchObject({ ok: true });
    expect(await reason()).toMatchObject({ what: "late", order_id: late.orderId });
  });

  it("a time already past, over a rental that is back: kept by that order, as Reserve says", async () => {
    const bike = await vehicle(shop, 1);
    const made = await order(shop, [{ product: bike.id, from: at(-3 * DAY), to: at(-HOUR) }]);
    expect(await answered(pickUp(staff(), shop, made.orderId))).toMatchObject({ ok: true });
    expect(
      await answered(returnRental(staff(), shop, made.orderId, made.rentalIds[0], { waive_reason: "Test" })),
    ).toMatchObject({ ok: true });
    const [row] = await units(line(bike.id, -2 * DAY, DAY));
    expect(row).toMatchObject({ free: false, kept_by: { what: "order", order_id: made.orderId } });
    expect(reserved(bike.id, bike.units, -2 * DAY, DAY)).toEqual({ [bike.units[0]]: "unit_taken" });
  });
});

describe("a saved order is asked about as it was stored", () => {
  it("its own bike put into maintenance: still current and free, for assigning it again is accepted; New order says workshop", async () => {
    const bike = await vehicle(shop, 1);
    const made = await order(shop, [{ product: bike.id, from: at(FROM), to: at(TO) }]);
    run(`update platform.units set status = 'maintenance' where id = '${bike.units[0]}';`);
    const [row] = await units({ rental_id: made.rentalIds[0] });
    expect(row).toMatchObject({ current: true, free: true });
    expect(assigned(made, bike.units)).toEqual({ [bike.units[0]]: "ok" });
    expect((await units(line(bike.id)))[0]).toMatchObject({ free: false, kept_by: { what: "workshop" } });
    expect(reserved(bike.id, bike.units)).toEqual({ [bike.units[0]]: "unit_taken" });
  });

  it("booked before with 24 hours after it: a bike that is taken in those hours is not free for it, and is for the same dates on New order", async () => {
    const bike = await vehicle(shop, 2);
    const made = await order(shop, [{ product: bike.id, from: at(FROM), to: at(TO) }]);
    asBookedBefore(made.orderId, { after: DAY });
    const second = bike.units.find((id) => id !== made.unitIds[0][0])!;
    const next = await order(shop, [
      { product: bike.id, from: at(TO + 2 * HOUR), to: at(TO + 2 * DAY), unit: second },
    ]);
    const find = (rows: Choice[]) => rows.find((r) => r.unit_id === second)!;
    const row = find(await units({ rental_id: made.rentalIds[0] }));
    expect(row).toMatchObject({ free: false, kept_by: { what: "order", order_id: next.orderId } });
    expect(assigned(made, [second])).toEqual({ [second]: "unit_taken" });
    expect(find(await units(line(bike.id))).free).toBe(true);
    expect(reserved(bike.id, [second])).toEqual({ [second]: "ok" });
  });
});

describe("a line without a bike, and bikes owed to one", () => {
  it("the short order may take the free bike. New order lists it as free too, but Reserve answers that it is owed (known limit: that rule counts bikes, it names none)", async () => {
    run(`update platform.tenants set allow_overbooking = true where id = '${shop.id}';`);
    try {
      const bike = await vehicle(shop, 1);
      blocked(bike.units[0], FROM - DAY, TO + DAY);
      const short = await order(shop, [{ product: bike.id, from: at(FROM), to: at(TO) }]);
      expect(short.unitIds).toEqual([[]]);
      const [kept] = await units({ rental_id: short.rentalIds[0] });
      expect(kept).toMatchObject({ current: false, free: false, kept_by: { what: "workshop" } });
      run(`delete from platform.unit_blocks where unit_id = '${bike.units[0]}';`);
      expect((await units({ rental_id: short.rentalIds[0] }))[0]).toMatchObject({ current: false, free: true });
      expect(assigned(short, bike.units)).toEqual({ [bike.units[0]]: "ok" });
      expect((await units(line(bike.id)))[0].free).toBe(true);
      expect(reserved(bike.id, bike.units)).toEqual({ [bike.units[0]]: "unavailable" });
    } finally {
      run(`update platform.tenants set allow_overbooking = false where id = '${shop.id}';`);
    }
  });
});

describe("no list, with the word assign_order_units() says", () => {
  /** The list's refusal and the assign's, which must be one. */
  async function both(made: { orderId: string; rentalIds: string[] }, unit: string) {
    const read = await choices(staff(), { rental_id: made.rentalIds[0] });
    expect(read).toEqual({ ok: false, reason: assigned(made, [unit])[unit] });
    return read.reason;
  }

  it("a draft, a rental that is out, a canceled one: not_assignable", async () => {
    const bike = await vehicle(shop, 3);
    const rental = { product: bike.id, from: at(-HOUR), to: at(DAY) };
    const draft = await order(shop, [rental], { action: "draft" });
    expect(await both(draft, bike.units[0])).toBe("not_assignable");
    const out = await order(shop, [rental]);
    expect(await answered(pickUp(staff(), shop, out.orderId))).toMatchObject({ ok: true });
    expect(await both(out, bike.units[0])).toBe("not_assignable");
    const gone = await order(shop, [rental]);
    await staff().rpc("cancel_order", { p_tenant_id: shop.id, p_order_id: gone.orderId }).throwOnError();
    expect(await both(gone, bike.units[0])).toBe("not_assignable");
  });

  it("the order's own hold ran out, swept already or not: hold_expired, and nothing is written", async () => {
    const bike = await vehicle(shop, 1);
    const held = await order(shop, [{ product: bike.id, from: at(FROM), to: at(TO) }], { action: "hold" });
    expect((await units({ rental_id: held.rentalIds[0] }))[0]).toMatchObject({ current: true, free: true });
    runOut(held.orderId);
    expect(await both(held, bike.units[0])).toBe("hold_expired");
    expect(
      sqlValue(`select count(*) from platform.unit_blocks where reservation_id = '${held.reservationIds[0]}';`),
    ).toBe("1");
    run(`
      delete from platform.unit_blocks where reservation_id = '${held.reservationIds[0]}';
      update platform.reservations set state = 'expired' where id = '${held.reservationIds[0]}';`);
    expect(await both(held, bike.units[0])).toBe("hold_expired");
  });

  it("a held booking of the shop's own page: online_hold, for a new line on it too", async () => {
    const bike = await vehicle(shop, 1);
    const { data } = await service.rpc("create_order", {
      p_tenant_id: shop.id,
      p_order: {
        channel: "booking_page",
        mode: "instant",
        action: "hold",
        lines: [{ ...line(bike.id), quantity: 1 }],
      } as never,
    });
    const made = data as unknown as { ok: boolean; order_id: string; lines: { rental_id: string }[] };
    expect(made.ok).toBe(true);
    const held = { orderId: made.order_id, rentalIds: [made.lines[0].rental_id] };
    expect(await both(held, bike.units[0])).toBe("online_hold");
    expect(await choices(staff(), line(bike.id, FROM, TO, { order_id: made.order_id }))).toEqual({
      ok: false,
      reason: "online_hold",
    });
  });

  it("a new line on a canceled order: not_editable; an unknown order or rental: not_found", async () => {
    const bike = await vehicle(shop, 1);
    const gone = await order(shop, [{ product: bike.id, from: at(FROM), to: at(TO) }]);
    await staff().rpc("cancel_order", { p_tenant_id: shop.id, p_order_id: gone.orderId }).throwOnError();
    expect(await choices(staff(), line(bike.id, FROM, TO, { order_id: gone.orderId }))).toEqual({
      ok: false,
      reason: "not_editable",
    });
    const nobody = "00000000-0000-4000-8000-000000000000";
    expect(await choices(staff(), { rental_id: nobody })).toEqual({ ok: false, reason: "not_found" });
    expect(await choices(staff(), line(bike.id, FROM, TO, { order_id: nobody }))).toEqual({
      ok: false,
      reason: "not_found",
    });
  });
});

describe("who may ask", () => {
  it("owner, manager and staff get the list; a mechanic, a driver, another shop's owner and an outsider not_allowed, for a rental that exists or not; a visitor and the server are refused outright", async () => {
    const bike = await vehicle(shop, 1);
    const made = await order(shop, [{ product: bike.id, from: at(FROM), to: at(TO) }]);
    const requests = [
      { rental_id: made.rentalIds[0] },
      { rental_id: "00000000-0000-4000-8000-000000000000" },
      line(bike.id),
    ];
    for (const role of ["owner", "manager", "staff"] as const)
      for (const request of [requests[0], requests[2]])
        expect(await units(request, shop.members[role].db), role).toHaveLength(1);
    for (const [who, db] of [
      ["mechanic", shop.members.mechanic.db],
      ["driver", shop.members.driver.db],
      ["another shop's owner", other.members.owner.db],
      ["an outsider", outsider.db],
    ] as const)
      for (const request of requests)
        expect(await choices(db, request), who).toEqual({ ok: false, reason: "not_allowed" });
    for (const db of [anonClient(), service])
      for (const request of requests) expect((await raw(db, request)).error?.code).toBe("42501");
  });

  it("another shop's rental, order, model and place, asked for in one's own shop: as if they did not exist", async () => {
    const theirs = await vehicle(other, 1);
    const made = await order(other, [{ product: theirs.id, from: at(FROM), to: at(TO) }]);
    const mine = await vehicle(shop, 1);
    expect(await choices(staff(), { rental_id: made.rentalIds[0] })).toEqual({ ok: false, reason: "not_found" });
    expect(await choices(staff(), line(mine.id, FROM, TO, { order_id: made.orderId }))).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect((await raw(staff(), line(theirs.id))).error?.message).toBe("product_not_found");
    expect((await raw(staff(), { ...line(mine.id), location_id: other.locationId })).error?.message).toBe(
      "location_not_found",
    );
  });
});

describe("the request", () => {
  it("is one of the two, whole, with no other word in it: else invalid_request", async () => {
    const bike = await vehicle(shop, 1);
    const made = await order(shop, [{ product: bike.id, from: at(FROM), to: at(TO) }]);
    const good = line(bike.id);
    const without = (key: string) => Object.fromEntries(Object.entries(good).filter(([k]) => k !== key));
    for (const request of [
      null,
      [],
      {},
      { rental_id: null },
      { rental_id: "x" },
      { rental_id: made.rentalIds[0], order_id: made.orderId },
      { ...good, rental_id: made.rentalIds[0] },
      { ...good, online: true },
      { ...good, ends_at: good.starts_at },
      { ...good, starts_at: "2027-03-01" },
      ...["product_id", "location_id", "starts_at", "ends_at"].map(without),
    ]) {
      const { error } = await raw(staff(), request);
      expect(error, JSON.stringify(request)).toMatchObject({ code: "22023", message: "invalid_request" });
    }
  });
});

describe("speed", () => {
  it("60 bikes with 40 rentals each behind them and one ahead: under 150 ms in the database, on one connection, both requests", async () => {
    const bike = await vehicle(shop, 60);
    const made = await order(shop, [{ product: bike.id, from: at(FROM), to: at(TO) }]);
    const past = await order(shop, [
      { product: (await vehicle(shop, 1)).id, from: at(FROM), to: at(TO) },
    ]);
    // 40 returned rentals a bike, and one reserved over the time asked on
    // every second bike: copies of the order's own row, put on another
    // order, the triggers off.
    run(`
      begin;
      set local session_replication_role = replica;
      create temp table copies on commit drop as
        select gen_random_uuid() as id, u.id as unit_id, k,
          case when k = 0 then lower(r.block_period) else now() - interval '1 day' * (3 * k) end as starts_at
        from platform.units u
        cross join generate_series(0, 40) k
        cross join platform.reservations r
        where u.product_id = '${bike.id}' and r.id = '${made.reservationIds[0]}'
          and u.id <> '${made.unitIds[0][0]}' and (k > 0 or hashtext(u.id::text) % 2 = 0);
      insert into platform.reservations
      select (jsonb_populate_record(r, jsonb_build_object(
        'id', c.id, 'booking_id', '${past.orderId}', 'rental_id', '${past.rentalIds[0]}',
        'starts_at', c.starts_at, 'ends_at', c.starts_at + interval '2 days',
        'block_period', tstzrange(c.starts_at, c.starts_at + interval '2 days', '[)'),
        'state', case when c.k = 0 then 'reserved' else 'returned' end))).*
      from copies c cross join platform.reservations r where r.id = '${made.reservationIds[0]}';
      insert into platform.unit_blocks (tenant_id, unit_id, kind, period, reservation_id)
      select '${shop.id}', c.unit_id, 'allocation', tstzrange(c.starts_at, c.starts_at + interval '2 days', '[)'), c.id
      from copies c;
      commit;
      analyze platform.reservations; analyze platform.unit_blocks; analyze platform.units;`);
    const claims = JSON.stringify({ sub: shop.members.staff.id, role: "authenticated" });
    const times = (request: unknown) => {
      const call = `select jsonb_array_length(platform.unit_choices('${shop.id}', '${JSON.stringify(request)}'::jsonb) -> 'units');`;
      // Ten calls first: Postgres may settle on one general plan by then.
      const out = sqlValue(
        [
          "begin;",
          `select set_config('request.jwt.claims', '${claims}', true);`,
          "set local role authenticated;",
          ...Array.from({ length: 10 }, () => call),
          "\\timing on",
          ...Array.from({ length: 5 }, () => call),
          "\\timing off",
          "rollback;",
        ].join("\n"),
      );
      expect(out.split("\n").filter((row) => row === "60")).toHaveLength(15);
      return [...out.matchAll(/^Time: ([\d.]+) ms/gm)].map((m) => Number(m[1]));
    };
    const figures = {
      "a saved order": times({ rental_id: made.rentalIds[0] }),
      "New order": times(line(bike.id)),
    };
    console.log(`unit_choices(), 60 bikes, ms: ${JSON.stringify(figures)}`);
    const rows = await units(line(bike.id));
    expect(rows.filter((r) => !r.free).length).toBeGreaterThan(10);
    for (const [what, ms] of Object.entries(figures)) {
      expect(ms, what).toHaveLength(5);
      expect([...ms].sort((x, y) => x - y)[2], what).toBeLessThan(150);
    }
  });
});
