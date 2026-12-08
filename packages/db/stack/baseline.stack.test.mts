// The baseline on the new stack (neon-move-plan.md §8a.2, row 2d): the runner
// loads it into an empty database and records every superseded migration as
// applied; the schema, the reference rows and the grants then equal the
// Supabase replay's (packages/db/baseline/replay-snapshot.json, made by
// make.mts from the same replay as the baseline), apart from the allow-list.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import { PRINTED_DIFFERENTLY } from "../baseline/allow-list.mts";
import { snapshot, type Snapshot } from "../baseline/catalog.mts";
import { readBaseline, readFolder } from "../migrate/files.mts";
import { bootstrappedDatabase, migrate, query, REPO } from "./helpers.mts";

type ReplaySnapshot = Snapshot & {
  reference: { table: string; columns: string[]; generated: string[] }[];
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
  const first = await migrate(db.url);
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
    const files = readFolder(join(REPO, "supabase/migrations"), "migrations");
    const baseline = readBaseline(join(REPO, "supabase/baseline"))!;
    expect(history).toHaveLength(91);
    expect(history.map((h) => [h.version, h.via, h.checksum])).toEqual(
      files.slice(0, 91).map((f) => [f.version, "baseline", f.checksum]),
    );
    expect(
      await query(db.url, "select checksum from migration_history.baseline"),
    ).toEqual([{ checksum: baseline.checksum }]);
    expect(
      await query(db.url, "select name from migration_history.target"),
    ).toEqual([{ name: "local" }]);
    const again = await migrate(db.url);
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
