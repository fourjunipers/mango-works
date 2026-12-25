import { describe, expect, it } from "vitest";
import { carriesCameraData, withoutCameraData } from "./sniff";

/**
 * "The place where it was taken never reaches Drive": our page redraws every
 * photo (shrink.ts), and the server refuses a picture that still carries
 * what a camera writes into it (EXIF, XMP), so a request made by other means
 * than our page can't bring a place along either.
 */
const text = (s: string) => [...new TextEncoder().encode(s)];
const be16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];
const be32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const le32 = (n: number) => be32(n).reverse();

const jpegSegment = (marker: number, body: number[]) => [0xff, marker, ...be16(body.length + 2), ...body];
const jpeg = (...segments: number[][]) =>
  new Uint8Array([0xff, 0xd8, ...segments.flat(), 0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9]);
const JFIF = jpegSegment(0xe0, [...text("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0]);
const QUANT = jpegSegment(0xdb, new Array(65).fill(1));

const pngChunk = (type: string, body: number[]) => [...be32(body.length), ...text(type), ...body, 0, 0, 0, 0];
const png = (...chunks: number[][]) =>
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...chunks.flat(), ...pngChunk("IEND", [])]);
const IHDR = pngChunk("IHDR", new Array(13).fill(0));

const riffChunk = (type: string, body: number[]) => [...text(type), ...le32(body.length), ...body, ...(body.length % 2 ? [0] : [])];
const webp = (...chunks: number[][]) => {
  const body = [...text("WEBP"), ...chunks.flat()];
  return new Uint8Array([...text("RIFF"), ...le32(body.length), ...body]);
};

describe("carriesCameraData", () => {
  it("a JPEG as a canvas makes it carries none", () => {
    expect(carriesCameraData(jpeg(JFIF, QUANT), "image/jpeg")).toBe(false);
  });

  it("a JPEG with EXIF or XMP (APP1), wherever the segment stands, does", () => {
    const exif = jpegSegment(0xe1, [...text("Exif\0\0"), ...text("GPS 13.7563N")]);
    const xmp = jpegSegment(0xe1, text("http://ns.adobe.com/xap/1.0/\0<x:xmpmeta/>"));
    expect(carriesCameraData(jpeg(exif, JFIF, QUANT), "image/jpeg")).toBe(true);
    expect(carriesCameraData(jpeg(JFIF, QUANT, exif), "image/jpeg")).toBe(true);
    expect(carriesCameraData(jpeg(JFIF, xmp), "image/jpeg")).toBe(true);
  });

  it("a JPEG whose segments can't be followed to the picture is treated as carrying some", () => {
    expect(carriesCameraData(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff, 1, 2, 3]), "image/jpeg")).toBe(true);
    expect(carriesCameraData(new Uint8Array([0xff, 0xd8, 0xff]), "image/jpeg")).toBe(true);
    expect(carriesCameraData(new Uint8Array([0xff, 0xd8, 0x00, 0x01, 0x02, 0x03]), "image/jpeg")).toBe(true);
  });

  it("a PNG: plain none; with an eXIf or a text chunk it does", () => {
    expect(carriesCameraData(png(IHDR, pngChunk("IDAT", [1, 2, 3])), "image/png")).toBe(false);
    for (const type of ["eXIf", "iTXt", "tEXt", "zTXt"])
      expect(carriesCameraData(png(IHDR, pngChunk(type, text("GPS")), pngChunk("IDAT", [1])), "image/png"), type).toBe(true);
    // After the picture too.
    expect(carriesCameraData(png(IHDR, pngChunk("IDAT", [1]), pngChunk("eXIf", [1])), "image/png")).toBe(true);
    // Cut short.
    expect(carriesCameraData(png(IHDR).subarray(0, 20), "image/png")).toBe(true);
  });

  it("a WebP: plain none; with an EXIF or XMP chunk it does", () => {
    expect(carriesCameraData(webp(riffChunk("VP8 ", [1, 2, 3])), "image/webp")).toBe(false);
    expect(carriesCameraData(webp(riffChunk("VP8X", [0, 0, 0, 0]), riffChunk("VP8 ", [1, 2]), riffChunk("EXIF", text("GPS"))), "image/webp")).toBe(true);
    expect(carriesCameraData(webp(riffChunk("VP8 ", [1, 2]), riffChunk("XMP ", text("<x/>"))), "image/webp")).toBe(true);
    expect(carriesCameraData(webp(riffChunk("VP8 ", [1, 2, 3])).subarray(0, 14), "image/webp")).toBe(true);
  });

  it("a PDF is not a picture: it stays as it is", () => {
    expect(carriesCameraData(new Uint8Array(text("%PDF-1.7 Exif GPS")), "application/pdf")).toBe(false);
  });
});

// Cure 3 of the second look: the shrinker takes these parts out of what a
// canvas made (shrink.ts). For all three kinds of picture.
describe("withoutCameraData", () => {
  const exif = jpegSegment(0xe1, [...text("Exif\0\0"), ...text("GPS 13.7563N")]);

  it("a JPEG: every APP1 part goes, the rest stays byte for byte", () => {
    const plain = jpeg(JFIF, QUANT);
    expect(withoutCameraData(jpeg(exif, JFIF, exif, QUANT), "image/jpeg")).toEqual({ bytes: plain, turn: null });
    expect(withoutCameraData(plain, "image/jpeg")).toEqual({ bytes: plain, turn: null });
  });

  it("a JPEG: how the part said the picture is turned is handed on", () => {
    const turned = jpegSegment(0xe1, [...text("Exif\0\0"), 0x4d, 0x4d, 0, 0x2a, 0, 0, 0, 8, 0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0]);
    expect(withoutCameraData(jpeg(turned, JFIF), "image/jpeg")).toEqual({ bytes: jpeg(JFIF), turn: 6 });
  });

  it("a JPEG whose parts can't be followed: null", () => {
    expect(withoutCameraData(new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0xff, 0xff, 1, 2, 3]), "image/jpeg")).toBeNull();
    expect(withoutCameraData(new Uint8Array([0xff, 0xd8, 0xff]), "image/jpeg")).toBeNull();
  });

  it("a PNG: eXIf and the text chunks go", () => {
    const plain = png(IHDR, pngChunk("IDAT", [1, 2, 3]));
    const made = png(IHDR, pngChunk("eXIf", text("GPS")), pngChunk("tEXt", [1]), pngChunk("IDAT", [1, 2, 3]), pngChunk("iTXt", [2]), pngChunk("zTXt", [3]));
    expect(withoutCameraData(made, "image/png")).toEqual({ bytes: plain, turn: null });
    expect(withoutCameraData(png(IHDR).subarray(0, 20), "image/png")).toBeNull();
  });

  it("a WebP: the EXIF and XMP chunks go, the length in front is right again, and the header says so", () => {
    const made = webp(riffChunk("VP8X", [0x0c, 0, 0, 0, 1, 0, 0, 1, 0, 0]), riffChunk("VP8 ", [1, 2, 3]), riffChunk("EXIF", text("GPS")), riffChunk("XMP ", text("<x/>")));
    const plain = webp(riffChunk("VP8X", [0x00, 0, 0, 0, 1, 0, 0, 1, 0, 0]), riffChunk("VP8 ", [1, 2, 3]));
    const got = withoutCameraData(made, "image/webp");
    expect(got).toEqual({ bytes: plain, turn: null });
    expect(carriesCameraData(got!.bytes, "image/webp")).toBe(false);
    expect(withoutCameraData(webp(riffChunk("VP8 ", [1, 2, 3])).subarray(0, 14), "image/webp")).toBeNull();
  });
});
