import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { MAX_FILE_BYTES, carriesCameraData, sniff } from "./sniff";
import { fingerprintOf, shrinkPhoto, targetSize, type Picture } from "./shrink";

/** A JPEG by its parts, as a canvas makes one: the first bytes, a JFIF segment, the start of the picture's data. */
const JPEG_HEAD = [0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0];
const SCAN = [0xff, 0xda, 0, 2];
const jpeg = (size: number) => {
  const bytes = new Uint8Array(size);
  bytes.set([...JPEG_HEAD, ...SCAN].slice(0, size));
  return bytes;
};
const segment = (marker: number, body: number[]) => [0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body];
const ascii = (text: string) => [...new TextEncoder().encode(text)];
/** An EXIF part: a TIFF header, one directory that says how the picture is turned, then `more`. */
const exifPart = (turn: number | null, more = "") =>
  segment(0xe1, [
    ...ascii("Exif\0\0"),
    ...[0x49, 0x49, 0x2a, 0, 8, 0, 0, 0],
    ...(turn === null ? [0, 0] : [1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, turn, 0, 0, 0]),
    ...[0, 0, 0, 0],
    ...ascii(more),
  ]);
/** A canvas that gives back exactly these bytes. */
const canvasGiving = (bytes: number[]) => async (): Promise<Picture> => ({
  width: 800,
  height: 600,
  encode: async () => new Uint8Array(bytes),
});
const DATA = [1, 2, 3, 4, 5, 0xff, 0x00, 6, 0xff, 0xd9];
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

  it("a small JPEG is redrawn too: what is sent is never the file as it was chosen, so the place where it was taken stays behind", async () => {
    // A JPEG that carries where it was taken (EXIF), small in both senses.
    const original = jpeg(300_000);
    const place = new TextEncoder().encode("Exif\0\0GPS 13.7563N 100.5018E");
    original.set(place, 20);
    const { asked, decode } = picture(1200, 900, () => 999);
    const done = await shrinkPhoto(original, decode);
    if (!done.ok) throw new Error(done.reason);
    expect(asked).toEqual([{ width: 1200, height: 900, quality: 0.85 }]);
    expect(done.bytes).not.toBe(original);
    const sent = Buffer.from(done.bytes).toString("latin1");
    expect(sent).not.toContain("Exif");
    expect(sent).not.toContain("13.7563N");
    // The fingerprint is still the original's.
    expect(done.fingerprint).toBe(createHash("sha256").update(original).digest("hex"));
  });

  it("a PNG and a WebP are redrawn as JPEG", async () => {
    for (const head of [[0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]]) {
      const original = new Uint8Array(50_000);
      original.set(head);
      const { asked, decode } = picture(640, 480, () => 40_000);
      const done = await shrinkPhoto(original, decode);
      if (!done.ok) throw new Error(done.reason);
      expect(asked.length).toBe(1);
      expect(sniff(done.bytes)).toBe("image/jpeg");
    }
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

  it("not a picture at all: refused before anything is sent", async () => {
    const html = new TextEncoder().encode("<html></html>");
    const { decode } = picture(1, 1, () => 1);
    expect(await shrinkPhoto(html, decode)).toEqual({ ok: false, reason: "not_a_photo" });
  });

  // Its own limit: it works through photos of 6 MB, byte by byte.
  it("a photo the browser can't redraw is refused in words, never sent as it is: large or small", async () => {
    const cantRead = async (): Promise<Picture> => {
      throw new Error("decode");
    };
    const cantDraw = async (): Promise<Picture> => ({
      width: 800,
      height: 600,
      encode: async () => {
        throw new Error("no canvas");
      },
    });
    // A canvas that gives back something that is no JPEG (or the photo itself).
    const original = jpeg(200_000);
    const givesBack = (bytes: Uint8Array) => async (): Promise<Picture> => ({ width: 800, height: 600, encode: async () => bytes });
    for (const size of [200_000, 6_000_000])
      for (const decode of [cantRead, cantDraw, givesBack(new TextEncoder().encode("data:,")), givesBack(new Uint8Array())])
        expect(await shrinkPhoto(jpeg(size), decode)).toEqual({ ok: false, reason: "cant_redraw" });
    expect(await shrinkPhoto(original, givesBack(original))).toEqual({ ok: false, reason: "cant_redraw" });
  }, 30_000);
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

// The second look (24 Dec 2026), cure 3: Safari on an iPhone may write an EXIF
// part into the JPEG its canvas makes. The server refuses a picture with one;
// so the shrinker takes every such part out before anything is sent.
describe("shrinkPhoto: a canvas that writes an EXIF part into its own JPEG", () => {
  const plain = [...JPEG_HEAD, ...SCAN, ...DATA];

  it.each([
    ["without a place", exifPart(1)],
    ["with a place", exifPart(1, "GPSLatitude 13.7563 N GPSLongitude 100.5018 E")],
    ["with no word on turning", exifPart(null, "GPS 13.7563")],
  ])("an EXIF part %s: it is sent, and nothing of the part is left", async (_name, part) => {
    const made = [...JPEG_HEAD.slice(0, 2), ...part, ...JPEG_HEAD.slice(2), ...SCAN, ...DATA];
    expect(carriesCameraData(new Uint8Array(made), "image/jpeg")).toBe(true);
    const done = await shrinkPhoto(jpeg(50_000), canvasGiving(made));
    if (!done.ok) throw new Error(done.reason);
    // Exactly the canvas's picture without that part: the server takes it.
    expect([...done.bytes]).toEqual(plain);
    expect(carriesCameraData(done.bytes, "image/jpeg")).toBe(false);
    const sent = Buffer.from(done.bytes).toString("latin1");
    expect(sent).not.toContain("Exif");
    expect(sent).not.toContain("13.7563");
  });

  it("several parts, EXIF and XMP, between the other segments: all are taken out", async () => {
    const xmp = segment(0xe1, ascii("http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>"));
    const made = [...JPEG_HEAD.slice(0, 2), ...exifPart(1, "GPS"), ...JPEG_HEAD.slice(2), ...xmp, ...SCAN, ...DATA];
    const done = await shrinkPhoto(jpeg(50_000), canvasGiving(made));
    if (!done.ok) throw new Error(done.reason);
    expect([...done.bytes]).toEqual(plain);
  });

  it("a canvas's JPEG without such a part is sent as the canvas made it", async () => {
    const done = await shrinkPhoto(jpeg(50_000), canvasGiving(plain));
    if (!done.ok) throw new Error(done.reason);
    expect([...done.bytes]).toEqual(plain);
  });

  it("a part that says the picture is turned: refused in words, never stored sideways", async () => {
    for (const turn of [3, 6, 8]) {
      const made = [...JPEG_HEAD.slice(0, 2), ...exifPart(turn), ...JPEG_HEAD.slice(2), ...SCAN, ...DATA];
      expect(await shrinkPhoto(jpeg(50_000), canvasGiving(made))).toEqual({ ok: false, reason: "cant_redraw" });
    }
  });

  it("a JPEG whose parts can't be followed is refused in words", async () => {
    const made = [...JPEG_HEAD.slice(0, 2), 0xff, 0xe1, 0xff, 0xff, 1, 2, 3];
    expect(await shrinkPhoto(jpeg(50_000), canvasGiving(made))).toEqual({ ok: false, reason: "cant_redraw" });
  });
});
