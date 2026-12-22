/**
 * updateFleetRow() changes the three fields the fleet table edits and no
 * others. What it is sent is checked before the database is asked anything:
 * one key it doesn't know, or one value of the wrong kind, refuses the whole
 * change.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeDb, type FakeDb } from "@/tests/fake-db";

const SHOP = "11111111-1111-4111-8111-111111111111";
const MODEL = "33333333-3333-4333-8333-333333333333";

const state = vi.hoisted(() => ({
  shop: null as null | { id: string; role: string; name: string },
  db: null as unknown,
  clients: 0,
  refreshed: 0,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ getAll: () => [], set: () => {} }),
}));
vi.mock("next/cache", () => ({ refresh: () => state.refreshed++ }));
vi.mock("next/navigation", () => ({ redirect: vi.fn() }));
vi.mock("@/lib/auth/session", () => ({
  getCurrentUser: async () => (state.shop ? { id: "user" } : null),
  vendorShopForAction: async () => state.shop,
}));
vi.mock("@mango/db/server", () => ({
  createClient: async () => {
    state.clients++;
    return state.db;
  },
}));

const { updateFleetRow } = await import("./fleet");

let db: FakeDb;
const model = () => db.tables.bike_models[0];
const send = (patch: unknown) => updateFleetRow(MODEL, patch as never);

beforeEach(() => {
  db = fakeDb({
    bike_models: [
      {
        id: MODEL,
        shop_id: SHOP,
        qty: 5,
        instant_qty: 2,
        ready_today_on: true,
        ready_today_count: 2,
        visible: true,
        photos: [],
      },
    ],
  });
  state.db = db.client;
  state.shop = { id: SHOP, role: "owner", name: "Shop" };
  state.clients = 0;
  state.refreshed = 0;
});

describe("the fields it may change", () => {
  it("visible alone", async () => {
    const before = { ...model() };
    expect(await send({ visible: false })).toEqual({ ok: true });
    expect(model()).toEqual({ ...before, visible: false });
    expect(state.refreshed).toBe(1);
  });

  it("ready today, as the table sends it", async () => {
    const before = { ...model() };
    expect(await send({ ready_today_count: 4, ready_today_on: true })).toEqual({
      ok: true,
    });
    expect(model()).toEqual({
      ...before,
      ready_today_count: 4,
      ready_today_on: true,
      ready_today_updated_at: expect.any(String),
    });
  });

  it("ready today switched off", async () => {
    expect(await send({ ready_today_on: false })).toEqual({ ok: true });
    expect(model()).toMatchObject({
      ready_today_on: false,
      ready_today_count: 2,
    });
  });

  it("more than the bikes there are: the ceiling, as before", async () => {
    expect(await send({ ready_today_count: 6 })).toEqual({
      ok: false,
      error: "ceiling",
    });
    expect(db.log).toEqual([]);
  });
});

describe("refused whole, before the database is asked", () => {
  it.each<[string, unknown]>([
    ["another column", { qty: 50 }],
    ["a known field and another column", { visible: false, qty: 50 }],
    ["the row's shop", { visible: false, shop_id: MODEL }],
    ["the row's id", { visible: false, id: SHOP }],
    ["a name every object has", { visible: false, constructor: 1 }],
    ["a key that is no column", { visible: false, other: true }],
    ["visible, not a boolean", { visible: "false" }],
    ["visible, null", { visible: null }],
    ["visible, undefined", { visible: undefined }],
    ["ready today, not a boolean", { ready_today_on: 1 }],
    ["a count as text", { ready_today_count: "3" }],
    ["a count below 0", { ready_today_count: -1 }],
    ["a count over 999", { ready_today_count: 1000 }],
    ["a count that isn't whole", { ready_today_count: 1.5 }],
    ["a count that isn't a number", { ready_today_count: NaN }],
    ["nothing to change", {}],
    ["null", null],
    ["undefined", undefined],
    ["a list", [{ visible: false }]],
    ["an empty list", []],
    ["text", "visible"],
  ])("%s", async (_, patch) => {
    const before = structuredClone(db.tables);
    expect(await send(patch)).toEqual({ ok: false, error: "invalid" });
    expect(db.tables).toEqual(before);
    expect(db.log).toEqual([]);
    expect(state.clients).toBe(0);
    expect(state.refreshed).toBe(0);
  });
});
