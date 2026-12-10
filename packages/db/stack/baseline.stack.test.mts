// The baseline on the new stack (neon-move-plan.md §8a.2, row 2d): the runner
// loads it into an empty database and records every superseded migration as
// applied; the schema, the reference rows and the grants then equal the
// Supabase replay's (packages/db/baseline/replay-snapshot.json, made by
// make.mts from the same replay as the baseline), apart from the allow-list.
// The runner gets the baseline and only the migrations it supersedes, so a
// migration added later never changes what is compared here (the types and
// PostgREST tests run every file).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  DEFAULT_PRIVILEGES_LEFT_OUT,
  PRINTED_DIFFERENTLY,
} from "../baseline/allow-list.mts";
import {
  EVERY_SCHEMA,
  newObjectProbe,
  otherGrantees,
  snapshot,
  type DefaultPrivilege,
  type Snapshot,
} from "../baseline/catalog.mts";
import { readBaseline, readFolder } from "../migrate/files.mts";
import {
  bootstrappedDatabase,
  migrateBaselineOnly,
  query,
  REPO,
  runnerRole,
  targetName,
  withClient,
} from "./helpers.mts";

type ReplaySnapshot = Snapshot & {
  reference: { table: string; columns: string[]; generated: string[] }[];
  newObjects: string[];
};
const REPLAY: ReplaySnapshot = JSON.parse(
  readFileSync(
    join(import.meta.dirname, "../baseline/replay-snapshot.json"),
    "utf8",
  ),
);

/**
 * Grants that may differ from the replay, each with its reason. Empty in PR
 * 2d: point 7's Neon-only grants (the 14 price-writing functions, revoked
 * from authenticated and granted to platform_server) join it in PR 2f.
 */
const GRANT_DIFFERENCES: {
  line: string;
  side: "replay" | "stack";
  why: string;
}[] = [];

let db: { name: string; url: string };
let loaded: Snapshot;

beforeAll(async () => {
  db = await bootstrappedDatabase();
  const first = await migrateBaselineOnly(db.url);
  expect(first.baselineLoaded).toBe(true);
  loaded = await snapshot(
    db.url,
    REPLAY.reference.map((r) => ({ table: r.table, columns: r.columns })),
  );
}, 120_000);

describe("the runner and the baseline", () => {
  it("loads it into an empty database, records all 91 as applied and the target, and a second run applies nothing", async () => {
    const history = await query<{
      version: string;
      via: string;
      checksum: string;
    }>(
      db.url,
      "select version, via, checksum from migration_history.applied order by version",
    );
    const files = new Map(
      readFolder(join(REPO, "supabase/migrations"), "migrations").map((f) => [
        f.version,
        f.checksum,
      ]),
    );
    const baseline = readBaseline(join(REPO, "supabase/baseline"))!;
    expect(baseline.superseded).toHaveLength(91);
    expect(history).toHaveLength(91);
    expect(history.map((h) => [h.version, h.via, h.checksum])).toEqual(
      baseline.superseded.map((f) => [f.version, "baseline", f.checksum]),
    );
    // Each is the repository's file, byte for byte.
    for (const f of baseline.superseded)
      expect(files.get(f.version), f.version).toBe(f.checksum);
    expect(
      await query(db.url, "select checksum from migration_history.baseline"),
    ).toEqual([{ checksum: baseline.checksum }]);
    expect(
      await query(db.url, "select name from migration_history.target"),
    ).toEqual([{ name: targetName() }]);
    const again = await migrateBaselineOnly(db.url);
    expect([again.baselineLoaded, again.applied, again.refreshed]).toEqual([
      false,
      [],
      true,
    ]);
  });
});

describe("the schema equals the Supabase replay's", () => {
  it("every function in public, platform and platform_private: md5(prosrc), and the whole definition", () => {
    expect(Object.keys(loaded.functions).sort()).toEqual(
      Object.keys(REPLAY.functions).sort(),
    );
    const prosrc = (s: Snapshot) =>
      Object.fromEntries(
        Object.entries(s.functions).map(([k, v]) => [k, v.prosrc]),
      );
    expect(prosrc(loaded)).toEqual(prosrc(REPLAY));
    const def = (s: Snapshot) =>
      Object.fromEntries(
        Object.entries(s.functions).map(([k, v]) => [k, v.definition]),
      );
    expect(def(loaded)).toEqual(def(REPLAY));
    expect(Object.keys(loaded.functions)).toHaveLength(330);
  });

  it("tables, views and sequences: columns, defaults, constraints, indexes, policies, triggers and RLS flags", () => {
    expect(Object.keys(loaded.relations).sort()).toEqual(
      Object.keys(REPLAY.relations).sort(),
    );
    for (const k of Object.keys(REPLAY.relations)) {
      const expected = REPLAY.relations[k]
        .map(
          (l) =>
            PRINTED_DIFFERENTLY.find((d) => d.relation === k && d.replay === l)
              ?.stack ?? l,
        )
        .sort();
      expect(loaded.relations[k], k).toEqual(expected);
    }
    // Each named difference is still real: the replay prints it one way and
    // the stack the other.
    for (const d of PRINTED_DIFFERENTLY) {
      expect(REPLAY.relations[d.relation]).toContain(d.replay);
      expect(loaded.relations[d.relation]).toContain(d.stack);
    }
  });

  it("enums, domains and composite types", () => {
    expect(loaded.types).toEqual(REPLAY.types);
  });

  it("the disabled-user guard and its five triggers are there; the four feeder triggers are not (no auth schema)", () => {
    expect(
      loaded.functions["platform_private.refuse_disabled_user()"],
    ).toBeDefined();
    const triggers = Object.entries(loaded.relations).flatMap(([t, lines]) =>
      lines
        .filter((l) =>
          l.includes(
            "EXECUTE FUNCTION platform_private.refuse_disabled_user()",
          ),
        )
        .map((l) => `${t} ${/BEFORE (INSERT|UPDATE)/.exec(l)![1]}`),
    );
    expect(triggers.sort()).toEqual([
      "platform.memberships INSERT",
      "public.bookings INSERT",
      "public.profiles UPDATE",
      "public.reviews INSERT",
      "public.shop_members INSERT",
    ]);
    expect(loaded.relations["platform.users"]).toBeDefined();
    // The feeder triggers' functions stay, with no trigger.
    for (const f of [
      "public.handle_new_user()",
      "public.handle_user_email_change()",
      "public.handle_line_identity()",
      "platform_private.handle_auth_user_deleted()",
    ])
      expect(loaded.functions[f], f).toBeDefined();
  });

  it("the reference rows: the same rows in each table", () => {
    expect(loaded.rows).toEqual(REPLAY.rows);
    expect(
      Object.fromEntries(
        Object.entries(loaded.rows).map(([t, r]) => [t, r.count]),
      ),
    ).toEqual({
      "public.ranking_settings": 1,
      "public.stations": 182,
      "public.vehicle_types": 5,
    });
  });
});

describe("the grants snapshot: anon, authenticated, service_role, platform_server and PUBLIC", () => {
  it("equal the replay's, apart from the named differences", () => {
    const allowed = (side: "replay" | "stack") =>
      new Set(
        GRANT_DIFFERENCES.filter((d) => d.side === side).map((d) => d.line),
      );
    const onlyReplay = REPLAY.grants.filter(
      (g) => !loaded.grants.includes(g) && !allowed("replay").has(g),
    );
    const onlyStack = loaded.grants.filter(
      (g) => !REPLAY.grants.includes(g) && !allowed("stack").has(g),
    );
    expect({ onlyReplay, onlyStack }).toEqual({
      onlyReplay: [],
      onlyStack: [],
    });
  });

  it("EXECUTE on functions, PUBLIC included, role by role (a missing revoke is a hole)", () => {
    for (const who of [
      "PUBLIC",
      "anon",
      "authenticated",
      "service_role",
      "platform_server",
    ]) {
      const pick = (s: Snapshot) =>
        s.grants.filter((g) => g.startsWith(`${who} | function | `)).sort();
      expect(pick(loaded), who).toEqual(pick(REPLAY));
    }
  });

  it("platform_server has nothing yet: its EXECUTE grants come with PR 2f's Neon-only step", () => {
    expect(
      loaded.grants.filter((g) => g.startsWith("platform_server |")),
    ).toEqual([]);
  });

  it("the 14 price-writing functions are still executable by authenticated (the revoke is PR 2f, Neon-only)", () => {
    const fourteen = [
      "create_order",
      "hold_order",
      "reserve_order",
      "save_order",
      "add_to_order",
      "change_rental_dates",
      "cancel_rental",
      "return_rental",
      "extend_rental",
      "swap_rental_unit",
      "return_early",
      "edit_return_time",
      "change_late_charge",
      "swap_order_coupon",
    ];
    for (const f of fourteen) {
      const lines = loaded.grants.filter((g) =>
        g.startsWith(`authenticated | function | platform.${f}(`),
      );
      expect(lines, f).toContainEqual(expect.stringMatching(/\| EXECUTE$/));
    }
  });
});

describe("no right to any other role (Fable's F1 on PR 166)", () => {
  it("no grant and no default privilege, in any schema or none, gives a right to a role outside the five, the owner and neon_superuser", async () => {
    expect(await otherGrantees(db.url)).toEqual([]);
  });

  it("the check sees such a grant, and a default privilege with no schema (a fresh database, no baseline)", async () => {
    const other = await bootstrappedDatabase();
    await query(
      other.url,
      `grant usage on schema extensions to authenticator;
       alter default privileges grant select on tables to authenticator;
       alter default privileges in schema public grant execute on functions to authenticator;`,
    );
    expect(await otherGrantees(other.url)).toEqual([
      `authenticator | default privileges ${EVERY_SCHEMA} r | ${runnerRole()} | SELECT`,
      `authenticator | default privileges public f | ${runnerRole()} | EXECUTE`,
      "authenticator | schema | extensions | USAGE",
    ]);
  });

  it("the snapshot reads default privileges with no schema: the new stack has none", () => {
    expect(
      loaded.defaultPrivileges.filter((d) => d.schema === EVERY_SCHEMA),
    ).toEqual([]);
    // Only the new stack's half. replay-snapshot.json was made before the
    // catalog query read default privileges with no schema (F1, PR 2e), so
    // it can hold no such entry whatever the replay has: a check of it would
    // prove nothing. It is not edited by hand; it gains them the next time
    // the snapshot is made from a replay.
  });
});

describe("default privileges: new objects behave as on Supabase", () => {
  // Compared without the owner's name: postgres on the replay and locally,
  // the owner role on Neon, whichever role runs the runner.
  const unowned = (d: DefaultPrivilege) => ({
    schema: d.schema,
    type: d.type,
    acl: d.acl,
  });

  /** The same entries in one fixed order (by their JSON, code unit order). */
  const bySet = <T,>(xs: T[]): T[] =>
    [...xs].sort((a, b) => {
      const [x, y] = [JSON.stringify(a), JSON.stringify(b)];
      return x < y ? -1 : x > y ? 1 : 0;
    });

  it("the default-privilege entries of the three schemas equal the replay's, apart from the six named", () => {
    const leftOut = (d: DefaultPrivilege) =>
      DEFAULT_PRIVILEGES_LEFT_OUT.some(
        (x) =>
          x.schema === d.schema && x.type === d.type && x.owner === d.owner,
      );
    // Each of the six is still on the replay.
    for (const x of DEFAULT_PRIVILEGES_LEFT_OUT)
      expect(
        REPLAY.defaultPrivileges.some(
          (d) =>
            d.schema === x.schema && d.type === x.type && d.owner === x.owner,
        ),
        JSON.stringify(x),
      ).toBe(true);
    // Compared as sets: the catalog's `order by` follows the database's
    // collation (the replay's en_US against the stack's C.UTF-8, PR 2e).
    expect(bySet(loaded.defaultPrivileges.map(unowned))).toEqual(
      bySet(REPLAY.defaultPrivileges.filter((d) => !leftOut(d)).map(unowned)),
    );
    // And they belong to the role that ran the runner.
    for (const d of loaded.defaultPrivileges) expect(d.owner).toBe(runnerRole());
  });

  it("a new table, sequence and function, made by the runner's role in public and platform, get what they get on the replay", async () => {
    // As a set, for the same reason (the probe's `order by s, k, r`).
    expect(bySet(await newObjectProbe(db.url))).toEqual(bySet(REPLAY.newObjects));
  });

  it("in platform, service_role may use a new table, sequence and function", async () => {
    const probe = await newObjectProbe(db.url);
    expect(probe).toEqual(
      expect.arrayContaining([
        "platform table service_role select:true insert:true update:true delete:true",
        "platform sequence service_role usage:true select:true update:true",
        "platform function service_role execute:true",
      ]),
    );
  });

  it("a new table or sequence in public or platform is closed to anon and authenticated (and PUBLIC)", async () => {
    const probe = await newObjectProbe(db.url);
    for (const s of ["public", "platform"]) {
      for (const r of ["anon", "authenticated"]) {
        expect(probe).toContain(
          `${s} table ${r} select:false insert:false update:false delete:false`,
        );
        expect(probe).toContain(
          `${s} sequence ${r} usage:false select:false update:false`,
        );
      }
      expect(probe).toContain(`${s} table PUBLIC privileges:none`);
      expect(probe).toContain(`${s} sequence PUBLIC privileges:none`);
    }
  });

  it("a new function is executable by PUBLIC in both schemas, as on the replay: every function revokes it by name", async () => {
    const probe = await newObjectProbe(db.url);
    for (const s of ["public", "platform"]) {
      expect(REPLAY.newObjects).toContain(
        `${s} function PUBLIC privileges:EXECUTE`,
      );
      expect(probe).toContain(`${s} function PUBLIC privileges:EXECUTE`);
    }
  });

  it("platform_server gets no table or sequence by default", async () => {
    const rows = await withClient(db.url, async (c) => {
      await c.query("begin");
      try {
        await c.query(
          "create table platform.zz_ps_probe (id serial primary key)",
        );
        return (
          await c.query<{ line: string }>(
            `select pg_catalog.has_table_privilege('platform_server', 'platform.zz_ps_probe', 'select, insert, update, delete')
                      || ' ' || pg_catalog.has_sequence_privilege('platform_server', 'platform.zz_ps_probe_id_seq', 'usage, select, update') as line`,
          )
        ).rows;
      } finally {
        await c.query("rollback");
      }
    });
    expect(rows).toEqual([{ line: "false false" }]);
  });
});
