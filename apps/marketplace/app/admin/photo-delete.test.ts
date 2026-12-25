/**
 * Issue #157 (D3): the admin's photo deletes check Storage's answer too. A
 * replaced stock photo is deleted before the row changes; deleting a shop
 * empties its folders in both photo buckets first, folder by folder, and is
 * refused while any file remains.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeStorage, type FakeStorage } from "@mango/db/testing/fake-storage";
import { fakeDb, type FakeDb } from "@/tests/fake-db";
import { requireAdmin } from "@/lib/auth/session";

// Its own limit: the first test here loads the module and all it imports.
vi.setConfig({ testTimeout: 30_000 });

const SUPABASE_URL = "http://127.0.0.1:59999";
/** A service-role key in Supabase's JWT form (issue #284 B), unsigned. */
const SERVICE_KEY = [
  { alg: "HS256", typ: "JWT" },
  { iss: "supabase-demo", role: "service_role" },
]
  .map((o) => Buffer.from(JSON.stringify(o)).toString("base64url"))
  .concat("c2lnbmF0dXJl")
  .join(".");

const SHOP = "11111111-1111-4111-8111-111111111111";
const OTHER_SHOP = "22222222-2222-4222-8222-222222222222";
const MODEL = "33333333-3333-4333-8333-333333333333";
const GONE_MODEL = "44444444-4444-4444-8444-444444444444";
const ENTRY = "55555555-5555-4555-8555-555555555555";
const F1 = "66666666-6666-4666-8666-666666666666.webp";
const F2 = "77777777-7777-4777-8777-777777777777.jpg";

const state = vi.hoisted(() => ({ db: null as unknown }));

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
vi.mock("@/lib/auth/session", () => ({ requireAdmin: vi.fn(async () => ({ id: "a0000000-0000-4000-8000-000000000001" })) }));
vi.mock("@mango/db/admin", () => ({ createAdminClient: () => state.db }));

let storage: FakeStorage;
let db: FakeDb;
let events: string[];

function setUp(tables: Parameters<typeof fakeDb>[0]) {
  db = fakeDb(tables, (e) => events.push(e));
  state.db = db.client;
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE_URL);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "test-anon-key");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY);
  events = [];
  storage = fakeStorage({
    supabaseUrl: SUPABASE_URL,
    serviceKey: SERVICE_KEY,
    onRequest: (e) => events.push(e),
  });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function catalogForm(stockPhoto: string[]) {
  const f = new FormData();
  f.set("make", "Honda");
  f.set("model", "PCX");
  f.set("cc", "160");
  f.set("type", "city_scooter");
  f.set("transmission", "automatic");
  f.set("stock_photo", JSON.stringify(stockPhoto));
  return f;
}

describe("saveCatalogEntry: a replaced stock photo", () => {
  const old = `${ENTRY}/${F1}`;
  const next = `${ENTRY}/${F2}`;
  const entry = () => ({ bike_catalog: [{ id: ENTRY, stock_photo: old }] });

  it("deletes the old file, then saves the new one", async () => {
    storage.add("catalog-photos", old, next);
    setUp(entry());
    const { saveCatalogEntry } = await import("./actions");
    expect(
      await saveCatalogEntry(ENTRY, { status: "idle" }, catalogForm([next])),
    ).toEqual({ status: "saved" });
    expect(storage.has("catalog-photos", old)).toBe(false);
    expect(db.tables.bike_catalog[0].stock_photo).toBe(next);
    const remove = events.indexOf("storage remove");
    expect(remove).toBeGreaterThanOrEqual(0);
    expect(remove).toBeLessThan(events.lastIndexOf("update bike_catalog"));
  });

  it("a refused delete is reported, and the row keeps the old photo", async () => {
    storage.add("catalog-photos", old, next);
    storage.refuseRemove = true;
    setUp(entry());
    const { saveCatalogEntry } = await import("./actions");
    expect(
      await saveCatalogEntry(ENTRY, { status: "idle" }, catalogForm([next])),
    ).toEqual({ status: "error", notice: "photoDeleteFailed" });
    expect(storage.has("catalog-photos", old)).toBe(true);
    expect(db.tables.bike_catalog[0].stock_photo).toBe(old);
  });

  it("deletes nothing when the old photo can't be read", async () => {
    storage.add("catalog-photos", old);
    setUp(entry());
    const { saveCatalogEntry } = await import("./actions");
    // The read of the entry's stock photo fails. It comes before any write
    // (issue #284 C), so nothing is saved and nothing deleted.
    db.readError.bike_catalog = { code: "57014", message: "timeout" };
    expect(
      await saveCatalogEntry(ENTRY, { status: "idle" }, catalogForm([next])),
    ).toEqual({ status: "error" });
    expect(storage.requests.some((r) => r.method === "DELETE")).toBe(false);
    expect(storage.has("catalog-photos", old)).toBe(true);
  });

  it("a new stock photo not in the picker's form is refused, and the old one stays (issue #280 point 3)", async () => {
    const odd = `${ENTRY}/a.png`;
    storage.add("catalog-photos", old, odd);
    setUp(entry());
    const { saveCatalogEntry } = await import("./actions");
    expect(
      await saveCatalogEntry(ENTRY, { status: "idle" }, catalogForm([odd])),
    ).toEqual({ status: "invalid", errors: { stock_photo: "invalid" } });
    expect(storage.requests).toHaveLength(0);
    expect(storage.has("catalog-photos", old)).toBe(true);
    expect(db.tables.bike_catalog[0].stock_photo).toBe(old);
  });

  it("a caller who isn't an admin is refused before Storage or the database (issue #280 point 8)", async () => {
    storage.add("catalog-photos", old, next);
    setUp(entry());
    vi.mocked(requireAdmin).mockRejectedValueOnce(new Error("NEXT_NOT_FOUND"));
    const { saveCatalogEntry } = await import("./actions");
    await expect(
      saveCatalogEntry(ENTRY, { status: "idle" }, catalogForm([next])),
    ).rejects.toThrow("NEXT_NOT_FOUND");
    expect(storage.requests).toHaveLength(0);
    expect(db.log).toEqual([]);
    expect(db.tables.bike_catalog[0].stock_photo).toBe(old);
  });
});

describe("saveCatalogEntry: a refused stock photo saves nothing (issue #284 C)", () => {
  const OTHER_ENTRY = "88888888-8888-4888-8888-888888888888";
  const old = `${ENTRY}/${F1}`;
  const next = `${ENTRY}/${F2}`;
  // The entry as stored: every field differs from catalogForm()'s.
  const stored = () => ({
    id: ENTRY,
    make: "Yamaha",
    model: "NMAX",
    cc: 155,
    type: "maxi_scooter",
    transmission: "automatic",
    stock_photo: old,
  });
  it.each<[string, string]>([
    ["a stock photo that isn't JSON", "not json"],
    ["two stock photos", JSON.stringify([next, `${ENTRY}/${F1}`])],
    [
      "a stock photo in another entry's folder",
      JSON.stringify([`${OTHER_ENTRY}/${F2}`]),
    ],
    [
      "a stock photo not in the picker's form",
      JSON.stringify([`${ENTRY}/a.png`]),
    ],
  ])(
    "%s: invalid, and the entry's other fields stay as they were",
    async (_, raw) => {
      storage.add("catalog-photos", old, next);
      setUp({ bike_catalog: [stored()] });
      const { saveCatalogEntry } = await import("./actions");
      const form = catalogForm([]);
      form.set("stock_photo", raw);
      expect(await saveCatalogEntry(ENTRY, { status: "idle" }, form)).toEqual({
        status: "invalid",
        errors: { stock_photo: "invalid" },
      });
      expect(db.log).toEqual([]);
      expect(db.tables.bike_catalog[0]).toEqual(stored());
      expect(storage.requests).toHaveLength(0);
    },
  );
});

describe("deleteShop", () => {
  const form = () => {
    const f = new FormData();
    f.set("id", SHOP);
    return f;
  };
  const tables = (status: string) => ({
    shops: [{ id: SHOP, status }],
    bike_models: [{ id: MODEL, shop_id: SHOP }],
  });

  it("empties both photo folders, a deleted model's included, then deletes the shop", async () => {
    storage.add("shop-photos", `${SHOP}/${F1}`, `${OTHER_SHOP}/${F1}`);
    storage.add(
      "model-photos",
      `${SHOP}/${MODEL}/${F1}`,
      `${SHOP}/${GONE_MODEL}/${F2}`,
      `${OTHER_SHOP}/${MODEL}/${F1}`,
    );
    setUp(tables("draft"));
    const { deleteShop } = await import("./actions");
    await expect(deleteShop({ status: "idle" }, form())).rejects.toThrow(
      "NEXT_REDIRECT /admin/shops",
    );
    expect([...storage.files].sort()).toEqual([
      `model-photos/${OTHER_SHOP}/${MODEL}/${F1}`,
      `shop-photos/${OTHER_SHOP}/${F1}`,
    ]);
    expect(db.tables.shops).toEqual([]);
    expect(events.lastIndexOf("storage remove")).toBeLessThan(
      events.indexOf("delete shops"),
    );
  });

  it("is refused while a file remains, and the shop stays", async () => {
    storage.add("shop-photos", `${SHOP}/${F1}`);
    storage.refuseRemove = true;
    setUp(tables("draft"));
    const { deleteShop } = await import("./actions");
    expect(await deleteShop({ status: "idle" }, form())).toEqual({
      status: "error",
      notice: "photoDeleteFailed",
    });
    expect(storage.has("shop-photos", `${SHOP}/${F1}`)).toBe(true);
    expect(db.tables.shops).toHaveLength(1);
    expect(db.log).not.toContain("delete shops");
  });

  it("a live shop is not deleted, and nothing is sent", async () => {
    storage.add("shop-photos", `${SHOP}/${F1}`);
    setUp(tables("live"));
    const { deleteShop } = await import("./actions");
    expect(await deleteShop({ status: "idle" }, form())).toMatchObject({ status: "error" });
    expect(db.log).toEqual([]);
    expect(storage.requests).toHaveLength(0);
    expect(db.tables.shops).toHaveLength(1);
  });

  it("a caller who isn't an admin is refused before Storage or the database (issue #280 point 8)", async () => {
    storage.add("shop-photos", `${SHOP}/${F1}`);
    setUp(tables("draft"));
    vi.mocked(requireAdmin).mockRejectedValueOnce(new Error("NEXT_NOT_FOUND"));
    const { deleteShop } = await import("./actions");
    await expect(deleteShop({ status: "idle" }, form())).rejects.toThrow("NEXT_NOT_FOUND");
    expect(storage.requests).toHaveLength(0);
    expect(db.log).toEqual([]);
    expect(db.tables.shops).toHaveLength(1);
  });
});
