/**
 * The marketplace admin's lists, the vendor catalog picker, the catalog
 * request queue and the stations read, past the API's 1,000 rows (issue 229,
 * part 2). The API answers at most 1,000 rows (`max_rows`, on both stacks)
 * and says nothing about the rest: each of these used to stop there.
 *
 * Built by SQL with this file's tag, and removed at the end (no dates):
 *
 * - 1,005 approved and 1,005 requested catalog entries (make `ZZ Lists …`);
 * - 1,005 pending shops and 1,005 live shops flagged for review;
 * - one live shop that made the requests, with 1,005 flagged models;
 * - 1,005 switched-off stations, so no customer page ever lists them.
 */
import { spawn } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  adminShops,
  catalogChoices,
  catalogEntries,
  flaggedModels,
  flaggedShops,
  pendingShops,
} from "@/lib/admin-lists";
import { catalogRequestQueue } from "@/lib/admin-queue";
import { readStations } from "@/lib/stations/merge";
import { dbContainer, serviceClient } from "./helpers";

vi.setConfig({ testTimeout: 60_000 });

const N = 1005;
const service = serviceClient();
const tag = Math.random().toString(36).slice(2, 8);
const make = `ZZ Lists ${tag}`;
const station = `ZZ Station ${tag}`;
let host: string;

function psql(statements: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", [
      "exec",
      "-i",
      dbContainer(),
      "psql",
      "-U",
      "postgres",
      "-At",
      "-v",
      "ON_ERROR_STOP=1",
    ]);
    let out = "";
    let err = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (err += chunk));
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0 ? resolve(out) : reject(new Error(`psql failed: ${err.trim()}`)),
    );
    child.stdin.end(statements);
  });
}

const ours = <T extends { name?: string }>(rows: T[] | null, prefix: string) =>
  (rows ?? []).filter((r) => r.name?.startsWith(prefix));

beforeAll(async () => {
  const out = await psql(`
    insert into public.shops (name, slug, status)
      values ('ZZ host ${tag}', 'zz-host-${tag}', 'live') returning id;
  `);
  host = out.split(/\s+/).find((s) => /^[0-9a-f-]{36}$/.test(s))!;
  await psql(`
    insert into public.bike_catalog (make, model, type, transmission, cc, status)
      select '${make}', 'Preset ' || lpad(g::text, 4, '0'), 'city_scooter', 'automatic', 125, 'approved'
      from generate_series(1, ${N}) g;
    insert into public.bike_catalog (make, model, type, transmission, cc, status, requested_by_shop_id)
      select '${make}', 'Request ' || lpad(g::text, 4, '0'), 'city_scooter', 'automatic', 125, 'requested', '${host}'
      from generate_series(1, ${N}) g;
    begin;
    -- Rows only: the tables' own triggers aren't what is read.
    set local session_replication_role = replica;
    insert into public.shops (name, slug, status, submitted_at)
      select 'ZZ pending ${tag} ' || lpad(g::text, 4, '0'), 'zz-pending-${tag}-' || g, 'pending', now()
      from generate_series(1, ${N}) g;
    insert into public.shops (name, slug, status, flagged_for_review)
      select 'ZZ flagged ${tag} ' || lpad(g::text, 4, '0'), 'zz-flagged-${tag}-' || g, 'live', true
      from generate_series(1, ${N}) g;
    insert into public.bike_models (shop_id, catalog_id, qty, flagged_for_review)
      select '${host}', id, 1, true from public.bike_catalog
      where make = '${make}' and status = 'approved';
    insert into public.stations (name_en, lines, location, active)
      select '${station} ' || lpad(g::text, 4, '0'), '{ZZ}',
        'SRID=4326;POINT(0 0)'::extensions.geography, false
      from generate_series(1, ${N}) g;
    commit;
  `);
}, 180_000);

afterAll(async () => {
  await psql(`
    delete from public.shops where slug like 'zz-%-${tag}%' or slug = 'zz-host-${tag}';
    delete from public.bike_catalog where make = '${make}';
    delete from public.stations where name_en like '${station} %';
  `);
}, 180_000);

describe("the marketplace admin's lists past 1,000 (issue 229)", () => {
  it("catalogEntries: every approved and every requested entry", async () => {
    for (const status of ["approved", "requested"] as const) {
      const { data, error } = await catalogEntries(service, status);
      expect(error).toBeNull();
      expect((data ?? []).filter((c) => c.make === make)).toHaveLength(N);
    }
  });

  it("adminShops: every shop", async () => {
    const { data, error } = await adminShops(service);
    expect(error).toBeNull();
    expect(ours(data, `ZZ pending ${tag}`)).toHaveLength(N);
    expect(ours(data, `ZZ flagged ${tag}`)).toHaveLength(N);
  });

  it("pendingShops and flaggedShops: every one waiting", async () => {
    const pending = await pendingShops(service);
    expect(pending.error).toBeNull();
    expect(ours(pending.data, `ZZ pending ${tag}`)).toHaveLength(N);
    const flagged = await flaggedShops(service);
    expect(flagged.error).toBeNull();
    expect(ours(flagged.data, `ZZ flagged ${tag}`)).toHaveLength(N);
  });

  it("flaggedModels: every flagged model of a live shop", async () => {
    const { data, error } = await flaggedModels(service);
    expect(error).toBeNull();
    expect((data ?? []).filter((m) => m.shop?.id === host)).toHaveLength(N);
  });

  it("catalogChoices: every entry the vendor's picker offers", async () => {
    const { data, error } = await catalogChoices(service);
    expect(error).toBeNull();
    expect((data ?? []).filter((c) => c.make === make)).toHaveLength(2 * N);
  });

  it("catalogRequestQueue: every request, oldest first then by id, none twice", async () => {
    const { data, error } = await catalogRequestQueue(service);
    expect(error).toBeNull();
    const rows = data ?? [];
    expect(rows.filter((r) => r.make === make)).toHaveLength(N);
    expect(new Set(rows.map((r) => r.id)).size).toBe(rows.length);
    // created_at as the API writes it sorts as text in time order.
    const out = rows.findIndex(
      (r, i) =>
        i > 0 &&
        !(
          rows[i - 1].created_at < r.created_at ||
          (rows[i - 1].created_at === r.created_at && rows[i - 1].id < r.id)
        ),
    );
    expect(out).toBe(-1);
  });
});

describe("the stations read past 1,000 (issue 229)", () => {
  it("readStations: every station, and the OpenStreetMap fields of each", async () => {
    const { list, meta } = await readStations(service);
    const listed = (list ?? []).filter((s) => s.name_en.startsWith(station));
    expect(listed).toHaveLength(N);
    const known = new Set((meta ?? []).map((m) => m.id));
    expect((list ?? []).every((s) => known.has(s.id))).toBe(true);
  });
});
