/**
 * Every row of a read, page by page: the API answers at most 1,000 rows
 * (`max_rows`, on both stacks) and says nothing about the rest. `page` makes
 * the read for rows `from` to `to` (`.range(from, to)`), always in one
 * stable order that ends in a unique column, and **always with
 * `{ count: "exact" }`** on its `select`, so that each page also says how
 * many rows the read has in all (issue 221):
 *
 * - a page shorter than asked, while the count says there are more, is a
 *   server that cuts below 1,000 rows (a lower `max_rows`): refused
 *   (`allPages: short page`) rather than taken for the end;
 * - a page with no count is a read that did not ask for it: refused
 *   (`allPages: count missing`). The client's types cannot tell whether the
 *   option was given (`count` is always `number | null`), so ESLint checks
 *   it at every call as well (`apps/platform/eslint.config.mjs`).
 *
 * Each page is its own statement. A row added between two pages with a
 * lower place in the order pushes a row already read onto the next page:
 * pass `key` (the row's id) wherever a row listed twice would show, and the
 * second copy is dropped. A row deleted the same way can make the next page
 * skip one; that is accepted (Mark, 14 Dec 2026): a screen is right again
 * when it is read again, and every write is checked in the database.
 *
 * Its own errors name only a fixed text, never a row.
 */
export const PAGE = 1000;

export type Page<T> = {
  data: T[] | null;
  error: { message: string } | null;
  /** The read's total, from `{ count: "exact" }`; null when not asked for. */
  count: number | null;
};

export async function allPages<T>(
  page: (from: number, to: number) => PromiseLike<Page<T>>,
  options: {
    /** Drops a row whose key was already read (a row's id). */
    key?: (row: T) => string;
    /** At most this many rows, the first in the read's order. */
    limit?: number;
  } = {},
): Promise<T[]> {
  const { key, limit = Infinity } = options;
  const all: T[] = [];
  const seen = new Set<string>();
  for (let from = 0; from < limit; from += PAGE) {
    const to = Math.min(from + PAGE, limit) - 1;
    const { data, error, count } = await page(from, to);
    if (error) throw new Error(error.message);
    if (typeof count !== "number") throw new Error("allPages: count missing");
    const rows = data ?? [];
    for (const row of rows) {
      if (key) {
        const k = key(row);
        if (seen.has(k)) continue;
        seen.add(k);
      }
      all.push(row);
    }
    if (rows.length < to - from + 1) {
      if (from + rows.length < count) throw new Error("allPages: short page");
      return all;
    }
    if (from + rows.length >= count) return all;
  }
  return all;
}
