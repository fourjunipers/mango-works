/**
 * allPages() and keysetPages() (issue 221, issue 229). The allPages cases
 * moved here unchanged from apps/platform/lib/paged.test.ts with the helper
 * (issue 229: both apps use it).
 */
import { describe, expect, it } from "vitest";
import { allPages, keysetPages, PAGE } from "./paged";

type Row = { id: string };

/**
 * A fake read of `total` rows, answered the way the Data API answers: at
 * most `cap` rows a page (its `max_rows`), and the total in `count` when the
 * read asked for one (`{ count: "exact" }`).
 */
function rows(total: number, options: { cap?: number; count?: boolean } = {}) {
  const all = Array.from({ length: total }, (_, i) => ({
    id: String(i).padStart(6, "0"),
  }));
  const cap = options.cap ?? PAGE;
  const asked: [number, number][] = [];
  const page = (from: number, to: number) => {
    asked.push([from, to]);
    const data = all.slice(from, Math.min(to + 1, from + cap));
    return Promise.resolve({
      data,
      error: null,
      count: options.count === false ? null : total,
    });
  };
  return { page, asked };
}

describe("allPages", () => {
  it("reads every row of a read past 1,000, page by page (pin)", async () => {
    const read = rows(2500);
    const got = await allPages<Row>(read.page);
    expect(got).toHaveLength(2500);
    expect(new Set(got.map((r) => r.id)).size).toBe(2500);
    expect(read.asked[0]).toEqual([0, 999]);
  });

  it("refuses a page cut shorter than asked while the count says there are more", async () => {
    // A server whose max_rows is 500, under the 1,000 asked for.
    const read = rows(1500, { cap: 500 });
    await expect(allPages<Row>(read.page)).rejects.toThrow(
      /^allPages: short page$/,
    );
  });

  it("a short last page that ends at the count is the end", async () => {
    const read = rows(1500);
    expect(await allPages<Row>(read.page)).toHaveLength(1500);
  });

  it("stops at `limit` rows, asking for no row past it", async () => {
    const read = rows(2500);
    const got = await allPages<Row>(read.page, { limit: 2000 });
    expect(got).toHaveLength(2000);
    expect(read.asked).toEqual([
      [0, 999],
      [1000, 1999],
    ]);
  });

  it("refuses a read that did not ask for the count", async () => {
    const read = rows(10, { count: false });
    await expect(allPages<Row>(read.page)).rejects.toThrow(
      /^allPages: count missing$/,
    );
  });

  it("names no row in its errors", async () => {
    const read = rows(1500, { cap: 500 });
    const error = await allPages<Row>(read.page).catch((e: Error) => e);
    expect(String(error)).not.toMatch(/\d{6}/);
  });

  it("keeps one row per key when a row comes back on two pages", async () => {
    // A row with a lower id added between two pages pushes the last row of
    // page one onto page two.
    const first = Array.from({ length: PAGE }, (_, i) => ({ id: `a${i}` }));
    const second = [{ id: `a${PAGE - 1}` }, { id: "b0" }];
    const pages = [first, second];
    let n = 0;
    const got = await allPages<Row>(
      () =>
        Promise.resolve({
          data: pages[n++] ?? [],
          error: null,
          count: PAGE + 1 + (n > 1 ? 1 : 0),
        }),
      { key: (row) => row.id },
    );
    expect(got).toHaveLength(PAGE + 1);
    expect(got.filter((r) => r.id === `a${PAGE - 1}`)).toHaveLength(1);
  });
});

/**
 * A fake keyset read of `total` rows ordered by id, answered the way the
 * Data API answers `.gt("id", after).order("id").limit(size)` with
 * `{ count: "exact" }`: at most `cap` rows, and in `count` how many rows
 * there are after `after`.
 */
function keyed(total: number, options: { cap?: number; count?: boolean } = {}) {
  const all = Array.from({ length: total }, (_, i) => ({
    id: String(i).padStart(6, "0"),
  }));
  const cap = options.cap ?? PAGE;
  const asked: [string | null, number][] = [];
  const page = (after: string | null, size: number) => {
    asked.push([after, size]);
    const rest = all.filter((r) => after === null || r.id > after);
    return Promise.resolve({
      data: rest.slice(0, Math.min(size, cap)),
      error: null,
      count: options.count === false ? null : rest.length,
    });
  };
  return { page, asked, all };
}

describe("keysetPages", () => {
  it("reads every row past 1,000, each page after the last id read", async () => {
    const read = keyed(2500);
    const got = await keysetPages<Row>(read.page);
    expect(got.map((r) => r.id)).toEqual(read.all.map((r) => r.id));
    expect(read.asked).toEqual([
      [null, PAGE],
      ["000999", PAGE],
      ["001999", PAGE],
    ]);
  });

  it("a short last page that holds the rest is the end", async () => {
    const read = keyed(1500);
    expect(await keysetPages<Row>(read.page)).toHaveLength(1500);
    expect(read.asked).toHaveLength(2);
  });

  it("an empty read is no rows", async () => {
    expect(await keysetPages<Row>(keyed(0).page)).toEqual([]);
  });

  it("neither skips nor repeats a row added or deleted between pages", async () => {
    // Rows with a lower id change between the two pages: the second page
    // starts after the last id read, so neither moves it.
    const first = Array.from({ length: PAGE }, (_, i) => ({ id: `b${String(i).padStart(4, "0")}` }));
    const second = [{ id: "c0" }, { id: "c1" }];
    let n = 0;
    const asked: (string | null)[] = [];
    const got = await keysetPages<Row>((after) => {
      asked.push(after);
      const data = n++ === 0 ? first : second;
      return Promise.resolve({ data, error: null, count: data.length + (n === 1 ? 2 : 0) });
    });
    expect(asked).toEqual([null, `b${String(PAGE - 1).padStart(4, "0")}`]);
    expect(got).toHaveLength(PAGE + 2);
  });

  it("refuses a page cut shorter than asked while the count says there are more", async () => {
    const read = keyed(1500, { cap: 500 });
    await expect(keysetPages<Row>(read.page)).rejects.toThrow(
      /^keysetPages: short page$/,
    );
  });

  it("refuses a read that did not ask for the count", async () => {
    const read = keyed(10, { count: false });
    await expect(keysetPages<Row>(read.page)).rejects.toThrow(
      /^keysetPages: count missing$/,
    );
  });

  it("refuses a page that is not in id order after the last id", async () => {
    let n = 0;
    const page = () => {
      const data =
        n++ === 0
          ? Array.from({ length: PAGE }, (_, i) => ({ id: `m${String(i).padStart(4, "0")}` }))
          : [{ id: "a0" }];
      return Promise.resolve({ data, error: null, count: n === 1 ? PAGE + 1 : 1 });
    };
    await expect(keysetPages<Row>(page)).rejects.toThrow(
      /^keysetPages: out of order$/,
    );
  });

  it("passes on the read's own error", async () => {
    await expect(
      keysetPages<Row>(() =>
        Promise.resolve({ data: null, error: { message: "boom" }, count: null }),
      ),
    ).rejects.toThrow(/^boom$/);
  });

  it("names no row in its errors", async () => {
    const read = keyed(1500, { cap: 500 });
    const error = await keysetPages<Row>(read.page).catch((e: Error) => e);
    expect(String(error)).not.toMatch(/\d{6}/);
  });
});
