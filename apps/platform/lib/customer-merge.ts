/**
 * Merging two customers (customer profiles PR 6): what the page says will
 * happen, worked out from one read of both, over platform.merge_customers()
 * of migration 20270101002700. Pure: nothing here reads or writes.
 *
 * The database decides what is lost. The page works it out by the same rule
 * so that it can be read before Merge is pressed; a detail the database
 * names and the page did not is shown too, and asked about again.
 */
import { evenedNumber } from "./files/passport-shape";
import { pageReadReason, unsureAfterLost, writeReasonOfError } from "./customer-write";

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

/**
 * The passport number is the eighth detail, and the only one the page asks
 * about: which of two stays. It is kept apart from the others because it is
 * stored locked, and may be one that can't be read.
 */
export type MergeField = MergeDetail | "passport_number";
export const isMergeField = (field: unknown): field is MergeField =>
  field === "passport_number" || isMergeDetail(field);

export type MergeNumber = { state: "none" | "unreadable" } | { state: "read"; number: string };

/** The same number, in whatever spelling. One that can't be read is never "the same". */
export const sameNumber = (a: MergeNumber, b: MergeNumber) =>
  a.state === "read" && b.state === "read" && evenedNumber(a.number) === evenedNumber(b.number);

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
  /** Missing while file storage is off for the site: nothing of it shows. */
  number?: MergeNumber;
  /** Document photos that are in Drive (inDriveCount()). */
  photos?: number;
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
  fields?: MergeField[];
  /** With `details_lost`: which passport number stays has to be chosen. */
  askNumber?: true;
  /** The kept customer's own passport number was replaced and couldn't be put back: it must be checked. */
  numberChanged?: true;
  /** An earlier press got no answer, and this one doesn't settle it (afterLostAnswer()). */
  unsure?: true;
};

/** Both customers, the one the person came from first, or why not. */
export type MergeRead = { ok: true; sides: [MergeSide, MergeSide] } | MergeRefusal;

export const isMergeReason = (reason: unknown): reason is MergeReason =>
  (mergeReasons as readonly unknown[]).includes(reason);

/** Which errors mean that nothing was written: customer-write.ts, shared with the delete. */
export { nothingWritten } from "./customer-write";

/** An error of the merge call as its reason. Only the code is logged. */
export function mergeReasonOfError(error: { code?: string; message: string }): MergeReason {
  const reason = writeReasonOfError(error, "merge_customers");
  return isMergeReason(reason) ? reason : "server_error";
}

/** An error of the page's own read: it says nothing of a merge. */
export const readReasonOfError = (error: { code?: string; message: string }): MergeReason =>
  pageReadReason(error, "merge: read");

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
  unsureAfterLost(answer, lost, definite);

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
  lost: {
    field: MergeField;
    /** Null: a passport number this page can't show (file storage is off). */
    value: string | null;
  }[];
  /** Empty on the kept customer, filled from the other. */
  filled: MergeField[];
  /** Both have a passport number, and not the same one: which stays? */
  askNumber: boolean;
  /** How many document photos move. */
  photos: number;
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
  named: readonly MergeField[] = [],
): MergePlan {
  const lost: MergePlan["lost"] = mergeDetails.flatMap((field) => {
    const kept = keep.details[field];
    const other = merge.details[field];
    const differs =
      kept !== null && other !== null && compared(field, kept) !== compared(field, other);
    return differs || named.includes(field) ? [{ field, value: merge.shown[field] ?? "" }] : [];
  });
  const [kept, other] = [keep.number, merge.number];
  if (!kept && named.includes("passport_number"))
    lost.push({ field: "passport_number", value: null });
  const reasons = [keep, merge].flatMap((side) => (side.reason === null ? [] : [side.reason]));
  return {
    orders: merge.orders,
    lost,
    filled: [
      ...mergeDetails.filter(
        (field) => keep.details[field] === null && merge.details[field] !== null,
      ),
      ...(kept?.state === "none" && other && other.state !== "none"
        ? (["passport_number"] as const)
        : []),
    ],
    askNumber:
      !!kept && !!other && kept.state !== "none" && other.state !== "none" && !sameNumber(kept, other),
    photos: merge.photos ?? 0,
    notes: merge.hasNotes,
    tags: merge.hasTags,
    comesBack: keep.archived !== merge.archived,
    account: merge.hasAccount && !keep.hasAccount,
    doNotRent: keep.doNotRent || merge.doNotRent ? [...new Set(reasons)].join(" / ") : null,
  };
}
