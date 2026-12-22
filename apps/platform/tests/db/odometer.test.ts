/**
 * Fleet care 1: the odometer readings log (migration
 * 20270101001100_platform_odometer_log; docs/phase-1b-plan.md §2.2).
 *
 *  - platform.odometer_readings is append-only and read by everyone in the
 *    shop but a driver; nobody writes it directly.
 *  - units.current_odometer_km has one writer,
 *    platform_private.write_odometer(). units_guard refuses any other
 *    change, for every role, the service role and the database's owner.
 *  - A lower reading is confirmed and audited (change request 50); a reading
 *    dated before the latest is logged and does not move the current value.
 *  - "When" is the clock once the unit's row is held, never when the call
 *    began; ties break by insertion order.
 *  - A new vehicle gets a `first` reading; gear gets none.
 *  - move_unit() goes through the writer, and only when the details'
 *    odometer differs from the row.
 *
 * Its own shop, its own vehicles. The one booking it makes is on fixed days
 * in 2036 (day 0 to 1).
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  holding,
  orderWithRental,
  seenWaitingForLock,
  serviceClient,
  sql,
  sqlAs,
  sqlBackground,
  sqlValue,
  stillHolding,
  type Db,
  type TestTenant,
} from "./helpers";
import { exactlyOne } from "@mango/db/rows";

vi.setConfig(GATE_TIMEOUTS);

let shop: TestTenant;
let other: TestTenant;
let modelId: string;
let secondModelId: string;
let otherUnit: string;
const service = serviceClient();
const tag = Math.random().toString(36).slice(2, 8);
let counter = 0;

/** Day `d` at 03:00 UTC, fixed and far ahead. */
const day = (d: number) => new Date(Date.UTC(2036, 0, 1, 3) + d * 86_400_000);

async function addModel(tenant: TestTenant, extra: object = {}) {
  const { data, error } = await exactlyOne(
    service
      .from("products")
      .insert({
        tenant_id: tenant.id,
        name: `Odometer ${tag} ${++counter}`,
        vehicle_type: "motorbike",
        ...extra,
      })
      .select("id"),
  );
  if (error) throw error;
  return data.id as string;
}

/** A fresh vehicle, added by the service role. */
async function addUnit(
  extra: Record<string, unknown> = {},
  tenant = shop,
  db: Db = service,
): Promise<string> {
  const { data, error } = await exactlyOne(
    db
      .from("units")
      .insert({
        tenant_id: tenant.id,
        product_id: tenant === shop ? modelId : (extra.product_id as string),
        location_id: tenant.locationId,
        plate: `OD-${tag}-${++counter}`,
        ...extra,
      })
      .select("id"),
  );
  if (error) throw error;
  return data.id as string;
}

type Answer = {
  ok: boolean;
  reason?: string;
  current?: number;
  moved?: boolean;
  correction?: boolean;
  reading_id?: string;
};

/** A typed reading, as `db`. */
async function record(
  db: Db,
  unit: string,
  km: number,
  extra: {
    at?: string;
    confirm?: boolean;
    note?: string;
    tenant?: string;
  } = {},
) {
  const { data, error } = await db.rpc("record_odometer", {
    p_tenant_id: extra.tenant ?? shop.id,
    p_unit_id: unit,
    p_km: km,
    ...(extra.at ? { p_at: extra.at } : {}),
    ...(extra.confirm === undefined ? {} : { p_confirm_lower: extra.confirm }),
    ...(extra.note ? { p_note: extra.note } : {}),
  });
  return { answer: data as Answer | null, error };
}

/** The same, expecting it saved. */
async function saved(db: Db, unit: string, km: number, extra = {}) {
  const { answer, error } = await record(db, unit, km, extra);
  expect(error).toBeNull();
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
  return answer!;
}

type Reading = {
  id: string;
  seq: number;
  km: number;
  source: string;
  at: string;
  is_correction: boolean;
  superseded_by: string | null;
  job_id: string | null;
  rental_id: string | null;
  recorded_by: string | null;
  note: string | null;
};

/** A unit's readings in the order they were written. */
async function readings(unit: string): Promise<Reading[]> {
  const { data, error } = await service
    .from("odometer_readings")
    .select(
      "id, seq, km, source, at, is_correction, superseded_by, job_id, rental_id, recorded_by, note",
    )
    .eq("unit_id", unit)
    .order("seq");
  if (error) throw error;
  return data as Reading[];
}

/** km, source and whether live, in writing order: what most cases compare. */
const log = async (unit: string) =>
  (await readings(unit)).map(
    (r) =>
      `${r.km} ${r.source}${r.is_correction ? " correction" : ""}${r.superseded_by ? " superseded" : ""}`,
  );

async function unitRow(unit: string) {
  const { data, error } = await exactlyOne(
    service
      .from("units")
      .select(
        "current_odometer_km, updated_at, colour, product_id, status, notes",
      )
      .eq("id", unit),
  );
  if (error) throw error;
  return data;
}
const current = async (unit: string) =>
  (await unitRow(unit)).current_odometer_km;

/** The unit's own audit rows, oldest first. */
async function unitAudit(unit: string) {
  const { data, error } = await shop.members.owner.db
    .from("audit_events")
    .select("action, actor, before, after")
    .eq("entity", "units")
    .eq("entity_id", unit)
    .order("id");
  if (error) throw error;
  return data;
}

/** The database's clock, now. */
const dbNow = (plus = "0 seconds") =>
  sqlValue(`select (clock_timestamp() + interval '${plus}')::text;`);

const actingAs = (userId: string) =>
  `select set_config('request.jwt.claims', '${JSON.stringify({ sub: userId, role: "authenticated" })}', true); set local role authenticated;`;

/** What the statements printed, without psql's own lines. */
const lastAnswer = (out: string) =>
  out
    .split("\n")
    .filter(
      (line) =>
        line !== "" &&
        !/^(BEGIN|COMMIT|ROLLBACK|SET|UPDATE \d+|DELETE \d+|INSERT \d+ \d+)$/.test(
          line,
        ),
    )
    .pop() ?? "";

const moveArgs = (
  unit: string,
  details: Record<string, unknown> | null,
  product = modelId,
) => ({
  p_tenant_id: shop.id,
  p_unit_id: unit,
  p_product_id: product,
  p_location_id: shop.locationId,
  ...(details ? { p_details: details as never } : {}),
});

beforeAll(async () => {
  [shop, other] = await Promise.all([
    createTenant("odo-a", {
      country: "US",
      currency: "USD",
      locale: "en-US",
      timezone: "America/New_York",
    }),
    createTenant("odo-b"),
  ]);
  [modelId, secondModelId] = await Promise.all([
    addModel(shop),
    addModel(shop),
  ]);
  otherUnit = await addUnit({ product_id: await addModel(other) }, other);
}, 180_000);

afterAll(async () => {
  await Promise.all([deleteTenant(shop), deleteTenant(other)]);
}, 120_000);

describe("the table", () => {
  it("members read it, nobody signed in writes it, and the service role only reads", () => {
    const { out, failed } = sql(`
      select r || ' ' || coalesce(string_agg(p, ',' order by p)
        filter (where has_table_privilege(r, 'platform.odometer_readings', p)), 'none')
      from unnest(array['anon', 'authenticated', 'service_role']) r,
           unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
      group by r order by r;
      select c.relrowsecurity::text from pg_class c
      where c.oid = 'platform.odometer_readings'::regclass;
      select polname || ' ' || polcmd::text || ' ' || polroles::regrole[]::text
      from pg_policy where polrelid = 'platform.odometer_readings'::regclass order by 1;
    `);
    expect(failed).toBe("");
    expect(out.split("\n")).toEqual([
      "anon none",
      "authenticated select",
      "service_role select",
      "true",
      "Shop staff read odometer readings r {authenticated}",
    ]);
  });

  it("owner, manager, staff and mechanic read their shop's readings; a driver reads none", async () => {
    const unit = await addUnit();
    for (const role of ["owner", "manager", "staff", "mechanic"] as const) {
      const { data, error } = await shop.members[role].db
        .from("odometer_readings")
        .select("km")
        .eq("unit_id", unit);
      expect(error, role).toBeNull();
      expect(data, role).toEqual([{ km: 0 }]);
    }
    const driver = await shop.members.driver.db
      .from("odometer_readings")
      .select("km")
      .eq("unit_id", unit);
    expect(driver.data ?? []).toEqual([]);
    const stranger = await other.members.owner.db
      .from("odometer_readings")
      .select("km")
      .eq("unit_id", unit);
    expect(stranger.data ?? []).toEqual([]);
  });

  it("no direct insert, update or delete, for an owner or the service role", async () => {
    const unit = await addUnit();
    const [first] = await readings(unit);
    for (const [who, db] of [
      ["owner", shop.members.owner.db],
      ["service role", service],
    ] as const) {
      const insert = await db.from("odometer_readings").insert({
        tenant_id: shop.id,
        unit_id: unit,
        km: 5,
        source: "manual",
        at: new Date().toISOString(),
      });
      expect(insert.error?.code, `${who} insert`).toBe("42501");
      const update = await db
        .from("odometer_readings")
        .update({ km: 9 })
        .eq("id", first!.id)
        .select("id");
      expect(update.error?.code, `${who} update`).toBe("42501");
      const remove = await db
        .from("odometer_readings")
        .delete()
        .eq("id", first!.id)
        .select("id");
      expect(remove.error?.code, `${who} delete`).toBe("42501");
    }
    expect(await log(unit)).toEqual(["0 first"]);
  });

  it("append-only, for the database's owner too: km can't change, and superseded_by is set once", async () => {
    const unit = await addUnit();
    await saved(service, unit, 300);
    await saved(service, unit, 200, { confirm: true });
    const [first, high, correction] = await readings(unit);
    expect(high!.superseded_by).toBe(correction!.id);

    const km = sql(
      `update platform.odometer_readings set km = 1 where id = '${first!.id}';`,
    );
    expect(km.failed).toMatch(/odometer_readings_append_only/);
    const note = sql(
      `update platform.odometer_readings set note = 'x' where id = '${first!.id}';`,
    );
    expect(note.failed).toMatch(/odometer_readings_append_only/);
    // Set once already: not to another reading, and not back to empty.
    const twice = sql(
      `update platform.odometer_readings set superseded_by = '${first!.id}' where id = '${high!.id}';`,
    );
    expect(twice.failed).toMatch(/odometer_readings_append_only/);
    const back = sql(
      `update platform.odometer_readings set superseded_by = null where id = '${high!.id}';`,
    );
    expect(back.failed).toMatch(/odometer_readings_append_only/);
    expect(await log(unit)).toEqual([
      "0 first",
      "300 manual superseded",
      "200 manual correction",
    ]);
  });

  it("a reading names only a job there is: one that does not exist is refused by the key (fleet care 4)", async () => {
    const unit = await addUnit();
    const { failed } = sql(`
      begin;
      select set_config('request.jwt.claims', '{"role":"service_role"}', true);
      select platform_private.write_odometer(
        '${shop.id}', '${unit}', 10, 'service', null,
        '00000000-0000-4000-8000-000000000001', null, false, null);
      commit;
    `);
    expect(failed).toMatch(/odometer_readings_job_fkey/);
    expect(failed).not.toMatch(/odometer_readings_job_later/);
    expect(await log(unit)).toEqual(["0 first"]);
  });
});

describe("the first reading", () => {
  it("a new vehicle gets one, at its value, with who added it", async () => {
    const zero = await addUnit({}, shop, shop.members.manager.db);
    const typed = await addUnit(
      { current_odometer_km: 1200.5 },
      shop,
      shop.members.owner.db,
    );
    const [a] = await readings(zero);
    expect(await readings(zero)).toHaveLength(1);
    expect(a).toMatchObject({
      km: 0,
      source: "first",
      is_correction: false,
      superseded_by: null,
      recorded_by: shop.members.manager.id,
    });
    const [b] = await readings(typed);
    expect(b).toMatchObject({
      km: 1200.5,
      source: "first",
      recorded_by: shop.members.owner.id,
    });
    // Added by the server: nobody.
    const byServer = await addUnit({ current_odometer_km: 7 });
    expect((await readings(byServer))[0]).toMatchObject({
      km: 7,
      source: "first",
      recorded_by: null,
    });
  });

  it("import_fleet of three vehicles gives three first readings, each at its own value", async () => {
    const plates = [1, 2, 3].map((n) => `ODI-${tag}-${n}`);
    const { data, error } = await shop.members.manager.db.rpc("import_fleet", {
      p_tenant_id: shop.id,
      p_models: [],
      p_units: plates.map((plate, i) => ({
        product_id: modelId,
        location_id: shop.locationId,
        plate,
        ...(i === 0 ? {} : { current_odometer_km: i * 1000.5 }),
      })),
    });
    expect(error).toBeNull();
    expect(data).toEqual({ products: 0, units: 3 });
    const { data: units } = await service
      .from("units")
      .select("id, plate, current_odometer_km")
      .in("plate", plates)
      .order("plate");
    expect(units!.map((u) => u.current_odometer_km)).toEqual([0, 1000.5, 2001]);
    for (const unit of units!) {
      const rows = await readings(unit.id);
      expect(rows, unit.plate!).toHaveLength(1);
      expect(rows[0], unit.plate!).toMatchObject({
        km: unit.current_odometer_km,
        source: "first",
        recorded_by: shop.members.manager.id,
      });
    }
  });

  it("gear gets none, and a reading for gear is refused", async () => {
    const { data: helmet, error } = await shop.members.owner.db.rpc(
      "create_general_product",
      {
        p_tenant_id: shop.id,
        p_type: "gear",
        p_name: `Helmet ${tag}`,
        p_track_units: false,
        p_quantities: [{ location_id: shop.locationId, quantity: 2 }],
      },
    );
    expect(error).toBeNull();
    const { data: units } = await service
      .from("units")
      .select("id")
      .eq("product_id", helmet as string);
    expect(units).toHaveLength(2);
    const { data: rows } = await service
      .from("odometer_readings")
      .select("id")
      .in(
        "unit_id",
        units!.map((u) => u.id),
      );
    expect(rows).toEqual([]);
    const refused = await record(shop.members.owner.db, units![0]!.id, 5);
    expect(refused.error?.message).toBe("not_a_vehicle");
    expect(refused.error?.code).toBe("22023");
  });

  it("deleting a vehicle takes its readings with it", async () => {
    const unit = await addUnit();
    await saved(shop.members.staff.db, unit, 40);
    await saved(shop.members.staff.db, unit, 30, { confirm: true });
    expect(await readings(unit)).toHaveLength(3);
    const { data, error } = await shop.members.owner.db
      .from("units")
      .delete()
      .eq("id", unit)
      .select("id");
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    expect(await readings(unit)).toEqual([]);
  });
});

describe("the column has one writer", () => {
  it("a direct update is refused for every role, the service role and the database's owner", async () => {
    const unit = await addUnit({ current_odometer_km: 100 });
    for (const role of ["owner", "manager", "staff", "mechanic"] as const) {
      const { data, error } = await shop.members[role].db
        .from("units")
        .update({ current_odometer_km: 150 })
        .eq("id", unit)
        .select("id");
      expect(error?.message, role).toBe("use_record_odometer");
      expect(data ?? [], role).toEqual([]);
    }
    // A driver changes no unit at all (the policy).
    const driver = await shop.members.driver.db
      .from("units")
      .update({ current_odometer_km: 150 })
      .eq("id", unit)
      .select("id");
    expect(driver.data ?? []).toEqual([]);
    const server = await service
      .from("units")
      .update({ current_odometer_km: 150 })
      .eq("id", unit)
      .select("id");
    expect(server.error?.message).toBe("use_record_odometer");
    const owner = sql(
      `update platform.units set current_odometer_km = 150 where id = '${unit}';`,
    );
    expect(owner.failed).toMatch(/use_record_odometer/);
    // Lower, and beside another column: the same.
    const lower = await service
      .from("units")
      .update({ current_odometer_km: 50, status: "maintenance" })
      .eq("id", unit)
      .select("id");
    expect(lower.error?.message).toBe("use_record_odometer");

    expect(await unitRow(unit)).toMatchObject({
      current_odometer_km: 100,
      status: "active",
    });
    expect(await log(unit)).toEqual(["100 first"]);
  });

  it("a direct update straight after record_odometer(), in the same transaction, is still refused", async () => {
    const unit = await addUnit();
    const { failed } = sqlAs(
      shop.members.staff.id,
      `select platform.record_odometer('${shop.id}', '${unit}', 500);
       update platform.units set current_odometer_km = 600 where id = '${unit}';`,
    );
    expect(failed).toMatch(/use_record_odometer/);
    // The whole transaction went: the reading too.
    expect(await current(unit)).toBe(0);
    expect(await log(unit)).toEqual(["0 first"]);
  });

  it("the same value written again directly is no change and is let through", async () => {
    const unit = await addUnit({ current_odometer_km: 100 });
    const { data, error } = await shop.members.owner.db
      .from("units")
      .update({ current_odometer_km: 100, colour: "Red" })
      .eq("id", unit)
      .select("colour");
    expect(error).toBeNull();
    expect(data).toEqual([{ colour: "Red" }]);
    expect(await log(unit)).toEqual(["100 first"]);
  });
});

describe("record_odometer()", () => {
  it("a higher reading is saved: one reading, the current value, one audit row with who", async () => {
    const unit = await addUnit();
    const answer = await saved(shop.members.mechanic.db, unit, 12000, {
      note: "at the door",
    });
    expect(answer).toMatchObject({
      ok: true,
      current: 12000,
      moved: true,
      correction: false,
    });
    const rows = await readings(unit);
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({
      id: answer.reading_id,
      km: 12000,
      source: "manual",
      is_correction: false,
      superseded_by: null,
      job_id: null,
      rental_id: null,
      recorded_by: shop.members.mechanic.id,
      note: "at the door",
    });
    expect(await current(unit)).toBe(12000);
    expect((await unitAudit(unit)).slice(1)).toEqual([
      {
        action: "update",
        actor: shop.members.mechanic.id,
        before: { current_odometer_km: 0 },
        after: { current_odometer_km: 12000 },
      },
    ]);
  });

  it("12,000 then 11,500 without confirmation: lower_reading, and nothing is written", async () => {
    const unit = await addUnit();
    await saved(shop.members.staff.db, unit, 12000);
    const before = await unitRow(unit);
    const audit = await unitAudit(unit);
    for (const extra of [{}, { confirm: false }]) {
      const { answer, error } = await record(
        shop.members.staff.db,
        unit,
        11500,
        extra,
      );
      expect(error).toBeNull();
      expect(answer).toEqual({
        ok: false,
        reason: "lower_reading",
        current: 12000,
      });
    }
    expect(await unitRow(unit)).toEqual(before);
    expect(await log(unit)).toEqual(["0 first", "12000 manual"]);
    expect(await unitAudit(unit)).toEqual(audit);
  });

  it("12,000 then 11,500 with confirmation: saved, a correction, the 12,000 superseded, exactly one audit row", async () => {
    const unit = await addUnit();
    await saved(shop.members.owner.db, unit, 12000);
    const audit = await unitAudit(unit);
    const answer = await saved(shop.members.staff.db, unit, 11500, {
      confirm: true,
    });
    expect(answer).toMatchObject({
      current: 11500,
      moved: true,
      correction: true,
    });
    const rows = await readings(unit);
    expect(await log(unit)).toEqual([
      "0 first",
      "12000 manual superseded",
      "11500 manual correction",
    ]);
    expect(rows[1]!.superseded_by).toBe(rows[2]!.id);
    expect(rows[2]!.recorded_by).toBe(shop.members.staff.id);
    expect(await current(unit)).toBe(11500);
    expect((await unitAudit(unit)).slice(audit.length)).toEqual([
      {
        action: "update",
        actor: shop.members.staff.id,
        before: { current_odometer_km: 12000 },
        after: { current_odometer_km: 11500 },
      },
    ]);
  });

  it("12,600 today then 12,500 dated yesterday: logged, and the current value stays 12,600", async () => {
    const unit = await addUnit();
    await saved(shop.members.staff.db, unit, 12600);
    const before = await unitRow(unit);
    const audit = await unitAudit(unit);
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    const answer = await saved(shop.members.mechanic.db, unit, 12500, {
      at: yesterday,
    });
    expect(answer).toMatchObject({
      current: 12600,
      moved: false,
      correction: false,
    });
    const rows = await readings(unit);
    expect(await log(unit)).toEqual([
      "0 first",
      "12600 manual",
      "12500 manual",
    ]);
    expect(new Date(rows[2]!.at).toISOString()).toBe(yesterday);
    expect(await unitRow(unit)).toEqual(before);
    expect(await unitAudit(unit)).toEqual(audit);
  });

  it("a past-dated reading that disagrees with the log (higher than today's) is logged as typed, with no question", async () => {
    const unit = await addUnit();
    await saved(shop.members.staff.db, unit, 12600);
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    const answer = await saved(shop.members.staff.db, unit, 13000, {
      at: yesterday,
    });
    expect(answer).toMatchObject({ current: 12600, moved: false });
    expect(await current(unit)).toBe(12600);
    expect(await log(unit)).toEqual([
      "0 first",
      "12600 manual",
      "13000 manual",
    ]);
  });

  it("a confirmed lower reading dated before the latest is only logged: no correction, nothing superseded", async () => {
    const unit = await addUnit();
    await saved(shop.members.staff.db, unit, 12600);
    const before = await unitRow(unit);
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    const answer = await saved(shop.members.staff.db, unit, 12000, {
      at: yesterday,
      confirm: true,
    });
    expect(answer).toMatchObject({
      current: 12600,
      moved: false,
      correction: false,
    });
    expect(await log(unit)).toEqual([
      "0 first",
      "12600 manual",
      "12000 manual",
    ]);
    expect(await unitRow(unit)).toEqual(before);
  });

  it("a correction supersedes every live reading above it, a past-dated one included", async () => {
    const unit = await addUnit();
    await saved(shop.members.staff.db, unit, 12600);
    const yesterday = new Date(Date.now() - 86_400_000).toISOString();
    await saved(shop.members.staff.db, unit, 13000, { at: yesterday });
    await saved(shop.members.staff.db, unit, 12200, { at: yesterday });
    await saved(shop.members.owner.db, unit, 12300, { confirm: true });
    expect(await log(unit)).toEqual([
      "0 first",
      "12600 manual superseded",
      "13000 manual superseded",
      "12200 manual",
      "12300 manual correction",
    ]);
    const rows = await readings(unit);
    expect(rows[1]!.superseded_by).toBe(rows[4]!.id);
    expect(rows[2]!.superseded_by).toBe(rows[4]!.id);
    expect(await current(unit)).toBe(12300);
  });

  it("the same value again: a reading is logged and the vehicle is not touched", async () => {
    const unit = await addUnit();
    await saved(shop.members.staff.db, unit, 800);
    const before = await unitRow(unit);
    const audit = await unitAudit(unit);
    const answer = await saved(shop.members.mechanic.db, unit, 800);
    expect(answer).toMatchObject({
      current: 800,
      moved: false,
      correction: false,
    });
    expect(await log(unit)).toEqual(["0 first", "800 manual", "800 manual"]);
    expect(await unitRow(unit)).toEqual(before);
    expect(await unitAudit(unit)).toEqual(audit);
  });

  it("two readings with the same time: the one written later is the latest", async () => {
    const unit = await addUnit();
    const when = dbNow();
    await saved(shop.members.staff.db, unit, 100, { at: when });
    // Higher at the same instant: it is the newer one, so it moves the value.
    expect(
      await saved(shop.members.staff.db, unit, 200, { at: when }),
    ).toMatchObject({ current: 200, moved: true });
    // Lower at the same instant: not "before the latest", so it is a lower
    // reading and asks.
    const lower = await record(shop.members.staff.db, unit, 150, { at: when });
    expect(lower.answer).toEqual({
      ok: false,
      reason: "lower_reading",
      current: 200,
    });
    expect(
      await saved(shop.members.staff.db, unit, 150, {
        at: when,
        confirm: true,
      }),
    ).toMatchObject({ current: 150, correction: true });
    const rows = await readings(unit);
    expect(new Set(rows.slice(1).map((r) => r.at)).size).toBe(1);
    expect(rows.map((r) => r.seq)).toEqual(
      [...rows.map((r) => r.seq)].sort((x, y) => x - y),
    );
    expect(await log(unit)).toEqual([
      "0 first",
      "100 manual",
      "200 manual superseded",
      "150 manual correction",
    ]);
  });

  it("a reading dated one second ahead is refused", async () => {
    const unit = await addUnit();
    const { answer, error } = await record(shop.members.staff.db, unit, 50, {
      at: dbNow("1 second"),
    });
    expect(answer).toBeNull();
    expect(error?.message).toBe("reading_in_future");
    expect(error?.code).toBe("22023");
    expect(await log(unit)).toEqual(["0 first"]);
    expect(await current(unit)).toBe(0);
  });

  it("owner, manager, staff, mechanic and the server record; a driver, a stranger and a signed-out visitor do not", async () => {
    const unit = await addUnit();
    let km = 0;
    for (const role of ["owner", "manager", "staff", "mechanic"] as const)
      await saved(shop.members[role].db, unit, (km += 10));
    await saved(service, unit, (km += 10));
    for (const [who, db] of [
      ["driver", shop.members.driver.db],
      ["stranger", other.members.owner.db],
    ] as const) {
      const { answer, error } = await record(db, unit, 999);
      expect(error, who).toBeNull();
      expect(answer, who).toEqual({ ok: false, reason: "not_allowed" });
    }
    expect(await current(unit)).toBe(50);
    expect(await readings(unit)).toHaveLength(6);
    expect((await readings(unit)).at(-1)!.recorded_by).toBeNull();
    const { out, failed } = sql(`
      select has_function_privilege(r, 'platform.record_odometer(uuid,uuid,numeric,timestamptz,boolean,text)', 'execute')::text
        || ' ' || has_function_privilege(r, 'platform_private.write_odometer(uuid,uuid,numeric,text,timestamptz,uuid,uuid,boolean,text)', 'execute')::text
      from unnest(array['anon', 'authenticated', 'service_role']) r order by r;
    `);
    expect(failed).toBe("");
    expect(out.split("\n")).toEqual([
      "false false",
      "true false",
      "true false",
    ]);
  });

  it("another shop's vehicle: not found by its own shop's id, not allowed by the other's", async () => {
    const mine = await record(shop.members.owner.db, otherUnit, 77);
    expect(mine.error?.message).toBe("unit_not_found");
    const theirs = await record(shop.members.owner.db, otherUnit, 77, {
      tenant: other.id,
    });
    expect(theirs.answer).toEqual({ ok: false, reason: "not_allowed" });
    // The server too: a unit belongs to the shop named.
    const server = await record(service, otherUnit, 77);
    expect(server.error?.message).toBe("unit_not_found");
    expect(await log(otherUnit)).toEqual(["0 first"]);
    expect(await current(otherUnit)).toBe(0);
  });

  it("a value that is no reading is refused: negative, more than one decimal, too large, a note too long", async () => {
    const unit = await addUnit();
    for (const km of [-1, 10.25, 100_000_000]) {
      const { error } = await record(shop.members.owner.db, unit, km);
      expect(error?.message, String(km)).toBe("invalid_request");
      expect(error?.code, String(km)).toBe("22023");
    }
    const long = await record(shop.members.owner.db, unit, 5, {
      note: "x".repeat(501),
    });
    expect(long.error?.message).toBe("invalid_request");
    expect(await log(unit)).toEqual(["0 first"]);
  });

  it("a sold, a retired and a lost vehicle still take a reading", async () => {
    for (const status of ["sold", "retired", "lost"]) {
      const unit = await addUnit();
      const changed = await shop.members.owner.db
        .from("units")
        .update({ status })
        .eq("id", unit)
        .select("id");
      expect(changed.error, status).toBeNull();
      await saved(shop.members.staff.db, unit, 321);
      expect(await current(unit), status).toBe(321);
    }
  });
});

describe("move_unit() and the Details form's odometer", () => {
  it("a higher odometer in the details lands in the log, with the rest of the form", async () => {
    const unit = await addUnit();
    const { data, error } = await shop.members.manager.db.rpc(
      "move_unit",
      moveArgs(unit, { colour: "Green", current_odometer_km: 1234.5 }),
    );
    expect(error).toBeNull();
    expect(data).toMatchObject({ ok: true, bookings: 0 });
    const row = await unitRow(unit);
    expect(row).toMatchObject({ colour: "Green", current_odometer_km: 1234.5 });
    // The answer's updated_at is the row's: the next save is not stale.
    expect(
      new Date((data as { updated_at: string }).updated_at).toISOString(),
    ).toBe(new Date(row.updated_at).toISOString());
    const rows = await readings(unit);
    expect(await log(unit)).toEqual(["0 first", "1234.5 manual"]);
    expect(rows[1]!.recorded_by).toBe(shop.members.manager.id);
    expect((await unitAudit(unit)).slice(1)).toEqual([
      {
        action: "update",
        actor: shop.members.manager.id,
        before: { colour: null },
        after: { colour: "Green" },
      },
      {
        action: "update",
        actor: shop.members.manager.id,
        before: { current_odometer_km: 0 },
        after: { current_odometer_km: 1234.5 },
      },
    ]);
  });

  it("the same odometer sent again (the app before this change always resends it): no reading, no refusal", async () => {
    const unit = await addUnit({ current_odometer_km: 500 });
    const audit = await unitAudit(unit);
    const { data, error } = await shop.members.owner.db.rpc(
      "move_unit",
      moveArgs(unit, { colour: "Blue", current_odometer_km: 500 }),
    );
    expect(error).toBeNull();
    expect(data).toMatchObject({ ok: true });
    expect(await unitRow(unit)).toMatchObject({
      colour: "Blue",
      current_odometer_km: 500,
    });
    expect(await log(unit)).toEqual(["500 first"]);
    expect((await unitAudit(unit)).slice(audit.length)).toEqual([
      {
        action: "update",
        actor: shop.members.owner.id,
        before: { colour: null },
        after: { colour: "Blue" },
      },
    ]);
    // With no odometer in the details at all: the same.
    const without = await shop.members.owner.db.rpc(
      "move_unit",
      moveArgs(unit, { colour: "Black" }),
    );
    expect(without.data).toMatchObject({ ok: true });
    expect(await log(unit)).toEqual(["500 first"]);
    expect(await current(unit)).toBe(500);
  });

  it("a lower odometer without confirm_lower_odometer: lower_reading, and nothing of the form is saved, the move included", async () => {
    const unit = await addUnit({ current_odometer_km: 900 });
    const before = await unitRow(unit);
    const { data, error } = await shop.members.owner.db.rpc(
      "move_unit",
      moveArgs(
        unit,
        { colour: "Pink", current_odometer_km: 850 },
        secondModelId,
      ),
    );
    expect(error).toBeNull();
    expect(data).toEqual({ ok: false, reason: "lower_reading", current: 900 });
    expect(await unitRow(unit)).toEqual(before);
    expect(await log(unit)).toEqual(["900 first"]);
    // And the same answer for confirm_lower_odometer: false.
    const no = await shop.members.owner.db.rpc(
      "move_unit",
      moveArgs(unit, {
        current_odometer_km: 850,
        confirm_lower_odometer: false,
      }),
    );
    expect(no.data).toEqual({
      ok: false,
      reason: "lower_reading",
      current: 900,
    });
  });

  it("a lower odometer with confirm_lower_odometer: a correction, with the move and the rest of the form", async () => {
    const unit = await addUnit({ current_odometer_km: 900 });
    const { data, error } = await shop.members.owner.db.rpc(
      "move_unit",
      moveArgs(
        unit,
        {
          colour: "Pink",
          current_odometer_km: 850,
          confirm_lower_odometer: true,
        },
        secondModelId,
      ),
    );
    expect(error).toBeNull();
    expect(data).toMatchObject({ ok: true });
    expect(await unitRow(unit)).toMatchObject({
      colour: "Pink",
      current_odometer_km: 850,
      product_id: secondModelId,
    });
    expect(await log(unit)).toEqual([
      "900 first superseded",
      "850 manual correction",
    ]);
  });

  it("only the form's own fields, and the confirmation, are details", async () => {
    const unit = await addUnit();
    const { error } = await shop.members.owner.db.rpc(
      "move_unit",
      moveArgs(unit, { confirm_lower: true }),
    );
    expect(error?.message).toBe("invalid_request");
    const fine = await shop.members.owner.db.rpc(
      "move_unit",
      moveArgs(unit, { confirm_lower_odometer: true, colour: "Grey" }),
    );
    expect(fine.error).toBeNull();
    expect(fine.data).toMatchObject({ ok: true });
    expect(await log(unit)).toEqual(["0 first"]);
  });

  it("the confirmation is a JSON boolean and the odometer a JSON number: anything else is invalid_request, with nothing written", async () => {
    const unit = await addUnit({ current_odometer_km: 900 });
    const before = sqlValue(
      `select md5(u::text) from platform.units u where u.id = '${unit}';`,
    );
    const refused: Record<string, unknown>[] = [
      // Postgres reads the text 'yes' and '1' as true: neither is a yes here.
      { current_odometer_km: 850, confirm_lower_odometer: "yes" },
      { current_odometer_km: 850, confirm_lower_odometer: 1 },
      { current_odometer_km: 850, confirm_lower_odometer: [] },
      { current_odometer_km: 850, confirm_lower_odometer: "true" },
      { current_odometer_km: 850, confirm_lower_odometer: null },
      // With no odometer beside it, and with a higher one: still refused.
      { colour: "Pink", confirm_lower_odometer: "yes" },
      { current_odometer_km: 950, confirm_lower_odometer: 1 },
      // The odometer as text, lower and higher, and as nothing.
      { current_odometer_km: "850", confirm_lower_odometer: true },
      { current_odometer_km: "950" },
      { current_odometer_km: null },
      { current_odometer_km: [950] },
    ];
    for (const details of refused) {
      const what = JSON.stringify(details);
      const { data, error } = await shop.members.owner.db.rpc(
        "move_unit",
        moveArgs(unit, details),
      );
      expect(data, what).toBeNull();
      expect(error?.message, what).toBe("invalid_request");
      expect(error?.code, what).toBe("22023");
      expect(
        sqlValue(
          `select md5(u::text) from platform.units u where u.id = '${unit}';`,
        ),
        what,
      ).toBe(before);
      expect(await log(unit), what).toEqual(["900 first"]);
    }
    // A real true is still a yes.
    const { data, error } = await shop.members.owner.db.rpc(
      "move_unit",
      moveArgs(unit, { current_odometer_km: 850, confirm_lower_odometer: true }),
    );
    expect(error).toBeNull();
    expect(data).toMatchObject({ ok: true });
    expect(await log(unit)).toEqual([
      "900 first superseded",
      "850 manual correction",
    ]);
  });

  it("a wrongly typed confirmation is refused before any lock: at once, while another session holds the product's stock lock and the unit's lock", async () => {
    const unit = await addUnit({ current_odometer_km: 900 });
    const gate = await closedGate();
    const marker = `odo-typed-${tag}`;
    const holder = sqlBackground(
      [
        "begin;",
        // Both of move_unit()'s advisory locks, in the lock order: the
        // product-and-location lock, then the unit's (issue 343, point 2).
        `select platform_private.lock_product_stock('${modelId}', array['${shop.locationId}']::uuid[]);`,
        `select platform_private.lock_units(array['${unit}']::uuid[]);`,
        gate.wait(marker),
        "commit;",
      ].join("\n"),
    );
    await holding(marker, holder);
    // A call that reached its locks would wait here for six seconds and
    // answer 55P03.
    const { data, error } = await shop.members.owner.db.rpc(
      "move_unit",
      moveArgs(unit, {
        current_odometer_km: 850,
        confirm_lower_odometer: "yes",
      }),
    );
    expect(data).toBeNull();
    expect(error?.code).toBe("22023");
    expect(error?.message).toBe("invalid_request");
    await stillHolding(marker);
    await gate.open();
    expect((await holder).failed).toBe("");
    expect(await log(unit)).toEqual(["900 first"]);
  });

  it("details of only the confirmation, at the same product and place: the no-op answer, and nothing is written", async () => {
    const unit = await addUnit({ current_odometer_km: 900 });
    const row = await unitRow(unit);
    const md5 = () =>
      sqlValue(
        `select md5(u::text) from platform.units u where u.id = '${unit}';`,
      );
    // This vehicle's readings, not every shop's (issue 343, point 3).
    const count = () =>
      sqlValue(
        `select count(*) from platform.odometer_readings where unit_id = '${unit}';`,
      );
    const before = { unit: md5(), readings: count() };
    const audit = await unitAudit(unit);
    const { data, error } = await shop.members.owner.db.rpc(
      "move_unit",
      moveArgs(unit, { confirm_lower_odometer: true }),
    );
    expect(error).toBeNull();
    expect(data).toEqual({
      ok: true,
      unit_id: unit,
      bookings: 0,
      reservation_ids: [],
      updated_at: expect.any(String),
    });
    expect(Date.parse((data as { updated_at: string }).updated_at)).toBe(
      Date.parse(row.updated_at),
    );
    expect({ unit: md5(), readings: count() }).toEqual(before);
    expect(await unitAudit(unit)).toHaveLength(audit.length);
    expect(await log(unit)).toEqual(["900 first"]);
  });

  it("a sold vehicle on a retired product: a colour-only save succeeds; a move to another retired product is still refused", async () => {
    const product = await addModel(shop);
    const elsewhere = await addModel(shop);
    const unit = await addUnit({ product_id: product });
    const sold = await shop.members.owner.db
      .from("units")
      .update({ status: "sold" })
      .eq("id", unit)
      .select("id");
    expect(sold.error).toBeNull();
    for (const id of [product, elsewhere]) {
      const retired = await service
        .from("products")
        .update({ retired_at: new Date().toISOString() })
        .eq("id", id)
        .select("id");
      expect(retired.error).toBeNull();
      expect(retired.data).toHaveLength(1);
    }
    const same = await shop.members.owner.db.rpc(
      "move_unit",
      moveArgs(unit, { colour: "Silver" }, product),
    );
    expect(same.error).toBeNull();
    expect(same.data).toMatchObject({ ok: true });
    expect(await unitRow(unit)).toMatchObject({
      colour: "Silver",
      product_id: product,
      status: "sold",
    });
    const away = await shop.members.owner.db.rpc(
      "move_unit",
      moveArgs(unit, { colour: "Gold" }, elsewhere),
    );
    expect(away.error?.message).toBe("product_not_found");
    expect(await unitRow(unit)).toMatchObject({
      colour: "Silver",
      product_id: product,
    });
  });
});

describe("locks and the clock", () => {
  it("an odometer write takes no product row: it is saved while the product's row is held", async () => {
    const unit = await addUnit();
    const gate = await closedGate();
    const marker = `odo-product-${tag}`;
    const holder = sqlBackground(
      [
        "begin;",
        `select 1 from platform.products where id = '${modelId}' for update;`,
        gate.wait(marker),
        "commit;",
      ].join("\n"),
    );
    await holding(marker, holder);
    await saved(shop.members.staff.db, unit, 64);
    await stillHolding(marker);
    await gate.open();
    expect((await holder).failed).toBe("");
    expect(await current(unit)).toBe(64);
  });

  /**
   * Call 1 begins first (its transaction's clock is the earliest), call 2
   * begins later, takes the unit's row first and writes 12,600. Call 1 then
   * gets the row. Its reading is the later one, whatever its transaction's
   * own start time says.
   */
  async function beginsFirstWritesSecond(unit: string, km: number) {
    const [first, second] = [await closedGate(), await closedGate()];
    const one = `odo-one-${tag}-${++counter}`;
    const two = `odo-two-${tag}-${counter}`;
    const call = `record_odometer('${shop.id}', '${unit}', ${km}) /* ${one}-call */`;
    const callOne = sqlBackground(
      [
        "begin;",
        "select now();",
        first.wait(one),
        actingAs(shop.members.staff.id),
        `select platform.${call};`,
        "commit;",
      ].join("\n"),
    );
    await holding(one, callOne);
    const callTwo = sqlBackground(
      [
        "begin;",
        `select 1 from platform.units where id = '${unit}' for no key update;`,
        second.wait(two),
        actingAs(shop.members.mechanic.id),
        `select platform.record_odometer('${shop.id}', '${unit}', 12600);`,
        "commit;",
      ].join("\n"),
    );
    await holding(two, callTwo);
    await first.open();
    await seenWaitingForLock(`${one}-call`);
    await second.open();
    const [a, b] = await Promise.all([callOne, callTwo]);
    expect(a.failed).toBe("");
    expect(b.failed).toBe("");
    expect(JSON.parse(lastAnswer(b.out))).toMatchObject({
      ok: true,
      current: 12600,
    });
    return JSON.parse(lastAnswer(a.out)) as Answer;
  }

  it("two readings racing: the call that began first but got the row second, with 12,700, is the latest: current 12,700", async () => {
    const unit = await addUnit();
    const answer = await beginsFirstWritesSecond(unit, 12700);
    expect(answer).toMatchObject({ ok: true, current: 12700, moved: true });
    expect(await current(unit)).toBe(12700);
    const rows = await readings(unit);
    expect(await log(unit)).toEqual([
      "0 first",
      "12600 manual",
      "12700 manual",
    ]);
    expect(Date.parse(rows[2]!.at)).toBeGreaterThanOrEqual(
      Date.parse(rows[1]!.at),
    );
  });

  it("the same race with 12,500 in the call that began first: lower_reading, never a silent past-dated row", async () => {
    const unit = await addUnit();
    const answer = await beginsFirstWritesSecond(unit, 12500);
    expect(answer).toEqual({
      ok: false,
      reason: "lower_reading",
      current: 12600,
    });
    expect(await current(unit)).toBe(12600);
    expect(await log(unit)).toEqual(["0 first", "12600 manual"]);
  });

  it("check-out's entry point: inside a transaction that holds the unit's lock and its row, the writer saves a check_out reading with its rental", async () => {
    const unit = await addUnit();
    const { rentalId } = await orderWithRental(shop.id, {
      product_id: modelId,
      location_id: shop.locationId,
      starts_at: day(0).toISOString(),
      ends_at: day(1).toISOString(),
    });
    const { out, failed } = sql(`
      begin;
      select set_config('request.jwt.claims', '${JSON.stringify({ sub: shop.members.staff.id, role: "authenticated" })}', true);
      select platform_private.lock_units(array['${unit}']::uuid[]);
      select 1 from platform.units where id = '${unit}' for no key update nowait;
      select platform_private.write_odometer(
        '${shop.id}', '${unit}', 4321, 'check_out', null, null, '${rentalId}', false, null);
      commit;
    `);
    expect(failed).toBe("");
    expect(JSON.parse(lastAnswer(out))).toMatchObject({
      ok: true,
      current: 4321,
    });
    expect((await readings(unit))[1]).toMatchObject({
      km: 4321,
      source: "check_out",
      rental_id: rentalId,
      recorded_by: shop.members.staff.id,
    });
    // Another shop's rental is refused by the key.
    const { rentalId: foreign } = await orderWithRental(other.id, {
      product_id: (
        await exactlyOne(
          service.from("units").select("product_id").eq("id", otherUnit),
        )
      ).data!.product_id,
      location_id: other.locationId,
      starts_at: day(0).toISOString(),
      ends_at: day(1).toISOString(),
    });
    const wrong = sql(`
      begin;
      select set_config('request.jwt.claims', '{"role":"service_role"}', true);
      select platform_private.write_odometer(
        '${shop.id}', '${unit}', 5000, 'check_in', null, null, '${foreign}', false, null);
      commit;
    `);
    expect(wrong.failed).toMatch(/odometer_readings_rental_fkey/);
    expect(await current(unit)).toBe(4321);
  });

  it("holding the unit's lock, the writer never waits for the unit's row: it answers try_again", async () => {
    const unit = await addUnit();
    const gate = await closedGate();
    const marker = `odo-row-${tag}`;
    const holder = sqlBackground(
      [
        "begin;",
        `select 1 from platform.units where id = '${unit}' for no key update;`,
        gate.wait(marker),
        "commit;",
      ].join("\n"),
    );
    await holding(marker, holder);
    const { out, failed } = sql(`
      begin;
      select set_config('request.jwt.claims', '{"role":"service_role"}', true);
      select platform_private.lock_units(array['${unit}']::uuid[]);
      select platform_private.write_odometer(
        '${shop.id}', '${unit}', 10, 'check_out', null, null, null, false, null);
      commit;
    `);
    expect(failed).toBe("");
    expect(JSON.parse(lastAnswer(out))).toEqual({
      ok: false,
      reason: "try_again",
    });
    await stillHolding(marker);
    await gate.open();
    expect((await holder).failed).toBe("");
    expect(await log(unit)).toEqual(["0 first"]);
  });

  it("with no lock in hand, record_odometer() waits for the unit's row and then saves", async () => {
    const unit = await addUnit();
    const gate = await closedGate();
    const marker = `odo-wait-${tag}`;
    const holder = sqlBackground(
      [
        "begin;",
        `select 1 from platform.units where id = '${unit}' for no key update;`,
        gate.wait(marker),
        "commit;",
      ].join("\n"),
    );
    await holding(marker, holder);
    const waiting = sqlBackground(
      [
        "begin;",
        actingAs(shop.members.staff.id),
        `select platform.record_odometer('${shop.id}', '${unit}', 15) /* ${marker}-call */;`,
        "commit;",
      ].join("\n"),
    );
    await seenWaitingForLock(`${marker}-call`);
    await gate.open();
    const done = await waiting;
    expect(done.failed).toBe("");
    expect(JSON.parse(lastAnswer(done.out))).toMatchObject({
      ok: true,
      current: 15,
    });
    expect(await current(unit)).toBe(15);
  });
});

describe("the back-fill", () => {
  /**
   * The migration's own back-fill block, read from its file and run again
   * in a transaction that first empties the log and is rolled back at the
   * end: what a database with vehicles and no readings gets.
   *
   * Safe only because the database files run one at a time
   * (`fileParallelism: false`): the transaction empties the WHOLE log, every
   * shop's, and runs the block over every shop's vehicles before it is
   * rolled back. Until then it holds those rows, and a file writing a
   * reading beside it would wait for it or be counted by it.
   */
  it("one first reading per vehicle at its value, dated from its last audited odometer change with who made it, else from when it was added; gear none; no unit row written", async () => {
    const untouched = await addUnit();
    const changed = await addUnit({ current_odometer_km: 100 });
    await saved(shop.members.mechanic.db, changed, 700);
    await saved(shop.members.staff.db, changed, 650, { confirm: true });
    const sold = await addUnit({ current_odometer_km: 4321.5 });
    const gone = await shop.members.owner.db
      .from("units")
      .update({ status: "sold" })
      .eq("id", sold)
      .select("id");
    expect(gone.error).toBeNull();

    const migration = readFileSync(
      fileURLToPath(
        new URL(
          "../../../../supabase/migrations/20270101001100_platform_odometer_log.sql",
          import.meta.url,
        ),
      ),
      "utf8",
    );
    const block = /do \$backfill\$[\s\S]*?\$backfill\$;/.exec(migration);
    expect(block).not.toBeNull();

    const { out, failed } = sql(`
      begin;
      -- The log refuses delete (fleet care 4), so the triggers are off for
      -- this one statement and back on before the back-fill block runs.
      set local session_replication_role = replica;
      delete from platform.odometer_readings;
      set local session_replication_role = origin;
      ${block![0]}
      select json_agg(json_build_object(
          'unit', r.unit_id, 'km', r.km, 'source', r.source,
          'by', r.recorded_by, 'correction', r.is_correction,
          'at_created', r.at = u.created_at,
          'at_audit', r.at = (
            select e.at from platform.audit_events e
            where e.entity = 'units' and e.entity_id = u.id::text
              and e.action = 'update' and e.after ? 'current_odometer_km'
            order by e.id desc limit 1))
          order by r.seq)
      from platform.odometer_readings r
      join platform.units u on u.id = r.unit_id
      where r.unit_id in ('${untouched}', '${changed}', '${sold}');
      select count(*) filter (where u.product_type = 'vehicle')
        || ' ' || (select count(*) from platform.odometer_readings)
        || ' ' || (select count(*) from platform.odometer_readings r
                   join platform.units g on g.id = r.unit_id
                   where g.product_type <> 'vehicle')
        || ' ' || (select count(*) from platform.odometer_readings r
                   join platform.units v on v.id = r.unit_id
                   where r.source <> 'first' or r.km <> v.current_odometer_km)
      from platform.units u;
      rollback;
    `);
    expect(failed).toBe("");
    const printed = out
      .split("\n")
      .filter((l) => !/^(BEGIN|ROLLBACK|DO|SET|DELETE \d+)$/.test(l));
    const rows = JSON.parse(printed[0]!) as Record<string, unknown>[];
    const of = (unit: string) => rows.filter((r) => r.unit === unit);
    expect(of(untouched)).toEqual([
      {
        unit: untouched,
        km: 0,
        source: "first",
        by: null,
        correction: false,
        at_created: true,
        at_audit: null,
      },
    ]);
    expect(of(changed)).toEqual([
      {
        unit: changed,
        km: 650,
        source: "first",
        by: shop.members.staff.id,
        correction: false,
        at_created: false,
        at_audit: true,
      },
    ]);
    expect(of(sold)).toMatchObject([
      { km: 4321.5, source: "first", by: null, at_created: true },
    ]);
    // Every vehicle in the database has its one reading, gear has none, and
    // each equals its unit's value.
    const [vehicles, written, gear, wrong] = printed[1]!.split(" ").map(Number);
    expect(written).toBe(vehicles);
    expect(gear).toBe(0);
    expect(wrong).toBe(0);
    // Rolled back: the log is as it was.
    expect(await log(changed)).toEqual([
      "100 first",
      "700 manual superseded",
      "650 manual correction",
    ]);
  });
});

describe("what holds after all of the above", () => {
  it("every vehicle of the shop: its current value is its latest live reading's, and it has exactly one first reading", () => {
    const out = sqlValue(`
      select count(*) filter (where u.current_odometer_km is distinct from l.km)
        || ' ' || count(*) filter (where f.n <> 1)
        || ' ' || (count(*) > 20)::text
      from platform.units u
      left join lateral (
        select r.km from platform.odometer_readings r
        where r.unit_id = u.id and r.superseded_by is null
        order by r.at desc, r.seq desc limit 1
      ) l on true
      cross join lateral (
        select count(*) as n from platform.odometer_readings r
        where r.unit_id = u.id and r.source = 'first'
      ) f
      where u.tenant_id = '${shop.id}' and u.product_type = 'vehicle';
    `);
    expect(out).toBe("0 0 true");
  });
});
