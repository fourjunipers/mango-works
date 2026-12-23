/**
 * Merging two customers (customer profiles PR 6): what the page says will
 * happen, worked out from one read of both, over platform.merge_customers()
 * of migration 20270101002700. Pure: nothing here reads or writes.
 *
 * The database decides what is lost. The page works it out by the same rule
 * so that it can be read before Merge is pressed; a detail the database
 * names and the page did not is shown too, and asked about again.
 */
import { reasonOfError, type CustomerReason } from "./customers";

/** The details of which the kept customer has one, in the database's order. */
export const mergeDetails = [
  "full_name",
  "phone",
  "email",
  "line_id",
  "nationality",
  "language",
  "local_address",
] as const;
export type MergeDetail = (typeof mergeDetails)[number];
export const isMergeDetail = (field: unknown): field is MergeDetail =>
  (mergeDetails as readonly unknown[]).includes(field);

/** One of the two, as the page shows them. */
export type MergeSide = {
  id: string;
  /** As the database sent it: text, never a Date. */
  updatedAt: string;
  /** As stored: what is compared. */
  details: Record<MergeDetail, string | null>;
  /** As shown: a country and a language by name. */
  shown: Record<MergeDetail, string | null>;
  archived: boolean;
  doNotRent: boolean;
  reason: string | null;
  hasNotes: boolean;
  hasTags: boolean;
  /** Every order that names them, drafts and archived ones too. */
  orders: number;
};

/** Why two customers were not merged, each with its words (Customers.merge.refusal). */
export const mergeReasons = [
  "not_allowed",
  "not_available",
  "not_found",
  "same_customer",
  "merged",
  /** The two are one already, but not the way round that was asked. */
  "merged_here",
  "anonymised",
  "stale",
  "invalid",
  "try_again",
  "two_accounts",
  "notes_too_long",
  "reason_too_long",
  "too_many_tags",
  "details_lost",
  "server_error",
  "no_answer",
] as const;
export type MergeReason = (typeof mergeReasons)[number];

export type MergeRefusal = {
  ok: false;
  reason: MergeReason;
  /** With `merged` and `merged_here`: the customer to open. */
  mergedInto?: string;
  /** With `details_lost`: every detail that would be lost. */
  fields?: MergeDetail[];
};

/** Both customers, the one the person came from first, or why not. */
export type MergeRead = { ok: true; sides: [MergeSide, MergeSide] } | MergeRefusal;

export const isMergeReason = (reason: unknown): reason is MergeReason =>
  (mergeReasons as readonly unknown[]).includes(reason);

/** A customer reason as one of the merge's: the few it has no words for are server_error. */
export const mergeReasonOf = (reason: CustomerReason): MergeReason =>
  isMergeReason(reason) ? reason : "server_error";

/**
 * An error of the merge call, by its code. One with no code, or a lost
 * connection to the database, is no answer: the merge may have been done, so
 * it is never "nothing was changed".
 */
export function mergeReasonOfError(error: { code?: string; message: string }): MergeReason {
  if (!error.code || error.code.startsWith("08") || error.code === "PGRST001") return "no_answer";
  return mergeReasonOf(reasonOfError(error, "merge_customers"));
}

export type MergePlan = {
  /** How many orders move. */
  orders: number;
  /** Details both have that differ, with the value that is given up. */
  lost: { field: MergeDetail; value: string }[];
  /** Empty on the kept customer, filled from the other. */
  filled: MergeDetail[];
  /** The other has some: they are joined to the kept customer's. */
  notes: boolean;
  tags: boolean;
  /** One is archived: the kept one is active afterwards. */
  comesBack: boolean;
  /** The kept customer's "Do not rent" reason afterwards; null without the mark. */
  doNotRent: string | null;
};

/** An email is the same in any case; everything else is compared as it is stored. */
const compared = (field: MergeDetail, value: string) =>
  field === "email" ? value.toLowerCase() : value;

/**
 * What becomes of the two when `merge` is merged into `keep`, by
 * merge_customers()'s own rules. `named`: details the database said would be
 * lost, shown whatever the comparison here says.
 */
export function mergePlan(
  keep: MergeSide,
  merge: MergeSide,
  named: readonly MergeDetail[] = [],
): MergePlan {
  const lost = mergeDetails.flatMap((field) => {
    const kept = keep.details[field];
    const other = merge.details[field];
    const differs =
      kept !== null && other !== null && compared(field, kept) !== compared(field, other);
    return differs || named.includes(field) ? [{ field, value: merge.shown[field] ?? "" }] : [];
  });
  const reasons = [keep, merge].flatMap((side) => (side.reason === null ? [] : [side.reason]));
  return {
    orders: merge.orders,
    lost,
    filled: mergeDetails.filter(
      (field) => keep.details[field] === null && merge.details[field] !== null,
    ),
    notes: merge.hasNotes,
    tags: merge.hasTags,
    comesBack: keep.archived !== merge.archived,
    doNotRent: keep.doNotRent || merge.doNotRent ? [...new Set(reasons)].join(" / ") : null,
  };
}
