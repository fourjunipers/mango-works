/**
 * A small in-memory stand-in for the database client, for unit tests of
 * Server Actions (issue #157's photo deletes). It answers `.from(table)`
 * with select, insert, update and delete filtered by `.eq()`, and `.rpc()` with a
 * fixed answer, and records every write in `log` beside the fake Storage's
 * requests, so a test can see what happened first.
 */
export type Row = Record<string, unknown>;

export type FakeDb = {
  tables: Record<string, Row[]>;
  /** Writes, in order: "update shops", "delete bike_models", … */
  log: string[];
  /** A table whose reads answer this error. */
  readError: Record<string, { code: string; message: string }>;
  /** A table whose inserts answer this error. */
  insertError: Record<string, { code: string; message: string }>;
  /** A table whose updates answer this error. */
  updateError: Record<string, { code: string; message: string }>;
  /** A table whose deletes answer this error. */
  deleteError: Record<string, { code: string; message: string }>;
  client: unknown;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `.eq()`'s match: uuids ignore case, as Postgres's uuid `=` does; anything else is exact. */
function same(a: unknown, b: unknown): boolean {
  if (
    typeof a === "string" &&
    typeof b === "string" &&
    UUID.test(a) &&
    UUID.test(b)
  )
    return a.toLowerCase() === b.toLowerCase();
  return a === b;
}

export function fakeDb(
  tables: Record<string, Row[]>,
  onWrite?: (entry: string) => void,
): FakeDb {
  const db: FakeDb = {
    tables,
    log: [],
    readError: {},
    insertError: {},
    updateError: {},
    deleteError: {},
    client: null,
  };
  const write = (entry: string) => {
    db.log.push(entry);
    onWrite?.(entry);
  };

  let made = 0;
  function query(table: string) {
    let op: "select" | "insert" | "update" | "delete" = "select";
    let values: Row = {};
    let limit = Infinity;
    let returning = false;
    const filters: [string, unknown][] = [];
    const rows = () =>
      (db.tables[table] ?? []).filter((r) =>
        filters.every(([k, v]) => same(r[k], v)),
      );
    const builder = {
      select: () => {
        if (op !== "select") returning = true;
        return builder;
      },
      eq: (k: string, v: unknown) => {
        filters.push([k, v]);
        return builder;
      },
      limit: (n: number) => {
        limit = n;
        return builder;
      },
      insert: (v: Row) => {
        op = "insert";
        values = v;
        return builder;
      },
      update: (v: Row) => {
        op = "update";
        values = v;
        return builder;
      },
      delete: () => {
        op = "delete";
        return builder;
      },
      then<T>(
        resolve: (r: { data: unknown; error: unknown }) => T,
        reject?: (e: unknown) => T,
      ) {
        try {
          return Promise.resolve(resolve(run())).catch(reject);
        } catch (e) {
          return reject ? Promise.resolve(reject(e)) : Promise.reject(e);
        }
      },
    };
    function run() {
      if (op === "select") {
        const error = db.readError[table];
        if (error) return { data: null, error };
        return {
          data: rows()
            .slice(0, limit)
            .map((r) => ({ ...r })),
          error: null,
        };
      }
      if (op === "insert") {
        const error = db.insertError[table];
        write(`insert ${table}`);
        if (error) return { data: null, error };
        const row = { id: `new-${++made}`, ...structuredClone(values) };
        (db.tables[table] ??= []).push(row);
        return { data: returning ? [{ ...row }] : null, error: null };
      }
      if (op === "update") {
        const error = db.updateError[table];
        write(`update ${table}`);
        if (error) return { data: null, error };
        const hit = rows();
        for (const r of hit) Object.assign(r, structuredClone(values));
        return {
          data: returning ? hit.map((r) => ({ ...r })) : null,
          error: null,
        };
      }
      const error = db.deleteError[table];
      write(`delete ${table}`);
      if (error) return { data: null, error };
      const gone = new Set(rows());
      const deleted = [...gone].map((r) => ({ ...r }));
      db.tables[table] = (db.tables[table] ?? []).filter((r) => !gone.has(r));
      return { data: returning ? deleted : null, error: null };
    }
    return builder;
  }

  db.client = {
    from: (table: string) => query(table),
    rpc: async () => ({ data: 0, error: null }),
  };
  return db;
}
