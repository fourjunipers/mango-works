/**
 * The orders of reads that page by key (keysetPages(), issue 229) and are
 * sorted afterwards: the same order the database gave them when it sorted
 * them itself (`order by name, id` and the like), so a screen, a form or a
 * price lists its rows exactly as before.
 *
 * - **Text** compares as the database's collation does: ICU `en-US` (the
 *   database is made with it: docs/platform/new-stack.md, open point 18),
 *   with code-point order between two texts it finds equal, as a
 *   deterministic collation breaks ties. This mirrors the database; it is
 *   not the viewer's locale.
 * - **Ids** (uuids) compare as text: their lowercase hex sorts as Postgres
 *   sorts the uuid.
 * - **Times** as the API writes them (one offset, microseconds with their
 *   trailing zeros left off) compare as text in time order, as
 *   lib/admin-catalog-data.ts relies on.
 * - Nulls come last, as `order by` puts them in ascending order.
 */
const collator = new Intl.Collator("en-US");

const codePoints = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** Two texts in the database's collation order; nulls last. */
export function compareText(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return collator.compare(a, b) || codePoints(a, b);
}

/** Two ids, or two API times, in the database's order; nulls last. */
export function compareKey(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return codePoints(a, b);
}

/** By name, then id: `order by name, id`. */
export const byNameThenId = (
  a: { name: string; id: string },
  b: { name: string; id: string },
) => compareText(a.name, b.name) || compareKey(a.id, b.id);
