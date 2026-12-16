/**
 * Issue #157: a vendor's deleted photos must not stay in Storage. These run
 * the real Server Actions and the real storage module (@mango/db/storage)
 * against a fake Storage that behaves as Supabase does today: a delete with
 * the user's token answers [] and leaves the file (no select policy on
 * storage.objects); only the service-role key deletes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fakeStorage,
  type FakeStorage,
} from "@mango/db/testing/fake-storage";
import { fakeDb, type FakeDb } from "@/tests/fake-db";

const SUPABASE_URL = "http://127.0.0.1:59999";
const ANON_KEY = "test-anon-key";
const SERVICE_KEY = "test-service-key";

const SHOP = "11111111-1111-4111-8111-111111111111";
const MODEL = "33333333-3333-4333-8333-333333333333";
const OTHER_MODEL = "44444444-4444-4444-8444-444444444444";
const F1 = "66666666-6666-4666-8666-666666666666.webp";
const F2 = "77777777-7777-4777-8777-777777777777.jpg";

const state = vi.hoisted(() => ({
  shop: null as null | { id: string; role: string; name: string },
  db: null as unknown,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ getAll: () => [], set: () => {} }),
}));
vi.mock("next/cache", () => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`NEXT_REDIRECT ${to}`);
  }),
}));
vi.mock("@/lib/auth/session", () => ({
  getCurrentUser: async () => (state.shop ? { id: "user" } : null),
  vendorShopForAction: async () => state.shop,
}));
vi.mock("@mango/db/server", () => ({
  createClient: vi.fn(async () => state.db),
}));

let storage: FakeStorage;
let db: FakeDb;
let events: string[];

const owner = { id: SHOP, role: "owner", name: "Shop" };

function setUp(tables: Parameters<typeof fakeDb>[0]) {
  db = fakeDb(tables, (e) => events.push(e));
  state.db = db.client;
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE_URL);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", ANON_KEY);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY);
  events = [];
  storage = fakeStorage({
    supabaseUrl: SUPABASE_URL,
    serviceKey: SERVICE_KEY,
    onRequest: (e) => events.push(e),
  });
  state.shop = owner;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const idle = { status: "idle" } as const;
const photoDeleteFailed = { status: "error", notice: "photoDeleteFailed" };

function profileForm(photos: string[]) {
  const f = new FormData();
  f.set("name", "Shop");
  f.set("photos", JSON.stringify(photos));
  return f;
}

function modelForm(photos: string[]) {
  const f = new FormData();
  f.set("qty", "2");
  f.set("instant_qty", "1");
  f.set("request_qty", "1");
  f.set("visible", "on");
  f.set("photos", JSON.stringify(photos));
  return f;
}

const shopRow = (photos: string[]) => ({ shops: [{ id: SHOP, photos }] });
const modelRow = (photos: string[]) => ({
  bike_models: [
    {
      id: MODEL,
      shop_id: SHOP,
      qty: 2,
      ready_today_count: 0,
      ready_today_on: false,
      photos,
    },
  ],
  bookings: [] as Record<string, unknown>[],
});

describe("saveProfile: shop photos taken off", () => {
  const p1 = `${SHOP}/${F1}`;
  const p2 = `${SHOP}/${F2}`;

  it("deletes the file, then saves the row without it", async () => {
    storage.add("shop-photos", p1, p2);
    setUp(shopRow([p1, p2]));
    const { saveProfile } = await import("./shop");
    expect(await saveProfile(idle, profileForm([p2]))).toEqual({
      status: "saved",
    });
    expect(storage.has("shop-photos", p1)).toBe(false);
    expect(storage.has("shop-photos", p2)).toBe(true);
    expect(db.tables.shops[0].photos).toEqual([p2]);
    expect(events.indexOf("storage remove")).toBeGreaterThanOrEqual(0);
    expect(events.indexOf("storage remove")).toBeLessThan(
      events.indexOf("update shops"),
    );
  });

  it("a refused delete is reported, and the photo stays listed", async () => {
    storage.add("shop-photos", p1, p2);
    storage.refuseRemove = true;
    setUp(shopRow([p1, p2]));
    const { saveProfile } = await import("./shop");
    expect(await saveProfile(idle, profileForm([p2]))).toEqual(
      photoDeleteFailed,
    );
    expect(storage.has("shop-photos", p1)).toBe(true);
    expect(db.tables.shops[0].photos).toEqual([p2, p1]);
  });

  it("deletes nothing when the row can't be read", async () => {
    storage.add("shop-photos", p1);
    setUp(shopRow([p1]));
    db.readError.shops = { code: "57014", message: "timeout" };
    const { saveProfile } = await import("./shop");
    expect(await saveProfile(idle, profileForm([]))).toEqual({
      status: "error",
    });
    expect(storage.requests).toHaveLength(0);
    expect(storage.has("shop-photos", p1)).toBe(true);
  });

  it("a signed-out caller is refused, with nothing sent or written", async () => {
    storage.add("shop-photos", p1);
    setUp(shopRow([p1]));
    state.shop = null;
    const { saveProfile } = await import("./shop");
    expect(await saveProfile(idle, profileForm([]))).toEqual({
      status: "error",
    });
    expect(storage.requests).toHaveLength(0);
    expect(db.log).toEqual([]);
    expect(storage.has("shop-photos", p1)).toBe(true);
  });

  it("staff can't take shop photos off (owners only)", async () => {
    storage.add("shop-photos", p1);
    setUp(shopRow([p1]));
    state.shop = { ...owner, role: "staff" };
    const { saveProfile } = await import("./shop");
    expect(await saveProfile(idle, profileForm([]))).toEqual({
      status: "error",
    });
    expect(storage.requests).toHaveLength(0);
    expect(db.log).toEqual([]);
  });
});

describe("saveModel: model photos taken off", () => {
  const p1 = `${SHOP}/${MODEL}/${F1}`;
  const p2 = `${SHOP}/${MODEL}/${F2}`;

  it("deletes the file, then saves the row without it", async () => {
    storage.add("model-photos", p1, p2);
    setUp(modelRow([p1, p2]));
    const { saveModel } = await import("./fleet");
    expect(await saveModel(MODEL, idle, modelForm([p2]))).toEqual({
      status: "saved",
    });
    expect(storage.has("model-photos", p1)).toBe(false);
    expect(db.tables.bike_models[0].photos).toEqual([p2]);
    expect(events.indexOf("storage remove")).toBeGreaterThanOrEqual(0);
    expect(events.indexOf("storage remove")).toBeLessThan(
      events.indexOf("update bike_models"),
    );
  });

  it("a refused delete is reported, and the photo stays listed", async () => {
    storage.add("model-photos", p1, p2);
    storage.refuseRemove = true;
    setUp(modelRow([p1, p2]));
    const { saveModel } = await import("./fleet");
    expect(await saveModel(MODEL, idle, modelForm([p2]))).toEqual(
      photoDeleteFailed,
    );
    expect(storage.has("model-photos", p1)).toBe(true);
    expect(db.tables.bike_models[0].photos).toEqual([p2, p1]);
  });

  it("a row path in another model's folder of the same shop is refused, with nothing sent", async () => {
    // The database's CHECK refuses such a row (check_shop_links); this pins
    // the module's own check behind it.
    const stray = `${SHOP}/${OTHER_MODEL}/${F2}`;
    storage.add("model-photos", p1, stray);
    setUp(modelRow([p1, stray]));
    const { saveModel } = await import("./fleet");
    expect(await saveModel(MODEL, idle, modelForm([p1]))).toEqual(
      photoDeleteFailed,
    );
    expect(storage.requests).toHaveLength(0);
    expect(storage.has("model-photos", stray)).toBe(true);
    expect(db.tables.bike_models[0].photos).toEqual([p1, stray]);
  });

  it("a signed-out caller is refused, with nothing sent or written", async () => {
    storage.add("model-photos", p1, p2);
    setUp(modelRow([p1, p2]));
    state.shop = null;
    const { saveModel } = await import("./fleet");
    expect(await saveModel(MODEL, idle, modelForm([p2]))).toEqual({
      status: "error",
    });
    expect(storage.requests).toHaveLength(0);
    expect(db.log).toEqual([]);
  });
});

describe("deleteModel", () => {
  const p1 = `${SHOP}/${MODEL}/${F1}`;
  const p2 = `${SHOP}/${MODEL}/${F2}`;
  const hasBookings = { status: "error", notice: "hasBookings" };

  it("deletes the files, then the row", async () => {
    storage.add("model-photos", p1, p2);
    setUp(modelRow([p1, p2]));
    const { deleteModel } = await import("./fleet");
    await expect(deleteModel(MODEL)).rejects.toThrow(
      "NEXT_REDIRECT /vendor/fleet",
    );
    expect(storage.has("model-photos", p1)).toBe(false);
    expect(storage.has("model-photos", p2)).toBe(false);
    expect(db.tables.bike_models).toEqual([]);
    expect(events.indexOf("storage remove")).toBeGreaterThanOrEqual(0);
    expect(events.indexOf("storage remove")).toBeLessThan(
      events.indexOf("delete bike_models"),
    );
  });

  it("a model with bookings keeps its row and its files, with nothing sent", async () => {
    storage.add("model-photos", p1);
    const tables = modelRow([p1]);
    tables.bookings.push({ id: "b1", bike_model_id: MODEL });
    setUp(tables);
    const { deleteModel } = await import("./fleet");
    expect(await deleteModel(MODEL)).toEqual(hasBookings);
    expect(storage.requests).toHaveLength(0);
    expect(storage.has("model-photos", p1)).toBe(true);
    expect(db.tables.bike_models).toHaveLength(1);
    expect(db.log).toEqual([]);
  });

  it("a refused delete is reported, and the row stays with its photos", async () => {
    storage.add("model-photos", p1, p2);
    storage.refuseRemove = true;
    setUp(modelRow([p1, p2]));
    const { deleteModel } = await import("./fleet");
    expect(await deleteModel(MODEL)).toEqual(photoDeleteFailed);
    expect(storage.has("model-photos", p1)).toBe(true);
    expect(db.tables.bike_models).toHaveLength(1);
    expect(db.tables.bike_models[0].photos).toEqual([p1, p2]);
    expect(db.log).not.toContain("delete bike_models");
  });

  it("a booking that arrives during the delete clears the photos and answers hasBookings", async () => {
    storage.add("model-photos", p1, p2);
    setUp(modelRow([p1, p2]));
    db.deleteError.bike_models = { code: "23503", message: "restrict" };
    const { deleteModel } = await import("./fleet");
    expect(await deleteModel(MODEL)).toEqual(hasBookings);
    expect(storage.has("model-photos", p1)).toBe(false);
    expect(db.tables.bike_models).toHaveLength(1);
    expect(db.tables.bike_models[0].photos).toEqual([]);
  });

  it("a signed-out caller is refused, with nothing sent or written", async () => {
    storage.add("model-photos", p1);
    setUp(modelRow([p1]));
    state.shop = null;
    const { deleteModel } = await import("./fleet");
    expect(await deleteModel(MODEL)).toEqual({ status: "error" });
    expect(storage.requests).toHaveLength(0);
    expect(db.log).toEqual([]);
  });
});
