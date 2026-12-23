/**
 * Merging two customers (customer profiles PR 6): what the page says will
 * happen, worked out from one read of both, over platform.merge_customers()
 * of migration 20270101002700. Pure: nothing here reads or writes.
 *
 * The database decides what is lost. The page works it out by the same rule
 * so that it can be read before Merge is pressed; a detail the database
 * names and the page did not is shown too, and asked about again.
 */
import { reasonOfError } from "./customers";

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
  /** Has a Moto Mangos account; whose is never sent to the browser. */
  hasAccount: boolean;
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
  /** The page's own read failed: it knows nothing of a merge. */
  "read_failed",
] as const;
export type MergeReason = (typeof mergeReasons)[number];

export type MergeRefusal = {
  ok: false;
  reason: MergeReason;
  /** With `merged` and `merged_here`: the customer to open. */
  mergedInto?: string;
  /** With `details_lost`: every detail that would be lost. */
  fields?: MergeDetail[];
  /** An earlier press got no answer, and this one doesn't settle it (afterLostAnswer()). */
  unsure?: true;
};

/** Both customers, the one the person came from first, or why not. */
export type MergeRead = { ok: true; sides: [MergeSide, MergeSide] } | MergeRefusal;

export const isMergeReason = (reason: unknown): reason is MergeReason =>
  (mergeReasons as readonly unknown[]).includes(reason);

/**
 * The only errors of the merge call that are known to mean "nothing was
 * written", by their code: Postgres undid the call, or it never ran. Any
 * other is no answer. The merge may have been done, so a code is added here
 * only when it is certain.
 */
export const nothingWritten = {
  // A lock or the time ran out, or Postgres broke a deadlock.
  "55P03": "try_again",
  "57014": "try_again",
  "40P01": "try_again",
  // merge_customers() refused the caller or the request.
  "42501": "not_allowed",
  "22023": "invalid",
  // Raised by a function: the guards' reasons are read from the message.
  P0001: "server_error",
  // The function isn't there.
  PGRST202: "not_available",
  "42883": "not_available",
} as const satisfies Record<string, MergeReason>;

/** An error of the merge call as its reason. Only the code is logged. */
export function mergeReasonOfError(error: { code?: string; message: string }): MergeReason {
  const { code = "", message } = error;
  if (!Object.hasOwn(nothingWritten, code)) {
    console.error("customer call failed", "merge_customers", code);
    return "no_answer";
  }
  if (code === "P0001") {
    if (message === "try_again") return "try_again";
    const reason = reasonOfError(error, "merge_customers");
    return isMergeReason(reason) ? reason : "server_error";
  }
  return nothingWritten[code as keyof typeof nothingWritten];
}

/**
 * An error of the page's own read. It says nothing of a merge, whatever
 * failed: one may have been done a moment before.
 */
export function readReasonOfError(error: { code?: string; message: string }): MergeReason {
  const reason = reasonOfError(error, "merge: read");
  return reason === "not_allowed" || reason === "not_available" ? reason : "read_failed";
}

/** What the database says only after it has read both customers under their locks. */
const definite: readonly MergeReason[] = [
  "merged",
  "merged_here",
  "not_found",
  "anonymised",
  "stale",
  "two_accounts",
  "notes_too_long",
  "reason_too_long",
  "too_many_tags",
  "details_lost",
];

/**
 * A refusal as it may be told. `lost`: an earlier press for these two got no
 * answer. That one may have merged them, so a later answer that isn't
 * definite is true of its own press only, and is marked `unsure`.
 */
export const afterLostAnswer = (answer: MergeRefusal, lost: boolean): MergeRefusal =>
  lost && !definite.includes(answer.reason) ? { ...answer, unsure: true } : answer;

const sameName = (name: string | null) => (name ?? "").trim().replace(/\s+/g, " ").toLowerCase();

/**
 * What tells two customers with the same name apart in a sentence: the
 * phone, or the email, or the number of orders, or else their place on the
 * page. Null when their names do it.
 */
export function tellApart(a: MergeSide, b: MergeSide): "phone" | "email" | "orders" | "place" | null {
  if (sameName(a.details.full_name) !== sameName(b.details.full_name)) return null;
  if (a.details.phone !== b.details.phone) return "phone";
  if (a.details.email?.toLowerCase() !== b.details.email?.toLowerCase()) return "email";
  return a.orders !== b.orders ? "orders" : "place";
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
  /** Only the merged one has a Moto Mangos account: it moves. */
  account: boolean;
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
    account: merge.hasAccount && !keep.hasAccount,
    doNotRent: keep.doNotRent || merge.doNotRent ? [...new Set(reasons)].join(" / ") : null,
  };
}
