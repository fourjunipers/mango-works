/** The product's photo on the server: who may, and what is taken. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const save = vi.fn();
const role = { current: "owner" };
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@mango/db/product-photos", () => ({ saveProductPhoto: save }));
vi.mock("@/lib/session", () => ({
  requireMembership: async () => ({ membership: { tenant: { id: "t" }, role: role.current } }),
}));
const { saveProductPhotoAction, removeProductPhotoAction } = await import("./photo-actions");

const ID = "7d1c1f6e-0000-4000-8000-000000000001";
const HEAD = [0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0];
/** The part of a JPEG that says how large the picture is (C0: baseline, C2: progressive). */
const frame = (width: number, height: number, mark = 0xc0) => [
  0xff, mark, 0, 0x0b, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0,
];
const jpeg = (size: number, middle: number[] = frame(1200, 900)) => {
  const bytes = new Uint8Array(size);
  bytes.set([...HEAD, ...middle, 0xff, 0xda, 0, 2]);
  return bytes;
};
const form = (small: unknown, large: unknown, id = ID) => {
  const data = new FormData();
  data.set("slug", "shop");
  data.set("id", id);
  for (const [name, value] of [["small", small], ["large", large]] as const)
    if (value instanceof Uint8Array) data.set(name, new Blob([value as Uint8Array<ArrayBuffer>]));
    else if (typeof value === "string") data.set(name, value);
  return data;
};

beforeEach(() => {
  role.current = "owner";
  save.mockReset().mockResolvedValue({ error: null });
});

describe("a model's photo, checked again on the server", () => {
  it("owner and manager: both sizes are saved as they were sent", async () => {
    for (role.current of ["owner", "manager"]) {
      expect(await saveProductPhotoAction(form(jpeg(5_000), jpeg(50_000)))).toBeNull();
      const [id, photo] = save.mock.lastCall!;
      expect([id, photo.small.length, photo.large.length]).toEqual([ID, 5_000, 50_000]);
      expect(await removeProductPhotoAction(form(null, null))).toBeNull();
      expect(save.mock.lastCall).toEqual([ID, null]);
    }
  });

  it("nobody else, and nothing is asked of the database", async () => {
    for (role.current of ["staff", "mechanic", "driver"]) {
      expect(await saveProductPhotoAction(form(jpeg(5_000), jpeg(50_000)))).toBe("not_allowed");
      expect(await removeProductPhotoAction(form(null, null))).toBe("not_allowed");
    }
    expect(save).not.toHaveBeenCalled();
  });

  it("a picture by its first bytes, small enough, with nothing a camera wrote", async () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const exif = [0xff, 0xe1, 0, 0x0a, ...new TextEncoder().encode("Exif\0\0"), 1, 2];
    const good = jpeg(5_000);
    for (const [small, large, word] of [
      [good, png, "not_a_photo"],
      [good, "text", "not_a_photo"],
      [null, good, "not_a_photo"],
      [good, jpeg(100 * 1024 + 1), "too_big"],
      [jpeg(20 * 1024 + 1), good, "too_big"],
      [good, jpeg(5_000, [...exif, ...frame(1200, 900)]), "failed"],
      [good, jpeg(5_000, frame(1201, 900)), "too_big"],
      [jpeg(5_000, frame(320, 1201)), good, "too_big"],
      [good, jpeg(5_000, []), "not_a_photo"],
    ] as const)
      expect(await saveProductPhotoAction(form(small, large)), word).toBe(word);
    expect(await saveProductPhotoAction(form(good, good, "nonsense"))).toBe("failed");
    expect(save).not.toHaveBeenCalled();
  });

  it("the database's refusals in words", async () => {
    for (const [code, word] of [["42501", "not_allowed"], ["22023", "failed"], ["55P03", "failed"]] as const) {
      save.mockResolvedValue({ error: { code, message: "x" } });
      expect(await saveProductPhotoAction(form(jpeg(100), jpeg(100)))).toBe(word);
    }
  });
});
