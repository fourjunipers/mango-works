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

  it("a longer name with the same start doesn't keep a file that is gone", async () => {
    // remove() answers [] (so the module looks the file up), the exact name
    // is gone, and a longer name that starts with it is there.
    storage.add("shop-photos", `${SHOP}/${FILE}.bak`, `${SHOP}/${FILE}x`);
    storage.refuseRemove = true;
    const { deletePhotos } = await load();
    const result = await deletePhotos({ bucket: "shop-photos", shopId: SHOP }, [
      `${SHOP}/${FILE}`,
    ]);
    expect(result).toEqual({ ok: true });
    const lookups = storage.requests.filter((r) => r.method !== "DELETE");
    expect(lookups.map((r) => [r.method, r.url])).toEqual([
      [
        "GET",
        `${SUPABASE_URL}/storage/v1/object/info/shop-photos/${SHOP}/${FILE}`,
      ],
    ]);
    expect(storage.requests.some((r) => r.url.includes("/list/"))).toBe(false);
  });

  it("when Storage can't say whether the file is gone, it is kept", async () => {
    storage.add("shop-photos", `${SHOP}/${FILE}`);
    storage.refuseRemove = true;
    storage.fail.list = true;
    storage.fail.info = true;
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
    storage.fail.info = true;
    const { deletePhotos } = await load();
    const result = await deletePhotos({ bucket: "shop-photos", shopId: SHOP }, [
      `${SHOP}/${FILE}`,
    ]);
    const seen = JSON.stringify([result, logged]);
    expect(seen).not.toContain(SERVICE_KEY);
    expect(logged.length).toBeGreaterThan(0);
    // Issue #280 point 2: JSON.stringify drops an Error's message, so every
    // line logged is also checked whole: the one message and its four keys.
    expect(logged).toEqual([
      [
        "[storage] photo delete failed",
        {
          bucket: "shop-photos",
          count: 1,
          reason: "still_stored",
          status: 500,
        },
      ],
    ]);
  });

  it("the module hands out no Storage client: its exports are the two deletes and the path check", async () => {
    expect(Object.keys(await load()).sort()).toEqual([
      "deletePhotoFolder",
      "deletePhotos",
      "isPhotoInScope",
    ]);
  });

  describe("the exact-name check (issue #280 point 6): a file remove() did not answer for is looked up by info()", () => {
    // Hex letters, so the name has many upper-case twins.
    const HEX = "abcdefab-cdef-4abc-8def-abcdefabcdef.webp";
    const path = `${SHOP}/${HEX}`;
    const shop = { bucket: "shop-photos", shopId: SHOP } as const;
    /** `n` names that differ from HEX only in case, each with an upper-case letter. */
    const twins = (n: number) => {
      const letters = [...HEX].flatMap((c, i) => (/[a-z]/.test(c) ? [i] : []));
      return Array.from({ length: n }, (_, k) => {
        const chars = [...HEX];
        letters.forEach((at, bit) => {
          if (((k + 1) >> bit) & 1) chars[at] = chars[at].toUpperCase();
        });
        return `${SHOP}/${chars.join("")}`;
      });
    };

    it("looks the file up by its exact path, with the service role, and lists nothing", async () => {
      storage.refuseRemove = true;
      storage.add("shop-photos", path);
      const { deletePhotos } = await load();
      await deletePhotos(shop, [path]);
      const lookups = storage.requests.filter((r) => r.method !== "DELETE");
      expect(lookups).toEqual([
        {
          method: "GET",
          url: `${SUPABASE_URL}/storage/v1/object/info/shop-photos/${path}`,
          apikey: SERVICE_KEY,
          body: null,
        },
      ]);
    });

    it("the file there behind 120 upper-case twins that sort before it is kept", async () => {
      storage.refuseRemove = true;
      storage.add("shop-photos", path, ...twins(120));
      const { deletePhotos } = await load();
      expect(await deletePhotos(shop, [path])).toEqual({
        ok: false,
        kept: [path],
      });
    });

    it("an upper-case twin is not the file: the file gone counts as deleted, and the twin stays", async () => {
      const [twin] = twins(1);
      storage.add("shop-photos", twin);
      const { deletePhotos } = await load();
      expect(await deletePhotos(shop, [path])).toEqual({ ok: true });
      expect(storage.has("shop-photos", twin)).toBe(true);
    });

    // The file is gone in each, so only the answer can keep it.
    const notFound = (code: string, statusCode = "404") => ({
      statusCode,
      error: "not_found",
      message: "Object not found",
      code,
    });
    it.each<[string, FakeStorage["infoAnswer"] | "outage"]>([
      ["Storage's 500", "outage"],
      ["a 503 with no JSON body", { status: 503, body: "Service Unavailable" }],
      [
        "a 401",
        {
          status: 401,
          body: {
            statusCode: "401",
            error: "Unauthorized",
            message: "Invalid JWT",
            code: "InvalidJWT",
          },
        },
      ],
      [
        "a 403",
        {
          status: 403,
          body: {
            statusCode: "403",
            error: "Forbidden",
            message: "Access denied",
            code: "AccessDenied",
          },
        },
      ],
      [
        "no such bucket (HTTP 400, code NoSuchBucket)",
        { status: 400, body: notFound("NoSuchBucket") },
      ],
      [
        "an HTTP 404 with code NoSuchBucket",
        { status: 404, body: notFound("NoSuchBucket") },
      ],
      [
        "an HTTP 404 with another code",
        { status: 404, body: notFound("InvalidKey") },
      ],
      [
        "an HTTP 404 with no code",
        {
          status: 404,
          body: { statusCode: "404", error: "not_found", message: "Not Found" },
        },
      ],
      [
        "an HTTP 410 with code NoSuchKey",
        { status: 410, body: notFound("NoSuchKey", "410") },
      ],
      [
        "an HTTP 500 with code NoSuchKey",
        { status: 500, body: notFound("NoSuchKey", "500") },
      ],
      [
        "an HTTP 400 with no code",
        {
          status: 400,
          body: {
            statusCode: "400",
            error: "Bad Request",
            message: "Bad Request",
          },
        },
      ],
      ["an answer that isn't JSON", { status: 200, body: "<html></html>" }],
      ["an empty answer (null)", { status: 200, body: "null" }],
      ["a network error", "network"],
      [
        // storage-js's key conversion recurses, and rethrows what it throws.
        "an answer storage-js throws on (JSON nested 50,000 deep)",
        { status: 200, body: "[".repeat(50_000) + "]".repeat(50_000) },
      ],
    ])(
      "%s: Storage can't say the file is gone, so it is kept",
      async (_, answer) => {
        if (answer === "outage") storage.fail.info = true;
        else storage.infoAnswer = answer;
        const { deletePhotos } = await load();
        expect(await deletePhotos(shop, [path])).toEqual({
          ok: false,
          kept: [path],
        });
      },
    );

    // "Gone" is exactly HTTP 400 or 404, each with code NoSuchKey (Mark,
    // 16 Dec 2026): local Storage v1.82.1 answers 400; hosted Storage's
    // answer hasn't been observed. The body's statusCode doesn't count.
    it.each<[string, FakeStorage["infoAnswer"]]>([
      [
        "an HTTP 400 with code NoSuchKey (local Storage v1.82.1)",
        { status: 400, body: notFound("NoSuchKey") },
      ],
      [
        "an HTTP 404 with code NoSuchKey",
        { status: 404, body: notFound("NoSuchKey") },
      ],
      [
        "an HTTP 400 with code NoSuchKey and statusCode 400",
        { status: 400, body: notFound("NoSuchKey", "400") },
      ],
    ])("%s: the file is gone, so it counts as deleted", async (_, answer) => {
      storage.refuseRemove = true;
      storage.infoAnswer = answer;
      const { deletePhotos } = await load();
      expect(await deletePhotos(shop, [path])).toEqual({ ok: true });
    });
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
