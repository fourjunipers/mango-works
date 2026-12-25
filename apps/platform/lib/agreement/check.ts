/**
 * Check and save: after a signature that differs from the customer's record,
 * the staff see both and tick what the record takes over. The values are the
 * signed agreement's own, never the browser's; the record is written through
 * save_customer(), which refuses a copy somebody changed meanwhile. Pure: the
 * database is given (app/[tenant]/orders/[id]/agreements/[agreement]/check).
 */
import { detailFields, type DetailField } from "./details";

const columns = {
  name: "full_name",
  nationality: "nationality",
  phone: "phone",
  email: "email",
  address: "local_address",
} as const satisfies Record<DetailField, string>;

export type CheckRecord = { id: string; updated_at: string } & Record<(typeof columns)[DetailField], string | null>;
/** Null: deleted, or merged into somebody deleted. */
export type RecordRead = { read: true; record: CheckRecord | null } | { read: false };
type Signed = {
  to_check: boolean;
  /** Worked out once, at Sign, by the database's rule. */
  differs: readonly DetailField[];
  details: Record<DetailField, string | null>;
};

export type CheckRow = { field: DetailField; now: string; signed: string; ticked: boolean };

/** What differed: the record as it is now beside the signed one. */
export const checkRows = ({ differs, details }: Signed, record: CheckRecord): CheckRow[] =>
  detailFields
    .filter((field) => differs.includes(field))
    .map((field) => ({
      field,
      now: record[columns[field]] ?? "",
      signed: details[field] ?? "",
      // Another name may be another person; an empty field may be one not filled in.
      ticked: field !== "name" && !!details[field],
    }));

export type CheckRefusal = "stale" | "try_again" | "not_allowed" | "gone" | "not_checked" | "unread" | "other";
export type CheckAnswer = { ok: true } | { ok: false; reason: CheckRefusal };

type Answer = { ok: true } | { ok: false; reason: string };
export type CheckDb = {
  /** The customer who signed, or the one they were merged into. */
  customer: () => Promise<RecordRead>;
  save: (changes: Record<string, string>) => Promise<Answer>;
  mark: () => Promise<Answer>;
};

function refusalOf(reason: string): CheckRefusal {
  switch (reason) {
    case "stale":
    case "try_again":
    case "not_allowed":
      return reason;
    case "merged":
    case "anonymised":
    case "not_found":
      return "gone";
    default:
      return "other";
  }
}

export async function checkAndSave(
  db: CheckDb,
  signed: Signed,
  { save, seen }: { save: DetailField[]; /** updated_at of the copy that was shown */ seen: string },
): Promise<CheckAnswer> {
  if (!signed.to_check) return { ok: true };
  if (!save.every((field) => signed.differs.includes(field))) return { ok: false, reason: "other" };
  let saved = false;
  if (save.length > 0) {
    const found = await db.customer();
    if (!found.read) return { ok: false, reason: "unread" };
    const { record } = found;
    if (!record) return { ok: false, reason: "gone" };
    // What the record has already is not sent again: a save whose answer got lost.
    const changes = save.filter((field) => (record[columns[field]] ?? "") !== (signed.details[field] ?? ""));
    if (changes.length > 0) {
      if (record.updated_at !== seen) return { ok: false, reason: "stale" };
      const answer = await db.save({
        id: record.id,
        expected_updated_at: seen,
        ...Object.fromEntries(changes.map((field) => [columns[field], signed.details[field] ?? ""])),
      });
      if (!answer.ok) return { ok: false, reason: refusalOf(answer.reason) };
    }
    saved = true;
  }
  const marked = await db.mark();
  if (marked.ok) return { ok: true };
  return { ok: false, reason: saved ? "not_checked" : refusalOf(marked.reason) };
}
