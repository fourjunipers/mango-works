import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { exactlyOne } from "@mango/db/rows";
import {
  anonClient,
  seed,
  serviceClient,
  signedInClient,
  type Db,
} from "./helpers";

/**
 * Issue #157. Two parts:
 *
 * - **Both stacks:** what keeps a delete inside the caller's own folder
 *   without touching Storage: the database's photo CHECK (a row can only
 *   name files in its own folder), who may change a row's photos, the
 *   module refusing a path outside the folder with nothing sent, and the
 *   booking that makes deleteModel answer hasBookings (23503).
 * - **Supabase only** (the "Storage" describe, each test named in
 *   stack-skips.ts, Mark 16 Dec 2026: the new stack has no Storage): why a
 *   vendor's deleted photo stayed (a delete with the user's token answers
 *   [] and keeps the file: storage.objects has a delete policy for it but
 *   no select one; the files are put there with the service role, since
 *   security fixes 1 took the vendor area's upload policies away), and the module's service-role delete against real
 *   Storage.
 */

vi.mock("server-only", () => ({}));

const SHOP = "shop-photos";
const MODEL = "model-photos";
const bytes = () =>
  new Blob([new Uint8Array([82, 73, 70, 70])], { type: "image/webp" });

let service: Db;
let owner: Db;
let staff: Db;
const made: { bucket: string; path: string }[] = [];

const file = (folder: string) => `${folder}/${randomUUID()}.webp`;

async function put(client: Db, bucket: string, path: string) {
  const { error } = await client.storage
    .from(bucket)
    .upload(path, bytes(), { contentType: "image/webp" });
  expect(error, `upload ${bucket}/${path}`).toBeNull();
  made.push({ bucket, path });
}

/** Whether the file is there, read with the service role: an exact name in its folder. */
async function stored(bucket: string, path: string): Promise<boolean> {
  const cut = path.lastIndexOf("/");
  const { data, error } = await service.storage
    .from(bucket)
    .list(path.slice(0, cut), { search: path.slice(cut + 1) });
  expect(error).toBeNull();
  return (data ?? []).some((e) => e.name === path.slice(cut + 1));
}

const storage = () => import("@mango/db/storage");

beforeAll(async () => {
  service = serviceClient();
  owner = await signedInClient(seed.users.bsrOwner);
  staff = await signedInClient(seed.users.bsrStaff);
});

afterAll(async () => {
  for (const bucket of [SHOP, MODEL]) {
    const paths = made.filter((m) => m.bucket === bucket).map((m) => m.path);
    if (paths.length > 0) await service.storage.from(bucket).remove(paths);
  }
});

const CHECK = "23514";
const FK = "23503";

/** The seeded rows' photos, read with the service role. */
async function photosOf(table: "shops" | "bike_models", id: string) {
  const { data, error } = await exactlyOne(
    service.from(table).select("photos").eq("id", id),
  );
  expect(error).toBeNull();
  return data!.photos;
}

describe("both stacks: a delete can only reach the caller's own folder", () => {
  it("a model row can't name a file in another model's folder of the same shop", async () => {
    const before = await photosOf("bike_models", seed.bsrPcx);
    const { error } = await owner
      .from("bike_models")
      .update({
        photos: [`${seed.bsrShop}/${randomUUID()}/${randomUUID()}.webp`],
      })
      .eq("id", seed.bsrPcx)
      .select("id");
    expect(error?.code).toBe(CHECK);
    expect(await photosOf("bike_models", seed.bsrPcx)).toEqual(before);
  });

  it.each([
    ["another shop's folder", () => `${seed.draftShop}/${randomUUID()}.webp`],
    [
      "a climb out of the folder",
      () => `${seed.bsrShop}/../${seed.draftShop}/x.webp`,
    ],
    [
      "a model's folder",
      () => `${seed.bsrShop}/${seed.bsrPcx}/${randomUUID()}.webp`,
    ],
  ])("a shop row can't name a file in %s", async (_, path) => {
    const { error } = await owner
      .from("shops")
      .update({ photos: [path()] })
      .eq("id", seed.bsrShop)
      .select("id");
    expect(error?.code).toBe(CHECK);
  });

  it("signed out, a shop's photos can't be changed", async () => {
    const before = await photosOf("shops", seed.bsrShop);
    const { data } = await anonClient()
      .from("shops")
      .update({ photos: [] })
      .eq("id", seed.bsrShop)
      .select("id");
    expect(data ?? []).toEqual([]);
    expect(await photosOf("shops", seed.bsrShop)).toEqual(before);
  });

  it("staff can't change the shop's photos (owners only)", async () => {
    const before = await photosOf("shops", seed.bsrShop);
    const { data } = await staff
      .from("shops")
      .update({ photos: [] })
      .eq("id", seed.bsrShop)
      .select("id");
    expect(data ?? []).toEqual([]);
    expect(await photosOf("shops", seed.bsrShop)).toEqual(before);
  });

  it("a model with a booking can't be deleted: 23503, the code deleteModel answers hasBookings for", async () => {
    const { data: booked } = await service
      .from("bookings")
      .select("id")
      .eq("bike_model_id", seed.bsrPcx)
      .limit(1);
    expect(booked).toHaveLength(1);
    const { error } = await owner
      .from("bike_models")
      .delete()
      .eq("id", seed.bsrPcx);
    expect(error?.code).toBe(FK);
    expect(await photosOf("bike_models", seed.bsrPcx)).toBeDefined();
  });

  it.each([
    [
      "another shop's photo",
      () => ({ bucket: SHOP, shopId: seed.bsrShop }) as const,
      () => `${seed.draftShop}/${randomUUID()}.webp`,
    ],
    [
      "a climb out of the folder",
      () => ({ bucket: SHOP, shopId: seed.bsrShop }) as const,
      () => `${seed.bsrShop}/../${seed.draftShop}/${randomUUID()}.webp`,
    ],
    [
      "another model's photo in the same shop",
      () =>
        ({
          bucket: MODEL,
          shopId: seed.bsrShop,
          modelId: seed.bsrPcx,
        }) as const,
      () => `${seed.bsrShop}/${randomUUID()}/${randomUUID()}.webp`,
    ],
  ])("the module refuses %s, with nothing sent", async (_, scope, path) => {
    const sent = vi.spyOn(globalThis, "fetch");
    try {
      const { deletePhotos } = await storage();
      const p = path();
      expect(await deletePhotos(scope(), [p])).toEqual({
        ok: false,
        kept: [p],
      });
      expect(sent).not.toHaveBeenCalled();
    } finally {
      sent.mockRestore();
    }
  });
});

describe("Storage, the cause: a delete with the owner's own token", () => {
  it("answers [] with no error, and the file stays", async () => {
    const path = file(seed.bsrShop);
    await put(service, SHOP, path);
    const { data, error } = await owner.storage.from(SHOP).remove([path]);
    expect(error).toBeNull();
    expect(data).toEqual([]);
    expect(await stored(SHOP, path)).toBe(true);
  });

  it("a service-role remove() answers each deleted object by its full path", async () => {
    const path = file(seed.bsrShop);
    await put(service, SHOP, path);
    const { data, error } = await service.storage.from(SHOP).remove([path]);
    expect(error).toBeNull();
    expect((data ?? []).map((o) => o.name)).toEqual([path]);
  });
});

describe("Storage, deletePhotos()", () => {
  it("deletes the shop's own photo", async () => {
    const path = file(seed.bsrShop);
    await put(service, SHOP, path);
    const { deletePhotos } = await storage();
    expect(
      await deletePhotos({ bucket: SHOP, shopId: seed.bsrShop }, [path]),
    ).toEqual({ ok: true });
    expect(await stored(SHOP, path)).toBe(false);
  });

  it("deletes a model's photo in that model's folder", async () => {
    const path = file(`${seed.bsrShop}/${seed.bsrPcx}`);
    await put(service, MODEL, path);
    const { deletePhotos } = await storage();
    expect(
      await deletePhotos(
        { bucket: MODEL, shopId: seed.bsrShop, modelId: seed.bsrPcx },
        [path],
      ),
    ).toEqual({ ok: true });
    expect(await stored(MODEL, path)).toBe(false);
  });

  it("a file already gone counts as deleted", async () => {
    const { deletePhotos } = await storage();
    expect(
      await deletePhotos({ bucket: SHOP, shopId: seed.bsrShop }, [
        file(seed.bsrShop),
      ]),
    ).toEqual({ ok: true });
  });

  it("list()'s prefix search: a longer name with the same start doesn't keep a file that is gone", async () => {
    const gone = file(seed.bsrShop);
    await put(service, SHOP, `${gone}.bak`);
    const { deletePhotos } = await storage();
    expect(
      await deletePhotos({ bucket: SHOP, shopId: seed.bsrShop }, [gone]),
    ).toEqual({ ok: true });
    expect(await stored(SHOP, `${gone}.bak`)).toBe(true);
  });

  it("the exact-name check: Storage's not-found for the exact name counts as deleted, and its upper-case twin stays", async () => {
    // Issue #280 point 6: a file remove() did not answer for is looked up by
    // info(), and only Storage's own not-found (HTTP 400, statusCode "404",
    // code NoSuchKey) counts as gone. This pins that answer on real Storage,
    // and that the lookup is by the exact name, case included.
    const gone = file(seed.bsrShop);
    const cut = gone.lastIndexOf("/");
    const twin = `${gone.slice(0, cut)}/${gone.slice(cut + 1).toUpperCase()}`;
    await put(service, SHOP, twin);
    const missing = await service.storage.from(SHOP).info(gone);
    expect(missing.data).toBeNull();
    expect({
      name: missing.error?.name,
      status: (missing.error as { status?: unknown } | null)?.status,
      statusCode: (missing.error as { statusCode?: unknown } | null)
        ?.statusCode,
      code: (missing.error as { code?: unknown } | null)?.code,
    }).toEqual({
      name: "StorageApiError",
      status: 400,
      statusCode: "404",
      code: "NoSuchKey",
    });
    const noBucket = await service.storage.from("no-such-bucket").info(gone);
    expect((noBucket.error as { code?: unknown } | null)?.code).toBe(
      "NoSuchBucket",
    );
    const found = await service.storage.from(SHOP).info(twin);
    expect(found.error).toBeNull();
    const { deletePhotos } = await storage();
    expect(
      await deletePhotos({ bucket: SHOP, shopId: seed.bsrShop }, [gone]),
    ).toEqual({ ok: true });
    expect(await stored(SHOP, twin)).toBe(true);
  });

  it("another shop's photo is refused, and stays", async () => {
    const path = file(seed.draftShop);
    await put(service, SHOP, path);
    const { deletePhotos } = await storage();
    expect(
      await deletePhotos({ bucket: SHOP, shopId: seed.bsrShop }, [path]),
    ).toEqual({ ok: false, kept: [path] });
    expect(await stored(SHOP, path)).toBe(true);
  });

  it("a path that climbs out of the shop's folder is refused, and the file stays", async () => {
    const target = file(seed.draftShop);
    await put(service, SHOP, target);
    const climb = `${seed.bsrShop}/../${target}`;
    const { deletePhotos } = await storage();
    expect(
      await deletePhotos({ bucket: SHOP, shopId: seed.bsrShop }, [climb]),
    ).toEqual({ ok: false, kept: [climb] });
    expect(await stored(SHOP, target)).toBe(true);
  });

  it("another model's photo in the same shop is refused, and stays", async () => {
    const other = randomUUID();
    const path = file(`${seed.bsrShop}/${other}`);
    await put(service, MODEL, path);
    const { deletePhotos } = await storage();
    expect(
      await deletePhotos(
        { bucket: MODEL, shopId: seed.bsrShop, modelId: seed.bsrPcx },
        [path],
      ),
    ).toEqual({ ok: false, kept: [path] });
    expect(await stored(MODEL, path)).toBe(true);
  });
});

describe("Storage, deletePhotoFolder()", () => {
  it("empties one shop's folder, subfolders included, and leaves another's", async () => {
    const shop = randomUUID();
    const inside = [
      file(`${shop}/${randomUUID()}`),
      file(`${shop}/${randomUUID()}`),
      `${shop}/stray.png`,
    ];
    for (const p of inside) await put(service, MODEL, p);
    const beside = file(seed.draftShop);
    await put(service, MODEL, beside);
    const { deletePhotoFolder } = await storage();
    expect(await deletePhotoFolder({ bucket: MODEL, shopId: shop })).toEqual({
      ok: true,
    });
    for (const p of inside) expect(await stored(MODEL, p), p).toBe(false);
    expect(await stored(MODEL, beside)).toBe(true);
  });

  it("info() finds a name with ? only by its encoded path", async () => {
    // Issue #284 A. storage-js puts a path into info()'s (and upload()'s)
    // address as it is, so a "?" starts the query: the name must be sent
    // encoded, and Storage decodes each segment. A browser upload may name
    // a file so inside its own shop's folder; deletePhotoFolder() asks
    // info() about each listed name it isn't sure of, encoded.
    const shop = randomUUID();
    const name = "x?y.webp";
    const path = `${shop}/${name}`;
    const sent = `${shop}/${encodeURIComponent(name)}`;
    const { error } = await service.storage
      .from(MODEL)
      .upload(sent, bytes(), { contentType: "image/webp" });
    expect(error).toBeNull();
    made.push({ bucket: MODEL, path });
    const { data: listed, error: listError } = await service.storage
      .from(MODEL)
      .list(shop);
    expect(listError).toBeNull();
    expect((listed ?? []).map((e) => e.name)).toEqual([name]);
    const plain = await service.storage.from(MODEL).info(path);
    expect((plain.error as { code?: unknown } | null)?.code).toBe("NoSuchKey");
    const encoded = await service.storage.from(MODEL).info(sent);
    expect(encoded.error).toBeNull();
    const { deletePhotoFolder } = await storage();
    expect(await deletePhotoFolder({ bucket: MODEL, shopId: shop })).toEqual({
      ok: true,
    });
    expect(await stored(MODEL, path)).toBe(false);
  });
});
