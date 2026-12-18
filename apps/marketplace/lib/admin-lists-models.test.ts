import { describe, expect, it } from "vitest";
import type { Db } from "@mango/db/types";
import { adminShops, catalogEntries } from "./admin-lists";

/**
 * The admin's catalog and shops lists count each entry's and each shop's
 * models (issue 251). `max_rows` cuts an embedded list at 1,000 rows as it
 * cuts a read (pinned in apps/platform/tests/db/large-products.test.ts, PR
 * 250), so the models are read page by page on their own, not embedded.
 *
 * The client here is a stand-in that answers as the API does: at most 1,000
 * rows a response, an embedded `bike_models (...)` list cut at 1,000 too,
 * and the read's total in `count` when the select asks for it.
 */

const MAX_ROWS = 1000;
type Row = Record<string, unknown>;

const valueOf = (row: Row, column: string): unknown =>
  column
    .split(".")
    .reduce<unknown>(
      (v, part) => (v && typeof v === "object" ? (v as Row)[part] : undefined),
      row,
    );

function compare(a: unknown, b: unknown) {
  if (a === b) return 0;
  return (a as string) < (b as string) ? -1 : 1;
}

function fakeDb(tables: Record<string, Row[]>): Db {
  return {
    from(name: string) {
      const rows = tables[name] ?? [];
      const filters: ((row: Row) => boolean)[] = [];
      const orders: string[] = [];
      let columns = "";
      let counted = false;
      let range: [number, number] = [0, Infinity];
      const builder = {
        select(cols: string, options?: { count?: string }) {
          columns = cols;
          counted = options?.count === "exact";
          return builder;
        },
        eq(column: string, value: unknown) {
          filters.push((row) => valueOf(row, column) === value);
          return builder;
        },
        order(column: string) {
          orders.push(column);
          return builder;
        },
        range(from: number, to: number) {
          range = [from, to];
          return builder;
        },
        then(resolve: (value: unknown) => unknown) {
          const kept = rows.filter((row) => filters.every((f) => f(row)));
          const sorted = [...kept].sort((a, b) => {
            for (const column of orders) {
              const c = compare(valueOf(a, column), valueOf(b, column));
              if (c !== 0) return c;
            }
            return 0;
          });
          const embeds = /\bbike_models\s*\(/.test(columns);
          const data = sorted
            .slice(range[0], range[1] + 1)
            .slice(0, MAX_ROWS)
            .map((row) => {
              const { bike_models: models, ...rest } = row;
              return embeds
                ? {
                    ...rest,
                    bike_models: (models as Row[]).slice(0, MAX_ROWS),
                  }
                : rest;
            });
          return Promise.resolve(
            resolve({ data, error: null, count: counted ? kept.length : null }),
          );
        },
      };
      return builder;
    },
  } as unknown as Db;
}

const id = (prefix: string, n: number) =>
  `${prefix}0000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

/** Shops, catalog entries and `models` models of each shop and entry. */
function world(counts: { shop: number; catalog: number; models: number }[]) {
  const catalog = new Map<string, Row>();
  const shops = new Map<string, Row>();
  const models: Row[] = [];
  let n = 0;
  for (const { shop, catalog: entry, models: count } of counts) {
    const shopId = id("a", shop);
    const catalogId = id("c", entry);
    if (!catalog.has(catalogId))
      catalog.set(catalogId, {
      id: catalogId,
      make: "Honda",
      model: `Model ${entry}`,
      year_from: 2020,
      status: entry === 99 ? "requested" : "approved",
      bike_models: [],
    });
    if (!shops.has(shopId))
      shops.set(shopId, {
      id: shopId,
      name: `Shop ${shop}`,
      status: "live",
      bike_models: [],
    });
    for (let i = 0; i < count; i++) {
      const model = {
        id: id("b", ++n),
        shop_id: shopId,
        catalog_id: catalogId,
      };
      models.push({
        ...model,
        shop: { status: "live" },
        catalog: { status: catalog.get(catalogId)!.status },
      });
      (catalog.get(catalogId)!.bike_models as Row[]).push({ id: model.id });
      (shops.get(shopId)!.bike_models as Row[]).push({ id: model.id });
    }
  }
  return fakeDb({
    bike_catalog: [...catalog.values()],
    shops: [...shops.values()],
    bike_models: models,
  });
}

describe("catalogEntries", () => {
  it("counts every shop's model of an entry, past 1,000", async () => {
    const db = world([
      { shop: 1, catalog: 1, models: 700 },
      { shop: 2, catalog: 1, models: 700 },
      { shop: 3, catalog: 2, models: 3 },
      { shop: 4, catalog: 99, models: 2 },
    ]);
    const { data, error } = await catalogEntries(db, "approved");
    expect(error).toBeNull();
    const counts = new Map(data!.map((e) => [e.id, e.bike_models.length]));
    expect(counts).toEqual(
      new Map([
        [id("c", 1), 1_400],
        [id("c", 2), 3],
      ]),
    );
  });
});

describe("adminShops", () => {
  it("counts every model of a shop, past 1,000", async () => {
    const db = world([
      { shop: 1, catalog: 1, models: 1_200 },
      { shop: 1, catalog: 2, models: 300 },
      { shop: 2, catalog: 1, models: 4 },
    ]);
    const { data, error } = await adminShops(db);
    expect(error).toBeNull();
    const counts = new Map(data!.map((s) => [s.id, s.bike_models.length]));
    expect(counts).toEqual(
      new Map([
        [id("a", 1), 1_500],
        [id("a", 2), 4],
      ]),
    );
  });

  it("answers the error when the models can't be read", async () => {
    const db = {
      from: (name: string) => {
        if (name !== "bike_models") return fakeDb({ shops: [] }).from(name as "shops");
        const failing = {
          select: () => failing,
          eq: () => failing,
          order: () => failing,
          range: () => failing,
          then: (resolve: (value: unknown) => unknown) =>
            Promise.resolve(
              resolve({ data: null, error: { message: "failed" }, count: null }),
            ),
        };
        return failing;
      },
    } as unknown as Db;
    const { data, error } = await adminShops(db);
    expect(data).toBeNull();
    expect(error).toEqual({ message: "failed" });
  });
});
