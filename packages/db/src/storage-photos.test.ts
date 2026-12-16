/**
 * Photo deletes through the storage module (issue #157). The server deletes
 * with the service-role key, only paths inside the folder the caller names
 * (the shop's, the model's, the catalog entry's), and reports a file that
 * stays as failed: never a refused delete as success.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeStorage, type FakeStorage } from "../testing/fake-storage.mts";
import { ANON_KEY, SERVICE_KEY, SUPABASE_URL } from "./factories/harness";

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ getAll: () => [], set: () => {} }),
}));

// Hex letters in the ids, so an upper-case copy differs.
const SHOP = "a1111111-1111-4111-8111-11111111111a";
const OTHER_SHOP = "b2222222-2222-4222-8222-22222222222b";
const MODEL = "33333333-3333-4333-8333-333333333333";
const OTHER_MODEL = "44444444-4444-4444-8444-444444444444";
const ENTRY = "55555555-5555-4555-8555-555555555555";
const FILE = "66666666-6666-4666-8666-666666666666.webp";
const FILE2 = "77777777-7777-4777-8777-777777777777.jpg";

let storage: FakeStorage;

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE_URL);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", ANON_KEY);
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", SERVICE_KEY);
  storage = fakeStorage({ supabaseUrl: SUPABASE_URL, serviceKey: SERVICE_KEY });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const load = () => import("./storage");

describe("deletePhotos()", () => {
  it("deletes the shop's own photos with the service-role key", async () => {
    storage.add("shop-photos", `${SHOP}/${FILE}`, `${SHOP}/${FILE2}`);
    const { deletePhotos } = await load();
    const result = await deletePhotos({ bucket: "shop-photos", shopId: SHOP }, [
      `${SHOP}/${FILE}`,
    ]);
    expect(result).toEqual({ ok: true });
    expect(storage.has("shop-photos", `${SHOP}/${FILE}`)).toBe(false);
    expect(storage.has("shop-photos", `${SHOP}/${FILE2}`)).toBe(true);
    expect(storage.requests.every((r) => r.apikey === SERVICE_KEY)).toBe(true);
  });

  it("deletes a model's photos in that model's folder", async () => {
    storage.add("model-photos", `${SHOP}/${MODEL}/${FILE}`);
    const { deletePhotos } = await load();
    const result = await deletePhotos(
      { bucket: "model-photos", shopId: SHOP, modelId: MODEL },
      [`${SHOP}/${MODEL}/${FILE}`],
    );
    expect(result).toEqual({ ok: true });
    expect(storage.has("model-photos", `${SHOP}/${MODEL}/${FILE}`)).toBe(false);
  });

  it("deletes a catalog entry's stock photo", async () => {
    storage.add("catalog-photos", `${ENTRY}/${FILE}`);
    const { deletePhotos } = await load();
    const result = await deletePhotos(
      { bucket: "catalog-photos", entryId: ENTRY },
      [`${ENTRY}/${FILE}`],
    );
    expect(result).toEqual({ ok: true });
    expect(storage.has("catalog-photos", `${ENTRY}/${FILE}`)).toBe(false);
  });

  it("a file already gone counts as deleted (a save sent again)", async () => {
    const { deletePhotos } = await load();
    const result = await deletePhotos({ bucket: "shop-photos", shopId: SHOP }, [
      `${SHOP}/${FILE}`,
    ]);
    expect(result).toEqual({ ok: true });
  });

  it("nothing to delete sends nothing", async () => {
    const { deletePhotos } = await load();
    expect(
      await deletePhotos({ bucket: "shop-photos", shopId: SHOP }, []),
    ).toEqual({ ok: true });
    expect(storage.requests).toHaveLength(0);
  });

  it("a remove() that answers [] and leaves the file is a failure, never success", async () => {
    storage.add("shop-photos", `${SHOP}/${FILE}`);
    storage.refuseRemove = true;
    const { deletePhotos } = await load();
    const result = await deletePhotos({ bucket: "shop-photos", shopId: SHOP }, [
      `${SHOP}/${FILE}`,
    ]);
    expect(result).toEqual({ ok: false, kept: [`${SHOP}/${FILE}`] });
    expect(storage.has("shop-photos", `${SHOP}/${FILE}`)).toBe(true);
  });

  it("a remove() that fails is a failure; files it did not reach are kept", async () => {
    storage.add("shop-photos", `${SHOP}/${FILE}`, `${SHOP}/${FILE2}`);
    storage.fail.remove = true;
    const { deletePhotos } = await load();
    const result = await deletePhotos({ bucket: "shop-photos", shopId: SHOP }, [
      `${SHOP}/${FILE}`,
      `${SHOP}/${FILE2}`,
    ]);
    expect(result).toEqual({
      ok: false,
      kept: [`${SHOP}/${FILE}`, `${SHOP}/${FILE2}`],
    });
  });

  it("list()'s search matches by prefix: a longer name with the same start doesn't keep a file that is gone", async () => {
    // remove() answers [] (so the module looks the file up), the exact name
    // is gone, and a longer name that starts with it is there.
    storage.add("shop-photos", `${SHOP}/${FILE}.bak`, `${SHOP}/${FILE}x`);
    storage.refuseRemove = true;
    const { deletePhotos } = await load();
    const result = await deletePhotos({ bucket: "shop-photos", shopId: SHOP }, [
      `${SHOP}/${FILE}`,
    ]);
    expect(result).toEqual({ ok: true });
    const searched = storage.requests.find((r) => r.url.includes("/list/"));
    expect(searched?.body).toMatchObject({ search: FILE });
  });

  it("when Storage can't say whether the file is gone, it is kept", async () => {
    storage.add("shop-photos", `${SHOP}/${FILE}`);
    storage.refuseRemove = true;
    storage.fail.list = true;
    const { deletePhotos } = await load();
    const result = await deletePhotos({ bucket: "shop-photos", shopId: SHOP }, [
      `${SHOP}/${FILE}`,
    ]);
    expect(result).toEqual({ ok: false, kept: [`${SHOP}/${FILE}`] });
  });

  it("the service-role key appears in no answer and no log", async () => {
    storage.add("shop-photos", `${SHOP}/${FILE}`);
    storage.fail.remove = true;
    storage.fail.list = true;
    const logged: unknown[] = [];
    for (const level of ["error", "warn", "log", "info"] as const)
      vi.spyOn(console, level).mockImplementation((...args) => {
        logged.push(args);
      });
    const { deletePhotos } = await load();
    const result = await deletePhotos({ bucket: "shop-photos", shopId: SHOP }, [
      `${SHOP}/${FILE}`,
    ]);
    const seen = JSON.stringify([result, logged]);
    expect(seen).not.toContain(SERVICE_KEY);
    expect(logged.length).toBeGreaterThan(0);
  });

  describe("refused, with nothing sent to Storage", () => {
    const shop = { bucket: "shop-photos", shopId: SHOP } as const;
    const model = {
      bucket: "model-photos",
      shopId: SHOP,
      modelId: MODEL,
    } as const;
    const refused: [
      string,
      Parameters<typeof import("./storage").deletePhotos>[0],
      string,
    ][] = [
      ["another shop's photo", shop, `${OTHER_SHOP}/${FILE}`],
      ["another shop's model photo", model, `${OTHER_SHOP}/${MODEL}/${FILE}`],
      [
        "another model's photo in the same shop",
        model,
        `${SHOP}/${OTHER_MODEL}/${FILE}`,
      ],
      ["a model photo given as a shop photo", shop, `${SHOP}/${MODEL}/${FILE}`],
      ["a shop photo given as a model photo", model, `${SHOP}/${FILE}`],
      ["a climb out of the folder", shop, `${SHOP}/../${OTHER_SHOP}/${FILE}`],
      ["an encoded climb", shop, `${SHOP}/%2e%2e/${FILE}`],
      ["a dot segment", shop, `${SHOP}/./${FILE}`],
      ["a backslash", shop, `${SHOP}\\${FILE}`],
      ["an empty segment", shop, `${SHOP}//${FILE}`],
      ["a trailing slash", shop, `${SHOP}/${FILE}/`],
      ["a leading slash", shop, `/${SHOP}/${FILE}`],
      ["a leading space", shop, ` ${SHOP}/${FILE}`],
      ["a trailing newline", shop, `${SHOP}/${FILE}\n`],
      ["the folder alone", shop, `${SHOP}/`],
      ["a name the picker never writes", shop, `${SHOP}/photo.webp`],
      ["another extension", shop, `${SHOP}/${FILE.replace(".webp", ".png")}`],
      ["an upper-case file name", shop, `${SHOP}/${FILE.toUpperCase()}`],
      ["an upper-case shop id", shop, `${SHOP.toUpperCase()}/${FILE}`],
      ["a placeholder in /public", shop, "/images/placeholder-shop.svg"],
      [
        "another entry's stock photo",
        { bucket: "catalog-photos", entryId: ENTRY },
        `${OTHER_SHOP}/${FILE}`,
      ],
    ];
    it.each(refused)("%s", async (_, scope, path) => {
      storage.add("shop-photos", path);
      storage.add("model-photos", path);
      const { deletePhotos } = await load();
      const result = await deletePhotos(scope, [path]);
      expect(result).toEqual({ ok: false, kept: [path] });
      expect(storage.requests).toHaveLength(0);
    });

    it.each([
      [
        "a shop id that is not a UUID",
        { bucket: "shop-photos", shopId: "shop" },
      ],
      [
        "an upper-case shop id",
        { bucket: "shop-photos", shopId: SHOP.toUpperCase() },
      ],
      [
        "a shop id with a climb",
        { bucket: "shop-photos", shopId: `${SHOP}/..` },
      ],
      [
        "an empty model id",
        { bucket: "model-photos", shopId: SHOP, modelId: "" },
      ],
      [
        "a bucket that is not a photo bucket",
        { bucket: "avatars", shopId: SHOP },
      ],
    ])("%s", async (_, scope) => {
      const { deletePhotos } = await load();
      const result = await deletePhotos(
        scope as Parameters<typeof deletePhotos>[0],
        [`${SHOP}/${FILE}`],
      );
      expect(result.ok).toBe(false);
      expect(storage.requests).toHaveLength(0);
    });

    it("one path out of scope refuses the whole call", async () => {
      storage.add("shop-photos", `${SHOP}/${FILE}`);
      const { deletePhotos } = await load();
      const result = await deletePhotos(shop, [
        `${SHOP}/${FILE}`,
        `${OTHER_SHOP}/${FILE2}`,
      ]);
      expect(result).toEqual({
        ok: false,
        kept: [`${SHOP}/${FILE}`, `${OTHER_SHOP}/${FILE2}`],
      });
      expect(storage.requests).toHaveLength(0);
      expect(storage.has("shop-photos", `${SHOP}/${FILE}`)).toBe(true);
    });

    it("a path that is not a string refuses the call", async () => {
      const { deletePhotos } = await load();
      const result = await deletePhotos(shop, [42 as unknown as string]);
      expect(result.ok).toBe(false);
      expect(storage.requests).toHaveLength(0);
    });
  });
});

describe("deletePhotoFolder()", () => {
  it("deletes every file in the shop's folder, folder by folder and page by page", async () => {
    const files = Array.from(
      { length: 150 },
      (_, i) => `${SHOP}/${MODEL}/${String(i).padStart(3, "0")}.webp`,
    );
    storage.add("model-photos", ...files);
    // A deleted model's photos, an odd name a browser upload made, a deep one.
    storage.add(
      "model-photos",
      `${SHOP}/${OTHER_MODEL}/${FILE}`,
      `${SHOP}/stray.png`,
      `${SHOP}/a/b/c/d.webp`,
    );
    storage.add("model-photos", `${OTHER_SHOP}/${MODEL}/${FILE}`);
    const { deletePhotoFolder } = await load();
    const result = await deletePhotoFolder({
      bucket: "model-photos",
      shopId: SHOP,
    });
    expect(result).toEqual({ ok: true });
    expect([...storage.files]).toEqual([
      `model-photos/${OTHER_SHOP}/${MODEL}/${FILE}`,
    ]);
    expect(storage.requests.every((r) => r.apikey === SERVICE_KEY)).toBe(true);
  });

  it("a file that stays is a failure", async () => {
    storage.add("shop-photos", `${SHOP}/${FILE}`);
    storage.refuseRemove = true;
    const { deletePhotoFolder } = await load();
    const result = await deletePhotoFolder({
      bucket: "shop-photos",
      shopId: SHOP,
    });
    expect(result.ok).toBe(false);
    expect(storage.has("shop-photos", `${SHOP}/${FILE}`)).toBe(true);
  });

  it("a listing that fails deletes nothing and is a failure", async () => {
    storage.add("shop-photos", `${SHOP}/${FILE}`);
    storage.fail.list = true;
    const { deletePhotoFolder } = await load();
    const result = await deletePhotoFolder({
      bucket: "shop-photos",
      shopId: SHOP,
    });
    expect(result.ok).toBe(false);
    expect(storage.requests.some((r) => r.method === "DELETE")).toBe(false);
    expect(storage.has("shop-photos", `${SHOP}/${FILE}`)).toBe(true);
  });

  it("folders deeper than the module walks delete nothing and fail", async () => {
    const deep = `${SHOP}/${Array.from({ length: 12 }, (_, i) => `d${i}`).join("/")}/x.webp`;
    storage.add("shop-photos", deep, `${SHOP}/${FILE}`);
    const { deletePhotoFolder } = await load();
    const result = await deletePhotoFolder({
      bucket: "shop-photos",
      shopId: SHOP,
    });
    expect(result.ok).toBe(false);
    expect(storage.requests.some((r) => r.method === "DELETE")).toBe(false);
    expect(storage.has("shop-photos", `${SHOP}/${FILE}`)).toBe(true);
  });

  it.each([
    ["a shop id that is not a UUID", { bucket: "shop-photos", shopId: "" }],
    [
      "an upper-case shop id",
      { bucket: "shop-photos", shopId: SHOP.toUpperCase() },
    ],
    ["the catalog bucket", { bucket: "catalog-photos", shopId: SHOP }],
  ])("refuses %s, with nothing sent", async (_, scope) => {
    const { deletePhotoFolder } = await load();
    const result = await deletePhotoFolder(
      scope as Parameters<typeof deletePhotoFolder>[0],
    );
    expect(result.ok).toBe(false);
    expect(storage.requests).toHaveLength(0);
  });
});
