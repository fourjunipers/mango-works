import { describe, expect, it } from "vitest";
import { PHOTO_LIMITS, checkPhoto, shrinkProductPhoto } from "./product-photo";
import type { Picture } from "./shrink";

const HEAD = [0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0];
const SCAN = [0xff, 0xda, 0, 2];
const EXIF = [0xff, 0xe1, 0, 0x0a, ...new TextEncoder().encode("Exif\0\0"), 1, 2];
/** The part of a JPEG that says how large the picture is (C0: baseline, C2: progressive). */
const frame = (width: number, height: number, mark = 0xc0) => [
  0xff, mark, 0, 0x0b, 8, height >> 8, height & 255, width >> 8, width & 255, 1, 1, 0x11, 0,
];
const jpeg = (size: number, middle: number[] = frame(1200, 900)) => {
  const bytes = new Uint8Array(size);
  bytes.set([...HEAD, ...middle, ...SCAN]);
  return bytes;
};
/** A stand-in for the browser's canvas, as in shrink.test.ts. */
const canvas = (sizeAt: (width: number, quality: number) => number) => {
  const asked: [number, number, number][] = [];
  const decode = async (): Promise<Picture> => ({
    width: 4000,
    height: 3000,
    encode: async (width, height, quality) => {
      asked.push([width, height, quality]);
      return jpeg(sizeAt(width, quality));
    },
  });
  return { asked, decode };
};

describe("a model's photo in the browser: one for the list, one for the second screen", () => {
  it("is drawn twice, 320 and 1200 wide, each under its limit", async () => {
    const { asked, decode } = canvas((width) => (width === 320 ? 9_000 : 80_000));
    const done = await shrinkProductPhoto(jpeg(6_000_000), decode);
    if (!done.ok) throw new Error(done.reason);
    expect(asked.map(([w, h]) => [w, h])).toEqual([[1200, 900], [320, 240]]);
    expect([done.small.length, done.large.length]).toEqual([9_000, 80_000]);
  });

  it("too heavy: lower quality, then smaller, until both fit", async () => {
    const { decode } = canvas((width, quality) => width * 200 * quality);
    const done = await shrinkProductPhoto(jpeg(6_000_000), decode);
    if (!done.ok) throw new Error(done.reason);
    expect(done.large.length).toBeLessThanOrEqual(PHOTO_LIMITS.large);
    expect(done.small.length).toBeLessThanOrEqual(PHOTO_LIMITS.small);
  });

  it("never fits, no picture, a PDF, one the browser can't read: said so", async () => {
    const heavy = canvas(() => 200_000);
    expect(await shrinkProductPhoto(jpeg(6_000_000), heavy.decode)).toEqual({ ok: false, reason: "too_big" });
    const pdf = new TextEncoder().encode("%PDF-1.7 and so on");
    const html = new TextEncoder().encode("<html></html>");
    for (const other of [pdf, html])
      expect(await shrinkProductPhoto(other, heavy.decode)).toEqual({ ok: false, reason: "not_a_photo" });
    expect(
      await shrinkProductPhoto(jpeg(100), async () => {
        throw new Error("decode");
      }),
    ).toEqual({ ok: false, reason: "cant_redraw" });
  });
});

describe("the same photo again on the server, which trusts none of it", () => {
  it("at most 100 KB, and 20 KB for the list's", () => {
    expect(PHOTO_LIMITS).toEqual({ small: 20 * 1024, large: 100 * 1024 });
    expect(checkPhoto(jpeg(PHOTO_LIMITS.large), "large")).toBeNull();
    expect(checkPhoto(jpeg(PHOTO_LIMITS.large + 1), "large")).toBe("too_big");
    expect(checkPhoto(jpeg(PHOTO_LIMITS.small + 1), "small")).toBe("too_big");
  });

  it("a JPEG by its first bytes, whatever it was called; nothing a camera wrote", () => {
    const png = new Uint8Array(100);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    for (const other of [png, new TextEncoder().encode("<svg/>"), new TextEncoder().encode("%PDF-1.7"), new Uint8Array()])
      expect(checkPhoto(other, "large")).toBe("not_a_photo");
    expect(checkPhoto(jpeg(500, [...EXIF, ...frame(1200, 900)]), "large")).toBe("camera_data");
  });

  it("at most 1,200 on a side, read from the picture itself; one that doesn't say is no photo", () => {
    for (const mark of [0xc0, 0xc1, 0xc2])
      for (const [width, height, wrong] of [
        [1200, 900, null], [900, 1200, null], [1200, 1200, null], [1, 1, null],
        [1201, 10, "too_big"], [10, 1201, "too_big"], [65535, 65535, "too_big"],
        [0, 900, "not_a_photo"], [1200, 0, "not_a_photo"],
      ] as const)
        for (const size of ["small", "large"] as const)
          expect(checkPhoto(jpeg(500, frame(width, height, mark)), size), `${mark} ${width}x${height}`).toBe(wrong);
    // None; cut off in the middle; and two, of which a browser may take either.
    expect(checkPhoto(jpeg(500, []), "large")).toBe("not_a_photo");
    expect(checkPhoto(jpeg(500, [0xff, 0xc0, 0, 5, 8, 0, 9]), "large")).toBe("not_a_photo");
    expect(checkPhoto(jpeg(500, [...frame(100, 100), ...frame(9000, 9000)]), "large")).toBe("not_a_photo");
    // C4 is a table, not a size.
    const table = [0xff, 0xc4, 0, 0x0b, 8, 0xff, 0xff, 0xff, 0xff, 1, 1, 0x11, 0];
    expect(checkPhoto(jpeg(500, [...table, ...frame(1200, 900)]), "large")).toBeNull();
  });
});
