import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
/** What the database answers the shop's own people. */
const row = vi.hoisted(() => ({ data: [] as unknown[] }));
vi.mock("./platform-server", () => {
  const answer = { eq: async () => ({ data: row.data, error: null }) };
  return { createClient: async () => ({ from: () => ({ select: () => answer }) }) };
});
import { photoAddress, productPhoto, publicPhoto } from "./product-photos";

describe("a photo's address", () => {
  it("holds the shop, the content and the size; no product", () => {
    expect(photoAddress("shop", "ab12", "large")).toBe("/book/shop/photo/ab12/large.jpg");
  });
});

describe("the photo's public door", () => {
  const secret = "ab".repeat(32);
  const version = "c".repeat(64);
  const asking = async (data: unknown, error: { code: string; message: string } | null = null) => {
    const sent: unknown[] = [];
    const answer = await publicPhoto(
      { shop: "shop", version, size: "small" },
      { secret, door: { rpc: async (fn, args) => (sent.push([fn, args]), { data, error }) } },
    );
    return { sent, answer };
  };

  it("asks by the shop, the content and the size; gives the picture's bytes or null", async () => {
    const { sent, answer } = await asking("/9j/");
    expect(sent).toEqual([["booking_page_photo", { p_secret: secret, p_shop: "shop", p_version: version, p_size: "small" }]]);
    expect([...answer!]).toEqual([0xff, 0xd8, 0xff]);
    expect((await asking(null)).answer).toBeNull();
  });

  it("a failure carries its code alone", async () => {
    await expect(asking(null, { code: "XX000", message: "secret words" })).rejects.toMatchObject({
      code: "XX000",
      message: "booking_page_photo failed",
    });
  });
});

describe("the staff's preview", () => {
  const seen = (data: unknown[]) => ((row.data = data), productPhoto("7d1c1f6e-0000-4000-8000-000000000001", "large"));

  it("reads the bytes the database writes as \\x and hex digits; no photo is null", async () => {
    expect([...(await seen([{ bytes: "\\xffd8ff" }]))!]).toEqual([0xff, 0xd8, 0xff]);
    expect(await seen([])).toBeNull();
  });

  it("anything else is an error that says nothing of it, never a broken picture", async () => {
    for (const bytes of ["/9j/secret", "ffd8ff", "", null, 7])
      await expect(seen([{ bytes }]), String(bytes)).rejects.toThrow(/^product_photos: not the bytes of a photo$/);
  });
});
