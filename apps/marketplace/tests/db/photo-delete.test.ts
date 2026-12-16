import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { seed, serviceClient, signedInClient, type Db } from "./helpers";

/**
 * Issue #157 against the local Supabase stack's real Storage: why a vendor's
 * deleted photo stayed (a delete with the user's token answers [] and keeps
 * the file: storage.objects has insert and delete policies but no select
 * one), and the storage module's service-role delete, which takes only
 * paths in the folder it is given. Storage is Supabase's, so this file is
 * on the new stack's skip list (stack-skips.ts).
 */

vi.mock("server-only", () => ({}));

const SHOP = "shop-photos";
const MODEL = "model-photos";
const bytes = () =>
  new Blob([new Uint8Array([82, 73, 70, 70])], { type: "image/webp" });

let service: Db;
let owner: Db;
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
});

afterAll(async () => {
  for (const bucket of [SHOP, MODEL]) {
    const paths = made.filter((m) => m.bucket === bucket).map((m) => m.path);
    if (paths.length > 0) await service.storage.from(bucket).remove(paths);
  }
});

describe("the cause: a delete with the owner's own token", () => {
  it("answers [] with no error, and the file stays", async () => {
    const path = file(seed.bsrShop);
    await put(owner, SHOP, path);
    const { data, error } = await owner.storage.from(SHOP).remove([path]);
    expect(error).toBeNull();
    expect(data).toEqual([]);
    expect(await stored(SHOP, path)).toBe(true);
  });

  it("a service-role remove() answers each deleted object by its full path", async () => {
    const path = file(seed.bsrShop);
    await put(owner, SHOP, path);
    const { data, error } = await service.storage.from(SHOP).remove([path]);
    expect(error).toBeNull();
    expect((data ?? []).map((o) => o.name)).toEqual([path]);
  });
});

describe("deletePhotos()", () => {
  it("deletes the shop's own photo", async () => {
    const path = file(seed.bsrShop);
    await put(owner, SHOP, path);
    const { deletePhotos } = await storage();
    expect(
      await deletePhotos({ bucket: SHOP, shopId: seed.bsrShop }, [path]),
    ).toEqual({ ok: true });
    expect(await stored(SHOP, path)).toBe(false);
  });

  it("deletes a model's photo in that model's folder", async () => {
    const path = file(`${seed.bsrShop}/${seed.bsrPcx}`);
    await put(owner, MODEL, path);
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
    await put(owner, MODEL, path);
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

describe("deletePhotoFolder()", () => {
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
});
