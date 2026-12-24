/**
 * The shrinker in a real browser (lib/files/shrink.ts with its real canvas):
 * "the place where it was taken never reaches Drive" (the building plan,
 * revision 2, section 3). shrink.test.ts holds the rules with a stand-in
 * canvas; this file shows that the browser's own redraw leaves nothing of a
 * photo's EXIF behind, for a small JPEG too.
 *
 * It needs a Chromium browser on the machine: the installed Edge or Chrome,
 * or Playwright's own. Where none starts, it is skipped and says so.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "@playwright/test";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const HERE = join(process.cwd(), "lib", "files");
/** One module of ours as the browser loads it: types taken off, nothing else changed. */
const asModule = (file: string) =>
  ts
    .transpileModule(readFileSync(join(HERE, file), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    })
    .outputText.replace(/from "\.\/sniff"/g, 'from "./sniff.js"');

let browser: Browser | null = null;
let page: Page;

beforeAll(async () => {
  for (const channel of ["msedge", "chrome", undefined]) {
    try {
      browser = await chromium.launch({ channel, headless: true });
      break;
    } catch {
      browser = null;
    }
  }
  if (!browser) {
    console.warn("shrink.browser.test.ts: no Chromium browser starts on this machine; skipped.");
    return;
  }
  page = await browser.newPage();
  // A made-up site that serves our two modules and nothing else.
  await page.route("https://shrink.test/**", (route) => {
    const name = new URL(route.request().url()).pathname;
    if (name === "/") return route.fulfill({ contentType: "text/html", body: "<!doctype html><title>shrink</title>" });
    if (name === "/shrink.js") return route.fulfill({ contentType: "text/javascript", body: asModule("shrink.ts") });
    if (name === "/sniff.js") return route.fulfill({ contentType: "text/javascript", body: asModule("sniff.ts") });
    return route.fulfill({ status: 404, body: "" });
  });
  await page.goto("https://shrink.test/");
}, 60_000);

afterAll(async () => {
  await browser?.close();
}, 60_000);

type Shrunk =
  | { ok: false; reason: string }
  | {
      ok: true;
      originalHasPlace: boolean;
      originalSize: number;
      sentIsOriginal: boolean;
      sentHasExif: boolean;
      sentHasPlace: boolean;
      sentStartsAsJpeg: boolean;
      width: number;
      height: number;
      fingerprint: string;
    };

// Plain JavaScript as text: the test runner must not rewrite what runs in the page.
const IN_PAGE = String.raw`async ([w, h]) => {
  const { shrinkPhoto, browserPicture } = await import("https://shrink.test/shrink.js");
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const context = canvas.getContext("2d");
  const colours = context.createLinearGradient(0, 0, w, h);
  colours.addColorStop(0, "#135");
  colours.addColorStop(1, "#fc3");
  context.fillStyle = colours;
  context.fillRect(0, 0, w, h);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
  const plain = new Uint8Array(await blob.arrayBuffer());

  // An EXIF segment right after the JPEG's first two bytes: a TIFF header,
  // an empty directory, and the place as text.
  const place = "GPSLatitude 13.7563 N GPSLongitude 100.5018 E";
  const tiff = [0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00];
  const body = [...new TextEncoder().encode("Exif"), 0, 0, ...tiff, ...new TextEncoder().encode(place)];
  const segment = [0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body];
  const original = new Uint8Array(plain.length + segment.length);
  original.set(plain.subarray(0, 2));
  original.set(segment, 2);
  original.set(plain.subarray(2), 2 + segment.length);

  const text = (bytes) => Array.from(bytes, (b) => String.fromCharCode(b)).join("");
  const done = await shrinkPhoto(original, browserPicture);
  if (!done.ok) return { ok: false, reason: done.reason };
  const out = await createImageBitmap(new Blob([done.bytes]));
  return {
    ok: true,
    originalHasPlace: text(original).includes("13.7563") && text(original).includes("Exif"),
    originalSize: original.length,
    sentIsOriginal: done.bytes.length === original.length && done.bytes.every((b, i) => b === original[i]),
    sentHasExif: text(done.bytes).includes("Exif"),
    sentHasPlace: text(done.bytes).includes("13.7563") || text(done.bytes).includes("GPS"),
    sentStartsAsJpeg: done.bytes[0] === 0xff && done.bytes[1] === 0xd8 && done.bytes[2] === 0xff,
    width: out.width,
    height: out.height,
    fingerprint: done.fingerprint,
  };
}`;

/**
 * In the page: a JPEG of `width` by `height` that carries a place in its
 * EXIF, shrunk by our code. Answers what went in and what came out.
 */
const shrunk = (width: number, height: number) =>
  page.evaluate(`(${IN_PAGE})([${width}, ${height}])`) as Promise<Shrunk>;

describe("the browser's own redraw", () => {
  it("a small JPEG with a place in its EXIF: nothing of it is left in what is sent", async (context) => {
    if (!browser) return context.skip();
    const got = await shrunk(400, 300);
    if (!got.ok) throw new Error(got.reason);
    expect(got.originalHasPlace).toBe(true);
    expect(got.originalSize).toBeLessThan(1_000_000);
    expect(got).toMatchObject({
      sentIsOriginal: false,
      sentHasExif: false,
      sentHasPlace: false,
      sentStartsAsJpeg: true,
      width: 400,
      height: 300,
    });
    expect(got.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it("a phone's photo: longest edge 2048, and nothing of its EXIF", async (context) => {
    if (!browser) return context.skip();
    const got = await shrunk(4032, 3024);
    if (!got.ok) throw new Error(got.reason);
    expect(got).toMatchObject({ sentHasExif: false, sentHasPlace: false, sentStartsAsJpeg: true, width: 2048, height: 1536 });
  });
});

// The second look (24 Dec 2026), cure 3. Safari on an iPhone may write an
// EXIF part into the JPEG its canvas makes; no Chromium does, so here the
// real canvas's JPEG gets one put in before our shrinker sees it.
const WITH_CANVAS_EXIF = String.raw`async ([w, h, turn, place]) => {
  const { shrinkPhoto, browserPicture } = await import("https://shrink.test/shrink.js");
  const text = (bytes) => Array.from(bytes, (b) => String.fromCharCode(b)).join("");
  const exif = (orientation, more) => {
    const body = [
      ...new TextEncoder().encode("Exif"), 0, 0,
      0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00,
      0x01, 0x00, 0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, orientation, 0x00, 0x00, 0x00,
      0x00, 0x00, 0x00, 0x00,
      ...new TextEncoder().encode(more),
    ];
    return [0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 0xff, ...body];
  };
  const withPart = (jpeg, part) => {
    const out = new Uint8Array(jpeg.length + part.length);
    out.set(jpeg.subarray(0, 2));
    out.set(part, 2);
    out.set(jpeg.subarray(2), 2 + part.length);
    return out;
  };
  // The photo as chosen: w by h in its bytes, lying on its side when turn is 6.
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  const context = canvas.getContext("2d");
  context.fillStyle = "#135";
  context.fillRect(0, 0, w, h);
  context.fillStyle = "#fc3";
  context.fillRect(0, 0, w / 2, h / 2);
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
  const original = withPart(new Uint8Array(await blob.arrayBuffer()), exif(turn, "GPSLatitude 13.7563 N"));

  // A canvas as Safari's may be: its JPEG carries an EXIF part of its own.
  let canvasMade = null;
  const likeSafari = async (bytes) => {
    const picture = await browserPicture(bytes);
    return {
      ...picture,
      encode: async (width, height, quality) => {
        canvasMade = withPart(await picture.encode(width, height, quality), exif(1, place ? "GPSLatitude 13.7563 N" : ""));
        return canvasMade;
      },
    };
  };
  const done = await shrinkPhoto(original, likeSafari);
  if (!done.ok) return { ok: false, reason: done.reason };
  // "The picture still opens": the browser reads what would be sent.
  const out = await createImageBitmap(new Blob([done.bytes]));
  const seen = document.createElement("canvas");
  seen.width = out.width;
  seen.height = out.height;
  seen.getContext("2d").drawImage(out, 0, 0);
  const corner = (x, y) => Array.from(seen.getContext("2d").getImageData(x, y, 1, 1).data.slice(0, 3));
  return {
    ok: true,
    canvasHadExif: text(canvasMade).includes("Exif"),
    canvasHadPlace: text(canvasMade).includes("13.7563"),
    sentHasExif: text(done.bytes).includes("Exif"),
    sentHasPlace: text(done.bytes).includes("13.7563") || text(done.bytes).includes("GPS"),
    sentHasApp1: (() => {
      for (let at = 2; at + 4 <= done.bytes.length && done.bytes[at] === 0xff; ) {
        if (done.bytes[at + 1] === 0xe1) return true;
        if (done.bytes[at + 1] === 0xda) return false;
        at += 2 + ((done.bytes[at + 2] << 8) | done.bytes[at + 3]);
      }
      return true;
    })(),
    shorterBy: canvasMade.length - done.bytes.length,
    width: out.width,
    height: out.height,
    // Which corner is the bright one, in what is sent.
    bright: ["topLeft", "topRight", "bottomRight", "bottomLeft"][
      [corner(5, 5), corner(out.width - 5, 5), corner(out.width - 5, out.height - 5), corner(5, out.height - 5)].findIndex((c) => c[0] > 180)
    ],
  };
}`;

type FromSafari =
  | { ok: false; reason: string }
  | {
      ok: true;
      canvasHadExif: boolean;
      canvasHadPlace: boolean;
      sentHasExif: boolean;
      sentHasPlace: boolean;
      sentHasApp1: boolean;
      shorterBy: number;
      width: number;
      height: number;
      bright: string;
    };

const fromSafari = (width: number, height: number, turn: number, place: boolean) =>
  page.evaluate(`(${WITH_CANVAS_EXIF})([${width}, ${height}, ${turn}, ${place}])`) as Promise<FromSafari>;

describe("a canvas that writes an EXIF part into its own JPEG (Safari on an iPhone)", () => {
  it.each([
    ["without a place", false],
    ["with a place", true],
  ])("an EXIF part %s: the photo is sent, nothing of the part is left, and the picture still opens", async (_name, place) => {
    if (!browser) return;
    const got = await fromSafari(400, 300, 1, place);
    if (!got.ok) throw new Error(got.reason);
    expect(got.canvasHadExif).toBe(true);
    expect(got.canvasHadPlace).toBe(place);
    expect(got).toMatchObject({ sentHasExif: false, sentHasPlace: false, sentHasApp1: false, width: 400, height: 300, bright: "topLeft" });
    expect(got.shorterBy).toBeGreaterThan(20);
  });

  it("a photo taken sideways is stored upright, and without the part", async () => {
    if (!browser) return;
    // 400 by 300 in its bytes, and its EXIF says: turn it a quarter (6).
    const got = await fromSafari(400, 300, 6, true);
    if (!got.ok) throw new Error(got.reason);
    // Upright: 300 by 400, and the corner that was top left is top right.
    expect(got).toMatchObject({ sentHasExif: false, sentHasApp1: false, width: 300, height: 400, bright: "topRight" });
  });
});
