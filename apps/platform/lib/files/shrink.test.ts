import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { MAX_FILE_BYTES, sniff } from "./sniff";
import { fingerprintOf, shrinkPhoto, targetSize, type Picture } from "./shrink";

const jpeg = (size: number) => {
  const bytes = new Uint8Array(size);
  bytes.set([0xff, 0xd8, 0xff, 0xe0]);
  return bytes;
};
/** A stand-in for the browser's canvas: says what it was asked, gives back a JPEG of a chosen size. */
const picture = (width: number, height: number, sizeAt: (quality: number, w: number) => number) => {
  const asked: { width: number; height: number; quality: number }[] = [];
  const decode = async (): Promise<Picture> => ({
    width,
    height,
    encode: async (w, h, quality) => {
      asked.push({ width: w, height: h, quality });
      return jpeg(sizeAt(quality, w));
    },
  });
  return { asked, decode };
};

describe("targetSize: the longest edge becomes 2048, never larger than it was", () => {
  it("a phone's photo, upright and lying", () => {
    expect(targetSize(4032, 3024)).toEqual({ width: 2048, height: 1536 });
    expect(targetSize(3024, 4032)).toEqual({ width: 1536, height: 2048 });
  });
  it("a small picture keeps its size", () => {
    expect(targetSize(800, 600)).toEqual({ width: 800, height: 600 });
    expect(targetSize(2048, 10)).toEqual({ width: 2048, height: 10 });
  });
  it("a very long strip never loses its short edge", () => {
    expect(targetSize(20480, 5)).toEqual({ width: 2048, height: 1 });
  });
});

describe("fingerprintOf: SHA-256 of the original, hex", () => {
  it("is the checksum of the bytes as they were chosen", async () => {
    const bytes = jpeg(1000);
    expect(await fingerprintOf(bytes)).toBe(createHash("sha256").update(bytes).digest("hex"));
    // Every length around a block's edge, and a photo of some megabytes.
    for (const size of [0, 1, 55, 56, 57, 63, 64, 65, 119, 120, 128, 3_000_001]) {
      const some = new Uint8Array(size).map((_, i) => (i * 31 + size) & 0xff);
      expect(await fingerprintOf(some)).toBe(createHash("sha256").update(some).digest("hex"));
    }
  });
});

describe("shrinkPhoto", () => {
  it("a large photo is drawn at 2048 and sent as JPEG; the fingerprint is the original's", async () => {
    const original = jpeg(7_000_000);
    const { asked, decode } = picture(4032, 3024, () => 600_000);
    const done = await shrinkPhoto(original, decode);
    if (!done.ok) throw new Error(done.reason);
    expect(asked).toEqual([{ width: 2048, height: 1536, quality: 0.85 }]);
    expect(sniff(done.bytes)).toBe("image/jpeg");
    expect(done.bytes.length).toBe(600_000);
    expect(done.fingerprint).toBe(createHash("sha256").update(original).digest("hex"));
  });

  it("a small JPEG is sent as it is: nothing is drawn", async () => {
    const original = jpeg(300_000);
    const { asked, decode } = picture(1200, 900, () => 999);
    const done = await shrinkPhoto(original, decode);
    if (!done.ok) throw new Error(done.reason);
    expect(asked).toEqual([]);
    expect(done.bytes).toBe(original);
  });

  it("still too heavy: lower quality, then smaller, until it fits in 4 MB", async () => {
    const { asked, decode } = picture(4032, 3024, (quality, w) => (w > 1600 ? (quality > 0.6 ? 6_000_000 : 4_500_000) : 2_000_000));
    const done = await shrinkPhoto(jpeg(9_000_000), decode);
    if (!done.ok) throw new Error(done.reason);
    expect(done.bytes.length).toBeLessThanOrEqual(MAX_FILE_BYTES);
    expect(asked.map((a) => [a.width, a.quality])).toEqual([
      [2048, 0.85],
      [2048, 0.7],
      [2048, 0.55],
      [1536, 0.7],
    ]);
  });

  it("never fits: said so, and nothing to send", async () => {
    const { decode } = picture(4032, 3024, () => 5_000_000);
    expect(await shrinkPhoto(jpeg(9_000_000), decode)).toEqual({ ok: false, reason: "too_big" });
  });

  it("a PDF is never drawn: sent as it is if it fits, refused if not", async () => {
    const pdf = new Uint8Array(200_000);
    pdf.set([0x25, 0x50, 0x44, 0x46, 0x2d]);
    const { asked, decode } = picture(1, 1, () => 1);
    const done = await shrinkPhoto(pdf, decode);
    expect(done.ok && done.bytes).toBe(pdf);
    expect(asked).toEqual([]);
    const heavy = new Uint8Array(MAX_FILE_BYTES + 1);
    heavy.set([0x25, 0x50, 0x44, 0x46, 0x2d]);
    expect(await shrinkPhoto(heavy, decode)).toEqual({ ok: false, reason: "too_big" });
  });

  it("not a picture at all, or one the browser can't read: refused before anything is sent", async () => {
    const html = new TextEncoder().encode("<html></html>");
    const { decode } = picture(1, 1, () => 1);
    expect(await shrinkPhoto(html, decode)).toEqual({ ok: false, reason: "not_a_photo" });
    const broken = async (): Promise<Picture> => {
      throw new Error("decode");
    };
    expect(await shrinkPhoto(jpeg(6_000_000), broken)).toEqual({ ok: false, reason: "not_a_photo" });
  });
});

describe("sniff: what a file is, by its first bytes", () => {
  it("knows the four kinds and nothing else", () => {
    expect(sniff(jpeg(10))).toBe("image/jpeg");
    expect(sniff(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))).toBe("image/png");
    expect(sniff(new TextEncoder().encode("RIFF\0\0\0\0WEBPVP8 "))).toBe("image/webp");
    expect(sniff(new TextEncoder().encode("%PDF-1.7"))).toBe("application/pdf");
    expect(sniff(new TextEncoder().encode("RIFF\0\0\0\0WAVE"))).toBeNull();
    expect(sniff(new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'/>"))).toBeNull();
    expect(sniff(new TextEncoder().encode("GIF89a"))).toBeNull();
    expect(sniff(new Uint8Array())).toBeNull();
  });
});
