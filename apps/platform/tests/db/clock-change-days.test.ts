/**
 * Issue 142 (Mark, 14 Dec 2026): platform_private.charged_days(), the SQL
 * twin of rentalDays(), on the nights the clocks change (migration
 * 20261226000100_platform_clock_change_days). A return is read on the
 * location's clock as the latest time that clock has shown since the pickup.
 *
 *  - the shared table (@mango/core/clock-change-days.cases): every row's
 *    count, and the same as rentalDays() gives;
 *  - minute-by-minute sweeps across each night: the same as rentalDays() for
 *    every return, and never fewer days for a later one;
 *  - the function as the migration leaves it: not a definer, stable, its
 *    settings, its owner alone may run it; and the migration's text.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CLOCK_CHANGE_CASES, CLOCK_CHANGE_NIGHTS } from "@mango/core/clock-change-days.cases";
import { rentalDays } from "@mango/core/rental-days";
import { beforeAll, describe, expect, it } from "vitest";
import { sqlValue } from "./helpers";

const MIGRATION = fileURLToPath(
  new URL(
    "../../../../supabase/migrations/20261226000100_platform_clock_change_days.sql",
    import.meta.url,
  ),
);

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const t = (d: Date) => d.toISOString();

function tsDays(start: Date, end: Date, zone: string, mode: "periods_24h" | "calendar_days"): string {
  try {
    return String(rentalDays(start, end, { timeZone: zone, rules: { dayCounting: mode } }));
  } catch {
    return "null";
  }
}

describe("charged_days(): the shared table (issue 142)", () => {
  let sqlDays = new Map<string, string>();
  beforeAll(() => {
    const values = CLOCK_CHANGE_CASES.map(
      (c, i) => `(${i}, '${c.start}'::timestamptz, '${c.end}'::timestamptz, '${c.zone}', '${c.mode}')`,
    ).join(",\n");
    const out = sqlValue(`
      select i || '|' || coalesce(platform_private.charged_days(s, e, z, m)::text, 'null')
      from (values ${values}) v(i, s, e, z, m) order by i;`);
    sqlDays = new Map(out.split("\n").map((l) => l.split("|") as [string, string]));
  });

  CLOCK_CHANGE_CASES.forEach((c, i) => {
    it(`${c.what} (${c.mode}): ${c.days}${c.today === c.days ? "" : `, was ${String(c.today)}`}, as rentalDays() counts`, () => {
      expect(sqlDays.get(String(i))).toBe(String(c.days));
      expect(tsDays(new Date(c.start), new Date(c.end), c.zone, c.mode)).toBe(String(c.days));
    });
  });
});

describe("charged_days(): minute-by-minute sweeps across each night, against rentalDays()", () => {
  for (const night of CLOCK_CHANGE_NIGHTS) {
    for (const mode of ["periods_24h", "calendar_days"] as const) {
      it(`${night.zone} ${night.at} (${night.minutes} min), ${mode}`, () => {
        const at = Date.parse(night.at);
        const width = Math.max(Math.abs(night.minutes), 60);
        const pickups: Date[] = [];
        for (const days of [1, 2, 3]) {
          for (let m = -width - 10; m <= 10; m += 30) pickups.push(new Date(at + m * MINUTE - days * DAY));
        }
        const first = new Date(at - 180 * MINUTE);
        const values = pickups.map((p, k) => `(${k}, '${t(p)}'::timestamptz)`).join(", ");
        const out = sqlValue(`
          select k || '|' || string_agg(
            coalesce(platform_private.charged_days(p, '${t(first)}'::timestamptz + i * interval '1 minute',
              '${night.zone}', '${mode}')::text, 'null'), ',' order by i)
          from (values ${values}) v(k, p), generate_series(0, 360) i
          group by k order by k;`);
        const rows = new Map(out.split("\n").map((l) => l.split("|") as [string, string]));
        const mismatches: string[] = [];
        const falls: string[] = [];
        pickups.forEach((p, k) => {
          const got = (rows.get(String(k)) ?? "").split(",");
          let before = 0;
          for (let i = 0; i <= 360; i++) {
            const end = new Date(first.getTime() + i * MINUTE);
            const ts = tsDays(p, end, night.zone, mode);
            if (got[i] !== ts) mismatches.push(`${t(p)} → ${t(end)}: sql ${got[i]}, ts ${ts}`);
            if (got[i] === "null") continue;
            const n = Number(got[i]);
            if (n < before) falls.push(`${t(p)} → ${t(end)}: ${before} then ${n}`);
            before = Math.max(before, n);
          }
        });
        expect(mismatches.slice(0, 5)).toEqual([]);
        expect(falls.slice(0, 5)).toEqual([]);
      });
    }
  }
});

describe("charged_days(): as migration 20261226000100 leaves it", () => {
  it("not a definer, stable, search path '' and a 6-second lock timeout, and only its owner may run it", () => {
    const out = sqlValue(`
      select p.prosecdef::text || '|' || p.provolatile::text || '|'
        || (select string_agg(c, ',' order by c) from unnest(p.proconfig) c) || '|'
        || coalesce((select string_agg(distinct pg_catalog.pg_get_userbyid(a.grantee), ',')
            from aclexplode(p.proacl) a where a.grantee <> p.proowner), 'owner alone')
        || '|' || (p.proacl is not null)
      from pg_proc p
      where p.oid = 'platform_private.charged_days(timestamptz, timestamptz, text, text)'::regprocedure;`);
    expect(out).toBe('false|s|lock_timeout=6s,search_path=""|owner alone|true');
  });

  it("the migration's text: the md5 of the body it replaces, the lock DO block, no POSIX class and no \\s \\S \\w \\W \\d \\D", () => {
    const text = readFileSync(MIGRATION, "utf8");
    expect(text).toContain("533d2a47b6325467068cd0fda0411e4b");
    expect(text).toContain("perform set_config('lock_timeout', '3s', true);");
    expect(text).not.toMatch(/lock table/i);
    expect(text).not.toMatch(/\[\[:/);
    expect(text).not.toMatch(/\\[sSwWdD]/);
  });
});
