import type { AuditRow } from "./history";

/**
 * A customer's changes (customer profiles, plan 1.3), from its audit rows.
 * Pure: the profile reads the rows (owners and managers, by the log's own
 * policy) and says each change in words. The log never holds a contact, only
 * "changed" (customers_audit()), so a contact's line says that it was added,
 * changed or removed.
 */
const contacts = ["phone", "email", "line_id", "local_address", "passport_number"] as const;
const plain = ["full_name", "nationality", "language", "notes", "tags"] as const;

export type CustomerChange =
  | { kind: "created" }
  | { kind: "archived" }
  | { kind: "unarchived" }
  | { kind: "flagSet"; reason: string }
  | { kind: "flagReason"; reason: string }
  | { kind: "flagCleared" }
  /** Another customer was merged into this one, with so many orders. */
  | { kind: "merged"; orders: number }
  | {
      kind: "contact";
      field: (typeof contacts)[number];
      how: "added" | "changed" | "removed";
    }
  | {
      kind: "field";
      field: (typeof plain)[number];
      from: string | null;
      to: string | null;
    };

export type CustomerHistoryLine = {
  key: string;
  at: string;
  actor: string | null;
  changes: CustomerChange[];
};

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
const words = (value: unknown): string | null =>
  (Array.isArray(value) ? value.join(", ") : typeof value === "string" ? value : "") || null;

export function customerHistory(rows: readonly AuditRow[]): CustomerHistoryLine[] {
  return rows.flatMap((row) => {
    const changes = row.action === "insert" ? [{ kind: "created" as const }] : changesOf(row);
    return changes.length > 0
      ? [{ key: String(row.id), at: row.at, actor: row.actor, changes }]
      : [];
  });
}

/** How many orders a merge's own audit row says it moved; null for any other row. */
function mergeOf(row: AuditRow): { from: unknown; orders: number } | null {
  if (row.action !== "merge") return null;
  const { merged_id: from, orders } = record(row.after);
  return typeof orders === "number" ? { from, orders } : null;
}

/** How many orders came with `mergedId` when they were merged into this customer; null if they never were. */
export function ordersMovedFrom(rows: readonly AuditRow[], mergedId: string): number | null {
  for (const row of rows) {
    const merge = mergeOf(row);
    if (merge?.from === mergedId) return merge.orders;
  }
  return null;
}

function changesOf(row: AuditRow): CustomerChange[] {
  const merge = mergeOf(row);
  if (merge) return [{ kind: "merged", orders: merge.orders }];
  if (row.action !== "update") return [];
  const before = record(row.before);
  const after = record(row.after);
  const out: CustomerChange[] = [];
  if ("archived_at" in after)
    out.push({ kind: after.archived_at === null ? "unarchived" : "archived" });
  const reason = words(after.do_not_rent_reason) ?? "";
  if ("do_not_rent" in after)
    out.push(after.do_not_rent === true ? { kind: "flagSet", reason } : { kind: "flagCleared" });
  else if ("do_not_rent_reason" in after) out.push({ kind: "flagReason", reason });
  if ("full_name" in after)
    out.push({
      kind: "field",
      field: "full_name",
      from: words(before.full_name),
      to: words(after.full_name),
    });
  for (const field of contacts)
    if (field in after)
      out.push({
        kind: "contact",
        field,
        how: after[field] === null ? "removed" : before[field] === null ? "added" : "changed",
      });
  for (const field of plain)
    if (field !== "full_name" && field in after)
      out.push({ kind: "field", field, from: words(before[field]), to: words(after[field]) });
  return out;
}
