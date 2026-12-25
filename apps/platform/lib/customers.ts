/**
 * Customers (customer profiles PR 2): the rules of the list, the profile and
 * the form, as pure functions, over the database's functions of migration
 * 20270101001600 (customer_list, customer_view, customer_orders,
 * customer_duplicates, save_customer, set_customer_flag). Nothing here reads
 * or writes.
 *
 * A cursor and an `updated_at` are kept as the text the database sent and go
 * back as they came: a JavaScript Date has no microseconds, so a round trip
 * through one would skip a row or call every form stale.
 */
import { canBooking } from "./booking-permissions";
import { PASSPORT_NUMBER_LETTERS, PASSPORT_NUMBER_MAX } from "./files/passport-shape";
import type { OrderListRow } from "./order-list";
import type { Role } from "./roles";
import { isOrderTryAgain } from "./try-again";

// ------------------------------------------------------------ reasons

/** Why a customer call was refused, each with its words (Customers.refusal). */
export const customerReasons = [
  "not_allowed",
  "not_available",
  "not_found",
  "merged",
  "anonymised",
  "stale",
  "invalid",
  "reason_needed",
  "try_again",
  "server_error",
  "no_answer",
] as const;
export type CustomerReason = (typeof customerReasons)[number];

export type CustomerRefusal = {
  ok: false;
  reason: CustomerReason;
  /** With `merged`: the customer it became. */
  mergedInto?: string;
};

/**
 * The database's own word for a returned refusal, as one of ours. Anything
 * unknown is server_error.
 */
export function reasonOfAnswer(reason: unknown): CustomerReason {
  return (customerReasons as readonly unknown[]).includes(reason)
    ? (reason as CustomerReason)
    : "server_error";
}

/**
 * A raised error as a reason, by its code. A function or column the database
 * does not have yet (the app is ahead of migration 20270101001600) is
 * not_available. Only the code is ever logged: an error's text or details
 * can hold what a person typed.
 */
export function reasonOfError(
  error: { code?: string; message: string },
  call: string,
): CustomerReason {
  if (isOrderTryAgain(error)) return "try_again";
  switch (error.code) {
    case "42501":
      return "not_allowed";
    case "22023":
      return "invalid";
    case "PGRST202":
    case "42883":
    case "42703":
      return "not_available";
    case "P0001":
      // The functions' own reasons, raised under one code.
      if (error.message === "customer_not_found") return "not_found";
      if (error.message === "customer_merged") return "merged";
      if (error.message === "customer_anonymised") return "anonymised";
  }
  console.error("customer call failed", call, error.code ?? "");
  return "server_error";
}

// ------------------------------------------------------------ who

/** Who sees customers: canBooking()'s rule for orders, rentals and customers. */
export const canSeeCustomers = (role: Role) => canBooking(role, "orders");

/**
 * Who sets and clears "Do not rent", and sees the possible duplicates and
 * the changes on a profile: owners and managers (set_customer_flag() and the
 * audit log's policy are the real check). Staff see the flag and its reason.
 */
export const managesCustomers = (role: Role) => role === "owner" || role === "manager";

/** Who deletes a customer: the owner (anonymise_customer() is the real check). */
export const deletesCustomers = (role: Role) => role === "owner";

// ------------------------------------------------------------ the list

export const listShows = ["all", "do_not_rent", "archived"] as const;
export type ListShow = (typeof listShows)[number];

/** What the list is asked for. Kept on the page, never in the address. */
export type ListQuery = { q: string; show: ListShow; tag: string };
export const noQuery: ListQuery = { q: "", show: "all", tag: "" };

export type ListCursor = { name_key: string; id: string };
export type OrdersCursor = { created_at: string; id: string };

export const customerPageSize = 50;
export const maxTag = 40;
export const maxTags = 20;

export type CustomerRow = {
  id: string;
  full_name: string;
  phone: string | null;
  email: string | null;
  nationality: string | null;
  tags: string[];
  do_not_rent: boolean;
  do_not_rent_reason: string | null;
  archived: boolean;
  name_key: string;
};
/** A row as the page shows it, its country named in the viewer's language. */
export type CustomerListRow = CustomerRow & { country: string | null };

export type CustomerListPage = {
  ok: true;
  rows: CustomerListRow[];
  next: ListCursor | null;
};
export type CustomerOrdersPage = {
  ok: true;
  rows: OrderListRow[];
  next: OrdersCursor | null;
};

/** customer_list()'s p_filters. "Do not rent" looks among archived customers too. */
export function listFilters(query: ListQuery, after: ListCursor | null) {
  const q = query.q.trim().slice(0, 200);
  const tag = query.tag.trim().slice(0, maxTag);
  return {
    ...(q ? { q } : {}),
    ...(tag ? { tag } : {}),
    ...(query.show === "do_not_rent" ? { do_not_rent: true } : {}),
    archived:
      query.show === "archived" ? "yes" : query.show === "do_not_rent" ? "all" : "no",
    ...(after ? { after } : {}),
    page_size: customerPageSize,
  };
}

/** The next page after the rows shown, with no id twice (a rename can move a row). */
export function appendRows<T extends { id: string }>(
  shown: readonly T[],
  more: readonly T[],
): T[] {
  const seen = new Set(shown.map((row) => row.id));
  return [...shown, ...more.filter((row) => !seen.has(row.id))];
}

// ------------------------------------------------------------ the profile

/** One currency's totals as customer_view() answers them: shown, never added up. */
export type CustomerTotals = {
  currency: string;
  orders: number;
  charged: number;
  paid: number;
  owed: number;
  credit: number;
};

export type CustomerFlag = {
  do_not_rent: boolean;
  reason: string | null;
  at: string | null;
  by: string | null;
};

export type CustomerFields = {
  full_name: string;
  phone: string | null;
  email: string | null;
  line_id: string | null;
  nationality: string | null;
  language: string | null;
  local_address: string | null;
  notes: string | null;
  tags: string[];
};

export type CustomerProfile = {
  ok: true;
  customer: CustomerFields & {
    id: string;
    archived_at: string | null;
    created_at: string;
    updated_at: string;
  };
  flag: CustomerFlag;
  totals: CustomerTotals[];
  completed_rentals: number;
};

export type DuplicateMatch = "phone" | "email" | "name";
export type CustomerDuplicate = {
  id: string;
  full_name: string;
  phone: string | null;
  email: string | null;
  archived: boolean;
  matches: DuplicateMatch[];
};

/** A customer as New order's search answers one, with "Do not rent" as a warning. */
export type PickedCustomer = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  /** "Do not rent", with its reason: a warning, never a block. */
  doNotRent: boolean;
  reason: string | null;
};

/** A customer who may be the one being added, why, and what is empty there. */
export type ExistingCustomer = PickedCustomer & {
  /** Archived: the database takes them on no order until they are brought back. */
  archived: boolean;
  matches: DuplicateMatch[];
  /** As the database sent it: text, never a Date. */
  updatedAt: string;
  empty: DetailField[];
};

/** A customers row as New order picks one. */
export const pickedOf = (row: {
  id: string;
  full_name: string;
  phone: string | null;
  email: string | null;
  do_not_rent?: boolean;
  do_not_rent_reason?: string | null;
}): PickedCustomer => ({
  id: row.id,
  name: row.full_name,
  phone: row.phone,
  email: row.email,
  doNotRent: row.do_not_rent ?? false,
  reason: row.do_not_rent_reason ?? null,
});

// ------------------------------------------------------------ the form

export const textFields = [
  "full_name",
  "phone",
  "email",
  "line_id",
  "nationality",
  "language",
  "local_address",
  "notes",
] as const;
export type TextField = (typeof textFields)[number];
/**
 * The passport number is no text field: what is typed is locked by our
 * server before the database gets it (lib/files/customer-number.ts), and it
 * is missing here while file storage is off for the site.
 */
export type CustomerField = TextField | "tags" | "passport_number";

export type CustomerValues = Record<TextField, string> & {
  tags: string[];
  passport_number?: string;
};

export const emptyCustomer: CustomerValues = {
  full_name: "",
  phone: "",
  email: "",
  line_id: "",
  nationality: "",
  language: "",
  local_address: "",
  notes: "",
  tags: [],
};

/** The stored fields as the form holds them: an empty one is an empty text. */
export function valuesOf(c: CustomerFields): CustomerValues {
  const texts = Object.fromEntries(
    textFields.map((f) => [f, c[f] ?? ""]),
  ) as Record<TextField, string>;
  return { ...texts, tags: [...c.tags] };
}

/** What can be added to a customer there already is: never the name. */
export type DetailField = Exclude<CustomerField, "full_name">;
export const detailFields = [
  ...textFields.filter((field) => field !== "full_name"),
  "tags",
  "passport_number",
] as DetailField[];

/**
 * The fields with nothing in them: the only ones details are added to. A
 * passport number that was not read (file storage is off) is not "empty".
 */
export const emptyDetails = (
  c: CustomerFields & { passport_number?: string | null },
): DetailField[] =>
  detailFields.filter((field) =>
    field === "tags"
      ? c.tags.length === 0
      : field === "passport_number"
        ? c.passport_number === null
        : !(c[field] ?? "").trim(),
  );

/** What was typed and is empty there: a value there is never replaced. */
export function detailsToAdd(
  typed: Partial<CustomerValues>,
  empty: readonly DetailField[],
): Partial<CustomerValues> {
  const details: Partial<CustomerValues> = {};
  for (const field of detailFields) {
    if (!empty.includes(field)) continue;
    if (field === "tags") {
      if (typed.tags?.length) details.tags = typed.tags;
    } else if (typed[field]?.trim())
      details[field] = field === "notes" ? typed.notes : typed[field].trim();
  }
  return details;
}

/** The same phone or email: a choice to make. The same name alone is a hint. */
export const sameContact = ({ matches }: Pick<ExistingCustomer, "matches">) =>
  matches.some((match) => match !== "name");

/** What the form shows: what was typed, over the copy it was opened with. */
export function shownValues(
  saved: CustomerValues,
  edits: Partial<CustomerValues>,
): CustomerValues {
  return { ...saved, ...edits };
}

const same = (a: string | string[] | undefined, b: string | string[] | undefined) =>
  JSON.stringify(a) === JSON.stringify(b);

/** Only the fields that differ from the saved copy: the ones that are sent. */
export function changedFields(
  saved: CustomerValues,
  edits: Partial<CustomerValues>,
): Partial<CustomerValues> {
  return Object.fromEntries(
    Object.entries(edits).filter(
      ([field, value]) => value !== undefined && !same(value, saved[field as CustomerField]),
    ),
  );
}

/**
 * After "Reload" on a stale form: the fields changed both here and by the
 * other person, with what the other person saved, so that saving over it is
 * a choice.
 */
export function savedElsewhere(
  opened: CustomerValues,
  latest: CustomerValues,
  edits: Partial<CustomerValues>,
): Partial<Record<CustomerField, string>> {
  return Object.fromEntries(
    (Object.keys(changedFields(latest, edits)) as CustomerField[])
      .filter((field) => !same(opened[field], latest[field]))
      .map((field) => {
        const value = latest[field] ?? "";
        return [field, Array.isArray(value) ? value.join(", ") : value];
      }),
  );
}

export const fieldProblems = [
  "nameNeeded",
  "tooLong",
  "emailInvalid",
  "tagTooLong",
  "tooManyTags",
  "numberLetters",
] as const;
export type FieldProblem = (typeof fieldProblems)[number];

/** Postgres counts characters, JavaScript UTF-16 units: an emoji is one, not two. */
const lengthOf = (text: string) => [...text].length;

const longest: Partial<Record<TextField, number>> = {
  full_name: 200,
  email: 320,
  line_id: 100,
  local_address: 500,
};

/**
 * What save_customer() would refuse, said beside its field before anything
 * is sent. The database is the real check.
 */
export function customerProblems(
  values: CustomerValues,
): Partial<Record<CustomerField, FieldProblem>> {
  const problems: Partial<Record<CustomerField, FieldProblem>> = {};
  for (const [field, max] of Object.entries(longest) as [TextField, number][])
    if (lengthOf(values[field].trim()) > max) problems[field] = "tooLong";
  if (!values.full_name.trim()) problems.full_name = "nameNeeded";
  // Notes are stored as typed, spaces and all.
  if (lengthOf(values.notes) > 4000) problems.notes = "tooLong";
  const phone = values.phone.trim();
  // A number save_customer() reads as international is stored without its
  // spaces and dashes, however long it was typed.
  const international = /^(\+|00)[1-9]\d{6,14}$/.test(
    phone.replace(/\(0\)/, "").replace(/[\s().-]/g, ""),
  );
  if (lengthOf(phone) > 40 && !international) problems.phone = "tooLong";
  const email = values.email.trim();
  if (email && !problems.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
    problems.email = "emailInvalid";
  const number = (values.passport_number ?? "").trim();
  if (lengthOf(number) > PASSPORT_NUMBER_MAX) problems.passport_number = "tooLong";
  else if (number && !PASSPORT_NUMBER_LETTERS.test(number))
    problems.passport_number = "numberLetters";
  return problems;
}

/** A tag typed and added: trimmed, kept once, within the table's limits. */
export function addTag(
  tags: readonly string[],
  typed: string,
): { tags: string[] } | { problem: FieldProblem } {
  const tag = typed.trim();
  if (!tag || tags.includes(tag)) return { tags: [...tags] };
  if (lengthOf(tag) > maxTag) return { problem: "tagTooLong" };
  if (tags.length >= maxTags) return { problem: "tooManyTags" };
  return { tags: [...tags, tag] };
}

export const isCustomerId = (id: string) =>
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
