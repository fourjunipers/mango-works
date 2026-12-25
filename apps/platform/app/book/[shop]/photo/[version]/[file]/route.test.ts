/**
 * The public address of a model's photo, without a database: what a stranger
 * learns from it. With the real door: tests/db/product-photos.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const publicPhoto = vi.fn();
vi.mock("@mango/db/product-photos", () => ({ publicPhoto }));
const { GET } = await import("./route");

const VERSION = "c".repeat(64);
const ask = async (shop = "shop", version = VERSION, file = "small.jpg") => {
  const response = await GET(new Request("http://localhost/"), { params: Promise.resolve({ shop, version, file }) });
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    body: [...new Uint8Array(await response.arrayBuffer())],
  };
};

beforeEach(() => {
  vi.stubEnv("BOOKING_ENVIRONMENT", "test");
  vi.stubEnv("BOOKING_DB_SECRET", "ab".repeat(32));
  publicPhoto.mockReset().mockResolvedValue(new Uint8Array([0xff, 0xd8, 0xff]));
});
afterEach(() => vi.unstubAllEnvs());

describe("the address of a model's photo", () => {
  it("gives the picture, to be kept for a year by that browser and by nothing in between", async () => {
    const answer = await ask();
    expect(answer).toEqual({
      status: 200,
      headers: {
        "content-type": "image/jpeg",
        "content-length": "3",
        "cache-control": "private, max-age=31536000, immutable",
      },
      body: [0xff, 0xd8, 0xff],
    });
    expect(publicPhoto).toHaveBeenCalledWith({ shop: "shop", version: VERSION, size: "small" }, { secret: "ab".repeat(32) });
    await ask("shop", VERSION, "large.jpg");
    expect(publicPhoto.mock.lastCall![0].size).toBe("large");
  });

  it("everything else is one and the same bare answer", async () => {
    publicPhoto.mockResolvedValue(null);
    const none = await ask();
    expect(none).toEqual({ status: 404, headers: { "cache-control": "no-store" }, body: [] });
    publicPhoto.mockClear();
    for (const wrong of [
      ["Shop!", VERSION, "small.jpg"],
      ["shop", "C".repeat(64), "small.jpg"],
      ["shop", "c".repeat(63), "small.jpg"],
      ["shop", VERSION, "small.png"],
      ["shop", VERSION, "toString.jpg"],
    ] as const)
      expect(await ask(...wrong)).toEqual(none);
    vi.stubEnv("BOOKING_ENVIRONMENT", "");
    expect(await ask(), "the pages are closed here").toEqual(none);
    expect(publicPhoto).not.toHaveBeenCalled();
  });
});
