import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
import { photoAddress, publicPhoto } from "./product-photos";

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
