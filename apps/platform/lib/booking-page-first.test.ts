import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PageRead } from "@mango/booking/booking-page";

const readPage = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@mango/booking/booking-page", () => ({ readPage }));
import { firstRead } from "./booking-page-first";

const config = { secret: "ab".repeat(32) };
const page = (name: string) => ({ ok: true, shop: { name } }) as PageRead;
let shop = 0;
let slug = "";
beforeEach(() => {
  readPage.mockReset();
  slug = `shop-${++shop}`;
});

describe("the first look at a page, without a time", () => {
  it("is kept for a minute, each shop's its own, and one read serves all who come together", async () => {
    readPage.mockImplementation(async (name: string) => page(name));
    const [a, b] = await Promise.all([firstRead(slug, config, 0), firstRead(slug, config, 10)]);
    expect([a?.shop.name, b?.shop.name]).toEqual([slug, slug]);
    await firstRead(slug, config, 59_999);
    expect(readPage).toHaveBeenCalledTimes(1);
    expect(readPage).toHaveBeenCalledWith(slug, {}, config);
    expect((await firstRead(`${slug}-b`, config, 10))?.shop.name).toBe(`${slug}-b`);
    expect(readPage).toHaveBeenCalledTimes(2);
    await firstRead(slug, config, 60_000);
    expect(readPage).toHaveBeenCalledTimes(3);
  });

  it("no page, and an error, are never kept: switched on, it is there at once", async () => {
    readPage.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("no")).mockResolvedValueOnce(page("on"));
    expect(await firstRead(slug, config, 0)).toBeNull();
    await expect(firstRead(slug, config, 1)).rejects.toThrow("no");
    expect(await firstRead(slug, config, 2)).toEqual(page("on"));
  });
});
