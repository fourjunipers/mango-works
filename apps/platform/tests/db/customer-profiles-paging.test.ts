/**
 * Customer profiles, PR 1: customer_list() read to the end of a shop of
 * 1,200 customers, a page at a time by its cursor (migration
 * 20270101001600; the plan's pin P2).
 *
 * No screen read asks for more than 100 rows a call, so the list is read by
 * `next`, the cursor of the row a page ended on: (name in lower case, byte
 * by byte; id). Names that are the same are told apart by the id.
 *
 * A rename between two pages can move a row across the cursor. Proven here
 * as it is: a row renamed to sort before the cursor is not on the pages
 * still to come, a row renamed to sort after it comes a second time; the
 * screen drops a second copy (so no id is shown twice), and a reload reads
 * every customer once.
 *
 * Its own shop; names are made up.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTenant,
  type Db,
  deleteTenant,
  serviceClient,
  sql,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { read } from "./order-reads";

const CUSTOMERS = 1_200;

let shop: TestTenant;

type Row = { id: string; full_name: string; name_key: string };
type Cursor = { name_key: string; id: string };
type List = { ok: boolean; reason?: string; rows: Row[]; next: Cursor | null };

const page = (db: Db, size: number, after: Cursor | null, more: Record<string, unknown> = {}) =>
  read<List>(db, "customer_list", {
    p_tenant_id: shop.id,
    p_filters: { page_size: size, ...(after ? { after } : {}), ...more },
  });

/** Every page to the end: the rows in the order read, and how many calls it took. */
async function readAll(
  db: Db,
  size: number,
  between?: (pageNumber: number, rows: Row[]) => void,
): Promise<{ rows: Row[]; pages: number }> {
  const rows: Row[] = [];
  let after: Cursor | null = null;
  for (let n = 1; n <= CUSTOMERS; n++) {
    const got: List = await page(db, size, after);
    expect(got.ok).toBe(true);
    expect(got.rows.length).toBeLessThanOrEqual(size);
    rows.push(...got.rows);
    if (!got.next) return { rows, pages: n };
    // A page that is followed by another is full, and its cursor is its last row.
    expect(got.rows).toHaveLength(size);
    expect(got.next).toEqual({
      name_key: got.rows.at(-1)!.name_key,
      id: got.rows.at(-1)!.id,
    });
    between?.(n, got.rows);
    after = got.next;
  }
  throw new Error("customer_list never reached its last page");
}

/** The order the database lists in: the name key byte by byte, then the id. */
const byKey = (x: Row, y: Row) =>
  Buffer.compare(Buffer.from(x.name_key, "utf8"), Buffer.from(y.name_key, "utf8")) ||
  (x.id < y.id ? -1 : x.id > y.id ? 1 : 0);

/** The shop's customers as the table holds them, in the list's order. */
const stored = () =>
  sqlValue(
    `select string_agg(id::text, ',' order by lower(full_name) collate "C", id) from platform.customers where tenant_id = '${shop.id}' and archived_at is null;`,
  ).split(",");

beforeAll(async () => {
  shop = await createTenant("cust-paging");
  // 1,200 customers: 900 with a name of their own, 200 who share one name
  // (only the id tells them apart), 100 in Thai. Written by the database's
  // owner in one statement (the audit trigger writes its 1,200 events).
  const made = sql(`
    insert into platform.customers (tenant_id, full_name)
    select '${shop.id}',
      case
        when g < 900 then 'Page Customer ' || lpad(g::text, 4, '0')
        when g < 1100 then 'Same Name Sam'
        else 'ลูกค้า ' || lpad(g::text, 4, '0')
      end
    from generate_series(0, ${CUSTOMERS - 1}) g;`);
  if (made.failed) throw new Error(made.failed);
}, 180_000);

afterAll(async () => {
  await deleteTenant(shop);
}, 180_000);

describe("a shop of 1,200 customers, read to the end", () => {
  it("in pages of 50: 24 pages, every customer once, in the table's own order", async () => {
    const { rows, pages } = await readAll(shop.members.staff.db, 50);
    expect(pages).toBe(24);
    expect(rows).toHaveLength(CUSTOMERS);
    expect(new Set(rows.map((r) => r.id)).size).toBe(CUSTOMERS);
    expect(rows.map((r) => r.id)).toEqual(stored());
    expect([...rows].sort(byKey).map((r) => r.id)).toEqual(rows.map((r) => r.id));
    // The 200 who share a name sit together, by id.
    const same = rows.filter((r) => r.full_name === "Same Name Sam").map((r) => r.id);
    expect(same).toHaveLength(200);
    expect([...same].sort()).toEqual(same);
    // Thai names come after every Latin one.
    expect(rows.findIndex((r) => r.full_name.startsWith("ลูกค้า"))).toBe(1_100);
  }, 120_000);

  it("in pages of 100: 12 pages, the same customers in the same order; in pages of 7 the same again; as the server too", async () => {
    const all = stored();
    const hundred = await readAll(shop.members.owner.db, 100);
    expect(hundred.pages).toBe(12);
    expect(hundred.rows.map((r) => r.id)).toEqual(all);
    const seven = await readAll(serviceClient(), 7);
    expect(seven.pages).toBe(Math.ceil(CUSTOMERS / 7));
    expect(seven.rows.map((r) => r.id)).toEqual(all);
  }, 180_000);

  it("a page of exactly what is left has no next; a search is paged the same way", async () => {
    const db = shop.members.staff.db;
    const thai = await page(db, 100, null, { q: "ลูกค้า" });
    expect(thai.rows).toHaveLength(100);
    expect(thai.next).toBeNull();
    const first = await page(db, 60, null, { q: "ลูกค้า" });
    expect(first.rows).toHaveLength(60);
    const rest = await page(db, 60, first.next, { q: "ลูกค้า" });
    expect(rest.rows).toHaveLength(40);
    expect(rest.next).toBeNull();
    expect([...first.rows, ...rest.rows].map((r) => r.id)).toEqual(thai.rows.map((r) => r.id));
    // A cursor past the last customer: an empty page, no next.
    // (An emoji is four bytes in UTF-8: after every Latin and Thai letter.)
    const past = await page(db, 50, { name_key: "😀", id: "ffffffff-ffff-4fff-bfff-ffffffffffff" });
    expect(past).toEqual({ ok: true, rows: [], next: null });
  });

  it("a rename between two pages: the row moved before the cursor is not on the pages still to come, the row moved after it comes twice; with the second copy dropped no id is shown twice, and a reload reads every customer once", async () => {
    const db = shop.members.staff.db;
    const all = stored();
    // Read on page 1, then renamed to sort last: it will come again.
    const movedLate = all[10]!;
    // Not read yet (page 5 of 50), then renamed to sort first: it is skipped.
    const movedEarly = all[220]!;
    let renamed = false;
    const { rows } = await readAll(db, 50, (pageNumber) => {
      if (pageNumber !== 2) return;
      const done = sql(`
        update platform.customers set full_name = 'zzz Moved Late' where id = '${movedLate}';
        update platform.customers set full_name = '!!! Moved Early' where id = '${movedEarly}';`);
      if (done.failed) throw new Error(done.failed);
      renamed = true;
    });
    expect(renamed).toBe(true);
    const ids = rows.map((r) => r.id);
    expect(ids.filter((id) => id === movedLate)).toHaveLength(2);
    expect(ids).not.toContain(movedEarly);
    expect(ids).toHaveLength(CUSTOMERS);
    // What the screen shows: a second copy of an id is dropped.
    const shown = [...new Set(ids)];
    expect(shown).toHaveLength(CUSTOMERS - 1);
    // A reload: every customer, once, in the new order.
    const again = await readAll(db, 50);
    expect(again.rows.map((r) => r.id)).toEqual(stored());
    expect(new Set(again.rows.map((r) => r.id)).size).toBe(CUSTOMERS);
    expect(again.rows[0]).toMatchObject({ id: movedEarly, full_name: "!!! Moved Early" });
    // Thai still sorts after "zzz": the renamed row is the last Latin one.
    expect(again.rows[1_099]).toMatchObject({ id: movedLate, full_name: "zzz Moved Late" });
  }, 180_000);
});
