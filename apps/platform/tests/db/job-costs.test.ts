/**
 * Fleet care 5a: what a maintenance job cost, and who sees it (migration
 * 20270101002100_platform_job_costs; issue 337).
 *
 *  - Owner, manager and mechanic read a job's costs; staff only with the
 *    shop's setting on (off by default); a driver never; nobody while the
 *    shop does not track costs, and then the saved costs are kept.
 *  - The table's own rules, for the database's owner too, and the amounts as
 *    first sent, which fleet care 5b compares a repeated call with.
 *  - A cost, hidden or not, fixes the shop's currency.
 *
 * Nothing writes a cost yet (5b's job functions will), so the rows here are
 * written as the database's owner. Three shops: Bangkok in baht, New York in
 * dollars, Saigon in dong. No booking, so no days of its own.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { roles, type Role } from "@/lib/roles";
import { isCurrencyLocked } from "@/lib/tenant-settings";
import {
  createTenant,
  createUser,
  deleteTenant,
  deleteUser,
  sql,
  sqlAs,
  sqlValue,
  type Db,
  type TestTenant,
  type TestUser,
} from "./helpers";
import {
  addModel,
  addUnit,
  asOwner,
  BANGKOK_SHOP,
  NO_SUCH,
  service,
  tried,
} from "./fleet-care";

const NEW_YORK_SHOP = {
  country: "US",
  currency: "USD",
  locale: "en-US",
  timezone: "America/New_York",
};
const SAIGON_SHOP = {
  country: "VN",
  currency: "VND",
  locale: "vi-VN",
  timezone: "Asia/Ho_Chi_Minh",
};

let bangkok: TestTenant;
let newYork: TestTenant;
let saigon: TestTenant;
let stranger: TestUser;
const unitOf = new Map<string, string>();
const jobOf = new Map<string, string>();

const MIGRATION = readFileSync(
  fileURLToPath(
    new URL(
      "../../../../supabase/migrations/20270101002100_platform_job_costs.sql",
      import.meta.url,
    ),
  ),
  "utf8",
);

/** An open job of the shop's vehicle, written as the database's owner. */
const ownerJob = (shop: TestTenant, unit = unitOf.get(shop.id)!) =>
  asOwner(
    `insert into platform.maintenance_jobs (tenant_id, unit_id) values ('${shop.id}', '${unit}') returning id;`,
  ).split("\n")[0]!;

const costRow = (
  shop: TestTenant,
  job: string,
  columns: Record<string, string | number>,
) => {
  const all: Record<string, string | number> = {
    job_id: `'${job}'`,
    tenant_id: `'${shop.id}'`,
    currency: `'${shop.currency}'`,
    ...columns,
  };
  return `insert into platform.maintenance_job_costs (${Object.keys(all).join(", ")}) values (${Object.values(all).join(", ")})`;
};

/** The shop's settings, as the database's owner. */
const settings = (shop: TestTenant, tracked: boolean, staff: boolean) =>
  asOwner(
    `update platform.tenants set track_maintenance_costs = ${tracked}, staff_can_see_job_costs = ${staff} where id = '${shop.id}';`,
  );

const costsSeen = async (db: Db) => {
  const { data, error } = await db
    .from("maintenance_job_costs")
    .select("tenant_id, currency, parts_cost, labour_cost");
  expect(error).toBeNull();
  return data;
};

/** job_cost_tenant_ids() as that user is answered. */
const shopsOf = (userId: string) => {
  const { out, failed } = sqlAs(
    userId,
    `select 'ids:' || coalesce(array_to_string(platform_private.job_cost_tenant_ids(), ','), 'NULL');`,
  );
  expect(failed).toBe("");
  const ids = /ids:(.*)/.exec(out)![1]!.trim();
  return ids === "" ? [] : ids.split(",").sort();
};

beforeAll(async () => {
  [bangkok, newYork, saigon, stranger] = await Promise.all([
    createTenant("job-costs-th", BANGKOK_SHOP),
    createTenant("job-costs-us", NEW_YORK_SHOP),
    createTenant("job-costs-vn", SAIGON_SHOP),
    createUser("job-costs-stranger"),
  ]);
  for (const [shop, parts, labour] of [
    [bangkok, 65_000, 20_000], // ฿650.00 and ฿200.00
    [newYork, 4_599, null], // $45.99, no labour
    [saigon, 120_000, 50_000], // ₫120,000 and ₫50,000
  ] as const) {
    unitOf.set(shop.id, await addUnit(shop, await addModel(shop)));
    const job = ownerJob(shop);
    jobOf.set(shop.id, job);
    asOwner(
      `${costRow(shop, job, { parts_cost: parts, labour_cost: labour ?? "null", first_parts_cost: parts })};`,
    );
  }
}, 120_000);

afterAll(async () => {
  await Promise.all([
    deleteTenant(bangkok),
    deleteTenant(newYork),
    deleteTenant(saigon),
    deleteUser(stranger),
  ]);
});

describe("who sees a job's costs", () => {
  it("a new shop does not track costs, and would keep them from staff", () => {
    expect(
      sqlValue(
        `select string_agg(track_maintenance_costs || ' ' || staff_can_see_job_costs, ', ') from platform.tenants where id in ('${bangkok.id}', '${newYork.id}', '${saigon.id}');`,
      ),
    ).toBe("false false, false false, false false");
  });

  const cases: [boolean, boolean, Role[]][] = [
    [true, false, ["owner", "manager", "mechanic"]],
    [true, true, ["owner", "manager", "staff", "mechanic"]],
    [false, false, []],
    [false, true, []],
  ];
  it.each(cases)(
    "costs tracked %s, the staff setting %s: %j read them, nobody else",
    async (tracked, staff, who) => {
      settings(bangkok, tracked, staff);
      try {
        for (const role of roles) {
          const sees = who.includes(role);
          const member = bangkok.members[role];
          expect(await costsSeen(member.db), role).toEqual(
            sees
              ? [
                  {
                    tenant_id: bangkok.id,
                    currency: "THB",
                    parts_cost: 65_000,
                    labour_cost: 20_000,
                  },
                ]
              : [],
          );
          expect(shopsOf(member.id), role).toEqual(sees ? [bangkok.id] : []);
          // The rule in the writers' own words: care_roles('cost'), or staff
          // by staff_may(), while costs are tracked.
          const { out, failed } = sqlAs(
            member.id,
            `select 'may:' || (t.track_maintenance_costs and (
               platform_private.my_role(t.id) = any (platform_private.care_roles('cost'))
               or platform_private.staff_may(t.id, 'see_job_costs')))
             from platform.tenants t where t.id = '${bangkok.id}';`,
          );
          expect(failed).toBe("");
          expect(out, role).toContain(`may:${sees}`);
        }
        for (const user of [stranger, newYork.members.owner])
          expect(shopsOf(user.id)).not.toContain(bangkok.id);
        // Hidden is not gone.
        expect(
          sqlValue(
            `select parts_cost || ' ' || labour_cost from platform.maintenance_job_costs where job_id = '${jobOf.get(bangkok.id)}';`,
          ),
        ).toBe("65000 20000");
      } finally {
        settings(bangkok, true, false);
      }
    },
  );

  it("each shop's owner sees their own amounts, in their own currency, and no other shop's", async () => {
    for (const shop of [newYork, saigon]) settings(shop, true, false);
    expect(await costsSeen(newYork.members.owner.db)).toEqual([
      {
        tenant_id: newYork.id,
        currency: "USD",
        parts_cost: 4_599,
        labour_cost: null,
      },
    ]);
    expect(await costsSeen(saigon.members.owner.db)).toEqual([
      {
        tenant_id: saigon.id,
        currency: "VND",
        parts_cost: 120_000,
        labour_cost: 50_000,
      },
    ]);
    expect(await costsSeen(stranger.db)).toEqual([]);
  });

  it("the answer is per shop: staff of two shops, one with the setting on, get that one", () => {
    const user = bangkok.members.staff.id;
    asOwner(
      `insert into platform.memberships (tenant_id, user_id, role) values ('${saigon.id}', '${user}', 'staff');`,
    );
    settings(saigon, true, true);
    try {
      expect(shopsOf(user)).toEqual([saigon.id]);
      settings(bangkok, true, true);
      expect(shopsOf(user)).toEqual([bangkok.id, saigon.id].sort());
    } finally {
      settings(bangkok, true, false);
      settings(saigon, true, false);
      asOwner(
        `delete from platform.memberships where tenant_id = '${saigon.id}' and user_id = '${user}';`,
      );
    }
  });

  it("with nobody signed in the answer is empty, not null", () => {
    expect(
      sqlValue(
        `select coalesce(array_length(platform_private.job_cost_tenant_ids(), 1), 0) || ' ' || (platform_private.job_cost_tenant_ids() is null);`,
      ),
    ).toBe("0 false");
  });

  it("care_roles('nonsense') is '{}', not null", () => {
    expect(
      sqlValue(
        `select (platform_private.care_roles('nonsense') = '{}') || ' ' || (platform_private.care_roles(null) = '{}');`,
      ),
    ).toBe("true true");
  });

  it("the amounts in the audit log are for owners and managers, whatever the setting", async () => {
    settings(bangkok, true, true);
    try {
      for (const role of roles) {
        const { data, error } = await bangkok.members[role].db
          .from("audit_events")
          .select("action, entity_id, after")
          .eq("entity", "maintenance_job_costs");
        expect(error, role).toBeNull();
        if (role === "owner" || role === "manager") {
          expect(data, role).toHaveLength(1);
          expect(data![0], role).toMatchObject({
            action: "insert",
            entity_id: jobOf.get(bangkok.id),
            after: { parts_cost: 65_000 },
          });
        } else expect(data, role).toEqual([]);
      }
    } finally {
      settings(bangkok, true, false);
    }
  });
});

describe("maintenance_job_costs: its own rules, for the database's owner too", () => {
  let job: string;
  beforeAll(() => {
    job = ownerJob(bangkok);
  });

  it("each amount is 0 or more, and at least one of the four is given", () => {
    for (const column of [
      "parts_cost",
      "labour_cost",
      "first_parts_cost",
      "first_labour_cost",
    ]) {
      expect(tried(costRow(bangkok, job, { [column]: 0 })), column).toBe(
        "passed",
      );
      expect(tried(costRow(bangkok, job, { [column]: -1 })), column).toMatch(
        new RegExp(`^23514 .*\\[maintenance_job_costs_${column}\\]$`),
      );
    }
    expect(tried(costRow(bangkok, job, {}))).toMatch(
      /^23514 .*\[maintenance_job_costs_an_amount\]$/,
    );
  });

  it("one row a job; a job there is, of the same shop; the shop's own currency", () => {
    expect(
      tried(
        costRow(bangkok, job, { parts_cost: 1 }),
        `${costRow(bangkok, job, { parts_cost: 1 })};`,
      ),
    ).toMatch(/^23505 .*\[maintenance_job_costs_pkey\]$/);
    for (const wrong of [NO_SUCH, ownerJob(newYork)])
      expect(tried(costRow(bangkok, wrong, { parts_cost: 1 }))).toMatch(
        /^23503 .*\[maintenance_job_costs_job_fkey\]$/,
      );
    expect(
      tried(costRow(bangkok, job, { parts_cost: 1, currency: "'USD'" })),
    ).toMatch(/^23503 .*\[maintenance_job_costs_currency_fkey\]$/);
  });

  it("a cost's job, shop and first amounts never change; its amounts do, and the audit log has the change", () => {
    const mine = jobOf.get(bangkok.id)!;
    for (const change of [
      `job_id = '${job}'`,
      `tenant_id = '${newYork.id}'`,
      "first_parts_cost = 1",
      "first_parts_cost = null",
      "first_labour_cost = 1",
    ])
      expect(
        tried(
          `update platform.maintenance_job_costs set ${change} where job_id = '${mine}'`,
        ),
        change,
      ).toBe("P0001 maintenance_job_cost_fixed");
    const { out, failed } = sql(`
      begin;
      update platform.maintenance_job_costs set labour_cost = 25000 where job_id = '${mine}';
      select 'audit:' || (before ->> 'labour_cost') || ' to ' || (after ->> 'labour_cost') || ' first ' || (c.first_parts_cost)
        from platform.audit_events e join platform.maintenance_job_costs c on c.job_id::text = e.entity_id
        where e.entity = 'maintenance_job_costs' and e.action = 'update' and e.entity_id = '${mine}';
      rollback;`);
    expect(failed).toBe("");
    expect(out).toContain("audit:20000 to 25000 first 65000");
  });

  it("the amounts as first sent outlive the amounts: both can be taken away, and the row still says what the first save sent", () => {
    const mine = jobOf.get(bangkok.id)!;
    expect(
      tried(
        `update platform.maintenance_job_costs set parts_cost = null, labour_cost = null where job_id = '${mine}'`,
      ),
    ).toBe("passed");
    // The New York row was sent no labour: its first save's answer to that is null.
    expect(
      sqlValue(
        `select first_parts_cost || ' ' || coalesce(first_labour_cost::text, 'none') from platform.maintenance_job_costs where job_id = '${jobOf.get(newYork.id)}';`,
      ),
    ).toBe("4599 none");
    // Never on the job's row.
    expect(
      sqlValue(
        `select count(*) from pg_attribute where attrelid = 'platform.maintenance_jobs'::regclass and attname ~ 'cost|amount|sent' and not attisdropped;`,
      ),
    ).toBe("0");
  });

  it("its comments say what the first amounts are, and that both amounts null means no cost", () => {
    expect(
      sqlValue(
        `select string_agg(attname || ': ' || col_description(attrelid, attnum), E'\\n' order by attnum) from pg_attribute where attrelid = 'platform.maintenance_job_costs'::regclass and attname like 'first_%';`,
      ).split("\n"),
    ).toEqual(
      ["first_parts_cost", "first_labour_cost"].map(
        (column) =>
          `${column}: The amounts sent by the call that made the job. Written once, by open_job() and log_job()`,
      ),
    );
    expect(
      sqlValue(
        `select obj_description('platform.maintenance_job_costs'::regclass);`,
      ),
    ).toContain(
      'Both current amounts null means "no cost"; such a row still keeps the shop\'s currency locked.',
    );
  });

  it("nobody writes it directly: the owner of the shop and the service role are refused (42501)", async () => {
    for (const db of [bangkok.members.owner.db, service]) {
      const row = {
        job_id: job,
        tenant_id: bangkok.id,
        currency: "THB",
        parts_cost: 1,
      };
      const table = () => db.from("maintenance_job_costs");
      const mine = jobOf.get(bangkok.id)!;
      expect((await table().insert(row)).error?.code).toBe("42501");
      expect(
        (await table().update({ parts_cost: 1 }).eq("job_id", mine)).error
          ?.code,
      ).toBe("42501");
      expect((await table().delete().eq("job_id", mine)).error?.code).toBe(
        "42501",
      );
    }
  });

  it("a cost goes with its job, its vehicle and its shop", async () => {
    const left = (id: string) =>
      sqlValue(
        `select count(*) from platform.maintenance_job_costs where job_id = '${id}';`,
      );
    const alone = ownerJob(bangkok);
    asOwner(`${costRow(bangkok, alone, { parts_cost: 1 })};`);
    asOwner(`delete from platform.maintenance_jobs where id = '${alone}';`);
    expect(left(alone)).toBe("0");

    const unit = await addUnit(bangkok, await addModel(bangkok));
    const withUnit = ownerJob(bangkok, unit);
    asOwner(`${costRow(bangkok, withUnit, { labour_cost: 1 })};`);
    expect(left(withUnit)).toBe("1");
    const gone = await bangkok.members.owner.db
      .from("units")
      .delete()
      .eq("id", unit);
    expect(gone.error).toBeNull();
    expect(left(withUnit)).toBe("0");

    const leaving = await createTenant("job-costs-gone", SAIGON_SHOP);
    const theirs = ownerJob(
      leaving,
      await addUnit(leaving, await addModel(leaving)),
    );
    asOwner(`${costRow(leaving, theirs, { parts_cost: 120_000 })};`);
    await deleteTenant(leaving);
    expect(left(theirs)).toBe("0");
  }, 60_000);
});

describe("a job's cost fixes the shop's currency", () => {
  it("currency_locked() is true once one is saved, hidden or not; the change is refused by the cost's own key, which the app knows", async () => {
    const shop = await createTenant("job-costs-currency", BANGKOK_SHOP);
    try {
      const locked = async () =>
        (
          await shop.members.owner.db.rpc("currency_locked", {
            p_tenant_id: shop.id,
          })
        ).data;
      const change = () =>
        shop.members.owner.db
          .from("tenants")
          .update({ currency: "USD" })
          .eq("id", shop.id)
          .select("id");
      const job = ownerJob(shop, await addUnit(shop, await addModel(shop)));
      expect(await locked()).toBe(false);
      asOwner(`${costRow(shop, job, { parts_cost: 65_000 })};`);
      expect(await locked()).toBe(true);
      settings(shop, false, false);
      expect(await locked()).toBe(true);
      const refused = await change();
      expect(refused.error?.code).toBe("23503");
      expect(refused.error?.message).toContain(
        "maintenance_job_costs_currency_fkey",
      );
      expect(isCurrencyLocked(refused.error!)).toBe(true);
      // Both amounts taken away: the row stays for its first amount, and so
      // does the lock.
      asOwner(
        `delete from platform.maintenance_job_costs where job_id = '${job}';
         ${costRow(shop, job, { parts_cost: 65_000, first_parts_cost: 65_000 })};
         update platform.maintenance_job_costs set parts_cost = null where job_id = '${job}';`,
      );
      expect(await locked()).toBe(true);
      expect((await change()).error?.message).toContain(
        "maintenance_job_costs_currency_fkey",
      );
      asOwner(
        `delete from platform.maintenance_job_costs where job_id = '${job}';`,
      );
      expect(await locked()).toBe(false);
      expect((await change()).error).toBeNull();
    } finally {
      await deleteTenant(shop);
    }
  }, 60_000);
});

describe("the migration", () => {
  const code = MIGRATION.replace(/--[^\n]*/g, "");

  it("takes its table locks once, at their strongest mode, in the opening block, the timeout first", () => {
    const opening = /do \$\$\s*begin([\s\S]*?)end\s*\$\$;/.exec(code)!;
    expect(
      opening[1]!
        .split(";")
        .map((s) => s.trim().replace(/\s+/g, " "))
        .filter(Boolean),
    ).toEqual([
      "perform set_config('lock_timeout', '3s', true)",
      "lock table platform.tenants in access exclusive mode",
      "lock table platform.maintenance_jobs in share row exclusive mode",
      "lock table platform.unit_renewals in share row exclusive mode",
      "lock table platform.notification_outbox in access exclusive mode",
    ]);
    const rest = code.slice(opening.index + opening[0].length);
    expect(/\block\s+table\b/i.test(rest)).toBe(false);
  });

  it("its guard stops a second run, naming a function it re-created; no pattern uses \\s, \\d or \\w", () => {
    const guard = /do \$guard\$[\s\S]*?\$guard\$;/.exec(MIGRATION)![0];
    expect(sql(guard).failed).toMatch(
      /platform_private\.staff_may\(uuid,text\) is not the body its latest migration left/,
    );
    expect(code).not.toMatch(/\\[sdw]/i);
  });

  it("the functions it must not touch are as they were (pins that can't be red)", () => {
    expect(
      sqlValue(`
        select string_agg(p.oid::regproc || ' ' || md5(p.prosrc), E'\\n' order by p.oid::regproc::text)
        from pg_proc p where p.oid in (
          'platform.record_renewal(uuid,jsonb)'::regprocedure,
          'platform.service_basis(uuid,uuid[])'::regprocedure,
          'platform.save_service_schedule(uuid,jsonb)'::regprocedure);`).split(
        "\n",
      ),
    ).toEqual([
      "platform.record_renewal 7b74242344c4992d2f01f119654d298d",
      "platform.save_service_schedule 3c05659e96e8fa02f84573bab9f20b98",
      "platform.service_basis f8bb29f7952170f3e5d476a3349e7786",
    ]);
  });
});
