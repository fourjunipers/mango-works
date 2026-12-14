/**
 * Every row of a read, page by page: the API answers at most 1,000 rows
 * (`max_rows`, on both stacks) and says nothing about the rest. `page` makes
 * the read for rows `from` to `to` (`.range(from, to)`), always in one
 * stable order that ends in a unique column, so no row is skipped or read
 * twice between pages. Stops at the first page shorter than a full one.
 */
export const PAGE = 1000;

export async function allPages<T>(
  page: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const all: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    const rows = data ?? [];
    all.push(...rows);
    if (rows.length < PAGE) return all;
  }
}
