/**
 * A stand-in for the Data API's query builder over rows in memory, for unit
 * tests of reads that page (issue 251). It answers as the API does where
 * paging is concerned: at most 1,000 rows a response (`max_rows`, on both
 * stacks), `.limit()` and `.range()` applied after the filters and the order,
 * and the read's total in `count` only when the select asked for
 * `{ count: "exact" }`.
 *
 * Filters: `eq`, `neq`, `in`, `gt`, and `not(column, "in", "(a,b)")`. A
 * column named `a.b` reads `row.a.b` (an embedded row). Rows are answered
 * as stored: the select's column list is not applied.
 */
export const MAX_ROWS = 1000;

type Row = Record<string, unknown>;

const valueOf = (row: Row, column: string): unknown =>
  column
    .split(".")
    .reduce<unknown>(
      (value, part) =>
        value && typeof value === "object"
          ? (value as Row)[part]
          : undefined,
      row,
    );

function compare(a: unknown, b: unknown): number {
  if (a === b) return 0;
  if (a === null || a === undefined) return 1;
  if (b === null || b === undefined) return -1;
  return (a as string | number) < (b as string | number) ? -1 : 1;
}

export function fakeTable(rows: readonly Row[]) {
  const filters: ((row: Row) => boolean)[] = [];
  const orders: { column: string; ascending: boolean }[] = [];
  let counted = false;
  let limit = Infinity;
  let range: [number, number] | null = null;

  const builder = {
    select(_columns?: string, options?: { count?: string }) {
      counted = options?.count === "exact";
      return builder;
    },
    eq(column: string, value: unknown) {
      filters.push((row) => valueOf(row, column) === value);
      return builder;
    },
    neq(column: string, value: unknown) {
      filters.push((row) => valueOf(row, column) !== value);
      return builder;
    },
    in(column: string, values: readonly unknown[]) {
      filters.push((row) => values.includes(valueOf(row, column)));
      return builder;
    },
    gt(column: string, value: unknown) {
      filters.push((row) => compare(valueOf(row, column), value) > 0);
      return builder;
    },
    not(column: string, operator: string, value: string) {
      if (operator !== "in") throw new Error(`fakeTable: not ${operator}`);
      const values = value.replace(/^\(|\)$/g, "").split(",");
      filters.push((row) => !values.includes(String(valueOf(row, column))));
      return builder;
    },
    order(column: string, options?: { ascending?: boolean }) {
      orders.push({ column, ascending: options?.ascending ?? true });
      return builder;
    },
    limit(count: number) {
      limit = count;
      return builder;
    },
    range(from: number, to: number) {
      range = [from, to];
      return builder;
    },
    then<T>(resolve: (value: unknown) => T, reject?: (e: unknown) => T) {
      try {
        const kept = rows.filter((row) => filters.every((f) => f(row)));
        const sorted = [...kept].sort((a, b) => {
          for (const { column, ascending } of orders) {
            const c = compare(valueOf(a, column), valueOf(b, column));
            if (c !== 0) return ascending ? c : -c;
          }
          return 0;
        });
        const [from, to] = range ?? [0, Infinity];
        const answered = sorted
          .slice(from, to + 1)
          .slice(0, limit)
          .slice(0, MAX_ROWS);
        return Promise.resolve(
          resolve({
            data: answered,
            error: null,
            count: counted ? kept.length : null,
          }),
        );
      } catch (e) {
        if (reject) return Promise.resolve(reject(e));
        throw e;
      }
    },
  };
  return builder;
}

/** A client whose `.from(name)` reads `tables[name]`. */
export function fakeClient(tables: Record<string, readonly Row[]>) {
  return {
    from(name: string) {
      const rows = tables[name];
      if (!rows) throw new Error(`fakeClient: no table ${name}`);
      return fakeTable(rows);
    },
  };
}
