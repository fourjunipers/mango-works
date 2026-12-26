/**
 * Fleet care 4: the tables (migration
 * 20270101001200_platform_fleet_care_schedules; issue 337).
 *
 *  - Every shop has the 8 built-in tasks, seeded with an audit row each;
 *    tenants gains the three Fleet care settings.
 *  - service_tasks, service_schedules, maintenance_jobs and
 *    maintenance_job_tasks: read by everyone in the shop but a driver,
 *    written by nobody directly, the service role included.
 *  - A job's task rows carry copies of the job's day and reading, kept by
 *    two triggers and nothing else.
 *  - A reading's job is a job of its own vehicle, and only a service
 *    reading has one.
 *  - The odometer log refuses delete and truncate; a vehicle's readings go
 *    with the vehicle, a shop's with the shop.
 *
 * Its own shops and vehicles; no booking, so no days of its own.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { roles } from "@/lib/roles";
import {
  createTenant,
  deleteTenant,
  hours,
  period,
  serviceClient,
  sql,
  sqlValue,
  type TestTenant,
} from "./helpers";
import {
  addGear,
  addModel,
  addUnit,
  asOwner,
  builtInTasks,
  careCounts,
  NO_SUCH,
  ok,
  ownerLastDone,
  reading,
  saveSchedule,
  setLastDone,
  TASK_CODES,
  tried,
  triedAsServer,
  type TaskCode,
} from "./fleet-care";

let shop: TestTenant;
let other: TestTenant;
let modelId: string;
let otherModelId: string;
let tasks: Record<TaskCode, string>;
let otherTasks: Record<TaskCode, string>;
const service = serviceClient();

const TABLES = [
  "service_tasks",
  "service_schedules",
  "maintenance_jobs",
  "maintenance_job_tasks",
] as const;

const MIGRATION = fileURLToPath(
  new URL(
    "../../../../supabase/migrations/20270101001200_platform_fleet_care_schedules.sql",
    import.meta.url,
  ),
);

/** A job row written as the database's owner; answers its id. */
function ownerJob(unitId: string, columns: Record<string, string> = {}) {
  const names = Object.keys(columns);
  return asOwner(`
    insert into platform.maintenance_jobs (tenant_id, unit_id${names.map((n) => `, ${n}`).join("")})
    values ('${shop.id}', '${unitId}'${names.map((n) => `, ${columns[n]}`).join("")})
    returning id;`).split("\n")[0]!;
}

const DONE = {
  status: "'done'",
  done_on: "'2026-03-01'",
  closed_at: "now()",
  odometer_km: "100",
};

/** The copies on a job's task rows: `done_on done_km is_history`. */
const copies = (jobId: string) =>
  sqlValue(`
    select coalesce(string_agg(coalesce(t.done_on::text, '-') || ' ' || coalesce(t.done_km::text, '-')
      || ' ' || t.is_history, ', ' order by t.task_id), 'none')
    from platform.maintenance_job_tasks t where t.job_id = '${jobId}';`);

beforeAll(async () => {
  [shop, other] = await Promise.all([
    createTenant("care-tables"),
    createTenant("care-tables-b"),
  ]);
  [modelId, otherModelId] = await Promise.all([
    addModel(shop),
    addModel(other),
  ]);
  [tasks, otherTasks] = await Promise.all([
    builtInTasks(shop),
    builtInTasks(other),
  ]);
}, 120_000);

afterAll(async () => {
  await Promise.all([deleteTenant(shop), deleteTenant(other)]);
});

describe("the 8 built-in tasks", () => {
  it("a new shop has them, at positions 1 to 8, with a code and no name, none archived", async () => {
    const { data, error } = await service
      .from("service_tasks")
      .select("code, name, position, archived_at")
      .eq("tenant_id", shop.id)
      .order("position");
    expect(error).toBeNull();
    expect(data).toEqual(
      TASK_CODES.map((code, n) => ({
        code,
        name: null,
        position: n + 1,
        archived_at: null,
      })),
    );
  });

  it("each was written with an audit row: 8 for a new shop, by nobody (the server made the shop)", async () => {
    const { data, error } = await shop.members.owner.db
      .from("audit_events")
      .select("action, actor, after")
      .eq("entity", "service_tasks")
      .order("id");
    expect(error).toBeNull();
    expect(data).toHaveLength(8);
    expect(data!.map((e) => `${e.action} ${e.actor}`)).toEqual(
      Array(8).fill("insert null"),
    );
    expect(data!.map((e) => (e.after as { code: string }).code).sort()).toEqual(
      [...TASK_CODES].sort(),
    );
  });

  it("every shop in the database has exactly its 8, the seeded ones too", () => {
    expect(
      sqlValue(`
        select count(*) from platform.tenants t
        where (select array_agg(s.code order by s.position)
               from platform.service_tasks s
               where s.tenant_id = t.id and s.code is not null)
          is distinct from array['${TASK_CODES.join("', '")}'];`),
    ).toBe("0");
  });

  it("a shop starts with costs not tracked and warnings at 300 km and 7 days", async () => {
    const { data, error } = await shop.members.staff.db
      .from("tenants")
      .select("track_maintenance_costs, service_warn_km, service_warn_days")
      .eq("id", shop.id);
    expect(error).toBeNull();
    expect(data).toEqual([
      {
        track_maintenance_costs: false,
        service_warn_km: 300,
        service_warn_days: 7,
      },
    ]);
  });

  it("no schedule is seeded: a new shop has no schedule row, no job and no job task", () => {
    expect(careCounts(other.id)).toBe(
      "8 tasks, 0 schedules, 0 jobs, 0 job tasks, 0 readings",
    );
  });
});

describe("service_tasks: its own rules, for the database's owner too", () => {
  it("a task has a code or a name, never both and never neither", () => {
    expect(
      tried(
        `insert into platform.service_tasks (tenant_id, position) values ('${shop.id}', 9)`,
      ),
    ).toBe(
      '23514 new row for relation "service_tasks" violates check constraint "service_tasks_code_or_name" [service_tasks_code_or_name]',
    );
    expect(
      tried(
        `insert into platform.service_tasks (tenant_id, code, name, position) values ('${other.id}', 'oil', 'Oil', 9)`,
      ),
    ).toMatch(/^23514 .*\[service_tasks_code_or_name\]$/);
  });

  it("a code is one of the 8, once per shop", () => {
    expect(
      tried(
        `insert into platform.service_tasks (tenant_id, code, position) values ('${shop.id}', 'chain', 9)`,
      ),
    ).toMatch(/^23514 .*\[service_tasks_code\]$/);
    expect(
      tried(
        `insert into platform.service_tasks (tenant_id, code, position) values ('${shop.id}', 'oil', 9)`,
      ),
    ).toMatch(/^23505 .*\[service_tasks_code_key\]$/);
  });

  it("a name is trimmed, 1 to 80 characters, and unique among the shop's tasks in use whatever its case; an archived one frees it", () => {
    const insert = (name: string, more = "") =>
      `insert into platform.service_tasks (tenant_id, name, position${more ? ", archived_at" : ""}) values ('${shop.id}', '${name}', 9${more})`;
    expect(tried(insert(" Chain"))).toMatch(/\[service_tasks_name\]$/);
    expect(tried(insert(""))).toMatch(/\[service_tasks_name\]$/);
    expect(tried(insert("x".repeat(81)))).toMatch(/\[service_tasks_name\]$/);
    expect(tried(insert("x".repeat(80)))).toBe("passed");
    expect(tried(insert("CHAIN"), `${insert("Chain")};`)).toMatch(
      /^23505 .*\[service_tasks_name_key\]$/,
    );
    expect(tried(insert("CHAIN"), `${insert("Chain", ", now()")};`)).toBe(
      "passed",
    );
  });

  it("a position is 1 or more", () => {
    expect(
      tried(
        `insert into platform.service_tasks (tenant_id, name, position) values ('${shop.id}', 'Chain', 0)`,
      ),
    ).toMatch(/\[service_tasks_position\]$/);
  });

  it("a task's code and shop never change", () => {
    expect(
      tried(
        `update platform.service_tasks set code = 'belt' where id = '${tasks.oil}'`,
      ),
    ).toBe("P0001 service_task_fixed");
    expect(
      tried(
        `update platform.service_tasks set tenant_id = '${other.id}' where id = '${tasks.oil}'`,
      ),
    ).toBe("P0001 service_task_fixed");
  });

  it("a task is never deleted while its shop exists", () => {
    expect(
      tried(`delete from platform.service_tasks where id = '${tasks.oil}'`),
    ).toBe("P0001 service_task_kept");
  });
});

/** The four, and a job's costs (fleet care 5a), whose readers are fewer. */
const WRITTEN_BY_FUNCTIONS = [...TABLES, "maintenance_job_costs"] as const;

describe("nobody writes the five tables directly", () => {
  let unit: string;

  beforeAll(async () => {
    unit = await addUnit(shop, modelId, { current_odometer_km: 500 });
    await ok(
      saveSchedule(service, shop.id, {
        product_id: modelId,
        tasks: [{ task_id: tasks.oil, enabled: true, every_km: 3000 }],
      }),
    );
    await ok(setLastDone(service, shop.id, unit, tasks.oil, "2026-03-01", 100));
  });

  const payloads = (): Record<
    (typeof WRITTEN_BY_FUNCTIONS)[number],
    object
  > => ({
    service_tasks: { tenant_id: shop.id, name: "Forged", position: 9 },
    service_schedules: {
      tenant_id: shop.id,
      task_id: tasks.belt,
      product_id: modelId,
      every_km: 1,
      starts_at: "2026-01-01T00:00:00Z",
    },
    maintenance_jobs: { tenant_id: shop.id, unit_id: unit },
    maintenance_job_tasks: {
      tenant_id: shop.id,
      job_id: NO_SUCH,
      unit_id: unit,
      task_id: tasks.belt,
    },
    maintenance_job_costs: {
      tenant_id: shop.id,
      job_id: NO_SUCH,
      currency: shop.currency,
      parts_cost: 1,
    },
  });

  it.each(WRITTEN_BY_FUNCTIONS)(
    "%s: an owner's insert, update and delete are refused (42501), and so are the service role's",
    async (table) => {
      const before = careCounts(shop.id);
      for (const db of [shop.members.owner.db, service]) {
        const from = () => db.from(table as "service_tasks");
        const inserted = await from().insert(payloads()[table] as never);
        expect(inserted.error?.code, table).toBe("42501");
        const updated = await from()
          .update({ updated_at: "2026-01-01T00:00:00Z" } as never)
          .eq("tenant_id", shop.id);
        expect(updated.error?.code, table).toBe("42501");
        const deleted = await from().delete().eq("tenant_id", shop.id);
        expect(deleted.error?.code, table).toBe("42501");
      }
      expect(careCounts(shop.id)).toBe(before);
    },
  );

  it("the three Fleet care settings can't be written by an owner's direct update of the shop's row", async () => {
    for (const change of [
      { track_maintenance_costs: false },
      { service_warn_km: 1 },
      { service_warn_days: 1 },
    ]) {
      const { error } = await shop.members.owner.db
        .from("tenants")
        .update(change as never)
        .eq("id", shop.id);
      expect(error?.code, JSON.stringify(change)).toBe("42501");
    }
  });

  it("owner, manager, staff and mechanic read their shop's rows of all four; a driver reads none; nobody reads another shop's", async () => {
    for (const role of roles) {
      for (const table of TABLES) {
        const { data, error } = await shop.members[role].db
          .from(table as "service_tasks")
          .select("tenant_id");
        expect(error, `${role} ${table}`).toBeNull();
        const seen = [...new Set(data!.map((r) => r.tenant_id))];
        expect(seen, `${role} ${table}`).toEqual(
          role === "driver" ? [] : [shop.id],
        );
      }
    }
  });
});

describe("service_schedules: its own rules, for the database's owner too", () => {
  const row = (columns: Record<string, string>) => {
    const all = {
      tenant_id: `'${shop.id}'`,
      task_id: `'${tasks.tyre_front}'`,
      product_id: `'${modelId}'`,
      every_km: "1000",
      starts_at: "now()",
      ...columns,
    };
    const names = Object.keys(all) as (keyof typeof all)[];
    return `insert into platform.service_schedules (${names.join(", ")}) values (${names.map((n) => all[n]).join(", ")})`;
  };

  it("a row is on a product or on a vehicle: exactly one", async () => {
    const unit = await addUnit(shop, modelId);
    expect(tried(row({}))).toBe("passed");
    expect(tried(row({ unit_id: `'${unit}'` }))).toMatch(
      /\[service_schedules_one_target\]$/,
    );
    expect(tried(row({ product_id: "null" }))).toMatch(
      /\[service_schedules_one_target\]$/,
    );
    expect(tried(row({ product_id: "null", unit_id: `'${unit}'` }))).toBe(
      "passed",
    );
  });

  it("days or months, not both; a row that is on has at least one interval, a row that is off needs none", () => {
    expect(
      tried(row({ every_km: "null", every_days: "30", every_months: "1" })),
    ).toMatch(/\[service_schedules_days_or_months\]$/);
    expect(tried(row({ every_km: "null" }))).toMatch(
      /\[service_schedules_enabled_has_interval\]$/,
    );
    expect(tried(row({ every_km: "null", enabled: "false" }))).toBe("passed");
    expect(tried(row({ every_km: "null", every_months: "6" }))).toBe("passed");
  });

  it.each([
    ["every_km", "0", "service_schedules_every_km"],
    ["every_km", "0.1", null],
    ["every_days", "0", "service_schedules_every_days"],
    ["every_days", "3661", "service_schedules_every_days"],
    ["every_days", "3660", null],
    ["every_months", "0", "service_schedules_every_months"],
    ["every_months", "121", "service_schedules_every_months"],
    ["every_months", "120", null],
    ["warn_km", "-0.1", "service_schedules_warn_km"],
    ["warn_km", "0", null],
    ["warn_days", "-1", "service_schedules_warn_days"],
    ["warn_days", "3661", "service_schedules_warn_days"],
    ["warn_days", "0", null],
  ])("%s = %s: %s", (column, value, constraint) => {
    const answer = tried(row({ [column]: value }));
    if (constraint) expect(answer).toMatch(new RegExp(`\\[${constraint}\\]$`));
    else expect(answer).toBe("passed");
  });

  it("one row per product and task, and per vehicle and task", async () => {
    const unit = await addUnit(shop, modelId);
    expect(tried(row({}), `${row({})};`)).toMatch(
      /^23505 .*\[service_schedules_product_task\]$/,
    );
    const own = { product_id: "null", unit_id: `'${unit}'` };
    expect(tried(row(own), `${row(own)};`)).toMatch(
      /^23505 .*\[service_schedules_unit_task\]$/,
    );
  });

  it("gear has no schedule: a gear product and a gear unit are refused (not_a_vehicle)", async () => {
    const gear = await addGear(shop);
    expect(tried(row({ product_id: `'${gear.productId}'` }))).toBe(
      "22023 not_a_vehicle",
    );
    expect(
      tried(row({ product_id: "null", unit_id: `'${gear.unitIds[0]}'` })),
    ).toBe("22023 not_a_vehicle");
  });

  it("another shop's task, product or vehicle is refused by the keys", async () => {
    const theirs = await addUnit(other, otherModelId);
    expect(tried(row({ task_id: `'${otherTasks.oil}'` }))).toMatch(
      /^23503 .*\[service_schedules_task_fkey\]$/,
    );
    expect(tried(row({ product_id: `'${otherModelId}'` }))).toMatch(
      /^23503 .*\[service_schedules_product_fkey\]$/,
    );
    expect(tried(row({ product_id: "null", unit_id: `'${theirs}'` }))).toMatch(
      /^23503 .*\[service_schedules_unit_fkey\]$/,
    );
  });

  it("a row's task, target and shop never change", async () => {
    const unit = await addUnit(shop, modelId);
    for (const change of [
      `task_id = '${tasks.belt}'`,
      `product_id = null, unit_id = '${unit}'`,
      `tenant_id = '${other.id}'`,
    ]) {
      expect(
        tried(
          `update platform.service_schedules set ${change} where product_id = '${modelId}' and task_id = '${tasks.tyre_front}'`,
          `${row({})};`,
        ),
        change,
      ).toBe("P0001 service_schedule_fixed");
    }
  });

  it("a product's rows go with the product and a vehicle's with the vehicle", async () => {
    const model = await addModel(shop);
    const unit = await addUnit(shop, model);
    await ok(
      saveSchedule(service, shop.id, {
        product_id: model,
        tasks: [{ task_id: tasks.oil, enabled: true, every_km: 3000 }],
      }),
    );
    await ok(
      saveSchedule(service, shop.id, {
        unit_id: unit,
        tasks: [{ task_id: tasks.belt, enabled: true, every_km: 9000 }],
      }),
    );
    const count = () =>
      sqlValue(
        `select count(*) from platform.service_schedules where product_id = '${model}' or unit_id = '${unit}';`,
      );
    expect(count()).toBe("2");
    expect(
      (await shop.members.owner.db.from("units").delete().eq("id", unit)).error,
    ).toBeNull();
    expect(count()).toBe("1");
    expect(
      (await shop.members.owner.db.from("products").delete().eq("id", model))
        .error,
    ).toBeNull();
    expect(count()).toBe("0");
  });
});

describe("maintenance_jobs: its own rules, for the database's owner too", () => {
  let unit: string;
  const job = (columns: Record<string, string>) => {
    const all = { tenant_id: `'${shop.id}'`, unit_id: `'${unit}'`, ...columns };
    const names = Object.keys(all) as (keyof typeof all)[];
    return `insert into platform.maintenance_jobs (${names.join(", ")}) values (${names.map((n) => all[n]).join(", ")})`;
  };

  beforeAll(async () => {
    unit = await addUnit(shop, modelId);
  });

  it("a new job is open, not history, opened now", () => {
    expect(
      asOwner(`
        begin;
        ${job({})} returning status || ' ' || is_history || ' ' || (opened_at = now());
        rollback;`),
    ).toContain("open false true");
  });

  it("a done job has its day, its reading and when it was closed", () => {
    expect(tried(job(DONE))).toBe("passed");
    for (const missing of ["done_on", "odometer_km", "closed_at"]) {
      expect(tried(job({ ...DONE, [missing]: "null" })), missing).toMatch(
        /\[maintenance_jobs_done_is_complete\]$/,
      );
    }
  });

  it("a day done is 1 January 2000 or later, and a real day: the table refuses any other by itself", () => {
    for (const on of [
      "0026-12-01",
      "0044-03-15 BC",
      "-infinity",
      "infinity",
      "1999-12-31",
    ])
      expect(tried(job({ ...DONE, done_on: `'${on}'` })), on).toMatch(
        /^23514 .*\[maintenance_jobs_done_on\]$/,
      );
    expect(tried(job({ ...DONE, done_on: "'2000-01-01'" }))).toBe("passed");
  });

  it("an open job has no day done; a void job names who voided it", () => {
    expect(tried(job({ done_on: "'2026-03-01'" }))).toMatch(
      /\[maintenance_jobs_open_not_done\]$/,
    );
    expect(tried(job({ status: "'void'" }))).toMatch(
      /\[maintenance_jobs_void_by\]$/,
    );
    expect(
      tried(job({ status: "'void'", voided_by: `'${shop.members.owner.id}'` })),
    ).toBe("passed");
    expect(tried(job({ status: "'paused'" }))).toMatch(
      /\[maintenance_jobs_status\]$/,
    );
  });

  it("a history row is done and bare: no block, nobody, no garage, no notes", () => {
    const history = { ...DONE, is_history: "true" };
    expect(tried(job(history))).toBe("passed");
    for (const extra of [
      { status: "'open'", done_on: "null" },
      { done_by_kind: "'in_house'" },
      { done_by_user: `'${shop.members.mechanic.id}'` },
      { garage_name: "'Somchai'" },
      { notes: "'x'" },
    ] as Record<string, string>[]) {
      expect(
        tried(job({ ...history, ...extra })),
        JSON.stringify(extra),
      ).toMatch(/\[maintenance_jobs_history_is_bare\]$/);
    }
  });

  it("fleet care 5b: a key and its fingerprint come as a pair, once per shop; a last-done entry has neither, and no earlier holds", async () => {
    const [mine, id] = ["7d0c0b0e-0000-4000-8000-0000000000a1", NO_SUCH];
    const pair = { idempotency_key: `'${mine}'`, request_hash: "'x'" };
    expect(tried(job(pair))).toBe("passed");
    for (const half of [
      { idempotency_key: `'${mine}'` },
      { request_hash: "'x'" },
    ] as Record<string, string>[])
      expect(tried(job(half)), JSON.stringify(half)).toMatch(
        /\[maintenance_jobs_key_pair\]$/,
      );
    const earlier = { earlier_block_ids: `array['${id}']::uuid[]` };
    expect(tried(job(earlier))).toBe("passed");
    expect(tried(job({ earlier_block_ids: "null" }))).toMatch(/^23502 /);
    for (const extra of [pair, earlier] as Record<string, string>[])
      expect(
        tried(job({ ...DONE, is_history: "true", ...extra })),
        JSON.stringify(extra),
      ).toMatch(/\[maintenance_jobs_history_has_no_call\]$/);
    expect(tried(job(pair), `${job(pair)};`)).toMatch(
      /^23505 .*\[maintenance_jobs_idempotency_key\]$/,
    );
    const theirs = await addUnit(other, otherModelId);
    expect(
      tried(
        `insert into platform.maintenance_jobs (tenant_id, unit_id, idempotency_key, request_hash) values ('${other.id}', '${theirs}', '${mine}', 'x')`,
        `${job(pair)};`,
      ),
    ).toBe("passed");
  });

  it("the reading is 0 or more; done by in house or a garage; the texts have their lengths", () => {
    expect(tried(job({ ...DONE, odometer_km: "-0.1" }))).toMatch(
      /\[maintenance_jobs_odometer_km\]$/,
    );
    expect(tried(job({ done_by_kind: "'friend'" }))).toMatch(
      /\[maintenance_jobs_done_by_kind\]$/,
    );
    expect(tried(job({ garage_name: `'${"x".repeat(201)}'` }))).toMatch(
      /\[maintenance_jobs_garage_name\]$/,
    );
    expect(tried(job({ notes: `'${"x".repeat(2001)}'` }))).toMatch(
      /\[maintenance_jobs_notes\]$/,
    );
    expect(tried(job({ void_reason: `'${"x".repeat(501)}'` }))).toMatch(
      /\[maintenance_jobs_void_reason\]$/,
    );
  });

  it("who made, did and voided a job are users there are", () => {
    for (const column of ["created_by", "done_by_user", "voided_by"]) {
      expect(
        tried(job({ [column]: "'00000000-0000-4000-8000-00000000dead'" })),
        column,
      ).toMatch(new RegExp(`^23503 .*\\[maintenance_jobs_${column}_fkey\\]$`));
    }
    expect(tried(job({ done_by_user: `'${shop.members.mechanic.id}'` }))).toBe(
      "passed",
    );
  });

  it("a job's vehicle, shop and kind never change", async () => {
    const second = await addUnit(shop, modelId);
    const id = ownerJob(unit);
    for (const change of [
      `unit_id = '${second}'`,
      `tenant_id = '${other.id}'`,
      `is_history = true, status = 'done', done_on = '2026-03-01', closed_at = now(), odometer_km = 1`,
    ]) {
      expect(
        tried(
          `update platform.maintenance_jobs set ${change} where id = '${id}'`,
        ),
        change,
      ).toBe("P0001 maintenance_job_fixed");
    }
  });

  it("another shop's vehicle is refused by the key; a job goes with its vehicle", async () => {
    const theirs = await addUnit(other, otherModelId);
    expect(tried(job({ unit_id: `'${theirs}'` }))).toMatch(
      /^23503 .*\[maintenance_jobs_unit_fkey\]$/,
    );
    const mine = await addUnit(shop, modelId);
    const id = ownerJob(mine);
    expect(
      (await shop.members.owner.db.from("units").delete().eq("id", mine)).error,
    ).toBeNull();
    expect(
      sqlValue(
        `select count(*) from platform.maintenance_jobs where id = '${id}';`,
      ),
    ).toBe("0");
  });

  it("a job's block is the shop's own; when the block goes the job stays, with no block", async () => {
    const blocked = await addUnit(shop, modelId);
    const theirs = await addUnit(other, otherModelId);
    const block = async (tenant: TestTenant, unitId: string) => {
      const { data, error } = await service
        .from("unit_blocks")
        .insert({
          tenant_id: tenant.id,
          unit_id: unitId,
          kind: "downtime",
          period: period(hours(24 * 900), hours(24 * 901)),
        })
        .select("id");
      expect(error).toBeNull();
      return data![0]!.id as string;
    };
    const [mine, foreign] = [
      await block(shop, blocked),
      await block(other, theirs),
    ];
    expect(tried(job({ block_id: `'${foreign}'` }))).toMatch(
      /^23503 .*\[maintenance_jobs_block_fkey\]$/,
    );
    const id = ownerJob(blocked, { block_id: `'${mine}'` });
    expect(
      (await service.from("unit_blocks").delete().eq("id", mine)).error,
    ).toBeNull();
    expect(
      sqlValue(
        `select tenant_id || ' ' || coalesce(block_id::text, 'no block') from platform.maintenance_jobs where id = '${id}';`,
      ),
    ).toBe(`${shop.id} no block`);
  });
});

describe("a job's task rows carry copies of the job's day and reading", () => {
  let unit: string;
  const taskRow = (jobId: string, task: string, more = "") =>
    `insert into platform.maintenance_job_tasks (tenant_id, job_id, unit_id, task_id${more ? ", done_on, done_km, is_history" : ""}) values ('${shop.id}', '${jobId}', '${unit}', '${task}'${more})`;

  beforeAll(async () => {
    unit = await addUnit(shop, modelId);
  });

  it("on an open job: none. Done: the job's. Reopened or void: none again", () => {
    const id = ownerJob(unit);
    asOwner(`${taskRow(id, tasks.oil)}; ${taskRow(id, tasks.belt)};`);
    expect(copies(id)).toBe("- - false, - - false");
    asOwner(
      `update platform.maintenance_jobs set status = 'done', done_on = '2026-03-01', closed_at = now(), odometer_km = 1234.5 where id = '${id}';`,
    );
    expect(copies(id)).toBe("2026-03-01 1234.5 false, 2026-03-01 1234.5 false");
    asOwner(
      `update platform.maintenance_jobs set status = 'open', done_on = null where id = '${id}';`,
    );
    expect(copies(id)).toBe("- - false, - - false");
    asOwner(
      `update platform.maintenance_jobs set status = 'done', done_on = '2026-03-02', closed_at = now() where id = '${id}';`,
    );
    expect(copies(id)).toBe("2026-03-02 1234.5 false, 2026-03-02 1234.5 false");
    asOwner(
      `update platform.maintenance_jobs set status = 'void', voided_by = '${shop.members.owner.id}' where id = '${id}';`,
    );
    expect(copies(id)).toBe("- - false, - - false");
  });

  it("a row's note is 500 characters at most; its two copies come as a pair, a rule that stands under the triggers", () => {
    const id = ownerJob(unit);
    const noted = (length: number) =>
      `insert into platform.maintenance_job_tasks (tenant_id, job_id, unit_id, task_id, note) values ('${shop.id}', '${id}', '${unit}', '${tasks.oil}', '${"x".repeat(length)}')`;
    expect(tried(noted(501))).toMatch(/\[maintenance_job_tasks_note\]$/);
    expect(tried(noted(500))).toBe("passed");
    // The fill trigger always writes both or neither, so the rule is only
    // reachable with the triggers off.
    for (const [column, value] of [
      ["done_on", "'2026-03-01'"],
      ["done_km", "10"],
    ]) {
      expect(
        tried(
          `insert into platform.maintenance_job_tasks (tenant_id, job_id, unit_id, task_id, ${column}) values ('${shop.id}', '${id}', '${unit}', '${tasks.oil}', ${value})`,
          "set local session_replication_role = replica;",
        ),
        column,
      ).toMatch(/\[maintenance_job_tasks_done_pair\]$/);
    }
  });

  it("a done job's day or reading changed: its rows follow; a row added to a done job has them at once", () => {
    const id = ownerJob(unit, DONE);
    asOwner(`${taskRow(id, tasks.oil)};`);
    expect(copies(id)).toBe("2026-03-01 100.0 false");
    asOwner(
      `update platform.maintenance_jobs set done_on = '2026-02-27' where id = '${id}';`,
    );
    expect(copies(id)).toBe("2026-02-27 100.0 false");
    asOwner(
      `update platform.maintenance_jobs set odometer_km = 99.9 where id = '${id}';`,
    );
    expect(copies(id)).toBe("2026-02-27 99.9 false");
  });

  it("the copies have no other writer: values given on insert, or written by an update, are replaced by the job's", () => {
    const id = ownerJob(unit, DONE);
    asOwner(`${taskRow(id, tasks.oil, ", '2020-01-01', 7, true")};`);
    expect(copies(id)).toBe("2026-03-01 100.0 false");
    asOwner(
      `update platform.maintenance_job_tasks set done_on = '2020-01-01', done_km = 7, is_history = true where job_id = '${id}';`,
    );
    expect(copies(id)).toBe("2026-03-01 100.0 false");
  });

  it("a row takes its job's vehicle; its job, task and shop never change", async () => {
    const second = await addUnit(shop, modelId);
    const id = ownerJob(unit);
    const otherJob = ownerJob(unit);
    asOwner(
      `insert into platform.maintenance_job_tasks (tenant_id, job_id, unit_id, task_id) values ('${shop.id}', '${id}', '${second}', '${tasks.oil}');`,
    );
    expect(
      sqlValue(
        `select unit_id from platform.maintenance_job_tasks where job_id = '${id}';`,
      ),
    ).toBe(unit);
    for (const change of [
      `job_id = '${otherJob}'`,
      `task_id = '${tasks.belt}'`,
      `tenant_id = '${other.id}'`,
    ]) {
      expect(
        tried(
          `update platform.maintenance_job_tasks set ${change} where job_id = '${id}'`,
        ),
        change,
      ).toBe("P0001 maintenance_job_task_fixed");
    }
  });

  it("a task once per job; one last-done entry per vehicle and task; a job that does not exist and another shop's task are refused by the keys", () => {
    const id = ownerJob(unit);
    expect(tried(taskRow(id, tasks.oil), `${taskRow(id, tasks.oil)};`)).toMatch(
      /^23505 .*\[maintenance_job_tasks_job_task_key\]$/,
    );
    const [first, second] = [
      ownerJob(unit, { ...DONE, is_history: "true" }),
      ownerJob(unit, { ...DONE, is_history: "true" }),
    ];
    expect(
      tried(taskRow(second, tasks.brakes), `${taskRow(first, tasks.brakes)};`),
    ).toMatch(/^23505 .*\[maintenance_job_tasks_one_history\]$/);
    expect(tried(taskRow(NO_SUCH, tasks.oil))).toMatch(
      /^23503 .*\[maintenance_job_tasks_job_fkey\]$/,
    );
    expect(tried(taskRow(id, otherTasks.oil))).toMatch(
      /^23503 .*\[maintenance_job_tasks_task_fkey\]$/,
    );
  });

  it("a job's rows go with the job", () => {
    const id = ownerJob(unit);
    asOwner(`${taskRow(id, tasks.oil)};`);
    asOwner(`delete from platform.maintenance_jobs where id = '${id}';`);
    expect(copies(id)).toBe("none");
  });
});

describe("a reading's job", () => {
  let unit: string;
  let second: string;
  const write = (unitId: string, source: string, jobId: string) =>
    `perform platform_private.write_odometer('${shop.id}', '${unitId}', 10, '${source}', null, '${jobId}', null, false, null)`;

  beforeAll(async () => {
    [unit, second] = await Promise.all([
      addUnit(shop, modelId),
      addUnit(shop, modelId),
    ]);
  });

  it("a service reading that names a job of its own vehicle is written, with the job on it", () => {
    const id = ownerJob(unit);
    const { failed } = sql(`
      begin;
      select set_config('request.jwt.claims', '{"role":"service_role"}', true);
      select platform_private.write_odometer(
        '${shop.id}', '${unit}', 10, 'service', null, '${id}', null, false, null);
      commit;`);
    expect(failed).toBe("");
    expect(
      sqlValue(
        `select km || ' ' || source || ' ' || job_id from platform.odometer_readings where unit_id = '${unit}' and source <> 'first';`,
      ),
    ).toBe(`10.0 service ${id}`);
  });

  it("another vehicle's job is refused by the key", () => {
    const id = ownerJob(second);
    expect(triedAsServer(write(unit, "service", id))).toMatch(
      /^23503 .*\[odometer_readings_job_fkey\]$/,
    );
  });

  it("another shop's job is refused by the key", async () => {
    const theirs = await addUnit(other, otherModelId);
    const id = asOwner(
      `insert into platform.maintenance_jobs (tenant_id, unit_id) values ('${other.id}', '${theirs}') returning id;`,
    ).split("\n")[0]!;
    expect(triedAsServer(write(unit, "service", id))).toMatch(
      /^23503 .*\[odometer_readings_job_fkey\]$/,
    );
  });

  it("only a service reading names a job: a typed one is refused by the check", () => {
    const id = ownerJob(second);
    expect(triedAsServer(write(second, "manual", id))).toMatch(
      /^23514 .*\[odometer_readings_job_is_service\]$/,
    );
  });

  it("a job with a reading on it is not deleted by itself: the reading's key refuses", () => {
    const id = ownerJob(second);
    expect(
      tried(
        `delete from platform.maintenance_jobs where id = '${id}'`,
        `perform set_config('request.jwt.claims', '{"role":"service_role"}', true); ${write(second, "service", id)};`,
      ),
    ).toMatch(/^23503 .*\[odometer_readings_job_fkey\]$/);
  });
});

describe("the odometer log refuses delete and truncate", () => {
  let unit: string;

  beforeAll(async () => {
    unit = await addUnit(shop, modelId);
    await reading(shop.id, unit, 40);
  });

  it("a direct delete is refused for the database's owner", () => {
    expect(
      tried(`delete from platform.odometer_readings where unit_id = '${unit}'`),
    ).toBe("P0001 odometer_readings_append_only");
  });

  it("and for the service role, whatever it is granted: the guard refuses, not only the missing right", async () => {
    const { error } = await service
      .from("odometer_readings")
      .delete()
      .eq("unit_id", unit);
    expect(error?.code).toBe("42501");
    expect(
      tried(
        `delete from platform.odometer_readings where unit_id = '${unit}'`,
        `grant delete on platform.odometer_readings to service_role; set local role service_role;`,
      ),
    ).toBe("P0001 odometer_readings_append_only");
  });

  it("and for an owner of the shop, who has no right to try", async () => {
    const { error } = await shop.members.owner.db
      .from("odometer_readings")
      .delete()
      .eq("unit_id", unit);
    expect(error?.code).toBe("42501");
    expect(
      sqlValue(
        `select count(*) from platform.odometer_readings where unit_id = '${unit}';`,
      ),
    ).toBe("2");
  });

  it("truncate is refused, for the database's owner and for a granted service role", () => {
    // Since check-out PR 1 platform.inspections has a key to the log, so
    // Postgres itself refuses the plain form, before any trigger. With
    // cascade the log's own guard answers (platform.inspections' says
    // "42501 append_only").
    const granted = `grant truncate on platform.odometer_readings, platform.inspections to service_role; set local role service_role;`;
    for (const before of ["", granted]) {
      expect(tried(`truncate platform.odometer_readings`, before)).toBe(
        "0A000 cannot truncate a table referenced in a foreign key constraint",
      );
      expect(
        tried(`truncate platform.odometer_readings cascade`, before),
      ).toBe("P0001 odometer_readings_append_only");
    }
  });

  it("a truncate that reaches the log through another table's cascade is refused too", () => {
    expect(
      tried(
        `truncate platform.maintenance_jobs cascade`,
        `perform set_config('lock_timeout', '5s', true);`,
      ),
    ).toBe("P0001 odometer_readings_append_only");
  });

  it("deleting a vehicle still takes all its readings: typed, corrected and a job's, with its job, the job's cost, task rows and schedule rows", async () => {
    const gone = await addUnit(shop, modelId, { current_odometer_km: 500 });
    await reading(shop.id, gone, 900);
    await reading(shop.id, gone, 800, { confirm: true });
    await ok(setLastDone(service, shop.id, gone, tasks.oil, "2026-03-01", 600));
    await ok(
      saveSchedule(service, shop.id, {
        unit_id: gone,
        tasks: [{ task_id: tasks.oil, enabled: true, every_km: 3000 }],
      }),
    );
    const job = ownerJob(gone);
    asOwner(`
      insert into platform.maintenance_job_tasks (tenant_id, job_id, unit_id, task_id)
      values ('${shop.id}', '${job}', '${gone}', '${tasks.belt}');
      insert into platform.maintenance_job_costs (tenant_id, job_id, currency, parts_cost)
      values ('${shop.id}', '${job}', '${shop.currency}', 65000);
      begin;
      select set_config('request.jwt.claims', '{"role":"service_role"}', true);
      select platform_private.write_odometer(
        '${shop.id}', '${gone}', 950, 'service', null, '${job}', null, false, null);
      commit;`);
    const left = () =>
      sqlValue(`
        select (select count(*) from platform.odometer_readings where unit_id = '${gone}')
          || ' readings, ' || (select count(*) from platform.maintenance_jobs where unit_id = '${gone}')
          || ' jobs, ' || (select count(*) from platform.maintenance_job_tasks where unit_id = '${gone}')
          || ' job tasks, ' || (select count(*) from platform.service_schedules where unit_id = '${gone}')
          || ' schedules, ' || (select count(*) from platform.maintenance_job_costs where job_id = '${job}')
          || ' costs';`);
    expect(left()).toBe(
      "4 readings, 2 jobs, 2 job tasks, 1 schedules, 1 costs",
    );
    const { data, error } = await shop.members.owner.db
      .from("units")
      .delete()
      .eq("id", gone)
      .select("id");
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    expect(left()).toBe(
      "0 readings, 0 jobs, 0 job tasks, 0 schedules, 0 costs",
    );
  });

  it("deleting a shop takes everything: its tasks, schedules, jobs, costs, task rows and readings", async () => {
    const leaving = await createTenant("care-tables-gone");
    const model = await addModel(leaving);
    const vehicle = await addUnit(leaving, model, { current_odometer_km: 500 });
    const theirTasks = await builtInTasks(leaving);
    await reading(leaving.id, vehicle, 900);
    await ok(
      saveSchedule(service, leaving.id, {
        product_id: model,
        tasks: [{ task_id: theirTasks.oil, enabled: true, every_km: 3000 }],
      }),
    );
    await ok(
      setLastDone(
        service,
        leaving.id,
        vehicle,
        theirTasks.oil,
        "2026-03-01",
        600,
      ),
    );
    ownerLastDone(
      leaving.id,
      vehicle,
      theirTasks.belt,
      "2026-03-02",
      700,
      false,
    );
    asOwner(`
      begin;
      select set_config('request.jwt.claims', '{"role":"service_role"}', true);
      select platform_private.write_odometer(
        '${leaving.id}', '${vehicle}', 950, 'service', null,
        (select id from platform.maintenance_jobs where unit_id = '${vehicle}' and not is_history),
        null, false, null);
      insert into platform.maintenance_job_costs (tenant_id, job_id, currency, labour_cost)
      select tenant_id, id, '${leaving.currency}', 20000 from platform.maintenance_jobs
      where unit_id = '${vehicle}' and not is_history;
      commit;`);
    const costs = () =>
      sqlValue(
        `select count(*) from platform.maintenance_job_costs where tenant_id = '${leaving.id}';`,
      );
    expect(costs()).toBe("1");
    expect(careCounts(leaving.id)).toBe(
      "8 tasks, 1 schedules, 2 jobs, 2 job tasks, 3 readings",
    );
    await deleteTenant(leaving);
    expect(careCounts(leaving.id)).toBe(
      "0 tasks, 0 schedules, 0 jobs, 0 job tasks, 0 readings",
    );
    expect(costs()).toBe("0");
  });
});

describe("the shop's two default warnings: the table's own rules, under the function's", () => {
  it("km is 0 or more; days are 0 to 3,660", () => {
    const set = (column: string, value: number) =>
      tried(
        `update platform.tenants set ${column} = ${value} where id = '${shop.id}'`,
      );
    expect(set("service_warn_km", -0.1)).toMatch(
      /\[tenants_service_warn_km_check\]$/,
    );
    expect(set("service_warn_km", 0)).toBe("passed");
    expect(set("service_warn_days", -1)).toMatch(
      /\[tenants_service_warn_days_check\]$/,
    );
    expect(set("service_warn_days", 3661)).toMatch(
      /\[tenants_service_warn_days_check\]$/,
    );
    expect(set("service_warn_days", 3660)).toBe("passed");
  });
});

describe("each of the five tables goes with its shop", () => {
  it("each has its own key to the shop, and the key deletes with it", () => {
    expect(
      sqlValue(`
        select string_agg(c.conrelid::regclass::text || ' ' || c.conname || ' ' || c.confdeltype::text,
          ', ' order by c.conrelid::regclass::text)
        from pg_constraint c
        where c.contype = 'f' and c.confrelid = 'platform.tenants'::regclass
          and c.conrelid in (
            'platform.service_tasks'::regclass, 'platform.service_schedules'::regclass,
            'platform.maintenance_jobs'::regclass, 'platform.maintenance_job_tasks'::regclass,
            'platform.maintenance_job_costs'::regclass)
          and c.conname not like '%_currency_fkey';`),
    ).toBe(
      "platform.maintenance_job_costs maintenance_job_costs_tenant_id_fkey c, " +
        "platform.maintenance_job_tasks maintenance_job_tasks_tenant_id_fkey c, " +
        "platform.maintenance_jobs maintenance_jobs_tenant_id_fkey c, " +
        "platform.service_schedules service_schedules_tenant_id_fkey c, " +
        "platform.service_tasks service_tasks_tenant_id_fkey c",
    );
  });
});

describe("the migration's own locks", () => {
  it("the opening block takes every lock at its strongest mode: tenants first, odometer_readings in access exclusive mode after units, and no lock table anywhere after it", () => {
    const text = readFileSync(MIGRATION, "utf8");
    const code = text.replace(/--[^\n]*/g, "");
    const opening = /do \$\$\s*begin([\s\S]*?)end\s*\$\$;/.exec(code);
    expect(opening).not.toBeNull();
    const statements = opening![1]!
      .split(";")
      .map((s) => s.trim().replace(/\s+/g, " "))
      .filter(Boolean);
    expect(statements).toEqual([
      "perform set_config('lock_timeout', '3s', true)",
      "lock table platform.tenants in access exclusive mode",
      "lock table platform.units in share row exclusive mode",
      "lock table platform.odometer_readings in access exclusive mode",
      "lock table platform.products in share row exclusive mode",
      "lock table platform.unit_blocks in share row exclusive mode",
      "lock table platform.users in share row exclusive mode",
    ]);
    const rest = code.slice(opening!.index + opening![0].length);
    expect(/\block\s+table\b/i.test(rest)).toBe(false);
    expect(/\bset\s+local\b/i.test(code)).toBe(false);
  });
});

describe("what this migration leaves as it was (pins that can't be red)", () => {
  it("the odometer's writer, its two callers, the guards, and the functions fleet care 5 re-creates (5a's two as 5a left them)", () => {
    const rows = sqlValue(`
      select string_agg(p.oid::regprocedure || ' ' || md5(p.prosrc), E'\\n' order by p.oid::regprocedure::text)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname = 'platform' and p.proname in (
               'create_tenant', 'pickup_blockers', 'pick_up', 'save_staff_permissions',
               'record_odometer', 'move_unit'))
         or (n.nspname = 'platform_private' and p.proname in (
               'staff_may', 'odometer_readings_guard', 'units_first_reading',
               'write_odometer', 'units_guard'));`)
      .split("\n")
      .sort();
    expect(rows).toEqual([
      "platform.create_tenant(text,text,text,text,text,text,uuid) d8448a5adf202b970974c98da7d19d7b",
      "platform.move_unit(uuid,uuid,uuid,uuid,integer,timestamp with time zone,jsonb) afdffcbf3fed4a19d30efedc2c0ac161",
      "platform.pick_up(uuid,uuid,jsonb) 9fb15585f8e5cb5318ae90db811d9b52",
      "platform.pickup_blockers(uuid,uuid,uuid[]) 2ce2bb0a41e18bff35033c136bcf3b82",
      "platform.record_odometer(uuid,uuid,numeric,timestamp with time zone,boolean,text) c4126d506550b5069bf0a98423af9301",
      "platform.save_staff_permissions(uuid,jsonb) b5d9ef7c32881910c18748a3a92f43e0",
      "platform_private.odometer_readings_guard() 7f16fd7c5942c950315a1f80809531ac",
      "platform_private.staff_may(uuid,text) f3b0efe50d6f20f0c94b75e13bad4f8e",
      "platform_private.units_first_reading() 760df2ced41960607e7932c780aafe91",
      "platform_private.units_guard() f6b5e2bac4e6a31318e0fd774252ffb5",
      "platform_private.write_odometer(uuid,uuid,numeric,text,timestamp with time zone,uuid,uuid,boolean,text) c3593640775d4468e17a062776ac3494",
    ]);
  });
});
