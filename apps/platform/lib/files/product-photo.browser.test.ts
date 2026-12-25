/**
 * The models' photos in a real browser (product-photo.ts with the real
 * canvas): the sizes hold, nothing of the camera is left, and a phone's photo
 * comes out within the limits. It needs a Chromium browser, as
 * shrink.browser.test.ts does; where none starts, it is skipped and says so.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "@playwright/test";
import ts from "typescript";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PHOTO_LIMITS, checkPhoto } from "./product-photo";

const HERE = join(process.cwd(), "lib", "files");
const asModule = (file: string) =>
  ts
    .transpileModule(readFileSync(join(HERE, file), "utf8"), {
      compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
    })
    .outputText.replace(/from "\.\/(sniff|shrink)"/g, 'from "./$1.js"');

let browser: Browser | null = null;
let page: Page;
beforeAll(async () => {
  for (const channel of ["chrome", "msedge", undefined]) {
    browser = await chromium.launch({ channel, headless: true }).catch(() => null);
    if (browser) break;
  }
  if (!browser) return console.warn("product-photo.browser.test.ts: no Chromium browser starts on this machine; skipped.");
  page = await browser.newPage();
  await page.route("https://photo.test/**", (route) => {
    const name = new URL(route.request().url()).pathname.slice(1);
    return name === ""
      ? route.fulfill({ contentType: "text/html", body: "<!doctype html><title>photo</title>" })
      : route.fulfill({ contentType: "text/javascript", body: asModule(name.replace(/\.js$/, ".ts")) });
  });
  await page.goto("https://photo.test/");
}, 60_000);
afterAll(async () => void (await browser?.close()), 60_000);

/** A picture of `width` × `height` with `grain` (0 none, 1 nothing but noise), made into the two photos. */
const made = (width: number, height: number, grain: number) =>
  page.evaluate(
    async ([w, h, g]) => {
      const canvas = new OffscreenCanvas(w, h);
      const context = canvas.getContext("2d")!;
      const sky = context.createLinearGradient(0, 0, 0, h);
      sky.addColorStop(0, "#9cc4e4");
      sky.addColorStop(1, "#7a6a55");
      context.fillStyle = sky;
      context.fillRect(0, 0, w, h);
      context.fillStyle = "#c33";
      for (let n = 0; n < 60; n++) context.fillRect((n * 97) % w, (n * 61) % h, w / 9, h / 14);
      const data = context.getImageData(0, 0, w, h);
      let seed = 7;
      for (let i = 0; i < data.data.length; i++) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff;
        if (i % 4 !== 3) data.data[i] = data.data[i] * (1 - g) + ((seed >> 16) & 255) * g;
      }
      context.putImageData(data, 0, 0);
      const original = new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg", quality: 0.95 })).arrayBuffer());
      const load = new Function("path", "return import(path)") as (path: string) => Promise<Record<string, unknown>>;
      const { shrinkProductPhoto } = (await load("/product-photo.js")) as typeof import("./product-photo");
      const { browserPicture } = (await load("/shrink.js")) as typeof import("./shrink");
      const done = await shrinkProductPhoto(original, browserPicture);
      if (!done.ok) return { ok: false as const, reason: done.reason };
      const size = async (bytes: Uint8Array) => {
        const { width, height } = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]));
        return [width, height];
      };
      return { ok: true as const, small: [...done.small], large: [...done.large], sizes: [await size(done.small), await size(done.large)] };
    },
    [width, height, grain] as const,
  );

describe("a phone's photo in a real browser", () => {
  it.each([
    ["calm, lying", 4000, 3000, 0.02],
    ["busy, lying", 4000, 3000, 0.25],
    ["calm, upright", 3000, 4000, 0.02],
    ["nothing but noise", 1600, 1200, 1],
  ])("%s: both sizes hold", async (what, width, height, grain) => {
    if (!browser) return;
    const done = await made(width, height, grain);
    if (!done.ok) throw new Error(done.reason);
    for (const size of ["small", "large"] as const) {
      expect(checkPhoto(new Uint8Array(done[size]), size), size).toBeNull();
      expect(done[size].length).toBeLessThanOrEqual(PHOTO_LIMITS[size]);
    }
    console.log(`${what}: ${done.sizes[0].join("x")} ${done.small.length} bytes, ${done.sizes[1].join("x")} ${done.large.length} bytes`);
  }, 60_000);

  it("a small picture is never made larger", async () => {
    if (!browser) return;
    const done = await made(200, 150, 0.02);
    expect(done.ok && done.sizes).toEqual([[200, 150], [200, 150]]);
  }, 60_000);
});
