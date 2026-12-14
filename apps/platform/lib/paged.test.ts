import { ESLint } from "eslint";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { allPages, PAGE } from "./paged";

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
 * The client's types cannot tell whether a read asked for its count, so the
 * lint rule in eslint.config.mjs checks every allPages() call for
 * `count: "exact"`.
 */
describe("allPages: every call asks for the exact count (lint)", () => {
  const eslint = new ESLint({
    cwd: fileURLToPath(new URL("..", import.meta.url)),
  });
  const refused = async (code: string, filePath = "lib/probe.ts") => {
    const [result] = await eslint.lintText(code, { filePath });
    return result.messages.filter((m) => m.ruleId === "no-restricted-syntax");
  };
  const call = (options: string) => `import { allPages } from "./paged";
declare const db: any;
export const read = () =>
  allPages((from, to) =>
    db.from("units").select("id"${options}).order("id").range(from, to),
  );
`;

  it("refuses a call whose read does not ask for the count", async () => {
    expect(await refused(call(""))).toHaveLength(1);
    expect(await refused(call(`, { count: "planned" }`))).toHaveLength(1);
    expect(
      await refused(call(""), "app/[tenant]/fleet/probe.ts"),
    ).toHaveLength(1);
  }, 60_000);

  it("lets through a call that asks for it", async () => {
    expect(await refused(call(`, { count: "exact" }`))).toEqual([]);
  }, 60_000);
});
