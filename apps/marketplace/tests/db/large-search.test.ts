/**
 * The search past the API's 1,000 rows (issue 229, part 2 group A).
 * search_offers() returns one row per offer (per bike model); the API answers
 * at most 1,000 of them (`max_rows`, on both stacks) and says nothing about
 * the rest. searchOffers() now pages it, by bike model, to the end.
 *
 * One live shop of its own, built by SQL with this file's tag and removed at
 * the end: 1,005 approved catalog entries (make `ZZ Search …`) and a visible
 * model of each with a photo, one bike on request and a 30-day price table.
 * The search asks for that shop with no dates (no days to keep apart).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { searchOffers } from "@/lib/data/current-db";
import { dbContainer } from "./helpers";
import { spawn } from "node:child_process";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ cacheLife: () => {}, cacheTag: () => {} }));
vi.setConfig({ testTimeout: 60_000 });

const N = 1005;
const tag = Math.random().toString(36).slice(2, 8);
const make = `ZZ Search ${tag}`;
let host: string;

function psql(statements: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", ["exec", "-i", dbContainer(), "psql", "-U", "postgres", "-At", "-v", "ON_ERROR_STOP=1"]);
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

beforeAll(async () => {
  const out = await psql(`
    insert into public.shops (name, slug, status)
      values ('ZZ search ${tag}', 'zz-search-${tag}', 'live') returning id;
  `);
  host = out.split(/\s+/).find((s) => /^[0-9a-f-]{36}$/.test(s))!;
  await psql(`
    insert into public.bike_catalog (make, model, type, transmission, cc, status)
      select '${make}', 'Model ' || lpad(g::text, 4, '0'), 'city_scooter', 'automatic', 125, 'approved'
      from generate_series(1, ${N}) g;
    begin;
    -- Rows only: the tables' own triggers aren't what is read.
    set local session_replication_role = replica;
    insert into public.bike_models (shop_id, catalog_id, qty, request_qty, photos)
      select '${host}', id, 1, 1, '{zz.jpg}' from public.bike_catalog where make = '${make}';
    insert into public.price_days (bike_model_id, day, total)
      select m.id, d, d * 30000 from public.bike_models m cross join generate_series(1, 30) d
      where m.shop_id = '${host}';
    commit;
  `);
}, 180_000);

afterAll(async () => {
  await psql(`
    delete from public.shops where slug = 'zz-search-${tag}';
    delete from public.bike_catalog where make = '${make}';
  `);
}, 180_000);

describe("searchOffers past 1,000 offers (issue 229)", () => {
  it("every one of the shop's 1,005 models, none twice", async () => {
    const offers = await searchOffers({ now: false, passportNotHeld: false, shopId: host });
    expect(offers).toHaveLength(N);
    expect(new Set(offers.map((o) => o.listingId)).size).toBe(N);
    expect(offers.every((o) => o.shop.id === host && o.model.make === make)).toBe(true);
  });
});
