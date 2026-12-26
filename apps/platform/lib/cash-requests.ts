import { canCash } from "./cash-permissions";
import {
  collectedToday,
  previewFrom,
  undoneOf,
  type CashPreview,
  type CloseRequest,
} from "./cash-close";
import {
  cashCall,
  readPreview,
  type CashAnswer,
  type CashDb,
} from "./cash-save";
import type { Role } from "./roles";

/**
 * What the Cash page sends and does with the answer, apart from Next.js so
 * that each rule is tested (docs/phase-1b-plan.md §12).
 */
export type EntryKind = "expense" | "collection";
export type Entry =
  | { kind: "expense"; request: Record<string, unknown> }
  | {
      kind: "collection";
      request: Record<string, unknown> & { location_id: string };
      /** The form was already asking the "today is closed" question. */
      asked: boolean;
      /** The ids of today's collections the form was showing. */
      shown: string[];
    };

export type RecordAnswer =
  | { ok: true; repeat: boolean; at: string; voided: boolean }
  | ({ ok: false; reason: string } & Record<string, unknown>);

/**
 * Records cash paid out or collected. A collection reads the drawer first:
 * when the day was closed while the form was open, the person has not seen
 * the question "was it already entered as taken out at closing?", so
 * nothing is sent until they have (`closed_since`). The same when a
 * colleague recorded a collection meanwhile that the form has not shown: it
 * may be this very money (`collected_since`).
 */
export async function recordEntry(
  db: CashDb,
  tenantId: string,
  entry: Entry,
  isVoided: (kind: EntryKind, id: string) => Promise<boolean>,
): Promise<RecordAnswer> {
  if (entry.kind === "collection") {
    const read = await readPreview(db, tenantId, entry.request.location_id);
    if (read.kind === "ready") {
      if (!entry.asked && read.preview.closed_today)
        return { ok: false, reason: "closed_since" };
      if (collectedToday(read.preview).some((r) => !entry.shown.includes(r.id)))
        return { ok: false, reason: "collected_since" };
    }
  }
  const answer: CashAnswer =
    entry.kind === "expense"
      ? await cashCall(db, "record_cash_expense", {
          p_tenant_id: tenantId,
          p_expense: entry.request,
        })
      : await cashCall(db, "record_cash_collection", {
          p_tenant_id: tenantId,
          p_collection: entry.request,
        });
  if (!answer.ok) return answer;
  const id =
    entry.kind === "expense" ? answer.expense_id : answer.collection_id;
  return {
    ok: true,
    repeat: answer.repeat === true,
    at: String(answer.at),
    voided: answer.repeat === true && (await isVoided(entry.kind, String(id))),
  };
}

/**
 * Closes the day. A float that is not what the last close left (or, when the
 * only close was reopened, not that close's own float) needs a note
 * (Mark, 22 and 23 Dec 2026): close_cash() asks for one only when the count is off,
 * and another float would be a way around that. So a close with no note reads
 * the drawer first, and compares with what the database says was left, never
 * with what the page sent.
 *
 * Only for the day the drawer is on and while it is open: otherwise
 * close_cash() writes nothing new, and it alone knows a resend of a close
 * that was saved (what is left now is then that close's own).
 */
export async function sendClose(
  db: CashDb,
  tenantId: string,
  request: CloseRequest,
): Promise<CashAnswer> {
  if (!request.note?.trim()) {
    const answer = await cashCall(db, "cash_close_preview", {
      p_tenant_id: tenantId,
      p_location_id: request.location_id,
    });
    // Only a read went unanswered: nothing can have been saved by this try.
    if (!answer.ok)
      return answer.reason === "no_answer"
        ? { ok: false, reason: "try_again" }
        : answer;
    const read = previewFrom(answer);
    if (read.kind !== "ready") return { ok: false, reason: "unavailable" };
    const { float_carried, reopened_float, last_close, closed_today, today } =
      read.preview;
    const start = float_carried ?? reopened_float;
    if (
      !closed_today &&
      request.business_date === today &&
      start !== null &&
      request.opening_float !== start
    )
      return {
        ok: false,
        reason: "note_needed",
        ...(float_carried === null
          ? { reopened_float }
          : { float_carried, float_from: last_close?.business_date ?? null }),
      };
  }
  const answer = await cashCall(db, "close_cash", {
    p_tenant_id: tenantId,
    p_close: request,
  });
  if (answer.ok || answer.reason !== "figures_changed") return answer;
  // The new figures come without their rows: how much of them was undone, so
  // that the form can name it. Without an answer it keeps what it knew.
  const read = await readPreview(db, tenantId, request.location_id);
  return read.kind === "ready"
    ? { ...answer, undone: undoneOf(read.preview.rows) }
    : answer;
}

export type Notice = "recorded" | "repeat" | "repeatVoided";

/**
 * After an answer: whether the form closes, and whether the page is read
 * again. It is, whenever the entry may be on the list already, so that one
 * voided since is seen as voided. Not after a lost answer: without a
 * connection the form would be gone, and its key with it; the page is then
 * read once the form is closed.
 */
export function outcomeOf(answer: RecordAnswer): {
  close: boolean;
  refresh: boolean;
  notice: Notice | null;
} {
  if (answer.ok)
    return {
      close: true,
      refresh: true,
      notice: !answer.repeat
        ? "recorded"
        : answer.voided
          ? "repeatVoided"
          : "repeat",
    };
  return {
    close: false,
    refresh: ["key_reused", "closed_since", "collected_since"].includes(
      answer.reason,
    ),
    notice: null,
  };
}

export type CashCardData =
  { kind: "ready"; preview: CashPreview } | { kind: "failed" };

/**
 * The Dashboard's cash card. A role with no way in is not even asked for,
 * and before the migrations there is no card: the Dashboard is as it was.
 * A read that fails never takes the Dashboard with it.
 */
export async function loadCard(
  db: CashDb,
  role: Role,
  tenantId: string,
  place: { id: string } | undefined,
): Promise<CashCardData | null> {
  if (!canCash(role, "read") || !place) return null;
  try {
    const read = await readPreview(db, tenantId, place.id);
    if (read.kind === "ready" || read.kind === "failed") return read;
    return null;
  } catch {
    return { kind: "failed" };
  }
}
