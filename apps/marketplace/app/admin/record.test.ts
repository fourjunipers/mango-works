/**
 * Every admin action on Moto Mangos leaves a record: "started" before it
 * changes anything, then "done" or "failed" by what the database answered,
 * and the admin is told of a failure. A new action that writes none, or is
 * not in the table below, fails here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ActionState } from "@/lib/forms";
import { requireAdmin } from "@/lib/auth/session";
import { fakeDb, type FakeDb, type Row } from "@/tests/fake-db";

const ADMIN = "a0000000-0000-4000-8000-000000000001";
const ID = "11111111-1111-4111-8111-111111111111";
const GONE = "22222222-2222-4222-8222-222222222222";

const state = vi.hoisted(() => ({ db: null as unknown, missing: [] as unknown }));

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));
vi.mock("@/lib/auth/session", () => ({ requireAdmin: vi.fn() }));
vi.mock("@mango/db/admin", () => ({ createAdminClient: () => state.db }));
vi.mock("@mango/db/storage", () => ({
  deletePhotoFolder: async () => ({ ok: true }),
  deletePhotos: async () => ({ ok: true }),
  isPhotoInScope: () => true,
}));

const actions = await import("./actions");
type Name = keyof typeof actions;

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};
const idle: ActionState = { status: "idle" };
const CATALOG = { make: "Honda", model: "PCX", cc: "160", type: "city_scooter", transmission: "automatic" };
const STATION = { name_en: "Asok", lines: "BTS_SUKHUMVIT", lat: "13.7", lng: "100.5" };
const WEIGHTS = { boost: "1", rating: "2", response: "3", cancellation: "4", distance: "5" };

type Case = {
  name: Name;
  /** The table whose row decides, and the row the action is about. */
  table: string;
  row?: Row;
  subject: string;
  /** The new value, as the record shows it. */
  detail?: string;
  redirects?: string;
  run: (id: string) => Promise<ActionState | void>;
};

const CASES: Case[] = [
  { name: "approveShop", table: "shops", row: { status: "pending" }, subject: "shop", run: (id) => actions.approveShop(idle, form({ id })) },
  { name: "returnShop", table: "shops", row: { status: "pending" }, subject: "shop", detail: "Add photos", run: (id) => actions.returnShop(idle, form({ id, notes: "Add photos" })) },
  { name: "setShopSuspended", table: "shops", row: { status: "live" }, subject: "shop", detail: "suspended", run: (id) => actions.setShopSuspended(idle, form({ id, suspend: "true" })) },
  { name: "setBoost", table: "shops", row: { status: "live" }, subject: "shop", detail: "featured", run: (id) => actions.setBoost(idle, form({ id, boost_level: "featured" })) },
  { name: "clearFlags", table: "shops", row: { status: "live" }, subject: "shop", run: (id) => actions.clearFlags(idle, form({ id })) },
  { name: "deleteShop", table: "shops", row: { status: "draft" }, subject: "shop", redirects: "/admin/shops", run: (id) => actions.deleteShop(idle, form({ id })) },
  { name: "saveCatalogEntry", table: "bike_catalog", row: { stock_photo: null }, subject: "catalog entry", detail: "Honda", run: (id) => actions.saveCatalogEntry(id, idle, form(CATALOG)) },
  { name: "saveCatalogEntry", table: "bike_catalog", subject: "catalog entry", detail: "Honda", redirects: "/admin/catalog/new-2", run: () => actions.saveCatalogEntry(null, idle, form(CATALOG)) },
  { name: "reviewCatalogRequest", table: "bike_catalog", row: { status: "requested" }, subject: "catalog entry", detail: "approved", run: (id) => actions.reviewCatalogRequest(idle, form({ id, decision: "approved" })) },
  { name: "saveRankingWeights", table: "ranking_settings", row: { id: true }, subject: "ranking", detail: '"distance":5', run: () => actions.saveRankingWeights(idle, form(WEIGHTS)) },
  { name: "saveStation", table: "stations", row: {}, subject: "station", detail: "Asok", run: (id) => actions.saveStation(id, idle, form(STATION)) },
  { name: "saveStation", table: "stations", subject: "station", detail: "Asok", run: () => actions.saveStation(null, idle, form(STATION)) },
  { name: "setStationActive", table: "stations", row: {}, subject: "station", detail: "false", run: (id) => actions.setStationActive(idle, form({ id, active: "false" })) },
];
const named = CASES.map((c): [string, Case] => [`${c.name}${c.row ? "" : " (new)"}`, c]);

let db: FakeDb;
const record = () => db.tables.admin_actions;
/** What an action writes, less the record. */
const changes = () => db.log.filter((entry) => !entry.endsWith(" admin_actions"));

function setUp(c: Case) {
  db = fakeDb({
    admin_actions: [],
    ...(c.table === "shops" ? { bike_models: [] } : {}),
    [c.table]: c.row ? [{ id: ID, ...c.row }] : [],
  });
  (db.client as { rpc: unknown }).rpc = async () => ({ data: state.missing, error: null });
  state.db = db.client;
}
const told = (answer: ActionState | string | void) =>
  typeof answer === "object" && answer.status === "error";
const run = (c: Case, id = ID) =>
  c.run(id).catch((e: Error) => {
    if (!e.message.startsWith("NEXT_REDIRECT")) throw e;
    return e.message.slice("NEXT_REDIRECT ".length);
  });

beforeEach(() => {
  state.missing = [];
  vi.mocked(requireAdmin).mockResolvedValue({ id: ADMIN } as never);
});
afterEach(() => vi.clearAllMocks());

it("every action is in the table above", () => {
  expect([...new Set(CASES.map((c) => c.name))].sort()).toEqual(Object.keys(actions).sort());
});

describe.each(named)("%s", (_, c) => {
  it("leaves started and done: who, what and the new value", async () => {
    setUp(c);
    const answer = await run(c);
    if (c.redirects) expect(answer).toBe(c.redirects);
    else expect(answer).toMatchObject({ status: "saved" });
    expect(record()).toHaveLength(2);
    const [first, second] = record();
    expect(first).toMatchObject({ actor_id: ADMIN, action: c.name, subject: c.subject, state: "started" });
    expect(second).toMatchObject({ actor_id: ADMIN, action: c.name, subject: c.subject, state: "done", of_id: first.id });
    if (c.detail) expect(first.detail).toContain(c.detail);
    if (c.name !== "saveRankingWeights") expect(second.subject_id).toBe(c.row ? ID : "new-2");
    // Started before the first change; ended after the last.
    expect(db.log[0]).toBe("insert admin_actions");
    expect(db.log.at(-1)).toBe("insert admin_actions");
    expect(changes().length).toBeGreaterThan(0);
  });

  it("the database refuses: failed, and the admin is told", async () => {
    setUp(c);
    const error = { code: "57014", message: "timeout" };
    db.updateError[c.table] = db.insertError[c.table] = db.deleteError[c.table] = error;
    expect(told(await run(c))).toBe(true);
    expect(record().map((r) => r.state)).toEqual(["started", "failed"]);
  });

  it("the record can't be written: nothing changes, and the admin is told", async () => {
    setUp(c);
    db.insertError.admin_actions = { code: "57014", message: "timeout" };
    expect(told(await run(c))).toBe(true);
    expect(changes()).toEqual([]);
  });

  it("not an admin: no record and no change", async () => {
    setUp(c);
    vi.mocked(requireAdmin).mockRejectedValue(new Error("NEXT_NOT_FOUND"));
    await expect(c.run(ID)).rejects.toThrow("NEXT_NOT_FOUND");
    expect(db.log).toEqual([]);
  });
});

describe.each(named.filter(([, c]) => c.row && c.name !== "saveRankingWeights"))("%s, on something that is gone", (_, c) => {
  it("changes nothing, and the admin is told; what was started has failed", async () => {
    setUp(c);
    expect(told(await run(c, GONE))).toBe(true);
    expect(record().map((r) => r.state)).not.toContain("done");
    expect(record().length % 2).toBe(0);
  });
});

describe("a step taken by somebody else a moment ago", () => {
  it.each(["approveShop", "returnShop", "setShopSuspended", "reviewCatalogRequest"] as const)("%s: failed", async (name) => {
    const c = CASES.find((x) => x.name === name)!;
    setUp({ ...c, row: { status: "draft" } });
    expect(told(await run(c))).toBe(true);
    expect(record().map((r) => r.state)).toEqual(["started", "failed"]);
  });
});

it("a shop that is not ready is not approved: told, nothing started", async () => {
  const c = CASES[0];
  setUp(c);
  state.missing = [{ item: "photos" }];
  expect(told(await run(c))).toBe(true);
  expect(db.log).toEqual([]);
});

it("a change that throws: failed, and thrown on", async () => {
  const { recorded } = await import("@/lib/admin-record");
  setUp(CASES[0]);
  await expect(
    recorded(state.db as never, { id: ADMIN }, { action: "x", subject: "shop" }, async () => {
      throw new Error("lost");
    }),
  ).rejects.toThrow("lost");
  expect(record().map((r) => r.state)).toEqual(["started", "failed"]);
});

it("a long value is cut to what the table takes", async () => {
  const { recorded } = await import("@/lib/admin-record");
  setUp(CASES[0]);
  await recorded(state.db as never, { id: ADMIN }, { action: "x", subject: "shop", detail: "a".repeat(9000) }, async () => ({ ok: true }));
  expect((record()[0].detail as string).length).toBe(4000);
});
